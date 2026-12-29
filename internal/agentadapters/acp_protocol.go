package agentadapters

import (
	"path/filepath"
	"regexp"
	"strings"

	"github.com/hecatehq/hecate/internal/acpprotocol"
)

type peerOptions struct {
	v2       bool
	resumeID string
}

// Select once before launching either end. Never downgrade in response to a
// protocol error or a prompt whose delivery might already be complete.
func optionsForSession(adapter Adapter, req RunRequest) peerOptions {
	return peerOptions{v2: useACPV2(adapter, req), resumeID: strings.TrimSpace(req.PreviousNativeSessionID)}
}

func useACPV2(adapter Adapter, req RunRequest) bool {
	if !adapterUsesEmbeddedServer(adapter) {
		return false
	}
	var key string
	switch adapter.ID {
	case "codex":
		key = "HECATE_ACP_CODEX_PROTOCOL"
	case "claude_code":
		key = "HECATE_ACP_CLAUDE_CODE_PROTOCOL"
	default:
		return false
	}
	switch acpprotocol.Selection(key) {
	case acpprotocol.V1:
		return false
	case acpprotocol.V2:
		return true
	}
	// A prepared Claude ID may precede the very first provider turn.
	// Only v1 can prove that a missing conversation prevented execution.
	// Keep that recovery path if the host explicitly authorized it.
	if adapter.ID == "claude_code" && req.AllowNativeSessionReplacement && req.OnNativeSessionReplaced != nil && strings.TrimSpace(req.PreviousNativeSessionID) != "" {
		return false
	}
	// V1 accepts PATH commands. In automatic mode preserve existing stdio
	// configurations without resolving executables on behalf of the provider.
	for _, server := range req.MCPServers {
		if cmd := strings.TrimSpace(server.Command); strings.TrimSpace(server.URL) == "" && cmd != "" && !filepath.IsAbs(cmd) {
			return false
		}
	}
	return true
}

// Early v2 builds stored the kit's 26-character rand.Text ID. It could
// only identify a session inside that particular adapter process. Never
// silently discard a UUID or another unrecognized durable identifier.
var legacyClaudeID = regexp.MustCompile(`^[A-Z2-7]{26}$`)

func legacyClaudeSession(adapter Adapter, id string) bool {
	return adapter.ID == "claude_code" && adapterUsesEmbeddedServer(adapter) && legacyClaudeID.MatchString(id)
}
