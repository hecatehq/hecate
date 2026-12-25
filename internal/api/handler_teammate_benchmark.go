package api

import (
	"context"
	"errors"
	"io"
	"net/http"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/pkg/types"
)

type teammateBenchmarkResponse struct {
	TeammateID         string `json:"teammate_id"`
	Scope              string `json:"scope"`
	ProjectID          string `json:"project_id,omitempty"`
	MembershipRevision string `json:"membership_revision,omitempty"`
	Provider           string `json:"provider"`
	Model              string `json:"model"`
	projectapp.BenchmarkResult
}

func (h *Handler) HandlePreviewTeammateBenchmark(w http.ResponseWriter, r *http.Request) {
	h.teammateBenchmark(w, r, false)
}

func (h *Handler) HandleRunTeammateBenchmark(w http.ResponseWriter, r *http.Request) {
	h.teammateBenchmark(w, r, true)
}

func (h *Handler) teammateBenchmark(w http.ResponseWriter, r *http.Request, run bool) {
	op := "preview"
	if run {
		op = "run"
	}
	ctx, span := h.startTeammateSpan(r, "teammates.benchmark."+op)
	defer span.End()
	w.Header().Set("Cache-Control", "private, no-store")
	scope, ok := teammateExperienceScope(r)
	if !ok {
		WriteError(w, 400, errCodeInvalidRequest, "choose personal scope or a project and current membership revision")
		return
	}
	var input struct {
		Provider    string                     `json:"provider"`
		Model       string                     `json:"model"`
		Cases       []projectapp.BenchmarkCase `json:"cases"`
		ReviewToken *string                    `json:"review_token"`
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
	if err != nil || json.Unmarshal(raw, &input, json.RejectUnknownMembers(true)) != nil ||
		!explicitRecallTarget(input.Provider) || !explicitRecallTarget(input.Model) ||
		!projectapp.ValidBenchmarkCases(input.Cases) || run != (input.ReviewToken != nil) || (run && *input.ReviewToken == "") {
		WriteError(w, 400, errCodeInvalidRequest, "choose a local model and one to three distinct questions with short expected answers")
		return
	}
	route, err := h.recallRoute(ctx, input.Provider, input.Model)
	if err != nil || route.Provider != input.Provider || !h.service.LocalBenchmarkRoute(route.Provider, route.Instance) {
		WriteError(w, 422, errCodeModelNotConfigured, "choose an available local provider and explicit model")
		return
	}

	read := func(ctx context.Context) (projectapp.RecallReview, error) {
		ctx, release, err := h.beginTeammateExperience(ctx, scope.ProjectID)
		if err != nil {
			return projectapp.RecallReview{}, err
		}
		defer release()
		return h.projectRoster().ReviewBenchmarkRecall(ctx, scope, route)
	}
	if !run {
		review, err := read(ctx)
		if err != nil {
			writeTeammateError(w, err)
			return
		}
		token, err := h.teammateBenchmarks.Preview(review, input.Cases)
		if err != nil {
			writeBenchmarkError(w, err)
			return
		}
		lessons, _ := review.Preview()
		writeTeammateResponse(w, 200, "teammate_benchmark_preview", renderRecallPreview(scope, route, lessons, token))
		return
	}

	result, err := h.teammateBenchmarks.Run(ctx, *input.ReviewToken, input.Cases, read, h.service)
	if err != nil {
		writeBenchmarkError(w, err)
		return
	}
	data := teammateBenchmarkResponse{
		TeammateID: scope.TeammateID, Scope: "personal", ProjectID: scope.ProjectID, MembershipRevision: scope.MembershipRevision,
		Provider: route.Provider, Model: route.Model, BenchmarkResult: result,
	}
	if scope.ProjectID != "" {
		data.Scope = "project"
	}
	writeTeammateResponse(w, 200, "teammate_benchmark", data)
}

func writeBenchmarkError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, types.ErrTeammateRecallStale):
		WriteError(w, 409, errCodeConflict, "benchmark review expired, changed or already used; preview again")
	case errors.Is(err, projectapp.ErrBenchmarkBusy):
		WriteError(w, 429, errCodeRateLimitExceeded, "benchmark capacity reached; preview again later")
	default:
		writeTeammateError(w, err)
	}
}
