package orchestrator

import (
	"time"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/pkg/types"
)

const AgentToolReportGoalProgress = "report_goal_progress"

// One goal pin covers every step. A helper uses its own Task and policy
// but has neither authority to delegate nor authority to report progress.
func goalLeg(task types.Task, run types.TaskRun) bool {
	if !run.GoalProviderInstance.Valid() || run.DelegationProviderInstance != (types.ProviderInstanceIdentity{}) ||
		!coordinatedTeammateRun(task, run) {
		return false
	}
	switch run.GoalRole {
	case types.GoalRoleLead:
		return validDelegationTargets(task, run)
	case "", types.GoalRoleHelper:
		return run.DelegationTargets == ([2]string{})
	default:
		return false
	}
}

func goalProgressAvailable(task types.Task, run types.TaskRun) bool {
	return run.GoalRole != types.GoalRoleHelper && goalLeg(task, run)
}

func goalProgressTool() types.Tool {
	return types.Tool{Type: "function", Function: types.ToolFunction{
		Name:        AgentToolReportGoalProgress,
		Description: "Finish this goal checkpoint. Call alone. Use continue for remaining work you can do, blocked when you need operator input, or completed when you have verified the goal.",
		Parameters: []byte(`{
			"type":"object",
			"properties":{
				"status":{"type":"string","enum":["continue","blocked","completed"]},
				"report":{"type":"string","description":"Progress, evidence and next step or blocker, at most 2048 UTF-8 bytes."}
			},
			"required":["status","report"],
			"additionalProperties":false
		}`),
	}}
}

func goalProgressArgs(raw string) (types.TeammateGoalProgress, bool) {
	var progress types.TeammateGoalProgress
	if len(raw) > 16<<10 || json.Unmarshal([]byte(raw), &progress, json.RejectUnknownMembers(true)) != nil || !validTeammateText(progress.Report) {
		return types.TeammateGoalProgress{}, false
	}
	switch progress.Status {
	case types.GoalProgressContinue, types.GoalProgressBlocked, types.GoalProgressCompleted:
		return progress, true
	default:
		return types.TeammateGoalProgress{}, false
	}
}

func dispatchGoalProgress(spec ExecutionSpec, call types.ToolCall, stepIndex int, when time.Time) agentLoopToolDispatchResult {
	progress, ok := goalProgressArgs(call.Function.Arguments)
	if !ok || !goalProgressAvailable(spec.Task, spec.Run) {
		return blockedNativeToolCall(spec, call, stepIndex, when, "teammate_goal",
			"goal reporting is not available for this call", "check the goal, status and report")
	}
	return agentLoopToolDispatchResult{
		goalProgress: progress,
		Text:         "Goal progress reported.",
		Step: &types.TaskStep{
			Title: "Reported goal progress", Status: "completed", Phase: "execution",
			Input: map[string]any{"status": progress.Status, "report_bytes": len(progress.Report)},
		},
	}
}
