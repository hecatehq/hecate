//go:build e2e

package e2e

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestChatSessionApplicationLayerLifecycleE2E(t *testing.T) {
	baseURL := gatewayServer(t, "HECATE_BACKEND=sqlite")

	created := postJSONDecode[e2eChatSessionResponse](t, baseURL+"/hecate/v1/chat/sessions", `{
		"agent_id": "hecate",
		"title": "chat application layer e2e"
	}`)
	if created.Object != "chat_session" {
		t.Fatalf("created object = %q, want chat_session", created.Object)
	}
	if created.Data.ID == "" {
		t.Fatal("created session id is empty")
	}
	if created.Data.AgentID != "hecate" || created.Data.Title != "chat application layer e2e" || created.Data.Status != "idle" {
		t.Fatalf("created session = %+v, want hecate idle session with title", created.Data)
	}

	got := getJSON[e2eChatSessionResponse](t, baseURL+"/hecate/v1/chat/sessions/"+created.Data.ID)
	if got.Data.ID != created.Data.ID || got.Data.AgentID != "hecate" {
		t.Fatalf("fetched session = %+v, want created hecate session", got.Data)
	}

	req, err := http.NewRequestWithContext(context.Background(), http.MethodDelete, baseURL+"/hecate/v1/chat/sessions/"+created.Data.ID, nil)
	if err != nil {
		t.Fatalf("NewRequest DELETE chat session: %v", err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("DELETE chat session: %v", err)
	}
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("DELETE chat session status = %d, want 204; body=%s", resp.StatusCode, readBody(t, resp))
	}
	resp.Body.Close()

	req, err = http.NewRequestWithContext(context.Background(), http.MethodGet, baseURL+"/hecate/v1/chat/sessions/"+created.Data.ID, nil)
	if err != nil {
		t.Fatalf("NewRequest GET deleted chat session: %v", err)
	}
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET deleted chat session: %v", err)
	}
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("GET deleted chat session status = %d, want 404; body=%s", resp.StatusCode, readBody(t, resp))
	}
	resp.Body.Close()
}

func TestExternalAgentChatCommandUpdatesE2E(t *testing.T) {
	fake := buildFakeACPAgentTestBinary(t)
	for _, tc := range []struct{ name, delay string }{{"during_setup", "10ms"}, {"after_setup", "1500ms"}} {
		t.Run(tc.name, func(t *testing.T) {
			bin := t.TempDir()
			installFakeACPAdapterExecutable(t, bin, "grok", fake, map[string]string{
				"HECATE_FAKE_ACP_COMMANDS_DELAY": tc.delay,
			})
			base := gatewayServer(t, "HECATE_BACKEND=sqlite", "HOME="+t.TempDir(), "PATH="+bin+":/bin:/usr/bin")
			approveExternalAgentExecutable(t, base, "grok_build")
			// A stalled command callback also blocks subsequent reads of the
			// shared manager. Bound both requests independently of server shutdown.
			client := http.Client{Timeout: 5 * time.Second}
			type snapshot struct {
				Data struct {
					ID       string
					Commands []struct{ Name string } `json:"available_commands"`
				}
			}
			request := func(method, url, body string) snapshot {
				t.Helper()
				req, err := http.NewRequestWithContext(t.Context(), method, url, strings.NewReader(body))
				if err != nil {
					t.Fatal(err)
				}
				req.Header.Set("Content-Type", "application/json")
				resp, err := client.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				defer resp.Body.Close()
				if resp.StatusCode != http.StatusOK {
					t.Fatalf("%s returned %d: %s", method, resp.StatusCode, readBody(t, resp))
				}
				var result snapshot
				if err := json.NewDecoder(resp.Body).Decode(&result); err != nil || result.Data.ID == "" {
					t.Fatalf("invalid session response: %v", err)
				}
				return result
			}
			url := base + "/hecate/v1/chat/sessions"
			created := request(http.MethodPost, url, fmt.Sprintf(`{"agent_id":"grok_build","workspace":%q}`, t.TempDir()))
			deadline := time.Now().Add(5 * time.Second)
			for {
				got := request(http.MethodGet, url+"/"+created.Data.ID, "")
				commands := got.Data.Commands
				if len(commands) == 2 && commands[0].Name == "web" && commands[1].Name == "plan" {
					break
				}
				if time.Now().After(deadline) {
					t.Fatalf("commands = %+v, want web and plan", commands)
				}
				time.Sleep(25 * time.Millisecond)
			}
		})
	}
}

func TestExternalAgentChatDeleteDeletesNativeACPSessionE2E(t *testing.T) {
	fakeACP := buildFakeACPAgentTestBinary(t)
	adapterDir := t.TempDir()
	deleteFile := filepath.Join(t.TempDir(), "deleted-native-session.txt")
	installFakeACPAdapterExecutable(t, adapterDir, "codex-acp-adapter", fakeACP, map[string]string{
		"HECATE_FAKE_ACP_DELETE_FILE": deleteFile,
	})

	baseURL := gatewayServer(t,
		"HECATE_BACKEND=sqlite",
		"HECATE_AGENT_ADAPTER_TEST_PROCESS_OVERRIDES=codex",
		"HOME="+t.TempDir(),
		"PATH="+adapterDir+string(os.PathListSeparator)+os.Getenv("PATH"),
	)
	approveExternalAgentExecutable(t, baseURL, "codex")
	workspace := t.TempDir()
	created := postJSONDecode[e2eChatSessionResponse](t, baseURL+"/hecate/v1/chat/sessions", fmt.Sprintf(`{
		"agent_id": "codex",
		"workspace": %q,
		"title": "external delete e2e"
	}`, workspace))
	if created.Data.NativeSessionID == "" {
		t.Fatalf("created external session native id is empty: %+v", created.Data)
	}

	req, err := http.NewRequestWithContext(context.Background(), http.MethodDelete, baseURL+"/hecate/v1/chat/sessions/"+created.Data.ID, nil)
	if err != nil {
		t.Fatalf("NewRequest DELETE external chat session: %v", err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("DELETE external chat session: %v", err)
	}
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("DELETE external chat session status = %d, want 204; body=%s", resp.StatusCode, readBody(t, resp))
	}
	resp.Body.Close()

	got, err := os.ReadFile(deleteFile)
	if err != nil {
		t.Fatalf("read fake ACP delete file: %v", err)
	}
	if strings.TrimSpace(string(got)) != created.Data.NativeSessionID {
		t.Fatalf("native session deleted = %q, want %q", strings.TrimSpace(string(got)), created.Data.NativeSessionID)
	}

	req, err = http.NewRequestWithContext(context.Background(), http.MethodGet, baseURL+"/hecate/v1/chat/sessions/"+created.Data.ID, nil)
	if err != nil {
		t.Fatalf("NewRequest GET deleted external chat session: %v", err)
	}
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET deleted external chat session: %v", err)
	}
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("GET deleted external chat session status = %d, want 404; body=%s", resp.StatusCode, readBody(t, resp))
	}
	resp.Body.Close()
}

func TestExternalAgentChatTurnSurvivesDisconnectAndKeyedReplayE2E(t *testing.T) {
	fakeACP := buildFakeACPAgentTestBinary(t)
	adapterDir := t.TempDir()
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions.txt")
	releaseFile := filepath.Join(t.TempDir(), "release-prompt")
	installFakeACPAdapterExecutable(t, adapterDir, "codex-acp-adapter", fakeACP, map[string]string{
		"HECATE_FAKE_ACP_PROMPT_RELEASE_FILE":    releaseFile,
		"HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE": promptSessions,
	})

	baseURL := gatewayServer(t,
		"HECATE_BACKEND=sqlite",
		"HECATE_AGENT_ADAPTER_TEST_PROCESS_OVERRIDES=codex",
		"HOME="+t.TempDir(),
		"PATH="+adapterDir+string(os.PathListSeparator)+os.Getenv("PATH"),
	)
	approveExternalAgentExecutable(t, baseURL, "codex")
	created := postJSONDecode[e2eChatSessionResponse](t, baseURL+"/hecate/v1/chat/sessions", fmt.Sprintf(`{
		"agent_id": "codex",
		"workspace": %q,
		"title": "external disconnect e2e"
	}`, t.TempDir()))
	if created.Data.AgentInfo.ProtocolVersion != 1 {
		t.Fatalf("process override negotiated version = %d, want 1", created.Data.AgentInfo.ProtocolVersion)
	}

	messageURL := baseURL + "/hecate/v1/chat/sessions/" + created.Data.ID + "/messages"
	messageBody := `{
		"content": "survive disconnect",
		"execution_mode": "external_agent",
		"client_request_id": "external-disconnect-e2e"
	}`
	requestCtx, disconnect := context.WithCancel(context.Background())
	t.Cleanup(func() {
		disconnect()
		_ = os.WriteFile(releaseFile, []byte("cleanup"), 0o600)
	})
	request, err := http.NewRequestWithContext(requestCtx, http.MethodPost, messageURL, strings.NewReader(messageBody))
	if err != nil {
		t.Fatalf("NewRequest external agent message: %v", err)
	}
	request.Header.Set("Content-Type", "application/json")
	requestDone := make(chan error, 1)
	go func() {
		resp, err := http.DefaultClient.Do(request)
		if resp != nil {
			resp.Body.Close()
		}
		requestDone <- err
	}()

	waitForFileLineCount(t, promptSessions, 1)
	disconnect()
	select {
	case err := <-requestDone:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("disconnected message request error = %v, want context cancellation", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("message client did not observe its disconnect")
	}

	replay := postJSONDecode[e2eChatSessionResponse](t, messageURL, messageBody)
	if replay.MessageRequest == nil || !replay.MessageRequest.Replay || replay.MessageRequest.CommittedMessageID == "" {
		t.Fatalf("keyed replay metadata = %+v, want committed replay", replay.MessageRequest)
	}
	if len(replay.Data.Messages) != 2 || replay.Data.Messages[1].Role != "assistant" || replay.Data.Messages[1].Status != "running" {
		t.Fatalf("keyed replay transcript = %+v, want one user and one running assistant", replay.Data.Messages)
	}
	if got := readFileLines(t, promptSessions); len(got) != 1 {
		t.Fatalf("fake ACP prompt dispatches = %d (%v), want exactly one", len(got), got)
	}

	if err := os.WriteFile(releaseFile, []byte("continue"), 0o600); err != nil {
		t.Fatalf("release fake ACP prompt: %v", err)
	}
	settled := waitForExternalAgentChatCompletion(t, baseURL, created.Data.ID)
	if settled.Data.TurnsUsed != 1 || len(settled.Data.Messages) != 2 {
		t.Fatalf("settled session turns=%d messages=%+v, want one completed turn", settled.Data.TurnsUsed, settled.Data.Messages)
	}
	assistant := settled.Data.Messages[1]
	if settled.Data.AgentInfo.ProtocolVersion != 1 || assistant.AgentInfo.ProtocolVersion != 1 {
		t.Fatalf("stored protocol versions: session=%d assistant=%d, want 1", settled.Data.AgentInfo.ProtocolVersion, assistant.AgentInfo.ProtocolVersion)
	}
	if assistant.Role != "assistant" || assistant.Status != "completed" || assistant.Content != "turn 1: survive disconnect" || assistant.CompletedAt == "" {
		t.Fatalf("settled assistant = %+v, want completed fake ACP response", assistant)
	}
	if got := readFileLines(t, promptSessions); len(got) != 1 {
		t.Fatalf("fake ACP prompt dispatches after settlement = %d (%v), want exactly one", len(got), got)
	}
}

func approveExternalAgentExecutable(t *testing.T, baseURL, adapterID string) {
	t.Helper()
	catalog := getJSON[e2eAgentAdapterList](t, baseURL+"/hecate/v1/agent-adapters")
	adapter := findE2EAdapter(t, catalog.Data, adapterID)
	if adapter.ExecutableTrust == nil || adapter.ExecutableTrust.State != "unapproved" || adapter.ExecutableTrust.Current == nil {
		t.Fatalf("%s executable trust = %+v, want measured unapproved identity", adapterID, adapter.ExecutableTrust)
	}
	token := adapter.ExecutableTrust.Current.IdentityToken
	if token == "" {
		t.Fatalf("%s executable identity token is empty", adapterID)
	}
	approveExternalAgentIdentity(t, baseURL, adapterID, token)
}

func approveExternalAgentIdentity(t *testing.T, baseURL, adapterID, token string) {
	t.Helper()
	url := baseURL + "/hecate/v1/agent-adapters/" + adapterID + "/executable-trust"
	body := fmt.Sprintf(`{"expected_identity":%q}`, token)
	request, err := http.NewRequestWithContext(context.Background(), http.MethodPut, url, strings.NewReader(body))
	if err != nil {
		t.Fatalf("NewRequest approve %s executable: %v", adapterID, err)
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("PUT %s: %v", url, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("PUT %s: HTTP %d — body: %s", url, response.StatusCode, readBody(t, response))
	}
	var approved struct {
		Data e2eAgentAdapterExecutableTrust `json:"data"`
	}
	if err := json.NewDecoder(response.Body).Decode(&approved); err != nil {
		t.Fatalf("decode executable approval: %v", err)
	}
	if approved.Data.State != "approved" || approved.Data.Current == nil || approved.Data.Approved == nil ||
		approved.Data.Current.IdentityToken != token || approved.Data.Approved.IdentityToken != token {
		t.Fatalf("%s executable approval = %+v, want approved reviewed identity", adapterID, approved.Data)
	}
}

func buildFakeACPAgentTestBinary(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "fake-acp-agent.test")
	cmd := exec.Command("go", "test", "-c", "-o", bin, "./internal/agentadapters")
	cmd.Dir = moduleRootDir()
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("build fake ACP agent test binary: %v\n%s", err, out)
	}
	return bin
}

func installFakeACPAdapterExecutable(t *testing.T, dir, name, testBinary string, env map[string]string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir fake adapter dir: %v", err)
	}
	exe := filepath.Join(dir, name)
	var b strings.Builder
	b.WriteString("#!/bin/sh\n")
	b.WriteString("HECATE_FAKE_ACP_AGENT=1")
	for key, value := range env {
		b.WriteString(" ")
		b.WriteString(key)
		b.WriteString("=")
		b.WriteString(shellQuote(value))
	}
	b.WriteString(" exec ")
	b.WriteString(shellQuote(testBinary))
	b.WriteString(" -test.run '^TestFakeACPAgentProcess$'\n")
	if err := os.WriteFile(exe, []byte(b.String()), 0o755); err != nil {
		t.Fatalf("write fake adapter executable: %v", err)
	}
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\\''") + "'"
}

func waitForFileLineCount(t *testing.T, path string, want int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		lines, err := fileLines(path)
		if err == nil && len(lines) >= want {
			return
		}
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("read %s: %v", path, err)
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %d lines in %s; got %d", want, path, len(lines))
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func readFileLines(t *testing.T, path string) []string {
	t.Helper()
	lines, err := fileLines(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return lines
}

func fileLines(path string) ([]string, error) {
	body, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return nil, nil
	}
	return strings.Split(trimmed, "\n"), nil
}

func waitForExternalAgentChatCompletion(t *testing.T, baseURL, sessionID string) e2eChatSessionResponse {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		session := getJSON[e2eChatSessionResponse](t, baseURL+"/hecate/v1/chat/sessions/"+sessionID)
		if len(session.Data.Messages) == 2 &&
			session.Data.Messages[1].Status == "completed" &&
			session.Data.TurnsUsed == 1 {
			return session
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for external agent session %q to complete; last session=%+v", sessionID, session.Data)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

type e2eChatSessionResponse struct {
	Object         string                         `json:"object"`
	Data           e2eChatSessionItem             `json:"data"`
	MessageRequest *e2eChatMessageRequestResponse `json:"message_request,omitempty"`
}

type e2eChatAgentInfo struct {
	ProtocolVersion int `json:"protocol_version"`
}

type e2eChatSessionItem struct {
	ID              string               `json:"id"`
	Title           string               `json:"title"`
	AgentID         string               `json:"agent_id"`
	Status          string               `json:"status"`
	NativeSessionID string               `json:"native_session_id"`
	AgentInfo       e2eChatAgentInfo     `json:"agent_info"`
	TurnsUsed       int                  `json:"turns_used"`
	Messages        []e2eChatMessageItem `json:"messages"`
}

type e2eChatMessageItem struct {
	AgentInfo   e2eChatAgentInfo `json:"agent_info"`
	Role        string           `json:"role"`
	Content     string           `json:"content"`
	Status      string           `json:"status"`
	CompletedAt string           `json:"completed_at"`
}

type e2eChatMessageRequestResponse struct {
	Replay             bool   `json:"replay"`
	CommittedMessageID string `json:"committed_message_id"`
}
