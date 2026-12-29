package workspacecoord

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// ManagedRoot is shared by source validation and workspace provisioning.
// Its zero value keeps standalone runners and in-memory servers temporary.
type ManagedRoot struct {
	Path    string
	Durable bool
}

func RootForStorage(backend, dataDir string) ManagedRoot {
	switch strings.ToLower(strings.TrimSpace(backend)) {
	case "sqlite", "postgres":
		if dataDir == "" {
			dataDir = ".data"
		}
		return ManagedRoot{Path: filepath.Join(dataDir, "workspaces"), Durable: true}
	default:
		return ManagedRoot{Path: DefaultManagedRoot()}
	}
}

// Canonical resolves an operator-chosen data directory alias, but the
// runtime-owned child must never redirect writes outside that directory.
func (m ManagedRoot) Canonical() (string, error) {
	if !m.Durable {
		if m.Path == "" {
			return CanonicalWorkspaceForCreation(DefaultManagedRoot())
		}
		return CanonicalWorkspaceForCreation(m.Path)
	}
	parent, err := CanonicalWorkspaceForCreation(filepath.Dir(m.Path))
	if err != nil {
		return "", err
	}
	root := filepath.Join(parent, filepath.Base(m.Path))
	info, err := os.Lstat(root)
	if errors.Is(err, os.ErrNotExist) {
		return root, nil
	}
	if err != nil {
		return "", err
	}
	if err := m.CheckDirectory(info); err != nil {
		return "", err
	}
	return root, nil
}

// CheckDirectory is repeated on the opened handle before provisioning.
// Permission bits cannot describe the host's Windows ACLs.
func (m ManagedRoot) CheckDirectory(info fs.FileInfo) error {
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("managed workspace storage must be a directory without a symlink")
	}
	if m.Durable && runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return errors.New("managed workspace storage must be private to the runtime user (0700)")
	}
	return nil
}

// IsolatedSource keeps scheduled and parallel work separate from the current
// root and older persisted workspaces that still live in the temp directory.
func (m ManagedRoot) IsolatedSource(root, source string) bool {
	if CanonicalKeysOverlap(root, source) {
		return false
	}
	if !m.Durable {
		return true
	}
	old, err := CanonicalWorkspaceForCreation(DefaultManagedRoot())
	return err == nil && !CanonicalKeysOverlap(old, source)
}
