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

// Only responsibilities can react; none can be watched. This makes an
// event cycle impossible even across schedule edits, retries and restarts.
func EligibleFailureSource(task types.Task, projectID string) bool {
	return projectID != "" && task.ID != "" && task.ProjectID == projectID &&
		task.OriginKind != "chat" && task.TeammateRecall == nil && !task.IsTeammateResponsibility()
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

const eventSubscriptionChanged = "failure trigger paused or changed"

// A changed subscription invalidates unstarted event claims. Switching
// into event mode also retires any timed claims left by an interrupted host.
// Already admitted Runs are not interrupted.
func (s *MemoryStore) skipEventClaimsLocked(schedule TaskSchedule) {
	for key, occurrence := range s.occurrences {
		if occurrence.ScheduleID == schedule.ID && occurrence.Status == TaskScheduleOccurrenceClaimed &&
			(schedule.Kind == TaskScheduleKindTaskFailed || occurrence.SourceRunID != "") {
			occurrence.Status, occurrence.Error, occurrence.CompletedAt = TaskScheduleOccurrenceSkipped, eventSubscriptionChanged, schedule.UpdatedAt
			s.occurrences[key] = occurrence
		}
	}
}

func (s *SQLiteStore) skipEventClaimsTx(ctx context.Context, tx storage.Tx, scheduleID, kind string, at time.Time) error {
	_, err := tx.ExecContext(ctx, fmt.Sprintf(`
		UPDATE %s SET status = 'skipped', error = ?, completed_at = ?
		WHERE schedule_id = ? AND status = 'claimed' AND (? OR source_run_id <> '')
	`, s.occurrencesTable), eventSubscriptionChanged, s.taskScheduleTimeValue(at), scheduleID, kind == TaskScheduleKindTaskFailed)
	return err
}

func (s *SQLiteStore) pauseFailureTriggersTx(ctx context.Context, tx storage.Tx, sourceTaskID string) error {
	now := time.Now().UTC()
	rows, err := tx.QueryContext(ctx, fmt.Sprintf(`
		UPDATE %s SET enabled = FALSE, pending_run_id = '', next_run_at = NULL,
			updated_at = ?, revision = revision + 1
		WHERE source_task_id = ? AND source_task_id <> '' AND enabled RETURNING id
	`, s.schedulesTable), s.taskScheduleTimeValue(now), sourceTaskID)
	if err != nil {
		return err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if err := s.skipEventClaimsTx(ctx, tx, id, TaskScheduleKindTaskFailed, now); err != nil {
			return err
		}
	}
	return nil
}
