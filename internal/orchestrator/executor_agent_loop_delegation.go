package orchestrator

import (
	"fmt"
	"strings"
	"time"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/pkg/types"
)

const AgentToolDelegateToTeammate = "delegate_to_teammate"

func delegationLeg(task types.Task, run types.TaskRun) bool {
	return run.GoalRole == "" && run.DelegationProviderInstance.Valid() && run.GoalProviderInstance == (types.ProviderInstanceIdentity{}) &&
		coordinatedTeammateRun(task, run)
}

func delegationAvailable(task types.Task, run types.TaskRun) bool {
	if run.GoalRole == types.GoalRoleLead {
		return goalLeg(task, run)
	}
	return delegationLeg(task, run) && validDelegationTargets(task, run)
}

func validDelegationTargets(task types.Task, run types.TaskRun) bool {
	if run.DelegationTargets[0] == "" || run.DelegationTargets[0] == run.DelegationTargets[1] {
		return false
	}
	for _, id := range run.DelegationTargets {
		if id == task.Teammate.TeammateID || id == types.PersonalTeammateID || id != strings.TrimSpace(id) {
			return false
		}
	}
	return true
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
		req.TeammateID == "" || !validTeammateText(req.Brief) {
		return types.TeammateDelegationRequest{}, false
	}
	return req, true
}

func delegationRequest(spec ExecutionSpec, call types.ToolCall) (types.TeammateDelegationRequest, bool) {
	req, ok := delegationArgs(call.Function.Arguments)
	ids := spec.Run.DelegationTargets
	return req, ok && delegationAvailable(spec.Task, spec.Run) && (req.TeammateID == ids[0] || req.TeammateID == ids[1])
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
