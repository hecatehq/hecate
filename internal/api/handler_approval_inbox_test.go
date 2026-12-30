package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"
	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestWaitingApprovals_AppNameLocalOnly(t *testing.T) {
	f := newApprovalsHTTPFixture(t)
	ctx := t.Context()
	now := time.Now().UTC()
	store := f.handler.taskStore
	if _, err := store.CreateTask(ctx, types.Task{ID: "t", Status: "awaiting_approval", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateRun(ctx, types.TaskRun{ID: "r", TaskID: "t", Status: "awaiting_approval", Number: 1, StartedAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateApproval(ctx, types.TaskApproval{ID: "a", TaskID: "t", RunID: "r", Status: "pending", Kind: "connected_app_read", ActionSummary: []string{"gmail_user_search", `{"query":"private-data"}`}, Reason: "private-data", CreatedAt: now}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, addr              string
		forwarded, remote, want bool
	}{
		{"local", "127.0.0.1:1000", false, false, true},
		{"forwarded", "127.0.0.1:1000", true, false, false},
		{"network", "192.0.2.1:1000", false, false, false},
		{"remote mode", "127.0.0.1:1000", false, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.handler.config.Server.RemoteRuntimeMode = tc.remote
			r := httptest.NewRequest(http.MethodGet, "/hecate/v1/approvals/pending", nil)
			r.RemoteAddr = tc.addr
			if tc.forwarded {
				r.Header.Set("Forwarded", "")
			}
			w := httptest.NewRecorder()
			f.handler.HandlePendingApprovals(w, r)
			data := w.Body.Bytes()
			if w.Code != http.StatusOK || bytes.Contains(data, []byte("private-data")) || bytes.Contains(data, []byte("action_summary")) || !bytes.Contains(data, []byte("connected_app_read")) || bytes.Contains(data, []byte(`"app_action":"gmail_user_search"`)) != tc.want {
				t.Fatalf("unexpected response: %s", data)
			}
		})
	}
}

func TestWaitingApprovals_Inbox(t *testing.T) {
	f := newApprovalsHTTPFixture(t)
	ctx := t.Context()
	read := func() pendingApprovalsResponse {
		resp, err := f.server.Client().Get(f.server.URL + "/hecate/v1/approvals/pending")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, err := io.ReadAll(resp.Body)
		if err != nil || resp.StatusCode != http.StatusOK || resp.Header.Get("Cache-Control") != "private, no-store" || bytes.Contains(data, []byte("private-data")) {
			t.Fatalf("inbox: %d %q %v", resp.StatusCode, data, err)
		}
		var result pendingApprovalsResponse
		if err := json.Unmarshal(data, &result); err != nil || result.Object != "pending_approvals" || result.Data == nil {
			t.Fatalf("response: %q %v", data, err)
		}
		return result
	}
	f.seedSession(t, "s")
	f.seedPending(t, "s", defaultAllowDenyOptions())
	if got := read(); len(got.Data) != 0 {
		t.Fatalf("no live waiter: %+v", got)
	}
	now := time.Now().UTC().Add(-time.Minute)
	if _, err := f.handler.taskStore.CreateTask(ctx, types.Task{ID: "t", OriginKind: "chat", OriginID: "hecate", Status: "awaiting_approval", Title: "private-data", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.handler.taskStore.CreateRun(ctx, types.TaskRun{ID: "r", TaskID: "t", Status: "awaiting_approval", Number: 1, StartedAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.handler.taskStore.CreateApproval(ctx, types.TaskApproval{ID: "a", TaskID: "t", RunID: "r", Status: "pending", Kind: "shell_command", Reason: "private-data", CreatedAt: now}); err != nil {
		t.Fatal(err)
	}
	stream := startStreamCollector(t, f.server.URL, "s")
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = f.coord.RequestPermission(ctx, agentadapters.RecordingContext{SessionID: "s", AdapterID: "agent", Workspace: "private-data"}, acp.RequestPermissionRequest{Options: defaultAllowDenyOptions(), ToolCall: acp.ToolCallUpdate{ToolCallId: "private-data"}})
	}()
	stream.awaitFrame(t, "approval.requested", 2*time.Second)
	got := read()
	if len(got.Data) != 2 || got.HasMore || got.Data[0].Source != "task" || got.Data[0].RunID != "r" || got.Data[1].Source != "external_agent" || got.Data[1].SessionID != "s" {
		t.Fatalf("wrong targets: %+v", got)
	}
	resp := postJSONApprovalEndpoint(t, f.server.URL+"/hecate/v1/chat/sessions/s/approvals/"+got.Data[1].ID+"/cancel", "")
	resp.Body.Close()
	<-done
	if got := read(); len(got.Data) != 1 || got.Data[0].ID != "a" {
		t.Fatalf("after cancel: %+v", got)
	}
}
