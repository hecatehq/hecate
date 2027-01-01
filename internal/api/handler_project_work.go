package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/hecatehq/cairnline"
	"github.com/hecatehq/hecate/internal/projects"
	"github.com/hecatehq/hecate/internal/projectwork"
	"github.com/hecatehq/hecate/internal/projectworkapp"
)

type createProjectWorkRoleRequest struct {
	ID                  string   `json:"id,omitempty"`
	Name                string   `json:"name"`
	Description         string   `json:"description,omitempty"`
	Instructions        string   `json:"instructions,omitempty"`
	DefaultDriverKind   string   `json:"default_driver_kind,omitempty"`
	DefaultProvider     string   `json:"default_provider,omitempty"`
	DefaultModel        string   `json:"default_model,omitempty"`
	DefaultAgentProfile string   `json:"default_agent_profile,omitempty"`
	SkillIDs            []string `json:"skill_ids,omitempty"`
}

type updateProjectWorkRoleRequest struct {
	Name                *string  `json:"name,omitempty"`
	Description         *string  `json:"description,omitempty"`
	Instructions        *string  `json:"instructions,omitempty"`
	DefaultDriverKind   *string  `json:"default_driver_kind,omitempty"`
	DefaultProvider     *string  `json:"default_provider,omitempty"`
	DefaultModel        *string  `json:"default_model,omitempty"`
	DefaultAgentProfile *string  `json:"default_agent_profile,omitempty"`
	SkillIDs            []string `json:"skill_ids,omitempty"`
}

type createProjectWorkItemRequest struct {
	ID              string   `json:"id,omitempty"`
	Title           string   `json:"title"`
	Brief           string   `json:"brief,omitempty"`
	Status          string   `json:"status,omitempty"`
	Priority        string   `json:"priority,omitempty"`
	OwnerRoleID     string   `json:"owner_role_id,omitempty"`
	RootID          string   `json:"root_id,omitempty"`
	ReviewerRoleIDs []string `json:"reviewer_role_ids,omitempty"`
}

type updateProjectWorkItemRequest struct {
	Title           *string   `json:"title,omitempty"`
	Brief           *string   `json:"brief,omitempty"`
	Status          *string   `json:"status,omitempty"`
	Priority        *string   `json:"priority,omitempty"`
	OwnerRoleID     *string   `json:"owner_role_id,omitempty"`
	RootID          *string   `json:"root_id,omitempty"`
	ReviewerRoleIDs *[]string `json:"reviewer_role_ids,omitempty"`
}

type createProjectWorkAssignmentRequest struct {
	ID           string                                     `json:"id,omitempty"`
	RoleID       string                                     `json:"role_id"`
	RootID       string                                     `json:"root_id,omitempty"`
	DriverKind   string                                     `json:"driver_kind,omitempty"`
	Status       string                                     `json:"status,omitempty"`
	ExecutionRef *ProjectWorkAssignmentExecutionRefResponse `json:"execution_ref,omitempty"`
	StartedAt    string                                     `json:"started_at,omitempty"`
	CompletedAt  string                                     `json:"completed_at,omitempty"`
}

type updateProjectWorkAssignmentRequest struct {
	RoleID       *string                                    `json:"role_id,omitempty"`
	RootID       *string                                    `json:"root_id,omitempty"`
	DriverKind   *string                                    `json:"driver_kind,omitempty"`
	Status       *string                                    `json:"status,omitempty"`
	ExecutionRef *ProjectWorkAssignmentExecutionRefResponse `json:"execution_ref,omitempty"`
	StartedAt    *string                                    `json:"started_at,omitempty"`
	CompletedAt  *string                                    `json:"completed_at,omitempty"`
}

type startProjectWorkAssignmentRequest struct {
	TeammateRecallToken        *string `json:"teammate_recall_token,omitempty"`
	DriverKind                 string  `json:"driver_kind,omitempty"`
	TeammateID                 *string `json:"teammate_id,omitempty"`
	ExpectedMembershipRevision *string `json:"expected_membership_revision,omitempty"`
}

type createProjectWorkArtifactRequest struct {
	ID                     string `json:"id,omitempty"`
	AssignmentID           string `json:"assignment_id,omitempty"`
	Kind                   string `json:"kind"`
	Title                  string `json:"title,omitempty"`
	Body                   string `json:"body"`
	AuthorRoleID           string `json:"author_role_id,omitempty"`
	EvidenceSourceKind     string `json:"evidence_source_kind,omitempty"`
	EvidenceURL            string `json:"evidence_url,omitempty"`
	EvidenceExternalID     string `json:"evidence_external_id,omitempty"`
	EvidenceProvider       string `json:"evidence_provider,omitempty"`
	EvidenceTrustLabel     string `json:"evidence_trust_label,omitempty"`
	ReviewedAssignmentID   string `json:"reviewed_assignment_id,omitempty"`
	ReviewVerdict          string `json:"review_verdict,omitempty"`
	ReviewRisk             string `json:"review_risk,omitempty"`
	ReviewFollowUpRequired bool   `json:"review_follow_up_required,omitempty"`
}

type createProjectHandoffRequest struct {
	ID                    string   `json:"id,omitempty"`
	SourceAssignmentID    string   `json:"source_assignment_id,omitempty"`
	SourceRunID           string   `json:"source_run_id,omitempty"`
	SourceChatSessionID   string   `json:"source_chat_session_id,omitempty"`
	SourceMessageID       string   `json:"source_message_id,omitempty"`
	TargetRoleID          string   `json:"target_role_id,omitempty"`
	TargetAssignmentID    string   `json:"target_assignment_id,omitempty"`
	TargetWorkItemID      string   `json:"target_work_item_id,omitempty"`
	Title                 string   `json:"title"`
	Summary               string   `json:"summary"`
	RecommendedNextAction string   `json:"recommended_next_action"`
	LinkedArtifactIDs     []string `json:"linked_artifact_ids,omitempty"`
	LinkedMemoryIDs       []string `json:"linked_memory_ids,omitempty"`
	ContextRefs           []string `json:"context_refs,omitempty"`
	Status                string   `json:"status,omitempty"`
	ProvenanceKind        string   `json:"provenance_kind,omitempty"`
	TrustLabel            string   `json:"trust_label,omitempty"`
	CreatedByRoleID       string   `json:"created_by_role_id,omitempty"`
}

type updateProjectHandoffRequest struct {
	ExpectedUpdatedAt     string    `json:"expected_updated_at,omitempty"`
	SourceAssignmentID    *string   `json:"source_assignment_id,omitempty"`
	SourceRunID           *string   `json:"source_run_id,omitempty"`
	SourceChatSessionID   *string   `json:"source_chat_session_id,omitempty"`
	SourceMessageID       *string   `json:"source_message_id,omitempty"`
	TargetRoleID          *string   `json:"target_role_id,omitempty"`
	TargetAssignmentID    *string   `json:"target_assignment_id,omitempty"`
	TargetWorkItemID      *string   `json:"target_work_item_id,omitempty"`
	Title                 *string   `json:"title,omitempty"`
	Summary               *string   `json:"summary,omitempty"`
	RecommendedNextAction *string   `json:"recommended_next_action,omitempty"`
	LinkedArtifactIDs     *[]string `json:"linked_artifact_ids,omitempty"`
	LinkedMemoryIDs       *[]string `json:"linked_memory_ids,omitempty"`
	ContextRefs           *[]string `json:"context_refs,omitempty"`
	Status                *string   `json:"status,omitempty"`
	ProvenanceKind        *string   `json:"provenance_kind,omitempty"`
	TrustLabel            *string   `json:"trust_label,omitempty"`
	CreatedByRoleID       *string   `json:"created_by_role_id,omitempty"`
}

type updateProjectHandoffStatusRequest struct {
	ExpectedUpdatedAt string `json:"expected_updated_at,omitempty"`
	Status            string `json:"status"`
}

type deleteProjectHandoffRequest struct {
	ExpectedUpdatedAt string `json:"expected_updated_at"`
}

type acceptProjectHandoffWithFollowUpRequest struct {
	ExpectedUpdatedAt string `json:"expected_updated_at"`
	IdempotencyKey    string `json:"idempotency_key"`
	Intent            string `json:"intent"`
}

type ProjectWorkRolesResponse struct {
	Object string                    `json:"object"`
	Data   []ProjectWorkRoleResponse `json:"data"`
}

type ProjectWorkRoleResponse struct {
	ID                  string   `json:"id"`
	ProjectID           string   `json:"project_id"`
	Name                string   `json:"name"`
	Description         string   `json:"description,omitempty"`
	Instructions        string   `json:"instructions,omitempty"`
	DefaultDriverKind   string   `json:"default_driver_kind,omitempty"`
	DefaultProvider     string   `json:"default_provider,omitempty"`
	DefaultModel        string   `json:"default_model,omitempty"`
	DefaultAgentProfile string   `json:"default_agent_profile,omitempty"`
	SkillIDs            []string `json:"skill_ids,omitempty"`
	BuiltIn             bool     `json:"built_in"`
	ReadBackend         string   `json:"read_backend,omitempty"`
	CreatedAt           string   `json:"created_at,omitempty"`
	UpdatedAt           string   `json:"updated_at,omitempty"`
}

type ProjectWorkRoleEnvelope struct {
	Object string                  `json:"object"`
	Data   ProjectWorkRoleResponse `json:"data"`
}

type ProjectWorkItemsResponse struct {
	Object string                    `json:"object"`
	Data   []ProjectWorkItemResponse `json:"data"`
}

type ProjectWorkItemEnvelope struct {
	Object string                  `json:"object"`
	Data   ProjectWorkItemResponse `json:"data"`
}

type ProjectWorkItemResponse struct {
	ID              string                          `json:"id"`
	ProjectID       string                          `json:"project_id"`
	ReadBackend     string                          `json:"read_backend,omitempty"`
	Title           string                          `json:"title"`
	Brief           string                          `json:"brief,omitempty"`
	Status          string                          `json:"status"`
	Priority        string                          `json:"priority"`
	OwnerRoleID     string                          `json:"owner_role_id,omitempty"`
	RootID          string                          `json:"root_id,omitempty"`
	ReviewerRoleIDs []string                        `json:"reviewer_role_ids,omitempty"`
	Assignments     []ProjectWorkAssignmentResponse `json:"assignments,omitempty"`
	CreatedAt       string                          `json:"created_at"`
	UpdatedAt       string                          `json:"updated_at"`
}

type ProjectWorkAssignmentExecutionResponse struct {
	TaskID               string `json:"task_id,omitempty"`
	RunID                string `json:"run_id,omitempty"`
	TaskStatus           string `json:"task_status,omitempty"`
	RunStatus            string `json:"run_status,omitempty"`
	Status               string `json:"status,omitempty"`
	PendingApprovalCount int    `json:"pending_approval_count,omitempty"`
	StepCount            int    `json:"step_count,omitempty"`
	ApprovalCount        int    `json:"approval_count,omitempty"`
	ArtifactCount        int    `json:"artifact_count,omitempty"`
	Model                string `json:"model,omitempty"`
	Provider             string `json:"provider,omitempty"`
	LastError            string `json:"last_error,omitempty"`
	StartedAt            string `json:"started_at,omitempty"`
	FinishedAt           string `json:"finished_at,omitempty"`
	TraceID              string `json:"trace_id,omitempty"`
	Missing              bool   `json:"missing,omitempty"`
}

type ProjectWorkAssignmentExecutionRefResponse struct {
	Kind                 string `json:"kind"`
	TaskID               string `json:"task_id,omitempty"`
	RunID                string `json:"run_id,omitempty"`
	ChatSessionID        string `json:"chat_session_id,omitempty"`
	MessageID            string `json:"message_id,omitempty"`
	ContextSnapshotID    string `json:"context_snapshot_id,omitempty"`
	Status               string `json:"status,omitempty"`
	PendingApprovalCount int    `json:"pending_approval_count,omitempty"`
	TraceID              string `json:"trace_id,omitempty"`
	Missing              bool   `json:"missing,omitempty"`
}

type ProjectWorkAssignmentsResponse struct {
	Object string                          `json:"object"`
	Data   []ProjectWorkAssignmentResponse `json:"data"`
}

type ProjectWorkAssignmentEnvelope struct {
	Object string                        `json:"object"`
	Data   ProjectWorkAssignmentResponse `json:"data"`
}

type ProjectWorkAssignmentResponse struct {
	ReplacesAssignmentID string                                     `json:"replaces_assignment_id,omitempty"`
	ReplacementReason    string                                     `json:"replacement_reason,omitempty"`
	ClaimedBy            string                                     `json:"claimed_by,omitempty"`
	ClaimExpiresAt       string                                     `json:"claim_expires_at,omitempty"`
	Teammate             *TaskTeammateResponse                      `json:"teammate,omitempty"`
	ID                   string                                     `json:"id"`
	ProjectID            string                                     `json:"project_id"`
	WorkItemID           string                                     `json:"work_item_id"`
	ReadBackend          string                                     `json:"read_backend,omitempty"`
	RoleID               string                                     `json:"role_id"`
	RootID               string                                     `json:"root_id,omitempty"`
	DriverKind           string                                     `json:"driver_kind"`
	Status               string                                     `json:"status"`
	CreatedAt            string                                     `json:"created_at"`
	UpdatedAt            string                                     `json:"updated_at"`
	StartedAt            string                                     `json:"started_at,omitempty"`
	CompletedAt          string                                     `json:"completed_at,omitempty"`
	ExecutionRef         *ProjectWorkAssignmentExecutionRefResponse `json:"execution_ref,omitempty"`
	Execution            *ProjectWorkAssignmentExecutionResponse    `json:"execution,omitempty"`
}

type ProjectWorkArtifactsResponse struct {
	Object string                        `json:"object"`
	Data   []ProjectWorkArtifactResponse `json:"data"`
}

type ProjectWorkArtifactEnvelope struct {
	Object string                      `json:"object"`
	Data   ProjectWorkArtifactResponse `json:"data"`
}

type ProjectWorkArtifactResponse struct {
	ID                     string `json:"id"`
	ProjectID              string `json:"project_id"`
	WorkItemID             string `json:"work_item_id"`
	ReadBackend            string `json:"read_backend,omitempty"`
	AssignmentID           string `json:"assignment_id,omitempty"`
	Kind                   string `json:"kind"`
	Title                  string `json:"title,omitempty"`
	Body                   string `json:"body"`
	AuthorRoleID           string `json:"author_role_id,omitempty"`
	EvidenceSourceKind     string `json:"evidence_source_kind,omitempty"`
	EvidenceURL            string `json:"evidence_url,omitempty"`
	EvidenceExternalID     string `json:"evidence_external_id,omitempty"`
	EvidenceProvider       string `json:"evidence_provider,omitempty"`
	EvidenceTrustLabel     string `json:"evidence_trust_label,omitempty"`
	ReviewedAssignmentID   string `json:"reviewed_assignment_id,omitempty"`
	ReviewVerdict          string `json:"review_verdict,omitempty"`
	ReviewRisk             string `json:"review_risk,omitempty"`
	ReviewFollowUpRequired bool   `json:"review_follow_up_required,omitempty"`
	CreatedAt              string `json:"created_at"`
	UpdatedAt              string `json:"updated_at"`
}

type ProjectHandoffsResponse struct {
	Object string                   `json:"object"`
	Data   []ProjectHandoffResponse `json:"data"`
}

type ProjectHandoffEnvelope struct {
	Object string                 `json:"object"`
	Data   ProjectHandoffResponse `json:"data"`
}

type ProjectHandoffFollowUpEnvelope struct {
	Object string                         `json:"object"`
	Data   ProjectHandoffFollowUpResponse `json:"data"`
}

type ProjectHandoffFollowUpResponse struct {
	Handoff    ProjectHandoffResponse        `json:"handoff"`
	Assignment ProjectWorkAssignmentResponse `json:"assignment"`
	Outcome    string                        `json:"outcome"`
	Replayed   bool                          `json:"replayed"`
}

type ProjectHandoffResponse struct {
	ID                    string   `json:"id"`
	ProjectID             string   `json:"project_id"`
	WorkItemID            string   `json:"work_item_id"`
	ReadBackend           string   `json:"read_backend,omitempty"`
	SourceAssignmentID    string   `json:"source_assignment_id,omitempty"`
	SourceRunID           string   `json:"source_run_id,omitempty"`
	SourceChatSessionID   string   `json:"source_chat_session_id,omitempty"`
	SourceMessageID       string   `json:"source_message_id,omitempty"`
	TargetRoleID          string   `json:"target_role_id,omitempty"`
	TargetAssignmentID    string   `json:"target_assignment_id,omitempty"`
	TargetWorkItemID      string   `json:"target_work_item_id,omitempty"`
	Title                 string   `json:"title"`
	Summary               string   `json:"summary"`
	RecommendedNextAction string   `json:"recommended_next_action"`
	LinkedArtifactIDs     []string `json:"linked_artifact_ids,omitempty"`
	LinkedMemoryIDs       []string `json:"linked_memory_ids,omitempty"`
	ContextRefs           []string `json:"context_refs,omitempty"`
	Status                string   `json:"status"`
	ProvenanceKind        string   `json:"provenance_kind"`
	TrustLabel            string   `json:"trust_label"`
	CreatedByRoleID       string   `json:"created_by_role_id,omitempty"`
	CreatedAt             string   `json:"created_at"`
	UpdatedAt             string   `json:"updated_at"`
	StatusChangedAt       string   `json:"status_changed_at"`
}

func (h *Handler) HandleProjectActivity(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	strictEmbeddedRead := h.projectReadRoutesUseCairnlineReadModel() && h.requiresEmbeddedCairnlineProjectReads()
	if !strictEmbeddedRead && !h.requireProject(w, r, projectID) {
		return
	}
	activity, err := h.renderProjectActivity(r.Context(), projectID)
	if err != nil {
		if errors.Is(err, projects.ErrNotFound) {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
			return
		}
		writeProjectReadRenderError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, ProjectActivityEnvelope{Object: "project_activity", Data: activity})
}

func (h *Handler) HandleProjectWorkRoles(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	if !h.requiresEmbeddedCairnlineProjectReads() && !h.requireProject(w, r, projectID) {
		return
	}
	data, err := h.renderProjectWorkRoles(r.Context(), projectID)
	if err != nil {
		if errors.Is(err, projects.ErrNotFound) || errors.Is(err, cairnline.ErrNotFound) {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
			return
		}
		writeProjectReadRenderError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, ProjectWorkRolesResponse{Object: "project_roles", Data: data})
}

func (h *Handler) HandleCreateProjectWorkRole(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	usesCairnlineAuthority := h.projectRoleWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProject(w, r, projectID) {
		return
	}
	var req createProjectWorkRoleRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	cmd := projectworkapp.CreateRoleCommand{
		ID:                  req.ID,
		Name:                req.Name,
		Description:         req.Description,
		Instructions:        req.Instructions,
		DefaultDriverKind:   req.DefaultDriverKind,
		DefaultProvider:     req.DefaultProvider,
		DefaultModel:        req.DefaultModel,
		DefaultAgentProfile: req.DefaultAgentProfile,
		SkillIDs:            req.SkillIDs,
	}
	var role projectwork.AgentRoleProfile
	var err error
	if usesCairnlineAuthority {
		role, err = h.createProjectWorkRoleWithCairnlineAuthority(r.Context(), projectID, cmd)
	} else {
		role, err = h.projectWorkApplication().CreateRole(r.Context(), projectID, cmd)
	}
	if !writeProjectWorkError(w, err) {
		return
	}
	if !usesCairnlineAuthority {
		h.mirrorProjectRoleByIDToCairnline(r.Context(), "project_role_create", projectID, role)
	}
	projected := renderProjectWorkRole(role)
	if usesCairnlineAuthority {
		projected.ReadBackend = "cairnline"
	}
	WriteJSON(w, http.StatusCreated, ProjectWorkRoleEnvelope{Object: "project_role", Data: projected})
}

func (h *Handler) HandleUpdateProjectWorkRole(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	usesCairnlineAuthority := h.projectRoleWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProject(w, r, projectID) {
		return
	}
	var req updateProjectWorkRoleRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	cmd := projectworkapp.UpdateRoleCommand{
		Name:                req.Name,
		Description:         req.Description,
		Instructions:        req.Instructions,
		DefaultDriverKind:   req.DefaultDriverKind,
		DefaultProvider:     req.DefaultProvider,
		DefaultModel:        req.DefaultModel,
		DefaultAgentProfile: req.DefaultAgentProfile,
		SkillIDs:            req.SkillIDs,
	}
	var role projectwork.AgentRoleProfile
	var err error
	if usesCairnlineAuthority {
		role, err = h.updateProjectWorkRoleWithCairnlineAuthority(r.Context(), projectID, r.PathValue("role_id"), cmd)
	} else {
		role, err = h.projectWorkApplication().UpdateRole(r.Context(), projectID, r.PathValue("role_id"), cmd)
	}
	if !writeProjectWorkError(w, err) {
		return
	}
	if !usesCairnlineAuthority {
		h.mirrorProjectRoleByIDToCairnline(r.Context(), "project_role_update", projectID, role)
	}
	projected := renderProjectWorkRole(role)
	if usesCairnlineAuthority {
		projected.ReadBackend = "cairnline"
	}
	WriteJSON(w, http.StatusOK, ProjectWorkRoleEnvelope{Object: "project_role", Data: projected})
}

func (h *Handler) HandleDeleteProjectWorkRole(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	lock := h.projectMutationGate.rosterLock(projectID)
	lock.Lock()
	defer lock.Unlock()
	usesCairnlineAuthority := h.projectRoleWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProject(w, r, projectID) {
		return
	}
	if usesCairnlineAuthority {
		if err := h.deleteProjectWorkRoleWithCairnlineAuthority(r.Context(), projectID, r.PathValue("role_id")); !writeProjectWorkError(w, err) {
			return
		}
	} else {
		role, roleLoaded := h.projectWorkRoleForCairnlineMirror(r.Context(), "project_role_delete", projectID, r.PathValue("role_id"))
		if err := h.projectWorkApplication().DeleteRole(r.Context(), projectID, r.PathValue("role_id")); !writeProjectWorkError(w, err) {
			return
		}
		if roleLoaded {
			h.mirrorProjectRoleDeleteToCairnline(r.Context(), "project_role_delete", role)
		}
		if err := h.deleteProjectRoleRuntimeDefaults(r.Context(), projectID, r.PathValue("role_id")); !writeProjectWorkError(w, err) {
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) HandleProjectWorkItems(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	if !h.requiresEmbeddedCairnlineProjectReads() && !h.requireProject(w, r, projectID) {
		return
	}
	data, err := h.renderProjectWorkItems(r.Context(), projectID)
	if err != nil {
		if errors.Is(err, projects.ErrNotFound) || errors.Is(err, cairnline.ErrNotFound) {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
			return
		}
		writeProjectReadRenderError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, ProjectWorkItemsResponse{Object: "project_work_items", Data: data})
}

func (h *Handler) HandleCreateProjectWorkItem(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	usesCairnlineAuthority := h.projectWorkItemWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProject(w, r, projectID) {
		return
	}
	var req createProjectWorkItemRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if !usesCairnlineAuthority && !h.requireProjectRootRef(w, r, projectID, req.RootID) {
		return
	}
	cmd := projectworkapp.CreateWorkItemCommand{
		ID:              req.ID,
		Title:           req.Title,
		Brief:           req.Brief,
		Status:          req.Status,
		Priority:        req.Priority,
		OwnerRoleID:     req.OwnerRoleID,
		RootID:          req.RootID,
		ReviewerRoleIDs: req.ReviewerRoleIDs,
	}
	var item projectwork.WorkItem
	var err error
	if usesCairnlineAuthority {
		item, err = h.createProjectWorkItemWithCairnlineAuthority(r.Context(), projectID, cmd)
	} else {
		item, err = h.projectWorkApplication().CreateWorkItem(r.Context(), projectID, cmd)
	}
	if !writeProjectWorkError(w, err) {
		return
	}
	if !usesCairnlineAuthority {
		h.mirrorProjectWorkItemByIDToCairnline(r.Context(), "project_work_item_create", projectID, item)
	}
	projected, err := h.renderProjectedProjectWorkItem(r.Context(), item)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	if usesCairnlineAuthority {
		projected.ReadBackend = "cairnline"
		markProjectWorkAssignmentReadBackend(projected.Assignments, "cairnline")
	}
	WriteJSON(w, http.StatusCreated, ProjectWorkItemEnvelope{Object: "project_work_item", Data: projected})
}

func (h *Handler) HandleProjectWorkItem(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	if !h.requiresEmbeddedCairnlineProjectReads() && !h.requireProject(w, r, projectID) {
		return
	}
	if h.projectReadRoutesUseCairnlineReadModel() {
		projected, err := h.renderCairnlineProjectWorkItem(r.Context(), projectID, r.PathValue("work_item_id"))
		if err != nil {
			if errors.Is(err, projects.ErrNotFound) || errors.Is(err, cairnline.ErrNotFound) {
				WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
				return
			}
			if errors.Is(err, projectwork.ErrNotFound) {
				WriteError(w, http.StatusNotFound, errCodeNotFound, "work item not found")
				return
			}
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		}
		WriteJSON(w, http.StatusOK, ProjectWorkItemEnvelope{Object: "project_work_item", Data: projected})
		return
	}
	item, ok, err := h.projectWork.GetWorkItem(r.Context(), projectID, r.PathValue("work_item_id"))
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	if !ok {
		WriteError(w, http.StatusNotFound, errCodeNotFound, "work item not found")
		return
	}
	projected, err := h.renderProjectedProjectWorkItem(r.Context(), item)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	projected.ReadBackend = "hecate"
	markProjectWorkAssignmentReadBackend(projected.Assignments, "hecate")
	WriteJSON(w, http.StatusOK, ProjectWorkItemEnvelope{Object: "project_work_item", Data: projected})
}

func (h *Handler) HandleUpdateProjectWorkItem(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	usesCairnlineAuthority := h.projectWorkItemWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProject(w, r, projectID) {
		return
	}
	var req updateProjectWorkItemRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if !usesCairnlineAuthority && req.RootID != nil && !h.requireProjectRootRef(w, r, projectID, *req.RootID) {
		return
	}
	cmd := projectworkapp.UpdateWorkItemCommand{
		Title:           req.Title,
		Brief:           req.Brief,
		Status:          req.Status,
		Priority:        req.Priority,
		OwnerRoleID:     req.OwnerRoleID,
		RootID:          req.RootID,
		ReviewerRoleIDs: req.ReviewerRoleIDs,
	}
	var item projectwork.WorkItem
	var err error
	if usesCairnlineAuthority {
		item, err = h.updateProjectWorkItemWithCairnlineAuthority(r.Context(), projectID, r.PathValue("work_item_id"), cmd)
	} else {
		item, err = h.projectWorkApplication().UpdateWorkItem(r.Context(), projectID, r.PathValue("work_item_id"), cmd)
	}
	if !writeProjectWorkError(w, err) {
		return
	}
	if !usesCairnlineAuthority {
		h.mirrorProjectWorkItemByIDToCairnline(r.Context(), "project_work_item_update", projectID, item)
	}
	projected, err := h.renderProjectedProjectWorkItem(r.Context(), item)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	if usesCairnlineAuthority {
		projected.ReadBackend = "cairnline"
		markProjectWorkAssignmentReadBackend(projected.Assignments, "cairnline")
	}
	WriteJSON(w, http.StatusOK, ProjectWorkItemEnvelope{Object: "project_work_item", Data: projected})
}

func (h *Handler) HandleDeleteProjectWorkItem(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	usesCairnlineAuthority := h.projectWorkItemWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProject(w, r, projectID) {
		return
	}
	var err error
	if usesCairnlineAuthority {
		err = h.deleteProjectWorkItemWithCairnlineAuthority(r.Context(), projectID, r.PathValue("work_item_id"))
	} else {
		err = h.projectWorkApplication().DeleteWorkItem(r.Context(), projectID, r.PathValue("work_item_id"))
	}
	if !writeProjectWorkError(w, err) {
		return
	}
	if !usesCairnlineAuthority {
		h.mirrorProjectWorkItemDeleteToCairnline(r.Context(), "project_work_item_delete", projectID, r.PathValue("work_item_id"))
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) HandleProjectWorkAssignments(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	if h.projectReadRoutesUseCairnlineReadModel() {
		data, err := h.renderCairnlineProjectWorkAssignments(r.Context(), projectID, workItemID)
		if err != nil {
			if errors.Is(err, projects.ErrNotFound) || errors.Is(err, cairnline.ErrNotFound) {
				WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
				return
			}
			if errors.Is(err, projectwork.ErrNotFound) {
				WriteError(w, http.StatusNotFound, errCodeNotFound, "work item not found")
				return
			}
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		}
		WriteJSON(w, http.StatusOK, ProjectWorkAssignmentsResponse{Object: "project_assignments", Data: data})
		return
	}
	if !h.requireProjectWorkItem(w, r, projectID, workItemID) {
		return
	}
	items, err := h.projectWork.ListAssignments(r.Context(), projectwork.AssignmentFilter{ProjectID: projectID, WorkItemID: workItemID})
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	data := make([]ProjectWorkAssignmentResponse, 0, len(items))
	for _, item := range items {
		projected, err := h.renderProjectedProjectWorkAssignment(r.Context(), item)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		}
		projected.ReadBackend = "hecate"
		data = append(data, projected)
	}
	WriteJSON(w, http.StatusOK, ProjectWorkAssignmentsResponse{Object: "project_assignments", Data: data})
}

func (h *Handler) HandleCreateProjectWorkAssignment(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	usesCairnlineAuthority := h.projectAssignmentWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProjectWorkItem(w, r, projectID, workItemID) {
		return
	}
	var req createProjectWorkAssignmentRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if !usesCairnlineAuthority && !h.requireProjectRootRef(w, r, projectID, req.RootID) {
		return
	}
	if !usesCairnlineAuthority {
		if err := h.validateProjectHumanAssignmentAuthority(r.Context(), projectID, req.RoleID, req.DriverKind); !writeProjectWorkError(w, err) {
			return
		}
	}
	startedAt, completedAt, ok := parseProjectWorkRequestTimes(w, req.StartedAt, req.CompletedAt)
	if !ok {
		return
	}
	if usesCairnlineAuthority {
		item, err := h.createProjectWorkAssignmentWithCairnlineAuthority(r.Context(), projectID, workItemID, projectworkapp.CreateAssignmentCommand{
			ID:           req.ID,
			RoleID:       req.RoleID,
			RootID:       req.RootID,
			DriverKind:   req.DriverKind,
			Status:       req.Status,
			ExecutionRef: projectWorkAssignmentExecutionRefFromRequest(req.ExecutionRef),
			StartedAt:    startedAt,
			CompletedAt:  completedAt,
		})
		if !writeProjectWorkError(w, err) {
			return
		}
		projected, err := h.renderProjectedProjectWorkAssignment(r.Context(), item)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		}
		projected.ReadBackend = "cairnline"
		WriteJSON(w, http.StatusCreated, ProjectWorkAssignmentEnvelope{Object: "project_assignment", Data: projected})
		return
	}
	item, err := h.projectWorkApplication().CreateAssignment(r.Context(), projectID, workItemID, projectworkapp.CreateAssignmentCommand{
		ID:           req.ID,
		RoleID:       req.RoleID,
		RootID:       req.RootID,
		DriverKind:   req.DriverKind,
		Status:       req.Status,
		ExecutionRef: projectWorkAssignmentExecutionRefFromRequest(req.ExecutionRef),
		StartedAt:    startedAt,
		CompletedAt:  completedAt,
	})
	if !writeProjectWorkError(w, err) {
		return
	}
	h.mirrorProjectAssignmentToCairnline(r.Context(), "project_assignment_create", item)
	projected, err := h.renderProjectedProjectWorkAssignment(r.Context(), item)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	WriteJSON(w, http.StatusCreated, ProjectWorkAssignmentEnvelope{Object: "project_assignment", Data: projected})
}

func (h *Handler) HandleUpdateProjectWorkAssignment(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	assignmentID := r.PathValue("assignment_id")
	usesCairnlineAuthority := h.projectAssignmentWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProjectAssignment(w, r, projectID, workItemID, assignmentID) {
		return
	}
	var req updateProjectWorkAssignmentRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	if !usesCairnlineAuthority && req.RootID != nil && !h.requireProjectRootRef(w, r, projectID, *req.RootID) {
		return
	}
	if !usesCairnlineAuthority {
		existing, ok, err := h.loadProjectWorkAssignment(r.Context(), projectID, workItemID, assignmentID)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		}
		if !ok {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "assignment not found")
			return
		}
		roleID := existing.RoleID
		if req.RoleID != nil {
			roleID = *req.RoleID
		}
		driverKind := existing.DriverKind
		if req.DriverKind != nil {
			driverKind = *req.DriverKind
		}
		if err := h.validateProjectHumanAssignmentAuthority(r.Context(), projectID, roleID, driverKind); !writeProjectWorkError(w, err) {
			return
		}
	}
	startedAt, completedAt, ok := parseProjectWorkOptionalRequestTimes(w, req.StartedAt, req.CompletedAt)
	if !ok {
		return
	}
	var startedAtPtr *time.Time
	if req.StartedAt != nil {
		startedAtPtr = &startedAt
	}
	var completedAtPtr *time.Time
	if req.CompletedAt != nil {
		completedAtPtr = &completedAt
	}
	if usesCairnlineAuthority {
		item, err := h.updateProjectWorkAssignmentWithCairnlineAuthority(r.Context(), projectID, workItemID, assignmentID, projectworkapp.UpdateAssignmentCommand{
			RoleID:       req.RoleID,
			RootID:       req.RootID,
			DriverKind:   req.DriverKind,
			Status:       req.Status,
			ExecutionRef: projectWorkAssignmentExecutionRefPtrFromRequest(req.ExecutionRef),
			StartedAt:    startedAtPtr,
			CompletedAt:  completedAtPtr,
		})
		if !writeProjectWorkError(w, err) {
			return
		}
		projected, err := h.renderProjectedProjectWorkAssignment(r.Context(), item)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		}
		projected.ReadBackend = "cairnline"
		WriteJSON(w, http.StatusOK, ProjectWorkAssignmentEnvelope{Object: "project_assignment", Data: projected})
		return
	}
	item, err := h.projectWorkApplication().UpdateAssignment(r.Context(), projectID, assignmentID, projectworkapp.UpdateAssignmentCommand{
		RoleID:       req.RoleID,
		RootID:       req.RootID,
		DriverKind:   req.DriverKind,
		Status:       req.Status,
		ExecutionRef: projectWorkAssignmentExecutionRefPtrFromRequest(req.ExecutionRef),
		StartedAt:    startedAtPtr,
		CompletedAt:  completedAtPtr,
	})
	if !writeProjectWorkError(w, err) {
		return
	}
	h.mirrorProjectAssignmentToCairnline(r.Context(), "project_assignment_update", item)
	projected, err := h.renderProjectedProjectWorkAssignment(r.Context(), item)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	WriteJSON(w, http.StatusOK, ProjectWorkAssignmentEnvelope{Object: "project_assignment", Data: projected})
}

func (h *Handler) HandleDeleteProjectWorkAssignment(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	assignmentID := r.PathValue("assignment_id")
	usesCairnlineAuthority := h.projectAssignmentWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProjectAssignment(w, r, projectID, workItemID, assignmentID) {
		return
	}
	if usesCairnlineAuthority {
		if err := h.deleteProjectWorkAssignmentWithCairnlineAuthority(r.Context(), projectID, workItemID, assignmentID); !writeProjectWorkError(w, err) {
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err := h.projectWorkApplication().DeleteAssignment(r.Context(), projectID, workItemID, assignmentID); !writeProjectWorkError(w, err) {
		return
	}
	h.mirrorProjectAssignmentDeleteToCairnline(r.Context(), "project_assignment_delete", projectID, assignmentID)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) loadProjectWorkAssignment(ctx context.Context, projectID, workItemID, assignmentID string) (projectwork.Assignment, bool, error) {
	items, err := h.projectWork.ListAssignments(ctx, projectwork.AssignmentFilter{ProjectID: projectID, WorkItemID: workItemID})
	if err != nil {
		return projectwork.Assignment{}, false, err
	}
	for _, item := range items {
		if item.ID == strings.TrimSpace(assignmentID) {
			item, err = h.projectWorkApplication().ApplyAssignmentRuntime(ctx, item)
			if err != nil {
				return projectwork.Assignment{}, false, err
			}
			return item, true, nil
		}
	}
	return projectwork.Assignment{}, false, nil
}

func projectWorkAssignmentIsTerminal(status string) bool {
	return projectworkapp.AssignmentIsTerminal(status)
}

func cloneStringMap(items map[string]string) map[string]string {
	if len(items) == 0 {
		return nil
	}
	out := make(map[string]string, len(items))
	for key, value := range items {
		out[key] = value
	}
	return out
}

func formatAssignmentHints(items []assignmentHint) string {
	parts := make([]string, 0, len(items))
	for _, item := range items {
		value := strings.TrimSpace(item.value)
		if value == "" {
			continue
		}
		parts = append(parts, item.label+"="+value)
	}
	if len(parts) == 0 {
		return "none"
	}
	return strings.Join(parts, ", ")
}

func labelWithID(label, id string) string {
	label = strings.TrimSpace(label)
	id = strings.TrimSpace(id)
	if label != "" && id != "" {
		return label + " (" + id + ")"
	}
	return firstNonEmpty(label, id)
}

func launchContextBullet(label, value string) string {
	lines := strings.Split(strings.ReplaceAll(strings.ReplaceAll(value, "\r\n", "\n"), "\r", "\n"), "\n")
	if len(lines) == 0 {
		return "- " + label + ": "
	}
	if len(lines) == 1 {
		return "- " + label + ": " + lines[0]
	}
	return "- " + label + ": " + lines[0] + "\n  " + strings.Join(lines[1:], "\n  ")
}

func projectWorkAssignmentStatusFromRun(status string) string {
	return projectworkapp.AssignmentStatusFromRun(status)
}

func (h *Handler) HandleProjectWorkArtifacts(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	strictEmbeddedRead := h.projectReadRoutesUseCairnlineReadModel() && h.requiresEmbeddedCairnlineProjectReads()
	if !strictEmbeddedRead && !h.requireProjectWorkItem(w, r, projectID, workItemID) {
		return
	}
	data, err := h.renderProjectWorkArtifacts(r.Context(), projectID, workItemID)
	if err != nil {
		if errors.Is(err, projects.ErrNotFound) || errors.Is(err, cairnline.ErrNotFound) {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
			return
		}
		if errors.Is(err, projectwork.ErrNotFound) {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "work item not found")
			return
		}
		_ = writeProjectWorkError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, ProjectWorkArtifactsResponse{Object: "project_collaboration_artifacts", Data: data})
}

func (h *Handler) HandleCreateProjectWorkArtifact(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	usesCairnlineAuthority := h.projectCollaborationWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProjectWorkItem(w, r, projectID, workItemID) {
		return
	}
	var req createProjectWorkArtifactRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	cmd := projectworkapp.CreateArtifactCommand{
		ID:                     req.ID,
		AssignmentID:           req.AssignmentID,
		Kind:                   req.Kind,
		Title:                  req.Title,
		Body:                   req.Body,
		AuthorRoleID:           req.AuthorRoleID,
		EvidenceSourceKind:     req.EvidenceSourceKind,
		EvidenceURL:            req.EvidenceURL,
		EvidenceExternalID:     req.EvidenceExternalID,
		EvidenceProvider:       req.EvidenceProvider,
		EvidenceTrustLabel:     req.EvidenceTrustLabel,
		ReviewedAssignmentID:   req.ReviewedAssignmentID,
		ReviewVerdict:          req.ReviewVerdict,
		ReviewRisk:             req.ReviewRisk,
		ReviewFollowUpRequired: req.ReviewFollowUpRequired,
	}
	var item projectwork.CollaborationArtifact
	var err error
	if usesCairnlineAuthority {
		item, err = h.createProjectWorkArtifactWithCairnlineAuthority(r.Context(), projectID, workItemID, cmd)
	} else {
		item, err = h.projectWorkApplication().CreateArtifact(r.Context(), projectID, workItemID, cmd)
	}
	if !writeProjectWorkError(w, err) {
		return
	}
	if !usesCairnlineAuthority {
		h.mirrorProjectArtifactToCairnline(r.Context(), "project_artifact_create", item)
	}
	WriteJSON(w, http.StatusCreated, ProjectWorkArtifactEnvelope{Object: "project_collaboration_artifact", Data: renderProjectWorkArtifact(item)})
}

func (h *Handler) HandleProjectHandoffs(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	filter := projectwork.HandoffFilter{
		ProjectID:  projectID,
		WorkItemID: strings.TrimSpace(r.URL.Query().Get("work_item_id")),
		Status:     strings.TrimSpace(r.URL.Query().Get("status")),
	}
	strictEmbeddedRead := h.projectReadRoutesUseCairnlineReadModel() && h.requiresEmbeddedCairnlineProjectReads()
	if !strictEmbeddedRead && !h.requireProject(w, r, projectID) {
		return
	}
	data, err := h.renderProjectHandoffs(r.Context(), filter)
	if err != nil {
		if errors.Is(err, projects.ErrNotFound) || errors.Is(err, cairnline.ErrNotFound) {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
			return
		}
		_ = writeProjectWorkError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, ProjectHandoffsResponse{Object: "project_handoffs", Data: data})
}

func (h *Handler) HandleProjectWorkItemHandoffs(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	strictEmbeddedRead := h.projectReadRoutesUseCairnlineReadModel() && h.requiresEmbeddedCairnlineProjectReads()
	if !strictEmbeddedRead && !h.requireProjectWorkItem(w, r, projectID, workItemID) {
		return
	}
	data, err := h.renderProjectWorkItemHandoffs(r.Context(), projectwork.HandoffFilter{
		ProjectID:  projectID,
		WorkItemID: workItemID,
		Status:     strings.TrimSpace(r.URL.Query().Get("status")),
	})
	if err != nil {
		if errors.Is(err, projects.ErrNotFound) || errors.Is(err, cairnline.ErrNotFound) {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
			return
		}
		if errors.Is(err, projectwork.ErrNotFound) {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "work item not found")
			return
		}
		_ = writeProjectWorkError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, ProjectHandoffsResponse{Object: "project_handoffs", Data: data})
}

func (h *Handler) HandleCreateProjectHandoff(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	usesCairnlineAuthority := h.projectCollaborationWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProjectWorkItem(w, r, projectID, workItemID) {
		return
	}
	var req createProjectHandoffRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	cmd := projectworkapp.CreateHandoffCommand{
		ID:                    req.ID,
		SourceAssignmentID:    req.SourceAssignmentID,
		SourceRunID:           req.SourceRunID,
		SourceChatSessionID:   req.SourceChatSessionID,
		SourceMessageID:       req.SourceMessageID,
		TargetRoleID:          req.TargetRoleID,
		TargetAssignmentID:    req.TargetAssignmentID,
		TargetWorkItemID:      req.TargetWorkItemID,
		Title:                 req.Title,
		Summary:               req.Summary,
		RecommendedNextAction: req.RecommendedNextAction,
		LinkedArtifactIDs:     req.LinkedArtifactIDs,
		LinkedMemoryIDs:       req.LinkedMemoryIDs,
		ContextRefs:           req.ContextRefs,
		Status:                req.Status,
		ProvenanceKind:        req.ProvenanceKind,
		TrustLabel:            req.TrustLabel,
		CreatedByRoleID:       req.CreatedByRoleID,
	}
	var item projectwork.Handoff
	var err error
	if usesCairnlineAuthority {
		item, err = h.createProjectHandoffWithCairnlineAuthority(r.Context(), projectID, workItemID, cmd)
	} else {
		item, err = h.projectWorkApplication().CreateHandoff(r.Context(), projectID, workItemID, cmd)
	}
	if !writeProjectWorkError(w, err) {
		return
	}
	if !usesCairnlineAuthority {
		h.mirrorProjectHandoffToCairnline(r.Context(), "project_handoff_create", item)
	}
	WriteJSON(w, http.StatusCreated, ProjectHandoffEnvelope{Object: "project_handoff", Data: renderProjectHandoff(item)})
}

func (h *Handler) HandleUpdateProjectHandoff(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	handoffID := r.PathValue("handoff_id")
	usesCairnlineAuthority := h.projectCollaborationWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProjectWorkItem(w, r, projectID, workItemID) {
		return
	}
	var req updateProjectHandoffRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	expectedUpdatedAt, ok := parseRequiredProjectWorkTime(w, req.ExpectedUpdatedAt, "expected_updated_at")
	if !ok {
		return
	}
	cmd := projectworkapp.UpdateHandoffCommand{
		ExpectedUpdatedAt:     expectedUpdatedAt,
		SourceAssignmentID:    req.SourceAssignmentID,
		SourceRunID:           req.SourceRunID,
		SourceChatSessionID:   req.SourceChatSessionID,
		SourceMessageID:       req.SourceMessageID,
		TargetRoleID:          req.TargetRoleID,
		TargetAssignmentID:    req.TargetAssignmentID,
		TargetWorkItemID:      req.TargetWorkItemID,
		Title:                 req.Title,
		Summary:               req.Summary,
		RecommendedNextAction: req.RecommendedNextAction,
		LinkedArtifactIDs:     req.LinkedArtifactIDs,
		LinkedMemoryIDs:       req.LinkedMemoryIDs,
		ContextRefs:           req.ContextRefs,
		Status:                req.Status,
		ProvenanceKind:        req.ProvenanceKind,
		TrustLabel:            req.TrustLabel,
		CreatedByRoleID:       req.CreatedByRoleID,
	}
	var item projectwork.Handoff
	var err error
	if usesCairnlineAuthority {
		item, err = h.updateProjectHandoffWithCairnlineAuthority(r.Context(), projectID, workItemID, handoffID, cmd)
	} else {
		item, err = h.projectWorkApplication().UpdateHandoff(r.Context(), projectID, workItemID, handoffID, cmd)
	}
	if !writeProjectWorkError(w, err) {
		return
	}
	if !usesCairnlineAuthority {
		h.mirrorProjectHandoffToCairnline(r.Context(), "project_handoff_update", item)
	}
	WriteJSON(w, http.StatusOK, ProjectHandoffEnvelope{Object: "project_handoff", Data: renderProjectHandoff(item)})
}

func (h *Handler) HandleUpdateProjectHandoffStatus(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	handoffID := r.PathValue("handoff_id")
	usesCairnlineAuthority := h.projectCollaborationWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProjectWorkItem(w, r, projectID, workItemID) {
		return
	}
	var req updateProjectHandoffStatusRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	expectedUpdatedAt, ok := parseRequiredProjectWorkTime(w, req.ExpectedUpdatedAt, "expected_updated_at")
	if !ok {
		return
	}
	var item projectwork.Handoff
	var err error
	if usesCairnlineAuthority {
		item, err = h.updateProjectHandoffStatusWithCairnlineAuthority(r.Context(), projectID, workItemID, handoffID, expectedUpdatedAt, req.Status)
	} else {
		cmd := projectworkapp.UpdateHandoffCommand{ExpectedUpdatedAt: expectedUpdatedAt, Status: &req.Status}
		item, err = h.projectWorkApplication().UpdateHandoff(r.Context(), projectID, workItemID, handoffID, cmd)
	}
	if !writeProjectWorkError(w, err) {
		return
	}
	if !usesCairnlineAuthority {
		h.mirrorProjectHandoffToCairnline(r.Context(), "project_handoff_status_update", item)
	}
	WriteJSON(w, http.StatusOK, ProjectHandoffEnvelope{Object: "project_handoff", Data: renderProjectHandoff(item)})
}

func (h *Handler) HandleDeleteProjectHandoff(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	handoffID := r.PathValue("handoff_id")
	usesCairnlineAuthority := h.projectCollaborationWritesUseCairnlineAuthority()
	if !usesCairnlineAuthority && !h.requireProjectWorkItem(w, r, projectID, workItemID) {
		return
	}
	var req deleteProjectHandoffRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	expectedUpdatedAt, ok := parseRequiredProjectWorkTime(w, req.ExpectedUpdatedAt, "expected_updated_at")
	if !ok {
		return
	}
	if usesCairnlineAuthority {
		if err := h.deleteProjectHandoffWithCairnlineAuthority(r.Context(), projectID, workItemID, handoffID, expectedUpdatedAt); !writeProjectWorkError(w, err) {
			return
		}
	} else {
		if err := h.projectWorkApplication().DeleteHandoff(r.Context(), projectID, workItemID, handoffID); !writeProjectWorkError(w, err) {
			return
		}
		h.mirrorProjectHandoffDeleteToCairnline(r.Context(), "project_handoff_delete", projectID, workItemID, handoffID)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) HandleAcceptProjectHandoffWithFollowUp(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("id")
	workItemID := r.PathValue("work_item_id")
	handoffID := r.PathValue("handoff_id")
	if !h.projectCollaborationWritesUseCairnlineAuthority() {
		_ = writeProjectWorkError(w, errors.Join(cairnline.ErrConflict, errors.New("accepting a handoff with follow-up is not enabled for this project")))
		return
	}

	var req acceptProjectHandoffWithFollowUpRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	expectedUpdatedAt, ok := parseRequiredProjectWorkTime(w, req.ExpectedUpdatedAt, "expected_updated_at")
	if !ok {
		return
	}
	result, err := h.acceptProjectHandoffWithFollowUpCairnlineAuthority(r.Context(), cairnline.AcceptHandoffWithFollowUpCommand{
		ProjectID:         projectID,
		WorkItemID:        workItemID,
		HandoffID:         handoffID,
		ExpectedUpdatedAt: expectedUpdatedAt,
		IdempotencyKey:    req.IdempotencyKey,
		Intent:            req.Intent,
	})
	if !writeProjectWorkError(w, err) {
		return
	}
	WriteJSON(w, http.StatusOK, ProjectHandoffFollowUpEnvelope{
		Object: "project_handoff_follow_up",
		Data: ProjectHandoffFollowUpResponse{
			Handoff:    renderProjectHandoff(result.Handoff),
			Assignment: renderProjectWorkAssignment(result.Assignment),
			Outcome:    result.Outcome,
			Replayed:   result.Replayed,
		},
	})
}

func (h *Handler) requireProject(w http.ResponseWriter, r *http.Request, projectID string) bool {
	_, ok, err := h.projects.Get(r.Context(), projectID)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return false
	}
	if !ok {
		WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
		return false
	}
	return true
}

func (h *Handler) requireProjectRootRef(w http.ResponseWriter, r *http.Request, projectID, rootID string) bool {
	rootID = strings.TrimSpace(rootID)
	if rootID == "" {
		return true
	}
	project, ok, err := h.projects.Get(r.Context(), projectID)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return false
	}
	if !ok {
		WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
		return false
	}
	for _, root := range project.Roots {
		if strings.TrimSpace(root.ID) == rootID {
			return true
		}
	}
	WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "root_id does not match a project root")
	return false
}

func (h *Handler) requireProjectWorkItem(w http.ResponseWriter, r *http.Request, projectID, workItemID string) bool {
	if !h.requireProject(w, r, projectID) {
		return false
	}
	_, ok, err := h.projectWork.GetWorkItem(r.Context(), projectID, workItemID)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return false
	}
	if !ok {
		WriteError(w, http.StatusNotFound, errCodeNotFound, "work item not found")
		return false
	}
	return true
}

func (h *Handler) requireProjectAssignment(w http.ResponseWriter, r *http.Request, projectID, workItemID, assignmentID string) bool {
	if !h.requireProjectWorkItem(w, r, projectID, workItemID) {
		return false
	}
	assignments, err := h.projectWork.ListAssignments(r.Context(), projectwork.AssignmentFilter{ProjectID: projectID, WorkItemID: workItemID})
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return false
	}
	for _, item := range assignments {
		if item.ID == assignmentID {
			return true
		}
	}
	WriteError(w, http.StatusNotFound, errCodeNotFound, "assignment not found")
	return false
}

func writeProjectWorkError(w http.ResponseWriter, err error) bool {
	if err == nil {
		return true
	}
	var closeoutErr projectworkapp.WorkItemCloseoutBlockedError
	if errors.As(err, &closeoutErr) {
		WriteErrorDetails(w, http.StatusConflict, errCodeConflict, err.Error(), ErrorDetails{
			OperatorAction: "Resolve closeout readiness blockers, refresh the work item, then retry.",
			Fields: map[string]any{
				"readiness": renderProjectWorkItemReadiness(closeoutErr.Readiness),
			},
		})
		return false
	}
	writeAppErrorWithFallback(w, err, projectWorkErrorMappings, http.StatusInternalServerError, errCodeGatewayError)
	return false
}

var projectWorkErrorMappings = []appErrorMapping{
	sentinelAppErrorMapping(http.StatusBadRequest, errCodeInvalidRequest,
		projectworkapp.ErrStoreNotConfigured,
		projectworkapp.ErrTaskStoreNotConfigured,
		projectworkapp.ErrRunnerNotConfigured,
		projectworkapp.ErrChatStoreNotConfigured,
		projectworkapp.ErrAgentRunnerNotConfigured,
	),
	sentinelAppErrorMapping(http.StatusNotFound, errCodeNotFound, projectwork.ErrNotFound),
	sentinelAppErrorMapping(http.StatusNotFound, errCodeNotFound, cairnline.ErrNotFound),
	sentinelAppErrorMapping(http.StatusBadRequest, errCodeInvalidRequest, projectwork.ErrInvalid, cairnline.ErrInvalid),
	sentinelAppErrorMapping(http.StatusConflict, errCodeConflict,
		errProjectMutationClosed,
		projectwork.ErrBuiltInRole,
		projectwork.ErrDuplicateRole,
		projectwork.ErrDuplicate,
		cairnline.ErrDuplicate,
		cairnline.ErrConflict,
	),
}

func parseProjectWorkRequestTimes(w http.ResponseWriter, startedRaw, completedRaw string) (time.Time, time.Time, bool) {
	startedAt, err := parseOptionalProjectWorkTime(startedRaw, "started_at")
	if err != nil {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
		return time.Time{}, time.Time{}, false
	}
	completedAt, err := parseOptionalProjectWorkTime(completedRaw, "completed_at")
	if err != nil {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
		return time.Time{}, time.Time{}, false
	}
	return startedAt, completedAt, true
}

func parseProjectWorkOptionalRequestTimes(w http.ResponseWriter, startedRaw, completedRaw *string) (time.Time, time.Time, bool) {
	var startedAt time.Time
	var completedAt time.Time
	if startedRaw != nil {
		parsed, err := parseOptionalProjectWorkTime(*startedRaw, "started_at")
		if err != nil {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
			return time.Time{}, time.Time{}, false
		}
		startedAt = parsed
	}
	if completedRaw != nil {
		parsed, err := parseOptionalProjectWorkTime(*completedRaw, "completed_at")
		if err != nil {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
			return time.Time{}, time.Time{}, false
		}
		completedAt = parsed
	}
	return startedAt, completedAt, true
}

func parseOptionalProjectWorkTime(value, field string) (time.Time, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return time.Time{}, nil
	}
	parsed, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return time.Time{}, errors.New(field + " must be RFC3339 timestamp")
	}
	return parsed.UTC(), nil
}

func parseRequiredProjectWorkTime(w http.ResponseWriter, value, field string) (time.Time, bool) {
	if strings.TrimSpace(value) == "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, field+" is required")
		return time.Time{}, false
	}
	parsed, err := parseOptionalProjectWorkTime(value, field)
	if err != nil {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
		return time.Time{}, false
	}
	return parsed, true
}

func pluralSuffix(count int) string {
	if count == 1 {
		return ""
	}
	return "s"
}

func projectWorkItemStatusFromAssignments(storedStatus string, assignments []ProjectWorkAssignmentResponse) string {
	if len(assignments) == 0 || projectwork.WorkItemClosed(storedStatus) {
		return storedStatus
	}
	hasFailedOrCancelled := false
	replaced := map[string]bool{}
	for _, a := range assignments {
		if a.ReplacesAssignmentID != "" {
			replaced[a.ReplacesAssignmentID] = true
		}
	}
	for _, assignment := range assignments {
		if replaced[assignment.ID] {
			continue
		}
		switch assignment.Status {
		case projectwork.AssignmentStatusAwaitingReview:
			return projectwork.WorkItemStatusReview
		case projectwork.AssignmentStatusRunning, projectwork.AssignmentStatusAwaitingApproval:
			return projectwork.WorkItemStatusRunning
		case projectwork.AssignmentStatusQueued:
			if assignment.Execution != nil && !assignment.Execution.Missing && (assignment.Execution.RunID != "" || assignment.Execution.TaskID != "") {
				return projectwork.WorkItemStatusRunning
			}
		case projectwork.AssignmentStatusFailed, projectwork.AssignmentStatusCancelled:
			hasFailedOrCancelled = true
		}
	}
	if hasFailedOrCancelled {
		return projectwork.WorkItemStatusBlocked
	}
	return storedStatus
}

func renderProjectWorkRole(item projectwork.AgentRoleProfile) ProjectWorkRoleResponse {
	return ProjectWorkRoleResponse{
		ID:                  item.ID,
		ProjectID:           item.ProjectID,
		Name:                item.Name,
		Description:         item.Description,
		Instructions:        item.Instructions,
		DefaultDriverKind:   item.DefaultDriverKind,
		DefaultProvider:     item.DefaultProvider,
		DefaultModel:        item.DefaultModel,
		DefaultAgentProfile: item.DefaultAgentProfile,
		SkillIDs:            append([]string(nil), item.SkillIDs...),
		BuiltIn:             item.BuiltIn,
		CreatedAt:           formatOptionalTime(item.CreatedAt),
		UpdatedAt:           formatOptionalTime(item.UpdatedAt),
	}
}

func renderProjectWorkItem(item projectwork.WorkItem) ProjectWorkItemResponse {
	return ProjectWorkItemResponse{
		ID:              item.ID,
		ProjectID:       item.ProjectID,
		Title:           item.Title,
		Brief:           item.Brief,
		Status:          item.Status,
		Priority:        item.Priority,
		OwnerRoleID:     item.OwnerRoleID,
		RootID:          item.RootID,
		ReviewerRoleIDs: append([]string(nil), item.ReviewerRoleIDs...),
		CreatedAt:       formatOptionalTime(item.CreatedAt),
		UpdatedAt:       formatOptionalTime(item.UpdatedAt),
	}
}

func renderProjectWorkAssignment(item projectwork.Assignment) ProjectWorkAssignmentResponse {
	response := ProjectWorkAssignmentResponse{
		ReplacesAssignmentID: item.ReplacesAssignmentID,
		ReplacementReason:    item.ReplacementReason,
		ClaimedBy:            item.ClaimedBy,
		ClaimExpiresAt:       formatOptionalTime(item.ClaimExpiresAt),
		ID:                   item.ID,
		ProjectID:            item.ProjectID,
		WorkItemID:           item.WorkItemID,
		RoleID:               item.RoleID,
		RootID:               item.RootID,
		DriverKind:           item.DriverKind,
		Status:               item.Status,
		CreatedAt:            formatOptionalTime(item.CreatedAt),
		UpdatedAt:            formatOptionalTime(item.UpdatedAt),
		StartedAt:            formatOptionalTime(item.StartedAt),
		CompletedAt:          formatOptionalTime(item.CompletedAt),
	}
	response.ExecutionRef = renderProjectWorkAssignmentExecutionRef(projectworkapp.AssignmentExecutionRefFor(item, nil, response.Status))
	return response
}

func projectWorkAssignmentExecutionRefFromRequest(ref *ProjectWorkAssignmentExecutionRefResponse) projectwork.AssignmentExecutionRef {
	if ref == nil {
		return projectwork.AssignmentExecutionRef{}
	}
	return projectwork.NormalizeAssignmentExecutionRef(projectwork.AssignmentExecutionRef{
		Kind:                 ref.Kind,
		TaskID:               ref.TaskID,
		RunID:                ref.RunID,
		ChatSessionID:        ref.ChatSessionID,
		MessageID:            ref.MessageID,
		ContextSnapshotID:    ref.ContextSnapshotID,
		Status:               ref.Status,
		PendingApprovalCount: ref.PendingApprovalCount,
		TraceID:              ref.TraceID,
		Missing:              ref.Missing,
	})
}

func projectWorkAssignmentExecutionRefPtrFromRequest(ref *ProjectWorkAssignmentExecutionRefResponse) *projectwork.AssignmentExecutionRef {
	if ref == nil {
		return nil
	}
	converted := projectWorkAssignmentExecutionRefFromRequest(ref)
	return &converted
}

func renderProjectWorkAssignmentExecutionRef(ref *projectworkapp.AssignmentExecutionRef) *ProjectWorkAssignmentExecutionRefResponse {
	if ref == nil {
		return nil
	}
	return &ProjectWorkAssignmentExecutionRefResponse{
		Kind:                 ref.Kind,
		TaskID:               ref.TaskID,
		RunID:                ref.RunID,
		ChatSessionID:        ref.ChatSessionID,
		MessageID:            ref.MessageID,
		ContextSnapshotID:    ref.ContextSnapshotID,
		Status:               ref.Status,
		PendingApprovalCount: ref.PendingApprovalCount,
		TraceID:              ref.TraceID,
		Missing:              ref.Missing,
	}
}

func renderProjectWorkArtifact(item projectwork.CollaborationArtifact) ProjectWorkArtifactResponse {
	return ProjectWorkArtifactResponse{
		ID:                     item.ID,
		ProjectID:              item.ProjectID,
		WorkItemID:             item.WorkItemID,
		AssignmentID:           item.AssignmentID,
		Kind:                   item.Kind,
		Title:                  item.Title,
		Body:                   item.Body,
		AuthorRoleID:           item.AuthorRoleID,
		EvidenceSourceKind:     item.EvidenceSourceKind,
		EvidenceURL:            item.EvidenceURL,
		EvidenceExternalID:     item.EvidenceExternalID,
		EvidenceProvider:       item.EvidenceProvider,
		EvidenceTrustLabel:     item.EvidenceTrustLabel,
		ReviewedAssignmentID:   item.ReviewedAssignmentID,
		ReviewVerdict:          item.ReviewVerdict,
		ReviewRisk:             item.ReviewRisk,
		ReviewFollowUpRequired: item.ReviewFollowUpRequired,
		CreatedAt:              formatOptionalTime(item.CreatedAt),
		UpdatedAt:              formatOptionalTime(item.UpdatedAt),
	}
}

func renderProjectHandoff(item projectwork.Handoff) ProjectHandoffResponse {
	return ProjectHandoffResponse{
		ID:                    item.ID,
		ProjectID:             item.ProjectID,
		WorkItemID:            item.WorkItemID,
		SourceAssignmentID:    item.SourceAssignmentID,
		SourceRunID:           item.SourceRunID,
		SourceChatSessionID:   item.SourceChatSessionID,
		SourceMessageID:       item.SourceMessageID,
		TargetRoleID:          item.TargetRoleID,
		TargetAssignmentID:    item.TargetAssignmentID,
		TargetWorkItemID:      item.TargetWorkItemID,
		Title:                 item.Title,
		Summary:               item.Summary,
		RecommendedNextAction: item.RecommendedNextAction,
		LinkedArtifactIDs:     append([]string(nil), item.LinkedArtifactIDs...),
		LinkedMemoryIDs:       append([]string(nil), item.LinkedMemoryIDs...),
		ContextRefs:           append([]string(nil), item.ContextRefs...),
		Status:                item.Status,
		ProvenanceKind:        item.ProvenanceKind,
		TrustLabel:            item.TrustLabel,
		CreatedByRoleID:       item.CreatedByRoleID,
		CreatedAt:             formatOptionalTime(item.CreatedAt),
		UpdatedAt:             formatOptionalTime(item.UpdatedAt),
		StatusChangedAt:       formatOptionalTime(item.StatusChangedAt),
	}
}
