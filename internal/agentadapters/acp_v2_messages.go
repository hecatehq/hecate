package agentadapters

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	acp "github.com/coder/acp-go-sdk"
)

// In v2 _meta is the only object patched key by key. A null value removes
// a key, while top-level null clears the entire metadata object.
func patchV2Meta(old, delta json.RawMessage) json.RawMessage {
	if delta == nil {
		return old
	}
	if string(delta) == "null" {
		return delta
	}
	fields := v2Fields(old)
	if fields == nil {
		fields = map[string]json.RawMessage{}
	}
	for k, v := range v2Fields(delta) {
		if string(v) == "null" {
			delete(fields, k)
		} else {
			fields[k] = v
		}
	}
	result, _ := json.Marshal(fields)
	return result
}

func v2ContentText(raw json.RawMessage, chunk bool) string {
	var blocks []json.RawMessage
	if chunk {
		blocks = []json.RawMessage{raw}
	} else {
		_ = json.Unmarshal(raw, &blocks)
	}
	var text strings.Builder
	for _, block := range blocks {
		f := v2Fields(block)
		switch v2String(f["type"]) {
		case "text":
			text.WriteString(v2String(f["text"]))
		case "resource_link":
			text.WriteString(v2String(f["uri"]))
		case "image", "audio", "resource":
			text.WriteString("[attachment]")
		}
	}
	return text.String()
}

func (c *acpV2Connection) projectMessage(id, kind string, u map[string]json.RawMessage) error {
	key := v2String(u["messageId"])
	if !validV2ID(key) {
		return errors.New("missing ACP message ID")
	}
	chunk := strings.HasSuffix(kind, "_chunk")
	kind = strings.TrimSuffix(kind, "_chunk")
	turn := c.client.currentTurn()
	limit := int64(toolOutputPreviewMaxBytes)
	if kind == "agent_thought" {
		limit = thoughtMaxBytesPerBlock
	}
	if kind == "agent_message" && turn != nil {
		limit = turn.output.limit
	}
	c.mu.Lock()
	v := c.viewLocked(id)
	if _, previous := v.previousMessages[key]; previous {
		c.mu.Unlock()
		return nil
	}
	if v.messages == nil {
		v.messages = map[string]*v2MessageView{}
	}
	msg := v.messages[key]
	if msg == nil {
		msg = &v2MessageView{kind: kind}
		msg.text.limit = limit
		v.messages[key] = msg
		if kind == "agent_message" {
			v.lastAnswer = key
		}
	}
	if msg.kind != kind {
		c.mu.Unlock()
		return errors.New("ACP message ID changed kind")
	}
	if raw, ok := u["senderSessionId"]; ok {
		msg.sender = v2String(raw)
	}
	if raw, ok := u["recipientSessionId"]; ok {
		msg.recipient = v2String(raw)
	}
	msg.meta = patchV2Meta(msg.meta, u["_meta"])
	if content, ok := u["content"]; ok {
		if !chunk {
			msg.text.Buffer.Reset()
			msg.text.truncated = false
		}
		_, _ = msg.text.Write([]byte(v2ContentText(content, chunk)))
	} else if kind != "session_message" || (u["senderSessionId"] == nil && u["recipientSessionId"] == nil) {
		c.mu.Unlock()
		return nil
	}
	value := strings.ToValidUTF8(msg.text.String(), "�")
	truncated, child := msg.text.truncated, v.parent != ""
	latest := v.lastAnswer == key
	historical := v.replaying
	sender, recipient := c.sessionLabelLocked(msg.sender), c.sessionLabelLocked(msg.recipient)
	c.mu.Unlock()
	if historical || (turn == nil && !child) {
		return nil
	}
	if kind == "agent_message" && !child {
		if latest {
			turn.replaceV2Output(key, value, truncated, c.client.promptStageRedactors(turn))
		}
		return nil
	}
	a := Activity{ID: kind + ":" + key, Status: "completed", Detail: value, ReplaceToolFields: true, Remove: value == ""}
	switch kind {
	case "agent_thought":
		a.Type, a.ID, a.Title = "thinking", "thinking:"+key, "Thinking"
		if truncated {
			a.Detail += thoughtTruncationSuffix
		}
	case "session_message":
		a.Type = "session_message"
		a.Title = sender + " → " + recipient
	case "agent_message":
		a.Type, a.Title = "subagent", "Response"
	}
	c.emitV2Activity(id, a)
	return nil
}

func (c *acpV2Connection) sessionLabelLocked(id string) string {
	if v := c.views[id]; v != nil {
		if v.title != "" {
			return capToolOutputPreview(v.title)
		}
		if v.parent == "" {
			return firstNonEmpty(v.conversationTitle, "Main session")
		}
		return "Subagent"
	}
	return "Session"
}

func (t *acpTurn) replaceV2Output(id, text string, truncated bool, redactors []*acpPromptRedactor) {
	for _, r := range redactors {
		text = r.redactStream(text)
	}
	t.mu.Lock()
	t.agentMessageID = id
	t.output.Buffer.Reset()
	t.output.truncated = false
	_, _ = t.output.Write([]byte(text))
	t.output.truncated = t.output.truncated || truncated
	output := t.onOutput
	snapshot := t.output.String()
	t.mu.Unlock()
	if output != nil {
		output(snapshot)
	}
}

func (c *acpV2Connection) projectUsage(id string, fields map[string]json.RawMessage) error {
	c.mu.Lock()
	v := c.viewLocked(id)
	if v.usage == nil {
		v.usage = map[string]json.RawMessage{}
	}
	for _, k := range []string{"used", "size", "cost"} {
		if value, ok := fields[k]; ok {
			v.usage[k] = value
		}
	}
	if meta, ok := fields["_meta"]; ok {
		v.usage["_meta"] = patchV2Meta(v.usage["_meta"], meta)
	}
	raw, _ := json.Marshal(v.usage)
	current := v.parent == "" && !v.dormant && !v.replaying
	c.mu.Unlock()
	if !current {
		return nil
	}
	var usage acp.SessionUsageUpdate
	if err := json.Unmarshal(raw, &usage); err != nil {
		return err
	}
	if turn := c.client.currentTurn(); turn != nil {
		turn.recordUsage(&usage)
	}
	return nil
}

func (c *acpV2Connection) projectActivity(id, kind string, u map[string]json.RawMessage) error {
	var a Activity
	switch kind {
	case "notice":
		a = Activity{ID: "notice:" + rand.Text(), Type: "notice", Title: v2String(u["title"]), Detail: capToolOutputPreview(v2String(u["description"])), Kind: v2String(u["severity"]), Status: "completed"}
	case "plan_update", "plan_removed":
		plan := v2Fields(u["plan"])
		key := v2String(plan["planId"])
		if kind == "plan_removed" {
			key = v2String(u["planId"])
		}
		if key == "" {
			return errors.New("missing ACP plan ID")
		}
		a = Activity{ID: "plan:" + key, Type: "plan", Title: "Plan", Kind: v2String(plan["type"]), ReplaceToolFields: true, Status: "completed", Remove: kind == "plan_removed"}
		if !a.Remove {
			switch a.Kind {
			case "items":
				var entries []struct{ Content, Priority, Status string }
				if err := json.Unmarshal(plan["entries"], &entries); err != nil {
					return err
				}
				var lines []string
				for _, e := range entries {
					if e.Status == "in_progress" {
						a.Status = "running"
					} else if e.Status == "pending" && a.Status != "running" {
						a.Status = "pending"
					}
					lines = append(lines, fmt.Sprintf("[%s · %s] %s", e.Status, e.Priority, e.Content))
				}
				a.Detail = capToolOutputPreview(strings.Join(lines, "\n"))
			case "markdown":
				a.Detail = capToolOutputPreview(v2String(plan["content"]))
			default:
				return nil
			}
		}
		c.mu.Lock()
		view := c.viewLocked(id)
		if view.plans == nil {
			view.plans = map[string]Activity{}
		}
		if a.Remove {
			delete(view.plans, key)
		} else {
			view.plans[key] = a
		}
		c.mu.Unlock()
	case "compaction_update", "compaction_summary_chunk":
		key := v2String(u["compactionId"])
		if key == "" {
			return errors.New("missing ACP compaction ID")
		}
		c.mu.Lock()
		view := c.viewLocked(id)
		if view.compactions == nil {
			view.compactions = map[string]v2CompactionView{}
		}
		item := view.compactions[key]
		if raw, ok := u["summary"]; ok {
			item.summary = capToolOutputPreview(v2ContentText(raw, false))
		}
		if raw, ok := u["status"]; ok {
			item.status = acpToolStatus(v2String(raw))
		}
		if kind == "compaction_summary_chunk" {
			item.summary = capToolOutputPreview(item.summary + v2ContentText(u["content"], true))
		}
		item.meta = patchV2Meta(item.meta, u["_meta"])
		view.compactions[key] = item
		a = Activity{ID: "compaction:" + key, Type: "compaction", Title: "Context compaction", Detail: item.summary, Status: item.status, ReplaceToolFields: true}
		c.mu.Unlock()
	}
	c.emitV2Activity(id, a)
	return nil
}
