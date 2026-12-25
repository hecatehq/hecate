//go:build e2e

package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTeammateLearningE2E(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "ui")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "bun.lock"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Script a read and a final answer per task. The fixture captures the
	// actual provider payload after tool execution as well as the first call.
	read := e2eBrowserCall{"read_file", `{"path":"ui/package.json"}`}
	upstream, captured := fakeChatBrowserUpstream(t, []e2eBrowserCall{read, {}, read, {}, read})
	api := gatewayServer(t,
		"HECATE_BACKEND=sqlite", "HECATE_TASK_APPROVAL_POLICIES=",
		"PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream,
		"PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel,
	) + "/hecate/v1"
	route := fmt.Sprintf(`{"provider":"fake","model":%q}`, agentLoopE2EModel)
	probe := postJSONDecode[e2eModelToolProbeResponse](t, api+"/model-capabilities/tool-probes", route)
	if probe.Data.Verification == nil || probe.Data.Verification.Status != "supported" {
		t.Fatal("tool probe failed")
	}
	project := postJSONDecodeStatus[e2eProjectResponse](t, api+"/projects", fmt.Sprintf(
		`{"name":"Learning","roots":[{"id":"main","path":%q,"kind":"local","active":true}]}`, root), http.StatusCreated).Data.ID
	member := postJSONDecodeStatus[struct{ Data struct{ ID string } }](t, api+"/teammates", `{"name":"Athena"}`, http.StatusCreated).Data.ID
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPut, api+"/projects/"+project+"/roster/"+member, strings.NewReader("{}"))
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
		t.Fatalf("roster membership missing: HTTP %d", resp.StatusCode)
	}

	type memory struct {
		Data struct {
			Revision    string
			Digest      string `json:"preview_digest"`
			Suggestions []struct {
				ID, Text, Directory, Manager string
				TaskCount                    int       `json:"task_count"`
				ExpiresAt                    time.Time `json:"expires_at"`
			}
			Lessons []struct {
				Status   string
				Versions []struct {
					Text      string
					Learned   bool
					ExpiresAt time.Time `json:"expires_at"`
				}
			}
		}
	}
	endpoint := api + "/teammates/" + member + "/memory"
	scope := "?scope=project&project_id=" + project + "&expected_membership_revision=" + roster.Data.Revision
	recallToken := func() string {
		t.Helper()
		return postJSONDecode[struct {
			Data struct {
				Token string `json:"review_token"`
			}
		}](t, endpoint+"/recall"+scope, route).Data.Token
	}
	recipient := fmt.Sprintf(`"teammate_id":%q,"expected_membership_revision":%q`, member, roster.Data.Revision)
	freshChat := func() string {
		t.Helper()
		chats := api + "/chat/sessions"
		session := postJSONDecode[e2eChatSessionResponse](t, chats, fmt.Sprintf(
			`{"agent_id":"hecate","provider":"fake","model":%q,"project_id":%q,"workspace":%q,%s}`, agentLoopE2EModel, project, root, recipient))
		return chats + "/" + session.Data.ID + "/messages"
	}
	inspect := func(manager string) string {
		t.Helper()
		manifest := fmt.Sprintf(`{"packageManager":%q,"description":"manifest-marker"}`, manager)
		if err := os.WriteFile(filepath.Join(dir, "package.json"), []byte(manifest), 0o600); err != nil {
			t.Fatal(err)
		}
		turn := postJSONDecode[e2eChatWorkPolicyResponse](t, freshChat(),
			`{"content":"Inspect the UI package.",`+recipient+`}`).Data
		if turn.Status != "completed" || turn.TaskID == "" || !requestHasToolResult(captured.lastBody(), "call-read_file", manager) {
			t.Fatalf("expected a successful package read, got %+v", turn)
		}
		return turn.TaskID
	}

	first := inspect("bun@1.3.13")
	if one := getJSON[memory](t, endpoint+scope).Data; len(one.Suggestions) != 0 || len(one.Lessons) != 0 {
		t.Fatal("one task should not teach or suggest")
	}
	second := inspect("bun@1.3.13")
	if second == first {
		t.Fatal("expected independent tasks")
	}
	raw := e2eGetRaw(t, endpoint+scope, http.StatusOK)
	for _, private := range []string{"manifest-marker", first, second} {
		if strings.Contains(string(raw), private) {
			t.Fatal("manifest text or internal task references leaked into suggestions")
		}
	}
	var review memory
	if err := json.Unmarshal(raw, &review); err != nil {
		t.Fatal(err)
	}
	book := review.Data
	if len(book.Suggestions) != 1 || len(book.Lessons) != 0 {
		t.Fatal("expected one private suggestion, not an adopted lesson")
	}
	s := book.Suggestions[0]
	if s.ID == "" || s.Text == "" || s.Directory != "ui" || s.Manager != "bun" || s.TaskCount != 2 || s.ExpiresAt.IsZero() {
		t.Fatal("expected a structured, expiring ui/Bun suggestion")
	}
	change := map[string]string{"action": "accept", "suggestion_id": s.ID, "expected_revision": book.Revision, "text": s.Text}
	preview := postJSONDecode[memory](t, endpoint+"/preview"+scope, e2eProjectLaunchJSON(t, change)).Data
	if preview.Digest == "" || len(getJSON[memory](t, endpoint+scope).Data.Lessons) != 0 || recallToken() != "" {
		t.Fatal("preview must not adopt a suggestion")
	}
	change["preview_digest"] = preview.Digest
	postJSONDecode[memory](t, endpoint+"/confirm"+scope, e2eProjectLaunchJSON(t, change))
	saved := getJSON[memory](t, endpoint+scope).Data
	if len(saved.Suggestions) != 0 || len(saved.Lessons) != 1 || saved.Lessons[0].Status != "saved" || len(saved.Lessons[0].Versions) != 1 {
		t.Fatal("expected exactly one saved lesson")
	}
	if v := saved.Lessons[0].Versions[0]; !v.Learned || v.Text != s.Text || !v.ExpiresAt.Equal(s.ExpiresAt) {
		t.Fatal("expected confirmed, evidence-linked lesson")
	}
	token := recallToken()
	if token == "" {
		t.Fatal("expected confirmed lesson to be available for explicit recall")
	}

	// Each fresh project chat gets a new managed copy. A contradictory
	// manifest must suspend the lesson, not authorize a different one.
	inspect("npm@11.0.0")
	if changed := getJSON[memory](t, endpoint+scope).Data; len(changed.Lessons) != 1 || changed.Lessons[0].Status != "needs_review" || len(changed.Suggestions) != 0 || recallToken() != "" {
		t.Fatal("conflicting package evidence should suspend the learned lesson")
	}
	stale := postJSONDecodeStatus[struct{ Error struct{ Type string } }](t, freshChat(),
		fmt.Sprintf(`{"content":"Use the lesson.","teammate_recall_token":%q,%s}`, token, recipient), http.StatusConflict)
	if stale.Error.Type != "teammate.recall_stale" {
		t.Fatal("a stale review should be rejected before dispatch")
	}
	bodies := capturedBodies(captured)
	wire := e2eProjectLaunchJSON(t, bodies)
	if len(bodies) != 7 || strings.Contains(wire, s.Text) || strings.Contains(wire, s.ID) {
		t.Fatal("expected one probe and six normal model calls without automatic recall")
	}
}
