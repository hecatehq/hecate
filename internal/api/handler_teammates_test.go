package api

import (
	"net/http"
	"strings"
	"testing"
)

const teammatePath = "/hecate/v1/teammates"

func TestTeammates_ChatProfileSelectionAndRepair(t *testing.T) {
	t.Parallel()
	_, server := newProjectWorkTestServer()
	c := newAPITestClient(t, server)
	const presets = "/hecate/v1/agent-presets"
	for _, body := range []string{
		`{"id":"inspect","name":"Inspect","instructions":"private instruction","surface":"hecate_chat","tools_enabled":true,"approval_policy":"require","execution_profile":"review"}`,
		`{"id":"text","name":"Text","surface":"any","tools_enabled":false}`,
		`{"id":"tasks","name":"Tasks","surface":"hecate_task","tools_enabled":true}`,
		`{"id":"other","name":"External","surface":"external_agent","tools_enabled":true}`,
	} {
		c.mustRequestStatus(201, "POST", presets, body)
	}
	for _, field := range []string{`null`, `"missing"`, `"text"`, `"tasks"`, `"other"`, `" inspect"`, `"inspect","agent_preset_id":""`, `"inspect","AGENT_PRESET_ID":""`} {
		c.mustRequestStatus(400, "POST", teammatePath, `{"name":"Sam","agent_preset_id":`+field+`}`)
	}
	created := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath, `{"name":"Sam","agent_preset_id":"inspect"}`).Data
	if created.AgentPresetID != "inspect" || created.ExecutionRevision == "" || created.AgentPreset == nil ||
		created.AgentPreset.Name != "Inspect" || created.AgentPreset.Instructions != "" || !created.AgentPreset.ToolsEnabled ||
		created.AgentPreset.WritesAllowed || created.AgentPreset.ApprovalPolicy != "require" {
		t.Fatalf("unexpected directory preview: %+v", created)
	}
	path := teammatePath + "/" + created.ID
	c.mustRequestStatus(400, "PUT", path, `{"name":"Sam","agent_preset_id":"text"}`)
	renamed := mustRequestJSON[teammateEnvelope[teammateResponse]](c, "PUT", path, `{"name":"Sam II"}`).Data
	if renamed.ExecutionRevision != created.ExecutionRevision {
		t.Fatal("omitting the binding when renaming changed the selected profile")
	}
	read := func() teammateResponse {
		t.Helper()
		res := c.mustRequestStatus(200, "GET", teammatePath, "")
		if strings.Contains(res.Body.String(), "private instruction") || strings.Contains(res.Body.String(), "instructions") {
			t.Fatal("teammate directory disclosed preset instructions")
		}
		rows := decodeRecorder[teammateEnvelope[[]teammateResponse]](t, res).Data
		if len(rows) != 1 {
			t.Fatalf("expected one teammate: %+v", rows)
		}
		return rows[0]
	}
	c.mustRequestStatus(200, "PATCH", presets+"/inspect", `{"instructions":"new private instruction"}`)
	if current := read(); current.ExecutionRevision == created.ExecutionRevision || current.ExecutionRevision == "" {
		t.Fatal("a change to instructions did not invalidate the profile preview")
	}
	c.mustRequestStatus(204, "DELETE", presets+"/inspect", "")
	if stale := read(); stale.AgentPresetID != "inspect" || stale.ExecutionRevision != "" || stale.AgentPreset != nil {
		t.Fatalf("missing preset silently lost the binding: %+v", stale)
	}
	c.mustRequestStatus(409, "POST", teammateChatsPath, projectJourneyJSON(t, map[string]string{
		"teammate_id": created.ID, "expected_execution_revision": created.ExecutionRevision,
	}))
	c.mustRequestStatus(200, "PUT", path, `{"name":"Sam II","agent_preset_id":""}`)
	if cleared := read(); cleared.AgentPresetID != "" || cleared.ExecutionRevision != "" || cleared.AgentPreset != nil {
		t.Fatalf("binding was not cleared: %+v", cleared)
	}
}

func TestTeammates_ExecutionRevisionCannotBeSuppliedWithoutAProfile(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	for _, payload := range []string{
		`{"expected_execution_revision":"unexpected"}`,
		`{"teammate_id":"personal","expected_execution_revision":null}`,
		`{"teammate_id":"personal","expected_execution_revision":"x","expected_execution_revision":"y"}`,
	} {
		c.mustRequestStatus(400, "POST", teammateChatsPath, payload)
	}
	c.mustRequestStatus(409, "POST", teammateChatsPath, `{"teammate_id":"personal","expected_execution_revision":"unexpected"}`)
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, `{"teammate_id":"personal"}`).Data
	c.mustRequestStatus(400, "POST", teammateChatsPath+"/"+session.ID+"/messages", `{"content":"hello","expected_execution_revision":"unexpected"}`)
	if provider.CallCount() != 0 {
		t.Fatal("an invalid selection reached the provider")
	}
}

func TestTeammates_ProjectRosterAcrossCairnlineProjects(t *testing.T) {
	t.Parallel()
	h, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	c := newAPITestClient(t, server)
	create := func(body string) string {
		return mustRequestJSONStatus[ProjectResponse](c, http.StatusCreated, http.MethodPost, "/hecate/v1/projects", body).Data.ID
	}
	a, b := create(`{"name":"App"}`), create(`{"name":"Docs"}`)
	pa, pb := "/hecate/v1/projects/"+a, "/hecate/v1/projects/"+b
	if _, found, err := h.projects.Get(t.Context(), a); found || err != nil {
		t.Fatalf("expected a Cairnline-only project: found=%v err=%v", found, err)
	}
	c.mustRequestStatus(201, "POST", pa+"/roles", `{"id":"release","name":"Release captain"}`)
	c.mustRequestStatus(201, "POST", pb+"/roles", `{"id":"editor","name":"Editor"}`)
	created := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath, `{"name":" Athena ","description":" Review "}`)
	id := created.Data.ID
	if created.Object != "teammate" || id == "" || created.Data.Name != "Athena" || created.Data.Description != "Review" || created.Data.CreatedAt.IsZero() {
		t.Fatalf("unexpected identity %+v", created)
	}
	member := "/roster/" + id
	c.mustRequestStatus(400, "PUT", pb+member, `{"role_id":"release"}`)
	c.mustRequestStatus(404, "PUT", pb+"/roster/unknown", `{}`)
	c.mustRequestStatus(404, "PUT", "/hecate/v1/projects/missing"+member, `{}`)
	c.mustRequestStatus(404, "GET", "/hecate/v1/projects/missing/roster", "")
	entry := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", pa+member, `{"role_id":"release"}`)
	if entry.Object != "project_roster_member" || entry.Data.TeammateID != id || entry.Data.ProjectID != a || entry.Data.RoleID != "release" || entry.Data.UpdatedAt.IsZero() {
		t.Fatalf("unexpected membership %+v", entry)
	}
	c.mustRequestStatus(200, "PUT", pb+member, `{}`)
	c.mustRequestStatus(200, "PUT", pb+member, `{"role_id":"editor"}`)
	c.mustRequestStatus(409, "DELETE", teammatePath+"/"+id, "")
	c.mustRequestStatus(200, "PUT", teammatePath+"/"+id, `{"name":"Athena II"}`)
	directory := mustRequestJSON[teammateEnvelope[[]teammateResponse]](c, "GET", teammatePath, "")
	if directory.Object != "teammates" || len(directory.Data) != 1 || directory.Data[0].Name != "Athena II" || directory.Data[0].ID != id || directory.Data[0].Description != "" {
		t.Fatalf("expected one updated identity: %+v", directory)
	}
	check := func(path, role string) {
		t.Helper()
		list := mustRequestJSON[teammateEnvelope[[]rosterMemberResponse]](c, "GET", path+"/roster", "")
		if list.Object != "project_roster" || len(list.Data) != 1 || list.Data[0].RoleID != role || list.Data[0].TeammateID != id {
			t.Fatalf("unexpected roster %s: %+v", path, list)
		}
	}
	check(pa, "release")
	check(pb, "editor")
	c.mustRequestStatus(204, "DELETE", pa+"/roles/release", "")
	check(pa, "")
	check(pb, "editor")
	removed := mustRequestJSON[teammateEnvelope[teammateDeletion]](c, "DELETE", pa+member, "")
	if removed.Object != "project_roster_member.deleted" || !removed.Data.Deleted || removed.Data.ID != id {
		t.Fatalf("unexpected removal: %+v", removed)
	}
	c.mustRequestStatus(404, "DELETE", pa+member, "")
	c.mustRequestStatus(409, "DELETE", teammatePath+"/"+id, "")
	c.mustRequestStatus(200, "DELETE", pb, "")
	deleted := mustRequestJSON[teammateEnvelope[teammateDeletion]](c, "DELETE", teammatePath+"/"+id, "")
	if deleted.Object != "teammate.deleted" || !deleted.Data.Deleted || deleted.Data.ID != id {
		t.Fatalf("unexpected deletion: %+v", deleted)
	}
	if list := mustRequestJSON[teammateEnvelope[[]teammateResponse]](c, "GET", teammatePath, ""); list.Data == nil || len(list.Data) != 0 {
		t.Fatalf("expected empty array: %+v", list)
	}
}

func TestTeammates_RemoveStaleLinkAfterIndependentCairnlineDeletion(t *testing.T) {
	t.Parallel()
	h, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	c := newAPITestClient(t, server)
	project := mustRequestJSONStatus[ProjectResponse](c, 201, "POST", "/hecate/v1/projects", `{"name":"App"}`)
	identity := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath, `{"name":"Hermes"}`)
	member := "/hecate/v1/projects/" + project.Data.ID + "/roster/" + identity.Data.ID
	c.mustRequestStatus(200, "PUT", member, `{}`)
	portable, err := h.projectFromEmbeddedCairnlineWriteAuthority(t.Context(), project.Data.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := h.deleteProjectIdentityFromCairnline(t.Context(), portable); err != nil {
		t.Fatal(err)
	}
	c.mustRequestStatus(404, "PUT", member, `{}`)
	c.mustRequestStatus(409, "DELETE", teammatePath+"/"+identity.Data.ID, "")
	c.mustRequestStatus(200, "DELETE", member, "")
	c.mustRequestStatus(404, "DELETE", member, "")
	c.mustRequestStatus(200, "DELETE", teammatePath+"/"+identity.Data.ID, "")
}

func TestTeammates_RejectMalformedInputAndClosedProjects(t *testing.T) {
	t.Parallel()
	h, server := newProjectWorkTestServer()
	c := newAPITestClient(t, server)
	for _, body := range []string{`{"name":" "}`, `{"name":"a\nb"}`, `{"name":"a\u202eb"}`, `{"name":"A","instructions":"not allowed"}`, `{"name":"A","id":"overwrite"}`, `{"name":"A","description":"\u0000"}`, `{"name":"` + strings.Repeat("x", 81) + `"}`, `{"name":"A","description":"` + strings.Repeat("a", 401) + `"}`, `{}{}`, `null`} {
		c.mustRequestStatus(400, "POST", teammatePath, body)
	}
	project := createProjectForWorkTest(t, server).Data.ID
	member := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath, `{"name":"Hermes"}`)
	path := "/hecate/v1/projects/" + project + "/roster/" + member.Data.ID
	for _, body := range []string{`null`, `{}{}`, `{"role":"test"}`, `{"tools_enabled":true}`, `{"role_id":"unknown"}`} {
		c.mustRequestStatus(400, "PUT", path, body)
	}
	c.mustRequestStatus(200, "PUT", path, `{"role_id":"architect"}`)
	_, release, err := h.projectMutationGate.beginDestructive(t.Context(), project)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	c.mustRequestStatus(409, "PUT", path, `{}`)
	c.mustRequestStatus(409, "DELETE", path, "")
}
