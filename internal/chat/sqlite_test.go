package chat

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/agentcontrols"
	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

func newSQLiteTestStore(t *testing.T) *SQLiteStore {
	t.Helper()
	dir := t.TempDir()
	client, err := storage.NewSQLiteClient(context.Background(), storage.SQLiteConfig{
		Path:        filepath.Join(dir, "chat.db"),
		TablePrefix: "test",
	})
	if err != nil {
		t.Fatalf("NewSQLiteClient: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })

	store, err := NewSQLiteStore(context.Background(), client)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	return store
}

func TestSQLiteStoreConformance(t *testing.T) {
	RunConformanceTests(t, "SQLiteStore", func(t *testing.T) Store {
		return newSQLiteTestStore(t)
	})
}

func TestAgentPresetSnapshotJSONPreservesLegacyApprovalSemantics(t *testing.T) {
	t.Parallel()

	legacy := unmarshalAgentPresetSnapshot(`{"id":"legacy","name":"Legacy","tools_enabled":true}`)
	if legacy == nil || legacy.ApprovalPolicy != "" {
		t.Fatalf("legacy snapshot = %#v, want empty approval policy", legacy)
	}
	if legacy.BrowserAllowed != nil || legacy.BrowserInteractionsAllowed != nil || len(legacy.BrowserAllowedOrigins) != 0 {
		t.Fatalf("legacy browser snapshot = %#v, want absent grants", legacy)
	}

	allowed, interactions := false, true
	current := &AgentPresetSnapshot{
		ID:                         "current",
		Name:                       "Current",
		ToolsEnabled:               true,
		ApprovalPolicy:             types.AgentPresetApprovalInherit,
		BrowserAllowed:             &allowed,
		BrowserInteractionsAllowed: &interactions,
		BrowserAllowedOrigins:      []string{"https://app.example.test"},
	}
	decoded := unmarshalAgentPresetSnapshot(marshalAgentPresetSnapshot(current))
	if decoded == nil || decoded.ApprovalPolicy != types.AgentPresetApprovalInherit {
		t.Fatalf("current snapshot = %#v, want explicit inherit", decoded)
	}
	if decoded.BrowserAllowed == nil || *decoded.BrowserAllowed || decoded.BrowserInteractionsAllowed == nil || !*decoded.BrowserInteractionsAllowed || len(decoded.BrowserAllowedOrigins) != 1 || decoded.BrowserAllowedOrigins[0] != "https://app.example.test" {
		t.Fatalf("browser snapshot = %#v, want explicit independent grants and origins", decoded)
	}
}

func TestSQLiteStoreBackfillsWorkspaceOwnerProjection(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := newSQLiteTestStore(t)
	for _, trigger := range store.workspaceOwnerTriggerNames() {
		if _, err := store.client.DB().ExecContext(ctx, `DROP TRIGGER "`+trigger+`"`); err != nil {
			t.Fatalf("drop workspace owner trigger %s: %v", trigger, err)
		}
	}
	if _, err := store.client.DB().ExecContext(ctx, `DROP TABLE `+store.workspaceOwnersTable); err != nil {
		t.Fatalf("drop workspace owner projection: %v", err)
	}
	if _, err := store.Create(ctx, Session{
		ID: "chat_legacy_owner", Workspace: "/workspace/legacy", Status: "completed",
	}); err != nil {
		t.Fatalf("Create: %v", err)
	}
	if _, err := store.AppendMessage(ctx, "chat_legacy_owner", Message{
		ID: "msg_legacy_owner", Role: "assistant", Status: "future_active",
	}); err != nil {
		t.Fatalf("AppendMessage: %v", err)
	}
	if _, err := store.UpdateSession(ctx, "chat_legacy_owner", func(session *Session) {
		session.Status = "completed"
	}); err != nil {
		t.Fatalf("UpdateSession: %v", err)
	}

	migrated, err := newSQLStore(ctx, store.client)
	if err != nil {
		t.Fatalf("newSQLStore migration: %v", err)
	}
	owners, err := migrated.ListWorkspaceOwnerSummaries(ctx, "", 2)
	if err != nil {
		t.Fatalf("ListWorkspaceOwnerSummaries: %v", err)
	}
	if len(owners) != 1 || owners[0] != (WorkspaceOwnerSummary{
		ID: "chat_legacy_owner", Workspace: "/workspace/legacy", Status: "completed", HasPotentialActiveMessage: true,
	}) {
		t.Fatalf("backfilled owners = %+v", owners)
	}
	if _, err := migrated.UpdateMessage(ctx, "chat_legacy_owner", "msg_legacy_owner", func(message *Message) {
		message.Status = "completed"
	}); err != nil {
		t.Fatalf("UpdateMessage(terminal): %v", err)
	}
	owners, err = migrated.ListWorkspaceOwnerSummaries(ctx, "", 2)
	if err != nil {
		t.Fatalf("ListWorkspaceOwnerSummaries(after terminal): %v", err)
	}
	if len(owners) != 0 {
		t.Fatalf("owners after terminal message = %+v, want empty", owners)
	}
	if _, err := migrated.client.DB().ExecContext(ctx,
		`UPDATE `+migrated.messagesTable+` SET status = ? WHERE id = ? AND session_id = ?`,
		"future_from_legacy_writer", "msg_legacy_owner", "chat_legacy_owner",
	); err != nil {
		t.Fatalf("raw legacy message update: %v", err)
	}
	owners, err = migrated.ListWorkspaceOwnerSummaries(ctx, "", 2)
	if err != nil {
		t.Fatalf("ListWorkspaceOwnerSummaries(after raw update): %v", err)
	}
	if len(owners) != 1 || owners[0].ID != "chat_legacy_owner" || !owners[0].HasPotentialActiveMessage {
		t.Fatalf("owners after raw legacy update = %+v, want active message owner", owners)
	}
	now := time.Now().UTC()
	if _, err := migrated.client.DB().ExecContext(ctx, `
		INSERT INTO `+migrated.sessionsTable+` (id, title, workspace, status, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
	`, "chat_z_legacy_insert", "Legacy insert", "/workspace/legacy-insert", "completed", now, now); err != nil {
		t.Fatalf("raw legacy session insert: %v", err)
	}
	if _, err := migrated.client.DB().ExecContext(ctx, `
		INSERT INTO `+migrated.messagesTable+` (
			id, session_id, sequence, role, content, agent_id, agent_name, status,
			exit_code, cost_mode, workspace, diff_stat, diff, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, "msg_legacy_insert", "chat_z_legacy_insert", 0, "assistant", "", "external", "External agent",
		"future_insert_active", 0, "", "/workspace/legacy-insert", "", "", now); err != nil {
		t.Fatalf("raw legacy message insert: %v", err)
	}
	owners, err = migrated.ListWorkspaceOwnerSummaries(ctx, "chat_legacy_owner", 2)
	if err != nil {
		t.Fatalf("ListWorkspaceOwnerSummaries(after raw insert): %v", err)
	}
	if len(owners) != 1 || owners[0].ID != "chat_z_legacy_insert" || !owners[0].HasPotentialActiveMessage {
		t.Fatalf("owners after raw legacy insert = %+v, want inserted active message owner", owners)
	}
}

func TestSQLiteStoreWorkspaceOwnerIndexesUseBoundedProjectionKeys(t *testing.T) {
	t.Parallel()
	store := newSQLiteTestStore(t)
	definitions := map[string]string{
		storage.BoundedIdentifier(strings.Trim(store.workspaceOwnersTable, `"`) + "_active_id_idx"):       "(session_id asc)",
		storage.BoundedIdentifier(strings.Trim(store.messagesTable, `"`) + "_workspace_owner_active_idx"): "(session_id, sequence desc)",
	}
	for name, wantKey := range definitions {
		var definition string
		if err := store.client.DB().QueryRowContext(t.Context(), `
			SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?
		`, name).Scan(&definition); err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		keyDefinition := strings.Join(strings.Fields(strings.ToLower(definition)), " ")
		if before, _, ok := strings.Cut(keyDefinition, " where "); ok {
			keyDefinition = before
		}
		if open := strings.LastIndex(keyDefinition, "("); open >= 0 {
			keyDefinition = strings.TrimSpace(keyDefinition[open:])
		}
		if keyDefinition != wantKey {
			t.Fatalf("index %s = %s, want bounded key %s", name, definition, wantKey)
		}
	}
}

func TestSQLiteStoreMigratesAgentFailureWithoutGuessingLegacyKind(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := newSQLiteTestStore(t)
	if _, err := store.Create(ctx, Session{ID: "old", Title: "old", AgentID: "claude_code"}); err != nil {
		t.Fatal(err)
	}
	const legacy = "Authentication required (claude_code_auth_required)"
	if _, err := store.AppendMessage(ctx, "old", Message{ID: "old_fail", Role: "assistant", Status: "failed", Error: legacy}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.client.DB().ExecContext(ctx, "ALTER TABLE "+store.messagesTable+" DROP COLUMN agent_failure_kind"); err != nil {
		t.Fatal(err)
	}
	migrated, err := newSQLStore(ctx, store.client)
	if err != nil {
		t.Fatal(err)
	}
	got, ok, err := migrated.Get(ctx, "old")
	if err != nil || !ok || len(got.Messages) != 1 || got.Messages[0].Error != legacy || got.Messages[0].AgentFailureKind != "" {
		t.Fatalf("legacy message after migration: ok=%v messages=%+v err=%v", ok, got.Messages, err)
	}
}

func TestSQLiteStoreMigratesProviderInstanceColumn(t *testing.T) {
	t.Parallel()

	store := newSQLiteTestStore(t)
	if _, err := store.Create(context.Background(), Session{ID: "chat_legacy_generation", Title: "Legacy", AgentID: DefaultAgentID}); err != nil {
		t.Fatalf("Create legacy session: %v", err)
	}
	if _, err := store.AppendMessage(context.Background(), "chat_legacy_generation", Message{
		ID:      "msg_legacy_generation",
		Role:    "user",
		Content: "preserve me",
	}); err != nil {
		t.Fatalf("AppendMessage legacy row: %v", err)
	}
	if _, err := store.client.DB().ExecContext(context.Background(), "ALTER TABLE "+store.messagesTable+" DROP COLUMN provider_instance"); err != nil {
		t.Fatalf("drop provider_instance test column: %v", err)
	}
	exists, err := store.columnExists(context.Background(), store.messagesTable, "provider_instance")
	if err != nil || exists {
		t.Fatalf("column before migration exists=%v err=%v, want absent", exists, err)
	}

	migrated, err := newSQLStore(context.Background(), store.client)
	if err != nil {
		t.Fatalf("newSQLStore migration: %v", err)
	}
	exists, err = migrated.columnExists(context.Background(), migrated.messagesTable, "provider_instance")
	if err != nil || !exists {
		t.Fatalf("column after migration exists=%v err=%v, want present", exists, err)
	}
	got, ok, err := migrated.Get(context.Background(), "chat_legacy_generation")
	if err != nil || !ok {
		t.Fatalf("Get legacy session after migration: found=%v err=%v", ok, err)
	}
	if len(got.Messages) != 1 || got.Messages[0].Content != "preserve me" || got.Messages[0].ProviderInstance.Valid() {
		t.Fatalf("legacy message after migration = %+v, want preserved row with empty provider instance", got.Messages)
	}
}

func TestSQLiteStoreMigratesAvailableCommandsAuthorityColumn(t *testing.T) {
	t.Parallel()

	store := newSQLiteTestStore(t)
	if _, err := store.Create(context.Background(), Session{
		ID:                "chat_legacy_commands",
		Title:             "Legacy commands",
		AgentID:           "claude_code",
		Workspace:         "/tmp/hecate",
		AvailableCommands: []agentcontrols.Command{{Name: "goal"}},
	}); err != nil {
		t.Fatalf("Create legacy session: %v", err)
	}
	if _, err := store.client.DB().ExecContext(context.Background(), "ALTER TABLE "+store.sessionsTable+" DROP COLUMN available_commands_authoritative"); err != nil {
		t.Fatalf("drop available_commands_authoritative test column: %v", err)
	}
	exists, err := store.columnExists(context.Background(), store.sessionsTable, "available_commands_authoritative")
	if err != nil || exists {
		t.Fatalf("column before migration exists=%v err=%v, want absent", exists, err)
	}

	migrated, err := newSQLStore(context.Background(), store.client)
	if err != nil {
		t.Fatalf("newSQLStore migration: %v", err)
	}
	exists, err = migrated.columnExists(context.Background(), migrated.sessionsTable, "available_commands_authoritative")
	if err != nil || !exists {
		t.Fatalf("column after migration exists=%v err=%v, want present", exists, err)
	}
	got, ok, err := migrated.Get(context.Background(), "chat_legacy_commands")
	if err != nil || !ok {
		t.Fatalf("Get legacy session after migration: found=%v err=%v", ok, err)
	}
	if got.AvailableCommandsAuthoritative || len(got.AvailableCommands) != 1 || got.AvailableCommands[0].Name != "goal" {
		t.Fatalf("legacy session after migration = %#v, want commands preserved with non-authoritative default", got)
	}
}

func TestSQLiteStorePersistsAcrossInstances(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "chat.db")
	client, err := storage.NewSQLiteClient(context.Background(), storage.SQLiteConfig{
		Path:        path,
		TablePrefix: "test",
	})
	if err != nil {
		t.Fatalf("NewSQLiteClient: %v", err)
	}
	store, err := NewSQLiteStore(context.Background(), client)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	if _, err := store.Create(context.Background(), Session{
		ID:              "chat_1",
		Title:           "Persist me",
		ProjectID:       "proj_sqlite",
		AgentID:         "cursor_agent",
		Workspace:       "/tmp/hecate",
		WorkspaceMode:   WorkspaceModeInPlace,
		WorkspaceBranch: "feature/sqlite",
	}); err != nil {
		t.Fatalf("Create: %v", err)
	}
	if _, err := store.AppendMessage(context.Background(), "chat_1", Message{
		ID:               "msg_1",
		TurnID:           "turn_external_1",
		Role:             "user",
		Content:          "hello",
		ProviderInstance: types.ProviderInstanceIdentity{ID: "runtime-before-update", Kind: types.ProviderInstanceIdentityRuntime},
	}); err != nil {
		t.Fatalf("AppendMessage: %v", err)
	}
	wantProviderInstance := types.ProviderInstanceIdentity{ID: "configuration-after-update", Kind: types.ProviderInstanceIdentityConfiguration}
	if _, err := store.UpdateMessage(context.Background(), "chat_1", "msg_1", func(message *Message) {
		message.ProviderInstance = wantProviderInstance
	}); err != nil {
		t.Fatalf("UpdateMessage provider instance: %v", err)
	}
	if _, err := store.AppendMessage(context.Background(), "chat_1", Message{
		ID:            "msg_2",
		TurnID:        "turn_external_1",
		ExecutionMode: ExecutionModeExternalAgent,
		Role:          "assistant",
		Content:       "hello from cursor",
		Context: ContextPacket{
			Version:       "chat.context.v1",
			ExecutionMode: ExecutionModeExternalAgent,
			Workspace:     "/tmp/hecate",
			MessageCount:  2,
			Refs:          &ContextRefs{SessionID: "chat_1", TurnID: "turn_external_1", MessageID: "msg_2"},
			Sources: []ContextSource{
				{
					Kind:  "adapter_session",
					Label: "Cursor Agent ACP session",
					Trust: "adapter",
				},
			},
			Items: []ContextItem{
				{
					Kind:       "external_agent_session",
					TrustLevel: "runtime_state",
					Origin:     "adapter:Cursor Agent",
					Title:      "Cursor Agent ACP session",
					Body:       "Hecate cannot inspect the external agent private prompt.",
					Included:   true,
				},
			},
		},
	}); err != nil {
		t.Fatalf("AppendMessage assistant: %v", err)
	}
	if err := client.Close(); err != nil {
		t.Fatalf("Close first client: %v", err)
	}

	client, err = storage.NewSQLiteClient(context.Background(), storage.SQLiteConfig{
		Path:        path,
		TablePrefix: "test",
	})
	if err != nil {
		t.Fatalf("NewSQLiteClient reopen: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })
	reopened, err := NewSQLiteStore(context.Background(), client)
	if err != nil {
		t.Fatalf("NewSQLiteStore reopen: %v", err)
	}
	got, ok, err := reopened.Get(context.Background(), "chat_1")
	if err != nil || !ok {
		t.Fatalf("Get after reopen: ok=%v err=%v", ok, err)
	}
	if got.ProjectID != "proj_sqlite" || got.AgentID != "cursor_agent" || got.WorkspaceMode != WorkspaceModeInPlace || got.WorkspaceBranch != "feature/sqlite" || got.Messages[0].Content != "hello" {
		t.Fatalf("reopened session mismatch: %+v", got)
	}
	if got.Messages[0].ProviderInstance != wantProviderInstance {
		t.Fatalf("reopened provider instance = %+v, want %+v", got.Messages[0].ProviderInstance, wantProviderInstance)
	}
	if len(got.Messages) != 2 || got.Messages[0].TurnID != "turn_external_1" || got.Messages[1].TurnID != "turn_external_1" || got.Messages[1].Context.Refs == nil || got.Messages[1].Context.Refs.TurnID != "turn_external_1" || got.Messages[1].Context.Version != "chat.context.v1" || got.Messages[1].Context.Sources[0].Label != "Cursor Agent ACP session" || got.Messages[1].Context.Items[0].Kind != "external_agent_session" {
		t.Fatalf("reopened context packet mismatch: %+v", got.Messages)
	}
}

func TestSQLiteStoreMigratesTurnIDWithoutReinterpretingRunID(t *testing.T) {
	t.Parallel()

	store := newSQLiteTestStore(t)
	if _, err := store.Create(context.Background(), Session{ID: "chat_old_fake_run", Title: "Old fake run", AgentID: DefaultAgentID}); err != nil {
		t.Fatalf("Create session: %v", err)
	}
	if _, err := store.AppendMessage(context.Background(), "chat_old_fake_run", Message{
		ID:      "msg_old_fake_run",
		RunID:   "model_run_old",
		Role:    "assistant",
		Content: "old direct response",
	}); err != nil {
		t.Fatalf("AppendMessage old row: %v", err)
	}
	if _, err := store.client.DB().ExecContext(context.Background(), "ALTER TABLE "+store.messagesTable+" DROP COLUMN turn_id"); err != nil {
		t.Fatalf("drop turn_id test column: %v", err)
	}

	migrated, err := newSQLStore(context.Background(), store.client)
	if err != nil {
		t.Fatalf("newSQLStore migration: %v", err)
	}
	got, ok, err := migrated.Get(context.Background(), "chat_old_fake_run")
	if err != nil || !ok {
		t.Fatalf("Get old session after migration: found=%v err=%v", ok, err)
	}
	if len(got.Messages) != 1 || got.Messages[0].TurnID != "" || got.Messages[0].RunID != "model_run_old" {
		t.Fatalf("old message after migration = %+v, want empty turn id without run-id reinterpretation", got.Messages)
	}
}

func TestSQLiteStoreMessageRequestSurvivesRestartAndReclaimsPendingOwner(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	client, err := storage.NewSQLiteClient(context.Background(), storage.SQLiteConfig{
		Path:        filepath.Join(dir, "chat-idempotency.db"),
		TablePrefix: "test",
	})
	if err != nil {
		t.Fatalf("NewSQLiteClient: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })

	first, err := NewSQLiteStore(context.Background(), client)
	if err != nil {
		t.Fatalf("NewSQLiteStore first: %v", err)
	}
	if _, err := first.Create(context.Background(), Session{ID: "chat_restart", AgentID: DefaultAgentID}); err != nil {
		t.Fatalf("Create: %v", err)
	}
	fingerprint := messageRequestTestFingerprint("persisted payload")
	committedClaim, err := first.ClaimMessageRequest(context.Background(), "chat_restart", "queued-committed", fingerprint)
	if err != nil {
		t.Fatalf("ClaimMessageRequest committed: %v", err)
	}
	if _, err := first.CommitMessageRequest(context.Background(), committedClaim.Lease, Message{ID: "msg_persisted", Role: "user", Content: "persist me"}); err != nil {
		t.Fatalf("CommitMessageRequest: %v", err)
	}
	interrupted, err := first.ClaimMessageRequest(context.Background(), "chat_restart", "queued-interrupted", fingerprint)
	if err != nil {
		t.Fatalf("ClaimMessageRequest interrupted: %v", err)
	}

	// A second store may be another live runtime: it must replay committed keys
	// but must not steal a fresh pre-dispatch reservation.
	restarted, err := newSQLStore(context.Background(), client)
	if err != nil {
		t.Fatalf("newSQLStore restart: %v", err)
	}
	replay, err := restarted.ClaimMessageRequest(context.Background(), "chat_restart", "queued-committed", fingerprint)
	if err != nil {
		t.Fatalf("ClaimMessageRequest replay after restart: %v", err)
	}
	if !replay.Replay || len(replay.Session.Messages) != 1 || replay.Session.Messages[0].ID != "msg_persisted" {
		t.Fatalf("restart replay = %+v, want persisted authoritative session", replay)
	}
	waitCtx, cancelWait := context.WithTimeout(context.Background(), 60*time.Millisecond)
	_, err = restarted.ClaimMessageRequest(waitCtx, "chat_restart", "queued-interrupted", fingerprint)
	cancelWait()
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("fresh foreign ClaimMessageRequest error = %v, want deadline without takeover", err)
	}
	if _, err := client.DB().ExecContext(
		context.Background(),
		"UPDATE "+first.messageRequestsTable+" SET updated_at = ? WHERE session_id = ? AND client_request_id = ?",
		time.Now().UTC().Add(-messageRequestStaleAfter-time.Minute),
		"chat_restart",
		"queued-interrupted",
	); err != nil {
		t.Fatalf("expire pending message request: %v", err)
	}
	reclaimed, err := restarted.ClaimMessageRequest(context.Background(), "chat_restart", "queued-interrupted", fingerprint)
	if err != nil {
		t.Fatalf("ClaimMessageRequest reclaim after restart: %v", err)
	}
	if reclaimed.Replay || reclaimed.Lease.Empty() {
		t.Fatalf("restart reclaim = %+v, want fresh lease", reclaimed)
	}
	if _, err := restarted.CommitMessageRequest(context.Background(), reclaimed.Lease, Message{ID: "msg_reclaimed_owner", Role: "user", Content: "reclaimed once"}); err != nil {
		t.Fatalf("reclaimed owner commit: %v", err)
	}
	if _, err := first.CommitMessageRequest(context.Background(), interrupted.Lease, Message{ID: "msg_stale_owner", Role: "user", Content: "must not append"}); !errors.Is(err, ErrMessageRequestLeaseInvalid) {
		t.Fatalf("stale owner commit error = %v, want invalid lease", err)
	}
	got, ok, err := restarted.Get(context.Background(), "chat_restart")
	if err != nil || !ok {
		t.Fatalf("Get after stale owner: found=%v err=%v", ok, err)
	}
	if len(got.Messages) != 2 || got.Messages[1].ID != "msg_reclaimed_owner" {
		t.Fatalf("messages after stale owner = %+v, want only committed and reclaimed rows", got.Messages)
	}
	if err := restarted.ReleaseMessageRequest(context.Background(), reclaimed.Lease); err != nil {
		t.Fatalf("ReleaseMessageRequest: %v", err)
	}
}
