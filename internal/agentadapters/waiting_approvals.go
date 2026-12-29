package agentadapters

import (
	"context"
	"sort"
	"time"
)

// WaitingApproval is only navigation metadata, never a peer-provided title,
// workspace, tool input or set of decision options.
type WaitingApproval struct {
	ID, SessionID, AdapterID, Kind string
	CreatedAt, ExpiresAt           time.Time
}

// WaitingApprovals only includes live permission requests. The store also
// holds automatic decisions and interrupted requests with no waiter.
func (c *ApprovalCoordinator) WaitingApprovals(ctx context.Context, limit int) []WaitingApproval {
	if limit <= 0 {
		return nil
	}
	now := c.opts.NowFunc()
	c.mu.Lock()
	var rows []WaitingApproval
	for _, w := range c.waiters {
		if w.waiting.ExpiresAt.After(now) && !RemoteAdapterBlocked(ctx, w.waiting.AdapterID) {
			rows = append(rows, w.waiting)
		}
	}
	c.mu.Unlock()
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].CreatedAt.Equal(rows[j].CreatedAt) {
			return rows[i].ID < rows[j].ID
		}
		return rows[i].CreatedAt.Before(rows[j].CreatedAt)
	})
	return rows[:min(limit, len(rows))]
}
