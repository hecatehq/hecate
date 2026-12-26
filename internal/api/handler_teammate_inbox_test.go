package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestTeammateInboxTracksCurrentGoalOnly(t *testing.T) {
	f := newGoalFixture(t, 1, goalProgressCall(t, "blocked", "Private question"), goalProgressCall(t, "completed", "Private result"))
	release := sync.OnceFunc(func() { close(f.provider.release) })
	defer release()
	list := func() []teammateInboxItem {
		t.Helper()
		rec := f.mustRequestStatus(200, "GET", "/hecate/v1/teammate-inbox", "")
		got := decodeRecorder[teammateInboxResponse](t, rec)
		if rec.Header().Get("Cache-Control") != "private, no-store" || got.Object != "teammate_inbox" || got.HasMore || got.Data == nil ||
			strings.Contains(rec.Body.String(), "Private") || strings.Contains(rec.Body.String(), "membership_revision") {
			t.Fatalf("unexpected inbox response: %s", rec.Body)
		}
		return got.Data
	}
	f.send(f.payload("start", "Private objective", nil))
	awaitSignal(t, f.provider.started, "background goal")
	if items := list(); len(items) != 0 {
		t.Fatal("live goal appeared in inbox")
	}
	release()
	blocked := f.wait("blocked")
	items := list()
	if len(items) != 1 || items[0].Source != "goal" || items[0].Status != "blocked" || items[0].SessionID != blocked.ID ||
		items[0].GoalID != blocked.Goal.ID || items[0].TurnID != blocked.Goal.TurnID || items[0].TeammateID != f.lead.TeammateID ||
		items[0].ProjectID != f.projectID || items[0].UpdatedAt.IsZero() {
		t.Fatalf("blocked inbox: %+v", items)
	}
	f.send(f.payload("continue", "Private guidance", blocked.Goal))
	done := f.wait("review")
	items = list()
	if len(items) != 1 || items[0].GoalID != blocked.Goal.ID || items[0].TurnID != done.Goal.TurnID || items[0].Status != "review" ||
		f.provider.CallCount() != 2 {
		t.Fatalf("expected one current checkpoint and no additional work: %+v", items)
	}
}

func TestTeammateInboxUnavailable(t *testing.T) {
	t.Parallel()
	rec := httptest.NewRecorder()
	(&Handler{}).HandleTeammateInbox(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/teammate-inbox", nil))
	if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("unavailable inbox: %d %v", rec.Code, rec.Header())
	}
}
