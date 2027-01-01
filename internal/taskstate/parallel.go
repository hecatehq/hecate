package taskstate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

const parallelReviewTTL = 15 * time.Minute

var ErrParallelReviewUnavailable = errors.New("parallel review unavailable")

// Only pending fingerprints live here. Consuming one removes it permanently:
// neither deleting the resulting Tasks nor restarting can revive a review.
func (s *MemoryStore) SaveParallelReview(ctx context.Context, fingerprint string, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	maps.DeleteFunc(s.parallelReviews, func(_ string, expiresMS int64) bool {
		return expiresMS <= now.UnixMilli()
	})
	if _, exists := s.parallelReviews[fingerprint]; exists {
		return ErrParallelReviewUnavailable
	}
	s.parallelReviews[fingerprint] = now.Add(parallelReviewTTL).UnixMilli()
	return nil
}

func (s *SQLiteStore) SaveParallelReview(ctx context.Context, fingerprint string, now time.Time) error {
	if _, err := s.db.ExecContext(ctx, fmt.Sprintf("DELETE FROM %s WHERE expires_ms <= ?", s.pairReviewsTable), now.UnixMilli()); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, fmt.Sprintf("INSERT INTO %s (fingerprint, expires_ms) VALUES (?, ?)", s.pairReviewsTable),
		fingerprint, now.Add(parallelReviewTTL).UnixMilli())
	return err
}

func validateParallelTasks(tasks [2]types.Task) error {
	a, b := tasks[0], tasks[1]
	if a.ID == b.ID || a.OriginID == "" || a.OriginID != b.OriginID || a.ProjectID != b.ProjectID ||
		a.Teammate.TeammateID == b.Teammate.TeammateID || a.ParallelBaseCommit == "" || a.ParallelBaseCommit != b.ParallelBaseCommit {
		return errors.New("invalid parallel Task pair")
	}
	for _, task := range tasks {
		if task.ID == "" || task.OriginKind != types.ParallelTaskOrigin || !hasTeammateScope(task.ProjectID, task.Teammate) ||
			task.Status != types.TaskStatusNotStarted || task.LatestRunID != "" {
			return errors.New("invalid parallel Task")
		}
	}
	return nil
}

func (s *MemoryStore) CreateParallelTasks(ctx context.Context, fingerprint string, now time.Time, tasks [2]types.Task) error {
	if err := validateParallelTasks(tasks); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if expiresMS, ok := s.parallelReviews[fingerprint]; !ok || expiresMS <= now.UnixMilli() {
		return ErrParallelReviewUnavailable
	}
	for _, task := range tasks {
		if _, exists := s.tasks[task.ID]; exists {
			return errors.New("parallel Task already exists")
		}
	}
	delete(s.parallelReviews, fingerprint)
	for _, task := range tasks {
		s.tasks[task.ID] = cloneTask(task)
	}
	return nil
}

func (s *SQLiteStore) CreateParallelTasks(ctx context.Context, fingerprint string, now time.Time, tasks [2]types.Task) error {
	if err := validateParallelTasks(tasks); err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Delete first, never SELECT then delete. Concurrent confirmations across
	// processes serialize here; any failed insert rolls the review back too.
	result, err := tx.ExecContext(ctx, fmt.Sprintf("DELETE FROM %s WHERE fingerprint = ? AND expires_ms > ?", s.pairReviewsTable),
		fingerprint, now.UnixMilli())
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil {
		return err
	} else if n != 1 {
		return ErrParallelReviewUnavailable
	}
	for _, task := range tasks {
		payload, err := json.Marshal(task)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("INSERT INTO %s (id, status, updated_at, payload) VALUES (?, ?, ?, ?)", s.tasksTable),
			task.ID, task.Status, task.UpdatedAt, string(payload)); err != nil {
			return err
		}
	}
	return tx.Commit()
}
