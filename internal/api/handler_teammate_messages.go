package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/projectruntime"
)

type teammateMessageItem struct {
	ID                string     `json:"id,omitempty"`
	ProjectID         string     `json:"project_id"`
	RecipientID       string     `json:"recipient_id"`
	RecipientRevision string     `json:"recipient_revision"`
	SenderID          string     `json:"sender_id"`
	SenderRevision    string     `json:"sender_revision"`
	TaskID            string     `json:"task_id"`
	RunID             string     `json:"run_id"`
	CreatedAt         *time.Time `json:"created_at,omitempty"`
}

type teammateMessageReview struct {
	teammateMessageItem
	Excerpt       string `json:"excerpt"`
	Truncated     bool   `json:"truncated"`
	PreviewDigest string `json:"preview_digest"`
}

func renderTeammateMessage(m projectruntime.TeammateMessage) teammateMessageItem {
	item := teammateMessageItem{ID: m.ID, ProjectID: m.Recipient.ProjectID, RecipientID: m.Recipient.TeammateID, RecipientRevision: m.Recipient.MembershipRevision,
		SenderID: m.Source.TeammateID, SenderRevision: m.Source.MembershipRevision, TaskID: m.TaskID, RunID: m.RunID}
	if !m.CreatedAt.IsZero() {
		item.CreatedAt = &m.CreatedAt
	}
	return item
}

func (h *Handler) HandlePreviewTeammateMessage(w http.ResponseWriter, r *http.Request) {
	h.teammateMailbox(w, r, true)
}

func (h *Handler) HandleTeammateMessages(w http.ResponseWriter, r *http.Request) {
	h.teammateMailbox(w, r, false)
}

func (h *Handler) teammateMailbox(w http.ResponseWriter, r *http.Request, preview bool) {
	w.Header().Set("Cache-Control", "private, no-store")
	if h.projectRuntime == nil || h.taskStore == nil || (h.projects == nil && !h.requiresEmbeddedCairnlineProjectReads()) {
		WriteError(w, http.StatusServiceUnavailable, errCodeGatewayError, "Teammate messages unavailable.")
		return
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	scope := projectapp.ExperienceScope{ProjectID: r.PathValue("id"), TeammateID: r.PathValue("teammate_id"), MembershipRevision: q.Get("expected_membership_revision")}
	if err != nil || len(q) != 1 || len(q["expected_membership_revision"]) != 1 || scope.MembershipRevision == "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "provide the current recipient membership revision")
		return
	}
	var req struct {
		SenderID       string `json:"sender_id"`
		SenderRevision string `json:"sender_revision"`
		TaskID         string `json:"task_id"`
		RunID          string `json:"run_id"`
		PreviewDigest  string `json:"preview_digest"`
	}
	if r.Method == http.MethodPost {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 8192))
		if err != nil || json.Unmarshal(body, &req, json.RejectUnknownMembers(true)) != nil || req.SenderRevision == "" || preview != (req.PreviewDigest == "") {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "provide a valid message source and the reviewed digest when sending")
			return
		}
	}
	ctx, span := h.startTeammateSpan(r, "teammates.mailbox")
	defer span.End()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	ctx, release, err := h.beginTeammateExperience(ctx, scope.ProjectID)
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	box := projectapp.Mailbox{Roster: h.projectRoster(), Tasks: h.taskStore}
	cmd := projectapp.MessageRequest{Recipient: scope, SenderID: req.SenderID, SenderRevision: req.SenderRevision, TaskID: req.TaskID, RunID: req.RunID}
	id := r.PathValue("message_id")
	var review projectapp.MessageReview
	var sent projectruntime.TeammateMessage
	var rows []projectruntime.TeammateMessage
	switch {
	case preview:
		review, err = box.Preview(ctx, cmd)
	case r.Method == http.MethodPost:
		sent, err = box.Deliver(ctx, cmd, req.PreviewDigest)
	case r.Method == http.MethodDelete:
		err = box.Dismiss(ctx, scope, id)
	case id != "":
		review, err = box.Open(ctx, scope, id)
	default:
		rows, err = box.List(ctx, scope)
	}
	release()
	switch {
	case errors.Is(err, projectapp.ErrMessageUnavailable), errors.Is(err, projectruntime.ErrMailboxFull), errors.Is(err, projectruntime.ErrMessageQueued):
		WriteError(w, http.StatusConflict, errCodeConflict, err.Error())
	case errors.Is(err, projectruntime.ErrNotFound):
		WriteError(w, http.StatusNotFound, errCodeNotFound, "message unavailable")
	case err != nil:
		writeTeammateError(w, err)
	case preview || review.Reference.ID != "":
		writeTeammateResponse(w, http.StatusOK, "teammate_message_review", teammateMessageReview{
			teammateMessageItem: renderTeammateMessage(review.Reference), Excerpt: review.Excerpt, Truncated: review.Truncated, PreviewDigest: review.Reference.Digest})
	case r.Method == http.MethodPost:
		writeTeammateResponse(w, http.StatusCreated, "teammate_message", renderTeammateMessage(sent))
	case r.Method == http.MethodDelete:
		w.WriteHeader(http.StatusNoContent)
	default:
		data := make([]teammateMessageItem, len(rows))
		for i, m := range rows {
			data[i] = renderTeammateMessage(m)
		}
		writeTeammateResponse(w, http.StatusOK, "teammate_messages", data)
	}
}
