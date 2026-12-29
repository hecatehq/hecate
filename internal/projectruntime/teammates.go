package projectruntime

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/hecatehq/hecate/internal/agentprofiles"
	"github.com/hecatehq/hecate/pkg/types"
)

var (
	ErrTeammateJobChanged = errors.New("teammate or work policy changed after creation")
	ErrTeammateInUse      = errors.New("teammate belongs to a project roster")
	ErrRosterChanged      = errors.New("project roster membership changed")
)

// Teammates are runtime-local identities. Membership references a portable
// project and optionally a role, but never stores role content or grants.
type Teammate struct {
	ID            string
	Name          string
	Description   string
	AgentPresetID string
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

type RosterMember struct {
	TeammateID         string
	ProjectID          string
	RoleID             string
	MembershipRevision string
	Removal            *RosterRemoval
	UpdatedAt          time.Time
}

const (
	RosterRemovalFinish = "finish"
	RosterRemovalStop   = "stop"
)

// RosterRemoval freezes the runs owned by a departing membership. Escalating
// from finish to stop cannot change which runs the operator reviewed.
type RosterRemoval struct {
	Mode string         `json:"mode"`
	Runs []RosterRunRef `json:"runs"`
}

// Retain the task even after the run leaves the active set: stop retries
// must be able to repeat cancellation cleanup for that exact pair.
type RosterRunRef struct {
	TaskID string `json:"task_id"`
	RunID  string `json:"run_id"`
}

type TeammateStore interface {
	TeammateMemoryStore
	ListTeammateMessages(context.Context, RosterMember) ([]TeammateMessage, error)
	DeliverTeammateMessage(context.Context, TeammateMessage) error
	DismissTeammateMessage(context.Context, RosterMember, string) error
	// Shares reference a single version, between exact active project memberships.
	ListLessonShares(ctx context.Context, owner RosterMember, incoming bool) ([]LessonShare, error)
	// Both sharing and withdrawing rotate only the source notebook's revision.
	CompareAndSetLessonShare(ctx context.Context, share LessonShare, expectedRevision, nextRevision string, retire bool) error
	GetTeammate(ctx context.Context, id string) (Teammate, bool, error)
	ListTeammates(ctx context.Context) ([]Teammate, error)
	CreateTeammate(ctx context.Context, teammate Teammate) (Teammate, error)
	// A repeated key returns the original live identity without replacing either record.
	CreateTeammateWithPolicy(ctx context.Context, teammate Teammate, key string, policy agentprofiles.Profile, policies agentprofiles.Store) (Teammate, error)
	// Directory edits preserve the current binding even if the caller has a stale copy.
	UpdateTeammate(ctx context.Context, teammate Teammate) (Teammate, error)
	// UpdateTeammateWithPreset also replaces the binding; an empty ID clears it.
	UpdateTeammateWithPreset(ctx context.Context, teammate Teammate) (Teammate, error)
	DeleteTeammate(ctx context.Context, id string) error
	ListRoster(ctx context.Context, projectID string) ([]RosterMember, error)
	UpsertRosterMember(ctx context.Context, member RosterMember) (RosterMember, error)
	// Match the exact membership revision and prior removal. A nil next deletes the membership.
	CompareAndSetRosterRemoval(ctx context.Context, member RosterMember, next *RosterRemoval) error
	DeleteRosterMember(ctx context.Context, projectID, teammateID string) error
}

type rosterKey struct {
	projectID, teammateID string
}

func normalizeTeammate(t Teammate) (Teammate, error) {
	t.ID = strings.TrimSpace(t.ID)
	t.Name = strings.TrimSpace(t.Name)
	t.Description = strings.TrimSpace(t.Description)
	t.AgentPresetID = strings.TrimSpace(t.AgentPresetID)
	// A directory row must never alias the runtime-owned personal notebook.
	if t.ID == "" || t.ID == types.PersonalTeammateID || t.Name == "" {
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
	if m.Removal != nil {
		return RosterMember{}, ErrRosterChanged
	}
	// A remove and re-add can reuse both the role and the same timestamp.
	m.MembershipRevision = rand.Text()
	m.UpdatedAt = time.Now().UTC()
	return m, nil
}

func (r *RosterRemoval) clone() *RosterRemoval {
	if r == nil {
		return nil
	}
	return &RosterRemoval{Mode: r.Mode, Runs: slices.Clone(r.Runs)}
}

func (r *RosterRemoval) equal(other *RosterRemoval) bool {
	if r == nil || other == nil {
		return r == other
	}
	return r.Mode == other.Mode && slices.Equal(r.Runs, other.Runs)
}

func validateRosterRemoval(prev, next *RosterRemoval) error {
	if next == nil {
		return nil
	}
	if next.Mode != RosterRemovalFinish && next.Mode != RosterRemovalStop || len(next.Runs) == 0 {
		return ErrInvalid
	}
	validID := func(id string) bool {
		return id != "" && strings.TrimSpace(id) == id && utf8.ValidString(id)
	}
	seen := make(map[string]bool, len(next.Runs))
	for _, ref := range next.Runs {
		if !validID(ref.TaskID) || !validID(ref.RunID) || seen[ref.RunID] {
			return ErrInvalid
		}
		seen[ref.RunID] = true
	}
	if prev != nil && (prev.Mode != RosterRemovalFinish || next.Mode != RosterRemovalStop || !slices.Equal(prev.Runs, next.Runs)) {
		return ErrRosterChanged
	}
	return nil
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

func (s *MemoryStore) GetTeammate(_ context.Context, id string) (Teammate, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.teammates[id]
	return t, ok, nil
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

// Retain the original request fingerprint even after deletion. A delayed
// retry must neither recreate the teammate nor duplicate its Work policy.
type teammateJobReceipt struct {
	teammateID string
	digest     string
}

func teammateJobDigest(t Teammate, policy agentprofiles.Profile) string {
	body, _ := json.Marshal([]string{t.Name, t.Description, policy.Instructions, policy.ProviderHint, policy.ModelHint})
	return fmt.Sprintf("%x", sha256.Sum256(body))
}

func (s *MemoryStore) CreateTeammateWithPolicy(_ context.Context, t Teammate, key string, policy agentprofiles.Profile, policies agentprofiles.Store) (Teammate, error) {
	profiles, ok := policies.(*agentprofiles.MemoryStore)
	t, err := normalizeTeammate(t)
	if err != nil || !ok || key == "" || t.AgentPresetID != policy.ID {
		return Teammate{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	digest := teammateJobDigest(t, policy)
	if receipt, ok := s.jobReceipts[key]; ok {
		existing, live := s.teammates[receipt.teammateID]
		if !live || digest != receipt.digest {
			return Teammate{}, ErrTeammateJobChanged
		}
		return existing, nil
	}
	if _, ok := s.teammates[t.ID]; ok {
		return Teammate{}, ErrInvalid
	}
	// The directory lock prevents observation of a partial binding. All
	// fallible work must finish before the policy becomes visible.
	if err := profiles.InsertNew(policy); err != nil {
		return Teammate{}, err
	}
	s.jobReceipts[key] = teammateJobReceipt{teammateID: t.ID, digest: digest}
	s.teammates[t.ID] = t
	return t, nil
}

func (s *MemoryStore) UpdateTeammate(_ context.Context, t Teammate) (Teammate, error) {
	return s.updateTeammate(t, false)
}

func (s *MemoryStore) UpdateTeammateWithPreset(_ context.Context, t Teammate) (Teammate, error) {
	return s.updateTeammate(t, true)
}

func (s *MemoryStore) updateTeammate(t Teammate, replacePreset bool) (Teammate, error) {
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
	if !replacePreset {
		t.AgentPresetID = prev.AgentPresetID
	}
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
	delete(s.notebooks, rosterKey{teammateID: id})
	return nil
}

func (s *MemoryStore) ListRoster(_ context.Context, projectID string) ([]RosterMember, error) {
	projectID = strings.TrimSpace(projectID)
	s.mu.Lock()
	defer s.mu.Unlock()
	members := []RosterMember{}
	for key, m := range s.roster {
		if key.projectID == projectID {
			m.Removal = m.Removal.clone()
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
	if prev, ok := s.roster[key]; ok {
		if prev.Removal != nil {
			return RosterMember{}, ErrRosterChanged
		}
		if prev.RoleID == m.RoleID {
			m.MembershipRevision = prev.MembershipRevision
		}
	}
	s.roster[key] = m
	return m, nil
}

func (s *MemoryStore) CompareAndSetRosterRemoval(_ context.Context, m RosterMember, next *RosterRemoval) error {
	if err := validateRosterRemoval(m.Removal, next); err != nil {
		return err
	}
	key := rosterKey{m.ProjectID, m.TeammateID}
	s.mu.Lock()
	defer s.mu.Unlock()
	prev, ok := s.roster[key]
	if !ok || prev.MembershipRevision != m.MembershipRevision || !prev.Removal.equal(m.Removal) {
		return ErrRosterChanged
	}
	if next == nil {
		s.deleteRosterMemberLocked(key)
		return nil
	}
	prev.Removal = next.clone()
	prev.UpdatedAt = time.Now().UTC()
	s.roster[key] = prev
	return nil
}

func (s *MemoryStore) DeleteRosterMember(_ context.Context, projectID, teammateID string) error {
	key := rosterKey{strings.TrimSpace(projectID), strings.TrimSpace(teammateID)}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.roster[key]; !ok {
		return ErrNotFound
	}
	s.deleteRosterMemberLocked(key)
	return nil
}

func (s *MemoryStore) deleteRosterMemberLocked(key rosterKey) {
	s.deleteMessagesLocked(key)
	for id := range s.shareIDs[key] {
		s.deleteShareLocked(id)
	}
	delete(s.roster, key)
	delete(s.notebooks, key)
}
