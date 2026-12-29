package taskapp

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/hecatehq/hecate/internal/projects"
	"github.com/hecatehq/hecate/internal/workspacecoord"
)

func TestResponsibilitySourceRequiresCurrentReviewedFolder(t *testing.T) {
	t.Parallel()
	source := t.TempDir()
	var root workspacecoord.ManagedRoot
	canonical, err := workspacecoord.CanonicalWorkspace(source)
	if err != nil {
		t.Fatal(err)
	}
	withRoot := func(path string, active bool) projects.Project {
		return projects.Project{Roots: []projects.Root{{Path: path, Active: active}}}
	}
	if path, err := responsibilitySource(withRoot(source, true), source, true, root); err != nil || path != canonical {
		t.Fatalf("source = %q, err=%v", path, err)
	}
	for _, test := range []struct {
		name, root, selection string
		active, creating      bool
	}{
		{"detached", t.TempDir(), canonical, true, false},
		{"inactive", source, canonical, false, false},
		{"not_an_exact_root", source, filepath.Join(source, "child"), true, true},
		{"includes_other_workspaces", os.TempDir(), os.TempDir(), true, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			if _, err := responsibilitySource(withRoot(test.root, test.active), test.selection, test.creating, root); !errors.Is(err, ErrResponsibilitySource) {
				t.Fatalf("unsafe source error = %v", err)
			}
		})
	}
	t.Run("redirected", func(t *testing.T) {
		alias := filepath.Join(t.TempDir(), "current")
		if err := os.Symlink(source, alias); err != nil {
			t.Skip(err)
		}
		project := withRoot(alias, true)
		saved, err := responsibilitySource(project, alias, true, root)
		if err != nil || saved != canonical {
			t.Fatalf("save: %q, %v", saved, err)
		}
		if err := os.Remove(alias); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(t.TempDir(), alias); err != nil {
			t.Fatal(err)
		}
		if _, err := responsibilitySource(project, saved, false, root); !errors.Is(err, ErrResponsibilitySource) {
			t.Fatalf("redirected source error = %v", err)
		}
	})
}

func TestResponsibilitySourceExcludesBothWorkspaceRoots(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	managed := workspacecoord.RootForStorage("sqlite", data)
	if err := os.Mkdir(managed.Path, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{data, managed.Path, os.TempDir()} {
		selected, err := workspacecoord.CanonicalWorkspace(dir)
		if err != nil {
			t.Fatal(err)
		}
		project := projects.Project{Roots: []projects.Root{{Path: selected, Active: true}}}
		for _, creating := range []bool{false, true} {
			if _, err := responsibilitySource(project, selected, creating, managed); !errors.Is(err, ErrResponsibilitySource) {
				t.Fatalf("accepted overlapping source %q creating=%t: %v", selected, creating, err)
			}
		}
	}
}
