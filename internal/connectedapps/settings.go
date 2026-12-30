package connectedapps

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/secrets"
	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

var (
	ErrChanged     = errors.New("app settings changed, refresh and try again")
	ErrInvalid     = errors.New("check the app, credentials and access selection")
	ErrUnavailable = errors.New("app access is unavailable")
	ErrMissing     = errors.New("teammate not found")
)

const operator = "me"

var appIDs = []string{"gmail", "calendar", "slack"}

// SecretInput is write-only at the HTTP boundary.
type SecretInput struct {
	AccessToken  string `json:"access_token,omitempty"`
	ClientID     string `json:"client_id,omitempty"`
	ClientSecret string `json:"client_secret,omitempty"`
	RefreshToken string `json:"refresh_token,omitempty"`
}

type AccountChange struct {
	Revision    string       `json:"revision"`
	Credentials *SecretInput `json:"credentials,omitempty"`
	Disconnect  bool         `json:"disconnect,omitempty"`
}

type Account struct {
	ID         string `json:"id"`
	Revision   string `json:"revision"`
	Configured bool   `json:"configured"`
}

type Change struct {
	Revision string `json:"revision"`
	Read     bool   `json:"read"`
	Write    bool   `json:"write"`
	ReadAsMe bool   `json:"read_as_me"`
}

type Status struct {
	ID                 string `json:"id"`
	Configured         bool   `json:"configured"`
	PersonalConfigured bool   `json:"personal_configured"`
	ResetRequired      bool   `json:"reset_required,omitempty"`
	Change
}

// A grant references credential versions. Rotating either account invalidates
// only its permissions, including requests already waiting for review.
type permissions struct {
	Own, Personal string
	Read, Write   bool
}

type Service struct {
	store     *store
	cipher    secrets.Cipher
	directory projectruntime.TeammateStore
	chats     chat.Store
	client    Client
}

func New(ctx context.Context, client storage.SQLClient, key string, cipher secrets.Cipher, directory projectruntime.TeammateStore, chats chat.Store) (*Service, error) {
	if cipher == nil || directory == nil || chats == nil {
		return nil, ErrUnavailable
	}
	s, err := openStore(ctx, client, key)
	if err != nil {
		return nil, err
	}
	return &Service{store: s, cipher: cipher, directory: directory, chats: chats}, nil
}

func identityKey(id string, created time.Time) string {
	return id + ":" + created.UTC().Format(time.RFC3339Nano)
}

func (s *Service) identity(ctx context.Context, id string) (string, error) {
	if id == types.PersonalTeammateID {
		return id, nil
	}
	if id == operator || id == "" {
		return "", ErrMissing
	}
	t, ok, err := s.directory.GetTeammate(ctx, id)
	if err != nil {
		return "", ErrUnavailable
	}
	if !ok || t.ID != id || t.CreatedAt.IsZero() {
		return "", ErrMissing
	}
	return identityKey(id, t.CreatedAt), nil
}

func (s *Service) owner(ctx context.Context, id string) (string, error) {
	if id == operator {
		return operator, nil
	}
	return s.identity(ctx, id)
}

func accountKey(owner, app string) string { return "account:" + app + ":" + owner }
func accessKey(owner, app string) string  { return "grant:" + app + ":" + owner }

func (s *Service) Accounts(ctx context.Context, id string) ([]Account, error) {
	owner, err := s.owner(ctx, id)
	if err != nil {
		return nil, err
	}
	var keys []string
	for _, app := range appIDs {
		keys = append(keys, accountKey(owner, app))
	}
	entries, err := s.store.snapshot(ctx, keys)
	if err != nil {
		return nil, ErrUnavailable
	}
	var out []Account
	for _, app := range appIDs {
		row := entries[accountKey(owner, app)]
		out = append(out, Account{ID: app, Revision: row.revision, Configured: row.ciphertext != ""})
	}
	return out, nil
}

func (s *Service) UpdateAccount(ctx context.Context, id, app string, change AccountChange) error {
	if !slices.Contains(appIDs, app) || change.Disconnect != (change.Credentials == nil) {
		return ErrInvalid
	}
	owner, err := s.owner(ctx, id)
	if err != nil {
		return err
	}
	credentialType := app
	if owner == operator {
		credentialType += "_user"
	}
	if change.Credentials != nil && !Credentials(*change.Credentials).ValidFor(credentialType) {
		return ErrInvalid
	}
	key := accountKey(owner, app)
	next := record{revision: rand.Text()}
	if change.Credentials != nil {
		next.ciphertext, err = s.seal(key, next.revision, change.Credentials)
		if err != nil {
			return err
		}
	}
	return s.replace(ctx, id, owner, key, change.Revision, next)
}

func (s *Service) List(ctx context.Context, id string) ([]Status, error) {
	owner, err := s.identity(ctx, id)
	if err != nil {
		return nil, err
	}
	var keys []string
	for _, app := range appIDs {
		keys = append(keys, accountKey(owner, app), accountKey(operator, app), accessKey(owner, app))
	}
	entries, err := s.store.snapshot(ctx, keys)
	if err != nil {
		return nil, ErrUnavailable
	}
	var out []Status
	for _, app := range appIDs {
		out = append(out, s.status(owner, app, entries))
	}
	return out, nil
}

func (s *Service) status(owner, app string, rows map[string]record) Status {
	own, personal := rows[accountKey(owner, app)], rows[accountKey(operator, app)]
	key := accessKey(owner, app)
	grant := rows[key]
	// Any of the three versions can invalidate a pending form or approval.
	st := Status{ID: app, Configured: own.ciphertext != "", PersonalConfigured: personal.ciphertext != ""}
	st.Revision = grant.revision + "." + own.revision + "." + personal.revision
	// A lost key or damaged grant denies this app only. A revision-checked
	// clear can replace an unreadable grant without decrypting credentials.
	var p permissions
	if grant.revision != "" && s.open(key, grant, &p) != nil {
		st.ResetRequired = true
		return st
	}
	st.Read = st.Configured && p.Own == own.revision && p.Read
	st.Write = st.Configured && p.Own == own.revision && p.Write
	st.ReadAsMe = st.PersonalConfigured && p.Personal == personal.revision
	return st
}

func (s *Service) Update(ctx context.Context, id, app string, change Change) error {
	if !slices.Contains(appIDs, app) {
		return ErrInvalid
	}
	owner, err := s.identity(ctx, id)
	if err != nil {
		return err
	}
	key := accessKey(owner, app)
	own, personal := accountKey(owner, app), accountKey(operator, app)
	rows, err := s.store.snapshot(ctx, []string{key, own, personal})
	if err != nil {
		return ErrUnavailable
	}
	st := s.status(owner, app, rows)
	if change.Revision != st.Revision {
		return ErrChanged
	}
	if st.ResetRequired && (change.Read || change.Write || change.ReadAsMe) {
		return ErrInvalid
	}
	if ((change.Read || change.Write) && !st.Configured) || (change.ReadAsMe && !st.PersonalConfigured) {
		return ErrInvalid
	}
	p := permissions{Read: change.Read, Write: change.Write, Own: rows[own].revision}
	if change.ReadAsMe {
		p.Personal = rows[personal].revision
	}
	next := record{revision: rand.Text()}
	next.ciphertext, err = s.seal(key, next.revision, p)
	if err != nil {
		return err
	}
	return s.replace(ctx, id, owner, key, rows[key].revision, next,
		accountVersion{own, rows[own].revision}, accountVersion{personal, rows[personal].revision})
}

// A teammate can be deleted concurrently, even by another runtime sharing
// this store. If an initial insert landed after the deletion cleanup, remove
// the obsolete row. A new teammate with the same ID has a different key.
func (s *Service) replace(ctx context.Context, id, owner, key, expected string, next record, accounts ...accountVersion) error {
	if err := s.store.replace(ctx, key, expected, next, accounts...); err != nil {
		if errors.Is(err, ErrChanged) {
			return ErrChanged
		}
		return ErrUnavailable
	}
	if id == operator || id == types.PersonalTeammateID {
		return nil
	}
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	current, err := s.identity(cleanup, id)
	if err != nil && !errors.Is(err, ErrMissing) {
		return err
	}
	if current != owner {
		if err := s.store.remove(cleanup, key); err != nil {
			return ErrUnavailable
		}
		return ErrMissing
	}
	return nil
}

// Remove only this incarnation's grants and credentials. Finish the cleanup
// if the client disconnected after the directory deletion committed.
func (s *Service) Forget(ctx context.Context, t projectruntime.Teammate) error {
	owner := identityKey(t.ID, t.CreatedAt)
	var keys []string
	for _, app := range appIDs {
		keys = append(keys, accountKey(owner, app), accessKey(owner, app))
	}
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	return s.store.remove(cleanup, keys...)
}
