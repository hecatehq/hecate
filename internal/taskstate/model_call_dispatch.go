package taskstate

import (
	"context"
	"errors"

	"github.com/hecatehq/hecate/pkg/types"
)

// ErrRunClaimLost tells the displaced worker to leave settlement and the
// queue entry to the current owner.
var ErrRunClaimLost = errors.New("run claim is no longer active")

// ModelCallDispatch covers one logical model call, including any routing
// attempts. Keep it on the Run: event history can be pruned or appended by
// clients and cannot grant authority to repeat a potentially billed request.
type ModelCallDispatch struct {
	TaskID, RunID, TraceID string
	Index                  int
	Checkpointed           bool
	TotalCostMicrosUSD     int64
}

func (u ModelCallDispatch) apply(task types.Task, run *types.TaskRun) error {
	// Every successful queue claim assigns a fresh trace. An old worker may
	// neither begin a call after takeover nor release another claim's fence.
	if run.Status == "cancelled" {
		// The cancellation request can have its own trace. The executor
		// still owes the winner any usage it has already observed.
		return context.Canceled
	}
	if u.TaskID == "" || u.RunID == "" || u.TraceID == "" || task.ID != u.TaskID ||
		run.ID != u.RunID || run.TaskID != task.ID || task.LatestRunID != run.ID ||
		run.Status != "running" || u.TraceID != run.TraceID {
		return ErrRunClaimLost
	}
	if u.Index <= run.ModelCallCount || u.Index <= 0 {
		return errors.New("model call already checkpointed or invalid")
	}
	fence := types.ModelDispatchFence{Index: u.Index, TraceID: u.TraceID}
	if !u.Checkpointed {
		if run.ModelCallInFlight != (types.ModelDispatchFence{}) {
			return errors.New("model call already in flight")
		}
		run.ModelCallInFlight = fence
		return nil
	}
	if run.ModelCallInFlight != fence {
		return errors.New("model call checkpoint does not match the outstanding request")
	}
	run.ModelCallCount = u.Index
	run.TotalCostMicrosUSD = max(run.TotalCostMicrosUSD, u.TotalCostMicrosUSD)
	run.ModelCallInFlight = types.ModelDispatchFence{}
	return nil
}

func (s *MemoryStore) RecordModelCallDispatch(ctx context.Context, update ModelCallDispatch) error {
	return s.updateDispatchMetadata(ctx, update.TaskID, update.RunID, update.apply)
}

func (s *SQLiteStore) RecordModelCallDispatch(ctx context.Context, update ModelCallDispatch) error {
	return s.updateDispatchMetadata(ctx, update.TaskID, update.RunID, update.apply)
}

func (s *MemoryStore) updateDispatchMetadata(ctx context.Context, taskID, runID string, apply func(types.Task, *types.TaskRun) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	run := s.runs[runID]
	if err := apply(s.tasks[taskID], &run); err != nil {
		return err
	}
	s.runs[run.ID] = run
	s.signalRun(run.ID)
	return nil
}

func (s *SQLiteStore) updateDispatchMetadata(ctx context.Context, taskID, runID string, apply func(types.Task, *types.TaskRun) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Match lifecycle lock order: Task, then Run. The transaction holds both
	// through commit (BEGIN IMMEDIATE on SQLite, FOR UPDATE on PostgreSQL).
	task, err := s.sqliteGetTaskTx(ctx, tx, taskID)
	if err != nil {
		return err
	}
	run, err := s.sqliteGetRunTx(ctx, tx, taskID, runID)
	if err != nil {
		return err
	}
	if err := apply(task, &run); err != nil {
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
