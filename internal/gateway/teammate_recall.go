package gateway

import (
	"context"
	"slices"
	"time"

	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/pkg/types"
)

func prepareTeammateDispatch(ctx context.Context, route types.RouteDecision, req types.ChatRequest, clock func() time.Time) (types.ChatRequest, error) {
	if !providerdispatch.HasTeammateRecall(ctx) {
		return req, nil
	}
	wire, err := providerdispatch.PrepareTeammateRecall(ctx, route, req)
	if err != nil {
		return types.ChatRequest{}, err
	}
	// Authorization and recording can block after the first proof check.
	// Recheck expiry on the original body-free request just before I/O.
	if err := validateToolCallingVerificationFence(req, route, verificationNow(clock)); err != nil {
		providerdispatch.WithdrawTeammateAttempt(ctx)
		return types.ChatRequest{}, err
	}
	return wire, nil
}

// Finish reasons reach task steps. An upstream can echo arbitrary private
// input through metadata, so accept only known protocol values.
func privateFinishReason(reason string) string {
	switch reason {
	case "stop", "length", "tool_calls", "function_call", "content_filter",
		"end_turn", "max_tokens", "stop_sequence", "pause_turn", "refusal":
		return reason
	default:
		return ""
	}
}

func privateResponse(resp *types.ChatResponse, model string) *types.ChatResponse {
	safe := *resp
	safe.Model, safe.ID = model, ""
	safe.Choices = slices.Clone(resp.Choices)
	for i := range safe.Choices {
		safe.Choices[i].FinishReason = privateFinishReason(safe.Choices[i].FinishReason)
	}
	return &safe
}
