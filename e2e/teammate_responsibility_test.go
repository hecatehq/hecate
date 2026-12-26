//go:build e2e

package e2e

import (
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Verify persistence through the real server, without waiting for a particular
// wall-clock minute. API tests advance the scheduler directly for dispatch.
func TestTeammateResponsibilitySQLiteRestart(t *testing.T) {
	upstream, _ := scriptedTaskUpstream(t, func(int) e2eBrowserCall { return e2eBrowserCall{} })
	dir := t.TempDir()
	start := func(t *testing.T) string {
		t.Helper()
		return gatewayServer(t, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH="+filepath.Join(dir, "work.db"), "HECATE_TASK_APPROVAL_POLICIES=",
			"PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream, "PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel)
	}
	var list, taskID string
	if !t.Run("schedule", func(t *testing.T) {
		api := start(t) + "/hecate/v1"
		project := postJSONDecodeStatus[e2eProjectResponse](t, api+"/projects", `{"name":"Release"}`, http.StatusCreated).Data.ID
		member, revision := addProjectRosterMember(t, api, project, "Athena")
		base := "/projects/" + project + "/roster/" + member + "/responsibilities"
		list = base + "?expected_membership_revision=" + url.QueryEscape(revision)
		body := fmt.Sprintf(`{"title":"Daily review","prompt":"Report risks","agent_preset_id":"review_qa","expected_membership_revision":%q,"requested_provider":"fake","requested_model":%q}`, revision, agentLoopE2EModel)
		taskID = postJSONDecodeStatus[struct{ Data struct{ ID string } }](t, api+base, body, http.StatusCreated).Data.ID
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPut, api+"/tasks/"+taskID+"/schedule", strings.NewReader(`{"kind":"cron","timezone":"UTC","cron_expression":"0 9 * * 1-5","enabled":false}`))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatal(resp.Status)
		}
	}) {
		return
	}
	t.Run("review and run", func(t *testing.T) {
		host := start(t)
		api := host + "/hecate/v1"
		tasks := getJSON[struct{ Data []struct{ ID, Title string } }](t, api+list)
		if len(tasks.Data) != 1 || tasks.Data[0].ID != taskID || tasks.Data[0].Title != "Daily review" {
			t.Fatalf("after restart: %+v", tasks)
		}
		path := api + "/tasks/" + taskID
		recorded := getJSON[struct {
			Data struct {
				Enabled bool
				Cron    string `json:"cron_expression"`
			}
		}](t, path+"/schedule").Data
		if recorded.Enabled || recorded.Cron != "0 9 * * 1-5" {
			t.Fatalf("schedule changed on restart: %+v", recorded)
		}
		started := postJSONDecode[e2eTaskRunResponse](t, path+"/start", `{}`)
		run := waitForE2ETaskRunTerminal(t, host, taskID, started.Data.ID, 15*time.Second)
		if run.Status != "completed" || run.ModelCallCount == 0 {
			t.Fatalf("run after restart = %+v", run)
		}
		inbox := getJSON[struct{ Reports []struct{ ID string } }](t, api+"/teammate-inbox")
		if inbox.Reports == nil || len(inbox.Reports) != 0 {
			t.Fatalf("manual run must not appear as scheduled work: %+v", inbox)
		}
	})
}
