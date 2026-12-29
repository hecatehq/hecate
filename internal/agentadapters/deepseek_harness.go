package agentadapters

import (
	"context"
	"errors"

	acp "github.com/coder/acp-go-sdk"
)

const (
	deepSeekHarnessID         = "deepseek_harness"
	deepSeekHarnessSignInHint = "Configure the Harness ACP profile or set DEEPSEEK_API_KEY for the Hecate runtime. The DeepSeek model connection uses a separate key."
	deepSeekHarnessSetupHint  = "Install @deepseek-ai/dsh with a supported Node version. Check that dsh is the DeepSeek Harness launcher before approving it."
)

func deepSeekHarnessAdapter() Adapter {
	capabilities := acpCapabilityMatrix(CapabilityStatusNotSupported, CapabilityStatusNotSupported)
	for i, cap := range capabilities {
		switch cap.ID {
		case CapabilityPermissions:
			capabilities[i].Description = "Use one-time decisions for permission requests sent by DeepSeek Harness."
		case CapabilityTerminalRPC:
			capabilities[i].Status = CapabilityStatusNotSupported
			capabilities[i].Description = "Harness runs its own tools on the local host."
		}
	}
	return Adapter{
		ID:                 deepSeekHarnessID,
		Name:               "DeepSeek Harness",
		Command:            "dsh",
		Args:               []string{"--profile", "acp"},
		CandidatePaths:     npmAgentPaths("dsh"),
		Kind:               DriverKindACP,
		Description:        "Run the installed DeepSeek Harness with its local ACP profile.",
		CostMode:           "external",
		DocsURL:            "https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/README.md",
		SupportedRange:     ">=0.4.0-rc.1",
		NativeSessionScope: NativeSessionScopeDurable,
		Capabilities:       capabilities,
		LocalOnly:          true,
		// The native session store belongs to the local profile. A temporary
		// remote home cannot restore it after the agent process exits.
		CredentialModes: []CredentialMode{{
			ID: CredentialModeAPIKey, Name: "Harness API key",
			Description: deepSeekHarnessSignInHint,
			EnvKeys:     []string{"DEEPSEEK_API_KEY"},
		}},
	}
}

// dsh is also the name of unrelated programs. In addition to approval of
// the launcher, require the Harness profile's handshake before creating a
// session or disclosing the workspace's MCP configuration or prompt.
func checkDeepSeekHarnessACP(init acp.InitializeResponse) error {
	caps := init.AgentCapabilities.SessionCapabilities
	if init.ProtocolVersion != acp.ProtocolVersionNumber || init.AgentInfo == nil ||
		init.AgentInfo.Name != "deepseek-harness-acp" || caps.Resume == nil || caps.Close == nil {
		return errors.New("expected DeepSeek Harness with ACP session/resume and session/close support. Check the dsh executable and acp profile")
	}
	return nil
}

// The profile can echo provider details and plugin input in RPC errors.
// Translate those failures before logging or exposing them to a client.
func harnessError(err error, advice string) error {
	if err == nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return errors.New("DeepSeek Harness " + advice)
}

type harnessConnection struct{ *acp.ClientSideConnection }

func (c harnessConnection) Initialize(ctx context.Context, req acp.InitializeRequest) (acp.InitializeResponse, error) {
	resp, err := c.ClientSideConnection.Initialize(ctx, req)
	if err != nil {
		return resp, harnessError(err, "could not initialize. "+deepSeekHarnessSetupHint)
	}
	return resp, checkDeepSeekHarnessACP(resp)
}

func (c harnessConnection) NewSession(ctx context.Context, req acp.NewSessionRequest) (acp.NewSessionResponse, error) {
	resp, err := c.ClientSideConnection.NewSession(ctx, req)
	return resp, harnessError(err, "could not open a session. Check the workspace and ACP profile.")
}

// Harness restores the session without replay. Hecate owns the visible history.
func (c harnessConnection) LoadSession(ctx context.Context, req acp.LoadSessionRequest) (acp.LoadSessionResponse, error) {
	res, err := c.ResumeSession(ctx, acp.ResumeSessionRequest{
		SessionId: req.SessionId, Cwd: req.Cwd, McpServers: req.McpServers,
	})
	return acp.LoadSessionResponse{ConfigOptions: res.ConfigOptions, Modes: res.Modes}, harnessError(err, "could not resume the saved session. Check the original workspace and profile before starting a new conversation.")
}

func (c harnessConnection) SetSessionConfigOption(ctx context.Context, req acp.SetSessionConfigOptionRequest) (acp.SetSessionConfigOptionResponse, error) {
	resp, err := c.ClientSideConnection.SetSessionConfigOption(ctx, req)
	return resp, harnessError(err, "could not apply this option. Check the model and ACP profile.")
}

func (c harnessConnection) Prompt(ctx context.Context, req acp.PromptRequest) (acp.PromptResponse, error) {
	resp, err := c.ClientSideConnection.Prompt(ctx, req)
	return resp, harnessError(err, "could not complete the request. "+deepSeekHarnessSignInHint+" Check the workspace before retrying. Harness may have queued the message.")
}

func (c harnessConnection) DeleteSession(context.Context, acp.DeleteSessionRequest) (acp.DeleteSessionResponse, error) {
	// Leave profile-owned logs alone. The supervisor falls back to close.
	return acp.DeleteSessionResponse{}, acp.NewMethodNotFound(acp.AgentMethodSessionDelete)
}

// Harness sends only a toolCallId after its ordered tool_call notification.
// Never approve an unknown call, a different session or a durable option.
func (c *acpChatClient) deepSeekHarnessPermission(ctx context.Context, params acp.RequestPermissionRequest) (acp.RequestPermissionResponse, error) {
	cancelled := acp.RequestPermissionResponse{Outcome: acp.RequestPermissionOutcome{Cancelled: &acp.RequestPermissionOutcomeCancelled{}}}
	turn := c.currentTurn()
	if turn == nil || params.SessionId == "" || params.SessionId != turn.nativeSessionID || len(params.Options) != 2 {
		return cancelled, nil
	}
	var allow, reject bool
	for _, opt := range params.Options {
		switch {
		case opt.OptionId == "allow-once" && opt.Kind == acp.PermissionOptionKindAllowOnce:
			allow = true
		case opt.OptionId == "reject-once" && opt.Kind == acp.PermissionOptionKindRejectOnce:
			reject = true
		}
	}
	call, ok := turn.pendingToolPermission(params.ToolCall)
	if !allow || !reject || !ok {
		return cancelled, nil
	}
	params.ToolCall = call
	return c.requestPermission(ctx, params, true)
}
