package connectedapps

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/quotedprintable"
	"net/http"
	"net/mail"
	"reflect"
	"strings"
	"testing"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func reply(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}
}

func TestClient_SafeErrorDropsDetails(t *testing.T) {
	for _, err := range []error{ErrOutcomeUnknown, errCredentials, errResponse, errUnavailable, errRateLimit, errSlackAccess} {
		if got := SafeError(fmt.Errorf("private provider response: %w", err)); got != err.Error() {
			t.Fatalf("unexpected guidance %q", got)
		}
	}
	if strings.Contains(SafeError(errors.New("secret")), "secret") || !strings.Contains(SafeError(ErrOutcomeUnknown), "Do not retry") {
		t.Fatal("missing or unsafe recovery guidance")
	}
}

func TestClient_FailClosedWithoutRetryOrDisclosure(t *testing.T) {
	for _, tc := range []struct {
		name, args, token string
		status            int
		body              string
		want              error
	}{
		{"slack_post", postArgs, "xoxb-fake", 0, "", ErrOutcomeUnknown},
		{"slack_post", postArgs, "xoxb-fake", 307, "secret", ErrOutcomeUnknown},
		{"slack_post", postArgs, "xoxb-fake", 200, `{"ok":false,"error":"provider secret"}`, ErrOutcomeUnknown},
		{"slack_post", postArgs, "xoxb-fake", 200, `{"ok":true,"channel":"D123456","ts":"1"}`, ErrOutcomeUnknown},
		{"slack_history", historyArgs, "xoxb-fake", 200, `{"ok":false,"error":"missing_scope","needed":"secret"}`, errCredentials},
		{"slack_history", historyArgs, "xoxb-fake", 200, `{"ok":true,"messages":[{"text":"xoxb-fake"}]}`, errResponse},
		{"gmail_search", searchArgs, "sample-token", 302, "secret", errResponse},
		{"gmail_search", searchArgs, "sample-token", 200, `{"messages":[{"id":"../../bad?secret"}]}`, errResponse},
		{"gmail_search", searchArgs, "sample-token", 200, `{"messages":[]}` + strings.Repeat(" ", maxResponse), errResponse},
		{"gmail_search", searchArgs, "sample-token", 0, "", errUnavailable},
		{"gmail_send", emailArgs, "sample-token", 503, "secret", ErrOutcomeUnknown},
		{"gmail_send", emailArgs, "sample-token", 200, `{}`, ErrOutcomeUnknown},
		{"calendar_list", intervalArgs, "sample-token", 200, "null", errResponse},
		{"calendar_create", createArgs, "sample-token", 200, `{"id":"one","id":"two"}`, ErrOutcomeUnknown},
		{"calendar_create", createArgs, "sample-token", 401, "secret", errCredentials},
		{"calendar_create", createArgs, "sample-token", 429, "secret", errRateLimit},
		{"calendar_create", createArgs, "sample-token", 403, `{"error":{"errors":[{"reason":"rateLimitExceeded"}],"message":"secret"}}`, errRateLimit},
		{"gmail_search", searchArgs, "sample-token", 403, `{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}`, errRateLimit},
		{"gmail_send", emailArgs, "sample-token", 403, `{"error":{"message":"userRateLimitExceeded"}}`, errCredentials},
		{"gmail_send", emailArgs, "sample-token", 403, strings.Repeat("x", 8193), errCredentials},
	} {
		calls := 0
		c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
			calls++
			if tc.status == 0 {
				return nil, errors.New("secret transport failure")
			}
			res := reply(tc.status, tc.body)
			res.Header.Set("Location", "https://unrelated.example/secret")
			return res, nil
		})}
		got, err := c.Execute(t.Context(), Credentials{AccessToken: tc.token}, tc.name, []byte(tc.args))
		if got != nil || err != tc.want || calls != 1 {
			t.Fatalf("%s returned %s %v after %d calls", tc.name, got, err, calls)
		}
	}
}

func TestClient_CancellationDuringRefreshStopsWrite(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	calls := 0
	c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
		calls++
		checkRequest(t, req, "POST", "https://oauth2.googleapis.com/token", "")
		cancel()
		return reply(200, `{"token_type":"Bearer","access_token":"sample-token"}`), nil
	})}
	creds := Credentials{ClientID: "example", ClientSecret: "private+", RefreshToken: "refresh&"}
	got, err := c.Execute(ctx, creds, "gmail_send", []byte(emailArgs))
	if err != context.Canceled || got != nil || calls != 1 {
		t.Fatalf("got %s %v, %d calls", got, err, calls)
	}
}

func TestClient_ReadBoundedUnicode(t *testing.T) {
	message := `{"text":"` + strings.Repeat("a", 1023) + "語" + `"}`
	c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
		return reply(200, `{"ok":true,"messages":[`+strings.Repeat(message+",", 10)+message+`]}`), nil
	})}
	got, err := c.Execute(t.Context(), Credentials{AccessToken: "xoxb-fake"}, "slack_history", []byte(historyArgs))
	if err != nil || !json.Valid(got) || bytes.Count(got, []byte("…")) != 10 || !bytes.Contains(got, []byte(`"more":true`)) {
		t.Fatalf("unexpected clipping error %v", err)
	}
}

func checkRequest(t *testing.T, req *http.Request, method, endpoint, token string) {
	t.Helper()
	auth := ""
	if token != "" {
		auth = "Bearer " + token
	}
	if req.Method != method || req.URL.Scheme+"://"+req.URL.Host+req.URL.Path != endpoint ||
		req.Header.Get("Authorization") != auth || req.GetBody != nil || token != "" && strings.Contains(req.URL.String(), token) {
		t.Fatalf("unexpected %s request to %s", req.Method, req.URL.Path)
	}
	if _, ok := req.Context().Deadline(); !ok {
		t.Fatal("missing deadline")
	}
}

func TestClient_GoogleReadsUseOnlySelectedAccount(t *testing.T) {
	for _, tc := range []struct{ name, args, endpoint, token string }{
		{"gmail_search", searchArgs, gmailURL, "teammate-token"},
		{"gmail_user_search", searchArgs, gmailURL, "operator-token"},
		{"calendar_list", intervalArgs, calendarURL, "teammate-token"},
		{"calendar_user_list", intervalArgs, calendarURL, "operator-token"},
	} {
		calls := 0
		c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
			calls++
			checkRequest(t, req, "GET", tc.endpoint, tc.token)
			if calls == 1 {
				return reply(200, `{"messages":[],"items":[]}`), nil
			}
			return reply(401, ""), nil
		})}
		creds := Credentials{AccessToken: tc.token}
		got, err := c.Execute(t.Context(), creds, tc.name, []byte(tc.args))
		if err != nil || string(got) != `{"items":[],"more":false}` {
			t.Fatalf("%s returned %s %v", tc.name, got, err)
		}
		for _, invalid := range []Credentials{creds, {}} {
			if _, err := c.Execute(t.Context(), invalid, tc.name, []byte(tc.args)); err != errCredentials || calls != 2 {
				t.Fatalf("%s failed to stop at the selected credential", tc.name)
			}
		}
	}
}

func TestClient_RejectSlackCredentialsBeforeGoogleTransport(t *testing.T) {
	c := Client{transport: roundTrip(func(*http.Request) (*http.Response, error) {
		t.Fatal("sent a Slack credential to Google")
		return nil, nil
	})}
	for _, token := range []string{"xoxb-fake", "xoxp-fake", "xoxe.xoxp-fake", "xoxe-1-fake", "xapp-fake", "xwfp-fake"} {
		for _, creds := range []Credentials{
			{AccessToken: token},
			{ClientID: token, ClientSecret: "private", RefreshToken: "refresh"},
			{ClientID: "example", ClientSecret: token, RefreshToken: "refresh"},
			{ClientID: "example", ClientSecret: "private", RefreshToken: token},
		} {
			for _, tc := range []struct{ name, args string }{
				{"gmail_search", searchArgs}, {"gmail_user_search", searchArgs},
				{"calendar_list", intervalArgs}, {"calendar_user_list", intervalArgs},
			} {
				if _, err := c.Execute(t.Context(), creds, tc.name, []byte(tc.args)); err != errCredentials {
					t.Fatalf("%s failed to reject mixed credentials", tc.name)
				}
			}
		}
	}
}

func TestClient_GmailSearchRefreshAndProjection(t *testing.T) {
	creds := Credentials{ClientID: "example", ClientSecret: "private+", RefreshToken: "refresh&"}
	calls := 0
	c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
		calls++
		switch calls {
		case 1:
			checkRequest(t, req, "POST", "https://oauth2.googleapis.com/token", "")
			if req.ParseForm() != nil || req.PostForm.Get("grant_type") != "refresh_token" || req.PostForm.Get("client_id") != creds.ClientID ||
				req.PostForm.Get("client_secret") != creds.ClientSecret || req.PostForm.Get("refresh_token") != creds.RefreshToken {
				t.Fatal("bad token request")
			}
			return reply(200, `{"token_type":"Bearer","access_token":"sample-token"}`), nil
		case 2:
			checkRequest(t, req, "GET", "https://gmail.googleapis.com/gmail/v1/users/me/messages", "sample-token")
			q := req.URL.Query()
			if q.Get("q") != "is:unread &from:hello+test@example.com" || q.Get("maxResults") != "5" || q.Get("fields") != "messages(id),nextPageToken" {
				t.Fatal("unexpected search query")
			}
			return reply(200, `{"messages":[{"id":"a1"},{"id":"a1"},{"id":"a1"},{"id":"a1"},{"id":"a1"},{"id":"secret"}]}`), nil
		default:
			checkRequest(t, req, "GET", "https://gmail.googleapis.com/gmail/v1/users/me/messages/a1", "sample-token")
			if req.URL.Query().Get("fields") != "id,snippet,payload/headers" {
				t.Fatal("unexpected message fields")
			}
			return reply(200, `{"id":"a1","snippet":"hello","payload":{"body":"private","headers":[{"name":"From","value":"dev"},{"name":"Subject","value":"update"},{"name":"Bcc","value":"private"}]}}`), nil
		}
	})}
	got, err := c.Execute(t.Context(), creds, "gmail_search", []byte(searchArgs))
	if err != nil || calls != 7 || strings.Count(string(got), `"snippet":"hello"`) != 5 || !bytes.Contains(got, []byte(`"more":true`)) || !bytes.Contains(got, []byte(`"subject":"update"`)) || bytes.Contains(got, []byte("private")) {
		t.Fatalf("bad search result %s %v", got, err)
	}
}

func TestClient_GmailSendSinglePlainTextPart(t *testing.T) {
	c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
		checkRequest(t, req, "POST", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", "example-token")
		var data map[string]string
		if json.NewDecoder(req.Body).Decode(&data) != nil || len(data) != 1 {
			t.Fatal("bad email payload")
		}
		raw, err := base64.RawURLEncoding.DecodeString(data["raw"])
		if err != nil {
			t.Fatal(err)
		}
		msg, err := mail.ReadMessage(bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		subject, err := new(mime.WordDecoder).DecodeHeader(msg.Header.Get("Subject"))
		if err != nil || msg.Header.Get("To") != "dev+test@example.com" || subject != "Résumé" || msg.Header.Get("Bcc") != "" || msg.Header.Get("Cc") != "" || !strings.HasPrefix(msg.Header.Get("Content-Type"), "text/plain") {
			t.Fatal("unexpected mail headers")
		}
		body, err := io.ReadAll(quotedprintable.NewReader(msg.Body))
		if err != nil || string(body) != "Hi\r\nBcc: review@example.com\r\nÜber = OK" {
			t.Fatalf("unexpected body %q", body)
		}
		return reply(200, `{"id":"message1","extra":"secret"}`), nil
	})}
	got, err := c.Execute(t.Context(), Credentials{AccessToken: "example-token"}, "gmail_send", []byte(emailArgs))
	if err != nil || string(got) != `{"sent":true}` {
		t.Fatalf("got %s %v", got, err)
	}
}

func TestClient_SlackReadAndPost(t *testing.T) {
	for _, tc := range []struct{ name, token, channel string }{
		{"slack_history", "xoxb-fake", "C123456"},
		{"slack_history", "xoxe.xoxb-1-fake", "C123456"},
		{"slack_user_history", "xoxp-fake", "C123456"},
		{"slack_user_history", "xoxp-fake", "G123456"},
		{"slack_user_history", "xoxe.xoxp-1-fake", "D123456"},
	} {
		c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
			checkRequest(t, req, "GET", "https://slack.com/api/conversations.history", tc.token)
			if req.URL.Query().Get("channel") != tc.channel || req.URL.Query().Get("limit") != "10" {
				t.Fatal("unexpected history parameters")
			}
			return reply(200, `{"ok":true,"messages":[{"user":"U01","text":"hello","ts":"1.0","files":["secret"]}],"has_more":true}`), nil
		})}
		got, err := c.Execute(t.Context(), Credentials{AccessToken: tc.token}, tc.name, []byte(strings.Replace(historyArgs, "C123456", tc.channel, 1)))
		if err != nil || string(got) != `{"items":[{"user":"U01","text":"hello","ts":"1.0"}],"more":true}` {
			t.Fatalf("got %s %v", got, err)
		}
	}
	c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
		checkRequest(t, req, "POST", "https://slack.com/api/chat.postMessage", "xoxb-fake")
		var body map[string]any
		want := map[string]any{"channel": "C123456", "text": "Hi &lt;@U0123&gt; &amp; &lt;!channel&gt;", "mrkdwn": false, "parse": "none", "unfurl_links": false, "unfurl_media": false}
		if json.NewDecoder(req.Body).Decode(&body) != nil || !reflect.DeepEqual(body, want) {
			t.Fatalf("unexpected Slack payload %v", body)
		}
		return reply(200, `{"ok":true,"channel":"C123456","ts":"1.0","text":"secret"}`), nil
	})}
	got, err := c.Execute(t.Context(), Credentials{AccessToken: "xoxb-fake"}, "slack_post", []byte(postArgs))
	if err != nil || string(got) != `{"posted":true}` {
		t.Fatalf("got %s %v", got, err)
	}
}

func TestClient_CalendarPrimaryTimedAndAllDay(t *testing.T) {
	creds := Credentials{AccessToken: "example-token"}
	c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
		checkRequest(t, req, req.Method, "https://www.googleapis.com/calendar/v3/calendars/primary/events", creds.AccessToken)
		q := req.URL.Query()
		switch req.Method {
		case http.MethodGet:
			if q.Get("timeMin") != "2026-03-16T13:00:00+02:00" || q.Get("timeMax") != "2026-03-16T12:00:00Z" || q.Get("maxResults") != "10" ||
				q.Get("singleEvents") != "true" || q.Get("orderBy") != "startTime" {
				t.Fatal("unexpected calendar query")
			}
			return reply(200, `{"items":[{"summary":"Holiday","start":{"date":"2026-03-16"},"end":{"date":"2026-03-17"},"attendees":["secret"]}],"nextPageToken":"secret"}`), nil
		case http.MethodPost:
			data, err := io.ReadAll(req.Body)
			if err != nil || q.Get("sendUpdates") != "none" || string(data) != `{"summary":"Review","start":{"dateTime":"2026-03-16T13:00:00+02:00"},"end":{"dateTime":"2026-03-16T12:00:00Z"}}` {
				t.Fatalf("unexpected event %s", data)
			}
			return reply(200, `{"id":"id1","attendees":["secret"]}`), nil
		default:
			t.Fatal("unexpected method")
			return nil, nil
		}
	})}
	got, err := c.Execute(t.Context(), creds, "calendar_list", []byte(intervalArgs))
	if err != nil || string(got) != `{"items":[{"summary":"Holiday","start":{"date":"2026-03-16"},"end":{"date":"2026-03-17"}}],"more":true}` {
		t.Fatalf("got %s %v", got, err)
	}
	got, err = c.Execute(t.Context(), creds, "calendar_create", []byte(createArgs))
	if err != nil || string(got) != `{"created":true}` {
		t.Fatalf("got %s %v", got, err)
	}
}

func TestClient_SlackPaginationUsesCursorWithoutExposingIt(t *testing.T) {
	c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
		return reply(200, `{"ok":true,"messages":[],"response_metadata":{"next_cursor":"opaque-value"}}`), nil
	})}
	got, err := c.Execute(t.Context(), Credentials{AccessToken: "xoxb-fake"}, "slack_history", []byte(historyArgs))
	if err != nil || string(got) != `{"items":[],"more":true}` {
		t.Fatalf("unexpected Slack page %s %v", got, err)
	}
}

func TestClient_RefreshFailureNeverSendsOrLeaksDetails(t *testing.T) {
	for status, want := range map[int]error{302: errResponse, 400: errCredentials, 429: errRateLimit, 503: errUnavailable} {
		calls := 0
		c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
			calls++
			checkRequest(t, req, "POST", "https://oauth2.googleapis.com/token", "")
			return reply(status, `{"error":"private response"}`), nil
		})}
		creds := Credentials{ClientID: "example", ClientSecret: "private", RefreshToken: "refresh"}
		got, err := c.Execute(t.Context(), creds, "gmail_send", []byte(emailArgs))
		if err != want || got != nil || calls != 1 {
			t.Fatalf("refresh %d result %s %v, %d calls", status, got, err, calls)
		}
	}
}

func TestClient_RejectCredentialEchoBeforeClippingOrEscaping(t *testing.T) {
	for _, test := range []struct{ name, args, token, body string }{
		{"slack_history", historyArgs, "xoxb-fake", `{"ok":true,"messages":[{"text":"` + strings.Repeat("a", 1016) + `xoxb-fake"}]}`},
		{"calendar_list", intervalArgs, "token\"abc", `{"items":[{"summary":"token\u0022abc"}]}`},
	} {
		c := Client{transport: roundTrip(func(req *http.Request) (*http.Response, error) {
			return reply(200, test.body), nil
		})}
		if result, err := c.Execute(t.Context(), Credentials{AccessToken: test.token}, test.name, []byte(test.args)); err != errResponse || result != nil {
			t.Fatalf("%s exposed all or part of a credential", test.name)
		}
	}
}
