package orchestrator

import (
	"context"
	"errors"
	"unicode/utf8"

	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

// SetTeammateRecallResolver installs the application-owned notebook authority
// before workers start. Only an explicitly reviewed Task ever invokes it.
func (r *Runner) SetTeammateRecallResolver(resolve func(context.Context, types.Task) (string, error)) {
	r.resolveTeammateRecall = resolve
}

func (r *Runner) checkTeammateRecall(ctx context.Context, task types.Task) (string, error) {
	g := task.TeammateRecall
	if r.resolveTeammateRecall == nil || task.OutcomeTeammateID() == "" || g == nil ||
		g.Digest == "" || g.Bytes <= 0 || g.Bytes > 4096 || !g.Instance.Valid() ||
		g.Provider == "" || g.Provider != task.RequestedProvider || g.Model == "" || g.Model != task.RequestedModel {
		return "", types.ErrTeammateRecallStale
	}
	body, err := r.resolveTeammateRecall(ctx, task)
	if err != nil && !errors.Is(err, types.ErrTeammateRecallStale) {
		// A temporary read error must not be interpreted by recovery as a
		// permanent revocation, nor expose a storage error in a run or trace.
		return "", errors.New("private lesson validation unavailable")
	}
	if err != nil || len(body) != g.Bytes || !utf8.ValidString(body) {
		return "", types.ErrTeammateRecallStale
	}
	return body, nil
}

func (r *Runner) recordTeammateDelivery(ctx context.Context, task types.Task, runID string, action taskstate.TeammateDeliveryAction) error {
	if r.store == nil || task.TeammateRecall == nil {
		return types.ErrTeammateRecallStale
	}
	if action != taskstate.TeammateAttempted {
		ctx = context.WithoutCancel(ctx)
	}
	ctx, cancel := context.WithTimeout(ctx, agentInputRoutePersistenceTimeout)
	defer cancel()
	return r.store.RecordTeammateDelivery(ctx, taskstate.TeammateDeliveryUpdate{
		TaskID: task.ID, RunID: runID, Digest: task.TeammateRecall.Digest, Action: action,
	})
}

func (e *AgentLoopExecutor) dispatchModelCall(ctx context.Context, spec ExecutionSpec, artifactID string, messages []types.Message, modelCall int, req types.ChatRequest) (*types.ChatResponse, error) {
	ctx = providerdispatch.WithAttemptRecorder(ctx, spec.RecordProviderAttempt)
	grant := spec.Task.TeammateRecall
	if grant == nil {
		emitAgentModelCallStarted(spec, modelCall, req)
		return e.performModelCall(ctx, spec, artifactID, messages, modelCall, req)
	}
	if spec.recordTeammateDelivery == nil || spec.teammateRecall == nil {
		return nil, types.ErrTeammateRecallStale
	}
	attempted := false
	withheld := taskstate.TeammateWithheld
	defer func() {
		if !attempted {
			_ = spec.recordTeammateDelivery(ctx, withheld)
		}
	}()
	if err := providerdispatch.ReserveTeammateRecall(&req, *grant); err != nil {
		return nil, err
	}
	ctx = providerdispatch.WithTeammateRecall(ctx, *grant, func() { attempted = false }, func(ctx context.Context) (string, error) {
		attempted = false
		withheld = taskstate.TeammateWithheld
		if _, err := spec.teammateRecall(ctx); err != nil {
			return "", err
		}
		if err := spec.recordTeammateDelivery(ctx, taskstate.TeammateAttempted); err != nil {
			return "", err
		}
		// The receipt write may have waited on a database lock. Never send
		// wording resolved before that wait: approval can lapse or be revoked.
		withheld = taskstate.TeammateWithdrawn
		body, err := spec.teammateRecall(ctx)
		if err != nil {
			return "", err
		}
		if err := ctx.Err(); err != nil {
			return "", err
		}
		attempted = true
		return body, nil
	})
	emitAgentModelCallStarted(spec, modelCall, req)
	resp, err := e.performModelCall(ctx, spec, artifactID, messages, modelCall, req)
	if !attempted {
		return nil, errors.New("private lessons withheld before provider dispatch")
	}
	if err != nil || resp == nil || len(resp.Choices) == 0 || resp.Route.Provider != grant.Provider ||
		resp.Route.Model != grant.Model || resp.Route.ProviderInstance != grant.Instance {
		return resp, errors.New("private lesson delivery could not be confirmed")
	}
	if err := spec.recordTeammateDelivery(ctx, taskstate.TeammateSent); err != nil {
		return resp, errors.New("private lesson delivery could not be recorded")
	}
	return resp, nil
}
