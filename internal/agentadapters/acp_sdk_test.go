package agentadapters

import (
	"encoding/json"
	acp "github.com/coder/acp-go-sdk"
	"math"
	"testing"
)

func testACPJSON(value any) json.RawMessage {
	raw, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return raw
}

func testACPMeta(value map[string]any) acp.Meta {
	meta, err := acp.NewMeta(value)
	if err != nil {
		panic(err)
	}
	return meta
}

func TestSDKRawToolPayloadsPreserveDetails(t *testing.T) {
	if got := summarizeToolRawInput(json.RawMessage(`{"command":"echo hello"}`)); got != "echo hello" {
		t.Fatalf("command detail = %q", got)
	}
	if got := stringifyToolRawOutput(json.RawMessage(`"finished"`)); got != "finished" {
		t.Fatalf("output preview = %q", got)
	}
	if got := stringifyToolRawOutput(json.RawMessage(nil)); got != "" {
		t.Fatalf("absent output preview = %q", got)
	}
	if got := stringifyToolRawOutput(json.RawMessage(`{"id":9007199254740993}`)); got != `{"id":9007199254740993}` {
		t.Fatalf("large integer output = %q", got)
	}
}

func TestSDKReadTextFileLinesUses64BitBounds(t *testing.T) {
	line, limit := int64(2), int64(math.MaxInt64)
	if got := selectTextFileLines("one\ntwo\nthree", &line, &limit); got != "two\nthree" {
		t.Fatalf("large limit = %q", got)
	}
	line = math.MaxInt64
	if got := selectTextFileLines("one\ntwo\nthree", &line, &limit); got != "" {
		t.Fatalf("large start line = %q", got)
	}
}

func TestSDKToolPatchesPreserveOmittedAndClearExplicitFields(t *testing.T) {
	var activities []Activity
	turn := newACPTurn(4096, nil)
	turn.setActivityCallback(func(activity Activity) { activities = append(activities, activity) })
	turn.recordToolCall(&acp.SessionUpdateToolCall{
		ToolCallId: "call", Title: "Run", Kind: acp.ToolKindExecute,
		Status: acp.ToolCallStatusInProgress, RawOutput: testACPJSON("old output"),
	})
	turn.recordToolCallUpdate(&acp.SessionToolCallUpdate{
		ToolCallId: "call", Status: acp.PatchSet(acp.ToolCallStatusCompleted),
	})
	if got := activities[len(activities)-1]; got.ArtifactPreview != "old output" || got.Kind != "execute" {
		t.Fatalf("omitted fields lost prior values: %#v", got)
	}
	turn.recordToolCallUpdate(&acp.SessionToolCallUpdate{
		ToolCallId: "call", Kind: acp.PatchNull[acp.ToolKind](),
		RawOutput: acp.PatchNull[json.RawMessage](),
		Content:   acp.PatchSet([]acp.ToolCallContent{}),
	})
	if got := activities[len(activities)-1]; got.ArtifactPreview != "" || got.Kind != "" || !got.ReplaceToolFields {
		t.Fatalf("explicit clears lost: %#v", got)
	}
}
