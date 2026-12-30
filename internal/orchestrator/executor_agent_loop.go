package orchestrator

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	pathpkg "path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/hecatehq/hecate/internal/browserrunner"
	"github.com/hecatehq/hecate/internal/codeintel"
	"github.com/hecatehq/hecate/internal/connectedapps"
	"github.com/hecatehq/hecate/internal/gitrunner"
	"github.com/hecatehq/hecate/internal/projectlearning"
	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/internal/runtimeevents"
	"github.com/hecatehq/hecate/internal/taskworkflow"
	"github.com/hecatehq/hecate/internal/telemetry"
	"github.com/hecatehq/hecate/internal/websearch"
	"github.com/hecatehq/hecate/internal/workspacecoord"
	"github.com/hecatehq/hecate/internal/workspacefs"
	"github.com/hecatehq/hecate/pkg/types"
)

// AgentLLMClient is the seam the agent loop uses to talk to a model.
// Production wires this to gateway.Service.HandleChat — that gives the
// agent the same provider routing, caching, usage tracking, and audit
// trail as any other client. Tests substitute a fake.
//
// The interface accepts a full ChatRequest (with Tools populated) and
// returns a ChatResponse — the loop then inspects the assistant's
// message for tool_calls.
type AgentLLMClient interface {
	Chat(ctx context.Context, req types.ChatRequest) (*types.ChatResponse, error)
}

// AgentLLMStreamingClient is the optional streaming extension for
// AgentLLMClient. The agent loop uses it when available so chat UIs
// can see assistant text while the model is still producing the response,
// then falls back to Chat for test doubles and non-streaming backends.
type AgentLLMStreamingClient interface {
	ChatStream(ctx context.Context, req types.ChatRequest, onContentDelta func(string)) (*types.ChatResponse, error)
}

// AgentLLMClientFunc is the function-form of AgentLLMClient — saves
// callers from having to declare a struct just to satisfy a one-method
// interface. Production wiring uses this to adapt
// gateway.Service.HandleChat (which returns a wrapped ChatResult) into
// the bare ChatResponse the loop expects.
type AgentLLMClientFunc func(ctx context.Context, req types.ChatRequest) (*types.ChatResponse, error)

func (f AgentLLMClientFunc) Chat(ctx context.Context, req types.ChatRequest) (*types.ChatResponse, error) {
	return f(ctx, req)
}

// AgentLoopExecutor drives an LLM in a tool-use loop. The flow for each
// model call:
//
//  1. Send the conversation (system prompt + user prompt + prior calls)
//     plus the tool catalog to the LLM
//  2. If the assistant returns tool_calls, dispatch each one to the
//     local tool executor (shell / git / file) and append the result
//     as a tool-role message
//  3. If no tool_calls, the assistant has finished; return its message
//     as the final answer
//  4. Loop until done or MaxModelCalls hits
//
// Mid-loop tool calls can be gated on approvals: when the LLM
// requests a tool whose name is in `gatedTools` (e.g. shell_exec,
// http_request), the loop pauses before dispatching, persists the
// conversation, and emits an approval record. On operator approve,
// the same run is re-queued; the loop detects the trailing
// assistant tool_calls without resolved results and dispatches them
// without a second LLM call.
type AgentLoopExecutor struct {
	llm            AgentLLMClient
	maxModelCalls  int
	approvalGate   agentLoopApprovalGate
	toolDispatcher *agentLoopToolDispatcher
	terminalMu     sync.Mutex
	terminalRuns   map[string]*agentLoopTerminals
	terminalClosed bool
	workspaceCoord *workspacecoord.Registry
	// mcpFactory builds a per-run MCP host from the task's
	// MCPServers config. nil = no MCP support; tasks that configure
	// MCPServers will fail with a clear error.
	mcpFactory AgentMCPHostFactory
}

// NewAgentLoopExecutor constructs the loop. A nil LLM client is
// allowed at construction time so the gateway can boot before its
// chat service is wired (main.go calls SetAgentLLMClient as a second
// step). Running an agent_loop task with a nil client fails fast
// with a clear "no LLM configured" error — the right signal for the
// operator to wire a model before retrying.
//
// maxModelCalls caps how many LLM round-trips a single run can do. 0 (or
// negative) defaults to 8 — generous enough for typical multi-step
// tasks but tight enough that a runaway loop costs <$0.10 even on
// expensive models.
//
// gatedTools is the set of tool names that require operator approval
// before execution (e.g. {"shell_exec", "git_exec"}). When the LLM
// asks for any tool in this set, the loop pauses, emits an approval
// record, and returns awaiting_approval. The runner persists the
// approval; when the operator approves, the same run is re-queued
// and the loop hydrates from the saved conversation, dispatches the
// previously-pending tool calls, and continues. Empty/nil removes
// optional gates but never mandatory browser or connected app reviews.
func NewAgentLoopExecutor(llm AgentLLMClient, shell Executor, file Executor, git Executor, maxModelCalls int, gatedTools []string, httpPolicy HTTPRequestPolicy, opts ...AgentLoopExecutorOption) *AgentLoopExecutor {
	if maxModelCalls <= 0 {
		maxModelCalls = 8
	}
	// Apply safe defaults to the HTTP policy. Operators who don't
	// configure HECATE_TASK_HTTP_* still get sensible bounds.
	if httpPolicy.Timeout <= 0 {
		httpPolicy.Timeout = 30 * time.Second
	}
	if httpPolicy.MaxResponseBytes <= 0 {
		httpPolicy.MaxResponseBytes = 256 * 1024
	}
	// Dedicated client per executor so the timeout is enforced and
	// connections are pooled. We don't enable redirects-following
	// past 10 (Go's default) — agents that get stuck redirect-looping
	// blow through their max-model-calls cap before causing damage.
	httpClient := &http.Client{Timeout: httpPolicy.Timeout}

	executor := &AgentLoopExecutor{
		llm:           llm,
		maxModelCalls: maxModelCalls,
		approvalGate:  newAgentLoopApprovalGate(gatedTools),
		toolDispatcher: &agentLoopToolDispatcher{
			shell:            shell,
			file:             file,
			git:              git,
			codeIntelligence: codeintel.NewService(),
			httpPolicy:       httpPolicy,
			httpClient:       httpClient,
		},
	}
	for _, opt := range opts {
		if opt != nil {
			opt(executor)
		}
	}
	return executor
}

type AgentLoopExecutorOption func(*AgentLoopExecutor)

// WithCodeIntelligenceService replaces the local, allowlisted semantic and
// structural code-intelligence service. Passing nil disables dispatch while
// retaining a clear tool error for stale or resumed model calls.
func WithCodeIntelligenceService(service codeintel.Querier) AgentLoopExecutorOption {
	return func(e *AgentLoopExecutor) {
		if e == nil || e.toolDispatcher == nil {
			return
		}
		e.toolDispatcher.codeIntelligence = service
	}
}

func WithWebSearchClient(client websearch.Client) AgentLoopExecutorOption {
	return func(e *AgentLoopExecutor) {
		if e == nil || e.toolDispatcher == nil {
			return
		}
		e.toolDispatcher.webSearch = client
	}
}

// WithBrowserInspector wires Hecate's native, approval-gated browser evidence
// seam. A nil inspector deliberately leaves browser_inspect out of the model
// catalog; there is no fallback to a host browser or external agent adapter.
func WithBrowserInspector(inspector browserrunner.Inspector) AgentLoopExecutorOption {
	return func(e *AgentLoopExecutor) {
		if e == nil || e.toolDispatcher == nil {
			return
		}
		e.toolDispatcher.browserInspector = inspector
		e.approvalGate.browserInspectionAvailable = inspector != nil
	}
}

// WithBrowserFlowRunner wires Hecate's stronger, approval-gated ephemeral
// browser interaction seam. It is separate from WithBrowserInspector so a
// script-enabled flow can never broaden static inspection by accident.
func WithBrowserFlowRunner(runner browserrunner.FlowRunner) AgentLoopExecutorOption {
	return func(e *AgentLoopExecutor) {
		if e == nil || e.toolDispatcher == nil {
			return
		}
		e.toolDispatcher.browserFlowRunner = runner
		e.approvalGate.browserFlowAvailable = runner != nil
	}
}

// SetMetrics wires an OrchestratorMetrics instance for MCP-tool-call
// telemetry. Safe to call after construction; nil clears any
// previously-set metrics. Production wires this once at runner setup
// (the runner already holds the metrics via SetMetrics; it forwards
// the same instance here so the agent loop and the runner share
// instruments).
func (e *AgentLoopExecutor) SetMetrics(m *telemetry.OrchestratorMetrics) {
	if e.toolDispatcher != nil {
		e.toolDispatcher.SetMetrics(m)
	}
}

// SetWorkspaceCoordinator installs the process-scoped workspace registry used
// by native terminal handles. Each terminal keeps its own writer lease because
// handles intentionally survive an awaiting-approval Execute return after the
// runner's attempt-scoped lease is released.
func (e *AgentLoopExecutor) SetWorkspaceCoordinator(registry *workspacecoord.Registry) {
	if e == nil {
		return
	}
	e.terminalMu.Lock()
	e.workspaceCoord = registry
	e.terminalMu.Unlock()
}

// SetMCPHostFactory wires the factory used to bring up per-task MCP
// hosts. Production runners set this to DefaultMCPHostFactory at
// startup; tests substitute an in-memory factory. nil disables MCP
// host support — agent_loop tasks that configure MCPServers will be
// failed at the start of Execute with a clear error rather than
// silently dropping the configured tools.
func (e *AgentLoopExecutor) SetMCPHostFactory(f AgentMCPHostFactory) {
	e.mcpFactory = f
}

// Execute runs the loop. Steps and artifacts produced by each model call
// (model thinking + tool execution) are upserted via the spec's
// callbacks; the final ExecutionResult mirrors the standard executor
// shape so the runner can persist it identically.
func (e *AgentLoopExecutor) Execute(ctx context.Context, spec ExecutionSpec) (res *ExecutionResult, err error) {
	if spec.NewID == nil {
		return nil, fmt.Errorf("resource id generator is required")
	}
	if err := bindTeammateRoute(&spec); err != nil {
		return nil, err
	}
	// TaskRun is the durable execution record. Prefer its workflow snapshot so
	// a resumed run cannot acquire a broader task posture after it was queued.
	if spec.Run.WorkflowMode != "" {
		spec.Task.WorkflowMode = spec.Run.WorkflowMode
		spec.Task.WorkflowVersion = spec.Run.WorkflowVersion
	}
	initialArtifacts, err := initialWorkflowArtifacts(spec)
	if err != nil {
		return nil, err
	}
	if e.llm == nil {
		// No LLM configured — fall back to deterministic pass-through.
		// This isn't an "agent loop" but it's better than a hard
		// failure at runtime. The operator sees the result and knows
		// to configure a model.
		return e.runWithoutLLM(ctx, spec, initialArtifacts)
	}

	runState := newAgentLoopRunState(spec, e.maxModelCalls)
	if err := runState.AddArtifacts(spec, initialArtifacts); err != nil {
		return nil, err
	}
	conversation := newAgentLoopConversation(spec)
	dispatcher, approvalGate := e.browserRuntimeSnapshot()
	tools := agentToolDefinitionsForExecution(spec.Task, spec.Run, agentToolDefinitionOptions{
		IncludeProjectAssistantDraft: projectAssistantDraftToolAvailable(spec.Task, dispatcher.projectAssistantDraftTool),
		IncludeWebSearch:             dispatcher.webSearch != nil,
		IncludeBrowserInspection:     dispatcher.browserInspector != nil,
		IncludeBrowserFlow:           dispatcher.browserFlowRunner != nil,
		IncludeAttachments:           spec.AttachmentReader != nil && attachmentContextBudget(spec) > 0,
	})
	appTools, appGrants := connectedAppTools(ctx, spec, dispatcher.connectedApps, approvalGate)
	spec.connectedAppGrants = appGrants
	tools = append(tools, appTools...)
	codeIntelligenceDocumented := false
	terminals := e.terminalSessionsForRun(spec.Run.ID)
	defer func() {
		// Budget and dispatch failures can complete without a failed model step.
		if res != nil && res.Status == "failed" {
			res.LastError = appFailureMessage(spec, res.Steps, res.LastError)
		}
		if res == nil || res.Status != "awaiting_approval" {
			e.closeTerminalSessionsForRun(context.Background(), spec.Run.ID)
		}
	}()

	if resumeAssistant, _, ok := resumableToolBatch(conversation.Messages()); ok {
		if validationErr := validateRunToolCallBatch(spec, resumeAssistant.ToolCalls); validationErr != nil {
			failed, failureErr := e.failedFromError(
				spec,
				runState.Steps(),
				runState.Artifacts(),
				runState.NextStepIndex(),
				time.Now().UTC(),
				fmt.Sprintf("resume checkpoint has an invalid tool-call bundle: %v", validationErr),
			)
			return runState.attachAccounting(failed), failureErr
		}
	}
	pendingToolCalls := conversation.PendingToolCallsForResume()
	var appActionRoute types.AppActionRoute
	if cp := spec.ResumeCheckpoint; cp != nil && cp.SameRun && cp.SourceRunID == spec.Run.ID {
		appActionRoute = cp.connectedAppActionRoute
	}
	pendingToolCallsApproved := spec.ResumeCheckpoint != nil && spec.ResumeCheckpoint.SameRun && spec.ResumeCheckpoint.PendingToolCallsApproved
	if pendingToolCallsApproved && spec.ResumeCheckpoint.connectedAppApprovalDigest != connectedAppGrantDigest(pendingToolCalls, appGrants) {
		failed := runState.Result("failed")
		failed.LastError = "App access changed while waiting for approval. Review the connection and send a new message."
		failed.OtelStatusCode = "error"
		failed.OtelStatusMessage = "connected_app_access_changed"
		return failed, nil
	}
	if len(pendingToolCalls) > 0 {
		beforeRecovery := len(pendingToolCalls)
		pendingToolCalls, err = e.recoverDurableToolDispatches(spec, &conversation, runState, pendingToolCalls)
		if err != nil {
			return nil, err
		}
		// A recovered dispatch record proves this is no longer the exact batch
		// covered by an earlier approval. Any calls that have never started must
		// pass the current policy and approval gate again.
		if len(pendingToolCalls) != beforeRecovery {
			pendingToolCallsApproved = false
		}
	}
	// Dispatching either coordination tool ends the run. If interrupted
	// before settlement, neither replay the request nor ask the model again.
	// A still-pending approval has no dispatch evidence and resumes normally.
	if spec.ResumeCheckpoint != nil && spec.ResumeCheckpoint.SameRun && len(pendingToolCalls) == 0 {
		if tail, _, ok := resumableToolBatch(conversation.Messages()); ok {
			switch tail.ToolCalls[0].Function.Name {
			case AgentToolDelegateToTeammate:
				return interruptedTeammateReport(runState, "Delegation was interrupted before handoff. Send a new message to try again.", "delegation_interrupted"), nil
			case AgentToolReportGoalProgress:
				return interruptedTeammateReport(runState, "Goal reporting was interrupted. Review the work before continuing.", "goal_report_interrupted"), nil
			}
		}
	}
	if conversation.HasDeferredContinuation() {
		// A new user prompt supersedes source-Run calls that never reached a
		// durable dispatch intent. Close every unresolved protocol call with an
		// explicit tool error before appending the user message; providers reject
		// assistant tool_calls followed directly by user content. Durable source
		// effects were already converted to outcome-unknown results above.
		for _, toolCall := range pendingToolCalls {
			conversation.AppendToolResult(toolCall.ID, toolDispatchSupersededByContinuationResult(toolCall), true)
		}
		pendingToolCalls = nil
		pendingToolCallsApproved = false
		conversation.AppendDeferredContinuation()
		conversationArtifact, artifactErr := conversation.UpsertArtifact(spec, runState.ModelCallCount(), time.Now().UTC())
		if artifactErr != nil {
			return nil, artifactErr
		}
		runState.TrackConversationArtifact(conversationArtifact)
	}
	var pendingToolCallsModelRef agentLoopModelCallRef
	if len(pendingToolCalls) > 0 {
		pendingToolCallsModelRef, err = pendingAgentLoopModelCallRef(spec, runState.ModelCallCount())
		if err != nil {
			failed, failureErr := e.failedFromError(
				spec,
				runState.Steps(),
				runState.Artifacts(),
				runState.NextStepIndex(),
				time.Now().UTC(),
				err.Error(),
			)
			return runState.attachAccounting(failed), failureErr
		}
	}

	// A resumed Run can already be at its task-cumulative ceiling before this
	// worker starts. Preserve the normalized conversation, but do not recover a
	// terminal answer, start MCP servers, request approval, dispatch tools, or
	// make another paid model call until the operator raises the ceiling.
	if msg, exceeded := runState.CostCeilingExceededMessage(); exceeded {
		conversationArtifact, artifactErr := conversation.UpsertArtifact(spec, runState.ModelCallCount(), time.Now().UTC())
		if artifactErr != nil {
			return nil, artifactErr
		}
		runState.TrackConversationArtifact(conversationArtifact)
		return agentLoopCostCeilingFailure(runState, msg), nil
	}

	// Same-Run recovery may find a completed assistant response that was
	// durably checkpointed before its terminal artifact was written.
	if applied, steeringErr := e.applySteering(spec, &conversation, runState); steeringErr != nil {
		return nil, steeringErr
	} else if applied {
		pendingToolCalls = nil
		pendingToolCallsApproved = false
	}
	if spec.ResumeCheckpoint != nil && spec.ResumeCheckpoint.SameRun &&
		spec.ResumeCheckpoint.ThisRunModelCallCount > 0 && spec.ResumeCheckpoint.LastCompletedStepID != "" {
		if finalAssistant, ok := conversation.TailCompletedAssistant(); ok {
			when := time.Now().UTC()
			if artifact, upsertErr := conversation.UpsertArtifact(spec, runState.ModelCallCount(), when); upsertErr != nil {
				return nil, upsertErr
			} else {
				runState.TrackConversationArtifact(artifact)
			}
			if strings.TrimSpace(finalAssistant.Content) == "" {
				failed, failureErr := e.failedFromError(
					spec,
					runState.Steps(),
					runState.Artifacts(),
					runState.NextStepIndex(),
					when,
					emptyAssistantFinalAnswerMessage(runState.ModelCallCount()),
				)
				return runState.attachAccounting(failed), failureErr
			}
			finalArtifact, artifactErr := buildTerminalArtifact(spec, spec.ResumeCheckpoint.LastCompletedStepID, when, finalAssistant.Content)
			if artifactErr != nil {
				return nil, artifactErr
			}
			if preserveErr := preserveExistingTerminalArtifactCreatedAt(spec, &finalArtifact); preserveErr != nil {
				return nil, preserveErr
			}
			if addErr := runState.AddArtifact(spec, finalArtifact); addErr != nil {
				return nil, addErr
			}
			res := runState.Result("completed")
			res.OtelStatusCode = "ok"
			return res, nil
		}
	}

	// Bring up external MCP servers only after resume normalization and budget
	// enforcement. Their tools are appended to the built-in catalog under names
	// of the form `mcp__<server>__<tool>`. The host owns the subprocesses and
	// dies when this run finishes — long-lived per-task pooling is a follow-up.
	// We fail fast rather than silently running without configured tools. An
	// explicit tools-disabled preset intentionally skips every MCP host.
	var mcpHost AgentMCPHost
	if taskworkflow.IsQAExecution(spec.Task, spec.Run) && len(spec.Task.MCPServers) > 0 {
		return e.failedFromError(spec, runState.Steps(), runState.Artifacts(), runState.NextStepIndex(), time.Now().UTC(),
			"report-only QA workflows cannot start external MCP servers")
	}
	if !taskworkflow.IsQAExecution(spec.Task, spec.Run) && !agentPresetDisablesTools(spec.Task) && len(spec.Task.MCPServers) > 0 {
		if e.mcpFactory == nil {
			return e.failedFromError(spec, runState.Steps(), runState.Artifacts(), runState.NextStepIndex(), time.Now().UTC(),
				"task configured mcp_servers but no MCP host factory is wired; this gateway build does not support external MCP servers")
		}
		host, err := e.mcpFactory(ctx, spec.Task.MCPServers)
		if err != nil {
			return e.failedFromError(spec, runState.Steps(), runState.Artifacts(), runState.NextStepIndex(), time.Now().UTC(),
				fmt.Sprintf("start mcp servers: %v", err))
		}
		if host != nil {
			mcpHost = host
			defer func() { _ = host.Close() }()
			tools = append(tools, host.Tools()...)
		}
	}

	for {
		if err := ctx.Err(); err != nil {
			res := runState.Result("cancelled")
			res.LastError = err.Error()
			res.OtelStatusCode = "error"
			res.OtelStatusMessage = "context cancelled mid-loop"
			return res, nil
		}

		var assistantMsg types.Message
		if applied, steeringErr := e.applySteering(spec, &conversation, runState); steeringErr != nil {
			return nil, steeringErr
		} else if applied {
			pendingToolCalls = nil
			pendingToolCallsApproved = false
		}
		modelCall := runState.ModelCallCount()
		modelCallRef := pendingToolCallsModelRef
		modelCallStartedAt := time.Now().UTC()

		if len(pendingToolCalls) > 0 {
			// Only a durable approval on this exact Run authorizes dispatch
			// without another gate. Cross-Run resume cannot inherit approval
			// authority from a rejected or cancelled source Run, and crash
			// recovery may have checkpointed an assistant response before its
			// approval record existed.
			if !pendingToolCallsApproved {
				pause, approvalRequired := approvalGate.EvaluateForModelCallRefAdvertised(spec, modelCallRef, runState.NextStepIndex(), modelCallStartedAt, pendingToolCalls, tools)
				if approvalRequired {
					conversationArtifact, artifactErr := conversation.UpsertArtifact(spec, modelCall, modelCallStartedAt)
					if artifactErr != nil {
						return nil, artifactErr
					}
					runState.TrackConversationArtifact(conversationArtifact)
					if stepErr := runState.AddStep(spec, pause.Step); stepErr != nil {
						return nil, stepErr
					}
					res := runState.Result("awaiting_approval")
					res.PendingApprovals = []types.TaskApproval{pause.Approval}
					res.OtelStatusCode = "ok"
					return res, nil
				}
			}
			// Skip the LLM call — the assistant message is
			// already at the tail of `messages`. Calls either carry exact
			// same-Run approval authority or passed the current gate above.
			var ok bool
			assistantMsg, ok = conversation.TailAssistantForResume()
			if !ok {
				failed, ferr := e.failedFromError(spec, runState.Steps(), runState.Artifacts(), runState.NextStepIndex(), modelCallStartedAt,
					"resume checkpoint had pending tool calls but no assistant tail")
				return runState.attachAccounting(failed), ferr
			}
			resumeStepMessage := assistantMsg
			resumeStepMessage.ToolCalls = append([]types.ToolCall(nil), pendingToolCalls...)
			resumeStep := buildApprovalResumeStepForModelCallRef(spec, runState.NextStepIndex(), modelCallRef, modelCallStartedAt, resumeStepMessage, pendingToolCallsApproved)
			if err := runState.AddStep(spec, resumeStep); err != nil {
				return nil, err
			}
		} else {
			if runState.ModelCallCount() >= e.maxModelCalls {
				res = runState.Result("failed")
				res.LastError = fmt.Sprintf("agent loop reached the maximum of %d model calls without producing a final answer", e.maxModelCalls)
				res.OtelStatusCode = "error"
				res.OtelStatusMessage = "max_model_calls_exceeded"
				return res, nil
			}
			modelCall = runState.ModelCallCount() + 1
			modelCallRef = currentAgentLoopModelCallRef(spec, modelCall)
			if !codeIntelligenceDocumented {
				applyCodeIntelligenceSelfDocumentation(
					tools,
					spec,
					approvalGate,
					dispatcher.codeIntelligence != nil,
				)
				codeIntelligenceDocumented = true
			}
			modelCallResult, failed, err := e.runModelCall(ctx, spec, &conversation, runState, tools, modelCall, modelCallStartedAt)
			if failed != nil || err != nil {
				return failed, err
			}
			assistantMsg = modelCallResult.Assistant
			appActionRoute = modelCallResult.ThinkingStep.AppActionRoute
			// The model response and its accounting are durable at this point.
			// Enforce the ceiling before interpreting that response as a final
			// answer, approval request, or executable tool bundle.
			if msg, exceeded := runState.CostCeilingExceededMessage(); exceeded {
				return agentLoopCostCeilingFailure(runState, msg), nil
			}
			if applied, steeringErr := e.applySteering(spec, &conversation, runState); steeringErr != nil {
				return nil, steeringErr
			} else if applied {
				continue
			}

			// If no tool calls, assistant gave a final answer.
			if len(assistantMsg.ToolCalls) == 0 {
				if strings.TrimSpace(assistantMsg.Content) == "" {
					failed, failureErr := e.failedFromError(
						spec,
						runState.Steps(),
						runState.Artifacts(),
						runState.NextStepIndex(),
						time.Now().UTC(),
						emptyAssistantFinalAnswerMessage(modelCall),
					)
					return runState.attachAccounting(failed), failureErr
				}
				emitAssistantFinalAnswer(spec, modelCall, assistantMsg)
				finalArtifact, artifactErr := buildTerminalArtifact(spec, modelCallResult.ThinkingStep.ID, modelCallStartedAt, assistantMsg.Content)
				if artifactErr != nil {
					return nil, artifactErr
				}
				if err := runState.AddArtifact(spec, finalArtifact); err != nil {
					return nil, err
				}
				res := runState.Result("completed")
				res.OtelStatusCode = "ok"
				return res, nil
			}

			// 4b. Approval gate. If any tool in this model call is gated,
			// pause the loop: persist conversation (already done),
			// emit an approval record covering all pending tool
			// calls, return awaiting_approval. The runner persists
			// the approval and stops the run; on operator approve,
			// the same run is re-queued and we re-enter the loop
			// with the same conversation tail — this branch is
			// short-circuited by the resume-detection above.
			pause, ok := approvalGate.EvaluateAdvertised(spec, modelCall, runState.NextStepIndex(), modelCallStartedAt, assistantMsg.ToolCalls, tools)
			if ok {
				if err := runState.AddStep(spec, pause.Step); err != nil {
					return nil, err
				}
				res := runState.Result("awaiting_approval")
				res.PendingApprovals = []types.TaskApproval{pause.Approval}
				res.OtelStatusCode = "ok"
				return res, nil
			}
		}

		// 5. Dispatch each tool call in order.
		callsToRun := assistantMsg.ToolCalls
		if len(pendingToolCalls) > 0 {
			// A partially checkpointed batch contains tool results for earlier
			// calls after the assistant message. Dispatch only the unresolved
			// suffix selected by call ID; replaying the full assistant batch could
			// repeat externally visible side effects.
			callsToRun = pendingToolCalls
		}
		if connectedAppRequested(callsToRun, appGrants) {
			// A stale approval must fail before recording a dispatch intent.
			// Keep the same check for each request, including after OAuth.
			spec.appModelCurrent = appModelCheck(e.llm, appActionRoute)
			if !spec.appModelCurrent() {
				failed := runState.Result("failed")
				failed.LastError = "The original model connection could not be verified. This app request was not sent. Ask for a new review."
				failed.OtelStatusCode, failed.OtelStatusMessage = "error", "connected_app_route_missing"
				return failed, nil
			}
		}
		for _, toolCall := range callsToRun {
			if applied, steeringErr := e.applySteering(spec, &conversation, runState); steeringErr != nil {
				return nil, steeringErr
			} else if applied {
				break
			}
			// Persist a stable, tool-call-bound intent before entering the
			// dispatcher. The dispatcher may perform non-idempotent work, so a
			// worker crash after this point must fail closed rather than replay.
			intent := buildAgentToolDispatchIntentForModelCallRef(spec, toolCall, runState.NextStepIndex(), modelCallRef, time.Now().UTC())
			if err := runState.AddStep(spec, intent); err != nil {
				return nil, err
			}
			var dispatch agentLoopToolDispatchResult
			var dispatchErr error
			if approvalGate.isBlockedByAgentPreset(toolCall, spec, &tools) {
				dispatch = dispatcher.blockedAgentPresetApprovalCall(ctx, spec, toolCall, intent.Index, time.Now().UTC())
			} else {
				dispatch, dispatchErr = dispatcher.Dispatch(ctx, spec, toolCall, intent.Index, mcpHost, terminals)
			}
			finalStep, artifacts := finalizeAgentToolDispatch(intent, toolCall, dispatch, dispatchErr, time.Now().UTC())
			if err := runState.FinalizeStep(spec, finalStep); err != nil {
				return nil, err
			}
			if err := runState.AddArtifacts(spec, artifacts); err != nil {
				return nil, err
			}
			// Mark the tool message as errored on any failure
			// path so Anthropic providers can emit is_error=true
			// on the wire (OpenAI-shaped providers ignore it; the
			// error context is also in the result content).
			//
			//   - dispatchErr != nil: internal failure surfaced by
			//     the dispatcher (rare; most errors are encoded in
			//     toolResultText).
			//   - dispatch.ToolError: a deliberate policy refusal
			//     recorded as result=denied rather than an execution
			//     failure.
			//   - toolStep == nil: dispatcher couldn't run the
			//     tool at all — bad args, unknown tool, missing
			//     sub-executor. The result text describes the
			//     failure.
			//   - toolStep.Status == "failed": tool ran but exited
			//     non-zero / errored at runtime (sandbox rejected,
			//     non-zero exit, file system error, HTTP non-2xx).
			isToolError := dispatch.ToolError ||
				dispatchErr != nil ||
				finalStep.Status == "failed"
			if dispatch.PrivateAttachmentInput {
				conversation.AppendPrivateAttachmentToolResult(toolCall.ID, dispatch.Text, isToolError)
			} else if app, write := connectedapps.AppForTool(toolCall.Function.Name); app != "" && !write && !isToolError {
				ctx = providerdispatch.WithPrivateAppInput(ctx)
				conversation.appendPrivateAppResult(toolCall.ID, dispatch.Text, appActionRoute)
			} else {
				conversation.AppendToolResult(toolCall.ID, dispatch.Text, isToolError)
			}
			// Checkpoint each result independently. A crash between calls in a
			// multi-tool batch then leaves an exact durable prefix and only the
			// unresolved calls are eligible for future dispatch.
			conversationArtifact, artifactErr := conversation.UpsertArtifact(spec, modelCall, time.Now().UTC())
			if artifactErr != nil {
				return nil, artifactErr
			}
			runState.TrackConversationArtifact(conversationArtifact)
			if !isToolError && (dispatch.delegation.TeammateID != "" || dispatch.goalProgress.Status != "") {
				// Only the live Chat coordinator can act on the typed outcome
				// after observing a durably completed run.
				answer := dispatch.goalProgress.Report
				if dispatch.delegation.TeammateID != "" {
					answer = "Delegation requested: " + dispatch.delegation.Brief
				}
				artifact := buildFinalAnswerArtifact(spec, finalStep.ID, time.Now().UTC(), answer)
				if err := runState.AddArtifact(spec, artifact); err != nil {
					return nil, err
				}
				res := runState.Result("completed")
				res.OtelStatusCode = "ok"
				res.delegationRequest = dispatch.delegation
				res.goalProgress = dispatch.goalProgress
				return res, nil
			}
		}
		// Resume mode is a one-shot — clear so subsequent iterations hit
		// the LLM normally.
		pendingToolCalls = nil

	}
}

func agentLoopCostCeilingFailure(runState *agentLoopRunState, message string) *ExecutionResult {
	res := runState.Result("failed")
	res.LastError = message
	res.OtelStatusCode = "error"
	res.OtelStatusMessage = "cost_ceiling_exceeded"
	return res
}

func emitAgentModelCallStarted(spec ExecutionSpec, modelCall int, req types.ChatRequest) {
	if spec.EmitRunEvent == nil {
		return
	}
	spec.EmitRunEvent(runtimeevents.EventModelCallStarted.String(), map[string]any{
		"model_call_index":      modelCall,
		"model":                 req.Model,
		"provider":              req.Scope.ProviderHint,
		"input_tokens_estimate": estimateAgentPromptTokens(req.Messages),
	})
}

func emitAssistantMessageEvents(spec ExecutionSpec, modelCall int, msg types.Message) {
	if spec.EmitRunEvent == nil {
		return
	}
	if strings.TrimSpace(msg.Content) != "" {
		spec.EmitRunEvent(runtimeevents.EventAssistantTextComplete.String(), map[string]any{
			"model_call_index": modelCall,
			"block_index":      0,
			"text":             msg.Content,
		})
	}
	for _, call := range msg.ToolCalls {
		var input any
		// Keep handoff text in the scoped conversation, not the event stream.
		switch call.Function.Name {
		case AgentToolDelegateToTeammate:
			args, _ := delegationArgs(call.Function.Arguments)
			input = map[string]any{"brief_bytes": len(args.Brief)}
		case AgentToolReportGoalProgress:
			progress, _ := goalProgressArgs(call.Function.Arguments)
			input = map[string]any{"status": progress.Status, "report_bytes": len(progress.Report)}
		default:
			if app, _ := connectedapps.AppForTool(call.Function.Name); app != "" {
				input = map[string]any{"app": app}
			} else {
				input = decodeToolArgumentsForEvent(call.Function.Arguments)
			}
		}
		spec.EmitRunEvent(runtimeevents.EventAssistantToolCallProposed.String(), map[string]any{
			"model_call_index": modelCall,
			"tool_call_id":     call.ID,
			"tool_name":        call.Function.Name,
			"input":            input,
		})
	}
}

func emitAssistantFinalAnswer(spec ExecutionSpec, modelCall int, msg types.Message) {
	if spec.EmitRunEvent == nil {
		return
	}
	spec.EmitRunEvent(runtimeevents.EventAssistantFinalAnswer.String(), map[string]any{
		"model_call_index": modelCall,
		"summary":          msg.Content,
	})
}

func decodeToolArgumentsForEvent(raw string) any {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return map[string]any{}
	}
	var decoded any
	if err := json.Unmarshal([]byte(trimmed), &decoded); err != nil {
		return map[string]any{
			"raw": trimmed,
		}
	}
	if decoded == nil {
		return map[string]any{}
	}
	return decoded
}

func estimateAgentPromptTokens(messages []types.Message) int {
	chars := 0
	for _, msg := range messages {
		chars += len(msg.Role) + len(msg.Content) + len(msg.ToolCallID)
		for _, block := range msg.ContentBlocks {
			chars += len(block.Type) + len(block.Text)
		}
		for _, call := range msg.ToolCalls {
			chars += len(call.ID) + len(call.Function.Name) + len(call.Function.Arguments)
		}
	}
	if chars == 0 {
		return 0
	}
	return chars/4 + 1
}

// ─── Tool definitions ────────────────────────────────────────────────

// agentToolDefinitions returns the OpenAI tool-call format the loop
// passes to the LLM on each model call. Names match the dispatch switch in
// dispatchToolCall(). Schemas are JSON Schema 2020-12, kept minimal
// because verbose schemas waste tokens.
func agentToolDefinitions(includeProjectAssistantDraftOpt ...bool) []types.Tool {
	includeProjectAssistantDraft := len(includeProjectAssistantDraftOpt) > 0 && includeProjectAssistantDraftOpt[0]
	return agentToolDefinitionsWithOptions(agentToolDefinitionOptions{IncludeProjectAssistantDraft: includeProjectAssistantDraft})
}

type agentToolDefinitionOptions struct {
	IncludeProjectAssistantDraft bool
	IncludeWebSearch             bool
	IncludeBrowserInspection     bool
	IncludeBrowserFlow           bool
	IncludeBrowserTextEntry      bool
	IncludeAttachments           bool
}

func agentToolDefinitionsWithOptions(opts agentToolDefinitionOptions) []types.Tool {
	tools := []types.Tool{
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "shell_exec",
				Description: "Execute a shell command in the task workspace. Use for any inspection or computation that doesn't write a file.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"command": {"type": "string", "description": "The shell command to run, e.g. 'ls -la' or 'cat README.md'."},
						"working_directory": {"type": "string", "description": "Optional subdirectory under the workspace. Empty = workspace root."}
					},
					"required": ["command"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        AgentToolTerminalOpen,
				Description: "Open a long-lived terminal process in the task workspace. Use this for interactive or incremental commands; prefer shell_exec for simple one-shot commands.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"command": {"type": "string", "description": "Program to start, e.g. 'sh', 'python', or 'npm'. Empty starts the default platform shell."},
						"args": {"type": "array", "items": {"type": "string"}, "description": "Optional argv items passed to command."},
						"working_directory": {"type": "string", "description": "Optional subdirectory under the workspace. Empty = workspace root."}
					}
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        AgentToolTerminalWrite,
				Description: "Write stdin text to an open terminal. Include trailing newlines when sending commands to a shell or REPL.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"terminal_id": {"type": "string", "description": "Terminal id returned by terminal_open."},
						"input": {"type": "string", "description": "Text to write to stdin."}
					},
					"required": ["terminal_id", "input"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        AgentToolTerminalRead,
				Description: "Read the latest retained output from an open terminal without waiting for it to exit.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"terminal_id": {"type": "string", "description": "Terminal id returned by terminal_open."},
						"max_bytes": {"type": "integer", "minimum": 1, "maximum": 65536, "default": 8192, "description": "Return at most this many bytes from the retained output tail."}
					},
					"required": ["terminal_id"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        AgentToolTerminalWait,
				Description: "Wait for an open terminal to exit, bounded by timeout_ms. If the timeout elapses, the terminal stays running and can be read or killed later.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"terminal_id": {"type": "string", "description": "Terminal id returned by terminal_open."},
						"timeout_ms": {"type": "integer", "minimum": 1, "maximum": 60000, "default": 10000}
					},
					"required": ["terminal_id"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        AgentToolTerminalKill,
				Description: "Terminate an open terminal process and return its latest retained output.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"terminal_id": {"type": "string", "description": "Terminal id returned by terminal_open."}
					},
					"required": ["terminal_id"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "git_exec",
				Description: "Run a git command in the task workspace. Use for inspecting history, status, diffs.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"command": {"type": "string", "description": "The git subcommand and args, e.g. 'status' or 'log --oneline -5'."},
						"working_directory": {"type": "string", "description": "Optional subdirectory under the workspace."}
					},
					"required": ["command"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "file_write",
				Description: "Write or append to a file in the task workspace. Use to produce deliverables or update existing files.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"path": {"type": "string", "description": "Relative path under the workspace, e.g. 'output.txt' or 'src/main.py'."},
						"content": {"type": "string", "description": "The full content to write (for write) or to append (for append)."},
						"operation": {"type": "string", "enum": ["write", "append"], "default": "write", "description": "write replaces the file; append adds to the end."}
					},
					"required": ["path", "content"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "file_edit",
				Description: "Replace exact text in an existing workspace file. Prefer this over file_write for targeted code edits because it fails when the match is missing or ambiguous.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"path": {"type": "string", "description": "Relative path under the workspace, e.g. 'src/main.go'."},
						"old_text": {"type": "string", "description": "Exact text to replace. Must appear exactly once unless replace_all=true."},
						"new_text": {"type": "string", "description": "Replacement text."},
						"replace_all": {"type": "boolean", "default": false, "description": "Replace every occurrence instead of requiring exactly one match."},
						"propose": {"type": "boolean", "default": false, "description": "Create a proposed patch artifact without applying it. The operator can apply it later via the patch API."}
					},
					"required": ["path", "old_text", "new_text"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "read_file",
				Description: "Read the contents of a file in the task workspace. Use this instead of `shell_exec(cat ...)` — it's faster and doesn't need a shell. Ungated by default, but operators can gate it with read_file or all_tools approval policy.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"path": {"type": "string", "description": "Relative path under the workspace."},
						"max_bytes": {"type": "integer", "minimum": 1, "maximum": 1048576, "default": 65536, "description": "Cap the read to this many bytes. Larger files are truncated; the truncation is reported in the result."},
						"start_line": {"type": "integer", "minimum": 1, "description": "Optional 1-based first line to return."},
						"end_line": {"type": "integer", "minimum": 1, "description": "Optional 1-based final line to return, inclusive."}
					},
					"required": ["path"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "grep",
				Description: "Search text files in the workspace with a regular expression. Use this instead of `shell_exec(rg ...)` for structured, bounded code search.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"pattern": {"type": "string", "maxLength": 4096, "description": "Go regular expression to search for, capped at 4096 UTF-8 bytes."},
						"path": {"type": "string", "default": ".", "description": "Relative file or directory path to search under."},
						"include": {"type": "string", "maxLength": 4096, "description": "Optional glob filter such as '*.go' or 'internal/**/*.go'; a whole ** segment matches zero or more directories. Capped at 4096 UTF-8 bytes."},
						"case_sensitive": {"type": "boolean", "default": true},
						"max_matches": {"type": "integer", "minimum": 1, "maximum": 500, "default": 100}
					},
					"required": ["pattern"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "glob",
				Description: "Find workspace files by glob pattern. Use this instead of `shell_exec(find ...)` for structured file discovery.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"pattern": {"type": "string", "maxLength": 4096, "description": "Glob pattern matched against workspace-relative paths, e.g. '**/*.go' or 'docs/*.md'; a whole ** segment matches zero or more directories. Capped at 4096 UTF-8 bytes."},
						"path": {"type": "string", "default": ".", "description": "Relative directory to search under."},
						"max_matches": {"type": "integer", "minimum": 1, "maximum": 1000, "default": 200}
					},
					"required": ["pattern"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "artifact_read",
				Description: "Read a persisted artifact from the current task by artifact_id. Use this to inspect prior outputs, summaries, stdout, or proposed patches without re-running tools.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"artifact_id": {"type": "string", "description": "Artifact ID from the current task."},
						"max_bytes": {"type": "integer", "minimum": 1, "maximum": 1048576, "default": 65536, "description": "Cap inline content to this many bytes. Larger artifacts are truncated."}
					},
					"required": ["artifact_id"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "list_dir",
				Description: "List files and directories under a workspace path. Use this instead of `shell_exec(ls ...)` for a structured listing that includes file sizes and types.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"path": {"type": "string", "default": ".", "description": "Relative path under the workspace. '.' or empty = workspace root."}
					}
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "git_status",
				Description: "Return structured git status for the workspace. Use this instead of `git_exec(status)` when you only need branch and file state.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {}
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "git_diff",
				Description: "Return a bounded git diff for the workspace. Use this instead of `git_exec(diff)` for read-only diff inspection.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"path": {"type": "string", "description": "Optional relative file or directory path to diff."},
						"staged": {"type": "boolean", "default": false, "description": "When true, return the staged diff using --cached."},
						"max_bytes": {"type": "integer", "minimum": 1, "maximum": 1048576, "default": 65536, "description": "Cap diff output to this many bytes. Larger diffs are truncated."}
					}
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        "apply_patch",
				Description: "Apply a structured patch to workspace files. Use for multi-file edits when exact file_edit calls would be tedious. Supports add, update, and delete patch sections.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"patch_text": {"type": "string", "description": "Patch text with *** Begin Patch / *** End Patch markers and Add File, Update File, or Delete File sections."},
						"propose": {"type": "boolean", "default": false, "description": "Create proposed patch artifacts without writing files."}
					},
					"required": ["patch_text"]
				}`),
			},
		},
		{
			Type: "function",
			Function: types.ToolFunction{
				Name:        AgentToolHTTPRequest,
				Description: "Make an outbound HTTP(S) request. Use for fetching URLs, calling external APIs, or posting to webhooks. Response body is capped to keep prompts cheap; private IPs and unsafe schemes are blocked unless the operator opts in.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"url": {"type": "string", "description": "Absolute http:// or https:// URL."},
						"method": {"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"], "default": "GET"},
						"headers": {"type": "object", "additionalProperties": {"type": "string"}, "description": "Optional request headers as a flat object."},
						"body": {"type": "string", "description": "Optional request body. For JSON APIs, set Content-Type explicitly via headers."}
					},
					"required": ["url"]
				}`),
			},
		},
		codeIntelligenceToolDefinition(),
	}
	if opts.IncludeWebSearch {
		tools = append(tools, types.Tool{
			Type: "function",
			Function: types.ToolFunction{
				Name:        AgentToolWebSearch,
				Description: "Search the web using the operator-configured search provider. Use this when you need to discover current pages before fetching specific URLs with http_request.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"query": {"type": "string", "description": "Search query."},
						"count": {"type": "integer", "minimum": 1, "maximum": 20, "default": 5, "description": "Desired result count. Hecate may cap this by operator policy."},
						"offset": {"type": "integer", "minimum": 0, "default": 0, "description": "Result offset for pagination."},
						"freshness": {"type": "string", "enum": ["pd", "pw", "pm", "py"], "description": "Optional freshness window: past day/week/month/year."},
						"country": {"type": "string", "description": "Optional country code such as US or ES."},
						"search_lang": {"type": "string", "description": "Optional search language such as en or es."},
						"safe_search": {"type": "string", "enum": ["off", "moderate", "strict"], "description": "Optional safe-search setting."}
					},
					"required": ["query"]
				}`),
			},
		})
	}
	if opts.IncludeBrowserInspection {
		tools = append(tools, types.Tool{
			Type: "function",
			Function: types.ToolFunction{
				Name:        AgentToolBrowserInspect,
				Description: "Inspect one permitted web page in a fresh temporary browser profile and return bounded, text-only static evidence. Page scripts and service workers are disabled, so scripts, workers, WebSockets, and other dynamic browser activity do not run. This is read-only: it cannot click, type, upload, download, access saved browser state, or use clipboard/device permissions. A fresh profile does not override OS or enterprise browser identity policy. Every inspection requires operator approval.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"url": {"type": "string", "description": "Absolute http:// or https:// page URL on an origin enabled by the resolved Agent Preset."}
					},
					"required": ["url"]
				}`),
			},
		})
	}
	if opts.IncludeBrowserFlow {
		tools = append(tools, types.Tool{
			Type: "function",
			Function: types.ToolFunction{
				Name:        AgentToolBrowserFlow,
				Description: "Run one approved, bounded browser interaction in a fresh temporary profile. Declare the complete flow up front with one to six exact accessible click or wait actions. Scripts and same-origin GET/HEAD requests may run, so clicks can change the permitted application. The flow cannot type, upload, download, use saved browser state, access clipboard/device permissions, or leave the exact start origin. Every flow requires operator approval.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"url": {"type": "string", "description": "Absolute http:// or https:// start URL without credentials, query, or fragment."},
						"actions": {
							"type": "array",
							"minItems": 1,
							"maxItems": 6,
							"items": {
								"type": "object",
								"properties": {
									"kind": {"type": "string", "enum": ["click", "wait_for"]},
									"role": {"type": "string", "description": "Exact computed accessibility role."},
									"name": {"type": "string", "description": "Exact computed accessible name."}
								},
								"required": ["kind", "role", "name"],
								"additionalProperties": false
							}
						}
					},
					"required": ["url", "actions"],
					"additionalProperties": false
				}`),
			},
		})
		if opts.IncludeBrowserTextEntry {
			tool := &tools[len(tools)-1]
			tool.Function.Description = "Run one approved browser flow with up to six exact accessible click, wait_for, or fill_text actions. fill_text requires text and only sets ordinary non-secret text/search inputs or textareas; it never enters passwords, uploads files, presses Enter, or issues a submit command. Every flow requires operator approval of all targets and exact text. Text is disclosed to page scripts and retained in tool-call history, so never supply credentials or private secrets. Fresh profile, exact start origin, GET/HEAD-only transport, no saved state or clipboard/device access remain enforced; scripts and input/change handlers may cause effects."
			tool.Function.Parameters = json.RawMessage(strings.ReplaceAll(strings.ReplaceAll(string(tool.Function.Parameters), `"enum": ["click", "wait_for"]`, `"enum": ["click", "wait_for", "fill_text"]`), `"name": {"type": "string", "description": "Exact computed accessible name."}`, `"name": {"type": "string", "description": "Exact computed accessible name."}, "text": {"type": "string", "maxLength": 1024, "description": "Required only for fill_text; non-secret UTF-8 text, at most 1024 encoded bytes. Empty clears the field."}`))
		}
	}
	if opts.IncludeProjectAssistantDraft {
		tools = append(tools, types.Tool{
			Type: "function",
			Function: types.ToolFunction{
				Name:        AgentToolDraftProjectProposal,
				Description: "Draft a reviewable Project Assistant proposal for the linked project. This creates a proposal artifact only; it does not apply changes, start tasks, create chats, run agents, or promote memory. Use when the operator asks to plan, queue, assign, hand off, or capture project work for review.",
				Parameters: json.RawMessage(`{
					"type": "object",
					"properties": {
						"request": {"type": "string", "description": "The operator's project-planning request to turn into a reviewable proposal."},
						"work_item_id": {"type": "string", "description": "Optional selected project work item id when the request is about an existing item."},
						"role_id": {"type": "string", "description": "Optional project role id to use for assignment proposals."},
						"driver_kind": {"type": "string", "description": "Optional assignment driver hint, such as hecate_task or external_agent."}
					},
					"required": ["request"]
				}`),
			},
		})
	}
	if opts.IncludeAttachments {
		tools = append(tools, attachmentToolDefinitions()...)
	}
	return tools
}

func agentToolDefinitionsForTask(task types.Task, opts agentToolDefinitionOptions) []types.Tool {
	return agentToolDefinitionsForWorkflow(task, task.WorkflowMode, opts)
}

// agentToolDefinitionsForExecution uses the immutable run contract so a later
// Task edit cannot advertise capabilities broader than a retained run allows.
func agentToolDefinitionsForExecution(task types.Task, run types.TaskRun, opts agentToolDefinitionOptions) []types.Tool {
	tools := agentToolDefinitionsForWorkflow(task, taskworkflow.ModeForExecution(task, run), opts)
	if delegationAvailable(task, run) {
		tools = append(tools, delegationTool(run.DelegationTargets))
	}
	if goalProgressAvailable(task, run) {
		tools = append(tools, goalProgressTool())
	}
	return tools
}

func agentToolDefinitionsForWorkflow(task types.Task, workflowMode types.WorkflowMode, opts agentToolDefinitionOptions) []types.Tool {
	if agentPresetDisablesTools(task) {
		return nil
	}
	opts.IncludeBrowserTextEntry = task.AgentPresetBrowserTextEntryAllowed != nil && *task.AgentPresetBrowserTextEntryAllowed
	tools := agentToolDefinitionsWithOptions(opts)
	filtered := make([]types.Tool, 0, len(tools))
	for _, tool := range tools {
		if taskworkflow.BlocksTool(workflowMode, tool.Function.Name) || agentPresetBlocksNativeNetwork(task, tool.Function.Name) || agentPresetBlocksBrowser(task, tool.Function.Name) || agentReadOnlyBlocksTool(task, tool.Function.Name) {
			continue
		}
		if taskworkflow.IsUnavailableEvidenceTool(workflowMode, tool.Function.Name) {
			tool.Function.Description = "Unavailable in Hecate's report-only QA v0 workflow. " + taskworkflow.QAGitEvidenceUnavailableReason
		}
		filtered = append(filtered, tool)
	}
	return filtered
}

func agentPresetDisablesTools(task types.Task) bool {
	return task.AgentPresetToolsEnabled != nil && !*task.AgentPresetToolsEnabled
}

type shellExecArgs struct {
	Command          string `json:"command"`
	WorkingDirectory string `json:"working_directory,omitempty"`
}

const (
	AgentToolHTTPRequest      = "http_request"
	AgentToolWebSearch        = "web_search"
	AgentToolBrowserInspect   = "browser_inspect"
	AgentToolBrowserFlow      = "browser_flow"
	AgentToolTerminalOpen     = "terminal_open"
	AgentToolTerminalWrite    = "terminal_write"
	AgentToolTerminalRead     = "terminal_read"
	AgentToolTerminalWait     = "terminal_wait"
	AgentToolTerminalKill     = "terminal_kill"
	AgentToolCodeIntelligence = "code_intelligence"
)

func agentToolRequiresNetwork(name string) bool {
	app, _ := connectedapps.AppForTool(name)
	return name == AgentToolHTTPRequest || name == AgentToolWebSearch || app != ""
}

func agentPresetBlocksNativeNetwork(task types.Task, name string) bool {
	return strings.TrimSpace(task.AgentPresetID) != "" && !task.SandboxNetwork && agentToolRequiresNetwork(name)
}

// agentPresetBlocksBrowser is deliberately independent from SandboxNetwork.
// Browser evidence is opt-in through a snapshotted Hecate Agent Preset and a
// non-empty exact origin allowlist. Legacy tasks have a nil snapshot and
// therefore fail closed.
func agentPresetBlocksBrowser(task types.Task, name string) bool {
	if name != AgentToolBrowserInspect && name != AgentToolBrowserFlow {
		return false
	}
	// Only native launch paths that freeze a complete preset snapshot may
	// grant browser capabilities. Arbitrary task origins remain fail-closed.
	if !hasAuthoritativeBrowserAgentPresetSnapshot(task) {
		return true
	}
	switch name {
	case AgentToolBrowserInspect:
		if task.AgentPresetBrowserAllowed == nil || !*task.AgentPresetBrowserAllowed {
			return true
		}
	case AgentToolBrowserFlow:
		if task.AgentPresetBrowserInteractionsAllowed == nil || !*task.AgentPresetBrowserInteractionsAllowed {
			return true
		}
	}
	origins, err := browserrunner.NormalizeAllowedOrigins(task.AgentPresetBrowserAllowedOrigins)
	return err != nil || len(origins) == 0
}

// hasAuthoritativeBrowserAgentPresetSnapshot recognizes native Tasks,
// project-work assignments, parallel work, and Chat backing Tasks with a durable origin.
// Legacy snapshots without an explicit tools posture remain fail-closed.
func hasAuthoritativeBrowserAgentPresetSnapshot(task types.Task) bool {
	if strings.TrimSpace(task.AgentPresetID) == "" || task.AgentPresetToolsEnabled == nil || !*task.AgentPresetToolsEnabled {
		return false
	}
	return task.OriginKind == "" || task.OriginKind == "project_work_item" ||
		((task.OriginKind == "chat" || task.OriginKind == types.ParallelTaskOrigin) && strings.TrimSpace(task.OriginID) != "")
}

func agentReadOnlyBlocksTool(task types.Task, name string) bool {
	if !task.SandboxReadOnly {
		return false
	}
	if _, write := connectedapps.AppForTool(name); write {
		return true
	}
	switch name {
	case "shell_exec", "git_exec", "file_write",
		AgentToolTerminalOpen, AgentToolTerminalWrite, AgentToolTerminalRead,
		AgentToolTerminalWait, AgentToolTerminalKill:
		return true
	default:
		return false
	}
}

func agentReadOnlyBlocksCall(task types.Task, call types.ToolCall) bool {
	if agentReadOnlyBlocksTool(task, call.Function.Name) {
		return true
	}
	if !task.SandboxReadOnly || (call.Function.Name != "file_edit" && call.Function.Name != "apply_patch") {
		return false
	}
	var args struct {
		Propose bool `json:"propose"`
	}
	if err := json.Unmarshal([]byte(call.Function.Arguments), &args); err != nil {
		return false
	}
	return !args.Propose
}

func agentLoopTerminalToolNames() []string {
	return []string{
		AgentToolTerminalOpen,
		AgentToolTerminalWrite,
		AgentToolTerminalRead,
		AgentToolTerminalWait,
		AgentToolTerminalKill,
	}
}

type terminalOpenArgs struct {
	Command          string   `json:"command,omitempty"`
	Args             []string `json:"args,omitempty"`
	WorkingDirectory string   `json:"working_directory,omitempty"`
}

type terminalWriteArgs struct {
	TerminalID string `json:"terminal_id"`
	Input      string `json:"input"`
}

type terminalReadArgs struct {
	TerminalID string `json:"terminal_id"`
	MaxBytes   int    `json:"max_bytes,omitempty"`
}

type terminalWaitArgs struct {
	TerminalID string `json:"terminal_id"`
	TimeoutMS  int    `json:"timeout_ms,omitempty"`
}

type terminalKillArgs struct {
	TerminalID string `json:"terminal_id"`
}

type gitExecArgs struct {
	Command          string `json:"command"`
	WorkingDirectory string `json:"working_directory,omitempty"`
}

type fileWriteArgs struct {
	Path      string `json:"path"`
	Content   string `json:"content"`
	Operation string `json:"operation,omitempty"`
}

type fileEditArgs struct {
	Path       string `json:"path"`
	OldText    string `json:"old_text"`
	NewText    string `json:"new_text"`
	ReplaceAll bool   `json:"replace_all,omitempty"`
	Propose    bool   `json:"propose,omitempty"`
}

type readFileArgs struct {
	Path      string `json:"path"`
	MaxBytes  int    `json:"max_bytes,omitempty"`
	StartLine int    `json:"start_line,omitempty"`
	EndLine   int    `json:"end_line,omitempty"`
}

type grepArgs struct {
	Pattern       string `json:"pattern"`
	Path          string `json:"path,omitempty"`
	Include       string `json:"include,omitempty"`
	CaseSensitive *bool  `json:"case_sensitive,omitempty"`
	MaxMatches    int    `json:"max_matches,omitempty"`
}

type globArgs struct {
	Pattern    string `json:"pattern"`
	Path       string `json:"path,omitempty"`
	MaxMatches int    `json:"max_matches,omitempty"`
}

type artifactReadArgs struct {
	ArtifactID string `json:"artifact_id"`
	MaxBytes   int    `json:"max_bytes,omitempty"`
}

type listDirArgs struct {
	Path string `json:"path,omitempty"`
}

type gitStatusArgs struct{}

type gitDiffArgs struct {
	Path     string `json:"path,omitempty"`
	Staged   bool   `json:"staged,omitempty"`
	MaxBytes int    `json:"max_bytes,omitempty"`
}

type applyPatchArgs struct {
	PatchText string `json:"patch_text"`
	Propose   bool   `json:"propose,omitempty"`
}

// ─── Helpers ────────────────────────────────────────────────────────

func buildThinkingStep(spec ExecutionSpec, index, modelCall int, startedAt time.Time, msg types.Message, resp *types.ChatResponse, runCumulativeMicrosUSD int64) types.TaskStep {
	toolNames := make([]string, 0, len(msg.ToolCalls))
	for _, tc := range msg.ToolCalls {
		toolNames = append(toolNames, tc.Function.Name)
	}
	model := ""
	modelCallCost := int64(0)
	if resp != nil {
		model = resp.Model
		modelCallCost = resp.Cost.TotalMicrosUSD
	}
	return types.TaskStep{
		ID:       spec.NewID("step"),
		TaskID:   spec.Task.ID,
		RunID:    spec.Run.ID,
		Index:    index,
		Kind:     "model",
		Title:    fmt.Sprintf("Model call %d", modelCall),
		Status:   "completed",
		Phase:    "thinking",
		Result:   telemetry.ResultSuccess,
		ToolName: "builtin.agent_loop_llm",
		Input: map[string]any{
			"model_call_index": modelCall,
			"model":            model,
		},
		// cost_micros_usd is this model call's LLM spend; the UI renders
		// it next to the model-call label in the conversation viewer so
		// operators see cost in context. run_cumulative_cost_micros_usd
		// is the running total for this run only — task-level
		// cumulative (including prior runs in the resume chain) lives
		// on the run cost badge in the header. Both numbers serialize
		// as JSON ints; clients should treat absent/zero as "no LLM
		// cost was attributed.
		OutputSummary: map[string]any{
			"content_chars":                  len(msg.Content),
			"tool_calls":                     toolNames,
			"finish_reason":                  finishReason(resp),
			"cost_micros_usd":                modelCallCost,
			"run_cumulative_cost_micros_usd": runCumulativeMicrosUSD,
		},
		StartedAt:  startedAt,
		FinishedAt: time.Now().UTC(),
		RequestID:  spec.RequestID,
		TraceID:    spec.TraceID,
	}
}

func buildFinalAnswerArtifact(spec ExecutionSpec, stepID string, startedAt time.Time, content string) types.TaskArtifact {
	return types.TaskArtifact{
		ID:          agentLoopFinalAnswerArtifactID(spec.Run.ID),
		TaskID:      spec.Task.ID,
		RunID:       spec.Run.ID,
		StepID:      stepID,
		Kind:        "summary",
		Name:        "agent-final-answer.txt",
		Description: "Agent loop final answer",
		MimeType:    "text/plain",
		StorageKind: "inline",
		ContentText: content,
		SizeBytes:   int64(len(content)),
		Status:      "ready",
		CreatedAt:   startedAt,
		RequestID:   spec.RequestID,
		TraceID:     spec.TraceID,
	}
}

func initialWorkflowArtifacts(spec ExecutionSpec) ([]types.TaskArtifact, error) {
	if !taskworkflow.IsQAExecution(spec.Task, spec.Run) {
		return nil, nil
	}
	// A Run can be resumed after an approval pause or worker recovery. Its
	// manifest documents the durable run contract, so retain the Run start
	// rather than replacing it with each executor attempt's start time.
	createdAt := spec.Run.StartedAt
	if createdAt.IsZero() {
		createdAt = spec.StartedAt
	}
	if createdAt.IsZero() {
		createdAt = time.Now().UTC()
	}
	manifest, err := taskworkflow.ManifestArtifact(spec.Task, spec.Run, createdAt)
	if err != nil {
		return nil, err
	}
	return []types.TaskArtifact{manifest}, nil
}

// preserveExistingTerminalArtifactCreatedAt keeps the evidence timestamp
// stable when recovery replays a terminal assistant response that was already
// durably written before the Run transition completed. Its identity is scoped
// to the Run, so an existing artifact is the same report/summary rather than
// another attempt's output.
func preserveExistingTerminalArtifactCreatedAt(spec ExecutionSpec, artifact *types.TaskArtifact) error {
	if artifact == nil || spec.GetArtifact == nil {
		return nil
	}
	existing, found, err := spec.GetArtifact(spec.Task.ID, artifact.ID)
	if err != nil {
		return fmt.Errorf("get existing terminal artifact %q: %w", artifact.ID, err)
	}
	if found && !existing.CreatedAt.IsZero() {
		artifact.CreatedAt = existing.CreatedAt
	}
	return nil
}

func buildTerminalArtifact(spec ExecutionSpec, stepID string, startedAt time.Time, content string) (types.TaskArtifact, error) {
	if strings.TrimSpace(content) == "" {
		return types.TaskArtifact{}, fmt.Errorf("terminal artifact content is required")
	}
	if taskworkflow.IsQAExecution(spec.Task, spec.Run) {
		return taskworkflow.ReportArtifact(spec.Task, spec.Run, stepID, startedAt, content)
	}
	return buildFinalAnswerArtifact(spec, stepID, startedAt, content), nil
}

func emptyAssistantFinalAnswerMessage(modelCall int) string {
	return fmt.Sprintf("model call %d returned no assistant content or tool calls; no final answer was produced", modelCall)
}

func agentLoopFinalAnswerArtifactID(runID string) string {
	return "final-answer-" + runID
}

func toolInputForLog(name string, task types.Task) map[string]any {
	switch name {
	case "shell_exec":
		return map[string]any{"command": task.ShellCommand, "working_directory": task.WorkingDirectory}
	case "git_exec":
		return map[string]any{"command": task.GitCommand, "working_directory": task.WorkingDirectory}
	case "file_write", "file_edit":
		return map[string]any{"path": task.FilePath, "operation": task.FileOperation, "content_chars": len(task.FileContent)}
	}
	return nil
}

// summarizeSubResult builds the text the LLM sees as the tool result.
// We include status + last_error + a content digest (stdout for
// shell/git, the written path for file_write) — enough for the model
// to decide what to do next without bloating the next prompt.
//
// The token-efficiency trade-off: dumping full stdout would let the
// model "see" the file it just inspected, but pushes context cost up
// fast on a real task. Operators can ship a custom executor that
// summarizes more aggressively if they have specific token budgets.
func summarizeSubResult(r *ExecutionResult) string {
	var b strings.Builder
	fmt.Fprintf(&b, "status=%s", r.Status)
	if r.LastError != "" {
		fmt.Fprintf(&b, "\nerror=%s", r.LastError)
	}
	for _, art := range r.Artifacts {
		switch art.Kind {
		case "stdout", "stderr":
			content := art.ContentText
			if len(content) > 4000 {
				content = content[:4000] + "…(truncated)"
			}
			fmt.Fprintf(&b, "\n--- %s ---\n%s", art.Kind, content)
		case "file":
			fmt.Fprintf(&b, "\nwrote file: %s (%d bytes)", art.Name, art.SizeBytes)
		}
	}
	return b.String()
}

// ─── Inline read tools ──────────────────────────────────────────────
//
// Read-only inspection tools are deliberately implemented inline here
// rather than going through the FileExecutor. They don't need a
// sandbox, and the LLM hits them frequently — keeping them off the
// executor path saves goroutine + sandbox overhead while still
// allowing operators to gate them through approval policy.
//
// Path safety: every relative path is resolved against the workspace
// root and rejected if the result would land outside. This is the
// same protection a sandbox would provide; we do it explicitly here
// because we're bypassing the sandbox.

const (
	readFileDefaultMaxBytes  = 64 * 1024
	readFileHardCapBytes     = 1024 * 1024
	grepDefaultMaxMatches    = 100
	grepHardCapMatches       = 500
	grepFileHardCapBytes     = 1024 * 1024
	grepScanHardCapBytes     = 64 * 1024 * 1024
	grepLineHardCapBytes     = 4 * 1024
	globDefaultMaxMatches    = 200
	globHardCapMatches       = 1000
	searchPatternHardCap     = 4 * 1024
	searchEntryHardCap       = 100_000
	searchPatternWorkHardCap = 64 * 1024 * 1024
	searchOutputHardCap      = 64 * 1024
	artifactDefaultMaxBytes  = 64 * 1024
	artifactHardCapBytes     = 1024 * 1024
	gitDiffDefaultMaxBytes   = 64 * 1024
	gitDiffHardCapBytes      = 1024 * 1024
	fileEditHardCapBytes     = 2 * 1024 * 1024
	listDirEntryCap          = 500
)

func workspaceFileSystem(spec ExecutionSpec) (*workspacefs.FS, string) {
	root := strings.TrimSpace(spec.Task.WorkingDirectory)
	if root == "" {
		// No workspace configured — operate from current dir as a
		// permissive fallback for tests. In production runner sets
		// this to the run's WorkspacePath before dispatching.
		root, _ = os.Getwd()
	}
	fsys, err := workspacefs.New(root)
	if err != nil {
		return nil, err.Error()
	}
	return fsys, ""
}

func workspaceFSPath(spec ExecutionSpec, relPath string) (*workspacefs.FS, string, string, string) {
	rel := strings.TrimSpace(relPath)
	if rel == "" || rel == "." {
		rel = "."
	}
	fsys, errMsg := workspaceFileSystem(spec)
	if errMsg != "" {
		return nil, "", "", errMsg
	}
	abs, err := fsys.Resolve(rel)
	if err != nil {
		if filepath.IsAbs(rel) {
			return nil, "", "", fmt.Sprintf("path must be relative to the workspace, got absolute: %q", rel)
		}
		return nil, "", "", err.Error()
	}
	return fsys, rel, abs, ""
}

// resolveWorkspacePath joins relPath onto the run's workspace root using the
// same symlink-aware resolver as sandboxed file writes.
func resolveWorkspacePath(spec ExecutionSpec, relPath string) (string, string) {
	_, _, abs, errMsg := workspaceFSPath(spec, relPath)
	if errMsg != "" {
		return "", errMsg
	}
	return abs, ""
}

func prepareFileEditTask(spec ExecutionSpec, args fileEditArgs) (types.Task, string, string, string, string) {
	if args.Path == "" {
		return types.Task{}, "", "", "", "file_edit: path is required"
	}
	if args.OldText == "" {
		return types.Task{}, "", "", "", "file_edit: old_text is required"
	}
	fsys, rel, abs, errMsg := workspaceFSPath(spec, args.Path)
	if errMsg != "" {
		return types.Task{}, "", "", "", errMsg
	}
	info, _, err := fsys.Stat(rel)
	if err != nil {
		return types.Task{}, "", "", "", fmt.Sprintf("file_edit: %v", err)
	}
	if info.IsDir() {
		return types.Task{}, "", "", "", fmt.Sprintf("file_edit: %q is a directory", args.Path)
	}
	if info.Size() > fileEditHardCapBytes {
		return types.Task{}, "", "", "", fmt.Sprintf("file_edit: %q is too large (%d bytes > %d)", args.Path, info.Size(), fileEditHardCapBytes)
	}
	raw, _, err := fsys.ReadFile(rel)
	if err != nil {
		return types.Task{}, "", "", "", fmt.Sprintf("file_edit: %v", err)
	}
	current := string(raw)
	count := strings.Count(current, args.OldText)
	if count == 0 {
		return types.Task{}, "", "", "", fmt.Sprintf("file_edit: old_text not found in %q", args.Path)
	}
	if count > 1 && !args.ReplaceAll {
		return types.Task{}, "", "", "", fmt.Sprintf("file_edit: old_text appears %d times in %q; set replace_all=true or provide a more specific match", count, args.Path)
	}
	limit := 1
	if args.ReplaceAll {
		limit = -1
	}
	next := strings.Replace(current, args.OldText, args.NewText, limit)
	if next == current {
		return types.Task{}, "", "", "", fmt.Sprintf("file_edit: replacement produced no change in %q", args.Path)
	}

	taskCopy := spec.Task
	taskCopy.ExecutionKind = "file"
	taskCopy.FilePath = args.Path
	taskCopy.FileContent = next
	taskCopy.FileOperation = "write"
	return taskCopy, current, next, abs, ""
}

func proposedFileEditToolResult(spec ExecutionSpec, args fileEditArgs, stepIndex int, startedAt time.Time, toolCallID, toolName, absPath, before, after string) (string, *types.TaskStep, []types.TaskArtifact, error) {
	finishedAt := time.Now().UTC()
	step := types.TaskStep{
		ID:         spec.NewID("step"),
		TaskID:     spec.Task.ID,
		RunID:      spec.Run.ID,
		Index:      stepIndex,
		Kind:       "tool",
		Title:      fmt.Sprintf("%s (proposed)", toolName),
		Status:     "completed",
		Phase:      "execution",
		Result:     telemetry.ResultSuccess,
		ToolName:   toolName,
		Input:      map[string]any{"path": args.Path, "operation": "propose", "content_chars": len(after)},
		StartedAt:  startedAt,
		FinishedAt: finishedAt,
		RequestID:  spec.RequestID,
		TraceID:    spec.TraceID,
	}
	artifact := newPatchArtifact(spec, step.ID, "write", args.Path, absPath, before, after, true, finishedAt)
	artifact.Status = "proposed"
	artifact.Description = "Proposed unified diff produced by file_edit"
	if spec.EmitRunEvent != nil {
		spec.EmitRunEvent(runtimeevents.EventFilePatch.String(), map[string]any{
			"tool_call_id":    firstNonEmpty(toolCallID, step.ID),
			"tool_name":       toolName,
			"kind":            "file",
			"operation":       "propose",
			"path":            artifact.Path,
			"artifact_id":     artifact.ID,
			"bytes_written":   0,
			"diff_bytes":      artifact.SizeBytes,
			"before_existed":  true,
			"artifact_status": artifact.Status,
		})
	}
	return fmt.Sprintf("status=proposed\npatch_artifact_id=%s\npath=%s", artifact.ID, args.Path), &step, []types.TaskArtifact{artifact}, nil
}

func applyPatchTool(spec ExecutionSpec, args applyPatchArgs, stepIndex int, startedAt time.Time, toolCallID, toolName string) (string, *types.TaskStep, []types.TaskArtifact, error) {
	ops, errMsg := parseStructuredPatch(args.PatchText)
	if errMsg != "" {
		return errMsg, nil, nil, nil
	}
	if len(ops) == 0 {
		return "apply_patch: patch contains no file operations", nil, nil, nil
	}
	if !args.Propose && spec.Task.SandboxReadOnly {
		return "apply_patch: sandbox policy denied: write access is disabled", nil, nil, nil
	}

	step := types.TaskStep{
		ID:       spec.NewID("step"),
		TaskID:   spec.Task.ID,
		RunID:    spec.Run.ID,
		Index:    stepIndex,
		Kind:     "tool",
		Title:    fmt.Sprintf("%s (%d files)", toolName, len(ops)),
		Status:   "completed",
		Phase:    "execution",
		Result:   telemetry.ResultSuccess,
		ToolName: toolName,
		Input: map[string]any{
			"patch_chars": len(args.PatchText),
			"propose":     args.Propose,
			"file_count":  len(ops),
		},
		StartedAt: startedAt,
		RequestID: spec.RequestID,
		TraceID:   spec.TraceID,
	}

	prepared := make([]preparedPatchOperation, 0, len(ops))
	for _, op := range ops {
		if errMsg := validatePatchOperationPath(op); errMsg != "" {
			return errMsg, nil, nil, nil
		}
		if args.Propose && op.Kind == "delete" {
			return "apply_patch: propose=true does not support delete sections because proposed-patch apply currently writes after-content rather than removing files", nil, nil, nil
		}
		fsys, rel, abs, errMsg := workspaceFSPath(spec, op.Path)
		if errMsg != "" {
			return "apply_patch: " + errMsg, nil, nil, nil
		}
		before, after, beforeExists, errMsg := preparePatchOperation(fsys, rel, op)
		if errMsg != "" {
			return errMsg, nil, nil, nil
		}
		prepared = append(prepared, preparedPatchOperation{op: op, relPath: rel, absPath: abs, before: before, after: after, beforeExists: beforeExists})
	}
	if !args.Propose {
		for _, item := range prepared {
			fsys, _, _, errMsg := workspaceFSPath(spec, item.relPath)
			if errMsg != "" {
				return "apply_patch: " + errMsg, nil, nil, nil
			}
			if err := writePatchOperation(fsys, item.relPath, item.after, item.op.Kind); err != nil {
				return fmt.Sprintf("apply_patch: %v", err), nil, nil, nil
			}
		}
	}

	finishedAt := time.Now().UTC()
	step.FinishedAt = finishedAt
	artifacts := make([]types.TaskArtifact, 0, len(prepared))
	var summaries []string
	for _, item := range prepared {
		op := item.op
		artifact := newPatchArtifact(spec, step.ID, op.Kind, op.Path, item.absPath, item.before, item.after, item.beforeExists, finishedAt)
		if args.Propose {
			artifact.Status = "proposed"
			artifact.Description = "Proposed unified diff produced by apply_patch"
		}
		artifacts = append(artifacts, artifact)
		emitInlinePatchEvent(spec, step.ID, toolCallID, toolName, op.Kind, artifact, item.beforeExists, len(item.after), args.Propose)
		summaries = append(summaries, fmt.Sprintf("%s %s patch_artifact_id=%s", op.Kind, op.Path, artifact.ID))
	}
	step.OutputSummary = map[string]any{
		"file_count": len(ops),
		"proposed":   args.Propose,
	}
	status := "applied"
	if args.Propose {
		status = "proposed"
	}
	return fmt.Sprintf("status=%s\n%s", status, strings.Join(summaries, "\n")), &step, artifacts, nil
}

// readFileTool reads a workspace file and returns the content as the
// tool result text. Bounded by max_bytes; binary files are reported
// rather than dumped (to avoid pushing garbage into the conversation).
func readFileTool(spec ExecutionSpec, args readFileArgs, stepIndex int, startedAt time.Time, toolName string) (string, *types.TaskStep, []types.TaskArtifact, error) {
	fsys, rel, _, errMsg := workspaceFSPath(spec, args.Path)
	if errMsg != "" {
		return errMsg, nil, nil, nil
	}
	maxBytes := args.MaxBytes
	if maxBytes <= 0 {
		maxBytes = readFileDefaultMaxBytes
	}
	if maxBytes > readFileHardCapBytes {
		maxBytes = readFileHardCapBytes
	}

	file, info, _, err := fsys.OpenReadNonBlocking(rel)
	if err != nil {
		return fmt.Sprintf("read_file: %v", err), nil, nil, nil
	}
	defer file.Close()
	if info.IsDir() {
		return fmt.Sprintf("read_file: %q is a directory; use list_dir instead", args.Path), nil, nil, nil
	}
	if !info.Mode().IsRegular() {
		return fmt.Sprintf("read_file: %q is not a regular file; skipped content", args.Path), nil, nil, nil
	}

	displayContent, lineRange, n, truncated, errMsg := readWorkspaceFileContent(file, info, args.Path, maxBytes, args.StartLine, args.EndLine)
	if errMsg != "" {
		return "read_file: " + errMsg, nil, nil, nil
	}

	step := buildReadFileStep(spec, stepIndex, startedAt, toolName, args.Path, info.Size(), int64(n), truncated)
	if spec.observePackage != nil && !truncated && args.StartLine == 0 && args.EndLine == 0 && args.Path == rel {
		if fact, ok := projectlearning.PackageRead(fsys.Root(), rel, displayContent, info); ok {
			spec.observePackage(fact)
		}
	}
	var b strings.Builder
	fmt.Fprintf(&b, "path=%s size=%d bytes=%d", args.Path, info.Size(), n)
	if truncated {
		fmt.Fprintf(&b, " truncated=true")
	}
	if lineRange != "" {
		fmt.Fprintf(&b, " lines=%s", lineRange)
	}
	b.WriteString("\n--- content ---\n")
	b.WriteString(displayContent)
	if truncated {
		b.WriteString("\n…(truncated)")
	}
	return b.String(), &step, nil, nil
}

func grepTool(ctx context.Context, spec ExecutionSpec, args grepArgs, stepIndex int, startedAt time.Time, toolName string) (string, *types.TaskStep, []types.TaskArtifact, error) {
	return grepToolWithPatternWorkLimit(ctx, spec, args, stepIndex, startedAt, toolName, searchPatternWorkHardCap)
}

func grepToolWithPatternWorkLimit(ctx context.Context, spec ExecutionSpec, args grepArgs, stepIndex int, startedAt time.Time, toolName string, patternWorkLimit int64) (string, *types.TaskStep, []types.TaskArtifact, error) {
	if strings.TrimSpace(args.Pattern) == "" {
		return "grep: pattern is required", nil, nil, nil
	}
	if errMsg := validateSearchPattern("pattern", args.Pattern); errMsg != "" {
		return "grep: " + errMsg, nil, nil, nil
	}
	var includeMatcher *compiledGlobPattern
	if args.Include != "" {
		if errMsg := validateSearchPattern("include", args.Include); errMsg != "" {
			return "grep: " + errMsg, nil, nil, nil
		}
		compiled, err := compileGlobPattern(args.Include)
		if err != nil {
			return "grep: invalid include glob", nil, nil, nil
		}
		includeMatcher = &compiled
	}
	pattern := args.Pattern
	caseSensitive := true
	if args.CaseSensitive != nil {
		caseSensitive = *args.CaseSensitive
	}
	if !caseSensitive {
		pattern = "(?i)" + pattern
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return boundedSearchOutput(fmt.Sprintf("grep: invalid regex: %v", err)), nil, nil, nil
	}
	maxMatches := args.MaxMatches
	if maxMatches <= 0 {
		maxMatches = grepDefaultMaxMatches
	}
	if maxMatches > grepHardCapMatches {
		maxMatches = grepHardCapMatches
	}
	fsys, rootRel, _, errMsg := workspaceFSPath(spec, args.Path)
	if errMsg != "" {
		return boundedSearchOutput("grep: " + errMsg), nil, nil, nil
	}

	var matches []grepMatch
	var scannedBytes int64
	var scannedEntries int
	patternWork := newGlobMatchWorkBudget(patternWorkLimit)
	skipCounts := make(map[string]int)
	limitReason := ""
	err = fsys.WalkDirContext(ctx, rootRel, func(_ string, rel string, entry workspacefs.DirEntry) error {
		if err := ctx.Err(); err != nil {
			limitReason = "cancelled"
			return filepath.SkipAll
		}
		if !consumeSearchEntry(&scannedEntries, searchEntryHardCap) {
			limitReason = "entry_limit"
			return filepath.SkipAll
		}
		if len(matches) >= maxMatches {
			limitReason = "match_limit"
			return filepath.SkipAll
		}
		if shouldSkipSearchDir(entry) {
			return filepath.SkipDir
		}
		if entry.IsDir {
			return nil
		}
		displayRel := filepath.ToSlash(rel)
		if includeMatcher != nil {
			matched, exhausted := includeMatcher.Matches(displayRel, patternWork)
			if exhausted {
				limitReason = "pattern_work_limit"
				return filepath.SkipAll
			}
			if !matched {
				matched, exhausted = includeMatcher.Matches(pathpkg.Base(displayRel), patternWork)
				if exhausted {
					limitReason = "pattern_work_limit"
					return filepath.SkipAll
				}
			}
			if !matched {
				return nil
			}
		}
		remainingScanBytes := int64(grepScanHardCapBytes) - scannedBytes
		if remainingScanBytes <= 0 {
			limitReason = "byte_limit"
			return filepath.SkipAll
		}
		fileResult := grepFile(fsys, rel, displayRel, re, maxMatches-len(matches), remainingScanBytes)
		scannedBytes += fileResult.bytesRead
		if fileResult.skipReason != "" {
			skipCounts[fileResult.skipReason]++
		}
		if fileResult.err != nil {
			if fileResult.byteLimit {
				limitReason = "byte_limit"
				return filepath.SkipAll
			}
			return nil
		}
		matches = append(matches, fileResult.matches...)
		if fileResult.matchLimit {
			limitReason = "match_limit"
			return filepath.SkipAll
		}
		if fileResult.byteLimit {
			limitReason = "byte_limit"
			return filepath.SkipAll
		}
		return nil
	})
	if err != nil && err != filepath.SkipAll {
		return boundedSearchOutput(fmt.Sprintf("grep: %v", err)), nil, nil, nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return boundedSearchOutput(fmt.Sprintf("grep: %v", ctxErr)), nil, nil, nil
	}
	lines := make([]string, 0, len(matches))
	for _, match := range matches {
		lines = append(lines, fmt.Sprintf("%s:%d:%s\n", match.Path, match.Line, match.Text))
	}
	skippedFiles := grepSkippedFileCount(skipCounts)
	skipSummary := formatGrepSkipCounts(skipCounts)
	text, renderedMatches, outputTruncated := formatBoundedSearchResponse(lines, limitReason, func(rendered int, scanLimit string, outputTruncated bool) string {
		var header strings.Builder
		fmt.Fprintf(&header, "pattern=%q matches=%d rendered_matches=%d scanned_entries=%d scanned_bytes=%d pattern_work=%d", args.Pattern, len(matches), rendered, scannedEntries, scannedBytes, patternWork.Used())
		if scanLimit != "" || outputTruncated {
			header.WriteString(" truncated=true")
		}
		if scanLimit != "" {
			fmt.Fprintf(&header, " scan_limit=%s", scanLimit)
		}
		fmt.Fprintf(&header, " output_truncated=%t", outputTruncated)
		if skippedFiles > 0 {
			fmt.Fprintf(&header, " incomplete=true skipped_files=%d skip_reasons=%s", skippedFiles, skipSummary)
		}
		return header.String()
	})
	step := buildGenericReadToolStep(spec, stepIndex, startedAt, toolName, map[string]any{
		"pattern":          args.Pattern,
		"path":             boundedSearchMetadata(firstNonEmpty(args.Path, ".")),
		"include":          args.Include,
		"case_sensitive":   caseSensitive,
		"matches":          len(matches),
		"rendered_matches": renderedMatches,
		"max_matches":      maxMatches,
		"scanned_entries":  scannedEntries,
		"scanned_bytes":    scannedBytes,
		"pattern_work":     patternWork.Used(),
		"scan_limit":       limitReason,
		"output_truncated": outputTruncated,
		"truncated":        limitReason != "" || outputTruncated,
		"incomplete":       skippedFiles > 0,
		"skipped_files":    skippedFiles,
		"skip_reasons":     skipCounts,
	})
	return text, &step, nil, nil
}

func globTool(ctx context.Context, spec ExecutionSpec, args globArgs, stepIndex int, startedAt time.Time, toolName string) (string, *types.TaskStep, []types.TaskArtifact, error) {
	return globToolWithPatternWorkLimit(ctx, spec, args, stepIndex, startedAt, toolName, searchPatternWorkHardCap)
}

func globToolWithPatternWorkLimit(ctx context.Context, spec ExecutionSpec, args globArgs, stepIndex int, startedAt time.Time, toolName string, patternWorkLimit int64) (string, *types.TaskStep, []types.TaskArtifact, error) {
	if strings.TrimSpace(args.Pattern) == "" {
		return "glob: pattern is required", nil, nil, nil
	}
	if errMsg := validateSearchPattern("pattern", args.Pattern); errMsg != "" {
		return "glob: " + errMsg, nil, nil, nil
	}
	matcher, err := compileGlobPattern(args.Pattern)
	if err != nil {
		return "glob: invalid pattern", nil, nil, nil
	}
	maxMatches := args.MaxMatches
	if maxMatches <= 0 {
		maxMatches = globDefaultMaxMatches
	}
	if maxMatches > globHardCapMatches {
		maxMatches = globHardCapMatches
	}
	fsys, rootRel, _, errMsg := workspaceFSPath(spec, args.Path)
	if errMsg != "" {
		return boundedSearchOutput("glob: " + errMsg), nil, nil, nil
	}
	var matches []string
	scannedEntries := 0
	patternWork := newGlobMatchWorkBudget(patternWorkLimit)
	limitReason := ""
	err = fsys.WalkDirContext(ctx, rootRel, func(_ string, rel string, entry workspacefs.DirEntry) error {
		if err := ctx.Err(); err != nil {
			limitReason = "cancelled"
			return filepath.SkipAll
		}
		if !consumeSearchEntry(&scannedEntries, searchEntryHardCap) {
			limitReason = "entry_limit"
			return filepath.SkipAll
		}
		if shouldSkipSearchDir(entry) {
			return filepath.SkipDir
		}
		displayRel := filepath.ToSlash(rel)
		if displayRel == "." {
			return nil
		}
		matched, exhausted := matcher.Matches(displayRel, patternWork)
		if exhausted {
			limitReason = "pattern_work_limit"
			return filepath.SkipAll
		}
		if !matched {
			matched, exhausted = matcher.Matches(pathpkg.Base(displayRel), patternWork)
			if exhausted {
				limitReason = "pattern_work_limit"
				return filepath.SkipAll
			}
		}
		if matched {
			suffix := ""
			if entry.IsDir {
				suffix = "/"
			}
			matches = append(matches, displayRel+suffix)
			if len(matches) >= maxMatches {
				limitReason = "match_limit"
				return filepath.SkipAll
			}
		}
		return nil
	})
	if err != nil && err != filepath.SkipAll {
		return boundedSearchOutput(fmt.Sprintf("glob: %v", err)), nil, nil, nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return boundedSearchOutput(fmt.Sprintf("glob: %v", ctxErr)), nil, nil, nil
	}
	sort.Strings(matches)
	lines := make([]string, 0, len(matches))
	for _, match := range matches {
		lines = append(lines, match+"\n")
	}
	text, renderedMatches, outputTruncated := formatBoundedSearchResponse(lines, limitReason, func(rendered int, scanLimit string, outputTruncated bool) string {
		var header strings.Builder
		fmt.Fprintf(&header, "pattern=%q matches=%d rendered_matches=%d scanned_entries=%d pattern_work=%d", args.Pattern, len(matches), rendered, scannedEntries, patternWork.Used())
		if scanLimit != "" || outputTruncated {
			header.WriteString(" truncated=true")
		}
		if scanLimit != "" {
			fmt.Fprintf(&header, " scan_limit=%s", scanLimit)
		}
		fmt.Fprintf(&header, " output_truncated=%t", outputTruncated)
		return header.String()
	})
	step := buildGenericReadToolStep(spec, stepIndex, startedAt, toolName, map[string]any{
		"pattern":          args.Pattern,
		"path":             boundedSearchMetadata(firstNonEmpty(args.Path, ".")),
		"matches":          len(matches),
		"rendered_matches": renderedMatches,
		"max_matches":      maxMatches,
		"scanned_entries":  scannedEntries,
		"pattern_work":     patternWork.Used(),
		"scan_limit":       limitReason,
		"output_truncated": outputTruncated,
		"truncated":        limitReason != "" || outputTruncated,
	})
	return text, &step, nil, nil
}

func artifactReadTool(spec ExecutionSpec, args artifactReadArgs, stepIndex int, startedAt time.Time, toolName string) (string, *types.TaskStep, []types.TaskArtifact, error) {
	artifactID := strings.TrimSpace(args.ArtifactID)
	if artifactID == "" {
		return "artifact_read: artifact_id is required", nil, nil, nil
	}
	if spec.GetArtifact == nil {
		return "artifact_read: artifact lookup is not available for this run", nil, nil, nil
	}
	maxBytes := args.MaxBytes
	if maxBytes <= 0 {
		maxBytes = artifactDefaultMaxBytes
	}
	if maxBytes > artifactHardCapBytes {
		maxBytes = artifactHardCapBytes
	}
	artifact, found, err := spec.GetArtifact(spec.Task.ID, artifactID)
	if err != nil {
		return fmt.Sprintf("artifact_read: %v", err), nil, nil, nil
	}
	if !found {
		return fmt.Sprintf("artifact_read: artifact %q not found for task %q", artifactID, spec.Task.ID), nil, nil, nil
	}

	content := artifact.ContentText
	truncated := false
	if len(content) > maxBytes {
		content = content[:maxBytes]
		truncated = true
	}
	var b strings.Builder
	fmt.Fprintf(&b, "artifact_id=%s kind=%s name=%s storage=%s status=%s size=%d truncated=%v",
		artifact.ID, artifact.Kind, artifact.Name, artifact.StorageKind, artifact.Status, artifact.SizeBytes, truncated)
	if artifact.Path != "" {
		fmt.Fprintf(&b, " path=%s", artifact.Path)
	}
	if artifact.MimeType != "" {
		fmt.Fprintf(&b, " mime=%s", artifact.MimeType)
	}
	if content != "" {
		fmt.Fprintf(&b, "\n--- content ---\n%s", content)
	} else if artifact.StorageKind != "inline" {
		fmt.Fprintf(&b, "\ncontent unavailable inline; storage_kind=%s object_ref=%s path=%s", artifact.StorageKind, artifact.ObjectRef, artifact.Path)
	}

	step := buildGenericReadToolStep(spec, stepIndex, startedAt, toolName, map[string]any{
		"artifact_id": artifactID,
		"kind":        artifact.Kind,
		"name":        artifact.Name,
		"max_bytes":   maxBytes,
		"truncated":   truncated,
	})
	return b.String(), &step, nil, nil
}

// listDirTool lists a workspace directory. Returns one line per entry
// with kind (file/dir/link) and size. Capped at listDirEntryCap so
// huge directories don't bloat the conversation.
func listDirTool(spec ExecutionSpec, args listDirArgs, stepIndex int, startedAt time.Time, toolName string) (string, *types.TaskStep, []types.TaskArtifact, error) {
	fsys, rel, _, errMsg := workspaceFSPath(spec, args.Path)
	if errMsg != "" {
		return errMsg, nil, nil, nil
	}
	info, _, err := fsys.Stat(rel)
	if err != nil {
		return fmt.Sprintf("list_dir: %v", err), nil, nil, nil
	}
	if !info.IsDir() {
		return fmt.Sprintf("list_dir: %q is not a directory", args.Path), nil, nil, nil
	}
	entries, _, err := fsys.ReadDir(rel)
	if err != nil {
		return fmt.Sprintf("list_dir: %v", err), nil, nil, nil
	}
	// Sort for deterministic output — saves token churn across
	// equivalent calls in different model calls.
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name < entries[j].Name })

	relPath := args.Path
	if relPath == "" {
		relPath = "."
	}
	var b strings.Builder
	fmt.Fprintf(&b, "path=%s entries=%d", relPath, len(entries))
	if len(entries) > listDirEntryCap {
		fmt.Fprintf(&b, " truncated=%d", listDirEntryCap)
	}
	b.WriteString("\n")
	emitted := 0
	for _, entry := range entries {
		if emitted >= listDirEntryCap {
			break
		}
		kind := "file"
		size := int64(0)
		if entry.IsDir {
			kind = "dir"
		} else if entry.Type&os.ModeSymlink != 0 {
			kind = "link"
		}
		if !entry.IsDir {
			size = entry.Size
		}
		fmt.Fprintf(&b, "%-4s %10d  %s\n", kind, size, entry.Name)
		emitted++
	}

	step := buildListDirStep(spec, stepIndex, startedAt, toolName, relPath, len(entries))
	return b.String(), &step, nil, nil
}

func gitStatusTool(ctx context.Context, spec ExecutionSpec, _ gitStatusArgs, stepIndex int, startedAt time.Time, toolName string) (string, *types.TaskStep, []types.TaskArtifact, error) {
	if taskworkflow.IsQAExecution(spec.Task, spec.Run) {
		return unavailableQAGitEvidenceTool(spec, stepIndex, startedAt, toolName)
	}
	root, errMsg := workspaceRoot(spec)
	if errMsg != "" {
		return "git_status: " + errMsg, nil, nil, nil
	}
	out, truncated, workspacePrefix, err := runGitReadCommand(ctx, root, gitDiffDefaultMaxBytes, "status", "--porcelain=v1", "-z", "-b", "--ignore-submodules=all", "--", ".")
	if err != nil {
		return fmt.Sprintf("git_status: %v", err), nil, nil, nil
	}
	branch, entries, err := parseGitStatusPorcelainZ(out, workspacePrefix, truncated)
	if err != nil {
		return fmt.Sprintf("git_status: %v", err), nil, nil, nil
	}
	branch = displayGitStatusPath(branch)
	output, emittedEntries, truncated := renderGitStatusResult(branch, entries, truncated, gitDiffDefaultMaxBytes)
	step := buildGenericReadToolStep(spec, stepIndex, startedAt, toolName, map[string]any{
		"branch":    branch,
		"entries":   emittedEntries,
		"truncated": truncated,
	})
	return output, &step, nil, nil
}

func renderGitStatusResult(branch string, entries []string, truncated bool, maxBytes int) (string, int, bool) {
	if maxBytes < 0 {
		maxBytes = 0
	}
	reserveHeader := fmt.Sprintf("branch=%s entries=%d truncated=false\n", branch, len(entries))
	lines := make([]string, 0, len(entries))
	bodyBytes := 0
	for _, entry := range entries {
		line := entry + "\n"
		if len(reserveHeader)+bodyBytes+len(line) > maxBytes {
			truncated = true
			break
		}
		lines = append(lines, line)
		bodyBytes += len(line)
	}
	header := fmt.Sprintf("branch=%s entries=%d truncated=%v\n", branch, len(lines), truncated)
	for len(lines) > 0 && len(header)+bodyBytes > maxBytes {
		last := lines[len(lines)-1]
		lines = lines[:len(lines)-1]
		bodyBytes -= len(last)
		truncated = true
		header = fmt.Sprintf("branch=%s entries=%d truncated=true\n", branch, len(lines))
	}
	if len(header) > maxBytes {
		return header[:maxBytes], 0, true
	}
	var b strings.Builder
	b.Grow(len(header) + bodyBytes)
	b.WriteString(header)
	for _, line := range lines {
		b.WriteString(line)
	}
	return b.String(), len(lines), truncated
}

func parseGitStatusPorcelainZ(output, workspacePrefix string, truncated bool) (string, []string, error) {
	records := strings.Split(output, "\x00")
	if len(records) == 0 {
		return "", nil, fmt.Errorf("malformed Git status output")
	}
	if records[len(records)-1] != "" {
		if !truncated {
			return "", nil, fmt.Errorf("malformed Git status output")
		}
		records = records[:len(records)-1]
	} else {
		records = records[:len(records)-1]
	}
	prefix := filepath.ToSlash(filepath.Clean(workspacePrefix))
	branch := ""
	entries := make([]string, 0, len(records))
	for i := 0; i < len(records); i++ {
		record := records[i]
		if record == "" {
			return "", nil, fmt.Errorf("malformed Git status output")
		}
		if strings.HasPrefix(record, "## ") {
			if branch != "" {
				return "", nil, fmt.Errorf("malformed Git status output")
			}
			branch = strings.TrimPrefix(record, "## ")
			continue
		}
		if len(record) < 4 || record[2] != ' ' {
			return "", nil, fmt.Errorf("malformed Git status entry")
		}
		status := record[:2]
		path, err := workspaceRelativeGitPath(record[3:], prefix)
		if err != nil {
			return "", nil, err
		}
		if status[0] == 'R' || status[0] == 'C' || status[1] == 'R' || status[1] == 'C' {
			i++
			if i >= len(records) {
				if truncated {
					break
				}
				return "", nil, fmt.Errorf("malformed Git rename status entry")
			}
			if records[i] == "" {
				return "", nil, fmt.Errorf("malformed Git rename status entry")
			}
			source, err := workspaceRelativeGitPath(records[i], prefix)
			if err != nil {
				return "", nil, err
			}
			entries = append(entries, status+" "+displayGitStatusPath(source)+" -> "+displayGitStatusPath(path))
			continue
		}
		entries = append(entries, status+" "+displayGitStatusPath(path))
	}
	return branch, entries, nil
}

func workspaceRelativeGitPath(path, prefix string) (string, error) {
	if path == "" {
		return "", fmt.Errorf("malformed empty Git status path")
	}
	if prefix == "." {
		return path, nil
	}
	prefix += "/"
	if !strings.HasPrefix(path, prefix) || len(path) == len(prefix) {
		return "", fmt.Errorf("Git status contained a path outside the workspace")
	}
	return strings.TrimPrefix(path, prefix), nil
}

func displayGitStatusPath(path string) string {
	if !utf8.ValidString(path) || strings.ContainsAny(path, "\"\\") {
		return strconv.QuoteToASCII(path)
	}
	for _, r := range path {
		if !unicode.IsGraphic(r) {
			return strconv.QuoteToASCII(path)
		}
	}
	return path
}

func gitDiffTool(ctx context.Context, spec ExecutionSpec, args gitDiffArgs, stepIndex int, startedAt time.Time, toolName string) (string, *types.TaskStep, []types.TaskArtifact, error) {
	if taskworkflow.IsQAExecution(spec.Task, spec.Run) {
		return unavailableQAGitEvidenceTool(spec, stepIndex, startedAt, toolName)
	}
	root, errMsg := workspaceRoot(spec)
	if errMsg != "" {
		return "git_diff: " + errMsg, nil, nil, nil
	}
	maxBytes := args.MaxBytes
	if maxBytes <= 0 {
		maxBytes = gitDiffDefaultMaxBytes
	}
	if maxBytes > gitDiffHardCapBytes {
		maxBytes = gitDiffHardCapBytes
	}
	relPath := strings.TrimSpace(args.Path)
	gitArgs := []string{"diff", "--no-ext-diff", "--no-textconv"}
	if args.Staged {
		gitArgs = append(gitArgs, "--cached")
	}
	if relPath != "" {
		if _, errMsg := resolveWorkspacePath(spec, relPath); errMsg != "" {
			return "git_diff: " + errMsg, nil, nil, nil
		}
	} else {
		relPath = "."
	}
	gitArgs = append(gitArgs, "--", relPath)
	out, truncated, _, err := runGitReadCommand(ctx, root, maxBytes, gitArgs...)
	if err != nil {
		return fmt.Sprintf("git_diff: %v", err), nil, nil, nil
	}
	var b strings.Builder
	fmt.Fprintf(&b, "path=%s staged=%v bytes=%d truncated=%v\n", relPath, args.Staged, len(out), truncated)
	if out != "" {
		b.WriteString(out)
	}
	step := buildGenericReadToolStep(spec, stepIndex, startedAt, toolName, map[string]any{
		"path":      relPath,
		"staged":    args.Staged,
		"bytes":     len(out),
		"max_bytes": maxBytes,
		"truncated": truncated,
	})
	return b.String(), &step, nil, nil
}

func unavailableQAGitEvidenceTool(spec ExecutionSpec, stepIndex int, startedAt time.Time, toolName string) (string, *types.TaskStep, []types.TaskArtifact, error) {
	reason := taskworkflow.QAGitEvidenceUnavailableReason
	step := buildGenericReadToolStep(spec, stepIndex, startedAt, toolName, map[string]any{
		"available": false,
		"reason":    reason,
	})
	step.Title = toolName + " (unavailable)"
	step.Phase = "policy"
	step.Result = telemetry.ResultDenied
	step.ErrorKind = "workflow_evidence_unavailable"
	step.OutputSummary = map[string]any{
		"available": false,
		"policy":    "workflow_git_metadata",
		"reason":    reason,
	}
	if spec.EmitRunEvent != nil {
		spec.EmitRunEvent(runtimeevents.EventPolicyToolBlocked.String(), map[string]any{
			"tool_name": toolName,
			"kind":      "builtin",
			"result":    telemetry.MCPCallResultBlocked,
			"policy":    "workflow_git_metadata",
			"reason":    reason,
		})
	}
	return fmt.Sprintf("%s: unavailable: %s", toolName, reason), &step, nil, nil
}

func runGitReadCommand(ctx context.Context, root string, maxBytes int, args ...string) (string, bool, string, error) {
	cmdCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	runner := gitReadRunner()
	view, err := runner.NewReadOnlyView(cmdCtx, root)
	if err != nil {
		if cmdCtx.Err() == context.DeadlineExceeded {
			return "", false, "", fmt.Errorf("git command timed out")
		}
		return "", false, "", err
	}
	defer view.Close()
	if err := view.RejectContentConversionAttributes(cmdCtx); err != nil {
		if cmdCtx.Err() == context.DeadlineExceeded {
			return "", false, "", fmt.Errorf("git command timed out")
		}
		return "", false, "", err
	}
	// Structured Git inspection stays available to read-only presets, so it
	// must be passive even when the repository config is not. In particular,
	// `git status` may otherwise refresh the index, invoke a core.fsmonitor
	// helper, execute a content-conversion process, or lazily fetch missing
	// objects from a promisor remote. Keep the fixed invocation independent
	// from repository hooks and network access.
	gitArgs := append([]string{
		"--no-pager",
		"-c", "core.fsmonitor=false",
		"-c", "core.untrackedCache=false",
		"-c", "core.attributesFile=" + os.DevNull,
		"-c", "submodule.recurse=false",
		"-c", "fetch.recurseSubmodules=false",
	}, args...)
	result, err := view.RunLimited(cmdCtx, int64(maxBytes), gitArgs...)
	if cmdCtx.Err() == context.DeadlineExceeded {
		return "", false, "", fmt.Errorf("git command timed out")
	}
	out := combineGitReadOutput(result.Stdout, result.Stderr)
	if err != nil {
		text := strings.TrimSpace(out)
		if text != "" {
			return "", false, "", fmt.Errorf("%w: %s", err, text)
		}
		return "", false, "", err
	}
	return out, result.StdoutTruncated || result.StderrTruncated, view.WorkspacePrefix(), nil
}

func gitReadRunner() *gitrunner.LocalRunner {
	runner := gitrunner.NewLocalRunner()
	runner.Env = append(gitrunner.SanitizedEnv(os.Environ()),
		"GIT_OPTIONAL_LOCKS=0",
		"GIT_NO_LAZY_FETCH=1",
		"GIT_TERMINAL_PROMPT=0",
	)
	return runner
}

func combineGitReadOutput(stdout, stderr string) string {
	if strings.TrimSpace(stderr) == "" {
		return stdout
	}
	if strings.TrimSpace(stdout) == "" {
		return stderr
	}
	if strings.HasSuffix(stdout, "\n") {
		return stdout + stderr
	}
	return stdout + "\n" + stderr
}

func readWorkspaceFileContent(f *os.File, initialInfo os.FileInfo, displayPath string, maxBytes, startLine, endLine int) (string, string, int, bool, string) {
	fileSize := initialInfo.Size()
	probe := make([]byte, 512)
	probeN, probeErr := f.Read(probe)
	if probeErr != nil && probeErr != io.EOF {
		return "", "", 0, false, probeErr.Error()
	}
	for _, b := range probe[:probeN] {
		if b == 0 {
			return "", "", 0, false, fmt.Sprintf("%q is a binary file (%d bytes); skipped content. Use file_write to overwrite or shell_exec for inspection.", displayPath, fileSize)
		}
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return "", "", 0, false, err.Error()
	}

	if startLine > 0 || endLine > 0 {
		content, lineRange, truncated, errMsg := readWorkspaceFileLineRange(f, maxBytes, startLine, endLine)
		if errMsg == "" {
			errMsg = verifyReadFileSnapshot(f, initialInfo)
		}
		return content, lineRange, len(content), truncated, errMsg
	}

	raw, err := io.ReadAll(io.LimitReader(f, int64(maxBytes)+1))
	if err != nil {
		return "", "", 0, false, err.Error()
	}
	if errMsg := verifyReadFileSnapshot(f, initialInfo); errMsg != "" {
		return "", "", 0, false, errMsg
	}
	truncated := len(raw) > maxBytes
	if truncated {
		raw = raw[:maxBytes]
	}
	return string(raw), "", len(raw), truncated, ""
}

func verifyReadFileSnapshot(f *os.File, initialInfo os.FileInfo) string {
	currentInfo, err := f.Stat()
	if err != nil {
		return err.Error()
	}
	if !currentInfo.Mode().IsRegular() || initialInfo.Mode() != currentInfo.Mode() || initialInfo.Size() != currentInfo.Size() || !initialInfo.ModTime().Equal(currentInfo.ModTime()) {
		return "file changed while it was being read; retry"
	}
	return ""
}

func readWorkspaceFileLineRange(f *os.File, maxBytes, startLine, endLine int) (string, string, bool, string) {
	if startLine <= 0 {
		startLine = 1
	}
	if endLine > 0 && endLine < startLine {
		return "", "", false, fmt.Sprintf("end_line (%d) must be >= start_line (%d)", endLine, startLine)
	}
	info, err := f.Stat()
	if err != nil {
		return "", "", false, err.Error()
	}
	if info.Size() > readFileHardCapBytes {
		return "", "", false, fmt.Sprintf("file is too large for ranged read (%d bytes > %d)", info.Size(), readFileHardCapBytes)
	}

	reader := bufio.NewReaderSize(f, readFileHardCapBytes+1)
	var b strings.Builder
	lineNo := 0
	lastReturnedLine := 0
	truncated := false

	for {
		line, err := reader.ReadSlice('\n')
		if len(line) > 0 {
			lineNo++
			if lineNo >= startLine && (endLine <= 0 || lineNo <= endLine) {
				lastReturnedLine = lineNo
				if b.Len() < maxBytes {
					remaining := maxBytes - b.Len()
					if len(line) > remaining {
						b.Write(line[:remaining])
						truncated = true
					} else {
						b.Write(line)
					}
				} else {
					truncated = true
				}
			}
		}
		if err == io.EOF {
			break
		}
		if err == bufio.ErrBufferFull {
			return "", "", false, fmt.Sprintf("line %d exceeds ranged read limit (%d bytes)", lineNo, readFileHardCapBytes)
		}
		if err != nil {
			return "", "", false, err.Error()
		}
		if endLine > 0 && lineNo >= endLine {
			break
		}
		if endLine <= 0 && b.Len() >= maxBytes && lineNo >= startLine {
			truncated = true
			break
		}
	}

	if startLine > lineNo {
		return "", "", false, fmt.Sprintf("start_line (%d) is beyond file line count (%d)", startLine, lineNo)
	}
	if lastReturnedLine == 0 {
		lastReturnedLine = lineNo
	}
	return b.String(), fmt.Sprintf("%d-%d", startLine, lastReturnedLine), truncated, ""
}

func buildReadFileStep(spec ExecutionSpec, index int, startedAt time.Time, toolName, path string, fileSize, readBytes int64, truncated bool) types.TaskStep {
	return types.TaskStep{
		ID:       spec.NewID("step"),
		TaskID:   spec.Task.ID,
		RunID:    spec.Run.ID,
		Index:    index,
		Kind:     "tool",
		Title:    fmt.Sprintf("read_file %s", path),
		Status:   "completed",
		Phase:    "execution",
		Result:   telemetry.ResultSuccess,
		ToolName: toolName,
		Input: map[string]any{
			"path":      path,
			"size":      fileSize,
			"truncated": truncated,
		},
		OutputSummary: map[string]any{
			"bytes_read": readBytes,
		},
		StartedAt:  startedAt,
		FinishedAt: time.Now().UTC(),
		RequestID:  spec.RequestID,
		TraceID:    spec.TraceID,
	}
}

func buildListDirStep(spec ExecutionSpec, index int, startedAt time.Time, toolName, path string, entryCount int) types.TaskStep {
	return types.TaskStep{
		ID:       spec.NewID("step"),
		TaskID:   spec.Task.ID,
		RunID:    spec.Run.ID,
		Index:    index,
		Kind:     "tool",
		Title:    fmt.Sprintf("list_dir %s", path),
		Status:   "completed",
		Phase:    "execution",
		Result:   telemetry.ResultSuccess,
		ToolName: toolName,
		Input: map[string]any{
			"path": path,
		},
		OutputSummary: map[string]any{
			"entry_count": entryCount,
		},
		StartedAt:  startedAt,
		FinishedAt: time.Now().UTC(),
		RequestID:  spec.RequestID,
		TraceID:    spec.TraceID,
	}
}

type patchOperation struct {
	Kind  string
	Path  string
	Lines []string
}

type preparedPatchOperation struct {
	op           patchOperation
	relPath      string
	absPath      string
	before       string
	after        string
	beforeExists bool
}

type grepMatch struct {
	Path string
	Line int
	Text string
}

func buildGenericReadToolStep(spec ExecutionSpec, index int, startedAt time.Time, toolName string, input map[string]any) types.TaskStep {
	return types.TaskStep{
		ID:         spec.NewID("step"),
		TaskID:     spec.Task.ID,
		RunID:      spec.Run.ID,
		Index:      index,
		Kind:       "tool",
		Title:      toolName,
		Status:     "completed",
		Phase:      "execution",
		Result:     telemetry.ResultSuccess,
		ToolName:   toolName,
		Input:      input,
		StartedAt:  startedAt,
		FinishedAt: time.Now().UTC(),
		RequestID:  spec.RequestID,
		TraceID:    spec.TraceID,
	}
}

func workspaceRoot(spec ExecutionSpec) (string, string) {
	root, errMsg := resolveWorkspacePath(spec, ".")
	if errMsg != "" {
		return "", errMsg
	}
	return root, ""
}

func shouldSkipSearchDir(entry workspacefs.DirEntry) bool {
	if !entry.IsDir {
		return false
	}
	switch entry.Name {
	case ".git", "node_modules", ".gocache", "dist", "build":
		return true
	default:
		return false
	}
}

const (
	grepSkipNonRegular  = "non_regular"
	grepSkipLargeFile   = "large_file"
	grepSkipBinary      = "binary"
	grepSkipInvalidUTF8 = "invalid_utf8"
	grepSkipChanged     = "changed"
	grepSkipOpenError   = "open_error"
	grepSkipReadError   = "read_error"
)

var grepSkipReasonOrder = []string{
	grepSkipNonRegular,
	grepSkipLargeFile,
	grepSkipBinary,
	grepSkipInvalidUTF8,
	grepSkipChanged,
	grepSkipOpenError,
	grepSkipReadError,
}

type grepFileResult struct {
	matches    []grepMatch
	bytesRead  int64
	matchLimit bool
	byteLimit  bool
	skipReason string
	err        error
}

func grepFile(fsys *workspacefs.FS, rel, displayRel string, re *regexp.Regexp, remaining int, byteBudget int64) grepFileResult {
	if byteBudget <= 0 {
		return grepFileResult{byteLimit: true}
	}
	file, info, _, err := fsys.OpenReadNonBlocking(rel)
	if err != nil {
		return grepFileResult{skipReason: grepSkipOpenError, err: err}
	}
	defer file.Close()
	if !info.Mode().IsRegular() {
		return grepFileResult{skipReason: grepSkipNonRegular}
	}
	if info.Size() > grepFileHardCapBytes {
		return grepFileResult{skipReason: grepSkipLargeFile}
	}
	// The extra byte distinguishes an exact-cap file from a file that grew
	// while it was being read. It remains inside the aggregate byte budget.
	readLimit := int64(grepFileHardCapBytes + 1)
	if byteBudget < readLimit {
		readLimit = byteBudget
	}
	raw, readErr := io.ReadAll(io.LimitReader(file, readLimit))
	bytesRead := int64(len(raw))
	currentInfo, err := file.Stat()
	if err != nil {
		return grepFileResult{bytesRead: bytesRead, skipReason: grepSkipReadError, err: err}
	}
	// Reaching the aggregate budget is only truncation when the opened file
	// has unread data. Exact budget consumption at EOF is a complete read.
	byteTruncated := bytesRead == byteBudget && currentInfo.Size() > bytesRead
	if readErr != nil {
		return grepFileResult{bytesRead: bytesRead, byteLimit: byteTruncated, skipReason: grepSkipReadError, err: readErr}
	}
	if !currentInfo.Mode().IsRegular() {
		return grepFileResult{bytesRead: bytesRead, byteLimit: byteTruncated, skipReason: grepSkipChanged}
	}
	if len(raw) > grepFileHardCapBytes || currentInfo.Size() > grepFileHardCapBytes {
		return grepFileResult{bytesRead: bytesRead, byteLimit: byteTruncated, skipReason: grepSkipChanged}
	}
	if grepFileSnapshotChanged(info, currentInfo, bytesRead, byteTruncated) {
		return grepFileResult{bytesRead: bytesRead, byteLimit: byteTruncated, skipReason: grepSkipChanged}
	}
	probe := raw
	if len(probe) > 512 {
		probe = probe[:512]
	}
	for _, b := range probe {
		if b == 0 {
			return grepFileResult{bytesRead: bytesRead, byteLimit: byteTruncated, skipReason: grepSkipBinary}
		}
	}
	searchableRaw := raw
	if byteTruncated {
		// Never interpret an artificial aggregate-budget boundary as the end of
		// a source line. Complete earlier lines remain useful, but the partial
		// trailing line could otherwise create false anchored-regex matches.
		lastNewline := bytes.LastIndexByte(searchableRaw, '\n')
		if lastNewline < 0 {
			return grepFileResult{bytesRead: bytesRead, byteLimit: true}
		}
		searchableRaw = searchableRaw[:lastNewline]
	}
	if !utf8.Valid(searchableRaw) {
		return grepFileResult{bytesRead: bytesRead, byteLimit: byteTruncated, skipReason: grepSkipInvalidUTF8}
	}
	lines := strings.Split(string(searchableRaw), "\n")
	matches := make([]grepMatch, 0)
	for i, line := range lines {
		if re.MatchString(line) {
			if len(matches) >= remaining {
				return grepFileResult{matches: matches, bytesRead: bytesRead, matchLimit: true, byteLimit: byteTruncated}
			}
			matches = append(matches, grepMatch{Path: displayRel, Line: i + 1, Text: truncateUTF8(line, grepLineHardCapBytes)})
		}
	}
	return grepFileResult{matches: matches, bytesRead: bytesRead, byteLimit: byteTruncated}
}

func grepFileSnapshotChanged(initial, current os.FileInfo, bytesRead int64, byteLimited bool) bool {
	if initial.Size() != current.Size() || !initial.ModTime().Equal(current.ModTime()) {
		return true
	}
	return !byteLimited && bytesRead != current.Size()
}

func grepSkippedFileCount(counts map[string]int) int {
	total := 0
	for _, reason := range grepSkipReasonOrder {
		total += counts[reason]
	}
	return total
}

func formatGrepSkipCounts(counts map[string]int) string {
	parts := make([]string, 0, len(grepSkipReasonOrder))
	for _, reason := range grepSkipReasonOrder {
		if count := counts[reason]; count > 0 {
			parts = append(parts, fmt.Sprintf("%s:%d", reason, count))
		}
	}
	return strings.Join(parts, ",")
}

func truncateUTF8(value string, maxBytes int) string {
	value = strings.ToValidUTF8(value, "�")
	if maxBytes <= 0 || len(value) <= maxBytes {
		return value
	}
	const suffix = "…"
	if maxBytes <= len(suffix) {
		if maxBytes == len(suffix) {
			return suffix
		}
		return ""
	}
	end := maxBytes - len(suffix)
	for end > 0 && !utf8.ValidString(value[:end]) {
		end--
	}
	return value[:end] + suffix
}

type compiledGlobPattern struct {
	segments   []string
	statesA    []int
	statesB    []int
	marksA     []uint64
	marksB     []uint64
	generation uint64
}

type globMatchWorkBudget struct {
	remaining int64
	used      int64
}

func newGlobMatchWorkBudget(limit int64) *globMatchWorkBudget {
	if limit < 0 {
		limit = 0
	}
	return &globMatchWorkBudget{remaining: limit}
}

func (budget *globMatchWorkBudget) Consume(units int64) bool {
	if budget == nil {
		return true
	}
	if units <= 0 {
		units = 1
	}
	if units > budget.remaining {
		budget.used += budget.remaining
		budget.remaining = 0
		return false
	}
	budget.remaining -= units
	budget.used += units
	return true
}

func (budget *globMatchWorkBudget) Used() int64 {
	if budget == nil {
		return 0
	}
	return budget.used
}

func compileGlobPattern(pattern string) (compiledGlobPattern, error) {
	pattern = filepath.ToSlash(strings.TrimSpace(pattern))
	if _, err := pathpkg.Match(pattern, ""); err != nil {
		return compiledGlobPattern{}, err
	}
	segments := strings.Split(pattern, "/")
	compact := segments[:0]
	for _, segment := range segments {
		if segment == "**" {
			if len(compact) > 0 && compact[len(compact)-1] == "**" {
				continue
			}
		}
		compact = append(compact, segment)
	}
	stateCapacity := len(compact) + 1
	return compiledGlobPattern{
		segments: compact,
		statesA:  make([]int, 0, stateCapacity),
		statesB:  make([]int, 0, stateCapacity),
		marksA:   make([]uint64, stateCapacity),
		marksB:   make([]uint64, stateCapacity),
	}, nil
}

// Matches evaluates one workspace-relative path with reusable O(pattern)
// scratch. The aggregate budget belongs to the enclosing grep/glob call, so
// both the full-path and basename fallbacks draw from the same finite pool.
func (matcher *compiledGlobPattern) Matches(rel string, budget *globMatchWorkBudget) (bool, bool) {
	if matcher == nil {
		return false, false
	}
	rel = filepath.ToSlash(rel)
	pathSegments := strings.Split(rel, "/")

	currentStates := matcher.statesA[:0]
	nextStates := matcher.statesB[:0]
	currentMarks := matcher.marksA
	nextMarks := matcher.marksB
	currentGeneration := matcher.nextGeneration()
	var exhausted bool
	currentStates, exhausted = matcher.addGlobState(currentStates, currentMarks, currentGeneration, 0, budget)
	if exhausted {
		return false, true
	}

	for _, pathSegment := range pathSegments {
		nextStates = nextStates[:0]
		nextGeneration := matcher.nextGeneration()
		for _, patternIndex := range currentStates {
			if patternIndex == len(matcher.segments) {
				continue
			}
			patternSegment := matcher.segments[patternIndex]
			if patternSegment == "**" {
				if !budget.Consume(1) {
					return false, true
				}
				nextStates, exhausted = matcher.addGlobState(nextStates, nextMarks, nextGeneration, patternIndex, budget)
				if exhausted {
					return false, true
				}
				continue
			}
			if !budget.Consume(globSegmentMatchWork(patternSegment, pathSegment)) {
				return false, true
			}
			segmentMatched, _ := pathpkg.Match(patternSegment, pathSegment)
			if !segmentMatched {
				continue
			}
			nextStates, exhausted = matcher.addGlobState(nextStates, nextMarks, nextGeneration, patternIndex+1, budget)
			if exhausted {
				return false, true
			}
		}
		currentStates, nextStates = nextStates, currentStates
		currentMarks, nextMarks = nextMarks, currentMarks
		currentGeneration = nextGeneration
		if len(currentStates) == 0 {
			return false, false
		}
	}
	return currentMarks[len(matcher.segments)] == currentGeneration, false
}

func (matcher *compiledGlobPattern) nextGeneration() uint64 {
	matcher.generation++
	if matcher.generation == 0 {
		clear(matcher.marksA)
		clear(matcher.marksB)
		matcher.generation = 1
	}
	return matcher.generation
}

func (matcher *compiledGlobPattern) addGlobState(states []int, marks []uint64, generation uint64, patternIndex int, budget *globMatchWorkBudget) ([]int, bool) {
	for patternIndex <= len(matcher.segments) {
		if marks[patternIndex] != generation {
			if !budget.Consume(1) {
				return states, true
			}
			marks[patternIndex] = generation
			states = append(states, patternIndex)
		}
		if patternIndex == len(matcher.segments) || matcher.segments[patternIndex] != "**" {
			return states, false
		}
		patternIndex++
	}
	return states, false
}

func globSegmentMatchWork(patternSegment, pathSegment string) int64 {
	patternBytes := len(patternSegment)
	if patternBytes == 0 {
		patternBytes = 1
	}
	pathBytes := len(pathSegment)
	if pathBytes == 0 {
		pathBytes = 1
	}
	return int64(patternBytes) * int64(pathBytes)
}

func consumeSearchEntry(scanned *int, limit int) bool {
	if scanned == nil || limit <= 0 || *scanned >= limit {
		return false
	}
	(*scanned)++
	return true
}

func validateSearchPattern(field, value string) string {
	if !utf8.ValidString(value) {
		return field + " must be valid UTF-8"
	}
	if len(value) > searchPatternHardCap {
		return fmt.Sprintf("%s exceeds the %d-byte limit", field, searchPatternHardCap)
	}
	return ""
}

func boundedSearchMetadata(value string) string {
	return truncateUTF8(value, searchPatternHardCap)
}

func boundedSearchOutput(value string) string {
	value = strings.ToValidUTF8(value, "�")
	if len(value) <= searchOutputHardCap {
		return value
	}
	const suffix = "\n…(truncated)"
	return truncateUTF8(value, searchOutputHardCap-len(suffix)) + suffix
}

func formatBoundedSearchResponse(lines []string, scanLimit string, header func(rendered int, scanLimit string, outputTruncated bool) string) (string, int, bool) {
	renderedLines := make([]string, 0, len(lines))
	bodyBytes := 0
	for _, line := range lines {
		line = strings.ToValidUTF8(line, "�")
		candidateHeader := header(len(renderedLines)+1, scanLimit, false)
		if len(candidateHeader)+1+bodyBytes+len(line) > searchOutputHardCap {
			break
		}
		renderedLines = append(renderedLines, line)
		bodyBytes += len(line)
	}

	outputTruncated := len(renderedLines) < len(lines)
	for {
		finalHeader := strings.ToValidUTF8(header(len(renderedLines), scanLimit, outputTruncated), "�")
		if len(finalHeader)+1+bodyBytes <= searchOutputHardCap {
			var result strings.Builder
			result.Grow(len(finalHeader) + 1 + bodyBytes)
			result.WriteString(finalHeader)
			result.WriteByte('\n')
			for _, line := range renderedLines {
				result.WriteString(line)
			}
			return boundedSearchOutput(result.String()), len(renderedLines), outputTruncated
		}
		if len(renderedLines) == 0 {
			return boundedSearchOutput(finalHeader), 0, true
		}
		last := len(renderedLines) - 1
		bodyBytes -= len(renderedLines[last])
		renderedLines = renderedLines[:last]
		outputTruncated = true
	}
}

func parseStructuredPatch(patchText string) ([]patchOperation, string) {
	lines := strings.SplitAfter(patchText, "\n")
	var ops []patchOperation
	var current *patchOperation
	seenBegin := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		switch {
		case trimmed == "":
			if current != nil {
				current.Lines = append(current.Lines, line)
			}
		case trimmed == "*** Begin Patch":
			seenBegin = true
		case trimmed == "*** End Patch":
			if !seenBegin {
				return nil, "apply_patch: patch must start with *** Begin Patch"
			}
			if current != nil {
				ops = append(ops, *current)
				current = nil
			}
			return ops, ""
		case strings.HasPrefix(trimmed, "*** Add File: "):
			if !seenBegin {
				return nil, "apply_patch: patch must start with *** Begin Patch"
			}
			if current != nil {
				ops = append(ops, *current)
			}
			current = &patchOperation{Kind: "add", Path: strings.TrimSpace(strings.TrimPrefix(trimmed, "*** Add File: "))}
		case strings.HasPrefix(trimmed, "*** Update File: "):
			if !seenBegin {
				return nil, "apply_patch: patch must start with *** Begin Patch"
			}
			if current != nil {
				ops = append(ops, *current)
			}
			current = &patchOperation{Kind: "update", Path: strings.TrimSpace(strings.TrimPrefix(trimmed, "*** Update File: "))}
		case strings.HasPrefix(trimmed, "*** Delete File: "):
			if !seenBegin {
				return nil, "apply_patch: patch must start with *** Begin Patch"
			}
			if current != nil {
				ops = append(ops, *current)
			}
			ops = append(ops, patchOperation{Kind: "delete", Path: strings.TrimSpace(strings.TrimPrefix(trimmed, "*** Delete File: "))})
			current = nil
		default:
			if !seenBegin {
				return nil, "apply_patch: patch must start with *** Begin Patch"
			}
			if current == nil {
				if strings.HasPrefix(trimmed, "***") {
					return nil, fmt.Sprintf("apply_patch: unsupported patch directive %q", trimmed)
				}
				continue
			}
			current.Lines = append(current.Lines, line)
		}
	}
	return nil, "apply_patch: patch missing *** End Patch"
}

func validatePatchOperationPath(op patchOperation) string {
	if strings.TrimSpace(op.Path) == "" {
		return fmt.Sprintf("apply_patch: %s file path is required", op.Kind)
	}
	return ""
}

func readPatchTargetFile(fsys *workspacefs.FS, rel, path string) ([]byte, string) {
	info, _, err := fsys.Stat(rel)
	if err != nil {
		return nil, fmt.Sprintf("apply_patch: %v", err)
	}
	if info.IsDir() {
		return nil, fmt.Sprintf("apply_patch: %q is a directory", path)
	}
	if info.Size() > fileEditHardCapBytes {
		return nil, fmt.Sprintf("apply_patch: %q is too large (%d bytes > %d)", path, info.Size(), fileEditHardCapBytes)
	}
	raw, _, err := fsys.ReadFile(rel)
	if err != nil {
		return nil, fmt.Sprintf("apply_patch: %v", err)
	}
	return raw, ""
}

func preparePatchOperation(fsys *workspacefs.FS, rel string, op patchOperation) (before, after string, beforeExists bool, errMsg string) {
	switch op.Kind {
	case "add":
		if _, _, err := fsys.Stat(rel); err == nil {
			return "", "", false, fmt.Sprintf("apply_patch: %q already exists", op.Path)
		} else if !os.IsNotExist(err) {
			return "", "", false, fmt.Sprintf("apply_patch: %v", err)
		}
		return "", patchAddedContent(op.Lines), false, ""
	case "delete":
		raw, errMsg := readPatchTargetFile(fsys, rel, op.Path)
		if errMsg != "" {
			return "", "", false, errMsg
		}
		return string(raw), "", true, ""
	case "update":
		raw, errMsg := readPatchTargetFile(fsys, rel, op.Path)
		if errMsg != "" {
			return "", "", false, errMsg
		}
		next, errMsg := applyPatchUpdate(string(raw), op.Lines)
		if errMsg != "" {
			return "", "", false, fmt.Sprintf("apply_patch: %s: %s", op.Path, errMsg)
		}
		if next == string(raw) {
			return "", "", false, fmt.Sprintf("apply_patch: %s: patch produced no change", op.Path)
		}
		return string(raw), next, true, ""
	default:
		return "", "", false, fmt.Sprintf("apply_patch: unsupported operation %q", op.Kind)
	}
}

func patchAddedContent(lines []string) string {
	var b strings.Builder
	for _, line := range lines {
		if strings.HasPrefix(line, "+") {
			b.WriteString(line[1:])
		}
	}
	return b.String()
}

func applyPatchUpdate(current string, patchLines []string) (string, string) {
	orig := strings.SplitAfter(current, "\n")
	if len(orig) == 1 && orig[0] == "" {
		orig = nil
	}
	pos := 0
	out := make([]string, 0, len(orig)+len(patchLines))
	consume := func(text string, keep bool) bool {
		for pos < len(orig) && orig[pos] != text {
			out = append(out, orig[pos])
			pos++
		}
		if pos >= len(orig) {
			return false
		}
		if keep {
			out = append(out, orig[pos])
		}
		pos++
		return true
	}
	for _, line := range patchLines {
		trimmed := strings.TrimSpace(line)
		if line == "" || isPatchSeparatorLine(line) || strings.HasPrefix(trimmed, "@@") || strings.HasPrefix(trimmed, `\ No newline`) {
			continue
		}
		switch line[0] {
		case ' ':
			if !consume(line[1:], true) {
				return "", fmt.Sprintf("context line not found: %q", strings.TrimSuffix(line[1:], "\n"))
			}
		case '-':
			if !consume(line[1:], false) {
				return "", fmt.Sprintf("removal line not found: %q", strings.TrimSuffix(line[1:], "\n"))
			}
		case '+':
			out = append(out, line[1:])
		default:
			return "", fmt.Sprintf("invalid update line %q", strings.TrimSuffix(line, "\n"))
		}
	}
	out = append(out, orig[pos:]...)
	return strings.Join(out, ""), ""
}

func writePatchOperation(fsys *workspacefs.FS, rel, after, kind string) error {
	switch kind {
	case "delete":
		_, err := fsys.Remove(rel)
		return err
	default:
		_, err := fsys.WriteFile(rel, []byte(after), 0o644)
		return err
	}
}

func isPatchSeparatorLine(line string) bool {
	if strings.TrimSpace(line) != "" {
		return false
	}
	switch line[0] {
	case ' ', '+', '-':
		return false
	default:
		return true
	}
}

func emitInlinePatchEvent(spec ExecutionSpec, stepID, toolCallID, toolName, operation string, artifact types.TaskArtifact, beforeExists bool, bytesWritten int, proposed bool) {
	if spec.EmitRunEvent == nil {
		return
	}
	status := artifact.Status
	if proposed {
		status = "proposed"
		bytesWritten = 0
	}
	spec.EmitRunEvent(runtimeevents.EventFilePatch.String(), map[string]any{
		"tool_call_id":    firstNonEmpty(toolCallID, stepID),
		"tool_name":       toolName,
		"kind":            "file",
		"operation":       operation,
		"path":            artifact.Path,
		"artifact_id":     artifact.ID,
		"bytes_written":   bytesWritten,
		"diff_bytes":      artifact.SizeBytes,
		"before_existed":  beforeExists,
		"artifact_status": status,
	})
}

// checkPublicHost returns an error message string if any of the
// host's resolved IPs falls in a blocked range. Empty string = safe.
//
// We resolve via net.DefaultResolver (DNS) explicitly here rather
// than relying on the http client's transport, because we want to
// inspect the IPs BEFORE the connection happens. A cleaner long-term
// solution wraps net.Dialer.Control with the same check (which also
// catches DNS rebinding) — tracked separately.
func checkPublicHost(ctx context.Context, host string) string {
	// Literal IP shortcut.
	if ip := net.ParseIP(host); ip != nil {
		if isBlockedIP(ip) {
			return fmt.Sprintf("http_request: target IP %s is private/loopback/link-local; set HECATE_TASK_HTTP_ALLOW_PRIVATE_IPS=true to permit", ip)
		}
		return ""
	}
	addrs, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return fmt.Sprintf("http_request: dns lookup failed: %v", err)
	}
	for _, a := range addrs {
		if isBlockedIP(a.IP) {
			return fmt.Sprintf("http_request: host %s resolves to a private/loopback/link-local address (%s); set HECATE_TASK_HTTP_ALLOW_PRIVATE_IPS=true to permit", host, a.IP)
		}
	}
	return ""
}

func isBlockedIP(ip net.IP) bool {
	return ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsUnspecified() ||
		ip.IsMulticast()
}

func buildHTTPRequestStep(spec ExecutionSpec, index int, startedAt time.Time, toolName, method, urlStr string, status, bytesRead int, truncated bool) types.TaskStep {
	return types.TaskStep{
		ID:       spec.NewID("step"),
		TaskID:   spec.Task.ID,
		RunID:    spec.Run.ID,
		Index:    index,
		Kind:     "tool",
		Title:    fmt.Sprintf("%s %s", method, urlStr),
		Status:   "completed",
		Phase:    "execution",
		Result:   telemetry.ResultSuccess,
		ToolName: toolName,
		Input: map[string]any{
			"method": method,
			"url":    urlStr,
		},
		OutputSummary: map[string]any{
			"status":     status,
			"bytes_read": bytesRead,
			"truncated":  truncated,
		},
		StartedAt:  startedAt,
		FinishedAt: time.Now().UTC(),
		RequestID:  spec.RequestID,
		TraceID:    spec.TraceID,
	}
}

// buildApprovalForModelCall constructs the approval record covering one
// or more gated tool calls in a model call. The reason text lists the tool
// names so the operator UI can render a clear "approve agent's use of
// shell_exec, git_exec" prompt without parsing the conversation.
func buildApprovalForModelCall(spec ExecutionSpec, gatedNames []string, when time.Time) types.TaskApproval {
	return types.TaskApproval{
		ID:        spec.NewID("approval"),
		TaskID:    spec.Task.ID,
		RunID:     spec.Run.ID,
		Kind:      "agent_loop_tool_call",
		Status:    "pending",
		Reason:    fmt.Sprintf("Agent requested tools that require approval: %s", strings.Join(gatedNames, ", ")),
		CreatedAt: when,
		RequestID: spec.RequestID,
		TraceID:   spec.TraceID,
	}
}

// buildAwaitingApprovalStep is the timeline step the run UI shows
// while paused. Carries the approval id so the operator UI can link
// the step to the approval action.
func buildAwaitingApprovalStep(spec ExecutionSpec, index, modelCall int, when time.Time, approval types.TaskApproval) types.TaskStep {
	return buildAwaitingApprovalStepForModelCallRef(spec, index, currentAgentLoopModelCallRef(spec, modelCall), when, approval)
}

func buildAwaitingApprovalStepForModelCallRef(spec ExecutionSpec, index int, modelCallRef agentLoopModelCallRef, when time.Time, approval types.TaskApproval) types.TaskStep {
	input := map[string]any{
		"reason": approval.Reason,
	}
	modelCallRef.addStepInput(spec.Run.ID, input)
	return types.TaskStep{
		ID:         spec.NewID("step"),
		TaskID:     spec.Task.ID,
		RunID:      spec.Run.ID,
		Index:      index,
		Kind:       "approval",
		Title:      modelCallRef.title(spec.Run.ID, "Awaiting approval — model call %d", "Awaiting approval — source Run model call %d"),
		Status:     "awaiting_approval",
		Phase:      "approval",
		Result:     telemetry.ResultSuccess,
		ToolName:   "builtin.agent_loop_approval",
		ApprovalID: approval.ID,
		Input:      input,
		StartedAt:  when,
		FinishedAt: when,
		RequestID:  spec.RequestID,
		TraceID:    spec.TraceID,
	}
}

// buildApprovalResumeStep records that a Run continued by dispatching pending
// calls from an already-completed model call. It is a control Step, not another
// model call: recovery does not contact the provider again.
func buildApprovalResumeStep(spec ExecutionSpec, index, modelCall int, when time.Time, msg types.Message, approved bool) types.TaskStep {
	return buildApprovalResumeStepForModelCallRef(spec, index, currentAgentLoopModelCallRef(spec, modelCall), when, msg, approved)
}

func buildApprovalResumeStepForModelCallRef(spec ExecutionSpec, index int, modelCallRef agentLoopModelCallRef, when time.Time, msg types.Message, approved bool) types.TaskStep {
	toolNames := make([]string, 0, len(msg.ToolCalls))
	for _, tc := range msg.ToolCalls {
		toolNames = append(toolNames, tc.Function.Name)
	}
	title := "Recover pending tools from source Run"
	input := map[string]any{
		"resumed":         true,
		"tool_calls":      toolNames,
		"recovered_tools": toolNames,
	}
	if approved {
		title = "Dispatch approved tools from source Run"
		delete(input, "recovered_tools")
		input["approved_tools"] = toolNames
	}
	if approved {
		title = modelCallRef.title(spec.Run.ID, "Dispatch approved tools from model call %d", "Dispatch approved tools from source Run model call %d")
	} else {
		title = modelCallRef.title(spec.Run.ID, "Recover pending tools from model call %d", "Recover pending tools from source Run model call %d")
	}
	modelCallRef.addStepInput(spec.Run.ID, input)
	return types.TaskStep{
		ID:         spec.NewID("step"),
		TaskID:     spec.Task.ID,
		RunID:      spec.Run.ID,
		Index:      index,
		Kind:       "control",
		Title:      title,
		Status:     "completed",
		Phase:      "execution",
		Result:     telemetry.ResultSuccess,
		ToolName:   "builtin.agent_loop_resume",
		Input:      input,
		StartedAt:  when,
		FinishedAt: when,
		RequestID:  spec.RequestID,
		TraceID:    spec.TraceID,
	}
}

// resultFromStatus maps an executor's status string ("completed",
// "failed", etc.) to the telemetry result vocabulary
// ("success" / "error"). The telemetry package itself only knows
// success / denied / error, so we collapse the executor's richer
// status set into those buckets for the agent-loop step output.
func resultFromStatus(status string) string {
	switch status {
	case "completed":
		return telemetry.ResultSuccess
	case "failed", "cancelled":
		return telemetry.ResultError
	}
	return telemetry.ResultError
}

func finishReason(resp *types.ChatResponse) string {
	if resp == nil || len(resp.Choices) == 0 {
		return ""
	}
	return resp.Choices[0].FinishReason
}
