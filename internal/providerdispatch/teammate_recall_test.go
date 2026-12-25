package providerdispatch

import (
	"context"
	"errors"
	"testing"

	"github.com/hecatehq/hecate/pkg/types"
)

func TestTeammateRecall_RequiresIntactDestinationAndReservation(t *testing.T) {
	instance := types.ProviderInstanceIdentity{Kind: types.ProviderInstanceIdentityRuntime, ID: "first"}
	grant := types.TeammateRecall{Provider: "one", Model: "model", Instance: instance, Bytes: 5}
	req := types.ChatRequest{
		Model: "model", Scope: types.RequestScope{ProviderHint: "one"},
		Messages: []types.Message{{Role: "user", Content: "ordinary input"}},
	}
	conflict := req
	conflict.Requirements.ProviderInstance = types.ProviderInstanceIdentity{Kind: instance.Kind, ID: "second"}
	if err := ReserveTeammateRecall(&conflict, grant); !errors.Is(err, types.ErrTeammateRecallStale) {
		t.Fatal("overrode a conflicting attachment fence")
	}
	if err := ReserveTeammateRecall(&req, grant); err != nil {
		t.Fatal(err)
	}
	ctx := WithTeammateRecall(t.Context(), grant, nil, func(context.Context) (string, error) {
		t.Fatal("resolved body despite changed destination or invalid reservation")
		return "", nil
	})
	bound := types.RouteDecision{Provider: grant.Provider, Model: grant.Model, ProviderInstance: grant.Instance}
	for _, change := range []func(*types.RouteDecision){
		func(r *types.RouteDecision) { r.ProviderInstance.ID = "second" },
		func(r *types.RouteDecision) { r.Provider = "two" },
		func(r *types.RouteDecision) { r.Model = "other" },
	} {
		route := bound
		change(&route)
		if _, err := PrepareTeammateRecall(ctx, route, req); !errors.Is(err, types.ErrTeammateRecallStale) {
			t.Fatalf("allowed changed route: %+v", route)
		}
	}
	if _, err := PrepareTeammateRecall(WithTeammateRecall(ctx, grant, nil, nil), bound, req); err == nil {
		t.Fatal("missing admission callback")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := PrepareTeammateRecall(cancelled, bound, req); !errors.Is(err, context.Canceled) {
		t.Fatalf("dispatch after cancellation: %v", err)
	}
	req.Messages[0].Content = "changed"
	if _, err := PrepareTeammateRecall(ctx, bound, req); !errors.Is(err, types.ErrTeammateRecallStale) {
		t.Fatal("overwrote a changed reservation")
	}
}
