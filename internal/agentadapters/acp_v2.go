package agentadapters

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"sync"
	"time"

	acp "github.com/coder/acp-go-sdk"
	v2 "github.com/hecatehq/acp-adapter-kit/acp/v2"
)

// Experimental protocol selection is restricted to owned embedded adapters.
// Third-party agents continue to use their stable SDK contract.
func useACPV2(adapter Adapter) bool {
	return os.Getenv("HECATE_EXPERIMENTAL_ACP_V2") == "1" && adapterUsesEmbeddedServer(adapter) && (adapter.ID == "codex" || adapter.ID == "claude_code")
}

type v2PromptWait struct {
	done    chan struct{}
	reason  string
	failure *acp.RequestError
}
type acpV2Connection struct {
	conn     *acp.Connection
	client   *acpChatClient
	stopPeer func()
	mu       sync.Mutex
	prompts  map[string]*v2PromptWait
	tools    map[string]map[string]json.RawMessage
}

func newACPV2Connection(client *acpChatClient, input io.Writer, output io.Reader, logger *slog.Logger, stopPeer func()) *acpV2Connection {
	c := &acpV2Connection{client: client, stopPeer: stopPeer, prompts: map[string]*v2PromptWait{}, tools: map[string]map[string]json.RawMessage{}}
	gate := newACPProtocolReaderGate(output)
	c.conn = acp.NewConnection(c.handle, input, gate)
	c.conn.SetLogger(newACPStructuralDiagnosticLogger(logger))
	gate.release()
	return c
}
func (c *acpV2Connection) Initialize(ctx context.Context, _ acp.InitializeRequest) (acp.InitializeResponse, error) {
	var response struct {
		ProtocolVersion int                        `json:"protocolVersion"`
		Info            acp.Implementation         `json:"info"`
		Capabilities    map[string]json.RawMessage `json:"capabilities"`
	}
	response, err := acp.SendRequest[struct {
		ProtocolVersion int                        `json:"protocolVersion"`
		Info            acp.Implementation         `json:"info"`
		Capabilities    map[string]json.RawMessage `json:"capabilities"`
	}](c.conn, ctx, "initialize", map[string]any{"protocolVersion": 2, "info": map[string]string{"name": "hecate", "version": "alpha"}, "capabilities": map[string]any{}})
	if err != nil {
		return acp.InitializeResponse{}, err
	}
	if response.ProtocolVersion != 2 {
		return acp.InitializeResponse{}, fmt.Errorf("experimental ACP v2 was not negotiated")
	}
	if _, ok := response.Capabilities["session"]; !ok {
		return acp.InitializeResponse{}, fmt.Errorf("ACP v2 agent lacks session support")
	}
	// The owned baseline implementation retains state only in this process.
	return acp.InitializeResponse{ProtocolVersion: 2, AgentInfo: &response.Info}, nil
}
func (c *acpV2Connection) NewSession(ctx context.Context, p acp.NewSessionRequest) (acp.NewSessionResponse, error) {
	if len(p.McpServers) != 0 {
		return acp.NewSessionResponse{}, fmt.Errorf("experimental ACP v2 does not support MCP setup")
	}
	return acp.SendRequest[acp.NewSessionResponse](c.conn, ctx, "session/new", map[string]any{"cwd": p.Cwd})
}
func (c *acpV2Connection) LoadSession(context.Context, acp.LoadSessionRequest) (acp.LoadSessionResponse, error) {
	return acp.LoadSessionResponse{}, acp.NewMethodNotFound("session/load")
}
func (c *acpV2Connection) SetSessionConfigOption(context.Context, acp.SetSessionConfigOptionRequest) (acp.SetSessionConfigOptionResponse, error) {
	return acp.SetSessionConfigOptionResponse{}, acp.NewMethodNotFound("session/set_config_option")
}
func (c *acpV2Connection) DeleteSession(context.Context, acp.DeleteSessionRequest) (acp.DeleteSessionResponse, error) {
	return acp.DeleteSessionResponse{}, acp.NewMethodNotFound("session/delete")
}
func (c *acpV2Connection) CloseSession(ctx context.Context, p acp.CloseSessionRequest) (acp.CloseSessionResponse, error) {
	return acp.SendRequest[acp.CloseSessionResponse](c.conn, ctx, "session/close", p)
}
func (c *acpV2Connection) Cancel(ctx context.Context, p acp.CancelNotification) error {
	return c.conn.SendNotification(ctx, "session/cancel", p)
}

func (c *acpV2Connection) Prompt(ctx context.Context, p acp.PromptRequest) (acp.PromptResponse, error) {
	id := string(p.SessionId)
	wait := &v2PromptWait{done: make(chan struct{})}
	c.mu.Lock()
	if c.prompts[id] != nil {
		c.mu.Unlock()
		return acp.PromptResponse{}, errors.New("ACP v2 prompt already active")
	}
	c.prompts[id] = wait
	c.mu.Unlock()
	defer func() { c.mu.Lock(); delete(c.prompts, id); c.mu.Unlock() }()
	// Insertion and foreground completion are separate. A cancellation racing the
	// insertion response still needs a session cancel and a drained idle boundary.
	_, err := acp.SendRequest[json.RawMessage](c.conn, ctx, "session/prompt", p)
	if err == nil {
		select {
		case <-wait.done:
			if wait.failure != nil {
				return acp.PromptResponse{}, wait.failure
			}
			return acp.PromptResponse{StopReason: acp.StopReason(wait.reason)}, nil
		case <-ctx.Done():
			err = ctx.Err()
		case <-c.conn.Done():
			err = errors.New("ACP v2 connection closed")
		}
	}
	if err != nil {
		cancelCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = c.Cancel(cancelCtx, acp.CancelNotification{SessionId: p.SessionId})
		cancel()
		// Closing the peer is the fallback drain boundary. It retains Hecate's
		// process-tree cleanup before prompt-scoped input files can be removed.
		timer := time.NewTimer(5 * time.Second)
		defer timer.Stop()
		select {
		case <-wait.done:
		case <-c.conn.Done():
			if c.stopPeer != nil {
				c.stopPeer()
			}
		case <-timer.C:
			if c.stopPeer != nil {
				c.stopPeer()
			}
		}
		if ctx.Err() != nil {
			err = ctx.Err()
		}
		return acp.PromptResponse{}, err
	}
	return acp.PromptResponse{}, errors.New("ACP v2 prompt did not finish")
}

func (c *acpV2Connection) handle(ctx context.Context, method string, raw json.RawMessage) (any, *acp.RequestError) {
	switch method {
	case "session/update":
		var p struct {
			SessionID string                     `json:"sessionId"`
			Update    map[string]json.RawMessage `json:"update"`
		}
		if json.Unmarshal(raw, &p) != nil {
			return nil, acp.NewInvalidParams(nil)
		}
		var kind string
		_ = json.Unmarshal(p.Update["sessionUpdate"], &kind)
		if kind == "state_update" {
			var state, reason string
			_ = json.Unmarshal(p.Update["state"], &state)
			_ = json.Unmarshal(p.Update["stopReason"], &reason)
			if state == "idle" {
				c.mu.Lock()
				if wait := c.prompts[p.SessionID]; wait != nil {
					select {
					case <-wait.done:
					default:
						wait.reason = reason
						if reason == "error" {
							wait.failure = acp.NewInternalError("ACP v2 foreground work failed")
						}
						if len(p.Update["error"]) != 0 {
							var failure acp.RequestError
							if string(p.Update["error"]) != "null" && json.Unmarshal(p.Update["error"], &failure) == nil {
								wait.failure = &failure
							}
						}
						close(wait.done)
					}
				}
				c.mu.Unlock()
			}
			return nil, nil
		}
		if err := c.projectUpdate(ctx, p.SessionID, p.Update); err != nil {
			return nil, acp.NewInvalidParams(nil)
		}
		return nil, nil
	case "session/request_permission":
		return c.permission(ctx, raw)
	default:
		return nil, acp.NewMethodNotFound(method)
	}
}

func (c *acpV2Connection) projectUpdate(ctx context.Context, sessionID string, update map[string]json.RawMessage) error {
	var kind string
	_ = json.Unmarshal(update["sessionUpdate"], &kind)
	switch kind {
	case "agent_message_chunk":
		raw, _ := json.Marshal(map[string]any{"sessionId": sessionID, "update": update})
		var notification acp.SessionNotification
		if err := json.Unmarshal(raw, &notification); err != nil {
			return err
		}
		return c.client.SessionUpdate(ctx, notification)
	case "tool_call_update", "tool_call_content_chunk":
		var id string
		if json.Unmarshal(update["toolCallId"], &id) != nil {
			return errors.New("tool ID required")
		}
		key := sessionID + "\x00" + id
		c.mu.Lock()
		fields := c.tools[key]
		if fields == nil {
			fields = map[string]json.RawMessage{"toolCallId": update["toolCallId"], "title": json.RawMessage(`"Tool"`), "kind": json.RawMessage(`"other"`), "status": json.RawMessage(`"pending"`), "content": json.RawMessage(`[]`), "locations": json.RawMessage(`[]`), "rawInput": json.RawMessage(`null`), "rawOutput": json.RawMessage(`null`)}
			c.tools[key] = fields
		}
		if kind == "tool_call_content_chunk" {
			var content []json.RawMessage
			_ = json.Unmarshal(fields["content"], &content)
			content = append(content, update["content"])
			fields["content"], _ = json.Marshal(content)
		} else {
			for k, v := range update {
				if k == "sessionUpdate" || k == "_meta" || k == "capabilities" {
					continue
				}
				if string(v) == "null" {
					switch k {
					case "kind":
						v = json.RawMessage(`"other"`)
					case "status":
						v = json.RawMessage(`"pending"`)
					case "title":
						v = json.RawMessage(`"Tool"`)
					case "content", "locations":
						v = json.RawMessage(`[]`)
					}
				}
				fields[k] = v
			}
		}
		// The operator projection is a full v1 ToolCall. Resolve v2 patches first;
		// passing v2 null patches directly to the v1 SDK would lose explicit clears.
		projected := make(map[string]json.RawMessage, len(fields))
		for k, v := range fields {
			projected[k] = v
		}
		projected["sessionUpdate"] = json.RawMessage(`"tool_call_update"`)
		// Display content variants that do not exist in v1 are preserved by the v2
		// session manager, while this operator view projects supported content only.
		var items []json.RawMessage
		_ = json.Unmarshal(fields["content"], &items)
		visible := []json.RawMessage{}
		for _, item := range items {
			var block struct {
				Type string `json:"type"`
			}
			_ = json.Unmarshal(item, &block)
			if block.Type == "content" {
				visible = append(visible, item)
			}
		}
		projected["content"], _ = json.Marshal(visible)
		raw, _ := json.Marshal(map[string]any{"sessionId": sessionID, "update": projected})
		c.mu.Unlock()
		var notification acp.SessionNotification
		if err := json.Unmarshal(raw, &notification); err != nil {
			return err
		}
		return c.client.SessionUpdate(ctx, notification)
	}
	return nil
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
	// Keep v2's prompt title separate from tool metadata in the approval view.
	tool := map[string]any{"toolCallId": "permission-" + rand.Text(), "title": p.Title, "kind": "other"}
	if len(p.Subject) != 0 && string(p.Subject) != "null" {
		var subject struct {
			Type     string                     `json:"type"`
			ToolCall map[string]json.RawMessage `json:"toolCall"`
		}
		if json.Unmarshal(p.Subject, &subject) != nil || subject.Type != "tool_call" {
			return cancelled, nil
		}
		if err := c.projectUpdate(ctx, p.SessionID, mergeV2ToolSubject(subject.ToolCall)); err != nil {
			return cancelled, nil
		}
		var id string
		_ = json.Unmarshal(subject.ToolCall["toolCallId"], &id)
		c.mu.Lock()
		for k, v := range c.tools[p.SessionID+"\x00"+id] {
			if k != "sessionUpdate" {
				tool[k] = v
			}
		}
		c.mu.Unlock()
		tool["title"] = p.Title
	}
	// Include the permission explanation in the existing redacted approval
	// input view without discarding the operation's original arguments.
	rawInput, _ := json.Marshal(tool["rawInput"])
	input := map[string]json.RawMessage{}
	if json.Unmarshal(rawInput, &input) != nil || input == nil {
		input = map[string]json.RawMessage{"toolInput": json.RawMessage(rawInput)}
	}
	if p.Description != nil {
		input["permissionDescription"], _ = json.Marshal(*p.Description)
	}
	tool["rawInput"] = input
	// Opaque/custom subjects decline until the operator UI can represent them.
	paramsRaw, _ := json.Marshal(map[string]any{"sessionId": p.SessionID, "toolCall": tool, "options": p.Options})
	var request acp.RequestPermissionRequest
	if json.Unmarshal(paramsRaw, &request) != nil {
		return cancelled, nil
	}
	if c.client.coordinator == nil {
		return cancelled, nil
	}
	response, err := c.client.RequestPermission(ctx, request)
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
