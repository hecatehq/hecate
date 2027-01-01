//go:build e2e

package e2e

import (
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func parallelWorkRoot(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	path := filepath.Join(root, "shared.txt")
	if err := os.WriteFile(path, []byte("original\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"init"}, {"add", "."}, {"-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "fixture"}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = root
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
	}
	return root
}

func parallelWorkOrders(t *testing.T, api, root string) (path, body string) {
	t.Helper()
	postJSONDecodeStatus[e2eAgentPresetResponse](t, api+"/agent-presets", `{"id":"parallel","name":"Parallel","surface":"hecate_task","tools_enabled":true,"writes_allowed":true,"approval_policy":"require"}`, 201)
	project := postJSONDecodeStatus[e2eProjectResponse](t, api+"/projects", fmt.Sprintf(`{"name":"Release","roots":[{"id":"git","path":%q,"active":true,"kind":"git"}]}`, root), 201).Data.ID
	var orders []string
	for _, name := range []string{"Athena", "Nyx"} {
		id, rev := addProjectRosterMember(t, api, project, name)
		orders = append(orders, fmt.Sprintf(`{"teammate_id":%q,"expected_membership_revision":%q,"agent_preset_id":"parallel","title":%q,"prompt":"Try %s","budget_micros_usd":5000000}`, id, rev, name, name))
	}
	path = "/projects/" + project + "/parallel-work"
	body = fmt.Sprintf(`{"source_root":%q,"requested_provider":"fake","requested_model":%q,"members":[%s]}`, root, agentLoopE2EModel, strings.Join(orders, ","))
	return path, body
}

func reviewParallelWork(t *testing.T, base, body string) string {
	t.Helper()
	review := postJSONDecode[struct {
		Data struct {
			Digest string `json:"review_digest"`
		}
	}](t, base+"/preflight", body).Data
	return strings.TrimSuffix(body, "}") + fmt.Sprintf(`,"review_digest":%q}`, review.Digest)
}

type e2eParallelStart struct {
	Data struct {
		Tasks []struct {
			Task string `json:"task_id"`
			Run  string `json:"run_id"`
		}
	}
}

func TestParallelWorkConfirmationSQLiteRestart(t *testing.T) {
	dir, root := t.TempDir(), parallelWorkRoot(t)
	upstream, captured := fakeChatBrowserUpstream(t, nil)
	start := func(t *testing.T) string {
		t.Helper()
		return gatewayServer(t, "HECATE_BACKEND=sqlite", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH="+filepath.Join(dir, "pair.db"),
			"HECATE_TASK_APPROVAL_POLICIES=", "PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream,
			"PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel)
	}
	var path, used, pending string
	launch := func(t *testing.T, host, confirmation string) {
		t.Helper()
		pair := postJSONDecodeStatus[e2eParallelStart](t, host+"/hecate/v1"+path, confirmation, http.StatusCreated).Data
		if len(pair.Tasks) != 2 {
			t.Fatalf("unexpected launch: %+v", pair)
		}
		for _, row := range pair.Tasks {
			if run := waitForE2ETaskRunTerminal(t, host, row.Task, row.Run, 15*time.Second); run.Status != "completed" {
				t.Fatalf("paired Run: %+v", run)
			}
		}
	}
	if !t.Run("launch and review again", func(t *testing.T) {
		host := start(t)
		api := host + "/hecate/v1"
		var body string
		path, body = parallelWorkOrders(t, api, root)
		used = reviewParallelWork(t, api+path, body)
		launch(t, host, used)
		pending = reviewParallelWork(t, api+path, body)
	}) {
		return
	}
	t.Run("only the unspent review survives restart", func(t *testing.T) {
		host := start(t)
		api := host + "/hecate/v1"
		postJSONDecodeStatus[struct{}](t, api+path, used, http.StatusConflict)
		check := func(want int) {
			t.Helper()
			tasks := getJSON[struct{ Data []struct{ ID string } }](t, api+"/tasks").Data
			if calls := len(capturedBodies(captured)); len(tasks) != want || calls != want {
				t.Fatalf("got %d Tasks and %d model calls, want %d each", len(tasks), calls, want)
			}
		}
		check(2)
		launch(t, host, pending)
		check(4)
	})
}

func TestParallelWorkIsolatedEdits(t *testing.T) {
	root := parallelWorkRoot(t)
	path := filepath.Join(root, "shared.txt")
	// Each first model request must arrive before either may write. Serial
	// execution against a shared workspace would deadlock at this barrier.
	both := make(chan struct{})
	upstream, _ := scriptedTaskUpstream(t, func(i int) e2eBrowserCall {
		if i >= 2 {
			return e2eBrowserCall{}
		}
		if i == 1 {
			close(both)
		}
		select {
		case <-both:
		case <-time.After(15 * time.Second):
			t.Error("parallel Tasks did not overlap")
		}
		return e2eBrowserCall{"file_write", fmt.Sprintf(`{"path":"shared.txt","content":"independent-%d"}`, i)}
	})
	host := gatewayServer(t, "HECATE_BACKEND=sqlite", "HECATE_TASK_QUEUE_WORKERS=2", "HECATE_TASK_APPROVAL_POLICIES=",
		"PROVIDER_FAKE_API_KEY=dummy", "PROVIDER_FAKE_BASE_URL="+upstream, "PROVIDER_FAKE_KIND=local", "PROVIDER_FAKE_MODELS="+agentLoopE2EModel)
	api := host + "/hecate/v1"
	route, body := parallelWorkOrders(t, api, root)
	confirmation := reviewParallelWork(t, api+route, body)
	start := postJSONDecodeStatus[e2eParallelStart](t, api+route, confirmation, http.StatusCreated).Data
	if len(start.Tasks) != 2 {
		t.Fatalf("unexpected launch: %+v", start)
	}
	patches := map[string]bool{}
	for i, row := range start.Tasks {
		pending := waitForE2ETaskRunStatus(t, host, row.Task, row.Run, "awaiting_approval", 15*time.Second)
		approvals := getJSON[e2eTaskApprovalsResponse](t, api+"/tasks/"+row.Task+"/approvals")
		if len(approvals.Data) != 1 || approvals.Data[0].Status != "pending" || pending.WorkspacePath == "" {
			t.Fatalf("expected one pending approval in a private checkout: %+v %+v", approvals, pending)
		}
		if data, err := os.ReadFile(filepath.Join(pending.WorkspacePath, "shared.txt")); err != nil || string(data) != "original\n" {
			t.Fatalf("checkout was edited before approval: %q, %v", data, err)
		}
		postJSONDecode[e2eTaskApprovalResponse](t, api+"/tasks/"+row.Task+"/approvals/"+approvals.Data[0].ID+"/resolve", `{"decision":"approve"}`)
		run := waitForE2ETaskRunTerminal(t, host, row.Task, row.Run, 30*time.Second)
		if run.Status != "completed" || run.WorkspacePath != pending.WorkspacePath {
			t.Fatalf("expected completed, got %+v", run)
		}
		patch := getJSON[struct{ Data struct{ Diff string } }](t, api+"/tasks/"+row.Task+"/runs/"+row.Run+"/parallel-patch").Data.Diff
		if patches[patch] || !strings.Contains(patch, "-original") || !strings.Contains(patch, "+independent-") {
			t.Fatalf("expected two distinct patches from original: %q", patch)
		}
		patches[patch] = true
		check := exec.Command("git", "apply", "--check", "-")
		check.Dir = root
		check.Stdin = strings.NewReader(patch)
		if out, err := check.CombinedOutput(); err != nil {
			t.Fatalf("patch check: %v: %s", err, out)
		}
		if i == 0 {
			url := api + "/tasks/" + row.Task + "/runs/" + row.Run
			next := postJSONDecode[e2eTaskRunResponse](t, url+"/continue", `{"prompt":"Check the base again."}`).Data
			finished := waitForE2ETaskRunTerminal(t, host, row.Task, next.ID, 15*time.Second)
			if finished.Status != "completed" || next.WorkspacePath == run.WorkspacePath {
				t.Fatalf("expected a fresh continuation: %+v", finished)
			}
			if data, err := os.ReadFile(filepath.Join(next.WorkspacePath, "shared.txt")); err != nil || string(data) != "original\n" {
				t.Fatalf("continuation did not use the pinned commit: %q, %v", data, err)
			}
			if after := getJSON[struct{ Data struct{ Diff string } }](t, url+"/parallel-patch").Data.Diff; after != patch {
				t.Fatal("continuation changed the prior Run's patch")
			}
		}
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "original\n" {
		t.Fatalf("source changed: %q, %v", data, err)
	}
	if err := exec.Command("git", "-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "advance HEAD").Run(); err != nil {
		t.Fatal(err)
	}
	peer := start.Tasks[1]
	res := postJSON(t, api+"/tasks/"+peer.Task+"/runs/"+peer.Run+"/continue", `{"prompt":"Try a stale base."}`, nil)
	defer res.Body.Close()
	if res.StatusCode != 409 {
		t.Fatalf("expected stale base conflict, got %d: %s", res.StatusCode, readBody(t, res))
	}
}
