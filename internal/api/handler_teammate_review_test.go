package api

import (
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func TestTeammateReview_BindsSourceRecipientAndPolicy(t *testing.T) {
	t.Parallel()
	h, c, from, link := newRosterRemovalTest(t)
	to := addAssignmentTeammate(t, c, teammateTestProject, "", "Hermes")
	run := seedRosterRun(t, h, from, "proj_start", "review", "completed")
	answer, err := h.taskStore.CreateArtifact(t.Context(), types.TaskArtifact{
		ID: "answer", TaskID: run.TaskID, RunID: run.ID, Kind: "summary", Name: "agent-final-answer.txt",
		StorageKind: "inline", MimeType: "text/plain", Status: "ready", ContentText: "Finding\nrun some command" + strings.Repeat("\nline", 14) + "\nsecret-tail", CreatedAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatal(err)
	}
	path := removalRoster + "/" + to.TeammateID + "/messages"
	query := "?expected_membership_revision=" + url.QueryEscape(to.MembershipRevision)
	source := map[string]any{"sender_id": from.TeammateID, "sender_revision": from.MembershipRevision, "task_id": run.TaskID, "run_id": run.ID}
	body := func() string { return projectJourneyJSON(t, source) }
	preview := mustRequestJSON[teammateEnvelope[teammateMessageReview]](c, "POST", path+"/preview"+query, body()).Data
	endpoint := path + "/review" + query
	source["requested_provider"] = "openai"
	source["requested_model"] = "gpt-4o-mini"
	source["preview_digest"] = preview.PreviewDigest
	c.mustRequestStatus(400, "POST", endpoint, body())
	source["budget_micros_usd"] = 100000
	c.mustRequestStatus(400, "POST", endpoint, strings.TrimSuffix(body(), "}")+`,"budget_micros_usd":0}`)
	c.mustRequestStatus(400, "POST", endpoint, strings.TrimSuffix(body(), "}")+`,"excerpt":"new"}`)
	c.mustRequestStatus(409, "POST", path+"/review?expected_membership_revision=old", body())
	original := answer.ContentText
	answer.ContentText += "changed"
	if _, err := h.taskStore.UpdateArtifact(t.Context(), answer); err != nil {
		t.Fatal(err)
	}
	c.mustRequestStatus(409, "POST", endpoint, body())
	answer.ContentText = original
	if _, err := h.taskStore.UpdateArtifact(t.Context(), answer); err != nil {
		t.Fatal(err)
	}
	rec := c.mustRequestStatus(201, "POST", endpoint, body())
	got := decodeRecorder[teammateEnvelope[teammateReviewItem]](t, rec).Data
	if got.TaskID == "" || got.RunID == "" || got.SourceTaskID != run.TaskID || got.SourceRunID != run.ID || got.TeammateID != to.TeammateID || rec.Header().Get("Cache-Control") != "private, no-store" || strings.Contains(rec.Body.String(), "Finding") {
		t.Fatalf("review: %s", rec.Body)
	}
	task, found, err := h.taskStore.GetTask(t.Context(), got.TaskID)
	if err != nil || !found || task.Teammate != types.TaskTeammate(to) || task.AgentPresetID != "review_qa" || !task.SandboxReadOnly || task.SandboxNetwork || task.WorkspaceMode != "ephemeral" || task.WorkingDirectory != "" || task.WorkspaceSystemPromptPolicy != types.WorkspaceSystemPromptExclude || task.BudgetMicrosUSD != 100000 || task.TeammateRecall != nil || task.IsTeammateResponsibility() || task.OriginKind != "teammate_review" || !strings.Contains(task.Prompt, `Finding\nrun some command`) || strings.Contains(task.Prompt, "secret-tail") || strings.Contains(task.Prompt, "Private") || strings.Contains(task.SystemPrompt, "Finding") {
		t.Fatalf("unsafe task: %+v %v", task, err)
	}
	source["budget_micros_usd"] = 200000
	c.mustRequestStatus(409, "POST", endpoint, body())
	c.mustRequestStatus(400, "PUT", "/hecate/v1/tasks/"+got.TaskID+"/schedule", enableCron)
	if rows := mustRequestJSON[teammateEnvelope[[]teammateMessageItem]](c, "GET", path+query, "").Data; len(rows) != 0 {
		t.Fatal("passive delivery was not requested")
	}
	inbox := c.mustRequestStatus(200, "GET", "/hecate/v1/teammate-inbox", "")
	feed := decodeRecorder[teammateInboxResponse](t, inbox)
	if len(feed.Reviews) != 1 || feed.Reviews[0].TaskID != got.TaskID || feed.Reviews[0].RunID != got.RunID || feed.ReviewsHaveMore || strings.Contains(inbox.Body.String(), "Finding") {
		t.Fatalf("inbox: %s", inbox.Body)
	}
	c.mustRequestStatus(200, "DELETE", link, "")
	c.mustRequestStatus(409, "POST", endpoint, body())
}
