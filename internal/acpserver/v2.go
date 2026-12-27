package acpserver

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	sdk "github.com/coder/acp-go-sdk"
	kitacp "github.com/hecatehq/acp-adapter-kit/acp"
	v2 "github.com/hecatehq/acp-adapter-kit/acp/v2"
	"github.com/hecatehq/acp-adapter-kit/runtimeacp"
)

func (a *Agent) checkReady() *kitacp.RPCError {
	ctx, cancel := context.WithTimeout(context.Background(), a.config.RequestTimeout)
	defer cancel()
	if err := a.runtime.EnsureReady(ctx); err != nil {
		return runtimeError("Hecate is not ready for ACP", err)
	}
	return nil
}

// V2 has a separate session index and replay log. Its task binding survives
// close/resume, but deletion only forgets that binding and the ACP history.
func (a *Agent) newV2Manager() (*v2.SessionManager, error) {
	return v2.NewSessionManager(a.runV2, v2.SessionOptions{
		CheckReady:         func() *kitacp.RPCError { return v2RuntimeError(a.checkReady()) },
		PrivateAttachments: true,
		OnDelete: func(id string) {
			a.mu.Lock()
			if s := a.sessions[id]; s != nil && s.v2 {
				delete(a.sessions, id)
			}
			a.mu.Unlock()
		},
	})
}

func (a *Agent) v2Server() *kitacp.Server {
	title := "Hecate"
	return a.v2Manager.NewImplementation(v2.Implementation{Name: "hecate", Title: &title, Version: nonEmpty(a.config.Version, "dev")})
}

// The v1 bridge uses a generic server error code that would be an auth
// challenge in v2. Keep runtime diagnostics out of retained error snapshots.
func v2RuntimeError(err *kitacp.RPCError) *kitacp.RPCError {
	if err == nil {
		return nil
	}
	return &kitacp.RPCError{Code: -32603, Message: err.Message}
}

func (a *Agent) runV2(ctx context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
	blocks := make([]runtimeacp.ContentBlock, 0, len(p.Content))
	var text strings.Builder
	flush := func() {
		if text.Len() > 0 {
			blocks = append(blocks, runtimeacp.ContentBlock{Type: "text", Text: text.String()})
			text.Reset()
		}
	}
	for _, raw := range p.Content {
		var b runtimeacp.ContentBlock
		if json.Unmarshal(raw, &b) != nil {
			return "", invalidParams(errors.New("invalid prompt block"))
		}
		if b.Type == "text" {
			text.WriteString(b.Text)
			continue
		}
		flush()
		blocks = append(blocks, b)
	}
	flush()
	prompt, err := promptText(p.Cwd, blocks)
	if err != nil {
		return "", invalidParams(err)
	}

	a.mu.Lock()
	if a.closed || ctx.Err() != nil {
		a.mu.Unlock()
		return "", nil
	}
	s := a.sessions[p.SessionID]
	if s == nil {
		s = &session{id: p.SessionID, cwd: p.Cwd, v2: true}
		a.sessions[p.SessionID] = s
	}
	a.mu.Unlock()
	if !s.v2 || s.cwd != p.Cwd {
		return "", unknownSession(p.SessionID)
	}
	s.turnMu.Lock()
	defer s.turnMu.Unlock()
	active, err := a.startTurn(ctx, s, prompt)
	if err != nil {
		if errors.Is(err, errTurnCancelled) || ctx.Err() != nil {
			return "", nil
		}
		return "", &kitacp.RPCError{Code: -32603, Message: "Unable to start Hecate task run"}
	}
	out := v2Output{ctx: ctx, turn: turn, prefix: p.MessageID}
	reason, rpcErr := a.streamTurn(out, s, active)
	if ctx.Err() != nil {
		a.cancelTurn(s, active, "ACP client cancelled the prompt")
	}
	if active.cancelled() {
		// The detached cancellation controller is bounded by CancelTimeout.
		// Wait until it confirms a terminal event or retires the binding.
		<-active.settled
	}
	return string(reason), v2RuntimeError(rpcErr)
}

type v2Output struct {
	ctx    context.Context
	turn   *v2.Turn
	prefix string
}

func (o v2Output) Context() context.Context          { return o.ctx }
func (o v2Output) text(_ string, chunk string) error { return o.turn.Text(chunk) }
func (o v2Output) waiting(wait bool) error {
	if wait {
		return o.turn.SetState("requires_action")
	}
	return o.turn.SetState("running")
}
func (o v2Output) tool(_ string, event RunEvent, updateType, status string) error {
	id := stringValue(event.Data, "tool_call_id")
	if id == "" {
		return nil
	}
	if event.Type == "tool.cancelled" {
		status = "cancelled"
	}
	call := v2.ToolCallUpdate{ToolCallID: o.prefix + "/" + boundedToolCallID(id), Status: sdk.PatchSet(status)}
	if name := stringValue(event.Data, "tool_name"); name != "" || updateType == "tool_call" {
		call.Title = sdk.PatchSet(truncateText(nonEmpty(name, "Hecate tool"), maxToolFieldBytes))
	}
	if err := o.turn.EndMessage(); err != nil {
		return err
	}
	return o.turn.ToolCall(call)
}
