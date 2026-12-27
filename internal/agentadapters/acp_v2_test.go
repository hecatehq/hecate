package agentadapters

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"
	kitacp "github.com/hecatehq/acp-adapter-kit/acp"
	v2 "github.com/hecatehq/acp-adapter-kit/acp/v2"
	"github.com/hecatehq/hecate/internal/agentcontrols"
	"github.com/hecatehq/hecate/pkg/types"
)

func v2TestConnection(t *testing.T, handler v2.PromptHandler, client *acpChatClient, options ...v2.SessionOptions) *acpV2Connection {
	t.Helper()
	manager, err := v2.NewSessionManager(handler, options...)
	if err != nil {
		t.Fatal(err)
	}
	in, write := io.Pipe()
	read, out := io.Pipe()
	done := make(chan error, 1)
	server := kitacp.NewProtocolRouter(map[uint16]kitacp.ProtocolFactory{2: func() *kitacp.Server {
		return manager.NewImplementation(v2.Implementation{Name: "fixture", Version: "test"})
	}})
	go func() { done <- server.Serve(in, out); _ = out.Close() }()
	stop := func() { _ = write.Close(); _ = read.Close() }
	c := newACPV2Connection(client, write, read, nil, stop)
	t.Cleanup(func() {
		stop()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("v2 server did not drain")
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	response, err := c.Initialize(ctx, acp.InitializeRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if response.ProtocolVersion != 2 {
		t.Fatal("wrong protocol")
	}
	return c
}

func TestACPV2PromptWaitsForIdle(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	client := &acpChatClient{}
	turn := newACPTurn(4096, nil)
	client.setTurn(turn)
	c := v2TestConnection(t, func(ctx context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
		close(started)
		select {
		case <-release:
		case <-ctx.Done():
			return "", nil
		}
		if err := turn.Text("answer"); err != nil {
			return "", &kitacp.RPCError{Code: -32000, Message: err.Error()}
		}
		return "", nil
	}, client)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	session, err := c.NewSession(ctx, acp.NewSessionRequest{Cwd: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := c.Prompt(ctx, acp.PromptRequest{SessionId: session.SessionId, Prompt: []acp.ContentBlock{acp.TextBlock("hello")}})
		done <- err
	}()
	<-started
	select {
	case err := <-done:
		t.Fatalf("completed before idle: %v", err)
	case <-time.After(20 * time.Millisecond):
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	output, _, _ := turn.snapshot()
	if output != "answer" {
		t.Fatalf("output=%q", output)
	}
}

func TestACPV2CancelDrainsHandler(t *testing.T) {
	started := make(chan struct{})
	drained := make(chan struct{})
	c := v2TestConnection(t, func(ctx context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
		close(started)
		<-ctx.Done()
		close(drained)
		return "", nil
	}, &acpChatClient{})
	session, err := c.NewSession(context.Background(), acp.NewSessionRequest{Cwd: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := c.Prompt(ctx, acp.PromptRequest{SessionId: session.SessionId, Prompt: []acp.ContentBlock{acp.TextBlock("hello")}})
		done <- err
	}()
	<-started
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("error=%v", err)
	}
	select {
	case <-drained:
	default:
		t.Fatal("returned before provider drained")
	}
}

func TestACPV2PermissionUsesCoordinator(t *testing.T) {
	for _, mode := range []ApprovalMode{ModeAuto, ModeDeny} {
		t.Run(string(mode), func(t *testing.T) {
			approved := make(chan bool, 1)
			client := &acpChatClient{sessionID: "host", adapterID: "codex", workspace: t.TempDir(), coordinator: NewApprovalCoordinator(CoordinatorOptions{Mode: mode})}
			c := v2TestConnection(t, func(ctx context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
				d, err := turn.RequestPermission(v2.PermissionRequest{Title: "Run", ToolCall: &v2.ToolCallUpdate{ToolCallID: "call"}, Options: []v2.PermissionOption{{OptionID: "yes", Name: "Allow", Kind: "allow_once"}, {OptionID: "no", Name: "Reject", Kind: "reject_once"}}})
				approved <- d.Allowed
				if err != nil {
					return "", &kitacp.RPCError{Code: -32000, Message: err.Error()}
				}
				return "", nil
			}, client)
			session, err := c.NewSession(context.Background(), acp.NewSessionRequest{Cwd: client.workspace})
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			if _, err := c.Prompt(ctx, acp.PromptRequest{SessionId: session.SessionId, Prompt: []acp.ContentBlock{acp.TextBlock("hello")}}); err != nil {
				t.Fatal(err)
			}
			if got := <-approved; got != (mode == ModeAuto) {
				t.Fatalf("approved=%v mode=%s", got, mode)
			}
		})
	}
}

func TestACPV2ToolClearsReplaceOperatorFields(t *testing.T) {
	var activities []Activity
	turn := newACPTurn(4096, nil)
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })
	client := &acpChatClient{}
	client.setTurn(turn)
	c := &acpV2Connection{client: client, tools: map[string]map[string]json.RawMessage{}}
	c.viewLocked("session").state = "running"
	for _, raw := range []string{
		`{"sessionUpdate":"tool_call_update","toolCallId":"call","kind":"execute","status":"in_progress","rawOutput":"old output","content":[{"type":"content","content":{"type":"text","text":"old content"}}]}`,
		`{"sessionUpdate":"tool_call_update","toolCallId":"call","kind":null,"rawOutput":null,"content":null}`,
	} {
		var update map[string]json.RawMessage
		if json.Unmarshal([]byte(raw), &update) != nil {
			t.Fatal("bad fixture")
		}
		if err := c.projectUpdate(context.Background(), "session", update); err != nil {
			t.Fatal(err)
		}
	}
	if len(activities) < 2 {
		t.Fatal("missing tool activities")
	}
	last := activities[len(activities)-1]
	if !last.ReplaceToolFields || last.ArtifactPreview != "" || last.Kind != "other" {
		t.Fatalf("clear projection=%+v", last)
	}
}

func TestACPV2EmbeddedAdaptersPreservePrivateInputs(t *testing.T) {
	t.Setenv("HECATE_EXPERIMENTAL_ACP_V2", "1")
	t.Setenv(adapterTestProcessOverridesEnv, "")
	for _, tt := range []struct{ id, command string }{{"codex", "codex"}, {"claude_code", "claude"}} {
		t.Run(tt.id, func(t *testing.T) {
			capture := filepath.Join(t.TempDir(), "prompt.txt")
			installFakeEmbeddedProviderCLI(t, tt.command, capture, "v2 embedded answer")
			manager := NewSessionManager()
			t.Cleanup(func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := manager.Shutdown(ctx); err != nil {
					t.Error(err)
				}
			})
			cwd := t.TempDir()
			prepared, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{SessionID: "host", AdapterID: tt.id, Workspace: cwd})
			if err != nil {
				t.Fatal(err)
			}
			if _, ok := manager.sessions["host"].conn.(*acpV2Connection); !ok {
				t.Fatal("v2 client not selected")
			}
			if prepared.NativeSessionID == "" {
				t.Fatal("no native session")
			}
			for i := 0; i < 2; i++ {
				prompt := PromptInput{Text: "Inspect the input."}
				if i == 0 {
					prompt.Files = []PromptFile{promptTestFile("notes.txt", "text/plain", []byte("private notes"))}
				}
				result, err := manager.Run(context.Background(), RunRequest{SessionID: "host", AdapterID: tt.id, Workspace: cwd, Prompt: prompt, Timeout: 10 * time.Second, MaxOutputBytes: 64 * 1024})
				if err != nil {
					t.Fatal(err)
				}
				if !strings.Contains(result.Output, "v2 embedded answer") {
					t.Fatalf("output=%q", result.Output)
				}
				raw, err := os.ReadFile(capture)
				if err != nil {
					t.Fatal(err)
				}
				for _, line := range strings.Split(string(raw), "\n") {
					var manifest struct{ Kind, Path string }
					if json.Unmarshal([]byte(line), &manifest) == nil && manifest.Kind == "resource_link" {
						if _, err := os.Stat(manifest.Path); !os.IsNotExist(err) {
							t.Fatal("private stage still exists")
						}
					}
				}
				if strings.Contains(result.Output, "acp-commandbridge-private-") {
					t.Fatal("private path leaked")
				}
			}
		})
	}
}

func TestACPV2CancellationSettlesPendingApproval(t *testing.T) {
	requested := make(chan Approval, 1)
	decision := make(chan bool, 1)
	client := &acpChatClient{sessionID: "host", adapterID: "codex", workspace: t.TempDir(), coordinator: NewApprovalCoordinator(CoordinatorOptions{Mode: ModePrompt, Hooks: CoordinatorHooks{OnRequested: func(a Approval) { requested <- a }}})}
	c := v2TestConnection(t, func(ctx context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
		if err := turn.ToolCall(v2.ToolCallUpdate{ToolCallID: "call", RawInput: acp.PatchSet(json.RawMessage(`{"command":"echo safe"}`))}); err != nil {
			return "", &kitacp.RPCError{Code: -32000, Message: err.Error()}
		}
		description := "Explain this operation"
		d, _ := turn.RequestPermission(v2.PermissionRequest{Title: "Approve command", Description: &description, ToolCall: &v2.ToolCallUpdate{ToolCallID: "call"}, Options: []v2.PermissionOption{{OptionID: "yes", Name: "Allow once", Kind: "allow_once"}, {OptionID: "no", Name: "Reject", Kind: "reject_once"}}})
		decision <- d.Allowed
		return "", nil
	}, client)
	session, err := c.NewSession(context.Background(), acp.NewSessionRequest{Cwd: client.workspace})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := c.Prompt(ctx, acp.PromptRequest{SessionId: session.SessionId, Prompt: []acp.ContentBlock{acp.TextBlock("hello")}})
		done <- err
	}()
	select {
	case row := <-requested:
		if !strings.Contains(string(row.ACPPayload), "Explain this operation") || !strings.Contains(string(row.ACPPayload), "echo safe") {
			t.Fatal("permission lost retained tool input or explanation")
		}
	case <-time.After(time.Second):
		t.Fatal("no approval request")
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("error=%v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("pending permission did not cancel")
	}
	if <-decision {
		t.Fatal("cancelled approval authorized work")
	}
}

func TestACPV2MCPAndConfigurationProjection(t *testing.T) {
	seen := make(chan v2.SessionSettings, 1)
	client := &acpChatClient{}
	c := v2TestConnection(t, func(ctx context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
		seen <- p.Settings
		return "", nil
	}, client, v2.SessionOptions{MCPHTTP: true, ConfigOptions: []v2.ConfigOption{{ConfigID: "model", Name: "Model", Type: "select", CurrentValue: json.RawMessage(`"a"`), Options: []v2.ConfigValue{{Value: "a", Name: "A"}, {Value: "b", Name: "B"}}}}})
	var server acp.McpServer
	if err := json.Unmarshal([]byte(`{"type":"http","name":"tools","url":"https://example.test/mcp","headers":[{"name":"Authorization","value":"private-header"}]}`), &server); err != nil {
		t.Fatal(err)
	}
	session, err := c.NewSession(context.Background(), acp.NewSessionRequest{Cwd: t.TempDir(), McpServers: []acp.McpServer{server}})
	if err != nil {
		t.Fatal(err)
	}
	if len(session.ConfigOptions) != 1 || session.ConfigOptions[0].Select == nil || session.ConfigOptions[0].Select.Id != "model" {
		t.Fatalf("config=%+v", session.ConfigOptions)
	}
	var request acp.SetSessionConfigOptionRequest
	raw, _ := json.Marshal(map[string]any{"sessionId": session.SessionId, "configId": "model", "value": "b"})
	if err := json.Unmarshal(raw, &request); err != nil {
		t.Fatal(err)
	}
	response, err := c.SetSessionConfigOption(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if response.ConfigOptions[0].Select.CurrentValue != "b" {
		t.Fatal("value not projected")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, err := c.Prompt(ctx, acp.PromptRequest{SessionId: session.SessionId, Prompt: []acp.ContentBlock{acp.TextBlock("hello")}}); err != nil {
		t.Fatal(err)
	}
	settings := <-seen
	if len(settings.MCPServers) != 1 || settings.MCPServers[0].Headers[0].Value != "private-header" || string(settings.ConfigOptions[0].CurrentValue) != `"b"` {
		t.Fatal("settings not forwarded")
	}
}

func TestACPV2TerminalBytesActivityAndCancellation(t *testing.T) {
	started := make(chan struct{})
	client := &acpChatClient{}
	turn := newACPTurn(4096, nil)
	var activities []Activity
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })
	client.setTurn(turn)
	c := v2TestConnection(t, func(ctx context.Context, p v2.Prompt, turn *v2.Turn) (string, *kitacp.RPCError) {
		child, stop := context.WithCancel(ctx)
		defer stop()
		if err := turn.StartTerminal("term", "fixture", p.Cwd, stop); err != nil {
			panic(err)
		}
		if err := turn.TerminalOutput("term", []byte{0xe2}); err != nil {
			panic(err)
		}
		if err := turn.TerminalOutput("term", []byte{0x82, 0xac}); err != nil {
			panic(err)
		}
		close(started)
		<-child.Done()
		if err := turn.ExitTerminal("term", nil, nil); err != nil {
			panic(err)
		}
		return "", nil
	}, client)
	session, err := c.NewSession(context.Background(), acp.NewSessionRequest{Cwd: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := c.Prompt(ctx, acp.PromptRequest{SessionId: session.SessionId, Prompt: []acp.ContentBlock{acp.TextBlock("hello")}})
		done <- err
	}()
	<-started
	// Request response is a notification barrier, so terminal state is visible.
	_, err = acp.SendRequest[json.RawMessage](c.conn, ctx, "session/list", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.CancelTerminal(ctx, string(session.SessionId), "term"); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	found := false
	for _, a := range activities {
		if a.Type == "terminal" && a.ArtifactPreview == "€" {
			found = true
		}
	}
	if !found {
		t.Fatal("split UTF-8 bytes lost in terminal projection")
	}
	if err := c.CancelTerminal(ctx, string(session.SessionId), "term"); err == nil {
		t.Fatal("exited terminal cancellable")
	}
}

func TestACPV2EmbeddedConfigurationAndMCPSetup(t *testing.T) {
	t.Setenv("HECATE_EXPERIMENTAL_ACP_V2", "1")
	t.Setenv(adapterTestProcessOverridesEnv, "")
	for _, tt := range []struct{ id, command, model string }{{"codex", "codex", "gpt-5"}, {"claude_code", "claude", "sonnet"}} {
		t.Run(tt.id, func(t *testing.T) {
			installFakeEmbeddedProviderCLI(t, tt.command, filepath.Join(t.TempDir(), "prompt.txt"), "configured v2 output")
			manager := NewSessionManager()
			t.Cleanup(func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := manager.Shutdown(ctx); err != nil {
					t.Error(err)
				}
			})
			cwd := t.TempDir()
			servers := []types.MCPServerConfig{{Name: "tools", URL: "https://example.test/mcp", Headers: map[string]string{"Authorization": "fixture-private-header"}}}
			prepared, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{SessionID: "host", AdapterID: tt.id, Workspace: cwd, MCPServers: servers, ConfigOptions: []agentcontrols.ConfigOption{{ID: "model", CurrentValue: tt.model}}})
			if err != nil {
				t.Fatal(err)
			}
			found := false
			for _, option := range prepared.ConfigOptions {
				if option.ID == "model" && option.CurrentValue == tt.model {
					found = true
				}
			}
			if !found {
				t.Fatal("selected model not applied")
			}
			result, err := manager.Run(context.Background(), RunRequest{SessionID: "host", AdapterID: tt.id, Workspace: cwd, MCPServers: servers, Prompt: PromptInput{Text: "hello"}, Timeout: 10 * time.Second, MaxOutputBytes: 64 * 1024})
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(result.Output, "configured v2 output") {
				t.Fatal("missing configured provider output")
			}
			if strings.Contains(result.Output+result.RawOutput, "fixture-private-header") {
				t.Fatal("MCP credential leaked to activity wire")
			}
		})
	}
}
