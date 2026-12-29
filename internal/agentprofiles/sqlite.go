package agentprofiles

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/storage"
)

type SQLiteStore struct {
	client  storage.SQLClient
	backend string
	table   string
}

type profileQueryer interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

type profileExecutor interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func NewSQLiteStore(ctx context.Context, client *storage.SQLiteClient) (*SQLiteStore, error) {
	return newSQLStore(ctx, client)
}

func NewPostgresStore(ctx context.Context, client *storage.PostgresClient) (*SQLiteStore, error) {
	return newSQLStore(ctx, client)
}

func newSQLStore(ctx context.Context, client storage.SQLClient) (*SQLiteStore, error) {
	if client == nil {
		return nil, errors.New("sql client is required")
	}
	store := &SQLiteStore{
		client:  client,
		backend: client.Backend(),
		table:   client.QualifiedTable("agent_profiles"),
	}
	if err := store.migrate(ctx); err != nil {
		return nil, err
	}
	return store, nil
}

func (s *SQLiteStore) Backend() string { return s.backend }

func (s *SQLiteStore) migrate(ctx context.Context) error {
	timestampColumn := storage.TimestampColumnDefaultZero(s.client)
	_, err := s.client.DB().ExecContext(ctx, `
CREATE TABLE IF NOT EXISTS `+s.table+` (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    surface TEXT NOT NULL DEFAULT 'any',
    provider_hint TEXT NOT NULL DEFAULT '',
    model_hint TEXT NOT NULL DEFAULT '',
    execution_profile TEXT NOT NULL DEFAULT '',
    tools_enabled INTEGER NOT NULL DEFAULT 0,
    writes_allowed INTEGER NOT NULL DEFAULT 0,
    network_allowed INTEGER NOT NULL DEFAULT 0,
	browser_allowed INTEGER NOT NULL DEFAULT 0,
	browser_interactions_allowed INTEGER NOT NULL DEFAULT 0,
	browser_text_entry_allowed INTEGER NOT NULL DEFAULT 0,
	browser_allowed_origins TEXT NOT NULL DEFAULT '[]',
    approval_policy TEXT NOT NULL DEFAULT 'inherit',
    project_memory_policy TEXT NOT NULL DEFAULT 'inherit',
    context_source_policy TEXT NOT NULL DEFAULT 'inherit',
    skill_ids TEXT NOT NULL DEFAULT '[]',
    external_agent_kind TEXT NOT NULL DEFAULT '',
    external_agent_options TEXT NOT NULL DEFAULT '{}',
    created_at `+timestampColumn+`,
    updated_at `+timestampColumn+`
)`)
	if err != nil {
		return err
	}
	for _, column := range []struct {
		name       string
		definition string
	}{
		{name: "browser_allowed", definition: "INTEGER NOT NULL DEFAULT 0"},
		{name: "browser_interactions_allowed", definition: "INTEGER NOT NULL DEFAULT 0"},
		{name: "browser_text_entry_allowed", definition: "INTEGER NOT NULL DEFAULT 0"},
		{name: "browser_allowed_origins", definition: "TEXT NOT NULL DEFAULT '[]'"},
	} {
		exists, err := storage.ColumnExists(ctx, s.client, s.client.TableName("agent_profiles"), column.name)
		if err != nil {
			return fmt.Errorf("inspect %s agent profile %s column: %w", s.backend, column.name, err)
		}
		if exists {
			continue
		}
		if _, err := s.client.DB().ExecContext(ctx, fmt.Sprintf(
			`ALTER TABLE %s ADD COLUMN %s %s`, s.table, column.name, column.definition,
		)); err != nil {
			return fmt.Errorf("migrate %s agent profile %s column: %w", s.backend, column.name, err)
		}
	}
	return nil
}

func (s *SQLiteStore) Create(ctx context.Context, profile Profile) (Profile, error) {
	profile = normalizeProfile(profile, time.Now().UTC())
	if IsBuiltInProfileID(profile.ID) || profile.BuiltIn {
		return Profile{}, ErrBuiltIn
	}
	if err := validateProfile(profile); err != nil {
		return Profile{}, err
	}
	if err := s.upsert(ctx, profile); err != nil {
		return Profile{}, err
	}
	return cloneProfile(profile), nil
}

func (s *SQLiteStore) Get(ctx context.Context, id string) (Profile, bool, error) {
	id = strings.TrimSpace(id)
	if profile, ok := BuiltInProfile(id); ok {
		return profile, true, nil
	}
	return s.getWith(ctx, s.client.DB(), id, false)
}

func (s *SQLiteStore) getWith(ctx context.Context, queryer profileQueryer, id string, lock bool) (Profile, bool, error) {
	query := selectAgentProfileSQL(s.table) + " WHERE id = ?"
	// SQLite transactions acquire a writer lock up front through the client's
	// _txlock=immediate configuration. PostgreSQL needs an explicit row lock to
	// give Update the same read-modify-write serialization.
	if lock && s.client.Dialect() == storage.DialectPostgres {
		query += " FOR UPDATE"
	}
	row := queryer.QueryRowContext(ctx, query, id)
	profile, err := scanAgentProfile(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Profile{}, false, nil
	}
	if err != nil {
		return Profile{}, false, err
	}
	return cloneProfile(profile), true, nil
}

func (s *SQLiteStore) List(ctx context.Context) ([]Profile, error) {
	rows, err := s.client.DB().QueryContext(ctx, selectAgentProfileSQL(s.table)+" ORDER BY updated_at DESC, name ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := BuiltInProfiles()
	for rows.Next() {
		item, err := scanAgentProfile(rows)
		if err != nil {
			return nil, err
		}
		if IsBuiltInProfileID(item.ID) {
			continue
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sortProfiles(items)
	return items, nil
}

func (s *SQLiteStore) Update(ctx context.Context, id string, update func(*Profile)) (Profile, error) {
	id = strings.TrimSpace(id)
	if IsBuiltInProfileID(id) {
		return Profile{}, ErrBuiltIn
	}
	tx, err := s.client.DB().BeginTx(ctx, nil)
	if err != nil {
		return Profile{}, fmt.Errorf("begin %s agent profile update: %w", s.backend, err)
	}
	defer func() { _ = tx.Rollback() }()

	profile, ok, err := s.getWith(ctx, tx, id, true)
	if err != nil {
		return Profile{}, err
	}
	if !ok {
		return Profile{}, ErrNotFound
	}
	createdAt := profile.CreatedAt
	originalID := profile.ID
	if update != nil {
		update(&profile)
	}
	profile.ID = originalID
	profile.CreatedAt = createdAt
	profile.UpdatedAt = time.Now().UTC()
	profile = normalizeProfile(profile, profile.UpdatedAt)
	if err := validateProfile(profile); err != nil {
		return Profile{}, err
	}
	if err := s.upsertWith(ctx, tx, profile); err != nil {
		return Profile{}, err
	}
	if err := tx.Commit(); err != nil {
		return Profile{}, fmt.Errorf("commit %s agent profile update: %w", s.backend, err)
	}
	return cloneProfile(profile), nil
}

func (s *SQLiteStore) Delete(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	if IsBuiltInProfileID(id) {
		return ErrBuiltIn
	}
	res, err := s.client.DB().ExecContext(ctx, `DELETE FROM `+s.table+` WHERE id = ?`, id)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *SQLiteStore) upsert(ctx context.Context, profile Profile) error {
	return s.upsertWith(ctx, s.client.DB(), profile)
}

// InsertNew binds a new policy to a caller's transaction on the same runtime.
// A plain INSERT keeps an ID collision from editing another policy.
func (s *SQLiteStore) InsertNew(ctx context.Context, client storage.SQLClient, tx storage.Tx, profile Profile) error {
	if client != s.client || tx == nil {
		return ErrInvalid
	}
	profile = normalizeProfile(profile, time.Now().UTC())
	if IsBuiltInProfileID(profile.ID) || profile.BuiltIn {
		return ErrBuiltIn
	}
	if err := validateProfile(profile); err != nil {
		return err
	}
	return s.writeWith(ctx, tx, profile, false)
}

func (s *SQLiteStore) upsertWith(ctx context.Context, executor profileExecutor, profile Profile) error {
	return s.writeWith(ctx, executor, profile, true)
}

func (s *SQLiteStore) writeWith(ctx context.Context, executor profileExecutor, profile Profile, replace bool) error {
	skills, err := json.Marshal(profile.SkillIDs)
	if err != nil {
		return err
	}
	options, err := json.Marshal(profile.ExternalAgentOptions)
	if err != nil {
		return err
	}
	browserOrigins, err := json.Marshal(profile.BrowserAllowedOrigins)
	if err != nil {
		return err
	}
	query := `
INSERT INTO ` + s.table + ` (
    id, name, description, instructions, surface, provider_hint, model_hint,
    execution_profile, tools_enabled, writes_allowed, network_allowed,
    browser_allowed, browser_interactions_allowed, browser_text_entry_allowed, browser_allowed_origins,
    approval_policy, project_memory_policy, context_source_policy, skill_ids,
    external_agent_kind, external_agent_options, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	if replace {
		query += `
ON CONFLICT(id) DO UPDATE SET
    name = excluded.name,
    description = excluded.description,
    instructions = excluded.instructions,
    surface = excluded.surface,
    provider_hint = excluded.provider_hint,
    model_hint = excluded.model_hint,
    execution_profile = excluded.execution_profile,
    tools_enabled = excluded.tools_enabled,
    writes_allowed = excluded.writes_allowed,
    network_allowed = excluded.network_allowed,
	browser_allowed = excluded.browser_allowed,
	browser_interactions_allowed = excluded.browser_interactions_allowed,
	browser_text_entry_allowed = excluded.browser_text_entry_allowed,
	browser_allowed_origins = excluded.browser_allowed_origins,
    approval_policy = excluded.approval_policy,
    project_memory_policy = excluded.project_memory_policy,
    context_source_policy = excluded.context_source_policy,
    skill_ids = excluded.skill_ids,
    external_agent_kind = excluded.external_agent_kind,
    external_agent_options = excluded.external_agent_options,
    updated_at = excluded.updated_at`
	}
	_, err = executor.ExecContext(ctx, query,
		profile.ID,
		profile.Name,
		profile.Description,
		profile.Instructions,
		profile.Surface,
		profile.ProviderHint,
		profile.ModelHint,
		profile.ExecutionProfile,
		boolInt(profile.ToolsEnabled),
		boolInt(profile.WritesAllowed),
		boolInt(profile.NetworkAllowed),
		boolInt(profile.BrowserAllowed),
		boolInt(profile.BrowserInteractionsAllowed),
		boolInt(profile.BrowserTextEntryAllowed),
		string(browserOrigins),
		profile.ApprovalPolicy,
		profile.ProjectMemoryPolicy,
		profile.ContextSourcePolicy,
		string(skills),
		profile.ExternalAgentKind,
		string(options),
		storage.TimestampValue(s.client, profile.CreatedAt),
		storage.TimestampValue(s.client, profile.UpdatedAt),
	)
	return err
}

func selectAgentProfileSQL(table string) string {
	return `SELECT id, name, description, instructions, surface, provider_hint, model_hint,
execution_profile, tools_enabled, writes_allowed, network_allowed, browser_allowed,
browser_interactions_allowed, browser_text_entry_allowed, browser_allowed_origins, approval_policy,
project_memory_policy, context_source_policy, skill_ids, external_agent_kind,
external_agent_options, created_at, updated_at FROM ` + table
}

type scanner interface {
	Scan(dest ...any) error
}

func scanAgentProfile(row scanner) (Profile, error) {
	var profile Profile
	var tools, writes, network, browser, browserInteractions, browserTextEntry int
	var skillsRaw, optionsRaw, browserOriginsRaw string
	var createdAt, updatedAt any
	if err := row.Scan(
		&profile.ID,
		&profile.Name,
		&profile.Description,
		&profile.Instructions,
		&profile.Surface,
		&profile.ProviderHint,
		&profile.ModelHint,
		&profile.ExecutionProfile,
		&tools,
		&writes,
		&network,
		&browser,
		&browserInteractions,
		&browserTextEntry,
		&browserOriginsRaw,
		&profile.ApprovalPolicy,
		&profile.ProjectMemoryPolicy,
		&profile.ContextSourcePolicy,
		&skillsRaw,
		&profile.ExternalAgentKind,
		&optionsRaw,
		&createdAt,
		&updatedAt,
	); err != nil {
		return Profile{}, err
	}
	profile.ToolsEnabled = tools != 0
	profile.WritesAllowed = writes != 0
	profile.NetworkAllowed = network != 0
	profile.BrowserAllowed = browser != 0
	profile.BrowserInteractionsAllowed = browserInteractions != 0
	profile.BrowserTextEntryAllowed = browserTextEntry != 0
	_ = json.Unmarshal([]byte(skillsRaw), &profile.SkillIDs)
	_ = json.Unmarshal([]byte(browserOriginsRaw), &profile.BrowserAllowedOrigins)
	_ = json.Unmarshal([]byte(optionsRaw), &profile.ExternalAgentOptions)
	var err error
	if profile.CreatedAt, err = parseProfileTime(createdAt); err != nil {
		return Profile{}, fmt.Errorf("parse agent profile created_at: %w", err)
	}
	if profile.UpdatedAt, err = parseProfileTime(updatedAt); err != nil {
		return Profile{}, fmt.Errorf("parse agent profile updated_at: %w", err)
	}
	return normalizeProfile(profile, profile.UpdatedAt), nil
}

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func parseProfileTime(value any) (time.Time, error) {
	// RFC3339 drops seconds from historical zone offsets, so preserve the
	// driver's typed timestamp until it has been converted to UTC.
	if timestamp, ok := value.(time.Time); ok {
		return timestamp.UTC(), nil
	}
	text, ok := value.(string)
	if !ok {
		return time.Time{}, fmt.Errorf("unsupported agent profile timestamp type %T", value)
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return time.Time{}, nil
	}
	parsed, err := time.Parse(time.RFC3339Nano, text)
	if err != nil {
		return time.Time{}, err
	}
	return parsed.UTC(), nil
}
