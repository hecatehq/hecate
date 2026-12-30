package orchestrator

import (
	"errors"
	"strings"
	"unicode"

	"github.com/hecatehq/hecate/internal/connectedapps"
	"github.com/hecatehq/hecate/pkg/types"
)

// Delegation legs and goal checkpoints are separate first attempts. Neither
// a prompt nor a previous run can opt into these coordination tools.
func coordinatedTeammateRun(task types.Task, run types.TaskRun) bool {
	return task.OriginKind == "chat" && task.ProjectID != "" && task.OutcomeTeammateID() != "" &&
		task.WorkspaceMode == "persistent" && run.TaskID == task.ID && run.ProjectID == task.ProjectID &&
		run.Number == 1 && run.TeammateAttempt == types.TeammateAttemptFirst && run.WorkflowMode == "" &&
		run.ScheduleID == "" && run.ScheduleOccurrenceID == "" && run.ScheduledFor.IsZero() &&
		task.TeammateRecall == nil && run.InputRef == "" && len(task.MCPServers) == 0 && !agentPresetDisablesTools(task) &&
		run.DelegationRequest == (types.TeammateDelegationRequest{}) && run.GoalProgress == (types.TeammateGoalProgress{}) &&
		run.Provider != "" && !strings.EqualFold(run.Provider, "auto") && run.Provider == task.RequestedProvider &&
		run.Model != "" && run.Model == task.RequestedModel
}

// Delegated workers and the final synthesis have no targets, but still must
// use exactly the connection admitted for the lead's turn.
func bindTeammateRoute(spec *ExecutionSpec) error {
	run := spec.Run
	// A pause records the routed model for accounting. Only a verified
	// approval for this Run's own pending batch may restore the requested
	// model on the executor copy. The gateway applies policy again on each
	// fresh call; a manual tool proof never permits a rewrite.
	if cp := spec.ResumeCheckpoint; cp != nil && cp.SameRun && cp.SourceRunID == run.ID &&
		cp.PendingToolCallsApproved && cp.PendingToolCallsOriginRunID == run.ID &&
		run.Model != "" && !spec.ChatRequirements.ToolCallingVerified && !run.ToolCallingVerification.Valid() {
		run.Model = spec.Task.RequestedModel
	}
	var pin types.ProviderInstanceIdentity
	switch {
	case run.GoalProviderInstance != (types.ProviderInstanceIdentity{}) || run.GoalRole != "":
		if !goalLeg(spec.Task, run) {
			return errors.New("invalid project teammate goal binding")
		}
		pin = run.GoalProviderInstance
	case run.DelegationProviderInstance != (types.ProviderInstanceIdentity{}) || run.DelegationTargets != ([2]string{}):
		if !delegationLeg(spec.Task, run) || (run.DelegationTargets != ([2]string{}) && !delegationAvailable(spec.Task, run)) {
			return errors.New("invalid project teammate delegation binding")
		}
		pin = run.DelegationProviderInstance
	default:
		return nil
	}
	req := &spec.ChatRequirements
	if spec.InputMessage != nil || spec.AttachmentReader != nil || req.ImageInput ||
		(spec.ResumeCheckpoint != nil && (!spec.ResumeCheckpoint.SameRun || spec.ResumeCheckpoint.SourceRunID != run.ID)) ||
		(req.ProviderInstance != (types.ProviderInstanceIdentity{}) && req.ProviderInstance != pin) {
		return errors.New("invalid project teammate input or provider binding")
	}
	spec.Run.Model = run.Model
	req.NoProviderFailover, req.ExactProvider, req.ProviderInstance = true, true, pin
	return nil
}

func validTeammateText(s string) bool {
	return len(s) <= 2048 && strings.TrimSpace(s) != "" && !strings.ContainsFunc(s, func(r rune) bool {
		return unicode.Is(unicode.Bidi_Control, r) || (unicode.IsControl(r) && r != '\n' && r != '\t')
	})
}

func interruptedTeammateReport(state *agentLoopRunState, message, reason string) *ExecutionResult {
	failed := state.Result("failed")
	failed.LastError = message
	failed.OtelStatusCode = "error"
	failed.OtelStatusMessage = reason
	return failed
}

// Validate before publishing a proposal or persisting arguments, including
// on approval recovery. Never dispatch the prefix of a mixed batch.
func validateRunToolCallBatch(spec ExecutionSpec, calls []types.ToolCall) error {
	if err := validateAgentToolCallBatch(calls); err != nil {
		return err
	}
	for _, call := range calls {
		if connectedapps.RequiresReview(call.Function.Name) && connectedAppReview(calls) == nil {
			return errors.New("an app review requires a single call with valid arguments up to 4 KiB")
		}
		switch call.Function.Name {
		case AgentToolDelegateToTeammate:
			if _, ok := delegationRequest(spec, call); !ok || len(calls) != 1 {
				return errors.New("delegation requires a single call, an approved teammate and a brief of up to 2048 bytes")
			}
		case AgentToolReportGoalProgress:
			if _, ok := goalProgressArgs(call.Function.Arguments); !ok || len(calls) != 1 || !goalProgressAvailable(spec.Task, spec.Run) {
				return errors.New("goal progress requires an active goal, a single call, a valid status and a report of up to 2048 bytes")
			}
		}
	}
	return nil
}
