package taskstate

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

var ErrFailureSourceChanged = errors.New("source Task for the failure trigger is no longer available")

// Only non-responsibilities can generate failure signals. A successful
// response can request one review, but its failure can never start work.
func EligibleFailureSource(task types.Task, projectID string) bool {
	return projectID != "" && task.ID != "" && task.ProjectID == projectID &&
		task.OriginKind != "chat" && task.OriginKind != types.TaskOriginTeammateReview &&
		task.OriginKind != types.ParallelTaskOrigin && task.TeammateRecall == nil && !task.IsTeammateResponsibility()
}

func failureSubscriptionMatches(schedule TaskSchedule, source, target types.Task) bool {
	return schedule.SourceTaskID == source.ID && schedule.TaskID == target.ID &&
		isNativeResponsibility(&target) && EligibleFailureSource(source, target.ProjectID)
}

// These fields are inert on old rows, including occurrences retained when
// the operator replaces a time schedule with an event subscription.
func (s *SQLiteStore) ensureFailureTriggerColumns(ctx context.Context) error {
	for _, column := range []struct{ table, name string }{
		{s.schedulesTable, "source_task_id"},
		{s.schedulesTable, "pending_run_id"},
		{s.occurrencesTable, "source_task_id"},
		{s.occurrencesTable, "source_run_id"},
	} {
		present, err := storage.ColumnExists(ctx, s.client, strings.Trim(column.table, `"`), column.name)
		if err != nil {
			return err
		}
		if !present {
			// PostgreSQL can truncate long prefixed table names. Let the
			// server resolve the same identifier as CREATE TABLE and tolerate
			// another migrating runtime winning the schema race.
			guard := ""
			if s.client.Dialect() == storage.DialectPostgres {
				guard = "IF NOT EXISTS "
			}
			if _, err := s.db.ExecContext(ctx, fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s%s TEXT NOT NULL DEFAULT ''", column.table, guard, column.name)); err != nil {
				if added, checkErr := storage.ColumnExists(ctx, s.client, strings.Trim(column.table, `"`), column.name); checkErr != nil || !added {
					return err
				}
			}
		}
	}
	index := storage.BoundedIdentifier(strings.Trim(s.schedulesTable, `"`) + "_failure_source_idx")
	_, err := s.db.ExecContext(ctx, fmt.Sprintf(`CREATE INDEX IF NOT EXISTS "%s" ON %s (source_task_id) WHERE source_task_id <> ''`, index, s.schedulesTable))
	return err
}

// Arm the existing scheduler inside the first terminal commit. A burst
// replaces only the unclaimed signal, never an occurrence already in flight.
func (s *MemoryStore) signalFailureLocked(source types.Task, runID string, at time.Time) {
	if !EligibleFailureSource(source, source.ProjectID) {
		return
	}
	for id, schedule := range s.schedules {
		if !schedule.Enabled || schedule.Kind != TaskScheduleKindTaskFailed || !failureSubscriptionMatches(schedule, source, s.tasks[schedule.TaskID]) {
			continue
		}
		schedule.PendingRunID = runID
		schedule.NextRunAt, schedule.UpdatedAt = at.UTC(), at.UTC()
		schedule.Revision++
		s.schedules[id] = schedule
	}
}

func (s *SQLiteStore) signalFailureTx(ctx context.Context, tx storage.Tx, source types.Task, runID string, at time.Time) error {
	if !EligibleFailureSource(source, source.ProjectID) {
		return nil
	}
	cast := ""
	if s.client.Dialect() == storage.DialectPostgres {
		cast = "::json"
	}
	_, err := tx.ExecContext(ctx, fmt.Sprintf(`
		UPDATE %[1]s SET next_run_at = ?, pending_run_id = ?, updated_at = ?, revision = revision + 1
		WHERE enabled AND kind = 'task_failed' AND source_task_id <> '' AND source_task_id = ?
		  AND EXISTS (SELECT 1 FROM %[2]s WHERE id = %[1]s.task_id AND %[3]s AND %[4]s
			AND COALESCE(payload%[5]s -> 'Teammate' ->> 'TeammateID', '') <> '')
	`, s.schedulesTable, s.tasksTable, s.projectIDWhereEquals(), nativeResponsibilityWhere(cast), cast),
		s.taskScheduleTimeValue(at), runID, s.taskScheduleTimeValue(at), source.ID, source.ProjectID)
	return err
}

// Event times can coincide at database precision or regress on clock
// corrections. Preserve the unique, ordered (schedule, scheduled_for) key.
func eventOccurrenceTime(at, last time.Time) time.Time {
	if !at.After(last) {
		return last.Add(time.Microsecond)
	}
	return at
}

const scheduleTriggerChanged = "schedule trigger paused or changed"

// A changed subscription or trigger kind invalidates unstarted claims.
// In particular, a recovered one-off must never become a recurring report.
// Already admitted Runs are not interrupted.
func (s *MemoryStore) skipClaimsLocked(schedule TaskSchedule) {
	for key, occurrence := range s.occurrences {
		if occurrence.ScheduleID == schedule.ID && occurrence.Status == TaskScheduleOccurrenceClaimed {
			occurrence.Status, occurrence.Error, occurrence.CompletedAt = TaskScheduleOccurrenceSkipped, scheduleTriggerChanged, schedule.UpdatedAt
			s.occurrences[key] = occurrence
		}
	}
}

func (s *SQLiteStore) skipClaimsTx(ctx context.Context, tx storage.Tx, scheduleID string, at time.Time) error {
	_, err := tx.ExecContext(ctx, fmt.Sprintf(`
		UPDATE %s SET status = 'skipped', error = ?, completed_at = ?
		WHERE schedule_id = ? AND status = 'claimed'
	`, s.occurrencesTable), scheduleTriggerChanged, s.taskScheduleTimeValue(at), scheduleID)
	return err
}

func (s *MemoryStore) pauseEventTriggersLocked(sourceTaskID string, reviewsOnly bool) {
	for id, schedule := range s.schedules {
		if schedule.SourceTaskID != sourceTaskID || !schedule.Enabled || (reviewsOnly && schedule.Kind != TaskScheduleKindTeammateReport) {
			continue
		}
		schedule.Enabled, schedule.PendingRunID, schedule.NextRunAt = false, "", time.Time{}
		schedule.Revision++
		schedule.UpdatedAt = time.Now().UTC()
		s.schedules[id] = schedule
		s.skipClaimsLocked(schedule)
		// Deleting the watched build also disables reviews of its responder.
		if !reviewsOnly && schedule.Kind == TaskScheduleKindTaskFailed {
			s.pauseEventTriggersLocked(schedule.TaskID, true)
		}
	}
}

func (s *SQLiteStore) pauseEventTriggersTx(ctx context.Context, tx storage.Tx, sourceTaskID string, reviewsOnly bool) error {
	now := time.Now().UTC()
	rows, err := tx.QueryContext(ctx, fmt.Sprintf(`
		UPDATE %s SET enabled = FALSE, pending_run_id = '', next_run_at = NULL,
			updated_at = ?, revision = revision + 1
		WHERE source_task_id = ? AND source_task_id <> '' AND enabled AND (NOT ? OR kind = 'teammate_report')
		RETURNING id, task_id, kind
	`, s.schedulesTable), s.taskScheduleTimeValue(now), sourceTaskID, reviewsOnly)
	if err != nil {
		return err
	}
	defer rows.Close()
	var paused []TaskSchedule
	for rows.Next() {
		var schedule TaskSchedule
		if err := rows.Scan(&schedule.ID, &schedule.TaskID, &schedule.Kind); err != nil {
			return err
		}
		paused = append(paused, schedule)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, schedule := range paused {
		if err := s.skipClaimsTx(ctx, tx, schedule.ID, now); err != nil {
			return err
		}
		if !reviewsOnly && schedule.Kind == TaskScheduleKindTaskFailed {
			if err := s.pauseEventTriggersTx(ctx, tx, schedule.TaskID, true); err != nil {
				return err
			}
		}
	}
	return nil
}
