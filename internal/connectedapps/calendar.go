package connectedapps

import (
	"context"
	"encoding/json"
	"net/url"
)

const calendarURL = "https://www.googleapis.com/calendar/v3/calendars/primary/events"

type eventTime struct {
	DateTime string `json:"dateTime,omitempty"`
	Date     string `json:"date,omitempty"`
}

type event struct {
	Summary string    `json:"summary"`
	Start   eventTime `json:"start"`
	End     eventTime `json:"end"`
}

func (c Client) list(ctx context.Context, token, start, end string) (json.RawMessage, error) {
	params := url.Values{"timeMin": {start}, "timeMax": {end}, "singleEvents": {"true"}, "orderBy": {"startTime"}, "maxResults": {"10"}, "fields": {"items(summary,start,end),nextPageToken"}}
	var page struct {
		Events []event `json:"items"`
		Next   string  `json:"nextPageToken"`
	}
	if err := c.request(ctx, token, calendarURL+"?"+params.Encode(), nil, &page); err != nil {
		return nil, err
	}
	events := page.Events[:min(len(page.Events), 10)]
	for i, e := range events {
		if len(e.Start.DateTime)+len(e.Start.Date)+len(e.End.DateTime)+len(e.End.Date) > 128 {
			return nil, errResponse
		}
		events[i].Summary = clip(e.Summary, 512)
	}
	return readResult(events, page.Next != "" || len(page.Events) > 10)
}

func (c Client) create(ctx context.Context, token, summary, start, end string) (json.RawMessage, error) {
	data := event{Summary: summary, Start: eventTime{DateTime: start}, End: eventTime{DateTime: end}}
	var receipt struct {
		ID string `json:"id"`
	}
	if err := c.request(ctx, token, calendarURL+"?sendUpdates=none&fields=id", data, &receipt); err != nil {
		return nil, err
	}
	if receipt.ID == "" {
		return nil, ErrOutcomeUnknown
	}
	return json.RawMessage(`{"created":true}`), nil
}
