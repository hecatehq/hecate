package api

import (
	"net/http"
	"strings"
	"testing"
)

const teammatePath = "/hecate/v1/teammates"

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
