package taskstate

import (
	"context"
	"fmt"
	"strings"

	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

// ActiveTeammateRun limits roster review to the current work of one exact
// membership, without returning prompts, workspace paths or other task data.
type ActiveTeammateRun struct {
	TaskID, RunID, Title, Status string
}

func hasTeammateScope(projectID string, teammate types.TaskTeammate) bool {
	// A member can join a project chat without a role. Empty is still an
	// exact role match, not a wildcard for that teammate's other work.
	return strings.TrimSpace(projectID) != "" && strings.TrimSpace(teammate.TeammateID) != "" &&
		(teammate.RoleID == "" || strings.TrimSpace(teammate.RoleID) != "") && strings.TrimSpace(teammate.MembershipRevision) != ""
}

func (s *MemoryStore) ListActiveTeammateRuns(ctx context.Context, projectID string, teammate types.TaskTeammate) ([]ActiveTeammateRun, error) {
	if !hasTeammateScope(projectID, teammate) {
		return nil, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var items []ActiveTeammateRun
	// This index already contains every nonterminal run, ordered by ID.
	for _, id := range s.workspaceOwnerIDs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		run := s.runs[id]
		if run.Status != "queued" && run.Status != "running" && run.Status != "awaiting_approval" {
			continue
		}
		if run.ProjectID != "" && run.ProjectID != projectID {
			continue
		}
		task := s.tasks[run.TaskID]
		if task.ProjectID == projectID && task.Teammate.TeammateID == teammate.TeammateID &&
			task.Teammate.RoleID == teammate.RoleID && task.Teammate.MembershipRevision == teammate.MembershipRevision {
			items = append(items, ActiveTeammateRun{TaskID: task.ID, RunID: id, Title: task.Title, Status: run.Status})
		}
	}
	return items, ctx.Err()
}

func (s *SQLiteStore) ListActiveTeammateRuns(ctx context.Context, projectID string, teammate types.TaskTeammate) ([]ActiveTeammateRun, error) {
	if !hasTeammateScope(projectID, teammate) {
		return nil, nil
	}
	// Both dialects support the JSON field operators, but Postgres requires
	// a cast from TEXT and explicit byte ordering to match the memory index.
	cast, collation := "", ""
	if s.client.Dialect() == storage.DialectPostgres {
		cast, collation = "::json", ` COLLATE "C"`
	}
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
		SELECT t.id, r.id, t.payload%[1]s ->> 'Title', r.status
		FROM %[2]s r JOIN %[3]s t ON t.id = r.task_id
		WHERE r.status IN ('queued', 'running', 'awaiting_approval')
		  AND t.payload%[1]s ->> 'ProjectID' = ?
		  AND t.payload%[1]s -> 'Teammate' ->> 'TeammateID' = ?
		  AND t.payload%[1]s -> 'Teammate' ->> 'RoleID' = ?
		  AND t.payload%[1]s -> 'Teammate' ->> 'MembershipRevision' = ?
		  AND COALESCE(r.payload%[1]s ->> 'ProjectID', '') IN ('', ?)
		ORDER BY r.id%[4]s
	`, cast, s.runsTable, s.tasksTable, collation), projectID, teammate.TeammateID, teammate.RoleID, teammate.MembershipRevision, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []ActiveTeammateRun
	for rows.Next() {
		var item ActiveTeammateRun
		if err := rows.Scan(&item.TaskID, &item.RunID, &item.Title, &item.Status); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
