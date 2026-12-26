package gitrunner

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParallelCheckoutOnlyCopiesPinnedCommit(t *testing.T) {
	t.Parallel()
	r := NewLocalRunner()
	source := canonicalTestPath(t, initRepo(t))
	git := func(root string, args ...string) string {
		t.Helper()
		result, err := r.Run(t.Context(), root, args...)
		if err != nil {
			t.Fatalf("%s: %v: %s", args, err, result.Stderr)
		}
		return strings.TrimSpace(result.Stdout)
	}
	first := git(source, "rev-parse", "HEAD")
	git(source, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "second")
	linked := filepath.Join(t.TempDir(), "linked")
	git(source, "worktree", "add", "--detach", linked)
	linked = canonicalTestPath(t, linked)
	for _, file := range []string{"README.md", ".secret"} {
		if err := os.WriteFile(filepath.Join(linked, file), []byte("private"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	oid, err := r.ParallelBase(t.Context(), linked)
	if err != nil || oid != git(source, "rev-parse", "HEAD") {
		t.Fatalf("base %q: %v", oid, err)
	}
	if _, err := r.ParallelPatch(t.Context(), linked, oid); !errors.Is(err, ErrParallelBase) {
		t.Fatal("linked worktree should not be exportable as a private checkout")
	}
	dst := filepath.Join(t.TempDir(), "work")
	if err := r.CheckoutParallel(t.Context(), linked, dst, first); !errors.Is(err, ErrParallelBase) {
		t.Fatalf("stale pin: %v", err)
	}
	xdg := t.TempDir()
	if err := os.Mkdir(filepath.Join(xdg, "git"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(xdg, "git", "attributes"), []byte("* text eol=crlf\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	checkout := *r
	checkout.Env = replaceEnvironment(r.env(), map[string]string{"XDG_CONFIG_HOME": xdg})
	if err := checkout.CheckoutParallel(t.Context(), linked, dst, oid); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(dst, "README.md")); err != nil || string(data) != "hello\n" {
		t.Fatalf("checkout inherited ambient attributes: %q, %v", data, err)
	}
	if git(dst, "rev-parse", "HEAD") != oid || git(dst, "branch", "--show-current") != "" || git(dst, "remote") != "" ||
		git(dst, "status", "--porcelain") != "" || git(dst, "show", "HEAD:README.md") != "hello" {
		t.Fatal("expected a clean detached checkout, no remotes")
	}
	if _, err := r.Run(t.Context(), dst, "cat-file", "-e", first); err == nil {
		t.Fatal("prior history copied into private clone")
	}
	for _, file := range []string{".secret", ".git/objects/info/alternates"} {
		if _, err := os.Lstat(filepath.Join(dst, file)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("retained %s: %v", file, err)
		}
	}
	if _, err := r.ParallelBase(t.Context(), filepath.Join(dst, ".git")); !errors.Is(err, ErrParallelBase) {
		t.Fatal("non-checkout should not be eligible")
	}
}

func TestParallelPatchChecksBaseAndIncludesOnlyTrackedText(t *testing.T) {
	t.Parallel()
	r := NewLocalRunner()
	dir := canonicalTestPath(t, initRepo(t))
	base, err := r.ParallelBase(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(".secret", "private")
	write("README.md", "edited\n")
	write("new.txt", "new file\n")
	if _, err := r.Run(t.Context(), dir, "add", "new.txt"); err != nil {
		t.Fatal(err)
	}
	patch, err := r.ParallelPatch(t.Context(), dir, base)
	if err != nil || !strings.Contains(patch, "+edited") || !strings.Contains(patch, "+new file") || strings.Contains(patch, "private") {
		t.Fatalf("unexpected patch: %q, err=%v", patch, err)
	}
	if _, err := r.ParallelPatch(t.Context(), dir, strings.Repeat("0", 40)); !errors.Is(err, ErrParallelBase) {
		t.Errorf("different base: %v", err)
	}
	for _, unsupported := range []string{"a\x00b", "fake\x1b[0m", "bidi\u202e", "one\rtwo", strings.Repeat("x", 1<<20)} {
		write("README.md", unsupported)
		if _, err := r.ParallelPatch(t.Context(), dir, base); !errors.Is(err, ErrReviewSnapshotInvalid) {
			t.Errorf("expected unsupported patch, got %v", err)
		}
	}
}
