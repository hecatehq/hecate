//go:build real_cli && !hecate_remote

package agentadapters

import (
	"os"
	"testing"
)

// Only run against an explicitly trusted installation. No prompts, API
// keys, saved Hecate approvals or changes to the operator's Vibe profile.
func TestMistralVibeACPHandshake(t *testing.T) {
	if os.Getenv("HECATE_VIBE_ACP_HANDSHAKE") != "1" {
		t.Skip("set HECATE_VIBE_ACP_HANDSHAKE=1 with vibe-acp on PATH")
	}
	home := isolatedAuthHome(t)
	for _, key := range []string{"USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"} {
		t.Setenv(key, home)
	}
	for _, key := range []string{"MISTRAL_API_KEY", adapterDevOverrideEnv, adapterDiscoveryOverrideEnv} {
		t.Setenv(key, "")
	}
	const id = "mistral_vibe"
	trust := NewExecutableTrustManager("test", NewMemoryExecutableTrustStore())
	ctx := WithExecutableTrust(t.Context(), trust, id)
	status := trust.InspectAdapter(ctx, id)
	if status.Current == nil || status.State != ExecutableTrustStateUnapproved {
		t.Fatal("vibe-acp was not discovered")
	}
	if _, err := trust.Approve(ctx, id, status.Current.IdentityToken, "test"); err != nil {
		t.Fatal(err)
	}
	probe := Probe(ctx, id)
	if !probe.CapabilitiesKnown || !probe.SupportsLoadSession || probe.SupportsAuthenticate ||
		probe.Status != ProbeStatusAuthRequired || probe.Stage != ProbeStageNewSession || probe.Hint != vibeSignInHint {
		t.Fatalf("unexpected Vibe handshake: status=%s stage=%s load=%t", probe.Status, probe.Stage, probe.SupportsLoadSession)
	}
	t.Logf("Vibe advertised session/load. No prompt sent. Startup result: %s", probe.Status)
}
