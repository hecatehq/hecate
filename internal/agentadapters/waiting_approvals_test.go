package agentadapters

import (
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"
)

func TestWaitingApprovals_OnlyPersistedLiveRequests(t *testing.T) {
	now := time.Now().UTC()
	c := NewApprovalCoordinator(CoordinatorOptions{NowFunc: func() time.Time { return now }})
	c.registerWaiter(Approval{ID: "failed", ExpiresAt: now.Add(time.Hour)}, false)
	c.registerWaiter(Approval{ID: "expired", ExpiresAt: now}, true)
	c.registerWaiter(Approval{ID: "live", ExpiresAt: now.Add(time.Hour)}, true)
	if got := c.WaitingApprovals(t.Context(), 3); len(got) != 1 || got[0].ID != "live" {
		t.Fatalf("pending: %+v", got)
	}
}

func TestWaitingApprovals_HideWhenResolvedBeforeReceiverReturns(t *testing.T) {
	now := time.Now().UTC()
	c := NewApprovalCoordinator(CoordinatorOptions{NowFunc: func() time.Time { return now }})
	w := c.registerWaiter(Approval{ID: "live", ExpiresAt: now.Add(time.Hour)}, true)
	defer c.unregisterWaiter("live")
	if !c.wakeWaiter("live", acp.RequestPermissionResponse{}) {
		t.Fatal("expected buffered response")
	}
	if got := c.WaitingApprovals(t.Context(), 1); len(got) != 0 {
		t.Fatalf("resolved request still visible before receiver returns: %+v", got)
	}
	select {
	case <-w.ch:
	default:
		t.Fatal("approval response missing")
	}
}

func TestWaitingApprovals_RemoteFilterBeforeLimit(t *testing.T) {
	now := time.Now().UTC()
	c := NewApprovalCoordinator(CoordinatorOptions{NowFunc: func() time.Time { return now }})
	c.registerWaiter(Approval{ID: "shared", AdapterID: "claude_code", CreatedAt: now, ExpiresAt: now.Add(time.Hour)}, true)
	for _, adapter := range BuiltIns() {
		if adapter.LocalOnly {
			c.registerWaiter(Approval{ID: adapter.ID, AdapterID: adapter.ID, CreatedAt: now.Add(-time.Minute), ExpiresAt: now.Add(time.Hour)}, true)
		}
	}
	if got := c.WaitingApprovals(remoteIdentityContext(), 1); len(got) != 1 || got[0].ID != "shared" {
		t.Fatalf("remote inbox: %+v", got)
	}
}
