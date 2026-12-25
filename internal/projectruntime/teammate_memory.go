package projectruntime

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

var ErrMemoryChanged = errors.New("teammate memory changed")

// TeammateMemory is private to one contact or one roster membership. It is
// intentionally absent from directory, roster, task and prompt projections.
type TeammateMemory struct {
	Revision string
	Lessons  []TeammateLesson
	Packages []PackageEvidence
}

// PackageEvidence is bounded by the fixed set of eligible package directories.
// Task references are private deduplication keys, never part of a suggestion.
type PackageEvidence struct {
	Directory, MembershipRevision, Manager string
	ObservedAt                             time.Time
	// LastReadAt orders concurrent reads separately from the capped evidence
	// lifetime. ResetAt prevents a late Task from crossing a contradiction.
	LastReadAt, ResetAt time.Time
	Source              string
	Tasks               [3]string
	SuggestionID        string
	Muted               bool
}

type TeammateLesson struct {
	ID       string
	Paused   bool
	Versions []TeammateLessonVersion
	// A pause revokes existing disclosure reviews even after resume. Empty
	// is the initial generation, including for previously saved lessons.
	RecallGeneration string `json:",omitempty"`
	EvidenceStale    bool   `json:",omitempty"`
}

type TeammateLessonVersion struct {
	Text, Source, MembershipRevision string
	Reusable                         bool
	CreatedAt, ExpiresAt             time.Time
	// Only a confirmed suggestion is tied to observed project evidence.
	PackageDirectory string `json:",omitempty"`
	PackageManager   string `json:",omitempty"`
}

type TeammateMemoryStore interface {
	// Pass only TeammateID for personal memory, or the exact active membership.
	GetTeammateMemory(ctx context.Context, owner RosterMember) (TeammateMemory, error)
	// The initial revision is empty. Supply a fresh revision even when forgetting the last lesson.
	CompareAndSetTeammateMemory(ctx context.Context, owner RosterMember, expected string, next TeammateMemory) error
}

func (m TeammateMemory) clone() TeammateMemory {
	m.Packages = slices.Clone(m.Packages)
	m.Lessons = slices.Clone(m.Lessons)
	for i := range m.Lessons {
		m.Lessons[i].Versions = slices.Clone(m.Lessons[i].Versions)
	}
	return m
}

func validateMemoryOwner(owner RosterMember) error {
	if owner.TeammateID == "" {
		return ErrInvalid
	}
	if owner.ProjectID == "" {
		if owner.MembershipRevision != "" || owner.RoleID != "" || owner.Removal != nil {
			return ErrInvalid
		}
		return nil
	}
	if owner.TeammateID == types.PersonalTeammateID || owner.MembershipRevision == "" || owner.Removal != nil {
		return ErrRosterChanged
	}
	return nil
}

func validMemoryRevision(expected, next string) bool {
	return next != "" && next != expected && strings.TrimSpace(next) == next
}

func (s *MemoryStore) memoryKeyLocked(owner RosterMember) (rosterKey, error) {
	if err := validateMemoryOwner(owner); err != nil {
		return rosterKey{}, err
	}
	key := rosterKey{owner.ProjectID, owner.TeammateID}
	if owner.ProjectID == "" {
		if _, ok := s.teammates[owner.TeammateID]; !ok && owner.TeammateID != types.PersonalTeammateID {
			return rosterKey{}, ErrNotFound
		}
	} else if m, ok := s.roster[key]; !ok || m.Removal != nil ||
		m.RoleID != owner.RoleID || m.MembershipRevision != owner.MembershipRevision {
		return rosterKey{}, ErrRosterChanged
	}
	return key, nil
}

func (s *MemoryStore) GetTeammateMemory(_ context.Context, owner RosterMember) (TeammateMemory, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key, err := s.memoryKeyLocked(owner)
	if err != nil {
		return TeammateMemory{}, err
	}
	return s.notebooks[key].clone(), nil
}

func (s *MemoryStore) CompareAndSetTeammateMemory(_ context.Context, owner RosterMember, expected string, next TeammateMemory) error {
	if !validMemoryRevision(expected, next.Revision) || (owner.ProjectID == "" && len(next.Packages) != 0) {
		return ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	key, err := s.memoryKeyLocked(owner)
	if err != nil {
		return err
	}
	if s.notebooks[key].Revision != expected {
		return ErrMemoryChanged
	}
	for _, id := range s.sharesLocked(key, false, time.Now()).obsolete(next.Lessons) {
		s.deleteShareLocked(id)
	}
	s.notebooks[key] = next.clone()
	return nil
}
