package orchestrator

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/connectedapps"
	"github.com/hecatehq/hecate/internal/telemetry"
	"github.com/hecatehq/hecate/pkg/types"
)

// ConnectedApps supplies the authorized tool names for a personal conversation.
// Execute rechecks the grant and the model connection before every request.
// Credentials never cross this boundary.
type ConnectedApps interface {
	Grants(ctx context.Context, task types.Task) map[string]string
	Execute(ctx context.Context, task types.Task, action connectedapps.Action) (json.RawMessage, error)
}

func WithConnectedApps(apps ConnectedApps) AgentLoopExecutorOption {
	return func(e *AgentLoopExecutor) {
		e.toolDispatcher.connectedApps = apps
	}
}

const (
	connectedAppWriteKind      = "connected_app_write"
	connectedAppReadKind       = "connected_app_read"
	connectedAppGrantDigestKey = "connected_app_grant_digest"
)

// IsConnectedAppReviewKind identifies approvals that require the operator to
// return the complete action shown in the review.
func IsConnectedAppReviewKind(kind string) bool {
	return kind == connectedAppWriteKind || kind == connectedAppReadKind
}

// A later failure cannot undo an app write. A completed step can also
// represent a policy refusal, so require a successful dispatch for this run.
func appFailureMessage(spec ExecutionSpec, steps []types.TaskStep, message string) string {
	const warning = "An app action already succeeded. Do not repeat it. Check the destination. "
	if strings.HasPrefix(message, warning) {
		return message
	}
	confirmed := func(step types.TaskStep) bool {
		_, write := connectedapps.AppForTool(step.ToolName)
		return write && step.Kind == "tool" && step.Status == "completed" &&
			step.Result == telemetry.ResultSuccess && step.RunID == spec.Run.ID && step.TaskID == spec.Task.ID
	}
	cp := spec.ResumeCheckpoint
	if slices.ContainsFunc(steps, confirmed) ||
		(cp != nil && cp.SameRun && cp.SourceRunID == spec.Run.ID && slices.ContainsFunc(cp.ToolDispatchSteps, confirmed)) {
		return warning + message
	}
	return message
}

func connectedAppScope(spec ExecutionSpec) bool {
	task, run := spec.Task, spec.Run
	return task.OriginKind == "chat" && task.ProjectID == "" && task.PersonalTeammateID != "" &&
		task.OutcomeTeammateID() == task.PersonalTeammateID && !agentPresetDisablesTools(task) &&
		run.TaskID == task.ID && run.ProjectID == "" && run.WorkflowMode == "" &&
		run.ScheduleID == "" && run.ScheduleOccurrenceID == "" && run.ScheduledFor.IsZero()
}

func connectedAppTools(ctx context.Context, spec ExecutionSpec, apps ConnectedApps, gate agentLoopApprovalGate) ([]types.Tool, map[string]string) {
	if apps == nil || !connectedAppScope(spec) {
		return nil, nil
	}
	grants := apps.Grants(ctx, spec.Task)
	if len(grants) == 0 {
		return nil, nil
	}
	active := make(map[string]string)
	var tools []types.Tool
	for _, tool := range connectedapps.Tools() {
		name := tool.Function.Name
		if grants[name] == "" || agentPresetBlocksNativeNetwork(spec.Task, name) || agentReadOnlyBlocksTool(spec.Task, name) {
			continue
		}
		if effectiveAgentPresetApprovalPolicy(spec) == types.AgentPresetApprovalBlock && gate.requiresAppApproval(name) {
			continue
		}
		active[name] = grants[name]
		tools = append(tools, tool)
	}
	return tools, active
}

func (g agentLoopApprovalGate) requiresAppApproval(name string) bool {
	return connectedapps.RequiresReview(name) || g.requiresExplicitApproval(name)
}

func connectedAppRequested(calls []types.ToolCall, grants map[string]string) bool {
	for _, call := range calls {
		name := call.Function.Name
		if app, _ := connectedapps.AppForTool(name); app != "" && grants[name] != "" {
			return true
		}
	}
	return false
}

type appModelChecker interface {
	AppModelCurrent(types.AppActionRoute) bool
}

func appModelCheck(client AgentLLMClient, route types.AppActionRoute) func() bool {
	checker, ok := client.(appModelChecker)
	return func() bool {
		return ok && route.Valid() && checker.AppModelCurrent(route)
	}
}

// Observe the actual dispatch, which can differ from the initial routing
// decision after failover. Keep the existing rich-input recorder in the chain.
// While private results are live, every attempt must use the original model
// and provider instance, even if a named connection is replaced.
func bindAppModelCall(spec *ExecutionSpec, req *types.ChatRequest, bound types.AppActionRoute, actual *types.AppActionRoute) error {
	if len(spec.connectedAppGrants) == 0 && !bound.Valid() {
		return nil
	}
	if bound.Valid() {
		if previous := req.Requirements.ProviderInstance; previous.Valid() && previous != bound.Instance {
			return errors.New("the model connection changed before the app result could be used")
		}
		req.Scope.ProviderHint, req.Model = bound.Provider, bound.Model
		req.Requirements.ExactProvider, req.Requirements.NoProviderFailover = true, true
		req.Requirements.ProviderInstance = bound.Instance
	}
	record := spec.RecordProviderAttempt
	spec.RecordProviderAttempt = func(route types.RouteDecision) error {
		if bound.Valid() && (route.Provider != bound.Provider || route.Model != bound.Model || route.ProviderInstance != bound.Instance) {
			return errors.New("the model connection changed before the app result could be used")
		}
		if record != nil {
			if err := record(route); err != nil {
				return err
			}
		}
		*actual = types.AppActionRoute{
			Provider: route.Provider, Model: route.Model, Instance: route.ProviderInstance,
			EnvironmentKeyIsolated: true,
		}
		return nil
	}
	return nil
}

// Keep the grant version out of persisted diagnostics. Binding it to the call
// also prevents a reconnect from transferring an approval to a new account.
func connectedAppGrantDigest(calls []types.ToolCall, grants map[string]string) string {
	digest := sha256.New()
	found := false
	for _, call := range calls {
		if app, _ := connectedapps.AppForTool(call.Function.Name); app != "" {
			found = true
			writeAgentToolCallDigest(digest, call)
			writeAgentToolCallDigestField(digest, grants[call.Function.Name])
		}
	}
	if !found {
		return ""
	}
	return hex.EncodeToString(digest.Sum(nil))
}

// A reviewed action must stand alone. Unlike general tool summaries, its payload
// is lossless and has already passed strict provider-specific validation.
func connectedAppReview(calls []types.ToolCall) []string {
	if len(calls) != 1 {
		return nil
	}
	fn := calls[0].Function
	if !connectedapps.RequiresReview(fn.Name) || connectedapps.Validate(fn.Name, json.RawMessage(fn.Arguments)) != nil {
		return nil
	}
	var buf bytes.Buffer
	if json.Compact(&buf, []byte(fn.Arguments)) != nil {
		return nil
	}
	return []string{fn.Name, buf.String()}
}

func connectedAppReviewKind(name string) string {
	if _, write := connectedapps.AppForTool(name); write {
		return connectedAppWriteKind
	}
	return connectedAppReadKind
}

func validAppReview(approval types.TaskApproval, review []string) bool {
	return !approval.ActionSummaryIncomplete && len(review) == 2 && slices.Equal(approval.ActionSummary, review) &&
		connectedapps.RequiresReview(review[0]) && approval.Kind == connectedAppReviewKind(review[0]) &&
		connectedapps.Validate(review[0], json.RawMessage(review[1])) == nil
}

func (d *agentLoopToolDispatcher) dispatchConnectedApp(ctx context.Context, spec ExecutionSpec, call types.ToolCall, index int, when time.Time) agentLoopToolDispatchResult {
	fn := call.Function
	revision := spec.connectedAppGrants[fn.Name]
	if d.connectedApps == nil || revision == "" || !connectedAppScope(spec) {
		return blockedNativeToolCall(spec, call, index, when, "connected_app",
			"app access is unavailable for this conversation", "ask the operator to check this teammate's app permissions")
	}
	if connectedapps.RequiresReview(fn.Name) {
		cp := spec.ResumeCheckpoint
		if cp == nil || !cp.SameRun || cp.SourceRunID != spec.Run.ID || !cp.PendingToolCallsApproved ||
			cp.connectedAppApprovalDigest != connectedAppGrantDigest([]types.ToolCall{call}, spec.connectedAppGrants) {
			return blockedNativeToolCall(spec, call, index, when, "connected_app",
				"this action has no matching approval", "request a new review")
		}
	}
	args := json.RawMessage(fn.Arguments)
	if connectedapps.Validate(fn.Name, args) != nil {
		return agentLoopToolDispatchResult{Text: "Invalid connected app arguments. Check the tool description.", ToolError: true}
	}
	if ctx.Err() != nil {
		return agentLoopToolDispatchResult{Text: "Connected app request cancelled before dispatch.", ToolError: true}
	}
	data, err := d.connectedApps.Execute(ctx, spec.Task, connectedapps.Action{
		Name: fn.Name, Revision: revision, Arguments: args, ModelCurrent: spec.appModelCurrent,
	})
	step := &types.TaskStep{Title: fn.Name, Phase: "execution", Status: "completed"}
	if err != nil {
		step.Status = "failed"
		step.ErrorKind = "connected_app_unavailable"
		step.Error = connectedapps.SafeError(err)
		if errors.Is(err, connectedapps.ErrOutcomeUnknown) {
			step.ErrorKind = "connected_app_outcome_unknown"
		}
		return agentLoopToolDispatchResult{Text: step.Error, Step: step, ToolError: true}
	}
	return agentLoopToolDispatchResult{Text: string(data), Step: step}
}
