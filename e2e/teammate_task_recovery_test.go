//go:build e2e

package e2e

import (
	"fmt"
	"net/http"
	"path/filepath"
	"testing"
	"time"
)

// Kill the server with a real worker parked at approval, resolve in a
// fresh process, then check the saved conversation in a third process.
func TestPersonalTeammateTaskResultAfterRestart(t *testing.T) {
	for _, decision := range []string{"approve", "reject", "stop"} {
		t.Run(decision, func(t *testing.T) {
			dir := t.TempDir()
			upstream, captured := scriptedTaskUpstream(t, func(i int) e2eBrowserCall {
				if i == 0 {
					return e2eBrowserCall{"file_write", `{"path":"restart.txt","content":"one"}`}
				}
				return e2eBrowserCall{}
			})
			start := func(t *testing.T) string {
				return gatewayServer(t, "HOME="+dir, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir,
					"HECATE_SQLITE_PATH="+filepath.Join(dir, "restart.db"), "HECATE_TASK_APPROVAL_POLICIES=")
			}
			var id, task, run string
			const prompt = `{"content":"Write a file in this workspace.","client_request_id":"resume-prompt"}`
			if !t.Run("prepare", func(t *testing.T) {
				base := start(t)
				api := base + "/hecate/v1"
				postJSONDecodeStatus[struct{}](t, api+"/settings/providers", fmt.Sprintf(
					`{"name":"Fake","kind":"local","protocol":"openai","base_url":%q,"api_key":"dummy"}`, upstream+"/v1"), http.StatusCreated)
				postJSONDecodeStatus[e2eAgentPresetResponse](t, api+"/agent-presets", `{
					"id":"ask","name":"Ask","surface":"hecate_chat","tools_enabled":true,
					"writes_allowed":true,"network_allowed":false,"approval_policy":"require"
				}`, http.StatusCreated)
				postJSONDecode[e2eModelToolProbeResponse](t, api+"/model-capabilities/tool-probes", fmt.Sprintf(`{"provider":"fake","model":%q}`, agentLoopE2EModel))
				chats := api + "/chat/sessions"
				id = postJSONDecode[e2eChatWorkPolicyResponse](t, chats, fmt.Sprintf(
					`{"provider":"fake","model":%q,"teammate_id":"personal","agent_preset_id":"ask"}`, agentLoopE2EModel)).Data.ID
				postE2EChatMessageAsync(chats+"/"+id+"/messages", prompt)
				linked := waitForE2EChatTaskLink(t, base, id, e2eChatWorkPolicyResponse{}, 10*time.Second)
				task, run = linked.Data.TaskID, linked.Data.LatestRunID
				waitForE2ETaskRunStatus(t, base, task, run, "awaiting_approval", 10*time.Second)
				deadline := time.Now().Add(5 * time.Second)
				for getJSON[e2eChatSessionResponse](t, chats+"/"+id).Data.Status != "awaiting_approval" {
					if time.Now().After(deadline) {
						t.Fatal("the conversation did not show the pending approval")
					}
					time.Sleep(30 * time.Millisecond)
				}
			}) {
				return
			}
			want, calls := "completed", 3
			if decision != "approve" {
				want, calls = "cancelled", 2
			}
			check := func(t *testing.T, api string) {
				t.Helper()
				session := getJSON[e2eChatSessionResponse](t, api+"/chat/sessions/"+id).Data
				if session.Status != want || len(session.Messages) != 2 || session.TurnsUsed != 1 {
					t.Fatalf("conversation status=%q messages=%d turns=%d, want %s, 2, 1", session.Status, len(session.Messages), session.TurnsUsed, want)
				}
				reply := session.Messages[1]
				if reply.Role != "assistant" || reply.Status != want || reply.CompletedAt == "" || (want == "completed" && reply.Content != "Tool dispatch completed.") {
					t.Fatalf("unexpected recovered reply: %+v", reply)
				}
				if got := len(capturedBodies(captured)); got != calls {
					t.Fatalf("model calls = %d, want %d", got, calls)
				}
			}
			if !t.Run("resolve", func(t *testing.T) {
				base := start(t)
				api := base + "/hecate/v1"
				url := api + "/tasks/" + task + "/approvals"
				pending := getJSON[e2eTaskApprovalsResponse](t, url).Data
				if len(pending) != 1 || pending[0].Status != "pending" {
					t.Fatalf("approvals: %+v", pending)
				}
				if got := getJSON[e2eChatSessionResponse](t, api+"/chat/sessions/"+id).Data; got.Status != "awaiting_approval" || got.TurnsUsed != 0 {
					t.Fatalf("reopened status=%q turns=%d", got.Status, got.TurnsUsed)
				}
				replay := postJSONDecode[e2eChatSessionResponse](t, api+"/chat/sessions/"+id+"/messages", prompt)
				if replay.MessageRequest == nil || !replay.MessageRequest.Replay || len(capturedBodies(captured)) != 2 {
					t.Fatal("replaying the original prompt lost its receipt or dispatched again")
				}
				if decision == "stop" {
					postJSONDecodeStatus[e2eChatSessionResponse](t, api+"/chat/sessions/"+id+"/cancel", `{}`, http.StatusAccepted)
				} else {
					postJSONDecode[struct{}](t, url+"/"+pending[0].ID+"/resolve", fmt.Sprintf(`{"decision":%q}`, decision))
				}
				result := waitForE2ETaskRunTerminal(t, base, task, run, 10*time.Second)
				if result.Status != want {
					t.Fatalf("task: %s %s", result.Status, result.LastError)
				}
				if decision == "approve" {
					list := getJSON[struct{ Data []e2eChatSessionItem }](t, api+"/chat/sessions").Data
					if len(list) != 1 || list[0].ID != id || list[0].Status != want {
						t.Fatalf("stale conversation list: %+v", list)
					}
				}
				check(t, api)
				check(t, api)
			}) {
				return
			}
			t.Run("reopen", func(t *testing.T) {
				api := start(t) + "/hecate/v1"
				check(t, api)
				if decision == "approve" {
					next := postJSONDecode[e2eChatSessionResponse](t, api+"/chat/sessions/"+id+"/messages", `{"content":"Continue with the same files."}`).Data
					if next.Status != "completed" || next.TurnsUsed != 2 || len(next.Messages) != 4 || next.Messages[1].Content != "Tool dispatch completed." || len(capturedBodies(captured)) != calls+1 {
						t.Fatalf("follow-up status=%q turns=%d messages=%d", next.Status, next.TurnsUsed, len(next.Messages))
					}
				}
			})
		})
	}
}
