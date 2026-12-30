package connectedapps

import (
	"context"
	"encoding/json"
	"strings"
)

const slackURL = "https://slack.com/api/"

type slackMessage struct {
	User string `json:"user"`
	Text string `json:"text"`
	TS   string `json:"ts"`
}

func slackError(code string, write bool) error {
	switch code {
	case "not_authed", "invalid_auth", "account_inactive", "token_expired", "token_revoked", "missing_scope":
		return errCredentials
	case "channel_not_found", "not_in_channel", "no_permission", "is_archived":
		return errSlackAccess
	case "ratelimited":
		return errRateLimit
	}
	if write {
		return ErrOutcomeUnknown
	}
	return errResponse
}

func (c Client) history(ctx context.Context, token, channel string) (json.RawMessage, error) {
	var page struct {
		OK       bool           `json:"ok"`
		Error    string         `json:"error"`
		Messages []slackMessage `json:"messages"`
		HasMore  bool           `json:"has_more"`
		Metadata struct {
			Next string `json:"next_cursor"`
		} `json:"response_metadata"`
	}
	if err := c.request(ctx, token, slackURL+"conversations.history?limit=10&channel="+channel, nil, &page); err != nil {
		return nil, err
	}
	if !page.OK {
		return nil, slackError(page.Error, false)
	}
	if page.Messages == nil {
		return nil, errResponse
	}
	messages := page.Messages[:min(len(page.Messages), 10)]
	for i, m := range messages {
		messages[i] = slackMessage{User: clip(m.User, 64), Text: clip(m.Text, 1024), TS: clip(m.TS, 32)}
	}
	return readResult(messages, page.HasMore || page.Metadata.Next != "" || len(page.Messages) > 10)
}

// Manual Slack mentions are possible even when automatic linking is off.
var slackEscape = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")

func slackText(text string) string { return slackEscape.Replace(text) }

func (c Client) post(ctx context.Context, token, channel, text string) (json.RawMessage, error) {
	data := map[string]any{"channel": channel, "text": slackText(text), "mrkdwn": false, "parse": "none", "unfurl_links": false, "unfurl_media": false}
	var receipt struct {
		OK      bool   `json:"ok"`
		Error   string `json:"error"`
		Channel string `json:"channel"`
		TS      string `json:"ts"`
	}
	if err := c.request(ctx, token, slackURL+"chat.postMessage", data, &receipt); err != nil {
		return nil, err
	}
	if !receipt.OK {
		return nil, slackError(receipt.Error, true)
	}
	if receipt.Channel != channel || receipt.TS == "" {
		return nil, ErrOutcomeUnknown
	}
	return json.RawMessage(`{"posted":true}`), nil
}
