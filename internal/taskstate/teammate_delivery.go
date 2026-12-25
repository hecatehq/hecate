package taskstate

import (
	"context"
	"errors"

	"github.com/hecatehq/hecate/pkg/types"
)

type TeammateDeliveryAction int

const (
	TeammateAttempted TeammateDeliveryAction = iota + 1
	TeammateSent
	TeammateWithheld
	TeammateWithdrawn
)

// Receipts are private run metadata, not client-appendable run events. Each
// attempt commits before dispatch. A crash or transport failure after that
// point must leave its disclosure uncertain rather than imply nothing was sent.
type TeammateDeliveryUpdate struct {
	TaskID, RunID, Digest string
	Action                TeammateDeliveryAction
}

func (u TeammateDeliveryUpdate) apply(task types.Task, run *types.TaskRun) error {
	if task.ID != u.TaskID || run.TaskID != task.ID || run.ID != u.RunID ||
		task.TeammateRecall == nil || u.Digest == "" || task.TeammateRecall.Digest != u.Digest {
		return types.ErrTeammateRecallStale
	}
	d := &run.TeammateDelivery
	switch u.Action {
	case TeammateAttempted:
		if run.Status != "running" || task.LatestRunID != run.ID ||
			run.ProjectID != task.ProjectID || run.WorkItemID != task.WorkItemID || run.AssignmentID != task.AssignmentID ||
			run.ScheduleID != "" || run.ScheduleOccurrenceID != "" || !run.ScheduledFor.IsZero() || run.WorkflowMode != "" ||
			run.Provider != task.TeammateRecall.Provider || run.Model != task.TeammateRecall.Model {
			return types.ErrTeammateRecallStale
		}
		d.Attempts++
	case TeammateSent:
		// Cancellation may win while a previously admitted call is in flight.
		// Only update its evidence, never resurrect or otherwise settle the run.
		if d.Sent >= d.Attempts {
			return errors.New("no outstanding private dispatch")
		}
		d.Sent++
	case TeammateWithheld:
		if types.IsTerminalTaskRunStatus(run.Status) {
			return types.ErrTeammateRecallStale
		}
		d.Withheld++
	case TeammateWithdrawn:
		// Only the writer of a committed attempt can positively confirm
		// that it withheld the input before handing it to the provider.
		// A crash or failed correction leaves that attempt uncertain.
		if d.Sent >= d.Attempts {
			return errors.New("no outstanding private dispatch")
		}
		d.Attempts--
		d.Withheld++
	default:
		return errors.New("invalid private dispatch receipt")
	}
	return nil
}

func (s *MemoryStore) RecordTeammateDelivery(ctx context.Context, update TeammateDeliveryUpdate) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	run := s.runs[update.RunID]
	if err := update.apply(s.tasks[update.TaskID], &run); err != nil {
		return err
	}
	s.runs[run.ID] = run
	s.signalRun(run.ID)
	return nil
}

func (s *SQLiteStore) RecordTeammateDelivery(ctx context.Context, update TeammateDeliveryUpdate) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Match lifecycle lock order: Task, then Run. The transaction holds both
	// through commit (BEGIN IMMEDIATE on SQLite, FOR UPDATE on PostgreSQL).
	task, err := s.sqliteGetTaskTx(ctx, tx, update.TaskID)
	if err != nil {
		return err
	}
	run, err := s.sqliteGetRunTx(ctx, tx, update.TaskID, update.RunID)
	if err != nil {
		return err
	}
	if err := update.apply(task, &run); err != nil {
		return err
	}
	if err := s.sqliteUpdateRunTx(ctx, tx, run); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.signalRun(run.ID)
	return nil
}
