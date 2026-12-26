package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"

	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/taskapp"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

type responsibilitySummary struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

type responsibilitiesResponse struct {
	Object  string                  `json:"object"`
	Data    []responsibilitySummary `json:"data"`
	HasMore bool                    `json:"has_more"`
}

func (h *Handler) withResponsibilityOwner(ctx context.Context, w http.ResponseWriter, r *http.Request, revision string, use func(context.Context, types.TaskTeammate) error) bool {
	scope := projectapp.ExperienceScope{ProjectID: r.PathValue("id"), TeammateID: r.PathValue("teammate_id"), MembershipRevision: revision}
	ctx, release, err := h.beginTeammateExperience(ctx, scope.ProjectID)
	if err != nil {
		writeTeammateError(w, err)
		return false
	}
	defer release()
	owner, err := h.projectRoster().ResponsibilityOwner(ctx, scope)
	if err != nil {
		writeTeammateError(w, err)
		return false
	}
	if err = use(ctx, owner); err != nil {
		if !writeTaskAppError(w, err) {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "could not access recurring work")
		}
		return false
	}
	return true
}

func (h *Handler) HandleTeammateResponsibilities(w http.ResponseWriter, r *http.Request) {
	ctx, span := h.startTeammateSpan(r, "teammates.responsibilities.list")
	defer span.End()
	w.Header().Set("Cache-Control", "private, no-store")
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(q) != 1 || len(q["expected_membership_revision"]) != 1 {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "provide the current membership revision")
		return
	}
	const limit = 100
	var rows []types.Task
	if !h.withResponsibilityOwner(ctx, w, r, q.Get("expected_membership_revision"), func(ctx context.Context, owner types.TaskTeammate) error {
		id := r.PathValue("id")
		var err error
		rows, err = h.taskApplication().ListTasks(ctx, taskstate.TaskFilter{ProjectID: &id, Responsibility: &owner, Limit: limit + 1})
		return err
	}) {
		return
	}
	data := make([]responsibilitySummary, min(len(rows), limit))
	for i := range data {
		row := rows[i]
		data[i] = responsibilitySummary{ID: row.ID, Title: row.Title, Status: row.Status}
	}
	WriteJSON(w, http.StatusOK, responsibilitiesResponse{Object: "teammate_responsibilities", Data: data, HasMore: len(rows) > limit})
}

func (h *Handler) HandleCreateTeammateResponsibility(w http.ResponseWriter, r *http.Request) {
	ctx, span := h.startTeammateSpan(r, "teammates.responsibilities.create")
	defer span.End()
	w.Header().Set("Cache-Control", "private, no-store")
	cmd := taskapp.ResponsibilityCommand{ProjectID: r.PathValue("id")}
	var revision string
	if r.URL.RawQuery != "" || !decodeResponsibility(http.MaxBytesReader(w, r.Body, 64<<10), &cmd, &revision) {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "expected one recurring work request with unique, non-null fields")
		return
	}
	var task types.Task
	if !h.withResponsibilityOwner(ctx, w, r, revision, func(ctx context.Context, owner types.TaskTeammate) error {
		var err error
		task, err = h.taskApplication().CreateResponsibility(ctx, owner, cmd)
		return err
	}) {
		return
	}
	WriteJSON(w, http.StatusCreated, TaskResponse{Object: "task", Data: buildTaskItem(ctx, h.taskStore, task)})
}

// Accept only the explicit flat contract. In particular a duplicate or null
// budget must not silently turn a bounded request into an unlimited one.
func decodeResponsibility(body io.Reader, cmd *taskapp.ResponsibilityCommand, revision *string) bool {
	fields := map[string]any{
		"expected_membership_revision": revision, "title": &cmd.Title, "prompt": &cmd.Prompt, "agent_preset_id": &cmd.AgentPresetID,
		"source_root": &cmd.SourceRoot, "requested_provider": &cmd.RequestedProvider, "requested_model": &cmd.RequestedModel, "budget_micros_usd": &cmd.BudgetMicrosUSD,
	}
	d := json.NewDecoder(body)
	if tok, err := d.Token(); err != nil || tok != json.Delim('{') {
		return false
	}
	for d.More() {
		tok, err := d.Token()
		key, ok := tok.(string)
		dst := fields[key]
		if err != nil || !ok || dst == nil || d.Decode(&dst) != nil || dst == nil {
			return false
		}
		delete(fields, key)
	}
	end, err := d.Token()
	return err == nil && end == json.Delim('}') && d.Decode(new(any)) == io.EOF
}
