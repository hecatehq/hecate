package projectruntime

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/agentprofiles"
	"github.com/hecatehq/hecate/internal/storage"
)

func (s *SQLiteStore) migrateTeammates(ctx context.Context) error {
	ts := storage.TimestampColumn(s.client)
	if _, err := s.client.DB().ExecContext(ctx, fmt.Sprintf(`
CREATE TABLE IF NOT EXISTS %s (
	id TEXT PRIMARY KEY NOT NULL,
	name TEXT NOT NULL,
	description TEXT NOT NULL,
	agent_preset_id TEXT NOT NULL DEFAULT '',
	created_at %s NOT NULL,
	updated_at %s NOT NULL
)`, s.teammatesTable, ts, ts)); err != nil {
		return err
	}
	exists, err := storage.ColumnExists(ctx, s.client, s.client.TableName("teammates"), "agent_preset_id")
	if err != nil {
		return err
	}
	if !exists {
		if _, err := s.client.DB().ExecContext(ctx, "ALTER TABLE "+s.teammatesTable+" ADD COLUMN agent_preset_id TEXT NOT NULL DEFAULT ''"); err != nil {
			return err
		}
	}
	// Receipts deliberately outlive their teammate and carry no instruction text.
	if _, err := s.client.DB().ExecContext(ctx, `CREATE TABLE IF NOT EXISTS `+s.jobReceiptsTable+` (
		request_id TEXT PRIMARY KEY NOT NULL,
		teammate_id TEXT NOT NULL,
		digest TEXT NOT NULL
	)`); err != nil {
		return err
	}
	// The FK arbitrates concurrent directory deletion and roster additions.
	// Project and role IDs instead refer to the separate Cairnline authority.
	if _, err := s.client.DB().ExecContext(ctx, fmt.Sprintf(`
CREATE TABLE IF NOT EXISTS %s (
	project_id TEXT NOT NULL,
	teammate_id TEXT NOT NULL REFERENCES %s(id),
	role_id TEXT NOT NULL,
	membership_revision TEXT NOT NULL,
	removal TEXT NOT NULL DEFAULT 'null',
	updated_at %s NOT NULL,
	PRIMARY KEY (project_id, teammate_id)
)`, s.rosterTable, s.teammatesTable, ts)); err != nil {
		return err
	}
	if err := s.migrateMembershipRevision(ctx); err != nil {
		return err
	}
	exists, err = storage.ColumnExists(ctx, s.client, s.client.TableName("project_roster"), "removal")
	if err != nil {
		return err
	}
	if !exists {
		if _, err := s.client.DB().ExecContext(ctx, "ALTER TABLE "+s.rosterTable+" ADD COLUMN removal TEXT NOT NULL DEFAULT 'null'"); err != nil {
			return err
		}
	}
	_, err = s.client.DB().ExecContext(ctx, fmt.Sprintf(`CREATE INDEX IF NOT EXISTS %s ON %s(teammate_id)`, s.client.QualifiedTable("project_roster_teammate_idx"), s.rosterTable))
	return err
}

// Bulk mutations need a distinct opaque revision per member.
func (s *SQLiteStore) rosterRevisionExpr() string {
	if s.client.Dialect() == storage.DialectPostgres {
		return "gen_random_uuid()::text"
	}
	return "lower(hex(randomblob(16)))"
}

func (s *SQLiteStore) migrateMembershipRevision(ctx context.Context) error {
	exists, err := storage.ColumnExists(ctx, s.client, s.client.TableName("project_roster"), "membership_revision")
	if err != nil || exists {
		return err
	}
	tx, err := s.client.DB().BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "ALTER TABLE "+s.rosterTable+" ADD COLUMN membership_revision TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE "+s.rosterTable+" SET membership_revision = "+s.rosterRevisionExpr()); err != nil {
		return err
	}
	return tx.Commit()
}

const teammateColumns = "id, name, description, agent_preset_id, created_at, updated_at"
const rosterColumns = "project_id, teammate_id, role_id, membership_revision, updated_at, removal"

func scanTeammate(row scanner) (Teammate, error) {
	var t Teammate
	var created, updated any
	if err := row.Scan(&t.ID, &t.Name, &t.Description, &t.AgentPresetID, &created, &updated); err != nil {
		return Teammate{}, err
	}
	var err error
	if t.CreatedAt, err = parseRuntimeTime(created); err != nil {
		return Teammate{}, err
	}
	t.UpdatedAt, err = parseRuntimeTime(updated)
	return t, err
}

func scanMember(row scanner) (RosterMember, error) {
	var m RosterMember
	var updated any
	var removal string
	if err := row.Scan(&m.ProjectID, &m.TeammateID, &m.RoleID, &m.MembershipRevision, &updated, &removal); err != nil {
		return RosterMember{}, err
	}
	if err := json.Unmarshal([]byte(removal), &m.Removal); err != nil {
		return RosterMember{}, err
	}
	if err := validateRosterRemoval(nil, m.Removal); err != nil {
		return RosterMember{}, err
	}
	var err error
	m.UpdatedAt, err = parseRuntimeTime(updated)
	return m, err
}

func (s *SQLiteStore) GetTeammate(ctx context.Context, id string) (Teammate, bool, error) {
	row := s.client.DB().QueryRowContext(ctx, "SELECT "+teammateColumns+" FROM "+s.teammatesTable+" WHERE id = ?", id)
	t, err := scanTeammate(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Teammate{}, false, nil
	}
	return t, err == nil, err
}

func (s *SQLiteStore) ListTeammates(ctx context.Context) ([]Teammate, error) {
	rows, err := s.client.DB().QueryContext(ctx, "SELECT "+teammateColumns+" FROM "+s.teammatesTable)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []Teammate{}
	for rows.Next() {
		t, err := scanTeammate(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, t)
	}
	sortTeammates(items)
	return items, rows.Err()
}

func (s *SQLiteStore) CreateTeammate(ctx context.Context, t Teammate) (Teammate, error) {
	t, err := normalizeTeammate(t)
	if err != nil {
		return Teammate{}, err
	}
	return s.insertTeammate(ctx, s.client.DB(), t)
}

func (s *SQLiteStore) insertTeammate(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, t Teammate) (Teammate, error) {
	row := db.QueryRowContext(ctx, `INSERT INTO `+s.teammatesTable+` (`+teammateColumns+`)
		VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING `+teammateColumns,
		t.ID, t.Name, t.Description, t.AgentPresetID, storage.TimestampValue(s.client, t.CreatedAt), storage.TimestampValue(s.client, t.UpdatedAt))
	stored, err := scanTeammate(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Teammate{}, ErrInvalid
	}
	return stored, err
}

func (s *SQLiteStore) CreateTeammateWithPolicy(ctx context.Context, t Teammate, key string, policy agentprofiles.Profile, policies agentprofiles.Store) (Teammate, error) {
	profiles, ok := policies.(*agentprofiles.SQLiteStore)
	t, err := normalizeTeammate(t)
	if err != nil || !ok || key == "" || t.AgentPresetID != policy.ID {
		return Teammate{}, ErrInvalid
	}
	tx, err := s.client.DB().BeginTx(ctx, nil)
	if err != nil {
		return Teammate{}, err
	}
	defer tx.Rollback()
	digest := teammateJobDigest(t, policy)
	res, err := tx.ExecContext(ctx, `INSERT INTO `+s.jobReceiptsTable+` (request_id, teammate_id, digest)
		VALUES (?, ?, ?) ON CONFLICT(request_id) DO NOTHING`, key, t.ID, digest)
	if err != nil {
		return Teammate{}, err
	}
	inserted, err := res.RowsAffected()
	if err != nil {
		return Teammate{}, err
	}
	if inserted == 0 {
		stored, err := scanTeammate(tx.QueryRowContext(ctx, "SELECT "+teammateColumns+" FROM "+s.teammatesTable+
			" WHERE id = (SELECT teammate_id FROM "+s.jobReceiptsTable+" WHERE request_id = ? AND digest = ?)", key, digest))
		if errors.Is(err, sql.ErrNoRows) {
			return Teammate{}, ErrTeammateJobChanged
		}
		return stored, err
	}
	stored, err := s.insertTeammate(ctx, tx, t)
	if err != nil {
		return Teammate{}, err
	}
	if err := profiles.InsertNew(ctx, s.client, tx, policy); err != nil {
		return Teammate{}, err
	}
	return stored, tx.Commit()
}

func (s *SQLiteStore) UpdateTeammate(ctx context.Context, t Teammate) (Teammate, error) {
	return s.updateTeammate(ctx, t, false)
}

func (s *SQLiteStore) UpdateTeammateWithPreset(ctx context.Context, t Teammate) (Teammate, error) {
	return s.updateTeammate(ctx, t, true)
}

func (s *SQLiteStore) updateTeammate(ctx context.Context, t Teammate, replacePreset bool) (Teammate, error) {
	t, err := normalizeTeammate(t)
	if err != nil {
		return Teammate{}, err
	}
	preset := sql.NullString{String: t.AgentPresetID, Valid: replacePreset}
	row := s.client.DB().QueryRowContext(ctx, `UPDATE `+s.teammatesTable+`
		SET name = ?, description = ?, agent_preset_id = COALESCE(?, agent_preset_id), updated_at = ?
		WHERE id = ? RETURNING `+teammateColumns,
		t.Name, t.Description, preset, storage.TimestampValue(s.client, t.UpdatedAt), t.ID)
	stored, err := scanTeammate(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Teammate{}, ErrNotFound
	}
	return stored, err
}

func (s *SQLiteStore) DeleteTeammate(ctx context.Context, id string) error {
	res, err := s.client.DB().ExecContext(ctx, "DELETE FROM "+s.teammatesTable+" WHERE id = ?", strings.TrimSpace(id))
	if err != nil {
		if rosterForeignKeyViolation(err) {
			return ErrTeammateInUse
		}
		return err
	}
	return checkDeleted(res)
}

func (s *SQLiteStore) ListRoster(ctx context.Context, projectID string) ([]RosterMember, error) {
	rows, err := s.client.DB().QueryContext(ctx, "SELECT "+rosterColumns+" FROM "+s.rosterTable+" WHERE project_id = ?", strings.TrimSpace(projectID))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	members := []RosterMember{}
	for rows.Next() {
		m, err := scanMember(rows)
		if err != nil {
			return nil, err
		}
		members = append(members, m)
	}
	sortRoster(members)
	return members, rows.Err()
}

func (s *SQLiteStore) UpsertRosterMember(ctx context.Context, m RosterMember) (RosterMember, error) {
	m, err := normalizeMember(m)
	if err != nil {
		return RosterMember{}, err
	}
	row := s.client.DB().QueryRowContext(ctx, `INSERT INTO `+s.rosterTable+` (`+rosterColumns+`) VALUES (?, ?, ?, ?, ?, 'null')
		ON CONFLICT(project_id, teammate_id) DO UPDATE SET role_id = excluded.role_id,
			membership_revision = CASE WHEN `+s.rosterTable+`.role_id = excluded.role_id
				THEN `+s.rosterTable+`.membership_revision ELSE excluded.membership_revision END,
			updated_at = excluded.updated_at
		WHERE `+s.rosterTable+`.removal = 'null'
		RETURNING `+rosterColumns, m.ProjectID, m.TeammateID, m.RoleID, m.MembershipRevision, storage.TimestampValue(s.client, m.UpdatedAt))
	stored, err := scanMember(row)
	if errors.Is(err, sql.ErrNoRows) {
		return RosterMember{}, ErrRosterChanged
	}
	if rosterForeignKeyViolation(err) {
		return RosterMember{}, ErrNotFound
	}
	return stored, err
}

func (s *SQLiteStore) CompareAndSetRosterRemoval(ctx context.Context, m RosterMember, next *RosterRemoval) error {
	if err := validateRosterRemoval(m.Removal, next); err != nil {
		return err
	}
	// Use the same canonical JSON text on both backends, including JSON null
	// for a member that has not begun removal.
	prev, err := json.Marshal(m.Removal)
	if err != nil {
		return err
	}
	const where = " WHERE project_id = ? AND teammate_id = ? AND membership_revision = ? AND removal = ?"
	var res sql.Result
	if next == nil {
		res, err = s.client.DB().ExecContext(ctx, "DELETE FROM "+s.rosterTable+where,
			m.ProjectID, m.TeammateID, m.MembershipRevision, string(prev))
	} else {
		encoded, encodeErr := json.Marshal(next)
		if encodeErr != nil {
			return encodeErr
		}
		res, err = s.client.DB().ExecContext(ctx, "UPDATE "+s.rosterTable+" SET removal = ?, updated_at = ?"+where,
			string(encoded), storage.TimestampValue(s.client, time.Now()), m.ProjectID, m.TeammateID, m.MembershipRevision, string(prev))
	}
	if err != nil {
		return err
	}
	count, err := res.RowsAffected()
	if err == nil && count == 0 {
		return ErrRosterChanged
	}
	return err
}

func (s *SQLiteStore) DeleteRosterMember(ctx context.Context, projectID, teammateID string) error {
	res, err := s.client.DB().ExecContext(ctx, "DELETE FROM "+s.rosterTable+" WHERE project_id = ? AND teammate_id = ?",
		strings.TrimSpace(projectID), strings.TrimSpace(teammateID))
	if err != nil {
		return err
	}
	return checkDeleted(res)
}

func checkDeleted(res sql.Result) error {
	count, err := res.RowsAffected()
	if err == nil && count == 0 {
		return ErrNotFound
	}
	return err
}

func rosterForeignKeyViolation(err error) bool {
	var pg interface{ SQLState() string }
	var sqlite interface{ Code() int }
	return errors.As(err, &pg) && pg.SQLState() == "23503" ||
		errors.As(err, &sqlite) && sqlite.Code() == 787 // SQLITE_CONSTRAINT_FOREIGNKEY
}
