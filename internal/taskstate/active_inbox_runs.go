package taskstate

import (
	"context"
	"fmt"
	"github.com/hecatehq/hecate/internal/storage"
)

// ActiveGoalSessions identifies live goal work by durable origin. A restart
// can interrupt the watcher after Run creation but before the chat link is
// committed. An ordinary project turn in the same chat is not goal work.
func (s *MemoryStore) ActiveGoalSessions(ctx context.Context, ids []string) (map[string]bool, error) {
	requested := make(map[string]bool, len(ids))
	for _, id := range ids {
		requested[id] = true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	active := make(map[string]bool)
	for _, id := range s.workspaceOwnerIDs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		run := s.runs[id]
		if (run.Status != "queued" && run.Status != "running" && run.Status != "awaiting_approval") || !run.GoalProviderInstance.Valid() {
			continue
		}
		if task := s.tasks[run.TaskID]; task.OriginKind == "chat" && requested[task.OriginID] {
			active[task.OriginID] = true
		}
	}
	return active, ctx.Err()
}

func (s *SQLiteStore) ActiveGoalSessions(ctx context.Context, ids []string) (map[string]bool, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	cast := ""
	if s.client.Dialect() == storage.DialectPostgres {
		cast = "::json"
	}
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
 SELECT DISTINCT t.payload%[1]s ->> 'OriginID'
 FROM %[2]s r JOIN %[3]s t ON t.id = r.task_id
 WHERE r.status IN ('queued','running','awaiting_approval')
 AND t.payload%[1]s ->> 'OriginKind' = 'chat'
 AND t.payload%[1]s ->> 'OriginID' IN (%[4]s)
 AND r.payload%[1]s -> 'GoalProviderInstance' ->> 'id' <> ''
 AND r.payload%[1]s -> 'GoalProviderInstance' ->> 'kind' IN ('configuration','runtime')
 `, cast, s.runsTable, s.tasksTable, sqlitePlaceholders(len(ids))), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	active := make(map[string]bool)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		active[id] = true
	}
	return active, rows.Err()
}
