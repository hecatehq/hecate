package taskstate

import (
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func runStoreWaitingApprovals(t *testing.T, store Store) {
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Microsecond)
	for i, id := range []string{"a", "b", "c", "d"} {
		status := "awaiting_approval"
		if id == "d" {
			status = "cancelled"
		}
		if _, err := store.CreateTask(ctx, types.Task{ID: id, Status: status, CreatedAt: now, UpdatedAt: now}); err != nil {
			t.Fatal(err)
		}
		if _, err := store.CreateRun(ctx, types.TaskRun{TaskID: id, ID: "run" + id, Status: status, Number: 1, StartedAt: now}); err != nil {
			t.Fatal(err)
		}
		state := "pending"
		if id == "c" {
			state = "approved"
		}
		approval := types.TaskApproval{TaskID: id, RunID: "run" + id, ID: "approval" + id, Kind: "file_write", Status: state, CreatedAt: now.Add(-time.Duration(i) * time.Minute)}
		if id == "a" {
			approval.Kind = "connected_app_write"
			approval.ActionSummary = []string{"slack_post", "private"}
		}
		if _, err := store.CreateApproval(ctx, approval); err != nil {
			t.Fatal(err)
		}
	}
	for _, limit := range []int{1, 5} {
		got, err := store.ListWaitingApprovals(ctx, limit)
		if err != nil || len(got) != min(2, limit) || got[0].ID != "approvalb" || got[0].RunID != "runb" || got[0].TaskID != "b" || got[0].Kind != "file_write" || !got[0].CreatedAt.Equal(now.Add(-time.Minute)) {
			t.Fatalf("got %+v, %v", got, err)
		}
		if got[0].AppAction != "" || (limit > 1 && got[1].AppAction != "slack_post") {
			t.Fatalf("wrong app label: %+v", got)
		}
	}
}
