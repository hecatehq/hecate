package api

import (
	"io"
	"net/http"
	"sync"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/taskapp"
	"github.com/hecatehq/hecate/pkg/types"
)

type parallelWorkRequest struct {
	SourceRoot   string `json:"source_root"`
	Provider     string `json:"requested_provider"`
	Model        string `json:"requested_model"`
	ReviewDigest string `json:"review_digest"`
	Members      []struct {
		ID       string `json:"teammate_id"`
		Revision string `json:"expected_membership_revision"`
		Title    string `json:"title"`
		Prompt   string `json:"prompt"`
		Preset   string `json:"agent_preset_id"`
		Budget   int64  `json:"budget_micros_usd"`
	} `json:"members"`
}

type parallelWorkPreview struct {
	QueueWorkers int         `json:"queue_workers"`
	ReviewDigest string      `json:"review_digest"`
	Tasks        [2]TaskItem `json:"tasks"`
}

type parallelWorkResult struct {
	GroupID string              `json:"group_id"`
	Tasks   [2]parallelWorkTask `json:"tasks"`
}

type parallelWorkTask struct {
	TaskID string `json:"task_id"`
	RunID  string `json:"run_id,omitempty"`
	Status string `json:"status"`
}

func (h *Handler) HandleParallelWorkPreflight(w http.ResponseWriter, r *http.Request) {
	h.parallelWork(w, r, false)
}

func (h *Handler) HandleParallelWork(w http.ResponseWriter, r *http.Request) {
	h.parallelWork(w, r, true)
}

func (h *Handler) parallelWork(w http.ResponseWriter, r *http.Request, launch bool) {
	ctx, span := h.startTeammateSpan(r, "teammates.parallel-work")
	defer span.End()
	w.Header().Set("Cache-Control", "private, no-store")
	var body parallelWorkRequest
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil || r.URL.RawQuery != "" || json.Unmarshal(raw, &body, json.RejectUnknownMembers(true)) != nil ||
		len(body.Members) != 2 || launch != (body.ReviewDigest != "") {
		WriteError(w, 400, errCodeInvalidRequest, "expected two teammate work orders and a review digest only when starting")
		return
	}
	cmd := taskapp.ParallelCommand{ProjectID: r.PathValue("id"), SourceRoot: body.SourceRoot, RequestedProvider: body.Provider, RequestedModel: body.Model}
	// mutateProject holds project admission through the response. Pin the
	// roster through saving both Tasks, but not through slow provisioning.
	lock := h.projectMutationGate.rosterLock(cmd.ProjectID)
	lock.RLock()
	unlock := sync.OnceFunc(lock.RUnlock)
	defer unlock()
	for i, m := range body.Members {
		owner, err := h.projectRoster().ResponsibilityOwner(ctx, projectapp.ExperienceScope{
			ProjectID: cmd.ProjectID, TeammateID: m.ID, MembershipRevision: m.Revision,
		})
		if err != nil {
			writeTeammateError(w, err)
			return
		}
		cmd.Members[i] = taskapp.ParallelMember{Owner: owner, Title: m.Title, Prompt: m.Prompt, AgentPresetID: m.Preset, BudgetMicrosUSD: m.Budget}
	}
	app := h.taskApplication()
	if !launch {
		plan, err := app.PrepareParallel(ctx, cmd)
		if err != nil {
			writeParallelError(w, err)
			return
		}
		preview := parallelWorkPreview{ReviewDigest: plan.ReviewDigest, QueueWorkers: max(1, h.config.Server.TaskQueueWorkers)}
		for i, task := range plan.Tasks {
			preview.Tasks[i] = renderTaskItem(task)
		}
		writeTeammateResponse(w, 200, "parallel_work_preview", preview)
		return
	}
	tasks, err := app.CreateParallel(ctx, cmd, body.ReviewDigest)
	unlock()
	if err != nil {
		writeParallelError(w, err)
		return
	}
	result := parallelWorkResult{GroupID: tasks[0].OriginID}
	for i, start := range app.StartParallel(ctx, tasks) {
		row := parallelWorkTask{TaskID: start.TaskID, RunID: start.RunID, Status: "start_unconfirmed"}
		if start.RunID != "" {
			row.Status = "admitted"
		}
		result.Tasks[i] = row
	}
	writeTeammateResponse(w, http.StatusCreated, "parallel_work", result)
}

func writeParallelError(w http.ResponseWriter, err error) {
	if !writeTaskAppError(w, err) {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "could not confirm parallel work; inspect Tasks before trying again")
	}
}

type parallelPatch struct {
	Base string `json:"base_commit"`
	Diff string `json:"diff"`
}

func (h *Handler) HandleParallelPatch(w http.ResponseWriter, r *http.Request) {
	ctx, span := h.startTeammateSpan(r, "teammates.parallel-patch")
	defer span.End()
	w.Header().Set("Cache-Control", "private, no-store")
	task, ok := h.loadAuthorizedTask(ctx, w, r)
	if !ok {
		return
	}
	run, ok := h.loadAuthorizedTaskRun(ctx, w, r, task)
	if !ok {
		return
	}
	if r.URL.RawQuery != "" || task.OriginKind != types.ParallelTaskOrigin || run.Status != "completed" {
		WriteError(w, http.StatusConflict, errCodeConflict, "select a completed parallel Run")
		return
	}
	diff, err := h.taskRunner.ParallelPatch(ctx, task, run)
	if err != nil {
		WriteError(w, http.StatusUnprocessableEntity, errCodeInvalidRequest, "cannot export this checkout; inspect the Run workspace for changed HEAD, unsupported files or a patch over 1 MiB")
		return
	}
	writeTeammateResponse(w, 200, "parallel_patch", parallelPatch{Base: task.ParallelBaseCommit, Diff: diff})
}
