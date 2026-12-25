package projectruntime

import (
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"
)

func TestStoreConformance_LessonShares(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		new  func(*testing.T) Store
	}{
		{"memory", func(*testing.T) Store { return NewMemoryStore() }},
		{"sqlite", newSQLiteTestStore},
		{"postgres", newPostgresTestStore},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			s := tc.new(t)
			for _, check := range []struct {
				name string
				run  func(*testing.T, Store)
			}{
				{"review and withdrawal", testShareLifecycle},
				{"source edits", testShareEdits},
				{"membership fences", testShareMembership},
				{"competing edits", testShareCAS},
				{"capacity", testShareCapacity},
			} {
				t.Run(check.name, func(t *testing.T) { check.run(t, s) })
				if _, err := s.Clear(t.Context()); err != nil {
					t.Fatal(err)
				}
				assertNoStoredShares(t, s)
			}
			if sqlStore, ok := s.(*SQLiteStore); ok {
				t.Run("migration and reopen", func(t *testing.T) { testShareMigration(t, sqlStore) })
			}
		})
	}
}

func shareMember(t *testing.T, s Store, id string) RosterMember {
	t.Helper()
	ctx := t.Context()
	if _, err := s.CreateTeammate(ctx, Teammate{ID: id, Name: id}); err != nil {
		t.Fatal(err)
	}
	m, err := s.UpsertRosterMember(ctx, RosterMember{ProjectID: "one", TeammateID: id, RoleID: "review"})
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func shareFixture(t *testing.T, s Store, src, dst RosterMember) (LessonShare, TeammateMemory) {
	t.Helper()
	now := time.Now().UTC().Truncate(time.Second).Add(987654321 * time.Nanosecond)
	g := LessonShare{ID: src.TeammateID + "-" + dst.TeammateID, Source: src, Recipient: dst, LessonID: "lesson", Version: 1,
		CreatedAt: now, ExpiresAt: now.Add(time.Hour)}
	book := TeammateMemory{Revision: "initial", Lessons: []TeammateLesson{{
		ID: g.LessonID, Versions: []TeammateLessonVersion{{Text: "private text", Source: "operator",
			CreatedAt: now, ExpiresAt: g.ExpiresAt, MembershipRevision: src.MembershipRevision}},
	}}}
	g.Digest = g.VersionDigest(book.Lessons[0].Versions[0])
	if err := s.CompareAndSetTeammateMemory(t.Context(), src, "", book); err != nil {
		t.Fatal(err)
	}
	return g, book
}

func assertShares(t *testing.T, s Store, m RosterMember, incoming bool, want ...LessonShare) {
	t.Helper()
	got, err := s.ListLessonShares(t.Context(), m, incoming)
	if err != nil || len(got) != len(want) {
		t.Fatalf("incoming=%t for %s: %d shares, %v; want %d", incoming, m.TeammateID, len(got), err, len(want))
	}
	for i, g := range want {
		g.Source.UpdatedAt, g.Recipient.UpdatedAt = time.Time{}, time.Time{}
		if !reflect.DeepEqual(got[i], g) {
			t.Fatalf("share %d: %+v, want %+v", i, got[i], g)
		}
	}
}

// A hidden dangling pointer is not sufficient after erasing an endpoint.
func assertNoStoredShares(t *testing.T, s Store) {
	t.Helper()
	switch s := s.(type) {
	case *MemoryStore:
		if len(s.shares) != 0 || len(s.shareIDs) != 0 {
			t.Fatal("share references survived removal")
		}
	case *SQLiteStore:
		var count int
		if err := s.client.DB().QueryRowContext(t.Context(), "SELECT count(*) FROM "+s.sharesTable).Scan(&count); err != nil || count != 0 {
			t.Fatalf("stored share count = %d, %v", count, err)
		}
	}
}

func testShareLifecycle(t *testing.T, s Store) {
	ctx := t.Context()
	a, b := shareMember(t, s, "A"), shareMember(t, s, "B")
	g, book := shareFixture(t, s, a, b)
	for _, change := range []func(*LessonShare){
		func(r *LessonShare) { r.Recipient = a },
		func(r *LessonShare) { r.Recipient.ProjectID = "elsewhere" },
		func(r *LessonShare) { r.Source.ProjectID = "" },
		func(r *LessonShare) { r.Recipient.MembershipRevision = "old" },
		func(r *LessonShare) { r.Source.RoleID = "wrong" },
		func(r *LessonShare) { r.Version++ },
		func(r *LessonShare) { r.LessonID = "unknown" },
		func(r *LessonShare) { r.Generation = "old" },
		func(r *LessonShare) { r.ExpiresAt = time.Time{} },
		func(r *LessonShare) { r.Digest = "" },
		func(r *LessonShare) { r.Digest = "incorrect" },
	} {
		invalid := g
		change(&invalid)
		if err := s.CompareAndSetLessonShare(ctx, invalid, "initial", "invalid", false); err == nil {
			t.Fatalf("accepted invalid grant: %+v", invalid)
		}
	}
	assertNoStoredShares(t, s)
	assertNotebook(t, s, a, book)
	if err := s.CompareAndSetLessonShare(ctx, g, "initial", "approved", false); err != nil {
		t.Fatal(err)
	}
	book.Revision = "approved"
	assertNotebook(t, s, a, book)
	assertNotebook(t, s, b, TeammateMemory{})
	assertShares(t, s, a, false, g)
	assertShares(t, s, a, true)
	assertShares(t, s, b, true, g)
	assertShares(t, s, b, false)
	other := g
	other.ID = "other"
	for _, tc := range []struct {
		ref      LessonShare
		revision string
		retire   bool
	}{
		{g, "initial", true}, {other, "approved", true}, {other, "approved", false},
	} {
		if err := s.CompareAndSetLessonShare(ctx, tc.ref, tc.revision, "invalid", tc.retire); !errors.Is(err, ErrMemoryChanged) {
			t.Fatalf("stale or duplicate change: %v", err)
		}
	}
	other.Recipient, other.ID = shareMember(t, s, "C"), g.ID
	other.Digest = other.VersionDigest(book.Lessons[0].Versions[0])
	if err := s.CompareAndSetLessonShare(ctx, other, "approved", "invalid", false); !errors.Is(err, ErrMemoryChanged) {
		t.Fatalf("duplicate reference id: %v", err)
	}
	assertNotebook(t, s, a, book)
	assertShares(t, s, a, false, g)
	if err := s.CompareAndSetLessonShare(ctx, g, "approved", "withdrawn", true); err != nil {
		t.Fatal(err)
	}
	book.Revision = "withdrawn"
	assertNotebook(t, s, a, book)
	assertNoStoredShares(t, s)
	if err := s.CompareAndSetLessonShare(ctx, g, "initial", "replay", false); !errors.Is(err, ErrMemoryChanged) {
		t.Fatalf("stale grant after withdrawal: %v", err)
	}
}

func testShareEdits(t *testing.T, s Store) {
	ctx := t.Context()
	a, b := shareMember(t, s, "A"), shareMember(t, s, "B")
	g, book := shareFixture(t, s, a, b)
	for i, edit := range []func(*TeammateMemory){
		func(m *TeammateMemory) { m.Lessons[0].Paused = true },
		func(m *TeammateMemory) { m.Lessons[0].Versions[0].Text = "unreviewed in-place change" },
		func(m *TeammateMemory) { m.Lessons[0].RecallGeneration = "new" },
		func(m *TeammateMemory) { m.Lessons[0].EvidenceStale = true },
		func(m *TeammateMemory) {
			m.Lessons[0].Versions = append(m.Lessons[0].Versions, m.Lessons[0].Versions[0])
		},
		func(m *TeammateMemory) { m.Lessons = nil },
	} {
		g.ID = fmt.Sprintf("grant%d", i)
		if err := s.CompareAndSetLessonShare(ctx, g, book.Revision, g.ID, false); err != nil {
			t.Fatal(err)
		}
		book.Revision = "unrelated" + g.ID
		if err := s.CompareAndSetTeammateMemory(ctx, a, g.ID, book); err != nil {
			t.Fatal(err)
		}
		assertShares(t, s, b, true, g)
		changed := book.clone()
		edit(&changed)
		changed.Revision = "edit" + g.ID
		if err := s.CompareAndSetTeammateMemory(ctx, a, book.Revision, changed); err != nil {
			t.Fatal(err)
		}
		assertNoStoredShares(t, s)
		book.Revision = "restored" + g.ID
		if err := s.CompareAndSetTeammateMemory(ctx, a, changed.Revision, book); err != nil {
			t.Fatal(err)
		}
		assertShares(t, s, b, true)
	}
}

func testShareMembership(t *testing.T, s Store) {
	ctx := t.Context()
	a, b := shareMember(t, s, "A"), shareMember(t, s, "B")
	g, book := shareFixture(t, s, a, b)
	approve := func(prev, next string) {
		t.Helper()
		g.ID, g.Recipient = next, b
		g.Digest = g.VersionDigest(book.Lessons[0].Versions[0])
		if err := s.CompareAndSetLessonShare(ctx, g, prev, next, false); err != nil {
			t.Fatal(err)
		}
	}
	approve("initial", "first")
	old := b
	for _, role := range []string{"qa", "review"} {
		b.RoleID = role
		var err error
		if b, err = s.UpsertRosterMember(ctx, b); err != nil {
			t.Fatal(err)
		}
		assertShares(t, s, a, false)
		assertShares(t, s, b, true)
	}
	if got, err := s.ListLessonShares(ctx, old, true); !errors.Is(err, ErrRosterChanged) || len(got) != 0 {
		t.Fatalf("read from old membership: %+v, %v", got, err)
	}
	approve("first", "current")
	if err := s.CompareAndSetRosterRemoval(ctx, b, &RosterRemoval{Mode: RosterRemovalFinish, Runs: []RosterRunRef{{TaskID: "task", RunID: "run"}}}); err != nil {
		t.Fatal(err)
	}
	assertShares(t, s, a, false)
	if err := s.CompareAndSetLessonShare(ctx, g, "current", "new", false); !errors.Is(err, ErrRosterChanged) {
		t.Fatalf("departing recipient: %v", err)
	}
	if err := s.DeleteRosterMember(ctx, b.ProjectID, b.TeammateID); err != nil {
		t.Fatal(err)
	}
	assertNoStoredShares(t, s)
	var err error
	if b, err = s.UpsertRosterMember(ctx, b); err != nil {
		t.Fatal(err)
	}
	assertShares(t, s, b, true)
	approve("current", "rejoined")
	if err := s.CompareAndSetRosterRemoval(ctx, a, nil); err != nil {
		t.Fatal(err)
	}
	assertNoStoredShares(t, s)
	assertShares(t, s, b, true)
}

func testShareCAS(t *testing.T, s Store) {
	ctx := t.Context()
	a, b := shareMember(t, s, "A"), shareMember(t, s, "B")
	g, book := shareFixture(t, s, a, b)
	book.Revision = "edited"
	book.Lessons[0].Paused = true
	result := make(chan error, 1)
	go func() { result <- s.CompareAndSetLessonShare(ctx, g, "initial", "grant", false) }()
	edit, grant := s.CompareAndSetTeammateMemory(ctx, a, "initial", book), <-result
	switch {
	case edit == nil && errors.Is(grant, ErrMemoryChanged):
		assertNoStoredShares(t, s)
	case grant == nil && errors.Is(edit, ErrMemoryChanged):
		assertShares(t, s, b, true, g)
	default:
		t.Fatalf("competing edit and approval: %v, %v", edit, grant)
	}
}

func testShareCapacity(t *testing.T, s Store) {
	ctx := t.Context()
	a, b := shareMember(t, s, "A"), shareMember(t, s, "B")
	g, book := shareFixture(t, s, a, b)
	revision := "initial"
	for i := range LessonShareLimit {
		g.Recipient = shareMember(t, s, fmt.Sprintf("recipient%d", i))
		g.ID = g.Recipient.TeammateID
		g.Digest = g.VersionDigest(book.Lessons[0].Versions[0])
		if err := s.CompareAndSetLessonShare(ctx, g, revision, g.ID, false); err != nil {
			t.Fatal(err)
		}
		revision = g.ID
	}
	previous := g.Recipient
	g.Recipient, g.ID = b, "full"
	g.Digest = g.VersionDigest(book.Lessons[0].Versions[0])
	if err := s.CompareAndSetLessonShare(ctx, g, revision, "over", false); !errors.Is(err, ErrInvalid) {
		t.Fatalf("outgoing capacity: %v", err)
	}
	previous.RoleID = "changed"
	if _, err := s.UpsertRosterMember(ctx, previous); err != nil {
		t.Fatal(err)
	}
	if err := s.CompareAndSetLessonShare(ctx, g, revision, "at-limit", false); err != nil {
		t.Fatalf("stale role still occupies a slot: %v", err)
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	for i := range LessonShareLimit {
		ref, _ := shareFixture(t, s, shareMember(t, s, fmt.Sprintf("source%d", i)), b)
		if i < LessonShareLimit-2 {
			if err := s.CompareAndSetLessonShare(ctx, ref, "initial", "granted", false); err != nil {
				t.Fatal(err)
			}
			continue
		}
		go func() {
			<-start
			results <- s.CompareAndSetLessonShare(ctx, ref, "initial", "granted", false)
		}()
	}
	close(start)
	x, y := <-results, <-results
	if !(x == nil && errors.Is(y, ErrInvalid) || y == nil && errors.Is(x, ErrInvalid)) {
		t.Fatalf("two senders for last slot: %v, %v", x, y)
	}
	if got, err := s.ListLessonShares(ctx, b, true); err != nil || len(got) != LessonShareLimit {
		t.Fatalf("incoming capacity = %d, %v", len(got), err)
	}
}

func testShareMigration(t *testing.T, s *SQLiteStore) {
	ctx := t.Context()
	a, b := shareMember(t, s, "A"), shareMember(t, s, "B")
	g, book := shareFixture(t, s, a, b)
	if _, err := s.client.DB().ExecContext(ctx, "DROP TABLE "+s.sharesTable); err != nil {
		t.Fatal(err)
	}
	reopen := func() *SQLiteStore {
		t.Helper()
		store, err := newSQLStore(ctx, s.client)
		if err != nil {
			t.Fatal(err)
		}
		return store
	}
	migrated := reopen()
	assertNotebook(t, migrated, a, book)
	assertShares(t, migrated, b, true)
	if err := migrated.CompareAndSetLessonShare(ctx, g, "initial", "confirmed", false); err != nil {
		t.Fatal(err)
	}
	reopened := reopen()
	assertShares(t, reopened, b, true, g)
	refs, err := reopened.lessonShares(ctx, reopened.client.DB(), b, true, g.ExpiresAt)
	if err != nil || len(refs.live) != 0 || len(refs.stale) != 1 {
		t.Fatalf("expiration boundary: %+v, %v", refs, err)
	}
	if _, err := reopened.DeleteProject(ctx, "one"); err != nil {
		t.Fatal(err)
	}
	assertNoStoredShares(t, reopened)
}
