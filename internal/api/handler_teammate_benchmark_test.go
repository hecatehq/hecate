package api

import (
	"fmt"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/pkg/types"
)

const benchmarkPath = teammatePath + "/personal/benchmark/"
const benchmarkQuery = "?scope=personal"
const benchmarkBody = `{"provider":"lab","model":"small","cases":[{"question":"Main repo?","expected":"Bun"},{"question":"Legacy repo?","expected":"npm"}]}`

func benchmarkRunBody(body, token string) string {
	return strings.TrimSuffix(body, "}") + fmt.Sprintf(`,"review_token":%q}`, token)
}

func newBenchmarkClient(t *testing.T) (apiTestClient, *fakeProvider) {
	t.Helper()
	p := &fakeProvider{name: "lab", capabilities: providers.Capabilities{Name: "lab", Kind: providers.KindLocal, DefaultModel: "small", Models: []string{"small"}}}
	for _, answer := range []string{"npm", "Bun", "Bun", "npm"} {
		p.responses = append(p.responses, &types.ChatResponse{Model: "small", Choices: []types.ChatChoice{{Message: types.Message{Role: "assistant", Content: answer}, FinishReason: "stop"}}})
	}
	return newAPITestClient(t, newTestHTTPHandler(quietLogger(), p)), p
}

func TestTeammateBenchmark_RequiresSeparateSingleUseReview(t *testing.T) {
	c, p := newBenchmarkClient(t)
	memory := teammatePath + "/personal/memory"
	preview := func() string {
		rec := c.mustRequestStatus(200, "POST", benchmarkPath+"preview"+benchmarkQuery, benchmarkBody)
		got := decodeRecorder[teammateEnvelope[teammateRecallResponse]](t, rec)
		if got.Object != "teammate_benchmark_preview" || rec.Header().Get("Cache-Control") != "private, no-store" || strings.Contains(rec.Body.String(), "Main repo?") {
			t.Fatal("unsafe preview")
		}
		return got.Data.ReviewToken
	}
	if preview() != "" {
		t.Fatal("no lessons should prevent running")
	}
	book := saveRecallLesson(t, c, memory, benchmarkQuery, map[string]any{"action": "add", "expected_revision": "", "text": recallLesson})
	recall := mustRequestJSON[teammateEnvelope[teammateRecallResponse]](c, "POST", memory+"/recall"+benchmarkQuery, `{"provider":"lab","model":"small"}`).Data
	run := benchmarkPath + "run" + benchmarkQuery
	c.mustRequestStatus(409, "POST", run, benchmarkRunBody(benchmarkBody, recall.ReviewToken))
	for _, change := range []string{strings.Replace(benchmarkBody, "Main", "Next", 1), strings.Replace(benchmarkBody, "Bun", "pnpm", 1)} {
		c.mustRequestStatus(409, "POST", run, benchmarkRunBody(change, preview()))
	}
	body := benchmarkRunBody(benchmarkBody, preview())
	if p.CallCount() != 0 {
		t.Fatal("preview or stale confirmation sent a prompt")
	}
	rec := c.mustRequestStatus(200, "POST", run, body)
	got := decodeRecorder[teammateEnvelope[teammateBenchmarkResponse]](t, rec)
	if rec.Header().Get("Cache-Control") != "private, no-store" || got.Object != "teammate_benchmark" || got.Data.Scope != "personal" ||
		got.Data.Provider != "lab" || got.Data.TeammateID != "personal" || got.Data.Model != "small" ||
		len(got.Data.Results) != 2 || got.Data.Results[0] != (projectapp.BenchmarkPair{Without: "fail", With: "pass"}) ||
		got.Data.Results[1] != (projectapp.BenchmarkPair{Without: "pass", With: "fail"}) || got.Data.StopReason != "" {
		t.Fatalf("unexpected benchmark: %s", rec.Body.String())
	}
	for _, raw := range []string{"Main repo?", recallLesson, "Bun", "npm", "review_token", "digest", "instance"} {
		if strings.Contains(rec.Body.String(), raw) {
			t.Fatal("result contained input or internal metadata")
		}
	}
	c.mustRequestStatus(409, "POST", run, body)
	if p.CallCount() != 4 {
		t.Fatalf("expected two pairs, got %d calls", p.CallCount())
	}
	after := mustRequestJSON[teammateEnvelope[teammateMemoryResponse]](c, "GET", memory+benchmarkQuery, "").Data
	history := mustRequestJSON[teammateEnvelope[teammateOutcomesResponse]](c, "GET", teammatePath+"/personal/outcomes"+benchmarkQuery, "").Data
	if after.Revision != book.Revision || len(history.Outcomes) != 0 {
		t.Fatal("comparison changed lessons or work history")
	}
}

func TestTeammateBenchmark_CurrentProjectMembershipOnly(t *testing.T) {
	c, p := newBenchmarkClient(t)
	project := createProjectForWorkTest(t, c.handler).Data.ID
	base := "/hecate/v1/projects/" + project
	member := addAssignmentTeammate(t, c, base, "", "Athena")
	path := teammatePath + "/" + member.TeammateID
	q := "?scope=project&project_id=" + project + "&expected_membership_revision=" + member.MembershipRevision
	saveRecallLesson(t, c, path+"/memory", benchmarkQuery, map[string]any{"action": "add", "expected_revision": "", "text": "private personal lesson"})
	saveRecallLesson(t, c, path+"/memory", q, map[string]any{"action": "add", "expected_revision": "", "text": "only here"})
	preview := mustRequestJSON[teammateEnvelope[teammateRecallResponse]](c, "POST", path+"/benchmark/preview"+q, benchmarkBody).Data
	if len(preview.Lessons) != 1 || preview.Lessons[0].Text != "only here" || preview.ReviewToken == "" {
		t.Fatal("wrong project selection")
	}
	c.mustRequestStatus(200, "DELETE", base+"/roster/"+member.TeammateID, "")
	c.mustRequestStatus(409, "POST", path+"/benchmark/run"+q, benchmarkRunBody(benchmarkBody, preview.ReviewToken))
	if p.CallCount() != 0 {
		t.Fatal("former member dispatched a benchmark")
	}
}

func TestTeammateBenchmark_RejectsUnboundedOrUnverifiedRequests(t *testing.T) {
	c, p := newBenchmarkClient(t)
	path := benchmarkPath + "preview" + benchmarkQuery
	for _, body := range []string{
		strings.Replace(benchmarkBody, "Main repo?", "Legacy repo?", 1),
		strings.Replace(benchmarkBody, "Main repo?", strings.Repeat("界", 342), 1),
		strings.Replace(benchmarkBody, "Bun", strings.Repeat("b", 257), 1),
		strings.Replace(benchmarkBody, "Bun", "", 1),
		strings.Replace(benchmarkBody, "Bun", "Bun\u202e", 1),
		strings.Replace(benchmarkBody, "lab", "auto", 1),
		strings.Replace(benchmarkBody, "small", "Auto", 1),
		strings.Replace(benchmarkBody, "expected", "extra", 1),
		benchmarkRunBody(benchmarkBody, "other"),
		`{"provider":"lab","model":"small","cases":[]}`,
		`{"provider":"lab","model":"small","cases":[{"question":"1","expected":"a"},{"question":"2","expected":"a"},{"question":"3","expected":"a"},{"question":"4","expected":"a"}]}`,
	} {
		c.mustRequestStatus(400, "POST", path, body)
	}
	c.mustRequestStatus(400, "POST", path+"&scope=personal", benchmarkBody)
	c.mustRequestStatus(400, "POST", benchmarkPath+"run"+benchmarkQuery, benchmarkBody)
	cloud, remote := newTeammateChatClient(t)
	cloud.mustRequestStatus(422, "POST", path, strings.NewReplacer("lab", "openai", "small", "gpt-4o-mini").Replace(benchmarkBody))
	if remote.CallCount()+p.CallCount() != 0 {
		t.Fatal("invalid request reached the provider")
	}
}
