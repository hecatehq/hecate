package api

import (
	"errors"
	"net/http"

	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/internal/gitrunner"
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
		taskapp.ErrDeletePendingReply,
		taskapp.ErrRunNotRetryable,
		taskapp.ErrRunNotResumable,
		taskapp.ErrOriginRunAdmissionClosed,
		taskapp.ErrOriginUnavailable,
	),
}

func writeTaskAppError(w http.ResponseWriter, err error) bool {
	if errors.Is(err, gitrunner.ErrParallelBase) {
		WriteError(w, http.StatusConflict, errCodeConflict, gitrunner.ErrParallelBase.Error())
		return true
	}
	if errors.Is(err, taskapp.ErrParallelReview) {
		WriteError(w, http.StatusConflict, errCodeConflict, taskapp.ErrParallelReview.Error())
		return true
	}
	if errors.Is(err, taskapp.ErrResponsibilitySource) && !taskapp.IsValidationError(err) {
		WriteError(w, http.StatusConflict, errCodeConflict, taskapp.ErrResponsibilitySource.Error())
		return true
	}
	if errors.Is(err, types.ErrTeammateRecallStale) {
		writeRecallConflict(w)
		return true
	}
	if errors.Is(err, chatapp.ErrPersonalConversationTurnRequired) {
		WriteError(w, http.StatusConflict, errCodeConflict, chatapp.ErrPersonalConversationTurnRequired.Error())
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
		const message = "The original teammate's project responsibility changed. Start a new assignment or set up new recurring work from the roster."
		WriteErrorDetails(w, http.StatusConflict, errCodeConflict, message, ErrorDetails{
			UserMessage: message, OperatorAction: "Check the current roster. Pause any old schedule in Tasks.",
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
