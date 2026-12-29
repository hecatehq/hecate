package taskapp

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/hecatehq/hecate/internal/projects"
	"github.com/hecatehq/hecate/internal/workspacecoord"
	"github.com/hecatehq/hecate/pkg/types"
)

var ErrResponsibilitySource = errors.New("teammate work requires an available active project folder matching the original source")

// ResponsibilityCommand is intentionally narrower than a manual Task.
// The caller resolves owner from the locked current roster, never the request.
type ResponsibilityCommand struct {
	ProjectID, Title, Prompt, AgentPresetID, SourceRoot string
	RequestedProvider, RequestedModel                   string
	BudgetMicrosUSD                                     int64
}

func (app *Application) CreateResponsibility(ctx context.Context, owner types.TaskTeammate, cmd ResponsibilityCommand) (types.Task, error) {
	create, err := rosterTaskCommand(owner, cmd)
	if err != nil {
		return types.Task{}, err
	}
	return app.createTask(ctx, create, owner)
}

func rosterTaskCommand(owner types.TaskTeammate, cmd ResponsibilityCommand) (CreateCommand, error) {
	title := strings.TrimSpace(cmd.Title)
	switch {
	case strings.TrimSpace(cmd.ProjectID) == "" || owner.TeammateID == "" || owner.TeammateID == types.PersonalTeammateID || owner.MembershipRevision == "":
		return CreateCommand{}, Validation(errors.New("select a current project teammate"))
	case title == "" || utf8.RuneCountInString(title) > 120 || strings.ContainsAny(title, "\x00\r\n"):
		return CreateCommand{}, Validation(errors.New("provide a single-line title of up to 120 characters"))
	case strings.TrimSpace(cmd.Prompt) == "" || len(cmd.Prompt) > 8192 || strings.ContainsRune(cmd.Prompt, 0):
		return CreateCommand{}, Validation(errors.New("provide instructions of up to 8192 bytes"))
	case cmd.BudgetMicrosUSD < 0:
		return CreateCommand{}, Validation(errors.New("budget_micros_usd must not be negative"))
	}
	return CreateCommand{
		WorkingDirectory: cmd.SourceRoot,
		ProjectID:        cmd.ProjectID, Title: title, Prompt: cmd.Prompt, AgentPresetID: cmd.AgentPresetID,
		ExecutionKind: "agent_loop", WorkspaceMode: "ephemeral",
		RequestedProvider: cmd.RequestedProvider, RequestedModel: cmd.RequestedModel, BudgetMicrosUSD: cmd.BudgetMicrosUSD,
	}, nil
}

// CheckResponsibilitySource revalidates the frozen canonical path against
// current project authority, both on enrollment and before each new attempt.
func CheckResponsibilitySource(ctx context.Context, store ProjectStore, task types.Task, root workspacecoord.ManagedRoot) error {
	if task.OriginKind == types.ParallelTaskOrigin {
		if task.WorkingDirectory == "" || task.ParallelBaseCommit == "" {
			return ErrResponsibilitySource
		}
	} else if !task.IsTeammateResponsibility() {
		return ErrResponsibilitySource
	}
	if task.WorkspaceMode != "ephemeral" || task.WorkspaceReuse || task.Repo != "" || task.SandboxAllowedRoot != "" || task.WorkspaceSystemPromptPolicy != types.WorkspaceSystemPromptExclude {
		return ErrResponsibilitySource
	}
	if store == nil {
		return ErrProjectStoreNotConfigured
	}
	project, found, err := store.Get(ctx, task.ProjectID)
	if err != nil {
		return err
	}
	if !found {
		return ErrResponsibilitySource
	}
	if task.WorkingDirectory == "" {
		return nil
	}
	_, err = responsibilitySource(project, task.WorkingDirectory, false, root)
	return err
}

// At creation require the exact selected root, before touching the filesystem.
// Later a changed default must never silently retarget a saved responsibility.
func responsibilitySource(project projects.Project, selected string, creating bool, managedRoot workspacecoord.ManagedRoot) (string, error) {
	managed, err := managedRoot.Canonical()
	if err != nil {
		return "", ErrResponsibilitySource
	}
	for _, root := range project.Roots {
		if !root.Active || !filepath.IsAbs(root.Path) || (creating && selected != root.Path) {
			continue
		}
		if strings.TrimSpace(root.Path) != root.Path {
			continue
		}
		path, err := workspacecoord.CanonicalWorkspace(root.Path)
		if err != nil || (!creating && path != selected) || path != strings.TrimSpace(path) || path == filepath.Dir(path) || !managedRoot.IsolatedSource(managed, path) {
			continue
		}
		if info, err := os.Stat(path); err == nil && info.IsDir() {
			return path, nil
		}
	}
	return "", ErrResponsibilitySource
}
