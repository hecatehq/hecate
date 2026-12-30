package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/governor"
	"github.com/hecatehq/hecate/internal/profiler"
	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/internal/telemetry"
	"github.com/hecatehq/hecate/pkg/types"
)

const recallSecret = "private-lesson-水"

type recallProvider struct {
	sequenceProvider
	requests []types.ChatRequest
}

func (p *recallProvider) Chat(_ context.Context, req types.ChatRequest) (*types.ChatResponse, error) {
	p.requests = append(p.requests, req)
	if len(p.requests) == 1 {
		return nil, &providers.UpstreamError{StatusCode: 503, Type: recallSecret, Message: recallSecret}
	}
	return &types.ChatResponse{ID: recallSecret, Model: recallSecret, Choices: []types.ChatChoice{
		{Message: types.Message{Content: "ok"}, FinishReason: recallSecret},
		{FinishReason: "tool_calls"},
	}}, nil
}

func (p *recallProvider) ChatStream(_ context.Context, req types.ChatRequest, w io.Writer) error {
	p.requests = append(p.requests, req)
	if len(p.requests) == 1 {
		return errors.New(recallSecret)
	}
	_, err := io.WriteString(w, `data: {"id":"`+recallSecret+`","model":"`+recallSecret+`","choices":[{"delta":{"content":"ok"},"finish_reason":"`+recallSecret+`"}]}`+"\n\n")
	return err
}

func TestGateway_TeammateRecallOnlyAtBoundDispatch(t *testing.T) {
	for _, mode := range []string{"sync", "stream", "model rewrite", "revoked on retry", "policy denied"} {
		t.Run(mode, func(t *testing.T) {
			p := &recallProvider{sequenceProvider: sequenceProvider{name: "bound", kind: providers.KindLocal}}
			registry := providers.NewRegistry(p)
			instance, _ := registry.GetInstance("bound")
			grant := types.TeammateRecall{Provider: "bound", Model: "model-a", Instance: instance.Identity, Bytes: len(recallSecret)}
			route := types.RouteDecision{Provider: "bound", Model: "model-a", ProviderInstance: grant.Instance}
			if mode == "model rewrite" {
				route.Model = "model-b"
			}
			maxTokens := 100
			if mode == "policy denied" {
				maxTokens = 2 // The public input fits, but not the private reservation.
			}
			var logs bytes.Buffer
			store := governor.NewMemoryUsageStore()
			service := NewService(Dependencies{
				Logger: slog.New(slog.NewJSONHandler(&logs, nil)), Router: staticFallbackRouter{route: route},
				Governor:  governor.NewStaticGovernor(config.GovernorConfig{MaxPromptTokens: maxTokens}, store, store),
				Providers: registry, Tracer: profiler.NewInMemoryTracer(nil), Metrics: telemetry.NewMetrics(),
				Resilience:       ResilienceOptions{MaxAttempts: 2, RetryBackoff: time.Millisecond, FailoverEnabled: true},
				TraceBodyCapture: true, TraceBodyMode: traceBodyModeRedactedText,
			})
			req := types.ChatRequest{
				RequestID: "req-private", Model: grant.Model, Scope: types.RequestScope{ProviderHint: grant.Provider},
				Messages: []types.Message{{Role: "system", Content: "sys"}, {Role: "user", ContentBlocks: []types.ContentBlock{{Type: "text", Text: "q"}}}},
			}
			if err := providerdispatch.ReserveTeammateRecall(&req, grant); err != nil {
				t.Fatal(err)
			}
			var checks int
			ctx := providerdispatch.WithTeammateRecall(t.Context(), grant, nil, func(context.Context) (string, error) {
				checks++
				if mode == "revoked on retry" && checks > 1 {
					return "", errors.New(recallSecret)
				}
				return recallSecret, nil
			})
			wantChecks, wantCalls := 2, 2
			if mode == "stream" {
				if resp, err := service.HandleChatStreamCapture(ctx, req, nil); err == nil || strings.Contains(err.Error(), recallSecret) || resp == nil {
					t.Fatalf("stream should report safe attempted failure: %v, %v", resp, err)
				}
				if resp, err := service.HandleChatStreamCapture(ctx, req, nil); err != nil || resp.Choices[0].Message.Content != "ok" ||
					resp.ID != "" || resp.Model != grant.Model || resp.Choices[0].FinishReason != "" {
					t.Fatalf("second stream: %v, %v", resp, err)
				}
			} else {
				trace := profiler.NewTrace(req.RequestID, nil)
				defer trace.Finalize()
				result, err := service.HandleChatWithTrace(ctx, req, trace)
				if (err != nil) != (mode != "sync") || (err != nil && strings.Contains(err.Error(), recallSecret)) {
					t.Fatalf("result=%+v err=%v", result, err)
				}
				switch mode {
				case "sync":
					resp := result.Response
					if resp.ID != "" || resp.Model != grant.Model || resp.Choices[0].FinishReason != "" || resp.Choices[1].FinishReason != "tool_calls" {
						t.Fatalf("unsafe or lost response metadata: %+v", resp)
					}
				case "revoked on retry":
					wantCalls = 1
				case "policy denied", "model rewrite":
					wantChecks, wantCalls = 0, 0
				}
				events, _ := json.Marshal(trace.Events())
				if strings.Contains(string(events), recallSecret) || strings.Contains(string(events), "body.captured") {
					t.Fatal("body leaked into traced private dispatch")
				}
			}
			if checks != wantChecks || len(p.requests) != wantCalls || strings.Contains(logs.String(), recallSecret) {
				t.Fatalf("checks=%d calls=%d logs=%s", checks, len(p.requests), &logs)
			}
			if req.Messages[1].Content != strings.Repeat("x", len(recallSecret)) {
				t.Fatal("mutated plan")
			}
			for _, wire := range p.requests {
				if len(wire.Messages) != 3 || wire.Messages[0].Content != "sys" || wire.Messages[1].Role != "user" ||
					wire.Messages[1].Content != recallSecret || wire.Messages[2].ContentBlocks[0].Text != "q" {
					t.Fatal("incorrect private dispatch message placement")
				}
			}
			// A later public request to the same provider should retain the
			// upstream's opaque response ID and provider-specific finish reason.
			public := types.ChatRequest{RequestID: "req-public", Model: grant.Model, Messages: []types.Message{{Role: "user", Content: "q"}}}
			switch mode {
			case "sync":
				result, err := service.HandleChat(t.Context(), public)
				if err != nil || result.Response.ID != recallSecret || result.Response.Choices[0].FinishReason != recallSecret {
					t.Fatal("ordinary response metadata changed")
				}
			case "stream":
				resp, err := service.HandleChatStreamCapture(t.Context(), public, nil)
				if err != nil || resp.ID != recallSecret || resp.Choices[0].FinishReason != recallSecret {
					t.Fatal("ordinary stream metadata changed")
				}
			}
		})
	}
}

func TestGateway_TeammateRecallRechecksProofAfterReceipt(t *testing.T) {
	for _, stream := range []bool{false, true} {
		p := &recallProvider{sequenceProvider: sequenceProvider{name: "bound", kind: providers.KindLocal}}
		registry := providers.NewRegistry(p)
		instance, _ := registry.GetInstance("bound")
		grant := types.TeammateRecall{Provider: "bound", Model: "model-a", Instance: instance.Identity, Bytes: len(recallSecret)}
		store := governor.NewMemoryUsageStore()
		service := NewService(Dependencies{
			Logger:    slog.New(slog.NewJSONHandler(io.Discard, nil)),
			Router:    staticFallbackRouter{route: types.RouteDecision{Provider: "bound", Model: "model-a", ProviderInstance: grant.Instance}},
			Governor:  governor.NewStaticGovernor(config.GovernorConfig{MaxPromptTokens: 100}, store, store),
			Providers: registry, Tracer: profiler.NewInMemoryTracer(nil), Metrics: telemetry.NewMetrics(),
		})
		now := time.Now().UTC()
		service.now = func() time.Time { return now }
		service.executor.(*ResilientExecutor).now = service.now
		req := types.ChatRequest{
			RequestID: "private-expiry", Model: grant.Model, Scope: types.RequestScope{ProviderHint: grant.Provider},
			Messages: []types.Message{{Role: "user", Content: "question"}},
			Requirements: types.ChatRequestRequirements{
				ToolCalling: true, ToolCallingVerified: true, ToolCallingVerifiedModel: grant.Model, ToolCallingVerifiedUntil: now.Add(time.Second),
			},
		}
		if err := providerdispatch.ReserveTeammateRecall(&req, grant); err != nil {
			t.Fatal(err)
		}
		withdrawn := false
		ctx := providerdispatch.WithTeammateRecall(t.Context(), grant, func() { withdrawn = true }, func(context.Context) (string, error) {
			now = now.Add(time.Minute)
			return recallSecret, nil
		})
		var err error
		if stream {
			_, err = service.HandleChatStreamCapture(ctx, req, nil)
		} else {
			_, err = service.HandleChat(ctx, req)
		}
		if !withdrawn || err == nil || !strings.Contains(err.Error(), "expired before dispatch") || len(p.requests) != 0 {
			t.Fatalf("stream=%v err=%v requests=%d", stream, err, len(p.requests))
		}
	}
}

func TestGateway_PrivateConnectedAppInputRejectsReplacement(t *testing.T) {
	for _, stream := range []bool{false, true} {
		a := &recallProvider{sequenceProvider: sequenceProvider{name: "local", kind: providers.KindLocal}}
		registry := providers.NewMutableRegistry(a)
		previous, _ := registry.GetInstance("local")
		b := &recallProvider{sequenceProvider: sequenceProvider{name: "local", kind: providers.KindLocal}}
		registry.Replace(b)
		now, _ := registry.GetInstance("local")
		route := types.RouteDecision{Provider: "local", Model: "model-a", ProviderInstance: now.Identity}
		store := governor.NewMemoryUsageStore()
		service := NewService(Dependencies{
			Logger: slog.New(slog.NewJSONHandler(io.Discard, nil)), Router: staticFallbackRouter{route: route},
			Governor:  governor.NewStaticGovernor(config.GovernorConfig{MaxPromptTokens: 100}, store, store),
			Providers: registry, Tracer: profiler.NewInMemoryTracer(nil), Metrics: telemetry.NewMetrics(),
			Resilience: ResilienceOptions{MaxAttempts: 1},
		})
		req := types.ChatRequest{
			RequestID: "req-app-replaced", Model: route.Model, Scope: types.RequestScope{ProviderHint: route.Provider},
			Messages:     []types.Message{{Role: "tool", Content: recallSecret, ToolCallID: "read"}},
			Requirements: types.ChatRequestRequirements{ExactProvider: true, NoProviderFailover: true, ProviderInstance: previous.Identity},
		}
		ctx := providerdispatch.WithPrivateAppInput(t.Context())
		var err error
		if stream {
			_, err = service.HandleChatStreamCapture(ctx, req, nil)
		} else {
			_, err = service.HandleChat(ctx, req)
		}
		if err == nil || !strings.Contains(err.Error(), "changed") || len(a.requests) != 0 || len(b.requests) != 0 {
			t.Fatalf("stream=%t replacement provider reached or wrong reason: %v", stream, err)
		}
	}
}

func TestGateway_PrivateConnectedAppInput(t *testing.T) {
	for _, stream := range []bool{false, true} {
		p := &recallProvider{sequenceProvider: sequenceProvider{name: "bound", kind: providers.KindLocal}}
		registry := providers.NewRegistry(p)
		instance, _ := registry.GetInstance("bound")
		route := types.RouteDecision{Provider: "bound", Model: "model-a", ProviderInstance: instance.Identity}
		var logs bytes.Buffer
		store := governor.NewMemoryUsageStore()
		service := NewService(Dependencies{
			Logger: slog.New(slog.NewJSONHandler(&logs, nil)), Router: staticFallbackRouter{route: route},
			Governor:  governor.NewStaticGovernor(config.GovernorConfig{MaxPromptTokens: 100}, store, store),
			Providers: registry, Tracer: profiler.NewInMemoryTracer(nil), Metrics: telemetry.NewMetrics(),
			Resilience: ResilienceOptions{MaxAttempts: 1}, TraceBodyCapture: true, TraceBodyMode: traceBodyModeRedactedText,
		})
		req := types.ChatRequest{RequestID: "req-private-app", Model: route.Model, Scope: types.RequestScope{ProviderHint: route.Provider}, Messages: []types.Message{{Role: "user", Content: recallSecret}}}
		ctx := providerdispatch.WithPrivateAppInput(t.Context())
		for i := range 2 {
			var resp *types.ChatResponse
			var err error
			if stream {
				resp, err = service.HandleChatStreamCapture(ctx, req, nil)
			} else {
				trace := profiler.NewTrace(req.RequestID, nil)
				result, e := service.HandleChatWithTrace(ctx, req, trace)
				err = e
				if result != nil {
					resp = result.Response
				}
				events, _ := json.Marshal(trace.Events())
				trace.Finalize()
				if strings.Contains(string(events), recallSecret) || strings.Contains(string(events), "body.captured") {
					t.Fatal("app data captured by trace")
				}
			}
			if i == 0 && (err == nil || strings.Contains(err.Error(), recallSecret)) {
				t.Fatalf("unexpected provider failure: %v", err)
			}
			if i == 1 && (err != nil || resp == nil || resp.ID != "" || resp.Model != route.Model || len(resp.Choices) == 0 || resp.Choices[0].FinishReason != "") {
				t.Fatalf("unsafe private response metadata, streaming=%t: %+v %v", stream, resp, err)
			}
		}
		if len(p.requests) != 2 || strings.Contains(logs.String(), recallSecret) {
			t.Fatal("unexpected attempts or leaked private data")
		}
	}
}
