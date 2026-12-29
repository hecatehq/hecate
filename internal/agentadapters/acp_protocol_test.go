package agentadapters

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"
	"github.com/hecatehq/hecate/internal/agentcontrols"
	"github.com/hecatehq/hecate/pkg/types"
)

func clearProtocolSettings(t *testing.T) {
	t.Helper()
	for _, key := range []string{
		"HECATE_EXPERIMENTAL_ACP_V2", "HECATE_ACP_CODEX_PROTOCOL",
		"HECATE_ACP_CLAUDE_CODE_PROTOCOL", adapterTestProcessOverridesEnv,
	} {
		t.Setenv(key, "")
	}
}

func TestEmbeddedProtocolSelection(t *testing.T) {
	clearProtocolSettings(t)
	codex, _ := BuiltInByID("codex")
	claude, _ := BuiltInByID("claude_code")
	check := func(wantCodex, wantClaude bool) {
		t.Helper()
		if got, got2 := useACPV2(codex, RunRequest{}), useACPV2(claude, RunRequest{}); got != wantCodex || got2 != wantClaude {
			t.Fatalf("v2 Codex=%t Claude=%t, want %t/%t", got, got2, wantCodex, wantClaude)
		}
	}
	check(true, true)
	recoverable := RunRequest{
		PreviousNativeSessionID: "previous", AllowNativeSessionReplacement: true,
		OnNativeSessionReplaced: func(NativeSessionReplacement) error { return nil },
	}
	if useACPV2(claude, recoverable) || !useACPV2(codex, recoverable) {
		t.Fatal("only authorized Claude recovery requires v1")
	}
	rel := RunRequest{MCPServers: []types.MCPServerConfig{{Name: "tool", Command: "relative-mcp"}}}
	abs := RunRequest{MCPServers: []types.MCPServerConfig{{Name: "tool", Command: filepath.Join(t.TempDir(), "tool")}}}
	if useACPV2(claude, rel) || !useACPV2(codex, abs) {
		t.Fatal("automatic stdio MCP compatibility")
	}
	t.Setenv("HECATE_EXPERIMENTAL_ACP_V2", "0")
	check(false, false)
	t.Setenv("HECATE_ACP_CLAUDE_CODE_PROTOCOL", " auto ")
	check(false, true)
	t.Setenv("HECATE_ACP_CODEX_PROTOCOL", "V2")
	check(true, true)
	if !useACPV2(codex, rel) {
		t.Fatal("forced v2 must validate setup on the v2 path")
	}
	t.Setenv("HECATE_ACP_CLAUDE_CODE_PROTOCOL", "v1")
	t.Setenv("HECATE_EXPERIMENTAL_ACP_V2", "1")
	check(true, false)
	t.Setenv("HECATE_ACP_CODEX_PROTOCOL", "unknown")
	check(false, false)
	t.Setenv("HECATE_ACP_CODEX_PROTOCOL", "")
	t.Setenv("HECATE_ACP_CLAUDE_CODE_PROTOCOL", "")
	check(true, true)
	if !useACPV2(claude, recoverable) {
		t.Fatal("forced v2 must not silently downgrade")
	}
	t.Setenv(adapterTestProcessOverridesEnv, "codex")
	check(false, true)
	if useACPV2(Adapter{ID: "claude_code"}, RunRequest{}) || useACPV2(Adapter{ID: "other", Embedded: true}, RunRequest{}) {
		t.Fatal("non-owned adapter selected v2")
	}
}

func TestEmbeddedClaudeRestoresAcrossProtocols(t *testing.T) {
	clearProtocolSettings(t)
	cwd := t.TempDir()
	capture := filepath.Join(t.TempDir(), "args")
	installFakeEmbeddedProviderCLIWithConfig(t, fakeEmbeddedProviderConfig{
		Command: "claude", Capture: filepath.Join(t.TempDir(), "prompt"),
		ArgsCapture: capture, Output: "restored answer",
	})
	var previous string
	for index, mode := range []string{"v1", "", "v2", "v1"} {
		t.Setenv("HECATE_ACP_CLAUDE_CODE_PROTOCOL", mode)
		m := NewSessionManager()
		result, err := m.Run(t.Context(), RunRequest{
			SessionID: "host", AdapterID: "claude_code", Workspace: cwd,
			Prompt: PromptInput{Text: "restart check"}, Timeout: 10 * time.Second,
			PreviousNativeSessionID: previous,
		})
		if err != nil {
			t.Fatalf("mode %q: %v", mode, err)
		}
		_, v2 := m.sessions["host"].conn.(*acpV2Connection)
		if err := m.Shutdown(t.Context()); err != nil {
			t.Fatal(err)
		}
		if result.NativeSessionID == "" || (previous != "" && result.NativeSessionID != previous) {
			t.Fatalf("mode %q lost the native ID", mode)
		}
		if v2 != (mode != "v1") || result.SessionResumed != (previous != "") ||
			result.SessionRecovery != "" || !strings.Contains(result.Output, "restored answer") {
			t.Fatalf("mode %q v2=%v resumed=%v recovered=%v", mode, v2, result.SessionResumed, result.SessionRecovery != "")
		}
		raw, err := os.ReadFile(capture)
		lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
		var args []string
		if err != nil || len(lines) != index+1 || json.Unmarshal([]byte(lines[index]), &args) != nil {
			t.Fatal("missing captured arguments")
		}
		want, forbidden := "--session-id", "--resume"
		if previous != "" {
			want, forbidden = forbidden, want
		}
		joined := strings.Join(args, " ")
		if !strings.Contains(joined, want+" "+result.NativeSessionID) || strings.Contains(joined, forbidden) {
			t.Fatalf("mode %q: expected %s for the stored native id", mode, want)
		}
		previous = result.NativeSessionID
	}
}

func TestEmbeddedClaudeMigratesOnlyLegacyV2IDs(t *testing.T) {
	clearProtocolSettings(t)
	capture := filepath.Join(t.TempDir(), "prompt")
	installFakeEmbeddedProviderCLI(t, "claude", capture, "ok")
	m := NewSessionManager()
	defer m.Shutdown(t.Context())
	var saved NativeSessionReplacement
	req := RunRequest{
		SessionID: "host", AdapterID: "claude_code", Workspace: t.TempDir(), PreviousNativeSessionID: "invalid",
		Prompt: PromptInput{Text: "check migration"}, Timeout: 10 * time.Second,
		OnNativeSessionReplaced: func(r NativeSessionReplacement) error {
			if _, err := os.Stat(capture); !os.IsNotExist(err) {
				t.Error("prompt dispatched before migration persisted")
			}
			saved = r
			return nil
		},
	}
	if _, err := m.Run(t.Context(), req); err == nil || saved.NativeSessionID != "" {
		t.Fatal("accepted corrupt durable ID")
	}
	req.PreviousNativeSessionID = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	prepared, err := m.Run(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	if saved.PreviousNativeSessionID != req.PreviousNativeSessionID || saved.NativeSessionID != prepared.NativeSessionID ||
		prepared.NativeSessionID == "" || prepared.NativeSessionID == req.PreviousNativeSessionID {
		t.Fatal("missing or inconsistent persisted replacement")
	}
	if prepared.SessionResumed || !strings.Contains(prepared.SessionRecovery, "process-scoped") {
		t.Fatalf("legacy migration: resumed=%v, recovery=%s", prepared.SessionResumed, prepared.SessionRecovery)
	}
}

func TestV2MissingSessionDoesNotAuthorizePromptRetry(t *testing.T) {
	err := acp.NewRequestError(-32603, "Prompt command failed", map[string]string{"errorKind": "native_session_missing"})
	_, kind := DescribeTurnFailure("Claude Code", err)
	if kind != agentcontrols.FailureNativeSessionMissing || isNativeSessionMissingError(err) {
		t.Fatalf("incorrect v2 failure classification %v", kind)
	}
}

func TestEmbeddedClaudeMissingHistory(t *testing.T) {
	for _, mode := range []string{"auto", "v2"} {
		t.Run(mode, func(t *testing.T) {
			clearProtocolSettings(t)
			t.Setenv("HECATE_ACP_CLAUDE_CODE_PROTOCOL", mode)
			const id = "550e8400-e29b-41d4-a716-446655440000"
			capture := filepath.Join(t.TempDir(), "args")
			installFakeEmbeddedProviderCLIWithConfig(t, fakeEmbeddedProviderConfig{
				Command: "claude", MissingSessionID: id, Capture: filepath.Join(t.TempDir(), "prompt"),
				ArgsCapture: capture, Output: "fresh turn",
			})
			m := NewSessionManager()
			defer m.Shutdown(t.Context())
			var saved string
			result, err := m.Run(t.Context(), RunRequest{
				SessionID: "host", AdapterID: "claude_code", Workspace: t.TempDir(), PreviousNativeSessionID: id,
				Prompt: PromptInput{Text: "check recovery"}, Timeout: 10 * time.Second, AllowNativeSessionReplacement: true,
				OnNativeSessionReplaced: func(r NativeSessionReplacement) error {
					saved = r.NativeSessionID
					raw, readErr := os.ReadFile(capture)
					if readErr != nil || strings.Count(string(raw), "\n") != 1 {
						t.Error("expected exactly one attempt before persistence")
					}
					return nil
				},
			})
			raw, readErr := os.ReadFile(capture)
			if readErr != nil {
				t.Fatal(readErr)
			}
			count := strings.Count(string(raw), "\n")
			if mode == "v2" {
				_, kind := DescribeTurnFailure("Claude Code", err)
				if kind != agentcontrols.FailureNativeSessionMissing || saved != "" || count != 1 || result.NativeSessionID != id {
					t.Fatalf("v2 missing session: kind=%v launches=%d replaced=%v error=%v", kind, count, saved != "", err)
				}
			} else if err != nil || saved == "" || saved == id || result.NativeSessionID != saved || count != 2 || !strings.Contains(result.Output, "fresh turn") {
				t.Fatalf("v1 recovery: launches=%d replaced=%v error=%v", count, saved != "", err)
			}
		})
	}
}

func TestNegotiatedAgentInfo(t *testing.T) {
	peer := &acpPeer{}
	if got := peer.negotiatedAgentInfo(acp.InitializeResponse{}); got != nil {
		t.Fatalf("empty handshake = %+v, want no metadata", got)
	}
	if got := peer.negotiatedAgentInfo(acp.InitializeResponse{ProtocolVersion: 1}); got == nil || got.ProtocolVersion != 1 {
		t.Fatalf("protocol without implementation = %+v, want v1", got)
	}
	for _, version := range []acp.ProtocolVersion{0, 2, 99} {
		got := peer.negotiatedAgentInfo(acp.InitializeResponse{
			ProtocolVersion: version,
			AgentInfo:       &acp.Implementation{Name: "agent", Version: "2.0"},
		})
		if got == nil || got.ProtocolVersion != 0 || got.Version != "2.0" {
			t.Fatalf("v1 peer reporting %d = %+v, want implementation only", version, got)
		}
	}
}

func TestEmbeddedProtocolPerPeer(t *testing.T) {
	clearProtocolSettings(t)
	t.Setenv("HECATE_ACP_CLAUDE_CODE_PROTOCOL", "v1")
	for _, command := range []string{"codex", "claude"} {
		installFakeEmbeddedProviderCLIWithConfig(t, fakeEmbeddedProviderConfig{
			Command: command, AuthStatus: "authenticated", Capture: filepath.Join(t.TempDir(), "prompt"),
		})
	}
	manager := NewSessionManager()
	defer manager.Shutdown(t.Context())
	cwd := t.TempDir()
	for _, tc := range []struct {
		adapter, key string
		mcp          []types.MCPServerConfig
		version      int
	}{
		{"codex", "auto", nil, 2},
		{"claude_code", "override", nil, 1},
		{"codex", "path", []types.MCPServerConfig{{Name: "fixture", Command: "relative-mcp"}}, 1},
	} {
		prepared, err := manager.PrepareSession(t.Context(), PrepareSessionRequest{
			SessionID: tc.key, AdapterID: tc.adapter, Workspace: cwd, MCPServers: tc.mcp,
		})
		if err != nil {
			t.Fatalf("%s: %v", tc.key, err)
		}
		session := manager.sessions[tc.key]
		_, v2 := session.conn.(*acpV2Connection)
		if v2 != (tc.version == 2) || session.peer.v2 != v2 {
			t.Fatalf("%s client v2=%v server v2=%v, want v%d", tc.key, v2, session.peer.v2, tc.version)
		}
		if info := prepared.AgentInfo; info == nil || info.ProtocolVersion != tc.version {
			t.Fatalf("%s agent info = %+v, want v%d", tc.key, info, tc.version)
		}
	}
	for _, tc := range []struct {
		id, auth string
		version  int
	}{{"codex", "authenticated", 2}, {"claude_code", "", 1}} {
		probe := Probe(t.Context(), tc.id)
		if probe.Status != ProbeStatusReady || probe.verifiedAuthState != tc.auth {
			t.Fatalf("probe %s status=%q state=%q", tc.id, probe.Status, probe.verifiedAuthState)
		}
		if probe.AgentInfo == nil || probe.AgentInfo.ProtocolVersion != tc.version {
			t.Fatalf("probe %s agent info = %+v, want v%d", tc.id, probe.AgentInfo, tc.version)
		}
	}
}
