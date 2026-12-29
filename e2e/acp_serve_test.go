//go:build e2e

package e2e

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Exercise the actual editor entry point, stdio framing and loopback HTTP
// boundary. The runtime is a local fixture, and no provider is contacted.
func TestACPServeV2E2E(t *testing.T) {
	cwd := t.TempDir()
	const token = "test-runtime-token"
	var tasks atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Hecate-Runtime-Token") != token {
			t.Error("missing runtime token")
			http.Error(w, "auth", 401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "GET /hecate/v1/providers/status":
			fmt.Fprint(w, `{"data":[{"auto_route_ready":true}]}`)
		case "POST /hecate/v1/tasks":
			tasks.Add(1)
			var input map[string]any
			if json.NewDecoder(r.Body).Decode(&input) != nil || input["execution_kind"] != "agent_loop" || input["working_directory"] != cwd || input["prompt"] != "checking" {
				t.Error("unexpected native task request")
			}
			fmt.Fprint(w, `{"data":{"id":"fixture"}}`)
		case "POST /hecate/v1/tasks/fixture/start":
			fmt.Fprint(w, `{"data":{"id":"run","status":"queued"}}`)
		case "GET /hecate/v1/tasks/fixture/runs/run/events":
			fmt.Fprint(w, `{"data":[{"sequence":1,"type":"assistant.text_complete","data":{"text":"answer"}},{"sequence":2,"type":"run.finished"}]}`)
		default:
			t.Errorf("unexpected endpoint %s %s", r.Method, r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	bin, err := filepath.Abs(hecateBinary(t))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "acp", "serve")
	cmd.Dir = cwd
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + cwd, "HECATE_BASE_URL=" + server.URL, "HECATE_RUNTIME_TOKEN=" + token}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = input.Close()
		if err := cmd.Wait(); err != nil {
			t.Errorf("ACP bridge did not exit cleanly: %v", err)
		}
		if strings.Contains(stderr.String(), token) {
			t.Error("runtime token in diagnostics")
		}
	}()
	enc, dec := json.NewEncoder(input), json.NewDecoder(output)
	type frame struct {
		ID     int
		Method string
		Result struct {
			ProtocolVersion      int
			SessionID, MessageID string
		}
		Params struct {
			SessionID string
			Update    struct {
				SessionUpdate, MessageID, State, StopReason string
				Content                                     json.RawMessage
			}
		}
		Error json.RawMessage
	}
	send := func(id int, method string, params any) {
		t.Helper()
		if err := enc.Encode(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
			t.Fatal(err)
		}
	}
	next := func() frame {
		t.Helper()
		var raw json.RawMessage
		if err := dec.Decode(&raw); err != nil {
			t.Fatalf("invalid stdio frame: %v", err)
		}
		var f frame
		if bytes.Contains(raw, []byte(token)) || json.Unmarshal(raw, &f) != nil || len(f.Error) > 0 {
			t.Fatal("unsafe or malformed ACP response")
		}
		return f
	}
	send(1, "initialize", map[string]any{"protocolVersion": 2, "info": map[string]string{"name": "editor", "version": "fixture"}})
	if f := next(); f.ID != 1 || f.Result.ProtocolVersion != 2 {
		t.Fatal("v2 negotiation failed")
	}
	send(2, "session/new", map[string]string{"cwd": cwd})
	s := next()
	id := s.Result.SessionID
	if s.ID != 2 || id == "" {
		t.Fatal("missing session")
	}
	send(3, "session/prompt", map[string]any{"sessionId": id, "idempotencyKey": "entrypoint-test", "prompt": []any{map[string]string{"type": "text", "text": "check"}, map[string]string{"type": "text", "text": "ing"}}})
	var ack, receipt, text string
	var running, idle bool
	for !idle || receipt == "" {
		f := next()
		if f.ID == 3 {
			receipt = f.Result.MessageID
			continue
		}
		if f.Method != "session/update" || f.Params.SessionID != id {
			t.Fatal("unrelated notification")
		}
		u := f.Params.Update
		switch u.SessionUpdate {
		case "user_message", "user_message_chunk":
			ack = u.MessageID
		case "agent_message_chunk":
			var block struct{ Text string }
			if err := json.Unmarshal(u.Content, &block); err != nil {
				t.Fatal(err)
			}
			text += block.Text
		case "state_update":
			running = running || u.State == "running"
			idle = u.State == "idle" && u.StopReason == "end_turn"
		}
	}
	if !running || ack != receipt || text != "answer" || tasks.Load() != 1 {
		t.Fatal("incomplete v2 task lifecycle")
	}
	send(4, "session/delete", map[string]string{"sessionId": id})
	if next().ID != 4 {
		t.Fatal("missing delete acknowledgement")
	}
}

func TestACPServeProtocolSelection(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/hecate/v1/providers/status" {
			t.Errorf("unexpected request %s", r.URL.Path)
			w.WriteHeader(404)
			return
		}
		fmt.Fprint(w, `{"data":[{"auto_route_ready":true}]}`)
	}))
	defer server.Close()
	bin, err := filepath.Abs(hecateBinary(t))
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name          string
		env           []string
		request, want int
	}{
		{"v1 client", nil, 1, 1},
		{"v2 client", nil, 2, 2},
		{"future client", nil, 3, 2},
		{"v1 override", []string{"HECATE_ACP_SERVE_PROTOCOL=v1"}, 2, 1},
		{"legacy override", []string{"HECATE_EXPERIMENTAL_ACP_V2=0"}, 2, 1},
		{"per-endpoint precedence", []string{"HECATE_EXPERIMENTAL_ACP_V2=0", "HECATE_ACP_SERVE_PROTOCOL=auto"}, 2, 2},
		{"invalid override", []string{"HECATE_ACP_SERVE_PROTOCOL=unknown"}, 2, 1},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, bin, "acp", "serve")
			cmd.Dir = t.TempDir()
			cmd.Env = append([]string{"PATH=" + os.Getenv("PATH"), "HOME=" + cmd.Dir, "HECATE_BASE_URL=" + server.URL}, tt.env...)
			cmd.Stdin = strings.NewReader(fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":%d,"info":{"name":"editor","version":"1"}}}`+"\n", tt.request))
			raw, err := cmd.Output()
			if err != nil {
				t.Fatal(err)
			}
			var response struct{ Result struct{ ProtocolVersion int } }
			if err := json.Unmarshal(raw, &response); err != nil || response.Result.ProtocolVersion != tt.want {
				t.Fatalf("want v%d, got %s (%v)", tt.want, raw, err)
			}
		})
	}
}
