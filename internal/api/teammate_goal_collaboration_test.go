package api

import (
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func TestTeammateGoal_CollaborationRespectsHelperApproval(t *testing.T) {
	f := newGoalFixture(t, 0)
	const objective, guidance, brief = "Check the release.", "Include the migration.", "Inspect the changelog."
	f.provider.responses = []*types.ChatResponse{
		goalProgressCall(t, "completed", "Private draft."),
		delegateCall(t, f.worker.ID, brief),
		delegationListCall(),
		delegationAnswer("Missing migration notes." + strings.Repeat("x", 4096) + "Oversized tail."),
		goalProgressCall(t, "completed", "Verified and updated."),
	}
	f.send(f.payload("start", objective, nil))
	first := f.wait("review")
	body := f.payload("revise", guidance, first.Goal)
	body["delegation_targets"] = []map[string]string{f.target}
	f.send(body)
	defer func() {
		if t.Failed() {
			performRequest(t, f.handler, "POST", f.path+"/cancel", "{}")
		}
	}()
	waiting := f.wait("awaiting_approval")
	if waiting.Goal.ID != first.Goal.ID || waiting.Goal.Report != first.Goal.Report || waiting.Goal.Steps != 3 ||
		len(waiting.Messages) != 5 || f.provider.CallCount() != 3 {
		t.Fatal("the helper must pause at its own gate without replacing the prior checkpoint")
	}
	requireProjectChatTeammate(t, waiting.Goal.Teammate, f.projectID, f.lead)
	worker := waiting.Messages[4]
	if worker.Teammate == nil || worker.Teammate.ID != f.worker.ID || worker.Teammate.ExecutionRevision != f.worker.ExecutionRevision ||
		worker.TaskID != waiting.TaskID || worker.RunID != waiting.LatestRunID || worker.TurnID != waiting.Goal.TurnID {
		t.Fatal("approval lost its helper, work policy or task attribution")
	}
	req := f.provider.LastRequest()
	prompt := projectJourneyJSON(t, req.Messages)
	if offersDelegation(req) || offersGoalProgress(req) || !strings.Contains(prompt, objective) || !strings.Contains(prompt, guidance) ||
		!strings.Contains(prompt, brief) || !strings.Contains(prompt, "Compare the release manifests.") || strings.Contains(prompt, first.Goal.Report) {
		t.Fatal("helper must receive the goal, current guidance, brief and its own policy, not the owner's checkpoint or controls")
	}
	rows := readProfileActivity(f, f.projectID)
	owner, helper := rows[f.lead.TeammateID], rows[f.worker.ID]
	if len(owner.Goals) != 1 || owner.Goals[0].Status != "awaiting_approval" || owner.Goals[0].LaunchSteps != 2 ||
		helper.Status != "awaiting_approval" || len(helper.Goals) != 0 {
		t.Fatalf("helper approval must not transfer goal ownership: owner=%+v helper=%+v", owner, helper)
	}
	f.mustRequestStatus(409, "POST", f.path+"/goal/accept", goalAcceptanceBody(t, waiting.Goal))
	path := "/hecate/v1/tasks/" + worker.TaskID + "/approvals"
	approvals := mustRequestJSON[TaskApprovalsResponse](f.apiTestClient, "GET", path, "").Data
	if len(approvals) != 1 || approvals[0].RunID != worker.RunID || approvals[0].Status != "pending" {
		t.Fatal("missing pending approval on helper task")
	}
	f.mustRequestStatus(200, "POST", path+"/"+approvals[0].ID+"/resolve", `{"decision":"approve"}`)
	done := f.wait("review")
	if done.Goal.Report != "Verified and updated." || done.Goal.Steps != 4 || done.TurnsUsed != 2 ||
		len(done.Messages) != 6 || done.Messages[4].RunID != worker.RunID || f.provider.CallCount() != 5 {
		t.Fatal("approval must resume the same helper and return to the owner for review")
	}
	lead, last := done.Messages[3], done.Messages[5]
	requireProjectChatTeammate(t, lead.Teammate, f.projectID, f.lead)
	requireProjectChatTeammate(t, last.Teammate, f.projectID, f.lead)
	if lead.TurnID != worker.TurnID || last.TurnID != worker.TurnID || last.TaskID != done.TaskID ||
		last.TaskID == worker.TaskID || last.TaskID == lead.TaskID || lead.TaskID == worker.TaskID ||
		first.Workspace == "" || lead.Workspace != first.Workspace || worker.Workspace != first.Workspace || last.Workspace != first.Workspace {
		t.Fatal("each step needs a separate task in one shared managed workspace and turn")
	}
	final := f.provider.LastRequest()
	prompt = projectJourneyJSON(t, final.Messages)
	if offersDelegation(final) || !offersGoalProgress(final) || !strings.Contains(prompt, "Missing migration notes.") ||
		strings.Contains(prompt, "Oversized tail.") || strings.Contains(prompt, "Compare the release manifests.") {
		t.Fatal("returning owner should receive a bounded helper report, not another delegation or helper instructions")
	}
	saved := mustRequestJSON[goalReviewEnvelope](f.apiTestClient, "POST", f.path+"/goal/accept", goalAcceptanceBody(t, done.Goal)).Data.Reviews
	if len(saved) != 2 || saved[0].Action != "changes_requested" || saved[1].MessageID != last.ID || saved[1].Action != "accepted" {
		t.Fatal("acceptance should reference only the owner's final report")
	}
}

func TestTeammateGoal_CollaborationSharesOneLaunchLimit(t *testing.T) {
	var h *Handler
	var f goalFixture
	f.delegationFixture = newDelegationFixture(t, 1, func(handler *Handler) {
		h, f.live = handler, handler.agentChatLive
	})
	release := sync.OnceFunc(func() { close(f.provider.release) })
	defer release()
	f.provider.responses = append(f.provider.responses,
		goalProgressCall(t, "continue", "Owner needs to check one more file."),
		goalProgressCall(t, "completed", "Verified."),
	)
	other := addAssignmentTeammate(t, f.apiTestClient, "/hecate/v1/projects/"+f.projectID, "", "Apollo")
	alternative := map[string]string{"teammate_id": other.TeammateID, "expected_membership_revision": other.MembershipRevision}
	body := f.payload("launch", "Prepare release notes.", nil)
	body["delegation_targets"] = []map[string]string{alternative, f.target}
	f.send(body)
	awaitSignal(t, f.provider.started, "goal owner did not start")
	if req := f.provider.LastRequest(); !offersGoalProgress(req) || !offersDelegation(req) {
		t.Fatal("owner must be able to report progress or ask for help on the first step")
	}
	path := f.path + "/messages"
	replay := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", path, projectJourneyJSON(t, body))
	if replay.MessageRequest == nil || !replay.MessageRequest.Replay || f.provider.CallCount() != 1 {
		t.Fatal("same-key replay should not restart a collaborative goal")
	}
	body["delegation_targets"] = []map[string]string{f.target}
	conflict := f.mustRequestStatus(409, "POST", path, projectJourneyJSON(t, body))
	if !strings.Contains(conflict.Body.String(), errCodeClientRequestConflict) {
		t.Fatal("changing the approved helpers must invalidate the request fingerprint")
	}
	release()
	s := f.wait("paused")
	if s.Goal.Steps != 3 || len(s.Messages) != 4 || f.provider.CallCount() != 3 || s.Goal.Report != "Owner needs to check one more file." {
		t.Fatal("helper must count toward the three-task launch limit")
	}
	var pin types.ProviderInstanceIdentity
	for i, role := range []types.GoalRole{types.GoalRoleLead, types.GoalRoleHelper, ""} {
		m := s.Messages[i+1]
		if i > 0 {
			task, ok, err := h.taskStore.GetTask(t.Context(), m.TaskID)
			if err != nil || !ok || task.WorkspaceSystemPromptPolicy != types.WorkspaceSystemPromptExclude {
				t.Fatalf("step %d trusted a colleague's workspace instructions", i+1)
			}
		}
		run, found, err := h.taskStore.GetRun(t.Context(), m.TaskID, m.RunID)
		var targets [2]string
		if i == 0 {
			pin = run.GoalProviderInstance
			targets = [2]string{other.TeammateID, f.worker.ID}
		}
		if err != nil || !found || !pin.Valid() || run.GoalProviderInstance != pin ||
			run.DelegationProviderInstance != (types.ProviderInstanceIdentity{}) || run.GoalRole != role || run.DelegationTargets != targets {
			t.Fatalf("step %d lost the route or gained authority: %v", i+1, err)
		}
	}
	f.send(f.payload("next", "Finish the release.", s.Goal))
	done := f.wait("review")
	req := f.provider.LastRequest()
	if done.Goal.Steps != 4 || offersDelegation(req) || strings.Contains(projectJourneyJSON(t, req.Messages), "Missing migration notes.") {
		t.Fatal("a new launch inherited helper authority or a private helper report")
	}
}

func TestTeammateGoal_CollaborationOwnerCanWorkAlone(t *testing.T) {
	f := newGoalFixture(t, 0,
		goalProgressCall(t, "continue", "Checking the draft."),
		goalProgressCall(t, "completed", "Verified."),
	)
	body := f.payload("launch", "Check the release.", nil)
	body["delegation_targets"] = []map[string]string{f.target}
	f.send(body)
	s := f.wait("review")
	if s.Goal.Steps != 2 || f.provider.CallCount() != 2 || offersDelegation(f.provider.LastRequest()) {
		t.Fatal("an owner checkpoint should close the helper window for the rest of the launch")
	}
}

func TestTeammateGoal_CollaborationRechecksRosterAtEachHandoff(t *testing.T) {
	for _, tc := range []struct {
		name string
		step int
	}{
		{"before helper", 1},
		{"before owner returns", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var f goalFixture
			var handler *Handler
			f.delegationFixture = newDelegationFixture(t, tc.step, func(h *Handler) {
				handler = h
				f.live = h.agentChatLive
			})
			f.provider.responses = []*types.ChatResponse{delegateCall(t, f.worker.ID, "Inspect."), delegationAnswer("Done.")}
			release := sync.OnceFunc(func() { close(f.provider.release) })
			defer release()
			// Even an unused choice is part of the frozen roster. Changing
			// it cannot interrupt a running task but must fence the next.
			project := "/hecate/v1/projects/" + f.projectID
			other := addAssignmentTeammate(t, f.apiTestClient, project, "", "Apollo")
			body := f.payload("launch", "Check the release.", nil)
			body["delegation_targets"] = []map[string]string{
				f.target, {"teammate_id": other.TeammateID, "expected_membership_revision": other.MembershipRevision},
			}
			f.send(body)
			awaitSignal(t, f.provider.started, "goal did not reach provider")
			member := project + "/roster/" + other.TeammateID
			f.mustRequestStatus(200, "DELETE", member, "")
			f.mustRequestStatus(200, "PUT", member, "{}")
			release()
			s := f.wait("failed")
			if s.Goal.Steps != tc.step || s.Goal.Report != "" || f.provider.CallCount() != tc.step {
				t.Fatal("a new membership inherited the prior launch or promoted a helper's answer")
			}
			handler.closeIdleChatSessions(t.Context(), time.Hour, time.Now().Add(2*time.Hour))
			idle := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "GET", f.path, "").Data
			if idle.Status != "cancelled" || idle.Goal == nil || idle.Goal.Status != "failed" {
				t.Fatal("closing an idle session overwrote the handoff failure")
			}
		})
	}
}
