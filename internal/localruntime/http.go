// Package localruntime provides the HTTP boundary shared by local stdio bridges.
package localruntime

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Origin accepts only literal loopback addresses. Resolving a hostname later
// or following a redirect could send the runtime token to another host.
func Origin(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") ||
		u.User != nil || !net.ParseIP(u.Hostname()).IsLoopback() ||
		(u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return "", errors.New("HECATE_BASE_URL must be a plain loopback origin such as http://127.0.0.1:8765")
	}
	return u.Scheme + "://" + u.Host, nil
}

func NewHTTPClient() *http.Client {
	return &http.Client{
		Timeout: 30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}
