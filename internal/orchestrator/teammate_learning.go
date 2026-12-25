package orchestrator

import (
	"context"
	"path/filepath"
	"strings"

	"github.com/hecatehq/hecate/internal/projectlearning"
	"github.com/hecatehq/hecate/pkg/types"
)

// SetTeammatePackageObserver installs the application's private observation
// sink before workers start. It receives facts, never file or lockfile bytes.
func (r *Runner) SetTeammatePackageObserver(observe func(context.Context, types.Task, projectlearning.Observation)) {
	r.observeTeammatePackage = observe
}

// Bind the same admission classification used for work history. Approval
// requeues of the first attempt still belong to the same Task.
func (r *Runner) packageObserver(ctx context.Context, task types.Task, run types.TaskRun) func(projectlearning.Observation) {
	observe := r.observeTeammatePackage
	if observe == nil || task.ProjectID == "" || task.OutcomeTeammateID() == "" ||
		task.WorkspaceReuse || !filepath.IsAbs(task.WorkingDirectory) ||
		run.TeammateAttempt != types.TeammateAttemptFirst || run.Number != 1 ||
		run.TaskID != task.ID || run.ProjectID != task.ProjectID || run.WorkflowMode != "" ||
		run.ScheduleID != "" || run.ScheduleOccurrenceID != "" || !run.ScheduledFor.IsZero() ||
		strings.TrimSpace(run.WorkspacePath) == "" {
		return nil
	}
	return func(fact projectlearning.Observation) {
		if ctx.Err() == nil {
			observe(ctx, task, fact)
		}
	}
}
