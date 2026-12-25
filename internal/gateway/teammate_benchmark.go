package gateway

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"

	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/internal/telemetry"
	"github.com/hecatehq/hecate/pkg/types"
)

var errBenchmarkUnavailable = errors.New("teammate benchmark could not be completed")

// LocalBenchmarkRoute checks the configured kind, not the physical location
// of a user-configured endpoint. Preview is not permission to dispatch.
func (s *Service) LocalBenchmarkRoute(provider string, instance types.ProviderInstanceIdentity) bool {
	if s == nil || s.providers == nil || !instance.Valid() || provider == "" || strings.TrimSpace(provider) != provider {
		return false
	}
	current, ok := s.providers.GetInstance(provider)
	return ok && current.Identity == instance && localBenchmarkProvider(current.Provider, provider)
}

func localBenchmarkProvider(p providers.Provider, name string) bool {
	if p == nil || p.Name() != name || p.Kind() != providers.KindLocal {
		return false
	}
	enabled, ok := p.(providers.Enabler)
	return !ok || enabled.Enabled()
}

// CheckTeammateBenchmark runs exactly one arm. The ordinary chat executor
// could retry and record bodies. Here only the caller's in-memory grader may
// inspect the answer; neither replies nor upstream errors belong in traces.
func (s *Service) CheckTeammateBenchmark(ctx context.Context, req types.ChatRequest, authorize func(context.Context) error) (answer string, err error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	ctx, span := otel.Tracer("hecate/gateway").Start(ctx, "teammates.benchmark.check")
	defer func() {
		if ctx.Err() != nil {
			answer, err = "", ctx.Err()
		}
		if err != nil {
			span.SetStatus(codes.Error, "benchmark unavailable")
		}
		span.End()
	}()

	provider, instance := req.Scope.ProviderHint, req.Requirements.ProviderInstance
	private := providerdispatch.HasTeammateRecall(ctx)
	if ctx.Err() != nil || authorize == nil || !s.LocalBenchmarkRoute(provider, instance) ||
		s.router == nil || s.governor == nil || s.preflight == nil || !validBenchmarkRequest(req, private) {
		return "", errBenchmarkUnavailable
	}
	span.SetAttributes(attribute.String(telemetry.AttrHecateProviderKind, string(providers.KindLocal)))
	// Do not forward provider-specific passthrough fields into a fixed test.
	req = types.ChatRequest{
		RequestID: req.RequestID, Model: req.Model, Scope: req.Scope, Requirements: req.Requirements,
		Messages: req.Messages, MaxTokens: req.MaxTokens,
	}
	if s.governor.Check(ctx, req) != nil || s.governor.RewriteResult(req).Applied {
		return "", errBenchmarkUnavailable
	}
	route, err := s.router.Route(ctx, req)
	if err != nil || route.Provider != provider || route.Model != req.Model ||
		route.ProviderInstance != instance || route.ProviderKind != string(providers.KindLocal) {
		return "", errBenchmarkUnavailable
	}
	check, err := s.preflight.Evaluate(ctx, req, route)
	if err != nil || check == nil || check.ProviderKind != string(providers.KindLocal) ||
		check.EstimatedCost != (types.CostBreakdown{Currency: check.EstimatedCost.Currency}) || ctx.Err() != nil {
		return "", errBenchmarkUnavailable
	}
	if err := authorize(ctx); err != nil {
		if errors.Is(err, types.ErrTeammateRecallStale) {
			return "", types.ErrTeammateRecallStale
		}
		return "", errBenchmarkUnavailable
	}
	wire := req
	if private {
		wire, err = prepareTeammateDispatch(ctx, route, req, s.now)
		if err != nil {
			return "", types.ErrTeammateRecallStale
		}
	}
	// Both authorization and recall may block while a provider is replaced.
	// Use the very instance we fence here, never a later name-based lookup.
	target, err := providerInstanceForDispatch(s.providers, req, route)
	if err != nil || !localBenchmarkProvider(target.Provider, provider) || ctx.Err() != nil {
		providerdispatch.WithdrawTeammateAttempt(ctx)
		return "", errBenchmarkUnavailable
	}
	// The built-in adapters can still block on discovery. Check the exact
	// generation again after the last potentially blocking authorization.
	transport := providerdispatch.WithTeammateBenchmark(ctx, func(ctx context.Context) error {
		if err := authorize(ctx); err != nil {
			return err
		}
		if !s.LocalBenchmarkRoute(provider, instance) {
			return types.ErrTeammateRecallStale
		}
		return nil
	})
	response, err := target.Provider.Chat(transport, wire)
	if errors.Is(err, types.ErrTeammateRecallStale) {
		return "", types.ErrTeammateRecallStale
	}
	if err != nil || ctx.Err() != nil || response == nil || len(response.Choices) != 1 ||
		(response.Model != "" && response.Model != req.Model) {
		return "", errBenchmarkUnavailable
	}
	choice := response.Choices[0]
	// Anthropic mirrors a single text answer as a block and as Content.
	// Never grade a flattened multipart answer, tool use or hidden thinking.
	reply := choice.Message
	if len(reply.ContentBlocks) == 1 {
		b := reply.ContentBlocks[0]
		if b.Type == "text" && b.Image == nil && len(b.Input) == 0 && b.Thinking == "" && b.Data == "" &&
			strings.TrimSpace(b.Text) == strings.TrimSpace(reply.Content) {
			reply.ContentBlocks = nil
		}
	}
	if choice.Index != 0 || (choice.FinishReason != "stop" && choice.FinishReason != "end_turn") ||
		!plainBenchmarkMessage(reply, "assistant") || len(reply.Content) > 4096 {
		return "", errBenchmarkUnavailable
	}
	return strings.TrimSpace(reply.Content), nil
}

func validBenchmarkRequest(req types.ChatRequest, private bool) bool {
	exact := types.ChatRequestRequirements{
		ExactProvider: true, NoProviderFailover: true, ProviderInstance: req.Requirements.ProviderInstance,
	}
	if req.Model == "" || strings.TrimSpace(req.Model) != req.Model ||
		req.Stream || len(req.Tools) != 0 || len(req.ToolChoice) != 0 || req.ParallelToolCalls != nil ||
		req.MaxTokens != 64 || req.Temperature != 0 || req.Requirements != exact {
		return false
	}
	count := 2
	if private {
		count++ // Reserved private placeholder, checked again at dispatch.
	}
	if len(req.Messages) != count || !plainBenchmarkMessage(req.Messages[0], "system") {
		return false
	}
	for _, m := range req.Messages[1:] {
		if !plainBenchmarkMessage(m, "user") {
			return false
		}
	}
	return true
}

func plainBenchmarkMessage(m types.Message, role string) bool {
	return m.Role == role && m.Name == "" && m.ToolCallID == "" && !m.ToolError &&
		len(m.ContentBlocks) == 0 && len(m.ToolCalls) == 0 && utf8.ValidString(m.Content) && strings.TrimSpace(m.Content) != ""
}
