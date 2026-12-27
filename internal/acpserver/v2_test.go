package acpserver

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hecatehq/acp-adapter-kit/acptest"
)

func testV2Agent(t *testing.T, rt Runtime) *Agent {
	t.Helper()
	agent, err := NewAgent(rt, Config{ExperimentalV2: true, Version: "test", PollInterval: time.Millisecond, RequestTimeout: time.Second, CancelTimeout: time.Second})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(agent.CloseAll)
	return agent
}

func openV2Agent(t *testing.T, a *Agent) *acptest.LiveClient {
	t.Helper()
	client := acptest.NewLiveClient(t, a.Server())
	r := client.Request("i", "initialize", map[string]any{"protocolVersion": 2, "info": map[string]string{"name": "editor", "version": "1"}}, time.Second)
	var init struct {
		ProtocolVersion int
		Info            struct{ Name string }
		Capabilities    struct{ Session map[string]json.RawMessage }
	}
	r[len(r)-1].ResultInto(t, &init)
	caps := init.Capabilities.Session
	if init.ProtocolVersion != 2 || init.Info.Name != "hecate" || caps["delete"] == nil || caps["title"] == nil || caps["mcp"] != nil || caps["prompt"] != nil || caps["systemPrompt"] != nil {
		t.Fatalf("bad v2 negotiation %#v", init)
	}
	return client
}

func untilV2Idle(t *testing.T, c *acptest.LiveClient, results []acptest.Response, want string) string {
	t.Helper()
	var history strings.Builder
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
		for _, r := range results {
			if r.Error != nil {
				t.Fatal(r.Error)
			}
			if r.Method != "session/update" {
				continue
			}
			history.Write(r.Params)
			var p struct {
				Update struct{ State, StopReason string }
			}
			r.ParamsInto(t, &p)
			if p.Update.State == "idle" {
				if p.Update.StopReason != want {
					t.Fatalf("expected %q, got %s", want, history.String())
				}
				return history.String()
			}
		}
		time.Sleep(time.Millisecond)
		results = c.Request("sync", "session/list", map[string]any{}, time.Second)
	}
	t.Fatalf("no idle, history %s", history.String())
	return ""
}

func TestV2TaskContinuationReplayAndDeletion(t *testing.T) {
	rt := &fakeRuntime{events: map[string][]RunEvent{
		"run_1": {
			{Sequence: 1, Type: "assistant.tool_call_proposed", Data: map[string]any{"tool_call_id": "op", "tool_name": "read_file"}},
			{Sequence: 2, Type: "run.awaiting_approval"},
			{Sequence: 3, Type: "tool.started", Data: map[string]any{"tool_call_id": "op"}},
			{Sequence: 4, Type: "tool.completed", Data: map[string]any{"tool_call_id": "op"}},
			{Sequence: 5, Type: "assistant.text_complete", Data: map[string]any{"text": "first answer"}},
			{Sequence: 6, Type: "run.finished"},
		},
		"run_2": {
			{Sequence: 1, Type: "assistant.final_answer", Data: map[string]any{"summary": "second answer"}},
			{Sequence: 2, Type: "run.finished"},
		},
	}}
	a := testV2Agent(t, rt)
	c := openV2Agent(t, a)
	cwd := t.TempDir()
	file := filepath.Join(cwd, "note.txt")
	if err := os.WriteFile(file, []byte("file must stay private"), 0600); err != nil {
		t.Fatal(err)
	}
	id := createTestSession(t, c, cwd)
	args := map[string]any{"sessionId": id, "idempotencyKey": "same-request", "prompt": []any{
		map[string]string{"type": "text", "text": "spl"}, map[string]string{"type": "text", "text": "it"},
		map[string]string{"type": "resource_link", "name": "note", "uri": localFileURI(file)},
	}}
	r := c.Request("p", "session/prompt", args, time.Second)
	var receipt struct{ MessageID string }
	r[len(r)-1].ResultInto(t, &receipt)
	if receipt.MessageID == "" {
		t.Fatal("no insertion receipt")
	}
	history := untilV2Idle(t, c, r, "end_turn")
	for _, want := range []string{receipt.MessageID, "user_message", "requires_action", approvalWaitMessage, "tool_call_update", "read_file", "completed", "first answer"} {
		if !strings.Contains(history, want) {
			t.Fatalf("missing %q in %s", want, history)
		}
	}
	if strings.Contains(history, file) || strings.Contains(history, "file must stay private") {
		t.Fatal("private workspace resource in history")
	}
	again := c.Request("retry", "session/prompt", args, time.Second)
	if string(again[len(again)-1].Result) != string(r[len(r)-1].Result) {
		t.Fatal("duplicate prompt accepted twice")
	}
	ref := map[string]string{"sessionId": id}
	c.Request("close", "session/close", ref, time.Second)
	other := openV2Agent(t, a)
	replay := other.Request("resume", "session/resume", map[string]any{"sessionId": id, "cwd": cwd, "replayFrom": map[string]string{"type": "start"}}, time.Second)
	raw, _ := json.Marshal(replay)
	if !strings.Contains(string(raw), "replay_complete") || !strings.Contains(string(raw), "first answer") || strings.Contains(string(raw), file) {
		t.Fatal("incomplete or unsafe replay")
	}
	history = untilV2Idle(t, other, other.PromptText("p2", id, "continue", time.Second), "end_turn")
	if !strings.Contains(history, "second answer") {
		t.Fatal("task was not continued")
	}
	other.Request("delete", "session/delete", ref, time.Second)
	a.mu.RLock()
	binding := a.sessions[id]
	a.mu.RUnlock()
	if binding != nil {
		t.Fatal("task binding retained after session delete")
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if len(rt.created) != 1 || rt.startCalls != 1 || !strings.HasPrefix(rt.created[0].Prompt, "split\n\n") || !strings.Contains(rt.created[0].Prompt, "note.txt") || strings.Contains(rt.created[0].Prompt, cwd) {
		t.Fatalf("bad runtime tasks %#v", rt.created)
	}
}

func TestV2WorkspaceAndCapabilityBoundary(t *testing.T) {
	rt := &fakeRuntime{}
	a := testV2Agent(t, rt)
	legacy := acptest.NewLiveClient(t, a.Server())
	initializeTestAgent(t, legacy)
	c := openV2Agent(t, a)
	cwd := t.TempDir()
	r := c.Request("m", "session/new", map[string]any{"cwd": cwd, "mcpServers": []any{map[string]string{"name": "unsupported", "command": filepath.Join(cwd, "server"), "type": "stdio"}}}, time.Second)
	if e := r[len(r)-1].Error; e == nil || e.Code != -32602 {
		t.Fatal("accepted client-supplied MCP")
	}
	id := createTestSession(t, c, cwd)
	r = c.Request("bad", "session/prompt", map[string]any{"sessionId": id, "prompt": []any{map[string]string{"type": "image", "data": "eA==", "mimeType": "image/png"}}}, time.Second)
	if e := r[len(r)-1].Error; e == nil || e.Code != -32602 {
		t.Fatal("accepted unadvertised prompt type")
	}
	outside := filepath.Join(t.TempDir(), "private")
	if err := os.WriteFile(outside, []byte("secret"), 0600); err != nil {
		t.Fatal(err)
	}
	r = c.Request("outside", "session/prompt", map[string]any{"sessionId": id, "prompt": []any{map[string]string{"type": "resource_link", "name": "file", "uri": localFileURI(outside)}}}, time.Second)
	if strings.Contains(untilV2Idle(t, c, r, "error"), outside) {
		t.Fatal("outside workspace path disclosed")
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if len(rt.created) != 0 {
		t.Fatal("started a task with unsupported input")
	}
}

func TestV2CloseWaitsForRuntimeCancellation(t *testing.T) {
	release := make(chan struct{})
	rt := &fakeRuntime{blockEventPoll: true, pollStarted: make(chan struct{}, 1), cancelStarted: make(chan struct{}, 1), releaseCancel: release,
		cancelled: map[string][]RunEvent{"run_1": {{Sequence: 1, Type: "run.cancelled"}}}}
	a := testV2Agent(t, rt)
	c := openV2Agent(t, a)
	id := createTestSession(t, c, t.TempDir())
	c.PromptText("p", id, "hello", time.Second)
	select {
	case <-rt.pollStarted:
	case <-time.After(time.Second):
		close(release)
		t.Fatal("no event poll")
	}
	ref := map[string]string{"sessionId": id}
	c.Notify("session/cancel", ref)
	select {
	case <-rt.cancelStarted:
	case <-time.After(time.Second):
		close(release)
		t.Fatal("runtime cancellation not dispatched")
	}
	c.Write(map[string]any{"jsonrpc": "2.0", "id": "close", "method": "session/close", "params": ref})
	c.AssertNoLateResponse("close", 20*time.Millisecond)
	close(release)
	r := c.CollectUntilResponse("close", 2*time.Second)
	if r[len(r)-1].Error != nil {
		t.Fatal(r[len(r)-1].Error)
	}
	untilV2Idle(t, c, r, "cancelled")
}

type unavailableV2Runtime struct{ *fakeRuntime }

func (unavailableV2Runtime) EnsureReady(context.Context) error {
	return errors.New("private upstream error")
}

func TestV2ReadinessIsNotAnAuthChallenge(t *testing.T) {
	a := testV2Agent(t, unavailableV2Runtime{&fakeRuntime{}})
	c := acptest.NewLiveClient(t, a.Server())
	r := c.Request("i", "initialize", map[string]any{"protocolVersion": 2, "info": map[string]string{"name": "editor", "version": "1"}}, time.Second)
	if e := r[len(r)-1].Error; e == nil || e.Code != -32603 || e.Data != nil {
		t.Fatalf("unexpected failure %v", e)
	}
}

func TestV2NativeOperatorStopIsCancelled(t *testing.T) {
	runtime := &fakeRuntime{events: map[string][]RunEvent{
		"run_1": {{Sequence: 1, Type: "run.awaiting_approval"}, {Sequence: 2, Type: "run.cancelled"}},
	}}
	c := openV2Agent(t, testV2Agent(t, runtime))
	id := createTestSession(t, c, t.TempDir())
	untilV2Idle(t, c, c.PromptText("p", id, "stop in console", time.Second), "cancelled")
}

type pendingContinuation struct {
	*fakeRuntime
	enter   chan struct{}
	release <-chan struct{}
}

func (rt *pendingContinuation) ContinueTask(ctx context.Context, taskID, runID, prompt string) (Run, error) {
	close(rt.enter)
	select {
	case <-rt.release:
		return rt.fakeRuntime.ContinueTask(ctx, taskID, runID, prompt)
	case <-ctx.Done():
		return Run{}, ctx.Err()
	}
}

func TestV2CancelOwnsContinuationDuringStartup(t *testing.T) {
	continuation, cancellation := make(chan struct{}), make(chan struct{})
	rt := &pendingContinuation{fakeRuntime: &fakeRuntime{
		events:        map[string][]RunEvent{"run_1": {{Sequence: 1, Type: "run.finished"}}},
		cancelled:     map[string][]RunEvent{"run_2": {{Sequence: 1, Type: "run.cancelled"}}},
		cancelStarted: make(chan struct{}, 1), releaseCancel: cancellation,
	}, enter: make(chan struct{}), release: continuation}
	a := testV2Agent(t, rt)
	c := openV2Agent(t, a)
	releaseContinue := sync.OnceFunc(func() { close(continuation) })
	releaseCancel := sync.OnceFunc(func() { close(cancellation) })
	defer releaseContinue()
	defer releaseCancel()
	id := createTestSession(t, c, t.TempDir())
	untilV2Idle(t, c, c.PromptText("first", id, "one", time.Second), "end_turn")
	c.PromptText("second", id, "two", time.Second)
	select {
	case <-rt.enter:
	case <-time.After(time.Second):
		t.Fatal("no continuation")
	}
	a.mu.RLock()
	s := a.sessions[id]
	a.mu.RUnlock()
	s.mu.Lock()
	active := s.active
	s.mu.Unlock()
	if active == nil {
		t.Fatal("no native continuation owner")
	}
	ref := map[string]string{"sessionId": id}
	c.Notify("session/cancel", ref)
	select {
	case <-active.ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("startup never observed the v2 cancellation")
	}
	c.Write(map[string]any{"jsonrpc": "2.0", "id": "close", "method": "session/close", "params": ref})
	c.AssertNoLateResponse("close", 10*time.Millisecond)
	releaseContinue()
	select {
	case <-rt.cancelStarted:
	case <-time.After(time.Second):
		t.Fatal("returned continuation was not cancelled")
	}
	c.AssertNoLateResponse("close", 10*time.Millisecond)
	releaseCancel()
	results := c.CollectUntilResponse("close", 2*time.Second)
	untilV2Idle(t, c, results, "cancelled")
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if !rt.cancelledRuns["run_2"] || rt.cancelledRuns["run_1"] || rt.cancelCalls != 1 {
		t.Fatalf("wrong cancellation generation: %#v calls=%d", rt.cancelledRuns, rt.cancelCalls)
	}
}

func TestV2LargeWorkspacePromptStreamsPrivateReplay(t *testing.T) {
	rt := &fakeRuntime{events: map[string][]RunEvent{"run_1": {{Sequence: 1, Type: "run.finished"}}}}
	a := testV2Agent(t, rt)
	c := openV2Agent(t, a)
	cwd := t.TempDir()
	file := filepath.Join(cwd, "private-name.txt")
	if err := os.WriteFile(file, []byte("private file content"), 0600); err != nil {
		t.Fatal(err)
	}
	id := createTestSession(t, c, cwd)
	text := strings.Repeat("x✓", 40000)
	input := []map[string]string{
		{"type": "text", "text": text},
		{"type": "resource_link", "name": "private-name.txt", "uri": localFileURI(file)},
	}
	first := c.Request("p", "session/prompt", map[string]any{"sessionId": id, "prompt": input}, 3*time.Second)
	var receipt struct{ MessageID string }
	first[len(first)-1].ResultInto(t, &receipt)
	untilV2Idle(t, c, first, "end_turn")
	replay := c.Request("r", "session/resume", map[string]any{"sessionId": id, "cwd": cwd, "replayFrom": map[string]string{"type": "start"}}, 3*time.Second)
	for _, tc := range []struct {
		name   string
		frames []acptest.Response
	}{{"live", first}, {"replay", replay}} {
		var content strings.Builder
		var reset bool
		for _, frame := range tc.frames {
			if frame.Error != nil {
				t.Fatal(frame.Error)
			}
			if frame.Method != "session/update" {
				continue
			}
			raw := string(frame.Params)
			if strings.Contains(raw, "private-name.txt") || strings.Contains(raw, "private file content") || strings.Contains(raw, "file://") {
				t.Fatalf("private attachment exposed during %s", tc.name)
			}
			var p struct {
				Update struct {
					SessionUpdate, MessageID string
					Content                  json.RawMessage
				}
			}
			frame.ParamsInto(t, &p)
			u := p.Update
			if u.SessionUpdate != "user_message" && u.SessionUpdate != "user_message_chunk" {
				continue
			}
			if receipt.MessageID == "" || u.MessageID != receipt.MessageID {
				t.Fatal("insertion identity changed")
			}
			if u.SessionUpdate == "user_message" {
				if string(u.Content) != "[]" || content.Len() != 0 {
					t.Fatal("expected a reset before replayed chunks")
				}
				reset = true
				continue
			}
			var block struct{ Type, Text string }
			if json.Unmarshal(u.Content, &block) != nil || block.Type != "text" {
				t.Fatal("invalid chunk")
			}
			content.WriteString(block.Text)
		}
		if tc.name == "replay" && !reset || content.String() != text+"[attachment]" {
			t.Fatalf("unexpected %s user content (%d bytes)", tc.name, content.Len())
		}
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if len(rt.created) != 1 || rt.startCalls != 1 || !strings.HasPrefix(rt.created[0].Prompt, text+"\n\n") || !strings.Contains(rt.created[0].Prompt, "private-name.txt") {
		t.Fatal("chunking or replay changed the original native invocation")
	}
}
