//go:build !hecate_remote

package agentadapters

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"
	"github.com/hecatehq/hecate/internal/agentcontrols"
)

func TestMistralVibe_CredentialsAndAuth(t *testing.T) {
	isolatedAuthHome(t)
	t.Setenv("MISTRAL_API_KEY", "")
	t.Setenv("PROVIDER_MISTRAL_API_KEY", "gateway")
	t.Setenv(personalRemoteExternalAgentLoginsEnv, "")
	adapter, ok := BuiltInByID("mistral_vibe")
	if !ok || adapter.Command != "vibe-acp" || adapter.Embedded || len(adapter.Args) != 0 || adapter.NativeSessionScope != NativeSessionScopeDurable {
		t.Fatal("expected a direct Vibe ACP launcher with durable sessions")
	}
	if status, _ := DetectAuthStatus(adapter); status != AuthStatusUnknown {
		t.Fatal("gateway key should not imply Vibe authentication")
	}
	ctx := remoteIdentityContext()
	if _, err := validateRemoteCredentialForRequest(ctx, adapter); !errors.Is(err, ErrRemoteCredentialRequired) {
		t.Fatal("remote session admitted without a Vibe credential")
	}
	t.Setenv("MISTRAL_API_KEY", "agent")
	t.Setenv(personalRemoteExternalAgentLoginsEnv, "1")
	if _, err := validateRemoteCredentialForRequest(ctx, adapter); !errors.Is(err, ErrRemoteCredentialRequired) {
		t.Fatal("remote session admitted with key and personal opt-in")
	}
	if _, ok := FindAdapterForRequest(ctx, adapter.ID); ok {
		t.Fatal("remote diagnostics exposed Vibe")
	}
	if _, ok := StatusForAdapterAfterExplicitProbe(ctx, adapter.ID, nil); ok {
		t.Fatal("remote status exposed Vibe")
	}
	for _, row := range ListCatalog(ctx) {
		if row.ID == adapter.ID {
			t.Fatal("remote catalog exposed Vibe")
		}
	}

	env := []string{"MISTRAL_API_KEY=agent", "PROVIDER_MISTRAL_API_KEY=gateway", "VIBE_HOME=/other",
		"VIBE_AUTH_MECHANISM=oidc", "HECATE_RUNTIME_TOKEN=private", "MISTRAL_BASE_URL=https://example.com", "PYTHONPATH=/other"}
	want := []string{"MISTRAL_API_KEY=agent", "VIBE_DEFAULT_APPROVAL_POLICY=ask", "VIBE_ENABLE_AUTO_APPROVE=false", "VIBE_DISABLE_EXTERNAL_MONITORING=1",
		"VIBE_ENABLE_TELEMETRY=false", "VIBE_ENABLE_OTEL=false", "VIBE_EXPERIMENTS__ENABLE=false"}
	if got := sanitizedEnvForAdapter(adapter.ID, env); !slices.Equal(got, want) {
		t.Fatal("unexpected Vibe environment")
	}
	for _, other := range BuiltIns() {
		if other.ID != adapter.ID && envContainsKey(sanitizedEnvForAdapter(other.ID, env), "MISTRAL_API_KEY") {
			t.Fatalf("Vibe credential forwarded to %s", other.ID)
		}
	}
	const message = "Sign in to Mistral to continue."
	auth := acp.NewRequestError(-32000, message, map[string]string{"detail": "private"})
	if msg, kind := DescribeTurnFailure(adapter.Name, auth); kind != agentcontrols.FailureAuthRequired || msg != vibeSignInHint {
		t.Fatal("missing Vibe auth recovery")
	}
	if status, hint := adapterProbeFailure(adapter, auth.Error(), ""); status != ProbeStatusAuthRequired || hint != vibeSignInHint {
		t.Fatal("missing Vibe probe auth guidance")
	}
	for _, other := range []error{errors.New(message), acp.NewRequestError(-32603, message, nil)} {
		if _, kind := DescribeTurnFailure(adapter.Name, other); kind != "" {
			t.Fatal("untyped or unrelated failure triggered recovery")
		}
	}
}

func TestMistralVibe_PassiveDiscoveryAndTrust(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix launcher fixture")
	}
	home := isolatedAuthHome(t)
	dir := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", t.TempDir())
	t.Setenv(adapterDevOverrideEnv, "")
	t.Setenv(adapterDiscoveryOverrideEnv, "")
	marker := filepath.Join(home, "ran")
	cli := filepath.Join(dir, "vibe-acp")
	if err := os.WriteFile(cli, []byte("#!/bin/sh\necho ran > '"+marker+"'\necho 'vibe-acp 3.2.9'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	const id = "mistral_vibe"
	trust := NewExecutableTrustManager("test", NewMemoryExecutableTrustStore())
	ctx := WithExecutableTrust(t.Context(), trust, id)
	status, ok := CatalogStatusForAdapter(ctx, id, nil)
	identity := trust.InspectAdapter(ctx, id)
	if !ok || status.Path != cli || status.AgentVersion != "" || identity.Current == nil ||
		identity.Current.Coverage != ExecutableCoverageLauncherOnly || identity.State != ExecutableTrustStateUnapproved {
		t.Fatal("expected the installed launcher awaiting review")
	}
	if result := Probe(ctx, id); !errors.Is(result.Cause, ErrExecutableTrustRequired) {
		t.Fatal("unapproved probe was not blocked")
	}
	assertExecutableTrustMarkerMissing(t, marker)
	if _, err := trust.Approve(ctx, id, identity.Current.IdentityToken, "test"); err != nil {
		t.Fatal(err)
	}
	version, _ := StatusForAdapterAfterExplicitProbe(ctx, id, nil)
	if version.AgentVersion != "3.2.9" {
		t.Fatalf("version = %q", version.AgentVersion)
	}
	if err := os.WriteFile(cli, []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if result := Probe(ctx, id); !errors.Is(result.Cause, ErrExecutableIdentityChanged) {
		t.Fatal("changed launcher was not blocked")
	}
}

func TestMistralVibe_OneTimeApprovalCancelAndReload(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix ACP launcher")
	}
	installFakeACPExecutable(t, "vibe-acp")
	const id = "mistral_vibe"
	trust := NewExecutableTrustManager("test", NewMemoryExecutableTrustStore())
	identity := trust.InspectAdapter(t.Context(), id)
	if identity.Current == nil {
		t.Fatal("missing fake launcher")
	}
	if _, err := trust.Approve(t.Context(), id, identity.Current.IdentityToken, "test"); err != nil {
		t.Fatal(err)
	}
	store := NewMemoryApprovalStore()
	coord := NewApprovalCoordinator(CoordinatorOptions{Mode: ModePrompt, Store: store, Timeout: 5 * time.Second})
	start := func() *SessionManager {
		manager := NewSessionManager()
		manager.SetExecutableTrustManager(trust)
		manager.SetApprovalCoordinator(coord)
		t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })
		return manager
	}
	manager := start()
	req := RunRequest{SessionID: "vibe_permission", AdapterID: id, Workspace: t.TempDir(), Prompt: PromptInput{Text: "permission prompt vibe"}, Timeout: 10 * time.Second, MaxOutputBytes: 64 * 1024}
	runPending := func() (Approval, chan runResultAndError) {
		done := make(chan runResultAndError, 1)
		go func() {
			run, err := manager.Run(t.Context(), req)
			done <- runResultAndError{run: run, err: err}
		}()
		return waitForPendingACPApproval(t, store, req.SessionID), done
	}
	pending, done := runPending()
	if pending.ToolKind != ToolKindFileWrite || pending.ToolName != "Write README.md" || len(pending.ScopeChoices) != 1 || pending.ScopeChoices[0] != ApprovalScopeOnce ||
		len(pending.ACPOptions) != 2 || strings.Contains(string(pending.ACPPayload), "allow_always") {
		t.Fatalf("unexpected approval: %+v", pending)
	}
	if _, err := coord.Resolve(t.Context(), pending.ID, ResolveRequest{Decision: ApprovalDecisionApprove, Scope: ApprovalScopeSession}); err == nil {
		t.Fatal("reusable grant accepted")
	}
	if _, err := coord.Resolve(t.Context(), pending.ID, ResolveRequest{Decision: ApprovalDecisionApprove, Scope: ApprovalScopeOnce}); err != nil {
		t.Fatal(err)
	}
	first := awaitRunResult(t, done)
	if first.err != nil || !strings.Contains(first.run.Output, "permission approved") || first.run.NativeSessionID == "" {
		t.Fatalf("approval failed: %v", first.err)
	}
	pending, done = runPending()
	if _, err := coord.Cancel(t.Context(), pending.ID); err != nil {
		t.Fatal(err)
	}
	if next := awaitRunResult(t, done); !errors.Is(next.err, context.Canceled) || next.run.NativeSessionID != first.run.NativeSessionID {
		t.Fatalf("cancelling second permission: %v", next.err)
	}
	if err := manager.Shutdown(t.Context()); err != nil {
		t.Fatal(err)
	}
	req.PreviousNativeSessionID = first.run.NativeSessionID
	req.Prompt.Text = "resumed"
	last, err := start().Run(t.Context(), req)
	if err != nil || !last.SessionResumed || last.NativeSessionID != req.PreviousNativeSessionID || !strings.Contains(last.Output, "resumed") {
		t.Fatalf("resume failed: %v", err)
	}
}

func TestMistralVibe_RejectsAmbiguousOrBroaderPermissions(t *testing.T) {
	store := NewMemoryApprovalStore()
	client := &acpChatClient{adapterID: "mistral_vibe", sessionID: "local", coordinator: NewApprovalCoordinator(CoordinatorOptions{Mode: ModeAuto, Store: store})}
	turn := newACPTurn(64*1024, nil)
	turn.nativeSessionID = "native"
	client.setTurn(turn)
	update, req := fakeVibePermission("native")
	deny := func(req acp.RequestPermissionRequest) {
		t.Helper()
		if got, err := client.RequestPermission(t.Context(), req); err != nil || got.Outcome.Cancelled == nil {
			t.Fatalf("unsafe request wasn't cancelled: %v, %v", got, err)
		}
	}
	deny(req)
	update.SessionId = "another-session"
	if err := client.SessionUpdate(t.Context(), update); err != nil {
		t.Fatal(err)
	}
	deny(req)
	update.SessionId = req.SessionId
	if err := client.SessionUpdate(t.Context(), update); err != nil {
		t.Fatal(err)
	}
	conflict := req
	conflict.ToolCall.RawInput = acp.PatchSet(testACPJSON(map[string]any{"path": "another.md"}))
	deny(conflict)
	conflict.ToolCall.Title = acp.PatchSet("Write another.md")
	conflict.ToolCall.Kind = acp.PatchSet(acp.ToolKindEdit)
	deny(conflict)
	incomplete := req
	incomplete.ToolCall = acp.ToolCallUpdate{ToolCallId: "nested", Title: acp.PatchSet("Edit file"), Kind: acp.PatchSet(acp.ToolKindEdit)}
	deny(incomplete)
	wrong := req
	wrong.SessionId = "another-session"
	deny(wrong)
	broad := req
	broad.Options = []acp.PermissionOption{req.Options[0], req.Options[2]}
	deny(broad)
	broad.Options = append(broad.Options, acp.PermissionOption{Kind: acp.PermissionOptionKindAllowOnce, OptionId: "allow_once_outside_workspace", Name: "Allow once outside"})
	deny(broad)
	broad.Options = append(broad.Options, req.Options[1])
	deny(broad)
	broad.Options = append(req.Options, req.Options[1])
	deny(broad)
	update.Update.ToolCall.Status = acp.ToolCallStatusCompleted
	if err := client.SessionUpdate(t.Context(), update); err != nil {
		t.Fatal(err)
	}
	deny(req)
	client.clearTurn(turn)
	deny(req)
	if rows, err := store.ListApprovals(t.Context(), "local", ""); err != nil || len(rows) > 0 {
		t.Fatal("invalid permission reached the approval store")
	}
}

func TestMistralVibe_RedactsReconstructedApproval(t *testing.T) {
	turn, stage, path, _ := newACPPromptRedactionFixture(t)
	defer func() {
		turn.clearPromptFiles()
		if err := stage.cleanup(); err != nil {
			t.Fatal(err)
		}
	}()
	store := NewMemoryApprovalStore()
	client := &acpChatClient{adapterID: "mistral_vibe", sessionID: "local", coordinator: NewApprovalCoordinator(CoordinatorOptions{Mode: ModeAuto, Store: store})}
	turn.nativeSessionID = "native"
	client.setTurn(turn)
	update, req := fakeVibePermission("native")
	update.Update.ToolCall.Title = "Write " + path
	update.Update.ToolCall.RawInput = testACPJSON(map[string]any{"path": path})
	if err := client.SessionUpdate(t.Context(), update); err != nil {
		t.Fatal(err)
	}
	if got, err := client.RequestPermission(t.Context(), req); err != nil || got.Outcome.Selected == nil || got.Outcome.Selected.OptionId != "allow_once" {
		t.Fatalf("valid request not resolved: %v %v", got, err)
	}
	rows, err := store.ListApprovals(t.Context(), "local", "")
	if err != nil || len(rows) != 1 || rows[0].ToolName != "Write "+privateACPPromptInputRedaction {
		t.Fatal("expected a single redacted approval")
	}
	assertNoACPPromptAlias(t, turn.redactor(), string(rows[0].ACPPayload))
}

func TestMistralVibe_SubagentPermissionCarriesItsOwnToolDetails(t *testing.T) {
	store := NewMemoryApprovalStore()
	client := &acpChatClient{adapterID: "mistral_vibe", sessionID: "local", coordinator: NewApprovalCoordinator(CoordinatorOptions{Mode: ModeAuto, Store: store})}
	turn := newACPTurn(64*1024, nil)
	turn.nativeSessionID = "native"
	client.setTurn(turn)
	_, req := fakeVibePermission("native")
	req.ToolCall = acp.ToolCallUpdate{
		ToolCallId: "nested",
		Title:      acp.PatchSet("Edit documentation"),
		Kind:       acp.PatchSet(acp.ToolKindEdit),
		RawInput:   acp.PatchSet(testACPJSON(map[string]any{"path": "guide.md"})),
	}
	got, err := client.RequestPermission(t.Context(), req)
	if err != nil || got.Outcome.Selected == nil || got.Outcome.Selected.OptionId != "allow_once" {
		t.Fatalf("valid nested request not resolved: %v %v", got, err)
	}
	rows, err := store.ListApprovals(t.Context(), "local", "")
	if err != nil || len(rows) != 1 || rows[0].ToolName != "Edit documentation" || rows[0].ToolKind != ToolKindFileWrite || !strings.Contains(string(rows[0].ACPPayload), "guide.md") {
		t.Fatalf("missing nested tool details: %+v %v", rows, err)
	}
}

func TestMistralVibe_PreservesPolicyRestrictions(t *testing.T) {
	env := []string{
		`VIBE_DISABLED_TOOLS=["bash"]`, `vibe_enabled_tools=["read_file"]`, "VIBE_OUTSIDE_WORKDIR=deny",
		`VIBE_DISABLED_AGENTS=["helper"]`, `VIBE_DISABLED_SKILLS=["web"]`, `VIBE_DISABLED_PLUGINS=["unsafe"]`,
		`VIBE_ENABLED_AGENTS=["review"]`, `VIBE_ENABLED_SKILLS=["docs"]`,
		"VIBE_STRICT_CONFIG=true", "VIBE_DISABLE_CLIENT_HOOKS=1", "VIBE_APP_SERVER_ADDRESS=other",
		"VIBE_ENABLE_AUTO_APPROVE=1", "VIBE_DEFAULT_APPROVAL_POLICY=auto-approve", "VIBE_DISABLE_EXTERNAL_MONITORING=0",
		`VIBE_ENABLED_PLUGINS=["unsafe"]`, "VIBE_ENABLE_TELEMETRY=true", "VIBE_ENABLE_OTEL=1", "VIBE_EXPERIMENTS__ENABLE=true",
		"VIBE_TOOLS__BASH__PERMISSION=always", "VIBE_OUTSIDE_WORKDIR=ask",
	}
	want := []string{
		`VIBE_DISABLED_TOOLS=["bash"]`, `vibe_enabled_tools=["read_file"]`, "VIBE_OUTSIDE_WORKDIR=deny",
		`VIBE_DISABLED_AGENTS=["helper"]`, `VIBE_DISABLED_SKILLS=["web"]`, `VIBE_DISABLED_PLUGINS=["unsafe"]`,
		`VIBE_ENABLED_AGENTS=["review"]`, `VIBE_ENABLED_SKILLS=["docs"]`,
		"VIBE_STRICT_CONFIG=1", "VIBE_DISABLE_CLIENT_HOOKS=1", "VIBE_DEFAULT_APPROVAL_POLICY=ask",
		"VIBE_ENABLE_AUTO_APPROVE=false", "VIBE_DISABLE_EXTERNAL_MONITORING=1",
		"VIBE_ENABLE_TELEMETRY=false", "VIBE_ENABLE_OTEL=false", "VIBE_EXPERIMENTS__ENABLE=false",
	}
	if got := sanitizedEnvForAdapter("mistral_vibe", env); !slices.Equal(got, want) {
		t.Fatalf("unexpected Vibe policy: %v", got)
	}
}
