package taskstate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

var ErrReviewRequested = errors.New("review already requested for this teammate and run; check Inbox or Tasks")

// TeammateReviewStatus is a bounded Inbox projection, not a second mailbox.
// Reading the Inbox must never load the quote, model output or logs.
type TeammateReviewStatus struct {
	TaskID, RunID, Status, ProjectID string
	SourceTaskID, SourceRunID        string
	TeammateID, TeammateName         string
	UpdatedAt                        time.Time
}

func ReviewStatus(t types.Task) TeammateReviewStatus {
	return TeammateReviewStatus{TaskID: t.ID, RunID: t.LatestRunID, Status: t.Status, ProjectID: t.ProjectID,
		SourceTaskID: t.ReviewSourceTaskID, SourceRunID: t.OriginID, TeammateID: t.Teammate.TeammateID, TeammateName: t.Teammate.Name, UpdatedAt: t.UpdatedAt.UTC()}
}

// An insert-only key, independent of routing and budget, closes concurrent
// submissions across processes. Deleting the review also retires its key.
func reviewKey(t types.Task) (string, error) {
	if t.OriginKind != types.TaskOriginTeammateReview || t.OriginID == "" || t.ReviewSourceTaskID == "" || t.ID == "" ||
		!hasTeammateScope(t.ProjectID, t.Teammate) || t.Teammate.TeammateID == types.PersonalTeammateID ||
		t.Status != types.TaskStatusNotStarted || t.LatestRunID != "" {
		return "", errors.New("invalid teammate review task")
	}
	// Keep the unique key below PostgreSQL's index tuple size limit even
	// when serialized project and member IDs require escaping.
	raw, err := json.Marshal(reviewIdentity(t))
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}

func reviewIdentity(t types.Task) [5]string {
	return [5]string{t.ProjectID, t.ReviewSourceTaskID, t.OriginID, t.Teammate.TeammateID, t.Teammate.MembershipRevision}
}

func (s *MemoryStore) CreateTeammateReview(ctx context.Context, t types.Task) error {
	if _, err := reviewKey(t); err != nil {
		return err
	}
	key := reviewIdentity(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, other := range s.tasks {
		if err := ctx.Err(); err != nil {
			return err
		}
		if other.ID == t.ID || (other.OriginKind == types.TaskOriginTeammateReview && reviewIdentity(other) == key) {
			return ErrReviewRequested
		}
	}
	s.tasks[t.ID] = cloneTask(t)
	return nil
}

func (s *SQLiteStore) ensureReviewKey(ctx context.Context) error {
	name := strings.Trim(s.tasksTable, `"`)
	exists, err := storage.ColumnExists(ctx, s.client, name, "review_key")
	if err != nil {
		return err
	}
	if !exists {
		guard := ""
		if s.client.Dialect() == storage.DialectPostgres {
			guard = "IF NOT EXISTS "
		}
		if _, err = s.db.ExecContext(ctx, fmt.Sprintf("ALTER TABLE %s ADD COLUMN %sreview_key TEXT", s.tasksTable, guard)); err != nil {
			if ok, checkErr := storage.ColumnExists(ctx, s.client, name, "review_key"); checkErr != nil || !ok {
				return err
			}
		}
	}
	if _, err = s.db.ExecContext(ctx, fmt.Sprintf(`CREATE UNIQUE INDEX IF NOT EXISTS "%s" ON %s(review_key) WHERE review_key IS NOT NULL`, storage.BoundedIdentifier(name+"_review_key_idx"), s.tasksTable)); err != nil {
		return err
	}
	// The status bar polls this projection even when the Inbox is closed.
	_, err = s.db.ExecContext(ctx, fmt.Sprintf(`CREATE INDEX IF NOT EXISTS "%s" ON %s(updated_at DESC, id DESC) WHERE review_key IS NOT NULL`, storage.BoundedIdentifier(name+"_review_inbox_idx"), s.tasksTable))
	return err
}

func (s *SQLiteStore) CreateTeammateReview(ctx context.Context, t types.Task) error {
	key, err := reviewKey(t)
	if err != nil {
		return err
	}
	payload, err := json.Marshal(t)
	if err != nil {
		return err
	}
	result, err := s.db.ExecContext(ctx, fmt.Sprintf(`
		INSERT INTO %s (id, status, updated_at, payload, review_key)
		VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
	`, s.tasksTable), t.ID, t.Status, t.UpdatedAt, string(payload), key)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return ErrReviewRequested
	}
	return err
}

func (s *MemoryStore) ListTeammateReviews(ctx context.Context, limit int) ([]TeammateReviewStatus, error) {
	if limit <= 0 {
		return nil, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var rows []TeammateReviewStatus
	for _, t := range s.tasks {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if t.OriginKind != types.TaskOriginTeammateReview {
			continue
		}
		i := sort.Search(len(rows), func(i int) bool {
			return rows[i].UpdatedAt.Before(t.UpdatedAt) || (rows[i].UpdatedAt.Equal(t.UpdatedAt) && rows[i].TaskID < t.ID)
		})
		if i < limit {
			rows = slices.Insert(rows, i, ReviewStatus(t))
			rows = rows[:min(limit, len(rows))]
		}
	}
	return rows, nil
}

func (s *SQLiteStore) ListTeammateReviews(ctx context.Context, limit int) ([]TeammateReviewStatus, error) {
	if limit <= 0 {
		return nil, nil
	}
	cast, collation := "", ""
	if s.client.Dialect() == storage.DialectPostgres {
		cast, collation = "::json", ` COLLATE "C"`
	}
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
 SELECT id, payload%[1]s ->> 'LatestRunID', status, payload%[1]s ->> 'ProjectID',
 payload%[1]s ->> 'ReviewSourceTaskID',payload%[1]s ->> 'OriginID',
 payload%[1]s -> 'Teammate' ->> 'TeammateID',payload%[1]s -> 'Teammate' ->> 'Name',payload%[1]s ->> 'UpdatedAt'
 FROM %[2]s WHERE review_key IS NOT NULL AND payload%[1]s ->> 'OriginKind' = 'teammate_review'
 ORDER BY updated_at DESC,id%[3]s DESC LIMIT ?`, cast, s.tasksTable, collation), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []TeammateReviewStatus
	for rows.Next() {
		var r TeammateReviewStatus
		var updated string
		if err := rows.Scan(&r.TaskID, &r.RunID, &r.Status, &r.ProjectID, &r.SourceTaskID, &r.SourceRunID, &r.TeammateID, &r.TeammateName, &updated); err != nil {
			return nil, err
		}
		if r.UpdatedAt, err = time.Parse(time.RFC3339Nano, updated); err != nil {
			return nil, err
		}
		items = append(items, r)
	}
	return items, rows.Err()
}
