package api

import (
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func TestTeammateMessages_ReviewedDelivery(t *testing.T) {
	t.Parallel()
	h, c, from, link := newRosterRemovalTest(t)
	to := addAssignmentTeammate(t, c, teammateTestProject, "", "Hermes")
	other := addAssignmentTeammate(t, c, teammateTestProject, "", "Apollo")
	run := seedRosterRun(t, h, from, "proj_start", "review", "completed")
	answer, err := h.taskStore.CreateArtifact(t.Context(), types.TaskArtifact{
		ID: "answer", TaskID: run.TaskID, RunID: run.ID, Kind: "summary", Name: "agent-final-answer.txt",
		StorageKind: "inline", MimeType: "text/plain", Status: "ready", ContentText: "Finding\u202e\u2028/review" + strings.Repeat("\nline", 14) + "\nsecret-tail", CreatedAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatal(err)
	}
	path := func(m TaskTeammateResponse, action string) string {
		return removalRoster + "/" + m.TeammateID + "/messages" + action + "?expected_membership_revision=" + url.QueryEscape(m.MembershipRevision)
	}
	source := map[string]string{"sender_id": from.TeammateID, "sender_revision": from.MembershipRevision, "task_id": run.TaskID, "run_id": run.ID}
	preview := path(to, "/preview")
	body := projectJourneyJSON(t, source)
	c.mustRequestStatus(400, "POST", path(from, "/preview"), body)
	c.mustRequestStatus(400, "POST", preview, strings.TrimSuffix(body, "}")+`,"sender_id":"fake"}`)
	c.mustRequestStatus(400, "POST", preview, strings.TrimSuffix(body, "}")+`,"excerpt":"attempted substitution"}`)
	c.mustRequestStatus(400, "POST", path(to, ""), body)
	c.mustRequestStatus(400, "GET", path(to, "")+"&expected_membership_revision=old", "")
	c.mustRequestStatus(409, "POST", preview, strings.Replace(body, from.MembershipRevision, "expired", 1))
	c.mustRequestStatus(409, "POST", preview, strings.Replace(body, run.ID, "unrelated", 1))
	rec := c.mustRequestStatus(200, "POST", preview, body)
	reviewed := decodeRecorder[teammateEnvelope[teammateMessageReview]](t, rec).Data
	if rec.Header().Get("Cache-Control") != "private, no-store" || reviewed.PreviewDigest == "" || reviewed.ID != "" ||
		reviewed.SenderID != from.TeammateID || reviewed.RecipientID != to.TeammateID || !reviewed.Truncated || !strings.HasPrefix(reviewed.Excerpt, "Finding�\n/review") ||
		strings.Contains(rec.Body.String(), "secret") || strings.Contains(rec.Body.String(), "Private") {
		t.Fatalf("invalid review: %s", rec.Body)
	}
	source["preview_digest"] = reviewed.PreviewDigest
	submit := projectJourneyJSON(t, source)
	c.mustRequestStatus(409, "POST", path(other, ""), submit)
	original := answer.ContentText
	answer.ContentText = "replacement"
	if _, err := h.taskStore.UpdateArtifact(t.Context(), answer); err != nil {
		t.Fatal(err)
	}
	c.mustRequestStatus(409, "POST", path(to, ""), submit)
	answer.ContentText = original
	if _, err := h.taskStore.UpdateArtifact(t.Context(), answer); err != nil {
		t.Fatal(err)
	}
	sent := mustRequestJSONStatus[teammateEnvelope[teammateMessageItem]](c, 201, "POST", path(to, ""), submit).Data
	if sent.ID == "" || sent.CreatedAt == nil || sent.RunID != run.ID {
		t.Fatalf("missing receipt: %+v", sent)
	}
	c.mustRequestStatus(409, "POST", path(to, ""), submit)
	list := c.mustRequestStatus(200, "GET", path(to, ""), "")
	if list.Header().Get("Cache-Control") != "private, no-store" || strings.Contains(list.Body.String(), "Finding") || strings.Contains(list.Body.String(), "digest") ||
		!strings.Contains(list.Body.String(), sent.ID) {
		t.Fatalf("list must be metadata only: %s", list.Body)
	}
	c.mustRequestStatus(404, "GET", path(other, "/"+sent.ID), "")
	c.mustRequestStatus(404, "DELETE", path(other, "/"+sent.ID), "")
	message := path(to, "/"+sent.ID)
	opened := mustRequestJSON[teammateEnvelope[teammateMessageReview]](c, "GET", message, "").Data
	if opened.Excerpt != reviewed.Excerpt || opened.PreviewDigest != reviewed.PreviewDigest || opened.ID != sent.ID {
		t.Fatalf("review changed: %+v", opened)
	}
	c.mustRequestStatus(204, "DELETE", message, "")
	c.mustRequestStatus(404, "GET", message, "")
	second := mustRequestJSONStatus[teammateEnvelope[teammateMessageItem]](c, 201, "POST", path(to, ""), submit).Data
	c.mustRequestStatus(404, "DELETE", message, "")
	if err := h.taskStore.DeleteTask(t.Context(), run.TaskID); err != nil {
		t.Fatal(err)
	}
	c.mustRequestStatus(409, "GET", path(to, "/"+second.ID), "")
	c.mustRequestStatus(200, "DELETE", link, "")
	if rows := mustRequestJSON[teammateEnvelope[[]teammateMessageItem]](c, "GET", path(to, ""), "").Data; rows == nil || len(rows) != 0 {
		t.Fatal("sender removal did not clear mailbox")
	}
}
