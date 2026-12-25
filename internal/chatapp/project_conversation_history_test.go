package chatapp

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/hecatehq/hecate/internal/chat"
)

func TestProjectTurn_HistoryOnlyForNewSegments(t *testing.T) {
	t.Parallel()
	contact := &chat.TeammateSnapshot{ID: "tm", ProjectID: "proj", Name: "Private name", MembershipRevision: "rev"}
	turn := ProjectTurn{Recipient: contact}
	session := chat.Session{TaskID: "task", ProjectID: "proj"}
	add := func(id, text, status string, recipient *chat.TeammateSnapshot) {
		session.Messages = append(session.Messages,
			chat.Message{Role: "user", TurnID: id, Teammate: recipient, Content: text, Attachments: []chat.MessageAttachment{{ID: "private"}}},
			chat.Message{Role: "assistant", TurnID: id, Teammate: recipient, Content: "answer", Status: status, RawOutput: "private raw", Error: "private error"},
		)
	}
	for i := range 6 {
		add(fmt.Sprint(i), fmt.Sprintf("question %d", i), "completed", contact)
	}
	add("failed", "private failed", "failed", contact)
	add("different", "other project", "completed", &chat.TeammateSnapshot{ProjectID: "other"})
	add("missing", "no attribution", "completed", nil)
	if got := turn.Prompt(session, "next", false); got != "next" {
		t.Fatal("duplicated context on an existing task")
	}
	if got := (ProjectTurn{}).Prompt(session, "next", true); got != "next" {
		t.Fatal("history crossed into an ordinary session")
	}
	history := func() []projectExchange {
		t.Helper()
		prompt := turn.Prompt(session, "next", true)
		_, body, ok := strings.Cut(prompt, "\n")
		raw, found := strings.CutSuffix(body, "\n\nCurrent request:\nnext")
		var pairs []projectExchange
		if !ok || !found || len(raw) > 8192 || !utf8.ValidString(raw) || strings.Contains(strings.ToLower(raw), "private") ||
			json.Unmarshal([]byte(raw), &pairs) != nil {
			t.Fatalf("invalid handoff context (%d bytes)", len(raw))
		}
		return pairs
	}
	if got := history(); len(got) != 4 || got[0].User != "question 2" || got[3].User != "question 5" {
		t.Fatalf("expected last four completed exchanges in order, got %+v", got)
	}
	add("long", strings.Repeat("😀<\n", 5000), "completed", contact)
	if got := history(); len(got) == 0 || !strings.HasSuffix(got[len(got)-1].User, "…") || strings.Contains(got[len(got)-1].User, "\uFFFD") {
		t.Fatal("oversized user text must retain a valid bounded UTF-8 excerpt")
	}
}
