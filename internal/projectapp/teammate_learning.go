package projectapp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"path/filepath"
	"slices"
	"time"

	"github.com/hecatehq/hecate/internal/projectlearning"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/pkg/types"
)

// A suggestion is an operator-only projection. Neither a read of this view nor
// disclosure through ordinary recall counts as corroboration.
type PackageSuggestion struct {
	ID, Directory, Manager, Text string
	TaskCount                    int
	ObservedAt, ExpiresAt        time.Time
}

func evidenceWindow(p projectruntime.PackageEvidence) (int, time.Time) {
	// Stop at three distinct Tasks. A burst of reads cannot keep a rule alive
	// indefinitely, and confirmation cannot extend the reviewed deadline.
	n := 0
	for n < len(p.Tasks) && p.Tasks[n] != "" {
		n++
	}
	days := [...]time.Duration{0, 7, 14, 30}
	return n, p.ObservedAt.Add(days[n] * 24 * time.Hour)
}

func (view MemoryView) Suggestions(scope ExperienceScope) []PackageSuggestion {
	var suggestions []PackageSuggestion
	if scope.ProjectID == "" || scope.MembershipRevision == "" {
		return nil
	}
	for _, p := range view.Book.Packages {
		count, expiry := evidenceWindow(p)
		if p.Muted || p.MembershipRevision != scope.MembershipRevision || p.SuggestionID == "" ||
			count < 2 || !view.AsOf.Before(expiry) || !projectlearning.ValidManager(p.Manager) || !projectlearning.ValidDirectory(p.Directory) {
			continue
		}
		location := "in " + p.Directory + "/"
		if p.Directory == "." {
			location = "at the project root"
		}
		suggestions = append(suggestions, PackageSuggestion{
			ID: p.SuggestionID, Directory: p.Directory, Manager: p.Manager, ObservedAt: p.ObservedAt,
			TaskCount: count, ExpiresAt: expiry, Text: "Use " + p.Manager + " " + location + ".",
		})
	}
	return suggestions
}

// ObservePackage accepts only typed metadata from a native workspace read.
// The owner comes from the immutable Task, never its current Chat recipient.
// Concurrent edits require re-evaluating the observation, not replaying a write.
func (r Roster) ObservePackage(ctx context.Context, task types.Task, o projectlearning.Observation) error {
	if task.ID == "" || task.ProjectID == "" || task.OutcomeTeammateID() == "" ||
		task.WorkspaceReuse || !filepath.IsAbs(task.WorkingDirectory) ||
		!projectlearning.ValidDirectory(o.Directory) || (o.Manager != "" && !projectlearning.ValidManager(o.Manager)) ||
		o.ObservedAt.IsZero() || o.ObservedAt.After(time.Now()) {
		return projectruntime.ErrInvalid
	}
	if err := r.requireProject(ctx, task.ProjectID); err != nil {
		return err
	}
	owner := projectruntime.RosterMember{
		TeammateID: task.Teammate.TeammateID, ProjectID: task.ProjectID,
		RoleID: task.Teammate.RoleID, MembershipRevision: task.Teammate.MembershipRevision,
	}
	// Compare original sources, not per-run managed copies. Keep the private
	// comparison key local to this membership and out of review projections.
	key := sha256.Sum256([]byte(owner.MembershipRevision + "\x00" + filepath.Clean(task.WorkingDirectory)))
	source := hex.EncodeToString(key[:])
	for range 4 {
		book, err := r.Store.GetTeammateMemory(ctx, owner)
		if err != nil {
			return err
		}
		if !recordPackage(&book, owner.MembershipRevision, task.ID, source, o) {
			return nil
		}
		expected := book.Revision
		book.Revision = rand.Text()
		err = r.Store.CompareAndSetTeammateMemory(ctx, owner, expected, book)
		if !errors.Is(err, projectruntime.ErrMemoryChanged) {
			return err
		}
	}
	return projectruntime.ErrMemoryChanged
}

// A correction or forget can mute suggestions for the directory, but never
// disables invalidation of a different accepted lesson for that directory.
func suspendContradictions(book *projectruntime.TeammateMemory, revision string, o projectlearning.Observation) bool {
	changed := false
	for i, l := range book.Lessons {
		if len(l.Versions) == 0 || l.EvidenceStale {
			continue
		}
		v := l.Versions[len(l.Versions)-1]
		if v.MembershipRevision == revision && v.PackageDirectory == o.Directory && v.PackageManager != o.Manager {
			book.Lessons[i].EvidenceStale = true
			changed = true
		}
	}
	return changed
}

func recordPackage(book *projectruntime.TeammateMemory, revision, taskID, source string, o projectlearning.Observation) bool {
	changed := suspendContradictions(book, revision, o)
	idx := slices.IndexFunc(book.Packages, func(p projectruntime.PackageEvidence) bool { return p.Directory == o.Directory })
	p := projectruntime.PackageEvidence{Directory: o.Directory, MembershipRevision: revision}
	if idx >= 0 && book.Packages[idx].MembershipRevision == revision {
		p = book.Packages[idx]
	}
	if p.Muted {
		return changed
	}
	at := o.ObservedAt.UTC()
	n, expiry := evidenceWindow(p)
	same := p.Manager == o.Manager && p.Source == source
	if at.Before(p.LastReadAt) {
		// A racing conflict can only withdraw support. Late corroboration cannot
		// cross a reset or combine observations outside the initial week.
		if !same {
			at, o.Manager = p.LastReadAt, ""
		} else if !at.After(p.ResetAt) || p.ObservedAt.Sub(at) >= 7*24*time.Hour {
			return changed
		}
	}
	if !same || !at.Before(expiry) {
		// Record a withdrawal even when it arrives before both positive
		// observations. A delayed pair cannot revive the old manager.
		if o.Manager == "" && n == 0 && !at.After(p.LastReadAt) {
			return changed
		}
		p = projectruntime.PackageEvidence{
			Directory: o.Directory, MembershipRevision: revision, Source: source, Manager: o.Manager,
			ResetAt: p.LastReadAt,
		}
		n = 0
	}
	if o.Manager != "" && n < len(p.Tasks) && !slices.Contains(p.Tasks[:], taskID) {
		p.Tasks[n] = taskID
		if n == 1 {
			p.SuggestionID = rand.Text()
		}
		if at.After(p.ObservedAt) {
			p.ObservedAt = at
		}
	} else if !at.After(p.LastReadAt) {
		return changed
	}
	if at.After(p.LastReadAt) {
		p.LastReadAt = at
	}
	if idx < 0 {
		book.Packages = append(book.Packages, p)
	} else {
		book.Packages[idx] = p
	}
	return true
}

func (c MemoryChange) decidePackage(book *projectruntime.TeammateMemory, scope ExperienceScope, now time.Time) error {
	if c.SuggestionID == "" || c.LessonID != "" || c.Reusable || !c.ExpiresAt.IsZero() {
		return ErrLesson
	}
	view := MemoryView{Book: *book, AsOf: now}
	for _, s := range view.Suggestions(scope) {
		if s.ID != c.SuggestionID {
			continue
		}
		if c.Action == "accept" {
			add := MemoryChange{Action: "add", Text: c.Text, ExpiresAt: s.ExpiresAt}
			if err := add.apply(book, -1, "", scope, now); err != nil {
				return err
			}
			v := &book.Lessons[len(book.Lessons)-1].Versions[0]
			v.PackageDirectory, v.PackageManager = s.Directory, s.Manager
		} else if c.Text != "" {
			return ErrLesson
		}
		for i, p := range book.Packages {
			if p.SuggestionID == s.ID {
				book.Packages[i].SuggestionID = ""
			}
		}
		return nil
	}
	return projectruntime.ErrMemoryChanged
}
