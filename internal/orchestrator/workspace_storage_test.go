package orchestrator

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/gitrunner"
	"github.com/hecatehq/hecate/internal/workspacecoord"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestManagedWorkspaceStorage(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	t.Setenv("TMP", tmp)
	t.Setenv("TEMP", tmp)
	task, run := types.Task{ID: "task"}, types.TaskRun{ID: "run"}
	old, err := (&WorkspaceManager{root: workspacecoord.RootForStorage("memory", t.TempDir())}).Provision(t.Context(), task, run)
	if err != nil || old != filepath.Join(canonicalTestPath(t, tmp), "hecate-workspaces", task.ID, run.ID) {
		t.Fatalf("temporary workspace = %q, err=%v", old, err)
	}
	for _, backend := range []string{"sqlite", "postgres"} {
		t.Run(backend, func(t *testing.T) {
			run := run
			data := t.TempDir()
			manager := &WorkspaceManager{root: workspacecoord.RootForStorage(backend, data)}
			plan, err := manager.planProvision(task, run)
			if err != nil {
				t.Fatal(err)
			}
			dir := filepath.Join(canonicalTestPath(t, data), "workspaces")
			if _, err := os.Stat(dir); !os.IsNotExist(err) {
				t.Fatalf("root already exists before admission: %v", err)
			}
			var receipt *managedWorkspaceProvision
			path, err := manager.provisionPlannedTracked(t.Context(), plan, &receipt)
			if err != nil || path != filepath.Join(dir, task.ID, run.ID) {
				t.Fatalf("provisioned %q, err=%v", path, err)
			}
			info, err := os.Stat(dir)
			if err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0o700 {
				t.Fatalf("root permissions: %v %v", info, err)
			}
			for _, stored := range []string{old, path} {
				run.WorkspacePath = stored
				if got, err := manager.managedRunWorkspacePath(task, run); err != nil || got != stored {
					t.Fatalf("provenance %q = %q, %v", stored, got, err)
				}
			}
			run.WorkspacePath = old
			if _, err := manager.managedRunWorkspacePath(types.Task{ID: "other"}, run); err == nil {
				t.Fatal("accepted another owner's workspace")
			}
			reuse := types.Task{ID: "next", OriginKind: "chat", PersonalTeammateID: "personal", WorkingDirectory: old, WorkspaceReuse: true}
			if got, err := manager.Provision(t.Context(), reuse, run); err != nil || got != old {
				t.Fatalf("reuse = %q, %v", got, err)
			}
			if err := manager.cleanupManagedWorkspaceProvision(task.ID, run.ID, receipt); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(path); !os.IsNotExist(err) {
				t.Fatalf("durable admission cleanup: %v", err)
			}
			if _, err := os.Stat(old); err != nil {
				t.Fatalf("old workspace affected: %v", err)
			}
		})
	}
}

func TestManagedWorkspaceStorageRejectsRedirectsAndRecursion(t *testing.T) {
	task, run := types.Task{ID: "task"}, types.TaskRun{ID: "run"}
	source := t.TempDir()
	data := filepath.Join(source, "data")
	manager := &WorkspaceManager{root: workspacecoord.RootForStorage("sqlite", data)}
	task.WorkingDirectory = source
	if _, err := manager.planProvision(task, run); err == nil || !strings.Contains(err.Error(), "HECATE_DATA_DIR") {
		t.Fatalf("recursive copy error = %v", err)
	}
	if _, err := os.Stat(data); !os.IsNotExist(err) {
		t.Fatalf("unexpected mutation: %v", err)
	}
	task.WorkingDirectory = ""
	if err := os.Mkdir(data, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Run("redirected child", func(t *testing.T) {
		outside := t.TempDir()
		if err := os.Symlink(outside, manager.root.Path); err != nil {
			t.Skip(err)
		}
		if _, err := manager.Provision(t.Context(), task, run); err == nil {
			t.Fatal("redirected storage accepted")
		}
		if entries, err := os.ReadDir(outside); err != nil || len(entries) > 0 {
			t.Fatalf("outside directory changed: %v %v", entries, err)
		}
	})
	t.Run("open permissions", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("ACLs govern access on Windows")
		}
		manager := &WorkspaceManager{root: workspacecoord.RootForStorage("postgres", t.TempDir())}
		manager.beforeProvisionRootOpen = func() {
			if err := os.Mkdir(manager.root.Path, 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(manager.root.Path, 0o755); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := manager.Provision(t.Context(), task, run); err == nil {
			t.Fatal("accepted publicly accessible root after planning")
		}
	})
}

func TestParallelWorkExcludesOldManagedStorage(t *testing.T) {
	source := canonicalTestPath(t, t.TempDir())
	manager := &WorkspaceManager{root: workspacecoord.RootForStorage("sqlite", t.TempDir())}
	runGit(t, source, "init")
	runGit(t, source, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "init")
	base, err := gitrunner.NewLocalRunner().ParallelBase(t.Context(), source)
	if err != nil {
		t.Fatal(err)
	}
	task := types.Task{ID: "task", OriginKind: types.ParallelTaskOrigin, ParallelBaseCommit: base, WorkingDirectory: source, WorkspaceMode: "ephemeral"}
	run := types.TaskRun{ID: "run", TaskID: task.ID}
	if _, err := manager.planProvision(task, run); err != nil {
		t.Fatal(err)
	}
	// A source that now contains the old temporary root is no longer isolated.
	for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(name, source)
	}
	if _, err := manager.planProvision(task, run); !errors.Is(err, gitrunner.ErrParallelBase) {
		t.Fatalf("expected rejection of overlapping source, got %v", err)
	}
}

func TestManagedWorkspaceUnderCheckout(t *testing.T) {
	source := t.TempDir()
	runGit(t, source, "init")
	runGit(t, source, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "init")
	t.Chdir(source)
	manager := &WorkspaceManager{root: workspacecoord.RootForStorage("sqlite", ".data")}
	task := types.Task{ID: "task", WorkingDirectory: source}
	path, err := manager.Provision(t.Context(), task, types.TaskRun{ID: "run"})
	if err != nil {
		t.Fatal(err)
	}
	if path != filepath.Join(canonicalTestPath(t, source), ".data", "workspaces", "task", "run") || !isGitRepository(path) {
		t.Fatalf("expected private independent Git clone at %q", path)
	}
	if status, err := gitrunner.NewLocalRunner().StatusPorcelain(t.Context(), path, 64*1024); err != nil || strings.TrimSpace(status) != "" {
		t.Fatalf("passive Git status %q: %v", status, err)
	}
}
