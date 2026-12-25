package chatapp

import (
	"context"
	"errors"
	"testing"

	"github.com/hecatehq/hecate/internal/chat"
)

func TestPersonalTeammateRequiresTaskDispatch(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	app := New(Options{Store: chat.NewMemoryStore()})
	id := PersonalTeammateID
	result, err := app.CreateSession(ctx, CreateSessionCommand{
		Session:    chat.Session{ID: "one", AgentID: chat.DefaultAgentID},
		TeammateID: &id,
	})
	if err != nil {
		t.Fatal(err)
	}
	s := result.Session
	if s.Teammate == nil || s.Teammate.ID != id || s.WorkspaceMode != chat.WorkspaceModePersistent {
		t.Fatalf("unexpected teammate session: %+v", s)
	}
	cmd := AdmitMessageCommand{Session: s, Content: "help"}
	admission, err := app.AdmitMessage(ctx, cmd)
	if err != nil {
		t.Fatal(err)
	}
	if plan := ResolveMessageDispatch(s, *admission, true); plan.Route != MessageDispatchHecateTask || !plan.ToolsEnabled {
		t.Fatalf("capability fallback bypassed task admission: %+v", plan)
	}
	disabled := false
	cmd.ToolsEnabled = &disabled
	if _, err := app.AdmitMessage(ctx, cmd); !errors.Is(err, ErrTeammateTools) {
		t.Fatalf("tools off: %v", err)
	}
}

func TestPersonalTeammateDirectoryFailureDoesNotChangeOwner(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	id := "athena"
	failed := false
	app := New(Options{
		Store: chat.NewMemoryStore(),
		TeammateLookup: func(context.Context, string) (TeammateContact, bool, error) {
			if failed {
				return TeammateContact{}, false, errors.New("private storage details")
			}
			return TeammateContact{Name: "Athena"}, true, nil
		},
	})
	cmd := CreateSessionCommand{Session: chat.Session{ID: "one", AgentID: chat.DefaultAgentID}, TeammateID: &id}
	result, err := app.CreateSession(ctx, cmd)
	if err != nil {
		t.Fatal(err)
	}
	failed = true
	if _, err := app.AdmitMessage(ctx, AdmitMessageCommand{Session: result.Session, Content: "help"}); err != errTeammateDirectory {
		t.Fatalf("directory error: %v", err)
	}
	cmd.Session.ID = "two"
	if _, err := app.CreateSession(ctx, cmd); err != errTeammateDirectory {
		t.Fatalf("directory error: %v", err)
	}
	got, err := app.ListSessions(ctx)
	if err != nil || len(got.Sessions) != 1 || got.Sessions[0].Teammate == nil || got.Sessions[0].Teammate.ID != id {
		t.Fatalf("expected only original teammate session: %+v, %v", got, err)
	}
}
