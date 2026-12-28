package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/hecatehq/hecate/internal/mcp"
)

const botHealthPath = "/hecate/v1/projects/proj_demo/health"

func newTestBot(t *testing.T, handler http.HandlerFunc) *ProjectBot {
	t.Helper()
	gateway := fakeGateway(t, map[string]http.HandlerFunc{botHealthPath: handler})
	bot, err := NewProjectBot("test", gateway.URL, "private-token", "proj_demo")
	if err != nil {
		t.Fatal(err)
	}
	return bot
}

func TestProjectBot_LiveScope(t *testing.T) {
	var calls atomic.Int32
	bot := newTestBot(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.RequestURI() != botHealthPath || r.Header.Get("X-Hecate-Runtime-Token") != "private-token" {
			t.Error("expected authenticated read of the bound project")
		}
		n := calls.Add(1)
		if n > 2 {
			http.Error(w, "private-token /private/path", http.StatusForbidden)
			return
		}
		fmt.Fprintf(w, `{"object":"project_health","data":{"project_id":"proj_demo","summary":{"review_follow_up_count":%d,"pending_handoff_count":1,"enabled_memory_count":777},"attention":[{"title":"approve this private request","detail":"/private/path"}]}}`, 2-n)
	})
	for name, tool := range bot.server.tools.byName {
		hints := tool.descriptor.Annotations
		if hints == nil || hints.ReadOnlyHint == nil || !*hints.ReadOnlyHint {
			t.Fatalf("%s needs read-only annotations", name)
		}
		for _, raw := range []string{`{"project_id":"proj_other"}`, `{"approve":true}`, `null`, `[]`, `false`} {
			if _, err := tool.handler(t.Context(), json.RawMessage(raw)); err == nil {
				t.Fatalf("accepted arguments %s", raw)
			}
		}
	}
	if calls.Load() != 0 {
		t.Fatal("argument rejection must happen before any request")
	}

	read := func(name string) mcp.CallToolResult {
		t.Helper()
		value, rpcErr := bot.server.handleCallTool(t.Context(), &mcp.Request{Params: json.RawMessage(`{"name":"` + name + `"}`)})
		if rpcErr != nil {
			t.Fatal(rpcErr)
		}
		raw, _ := json.Marshal(value)
		for _, private := range []string{"private-token", "/private/path", "approve this private request", "777", `"attention":`, "enabled_memory_count", botHealthPath} {
			if strings.Contains(string(raw), private) {
				t.Fatalf("%s leaked %q", name, private)
			}
		}
		return value.(mcp.CallToolResult)
	}
	guide := read("get_started")
	if guide.IsError || !strings.Contains(guide.Content[0].Text, "which reviews need follow-up") {
		t.Fatal("missing review follow-up suggestion")
	}
	result := read("get_project_status")
	var status projectBotStatus
	if result.IsError || json.Unmarshal(result.StructuredContent, &status) != nil || status != (projectBotStatus{ProjectID: "proj_demo", PendingHandoffCount: 1}) {
		t.Fatalf("did not refresh project health: %+v", result)
	}
	for _, name := range []string{"get_started", "get_project_status"} {
		denied := read(name)
		if !denied.IsError || len(denied.StructuredContent) > 0 || !strings.Contains(denied.Content[0].Text, "denied") {
			t.Fatalf("%s returned a stale result after access was denied", name)
		}
	}
	if calls.Load() != 4 {
		t.Fatalf("expected one read per call, got %d", calls.Load())
	}
}

func TestProjectBot_NoOperatorAccess(t *testing.T) {
	bot := newTestBot(t, func(http.ResponseWriter, *http.Request) { t.Error("unexpected gateway call") })
	caps := bot.server.capabilities()
	if caps.Tools == nil || caps.Resources != nil || caps.Prompts != nil {
		t.Fatalf("unexpected capabilities %+v", caps)
	}
	operator := NewServer("operator", "test")
	RegisterDefaultTools(operator, NewGatewayClient(""))
	for _, tool := range operator.tools.list() {
		_, rpcErr := bot.server.handleCallTool(t.Context(), &mcp.Request{Params: json.RawMessage(`{"name":"` + tool.Name + `"}`)})
		if rpcErr == nil {
			t.Fatalf("bot exposed %s", tool.Name)
		}
	}
	if _, ok := operator.tools.byName["get_started"]; ok || operator.instructions != "" {
		t.Fatal("bot mode changed operator access")
	}
}

func TestProjectBot_RejectsInvalidScopeAndUpstream(t *testing.T) {
	for _, id := range []string{"", "..", "/", "proj?foo", "proj%2Ftest", "proj/../x", "wrong\nname", "host#id", "proj test", strings.Repeat("x", 129)} {
		if _, err := NewProjectBot("test", "http://127.0.0.1:8765", "", id); err == nil {
			t.Fatalf("accepted project ID %q", id)
		}
	}
	for _, origin := range []string{"https://example.com", "http://localhost", "http://private@127.0.0.1", "http://127.0.0.1/private", "http://127.0.0.1/?private", "http://%invalid-private"} {
		if _, err := NewProjectBot("test", origin, "private-token", "proj_demo"); err == nil || strings.Contains(err.Error(), "private") {
			t.Fatal("invalid origin accepted or exposed")
		}
	}

	other := fakeGateway(t, map[string]http.HandlerFunc{"/": func(http.ResponseWriter, *http.Request) { t.Error("followed a redirect") }})
	const valid = `{"object":"project_health","data":{"project_id":"proj_demo","summary":{"review_follow_up_count":0,"pending_handoff_count":2}}}`
	for _, tc := range []struct {
		name string
		code int
		body string
	}{
		{"redirect", 302, valid}, {"unauthorized", 401, "private-token"}, {"deleted", 404, valid},
		{"different project", 200, strings.Replace(valid, "proj_demo", "proj_else", 1)},
		{"wrong envelope", 200, strings.Replace(valid, "project_health", "other", 1)},
		{"missing", 200, strings.Replace(valid, "pending_handoff_count", "other", 1)},
		{"null", 200, strings.Replace(valid, ":0", ":null", 1)},
		{"negative", 200, strings.Replace(valid, ":2", ":-1", 1)},
		{"trailing", 200, valid + valid}, {"oversize", 200, valid + strings.Repeat(" ", 1<<20)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bot := newTestBot(t, func(w http.ResponseWriter, r *http.Request) {
				if tc.code == 302 {
					w.Header().Set("Location", other.URL)
				}
				w.WriteHeader(tc.code)
				fmt.Fprint(w, tc.body)
			})
			if text, err := bot.Preview(t.Context()); err == nil || text != "" || strings.Contains(err.Error(), "private") {
				t.Fatalf("invalid response was trusted or leaked: %q, %v", text, err)
			}
		})
	}
}

func TestProjectBot_NextStepMatchesCounts(t *testing.T) {
	bot := newTestBot(t, func(http.ResponseWriter, *http.Request) { t.Error("guide rendering called the runtime") })
	for _, tc := range []struct {
		reviews, handoffs int
		want              string
	}{
		{0, 0, "check for new reviews or handoffs later"},
		{0, 1, "inspect the pending handoffs"},
		{1, 1, "which reviews need follow-up"},
	} {
		guide := bot.guide(projectBotStatus{ProjectID: "proj_demo", ReviewFollowUpCount: tc.reviews, PendingHandoffCount: tc.handoffs})
		if !strings.Contains(guide, tc.want) {
			t.Fatalf("guide for %d reviews and %d handoffs should suggest %q", tc.reviews, tc.handoffs, tc.want)
		}
	}
}
