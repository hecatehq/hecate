package connectedapps

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/secrets"
	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

func testApps(t *testing.T, db storage.SQLClient) *Service {
	t.Helper()
	cipher, err := secrets.NewAESGCMCipher(base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	dir := projectruntime.NewMemoryStore()
	chats := chat.NewMemoryStore()
	for _, id := range []string{"personal", "sam", "alex"} {
		if id != "personal" {
			if _, err := dir.CreateTeammate(t.Context(), projectruntime.Teammate{ID: id, Name: id}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := chats.Create(t.Context(), chat.Session{ID: "chat-" + id, AgentID: chat.DefaultAgentID, WorkspaceMode: chat.WorkspaceModePersistent, Teammate: &chat.TeammateSnapshot{ID: id, Name: id}}); err != nil {
			t.Fatal(err)
		}
	}
	s, err := New(t.Context(), db, "apps", cipher, dir, chats)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func appTask(id string) types.Task {
	return types.Task{ID: "task-" + id, OriginKind: "chat", OriginID: "chat-" + id, PersonalTeammateID: id, ExecutionKind: "agent_loop"}
}

func statusFor(t *testing.T, s *Service, id, app string) Status {
	t.Helper()
	items, err := s.List(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.ID == app {
			return item
		}
	}
	t.Fatalf("unknown app %q", app)
	return Status{}
}

func accountFor(t *testing.T, s *Service, id, app string) Account {
	t.Helper()
	items, err := s.Accounts(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.ID == app {
			return item
		}
	}
	t.Fatalf("unknown app %q", app)
	return Account{}
}

func connect(t *testing.T, s *Service, id, app, token string) {
	t.Helper()
	change := AccountChange{Revision: accountFor(t, s, id, app).Revision, Disconnect: token == ""}
	if token != "" {
		change.Credentials = &SecretInput{AccessToken: token}
	}
	if err := s.UpdateAccount(t.Context(), id, app, change); err != nil {
		t.Fatal(err)
	}
}

func allow(t *testing.T, s *Service, id, app string, change Change) {
	t.Helper()
	change.Revision = statusFor(t, s, id, app).Revision
	if err := s.Update(t.Context(), id, app, change); err != nil {
		t.Fatal(err)
	}
}

func TestConnectedApps_CancelDuringAuthorization(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	client := Client{
		authorize: func(context.Context) error { cancel(); return nil },
		transport: roundTrip(func(*http.Request) (*http.Response, error) {
			t.Fatal("started a cancelled post")
			return nil, nil
		}),
	}
	_, err := client.Execute(ctx, Credentials{AccessToken: "xoxb-fake"}, "slack_post", []byte(postArgs))
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v, want cancellation before dispatch", err)
	}
}

func testAction(name, revision, args string) Action {
	return Action{Name: name, Revision: revision, Arguments: json.RawMessage(args), ModelCurrent: func() bool { return true }}
}

func TestConnectedApps_LostModelBeforeSend(t *testing.T) {
	s := testApps(t, nil)
	ctx := t.Context()
	task := appTask("sam")
	if err := s.UpdateAccount(ctx, "sam", "gmail", AccountChange{
		Credentials: &SecretInput{ClientID: "test-client", ClientSecret: "test-secret", RefreshToken: "test-refresh"},
	}); err != nil {
		t.Fatal(err)
	}
	allow(t, s, "sam", "gmail", Change{Write: true})
	calls := 0
	s.client.transport = roundTrip(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.URL.Host != "oauth2.googleapis.com" || calls != 1 {
			t.Fatal("sent mail after the model connection changed")
		}
		return reply(200, `{"access_token":"minted","token_type":"Bearer"}`), nil
	})
	action := testAction("gmail_send", s.Grants(ctx, task)["gmail_send"], emailArgs)
	action.ModelCurrent = nil
	if _, err := s.Execute(ctx, task, action); !errors.Is(err, ErrChanged) || calls != 0 {
		t.Fatalf("missing model check: calls=%d err=%v", calls, err)
	}
	action.ModelCurrent = func() bool { return calls == 0 }
	if _, err := s.Execute(ctx, task, action); !errors.Is(err, ErrChanged) || calls != 1 {
		t.Fatalf("model changed during token exchange: calls=%d err=%v", calls, err)
	}
}

func TestConnectedApps_RevocationBetweenRequests(t *testing.T) {
	for _, action := range []string{"gmail_send", "gmail_search"} {
		t.Run(action, func(t *testing.T) {
			s := testApps(t, nil)
			ctx := t.Context()
			task := appTask("sam")
			args := searchArgs
			if action == "gmail_send" {
				args = emailArgs
				if err := s.UpdateAccount(ctx, "sam", "gmail", AccountChange{
					Credentials: &SecretInput{ClientID: "test-client", ClientSecret: "test-secret", RefreshToken: "test-refresh"},
				}); err != nil {
					t.Fatal(err)
				}
			} else {
				connect(t, s, "sam", "gmail", "test-token")
			}
			allow(t, s, "sam", "gmail", Change{Read: true, Write: true})
			revision := s.Grants(ctx, task)[action]
			calls := 0
			s.client.transport = roundTrip(func(req *http.Request) (*http.Response, error) {
				calls++
				if calls > 1 {
					t.Fatal("sent a request after access was removed")
				}
				if action == "gmail_send" {
					if req.URL.Host != "oauth2.googleapis.com" {
						t.Fatal("expected a token exchange")
					}
					connect(t, s, "sam", "gmail", "")
					return reply(200, `{"access_token":"minted","token_type":"Bearer"}`), nil
				}
				allow(t, s, "sam", "gmail", Change{})
				return reply(200, `{"messages":[{"id":"abc123"}]}`), nil
			})
			if _, err := s.Execute(ctx, task, testAction(action, revision, args)); !errors.Is(err, ErrChanged) || calls != 1 {
				t.Fatalf("calls=%d err=%v", calls, err)
			}
		})
	}
}

func TestConnectedApps_SlackIdentitiesAndReviewSeparation(t *testing.T) {
	s := testApps(t, nil)
	ctx := t.Context()
	connect(t, s, "me", "slack", "xoxp-fake-private")
	for _, id := range []string{"personal", "sam", "alex"} {
		if st := statusFor(t, s, id, "slack"); st.Configured || st.Read || st.Write || st.ReadAsMe || !st.PersonalConfigured {
			t.Fatal("bot credentials shared or operator permission granted")
		}
		connect(t, s, id, "slack", "xoxb-fake-"+id)
		if len(s.Grants(ctx, appTask(id))) != 0 {
			t.Fatal("saving credentials granted access")
		}
		allow(t, s, id, "slack", Change{Read: true, Write: true, ReadAsMe: id == "sam"})
	}
	for id, token := range map[string]string{"me": "xoxb-fake-wrong", "personal": "xoxp-fake-wrong"} {
		if err := s.UpdateAccount(ctx, id, "slack", AccountChange{Revision: accountFor(t, s, id, "slack").Revision, Credentials: &SecretInput{AccessToken: token}}); !errors.Is(err, ErrInvalid) {
			t.Fatal("accepted wrong identity type")
		}
	}
	var seen []string
	s.client.transport = roundTrip(func(req *http.Request) (*http.Response, error) {
		seen = append(seen, req.Header.Get("Authorization"))
		if req.Method == "POST" {
			return reply(200, `{"ok":true,"channel":"C123456","ts":"1"}`), nil
		}
		return reply(200, `{"ok":true,"messages":[]}`), nil
	})
	for _, id := range []string{"personal", "sam", "alex"} {
		task := appTask(id)
		grants := s.Grants(ctx, task)
		if (grants["slack_user_history"] != "") != (id == "sam") {
			t.Fatalf("personal access for %s", id)
		}
		if _, err := s.Execute(ctx, task, testAction("slack_post", grants["slack_post"], `{"channel":"C123456","text":"hello"}`)); err != nil {
			t.Fatal(err)
		}
		if len(seen) != 1 || seen[0] != "Bearer xoxb-fake-"+id {
			t.Fatal("wrong Slack identity for post")
		}
		seen = nil
	}
	connect(t, s, "sam", "slack", "")
	if !statusFor(t, s, "alex", "slack").Write || !statusFor(t, s, "sam", "slack").ReadAsMe || statusFor(t, s, "sam", "slack").Configured {
		t.Fatal("disconnect affected wrong account")
	}
	rev := s.Grants(ctx, appTask("sam"))["slack_user_history"]
	if _, err := s.Execute(ctx, appTask("sam"), testAction("slack_post", rev, postArgs)); err == nil {
		t.Fatal("personal grant authorized post")
	}
	if _, err := s.Execute(ctx, appTask("sam"), testAction("slack_user_history", rev, `{"channel":"D123456"}`)); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 1 || seen[0] != "Bearer xoxp-fake-private" {
		t.Fatal("wrong identity for personal Slack read")
	}
}

func TestConnectedApps_PersonalReadNeverFallsBack(t *testing.T) {
	for _, tc := range []struct{ app, token, own, personal, args string }{
		{"gmail", "gmail-secret", "gmail_search", "gmail_user_search", searchArgs},
		{"calendar", "calendar-secret", "calendar_list", "calendar_user_list", intervalArgs},
		{"slack", "xoxp-private", "slack_history", "slack_user_history", historyArgs},
	} {
		t.Run(tc.app, func(t *testing.T) {
			ctx := t.Context()
			s := testApps(t, nil)
			task := appTask("sam")
			connect(t, s, "me", tc.app, tc.token)
			allow(t, s, "sam", tc.app, Change{ReadAsMe: true})
			grants := s.Grants(ctx, task)
			if len(grants) != 1 || grants[tc.personal] == "" {
				t.Fatalf("unexpected tools: %v", grants)
			}
			s.client.transport = roundTrip(func(*http.Request) (*http.Response, error) { t.Fatal("unauthorized dispatch"); return nil, nil })
			if _, err := s.Execute(ctx, task, testAction(tc.own, grants[tc.personal], tc.args)); err == nil {
				t.Fatal("implicit fallback")
			}
			connect(t, s, "me", tc.app, tc.token+"-changed")
			if len(s.Grants(ctx, task)) != 0 {
				t.Fatal("user rotation kept access")
			}
			if _, err := s.Execute(ctx, task, testAction(tc.personal, grants[tc.personal], tc.args)); !errors.Is(err, ErrChanged) {
				t.Fatal("old user approval remained valid")
			}
		})
	}
}

func forAppStores(t *testing.T, run func(*testing.T, storage.SQLClient)) {
	t.Helper()
	for _, tier := range []string{"memory", "sqlite", "postgres"} {
		t.Run(tier, func(t *testing.T) {
			ctx := t.Context()
			var db storage.SQLClient
			switch tier {
			case "sqlite":
				client, err := storage.NewSQLiteClient(ctx, storage.SQLiteConfig{Path: filepath.Join(t.TempDir(), "state.db"), TablePrefix: "apps_test"})
				if err != nil {
					t.Fatal(err)
				}
				defer client.Close()
				db = client
			case "postgres":
				url := os.Getenv("HECATE_POSTGRES_TEST_URL")
				if url == "" {
					t.Skip("set HECATE_POSTGRES_TEST_URL for PostgreSQL")
				}
				client, err := storage.NewPostgresClient(ctx, storage.PostgresConfig{DatabaseURL: url, TablePrefix: fmt.Sprintf("apps_%d", time.Now().UnixNano())})
				if err != nil {
					t.Fatal(err)
				}
				defer client.Close()
				defer func() {
					if _, err := client.DB().ExecContext(context.Background(), "DROP TABLE IF EXISTS "+client.QualifiedTable("connected_apps")); err != nil {
						t.Error(err)
					}
				}()
				db = client
			}
			run(t, db)
		})
	}
}

func TestConnectedApps_PersistenceAndRevocation(t *testing.T) {
	forAppStores(t, func(t *testing.T, db storage.SQLClient) {
		ctx := t.Context()
		s := testApps(t, db)
		const secret = "synthetic-sensitive-input"
		connect(t, s, "personal", "gmail", secret)
		allow(t, s, "personal", "gmail", Change{Write: true})
		key := accountKey("personal", "gmail")
		rows, err := s.store.snapshot(ctx, []string{key})
		row := rows[key]
		if err != nil || row.revision == "" || row.ciphertext == "" || strings.Contains(row.ciphertext, secret) {
			t.Fatal("expected encrypted storage")
		}
		if db != nil {
			s, err = New(ctx, db, "apps", s.cipher, s.directory, s.chats)
			if err != nil {
				t.Fatal(err)
			}
		}
		st := statusFor(t, s, "personal", "gmail")
		if !st.Write || st.Read || !st.Configured {
			t.Fatal("grant did not round-trip")
		}
		if statusFor(t, s, "sam", "gmail").Configured {
			t.Fatal("connection leaked")
		}
		if err := s.UpdateAccount(ctx, "personal", "gmail", AccountChange{Revision: "wrong", Disconnect: true}); !errors.Is(err, ErrChanged) {
			t.Fatal("stale account change")
		}
		task := appTask("personal")
		rev := s.Grants(ctx, task)["gmail_send"]
		if rev == "" || s.Grants(ctx, task)["gmail_search"] != "" {
			t.Fatal("wrong grant")
		}
		connect(t, s, "personal", "gmail", "replacement")
		if len(s.Grants(ctx, task)) != 0 {
			t.Fatal("replacement inherited access")
		}
		if err := s.Update(ctx, "personal", "gmail", st.Change); !errors.Is(err, ErrChanged) {
			t.Fatal("stale profile applied to replacement")
		}
		s.client.transport = roundTrip(func(*http.Request) (*http.Response, error) { t.Fatal("revoked action dispatched"); return nil, nil })
		if _, err := s.Execute(ctx, task, testAction("gmail_send", rev, emailArgs)); !errors.Is(err, ErrChanged) {
			t.Fatalf("approval survived rotation: %v", err)
		}
		connect(t, s, "personal", "gmail", "")
		if st := accountFor(t, s, "personal", "gmail"); st.Configured || st.Revision == "" {
			t.Fatal("missing disconnect fence")
		}
		if err := s.UpdateAccount(ctx, "personal", "gmail", AccountChange{Credentials: &SecretInput{AccessToken: secret}}); !errors.Is(err, ErrChanged) {
			t.Fatal("stale initial setup succeeded")
		}
		if err := s.store.replace(ctx, accountKey("personal", "calendar"), "", row); err != nil {
			t.Fatal(err)
		}
		allow(t, s, "personal", "calendar", Change{Read: true})
		if _, err := s.Execute(ctx, task, testAction("calendar_list", s.Grants(ctx, task)["calendar_list"], intervalArgs)); !errors.Is(err, ErrUnavailable) {
			t.Fatal("cross-app ciphertext was accepted")
		}
	})
}

func TestConnectedApps_PersonalChatsOnly(t *testing.T) {
	s := testApps(t, nil)
	ctx := t.Context()
	connect(t, s, "sam", "slack", "xoxb-fake")
	allow(t, s, "sam", "slack", Change{Read: true})
	for _, mutate := range []func(*types.Task){
		func(task *types.Task) { task.OriginID = "chat-alex" },
		func(task *types.Task) { task.OriginID = "missing" },
		func(task *types.Task) { task.ProjectID = "different" },
		func(task *types.Task) { task.OriginKind = "project_work_item" },
		func(task *types.Task) { task.ExecutionKind = "external_agent" },
	} {
		task := appTask("sam")
		mutate(&task)
		if len(s.Grants(ctx, task)) != 0 {
			t.Fatal("unrelated task received app access")
		}
	}
	if err := s.directory.DeleteTeammate(ctx, "sam"); err != nil {
		t.Fatal(err)
	}
	if len(s.Grants(ctx, appTask("sam"))) != 0 {
		t.Fatal("deleted teammate retained grants")
	}
	if _, err := s.directory.CreateTeammate(ctx, projectruntime.Teammate{ID: "sam", Name: "sam"}); err != nil {
		t.Fatal(err)
	}
	if statusFor(t, s, "sam", "slack").Configured {
		t.Fatal("new identity inherited bot")
	}
}

func TestConnectedApps_WorkspaceSharingRevokesBothSides(t *testing.T) {
	s := testApps(t, nil)
	ctx := t.Context()
	source, err := s.chats.Create(ctx, chat.Session{
		ID: "source", TaskID: "task-sam", LatestRunID: "run", Status: "completed", Workspace: t.TempDir(),
		WorkspaceMode: chat.WorkspaceModePersistent, Teammate: &chat.TeammateSnapshot{ID: "sam", Name: "sam"},
	})
	if err != nil {
		t.Fatal(err)
	}
	connect(t, s, "sam", "slack", "xoxb-fake")
	allow(t, s, "sam", "slack", Change{Write: true})
	task := appTask("sam")
	task.OriginID = source.ID
	rev := s.Grants(ctx, task)["slack_post"]
	if rev == "" {
		t.Fatal("missing initial grant")
	}
	next, err := s.chats.CreateWithWorkspace(ctx, chat.Session{
		ID: "linked", Workspace: source.Workspace, WorkspaceMode: chat.WorkspaceModePersistent,
		Teammate: &chat.TeammateSnapshot{ID: "sam", Name: "sam", WorkspaceOriginID: source.ID, WorkspaceSourceRunID: "run"},
	}, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	s.client.transport = roundTrip(func(*http.Request) (*http.Response, error) { t.Fatal("shared workspace used an app"); return nil, nil })
	for _, id := range []string{source.ID, next.ID} {
		task.OriginID = id
		if len(s.Grants(ctx, task)) != 0 {
			t.Fatal("shared workspace retained app grants")
		}
		if _, err := s.Execute(ctx, task, testAction("slack_post", rev, postArgs)); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("shared workspace dispatched a reviewed action: %v", err)
		}
	}
}

type beforeAppInsert struct {
	secrets.Cipher
	run func()
}

func (c beforeAppInsert) Encrypt(value string) (string, error) {
	ct, err := c.Cipher.Encrypt(value)
	c.run()
	return ct, err
}

func TestConnectedApps_DeletionOverlappingInitialSetup(t *testing.T) {
	s := testApps(t, nil)
	ctx := t.Context()
	sam, ok, err := s.directory.GetTeammate(ctx, "sam")
	if err != nil || !ok {
		t.Fatalf("missing teammate: %v", err)
	}
	owner := identityKey(sam.ID, sam.CreatedAt)
	connect(t, s, "me", "slack", "xoxp-fake-private")
	connect(t, s, "sam", "gmail", "fake-mail")
	allow(t, s, "sam", "gmail", Change{Write: true})
	old := s.cipher
	s.cipher = beforeAppInsert{Cipher: old, run: func() {
		s.cipher = old
		if err := s.directory.DeleteTeammate(ctx, "sam"); err != nil {
			t.Fatal(err)
		}
		cancelled, cancel := context.WithCancel(ctx)
		cancel()
		if err := s.Forget(cancelled, sam); err != nil {
			t.Fatal(err)
		}
		sam.CreatedAt = sam.CreatedAt.Add(time.Second)
		if _, err := s.directory.CreateTeammate(ctx, sam); err != nil {
			t.Fatal(err)
		}
		connect(t, s, "sam", "slack", "xoxb-new-bot")
	}}
	err = s.UpdateAccount(ctx, "sam", "slack", AccountChange{Credentials: &SecretInput{AccessToken: "xoxb-old-bot"}})
	if !errors.Is(err, ErrMissing) {
		t.Fatalf("stale setup result: %v", err)
	}
	for _, key := range []string{accountKey(owner, "gmail"), accessKey(owner, "gmail"), accountKey(owner, "slack")} {
		if _, ok := s.store.records[key]; ok {
			t.Fatal("old credentials or grant survived deletion")
		}
	}
	if st := statusFor(t, s, "sam", "slack"); !st.Configured || !st.PersonalConfigured || st.ReadAsMe || st.Write || st.Read {
		t.Fatal("deleted the new identity's account or changed operator access")
	}
}

func TestConnectedApps_GrantChangeRejectsConcurrentRotation(t *testing.T) {
	forAppStores(t, func(t *testing.T, db storage.SQLClient) {
		s := testApps(t, db)
		ctx := t.Context()
		connect(t, s, "personal", "gmail", "fake-one")
		connect(t, s, "me", "gmail", "fake-private")
		for _, owner := range []string{"personal", "me"} {
			if owner == "me" {
				allow(t, s, "personal", "gmail", Change{Write: true})
			}
			prev := statusFor(t, s, "personal", "gmail")
			old := s.cipher
			s.cipher = beforeAppInsert{Cipher: old, run: func() {
				s.cipher = old
				connect(t, s, owner, "gmail", "rotated")
			}}
			err := s.Update(ctx, "personal", "gmail", Change{Revision: prev.Revision, Read: true, ReadAsMe: true})
			if !errors.Is(err, ErrChanged) {
				t.Fatalf("concurrent rotation for %s: %v", owner, err)
			}
			got := statusFor(t, s, "personal", "gmail")
			if got.Read || got.ReadAsMe || got.Write != prev.Write {
				t.Fatal("applied part of a stale access change")
			}
		}
	})
}

func TestConnectedApps_GrantResetAfterKeyLoss(t *testing.T) {
	forAppStores(t, func(t *testing.T, db storage.SQLClient) {
		ctx := t.Context()
		s := testApps(t, db)
		connect(t, s, "personal", "gmail", "fake-one")
		allow(t, s, "personal", "gmail", Change{Write: true})
		old := statusFor(t, s, "personal", "gmail")
		otherKey := make([]byte, 32)
		otherKey[0] = 1
		cipher, err := secrets.NewAESGCMCipher(base64.StdEncoding.EncodeToString(otherKey))
		if err != nil {
			t.Fatal(err)
		}
		if db != nil {
			s, err = New(ctx, db, "apps", cipher, s.directory, s.chats)
			if err != nil {
				t.Fatal(err)
			}
		} else {
			s.cipher = cipher
		}
		connect(t, s, "personal", "gmail", "replacement")
		connect(t, s, "personal", "slack", "xoxb-fake")
		allow(t, s, "personal", "slack", Change{Read: true})
		status := statusFor(t, s, "personal", "gmail")
		if !status.ResetRequired || status.Write || status.Read || status.ReadAsMe {
			t.Fatal("unreadable grant remained active")
		}
		if grants := s.Grants(ctx, appTask("personal")); len(grants) != 1 || grants["slack_history"] == "" {
			t.Fatal("unrelated grant affected")
		}
		if err := s.Update(ctx, "personal", "gmail", Change{Revision: old.Revision}); !errors.Is(err, ErrChanged) {
			t.Fatal("stale clear accepted")
		}
		if err := s.Update(ctx, "personal", "gmail", Change{Revision: status.Revision, Write: true}); !errors.Is(err, ErrInvalid) {
			t.Fatal("enabled unreadable grant")
		}
		if err := s.Update(ctx, "personal", "gmail", Change{Revision: status.Revision}); err != nil {
			t.Fatal(err)
		}
		if statusFor(t, s, "personal", "gmail").ResetRequired {
			t.Fatal("grant still unavailable")
		}
		allow(t, s, "personal", "gmail", Change{Read: true})
		if grants := s.Grants(ctx, appTask("personal")); len(grants) != 2 || grants["gmail_search"] == "" {
			t.Fatal("could not restore access")
		}
	})
}

func TestConnectedApps_NamespaceMatchesControlPlane(t *testing.T) {
	forAppStores(t, func(t *testing.T, db storage.SQLClient) {
		ctx := t.Context()
		s := testApps(t, db)
		open := func(key string) *Service {
			t.Helper()
			other, err := New(ctx, db, key, s.cipher, s.directory, s.chats)
			if err != nil {
				t.Fatal(err)
			}
			return other
		}
		if open("   ").store.key != "control-plane" || open("  apps \t").store.key != s.store.key {
			t.Fatal("wrong control-plane key")
		}
		if db == nil {
			return
		}
		for _, test := range []struct{ configured, reopened string }{{"apps", "  apps \t"}, {"  ", "control-plane"}} {
			one, two := open(test.configured), open(test.reopened)
			connect(t, one, "personal", "gmail", "fake-mail")
			allow(t, one, "personal", "gmail", Change{Read: true})
			if !statusFor(t, two, "personal", "gmail").Read {
				t.Fatal("equivalent key lost grant")
			}
			if statusFor(t, open("different"), "personal", "gmail").Configured {
				t.Fatal("unrelated namespace saw account")
			}
			connect(t, two, "personal", "gmail", "")
			if statusFor(t, one, "personal", "gmail").Read {
				t.Fatal("equivalent key bypassed revocation")
			}
		}
	})
}
