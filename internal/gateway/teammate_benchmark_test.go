package gateway

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/governor"
	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/pkg/types"
)

type benchmarkProvider struct {
	toolProbeProvider
}

func (p *benchmarkProvider) Chat(ctx context.Context, req types.ChatRequest) (*types.ChatResponse, error) {
	if !providerdispatch.IsTeammateBenchmark(ctx) {
		return nil, errors.New("benchmark missing transport fence")
	}
	return p.toolProbeProvider.Chat(ctx, req)
}

func benchmarkFixture() (*Service, *providers.MutableRegistry, *benchmarkProvider, types.ChatRequest) {
	p := &benchmarkProvider{}
	p.response = &types.ChatResponse{Choices: []types.ChatChoice{{
		Message: types.Message{Role: "assistant", Content: " answer\n"}, FinishReason: "stop",
	}}}
	registry := providers.NewMutableRegistry(p)
	instance, _ := registry.GetInstance(p.Name())
	return newToolProbeService(registry, instance.Identity, nil), registry, p, types.ChatRequest{
		RequestID: "benchmark", Scope: types.RequestScope{ProviderHint: p.Name()}, Model: p.DefaultModel(),
		Requirements: types.ChatRequestRequirements{ExactProvider: true, NoProviderFailover: true, ProviderInstance: instance.Identity},
		Messages:     []types.Message{{Role: "system", Content: "Instructions"}, {Role: "user", Content: "Question"}},
		MaxTokens:    64,
	}
}

func TestGateway_TeammateBenchmarkBoundDispatch(t *testing.T) {
	s, _, p, req := benchmarkFixture()
	grant := types.TeammateRecall{
		Provider: p.Name(), Instance: req.Requirements.ProviderInstance, Model: req.Model, Bytes: len(recallSecret),
	}
	if !s.LocalBenchmarkRoute(grant.Provider, grant.Instance) || s.LocalBenchmarkRoute("other", grant.Instance) {
		t.Fatal("preview route mismatch")
	}
	authorized := 0
	authorize := func(ctx context.Context) error {
		if deadline, ok := ctx.Deadline(); !ok || time.Until(deadline) > 20*time.Second {
			t.Fatal("unbounded benchmark")
		}
		authorized++
		return nil
	}
	answer, err := s.CheckTeammateBenchmark(t.Context(), req, authorize)
	if err != nil || answer != "answer" || p.calls != 1 || authorized != 1 || len(p.request.Messages) != 2 {
		t.Fatal("invalid baseline dispatch")
	}
	if err := providerdispatch.ReserveTeammateRecall(&req, grant); err != nil {
		t.Fatal(err)
	}
	ctx := providerdispatch.WithTeammateRecall(t.Context(), grant, nil, func(context.Context) (string, error) {
		if authorized != 2 || p.calls != 1 {
			t.Fatal("wrong authorization order")
		}
		return recallSecret, nil
	})
	p.response.Choices[0].FinishReason = "end_turn"
	p.response.Choices[0].Message.ContentBlocks = []types.ContentBlock{{Type: "text", Text: "answer"}}
	answer, err = s.CheckTeammateBenchmark(ctx, req, authorize)
	if err != nil || answer != "answer" || p.calls != 2 || authorized != 2 ||
		len(p.request.Messages) != 3 || p.request.Messages[1].Content != recallSecret ||
		p.request.Messages[2].Content != "Question" || p.request.Requirements != req.Requirements ||
		req.Messages[1].Content != strings.Repeat("x", grant.Bytes) {
		t.Fatal("private dispatch was not bound to the reviewed route and placeholder")
	}
}

func TestGateway_TeammateBenchmarkRefusesUnsafeDispatch(t *testing.T) {
	for _, mode := range []string{
		"cloud", "not exact", "failover", "tools", "multipart", "unbounded", "policy", "rewrite", "route", "priced",
		"stale", "cancelled", "replaced during authorization", "replaced during recall",
	} {
		t.Run(mode, func(t *testing.T) {
			s, registry, p, req := benchmarkFixture()
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			wantChecks := 0
			switch mode {
			case "cloud":
				cloud := &sequenceProvider{name: p.Name(), kind: providers.KindCloud}
				registry.Replace(cloud)
				current, _ := registry.GetInstance(p.Name())
				req.Requirements.ProviderInstance = current.Identity
				s = newToolProbeService(registry, current.Identity, nil)
				if s.LocalBenchmarkRoute(cloud.Name(), current.Identity) {
					t.Fatal("cloud preview accepted")
				}
			case "not exact":
				req.Requirements.ExactProvider = false
			case "failover":
				req.Requirements.NoProviderFailover = false
			case "tools":
				req.Tools = []types.Tool{{Type: "function"}}
			case "multipart":
				req.Messages[1].ContentBlocks = []types.ContentBlock{{Type: "text", Text: recallSecret}}
			case "unbounded":
				req.MaxTokens = 0
			case "policy":
				s = newToolProbeService(registry, req.Requirements.ProviderInstance,
					governor.NewStaticGovernor(config.GovernorConfig{MaxPromptTokens: 64000, DeniedProviders: []string{p.Name()}}, nil, nil))
			case "rewrite":
				s.governor = toolProbeRewriteGovernor{s.governor}
			case "route":
				req.Model = "another-model"
			case "priced":
				s.preflight = routePreflightFunc(func(context.Context, types.ChatRequest, types.RouteDecision) (*RoutePreflightResult, error) {
					return &RoutePreflightResult{ProviderKind: "local", EstimatedCost: types.CostBreakdown{TotalMicrosUSD: 1}}, nil
				})
			case "stale", "cancelled", "replaced during authorization":
				wantChecks = 1
			case "replaced during recall":
				wantChecks = 1
				grant := types.TeammateRecall{Provider: p.Name(), Model: req.Model, Instance: req.Requirements.ProviderInstance, Bytes: len(recallSecret)}
				if err := providerdispatch.ReserveTeammateRecall(&req, grant); err != nil {
					t.Fatal(err)
				}
				ctx = providerdispatch.WithTeammateRecall(ctx, grant, nil, func(context.Context) (string, error) {
					registry.Replace(p)
					return recallSecret, nil
				})
			}
			checks := 0
			answer, err := s.CheckTeammateBenchmark(ctx, req, func(context.Context) error {
				checks++
				switch mode {
				case "stale":
					return fmt.Errorf("%s: %w", recallSecret, types.ErrTeammateRecallStale)
				case "cancelled":
					cancel()
				case "replaced during authorization":
					registry.Replace(p)
				}
				return nil
			})
			if err == nil || answer != "" || p.calls != 0 || checks != wantChecks || strings.Contains(err.Error(), recallSecret) ||
				(mode == "stale" && !errors.Is(err, types.ErrTeammateRecallStale)) {
				t.Fatalf("unsafe dispatch: err=%v checks=%d calls=%d", err, checks, p.calls)
			}
		})
	}
}

func TestGateway_TeammateBenchmarkRechecksAfterProviderDiscovery(t *testing.T) {
	for _, protocol := range []string{"openai", "anthropic"} {
		for _, change := range []string{"baseline revoked", "recall revoked", "provider replaced"} {
			t.Run(protocol+"/"+change, func(t *testing.T) {
				var discoveries, posts atomic.Int32
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.Method != http.MethodGet || r.URL.Path != "/v1/models" {
						posts.Add(1)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					// The cold adapter discovers capabilities after the gateway
					// admits the request. Revoke consent before it can return.
					discoveries.Add(1)
					fmt.Fprint(w, `{"data":[{"id":"custom-model"}]}`)
				}))
				defer server.Close()
				cfg := config.OpenAICompatibleProviderConfig{
					Name: "custom", DefaultModel: "custom-model", Kind: "local", Enabled: true, BaseURL: server.URL,
				}
				var p providers.Provider = providers.NewOpenAICompatibleProvider(cfg, slog.Default())
				if protocol == "anthropic" {
					p = providers.NewAnthropicProvider(cfg, slog.Default())
				}
				_, registry, _, req := benchmarkFixture()
				registry.Replace(p)
				instance, _ := registry.GetInstance(p.Name())
				req.Requirements.ProviderInstance = instance.Identity
				s := newToolProbeService(registry, instance.Identity, nil)
				ctx := t.Context()
				if change == "recall revoked" {
					grant := types.TeammateRecall{Provider: p.Name(), Model: req.Model, Instance: instance.Identity, Bytes: len(recallSecret)}
					if err := providerdispatch.ReserveTeammateRecall(&req, grant); err != nil {
						t.Fatal(err)
					}
					ctx = providerdispatch.WithTeammateRecall(ctx, grant, nil, func(context.Context) (string, error) {
						return recallSecret, nil
					})
				}
				checks := 0
				answer, err := s.CheckTeammateBenchmark(ctx, req, func(context.Context) error {
					checks++
					if discoveries.Load() == 0 {
						return nil
					}
					if change == "provider replaced" {
						registry.Replace(&toolProbeProvider{})
						return nil
					}
					return fmt.Errorf("%s: %w", recallSecret, types.ErrTeammateRecallStale)
				})
				if err != types.ErrTeammateRecallStale || answer != "" || checks != 2 || discoveries.Load() != 1 || posts.Load() != 0 {
					t.Fatalf("expected a safe refusal after discovery: checks=%d discoveries=%d posts=%d", checks, discoveries.Load(), posts.Load())
				}
			})
		}
	}
}

func TestGateway_TeammateBenchmarkInvalidAnswerIsInconclusive(t *testing.T) {
	for _, mode := range []string{"transport", "nil", "multiple", "model", "truncated", "refusal", "role", "tools", "blocks", "conflict", "empty", "oversize"} {
		t.Run(mode, func(t *testing.T) {
			s, _, p, req := benchmarkFixture()
			choice := &p.response.Choices[0]
			choice.Message.Content = recallSecret
			switch mode {
			case "transport":
				p.err = &providers.UpstreamError{StatusCode: 503, Message: recallSecret}
			case "nil":
				p.response = nil
			case "multiple":
				p.response.Choices = append(p.response.Choices, *choice)
			case "model":
				p.response.Model = "different"
			case "truncated":
				choice.FinishReason = "length"
			case "refusal":
				choice.FinishReason = "refusal"
			case "role":
				choice.Message.Role = "user"
			case "tools":
				choice.Message.ToolCalls = []types.ToolCall{{ID: "call"}}
			case "blocks":
				choice.Message.ContentBlocks = []types.ContentBlock{{Type: "text", Text: recallSecret}, {Type: "thinking"}}
			case "conflict":
				choice.Message.ContentBlocks = []types.ContentBlock{{Type: "text", Text: "different"}}
			case "empty":
				choice.Message.Content = "  "
			case "oversize":
				choice.Message.Content = strings.Repeat("x", 4097)
			}
			answer, err := s.CheckTeammateBenchmark(t.Context(), req, func(context.Context) error { return nil })
			if !errors.Is(err, errBenchmarkUnavailable) || answer != "" || p.calls != 1 {
				t.Fatalf("invalid reply leaked or retried: err=%v calls=%d", err, p.calls)
			}
		})
	}
}
