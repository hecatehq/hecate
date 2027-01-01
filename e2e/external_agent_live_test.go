//go:build e2e && real_cli

package e2e

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// Unlike the fixture test this spends vendor quota and can add a conversation
// to the selected CLI's history. Require a separately reviewed executable
// identity, not merely a command name or a fresh discovery result.
func TestExternalAgentInstalledExecutionE2E(t *testing.T) {
	if os.Getenv("HECATE_E2E_REAL_AGENT") != "1" {
		t.Skip("set HECATE_E2E_REAL_AGENT=1 and pin the reviewed adapter, path and identity")
	}
	id, path := os.Getenv("HECATE_E2E_AGENT_ID"), os.Getenv("HECATE_E2E_AGENT_PATH")
	identity := os.Getenv("HECATE_E2E_AGENT_IDENTITY")
	if id == "" || !filepath.IsAbs(path) || identity == "" {
		t.Fatal("require HECATE_E2E_AGENT_ID, absolute HECATE_E2E_AGENT_PATH and HECATE_E2E_AGENT_IDENTITY")
	}
	// Use a disposable Hecate database but allow the vendor CLI to see
	// the operator's local login profile. Do not copy API keys or overrides.
	var env []string
	for _, key := range []string{"PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "GROK_HOME"} {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	base := gatewayServerWithEnv(t, env, "HECATE_BACKEND=sqlite", "HECATE_AGENT_ADAPTER_APPROVAL_MODE=deny")
	if externalAgentIdentity(t, base, id, path) != identity {
		t.Fatal("the installed app differs from the reviewed identity; no approval granted")
	}
	approveExternalAgentIdentity(t, base, id, identity)
	create := fmt.Sprintf(`{"agent_id":%q,"workspace":%q}`, id, t.TempDir())
	exerciseExternalAgent(t, base, create, nil)
}
