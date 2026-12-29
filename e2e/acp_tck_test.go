//go:build e2e && acptck

package e2e

import (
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

// Run the pinned upstream compatibility suite against the shipping command.
// Only the loopback task service is simulated. Never forward a real runtime
// token, provider configuration or the operator's ACP protocol settings.
func TestACPServeV2Conformance(t *testing.T) {
	var started atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "GET /hecate/v1/providers/status":
			fmt.Fprint(w, `{"data":[{"auto_route_ready":true}]}`)
		case "POST /hecate/v1/tasks":
			fmt.Fprint(w, `{"data":{"id":"fixture"}}`)
		case "POST /hecate/v1/tasks/fixture/start", "POST /hecate/v1/tasks/fixture/runs/run/continue":
			started.Add(1)
			fmt.Fprint(w, `{"data":{"id":"run","status":"queued"}}`)
		case "POST /hecate/v1/tasks/fixture/runs/run/cancel":
			fmt.Fprint(w, `{}`)
		case "GET /hecate/v1/tasks/fixture/runs/run/events":
			// Keep the command active long enough to exercise cancellation.
			select {
			case <-r.Context().Done():
				return
			case <-time.After(200 * time.Millisecond):
				fmt.Fprint(w, `{"data":[{"sequence":1,"type":"assistant.text_complete","data":{"text":"OK"}},{"sequence":2,"type":"run.finished"}]}`)
			}
		default:
			t.Errorf("unexpected endpoint %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	bin, err := filepath.Abs(hecateBinary(t))
	if err != nil {
		t.Fatal(err)
	}
	report := filepath.Join(t.TempDir(), "tck.json")
	const source = "git+https://github.com/agentclientprotocol/acp-tck@9ac481c8f418471fe53cc3305990cba219f8345c"
	cmd := exec.CommandContext(t.Context(), "uvx", "--from", source, "acp-tck",
		"--protocol-version", "2", "--agent-cwd", t.TempDir(), "--timeout", "10", "--test-timeout", "60", "--report-json", report,
		"--", "env", "-i", "HOME="+t.TempDir(), "HECATE_BASE_URL="+server.URL, bin, "acp", "serve")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("ACP TCK: %v\n%s", err, out)
	}
	raw, err := os.ReadFile(report)
	if err != nil {
		t.Fatal(err)
	}
	var result struct {
		Version      int `json:"protocol_version"`
		Verdict      struct{ Conformant bool }
		Requirements []struct{ ID, Tier, Status string }
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatal(err)
	}
	// The TCK exits successfully even when advisory cases fail.
	passed, mandatory, skipped := 0, 0, 0
	var failed []string
	for _, req := range result.Requirements {
		switch req.Status {
		case "PASS":
			passed++
			if req.Tier == "MANDATORY" {
				mandatory++
			}
		case "FAIL":
			failed = append(failed, req.ID)
		case "SKIPPED":
			skipped++
		}
	}
	if result.Version != 2 || !result.Verdict.Conformant || mandatory == 0 || len(failed) > 0 || started.Load() == 0 {
		t.Fatalf("v%d conformant=%t mandatory passes=%d tasks=%d failures=%s\n%s", result.Version, result.Verdict.Conformant, mandatory, started.Load(), strings.Join(failed, ", "), out)
	}
	t.Logf("ACP v2 requirements: %d passed (%d mandatory), %d skipped", passed, mandatory, skipped)
}
