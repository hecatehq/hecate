package projectruntime

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"time"
)

const MailboxLimit = 20

var (
	ErrMailboxFull   = errors.New("dismiss a message before sending another to this teammate")
	ErrMessageQueued = errors.New("this run is already in the teammate's mailbox")
)

// TeammateMessage pins a reviewed answer, never a second copy of its text.
// The original Task and Run remain authoritative even after delivery.
type TeammateMessage struct {
	ID, TaskID, RunID, Digest string
	Source, Recipient         RosterMember
	CreatedAt                 time.Time
}

func (m TeammateMessage) validate() error {
	if m.ID == "" || m.TaskID == "" || m.RunID == "" || m.Digest == "" || m.CreatedAt.IsZero() ||
		m.Source.ProjectID == "" || m.Source.ProjectID != m.Recipient.ProjectID ||
		m.Source.TeammateID == m.Recipient.TeammateID {
		return ErrInvalid
	}
	if err := validateMemoryOwner(m.Source); err != nil {
		return err
	}
	return validateMemoryOwner(m.Recipient)
}

func checkDelivery(messages []TeammateMessage, m TeammateMessage) error {
	for _, row := range messages {
		if row.ID == m.ID || (row.TaskID == m.TaskID && row.RunID == m.RunID) {
			return ErrMessageQueued
		}
	}
	if len(messages) >= MailboxLimit {
		return ErrMailboxFull
	}
	return nil
}

func sortedMessages(messages []TeammateMessage) []TeammateMessage {
	slices.SortFunc(messages, func(a, b TeammateMessage) int {
		return cmp.Or(a.CreatedAt.Compare(b.CreatedAt), cmp.Compare(a.ID, b.ID))
	})
	return messages
}

func (s *MemoryStore) messagesLocked(key rosterKey) []TeammateMessage {
	return slices.DeleteFunc(slices.Clone(s.mailboxes[key]), func(m TeammateMessage) bool {
		_, a := s.memoryKeyLocked(m.Source)
		_, b := s.memoryKeyLocked(m.Recipient)
		return a != nil || b != nil
	})
}

func (s *MemoryStore) ListTeammateMessages(ctx context.Context, owner RosterMember) ([]TeammateMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if owner.ProjectID == "" {
		return nil, ErrInvalid
	}
	key, err := s.memoryKeyLocked(owner)
	if err != nil {
		return nil, err
	}
	return sortedMessages(s.messagesLocked(key)), nil
}

func (s *MemoryStore) DeliverTeammateMessage(ctx context.Context, m TeammateMessage) error {
	if err := m.validate(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if _, err := s.memoryKeyLocked(m.Source); err != nil {
		return err
	}
	key, err := s.memoryKeyLocked(m.Recipient)
	if err != nil {
		return err
	}
	messages := s.messagesLocked(key)
	if err := checkDelivery(messages, m); err != nil {
		return err
	}
	m.Source.UpdatedAt, m.Recipient.UpdatedAt = time.Time{}, time.Time{}
	s.mailboxes[key] = append(messages, m)
	return nil
}

func (s *MemoryStore) DismissTeammateMessage(ctx context.Context, owner RosterMember, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if owner.ProjectID == "" || id == "" {
		return ErrInvalid
	}
	key, err := s.memoryKeyLocked(owner)
	if err != nil {
		return err
	}
	rows := s.messagesLocked(key)
	for i, m := range rows {
		if m.ID == id {
			s.mailboxes[key] = slices.Delete(rows, i, i+1)
			return nil
		}
	}
	return ErrNotFound
}

func (s *MemoryStore) deleteMessagesLocked(key rosterKey) {
	delete(s.mailboxes, key)
	for recipient, rows := range s.mailboxes {
		if recipient.projectID == key.projectID {
			s.mailboxes[recipient] = slices.DeleteFunc(rows, func(m TeammateMessage) bool {
				return m.Source.TeammateID == key.teammateID
			})
		}
	}
}
