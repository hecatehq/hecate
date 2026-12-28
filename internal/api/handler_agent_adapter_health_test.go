package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/remoteruntime"
)

func TestAgentAdapterHealthIsPassiveAndUnverified(t *testing.T) {
	dir := t.TempDir()
	marker := filepath.Join(dir, "executed")
	executable := filepath.Join(dir, "codex.exe")
	if err := os.WriteFile(executable, []byte("#!/bin/sh\nprintf executed > '"+marker+"'\n"), 0o755); err != nil {
		t.Fatalf("write fake executable: %v", err)
	}
	t.Setenv("PATH", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("CODEX_INSTALL_DIR", dir)

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	probeCalls := 0
	apiHandler.SetAgentAdapterProbe(func(context.Context, string) agentadapters.ProbeResult {
		probeCalls++
		return agentadapters.ProbeResult{Status: agentadapters.ProbeStatusReady}
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	resp := mustRequestJSON[AgentAdapterHealthResponse](client, http.MethodGet, "/hecate/v1/agent-adapters/codex/health", "")
	if probeCalls != 0 {
		t.Fatalf("GET health invoked probe %d times, want passive lookup only", probeCalls)
	}
	if resp.Object != "agent_adapter_health" {
		t.Fatalf("Object = %q, want agent_adapter_health", resp.Object)
	}
	if resp.Data.AdapterID != "codex" || resp.Data.Status != agentadapters.ProbeStatusUnverified {
		t.Fatalf("health = %#v, want passively discovered unverified adapter", resp.Data)
	}
	if resp.Data.Path != executable {
		t.Fatalf("health path = %q, want %q", resp.Data.Path, executable)
	}
	if resp.Data.Stage != agentadapters.ProbeStageLookup ||
		!strings.Contains(resp.Data.Hint, "Review its current executable approval status") ||
		!strings.Contains(resp.Data.Hint, "before Hecate runs") {
		t.Fatalf("health = %#v, want executable approval guidance", resp.Data)
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("passive GET executed candidate; marker stat = %v", err)
	}
}

func TestAgentAdaptersGrokDiscoveryDoesNotInheritRetiredApproval(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix installer symlink layout")
	}
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("HECATE_AGENT_ADAPTER_DEV_OVERRIDES", "")
	t.Setenv("HECATE_AGENT_ADAPTER_DISCOVERY_OVERRIDES", "")
	if err := os.WriteFile(filepath.Join(dir, "agent-host"), []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("agent-host", filepath.Join(dir, "grok")); err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	handler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	trust := agentadapters.NewMemoryExecutableTrustStore()
	handler.SetExecutableTrustStore(trust)
	client := newAPITestClient(t, NewServer(logger, handler))
	const endpoint = "/hecate/v1/agent-adapters"
	catalog := mustRequestJSON[AgentAdapterResponse](client, http.MethodGet, endpoint, "")
	grok := findAgentAdapterResponseItem(t, catalog.Data, "grok_build")
	if grok.ExecutableTrust == nil || grok.ExecutableTrust.Current == nil || grok.Path != filepath.Join(dir, "grok") {
		t.Fatalf("missing Grok launcher identity: %+v", grok)
	}

	// Even an identical executable approved for a retired adapter is not
	// launch authority for Grok Build on the same host.
	previous := agentadapters.ExecutableTrustRecord{
		RuntimeHostID: handler.runtimeHost.ID,
		AdapterID:     "retired_agent",
		Identity:      *grok.ExecutableTrust.Current,
	}
	if _, err := trust.Approve(t.Context(), previous); err != nil {
		t.Fatal(err)
	}
	catalog = mustRequestJSON[AgentAdapterResponse](client, http.MethodGet, endpoint, "")
	grok = findAgentAdapterResponseItem(t, catalog.Data, "grok_build")
	if grok.ExecutableTrust == nil || grok.ExecutableTrust.State != agentadapters.ExecutableTrustStateUnapproved {
		t.Fatalf("approval leaked across adapter IDs: %+v", grok)
	}
	client.mustRequestStatus(http.StatusNotFound, http.MethodPost, endpoint+"/"+previous.AdapterID+"/probe", "")
	client.mustRequestStatus(http.StatusConflict, http.MethodPost, endpoint+"/grok_build/probe", "")
	mustRequestJSON[AgentAdapterExecutableTrustResponse](client, http.MethodPut, endpoint+"/grok_build/executable-trust", fmt.Sprintf(`{"expected_identity":%q}`, previous.Identity.IdentityToken))
	if record, err := trust.Get(t.Context(), previous.RuntimeHostID, previous.AdapterID); err != nil || record.Identity.IdentityToken != previous.Identity.IdentityToken {
		t.Fatalf("retired adapter approval was modified: %+v, %v", record, err)
	}
}

func TestAgentAdapterExecutableTrustApprovalLifecycle(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell executable fixture is Unix-only")
	}
	dir := t.TempDir()
	marker := filepath.Join(dir, "executed")
	executable := filepath.Join(dir, "codex")
	writeExecutable := func(body string) {
		t.Helper()
		if err := os.WriteFile(executable, []byte(body), 0o755); err != nil {
			t.Fatalf("write fake executable: %v", err)
		}
	}
	writeExecutable("#!/bin/sh\nprintf executed > '" + marker + "'\n")
	t.Setenv("PATH", dir)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("CODEX_INSTALL_DIR", dir)

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	client := newAPITestClient(t, NewServer(logger, apiHandler))

	catalog := mustRequestJSON[AgentAdapterResponse](client, http.MethodGet, "/hecate/v1/agent-adapters", "")
	codex := findAgentAdapterResponseItem(t, catalog.Data, "codex")
	if codex.ExecutableTrust == nil || codex.ExecutableTrust.State != agentadapters.ExecutableTrustStateUnapproved || codex.ExecutableTrust.Current == nil {
		t.Fatalf("initial executable trust = %#v", codex.ExecutableTrust)
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("passive catalog executed candidate; marker stat = %v", err)
	}

	probeFailure := client.mustRequestStatus(http.StatusConflict, http.MethodPost, "/hecate/v1/agent-adapters/codex/probe", "")
	assertAPIErrorType(t, probeFailure, http.StatusConflict, errCodeAgentExecutableTrustRequired)
	client.mustRequestStatus(http.StatusBadRequest, http.MethodPut, "/hecate/v1/agent-adapters/codex/executable-trust", `{"expected_identity":"sha256:short"}`)
	client.mustRequestStatus(http.StatusBadRequest, http.MethodPut, "/hecate/v1/agent-adapters/codex/executable-trust", `{"expected_identity":"sha256:zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"}`)
	client.mustRequestStatus(http.StatusConflict, http.MethodPut, "/hecate/v1/agent-adapters/codex/executable-trust", `{"expected_identity":"sha256:0000000000000000000000000000000000000000000000000000000000000000"}`)

	approval := mustRequestJSON[AgentAdapterExecutableTrustResponse](client, http.MethodPut, "/hecate/v1/agent-adapters/codex/executable-trust", fmt.Sprintf(`{"expected_identity":%q}`, codex.ExecutableTrust.Current.IdentityToken))
	if approval.Data.State != agentadapters.ExecutableTrustStateApproved || approval.Data.Current == nil {
		t.Fatalf("approval response = %#v", approval)
	}
	if approval.Data.ApprovedBy != "operator" {
		t.Fatalf("approval actor = %q, want local operator", approval.Data.ApprovedBy)
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("approval executed candidate; marker stat = %v", err)
	}

	writeExecutable("#!/bin/sh\nprintf changed > '" + marker + "'\n")
	catalog = mustRequestJSON[AgentAdapterResponse](client, http.MethodGet, "/hecate/v1/agent-adapters", "")
	codex = findAgentAdapterResponseItem(t, catalog.Data, "codex")
	if codex.ExecutableTrust == nil || codex.ExecutableTrust.State != agentadapters.ExecutableTrustStateChanged || codex.ExecutableTrust.Approved == nil {
		t.Fatalf("changed executable trust = %#v", codex.ExecutableTrust)
	}
	changedFailure := client.mustRequestStatus(http.StatusConflict, http.MethodPost, "/hecate/v1/agent-adapters/codex/probe", "")
	assertAPIErrorType(t, changedFailure, http.StatusConflict, errCodeAgentExecutableIdentityChanged)

	client.mustRequestStatus(http.StatusNoContent, http.MethodDelete, "/hecate/v1/agent-adapters/codex/executable-trust", "")
	catalog = mustRequestJSON[AgentAdapterResponse](client, http.MethodGet, "/hecate/v1/agent-adapters", "")
	codex = findAgentAdapterResponseItem(t, catalog.Data, "codex")
	if codex.ExecutableTrust == nil || codex.ExecutableTrust.State != agentadapters.ExecutableTrustStateUnapproved {
		t.Fatalf("revoked executable trust = %#v", codex.ExecutableTrust)
	}
}

func TestExecutableTrustApprovedByUsesAuthenticatedRemoteActor(t *testing.T) {
	request := httptest.NewRequest(http.MethodPut, "/hecate/v1/agent-adapters/codex/executable-trust", nil)
	request = request.WithContext(remoteruntime.WithIdentity(request.Context(), remoteruntime.Identity{
		ActorID:   "operator_1",
		OrgID:     "org_1",
		RuntimeID: "runtime_1",
	}))

	if got := executableTrustApprovedBy(request); got != "cloud:operator_1" {
		t.Fatalf("executableTrustApprovedBy() = %q, want authenticated remote actor", got)
	}
}

func findAgentAdapterResponseItem(t *testing.T, items []AgentAdapterResponseItem, id string) AgentAdapterResponseItem {
	t.Helper()
	for _, item := range items {
		if item.ID == id {
			return item
		}
	}
	t.Fatalf("adapter %q missing from catalog", id)
	return AgentAdapterResponseItem{}
}

// TestAgentAdapterHealth404OnUnknownAdapter — we 404 BEFORE invoking
// the probe so phantom binaries can't be spawned by URL-fuzzing.
func TestAgentAdapterHealth404OnUnknownAdapter(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	probeCalls := 0
	apiHandler.SetAgentAdapterProbe(func(context.Context, string) agentadapters.ProbeResult {
		probeCalls++
		return agentadapters.ProbeResult{}
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	recorder := client.mustRequestStatus(http.StatusNotFound, http.MethodGet, "/hecate/v1/agent-adapters/no-such-adapter/health", "")
	if probeCalls != 0 {
		t.Fatalf("probe call count = %d, want 0 (404 must short-circuit)", probeCalls)
	}

	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	errBody, _ := body["error"].(map[string]any)
	if errBody == nil {
		t.Fatalf("response missing error body: %s", recorder.Body.String())
	}
	if msg, _ := errBody["message"].(string); !strings.Contains(strings.ToLower(msg), "not found") {
		t.Fatalf("error.message = %q, want substring %q", msg, "not found")
	}
}

func TestAgentAdapterProbeEndpointReturnsFreshAdapterAndHealth(t *testing.T) {
	t.Setenv("HECATE_AGENT_ADAPTER_DISCOVERY_OVERRIDES", "codex=available")

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	apiHandler.SetAgentAdapterProbe(func(_ context.Context, id string) agentadapters.ProbeResult {
		if id != "codex" {
			t.Fatalf("probe called for %q, want codex", id)
		}
		return agentadapters.ProbeResult{
			AdapterID:  "codex",
			Status:     agentadapters.ProbeStatusReady,
			Stage:      agentadapters.ProbeStageReady,
			Path:       "/usr/local/bin/codex-acp-adapter",
			DurationMS: 42,
		}
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	resp := mustRequestJSON[AgentAdapterProbeResponse](client, http.MethodPost, "/hecate/v1/agent-adapters/codex/probe", "")
	if resp.Object != "agent_adapter_probe" {
		t.Fatalf("object = %q, want agent_adapter_probe", resp.Object)
	}
	if resp.Data.Adapter.ID != "codex" || resp.Data.Health.AdapterID != "codex" {
		t.Fatalf("probe response = %#v, want codex adapter and health", resp.Data)
	}
	if resp.Data.Adapter.AuthStatus != agentadapters.AuthStatusUnknown {
		t.Fatalf("adapter auth_status = %q, want ready ACP health not to manufacture auth evidence", resp.Data.Adapter.AuthStatus)
	}
	if resp.Data.Health.Status != agentadapters.ProbeStatusReady || resp.Data.Health.DurationMS != 42 {
		t.Fatalf("health = %#v, want ready duration 42", resp.Data.Health)
	}
}

func TestAgentAdapterProbeAppliesLiveCapabilitiesToAdapterRow(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name             string
		adapterID        string
		result           agentadapters.ProbeResult
		wantAuthenticate bool
		wantLogout       bool
	}{
		{
			name:      "live capabilities can disable static authenticate",
			adapterID: "codex",
			result: agentadapters.ProbeResult{
				AdapterID:            "codex",
				Status:               agentadapters.ProbeStatusReady,
				Stage:                agentadapters.ProbeStageReady,
				CapabilitiesKnown:    true,
				SupportsAuthenticate: false,
				SupportsLogout:       false,
			},
			wantAuthenticate: false,
			wantLogout:       false,
		},
		{
			name:      "live capabilities can enable future adapter authenticate",
			adapterID: "grok_build",
			result: agentadapters.ProbeResult{
				AdapterID:            "grok_build",
				Status:               agentadapters.ProbeStatusReady,
				Stage:                agentadapters.ProbeStageReady,
				CapabilitiesKnown:    true,
				SupportsAuthenticate: true,
				SupportsLogout:       true,
			},
			wantAuthenticate: true,
			wantLogout:       true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
			apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
			apiHandler.SetAgentAdapterProbe(func(_ context.Context, id string) agentadapters.ProbeResult {
				if id != tc.adapterID {
					t.Fatalf("probe called for %q, want %s", id, tc.adapterID)
				}
				return tc.result
			})
			server := NewServer(logger, apiHandler)
			client := newAPITestClient(t, server)

			resp := mustRequestJSON[AgentAdapterProbeResponse](client, http.MethodPost, "/hecate/v1/agent-adapters/"+tc.adapterID+"/probe", "")
			if resp.Data.Adapter.SupportsAuthenticate != tc.wantAuthenticate {
				t.Fatalf("adapter supports_authenticate = %v, want %v", resp.Data.Adapter.SupportsAuthenticate, tc.wantAuthenticate)
			}
			if resp.Data.Adapter.SupportsLogout != tc.wantLogout {
				t.Fatalf("adapter supports_logout = %v, want %v", resp.Data.Adapter.SupportsLogout, tc.wantLogout)
			}
			if !resp.Data.Health.CapabilitiesKnown {
				t.Fatalf("health capabilities_known = false, want true")
			}
		})
	}
}

func TestAgentAdapterProbeDoesNotPromoteClaudeHandshakeToAuthOK(t *testing.T) {
	t.Setenv("HECATE_AGENT_ADAPTER_DISCOVERY_OVERRIDES", "claude_code=available")

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	apiHandler.SetAgentAdapterProbe(func(_ context.Context, id string) agentadapters.ProbeResult {
		if id != "claude_code" {
			t.Fatalf("probe called for %q, want claude_code", id)
		}
		return agentadapters.ProbeResult{
			AdapterID:  "claude_code",
			Status:     agentadapters.ProbeStatusReady,
			Stage:      agentadapters.ProbeStageReady,
			Path:       "/usr/local/bin/claude-code-acp-adapter",
			DurationMS: 42,
		}
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	resp := mustRequestJSON[AgentAdapterProbeResponse](client, http.MethodPost, "/hecate/v1/agent-adapters/claude_code/probe", "")
	if resp.Data.Health.Status != agentadapters.ProbeStatusReady {
		t.Fatalf("health status = %q, want ready", resp.Data.Health.Status)
	}
	if resp.Data.Adapter.AuthStatus != agentadapters.AuthStatusUnknown {
		t.Fatalf("adapter auth_status = %q, want ready handshake not to promote auth evidence", resp.Data.Adapter.AuthStatus)
	}
}

func TestAuthStatusFromReadyProbePreservesFallback(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		name   string
		status string
		hint   string
	}{
		{name: "unknown", status: agentadapters.AuthStatusUnknown, hint: "Vendor auth has not been checked."},
		{name: "authenticated", status: agentadapters.AuthStatusOK},
		{name: "unauthenticated", status: agentadapters.AuthStatusUnauthenticated, hint: "Sign in required."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			status, hint := authStatusFromProbe(
				agentadapters.ProbeResult{Status: agentadapters.ProbeStatusReady},
				tc.status,
				tc.hint,
			)

			if status != tc.status || hint != tc.hint {
				t.Fatalf("auth status/hint = %q/%q, want fallback %q/%q", status, hint, tc.status, tc.hint)
			}
		})
	}
}

func TestAgentAdapterProbeUsesSyntheticStatusWhenDevOverrideActive(t *testing.T) {
	t.Setenv("HECATE_AGENT_ADAPTER_DEV_OVERRIDES", "codex=no_auth")

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	apiHandler.SetAgentAdapterProbe(func(_ context.Context, id string) agentadapters.ProbeResult {
		t.Fatalf("probe override called for %q, want dev override synthetic probe", id)
		return agentadapters.ProbeResult{}
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	resp := mustRequestJSON[AgentAdapterProbeResponse](client, http.MethodPost, "/hecate/v1/agent-adapters/codex/probe", "")
	if resp.Data.Adapter.AuthStatus != agentadapters.AuthStatusUnauthenticated {
		t.Fatalf("adapter auth_status = %q, want synthetic unauthenticated", resp.Data.Adapter.AuthStatus)
	}
	if resp.Data.Health.Status != agentadapters.ProbeStatusAuthRequired {
		t.Fatalf("health status = %q, want synthetic auth_required", resp.Data.Health.Status)
	}
	if !strings.Contains(resp.Data.Health.Hint, "codex login") {
		t.Fatalf("health hint = %q, want codex login guidance", resp.Data.Health.Hint)
	}
}

func TestAgentAdapterLogoutEndpointReturnsResult(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	calls := 0
	apiHandler.SetAgentAdapterLogout(func(_ context.Context, id string) (agentadapters.LogoutResult, error) {
		calls++
		if id != "codex" {
			t.Fatalf("logout called for %q, want codex", id)
		}
		return agentadapters.LogoutResult{
			AdapterID:  id,
			Status:     agentadapters.LogoutStatusLoggedOut,
			Path:       "/usr/local/bin/codex-acp-adapter",
			DurationMS: 12,
		}, nil
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	resp := mustRequestJSON[AgentAdapterLogoutResponse](client, http.MethodPost, "/hecate/v1/agent-adapters/codex/logout", "")
	if calls != 1 {
		t.Fatalf("logout call count = %d, want 1", calls)
	}
	if resp.Object != "agent_adapter_logout" {
		t.Fatalf("object = %q, want agent_adapter_logout", resp.Object)
	}
	if resp.Data.AdapterID != "codex" || resp.Data.Status != agentadapters.LogoutStatusLoggedOut {
		t.Fatalf("logout response = %#v, want codex logged_out", resp.Data)
	}
	if resp.Data.Path != "/usr/local/bin/codex-acp-adapter" || resp.Data.DurationMS != 12 {
		t.Fatalf("logout diagnostics = %#v, want path + duration", resp.Data)
	}
}

func TestAgentAdapterAuthenticateEndpointReturnsResult(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	calls := 0
	apiHandler.SetAgentAdapterAuthenticate(func(_ context.Context, id string) (agentadapters.AuthenticateResult, error) {
		calls++
		if id != "codex" {
			t.Fatalf("authenticate called for %q, want codex", id)
		}
		return agentadapters.AuthenticateResult{
			AdapterID:  id,
			Status:     agentadapters.AuthenticateStatusAuthenticated,
			MethodID:   agentadapters.ACPAuthMethodAgentLogin,
			Path:       "/usr/local/bin/codex-acp-adapter",
			DurationMS: 12,
		}, nil
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	resp := mustRequestJSON[AgentAdapterAuthenticateResponse](client, http.MethodPost, "/hecate/v1/agent-adapters/codex/authenticate", "")
	if calls != 1 {
		t.Fatalf("authenticate call count = %d, want 1", calls)
	}
	if resp.Object != "agent_adapter_authenticate" {
		t.Fatalf("object = %q, want agent_adapter_authenticate", resp.Object)
	}
	if resp.Data.AdapterID != "codex" || resp.Data.Status != agentadapters.AuthenticateStatusAuthenticated || resp.Data.MethodID != agentadapters.ACPAuthMethodAgentLogin {
		t.Fatalf("authenticate response = %#v, want codex authenticated", resp.Data)
	}
	if resp.Data.Path != "/usr/local/bin/codex-acp-adapter" || resp.Data.DurationMS != 12 {
		t.Fatalf("authenticate diagnostics = %#v, want path + duration", resp.Data)
	}
}

func TestAgentAdapterLogoutMapsFailureToUnavailable(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	apiHandler.SetAgentAdapterLogout(func(context.Context, string) (agentadapters.LogoutResult, error) {
		return agentadapters.LogoutResult{}, errors.New("adapter refused logout")
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	recorder := client.mustRequestStatus(http.StatusBadGateway, http.MethodPost, "/hecate/v1/agent-adapters/codex/logout", "")
	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	errBody, _ := body["error"].(map[string]any)
	if errBody == nil {
		t.Fatalf("response missing error body: %s", recorder.Body.String())
	}
	if typ, _ := errBody["type"].(string); typ != errCodeAgentAdapterUnavailable {
		t.Fatalf("error.type = %q, want %q", typ, errCodeAgentAdapterUnavailable)
	}
	if msg, _ := errBody["message"].(string); !strings.Contains(msg, "adapter refused logout") {
		t.Fatalf("error.message = %q, want logout diagnostic", msg)
	}
}

func TestAgentAdapterAuthenticateMapsFailureToUnavailable(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	apiHandler.SetAgentAdapterAuthenticate(func(context.Context, string) (agentadapters.AuthenticateResult, error) {
		return agentadapters.AuthenticateResult{}, errors.New("adapter refused login")
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	recorder := client.mustRequestStatus(http.StatusBadGateway, http.MethodPost, "/hecate/v1/agent-adapters/codex/authenticate", "")
	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	errBody, _ := body["error"].(map[string]any)
	if errBody == nil {
		t.Fatalf("response missing error body: %s", recorder.Body.String())
	}
	if typ, _ := errBody["type"].(string); typ != errCodeAgentAdapterUnavailable {
		t.Fatalf("error.type = %q, want %q", typ, errCodeAgentAdapterUnavailable)
	}
	if msg, _ := errBody["message"].(string); !strings.Contains(msg, "adapter refused login") {
		t.Fatalf("error.message = %q, want authenticate diagnostic", msg)
	}
}

func TestAgentAdapterLogout404OnUnknownAdapter(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	logoutCalls := 0
	apiHandler.SetAgentAdapterLogout(func(context.Context, string) (agentadapters.LogoutResult, error) {
		logoutCalls++
		return agentadapters.LogoutResult{}, nil
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	recorder := client.mustRequestStatus(http.StatusNotFound, http.MethodPost, "/hecate/v1/agent-adapters/no-such-adapter/logout", "")
	if logoutCalls != 0 {
		t.Fatalf("logout call count = %d, want 0 (404 must short-circuit)", logoutCalls)
	}
	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	errBody, _ := body["error"].(map[string]any)
	if errBody == nil {
		t.Fatalf("response missing error body: %s", recorder.Body.String())
	}
	if msg, _ := errBody["message"].(string); !strings.Contains(strings.ToLower(msg), "not found") {
		t.Fatalf("error.message = %q, want substring %q", msg, "not found")
	}
}

func TestAgentAdapterAuthenticate404OnUnknownAdapter(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	apiHandler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	authenticateCalls := 0
	apiHandler.SetAgentAdapterAuthenticate(func(context.Context, string) (agentadapters.AuthenticateResult, error) {
		authenticateCalls++
		return agentadapters.AuthenticateResult{}, nil
	})
	server := NewServer(logger, apiHandler)
	client := newAPITestClient(t, server)

	recorder := client.mustRequestStatus(http.StatusNotFound, http.MethodPost, "/hecate/v1/agent-adapters/no-such-adapter/authenticate", "")
	if authenticateCalls != 0 {
		t.Fatalf("authenticate call count = %d, want 0 (404 must short-circuit)", authenticateCalls)
	}
	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	errBody, _ := body["error"].(map[string]any)
	if errBody == nil {
		t.Fatalf("response missing error body: %s", recorder.Body.String())
	}
	if msg, _ := errBody["message"].(string); !strings.Contains(strings.ToLower(msg), "not found") {
		t.Fatalf("error.message = %q, want substring %q", msg, "not found")
	}
}
