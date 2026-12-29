package approvalinbox

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/internal/taskstate"
)

type taskSource struct {
	rows []taskstate.WaitingApproval
	err  error
}

func (s taskSource) ListWaitingApprovals(_ context.Context, n int) ([]taskstate.WaitingApproval, error) {
	return s.rows[:min(n, len(s.rows))], s.err
}

type agentSource []agentadapters.WaitingApproval

func (s agentSource) WaitingApprovals(_ context.Context, n int) []agentadapters.WaitingApproval {
	return s[:min(n, len(s))]
}

func TestListCombinesBeforeCapping(t *testing.T) {
	var tasks taskSource
	for i := range limit {
		tasks.rows = append(tasks.rows, taskstate.WaitingApproval{ID: fmt.Sprint(i), CreatedAt: time.Unix(int64(i), 0)})
	}
	entries, more, err := List(t.Context(), tasks, agentSource{})
	if err != nil || more || len(entries) != limit {
		t.Fatalf("exact limit: %d rows, more=%v, err=%v", len(entries), more, err)
	}
	agents := agentSource{
		{ID: "oldest", CreatedAt: time.Unix(-1, 0)},
		{ID: "same-time", CreatedAt: tasks.rows[0].CreatedAt},
	}
	entries, more, err = List(t.Context(), tasks, agents)
	if err != nil || !more || len(entries) != limit {
		t.Fatalf("over limit: %d rows, more=%v, err=%v", len(entries), more, err)
	}
	if entries[0].ID != "oldest" || entries[1].ID != "0" || entries[2].ID != "same-time" || entries[limit-1].ID != fmt.Sprint(limit-3) {
		t.Fatalf("unexpected order: %+v", entries)
	}
}
func TestListReturnsNoPartialInboxOnFailure(t *testing.T) {
	failure := errors.New("store unavailable")
	entries, more, err := List(t.Context(), taskSource{err: failure}, agentSource{{ID: "active"}})
	if !errors.Is(err, failure) || more || len(entries) != 0 {
		t.Fatalf("got %+v, more=%v, err=%v", entries, more, err)
	}
}
