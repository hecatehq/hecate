package connectedapps

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	strict "github.com/go-json-experiment/json"
	"github.com/go-json-experiment/json/jsontext"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
)

// Credentials are supplied per call. Never include these values in tool input,
// persisted output, status or errors.
type Credentials struct {
	AccessToken  string `json:"-"`
	ClientID     string `json:"-"`
	ClientSecret string `json:"-"`
	RefreshToken string `json:"-"`
}

func visibleASCII(value string) bool {
	return value != "" && len(value) <= 8192 && !strings.ContainsFunc(value, func(r rune) bool { return r < 33 || r > 126 })
}

// Every refresh field is sent to Google. A Slack token pasted into any
// of them must be rejected before the exchange starts.
func googleCredential(value string) bool {
	return visibleASCII(value) && !strings.HasPrefix(value, "xox") &&
		!strings.HasPrefix(value, "xapp-") && !strings.HasPrefix(value, "xwfp-")
}

func (c Credentials) ValidFor(app string) bool {
	tokenOnly := c.ClientID == "" && c.ClientSecret == "" && c.RefreshToken == ""
	switch app {
	case "slack", "slack_user":
		token := strings.TrimPrefix(c.AccessToken, "xoxe.")
		prefix := "xoxb-"
		if app == "slack_user" {
			prefix = "xoxp-"
		}
		return tokenOnly && visibleASCII(c.AccessToken) && strings.HasPrefix(token, prefix) && len(token) > len(prefix)
	case "gmail", "gmail_user", "calendar", "calendar_user":
		if c.AccessToken != "" {
			return tokenOnly && googleCredential(c.AccessToken)
		}
		return len(c.ClientID) <= 1024 && googleCredential(c.ClientID) &&
			googleCredential(c.ClientSecret) && googleCredential(c.RefreshToken)
	default:
		return false
	}
}

type Client struct {
	transport http.RoundTripper
	// Applies to each outbound request, including every leg of a Google
	// refresh or message lookup. Installed only on the service's call copy.
	authorize func(context.Context) error
	// Set only on Execute's per-call copy, after any token exchange.
	private [3]string
}

var (
	ErrOutcomeUnknown = errors.New("The app may have applied the action. Do not retry. Ask the operator to check the app.")
	errCredentials    = errors.New("Ask the operator to check the app credentials and authorized scopes.")
	errResponse       = errors.New("The app returned an incomplete or unexpected response.")
	errUnavailable    = errors.New("The app could not be reached. Check the runtime's internet connection.")
	errRateLimit      = errors.New("The app rate limit was reached. Wait before requesting another call.")
	errSlackAccess    = errors.New("Check the Slack conversation ID and the connected account's access.")
)

// Only known, fixed messages can enter tool history. In particular, never
// forward wrapped errors, which could contain credentials or request data.
func SafeError(err error) string {
	for _, safe := range []error{ErrOutcomeUnknown, errCredentials, errResponse, errUnavailable, errRateLimit, errSlackAccess} {
		if errors.Is(err, safe) {
			return safe.Error()
		}
	}
	return "The app request failed. Check this teammate's access and the app connection."
}

// Execute revalidates the exact arguments used for approval. One deadline
// covers token exchange and every request, including Gmail snippet lookups.
func (c Client) Execute(ctx context.Context, creds Credentials, name string, raw json.RawMessage) (result json.RawMessage, err error) {
	op := lookup(name)
	args, err := parse(op, raw)
	if err != nil {
		return nil, err
	}
	if !creds.ValidFor(op.app) {
		return nil, errCredentials
	}
	ctx, span := otel.Tracer("hecate/connectedapps").Start(ctx, "hecate.connectedapps.execute")
	span.SetAttributes(attribute.String("app.name", op.app), attribute.String("app.operation", op.name))
	defer func() {
		if err != nil {
			span.SetStatus(codes.Error, "app operation failed")
		}
		span.End()
	}()
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if c.transport == nil {
		// Isolate credentials from ambient proxies, cookies and HTTP tracing.
		// Avoid replay on reused connections, especially after writing.
		c.transport = &http.Transport{DisableKeepAlives: true, DisableCompression: true, MaxResponseHeaderBytes: 64 << 10, TLSHandshakeTimeout: 8 * time.Second}
	}
	token := creds.AccessToken
	if token == "" {
		form := url.Values{"grant_type": {"refresh_token"}, "client_id": {creds.ClientID}, "client_secret": {creds.ClientSecret}, "refresh_token": {creds.RefreshToken}}
		var response struct {
			AccessToken string `json:"access_token"`
			TokenType   string `json:"token_type"`
		}
		if err := c.request(ctx, "", "https://oauth2.googleapis.com/token", form, &response); err != nil {
			return nil, err
		}
		if !strings.EqualFold(response.TokenType, "Bearer") || !googleCredential(response.AccessToken) {
			return nil, errCredentials
		}
		token = response.AccessToken
	}
	if !op.write {
		c.private = [3]string{token, creds.ClientSecret, creds.RefreshToken}
	}
	switch name {
	case "gmail_search", "gmail_user_search":
		return c.search(ctx, token, args["query"])
	case "gmail_send":
		return c.send(ctx, token, args["to"], args["subject"], args["body"])
	case "slack_history", "slack_user_history":
		return c.history(ctx, token, args["channel"])
	case "slack_post":
		return c.post(ctx, token, args["channel"], args["text"])
	case "calendar_list", "calendar_user_list":
		return c.list(ctx, token, args["start"], args["end"])
	case "calendar_create":
		return c.create(ctx, token, args["summary"], args["start"], args["end"])
	default:
		return nil, errInput
	}
}

const maxResponse = 256 << 10

// Inspect the decoded strings before projecting or clipping them. Comparing
// the final JSON would miss escaped tokens and tokens cut by a field limit.
func (c Client) safeRead(data []byte) bool {
	d := jsontext.NewDecoder(bytes.NewReader(data))
	for {
		value, err := d.ReadToken()
		if err == io.EOF {
			return true
		}
		if err != nil {
			return false
		}
		if value.Kind() != '"' {
			continue
		}
		text := value.String()
		for _, secret := range c.private {
			if secret != "" && strings.Contains(text, secret) {
				return false
			}
		}
	}
}

// Google uses 403 for quota limits as well as insufficient access. Only
// project known reason codes, never the upstream message or response body.
func googleRateLimit(body io.Reader) bool {
	var details struct {
		Error struct {
			Errors []struct {
				Reason string `json:"reason"`
			} `json:"errors"`
		} `json:"error"`
	}
	data, err := io.ReadAll(io.LimitReader(body, 8193))
	if err != nil || len(data) > 8192 || strict.Unmarshal(data, &details) != nil {
		return false
	}
	for _, e := range details.Error.Errors {
		switch e.Reason {
		case "rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded":
			return true
		}
	}
	return false
}

// RoundTrip never follows redirects. Provider-controlled errors, query
// strings and bodies must not cross this boundary into tool history.
func (c Client) request(ctx context.Context, token, endpoint string, body, into any) error {
	method := http.MethodGet
	var payload io.Reader
	contentType := "application/json; charset=utf-8"
	if body != nil {
		method = http.MethodPost
		if form, ok := body.(url.Values); ok {
			payload = strings.NewReader(form.Encode())
			contentType = "application/x-www-form-urlencoded"
		} else {
			data, err := json.Marshal(body)
			if err != nil {
				return errInput
			}
			payload = bytes.NewReader(data)
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, payload)
	if err != nil {
		return errInput
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != nil {
		req.Header.Set("Content-Type", contentType)
	}
	req.GetBody = nil
	if err := ctx.Err(); err != nil {
		return err
	}

	write := body != nil && token != ""
	if c.authorize != nil {
		if err := c.authorize(ctx); err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	res, err := c.transport.RoundTrip(req)
	if err != nil {
		if write {
			return ErrOutcomeUnknown
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errUnavailable
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusUnauthorized:
		return errCredentials
	case http.StatusForbidden:
		if (req.URL.Host == "www.googleapis.com" || req.URL.Host == "gmail.googleapis.com") && googleRateLimit(res.Body) {
			return errRateLimit
		}
		return errCredentials
	case http.StatusTooManyRequests:
		return errRateLimit
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		if token == "" {
			if res.StatusCode >= 500 {
				return errUnavailable
			}
			if res.StatusCode >= 300 && res.StatusCode < 400 {
				return errResponse
			}
			return errCredentials
		}
		if write {
			return ErrOutcomeUnknown
		}
		return errResponse
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err != nil || len(data) > maxResponse || !bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) || strict.Unmarshal(data, into) != nil || (method == http.MethodGet && !c.safeRead(data)) {
		if write {
			return ErrOutcomeUnknown
		}
		return errResponse
	}
	return nil
}

func clip(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	for limit > 0 && !utf8.RuneStart(value[limit]) {
		limit--
	}
	return value[:limit] + "…"
}

func readResult[T any](items []T, more bool) (json.RawMessage, error) {
	if items == nil {
		items = []T{}
	}
	return strict.Marshal(struct {
		Items []T  `json:"items"`
		More  bool `json:"more"`
	}{items, more})
}
