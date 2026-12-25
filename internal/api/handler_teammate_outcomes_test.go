package api

import (
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestTeammateOutcomes_PersonalFirstRunOnly(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	provider.response.Usage.TotalTokens = 37
	member, session := createNamedTeammateChat(t, c)
	path := teammateChatsPath + "/" + session.ID + "/messages"
	const body = `{"content":"private draft","client_request_id":"once"}`
	first := mustRequestJSON[ChatSessionResponse](c, "POST", path, body).Data
	c.mustRequestStatus(200, "POST", path, body)
	second := mustRequestJSON[ChatSessionResponse](c, "POST", path, `{"content":"follow up"}`).Data
	if first.TaskID != second.TaskID || first.LatestRunID == second.LatestRunID {
		t.Fatal("expected a follow-up on the same task")
	}
	task := "/hecate/v1/tasks/" + first.TaskID
	run := task + "/runs/" + first.LatestRunID
	for _, path := range []string{task, run, run + "/steps"} {
		payload := c.mustRequestStatus(200, "GET", path, "").Body.String()
		for _, private := range []string{member.ID, "PersonalTeammateID", "TeammateAttempt", "TeammateTokens"} {
			if strings.Contains(payload, private) {
				t.Fatalf("private history fields on existing Task wire: %s", private)
			}
		}
	}
	history := teammatePath + "/" + member.ID + "/outcomes?scope=personal"
	rec := c.mustRequestStatus(200, "GET", history, "")
	if rec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatal("work history must not be cached")
	}
	for _, private := range []string{"private draft", "follow up", member.Name, member.Description, first.Workspace, "Done."} {
		if private != "" && strings.Contains(rec.Body.String(), private) {
			t.Fatalf("private content in work history: %q", private)
		}
	}
	result := decodeRecorder[teammateEnvelope[teammateOutcomesResponse]](t, rec)
	if result.Object != "teammate_outcomes" || result.Data.Scope != "personal" || result.Data.TeammateID != member.ID ||
		result.Data.SampleLimit != 20 || len(result.Data.Outcomes) != 1 {
		t.Fatalf("unexpected personal history: %+v", result)
	}
	item := result.Data.Outcomes[0]
	if item.Kind != "conversation" || item.Status != "completed" || item.TaskID != first.TaskID ||
		item.RunID != first.LatestRunID || item.Reattempts != 0 || item.ElapsedMS == nil ||
		item.LessonDelivery != "none" || item.ToolGroup == nil || *item.ToolGroup != 1 ||
		item.Model == nil || *item.Model != "gpt-4o-mini" || item.TotalTokens == nil || *item.TotalTokens != 37 {
		t.Fatalf("unexpected first run: %+v", item)
	}
	other := mustRequestJSON[teammateEnvelope[teammateOutcomesResponse]](c, "GET", teammatePath+"/personal/outcomes?scope=personal", "").Data
	if other.Outcomes == nil || len(other.Outcomes) != 0 || provider.CallCount() != 2 {
		t.Fatal("history crossed identities or caused extra provider calls")
	}
	c.mustRequestStatus(200, "DELETE", teammatePath+"/"+member.ID, "")
	c.mustRequestStatus(404, "GET", history, "")
}

func TestTeammateOutcomes_PrivateDeliverySummary(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	member, session := createNamedTeammateChat(t, c)
	base := teammatePath + "/" + member.ID
	const query = "?scope=personal"
	book := saveRecallLesson(t, c, base+"/memory", query, map[string]any{
		"action": "add", "expected_revision": "", "text": recallLesson,
	})
	token := reviewRecallLesson(t, c, base+"/memory", query)
	c.mustRequestStatus(200, "POST", teammateChatsPath+"/"+session.ID+"/messages", projectJourneyJSON(t, map[string]string{
		"content": "review release", "teammate_recall_token": token,
	}))
	rec := c.mustRequestStatus(200, "GET", base+"/outcomes"+query, "")
	for _, private := range []string{token, recallLesson, book.Lessons[0].ID, "digest", "instance", `"attempts"`, "origins", "preset_id"} {
		if strings.Contains(rec.Body.String(), private) {
			t.Fatal("private recall or policy metadata in outcomes")
		}
	}
	items := decodeRecorder[teammateEnvelope[teammateOutcomesResponse]](t, rec).Data.Outcomes
	if len(items) != 1 || items[0].LessonDelivery != "sent" || provider.CallCount() != 1 {
		t.Fatal("expected a single observed delivery and no inference on read")
	}
}

func TestTeammateOutcomes_TerminalReceipts(t *testing.T) {
	for _, tc := range []struct {
		delivery types.TeammateDelivery
		want     string
	}{
		{types.TeammateDelivery{}, "withheld"},
		{types.TeammateDelivery{Withheld: 1}, "withheld"},
		{types.TeammateDelivery{Attempts: 1, Sent: 1, Withheld: 1}, "sent"},
		{types.TeammateDelivery{Attempts: 2, Sent: 1}, "uncertain"},
	} {
		item := renderTeammateOutcome(taskstate.TeammateOutcome{HasRecall: true, Delivery: tc.delivery, Status: "cancelled"})
		if item.LessonDelivery != tc.want || item.ToolGroup != nil {
			t.Fatalf("receipt %+v: want %s and no group, got %+v", tc.delivery, tc.want, item)
		}
	}
}

func TestTeammateOutcomes_CurrentProjectOnly(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	project := createProjectForWorkTest(t, c.handler).Data.ID
	base := "/hecate/v1/projects/" + project
	member := addAssignmentTeammate(t, c, base, "", "Athena")
	pick := map[string]string{
		"project_id": project, "provider": "openai", "model": "gpt-4o-mini",
		"teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision,
	}
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectJourneyJSON(t, pick)).Data
	sent := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath+"/"+session.ID+"/messages", projectJourneyJSON(t, map[string]string{
		"content": "review", "teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision,
	})).Data
	path := teammatePath + "/" + member.TeammateID + "/outcomes"
	query := "?scope=project&project_id=" + project + "&expected_membership_revision="
	read := func(suffix string) teammateOutcomesResponse {
		return mustRequestJSON[teammateEnvelope[teammateOutcomesResponse]](c, "GET", path+suffix, "").Data
	}
	result := read(query + member.MembershipRevision)
	if result.ProjectID != project || result.MembershipRevision != member.MembershipRevision ||
		len(result.Outcomes) != 1 || result.Outcomes[0].TaskID != sent.TaskID || len(read("?scope=personal").Outcomes) != 0 {
		t.Fatalf("unexpected membership scope: %+v", result)
	}
	for _, invalid := range []string{"", "?scope=all", "?scope=personal&project_id=", "?scope=personal&scope=personal",
		"?scope=project", query, query + "rev&expected_membership_revision=rev", "?scope=project&project_id=&expected_membership_revision="} {
		c.mustRequestStatus(400, "GET", path+invalid, "")
	}
	c.mustRequestStatus(400, "GET", teammatePath+"/personal/outcomes"+query+"rev", "")
	c.mustRequestStatus(409, "GET", path+query+"old", "")
	link := base + "/roster/" + member.TeammateID
	c.mustRequestStatus(200, "DELETE", link, "")
	c.mustRequestStatus(409, "GET", path+query+member.MembershipRevision, "")
	rejoined := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", link, "{}").Data
	if len(read(query+rejoined.MembershipRevision).Outcomes) != 0 || provider.CallCount() != 1 {
		t.Fatal("membership inherited history or made a model call")
	}
}

func TestTeammateOutcomes_UnknownMeasurements(t *testing.T) {
	now := time.Now()
	v := taskstate.TeammateOutcome{StartedAt: now, Provider: "requested", Model: "requested", Status: "cancelled"}
	got := renderTeammateOutcome(v)
	if got.Provider != nil || got.Model != nil || got.ElapsedMS != nil || got.CostMicrosUSD != nil || got.TotalTokens != nil {
		t.Fatalf("missing observations presented as measurements: %+v", got)
	}
	v.TotalCostMicrosUSD, v.TotalTokens, v.ModelCallCount, v.FinishedAt = 123, 456, 1, now
	got = renderTeammateOutcome(v)
	if got.ElapsedMS == nil || *got.ElapsedMS != 0 || got.CostMicrosUSD == nil || *got.CostMicrosUSD != 123 ||
		got.TotalTokens == nil || *got.TotalTokens != 456 {
		t.Fatalf("known observations omitted: %+v", got)
	}
}
