package agentadapters

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"
	kitacp "github.com/hecatehq/acp-adapter-kit/acp"
	v2 "github.com/hecatehq/acp-adapter-kit/acp/v2"
	"github.com/hecatehq/hecate/internal/agentcontrols"
)

func testV2Prompt(id acp.SessionId) acp.PromptRequest {
	return acp.PromptRequest{SessionId: id, Prompt: []acp.ContentBlock{acp.TextBlock("test")}}
}

func TestACPV2SetupCatalogAuthReplayAndDelete(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var signedIn atomic.Bool
	catalogs := make(chan []agentcontrols.Command, 12)
	client := &acpChatClient{onAvailableCommands: func(cmds []agentcontrols.Command) { catalogs <- cmds }}
	opts := v2.SessionOptions{
		AdditionalDirectories: true, SystemPrompt: true,
		Auth: &v2.Authentication{
			Methods: []v2.AuthMethod{{MethodID: "fixture", Name: "Sign in"}},
			Status: func(context.Context) string {
				if signedIn.Load() {
					return "authenticated"
				}
				return "unauthenticated"
			},
			Login:  func(_ context.Context, id string) error { signedIn.Store(id == "fixture"); return nil },
			Logout: func(context.Context) error { signedIn.Store(false); return nil },
		},
		Commands: []v2.Command{{Name: "inspect", Description: "Inspect file", InputHint: "path"}},
		ConfigOptions: []v2.ConfigOption{
			{Type: "select", ConfigID: "model", Category: "model", Name: "Model", CurrentValue: json.RawMessage(`"a"`), Groups: []v2.ConfigGroup{{GroupID: "models", Name: "Models", Options: []v2.ConfigValue{{Value: "a", Name: "A"}}}}},
			{Type: "boolean", ConfigID: "safe", Name: "Safe mode", CurrentValue: json.RawMessage("false")},
		},
	}
	settings := make(chan v2.SessionSettings, 1)
	c := v2TestConnection(t, func(_ context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
		settings <- p.Settings
		if err := turn.Text("response"); err != nil {
			return "", &kitacp.RPCError{Code: -32603, Message: "send failed"}
		}
		return "", nil
	}, client, opts)
	if status, err := c.AuthStatus(ctx); err != nil || status != "unauthenticated" {
		t.Fatalf("status=%s err=%v", status, err)
	}
	if _, err := c.Authenticate(ctx, acp.AuthenticateRequest{MethodId: "unknown"}); err == nil {
		t.Fatal("unadvertised login")
	}
	if _, err := c.Authenticate(ctx, acp.AuthenticateRequest{MethodId: "fixture"}); err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	status := c.authState
	c.mu.Unlock()
	if status != "authenticated" {
		t.Fatalf("auth update=%s", status)
	}
	cwd, extra := t.TempDir(), t.TempDir()
	req := acp.NewSessionRequest{Cwd: cwd, AdditionalDirectories: []string{extra}, SystemPrompt: &acp.SystemPrompt{Mode: "override", Content: []acp.ContentBlock{acp.TextBlock("system")}}}
	if _, err := c.NewSession(ctx, req); err == nil {
		t.Fatal("unadvertised override")
	}
	req.SystemPrompt.Mode = "append"
	session, err := c.NewSession(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	id := session.SessionId
	if len(session.ConfigOptions) != 2 || session.ConfigOptions[0].Select == nil || session.ConfigOptions[0].Select.Options.Grouped == nil || session.ConfigOptions[1].Boolean == nil {
		t.Fatalf("options=%+v", session.ConfigOptions)
	}
	select {
	case cmds := <-catalogs:
		if len(cmds) != 1 || cmds[0].Name != "inspect" {
			t.Fatalf("commands=%+v", cmds)
		}
	case <-ctx.Done():
		t.Fatal("no command replacement")
	}
	options, commands, err := c.SessionOptions(ctx, acp.UnstableSessionOptionsRequest{Cwd: cwd, SessionId: &id, AdditionalDirectories: []string{extra}})
	if err != nil || len(options) != 2 || len(commands) != 1 || commands[0].Input == nil || commands[0].Input.Unstructured.Hint != "path" {
		t.Fatalf("options=%d commands=%+v error=%v", len(options), commands, err)
	}
	var change acp.SetSessionConfigOptionRequest
	raw, _ := json.Marshal(map[string]any{"sessionId": id, "configId": "safe", "type": "boolean", "value": true})
	if err := json.Unmarshal(raw, &change); err != nil {
		t.Fatal(err)
	}
	changed, err := c.SetSessionConfigOption(ctx, change)
	if err != nil || len(changed.ConfigOptions) != 2 || !changed.ConfigOptions[1].Boolean.CurrentValue {
		t.Fatalf("boolean update: %v", err)
	}
	if _, err := c.Prompt(ctx, testV2Prompt(id)); err != nil {
		t.Fatal(err)
	}
	got := <-settings
	if got.SystemPrompt == nil || got.SystemPrompt.Text != "system" || len(got.AdditionalDirectories) != 1 || got.AdditionalDirectories[0] != extra || string(got.ConfigOptions[1].CurrentValue) != "true" {
		t.Fatalf("settings=%+v", got)
	}
	if _, err := c.SetSessionTitle(ctx, acp.UnstableSetSessionTitleRequest{SessionId: id, Title: "Retained"}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.CloseSession(ctx, acp.CloseSessionRequest{SessionId: id}); err != nil {
		t.Fatal(err)
	}
	list, err := c.ListSessions(ctx, acp.ListSessionsRequest{})
	if err != nil || len(list.Sessions) != 1 || list.Sessions[0].Title == nil || *list.Sessions[0].Title != "Retained" {
		t.Fatalf("list=%+v err=%v", list, err)
	}
	if _, err := c.ResumeSession(ctx, acp.ResumeSessionRequest{Cwd: cwd, SessionId: id, AdditionalDirectories: []string{extra}}); err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	v := c.views[string(id)]
	state, num := v.state, len(v.messages)
	c.mu.Unlock()
	if state != "idle" || num != 0 {
		t.Fatal("resume without replay restored history or skipped current state")
	}
	if _, err := c.LoadSession(ctx, acp.LoadSessionRequest{Cwd: cwd, SessionId: id, AdditionalDirectories: []string{extra}}); err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	v = c.views[string(id)]
	seen := false
	for _, msg := range v.messages {
		seen = seen || msg.text.String() == "response"
	}
	replaying, state := v.replaying, v.state
	c.mu.Unlock()
	if !seen || replaying || state != "idle" {
		t.Fatalf("missing replay or current state, replaying=%t state=%s", replaying, state)
	}
	if _, err := c.DeleteSession(ctx, acp.DeleteSessionRequest{SessionId: id}); err != nil {
		t.Fatal(err)
	}
	_, err = c.ResumeSession(ctx, acp.ResumeSessionRequest{Cwd: cwd, SessionId: id})
	var rpc *acp.RequestError
	if !errors.As(err, &rpc) || rpc.Code != -32002 {
		t.Fatalf("missing deleted session response: %v", err)
	}
	if _, err := c.Logout(ctx, acp.LogoutRequest{}); err != nil || signedIn.Load() {
		t.Fatal("fixture logout failed")
	}
}

func TestACPV2OneOperationCommandPermission(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	requests := make(chan Approval, 2)
	coordinator := NewApprovalCoordinator(CoordinatorOptions{Mode: ModePrompt, Hooks: CoordinatorHooks{OnRequested: func(a Approval) { requests <- a }}})
	if _, err := coordinator.Store().CreateGrant(ctx, Grant{Scope: ApprovalScopeAdapterTool, AdapterID: "codex", ToolKind: ToolKindShellExec, Decision: ApprovalDecisionApprove, GrantedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	client := &acpChatClient{sessionID: "host", adapterID: "codex", workspace: t.TempDir(), coordinator: coordinator}
	approved := make(chan bool, 1)
	c := v2TestConnection(t, func(ctx context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
		if err := turn.ToolCall(v2.ToolCallUpdate{ToolCallID: "tool", Kind: acp.PatchSet("execute")}); err != nil {
			return "", &kitacp.RPCError{Code: -32603, Message: "missing command tool"}
		}
		if err := turn.StartTerminal("term", "echo hello", p.Cwd, nil); err != nil {
			return "", &kitacp.RPCError{Code: -32603, Message: "missing command terminal"}
		}
		defer turn.ExitTerminal("term", nil, nil)
		desc := "Once only"
		subject, _ := json.Marshal(map[string]string{"type": "command", "command": "echo hello", "cwd": p.Cwd, "terminalId": "term", "toolCallId": "tool"})
		d, e := turn.RequestPermission(v2.PermissionRequest{Title: "Run echo", Description: &desc, Subject: subject, Options: []v2.PermissionOption{{OptionID: "never", Name: "Always", Kind: "allow_always"}, {OptionID: "yes", Name: "Once", Kind: "allow_once"}, {OptionID: "no", Name: "No", Kind: "reject_once"}}})
		approved <- d.Allowed && e == nil
		return "", nil
	}, client)
	session, err := c.NewSession(ctx, acp.NewSessionRequest{Cwd: client.workspace})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, err := c.Prompt(ctx, testV2Prompt(session.SessionId)); done <- err }()
	var row Approval
	select {
	case row = <-requests:
	case <-ctx.Done():
		t.Fatal("missing permission")
	}
	if len(row.ScopeChoices) != 1 || row.ScopeChoices[0] != ApprovalScopeOnce || row.ToolKind != ToolKindShellExec || row.ToolName != "Run echo" || len(row.ACPOptions) != 2 {
		t.Fatalf("wrong scope or subject: %+v", row)
	}
	if op := row.PendingOperation(); op == nil || op.Command != "echo hello" || !filepath.IsAbs(op.Cwd) || op.Description != "Once only" || op.ToolCallID == "" || op.TerminalID == "" {
		t.Fatalf("missing operator context: %+v", op)
	}
	for _, part := range []string{"echo hello", "terminalId", "toolCallId", "cwd", "Once only"} {
		if !strings.Contains(string(row.ACPPayload), part) {
			t.Fatalf("missing %s", part)
		}
	}
	if _, err := coordinator.Resolve(ctx, row.ID, ResolveRequest{Decision: ApprovalDecisionApprove, Scope: ApprovalScopeSession}); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("broadened scope err=%v", err)
	}
	if _, err := coordinator.Resolve(ctx, row.ID, ResolveRequest{Decision: ApprovalDecisionApprove, Scope: ApprovalScopeOnce}); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if !<-approved {
		t.Fatal("once decision rejected")
	}
}

func TestACPV2SavedDenialAndUnknownSubjectFailClosed(t *testing.T) {
	ctx := t.Context()
	coordinator := NewApprovalCoordinator(CoordinatorOptions{Mode: ModeAuto})
	if _, err := coordinator.Store().CreateGrant(ctx, Grant{Scope: ApprovalScopeAdapterTool, AdapterID: "codex", ToolKind: ToolKindShellExec, Decision: ApprovalDecisionDeny, GrantedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	client := &acpChatClient{sessionID: "host", adapterID: "codex", coordinator: coordinator}
	c := &acpV2Connection{client: client}
	c.viewLocked("s")
	for _, subject := range []string{`{"type":"_custom"}`, `{"type":"command","cwd":"relative","command":"exec"}`, `{"type":"command","cwd":"/work","command":"exec"}`} {
		res, rpc := c.permission(ctx, json.RawMessage(`{"sessionId":"s","title":"Run","subject":`+subject+`,"options":[{"optionId":"allow","name":"Allow","kind":"allow_once"},{"optionId":"deny","name":"Deny","kind":"reject_once"}]}`))
		raw, _ := json.Marshal(res)
		if rpc != nil || strings.Contains(string(raw), `"optionId":"allow"`) {
			t.Fatalf("unexpected approval %s", raw)
		}
	}
}

func TestACPV2ScopedBackgroundCancellationAndLateOutput(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	activities := make(chan Activity, 100)
	closed := make(chan string, 10)
	first := newACPTurn(4096, nil)
	first.v2Owner = &v2ActivityOwner{message: "first", emit: func(_ string, a Activity) { activities <- a }, closed: func(key string) { closed <- key }}
	client := &acpChatClient{}
	client.setTurn(first)
	childIDs := make(chan string, 1)
	late := make(chan struct{})
	secondRunning := make(chan struct{})
	finish := make(chan struct{})
	var count atomic.Int32
	c := v2TestConnection(t, func(ctx context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
		if count.Add(1) > 1 {
			close(secondRunning)
			select {
			case <-finish:
			case <-ctx.Done():
				return "", nil
			}
			_ = turn.Text("second answer")
			return "", nil
		}
		if err := turn.BackgroundTool(v2.ToolCallUpdate{ToolCallID: "x", Title: acp.PatchSet("Paused job"), Status: acp.PatchSet("paused")}, func(ctx context.Context) error { <-ctx.Done(); return ctx.Err() }); err != nil {
			return "", &kitacp.RPCError{Code: -32603, Message: "background tool"}
		}
		if err := turn.BackgroundTerminal("term", "fixture", p.Cwd, func(ctx context.Context, emit func([]byte) error) (*int64, *string) {
			select {
			case <-late:
				_ = emit([]byte("late terminal"))
			case <-ctx.Done():
				return nil, nil
			}
			<-ctx.Done()
			code := int64(130)
			return &code, nil
		}); err != nil {
			return "", &kitacp.RPCError{Code: -32603, Message: "background terminal"}
		}
		id, err := turn.BackgroundSubagent("Reviewer", "Inspect the file", func(ctx context.Context, sub *v2.Turn) error {
			_ = sub.ToolCall(v2.ToolCallUpdate{ToolCallID: "x", Title: acp.PatchSet("Child review"), Status: acp.PatchSet("in_progress")})
			select {
			case <-late:
				_ = sub.Text("late child")
			case <-ctx.Done():
				return ctx.Err()
			}
			<-ctx.Done()
			return ctx.Err()
		})
		if err != nil {
			return "", &kitacp.RPCError{Code: -32603, Message: "background child"}
		}
		childIDs <- id
		_ = turn.Text("first answer")
		return "", nil
	}, client)
	session, err := c.NewSession(ctx, acp.NewSessionRequest{Cwd: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	id := string(session.SessionId)
	peer := &acpSession{sessionID: "host", nativeID: id, conn: c}
	manager := &SessionManager{sessions: map[string]*acpSession{"host": peer}}
	if _, err := c.Prompt(ctx, testV2Prompt(session.SessionId)); err != nil {
		t.Fatal(err)
	}
	child := <-childIDs
	c.mu.Lock()
	background := len(c.views[id].background)
	c.mu.Unlock()
	if background != 3 {
		t.Fatalf("background=%d", background)
	}
	if _, err := c.Prompt(ctx, testV2Prompt(acp.SessionId(child))); err == nil {
		t.Fatal("child prompt accepted")
	}
	if _, err := c.CloseSession(ctx, acp.CloseSessionRequest{SessionId: acp.SessionId(child)}); err == nil {
		t.Fatal("child close")
	}
	if _, err := c.DeleteSession(ctx, acp.DeleteSessionRequest{SessionId: acp.SessionId(child)}); err == nil {
		t.Fatal("child delete")
	}
	if _, err := c.ResumeSession(ctx, acp.ResumeSessionRequest{SessionId: acp.SessionId(child), Cwd: t.TempDir()}); err == nil {
		t.Fatal("child resume")
	}
	target := func(activity string) ActivityTarget { return ActivityTarget{MessageID: "first", ActivityID: activity} }
	stops := manager.ActivityStops("host")
	for _, activity := range []string{"terminal:term", "tool:x", "subagent:" + child} {
		if stops[target(activity)] == "" {
			t.Fatalf("missing stop for %s", activity)
		}
	}
	updates := make(chan AvailableCommandsUpdate, 1)
	manager.SetAvailableCommandsUpdateHook(func(update AvailableCommandsUpdate) { updates <- update })
	peer.setAvailableCommands([]agentcontrols.Command{{Name: "inspect"}})
	if !maps.Equal(waitForAvailableCommandsUpdate(t, updates).ActivityStops, stops) {
		t.Fatal("command update lost live activity stops")
	}
	if err := manager.CancelActivity(ctx, "host", ActivityTarget{MessageID: "second", ActivityID: "tool:x"}, stops[target("tool:x")]); !errors.Is(err, ErrActivityNotActive) {
		t.Fatal("wrong message cancelled")
	}
	if err := manager.CancelActivity(ctx, "host", target("terminal:term"), stops[target("tool:x")]); !errors.Is(err, ErrActivityNotActive) {
		t.Fatal("wrong token cancelled")
	}
	client.clearTurn(first)
	second := newACPTurn(4096, nil)
	later := make(chan Activity, 60)
	second.setActivityCallback(func(a Activity) { later <- a })
	client.setTurn(second)
	done := make(chan error, 1)
	go func() { _, err := c.Prompt(ctx, testV2Prompt(session.SessionId)); done <- err }()
	select {
	case <-secondRunning:
	case <-ctx.Done():
		t.Fatal("second prompt never ran")
	}
	close(late)
	var tool, terminal, childText, childTool, message bool
	for !tool || !terminal || !childText || !childTool || !message {
		select {
		case a := <-activities:
			tool = tool || a.ID == "tool:x" && a.Status == "paused"
			terminal = terminal || a.Type == "terminal" && a.ArtifactPreview == "late terminal"
			childText = childText || a.Type == "subagent" && a.Detail == "late child"
			childTool = childTool || strings.HasPrefix(a.ID, "child:") && strings.HasSuffix(a.ID, ":tool:x") && strings.Contains(a.Title, "Reviewer")
			message = message || a.Type == "session_message" && a.Detail == "Inspect the file"
		case <-ctx.Done():
			t.Fatalf("missing activities %t %t %t %t %t", tool, terminal, childText, childTool, message)
		}
	}
	for _, activity := range []string{"tool:x", "terminal:term", "subagent:" + child} {
		if err := manager.CancelActivity(ctx, "host", target(activity), stops[target(activity)]); err != nil {
			t.Fatalf("stop %s: %v", activity, err)
		}
	}
	seen := map[string]bool{}
	for len(seen) < 4 {
		select {
		case key := <-closed:
			if seen[key] {
				t.Fatal("scope settled twice")
			}
			seen[key] = true
		case <-ctx.Done():
			t.Fatal("background settlement timeout")
		}
	}
	select {
	case err := <-done:
		t.Fatalf("scoped cancel interrupted foreground: %v", err)
	default:
	}
	if got := manager.ActivityStops("host"); len(got) != 0 {
		t.Fatalf("finished work is still live: %d", len(got))
	}
	if err := manager.CancelActivity(ctx, "host", target("tool:x"), stops[target("tool:x")]); !errors.Is(err, ErrActivityNotActive) {
		t.Fatal("accepted stale stop")
	}
	close(finish)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if text, _, _ := second.snapshot(); text != "second answer" || len(later) > 0 {
		t.Fatal("late child output corrupted the next prompt")
	}
	if _, err := c.LoadSession(ctx, acp.LoadSessionRequest{SessionId: session.SessionId, Cwd: t.TempDir()}); err == nil {
		t.Fatal("wrong workspace resume succeeded")
	}
	if !c.isChild(child) {
		t.Fatal("rejected resume discarded a live association")
	}
}

func TestACPV2EmbeddedAuthUsesBoundProviderAndCoarseStatus(t *testing.T) {
	clearProtocolSettings(t)
	t.Setenv("HECATE_EMBEDDED_TEST_SECRET", "must-not-leak")
	for _, provider := range []struct{ id, command string }{{"codex", "codex"}, {"claude_code", "claude"}} {
		for _, state := range []string{"authenticated", "unauthenticated"} {
			t.Run(provider.id+"/"+state, func(t *testing.T) {
				exe := installFakeEmbeddedProviderCLIWithConfig(t, fakeEmbeddedProviderConfig{Command: provider.command, AuthStatus: state, Capture: filepath.Join(t.TempDir(), "prompt")})
				result := Probe(t.Context(), provider.id)
				wantStatus, wantAuth := ProbeStatusReady, AuthStatusOK
				if state == "unauthenticated" {
					wantStatus, wantAuth = ProbeStatusAuthRequired, AuthStatusUnauthenticated
				}
				applied := ApplyProbeCapabilities(Status{AuthStatus: AuthStatusUnknown}, result)
				if result.Path != exe || result.Status != wantStatus || result.verifiedAuthState != state || applied.AuthStatus != wantAuth || !applied.SupportsAuthenticate || !applied.SupportsLogout {
					t.Fatalf("status=%s stage=%s auth=%s applied=%s login=%v logout=%v", result.Status, result.Stage, result.verifiedAuthState, applied.AuthStatus, applied.SupportsAuthenticate, applied.SupportsLogout)
				}
				raw, err := json.Marshal(result)
				if err != nil || strings.Contains(string(raw)+result.Stderr+result.Error, "fake-account-private") {
					t.Fatal("probe leaked account details")
				}
				if state == "authenticated" {
					auth, err := Authenticate(t.Context(), provider.id)
					if err != nil || auth.Path != exe || auth.Status != AuthenticateStatusAuthenticated {
						t.Fatalf("fake login: %v", err)
					}
					logout, err := Logout(t.Context(), provider.id)
					if err != nil || logout.Path != exe || logout.Status != LogoutStatusLoggedOut {
						t.Fatalf("fake logout: %v", err)
					}
				}
			})
		}
	}
}

func TestACPV2SetupCapabilitiesAndIdempotentRemoval(t *testing.T) {
	c, _, _, _ := v2Projection(t)
	var config acp.InitialSessionConfigOption
	if err := json.Unmarshal([]byte(`{"configId":"model","value":"model-a"}`), &config); err != nil {
		t.Fatal(err)
	}
	req := acp.NewSessionRequest{Cwd: t.TempDir(), ConfigOptions: []acp.InitialSessionConfigOption{config}}
	if _, err := c.setupParams(req); err == nil {
		t.Fatal("unadvertised setup configuration")
	}
	c.caps.options = true
	fields, err := c.setupParams(req)
	if err != nil || !strings.Contains(string(fields["configOptions"]), `"type":"id"`) {
		t.Fatal("missing initial value discriminator", err)
	}
	missing := &acp.RequestError{Code: -32002, Message: "missing", Data: json.RawMessage(`{"sessionId":"another"}`)}
	if !errors.Is(c.finishRemoval("root", missing), missing) || c.views["root"] == nil {
		t.Fatal("unrelated missing session confirmed removal")
	}
	missing.Data = json.RawMessage(`{"sessionId":"root"}`)
	if err := c.finishRemoval("root", missing); err != nil || c.views["root"] != nil {
		t.Fatal("missing session did not confirm removal")
	}
}

func TestACPV2LongMessageAndChildReplay(t *testing.T) {
	question := strings.Repeat("x✓", 40000)
	instruction := "Review: " + strings.Repeat("<&", 100000)
	answer := strings.Repeat("ok✓", 33000)
	client := &acpChatClient{}
	local := newACPTurn(512<<10, nil)
	client.setTurn(local)
	childID := make(chan string, 1)
	c := v2TestConnection(t, func(ctx context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
		var input struct{ Text string }
		if len(p.Content) != 1 || json.Unmarshal(p.Content[0], &input) != nil || input.Text != question {
			t.Error("original invocation changed")
		}
		id, err := turn.Subagent("Review", instruction, func(context.Context, *v2.Turn) error { return nil })
		if err != nil {
			t.Error(err)
		}
		childID <- id
		if err := turn.Text(answer); err != nil {
			t.Error(err)
		}
		return "", nil
	}, client)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	cwd := t.TempDir()
	session, err := c.NewSession(ctx, acp.NewSessionRequest{Cwd: cwd})
	if err != nil {
		t.Fatal(err)
	}
	id := session.SessionId
	if _, err := c.Prompt(ctx, acp.PromptRequest{SessionId: id, Prompt: []acp.ContentBlock{acp.TextBlock(question)}}); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := local.snapshot(); got != answer {
		t.Fatalf("unexpected answer length %d", len(got))
	}
	child := <-childID
	verify := func(phase string) {
		t.Helper()
		c.mu.Lock()
		defer c.mu.Unlock()
		view := c.views[child]
		if view == nil || view.parent != string(id) || view.dormant || view.replaying || view.state != "idle" {
			t.Fatalf("child not settled during %s", phase)
		}
		for _, m := range view.messages {
			if m.kind == "session_message" && m.sender == string(id) && m.recipient == child && m.text.truncated && strings.HasPrefix(m.text.String(), "Review: ") && strings.HasPrefix(instruction, m.text.String()) {
				return
			}
		}
		t.Fatalf("missing bounded child instruction during %s", phase)
	}
	verify("live delivery")
	if _, err := c.LoadSession(ctx, acp.LoadSessionRequest{Cwd: cwd, SessionId: id}); err != nil {
		t.Fatal(err)
	}
	verify("replay")
	if got, _, _ := local.snapshot(); got != answer {
		t.Fatal("history replay duplicated the answer")
	}
}
