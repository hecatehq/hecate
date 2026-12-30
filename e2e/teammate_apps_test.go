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

// This test never approves a write or contacts Slack. Kill the real gateway
// with an outstanding proposal, then reject it in a new process.
func TestTeammateApps_SlackBotReviewSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	const args = `{"channel":"C123456","text":"Please review this draft."}`
	const token = "xoxb-fake-restart"
	upstream, captured := scriptedTaskUpstream(t, func(int) e2eBrowserCall { return e2eBrowserCall{"slack_post", args} })
	start := func(t *testing.T) string {
		return gatewayServer(t, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH="+filepath.Join(dir, "apps.db"),
			"HECATE_TASK_APPROVAL_POLICIES=", "PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream,
			"PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel)
	}
	const path = "/hecate/v1/teammates/personal/apps"
	type status struct {
		Data struct {
			Apps []struct {
				ID, Revision            string
				Configured, Read, Write bool
			}
		}
	}
	var taskID string
	put := func(t *testing.T, url, body string) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), "PUT", url, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != 200 || strings.Contains(readBody(t, res), token) {
			t.Fatalf("unexpected app settings response, status %d", res.StatusCode)
		}
	}
	if !t.Run("request", func(t *testing.T) {
		base := start(t)
		put(t, base+"/hecate/v1/settings/app-accounts/personal/slack", fmt.Sprintf(`{"revision":"","credentials":{"access_token":%q}}`, token))
		var revision string
		for _, app := range getJSON[status](t, base+path).Data.Apps {
			if app.ID == "slack" && app.Configured && !app.Read && !app.Write {
				revision = app.Revision
			}
		}
		if revision == "" {
			t.Fatal("expected credentials without access")
		}
		put(t, base+path+"/slack", fmt.Sprintf(`{"revision":%q,"read":false,"write":true,"read_as_me":false}`, revision))
		probe := postJSONDecode[e2eModelToolProbeResponse](t, base+"/hecate/v1/model-capabilities/tool-probes", fmt.Sprintf(`{"provider":"fake","model":%q}`, agentLoopE2EModel))
		if probe.Data.Verification == nil || probe.Data.Verification.Status != "supported" {
			t.Fatal("tool probe failed")
		}
		chats := base + "/hecate/v1/chat/sessions"
		created := postJSONDecode[e2eChatWorkPolicyResponse](t, chats, fmt.Sprintf(`{"provider":"fake","model":%q,"teammate_id":"personal"}`, agentLoopE2EModel))
		postE2EChatMessageAsync(chats+"/"+created.Data.ID+"/messages", `{"content":"Post this draft for review"}`)
		linked := waitForE2EChatTaskLink(t, base, created.Data.ID, e2eChatWorkPolicyResponse{}, 10*time.Second)
		taskID = linked.Data.TaskID
		waitForE2ETaskRunStatus(t, base, taskID, linked.Data.LatestRunID, "awaiting_approval", 10*time.Second)
		model := captured.lastBody()
		body, err := json.Marshal(model)
		if err != nil || taskID == "" || strings.Contains(string(body), token) || !requestAdvertisedTool(model, "slack_post") || requestAdvertisedTool(model, "slack_history") || requestAdvertisedTool(model, "slack_user_history") {
			t.Fatal("incorrect bot permissions or credentials in provider request")
		}
	}) {
		return
	}
	t.Run("reject after restart", func(t *testing.T) {
		base := start(t)
		var found bool
		for _, app := range getJSON[status](t, base+path).Data.Apps {
			if app.ID == "slack" && app.Configured && app.Write && !app.Read {
				found = true
			}
		}
		if !found {
			t.Fatal("missing bot connection after restart")
		}
		pending := getJSON[struct {
			Data []struct {
				ID        string
				AppAction string   `json:"app_action"`
				Summary   []string `json:"action_summary"`
			}
		}](t, base+"/hecate/v1/approvals/pending").Data
		if len(pending) != 1 || pending[0].AppAction != "slack_post" || pending[0].Summary != nil {
			t.Fatal("expected a local inbox action name without the message")
		}
		approvals := base + "/hecate/v1/tasks/" + taskID + "/approvals"
		items := getJSON[struct {
			Data []struct {
				ID, Kind, Status string
				Summary          []string `json:"action_summary"`
			}
		}](t, approvals).Data
		if len(items) != 1 || items[0].Kind != "connected_app_write" || items[0].Status != "pending" || len(items[0].Summary) != 2 || items[0].Summary[0] != "slack_post" || items[0].Summary[1] != args {
			t.Fatalf("unexpected pending action: %+v", items)
		}
		if pending[0].ID != items[0].ID {
			t.Fatal("inbox opened a different approval")
		}
		resolve := approvals + "/" + items[0].ID + "/resolve"
		postJSONDecodeStatus[struct{}](t, resolve, `{"decision":"approve"}`, http.StatusConflict)
		postJSONDecode[struct{}](t, resolve, `{"decision":"reject"}`)
	})
}
