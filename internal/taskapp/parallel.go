package taskapp

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/hecatehq/hecate/internal/gitrunner"
	"github.com/hecatehq/hecate/pkg/types"
)

var ErrParallelReview = errors.New("parallel work changed; review the current teammates, base and policies again")

type ParallelCommand struct {
	ProjectID, SourceRoot, RequestedProvider, RequestedModel string
	Members                                                  [2]ParallelMember
}

type ParallelMember struct {
	Owner                        types.TaskTeammate
	Title, Prompt, AgentPresetID string
	BudgetMicrosUSD              int64
}

type ParallelPlan struct {
	Tasks        [2]types.Task
	ReviewDigest string
}

// Resolve both members before saving either. The digest covers effective
// policy, attribution, route, canonical source, base and both work orders.
// IDs and timestamps are assigned only to the confirmed pair.
func (app *Application) PrepareParallel(ctx context.Context, cmd ParallelCommand) (ParallelPlan, error) {
	var plan ParallelPlan
	a, b := cmd.Members[0], cmd.Members[1]
	if a.Owner.TeammateID == b.Owner.TeammateID || strings.TrimSpace(a.Prompt) == strings.TrimSpace(b.Prompt) {
		return plan, Validation(errors.New("choose two different teammates and give each distinct instructions"))
	}
	if cmd.SourceRoot == "" || a.BudgetMicrosUSD <= 0 || b.BudgetMicrosUSD <= 0 {
		return plan, Validation(errors.New("choose a Git source and positive cost ceilings for both Tasks"))
	}
	for i, m := range cmd.Members {
		create, err := rosterTaskCommand(m.Owner, ResponsibilityCommand{
			ProjectID: cmd.ProjectID, SourceRoot: cmd.SourceRoot,
			Title: m.Title, Prompt: m.Prompt, AgentPresetID: m.AgentPresetID, BudgetMicrosUSD: m.BudgetMicrosUSD,
			RequestedProvider: cmd.RequestedProvider, RequestedModel: cmd.RequestedModel,
		})
		if err != nil {
			return ParallelPlan{}, err
		}
		task, err := app.prepareTask(ctx, create, m.Owner)
		if err != nil {
			return ParallelPlan{}, err
		}
		task.ID, task.CreatedAt, task.UpdatedAt = "", time.Time{}, time.Time{}
		task.OriginKind = types.ParallelTaskOrigin
		task.SystemPrompt = strings.TrimSpace(task.SystemPrompt + "\n\nThis is a private parallel checkout. Keep HEAD unchanged. If writes are permitted, stage only intended new files so they appear in patch review. Never push or integrate changes.")
		plan.Tasks[i] = task
	}
	if plan.Tasks[0].WorkingDirectory != plan.Tasks[1].WorkingDirectory {
		return ParallelPlan{}, ErrParallelReview
	}
	base, err := gitrunner.NewLocalRunner().ParallelBase(ctx, plan.Tasks[0].WorkingDirectory)
	if err != nil {
		return ParallelPlan{}, err
	}
	for i := range plan.Tasks {
		plan.Tasks[i].ParallelBaseCommit = base
	}
	body, err := json.Marshal(plan.Tasks)
	if err != nil {
		return ParallelPlan{}, err
	}
	plan.ReviewDigest = fmt.Sprintf("sha256:%x", sha256.Sum256(body))
	return plan, nil
}

// Hold the project/roster admission through creation. Do not start a
// single Task when creation of its peer failed. A partial write remains
// visible in Tasks; an ambiguous commit must not be replayed or deleted.
func (app *Application) CreateParallel(ctx context.Context, cmd ParallelCommand, digest string) ([2]types.Task, error) {
	var tasks [2]types.Task
	if app.runner == nil {
		return tasks, ErrRunnerNotConfigured
	}
	plan, err := app.PrepareParallel(ctx, cmd)
	if err != nil {
		return tasks, err
	}
	if digest != plan.ReviewDigest {
		return tasks, ErrParallelReview
	}
	group := app.idgen("parallel")
	for i, task := range plan.Tasks {
		task.ID, task.OriginID = app.idgen("task"), group
		task.CreatedAt = app.now().UTC()
		task.UpdatedAt = task.CreatedAt
		tasks[i], err = app.store.CreateTask(ctx, task)
		if err != nil {
			return tasks, err
		}
	}
	return tasks, nil
}

type ParallelStart struct {
	TaskID string
	RunID  string
}

// Each runner rechecks its membership and source independently. A failed
// start can be post-commit; return its Task link for inspection rather
// than retrying, dropping the peer, or assuming no work was admitted.
func (app *Application) StartParallel(ctx context.Context, tasks [2]types.Task) [2]ParallelStart {
	var starts [2]ParallelStart
	var wg sync.WaitGroup
	for i, task := range tasks {
		wg.Go(func() {
			starts[i].TaskID = task.ID
			if result, err := app.StartTask(ctx, task); err == nil && result != nil {
				starts[i].RunID = result.Run.ID
			}
		})
	}
	wg.Wait()
	return starts
}
