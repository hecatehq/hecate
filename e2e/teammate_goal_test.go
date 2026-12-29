//go:build e2e

package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type goalChatResponse struct {
	Data struct {
		Workspace string
		Reviews   []struct {
			Action    string
			TurnID    string    `json:"turn_id"`
			CreatedAt time.Time `json:"created_at"`
		} `json:"goal_reviews"`
		Goal struct {
			ID, Status, Report string
			TurnID             string `json:"turn_id"`
			Steps              int
		}
	}
}

// A settled report can be visible just before the worker releases its
// session fence. Retry only an explicit busy refusal, with the same IDs.
func postGoalDecision(t *testing.T, path, body string, status int) goalChatResponse {
	t.Helper()
	until := time.Now().Add(3 * time.Second)
	for {
		resp := postJSON(t, path, body, nil)
		var result struct {
			goalChatResponse
			Error struct{ Type string }
		}
		if err := json.Unmarshal([]byte(readBody(t, resp)), &result); err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode == status {
			return result.goalChatResponse
		}
		if resp.StatusCode != http.StatusConflict || result.Error.Type != "chat.agent_session_busy" || time.Now().After(until) {
			t.Fatalf("goal decision: HTTP %d (%s), want %d", resp.StatusCode, result.Error.Type, status)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

// Kill the real server between launches. The stored objective and workspace
// must survive, but the old request must not relaunch the blocked work.
func TestTeammateGoalSQLiteRestart(t *testing.T) {
	var calls atomic.Int32
	var helper atomic.Value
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
		case 5:
			return e2eBrowserCall{"delegate_to_teammate", fmt.Sprintf(`{"teammate_id":%q,"brief":"Draft upgrade notes in AGENTS.md."}`, helper.Load())}
		case 6:
			return e2eBrowserCall{"file_write", `{"path":"AGENTS.md","content":"helper-proof-938"}`}
		case 7:
			return e2eBrowserCall{} // Helper's final answer.
		case 8:
			return e2eBrowserCall{"read_file", `{"path":"AGENTS.md"}`}
		case 9:
			return e2eBrowserCall{"report_goal_progress", `{"status":"completed","report":"Upgrade notes verified."}`}
		}
		return e2eBrowserCall{}
	})
	dir := t.TempDir()
	start := func(t *testing.T) string {
		t.Helper()
		temp := t.TempDir()
		api := gatewayServer(t, "TMPDIR="+temp, "TMP="+temp, "TEMP="+temp, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH="+filepath.Join(dir, "goal.db"), "HECATE_TASK_APPROVAL_POLICIES=",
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
	var member, target, body, session string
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
		id, recipient := addProjectChatMember(t, api, project, "Hermes")
		helper.Store(id)
		target = recipient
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
	var accepted goalChatResponse
	if !t.Run("continue and review", func(t *testing.T) {
		api := start(t)
		checkInbox(t, api, blocked)
		path := api + "/chat/sessions/" + session
		replay := postJSONDecode[goalChatResponse](t, path+"/messages", body)
		if !reflect.DeepEqual(replay.Data, blocked.Data) || replay.Data.Goal.Report != "Approve the plan?" || calls.Load() != 3 {
			t.Fatalf("checkpoint changed on restart or replay: %+v", replay.Data.Goal)
		}
		req := fmt.Sprintf(`{"content":"Verify the approved plan.","client_request_id":"resume","goal":{"action":"continue","goal_id":%q,"expected_turn_id":%q},%s}`, blocked.Data.Goal.ID, blocked.Data.Goal.TurnID, member)
		postJSONDecodeStatus[goalChatResponse](t, path+"/messages", req, http.StatusAccepted)
		done := wait(t, path, "review")
		checkInbox(t, api, done)
		if done.Data.Goal.ID != blocked.Data.Goal.ID || done.Data.Goal.Steps != 3 || done.Data.Workspace != blocked.Data.Workspace || !requestHasToolResult(captured.lastBody(), "call-read_file", "goal-proof-327") {
			t.Fatalf("goal did not verify original file after restart: %+v", done.Data.Goal)
		}
		feedback := fmt.Sprintf(`{"content":"Add and check upgrade notes too.","client_request_id":"revise","goal":{"action":"continue","goal_id":%q,"expected_turn_id":%q},"delegation_targets":[{%s}],%s}`, done.Data.Goal.ID, done.Data.Goal.TurnID, target, member)
		postGoalDecision(t, path+"/messages", feedback, http.StatusAccepted)
		latest := wait(t, path, "review")
		checkInbox(t, api, latest)
		if latest.Data.Goal.Steps != 6 || latest.Data.Goal.Report != "Upgrade notes verified." || latest.Data.Workspace != done.Data.Workspace ||
			!requestHasToolResult(captured.lastBody(), "call-read_file", "helper-proof-938") {
			t.Fatalf("owner did not verify helper's work: %+v", latest.Data.Goal)
		}
		messages, _ := captured.lastBody()["messages"].([]any)
		for _, raw := range messages {
			m, _ := raw.(map[string]any)
			if m["role"] != "tool" && strings.Contains(fmt.Sprint(m["content"]), "helper-proof-938") {
				t.Fatal("a helper's workspace edit became instructions for the returning owner")
			}
		}
		decision := fmt.Sprintf(`{"goal_id":%q,"expected_turn_id":%q}`, latest.Data.Goal.ID, latest.Data.Goal.TurnID)
		accepted = postGoalDecision(t, path+"/goal/accept", decision, http.StatusOK)
		history := accepted.Data.Reviews
		if accepted.Data.Goal.Status != "accepted" || len(history) != 2 || history[0].Action != "changes_requested" ||
			history[0].TurnID != done.Data.Goal.TurnID || history[1].Action != "accepted" || history[1].TurnID != latest.Data.Goal.TurnID {
			t.Fatalf("unexpected review history: %+v", history)
		}
	}) {
		return
	}
	t.Run("accepted after restart", func(t *testing.T) {
		api := start(t)
		saved := getJSON[goalChatResponse](t, api+"/chat/sessions/"+session)
		inbox := getJSON[struct{ Data []any }](t, api+"/teammate-inbox")
		if !reflect.DeepEqual(saved.Data, accepted.Data) || len(inbox.Data) != 0 || calls.Load() != 10 {
			t.Fatal("restart changed the review, restored an alert or launched more work")
		}
	})
}
