package api

import (
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"testing"

	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/gateway"
	"github.com/hecatehq/hecate/internal/governor"
	"github.com/hecatehq/hecate/internal/profiler"
)

// Finish a newer request while the original is still active. With one
// history slot the original snapshot is evicted as soon as it finishes.
type overlappingTracer struct {
	*profiler.InMemoryTracer
	original *profiler.Trace
}

func (tr *overlappingTracer) Start(requestID string) *profiler.Trace {
	tr.original = tr.InMemoryTracer.Start(requestID)
	tr.InMemoryTracer.Start("newer").Finalize()
	return tr.original
}

func TestGatewayErrorTraceIDSurvivesEviction(t *testing.T) {
	t.Parallel()
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	for _, path := range []string{"chat/completions", "messages"} {
		for _, stream := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/stream=%t", path, stream), func(t *testing.T) {
				tr := &overlappingTracer{InMemoryTracer: profiler.NewInMemoryTracerWithLimit(nil, 1)}
				service := gateway.NewService(gateway.Dependencies{
					Logger:   logger,
					Tracer:   tr,
					Governor: governor.NewStaticGovernor(config.GovernorConfig{DenyAll: true}, nil, nil),
				})
				h := NewHandler(config.Config{}, logger, service, nil, nil, nil)
				defer func() {
					if err := h.Shutdown(t.Context()); err != nil {
						t.Errorf("shutdown: %v", err)
					}
				}()
				handler := NewServer(logger, h)
				body := fmt.Sprintf(`{"model":"test","max_tokens":32,"messages":[{"role":"user","content":"hi"}],"stream":%t}`, stream)
				rec := performRequest(t, handler, http.MethodPost, "/v1/"+path, body)
				if rec.Code != http.StatusForbidden || tr.original == nil {
					t.Fatalf("expected a traced policy denial, got %d: %s", rec.Code, rec.Body.String())
				}
				if _, ok := tr.Get(tr.original.RequestID); ok {
					t.Fatal("original trace still available")
				}
				var payload struct {
					Error struct {
						TraceID string `json:"trace_id"`
					}
				}
				if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
					t.Fatal(err)
				}
				want := tr.original.TraceID
				if got := rec.Header().Get("X-Trace-Id"); want == "" || got != want || payload.Error.TraceID != want {
					t.Fatalf("trace ID header=%q body=%q, want %q", got, payload.Error.TraceID, want)
				}
			})
		}
	}
}
