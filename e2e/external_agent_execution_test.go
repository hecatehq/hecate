//go:build e2e

package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Only the final vendor CLI is scripted. Hecate discovers the executable,
// checks its identity and uses the production embedded ACP adapter.
func TestExternalAgentEmbeddedExecutionE2E(t *testing.T) {
	provider := buildFakeACPAgentTestBinary(t)
	for _, tc := range []struct{ id, command string }{
		{"claude_code", "claude"},
		{"codex", "codex"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			bin, home := t.TempDir(), t.TempDir()
			path := filepath.Join(bin, tc.command)
			if runtime.GOOS == "windows" {
				path += ".exe"
			}
			if err := os.Link(provider, path); err != nil {
				t.Fatal(err)
			}
			// The agentadapters test binary recognizes its vendor persona by
			// this sidecar (see embedded_adapter_integration_test.go).
			prompt := filepath.Join(home, "prompt")
			calls := filepath.Join(home, "calls")
			config, err := json.Marshal(map[string]any{
				"command": tc.command, "authStatus": "authenticated",
				"output": agentFileToken, "expectedFiles": map[string]string{"input.txt": agentFileToken},
				"capture": prompt, "argsCapture": calls,
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path+".hecate-provider.json", config, 0600); err != nil {
				t.Fatal(err)
			}
			base := gatewayServerWithEnv(t, nil, "HECATE_BACKEND=sqlite",
				"PATH="+bin, "HOME="+home, "USERPROFILE="+home,
				"TMPDIR="+home, "TMP="+home, "TEMP="+home,
				"HECATE_EMBEDDED_TEST_SECRET=must-not-be-inherited")
			identity := externalAgentIdentity(t, base, tc.id, path)
			create := fmt.Sprintf(`{"agent_id":%q,"workspace":%q}`, tc.id, t.TempDir())
			rejected := postJSONDecodeStatus[struct{ Error struct{ Type string } }](
				t, base+"/hecate/v1/chat/sessions", create, http.StatusConflict)
			if rejected.Error.Type != "agent_adapter.executable_trust_required" {
				t.Fatalf("unexpected refusal: %q", rejected.Error.Type)
			}
			if _, err := os.Stat(calls); !os.IsNotExist(err) {
				t.Fatal("vendor prompt dispatched before executable approval")
			}
			approveExternalAgentIdentity(t, base, tc.id, identity)
			staged := ""
			exerciseExternalAgent(t, base, create, func(turn int) {
				if len(readFileLines(t, calls)) != turn {
					t.Fatalf("expected exactly %d provider invocations", turn)
				}
				raw, err := os.ReadFile(prompt)
				if err != nil {
					t.Fatal(err)
				}
				text := string(raw)
				if turn == 2 {
					for _, want := range []string{agentFileQuestion, agentFileToken, agentFollowUp} {
						if !strings.Contains(text, want) {
							t.Fatal("follow-up lost the original exchange or the new prompt")
						}
					}
					if strings.Contains(text, staged) || strings.Contains(text, "resource_link") || strings.Contains(text, "file://") {
						t.Fatal("follow-up replayed a private file reference")
					}
					return
				}
				if !strings.Contains(text, agentFileQuestion) || strings.Contains(text, agentFileToken) {
					t.Fatal("prompt was missing or included the file body")
				}
				for _, line := range strings.Split(text, "\n") {
					var file struct{ Kind, Name, Path string }
					if json.Unmarshal([]byte(line), &file) == nil && file.Kind == "resource_link" && file.Name == "input.txt" {
						staged = file.Path
					}
				}
				if !filepath.IsAbs(staged) {
					t.Fatal("missing staged text-file input")
				}
				if _, err := os.Stat(staged); !os.IsNotExist(err) {
					t.Fatal("private file still present after completed turn")
				}
			})
		})
	}
}

func externalAgentIdentity(t *testing.T, base, id, path string) string {
	t.Helper()
	catalog := getJSON[e2eAgentAdapterList](t, base+"/hecate/v1/agent-adapters")
	app := findE2EAdapter(t, catalog.Data, id)
	if app.Path != path || app.ExecutableTrust == nil || app.ExecutableTrust.State != "unapproved" ||
		app.ExecutableTrust.Current == nil || app.ExecutableTrust.Current.IdentityToken == "" {
		t.Fatal("expected the selected executable to be discovered and awaiting approval")
	}
	return app.ExecutableTrust.Current.IdentityToken
}

const (
	agentFileToken    = "HECATE_FILE_76294"
	agentFileQuestion = "Read the attached input.txt. Reply only with the token it contains."
	agentFollowUp     = "Repeat your previous answer exactly. Do not use any tools."
)

func exerciseExternalAgent(t *testing.T, base, create string, check func(turn int)) {
	t.Helper()
	endpoint := base + "/hecate/v1/chat/sessions"
	session := postJSONDecode[e2eChatSessionResponse](t, endpoint, create).Data
	if session.ID == "" || session.NativeSessionID == "" {
		t.Fatal("no prepared native session")
	}
	endpoint += "/" + session.ID
	file, _ := e2eUploadChatAttachmentType(t, base, session.ID, "input.txt", "text/plain", []byte(agentFileToken))
	for i, body := range []string{
		fmt.Sprintf(`{"execution_mode":"external_agent","content":%q,"attachment_ids":[%q]}`, agentFileQuestion, file.Data.ID),
		fmt.Sprintf(`{"execution_mode":"external_agent","content":%q}`, agentFollowUp),
	} {
		turn := i + 1
		postJSONDecode[e2eChatSessionResponse](t, endpoint+"/messages", body)
		saved := getJSON[e2eChatSessionResponse](t, endpoint).Data
		if saved.NativeSessionID != session.NativeSessionID || saved.TurnsUsed != turn || len(saved.Messages) != turn*2 {
			t.Fatalf("turn %d did not use the prepared session and save exactly one exchange", turn)
		}
		reply := saved.Messages[turn*2-1]
		if reply.Status != "completed" || reply.Role != "assistant" || strings.TrimSpace(reply.Content) != agentFileToken {
			t.Fatalf("turn %d: unexpected assistant response (status %q)", turn, reply.Status)
		}
		if check != nil {
			check(turn)
		}
	}
}
