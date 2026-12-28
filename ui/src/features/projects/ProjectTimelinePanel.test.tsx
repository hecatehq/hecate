import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type {
  ProjectActivityData,
  ProjectActivityItemRecord,
  ProjectAssignmentRecord,
  ProjectCollaborationArtifactRecord,
  ProjectMemoryCandidateRecord,
  ProjectMemoryRecord,
  ProjectRecord,
  ProjectWorkItemRecord,
  ProjectWorkRoleRecord,
} from "../../types/project";
import { ProjectTimelinePanel } from "./ProjectTimelinePanel";

function project(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "proj_1",
    name: "Hecate",
    roots: [],
    default_provider: "openai",
    default_model: "gpt-5",
    created_at: "2026-06-12T00:00:00Z",
    updated_at: "2026-06-12T00:00:00Z",
    ...overrides,
  };
}

function role(overrides: Partial<ProjectWorkRoleRecord> = {}): ProjectWorkRoleRecord {
  return {
    id: "developer",
    project_id: "proj_1",
    name: "Developer",
    default_provider: "openai",
    default_model: "gpt-5",
    built_in: false,
    created_at: "2026-06-12T00:00:00Z",
    updated_at: "2026-06-12T00:00:00Z",
    ...overrides,
  };
}

function workItem(overrides: Partial<ProjectWorkItemRecord> = {}): ProjectWorkItemRecord {
  return {
    id: "work_1",
    project_id: "proj_1",
    title: "Extract timeline",
    brief: "Move timeline presentation.",
    status: "running",
    priority: "normal",
    owner_role_id: "developer",
    created_at: "2026-06-12T00:00:00Z",
    updated_at: "2026-06-13T09:00:00Z",
    ...overrides,
  };
}

function assignment(overrides: Partial<ProjectAssignmentRecord> = {}): ProjectAssignmentRecord {
  return {
    id: "assign_1",
    project_id: "proj_1",
    work_item_id: "work_1",
    role_id: "developer",
    driver_kind: "hecate_task",
    status: "running",
    execution_ref: {
      kind: "task_run",
      task_id: "task_123",
      run_id: "run_123",
      status: "running",
    },
    execution: {
      provider: "openai",
      model: "gpt-5",
      status: "running",
    },
    created_at: "2026-06-12T00:00:00Z",
    updated_at: "2026-06-13T09:00:00Z",
    ...overrides,
  };
}

function activityItem(): ProjectActivityItemRecord {
  const item = workItem();
  const assigned = assignment();
  return {
    id: "activity_1",
    project_id: "proj_1",
    work_item: {
      id: item.id,
      title: item.title,
      status: item.status,
      priority: item.priority,
    },
    assignment: assigned,
    role: role(),
    status: "running",
    blocking_signal: "running",
    status_summary: "Task is running",
    linked_task_id: "task_123",
    linked_run_id: "run_123",
    artifact_summary: { count: 0 },
    updated_at: "2026-06-13T09:00:00Z",
  };
}

function activity(): ProjectActivityData {
  const item = activityItem();
  return {
    project_id: "proj_1",
    summary: {
      work_item_count: 1,
      assignment_count: 1,
      active_count: 1,
      blocked_count: 0,
      completed_count: 0,
      recent_count: 1,
    },
    buckets: {
      active: [item],
      blocked: [],
      completed: [],
      recent: [],
    },
    recent: [],
  };
}

function decisionArtifact(
  overrides: Partial<ProjectCollaborationArtifactRecord> = {},
): ProjectCollaborationArtifactRecord {
  return {
    id: "artifact_decision",
    project_id: "proj_1",
    work_item_id: "work_1",
    kind: "decision_note",
    title: "Use panel extraction",
    body: "Keep the parent view focused on orchestration.",
    author_role_id: "architect",
    created_at: "2026-06-13T08:00:00Z",
    updated_at: "2026-06-13T08:00:00Z",
    ...overrides,
  };
}

function memoryEntry(overrides: Partial<ProjectMemoryRecord> = {}): ProjectMemoryRecord {
  return {
    id: "mem_1",
    scope: "project",
    project_id: "proj_1",
    title: "UI lane",
    body: "Keep project panels extracted.",
    trust_label: "operator_memory",
    source_kind: "operator",
    enabled: true,
    created_at: "2026-06-13T07:00:00Z",
    updated_at: "2026-06-13T07:00:00Z",
    ...overrides,
  };
}

function memoryCandidate(
  overrides: Partial<ProjectMemoryCandidateRecord> = {},
): ProjectMemoryCandidateRecord {
  return {
    id: "memory_candidate_1",
    project_id: "proj_1",
    title: "Review posture",
    body: "# Candidate guidance\n\n- Verify with `bun run test`",
    suggested_trust_label: "generated_summary",
    suggested_source_kind: "task_output",
    status: "pending",
    created_at: "2026-06-13T07:30:00Z",
    updated_at: "2026-06-13T07:30:00Z",
    ...overrides,
  };
}

describe("ProjectTimelinePanel", () => {
  it("renders projected timeline rows and delegates row actions", async () => {
    const handlers = {
      onEditMemory: vi.fn(),
      onOpenChat: vi.fn(),
      onOpenTask: vi.fn(),
      onSelectWorkItem: vi.fn(),
    };
    const entry = memoryEntry();

    render(
      <ProjectTimelinePanel
        activity={activity()}
        artifacts={[decisionArtifact()]}
        handoffs={[]}
        memoryCandidates={[]}
        memoryEntries={[entry]}
        project={project()}
        roles={[role()]}
        workItems={[workItem()]}
        {...handlers}
      />,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Timeline" })).toBeTruthy();
    expect(screen.getByText("3 story items from work, memory, and collaboration.")).toBeTruthy();
    expect(screen.getByText("Extract timeline")).toBeTruthy();
    expect(screen.getAllByText("Use panel extraction")).toHaveLength(2);
    expect(screen.getByText("Context memory: UI lane")).toBeTruthy();
    expect(screen.getByText("Decision", { selector: "span" })).toBeTruthy();

    await userEvent.click(screen.getAllByText("Technical references", { selector: "summary" })[0]!);
    expect(screen.getByText("run run_123")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Open timeline task task_123" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Open timeline chat for Extract timeline" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Inspect" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Show decision details for Use panel extraction" }),
    );

    expect(handlers.onOpenTask).toHaveBeenCalledWith("task_123", "run_123");
    expect(handlers.onOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({
        projectID: "proj_1",
        provider: "openai",
        model: "gpt-5",
      }),
    );
    expect(handlers.onEditMemory).toHaveBeenCalledWith(entry);
    expect(handlers.onSelectWorkItem).toHaveBeenCalledWith("work_1");
  });

  it("keeps handoffs visible and omits the chat action only for unlisted sources", () => {
    const handoffs = ["visible", "unlisted"].map((id) => ({
      id,
      project_id: "proj_1",
      work_item_id: "work_1",
      source_chat_session_id: `chat_${id}`,
      title: `Handoff ${id}`,
      summary: "Ready for review",
      recommended_next_action: "Review the change",
      status: "pending",
      provenance_kind: "operator",
      trust_label: "operator",
      created_at: "2026-06-13T08:00:00Z",
      updated_at: "2026-06-13T08:00:00Z",
      status_changed_at: "2026-06-13T08:00:00Z",
    }));
    render(
      <ProjectTimelinePanel
        activity={null}
        artifacts={[]}
        handoffs={handoffs}
        memoryCandidates={[]}
        memoryEntries={[]}
        onEditMemory={vi.fn()}
        onOpenChat={vi.fn()}
        onSelectWorkItem={vi.fn()}
        project={project()}
        roles={[role()]}
        unlistedSessionIDs={new Set(["chat_unlisted"])}
        workItems={[workItem()]}
      />,
    );

    expect(screen.getByText("Handoff unlisted")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Open timeline chat for Handoff unlisted" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open timeline chat for Handoff visible" }),
    ).toBeTruthy();
  });

  it("reopens a canonical linked chat without requiring a model", async () => {
    const onOpenChat = vi.fn();
    const linkedAssignment = assignment({
      driver_kind: "external_agent",
      execution_ref: {
        kind: "chat_session",
        chat_session_id: "chat_external",
        status: "running",
      },
      execution: undefined,
    });
    const linkedActivity = activityItem();
    linkedActivity.assignment = linkedAssignment;
    linkedActivity.linked_task_id = undefined;
    linkedActivity.linked_run_id = undefined;
    linkedActivity.linked_chat_id = "chat_external";

    render(
      <ProjectTimelinePanel
        activity={{
          ...activity(),
          buckets: { active: [linkedActivity], blocked: [], completed: [], recent: [] },
          recent: [],
        }}
        artifacts={[]}
        handoffs={[]}
        memoryCandidates={[]}
        memoryEntries={[]}
        onEditMemory={vi.fn()}
        onOpenChat={onOpenChat}
        onSelectWorkItem={vi.fn()}
        project={project({ default_provider: undefined, default_model: undefined })}
        roles={[role({ default_provider: undefined, default_model: undefined })]}
        workItems={[workItem()]}
      />,
    );

    const button = screen.getByRole("button", {
      name: "Open timeline chat for Extract timeline",
    });
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute("title", "Open linked chat");
    await userEvent.click(button);

    expect(onOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({
        projectID: "proj_1",
        chatSessionID: "chat_external",
        draft: expect.stringContaining("Launch context"),
      }),
    );
  });

  it("renders Markdown-aware story and decision previews without hidden interactive content", () => {
    render(
      <ProjectTimelinePanel
        activity={null}
        artifacts={[
          decisionArtifact({
            body: [
              "# Outcome",
              "",
              "- **PASS** with `MarkdownContent`",
              "- Keep the preview compact",
              "- Preserve the line clamp",
              "- Read the [details](https://example.com/details)",
            ].join("\n"),
          }),
        ]}
        handoffs={[]}
        memoryCandidates={[memoryCandidate()]}
        memoryEntries={[]}
        onEditMemory={vi.fn()}
        onSelectWorkItem={vi.fn()}
        project={project()}
        roles={[]}
        workItems={[workItem()]}
      />,
    );

    const story = screen.getByRole("region", { name: "Project timeline" });
    expect(story).toHaveTextContent("Outcome PASS with MarkdownContent");
    expect(story).toHaveTextContent("Candidate guidance Verify with bun run test");
    expect(story).not.toHaveTextContent("# Outcome");
    expect(within(story).queryByRole("heading", { level: 3 })).toBeNull();
    expect(within(story).queryByRole("link", { name: "details" })).toBeNull();
    expect(story.querySelector("code")).toBeNull();

    const decisions = screen.getByRole("region", { name: "Decision log" });
    expect(decisions).toHaveTextContent("Outcome PASS with MarkdownContent");
    expect(within(decisions).queryByRole("heading", { level: 3 })).toBeNull();
    expect(within(decisions).queryByRole("link", { name: "details" })).toBeNull();
    expect(decisions.querySelector("code")).toBeNull();
  });

  it("keeps a missing linked chat as evidence without offering navigation", () => {
    const linkedAssignment = assignment({
      driver_kind: "external_agent",
      execution_ref: {
        kind: "chat_session",
        chat_session_id: "chat_missing",
        status: "running",
        missing: true,
      },
      execution: undefined,
    });
    const linkedActivity = activityItem();
    linkedActivity.assignment = linkedAssignment;
    linkedActivity.linked_task_id = undefined;
    linkedActivity.linked_run_id = undefined;
    linkedActivity.linked_chat_id = "chat_missing";

    render(
      <ProjectTimelinePanel
        activity={{
          ...activity(),
          buckets: { active: [linkedActivity], blocked: [], completed: [], recent: [] },
          recent: [],
        }}
        artifacts={[]}
        handoffs={[]}
        memoryCandidates={[]}
        memoryEntries={[]}
        onEditMemory={vi.fn()}
        onOpenChat={vi.fn()}
        onSelectWorkItem={vi.fn()}
        project={project()}
        roles={[role()]}
        workItems={[workItem()]}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Open timeline chat for Extract timeline" }),
    ).toBeNull();
    expect(screen.getByText("chat chat_missing")).toBeTruthy();
  });

  it("renders empty guidance when no project story exists", () => {
    render(
      <ProjectTimelinePanel
        activity={null}
        artifacts={[]}
        handoffs={[]}
        memoryCandidates={[]}
        memoryEntries={[]}
        project={project()}
        roles={[]}
        workItems={[]}
        onEditMemory={vi.fn()}
        onSelectWorkItem={vi.fn()}
      />,
    );

    expect(
      screen.getByText(
        "No timeline entries yet. Assignments, memory changes, and collaboration artifacts will appear here.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "No decision notes yet. Recorded collaboration decisions will appear here without creating new records automatically.",
      ),
    ).toBeTruthy();
  });
});
