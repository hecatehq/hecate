package agentadapters

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"path/filepath"
	"strings"

	acp "github.com/coder/acp-go-sdk"
	v2 "github.com/hecatehq/acp-adapter-kit/acp/v2"
)

const approvalOperationMeta = "hecate/approval-operation"

// ApprovalOperation is the allowlisted context for a single pending v2
// approval. The command field comes only from a typed command subject.
// Provider raw input and metadata must never be treated as display fields.
type ApprovalOperation struct {
	Description    string `json:"description,omitempty"`
	Command        string `json:"command,omitempty"`
	Cwd            string `json:"cwd,omitempty"`
	ToolTitle      string `json:"tool_title,omitempty"`
	ToolCallID     string `json:"tool_call_id,omitempty"`
	TerminalID     string `json:"terminal_id,omitempty"`
	ChildSessionID string `json:"child_session_id,omitempty"`
}

// PendingOperation reads the projection after typed private-input redaction.
// It is only for the authenticated single-approval read, never list or SSE.
func (a Approval) PendingOperation() *ApprovalOperation {
	if a.Status != ApprovalStatusPending || len(a.ScopeChoices) != 1 || a.ScopeChoices[0] != ApprovalScopeOnce {
		return nil
	}
	var payload struct {
		Meta map[string]json.RawMessage `json:"_meta"`
	}
	var op ApprovalOperation
	if json.Unmarshal(a.ACPPayload, &payload) != nil || json.Unmarshal(payload.Meta[approvalOperationMeta], &op) != nil || op == (ApprovalOperation{}) {
		return nil
	}
	return &op
}

func (c *acpV2Connection) permission(ctx context.Context, raw json.RawMessage) (any, *acp.RequestError) {
	var p struct {
		SessionID   string                `json:"sessionId"`
		Title       string                `json:"title"`
		Description *string               `json:"description"`
		Subject     json.RawMessage       `json:"subject"`
		Options     []v2.PermissionOption `json:"options"`
	}
	if json.Unmarshal(raw, &p) != nil || len(p.Options) == 0 {
		return nil, acp.NewInvalidParams(nil)
	}
	cancelled := map[string]any{"outcome": map[string]string{"outcome": "cancelled"}}
	c.mu.Lock()
	view := c.views[p.SessionID]
	unavailable := view == nil || view.replaying || view.startSync || view.dormant || c.disconnected
	childTitle := ""
	if view != nil && view.parent != "" {
		childTitle = firstNonEmpty(view.title, "Subagent")
	}
	c.mu.Unlock()
	if unavailable || strings.TrimSpace(p.Title) == "" || c.client.coordinator == nil || ctx.Err() != nil {
		return cancelled, nil
	}
	seen := map[string]bool{}
	options := make([]v2.PermissionOption, 0, len(p.Options))
	for _, opt := range p.Options {
		if !validV2ID(opt.OptionID) || strings.TrimSpace(opt.Name) == "" || seen[opt.OptionID] {
			return cancelled, nil
		}
		seen[opt.OptionID] = true
		if opt.Kind == "allow_once" || opt.Kind == "reject_once" {
			opt.Meta = nil
			options = append(options, opt)
		}
	}
	if len(options) == 0 {
		return cancelled, nil
	}
	p.Options = options
	title := p.Title
	var op ApprovalOperation
	if p.Description != nil {
		op.Description = *p.Description
	}
	if childTitle != "" {
		title = childTitle + " · " + p.Title
		op.ChildSessionID = p.SessionID
	}
	tool := map[string]any{"toolCallId": "permission-" + rand.Text(), "title": title, "kind": "other"}
	subject := v2Fields(p.Subject)
	switch v2String(subject["type"]) {
	case "tool_call":
		fields := v2Fields(subject["toolCall"])
		id := v2String(fields["toolCallId"])
		if id == "" || c.projectUpdate(ctx, p.SessionID, mergeV2ToolSubject(fields)) != nil {
			return cancelled, nil
		}
		c.mu.Lock()
		stored := c.tools[p.SessionID+"\x00"+id]
		op.ToolCallID = id
		op.ToolTitle = firstNonEmpty(v2String(stored["title"]), v2String(stored["name"]))
		for _, k := range []string{"toolCallId", "kind", "rawInput", "locations"} {
			if value, ok := stored[k]; ok {
				tool[k] = value
			}
		}
		tool["content"] = c.projectToolContentLocked(stored["content"])
		c.mu.Unlock()
	case "command":
		cmd, cwd := v2String(subject["command"]), v2String(subject["cwd"])
		if strings.TrimSpace(cmd) == "" || !filepath.IsAbs(cwd) || strings.ContainsRune(cmd, 0) || strings.ContainsRune(cwd, 0) {
			return cancelled, nil
		}
		args := map[string]string{"command": cmd, "cwd": cwd}
		for _, k := range []string{"toolCallId", "terminalId"} {
			if associated := v2String(subject[k]); associated != "" {
				args[k] = associated
			}
		}
		op.Command, op.Cwd = cmd, cwd
		op.ToolCallID, op.TerminalID = args["toolCallId"], args["terminalId"]
		if op.ToolCallID != "" {
			tool["toolCallId"] = op.ToolCallID
		}
		tool["kind"] = "execute"
		tool["rawInput"] = args
	default:
		// Show an opaque subject only when an operator can make an explicit
		// decision. Never apply automatic grants to unsupported operations.
		if c.client.coordinator.Mode() != ModePrompt {
			return cancelled, nil
		}
	}
	paramsRaw, _ := json.Marshal(map[string]any{"sessionId": p.SessionID, "toolCall": tool, "options": p.Options})
	var request acp.RequestPermissionRequest
	if json.Unmarshal(paramsRaw, &request) != nil {
		return cancelled, nil
	}
	if op != (ApprovalOperation{}) {
		// Construct this envelope ourselves and pass it through exactly the
		// same stage redactor as the rest of the typed request.
		projection, err := json.Marshal(op)
		if err != nil {
			return cancelled, nil
		}
		request.Meta = acp.Meta{approvalOperationMeta: projection}
	}
	response, err := c.client.requestPermission(ctx, request, true)
	if err != nil || ctx.Err() != nil {
		return cancelled, nil
	}
	return response, nil
}
func mergeV2ToolSubject(fields map[string]json.RawMessage) map[string]json.RawMessage {
	out := make(map[string]json.RawMessage, len(fields))
	for k, v := range fields {
		out[k] = v
	}
	out["sessionUpdate"] = json.RawMessage(`"tool_call_update"`)
	return out
}
