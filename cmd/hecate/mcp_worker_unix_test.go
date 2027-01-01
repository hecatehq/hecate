//go:build unix

package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestWorkerExitsWithInheritedStdinOpen(t *testing.T) {
	if os.Getenv("HECATE_TEST_WORKER_CHILD") == "1" {
		if err := runProjectWorker(t.Context(), os.Stdin, os.Stdout, "project", "worker"); err != nil {
			t.Fatal(err)
		}
		return
	}
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestWorkerExitsWithInheritedStdinOpen$")
	cmd.Env = append(os.Environ(), "HECATE_TEST_WORKER_CHILD=1", "HECATE_BASE_URL=http://127.0.0.1:1", "HECATE_RUNTIME_TOKEN=")
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	if _, err := fmt.Fprintln(in, "{invalid"); err != nil {
		t.Fatal(err)
	}
	response, err := bufio.NewReader(out).ReadString('\n')
	if err != nil || !strings.Contains(response, "-32700") {
		t.Fatalf("worker not ready: %q, %v", response, err)
	}
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatalf("worker failed to exit on SIGTERM with stdin open: %v", err)
	}
}
