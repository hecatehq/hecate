package projectruntime

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/hecatehq/hecate/internal/agentprofiles"
	"github.com/hecatehq/hecate/internal/storage"
)

func TestTeammateJob_AtomicCreation(t *testing.T) {
	for _, tc := range []struct {
		name      string
		makeStore func(*testing.T) Store
	}{
		{"memory", func(*testing.T) Store { return NewMemoryStore() }},
		{"sqlite", newSQLiteTestStore},
		{"postgres", newPostgresTestStore},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			store := tc.makeStore(t)
			var profiles agentprofiles.Store = agentprofiles.NewMemoryStore()
			if db, ok := store.(*SQLiteStore); ok {
				var err error
				switch c := db.client.(type) {
				case *storage.SQLiteClient:
					profiles, err = agentprofiles.NewSQLiteStore(ctx, c)
				case *storage.PostgresClient:
					profiles, err = agentprofiles.NewPostgresStore(ctx, c)
					t.Cleanup(func() {
						if _, err := c.DB().ExecContext(context.Background(), "DROP TABLE IF EXISTS "+c.QualifiedTable("agent_profiles")); err != nil {
							t.Error(err)
						}
					})
				}
				if err != nil {
					t.Fatal(err)
				}
			}
			if _, err := profiles.Create(ctx, agentprofiles.Profile{ID: "existing", Name: "Original"}); err != nil {
				t.Fatal(err)
			}
			// A collision rolls back the directory insert and never replaces an existing policy.
			if _, err := store.CreateTeammateWithPolicy(ctx, Teammate{ID: "collision", Name: "Test", AgentPresetID: "existing"}, "retry", agentprofiles.Profile{ID: "existing", Name: "Duplicate"}, profiles); err == nil {
				t.Fatal("expected collision")
			}
			if original, ok, err := profiles.Get(ctx, "existing"); err != nil || !ok || original.Name != "Original" {
				t.Fatal("existing policy overwritten")
			}
			if contacts, err := store.ListTeammates(ctx); err != nil || len(contacts) != 0 {
				t.Fatal("directory insert was not rolled back")
			}
			before, err := profiles.List(ctx)
			if err != nil {
				t.Fatal(err)
			}
			create := func(id string) (Teammate, error) {
				p := agentprofiles.Profile{ID: "prof_" + id, Name: "Reviewer", ToolsEnabled: true}
				return store.CreateTeammateWithPolicy(ctx, Teammate{ID: id, Name: "Test", AgentPresetID: p.ID}, "retry", p, profiles)
			}
			var wg sync.WaitGroup
			results := make([]Teammate, 4)
			for i := range results {
				wg.Go(func() {
					result, err := create(fmt.Sprintf("test_%d", i))
					if err != nil {
						t.Error(err)
					}
					results[i] = result
				})
			}
			wg.Wait()
			for _, r := range results {
				if r.ID == "" || r.ID != results[0].ID || r.AgentPresetID != "prof_"+r.ID {
					t.Fatalf("split identity under retry: %+v", results)
				}
			}
			if after, err := profiles.List(ctx); err != nil || len(after) != len(before)+1 {
				t.Fatal("duplicate policies")
			}
			if _, err := store.UpdateTeammate(ctx, Teammate{ID: results[0].ID, Name: "After"}); err != nil {
				t.Fatal(err)
			}
			if db, ok := store.(*SQLiteStore); ok {
				store, err = newSQLStore(ctx, db.client)
				if err != nil {
					t.Fatal(err)
				}
			}
			if again, err := create("later"); err != nil || again.ID != results[0].ID || again.Name != "After" {
				t.Fatalf("retry after edit: %+v %v", again, err)
			}
			if err := store.DeleteTeammate(ctx, results[0].ID); err != nil {
				t.Fatal(err)
			}
			if _, err := create("late"); !errors.Is(err, ErrTeammateJobChanged) {
				t.Fatalf("retry after deletion: %v", err)
			}
			if after, err := profiles.List(ctx); err != nil || len(after) != len(before)+1 {
				t.Fatal("late retry duplicated policy")
			}
		})
	}
}
