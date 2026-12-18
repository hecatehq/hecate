//go:build e2e

package e2e

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestNamedPresetConnections(t *testing.T) {
	var calls atomic.Int32
	base := gatewayServer(t, "HECATE_BACKEND=sqlite")
	ids := []string{"ollama-dev", "ollama-prod"}
	for _, id := range ids {
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v1/models":
				fmt.Fprint(w, `{"object":"list","data":[{"id":"shared","object":"model"}]}`)
			case "/api/show":
				fmt.Fprint(w, `{"capabilities":["completion","tools"]}`)
			case "/v1/chat/completions":
				calls.Add(1)
				fmt.Fprintf(w, `{"id":"chatcmpl-test","object":"chat.completion","model":"shared","choices":[{"index":0,"message":{"role":"assistant","content":"Reply from %s."},"finish_reason":"stop"}]}`, id)
			default:
				http.NotFound(w, r)
			}
		}))
		t.Cleanup(upstream.Close)
		body := fmt.Sprintf(`{"name":"Ollama","preset_id":"ollama","custom_name":%q,"kind":"local","protocol":"openai","base_url":%q}`, strings.TrimPrefix(id, "ollama-"), upstream.URL+"/v1")
		saved := postJSONDecodeStatus[struct {
			Data struct {
				ID string `json:"id"`
			} `json:"data"`
		}](t, base+"/hecate/v1/settings/providers", body, http.StatusCreated)
		if saved.Data.ID != id {
			t.Fatalf("saved ID = %q, want %q", saved.Data.ID, id)
		}
	}

	models := getJSON[e2eModelsResponse](t, base+"/v1/models")
	seen := map[string]bool{}
	for _, model := range models.Data {
		if model.ID == "shared" {
			seen[model.Metadata.Provider] = true
		}
	}
	send := func(id string) (int, string, string) {
		t.Helper()
		body := fmt.Sprintf(`{"provider":%q,"model":"shared","messages":[{"role":"user","content":"Hello"}]}`, id)
		resp := postJSON(t, base+"/v1/chat/completions", body, nil)
		defer resp.Body.Close()
		return resp.StatusCode, resp.Header.Get("X-Runtime-Provider"), readBody(t, resp)
	}
	for _, id := range ids {
		if !seen[id] {
			t.Fatalf("model missing for %s: %v", id, seen)
		}
		status, provider, reply := send(id)
		if status != http.StatusOK || provider != id || !strings.Contains(reply, "Reply from "+id+".") {
			t.Fatalf("route %s: HTTP %d provider %q: %s", id, status, provider, reply)
		}
		session := postJSONDecode[e2eChatSessionResponse](t, base+"/hecate/v1/chat/sessions", fmt.Sprintf(`{"agent_id":"hecate","provider":%q,"model":"shared","workspace":%q,"workspace_mode":"in_place"}`, id, t.TempDir()))
		resp := postJSON(t, base+"/hecate/v1/chat/sessions/"+session.Data.ID+"/messages", `{"execution_mode":"hecate_task","tools_enabled":false,"content":"Hello"}`, nil)
		transcript := readBody(t, resp)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK || !strings.Contains(transcript, "Reply from "+id+".") {
			t.Fatalf("chat %s: HTTP %d: %s", id, resp.StatusCode, transcript)
		}
	}
	before := calls.Load()
	if status, _, body := send("ollama"); status != http.StatusUnprocessableEntity || !strings.Contains(body, "provider_ambiguous") || calls.Load() != before {
		t.Fatalf("ambiguous family must not dispatch: HTTP %d: %s", status, body)
	}
}
