package orchestrator

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/profiler"
	"github.com/hecatehq/hecate/pkg/types"
)

func goalSpec(t *testing.T) ExecutionSpec {
	t.Helper()
	s := delegationSpec(t)
	s.Run.GoalProviderInstance = s.Run.DelegationProviderInstance
	s.Run.DelegationProviderInstance = types.ProviderInstanceIdentity{}
	s.Run.DelegationTargets = [2]string{}
	return s
}

func goalCall(status string) types.ToolCall {
	return agentLoopToolCall("report", AgentToolReportGoalProgress, `{"status":"`+status+`","report":"private evidence"}`)
}

func TestGoalCollaborationBindings(t *testing.T) {
	lead := goalSpec(t)
	lead.Run.GoalRole = types.GoalRoleLead
	lead.Run.DelegationTargets = [2]string{"apollo"}
	helper := goalSpec(t)
	helper.Run.GoalRole = types.GoalRoleHelper
	for _, spec := range []ExecutionSpec{lead, helper} {
		if err := bindTeammateRoute(&spec); err != nil || spec.ChatRequirements.ProviderInstance != spec.Run.GoalProviderInstance ||
			!spec.ChatRequirements.NoProviderFailover || !spec.ChatRequirements.ExactProvider {
			t.Fatalf("unpinned %s: %v", spec.Run.GoalRole, err)
		}
		for _, call := range []types.ToolCall{delegationCall(), goalCall("completed")} {
			err := validateRunToolCallBatch(spec, []types.ToolCall{call})
			if (err == nil) != (spec.Run.GoalRole == types.GoalRoleLead) {
				t.Fatalf("unexpected %s authority for %s: %v", spec.Run.GoalRole, call.Function.Name, err)
			}
		}
	}
	if validateRunToolCallBatch(lead, []types.ToolCall{delegationCall(), goalCall("completed")}) == nil {
		t.Fatal("accepted simultaneous delegation and goal report")
	}
	for name, mutate := range map[string]func(*types.TaskRun){
		"missing grant":       func(r *types.TaskRun) { r.DelegationTargets = [2]string{} },
		"self":                func(r *types.TaskRun) { r.DelegationTargets[0] = lead.Task.Teammate.TeammateID },
		"helper with targets": func(r *types.TaskRun) { r.GoalRole = types.GoalRoleHelper },
		"unknown role":        func(r *types.TaskRun) { r.GoalRole = "other" },
		"no pin":              func(r *types.TaskRun) { r.GoalProviderInstance = types.ProviderInstanceIdentity{} },
		"two pins":            func(r *types.TaskRun) { r.DelegationProviderInstance = r.GoalProviderInstance },
		"retry":               func(r *types.TaskRun) { r.Number++ },
	} {
		t.Run(name, func(t *testing.T) {
			s := lead
			mutate(&s.Run)
			if bindTeammateRoute(&s) == nil || goalProgressAvailable(s.Task, s.Run) || delegationAvailable(s.Task, s.Run) {
				t.Fatal("accepted inconsistent goal role")
			}
		})
	}
}

func TestAgentLoop_GoalReportOnlyCommitsWithCompletedRun(t *testing.T) {
	for _, status := range []string{"continue", "blocked", "completed"} {
		t.Run(status, func(t *testing.T) {
			s := goalSpec(t)
			s.Task.SandboxReadOnly = true
			s.EmitRunEvent = func(kind string, data map[string]any) {
				if strings.Contains(mustJSON(t, data), "private evidence") {
					t.Fatalf("report leaked in %s event", kind)
				}
			}
			llm := delegationModel(goalCall(status))
			loop := NewAgentLoopExecutor(llm, nil, nil, nil, 1, nil, HTTPRequestPolicy{})
			res, err := loop.Execute(t.Context(), s)
			want := types.TeammateGoalProgress{Status: status, Report: "private evidence"}
			if err != nil || res.Status != "completed" || res.goalProgress != want || llm.calls.Load() != 1 {
				t.Fatalf("report did not end run: %+v, %v", res, err)
			}
			if !slices.ContainsFunc(llm.lastReqs[0].Tools, func(tool types.Tool) bool {
				return tool.Function.Name == AgentToolReportGoalProgress
			}) || len(res.Steps) != 2 || res.Steps[1].ToolName != AgentToolReportGoalProgress ||
				strings.Contains(mustJSON(t, res.Steps), want.Report) {
				t.Fatal("missing tool or unsafe step")
			}
			if art := findArtifactByKind(res.Artifacts, "summary"); art == nil || art.ContentText != want.Report {
				t.Fatal("missing report artifact")
			}
			trace := profiler.NewInMemoryTracer(nil).Start("goal")
			defer trace.Finalize()
			for _, outcome := range []string{"completed", "failed", "cancelled", "awaiting_approval"} {
				res.Status = outcome
				tr := executionResultTerminalTransition(executionResultTerminalTransitionInput{
					Task: s.Task, Run: s.Run, Execution: res, Trace: trace, FinishedAt: time.Now(),
				})
				run := s.Run
				tr.UpdateRun(&run)
				if (run.GoalProgress == want) != (outcome == "completed") {
					t.Fatalf("progress mismatch for %s", outcome)
				}
			}

			conversation := findArtifactByKind(res.Artifacts, "agent_conversation")
			s.ResumeCheckpoint = &ResumeCheckpoint{
				SourceRunID: s.Run.ID, SameRun: true, AgentConversation: []byte(conversation.ContentText),
				ThisRunModelCallCount: 1,
			}
			recovered, err := loop.Execute(t.Context(), s)
			if err != nil || recovered.Status != "failed" || recovered.OtelStatusMessage != "goal_report_interrupted" ||
				recovered.goalProgress != (types.TeammateGoalProgress{}) || llm.calls.Load() != 1 {
				t.Fatalf("interrupted report replayed: %+v %v", recovered, err)
			}
		})
	}
}

func TestAgentLoop_GoalScope(t *testing.T) {
	for name, mutate := range map[string]func(*ExecutionSpec){
		"no pin":        func(s *ExecutionSpec) { s.Run.GoalProviderInstance = types.ProviderInstanceIdentity{} },
		"wrong route":   func(s *ExecutionSpec) { s.Run.Provider = "other" },
		"wrong model":   func(s *ExecutionSpec) { s.Run.Model = "other" },
		"personal":      func(s *ExecutionSpec) { s.Task.ProjectID = "" },
		"non-chat":      func(s *ExecutionSpec) { s.Task.OriginKind = "project_work_item" },
		"unmanaged":     func(s *ExecutionSpec) { s.Task.WorkspaceMode = "in_place" },
		"qa":            func(s *ExecutionSpec) { s.Run.WorkflowMode = types.WorkflowModeQA },
		"tools off":     func(s *ExecutionSpec) { s.Task.AgentPresetToolsEnabled = new(bool) },
		"retry":         func(s *ExecutionSpec) { s.Run.Number++ },
		"continuation":  func(s *ExecutionSpec) { s.Run.TeammateAttempt = types.TeammateAttemptFollowup },
		"schedule":      func(s *ExecutionSpec) { s.Run.ScheduleID = "schedule" },
		"attachments":   func(s *ExecutionSpec) { s.Run.InputRef = "attachment" },
		"memory":        func(s *ExecutionSpec) { s.Task.TeammateRecall = &types.TeammateRecall{} },
		"mcp":           func(s *ExecutionSpec) { s.Task.MCPServers = []types.MCPServerConfig{{}} },
		"delegation":    func(s *ExecutionSpec) { s.Run.DelegationProviderInstance = s.Run.GoalProviderInstance },
		"extra targets": func(s *ExecutionSpec) { s.Run.DelegationTargets[0] = "hermes" },
		"prior report":  func(s *ExecutionSpec) { s.Run.GoalProgress.Status = "continue" },
	} {
		t.Run(name, func(t *testing.T) {
			s := goalSpec(t)
			mutate(&s)
			for _, tool := range agentToolDefinitionsForExecution(s.Task, s.Run, agentToolDefinitionOptions{}) {
				if tool.Function.Name == AgentToolReportGoalProgress || tool.Function.Name == AgentToolDelegateToTeammate {
					t.Fatal("advertised tool outside scope")
				}
			}
			if validateRunToolCallBatch(s, []types.ToolCall{goalCall("continue")}) == nil {
				t.Fatal("accepted out-of-scope goal")
			}
			if s.Run.GoalProviderInstance.Valid() && bindTeammateRoute(&s) == nil {
				t.Fatal("accepted malformed goal route")
			}
		})
	}
}

func TestAgentLoop_GoalModelMismatchNeedsSameRunApproval(t *testing.T) {
	for name, mutate := range map[string]func(*ExecutionSpec){
		"unapproved":        func(s *ExecutionSpec) { s.ResumeCheckpoint.PendingToolCallsApproved = false },
		"other batch":       func(s *ExecutionSpec) { s.ResumeCheckpoint.PendingToolCallsOriginRunID = "other" },
		"other run":         func(s *ExecutionSpec) { s.ResumeCheckpoint.SourceRunID = "other" },
		"cross run":         func(s *ExecutionSpec) { s.ResumeCheckpoint.SameRun = false },
		"manual proof":      func(s *ExecutionSpec) { s.ChatRequirements.ToolCallingVerified = true },
		"provider mismatch": func(s *ExecutionSpec) { s.Run.Provider = "other" },
	} {
		t.Run(name, func(t *testing.T) {
			s := goalSpec(t)
			s.Run.Model = "rewritten"
			s.ResumeCheckpoint = &ResumeCheckpoint{
				SourceRunID: s.Run.ID, SameRun: true, PendingToolCallsApproved: true,
				PendingToolCallsOriginRunID: s.Run.ID, PendingToolCallsOriginModelCallIndex: 1,
			}
			mutate(&s)
			if bindTeammateRoute(&s) == nil {
				t.Fatal("accepted unverified model mismatch")
			}
		})
	}
}

func TestAgentLoop_GoalRejectsAmbiguousCallsBeforeApprovalOrEffects(t *testing.T) {
	bad := func(raw string) types.ToolCall { return agentLoopToolCall("call", AgentToolReportGoalProgress, raw) }
	for _, calls := range [][]types.ToolCall{
		{goalCall("go")},
		{bad(`{"status":"continue","report":" "}`)},
		{bad(`{"status":"continue","report":"x","model":"override"}`)},
		{bad(`{"status":"continue","status":"completed","report":"x"}`)},
		{bad(`{"status":"continue","report":"\u202edetails"}`)},
		{bad(`{"status":"continue","report":"` + strings.Repeat("é", 1025) + `"}`)},
		{agentLoopToolCall("first", "shell_exec", `{"command":"echo failed"}`), goalCall("continue")},
		{delegationCall()},
	} {
		s := goalSpec(t)
		shell := &stubExecutor{}
		llm := delegationModel(calls...)
		loop := NewAgentLoopExecutor(llm, shell, nil, nil, 2, []string{AgentToolReportGoalProgress}, HTTPRequestPolicy{})
		res, err := loop.Execute(t.Context(), s)
		if err != nil || res.Status != "failed" || res.goalProgress.Status != "" || len(res.PendingApprovals) != 0 || len(shell.calls) != 0 {
			t.Fatalf("invalid goal report: %+v, %v", res, err)
		}
	}
}

func TestAgentLoop_GoalKeepsAdmissionPinAcrossCalls(t *testing.T) {
	s := goalSpec(t)
	first := makeChatResp(makeAssistantMsg("", agentLoopToolCall("inspect", "shell_exec", `{"command":"echo hi"}`)))
	first.Route = types.RouteDecision{
		Provider: "other", Model: "other",
		ProviderInstance: types.ProviderInstanceIdentity{ID: "different", Kind: types.ProviderInstanceIdentityRuntime},
	}
	llm := &scriptedLLM{responses: []*types.ChatResponse{first, makeChatResp(makeAssistantMsg("", goalCall("completed")))}}
	loop := NewAgentLoopExecutor(llm, &stubExecutor{}, nil, nil, 2, nil, HTTPRequestPolicy{})
	res, err := loop.Execute(t.Context(), s)
	if err != nil || len(llm.lastReqs) != 2 || res.goalProgress.Status != "completed" {
		t.Fatalf("unexpected result: %+v %v", res, err)
	}
	for _, req := range llm.lastReqs {
		if !req.Requirements.ExactProvider || !req.Requirements.NoProviderFailover ||
			req.Requirements.ProviderInstance != s.Run.GoalProviderInstance || req.Scope.ProviderHint != s.Run.Provider || req.Model != s.Run.Model {
			t.Fatal("response metadata replaced the goal's admission route")
		}
	}
}

func TestAgentLoop_GoalApprovalAndRoute(t *testing.T) {
	s := goalSpec(t)
	s.Task.AgentPresetID = "planner"
	s.Task.AgentPresetToolsEnabled = enabledAgentPresetToolsSnapshot()
	s.Task.AgentPresetApprovalPolicy = types.AgentPresetApprovalRequire
	llm := delegationModel(goalCall("continue"))
	loop := NewAgentLoopExecutor(llm, nil, nil, nil, 2, nil, HTTPRequestPolicy{})
	res, err := loop.Execute(t.Context(), s)
	if err != nil || res.Status != "awaiting_approval" || res.goalProgress.Status != "" || len(res.PendingApprovals) != 1 {
		t.Fatalf("gate: %+v %v", res, err)
	}
	first := llm.lastReqs[0]
	if !first.Requirements.ExactProvider || !first.Requirements.NoProviderFailover || first.Requirements.ProviderInstance != s.Run.GoalProviderInstance {
		t.Fatal("model call not bound to admitted connection")
	}
	a := res.PendingApprovals[0]
	if !a.ActionSummaryIncomplete || !strings.Contains(mustJSON(t, a.ActionSummary), "status=continue") || strings.Contains(mustJSON(t, a.ActionSummary), "private evidence") {
		t.Fatalf("unsafe summary: %+v", a)
	}
	conversation := findArtifactByKind(res.Artifacts, "agent_conversation")
	s.ResumeCheckpoint = &ResumeCheckpoint{
		SourceRunID: s.Run.ID, SameRun: true, AgentConversation: []byte(conversation.ContentText),
		ThisRunModelCallCount: 1, PendingToolCallsOriginRunID: s.Run.ID, PendingToolCallsOriginModelCallIndex: 1,
		PendingToolCallsApproved: true,
	}
	s.ChatRequirements.ProviderInstance = types.ProviderInstanceIdentity{ID: "replaced", Kind: types.ProviderInstanceIdentityRuntime}
	if _, err := loop.Execute(t.Context(), s); err == nil {
		t.Fatal("accepted replaced provider")
	}
	s.ChatRequirements.ProviderInstance = s.Run.GoalProviderInstance
	res, err = loop.Execute(t.Context(), s)
	if err != nil || res.Status != "completed" || res.goalProgress.Status != "continue" || llm.calls.Load() != 1 {
		t.Fatalf("approved: %+v %v", res, err)
	}
	s.Task.AgentPresetApprovalPolicy = types.AgentPresetApprovalBlock
	llm = &scriptedLLM{responses: []*types.ChatResponse{makeChatResp(makeAssistantMsg(`{"status":"continue","report":"pretend"}`))}}
	loop = NewAgentLoopExecutor(llm, nil, nil, nil, 3, agentLoopGatedTools(map[string]struct{}{"all_tools": {}}), HTTPRequestPolicy{})
	res, err = loop.Execute(t.Context(), s)
	if err != nil || res.Status != "completed" || res.goalProgress.Status != "" || llm.calls.Load() != 1 {
		t.Fatalf("block bypassed or text interpreted as progress: %+v %v", res, err)
	}
}
