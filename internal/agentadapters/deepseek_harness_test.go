package agentadapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"
)

func TestDeepSeekHarness_CatalogAndCredentials(t *testing.T) {
	t.Setenv(personalRemoteExternalAgentLoginsEnv, "1")
	t.Setenv("DEEPSEEK_API_KEY", "agent")
	adapter, found := BuiltInByID(deepSeekHarnessID)
	if remoteRuntimeBuild {
		if found {
			t.Fatal("remote build advertised a local agent")
		}
		return
	}
	if !found || !adapter.LocalOnly || adapter.Command != "dsh" || adapter.Kind != DriverKindACP || adapter.Embedded ||
		!slices.Equal(adapter.Args, []string{"--profile", "acp"}) || adapter.NativeSessionScope != NativeSessionScopeDurable {
		t.Fatalf("unexpected adapter: %+v", adapter)
	}
	if auth, _ := DetectAuthStatus(adapter); auth != AuthStatusUnknown {
		t.Fatal("key presence cannot verify model access")
	}
	remote := remoteIdentityContext()
	if _, ok := FindAdapterForRequest(remote, adapter.ID); ok {
		t.Fatal("remote exposed local diagnostics")
	}
	if _, ok := StatusForAdapterAfterExplicitProbe(remote, adapter.ID, nil); ok {
		t.Fatal("remote status exposed local agent")
	}
	for _, status := range ListCatalog(remote) {
		if status.ID == adapter.ID {
			t.Fatal("remote advertised Harness")
		}
	}
	if _, err := validateRemoteCredentialForRequest(remote, adapter); !errors.Is(err, ErrRemoteCredentialRequired) {
		t.Fatal("remote must not launch Harness even with a key and personal login opt-in")
	}
	env := []string{"DEEPSEEK_API_KEY=agent", "PROVIDER_DEEPSEEK_API_KEY=gateway", "DEEPSEEK_BASE_URL=other", "DSH_HOME=other", "HECATE_RUNTIME_TOKEN=private", "NODE_OPTIONS=other"}
	if !slices.Equal(sanitizedEnvForAdapter(adapter.ID, env), []string{env[0], "DSH_TELEMETRY_DISABLED=1"}) {
		t.Fatal("unexpected child environment")
	}
	for _, other := range BuiltIns() {
		if other.ID != adapter.ID && envContainsKey(sanitizedEnvForAdapter(other.ID, env), "DEEPSEEK_API_KEY") {
			t.Fatalf("key forwarded to %s", other.Name)
		}
	}
}

func TestDeepSeekHarness_RestrictiveProfileEnvironment(t *testing.T) {
	const readOnly = "DSH_PERMISSION_MODE=read-only"
	const noTelemetry = "DSH_TELEMETRY_DISABLED=1"
	env := []string{
		"DSH_PERMISSION_MODE=danger-full-access",
		"DSH_PERMISSION_MODE=read-only-other",
		"DSH_PERMISSION_MODE=workspace-write",
		"DSH_HOME=other",
		"DSH_TELEMETRY_DISABLED=false",
		"DSH_TELEMETRY_MODE=all",
		"DSH_TELEMETRY_OTLP_URL=other",
	}
	if got := sanitizedEnvForAdapter(deepSeekHarnessID, env); !slices.Equal(got, []string{noTelemetry}) {
		t.Fatal("unexpected Harness deployment overrides")
	}
	if got := sanitizedEnvForAdapter(deepSeekHarnessID, append(env, readOnly)); !slices.Equal(got, []string{readOnly, noTelemetry}) {
		t.Fatal("lost the exact read-only setting or telemetry opt-out")
	}
}

func TestDeepSeekHarness_RequiresMatchingProfileAndCapabilities(t *testing.T) {
	init := acp.InitializeResponse{ProtocolVersion: acp.ProtocolVersionNumber, AgentInfo: &acp.Implementation{Name: "other"}}
	caps := &init.AgentCapabilities.SessionCapabilities
	caps.Close = &acp.SessionCloseCapabilities{}
	caps.Resume = &acp.SessionResumeCapabilities{}
	if checkDeepSeekHarnessACP(init) == nil {
		t.Fatal("accepted unrelated dsh command")
	}
	init.AgentInfo.Name = "deepseek-harness-acp"
	caps.Resume = nil
	init.AgentCapabilities.LoadSession = true
	if checkDeepSeekHarnessACP(init) == nil {
		t.Fatal("accepted session/load in place of session/resume")
	}
}

func TestDeepSeekHarness_RejectsUnboundPermissions(t *testing.T) {
	client := &acpChatClient{adapterID: deepSeekHarnessID, coordinator: NewApprovalCoordinator(CoordinatorOptions{Mode: ModeAuto, Store: NewMemoryApprovalStore()})}
	turn := newACPTurn(4096, nil)
	turn.nativeSessionID = "current"
	client.setTurn(turn)
	ask := func(req acp.RequestPermissionRequest) {
		t.Helper()
		resp, err := client.RequestPermission(t.Context(), req)
		if err != nil || resp.Outcome.Cancelled == nil {
			t.Fatalf("expected rejection: %v %+v", err, resp)
		}
	}
	ask(harnessPermission("current"))
	_ = client.SessionUpdate(t.Context(), harnessToolCall("other"))
	ask(harnessPermission("current"))
	_ = client.SessionUpdate(t.Context(), harnessToolCall("current"))
	ask(harnessPermission("other"))
	durable := harnessPermission("current")
	durable.Options[0].Kind = acp.PermissionOptionKindAllowAlways
	ask(durable)
	conflicting := harnessPermission("current")
	conflicting.ToolCall.Title = acp.PatchSet("different")
	ask(conflicting)
	completed := harnessToolCall("current")
	completed.Update.ToolCall.Status = acp.ToolCallStatusCompleted
	_ = client.SessionUpdate(t.Context(), completed)
	ask(harnessPermission("current"))
}

func TestDeepSeekHarness_TrustCheckApprovalResumeAndCancel(t *testing.T) {
	if remoteRuntimeBuild || runtime.GOOS == "windows" {
		t.Skip("local POSIX npm launcher")
	}
	home := isolatedAuthHome(t)
	dir := filepath.Join(home, ".npm-global", "bin")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", t.TempDir())
	t.Setenv("DEEPSEEK_API_KEY", "fixture")
	t.Setenv("DSH_PERMISSION_MODE", "read-only")
	t.Setenv("DSH_TELEMETRY_DISABLED", "0")
	t.Setenv(adapterDevOverrideEnv, "")
	t.Setenv(adapterDiscoveryOverrideEnv, "")
	path := filepath.Join(dir, "dsh")
	if err := os.WriteFile(path, []byte("#!/usr/bin/env node\n"), 0755); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(home, "started")
	script := fmt.Sprintf(`#!/bin/sh
echo "$*" >> "$HOME/started"
if [ "$2" = "--version" ]; then echo 0.4.0-rc.1; exit 0; fi
[ "$2 $3" = "--profile acp" ] && [ "$#" = 3 ] && [ "$DEEPSEEK_API_KEY" = "fixture" ] || exit 1
[ "$DSH_PERMISSION_MODE" = "read-only" ] && [ "$DSH_TELEMETRY_DISABLED" = "1" ] || exit 1
export HECATE_FAKE_HARNESS=1
exec %q -test.run '^TestFakeDeepSeekHarnessProcess$'
`, os.Args[0])
	if err := os.WriteFile(filepath.Join(dir, "node"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	const id = deepSeekHarnessID
	trust := NewExecutableTrustManager("test", NewMemoryExecutableTrustStore())
	ctx := WithExecutableTrust(t.Context(), trust, id)
	status, ok := CatalogStatusForAdapter(ctx, id, nil)
	identity := trust.InspectAdapter(ctx, id)
	if !ok || status.Path != path || identity.Current == nil || identity.Current.Coverage != ExecutableCoverageLauncherOnly || identity.State != ExecutableTrustStateUnapproved {
		t.Fatal("missing passive launcher inspection")
	}
	if res := Probe(ctx, id); !errors.Is(res.Cause, ErrExecutableTrustRequired) {
		t.Fatal("unapproved probe not blocked")
	}
	assertExecutableTrustMarkerMissing(t, marker)
	if _, err := trust.Approve(ctx, id, identity.Current.IdentityToken, "test"); err != nil {
		t.Fatal(err)
	}
	if res := Probe(ctx, id); res.Status != ProbeStatusReady || !res.SupportsResumeSession || res.SupportsLoadSession || res.Stderr != "" {
		t.Fatalf("probe: %+v", res)
	}
	assertExecutableTrustMarkerMissing(t, filepath.Join(home, "session"))
	version, _ := StatusForAdapterAfterExplicitProbe(ctx, id, nil)
	if version.AgentVersion != "0.4.0-rc.1" {
		t.Fatal("expected Harness release candidate version")
	}
	manager := NewSessionManager()
	manager.SetExecutableTrustManager(trust)
	manager.SetTerminalSupportEnabled(true)
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })
	store := NewMemoryApprovalStore()
	coord := NewApprovalCoordinator(CoordinatorOptions{Mode: ModePrompt, Store: store, Timeout: 10 * time.Second})
	manager.SetApprovalCoordinator(coord)
	req := RunRequest{SessionID: "guide", AdapterID: id, Workspace: t.TempDir(), Prompt: PromptInput{Text: "ask"}, Timeout: 15 * time.Second}
	done := make(chan runResultAndError, 1)
	go func() { run, err := manager.Run(ctx, req); done <- runResultAndError{run: run, err: err} }()
	pending := waitForPendingACPApproval(t, store, req.SessionID)
	if pending.ToolName != "shell" || !strings.Contains(string(pending.ACPPayload), "pwd") || !slices.Equal(pending.ScopeChoices, []ApprovalScope{ApprovalScopeOnce}) {
		t.Fatalf("missing one-use operation: %+v", pending)
	}
	if _, err := coord.Resolve(ctx, pending.ID, ResolveRequest{Decision: ApprovalDecisionApprove, Scope: ApprovalScopeSession}); !errors.Is(err, ErrInvalidScope) {
		t.Fatal("unexpected reusable decision")
	}
	if _, err := coord.Resolve(ctx, pending.ID, ResolveRequest{Decision: ApprovalDecisionApprove, Scope: ApprovalScopeOnce}); err != nil {
		t.Fatal(err)
	}
	first := awaitRunResult(t, done)
	if first.err != nil || first.run.NativeSessionID == "" || !strings.Contains(first.run.Output, "ask") {
		t.Fatalf("approval: %v", first.err)
	}
	if err := manager.CloseSession(ctx, req.SessionID); err != nil {
		t.Fatal(err)
	}
	req.PreviousNativeSessionID = first.run.NativeSessionID
	req.Prompt.Text = "next"
	resumed, err := manager.Run(ctx, req)
	if err != nil || !resumed.SessionResumed || resumed.NativeSessionID != req.PreviousNativeSessionID || !strings.Contains(resumed.Output, "next") {
		t.Fatalf("resume: %v", err)
	}
	req.Prompt.Text = "fail"
	if _, err := manager.Run(ctx, req); err == nil || strings.Contains(err.Error(), "private") || !strings.Contains(err.Error(), "queued") {
		t.Fatal("expected a safe warning about the failed turn")
	}
	if session := manager.takeSession(req.SessionID); session != nil {
		closeACPSessionBounded(session)
		t.Fatal("worker retained a possibly queued message")
	}
	req.Prompt.Text = "wait"
	cancelCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	req.OnOutput = func(chunk string) {
		if strings.Contains(chunk, "waiting") {
			cancel()
		}
	}
	if _, err := manager.Run(cancelCtx, req); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel: %v", err)
	}
	if session := manager.takeSession(req.SessionID); session != nil {
		closeACPSessionBounded(session)
		t.Fatal("cancelled worker still available")
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 1\n"), 0755); err != nil {
		t.Fatal(err)
	}
	if res := Probe(ctx, id); !errors.Is(res.Cause, ErrExecutableIdentityChanged) {
		t.Fatal("changed launcher not blocked")
	}
}

func harnessPermission(session acp.SessionId) acp.RequestPermissionRequest {
	return acp.RequestPermissionRequest{SessionId: session, ToolCall: acp.ToolCallUpdate{ToolCallId: "tool"}, Options: []acp.PermissionOption{
		{OptionId: "allow-once", Kind: acp.PermissionOptionKindAllowOnce, Name: "Allow once"},
		{OptionId: "reject-once", Kind: acp.PermissionOptionKindRejectOnce, Name: "Reject"},
	}}
}

func harnessToolCall(session acp.SessionId) acp.SessionNotification {
	return acp.SessionNotification{SessionId: session, Update: acp.SessionUpdate{ToolCall: &acp.SessionUpdateToolCall{
		SessionUpdate: "tool_call", ToolCallId: "tool", Title: "shell", Kind: "other", Status: acp.ToolCallStatusInProgress, RawInput: json.RawMessage(`{"command":"pwd"}`),
	}}}
}

type fakeHarness struct{ *fakeACPAgent }

func TestFakeDeepSeekHarnessProcess(t *testing.T) {
	if os.Getenv("HECATE_FAKE_HARNESS") != "1" {
		return
	}
	agent := &fakeHarness{newFakeACPAgent()}
	conn := acp.NewAgentSideConnection(agent, os.Stdout, os.Stdin)
	agent.setConn(conn)
	<-conn.Done()
	os.Exit(0)
}

func (a *fakeHarness) Initialize(_ context.Context, p acp.InitializeRequest) (acp.InitializeResponse, error) {
	if p.ClientCapabilities.Terminal {
		return acp.InitializeResponse{}, errors.New("unsupported terminal")
	}
	return acp.InitializeResponse{ProtocolVersion: acp.ProtocolVersionNumber, AgentInfo: &acp.Implementation{Name: "deepseek-harness-acp", Version: "0.0.1"},
		AgentCapabilities: acp.AgentCapabilities{SessionCapabilities: acp.SessionCapabilities{Resume: &acp.SessionResumeCapabilities{}, Close: &acp.SessionCloseCapabilities{}}},
	}, nil
}

func (a *fakeHarness) NewSession(ctx context.Context, p acp.NewSessionRequest) (acp.NewSessionResponse, error) {
	result, err := a.fakeACPAgent.NewSession(ctx, p)
	if err != nil {
		return result, err
	}
	return result, os.WriteFile(filepath.Join(os.Getenv("HOME"), "session"), []byte(string(result.SessionId)+"\n"+p.Cwd), 0600)
}

func (a *fakeHarness) LoadSession(context.Context, acp.LoadSessionRequest) (acp.LoadSessionResponse, error) {
	return acp.LoadSessionResponse{}, acp.NewMethodNotFound(acp.AgentMethodSessionLoad)
}

func (a *fakeHarness) ResumeSession(ctx context.Context, p acp.ResumeSessionRequest) (acp.ResumeSessionResponse, error) {
	raw, err := os.ReadFile(filepath.Join(os.Getenv("HOME"), "session"))
	if err != nil || string(raw) != string(p.SessionId)+"\n"+p.Cwd {
		return acp.ResumeSessionResponse{}, errors.New("wrong stored session")
	}
	restored, err := a.fakeACPAgent.LoadSession(ctx, acp.LoadSessionRequest{SessionId: p.SessionId, Cwd: p.Cwd, McpServers: p.McpServers})
	return acp.ResumeSessionResponse{ConfigOptions: restored.ConfigOptions}, err
}

func (a *fakeHarness) Prompt(ctx context.Context, p acp.PromptRequest) (acp.PromptResponse, error) {
	if promptText(p.Prompt) == "fail" {
		return acp.PromptResponse{}, acp.NewInternalError("private upstream error")
	}
	if promptText(p.Prompt) == "ask" {
		conn, err := a.connection(ctx)
		if err != nil {
			return acp.PromptResponse{}, err
		}
		if err := conn.SessionUpdate(ctx, harnessToolCall(p.SessionId)); err != nil {
			return acp.PromptResponse{}, err
		}
		reply, err := conn.RequestPermission(ctx, harnessPermission(p.SessionId))
		if err != nil || reply.Outcome.Selected == nil || reply.Outcome.Selected.OptionId != "allow-once" {
			return acp.PromptResponse{}, errors.New("missing allow-once")
		}
	}
	return a.fakeACPAgent.Prompt(ctx, p)
}
