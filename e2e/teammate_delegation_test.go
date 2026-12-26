//go:build e2e

package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func addProjectChatMember(t *testing.T, api, project, name string) (string, string) {
	t.Helper()
	id, revision := addProjectRosterMember(t, api, project, name)
	return id, fmt.Sprintf(`"teammate_id":%q,"expected_membership_revision":%q`, id, revision)
}

func addProjectRosterMember(t *testing.T, api, project, name string) (string, string) {
	t.Helper()
	id := postJSONDecodeStatus[struct{ Data struct{ ID string } }](t, api+"/teammates", fmt.Sprintf(`{"name":%q}`, name), http.StatusCreated).Data.ID
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPut, api+"/projects/"+project+"/roster/"+id, strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var roster struct {
		Data struct {
			Revision string `json:"membership_revision"`
		}
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(resp.Body).Decode(&roster) != nil || roster.Data.Revision == "" {
		t.Fatal("roster membership missing")
	}
	return id, roster.Data.Revision
}

func TestTeammateDelegationSQLite(t *testing.T) {
	var worker atomic.Value
	server, captured := scriptedTaskUpstream(t, func(index int) e2eBrowserCall {
		switch index {
		case 0:
			return e2eBrowserCall{"delegate_to_teammate", fmt.Sprintf(`{"teammate_id":%q,"brief":"Write review.txt in our workspace."}`, worker.Load())}
		case 1:
			return e2eBrowserCall{"file_write", `{"path":"review.txt","content":"worker-proof-572"}`}
		case 3:
			return e2eBrowserCall{"read_file", `{"path":"review.txt"}`}
		}
		return e2eBrowserCall{}
	})
	api := gatewayServer(t, "HECATE_BACKEND=sqlite", "HECATE_TASK_APPROVAL_POLICIES=",
		"PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+server,
		"PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel) + "/hecate/v1"
	route := fmt.Sprintf(`{"provider":"fake","model":%q}`, agentLoopE2EModel)
	probe := postJSONDecode[e2eModelToolProbeResponse](t, api+"/model-capabilities/tool-probes", route)
	if probe.Data.Verification == nil || probe.Data.Verification.Status != "supported" {
		t.Fatal("tool probe failed")
	}
	project := postJSONDecodeStatus[e2eProjectResponse](t, api+"/projects", `{"name":"Delegation"}`, http.StatusCreated).Data.ID
	_, lead := addProjectChatMember(t, api, project, "Athena")
	id, target := addProjectChatMember(t, api, project, "Hermes")
	worker.Store(id)
	chats := api + "/chat/sessions"
	session := postJSONDecode[e2eChatSessionResponse](t, chats, fmt.Sprintf(
		`{"agent_id":"hecate","provider":"fake","model":%q,"project_id":%q,%s}`, agentLoopE2EModel, project, lead))
	path := chats + "/" + session.Data.ID
	turn := postJSONDecode[e2eChatWorkPolicyResponse](t, path+"/messages",
		`{"content":"Ask Hermes to write a review. Then read it back.",`+lead+`,"delegation_targets":[{`+target+`}]}`).Data
	if turn.Status != "completed" || !requestHasToolResult(captured.lastBody(), "call-read_file", "worker-proof-572") {
		t.Fatalf("lead could not verify the delegated write: status=%q task=%q", turn.Status, turn.TaskID)
	}
	reloaded := getJSON[struct {
		Data struct {
			Messages []struct {
				Role, Content string
				TaskID        string `json:"task_id"`
				Teammate      struct{ ID string }
			}
		}
	}](t, path).Data
	if len(reloaded.Messages) != 4 || reloaded.Messages[1].Content != "Delegation requested: Write review.txt in our workspace." || reloaded.Messages[2].Teammate.ID != id || reloaded.Messages[2].Role != "assistant" || reloaded.Messages[2].TaskID == turn.TaskID || reloaded.Messages[3].TaskID != turn.TaskID {
		t.Fatalf("incorrect transcript on reload: %+v", reloaded.Messages)
	}
}
