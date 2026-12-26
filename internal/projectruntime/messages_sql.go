package projectruntime

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/hecatehq/hecate/internal/storage"
)

func (s *SQLiteStore) migrateMessages(ctx context.Context) error {
	db := s.client.DB()
	if _, err := db.ExecContext(ctx, fmt.Sprintf(`
CREATE TABLE IF NOT EXISTS %s (
	project_id TEXT NOT NULL,
	recipient_id TEXT NOT NULL,
	id TEXT NOT NULL,
	recipient_role TEXT NOT NULL,
	recipient_revision TEXT NOT NULL,
	source_id TEXT NOT NULL,
	source_role TEXT NOT NULL,
	source_revision TEXT NOT NULL,
	task_id TEXT NOT NULL,
	run_id TEXT NOT NULL,
	digest TEXT NOT NULL,
	created_at %s NOT NULL,
	PRIMARY KEY (project_id, recipient_id, id),
	UNIQUE (project_id, recipient_id, task_id, run_id),
	FOREIGN KEY (project_id, source_id) REFERENCES %s(project_id, teammate_id) ON DELETE CASCADE,
	FOREIGN KEY (project_id, recipient_id) REFERENCES %s(project_id, teammate_id) ON DELETE CASCADE
)`, s.messagesTable, storage.TimestampColumn(s.client), s.rosterTable, s.rosterTable)); err != nil {
		return err
	}
	_, err := db.ExecContext(ctx, "CREATE INDEX IF NOT EXISTS "+s.client.QualifiedTable("teammate_messages_source_idx")+" ON "+s.messagesTable+"(project_id, source_id)")
	return err
}

// Filter retired revisions in both directions. Return stale references for
// reclamation on the next delivery so a changed role cannot consume quota.
func (s *SQLiteStore) mailbox(ctx context.Context, q shareQueryer, owner RosterMember) ([]TeammateMessage, []string, error) {
	rows, err := q.QueryContext(ctx, `SELECT m.id, m.task_id, m.run_id, m.digest, m.created_at,
		m.source_id, m.source_role, m.source_revision,
		(a.role_id = m.source_role AND a.membership_revision = m.source_revision AND a.removal = 'null'
		 AND b.role_id = m.recipient_role AND b.membership_revision = m.recipient_revision AND b.removal = 'null'
		 AND b.role_id = ? AND b.membership_revision = ?)
		FROM `+s.messagesTable+` m
		JOIN `+s.rosterTable+` a ON a.project_id = m.project_id AND a.teammate_id = m.source_id
		JOIN `+s.rosterTable+` b ON b.project_id = m.project_id AND b.teammate_id = m.recipient_id
		WHERE m.project_id = ? AND m.recipient_id = ? LIMIT ?`,
		owner.RoleID, owner.MembershipRevision, owner.ProjectID, owner.TeammateID, MailboxLimit+1)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var live []TeammateMessage
	var stale []string
	owner.UpdatedAt = time.Time{}
	for rows.Next() {
		if len(live)+len(stale) >= MailboxLimit {
			return nil, nil, ErrInvalid
		}
		m := TeammateMessage{Recipient: owner}
		m.Source.ProjectID = owner.ProjectID
		var at any
		var active bool
		if err := rows.Scan(&m.ID, &m.TaskID, &m.RunID, &m.Digest, &at, &m.Source.TeammateID, &m.Source.RoleID, &m.Source.MembershipRevision, &active); err != nil {
			return nil, nil, err
		}
		if !active {
			stale = append(stale, m.ID)
			continue
		}
		m.CreatedAt, err = parseRuntimeTime(at)
		if err != nil {
			return nil, nil, err
		}
		live = append(live, m)
	}
	return live, stale, rows.Err()
}

func (s *SQLiteStore) ListTeammateMessages(ctx context.Context, owner RosterMember) ([]TeammateMessage, error) {
	if err := s.checkShareMember(ctx, s.client.DB(), owner, false); err != nil {
		return nil, err
	}
	live, _, err := s.mailbox(ctx, s.client.DB(), owner)
	return sortedMessages(live), err
}

func (s *SQLiteStore) DeliverTeammateMessage(ctx context.Context, m TeammateMessage) error {
	if err := m.validate(); err != nil {
		return err
	}
	tx, err := s.client.DB().BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Match the lesson grant lock order for reciprocal deliveries.
	first, second := m.Source, m.Recipient
	if first.TeammateID > second.TeammateID {
		first, second = second, first
	}
	for _, member := range []RosterMember{first, second} {
		if err := s.checkShareMember(ctx, tx, member, true); err != nil {
			return err
		}
	}
	live, stale, err := s.mailbox(ctx, tx, m.Recipient)
	if err != nil {
		return err
	}
	if err := checkDelivery(live, m); err != nil {
		return err
	}
	for _, id := range stale {
		if err := s.deleteMessage(ctx, tx, m.Recipient, id); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO `+s.messagesTable+` (
		project_id, recipient_id, id, recipient_role, recipient_revision,
		source_id, source_role, source_revision, task_id, run_id, digest, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		m.Recipient.ProjectID, m.Recipient.TeammateID, m.ID, m.Recipient.RoleID, m.Recipient.MembershipRevision,
		m.Source.TeammateID, m.Source.RoleID, m.Source.MembershipRevision, m.TaskID, m.RunID, m.Digest, storage.TimestampValue(s.client, m.CreatedAt))
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (s *SQLiteStore) deleteMessage(ctx context.Context, tx storage.Tx, owner RosterMember, id string) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM `+s.messagesTable+` WHERE project_id = ? AND recipient_id = ? AND id = ?`, owner.ProjectID, owner.TeammateID, id)
	return err
}

func (s *SQLiteStore) DismissTeammateMessage(ctx context.Context, owner RosterMember, id string) error {
	if id == "" {
		return ErrInvalid
	}
	tx, err := s.client.DB().BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.checkShareMember(ctx, tx, owner, true); err != nil {
		return err
	}
	live, _, err := s.mailbox(ctx, tx, owner)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(live, func(m TeammateMessage) bool { return m.ID == id }) {
		return ErrNotFound
	}
	if err := s.deleteMessage(ctx, tx, owner, id); err != nil {
		return err
	}
	return tx.Commit()
}
