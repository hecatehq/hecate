package projectruntime

import (
	"errors"
	"fmt"
	"testing"
	"time"
)

func TestStoreConformance_TeammateMessages(t *testing.T) {
	t.Parallel()
	for name, open := range map[string]func(*testing.T) Store{
		"memory": func(*testing.T) Store { return NewMemoryStore() },
		"sqlite": newSQLiteTestStore, "postgres": newPostgresTestStore,
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			s := open(t)
			a, b := shareMember(t, s, "A"), shareMember(t, s, "B")
			m := TeammateMessage{ID: "first", TaskID: "task", RunID: "run", Digest: "hash", Source: a, Recipient: b, CreatedAt: time.Now().UTC().Truncate(time.Microsecond)}
			for _, change := range []func(*TeammateMessage){
				func(x *TeammateMessage) { x.Source = x.Recipient },
				func(x *TeammateMessage) { x.Recipient.ProjectID = "different" },
				func(x *TeammateMessage) { x.Source.MembershipRevision = "old" },
				func(x *TeammateMessage) { x.Recipient.MembershipRevision = "old" },
			} {
				x := m
				change(&x)
				if err := s.DeliverTeammateMessage(ctx, x); err == nil {
					t.Fatal("accepted invalid delivery")
				}
			}
			if err := s.DeliverTeammateMessage(ctx, m); err != nil {
				t.Fatal(err)
			}
			if sqlStore, ok := s.(*SQLiteStore); ok {
				var err error
				s, err = newSQLStore(ctx, sqlStore.client)
				if err != nil {
					t.Fatal(err)
				}
			}
			got, err := s.ListTeammateMessages(ctx, b)
			if err != nil || len(got) != 1 || got[0].Digest != m.Digest || got[0].ID != m.ID || !got[0].CreatedAt.Equal(m.CreatedAt) {
				t.Fatalf("after reopen: %+v %v", got, err)
			}
			if err := s.DismissTeammateMessage(ctx, a, m.ID); !errors.Is(err, ErrNotFound) {
				t.Fatalf("wrong owner: %v", err)
			}
			m.ID = "second"
			if err := s.DeliverTeammateMessage(ctx, m); !errors.Is(err, ErrMessageQueued) {
				t.Fatalf("duplicate run: %v", err)
			}
			if err := s.DismissTeammateMessage(ctx, b, "first"); err != nil {
				t.Fatal(err)
			}
			if err := s.DismissTeammateMessage(ctx, b, "first"); !errors.Is(err, ErrNotFound) {
				t.Fatal("stale dismissal accepted")
			}
			for i := range MailboxLimit - 1 {
				m.ID = fmt.Sprint(i)
				m.RunID = m.ID
				if err := s.DeliverTeammateMessage(ctx, m); err != nil {
					t.Fatal(err)
				}
			}
			start := make(chan struct{})
			result := make(chan error, 2)
			for _, sender := range []RosterMember{a, shareMember(t, s, "C")} {
				x := m
				x.Source = sender
				x.ID = sender.TeammateID
				x.RunID = x.ID
				go func() {
					<-start
					result <- s.DeliverTeammateMessage(ctx, x)
				}()
			}
			close(start)
			x, y := <-result, <-result
			if !(x == nil && errors.Is(y, ErrMailboxFull) || y == nil && errors.Is(x, ErrMailboxFull)) {
				t.Fatalf("last slot: %v %v", x, y)
			}
			b.RoleID = "different"
			current, err := s.UpsertRosterMember(ctx, b)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := s.ListTeammateMessages(ctx, b); !errors.Is(err, ErrRosterChanged) {
				t.Fatalf("old revision: %v", err)
			}
			if rows, err := s.ListTeammateMessages(ctx, current); err != nil || len(rows) != 0 {
				t.Fatalf("stale mail returned: %v %v", rows, err)
			}
			m.Recipient = current
			if err := s.DeliverTeammateMessage(ctx, m); err != nil {
				t.Fatal(err)
			}
			if err := s.DeleteRosterMember(ctx, a.ProjectID, a.TeammateID); err != nil {
				t.Fatal(err)
			}
			if rows, err := s.ListTeammateMessages(ctx, current); err != nil || len(rows) != 0 {
				t.Fatalf("sender left: %v %v", rows, err)
			}
			if sqlStore, ok := s.(*SQLiteStore); ok {
				var n int
				if err := sqlStore.client.DB().QueryRowContext(ctx, "SELECT COUNT(*) FROM "+sqlStore.messagesTable).Scan(&n); err != nil || n != 0 {
					t.Fatalf("stored references: %d %v", n, err)
				}
			}
		})
	}
}
