package api

import (
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/connectedapps"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/internal/secrets"
	"github.com/hecatehq/hecate/internal/storage"
)

const userAccountsPath = "/hecate/v1/settings/app-accounts/me"
const personalAppsPath = "/hecate/v1/teammates/personal/apps"

func appTestClient(t *testing.T, provider *fakeProvider, db storage.SQLClient) (apiTestClient, *Handler) {
	t.Helper()
	t.Setenv("TMPDIR", t.TempDir())
	h := newTestAPIHandlerWithSettings(quietLogger(), []providers.Provider{provider}, config.Config{}, nil)
	cipher, err := secrets.NewAESGCMCipher(base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	apps, err := connectedapps.New(t.Context(), db, "apps", cipher, h.projectRuntime, h.agentChat)
	if err != nil {
		t.Fatal(err)
	}
	h.SetConnectedApps(apps)
	server := NewServer(quietLogger(), h)
	return newAPITestClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.RemoteAddr = "127.0.0.1:23459"
		server.ServeHTTP(w, r)
	})), h
}

func TestTeammateApps_LocalOnly(t *testing.T) {
	for _, boundary := range []string{"remote", "forwarded", "standard", "appended", "host", "real-ip", "proto", "non-loopback"} {
		for _, method := range []string{"GET", "PUT"} {
			h := &Handler{config: config.Config{Server: config.ServerConfig{RemoteRuntimeMode: boundary == "remote"}}}
			req := httptest.NewRequest(method, personalAppsPath, nil)
			if boundary != "non-loopback" {
				req.RemoteAddr = "127.0.0.1:5555"
			}
			switch boundary {
			case "forwarded":
				req.Header.Set("X-Forwarded-For", "127.0.0.1")
			case "standard":
				req.Header.Set("Forwarded", "for=192.0.2.1")
			case "appended":
				req.Header.Add("X-Forwarded-For", "")
				req.Header.Add("X-Forwarded-For", "192.0.2.1")
			case "host":
				req.Header.Set("X-Forwarded-Host", "proxy.example")
			case "proto":
				req.Header.Set("X-Forwarded-Proto", "https")
			case "real-ip":
				req.Header.Set("X-Real-IP", "")
			}
			for _, handle := range []http.HandlerFunc{h.HandleTeammateApps, h.HandleAppAccounts} {
				out := httptest.NewRecorder()
				handle(out, req)
				if out.Code != 403 || !strings.Contains(out.Header().Get("Cache-Control"), "no-store") {
					t.Fatalf("%s %s: %d", boundary, method, out.Code)
				}
			}
		}
	}
}

func TestTeammateApps_DeleteRemovesOnlySelectedIdentity(t *testing.T) {
	db, err := storage.NewSQLiteClient(t.Context(), storage.SQLiteConfig{Path: filepath.Join(t.TempDir(), "state.db"), TablePrefix: "app_api"})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	c, h := appTestClient(t, &fakeProvider{}, db)
	id := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath, `{"name":"Dana"}`).Data.ID
	c.mustRequest("PUT", userAccountsPath+"/slack", `{"revision":"","credentials":{"access_token":"xoxp-fake"}}`)
	c.mustRequest("PUT", "/hecate/v1/settings/app-accounts/"+id+"/slack", `{"revision":"","credentials":{"access_token":"xoxb-fake"}}`)
	path := teammatePath + "/" + id + "/apps"
	apps := mustRequestJSON[teammateEnvelope[teammateAppsData]](c, "GET", path, "").Data.Apps
	for _, app := range apps {
		if app.ID == "slack" {
			c.mustRequest("PUT", path+"/slack", projectJourneyJSON(t, connectedapps.Change{Revision: app.Revision, Read: true, ReadAsMe: true}))
		}
	}
	count := func(want int) {
		t.Helper()
		var got int
		if err := db.DB().QueryRowContext(t.Context(), "SELECT COUNT(*) FROM "+db.QualifiedTable("connected_apps")).Scan(&got); err != nil || got != want {
			t.Fatalf("app rows = %d, want %d, err=%v", got, want, err)
		}
	}
	count(3)
	c.mustRequest("DELETE", teammatePath+"/%20"+id+"%20", "")
	count(1)
	// The same stores may later be opened for remote use. The cleanup
	// callback must survive while settings and dispatch remain unavailable.
	second := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath, `{"name":"Sam"}`).Data.ID
	c.mustRequest("PUT", "/hecate/v1/settings/app-accounts/"+second+"/slack", `{"revision":"","credentials":{"access_token":"xoxb-fake-2"}}`)
	count(2)
	local := h.connectedApps
	h.config.Server.RemoteRuntimeMode = true
	h.connectedApps = &appRuntime{}
	h.SetConnectedApps(local.Service)
	if h.connectedApps.Service != nil {
		t.Fatal("remote mode enabled app operations")
	}
	req := httptest.NewRequest("DELETE", teammatePath+"/"+second, nil)
	req.SetPathValue("teammate_id", second)
	out := httptest.NewRecorder()
	h.HandleDeleteTeammate(out, req)
	if out.Code != 200 {
		t.Fatalf("delete in remote mode: %d", out.Code)
	}
	count(1)
	h.config.Server.RemoteRuntimeMode = false
	h.connectedApps = local
	for _, item := range mustRequestJSON[teammateEnvelope[appAccountsData]](c, "GET", userAccountsPath, "").Data.Apps {
		if item.ID == "slack" && item.Configured {
			return
		}
	}
	t.Fatal("operator account removed")
}

func TestTeammateApps_SettingsNeverEchoSecrets(t *testing.T) {
	c, _ := appTestClient(t, &fakeProvider{}, nil)
	items := mustRequestJSON[teammateEnvelope[teammateAppsData]](c, "GET", personalAppsPath, "")
	if items.Object != "teammate_apps" || items.Data.TeammateID != "personal" || len(items.Data.Apps) != 3 {
		t.Fatalf("unexpected status: %+v", items)
	}
	for _, item := range items.Data.Apps {
		if item.Configured || item.Read || item.Write || item.ReadAsMe || item.PersonalConfigured || item.Revision == "" {
			t.Fatal("granted by default")
		}
	}
	c.mustRequestStatus(404, "GET", "/hecate/v1/teammates/unknown/apps", "")
	c.mustRequestStatus(400, "PUT", personalAppsPath+"/unknown", `{}`)
	const body = `{"revision":"","credentials":{"access_token":"xoxp-synthetic-secret"}}`
	for _, bad := range []string{
		"null", `{"synthetic-secret":true}`, body + body,
		strings.Replace(body, `"credentials":`, `"credentials":null,"credentials":`, 1),
		strings.Replace(body, `"access_token":`, `"access_token":"xoxp-another","access_token":`, 1),
		strings.Replace(body, `"credentials":`, `"write":true,"credentials":`, 1),
		strings.Replace(body, "xoxp-", "xoxb-", 1),
		strings.Replace(body, "synthetic-secret", strings.Repeat("X", 33000), 1),
	} {
		rec := c.mustRequestStatus(400, "PUT", userAccountsPath+"/slack", bad)
		if strings.Contains(rec.Body.String(), "synthetic-secret") {
			t.Fatal("decoder leaked sensitive data")
		}
	}
	for _, rec := range []*httptest.ResponseRecorder{
		c.mustRequest("PUT", userAccountsPath+"/slack", body),
		c.mustRequest("GET", userAccountsPath, ""),
		c.mustRequest("GET", personalAppsPath, ""),
		c.mustRequestStatus(400, "PUT", personalAppsPath+"/slack", body),
		c.mustRequestStatus(400, "PUT", "/hecate/v1/settings/app-accounts/personal/slack", body),
		c.mustRequestStatus(409, "PUT", userAccountsPath+"/slack", body),
	} {
		if strings.Contains(rec.Body.String(), "synthetic-secret") || strings.Contains(rec.Body.String(), "access_token") || !strings.Contains(rec.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("sensitive settings response")
		}
	}
}
