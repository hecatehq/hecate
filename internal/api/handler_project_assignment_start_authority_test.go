package api

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/hecatehq/cairnline"
	"github.com/hecatehq/hecate/internal/projectwork"
)

func TestProjectWorkAPI_AssignmentStartUsesPortableSkillSnapshot(t *testing.T) {
	t.Parallel()
	const projectID = "proj_start_skill_snapshot"
	handler, server := newProjectWorkCairnlineAssignmentAuthorityTestServer(t)
	seedCairnlineOnlyProjectWorkGraphForTest(t, handler, cairnline.Project{
		ID:   projectID,
		Name: "Assignment skill snapshot",
	}, []cairnline.Role{{
		ID:                   "operator",
		ProjectID:            projectID,
		Name:                 "Operator",
		DefaultExecutionMode: cairnline.ExecutionManual,
		DefaultSkillIDs:      []string{"current-role-skill", "reordered-role-skill"},
	}}, []cairnline.WorkItem{{
		ID:        "work_snapshot",
		ProjectID: projectID,
		Title:     "Start snapshotted work",
		Status:    cairnline.WorkStatusReady,
		Priority:  cairnline.PriorityNormal,
	}}, []cairnline.Assignment{
		{
			ID:            "asgn_manual_snapshot",
			ProjectID:     projectID,
			WorkItemID:    "work_snapshot",
			RoleID:        "operator",
			ExecutionMode: cairnline.ExecutionManual,
			DesiredAgent: cairnline.DesiredAgent{
				Kind:     "human",
				SkillIDs: []string{"assignment-snapshot-skill"},
			},
		},
		{
			ID:            "asgn_task_snapshot",
			ProjectID:     projectID,
			WorkItemID:    "work_snapshot",
			RoleID:        "operator",
			ExecutionMode: cairnline.ExecutionOrchestrated,
			DesiredAgent: cairnline.DesiredAgent{
				Kind:     "hecate",
				SkillIDs: []string{"assignment-snapshot-skill"},
			},
		},
	})
	handler.config.Projects.CairnlineReadSource = "embedded"
	handler.projects = nil

	client := newAPITestClient(t, server)
	started := mustRequestJSONStatus[ProjectWorkAssignmentEnvelope](
		client,
		http.StatusOK,
		http.MethodPost,
		"/hecate/v1/projects/"+projectID+"/work-items/work_snapshot/assignments/asgn_manual_snapshot/start",
		projectJourneyJSON(t, map[string]any{"driver_kind": projectwork.AssignmentDriverManual}),
	)
	if started.Data.Status != projectwork.AssignmentStatusRunning {
		t.Fatalf("manual assignment start = %+v, want running after role skill change", started.Data)
	}

	inputs, err := handler.cairnlineProjectAssignmentLaunchInputs(
		t.Context(),
		projectID,
		"work_snapshot",
		"asgn_task_snapshot",
	)
	if err != nil {
		t.Fatalf("load task assignment launch inputs: %v", err)
	}
	if len(inputs.Role.SkillIDs) != 1 || inputs.Role.SkillIDs[0] != "assignment-snapshot-skill" {
		t.Fatalf("launch role skills = %+v, want portable assignment snapshot", inputs.Role.SkillIDs)
	}

	portableTask := getMirroredCairnlineAssignmentForTest(t, handler, projectID, "asgn_task_snapshot")
	expected := portableTask.Coordination()
	claimed, err := handler.claimStrictEmbeddedCairnlineAssignment(
		t.Context(),
		projectWorkAssignmentFromCairnline(portableTask),
		&expected,
	)
	if err != nil {
		t.Fatalf("claim strict task assignment with snapshotted skills: %v", err)
	}
	if claimed.Status != projectwork.AssignmentStatusQueued {
		t.Fatalf("strict claimed assignment = %+v, want queued facade state", claimed)
	}
	claimedPortable := getMirroredCairnlineAssignmentForTest(t, handler, projectID, "asgn_task_snapshot")
	if claimedPortable.Status != cairnline.AssignmentClaimed || len(claimedPortable.DesiredAgent.SkillIDs) != 1 || claimedPortable.DesiredAgent.SkillIDs[0] != "assignment-snapshot-skill" {
		t.Fatalf("strict portable claim = %+v, want original assignment skill snapshot", claimedPortable)
	}
}

type cancelAfterHostPreparation struct {
	cairnline.Store
	cancel context.CancelFunc
}

func (s cancelAfterHostPreparation) PrepareAssignment(ctx context.Context, project, id string, prep cairnline.AssignmentPreparation, now func() time.Time) (cairnline.Assignment, error) {
	a, err := s.Store.PrepareAssignment(ctx, project, id, prep, now)
	if err == nil {
		s.cancel()
	}
	return a, err
}

func TestProjectWorkerCancelledExternalStartReleasesPreparedRevision(t *testing.T) {
	ctx := t.Context()
	store, err := cairnline.OpenSQLiteStore(ctx, filepath.Join(t.TempDir(), "claims.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	start, cancel := context.WithCancel(ctx)
	defer cancel()
	s := cairnline.NewService(cancelAfterHostPreparation{Store: store, cancel: cancel})
	if _, err := s.CreateProject(ctx, cairnline.Project{ID: "p", Name: "Dispatch"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateRole(ctx, cairnline.Role{ProjectID: "p", ID: "r", Name: "Reviewer"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateWorkItem(ctx, cairnline.WorkItem{ProjectID: "p", ID: "w", Title: "Review"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateAssignment(ctx, cairnline.Assignment{ProjectID: "p", WorkItemID: "w", RoleID: "r", ID: "a", ExecutionMode: cairnline.ExecutionExternalAdapter}); err != nil {
		t.Fatal(err)
	}
	claimed, err := s.ClaimAssignment(ctx, "p", "a", projectAssignmentStartClaimedByExternalAdapter)
	if err != nil {
		t.Fatal(err)
	}
	running := projectWorkAssignmentFromCairnline(claimed)
	running.Status = projectwork.AssignmentStatusRunning
	running.ExecutionRef = projectwork.AssignmentExecutionRef{Kind: projectwork.AssignmentExecutionKindChatSession, ChatSessionID: "cancelled-session", ContextSnapshotID: "packet"}
	h := new(Handler)
	if _, err := h.writeStrictEmbeddedCairnlineAssignmentRuntime(start, s, "test_cancel", running); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation after preparation, got %v", err)
	}
	a, err := s.GetAssignment(ctx, "p", "a")
	if err != nil || a.Status != cairnline.AssignmentQueued || a.ClaimedBy != "" || !a.ExecutionRef.Empty() || a.ContextSnapshotID != "" {
		t.Fatalf("abandoned external preparation: %+v, %v", a, err)
	}
}
