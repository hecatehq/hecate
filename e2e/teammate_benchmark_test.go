//go:build e2e

package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestTeammateBenchmarkE2E(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/chat/completions") {
			http.NotFound(w, r)
			return
		}
		var input struct {
			Messages []struct{ Role, Content string }
			Tools    []any
			Model    string
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			t.Error(err)
			http.Error(w, "bad request", 400)
			return
		}
		call := calls.Add(1)
		data, _ := json.Marshal(input.Messages)
		raw := string(data)
		if (call == 2) != strings.Contains(raw, "private fixture") || strings.Contains(raw, "answer key") ||
			!strings.Contains(raw, "test question") || len(input.Tools) != 0 || input.Model != agentLoopE2EModel {
			t.Errorf("wrong benchmark context on request %d", call)
		}
		answer := "incorrect"
		if call == 2 {
			answer = "answer key"
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"id":"test","model":%q,"choices":[{"index":0,"message":{"role":"assistant","content":%q},"finish_reason":"stop"}]}`, agentLoopE2EModel, answer)
	}))
	defer upstream.Close()
	base := gatewayServer(t, "HECATE_BACKEND=sqlite", "PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream.URL+"/v1", "PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel) + "/hecate/v1/teammates/personal"
	type preview struct {
		Data struct {
			Digest string `json:"preview_digest"`
			Token  string `json:"review_token"`
		}
	}
	const scope = "?scope=personal"
	const lesson = `{"action":"add","text":"private fixture","expected_revision":""`
	digest := postJSONDecode[preview](t, base+"/memory/preview"+scope, lesson+"}").Data.Digest
	postJSONDecode[preview](t, base+"/memory/confirm"+scope, lesson+fmt.Sprintf(`,"preview_digest":%q}`, digest))
	cases := fmt.Sprintf(`{"provider":"fake","model":%q,"cases":[{"question":"test question","expected":"answer key"}]`, agentLoopE2EModel)
	token := postJSONDecode[preview](t, base+"/benchmark/preview"+scope, cases+"}").Data.Token
	if token == "" || calls.Load() != 0 {
		t.Fatal("expected a non-dispatching preview")
	}
	type report struct {
		Data struct {
			Results []struct{ Without, With string }
		}
	}
	result := postJSONDecode[report](t, base+"/benchmark/run"+scope, cases+fmt.Sprintf(`,"review_token":%q}`, token)).Data.Results
	if calls.Load() != 2 || len(result) != 1 || result[0].Without != "fail" || result[0].With != "pass" {
		t.Fatalf("calls=%d, results=%+v", calls.Load(), result)
	}
}
