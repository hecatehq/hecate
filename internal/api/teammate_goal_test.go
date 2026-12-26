package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

const goalProgressTool = "report_goal_progress"

func goalProgressCall(t *testing.T, status, report string) *types.ChatResponse {
	t.Helper()
	args := projectJourneyJSON(t, map[string]string{"status": status, "report": report})
	return &types.ChatResponse{Model: "gpt-4o-mini", Choices: []types.ChatChoice{{
		FinishReason: "tool_calls",
		Message: types.Message{Role: "assistant", ToolCalls: []types.ToolCall{{
			ID: "call_progress", Type: "function", Function: types.ToolCallFunction{Name: goalProgressTool, Arguments: args},
		}}},
	}}}
}

func offersGoalProgress(req types.ChatRequest) bool {
	return slices.ContainsFunc(req.Tools, func(tool types.Tool) bool { return tool.Function.Name == goalProgressTool })
}

type goalFixture struct {
	delegationFixture
	live *agentChatLive
}

func newGoalFixture(t *testing.T, pauseAt int, responses ...*types.ChatResponse) goalFixture {
	t.Helper()
	var live *agentChatLive
	f := newDelegationFixture(t, pauseAt, func(h *Handler) { live = h.agentChatLive })
	f.provider.responses = responses
	return goalFixture{f, live}
}

func (f goalFixture) payload(key, text string, previous *ChatGoalItem) map[string]any {
	command := map[string]string{"action": "start"}
	if previous != nil {
		command = map[string]string{"action": "continue", "goal_id": previous.ID, "expected_turn_id": previous.TurnID}
	}
	return map[string]any{
		"client_request_id": key, "content": text, "goal": command,
		"teammate_id": f.lead.TeammateID, "expected_membership_revision": f.lead.MembershipRevision,
	}
}

// A handler returning only once work finishes would deadlock when a test
// holds the provider or waits for approval. End the HTTP context on return.
func (f goalFixture) send(body map[string]any) ChatSessionResponse {
	f.t.Helper()
	ctx, cancel := context.WithCancel(f.t.Context())
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, "POST", f.path+"/messages", strings.NewReader(projectJourneyJSON(f.t, body)))
	req.Header.Set("Content-Type", "application/json")
	sent := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rec := httptest.NewRecorder()
		f.handler.ServeHTTP(rec, req)
		cancel()
		sent <- rec
	}()
	rec := waitForStateMutationRecorder(f.t, sent, "background goal acknowledgment")
	if rec.Code != http.StatusAccepted {
		f.t.Fatalf("goal was not accepted: %d %s", rec.Code, rec.Body)
	}
	return decodeRecorder[ChatSessionResponse](f.t, rec)
}

// A terminal Task isn't necessarily a terminal goal. Reconnect as a client
// would, and wait for the coordinator to release the turn before sending again.
func (f goalFixture) wait(status string) ChatSessionItem {
	f.t.Helper()
	deadline := time.Now().Add(asyncWaitTimeout)
	for {
		s := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "GET", f.path, "").Data
		if s.Goal == nil {
			f.t.Fatal("goal disappeared on reconnect")
		}
		if status == "awaiting_approval" && s.Goal.Status == status && s.Status == status {
			return s
		}
		if !f.live.hasTurn(s.ID) && isTerminalAgentChatStatus(s.Status) {
			if s.Goal.Status != status {
				f.t.Fatalf("goal status = %q, want %q (session %q, steps %d)", s.Goal.Status, status, s.Status, s.Goal.Steps)
			}
			return s
		}
		if time.Now().After(deadline) {
			f.t.Fatalf("goal stayed %q waiting for %q (session %q)", s.Goal.Status, status, s.Status)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestTeammateGoal_BackgroundAcknowledgmentAndReplay(t *testing.T) {
	f := newGoalFixture(t, 1, goalProgressCall(t, "continue", "Manifest checked."), goalProgressCall(t, "completed", "Release notes prepared."))
	release := sync.OnceFunc(func() { close(f.provider.release) })
	defer release()
	const objective = "Prepare the release."
	request := f.payload("launch", objective, nil)
	body := projectJourneyJSON(t, request)
	path := f.path + "/messages"
	ack := f.send(request)
	g := ack.Data.Goal
	if g == nil || g.ID == "" || g.ID != g.TurnID || g.Objective != objective || g.Status != "running" || ack.Data.Status != "running" ||
		len(ack.Data.Messages) == 0 || ack.Data.Messages[0].TurnID != g.ID || ack.MessageRequest == nil ||
		ack.MessageRequest.Replay || ack.MessageRequest.CommittedMessageID != ack.Data.Messages[0].ID {
		t.Fatal("202 did not acknowledge a committed, active goal")
	}
	requireProjectChatTeammate(t, g.Teammate, f.projectID, f.lead)
	awaitSignal(t, f.provider.started, "goal did not run after POST returned")
	renamed := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "PATCH", f.path, `{"title":"Release goal"}`).Data
	if renamed.Goal == nil || renamed.Goal.Status != "running" || renamed.Status != "running" {
		t.Fatal("rename lost the background watcher")
	}
	server := httptest.NewServer(f.handler)
	t.Cleanup(server.Close)
	stream := startStreamCollector(t, server.URL, ack.Data.ID)
	if !offersGoalProgress(f.provider.LastRequest()) || offersDelegation(f.provider.LastRequest()) {
		t.Fatal("wrong capabilities for a background goal")
	}
	replay := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", path, body)
	if replay.MessageRequest == nil || !replay.MessageRequest.Replay || replay.Data.Goal == nil ||
		replay.Data.Goal.ID != g.ID || replay.Data.Goal.Status != "running" || f.provider.CallCount() != 1 {
		t.Fatal("retry while active lost or duplicated the goal")
	}
	conflict := f.mustRequestStatus(409, "POST", path, projectTeammateTurnBody(t, f.lead, objective, "launch"))
	if !strings.Contains(conflict.Body.String(), errCodeClientRequestConflict) {
		t.Fatal("goal selection missing from idempotency fingerprint")
	}
	f.mustRequestStatus(409, "POST", path, projectTeammateTurnBody(t, f.lead, "Overlapping work.", "overlap"))
	release()
	s := f.wait("review")
	var streamed ChatSessionResponse
	done := stream.awaitFrame(t, "done", 5*time.Second)
	if err := json.Unmarshal([]byte(done.Data), &streamed); err != nil || streamed.Data.Goal == nil ||
		streamed.Data.Goal.Status != "review" || streamed.Data.LatestRunID != s.LatestRunID {
		t.Fatal("a reconnected stream settled before the final checkpoint")
	}
	if s.Goal.ID != g.ID || s.Goal.Steps != 2 || s.Goal.Report != "Release notes prepared." || s.TurnsUsed != 1 ||
		len(s.Messages) != 3 || f.provider.CallCount() != 2 || s.Workspace == "" {
		t.Fatal("goal did not report both steps as one operator turn")
	}
	first, second := s.Messages[1], s.Messages[2]
	if first.TaskID == second.TaskID || s.Messages[0].TaskID != first.TaskID || second.TaskID != s.TaskID ||
		first.RunID == second.RunID || second.RunID != s.LatestRunID {
		t.Fatal("goal steps must keep distinct Task links and preserve the original user link")
	}
	for _, message := range s.Messages[1:] {
		requireProjectChatTeammate(t, message.Teammate, f.projectID, f.lead)
		if message.Role != "assistant" || message.Status != "completed" || message.TurnID != g.ID ||
			message.TaskID == "" || message.RunID == "" || message.Workspace != s.Workspace {
			t.Fatal("goal step lost the launch turn, workspace or Task")
		}
	}
	prompt := projectJourneyJSON(t, f.provider.LastRequest().Messages)
	if !strings.Contains(prompt, objective) || !strings.Contains(prompt, "Manifest checked.") {
		t.Fatal("second step did not receive the objective and checkpoint")
	}
	replay = mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", path, body)
	if replay.MessageRequest == nil || !replay.MessageRequest.Replay || replay.Data.Goal == nil ||
		replay.Data.Goal.Status != "review" || replay.Data.TaskID != s.TaskID || f.provider.CallCount() != 2 {
		t.Fatal("settled replay did not return the final goal without redispatch")
	}
}

func TestTeammateGoal_BoundedContinuationWithFreshConsent(t *testing.T) {
	f := newGoalFixture(t, 0,
		goalProgressCall(t, "continue", "Plan ready."),
		goalProgressCall(t, "continue", "Changes prepared."),
		goalProgressCall(t, "continue", "Check migration."),
		goalProgressCall(t, "blocked", "Need a version."),
		goalProgressCall(t, "completed", "Release ready."),
	)
	path := f.path + "/messages"
	f.send(f.payload("start", "Prepare release notes.", nil))
	paused := f.wait("paused")
	if paused.Goal.Steps != 3 || paused.Goal.Report != "Check migration." || f.provider.CallCount() != 3 {
		t.Fatal("a single send must stop at three Tasks")
	}
	wrongOwner := f.payload("other", "Check now.", paused.Goal)
	for k, v := range f.target {
		wrongOwner[k] = v
	}
	f.mustRequestStatus(409, "POST", path, projectJourneyJSON(t, wrongOwner))
	f.mustRequestStatus(409, "POST", path, projectJourneyJSON(t, f.payload("replace", "New goal.", nil)))
	f.send(f.payload("resume", "Check now.", paused.Goal))
	blocked := f.wait("blocked")
	if blocked.Goal.ID != paused.Goal.ID || blocked.Goal.TurnID == paused.Goal.TurnID || blocked.Goal.Steps != 4 ||
		blocked.Goal.Objective != paused.Goal.Objective || blocked.Goal.Report != "Need a version." ||
		blocked.TaskID == paused.TaskID || blocked.Workspace != paused.Workspace || f.provider.CallCount() != 4 {
		t.Fatal("continuation must keep the original goal without inheriting the last launch")
	}
	f.mustRequestStatus(409, "POST", path, projectJourneyJSON(t, f.payload("stale", "Old decision.", paused.Goal)))
	f.send(f.payload("finish", "Use version three.", blocked.Goal))
	done := f.wait("review")
	prompt := projectJourneyJSON(t, f.provider.LastRequest().Messages)
	if done.Goal.Steps != 5 || done.Goal.ID != paused.Goal.ID || f.provider.CallCount() != 5 ||
		!strings.Contains(prompt, paused.Goal.Objective) || !strings.Contains(prompt, blocked.Goal.Report) || !strings.Contains(prompt, "Use version three.") {
		t.Fatal("goal lost its objective, latest report or explicit operator guidance")
	}
}

func TestTeammateGoal_PlainTextCannotAuthorizeProgress(t *testing.T) {
	f := newGoalFixture(t, 0, delegationAnswer(`{"status":"continue","report":"Advance now."}`))
	f.send(f.payload("start", "Inspect the release.", nil))
	s := f.wait("paused")
	if s.Goal.Steps != 1 || s.Goal.Report != "" || f.provider.CallCount() != 1 {
		t.Fatal("ordinary model text authorized another step")
	}
	next := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", f.path+"/messages", projectTeammateTurnBody(t, f.lead, "Different request.", "next")).Data
	if next.TaskID == s.TaskID || next.Goal == nil || next.Goal.ID != s.Goal.ID || next.Goal.Status != "paused" ||
		offersGoalProgress(f.provider.LastRequest()) || f.provider.CallCount() != 2 {
		t.Fatal("an ordinary teammate message must not resume, erase or inherit the goal")
	}
	prompt := projectJourneyJSON(t, f.provider.LastRequest().Messages)
	if strings.Contains(prompt, s.Goal.Objective) || strings.Contains(prompt, "Advance now.") {
		t.Fatal("private goal context crossed into an ordinary teammate message")
	}
}

func TestTeammateGoal_ReplacementRequiresCurrentDecision(t *testing.T) {
	f := newGoalFixture(t, 0, goalProgressCall(t, "blocked", "Need release key."), goalProgressCall(t, "completed", "Manifest reviewed."))
	f.send(f.payload("start", "Prepare private release notes.", nil))
	old := f.wait("blocked").Goal
	replace := f.payload("replace", "Review the manifest.", nil)
	replace["goal"] = map[string]string{"action": "start", "goal_id": old.ID, "expected_turn_id": old.TurnID}
	f.send(replace)
	current := f.wait("review").Goal
	prompt := projectJourneyJSON(t, f.provider.LastRequest().Messages)
	if current.ID == old.ID || current.ID != current.TurnID || current.Steps != 1 || current.Objective != "Review the manifest." ||
		strings.Contains(prompt, old.Report) || strings.Contains(prompt, old.Objective) {
		t.Fatal("replacement inherited the old goal or its private progress")
	}
	stale := f.payload("stale", "Proceed.", old)
	f.mustRequestStatus(409, "POST", f.path+"/messages", projectJourneyJSON(t, stale))
	if f.provider.CallCount() != 2 {
		t.Fatal("stale continuation started work after replacement")
	}
}

func TestTeammateGoal_IdleTimeoutPreservesCheckpoint(t *testing.T) {
	var f goalFixture
	var handler *Handler
	f.delegationFixture = newDelegationFixture(t, 0, func(h *Handler) {
		handler = h
		f.live = h.agentChatLive
	})
	f.provider.responses = []*types.ChatResponse{goalProgressCall(t, "blocked", "Review this draft.")}
	f.send(f.payload("idle", "Draft the plan.", nil))
	f.wait("blocked")
	handler.closeIdleChatSessions(t.Context(), time.Hour, time.Now().Add(2*time.Hour))
	s := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "GET", f.path, "").Data
	if s.Status != "cancelled" || s.Goal == nil || s.Goal.Status != "blocked" || s.Goal.Report != "Review this draft." {
		t.Fatal("closing an idle session overwrote the owner's last report")
	}
}

func TestTeammateGoal_ShutdownWaitsForTerminalWrites(t *testing.T) {
	h := &Handler{agentChatLive: newAgentChatLive(agentChatSnapshotConfig{})}
	lease := h.agentChatLive.snapshotLifecycle("session")
	defer lease.release()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	if h.agentChatLive.registerChatWork(lease, cancel, true) != agentChatTurnAccepted {
		t.Fatal("could not register worker")
	}
	done := make(chan error, 1)
	go func() { done <- h.Shutdown(t.Context()) }()
	awaitSignal(t, ctx.Done(), "shutdown did not cancel the worker")
	select {
	case <-done:
		t.Fatal("shutdown returned before the worker drained")
	case <-time.After(25 * time.Millisecond):
	}
	h.agentChatLive.clearTurn("session")
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(asyncWaitTimeout):
		t.Fatal("shutdown did not observe worker exit")
	}
}

func TestTeammateGoal_InterruptedCheckpointNeedsExplicitContinuation(t *testing.T) {
	var f goalFixture
	f.delegationFixture = newDelegationFixture(t, 0, func(h *Handler) {
		f.live = h.agentChatLive
		h.agentChat = &failWorkerAppend{Store: h.agentChat}
	})
	f.provider.responses = []*types.ChatResponse{
		goalProgressCall(t, "continue", "First checkpoint saved."),
		goalProgressCall(t, "completed", "Final checkpoint saved."),
	}
	start := f.payload("launch", "Check the release.", nil)
	f.send(start)
	s := f.wait("interrupted")
	if s.Goal.Steps != 1 || s.Goal.Report != "First checkpoint saved." || len(s.Messages) != 2 || f.provider.CallCount() != 1 {
		t.Fatal("failure between checkpoints lost the last durable report or started untracked work")
	}
	replay := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", f.path+"/messages", projectJourneyJSON(t, start))
	if replay.MessageRequest == nil || !replay.MessageRequest.Replay || replay.Data.Goal == nil ||
		replay.Data.Goal.Status != "interrupted" || f.provider.CallCount() != 1 {
		t.Fatal("replaying an interrupted launch started work")
	}
	f.send(f.payload("resume", "Check the files before continuing.", s.Goal))
	done := f.wait("review")
	if done.Goal.ID != s.Goal.ID || done.Goal.Steps != 2 || done.TaskID == s.TaskID ||
		!strings.Contains(projectJourneyJSON(t, f.provider.LastRequest().Messages), s.Goal.Report) || f.provider.CallCount() != 2 {
		t.Fatal("explicit recovery did not continue from the last durable checkpoint")
	}
}

func TestTeammateGoal_StopsBeforeNextCheckpoint(t *testing.T) {
	for _, tc := range []struct {
		name, status string
	}{
		{"stop", "cancelled"},
		{"policy change", "failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newGoalFixture(t, 1, goalProgressCall(t, "continue", "Ready for another step."))
			release := sync.OnceFunc(func() { close(f.provider.release) })
			defer release()
			body := f.payload("start", "Check the release.", nil)
			f.send(body)
			awaitSignal(t, f.provider.started, "goal did not reach provider")
			if tc.name == "stop" {
				f.mustRequestStatus(202, "POST", f.path+"/cancel", "{}")
			} else {
				f.mustRequestStatus(200, "PUT", teammatePath+"/"+f.lead.TeammateID, `{"name":"Hermes","agent_preset_id":"thread_review"}`)
				release()
			}
			s := f.wait(tc.status)
			if tc.name == "policy change" && s.Goal.Report != "Ready for another step." {
				t.Fatal("stale policy erased the last completed checkpoint or appended a stop reason to it")
			}
			replay := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", f.path+"/messages", projectJourneyJSON(t, body))
			if replay.MessageRequest == nil || !replay.MessageRequest.Replay || replay.Data.Goal == nil ||
				replay.Data.Goal.Status != tc.status || s.Goal.Steps != 1 || f.provider.CallCount() != 1 {
				t.Fatal("a stopped or invalidated goal started another task")
			}
		})
	}
}

func TestTeammateGoal_BackgroundWorkStillRequiresApproval(t *testing.T) {
	f := newGoalFixture(t, 0, goalProgressCall(t, "completed", "Checked."))
	body := f.payload("start", "Review the release.", nil)
	for k, v := range f.target {
		body[k] = v
	}
	f.send(body)
	s := f.wait("awaiting_approval")
	waiting := mustRequestJSON[pendingApprovalsResponse](f.apiTestClient, "GET", "/hecate/v1/approvals/pending", "").Data
	signals := mustRequestJSON[teammateInboxResponse](f.apiTestClient, "GET", "/hecate/v1/teammate-inbox", "").Data
	if len(waiting) != 1 || waiting[0].TaskID != s.TaskID || waiting[0].RunID != s.LatestRunID || len(signals) != 0 {
		t.Fatal("only the approval owner should signal a pending decision")
	}
	path := "/hecate/v1/tasks/" + s.TaskID + "/approvals"
	approvals := mustRequestJSON[TaskApprovalsResponse](f.apiTestClient, "GET", path, "").Data
	if len(approvals) != 1 || approvals[0].Status != "pending" || approvals[0].RunID != s.LatestRunID || s.Goal.Steps != 1 || f.provider.CallCount() != 1 {
		t.Fatal("background work did not stop at the current task's policy gate")
	}
	f.mustRequestStatus(200, "POST", path+"/"+approvals[0].ID+"/resolve", `{"decision":"approve"}`)
	done := f.wait("review")
	requireChatReviewTask(t, f.apiTestClient, done)
	signals = mustRequestJSON[teammateInboxResponse](f.apiTestClient, "GET", "/hecate/v1/teammate-inbox", "").Data
	if len(signals) != 1 || signals[0].Status != "review" || signals[0].GoalID != s.Goal.ID {
		t.Fatal("expected a review notification after the approval settled")
	}
	if done.LatestRunID != s.LatestRunID || done.Goal.Report != "Checked." || f.provider.CallCount() != 1 {
		t.Fatal("approval must settle the original checkpoint, not restart the model")
	}
}

func TestTeammateGoal_AdmissionIsExplicitAndUnambiguous(t *testing.T) {
	f := newGoalFixture(t, 0)
	start := func() map[string]any { return f.payload("start", "Review the release.", nil) }
	path := f.path + "/messages"
	valid := projectJourneyJSON(t, start())
	for _, invalid := range []string{
		strings.Replace(valid, `"goal":`, `"goal":{},"goal":`, 1),
		strings.Replace(valid, `"goal":`, `"Goal":`, 1),
		strings.Replace(valid, `"action":`, `"action":"continue","action":`, 1),
		strings.Replace(valid, `"action":`, `"Action":`, 1),
		strings.Replace(valid, `"action":`, `"goal_id":null,"action":`, 1),
		strings.Replace(valid, `"action":`, `"goal":{"action":"start"},"action":`, 1),
		strings.Replace(valid, `"action":`, `"report":"done","action":`, 1),
	} {
		f.mustRequestStatus(400, "POST", path, invalid)
	}
	for _, invalid := range []any{nil, "start", map[string]string{}, map[string]string{"action": "resume"}, map[string]string{"action": "continue"}} {
		bad := start()
		bad["goal"] = invalid
		f.mustRequestStatus(400, "POST", path, projectJourneyJSON(t, bad))
	}
	for field, value := range map[string]any{
		"client_request_id": "", "content": strings.Repeat("界", 2731),
		"teammate_recall_token": "unreviewed", "attachment_ids": []string{"unknown"}, "tools_enabled": false,
		"delegation_targets": []map[string]string{f.target, f.target}, "mcp_servers": []map[string]string{{"name": "custom", "command": "example"}},
	} {
		bad := start()
		bad[field] = value
		f.mustRequestStatus(400, "POST", path, projectJourneyJSON(t, bad))
	}
	s := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "GET", f.path, "").Data
	if s.Goal != nil || len(s.Messages) != 0 || s.TaskID != "" || f.provider.CallCount() != 0 {
		t.Fatal("invalid background work reached the transcript or dispatched a task")
	}
}
