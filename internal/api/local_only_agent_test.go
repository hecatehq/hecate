//go:build !hecate_remote

package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/remoteruntime"
)

// A desktop runtime can receive remote relay requests while a local agent
// still has an active session and a permission prompt waiting for a decision.
func TestLocalOnlyAgent_ExistingSessionRejectsRemoteRequests(t *testing.T) {
	t.Setenv("HECATE_PERSONAL_REMOTE_EXTERNAL_AGENT_LOGINS", "1")
	for _, adapter := range agentadapters.BuiltIns() {
		if !adapter.LocalOnly {
			continue
		}
		t.Run(adapter.ID, func(t *testing.T) {
			for _, mode := range adapter.CredentialModes {
				for _, key := range mode.EnvKeys {
					t.Setenv(key, "agent")
				}
			}
			f := newApprovalsHTTPFixture(t)
			ctx := remoteruntime.WithIdentity(t.Context(), remoteruntime.Identity{ActorID: "operator", OrgID: "org", RuntimeID: "runtime"})
			if _, err := f.chatMgmt.Create(t.Context(), chat.Session{ID: "local", AgentID: adapter.ID, Title: "private-session"}); err != nil {
				t.Fatal(err)
			}
			row := mustCreateApproval(t, f.store, agentadapters.Approval{SessionID: "local", AdapterID: adapter.ID, Status: agentadapters.ApprovalStatusPending,
				ExpiresAt: time.Now().Add(time.Hour), ACPOptions: normalizeOptionsForTest(defaultAllowDenyOptions())})
			h := f.handler
			for _, tc := range []struct {
				name   string
				handle http.HandlerFunc
				status int
			}{
				{"history", h.HandleChatSessions, http.StatusOK},
				{"open", h.HandleChatSession, http.StatusGone},
				{"settings", h.HandleSetAgentChatConfigOption, http.StatusGone},
				{"message", h.HandleCreateChatMessage, http.StatusGone},
				{"approvals", h.HandleListChatApprovals, http.StatusNotFound},
				{"details", h.HandleGetChatApproval, http.StatusNotFound},
				{"resolve", h.HandleResolveChatApproval, http.StatusNotFound},
				{"cancel", h.HandleCancelChatApproval, http.StatusNotFound},
				{"delete", h.HandleDeleteChatSession, http.StatusNotFound},
			} {
				req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/", strings.NewReader(`{"decision":"approve","scope":"once"}`))
				req.SetPathValue("id", "local")
				req.SetPathValue("approval_id", row.ID)
				req.SetPathValue("config_id", "mode")
				w := httptest.NewRecorder()
				tc.handle(w, req)
				if w.Code != tc.status || strings.Contains(w.Body.String(), "private-session") {
					t.Fatalf("%s: got %d %s, want %d without local data", tc.name, w.Code, w.Body.String(), tc.status)
				}
			}
			if _, err := h.chatApplication().GetListedSession(t.Context(), "local"); err != nil {
				t.Fatal(err)
			}
			if saved, err := f.coord.GetApproval(t.Context(), row.ID); err != nil || saved.Status != agentadapters.ApprovalStatusPending {
				t.Fatalf("local decision changed: %v, %v", saved.Status, err)
			}
		})
	}
}
