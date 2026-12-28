package api

import (
	"errors"
	"net/http"

	"github.com/hecatehq/hecate/internal/chatapp"
)

var chatAppErrorMappings = []appErrorMapping{
	validationAppErrorMapping(http.StatusBadRequest, errCodeInvalidRequest),
	conflictAppErrorMapping(http.StatusConflict, errCodeConflict),
	sentinelAppErrorMapping(http.StatusNotFound, errCodeNotFound, chatapp.ErrSessionNotFound),
	sentinelAppErrorMapping(http.StatusGone, errCodeAgentAdapterNotFound, chatapp.ErrSessionUnlisted),
	sentinelAppErrorMapping(http.StatusNotFound, errCodeNotFound, chatapp.ErrTeammateNotFound),
	sentinelAppErrorMapping(http.StatusBadRequest, errCodeInvalidRequest, chatapp.ErrNoSettingsProvided),
	sentinelAppErrorMapping(http.StatusBadRequest, errCodeInvalidRequest, chatapp.ErrNothingToCompact),
	sentinelAppErrorMapping(http.StatusConflict, errCodeRuntimeMismatch,
		chatapp.ErrExternalSessionOnly,
		chatapp.ErrHecateSessionOnly,
	),
}

func writeChatAppError(w http.ResponseWriter, err error) bool {
	return writeAppError(w, err, chatAppErrorMappings)
}

func (h *Handler) writeChatTurnAdmissionFailure(w http.ResponseWriter, r *http.Request, sessionID string, err error) {
	if writeChatAdmissionError(w, err) {
		return
	}
	h.logger.ErrorContext(r.Context(), "chat.turn_admission_failed", "session_id", sessionID, "error", err)
	WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "failed to verify chat turn admission")
}

func writeChatAdmissionError(w http.ResponseWriter, err error) bool {
	var limitErr chatapp.MessageLimitError
	if errors.As(err, &limitErr) {
		switch limitErr.Code {
		case "turns":
			WriteErrorDetails(w, http.StatusUnprocessableEntity, errCodeSessionLimitExceeded, limitErr.Message, ErrorDetails{
				Fields: map[string]any{
					"limit":      limitErr.Limit,
					"turns_used": limitErr.TurnsUsed,
				},
			})
		case "duration":
			WriteErrorDetails(w, http.StatusUnprocessableEntity, errCodeSessionDurationLimit, limitErr.Message, ErrorDetails{
				Fields: map[string]any{
					"limit_ms":   limitErr.LimitMS,
					"started_at": formatOptionalTime(limitErr.StartedAt),
					"turns_used": limitErr.TurnsUsed,
				},
			})
		case "idle":
			WriteErrorDetails(w, http.StatusUnprocessableEntity, errCodeSessionIdleTimeout, limitErr.Message, ErrorDetails{
				Fields: map[string]any{
					"limit_ms":   limitErr.LimitMS,
					"updated_at": formatOptionalTime(limitErr.UpdatedAt),
					"turns_used": limitErr.TurnsUsed,
				},
			})
		default:
			WriteError(w, http.StatusUnprocessableEntity, errCodeInvalidRequest, limitErr.Message)
		}
		return true
	}
	switch {
	case errors.Is(err, chatapp.ErrContentRequired):
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
	case errors.Is(err, chatapp.ErrExecutionModeInvalid):
		writeChatExecutionModeInvalid(w)
	case errors.Is(err, chatapp.ErrExternalCannotRunHecate), errors.Is(err, chatapp.ErrHecateCannotRunExternal):
		writeAgentChatRuntimeMismatch(w, err.Error())
	case errors.Is(err, chatapp.ErrTooManyAttachments), errors.Is(err, chatapp.ErrDuplicateAttachmentID), errors.Is(err, chatapp.ErrAttachmentIDRequired):
		WriteError(w, http.StatusUnprocessableEntity, errCodeAttachmentInvalid, err.Error())
	default:
		return writeChatAppError(w, err)
	}
	return true
}
