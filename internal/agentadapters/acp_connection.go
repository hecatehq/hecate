package agentadapters

import (
	"context"
	acp "github.com/coder/acp-go-sdk"
)

// acpSessionConnection is Hecate's session boundary. The stable SDK and the
// experimental v2 projection both preserve the existing turn/approval owners.
type acpSessionConnection interface {
	Initialize(context.Context, acp.InitializeRequest) (acp.InitializeResponse, error)
	NewSession(context.Context, acp.NewSessionRequest) (acp.NewSessionResponse, error)
	LoadSession(context.Context, acp.LoadSessionRequest) (acp.LoadSessionResponse, error)
	Prompt(context.Context, acp.PromptRequest) (acp.PromptResponse, error)
	Cancel(context.Context, acp.CancelNotification) error
	CloseSession(context.Context, acp.CloseSessionRequest) (acp.CloseSessionResponse, error)
	DeleteSession(context.Context, acp.DeleteSessionRequest) (acp.DeleteSessionResponse, error)
	SetSessionConfigOption(context.Context, acp.SetSessionConfigOptionRequest) (acp.SetSessionConfigOptionResponse, error)
}
