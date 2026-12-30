package taskstate

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

// WaitingApproval omits arguments, action previews, reasons and trace metadata.
// A historical pending record alone does not prove a Run is still paused.
type WaitingApproval struct {
	ID, TaskID, RunID, Kind string
	AppAction               string
	CreatedAt               time.Time
}

func waitingApproval(a types.TaskApproval) WaitingApproval {
	return WaitingApproval{
		ID: a.ID, TaskID: a.TaskID, RunID: a.RunID, Kind: a.Kind,
		AppAction: a.InboxAppAction(), CreatedAt: a.CreatedAt,
	}
}

func (s *MemoryStore) ListWaitingApprovals(ctx context.Context, limit int) ([]WaitingApproval, error) {
	if limit <= 0 {
		return nil, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var rows []WaitingApproval
	for _, a := range s.approvals {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if a.Status != "pending" {
			continue
		}
		run, ok := s.runs[a.RunID]
		if !ok || run.TaskID != a.TaskID || run.Status != "awaiting_approval" {
			continue
		}
		rows = append(rows, waitingApproval(a))
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].CreatedAt.Equal(rows[j].CreatedAt) {
			return rows[i].ID < rows[j].ID
		}
		return rows[i].CreatedAt.Before(rows[j].CreatedAt)
	})
	return rows[:min(limit, len(rows))], nil
}

func (s *SQLiteStore) ListWaitingApprovals(ctx context.Context, limit int) ([]WaitingApproval, error) {
	if limit <= 0 {
		return nil, nil
	}
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
 SELECT a.payload FROM %s a JOIN %s r ON r.id=a.run_id AND r.task_id=a.task_id
 WHERE a.status='pending' AND r.status='awaiting_approval'
 ORDER BY a.created_at ASC, a.id ASC LIMIT ?`, s.approvalsTable, s.runsTable), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []WaitingApproval
	for rows.Next() {
		var payload []byte
		if err := rows.Scan(&payload); err != nil {
			return nil, err
		}
		var item types.TaskApproval
		if err := json.Unmarshal(payload, &item); err != nil {
			return nil, err
		}
		items = append(items, waitingApproval(item))
	}
	return items, rows.Err()
}
