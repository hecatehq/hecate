package server

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestProjectWorkerFixedScopeAndSafeErrors(t *testing.T) {
	for _, args := range [][3]string{{"https://example.org", "project", "worker"}, {"http://localhost", "../project", "w"}, {"http://localhost", "p", "worker?"}, {"http://localhost", "p", ""}} {
		if _, err := NewProjectWorker(args[0], "", args[1], args[2]); err == nil {
			t.Fatalf("accepted %v", args)
		}
	}
	calls := 0
	gateway := fakeGateway(t, map[string]http.HandlerFunc{"/hecate/v1/projects/p/workers/w/mcp": func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Method != "POST" || r.Header.Get("X-Hecate-Runtime-Token") != "secret" {
			t.Error("wrong request")
		}
		http.Error(w, "secret /local/data", 403)
	}})
	worker, err := NewProjectWorker(gateway.URL, "secret", "p", "w")
	if err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	if err := worker.Serve(t.Context(), strings.NewReader(`{"jsonrpc":"2.0","method":"tools/call"}
{"jsonrpc":"2.0","id":"i","method":"tools/list"}
`), &out); err != nil {
		t.Fatal(err)
	}
	if calls != 1 || strings.Contains(out.String(), "secret") || !strings.Contains(out.String(), `"id":"i"`) || !strings.Contains(out.String(), "-32603") {
		t.Fatal(calls, out.String())
	}
}

func TestProjectWorkerCancellationInterruptsIdleInput(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	r, w := io.Pipe()
	defer w.Close()
	done := make(chan error, 1)
	go func() { done <- (&ProjectWorker{}).Serve(ctx, r, io.Discard) }()
	if _, err := io.WriteString(w, "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n"); err != nil {
		t.Fatal(err)
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("worker still waiting on stdin")
	}
}
