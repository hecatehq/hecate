package orchestrator

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/profiler"
	"github.com/hecatehq/hecate/pkg/types"
)

func delegationSpec(t *testing.T) ExecutionSpec {
	t.Helper()
	s := newAgentLoopSpec(t)
	s.Task.OriginKind, s.Task.OriginID = "chat", "session"
	s.Task.ExecutionKind, s.Task.WorkspaceMode = "agent_loop", "persistent"
	s.Task.ProjectID, s.Run.ProjectID = "project", "project"
	s.Task.Teammate = types.TaskTeammate{TeammateID: "athena", MembershipRevision: "rev"}
	s.Task.RequestedModel = s.Run.Model
	s.Task.RequestedProvider, s.Run.Provider = "lab", "lab"
	s.Run.TaskID, s.Run.Number, s.Run.TeammateAttempt = s.Task.ID, 1, types.TeammateAttemptFirst
	s.Run.DelegationTargets = [2]string{"hermes", "apollo"}
	s.Run.DelegationProviderInstance = types.ProviderInstanceIdentity{ID: "pin", Kind: types.ProviderInstanceIdentityRuntime}
	return s
}

func delegationCall() types.ToolCall {
	return agentLoopToolCall("single", AgentToolDelegateToTeammate, `{"teammate_id":"apollo","brief":"Review the edits."}`)
}

func delegationModel(calls ...types.ToolCall) *scriptedLLM {
	return &scriptedLLM{responses: []*types.ChatResponse{makeChatResp(makeAssistantMsg("", calls...))}}
}

func TestAgentLoop_DelegationEndsLeadWithoutAnotherCall(t *testing.T) {
	s := delegationSpec(t)
	s.Task.SandboxReadOnly = true
	s.EmitRunEvent = func(kind string, data map[string]any) {
		if strings.Contains(mustJSON(t, data), "Review the edits.") {
			t.Fatalf("brief in %s event", kind)
		}
	}
	llm := delegationModel(delegationCall())
	loop := NewAgentLoopExecutor(llm, nil, nil, nil, 1, nil, HTTPRequestPolicy{})
	res, err := loop.Execute(t.Context(), s)
	want := types.TeammateDelegationRequest{TeammateID: "apollo", Brief: "Review the edits."}
	if err != nil || res.Status != "completed" || res.delegationRequest != want || llm.calls.Load() != 1 {
		t.Fatalf("lead result: %+v, %v", res, err)
	}
	first := llm.lastReqs[0]
	if !first.Requirements.ExactProvider || !first.Requirements.NoProviderFailover || first.Requirements.ProviderInstance != s.Run.DelegationProviderInstance {
		t.Fatal("model call not bound to admitted connection")
	}
	var advertised bool
	for _, tool := range first.Tools {
		if tool.Function.Name == AgentToolDelegateToTeammate && strings.Contains(string(tool.Function.Parameters), `["hermes","apollo"]`) {
			advertised = true
		}
	}
	if !advertised || len(res.Steps) != 2 || res.Steps[1].Status != "completed" || res.Steps[1].ToolName != AgentToolDelegateToTeammate {
		t.Fatalf("catalog or step missing: %+v", res.Steps)
	}
	var answer string
	for _, art := range res.Artifacts {
		if art.ID == agentLoopFinalAnswerArtifactID(s.Run.ID) {
			answer = art.ContentText
		}
	}
	if answer != "Delegation requested: Review the edits." {
		t.Fatalf("answer = %q", answer)
	}
	conversation := findArtifactByKind(res.Artifacts, "agent_conversation")
	if conversation == nil {
		t.Fatal("missing delegation checkpoint")
	}
	s.ResumeCheckpoint = &ResumeCheckpoint{
		SourceRunID: s.Run.ID, SameRun: true, AgentConversation: []byte(conversation.ContentText),
		ThisRunModelCallCount: 1,
	}
	recovered, err := loop.Execute(t.Context(), s)
	if err != nil || recovered.Status != "failed" || !strings.Contains(recovered.LastError, "interrupted") ||
		recovered.delegationRequest.TeammateID != "" || llm.calls.Load() != 1 {
		t.Fatalf("interrupted dispatch replayed: %+v %v", recovered, err)
	}
	trace := profiler.NewInMemoryTracer(nil).Start("delegation")
	defer trace.Finalize()
	for _, status := range []string{"completed", "cancelled", "awaiting_approval", "failed"} {
		res.Status = status
		tr := executionResultTerminalTransition(executionResultTerminalTransitionInput{
			Task: s.Task, Run: s.Run, Execution: res, Trace: trace, FinishedAt: time.Now(),
		})
		run := s.Run
		tr.UpdateRun(&run)
		if (run.DelegationRequest == want) != (status == "completed") {
			t.Fatalf("proposal mismatch for %s", status)
		}
	}
}

func TestAgentLoop_DelegationScopeAndRoute(t *testing.T) {
	for name, mutate := range map[string]func(*ExecutionSpec){
		"no lead":         func(s *ExecutionSpec) { s.Run.DelegationTargets = [2]string{} },
		"missing binding": func(s *ExecutionSpec) { s.Run.DelegationProviderInstance = types.ProviderInstanceIdentity{} },
		"wrong route":     func(s *ExecutionSpec) { s.Run.Provider = "other" },
		"wrong model":     func(s *ExecutionSpec) { s.Run.Model = "other" },
		"personal":        func(s *ExecutionSpec) { s.Task.ProjectID = "" },
		"assignment":      func(s *ExecutionSpec) { s.Task.OriginKind = "project_work_item" },
		"qa":              func(s *ExecutionSpec) { s.Run.WorkflowMode = types.WorkflowModeQA },
		"tools off":       func(s *ExecutionSpec) { s.Task.AgentPresetToolsEnabled = new(bool) },
		"retry":           func(s *ExecutionSpec) { s.Run.Number++ },
		"continuation":    func(s *ExecutionSpec) { s.Run.TeammateAttempt = types.TeammateAttemptFollowup },
		"scheduled":       func(s *ExecutionSpec) { s.Run.ScheduleID = "schedule" },
		"attachments":     func(s *ExecutionSpec) { s.Run.InputRef = "attachment" },
		"memory":          func(s *ExecutionSpec) { s.Task.TeammateRecall = &types.TeammateRecall{} },
		"mcp":             func(s *ExecutionSpec) { s.Task.MCPServers = []types.MCPServerConfig{{}} },
		"self":            func(s *ExecutionSpec) { s.Run.DelegationTargets[0] = "athena" },
		"duplicate":       func(s *ExecutionSpec) { s.Run.DelegationTargets[0] = "apollo" },
		"personal target": func(s *ExecutionSpec) { s.Run.DelegationTargets[0] = types.PersonalTeammateID },
	} {
		t.Run(name, func(t *testing.T) {
			s := delegationSpec(t)
			mutate(&s)
			for _, tool := range agentToolDefinitionsForExecution(s.Task, s.Run, agentToolDefinitionOptions{}) {
				if tool.Function.Name == AgentToolDelegateToTeammate {
					t.Fatal("advertised tool outside scope")
				}
			}
			if _, ok := delegationRequest(s, delegationCall()); ok {
				t.Fatal("accepted out-of-scope proposal")
			}
		})
	}
	s := delegationSpec(t)
	s.ChatRequirements.ProviderInstance = types.ProviderInstanceIdentity{ID: "replaced", Kind: types.ProviderInstanceIdentityRuntime}
	llm := delegationModel(delegationCall())
	loop := NewAgentLoopExecutor(llm, nil, nil, nil, 2, nil, HTTPRequestPolicy{})
	if _, err := loop.Execute(t.Context(), s); err == nil || llm.calls.Load() != 0 {
		t.Fatal("replaced provider reached")
	}
}

func TestAgentLoop_DelegationRejectsAmbiguousWork(t *testing.T) {
	bad := func(raw string) types.ToolCall { return agentLoopToolCall("call", AgentToolDelegateToTeammate, raw) }
	for _, calls := range [][]types.ToolCall{
		{bad(`{"teammate_id":"third","brief":"do it"}`)},
		{bad(`{"teammate_id":"apollo","brief":" "}`)},
		{bad(`{"teammate_id":"apollo","brief":"do it","model":"override"}`)},
		{bad(`{"teammate_id":"apollo","brief":"one","brief":"two"}`)},
		{bad(`{"teammate_id":"apollo","brief":"\u202edetails"}`)},
		{bad(`{"teammate_id":"apollo","brief":"` + strings.Repeat("é", 1025) + `"}`)},
		{agentLoopToolCall("first", "shell_exec", `{"command":"echo failed"}`), delegationCall()},
	} {
		s := delegationSpec(t)
		shell := &stubExecutor{}
		llm := delegationModel(calls...)
		loop := NewAgentLoopExecutor(llm, shell, nil, nil, 2, []string{AgentToolDelegateToTeammate}, HTTPRequestPolicy{})
		res, err := loop.Execute(t.Context(), s)
		if err != nil || res.Status != "failed" || res.delegationRequest.TeammateID != "" || len(res.PendingApprovals) != 0 || len(shell.calls) != 0 {
			t.Fatalf("invalid delegation: %+v, %v", res, err)
		}
	}
}

func TestAgentLoop_DelegationApprovalAndRecovery(t *testing.T) {
	s := delegationSpec(t)
	s.Task.AgentPresetID = "planner"
	s.Task.AgentPresetToolsEnabled = enabledAgentPresetToolsSnapshot()
	s.Task.AgentPresetApprovalPolicy = types.AgentPresetApprovalRequire
	llm := delegationModel(delegationCall())
	loop := NewAgentLoopExecutor(llm, nil, nil, nil, 2, nil, HTTPRequestPolicy{})
	res, err := loop.Execute(t.Context(), s)
	if err != nil || res.Status != "awaiting_approval" || res.delegationRequest.TeammateID != "" || len(res.PendingApprovals) != 1 {
		t.Fatalf("gate: %+v %v", res, err)
	}
	a := res.PendingApprovals[0]
	if !a.ActionSummaryIncomplete || !strings.Contains(mustJSON(t, a.ActionSummary), "apollo") || strings.Contains(mustJSON(t, a.ActionSummary), "Review the edits.") {
		t.Fatalf("unsafe summary: %+v", a)
	}
	conversation := findArtifactByKind(res.Artifacts, "agent_conversation")
	if conversation == nil {
		t.Fatal("missing approval checkpoint")
	}
	s.ResumeCheckpoint = &ResumeCheckpoint{
		SourceRunID: s.Run.ID, SameRun: true, AgentConversation: json.RawMessage(conversation.ContentText),
		ThisRunModelCallCount: 1, PendingToolCallsOriginRunID: s.Run.ID, PendingToolCallsOriginModelCallIndex: 1,
		PendingToolCallsApproved: true,
	}
	res, err = loop.Execute(t.Context(), s)
	if err != nil || res.Status != "completed" || res.delegationRequest.TeammateID != "apollo" || llm.calls.Load() != 1 {
		t.Fatalf("approved: %+v %v", res, err)
	}
	s.Task.AgentPresetApprovalPolicy = types.AgentPresetApprovalBlock
	llm = &scriptedLLM{responses: []*types.ChatResponse{makeChatResp(makeAssistantMsg("Cannot delegate."))}}
	loop = NewAgentLoopExecutor(llm, nil, nil, nil, 3, agentLoopGatedTools(map[string]struct{}{"all_tools": {}}), HTTPRequestPolicy{})
	res, err = loop.Execute(t.Context(), s)
	if err != nil || res.Status != "completed" || res.delegationRequest.TeammateID != "" || llm.calls.Load() != 1 {
		t.Fatalf("block bypassed: %+v %v", res, err)
	}
}
