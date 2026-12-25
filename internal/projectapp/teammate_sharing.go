package projectapp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/projectruntime"
)

// ReceivedLesson is a read-only projection of an active grant. A recipient
// never owns a copy, so there is nothing to edit, re-share or silently revive.
type ReceivedLesson struct {
	Share projectruntime.LessonShare
	Text  string
}

func sameMember(a, b projectruntime.RosterMember) bool {
	return a.ProjectID != "" && a.ProjectID == b.ProjectID && a.TeammateID != "" && a.TeammateID == b.TeammateID &&
		a.RoleID == b.RoleID && a.MembershipRevision != "" && a.MembershipRevision == b.MembershipRevision &&
		a.Removal == nil && b.Removal == nil
}

func shareDigest(parts ...any) string {
	raw, err := json.Marshal(parts)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func activeVersion(s projectruntime.LessonShare, book projectruntime.TeammateMemory, now time.Time) (projectruntime.TeammateLessonVersion, bool) {
	var zero projectruntime.TeammateLessonVersion
	if s.Source.ProjectID == "" || s.Recipient.ProjectID != s.Source.ProjectID || s.Source.TeammateID == s.Recipient.TeammateID ||
		s.Source.Removal != nil || s.Recipient.Removal != nil || s.LessonID == "" || s.Version < 1 {
		return zero, false
	}
	i := slices.IndexFunc(book.Lessons, func(l projectruntime.TeammateLesson) bool { return l.ID == s.LessonID })
	if i < 0 {
		return zero, false
	}
	l := book.Lessons[i]
	if len(l.Versions) != s.Version || LessonStatus(l, ExperienceScope{MembershipRevision: s.Source.MembershipRevision}, now) != "saved" {
		return zero, false
	}
	v := l.Versions[s.Version-1]
	if v.Source != "operator" || v.Reusable || !validLessonText(v.Text) || strings.TrimSpace(v.Text) != v.Text {
		return zero, false
	}
	if s.ID != "" && (s.Digest == "" || s.Generation != l.RecallGeneration || !s.ExpiresAt.Equal(v.ExpiresAt) || s.Digest != s.VersionDigest(v)) {
		return zero, false
	}
	return v, true
}

// Resolve only the source notebooks named by active grants, never the full
// roster. Dispatch supplies the bounded set of selected opaque share IDs.
func (r Roster) receivedLessons(ctx context.Context, owner projectruntime.RosterMember, selected map[string]bool) ([]ReceivedLesson, error) {
	grants, err := r.Store.ListLessonShares(ctx, owner, true)
	if err != nil {
		return nil, err
	}
	books := make(map[string]projectruntime.TeammateMemory)
	for _, s := range grants {
		if !sameMember(s.Recipient, owner) || s.ID == "" || (selected != nil && !selected[s.ID]) {
			continue
		}
		if _, ok := books[s.Source.TeammateID]; ok {
			continue
		}
		book, err := r.Store.GetTeammateMemory(ctx, s.Source)
		if errors.Is(err, projectruntime.ErrRosterChanged) || errors.Is(err, projectruntime.ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		books[s.Source.TeammateID] = book
	}
	if len(books) == 0 {
		return nil, nil
	}
	// A grant can be retired independently of the lesson, including during
	// another notebook read. Intersect with the current set; IDs never repeat.
	current, err := r.Store.ListLessonShares(ctx, owner, true)
	if err != nil {
		return nil, err
	}
	var received []ReceivedLesson
	now := time.Now()
	for _, s := range grants {
		if s.ID == "" || !sameMember(s.Recipient, owner) || selected != nil && !selected[s.ID] {
			continue
		}
		if !slices.ContainsFunc(current, func(g projectruntime.LessonShare) bool { return g.ID == s.ID && g.Digest == s.Digest }) {
			continue
		}
		v, ok := activeVersion(s, books[s.Source.TeammateID], now)
		if ok {
			received = append(received, ReceivedLesson{Share: s, Text: v.Text})
		}
	}
	return received, nil
}

func (r Roster) memoryView(ctx context.Context, owner projectruntime.RosterMember, book projectruntime.TeammateMemory) (MemoryView, error) {
	view := MemoryView{Book: book}
	if owner.ProjectID != "" {
		outgoing, err := r.Store.ListLessonShares(ctx, owner, false)
		if err != nil {
			return MemoryView{}, err
		}
		view.Received, err = r.receivedLessons(ctx, owner, nil)
		if err != nil {
			return MemoryView{}, err
		}
		now := time.Now()
		for _, s := range outgoing {
			if s.ID == "" || !sameMember(owner, s.Source) {
				continue
			}
			if _, ok := activeVersion(s, book, now); ok {
				view.Shares = append(view.Shares, s)
			}
		}
	}
	view.AsOf = time.Now().UTC()
	return view, nil
}

func (r Roster) changeShare(ctx context.Context, owner projectruntime.RosterMember, book projectruntime.TeammateMemory, c MemoryChange, digest string) (MemoryView, error) {
	if owner.ProjectID == "" || c.SuggestionID != "" || c.Text != "" || c.Reusable || !c.ExpiresAt.IsZero() {
		return MemoryView{}, ErrLesson
	}
	view, err := r.memoryView(ctx, owner, book)
	if err != nil {
		return MemoryView{}, err
	}
	var grant projectruntime.LessonShare
	retire := c.Action == "retire"
	if retire {
		if c.ShareID == "" || c.LessonID != "" || c.Version != 0 || c.RecipientID != "" || c.RecipientMembershipRevision != "" {
			return MemoryView{}, ErrLesson
		}
		i := slices.IndexFunc(view.Shares, func(g projectruntime.LessonShare) bool { return g.ID == c.ShareID })
		if i < 0 {
			return MemoryView{}, projectruntime.ErrMemoryChanged
		}
		grant = view.Shares[i]
		view.Shares = slices.Delete(view.Shares, i, i+1)
	} else {
		if c.ShareID != "" || c.LessonID == "" || c.Version < 1 || c.RecipientID == "" || c.RecipientID == owner.TeammateID || c.RecipientMembershipRevision == "" {
			return MemoryView{}, ErrLesson
		}
		target, err := r.ResolveExperience(ctx, ExperienceScope{ProjectID: owner.ProjectID, TeammateID: c.RecipientID, MembershipRevision: c.RecipientMembershipRevision})
		if err != nil {
			return MemoryView{}, err
		}
		if slices.ContainsFunc(view.Shares, func(g projectruntime.LessonShare) bool {
			return g.LessonID == c.LessonID && sameMember(g.Recipient, target)
		}) {
			return MemoryView{}, projectruntime.ErrMemoryChanged
		}
		incoming, err := r.Store.ListLessonShares(ctx, target, true)
		if err != nil {
			return MemoryView{}, err
		}
		if len(view.Shares) >= projectruntime.LessonShareLimit || len(incoming) >= projectruntime.LessonShareLimit {
			return MemoryView{}, ErrLesson
		}
		grant = projectruntime.LessonShare{Source: owner, Recipient: target, LessonID: c.LessonID, Version: c.Version, CreatedAt: time.Now().UTC()}
		v, ok := activeVersion(grant, book, grant.CreatedAt)
		if !ok {
			return MemoryView{}, projectruntime.ErrMemoryChanged
		}
		i := slices.IndexFunc(book.Lessons, func(l projectruntime.TeammateLesson) bool { return l.ID == c.LessonID })
		grant.ID, grant.Generation, grant.ExpiresAt = rand.Text(), book.Lessons[i].RecallGeneration, v.ExpiresAt
		grant.Digest = grant.VersionDigest(v)
		view.Shares = append(view.Shares, grant)
	}
	expected := shareDigest("share-decision-v1", c, grant.Digest)
	if expected == "" || grant.Digest == "" {
		return MemoryView{}, ErrLesson
	}
	if digest == "" {
		view.PreviewDigest = expected
		return view, nil
	}
	if expected != digest {
		return MemoryView{}, projectruntime.ErrMemoryChanged
	}
	view.Book.Revision = rand.Text()
	if err := r.Store.CompareAndSetLessonShare(ctx, grant, c.ExpectedRevision, view.Book.Revision, retire); err != nil {
		return MemoryView{}, err
	}
	return view, nil
}
