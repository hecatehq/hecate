//go:build real_cli && !hecate_remote

package agentadapters

import (
	"context"
	"os"
	"testing"
)

// Use a disposable profile for the durable session. No prompt or vendor
// credential is needed to exercise a Harness restart.
func TestDeepSeekHarnessACPHandshake(t *testing.T) {
	if os.Getenv("HECATE_DEEPSEEK_HARNESS_HANDSHAKE") != "1" {
		t.Skip("set HECATE_DEEPSEEK_HARNESS_HANDSHAKE=1 with the trusted DeepSeek Harness dsh on PATH")
	}
	home := isolatedAuthHome(t)
	for _, key := range []string{"USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"} {
		t.Setenv(key, home)
	}
	t.Setenv("DEEPSEEK_API_KEY", "")
	t.Setenv(adapterDevOverrideEnv, "")
	t.Setenv(adapterDiscoveryOverrideEnv, "")
	trust := NewExecutableTrustManager("test", NewMemoryExecutableTrustStore())
	ctx := WithExecutableTrust(t.Context(), trust, deepSeekHarnessID)
	status := trust.InspectAdapter(ctx, deepSeekHarnessID)
	if status.Current == nil || status.State != ExecutableTrustStateUnapproved {
		t.Fatal("DeepSeek Harness was not discovered")
	}
	if _, err := trust.Approve(ctx, deepSeekHarnessID, status.Current.IdentityToken, "test"); err != nil {
		t.Fatal(err)
	}
	probe := Probe(ctx, deepSeekHarnessID)
	if !probe.CapabilitiesKnown || !probe.SupportsResumeSession || probe.SupportsAuthenticate || probe.Status != ProbeStatusReady {
		t.Fatalf("unexpected Harness handshake: status=%s stage=%s resume=%t", probe.Status, probe.Stage, probe.SupportsResumeSession)
	}
	manager := NewSessionManager()
	manager.SetExecutableTrustManager(trust)
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })
	req := PrepareSessionRequest{SessionID: "harness", AdapterID: deepSeekHarnessID, Workspace: t.TempDir()}
	first, err := manager.PrepareSession(ctx, req)
	if err != nil || first.NativeSessionID == "" || len(first.ConfigOptions) == 0 {
		t.Fatalf("prepare Harness session: %v", err)
	}
	if err := manager.CloseSession(ctx, req.SessionID); err != nil {
		t.Fatal(err)
	}
	req.PreviousNativeSessionID = first.NativeSessionID
	second, err := manager.PrepareSession(ctx, req)
	if err != nil || !second.SessionResumed || second.NativeSessionID != first.NativeSessionID || len(second.ConfigOptions) == 0 {
		t.Fatalf("resume Harness session: %v", err)
	}
}
