package projectruntime

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/hecatehq/hecate/internal/storage"
)

// The unique index covers outgoing lookups. Keep a second index for incoming
// lookups and FK cascades. Times must match the notebook to the nanosecond,
// including on PostgreSQL where native timestamps round to microseconds.
func (s *SQLiteStore) migrateLessonShares(ctx context.Context) error {
	db := s.client.DB()
	if _, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS `+s.sharesTable+` (
		id TEXT PRIMARY KEY NOT NULL,
		project_id TEXT NOT NULL,
		source_id TEXT NOT NULL,
		source_role TEXT NOT NULL,
		source_revision TEXT NOT NULL,
		recipient_id TEXT NOT NULL,
		recipient_role TEXT NOT NULL,
		recipient_revision TEXT NOT NULL,
		lesson_id TEXT NOT NULL,
		version INTEGER NOT NULL,
		generation TEXT NOT NULL,
		digest TEXT NOT NULL,
		created_at TEXT NOT NULL,
		expires_at TEXT NOT NULL,
		UNIQUE(project_id, source_id, recipient_id, lesson_id),
		FOREIGN KEY (project_id, source_id) REFERENCES `+s.rosterTable+`(project_id, teammate_id) ON DELETE CASCADE,
		FOREIGN KEY (project_id, recipient_id) REFERENCES `+s.rosterTable+`(project_id, teammate_id) ON DELETE CASCADE
	)`); err != nil {
		return err
	}
	_, err := db.ExecContext(ctx, "CREATE INDEX IF NOT EXISTS "+s.client.QualifiedTable("lesson_shares_recipient_idx")+" ON "+s.sharesTable+"(project_id, recipient_id)")
	return err
}

type shareQueryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// Inspect only the bounded edge set for one participant. Retain stale IDs for
// cleanup on write; do not read any other participant's private notebook.
func (s *SQLiteStore) lessonShares(ctx context.Context, q shareQueryer, owner RosterMember, incoming bool, now time.Time) (lessonShares, error) {
	var refs lessonShares
	column := "g.source_id"
	if incoming {
		column = "g.recipient_id"
	}
	rows, err := q.QueryContext(ctx, `SELECT g.id, g.source_id, g.source_role, g.source_revision,
		g.recipient_id, g.recipient_role, g.recipient_revision,
		g.lesson_id, g.version, g.generation, g.digest, g.created_at, g.expires_at,
		(a.role_id = g.source_role AND a.membership_revision = g.source_revision AND a.removal = 'null'
		 AND b.role_id = g.recipient_role AND b.membership_revision = g.recipient_revision AND b.removal = 'null')
		FROM `+s.sharesTable+` g
		JOIN `+s.rosterTable+` a ON a.project_id = g.project_id AND a.teammate_id = g.source_id
		JOIN `+s.rosterTable+` b ON b.project_id = g.project_id AND b.teammate_id = g.recipient_id
		WHERE g.project_id = ? AND `+column+` = ? LIMIT ?`, owner.ProjectID, owner.TeammateID, LessonShareLimit+1)
	if err != nil {
		return refs, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(refs.live)+len(refs.stale) >= LessonShareLimit {
			return refs, ErrInvalid
		}
		var g LessonShare
		var active bool
		var created, expires string
		g.Source.ProjectID, g.Recipient.ProjectID = owner.ProjectID, owner.ProjectID
		if err := rows.Scan(&g.ID, &g.Source.TeammateID, &g.Source.RoleID, &g.Source.MembershipRevision,
			&g.Recipient.TeammateID, &g.Recipient.RoleID, &g.Recipient.MembershipRevision,
			&g.LessonID, &g.Version, &g.Generation, &g.Digest, &created, &expires, &active); err != nil {
			return refs, err
		}
		if g.CreatedAt.UnmarshalText([]byte(created)) != nil || g.ExpiresAt.UnmarshalText([]byte(expires)) != nil {
			return refs, ErrInvalid
		}
		if !active || g.expired(now) {
			refs.stale = append(refs.stale, g.ID)
		} else if m := g.owner(incoming); m.MembershipRevision != owner.MembershipRevision || m.RoleID != owner.RoleID {
			return refs, ErrRosterChanged
		} else {
			refs.live = append(refs.live, g)
		}
	}
	return refs, rows.Err()
}

func (s *SQLiteStore) checkShareMember(ctx context.Context, q shareQueryer, owner RosterMember, lock bool) error {
	if owner.ProjectID == "" {
		return ErrInvalid
	}
	row, err := s.memoryRow(owner)
	if err != nil {
		return err
	}
	query := "SELECT 1 FROM " + row.table + row.where
	// SQLite transactions start with BEGIN IMMEDIATE; PostgreSQL needs
	// explicit locks to fence membership changes and concurrent quotas.
	if lock && s.client.Dialect() == storage.DialectPostgres {
		query += " FOR UPDATE"
	}
	var found int
	err = q.QueryRowContext(ctx, query, row.args...).Scan(&found)
	if errors.Is(err, sql.ErrNoRows) {
		return row.missing
	}
	return err
}

func (s *SQLiteStore) ListLessonShares(ctx context.Context, owner RosterMember, incoming bool) ([]LessonShare, error) {
	if err := s.checkShareMember(ctx, s.client.DB(), owner, false); err != nil {
		return nil, err
	}
	refs, err := s.lessonShares(ctx, s.client.DB(), owner, incoming, time.Now())
	if err != nil {
		return nil, err
	}
	return refs.sorted(), nil
}

func (s *SQLiteStore) deleteShares(ctx context.Context, tx storage.Tx, ids []string) error {
	slices.Sort(ids)
	for _, id := range slices.Compact(ids) {
		if _, err := tx.ExecContext(ctx, "DELETE FROM "+s.sharesTable+" WHERE id = ?", id); err != nil {
			return err
		}
	}
	return nil
}

func (s *SQLiteStore) CompareAndSetLessonShare(ctx context.Context, g LessonShare, expected, next string, retire bool) error {
	if err := validateShare(g, expected, next); err != nil {
		return err
	}
	tx, err := s.client.DB().BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Lock both endpoints in a stable order, even for opposite grants.
	first, second := g.Source, g.Recipient
	if first.TeammateID > second.TeammateID {
		first, second = second, first
	}
	for _, m := range []RosterMember{first, second} {
		if err := s.checkShareMember(ctx, tx, m, true); err != nil {
			return err
		}
	}
	var encoded string
	err = tx.QueryRowContext(ctx, "UPDATE "+s.rosterTable+` SET memory_revision = ?
		WHERE project_id = ? AND teammate_id = ? AND memory_revision = ? RETURNING memory_lessons`,
		next, g.Source.ProjectID, g.Source.TeammateID, expected).Scan(&encoded)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrMemoryChanged
	}
	if err != nil {
		return err
	}
	var lessons []TeammateLesson
	if !retire && json.Unmarshal([]byte(encoded), &lessons) != nil {
		return ErrInvalid
	}
	now := time.Now()
	outgoing, err := s.lessonShares(ctx, tx, g.Source, false, now)
	if err != nil {
		return err
	}
	incoming, err := s.lessonShares(ctx, tx, g.Recipient, true, now)
	if err != nil {
		return err
	}
	if err := checkShareChange(g, retire, lessons, outgoing, incoming, now); err != nil {
		return err
	}
	if retire {
		if err := s.deleteShares(ctx, tx, []string{g.ID}); err != nil {
			return err
		}
	} else {
		stale := append(outgoing.stale, incoming.stale...)
		if slices.Contains(stale, g.ID) {
			return ErrMemoryChanged
		}
		if err := s.deleteShares(ctx, tx, stale); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO `+s.sharesTable+` (
			id, project_id, source_id, source_role, source_revision, recipient_id, recipient_role, recipient_revision,
			lesson_id, version, generation, digest, created_at, expires_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
			g.ID, g.Source.ProjectID, g.Source.TeammateID, g.Source.RoleID, g.Source.MembershipRevision,
			g.Recipient.TeammateID, g.Recipient.RoleID, g.Recipient.MembershipRevision,
			g.LessonID, g.Version, g.Generation, g.Digest, g.CreatedAt.UTC().Format(time.RFC3339Nano), g.ExpiresAt.UTC().Format(time.RFC3339Nano))
		if err != nil {
			return err
		}
		count, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if count != 1 {
			return ErrMemoryChanged
		}
	}
	return tx.Commit()
}
