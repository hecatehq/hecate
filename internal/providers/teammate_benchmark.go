package providers

import (
	"context"
	"encoding/json"
	"errors"
	"io"

	jsonv2 "github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/internal/providerdispatch"
)

// Normal Chat accepts rich completions and can flatten/discard blocks.
// Benchmark answers must be unambiguous before that normalization. Decode
// the bounded body strictly, including duplicate keys and trailing data.
func decodeChatReply(ctx context.Context, body io.Reader, dst any) error {
	if !providerdispatch.IsTeammateBenchmark(ctx) {
		return json.NewDecoder(body).Decode(dst)
	}
	invalid := errors.New("inconclusive benchmark reply")
	raw, err := io.ReadAll(body)
	if err != nil || jsonv2.Unmarshal(raw, dst) != nil {
		return invalid
	}
	var evidence struct {
		Error   *json.RawMessage `json:"error"`
		Refusal *json.RawMessage `json:"refusal"`
		Choices []struct {
			Message struct {
				Refusal      *json.RawMessage `json:"refusal"`
				FunctionCall *json.RawMessage `json:"function_call"`
			} `json:"message"`
		} `json:"choices"`
	}
	if jsonv2.Unmarshal(raw, &evidence) != nil || evidence.Error != nil || evidence.Refusal != nil {
		return invalid
	}
	switch r := dst.(type) {
	case *openAIChatCompletionResponse:
		if len(r.Choices) != 1 || len(evidence.Choices) != 1 || evidence.Choices[0].Message.Refusal != nil ||
			evidence.Choices[0].Message.FunctionCall != nil || r.Choices[0].Message.Content.Blocks != nil ||
			len(r.Choices[0].Message.ToolCalls) != 0 {
			return invalid
		}
	case *anthropicMessagesResponse:
		if r.Role != "assistant" || len(r.Content) != 1 || r.Content[0].Type != "text" {
			return invalid
		}
	default:
		return invalid
	}
	return nil
}
