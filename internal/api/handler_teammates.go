package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/pkg/types"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
)

type teammateRequest struct {
	Job           json.RawMessage `json:"job"`
	AgentPresetID *string         `json:"agent_preset_id"`
	Name          string          `json:"name"`
	Description   string          `json:"description"`
}

type teammateResponse struct {
	AgentPresetID     string                       `json:"agent_preset_id,omitempty"`
	ExecutionRevision string                       `json:"execution_revision,omitempty"`
	AgentPreset       *ChatAgentPresetSnapshotItem `json:"agent_preset,omitempty"`
	ID                string                       `json:"id"`
	Name              string                       `json:"name"`
	Description       string                       `json:"description,omitempty"`
	CreatedAt         time.Time                    `json:"created_at"`
	UpdatedAt         time.Time                    `json:"updated_at"`
}

func renderTeammate(item projectruntime.Teammate, execution chatapp.TeammateExecution) teammateResponse {
	resp := teammateResponse{
		ID: item.ID, Name: item.Name, Description: item.Description, AgentPresetID: item.AgentPresetID,
		CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt,
	}
	if item.AgentPresetID != "" && execution.Preset != nil && execution.Preset.ID == item.AgentPresetID {
		resp.ExecutionRevision = execution.Revision
		resp.AgentPreset = renderChatAgentPresetSnapshot(execution.Preset)
		resp.AgentPreset.Instructions = ""
	}
	return resp
}

type rosterMemberResponse struct {
	RemovalMode        string    `json:"removal_mode,omitempty"`
	MembershipRevision string    `json:"membership_revision"`
	ProjectID          string    `json:"project_id"`
	TeammateID         string    `json:"teammate_id"`
	RoleID             string    `json:"role_id,omitempty"`
	UpdatedAt          time.Time `json:"updated_at"`
}

type teammateDeletion struct {
	ID      string `json:"id"`
	Deleted bool   `json:"deleted"`
}

type teammateEnvelope[T any] struct {
	Object string `json:"object"`
	Data   T      `json:"data"`
}

func renderRosterMember(m projectruntime.RosterMember) rosterMemberResponse {
	resp := rosterMemberResponse{ProjectID: m.ProjectID, TeammateID: m.TeammateID, RoleID: m.RoleID, UpdatedAt: m.UpdatedAt, MembershipRevision: m.MembershipRevision}
	if m.Removal != nil {
		resp.RemovalMode = m.Removal.Mode
	}
	return resp
}

type TaskTeammateResponse struct {
	TeammateID         string `json:"teammate_id"`
	Name               string `json:"name"`
	RoleID             string `json:"role_id"`
	MembershipRevision string `json:"membership_revision"`
}

func renderTaskTeammate(t types.TaskTeammate) *TaskTeammateResponse {
	if t.TeammateID == "" {
		return nil
	}
	return &TaskTeammateResponse{TeammateID: t.TeammateID, Name: t.Name, RoleID: t.RoleID, MembershipRevision: t.MembershipRevision}
}

func writeTeammateResponse[T any](w http.ResponseWriter, status int, object string, data T) {
	w.Header().Set("Cache-Control", "private, no-store")
	WriteJSON(w, status, teammateEnvelope[T]{Object: object, Data: data})
}

func writeTeammateError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, projectapp.ErrTeammateName), errors.Is(err, projectapp.ErrTeammateDescription), errors.Is(err, projectapp.ErrRosterRole):
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
	case errors.Is(err, projectapp.ErrProjectNotFound):
		WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
	case errors.Is(err, projectruntime.ErrNotFound):
		WriteError(w, http.StatusNotFound, errCodeNotFound, "teammate or membership not found")
	case errors.Is(err, projectruntime.ErrTeammateJobChanged):
		WriteError(w, http.StatusConflict, errCodeConflict, err.Error())
	case errors.Is(err, projectruntime.ErrTeammateInUse):
		WriteError(w, http.StatusConflict, errCodeConflict, "Remove this teammate from every project before deleting them.")
	case errors.Is(err, projectruntime.ErrRosterChanged):
		WriteErrorDetails(w, http.StatusConflict, errCodeConflict, err.Error(), ErrorDetails{
			UserMessage: "This membership changed or is pending removal. Refresh the roster before trying again.",
		})
	case errors.Is(err, projectruntime.ErrInvalid):
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "invalid teammate or roster member")
	default:
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "could not access teammates or project roster")
	}
}

// Reject misspelled fields rather than treating an unrecognized role as
// a request to clear the existing responsibility.
func decodeTeammateRequest[T any](w http.ResponseWriter, r *http.Request) *T {
	var body *T
	raw, readErr := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if readErr != nil || !validSelectionKeys(raw) || decoder.Decode(&body) != nil || body == nil || decoder.Decode(new(any)) != io.EOF {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "expected one valid teammate or roster object")
		return nil
	}
	return body
}

func (h *Handler) startTeammateSpan(r *http.Request, operation string) (context.Context, trace.Span) {
	// Directory text and project or identity references do not belong in traces.
	return otel.Tracer("hecate/api").Start(r.Context(), operation, trace.WithAttributes(
		attribute.String("db.system.name", h.projectRuntime.Backend()),
		attribute.String("http.request.method", r.Method),
	))
}

func (h *Handler) HandleTeammates(w http.ResponseWriter, r *http.Request) {
	ctx, span := h.startTeammateSpan(r, "teammates.list")
	defer span.End()
	items, err := h.projectRuntime.ListTeammates(ctx)
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	// A stale binding remains visible and repairable. Never send preset
	// instructions, unrelated presets or external-agent settings here.
	profiles := make(map[string]chatapp.TeammateExecution)
	if h.agentProfiles != nil && slices.ContainsFunc(items, func(t projectruntime.Teammate) bool { return t.AgentPresetID != "" }) {
		if presets, err := h.agentProfiles.List(ctx); err == nil {
			for _, p := range presets {
				profiles[p.ID] = chatapp.TeammateProfile(p)
			}
		}
	}
	data := make([]teammateResponse, 0, len(items))
	for _, item := range items {
		data = append(data, renderTeammate(item, profiles[item.AgentPresetID]))
	}
	writeTeammateResponse(w, http.StatusOK, "teammates", data)
}

func (h *Handler) HandleCreateTeammate(w http.ResponseWriter, r *http.Request) {
	h.saveTeammate(w, r, "")
}

func (h *Handler) HandleUpdateTeammate(w http.ResponseWriter, r *http.Request) {
	h.saveTeammate(w, r, r.PathValue("teammate_id"))
}

func (h *Handler) saveTeammate(w http.ResponseWriter, r *http.Request, id string) {
	ctx, span := h.startTeammateSpan(r, "teammates.save")
	defer span.End()
	req := decodeTeammateRequest[teammateRequest](w, r)
	if req == nil {
		return
	}
	status, save := http.StatusOK, h.projectRuntime.UpdateTeammate
	if id == "" {
		id = newOpaqueTaskResourceID("teammate")
		status, save = http.StatusCreated, h.projectRuntime.CreateTeammate
	} else if req.AgentPresetID != nil {
		save = h.projectRuntime.UpdateTeammateWithPreset
	}
	var execution chatapp.TeammateExecution
	item, err := projectapp.NormalizeTeammate(id, req.Name, req.Description)
	if err == nil && req.Job != nil {
		fields := selectionFields(req.Job, "request_id", "instructions", "provider", "model")
		if status != http.StatusCreated || req.AgentPresetID != nil || len(fields) != 4 {
			writeTeammateError(w, projectruntime.ErrInvalid)
			return
		}
		job := projectapp.TeammateJob{RequestID: fields["request_id"], Instructions: fields["instructions"], Provider: fields["provider"], Model: fields["model"]}
		saved, policy, err := job.Create(ctx, h.projectRuntime, h.agentProfiles, item)
		if err != nil {
			writeTeammateError(w, err)
			return
		}
		execution = chatapp.TeammateProfile(policy)
		if saved.ID != item.ID {
			status = http.StatusOK
			current, err := h.chatApplication().TeammateExecution(ctx, saved.AgentPresetID)
			if err != nil || current.Revision != execution.Revision {
				writeTeammateError(w, projectruntime.ErrTeammateJobChanged)
				return
			}
		}
		writeTeammateResponse(w, status, "teammate", renderTeammate(saved, execution))
		return
	}
	if err == nil && req.AgentPresetID != nil {
		item.AgentPresetID = *req.AgentPresetID
		if item.AgentPresetID != strings.TrimSpace(item.AgentPresetID) {
			writeTeammateError(w, projectruntime.ErrInvalid)
			return
		}
		execution, err = h.chatApplication().TeammateExecution(ctx, item.AgentPresetID)
		if errors.Is(err, chatapp.ErrTeammatePresetUnavailable) {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
			return
		}
	}
	if err == nil {
		item, err = save(ctx, item)
	}
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	if req.AgentPresetID == nil && item.AgentPresetID != "" {
		// Metadata-only edits preserve even an unavailable binding.
		execution, _ = h.chatApplication().TeammateExecution(ctx, item.AgentPresetID)
	}
	writeTeammateResponse(w, status, "teammate", renderTeammate(item, execution))
}

func (h *Handler) HandleDeleteTeammate(w http.ResponseWriter, r *http.Request) {
	ctx, span := h.startTeammateSpan(r, "teammates.delete")
	defer span.End()
	id := strings.TrimSpace(r.PathValue("teammate_id"))
	var removed projectruntime.Teammate
	if h.connectedApps != nil && h.connectedApps.forget != nil {
		current, ok, err := h.projectRuntime.GetTeammate(ctx, id)
		if err != nil {
			writeTeammateError(w, err)
			return
		}
		if !ok {
			writeTeammateError(w, projectruntime.ErrNotFound)
			return
		}
		removed = current
	}
	if err := h.projectRuntime.DeleteTeammate(ctx, id); err != nil {
		writeTeammateError(w, err)
		return
	}
	if removed.ID != "" {
		if err := h.connectedApps.forget(ctx, removed); err != nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "The teammate was deleted. Revoke its app credentials with the providers because local cleanup could not be confirmed.")
			return
		}
	}
	writeTeammateResponse(w, http.StatusOK, "teammate.deleted", teammateDeletion{ID: id, Deleted: true})
}

func (h *Handler) projectRoster() projectapp.Roster {
	return projectapp.Roster{
		Store: h.projectRuntime,
		HasProject: func(ctx context.Context, id string) (bool, error) {
			if h.requiresEmbeddedCairnlineProjectReads() {
				_, found, err := (cairnlineProjectLookup{handler: h}).Get(ctx, id)
				return found, err
			}
			_, found, err := h.projects.Get(ctx, id)
			return found, err
		},
		HasRole: func(ctx context.Context, projectID, roleID string) (bool, error) {
			roles, err := h.renderProjectWorkRoles(ctx, projectID)
			return slices.ContainsFunc(roles, func(role ProjectWorkRoleResponse) bool {
				return role.ID == roleID && role.ProjectID == projectID
			}), err
		},
	}
}

func (h *Handler) HandleProjectRoster(w http.ResponseWriter, r *http.Request) {
	ctx, span := h.startTeammateSpan(r, "project.roster.list")
	defer span.End()
	items, err := h.projectRoster().List(ctx, r.PathValue("id"))
	if err == nil && slices.ContainsFunc(items, func(m projectruntime.RosterMember) bool {
		return m.Removal != nil && m.Removal.Mode == projectruntime.RosterRemovalFinish
	}) {
		if err = h.reconcileRosterDepartures(ctx, r.PathValue("id"), ""); err == nil {
			items, err = h.projectRuntime.ListRoster(ctx, r.PathValue("id"))
		}
	}
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	data := make([]rosterMemberResponse, 0, len(items))
	for _, item := range items {
		data = append(data, renderRosterMember(item))
	}
	writeTeammateResponse(w, http.StatusOK, "project_roster", data)
}

func (h *Handler) HandleSetRosterMember(w http.ResponseWriter, r *http.Request) {
	ctx, span := h.startTeammateSpan(r, "project.roster.set")
	defer span.End()
	req := decodeTeammateRequest[struct {
		RoleID string `json:"role_id"`
	}](w, r)
	if req == nil {
		return
	}
	lock := h.projectMutationGate.rosterLock(r.PathValue("id"))
	lock.Lock()
	member, err := h.projectRoster().Set(ctx, projectruntime.RosterMember{
		ProjectID: r.PathValue("id"), TeammateID: r.PathValue("teammate_id"), RoleID: req.RoleID,
	})
	lock.Unlock()
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	writeTeammateResponse(w, http.StatusOK, "project_roster_member", renderRosterMember(member))
}
