package providers

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestProviders_BenchmarkChecksOriginalReply(t *testing.T) {
	t.Parallel()
	const open = `{"choices":[{"message":{"role":"assistant","content":"Bun","refusal":null},"finish_reason":"stop"}]}`
	const native = `{"role":"assistant","content":[{"type":"text","text":"Bun"}],"stop_reason":"end_turn"}`
	for _, tt := range []struct {
		name, body       string
		anthropic, valid bool
	}{
		{"openai", open, false, true},
		{"anthropic", native, true, true},
		{"refusal", strings.Replace(open, "null", `"no"`, 1), false, false},
		{"function", strings.Replace(open, `"refusal":null`, `"function_call":{"name":"x"}`, 1), false, false},
		{"array", strings.Replace(open, `"Bun"`, `[{"type":"text","text":"Bun"},{"type":"image_url"}]`, 1), false, false},
		{"duplicate", strings.Replace(open, `"content"`, `"content":"npm","content"`, 1), false, false},
		{"trailing", open + "{}", false, false},
		{"native unknown block", strings.Replace(native, `[{`, `[{"type":"unknown"},{`, 1), true, false},
		{"native wrong role", strings.Replace(native, "assistant", "user", 1), true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			transport := func(r *http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(tt.body)), Request: r}, nil
			}
			var p Provider
			if tt.anthropic {
				p = newAnthropicTestProvider(t, transport)
			} else {
				p = newOpenAITestProvider(t, transport)
			}
			ctx := providerdispatch.WithTeammateBenchmark(t.Context(), func(context.Context) error { return nil })
			got, err := p.Chat(ctx, types.ChatRequest{Model: p.DefaultModel(), Messages: []types.Message{{Role: "user", Content: "package manager?"}}})
			if (err == nil) != tt.valid || (err != nil && strings.Contains(err.Error(), "Bun")) {
				t.Fatalf("invalid grading boundary: %v", err)
			}
			if tt.valid && (len(got.Choices) != 1 || got.Choices[0].Message.Content != "Bun") {
				t.Fatal("valid answer changed")
			}
		})
	}
}
