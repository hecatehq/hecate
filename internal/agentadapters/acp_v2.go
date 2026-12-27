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
)

// Experimental protocol selection is restricted to owned embedded adapters.
// Third-party agents continue to use their stable SDK contract.
func useACPV2(adapter Adapter) bool {
	return os.Getenv("HECATE_EXPERIMENTAL_ACP_V2") == "1" && adapterUsesEmbeddedServer(adapter) && (adapter.ID == "codex" || adapter.ID == "claude_code")
}

type v2PromptWait struct {
	done                       chan struct{}
	ack                        string
	started, unknown, finished bool
	reason                     string
	failure                    *acp.RequestError
}
type acpV2Connection struct {
	conn            *acp.Connection
	client          *acpChatClient
	stopPeer        func()
	mu              sync.Mutex
	prompts         map[string]*v2PromptWait
	tools           map[string]map[string]json.RawMessage
	terminals       map[string]*v2TerminalView
	caps            v2AgentCapabilities
	authState       string
	views           map[string]*v2SessionView
	setupMu         sync.Mutex
	updateMu        sync.Mutex
	creating        bool
	earlyUpdates    []json.RawMessage
	earlyBytes      int
	catalogMu       sync.Mutex
	catalogRevision uint64
	routes          map[v2Scope]*v2ActivityRoute
	deliveryMu      sync.Mutex
	disconnected    bool
}

func newACPV2Connection(client *acpChatClient, input io.Writer, output io.Reader, logger *slog.Logger, stopPeer func()) *acpV2Connection {
	c := &acpV2Connection{views: map[string]*v2SessionView{}, client: client, stopPeer: stopPeer, prompts: map[string]*v2PromptWait{}, tools: map[string]map[string]json.RawMessage{}, terminals: map[string]*v2TerminalView{}}
	gate := newACPProtocolReaderGate(output)
	c.conn = acp.NewConnection(c.handle, input, gate)
	c.conn.SetLogger(newACPStructuralDiagnosticLogger(logger))
	gate.release()
	go func() { <-c.conn.Done(); c.disconnectV2() }()
	return c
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
	if c.isChild(v2String(fields["sessionId"])) {
		return acp.SetSessionConfigOptionResponse{}, errors.New("cannot configure a child session")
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

func (c *acpV2Connection) Cancel(ctx context.Context, p acp.CancelNotification) error {
	c.mu.Lock()
	view := c.views[string(p.SessionId)]
	allowed := view != nil && !c.disconnected && !view.resuming && !view.replaying &&
		(view.parent == "" || c.allowsStopLocked(v2Scope{view.parent, "subagent", string(p.SessionId)}))
	c.mu.Unlock()
	if !allowed {
		return errors.New("child session is not cancellable")
	}
	return c.conn.SendNotification(ctx, "session/cancel", p)
}

func (c *acpV2Connection) Prompt(ctx context.Context, p acp.PromptRequest) (acp.PromptResponse, error) {
	id := string(p.SessionId)
	if err := ctx.Err(); err != nil {
		return acp.PromptResponse{}, err
	}
	if turn := c.client.currentTurn(); turn != nil {
		turn.setTerminalOutputLookup(func(terminalID string) (string, bool) { return c.terminalPreview(id, terminalID) })
	}
	wait := &v2PromptWait{done: make(chan struct{})}
	c.mu.Lock()
	if v := c.views[id]; c.disconnected || v == nil || v.parent != "" || v.resuming {
		c.mu.Unlock()
		return acp.PromptResponse{}, errors.New("ACP prompt requires an active root session")
	}
	if c.prompts[id] != nil {
		c.mu.Unlock()
		return acp.PromptResponse{}, errors.New("ACP v2 prompt already active")
	}
	c.prompts[id] = wait
	c.views[id].startPrompt()
	c.mu.Unlock()
	defer func() { c.mu.Lock(); delete(c.prompts, id); c.mu.Unlock() }()
	// Insertion and foreground completion are separate. A cancellation racing the
	// insertion response still needs a session cancel and a drained idle boundary.
	receipt, err := acp.SendRequest[json.RawMessage](c.conn, ctx, "session/prompt", map[string]any{
		"sessionId": id, "prompt": p.Prompt, "idempotencyKey": rand.Text(),
	})
	var rejection *acp.RequestError
	if err != nil && ctx.Err() == nil && errors.As(err, &rejection) && rejection.Code != -32603 {
		// A protocol rejection before insertion leaves no accepted work to cancel.
		return acp.PromptResponse{}, err
	}
	if err == nil {
		messageID := v2String(v2Fields(receipt)["messageId"])
		if messageID == "" {
			err = errV2OutcomeUnknown
		} else {
			select {
			case <-wait.done:
				if wait.unknown || wait.ack != messageID {
					err = errV2OutcomeUnknown
					break
				}
				if wait.failure != nil {
					return acp.PromptResponse{}, wait.failure
				}
				return acp.PromptResponse{StopReason: acp.StopReason(wait.reason)}, nil
			case <-ctx.Done():
				err = ctx.Err()
			case <-c.conn.Done():
				err = errV2OutcomeUnknown
			}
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
			err = errV2OutcomeUnknown
		case <-timer.C:
			err = errV2OutcomeUnknown
		}
		if (ctx.Err() == nil || errors.Is(err, errV2OutcomeUnknown)) && c.stopPeer != nil {
			c.stopPeer()
		}
		if ctx.Err() != nil {
			err = ctx.Err()
		} else {
			// A dropped transport cannot prove non-insertion. Never route
			// this outcome through missing-session retry classification.
			err = errV2OutcomeUnknown
		}
		return acp.PromptResponse{}, err
	}
	return acp.PromptResponse{}, errors.New("ACP v2 prompt did not finish")
}

func (c *acpV2Connection) handle(ctx context.Context, method string, raw json.RawMessage) (any, *acp.RequestError) {
	switch method {
	case "auth/status_update":
		c.recordAuth(raw)
		return nil, nil
	case "session/update":
		c.updateMu.Lock()
		defer c.updateMu.Unlock()
		if err := c.receiveUpdate(ctx, raw); err != nil {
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
	if (kind == "available_commands_update" || kind == "config_option_update") && c.isChild(sessionID) {
		return nil
	}
	switch kind {
	case "user_message", "user_message_chunk":
		c.mu.Lock()
		if wait := c.prompts[sessionID]; wait != nil && !wait.finished && wait.ack == "" {
			wait.ack = v2String(update["messageId"])
		}
		c.mu.Unlock()
		return nil
	case "subagent_update":
		return c.announceChild(sessionID, update)
	case "session_info_update":
		c.mu.Lock()
		if raw, ok := update["title"]; ok {
			c.viewLocked(sessionID).conversationTitle = v2String(raw)
		}
		c.mu.Unlock()
		return nil
	case "terminal_update", "terminal_output_chunk":
		return c.projectTerminal(ctx, sessionID, update)
	case "available_commands_update":
		return c.publishCommands(ctx, sessionID, update["availableCommands"], nil)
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
	case "agent_message", "agent_message_chunk", "agent_thought", "agent_thought_chunk", "session_message", "session_message_chunk":
		return c.projectMessage(sessionID, kind, update)
	case "usage_update":
		return c.projectUsage(sessionID, update)
	case "plan_update", "plan_removed", "notice", "compaction_update", "compaction_summary_chunk":
		return c.projectActivity(sessionID, kind, update)
	case "tool_call_update", "tool_call_content_chunk":
		return c.projectTool(sessionID, update)
	}
	return nil
}

func isV2SupportMarker(raw json.RawMessage) bool {
	var marker map[string]json.RawMessage
	return json.Unmarshal(raw, &marker) == nil && marker != nil
}

type v2TerminalView struct {
	command, cwd, signal string
	size                 *struct{ Cols, Rows uint16 }
	meta                 json.RawMessage
	output               []byte
	exited, cancellable  bool
	exitCode             *int64
}

func (c *acpV2Connection) projectTerminal(ctx context.Context, sessionID string, update map[string]json.RawMessage) error {
	var id, kind string
	if json.Unmarshal(update["terminalId"], &id) != nil || !validV2ID(id) {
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
	terminal.meta = patchV2Meta(terminal.meta, update["_meta"])
	if raw, ok := update["size"]; ok {
		var size *struct{ Cols, Rows uint16 }
		if json.Unmarshal(raw, &size) != nil || (size != nil && (size.Cols == 0 || size.Rows == 0)) {
			c.mu.Unlock()
			return errors.New("invalid ACP terminal dimensions")
		}
		terminal.size = size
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
		terminal.signal = ""
		if terminal.exited {
			var exit struct {
				Code   *int64 `json:"exitCode"`
				Signal string `json:"signal"`
			}
			_ = json.Unmarshal(raw, &exit)
			terminal.exitCode = exit.Code
			terminal.signal = exit.Signal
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
		if terminal.signal != "" || (terminal.exitCode != nil && *terminal.exitCode != 0) {
			status = "failed"
		}
	}
	var detail []string
	if terminal.size != nil {
		detail = append(detail, fmt.Sprintf("%d×%d", terminal.size.Cols, terminal.size.Rows))
	}
	if terminal.exitCode != nil {
		detail = append(detail, fmt.Sprintf("exit %d", *terminal.exitCode))
	}
	if terminal.signal != "" {
		detail = append(detail, "signal "+v2DisplayBytes([]byte(terminal.signal)))
	}
	activity := terminalActivity(id, v2DisplayBytes([]byte(terminal.command)), v2DisplayBytes([]byte(terminal.cwd)), status, strings.Join(detail, " · "), v2DisplayBytes(terminal.output))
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
	c.emitScopedActivity(v2Scope{sessionID, "terminal", id}, activity)
	for _, tool := range referring {
		if err := c.projectUpdate(ctx, sessionID, tool); err != nil {
			return err
		}
	}
	return nil
}
func (c *acpV2Connection) CancelTerminal(ctx context.Context, sessionID, terminalID string) error {
	c.mu.Lock()
	valid := c.allowsStopLocked(v2Scope{sessionID, "terminal", terminalID})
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
