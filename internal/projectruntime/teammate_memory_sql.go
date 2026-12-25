package projectruntime

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

// Keep notebooks on their owner rows, outside the public directory and roster
// projections. Both SQL backends then erase them on every owner deletion path.
// The built-in personal contact has no directory row and cannot be deleted.
func (s *SQLiteStore) migrateTeammateMemory(ctx context.Context) error {
	db := s.client.DB()
	for _, name := range []string{"teammates", "project_roster"} {
		for _, column := range []struct{ name, definition string }{
			{"memory_revision", "TEXT NOT NULL DEFAULT ''"},
			{"memory_lessons", "TEXT NOT NULL DEFAULT 'null'"},
		} {
			exists, err := storage.ColumnExists(ctx, s.client, s.client.TableName(name), column.name)
			if err != nil {
				return err
			}
			if !exists {
				if _, err := db.ExecContext(ctx, "ALTER TABLE "+s.client.QualifiedTable(name)+" ADD COLUMN "+column.name+" "+column.definition); err != nil {
					return err
				}
			}
		}
	}
	if _, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS `+s.personalMemoryTable+` (
		id TEXT PRIMARY KEY NOT NULL,
		memory_revision TEXT NOT NULL DEFAULT '',
		memory_lessons TEXT NOT NULL DEFAULT 'null'
	)`); err != nil {
		return err
	}
	return nil
}

type memoryRow struct {
	table, where string
	args         []any
	missing      error
}

func (s *SQLiteStore) memoryRow(owner RosterMember) (memoryRow, error) {
	if err := validateMemoryOwner(owner); err != nil {
		return memoryRow{}, err
	}
	if owner.ProjectID != "" {
		return memoryRow{
			table:   s.rosterTable,
			where:   " WHERE project_id = ? AND teammate_id = ? AND role_id = ? AND membership_revision = ? AND removal = 'null'",
			args:    []any{owner.ProjectID, owner.TeammateID, owner.RoleID, owner.MembershipRevision},
			missing: ErrRosterChanged,
		}, nil
	}
	table := s.teammatesTable
	if owner.TeammateID == types.PersonalTeammateID {
		table = s.personalMemoryTable
	}
	return memoryRow{table: table, where: " WHERE id = ?", args: []any{owner.TeammateID}, missing: ErrNotFound}, nil
}

func (s *SQLiteStore) GetTeammateMemory(ctx context.Context, owner RosterMember) (TeammateMemory, error) {
	row, err := s.memoryRow(owner)
	if err != nil {
		return TeammateMemory{}, err
	}
	var notebook TeammateMemory
	var lessons string
	query := "SELECT memory_revision, memory_lessons FROM " + row.table + row.where
	err = s.client.DB().QueryRowContext(ctx, query, row.args...).Scan(&notebook.Revision, &lessons)
	if errors.Is(err, sql.ErrNoRows) {
		if row.table == s.personalMemoryTable {
			// A built-in contact exists even before its first confirmed note.
			return TeammateMemory{}, nil
		}
		return TeammateMemory{}, row.missing
	}
	if err != nil {
		return TeammateMemory{}, err
	}
	if err := json.Unmarshal([]byte(lessons), &notebook.Lessons); err != nil {
		return TeammateMemory{}, errors.New("invalid stored teammate memory")
	}
	return notebook, nil
}

func (s *SQLiteStore) CompareAndSetTeammateMemory(ctx context.Context, owner RosterMember, expected string, next TeammateMemory) error {
	if !validMemoryRevision(expected, next.Revision) {
		return ErrInvalid
	}
	row, err := s.memoryRow(owner)
	if err != nil {
		return err
	}
	lessons, err := json.Marshal(next.Lessons)
	if err != nil {
		return err
	}
	// The same UPDATE tests ownership, departure and revision. A subsequent
	// lookup only classifies conflicts; it never authorizes a retry.
	query := "UPDATE " + row.table + " SET memory_revision = ?, memory_lessons = ?" + row.where + " AND memory_revision = ?"
	args := append([]any{next.Revision, string(lessons)}, row.args...)
	args = append(args, expected)
	if row.table == s.personalMemoryTable && expected == "" {
		query = "INSERT INTO " + row.table + " (id, memory_revision, memory_lessons) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING"
		args = []any{types.PersonalTeammateID, next.Revision, string(lessons)}
	}
	res, err := s.client.DB().ExecContext(ctx, query, args...)
	if err != nil {
		return err
	}
	count, err := res.RowsAffected()
	if err != nil || count != 0 {
		return err
	}
	if row.table == s.personalMemoryTable {
		return ErrMemoryChanged
	}
	var found int
	err = s.client.DB().QueryRowContext(ctx, "SELECT 1 FROM "+row.table+row.where, row.args...).Scan(&found)
	if errors.Is(err, sql.ErrNoRows) {
		return row.missing
	}
	if err != nil {
		return err
	}
	return ErrMemoryChanged
}
