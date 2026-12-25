package projectruntime

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"time"
)

// LessonShareLimit bounds both directions independently for each membership.
const LessonShareLimit = 20

// LessonShare is a revocable reference. Never copy lesson text or its evidence
// into an index, a recipient's notebook, or the public roster.
type LessonShare struct {
	ID, LessonID, Generation, Digest string
	Version                          int
	Source, Recipient                RosterMember
	CreatedAt, ExpiresAt             time.Time
}

// VersionDigest binds the exact reviewed version and both endpoints to the
// grant. Directory display names and mutable inventory times are not authority.
func (share LessonShare) VersionDigest(v TeammateLessonVersion) string {
	raw, err := json.Marshal([]any{"project-share-v1", share.Source.ProjectID, share.Source.TeammateID,
		share.Source.RoleID, share.Source.MembershipRevision, share.Recipient.TeammateID,
		share.Recipient.RoleID, share.Recipient.MembershipRevision, share.LessonID, share.Version, share.Generation, v})
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func validateShare(share LessonShare, expected, next string) error {
	if share.ID == "" || share.LessonID == "" || share.Version < 1 || share.Digest == "" || share.CreatedAt.IsZero() ||
		share.Source.ProjectID == "" || share.Source.ProjectID != share.Recipient.ProjectID ||
		share.Source.TeammateID == share.Recipient.TeammateID || !validMemoryRevision(expected, next) {
		return ErrInvalid
	}
	if err := validateMemoryOwner(share.Source); err != nil {
		return err
	}
	return validateMemoryOwner(share.Recipient)
}

func (share LessonShare) matchesLesson(lessons []TeammateLesson) bool {
	for _, l := range lessons {
		if l.ID == share.LessonID && !l.Paused && !l.EvidenceStale && l.RecallGeneration == share.Generation &&
			share.Version > 0 && len(l.Versions) == share.Version {
			v := l.Versions[share.Version-1]
			return v.Source == "operator" && !v.Reusable && v.MembershipRevision == share.Source.MembershipRevision &&
				v.ExpiresAt.Equal(share.ExpiresAt) && share.Digest != "" && share.Digest == share.VersionDigest(v)
		}
	}
	return false
}

func (share LessonShare) expired(now time.Time) bool {
	return !share.ExpiresAt.IsZero() && !now.Before(share.ExpiresAt)
}

func (share LessonShare) owner(incoming bool) RosterMember {
	if incoming {
		return share.Recipient
	}
	return share.Source
}

type lessonShares struct {
	live  []LessonShare
	stale []string
}

func (refs lessonShares) sorted() []LessonShare {
	slices.SortFunc(refs.live, func(a, b LessonShare) int {
		return cmp.Or(b.CreatedAt.Compare(a.CreatedAt), cmp.Compare(a.ID, b.ID))
	})
	return refs.live
}

func (refs lessonShares) obsolete(lessons []TeammateLesson) []string {
	ids := refs.stale
	for _, ref := range refs.live {
		if !ref.matchesLesson(lessons) {
			ids = append(ids, ref.ID)
		}
	}
	return ids
}

func checkShareChange(share LessonShare, retire bool, lessons []TeammateLesson, outgoing, incoming lessonShares, now time.Time) error {
	for _, ref := range outgoing.live {
		if ref.Recipient.TeammateID == share.Recipient.TeammateID && ref.LessonID == share.LessonID {
			if retire && ref.ID == share.ID && ref.Version == share.Version && ref.Generation == share.Generation && ref.Digest == share.Digest {
				return nil
			}
			return ErrMemoryChanged
		}
	}
	if retire || share.expired(now) || !share.matchesLesson(lessons) {
		return ErrMemoryChanged
	}
	if len(outgoing.live) >= LessonShareLimit || len(incoming.live) >= LessonShareLimit {
		return ErrInvalid
	}
	return nil
}

func (s *MemoryStore) sharesLocked(key rosterKey, incoming bool, now time.Time) lessonShares {
	var refs lessonShares
	for id := range s.shareIDs[key] {
		ref := s.shares[id]
		if ref.owner(incoming).TeammateID != key.teammateID {
			continue
		}
		_, sourceErr := s.memoryKeyLocked(ref.Source)
		_, recipientErr := s.memoryKeyLocked(ref.Recipient)
		if sourceErr != nil || recipientErr != nil || ref.expired(now) {
			refs.stale = append(refs.stale, id)
		} else {
			refs.live = append(refs.live, ref)
		}
	}
	return refs
}

func (s *MemoryStore) ListLessonShares(ctx context.Context, owner RosterMember, incoming bool) ([]LessonShare, error) {
	if owner.ProjectID == "" {
		return nil, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	key, err := s.memoryKeyLocked(owner)
	if err != nil {
		return nil, err
	}
	return s.sharesLocked(key, incoming, time.Now()).sorted(), nil
}

func (s *MemoryStore) deleteShareLocked(id string) {
	ref, ok := s.shares[id]
	if !ok {
		return
	}
	delete(s.shares, id)
	for _, m := range []RosterMember{ref.Source, ref.Recipient} {
		key := rosterKey{m.ProjectID, m.TeammateID}
		delete(s.shareIDs[key], id)
		if len(s.shareIDs[key]) == 0 {
			delete(s.shareIDs, key)
		}
	}
}

func (s *MemoryStore) CompareAndSetLessonShare(ctx context.Context, share LessonShare, expected, next string, retire bool) error {
	if err := validateShare(share, expected, next); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	src, err := s.memoryKeyLocked(share.Source)
	if err != nil {
		return err
	}
	dst, err := s.memoryKeyLocked(share.Recipient)
	if err != nil {
		return err
	}
	book := s.notebooks[src]
	if book.Revision != expected {
		return ErrMemoryChanged
	}
	now := time.Now()
	outgoing, incoming := s.sharesLocked(src, false, now), s.sharesLocked(dst, true, now)
	if err := checkShareChange(share, retire, book.Lessons, outgoing, incoming, now); err != nil {
		return err
	}
	if retire {
		s.deleteShareLocked(share.ID)
	} else {
		if _, exists := s.shares[share.ID]; exists {
			return ErrMemoryChanged
		}
		for _, id := range append(outgoing.stale, incoming.stale...) {
			s.deleteShareLocked(id)
		}
		share.Source.UpdatedAt, share.Recipient.UpdatedAt = time.Time{}, time.Time{}
		s.shares[share.ID] = share
		for _, key := range []rosterKey{src, dst} {
			if s.shareIDs[key] == nil {
				s.shareIDs[key] = make(map[string]struct{})
			}
			s.shareIDs[key][share.ID] = struct{}{}
		}
	}
	book.Revision = next
	s.notebooks[src] = book
	return nil
}
