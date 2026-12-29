//go:build e2e

package e2e

import (
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestTeammateResponsibilityFailureRestart(t *testing.T) {
	upstream, _ := scriptedTaskUpstream(t, func(int) e2eBrowserCall { return e2eBrowserCall{} })
	dir := t.TempDir()
	start := func(t *testing.T) string {
		t.Helper()
		return gatewayServer(t, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH="+filepath.Join(dir, "events.db"), "HECATE_TASK_APPROVAL_POLICIES=",
			"PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream, "PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel)
	}
	var taskID, sourceID, sourceRun string
	if !t.Run("fail the watched Task", func(t *testing.T) {
		host := start(t)
		api := host + "/hecate/v1"
		project := postJSONDecodeStatus[e2eProjectResponse](t, api+"/projects", `{"name":"Builds"}`, http.StatusCreated).Data.ID
		member, revision := addProjectRosterMember(t, api, project, "Athena")
		base := "/projects/" + project + "/roster/" + member + "/responsibilities"
		body := fmt.Sprintf(`{"title":"Build review","prompt":"Report risks","agent_preset_id":"review_qa","expected_membership_revision":%q,"requested_provider":"fake","requested_model":%q}`, revision, agentLoopE2EModel)
		taskID = postJSONDecodeStatus[e2eTaskResponse](t, api+base, body, http.StatusCreated).Data.ID
		work := t.TempDir()
		source := fmt.Sprintf(`{"title":"Build","prompt":"Build only","project_id":%q,"execution_kind":"shell","shell_command":"exit 1","working_directory":%q,"sandbox_allowed_root":%q,"workspace_mode":"in_place"}`, project, work, work)
		sourceID = postJSONDecode[e2eTaskResponse](t, api+"/tasks", source).Data.ID
		trigger := fmt.Sprintf(`{"kind":"task_failed","source_task_id":%q,"enabled":true}`, sourceID)
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPut, api+"/tasks/"+taskID+"/schedule", strings.NewReader(trigger))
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
			t.Fatalf("save failure trigger: %s %s", resp.Status, readBody(t, resp))
		}
		sourceRun = postJSONDecode[e2eTaskRunResponse](t, api+"/tasks/"+sourceID+"/start", `{}`).Data.ID
		if failed := waitForE2ETaskRunTerminal(t, host, sourceID, sourceRun, 10*time.Second); failed.Status != "failed" {
			t.Fatalf("source did not fail: %+v", failed)
		}
	}) {
		return
	}
	t.Run("dispatch after restart", func(t *testing.T) {
		host := start(t)
		path := host + "/hecate/v1/tasks/" + taskID + "/schedule/occurrences"
		for end := time.Now().Add(25 * time.Second); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
			rows := getJSON[struct {
				Data []struct {
					SourceTask string `json:"source_task_id"`
					SourceRun  string `json:"source_run_id"`
					RunID      string `json:"run_id"`
					Status     string `json:"status"`
				}
			}](t, path).Data
			if len(rows) == 0 || rows[0].Status == "claimed" {
				continue
			}
			if len(rows) != 1 || rows[0].SourceTask != sourceID || rows[0].SourceRun != sourceRun || rows[0].Status != "started" {
				t.Fatalf("failure occurrence: %+v", rows)
			}
			if run := waitForE2ETaskRunTerminal(t, host, taskID, rows[0].RunID, 15*time.Second); run.Status != "completed" || run.ModelCallCount == 0 {
				t.Fatalf("triggered Run: %+v", run)
			}
			return
		}
		t.Fatal("event was not dispatched")
	})
}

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

func TestTeammateResponsibilityInterruptedModelCall(t *testing.T) {
	t.Parallel()

	var calls atomic.Int32
	pause := make(chan struct{})
	release := make(chan struct{})
	upstream, _ := scriptedTaskUpstream(t, func(int) e2eBrowserCall {
		if calls.Add(1) == 1 {
			close(pause)
			select {
			case <-release:
			case <-time.After(30 * time.Second):
			}
		}
		return e2eBrowserCall{}
	})
	dir := t.TempDir()
	start := func(t *testing.T) string {
		return gatewayServer(t, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH="+filepath.Join(dir, "work.db"),
			"HECATE_TASK_QUEUE_LEASE_SECONDS=1", "PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream,
			"PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel)
	}
	var taskID, originalRun string
	type occurrences struct {
		Data []struct {
			Status string
			RunID  string `json:"run_id"`
		}
	}
	if !t.Run("kill_during_generation", func(t *testing.T) {
		host := start(t)
		api := host + "/hecate/v1"
		project := postJSONDecodeStatus[e2eProjectResponse](t, api+"/projects", `{"name":"Reports"}`, http.StatusCreated).Data.ID
		member, revision := addProjectRosterMember(t, api, project, "Athena")
		payload := fmt.Sprintf(`{"title":"Once","prompt":"Report risks","agent_preset_id":"review_qa","expected_membership_revision":%q,"requested_provider":"fake","requested_model":%q}`, revision, agentLoopE2EModel)
		taskID = postJSONDecodeStatus[e2eTaskResponse](t, api+"/projects/"+project+"/roster/"+member+"/responsibilities", payload, http.StatusCreated).Data.ID
		at := time.Now().UTC().Add(3 * time.Second)
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPut, api+"/tasks/"+taskID+"/schedule", strings.NewReader(fmt.Sprintf(`{"kind":"once","timezone":"UTC","run_at":%q,"enabled":true}`, at.Format(time.RFC3339Nano))))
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
			t.Fatalf("save timer %v %s", resp.Status, readBody(t, resp))
		}
		select {
		case <-pause:
		case <-time.After(30 * time.Second):
			t.Fatal("timed out waiting for the scheduled model request")
		}
		rows := getJSON[occurrences](t, api+"/tasks/"+taskID+"/schedule/occurrences").Data
		if len(rows) != 1 || rows[0].Status != "started" || rows[0].RunID == "" {
			t.Fatalf("expected one started occurrence, got %+v", rows)
		}
		originalRun = rows[0].RunID
		// gatewayServer kills the child here, before the provider returns.
	}) {
		close(release)
		return
	}
	close(release)
	t.Run("startup_recovery", func(t *testing.T) {
		host := start(t)
		api := host + "/hecate/v1"
		run := waitForE2ETaskRunTerminal(t, host, taskID, originalRun, 15*time.Second)
		rows := getJSON[occurrences](t, api+"/tasks/"+taskID+"/schedule/occurrences").Data
		if len(rows) != 1 || rows[0].RunID != originalRun || run.Status != "failed" ||
			!strings.Contains(run.LastError, "provider usage") || run.ModelCallCount != 0 || calls.Load() != 1 {
			t.Fatalf("interrupted run = %+v, occurrences = %+v, provider requests = %d", run, rows, calls.Load())
		}
		retry := postJSONDecode[e2eTaskRunResponse](t, api+"/tasks/"+taskID+"/runs/"+originalRun+"/retry", "{}").Data
		done := waitForE2ETaskRunTerminal(t, host, taskID, retry.ID, 15*time.Second)
		if retry.ID == originalRun || done.Status != "completed" || calls.Load() != 2 {
			t.Fatalf("explicit retry = %+v, provider requests = %d", done, calls.Load())
		}
	})
}
