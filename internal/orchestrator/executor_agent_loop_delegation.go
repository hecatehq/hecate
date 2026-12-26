package orchestrator

import (
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/pkg/types"
)

const AgentToolDelegateToTeammate = "delegate_to_teammate"

// The lead and every worker are separate first attempts. Only a lead may
// propose a handoff. Neither a prompt nor a previous run can opt into this.
func delegationLeg(task types.Task, run types.TaskRun) bool {
	return task.OriginKind == "chat" && task.ProjectID != "" && task.OutcomeTeammateID() != "" &&
		task.WorkspaceMode == "persistent" && run.TaskID == task.ID && run.ProjectID == task.ProjectID &&
		run.Number == 1 && run.TeammateAttempt == types.TeammateAttemptFirst && run.WorkflowMode == "" &&
		run.ScheduleID == "" && run.ScheduleOccurrenceID == "" && run.ScheduledFor.IsZero() &&
		task.TeammateRecall == nil && run.InputRef == "" && len(task.MCPServers) == 0 && !agentPresetDisablesTools(task) &&
		run.DelegationProviderInstance.Valid() && run.DelegationRequest == (types.TeammateDelegationRequest{}) &&
		run.Provider != "" && !strings.EqualFold(run.Provider, "auto") && run.Provider == task.RequestedProvider &&
		run.Model != "" && run.Model == task.RequestedModel
}

func delegationAvailable(task types.Task, run types.TaskRun) bool {
	if !delegationLeg(task, run) || run.DelegationTargets[0] == "" || run.DelegationTargets[0] == run.DelegationTargets[1] {
		return false
	}
	for _, id := range run.DelegationTargets {
		if id == task.Teammate.TeammateID || id == types.PersonalTeammateID || id != strings.TrimSpace(id) {
			return false
		}
	}
	return true
}

// Workers and the final synthesis have no targets, but still must use
// exactly the connection admitted for the lead's turn.
func bindDelegationRoute(spec *ExecutionSpec) error {
	run := spec.Run
	if run.DelegationProviderInstance == (types.ProviderInstanceIdentity{}) && run.DelegationTargets == ([2]string{}) {
		return nil
	}
	req := &spec.ChatRequirements
	if !delegationLeg(spec.Task, run) || (run.DelegationTargets != ([2]string{}) && !delegationAvailable(spec.Task, run)) ||
		(spec.ResumeCheckpoint != nil && !spec.ResumeCheckpoint.SameRun) ||
		(req.ProviderInstance.Valid() && req.ProviderInstance != run.DelegationProviderInstance) {
		return errors.New("invalid project teammate delegation or provider binding")
	}
	req.NoProviderFailover, req.ExactProvider, req.ProviderInstance = true, true, run.DelegationProviderInstance
	return nil
}

func delegationTool(targets [2]string) types.Tool {
	ids := targets[:]
	if targets[1] == "" {
		ids = ids[:1]
	}
	choices, _ := json.Marshal(ids)
	return types.Tool{Type: "function", Function: types.ToolFunction{
		Name:        AgentToolDelegateToTeammate,
		Description: "Request one approved project teammate to do a specific job in this workspace. Call alone: this ends your run. The job has not started yet.",
		Parameters: []byte(fmt.Sprintf(`{
			"type":"object",
			"properties":{
				"teammate_id":{"type":"string","enum":%s},
				"brief":{"type":"string","description":"Self-contained assignment, at most 2048 UTF-8 bytes."}
			},
			"required":["teammate_id","brief"],
			"additionalProperties":false
		}`, choices)),
	}}
}

func delegationArgs(raw string) (types.TeammateDelegationRequest, bool) {
	var req types.TeammateDelegationRequest
	if len(raw) > 16<<10 || json.Unmarshal([]byte(raw), &req, json.RejectUnknownMembers(true)) != nil ||
		req.TeammateID == "" || strings.TrimSpace(req.Brief) == "" || len(req.Brief) > 2048 ||
		strings.ContainsFunc(req.Brief, func(r rune) bool {
			return unicode.Is(unicode.Bidi_Control, r) || (unicode.IsControl(r) && r != '\n' && r != '\t')
		}) {
		return types.TeammateDelegationRequest{}, false
	}
	return req, true
}

func delegationRequest(spec ExecutionSpec, call types.ToolCall) (types.TeammateDelegationRequest, bool) {
	req, ok := delegationArgs(call.Function.Arguments)
	ids := spec.Run.DelegationTargets
	return req, ok && delegationAvailable(spec.Task, spec.Run) && (req.TeammateID == ids[0] || req.TeammateID == ids[1])
}

// Validate before publishing a proposal or persisting arguments, including
// on approval recovery. Never dispatch the prefix of a mixed batch.
func validateRunToolCallBatch(spec ExecutionSpec, calls []types.ToolCall) error {
	if err := validateAgentToolCallBatch(calls); err != nil {
		return err
	}
	for _, call := range calls {
		if call.Function.Name == AgentToolDelegateToTeammate {
			if _, ok := delegationRequest(spec, call); !ok || len(calls) != 1 {
				return errors.New("delegation requires a single call, an approved teammate and a brief of up to 2048 bytes")
			}
		}
	}
	return nil
}

func dispatchDelegation(spec ExecutionSpec, call types.ToolCall, stepIndex int, when time.Time) agentLoopToolDispatchResult {
	req, ok := delegationRequest(spec, call)
	if !ok {
		return blockedNativeToolCall(spec, call, stepIndex, when, "teammate_delegation",
			"delegation is not available for this call", "choose a permitted teammate and a short brief")
	}
	return agentLoopToolDispatchResult{
		delegation: req,
		Text:       "Delegation requested. No teammate work has started.",
		Step: &types.TaskStep{
			Title: "Requested teammate delegation", Status: "completed", Phase: "execution",
			Input: map[string]any{"brief_bytes": len(req.Brief)},
		},
	}
}
