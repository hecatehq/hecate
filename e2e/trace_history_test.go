//go:build e2e

package e2e

import (
	"net/http"
	"testing"
)

func TestGateway_TraceSnapshotLimitWithoutRetentionWorker(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, count string
		wantFirst   int
	}{
		{"one", "1", http.StatusNotFound},
		{"unlimited", "0", http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream, _ := scriptedTaskUpstream(t, func(int) e2eBrowserCall { return e2eBrowserCall{} })
			base := gatewayServer(t,
				"PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_BASE_URL="+upstream,
				"PROVIDER_FAKE_MODELS="+agentLoopE2EModel,
				"HECATE_RETENTION_ENABLED=false", "HECATE_RETENTION_TRACES_MAX_COUNT="+tc.count,
			)
			body := `{"model":"` + agentLoopE2EModel + `","messages":[{"role":"user","content":"hello"}]}`
			for _, id := range []string{"older", "newer"} {
				resp := postJSON(t, base+"/v1/chat/completions", body, map[string]string{"X-Request-Id": id})
				reply := readBody(t, resp)
				if resp.StatusCode != http.StatusOK || resp.Header.Get("X-Trace-Id") == "" {
					t.Fatalf("request %s: HTTP %d, trace header %q, body %s", id, resp.StatusCode, resp.Header.Get("X-Trace-Id"), reply)
				}
			}
			for id, want := range map[string]int{"older": tc.wantFirst, "newer": http.StatusOK} {
				resp := getWithHeaders(t, base+"/hecate/v1/traces?request_id="+id, nil)
				resp.Body.Close()
				if resp.StatusCode != want {
					t.Errorf("trace %s: HTTP %d, want %d", id, resp.StatusCode, want)
				}
			}
		})
	}
}
