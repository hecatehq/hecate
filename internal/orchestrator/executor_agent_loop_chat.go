package orchestrator

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/internal/telemetry"
	"github.com/hecatehq/hecate/internal/workspaceskills"
	"github.com/hecatehq/hecate/pkg/types"
)

type agentLoopModelCall struct {
	Assistant    types.Message
	ThinkingStep types.TaskStep
}

func (e *AgentLoopExecutor) runModelCall(ctx context.Context, spec ExecutionSpec, conversation *agentLoopConversation, runState *agentLoopRunState, tools []types.Tool, modelCall int, startedAt time.Time) (agentLoopModelCall, *ExecutionResult, error) {
	if err := workspaceskills.ValidateFrozen(spec.Task.WorkspaceSkills); err != nil {
		failed, failureErr := e.failedFromError(spec, runState.Steps(), runState.Artifacts(), runState.NextStepIndex(), startedAt, "Frozen workspace skills could not be validated; no model request was sent.")
		return agentLoopModelCall{}, runState.attachAccounting(failed), failureErr
	}
	if conversation.hasPrivateAttachmentToolResults() {
		budget, err := resolvedAttachmentContextBudget(ctx, spec)
		if err != nil {
			failed, failureErr := e.failedFromError(spec, runState.Steps(), runState.Artifacts(), runState.NextStepIndex(), startedAt,
				"Attachment context could not be validated for the current provider route; no model request was sent.")
			return agentLoopModelCall{}, runState.attachAccounting(failed), failureErr
		}
		conversation.pruneAttachmentToolResults(budget)
	}
	messages := conversation.Messages()
	req := agentLoopChatRequest(spec, messages, tools)
	// Coordinated teammate runs are pinned by admission. Never replace
	// that exact route with metadata from an earlier response.
	if !spec.Run.DelegationProviderInstance.Valid() && !spec.Run.GoalProviderInstance.Valid() {
		runState.fenceProviderBoundRequest(&req)
	}
	var appRoute types.AppActionRoute
	if err := bindAppModelCall(&spec, &req, conversation.privateAppRoute, &appRoute); err != nil {
		failed, failureErr := e.failedFromError(spec, runState.Steps(), runState.Artifacts(), runState.NextStepIndex(), startedAt, err.Error())
		return agentLoopModelCall{}, runState.attachAccounting(failed), failureErr
	}
	// Reserve the logical call before entering either streaming or unary
	// dispatch. A partial response, error, or failed write cannot release it.
	if spec.recordModelCallDispatch != nil {
		if err := spec.recordModelCallDispatch(taskstate.ModelCallDispatch{Index: modelCall}); err != nil {
			return modelDispatchFailure(runState, err, "could not reserve model call before dispatch. No new request was sent. Check provider usage before retrying")
		}
	}
	resp, err := e.dispatchModelCall(ctx, spec, conversation.ArtifactID(), messages, modelCall, req)
	runState.RecordRoute(resp)
	restoreCompletedConversation := func(cause error) error {
		repairSpec := spec
		if repairSpec.RepairArtifact != nil {
			repairSpec.UpsertArtifact = repairSpec.RepairArtifact
		}
		artifact, restoreErr := conversation.UpsertArtifact(repairSpec, modelCall-1, time.Now().UTC())
		if artifact != nil {
			runState.TrackConversationArtifact(artifact)
		}
		if restoreErr != nil {
			return errors.Join(cause, fmt.Errorf("restore completed conversation after failed model call: %w", restoreErr))
		}
		return cause
	}
	if err != nil {
		err = restoreCompletedConversation(err)
		failed, ferr := e.failedFromError(spec, runState.Steps(), runState.Artifacts(), runState.NextStepIndex(), startedAt, modelCallErrorMessage(spec, modelCall, len(tools) > 0, err))
		if failed != nil {
			failed.modelUsageIncomplete = true
		}
		return agentLoopModelCall{}, runState.attachAccounting(failed), ferr
	}
	if resp == nil || len(resp.Choices) == 0 {
		emptyErr := restoreCompletedConversation(fmt.Errorf("LLM returned empty response on model call %d", modelCall))
		failed, ferr := e.failedFromError(spec, runState.Steps(), runState.Artifacts(), runState.NextStepIndex(), startedAt,
			emptyErr.Error())
		if failed != nil {
			failed.modelUsageIncomplete = true
		}
		return agentLoopModelCall{}, runState.attachAccounting(failed), ferr
	}

	assistantMsg := resp.Choices[0].Message
	// Browser targets intentionally exclude query strings and fragments, and
	// flow selectors have a compact safe grammar. Strip invalid raw arguments
	// before the assistant message is emitted or checkpointed, where rejected
	// fields could otherwise retain operator or application data.
	assistantMsg = sanitizeBrowserInspectionToolCalls(assistantMsg)
	assistantMsg = sanitizeBrowserFlowToolCalls(assistantMsg)
	toolCallValidationErr := validateRunToolCallBatch(spec, assistantMsg.ToolCalls)
	appRequested := connectedAppRequested(assistantMsg.ToolCalls, spec.connectedAppGrants)
	if appRequested && !appRoute.Valid() && toolCallValidationErr == nil {
		toolCallValidationErr = errors.New("cannot use an app without a verified model connection")
	}
	if toolCallValidationErr == nil {
		emitAssistantMessageEvents(spec, modelCall, assistantMsg)
	}
	thinkingMessage := assistantMsg
	conversationMessage := assistantMsg
	if toolCallValidationErr != nil {
		// Invalid bundles are provider evidence, never executable conversation
		// state. Keep persistence bounded and intentionally invalid on recovery:
		// a worker crash before the failure Step lands must fail validation again
		// instead of interpreting a tool-free assistant as a final answer.
		thinkingMessage.ToolCalls = nil
		conversationMessage.ToolCalls = []types.ToolCall{{
			Type: "function",
			Function: types.ToolCallFunction{
				Name:      "builtin.invalid_tool_call_bundle",
				Arguments: `{}`,
			},
		}}
	}

	modelCallCost := runState.AccumulateCost(resp)
	thinkingStep := buildThinkingStep(spec, runState.NextStepIndex(), modelCall, startedAt, thinkingMessage, resp, runState.CostSpent())
	if appRequested && toolCallValidationErr == nil {
		thinkingStep.AppActionRoute = appRoute
	}
	if spec.Run.TeammateAttempt == types.TeammateAttemptFirst && resp.Usage.TotalTokens > 0 {
		thinkingStep.TeammateTokens = int64(resp.Usage.TotalTokens)
	}
	if toolCallValidationErr != nil {
		delete(thinkingStep.OutputSummary, "tool_calls")
		thinkingStep.OutputSummary["tool_call_count"] = len(assistantMsg.ToolCalls)
		thinkingStep.OutputSummary["invalid_tool_call_bundle"] = true
	}
	if err := runState.AddStep(spec, thinkingStep); err != nil {
		return agentLoopModelCall{}, nil, err
	}
	runState.AddModelCallCost(modelCall, thinkingStep.ID, modelCallCost, len(assistantMsg.ToolCalls))

	conversation.AppendAssistant(conversationMessage)
	if art, err := conversation.UpsertArtifact(spec, modelCall, startedAt); err != nil {
		return agentLoopModelCall{}, nil, err
	} else {
		runState.TrackConversationArtifact(art)
	}
	if spec.recordModelCallDispatch != nil {
		if err := spec.recordModelCallDispatch(taskstate.ModelCallDispatch{
			Index: modelCall, Checkpointed: true, TotalCostMicrosUSD: runState.CostSpent(),
		}); err != nil {
			return modelDispatchFailure(runState, err, "could not confirm the model response checkpoint. Check provider usage before retrying")
		}
	}
	if toolCallValidationErr != nil {
		failed, failureErr := e.failedFromError(
			spec,
			runState.Steps(),
			runState.Artifacts(),
			runState.NextStepIndex(),
			startedAt,
			fmt.Sprintf("model call %d returned an invalid tool-call bundle: %v", modelCall, toolCallValidationErr),
		)
		return agentLoopModelCall{}, runState.attachAccounting(failed), failureErr
	}

	return agentLoopModelCall{
		Assistant:    assistantMsg,
		ThinkingStep: thinkingStep,
	}, nil, nil
}

func modelDispatchFailure(state *agentLoopRunState, cause error, message string) (agentLoopModelCall, *ExecutionResult, error) {
	if errors.Is(cause, taskstate.ErrRunClaimLost) {
		return agentLoopModelCall{}, nil, cause
	}
	// A raw executor error would discard completed calls when cancellation
	// wins just before a receipt write. Settle through the trusted result path.
	failed := state.Result("failed")
	failed.LastError, failed.OtelStatusCode, failed.OtelStatusMessage = message, "error", "model_dispatch_unconfirmed"
	failed.modelDispatchFailed = true
	return agentLoopModelCall{}, failed, nil
}

func agentLoopChatRequest(spec ExecutionSpec, messages []types.Message, tools []types.Tool) types.ChatRequest {
	// ProviderHint carries the operator's pinned provider from
	// task.RequestedProvider (mirrored to run.Provider at run-create
	// time). Without it the router falls back to its default — which
	// historically picked OpenAI for generic model ids and surfaced
	// as "api key is required for cloud provider openai" when the
	// operator had only configured a local provider like Ollama.
	// Empty hint preserves the existing auto-route behavior for
	// tasks that didn't specify a provider.
	requirements := spec.ChatRequirements
	// Rich input needs one candidate that is explicitly capable of both the
	// image and the tool catalog. A Hecate-owned manual proof is also an
	// explicit tool capability requirement, even without an image: it carries
	// a private exact-provider/generation/model/expiry fence. Ordinary Task
	// Runs retain their established optimistic behavior for unknown discovery.
	requirements.ToolCalling = len(tools) > 0 && (spec.InputMessage != nil || spec.AttachmentReader != nil || requirements.ImageInput || requirements.ToolCallingVerified)
	return types.ChatRequest{
		RequestID:    spec.RequestID,
		Model:        spec.Run.Model,
		Messages:     workspaceskills.Messages(messages, spec.Task.WorkspaceSkills),
		Tools:        tools,
		Requirements: requirements,
		Scope: types.RequestScope{
			ProviderHint: spec.Run.Provider,
		},
	}
}

func modelCallErrorMessage(spec ExecutionSpec, modelCall int, toolsRequired bool, err error) string {
	message := fmt.Sprintf("model call %d failed: %v", modelCall, err)
	if !toolsRequired || !isModelLacksToolsError(err) {
		return message
	}
	return fmt.Sprintf("model call %d failed: model %q does not support tool-calling, which agent_loop requires. Pick a tool-capable model (e.g. gpt-4o-mini, claude-sonnet-4-6, qwen2.5-coder for Ollama). Underlying error: %v", modelCall, spec.Run.Model, err)
}

func (e *AgentLoopExecutor) performModelCall(ctx context.Context, spec ExecutionSpec, conversationArtifactID string, messages []types.Message, modelCall int, req types.ChatRequest) (*types.ChatResponse, error) {
	streamer, ok := e.llm.(AgentLLMStreamingClient)
	if !ok {
		return e.llm.Chat(ctx, req)
	}
	// A failed private stream may include provider diagnostics in its partial
	// output. Only checkpoint an accepted, complete assistant response.
	if providerdispatch.HasPrivateInput(ctx) {
		return streamer.ChatStream(ctx, req, func(string) {})
	}
	var streamed strings.Builder
	var lastPersistedLen int
	var lastPersistedAt time.Time
	var persistErr error
	persistPartial := func(force bool) {
		if persistErr != nil {
			return
		}
		content := streamed.String()
		if strings.TrimSpace(content) == "" {
			return
		}
		now := time.Now().UTC()
		if !force && len(content)-lastPersistedLen < 24 && now.Sub(lastPersistedAt) < 100*time.Millisecond {
			return
		}
		partial := make([]types.Message, 0, len(messages))
		partial = append(partial, messages...)
		partial = append(partial, types.Message{Role: "assistant", Content: content})
		_, persistErr = upsertConversationArtifact(spec, conversationArtifactID, partial, modelCall-1, "streaming", now)
		if persistErr == nil {
			lastPersistedLen = len(content)
			lastPersistedAt = now
		}
	}
	resp, err := streamer.ChatStream(ctx, req, func(delta string) {
		if delta == "" {
			return
		}
		streamed.WriteString(delta)
		persistPartial(false)
	})
	persistPartial(true)
	if err != nil {
		// Streaming providers can return the route that received an attempted
		// request alongside a transport error. Preserve it so a rich-input run
		// records the disclosure fence even though no complete reply exists.
		return resp, err
	}
	if persistErr != nil {
		return resp, persistErr
	}
	return resp, nil
}

func (e *AgentLoopExecutor) runWithoutLLM(_ context.Context, spec ExecutionSpec, initialArtifacts []types.TaskArtifact) (*ExecutionResult, error) {
	startedAt := spec.StartedAt
	if startedAt.IsZero() {
		startedAt = time.Now().UTC()
	}
	const errMsg = "agent_loop requires an LLM client — configure a provider and restart, or use execution_kind=shell/git/file for deterministic tasks"
	step := types.TaskStep{
		ID:         spec.NewID("step"),
		TaskID:     spec.Task.ID,
		RunID:      spec.Run.ID,
		Index:      1,
		Kind:       "model",
		Title:      "Agent loop unavailable",
		Status:     "failed",
		Phase:      "planning",
		Result:     telemetry.ResultError,
		ToolName:   "builtin.agent_loop",
		Error:      errMsg,
		StartedAt:  startedAt,
		FinishedAt: startedAt,
		RequestID:  spec.RequestID,
		TraceID:    spec.TraceID,
	}
	if err := upsertTaskStep(spec, step); err != nil {
		return nil, err
	}
	for _, artifact := range initialArtifacts {
		if err := upsertTaskArtifact(spec, artifact); err != nil {
			return nil, err
		}
	}
	return &ExecutionResult{
		Status:            "failed",
		Steps:             []types.TaskStep{step},
		Artifacts:         initialArtifacts,
		LastError:         errMsg,
		OtelStatusCode:    "error",
		OtelStatusMessage: errMsg,
	}, nil
}

// isModelLacksToolsError detects the upstream signal that the chosen
// model rejects the `tools` field. Different providers phrase it
// differently, so we match a few common substrings rather than a
// rigid status-code check. False positives just mean an extra hint
// in the error — preferable to silently leaving the operator
// puzzled by a "400 invalid_request_error" with no remedy.
func isModelLacksToolsError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	// Ollama: "<model> does not support tools"
	// OpenAI: "tools is not supported with <model>" / "<model> does not support tool calls"
	// Anthropic: "this model does not support tool use"
	// Together AI: "this model does not support function calling"
	for _, needle := range []string{
		"does not support tools",
		"does not support tool calls",
		"does not support tool use",
		"does not support function calling",
		"tools is not supported",
	} {
		if strings.Contains(msg, needle) {
			return true
		}
	}
	return false
}

// failedFromError appends a synthetic "agent loop failed" step that
// carries the error message as its output. Returns a "failed"
// ExecutionResult ready for the runner.
func (e *AgentLoopExecutor) failedFromError(spec ExecutionSpec, allSteps []types.TaskStep, allArtifacts []types.TaskArtifact, stepIndex int, startedAt time.Time, msg string) (*ExecutionResult, error) {
	msg = appFailureMessage(spec, allSteps, msg)
	step := types.TaskStep{
		ID:         spec.NewID("step"),
		TaskID:     spec.Task.ID,
		RunID:      spec.Run.ID,
		Index:      stepIndex,
		Kind:       "model",
		Title:      "Agent loop failed",
		Status:     "failed",
		Phase:      "execution",
		Result:     telemetry.ResultError,
		ToolName:   "builtin.agent_loop",
		Error:      msg,
		StartedAt:  startedAt,
		FinishedAt: time.Now().UTC(),
		RequestID:  spec.RequestID,
		TraceID:    spec.TraceID,
	}
	if err := upsertTaskStep(spec, step); err != nil {
		return nil, err
	}
	allSteps = append(allSteps, step)
	return &ExecutionResult{
		Status:            "failed",
		Steps:             allSteps,
		Artifacts:         allArtifacts,
		LastError:         msg,
		OtelStatusCode:    "error",
		OtelStatusMessage: msg,
	}, nil
}
