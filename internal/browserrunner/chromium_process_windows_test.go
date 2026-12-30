//go:build windows

package browserrunner

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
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
	child, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(childPID))
	if err != nil {
		t.Fatalf("open helper child %d: %v", childPID, err)
	}
	defer windows.CloseHandle(child)

	cancel()
	_ = cmd.Wait()
	waited = true
	result, err := windows.WaitForSingleObject(child, 5_000)
	if err != nil {
		t.Fatalf("wait for helper child: %v", err)
	}
	if result != windows.WAIT_OBJECT_0 {
		t.Fatalf("helper child %d survived Chromium Job Object termination (wait result %#x)", childPID, result)
	}
}
