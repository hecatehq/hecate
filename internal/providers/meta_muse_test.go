package providers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestMetaMuse_ChatCatalogAndTools(t *testing.T) {
	t.Parallel()
	preset, ok := config.BuiltInProviderByID("Meta Muse")
	if !ok || preset.ID != "meta_muse" || preset.Kind != "cloud" || preset.Protocol != "openai" || preset.APIKeyEnv != "PROVIDER_META_MUSE_API_KEY" {
		t.Fatalf("unexpected Meta Muse preset: %+v", preset)
	}
	cfg := preset.RuntimeConfig()
	cfg.Name, cfg.APIKey = "meta_muse-team", "fixture-key"
	p := NewOpenAICompatibleProvider(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	p.httpClient.Transport = testRoundTripperFunc(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "Bearer fixture-key" {
			return nil, fmt.Errorf("missing preset credential")
		}
		switch r.Method + " " + r.URL.String() {
		case "GET https://api.meta.ai/v1/models":
			return jsonHTTPResponse(map[string]any{"data": []map[string]string{
				{"id": "muse-image-2.0"}, {"id": "muse-spark-1.3"}, {"id": "muse-spark-1.3"},
				{"id": "muse-wonder-1.0"}, {"id": "muse-ember-1.1"}, {"id": "muse-spark-open"}, {"id": "muse-video-1.0"},
			}})
		case "POST https://api.meta.ai/v1/chat/completions":
			var wire openAIChatCompletionRequest
			if err := json.NewDecoder(r.Body).Decode(&wire); err != nil {
				return nil, err
			}
			if wire.Model != "muse-spark-1.3" || len(wire.Tools) != 1 || wire.Tools[0].Function.Name != "lookup" {
				return nil, fmt.Errorf("wrong model or missing tool")
			}
			if wire.Stream {
				return &http.Response{
					StatusCode: 200,
					Header:     http.Header{"Content-Type": {"text/event-stream"}},
					Body:       io.NopCloser(strings.NewReader("data: {\"choices\":[{\"delta\":{\"content\":\"hello\"}}]}\n\ndata: [DONE]\n\n")),
				}, nil
			}
			return jsonHTTPResponse(json.RawMessage(`{"model":"muse-spark-1.3","choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","tool_calls":[{"id":"call1","type":"function","function":{"name":"lookup","arguments":"{}"}}]}}]}`))
		}
		return nil, fmt.Errorf("unexpected request %s %s", r.Method, r.URL)
	})
	caps, err := p.Capabilities(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if caps.Name != cfg.Name || caps.DefaultModel != "muse-spark-1.3" || !slices.Equal(caps.Models, []string{"muse-spark-1.3", "muse-wonder-1.0", "muse-ember-1.1"}) {
		t.Fatalf("unexpected discovered catalog: %+v", caps)
	}
	req := types.ChatRequest{
		Model:    caps.DefaultModel,
		Messages: []types.Message{{Role: "user", Content: "Look up an item"}},
		Tools: []types.Tool{{
			Type:     "function",
			Function: types.ToolFunction{Name: "lookup", Parameters: json.RawMessage(`{"type":"object","properties":{}}`)},
		}},
	}
	result, err := p.Chat(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Choices) != 1 || len(result.Choices[0].Message.ToolCalls) != 1 || result.Choices[0].Message.ToolCalls[0].Function.Name != "lookup" {
		t.Fatalf("missing tool call: %+v", result.Choices)
	}
	var out bytes.Buffer
	if err := p.ChatStream(t.Context(), req, &out); err != nil || !strings.Contains(out.String(), "hello") {
		t.Fatalf("stream = %q, err = %v", out.String(), err)
	}
}

func TestMetaMuse_PreservesCustomDiscovery(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ family, base string }{
		{"meta_muse", "https://example.test/v1"},
		{"", "https://api.meta.ai/v1"},
	} {
		p := NewOpenAICompatibleProvider(config.OpenAICompatibleProviderConfig{Name: "meta_muse", ProviderFamily: tc.family, Kind: "cloud", Protocol: "openai", BaseURL: tc.base, APIKey: "fixture"}, slog.Default())
		p.httpClient.Transport = testRoundTripperFunc(func(r *http.Request) (*http.Response, error) {
			return jsonHTTPResponse(json.RawMessage(`{"data":[{"id":"custom-model"}]}`))
		})
		caps, err := p.Capabilities(t.Context())
		if err != nil || !slices.Equal(caps.Models, []string{"custom-model"}) {
			t.Fatalf("custom catalog = %+v, err = %v", caps, err)
		}
	}
}
