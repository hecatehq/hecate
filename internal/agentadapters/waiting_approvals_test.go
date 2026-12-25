package agentadapters

import (
	"testing"
	"time"
)

func TestWaitingApprovals_OnlyPersistedLiveRequests(t *testing.T) {
	now := time.Now().UTC()
	c := NewApprovalCoordinator(CoordinatorOptions{NowFunc: func() time.Time { return now }})
	c.registerWaiter(Approval{ID: "failed", ExpiresAt: now.Add(time.Hour)}, false)
	c.registerWaiter(Approval{ID: "expired", ExpiresAt: now}, true)
	c.registerWaiter(Approval{ID: "live", ExpiresAt: now.Add(time.Hour)}, true)
	if got := c.WaitingApprovals(3); len(got) != 1 || got[0].ID != "live" {
		t.Fatalf("pending: %+v", got)
	}
}
