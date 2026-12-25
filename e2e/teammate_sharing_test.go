//go:build e2e

package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTeammateSharing_AssignmentE2E(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	upstream, captured := fakeChatBrowserUpstream(t, nil)
	base := gatewayServer(t,
		"HECATE_BACKEND=sqlite", "HECATE_TASK_APPROVAL_POLICIES=",
		"PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream,
		"PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel,
	)
	api := base + "/hecate/v1"
	route := fmt.Sprintf(`{"provider":"fake","model":%q}`, agentLoopE2EModel)
	probe := postJSONDecode[e2eModelToolProbeResponse](t, api+"/model-capabilities/tool-probes", route)
	if probe.Data.Verification == nil || probe.Data.Verification.Status != "supported" {
		t.Fatal("tool probe failed")
	}
	project := postJSONDecodeStatus[e2eProjectResponse](t, api+"/projects", e2eProjectLaunchJSON(t, map[string]string{
		"name": "Reviews", "workspace_path": root, "workspace_kind": "git", "default_workspace_mode": "in_place",
		"default_provider": "fake", "default_model": agentLoopE2EModel, "default_agent_profile": "review_qa",
	}), http.StatusCreated).Data.ID
	path := api + "/projects/" + project
	postJSONDecodeStatus[e2eProjectWorkRoleResponse](t, path+"/roles", `{"id":"reviewer","name":"Reviewer","default_driver_kind":"hecate_task"}`, http.StatusCreated)
	postJSONDecodeStatus[e2eProjectWorkItemResponse](t, path+"/work-items", `{"id":"work_review","title":"Review","status":"ready","owner_role_id":"reviewer"}`, http.StatusCreated)
	assignments := path + "/work-items/work_review/assignments"
	postJSONDecodeStatus[e2eProjectWorkAssignmentResponse](t, assignments, `{"id":"review","role_id":"reviewer","driver_kind":"hecate_task"}`, http.StatusCreated)
	member := func(name string) (string, string) {
		t.Helper()
		id := postJSONDecodeStatus[struct{ Data struct{ ID string } }](t, api+"/teammates", fmt.Sprintf(`{"name":%q}`, name), http.StatusCreated).Data.ID
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPut, path+"/roster/"+id, strings.NewReader(`{"role_id":"reviewer"}`))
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
			t.Fatalf("missing membership revision: HTTP %d", resp.StatusCode)
		}
		return id, roster.Data.Revision
	}
	source, sourceRev := member("Athena")
	recipient, recipientRev := member("Hermes")
	query := "?scope=project&project_id=" + project + "&expected_membership_revision="
	owner := api + "/teammates/" + source + "/memory"
	inbox := api + "/teammates/" + recipient + "/memory"
	type memory struct {
		Data struct {
			Revision        string
			Digest          string `json:"preview_digest"`
			Lessons, Shares []struct{ ID string }
			Received        []struct{ ID, Text string }
		}
	}
	change := func(cmd map[string]any) memory {
		t.Helper()
		preview := postJSONDecode[memory](t, owner+"/preview"+query+sourceRev, e2eProjectLaunchJSON(t, cmd))
		cmd["preview_digest"] = preview.Data.Digest
		return postJSONDecode[memory](t, owner+"/confirm"+query+sourceRev, e2eProjectLaunchJSON(t, cmd))
	}
	const advice = "Use the signed manifest for release verification"
	saved := change(map[string]any{"action": "add", "expected_revision": "", "text": advice}).Data
	if len(saved.Lessons) != 1 {
		t.Fatal("missing source lesson")
	}
	id := saved.Lessons[0].ID
	shared := change(map[string]any{
		"action": "share", "expected_revision": saved.Revision, "lesson_id": id, "version": 1,
		"recipient_id": recipient, "recipient_membership_revision": recipientRev,
	}).Data
	view := getJSON[memory](t, inbox+query+recipientRev).Data
	if len(shared.Shares) != 1 || len(view.Received) != 1 || view.Received[0].ID != shared.Shares[0].ID || view.Received[0].Text != advice || len(view.Lessons) != 0 {
		t.Fatal("expected a received reference, not a copied lesson")
	}
	review := postJSONDecode[struct {
		Data struct {
			Token string `json:"review_token"`
		}
	}](t, inbox+"/recall"+query+recipientRev, route).Data
	if review.Token == "" || len(capturedBodies(captured)) != 1 {
		t.Fatal("only the capability probe should reach the provider before launch")
	}
	ref := postJSONDecode[e2eProjectWorkAssignmentLaunchResponse](t, assignments+"/review/start", e2eProjectLaunchJSON(t, map[string]string{
		"teammate_id": recipient, "expected_membership_revision": recipientRev, "teammate_recall_token": review.Token,
	})).Data.ExecutionRef
	run := waitForE2ETaskRunTerminal(t, base, ref.TaskID, ref.RunID, 10*time.Second)
	wire := e2eProjectLaunchJSON(t, captured.lastBody())
	if run.Status != "completed" || strings.Count(wire, advice) != 1 || strings.Contains(wire, review.Token) || strings.Contains(wire, id) {
		t.Fatalf("expected exactly the approved advice in the provider request, run status: %s", run.Status)
	}
	runURL := api + "/tasks/" + ref.TaskID + "/runs/" + ref.RunID
	for _, url := range []string{runURL + "/context", assignments + "/review/context"} {
		receipt := string(e2eGetRaw(t, url, http.StatusOK))
		if strings.Contains(receipt, advice) || strings.Contains(receipt, review.Token) || strings.Contains(receipt, id) ||
			!strings.Contains(receipt, shared.Shares[0].ID) || !strings.Contains(receipt, `"status":"sent"`) {
			t.Fatalf("missing or disclosing receipt at %s", url)
		}
	}
	// A correction must invalidate the old disclosure, not authorize new wording.
	change(map[string]any{"action": "correct", "lesson_id": id, "expected_revision": shared.Revision, "text": "Replacement advice"})
	after := getJSON[memory](t, inbox+query+recipientRev).Data
	stale := postJSONDecodeStatus[struct{ Error struct{ Type string } }](t, runURL+"/retry", "{}", http.StatusConflict)
	if len(after.Received) != 0 || stale.Error.Type != "teammate.recall_stale" || len(capturedBodies(captured)) != 2 {
		t.Fatal("source correction should revoke access before retry dispatch")
	}
}
