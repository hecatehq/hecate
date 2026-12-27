package agentadapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	acp "github.com/coder/acp-go-sdk"
)

var errV2OutcomeUnknown = errors.New("ACP prompt outcome is unknown. Check the session before sending the prompt again")

// All projections are scoped to a native session, including nested sessions.
// Never use a child ID as a replacement for the durable Hecate chat ID.
type v2SessionView struct {
	parent, title, description, state        string
	cancellable, replaying, resuming         bool
	replayExpected, invalidReplay, startSync bool
	dormant                                  bool
	lastAnswer                               string
	conversationTitle, stopReason, cwd       string
	meta                                     json.RawMessage
	additionalDirectories                    []string
	background                               []json.RawMessage
	messages                                 map[string]*v2MessageView
	previousMessages                         map[string]struct{}
	usage                                    map[string]json.RawMessage
	plans                                    map[string]Activity
	compactions                              map[string]v2CompactionView
}
type v2CompactionView struct {
	status, summary string
	meta            json.RawMessage
}

type v2MessageView struct {
	kind, sender, recipient string
	text                    limitedBuffer
	meta                    json.RawMessage
}

// Keep prior IDs without retaining previous turns' text. A delayed full
// snapshot for an older message must never overwrite the new answer.
func (v *v2SessionView) startPrompt() {
	if len(v.messages) > 0 && v.previousMessages == nil {
		v.previousMessages = make(map[string]struct{}, len(v.messages))
	}
	for id := range v.messages {
		v.previousMessages[id] = struct{}{}
	}
	v.messages = nil
	v.lastAnswer = ""
}

func (c *acpV2Connection) viewLocked(id string) *v2SessionView {
	if c.views == nil {
		c.views = map[string]*v2SessionView{}
	}
	if c.views[id] == nil {
		c.views[id] = &v2SessionView{}
	}
	return c.views[id]
}
func (c *acpV2Connection) isChildLocked(id string) bool {
	return c.views[id] != nil && c.views[id].parent != ""
}
func (c *acpV2Connection) isChild(id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.isChildLocked(id)
}
func (c *acpV2Connection) clearEntitiesLocked(id string) {
	c.clearOutputsLocked(id)
	delete(c.views, id)
}

func (c *acpV2Connection) clearOutputsLocked(id string) {
	prefix := id + "\x00"
	for k := range c.tools {
		if strings.HasPrefix(k, prefix) {
			delete(c.tools, k)
		}
	}
	for k := range c.terminals {
		if strings.HasPrefix(k, prefix) {
			delete(c.terminals, k)
		}
	}
}
func (c *acpV2Connection) clearChildrenLocked(id string) {
	for child, v := range c.views {
		if v.parent == id && child != id {
			c.clearChildrenLocked(child)
			c.clearEntitiesLocked(child)
		}
	}
}
func (c *acpV2Connection) forget(id string) {
	c.releaseRoutes(id)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.clearChildrenLocked(id)
	c.clearEntitiesLocked(id)
}

func (c *acpV2Connection) updateState(id string, f map[string]json.RawMessage) {
	state, reason := v2String(f["state"]), v2String(f["stopReason"])
	c.mu.Lock()
	view := c.viewLocked(id)
	view.state = state
	view.stopReason = reason
	view.background = nil
	_ = json.Unmarshal(f["background"], &view.background)
	if view.parent != "" {
		parent := view.parent
		a := view.childActivity(id)
		c.mu.Unlock()
		c.emitScopedActivity(v2Scope{parent, "subagent", id}, a)
		return
	}
	defer c.mu.Unlock()
	wait := c.prompts[id]
	if wait == nil || wait.finished || view.replaying {
		return
	}
	switch state {
	case "running", "requires_action":
		wait.started = true
		return
	case "idle":
		// Idle snapshots can also be emitted while previous background work
		// settles. Only complete a foreground cycle we actually observed.
		if !wait.started && !(reason == "cancelled" && wait.ack != "") {
			return
		}
		wait.reason = reason
		if reason == "error" {
			wait.failure = acp.NewInternalError("ACP v2 foreground work failed")
			if raw := f["error"]; isV2SupportMarker(raw) {
				var failure acp.RequestError
				if json.Unmarshal(raw, &failure) == nil && failure.Code != 0 {
					wait.failure = &failure
				}
			}
		}
	case "unknown":
		wait.unknown = true
	default:
		return
	}
	wait.finished = true
	close(wait.done)
}

func (c *acpV2Connection) announceChild(parent string, f map[string]json.RawMessage) error {
	id := v2String(f["sessionId"])
	if !validV2ID(id) || id == parent {
		return errors.New("invalid ACP child identity")
	}
	c.mu.Lock()
	if c.views[parent] == nil || (c.views[id] != nil && c.views[id].parent != parent) {
		c.mu.Unlock()
		return errors.New("unannounced parent or conflicting ACP child identity")
	}
	if c.views[id] == nil && c.views[parent].replayExpected && c.views[parent].resuming {
		v := c.viewLocked(id)
		v.replaying = true
		v.replayExpected = true
	}
	v := c.viewLocked(id)
	v.resuming = c.views[parent].resuming
	v.dormant = false
	v.parent = parent
	v.meta = patchV2Meta(v.meta, f["_meta"])
	if raw, ok := f["cwd"]; ok {
		v.cwd = v2String(raw)
	}
	if raw, ok := f["additionalDirectories"]; ok {
		v.additionalDirectories = nil
		_ = json.Unmarshal(raw, &v.additionalDirectories)
	}
	if value, ok := f["title"]; ok {
		v.title = v2String(value)
	}
	if value, ok := f["description"]; ok {
		v.description = v2String(value)
	}
	if value, ok := f["capabilities"]; ok && !c.views[parent].replaying {
		v.cancellable = isV2SupportMarker(v2Fields(value)["cancel"])
	}
	if value, ok := f["state"]; ok && !c.views[parent].replaying {
		state := v2Fields(value)
		v.state = v2String(state["state"])
		v.stopReason = v2String(state["stopReason"])
		v.background = nil
		_ = json.Unmarshal(state["background"], &v.background)
		if v.state == "" {
			v.state = "unknown"
		}
	}
	a := v.childActivity(id)
	c.mu.Unlock()
	c.emitScopedActivity(v2Scope{parent, "subagent", id}, a)
	return nil
}

func (v *v2SessionView) childActivity(id string) Activity {
	state := firstNonEmpty(v.state, "unknown")
	if state == "idle" {
		switch v.stopReason {
		case "end_turn":
			state = "completed"
		case "error":
			state = "failed"
		case "cancelled":
			state = "cancelled"
		}
	}
	return Activity{Type: "subagent", ID: "subagent:" + id, Title: firstNonEmpty(v.title, "Subagent"), Detail: capToolOutputPreview(v.description), Status: state, ReplaceToolFields: true}
}

// emitV2Activity applies historical stage aliases as well as the active
// turn's redactor. Delayed activity must not reveal a previous prompt's paths.
func (c *acpV2Connection) emitV2Activity(sessionID string, a Activity) {
	c.deliveryMu.Lock()
	defer c.deliveryMu.Unlock()
	turn := c.client.currentTurn()
	c.mu.Lock()
	if v := c.views[sessionID]; c.disconnected || v == nil || v.dormant || v.replaying {
		c.mu.Unlock()
		return
	}
	route := c.childRouteLocked(sessionID)
	a = c.labelActivityLocked(sessionID, a)
	c.mu.Unlock()
	for _, r := range c.client.promptStageRedactors(turn) {
		a = r.redactActivity(a)
	}
	if route != nil {
		if route.owner == nil {
			return
		}
		if route.owner.emit != nil {
			route.owner.emit(route.scopeID, a)
			return
		}
		if turn == nil || route.owner != turn.v2Owner {
			return
		}
	}
	if turn != nil {
		turn.emitActivity(a)
	}
}

func (c *acpV2Connection) terminalPreview(sessionID, terminalID string) (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	terminal := c.terminals[sessionID+"\x00"+terminalID]
	if terminal == nil {
		return "", false
	}
	return v2DisplayBytes(terminal.output), true
}

func v2DisplayBytes(data []byte) string {
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if r < ' ' || (r >= 0x7f && r <= 0x9f) {
			return -1
		}
		return r
	}, strings.ToValidUTF8(string(data), "�"))
}

func (c *acpV2Connection) CancelToolCall(ctx context.Context, id, toolID string) error {
	c.mu.Lock()
	allowed := c.allowsStopLocked(v2Scope{id, "tool_call", toolID})
	c.mu.Unlock()
	if !allowed {
		return errors.New("unknown, finished or non-cancellable ACP tool")
	}
	_, err := acp.SendRequest[json.RawMessage](c.conn, ctx, "tool_call/cancel", map[string]string{"sessionId": id, "toolCallId": toolID})
	return err
}
func (c *acpV2Connection) cancelChild(ctx context.Context, root, id string) error {
	c.mu.Lock()
	v := c.views[id]
	allowed := v != nil && v.parent != "" && c.rootLocked(id) == root && c.allowsStopLocked(v2Scope{v.parent, "subagent", id})
	c.mu.Unlock()
	if !allowed {
		return fmt.Errorf("unknown or non-cancellable child of ACP session")
	}
	return c.Cancel(ctx, acp.CancelNotification{SessionId: acp.SessionId(id)})
}
