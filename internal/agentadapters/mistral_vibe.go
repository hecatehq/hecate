package agentadapters

import (
	"context"
	"strings"

	acp "github.com/coder/acp-go-sdk"
)

const vibeSignInHint = "Run vibe --setup in Terminal to sign in or configure MISTRAL_API_KEY for Vibe. The Mistral model connection stays separate."

func mistralVibeAdapter() Adapter {
	caps := acpCapabilityMatrix(CapabilityStatusNotSupported, CapabilityStatusAdapterDependent)
	for i := range caps {
		if caps[i].ID == CapabilityPermissions {
			caps[i].Description = "Review individual Vibe actions. Requests to extend Vibe's access outside the workspace are declined."
		}
	}
	return Adapter{
		ID:      "mistral_vibe",
		Name:    "Mistral Vibe",
		Command: "vibe-acp",
		CandidatePaths: []string{
			"${HOME}/.local/bin/vibe-acp",
			"${USERPROFILE}/.local/bin/vibe-acp.exe",
			"/opt/homebrew/bin/vibe-acp",
			"/home/linuxbrew/.linuxbrew/bin/vibe-acp",
			"/usr/local/bin/vibe-acp",
		},
		Kind:               DriverKindACP,
		Description:        "Run the installed Mistral Vibe CLI using its own account and native ACP session.",
		CostMode:           "external",
		DocsURL:            "https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides",
		SupportedRange:     ">=3.2.9",
		NativeSessionScope: NativeSessionScopeDurable,
		LocalOnly:          true,
		Capabilities:       caps,
		CredentialModes: []CredentialMode{
			{
				ID:          CredentialModeLocalLogin,
				Name:        "Local CLI login",
				Description: "Uses the account configured with vibe --setup.",
			},
			{
				ID:          CredentialModeAPIKey,
				Name:        "API key",
				Description: "Uses MISTRAL_API_KEY from the runtime environment.",
				EnvKeys:     []string{"MISTRAL_API_KEY"},
			},
		},
	}
}

// Vibe normally accepts file edits without asking. Request its ask policy
// for new sessions and preserve the operator's tool filters without passing
// through app-server, executable, account or arbitrary configuration overrides.
func withVibePolicy(env, out []string) []string {
	for _, entry := range env {
		key, value, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		switch strings.ToUpper(key) {
		case "VIBE_ENABLED_TOOLS", "VIBE_DISABLED_TOOLS", "VIBE_ENABLED_AGENTS", "VIBE_DISABLED_AGENTS",
			"VIBE_ENABLED_SKILLS", "VIBE_DISABLED_SKILLS", "VIBE_DISABLED_PLUGINS":
			out = append(out, entry)
		case "VIBE_OUTSIDE_WORKDIR":
			if value == "deny" {
				out = append(out, entry)
			}
		case "VIBE_STRICT_CONFIG", "VIBE_DISABLE_CLIENT_HOOKS":
			switch strings.ToLower(strings.TrimSpace(value)) {
			case "1", "true", "yes", "on", "y", "t":
				out = append(out, strings.ToUpper(key)+"=1")
			}
		}
	}
	// The in-process ACP host in 3.2.9 needs the individual settings.
	// Only the standalone server reads the monitoring opt-out directly.
	return append(out, "VIBE_DEFAULT_APPROVAL_POLICY=ask", "VIBE_ENABLE_AUTO_APPROVE=false",
		"VIBE_DISABLE_EXTERNAL_MONITORING=1", "VIBE_ENABLE_TELEMETRY=false",
		"VIBE_ENABLE_OTEL=false", "VIBE_EXPERIMENTS__ENABLE=false")
}

// Vibe's outside-workspace option also has kind allow_once. Match its
// exact standard option IDs and never turn a one-off decision into a
// Vibe policy change or a reusable Hecate grant.
func (c *acpChatClient) vibePermission(ctx context.Context, req acp.RequestPermissionRequest) (acp.RequestPermissionResponse, error) {
	cancelled := acp.RequestPermissionResponse{Outcome: acp.RequestPermissionOutcome{Cancelled: &acp.RequestPermissionOutcomeCancelled{}}}
	turn := c.currentTurn()
	if turn == nil || req.SessionId == "" || req.SessionId != turn.nativeSessionID || ctx.Err() != nil {
		return cancelled, nil
	}
	var allow, reject bool
	for _, option := range req.Options {
		switch option.OptionId {
		case "allow_once":
			if allow || option.Kind != acp.PermissionOptionKindAllowOnce {
				return cancelled, nil
			}
			allow = true
		case "reject_once":
			if reject || option.Kind != acp.PermissionOptionKindRejectOnce {
				return cancelled, nil
			}
			reject = true
		case "allow_once_outside_workspace":
			return cancelled, nil
		}
	}
	if !allow || !reject {
		return cancelled, nil
	}

	// Root requests reference a streamed call. Subagent actions aren't
	// streamed and carry their own title, kind and arguments.
	call := req.ToolCall
	if call.Title.Ptr() == nil {
		var ok bool
		call, ok = turn.pendingToolPermission(call)
		if !ok {
			return cancelled, nil
		}
	} else {
		raw, _ := call.RawInput.Value()
		turn.mu.Lock()
		_, streamed := turn.toolStateByCall[call.ToolCallId]
		turn.mu.Unlock()
		if streamed || strings.TrimSpace(string(call.ToolCallId)) == "" || strings.TrimSpace(*call.Title.Ptr()) == "" ||
			call.Kind.Ptr() == nil || !hasToolArguments(raw) {
			return cancelled, nil
		}
	}
	return c.requestPermission(ctx, acp.RequestPermissionRequest{
		SessionId: req.SessionId,
		ToolCall:  call,
		Options: []acp.PermissionOption{
			{OptionId: "allow_once", Name: "Allow once", Kind: acp.PermissionOptionKindAllowOnce},
			{OptionId: "reject_once", Name: "Deny", Kind: acp.PermissionOptionKindRejectOnce},
		},
	}, true)
}
