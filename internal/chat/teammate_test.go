package chat

import "testing"

func runStoreSharedTeammateWorkspace(t *testing.T, store Store) {
	ctx := t.Context()
	source, err := store.Create(ctx, Session{
		ID: "source", TaskID: "task", LatestRunID: "run", Status: "completed", Workspace: t.TempDir(),
		Teammate: &TeammateSnapshot{ID: "iris", Name: "Iris"}, WorkspaceMode: WorkspaceModePersistent,
	})
	if err != nil {
		t.Fatal(err)
	}
	next := Session{
		ID: "linked", Workspace: source.Workspace, WorkspaceMode: WorkspaceModePersistent,
		Teammate: &TeammateSnapshot{ID: "iris", Name: "Iris", WorkspaceOriginID: source.ID, WorkspaceSourceRunID: "run"},
	}
	if _, err := store.Create(ctx, next); err == nil {
		t.Fatal("created a link without checking the source")
	}
	for _, mutate := range []func(*Session){
		func(s *Session) { s.Teammate.WorkspaceSourceRunID = "stale" },
		func(s *Session) { s.Teammate.ID = "other" },
		func(s *Session) { s.Workspace = "different" },
		func(s *Session) { s.Teammate.WorkspaceOriginID = "different" },
		func(s *Session) { s.ID = "collision" },
	} {
		bad := cloneSession(next)
		mutate(&bad)
		if bad.ID == "collision" {
			if _, err := store.Create(ctx, Session{ID: bad.ID}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := store.CreateWithWorkspace(ctx, bad, source.ID); err == nil {
			t.Fatal("accepted invalid link")
		}
		if old, ok, err := store.Get(ctx, source.ID); err != nil || !ok || old.SharedWorkspace() {
			t.Fatalf("partial link on failure: %v", err)
		}
	}
	if _, err := store.CreateWithWorkspace(ctx, next, source.ID); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{source.ID, next.ID} {
		got, ok, err := store.Get(ctx, id)
		if err != nil || !ok || !got.SharedWorkspace() || got.WorkspaceOrigin() != source.ID || got.Workspace != source.Workspace {
			t.Fatalf("lost shared root: %+v, %v", got, err)
		}
		if _, err := store.UpdateSession(ctx, id, func(s *Session) { s.Workspace = "other" }); err == nil {
			t.Fatal("shared workspace path changed")
		}
	}
}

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

func TestSQLiteStore_RejectsMissingOrChangedTeammatePolicy(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := newSQLiteTestStore(t)
	p := &AgentPresetSnapshot{ID: "review", Name: "Review", ToolsEnabled: true}
	contact := &TeammateSnapshot{ID: "iris", Name: "Iris", AgentPresetID: p.ID, AgentPresetName: p.Name, ExecutionRevision: p.ExecutionRevision()}
	if _, err := store.Create(ctx, Session{ID: "personal", WorkspaceMode: WorkspaceModePersistent, Teammate: contact, AgentPreset: p}); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := store.Get(ctx, "personal"); err != nil || !ok {
		t.Fatalf("read frozen profile: %v", err)
	}
	p.WritesAllowed = true
	for _, raw := range []string{"{}", "not JSON", marshalAgentPresetSnapshot(p)} {
		if _, err := store.client.DB().ExecContext(ctx, "UPDATE "+store.sessionsTable+" SET agent_preset = ?", raw); err != nil {
			t.Fatal(err)
		}
		if _, _, err := store.Get(ctx, "personal"); err == nil {
			t.Error("Get accepted a missing or changed policy")
		}
		if _, err := store.List(ctx); err == nil {
			t.Error("List accepted a missing or changed policy")
		}
	}
}

func TestSQLiteStore_MigratesMessageTeammate(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := newSQLiteTestStore(t)
	if _, err := store.Create(ctx, Session{ID: "legacy", ProjectID: "alpha"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AppendMessage(ctx, "legacy", Message{ID: "old", Role: "user", Content: "legacy"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.client.DB().ExecContext(ctx, "ALTER TABLE "+store.messagesTable+" DROP COLUMN teammate"); err != nil {
		t.Fatal(err)
	}
	migrated, err := newSQLStore(ctx, store.client)
	if err != nil {
		t.Fatal(err)
	}
	legacy, ok, err := migrated.Get(ctx, "legacy")
	if err != nil || !ok || len(legacy.Messages) != 1 || legacy.Messages[0].Teammate != nil || legacy.Messages[0].Content != "legacy" {
		t.Fatalf("legacy transcript after migration: %+v, %v", legacy, err)
	}
	want := TeammateSnapshot{ID: "iris", Name: "Iris", ProjectID: "alpha", MembershipRevision: "rev",
		AgentPresetID: "review", AgentPresetName: "Review", ExecutionRevision: "frozen"}
	if _, err := migrated.Create(ctx, Session{ID: "chat", ProjectID: "alpha", WorkspaceMode: WorkspaceModePersistent, Teammate: &want}); err != nil {
		t.Fatal(err)
	}
	if _, err := migrated.AppendMessage(ctx, "chat", Message{ID: "new", Role: "user", Teammate: &want}); err != nil {
		t.Fatal(err)
	}
	reopened, err := newSQLStore(ctx, store.client)
	if err != nil {
		t.Fatal(err)
	}
	got, ok, err := reopened.Get(ctx, "chat")
	if err != nil || !ok || len(got.Messages) != 1 || got.Messages[0].Teammate == nil || *got.Messages[0].Teammate != want {
		t.Fatalf("project transcript after reopen: %+v, %v", got, err)
	}
	for _, raw := range []string{"null", "not JSON", `{"id":"iris","name":"Iris","project_id":"alpha"}`,
		`{"id":"iris","name":"Iris","project_id":"beta","membership_revision":"rev"}`} {
		if _, err := store.client.DB().ExecContext(ctx, "UPDATE "+store.messagesTable+" SET teammate = ? WHERE id = 'new'", raw); err != nil {
			t.Fatal(err)
		}
		if _, _, err := reopened.Get(ctx, "chat"); err == nil {
			t.Errorf("loaded corrupt message attribution: %s", raw)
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
		"project role":    func(s *Session) { s.Teammate.RoleID = "dev" },
		"membership":      func(s *Session) { s.Teammate.MembershipRevision = "rev" },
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
	member := TeammateSnapshot{ID: "iris", Name: "Iris", ProjectID: "alpha", MembershipRevision: "rev"}
	for _, id := range []string{personal.ID, ordinary.ID} {
		if _, err := store.AppendMessage(ctx, id, Message{ID: "invalid-" + id, Role: "user", Teammate: &member}); err == nil {
			t.Errorf("appended project attribution to %s", id)
		}
	}
}

func runStoreProjectTeammate(t *testing.T, store Store) {
	t.Helper()
	ctx := t.Context()
	initial := TeammateSnapshot{ID: "iris", Name: "Iris", ProjectID: "alpha", RoleID: "dev", MembershipRevision: "first"}
	other := TeammateSnapshot{ID: "ada", Name: "Ada", ProjectID: "alpha", MembershipRevision: "second"}
	session := Session{ID: "project-chat", ProjectID: "alpha", WorkspaceMode: WorkspaceModePersistent, Teammate: &initial}
	for name, change := range map[string]func(*Session){
		"wrong project": func(s *Session) { s.Teammate.ProjectID = "beta" },
		"no project":    func(s *Session) { s.ProjectID = "" },
		"missing rev":   func(s *Session) { s.Teammate.MembershipRevision = " " },
		"external":      func(s *Session) { s.AgentID = "codex" },
		"in place":      func(s *Session) { s.WorkspaceMode = WorkspaceModeInPlace },
	} {
		bad := cloneSession(session)
		change(&bad)
		if _, err := store.Create(ctx, bad); err == nil {
			t.Errorf("Create accepted %s", name)
		}
	}
	if _, err := store.Create(ctx, session); err != nil {
		t.Fatal(err)
	}
	list, err := store.List(ctx)
	if err != nil || len(list) != 1 || list[0].Teammate == nil || *list[0].Teammate != initial {
		t.Fatalf("List: %+v, %v", list, err)
	}
	list[0].Teammate.MembershipRevision = "changed"
	for name, change := range map[string]func(*Session){
		"move":     func(s *Session) { s.ProjectID = "beta" },
		"detach":   func(s *Session) { s.ProjectID = "" },
		"rebind":   func(s *Session) { s.Teammate = &other },
		"new role": func(s *Session) { s.Teammate.RoleID = "" },
		"new rev":  func(s *Session) { s.Teammate.MembershipRevision = "new" },
	} {
		if _, err := store.UpdateSession(ctx, session.ID, change); err == nil {
			t.Errorf("UpdateSession accepted %s", name)
		}
	}
	mismatch := other
	mismatch.ProjectID = "beta"
	if _, err := store.AppendMessage(ctx, session.ID, Message{ID: "wrong", Role: "user", Teammate: &mismatch}); err == nil {
		t.Fatal("accepted a turn from another project")
	}
	if _, err := store.AppendMessage(ctx, session.ID, Message{ID: "earlier", Role: "user", Teammate: &initial}); err != nil {
		t.Fatal(err)
	}
	fingerprint := MessageRequestFingerprint{1}
	claim, err := store.ClaimMessageRequest(ctx, session.ID, "key", fingerprint)
	if err != nil {
		t.Fatal(err)
	}
	input := other
	committed, err := store.CommitMessageRequest(ctx, claim.Lease, Message{ID: "user", Role: "user", Teammate: &input})
	if err != nil || len(committed.Messages) != 2 || committed.Messages[1].Teammate == nil || *committed.Messages[1].Teammate != other {
		t.Fatalf("keyed append: %+v, %v", committed, err)
	}
	committed.Messages[1].Teammate.Name = "changed"
	if _, err := store.AppendMessage(ctx, session.ID, Message{ID: "assistant", Role: "assistant", Teammate: &input}); err != nil {
		t.Fatal(err)
	}
	input.Name = "changed"
	if _, err := store.UpdateSession(ctx, session.ID, func(s *Session) {
		s.Messages[0].Teammate = &other
	}); err == nil {
		t.Fatal("session update rewrote historical attribution")
	}
	if _, err := store.UpdateMessage(ctx, session.ID, "user", func(m *Message) {
		m.Content = "rejected"
		m.Teammate.MembershipRevision = "new"
	}); err == nil {
		t.Fatal("message update changed membership")
	}
	if _, err := store.LinkTaskRun(ctx, session.ID, "user", "assistant", func(s *Session, user, assistant *Message) {
		s.Title = "rejected"
		assistant.Teammate = nil
	}); err == nil {
		t.Fatal("link removed assistant attribution")
	}
	var retained *TeammateSnapshot
	linked, err := store.LinkTaskRun(ctx, session.ID, "user", "assistant", func(s *Session, user, assistant *Message) {
		s.TaskID, user.TaskID, assistant.TaskID = "task", "task", "task"
		retained = user.Teammate
	})
	if err != nil || retained == nil || len(linked.Messages) != 3 || linked.Messages[2].Teammate == nil {
		t.Fatalf("link: %+v, %v", linked, err)
	}
	retained.ID = "changed"
	linked.Messages[2].Teammate.RoleID = "changed"
	var retainedMessage *Message
	if _, err := store.UpdateMessage(ctx, session.ID, "assistant", func(m *Message) {
		m.Content = "reply"
		retainedMessage = m
	}); err != nil || retainedMessage == nil || retainedMessage.Teammate == nil {
		t.Fatalf("update assistant: %v", err)
	}
	retainedMessage.Teammate.Name = "changed"
	replay, err := store.ClaimMessageRequest(ctx, session.ID, "key", fingerprint)
	got := replay.Session
	if err != nil || !replay.Replay || replay.CommittedMessageID != "user" || got.Title != "" || got.ProjectID != "alpha" ||
		got.Teammate == nil || *got.Teammate != initial || len(got.Messages) != 3 || got.Messages[1].Content != "" ||
		got.Messages[2].Content != "reply" || got.Messages[1].TaskID != "task" || got.Messages[2].TaskID != "task" {
		t.Fatalf("replayed transcript: %+v, %v", got, err)
	}
	for i, want := range []TeammateSnapshot{initial, other, other} {
		if member := got.Messages[i].Teammate; member == nil || *member != want {
			t.Errorf("message %d: got %+v, want %+v", i, member, want)
		}
	}
}
