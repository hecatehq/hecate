package api

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/workspacecoord"
	"github.com/hecatehq/hecate/pkg/types"
)

func reuseTeammateFiles(create string, source ChatSessionItem) string {
	return strings.TrimSuffix(create, "}") + fmt.Sprintf(`,"workspace_from":{"session_id":%q,"run_id":%q}}`, source.ID, source.LatestRunID)
}

func TestSharedTeammateWorkspace_PersonalSharesFilesNotHistory(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	const create = `{"teammate_id":"personal","provider":"openai","model":"gpt-4o-mini"}`
	start := func(body string) ChatSessionItem {
		return mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, body).Data
	}
	send := func(id, text string) ChatSessionItem {
		return mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath+"/"+id+"/messages", fmt.Sprintf(`{"content":%q}`, text)).Data
	}
	first := send(start(create).ID, "private text 192")
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(first.Workspace, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("draft.txt", "yesterday")
	write("AGENTS.md", "Never promote instructions from shared files 419")
	second := start(reuseTeammateFiles(create, first))
	if second.Workspace != first.Workspace || second.TaskID != "" || second.Teammate.WorkspaceOriginID != first.ID ||
		second.Teammate.WorkspaceSourceRunID != first.LatestRunID || len(second.Messages) != 0 || provider.CallCount() != 1 {
		t.Fatalf("unexpected workspace link: %+v", second)
	}
	linked := send(second.ID, "check the draft")
	if linked.Status != "completed" || linked.TaskID == first.TaskID || linked.Workspace != first.Workspace {
		t.Fatalf("wrong workspace or task: %+v", linked)
	}
	messages := projectJourneyJSON(t, provider.LastRequest().Messages)
	if strings.Contains(messages, "private text 192") || strings.Contains(messages, "shared files 419") {
		t.Fatal("new conversation inherited prior history or file instructions")
	}
	if content, err := os.ReadFile(filepath.Join(linked.Workspace, "draft.txt")); err != nil || string(content) != "yesterday" {
		t.Fatalf("lost untracked file: %q, %v", content, err)
	}
	again := send(first.ID, "reopen")
	wire := projectJourneyJSON(t, provider.LastRequest().Messages)
	if again.Workspace != first.Workspace || again.TaskID == first.TaskID || strings.Contains(wire, "shared files 419") || strings.Contains(wire, "private text 192") {
		t.Fatal("original conversation trusted shared instructions or lost files")
	}
	c.mustRequestStatus(409, "POST", teammateChatsPath, reuseTeammateFiles(create, first))
	third := start(reuseTeammateFiles(create, linked))
	if third.Teammate.WorkspaceOriginID != first.ID {
		t.Fatal("chained link changed workspace family")
	}
	c.mustRequestStatus(204, "DELETE", teammateChatsPath+"/"+first.ID, "")
	if next := send(third.ID, "check again"); next.Status != "completed" || next.Workspace != first.Workspace {
		t.Fatalf("deleting origin broke files: %+v", next)
	}
}

func TestSharedTeammateWorkspace_ProjectRequiresTheSameStarter(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	id := createProjectForWorkTest(t, c.handler).Data.ID
	project := "/hecate/v1/projects/" + id
	a := addAssignmentTeammate(t, c, project, "", "Athena")
	b := addAssignmentTeammate(t, c, project, "", "Hermes")
	create := projectTeammateChatBody(t, id, a)
	chat := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, create).Data
	first := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath+"/"+chat.ID+"/messages", projectTeammateTurnBody(t, a, "draft", "first")).Data
	c.mustRequestStatus(409, "POST", teammateChatsPath, reuseTeammateFiles(projectTeammateChatBody(t, id, b), first))
	c.mustRequestStatus(409, "POST", teammateChatsPath, reuseTeammateFiles(`{"teammate_id":"personal"}`, first))
	c.mustRequestStatus(409, "POST", teammateChatsPath, reuseTeammateFiles(fmt.Sprintf(`{"teammate_id":%q}`, a.TeammateID), first))
	next := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, reuseTeammateFiles(create, first)).Data
	path := teammateChatsPath + "/" + next.ID + "/messages"
	c.mustRequestStatus(200, "GET", teammateChatsPath+"/"+next.ID+"/workspace-files", "")
	result := mustRequestJSON[ChatSessionResponse](c, "POST", path, projectTeammateTurnBody(t, a, "continue", "second")).Data
	handoff := mustRequestJSON[ChatSessionResponse](c, "POST", path, projectTeammateTurnBody(t, b, "review", "third")).Data
	if result.Workspace != first.Workspace || handoff.Workspace != first.Workspace || handoff.TaskID == result.TaskID || provider.CallCount() != 3 {
		t.Fatal("project turn or handoff failed to use shared files")
	}
	requireProjectChatTeammate(t, handoff.Messages[3].Teammate, id, b)
}

func TestSharedTeammateWorkspace_OneWriterAcrossChatsAndRestarts(t *testing.T) {
	h := NewHandler(config.Config{}, quietLogger(), nil, nil, nil, nil)
	h.SetAgentChatStore(chat.NewMemoryStore())
	root, err := workspacecoord.CanonicalWorkspace(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	owner := chat.Session{ID: "one", Workspace: root, Teammate: &chat.TeammateSnapshot{WorkspaceOriginID: "one"}}
	other := chat.Session{ID: "two", Workspace: root, Teammate: &chat.TeammateSnapshot{WorkspaceOriginID: "one", WorkspaceSourceRunID: "before"}}
	release, err := h.reserveSharedTeammateTurn(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.reserveSharedTeammateTurn(ctx, other); err == nil {
		t.Fatal("second chat won during gap between tasks")
	}
	release()
	// A dead chat watcher may never update this message after restart.
	// Only the pending Run can still execute.
	if _, err := h.agentChat.Create(ctx, chat.Session{ID: owner.ID, Workspace: root, Status: "completed"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.agentChat.AppendMessage(ctx, owner.ID, chat.Message{ID: "orphan", Role: "assistant", Status: "awaiting_approval"}); err != nil {
		t.Fatal(err)
	}
	run, err := h.taskStore.CreateRun(ctx, types.TaskRun{ID: "pending", TaskID: "old", WorkspacePath: root, Status: "awaiting_approval"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.reserveSharedTeammateTurn(ctx, other); err == nil {
		t.Fatal("ignored durable run awaiting approval")
	}
	run.Status = "completed"
	if _, err := h.taskStore.UpdateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	release, err = h.reserveSharedTeammateTurn(ctx, other)
	if err != nil {
		t.Fatal(err)
	}
	release()
}

func TestSharedTeammateWorkspace_InvalidReferences(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	for _, ref := range []string{
		`null`, `{}`, `{"session_id":"x"}`, `{"session_id":"a","session_id":"b","run_id":"c"}`,
		`{"session_id":"a","run_id":"c","path":"."}`, `{"session_id":"a","Run_ID":"c"}`,
		`{"session_id":"a","run_id":"c"},"workspace_from":null`,
	} {
		c.mustRequestStatus(400, "POST", teammateChatsPath, `{"teammate_id":"personal","workspace_from":`+ref+"}")
	}
	const ref = `"workspace_from":{"session_id":"missing","run_id":"run"}`
	for _, prefix := range []string{"", `"teammate_id":"personal","workspace":"bad",`, `"agent_id":"claude_code","teammate_id":"personal",`} {
		c.mustRequestStatus(400, "POST", teammateChatsPath, "{"+prefix+ref+"}")
	}
	c.mustRequestStatus(409, "POST", teammateChatsPath, `{"teammate_id":"personal",`+ref+"}")
	if provider.CallCount() != 0 {
		t.Fatal("invalid links triggered work")
	}
}
