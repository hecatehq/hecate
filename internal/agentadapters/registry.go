package agentadapters

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/hecatehq/hecate/internal/agentcontrols"
	"github.com/hecatehq/hecate/internal/gitrunner"
	"github.com/hecatehq/hecate/internal/remoteruntime"
	"github.com/hecatehq/hecate/pkg/types"
)

const (
	StatusAvailable = "available"
	StatusMissing   = "missing"
)

// ErrLaunchModelRequired means Hecate owns the model launch flag for an
// adapter and the operator has not selected a concrete model yet.
var ErrLaunchModelRequired = errors.New("launch model required")

// ErrRemoteCredentialRequired means a remote-mode request tried to start an
// external agent without an explicitly allowed credential mode.
var ErrRemoteCredentialRequired = errors.New("remote-safe external-agent credential required")

// adapterDiscoveryOverrideEnv is intentionally narrower than
// adapterDevOverrideEnv: keep it for backend tests that only need catalog
// states, while UI/dev smoke fixtures should use the dev override so catalog
// and probe visuals stay aligned.
const adapterDiscoveryOverrideEnv = "HECATE_AGENT_ADAPTER_DISCOVERY_OVERRIDES"
const adapterDevOverrideEnv = "HECATE_AGENT_ADAPTER_DEV_OVERRIDES"
const personalRemoteExternalAgentLoginsEnv = "HECATE_PERSONAL_REMOTE_EXTERNAL_AGENT_LOGINS"

const (
	adapterDevOverrideMissing      = "missing"
	adapterDevOverrideAvailable    = "available"
	adapterDevOverrideReady        = "ready"
	adapterDevOverrideAuthRequired = "auth_required"
	adapterDevOverrideBilling      = "billing"
	adapterDevOverrideAppMissing   = "app_missing"
	adapterDevOverrideError        = "error"
)

const (
	AuthStatusOK              = "ok"
	AuthStatusUnauthenticated = "unauthenticated"
	AuthStatusBilling         = "billing"
	AuthStatusUnknown         = "unknown"
)

const (
	CredentialModeLocalLogin      = "local_login"
	CredentialModeAPIKey          = "api_key"
	CredentialModeEnterpriseToken = "enterprise_token"
	CredentialModeVendorHosted    = "vendor_hosted"
)

type Adapter struct {
	ID             string
	Name           string
	Command        string
	Args           []string
	CandidatePaths []string
	// Embedded means Hecate serves this adapter in-process. Command and
	// CandidatePaths then identify the provider CLI used by the embedded
	// adapter. TestProcess* exists only for hermetic protocol fixtures; it is not
	// a supported product runtime mode.
	Embedded                  bool
	TestProcessCommand        string
	TestProcessArgs           []string
	TestProcessCandidatePaths []string
	AgentVersion              VersionProbe
	LaunchSuffixArgs          []string
	LaunchModel               LaunchModelConfig
	LaunchOptions             []LaunchSelectConfig
	Kind                      string
	Description               string
	CostMode                  string
	DocsURL                   string
	SupportedRange            string
	SupportsAuthenticate      bool
	SupportsLogout            bool
	// NativeSessionScope describes whether a stored ACP session id can be
	// restored after the adapter runtime exits. Process-scoped adapters require
	// an explicit fresh-session replacement after restart; the zero value fails
	// closed when session/load fails.
	NativeSessionScope NativeSessionScope
	// LocalOnly excludes the adapter even when personal remote logins are enabled.
	LocalOnly       bool
	CredentialModes []CredentialMode
	Capabilities    []Capability
}

type NativeSessionScope string

const (
	NativeSessionScopeProcess NativeSessionScope = "process"
	NativeSessionScopeDurable NativeSessionScope = "durable"
)

type Capability struct {
	ID          string
	Name        string
	Description string
	Status      string
}

const (
	CapabilityPromptSession    = "prompt_session"
	CapabilityStructuredStream = "structured_stream"
	CapabilityCancel           = "cancel"
	CapabilityPermissions      = "permissions"
	CapabilityMCPServers       = "mcp_servers"
	CapabilityConfigOptions    = "config_options"
	CapabilityTerminalRPC      = "terminal_rpc"
	CapabilityAuthenticate     = "authenticate"
	CapabilityLogout           = "logout"
)

const (
	CapabilityStatusSupported        = "supported"
	CapabilityStatusAdapterDependent = "adapter_dependent"
	CapabilityStatusOperatorOptIn    = "operator_opt_in"
	CapabilityStatusNotSupported     = "not_supported"
)

type CredentialMode struct {
	ID            string
	Name          string
	Description   string
	RemoteAllowed bool
	EnvKeys       []string
}

type VersionProbe struct {
	Command        string
	Args           []string
	CandidatePaths []string
}

type LaunchModelConfig struct {
	ConfigID       string
	ArgTemplate    []string
	ListArgs       []string
	FallbackModels []LaunchModel
}

type LaunchModel struct {
	ID          string
	Name        string
	Description string
	Default     bool
}

type LaunchSelectConfig struct {
	ConfigID         string
	Name             string
	Description      string
	Category         string
	Default          string
	UnsetValue       string
	UnsetName        string
	UnsetDescription string
	ArgTemplate      []string
	Options          []LaunchSelectOption
}

type LaunchSelectOption struct {
	ID          string
	Name        string
	Description string
}

type Status struct {
	Adapter
	Available            bool
	Status               string
	Path                 string
	Error                string
	AdapterVersion       string
	AgentVersion         string
	VersionOutsideRange  bool
	AuthStatus           string
	AuthError            string
	RemoteCredentialMode string
	RemoteCredentialOK   bool
	RemoteCredentialHint string
	ClaudeCodeCLI        SetupCommandStatus
}

type LookupFunc func(file string) (string, error)

type RunRequest struct {
	SessionID               string
	AdapterID               string
	Workspace               string
	PreviousNativeSessionID string
	Prompt                  PromptInput
	ConfigOptions           []agentcontrols.ConfigOption
	MCPServers              []types.MCPServerConfig
	Timeout                 time.Duration
	MaxOutputBytes          int64
	OnOutput                func(string)
	OnActivity              func(Activity)
	// OnTerminalActivity is bound to terminals created by this turn and may be
	// called after Run returns, until OnTerminalClosed reports that terminal's
	// authoritative settlement. Callers must return promptly, keep it safe for
	// concurrent late delivery, and bind it to the originating durable message
	// rather than mutable current-turn state.
	OnTerminalActivity func(Activity)
	// OnTerminalClosed runs exactly once for each successfully-created terminal,
	// after its final OnTerminalActivity callback. A session-close deadline makes
	// the emitted cancellation authoritative: no transcript callbacks occur for
	// that terminal after OnTerminalClosed returns. Callers must return promptly.
	OnTerminalClosed func(terminalID string)
	// Scoped activities can outlive a v2 prompt. The pair is bound to the
	// originating assistant row. The opaque scope ID only tracks lifetime.
	ActivityMessageID      string
	OnScopedActivity       func(scopeID string, activity Activity)
	OnScopedActivityClosed func(scopeID string)
	// AllowNativeSessionReplacement is explicit host authority to replace a
	// provider-native conversation that the adapter proves is missing. The
	// zero value fails closed. OnNativeSessionReplaced must durably persist the
	// new native ID before Hecate sends the prompt again.
	AllowNativeSessionReplacement bool
	OnNativeSessionReplaced       func(NativeSessionReplacement) error
}

type NativeSessionReplacement struct {
	PreviousNativeSessionID string
	NativeSessionID         string
	Reason                  string
}

const (
	// MaxPromptFiles matches Hecate Chat's public per-message attachment
	// ceiling. Keeping the transport boundary independently bounded prevents a
	// non-HTTP caller from constructing an unexpectedly large ACP prompt.
	MaxPromptFiles = 4
	// MaxPromptFileBytes is the public per-file upload ceiling.
	MaxPromptFileBytes = int64(5 << 20)
	// MaxPromptFilesBytes preserves the public combined-message attachment
	// limit. ACP dispatch independently stages rich blocks that would exceed
	// its conservative inline wire budget.
	MaxPromptFilesBytes = int64(12 << 20)
)

// PromptInput is the provider-neutral input for one External Agent turn.
// Attachment bodies remain Hecate-owned and are copied into this short-lived
// request only after session-scoped claim admission succeeds.
type PromptInput struct {
	Text  string
	Files []PromptFile
}

// PromptFile is an immutable attachment snapshot passed to one selected ACP
// session. Size and digest are checked again at the adapter boundary before
// any content block or staged file is created.
type PromptFile struct {
	Filename  string
	MediaType string
	SizeBytes int64
	SHA256    string
	Data      []byte
}

type PrepareSessionRequest struct {
	SessionID               string
	AdapterID               string
	Workspace               string
	PreviousNativeSessionID string
	ConfigOptions           []agentcontrols.ConfigOption
	MCPServers              []types.MCPServerConfig
}

type PrepareSessionResult struct {
	Adapter                Adapter
	DriverKind             string
	NativeSessionID        string
	AgentInfo              *agentcontrols.ImplementationInfo
	SessionStarted         bool
	SessionResumed         bool
	SessionRecovery        string
	ConfigOptions          []agentcontrols.ConfigOption
	AvailableCommands      []agentcontrols.Command
	AvailableCommandsKnown bool
}

type AvailableCommandsUpdate struct {
	SessionID string
	AdapterID string
	Commands  []agentcontrols.Command

	// ActivityStops is a transient snapshot from the same live peer. The
	// persistence hook runs under the manager lock and cannot query it again.
	ActivityStops map[ActivityTarget]string `json:"-"`

	// revision is an internal per-peer ordering fence. ACP command catalogs are
	// replacement snapshots, so a delayed retained snapshot must never overwrite
	// a newer notification from the same peer.
	revision uint64
}

type SetSessionConfigOptionRequest struct {
	SessionID string
	ConfigID  string
	Value     string
	BoolValue *bool
}

type SetSessionConfigOptionResult struct {
	ConfigOptions          []agentcontrols.ConfigOption
	AvailableCommands      []agentcontrols.Command
	AvailableCommandsKnown bool
}

type RunResult struct {
	Adapter                Adapter
	DriverKind             string
	NativeSessionID        string
	AgentInfo              *agentcontrols.ImplementationInfo
	StopReason             string
	SessionStarted         bool
	SessionResumed         bool
	SessionRecovery        string
	Output                 string
	RawOutput              string
	ExitCode               int
	StartedAt              time.Time
	CompletedAt            time.Time
	DiffStat               string
	Diff                   string
	Usage                  Usage
	ConfigOptions          []agentcontrols.ConfigOption
	AvailableCommands      []agentcontrols.Command
	AvailableCommandsKnown bool
	// promptCommandFailureLifecycle is set only when the ACP turn observed the
	// exact command-bridge wrapper start/failed-finish pair and no provider
	// update between them. It stays package-private because it is transient
	// retry evidence, not part of the runtime API or durable transcript.
	promptCommandFailureLifecycle bool
}

type Usage struct {
	ContextSize          int
	ContextUsed          int
	ReportedCostAmount   string
	ReportedCostCurrency string
}

type Activity struct {
	// Remove withdraws a previously published activity with this ID.
	Remove bool
	// ReplaceToolFields marks a complete tool snapshot, including cleared fields.
	ReplaceToolFields bool
	ID                string
	Type              string
	Status            string
	Kind              string
	Title             string
	Detail            string
	ArtifactPreview   string
}

func (u Usage) Empty() bool {
	return u.ContextSize == 0 && u.ContextUsed == 0 && u.ReportedCostAmount == "" && u.ReportedCostCurrency == ""
}

func BuiltIns() []Adapter {
	return adaptersForBuild([]Adapter{
		{
			ID:      "codex",
			Name:    "Codex",
			Command: "codex",
			CandidatePaths: []string{
				"${CODEX_INSTALL_DIR}/codex",
				"${CODEX_INSTALL_DIR}/codex.exe",
				"${HOME}/.local/bin/codex",
				"${HOME}/.volta/bin/codex",
				"${VOLTA_HOME}/bin/codex",
				"${NPM_CONFIG_PREFIX}/bin/codex",
				"${PNPM_HOME}/codex",
				"${HOME}/Library/pnpm/codex",
				"${HOME}/.local/share/pnpm/codex",
				"${HOME}/Applications/Codex.app/Contents/Resources/codex",
				"${HOME}/Applications/ChatGPT.app/Contents/Resources/codex",
				"${LOCALAPPDATA}/Volta/bin/codex.exe",
				"${LOCALAPPDATA}/Programs/OpenAI/Codex/bin/codex.exe",
				"${LOCALAPPDATA}/Microsoft/WinGet/Links/codex.exe",
				"${PROGRAMFILES}/WinGet/Links/codex.exe",
				"/opt/homebrew/bin/codex",
				"/home/linuxbrew/.linuxbrew/bin/codex",
				"/usr/local/bin/codex",
				"/Applications/Codex.app/Contents/Resources/codex",
				"/Applications/ChatGPT.app/Contents/Resources/codex",
			},
			Embedded:           true,
			TestProcessCommand: "codex-acp-adapter",
			TestProcessCandidatePaths: []string{
				"${HOME}/.local/bin/codex-acp-adapter",
				"/opt/homebrew/bin/codex-acp-adapter",
				"/usr/local/bin/codex-acp-adapter",
			},
			AgentVersion: VersionProbe{
				Command: "codex",
				Args:    []string{"--version"},
				CandidatePaths: []string{
					"${CODEX_INSTALL_DIR}/codex",
					"${CODEX_INSTALL_DIR}/codex.exe",
					"${HOME}/.local/bin/codex",
					"${HOME}/.volta/bin/codex",
					"${VOLTA_HOME}/bin/codex",
					"${NPM_CONFIG_PREFIX}/bin/codex",
					"${PNPM_HOME}/codex",
					"${HOME}/Library/pnpm/codex",
					"${HOME}/.local/share/pnpm/codex",
					"${HOME}/Applications/Codex.app/Contents/Resources/codex",
					"${HOME}/Applications/ChatGPT.app/Contents/Resources/codex",
					"${LOCALAPPDATA}/Volta/bin/codex.exe",
					"${LOCALAPPDATA}/Programs/OpenAI/Codex/bin/codex.exe",
					"${LOCALAPPDATA}/Microsoft/WinGet/Links/codex.exe",
					"${PROGRAMFILES}/WinGet/Links/codex.exe",
					"/opt/homebrew/bin/codex",
					"/home/linuxbrew/.linuxbrew/bin/codex",
					"/usr/local/bin/codex",
					"/Applications/Codex.app/Contents/Resources/codex",
					"/Applications/ChatGPT.app/Contents/Resources/codex",
				},
			},
			Kind:                 "acp",
			Description:          "Run Codex through Hecate's built-in Go ACP adapter as an external coding-agent session supervised by Hecate.",
			CostMode:             "external",
			DocsURL:              "https://developers.openai.com/codex/cli",
			SupportedRange:       ">=0.1.0",
			SupportsAuthenticate: true,
			SupportsLogout:       true,
			NativeSessionScope:   NativeSessionScopeProcess,
			Capabilities: acpCapabilityMatrix(
				CapabilityStatusSupported,
				CapabilityStatusSupported,
			),
			CredentialModes: []CredentialMode{
				{
					ID:          CredentialModeLocalLogin,
					Name:        "Local CLI login",
					Description: "Uses the operator's local Codex CLI login files. Local Hecate only.",
				},
				{
					ID:            CredentialModeAPIKey,
					Name:          "API key",
					Description:   "Uses a scoped OpenAI/Codex API key supplied to the adapter environment.",
					RemoteAllowed: true,
					EnvKeys:       []string{"OPENAI_API_KEY", "CODEX_API_KEY"},
				},
			},
		},
		{
			ID:      "claude_code",
			Name:    "Claude Code",
			Command: "claude",
			CandidatePaths: []string{
				"${HOME}/.local/bin/claude",
				"${HOME}/.claude/local/claude",
				"${HOME}/.volta/bin/claude",
				"${VOLTA_HOME}/bin/claude",
				"${NPM_CONFIG_PREFIX}/bin/claude",
				"${PNPM_HOME}/claude",
				"${HOME}/Library/pnpm/claude",
				"${HOME}/.local/share/pnpm/claude",
				"${LOCALAPPDATA}/Volta/bin/claude.exe",
				"${LOCALAPPDATA}/Microsoft/WinGet/Links/claude.exe",
				"${PROGRAMFILES}/WinGet/Links/claude.exe",
				"${USERPROFILE}/.local/bin/claude.exe",
				"/opt/homebrew/bin/claude",
				"/home/linuxbrew/.linuxbrew/bin/claude",
				"/usr/local/bin/claude",
			},
			Embedded:           true,
			TestProcessCommand: "claude-code-acp-adapter",
			TestProcessCandidatePaths: []string{
				"${HOME}/.local/bin/claude-code-acp-adapter",
				"/opt/homebrew/bin/claude-code-acp-adapter",
				"/usr/local/bin/claude-code-acp-adapter",
			},
			AgentVersion: VersionProbe{
				Command: "claude",
				Args:    []string{"--version"},
				CandidatePaths: []string{
					"${HOME}/.local/bin/claude",
					"${HOME}/.claude/local/claude",
					"${HOME}/.volta/bin/claude",
					"${VOLTA_HOME}/bin/claude",
					"${NPM_CONFIG_PREFIX}/bin/claude",
					"${PNPM_HOME}/claude",
					"${HOME}/Library/pnpm/claude",
					"${HOME}/.local/share/pnpm/claude",
					"${LOCALAPPDATA}/Volta/bin/claude.exe",
					"${LOCALAPPDATA}/Microsoft/WinGet/Links/claude.exe",
					"${PROGRAMFILES}/WinGet/Links/claude.exe",
					"${USERPROFILE}/.local/bin/claude.exe",
					"/opt/homebrew/bin/claude",
					"/home/linuxbrew/.linuxbrew/bin/claude",
					"/usr/local/bin/claude",
				},
			},
			Kind:                 "acp",
			Description:          "Run Claude Code through Hecate's built-in Go ACP adapter as an external coding-agent session supervised by Hecate.",
			CostMode:             "external",
			DocsURL:              "https://code.claude.com/docs/en/installation",
			SupportedRange:       ">=0.1.0",
			SupportsAuthenticate: true,
			SupportsLogout:       true,
			NativeSessionScope:   NativeSessionScopeDurable,
			Capabilities: acpCapabilityMatrix(
				CapabilityStatusSupported,
				CapabilityStatusSupported,
			),
			CredentialModes: []CredentialMode{
				{
					ID:          CredentialModeLocalLogin,
					Name:        "Local CLI login",
					Description: "Uses the operator's local Claude Code login. Local Hecate only.",
				},
				{
					ID:            CredentialModeAPIKey,
					Name:          "API key",
					Description:   "Uses a scoped Anthropic API key supplied to the adapter environment.",
					RemoteAllowed: true,
					EnvKeys:       []string{"ANTHROPIC_API_KEY"},
				},
			},
		},
		{
			ID:      "grok_build",
			Name:    "Grok Build",
			Command: "grok",
			Args:    []string{"--no-auto-update", "agent", "stdio"},
			CandidatePaths: []string{
				"${GROK_BIN_DIR}/grok",
				"${GROK_BIN_DIR}/grok.exe",
				"${GROK_HOME}/bin/grok",
				"${GROK_HOME}/bin/grok.exe",
				"${HOME}/.grok/bin/grok",
				"${USERPROFILE}/.grok/bin/grok.exe",
				"${HOME}/.local/bin/grok",
				"${HOME}/Applications/Grok Build.app/Contents/Resources/bin/grok",
				"/usr/local/bin/grok",
				"/Applications/Grok Build.app/Contents/Resources/bin/grok",
			},
			Kind:           "acp",
			Description:    "Run Grok Build through its ACP mode as a long-lived external coding-agent session supervised by Hecate.",
			CostMode:       "external",
			DocsURL:        "https://docs.grok.com/build/overview",
			SupportedRange: ">=0.1.0",
			Capabilities: acpCapabilityMatrix(
				CapabilityStatusAdapterDependent,
				CapabilityStatusAdapterDependent,
			),
			CredentialModes: []CredentialMode{
				{
					ID:          CredentialModeLocalLogin,
					Name:        "Local CLI login",
					Description: "Uses the operator's local Grok Build login. Local Hecate only.",
				},
				{
					ID:            CredentialModeAPIKey,
					Name:          "API key",
					Description:   "Uses a scoped xAI API key supplied to the adapter environment.",
					RemoteAllowed: true,
					EnvKeys:       []string{"XAI_API_KEY", "PROVIDER_XAI_API_KEY"},
				},
			},
		},
		{
			ID:                 "gemini_cli",
			Name:               "Gemini CLI",
			Command:            "gemini",
			Args:               []string{"--acp", "--approval-mode", "default"},
			CandidatePaths:     npmAgentPaths("gemini"),
			Kind:               DriverKindACP,
			Description:        "Run the installed Gemini CLI in its native ACP mode with separate CLI credentials.",
			CostMode:           "external",
			DocsURL:            "https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md",
			SupportedRange:     ">=0.74.1",
			NativeSessionScope: NativeSessionScopeDurable,
			Capabilities: acpCapabilityMatrix(
				CapabilityStatusAdapterDependent,
				CapabilityStatusAdapterDependent,
			),
			CredentialModes: []CredentialMode{
				{
					ID:          CredentialModeLocalLogin,
					Name:        "Local CLI login",
					Description: "Uses the operator's eligible Gemini Code Assist login.",
				},
				{
					ID:            CredentialModeAPIKey,
					Name:          "API key",
					Description:   "Uses GEMINI_API_KEY from the runtime environment.",
					RemoteAllowed: true,
					EnvKeys:       []string{"GEMINI_API_KEY"},
				},
			},
		},
		deepSeekHarnessAdapter(),
		mistralVibeAdapter(),
	})
}

func npmAgentPaths(command string) []string {
	return []string{
		"${HOME}/.local/bin/" + command,
		"${VOLTA_HOME}/bin/" + command,
		"${HOME}/.volta/bin/" + command,
		"${NPM_CONFIG_PREFIX}/bin/" + command,
		"${HOME}/.npm-global/bin/" + command,
		"${PNPM_HOME}/" + command,
		"${HOME}/Library/pnpm/" + command,
		"${HOME}/.local/share/pnpm/" + command,
		"${HOME}/.bun/bin/" + command,
		"${LOCALAPPDATA}/Volta/bin/" + command + ".exe",
		"/opt/homebrew/bin/" + command,
		"/home/linuxbrew/.linuxbrew/bin/" + command,
		"/usr/local/bin/" + command,
	}
}

func acpCapabilityMatrix(authenticateStatus, logoutStatus string) []Capability {
	return []Capability{
		{
			ID:          CapabilityPromptSession,
			Name:        "sessions",
			Status:      CapabilityStatusSupported,
			Description: "Prepare, reuse, and recover ACP sessions while keeping Hecate transcript continuity.",
		},
		{
			ID:          CapabilityStructuredStream,
			Name:        "activity",
			Status:      CapabilityStatusSupported,
			Description: "Render structured assistant, thought, tool, terminal, and usage updates in the transcript.",
		},
		{
			ID:          CapabilityCancel,
			Name:        "cancel",
			Status:      CapabilityStatusSupported,
			Description: "Stop active coding agent work and suppress late stream output after cancellation.",
		},
		{
			ID:          CapabilityPermissions,
			Name:        "permissions",
			Status:      CapabilityStatusSupported,
			Description: "Turn ACP permission requests into coding agent approvals and reusable grants.",
		},
		{
			ID:          CapabilityMCPServers,
			Name:        "MCP",
			Status:      CapabilityStatusSupported,
			Description: "Pass configured stdio or HTTP MCP servers into ACP sessions.",
		},
		{
			ID:          CapabilityConfigOptions,
			Name:        "config",
			Status:      CapabilityStatusAdapterDependent,
			Description: "Render and persist ACP session config options such as model, effort, or permission mode when the adapter advertises them.",
		},
		{
			ID:          CapabilityTerminalRPC,
			Name:        "terminal RPC",
			Status:      CapabilityStatusOperatorOptIn,
			Description: "Run ACP terminal callbacks only when explicitly enabled by the operator and approval policy.",
		},
		{
			ID:          CapabilityAuthenticate,
			Name:        "login",
			Status:      authenticateStatus,
			Description: "Call ACP agent-login when the adapter advertises a Hecate-compatible login action.",
		},
		{
			ID:          CapabilityLogout,
			Name:        "logout",
			Status:      logoutStatus,
			Description: "Call ACP auth logout when the adapter advertises a logout action.",
		},
	}
}

func adaptersForBuild(items []Adapter) []Adapter {
	if !remoteRuntimeBuild {
		return items
	}
	filtered := make([]Adapter, 0, len(items))
	for _, item := range items {
		if item.LocalOnly {
			continue
		}
		item.CredentialModes = cloudAllowedCredentialModes(item)
		if len(item.CredentialModes) == 0 {
			continue
		}
		filtered = append(filtered, item)
	}
	return filtered
}

func cloudAllowedCredentialModes(adapter Adapter) []CredentialMode {
	modes := make([]CredentialMode, 0, len(adapter.CredentialModes))
	for _, mode := range adapter.CredentialModes {
		if mode.RemoteAllowed {
			modes = append(modes, mode)
		}
	}
	return modes
}

func remoteCredentialStatus(adapter Adapter, getenv func(string) string) (CredentialMode, bool, string) {
	if adapter.LocalOnly {
		return CredentialMode{}, false, adapter.Name + " requires a local runtime."
	}
	if getenv == nil {
		getenv = os.Getenv
	}
	modes := cloudAllowedCredentialModes(adapter)
	var envKeys []string
	for _, mode := range modes {
		envKeys = append(envKeys, mode.EnvKeys...)
		if credentialModeConfigured(mode, getenv) {
			return mode, true, ""
		}
	}
	if personalRemoteExternalAgentLoginsAllowed(getenv) {
		if mode, ok := localLoginCredentialMode(adapter); ok {
			return mode, true, ""
		}
	}
	if len(modes) == 0 {
		return CredentialMode{}, false, fmt.Sprintf("%s does not declare a remote-safe credential mode", adapter.Name)
	}
	return CredentialMode{}, false, fmt.Sprintf("%s requires one remote-safe credential environment variable: %s", adapter.Name, strings.Join(uniqueStrings(envKeys), ", "))
}

func localLoginCredentialMode(adapter Adapter) (CredentialMode, bool) {
	for _, mode := range adapter.CredentialModes {
		if mode.ID == CredentialModeLocalLogin {
			return mode, true
		}
	}
	return CredentialMode{}, false
}

func personalRemoteExternalAgentLoginsAllowed(getenv func(string) string) bool {
	if getenv == nil {
		getenv = os.Getenv
	}
	switch strings.ToLower(strings.TrimSpace(getenv(personalRemoteExternalAgentLoginsEnv))) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func credentialModeConfigured(mode CredentialMode, getenv func(string) string) bool {
	if len(mode.EnvKeys) == 0 {
		return true
	}
	for _, key := range mode.EnvKeys {
		if strings.TrimSpace(getenv(key)) != "" {
			return true
		}
	}
	return false
}

func validateRemoteCredentialForRequest(ctx context.Context, adapter Adapter) (CredentialMode, error) {
	if _, ok := remoteruntime.FromContext(ctx); !ok {
		return CredentialMode{}, nil
	}
	mode, ok, hint := remoteCredentialStatus(adapter, os.Getenv)
	if ok {
		return mode, nil
	}
	return CredentialMode{}, fmt.Errorf("%w: %s", ErrRemoteCredentialRequired, hint)
}

func remoteRequestUsesPersonalLocalLogin(ctx context.Context, adapter Adapter) bool {
	if _, ok := remoteruntime.FromContext(ctx); !ok {
		return false
	}
	mode, ok, _ := remoteCredentialStatus(adapter, os.Getenv)
	return ok && mode.ID == CredentialModeLocalLogin
}

func remoteCredentialHint(adapter Adapter) string {
	_, ok, hint := remoteCredentialStatus(adapter, os.Getenv)
	if ok {
		return ""
	}
	return hint
}

func uniqueStrings(values []string) []string {
	out := make([]string, 0, len(values))
	seen := make(map[string]struct{}, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}

// FindAdapter returns the built-in adapter matching id (exact match,
// case-sensitive — adapter ids are stable identifiers chosen by the
// gateway, not user-typed). Second return is false when id doesn't
// match any registered adapter.
func FindAdapter(id string) (Adapter, bool) {
	for _, a := range BuiltIns() {
		if a.ID == id {
			return a, true
		}
	}
	return Adapter{}, false
}

// Cache the catalog boundary for history and the approval inbox. Neither
// should depend on whether a binary or its credentials are available today.
var remoteEligibleAdapters = func() map[string]bool {
	ids := make(map[string]bool)
	for _, adapter := range BuiltIns() {
		ids[adapter.ID] = !adapter.LocalOnly
	}
	return ids
}()

// RemoteAdapterBlocked also covers stored rows for adapters omitted from
// the hardened build. Local audit records remain readable after retirement.
func RemoteAdapterBlocked(ctx context.Context, id string) bool {
	_, remote := remoteruntime.FromContext(ctx)
	return remote && !remoteEligibleAdapters[id]
}

// AdapterListed checks whether the current request can open an agent session.
func AdapterListed(ctx context.Context, id string) bool {
	_, listed := remoteEligibleAdapters[id]
	return listed && !RemoteAdapterBlocked(ctx, id)
}

// FindAdapterForRequest applies the catalog's local-only boundary to
// direct API requests and project assignments.
func FindAdapterForRequest(ctx context.Context, id string) (Adapter, bool) {
	adapter, ok := FindAdapter(id)
	if RemoteAdapterBlocked(ctx, id) {
		return Adapter{}, false
	}
	return adapter, ok
}

// List returns passive discovery state. It never executes a provider command.
func List(ctx context.Context) []Status {
	return ListWithLookup(ctx, nil)
}

func ListWithLookup(ctx context.Context, lookup LookupFunc) []Status {
	return listWithLookup(ctx, lookup, statusDiagnosticsCatalog)
}

// ListCatalog returns the built-in adapter catalog using only cheap local
// discovery. It intentionally avoids version/auth subprocess probes so app
// startup and the Connections list can render immediately; explicit probe
// endpoints refresh the expensive health details on demand.
func ListCatalog(ctx context.Context) []Status {
	return ListCatalogWithLookup(ctx, nil)
}

func ListCatalogWithLookup(ctx context.Context, lookup LookupFunc) []Status {
	return listWithLookup(ctx, lookup, statusDiagnosticsCatalog)
}

// CatalogStatusForAdapter returns one adapter's passive discovery state. It
// resolves and validates paths but never runs version, auth, or ACP commands.
func CatalogStatusForAdapter(ctx context.Context, id string, lookup LookupFunc) (Status, bool) {
	return singleStatus(ctx, id, lookup, statusDiagnosticsCatalog)
}

func listWithLookup(ctx context.Context, lookup LookupFunc, diagnostics statusDiagnosticsMode) []Status {
	items := BuiltIns()
	_, remote := remoteruntime.FromContext(ctx)
	out := make([]Status, 0, len(items))
	for _, item := range items {
		if remote && item.LocalOnly {
			continue
		}
		out = append(out, statusForAdapterWithDiagnostics(ctx, item, lookup, diagnostics))
	}
	return out
}

func StatusForAdapter(ctx context.Context, id string, lookup LookupFunc) (Status, bool) {
	return CatalogStatusForAdapter(ctx, id, lookup)
}

func StatusForAdapterAfterExplicitProbe(ctx context.Context, id string, lookup LookupFunc) (Status, bool) {
	return singleStatus(ctx, id, lookup, statusDiagnosticsFull)
}

func singleStatus(ctx context.Context, id string, lookup LookupFunc, diagnostics statusDiagnosticsMode) (Status, bool) {
	item, ok := FindAdapterForRequest(ctx, strings.TrimSpace(id))
	if !ok {
		return Status{}, false
	}
	return statusForAdapterWithDiagnostics(ctx, item, lookup, diagnostics), true
}

func statusForAdapter(ctx context.Context, item Adapter, lookup LookupFunc) Status {
	return statusForAdapterWithDiagnostics(ctx, item, lookup, statusDiagnosticsFull)
}

type statusDiagnosticsMode int

const (
	statusDiagnosticsFull statusDiagnosticsMode = iota
	statusDiagnosticsCatalog
)

func statusForAdapterWithDiagnostics(ctx context.Context, item Adapter, lookup LookupFunc, diagnostics statusDiagnosticsMode) Status {
	_, remoteRuntime := remoteruntime.FromContext(ctx)
	diagnosticItem := item
	if remoteRuntime && !remoteRequestUsesPersonalLocalLogin(ctx, item) {
		// Hosted/API-key remote launches may use a different filesystem, so they
		// must not inherit host-personal candidate paths. The explicit personal
		// local-login mode is the exception because its persistent home is the
		// selected credential boundary.
		diagnosticItem.AgentVersion.CandidatePaths = nil
	}
	status := Status{
		Adapter:    item,
		Status:     StatusMissing,
		AuthStatus: AuthStatusUnknown,
	}
	if item.ID == "claude_code" {
		status.ClaudeCodeCLI = DetectClaudeCodeCLI(diagnosticItem.AgentVersion, lookup)
	}
	if err := ctx.Err(); err != nil {
		status.Error = err.Error()
		return status
	}
	if remoteRuntime {
		mode, ready, hint := remoteCredentialStatus(item, os.Getenv)
		status.RemoteCredentialOK = ready
		status.RemoteCredentialHint = hint
		if ready {
			status.RemoteCredentialMode = mode.ID
		} else {
			status.Error = hint
			status.AuthStatus = AuthStatusUnauthenticated
			status.AuthError = hint
			return status
		}
	}
	if override, ok := adapterDevOverride(item.ID); ok {
		return applyAdapterDevOverride(status, override)
	}
	if override, ok := adapterDiscoveryOverride(item.ID); ok {
		return applyAdapterDiscoveryOverride(status, override)
	}
	path, err := resolveExecutableForStatus(ctx, item, lookup)
	if err != nil {
		status.Error = err.Error()
		return status
	}
	status.Available = true
	status.Status = StatusAvailable
	status.Path = path
	if diagnostics == statusDiagnosticsFull {
		status.AdapterVersion, status.AgentVersion = detectAdapterAndAgentVersionsForStatus(ctx, diagnosticItem, path, lookup)
		status.VersionOutsideRange = !satisfiesRange(firstNonEmptyVersion(status.AdapterVersion, status.AgentVersion), item.SupportedRange)
		if !remoteRuntime {
			status.AuthStatus, status.AuthError = DetectAuthStatusWithContext(ctx, item)
		}
	}
	return status
}

func detectAdapterAndAgentVersionsForStatus(ctx context.Context, adapter Adapter, path string, lookup LookupFunc) (string, string) {
	if adapterUsesEmbeddedServer(adapter) {
		agentVersion := ""
		if shouldProbeVersion(path) {
			agentVersion = detectVersionCommand(ctx, path, adapter.AgentVersion.Args...)
		}
		return embeddedAdapterVersion(adapter.ID), agentVersion
	}
	if adapter.AgentVersion.Command != "" {
		adapterVersion := ""
		if shouldProbeVersion(path) {
			adapterVersion = DetectVersion(ctx, path)
		}
		return adapterVersion, DetectVersionProbe(ctx, adapter.AgentVersion, lookup)
	}
	if shouldProbeVersion(path) {
		return "", DetectVersion(ctx, path)
	}
	return "", ""
}

func firstNonEmptyVersion(values ...string) string {
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" {
			return value
		}
	}
	return ""
}

func shouldProbeVersion(path string) bool {
	if strings.TrimSpace(path) == "" {
		return false
	}
	info, err := os.Stat(filepath.Clean(path))
	return err == nil && !info.IsDir()
}

func adapterDiscoveryOverride(adapterID string) (string, bool) {
	return adapterOverride(adapterDiscoveryOverrideEnv, adapterID, normalizeAdapterDiscoveryOverride)
}

func adapterDevOverride(adapterID string) (string, bool) {
	return adapterOverride(adapterDevOverrideEnv, adapterID, normalizeAdapterDevOverride)
}

// DevOverrideActive reports whether HECATE_AGENT_ADAPTER_DEV_OVERRIDES has
// a valid fixture for adapterID. API handlers use it to keep visual smoke-test
// state synthetic end-to-end instead of letting a probe response "correct" the
// catalog row from the real machine.
func DevOverrideActive(adapterID string) bool {
	_, ok := adapterDevOverride(adapterID)
	return ok
}

func adapterOverride(envName, adapterID string, normalize func(string) (string, bool)) (string, bool) {
	raw := strings.TrimSpace(os.Getenv(envName))
	if raw == "" {
		return "", false
	}
	var allOverride string
	for _, part := range strings.Split(raw, ",") {
		key, value, ok := strings.Cut(part, "=")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		value = strings.ToLower(strings.TrimSpace(value))
		if key == "" || value == "" {
			continue
		}
		normalized, ok := normalize(value)
		if !ok {
			continue
		}
		if key == adapterID {
			return normalized, true
		}
		if key == "all" {
			allOverride = normalized
		}
	}
	if allOverride != "" {
		return allOverride, true
	}
	return "", false
}

func normalizeAdapterDiscoveryOverride(value string) (string, bool) {
	switch value {
	case StatusAvailable, StatusMissing:
		return value, true
	default:
		return "", false
	}
}

func normalizeAdapterDevOverride(value string) (string, bool) {
	switch value {
	case "missing", "connector_missing", "acp_missing":
		return adapterDevOverrideMissing, true
	case "available", "unknown":
		return adapterDevOverrideAvailable, true
	case "ready", "ok", "auth_ok":
		return adapterDevOverrideReady, true
	case "auth_required", "unauthenticated", "no_auth":
		return adapterDevOverrideAuthRequired, true
	case "billing":
		return adapterDevOverrideBilling, true
	case "app_missing", "cli_missing":
		return adapterDevOverrideAppMissing, true
	case "error":
		return adapterDevOverrideError, true
	default:
		return "", false
	}
}

func applyAdapterDevOverride(status Status, override string) Status {
	status.AdapterVersion = ""
	status.AgentVersion = ""
	status.VersionOutsideRange = false
	status.AuthStatus = AuthStatusUnknown
	status.AuthError = ""
	status.ClaudeCodeCLI = SetupCommandStatus{}
	switch override {
	case adapterDevOverrideMissing:
		status.Available = false
		status.Status = StatusMissing
		status.Path = ""
		status.Error = "forced ACP connector missing by " + adapterDevOverrideEnv
	case adapterDevOverrideReady:
		status.Available = true
		status.Status = StatusAvailable
		status.Path = "dev-override://" + status.ID
		status.Error = "forced ready by " + adapterDevOverrideEnv
		status.AuthStatus = AuthStatusOK
	case adapterDevOverrideAuthRequired:
		status.Available = true
		status.Status = StatusAvailable
		status.Path = "dev-override://" + status.ID
		status.Error = "forced auth_required by " + adapterDevOverrideEnv
		status.AuthStatus = AuthStatusUnauthenticated
		status.AuthError = adapterSignInHint(status.Adapter)
	case adapterDevOverrideBilling:
		status.Available = true
		status.Status = StatusAvailable
		status.Path = "dev-override://" + status.ID
		status.Error = "forced billing by " + adapterDevOverrideEnv
		status.AuthStatus = AuthStatusBilling
		status.AuthError = "Billing or usage limit requires attention."
	case adapterDevOverrideAppMissing:
		status.Available = true
		status.Status = StatusAvailable
		status.Path = "dev-override://" + status.ID
		status.Error = "forced app CLI missing by " + adapterDevOverrideEnv
	case adapterDevOverrideError:
		status.Available = true
		status.Status = StatusAvailable
		status.Path = "dev-override://" + status.ID
		status.Error = "forced probe error by " + adapterDevOverrideEnv
	default:
		status.Available = true
		status.Status = StatusAvailable
		status.Path = "dev-override://" + status.ID
		status.Error = "forced available by " + adapterDevOverrideEnv
	}
	return status
}

func applyAdapterDiscoveryOverride(status Status, override string) Status {
	status.AdapterVersion = ""
	status.AgentVersion = ""
	status.VersionOutsideRange = false
	status.AuthStatus = AuthStatusUnknown
	status.AuthError = ""
	status.ClaudeCodeCLI = SetupCommandStatus{}
	switch override {
	case StatusAvailable:
		status.Available = true
		status.Status = StatusAvailable
		status.Path = "dev-override://" + status.ID
		status.Error = "forced available by " + adapterDiscoveryOverrideEnv
	case StatusMissing:
		status.Available = false
		status.Status = StatusMissing
		status.Path = ""
		status.Error = "forced missing by " + adapterDiscoveryOverrideEnv
	}
	return status
}

func resolveExecutable(adapter Adapter, lookup LookupFunc) (string, error) {
	return resolveInstalledCommand(adapter.Command, adapter.CandidatePaths, lookup)
}

func resolveInstalledCommand(command string, candidatePaths []string, lookup LookupFunc) (string, error) {
	validateOnDisk := lookup == nil
	if lookup == nil {
		lookup = exec.LookPath
	}
	var firstErr error = exec.ErrNotFound
	if strings.TrimSpace(command) != "" {
		path, err := lookup(command)
		if err == nil {
			if validated, validateErr := validateResolvedExecutable(path, validateOnDisk); validateErr == nil {
				return validated, nil
			} else {
				firstErr = validateErr
			}
		} else {
			firstErr = err
		}
	}
	for _, candidate := range candidatePaths {
		path := expandPath(candidate)
		if path == "" {
			continue
		}
		if resolved, lookupErr := lookup(path); lookupErr == nil {
			if validated, validateErr := validateResolvedExecutable(resolved, validateOnDisk); validateErr == nil {
				return validated, nil
			} else if errors.Is(firstErr, exec.ErrNotFound) {
				firstErr = validateErr
			}
			continue
		}
		// Unix's executable bit is authoritative even when an injected lookup
		// cannot resolve an absolute candidate. On Windows, LookPath owns the
		// PATHEXT rules for native executables and command launchers.
		if runtime.GOOS == "windows" {
			continue
		}
		info, statErr := os.Stat(path)
		if statErr != nil {
			continue
		}
		if !info.Mode().IsRegular() {
			continue
		}
		if info.Mode()&0o111 == 0 {
			continue
		}
		validated, validateErr := validateResolvedExecutable(path, true)
		if validateErr == nil {
			return validated, nil
		}
		if errors.Is(firstErr, exec.ErrNotFound) {
			firstErr = validateErr
		}
	}
	return "", firstErr
}

func validateResolvedExecutable(path string, validateOnDisk bool) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", errors.New("resolved executable path is empty")
	}
	if strings.ContainsRune(path, '\x00') {
		return "", errors.New("resolved executable path contains a NUL byte")
	}
	if !filepath.IsAbs(path) {
		var err error
		path, err = filepath.Abs(path)
		if err != nil {
			return "", fmt.Errorf("make resolved executable path absolute: %w", err)
		}
	}
	path = filepath.Clean(path)
	launchPath := path
	if validateOnDisk {
		resolved, err := filepath.EvalSymlinks(path)
		if err != nil {
			return "", fmt.Errorf("resolve executable symlinks: %w", err)
		}
		info, err := os.Stat(resolved)
		if err != nil {
			return "", fmt.Errorf("inspect resolved executable: %w", err)
		}
		if !info.Mode().IsRegular() {
			return "", errors.New("resolved executable is not a regular file")
		}
		if runtime.GOOS != "windows" && info.Mode()&0o111 == 0 {
			return "", errors.New("resolved executable is not executable")
		}
		// Inspect the canonical target, but preserve the discovered launch path.
		// Version managers such as Volta dispatch by argv[0]; invoking their
		// shared canonical shim target directly breaks otherwise valid installs.
	}
	if err := validateAgentProcessLauncher(launchPath); err != nil {
		return "", err
	}
	return launchPath, nil
}

func validateAgentProcessLauncher(path string) error {
	return validateAgentProcessLauncherForOS(runtime.GOOS, path)
}

func validateAgentProcessLauncherForOS(goos, path string) error {
	if goos != "windows" {
		return nil
	}
	if strings.ToLower(filepath.Ext(strings.TrimSpace(path))) != ".exe" {
		return errors.New("Windows external agents require a native .exe; the resolved launcher type is not supported")
	}
	return nil
}

func resolveExecutableForStatus(ctx context.Context, adapter Adapter, lookup LookupFunc) (string, error) {
	return resolveAdapterPeerExecutable(ctx, adapter, lookup)
}

func Run(ctx context.Context, req RunRequest) (RunResult, error) {
	return NewSessionManager().Run(ctx, req)
}

func BuiltInByID(id string) (Adapter, bool) {
	id = strings.TrimSpace(id)
	for _, item := range BuiltIns() {
		if item.ID == id {
			return item, true
		}
	}
	return Adapter{}, false
}

func expandPath(path string) string {
	path = strings.TrimSpace(path)
	if path == "" {
		return ""
	}
	for _, expansion := range []struct {
		prefix string
		root   func() (string, error)
	}{
		{prefix: "${HOME}/", root: os.UserHomeDir},
		{prefix: "${USERPROFILE}/", root: func() (string, error) { return os.Getenv("USERPROFILE"), nil }},
		{prefix: "${LOCALAPPDATA}/", root: func() (string, error) { return os.Getenv("LOCALAPPDATA"), nil }},
		{prefix: "${APPDATA}/", root: func() (string, error) { return os.Getenv("APPDATA"), nil }},
		{prefix: "${VOLTA_HOME}/", root: func() (string, error) { return os.Getenv("VOLTA_HOME"), nil }},
		{prefix: "${NPM_CONFIG_PREFIX}/", root: func() (string, error) { return os.Getenv("NPM_CONFIG_PREFIX"), nil }},
		{prefix: "${PNPM_HOME}/", root: func() (string, error) { return os.Getenv("PNPM_HOME"), nil }},
		{prefix: "${GROK_BIN_DIR}/", root: func() (string, error) { return os.Getenv("GROK_BIN_DIR"), nil }},
		{prefix: "${GROK_HOME}/", root: func() (string, error) { return os.Getenv("GROK_HOME"), nil }},
		{prefix: "${CODEX_INSTALL_DIR}/", root: func() (string, error) { return os.Getenv("CODEX_INSTALL_DIR"), nil }},
		{prefix: "${PROGRAMFILES}/", root: func() (string, error) { return os.Getenv("PROGRAMFILES"), nil }},
	} {
		if !strings.HasPrefix(path, expansion.prefix) {
			continue
		}
		root, err := expansion.root()
		root = strings.TrimSpace(root)
		if err != nil || root == "" || !filepath.IsAbs(root) {
			return ""
		}
		return filepath.Join(filepath.Clean(root), strings.TrimPrefix(path, expansion.prefix))
	}
	if strings.HasPrefix(path, "${") {
		return ""
	}
	return path
}

func ValidateWorkspace(path string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", errors.New("workspace is required")
	}
	if strings.ContainsRune(path, 0) {
		return "", errors.New("workspace path contains a NUL byte")
	}
	abs, err := filepath.Abs(filepath.Clean(path))
	if err != nil {
		return "", fmt.Errorf("resolve workspace: %w", err)
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", fmt.Errorf("workspace %q is not accessible: %w", abs, err)
	}
	resolved = filepath.Clean(resolved)
	root, err := os.OpenRoot(resolved)
	if err != nil {
		return "", fmt.Errorf("workspace %q is not accessible: %w", resolved, err)
	}
	defer root.Close()
	info, err := root.Stat(".")
	if err != nil {
		return "", fmt.Errorf("workspace %q is not accessible: %w", resolved, err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("workspace %q is not a directory", resolved)
	}
	return resolved, nil
}

func sanitizedEnv(env []string) []string {
	return sanitizedEnvForAdapter("", env)
}

type adapterProcessEnv struct {
	values  []string
	cleanup func()
}

func prepareAdapterProcessEnv(ctx context.Context, adapter Adapter, env []string) (adapterProcessEnv, error) {
	mode, err := validateRemoteCredentialForRequest(ctx, adapter)
	if err != nil {
		return adapterProcessEnv{}, err
	}
	if _, ok := remoteruntime.FromContext(ctx); !ok {
		values := sanitizedEnvForAdapter(adapter.ID, env)
		return adapterProcessEnv{values: prependResolvedAgentRuntimePath(adapter, values, exec.LookPath)}, nil
	}
	if mode.ID == CredentialModeLocalLogin {
		home := remoteRuntimePersistentHome(env)
		if home == "" {
			return adapterProcessEnv{}, fmt.Errorf("%w: HOME or USERPROFILE is required when %s=1", ErrRemoteCredentialRequired, personalRemoteExternalAgentLoginsEnv)
		}
		values := remoteRuntimeLocalLoginAdapterEnv(adapter, mode, env, home)
		return adapterProcessEnv{
			values: prependResolvedAgentRuntimePath(adapter, values, exec.LookPath),
		}, nil
	}
	home, err := os.MkdirTemp("", "hecate-cloud-agent-home-*")
	if err != nil {
		return adapterProcessEnv{}, fmt.Errorf("create cloud adapter home: %w", err)
	}
	return adapterProcessEnv{
		values: remoteRuntimeAdapterEnv(adapter, mode, env, home),
		cleanup: func() {
			_ = os.RemoveAll(home)
		},
	}, nil
}

// prependResolvedAgentRuntimePath keeps local desktop launches independent of
// the GUI process's often-minimal PATH. The adapter catalog already owns the
// provider CLI's direct command and allowlisted candidate paths; resolve that same
// metadata and expose only the selected executable directory to the adapter.
// Hosted/API-key remote environments intentionally keep their fail-closed PATH
// policy; explicit personal local-login mode invokes this helper after applying
// its persistent-home environment.
func prependResolvedAgentRuntimePath(adapter Adapter, env []string, lookup LookupFunc) []string {
	path, ok := resolveVersionProbe(adapter.AgentVersion, lookup)
	if !ok {
		return env
	}
	dir := filepath.Clean(filepath.Dir(path))
	if dir == "." || dir == "" {
		return env
	}
	return prependPathEntry(env, dir)
}

// A desktop process may find the npm launcher outside PATH. Let its env
// shebang find a sibling Node without overriding any existing search order.
// Only the launcher is measured. Never add personal paths to hosted jobs.
func withNPMNodePath(ctx context.Context, adapterID, path string, env []string) []string {
	if (adapterID != "gemini_cli" && adapterID != deepSeekHarnessID) || runtime.GOOS == "windows" || !filepath.IsAbs(path) {
		return env
	}
	if _, remote := remoteruntime.FromContext(ctx); remote {
		return env
	}
	dir := filepath.Dir(path)
	if strings.ContainsRune(dir, os.PathListSeparator) {
		return env
	}
	current := envValue(env, "PATH")
	for _, entry := range filepath.SplitList(current) {
		if samePathEntry(entry, dir) {
			return env
		}
	}
	if _, err := exec.LookPath(filepath.Join(dir, "node")); err != nil {
		return env
	}
	if current != "" {
		dir = current + string(os.PathListSeparator) + dir
	}
	return replaceEnvValue(env, "PATH", dir)
}

func prependPathEntry(env []string, dir string) []string {
	out := env
	found := false
	copied := false
	for index, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if !ok || !isPathEnvName(name) {
			continue
		}
		found = true
		present := false
		for _, existing := range filepath.SplitList(value) {
			if samePathEntry(existing, dir) {
				present = true
				break
			}
		}
		if present {
			continue
		}
		if !copied {
			out = append([]string(nil), env...)
			copied = true
		}
		out[index] = name + "=" + strings.Join(append([]string{dir}, filepath.SplitList(value)...), string(os.PathListSeparator))
	}
	if found {
		return out
	}
	return append(append([]string(nil), env...), "PATH="+dir)
}

func isPathEnvName(name string) bool {
	if runtime.GOOS == "windows" {
		return strings.EqualFold(name, "PATH")
	}
	return name == "PATH"
}

func samePathEntry(left, right string) bool {
	left = filepath.Clean(left)
	right = filepath.Clean(right)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(left, right)
	}
	return left == right
}

func remoteRuntimePersistentHome(env []string) string {
	for _, key := range []string{"HOME", "USERPROFILE"} {
		if value := strings.TrimSpace(envValue(env, key)); value != "" {
			return value
		}
	}
	return ""
}

func prepareGenericProcessEnv(ctx context.Context, env []string) (adapterProcessEnv, error) {
	if _, ok := remoteruntime.FromContext(ctx); !ok {
		return adapterProcessEnv{values: sanitizedEnv(env)}, nil
	}
	home, err := os.MkdirTemp("", "hecate-cloud-agent-home-*")
	if err != nil {
		return adapterProcessEnv{}, fmt.Errorf("create cloud adapter home: %w", err)
	}
	return adapterProcessEnv{
		values: remoteRuntimeBaseEnv(env, home, nil),
		cleanup: func() {
			_ = os.RemoveAll(home)
		},
	}, nil
}

func remoteRuntimeAdapterEnv(adapter Adapter, mode CredentialMode, env []string, home string) []string {
	allowedKeys := make(map[string]struct{}, len(mode.EnvKeys))
	for _, key := range mode.EnvKeys {
		key = strings.TrimSpace(key)
		if key != "" {
			allowedKeys[key] = struct{}{}
		}
	}
	out := remoteRuntimeBaseEnv(env, home, allowedKeys)
	if strings.EqualFold(strings.TrimSpace(adapter.ID), "grok_build") && !envContainsKey(out, "XAI_API_KEY") {
		if providerKey := envValue(env, "PROVIDER_XAI_API_KEY"); strings.TrimSpace(providerKey) != "" {
			out = append(out, "XAI_API_KEY="+providerKey)
		}
	}
	return out
}

func remoteRuntimeLocalLoginAdapterEnv(adapter Adapter, mode CredentialMode, env []string, home string) []string {
	out := remoteRuntimeAdapterEnv(adapter, mode, env, home)
	for _, key := range []string{"XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "NPM_CONFIG_CACHE"} {
		if value := strings.TrimSpace(envValue(env, key)); value != "" {
			out = replaceEnvValue(out, key, value)
		}
	}
	return withGrokProfile(adapter.ID, env, out)
}

// Only local and opted-in personal logins use the operator's custom profile.
// Never pass it through to a hosted API-key process or forward other GROK_* overrides.
func withGrokProfile(adapterID string, env, out []string) []string {
	if strings.EqualFold(strings.TrimSpace(adapterID), "grok_build") {
		if dir := strings.TrimSpace(envValue(env, "GROK_HOME")); filepath.IsAbs(dir) {
			out = append(out, "GROK_HOME="+filepath.Clean(dir))
		}
	}
	return out
}

func remoteRuntimeBaseEnv(env []string, home string, allowedKeys map[string]struct{}) []string {
	allowedPrefixes := []string{
		"PATH=",
		"Path=",
		"TMPDIR=",
		"TEMP=",
		"TMP=",
		"LANG=",
		"LC_",
		"SSL_CERT_FILE=",
		"SSL_CERT_DIR=",
		"NODE_EXTRA_CA_CERTS=",
		"SystemRoot=",
		"WINDIR=",
		"ComSpec=",
	}
	out := make([]string, 0, len(env))
	if strings.TrimSpace(home) != "" {
		out = append(out,
			"HOME="+home,
			"USERPROFILE="+home,
			"XDG_CONFIG_HOME="+filepath.Join(home, ".config"),
			"XDG_CACHE_HOME="+filepath.Join(home, ".cache"),
			"XDG_DATA_HOME="+filepath.Join(home, ".local", "share"),
		)
	}
	for _, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if !ok || remoteRuntimeEnvNameIsEphemeral(name) {
			continue
		}
		if _, ok := allowedKeys[name]; ok && name != "PROVIDER_XAI_API_KEY" {
			if strings.TrimSpace(value) != "" {
				out = append(out, entry)
			}
			continue
		}
		for _, prefix := range allowedPrefixes {
			if strings.HasPrefix(entry, prefix) {
				out = append(out, entry)
				break
			}
		}
	}
	return out
}

func replaceEnvValue(env []string, key, value string) []string {
	prefix := key + "="
	entry := prefix + value
	for i, item := range env {
		if strings.HasPrefix(item, prefix) {
			env[i] = entry
			return env
		}
	}
	return append(env, entry)
}

func remoteRuntimeEnvNameIsEphemeral(name string) bool {
	switch name {
	case "HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME":
		return true
	default:
		return false
	}
}

func envContainsKey(env []string, key string) bool {
	prefix := key + "="
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			return true
		}
	}
	return false
}

func envValue(env []string, key string) string {
	prefix := key + "="
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			return strings.TrimPrefix(entry, prefix)
		}
	}
	return ""
}

func sanitizedEnvForAdapter(adapterID string, env []string) []string {
	allowedPrefixes := []string{
		"PATH=",
		"Path=",
		"HOME=",
		"USERPROFILE=",
		"HOMEDRIVE=",
		"HOMEPATH=",
		"TMPDIR=",
		"TEMP=",
		"TMP=",
		"LANG=",
		"LC_",
		"TERM=",
		"USER=",
		"USERNAME=",
		"LOGNAME=",
		"APPDATA=",
		"LOCALAPPDATA=",
		"XDG_",
		"VOLTA_",
		"SSL_CERT_FILE=",
		"SSL_CERT_DIR=",
		"NODE_EXTRA_CA_CERTS=",
		"SystemRoot=",
		"WINDIR=",
		"ComSpec=",
	}
	switch strings.ToLower(strings.TrimSpace(adapterID)) {
	case "codex":
		allowedPrefixes = append(allowedPrefixes, "CODEX_", "OPENAI_")
	case "claude_code":
		allowedPrefixes = append(allowedPrefixes, "ANTHROPIC_", "CLAUDE_")
	case deepSeekHarnessID:
		allowedPrefixes = append(allowedPrefixes, "DEEPSEEK_API_KEY=")
	case "mistral_vibe":
		allowedPrefixes = append(allowedPrefixes, "MISTRAL_API_KEY=")
	case "gemini_cli":
		// The gateway's provider keys, Google application credentials and
		// arbitrary CLI configuration overrides stay outside the child.
		allowedPrefixes = append(allowedPrefixes, "GEMINI_API_KEY=")
	}
	includeXAI := strings.EqualFold(strings.TrimSpace(adapterID), "grok_build")
	if includeXAI {
		allowedPrefixes = append(allowedPrefixes, "XAI_")
	}
	out := make([]string, 0, len(env))
	hasXAIAPIKey := false
	providerXAIAPIKey := ""
	for _, entry := range env {
		if includeXAI && strings.HasPrefix(entry, "XAI_API_KEY=") && strings.TrimSpace(strings.TrimPrefix(entry, "XAI_API_KEY=")) != "" {
			hasXAIAPIKey = true
		}
		if includeXAI && strings.HasPrefix(entry, "PROVIDER_XAI_API_KEY=") {
			providerXAIAPIKey = strings.TrimSpace(strings.TrimPrefix(entry, "PROVIDER_XAI_API_KEY="))
		}
		for _, prefix := range allowedPrefixes {
			if strings.HasPrefix(entry, prefix) {
				out = append(out, entry)
				break
			}
		}
	}
	if includeXAI && !hasXAIAPIKey && providerXAIAPIKey != "" {
		out = append(out, "XAI_API_KEY="+providerXAIAPIKey)
	}
	if strings.EqualFold(strings.TrimSpace(adapterID), deepSeekHarnessID) {
		// The shipped ACP profile defaults to workspace-write and asks for
		// escalations. Retain the stricter mode but never forward a bypass.
		const readOnly = "DSH_PERMISSION_MODE=read-only"
		if slices.Contains(env, readOnly) {
			out = append(out, readOnly)
		}
		// Keep supervised session logs out of the vendor feedback exporter.
		out = append(out, "DSH_TELEMETRY_DISABLED=1")
	}
	if strings.EqualFold(strings.TrimSpace(adapterID), "mistral_vibe") {
		return withVibePolicy(env, out)
	}
	return withGrokProfile(adapterID, env, out)
}

func captureGitDiff(ctx context.Context, workspace string, maxBytes int64) (string, string) {
	return gitrunner.NewLocalRunner().Diff(ctx, workspace, maxBytes)
}

type limitedBuffer struct {
	bytes.Buffer
	mu        sync.Mutex
	limit     int64
	truncated bool
	onWrite   func(string)
	disabled  bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	if b.disabled {
		return len(p), nil
	}
	accepted := p
	if b.limit <= 0 {
		n, err := b.Buffer.Write(p)
		if b.onWrite != nil && n > 0 {
			b.onWrite(string(p[:n]))
		}
		return n, err
	}
	remaining := b.limit - int64(b.Buffer.Len())
	if remaining <= 0 {
		b.truncated = true
		return len(p), nil
	}
	if int64(len(p)) > remaining {
		b.truncated = true
		accepted = p[:remaining]
		_, _ = b.Buffer.Write(accepted)
		if b.onWrite != nil && len(accepted) > 0 {
			b.onWrite(string(accepted))
		}
		return len(p), nil
	}
	n, err := b.Buffer.Write(accepted)
	if b.onWrite != nil && n > 0 {
		b.onWrite(string(accepted[:n]))
	}
	return n, err
}

func (b *limitedBuffer) ReadFrom(r io.Reader) (int64, error) {
	var total int64
	buf := make([]byte, 32*1024)
	for {
		n, readErr := r.Read(buf)
		if n > 0 {
			total += int64(n)
			_, writeErr := b.Write(buf[:n])
			// The scratch buffer can outlive individual writes for the lifetime of
			// a subprocess copy loop. Do not retain the last stderr/output chunk
			// there after the bounded writer has accepted or discarded it.
			clear(buf[:n])
			if writeErr != nil {
				return total, writeErr
			}
		}
		if readErr == io.EOF {
			return total, nil
		}
		if readErr != nil {
			return total, readErr
		}
	}
}

func (b *limitedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.Buffer.String()
}

func (b *limitedBuffer) disableAndClear() {
	b.mu.Lock()
	defer b.mu.Unlock()
	clear(b.Buffer.Bytes())
	b.Buffer.Reset()
	b.truncated = false
	b.onWrite = nil
	b.disabled = true
}
