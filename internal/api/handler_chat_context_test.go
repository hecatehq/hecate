package api

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatcontext"
	"github.com/hecatehq/hecate/internal/memory"
	"github.com/hecatehq/hecate/internal/projects"
	"github.com/hecatehq/hecate/internal/projectskills"
	"github.com/hecatehq/hecate/internal/projectwork"
	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestChatContextPacketsUseVisibleTranscriptCount(t *testing.T) {
	session := chat.Session{
		ID:        "chat_1",
		Workspace: "/tmp/hecate",
		Messages: []chat.Message{
			{ID: "sys", Role: "system", Content: "hidden"},
			{ID: "u1", Role: "user", Content: "first"},
			{ID: "a1", Role: "assistant", Content: "done", Status: "completed"},
			{ID: "a2", Role: "assistant", Content: "still running", Status: "running"},
			{ID: "empty", Role: "user", Content: "   "},
		},
	}

	packets := []struct {
		name   string
		packet chat.ContextPacket
	}{
		{
			name:   "direct model",
			packet: (&Handler{}).directModelContextPacket(context.Background(), session, "ollama", "llama3.1:8b", "system"),
		},
		{
			name:   "hecate task",
			packet: (&Handler{}).hecateTaskContextPacket(context.Background(), session, "ollama", "llama3.1:8b", "system", hecateTaskContextOptions{}),
		},
		{
			name:   "external agent",
			packet: (&Handler{}).externalAgentContextPacket(context.Background(), session, "Cursor Agent"),
		},
	}

	for _, tc := range packets {
		t.Run(tc.name, func(t *testing.T) {
			if tc.packet.MessageCount != 3 {
				t.Fatalf("MessageCount = %d, want 3 visible terminal messages including current user turn", tc.packet.MessageCount)
			}
			assertContextItem(t, tc.packet, "transcript", contextTrustRuntimeState, "chat.transcript")
		})
	}
}

func TestChatContextPacketsIncludeEnabledProjectSources(t *testing.T) {
	ctx := context.Background()
	projectStore := newContextPacketProjectStore(t, ctx)
	handler := &Handler{projects: projectStore}
	session := chat.Session{
		ID:        "chat_1",
		ProjectID: "proj_1",
		Workspace: "/tmp/hecate",
		Messages:  []chat.Message{{ID: "u1", Role: "user", Content: "first"}},
	}

	packets := []struct {
		name   string
		packet chat.ContextPacket
	}{
		{
			name:   "direct model",
			packet: handler.directModelContextPacket(ctx, session, "ollama", "llama3.1:8b", ""),
		},
		{
			name:   "hecate task",
			packet: handler.hecateTaskContextPacket(ctx, session, "ollama", "llama3.1:8b", "", hecateTaskContextOptions{}),
		},
		{
			name:   "external agent",
			packet: handler.externalAgentContextPacket(ctx, session, "Cursor Agent"),
		},
	}

	for _, tc := range packets {
		t.Run(tc.name, func(t *testing.T) {
			assertContextSource(t, tc.packet, chat.ContextSource{
				Kind:   "workspace_doc",
				Label:  "README",
				Detail: "README.md",
				Trust:  "project",
			})
			assertContextItem(t, tc.packet, "workspace_doc", contextTrustWorkspaceGuidance, "README.md")
			readme := findContextItemByOrigin(tc.packet, "README.md")
			if readme == nil || readme.Included {
				t.Fatalf("README source item = %+v, want visible-only source metadata for chat packets", readme)
			}
			if !strings.Contains(readme.InclusionReason, "source") || !(strings.Contains(readme.InclusionReason, "not loaded") || strings.Contains(readme.InclusionReason, "not inject")) {
				t.Fatalf("README source reason = %q, want source-body boundary", readme.InclusionReason)
			}
			assertContextSource(t, tc.packet, chat.ContextSource{
				Kind:   "project_notes",
				Label:  "docs/notes.md",
				Detail: "docs/notes.md",
				Trust:  "project",
			})
			assertContextItem(t, tc.packet, "project_notes", contextTrustWorkspaceGuidance, "docs/notes.md")
			for _, source := range tc.packet.Sources {
				if source.Detail == "private.md" {
					t.Fatalf("disabled project context source was included: %+v", source)
				}
			}
			for _, item := range tc.packet.Items {
				if item.Origin == "private.md" {
					t.Fatalf("disabled project context item was included: %+v", item)
				}
			}
		})
	}
}

func TestChatContextPacketsIncludeEnabledProjectMemory(t *testing.T) {
	ctx := context.Background()
	memoryStore := memory.NewMemoryStore()
	if _, err := memoryStore.Create(ctx, memory.Entry{
		ID:         "mem_operator",
		ProjectID:  "proj_1",
		Title:      "Commit style",
		Body:       "Use conventional commits.",
		TrustLabel: memory.TrustLabelOperatorMemory,
		SourceKind: memory.SourceKindOperator,
		Enabled:    true,
	}); err != nil {
		t.Fatalf("Create operator memory: %v", err)
	}
	if _, err := memoryStore.Create(ctx, memory.Entry{
		ID:         "mem_generated",
		ProjectID:  "proj_1",
		Title:      "Handoff summary",
		Body:       "Generated summary content.",
		TrustLabel: "generated_summary",
		SourceKind: "handoff",
		SourceID:   "art_1",
		Enabled:    true,
	}); err != nil {
		t.Fatalf("Create generated memory: %v", err)
	}
	if _, err := memoryStore.Create(ctx, memory.Entry{
		ID:        "mem_disabled",
		ProjectID: "proj_1",
		Title:     "Disabled",
		Body:      "Do not include.",
		Enabled:   false,
	}); err != nil {
		t.Fatalf("Create disabled memory: %v", err)
	}
	projectStore := projects.NewMemoryStore()
	if _, err := projectStore.Create(ctx, projects.Project{ID: "proj_1", Name: "Hecate"}); err != nil {
		t.Fatalf("Create project: %v", err)
	}
	handler := &Handler{memory: memoryStore, projects: projectStore}
	session := chat.Session{
		ID:        "chat_1",
		ProjectID: "proj_1",
		Workspace: "/tmp/hecate",
		Messages:  []chat.Message{{ID: "u1", Role: "user", Content: "first"}},
	}

	packets := []struct {
		name           string
		packet         chat.ContextPacket
		memoryIncluded bool
	}{
		{
			name:           "direct model",
			packet:         handler.directModelContextPacket(ctx, session, "ollama", "llama3.1:8b", ""),
			memoryIncluded: true,
		},
		{
			name:           "hecate task",
			packet:         handler.hecateTaskContextPacket(ctx, session, "ollama", "llama3.1:8b", "", hecateTaskContextOptions{}),
			memoryIncluded: true,
		},
		{
			name:           "external agent",
			packet:         handler.externalAgentContextPacket(ctx, session, "Cursor Agent"),
			memoryIncluded: false,
		},
	}

	for _, tc := range packets {
		t.Run(tc.name, func(t *testing.T) {
			operator := findContextItemByOrigin(tc.packet, "mem_operator")
			if operator == nil {
				t.Fatalf("operator memory item not found: %+v", tc.packet.Items)
			}
			if operator.TrustLevel != contextTrustOperatorMemory || operator.Body != "Use conventional commits." {
				t.Fatalf("operator memory item = %+v, want operator_memory body snapshot", *operator)
			}
			if operator.Included != tc.memoryIncluded {
				t.Fatalf("operator memory Included = %v, want %v for %s", operator.Included, tc.memoryIncluded, tc.name)
			}
			generated := findContextItemByOrigin(tc.packet, "mem_generated")
			if generated == nil {
				t.Fatalf("generated memory item not found: %+v", tc.packet.Items)
			}
			if generated.TrustLevel != "generated_summary" || generated.Body != "Generated summary content." {
				t.Fatalf("generated memory item = %+v, want generated_summary body snapshot", *generated)
			}
			if generated.Included != tc.memoryIncluded {
				t.Fatalf("generated memory Included = %v, want %v for %s", generated.Included, tc.memoryIncluded, tc.name)
			}
			if findContextItemByOrigin(tc.packet, "mem_disabled") != nil {
				t.Fatalf("disabled memory was included: %+v", tc.packet.Items)
			}
			if tc.memoryIncluded {
				policy := findContextItemByOrigin(tc.packet, "chat.project_prompt_context")
				if policy == nil || !policy.Included {
					t.Fatalf("chat project prompt policy item = %+v, want included Hecate-owned chat policy", policy)
				}
				if !strings.Contains(policy.Body, "bounded accepted project memory bodies") || !strings.Contains(policy.Body, "source file bodies") {
					t.Fatalf("chat project prompt policy body = %q, want content boundary", policy.Body)
				}
			}
		})
	}
}

func TestChatContextPacketsMarkOverflowProjectMemoryVisibleOnly(t *testing.T) {
	ctx := context.Background()
	memoryStore := memory.NewMemoryStore()
	base := time.Date(2026, 6, 17, 12, 0, 0, 0, time.UTC)
	for idx := 0; idx < projectChatPromptMemoryMaxItems+1; idx++ {
		id := fmt.Sprintf("mem_%02d", idx)
		if _, err := memoryStore.Create(ctx, memory.Entry{
			ID:         id,
			ProjectID:  "proj_1",
			Title:      fmt.Sprintf("Memory %02d", idx),
			Body:       fmt.Sprintf("Memory body %02d.", idx),
			TrustLabel: memory.TrustLabelOperatorMemory,
			SourceKind: memory.SourceKindOperator,
			Enabled:    true,
			CreatedAt:  base.Add(-time.Duration(idx) * time.Minute),
			UpdatedAt:  base.Add(-time.Duration(idx) * time.Minute),
		}); err != nil {
			t.Fatalf("Create memory %s: %v", id, err)
		}
	}
	projectStore := projects.NewMemoryStore()
	if _, err := projectStore.Create(ctx, projects.Project{ID: "proj_1", Name: "Hecate"}); err != nil {
		t.Fatalf("Create project: %v", err)
	}
	handler := &Handler{memory: memoryStore, projects: projectStore}
	packet := handler.directModelContextPacket(ctx, chat.Session{
		ID:        "chat_1",
		ProjectID: "proj_1",
		Messages:  []chat.Message{{ID: "u1", Role: "user", Content: "first"}},
	}, "ollama", "llama3.1:8b", "")

	included := 0
	for _, item := range packet.Items {
		if item.Kind == "memory" && item.Included {
			included++
		}
	}
	if included != projectChatPromptMemoryMaxItems {
		t.Fatalf("included memory count = %d, want %d", included, projectChatPromptMemoryMaxItems)
	}
	overflow := findContextItemByOrigin(packet, "mem_04")
	if overflow == nil {
		t.Fatalf("overflow memory item not found: %+v", packet.Items)
	}
	if overflow.Included {
		t.Fatalf("overflow memory Included = true, want visible-only")
	}
	if !strings.Contains(overflow.InclusionReason, "omitted from the bounded Hecate-owned chat prompt") {
		t.Fatalf("overflow memory reason = %q, want bounded prompt omission", overflow.InclusionReason)
	}
}

func TestChatContextPacketsIncludeProjectSkillAndWorkMetadata(t *testing.T) {
	ctx := context.Background()
	skillStore := projectskills.NewMemoryStore()
	if _, err := skillStore.UpsertDiscovered(ctx, "proj_1", []projectskills.Skill{
		{
			ID:          "backend",
			ProjectID:   "proj_1",
			Title:       "Backend Skill",
			Description: "Build backend changes.",
			Path:        ".hecate/skills/backend/SKILL.md",
			Enabled:     true,
		},
		{
			ID:          "disabled",
			ProjectID:   "proj_1",
			Title:       "Disabled Skill",
			Description: "Do not include.",
			Path:        ".hecate/skills/disabled/SKILL.md",
			Enabled:     false,
		},
	}); err != nil {
		t.Fatalf("UpsertDiscovered skills: %v", err)
	}
	workStore := projectwork.NewMemoryStore()
	if _, err := workStore.CreateWorkItem(ctx, projectwork.WorkItem{
		ID:          "work_chat",
		ProjectID:   "proj_1",
		Title:       "Project chat context",
		Brief:       "Make linked chat aware of project work state.",
		Status:      projectwork.WorkItemStatusReady,
		Priority:    "high",
		OwnerRoleID: "architect",
	}); err != nil {
		t.Fatalf("CreateWorkItem: %v", err)
	}
	if _, err := workStore.CreateWorkItem(ctx, projectwork.WorkItem{
		ID:        "work_done",
		ProjectID: "proj_1",
		Title:     "Already done",
		Brief:     "Completed work should not enter active chat context.",
		Status:    projectwork.WorkItemStatusDone,
	}); err != nil {
		t.Fatalf("Create done work item: %v", err)
	}
	if _, err := workStore.CreateAssignment(ctx, projectwork.Assignment{
		ID:         "asgn_chat",
		ProjectID:  "proj_1",
		WorkItemID: "work_chat",
		RoleID:     "architect",
		DriverKind: projectwork.AssignmentDriverHecateTask,
		Status:     projectwork.AssignmentStatusQueued,
	}); err != nil {
		t.Fatalf("CreateAssignment: %v", err)
	}
	if _, err := workStore.CreateAssignment(ctx, projectwork.Assignment{
		ID:         "asgn_done",
		ProjectID:  "proj_1",
		WorkItemID: "work_chat",
		RoleID:     "reviewer_qa",
		DriverKind: projectwork.AssignmentDriverHecateTask,
		Status:     projectwork.AssignmentStatusCompleted,
	}); err != nil {
		t.Fatalf("Create completed assignment: %v", err)
	}
	projectStore := projects.NewMemoryStore()
	if _, err := projectStore.Create(ctx, projects.Project{ID: "proj_1", Name: "Hecate"}); err != nil {
		t.Fatalf("Create project: %v", err)
	}
	handler := &Handler{projects: projectStore, projectSkills: skillStore, projectWork: workStore}
	session := chat.Session{
		ID:        "chat_1",
		ProjectID: "proj_1",
		Workspace: "/tmp/hecate",
		Messages:  []chat.Message{{ID: "u1", Role: "user", Content: "first"}},
	}

	packets := []struct {
		name   string
		packet chat.ContextPacket
	}{
		{
			name:   "direct model",
			packet: handler.directModelContextPacket(ctx, session, "ollama", "llama3.1:8b", ""),
		},
		{
			name:   "hecate task",
			packet: handler.hecateTaskContextPacket(ctx, session, "ollama", "llama3.1:8b", "", hecateTaskContextOptions{}),
		},
	}

	for _, tc := range packets {
		t.Run(tc.name, func(t *testing.T) {
			skills := findContextItem(tc.packet, "project_skills")
			if skills == nil {
				t.Fatalf("project skills item not found: %+v", tc.packet.Items)
			}
			if skills.TrustLevel != projectskills.TrustWorkspaceSkill || !skills.Included {
				t.Fatalf("project skills item = %+v, want included workspace skill metadata", *skills)
			}
			if !strings.Contains(skills.Body, "Backend Skill (backend): Build backend changes. Path: .hecate/skills/backend/SKILL.md") {
				t.Fatalf("project skills body = %q, want backend metadata", skills.Body)
			}
			if strings.Contains(skills.Body, "Disabled Skill") {
				t.Fatalf("project skills body included disabled skill: %q", skills.Body)
			}

			work := findContextItem(tc.packet, "project_work")
			if work == nil {
				t.Fatalf("project work item not found: %+v", tc.packet.Items)
			}
			if work.TrustLevel != contextTrustProject || !work.Included {
				t.Fatalf("project work item = %+v, want included project work metadata", *work)
			}
			for _, want := range []string{
				"Shown active work item status counts: ready=1",
				"Work item Project chat context (work_chat): status=ready, priority=high, owner_role=architect",
				"Brief: Make linked chat aware of project work state.",
				"Assignment asgn_chat: work_item=work_chat, role=architect, status=queued, driver=hecate_task",
			} {
				if !strings.Contains(work.Body, want) {
					t.Fatalf("project work body missing %q:\n%s", want, work.Body)
				}
			}
			for _, excluded := range []string{"work_done", "asgn_done"} {
				if strings.Contains(work.Body, excluded) {
					t.Fatalf("project work body included inactive work %q:\n%s", excluded, work.Body)
				}
			}
		})
	}
}

func TestProjectChatWorkSnapshotUsesActiveBoundedLists(t *testing.T) {
	ctx := context.Background()
	workStore := projectwork.NewMemoryStore()
	for idx := 0; idx < projectChatPromptWorkMaxItems+1; idx++ {
		workID := fmt.Sprintf("work_%02d", idx)
		if _, err := workStore.CreateWorkItem(ctx, projectwork.WorkItem{
			ID:        workID,
			ProjectID: "proj_1",
			Title:     fmt.Sprintf("Active work %02d", idx),
			Status:    projectwork.WorkItemStatusReady,
		}); err != nil {
			t.Fatalf("CreateWorkItem(%s): %v", workID, err)
		}
	}
	if _, err := workStore.CreateWorkItem(ctx, projectwork.WorkItem{
		ID:        "work_done",
		ProjectID: "proj_1",
		Title:     "Done work",
		Status:    projectwork.WorkItemStatusDone,
	}); err != nil {
		t.Fatalf("Create done work item: %v", err)
	}
	for idx := 0; idx < projectChatPromptAssignmentMaxItems+1; idx++ {
		assignmentID := fmt.Sprintf("asgn_%02d", idx)
		if _, err := workStore.CreateAssignment(ctx, projectwork.Assignment{
			ID:         assignmentID,
			ProjectID:  "proj_1",
			WorkItemID: "work_00",
			RoleID:     "architect",
			Status:     projectwork.AssignmentStatusQueued,
		}); err != nil {
			t.Fatalf("CreateAssignment(%s): %v", assignmentID, err)
		}
	}
	if _, err := workStore.CreateAssignment(ctx, projectwork.Assignment{
		ID:         "asgn_completed",
		ProjectID:  "proj_1",
		WorkItemID: "work_00",
		RoleID:     "reviewer_qa",
		Status:     projectwork.AssignmentStatusCompleted,
	}); err != nil {
		t.Fatalf("Create completed assignment: %v", err)
	}

	snapshot := (&Handler{projectWork: workStore}).projectChatWorkSnapshot(ctx, "proj_1")
	if len(snapshot.WorkItems) != projectChatPromptWorkMaxItems || !snapshot.WorkItemsTruncated {
		t.Fatalf("work snapshot = len %d truncated %v, want max %d with truncation", len(snapshot.WorkItems), snapshot.WorkItemsTruncated, projectChatPromptWorkMaxItems)
	}
	if len(snapshot.Assignments) != projectChatPromptAssignmentMaxItems || !snapshot.AssignmentsTruncated {
		t.Fatalf("assignment snapshot = len %d truncated %v, want max %d with truncation", len(snapshot.Assignments), snapshot.AssignmentsTruncated, projectChatPromptAssignmentMaxItems)
	}
	body := projectChatWorkHintText(snapshot, projectChatPromptWorkMaxItems, projectChatPromptAssignmentMaxItems)
	for _, want := range []string{
		"Additional active work items omitted.",
		"Additional active assignments omitted.",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("snapshot body missing %q:\n%s", want, body)
		}
	}
	for _, excluded := range []string{"work_done", "asgn_completed"} {
		if strings.Contains(body, excluded) {
			t.Fatalf("snapshot body included inactive record %q:\n%s", excluded, body)
		}
	}
}

func TestChatContextPacketsItemizeVisibleRuntimeMetadata(t *testing.T) {
	session := chat.Session{
		ID:        "chat_1",
		Workspace: "/tmp/hecate",
		Messages:  []chat.Message{{ID: "u1", Role: "user", Content: "first"}},
	}
	packet := (&Handler{}).hecateTaskContextPacket(context.Background(), session, "ollama", "llama3.1:8b", "system", hecateTaskContextOptions{forceNewTask: true})

	assertContextItem(t, packet, "system_prompt", contextTrustSystemInstruction, "task.system_prompt")
	assertContextItem(t, packet, "workspace", contextTrustWorkspaceGuidance, "/tmp/hecate")
	assertContextItem(t, packet, "task_runtime", contextTrustRuntimeState, "hecate.task_runtime")
	for _, item := range packet.Items {
		if !item.Included {
			t.Fatalf("context item %q Included = false, want true", item.Kind)
		}
	}
}

func TestUnnamedCodingAgentKeepsContextOrigin(t *testing.T) {
	packet := (&Handler{}).externalAgentContextPacket(context.Background(), chat.Session{}, "")
	item := findContextItem(packet, "external_agent_session")
	if packet.ExecutionMode != "external_agent" || item == nil || item.Origin != "adapter:External agent" || item.Title != "Coding agent ACP session" {
		t.Fatalf("context = %+v, want coding agent label with unchanged source and mode", packet)
	}
}

func TestExternalAgentContextPacketNotesPrivatePromptBoundary(t *testing.T) {
	session := chat.Session{
		ID:        "chat_1",
		Workspace: "/tmp/hecate",
		Messages:  []chat.Message{{ID: "u1", Role: "user", Content: "first"}},
	}
	packet := (&Handler{}).externalAgentContextPacket(context.Background(), session, "Cursor Agent")
	item := findContextItem(packet, "external_agent_session")
	if item == nil {
		t.Fatalf("external_agent_session context item not found: %+v", packet.Items)
	}
	if item.TrustLevel != contextTrustRuntimeState {
		t.Fatalf("external agent item trust level = %q, want %q", item.TrustLevel, contextTrustRuntimeState)
	}
	if !strings.Contains(item.Body, "cannot inspect the coding agent's private prompt") {
		t.Fatalf("external agent item body = %q, want private prompt boundary note", item.Body)
	}
	policy := findContextItemByOrigin(packet, "external_agent.prompt_context")
	if policy == nil {
		t.Fatalf("external-agent prompt policy item not found: %+v", packet.Items)
	}
	if policy.Title != "Coding agent prompt policy" || policy.Included {
		t.Fatalf("coding agent prompt policy = %+v, want inspect-only boundary note", policy)
	}
	if !strings.Contains(policy.Body, "does not inject project memory bodies") || !strings.Contains(policy.Body, "adapter owns any private prompt packing") {
		t.Fatalf("external-agent prompt policy body = %q, want project content boundary", policy.Body)
	}
}

func TestChatMessageContextEndpointReturnsPacket(t *testing.T) {
	ctx := context.Background()
	chatStore := chat.NewMemoryStore()
	if _, err := chatStore.Create(ctx, chat.Session{ID: "chat_1", Title: "Context test"}); err != nil {
		t.Fatalf("Create chat session: %v", err)
	}
	packet := chat.ContextPacket{
		Version:       chatContextPacketVersion,
		ExecutionMode: chat.ExecutionModeHecateTask,
		MessageCount:  1,
		Items: []chat.ContextItem{{
			Kind:            "transcript",
			TrustLevel:      contextTrustRuntimeState,
			Origin:          "chat.transcript",
			Title:           "Chat transcript",
			Included:        true,
			InclusionReason: "test",
		}},
	}
	if _, err := chatStore.AppendMessage(ctx, "chat_1", chat.Message{
		ID:      "msg_1",
		TurnID:  "turn_1",
		Role:    "assistant",
		Content: "done",
		Context: packet,
	}); err != nil {
		t.Fatalf("AppendMessage: %v", err)
	}
	handler := &Handler{agentChat: chatStore}
	server := NewServer(slog.New(slog.NewJSONHandler(io.Discard, nil)), handler)
	client := newAPITestClient(t, server)

	resp := mustRequestJSON[ChatContextPacketResponse](client, http.MethodGet, "/hecate/v1/chat/sessions/chat_1/messages/msg_1/context", "")

	if resp.Object != "context_packet" {
		t.Fatalf("Object = %q, want context_packet", resp.Object)
	}
	if len(resp.Data.Items) != 1 || resp.Data.Items[0].Kind != "transcript" {
		t.Fatalf("context packet items = %+v, want transcript item", resp.Data.Items)
	}
	if resp.Data.Refs == nil || resp.Data.Refs.SessionID != "chat_1" || resp.Data.Refs.TurnID != "turn_1" || resp.Data.Refs.MessageID != "msg_1" || resp.Data.Refs.RunID != "" {
		t.Fatalf("context packet refs = %+v, want chat/turn/message identity without task run", resp.Data.Refs)
	}
}

func TestChatMessageContextEndpointReturnsNotFoundWithoutStoredPacket(t *testing.T) {
	ctx := context.Background()
	chatStore := chat.NewMemoryStore()
	if _, err := chatStore.Create(ctx, chat.Session{ID: "chat_1", Title: "Context test"}); err != nil {
		t.Fatalf("Create chat session: %v", err)
	}
	if _, err := chatStore.AppendMessage(ctx, "chat_1", chat.Message{
		ID:      "msg_user",
		Role:    "user",
		Content: "hello",
	}); err != nil {
		t.Fatalf("AppendMessage: %v", err)
	}
	handler := &Handler{agentChat: chatStore}
	server := NewServer(slog.New(slog.NewJSONHandler(io.Discard, nil)), handler)
	client := newAPITestClient(t, server)

	client.mustRequestStatus(http.StatusNotFound, http.MethodGet, "/hecate/v1/chat/sessions/chat_1/messages/msg_user/context", "")
}

func TestChatMessageContextEndpointReturnsHistoricalSnapshotAfterProjectSourcesChange(t *testing.T) {
	ctx := context.Background()
	projectStore := newContextPacketProjectStore(t, ctx)
	handler := &Handler{projects: projectStore, agentChat: chat.NewMemoryStore()}
	session := chat.Session{
		ID:        "chat_1",
		ProjectID: "proj_1",
		Workspace: "/tmp/hecate",
		Messages:  []chat.Message{{ID: "u1", Role: "user", Content: "first"}},
	}
	if _, err := handler.agentChat.Create(ctx, session); err != nil {
		t.Fatalf("Create chat session: %v", err)
	}
	packet := handler.directModelContextPacket(ctx, session, "ollama", "llama3.1:8b", "")
	if _, err := handler.agentChat.AppendMessage(ctx, session.ID, chat.Message{
		ID:      "msg_1",
		Role:    "assistant",
		Content: "done",
		Context: packet,
	}); err != nil {
		t.Fatalf("AppendMessage: %v", err)
	}
	if _, err := projectStore.Update(ctx, "proj_1", func(project *projects.Project) {
		project.ContextSources[0].Title = "README changed later"
		project.ContextSources[0].Enabled = false
	}); err != nil {
		t.Fatalf("Update project context sources: %v", err)
	}
	server := NewServer(slog.New(slog.NewJSONHandler(io.Discard, nil)), handler)
	client := newAPITestClient(t, server)

	resp := mustRequestJSON[ChatContextPacketResponse](client, http.MethodGet, "/hecate/v1/chat/sessions/chat_1/messages/msg_1/context", "")

	assertRenderedContextItem(t, resp.Data, "workspace_doc", contextTrustWorkspaceGuidance, "README.md")
	for _, item := range resp.Data.Items {
		if item.Title == "README changed later" {
			t.Fatalf("historical context packet was rewritten after project change: %+v", resp.Data.Items)
		}
	}
}

func TestChatMessageContextEndpointReturnsHistoricalSnapshotAfterProjectMemoryChange(t *testing.T) {
	ctx := context.Background()
	memoryStore := memory.NewMemoryStore()
	if _, err := memoryStore.Create(ctx, memory.Entry{
		ID:         "mem_1",
		ProjectID:  "proj_1",
		Title:      "Commit style",
		Body:       "Use conventional commits.",
		TrustLabel: memory.TrustLabelOperatorMemory,
		SourceKind: memory.SourceKindOperator,
		Enabled:    true,
	}); err != nil {
		t.Fatalf("Create project memory: %v", err)
	}
	handler := &Handler{memory: memoryStore, agentChat: chat.NewMemoryStore()}
	session := chat.Session{
		ID:        "chat_1",
		ProjectID: "proj_1",
		Workspace: "/tmp/hecate",
		Messages:  []chat.Message{{ID: "u1", Role: "user", Content: "first"}},
	}
	if _, err := handler.agentChat.Create(ctx, session); err != nil {
		t.Fatalf("Create chat session: %v", err)
	}
	packet := handler.directModelContextPacket(ctx, session, "ollama", "llama3.1:8b", "")
	if _, err := handler.agentChat.AppendMessage(ctx, session.ID, chat.Message{
		ID:      "msg_1",
		Role:    "assistant",
		Content: "done",
		Context: packet,
	}); err != nil {
		t.Fatalf("AppendMessage: %v", err)
	}
	if _, err := memoryStore.Update(ctx, "proj_1", "mem_1", func(entry *memory.Entry) {
		entry.Title = "Changed later"
		entry.Body = "Different text."
		entry.Enabled = false
	}); err != nil {
		t.Fatalf("Update project memory: %v", err)
	}
	server := NewServer(slog.New(slog.NewJSONHandler(io.Discard, nil)), handler)
	client := newAPITestClient(t, server)

	resp := mustRequestJSON[ChatContextPacketResponse](client, http.MethodGet, "/hecate/v1/chat/sessions/chat_1/messages/msg_1/context", "")

	item := findRenderedContextItemByOrigin(resp.Data, "mem_1")
	if item == nil {
		t.Fatalf("memory context item not found: %+v", resp.Data.Items)
	}
	if item.Title != "Commit style" || item.Body != "Use conventional commits." || item.TrustLevel != contextTrustOperatorMemory {
		t.Fatalf("historical memory item = %+v, want original body snapshot", *item)
	}
}

func TestTaskRunContextEndpointReturnsLinkedChatMessagePacket(t *testing.T) {
	ctx := context.Background()
	chatStore := chat.NewMemoryStore()
	taskStore := taskstate.NewMemoryStore()
	task := types.Task{ID: "task_1", OriginKind: "chat", OriginID: "chat_1", Status: "running"}
	run := types.TaskRun{ID: "run_1", TaskID: "task_1", Number: 1, Status: "running"}
	if _, err := taskStore.CreateTask(ctx, task); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if _, err := taskStore.CreateRun(ctx, run); err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if _, err := chatStore.Create(ctx, chat.Session{ID: "chat_1", TaskID: "task_1", LatestRunID: "run_1"}); err != nil {
		t.Fatalf("Create chat session: %v", err)
	}
	if _, err := chatStore.AppendMessage(ctx, "chat_1", chat.Message{
		ID:      "msg_1",
		Role:    "assistant",
		TaskID:  "task_1",
		RunID:   "run_1",
		Content: "done",
		Context: chat.ContextPacket{
			Version:       chatContextPacketVersion,
			ExecutionMode: chat.ExecutionModeHecateTask,
			MessageCount:  1,
			Items: []chat.ContextItem{{
				Kind:       "task_runtime",
				TrustLevel: contextTrustRuntimeState,
				Origin:     "hecate.task_runtime",
				Title:      "Hecate task runtime",
				Included:   true,
			}},
		},
	}); err != nil {
		t.Fatalf("AppendMessage: %v", err)
	}
	handler := &Handler{agentChat: chatStore, taskStore: taskStore}
	server := NewServer(slog.New(slog.NewJSONHandler(io.Discard, nil)), handler)
	client := newAPITestClient(t, server)

	resp := mustRequestJSON[ChatContextPacketResponse](client, http.MethodGet, "/hecate/v1/tasks/task_1/runs/run_1/context", "")

	if resp.Object != "context_packet" {
		t.Fatalf("Object = %q, want context_packet", resp.Object)
	}
	if len(resp.Data.Items) != 1 || resp.Data.Items[0].Kind != "task_runtime" {
		t.Fatalf("context packet items = %+v, want task_runtime item", resp.Data.Items)
	}
}

func TestTaskRunContextEndpointFallbackHydratesSQLiteChatMessages(t *testing.T) {
	ctx := context.Background()
	client, err := storage.NewSQLiteClient(ctx, storage.SQLiteConfig{
		Path:        filepath.Join(t.TempDir(), "hecate.db"),
		TablePrefix: "test",
	})
	if err != nil {
		t.Fatalf("NewSQLiteClient: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })
	chatStore, err := chat.NewSQLiteStore(ctx, client)
	if err != nil {
		t.Fatalf("NewSQLiteStore(chat): %v", err)
	}
	taskStore := taskstate.NewMemoryStore()
	task := types.Task{ID: "task_1", Status: "running"}
	run := types.TaskRun{ID: "run_1", TaskID: "task_1", Number: 1, Status: "running"}
	if _, err := taskStore.CreateTask(ctx, task); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if _, err := taskStore.CreateRun(ctx, run); err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if _, err := chatStore.Create(ctx, chat.Session{ID: "chat_1"}); err != nil {
		t.Fatalf("Create chat session: %v", err)
	}
	if _, err := chatStore.AppendMessage(ctx, "chat_1", chat.Message{
		ID:      "msg_1",
		Role:    "assistant",
		TaskID:  "task_1",
		RunID:   "run_1",
		Content: "done",
		Context: chat.ContextPacket{
			Version:       chatContextPacketVersion,
			ExecutionMode: chat.ExecutionModeHecateTask,
			MessageCount:  1,
			Items: []chat.ContextItem{{
				Kind:       "task_runtime",
				TrustLevel: contextTrustRuntimeState,
				Origin:     "hecate.task_runtime",
				Title:      "Hecate task runtime",
				Included:   true,
			}},
		},
	}); err != nil {
		t.Fatalf("AppendMessage: %v", err)
	}
	handler := &Handler{agentChat: chatStore, taskStore: taskStore}
	server := NewServer(slog.New(slog.NewJSONHandler(io.Discard, nil)), handler)
	clientHTTP := newAPITestClient(t, server)

	resp := mustRequestJSON[ChatContextPacketResponse](clientHTTP, http.MethodGet, "/hecate/v1/tasks/task_1/runs/run_1/context", "")

	if len(resp.Data.Items) != 1 || resp.Data.Items[0].Kind != "task_runtime" {
		t.Fatalf("context packet items = %+v, want task_runtime item", resp.Data.Items)
	}
}

func TestTaskRunContextEndpointReturnsNotFoundForStandaloneRun(t *testing.T) {
	ctx := context.Background()
	chatStore := chat.NewMemoryStore()
	taskStore := taskstate.NewMemoryStore()
	task := types.Task{ID: "task_1", Status: "running"}
	run := types.TaskRun{ID: "run_1", TaskID: "task_1", Number: 1, Status: "running"}
	if _, err := taskStore.CreateTask(ctx, task); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if _, err := taskStore.CreateRun(ctx, run); err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	handler := &Handler{agentChat: chatStore, taskStore: taskStore}
	server := NewServer(slog.New(slog.NewJSONHandler(io.Discard, nil)), handler)
	client := newAPITestClient(t, server)

	client.mustRequestStatus(http.StatusNotFound, http.MethodGet, "/hecate/v1/tasks/task_1/runs/run_1/context", "")
}

func TestRenderChatContextPacketIncludesItems(t *testing.T) {
	packet := chat.ContextPacket{
		ID:            "ctx_1",
		Version:       chatContextPacketVersion,
		ExecutionMode: chat.ExecutionModeExternalAgent,
		Workspace:     "/tmp/hecate",
		MessageCount:  2,
		Refs: &chat.ContextRefs{
			SessionID: "chat_1",
			TurnID:    "turn_1",
			MessageID: "msg_1",
		},
		Items: []chat.ContextItem{{
			Section:         contextSectionRuntime,
			Kind:            "external_agent_session",
			TrustLevel:      contextTrustRuntimeState,
			Origin:          "adapter:Cursor Agent",
			Title:           "Cursor Agent ACP session",
			Body:            "Hecate cannot inspect private prompt packing.",
			BodyRef:         "adapter_session",
			Included:        true,
			InclusionReason: "Visible external-agent metadata",
		}},
	}

	rendered := renderChatContextPacket(packet)

	if rendered == nil {
		t.Fatal("renderChatContextPacket returned nil, want packet")
	}
	if rendered.ID != "ctx_1" || rendered.Refs == nil || rendered.Refs.SessionID != "chat_1" || rendered.Refs.TurnID != "turn_1" || rendered.Refs.MessageID != "msg_1" || rendered.Refs.RunID != "" {
		t.Fatalf("rendered packet ids/refs = %+v, want ctx_1 with refs", rendered)
	}
	assertRenderedContextItem(t, *rendered, "external_agent_session", contextTrustRuntimeState, "adapter:Cursor Agent")
	if rendered.Items[0].Section != contextSectionRuntime || rendered.Items[0].BodyRef != "adapter_session" || rendered.Items[0].InclusionReason != "Visible external-agent metadata" {
		t.Fatalf("rendered context item missing fields: %+v", rendered.Items[0])
	}
}

func TestNormalizeContextPacketDoesNotMutateInput(t *testing.T) {
	packet := chat.ContextPacket{
		ID: "ctx_1",
		Refs: &chat.ContextRefs{
			SessionID: "chat_1",
		},
		Items: []chat.ContextItem{{
			Kind:       "task_runtime",
			TrustLevel: contextTrustRuntimeState,
			Origin:     "runtime:task",
			Title:      "Task runtime",
			Included:   true,
		}},
	}

	normalized := chatcontext.Normalize(packet, chat.ContextRefs{
		SessionID: "chat_1",
		TurnID:    "turn_1",
		TaskID:    "task_1",
		RunID:     "run_1",
	})

	if packet.Refs == nil || packet.Refs.RunID != "" {
		t.Fatalf("input packet refs mutated to %+v, want original run_id to stay empty", packet.Refs)
	}
	if packet.Items[0].Section != "" {
		t.Fatalf("input packet item section mutated to %q, want empty section", packet.Items[0].Section)
	}
	if normalized.Refs == nil || normalized.Refs.TurnID != "turn_1" || normalized.Refs.TaskID != "task_1" || normalized.Refs.RunID != "run_1" {
		t.Fatalf("normalized refs = %+v, want turn_1 and task_1/run_1", normalized.Refs)
	}
	if normalized.Items[0].Section != contextSectionRuntime {
		t.Fatalf("normalized item section = %q, want %q", normalized.Items[0].Section, contextSectionRuntime)
	}
}

func TestChatContextPacketSourceOrdering(t *testing.T) {
	ctx := context.Background()
	handler := &Handler{projects: newContextPacketProjectStore(t, ctx)}
	session := chat.Session{
		ID:        "chat_1",
		ProjectID: "proj_1",
		Workspace: "/tmp/hecate",
		Messages:  []chat.Message{{ID: "u1", Role: "user", Content: "first"}},
	}

	tests := []struct {
		name string
		got  []string
		want []string
	}{
		{
			name: "direct model",
			got:  sourceKinds(handler.directModelContextPacket(ctx, session, "ollama", "llama3.1:8b", "system")),
			want: []string{"project", "prompt_context", "system_prompt", "workspace", "workspace_doc", "project_notes", "transcript"},
		},
		{
			name: "hecate task",
			got:  sourceKinds(handler.hecateTaskContextPacket(ctx, session, "ollama", "llama3.1:8b", "system", hecateTaskContextOptions{})),
			want: []string{"project", "prompt_context", "system_prompt", "workspace", "workspace_doc", "project_notes", "transcript", "task_runtime"},
		},
		{
			name: "external agent",
			got:  sourceKinds(handler.externalAgentContextPacket(ctx, session, "Cursor Agent")),
			want: []string{"project", "prompt_context", "workspace", "workspace_doc", "project_notes", "transcript", "adapter_session"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if !slices.Equal(tc.got, tc.want) {
				t.Fatalf("source kinds = %v, want %v", tc.got, tc.want)
			}
		})
	}
}

func newContextPacketProjectStore(t *testing.T, ctx context.Context) projects.Store {
	t.Helper()
	projectStore := projects.NewMemoryStore()
	now := time.Date(2026, 5, 26, 12, 0, 0, 0, time.UTC)
	if _, err := projectStore.Create(ctx, projects.Project{
		ID:        "proj_1",
		Name:      "Hecate",
		CreatedAt: now,
		UpdatedAt: now,
		ContextSources: []projects.ContextSource{
			{
				ID:        "ctxsrc_readme",
				Kind:      "doc",
				Title:     "README",
				Path:      "README.md",
				Enabled:   true,
				CreatedAt: now,
				UpdatedAt: now,
			},
			{
				ID:        "ctxsrc_notes",
				Kind:      "notes",
				Path:      "docs/notes.md",
				Enabled:   true,
				CreatedAt: now,
				UpdatedAt: now,
			},
			{
				ID:        "ctxsrc_disabled",
				Kind:      "doc",
				Title:     "Disabled",
				Path:      "private.md",
				Enabled:   false,
				CreatedAt: now,
				UpdatedAt: now,
			},
		},
	}); err != nil {
		t.Fatalf("Create project: %v", err)
	}
	return projectStore
}

func assertContextSource(t *testing.T, packet chat.ContextPacket, want chat.ContextSource) {
	t.Helper()
	for _, got := range packet.Sources {
		if got == want {
			return
		}
	}
	t.Fatalf("context source %+v not found in packet sources: %+v", want, packet.Sources)
}

func assertContextItem(t *testing.T, packet chat.ContextPacket, kind, trustLevel, origin string) {
	t.Helper()
	item := findContextItem(packet, kind)
	if item == nil {
		t.Fatalf("context item kind %q not found in packet items: %+v", kind, packet.Items)
	}
	if item.TrustLevel != trustLevel {
		t.Fatalf("context item %q trust level = %q, want %q", kind, item.TrustLevel, trustLevel)
	}
	if item.Origin != origin {
		t.Fatalf("context item %q origin = %q, want %q", kind, item.Origin, origin)
	}
}

func assertRenderedContextItem(t *testing.T, packet ChatContextPacketItem, kind, trustLevel, origin string) {
	t.Helper()
	for _, item := range packet.Items {
		if item.Kind == kind {
			if item.TrustLevel != trustLevel {
				t.Fatalf("rendered context item %q trust level = %q, want %q", kind, item.TrustLevel, trustLevel)
			}
			if item.Origin != origin {
				t.Fatalf("rendered context item %q origin = %q, want %q", kind, item.Origin, origin)
			}
			return
		}
	}
	t.Fatalf("rendered context item kind %q not found in packet items: %+v", kind, packet.Items)
}

func findContextItem(packet chat.ContextPacket, kind string) *chat.ContextItem {
	for i := range packet.Items {
		if packet.Items[i].Kind == kind {
			return &packet.Items[i]
		}
	}
	return nil
}

func findContextItemByOrigin(packet chat.ContextPacket, origin string) *chat.ContextItem {
	for idx := range packet.Items {
		if packet.Items[idx].Origin == origin {
			return &packet.Items[idx]
		}
	}
	return nil
}

func findRenderedContextItemByOrigin(packet ChatContextPacketItem, origin string) *ChatContextItem {
	for idx := range packet.Items {
		if packet.Items[idx].Origin == origin {
			return &packet.Items[idx]
		}
	}
	return nil
}

func findRenderedContextItemByKind(packet ChatContextPacketItem, kind string) *ChatContextItem {
	for idx := range packet.Items {
		if packet.Items[idx].Kind == kind {
			return &packet.Items[idx]
		}
	}
	return nil
}

func sourceKinds(packet chat.ContextPacket) []string {
	kinds := make([]string, 0, len(packet.Sources))
	for _, source := range packet.Sources {
		kinds = append(kinds, source.Kind)
	}
	return kinds
}
