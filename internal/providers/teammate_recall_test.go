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

func TestTeammateRecallNeverFollowsRedirects(t *testing.T) {
	t.Parallel()
	for _, proto := range []string{"anthropic", "openai"} {
		t.Run(proto, func(t *testing.T) {
			calls := 0
			transport := func(req *http.Request) (*http.Response, error) {
				calls++
				if req.GetBody != nil {
					t.Fatal("private body can be replayed by the transport")
				}
				if req.URL.Host == "unreviewed.invalid" {
					t.Fatal("private body followed redirect")
				}
				body, err := io.ReadAll(req.Body)
				if err != nil || !strings.Contains(string(body), "test lesson") {
					t.Fatal("expected lesson on initial request")
				}
				return &http.Response{StatusCode: 307, Header: http.Header{"Location": {"https://unreviewed.invalid/other"}}, Body: http.NoBody, Request: req}, nil
			}
			var p interface {
				Chat(context.Context, types.ChatRequest) (*types.ChatResponse, error)
				ChatStream(context.Context, types.ChatRequest, io.Writer) error
				DefaultModel() string
			}
			if proto == "anthropic" {
				p = newAnthropicTestProvider(t, transport)
			} else {
				p = newOpenAITestProvider(t, transport)
			}
			ctx := providerdispatch.WithTeammateRecall(t.Context(), types.TeammateRecall{}, nil, nil)
			req := types.ChatRequest{Model: p.DefaultModel(), Messages: []types.Message{{Role: "user", Content: "test lesson"}}}
			if _, err := p.Chat(ctx, req); err == nil {
				t.Fatal("unexpected success")
			}
			if err := p.ChatStream(ctx, req, io.Discard); err == nil {
				t.Fatal("unexpected stream success")
			}
			if calls != 2 {
				t.Fatalf("expected one initial request per method, got %d", calls)
			}
		})
	}
}
