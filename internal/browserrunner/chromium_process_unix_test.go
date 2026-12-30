//go:build unix

package browserrunner

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func TestChromiumProcessTreeCancellationTerminatesDescendants(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	pidFile := filepath.Join(t.TempDir(), "child.pid")
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestChromiumProcessTreeHelperProcess$")
	cmd.Env = append(os.Environ(),
		chromiumProcessTreeHelperMode+"=parent",
		chromiumProcessTreePIDFile+"="+pidFile,
	)
	tree, err := prepareChromiumProcessTree(cmd)
	if err != nil {
		cancel()
		t.Fatalf("prepare Chromium process tree: %v", err)
	}
	defer tree.close()
	if err := cmd.Start(); err != nil {
		cancel()
		t.Fatalf("start helper parent: %v", err)
	}
	waited := false
	defer func() {
		if !waited {
			_ = tree.forceKill(cmd)
			cancel()
			_ = cmd.Wait()
		}
	}()
	if err := tree.attach(cmd); err != nil {
		t.Fatalf("attach helper parent: %v", err)
	}
	childPID := waitForChromiumProcessTreeChildPID(t, pidFile)

	cancel()
	_ = cmd.Wait()
	waited = true
	waitForUnixProcessExit(t, childPID)
	if err := syscall.Kill(-cmd.Process.Pid, 0); !errors.Is(err, syscall.ESRCH) {
		t.Fatalf("Chromium process group %d survived cancellation: %v", cmd.Process.Pid, err)
	}
}

func waitForUnixProcessExit(t *testing.T, pid int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		err := syscall.Kill(pid, 0)
		if errors.Is(err, syscall.ESRCH) {
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("helper child %d survived Chromium process-group termination", pid)
}
