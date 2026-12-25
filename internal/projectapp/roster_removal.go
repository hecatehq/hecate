package projectapp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"sync"

	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/taskruncoord"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

var (
	ErrRosterBusy       = errors.New("review the teammate's current work before removing them")
	ErrRosterStopFailed = errors.New("could not confirm all work stopped; review the remaining work and retry removal")
)

type RemovalRequest struct {
	ProjectID, TeammateID, ExpectedRevision string
	Mode, ReviewToken                       string
}

type RemovalResult struct {
	Member      projectruntime.RosterMember
	Active      []taskstate.ActiveTeammateRun
	ReviewToken string
	Deleted     bool
}

// RosterDepartures coordinates only this runtime's native work. It has no
// authority to change the portable assignment, directory identity or grants.
type RosterDepartures struct {
	Store projectruntime.TeammateStore
	Tasks interface {
		ListActiveTeammateRuns(context.Context, string, types.TaskTeammate) ([]taskstate.ActiveTeammateRun, error)
		GetTask(context.Context, string) (types.Task, bool, error)
		GetRun(context.Context, string, string) (types.TaskRun, bool, error)
	}
	Runner interface {
		CancelRun(context.Context, types.Task, string, string) (types.TaskRun, error)
		WaitRunExit(context.Context, string) error
	}
	Gate *taskruncoord.Gate
}

func ownsRosterTask(m projectruntime.RosterMember, t types.Task) bool {
	return m.ProjectID == t.ProjectID && m.TeammateID == t.Teammate.TeammateID &&
		m.MembershipRevision != "" && m.MembershipRevision == t.Teammate.MembershipRevision &&
		m.RoleID == t.Teammate.RoleID
}

func (d RosterDepartures) active(ctx context.Context, m projectruntime.RosterMember) ([]taskstate.ActiveTeammateRun, error) {
	runs, err := d.Tasks.ListActiveTeammateRuns(ctx, m.ProjectID, types.TaskTeammate{
		TeammateID: m.TeammateID, RoleID: m.RoleID, MembershipRevision: m.MembershipRevision,
	})
	if err != nil || m.Removal == nil {
		return runs, err
	}
	return slices.DeleteFunc(runs, func(run taskstate.ActiveTeammateRun) bool {
		return !slices.Contains(m.Removal.Runs, projectruntime.RosterRunRef{TaskID: run.TaskID, RunID: run.RunID})
	}), nil
}

// The digest is an optimistic review precondition, not an access token.
func (r RemovalResult) token() string {
	data, _ := json.Marshal([]any{r.Member.ProjectID, r.Member.TeammateID, r.Member.MembershipRevision, r.Member.Removal, r.Active})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (d RosterDepartures) prepare(ctx context.Context, lock sync.Locker, req RemovalRequest) (RemovalResult, error) {
	var result RemovalResult
	lock.Lock()
	defer lock.Unlock()
	members, err := d.Store.ListRoster(ctx, req.ProjectID)
	if err != nil {
		return result, err
	}
	for _, m := range members {
		if m.TeammateID == req.TeammateID {
			result.Member = m
			break
		}
	}
	m := result.Member
	if m.TeammateID == "" {
		return result, projectruntime.ErrNotFound
	}
	if req.ExpectedRevision != "" && req.ExpectedRevision != m.MembershipRevision {
		return result, projectruntime.ErrRosterChanged
	}
	fence, err := d.Gate.CloseMembership(ctx, m.MembershipRevision)
	if err != nil {
		return result, err
	}
	defer fence.Release()
	result.Active, err = d.active(ctx, m)
	if err != nil {
		return result, err
	}
	if len(result.Active) == 0 {
		if m.Removal != nil && m.Removal.Mode == projectruntime.RosterRemovalStop {
			// A prior cancellation may have persisted before the worker exited.
			return result, nil
		}
		result.Deleted = true
		return result, d.Store.CompareAndSetRosterRemoval(ctx, m, nil)
	}
	result.ReviewToken = result.token()
	if req.ReviewToken != result.ReviewToken {
		return result, ErrRosterBusy
	}
	next := &projectruntime.RosterRemoval{Mode: req.Mode}
	if m.Removal != nil {
		if m.Removal.Mode == req.Mode {
			return result, nil
		}
		next.Runs = m.Removal.Runs
	} else {
		for _, run := range result.Active {
			next.Runs = append(next.Runs, projectruntime.RosterRunRef{TaskID: run.TaskID, RunID: run.RunID})
		}
	}
	if err := d.Store.CompareAndSetRosterRemoval(ctx, m, next); err != nil {
		return result, err
	}
	result.Member.Removal = next
	return result, nil
}

func (d RosterDepartures) Remove(ctx context.Context, lock sync.Locker, req RemovalRequest) (RemovalResult, error) {
	if (req.Mode == "") != (req.ReviewToken == "") || (req.Mode != "" &&
		(req.ExpectedRevision == "" || req.Mode != projectruntime.RosterRemovalFinish && req.Mode != projectruntime.RosterRemovalStop)) {
		return RemovalResult{}, projectruntime.ErrInvalid
	}
	result, err := d.prepare(ctx, lock, req)
	if err != nil || result.Deleted {
		return result, err
	}
	// No project lock during cancellation or executor drain. The stored
	// departure closes admission even if this request is interrupted.
	m := result.Member
	if m.Removal.Mode == projectruntime.RosterRemovalStop {
		failed := false
		for _, ref := range m.Removal.Runs {
			if err := d.stopReviewedRun(ctx, m, ref); err != nil {
				failed = true
			}
		}
		if failed {
			return result, ErrRosterStopFailed
		}
		result.Deleted = true
		return result, d.Store.CompareAndSetRosterRemoval(ctx, m, nil)
	}
	// The last run could have finished between the busy check and the write.
	if err := d.completeIfIdle(ctx, m); err != nil {
		return result, err
	}
	members, err := d.Store.ListRoster(ctx, req.ProjectID)
	if err != nil {
		return result, err
	}
	for _, current := range members {
		if current.TeammateID == m.TeammateID && current.MembershipRevision == m.MembershipRevision {
			result.Member = current
			return result, nil
		}
	}
	result.Deleted = true
	return result, nil
}

func (d RosterDepartures) stopReviewedRun(ctx context.Context, m projectruntime.RosterMember, ref projectruntime.RosterRunRef) error {
	// Look up the globally unique run first so a different owner is never
	// mistaken for an already-deleted task.
	run, found, err := d.Tasks.GetRun(ctx, "", ref.RunID)
	if err != nil {
		return err
	}
	if !found {
		return d.Runner.WaitRunExit(ctx, ref.RunID)
	}
	if run.TaskID != ref.TaskID || run.ProjectID != "" && run.ProjectID != m.ProjectID {
		return ErrRosterStopFailed
	}
	task, found, err := d.Tasks.GetTask(ctx, ref.TaskID)
	if err != nil || !found || !ownsRosterTask(m, task) {
		return ErrRosterStopFailed
	}
	// CancelRun also drains an already-cancelled worker and clears any late
	// approvals, steps and artifacts left by an interrupted first request.
	_, err = d.Runner.CancelRun(ctx, task, ref.RunID, "teammate removed from project")
	return err
}

func (d RosterDepartures) completeIfIdle(ctx context.Context, m projectruntime.RosterMember) error {
	if m.Removal == nil || m.Removal.Mode != projectruntime.RosterRemovalFinish {
		return nil
	}
	active, err := d.active(ctx, m)
	if err != nil || len(active) != 0 {
		return err
	}
	err = d.Store.CompareAndSetRosterRemoval(ctx, m, nil)
	if errors.Is(err, projectruntime.ErrRosterChanged) {
		// Another completion, rejoin or escalation won. Never touch its row.
		return nil
	}
	return err
}

// Reconcile handles terminal transitions and retries missed cleanup after a
// restart. A failed stop requires an explicit retry, never a read-side cancel.
func (d RosterDepartures) Reconcile(ctx context.Context, projectID, revision string) error {
	members, err := d.Store.ListRoster(ctx, projectID)
	if err != nil {
		return err
	}
	for _, m := range members {
		if revision == "" || m.MembershipRevision == revision {
			if err := d.completeIfIdle(ctx, m); err != nil {
				return err
			}
		}
	}
	return nil
}
