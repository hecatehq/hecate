package agentadapters

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"
	"github.com/hecatehq/hecate/internal/agentcontrols"
)

func TestGeminiCLI_SeparatesGatewayAndAgentCredentials(t *testing.T) {
	home := isolatedAuthHome(t)
	t.Setenv("GEMINI_API_KEY", "")
	t.Setenv("PROVIDER_GEMINI_API_KEY", "gateway")
	t.Setenv(personalRemoteExternalAgentLoginsEnv, "")
	adapter, ok := BuiltInByID("gemini_cli")
	if !ok {
		t.Fatal("missing Gemini CLI")
	}
	if err := os.Mkdir(filepath.Join(home, ".gemini"), 0o700); err != nil {
		t.Fatal(err)
	}
	if state, _ := DetectAuthStatus(adapter); state != AuthStatusUnknown {
		t.Fatal("a profile directory and a model key do not establish CLI authentication")
	}
	ctx := remoteIdentityContext()
	if _, err := validateRemoteCredentialForRequest(ctx, adapter); !errors.Is(err, ErrRemoteCredentialRequired) {
		t.Fatal("remote session admitted without its own credential")
	}
	t.Setenv("GEMINI_API_KEY", "agent")
	mode, err := validateRemoteCredentialForRequest(ctx, adapter)
	if err != nil || mode.ID != CredentialModeAPIKey {
		t.Fatal("missing remote API key mode")
	}
	env := []string{"GEMINI_API_KEY=agent", "PROVIDER_GEMINI_API_KEY=gateway", "GEMINI_CLI_HOME=/other",
		"GOOGLE_APPLICATION_CREDENTIALS=/private", "GOOGLE_API_KEY=other", "HECATE_AUTH_TOKEN=private"}
	if got := sanitizedEnvForAdapter(adapter.ID, env); len(got) != 1 || got[0] != "GEMINI_API_KEY=agent" {
		t.Fatal("unexpected local Gemini environment")
	}
	for _, other := range BuiltIns() {
		if other.ID != adapter.ID && envContainsKey(sanitizedEnvForAdapter(other.ID, env), "GEMINI_API_KEY") {
			t.Fatalf("Gemini credential forwarded to %s", other.ID)
		}
	}
	hosted := remoteRuntimeAdapterEnv(adapter, mode, env, home)
	if envValue(hosted, "GEMINI_API_KEY") != "agent" || envContainsKey(hosted, "PROVIDER_GEMINI_API_KEY") || envContainsKey(hosted, "GOOGLE_API_KEY") {
		t.Fatal("unexpected remote Gemini environment")
	}
}

func TestGeminiCLI_MissingKeyRequiresTypedEvidence(t *testing.T) {
	const message = "Gemini API key is missing or not configured."
	err := acp.NewRequestError(-32000, message, map[string]string{"detail": "private"})
	if msg, kind := DescribeTurnFailure("Gemini CLI", err); kind != agentcontrols.FailureAuthRequired || msg != geminiSignInHint {
		t.Fatal("missing Gemini sign-in guidance")
	}
	for _, other := range []error{errors.New(message), acp.NewRequestError(-32603, message, nil)} {
		if _, kind := DescribeTurnFailure("Gemini CLI", other); kind != "" {
			t.Fatal("untyped or unrelated failure triggered recovery")
		}
	}
	if _, kind := DescribeTurnFailure("Grok Build", err); kind != "" {
		t.Fatal("Gemini error triggered recovery on another agent")
	}
}

func TestGeminiCLI_DesktopDiscoveryAndTrust(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix npm shebang")
	}
	home := isolatedAuthHome(t)
	dir := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", t.TempDir())
	t.Setenv("GEMINI_API_KEY", "")
	t.Setenv(adapterDevOverrideEnv, "")
	t.Setenv(adapterDiscoveryOverrideEnv, "")
	path := filepath.Join(dir, "gemini")
	marker := filepath.Join(home, "ran")
	if err := os.WriteFile(path, []byte("#!/usr/bin/env node\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node"), []byte("#!/bin/sh\necho \"$2\" > '"+marker+"'\necho 0.74.1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	const id = "gemini_cli"
	trust := NewExecutableTrustManager("test", NewMemoryExecutableTrustStore())
	ctx := WithExecutableTrust(t.Context(), trust, id)
	status, ok := CatalogStatusForAdapter(ctx, id, nil)
	identity := trust.InspectAdapter(ctx, id)
	if !ok || status.Path != path || status.AgentVersion != "" || identity.Current == nil ||
		identity.Current.Coverage != ExecutableCoverageLauncherOnly || identity.State != ExecutableTrustStateUnapproved {
		t.Fatal("expected a passively discovered npm launcher awaiting review")
	}
	if result := Probe(ctx, id); !errors.Is(result.Cause, ErrExecutableTrustRequired) {
		t.Fatal("unapproved probe was not blocked")
	}
	assertExecutableTrustMarkerMissing(t, marker)
	if _, err := trust.Approve(ctx, id, identity.Current.IdentityToken, "test"); err != nil {
		t.Fatal(err)
	}
	version, _ := StatusForAdapterAfterExplicitProbe(ctx, id, nil)
	if version.AgentVersion != "0.74.1" {
		t.Fatalf("desktop version = %q", version.AgentVersion)
	}
	if got := withGeminiNodePath(remoteIdentityContext(), id, path, []string{"PATH=/bin"}); envValue(got, "PATH") != "/bin" {
		t.Fatal("hosted process inherited a personal directory")
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if result := Probe(ctx, id); !errors.Is(result.Cause, ErrExecutableIdentityChanged) {
		t.Fatal("changed launcher was not blocked")
	}
}

func TestGeminiCLI_CancelPermissionAndReuseSession(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix fake ACP launcher")
	}
	installFakeACPExecutable(t, "gemini")
	const id = "gemini_cli"
	trust := NewExecutableTrustManager("test", NewMemoryExecutableTrustStore())
	status := trust.InspectAdapter(t.Context(), id)
	if status.Current == nil {
		t.Fatal("missing fake launcher")
	}
	if _, err := trust.Approve(t.Context(), id, status.Current.IdentityToken, "test"); err != nil {
		t.Fatal(err)
	}
	store := NewMemoryApprovalStore()
	coord := NewApprovalCoordinator(CoordinatorOptions{Mode: ModePrompt, Store: store, Timeout: 5 * time.Second})
	manager := NewSessionManager()
	manager.SetExecutableTrustManager(trust)
	manager.SetApprovalCoordinator(coord)
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })
	req := RunRequest{SessionID: "gemini_permission", AdapterID: id, Workspace: t.TempDir(),
		Prompt: PromptInput{Text: "permission prompt"}, Timeout: 10 * time.Second, MaxOutputBytes: 64 * 1024}
	done := make(chan runResultAndError, 1)
	go func() {
		run, err := manager.Run(t.Context(), req)
		done <- runResultAndError{run: run, err: err}
	}()
	pending := waitForPendingACPApproval(t, store, req.SessionID)
	if _, err := coord.Cancel(t.Context(), pending.ID); err != nil {
		t.Fatal(err)
	}
	first := awaitRunResult(t, done)
	if !errors.Is(first.err, context.Canceled) || first.run.NativeSessionID == "" {
		t.Fatalf("permission cancellation: %v", first.err)
	}
	req.Prompt = PromptInput{Text: "fresh prompt body"}
	next, err := manager.Run(t.Context(), req)
	if err != nil || next.SessionStarted || next.NativeSessionID != first.run.NativeSessionID || !strings.Contains(next.Output, req.Prompt.Text) {
		t.Fatalf("follow-up did not reuse the supervised session: %v", err)
	}
}
