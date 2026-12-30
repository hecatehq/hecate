package connectedapps

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"mime"
	"mime/quotedprintable"
	"net/url"
	"regexp"
	"strings"
)

const gmailURL = "https://gmail.googleapis.com/gmail/v1/users/me/messages"

var messageID = regexp.MustCompile("^[A-Za-z0-9_-]{1,128}$")

type mailSnippet struct {
	From    string `json:"from"`
	Date    string `json:"date"`
	Subject string `json:"subject"`
	Snippet string `json:"snippet"`
}

func (c Client) search(ctx context.Context, token, query string) (json.RawMessage, error) {
	params := url.Values{"q": {query}, "maxResults": {"5"}, "fields": {"messages(id),nextPageToken"}}
	var page struct {
		Messages []struct {
			ID string `json:"id"`
		} `json:"messages"`
		Next string `json:"nextPageToken"`
	}
	if err := c.request(ctx, token, gmailURL+"?"+params.Encode(), nil, &page); err != nil {
		return nil, err
	}
	messages := []mailSnippet{}
	for _, item := range page.Messages[:min(len(page.Messages), 5)] {
		// Treat upstream IDs as opaque path segments, never as URL references.
		if !messageID.MatchString(item.ID) {
			return nil, errResponse
		}
		var msg struct {
			ID      string `json:"id"`
			Snippet string `json:"snippet"`
			Payload struct {
				Headers []struct {
					Name  string `json:"name"`
					Value string `json:"value"`
				} `json:"headers"`
			} `json:"payload"`
		}
		// Metadata format omits snippets. A field mask on the full format
		// excludes bodies, nested parts and attachments from the response.
		if err := c.request(ctx, token, gmailURL+"/"+item.ID+"?format=full&fields=id,snippet,payload/headers", nil, &msg); err != nil {
			return nil, err
		}
		if msg.ID != item.ID {
			return nil, errResponse
		}
		message := mailSnippet{Snippet: clip(msg.Snippet, 512)}
		for _, header := range msg.Payload.Headers {
			switch strings.ToLower(header.Name) {
			case "from":
				message.From = clip(header.Value, 256)
			case "date":
				message.Date = clip(header.Value, 64)
			case "subject":
				message.Subject = clip(header.Value, 256)
			}
		}
		messages = append(messages, message)
	}
	return readResult(messages, page.Next != "" || len(page.Messages) > 5)
}

func (c Client) send(ctx context.Context, token, to, subject, body string) (json.RawMessage, error) {
	// The body is a single MIME part. Only the validated, single-recipient
	// address and single-line subject can affect the message headers.
	var msg strings.Builder
	msg.WriteString("To: " + to + "\r\nSubject: " + mime.BEncoding.Encode("UTF-8", subject) + "\r\n")
	msg.WriteString("MIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n")
	w := quotedprintable.NewWriter(&msg)
	if _, err := w.Write([]byte(body)); err != nil {
		return nil, errInput
	}
	if err := w.Close(); err != nil {
		return nil, errInput
	}
	data := map[string]string{"raw": base64.RawURLEncoding.EncodeToString([]byte(msg.String()))}
	var receipt struct {
		ID string `json:"id"`
	}
	if err := c.request(ctx, token, gmailURL+"/send?fields=id", data, &receipt); err != nil {
		return nil, err
	}
	if !messageID.MatchString(receipt.ID) {
		return nil, ErrOutcomeUnknown
	}
	return json.RawMessage(`{"sent":true}`), nil
}
