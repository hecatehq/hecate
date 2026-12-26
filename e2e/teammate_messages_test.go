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

func TestTeammateMessagesSQLiteRestart(t *testing.T) {
	var calls atomic.Int32
	upstream, captured := scriptedTaskUpstream(t, func(int) e2eBrowserCall { calls.Add(1); return e2eBrowserCall{} })
	dir := t.TempDir()
	start := func(t *testing.T) string {
		t.Helper()
		return gatewayServer(t, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH="+filepath.Join(dir, "messages.db"),
			"HECATE_TASK_APPROVAL_POLICIES=", "PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream,
			"PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel) + "/hecate/v1"
	}
	type receipt struct {
		ID, Excerpt string
		Digest      string `json:"preview_digest"`
	}
	var mailbox, query, id, request string
	var preview receipt
	if !t.Run("deliver", func(t *testing.T) {
		api := start(t)
		route := fmt.Sprintf(`{"provider":"fake","model":%q}`, agentLoopE2EModel)
		postJSONDecode[e2eModelToolProbeResponse](t, api+"/model-capabilities/tool-probes", route)
		project := postJSONDecodeStatus[e2eProjectResponse](t, api+"/projects", `{"name":"Delivery"}`, http.StatusCreated).Data.ID
		sender, srev := addProjectRosterMember(t, api, project, "Athena")
		recipient, rrev := addProjectRosterMember(t, api, project, "Hermes")
		chats := api + "/chat/sessions"
		member := fmt.Sprintf(`"teammate_id":%q,"expected_membership_revision":%q`, sender, srev)
		session := postJSONDecode[e2eChatSessionResponse](t, chats, fmt.Sprintf(
			`{"agent_id":"hecate","provider":"fake","model":%q,"project_id":%q,%s}`, agentLoopE2EModel, project, member))
		turn := postJSONDecode[e2eChatWorkPolicyResponse](t, chats+"/"+session.Data.ID+"/messages", `{"content":"Summarize your findings.",`+member+`}`).Data
		if turn.Status != "completed" || calls.Load() != 1 {
			t.Fatalf("turn: %s (%d calls)", turn.Status, calls.Load())
		}
		mailbox = "/projects/" + project + "/roster/" + recipient + "/messages"
		query = "?expected_membership_revision=" + url.QueryEscape(rrev)
		source := fmt.Sprintf(`"sender_id":%q,"sender_revision":%q,"task_id":%q,"run_id":%q`, sender, srev, turn.TaskID, turn.LatestRunID)
		preview = postJSONDecode[struct{ Data receipt }](t, api+mailbox+"/preview"+query, "{"+source+"}").Data
		if preview.Excerpt == "" || preview.Digest == "" {
			t.Fatal("missing review")
		}
		request = fmt.Sprintf(`{%s,"preview_digest":%q,"requested_provider":"fake","requested_model":%q,"budget_micros_usd":1000000}`, source, preview.Digest, agentLoopE2EModel)
		id = postJSONDecodeStatus[struct{ Data receipt }](t, api+mailbox+query, fmt.Sprintf(`{%s,"preview_digest":%q}`, source, preview.Digest), http.StatusCreated).Data.ID
		if id == "" {
			t.Fatal("missing receipt")
		}
	}) {
		return
	}
	type reviewRow struct {
		TaskID string `json:"task_id"`
		RunID  string `json:"run_id"`
		Status string
	}
	var review reviewRow
	if !t.Run("review", func(t *testing.T) {
		api := start(t)
		base := api + mailbox
		rows := getJSON[struct{ Data []receipt }](t, base+query).Data
		if len(rows) != 1 || rows[0].ID != id || rows[0].Excerpt != "" || rows[0].Digest != "" {
			t.Fatal("expected metadata only")
		}
		got := getJSON[struct{ Data receipt }](t, base+"/"+id+query).Data
		if got.Excerpt != preview.Excerpt || got.Digest != preview.Digest || calls.Load() != 1 {
			t.Fatal("message changed or model called")
		}
		review = postJSONDecodeStatus[struct{ Data reviewRow }](t, base+"/review"+query, request, http.StatusCreated).Data
		if review.RunID == "" || review.TaskID == "" {
			t.Fatalf("missing review run: %+v", review)
		}
		run := waitForE2ETaskRunTerminal(t, strings.TrimSuffix(api, "/hecate/v1"), review.TaskID, review.RunID, 15*time.Second)
		if run.Status != "completed" || calls.Load() != 2 {
			t.Fatalf("review: %+v (%d calls)", run, calls.Load())
		}
		last := captured.lastBody()
		if !strings.Contains(fmt.Sprint(last["messages"]), preview.Excerpt) || strings.Contains(fmt.Sprint(last["messages"]), "Summarize your findings.") || requestAdvertisedTool(last, "file_write") || requestAdvertisedTool(last, "shell_exec") {
			t.Fatal("expected only the reviewed excerpt and read-only tools")
		}
	}) {
		return
	}
	t.Run("inspect after restart", func(t *testing.T) {
		api := start(t)
		postJSONDecodeStatus[map[string]any](t, api+mailbox+"/review"+query, request, http.StatusConflict)
		inbox := getJSON[struct{ Reviews []reviewRow }](t, api+"/teammate-inbox")
		if len(inbox.Reviews) != 1 || inbox.Reviews[0].TaskID != review.TaskID || inbox.Reviews[0].RunID != review.RunID || inbox.Reviews[0].Status != "completed" || calls.Load() != 2 {
			t.Fatalf("unexpected reviews: %+v", inbox)
		}
	})
}
