package agentadapters

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"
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
	conn      *acp.Connection
	client    *acpChatClient
	stopPeer  func()
	mu        sync.Mutex
	prompts   map[string]*v2PromptWait
	tools     map[string]map[string]json.RawMessage
	terminals map[string]*v2TerminalView
	mcpStdio  bool
	mcpHTTP   bool
}

func newACPV2Connection(client *acpChatClient, input io.Writer, output io.Reader, logger *slog.Logger, stopPeer func()) *acpV2Connection {
	c := &acpV2Connection{client: client, stopPeer: stopPeer, prompts: map[string]*v2PromptWait{}, tools: map[string]map[string]json.RawMessage{}, terminals: map[string]*v2TerminalView{}}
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
	var sessionCaps struct {
		MCP struct {
			Stdio json.RawMessage `json:"stdio"`
			HTTP  json.RawMessage `json:"http"`
		} `json:"mcp"`
	}
	_ = json.Unmarshal(response.Capabilities["session"], &sessionCaps)
	c.mcpStdio = isV2SupportMarker(sessionCaps.MCP.Stdio)
	c.mcpHTTP = isV2SupportMarker(sessionCaps.MCP.HTTP)
	// The owned implementation retains state only in this process.
	return acp.InitializeResponse{ProtocolVersion: 2, AgentInfo: &response.Info}, nil
}
func (c *acpV2Connection) NewSession(ctx context.Context, p acp.NewSessionRequest) (acp.NewSessionResponse, error) {
	raw, err := json.Marshal(p.McpServers)
	if err != nil {
		return acp.NewSessionResponse{}, err
	}
	var servers []map[string]json.RawMessage
	_ = json.Unmarshal(raw, &servers)
	for _, server := range servers {
		var kind string
		_ = json.Unmarshal(server["type"], &kind)
		if kind == "" {
			kind = "stdio"
			server["type"] = json.RawMessage(`"stdio"`)
		}
		if (kind == "stdio" && !c.mcpStdio) || (kind == "http" && !c.mcpHTTP) || (kind != "stdio" && kind != "http") {
			return acp.NewSessionResponse{}, fmt.Errorf("ACP v2 agent does not support requested MCP transport")
		}
	}
	reply, err := acp.SendRequest[json.RawMessage](c.conn, ctx, "session/new", map[string]any{"cwd": p.Cwd, "mcpServers": servers})
	if err != nil {
		return acp.NewSessionResponse{}, err
	}
	converted, err := projectV2ConfigReply(reply)
	if err != nil {
		return acp.NewSessionResponse{}, err
	}
	var response acp.NewSessionResponse
	err = json.Unmarshal(converted, &response)
	return response, err
}
func (c *acpV2Connection) LoadSession(context.Context, acp.LoadSessionRequest) (acp.LoadSessionResponse, error) {
	return acp.LoadSessionResponse{}, acp.NewMethodNotFound("session/load")
}
func (c *acpV2Connection) SetSessionConfigOption(ctx context.Context, p acp.SetSessionConfigOptionRequest) (acp.SetSessionConfigOptionResponse, error) {
	raw, err := json.Marshal(p)
	if err != nil {
		return acp.SetSessionConfigOptionResponse{}, err
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return acp.SetSessionConfigOptionResponse{}, errors.New("invalid config request")
	}
	if _, ok := fields["type"]; !ok {
		fields["type"] = json.RawMessage(`"id"`)
	}
	reply, err := acp.SendRequest[json.RawMessage](c.conn, ctx, "session/set_config_option", fields)
	if err != nil {
		return acp.SetSessionConfigOptionResponse{}, err
	}
	converted, err := projectV2ConfigReply(reply)
	if err != nil {
		return acp.SetSessionConfigOptionResponse{}, err
	}
	var response acp.SetSessionConfigOptionResponse
	err = json.Unmarshal(converted, &response)
	return response, err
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
	if turn := c.client.currentTurn(); turn != nil {
		turn.setTerminalOutputLookup(func(terminalID string) (string, bool) {
			c.mu.Lock()
			defer c.mu.Unlock()
			terminal := c.terminals[id+"\x00"+terminalID]
			if terminal == nil {
				return "", false
			}
			return strings.ToValidUTF8(string(terminal.output), "�"), true
		})
	}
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
	case "terminal_update", "terminal_output_chunk":
		return c.projectTerminal(ctx, sessionID, update)
	case "config_option_update":
		raw, _ := json.Marshal(map[string]any{"configOptions": update["configOptions"]})
		converted, err := projectV2ConfigReply(raw)
		if err != nil {
			return err
		}
		var options struct {
			Options []acp.SessionConfigOption `json:"configOptions"`
		}
		if err := json.Unmarshal(converted, &options); err != nil {
			return err
		}
		return c.client.SessionUpdate(ctx, acp.SessionNotification{SessionId: acp.SessionId(sessionID), Update: acp.SessionUpdate{ConfigOptionUpdate: &acp.SessionConfigOptionUpdate{ConfigOptions: options.Options}}})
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
			if block.Type == "content" || block.Type == "terminal" {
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

func isV2SupportMarker(raw json.RawMessage) bool {
	var marker map[string]json.RawMessage
	return json.Unmarshal(raw, &marker) == nil && marker != nil
}
func projectV2ConfigReply(raw json.RawMessage) (json.RawMessage, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, err
	}
	if value, ok := fields["configOptions"]; ok {
		var options []map[string]json.RawMessage
		if err := json.Unmarshal(value, &options); err != nil {
			return nil, err
		}
		for _, option := range options {
			option["id"] = option["configId"]
			delete(option, "configId")
		}
		if options == nil {
			options = []map[string]json.RawMessage{}
		}
		fields["configOptions"], _ = json.Marshal(options)
	}
	return json.Marshal(fields)
}

type v2TerminalView struct {
	command, cwd        string
	output              []byte
	exited, cancellable bool
	exitCode            *int64
}

func (c *acpV2Connection) projectTerminal(ctx context.Context, sessionID string, update map[string]json.RawMessage) error {
	var id, kind string
	if json.Unmarshal(update["terminalId"], &id) != nil {
		return errors.New("terminal ID required")
	}
	_ = json.Unmarshal(update["sessionUpdate"], &kind)
	var data []byte
	replace := false
	if kind == "terminal_output_chunk" {
		var encoded string
		if json.Unmarshal(update["data"], &encoded) != nil {
			return errors.New("terminal data required")
		}
		var err error
		data, err = base64.StdEncoding.Strict().DecodeString(encoded)
		if err != nil {
			return errors.New("invalid terminal output bytes")
		}
	} else if raw, ok := update["output"]; ok {
		replace = true
		if string(raw) != "null" {
			var output struct {
				Data *string `json:"data"`
			}
			if json.Unmarshal(raw, &output) != nil || output.Data == nil {
				return errors.New("terminal output requires data")
			}
			var err error
			data, err = base64.StdEncoding.Strict().DecodeString(*output.Data)
			if err != nil {
				return errors.New("invalid terminal output bytes")
			}
		}
	}
	c.mu.Lock()
	key := sessionID + "\x00" + id
	if c.terminals == nil {
		c.terminals = map[string]*v2TerminalView{}
	}
	terminal := c.terminals[key]
	if terminal == nil {
		terminal = &v2TerminalView{}
		c.terminals[key] = terminal
	}
	if raw, ok := update["command"]; ok {
		terminal.command = ""
		_ = json.Unmarshal(raw, &terminal.command)
	}
	if raw, ok := update["cwd"]; ok {
		terminal.cwd = ""
		_ = json.Unmarshal(raw, &terminal.cwd)
	}
	if raw, ok := update["exitStatus"]; ok {
		terminal.exited = string(raw) != "null"
		terminal.exitCode = nil
		if terminal.exited {
			var exit struct {
				Code *int64 `json:"exitCode"`
			}
			_ = json.Unmarshal(raw, &exit)
			terminal.exitCode = exit.Code
		}
	}
	if raw, ok := update["capabilities"]; ok {
		var caps map[string]json.RawMessage
		_ = json.Unmarshal(raw, &caps)
		terminal.cancellable = isV2SupportMarker(caps["cancel"])
	}
	if replace {
		terminal.output = nil
	}
	if len(data) >= toolOutputPreviewMaxBytes {
		terminal.output = append([]byte(nil), data[len(data)-toolOutputPreviewMaxBytes:]...)
	} else {
		overflow := len(terminal.output) + len(data) - toolOutputPreviewMaxBytes
		if overflow > 0 {
			terminal.output = append([]byte(nil), terminal.output[overflow:]...)
		}
		terminal.output = append(terminal.output, data...)
	}
	status := "running"
	if terminal.exited {
		status = "completed"
		if terminal.exitCode != nil && *terminal.exitCode != 0 {
			status = "failed"
		}
	}
	activity := terminalActivity(id, terminal.command, terminal.cwd, status, "", strings.ToValidUTF8(string(terminal.output), "�"))
	activity.ReplaceToolFields = true
	var referring []map[string]json.RawMessage
	for toolKey, tool := range c.tools {
		if !strings.HasPrefix(toolKey, sessionID+"\x00") {
			continue
		}
		var items []struct {
			Type       string `json:"type"`
			TerminalID string `json:"terminalId"`
		}
		_ = json.Unmarshal(tool["content"], &items)
		for _, item := range items {
			if item.Type == "terminal" && item.TerminalID == id {
				referring = append(referring, map[string]json.RawMessage{"sessionUpdate": json.RawMessage(`"tool_call_update"`), "toolCallId": tool["toolCallId"]})
				break
			}
		}
	}
	c.mu.Unlock()
	if turn := c.client.currentTurn(); turn != nil {
		turn.emitActivity(activity)
	}
	for _, tool := range referring {
		if err := c.projectUpdate(ctx, sessionID, tool); err != nil {
			return err
		}
	}
	return nil
}
func (c *acpV2Connection) CancelTerminal(ctx context.Context, sessionID, terminalID string) error {
	c.mu.Lock()
	terminal := c.terminals[sessionID+"\x00"+terminalID]
	valid := terminal != nil && !terminal.exited && terminal.cancellable
	c.mu.Unlock()
	if !valid {
		return errors.New("terminal is unknown, exited, or not cancellable")
	}
	_, err := acp.SendRequest[json.RawMessage](c.conn, ctx, "terminal/cancel", map[string]string{"sessionId": sessionID, "terminalId": terminalID})
	return err
}

// CancelTerminal stops an advertised agent-owned terminal in an active v2
// session. It does not expose a client-side command execution capability.
func (m *SessionManager) CancelTerminal(ctx context.Context, sessionID, terminalID string) error {
	if m == nil {
		return errors.New("agent session manager is required")
	}
	m.mu.Lock()
	session := m.sessions[sessionID]
	m.mu.Unlock()
	if session == nil {
		return ErrSessionNotActive
	}
	connection, ok := session.conn.(*acpV2Connection)
	if !ok {
		return errors.New("terminal-scoped cancellation requires ACP v2")
	}
	return connection.CancelTerminal(ctx, session.nativeID, terminalID)
}
