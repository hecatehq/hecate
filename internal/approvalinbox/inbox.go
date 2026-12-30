// Package approvalinbox combines read-only navigation metadata from the
// existing approval owners. Resolution always goes through those owners.
package approvalinbox

import (
	"context"
	"sort"
	"time"

	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/internal/taskstate"
)

const limit = 50

type Tasks interface {
	ListWaitingApprovals(context.Context, int) ([]taskstate.WaitingApproval, error)
}
type Agents interface {
	WaitingApprovals(context.Context, int) []agentadapters.WaitingApproval
}

type Entry struct {
	ID, Source, Kind, TaskID, RunID, SessionID, AdapterID string
	AppAction                                             string
	CreatedAt                                             time.Time
}

func List(ctx context.Context, tasks Tasks, agents Agents) ([]Entry, bool, error) {
	native, err := tasks.ListWaitingApprovals(ctx, limit+1)
	if err != nil {
		return nil, false, err
	}
	var entries []Entry
	for _, a := range native {
		entries = append(entries, Entry{ID: a.ID, Source: "task", Kind: a.Kind, TaskID: a.TaskID, RunID: a.RunID, CreatedAt: a.CreatedAt, AppAction: a.AppAction})
	}
	for _, a := range agents.WaitingApprovals(ctx, limit+1) {
		entries = append(entries, Entry{ID: a.ID, Source: "external_agent", Kind: a.Kind, SessionID: a.SessionID, AdapterID: a.AdapterID, CreatedAt: a.CreatedAt})
	}
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].CreatedAt.Before(entries[j].CreatedAt) })
	return entries[:min(len(entries), limit)], len(entries) > limit, nil
}
