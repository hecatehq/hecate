package gitrunner

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var ErrParallelBase = errors.New("select an active Git checkout with the reviewed HEAD commit")

// ParallelBase accepts the checkout root only. A nested project folder
// must never silently grant access to the rest of the repository.
func (r *LocalRunner) ParallelBase(ctx context.Context, workspace string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, passiveGitTimeout)
	defer cancel()
	v, err := r.NewReadOnlyView(ctx, workspace)
	if err != nil {
		return "", ErrParallelBase
	}
	defer v.Close()
	return v.parallelBase(ctx)
}

// ParallelPatch is export evidence only, never discard or apply authority.
// Include explicitly staged additions, but never silently add untracked files.
func (r *LocalRunner) ParallelPatch(ctx context.Context, workspace, base string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, passiveGitTimeout)
	defer cancel()
	// A managed checkout never needs a gitfile or a linked Git directory.
	// Do not accept a replacement linked to another copy of the same commit.
	gitDir := filepath.Join(workspace, ".git")
	if info, err := os.Lstat(gitDir); err != nil || !info.IsDir() {
		return "", ErrParallelBase
	}
	v, err := r.NewReadOnlyView(ctx, workspace)
	if err != nil {
		return "", ErrParallelBase
	}
	defer v.Close()
	if head, err := v.parallelBase(ctx); err != nil || head != base || v.workspace != workspace ||
		environmentValue(v.runner.env(), "GIT_OBJECT_DIRECTORY") != filepath.Join(gitDir, "objects") {
		return "", ErrParallelBase
	}
	if err := v.RejectContentConversionAttributes(ctx); err != nil {
		return "", ErrReviewSnapshotInvalid
	}
	if hidden, err := v.IndexVisibilityEntries(ctx); err != nil || len(hidden) != 0 {
		return "", ErrReviewSnapshotInvalid
	}
	if unmerged, err := v.UnmergedPaths(ctx); err != nil || len(unmerged) != 0 {
		return "", ErrReviewSnapshotInvalid
	}
	diff, err := v.RunLimited(ctx, 1<<20, passiveInspectionArgs("diff", "--no-renames", "--no-ext-diff",
		"--no-textconv", "--full-index", "--ignore-submodules=none", base, "--", ".")...)
	if err != nil || diff.StdoutTruncated || diff.StderrTruncated || diff.Stderr != "" || !utf8.ValidString(diff.Stdout) ||
		!reviewPatchIsExact(diff.Stdout) {
		return "", ErrReviewSnapshotInvalid
	}
	// The review surface cannot faithfully display ANSI escapes or bidi
	// overrides. Never offer a download that would hide such bytes.
	for i, c := range diff.Stdout {
		crlf := c == '\r' && strings.HasPrefix(diff.Stdout[i:], "\r\n")
		if unicode.Is(unicode.Bidi_Control, c) || (unicode.IsControl(c) && c != '\t' && !crlf && c != '\n') {
			return "", ErrReviewSnapshotInvalid
		}
	}
	for line := range strings.SplitSeq(diff.Stdout, "\n") {
		// Neither symlinks nor submodule pointers are regular text edits.
		if (strings.HasPrefix(line, "index ") || strings.HasPrefix(line, "new file mode ") || strings.HasPrefix(line, "deleted file mode ") ||
			strings.HasPrefix(line, "old mode ") || strings.HasPrefix(line, "new mode ")) &&
			(strings.HasSuffix(line, " 160000") || strings.HasSuffix(line, " 120000")) {
			return "", ErrReviewSnapshotInvalid
		}
	}
	layer, err := v.reviewLayerFromPatch(ctx, diff.Stdout, true)
	if err != nil || validateTrackedPathTopology(ctx, workspace, layer.Paths) != nil || !v.workspaceIdentityMatches(v.workspaceRoot) {
		return "", ErrReviewSnapshotInvalid
	}
	return diff.Stdout, nil
}

func (v *ReadOnlyView) parallelBase(ctx context.Context) (string, error) {
	if v.workspacePrefix != "." {
		return "", ErrParallelBase
	}
	result, err := v.RunLimited(ctx, 128, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil || result.StdoutTruncated || result.Stderr != "" || !v.workspaceIdentityMatches(v.workspaceRoot) {
		return "", ErrParallelBase
	}
	oid := strings.TrimSpace(result.Stdout)
	if validateReadOnlyViewHead("", oid, "sha1") != nil && validateReadOnlyViewHead("", oid, "sha256") != nil {
		return "", ErrParallelBase
	}
	return oid, nil
}

// CheckoutParallel builds a detached, one-commit clone in a caller-owned
// private stage. Repack from the passive view's object directory before
// checkout: no linked gitdir, hardlinks, persisted alternates, remotes,
// repository configuration, other branches or history go to the agent.
func (r *LocalRunner) CheckoutParallel(ctx context.Context, source, stage, expected string) error {
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	v, err := r.NewReadOnlyView(ctx, source)
	if err != nil {
		return ErrParallelBase
	}
	defer v.Close()
	oid, err := v.parallelBase(ctx)
	if err != nil || oid != expected || source != v.workspace {
		return ErrParallelBase
	}
	objects := environmentValue(v.runner.env(), "GIT_OBJECT_DIRECTORY")
	if objects == "" || strings.ContainsRune(objects, os.PathListSeparator) {
		return ErrParallelBase
	}
	if err := os.Mkdir(stage, 0o700); err != nil {
		return err
	}
	format := "sha1"
	if len(oid) == 64 {
		format = "sha256"
	}
	// No host-configured filters, template hooks or lazy fetch on checkout.
	local := *r
	local.Env = replaceEnvironment(r.env(), map[string]string{
		"GIT_CONFIG_GLOBAL":   filepath.Join(v.tempDir, "global-config"),
		"GIT_CONFIG_NOSYSTEM": "1", "GIT_ATTR_NOSYSTEM": "1",
		"GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": "",
	})
	if _, err := local.RunLimited(ctx, stage, 4096, "init", "--quiet", "--template=", "--object-format="+format); err != nil {
		return err
	}
	for _, file := range []string{"HEAD", "shallow"} {
		if err := os.WriteFile(filepath.Join(stage, ".git", file), []byte(oid+"\n"), 0o600); err != nil {
			return err
		}
	}
	pack := local
	pack.Env = replaceEnvironment(local.Env, map[string]string{"GIT_ALTERNATE_OBJECT_DIRECTORIES": objects})
	if _, err := pack.RunLimited(ctx, stage, 4096, "repack", "-a", "-q"); err != nil {
		return err
	}
	attrs := "core.attributesFile=" + filepath.Join(v.tempDir, "global-attributes")
	if _, err := local.RunLimited(ctx, stage, 4096, "-c", attrs, "read-tree", "--reset", "-u", "HEAD"); err != nil {
		return err
	}
	if !v.workspaceIdentityMatches(v.workspaceRoot) {
		return ErrParallelBase
	}
	return nil
}
