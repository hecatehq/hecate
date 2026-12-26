package chat

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"

	"github.com/hecatehq/hecate/internal/storage"
)

// MaxGoalSteps bounds a single launch, not the lifetime of a continued goal.
const MaxGoalSteps = 3

// GoalInboxReader returns recent project goal metadata, never a transcript.
// Accepted reports are excluded before the limit, not hidden after paging.
// Results are ordered by UpdatedAt descending, then session ID ascending.
// Each sparse session contains the newest root, latest launch and its assistant
// steps in sequence order. UpdatedAt is the last step's completion or creation
// time (or the launch time before any step). This is sufficient to derive
// current status, not lifetime steps, reports, or authority to resume work.
type GoalInboxReader interface {
	ListGoalInbox(ctx context.Context, limit int) ([]Session, error)
}

// ProjectGoalReader returns the same sparse metadata as GoalInboxReader,
// applying project scope before the activity window. The user row names the
// goal owner; the session's initial teammate may be someone else.
type ProjectGoalReader interface {
	ListProjectGoals(ctx context.Context, projectID string, limit int) ([]Session, error)
}

var errGoalInboxLimit = errors.New("goal inbox limit must be positive")
var errGoalProject = errors.New("goal project is required")

func (s *MemoryStore) ListGoalInbox(ctx context.Context, limit int) ([]Session, error) {
	return s.listGoals(ctx, "", limit)
}

func (s *MemoryStore) ListProjectGoals(ctx context.Context, projectID string, limit int) ([]Session, error) {
	if strings.TrimSpace(projectID) == "" {
		return nil, errGoalProject
	}
	return s.listGoals(ctx, projectID, limit)
}

func (s *MemoryStore) listGoals(ctx context.Context, projectID string, limit int) ([]Session, error) {
	if limit <= 0 {
		return nil, errGoalInboxLimit
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	items := make([]Session, 0, min(limit, len(s.sessions)))
	for _, session := range s.sessions {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if session.ProjectID == "" || session.Teammate == nil || (projectID != "" && session.ProjectID != projectID) {
			continue
		}
		item, ok := goalInboxSession(session)
		if !ok {
			continue
		}
		index := sort.Search(len(items), func(i int) bool {
			return items[i].UpdatedAt.Before(item.UpdatedAt) ||
				items[i].UpdatedAt.Equal(item.UpdatedAt) && items[i].ID >= item.ID
		})
		if index < limit {
			items = slices.Insert(items[:min(limit-1, len(items))], index, item)
		}
	}
	return items, nil
}

func goalInboxSession(session Session) (Session, bool) {
	root, launch := -1, -1
	for i := len(session.Messages) - 1; i >= 0; i-- {
		m := &session.Messages[i]
		if m.Role != "user" || m.Context.GoalID == "" {
			continue
		}
		if launch < 0 {
			launch = i
		}
		if m.TurnID == m.Context.GoalID {
			root = i
			break
		}
	}
	if root < 0 {
		return Session{}, false
	}
	item := Session{ID: session.ID, ProjectID: session.ProjectID, Teammate: cloneTeammateSnapshot(session.Teammate)}
	if root != launch {
		item.appendGoalMetadata(&session.Messages[root])
	}
	user := &session.Messages[launch]
	item.appendGoalMetadata(user)
	var last *Message
	steps := 0
	for i := launch + 1; i < len(session.Messages); i++ {
		m := &session.Messages[i]
		if m.Role == "assistant" && m.TurnID == user.TurnID {
			steps++
			if steps > MaxGoalSteps {
				// Don't present a truncated launch with a stale status.
				return Session{}, false
			}
			last = m
			item.appendGoalMetadata(m)
		}
	}
	if last != nil && last.Status == "completed" && last.Context.GoalOutcome == "completed" && last.Context.GoalAcceptedAt != "" {
		return Session{}, false
	}
	return item, true
}

func (item *Session) appendGoalMetadata(m *Message) {
	item.Messages = append(item.Messages, Message{
		Role: m.Role, Teammate: cloneTeammateSnapshot(m.Teammate), TurnID: m.TurnID,
		TaskID: m.TaskID, RunID: m.RunID, Status: m.Status,
		CreatedAt: m.CreatedAt.UTC(), CompletedAt: m.CompletedAt.UTC(),
		Context: ContextPacket{GoalID: m.Context.GoalID, GoalOutcome: m.Context.GoalOutcome, GoalDelegateID: m.Context.GoalDelegateID},
	})
	item.UpdatedAt = m.CompletedAt.UTC()
	if item.UpdatedAt.IsZero() {
		item.UpdatedAt = m.CreatedAt.UTC()
	}
}

// Keep the launch scan and its partial index identical. Don't cast historical
// text to JSON at migration time: malformed packets must not block startup.
// The marker only narrows candidates; the query still checks the typed field.
func (s *SQLiteStore) goalLaunchPredicate(prefix string) string {
	position := "instr"
	if s.client.Dialect() == storage.DialectPostgres {
		position = "strpos"
	}
	return fmt.Sprintf(`%[1]srole = 'user' AND %[1]scontext_packet <> '{}'
		AND %[2]s(%[1]scontext_packet, '"goal_id"') > 0`, prefix, position)
}

func (s *SQLiteStore) goalInboxQuery(projectID string, limit int) (string, []any) {
	cast, collation := "", ""
	if s.client.Dialect() == storage.DialectPostgres {
		cast, collation = "::json", ` COLLATE "C"`
	}
	projectPredicate := "s.project_id <> ''"
	args := []any{MaxGoalSteps, limit}
	if projectID != "" {
		projectPredicate = "s.project_id = ?"
		args = []any{projectID, MaxGoalSteps, limit}
	}
	// Page by the last matching step, not the conversation's updated_at.
	// Keep root and launch independent: a dangling continuation must not
	// attach itself to an earlier, superseded goal with a matching ID.
	return fmt.Sprintf(`
        WITH launches AS (
            SELECT m.session_id, MAX(m.sequence) AS launch_seq,
                   MAX(CASE WHEN m.turn_id = (m.context_packet%[3]s ->> 'goal_id') THEN m.sequence END) AS root_seq
              FROM %[1]s m JOIN %[2]s s ON s.id = m.session_id
             WHERE %[6]s AND s.teammate IS NOT NULL
               AND %[5]s
               AND (m.context_packet%[3]s ->> 'goal_id') <> ''
             GROUP BY m.session_id
        ), turns AS (
            SELECT l.session_id, l.root_seq, l.launch_seq, u.turn_id,
                   COALESCE(MAX(a.sequence), l.launch_seq) AS last_seq
              FROM launches l
              JOIN %[1]s u ON u.session_id = l.session_id AND u.sequence = l.launch_seq
              LEFT JOIN %[1]s a ON a.session_id = l.session_id AND a.sequence > l.launch_seq
                               AND a.role = 'assistant' AND a.turn_id = u.turn_id
             WHERE l.root_seq IS NOT NULL
             GROUP BY l.session_id, l.root_seq, l.launch_seq, u.turn_id
            HAVING COUNT(a.sequence) <= ?
        ), recent AS (
            SELECT t.*, COALESCE(m.completed_at, m.created_at) AS activity
              FROM turns t JOIN %[1]s m ON m.session_id = t.session_id AND m.sequence = t.last_seq
             WHERE NOT (m.role = 'assistant' AND m.status = 'completed'
                    AND COALESCE(m.context_packet%[3]s ->> 'goal_outcome', '') = 'completed'
                    AND COALESCE(m.context_packet%[3]s ->> 'goal_accepted_at', '') <> '')
             ORDER BY activity DESC, t.session_id%[4]s
             LIMIT ?
        )
        SELECT s.id, s.project_id, s.teammate, m.role, m.teammate, m.turn_id,
               m.task_id, m.run_id, m.status, m.created_at, m.completed_at,
               COALESCE(m.context_packet%[3]s ->> 'goal_id', ''),
               COALESCE(m.context_packet%[3]s ->> 'goal_outcome', ''),
               COALESCE(m.context_packet%[3]s ->> 'goal_delegate_id', '')
          FROM recent r JOIN %[2]s s ON s.id = r.session_id
          JOIN %[1]s m ON m.session_id = r.session_id AND m.sequence BETWEEN r.root_seq AND r.last_seq AND (
              m.sequence IN (r.root_seq, r.launch_seq) OR
              (m.sequence > r.launch_seq AND m.role = 'assistant' AND m.turn_id = r.turn_id)
          )
         ORDER BY r.activity DESC, r.session_id%[4]s, m.sequence`,
		s.messagesTable, s.sessionsTable, cast, collation, s.goalLaunchPredicate("m."), projectPredicate), args
}

func (s *SQLiteStore) ListGoalInbox(ctx context.Context, limit int) ([]Session, error) {
	return s.listGoals(ctx, "", limit)
}

func (s *SQLiteStore) ListProjectGoals(ctx context.Context, projectID string, limit int) ([]Session, error) {
	if strings.TrimSpace(projectID) == "" {
		return nil, errGoalProject
	}
	return s.listGoals(ctx, projectID, limit)
}

func (s *SQLiteStore) listGoals(ctx context.Context, projectID string, limit int) ([]Session, error) {
	if limit <= 0 {
		return nil, errGoalInboxLimit
	}
	query, args := s.goalInboxQuery(projectID, limit)
	rows, err := s.client.DB().QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list chat goal inbox: %w", err)
	}
	defer rows.Close()
	items := make([]Session, 0, min(limit, 64))
	for rows.Next() {
		var id, projectID string
		var binding, owner sql.NullString
		var completed sql.NullTime
		var m Message
		if err := rows.Scan(&id, &projectID, &binding, &m.Role, &owner, &m.TurnID, &m.TaskID, &m.RunID,
			&m.Status, &m.CreatedAt, &completed, &m.Context.GoalID, &m.Context.GoalOutcome, &m.Context.GoalDelegateID); err != nil {
			return nil, fmt.Errorf("scan chat goal inbox: %w", err)
		}
		if len(items) == 0 || items[len(items)-1].ID != id {
			teammate, err := unmarshalTeammateSnapshot(binding)
			if err != nil {
				return nil, err
			}
			if err := teammate.validate(projectID); err != nil {
				return nil, err
			}
			items = append(items, Session{ID: id, ProjectID: projectID, Teammate: teammate})
		}
		m.Teammate, err = unmarshalTeammateSnapshot(owner)
		if err != nil {
			return nil, err
		}
		m.CompletedAt = completed.Time
		items[len(items)-1].appendGoalMetadata(&m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate chat goal inbox: %w", err)
	}
	return items, nil
}
