package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/projectworkapp"
	"github.com/hecatehq/hecate/internal/taskapp"
	"github.com/hecatehq/hecate/internal/taskschedule"
	"github.com/hecatehq/hecate/pkg/types"
)

func (h *Handler) beginTaskScheduleTeammate(ctx context.Context, task types.Task, reportSource *types.Task) (context.Context, func(), error) {
	ctx, release, err := h.beginTeammateExperience(ctx, task.ProjectID)
	if err != nil {
		return ctx, nil, err
	}
	// Even when a departing member may finish the latest run, enrollment
	// is a new attempt. Never present that run's ID or consume a launch lease.
	err = h.projectWorkApplication().CheckTaskTeammate(ctx, task, "")
	// Both Tasks are in this same project. Keep the one roster read lease
	// through enrollment instead of recursively acquiring the project lock.
	if err == nil && reportSource != nil {
		err = h.projectWorkApplication().CheckTaskTeammate(ctx, *reportSource, "")
	}
	if err == nil && task.IsTeammateResponsibility() {
		err = h.validateResponsibilitySource(ctx, task)
	}
	if err == nil {
		return ctx, release, nil
	}
	release()
	switch {
	case errors.Is(err, projectworkapp.ErrTeammateChanged):
		return ctx, nil, projectruntime.ErrRosterChanged
	case errors.Is(err, taskapp.ErrResponsibilitySource):
		return ctx, nil, taskapp.ErrResponsibilitySource
	default:
		return ctx, nil, taskschedule.ErrTeammateAdmissionUnavailable
	}
}

var taskScheduleAppErrorMappings = []appErrorMapping{
	validationAppErrorMapping(http.StatusBadRequest, errCodeInvalidRequest),
	conflictAppErrorMapping(http.StatusConflict, errCodeConflict),
	sentinelAppErrorMapping(http.StatusConflict, errCodeConflict, taskapp.ErrResponsibilitySource),
	sentinelAppErrorMapping(http.StatusBadRequest, errCodeInvalidRequest,
		taskschedule.ErrStoreNotConfigured,
		taskschedule.ErrTaskStoreNotConfigured,
	),
	sentinelAppErrorMapping(http.StatusNotFound, errCodeNotFound,
		taskschedule.ErrTaskNotFound,
		taskschedule.ErrScheduleNotFound,
	),
}

func writeTaskScheduleAppError(w http.ResponseWriter, err error) bool {
	if errors.Is(err, projectruntime.ErrRosterChanged) {
		writeTeammateError(w, err)
		return true
	}
	return writeAppError(w, err, taskScheduleAppErrorMappings)
}
