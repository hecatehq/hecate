package orchestrator

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/taskworkflow"
	"github.com/hecatehq/hecate/pkg/types"
)

type agentLoopConversation struct {
	artifactID           string
	messages             []types.Message
	deferredContinuation *types.Message
	privateAppRoute      types.AppActionRoute
}

func newAgentLoopConversation(spec ExecutionSpec) agentLoopConversation {
	messages, continuation := hydrateConversation(spec)
	return agentLoopConversation{
		artifactID:           "convo-" + spec.Run.ID,
		messages:             messages,
		deferredContinuation: continuation,
	}
}

func (c *agentLoopConversation) Messages() []types.Message {
	return c.messages
}

func (c *agentLoopConversation) ArtifactID() string {
	return c.artifactID
}

func (c *agentLoopConversation) AppendAssistant(msg types.Message) {
	c.messages = append(c.messages, msg)
}

func (c *agentLoopConversation) AppendToolResult(toolCallID, text string, toolError bool) {
	c.messages = append(c.messages, types.Message{
		Role:       "tool",
		Content:    text,
		ToolCallID: toolCallID,
		ToolError:  toolError,
	})
}

func (c *agentLoopConversation) appendPrivateAppResult(toolCallID, text string, route types.AppActionRoute) {
	c.privateAppRoute = route
	c.messages = append(c.messages, types.Message{
		Role: "tool", ToolCallID: toolCallID, Content: text, PrivateAppResult: true,
	})
}

func (c *agentLoopConversation) AppendPrivateAttachmentToolResult(toolCallID, text string, toolError bool) {
	c.messages = append(c.messages, types.Message{
		Role: "tool", ToolCallID: toolCallID, ToolError: toolError,
		ContentBlocks: []types.ContentBlock{{Type: "text", Text: text, AttachmentInput: true}},
	})
}

func (c *agentLoopConversation) HasDeferredContinuation() bool {
	return c.deferredContinuation != nil
}

func (c *agentLoopConversation) AppendDeferredContinuation() bool {
	if c.deferredContinuation == nil {
		return false
	}
	c.messages = append(c.messages, *c.deferredContinuation)
	c.deferredContinuation = nil
	return true
}

func (c *agentLoopConversation) PendingToolCallsForResume() []types.ToolCall {
	return pendingToolCallsForResume(c.messages)
}

func (c *agentLoopConversation) TailAssistantForResume() (types.Message, bool) {
	assistant, _, ok := resumableToolBatch(c.messages)
	return assistant, ok
}

func (c *agentLoopConversation) TailCompletedAssistant() (types.Message, bool) {
	if len(c.messages) == 0 {
		return types.Message{}, false
	}
	last := c.messages[len(c.messages)-1]
	if last.Role != "assistant" || len(last.ToolCalls) != 0 {
		return types.Message{}, false
	}
	return last, true
}

func (c *agentLoopConversation) UpsertArtifact(spec ExecutionSpec, modelCall int, when time.Time) (*types.TaskArtifact, error) {
	return upsertConversationArtifact(spec, c.artifactID, c.messages, modelCall, "ready", when)
}

// pendingToolCallsForResume detects both resume-after-approval and a
// partially checkpointed multi-tool batch. Tool results are matched to the
// latest assistant batch by call ID so completed calls are never replayed.
// Empty means a fresh model call is needed.
func pendingToolCallsForResume(messages []types.Message) []types.ToolCall {
	assistant, resolved, ok := resumableToolBatch(messages)
	if !ok {
		return nil
	}
	pending := make([]types.ToolCall, 0, len(assistant.ToolCalls))
	for _, call := range assistant.ToolCalls {
		if _, found := resolved[call.ID]; !found {
			pending = append(pending, call)
		}
	}
	return pending
}

func resumableToolBatch(messages []types.Message) (types.Message, map[string]struct{}, bool) {
	assistantIndex := -1
	for index := len(messages) - 1; index >= 0; index-- {
		if messages[index].Role == "assistant" {
			assistantIndex = index
			break
		}
	}
	if assistantIndex < 0 || len(messages[assistantIndex].ToolCalls) == 0 {
		return types.Message{}, nil, false
	}
	callIDs := make(map[string]struct{}, len(messages[assistantIndex].ToolCalls))
	for _, call := range messages[assistantIndex].ToolCalls {
		callIDs[call.ID] = struct{}{}
	}
	resolved := make(map[string]struct{}, len(callIDs))
	for _, message := range messages[assistantIndex+1:] {
		if message.Role != "tool" {
			return types.Message{}, nil, false
		}
		if _, found := callIDs[message.ToolCallID]; found {
			resolved[message.ToolCallID] = struct{}{}
		}
	}
	return messages[assistantIndex], resolved, true
}

// countAssistantMessages counts assistant responses in the complete saved
// conversation. On resumed Runs this includes responses inherited from prior
// Runs, so it must not be treated as a Run-local model-call count.
func countAssistantMessages(messages []types.Message) int {
	n := 0
	for _, m := range messages {
		if m.Role == "assistant" {
			n++
		}
	}
	return n
}

// truncateConversationToRunModelCall drops one Run-local assistant response
// and everything after it. A resumed Run's conversation contains inherited
// assistant responses before the responses accounted to that Run, so the
// Run-local index maps into the assistant-message suffix identified by the
// authoritative source Run count.
//
// Returns a fresh slice; the input is not modified.
func truncateConversationToRunModelCall(messages []types.Message, runModelCallCount, modelCall int) ([]types.Message, error) {
	if modelCall < 1 {
		return nil, fmt.Errorf("model call must be >= 1, got %d", modelCall)
	}
	if runModelCallCount < 1 {
		return nil, fmt.Errorf("source run has no completed model calls")
	}
	if modelCall > runModelCallCount {
		return nil, fmt.Errorf("model call %d not found: source run has %d completed model call(s)", modelCall, runModelCallCount)
	}
	totalAssistant := countAssistantMessages(messages)
	if runModelCallCount > totalAssistant {
		return nil, fmt.Errorf("source run model_call_count %d exceeds conversation assistant count %d", runModelCallCount, totalAssistant)
	}
	targetAssistant := totalAssistant - runModelCallCount + modelCall
	assistantSeen := 0
	cutIndex := -1
	for i, m := range messages {
		if m.Role != "assistant" {
			continue
		}
		assistantSeen++
		if assistantSeen == targetAssistant {
			cutIndex = i
			break
		}
	}
	if cutIndex == -1 {
		return nil, fmt.Errorf("model call %d not found in source run conversation", modelCall)
	}
	out := make([]types.Message, cutIndex)
	copy(out, messages[:cutIndex])
	return out, nil
}

// hydrateConversation returns the conversation history for this run.
// On a fresh run, it prepends the composed system prompt (from the
// runner's three-layer resolver) before the user prompt. On a resume,
// it returns the JSON-decoded prior conversation from the source
// run's persisted agent_conversation artifact — the loop continues
// exactly where it left off, preserving tool results, prior reasoning,
// AND the original system prompt (it's already in the saved message
// array; we don't re-compose).
//
// If the resume artifact is missing or malformed (corrupt JSON, edited
// out of band) we fall back to the fresh-start state. That degrades
// gracefully: the agent re-plans rather than crashing.
func hydrateConversation(spec ExecutionSpec) ([]types.Message, *types.Message) {
	if spec.ResumeCheckpoint != nil && len(spec.ResumeCheckpoint.AgentConversation) > 0 {
		var saved []types.Message
		if err := json.Unmarshal(spec.ResumeCheckpoint.AgentConversation, &saved); err == nil && len(saved) > 0 {
			if prompt := strings.TrimSpace(spec.ResumeCheckpoint.AppendUserPrompt); prompt != "" {
				if spec.InputMessage != nil {
					continuation := *spec.InputMessage
					return saved, &continuation
				}
				continuation := types.Message{Role: "user", Content: prompt}
				return saved, &continuation
			} else if spec.InputMessage != nil {
				restoreArtifactInputMessage(saved, *spec.InputMessage)
			}
			return saved, nil
		}
	}
	// Fresh run: build the prelude as
	//   1. environment system message (workspace path) — always present
	//      when there's a workspace, so the LLM uses the right cwd
	//      and absolute paths in tool calls. Without this the model
	//      reads the user prompt's mention of "/Users/foo/myrepo"
	//      and uses that path verbatim — which lands outside the
	//      sandbox (an isolated clone) and the run fails with
	//      "escapes allowed root".
	//   2. composed operator system prompt (three layers) — global /
	//      workspace CLAUDE.md|AGENTS.md / per-task. Empty
	//      when none of those layers contributed.
	//   3. user prompt.
	messages := make([]types.Message, 0, 3)
	if env := environmentSystemMessage(spec); env != "" {
		messages = append(messages, types.Message{Role: "system", Content: env})
	}
	if strings.TrimSpace(spec.SystemPrompt) != "" {
		messages = append(messages, types.Message{Role: "system", Content: spec.SystemPrompt})
	}
	if spec.InputMessage != nil {
		messages = append(messages, *spec.InputMessage)
	} else {
		messages = append(messages, types.Message{Role: "user", Content: scheduledReviewPrompt(spec.Task, spec.Run)})
	}
	return messages, nil
}

// environmentSystemMessage produces the machine-generated system
// message that grounds the LLM in its actual sandbox: where the
// workspace lives and what's enforced. This is environmental fact,
// not operator-tunable directive — kept separate from
// spec.SystemPrompt so the operator can't accidentally elide it.
//
// Tools-disabled preset tasks receive policy guidance without a workspace path
// because no tool can use it and sending an absolute local path to the provider
// would disclose unnecessary operator context. Other tasks return "" when no
// workspace path is available.
func environmentSystemMessage(spec ExecutionSpec) string {
	if agentPresetDisablesTools(spec.Task) {
		return "Tools are disabled by the resolved agent preset. Do not make tool calls. " +
			"Answer from the supplied context, and say what workspace inspection would be needed when the context is insufficient."
	}
	workspace := strings.TrimSpace(spec.Task.WorkingDirectory)
	if workspace == "" {
		workspace = strings.TrimSpace(spec.Task.SandboxAllowedRoot)
	}
	if workspace == "" {
		return ""
	}
	var b strings.Builder
	b.WriteString("Your workspace is at: ")
	b.WriteString(workspace)
	b.WriteString("\n\n")
	if taskworkflow.IsQAExecution(spec.Task, spec.Run) {
		b.WriteString("Use only the report-only inspection tools available in this workflow: `read_file`, `list_dir`, `grep`, `glob`, and `artifact_read`. ")
		b.WriteString("Workspace paths supplied to those tools must stay inside this directory. ")
		b.WriteString("Treat unavailable evidence as a limitation in the final report.")
		return b.String()
	}
	b.WriteString("Use this path (or paths under it) when calling tools. ")
	b.WriteString("`shell_exec` / `git_exec` default their working_directory to the workspace when omitted; ")
	b.WriteString("`read_file` / `list_dir` / `grep` / `glob` / `code_intelligence` / `git_diff` resolve relative paths from the workspace. ")
	b.WriteString("Before choosing code intelligence, follow the `code_intelligence` tool description's effective access for this run; when available, use its capabilities operation to verify installed providers, then fall back to `grep` when needed. ")
	b.WriteString("Tool calls that target paths outside this directory are rejected by the sandbox — ")
	b.WriteString("don't reuse paths from the user prompt verbatim if they fall outside the workspace.")
	return b.String()
}

// upsertConversationArtifact writes the current conversation snapshot
// to a stable artifact ID. Returns the artifact when it's newly
// created (or on the first call) so the caller can include it in the
// run's artifact list. Idempotent across model calls: the same ID means the
// artifact's content is replaced in place rather than appended.
func upsertConversationArtifact(spec ExecutionSpec, id string, messages []types.Message, completedModelCalls int, status string, when time.Time) (*types.TaskArtifact, error) {
	if spec.UpsertArtifact == nil {
		return nil, nil
	}
	payload, err := json.Marshal(conversationMessagesForArtifact(messages))
	if err != nil {
		// Marshal failures here are fatal — every Message field is
		// JSON-marshalable by construction; a failure would be a
		// runtime corruption we shouldn't paper over.
		return nil, fmt.Errorf("marshal agent conversation: %w", err)
	}
	description := conversationArtifactDescription(completedModelCalls)
	art := types.TaskArtifact{
		ID:          id,
		TaskID:      spec.Task.ID,
		RunID:       spec.Run.ID,
		Kind:        "agent_conversation",
		Name:        "agent-conversation.json",
		Description: description,
		MimeType:    "application/json",
		StorageKind: "inline",
		ContentText: string(payload),
		SizeBytes:   int64(len(payload)),
		Status:      status,
		CreatedAt:   when,
		RequestID:   spec.RequestID,
		TraceID:     spec.TraceID,
	}
	if err := spec.UpsertArtifact(art); err != nil {
		return nil, err
	}
	return &art, nil
}

func conversationArtifactDescription(completedModelCalls int) string {
	if completedModelCalls > 0 {
		return fmt.Sprintf("Agent loop conversation snapshot after model call %d", completedModelCalls)
	}
	return "Agent loop conversation snapshot before the first model call"
}

// conversationMessagesForArtifact removes attachment and image blocks before a task
// conversation snapshot is persisted. This avoids retaining inline bodies or
// credential-bearing remote URLs. The live executor retains the original
// blocks for subsequent model calls in the same run. Persisted checkpoints carry an
// explicit marker; same-input resumes can restore that block from the opaque
// run reference without copying private binary payloads into task artifacts.
func conversationMessagesForArtifact(messages []types.Message) []types.Message {
	result := make([]types.Message, len(messages))
	for i, message := range messages {
		result[i] = message
		if message.PrivateAppResult {
			result[i].Content = "[Private app result omitted. Read again if needed.]"
			result[i].ContentBlocks = nil
			continue
		}
		if len(message.ContentBlocks) == 0 {
			continue
		}
		blocks := make([]types.ContentBlock, 0, len(message.ContentBlocks))
		for _, block := range message.ContentBlocks {
			if block.WorkspaceSkillInput {
				blocks = append(blocks, types.ContentBlock{Type: "text", Text: "[Workspace skill instructions omitted; retained in the frozen Task input.]"})
				continue
			}
			if block.AttachmentInput && block.Image == nil {
				omission := artifactTextAttachmentOmission
				if message.Role == "tool" {
					omission = artifactAttachmentToolResultOmission
				}
				blocks = append(blocks, types.ContentBlock{Type: "text", Text: omission})
				continue
			}
			if block.Image == nil {
				blocks = append(blocks, block)
				continue
			}
			mediaType := strings.TrimSpace(block.Image.MediaType)
			if mediaType == "" {
				mediaType = "image"
			}
			blocks = append(blocks, types.ContentBlock{
				Type: "text",
				Text: artifactImageOmissionText(mediaType),
			})
		}
		result[i].ContentBlocks = blocks
	}
	return result
}

func restoreArtifactInputMessage(messages []types.Message, input types.Message) {
	for i := len(messages) - 1; i >= 0; i-- {
		message := messages[i]
		if message.Role != "user" || strings.TrimSpace(message.Content) != strings.TrimSpace(input.Content) || !hasArtifactInputOmission(message.ContentBlocks) {
			continue
		}
		messages[i] = input
		return
	}
}

const artifactTextAttachmentOmission = "[Text attachment supplied as Task input; body not retained in Task artifacts]"

func hasArtifactInputOmission(blocks []types.ContentBlock) bool {
	for _, block := range blocks {
		if block.Type == "text" && (block.Text == artifactTextAttachmentOmission || strings.HasSuffix(block.Text, " attachment supplied as Task input; binary body not retained in Task artifacts]")) {
			return true
		}
	}
	return false
}

func artifactImageOmissionText(mediaType string) string {
	return "[" + mediaType + " attachment supplied as Task input; binary body not retained in Task artifacts]"
}
