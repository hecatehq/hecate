//go:build e2e

package e2e

import (
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
)

// Seed the released schema, not the current store's migrations. A fresh
// database with legacy-looking messages would miss upgrade failures.
func seedV090Chats(t *testing.T, path, workspace string) {
	t.Helper()
	schema, err := os.ReadFile("testdata/v0.9.0-chat.sql")
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(string(schema)); err != nil {
		t.Fatal(err)
	}

	const stamp = "2026-07-12T10:00:00Z"
	for _, row := range []struct{ id, agent, mode, text string }{
		{"native-old", "hecate", "hecate_task", "old private transcript"},
		{"retired-old", "cursor_agent", "external_agent", "retired private transcript"},
	} {
		if _, err := db.Exec(`INSERT INTO hecate_chat_sessions
    (id, title, agent_id, workspace, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'completed', ?, ?)`, row.id, row.id, row.agent, workspace, stamp, stamp); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`INSERT INTO hecate_chat_messages
    (id, session_id, sequence, role, content, agent_id, agent_name, status, exit_code, cost_mode,
    workspace, diff_stat, diff, created_at, tools_enabled, execution_mode)
    VALUES (?, ?, 1, 'assistant', ?, ?, ?, 'completed', 0, '', ?, '', '', ?, 0, ?)`,
			row.id+"-reply", row.id, row.text, row.agent, row.agent, workspace, stamp, row.mode); err != nil {
			t.Fatal(err)
		}
	}
}

type upgradeSession struct {
	ID, Workspace, Status string
	AgentID               string               `json:"agent_id"`
	Teammate              *struct{ ID string } `json:"teammate"`
	Messages              []struct {
		Content string
		Tools   *bool `json:"tools_enabled"`
	}
}
type upgradeResponse struct{ Data upgradeSession }

// Verify the visible history as well as what a retired agent must not reopen.
func checkV090Chats(t *testing.T, sessions, workspace string) {
	t.Helper()
	list := getJSON[struct {
		Data     []upgradeSession
		Unlisted []string `json:"unlisted_session_ids"`
	}](t, sessions)
	if !slices.Equal(list.Unlisted, []string{"retired-old"}) ||
		!slices.ContainsFunc(list.Data, func(s upgradeSession) bool { return s.ID == "native-old" }) ||
		slices.ContainsFunc(list.Data, func(s upgradeSession) bool { return s.ID == "retired-old" }) {
		t.Fatal("unexpected visibility for upgraded chats")
	}
	old := getJSON[upgradeResponse](t, sessions+"/native-old").Data
	if old.AgentID != "hecate" || old.Teammate != nil || old.Workspace != workspace || len(old.Messages) != 1 ||
		old.Messages[0].Content != "old private transcript" || old.Messages[0].Tools == nil || *old.Messages[0].Tools {
		t.Fatalf("history changed: %+v", old)
	}
	for _, resp := range []*http.Response{
		getWithHeaders(t, sessions+"/retired-old", nil),
		postJSON(t, sessions+"/retired-old/messages", `{"content":"do not dispatch"}`, nil),
	} {
		body := readBody(t, resp)
		if resp.StatusCode != http.StatusGone || strings.Contains(body, "retired private transcript") {
			t.Fatalf("retired chat: HTTP %d: %s", resp.StatusCode, body)
		}
	}
}

func TestChatUpgradeFromV090SQLite(t *testing.T) {
	dir := t.TempDir()
	path, workspace := filepath.Join(dir, "hecate.db"), t.TempDir()
	seedV090Chats(t, path, workspace)
	upstream, captured := fakeChatBrowserUpstream(t, nil)
	start := func(t *testing.T) string {
		t.Helper()
		return gatewayServer(t, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH="+path,
			"PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream,
			"PROVIDER_FAKE_MODELS="+agentLoopE2EModel) + "/hecate/v1"
	}
	var teammate upgradeSession
	if !t.Run("upgrade and start new work", func(t *testing.T) {
		api := start(t)
		sessions := api + "/chat/sessions"
		checkV090Chats(t, sessions, workspace)
		probe := postJSONDecode[e2eModelToolProbeResponse](t, api+"/model-capabilities/tool-probes", fmt.Sprintf(`{"provider":"fake","model":%q}`, agentLoopE2EModel))
		if probe.Data.Verification == nil || probe.Data.Verification.Status != "supported" {
			t.Fatal("tool probe failed")
		}
		newChat := postJSONDecode[upgradeResponse](t, sessions, fmt.Sprintf(`{"provider":"fake","model":%q,"teammate_id":"personal"}`, agentLoopE2EModel)).Data
		teammate = postJSONDecode[upgradeResponse](t, sessions+"/"+newChat.ID+"/messages", `{"content":"review the new checklist"}`).Data
		if teammate.Status != "completed" || teammate.Teammate == nil || teammate.Teammate.ID != "personal" ||
			teammate.Workspace == "" || teammate.Workspace == workspace {
			t.Fatal("new teammate work was not isolated from legacy chats")
		}
	}) {
		return
	}

	if !t.Run("restart", func(t *testing.T) {
		sessions := start(t) + "/chat/sessions"
		checkV090Chats(t, sessions, workspace)
		saved := getJSON[upgradeResponse](t, sessions+"/"+teammate.ID).Data
		if saved.Teammate == nil || saved.Teammate.ID != "personal" || saved.Workspace != teammate.Workspace || len(saved.Messages) != 2 || saved.Messages[0].Content != "review the new checklist" {
			t.Fatal("teammate session did not survive second boot")
		}
	}) {
		return
	}
	// Both gateways have stopped. Check all requests, including startup activity.
	captured.mu.Lock()
	requests := slices.Clone(captured.bodies)
	captured.mu.Unlock()
	turns := 0
	for _, body := range requests {
		prompt := e2eProjectLaunchJSON(t, body)
		if strings.Contains(prompt, "private transcript") {
			t.Fatal("legacy history reached the provider")
		}
		if !requestAdvertisedTool(body, "hecate_capability_probe") {
			turns++
			if !strings.Contains(prompt, "review the new checklist") {
				t.Fatal("unexpected model work during the upgrade")
			}
		}
	}
	if turns != 1 {
		t.Fatalf("got %d model calls across both boots, want one", turns)
	}

	// Gone must not mean the migration silently deleted or reassigned history.
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var content string
	err = db.QueryRow(`SELECT m.content FROM hecate_chat_messages m JOIN hecate_chat_sessions s ON s.id=m.session_id
 WHERE s.id='retired-old' AND m.id='retired-old-reply' AND s.agent_id='cursor_agent' AND m.agent_id=s.agent_id`).Scan(&content)
	if err != nil || content != "retired private transcript" {
		t.Fatalf("retired history not preserved: %v", err)
	}
}
