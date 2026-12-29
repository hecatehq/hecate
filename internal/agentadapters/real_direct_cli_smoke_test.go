//go:build real_cli

package agentadapters

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

// This protocol-only smoke uses a blank home, never sends a prompt, and
// deliberately distinguishes an auth challenge from a ready session. Use
// TestRealACPCLIsSmoke for authenticated prompt and file round trips.
func TestGrokBuildACPHandshake(t *testing.T) {
	if os.Getenv("HECATE_GROK_ACP_HANDSHAKE") != "1" {
		t.Skip("set HECATE_GROK_ACP_HANDSHAKE=1 with the Grok Build CLI on PATH")
	}
	home := isolatedAuthHome(t)
	t.Setenv("USERPROFILE", home)
	t.Setenv("GROK_HOME", "")
	t.Setenv("GROK_BIN_DIR", "")
	t.Setenv("XDG_CONFIG_HOME", home)
	t.Setenv("XDG_DATA_HOME", home)
	t.Setenv("XDG_CACHE_HOME", home)
	t.Setenv(adapterDevOverrideEnv, "")
	t.Setenv(adapterDiscoveryOverrideEnv, "")
	probe := Probe(t.Context(), "grok_build")
	if !probe.CapabilitiesKnown {
		t.Fatalf("Grok Build did not initialize ACP: %s at %s", probe.Status, probe.Stage)
	}
	if probe.Status == ProbeStatusAuthRequired && probe.Stage == ProbeStageNewSession {
		t.Log("ACP initialized; session/new requested authentication (no prompt sent)")
		return
	}
	if probe.Status != ProbeStatusReady || probe.Stage != ProbeStageReady {
		t.Fatalf("unexpected Grok Build session result: %s at %s", probe.Status, probe.Stage)
	}
	t.Log("ACP initialized; session/new succeeded (no prompt sent)")
}

// The operator opts into the gemini on PATH. The approval is confined to
// this test process and the CLI sees a disposable profile with no key.
func TestGeminiCLIACPHandshake(t *testing.T) {
	if os.Getenv("HECATE_GEMINI_ACP_HANDSHAKE") != "1" {
		t.Skip("set HECATE_GEMINI_ACP_HANDSHAKE=1 with Gemini CLI on PATH")
	}
	home := isolatedAuthHome(t)
	for _, key := range []string{"USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"} {
		t.Setenv(key, home)
	}
	t.Setenv("GEMINI_API_KEY", "")
	t.Setenv(adapterDevOverrideEnv, "")
	t.Setenv(adapterDiscoveryOverrideEnv, "")
	const id = "gemini_cli"
	trust := NewExecutableTrustManager("test", NewMemoryExecutableTrustStore())
	ctx := WithExecutableTrust(t.Context(), trust, id)
	status := trust.InspectAdapter(ctx, id)
	if status.Current == nil || status.State != ExecutableTrustStateUnapproved {
		t.Fatal("Gemini CLI was not discovered")
	}
	if _, err := trust.Approve(ctx, id, status.Current.IdentityToken, "test"); err != nil {
		t.Fatal(err)
	}
	probe := Probe(ctx, id)
	if !probe.CapabilitiesKnown || !probe.SupportsLoadSession || probe.SupportsAuthenticate ||
		probe.Status != ProbeStatusAuthRequired || probe.Stage != ProbeStageNewSession || probe.Hint != geminiSignInHint {
		t.Fatalf("unexpected Gemini handshake: status=%s stage=%s load=%t", probe.Status, probe.Stage, probe.SupportsLoadSession)
	}
	t.Log("Gemini CLI initialized, advertised session/load and requested authentication without a prompt")
}

// This opt-in smoke reaches both Hecate's built-in adapters and direct ACP modes
// through vendor CLIs. The default suite stays hermetic; run it only with
// disposable prompts and operator-owned authentication because turns consume quota.
func TestRealACPCLIsSmoke(t *testing.T) {
	if os.Getenv("HECATE_ACP_REAL_CLI_SMOKE") != "1" {
		t.Skip("set HECATE_ACP_REAL_CLI_SMOKE=1 to exercise authenticated direct ACP CLIs")
	}

	cases := map[string]struct {
		token     string
		fileToken string
	}{
		"codex":        {token: "HECATE_CODEX_EMBEDDED_OK", fileToken: "HECATE_CODEX_FILE_OK"},
		"claude_code":  {token: "HECATE_CLAUDE_EMBEDDED_OK", fileToken: "HECATE_CLAUDE_FILE_OK"},
		"grok_build":   {token: "HECATE_GROK_ACP_OK", fileToken: "HECATE_GROK_FILE_OK"},
		"mistral_vibe": {token: "HECATE_VIBE_ACP_OK", fileToken: "HECATE_VIBE_FILE_OK"},
		"gemini_cli":   {token: "HECATE_GEMINI_ACP_OK", fileToken: "HECATE_GEMINI_FILE_OK"},
	}
	requested := strings.TrimSpace(os.Getenv("HECATE_ACP_REAL_ADAPTERS"))
	if requested == "" {
		requested = "codex,claude_code,grok_build"
	}

	adapterIDs := make([]string, 0, len(cases))
	seen := make(map[string]struct{}, len(cases))
	for _, adapterID := range strings.Split(requested, ",") {
		adapterID = strings.TrimSpace(adapterID)
		_, ok := cases[adapterID]
		if !ok {
			t.Fatal("HECATE_ACP_REAL_ADAPTERS contains an unsupported adapter")
		}
		if _, duplicate := seen[adapterID]; duplicate {
			continue
		}
		seen[adapterID] = struct{}{}
		adapterIDs = append(adapterIDs, adapterID)
	}

	for _, adapterID := range adapterIDs {
		testCase := cases[adapterID]
		t.Run(adapterID, func(t *testing.T) {
			probeCtx, cancelProbe := context.WithTimeout(t.Context(), 30*time.Second)
			probe := Probe(probeCtx, adapterID)
			cancelProbe()
			if probe.Status != ProbeStatusReady || probe.Stage != ProbeStageReady {
				t.Fatalf("Probe(%s) = status %q at stage %q", adapterID, probe.Status, probe.Stage)
			}

			sessionID := "real_cli_" + adapterID
			workspace := t.TempDir()
			manager := NewSessionManager()
			t.Cleanup(func() {
				shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancelShutdown()
				if err := manager.Shutdown(shutdownCtx); err != nil {
					t.Errorf("Shutdown(%s) failed", adapterID)
				}
			})
			var commandCatalogs <-chan AvailableCommandsUpdate
			if adapterID == "claude_code" {
				updates := make(chan AvailableCommandsUpdate, 1)
				manager.SetAvailableCommandsUpdateHook(func(update AvailableCommandsUpdate) {
					if update.AdapterID != adapterID || update.SessionID != sessionID {
						return
					}
					select {
					case updates <- update:
					default:
					}
				})
				commandCatalogs = updates
			}

			prepareCtx, cancelPrepare := context.WithTimeout(t.Context(), 60*time.Second)
			prepared, err := manager.PrepareSession(prepareCtx, PrepareSessionRequest{
				SessionID: sessionID,
				AdapterID: adapterID,
				Workspace: workspace,
			})
			cancelPrepare()
			if err != nil {
				t.Fatalf("PrepareSession(%s) failed", adapterID)
			}
			if prepared.DriverKind != DriverKindACP || prepared.NativeSessionID == "" || !prepared.SessionStarted {
				t.Fatalf("PrepareSession(%s) did not return a new ACP session", adapterID)
			}
			if commandCatalogs != nil {
				waitForRealClaudeCommandCatalog(t, commandCatalogs)
			}

			runCtx, cancelRun := context.WithTimeout(t.Context(), 4*time.Minute)
			result, err := manager.Run(runCtx, RunRequest{
				SessionID: sessionID,
				AdapterID: adapterID,
				Workspace: workspace,
				Prompt: PromptInput{Text: "Reply with exactly " + testCase.token +
					" and nothing else. Do not inspect files or run tools."},
				Timeout:        3 * time.Minute,
				MaxOutputBytes: 64 * 1024,
			})
			cancelRun()
			if err != nil {
				t.Fatalf("Run(%s) failed", adapterID)
			}
			if result.DriverKind != DriverKindACP || result.SessionStarted || result.NativeSessionID != prepared.NativeSessionID {
				t.Fatalf("Run(%s) did not reuse the prepared ACP session", adapterID)
			}
			if strings.TrimSpace(result.Output) != testCase.token {
				t.Fatalf("Run(%s) returned unexpected output", adapterID)
			}

			fileRunCtx, cancelFileRun := context.WithTimeout(t.Context(), 4*time.Minute)
			fileResult, err := manager.Run(fileRunCtx, RunRequest{
				SessionID: sessionID,
				AdapterID: adapterID,
				Workspace: workspace,
				Prompt: PromptInput{
					Text: "Read the attached input.txt file. Reply with exactly the token it contains and nothing else.",
					Files: []PromptFile{
						promptTestFile("input.txt", "text/plain", []byte(testCase.fileToken+"\n")),
					},
				},
				Timeout:        3 * time.Minute,
				MaxOutputBytes: 64 * 1024,
			})
			cancelFileRun()
			if err != nil {
				t.Fatalf("Run(%s) with file failed", adapterID)
			}
			if fileResult.DriverKind != DriverKindACP || fileResult.SessionStarted || fileResult.NativeSessionID != prepared.NativeSessionID {
				t.Fatalf("Run(%s) with file did not reuse the prepared ACP session", adapterID)
			}
			if strings.TrimSpace(fileResult.Output) != testCase.fileToken {
				t.Fatalf("Run(%s) with file returned unexpected output (%d bytes, stop=%q)", adapterID, len(fileResult.Output), fileResult.StopReason)
			}

			if adapterID == "claude_code" {
				// Supply only the persisted binding. The verification word
				// must come from Claude's own native conversation.
				if err := manager.Shutdown(t.Context()); err != nil {
					t.Fatal("could not stop first Claude peer")
				}
				manager = NewSessionManager()
				restored, err := manager.Run(t.Context(), RunRequest{
					SessionID: sessionID, AdapterID: adapterID, Workspace: workspace,
					PreviousNativeSessionID: prepared.NativeSessionID,
					Prompt:                  PromptInput{Text: "Repeat your immediately preceding answer exactly. Do not inspect files or use tools."},
					Timeout:                 3 * time.Minute, MaxOutputBytes: 64 * 1024,
				})
				if err != nil || !restored.SessionResumed || restored.NativeSessionID != prepared.NativeSessionID || strings.TrimSpace(restored.Output) != testCase.fileToken {
					t.Fatal("Claude conversation did not survive a fresh session manager")
				}
			}
		})
	}
}

func waitForRealClaudeCommandCatalog(t testing.TB, updates <-chan AvailableCommandsUpdate) {
	t.Helper()
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	select {
	case update := <-updates:
		if update.Commands == nil {
			t.Fatal("Claude Code command catalog omitted its explicit replacement snapshot")
		}
	case <-timer.C:
		t.Fatal("timed out waiting for Claude Code command catalog")
	}
}
