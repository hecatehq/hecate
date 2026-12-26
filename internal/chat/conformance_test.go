package chat

import "testing"

// StoreFactory builds a fresh Store for one conformance subtest.
// Each subtest gets its own factory invocation so backends with
// per-instance state (sqlite file under t.TempDir, fresh memory
// map) start clean. The factory is t.Helper()-friendly and may use
// t.Cleanup for teardown.
type StoreFactory func(t *testing.T) Store

// RunConformanceTests exercises every Store-interface contract
// against the backend the factory produces. Memory + sqlite invoke
// this with their own factory; new backends added later only need
// to supply a factory + one entry-point test, not duplicate every
// case body.
//
// Per-backend tests that exercise something the contract doesn't
// describe (sqlite file-on-disk reopen, sqlite-specific
// reconcile-across-instances) stay as standalone tests in their
// backend's _test.go.
func RunConformanceTests(t *testing.T, name string, factory StoreFactory) {
	t.Helper()
	t.Run(name+"/WorkspaceSkillsRoundTrip", func(t *testing.T) { runStoreWorkspaceSkillsRoundTrip(t, factory(t)) })
	t.Run(name+"/Lifecycle", func(t *testing.T) {
		t.Parallel()
		runStoreLifecycle(t, factory(t))
	})
	t.Run(name+"/ReconcileInterruptedTurns", func(t *testing.T) {
		t.Parallel()
		runStoreReconcileInterruptedTurns(t, factory(t))
	})
	for _, status := range []string{"queued", "running", "awaiting_approval"} {
		t.Run(name+"/ReconcileGoal/"+status, func(t *testing.T) {
			t.Parallel()
			runStoreReconcileGoal(t, factory(t), status)
		})
	}
	t.Run(name+"/DoesNotHydrateTaskIDForAnonymousAgentSegment", func(t *testing.T) {
		t.Parallel()
		runStoreDoesNotHydrateTaskIDForAnonymousAgentSegment(t, factory(t))
	})
	t.Run(name+"/DeepCopiesConfigOptions", func(t *testing.T) {
		t.Parallel()
		runStoreDeepCopiesConfigOptions(t, factory(t))
	})
	t.Run(name+"/AgentPresetSnapshotRoundTrip", func(t *testing.T) {
		t.Parallel()
		runStoreAgentPresetSnapshotRoundTrip(t, factory(t))
	})
	t.Run(name+"/PersonalTeammate", func(t *testing.T) {
		t.Parallel()
		runStorePersonalTeammate(t, factory(t))
	})
	t.Run(name+"/SharedTeammateWorkspace", func(t *testing.T) {
		t.Parallel()
		runStoreSharedTeammateWorkspace(t, factory(t))
	})
	t.Run(name+"/ProjectTeammate", func(t *testing.T) {
		t.Parallel()
		runStoreProjectTeammate(t, factory(t))
	})
	t.Run(name+"/GoalInbox", func(t *testing.T) {
		t.Parallel()
		runStoreGoalInbox(t, factory(t))
	})
	t.Run(name+"/AvailableCommandsRoundTrip", func(t *testing.T) {
		t.Parallel()
		runStoreAvailableCommandsRoundTrip(t, factory(t))
	})
	t.Run(name+"/AvailableCommandsAuthorityRoundTrip", func(t *testing.T) {
		t.Parallel()
		runStoreAvailableCommandsAuthorityRoundTrip(t, factory(t))
	})
	t.Run(name+"/AgentInfoRoundTrip", func(t *testing.T) {
		t.Parallel()
		runStoreAgentInfoRoundTrip(t, factory(t))
	})
	t.Run(name+"/AgentFailureRoundTrip", func(t *testing.T) {
		t.Parallel()
		runStoreAgentFailureRoundTrip(t, factory(t))
	})
	t.Run(name+"/MCPServersRoundTrip", func(t *testing.T) {
		t.Parallel()
		runStoreMCPServersRoundTrip(t, factory(t))
	})
	t.Run(name+"/ContextSummaryRoundTrip", func(t *testing.T) {
		t.Parallel()
		runStoreContextSummaryRoundTrip(t, factory(t))
	})
	t.Run(name+"/DeleteByProjectID", func(t *testing.T) {
		t.Parallel()
		runStoreDeleteByProjectID(t, factory(t))
	})
	t.Run(name+"/ToolsEnabledRoundTrip", func(t *testing.T) {
		t.Parallel()
		runStoreToolsEnabledRoundTrip(t, factory(t))
	})
	t.Run(name+"/HistoryBoundary", func(t *testing.T) {
		t.Parallel()
		store := factory(t)
		ctx := t.Context()
		s, err := store.Create(ctx, Session{ID: "history", AgentID: DefaultAgentID})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.AppendMessage(ctx, s.ID, Message{ID: "private", Role: "assistant", HistoryBoundary: true}); err != nil {
			t.Fatal(err)
		}
		var found bool
		if _, err := store.UpdateMessage(ctx, s.ID, "private", func(m *Message) { found = m.HistoryBoundary; m.Status = "completed" }); err != nil {
			t.Fatal(err)
		}
		got, ok, err := store.Get(ctx, s.ID)
		if err != nil || !ok || !found || len(got.Messages) != 1 || !got.Messages[0].HistoryBoundary {
			t.Fatalf("privacy boundary lost on update or reload: %v", err)
		}
	})
	t.Run(name+"/DelegationRequestRoundTrip", func(t *testing.T) {
		t.Parallel()
		store := factory(t)
		ctx := t.Context()
		s, err := store.Create(ctx, Session{ID: "delegation", AgentID: DefaultAgentID})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.AppendMessage(ctx, s.ID, Message{ID: "lead", Role: "assistant", Status: "running"}); err != nil {
			t.Fatal(err)
		}
		if _, err := store.UpdateMessage(ctx, s.ID, "lead", func(m *Message) {
			m.Status = "completed"
			m.Context.DelegationRequested = true
		}); err != nil {
			t.Fatal(err)
		}
		got, ok, err := store.Get(ctx, s.ID)
		if err != nil || !ok || len(got.Messages) != 1 || !got.Messages[0].Context.DelegationRequested {
			t.Fatalf("intermediate lead marker lost on update or reload: %v", err)
		}
	})
	t.Run(name+"/MessageAttachmentsRoundTrip", func(t *testing.T) {
		t.Parallel()
		runStoreMessageAttachmentsRoundTrip(t, factory(t))
	})
	t.Run(name+"/ActivityOnlyUpdateDoesNotReprojectSessionStatus", func(t *testing.T) {
		t.Parallel()
		runStoreActivityOnlyUpdateDoesNotReprojectSessionStatus(t, factory(t))
	})
	t.Run(name+"/ActivityStepProvenanceRoundTrip", func(t *testing.T) {
		t.Parallel()
		runStoreActivityStepProvenanceRoundTrip(t, factory(t))
	})
	t.Run(name+"/MessageRequestIdempotency", func(t *testing.T) {
		t.Parallel()
		runStoreMessageRequestIdempotency(t, factory(t))
	})
	t.Run(name+"/MessageRequestLeaseRenewal", func(t *testing.T) {
		t.Parallel()
		runStoreMessageRequestLeaseRenewal(t, factory(t))
	})
	t.Run(name+"/TaskRunLinkAtomic", func(t *testing.T) {
		t.Parallel()
		runStoreTaskRunLinkAtomic(t, factory(t))
	})
	t.Run(name+"/WorkspaceOwnerSummaries", func(t *testing.T) {
		t.Parallel()
		runStoreWorkspaceOwnerSummaries(t, factory(t))
	})
}
