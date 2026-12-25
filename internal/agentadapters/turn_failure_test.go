package agentadapters

import (
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"testing"

	acp "github.com/coder/acp-go-sdk"
	"github.com/hecatehq/hecate/internal/agentcontrols"
)

func TestDescribeTurnFailure_RequiresTypedEvidence(t *testing.T) {
	t.Parallel()

	auth := acp.NewAuthRequired(map[string]string{"detail": "private text"})
	missing := acp.NewRequestError(-32000, "prompt command failed", map[string]string{"errorKind": "native_session_missing"})
	for _, tt := range []struct {
		name string
		err  error
		want agentcontrols.FailureKind
	}{
		{"app unapproved", ErrExecutableTrustRequired, agentcontrols.FailureAppUnapproved},
		{"app changed", fmt.Errorf("wrapped: %w", ErrExecutableIdentityChanged), agentcontrols.FailureAppChanged},
		{"identity unavailable", ErrExecutableIdentityUnavailable, agentcontrols.FailureAppUnavailable},
		{"app missing", exec.ErrNotFound, agentcontrols.FailureAppUnavailable},
		{"remote credentials", fmt.Errorf("%w: private text", ErrRemoteCredentialRequired), agentcontrols.FailureRemoteCredentialRequired},
		{"auth", auth, agentcontrols.FailureAuthRequired},
		{"wrapped auth", fmt.Errorf("initialize: %w", auth), agentcontrols.FailureAuthRequired},
		{"native conversation missing", missing, agentcontrols.FailureNativeSessionMissing},
		{"wrapped session failure", fmt.Errorf("wrapped: %w", missing), ""},
		{"untrusted error text", errors.New(acp.NewAuthRequired(nil).Error()), ""},
		{"untrusted error kind", acp.NewRequestError(-32000, "prompt command failed", map[string]string{"errorKind": "auth_required"}), ""},
		{"untrusted executable claim", acp.NewRequestError(-32000, "prompt command failed", map[string]string{"error": ErrExecutableIdentityChanged.Error()}), ""},
		{"wrong auth code", acp.NewRequestError(-32603, "Authentication required", nil), ""},
		{"multiple failures", errors.Join(auth, errors.New("cleanup failed")), ""},
		{"wrapped multiple failures", fmt.Errorf("wrapped: %w", errors.Join(auth, errors.New("cleanup failed"))), ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			for _, adapter := range BuiltIns() {
				message, kind := DescribeTurnFailure(adapter.Name, tt.err)
				if kind != tt.want || message == "" {
					t.Fatalf("%s: message=%q kind=%q, want %q", adapter.Name, message, kind, tt.want)
				}
				if strings.Contains(message, "private text") {
					t.Fatalf("recovery guidance leaked private data: %s", message)
				}
			}
		})
	}
}
