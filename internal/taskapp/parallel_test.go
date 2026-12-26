package taskapp

import (
	"context"
	"errors"
	"testing"

	"github.com/hecatehq/hecate/internal/orchestrator"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

type partialParallelRunner struct {
	*recordingTaskApplicationRunner
}

func (r partialParallelRunner) StartTask(_ context.Context, task types.Task, _ func(string) string) (*orchestrator.StartTaskResult, error) {
	if task.ID == "uncertain" {
		return nil, errors.New("queue unavailable")
	}
	return &orchestrator.StartTaskResult{Run: types.TaskRun{ID: "started"}}, nil
}

func TestParallelStartKeepsUnconfirmedTaskLinkAndAdmittedPeer(t *testing.T) {
	t.Parallel()
	store := taskstate.NewMemoryStore()
	app := New(Options{Store: store, Runner: partialParallelRunner{}})
	starts := app.StartParallel(t.Context(), [2]types.Task{{ID: "uncertain"}, {ID: "peer"}})
	if starts[0] != (ParallelStart{TaskID: "uncertain"}) || starts[1] != (ParallelStart{TaskID: "peer", RunID: "started"}) {
		t.Fatalf("unexpected starts: %+v", starts)
	}
}
