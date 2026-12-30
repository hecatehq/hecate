package connectedapps

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"github.com/hecatehq/hecate/internal/controlplane"
	"github.com/hecatehq/hecate/internal/storage"
)

// A revision covers the entire connection. Replacing credentials and
// invalidating every grant must be one compare-and-swap, also across hosts.
type record struct {
	revision, ciphertext string
}

type store struct {
	db         storage.DB
	table, key string
	mu         sync.Mutex
	records    map[string]record
}

func openStore(ctx context.Context, client storage.SQLClient, key string) (*store, error) {
	s := &store{key: controlplane.StorageKey(key)}
	if client == nil {
		s.records = make(map[string]record)
		return s, nil
	}
	s.db = client.DB()
	s.table = client.QualifiedTable("connected_apps")
	_, err := s.db.ExecContext(ctx, fmt.Sprintf(`CREATE TABLE IF NOT EXISTS %s (
 store_key TEXT NOT NULL, app TEXT NOT NULL, revision TEXT NOT NULL, ciphertext TEXT NOT NULL,
 PRIMARY KEY (store_key, app))`, s.table))
	if err != nil {
		return nil, err
	}
	return s, nil
}

// Read accounts and the grants that point at them in one snapshot. The
// runtime only decrypts the chosen account after checking its grant.
func (s *store) snapshot(ctx context.Context, keys []string) (map[string]record, error) {
	out := make(map[string]record, len(keys))
	if len(keys) == 0 {
		return out, nil
	}
	if s.db == nil {
		s.mu.Lock()
		defer s.mu.Unlock()
		for _, key := range keys {
			out[key] = s.records[key]
		}
		return out, nil
	}
	predicate, args := s.match(keys)
	rows, err := s.db.QueryContext(ctx, "SELECT app, revision, ciphertext FROM "+s.table+" WHERE "+predicate, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var key string
		var r record
		if err := rows.Scan(&key, &r.revision, &r.ciphertext); err != nil {
			return nil, err
		}
		out[key] = r
	}
	return out, rows.Err()
}

func (s *store) match(keys []string) (string, []any) {
	args := []any{s.key}
	for _, key := range keys {
		args = append(args, key)
	}
	marks := strings.TrimSuffix(strings.Repeat("?,", len(keys)), ",")
	return "store_key=? AND app IN (" + marks + ")", args
}

func (s *store) remove(ctx context.Context, keys ...string) error {
	if len(keys) == 0 {
		return nil
	}
	if s.db == nil {
		s.mu.Lock()
		defer s.mu.Unlock()
		for _, key := range keys {
			delete(s.records, key)
		}
		return nil
	}
	predicate, args := s.match(keys)
	_, err := s.db.ExecContext(ctx, "DELETE FROM "+s.table+" WHERE "+predicate, args...)
	return err
}

// Bind each encrypted record to its purpose, owner and version. Swapping
// ciphertext between user and bot slots must never change who performs a call.
type sealedRecord struct {
	Namespace, Key, Revision string
	Data                     json.RawMessage
}

func (s *Service) seal(key, revision string, value any) (string, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return "", ErrUnavailable
	}
	body, err := json.Marshal(sealedRecord{Namespace: s.store.key, Key: key, Revision: revision, Data: data})
	if err != nil {
		return "", ErrUnavailable
	}
	ciphertext, err := s.cipher.Encrypt(string(body))
	if err != nil {
		return "", ErrUnavailable
	}
	return ciphertext, nil
}

func (s *Service) open(key string, r record, dst any) error {
	body, err := s.cipher.Decrypt(r.ciphertext)
	var v sealedRecord
	if err != nil || r.revision == "" || json.Unmarshal([]byte(body), &v) != nil ||
		v.Namespace != s.store.key || v.Key != key || v.Revision != r.revision || json.Unmarshal(v.Data, dst) != nil {
		return ErrUnavailable
	}
	return nil
}

type accountVersion struct{ key, revision string }

// Check every referenced account at the same instant as the grant CAS.
// A rotation during editing must invalidate the entire permission change.
func (s *store) replace(ctx context.Context, app, expected string, next record, accounts ...accountVersion) error {
	if s.db == nil {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.records[app].revision != expected {
			return ErrChanged
		}
		for _, account := range accounts {
			if s.records[account.key].revision != account.revision {
				return ErrChanged
			}
		}
		s.records[app] = next
		return nil
	}
	var query string
	var args []any
	if expected == "" {
		query = "INSERT INTO " + s.table + " (store_key,app,revision,ciphertext) SELECT ?,?,?,? WHERE 1=1"
		args = []any{s.key, app, next.revision, next.ciphertext}
	} else {
		query = "UPDATE " + s.table + " SET revision=?, ciphertext=? WHERE store_key=? AND app=? AND revision=?"
		args = []any{next.revision, next.ciphertext, s.key, app, expected}
	}
	for _, account := range accounts {
		query += " AND COALESCE((SELECT revision FROM " + s.table + " WHERE store_key=? AND app=?),'')=?"
		args = append(args, s.key, account.key, account.revision)
	}
	if expected == "" {
		query += " ON CONFLICT (store_key,app) DO NOTHING"
	}
	result, err := s.db.ExecContext(ctx, query, args...)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrChanged
	}
	return nil
}
