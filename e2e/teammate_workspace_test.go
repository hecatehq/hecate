//go:build e2e

package e2e

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

func TestTeammateWorkspaceSQLiteRestart(t *testing.T) {
	dir := t.TempDir()
	upstream, captured := scriptedTaskUpstream(t, func(index int) e2eBrowserCall {
		switch index {
		case 0:
			return e2eBrowserCall{"file_write", `{"path":"outline.txt","content":"shared-outline-914"}`}
		case 2:
			return e2eBrowserCall{"read_file", `{"path":"outline.txt"}`}
		}
		return e2eBrowserCall{}
	})
	start := func(t *testing.T) string {
		t.Helper()
		// Each child gets a fresh temporary filesystem. Go removes the first
		// after the write subtest exits, as when replacing a Docker container.
		temp := t.TempDir()
		base := gatewayServer(t, "TMPDIR="+temp, "TMP="+temp, "TEMP="+temp, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH="+filepath.Join(dir, "workspace.db"),
			"HECATE_TASK_APPROVAL_POLICIES=", "PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream,
			"PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel) + "/hecate/v1"
		probe := postJSONDecode[e2eModelToolProbeResponse](t, base+"/model-capabilities/tool-probes", fmt.Sprintf(`{"provider":"fake","model":%q}`, agentLoopE2EModel))
		if probe.Data.Verification == nil || probe.Data.Verification.Status != "supported" {
			t.Fatal("tool probe failed")
		}
		return base + "/chat/sessions"
	}
	type response struct {
		Data struct {
			ID, Status, Workspace string
			Run                   string `json:"latest_run_id"`
			Task                  string `json:"task_id"`
		}
	}
	create := fmt.Sprintf(`{"provider":"fake","model":%q,"teammate_id":"personal"`, agentLoopE2EModel)
	var first, second response
	if !t.Run("write and link", func(t *testing.T) {
		path := start(t)
		chat := postJSONDecode[response](t, path, create+"}")
		first = postJSONDecode[response](t, path+"/"+chat.Data.ID+"/messages", `{"content":"write private draft 417"}`)
		second = postJSONDecode[response](t, path, create+fmt.Sprintf(`,"workspace_from":{"session_id":%q,"run_id":%q}}`, chat.Data.ID, first.Data.Run))
		if first.Data.Status != "completed" || second.Data.Workspace == "" || second.Data.Workspace != first.Data.Workspace || second.Data.Task != "" {
			t.Fatal("expected a linked workspace without a second task")
		}
	}) {
		return
	}
	t.Run("read after restart", func(t *testing.T) {
		path := start(t)
		got := postJSONDecode[response](t, path+"/"+second.Data.ID+"/messages", `{"content":"read the outline"}`)
		if got.Data.Workspace != first.Data.Workspace || got.Data.Task == first.Data.Task || got.Data.Status != "completed" ||
			!requestHasToolResult(captured.lastBody(), "call-read_file", "shared-outline-914") ||
			strings.Contains(e2eProjectLaunchJSON(t, captured.lastBody()), "private draft 417") {
			t.Fatal("new conversation did not recover just the managed files")
		}
	})
}
