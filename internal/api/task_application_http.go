package api

import (
	"errors"
	"net/http"

	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/internal/projectworkapp"
	"github.com/hecatehq/hecate/internal/taskapp"
	"github.com/hecatehq/hecate/pkg/types"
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
	if errors.Is(err, types.ErrTeammateRecallStale) {
		writeRecallConflict(w)
		return true
	}
	if errors.Is(err, chatapp.ErrProjectConversationTurnRequired) {
		WriteError(w, http.StatusConflict, errCodeConflict, chatapp.ErrProjectConversationTurnRequired.Error())
		return true
	}
	if errors.Is(err, chatapp.ErrTeammateRemoved) {
		WriteError(w, http.StatusConflict, errCodeConflict, chatapp.ErrTeammateRemoved.Error())
		return true
	}
	if errors.Is(err, projectworkapp.ErrTeammateChanged) {
		const message = "The original teammate's project responsibility changed. Start a new assignment to choose a teammate."
		WriteErrorDetails(w, http.StatusConflict, errCodeConflict, message, ErrorDetails{
			UserMessage: message, OperatorAction: "Create a new assignment with a current roster member or no teammate.",
		})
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
