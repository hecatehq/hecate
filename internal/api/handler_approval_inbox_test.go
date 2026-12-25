package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"
	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/pkg/types"
)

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
