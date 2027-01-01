package api

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestParallelWorkAdmission(t *testing.T) {
	t.Parallel()
	h, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	c := newAPITestClient(t, server)
	root := initProjectRootDiscoveryRepo(t)
	project := mustRequestJSONStatus[ProjectResponse](c, 201, "POST", "/hecate/v1/projects", projectJourneyJSON(t, map[string]any{
		"name": "Parallel", "roots": []map[string]any{{"id": "root", "path": root, "kind": "git", "active": true}},
	})).Data
	path := "/hecate/v1/projects/" + project.ID
	a := addAssignmentTeammate(t, c, path, "", "Athena")
	b := addAssignmentTeammate(t, c, path, "", "Nyx")
	launch := path + "/parallel-work"
	preflight := launch + "/preflight"
	body := projectJourneyJSON(t, map[string]any{"source_root": root, "members": []map[string]any{
		{"teammate_id": a.TeammateID, "expected_membership_revision": a.MembershipRevision, "title": "Tests", "prompt": "Add tests", "agent_preset_id": "implementation", "budget_micros_usd": 100000},
		{"teammate_id": b.TeammateID, "expected_membership_revision": b.MembershipRevision, "title": "Docs", "prompt": "Edit docs", "agent_preset_id": "review_qa", "budget_micros_usd": 200000},
	}})
	preview := mustRequestJSON[teammateEnvelope[parallelWorkPreview]](c, "POST", preflight, body).Data
	if preview.ReviewDigest == "" || preview.QueueWorkers != 1 || preview.Tasks[0].ID != "" || preview.Tasks[0].ParallelBaseCommit == "" ||
		preview.Tasks[0].ParallelBaseCommit != preview.Tasks[1].ParallelBaseCommit || preview.Tasks[0].SandboxReadOnly || !preview.Tasks[1].SandboxReadOnly {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	c.mustRequestStatus(400, "POST", launch, body)
	c.mustRequestStatus(409, "POST", preflight, strings.Replace(body, b.MembershipRevision, "old", 1))
	for _, invalid := range []string{
		strings.Replace(strings.Replace(body, b.TeammateID, a.TeammateID, 1), b.MembershipRevision, a.MembershipRevision, 1),
		strings.Replace(body, "Edit docs", " Add tests ", 1),
		strings.Replace(body, "200000", "0", 1),
		strings.Replace(body, "200000", `200000,"budget_micros_usd":1500`, 1),
		strings.Replace(body, "review_qa", "", 1),
		strings.Replace(body, "200000", `200000,"workspace_mode":"in_place"`, 1),
		strings.Replace(body, root, t.TempDir(), 1),
	} {
		c.mustRequestStatus(400, "POST", preflight, invalid)
	}
	confirm := func(digest string) string {
		return strings.TrimSuffix(body, "}") + `,"review_digest":"` + digest + `"}`
	}
	c.mustRequestStatus(409, "POST", launch, strings.Replace(confirm(preview.ReviewDigest), "Edit docs", "Other instructions", 1))
	if err := exec.Command("git", "-C", root, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "change HEAD").Run(); err != nil {
		t.Fatal(err)
	}
	c.mustRequestStatus(409, "POST", launch, confirm(preview.ReviewDigest))
	if tasks, err := h.taskStore.ListTasks(t.Context(), taskstate.TaskFilter{}); err != nil || len(tasks) != 0 {
		t.Fatalf("unexpected side effect of review: %v, %v", tasks, err)
	}
	preview = mustRequestJSON[teammateEnvelope[parallelWorkPreview]](c, "POST", preflight, body).Data
	pair := mustRequestJSONStatus[teammateEnvelope[parallelWorkResult]](c, 201, "POST", launch, confirm(preview.ReviewDigest)).Data
	repeated := c.mustRequestStatus(409, "POST", launch, confirm(preview.ReviewDigest))
	if message := repeated.Body.String(); !strings.Contains(message, "check Tasks") || strings.Contains(message, preview.ReviewDigest) {
		t.Fatalf("expected safe duplicate guidance, got %s", message)
	}
	if tasks, err := h.taskStore.ListTasks(t.Context(), taskstate.TaskFilter{}); err != nil || len(tasks) != 2 {
		t.Fatalf("repeated confirmation left %d Tasks: %v", len(tasks), err)
	}
	if pair.GroupID == "" || pair.Tasks[0].TaskID == pair.Tasks[1].TaskID {
		t.Fatalf("missing paired Tasks: %+v", pair)
	}
	var other string
	for i, start := range pair.Tasks {
		if start.Status != "admitted" || start.RunID == "" {
			t.Fatalf("unconfirmed start: %+v", pair)
		}
		taskPath := "/hecate/v1/tasks/" + start.TaskID
		task := mustRequestJSON[TaskResponse](c, "GET", taskPath, "").Data
		if task.Teammate == nil || *task.Teammate != *preview.Tasks[i].Teammate || task.OriginKind != types.ParallelTaskOrigin || task.OriginID != pair.GroupID ||
			task.BudgetMicrosUSD != preview.Tasks[i].BudgetMicrosUSD || task.ParallelBaseCommit != preview.Tasks[i].ParallelBaseCommit ||
			task.FailureTriggerSource || task.AssignmentID != "" || task.WorkspaceMode != "ephemeral" || task.SandboxAllowedRoot != "" {
			t.Fatalf("unexpected Task: %+v", task)
		}
		c.mustRequestStatus(400, "PUT", taskPath+"/schedule", enableCron)
		run, ok, err := h.taskStore.GetRun(t.Context(), start.TaskID, start.RunID)
		if err != nil || !ok || run.WorkspacePath == other || run.WorkspacePath == task.WorkingDirectory {
			t.Fatalf("expected private checkout: %+v %v", run, err)
		}
		other = run.WorkspacePath
		if data, err := os.ReadFile(filepath.Join(other, "README.md")); err != nil || string(data) != "hello\n" {
			t.Fatalf("missing base: %q, %v", data, err)
		}
		c.mustRequestStatus(409, "GET", taskPath+"/runs/"+start.RunID+"/parallel-patch", "")
		// A persisted path to the original project may have matching content.
		// Neither patch mutation may treat that as workspace authority.
		run.WorkspacePath, run.Status = task.WorkingDirectory, "completed"
		if _, err := h.taskStore.UpdateRun(t.Context(), run); err != nil {
			t.Fatal(err)
		}
		patch, err := h.taskStore.CreateArtifact(t.Context(), types.TaskArtifact{
			ID: "patch-" + start.RunID, TaskID: start.TaskID, RunID: start.RunID, Kind: "patch", Path: "README.md",
			Status: "proposed", ContentText: "--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-hello\n+edited\n",
		})
		if err != nil {
			t.Fatal(err)
		}
		for _, action := range []string{"apply", "revert"} {
			resp := c.mustRequestStatus(409, "POST", taskPath+"/runs/"+start.RunID+"/patches/"+patch.ID+"/"+action, "")
			if !strings.Contains(resp.Body.String(), "private checkout") {
				t.Fatal(resp.Body.String())
			}
		}
		if data, err := os.ReadFile(filepath.Join(root, "README.md")); err != nil || string(data) != "hello\n" {
			t.Fatalf("changed source: %q, %v", data, err)
		}
	}
}

func TestParallelPatchTargetRejectsHardlinks(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	path := filepath.Join(root, "regular")
	if err := os.WriteFile(path, []byte("base"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !safeParallelPatchTarget(root, "regular") || !safeParallelPatchTarget(root, "new") {
		t.Fatal("expected ordinary edits and new files to remain available")
	}
	if err := os.Link(path, filepath.Join(root, "alias")); err != nil {
		t.Skipf("hardlinks unavailable: %v", err)
	}
	if safeParallelPatchTarget(root, "regular") {
		t.Fatal("hardlink allowed as a patch target")
	}
}
