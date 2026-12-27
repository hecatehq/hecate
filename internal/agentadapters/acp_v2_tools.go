package agentadapters

import (
	"encoding/json"
	"errors"
	"strings"

	acp "github.com/coder/acp-go-sdk"
)

// Resolve v2's upserts into a complete, display-only activity. In particular,
// null clears a field, omission preserves it, and capabilities replace as a unit.
func (c *acpV2Connection) projectTool(sessionID string, u map[string]json.RawMessage) error {
	id := v2String(u["toolCallId"])
	if !validV2ID(id) {
		return errors.New("invalid ACP tool call ID")
	}
	key := sessionID + "\x00" + id
	c.mu.Lock()
	if c.tools == nil {
		c.tools = make(map[string]map[string]json.RawMessage)
	}
	fields := c.tools[key]
	if fields == nil {
		fields = map[string]json.RawMessage{"toolCallId": u["toolCallId"]}
		c.tools[key] = fields
	}
	if v2String(u["sessionUpdate"]) == "tool_call_content_chunk" {
		var content []json.RawMessage
		_ = json.Unmarshal(fields["content"], &content)
		item := u["content"]
		if v2Fields(item) == nil {
			c.mu.Unlock()
			return errors.New("invalid ACP tool content")
		}
		// One entity's accumulated preview must stay bounded across chunks.
		if len(fields["content"])+len(item) <= 1<<20 {
			fields["content"], _ = json.Marshal(append(content, item))
		}
	} else {
		for _, k := range []string{"title", "name", "kind", "status", "content", "locations", "rawInput", "rawOutput", "capabilities"} {
			if raw, ok := u[k]; ok {
				fields[k] = raw
			}
		}
		if raw, ok := u["_meta"]; ok {
			fields["_meta"] = patchV2Meta(fields["_meta"], raw)
		}
	}
	// v2 adds paused and cancelled and permits future enum values. Decode
	// the compatible content blocks without applying v1 enum validation.
	state := acp.ToolCall{ToolCallId: acp.ToolCallId(id), Title: firstNonEmpty(v2String(fields["title"]), v2String(fields["name"]), "Tool"),
		Status:   acp.ToolCallStatus(firstNonEmpty(v2String(fields["status"]), "pending")),
		Kind:     acp.ToolKind(firstNonEmpty(v2String(fields["kind"]), "other")),
		RawInput: fields["rawInput"], RawOutput: fields["rawOutput"]}
	locations := fields["locations"]
	visible := c.projectToolContentLocked(fields["content"])
	child := c.isChildLocked(sessionID)
	c.mu.Unlock()
	if len(locations) > 0 {
		if err := json.Unmarshal(locations, &state.Locations); err != nil {
			return err
		}
	}
	for _, item := range visible {
		var content acp.ToolCallContent
		if json.Unmarshal(item, &content) == nil {
			state.Content = append(state.Content, content)
		}
	}
	lookup := func(tid string) (string, bool) { return c.terminalPreview(sessionID, tid) }
	status := acpToolStatus(string(state.Status))
	a := Activity{
		ID: "tool:" + id, Type: "tool_call", Kind: string(state.Kind), Status: status, Title: state.Title,
		Detail:          toolCallDetail(state.Kind, state.Locations, state.Content, state.RawInput, lookup),
		ArtifactPreview: toolOutputPreview(state.Content, state.RawOutput, lookup), ReplaceToolFields: true,
	}
	current := c.emitScopedActivity(v2Scope{sessionID, "tool_call", id}, a)
	if !child && current != nil {
		// Message boundaries are explicit in v2. A late tool snapshot cannot
		// discard an answer just because it starts with progress-like prose.
		for _, r := range c.client.promptStageRedactors(current) {
			id = r.redactFragment(id)
			for i := range state.Locations {
				state.Locations[i].Path = r.redactFragment(state.Locations[i].Path)
			}
		}
		current.emitFileChangeActivities(id, state.Kind, status, state.Locations)
	}
	return nil
}

// References never open a file, authorize a session, or register a child.
// A structured diff can have no text patch, for example for a binary move.
func (c *acpV2Connection) projectToolContentLocked(raw json.RawMessage) []json.RawMessage {
	var items []json.RawMessage
	_ = json.Unmarshal(raw, &items)
	visible := make([]json.RawMessage, 0, len(items))
	for _, item := range items {
		f := v2Fields(item)
		var text string
		switch v2String(f["type"]) {
		case "content":
			switch v2String(v2Fields(f["content"])["type"]) {
			case "text", "image", "audio", "resource", "resource_link":
				visible = append(visible, item)
			}
		case "terminal":
			if validV2ID(v2String(f["terminalId"])) {
				visible = append(visible, item)
			}
		case "diff":
			text = v2DiffPreview(item)
		case "session":
			id := v2String(f["sessionId"])
			if validV2ID(id) {
				text = "Session reference · " + c.sessionLabelLocked(id)
			}
		}
		if text != "" {
			block, _ := json.Marshal(map[string]any{"type": "content", "content": acp.TextBlock(text)})
			visible = append(visible, block)
		}
	}
	return visible
}

func v2DiffPreview(raw json.RawMessage) string {
	var diff struct {
		Changes []struct{ Operation, Path, OldPath, FileType, MimeType string }
		Patch   *struct{ Format, Text string }
	}
	if json.Unmarshal(raw, &diff) != nil {
		return ""
	}
	lines := make([]string, 0, len(diff.Changes)+1)
	for _, change := range diff.Changes {
		path := change.Path
		switch change.Operation {
		case "move", "copy":
			path = change.OldPath + " → " + path
		case "add", "modify", "delete":
		default:
			continue
		}
		if change.FileType != "" {
			path += " · " + change.FileType
		}
		if change.MimeType != "" {
			path += " · " + change.MimeType
		}
		lines = append(lines, change.Operation+" "+path)
	}
	if p := diff.Patch; p != nil && p.Format == "git_patch" {
		lines = append(lines, p.Text)
	}
	return capToolOutputPreview(v2DisplayBytes([]byte(strings.Join(lines, "\n"))))
}

// Activity IDs pass through stores that trim display keys. Reject ambiguous
// IDs before they can acquire a live route or collide with another operation.
func validV2ID(id string) bool {
	return id != "" && strings.TrimSpace(id) == id && !strings.ContainsRune(id, 0)
}
