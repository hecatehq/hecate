package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/projectlearning"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/pkg/types"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/codes"
)

// Never make a running Task wait on roster removal or project deletion.
// The store checks the frozen membership again in the same write as the CAS.
func (h *Handler) observeTeammatePackage(ctx context.Context, task types.Task, o projectlearning.Observation) {
	ctx, span := otel.Tracer("hecate/api").Start(ctx, "teammates.memory.observe")
	defer span.End()
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	ctx, release, ok, err := h.projectMutationGate.tryBegin(ctx, task.ProjectID)
	if !ok || err != nil {
		return
	}
	defer release()
	lock := h.projectMutationGate.rosterLock(task.ProjectID)
	if !lock.TryRLock() {
		return
	}
	defer lock.RUnlock()
	if err := h.projectRoster().ObservePackage(ctx, task, o); err != nil {
		span.SetStatus(codes.Error, "observation unavailable")
	}
}

type lessonVersionResponse struct {
	PackageDirectory string     `json:"package_directory,omitempty"`
	Learned          bool       `json:"learned,omitempty"`
	Text             string     `json:"text"`
	Source           string     `json:"source"`
	CreatedAt        time.Time  `json:"created_at"`
	ExpiresAt        *time.Time `json:"expires_at,omitempty"`
	Reusable         bool       `json:"reusable"`
}

type lessonResponse struct {
	ID       string                  `json:"id"`
	Status   string                  `json:"status"`
	Versions []lessonVersionResponse `json:"versions"`
}

type packageSuggestionResponse struct {
	ID         string    `json:"id"`
	Text       string    `json:"text"`
	Directory  string    `json:"directory"`
	Manager    string    `json:"manager"`
	TaskCount  int       `json:"task_count"`
	ObservedAt time.Time `json:"observed_at"`
	ExpiresAt  time.Time `json:"expires_at"`
}

type teammateShareResponse struct {
	ID                          string `json:"id"`
	LessonID                    string `json:"lesson_id"`
	Version                     int    `json:"version"`
	RecipientID                 string `json:"recipient_id"`
	RecipientMembershipRevision string `json:"recipient_membership_revision"`
}

type teammateReceivedResponse struct {
	ID                       string     `json:"id"`
	SourceID                 string     `json:"source_id"`
	SourceMembershipRevision string     `json:"source_membership_revision"`
	Version                  int        `json:"version"`
	Text                     string     `json:"text"`
	ExpiresAt                *time.Time `json:"expires_at,omitempty"`
}

type teammateMemoryResponse struct {
	Shares             []teammateShareResponse     `json:"shares,omitempty"`
	Received           []teammateReceivedResponse  `json:"received,omitempty"`
	Suggestions        []packageSuggestionResponse `json:"suggestions,omitempty"`
	TeammateID         string                      `json:"teammate_id"`
	Scope              string                      `json:"scope"`
	ProjectID          string                      `json:"project_id,omitempty"`
	MembershipRevision string                      `json:"membership_revision,omitempty"`
	Revision           string                      `json:"revision"`
	Lessons            []lessonResponse            `json:"lessons"`
	PreviewDigest      string                      `json:"preview_digest,omitempty"`
	PriorStatus        string                      `json:"prior_status,omitempty"`
}

func renderTeammateMemory(scope projectapp.ExperienceScope, view projectapp.MemoryView) teammateMemoryResponse {
	data := teammateMemoryResponse{Scope: "personal", TeammateID: scope.TeammateID, ProjectID: scope.ProjectID,
		MembershipRevision: scope.MembershipRevision, Revision: view.Book.Revision, PreviewDigest: view.PreviewDigest,
		PriorStatus: view.PriorStatus, Lessons: make([]lessonResponse, 0, len(view.Book.Lessons))}
	if scope.ProjectID != "" {
		data.Scope = "project"
		for _, grant := range view.Shares {
			data.Shares = append(data.Shares, teammateShareResponse{
				ID: grant.ID, LessonID: grant.LessonID, Version: grant.Version,
				RecipientID: grant.Recipient.TeammateID, RecipientMembershipRevision: grant.Recipient.MembershipRevision,
			})
		}
		for _, received := range view.Received {
			grant := received.Share
			item := teammateReceivedResponse{
				ID: grant.ID, SourceID: grant.Source.TeammateID, SourceMembershipRevision: grant.Source.MembershipRevision,
				Version: grant.Version, Text: received.Text,
			}
			if !grant.ExpiresAt.IsZero() {
				item.ExpiresAt = &grant.ExpiresAt
			}
			data.Received = append(data.Received, item)
		}
		for _, s := range view.Suggestions(scope) {
			data.Suggestions = append(data.Suggestions, packageSuggestionResponse{
				ID: s.ID, Text: s.Text, Directory: s.Directory, Manager: s.Manager,
				TaskCount: s.TaskCount, ObservedAt: s.ObservedAt, ExpiresAt: s.ExpiresAt,
			})
		}
	}
	for _, l := range view.Book.Lessons {
		item := lessonResponse{ID: l.ID, Status: projectapp.LessonStatus(l, scope, view.AsOf)}
		for _, v := range l.Versions {
			version := lessonVersionResponse{Text: v.Text, Source: v.Source, CreatedAt: v.CreatedAt, Reusable: v.Reusable}
			version.Learned = v.PackageDirectory != ""
			version.PackageDirectory = v.PackageDirectory
			if !v.ExpiresAt.IsZero() {
				version.ExpiresAt = &v.ExpiresAt
			}
			item.Versions = append(item.Versions, version)
		}
		data.Lessons = append(data.Lessons, item)
	}
	return data
}

func decodeMemoryChange(w http.ResponseWriter, r *http.Request, confirm, project bool) (projectapp.MemoryChange, string, bool) {
	var req struct {
		Action                      string     `json:"action"`
		ExpectedRevision            *string    `json:"expected_revision"`
		LessonID                    *string    `json:"lesson_id"`
		SuggestionID                *string    `json:"suggestion_id"`
		ShareID                     *string    `json:"share_id"`
		RecipientID                 *string    `json:"recipient_id"`
		RecipientMembershipRevision *string    `json:"recipient_membership_revision"`
		Version                     *int       `json:"version"`
		Text                        *string    `json:"text"`
		ExpiresAt                   *time.Time `json:"expires_at"`
		Reusable                    *bool      `json:"reusable"`
		PreviewDigest               *string    `json:"preview_digest"`
	}
	var c projectapp.MemoryChange
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
	if err != nil || json.Unmarshal(b, &req, json.RejectUnknownMembers(true)) != nil || req.ExpectedRevision == nil ||
		confirm != (req.PreviewDigest != nil) || (confirm && *req.PreviewDigest == "") ||
		(project && req.Reusable != nil) || (req.ExpiresAt != nil && req.ExpiresAt.IsZero()) {
		return c, "", false
	}
	c.Action, c.ExpectedRevision = req.Action, *req.ExpectedRevision
	if c.Action == "share" || c.Action == "retire" {
		if !project || req.Text != nil || req.SuggestionID != nil || req.ExpiresAt != nil {
			return c, "", false
		}
		if c.Action == "share" {
			if req.LessonID == nil || req.Version == nil || req.RecipientID == nil || req.RecipientMembershipRevision == nil || req.ShareID != nil {
				return c, "", false
			}
			c.RecipientID, c.RecipientMembershipRevision, c.Version = *req.RecipientID, *req.RecipientMembershipRevision, *req.Version
		} else {
			if req.ShareID == nil || req.RecipientID != nil || req.RecipientMembershipRevision != nil || req.LessonID != nil || req.Version != nil {
				return c, "", false
			}
			c.ShareID = *req.ShareID
		}
	} else if req.ShareID != nil || req.RecipientID != nil || req.RecipientMembershipRevision != nil || req.Version != nil {
		return c, "", false
	}
	if c.Action == "accept" || c.Action == "dismiss" {
		if !project || req.LessonID != nil || req.SuggestionID == nil || *req.SuggestionID == "" ||
			req.ExpiresAt != nil || (c.Action == "accept") != (req.Text != nil) {
			return c, "", false
		}
		c.SuggestionID = *req.SuggestionID
	} else if req.SuggestionID != nil || (c.Action != "add" && c.Action != "correct" && (req.Text != nil || req.Reusable != nil || req.ExpiresAt != nil)) {
		return c, "", false
	}
	if req.LessonID != nil {
		c.LessonID = *req.LessonID
	}
	if req.Text != nil {
		c.Text = *req.Text
	}
	if req.ExpiresAt != nil {
		c.ExpiresAt = req.ExpiresAt.UTC()
	}
	c.Reusable = req.Reusable != nil && *req.Reusable
	if confirm {
		return c, *req.PreviewDigest, true
	}
	return c, "", true
}

func (h *Handler) HandleTeammateMemory(w http.ResponseWriter, r *http.Request) {
	h.teammateMemory(w, r, "read")
}

func (h *Handler) HandlePreviewTeammateMemory(w http.ResponseWriter, r *http.Request) {
	h.teammateMemory(w, r, "preview")
}

func (h *Handler) HandleConfirmTeammateMemory(w http.ResponseWriter, r *http.Request) {
	h.teammateMemory(w, r, "confirm")
}

func (h *Handler) teammateMemory(w http.ResponseWriter, r *http.Request, op string) {
	ctx, span := h.startTeammateSpan(r, "teammates.memory."+op)
	defer span.End()
	w.Header().Set("Cache-Control", "private, no-store")
	scope, ok := teammateExperienceScope(r)
	if !ok {
		WriteError(w, 400, errCodeInvalidRequest, "choose personal scope or a project and current membership revision")
		return
	}
	var change projectapp.MemoryChange
	var digest string
	if op != "read" {
		change, digest, ok = decodeMemoryChange(w, r, op == "confirm", scope.ProjectID != "")
		if !ok {
			WriteError(w, 400, errCodeInvalidRequest, "invalid private lesson request")
			return
		}
	}
	ctx, release, err := h.beginTeammateExperience(ctx, scope.ProjectID)
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	defer release()
	var view projectapp.MemoryView
	if op == "read" {
		view, err = h.projectRoster().ReadMemory(ctx, scope)
	} else {
		view, err = h.projectRoster().ChangeMemory(ctx, scope, change, digest)
	}
	switch {
	case errors.Is(err, projectapp.ErrLesson):
		WriteError(w, 400, errCodeInvalidRequest, "invalid lesson change, expiry or notebook limit")
	case errors.Is(err, projectruntime.ErrMemoryChanged):
		WriteError(w, 409, errCodeConflict, "private memory changed; reload and review the change again")
	case err != nil:
		writeTeammateError(w, err)
	default:
		writeTeammateResponse(w, http.StatusOK, "teammate_memory", renderTeammateMemory(scope, view))
	}
}
