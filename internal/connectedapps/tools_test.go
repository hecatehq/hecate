package connectedapps

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

const (
	emailArgs    = `{"to":"dev+test@example.com","subject":"Résumé","body":"Hi\nBcc: review@example.com\nÜber = OK"}`
	postArgs     = `{"channel":"C123456","text":"Hi <@U0123> & <!channel>"}`
	createArgs   = `{"summary":"Review","start":"2026-03-16T13:00:00+02:00","end":"2026-03-16T12:00:00Z"}`
	intervalArgs = `{"start":"2026-03-16T13:00:00+02:00","end":"2026-03-16T12:00:00Z"}`
	historyArgs  = `{"channel":"C123456"}`
	searchArgs   = `{"query":"is:unread &from:hello+test@example.com"}`
)

func TestTools_AdmissionMatchesCatalog(t *testing.T) {
	expected := map[string]struct {
		app   string
		write bool
		args  string
	}{
		"gmail_search":       {"gmail", false, searchArgs},
		"gmail_user_search":  {"gmail_user", false, searchArgs},
		"gmail_send":         {"gmail", true, emailArgs},
		"calendar_list":      {"calendar", false, intervalArgs},
		"calendar_user_list": {"calendar_user", false, intervalArgs},
		"calendar_create":    {"calendar", true, createArgs},
		"slack_history":      {"slack", false, historyArgs},
		"slack_user_history": {"slack_user", false, historyArgs},
		"slack_post":         {"slack", true, postArgs},
	}
	for _, tool := range Tools() {
		name := tool.Function.Name
		app, write := AppForTool(name)
		want, ok := expected[name]
		if !ok || app != want.app || write != want.write || tool.Type != "function" || Validate(name, []byte(want.args)) != nil {
			t.Fatalf("unexpected tool %q", name)
		}
		review := write || app == "slack_user" || app == "gmail_user" || app == "calendar_user"
		if RequiresReview(name) != review || review && !strings.Contains(tool.Function.Description, "approval") {
			t.Fatalf("missing approval for %q", name)
		}
		var schema struct {
			Required   []string       `json:"required"`
			Properties map[string]any `json:"properties"`
			Additional *bool          `json:"additionalProperties"`
		}
		var fields map[string]string
		if json.Unmarshal(tool.Function.Parameters, &schema) != nil || schema.Additional == nil || *schema.Additional || json.Unmarshal([]byte(want.args), &fields) != nil ||
			len(schema.Required) != len(fields) || len(schema.Properties) != len(fields) {
			t.Fatalf("invalid schema for %s", name)
		}
		for _, k := range schema.Required {
			if _, ok := schema.Properties[k]; !ok || fields[k] == "" {
				t.Fatalf("unexpected required key %s", k)
			}
		}
		delete(expected, name)
	}
	if app, write := AppForTool("unknown"); app != "" || write || len(expected) != 0 {
		t.Fatal("unrecognized or missing tool")
	}
}

func TestTools_RefuseAmbiguousActionsBeforeTransport(t *testing.T) {
	c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
		t.Fatal("sent invalid request")
		return nil, nil
	})}
	for _, tc := range []struct{ name, args string }{
		{"slack_user_post", postArgs},
		{"gmail_user_send", emailArgs},
		{"calendar_user_create", createArgs},
		{"gmail_user_search", strings.Replace(searchArgs, "is:unread", strings.Repeat("x", 513), 1)},
		{"calendar_user_list", strings.Replace(intervalArgs, "+02:00", "", 1)},
		{"gmail_search", `{}`},
		{"gmail_search", `{"query":null}`},
		{"gmail_search", `{"query":1}`},
		{"gmail_send", `{"to":"first@example.com","t\u006f":"second@example.com","subject":"sub","body":"test"}`},
		{"gmail_send", strings.Replace(emailArgs, "dev+test@example.com", "dev@example.com,other@example.com", 1)},
		{"gmail_send", strings.Replace(emailArgs, "dev+test@example.com", "dev@example.com (Someone)", 1)},
		{"gmail_send", strings.Replace(emailArgs, "dev+test@example.com", " dev@example.com", 1)},
		{"gmail_send", strings.Replace(emailArgs, "Résumé", `sub\r\nCc: other@example.com`, 1)},
		{"gmail_send", strings.Replace(emailArgs, "Résumé", `=?UTF-8?B?eQ==?=`, 1)},
		{"gmail_send", strings.Replace(emailArgs, "Résumé", `sub\u2028To: other@example.com`, 1)},
		{"gmail_send", strings.Replace(emailArgs, "Hi", `\udfff`, 1)},
		{"gmail_send", strings.Replace(emailArgs, "Hi", "\xff", 1)},
		{"gmail_send", strings.Replace(emailArgs, "Hi", strings.Repeat("x", 4096), 1)},
		{"slack_history", `{"channel":"C123456&limit=2"}`},
		{"slack_post", `{"channel":"C123456","text":"\t\n"}`},
		{"slack_post", `{"channel":"C123456","Text":"ok"}`},
		{"slack_post", `{"channel":"C123456","text":"\u202eabc"}`},
		{"slack_post", `{"channel":"C123456","text":"hi","as_user":true}`},
		{"slack_post", strings.Replace(postArgs, "C123456", "G123456", 1)},
		{"slack_history", `{"channel":"D123456"}`},
		{"slack_user_history", `{"channel":"U123456"}`},
		{"calendar_list", intervalArgs + "{}"},
		{"calendar_list", strings.Replace(intervalArgs, "02:00", "25:00", 1)},
		{"calendar_create", strings.Replace(createArgs, "+02:00", "", 1)},
		{"calendar_create", strings.Replace(createArgs, "12:00:00Z", "11:00:00Z", 1)},
		{"calendar_create", strings.Replace(createArgs, "}", `,"attendees":["someone"]}`, 1)},
	} {
		if Validate(tc.name, []byte(tc.args)) == nil {
			t.Errorf("accepted %s %.100s", tc.name, tc.args)
		}
		if _, err := c.Execute(t.Context(), Credentials{AccessToken: "example"}, tc.name, []byte(tc.args)); err == nil {
			t.Errorf("executed %s", tc.name)
		}
	}
}

func TestCredentials_KeepAccountsSeparate(t *testing.T) {
	google := Credentials{ClientID: "example", ClientSecret: "private", RefreshToken: "refresh"}
	bot := Credentials{AccessToken: "xoxb-fake"}
	user := Credentials{AccessToken: "xoxp-fake"}
	if !google.ValidFor("gmail") || !google.ValidFor("calendar") || !google.ValidFor("gmail_user") || !google.ValidFor("calendar_user") || google.ValidFor("slack") ||
		bot.ValidFor("calendar") || bot.ValidFor("slack_user") || user.ValidFor("slack") || user.ValidFor("gmail") ||
		!bot.ValidFor("slack") || !user.ValidFor("slack_user") || user.ValidFor("unknown") {
		t.Fatal("credentials crossed apps")
	}
	for _, bad := range []Credentials{{}, {AccessToken: "bad\ntoken"}, {ClientID: "id", RefreshToken: "token"}, {AccessToken: "access", RefreshToken: "token"}, {AccessToken: strings.Repeat("x", 8193)}} {
		if bad.ValidFor("gmail") {
			t.Fatal("accepted invalid Google credentials")
		}
	}
	if data, err := json.Marshal(google); err != nil || string(data) != "{}" {
		t.Fatal("credentials serialized")
	}
	c := Client{transport: roundTrip(func(*http.Request) (*http.Response, error) {
		t.Fatal("called Slack with the wrong credential")
		return nil, nil
	})}
	for _, pair := range []struct {
		creds      Credentials
		name, args string
	}{
		{user, "slack_post", postArgs}, {user, "slack_history", historyArgs}, {bot, "slack_user_history", historyArgs}, {google, "slack_post", postArgs},
	} {
		if _, err := c.Execute(t.Context(), pair.creds, pair.name, []byte(pair.args)); err != errCredentials {
			t.Fatalf("unexpected credential error %v", err)
		}
	}
}
