package chat

import "testing"

func TestSQLiteStore_MigratesPersonalTeammate(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := newSQLiteTestStore(t)
	if _, err := store.Create(ctx, Session{ID: "legacy", ProjectID: "project"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.client.DB().ExecContext(ctx, "ALTER TABLE "+store.sessionsTable+" DROP COLUMN teammate"); err != nil {
		t.Fatal(err)
	}
	migrated, err := newSQLStore(ctx, store.client)
	if err != nil {
		t.Fatal(err)
	}
	legacy, ok, err := migrated.Get(ctx, "legacy")
	if err != nil || !ok || legacy.ProjectID != "project" || legacy.Teammate != nil {
		t.Fatalf("legacy chat after migration: %+v, %v", legacy, err)
	}
	want := TeammateSnapshot{ID: "iris", Name: "Iris"}
	if _, err := migrated.Create(ctx, Session{ID: "personal", WorkspaceMode: WorkspaceModePersistent, Teammate: &want}); err != nil {
		t.Fatal(err)
	}
	reopened, err := newSQLStore(ctx, store.client)
	if err != nil {
		t.Fatal(err)
	}
	got, ok, err := reopened.Get(ctx, "personal")
	if err != nil || !ok || got.Teammate == nil || *got.Teammate != want {
		t.Fatalf("personal chat after reopen: %+v, %v", got, err)
	}
}

func TestSQLiteStore_RejectsCorruptPersonalTeammate(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := newSQLiteTestStore(t)
	if _, err := store.Create(ctx, Session{ID: "personal", WorkspaceMode: WorkspaceModePersistent}); err != nil {
		t.Fatal(err)
	}
	for _, row := range []struct{ snapshot, project string }{
		{"", ""},
		{"not JSON", ""},
		{"null", ""},
		{"{}", ""},
		{`{"name":"Iris"}`, ""},
		{`{"id":"iris","name":"Iris"}`, "project"},
	} {
		if _, err := store.client.DB().ExecContext(ctx, "UPDATE "+store.sessionsTable+" SET teammate = ?, project_id = ?", row.snapshot, row.project); err != nil {
			t.Fatal(err)
		}
		if _, _, err := store.Get(ctx, "personal"); err == nil {
			t.Errorf("Get accepted corrupt teammate row %+v", row)
		}
		if _, err := store.List(ctx); err == nil {
			t.Errorf("List accepted corrupt teammate row %+v", row)
		}
	}
}

func runStorePersonalTeammate(t *testing.T, store Store) {
	t.Helper()
	ctx := t.Context()
	want := TeammateSnapshot{ID: "iris", Name: "Iris"}
	input := want
	personal := Session{ID: "personal", WorkspaceMode: WorkspaceModePersistent, Teammate: &input}
	for name, change := range map[string]func(*Session){
		"missing id":      func(s *Session) { s.Teammate.ID = " " },
		"missing name":    func(s *Session) { s.Teammate.Name = "" },
		"project":         func(s *Session) { s.ProjectID = "alpha" },
		"external agent":  func(s *Session) { s.AgentID = "codex" },
		"external peer":   func(s *Session) { s.NativeSessionID = "peer" },
		"external driver": func(s *Session) { s.DriverKind = "acp" },
		"legacy mode":     func(s *Session) { s.WorkspaceMode = "" },
		"ephemeral":       func(s *Session) { s.WorkspaceMode = WorkspaceModeEphemeral },
		"in place":        func(s *Session) { s.WorkspaceMode = WorkspaceModeInPlace },
	} {
		invalid := cloneSession(personal)
		invalid.ID = "invalid"
		change(&invalid)
		if _, err := store.Create(ctx, invalid); err == nil {
			t.Errorf("Create accepted %s", name)
		}
	}
	created, err := store.Create(ctx, personal)
	if err != nil || created.Teammate == nil || *created.Teammate != want {
		t.Fatalf("Create teammate=%+v err=%v", created.Teammate, err)
	}
	input.Name = "changed input"
	created.Teammate.Name = "changed result"
	listed, err := store.List(ctx)
	if err != nil || len(listed) != 1 || listed[0].Teammate == nil || *listed[0].Teammate != want {
		t.Fatalf("List after Create: %+v, %v", listed, err)
	}
	listed[0].Teammate.Name = "changed list"
	var retained *TeammateSnapshot
	renamed, err := store.UpdateSession(ctx, personal.ID, func(s *Session) {
		retained = s.Teammate
		s.Title = "renamed"
	})
	if err != nil || renamed.Teammate == nil || *renamed.Teammate != want {
		t.Fatalf("rename teammate=%+v err=%v", renamed.Teammate, err)
	}
	retained.Name = "changed after update"
	renamed.Teammate.Name = "changed update result"
	for name, change := range map[string]func(*Session){
		"remove binding": func(s *Session) { s.Teammate = nil },
		"rebind":         func(s *Session) { s.Teammate.ID = "other" },
		"rename":         func(s *Session) { s.Teammate.Name = "Ivy" },
		"move":           func(s *Session) { s.ProjectID = "alpha" },
		"mode":           func(s *Session) { s.WorkspaceMode = WorkspaceModeEphemeral },
		"external":       func(s *Session) { s.AgentID = "codex" },
	} {
		if _, err := store.UpdateSession(ctx, personal.ID, change); err == nil {
			t.Errorf("UpdateSession accepted %s", name)
		}
	}
	if _, err := store.Create(ctx, Session{ID: personal.ID}); err == nil {
		t.Fatal("duplicate Create removed a teammate binding")
	}
	for _, role := range []string{"user", "assistant"} {
		if _, err := store.AppendMessage(ctx, personal.ID, Message{ID: role, Role: role}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := store.LinkTaskRun(ctx, personal.ID, "user", "assistant", func(s *Session, user, assistant *Message) {
		s.Teammate.ID = "other"
		s.TaskID, user.TaskID, assistant.TaskID = "bad", "bad", "bad"
	}); err == nil {
		t.Fatal("LinkTaskRun changed teammate")
	}
	got, ok, err := store.Get(ctx, personal.ID)
	if err != nil || !ok || got.Teammate == nil || *got.Teammate != want || got.Title != "renamed" ||
		got.ProjectID != "" || got.WorkspaceMode != WorkspaceModePersistent || got.AgentID != DefaultAgentID ||
		got.TaskID != "" || len(got.Messages) != 2 || got.Messages[0].TaskID != "" || got.Messages[1].TaskID != "" {
		t.Fatalf("rejected update mutated session: %+v, %v", got, err)
	}
	got.Teammate.Name = "changed get result"
	linked, err := store.LinkTaskRun(ctx, personal.ID, "user", "assistant", func(s *Session, user, assistant *Message) {
		s.TaskID, user.TaskID, assistant.TaskID = "task", "task", "task"
		s.Workspace = "/managed"
	})
	if err != nil || linked.Teammate == nil || *linked.Teammate != want || linked.Workspace != "/managed" {
		t.Fatalf("task link teammate=%+v err=%v", linked.Teammate, err)
	}

	ordinary := Session{ID: "ordinary", WorkspaceMode: WorkspaceModePersistent}
	if _, err := store.Create(ctx, ordinary); err != nil {
		t.Fatal(err)
	}
	if _, err := store.UpdateSession(ctx, ordinary.ID, func(s *Session) { s.Teammate = &want }); err == nil {
		t.Fatal("bound a teammate to an ordinary chat")
	}
	ordinary.Teammate = &want
	if _, err := store.Create(ctx, ordinary); err == nil {
		t.Fatal("duplicate Create bound a teammate to an ordinary chat")
	}
}
