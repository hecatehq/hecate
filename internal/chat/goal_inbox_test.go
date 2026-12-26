package chat

import (
	"context"
	"errors"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/storage"
)

func runStoreGoalInbox(t *testing.T, store Store) {
	t.Helper()
	ctx := t.Context()
	reader := store.(GoalInboxReader)
	if _, err := reader.ListGoalInbox(ctx, 0); err == nil {
		t.Fatal("accepted unbounded inbox")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := reader.ListGoalInbox(cancelled, 1); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled inbox: %v", err)
	}
	initial := TeammateSnapshot{ID: "first", Name: "First", ProjectID: "project", MembershipRevision: "one"}
	owner := TeammateSnapshot{ID: "owner", Name: "Owner", ProjectID: "project", MembershipRevision: "two"}
	latest := owner
	latest.Name = "New name"
	start := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	at := func(us int) time.Time { return start.Add(time.Duration(us) * time.Microsecond) }
	create := func(id string, messages ...Message) {
		t.Helper()
		_, err := store.Create(ctx, Session{
			ID: id, ProjectID: "project", Teammate: &initial, WorkspaceMode: WorkspaceModePersistent,
			Title: "private title", Workspace: "/private", Model: "private", CreatedAt: start,
		})
		if err != nil {
			t.Fatal(err)
		}
		for i, m := range messages {
			m.ID = id + "-" + strconv.Itoa(i)
			m.Content, m.Error, m.RawOutput, m.Context.Workspace = "private", "private", "private", "private"
			if _, err := store.AppendMessage(ctx, id, m); err != nil {
				t.Fatal(err)
			}
		}
	}
	list := func(limit int) []Session {
		t.Helper()
		sessions, err := reader.ListGoalInbox(ctx, limit)
		if err != nil {
			t.Fatal(err)
		}
		return sessions
	}
	root := Message{Role: "user", TurnID: "goal", Teammate: &owner, CreatedAt: start, Context: ContextPacket{GoalID: "goal"}}
	launch := Message{Role: "user", TurnID: "next", Teammate: &latest, CreatedAt: at(1), Context: ContextPacket{GoalID: "goal"}}
	step := Message{Role: "assistant", TurnID: "next", Teammate: &latest, CreatedAt: at(2), CompletedAt: at(3), Status: "completed",
		TaskID: "task", RunID: "run", Context: ContextPacket{GoalOutcome: "continue"}}
	last := step
	last.CreatedAt, last.CompletedAt = at(4), at(100001)
	last.RunID, last.Context.GoalOutcome = "last", "blocked"
	noise := Message{Role: "user", TurnID: "different", Teammate: &initial, CreatedAt: at(900000)}
	create("no-goals", noise)
	create("orphan", launch, last)
	if _, err := store.Create(ctx, Session{ID: "ordinary", ProjectID: "project"}); err != nil {
		t.Fatal(err)
	}
	unbound := root
	unbound.ID, unbound.Teammate = "unbound", nil
	if _, err := store.AppendMessage(ctx, "ordinary", unbound); err != nil {
		t.Fatal(err)
	}
	tooMany := []Message{root, launch}
	for range MaxGoalSteps + 1 {
		tooMany = append(tooMany, last)
	}
	create("overflow", tooMany...)
	if got := list(5); len(got) != 0 {
		t.Fatalf("returned missing or oversized launch: %+v", got)
	}

	create("stale", root, noise)
	other := root
	other.CreatedAt = at(100000)
	create("b", other)
	create("a", other)
	create("latest",
		Message{Role: "user", TurnID: "old", Teammate: &initial, CreatedAt: start, Context: ContextPacket{GoalID: "old"}},
		root, Message{Role: "assistant", TurnID: "goal", Teammate: &owner, CreatedAt: start, Status: "failed"},
		launch, step, last, noise, Message{Role: "assistant", TurnID: "different", Teammate: &initial, CreatedAt: at(999999), Status: "failed"})
	got := list(2)
	if len(got) != 2 || got[0].ID != "latest" || got[1].ID != "a" {
		t.Fatalf("wanted last completion, then first tied launch: %+v", got)
	}
	want := Session{ID: "latest", ProjectID: "project", Teammate: &initial, UpdatedAt: last.CompletedAt, Messages: []Message{root, launch, step, last}}
	if !reflect.DeepEqual(got[0], want) {
		t.Fatalf("unexpected metadata or leaked private fields: %+v", got[0])
	}
	got[0].Teammate.Name = "mutated"
	got[0].Messages[1].Teammate.Name = "mutated"
	again := list(10)
	if len(again) != 4 || !reflect.DeepEqual(again[0], want) || again[2].ID != "b" || again[3].ID != "stale" ||
		len(again[3].Messages) != 1 || !again[3].UpdatedAt.Equal(start) {
		t.Fatalf("unexpected inbox after mutation: %+v", again)
	}

	projectReader := store.(ProjectGoalReader)
	for _, invalid := range []string{"", "  "} {
		if _, err := projectReader.ListProjectGoals(ctx, invalid, 1); !errors.Is(err, errGoalProject) {
			t.Fatalf("blank project %q: %v", invalid, err)
		}
	}
	if _, err := projectReader.ListProjectGoals(ctx, "project", 0); !errors.Is(err, errGoalInboxLimit) {
		t.Fatalf("unbounded project goals: %v", err)
	}
	if _, err := projectReader.ListProjectGoals(cancelled, "project", 1); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled project goals: %v", err)
	}
	// A newer launch by the same teammate in another project must not
	// displace the current project's goal, even with a one-row window.
	foreign := owner
	foreign.ProjectID = "elsewhere"
	if _, err := store.Create(ctx, Session{
		ID: "other-project", ProjectID: foreign.ProjectID, Teammate: &foreign,
		WorkspaceMode: WorkspaceModePersistent, CreatedAt: start,
	}); err != nil {
		t.Fatal(err)
	}
	outside := root
	outside.ID, outside.Teammate, outside.CreatedAt = "outside", &foreign, at(150000)
	if _, err := store.AppendMessage(ctx, "other-project", outside); err != nil {
		t.Fatal(err)
	}
	if got := list(1); len(got) != 1 || got[0].ID != "other-project" {
		t.Fatalf("inbox should include other projects: %+v", got)
	}
	if got, err := projectReader.ListProjectGoals(ctx, "project", 1); err != nil || !reflect.DeepEqual(got, []Session{want}) {
		t.Fatalf("unexpected project window or leaked private fields: %+v, %v", got, err)
	}
	if got, err := projectReader.ListProjectGoals(ctx, "absent", 1); err != nil || len(got) != 0 {
		t.Fatalf("unknown project: %+v, %v", got, err)
	}

	// Never supply an older matching root to repair a dangling continuation.
	// CurrentGoal needs the actual newest root to reject the mismatched link.
	replacement := root
	replacement.TurnID, replacement.Context.GoalID = "replacement", "replacement"
	pending := step
	pending.CreatedAt, pending.CompletedAt = at(200000), time.Time{}
	pending.Status, pending.Context.GoalOutcome = "awaiting_approval", ""
	create("superseded", root, replacement, launch, pending)
	got = list(1)
	if len(got) != 1 || !got[0].UpdatedAt.Equal(pending.CreatedAt) ||
		!reflect.DeepEqual(got[0].Messages, []Message{replacement, launch, pending}) {
		t.Fatalf("unexpected links or pending state: %+v", got)
	}

	// Review the second launch after asking for changes on the first.
	// A later, unrelated assistant message must not become the goal result
	// or have its session status reset by accepting the earlier response.
	first := step
	first.TurnID, first.Teammate, first.Context.GoalOutcome = root.TurnID, &owner, "completed"
	feedback := launch
	feedback.CreatedAt, feedback.Context.GoalReviewTurnID = at(300000), root.TurnID
	report := last
	report.CreatedAt, report.CompletedAt, report.Context.GoalOutcome = at(400000), at(500000), "completed"
	create("review", root, first, feedback, report,
		Message{Role: "assistant", TurnID: "different", Teammate: &initial, CreatedAt: at(600000), Status: "failed"})
	if got := list(1); len(got) != 1 || got[0].ID != "review" || got[0].Messages[1].Context.GoalReviewTurnID != "" {
		t.Fatalf("missing goal or leaked review metadata: %+v", got)
	}
	acceptedAt := at(700000).Format(time.RFC3339Nano)
	if _, err := store.UpdateMessage(ctx, "review", "review-3", func(m *Message) {
		m.Context.GoalAcceptedAt = acceptedAt
	}); err != nil {
		t.Fatal(err)
	}
	saved, ok, err := store.Get(ctx, "review")
	if err != nil || !ok || saved.Status != "failed" || len(saved.Messages) != 5 ||
		saved.Messages[2].Context.GoalReviewTurnID != root.TurnID ||
		saved.Messages[3].Context.GoalAcceptedAt != acceptedAt || saved.Messages[3].Context.GoalOutcome != "completed" ||
		saved.Messages[3].Content != "private" || !saved.Messages[3].CompletedAt.Equal(report.CompletedAt) {
		t.Fatalf("acceptance did not preserve the transcript and session: %+v, %v", saved, err)
	}
	if got := list(1); len(got) != 1 || got[0].ID != "superseded" {
		t.Fatalf("accepted report displaced a pending goal in the inbox: %+v", got)
	}
	if got, err := projectReader.ListProjectGoals(ctx, "project", 1); err != nil || len(got) != 1 || got[0].ID != "superseded" {
		t.Fatalf("accepted report displaced a pending goal in the profile: %+v, %v", got, err)
	}
	replacement.ID, replacement.CreatedAt = "next-goal", at(800000)
	if _, err := store.AppendMessage(ctx, "review", replacement); err != nil {
		t.Fatal(err)
	}
	if got := list(1); len(got) != 1 || got[0].ID != "review" || len(got[0].Messages) != 1 || got[0].Messages[0].TurnID != replacement.TurnID {
		t.Fatalf("acceptance suppressed a later goal: %+v", got)
	}

	// Sparse projections keep enough to identify the helper without
	// disclosing the brief, answer or unrelated context.
	request := step
	request.Context = ContextPacket{GoalOutcome: GoalOutcomeDelegated, GoalDelegateID: initial.ID}
	pending.Teammate, pending.TaskID, pending.RunID = &initial, "helper", "helper-run"
	pending.CreatedAt = at(900000)
	create("delegated", root, launch, request, pending)
	wantHelper := []Message{root, launch, request, pending}
	if got := list(1); len(got) != 1 || !reflect.DeepEqual(got[0].Messages, wantHelper) {
		t.Fatalf("wrong helper metadata: %+v", got)
	}
	if n, err := ReconcileInterruptedTurns(ctx, store, at(950000)); err != nil || n == 0 {
		t.Fatalf("reconcile helper: %d, %v", n, err)
	}
	wantHelper[3].Status, wantHelper[3].Context.GoalOutcome, wantHelper[3].CompletedAt = "cancelled", "interrupted", at(950000)
	if got, err := projectReader.ListProjectGoals(ctx, "project", 1); err != nil || len(got) != 1 || !reflect.DeepEqual(got[0].Messages, wantHelper) {
		t.Fatalf("lost helper on restart: %+v, %v", got, err)
	}
}

func TestSQLiteGoalInboxMigrationAndPlan(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := newSQLiteTestStore(t)
	db := s.client.DB()
	index := storage.BoundedIdentifier(strings.Trim(s.messagesTable, `"`) + "_goal_launch_idx")
	if _, err := db.ExecContext(ctx, `DROP INDEX "`+index+`"`); err != nil {
		t.Fatal(err)
	}
	owner := &TeammateSnapshot{ID: "one", Name: "One", ProjectID: "project", MembershipRevision: "first"}
	if _, err := s.Create(ctx, Session{ID: "legacy", ProjectID: "project", WorkspaceMode: WorkspaceModePersistent, Teammate: owner}); err != nil {
		t.Fatal(err)
	}
	for _, m := range []Message{
		{ID: "ordinary", Role: "user"},
		{ID: "goal", Role: "user", TurnID: "goal", Teammate: owner, Context: ContextPacket{GoalID: "goal"}},
	} {
		if _, err := s.AppendMessage(ctx, "legacy", m); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.ExecContext(ctx, `UPDATE `+s.messagesTable+` SET context_packet='{' WHERE id='ordinary'`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := s.migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := s.ListGoalInbox(ctx, 1); err != nil || len(got) != 1 || got[0].ID != "legacy" {
		t.Fatalf("migrated goals: %+v, %v", got, err)
	}
	for _, projectID := range []string{"", "project"} {
		checkGoalPlan(t, s, index, projectID)
	}
}

func checkGoalPlan(t *testing.T, s *SQLiteStore, index, projectID string) {
	t.Helper()
	query, args := s.goalInboxQuery(projectID, 1)
	rows, err := s.client.DB().QueryContext(t.Context(), "EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	details := strings.Join(plan, "\n")
	if !strings.Contains(details, index) || !strings.Contains(details, "session_id=? AND sequence>? AND sequence<?") {
		t.Fatalf("expected sparse launch and bounded message reads:\n%s", details)
	}
}
