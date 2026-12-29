package agentadapters

import (
	"bytes"
	"strings"

	acp "github.com/coder/acp-go-sdk"
)

// Some ACP peers send only a toolCallId when asking for permission. Use
// this turn's live call, never a replayed transcript or another session.
// The reconstructed request still goes through requestPermission's private
// input redactor before the approval store or operator can see it.
func (t *acpTurn) pendingToolPermission(ref acp.ToolCallUpdate) (acp.ToolCallUpdate, bool) {
	// Never substitute stored arguments for partial or conflicting details.
	if !ref.RawInput.IsUnset() || !ref.Title.IsUnset() || !ref.Name.IsUnset() || !ref.Kind.IsUnset() ||
		!ref.Status.IsUnset() || !ref.Content.IsUnset() || !ref.Locations.IsUnset() || !ref.RawOutput.IsUnset() {
		return acp.ToolCallUpdate{}, false
	}
	id := ref.ToolCallId
	t.mu.Lock()
	defer t.mu.Unlock()
	call, ok := t.toolStateByCall[id]
	if !ok || strings.TrimSpace(string(id)) == "" || strings.TrimSpace(call.Title) == "" || !hasToolArguments(call.RawInput) ||
		(call.Status != acp.ToolCallStatusPending && call.Status != acp.ToolCallStatusInProgress) {
		return acp.ToolCallUpdate{}, false
	}
	return acp.ToolCallUpdate{
		ToolCallId: id,
		Title:      acp.PatchSet(call.Title),
		Kind:       acp.PatchSet(call.Kind),
		Status:     acp.PatchSet(call.Status),
		Locations:  acp.PatchSet(call.Locations),
		RawInput:   acp.PatchSet(call.RawInput),
	}, true
}

func hasToolArguments(raw []byte) bool {
	raw = bytes.TrimSpace(raw)
	return len(raw) != 0 && !bytes.Equal(raw, []byte("null"))
}
