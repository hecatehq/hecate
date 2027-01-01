package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/hecatehq/cairnline"
	mcpserver "github.com/hecatehq/hecate/internal/mcp/server"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/projects"
	"github.com/hecatehq/hecate/internal/projectwork"
	"github.com/hecatehq/hecate/internal/projectworkapp"
)

// Use the same stdio bridge as hecate mcp worker against a real gateway and
// temporary embedded database. No Hecate task runner or sidecar is required.
func TestProjectWorkerRoundTrip(t *testing.T) {
	_, handler := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	client := newAPITestClient(t, handler)
	project := mustRequestJSONStatus[ProjectResponse](client, 201, "POST", "/hecate/v1/projects", `{"name":"External project"}`).Data.ID
	base := "/hecate/v1/projects/" + project
	mustRequestJSONStatus[ProjectWorkRoleEnvelope](client, 201, "POST", base+"/roles", `{"id":"worker_role","name":"Worker","default_driver_kind":"mcp_pull"}`)
	mustRequestJSONStatus[ProjectWorkItemEnvelope](client, 201, "POST", base+"/work-items", `{"id":"work_pull","title":"Verify pull","status":"ready","owner_role_id":"worker_role"}`)
	work := base + "/work-items/work_pull"
	path := work + "/assignments"
	a := mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 201, "POST", path, `{"id":"pull","role_id":"worker_role","driver_kind":"mcp_pull"}`).Data
	if a.DriverKind != projectwork.AssignmentDriverMCPPull {
		t.Fatal(a)
	}
	edited := mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 200, "PATCH", path+"/pull", `{"role_id":"worker_role","driver_kind":"mcp_pull","status":"queued"}`).Data
	if edited.DriverKind != projectwork.AssignmentDriverMCPPull {
		t.Fatal(edited)
	}
	mustRequestJSONStatus[projectWorkErrorResponse](client, 409, "POST", path+"/pull/start", "{}")
	mustRequestJSONStatus[projectWorkErrorResponse](client, 409, "PATCH", path+"/pull", `{"status":"running"}`)

	gateway := httptest.NewServer(handler)
	defer gateway.Close()
	worker, err := mcpserver.NewProjectWorker(gateway.URL, "", project, "ada")
	if err != nil {
		t.Fatal(err)
	}
	invoke := func(name string, args map[string]string, success bool) json.RawMessage {
		t.Helper()
		req := projectJourneyJSON(t, map[string]any{"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
		var out strings.Builder
		if err := worker.Serve(t.Context(), strings.NewReader(req+"\n"), &out); err != nil {
			t.Fatal(err)
		}
		var reply struct {
			ID     int
			Error  json.RawMessage
			Result struct {
				StructuredContent json.RawMessage
				IsError           bool
			}
		}
		if json.Unmarshal([]byte(out.String()), &reply) != nil || reply.ID != 9 || success != (reply.Error == nil && !reply.Result.IsError) || success && reply.Result.StructuredContent == nil {
			t.Fatalf("%s: %s", name, out.String())
		}
		return reply.Result.StructuredContent
	}
	invoke("projects.delete", map[string]string{"project_id": project}, false)
	invoke("assignments.claim_next", map[string]string{"project_id": "elsewhere"}, false)
	claim := func() cairnline.Assignment {
		t.Helper()
		var list struct{ Items []cairnline.Assignment }
		raw := invoke("assignments.claim_next", map[string]string{}, true)
		if json.Unmarshal(raw, &list) != nil || len(list.Items) != 1 || list.Items[0].Claim == nil {
			t.Fatalf("claim: %s", raw)
		}
		return list.Items[0]
	}
	claimed := claim()
	current := mustRequestJSONStatus[ProjectWorkAssignmentsResponse](client, 200, "GET", path, "").Data[0]
	if current.Status != "claimed" || current.ClaimedBy != "ada" || current.ClaimExpiresAt == "" || strings.Contains(projectJourneyJSON(t, current), claimed.Claim.ID) {
		t.Fatalf("bad public claim projection: %+v", current)
	}
	// Even the local operator cannot recover an unexpired lease.
	recoverReq := httptest.NewRequest(http.MethodPost, path+"/pull/recover-claim", strings.NewReader(projectJourneyJSON(t, map[string]string{"expected_updated_at": current.UpdatedAt})))
	recoverReq.RemoteAddr = "127.0.0.1:1234"
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, recoverReq)
	if rec.Code != http.StatusConflict {
		t.Fatal(rec.Code, rec.Body.String())
	}
	args := map[string]string{"assignment_id": claimed.ID, "claim_id": claimed.Claim.ID}
	invoke("assignments.context", args, true)
	args["status"] = "running"
	invoke("assignments.update_status", args, true)
	args["status"] = "failed"
	invoke("assignments.complete", args, true)
	failed := mustRequestJSONStatus[ProjectWorkAssignmentsResponse](client, 200, "GET", path, "").Data[0]
	request := projectJourneyJSON(t, map[string]string{"reason": "run a new check", "expected_updated_at": failed.UpdatedAt})
	mustRequestJSONStatus[projectWorkErrorResponse](client, 404, "POST", base+"/work-items/wrong/assignments/pull/replace", request)
	next := mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 200, "POST", path+"/pull/replace", request).Data
	replay := mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 200, "POST", path+"/pull/replace", request).Data
	if next.ID != replay.ID || next.ReplacesAssignmentID != "pull" || next.Status != "queued" || next.DriverKind != "mcp_pull" {
		t.Fatal(next, replay)
	}
	mustRequestJSONStatus[projectWorkErrorResponse](client, 409, "PATCH", work, `{"status":"done"}`)
	attempt := claim()
	if attempt.ID != next.ID {
		t.Fatal(attempt)
	}
	args["assignment_id"] = attempt.ID
	args["status"] = "running"
	invoke("assignments.update_status", args, false)
	args["claim_id"] = attempt.Claim.ID
	invoke("assignments.update_status", args, true)
	invoke("evidence.record", map[string]string{"assignment_id": attempt.ID, "claim_id": attempt.Claim.ID, "work_item_id": "work_pull", "title": "Check", "body": "All passed"}, true)
	invoke("evidence.record", map[string]string{"assignment_id": attempt.ID, "claim_id": attempt.Claim.ID, "work_item_id": "work_pull", "title": "Location", "locator": "https://example.org/report"}, true)
	mustRequestJSONStatus[projectAssistantContextResponse](client, 200, "POST", "/hecate/v1/project-assistant/context", projectJourneyJSON(t, map[string]string{"project_id": project}))
	args["status"] = "awaiting_review"
	invoke("assignments.update_status", args, true)
	list := mustRequestJSONStatus[ProjectWorkAssignmentsResponse](client, 200, "GET", path, "").Data
	if len(list) != 2 || !strings.Contains(projectJourneyJSON(t, list), `"awaiting_review"`) {
		t.Fatal(list)
	}
	args["status"] = "completed"
	invoke("assignments.complete", args, true)
	mustRequestJSONStatus[ProjectWorkItemEnvelope](client, 200, "PATCH", work, `{"status":"done"}`)
}

func TestProjectWorkerRequiresExplicitPullDestination(t *testing.T) {
	h, handler := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	client := newAPITestClient(t, handler)
	project := mustRequestJSONStatus[ProjectResponse](client, 201, "POST", "/hecate/v1/projects", `{"name":"Defaults"}`).Data.ID
	base := "/hecate/v1/projects/" + project
	mustRequestJSONStatus[ProjectWorkRoleEnvelope](client, 201, "POST", base+"/roles", `{"id":"local","name":"Local"}`)
	mustRequestJSONStatus[ProjectWorkRoleEnvelope](client, 201, "POST", base+"/roles", `{"id":"external","name":"External","default_driver_kind":"mcp_pull"}`)
	mustRequestJSONStatus[ProjectWorkItemEnvelope](client, 201, "POST", base+"/work-items", `{"id":"work","title":"Check defaults"}`)
	path := base + "/work-items/work/assignments"
	if err := h.withCairnlineEmbeddedService(t.Context(), func(s *cairnline.Service) error {
		_, err := s.CreateRole(t.Context(), cairnline.Role{ProjectID: project, ID: "portable", Name: "Portable"})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	portable := mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 201, "POST", path, `{"role_id":"portable"}`).Data
	if portable.DriverKind != projectwork.AssignmentDriverHecateTask {
		t.Fatal(portable)
	}
	mustRequestJSONStatus[ProjectWorkRoleEnvelope](client, 200, "PATCH", base+"/roles/portable", `{"description":"Edited"}`)
	local := mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 201, "POST", path, `{"role_id":"local"}`).Data
	external := mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 201, "POST", path, `{"role_id":"external"}`).Data
	if local.DriverKind != projectwork.AssignmentDriverHecateTask || external.DriverKind != projectwork.AssignmentDriverMCPPull {
		t.Fatalf("assignment destinations: local=%q external=%q", local.DriverKind, external.DriverKind)
	}
	req := httptest.NewRequest(http.MethodPost, base+"/workers/ada/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"assignments.next","arguments":{}}}`))
	req.RemoteAddr = "127.0.0.1:1234"
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	var response struct {
		Data struct {
			Result struct {
				StructuredContent struct{ Items []cairnline.Assignment }
			}
		}
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if items := response.Data.Result.StructuredContent.Items; rec.Code != http.StatusOK || len(items) != 1 || items[0].ID != external.ID {
		t.Fatalf("unexpected worker queue: %d %s", rec.Code, rec.Body.String())
	}
}

func TestProjectWorkerLocalOnly(t *testing.T) {
	_, handler := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	for _, remote := range []string{"192.0.2.1:1234", "127.0.0.1:1234"} {
		req := httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/p/workers/w/mcp", strings.NewReader(`{"jsonrpc":"2.0","method":"tools/list","id":1}`))
		req.RemoteAddr = remote
		if strings.HasPrefix(remote, "127.") {
			req.Header.Set("X-Forwarded-For", "192.0.2.1")
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != 403 {
			t.Fatalf("worker admitted %s: %d", remote, rec.Code)
		}
	}
}

// Hold the first PATCH at the runtime lookup just after it read the portable
// destination. A competing destination edit must not enter that window.
type pausedAssignmentRuntime struct {
	projectruntime.Store
	once            sync.Once
	entered, resume chan struct{}
}

func (s *pausedAssignmentRuntime) Get(ctx context.Context, project, assignment string) (projectruntime.AssignmentRuntime, bool, error) {
	s.once.Do(func() { close(s.entered); <-s.resume })
	return s.Store.Get(ctx, project, assignment)
}

func TestProjectWorkerDestinationAndLifecycleAreSerialized(t *testing.T) {
	h, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	client := newAPITestClient(t, server)
	project := mustRequestJSONStatus[ProjectResponse](client, 201, "POST", "/hecate/v1/projects", `{"name":"Concurrency"}`).Data.ID
	base := "/hecate/v1/projects/" + project
	mustRequestJSONStatus[ProjectWorkRoleEnvelope](client, 201, "POST", base+"/roles", `{"id":"local","name":"Local"}`)
	mustRequestJSONStatus[ProjectWorkItemEnvelope](client, 201, "POST", base+"/work-items", `{"id":"work","title":"Race"}`)
	path := base + "/work-items/work/assignments"
	mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 201, "POST", path, `{"id":"a","role_id":"local"}`)
	ctx, release, err := h.projectMutationGate.begin(t.Context(), project)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	pause := &pausedAssignmentRuntime{Store: h.projectRuntime, entered: make(chan struct{}), resume: make(chan struct{})}
	h.projectRuntime = pause
	running := projectwork.AssignmentStatusRunning
	done := make(chan error, 1)
	go func() {
		_, err := h.updateProjectWorkAssignmentWithCairnlineAuthority(ctx, project, "work", "a", projectworkapp.UpdateAssignmentCommand{Status: &running})
		done <- err
	}()
	select {
	case <-pause.entered:
	case err := <-done:
		t.Fatalf("PATCH skipped lookup: %v", err)
	}
	lock := h.projectMutationGate.assignmentLock(project)
	if lock.TryLock() {
		lock.Unlock()
		t.Error("destination not protected during host lifecycle change")
	}
	close(pause.resume)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	mustRequestJSONStatus[projectWorkErrorResponse](client, 409, "PATCH", path+"/a", `{"driver_kind":"mcp_pull"}`)
}

func TestProjectWorkerReusedIDRejectsLateHostWriteAndRelease(t *testing.T) {
	h, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	client := newAPITestClient(t, server)
	project := mustRequestJSONStatus[ProjectResponse](client, 201, "POST", "/hecate/v1/projects", `{"name":"Reused assignment"}`).Data.ID
	base := "/hecate/v1/projects/" + project
	mustRequestJSONStatus[ProjectWorkRoleEnvelope](client, 201, "POST", base+"/roles", `{"id":"local","name":"Local"}`)
	mustRequestJSONStatus[ProjectWorkItemEnvelope](client, 201, "POST", base+"/work-items", `{"id":"work","title":"Dispatch"}`)
	path := base + "/work-items/work/assignments"
	mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 201, "POST", path, `{"id":"a","role_id":"local"}`)
	ctx := t.Context()
	var stale projectwork.Assignment
	var leased cairnline.Assignment
	if err := h.withCairnlineEmbeddedService(ctx, func(s *cairnline.Service) error {
		a, err := s.ClaimAssignment(ctx, project, "a", "hecate")
		if err != nil {
			return err
		}
		stale = projectWorkAssignmentFromCairnline(a)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	mustRequestJSONStatus[projectWorkErrorResponse](client, 409, "DELETE", path+"/a", "")
	// Simulate a different embedding reusing the ID while dispatch is in flight.
	if err := h.withCairnlineEmbeddedService(ctx, func(s *cairnline.Service) error {
		if err := s.DeleteAssignment(ctx, project, "a"); err != nil {
			return err
		}
		if _, err := s.CreateAssignment(ctx, cairnline.Assignment{ID: "a", ProjectID: project, WorkItemID: "work", RoleID: "local", ExecutionMode: cairnline.ExecutionMCPPull}); err != nil {
			return err
		}
		var err error
		leased, err = s.ClaimAssignmentWithLease(ctx, project, "a", "hecate")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	stale.Status = projectwork.AssignmentStatusRunning
	stale.ExecutionRef = projectwork.AssignmentExecutionRef{Kind: projectwork.AssignmentExecutionKindTaskRun, TaskID: "old-task"}
	if _, err := h.persistStrictEmbeddedCairnlineAssignmentRuntime(ctx, stale); !errors.Is(err, cairnline.ErrConflict) {
		t.Fatalf("late dispatch: %v", err)
	}
	if err := h.releaseStrictEmbeddedCairnlineAssignmentClaim(ctx, stale); err != nil {
		t.Fatal(err)
	}
	h.releaseProjectAssignmentStartInCairnlineAuthority(ctx, stale, "hecate")
	got := getMirroredCairnlineAssignmentForTest(t, h, project, "a")
	if got.Status != cairnline.AssignmentClaimed || got.Claim == nil || got.Claim.ID != leased.Claim.ID || !got.ExecutionRef.Empty() || !got.UpdatedAt.Equal(leased.UpdatedAt) {
		t.Fatalf("late host write affected new worker: %+v", got)
	}
}

func TestProjectWorkerStaleStartCannotClaimReusedID(t *testing.T) {
	h, _ := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	const project = "p"
	ctx := t.Context()
	seedCairnlineOnlyProjectWorkGraphForTest(t, h, cairnline.Project{ID: project, Name: "Reuse"},
		[]cairnline.Role{{ID: "r", ProjectID: project, Name: "Role"}},
		[]cairnline.WorkItem{{ID: "w", ProjectID: project, Title: "Dispatch", Status: cairnline.WorkStatusReady, Priority: cairnline.PriorityNormal}},
		nil)
	for _, mode := range []string{cairnline.ExecutionExternalAdapter, cairnline.ExecutionManual} {
		t.Run(mode, func(t *testing.T) {
			input := cairnline.Assignment{ID: mode, ProjectID: project, WorkItemID: "w", RoleID: "r", ExecutionMode: mode}
			var stale projectwork.Assignment
			if err := h.withCairnlineEmbeddedService(ctx, func(s *cairnline.Service) error {
				a, err := s.CreateAssignment(ctx, input)
				if err != nil {
					return err
				}
				stale = projectWorkAssignmentFromCairnline(a)
				return s.DeleteAssignment(ctx, project, input.ID)
			}); err != nil {
				t.Fatal(err)
			}
			claim := func() error {
				if mode == cairnline.ExecutionManual {
					_, err := h.startManualProjectAssignmentWithCairnlineAuthority(ctx, projects.Project{ID: project}, stale, nil)
					return err
				}
				_, err := h.claimStrictEmbeddedCairnlineAssignment(ctx, stale, nil)
				return err
			}
			if err := claim(); err == nil {
				t.Fatal("deleted assignment was revived by an old start")
			}
			if err := h.withCairnlineEmbeddedService(ctx, func(s *cairnline.Service) error {
				_, err := s.CreateAssignment(ctx, input)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			if err := claim(); !errors.Is(err, projectworkapp.ErrAssignmentStartConflict) {
				t.Fatalf("old launch claimed a new assignment: %v", err)
			}
			if a := getMirroredCairnlineAssignmentForTest(t, h, project, input.ID); a.Status != cairnline.AssignmentQueued || a.ClaimedBy != "" {
				t.Fatalf("new assignment changed: %+v", a)
			}
		})
	}
}

type checkedAssignmentRuntime struct {
	projectruntime.Store
	beforeUpsert func()
}

func (s checkedAssignmentRuntime) Upsert(ctx context.Context, runtime projectruntime.AssignmentRuntime) (projectruntime.AssignmentRuntime, error) {
	s.beforeUpsert()
	return s.Store.Upsert(ctx, runtime)
}

func TestProjectWorkerPublicationExcludesDeletion(t *testing.T) {
	h, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	client := newAPITestClient(t, server)
	project := mustRequestJSONStatus[ProjectResponse](client, 201, "POST", "/hecate/v1/projects", `{"name":"Publication"}`).Data.ID
	base := "/hecate/v1/projects/" + project
	mustRequestJSONStatus[ProjectWorkRoleEnvelope](client, 201, "POST", base+"/roles", `{"id":"local","name":"Local"}`)
	mustRequestJSONStatus[ProjectWorkItemEnvelope](client, 201, "POST", base+"/work-items", `{"id":"work","title":"Dispatch"}`)
	path := base + "/work-items/work/assignments"
	mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 201, "POST", path, `{"id":"a","role_id":"local"}`)
	ctx, release, err := h.projectMutationGate.begin(t.Context(), project)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	current := getMirroredCairnlineAssignmentForTest(t, h, project, "a")
	claimed, err := h.claimStrictEmbeddedCairnlineAssignment(ctx, projectWorkAssignmentFromCairnline(current), nil)
	if err != nil {
		t.Fatal(err)
	}
	claimed.Status = projectwork.AssignmentStatusRunning
	claimed.ExecutionRef = projectwork.AssignmentExecutionRef{Kind: projectwork.AssignmentExecutionKindTaskRun, TaskID: "old-task", RunID: "old-run"}
	checked := false
	store := h.projectRuntime
	h.projectRuntime = checkedAssignmentRuntime{Store: store, beforeUpsert: func() {
		checked = true
		lock := h.projectMutationGate.assignmentLock(project)
		if lock.TryLock() {
			lock.Unlock()
			t.Error("DELETE can interleave between the portable transition and runtime write")
		}
	}}
	if _, err := h.persistStrictEmbeddedCairnlineAssignmentRuntime(ctx, claimed); err != nil {
		t.Fatal(err)
	}
	if !checked {
		t.Fatal("missing runtime write")
	}
	h.projectRuntime = store
	client.mustRequestStatus(204, "DELETE", path+"/a", "")
	mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](client, 201, "POST", path, `{"id":"a","role_id":"local","driver_kind":"mcp_pull"}`)
	if _, err := store.Upsert(ctx, projectruntime.AssignmentRuntime{ProjectID: project, AssignmentID: "a", ContextPacket: []byte("obsolete local payload")}); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := h.contextPacketForStrictEmbeddedCairnlineRuntimeAssignment(ctx, project, "work", "a"); err != nil || ok {
		t.Fatalf("worker read local runtime context: %t %v", ok, err)
	}
}
