// Package projectlearning extracts small, closed-set facts from authorized
// native workspace reads. It neither writes lessons nor interprets tool prose.
package projectlearning

import (
	"errors"
	"io/fs"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/internal/workspacefs"
)

// Observation contains only allowlisted labels. An empty manager withdraws
// support for a previous conclusion; it can never suggest a new one.
type Observation struct {
	Directory, Manager string
	ObservedAt         time.Time
}

func ValidDirectory(dir string) bool {
	switch dir {
	case ".", "ui", "web", "app", "client", "server", "frontend", "backend", "api", "apps/web", "apps/ui", "packages/ui":
		return true
	}
	return false
}

func ValidManager(manager string) bool {
	switch manager {
	case "bun", "npm", "pnpm", "yarn":
		return true
	}
	return false
}

// Require a pinned version, not a tag, range or command. Permit the optional
// prerelease and build suffixes used by package managers (including Corepack).
var version = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9a-zA-Z-]+(\.[0-9a-zA-Z-]+)*)?(\+[0-9a-zA-Z-]+(\.[0-9a-zA-Z-]+)*)?$`)

func declaration(content string) string {
	var manifest struct {
		Manager string `json:"packageManager"`
	}
	// The strict decoder rejects duplicate names, including escaped aliases.
	if json.Unmarshal([]byte(content), &manifest) != nil || len(manifest.Manager) > 256 {
		return ""
	}
	manager, pin, ok := strings.Cut(manifest.Manager, "@")
	if !ok || !ValidManager(manager) || !version.MatchString(pin) {
		return ""
	}
	return manager
}

var locks = map[string]string{
	"bun.lock": "bun", "bun.lockb": "bun",
	"package-lock.json": "npm", "npm-shrinkwrap.json": "npm",
	"pnpm-lock.yaml": "pnpm", "yarn.lock": "yarn",
}

// Probe only fixed filenames, never list the directory or read lockfile
// contents. Multiple locks (even for one manager) are ambiguous.
func matchingLock(fsys *workspacefs.FS, dir, manager string) bool {
	found := false
	for name, kind := range locks {
		file, _, _, err := fsys.OpenStableRegularRead(path.Join(dir, name))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil || file.Close() != nil || found || kind != manager {
			return false
		}
		found = true
	}
	return found
}

// PackageRead requires the complete contents and handle metadata of the
// native read. Don't reinterpret a missing or replaced manifest as evidence.
func PackageRead(root, rel, content string, info fs.FileInfo) (Observation, bool) {
	dir := path.Dir(rel)
	if !ValidDirectory(dir) || rel != path.Join(dir, "package.json") || info == nil || info.Size() != int64(len(content)) {
		return Observation{}, false
	}
	fsys, err := workspacefs.NewPinned(root)
	if err != nil {
		return Observation{}, false
	}
	// Bind the pinned workspace to the already-read manifest before
	// consulting any sibling paths, then check it again after inspection.
	sameManifest := func() bool {
		file, _, err := fsys.ReopenStableRegularRead(rel, info)
		return err == nil && file.Close() == nil
	}
	if !sameManifest() {
		return Observation{}, false
	}
	fact := Observation{Directory: dir, ObservedAt: time.Now().UTC()}
	if manager := declaration(content); manager != "" && matchingLock(fsys, dir, manager) {
		fact.Manager = manager
	}
	if !sameManifest() {
		return Observation{}, false
	}
	return fact, true
}
