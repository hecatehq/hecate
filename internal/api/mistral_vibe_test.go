package api

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/remoteruntime"
)

func TestMistralVibe_RemoteRequestsDoNotReachLocalAgent(t *testing.T) {
	t.Setenv("HECATE_PERSONAL_REMOTE_EXTERNAL_AGENT_LOGINS", "1")
	t.Setenv("MISTRAL_API_KEY", "agent")
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	handler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	ctx := remoteruntime.WithIdentity(t.Context(), remoteruntime.Identity{ActorID: "operator", OrgID: "org", RuntimeID: "runtime"})
	for name, handle := range map[string]http.HandlerFunc{
		"health":       handler.HandleAgentAdapterHealth,
		"probe":        handler.HandleAgentAdapterProbe,
		"approve":      handler.HandleApproveAgentAdapterExecutable,
		"revoke":       handler.HandleRevokeAgentAdapterExecutable,
		"authenticate": handler.HandleAgentAdapterAuthenticate,
		"logout":       handler.HandleAgentAdapterLogout,
	} {
		t.Run(name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/", nil)
			req.SetPathValue("id", "mistral_vibe")
			w := httptest.NewRecorder()
			handle(w, req)
			if w.Code != http.StatusNotFound {
				t.Fatalf("remote request returned %d, want 404", w.Code)
			}
		})
	}
	w := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/hecate/v1/chat/sessions", strings.NewReader(`{"agent_id":"mistral_vibe"}`))
	handler.HandleCreateChatSession(w, req)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "agent_id") {
		t.Fatalf("expected invalid agent before launch, got %d %s", w.Code, w.Body.String())
	}
}
