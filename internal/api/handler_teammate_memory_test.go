package api

import (
	"strings"
	"testing"
)

func TestTeammateMemory_PreviewConfirmAndWithhold(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	member, session := createNamedTeammateChat(t, c)
	path := teammatePath + "/" + member.ID + "/memory"
	call := func(op, body string) teammateMemoryResponse {
		t.Helper()
		method := "POST"
		if op == "" {
			method = "GET"
		}
		resp := c.mustRequestStatus(200, method, path+op+"?scope=personal", body)
		if resp.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatal("cacheable memory")
		}
		got := decodeRecorder[teammateEnvelope[teammateMemoryResponse]](t, resp)
		if got.Object != "teammate_memory" || got.Data.Scope != "personal" || got.Data.TeammateID != member.ID || got.Data.Lessons == nil {
			t.Fatal("wrong notebook")
		}
		return got.Data
	}
	cmd := map[string]any{"action": "add", "expected_revision": "", "text": "private note 452", "reusable": true}
	preview := call("/preview", projectJourneyJSON(t, cmd))
	if preview.PreviewDigest == "" || len(preview.Lessons) != 1 || len(call("", "").Lessons) != 0 {
		t.Fatal("preview was not isolated")
	}
	cmd["preview_digest"] = preview.PreviewDigest
	body := projectJourneyJSON(t, cmd)
	c.mustRequestStatus(409, "POST", path+"/confirm?scope=personal", strings.Replace(body, "452", "changed", 1))
	c.mustRequestStatus(409, "POST", teammatePath+"/personal/memory/confirm?scope=personal", body)
	saved := call("/confirm", body)
	if saved.Revision == "" || saved.PreviewDigest != "" || len(saved.Lessons) != 1 || saved.Lessons[0].Status != "saved" || !saved.Lessons[0].Versions[0].Reusable {
		t.Fatal("confirmed personal lesson missing")
	}
	c.mustRequestStatus(409, "POST", path+"/confirm?scope=personal", body)
	if provider.CallCount() != 0 {
		t.Fatal("memory management called the provider")
	}
	c.mustRequestStatus(200, "POST", teammateChatsPath+"/"+session.ID+"/messages", `{"content":"review"}`)
	if provider.CallCount() != 1 || strings.Contains(projectJourneyJSON(t, provider.LastRequest().Messages), "private note") {
		t.Fatal("private lesson reached the model")
	}
	for _, url := range []string{teammatePath, teammateChatsPath + "/" + session.ID, teammatePath + "/personal/memory?scope=personal"} {
		if strings.Contains(c.mustRequestStatus(200, "GET", url, "").Body.String(), "private note") {
			t.Fatal("private lesson escaped notebook")
		}
	}
	change := func(cmd map[string]any) teammateMemoryResponse {
		cmd["expected_revision"] = saved.Revision
		cmd["lesson_id"] = saved.Lessons[0].ID
		cmd["preview_digest"] = call("/preview", projectJourneyJSON(t, cmd)).PreviewDigest
		return call("/confirm", projectJourneyJSON(t, cmd))
	}
	saved = change(map[string]any{"action": "correct", "text": "edited note"})
	versions := saved.Lessons[0].Versions
	if len(versions) != 2 || versions[0].Text != "private note 452" || versions[1].Reusable || versions[1].Source != "operator" {
		t.Fatal("edit changed history or inherited authorization")
	}
	saved = change(map[string]any{"action": "pause"})
	if saved.Lessons[0].Status != "paused" {
		t.Fatal("not paused")
	}
	saved = change(map[string]any{"action": "forget"})
	if len(saved.Lessons) != 0 || len(call("", "").Lessons) != 0 {
		t.Fatal("forgotten text returned")
	}
	c.mustRequestStatus(409, "POST", path+"/confirm?scope=personal", body)
}

func TestTeammateMemory_ProjectLifecycle(t *testing.T) {
	c, _ := newTeammateChatClient(t)
	project := createProjectForWorkTest(t, c.handler).Data.ID
	base := "/hecate/v1/projects/" + project
	member := addAssignmentTeammate(t, c, base, "", "Athena")
	path := teammatePath + "/" + member.TeammateID + "/memory"
	query := func(m rosterMemberResponse) string {
		return "?scope=project&project_id=" + project + "&expected_membership_revision=" + m.MembershipRevision
	}
	q := query(rosterMemberResponse{MembershipRevision: member.MembershipRevision})
	cmd := map[string]any{"action": "add", "expected_revision": "", "text": "only here", "reusable": true}
	c.mustRequestStatus(400, "POST", path+"/preview"+q, projectJourneyJSON(t, cmd))
	delete(cmd, "reusable")
	preview := mustRequestJSON[teammateEnvelope[teammateMemoryResponse]](c, "POST", path+"/preview"+q, projectJourneyJSON(t, cmd)).Data
	cmd["preview_digest"] = preview.PreviewDigest
	c.mustRequestStatus(200, "POST", path+"/confirm"+q, projectJourneyJSON(t, cmd))
	for _, url := range []string{base + "/roster", path + "?scope=personal", base + "/memory"} {
		if strings.Contains(c.mustRequestStatus(200, "GET", url, "").Body.String(), "only here") {
			t.Fatal("private project lesson escaped")
		}
	}
	link := base + "/roster/" + member.TeammateID
	c.mustRequestStatus(201, "POST", base+"/roles", `{"id":"release","name":"Release captain"}`)
	newRole := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", link, `{"role_id":"release"}`).Data
	c.mustRequestStatus(409, "GET", path+q, "")
	book := mustRequestJSON[teammateEnvelope[teammateMemoryResponse]](c, "GET", path+query(newRole), "").Data
	if len(book.Lessons) != 1 || book.Lessons[0].Status != "needs_review" {
		t.Fatal("old role advice not suspended")
	}
	c.mustRequestStatus(200, "DELETE", link, "")
	c.mustRequestStatus(409, "GET", path+query(newRole), "")
	rejoin := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", link, "{}").Data
	if len(mustRequestJSON[teammateEnvelope[teammateMemoryResponse]](c, "GET", path+query(rejoin), "").Data.Lessons) != 0 {
		t.Fatal("new membership inherited memory")
	}
	c.mustRequestStatus(409, "POST", path+"/confirm"+query(rejoin), projectJourneyJSON(t, cmd))
	c.mustRequestStatus(200, "DELETE", base, "")
	c.mustRequestStatus(404, "GET", path+query(rejoin), "")
}

func TestTeammateMemory_RejectAmbiguousInput(t *testing.T) {
	c, _ := newTeammateChatClient(t)
	path := teammatePath + "/personal/memory"
	c.mustRequestStatus(400, "GET", path, "")
	c.mustRequestStatus(400, "GET", path+"?scope=personal&project_id=", "")
	const prefix = `{"action":"add","text":"private",`
	for _, tail := range []string{`"expected_revision":null`, `"expected_revision":"","unknown":true`, `"expected_revision":"","action":"add"`, `"EXPECTED_REVISION":""`, `"expected_revision":"","expires_at":"2000-01-01T00:00:00Z"`} {
		rec := c.mustRequestStatus(400, "POST", path+"/preview?scope=personal", prefix+tail+"}")
		if strings.Contains(rec.Body.String(), `"text"`) {
			t.Fatal("echoed request")
		}
	}
	c.mustRequestStatus(400, "POST", path+"/confirm?scope=personal", prefix+`"expected_revision":""}`)
}

func TestTeammateMemory_ShareScopeAndInputs(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	s := prepareLessonShare(t, c)
	path := s.sourcePath + "/preview"
	c.mustRequestStatus(400, "POST", path+"?scope=personal", projectJourneyJSON(t, s.command))
	for _, field := range []string{"recipient_id", "recipient_membership_revision", "lesson_id", "version", "expected_revision"} {
		value := s.command[field]
		delete(s.command, field)
		c.mustRequestStatus(400, "POST", path+s.sourceQuery, projectJourneyJSON(t, s.command))
		s.command[field] = value
	}
	for field, value := range map[string]any{"text": "replacement", "reusable": false, "share_id": "id", "suggestion_id": "id", "expires_at": "2099-01-01T00:00:00Z"} {
		s.command[field] = value
		c.mustRequestStatus(400, "POST", path+s.sourceQuery, projectJourneyJSON(t, s.command))
		delete(s.command, field)
	}
	s.command["version"] = 1
	c.mustRequestStatus(409, "POST", path+s.sourceQuery, projectJourneyJSON(t, s.command))
	s.command["action"], s.command["share_id"] = "retire", "id"
	c.mustRequestStatus(400, "POST", path+s.sourceQuery, projectJourneyJSON(t, s.command))
	s.command["action"] = "pause"
	c.mustRequestStatus(400, "POST", path+s.sourceQuery, projectJourneyJSON(t, s.command))
	if provider.CallCount() != 0 {
		t.Fatal("invalid review contacted a provider")
	}
}

func TestTeammateMemory_SuggestionScopeAndInputs(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	project := createProjectForWorkTest(t, c.handler).Data.ID
	member := addAssignmentTeammate(t, c, "/hecate/v1/projects/"+project, "", "Athena")
	path := teammatePath + "/" + member.TeammateID + "/memory/preview"
	query := "?scope=project&project_id=" + project + "&expected_membership_revision=" + member.MembershipRevision
	const cmd = `{"expected_revision":"","action":"accept","suggestion_id":"unknown"`
	c.mustRequestStatus(400, "POST", path+"?scope=personal", cmd+`,"text":"note"}`)
	c.mustRequestStatus(409, "POST", path+query, cmd+`,"text":"note"}`)
	for _, bad := range []string{
		cmd + `}`, cmd + `,"text":"note","lesson_id":""}`, cmd + `,"text":"note","reusable":false}`,
		cmd + `,"text":"note","expires_at":"2099-01-01T00:00:00Z"}`,
		`{"expected_revision":"","action":"dismiss","suggestion_id":"unknown","text":"note"}`,
		`{"expected_revision":"","action":"add","suggestion_id":"unknown","text":"note"}`,
	} {
		c.mustRequestStatus(400, "POST", path+query, bad)
	}
	if provider.CallCount() != 0 {
		t.Fatal("suggestion review called a model")
	}
}
