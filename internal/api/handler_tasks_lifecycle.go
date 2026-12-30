package api

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/hecatehq/hecate/internal/orchestrator"
	"github.com/hecatehq/hecate/internal/taskapp"
	"github.com/hecatehq/hecate/internal/telemetry"
)

func (h *Handler) HandleTaskApprovals(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	task, ok := h.loadAuthorizedTask(ctx, w, r)
	if !ok {
		return
	}

	approvals, err := h.taskApplication().ListTaskApprovals(ctx, task)
	if err != nil {
		if writeTaskAppError(w, err) {
			return
		}
		telemetry.Error(h.logger, ctx, "gateway.tasks.approvals.list.failed",
			slog.String("event.name", "gateway.tasks.approvals.list.failed"),
			slog.Any("error", err),
		)
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}

	items := make([]TaskApprovalItem, 0, len(approvals))
	for _, approval := range approvals {
		items = append(items, renderTaskApproval(approval))
	}
	WriteJSON(w, http.StatusOK, TaskApprovalsResponse{
		Object: "task_approvals",
		Data:   items,
	})
}

func (h *Handler) HandleTaskApproval(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	task, ok := h.loadAuthorizedTask(ctx, w, r)
	if !ok {
		return
	}
	approvalID := strings.TrimSpace(r.PathValue("approval_id"))
	if approvalID == "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "approval id is required")
		return
	}

	approval, err := h.taskApplication().GetTaskApproval(ctx, task, approvalID)
	if err != nil {
		if writeTaskAppError(w, err) {
			return
		}
		telemetry.Error(h.logger, ctx, "gateway.tasks.approvals.get.failed",
			slog.String("event.name", "gateway.tasks.approvals.get.failed"),
			slog.Any("error", err),
		)
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}

	WriteJSON(w, http.StatusOK, TaskApprovalResponse{
		Object: "task_approval",
		Data:   renderTaskApproval(approval),
	})
}

func (h *Handler) HandleResolveTaskApproval(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if err := h.taskApplication().RequireRunner(); err != nil {
		writeTaskAppError(w, err)
		return
	}
	task, ok := h.loadAuthorizedTask(ctx, w, r)
	if !ok {
		return
	}
	approvalID := strings.TrimSpace(r.PathValue("approval_id"))
	if approvalID == "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "approval id is required")
		return
	}

	var req ResolveTaskApprovalRequest
	if !decodeJSON(w, r, &req) {
		return
	}

	// A personal app review is local to the operator who controls the accounts.
	// An ordinary approval without this payload cannot authorize an app action.
	if len(req.ReviewedAction) != 0 && !h.requireLocalApps(w, r) {
		return
	}

	result, err := h.taskApplication().ResolveTaskApproval(ctx, taskapp.ResolveApprovalCommand{
		ReviewedAction: req.ReviewedAction,
		Task:           task,
		ApprovalID:     approvalID,
		Decision:       req.Decision,
		Note:           req.Note,
		RequestID:      RequestIDFromContext(ctx),
	})
	if err != nil {
		h.writeResolveTaskApprovalError(w, r, err)
		return
	}
	if result.TraceID != "" {
		w.Header().Set("X-Trace-Id", result.TraceID)
	}
	if result.SpanID != "" {
		w.Header().Set("X-Span-Id", result.SpanID)
	}

	WriteJSON(w, http.StatusOK, TaskApprovalResponse{
		Object: "task_approval",
		Data:   renderTaskApproval(result.Approval),
	})
}

func (h *Handler) writeResolveTaskApprovalError(w http.ResponseWriter, r *http.Request, err error) {
	ctx := r.Context()
	switch {
	case writeTaskAppError(w, err):
	case errors.Is(err, orchestrator.ErrInvalidApprovalDecision):
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "decision must be approve or reject")
	case errors.Is(err, orchestrator.ErrConnectedAppReviewRequired):
		WriteError(w, http.StatusConflict, errCodeConflict, err.Error())
	case errors.Is(err, orchestrator.ErrApprovalNotFound):
		WriteError(w, http.StatusNotFound, errCodeNotFound, "task approval not found")
	case errors.Is(err, orchestrator.ErrApprovalRunNotFound):
		WriteError(w, http.StatusNotFound, errCodeNotFound, "task run not found")
	case errors.Is(err, orchestrator.ErrApprovalConflict):
		WriteError(w, http.StatusConflict, errCodeInvalidRequest, err.Error())
	default:
		telemetry.Error(h.logger, ctx, "gateway.tasks.approvals.resolve.failed",
			slog.String("event.name", "gateway.tasks.approvals.resolve.failed"),
			slog.Any("error", err),
		)
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
	}
}

func (h *Handler) HandleCancelTaskRun(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if err := h.taskApplication().RequireRunner(); err != nil {
		writeTaskAppError(w, err)
		return
	}
	task, ok := h.loadAuthorizedTask(ctx, w, r)
	if !ok {
		return
	}
	run, ok := h.loadAuthorizedTaskRun(ctx, w, r, task)
	if !ok {
		return
	}
	var body struct {
		Reason string `json:"reason"`
	}
	// Body is optional — plain POST with no body (or an empty body) is fine.
	if r.ContentLength > 0 {
		_ = json.NewDecoder(r.Body).Decode(&body)
	}

	run, err := h.taskApplication().CancelTaskRun(ctx, task, run, body.Reason)
	if err != nil {
		if writeTaskAppError(w, err) {
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	WriteJSON(w, http.StatusOK, TaskRunResponse{
		Object: "task_run",
		Data:   renderTaskRun(run, task),
	})
}

func (h *Handler) HandleRetryTaskRun(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	task, ok := h.loadAuthorizedTask(ctx, w, r)
	if !ok {
		return
	}
	run, ok := h.loadAuthorizedTaskRun(ctx, w, r, task)
	if !ok {
		return
	}
	result, err := h.taskApplication().RetryTaskRun(ctx, task, run)
	if err != nil {
		if writeTaskAppError(w, err) {
			return
		}
		if writeTaskWorkflowPolicyError(w, err) {
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	WriteJSON(w, http.StatusOK, TaskRunResponse{Object: "task_run", Data: renderTaskRun(result.Run, result.Task)})
}

func (h *Handler) HandleResumeTaskRun(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	task, ok := h.loadAuthorizedTask(ctx, w, r)
	if !ok {
		return
	}
	run, ok := h.loadAuthorizedTaskRun(ctx, w, r, task)
	if !ok {
		return
	}
	var req ResumeTaskRunRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	result, err := h.taskApplication().ResumeTaskRun(ctx, task, run, taskapp.ResumeCommand{
		Reason:          req.Reason,
		BudgetMicrosUSD: req.BudgetMicrosUSD,
	})
	if err != nil {
		if writeTaskAppError(w, err) {
			return
		}
		if writeTaskWorkflowPolicyError(w, err) {
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	WriteJSON(w, http.StatusOK, TaskRunResponse{Object: "task_run", Data: renderTaskRun(result.Run, result.Task)})
}

func (h *Handler) HandleContinueTaskRun(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	task, ok := h.loadAuthorizedTask(ctx, w, r)
	if !ok {
		return
	}
	run, ok := h.loadAuthorizedTaskRun(ctx, w, r, task)
	if !ok {
		return
	}
	var req ContinueTaskRunRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	result, err := h.taskApplication().ContinueTaskRun(ctx, task, run, req.Prompt)
	if err != nil {
		if writeTaskAppError(w, err) {
			return
		}
		if writeTaskWorkflowPolicyError(w, err) {
			return
		}
		msg := err.Error()
		if strings.Contains(msg, "not continuable") {
			WriteError(w, http.StatusConflict, errCodeInvalidRequest, msg)
			return
		}
		if strings.Contains(msg, "not an agent_loop") ||
			strings.Contains(msg, "prompt is required") ||
			strings.Contains(msg, "no agent_conversation") ||
			strings.Contains(msg, "malformed agent_conversation") {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, msg)
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, msg)
		return
	}
	WriteJSON(w, http.StatusOK, TaskRunResponse{Object: "task_run", Data: renderTaskRun(result.Run, result.Task)})
}

// HandleRetryTaskRunFromModelCall re-runs an agent_loop run from model call N,
// preserving the source conversation up to (but not including) that
// call's assistant message. The new run is a sibling of the source
// (not a child) — it gets its own run number and step indices. Only
// terminal runs are eligible; the source must have produced an
// agent_conversation artifact, and the requested call must lie within
// the source Run's authoritative model_call_count.
func (h *Handler) HandleRetryTaskRunFromModelCall(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	task, ok := h.loadAuthorizedTask(ctx, w, r)
	if !ok {
		return
	}
	run, ok := h.loadAuthorizedTaskRun(ctx, w, r, task)
	if !ok {
		return
	}
	var req RetryFromModelCallRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	result, err := h.taskApplication().RetryTaskRunFromModelCall(ctx, task, run, taskapp.RetryFromModelCallCommand{
		ModelCallIndex: req.ModelCallIndex,
		Reason:         req.Reason,
	})
	if err != nil {
		if writeTaskAppError(w, err) {
			return
		}
		if writeTaskWorkflowPolicyError(w, err) {
			return
		}
		// Validation failures (missing conversation, model call out of
		// range, malformed artifact) are user errors — return 400 so
		// the UI can render an actionable message rather than a 500.
		msg := err.Error()
		if strings.Contains(msg, "no agent_conversation") ||
			strings.Contains(msg, "model call") ||
			strings.Contains(msg, "malformed agent_conversation") {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, msg)
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, msg)
		return
	}
	WriteJSON(w, http.StatusOK, TaskRunResponse{Object: "task_run", Data: renderTaskRun(result.Run, result.Task)})
}
