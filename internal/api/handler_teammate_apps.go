package api

import (
	"context"
	"errors"
	"io"
	"net/http"

	strict "github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/internal/connectedapps"
	"github.com/hecatehq/hecate/internal/projectruntime"
)

// The runner is constructed before the configured stores are attached.
// An unwired Service advertises no grants, including in remote mode.
type appRuntime struct {
	*connectedapps.Service
	forget func(context.Context, projectruntime.Teammate) error
}

func (h *Handler) SetConnectedApps(apps *connectedapps.Service) {
	// A local database can be reopened in remote mode. Directory deletion
	// still cleans up that identity without enabling app dispatch or settings.
	h.connectedApps.forget = apps.Forget
	if !h.config.Server.RemoteRuntimeMode {
		h.connectedApps.Service = apps
	}
}

type teammateAppsData struct {
	TeammateID string                 `json:"teammate_id"`
	Apps       []connectedapps.Status `json:"apps"`
}

type appAccountsData struct {
	OwnerID string                  `json:"owner_id"`
	Apps    []connectedapps.Account `json:"apps"`
}

func (h *Handler) requireLocalApps(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Cache-Control", "private, no-store")
	if h.config.Server.RemoteRuntimeMode {
		WriteError(w, http.StatusForbidden, errCodeForbidden, remoteRuntimeLocalOnlyMessage)
		return false
	}
	if !requireLoopbackClient(w, r, "app settings") {
		return false
	}
	if h.connectedApps == nil || h.connectedApps.Service == nil {
		WriteError(w, http.StatusServiceUnavailable, errCodeGatewayError, "app settings are unavailable")
		return false
	}
	return true
}

// Keep secret values, decoder diagnostics and unknown field names out of
// responses. Strict decoding rejects duplicated keys at every level.
func decodeAppSettings[T any](w http.ResponseWriter, r *http.Request) *T {
	var change *T
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32<<10))
	if err != nil || strict.Unmarshal(raw, &change, strict.RejectUnknownMembers(true)) != nil || change == nil {
		writeAppSettingsError(w, connectedapps.ErrInvalid)
		return nil
	}
	return change
}

func (h *Handler) HandleAppAccounts(w http.ResponseWriter, r *http.Request) {
	if !h.requireLocalApps(w, r) {
		return
	}
	ctx, span := h.startTeammateSpan(r, "settings.app_accounts")
	defer span.End()
	id := r.PathValue("owner_id")
	if r.Method == http.MethodPut {
		change := decodeAppSettings[connectedapps.AccountChange](w, r)
		if change == nil {
			return
		}
		if err := h.connectedApps.UpdateAccount(ctx, id, r.PathValue("app"), *change); err != nil {
			writeAppSettingsError(w, err)
			return
		}
	}
	items, err := h.connectedApps.Accounts(ctx, id)
	if err != nil {
		writeAppSettingsError(w, err)
		return
	}
	writeTeammateResponse(w, http.StatusOK, "app_accounts", appAccountsData{OwnerID: id, Apps: items})
}

func (h *Handler) HandleTeammateApps(w http.ResponseWriter, r *http.Request) {
	if !h.requireLocalApps(w, r) {
		return
	}
	ctx, span := h.startTeammateSpan(r, "teammates.apps")
	defer span.End()
	id := r.PathValue("teammate_id")
	if r.Method == http.MethodPut {
		change := decodeAppSettings[connectedapps.Change](w, r)
		if change == nil {
			return
		}
		if err := h.connectedApps.Update(ctx, id, r.PathValue("app"), *change); err != nil {
			writeAppSettingsError(w, err)
			return
		}
	}
	apps, err := h.connectedApps.List(ctx, id)
	if err != nil {
		writeAppSettingsError(w, err)
		return
	}
	writeTeammateResponse(w, http.StatusOK, "teammate_apps", teammateAppsData{TeammateID: id, Apps: apps})
}

func writeAppSettingsError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, connectedapps.ErrInvalid):
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, connectedapps.ErrInvalid.Error())
	case errors.Is(err, connectedapps.ErrMissing):
		WriteError(w, http.StatusNotFound, errCodeNotFound, connectedapps.ErrMissing.Error())
	case errors.Is(err, connectedapps.ErrChanged):
		WriteError(w, http.StatusConflict, errCodeConflict, connectedapps.ErrChanged.Error())
	default:
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "could not access app settings")
	}
}
