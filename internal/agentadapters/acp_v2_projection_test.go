package agentadapters

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func v2Projection(t *testing.T) (*acpV2Connection, *acpTurn, map[string]Activity, func(string, string)) {
	t.Helper()
	turn := newACPTurn(4096, nil)
	activities := map[string]Activity{}
	turn.setActivityCallback(func(a Activity) { activities[a.ID] = a })
	client := &acpChatClient{}
	client.setTurn(turn)
	c := &acpV2Connection{client: client}
	c.viewLocked("root").state = "idle"
	return c, turn, activities, func(session, update string) {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{"sessionId": session, "update": json.RawMessage(update)})
		if len(raw) == 0 {
			t.Fatal("invalid update fixture")
		}
		if _, err := c.handle(t.Context(), "session/update", raw); err != nil {
			t.Fatalf("update %s: %v", update, err)
		}
	}
}

func TestACPV2MessageBoundariesAndSnapshotClears(t *testing.T) {
	c, turn, a, send := v2Projection(t)
	send("root", `{"sessionUpdate":"agent_message_chunk","messageId":"m","content":{"type":"text","text":"I will check."}}`)
	send("root", `{"sessionUpdate":"tool_call_update","toolCallId":"call","status":"in_progress"}`)
	send("root", `{"sessionUpdate":"agent_message","messageId":"answer","content":[{"type":"text","text":"I will "},{"type":"text","text":"remember."}],"_meta":{"a":1,"b":false}}`)
	send("root", `{"sessionUpdate":"agent_message_chunk","messageId":"answer","content":{"type":"text","text":" Done."}}`)
	send("root", `{"sessionUpdate":"agent_message","messageId":"answer","_meta":{"a":null,"c":{"ok":true}}}`)
	send("root", `{"sessionUpdate":"tool_call_update","toolCallId":"call","status":"completed"}`)
	send("root", `{"sessionUpdate":"agent_message","messageId":"m","content":[{"type":"text","text":"patched earlier"}]}`)
	if text, _, _ := turn.snapshot(); text != "I will remember. Done." {
		t.Fatalf("lost final message %q", text)
	}
	if meta := string(c.views["root"].messages["answer"].meta); meta != `{"b":false,"c":{"ok":true}}` {
		t.Fatal(meta)
	}
	send("root", `{"sessionUpdate":"agent_message","messageId":"answer","content":null}`)
	if text, _, _ := turn.snapshot(); text != "" {
		t.Fatal("content was not cleared")
	}
	send("root", `{"sessionUpdate":"agent_thought_chunk","messageId":"note","content":{"type":"text","text":"note"}}`)
	send("root", `{"sessionUpdate":"agent_thought","messageId":"note","content":[{"type":"text","text":"updated"}]}`)
	if a["thinking:note"].Detail != "updated" {
		t.Fatal("thought replacement")
	}
	send("root", `{"sessionUpdate":"agent_thought","messageId":"note","content":[]}`)
	if !a["thinking:note"].Remove {
		t.Fatal("thought clear")
	}
	send("root", `{"sessionUpdate":"subagent_update","sessionId":"child","title":"Review","state":{"state":"running"},"capabilities":{"cancel":{}}}`)
	send("child", `{"sessionUpdate":"session_info_update","title":"Conversation"}`)
	send("root", `{"sessionUpdate":"session_message","messageId":"msg","senderSessionId":"root","recipientSessionId":"child","content":[{"type":"text","text":"check"}]}`)
	send("root", `{"sessionUpdate":"session_message_chunk","messageId":"msg","content":{"type":"text","text":" this"}}`)
	if msg := a["session_message:msg"]; msg.Title != "Main session → Review" || msg.Detail != "check this" {
		t.Fatalf("message=%+v", msg)
	}
	send("root", `{"sessionUpdate":"session_message","messageId":"msg","senderSessionId":"child","recipientSessionId":"root"}`)
	if msg := a["session_message:msg"]; msg.Title != "Review → Main session" || msg.Detail != "check this" {
		t.Fatalf("lost participants-only patch: %+v", msg)
	}
	send("stranger", `{"sessionUpdate":"state_update","state":"running"}`)
	if c.views["stranger"] != nil {
		t.Fatal("unannounced session acquired state")
	}
	send("root", `{"sessionUpdate":"_future"}`)
	send("child", `{"sessionUpdate":"state_update","state":"unknown"}`)
	if !c.views["child"].cancellable || a["subagent:child"].Status != "unknown" {
		t.Fatal("unknown state changed capabilities or implied success")
	}
	send("root", `{"sessionUpdate":"subagent_update","sessionId":"child","capabilities":null,"description":"Still reviewing"}`)
	if c.views["child"].cancellable {
		t.Fatal("child stop survived capability clear")
	}
}

func TestACPV2StructuredToolAndTerminalProjection(t *testing.T) {
	c, _, a, send := v2Projection(t)
	send("root", `{"sessionUpdate":"tool_call_update","toolCallId":"t","kind":"edit","name":"Apply","status":"paused","_meta":{"k":true,"other":3},"capabilities":{"cancel":{}},"content":[{"type":"diff","changes":[{"operation":"move","oldPath":"/a","path":"/b","fileType":"symlink"},{"operation":"add","path":"/image","mimeType":"image/png"}]}]}`)
	send("root", `{"sessionUpdate":"tool_call_content_chunk","toolCallId":"t","content":{"type":"diff","changes":[{"operation":"modify","path":"/readme"}],"patch":{"format":"git_patch","text":"diff --git /readme /readme"}}}`)
	send("root", `{"sessionUpdate":"tool_call_content_chunk","toolCallId":"t","content":{"type":"session","sessionId":"unavailable"}}`)
	send("root", `{"sessionUpdate":"tool_call_content_chunk","toolCallId":"t","content":{"type":"terminal","terminalId":"display"}}`)
	send("root", `{"sessionUpdate":"tool_call_update","toolCallId":"t","_meta":{"k":null,"next":true}}`)
	send("root", `{"sessionUpdate":"terminal_update","terminalId":"display","command":"build","cwd":"/work","size":{"cols":80,"rows":24},"output":{"data":"AAFoZWxsbw=="},"capabilities":{"cancel":{}}}`)
	send("root", `{"sessionUpdate":"terminal_output_chunk","terminalId":"display","data":"IQ=="}`)
	if c.views["unavailable"] != nil {
		t.Fatal("reference created an unauthenticated child")
	}
	tool := a["tool:t"]
	if tool.Title != "Apply" || tool.Status != "paused" {
		t.Fatalf("tool=%+v", tool)
	}
	for _, part := range []string{"move /a → /b", "symlink", "image/png", "diff --git /readme", "Session reference", "hello!"} {
		if !strings.Contains(tool.ArtifactPreview, part) {
			t.Fatalf("missing %q in %s", part, tool.ArtifactPreview)
		}
	}
	if got := string(c.tools["root\x00t"]["_meta"]); got != `{"next":true,"other":3}` {
		t.Fatal(got)
	}
	term := a["terminal:display"]
	if !strings.Contains(term.Detail, "80×24") || term.ArtifactPreview != "hello!" {
		t.Fatalf("terminal=%+v", term)
	}
	send("root", `{"sessionUpdate":"terminal_update","terminalId":"display","size":null,"output":{"data":"bmV3"},"exitStatus":{"signal":"SIGTERM"},"capabilities":null}`)
	term = a["terminal:display"]
	if strings.Contains(term.Detail, "80×24") || !strings.Contains(term.Detail, "SIGTERM") || term.ArtifactPreview != "new" || term.Status != "failed" {
		t.Fatalf("exit=%+v", term)
	}
	if err := c.CancelTerminal(t.Context(), "root", "display"); err == nil {
		t.Fatal("cancelled exited terminal")
	}
	send("root", `{"sessionUpdate":"tool_call_update","toolCallId":"t","status":"cancelled","content":[],"capabilities":{}}`)
	if a["tool:t"].Status != "cancelled" || a["tool:t"].ArtifactPreview != "" {
		t.Fatal("v2 cancelled status or content clear lost")
	}
	if err := c.CancelToolCall(t.Context(), "root", "t"); err == nil {
		t.Fatal("cancelled finished tool")
	}
}

func TestACPV2UsagePlansCompactionAndRedaction(t *testing.T) {
	c, turn, activities, send := v2Projection(t)
	c.client.promptStageRedactorSet = map[*acpPromptRedactor]struct{}{{aliases: []string{"/private/staged"}, replacer: strings.NewReplacer("/private/staged", "[file]")}: {}}
	send("root", `{"sessionUpdate":"agent_message","messageId":"main","content":[{"type":"text","text":"reference /private/staged"}]}`)
	send("root", `{"sessionUpdate":"usage_update","used":2,"size":128,"cost":{"amount":0.5,"currency":"usd"}}`)
	send("root", `{"sessionUpdate":"usage_update","used":10}`)
	text, _, usage := turn.snapshot()
	if strings.Contains(text, "/private/staged") || usage.ContextSize != 128 || usage.ContextUsed != 10 || usage.ReportedCostAmount != "0.5" || usage.ReportedCostCurrency != "USD" {
		t.Fatalf("text=%q usage=%+v", text, usage)
	}
	send("root", `{"sessionUpdate":"usage_update","cost":null,"used":null}`)
	if _, _, usage = turn.snapshot(); usage.ReportedCostAmount != "" || usage.ContextUsed != 0 || usage.ContextSize != 128 {
		t.Fatal("usage clear lost")
	}
	send("root", `{"sessionUpdate":"plan_update","plan":{"type":"items","planId":"a","entries":[{"content":"Inspect","status":"in_progress","priority":"high"}]}}`)
	send("root", `{"sessionUpdate":"plan_update","plan":{"type":"markdown","planId":"b","content":"Another plan"}}`)
	send("root", `{"sessionUpdate":"plan_removed","planId":"a"}`)
	if !activities["plan:a"].Remove || activities["plan:b"].Detail != "Another plan" || len(c.views["root"].plans) != 1 {
		t.Fatal("scoped plan removal failed")
	}
	send("root", `{"sessionUpdate":"compaction_update","compactionId":"c","status":"in_progress","summary":[{"type":"text","text":"initial"}]}`)
	send("root", `{"sessionUpdate":"compaction_summary_chunk","compactionId":"c","content":{"type":"text","text":" summary"}}`)
	if a := activities["compaction:c"]; a.Detail != "initial summary" || a.Status != "running" {
		t.Fatalf("compaction=%+v", a)
	}
	send("root", `{"sessionUpdate":"compaction_update","compactionId":"c","status":"completed","summary":null}`)
	if a := activities["compaction:c"]; a.Detail != "" || a.Status != "completed" {
		t.Fatal("compaction clear")
	}
	send("root", `{"sessionUpdate":"notice","severity":"warning","title":"Check","description":"path /private/staged"}`)
	for _, a := range activities {
		if a.Type == "notice" && a.Title == "Check" && !strings.Contains(a.Detail, "/private/staged") {
			return
		}
	}
	t.Fatal("missing redacted notice")
}

func TestACPV2ReplayCompletenessAndStaleIdle(t *testing.T) {
	c, _, _, send := v2Projection(t)
	if err := c.beginSetup("root", true); err != nil {
		t.Fatal(err)
	}
	send("root", `{"sessionUpdate":"subagent_update","sessionId":"child","capabilities":{"cancel":{}}}`)
	send("root", `{"sessionUpdate":"replay_complete"}`)
	send("root", `{"sessionUpdate":"state_update","state":"idle"}`)
	if c.views["child"].cancellable {
		t.Fatal("history granted cancellation")
	}
	if err := c.endSetup(context.Background(), "root", true); err == nil {
		t.Fatal("incomplete child replay accepted")
	}
	if c.views["root"] != nil || c.views["child"] != nil {
		t.Fatal("truncated replay retained as active")
	}
	c.viewLocked("root").state = "idle"
	wait := &v2PromptWait{done: make(chan struct{})}
	c.prompts = map[string]*v2PromptWait{"root": wait}
	send("root", `{"sessionUpdate":"state_update","state":"idle","stopReason":"end_turn","background":[]}`)
	if wait.finished {
		t.Fatal("stale idle settled prompt")
	}
	send("root", `{"sessionUpdate":"user_message","messageId":"m"}`)
	send("root", `{"sessionUpdate":"state_update","state":"requires_action"}`)
	send("root", `{"sessionUpdate":"state_update","state":"unknown"}`)
	if !wait.unknown || !wait.finished || wait.ack != "m" {
		t.Fatal("lost unknown outcome or insertion acknowledgement")
	}
}

func TestACPV2ResumeRevokesDescendantAuthorityEvenOnRejection(t *testing.T) {
	c, turn, _, send := v2Projection(t)
	var closed int
	turn.v2Owner = &v2ActivityOwner{message: "original", emit: func(string, Activity) {}, closed: func(string) { closed++ }}
	send("root", `{"sessionUpdate":"subagent_update","sessionId":"a","state":{"state":"running"},"capabilities":{"cancel":{}}}`)
	send("a", `{"sessionUpdate":"subagent_update","sessionId":"b","state":{"state":"running"},"capabilities":{"cancel":{}}}`)
	send("b", `{"sessionUpdate":"terminal_update","terminalId":"term","capabilities":{"cancel":{}}}`)
	send("a", `{"sessionUpdate":"tool_call_update","toolCallId":"call","capabilities":{"cancel":{}}}`)
	keys := []v2Scope{{"root", "subagent", "a"}, {"a", "subagent", "b"}, {"b", "terminal", "term"}, {"a", "tool_call", "call"}}
	for _, k := range keys {
		if !c.allowsStopLocked(k) || c.routes[k].token == "" {
			t.Fatalf("expected live scope %v", k)
		}
	}
	if err := c.beginSetup("root", true); err != nil {
		t.Fatal(err)
	}
	// An update already in flight cannot restore a previous delegation.
	send("a", `{"sessionUpdate":"tool_call_update","toolCallId":"call","capabilities":{"cancel":{}}}`)
	if err := c.endSetup(t.Context(), "root", false); err != nil {
		t.Fatal(err)
	}
	if !c.isChild("b") || c.views["root"].state != "idle" || len(c.routes) != 0 || closed != len(keys) {
		t.Fatalf("lost root identity or leaked leases: closed=%d routes=%d", closed, len(c.routes))
	}
	for _, k := range keys {
		if c.allowsStopLocked(k) {
			t.Fatalf("stale capability %v", k)
		}
	}
	send("b", `{"sessionUpdate":"terminal_update","terminalId":"term","capabilities":{"cancel":{}}}`)
	if len(c.routes) != 0 || c.allowsStopLocked(keys[2]) {
		t.Fatal("unannounced child reacquired stop")
	}
	if err := c.beginSetup("root", true); err != nil {
		t.Fatal(err)
	}
	send("root", `{"sessionUpdate":"subagent_update","sessionId":"a","state":{"state":"running"},"capabilities":{"cancel":{}}}`)
	send("a", `{"sessionUpdate":"replay_complete"}`)
	send("root", `{"sessionUpdate":"replay_complete"}`)
	send("root", `{"sessionUpdate":"subagent_update","sessionId":"a","state":{"state":"running"},"capabilities":{"cancel":{}}}`)
	send("root", `{"sessionUpdate":"state_update","state":"idle"}`)
	if c.allowsStopLocked(keys[0]) {
		t.Fatal("resume has not succeeded")
	}
	if err := c.endSetup(t.Context(), "root", true); err != nil {
		t.Fatal(err)
	}
	if !c.allowsStopLocked(keys[0]) || c.isChild("b") || c.routes[keys[0]] == nil || c.routes[keys[0]].token == "" {
		t.Fatal("wrong resumed tree")
	}
}

func TestACPV2SettledToolPatchNeverRetargetsNextPrompt(t *testing.T) {
	c, first, activities, send := v2Projection(t)
	send("root", `{"sessionUpdate":"tool_call_update","toolCallId":"tool","status":"completed","content":[{"type":"terminal","terminalId":"t"}]}`)
	send("root", `{"sessionUpdate":"terminal_update","terminalId":"t","output":{"data":"b2s="}}`)
	if !strings.Contains(activities["tool:tool"].ArtifactPreview, "ok") {
		t.Fatalf("missing final output: %+v", activities)
	}
	send("root", `{"sessionUpdate":"tool_call_update","toolCallId":"tool","content":null,"title":"Final result"}`)
	if a := activities["tool:tool"]; a.ArtifactPreview != "" || a.Title != "Final result" {
		t.Fatal("lost late tool clear", a)
	}
	c.client.clearTurn(first)
	second := newACPTurn(4096, nil)
	second.setActivityCallback(func(a Activity) { t.Fatalf("late patch escaped its turn: %+v", a) })
	c.client.setTurn(second)
	send("root", `{"sessionUpdate":"tool_call_update","toolCallId":"tool","title":"Old result"}`)
}

func TestACPV2DurableTerminalFallbackAndDisconnect(t *testing.T) {
	c, turn, _, send := v2Projection(t)
	var events []string
	turn.setTerminalActivityCallback(func(a Activity) { events = append(events, a.ID+" "+a.Status) })
	turn.setTerminalClosedCallback(func(id string) { events = append(events, "closed "+id) })
	send("root", `{"sessionUpdate":"terminal_update","terminalId":"t","command":"echo"}`)
	c.client.clearTurn(turn)
	send("root", `{"sessionUpdate":"terminal_output_chunk","terminalId":"t","data":"b2s="}`)
	c.disconnectV2()
	c.disconnectV2()
	if got := strings.Join(events, ","); got != "terminal:t running,terminal:t running,terminal:t unknown,closed t" {
		t.Fatal(got)
	}
}

func TestACPV2RejectsAmbiguousActivityKeysAndInvalidDisplaySizes(t *testing.T) {
	c, _, _, _ := v2Projection(t)
	for _, raw := range []string{
		`{"sessionUpdate":"tool_call_update","toolCallId":"x ","capabilities":{"cancel":{}}}`,
		`{"sessionUpdate":"terminal_update","terminalId":" x","capabilities":{"cancel":{}}}`,
		`{"sessionUpdate":"subagent_update","sessionId":"child ","capabilities":{"cancel":{}}}`,
		`{"sessionUpdate":"terminal_update","terminalId":"x","size":{"cols":0,"rows":24}}`,
		`{"sessionUpdate":"terminal_update","terminalId":"x","size":{"cols":80,"rows":65536}}`,
	} {
		if err := c.projectUpdate(t.Context(), "root", v2Fields(json.RawMessage(raw))); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}
	if len(c.routes) != 0 {
		t.Fatal("invalid updates acquired live scope")
	}
}

func TestACPV2LateMessageAfterForegroundHandoff(t *testing.T) {
	c, first, _, send := v2Projection(t)
	send("root", `{"sessionUpdate":"agent_message","messageId":"old","content":[{"type":"text","text":"old answer"}]}`)
	c.client.clearTurn(first)
	second := newACPTurn(4096, nil)
	c.client.setTurn(second)
	c.views["root"].startPrompt()
	send("root", `{"sessionUpdate":"agent_message_chunk","messageId":"new","content":{"type":"text","text":"new answer"}}`)
	send("root", `{"sessionUpdate":"agent_message","messageId":"old","content":[{"type":"text","text":"late old answer"}]}`)
	if text, _, _ := second.snapshot(); text != "new answer" || len(c.views["root"].messages) != 1 {
		t.Fatalf("incorrect handoff: %q", text)
	}
}
