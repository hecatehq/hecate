package taskschedule

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/apperrors"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

var (
	ErrStoreNotConfigured             = errors.New("task schedule store is not configured")
	ErrTaskStoreNotConfigured         = errors.New("task store is not configured")
	ErrTaskIDRequired                 = errors.New("task id is required")
	ErrTaskNotFound                   = errors.New("task not found")
	ErrChatOwnedTaskCannotBeScheduled = errors.New("chat-owned tasks cannot be scheduled")
	ErrPrivateRecallCannotBeScheduled = errors.New("tasks with private teammate recall cannot be scheduled; create a task without recall")
	ErrTeammateAdmissionUnavailable   = errors.New("could not verify the task's teammate for scheduling")
	ErrScheduleNotFound               = errors.New("task schedule not found")
	ErrScheduleUpdateConflict         = errors.New("task schedule changed while updating; reload and try again")
	ErrOnceScheduleElapsed            = errors.New("once schedule fired or changed while updating; choose a future run_at")
)

const maxScheduleUpdateAttempts = 8

// TeammateAdmission pins the reviewed membership through the schedule write.
// It grants no future run authority: the runner checks each occurrence anew.
type TeammateAdmission func(ctx context.Context, task types.Task, reportSource *types.Task) (context.Context, func(), error)

type Application struct {
	store         taskstate.ScheduleStore
	tasks         taskstate.Store
	idgen         func(string) string
	now           func() time.Time
	beginTeammate TeammateAdmission
}

type Options struct {
	Store         taskstate.ScheduleStore
	Tasks         taskstate.Store
	IDGenerator   func(string) string
	Now           func() time.Time
	BeginTeammate TeammateAdmission
}

type UpsertCommand struct {
	TaskID         string
	SourceTaskID   string
	Kind           string
	CronExpression string
	Timezone       string
	RunAt          time.Time
	Enabled        bool
}

func New(opts Options) *Application {
	app := &Application{
		store: opts.Store, tasks: opts.Tasks, idgen: opts.IDGenerator, now: opts.Now,
		beginTeammate: opts.BeginTeammate,
	}
	if app.idgen == nil {
		app.idgen = newResourceID
	}
	if app.now == nil {
		app.now = func() time.Time { return time.Now().UTC() }
	}
	return app
}

func (app *Application) Upsert(ctx context.Context, cmd UpsertCommand) (taskstate.TaskSchedule, error) {
	if app == nil || app.store == nil {
		return taskstate.TaskSchedule{}, ErrStoreNotConfigured
	}
	if app.tasks == nil {
		return taskstate.TaskSchedule{}, ErrTaskStoreNotConfigured
	}
	taskID := strings.TrimSpace(cmd.TaskID)
	if taskID == "" {
		return taskstate.TaskSchedule{}, apperrors.Validation(ErrTaskIDRequired)
	}
	task, found, err := app.tasks.GetTask(ctx, taskID)
	if err != nil {
		return taskstate.TaskSchedule{}, err
	}
	if !found {
		return taskstate.TaskSchedule{}, ErrTaskNotFound
	}
	if task.OriginKind == types.TaskOriginTeammateReview {
		return taskstate.TaskSchedule{}, apperrors.Validation(errors.New("one-off teammate reviews cannot be scheduled"))
	}
	if strings.TrimSpace(task.OriginKind) == "chat" {
		return taskstate.TaskSchedule{}, apperrors.Validation(ErrChatOwnedTaskCannotBeScheduled)
	}
	if task.OriginKind == types.ParallelTaskOrigin {
		return taskstate.TaskSchedule{}, apperrors.Validation(errors.New("parallel teammate Tasks cannot be scheduled"))
	}
	if cmd.Enabled && task.TeammateRecall != nil {
		return taskstate.TaskSchedule{}, apperrors.Validation(ErrPrivateRecallCannotBeScheduled)
	}
	var reportSource *types.Task
	if cmd.Enabled && strings.TrimSpace(cmd.Kind) == taskstate.TaskScheduleKindTeammateReport {
		reportSource, err = app.reportSource(ctx, task, strings.TrimSpace(cmd.SourceTaskID))
		if err != nil {
			return taskstate.TaskSchedule{}, err
		}
	}
	if cmd.Enabled && task.Teammate != (types.TaskTeammate{}) {
		if app.beginTeammate == nil {
			return taskstate.TaskSchedule{}, ErrTeammateAdmissionUnavailable
		}
		var release func()
		ctx, release, err = app.beginTeammate(ctx, task, reportSource)
		if err != nil {
			return taskstate.TaskSchedule{}, err
		}
		defer release()
	}

	contended := false
	for range maxScheduleUpdateAttempts {
		if err := ctx.Err(); err != nil {
			return taskstate.TaskSchedule{}, err
		}
		now := app.now().UTC()
		existing, found, err := app.store.GetTaskScheduleByTask(ctx, taskID)
		if err != nil {
			return taskstate.TaskSchedule{}, err
		}
		expectedRevision := int64(0)
		schedule := taskstate.TaskSchedule{TaskID: taskID, CreatedAt: now}
		if found {
			expectedRevision = existing.Revision
			schedule.ID = existing.ID
			schedule.CreatedAt = existing.CreatedAt
		} else {
			schedule.ID = app.idgen("schedule")
		}
		schedule.Kind = cmd.Kind
		schedule.SourceTaskID = cmd.SourceTaskID
		schedule.CronExpression = cmd.CronExpression
		schedule.Timezone = cmd.Timezone
		schedule.RunAt = cmd.RunAt
		schedule.Enabled = cmd.Enabled
		schedule.UpdatedAt = now
		schedule, err = Normalize(schedule, now)
		if err != nil {
			if contended && errors.Is(err, ErrRunAtNotFuture) {
				return taskstate.TaskSchedule{}, apperrors.Conflict(ErrOnceScheduleElapsed)
			}
			return taskstate.TaskSchedule{}, apperrors.Validation(err)
		}
		if schedule.IsEvent() {
			if !task.IsTeammateResponsibility() || task.ExecutionKind != "agent_loop" || task.WorkflowMode != "" {
				return taskstate.TaskSchedule{}, apperrors.Validation(ErrFailureSource)
			}
			// A pause must remain available even if the source has since
			// disappeared. Re-enabling always checks the live source again.
			same := found && existing.Kind == schedule.Kind && existing.SourceTaskID == schedule.SourceTaskID
			if schedule.Kind == taskstate.TaskScheduleKindTeammateReport {
				if !same && !schedule.Enabled {
					if _, err := app.reportSource(ctx, task, schedule.SourceTaskID); err != nil {
						return taskstate.TaskSchedule{}, err
					}
				}
			} else if !same || schedule.Enabled {
				source, exists, err := app.tasks.GetTask(ctx, schedule.SourceTaskID)
				if err != nil {
					return taskstate.TaskSchedule{}, err
				}
				if !exists || !taskstate.EligibleFailureSource(source, task.ProjectID) {
					return taskstate.TaskSchedule{}, apperrors.Validation(ErrFailureSource)
				}
			}
			// Don't throw away a pending event on an idempotent PUT.
			if same && existing.Enabled == schedule.Enabled {
				return existing, nil
			}
		}
		stored, applied, err := app.store.CompareAndSwapTaskSchedule(ctx, taskstate.TaskScheduleCompareAndSwap{
			Schedule: schedule, ExpectedRevision: expectedRevision,
		})
		if errors.Is(err, taskstate.ErrFailureSourceChanged) {
			return taskstate.TaskSchedule{}, apperrors.Conflict(ErrFailureSource)
		}
		if errors.Is(err, taskstate.ErrReportSourceChanged) {
			return taskstate.TaskSchedule{}, apperrors.Conflict(ErrReportSource)
		}
		if err != nil {
			return taskstate.TaskSchedule{}, app.mapTaskDeletionRace(ctx, taskID, err)
		}
		if applied {
			return stored, nil
		}
		contended = true
	}
	return taskstate.TaskSchedule{}, app.mapTaskDeletionRace(
		ctx,
		taskID,
		apperrors.Conflict(ErrScheduleUpdateConflict),
	)
}

func (app *Application) reportSource(ctx context.Context, target types.Task, id string) (*types.Task, error) {
	if !taskstate.EligibleReportReviewer(target) {
		return nil, apperrors.Validation(ErrReportReviewer)
	}
	if id == "" || id == target.ID || len(id) > 256 || strings.ContainsRune(id, 0) {
		return nil, apperrors.Validation(ErrReportSource)
	}
	source, found, err := app.tasks.GetTask(ctx, id)
	if err != nil {
		return nil, err
	}
	if !found || source.ID != id || source.ProjectID != target.ProjectID {
		return nil, apperrors.Validation(ErrReportSource)
	}
	schedule, found, err := app.store.GetTaskScheduleByTask(ctx, id)
	if err != nil {
		return nil, err
	}
	if !found || !taskstate.EligibleReportSource(source, target, schedule) {
		return nil, apperrors.Validation(ErrReportSource)
	}
	return &source, nil
}

func (app *Application) mapTaskDeletionRace(ctx context.Context, taskID string, fallback error) error {
	_, found, err := app.tasks.GetTask(ctx, taskID)
	if err != nil {
		return err
	}
	if !found {
		return ErrTaskNotFound
	}
	return fallback
}

func (app *Application) GetForTask(ctx context.Context, taskID string) (taskstate.TaskSchedule, error) {
	if app == nil || app.store == nil {
		return taskstate.TaskSchedule{}, ErrStoreNotConfigured
	}
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return taskstate.TaskSchedule{}, apperrors.Validation(ErrTaskIDRequired)
	}
	schedule, found, err := app.store.GetTaskScheduleByTask(ctx, taskID)
	if err != nil {
		return taskstate.TaskSchedule{}, err
	}
	if !found {
		return taskstate.TaskSchedule{}, ErrScheduleNotFound
	}
	return schedule, nil
}

func (app *Application) List(ctx context.Context, filter taskstate.TaskScheduleFilter) ([]taskstate.TaskSchedule, error) {
	if app == nil || app.store == nil {
		return nil, ErrStoreNotConfigured
	}
	return app.store.ListTaskSchedules(ctx, filter)
}

func (app *Application) DeleteForTask(ctx context.Context, taskID string) error {
	schedule, err := app.GetForTask(ctx, taskID)
	if err != nil {
		return err
	}
	return app.store.DeleteTaskSchedule(ctx, schedule.ID)
}

func (app *Application) ListOccurrencesForTask(ctx context.Context, taskID string, limit int) ([]taskstate.TaskScheduleOccurrence, error) {
	schedule, err := app.GetForTask(ctx, taskID)
	if err != nil {
		return nil, err
	}
	return app.store.ListTaskScheduleOccurrences(ctx, taskstate.TaskScheduleOccurrenceFilter{
		ScheduleID: schedule.ID,
		Limit:      limit,
	})
}

func newResourceID(prefix string) string {
	var entropy [16]byte
	if _, err := rand.Read(entropy[:]); err != nil {
		panic("crypto/rand failed: " + err.Error())
	}
	return prefix + "_" + hex.EncodeToString(entropy[:])
}
