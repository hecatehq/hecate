package orchestrator

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/connectedapps"
	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/internal/runtimeevents"
	"github.com/hecatehq/hecate/internal/telemetry"
	"github.com/hecatehq/hecate/pkg/types"
)

type fakeConnectedApps struct {
	grants map[string]string
	calls  []string
	err    error
	after  func()
}

func (a *fakeConnectedApps) Grants(context.Context, types.Task) map[string]string {
	return a.grants
}

func (a *fakeConnectedApps) Execute(_ context.Context, task types.Task, action connectedapps.Action) (json.RawMessage, error) {
	a.calls = append(a.calls, strings.Join([]string{task.PersonalTeammateID, action.Name, action.Revision, string(action.Arguments)}, "|"))
	if a.after != nil {
		a.after()
	}
	return json.RawMessage(`{"result":"private reply"}`), a.err
}

func appSpec(t *testing.T) ExecutionSpec {
	t.Helper()
	spec := newAgentLoopSpec(t)
	spec.Task.ExecutionKind = "agent_loop"
	spec.Task.OriginKind, spec.Task.OriginID = "chat", "session"
	spec.Task.PersonalTeammateID = types.PersonalTeammateID
	spec.Run.TaskID = spec.Task.ID
	return spec
}

func TestConnectedApps_DenyUnadvertisedTools(t *testing.T) {
	for name, modify := range map[string]func(*ExecutionSpec){
		"standalone":     func(s *ExecutionSpec) { s.Task.OriginKind = "" },
		"project":        func(s *ExecutionSpec) { s.Task.ProjectID = "project" },
		"legacy":         func(s *ExecutionSpec) { s.Task.PersonalTeammateID = "" },
		"QA":             func(s *ExecutionSpec) { s.Run.WorkflowMode, s.Run.WorkflowVersion = types.WorkflowModeQA, "v0" },
		"scheduled":      func(s *ExecutionSpec) { s.Run.ScheduleID = "scheduled" },
		"tools off":      func(s *ExecutionSpec) { off := false; s.Task.AgentPresetToolsEnabled = &off },
		"offline preset": func(s *ExecutionSpec) { s.Task.AgentPresetID = "offline" },
		"read only":      func(s *ExecutionSpec) { s.Task.SandboxReadOnly = true },
		"block": func(s *ExecutionSpec) {
			on := true
			s.Task.AgentPresetID, s.Task.AgentPresetApprovalPolicy = "blocked", types.AgentPresetApprovalBlock
			s.Task.AgentPresetToolsEnabled, s.Task.SandboxNetwork = &on, true
		},
		"no grant": func(s *ExecutionSpec) {},
	} {
		t.Run(name, func(t *testing.T) {
			spec := appSpec(t)
			modify(&spec)
			call := agentLoopToolCall("a", "slack_post", `{"channel":"C123456","text":"Hello"}`)
			apps := &fakeConnectedApps{grants: map[string]string{"slack_post": "revision"}}
			if name == "no grant" {
				apps.grants = nil
			}
			llm := &scriptedLLM{responses: []*types.ChatResponse{
				makeChatResp(makeAssistantMsg("", call)), makeChatResp(makeAssistantMsg("done")),
			}}
			loop := NewAgentLoopExecutor(llm, nil, nil, nil, 3, []string{"slack_post"}, HTTPRequestPolicy{}, WithConnectedApps(apps))
			res, err := loop.Execute(t.Context(), spec)
			if err != nil || len(apps.calls) != 0 || len(res.PendingApprovals) != 0 || len(llm.lastReqs) == 0 ||
				toolWasAdvertised(call.Function.Name, &llm.lastReqs[0].Tools) {
				t.Fatalf("unavailable tool was advertised, proposed or executed. result=%+v calls=%v err=%v", res, apps.calls, err)
			}
		})
	}
}

type privateAppLLM struct {
	*scriptedLLM
	private  []bool
	replaced bool
	offline  bool
}

func (l *privateAppLLM) AppModelCurrent(route types.AppActionRoute) bool {
	return !l.replaced && route.EnvironmentKeyIsolated && route.Provider == "local" &&
		route.Model == "resolved-model" && route.Instance.ID == "original-generation"
}

func (l *privateAppLLM) Chat(ctx context.Context, req types.ChatRequest) (*types.ChatResponse, error) {
	if l.offline {
		return nil, errors.New("connection closed")
	}
	l.private = append(l.private, providerdispatch.HasPrivateInput(ctx) && !providerdispatch.HasTeammateRecall(ctx))
	route := types.RouteDecision{
		Provider: "local", Model: "resolved-model",
		ProviderInstance: types.ProviderInstanceIdentity{Kind: types.ProviderInstanceIdentityConfiguration, ID: "original-generation"},
	}
	if l.replaced {
		route.ProviderInstance.ID = "replacement-generation"
	}
	if err := providerdispatch.RecordAttempt(ctx, route); err != nil {
		return nil, err
	}
	return l.scriptedLLM.Chat(ctx, req)
}

func TestConnectedApps_LiveReadOnly(t *testing.T) {
	for _, name := range []string{"gmail_search", "slack_history", "calendar_list"} {
		t.Run(name, func(t *testing.T) {
			spec := appSpec(t)
			spec.Task.SandboxReadOnly = true
			args := map[string]string{
				"gmail_search":  `{"query":"from:alex@example.org"}`,
				"slack_history": `{"channel":"C123456"}`,
				"calendar_list": `{"start":"2026-01-01T10:00:00Z","end":"2026-01-01T11:00:00Z"}`,
			}[name]
			apps := &fakeConnectedApps{grants: map[string]string{name: "authorized-generation"}}
			llm := &scriptedLLM{responses: []*types.ChatResponse{
				makeChatResp(makeAssistantMsg("", agentLoopToolCall("aaa", name, args))),
				makeChatResp(makeAssistantMsg("done")),
			}}
			if name == "slack_history" {
				// An OpenAI-compatible provider can omit the role on unary replies.
				llm.responses[0].Choices[0].Message.Role = ""
			}
			var proposed any
			spec.EmitRunEvent = func(event string, data map[string]any) {
				if event == runtimeevents.EventAssistantToolCallProposed.String() {
					proposed = data["input"]
				}
			}
			client := &privateAppLLM{scriptedLLM: llm}
			loop := NewAgentLoopExecutor(client, nil, nil, nil, 3, nil, HTTPRequestPolicy{}, WithConnectedApps(apps))
			res, err := loop.Execute(t.Context(), spec)
			if err != nil || res.Status != "completed" || len(apps.calls) != 1 || len(llm.lastReqs) != 2 ||
				!toolWasAdvertised(name, &llm.lastReqs[0].Tools) || !strings.Contains(mustJSON(t, llm.lastReqs[1].Messages), "private reply") {
				t.Fatalf("missing live app result. result=%+v calls=%v err=%v", res, apps.calls, err)
			}
			if !slices.Equal(client.private, []bool{false, true}) {
				t.Fatalf("privacy on model calls: %v", client.private)
			}
			next := llm.lastReqs[1]
			if next.Scope.ProviderHint != "local" || next.Model != "resolved-model" || !next.Requirements.ExactProvider ||
				!next.Requirements.NoProviderFailover || next.Requirements.ProviderInstance.ID != "original-generation" {
				t.Fatalf("unbound private result: %+v", next.Requirements)
			}
			saved := mustJSON(t, res.Artifacts)
			app, _ := connectedapps.AppForTool(name)
			if !strings.Contains(saved, "Private app result omitted") || strings.Contains(saved, "private reply") ||
				mustJSON(t, proposed) != mustJSON(t, map[string]any{"app": app}) || strings.Contains(mustJSON(t, res), "authorized-generation") {
				t.Fatalf("private result retained or internal grant exposed. result=%+v proposal=%v", res, proposed)
			}
		})
	}
}

func TestConnectedApps_MissingModelIdentityBlocksRead(t *testing.T) {
	apps := &fakeConnectedApps{grants: map[string]string{"gmail_search": "allowed"}}
	llm := &scriptedLLM{responses: []*types.ChatResponse{
		makeChatResp(makeAssistantMsg("", agentLoopToolCall("read", "gmail_search", `{"query":"is:unread"}`))),
	}}
	loop := NewAgentLoopExecutor(llm, nil, nil, nil, 3, nil, HTTPRequestPolicy{}, WithConnectedApps(apps))
	res, err := loop.Execute(t.Context(), appSpec(t))
	if err != nil || res.Status != "failed" || len(apps.calls) != 0 || !strings.Contains(res.LastError, "model connection") {
		t.Fatalf("unbound app read: result=%+v calls=%v err=%v", res, apps.calls, err)
	}
}

func TestConnectedApps_ConfirmedWriteWarning(t *testing.T) {
	for _, tc := range []struct {
		name, tool, result   string
		prior, sameRun, warn bool
	}{
		{"confirmed", "slack_post", telemetry.ResultSuccess, false, false, true},
		{"blocked", "slack_post", telemetry.ResultDenied, false, false, false},
		{"read", "slack_history", telemetry.ResultSuccess, false, false, false},
		{"prior claim", "gmail_send", telemetry.ResultSuccess, true, true, true},
		{"prior run", "calendar_create", telemetry.ResultSuccess, true, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spec := appSpec(t)
			steps := []types.TaskStep{{Kind: "tool", ToolName: tc.tool, TaskID: spec.Task.ID,
				RunID: spec.Run.ID, Status: "completed", Result: tc.result}}
			if tc.prior {
				spec.ResumeCheckpoint = &ResumeCheckpoint{SameRun: tc.sameRun, SourceRunID: spec.Run.ID, ToolDispatchSteps: steps}
				steps = nil
			}
			res, err := (&AgentLoopExecutor{}).failedFromError(spec, steps, nil, 7, time.Now(), "model failed")
			if err != nil || len(res.Steps) != len(steps)+1 ||
				strings.Contains(res.LastError, "Do not repeat") != tc.warn ||
				res.Steps[len(steps)].Error != res.LastError {
				t.Fatalf("unexpected failure: %+v err=%v", res, err)
			}
		})
	}
}

func TestConnectedApps_ExactReviewAcrossClaims(t *testing.T) {
	for _, tc := range []struct {
		name, tool, args, action string
	}{
		{"email", "gmail_send", `{"to":"alex@example.org","subject":"Update","body":"` + strings.Repeat("a", 750) + `\nbye"}`, "approve"},
		{"calendar", "calendar_create", `{"summary":"Check in","start":"2026-01-01T10:00:00Z","end":"2026-01-01T11:00:00Z"}`, "approve"},
		{"bot", "slack_post", `{"channel":"C123456","text":"Hello"}`, "approve"},
		{"user", "slack_user_history", `{"channel":"D123456"}`, "approve"},
		{"personal mail", "gmail_user_search", `{"query":"from:alex@example.org"}`, "approve"},
		{"personal calendar", "calendar_user_list", `{"start":"2026-01-01T10:00:00Z","end":"2026-01-01T11:00:00Z"}`, "approve"},
		{"rejected", "slack_post", `{"channel":"C123456","text":"Hello"}`, "reject"},
		{"rotated", "slack_post", `{"channel":"C123456","text":"Hello"}`, "rotate"},
		{"revoked", "slack_user_history", `{"channel":"D123456"}`, "revoke"},
		{"replacement during read", "gmail_user_search", `{"query":"is:unread"}`, "replace"},
		{"replacement before read", "slack_user_history", `{"channel":"D123456"}`, "stale"},
		{"replacement before write", "slack_post", `{"channel":"C123456","text":"Hello"}`, "stale"},
		{"reply failed after write", "slack_post", `{"channel":"C123456","text":"Hello"}`, "offline"},
		{"model limit after write", "slack_post", `{"channel":"C123456","text":"Hello"}`, "limit"},
	} {
		for _, backend := range approvalLifecycleStores(t) {
			t.Run(tc.name+"/"+backend.name, func(t *testing.T) {
				ctx := t.Context()
				runner := newClaimedRunProcessorTestRunner(backend.store, &recordingQueue{})
				runner.workspaces = NewWorkspaceManager(t.TempDir())
				on := true
				task, err := backend.store.CreateTask(ctx, types.Task{
					ID: "task", Status: types.TaskStatusNotStarted, ExecutionKind: "agent_loop", Prompt: "do it",
					OriginKind: "chat", OriginID: "session", PersonalTeammateID: "jo",
					WorkspaceMode: "in_place", WorkingDirectory: t.TempDir(),
					AgentPresetID: "trusted", AgentPresetToolsEnabled: &on, SandboxNetwork: true,
					AgentPresetApprovalPolicy: types.AgentPresetApprovalAllow,
				})
				if err != nil {
					t.Fatal(err)
				}
				started, err := runner.StartTask(ctx, task, defaultResourceID)
				if err != nil {
					t.Fatal(err)
				}
				apps := &fakeConnectedApps{grants: map[string]string{tc.tool: "grant-one"}}
				runner.config.ConnectedApps = apps
				if tc.action == "limit" {
					runner.config.AgentLoopMaxModelCalls = 1
				}
				call := agentLoopToolCall("request", tc.tool, tc.args)
				llm := &scriptedLLM{responses: []*types.ChatResponse{
					makeChatResp(makeAssistantMsg("", call)),
					makeChatResp(makeAssistantMsg("", call)),
				}}
				client := &privateAppLLM{scriptedLLM: llm}
				runner.SetAgentLLMClient(client)
				paused, err := executeTeammateClaim(t, runner, started.Task, started.Run, nil)
				if err != nil || paused.Run.Status != "awaiting_approval" || len(apps.calls) != 0 {
					t.Fatalf("missing review: %+v calls=%v err=%v", paused, apps.calls, err)
				}
				approvals, err := backend.store.ListApprovals(ctx, task.ID)
				if err != nil || len(approvals) != 1 {
					t.Fatalf("approvals=%+v err=%v", approvals, err)
				}
				a := approvals[0]
				kind := "connected_app_write"
				if tc.tool == "slack_user_history" || tc.tool == "gmail_user_search" || tc.tool == "calendar_user_list" {
					kind = "connected_app_read"
				}
				if !IsConnectedAppReviewKind(a.Kind) || a.Kind != kind || !slices.Equal(a.ActionSummary, []string{tc.tool, tc.args}) || a.ActionSummaryIncomplete {
					t.Fatalf("wrong review payload: %+v", a)
				}
				req := ResolveApprovalRequest{Task: paused.Task, ApprovalID: a.ID, Decision: "approve", IDGenerator: defaultResourceID}
				for _, review := range [][]string{nil, {tc.tool, "{}"}, {tc.tool, tc.args, "extra"}} {
					req.ReviewedAction = review
					if _, err := runner.ResolveTaskApproval(ctx, req); !errors.Is(err, ErrConnectedAppReviewRequired) {
						t.Fatalf("accepted invalid review %v: %v", review, err)
					}
				}
				forged := a
				forged.Kind, forged.Status = "agent_loop_tool_call", "approved"
				if _, err := runner.ResumeTaskAfterApproval(ctx, paused.Task, forged, defaultResourceID); !errors.Is(err, ErrConnectedAppReviewRequired) {
					t.Fatalf("review bypass: %v", err)
				}
				req.ReviewedAction = a.ActionSummary
				if tc.action == "reject" {
					req.Decision, req.ReviewedAction = "reject", nil
				}
				resolved, err := runner.ResolveTaskApproval(ctx, req)
				if err != nil {
					t.Fatal(err)
				}
				if tc.action == "reject" {
					if resolved.Run.Status != "cancelled" || len(apps.calls) != 0 {
						t.Fatal("rejection did not cancel")
					}
					return
				}
				cp, err := runner.resumeCheckpointForRun(ctx, task.ID, resolved.Run.ID)
				if err != nil || cp == nil || !cp.PendingToolCallsApproved {
					t.Fatalf("resume: %+v err=%v", cp, err)
				}
				switch tc.action {
				case "replace":
					apps.after = func() { client.replaced = true }
				case "offline":
					apps.after = func() { client.offline = true }
				case "stale":
					client.replaced = true
				case "rotate":
					apps.grants[tc.tool] = "grant-two"
				case "revoke":
					delete(apps.grants, tc.tool)
				}
				next, err := executeTeammateClaim(t, runner, resolved.Task, resolved.Run, cp)
				if err != nil {
					t.Fatal(err)
				}
				if tc.action == "replace" {
					if next.Run.Status != "failed" || len(apps.calls) != 1 || llm.calls.Load() != 1 ||
						!slices.Equal(client.private, []bool{false, true}) || !strings.Contains(next.Run.LastError, "model connection changed") {
						t.Fatalf("replacement received private data or route was lost: %+v, calls=%v", next, apps.calls)
					}
					return
				}
				if tc.action == "offline" || tc.action == "limit" {
					if next.Run.Status != "failed" || len(apps.calls) != 1 || strings.Count(next.Run.LastError, "Do not repeat") != 1 {
						t.Fatalf("missed confirmed write: status=%q calls=%d error=%q", next.Run.Status, len(apps.calls), next.Run.LastError)
					}
					return
				}
				if tc.action == "stale" && !strings.Contains(next.Run.LastError, "model connection") {
					t.Fatalf("stale model: status=%q calls=%d error=%q", next.Run.Status, len(apps.calls), next.Run.LastError)
				}
				if tc.action != "approve" {
					if next.Run.Status != "failed" || len(apps.calls) != 0 || llm.calls.Load() != 1 {
						t.Fatalf("stale approval allowed: %+v", next)
					}
					return
				}
				if next.Run.Status != "awaiting_approval" || !slices.Equal(apps.calls, []string{"jo|" + tc.tool + "|grant-one|" + tc.args}) {
					t.Fatalf("expected one dispatch and a new review for the identical call: %+v calls=%v", next, apps.calls)
				}
				if _, err = runner.ResolveTaskApproval(ctx, req); !errors.Is(err, ErrApprovalConflict) {
					t.Fatalf("approval replay: %v", err)
				}
			})
		}
	}
}

func TestConnectedApps_ReviewCannotHideAnotherAction(t *testing.T) {
	spec := appSpec(t)
	post := agentLoopToolCall("a", "slack_post", `{"channel":"C123456","text":"Hello"}`)
	for _, calls := range [][]types.ToolCall{
		{post, agentLoopToolCall("b", "slack_history", `{"channel":"C123456"}`)},
		{agentLoopToolCall("b", "slack_post", `{"channel":"C123456","text":"one","text":"two"}`)},
		{agentLoopToolCall("b", "slack_user_history", `{"channel":"D123456"}`), post},
	} {
		if err := validateRunToolCallBatch(spec, calls); err == nil {
			t.Fatalf("invalid review accepted: %+v", calls)
		}
	}
}

func TestConnectedApps_DispatchCrashDoesNotReplay(t *testing.T) {
	spec := appSpec(t)
	call := agentLoopToolCall("effect", "slack_post", `{"channel":"C123456","text":"Hello"}`)
	apps := &fakeConnectedApps{grants: map[string]string{"slack_post": "grant"}}
	checkpoint := []types.Message{{Role: "user", Content: "send"}, makeAssistantMsg("", call)}
	spec.ResumeCheckpoint = &ResumeCheckpoint{
		SourceRunID: spec.Run.ID, SameRun: true, ThisRunModelCallCount: 1,
		AgentConversation:          []byte(mustJSON(t, checkpoint)),
		ToolDispatchSteps:          []types.TaskStep{buildAgentToolDispatchIntent(spec, call, 3, 1, time.Now())},
		ToolDispatchModelCallIndex: 1,
	}
	llm := &scriptedLLM{responses: []*types.ChatResponse{makeChatResp(makeAssistantMsg("check the app"))}}
	loop := NewAgentLoopExecutor(llm, nil, nil, nil, 3, nil, HTTPRequestPolicy{}, WithConnectedApps(apps))
	res, err := loop.Execute(t.Context(), spec)
	if err != nil || res.Status != "completed" || len(apps.calls) != 0 || len(llm.lastReqs) != 1 {
		t.Fatalf("replayed after crash: %+v calls=%v err=%v", res, apps.calls, err)
	}
	assertRecoveryToolError(t, llm.lastReqs[0].Messages, call.ID)
}

func TestConnectedApps_FailuresStayPrivate(t *testing.T) {
	spec := appSpec(t)
	call := agentLoopToolCall("effect", "slack_post", `{"channel":"C123456","text":"Hello"}`)
	spec.connectedAppGrants = map[string]string{"slack_post": "grant"}
	spec.ResumeCheckpoint = &ResumeCheckpoint{
		SourceRunID: spec.Run.ID, SameRun: true, PendingToolCallsApproved: true,
		connectedAppApprovalDigest: connectedAppGrantDigest([]types.ToolCall{call}, spec.connectedAppGrants),
	}
	apps := &fakeConnectedApps{grants: spec.connectedAppGrants}
	dispatch := agentLoopToolDispatcher{connectedApps: apps}
	for _, failure := range []error{connectedapps.ErrOutcomeUnknown, errors.New("private upstream error")} {
		apps.err = failure
		got := dispatch.dispatchConnectedApp(t.Context(), spec, call, 3, time.Now())
		if !got.ToolError || strings.Contains(mustJSON(t, got), "private") || strings.Contains(got.Text, "Do not retry") != errors.Is(failure, connectedapps.ErrOutcomeUnknown) {
			t.Fatalf("unsafe error: %+v", got)
		}
	}
	call.ID = "different"
	res := dispatch.dispatchConnectedApp(t.Context(), spec, call, 3, time.Now())
	if !res.ToolError || len(apps.calls) != 2 {
		t.Fatalf("approval reused on a different call: %+v", res)
	}
}
