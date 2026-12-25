package projectruntime

import (
	"cmp"
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"strings"
	"time"
)

var ErrTeammateInUse = errors.New("teammate belongs to a project roster")

// Teammates are runtime-local identities. Membership references a portable
// project and optionally a role, but never stores role content or grants.
type Teammate struct {
	ID          string
	Name        string
	Description string
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

type RosterMember struct {
	TeammateID         string
	ProjectID          string
	RoleID             string
	MembershipRevision string
	UpdatedAt          time.Time
}

type TeammateStore interface {
	ListTeammates(ctx context.Context) ([]Teammate, error)
	CreateTeammate(ctx context.Context, teammate Teammate) (Teammate, error)
	UpdateTeammate(ctx context.Context, teammate Teammate) (Teammate, error)
	DeleteTeammate(ctx context.Context, id string) error
	ListRoster(ctx context.Context, projectID string) ([]RosterMember, error)
	UpsertRosterMember(ctx context.Context, member RosterMember) (RosterMember, error)
	DeleteRosterMember(ctx context.Context, projectID, teammateID string) error
}

type rosterKey struct {
	projectID, teammateID string
}

func normalizeTeammate(t Teammate) (Teammate, error) {
	t.ID = strings.TrimSpace(t.ID)
	t.Name = strings.TrimSpace(t.Name)
	t.Description = strings.TrimSpace(t.Description)
	if t.ID == "" || t.Name == "" {
		return Teammate{}, ErrInvalid
	}
	t.UpdatedAt = time.Now().UTC()
	t.CreatedAt = t.UpdatedAt
	return t, nil
}

func normalizeMember(m RosterMember) (RosterMember, error) {
	m.ProjectID = strings.TrimSpace(m.ProjectID)
	m.TeammateID = strings.TrimSpace(m.TeammateID)
	m.RoleID = strings.TrimSpace(m.RoleID)
	if m.ProjectID == "" || m.TeammateID == "" {
		return RosterMember{}, ErrInvalid
	}
	// A remove and re-add can reuse both the role and the same timestamp.
	m.MembershipRevision = rand.Text()
	m.UpdatedAt = time.Now().UTC()
	return m, nil
}

// Keep ordering identical across database collations and the memory store.
func sortTeammates(items []Teammate) {
	slices.SortFunc(items, func(a, b Teammate) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
	})
}

func sortRoster(members []RosterMember) {
	slices.SortFunc(members, func(a, b RosterMember) int { return cmp.Compare(a.TeammateID, b.TeammateID) })
}

func (s *MemoryStore) ListTeammates(_ context.Context) ([]Teammate, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	items := make([]Teammate, 0, len(s.teammates))
	for _, t := range s.teammates {
		items = append(items, t)
	}
	sortTeammates(items)
	return items, nil
}

func (s *MemoryStore) CreateTeammate(_ context.Context, t Teammate) (Teammate, error) {
	t, err := normalizeTeammate(t)
	if err != nil {
		return Teammate{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.teammates[t.ID]; ok {
		return Teammate{}, ErrInvalid
	}
	s.teammates[t.ID] = t
	return t, nil
}

func (s *MemoryStore) UpdateTeammate(_ context.Context, t Teammate) (Teammate, error) {
	t, err := normalizeTeammate(t)
	if err != nil {
		return Teammate{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	prev, ok := s.teammates[t.ID]
	if !ok {
		return Teammate{}, ErrNotFound
	}
	t.CreatedAt = prev.CreatedAt
	s.teammates[t.ID] = t
	return t, nil
}

func (s *MemoryStore) DeleteTeammate(_ context.Context, id string) error {
	id = strings.TrimSpace(id)
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.teammates[id]; !ok {
		return ErrNotFound
	}
	for key := range s.roster {
		if key.teammateID == id {
			return ErrTeammateInUse
		}
	}
	delete(s.teammates, id)
	return nil
}

func (s *MemoryStore) ListRoster(_ context.Context, projectID string) ([]RosterMember, error) {
	projectID = strings.TrimSpace(projectID)
	s.mu.Lock()
	defer s.mu.Unlock()
	members := []RosterMember{}
	for key, m := range s.roster {
		if key.projectID == projectID {
			members = append(members, m)
		}
	}
	sortRoster(members)
	return members, nil
}

func (s *MemoryStore) UpsertRosterMember(_ context.Context, m RosterMember) (RosterMember, error) {
	m, err := normalizeMember(m)
	if err != nil {
		return RosterMember{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.teammates[m.TeammateID]; !ok {
		return RosterMember{}, ErrNotFound
	}
	key := rosterKey{m.ProjectID, m.TeammateID}
	if prev, ok := s.roster[key]; ok && prev.RoleID == m.RoleID {
		m.MembershipRevision = prev.MembershipRevision
	}
	s.roster[key] = m
	return m, nil
}

func (s *MemoryStore) DeleteRosterMember(_ context.Context, projectID, teammateID string) error {
	key := rosterKey{strings.TrimSpace(projectID), strings.TrimSpace(teammateID)}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.roster[key]; !ok {
		return ErrNotFound
	}
	delete(s.roster, key)
	return nil
}
