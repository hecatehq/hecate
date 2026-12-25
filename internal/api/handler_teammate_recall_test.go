package api

import (
	"errors"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestTeammateRecall_StrictReadOnlyPreview(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	const path = teammatePath + "/personal/memory/recall"
	const query = "?scope=personal"
	for _, body := range []string{
		`null`, `{}`, `{"provider":"openai","model":"auto"}`, `{"provider":"Auto","model":"gpt-4o-mini"}`,
		`{"provider":"openai","model":" gpt-4o-mini"}`, `{"PROVIDER":"openai","model":"gpt-4o-mini"}`,
		`{"provider":"openai","provider":"openai","model":"gpt-4o-mini"}`, recallRouteBody + `{}`,
		`{"provider":"openai","model":"gpt-4o-mini","text":"private raw input"}`, strings.Repeat("x", 16385),
	} {
		resp := c.mustRequestStatus(400, "POST", path+query, body)
		if resp.Header().Get("Cache-Control") != "private, no-store" || strings.Contains(resp.Body.String(), "private raw input") {
			t.Fatal("cacheable or disclosing error")
		}
	}
	for _, q := range []string{"", query + "&scope=personal", query + "&project_id=extra", "?scope=project&project_id=a"} {
		c.mustRequestStatus(400, "POST", path+q, recallRouteBody)
	}
	rec := c.mustRequestStatus(422, "POST", path+query, `{"provider":"private destination","model":"gpt-4o-mini"}`)
	if strings.Contains(rec.Body.String(), "private destination") {
		t.Fatal("unconfigured provider echoed into error")
	}
	rec = c.mustRequestStatus(200, "POST", path+query, recallRouteBody)
	empty := decodeRecorder[teammateEnvelope[teammateRecallResponse]](t, rec)
	if empty.Object != "teammate_recall" || empty.Data.Lessons == nil || len(empty.Data.Lessons) != 0 ||
		strings.Contains(rec.Body.String(), "review_token") || provider.CallCount() != 0 {
		t.Fatal("empty review must not authorize or call the provider")
	}
}

func TestTeammateRecall_ProjectPreviewProtectsPrivateText(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	project := createProjectForWorkTest(t, c.handler).Data.ID
	base := "/hecate/v1/projects/" + project
	member := addAssignmentTeammate(t, c, base, "", "Athena")
	path := teammatePath + "/" + member.TeammateID + "/memory"
	q := "?scope=project&project_id=" + project + "&expected_membership_revision=" + member.MembershipRevision
	personal := saveRecallLesson(t, c, path, "?scope=personal", map[string]any{
		"action": "add", "expected_revision": "", "text": "never in project",
	})
	saveRecallLesson(t, c, path, "?scope=personal", map[string]any{
		"action": "add", "expected_revision": personal.Revision, "text": "portable wording", "reusable": true,
	})
	book := saveRecallLesson(t, c, path, q, map[string]any{"action": "add", "expected_revision": "", "text": "paused wording"})
	book = saveRecallLesson(t, c, path, q, map[string]any{"action": "pause", "expected_revision": book.Revision, "lesson_id": book.Lessons[0].ID})
	book = saveRecallLesson(t, c, path, q, map[string]any{"action": "add", "expected_revision": book.Revision, "text": "project wording"})
	rec := c.mustRequestStatus(200, "POST", path+"/recall"+q, recallRouteBody)
	if rec.Header().Get("Cache-Control") != "private, no-store" || provider.CallCount() != 0 {
		t.Fatal("cacheable or dispatched preview")
	}
	for _, private := range []string{"never in project", personal.Lessons[0].ID, "paused wording", book.Revision, "generation", "instance", "digest"} {
		if strings.Contains(rec.Body.String(), private) {
			t.Fatal("undisclosed metadata or text in project review")
		}
	}
	got := decodeRecorder[teammateEnvelope[teammateRecallResponse]](t, rec).Data
	if got.Scope != "project" || got.ProjectID != project || got.MembershipRevision != member.MembershipRevision ||
		got.TeammateID != member.TeammateID || got.Provider != "openai" || got.Model != "gpt-4o-mini" || got.ReviewToken == "" ||
		len(got.Lessons) != 3 || got.Lessons[0].Text != "project wording" || !got.Lessons[0].Selected || got.Lessons[0].Version != 1 ||
		got.Lessons[1].Selected || got.Lessons[1].Reason != "paused" || got.Lessons[2].Scope != "personal" || got.Lessons[2].Text != "portable wording" {
		t.Fatal("unexpected preview selection, route or owner")
	}
	c.mustRequestStatus(200, "DELETE", base+"/roster/"+member.TeammateID, "")
	c.mustRequestStatus(409, "POST", path+"/recall"+q, recallRouteBody)
}

func TestTeammateRecall_BindsExactRouteAndGeneration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	provider := &fakeProvider{name: "openai", aliases: []string{"prod"}}
	registry := providers.NewMutableRegistry(provider, &fakeProvider{name: "second"})
	h := newTestAPIHandlerWithRegistry(quietLogger(), registry, registry.All(), config.Config{}, nil)
	c := newAPITestClient(t, NewServer(quietLogger(), h))
	const path = teammatePath + "/personal/memory"
	saveRecallLesson(t, c, path, "?scope=personal", map[string]any{"action": "add", "expected_revision": "", "text": recallLesson})
	resp := c.mustRequestStatus(200, "POST", path+"/recall?scope=personal", `{"provider":"prod","model":"gpt-4o-mini"}`)
	review := decodeRecorder[teammateEnvelope[teammateRecallResponse]](t, resp).Data
	if review.Provider != "openai" || review.ReviewToken == "" {
		t.Fatal("review must identify the canonical route")
	}
	admit := func(provider, model string) (*types.TeammateRecall, error) {
		return h.admitTeammateRecall(ctx, projectapp.ExperienceScope{TeammateID: "personal"}, provider, model, review.ReviewToken, 4096, 4)
	}
	for _, pair := range [][2]string{{"second", review.Model}, {"auto", review.Model}, {"openai", "gpt-4o-mini-2024-07-18"}} {
		if _, err := admit(pair[0], pair[1]); !errors.Is(err, types.ErrTeammateRecallStale) {
			t.Fatalf("admitted a different route: %v", err)
		}
	}
	grant, err := admit(review.Provider, review.Model)
	if err != nil || strings.Contains(resp.Body.String(), grant.Instance.ID) || strings.Contains(resp.Body.String(), grant.Digest) {
		t.Fatalf("route admission failed or leaked private binding: %v", err)
	}
	task := types.Task{ExecutionKind: "agent_loop", OriginKind: "chat", OriginID: "chat", PersonalTeammateID: "personal",
		RequestedProvider: review.Provider, RequestedModel: review.Model, TeammateRecall: grant}
	if msg, err := h.resolveTeammateRecall(ctx, task); err != nil || !strings.Contains(msg, recallLesson) || len(msg) != grant.Bytes {
		t.Fatalf("failed to rehydrate an unchanged review: %v", err)
	}
	registry.Replace(&fakeProvider{name: "openai"})
	if _, err := admit(review.Provider, review.Model); !errors.Is(err, types.ErrTeammateRecallStale) {
		t.Fatal("provider replacement accepted old preview")
	}
	if msg, err := h.resolveTeammateRecall(ctx, task); msg != "" || !errors.Is(err, types.ErrTeammateRecallStale) {
		t.Fatal("provider replacement kept old grant")
	}
}
