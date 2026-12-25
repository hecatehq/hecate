package api

import (
	"errors"
	"net/http"

	"github.com/hecatehq/hecate/internal/projectworkapp"
	"github.com/hecatehq/hecate/internal/taskapp"
)

var taskAppErrorMappings = []appErrorMapping{
	validationAppErrorMapping(http.StatusBadRequest, errCodeInvalidRequest),
	sentinelAppErrorMapping(http.StatusBadRequest, errCodeInvalidRequest,
		taskapp.ErrStoreNotConfigured,
		taskapp.ErrRunnerNotConfigured,
		taskapp.ErrProjectStoreNotConfigured,
		taskapp.ErrProjectNotFound,
		taskapp.ErrPromptRequired,
		taskapp.ErrRunNotModelCallRetryable,
		taskapp.ErrBudgetLower,
	),
	sentinelAppErrorMapping(http.StatusNotFound, errCodeNotFound,
		taskapp.ErrAgentPresetNotFound,
		taskapp.ErrTaskNotFound,
		taskapp.ErrRunNotFound,
		taskapp.ErrApprovalNotFound,
	),
	sentinelAppErrorMapping(http.StatusConflict, errCodeInvalidRequest,
		taskapp.ErrActiveRun,
		taskapp.ErrOtherActiveRun,
		taskapp.ErrDeleteActiveRun,
		taskapp.ErrRunNotRetryable,
		taskapp.ErrRunNotResumable,
		taskapp.ErrOriginRunAdmissionClosed,
		taskapp.ErrOriginUnavailable,
	),
}

func writeTaskAppError(w http.ResponseWriter, err error) bool {
	if errors.Is(err, projectworkapp.ErrTeammateChanged) {
		WriteError(w, http.StatusConflict, errCodeConflict, "The original teammate's project responsibility changed. Start a new assignment to choose a teammate.")
		return true
	}
	if errors.Is(err, taskapp.ErrAgentPresetStoreNotConfigured) {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, taskapp.ErrAgentPresetStoreNotConfigured.Error())
		return true
	}
	if errors.Is(err, taskapp.ErrOriginValidationFailed) {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, taskapp.ErrOriginValidationFailed.Error())
		return true
	}
	return writeAppError(w, err, taskAppErrorMappings)
}
