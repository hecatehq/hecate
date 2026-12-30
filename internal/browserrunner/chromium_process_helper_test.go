//go:build unix || windows

package browserrunner

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

const chromiumProcessTreeHelperMode = "HECATE_CHROMIUM_PROCESS_TREE_HELPER"
const chromiumProcessTreePIDFile = "HECATE_CHROMIUM_PROCESS_TREE_PID_FILE"

func TestChromiumProcessTreeHelperProcess(t *testing.T) {
	mode := strings.TrimSpace(os.Getenv(chromiumProcessTreeHelperMode))
	if mode == "" {
		return
	}
	if mode == "parent" {
		child := exec.Command(os.Args[0], "-test.run=^TestChromiumProcessTreeHelperProcess$")
		child.Env = append(os.Environ(), chromiumProcessTreeHelperMode+"=child")
		if err := child.Start(); err != nil {
			panic(fmt.Sprintf("start helper child: %v", err))
		}
		pidFile := os.Getenv(chromiumProcessTreePIDFile)
		// The test treats the file's presence as a signal that the PID is ready.
		tmp := pidFile + ".tmp"
		if err := os.WriteFile(tmp, []byte(strconv.Itoa(child.Process.Pid)), 0o600); err != nil {
			panic(fmt.Sprintf("write helper child pid: %v", err))
		}
		if err := os.Rename(tmp, pidFile); err != nil {
			panic(fmt.Sprintf("publish helper child pid: %v", err))
		}
	}
	for {
		time.Sleep(time.Hour)
	}
}

func waitForChromiumProcessTreeChildPID(t *testing.T, path string) int {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		raw, err := os.ReadFile(path)
		if err == nil {
			pid, parseErr := strconv.Atoi(strings.TrimSpace(string(raw)))
			if parseErr != nil || pid <= 0 {
				t.Fatalf("parse helper child pid %q: %v", raw, parseErr)
			}
			return pid
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("helper child pid was not written to %s", path)
	return 0
}
