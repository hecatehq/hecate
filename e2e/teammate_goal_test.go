//go:build e2e

package e2e

import (
	"fmt"
	"net/http"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

type goalChatResponse struct {
	Data struct {
		Workspace string
		Goal      struct {
			ID, Status, Report string
			TurnID             string `json:"turn_id"`
			Steps              int
		}
	}
}

// Kill the real server between launches. The stored objective and workspace
// must survive, but the old request must not relaunch the blocked work.
func TestTeammateGoalSQLiteRestart(t *testing.T) {
	var calls atomic.Int32
	upstream, captured := scriptedTaskUpstream(t, func(index int) e2eBrowserCall {
		calls.Add(1)
		switch index {
		case 0:
			return e2eBrowserCall{"file_write", `{"path":"plan.txt","content":"goal-proof-327"}`}
		case 1:
			return e2eBrowserCall{"report_goal_progress", `{"status":"continue","report":"Plan drafted."}`}
		case 2:
			return e2eBrowserCall{"report_goal_progress", `{"status":"blocked","report":"Approve the plan?"}`}
		case 3:
			return e2eBrowserCall{"read_file", `{"path":"plan.txt"}`}
		case 4:
			return e2eBrowserCall{"report_goal_progress", `{"status":"completed","report":"Plan verified."}`}
		}
		return e2eBrowserCall{}
	})
	dir := t.TempDir()
	start := func(t *testing.T) string {
		t.Helper()
		api := gatewayServer(t, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH="+filepath.Join(dir, "goal.db"), "HECATE_TASK_APPROVAL_POLICIES=",
			"PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream, "PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel) + "/hecate/v1"
		route := fmt.Sprintf(`{"provider":"fake","model":%q}`, agentLoopE2EModel)
		probe := postJSONDecode[e2eModelToolProbeResponse](t, api+"/model-capabilities/tool-probes", route)
		if probe.Data.Verification == nil || probe.Data.Verification.Status != "supported" {
			t.Fatal("tool probe failed")
		}
		return api
	}
	wait := func(t *testing.T, path, status string) goalChatResponse {
		t.Helper()
		until := time.Now().Add(15 * time.Second)
		for {
			r := getJSON[goalChatResponse](t, path)
			if r.Data.Goal.Status == status {
				return r
			}
			if time.Now().After(until) || r.Data.Goal.Status != "running" {
				t.Fatalf("expected %s, got %+v", status, r.Data.Goal)
			}
			time.Sleep(25 * time.Millisecond)
		}
	}
	var member, body, session string
	var blocked goalChatResponse
	checkInbox := func(t *testing.T, api string, expected goalChatResponse) {
		t.Helper()
		got := getJSON[struct {
			Data []struct {
				Source, Status string
				SessionID      string `json:"session_id"`
				GoalID         string `json:"goal_id"`
				TurnID         string `json:"turn_id"`
			}
		}](t, api+"/teammate-inbox")
		g := expected.Data.Goal
		if len(got.Data) != 1 || got.Data[0].Source != "goal" || got.Data[0].Status != g.Status ||
			got.Data[0].SessionID != session || got.Data[0].GoalID != g.ID || got.Data[0].TurnID != g.TurnID {
			t.Fatalf("inbox does not match %s goal: %+v", g.Status, got.Data)
		}
	}
	if !t.Run("launch", func(t *testing.T) {
		api := start(t)
		project := postJSONDecodeStatus[e2eProjectResponse](t, api+"/projects", `{"name":"Release"}`, http.StatusCreated).Data.ID
		_, member = addProjectChatMember(t, api, project, "Athena")
		session = postJSONDecode[e2eChatSessionResponse](t, api+"/chat/sessions", fmt.Sprintf(`{"agent_id":"hecate","provider":"fake","model":%q,"project_id":%q,%s}`, agentLoopE2EModel, project, member)).Data.ID
		path := api + "/chat/sessions/" + session
		body = `{"content":"Draft the release plan and confirm it with me.","client_request_id":"launch","goal":{"action":"start"},` + member + `}`
		ack := postJSONDecodeStatus[goalChatResponse](t, path+"/messages", body, http.StatusAccepted)
		blocked = wait(t, path, "blocked")
		checkInbox(t, api, blocked)
		if ack.Data.Goal.ID == "" || blocked.Data.Goal.ID != ack.Data.Goal.ID || blocked.Data.Goal.Steps != 2 || blocked.Data.Workspace == "" {
			t.Fatal("missing durable checkpoint")
		}
	}) || session == "" {
		return
	}
	t.Run("continue", func(t *testing.T) {
		api := start(t)
		checkInbox(t, api, blocked)
		path := api + "/chat/sessions/" + session
		replay := postJSONDecode[goalChatResponse](t, path+"/messages", body)
		if replay.Data != blocked.Data || replay.Data.Goal.Report != "Approve the plan?" || calls.Load() != 3 {
			t.Fatalf("checkpoint changed on restart or replay: %+v", replay.Data.Goal)
		}
		req := fmt.Sprintf(`{"content":"Verify the approved plan.","client_request_id":"resume","goal":{"action":"continue","goal_id":%q,"expected_turn_id":%q},%s}`, blocked.Data.Goal.ID, blocked.Data.Goal.TurnID, member)
		postJSONDecodeStatus[goalChatResponse](t, path+"/messages", req, http.StatusAccepted)
		done := wait(t, path, "review")
		checkInbox(t, api, done)
		if done.Data.Goal.ID != blocked.Data.Goal.ID || done.Data.Goal.Steps != 3 || done.Data.Workspace != blocked.Data.Workspace || !requestHasToolResult(captured.lastBody(), "call-read_file", "goal-proof-327") {
			t.Fatalf("goal did not verify original file after restart: %+v", done.Data.Goal)
		}
	})
}
