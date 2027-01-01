import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect, useState, type ComponentProps, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProjectNavigationState } from "../../app/navigation";
import { ChatProvider, useChat } from "../../app/state/chat";
import { CoordinatorOverridesProvider } from "../../app/state/coordinators/overrides";
import { ProvidersAndModelsProvider } from "../../app/state/providersAndModels";
import {
  ProjectsProvider,
  type ProjectCatalogLoadOptions,
  type ProjectCatalogLoadResult,
  useProjects,
} from "../../app/state/projects";
import { RootEffects } from "../../app/state/rootEffects";
import { RuntimeProvider } from "../../app/state/runtime";
import { SettingsProvider, useSettings } from "../../app/state/settings";
import {
  ApiError,
  acceptProjectHandoffWithFollowUp,
  applyProjectAssistant,
  chooseWorkspaceDirectory,
  createAgentPreset,
  createProjectCollaborationArtifact,
  createProjectAssignment,
  createProjectHandoff,
  createProjectContextSource,
  createProjectMemory,
  createProjectRoot,
  createProjectWorktreeRoot,
  createProjectWorkRole,
  createProjectWorkItem,
  deleteProject as deleteProjectRequest,
  deleteProjectAssignment,
  deleteAgentPreset,
  deleteProjectHandoff,
  deleteProjectContextSource,
  deleteProjectMemory,
  deleteProjectRoot,
  deleteProjectWorkRole,
  deleteProjectWorkItem,
  discoverProjectContextSources,
  discoverProjectRoots,
  discoverProjectSkills,
  getProjectActivity,
  getProjectHealth,
  getProjectOperationsBrief,
  getAgentPresets,
  getProjectAssignmentContext,
  getProjectAssignmentLaunchReadiness,
  getProjectAssignmentPreflight,
  getProjectAssignments,
  getProjectAssistantContext,
  getProjectCollaborationArtifacts,
  getProjectHandoffs,
  getProjectMemory,
  getProjectMemoryCandidates,
  getProjects,
  getProjectSkills,
  getProjectSetupReadiness,
  getProjectWorkItem,
  getProjectWorkItemReadiness,
  getProjectWorkItems,
  getProjectWorkRoles,
  getProjectRoster,
  getTeammates,
  getTeammateResponsibilities,
  putProjectRosterMember,
  draftProjectAssistant,
  promoteProjectMemoryCandidate,
  rejectProjectMemoryCandidate,
  startProjectAssignment,
  updateProject,
  updateAgentPreset,
  updateProjectContextSource,
  updateProjectRoot,
  replaceProjectAssignment,
  updateProjectAssignment,
  updateProjectHandoff,
  updateProjectHandoffStatus,
  updateProjectMemory,
  updateProjectSkill,
  updateProjectWorkRole,
  updateProjectWorkItem,
} from "../../lib/api";
import {
  createRuntimeConsoleActions,
  createRuntimeConsoleFixture,
} from "../../test/runtime-console-fixture";
import {
  readProjectAssistantChatHandoff,
  writeProjectAssistantChatHandoff,
} from "../../lib/project-assistant-chat-handoff";
import launchContextContractRaw from "../../test/fixtures/launch-context-v1-contract.json";
import { withRuntimeConsole } from "../../test/runtime-console-render";
import type {
  ProjectAssignmentLaunchReadinessRecord,
  ProjectAssignmentRecord,
  ProjectActivityData,
  ProjectDeleteRecord,
  ProjectHandoffRecord,
  ProjectHealthAttention,
  ProjectMemoryCandidateRecord,
  ProjectMemoryRecord,
  ProjectOperationsBrief,
  ProjectRecord,
  ProjectSetupReadiness,
  ProjectSkillRecord,
  ProjectWorkItemRecord,
  ProjectWorkRoleRecord,
} from "../../types/project";
import { buildFirstWorkItemDraft, ProjectsView } from "./ProjectsView";

type LaunchContextContract = {
  sections: string[];
  fields: Record<string, string[]>;
};

const launchContextContract = launchContextContractRaw as LaunchContextContract;

function WorkProjects(props: ComponentProps<typeof ProjectsView>) {
  return <ProjectsView initialWorkspaceTab="work" {...props} />;
}

function ProjectImageOwnershipProbe() {
  const chat = useChat();
  const [turnAttempt, setTurnAttempt] = useState("not tried");
  return (
    <>
      <button
        type="button"
        onClick={() =>
          chat.actions.setPendingChatAttachments([
            {
              id: "late-project-draft",
              file: new File(["image"], "late-project.png", { type: "image/png" }),
            },
          ])
        }
      >
        Attach project test image
      </button>
      <button type="button" onClick={() => chat.actions.setPendingChatAttachments([])}>
        Clear project test images
      </button>
      <button
        type="button"
        onClick={() =>
          setTurnAttempt(
            chat.actions.beginChatAttachmentTurn("chat_project", 1) === null
              ? "blocked"
              : "started",
          )
        }
      >
        Try project image submission
      </button>
      <span data-testid="project-draft-count">{chat.state.pendingChatAttachments.length}</span>
      <span data-testid="project-turn-attempt">{turnAttempt}</span>
    </>
  );
}

function ProjectCatalogReloadProbe() {
  const projects = useProjects();
  return (
    <button type="button" onClick={() => void projects.actions.loadProjects()}>
      Reload project catalog
    </button>
  );
}

function ProjectCatalogExternalRecoveryProbe({
  register,
}: {
  register: (load: () => Promise<ProjectCatalogLoadResult>) => void;
}) {
  const projects = useProjects();
  useLayoutEffect(() => {
    register(() => projects.actions.loadProjects());
  }, [projects.actions, register]);
  return null;
}

function ProjectCatalogStateProbe({
  register,
}: {
  register: (apply: (projects: ProjectRecord[]) => void) => void;
}) {
  const projects = useProjects();
  useLayoutEffect(() => {
    register((items) => projects.actions.setProjects(items));
  }, [projects.actions, register]);
  return (
    <output aria-label="Project catalog names">
      {projects.state.projects.map((item) => item.name).join(", ")}
    </output>
  );
}

function ProjectAssistantCatalogRecoveryHarness({
  register,
}: {
  register: (apply: (projects: ProjectRecord[]) => void) => void;
}) {
  const [projectsVisible, setProjectsVisible] = useState(true);
  return (
    <>
      <RootEffects />
      <ProjectImageOwnershipProbe />
      <ProjectCatalogStateProbe register={register} />
      <button type="button" onClick={() => setProjectsVisible(false)}>
        Leave project test surface
      </button>
      {projectsVisible ? <WorkProjects /> : null}
    </>
  );
}

function ProjectNoticeProbe() {
  const notice = useSettings().state.notice;
  return <output aria-label="Project notice">{notice?.message ?? "None"}</output>;
}

function RemoveProjectControl({ projectID }: { projectID: string }) {
  const projects = useProjects();
  return (
    <button
      type="button"
      onClick={() =>
        projects.actions.setProjects((current) => current.filter((item) => item.id !== projectID))
      }
    >
      Remove deleted project from state
    </button>
  );
}

function emptyActivityData() {
  return {
    project_id: "",
    summary: {
      work_item_count: 0,
      assignment_count: 0,
      active_count: 0,
      blocked_count: 0,
      completed_count: 0,
      recent_count: 0,
    },
    buckets: {
      active: [],
      blocked: [],
      completed: [],
      recent: [],
    },
    recent: [],
  };
}

function emptyOperationsBriefData(): ProjectOperationsBrief {
  return {
    project_id: "",
    generated_at: "",
    summary: {
      item_count: 0,
      high_count: 0,
      medium_count: 0,
      low_count: 0,
      pending_memory_candidate_count: 0,
      pending_handoff_count: 0,
    },
    items: [],
  };
}

function emptyProjectHealthData() {
  return {
    project_id: "",
    generated_at: "",
    summary: {
      attention_count: 0,
      available_attention_count: 0,
      omitted_attention_count: 0,
      attention_limit: 5,
      missing_defaults: false,
      missing_project_root: false,
      enabled_memory_count: 0,
      saved_memory_count: 0,
      enabled_context_source_count: 0,
      pending_memory_candidate_count: 0,
      promoted_memory_candidate_count: 0,
      rejected_memory_candidate_count: 0,
      pending_handoff_count: 0,
      accepted_handoff_count: 0,
      superseded_handoff_count: 0,
      dismissed_handoff_count: 0,
      review_follow_up_count: 0,
      blocked_review_count: 0,
      changes_requested_review_count: 0,
      stale_or_unknown_assignment_count: 0,
    },
    attention: [],
  };
}

function projectHealthData(
  projectID: string,
  attention: ProjectHealthAttention[] = [],
  summary: Partial<ReturnType<typeof emptyProjectHealthData>["summary"]> = {},
) {
  const base = emptyProjectHealthData();
  return {
    ...base,
    project_id: projectID,
    summary: {
      ...base.summary,
      attention_count: attention.length,
      available_attention_count: attention.length,
      ...summary,
    },
    attention,
  };
}

function projectHealthAction(
  projectID: string,
  type: ProjectHealthAttention["action"]["type"],
  overrides: Partial<ProjectHealthAttention["action"]> = {},
): ProjectHealthAttention["action"] {
  return { type, project_id: projectID, ...overrides };
}

function projectSetupReadinessData(
  projectID: string,
  overrides: Partial<ProjectSetupReadiness> = {},
): ProjectSetupReadiness {
  const readiness: ProjectSetupReadiness = {
    project_id: projectID,
    generated_at: "2026-06-20T00:00:00Z",
    show_onboarding: false,
    setup_started: true,
    first_work_ready: false,
    summary: {
      work_item_count: 1,
      role_count: 1,
      skill_count: 0,
      enabled_context_source_count: 0,
      saved_memory_count: 0,
      pending_memory_candidate_count: 0,
      has_purpose: true,
      has_active_root: true,
      missing_defaults: false,
    },
    primary_action: {
      type: "bootstrap_project",
      project_id: projectID,
      label: "Set up project",
    },
    checks: [],
    ...overrides,
  };
  if (
    !overrides.primary_action &&
    (readiness.first_work_ready ||
      (readiness.show_onboarding && !readiness.summary.has_active_root))
  ) {
    readiness.primary_action = {
      type: "create_work_item",
      project_id: projectID,
      label: "Create first work",
    };
  }
  return readiness;
}

async function openProjectWorkspaceTab(name: RegExp | string) {
  await userEvent.click(await screen.findByRole("tab", { name }));
}

async function openProjectAttentionMenu() {
  await userEvent.click(await screen.findByRole("button", { name: /Project attention/ }));
  return screen.getByRole("dialog", { name: "Needs Attention" });
}

function returnProjectsToForeground() {
  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("focus"));
}

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  return {
    ...actual,
    getProjects: vi.fn(async () => ({ object: "projects", data: [] })),
    deleteProject: vi.fn(async () => ({
      object: "project_delete",
      data: {
        project_id: project.id,
        project_name: project.name,
        chat_sessions_deleted: 0,
        project_work_rows_deleted: 0,
        project_skills_deleted: 0,
        memory_entries_deleted: 0,
        memory_candidates_deleted: 0,
      },
    })),
    getProjectActivity: vi.fn(async () => ({
      object: "project_activity",
      data: emptyActivityData(),
    })),
    getProjectHealth: vi.fn(async () => ({
      object: "project_health",
      data: emptyProjectHealthData(),
    })),
    getProjectSetupReadiness: vi.fn(async () => ({
      object: "project_setup_readiness",
      data: projectSetupReadinessData(""),
    })),
    getProjectOperationsBrief: vi.fn(async () => ({
      object: "project_operations_brief",
      data: emptyOperationsBriefData(),
    })),
    getProjectWorkRoles: vi.fn(async () => ({
      object: "project_roles",
      data: [],
    })),
    getProjectRoster: vi.fn(async () => ({ object: "project_roster", data: [] })),
    getTeammates: vi.fn(async () => ({ object: "teammates", data: [] })),
    getTeammateResponsibilities: vi.fn(async () => ({
      object: "teammate_responsibilities",
      data: [],
      has_more: false,
    })),
    putProjectRosterMember: vi.fn(),
    getProjectWorkItems: vi.fn(async () => ({
      object: "project_work_items",
      data: [],
    })),
    getProjectWorkItem: vi.fn(async () => ({
      object: "project_work_item",
      data: null,
    })),
    getProjectWorkItemReadiness: vi.fn(async () => ({
      object: "project_work_item_readiness",
      data: workItemReadiness(),
    })),
    getProjectAssignments: vi.fn(async () => ({
      object: "project_assignments",
      data: [],
    })),
    getProjectAssignmentContext: vi.fn(async () => ({
      object: "context_packet",
      data: null,
    })),
    getProjectAssignmentLaunchReadiness: vi.fn(async () => ({
      object: "project_assignment_launch_readiness",
      data: {
        project_id: "proj_1",
        work_item_id: "work_1",
        assignment_id: "asgn_1",
        generated_at: "2026-06-20T12:00:00Z",
        ready: true,
        status: "ready",
        title: "Ready to start assignment",
        detail: "Launch checks are clear.",
        blockers: [],
        warnings: [],
        driver_kind: "hecate_task",
      },
    })),
    getProjectAssignmentPreflight: vi.fn(async () => ({
      object: "context_packet",
      data: null,
    })),
    getProjectAssistantContext: vi.fn(async () => ({
      object: "project_assistant.context",
      data: {
        project: {
          id: "proj_1",
          name: "Hecate",
          roots: [
            {
              id: "root_1",
              path: "/Users/alice/dev/hecate",
              kind: "git",
              git_branch: "main",
              active: true,
              created_at: "2026-06-01T10:00:00Z",
              updated_at: "2026-06-01T10:00:00Z",
            },
          ],
          created_at: "2026-06-01T10:00:00Z",
          updated_at: "2026-06-01T11:00:00Z",
        },
        request: "Queue Software developer for Build cockpit UI",
        selected_work: {
          id: "work_1",
          title: "Build cockpit UI",
          brief: "Expose project work and native starts.",
          status: "ready",
          priority: "high",
          owner_role_id: "software_developer",
          reviewer_role_ids: ["reviewer_qa"],
          root_id: "root_1",
          created_at: "2026-06-02T10:00:00Z",
          updated_at: "2026-06-02T11:00:00Z",
        },
        roles: [
          {
            id: "software_developer",
            name: "Software developer",
            description: "Owns implementation work.",
            default_driver_kind: "hecate_task",
            default_provider: "anthropic",
            default_model: "claude-sonnet-4",
            default_agent_profile: "implementation",
            built_in: true,
            created_at: "2026-06-01T10:00:00Z",
            updated_at: "2026-06-01T10:00:00Z",
          },
        ],
        assignments: [],
        memory: [],
        memory_candidates: [],
        recent_activity: [],
        budget: {
          memory_body_max_bytes: 4096,
          memory_candidate_body_max_bytes: 2048,
          body_original_bytes: 0,
          body_returned_bytes: 0,
          body_tokens_estimate: 0,
          body_truncated_count: 0,
        },
        selection: {
          role_id: "software_developer",
          role_name: "Software developer",
          role_source: "selected_work_owner",
          driver_kind: "hecate_task",
          driver_source: "role_default",
          reason:
            "Selected work item is owned by Software developer. Using Hecate Task from the selected role default.",
        },
      },
    })),
    getProjectCollaborationArtifacts: vi.fn(async () => ({
      object: "project_collaboration_artifacts",
      data: [],
    })),
    getProjectHandoffs: vi.fn(async () => ({
      object: "project_handoffs",
      data: [],
    })),
    getProjectMemory: vi.fn(async () => ({
      object: "project_memory",
      data: [],
    })),
    getProjectMemoryCandidates: vi.fn(async () => ({
      object: "project_memory_candidates",
      data: [],
    })),
    getProjectSkills: vi.fn(async () => ({
      object: "project_skills",
      data: [],
    })),
    getAgentPresets: vi.fn(async () => ({ object: "agent_presets", data: [] })),
    createAgentPreset: vi.fn(async () => ({
      object: "agent_preset",
      data: null,
    })),
    updateAgentPreset: vi.fn(async () => ({
      object: "agent_preset",
      data: null,
    })),
    deleteAgentPreset: vi.fn(async () => undefined),
    draftProjectAssistant: vi.fn(async () => ({
      object: "project_assistant.proposal",
      data: {
        id: "pa_test",
        title: "Queue Software developer for Build cockpit UI",
        summary: "Create a queued hecate_task assignment on the selected work item.",
        requires_confirmation: true,
        actions: [
          {
            kind: "create_assignment",
            target: { project_id: "proj_1" },
            patch: {
              project_id: "proj_1",
              work_item_id: "work_1",
              role_id: "software_developer",
              root_id: "root_1",
              driver_kind: "hecate_task",
              status: "queued",
            },
            reason: "Queue a reviewable assignment without starting execution.",
          },
        ],
        trace_id: "trace_project_assistant",
      },
    })),
    applyProjectAssistant: vi.fn(async () => ({
      object: "project_assistant.apply_result",
      data: {
        proposal_id: "pa_test",
        status: "applied",
        applied: true,
        actions: [
          {
            kind: "create_assignment",
            id: "asgn_assistant",
            data: {
              project_id: "proj_1",
              assignment_id: "asgn_assistant",
            },
          },
        ],
      },
    })),
    chooseWorkspaceDirectory: vi.fn(async () => ({
      object: "workspace_dialog",
      data: { path: "", branch: "" },
    })),
    createProjectHandoff: vi.fn(async () => ({
      object: "project_handoff",
      data: null,
    })),
    createProjectCollaborationArtifact: vi.fn(async () => ({
      object: "project_collaboration_artifact",
      data: null,
    })),
    updateProjectHandoff: vi.fn(async () => ({
      object: "project_handoff",
      data: null,
    })),
    updateProjectHandoffStatus: vi.fn(async () => ({
      object: "project_handoff",
      data: null,
    })),
    acceptProjectHandoffWithFollowUp: vi.fn(async () => ({
      object: "project_handoff_follow_up",
      data: null,
    })),
    deleteProjectHandoff: vi.fn(async () => undefined),
    createProjectMemory: vi.fn(async () => ({
      object: "project_memory_entry",
      data: null,
    })),
    createProjectRoot: vi.fn(async () => ({ object: "project", data: null })),
    updateProjectRoot: vi.fn(async () => ({ object: "project", data: null })),
    deleteProjectRoot: vi.fn(async () => ({ object: "project", data: null })),
    createProjectContextSource: vi.fn(async () => ({
      object: "project",
      data: null,
    })),
    updateProjectContextSource: vi.fn(async () => ({
      object: "project",
      data: null,
    })),
    deleteProjectContextSource: vi.fn(async () => ({
      object: "project",
      data: null,
    })),
    updateProjectMemory: vi.fn(async () => ({
      object: "project_memory_entry",
      data: null,
    })),
    discoverProjectSkills: vi.fn(async () => ({
      object: "project_skills",
      data: [],
    })),
    updateProjectSkill: vi.fn(async () => ({
      object: "project_skill",
      data: null,
    })),
    deleteProjectMemory: vi.fn(async () => undefined),
    promoteProjectMemoryCandidate: vi.fn(async () => ({
      object: "project_memory_candidate",
      data: null,
    })),
    rejectProjectMemoryCandidate: vi.fn(async () => ({
      object: "project_memory_candidate",
      data: null,
    })),
    startProjectAssignment: vi.fn(async () => ({
      object: "project_assignment",
      data: null,
    })),
    createProjectWorkItem: vi.fn(async () => ({
      object: "project_work_item",
      data: null,
    })),
    createProjectWorktreeRoot: vi.fn(async () => ({
      object: "project",
      data: null,
    })),
    createProjectAssignment: vi.fn(async () => ({
      object: "project_assignment",
      data: null,
    })),
    createProjectWorkRole: vi.fn(async () => ({
      object: "project_role",
      data: null,
    })),
    updateProjectWorkRole: vi.fn(async () => ({
      object: "project_role",
      data: null,
    })),
    deleteProjectWorkRole: vi.fn(async () => undefined),
    updateProjectWorkItem: vi.fn(async () => ({
      object: "project_work_item",
      data: null,
    })),
    deleteProjectWorkItem: vi.fn(async () => undefined),
    updateProjectAssignment: vi.fn(async () => ({
      object: "project_assignment",
      data: null,
    })),
    replaceProjectAssignment: vi.fn(),
    deleteProjectAssignment: vi.fn(async () => undefined),
    updateProject: vi.fn(async () => ({ object: "project", data: null })),
    discoverProjectRoots: vi.fn(async () => ({
      object: "project",
      data: null,
    })),
    discoverProjectContextSources: vi.fn(async () => ({
      object: "project",
      data: null,
    })),
  };
});

const project: ProjectRecord = {
  id: "proj_1",
  name: "Hecate",
  roots: [
    {
      id: "root_1",
      path: "/Users/alice/dev/hecate",
      kind: "git",
      git_branch: "main",
      active: true,
      created_at: "2026-06-01T10:00:00Z",
      updated_at: "2026-06-01T10:00:00Z",
    },
  ],
  default_provider: "ollama",
  default_model: "qwen2.5-coder",
  created_at: "2026-06-01T10:00:00Z",
  updated_at: "2026-06-01T11:00:00Z",
};

const role: ProjectWorkRoleRecord = {
  id: "software_developer",
  project_id: "proj_1",
  name: "Software developer",
  description: "Owns implementation work.",
  instructions: "Keep changes reviewable.",
  default_driver_kind: "hecate_task",
  default_provider: "anthropic",
  default_model: "claude-sonnet-4",
  default_agent_profile: "implementation",
  built_in: true,
};

const workItem: ProjectWorkItemRecord = {
  id: "work_1",
  project_id: "proj_1",
  title: "Build cockpit UI",
  brief: "Expose project work and native starts.",
  status: "ready",
  priority: "high",
  owner_role_id: "software_developer",
  reviewer_role_ids: ["reviewer_qa"],
  root_id: "root_1",
  created_at: "2026-06-02T10:00:00Z",
  updated_at: "2026-06-02T11:00:00Z",
};

function workItemReadiness(overrides = {}) {
  return {
    project_id: project.id,
    work_item_id: workItem.id,
    ready: false,
    status: "blocked",
    title: "Closeout is blocked",
    detail:
      "Resolve the listed assignment, evidence, handoff, or review follow-up items before marking this work done.",
    blockers: ["1 assignment is still active"],
    warnings: [],
    assignment_count: 1,
    completed_assignments: 0,
    review_follow_up_count: 0,
    ...overrides,
  };
}

function assignmentLaunchReadiness(
  overrides: Partial<ProjectAssignmentLaunchReadinessRecord> = {},
): ProjectAssignmentLaunchReadinessRecord {
  return {
    project_id: project.id,
    work_item_id: workItem.id,
    assignment_id: hecateAssignment.id,
    generated_at: "2026-06-20T12:00:00Z",
    ready: true,
    status: "ready",
    title: "Ready to start assignment",
    detail: "Launch checks are clear.",
    blockers: [],
    warnings: [],
    driver_kind: "hecate_task",
    workspace: "/tmp/hecate-project",
    root_id: "root_1",
    provider: "ollama",
    model: "qwen2.5-coder",
    execution_profile: "implementation",
    model_readiness: {
      ready: true,
      status: "ok",
      provider: "ollama",
      model: "qwen2.5-coder",
    },
    ...overrides,
  };
}

const hecateAssignment: ProjectAssignmentRecord = {
  id: "asgn_1",
  project_id: "proj_1",
  work_item_id: "work_1",
  role_id: "software_developer",
  driver_kind: "hecate_task",
  status: "queued",
  execution_ref: {
    kind: "task_run",
    task_id: "task_1",
    run_id: "run_1",
    context_snapshot_id: "ctx_assignment_1",
    status: "awaiting_approval",
    pending_approval_count: 2,
  },
  execution: {
    task_id: "task_1",
    run_id: "run_1",
    status: "awaiting_approval",
    task_status: "running",
    run_status: "awaiting_approval",
    pending_approval_count: 2,
    step_count: 4,
    artifact_count: 1,
    provider: "ollama",
    model: "qwen2.5-coder",
  },
  created_at: "2026-06-02T10:00:00Z",
  updated_at: "2026-06-02T11:00:00Z",
  started_at: "2026-06-02T10:30:00Z",
};

const memoryEntry: ProjectMemoryRecord = {
  id: "mem_1",
  scope: "project",
  project_id: project.id,
  title: "Commit style",
  body: "Use conventional commits.",
  trust_label: "operator_memory",
  source_kind: "operator",
  enabled: true,
  created_at: "2026-06-02T09:00:00Z",
  updated_at: "2026-06-02T09:00:00Z",
};

const memoryCandidate: ProjectMemoryCandidateRecord = {
  id: "memcand_1",
  project_id: project.id,
  title: "Generated summary",
  body: "Keep generated content lower trust until reviewed.",
  suggested_kind: "note",
  suggested_trust_label: "generated_summary",
  suggested_source_kind: "task_output",
  suggested_source_id: "run_1",
  source_refs: [{ kind: "task_run", id: "run_1", title: "Implementation run" }],
  status: "pending",
  created_at: "2026-06-02T12:00:00Z",
  updated_at: "2026-06-02T12:00:00Z",
};

const projectSkill: ProjectSkillRecord = {
  id: "backend",
  project_id: project.id,
  title: "Backend",
  description: "Build backend changes.",
  path: ".hecate/skills/backend/SKILL.md",
  root_id: "root_1",
  format: "skill_md",
  enabled: true,
  status: "available",
  trust_label: "workspace_skill",
  source_context_source_ids: ["ctx_agents"],
  warnings: [],
  discovered_at: "2026-06-02T12:00:00Z",
  created_at: "2026-06-02T12:00:00Z",
  updated_at: "2026-06-02T12:00:00Z",
};

function resetProjectWorkMocks() {
  vi.mocked(deleteProjectRequest).mockResolvedValue({
    object: "project_delete",
    data: {
      project_id: project.id,
      project_name: project.name,
      chat_sessions_deleted: 0,
      project_work_rows_deleted: 0,
      project_skills_deleted: 0,
      memory_entries_deleted: 0,
      memory_candidates_deleted: 0,
    },
  });
  vi.mocked(getProjectActivity).mockResolvedValue({
    object: "project_activity",
    data: {
      project_id: project.id,
      summary: {
        work_item_count: 1,
        assignment_count: 1,
        active_count: 0,
        blocked_count: 1,
        completed_count: 0,
        recent_count: 1,
      },
      buckets: {
        active: [],
        blocked: [
          {
            id: hecateAssignment.id,
            project_id: project.id,
            work_item: {
              id: workItem.id,
              title: workItem.title,
              status: "running",
              priority: workItem.priority,
            },
            assignment: hecateAssignment,
            role,
            status: "awaiting_approval",
            blocking_signal: "awaiting_approval",
            status_summary: "2 approval pending",
            linked_task_id: "task_1",
            linked_run_id: "run_1",
            artifact_summary: {
              count: 1,
              latest_kind: "handoff",
              latest_title: "Runtime notes",
            },
            handoff_summary: { count: 0 },
            recent_artifacts: [
              {
                id: "art_1",
                project_id: project.id,
                work_item_id: workItem.id,
                assignment_id: hecateAssignment.id,
                kind: "handoff",
                title: "Runtime notes",
                body: "Approval is waiting.",
                created_at: "2026-06-02T11:05:00Z",
                updated_at: "2026-06-02T11:05:00Z",
              },
            ],
            updated_at: "2026-06-02T11:05:00Z",
          },
        ],
        completed: [],
        recent: [],
      },
      recent: [],
    },
  });
  vi.mocked(getProjectOperationsBrief).mockResolvedValue({
    object: "project_operations_brief",
    data: emptyOperationsBriefData(),
  });
  vi.mocked(getProjectHealth).mockResolvedValue({
    object: "project_health",
    data: { ...emptyProjectHealthData(), project_id: project.id },
  });
  vi.mocked(getProjectSetupReadiness).mockResolvedValue({
    object: "project_setup_readiness",
    data: projectSetupReadinessData(project.id),
  });
  vi.mocked(getProjectWorkRoles).mockResolvedValue({
    object: "project_roles",
    data: [role],
  });
  vi.mocked(getProjectWorkItems).mockResolvedValue({
    object: "project_work_items",
    data: [{ ...workItem, assignments: [hecateAssignment] }],
  });
  vi.mocked(getProjectWorkItem).mockResolvedValue({
    object: "project_work_item",
    data: workItem,
  });
  vi.mocked(getProjectWorkItemReadiness).mockResolvedValue({
    object: "project_work_item_readiness",
    data: workItemReadiness(),
  });
  vi.mocked(getProjectAssignments).mockResolvedValue({
    object: "project_assignments",
    data: [hecateAssignment],
  });
  vi.mocked(getProjectSkills).mockResolvedValue({
    object: "project_skills",
    data: [],
  });
  vi.mocked(getProjectAssignmentContext).mockResolvedValue({
    object: "context_packet",
    data: {
      id: "ctx_assignment_1",
      execution_mode: "hecate_task",
      provider: "ollama",
      model: "qwen2.5-coder",
      execution_profile: "implementation",
      workspace: "/tmp/hecate-project",
      refs: {
        project_id: project.id,
        work_item_id: workItem.id,
        assignment_id: hecateAssignment.id,
        task_id: "task_1",
        run_id: "run_1",
      },
      items: [
        {
          section: "profile",
          kind: "agent_preset",
          trust_level: "runtime_state",
          origin: "implementation",
          title: "Implementation preset",
          body: "Tools enabled. Writes allowed.",
          included: true,
        },
        {
          section: "skills",
          kind: "project_skills",
          trust_level: "workspace_skill",
          origin: "project_skills",
          title: "Project skills",
          body: "Requested: backend\nResolved enabled skills: backend (.hecate/skills/backend/SKILL.md)",
          included: true,
          inclusion_reason:
            "Skill metadata resolved for this assignment; skill bodies are not injected",
        },
        {
          section: "memory",
          kind: "memory",
          trust_level: "operator_memory",
          origin: "mem_backend",
          title: "Backend preference",
          body: "Prefer Go-first changes.",
          included: false,
          inclusion_reason: "Visible to operator, not injected into assignment launch context.",
        },
        {
          section: "sources",
          kind: "workspace_instruction",
          trust_level: "workspace_guidance",
          origin: "AGENTS.md",
          title: "Workspace instructions",
          body: "Discovered project guidance.",
          included: false,
        },
        {
          section: "project_work",
          kind: "work_item",
          trust_level: "runtime_state",
          origin: workItem.id,
          title: workItem.title,
          body: workItem.brief,
          included: true,
        },
        {
          section: "runtime",
          kind: "trace",
          trust_level: "runtime_state",
          origin: "run_1",
          title: "Run evidence",
          body: "Trace and run identifiers captured.",
          included: true,
        },
      ],
    },
  });
  vi.mocked(getProjectAssignmentLaunchReadiness).mockResolvedValue({
    object: "project_assignment_launch_readiness",
    data: assignmentLaunchReadiness(),
  });
  vi.mocked(getProjectAssignmentPreflight).mockResolvedValue({
    object: "context_packet",
    data: {
      id: "ctx_preflight_1",
      execution_mode: "hecate_task",
      provider: "ollama",
      model: "qwen2.5-coder",
      execution_profile: "implementation",
      workspace: "/tmp/hecate-project",
      refs: {
        project_id: project.id,
        work_item_id: workItem.id,
        assignment_id: hecateAssignment.id,
        role_id: role.id,
      },
      items: [
        {
          section: "runtime",
          kind: "launch_preflight",
          trust_level: "runtime_state",
          origin: "project_assignment.preflight",
          title: "Launch details",
          body: "Preview only: no task, run, chat session, memory entry, artifact, or assignment update has been created.\nTask: created on start\nRun: created on start",
          included: false,
          inclusion_reason: "Preflight metadata for operator review before assignment start",
        },
      ],
    },
  });
  vi.mocked(getProjectAssistantContext).mockResolvedValue({
    object: "project_assistant.context",
    data: {
      project: {
        id: project.id,
        name: project.name,
        roots: project.roots.map(({ id, path, kind, git_remote, git_branch, active }) => ({
          id,
          path,
          kind,
          git_remote,
          git_branch,
          active,
        })),
        default_provider: project.default_provider,
        default_model: project.default_model,
        created_at: project.created_at,
        updated_at: project.updated_at,
      },
      request: `Queue ${role.name} for ${workItem.title}`,
      selected_work: {
        id: workItem.id,
        title: workItem.title,
        brief: workItem.brief,
        status: workItem.status,
        priority: workItem.priority,
        owner_role_id: workItem.owner_role_id,
        reviewer_role_ids: workItem.reviewer_role_ids,
        root_id: workItem.root_id,
        created_at: workItem.created_at,
        updated_at: workItem.updated_at,
      },
      roles: [
        {
          id: role.id,
          name: role.name,
          description: role.description,
          default_driver_kind: role.default_driver_kind,
          default_provider: role.default_provider,
          default_model: role.default_model,
          default_agent_profile: role.default_agent_profile,
          built_in: role.built_in,
          created_at: "2026-06-01T10:00:00Z",
          updated_at: "2026-06-01T10:00:00Z",
        },
      ],
      assignments: [hecateAssignment],
      memory: [
        {
          id: memoryEntry.id,
          title: memoryEntry.title,
          body: memoryEntry.body,
          body_original_bytes: memoryEntry.body.length,
          body_returned_bytes: memoryEntry.body.length,
          body_tokens_estimate: Math.ceil(memoryEntry.body.length / 4),
          body_truncated: false,
          trust_label: memoryEntry.trust_label,
          source_kind: memoryEntry.source_kind,
          source_id: memoryEntry.source_id,
          enabled: memoryEntry.enabled,
          created_at: memoryEntry.created_at,
          updated_at: memoryEntry.updated_at,
        },
      ],
      memory_candidates: [
        {
          id: memoryCandidate.id,
          title: memoryCandidate.title,
          body: memoryCandidate.body,
          body_original_bytes: memoryCandidate.body.length,
          body_returned_bytes: memoryCandidate.body.length,
          body_tokens_estimate: Math.ceil(memoryCandidate.body.length / 4),
          body_truncated: false,
          suggested_kind: memoryCandidate.suggested_kind,
          suggested_trust_label: memoryCandidate.suggested_trust_label,
          suggested_source_kind: memoryCandidate.suggested_source_kind,
          suggested_source_id: memoryCandidate.suggested_source_id,
          source_refs: memoryCandidate.source_refs,
          status: memoryCandidate.status,
          status_reason: memoryCandidate.status_reason,
          promoted_memory_id: memoryCandidate.promoted_memory_id,
          created_at: memoryCandidate.created_at,
          updated_at: memoryCandidate.updated_at,
        },
      ],
      recent_activity: [
        {
          kind: "selected_work",
          id: workItem.id,
          title: workItem.title,
          status: workItem.status,
          updated_at: workItem.updated_at,
        },
      ],
      budget: {
        memory_body_max_bytes: 4096,
        memory_candidate_body_max_bytes: 2048,
        body_original_bytes: memoryEntry.body.length + memoryCandidate.body.length,
        body_returned_bytes: memoryEntry.body.length + memoryCandidate.body.length,
        body_tokens_estimate:
          Math.ceil(memoryEntry.body.length / 4) + Math.ceil(memoryCandidate.body.length / 4),
        body_truncated_count: 0,
      },
      selection: {
        role_id: role.id,
        role_name: role.name,
        role_source: "selected_work_owner",
        driver_kind: "hecate_task",
        driver_source: "role_default",
        reason:
          "Selected work item is owned by Software developer. Using Hecate Task from the selected role default.",
      },
    },
  });
  vi.mocked(getProjectCollaborationArtifacts).mockResolvedValue({
    object: "project_collaboration_artifacts",
    data: [],
  });
  vi.mocked(getProjectHandoffs).mockResolvedValue({
    object: "project_handoffs",
    data: [],
  });
  vi.mocked(getProjectMemory).mockResolvedValue({
    object: "project_memory",
    data: [],
  });
  vi.mocked(getProjectMemoryCandidates).mockResolvedValue({
    object: "project_memory_candidates",
    data: [],
  });
  vi.mocked(getAgentPresets).mockResolvedValue({
    object: "agent_presets",
    data: [
      {
        id: "implementation",
        name: "Implementation",
        description: "Build project assignments",
        instructions: "",
        surface: "hecate_task",
        provider_hint: "",
        model_hint: "",
        execution_profile: "implementation",
        tools_enabled: true,
        writes_allowed: true,
        network_allowed: false,
        browser_interactions_allowed: false,
        approval_policy: "inherit",
        project_memory_policy: "visible_only",
        context_source_policy: "include_enabled",
        skill_ids: [],
        external_agent_kind: "",
        external_agent_options: {},
        created_at: "2026-06-04T10:00:00Z",
        updated_at: "2026-06-04T10:00:00Z",
      },
    ],
  });
  vi.mocked(createAgentPreset).mockImplementation(async (payload) => ({
    object: "agent_preset",
    data: {
      id: payload.id || "profile_new",
      name: payload.name,
      description: payload.description ?? "",
      instructions: payload.instructions ?? "",
      surface: payload.surface || "any",
      provider_hint: payload.provider_hint ?? "",
      model_hint: payload.model_hint ?? "",
      execution_profile: payload.execution_profile ?? "",
      tools_enabled: payload.tools_enabled ?? true,
      writes_allowed: payload.writes_allowed ?? false,
      network_allowed: payload.network_allowed ?? false,
      browser_interactions_allowed: payload.browser_interactions_allowed ?? false,
      approval_policy: payload.approval_policy || "inherit",
      project_memory_policy: payload.project_memory_policy || "inherit",
      context_source_policy: payload.context_source_policy || "inherit",
      skill_ids: payload.skill_ids ?? [],
      external_agent_kind: payload.external_agent_kind ?? "",
      external_agent_options: {},
      created_at: "2026-06-04T12:00:00Z",
      updated_at: "2026-06-04T12:00:00Z",
    },
  }));
  vi.mocked(updateAgentPreset).mockImplementation(async (id, payload) => ({
    object: "agent_preset",
    data: {
      id,
      name: payload.name || "Implementation",
      description: payload.description ?? "",
      instructions: payload.instructions ?? "",
      surface: payload.surface || "any",
      provider_hint: payload.provider_hint ?? "",
      model_hint: payload.model_hint ?? "",
      execution_profile: payload.execution_profile ?? "",
      tools_enabled: payload.tools_enabled ?? true,
      writes_allowed: payload.writes_allowed ?? false,
      network_allowed: payload.network_allowed ?? false,
      browser_interactions_allowed: payload.browser_interactions_allowed ?? false,
      approval_policy: payload.approval_policy || "inherit",
      project_memory_policy: payload.project_memory_policy || "inherit",
      context_source_policy: payload.context_source_policy || "inherit",
      skill_ids: payload.skill_ids ?? [],
      external_agent_kind: payload.external_agent_kind ?? "",
      external_agent_options: {},
      created_at: "2026-06-04T10:00:00Z",
      updated_at: "2026-06-04T12:00:00Z",
    },
  }));
  vi.mocked(deleteAgentPreset).mockResolvedValue(undefined);
  vi.mocked(draftProjectAssistant).mockResolvedValue({
    object: "project_assistant.proposal",
    data: {
      id: "pa_test",
      title: "Queue Software developer for Build cockpit UI",
      summary: "Create a queued hecate_task assignment on the selected work item.",
      requires_confirmation: true,
      actions: [
        {
          kind: "create_assignment",
          target: { project_id: project.id },
          patch: {
            project_id: project.id,
            work_item_id: workItem.id,
            role_id: role.id,
            root_id: workItem.root_id,
            driver_kind: "hecate_task",
            status: "queued",
          },
          reason: "Queue a reviewable assignment without starting execution.",
        },
      ],
      trace_id: "trace_project_assistant",
    },
  });
  vi.mocked(applyProjectAssistant).mockResolvedValue({
    object: "project_assistant.apply_result",
    data: {
      proposal_id: "pa_test",
      status: "applied",
      applied: true,
      actions: [
        {
          kind: "create_assignment",
          id: "asgn_assistant",
          data: {
            project_id: project.id,
            assignment_id: "asgn_assistant",
          },
        },
      ],
    },
  });
  vi.mocked(createProjectHandoff).mockResolvedValue({
    object: "project_handoff",
    data: {
      id: "handoff_new",
      project_id: project.id,
      work_item_id: workItem.id,
      title: "QA handoff",
      summary: "Ready for review.",
      recommended_next_action: "Start QA.",
      status: "pending",
      provenance_kind: "operator",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:00:00Z",
      status_changed_at: "2026-06-02T12:00:00Z",
    },
  });
  vi.mocked(createProjectCollaborationArtifact).mockResolvedValue({
    object: "project_collaboration_artifact",
    data: {
      id: "art_review_new",
      project_id: project.id,
      work_item_id: workItem.id,
      assignment_id: "asgn_review",
      kind: "review",
      title: "QA reviewer review",
      body: "Verdict: Approved",
      author_role_id: "reviewer_qa",
      created_at: "2026-06-02T12:10:00Z",
      updated_at: "2026-06-02T12:10:00Z",
    },
  });
  vi.mocked(updateProjectHandoff).mockResolvedValue({
    object: "project_handoff",
    data: {
      id: "handoff_new",
      project_id: project.id,
      work_item_id: workItem.id,
      title: "QA handoff",
      summary: "Ready for review.",
      recommended_next_action: "Start QA.",
      target_assignment_id: "asgn_new",
      status: "accepted",
      provenance_kind: "operator",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:05:00Z",
      status_changed_at: "2026-06-02T12:05:00Z",
    },
  });
  vi.mocked(updateProjectHandoffStatus).mockResolvedValue({
    object: "project_handoff",
    data: {
      id: "handoff_new",
      project_id: project.id,
      work_item_id: workItem.id,
      title: "QA handoff",
      summary: "Ready for review.",
      recommended_next_action: "Start QA.",
      status: "accepted",
      provenance_kind: "operator",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:05:00Z",
      status_changed_at: "2026-06-02T12:05:00Z",
    },
  });
  vi.mocked(acceptProjectHandoffWithFollowUp).mockResolvedValue({
    object: "project_handoff_follow_up",
    data: {
      handoff: {
        id: "handoff_new",
        project_id: project.id,
        work_item_id: workItem.id,
        title: "QA handoff",
        summary: "Ready for review.",
        recommended_next_action: "Start QA.",
        target_assignment_id: "asgn_new",
        status: "accepted",
        provenance_kind: "operator",
        trust_label: "operator_reviewed",
        created_at: "2026-06-02T12:00:00Z",
        updated_at: "2026-06-02T12:05:00Z",
        status_changed_at: "2026-06-02T12:05:00Z",
      },
      assignment: {
        ...hecateAssignment,
        id: "asgn_new",
        status: "queued",
        execution: undefined,
      },
      outcome: "created",
      replayed: false,
    },
  });
  vi.mocked(deleteProjectHandoff).mockResolvedValue(undefined);
  vi.mocked(createProjectMemory).mockResolvedValue({
    object: "project_memory_entry",
    data: { ...memoryEntry, id: "mem_new", title: "Review posture" },
  });
  vi.mocked(updateProjectMemory).mockResolvedValue({
    object: "project_memory_entry",
    data: {
      ...memoryEntry,
      body: "Prefer small commits.",
      updated_at: "2026-06-02T10:00:00Z",
    },
  });
  vi.mocked(deleteProjectMemory).mockResolvedValue(undefined);
  vi.mocked(promoteProjectMemoryCandidate).mockResolvedValue({
    object: "project_memory_candidate",
    data: {
      ...memoryCandidate,
      status: "promoted",
      promoted_memory_id: "mem_promoted",
    },
  });
  vi.mocked(rejectProjectMemoryCandidate).mockResolvedValue({
    object: "project_memory_candidate",
    data: { ...memoryCandidate, status: "rejected" },
  });
  vi.mocked(startProjectAssignment).mockResolvedValue({
    object: "project_assignment",
    data: { ...hecateAssignment, status: "running" },
  });
  vi.mocked(createProjectWorkItem).mockResolvedValue({
    object: "project_work_item",
    data: { ...workItem, id: "work_new", title: "New cockpit work" },
  });
  vi.mocked(createProjectAssignment).mockResolvedValue({
    object: "project_assignment",
    data: {
      ...hecateAssignment,
      id: "asgn_new",
      status: "queued",
      execution: undefined,
    },
  });
  vi.mocked(createProjectWorkRole).mockResolvedValue({
    object: "project_role",
    data: {
      id: "role_frontend_custom",
      project_id: "proj_1",
      name: "Frontend implementer",
      skill_ids: ["frontend"],
      built_in: false,
    },
  });
  vi.mocked(updateProjectWorkRole).mockResolvedValue({
    object: "project_role",
    data: {
      id: "role_frontend_custom",
      project_id: "proj_1",
      name: "Frontend implementer",
      default_driver_kind: "external_agent",
      default_provider: "anthropic",
      default_model: "claude-sonnet-4",
      default_agent_profile: "safe_external_review",
      skill_ids: ["frontend"],
      built_in: false,
    },
  });
  vi.mocked(deleteProjectWorkRole).mockResolvedValue(undefined);
  vi.mocked(updateProjectWorkItem).mockResolvedValue({
    object: "project_work_item",
    data: {
      ...workItem,
      title: "Edited cockpit UI",
      status: "review",
      priority: "urgent",
    },
  });
  vi.mocked(deleteProjectWorkItem).mockResolvedValue(undefined);
  vi.mocked(updateProjectAssignment).mockResolvedValue({
    object: "project_assignment",
    data: {
      ...hecateAssignment,
      role_id: "software_developer",
      status: "running",
    },
  });
  vi.mocked(deleteProjectAssignment).mockResolvedValue(undefined);
  vi.mocked(updateProject).mockResolvedValue({
    object: "project",
    data: {
      ...project,
      default_provider: "ollama",
      default_model: "ministral-3:latest",
      default_workspace_mode: "in_place",
    },
  });
  vi.mocked(discoverProjectRoots).mockResolvedValue({
    object: "project",
    data: project,
  });
  vi.mocked(discoverProjectContextSources).mockResolvedValue({
    object: "project",
    data: project,
  });
}

function directWrapper(initialState: Parameters<typeof ProjectsProvider>[0]["initialState"]) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <SettingsProvider>
        <ProvidersAndModelsProvider>
          <ProjectsProvider initialState={initialState}>
            <RuntimeProvider>
              <ChatProvider>{children}</ChatProvider>
            </RuntimeProvider>
          </ProjectsProvider>
        </ProvidersAndModelsProvider>
      </SettingsProvider>
    );
  };
}

async function openProjectAssistant() {
  const summary = await screen.findByText("Project Assistant", { selector: "span" });
  const disclosure = summary.closest("details");
  if (disclosure && !disclosure.open) {
    await userEvent.click(summary);
  }
  return screen.findByRole("region", { name: "Project Assistant" });
}

function expectLaunchContextContract(text: string) {
  const sectionLabels = launchContextContract.sections.map((section) =>
    section === "Project" ? "Project:" : section,
  );
  for (const section of sectionLabels) {
    expect(text).toContain(section);
  }
  for (const field of Object.values(launchContextContract.fields).flat()) {
    expect(text).toContain(`- ${field}:`);
  }
}

function expectNoProjectSubresourceCalls(projectID: string) {
  const calls: unknown[][] = [
    ...vi.mocked(getProjectActivity).mock.calls,
    ...vi.mocked(getProjectHealth).mock.calls,
    ...vi.mocked(getProjectOperationsBrief).mock.calls,
    ...vi.mocked(getProjectSetupReadiness).mock.calls,
    ...vi.mocked(getProjectWorkRoles).mock.calls,
    ...vi.mocked(getProjectWorkItems).mock.calls,
    ...vi.mocked(getProjectWorkItem).mock.calls,
    ...vi.mocked(getProjectWorkItemReadiness).mock.calls,
    ...vi.mocked(getProjectAssignments).mock.calls,
    ...vi.mocked(getProjectCollaborationArtifacts).mock.calls,
    ...vi.mocked(getProjectHandoffs).mock.calls,
    ...vi.mocked(getProjectMemory).mock.calls,
    ...vi.mocked(getProjectMemoryCandidates).mock.calls,
    ...vi.mocked(getProjectSkills).mock.calls,
  ];
  expect(calls.some(([calledProjectID]) => calledProjectID === projectID)).toBe(false);
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.mocked(getProjects).mockClear();
  vi.mocked(deleteProjectRequest).mockReset();
  vi.mocked(getProjectActivity).mockReset();
  vi.mocked(getProjectHealth).mockReset();
  vi.mocked(getProjectOperationsBrief).mockReset();
  vi.mocked(getProjectSetupReadiness).mockReset();
  vi.mocked(getProjectWorkRoles).mockReset();
  vi.mocked(getTeammates).mockReset();
  vi.mocked(getProjectRoster).mockReset();
  vi.mocked(getTeammateResponsibilities).mockReset();
  vi.mocked(putProjectRosterMember).mockReset();
  vi.mocked(getProjectWorkItems).mockReset();
  vi.mocked(getProjectWorkItem).mockReset();
  vi.mocked(getProjectWorkItemReadiness).mockReset();
  vi.mocked(getProjectAssignments).mockReset();
  vi.mocked(getProjectAssignmentContext).mockReset();
  vi.mocked(getProjectAssignmentLaunchReadiness).mockReset();
  vi.mocked(getProjectAssignmentPreflight).mockReset();
  vi.mocked(getProjectAssistantContext).mockReset();
  vi.mocked(getProjectCollaborationArtifacts).mockReset();
  vi.mocked(getProjectHandoffs).mockReset();
  vi.mocked(getProjectMemory).mockReset();
  vi.mocked(getProjectMemoryCandidates).mockReset();
  vi.mocked(getProjectSkills).mockReset();
  vi.mocked(getAgentPresets).mockReset();
  vi.mocked(createAgentPreset).mockReset();
  vi.mocked(updateAgentPreset).mockReset();
  vi.mocked(deleteAgentPreset).mockReset();
  vi.mocked(draftProjectAssistant).mockReset();
  vi.mocked(applyProjectAssistant).mockReset();
  vi.mocked(chooseWorkspaceDirectory).mockReset();
  vi.mocked(createProjectHandoff).mockReset();
  vi.mocked(createProjectCollaborationArtifact).mockReset();
  vi.mocked(updateProjectHandoff).mockReset();
  vi.mocked(updateProjectHandoffStatus).mockReset();
  vi.mocked(acceptProjectHandoffWithFollowUp).mockReset();
  vi.mocked(deleteProjectHandoff).mockReset();
  vi.mocked(createProjectMemory).mockReset();
  vi.mocked(createProjectRoot).mockReset();
  vi.mocked(updateProjectRoot).mockReset();
  vi.mocked(deleteProjectRoot).mockReset();
  vi.mocked(updateProjectMemory).mockReset();
  vi.mocked(discoverProjectSkills).mockReset();
  vi.mocked(updateProjectSkill).mockReset();
  vi.mocked(deleteProjectMemory).mockReset();
  vi.mocked(promoteProjectMemoryCandidate).mockReset();
  vi.mocked(rejectProjectMemoryCandidate).mockReset();
  vi.mocked(startProjectAssignment).mockReset();
  vi.mocked(createProjectWorkItem).mockReset();
  vi.mocked(createProjectWorktreeRoot).mockReset();
  vi.mocked(createProjectAssignment).mockReset();
  vi.mocked(createProjectWorkRole).mockReset();
  vi.mocked(updateProjectWorkRole).mockReset();
  vi.mocked(deleteProjectWorkRole).mockReset();
  vi.mocked(updateProjectWorkItem).mockReset();
  vi.mocked(deleteProjectWorkItem).mockReset();
  vi.mocked(replaceProjectAssignment).mockReset();
  vi.mocked(updateProjectAssignment).mockReset();
  vi.mocked(deleteProjectAssignment).mockReset();
  vi.mocked(updateProject).mockReset();
  vi.mocked(discoverProjectRoots).mockReset();
  vi.mocked(discoverProjectContextSources).mockReset();
});

describe("ProjectsView index", () => {
  it("renders project rows as compact navigation with update recency", async () => {
    resetProjectWorkMocks();
    const recentlyUpdatedProject = {
      ...project,
      updated_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    };
    window.localStorage.setItem("hecate.project", recentlyUpdatedProject.id);
    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [recentlyUpdatedProject] }),
    });

    const projectList = screen.getByRole("region", { name: "Projects" });
    expect(projectList.style.width).toBe("220px");
    expect(within(projectList).getByText("1 record")).toBeTruthy();
    expect(within(projectList).queryByText("1 records")).toBeNull();
    expect(screen.getByRole("link", { name: "Open project Hecate" })).toBeTruthy();
    expect(within(projectList).queryByText("/Users/alice/dev/hecate")).toBeNull();
    expect(screen.getByText("/Users/alice/dev/hecate · qwen2.5-coder")).toBeTruthy();
    expect(within(projectList).queryByText("ollama / qwen2.5-coder")).toBeNull();
    expect(within(projectList).getByText("Updated 2h ago")).toBeTruthy();
    expect(within(projectList).getByRole("button", { name: "Add" })).toHaveClass("btn-ghost");
    expect((await screen.findAllByText("Build cockpit UI")).length).toBeGreaterThan(0);
  });

  it("shows project onboarding before the selected project has work or setup state", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: emptyActivityData(),
    });
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(getProjectSetupReadiness).mockResolvedValue({
      object: "project_setup_readiness",
      data: projectSetupReadinessData(project.id, {
        show_onboarding: true,
        setup_started: false,
        first_work_ready: false,
        summary: {
          work_item_count: 0,
          role_count: 0,
          skill_count: 0,
          enabled_context_source_count: 0,
          saved_memory_count: 0,
          pending_memory_candidate_count: 0,
          has_purpose: true,
          has_active_root: true,
          missing_defaults: false,
        },
        checks: [
          {
            id: "workspace_source",
            label: "Workspace source",
            detail: "/Users/alice/dev/hecate",
            status: "ready",
          },
        ],
      }),
    });
    window.localStorage.setItem("hecate.project", project.id);
    window.localStorage.setItem("hecate.projects.panel_collapsed", "1");

    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [project] }),
    });

    expect(await screen.findByRole("region", { name: "Project onboarding" })).toBeTruthy();
    expect(screen.getByText("Set up Hecate")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set up project" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Projects" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open project Hecate" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Collapse projects panel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Expand projects panel" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Collapsed projects panel" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Project work items" })).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Project workspace views" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Work coordination" })).toBeNull();
    expect(screen.queryByText("No work items for this project.")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Set up project" }));
    await waitFor(() => {
      expect(draftProjectAssistant).toHaveBeenCalledWith({
        project_id: project.id,
        request: "Set up project guidance",
        draft_mode: "bootstrap",
      });
    });
    const overviewTab = await screen.findByRole("tab", { name: "Overview" });
    expect(overviewTab).toHaveAttribute("aria-selected", "true");
    const assistant = await screen.findByRole("region", {
      name: "Project Assistant",
    });
    expect(within(assistant).queryByRole("button", { name: "Set up project" })).toBeNull();
    expect(within(assistant).getByRole("button", { name: "Dismiss setup" })).toBeTruthy();
    const applySetup = within(assistant).getByRole("button", { name: "Apply setup" });
    await waitFor(() => expect(applySetup).toHaveFocus());
    expect(within(assistant).queryByLabelText("Request")).toBeNull();
    expect(within(assistant).queryByRole("button", { name: "Draft proposal" })).toBeNull();
  });

  it("opens first work directly from authoritative rootless readiness", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: emptyActivityData(),
    });
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(getProjectSetupReadiness).mockResolvedValue({
      object: "project_setup_readiness",
      data: projectSetupReadinessData(project.id, {
        show_onboarding: true,
        setup_started: false,
        first_work_ready: false,
        summary: {
          work_item_count: 0,
          role_count: 0,
          skill_count: 0,
          enabled_context_source_count: 0,
          saved_memory_count: 0,
          pending_memory_candidate_count: 0,
          has_purpose: true,
          has_active_root: false,
          missing_defaults: false,
        },
        primary_action: {
          type: "create_work_item",
          project_id: project.id,
          label: "Create first work",
        },
        checks: [],
      }),
    });
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();

    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [{ ...project, roots: [] }] }),
    });

    const onboarding = await screen.findByRole("region", { name: "Project onboarding" });
    await user.click(within(onboarding).getByRole("button", { name: "Create first work" }));

    expect(await screen.findByRole("dialog", { name: "New work item" })).toBeTruthy();
    expect(draftProjectAssistant).not.toHaveBeenCalled();
  });

  it("restores onboarding disclosure focus after a delayed setup refresh", async () => {
    resetProjectWorkMocks();
    const readiness = projectSetupReadinessData(project.id, {
      show_onboarding: true,
      setup_started: false,
      first_work_ready: false,
    });
    let resolveRefreshReadiness = (_value: {
      object: "project_setup_readiness";
      data: ProjectSetupReadiness;
    }) => {};
    const refreshReadiness = new Promise<{
      object: "project_setup_readiness";
      data: ProjectSetupReadiness;
    }>((resolve) => {
      resolveRefreshReadiness = resolve;
    });
    vi.mocked(getProjectSetupReadiness)
      .mockResolvedValue({ object: "project_setup_readiness", data: readiness })
      .mockResolvedValueOnce({ object: "project_setup_readiness", data: readiness })
      .mockImplementationOnce(async () => refreshReadiness);
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(updateProject).mockResolvedValue({
      object: "project",
      data: { ...project, default_workspace_mode: "persistent" },
    });
    window.localStorage.setItem("hecate.project", project.id);
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project] }),
    });

    let onboarding = await screen.findByRole("region", { name: "Project onboarding" });
    await userEvent.click(within(onboarding).getByText("Setup details"));
    const settingsTrigger = within(onboarding).getByRole("button", {
      name: "Project settings",
    });
    await userEvent.click(settingsTrigger);
    const settingsPanel = screen.getByRole("complementary", { name: "Project settings panel" });
    await userEvent.selectOptions(
      within(settingsPanel).getByLabelText("Workspace behavior"),
      "persistent",
    );
    await userEvent.click(within(settingsPanel).getByRole("button", { name: "Save settings" }));

    await waitFor(() => {
      expect(screen.queryByRole("complementary", { name: "Project settings panel" })).toBeNull();
    });
    expect(await screen.findByRole("region", { name: "Project setup loading" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Project settings" })).not.toHaveFocus();

    await act(async () => {
      resolveRefreshReadiness({ object: "project_setup_readiness", data: readiness });
      await refreshReadiness;
    });

    onboarding = await screen.findByRole("region", { name: "Project onboarding" });
    await waitFor(() => {
      expect(within(onboarding).getByText("Setup details").closest("summary")).toHaveFocus();
    });
  });

  it("does not flash ready-project navigation while onboarding readiness is loading", async () => {
    resetProjectWorkMocks();
    let resolveReadiness = (_value: {
      object: "project_setup_readiness";
      data: ProjectSetupReadiness;
    }) => {};
    const readinessRequest = new Promise<{
      object: "project_setup_readiness";
      data: ProjectSetupReadiness;
    }>((resolve) => {
      resolveReadiness = resolve;
    });
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(getProjectSetupReadiness).mockImplementation(async () => readinessRequest);
    window.localStorage.setItem("hecate.project", project.id);

    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project] }),
    });

    expect(await screen.findByRole("region", { name: "Project setup loading" })).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Project workspace views" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Project overview" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Project onboarding" })).toBeNull();

    await act(async () => {
      resolveReadiness({
        object: "project_setup_readiness",
        data: projectSetupReadinessData(project.id, {
          show_onboarding: true,
          setup_started: false,
          first_work_ready: false,
        }),
      });
      await readinessRequest;
    });

    expect(await screen.findByRole("region", { name: "Project onboarding" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Project setup loading" })).toBeNull();
  });

  it("fails closed and retries when setup readiness cannot be loaded", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(getProjectSetupReadiness).mockRejectedValue(
      new Error("Setup readiness is temporarily unavailable."),
    );
    window.localStorage.setItem("hecate.project", project.id);

    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project] }),
    });

    const unavailable = await screen.findByRole("region", {
      name: "Project setup unavailable",
    });
    expect(within(unavailable).getByRole("alert")).toHaveTextContent(
      "Setup readiness is temporarily unavailable.",
    );
    expect(screen.queryByRole("tablist", { name: "Project workspace views" })).toBeNull();
    const callsBeforeRetry = vi.mocked(getProjectSetupReadiness).mock.calls.length;

    await userEvent.click(within(unavailable).getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(vi.mocked(getProjectSetupReadiness).mock.calls.length).toBeGreaterThan(
        callsBeforeRetry,
      );
    });
    expect(await screen.findByRole("region", { name: "Project setup unavailable" })).toBeTruthy();
  });

  it("guides bootstrapped projects from Overview to their first work item", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: emptyActivityData(),
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [],
    });
    vi.mocked(getProjectSetupReadiness).mockResolvedValue({
      object: "project_setup_readiness",
      data: projectSetupReadinessData(project.id, {
        show_onboarding: false,
        setup_started: true,
        first_work_ready: true,
        summary: {
          work_item_count: 0,
          role_count: 0,
          skill_count: 0,
          enabled_context_source_count: 1,
          saved_memory_count: 0,
          pending_memory_candidate_count: 0,
          has_purpose: true,
          has_active_root: true,
          missing_defaults: false,
        },
      }),
    });
    const bootstrappedProject: ProjectRecord = {
      ...project,
      context_sources: [
        {
          id: "ctx_agents",
          kind: "workspace_instruction",
          title: "AGENTS.md",
          path: "AGENTS.md",
          enabled: true,
          source_category: "workspace_guidance",
          trust_label: "workspace_guidance",
          created_at: "2026-06-02T09:00:00Z",
          updated_at: "2026-06-02T09:00:00Z",
        },
      ],
    };
    window.localStorage.setItem("hecate.project", bootstrappedProject.id);

    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [bootstrappedProject] }),
    });

    expect(await screen.findByRole("region", { name: "Project Assistant" })).toBeTruthy();
    expect(screen.queryByText("Set up Hecate")).toBeNull();
    expect(screen.getByRole("tablist", { name: "Project workspace views" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Project overview" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Work coordination" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Set up project" })).toBeNull();
    expect(screen.getByRole("button", { name: "Create first work" })).toHaveClass("btn-primary");
    expect(
      screen.getByText("Setup details", { selector: "summary" }).closest("details"),
    ).not.toHaveAttribute("open");
    expect(screen.queryByLabelText("Request")).toBeNull();
    expect(screen.queryByRole("button", { name: "Draft proposal" })).toBeNull();
  });

  it("prefills first work creation from setup context", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: emptyActivityData(),
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [role],
    });
    vi.mocked(getProjectMemoryCandidates).mockResolvedValue({
      object: "project_memory_candidates",
      data: [memoryCandidate],
    });
    vi.mocked(getProjectSkills).mockResolvedValue({
      object: "project_skills",
      data: [projectSkill],
    });
    const bootstrappedProject: ProjectRecord = {
      ...project,
      description: "Make Hecate usable for supervised project work.",
      context_sources: [
        {
          id: "ctx_agents",
          kind: "workspace_instruction",
          title: "AGENTS.md",
          path: "AGENTS.md",
          enabled: true,
          source_category: "workspace_guidance",
          trust_label: "workspace_guidance",
          created_at: "2026-06-02T09:00:00Z",
          updated_at: "2026-06-02T09:00:00Z",
        },
      ],
    };
    vi.mocked(getProjectSetupReadiness).mockResolvedValue({
      object: "project_setup_readiness",
      data: projectSetupReadinessData(bootstrappedProject.id, {
        show_onboarding: false,
        setup_started: true,
        first_work_ready: true,
        summary: {
          work_item_count: 0,
          role_count: 1,
          skill_count: 1,
          enabled_context_source_count: 1,
          saved_memory_count: 0,
          pending_memory_candidate_count: 1,
          has_purpose: true,
          has_active_root: true,
          missing_defaults: false,
        },
      }),
    });
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", bootstrappedProject.id);

    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [bootstrappedProject] }),
    });

    const assistant = await screen.findByRole("region", {
      name: "Project Assistant",
    });
    await within(assistant).findByText(/1 role · 1 memory suggestion/);
    await user.click(within(assistant).getByRole("button", { name: "Create first work" }));

    const dialog = await screen.findByRole("dialog", { name: "New work item" });
    expect(within(dialog).getByLabelText("Title")).toHaveValue("Plan first work for Hecate");
    const brief = within(dialog).getByLabelText("Brief") as HTMLTextAreaElement;
    expect(brief.value).toContain("Purpose: Make Hecate usable for supervised project work.");
    expect(brief.value).toContain("Guidance: AGENTS.md");
    expect(brief.value).toContain("Relevant skills: Backend");
    expect(brief.value).toContain(
      "Review memory candidates before relying on them: Generated summary",
    );
    expect(within(dialog).getByLabelText("Owner role")).toHaveValue("software_developer");
    expect(createProjectWorkItem).not.toHaveBeenCalled();
  });

  it("does not build a first-work draft without setup context", () => {
    expect(
      buildFirstWorkItemDraft({
        memoryCandidates: [],
        project: { ...project, description: "", context_sources: [] },
        projectSkills: [],
        roles: [],
        workItems: [],
      }),
    ).toBeUndefined();
  });

  it("opens blank work creation when project already has work items", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: emptyActivityData(),
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [workItem],
    });
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [role],
    });
    vi.mocked(getProjectMemoryCandidates).mockResolvedValue({
      object: "project_memory_candidates",
      data: [memoryCandidate],
    });
    vi.mocked(getProjectSkills).mockResolvedValue({
      object: "project_skills",
      data: [projectSkill],
    });
    const bootstrappedProject: ProjectRecord = {
      ...project,
      description: "Make Hecate usable for supervised project work.",
      context_sources: [
        {
          id: "ctx_agents",
          kind: "workspace_instruction",
          title: "AGENTS.md",
          path: "AGENTS.md",
          enabled: true,
          source_category: "workspace_guidance",
          trust_label: "workspace_guidance",
          created_at: "2026-06-02T09:00:00Z",
          updated_at: "2026-06-02T09:00:00Z",
        },
      ],
    };
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", bootstrappedProject.id);

    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [bootstrappedProject] }),
    });

    const workPanel = await screen.findByRole("region", {
      name: "Work coordination",
    });
    await user.click(within(workPanel).getByRole("button", { name: "Work" }));

    const dialog = await screen.findByRole("dialog", { name: "New work item" });
    expect(within(dialog).getByLabelText("Title")).toHaveValue("");
    expect(within(dialog).getByLabelText("Brief")).toHaveValue("");
    expect(within(dialog).getByLabelText("Owner role")).toHaveValue("software_developer");
    expect(createProjectWorkItem).not.toHaveBeenCalled();
  });

  it("opens only the requested project roster and clears its route on Escape", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    const other = { ...project, id: "proj_other", name: "Other project" };
    vi.mocked(updateProject).mockResolvedValueOnce({ object: "project", data: other });
    window.localStorage.setItem("hecate.project", project.id);
    const onNavigate = vi.fn();
    const navigation = {
      projectID: other.id,
      view: "overview",
      workItemID: null,
      roster: true,
    } as const;
    const { rerender } = render(<ProjectsView navigation={navigation} onNavigate={onNavigate} />, {
      wrapper: directWrapper({ projects: [project, other], loaded: true }),
    });
    const dialog = within(await screen.findByRole("dialog", { name: "Project roster" }));
    await dialog.findByText(/No teammates yet/);
    expect(dialog.getByRole("button", { name: "Add teammate" })).toHaveFocus();
    expect(vi.mocked(getProjectRoster).mock.calls.map(([id]) => id)).toEqual([other.id]);
    expect(putProjectRosterMember).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onNavigate).toHaveBeenCalledWith({ projectID: other.id }, "replace");
    rerender(
      <ProjectsView navigation={{ ...navigation, roster: undefined }} onNavigate={onNavigate} />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Project roster" })).toHaveFocus();
  });

  it("does not substitute the active project for a missing roster destination", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    render(
      <ProjectsView
        navigation={{ projectID: "missing", view: "overview", workItemID: null, roster: true }}
      />,
      { wrapper: directWrapper({ projects: [project], loaded: true }) },
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(getProjectRoster).not.toHaveBeenCalled();
  });

  it("manages the selected project roster on demand and shows responsibility hints without assigning a teammate", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const now = "2026-06-01T10:00:00Z";
    const teammate = { id: "athena", name: "Athena", created_at: now, updated_at: now };
    const member = {
      project_id: project.id,
      teammate_id: teammate.id,
      membership_revision: "m1",
      role_id: role.id,
      updated_at: now,
    };
    vi.mocked(getTeammates).mockResolvedValue({ object: "teammates", data: [teammate] });
    vi.mocked(getProjectRoster)
      .mockResolvedValueOnce({ object: "project_roster", data: [] })
      .mockResolvedValue({ object: "project_roster", data: [member] });
    vi.mocked(putProjectRosterMember).mockResolvedValue({
      object: "project_roster_member",
      data: member,
    });
    render(<WorkProjects />, { wrapper: directWrapper({ projects: [project] }) });
    const trigger = await screen.findByRole("button", { name: "Project roster" });
    expect(getTeammates).not.toHaveBeenCalled();
    const user = userEvent.setup();
    await user.click(trigger);
    const roster = within(await screen.findByRole("dialog", { name: "Project roster" }));
    await roster.findByText(/No teammates yet/);
    expect(getProjectRoster).toHaveBeenCalledWith(project.id, expect.any(AbortSignal));
    await user.click(roster.getByRole("button", { name: "Add teammate" }));
    await user.selectOptions(roster.getByLabelText("Teammate"), "");
    expect(roster.getByLabelText("Chat profile")).toHaveAccessibleDescription(
      /No eligible profiles.*enable tools for Hecate Chat or All Hecate work/,
    );
    await user.selectOptions(roster.getByLabelText("Teammate"), teammate.id);
    expect(roster.queryByLabelText("Chat profile")).toBeNull();
    await user.selectOptions(roster.getByLabelText("Project responsibility"), role.id);
    await user.click(roster.getByRole("button", { name: "Add to project" }));
    expect(putProjectRosterMember).toHaveBeenCalledWith(project.id, teammate.id, role.id);
    expect(await roster.findByText("Athena")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
    await user.click(await screen.findByRole("button", { name: "Add assignment" }));
    expect(await screen.findByText(/On the roster: Athena/)).toBeVisible();
    expect(createProjectAssignment).not.toHaveBeenCalled();
  });

  it("offers parallel work to the selected pair and restores roster focus", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const now = "2026-06-01T10:00:00Z";
    const members = ["Athena", "Hermes"].map((name) => ({
      id: name.toLowerCase(),
      name,
      created_at: now,
      updated_at: now,
    }));
    vi.mocked(getTeammates).mockResolvedValue({ object: "teammates", data: members });
    vi.mocked(getProjectRoster).mockResolvedValue({
      object: "project_roster",
      data: members.map((m) => ({
        project_id: project.id,
        teammate_id: m.id,
        membership_revision: "revision-" + m.id,
        updated_at: now,
      })),
    });
    render(<WorkProjects onOpenTask={vi.fn()} />, {
      wrapper: directWrapper({ projects: [project] }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Project roster" }));
    await user.click(await screen.findByRole("button", { name: "Parallel work" }));
    const dialog = within(screen.getByRole("dialog", { name: "Parallel work" }));
    expect(dialog.getAllByLabelText("Teammate")).toHaveLength(2);
    expect(dialog.getByRole("button", { name: "Review both Tasks" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("button", { name: "Parallel work" })).toHaveFocus();
  });

  it("opens recurring work only for the chosen membership and restores roster focus", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const now = "2026-06-01T10:00:00Z";
    const teammate = { id: "athena", name: "Athena", created_at: now, updated_at: now };
    vi.mocked(getTeammates).mockResolvedValue({ object: "teammates", data: [teammate] });
    vi.mocked(getProjectRoster).mockResolvedValue({
      object: "project_roster",
      data: [
        {
          project_id: project.id,
          teammate_id: teammate.id,
          membership_revision: "m1",
          updated_at: now,
        },
      ],
    });
    render(<WorkProjects onOpenTask={vi.fn()} />, {
      wrapper: directWrapper({ projects: [project] }),
    });
    const trigger = await screen.findByRole("button", { name: "Project roster" });
    const user = userEvent.setup();
    await user.click(trigger);
    const roster = within(await screen.findByRole("dialog", { name: "Project roster" }));
    await roster.findByText("Athena");
    expect(roster.queryByRole("button", { name: "Parallel work" })).toBeNull();
    expect(getTeammateResponsibilities).not.toHaveBeenCalled();
    await user.click(roster.getByRole("button", { name: "Recurring work for Athena" }));
    await screen.findByText(/No recurring work yet/);
    expect(getTeammateResponsibilities).toHaveBeenCalledWith(
      project.id,
      teammate.id,
      "m1",
      expect.any(AbortSignal),
    );
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("button", { name: "Recurring work for Athena" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  it("keeps cockpit controls and work coordination in stable regions when work items exist", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);

    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [project] }),
    });

    expect(await screen.findByText("Expose project work and native starts.")).toBeTruthy();
    const projectList = screen.getByRole("region", { name: "Projects" });
    const detail = screen.getByRole("region", { name: "Selected work item" });
    const workPanel = screen.getByRole("region", { name: "Work coordination" });
    const selectedWorkCard = within(detail).getByRole("article", {
      name: "Build cockpit UI work item",
    });
    expect(within(projectList).queryByText("/Users/alice/dev/hecate")).toBeNull();
    expect(screen.getByText("/Users/alice/dev/hecate · qwen2.5-coder")).toBeTruthy();
    expect(within(selectedWorkCard).getByText("Brief")).toBeTruthy();
    expect(within(selectedWorkCard).getByText("Assignments")).toBeTruthy();
    expect(within(selectedWorkCard).getByText("Collaboration Artifacts")).toBeTruthy();
    expect(within(selectedWorkCard).getByText("Handoffs")).toBeTruthy();
    const headerActions = screen.getByLabelText("Project header actions");
    expect(headerActions).toBeTruthy();
    expect(within(detail).queryByLabelText("Project header actions")).toBeNull();
    const actionLabels = within(headerActions)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? "");
    expect(actionLabels[0]).toMatch(/^Project attention/);
    expect(actionLabels.slice(1)).toEqual([
      "Project roster",
      "Roles",
      "Work policies",
      "Project settings",
      "Refresh project work",
    ]);
    expect(within(detail).queryByText("Cockpit")).toBeNull();
    expect(within(workPanel).getByRole("button", { name: "Work" })).toBeTruthy();
    expect(within(workPanel).getByText("Work Queue")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Project work items" })).toBeNull();

    await openProjectAttentionMenu();
    expect(screen.getByRole("dialog", { name: "Needs Attention" })).toBeTruthy();
    fireEvent.mouseDown(workPanel);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Needs Attention" })).toBeNull();
    });
  });

  it("opens ready projects on overview before work coordination", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);

    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project] }),
    });

    expect(await screen.findByRole("region", { name: "Project overview" })).toBeTruthy();
    const workspace = screen.getByRole("region", { name: "Project workspace" });
    const tabs = within(workspace).getByRole("tablist", {
      name: "Project workspace views",
    });
    expect(within(workspace).queryByRole("region", { name: "Project Assistant" })).toBeNull();
    expect(screen.getByRole("region", { name: "Project overview" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Work queue" })).toBeNull();
    expect(screen.getByRole("button", { name: /Project attention/ })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Project continuity" })).toBeNull();
    expect(within(tabs).getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(tabs).getByRole("tab", { name: /Work/ })).toBeTruthy();
    expect(within(tabs).getByRole("tab", { name: /Timeline/ })).toBeTruthy();
    expect(within(tabs).getByRole("tab", { name: /Memory/ })).toBeTruthy();
    expect(within(tabs).getByRole("tab", { name: /Skills/ })).toBeTruthy();
    expect(tabs.style.gridTemplateColumns).toBe("repeat(5, minmax(104px, 1fr))");
    expect(tabs.style.overflowX).toBe("auto");

    await openProjectWorkspaceTab(/^Work/);
    const assistant = within(workspace).getByRole("region", {
      name: "Project Assistant",
    });
    const workPanel = within(workspace).getByRole("region", {
      name: "Work coordination",
    });
    expect(within(workPanel).getByRole("region", { name: "Project Assistant" })).toBe(assistant);
    expect(workPanel.querySelector(".project-work-coordination-grid")).toBeTruthy();
    expect(within(workspace).getByRole("heading", { name: "Build cockpit UI" })).toBeTruthy();
    expect(within(workspace).queryByLabelText("Project timeline")).toBeNull();

    await openProjectWorkspaceTab(/Timeline/);
    expect(within(workspace).getByLabelText("Project timeline")).toBeTruthy();
    expect(within(workspace).queryByRole("heading", { name: "Build cockpit UI" })).toBeNull();

    await openProjectWorkspaceTab(/Memory/);
    expect(
      within(workspace).getByText(
        "No saved memory yet. Add only durable guidance the operator has confirmed.",
      ),
    ).toBeTruthy();
    expect(within(workspace).queryByLabelText("Project timeline")).toBeNull();
  });

  it("renders and updates project skills from the registry", async () => {
    resetProjectWorkMocks();
    const stalledOperations = new Promise<{
      object: "project_operations_brief";
      data: ProjectOperationsBrief;
    }>(() => {});
    vi.mocked(getProjectOperationsBrief)
      .mockResolvedValueOnce({
        object: "project_operations_brief",
        data: emptyOperationsBriefData(),
      })
      .mockImplementation(async () => stalledOperations);
    vi.mocked(getProjectSkills).mockResolvedValue({
      object: "project_skills",
      data: [projectSkill],
    });
    vi.mocked(discoverProjectSkills).mockResolvedValue({
      object: "project_skills",
      data: [
        {
          ...projectSkill,
          id: "qa",
          title: "QA",
          path: ".agents/skills/qa/SKILL.md",
        },
      ],
    });
    vi.mocked(updateProjectSkill).mockResolvedValue({
      object: "project_skill",
      data: { ...projectSkill, enabled: false },
    });
    window.localStorage.setItem("hecate.project", project.id);

    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [project] }),
    });

    await openProjectWorkspaceTab(/Skills/);
    const workspace = screen.getByRole("region", { name: "Project workspace" });
    expect(within(workspace).getByText("Build backend changes.", { selector: "div" })).toBeTruthy();
    const enabledCheckbox = within(workspace).getByRole("checkbox", {
      name: "Enable skill Backend",
    });
    await userEvent.click(enabledCheckbox);
    await waitFor(() => {
      expect(updateProjectSkill).toHaveBeenCalledWith(project.id, "backend", {
        enabled: false,
      });
      expect(enabledCheckbox).not.toBeDisabled();
    });
    const discoverButton = within(workspace).getByRole("button", {
      name: "Find skills",
    });
    await userEvent.click(discoverButton);
    await waitFor(() => {
      expect(discoverProjectSkills).toHaveBeenCalledWith(project.id);
      expect(discoverButton).not.toBeDisabled();
      expect(discoverButton).toHaveTextContent("Find skills");
    });
    expect(await within(workspace).findByText(/\.agents\/skills\/qa\/SKILL\.md/)).toBeTruthy();
  });

  it("renders empty, loading, and error states for the project index", () => {
    const empty = render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [], loaded: true }),
    });
    expect(screen.getByText("No projects yet")).toBeTruthy();
    expect(screen.getByText("Add a project to begin")).toBeTruthy();
    expect(screen.getByText(/Create a project for any durable work area/)).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Project workspace views" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Project settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Work" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add" })).toHaveClass("btn-primary");
    expect(empty.container.querySelector(".projects-cockpit-shell")).toHaveClass(
      "projects-cockpit-shell--index-open",
    );
    empty.unmount();

    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [], loading: true }),
    });
    expect(screen.getByText("Loading projects…")).toBeTruthy();
    cleanup();

    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [], error: "project list failed" }),
    });
    expect(screen.getByText("project list failed")).toBeTruthy();
  });

  it("returns from a selected project to the compact project index", async () => {
    window.localStorage.setItem("hecate.project", project.id);
    const view = render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    const back = await screen.findByRole("button", { name: "Back to projects" });
    const shell = view.container.querySelector(".projects-cockpit-shell");
    expect(shell).toHaveClass("projects-cockpit-shell--detail-open");

    await userEvent.click(back);

    expect(shell).toHaveClass("projects-cockpit-shell--index-open");
  });

  it("uses existing project actions for create, rename, and delete", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    const deleteResult = {
      project_id: project.id,
      project_name: project.name,
      chat_sessions_deleted: 1,
      project_work_rows_deleted: 2,
      project_skills_deleted: 1,
      memory_entries_deleted: 3,
      memory_candidates_deleted: 4,
    };
    const actions = {
      ...createRuntimeConsoleActions(),
      createProject: vi.fn(async () => project),
      renameProject: vi.fn(async () => undefined),
      deleteProject: vi.fn(async () => deleteResult),
      selectProject: vi.fn(async () => undefined),
    };
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(withRuntimeConsole(<WorkProjects />, { state, actions }));

    await user.click(screen.getByRole("button", { name: "Add" }));
    const createDialog = await screen.findByRole("dialog", {
      name: "Create project",
    });
    fireEvent.change(within(createDialog).getByLabelText("Name"), {
      target: { value: "Research notebook" },
    });
    fireEvent.change(within(createDialog).getByLabelText("Purpose"), {
      target: { value: "Coordinate research sources." },
    });
    await user.click(within(createDialog).getByRole("button", { name: "Create project" }));
    expect(actions.createProject).toHaveBeenCalledWith({
      name: "Research notebook",
      description: "Coordinate research sources.",
    });
    expect(actions.selectProject).toHaveBeenCalledWith(project.id);
    actions.selectProject.mockClear();

    await user.click(screen.getByRole("button", { name: "Rename project Hecate" }));
    const renameInput = screen.getByLabelText("Rename Hecate");
    await user.type(renameInput, " workspace");
    expect(renameInput).toHaveValue("Hecate workspace");
    expect(actions.selectProject).not.toHaveBeenCalled();
    fireEvent.change(renameInput, {
      target: { value: "Hecate console" },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(actions.renameProject).toHaveBeenCalledWith(project.id, "Hecate console");

    await user.click(screen.getByRole("button", { name: "Delete project Hecate" }));
    expect(
      screen.getByText(/Workspace files and the git repository are not deleted/i),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Delete project record" }));
    expect(actions.deleteProject).toHaveBeenCalledWith(project.id);
  });

  it("keeps a failed project delete actionable in the dialog and retries", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    const deleteResult: ProjectDeleteRecord = {
      project_id: project.id,
      project_name: project.name,
      chat_sessions_deleted: 0,
      project_work_rows_deleted: 0,
      project_skills_deleted: 0,
      memory_entries_deleted: 0,
      memory_candidates_deleted: 0,
    };
    const deleteProject = vi
      .fn<() => Promise<ProjectDeleteRecord | null>>()
      .mockRejectedValueOnce(
        new ApiError("Project could not be deleted.", 500, "gateway_error", {
          operatorAction: "Try again, then open Observability if the failure continues.",
        }),
      )
      .mockResolvedValueOnce(deleteResult);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: { ...createRuntimeConsoleActions(), deleteProject },
      }),
    );

    await user.click(screen.getByRole("button", { name: "Delete project Hecate" }));
    const dialog = screen.getByRole("dialog", { name: "Delete project" });
    await user.click(within(dialog).getByRole("button", { name: "Delete project record" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Project could not be deleted. Try again, then open Observability if the failure continues.",
    );
    expect(screen.getByRole("link", { name: "Open project Hecate" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeEnabled();
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Delete project record" })).toHaveFocus(),
    );

    await user.click(within(dialog).getByRole("button", { name: "Delete project record" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Delete project" })).toBeNull(),
    );
    expect(deleteProject).toHaveBeenCalledTimes(2);
  });

  it("returns focus to Add when a deleted project row disappears", async () => {
    resetProjectWorkMocks();
    let finishDelete: ((value: ProjectDeleteRecord | null) => void) | undefined;
    const deleteResult: ProjectDeleteRecord = {
      project_id: project.id,
      project_name: project.name,
      chat_sessions_deleted: 0,
      project_work_rows_deleted: 0,
      project_skills_deleted: 0,
      memory_entries_deleted: 0,
      memory_candidates_deleted: 0,
    };
    const deleteProject = vi.fn(
      () =>
        new Promise<ProjectDeleteRecord | null>((resolve) => {
          finishDelete = resolve;
        }),
    );
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <>
          <WorkProjects />
          <RemoveProjectControl projectID={project.id} />
        </>,
        {
          state,
          actions: { ...createRuntimeConsoleActions(), deleteProject },
        },
      ),
    );

    await user.click(screen.getByRole("button", { name: "Delete project Hecate" }));
    await user.click(screen.getByRole("button", { name: "Delete project record" }));
    await waitFor(() => expect(deleteProject).toHaveBeenCalledTimes(1));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove deleted project from state" }));
      finishDelete?.(deleteResult);
    });

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Delete project" })).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Add" })).toHaveFocus();
  });

  it("guards repeated project create submissions while pending", async () => {
    resetProjectWorkMocks();
    let resolveCreate!: (value: ProjectRecord | null) => void;
    const actions = {
      ...createRuntimeConsoleActions(),
      createProject: vi.fn(
        () =>
          new Promise<ProjectRecord | null>((resolve) => {
            resolveCreate = resolve;
          }),
      ),
      selectProject: vi.fn(async () => undefined),
    };
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(withRuntimeConsole(<WorkProjects />, { state, actions }));

    await user.click(screen.getByRole("button", { name: "Add" }));
    const dialog = await screen.findByRole("dialog", { name: "Create project" });
    await user.type(within(dialog).getByLabelText("Name"), "Research notebook");
    const form = within(dialog).getByLabelText("Name").closest("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(actions.createProject).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Creating..." })).toHaveFocus();
    await user.keyboard("{Escape}");
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.getByRole("dialog", { name: "Create project" })).toBe(dialog);

    await act(async () => {
      resolveCreate(project);
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Create project" })).toBeNull();
    });
    expect(actions.selectProject).toHaveBeenCalledWith(project.id);
  });

  it("does not navigate when a pending create outlives the Projects surface", async () => {
    resetProjectWorkMocks();
    let resolveCreate!: (value: ProjectRecord | null) => void;
    const actions = {
      ...createRuntimeConsoleActions(),
      createProject: vi.fn(
        () =>
          new Promise<ProjectRecord | null>((resolve) => {
            resolveCreate = resolve;
          }),
      ),
      selectProject: vi.fn(async () => undefined),
    };
    const state = createRuntimeConsoleFixture({ projects: [], activeProjectID: "" });
    const onNavigate = vi.fn();
    function Harness() {
      const [inProjects, setInProjects] = useState(true);
      return (
        <>
          <button onClick={() => setInProjects(false)}>Leave Projects</button>
          {inProjects ? (
            <WorkProjects onNavigate={onNavigate} />
          ) : (
            <main aria-label="Chats workspace">Chats</main>
          )}
        </>
      );
    }
    const user = userEvent.setup();
    render(withRuntimeConsole(<Harness />, { state, actions }));

    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("Name"), "Late project");
    const form = screen.getByLabelText("Name").closest("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      screen.getByRole("button", { name: "Leave Projects" }).click();
    });
    expect(screen.getByRole("main", { name: "Chats workspace" })).toBeTruthy();

    await act(async () => {
      resolveCreate(project);
    });

    expect(screen.getByRole("main", { name: "Chats workspace" })).toBeTruthy();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(actions.selectProject).not.toHaveBeenCalled();
  });

  it("blocks project deletion after navigating away with visible image files", async () => {
    const user = userEvent.setup();
    const deleteProject = vi.fn(async () => ({
      project_id: project.id,
      project_name: project.name,
      chat_sessions_deleted: 1,
      project_work_rows_deleted: 0,
      project_skills_deleted: 0,
      memory_entries_deleted: 0,
      memory_candidates_deleted: 0,
    }));
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
      pendingChatAttachments: [
        {
          id: "draft-1",
          file: new File(["image"], "map.png", { type: "image/png" }),
        },
      ],
    });
    const actions = { ...createRuntimeConsoleActions(), deleteProject };
    render(withRuntimeConsole(<WorkProjects />, { state, actions }));

    await user.click(screen.getByRole("button", { name: "Delete project Hecate" }));
    await user.click(screen.getByRole("button", { name: "Delete project record" }));

    expect(deleteProject).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Delete project" });
    expect(dialog).toBeTruthy();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Remove attached files before changing or deleting chat ownership.",
    );
  });

  it("blocks project selection and creation while an unsent image draft exists", async () => {
    const user = userEvent.setup();
    const otherProject = { ...project, id: "project_2", name: "Other project" };
    const selectProject = vi.fn(async () => undefined);
    const createProject = vi.fn(async () => otherProject);
    const state = createRuntimeConsoleFixture({
      projects: [project, otherProject],
      activeProjectID: project.id,
      pendingChatAttachments: [
        {
          id: "draft-1",
          file: new File(["image"], "map.png", { type: "image/png" }),
        },
      ],
    });
    const actions = { ...createRuntimeConsoleActions(), createProject, selectProject };
    render(withRuntimeConsole(<WorkProjects />, { state, actions }));

    await user.click(screen.getByRole("link", { name: "Open project Other project" }));
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(selectProject).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Create project" })).toBeNull();
  });

  it("rechecks image ownership when a draft is attached after create opens", async () => {
    const user = userEvent.setup();
    const createProject = vi.fn(async () => ({ ...project, id: "project_late" }));
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const actions = { ...createRuntimeConsoleActions(), createProject };
    render(
      withRuntimeConsole(
        <>
          <ProjectImageOwnershipProbe />
          <WorkProjects />
        </>,
        { state, actions },
      ),
    );

    await user.click(screen.getByRole("button", { name: "Add" }));
    const createDialog = await screen.findByRole("dialog", { name: "Create project" });
    fireEvent.change(within(createDialog).getByLabelText("Name"), {
      target: { value: "Late project" },
    });
    await user.click(screen.getByRole("button", { name: "Attach project test image" }));
    await user.click(within(createDialog).getByRole("button", { name: "Create project" }));

    expect(createProject).not.toHaveBeenCalled();
    expect(
      within(createDialog).getByText(
        "Remove attached files before changing or deleting chat ownership.",
      ),
    ).toBeTruthy();
  });

  it("holds project-delete ownership while the backend is pending and denies late image work", async () => {
    const user = userEvent.setup();
    let finishDelete: ((value: ProjectDeleteRecord | null) => void) | undefined;
    const deleteProject = vi.fn(
      () =>
        new Promise<ProjectDeleteRecord | null>((resolve) => {
          finishDelete = resolve;
        }),
    );
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const actions = { ...createRuntimeConsoleActions(), deleteProject };
    render(
      withRuntimeConsole(
        <>
          <ProjectImageOwnershipProbe />
          <WorkProjects />
        </>,
        { state, actions },
      ),
    );

    await user.click(screen.getByRole("button", { name: "Delete project Hecate" }));
    await user.click(screen.getByRole("button", { name: "Delete project record" }));
    await waitFor(() => expect(deleteProject).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "Attach project test image" }));
    await user.click(screen.getByRole("button", { name: "Try project image submission" }));
    expect(screen.getByTestId("project-draft-count")).toHaveTextContent("0");
    expect(screen.getByTestId("project-turn-attempt")).toHaveTextContent("blocked");

    finishDelete?.({
      project_id: project.id,
      project_name: project.name,
      chat_sessions_deleted: 1,
      project_work_rows_deleted: 0,
      project_skills_deleted: 0,
      memory_entries_deleted: 0,
      memory_candidates_deleted: 0,
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Delete project" })).toBeNull(),
    );

    await user.click(screen.getByRole("button", { name: "Attach project test image" }));
    expect(screen.getByTestId("project-draft-count")).toHaveTextContent("1");
  });
});

describe("ProjectsView cockpit", () => {
  it("loads work items after selecting a project", async () => {
    resetProjectWorkMocks();
    const state = createRuntimeConsoleFixture({ projects: [project] });
    const actions = {
      ...createRuntimeConsoleActions(),
      selectProject: vi.fn(async () => undefined),
    };
    render(withRuntimeConsole(<WorkProjects />, { state, actions }));

    await userEvent.click(screen.getByRole("link", { name: "Open project Hecate" }));

    await waitFor(() => {
      expect(getProjectWorkItems).toHaveBeenCalledWith(project.id);
    });
    expect(actions.selectProject).toHaveBeenCalledWith(project.id);
    expect((await screen.findAllByText("Build cockpit UI")).length).toBeGreaterThan(0);
  });

  it("loads project work when project health is unavailable", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectHealth).mockRejectedValue(new Error("health unavailable"));
    const state = createRuntimeConsoleFixture({ projects: [project] });
    const actions = {
      ...createRuntimeConsoleActions(),
      selectProject: vi.fn(async () => undefined),
    };
    render(withRuntimeConsole(<WorkProjects />, { state, actions }));

    await userEvent.click(screen.getByRole("link", { name: "Open project Hecate" }));

    await waitFor(() => {
      expect(getProjectWorkItems).toHaveBeenCalledWith(project.id);
    });
    expect(actions.selectProject).toHaveBeenCalledWith(project.id);
    expect((await screen.findAllByText("Build cockpit UI")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Failed to load project work.")).toBeNull();
  });

  it("keeps activity unknown while its projection refresh is pending", async () => {
    resetProjectWorkMocks();
    let resolveActivity: (value: Awaited<ReturnType<typeof getProjectActivity>>) => void = () => {};
    const activityRequest = new Promise<Awaited<ReturnType<typeof getProjectActivity>>>(
      (resolve) => {
        resolveActivity = resolve;
      },
    );
    vi.mocked(getProjectActivity).mockReturnValue(activityRequest);
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });

    render(
      withRuntimeConsole(<ProjectsView />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const overview = await screen.findByRole("region", {
      name: "Project overview",
    });
    const activitySummary = within(overview).getByRole("region", {
      name: "Project activity summary",
    });
    expect(within(activitySummary).getByRole("status")).toHaveAttribute("aria-busy", "true");
    expect(within(activitySummary).getByText("Updating activity…")).toBeTruthy();
    expect(within(activitySummary).queryByRole("button", { name: /Blocked/ })).toBeNull();

    await act(async () => {
      resolveActivity({
        object: "project_activity",
        data: {
          ...emptyActivityData(),
          project_id: project.id,
          summary: {
            work_item_count: 1,
            assignment_count: 1,
            active_count: 0,
            blocked_count: 1,
            completed_count: 0,
            recent_count: 1,
          },
        },
      });
      await activityRequest;
    });

    expect(
      await within(activitySummary).findByText("Assignments: 0 active · 1 blocked · 0 completed"),
    ).toBeTruthy();
    expect(within(activitySummary).getByRole("button", { name: /Blocked/ })).toBeTruthy();
  });

  it("shows a work loading failure on the default overview", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectWorkItems).mockRejectedValue(new Error("Project work is unavailable."));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });

    render(
      withRuntimeConsole(<ProjectsView />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const overview = await screen.findByRole("region", {
      name: "Project overview",
    });
    expect(
      within(overview).getByText("Assignments: 0 active · 1 blocked · 0 completed"),
    ).toBeTruthy();
    expect(
      within(overview).getByText("Review assignment progress and blockers in Work."),
    ).toBeTruthy();
    expect(within(overview).queryByText("Activity unavailable")).toBeNull();
    expect(within(overview).getByText("Project work is unavailable.")).toBeTruthy();
    expect(within(overview).queryByText("No project work yet")).toBeNull();
  });

  it("fails closed when new-project readiness succeeds but work loading fails", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectWorkItems).mockRejectedValue(new Error("Project work is unavailable."));
    vi.mocked(getProjectSetupReadiness).mockResolvedValue({
      object: "project_setup_readiness",
      data: projectSetupReadinessData(project.id, {
        show_onboarding: true,
        setup_started: false,
        first_work_ready: false,
        summary: {
          work_item_count: 0,
          role_count: 0,
          skill_count: 0,
          enabled_context_source_count: 0,
          saved_memory_count: 0,
          pending_memory_candidate_count: 0,
          has_purpose: true,
          has_active_root: false,
          missing_defaults: true,
        },
      }),
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });

    render(
      withRuntimeConsole(<ProjectsView />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const unavailable = await screen.findByRole("region", {
      name: "Project setup unavailable",
    });
    expect(within(unavailable).getByRole("alert")).toHaveTextContent(
      "Project work is unavailable.",
    );
    expect(screen.queryByRole("tablist", { name: "Project workspace views" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Project onboarding" })).toBeNull();
  });

  it("reviews and applies Project Assistant assignment proposals", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Draft proposal" }));

    await waitFor(() => {
      expect(draftProjectAssistant).toHaveBeenCalledWith({
        project_id: project.id,
        work_item_id: workItem.id,
        request: "Queue Software developer for Build cockpit UI",
      });
    });
    expect(await within(assistant).findByText("Create assignment")).toBeTruthy();
    expect(within(assistant).getByText("work_item_id")).toBeTruthy();
    expect(within(assistant).getByText(workItem.id)).toBeTruthy();
    expect(
      within(assistant).getByRole("button", {
        name: "Copy trace_project_assistant",
      }),
    ).toBeTruthy();

    await user.click(within(assistant).getByRole("button", { name: "Apply proposal" }));

    await waitFor(() => {
      expect(applyProjectAssistant).toHaveBeenCalledWith({
        proposal: expect.objectContaining({ id: "pa_test" }),
        confirm: true,
      });
    });
    expect(await within(assistant).findByText("Applied 1 action")).toBeTruthy();
    expect(within(assistant).getByText("Proposal pa_test is applied.")).toBeTruthy();
    expect(getProjectWorkItems).toHaveBeenLastCalledWith(project.id);
    expect(getProjectAssignments).toHaveBeenLastCalledWith(project.id, workItem.id);
  });

  it("refetches a catalog read that started before an Assistant project mutation", async () => {
    resetProjectWorkMocks();
    const renamedProject = { ...project, name: "Hecate reconciled" };
    let resolveOlderCatalog!: (value: { object: "projects"; data: ProjectRecord[] }) => void;
    const olderCatalog = new Promise<{ object: "projects"; data: ProjectRecord[] }>((resolve) => {
      resolveOlderCatalog = resolve;
    });
    vi.mocked(getProjects)
      .mockReturnValueOnce(olderCatalog)
      .mockResolvedValueOnce({ object: "projects", data: [renamedProject] });
    vi.mocked(draftProjectAssistant).mockResolvedValueOnce({
      object: "project_assistant.proposal",
      data: {
        id: "pa_rename",
        title: "Rename project",
        summary: "Rename the selected project.",
        requires_confirmation: true,
        actions: [
          {
            kind: "update_project",
            target: { project_id: project.id },
            patch: { name: renamedProject.name },
          },
        ],
      },
    });
    vi.mocked(applyProjectAssistant).mockResolvedValueOnce({
      object: "project_assistant.apply_result",
      data: {
        proposal_id: "pa_rename",
        status: "applied",
        applied: true,
        actions: [
          {
            kind: "update_project",
            id: project.id,
            data: { project_id: project.id },
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(
      <>
        <ProjectCatalogReloadProbe />
        <WorkProjects />
      </>,
      { wrapper: directWrapper({ projects: [project], loaded: true }) },
    );

    await user.click(screen.getByRole("button", { name: "Reload project catalog" }));
    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(1));
    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Draft proposal" }));
    expect(await within(assistant).findByText("Update project")).toBeTruthy();
    const memoryLoadsBeforeApply = vi.mocked(getProjectMemory).mock.calls.length;
    await user.click(within(assistant).getByRole("button", { name: "Apply proposal" }));
    await waitFor(() => expect(applyProjectAssistant).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(vi.mocked(getProjectMemory).mock.calls.length).toBeGreaterThan(memoryLoadsBeforeApply),
    );

    await act(async () => {
      resolveOlderCatalog({ object: "projects", data: [project] });
      await olderCatalog;
    });

    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByRole("link", { name: "Open project Hecate reconciled" }),
    ).toBeTruthy();
    expect(await within(assistant).findByText("Applied 1 action")).toBeTruthy();
  });

  it("does not apply Assistant catalog reconciliation after image ownership starts", async () => {
    resetProjectWorkMocks();
    const remainingProject: ProjectRecord = {
      ...project,
      id: "proj_remaining",
      name: "Apollo",
    };
    let resolveCatalog!: (value: { object: "projects"; data: ProjectRecord[] }) => void;
    const catalog = new Promise<{ object: "projects"; data: ProjectRecord[] }>((resolve) => {
      resolveCatalog = resolve;
    });
    vi.mocked(getProjects).mockImplementationOnce(async () => catalog);
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(
      <>
        <ProjectImageOwnershipProbe />
        <WorkProjects />
      </>,
      {
        wrapper: directWrapper({
          projects: [project, remainingProject],
          loaded: true,
        }),
      },
    );

    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Draft proposal" }));
    await within(assistant).findByText("Create assignment");
    await user.click(within(assistant).getByRole("button", { name: "Apply proposal" }));
    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "Attach project test image" }));
    expect(screen.getByTestId("project-draft-count")).toHaveTextContent("1");
    await act(async () => {
      resolveCatalog({ object: "projects", data: [remainingProject] });
      await catalog;
    });

    expect(await within(assistant).findByText("Applied 1 action")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open project Hecate" })).toBeTruthy();
    expect(window.localStorage.getItem("hecate.project")).toBe(project.id);
    expect(screen.queryByText("Project not found", { exact: true })).toBeNull();
  });

  it("reconciles a superseded Assistant catalog after image ownership clears globally", async () => {
    resetProjectWorkMocks();
    const reconciledProject = { ...project, name: "Hecate reconciled" };
    let applyCatalog!: (projects: ProjectRecord[]) => void;
    const registerCatalogApplier = (apply: (projects: ProjectRecord[]) => void) => {
      applyCatalog = apply;
    };
    let releaseAssistantCatalog!: () => void;
    const assistantCatalogGate = new Promise<void>((resolve) => {
      releaseAssistantCatalog = resolve;
    });
    let loadAttempt = 0;
    let assistantCatalogAllowed: boolean | undefined;
    const loadProjects = vi.fn(
      async (options?: ProjectCatalogLoadOptions): Promise<ProjectCatalogLoadResult> => {
        loadAttempt += 1;
        if (loadAttempt === 1) return { status: "applied" };
        if (loadAttempt === 2) {
          await assistantCatalogGate;
          assistantCatalogAllowed = !options?.shouldApply || options.shouldApply();
          return assistantCatalogAllowed ? { status: "applied" } : { status: "superseded" };
        }
        applyCatalog([reconciledProject]);
        return { status: "applied" };
      },
    );
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects,
    };
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <ProjectAssistantCatalogRecoveryHarness register={registerCatalogApplier} />,
        { state, actions },
      ),
    );

    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(1));
    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Draft proposal" }));
    await within(assistant).findByText("Create assignment");
    await user.click(within(assistant).getByRole("button", { name: "Apply proposal" }));
    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(2));
    expect(loadProjects.mock.calls[1]?.[0]?.invalidateInFlightSnapshot).toBe(true);
    await user.click(screen.getByRole("button", { name: "Attach project test image" }));

    await act(async () => {
      releaseAssistantCatalog();
      await assistantCatalogGate;
    });
    expect(await within(assistant).findByText("Applied 1 action")).toBeTruthy();
    expect(assistantCatalogAllowed).toBe(false);

    await user.click(screen.getByRole("button", { name: "Leave project test surface" }));
    expect(screen.queryByRole("region", { name: "Project Assistant" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear project test images" }));

    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(3));
    expect(screen.getByLabelText("Project catalog names")).toHaveTextContent("Hecate reconciled");
    expect(window.localStorage.getItem("hecate.project")).toBe(project.id);
    const recoveryOptions = loadProjects.mock.calls[2]?.[0];
    expect(recoveryOptions?.shouldApply?.()).toBe(true);
  });

  it("loads a chat-drafted Project Assistant proposal into the review panel", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    const onOpenChat = vi.fn();
    window.localStorage.setItem("hecate.project", project.id);
    const chatProposal = {
      id: "pa_chat",
      title: "Plan next project work",
      summary: "Create a work item from chat.",
      requires_confirmation: true,
      actions: [
        {
          kind: "create_work_item",
          target: { project_id: project.id },
          patch: {
            project_id: project.id,
            title: "Plan next project work",
            brief: "Capture a reviewable task from chat.",
            status: "ready",
          },
        },
      ],
    };
    writeProjectAssistantChatHandoff({
      project_id: project.id,
      request: "Plan next project work",
      source_session_id: "chat_1",
      created_at: "2026-06-13T00:00:00Z",
      proposal: chatProposal,
    });
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects onOpenChat={onOpenChat} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await screen.findByRole("region", {
      name: "Project Assistant",
    });
    const source = await within(assistant).findByLabelText("Proposal source");
    expect(within(source).getByText("drafted from chat")).toBeTruthy();
    expect(within(source).getByText("Plan next project work")).toBeTruthy();
    await user.click(within(source).getByRole("button", { name: "Open source chat" }));
    expect(onOpenChat).toHaveBeenCalledWith({
      projectID: project.id,
      chatSessionID: "chat_1",
    });
    expect(
      (await within(assistant).findAllByText("Plan next project work")).length,
    ).toBeGreaterThan(0);
    expect(within(assistant).getByText("Create work item")).toBeTruthy();
    expect(draftProjectAssistant).not.toHaveBeenCalled();
    expect(readProjectAssistantChatHandoff()).toBeNull();

    await user.click(within(assistant).getByRole("button", { name: "Apply proposal" }));

    await waitFor(() => {
      expect(applyProjectAssistant).toHaveBeenCalledWith({
        proposal: chatProposal,
        confirm: true,
      });
    });
  });

  it("clears chat source metadata when a fresh Project Assistant draft replaces the proposal", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    writeProjectAssistantChatHandoff({
      project_id: project.id,
      request: "Plan next project work",
      source_session_id: "chat_1",
      proposal: {
        id: "pa_chat",
        title: "Plan next project work",
        summary: "Create a work item from chat.",
        requires_confirmation: true,
        actions: [
          {
            kind: "create_work_item",
            target: { project_id: project.id },
            patch: { project_id: project.id, title: "Plan next project work" },
          },
        ],
      },
    });
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await screen.findByRole("region", {
      name: "Project Assistant",
    });
    expect(await within(assistant).findByLabelText("Proposal source")).toBeTruthy();

    await user.click(within(assistant).getByRole("button", { name: "Draft proposal" }));

    await waitFor(() => {
      expect(draftProjectAssistant).toHaveBeenCalledWith({
        project_id: project.id,
        work_item_id: workItem.id,
        request: "Queue Software developer for Build cockpit UI",
      });
    });
    expect(await within(assistant).findByText("Create assignment")).toBeTruthy();
    expect(within(assistant).queryByLabelText("Proposal source")).toBeNull();
  });

  it("can request model-backed Project Assistant drafts", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await openProjectAssistant();
    await user.selectOptions(within(assistant).getByLabelText("Draft"), "model");
    await user.click(within(assistant).getByRole("button", { name: "Draft proposal" }));

    await waitFor(() => {
      expect(draftProjectAssistant).toHaveBeenCalledWith({
        project_id: project.id,
        work_item_id: workItem.id,
        request: "Queue Software developer for Build cockpit UI",
        draft_mode: "model",
      });
    });
  });

  it("keeps project setup out of selected-work drafting once setup exists", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await openProjectAssistant();

    expect(within(assistant).queryByText("Project onboarding")).toBeNull();
    expect(within(assistant).queryByText("Set up project context")).toBeNull();
    expect(within(assistant).queryByRole("button", { name: "Set up project" })).toBeNull();
    expect(within(assistant).getByLabelText("Draft")).toBeTruthy();
    expect(within(assistant).getByRole("option", { name: "Rules" })).toBeTruthy();
    expect(within(assistant).getByRole("option", { name: "Assistant" })).toBeTruthy();
  });

  it("keeps selected-work drafting separate from project onboarding", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await openProjectAssistant();

    expect(screen.getByText("Draft a proposal for the selected work.")).toBeTruthy();
    expect(within(assistant).getByLabelText("Request")).toBeTruthy();
    expect(within(assistant).queryByText("Project setup")).toBeNull();
    expect(within(assistant).queryByRole("button", { name: "Set up project" })).toBeNull();
  });

  it("discovers guidance and skills before drafting project bootstrap proposals", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: emptyActivityData(),
    });
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(getProjectSetupReadiness).mockResolvedValue({
      object: "project_setup_readiness",
      data: projectSetupReadinessData(project.id, {
        show_onboarding: true,
        setup_started: false,
        first_work_ready: false,
        summary: {
          work_item_count: 0,
          role_count: 0,
          skill_count: 0,
          enabled_context_source_count: 0,
          saved_memory_count: 0,
          pending_memory_candidate_count: 0,
          has_purpose: true,
          has_active_root: true,
          missing_defaults: false,
        },
      }),
    });
    const discoveredProject: ProjectRecord = {
      ...project,
      context_sources: [
        {
          id: "ctx_agents",
          kind: "workspace_instruction",
          title: "AGENTS.md",
          path: "AGENTS.md",
          enabled: true,
          source_category: "workspace_guidance",
          trust_label: "workspace_guidance",
          created_at: "2026-06-02T09:00:00Z",
          updated_at: "2026-06-02T09:00:00Z",
        },
      ],
    };
    vi.mocked(discoverProjectContextSources).mockResolvedValue({
      object: "project",
      data: discoveredProject,
    });
    vi.mocked(discoverProjectSkills).mockResolvedValue({
      object: "project_skills",
      data: [projectSkill],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const onboarding = await screen.findByRole("region", {
      name: "Project onboarding",
    });
    await user.click(within(onboarding).getByRole("button", { name: "Set up project" }));

    await waitFor(() => {
      expect(discoverProjectContextSources).toHaveBeenCalledWith(project.id);
      expect(discoverProjectSkills).toHaveBeenCalledWith(project.id);
      expect(draftProjectAssistant).toHaveBeenCalledWith({
        project_id: project.id,
        request: "Set up project guidance",
        draft_mode: "bootstrap",
      });
    });
    expect(vi.mocked(discoverProjectContextSources).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(discoverProjectSkills).mock.invocationCallOrder[0],
    );
    expect(vi.mocked(discoverProjectSkills).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(draftProjectAssistant).mock.invocationCallOrder[0],
    );
    expect(screen.getByRole("tab", { name: /Skills/ })).toHaveTextContent("1");
  });

  it("inspects Project Assistant context selection before drafting", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Inspect context" }));

    await waitFor(() => {
      expect(getProjectAssistantContext).toHaveBeenCalledWith({
        project_id: project.id,
        work_item_id: workItem.id,
        request: "Queue Software developer for Build cockpit UI",
      });
    });
    expect(
      await within(assistant).findByText("Auto selected Software developer via Hecate Task"),
    ).toBeTruthy();
    expect(
      within(assistant).getByText(
        "Selected work item is owned by Software developer. Using Hecate Task from the selected role default.",
      ),
    ).toBeTruthy();
    expect(within(assistant).getByText("context")).toBeTruthy();
    expect(within(assistant).getByText("Candidates")).toBeTruthy();
    expect(within(assistant).getByText("Body tokens")).toBeTruthy();
    expect(within(assistant).getByText("Truncated")).toBeTruthy();
    expect(within(assistant).getAllByText("Build cockpit UI").length).toBeGreaterThan(0);
  });

  it("renders Project Assistant context budget values", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectAssistantContext).mockResolvedValueOnce({
      object: "project_assistant.context",
      data: {
        project: {
          id: project.id,
          name: project.name,
          roots: [],
          created_at: project.created_at,
          updated_at: project.updated_at,
        },
        request: `Queue ${role.name} for ${workItem.title}`,
        selected_work: {
          id: workItem.id,
          title: workItem.title,
          status: workItem.status,
          owner_role_id: workItem.owner_role_id,
          root_id: workItem.root_id,
          created_at: workItem.created_at,
          updated_at: workItem.updated_at,
        },
        roles: [
          {
            id: role.id,
            name: role.name,
            built_in: role.built_in,
            created_at: "2026-06-01T10:00:00Z",
            updated_at: "2026-06-01T10:00:00Z",
          },
        ],
        assignments: [],
        memory: [],
        memory_candidates: [],
        recent_activity: [],
        budget: {
          memory_body_max_bytes: 4096,
          memory_candidate_body_max_bytes: 2048,
          body_original_bytes: 12000,
          body_returned_bytes: 6144,
          body_tokens_estimate: 321,
          body_truncated_count: 2,
        },
        selection: {
          role_id: role.id,
          role_name: role.name,
          role_source: "selected_work_owner",
          driver_kind: "hecate_task",
          driver_source: "role_default",
          reason:
            "Selected work item is owned by Software developer. Using Hecate Task from the selected role default.",
        },
      },
    });
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Inspect context" }));

    const context = await within(assistant).findByLabelText("Project Assistant context");
    expect(within(context).getByText("Body tokens")).toBeTruthy();
    expect(within(context).getByText("~321")).toBeTruthy();
    expect(within(context).getByText("Truncated")).toBeTruthy();
    expect(within(context).getByText("2")).toBeTruthy();
  });

  it("surfaces Project Assistant context inspection errors", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectAssistantContext).mockRejectedValueOnce(
      new ApiError("project assistant target not found", 404, "not_found"),
    );
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Inspect context" }));

    expect(await within(assistant).findByText("project assistant target not found")).toBeTruthy();
    expect(within(assistant).queryByLabelText("Project Assistant context")).toBeNull();
  });

  it("routes empty projects through onboarding bootstrap before drafting work", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: emptyActivityData(),
    });
    vi.mocked(getProjectSetupReadiness).mockResolvedValue({
      object: "project_setup_readiness",
      data: projectSetupReadinessData(project.id, {
        show_onboarding: true,
        setup_started: false,
        first_work_ready: false,
        summary: {
          work_item_count: 0,
          role_count: 0,
          skill_count: 0,
          enabled_context_source_count: 0,
          saved_memory_count: 0,
          pending_memory_candidate_count: 0,
          has_purpose: true,
          has_active_root: true,
          missing_defaults: false,
        },
      }),
    });
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const onboarding = await screen.findByRole("region", {
      name: "Project onboarding",
    });
    expect(within(onboarding).getByText("Set up Hecate")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Project Assistant" })).toBeNull();
    expect(screen.queryByText("No work items for this project.")).toBeNull();
    await user.click(within(onboarding).getByRole("button", { name: "Set up project" }));

    await waitFor(() => {
      expect(draftProjectAssistant).toHaveBeenCalledWith({
        project_id: project.id,
        request: "Set up project guidance",
        draft_mode: "bootstrap",
      });
    });
  });

  it("dismisses Project Assistant proposals without applying", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Draft proposal" }));
    expect(await within(assistant).findByText("Create assignment")).toBeTruthy();

    await user.click(within(assistant).getByRole("button", { name: "Dismiss proposal" }));

    expect(within(assistant).queryByText("Create assignment")).toBeNull();
    expect(applyProjectAssistant).not.toHaveBeenCalled();
  });

  it("surfaces stale Project Assistant proposal conflicts and refreshes work", async () => {
    resetProjectWorkMocks();
    vi.mocked(applyProjectAssistant).mockRejectedValueOnce(
      new ApiError("project assistant conflict", 409, "conflict"),
    );
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Draft proposal" }));
    await within(assistant).findByText("Create assignment");
    await user.click(within(assistant).getByRole("button", { name: "Apply proposal" }));

    expect(await within(assistant).findByText(/proposal is stale, conflicts/)).toBeTruthy();
    expect(getProjectWorkItems).toHaveBeenLastCalledWith(project.id);
    expect(getProjectAssignments).toHaveBeenLastCalledWith(project.id, workItem.id);
  });

  it("surfaces partial Project Assistant apply progress", async () => {
    resetProjectWorkMocks();
    vi.mocked(draftProjectAssistant).mockResolvedValueOnce({
      object: "project_assistant.proposal",
      data: {
        id: "pa_partial",
        title: "Apply two changes",
        summary: "Create an assignment and a memory candidate.",
        requires_confirmation: true,
        actions: [
          {
            kind: "create_assignment",
            target: { project_id: project.id },
            patch: {
              project_id: project.id,
              work_item_id: workItem.id,
              role_id: role.id,
              root_id: workItem.root_id,
              driver_kind: "hecate_task",
              status: "queued",
            },
            reason: "Queue the selected work.",
          },
          {
            kind: "create_memory_candidate",
            target: { project_id: project.id },
            patch: {
              project_id: project.id,
              title: "Decision",
              body: "Keep the apply flow resumable.",
              source_kind: "operator_note",
            },
            reason: "Capture the decision.",
          },
        ],
        trace_id: "trace_partial_apply",
      },
    });
    vi.mocked(applyProjectAssistant).mockRejectedValueOnce(
      new ApiError("project assistant apply failed at action 1", 409, "conflict", {
        fields: {
          failed_action_index: 1,
          partial_result: {
            proposal_id: "pa_partial",
            status: "partial_due_to_runtime_failure",
            applied: false,
            actions: [
              {
                kind: "create_assignment",
                id: "asgn_partial",
                data: {
                  project_id: project.id,
                  assignment_id: "asgn_partial",
                },
              },
            ],
          },
        },
      }),
    );
    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Draft proposal" }));
    await within(assistant).findByRole("article", { name: "Memory suggestion Decision" });
    await user.click(within(assistant).getByRole("button", { name: "Apply proposal" }));

    expect(
      await within(assistant).findByText(
        "Project Assistant applied 1 of 2 actions (create assignment asgn_partial). It then failed at action 2 (create memory candidate). Apply the same proposal again after fixing the target state to resume from the next unapplied action.",
      ),
    ).toBeTruthy();
    expect(getProjectWorkItems).toHaveBeenLastCalledWith(project.id);
    expect(getProjectAssignments).toHaveBeenLastCalledWith(project.id, workItem.id);
  });

  it("manages project memory entries in the cockpit", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [memoryEntry],
    });
    const user = userEvent.setup();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Memory/);
    expect(await screen.findByText("Commit style")).toBeTruthy();
    await user.click(
      within(screen.getByRole("article", { name: "Memory Commit style" })).getByText(
        "Details and actions",
        { selector: "summary" },
      ),
    );
    expect(screen.getAllByText("operator_memory").length).toBeGreaterThan(0);
    expect(screen.getByText("Use conventional commits.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Edit memory Commit style" }));
    fireEvent.change(screen.getByLabelText("Body"), {
      target: { value: "Prefer small commits." },
    });
    await user.click(screen.getByRole("button", { name: "Save memory" }));
    expect(updateProjectMemory).toHaveBeenCalledWith(project.id, memoryEntry.id, {
      title: "Commit style",
      body: "Prefer small commits.",
      trust_label: "operator_memory",
      source_kind: "operator",
      source_id: "",
      enabled: true,
    });

    await user.click(screen.getByRole("button", { name: "Add memory" }));
    await user.type(screen.getByLabelText("Title"), "Review posture");
    await user.type(screen.getByLabelText("Body"), "Keep generated summaries labelled.");
    await user.click(screen.getByRole("button", { name: "Create memory" }));
    expect(createProjectMemory).toHaveBeenCalledWith(project.id, {
      title: "Review posture",
      body: "Keep generated summaries labelled.",
      trust_label: "operator_memory",
      source_kind: "operator",
      source_id: "",
      enabled: true,
    });

    await user.click(screen.getByRole("button", { name: "Delete memory Commit style" }));
    await user.click(screen.getByRole("button", { name: "Delete memory" }));
    expect(deleteProjectMemory).toHaveBeenCalledWith(project.id, memoryEntry.id);
  });

  it("manages project sources in the cockpit", async () => {
    resetProjectWorkMocks();
    const existingSource = {
      id: "ctx_design",
      kind: "url",
      title: "Design brief",
      path: "https://example.invalid/design",
      enabled: true,
      format: "url",
      trust_label: "operator_source",
      source_category: "operator_source",
      metadata: { note: "Reviewed source." },
      created_at: "2026-06-08T10:00:00Z",
      updated_at: "2026-06-08T10:00:00Z",
    };
    const createdSource = {
      id: "ctx_research_goals",
      kind: "note",
      title: "Research goals",
      path: "note:research-goals",
      enabled: true,
      format: "text",
      trust_label: "operator_source",
      source_category: "operator_source",
      metadata: { note: "Keep source notes as metadata." },
      created_at: "2026-06-08T10:01:00Z",
      updated_at: "2026-06-08T10:01:00Z",
    };
    const updatedSource = {
      ...existingSource,
      title: "Design brief v2",
      path: "https://example.invalid/design-v2",
      updated_at: "2026-06-08T10:02:00Z",
    };
    const projectWithSource = { ...project, context_sources: [existingSource] };
    vi.mocked(updateProjectContextSource).mockResolvedValueOnce({
      object: "project",
      data: { ...projectWithSource, context_sources: [updatedSource] },
    });
    vi.mocked(createProjectContextSource).mockResolvedValueOnce({
      object: "project",
      data: {
        ...projectWithSource,
        context_sources: [updatedSource, createdSource],
      },
    });
    vi.mocked(deleteProjectContextSource).mockResolvedValueOnce({
      object: "project",
      data: { ...projectWithSource, context_sources: [createdSource] },
    });
    const user = userEvent.setup();
    const state = createRuntimeConsoleFixture({
      projects: [projectWithSource],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Memory/);
    expect(await screen.findByText("Design brief")).toBeTruthy();
    await user.click(screen.getByText("Sources", { selector: "span" }));
    expect(screen.getByRole("link", { name: "https://example.invalid/design" })).toBeTruthy();
    expect(screen.getByText("Reviewed source.")).toBeTruthy();

    await user.click(
      within(screen.getByRole("article", { name: "Source Design brief" })).getByText(
        "Details and actions",
        { selector: "summary" },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Edit source Design brief" }));
    const editDialog = await screen.findByRole("dialog", {
      name: "Edit project source",
    });
    await user.clear(within(editDialog).getByLabelText("Title"));
    await user.type(within(editDialog).getByLabelText("Title"), "Design brief v2");
    await user.clear(within(editDialog).getByLabelText("Locator"));
    await user.type(
      within(editDialog).getByLabelText("Locator"),
      "https://example.invalid/design-v2",
    );
    await user.click(within(editDialog).getByRole("button", { name: "Save source" }));

    expect(updateProjectContextSource).toHaveBeenCalledWith(project.id, "ctx_design", {
      id: "ctx_design",
      kind: "url",
      title: "Design brief v2",
      path: "https://example.invalid/design-v2",
      enabled: true,
      format: "url",
      trust_label: "operator_source",
      source_category: "operator_source",
      metadata: { note: "Reviewed source." },
    });
    expect(await screen.findByText("Design brief v2")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Add source" }));
    const dialog = await screen.findByRole("dialog", {
      name: "New project source",
    });
    await user.selectOptions(within(dialog).getByLabelText("Kind"), "note");
    await user.type(within(dialog).getByLabelText("Title"), "Research goals");
    await user.type(within(dialog).getByLabelText("Note"), "Keep source notes as metadata.");
    await user.click(within(dialog).getByRole("button", { name: "Create source" }));

    expect(createProjectContextSource).toHaveBeenCalledWith(project.id, {
      kind: "note",
      title: "Research goals",
      path: "note:research-goals",
      enabled: true,
      format: "text",
      trust_label: "operator_source",
      source_category: "operator_source",
      metadata: { note: "Keep source notes as metadata." },
    });
    expect(updateProject).not.toHaveBeenCalledWith(
      project.id,
      expect.objectContaining({ context_sources: expect.any(Array) }),
    );

    await user.click(screen.getByRole("button", { name: "Delete source Design brief v2" }));
    await user.click(screen.getByRole("button", { name: "Delete source" }));
    expect(deleteProjectContextSource).toHaveBeenCalledWith(project.id, "ctx_design");
  });

  it("discovers workspace guidance sources from the memory context panel", async () => {
    resetProjectWorkMocks();
    vi.mocked(discoverProjectContextSources).mockResolvedValue({
      object: "project",
      data: {
        ...project,
        context_sources: [
          {
            id: "ctx_agents",
            kind: "workspace_instruction",
            title: "AGENTS.md",
            path: "AGENTS.md",
            enabled: true,
            format: "agents_md",
            scope: "workspace",
            trust_label: "workspace_guidance",
            source_category: "workspace_guidance",
            metadata: { host: "portable" },
            created_at: "2026-06-08T10:00:00Z",
            updated_at: "2026-06-08T10:00:00Z",
          },
        ],
      },
    });
    const user = userEvent.setup();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Memory/);
    await user.click(screen.getByText("Sources", { selector: "span" }));
    await user.click(screen.getByRole("button", { name: "Find from folders" }));

    expect(discoverProjectContextSources).toHaveBeenCalledWith(project.id);
    expect((await screen.findAllByText("AGENTS.md")).length).toBeGreaterThan(0);
    await user.click(
      within(screen.getByRole("article", { name: "Source AGENTS.md" })).getByText(
        "Details and actions",
        { selector: "summary" },
      ),
    );
    expect(screen.getByText("workspace_instruction")).toBeTruthy();
    expect(screen.getByText("agents_md")).toBeTruthy();
    expect(screen.getAllByText("workspace").length).toBeGreaterThan(0);
  });

  it("reviews project memory candidates before promotion", async () => {
    resetProjectWorkMocks();
    const rejectCandidate: ProjectMemoryCandidateRecord = {
      ...memoryCandidate,
      id: "memcand_2",
      title: "Temporary note",
      body: "Maybe skip verification.",
    };
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [],
    });
    vi.mocked(getProjectMemoryCandidates)
      .mockResolvedValueOnce({
        object: "project_memory_candidates",
        data: [memoryCandidate, rejectCandidate],
      })
      .mockResolvedValue({
        object: "project_memory_candidates",
        data: [],
      });
    vi.mocked(promoteProjectMemoryCandidate).mockResolvedValue({
      object: "project_memory_candidate",
      data: {
        ...memoryCandidate,
        status: "promoted",
        promoted_memory_id: "mem_promoted",
      },
    });
    vi.mocked(rejectProjectMemoryCandidate).mockResolvedValue({
      object: "project_memory_candidate",
      data: { ...rejectCandidate, status: "rejected" },
    });

    const user = userEvent.setup();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Memory/);
    expect(
      await screen.findByRole("article", { name: "Memory suggestion Generated summary" }),
    ).toBeTruthy();
    expect(screen.getByText("Temporary note")).toBeTruthy();
    expect(screen.getAllByText("generated_summary").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Source refs: task_run Implementation run/).length).toBeGreaterThan(
      0,
    );

    await user.click(
      screen.getByRole("button", {
        name: "Dismiss memory suggestion Temporary note",
      }),
    );
    await waitFor(() => {
      expect(rejectProjectMemoryCandidate).toHaveBeenCalledWith(project.id, "memcand_2", {});
    });
    await user.click(screen.getByText("Reviewed suggestions", { selector: "span" }));
    const rejectedSuggestion = screen.getByRole("article", {
      name: "Memory suggestion Temporary note",
    });
    expect(
      within(rejectedSuggestion).getAllByText("Rejected", { exact: true }).length,
    ).toBeGreaterThan(0);
    expect(
      within(rejectedSuggestion).queryByRole("button", {
        name: "Review memory suggestion Temporary note before saving",
      }),
    ).toBeNull();

    await user.click(
      screen.getByRole("button", {
        name: "Review memory suggestion Generated summary before saving",
      }),
    );
    const reviewDialog = screen.getByRole("dialog", { name: "Review memory suggestion" });
    expect(
      within(reviewDialog).getByRole("button", { name: "Save to project memory" }),
    ).toBeTruthy();
    expect(within(reviewDialog).getByText("Suggested memory")).toBeTruthy();
    expect(screen.getAllByText(/Source refs: task_run Implementation run/).length).toBeGreaterThan(
      0,
    );
    await user.click(screen.getByText("Advanced memory details", { selector: "summary" }));
    fireEvent.change(screen.getByLabelText("Trust label"), {
      target: { value: "operator_memory" },
    });
    fireEvent.change(screen.getByLabelText("Source kind"), {
      target: { value: "operator" },
    });
    await user.click(screen.getByRole("button", { name: "Save to project memory" }));

    expect(promoteProjectMemoryCandidate).toHaveBeenCalledWith(project.id, memoryCandidate.id, {
      title: "Generated summary",
      body: "Keep generated content lower trust until reviewed.",
      trust_label: "operator_memory",
      source_kind: "operator",
      source_id: "run_1",
      enabled: true,
    });
  });

  it("resets the project memory editor when switching entries", async () => {
    resetProjectWorkMocks();
    const generatedEntry: ProjectMemoryRecord = {
      ...memoryEntry,
      id: "mem_2",
      title: "Generated handoff",
      body: "Summarize cautiously.",
      trust_label: "generated_summary",
      source_kind: "handoff",
    };
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [memoryEntry, generatedEntry],
    });
    const user = userEvent.setup();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Memory/);
    expect(await screen.findByText("Commit style")).toBeTruthy();
    await user.click(
      within(screen.getByRole("article", { name: "Memory Commit style" })).getByText(
        "Details and actions",
        { selector: "summary" },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Edit memory Commit style" }));
    expect(screen.getByLabelText("Title")).toHaveValue("Commit style");
    expect(screen.getByLabelText("Body")).toHaveValue("Use conventional commits.");

    await user.click(
      within(screen.getByRole("article", { name: "Memory Generated handoff" })).getByText(
        "Details and actions",
        { selector: "summary" },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Edit memory Generated handoff" }));

    expect(screen.getByLabelText("Title")).toHaveValue("Generated handoff");
    expect(screen.getByLabelText("Body")).toHaveValue("Summarize cautiously.");
  });

  it("clears stale project memory while switching projects", async () => {
    resetProjectWorkMocks();
    const secondProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
      roots: [
        {
          ...project.roots[0],
          id: "root_2",
          path: "/Users/alice/dev/apollo",
        },
      ],
    };
    let resolveSecondMemory = (_value: {
      object: "project_memory";
      data: ProjectMemoryRecord[];
    }) => {};
    const secondMemoryRequest = new Promise<{
      object: "project_memory";
      data: ProjectMemoryRecord[];
    }>((resolve) => {
      resolveSecondMemory = resolve;
    });
    vi.mocked(getProjectMemory).mockImplementation(async (projectID) => {
      if (projectID === secondProject.id) {
        return secondMemoryRequest;
      }
      return { object: "project_memory", data: [memoryEntry] };
    });
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    const state = createRuntimeConsoleFixture({
      projects: [project, secondProject],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Memory/);
    expect(await screen.findByText("Use conventional commits.")).toBeTruthy();
    await user.click(
      within(screen.getByRole("article", { name: "Memory Commit style" })).getByText(
        "Details and actions",
        { selector: "summary" },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Edit memory Commit style" }));
    expect(screen.getByRole("button", { name: "Save memory" })).toBeTruthy();

    await user.click(screen.getByRole("link", { name: "Open project Apollo" }));

    await waitFor(() => {
      expect(getProjectMemory).toHaveBeenCalledWith(secondProject.id, true);
    });
    expect(screen.queryByText("Use conventional commits.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save memory" })).toBeNull();

    resolveSecondMemory({ object: "project_memory", data: [] });
    await openProjectWorkspaceTab(/Memory/);
    expect(
      await screen.findByText(
        "No saved memory yet. Add only durable guidance the operator has confirmed.",
      ),
    ).toBeTruthy();
  });

  it("ignores slow memory and skill responses after an A-B-A project switch", async () => {
    resetProjectWorkMocks();
    const secondProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
    };
    const newestMemory: ProjectMemoryRecord = {
      ...memoryEntry,
      id: "mem_latest",
      title: "Latest project decision",
      body: "Keep the newest project snapshot.",
    };
    const newestSkill: ProjectSkillRecord = {
      ...projectSkill,
      id: "skill_latest",
      title: "Latest project skill",
    };
    let resolveFirstMemory = (_value: {
      object: "project_memory";
      data: ProjectMemoryRecord[];
    }) => {};
    const firstMemoryRequest = new Promise<{
      object: "project_memory";
      data: ProjectMemoryRecord[];
    }>((resolve) => {
      resolveFirstMemory = resolve;
    });
    let resolveFirstSkills = (_value: {
      object: "project_skills";
      data: ProjectSkillRecord[];
    }) => {};
    const firstSkillsRequest = new Promise<{
      object: "project_skills";
      data: ProjectSkillRecord[];
    }>((resolve) => {
      resolveFirstSkills = resolve;
    });
    let firstProjectMemoryCalls = 0;
    let firstProjectSkillCalls = 0;
    vi.mocked(getProjectMemory).mockImplementation(async (projectID) => {
      if (projectID === secondProject.id) return { object: "project_memory", data: [] };
      firstProjectMemoryCalls += 1;
      return firstProjectMemoryCalls === 1
        ? firstMemoryRequest
        : { object: "project_memory", data: [newestMemory] };
    });
    vi.mocked(getProjectMemoryCandidates).mockResolvedValue({
      object: "project_memory_candidates",
      data: [],
    });
    vi.mocked(getProjectSkills).mockImplementation(async (projectID) => {
      if (projectID === secondProject.id) return { object: "project_skills", data: [] };
      firstProjectSkillCalls += 1;
      return firstProjectSkillCalls === 1
        ? firstSkillsRequest
        : { object: "project_skills", data: [newestSkill] };
    });
    vi.mocked(getProjectWorkItems).mockImplementation(async (projectID) => ({
      object: "project_work_items",
      data: projectID === secondProject.id ? [] : [{ ...workItem, assignments: [] }],
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project, secondProject],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await waitFor(() => {
      expect(getProjectMemory).toHaveBeenCalledWith(project.id, true);
      expect(getProjectSkills).toHaveBeenCalledWith(project.id);
    });
    await userEvent.click(screen.getByRole("link", { name: "Open project Apollo" }));
    await waitFor(() => {
      expect(getProjectMemory).toHaveBeenCalledWith(secondProject.id, true);
      expect(getProjectSkills).toHaveBeenCalledWith(secondProject.id);
    });
    await userEvent.click(screen.getByRole("link", { name: "Open project Hecate" }));
    await waitFor(() => {
      expect(firstProjectMemoryCalls).toBe(2);
      expect(firstProjectSkillCalls).toBe(2);
    });

    await openProjectWorkspaceTab(/Memory/);
    expect(await screen.findByText("Keep the newest project snapshot.")).toBeTruthy();
    await openProjectWorkspaceTab(/Skills/);
    expect(await screen.findByDisplayValue("Latest project skill")).toBeTruthy();

    await act(async () => {
      resolveFirstMemory({ object: "project_memory", data: [memoryEntry] });
      resolveFirstSkills({ object: "project_skills", data: [projectSkill] });
      await Promise.all([firstMemoryRequest, firstSkillsRequest]);
    });

    await openProjectWorkspaceTab(/Memory/);
    expect(screen.getByText("Keep the newest project snapshot.")).toBeTruthy();
    expect(screen.queryByText("Use conventional commits.")).toBeNull();
    await openProjectWorkspaceTab(/Skills/);
    expect(screen.getByDisplayValue("Latest project skill")).toBeTruthy();
    expect(screen.queryByDisplayValue("Backend")).toBeNull();
  });

  it("does not apply a slow skill mutation to a newly selected project", async () => {
    resetProjectWorkMocks();
    const secondProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
    };
    const secondProjectSkill: ProjectSkillRecord = {
      ...projectSkill,
      id: "apollo_delivery",
      project_id: secondProject.id,
      title: "Apollo delivery",
      description: "Coordinate Apollo releases.",
    };
    let resolveUpdate = (_value: { object: "project_skill"; data: ProjectSkillRecord }) => {};
    const updateRequest = new Promise<{
      object: "project_skill";
      data: ProjectSkillRecord;
    }>((resolve) => {
      resolveUpdate = resolve;
    });
    vi.mocked(updateProjectSkill).mockImplementation(async () => updateRequest);
    vi.mocked(getProjectSkills).mockImplementation(async (projectID) => ({
      object: "project_skills",
      data: projectID === secondProject.id ? [secondProjectSkill] : [projectSkill],
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project, secondProject],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Skills/);
    await user.click(await screen.findByRole("checkbox", { name: "Enable skill Backend" }));
    await waitFor(() => {
      expect(updateProjectSkill).toHaveBeenCalledWith(project.id, projectSkill.id, {
        enabled: false,
      });
    });

    await user.click(screen.getByRole("link", { name: "Open project Apollo" }));
    await openProjectWorkspaceTab(/Skills/);
    expect(await screen.findByDisplayValue(secondProjectSkill.title)).toBeTruthy();

    await act(async () => {
      resolveUpdate({
        object: "project_skill",
        data: { ...projectSkill, enabled: false },
      });
      await updateRequest;
    });

    expect(screen.getByDisplayValue(secondProjectSkill.title)).toBeTruthy();
    expect(screen.queryByDisplayValue(projectSkill.title)).toBeNull();
  });

  it("keeps project work visible when activity loading fails", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectActivity).mockRejectedValueOnce(new Error("activity failed"));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    expect(await screen.findByText("Expose project work and native starts.")).toBeTruthy();
    expect(screen.getByText("Work Queue")).toBeTruthy();
    expect(screen.queryByText("activity failed")).toBeNull();
  });

  it("clears stale work item selection before switching projects", async () => {
    resetProjectWorkMocks();
    const secondProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
      roots: [
        {
          ...project.roots[0],
          id: "root_2",
          path: "/Users/alice/dev/apollo",
        },
      ],
    };
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      project_id: "proj_2",
      title: "Build Apollo cockpit",
      brief: "Show Apollo project work.",
    };
    vi.mocked(getProjectWorkItems).mockImplementation(async (projectID) => ({
      object: "project_work_items",
      data:
        projectID === secondProject.id
          ? [{ ...secondWorkItem, assignments: [] }]
          : [{ ...workItem, assignments: [hecateAssignment] }],
    }));
    vi.mocked(getProjectWorkItem).mockImplementation(async (projectID, workItemID) => ({
      object: "project_work_item",
      data:
        projectID === secondProject.id && workItemID === secondWorkItem.id
          ? secondWorkItem
          : workItem,
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async (projectID) => ({
      object: "project_assignments",
      data: projectID === secondProject.id ? [] : [hecateAssignment],
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project, secondProject],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    expect(await screen.findByText("Expose project work and native starts.")).toBeTruthy();

    await userEvent.click(screen.getByRole("link", { name: "Open project Apollo" }));

    expect(await screen.findByText("Show Apollo project work.")).toBeTruthy();
    expect(getProjectWorkItem).toHaveBeenCalledWith(secondProject.id, secondWorkItem.id);
    expect(getProjectWorkItem).not.toHaveBeenCalledWith(secondProject.id, workItem.id);
  });

  it("ignores a slow overview response after switching projects", async () => {
    resetProjectWorkMocks();
    const secondProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
    };
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      project_id: secondProject.id,
      title: "Build Apollo cockpit",
      brief: "Show Apollo project work.",
    };
    let resolveFirstWork = (_value: {
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }) => {};
    const firstWorkRequest = new Promise<{
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }>((resolve) => {
      resolveFirstWork = resolve;
    });
    vi.mocked(getProjectWorkItems).mockImplementation(async (projectID) => {
      if (projectID === project.id) return firstWorkRequest;
      return { object: "project_work_items", data: [secondWorkItem] };
    });
    vi.mocked(getProjectWorkItem).mockImplementation(async (projectID) => ({
      object: "project_work_item",
      data: projectID === secondProject.id ? secondWorkItem : workItem,
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async (projectID) => ({
      object: "project_assignments",
      data: projectID === secondProject.id ? [] : [hecateAssignment],
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project, secondProject],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<ProjectsView />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(screen.getByRole("link", { name: "Open project Apollo" }));
    expect(await screen.findByRole("region", { name: "Project overview" })).toBeTruthy();

    await act(async () => {
      resolveFirstWork({
        object: "project_work_items",
        data: [{ ...workItem, assignments: [hecateAssignment] }],
      });
      await firstWorkRequest;
    });

    await openProjectWorkspaceTab(/Work/);
    expect(await screen.findByText("Show Apollo project work.")).toBeTruthy();
    expect(screen.queryByText("Expose project work and native starts.")).toBeNull();
  });

  it("does not let an older full load replace a newer overview projection", async () => {
    resetProjectWorkMocks();
    let resolveOlderOperations = (_value: {
      object: "project_operations_brief";
      data: ReturnType<typeof emptyOperationsBriefData>;
    }) => {};
    const olderOperationsRequest = new Promise<{
      object: "project_operations_brief";
      data: ReturnType<typeof emptyOperationsBriefData>;
    }>((resolve) => {
      resolveOlderOperations = resolve;
    });
    const newerOperations = {
      ...emptyOperationsBriefData(),
      project_id: project.id,
      summary: {
        ...emptyOperationsBriefData().summary,
        item_count: 1,
        medium_count: 1,
      },
      items: [
        {
          id: "prepare_first_assignment:proj_1:work_1",
          kind: "prepare_first_assignment",
          priority: "medium",
          title: "Newer projected next action",
          detail: "This projection completed after the full load began.",
          action_label: "Draft assignment",
          target: {
            surface: "work",
            project_id: project.id,
            work_item_id: workItem.id,
          },
          action: {
            type: "draft_project_proposal",
            project_id: project.id,
            work_item_id: workItem.id,
            request: "Queue an assignment",
          },
        },
      ],
    };
    vi.mocked(getProjectOperationsBrief)
      .mockImplementationOnce(async () => olderOperationsRequest)
      .mockResolvedValue({
        object: "project_operations_brief",
        data: newerOperations,
      });
    window.localStorage.setItem("hecate.project", project.id);

    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project] }),
    });

    await userEvent.click(screen.getByRole("button", { name: "Refresh project work" }));
    await waitFor(() => expect(getProjectOperationsBrief).toHaveBeenCalledTimes(2));
    await act(async () => {
      resolveOlderOperations({
        object: "project_operations_brief",
        data: {
          ...emptyOperationsBriefData(),
          project_id: project.id,
          summary: {
            ...emptyOperationsBriefData().summary,
            item_count: 1,
            low_count: 1,
          },
          items: [
            {
              id: "open_latest_work:proj_1:work_1",
              kind: "open_latest_work",
              priority: "low",
              title: "Older projected next action",
              detail: "This response is stale.",
              action_label: "Open work",
              target: {
                surface: "work",
                project_id: project.id,
                work_item_id: workItem.id,
              },
              action: {
                type: "open_work_item",
                project_id: project.id,
                work_item_id: workItem.id,
              },
            },
          ],
        },
      });
      await olderOperationsRequest;
    });

    const overview = await screen.findByRole("region", {
      name: "Project overview",
    });
    expect(within(overview).getByText("Newer projected next action")).toBeTruthy();
    expect(within(overview).queryByText("Older projected next action")).toBeNull();
  });

  it("uses projected work-item assignments for list summaries without per-item requests", async () => {
    resetProjectWorkMocks();
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      title: "Write project docs",
    };
    const emptyWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_3",
      title: "Plan empty lane",
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [
        { ...workItem, assignments: [hecateAssignment] },
        {
          ...secondWorkItem,
          assignments: [
            {
              ...hecateAssignment,
              id: "asgn_2",
              work_item_id: secondWorkItem.id,
            },
          ],
        },
        emptyWorkItem,
      ],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const firstRow = await screen.findByRole("link", {
      name: "Open work item Build cockpit UI",
    });
    const secondRow = await screen.findByRole("link", {
      name: "Open work item Write project docs",
    });
    const emptyRow = await screen.findByRole("link", {
      name: "Open work item Plan empty lane",
    });
    expect(within(firstRow).queryByText("1 assignment")).toBeTruthy();
    expect(within(secondRow).getByText("1 assignment")).toBeTruthy();
    expect(within(emptyRow).queryByText(/assignment/)).toBeNull();
    await waitFor(() => {
      expect(getProjectAssignments).toHaveBeenCalledTimes(1);
    });
  });

  it("preserves the selected work item when refreshing project work", async () => {
    resetProjectWorkMocks();
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      title: "Write project docs",
      brief: "Document the project workflow.",
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [
        { ...workItem, assignments: [hecateAssignment] },
        { ...secondWorkItem, assignments: [] },
      ],
    });
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item",
      data: workItemID === secondWorkItem.id ? secondWorkItem : workItem,
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_assignments",
      data: workItemID === secondWorkItem.id ? [] : [hecateAssignment],
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const secondRow = await screen.findByRole("link", {
      name: "Open work item Write project docs",
    });
    await userEvent.click(secondRow);
    expect(await screen.findByText("Document the project workflow.")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Refresh project work" }));

    await waitFor(() => {
      expect(
        screen.getByRole("link", {
          name: "Open work item Write project docs",
        }),
      ).toHaveAttribute("aria-current", "page");
    });
    expect(await screen.findByText("Document the project workflow.")).toBeTruthy();
  });

  it("does not restore an older work selection when a refresh finishes", async () => {
    resetProjectWorkMocks();
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      title: "Write project docs",
      brief: "Document the project workflow.",
    };
    const workItemsPayload = {
      object: "project_work_items" as const,
      data: [
        { ...workItem, assignments: [hecateAssignment] },
        { ...secondWorkItem, assignments: [] },
      ],
    };
    let resolveRefresh = (_value: typeof workItemsPayload) => {};
    const refreshRequest = new Promise<typeof workItemsPayload>((resolve) => {
      resolveRefresh = resolve;
    });
    vi.mocked(getProjectWorkItems)
      .mockResolvedValueOnce(workItemsPayload)
      .mockImplementation(async () => refreshRequest);
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item",
      data: workItemID === secondWorkItem.id ? secondWorkItem : workItem,
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_assignments",
      data: workItemID === secondWorkItem.id ? [] : [hecateAssignment],
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const secondRow = await screen.findByRole("link", {
      name: "Open work item Write project docs",
    });
    await user.click(screen.getByRole("button", { name: "Refresh project work" }));
    await waitFor(() => expect(getProjectWorkItems).toHaveBeenCalledTimes(2));
    await user.click(secondRow);
    expect(await screen.findByText("Document the project workflow.")).toBeTruthy();

    await act(async () => {
      resolveRefresh(workItemsPayload);
      await refreshRequest;
    });

    expect(secondRow).toHaveAttribute("aria-current", "page");
    expect(await screen.findByText("Document the project workflow.")).toBeTruthy();
  });

  it("reloads core work without waiting for overview projections", async () => {
    resetProjectWorkMocks();
    const refreshedWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      title: "Refreshed cockpit UI",
      brief: "The durable work reload completed.",
    };
    let resolveOperations = (_value: {
      object: "project_operations_brief";
      data: ProjectOperationsBrief;
    }) => {};
    const operationsRequest = new Promise<{
      object: "project_operations_brief";
      data: ProjectOperationsBrief;
    }>((resolve) => {
      resolveOperations = resolve;
    });
    vi.mocked(getProjectOperationsBrief)
      .mockResolvedValueOnce({
        object: "project_operations_brief",
        data: emptyOperationsBriefData(),
      })
      .mockImplementation(async () => operationsRequest);
    vi.mocked(getProjectWorkItems)
      .mockResolvedValueOnce({
        object: "project_work_items",
        data: [{ ...workItem, assignments: [hecateAssignment] }],
      })
      .mockResolvedValue({
        object: "project_work_items",
        data: [{ ...refreshedWorkItem, assignments: [hecateAssignment] }],
      });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: refreshedWorkItem,
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await screen.findByRole("link", {
      name: "Open work item Build cockpit UI",
    });
    await user.click(screen.getByRole("button", { name: "Refresh project work" }));

    expect(
      await screen.findByRole("link", {
        name: "Open work item Refreshed cockpit UI",
      }),
    ).toBeTruthy();
    expect(await screen.findByText("The durable work reload completed.")).toBeTruthy();

    await act(async () => {
      resolveOperations({
        object: "project_operations_brief",
        data: emptyOperationsBriefData(),
      });
      await operationsRequest;
    });
  });

  it("catches up catalog and execution state without clearing visible work or focus", async () => {
    resetProjectWorkMocks();
    const renamedProject = { ...project, name: "Hecate refreshed" };
    const completedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      status: "completed",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        run_id: "run_1",
        status: "completed",
      },
      execution: {
        ...hecateAssignment.execution,
        status: "completed",
        pending_approval_count: 0,
        finished_at: "2026-06-04T10:00:00Z",
      },
      updated_at: "2026-06-04T10:00:00Z",
      completed_at: "2026-06-04T10:00:00Z",
    };
    vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [renamedProject] });
    window.localStorage.setItem("hecate.project", project.id);
    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    const detail = await screen.findByRole("region", { name: "Selected work item" });
    await within(detail).findByText("Expose project work and native starts.");
    expect(within(detail).getAllByText("approval").length).toBeGreaterThan(0);
    await waitFor(() => expect(getProjectAssignments).toHaveBeenCalledTimes(1));

    let releaseWorkRefresh!: (value: {
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }) => void;
    const workRefresh = new Promise<{
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }>((resolve) => {
      releaseWorkRefresh = resolve;
    });
    vi.mocked(getProjectWorkItems).mockImplementationOnce(async () => workRefresh);
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [completedAssignment],
    });
    const refreshButton = screen.getByRole("button", { name: "Refresh project work" });
    refreshButton.focus();

    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjectWorkItems).toHaveBeenCalledTimes(2));

    expect(within(detail).getAllByText("approval").length).toBeGreaterThan(0);
    expect(refreshButton).toHaveFocus();
    expect(screen.queryByText("Loading detail…")).toBeNull();

    await act(async () => {
      releaseWorkRefresh({
        object: "project_work_items",
        data: [{ ...workItem, assignments: [completedAssignment] }],
      });
      await workRefresh;
    });

    await waitFor(() =>
      expect(within(detail).getAllByText("done", { exact: true }).length).toBeGreaterThan(0),
    );
    expect(screen.getAllByText("Hecate refreshed").length).toBeGreaterThan(0);
    expect(getProjects).toHaveBeenCalledTimes(1);
  });

  it("keeps last-known work visible when passive refresh fails and clears the notice on recovery", async () => {
    resetProjectWorkMocks();
    const user = userEvent.setup();
    vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [project] });
    window.localStorage.setItem("hecate.project", project.id);
    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    const detail = await screen.findByRole("region", { name: "Selected work item" });
    expect(await within(detail).findByText("Expose project work and native starts.")).toBeTruthy();
    await waitFor(() => expect(getProjectWorkItems).toHaveBeenCalledTimes(1));
    vi.mocked(getProjectWorkItems).mockRejectedValueOnce(new Error("temporary refresh failure"));

    act(returnProjectsToForeground);

    expect(
      await screen.findByText(
        /Project updates could not be checked\. Showing the last known state/,
      ),
    ).toBeTruthy();
    expect(within(detail).getByText("Expose project work and native starts.")).toBeTruthy();
    expect(within(detail).getAllByText("approval").length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "Refresh project work" }));

    await waitFor(() =>
      expect(
        screen.queryByText(/Project updates could not be checked\. Showing the last known state/),
      ).toBeNull(),
    );
    expect(getProjectWorkItems).toHaveBeenCalledTimes(3);
  });

  it("keeps a catalog outage visible across a successful operational refresh", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjects).mockRejectedValueOnce(new Error("catalog unavailable"));
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    await screen.findByRole("region", { name: "Selected work item" });
    act(returnProjectsToForeground);
    const warning = await screen.findByText(
      "Projects could not be checked. Showing the last known catalog; Hecate will try again while this window is active.",
    );

    await user.click(screen.getByRole("button", { name: "Refresh project work" }));
    expect(warning).toBeTruthy();
    expect(screen.getByText(/Projects could not be checked\. Showing the last known catalog/)).toBe(
      warning,
    );

    vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [project] });
    act(returnProjectsToForeground);
    await waitFor(() =>
      expect(
        screen.queryByText(/Projects could not be checked\. Showing the last known catalog/),
      ).toBeNull(),
    );
  });

  it("does not apply a passive catalog removal after image ownership starts", async () => {
    resetProjectWorkMocks();
    const remainingProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
    };
    let releaseCatalog!: (value: { object: "projects"; data: ProjectRecord[] }) => void;
    const catalog = new Promise<{ object: "projects"; data: ProjectRecord[] }>((resolve) => {
      releaseCatalog = resolve;
    });
    vi.mocked(getProjects).mockResolvedValue({
      object: "projects",
      data: [remainingProject],
    });
    vi.mocked(getProjects).mockImplementationOnce(async () => catalog);
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(
      <>
        <ProjectImageOwnershipProbe />
        <ProjectsView navigation={{ projectID: project.id, view: "overview", workItemID: null }} />
      </>,
      {
        wrapper: directWrapper({ projects: [project, remainingProject], loaded: true }),
      },
    );

    await screen.findByRole("region", { name: "Project overview" });
    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "Attach project test image" }));
    expect(screen.getByTestId("project-draft-count")).toHaveTextContent("1");

    await act(async () => {
      releaseCatalog({ object: "projects", data: [remainingProject] });
      await catalog;
    });

    expect(screen.getByRole("link", { name: "Open project Hecate" })).toBeTruthy();
    expect(window.localStorage.getItem("hecate.project")).toBe(project.id);
    expect(screen.queryByText(/The selected project was removed/)).toBeNull();

    act(returnProjectsToForeground);
    await act(async () => Promise.resolve());
    expect(getProjects).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Clear project test images" }));
    expect(screen.getByTestId("project-draft-count")).toHaveTextContent("0");
    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(2));

    await waitFor(() => {
      expect(screen.queryByRole("link", { name: "Open project Hecate" })).toBeNull();
      expect(window.localStorage.getItem("hecate.project")).toBeNull();
    });
    expect(screen.getByText("Project not found", { exact: true })).toBeTruthy();
  });

  it("moves focus to stable content when passive catalog refresh removes a routed project", async () => {
    resetProjectWorkMocks();
    const remainingProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
    };
    window.localStorage.setItem("hecate.project", project.id);
    render(
      <ProjectsView navigation={{ projectID: project.id, view: "overview", workItemID: null }} />,
      {
        wrapper: directWrapper({ projects: [project, remainingProject], loaded: true }),
      },
    );

    const settingsButton = await screen.findByRole("button", { name: "Project settings" });
    settingsButton.focus();
    vi.mocked(getProjects).mockResolvedValue({
      object: "projects",
      data: [remainingProject],
    });

    act(returnProjectsToForeground);

    expect(
      await screen.findByText("The selected project was removed. Choose another project."),
    ).toBeTruthy();
    const workspace = screen.getByRole("region", { name: "Project workspace content" });
    await waitFor(() => expect(workspace).toHaveFocus());
    expect(screen.getByText("Project not found", { exact: true })).toBeTruthy();
  });

  it("announces and focuses passive fallback selection after the active project is removed", async () => {
    resetProjectWorkMocks();
    const remainingProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
    };
    window.localStorage.setItem("hecate.project", project.id);
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project, remainingProject], loaded: true }),
    });

    const refreshButton = await screen.findByRole("button", { name: "Refresh project work" });
    refreshButton.focus();
    vi.mocked(getProjects).mockResolvedValue({
      object: "projects",
      data: [remainingProject],
    });

    act(returnProjectsToForeground);

    expect(
      await screen.findByText("The selected project was removed. Moving to Apollo."),
    ).toBeTruthy();
    const workspace = screen.getByRole("region", { name: "Project workspace content" });
    await waitFor(() => {
      expect(workspace).toHaveFocus();
      expect(screen.getByRole("link", { name: "Open project Apollo" })).toHaveAttribute(
        "aria-current",
        "page",
      );
    });
  });

  it("does not recover stale catalog focus after the operator switches projects", async () => {
    resetProjectWorkMocks();
    const remainingProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
    };
    let releaseCatalog!: (value: { object: "projects"; data: ProjectRecord[] }) => void;
    const catalog = new Promise<{ object: "projects"; data: ProjectRecord[] }>((resolve) => {
      releaseCatalog = resolve;
    });
    let releaseSelection!: (value: { object: "project"; data: ProjectRecord }) => void;
    vi.mocked(getProjects).mockImplementationOnce(async () => catalog);
    vi.mocked(updateProject).mockImplementationOnce(
      async () =>
        new Promise<{ object: "project"; data: ProjectRecord }>((resolve) => {
          releaseSelection = resolve;
        }),
    );
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project, remainingProject], loaded: true }),
    });

    const settingsButton = await screen.findByRole("button", { name: "Project settings" });
    settingsButton.focus();
    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(1));

    const apolloLink = screen.getByRole("link", { name: "Open project Apollo" });
    await user.click(apolloLink);
    await waitFor(() => expect(apolloLink).toHaveAttribute("aria-current", "page"));
    expect(apolloLink).toHaveFocus();

    await act(async () => {
      releaseCatalog({ object: "projects", data: [remainingProject] });
      await catalog;
    });
    expect(screen.queryByText(/The selected project was removed/)).toBeNull();
    expect(apolloLink).toHaveFocus();

    await act(async () => {
      releaseSelection({ object: "project", data: remainingProject });
    });
  });

  it("does not move focus from a surviving control before catalog removal commits", async () => {
    resetProjectWorkMocks();
    const remainingProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
    };
    let releaseCatalog!: (value: { object: "projects"; data: ProjectRecord[] }) => void;
    const catalog = new Promise<{ object: "projects"; data: ProjectRecord[] }>((resolve) => {
      releaseCatalog = resolve;
    });
    vi.mocked(getProjects).mockImplementationOnce(async () => catalog);
    window.localStorage.setItem("hecate.project", project.id);
    render(
      <ProjectsView navigation={{ projectID: project.id, view: "overview", workItemID: null }} />,
      {
        wrapper: directWrapper({ projects: [project, remainingProject], loaded: true }),
      },
    );

    const settingsButton = await screen.findByRole("button", { name: "Project settings" });
    settingsButton.focus();
    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(1));
    const addButton = screen.getByRole("button", { name: "Add" });
    addButton.focus();

    await act(async () => {
      releaseCatalog({ object: "projects", data: [remainingProject] });
      await catalog;
    });
    expect(
      await screen.findByText("The selected project was removed. Choose another project."),
    ).toBe(screen.getByText("The selected project was removed. Choose another project."));
    expect(addButton).toHaveFocus();
  });

  it("ignores stale passive catalog focus context during explicit project deletion", async () => {
    resetProjectWorkMocks();
    const remainingProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
    };
    let releaseCatalog!: (value: { object: "projects"; data: ProjectRecord[] }) => void;
    const catalog = new Promise<{ object: "projects"; data: ProjectRecord[] }>((resolve) => {
      releaseCatalog = resolve;
    });
    vi.mocked(getProjects).mockImplementationOnce(async () => catalog);
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project, remainingProject], loaded: true }),
    });

    const refreshButton = await screen.findByRole("button", { name: "Refresh project work" });
    refreshButton.focus();
    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "Delete project Hecate" }));
    await user.click(screen.getByRole("button", { name: "Delete project record" }));
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Open project Hecate" })).toBeNull(),
    );

    await act(async () => {
      releaseCatalog({ object: "projects", data: [remainingProject] });
      await catalog;
    });
    expect(screen.queryByText(/The selected project was removed/)).toBeNull();
  });

  it.each([
    ["an empty catalog", { projectID: null, view: "overview" as const, workItemID: null }, []],
    [
      "a missing project",
      { projectID: "proj_missing", view: "overview" as const, workItemID: null },
      [project],
    ],
  ])(
    "reports and recovers a catalog catch-up failure for %s",
    async (_label, navigation, projects) => {
      resetProjectWorkMocks();
      vi.mocked(getProjects).mockRejectedValueOnce(new Error("catalog unavailable"));
      render(<ProjectsView navigation={navigation} />, {
        wrapper: directWrapper({ projects, loaded: true }),
      });

      act(returnProjectsToForeground);
      expect(
        await screen.findByText(
          "Projects could not be checked. Showing the last known catalog; Hecate will try again while this window is active.",
        ),
      ).toBeTruthy();

      vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [project] });
      act(returnProjectsToForeground);
      await waitFor(() => expect(screen.queryByText(/Projects could not be checked/)).toBeNull());
      if (navigation.projectID) expectNoProjectSubresourceCalls(navigation.projectID);
    },
  );

  it("keeps manual selected-work refresh independent from an auxiliary Overview failure", async () => {
    resetProjectWorkMocks();
    const completedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      status: "completed",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        run_id: "run_1",
        status: "completed",
      },
      execution: {
        ...hecateAssignment.execution,
        status: "completed",
        pending_approval_count: 0,
        finished_at: "2026-06-04T11:00:00Z",
      },
      completed_at: "2026-06-04T11:00:00Z",
      updated_at: "2026-06-04T11:00:00Z",
    };
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    const detail = await screen.findByRole("region", { name: "Selected work item" });
    await within(detail).findByText("Expose project work and native starts.");
    await waitFor(() => expect(getProjectAssignments).toHaveBeenCalledTimes(1));
    vi.mocked(getProjectHealth).mockRejectedValueOnce(new Error("health temporarily unavailable"));
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [completedAssignment],
    });

    await user.click(screen.getByRole("button", { name: "Refresh project work" }));

    await waitFor(() => expect(getProjectAssignments).toHaveBeenCalledTimes(2));
    expect(within(detail).getAllByText("done", { exact: true }).length).toBeGreaterThan(0);
  });

  it("does not start a passive wave while an explicit refresh is pending", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    await screen.findByRole("region", { name: "Selected work item" });
    await waitFor(() => expect(getProjectWorkItems).toHaveBeenCalledTimes(1));
    let releaseManualRefresh!: (value: {
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }) => void;
    const manualRefresh = new Promise<{
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }>((resolve) => {
      releaseManualRefresh = resolve;
    });
    vi.mocked(getProjectWorkItems).mockImplementationOnce(async () => manualRefresh);

    const refreshButton = screen.getByRole("button", { name: "Refresh project work" });
    await user.click(refreshButton);
    await waitFor(() => expect(getProjectWorkItems).toHaveBeenCalledTimes(2));
    expect(refreshButton).not.toBeDisabled();
    expect(refreshButton).toHaveAttribute("aria-disabled", "true");
    expect(refreshButton).toHaveFocus();

    act(returnProjectsToForeground);
    await act(async () => Promise.resolve());
    expect(getProjectWorkItems).toHaveBeenCalledTimes(2);
    expect(getProjects).not.toHaveBeenCalled();

    await act(async () => {
      releaseManualRefresh({ object: "project_work_items", data: [workItem] });
      await manualRefresh;
    });
    await waitFor(() => expect(refreshButton).not.toHaveAttribute("aria-disabled"));
    expect(refreshButton).toHaveFocus();
  });

  it("refreshes the active supporting surface when returning to Projects", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [project] });
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [memoryEntry],
    });
    window.localStorage.setItem("hecate.project", project.id);
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    await openProjectWorkspaceTab(/Memory/);
    expect(await screen.findByText("Commit style")).toBeTruthy();
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [{ ...memoryEntry, title: "Review policy", body: "Require explicit review." }],
    });

    act(returnProjectsToForeground);

    expect(await screen.findByText("Review policy")).toBeTruthy();
    expect(screen.queryByText("Commit style")).toBeNull();
  });

  it("clears a passive Memory failure after the panel refresh succeeds", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [project] });
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    await openProjectWorkspaceTab(/Memory/);
    await waitFor(() => expect(getProjectMemory).toHaveBeenCalledTimes(1));
    vi.mocked(getProjectMemory).mockRejectedValueOnce(new Error("memory temporarily unavailable"));

    act(returnProjectsToForeground);
    expect(
      await screen.findByText(
        /Project updates could not be checked\. Showing the last known state/,
      ),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Refresh project memory" }));
    await waitFor(() =>
      expect(
        screen.queryByText(/Project updates could not be checked\. Showing the last known state/),
      ).toBeNull(),
    );
    expect(getProjectMemory).toHaveBeenCalledTimes(3);
  });

  it("clears a passive Skills failure after the panel refresh succeeds", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [project] });
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    await openProjectWorkspaceTab(/Skills/);
    await waitFor(() => expect(getProjectSkills).toHaveBeenCalledTimes(1));
    vi.mocked(getProjectSkills).mockRejectedValueOnce(new Error("skills temporarily unavailable"));

    act(returnProjectsToForeground);
    expect(
      await screen.findByText(
        /Project updates could not be checked\. Showing the last known state/,
      ),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Refresh project skills" }));
    await waitFor(() =>
      expect(
        screen.queryByText(/Project updates could not be checked\. Showing the last known state/),
      ).toBeNull(),
    );
    expect(getProjectSkills).toHaveBeenCalledTimes(3);
  });

  it("gives an explicit Memory refresh priority over an in-flight passive wave", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [project] });
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [memoryEntry],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    await openProjectWorkspaceTab(/Memory/);
    expect(await screen.findByText("Commit style")).toBeTruthy();
    let releaseWorkRefresh!: (value: {
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }) => void;
    const workRefresh = new Promise<{
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }>((resolve) => {
      releaseWorkRefresh = resolve;
    });
    vi.mocked(getProjectWorkItems).mockImplementationOnce(async () => workRefresh);
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [{ ...memoryEntry, title: "Manual recovery" }],
    });

    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjectWorkItems).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: "Refresh project memory" }));
    expect(await screen.findByText("Manual recovery")).toBeTruthy();

    await act(async () => {
      releaseWorkRefresh({ object: "project_work_items", data: [workItem] });
      await workRefresh;
    });
    await act(async () => Promise.resolve());
    expect(getProjectMemory).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Manual recovery")).toBeTruthy();
  });

  it("fences passive refresh during Project Assistant apply reconciliation", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [project] });
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<WorkProjects />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    const assistant = await openProjectAssistant();
    await user.click(within(assistant).getByRole("button", { name: "Draft proposal" }));
    await within(assistant).findByText("Create assignment");
    await waitFor(() => expect(getProjectWorkItems).toHaveBeenCalledTimes(1));

    let releasePassiveWork!: (value: {
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }) => void;
    const passiveWork = new Promise<{
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }>((resolve) => {
      releasePassiveWork = resolve;
    });
    vi.mocked(getProjectWorkItems).mockImplementationOnce(async () => passiveWork);
    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjectWorkItems).toHaveBeenCalledTimes(2));

    const reconciledWorkItem = { ...workItem, title: "Applied cockpit UI" };
    let releaseReconciledWork!: (value: {
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }) => void;
    const reconciledWork = new Promise<{
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }>((resolve) => {
      releaseReconciledWork = resolve;
    });
    vi.mocked(getProjectWorkItems).mockImplementationOnce(async () => reconciledWork);
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [reconciledWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: reconciledWorkItem,
    });

    await user.click(within(assistant).getByRole("button", { name: "Apply proposal" }));
    await waitFor(() => expect(getProjectWorkItems).toHaveBeenCalledTimes(3));
    act(returnProjectsToForeground);
    await act(async () => Promise.resolve());
    expect(getProjectWorkItems).toHaveBeenCalledTimes(3);

    await act(async () => {
      releaseReconciledWork({ object: "project_work_items", data: [reconciledWorkItem] });
      await reconciledWork;
    });
    expect(await within(assistant).findByText("Applied 1 action")).toBeTruthy();

    await act(async () => {
      releasePassiveWork({ object: "project_work_items", data: [workItem] });
      await passiveWork;
    });
    expect(
      await screen.findByRole("article", { name: "Applied cockpit UI work item" }),
    ).toBeTruthy();

    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjectWorkItems).toHaveBeenCalledTimes(4));
  });

  it("does not let an older passive Memory read overwrite a completed edit", async () => {
    resetProjectWorkMocks();
    const updatedMemory = {
      ...memoryEntry,
      body: "Keep the operator version.",
      updated_at: "2026-06-04T11:00:00Z",
    };
    vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [project] });
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [memoryEntry],
    });
    vi.mocked(updateProjectMemory).mockResolvedValue({
      object: "project_memory_entry",
      data: updatedMemory,
    });
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    await openProjectWorkspaceTab(/Memory/);
    expect(await screen.findByText("Commit style")).toBeTruthy();
    await waitFor(() => expect(getProjectMemory).toHaveBeenCalledTimes(1));
    let releaseMemoryRefresh!: (value: {
      object: "project_memory";
      data: ProjectMemoryRecord[];
    }) => void;
    const memoryRefresh = new Promise<{
      object: "project_memory";
      data: ProjectMemoryRecord[];
    }>((resolve) => {
      releaseMemoryRefresh = resolve;
    });
    vi.mocked(getProjectMemory).mockImplementationOnce(async () => memoryRefresh);

    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjectMemory).toHaveBeenCalledTimes(2));

    await user.click(
      within(screen.getByRole("article", { name: "Memory Commit style" })).getByText(
        "Details and actions",
        { selector: "summary" },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Edit memory Commit style" }));
    await user.clear(screen.getByLabelText("Body"));
    await user.type(screen.getByLabelText("Body"), "Keep the operator version.");
    await user.click(screen.getByRole("button", { name: "Save memory" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save memory" })).toBeNull());

    await act(async () => {
      releaseMemoryRefresh({ object: "project_memory", data: [memoryEntry] });
      await memoryRefresh;
    });

    expect(screen.getByText("Keep the operator version.")).toBeTruthy();
    expect(screen.queryByText("Use conventional commits.")).toBeNull();
  });

  it("pauses passive refresh while the operator is editing project settings", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjects).mockResolvedValue({
      object: "projects",
      data: [{ ...project, default_workspace_mode: "in_place" }],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    await screen.findByRole("region", { name: "Project overview" });
    await user.click(screen.getByRole("button", { name: "Project settings" }));
    const workspaceBehavior = screen.getByRole("combobox", { name: "Workspace behavior" });
    await user.selectOptions(workspaceBehavior, "persistent");

    act(returnProjectsToForeground);

    expect(getProjects).not.toHaveBeenCalled();
    expect(workspaceBehavior).toHaveValue("persistent");

    await user.click(screen.getByRole("button", { name: "Back to project" }));
    act(returnProjectsToForeground);

    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(1));
  });

  it("does not let an already-started catalog read replace a Settings draft", async () => {
    resetProjectWorkMocks();
    let releaseCatalog!: (value: { object: "projects"; data: ProjectRecord[] }) => void;
    const catalogRefresh = new Promise<{ object: "projects"; data: ProjectRecord[] }>((resolve) => {
      releaseCatalog = resolve;
    });
    vi.mocked(getProjects).mockReturnValue(catalogRefresh);
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    await screen.findByRole("region", { name: "Project overview" });
    act(returnProjectsToForeground);
    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "Project settings" }));
    const workspaceBehavior = screen.getByRole("combobox", { name: "Workspace behavior" });
    await user.selectOptions(workspaceBehavior, "persistent");

    await act(async () => {
      releaseCatalog({
        object: "projects",
        data: [
          {
            ...project,
            name: "Late catalog name",
            default_workspace_mode: "in_place",
            updated_at: "2026-06-04T11:00:00Z",
          },
        ],
      });
      await catalogRefresh;
    });

    expect(workspaceBehavior).toHaveValue("persistent");
    expect(screen.getByRole("button", { name: "Save settings" })).toBeEnabled();
    expect(screen.queryByText("Late catalog name")).toBeNull();
  });

  it("shows selected work item assignments and projected execution state", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    expect(await screen.findByText("Expose project work and native starts.")).toBeTruthy();
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    expect(within(detail).getAllByText("Software developer").length).toBeGreaterThan(0);
    expect(within(detail).getAllByText("approval").length).toBeGreaterThan(0);
    expect(within(detail).getAllByText("2 approval pending").length).toBeGreaterThan(0);
    expect(within(detail).getByText("4 steps")).toBeTruthy();
    expect(within(detail).getAllByText("ollama / qwen2.5-coder").length).toBeGreaterThan(0);
  });

  it("keeps selected assignment execution authoritative over same-version activity", async () => {
    resetProjectWorkMocks();
    const onOpenTask = vi.fn();
    const staleActivityAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      execution_ref: {
        ...hecateAssignment.execution_ref,
        kind: "task_run",
        task_id: "task_stale",
        run_id: "run_stale",
        pending_approval_count: 1,
      },
      execution: {
        ...hecateAssignment.execution,
        task_id: "task_stale",
        run_id: "run_stale",
        pending_approval_count: 1,
      },
      updated_at: hecateAssignment.updated_at,
    };
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: {
        ...emptyActivityData(),
        project_id: project.id,
        summary: {
          work_item_count: 1,
          assignment_count: 1,
          active_count: 0,
          blocked_count: 1,
          completed_count: 0,
          recent_count: 1,
        },
        buckets: {
          active: [],
          blocked: [
            {
              id: staleActivityAssignment.id,
              project_id: project.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "running",
                priority: workItem.priority,
              },
              assignment: staleActivityAssignment,
              role,
              status: "awaiting_approval",
              blocking_signal: "awaiting_approval",
              status_summary: "1 approval pending",
              linked_task_id: "task_stale",
              linked_run_id: "run_stale",
              artifact_summary: { count: 0 },
              handoff_summary: { count: 0 },
              updated_at: staleActivityAssignment.updated_at,
            },
          ],
          completed: [],
          recent: [],
        },
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects onOpenTask={onOpenTask} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    expect(await within(detail).findByText("2 approvals need operator review.")).toBeTruthy();
    expect(within(detail).queryByText("1 approval pending")).toBeNull();

    await userEvent.click(within(detail).getByText("Execution details"));
    const evidence = within(detail).getByRole("region", {
      name: "Execution evidence",
    });
    expect(within(evidence).getByText("task_1")).toBeTruthy();
    expect(within(evidence).queryByText("task_stale")).toBeNull();

    await userEvent.click(within(detail).getByRole("button", { name: "Review in task" }));
    expect(onOpenTask).toHaveBeenCalledWith("task_1", "run_1");
  });

  it("renders project activity inbox states and actions", async () => {
    resetProjectWorkMocks();
    const onOpenTask = vi.fn();
    const onOpenChat = vi.fn();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects onOpenTask={onOpenTask} onOpenChat={onOpenChat} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    expect(await screen.findByText("Work Queue")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show all work items" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Show blocked assignments" }));
    const queue = screen.getByLabelText("Work queue");
    expect(
      within(queue).getByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    ).toBeTruthy();
    expect(within(queue).getByText("1 assignment")).toBeTruthy();

    const detail = screen.getByRole("region", { name: "Selected work item" });
    expect(within(detail).getAllByText("2 approval pending").length).toBeGreaterThan(0);
    await userEvent.click(within(detail).getByText("Execution details"));
    const evidence = within(detail).getByRole("region", {
      name: "Execution evidence",
    });
    expect(within(evidence).getByText("Task")).toBeTruthy();
    expect(within(evidence).getByText("task_1")).toBeTruthy();
    expect(within(evidence).getByText("Run")).toBeTruthy();
    expect(within(evidence).getByText("run_1")).toBeTruthy();
    expect(within(evidence).getByText("Context snapshot")).toBeTruthy();
    expect(within(evidence).getByText("ctx_assignment_1")).toBeTruthy();
    expect(within(evidence).getByText("Provider / model")).toBeTruthy();
    expect(within(evidence).getByText("ollama / qwen2.5-coder")).toBeTruthy();

    await userEvent.click(within(detail).getByRole("button", { name: "Review in task" }));
    expect(onOpenTask).toHaveBeenCalledWith("task_1", "run_1");

    await userEvent.click(
      within(detail).getByTitle(
        "Inspect the best available stored context snapshot for this assignment.",
      ),
    );
    expect(getProjectAssignmentContext).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      hecateAssignment.id,
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Assignment asgn_1 context",
    });
    expect(dialog).toBeTruthy();
    expect(within(dialog).getByText("Work policy")).toBeTruthy();
    expect(within(dialog).getByText("Skills")).toBeTruthy();
    expect(within(dialog).getByText("Memory")).toBeTruthy();
    expect(within(dialog).getByText("Project sources")).toBeTruthy();
    expect(within(dialog).getByText("Work context")).toBeTruthy();
    expect(within(dialog).getByText("Runtime evidence")).toBeTruthy();
    expect(within(dialog).getByText("Task")).toBeTruthy();
    expect(within(dialog).getByText("task_1")).toBeTruthy();
    expect(within(dialog).getByText("Project skills")).toBeTruthy();
    expect(within(dialog).getByText("Expose project work and native starts.")).toBeTruthy();

    await userEvent.click(within(detail).getByRole("button", { name: "Start related chat" }));
    expect(onOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({
        projectID: project.id,
        model: "qwen2.5-coder",
      }),
    );

    await userEvent.click(
      within(queue).getByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    );
    expect(screen.getByRole("article", { name: "Build cockpit UI work item" })).toBeTruthy();
  });

  it("prepares queued external-agent assignment chats from the selected work item", async () => {
    resetProjectWorkMocks();
    const externalAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      driver_kind: "external_agent",
      status: "queued",
      execution_ref: undefined,
      execution: undefined,
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [externalAssignment] }],
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [externalAssignment],
    });
    vi.mocked(getProjectAssignmentPreflight).mockResolvedValue({
      object: "context_packet",
      data: {
        id: "ctx_external_preflight",
        execution_mode: "external_agent",
        provider: "",
        model: "",
        execution_profile: "external_agent_assignment",
        workspace: "/tmp/hecate-project",
        refs: {
          project_id: project.id,
          work_item_id: workItem.id,
          assignment_id: externalAssignment.id,
          role_id: role.id,
        },
        items: [
          {
            section: "runtime",
            kind: "launch_preflight",
            trust_level: "runtime_state",
            origin: "project_assignment.preflight",
            title: "Launch details",
            body: "Driver: external_agent\nChat session: created when the assignment is prepared",
            included: false,
          },
        ],
      },
    });
    let resolveStartAssignment: (
      value: Awaited<ReturnType<typeof startProjectAssignment>>,
    ) => void = () => {};
    vi.mocked(startProjectAssignment).mockReturnValue(
      new Promise((resolve) => {
        resolveStartAssignment = resolve;
      }),
    );
    window.localStorage.setItem("hecate.project", project.id);
    const onOpenChat = vi.fn();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects onOpenChat={onOpenChat} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(
      await screen.findByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    );
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    const prepareButton = within(detail).getByRole("button", {
      name: "Review & prepare chat",
    });
    await userEvent.click(prepareButton);

    expect(getProjectAssignmentPreflight).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      externalAssignment.id,
    );
    expect(startProjectAssignment).not.toHaveBeenCalled();
    const preflight = await screen.findByRole("dialog", {
      name: "Assignment asgn_1 launch details",
    });
    expect(within(preflight).getByText("Launch details")).toBeTruthy();
    expect(within(preflight).getByText(/Chat session: created/)).toBeTruthy();
    await userEvent.click(within(preflight).getByRole("button", { name: "Prepare chat" }));
    expect(startProjectAssignment).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      externalAssignment.id,
      "external_agent",
      undefined,
    );
    expect(startProjectAssignment).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveStartAssignment({
        object: "project_assignment",
        data: {
          ...externalAssignment,
          status: "running",
          execution_ref: {
            kind: "chat_session",
            chat_session_id: "chat_external_1",
            context_snapshot_id: "ctx_external_1",
            status: "running",
          },
        },
      });
    });
    await waitFor(() =>
      expect(onOpenChat).toHaveBeenCalledWith(
        expect.objectContaining({
          projectID: project.id,
          chatSessionID: "chat_external_1",
          draft: expect.stringContaining("Launch context"),
        }),
      ),
    );
    expect(onOpenChat.mock.calls[0]?.[0].draft).toContain("- Driver: external_agent");
  });

  it("starts and completes Human work without launch preflight", async () => {
    resetProjectWorkMocks();
    const manualQueued: ProjectAssignmentRecord = {
      ...hecateAssignment,
      driver_kind: "manual",
      status: "queued",
      root_id: undefined,
      execution_ref: { kind: "none", status: "queued" },
      execution: undefined,
      started_at: undefined,
      completed_at: undefined,
    };
    const manualRunning: ProjectAssignmentRecord = {
      ...manualQueued,
      status: "running",
      execution_ref: { kind: "none", status: "running" },
      started_at: "2026-07-13T10:00:00Z",
    };
    const manualCompleted: ProjectAssignmentRecord = {
      ...manualRunning,
      status: "completed",
      execution_ref: { kind: "none", status: "completed" },
      completed_at: "2026-07-13T10:30:00Z",
    };
    const manualReview: ProjectAssignmentRecord = {
      ...manualRunning,
      status: "awaiting_review",
      execution_ref: { kind: "none", status: "awaiting_review" },
    };
    let authoritativeAssignment = manualQueued;
    vi.mocked(getProjectWorkItems).mockImplementation(async () => ({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [authoritativeAssignment] }],
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async () => ({
      object: "project_assignments",
      data: [authoritativeAssignment],
    }));
    vi.mocked(startProjectAssignment).mockImplementation(async () => {
      authoritativeAssignment = manualRunning;
      return { object: "project_assignment", data: manualRunning };
    });
    vi.mocked(updateProjectAssignment).mockImplementation(
      async (_projectID, _workItemID, _id, patch) => {
        authoritativeAssignment =
          patch.status === "awaiting_review"
            ? manualReview
            : patch.status === "running"
              ? manualRunning
              : manualCompleted;
        return { object: "project_assignment", data: authoritativeAssignment };
      },
    );
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(
      await screen.findByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    );
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await userEvent.click(within(detail).getByRole("button", { name: "Start work" }));

    expect(getProjectAssignmentPreflight).not.toHaveBeenCalled();
    expect(getProjectAssignmentLaunchReadiness).not.toHaveBeenCalled();
    expect(startProjectAssignment).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      manualQueued.id,
      "manual",
      undefined,
    );
    await waitFor(() =>
      expect(within(detail).getByRole("button", { name: "Mark complete" })).toBeTruthy(),
    );

    await userEvent.click(within(detail).getByRole("button", { name: "Edit assignment asgn_1" }));
    const editDialog = screen.getByRole("dialog", { name: "Edit assignment" });
    await userEvent.selectOptions(within(editDialog).getByLabelText("Status"), "awaiting_review");
    await userEvent.click(within(editDialog).getByRole("button", { name: "Save assignment" }));
    expect(updateProjectAssignment).toHaveBeenLastCalledWith(
      project.id,
      workItem.id,
      manualQueued.id,
      { status: "awaiting_review" },
    );
    await waitFor(() =>
      expect(within(detail).getByRole("button", { name: "Resume work" })).toBeTruthy(),
    );
    await userEvent.click(within(detail).getByRole("button", { name: "Resume work" }));
    expect(updateProjectAssignment).toHaveBeenLastCalledWith(
      project.id,
      workItem.id,
      manualQueued.id,
      { status: "running" },
    );
    await waitFor(() =>
      expect(within(detail).getByRole("button", { name: "Mark complete" })).toBeTruthy(),
    );

    await userEvent.click(within(detail).getByRole("button", { name: "Mark complete" }));

    expect(updateProjectAssignment).toHaveBeenCalledWith(project.id, workItem.id, manualQueued.id, {
      status: "completed",
    });
    await waitFor(() =>
      expect(
        within(detail).getByText(
          "Human work is complete. Add evidence or choose the follow-through.",
        ),
      ).toBeTruthy(),
    );
  });

  it("saves queued Human cancellation separately from destination edits", async () => {
    resetProjectWorkMocks();
    const manualQueued: ProjectAssignmentRecord = {
      ...hecateAssignment,
      driver_kind: "manual",
      status: "queued",
      execution_ref: { kind: "none", status: "queued" },
      execution: undefined,
      started_at: undefined,
      completed_at: undefined,
    };
    const manualCancelled: ProjectAssignmentRecord = {
      ...manualQueued,
      status: "cancelled",
      execution_ref: { kind: "none", status: "cancelled" },
      completed_at: "2026-07-13T10:30:00Z",
    };
    let authoritativeAssignment = manualQueued;
    vi.mocked(getProjectWorkItems).mockImplementation(async () => ({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [authoritativeAssignment] }],
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async () => ({
      object: "project_assignments",
      data: [authoritativeAssignment],
    }));
    vi.mocked(updateProjectAssignment).mockImplementation(async () => {
      authoritativeAssignment = manualCancelled;
      return { object: "project_assignment", data: manualCancelled };
    });
    window.localStorage.setItem("hecate.project", project.id);
    render(
      withRuntimeConsole(<WorkProjects />, {
        state: createRuntimeConsoleFixture({
          projects: [project],
          activeProjectID: project.id,
        }),
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(
      await screen.findByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    );
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await userEvent.click(within(detail).getByRole("button", { name: "Edit assignment asgn_1" }));
    const editDialog = screen.getByRole("dialog", { name: "Edit assignment" });
    await userEvent.selectOptions(within(editDialog).getByLabelText("Work done by"), "hecate_task");
    await userEvent.selectOptions(within(editDialog).getByLabelText("Status"), "cancelled");

    expect(within(editDialog).getByLabelText("Work done by")).toHaveValue("manual");
    expect(within(editDialog).getByLabelText("Work done by")).toBeDisabled();
    await userEvent.click(
      within(editDialog).getByRole("checkbox", {
        name: "I understand this closes the assignment",
      }),
    );
    await userEvent.click(within(editDialog).getByRole("button", { name: "Save assignment" }));

    expect(updateProjectAssignment).toHaveBeenCalledWith(project.id, workItem.id, manualQueued.id, {
      status: "cancelled",
    });
    await waitFor(() => expect(within(detail).getAllByText("cancelled").length).toBeGreaterThan(0));
  });

  it("opens linked external-agent assignment chat sessions directly", async () => {
    resetProjectWorkMocks();
    const onOpenChat = vi.fn();
    const linkedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      driver_kind: "external_agent",
      status: "running",
      execution_ref: {
        kind: "chat_session",
        chat_session_id: "chat_external_1",
        context_snapshot_id: "ctx_external_1",
        status: "running",
      },
      execution: undefined,
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [linkedAssignment] }],
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [linkedAssignment],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects onOpenChat={onOpenChat} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(
      await screen.findByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    );
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await userEvent.click(within(detail).getByRole("button", { name: "Continue in chat" }));

    expect(onOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({
        projectID: project.id,
        chatSessionID: "chat_external_1",
        draft: expect.stringContaining("Launch context"),
      }),
    );
  });

  it("does not treat an activity-only chat as selected execution", async () => {
    resetProjectWorkMocks();
    const onOpenChat = vi.fn();
    const activityOnlyAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      status: "running",
      execution_ref: { kind: "none", status: "running" },
      execution: {
        status: "running",
        provider: "ollama",
        model: "qwen2.5-coder",
      },
    };
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: {
        project_id: project.id,
        summary: {
          work_item_count: 1,
          assignment_count: 1,
          active_count: 1,
          blocked_count: 0,
          completed_count: 0,
          recent_count: 1,
        },
        buckets: {
          active: [
            {
              id: activityOnlyAssignment.id,
              project_id: project.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "running",
                priority: workItem.priority,
              },
              assignment: activityOnlyAssignment,
              role,
              status: "running",
              blocking_signal: "running",
              status_summary: "linked chat running",
              linked_chat_id: "chat_activity_1",
              artifact_summary: { count: 0 },
              handoff_summary: { count: 0 },
              updated_at: activityOnlyAssignment.updated_at,
            },
          ],
          blocked: [],
          completed: [],
          recent: [],
        },
        recent: [],
      },
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [activityOnlyAssignment] }],
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [activityOnlyAssignment],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects onOpenChat={onOpenChat} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(
      await screen.findByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    );
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    expect(within(detail).queryByRole("button", { name: "Open chat" })).toBeNull();
    await userEvent.click(within(detail).getByText("Execution details"));
    await userEvent.click(within(detail).getByRole("button", { name: "Start related chat" }));

    expect(onOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({
        projectID: project.id,
        model: "qwen2.5-coder",
        draft: expect.stringContaining("Launch context"),
      }),
    );
    expect(onOpenChat.mock.calls[0]?.[0].chatSessionID).toBeUndefined();
  });

  it("prefills handoffs from linked external-agent assignment context", async () => {
    resetProjectWorkMocks();
    const linkedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      driver_kind: "external_agent",
      status: "running",
      execution_ref: {
        kind: "chat_session",
        chat_session_id: "chat_external_1",
        context_snapshot_id: "ctx_external_1",
        status: "running",
      },
      execution: undefined,
    };
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: {
        project_id: project.id,
        summary: {
          work_item_count: 1,
          assignment_count: 1,
          active_count: 1,
          blocked_count: 0,
          completed_count: 0,
          recent_count: 1,
        },
        buckets: {
          active: [
            {
              id: linkedAssignment.id,
              project_id: project.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "running",
                priority: workItem.priority,
              },
              assignment: linkedAssignment,
              role,
              status: "running",
              blocking_signal: "running",
              status_summary: "linked chat · running · assistant completed · 2 messages",
              linked_chat_id: "chat_external_1",
              linked_message_id: "msg_external_1",
              linked_chat: {
                id: "chat_external_1",
                title: "External implementation",
                agent_id: "codex",
                driver_kind: "acp",
                native_session_id: "native_external_1",
                status: "running",
                latest_message_id: "msg_external_1",
                latest_role: "assistant",
                latest_status: "completed",
                message_count: 2,
                updated_at: "2026-06-02T11:20:00Z",
              },
              artifact_summary: { count: 0 },
              handoff_summary: { count: 0 },
              updated_at: "2026-06-02T11:20:00Z",
            },
          ],
          blocked: [],
          completed: [],
          recent: [],
        },
        recent: [],
      },
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [linkedAssignment] }],
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [linkedAssignment],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(
      await screen.findByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    );
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    expect(
      within(detail).getByText("Chat is prepared; no agent response is recorded yet."),
    ).toBeTruthy();
    expect(within(detail).queryByText("chat completed")).toBeNull();
    expect(within(detail).queryByText(/linked chat · running/)).toBeNull();

    await userEvent.click(
      within(detail).getByRole("button", {
        name: `Create handoff from assignment ${linkedAssignment.id}`,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "New handoff" });
    expect(within(dialog).getByLabelText("Source assignment")).toHaveValue(linkedAssignment.id);
    expect(within(dialog).getByLabelText("Source chat")).toHaveValue("chat_external_1");
    expect(within(dialog).getByLabelText("Source message")).toHaveValue("msg_external_1");
    expect(within(dialog).getByLabelText("Context refs")).toHaveValue(
      "ctx_external_1, chat_external_1, msg_external_1",
    );
  });

  it("drafts reviewer handoffs from work item reviewer roles", async () => {
    resetProjectWorkMocks();
    const reviewRole: ProjectWorkRoleRecord = {
      id: "reviewer_qa",
      project_id: project.id,
      name: "QA reviewer",
      description: "Reviews behavior, regressions, and verification gaps.",
      default_driver_kind: "hecate_task",
      built_in: false,
    };
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_roles",
      data: [role, reviewRole],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(
      await screen.findByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    );
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await userEvent.click(
      within(detail).getByRole("button", {
        name: `Request review for assignment ${hecateAssignment.id}`,
      }),
    );

    const dialog = await screen.findByRole("dialog", { name: "New handoff" });
    expect(within(dialog).getByLabelText("Target role")).toHaveValue("reviewer_qa");
    expect(within(dialog).getByLabelText("Title")).toHaveValue("QA reviewer review request");
    expect(within(dialog).getByLabelText("Summary")).toHaveValue(
      'Review Software developer\'s assignment for "Build cockpit UI".',
    );
    expect(within(dialog).getByLabelText("Source assignment")).toHaveValue(hecateAssignment.id);
    expect(within(dialog).getByLabelText("Source run")).toHaveValue("run_1");
    expect(within(dialog).getByLabelText("Context refs")).toHaveValue(
      "ctx_assignment_1, task_1, run_1",
    );

    await userEvent.click(within(dialog).getByRole("button", { name: "Save handoff" }));

    await waitFor(() => {
      expect(createProjectHandoff).toHaveBeenCalledWith(
        project.id,
        workItem.id,
        expect.objectContaining({
          source_assignment_id: hecateAssignment.id,
          source_run_id: "run_1",
          target_role_id: "reviewer_qa",
          title: "QA reviewer review request",
          status: "pending",
          provenance_kind: "operator",
          trust_label: "operator_reviewed",
          context_refs: ["ctx_assignment_1", "task_1", "run_1"],
        }),
      );
    });
  });

  it("records review artifacts from reviewer assignments", async () => {
    resetProjectWorkMocks();
    const reviewRole: ProjectWorkRoleRecord = {
      id: "reviewer_qa",
      project_id: project.id,
      name: "QA reviewer",
      description: "Reviews behavior, regressions, and verification gaps.",
      default_driver_kind: "hecate_task",
      built_in: false,
    };
    const reviewAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_review",
      role_id: "reviewer_qa",
      status: "completed",
      execution_ref: {
        kind: "task_run",
        task_id: "task_review",
        run_id: "run_review",
        status: "completed",
      },
      execution: undefined,
      completed_at: "2026-06-02T12:00:00Z",
    };
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_roles",
      data: [role, reviewRole],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [
        {
          ...workItem,
          status: "review",
          assignments: [hecateAssignment, reviewAssignment],
        },
      ],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: {
        ...workItem,
        status: "review",
        assignments: [hecateAssignment, reviewAssignment],
      },
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [hecateAssignment, reviewAssignment],
    });
    vi.mocked(getProjectHandoffs).mockResolvedValue({
      object: "project_handoffs",
      data: [
        {
          id: "handoff_review",
          project_id: project.id,
          work_item_id: workItem.id,
          source_assignment_id: hecateAssignment.id,
          target_assignment_id: reviewAssignment.id,
          title: "QA reviewer review request",
          summary: "Review the implementation.",
          recommended_next_action: "Record findings as a review artifact.",
          status: "accepted",
          provenance_kind: "operator",
          trust_label: "operator_reviewed",
          created_at: "2026-06-02T11:00:00Z",
          updated_at: "2026-06-02T11:05:00Z",
          status_changed_at: "2026-06-02T11:05:00Z",
        },
      ],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(
      await screen.findByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    );
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await userEvent.click(
      within(detail).getByRole("button", {
        name: `Record review for assignment ${reviewAssignment.id}`,
      }),
    );

    const dialog = await screen.findByRole("dialog", { name: "Record review" });
    const reviewContext = within(dialog).getByRole("region", {
      name: "Review context",
    });
    expect(
      within(reviewContext).getByText("Reviewing Software developer assignment asgn_1"),
    ).toBeTruthy();
    expect(
      within(reviewContext).getByText("Review assignment QA reviewer · asgn_review"),
    ).toBeTruthy();
    expect(within(dialog).getByLabelText("Review assignment")).toHaveValue("asgn_review");
    expect(within(dialog).getByLabelText("Author role")).toHaveValue("reviewer_qa");
    fireEvent.change(within(dialog).getByLabelText("Verdict"), {
      target: { value: "changes_requested" },
    });
    fireEvent.change(within(dialog).getByLabelText("Risk"), {
      target: { value: "medium" },
    });
    fireEvent.change(within(dialog).getByLabelText("Summary"), {
      target: { value: "Empty-state layout needs one more pass." },
    });
    fireEvent.change(within(dialog).getByLabelText("Verification"), {
      target: { value: "Ran project UI tests." },
    });
    fireEvent.change(within(dialog).getByLabelText("Follow-up"), {
      target: { value: "Update the empty-state spacing." },
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "Save review" }));

    await waitFor(() => {
      expect(createProjectCollaborationArtifact).toHaveBeenCalledWith(
        project.id,
        workItem.id,
        expect.objectContaining({
          assignment_id: "asgn_review",
          author_role_id: "reviewer_qa",
          kind: "review",
          reviewed_assignment_id: hecateAssignment.id,
          review_follow_up_required: true,
          review_risk: "medium",
          review_verdict: "changes_requested",
          title: "QA reviewer review",
          body: expect.stringContaining("Verdict: Changes requested"),
        }),
      );
    });
    expect(createProjectCollaborationArtifact).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      expect.objectContaining({
        body: expect.stringContaining("Follow-up:\nUpdate the empty-state spacing."),
      }),
    );
  });

  it("records neutral evidence links from the selected work item", async () => {
    resetProjectWorkMocks();
    const recordedEvidence = {
      id: "art_evidence_new",
      project_id: project.id,
      work_item_id: workItem.id,
      kind: "evidence_link",
      title: "Research source",
      body: "Source document used to validate this work.",
      evidence_source_kind: "source_document",
      evidence_url: "https://example.invalid/research",
      evidence_external_id: "DOC-42",
      evidence_provider: "docs",
      evidence_trust_label: "operator_provided",
      created_at: "2026-06-02T12:10:00Z",
      updated_at: "2026-06-02T12:10:00Z",
    };
    vi.mocked(createProjectCollaborationArtifact).mockResolvedValue({
      object: "project_collaboration_artifact",
      data: recordedEvidence,
    });
    vi.mocked(getProjectCollaborationArtifacts).mockImplementation(async () => ({
      object: "project_collaboration_artifacts",
      data: vi.mocked(createProjectCollaborationArtifact).mock.calls.length
        ? [recordedEvidence]
        : [],
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    expect(await screen.findByText("Expose project work and native starts.")).toBeTruthy();
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await userEvent.click(within(detail).getByRole("button", { name: "Add evidence" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Record evidence",
    });
    fireEvent.change(within(dialog).getByLabelText("Title"), {
      target: { value: "Research source" },
    });
    fireEvent.change(within(dialog).getByLabelText("Source kind"), {
      target: { value: "source_document" },
    });
    fireEvent.change(within(dialog).getByLabelText("Provider"), {
      target: { value: "docs" },
    });
    fireEvent.change(within(dialog).getByLabelText("URL"), {
      target: { value: "https://example.invalid/research" },
    });
    fireEvent.change(within(dialog).getByLabelText("External id"), {
      target: { value: "DOC-42" },
    });
    fireEvent.change(within(dialog).getByLabelText("Summary"), {
      target: { value: "Source document used to validate this work." },
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "Record evidence" }));

    expect(createProjectCollaborationArtifact).toHaveBeenCalledWith(project.id, workItem.id, {
      kind: "evidence_link",
      title: "Research source",
      body: "Source document used to validate this work.",
      evidence_source_kind: "source_document",
      evidence_url: "https://example.invalid/research",
      evidence_external_id: "DOC-42",
      evidence_provider: "docs",
      evidence_trust_label: "operator_provided",
    });
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute(
        "id",
        "project-work-artifact-art_evidence_new",
      ),
    );
  });

  it("drafts follow-up handoffs from review artifacts", async () => {
    resetProjectWorkMocks();
    const reviewAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_review",
      role_id: "reviewer_qa",
      status: "completed",
      execution_ref: undefined,
      execution: undefined,
    };
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [hecateAssignment, reviewAssignment],
    });
    vi.mocked(getProjectCollaborationArtifacts).mockResolvedValue({
      object: "project_collaboration_artifacts",
      data: [
        {
          id: "art_review",
          project_id: project.id,
          work_item_id: workItem.id,
          assignment_id: "asgn_review",
          kind: "review",
          title: "QA reviewer review",
          body: "Verdict: Changes requested\n\nFollow-up:\nUpdate empty-state spacing.",
          author_role_id: "reviewer_qa",
          created_at: "2026-06-02T12:10:00Z",
          updated_at: "2026-06-02T12:10:00Z",
        },
      ],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await waitFor(() => {
      expect(within(detail).getByText("QA reviewer review")).toBeTruthy();
    });
    await userEvent.click(
      within(detail).getByRole("button", {
        name: "Create follow-up from review artifact art_review",
      }),
    );

    const dialog = await screen.findByRole("dialog", { name: "New handoff" });
    expect(within(dialog).getByLabelText("Source assignment")).toHaveValue("asgn_review");
    expect(within(dialog).getByLabelText("Target role")).toHaveValue("software_developer");
    expect(within(dialog).getByLabelText("Artifact IDs")).toHaveValue("art_review");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save handoff" }));

    await waitFor(() => {
      expect(createProjectHandoff).toHaveBeenCalledWith(
        project.id,
        workItem.id,
        expect.objectContaining({
          source_assignment_id: "asgn_review",
          target_role_id: "software_developer",
          linked_artifact_ids: ["art_review"],
          title: "QA reviewer review follow-up",
        }),
      );
    });
  });

  it("drafts Project Assistant follow-up proposals from review artifacts", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectCollaborationArtifacts).mockResolvedValue({
      object: "project_collaboration_artifacts",
      data: [
        {
          id: "art_review",
          project_id: project.id,
          work_item_id: workItem.id,
          assignment_id: "asgn_review",
          kind: "review",
          title: "QA reviewer review",
          body: "Verdict: Changes requested\n\nFollow-up:\nUpdate empty-state spacing.",
          author_role_id: "reviewer_qa",
          created_at: "2026-06-02T12:10:00Z",
          updated_at: "2026-06-02T12:10:00Z",
        },
      ],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await waitFor(() => {
      expect(within(detail).getByText("QA reviewer review")).toBeTruthy();
    });
    await userEvent.click(
      within(detail).getByRole("button", {
        name: "Draft follow-up assignment from review artifact art_review",
      }),
    );

    await waitFor(() => {
      expect(draftProjectAssistant).toHaveBeenCalledWith({
        project_id: project.id,
        work_item_id: workItem.id,
        request: "Create review follow-up",
        draft_mode: "review_follow_up",
        review_artifact_id: "art_review",
      });
    });
    const assistant = await screen.findByRole("region", {
      name: "Project Assistant",
    });
    expect(within(assistant).getByText("Create assignment")).toBeTruthy();
    expect(createProjectHandoff).not.toHaveBeenCalled();
    expect(createProjectAssignment).not.toHaveBeenCalled();
    expect(updateProjectHandoff).not.toHaveBeenCalled();
    expect(startProjectAssignment).not.toHaveBeenCalled();
  });

  it("does not create partial review follow-up records when proposal drafting fails", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectCollaborationArtifacts).mockResolvedValue({
      object: "project_collaboration_artifacts",
      data: [
        {
          id: "art_review",
          project_id: project.id,
          work_item_id: workItem.id,
          assignment_id: "asgn_review",
          kind: "review",
          title: "QA reviewer review",
          body: "Verdict: Changes requested\n\nFollow-up:\nUpdate empty-state spacing.",
          author_role_id: "reviewer_qa",
          created_at: "2026-06-02T12:10:00Z",
          updated_at: "2026-06-02T12:10:00Z",
        },
      ],
    });
    vi.mocked(draftProjectAssistant).mockRejectedValueOnce(new Error("assistant unavailable"));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await waitFor(() => {
      expect(within(detail).getByText("QA reviewer review")).toBeTruthy();
    });
    await userEvent.click(
      within(detail).getByRole("button", {
        name: "Draft follow-up assignment from review artifact art_review",
      }),
    );

    await waitFor(() => {
      expect(draftProjectAssistant).toHaveBeenCalledWith({
        project_id: project.id,
        work_item_id: workItem.id,
        request: "Create review follow-up",
        draft_mode: "review_follow_up",
        review_artifact_id: "art_review",
      });
    });
    expect(createProjectHandoff).not.toHaveBeenCalled();
    expect(createProjectAssignment).not.toHaveBeenCalled();
    expect(updateProjectHandoff).not.toHaveBeenCalled();
    expect(startProjectAssignment).not.toHaveBeenCalled();
  });

  it("renders a project timeline from activity, decisions, artifacts, and memory", async () => {
    resetProjectWorkMocks();
    const onOpenTask = vi.fn();
    const onOpenChat = vi.fn();
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [
        {
          ...memoryEntry,
          updated_at: "2026-06-02T10:58:00Z",
        },
      ],
    });
    vi.mocked(getProjectMemoryCandidates).mockResolvedValue({
      object: "project_memory_candidates",
      data: [
        {
          ...memoryCandidate,
          updated_at: "2026-06-02T11:08:00Z",
        },
        {
          ...memoryCandidate,
          id: "memcand_promoted",
          title: "Promoted convention",
          body: "Promoted into durable project memory.",
          status: "promoted",
          promoted_memory_id: "mem_promoted",
          created_at: "2026-06-02T10:57:00Z",
          updated_at: "2026-06-02T10:57:00Z",
        },
        {
          ...memoryCandidate,
          id: "memcand_rejected",
          title: "Rejected guess",
          body: "Rejected before it became durable memory.",
          status: "rejected",
          status_reason: "Too speculative.",
          created_at: "2026-06-02T10:56:00Z",
          updated_at: "2026-06-02T10:56:00Z",
        },
      ],
    });
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: {
        project_id: project.id,
        summary: {
          work_item_count: 1,
          assignment_count: 1,
          active_count: 0,
          blocked_count: 1,
          completed_count: 0,
          recent_count: 1,
        },
        buckets: {
          active: [],
          blocked: [
            {
              id: hecateAssignment.id,
              project_id: project.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "running",
                priority: workItem.priority,
              },
              assignment: hecateAssignment,
              role,
              status: "awaiting_approval",
              blocking_signal: "awaiting_approval",
              status_summary: "2 approval pending",
              linked_task_id: "task_1",
              linked_run_id: "run_1",
              artifact_summary: {
                count: 2,
                latest_kind: "decision_note",
                latest_title: "Release gate",
                latest_at: "2026-06-02T11:10:00Z",
              },
              handoff_summary: {
                count: 1,
                pending_count: 1,
                latest_status: "pending",
                latest_title: "QA handoff",
                latest_at: "2026-06-02T11:07:00Z",
                target_role_id: "reviewer_qa",
              },
              recent_artifacts: [
                {
                  id: "art_decision",
                  project_id: project.id,
                  work_item_id: workItem.id,
                  assignment_id: hecateAssignment.id,
                  kind: "decision_note",
                  title: "Release gate",
                  body: "Ship only after UI checks pass.",
                  author_role_id: "reviewer",
                  created_at: "2026-06-02T11:10:00Z",
                  updated_at: "2026-06-02T11:10:00Z",
                },
                {
                  id: "art_handoff",
                  project_id: project.id,
                  work_item_id: workItem.id,
                  assignment_id: hecateAssignment.id,
                  kind: "handoff",
                  title: "Runtime notes",
                  body: "Approval is waiting.",
                  created_at: "2026-06-02T11:05:00Z",
                  updated_at: "2026-06-02T11:05:00Z",
                },
              ],
              recent_handoffs: [
                {
                  id: "handoff_1",
                  project_id: project.id,
                  work_item_id: workItem.id,
                  source_assignment_id: hecateAssignment.id,
                  source_run_id: "run_1",
                  title: "QA handoff",
                  summary: "Ready for QA handoff.",
                  recommended_next_action: "Create a QA assignment.",
                  target_role_id: "reviewer_qa",
                  status: "pending",
                  provenance_kind: "agent_draft",
                  trust_label: "operator_reviewed",
                  created_by_role_id: "software_developer",
                  created_at: "2026-06-02T11:07:00Z",
                  updated_at: "2026-06-02T11:07:00Z",
                  status_changed_at: "2026-06-02T11:07:00Z",
                },
              ],
              updated_at: "2026-06-02T11:00:00Z",
            },
          ],
          completed: [],
          recent: [],
        },
        recent: [],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects onOpenTask={onOpenTask} onOpenChat={onOpenChat} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Timeline/);
    await waitFor(() => {
      expect(getProjectMemoryCandidates).toHaveBeenCalledWith(project.id, true);
    });
    const timeline = screen.getByLabelText("Project timeline");
    await waitFor(() => {
      expect(within(timeline).getByText("Release gate")).toBeTruthy();
    });
    expect(within(timeline).getByText("Ship only after UI checks pass.")).toBeTruthy();
    expect(within(timeline).getByText("Memory candidate: Generated summary")).toBeTruthy();
    expect(within(timeline).getByText("Memory candidate: Promoted convention")).toBeTruthy();
    expect(within(timeline).getByText("Memory candidate: Rejected guess")).toBeTruthy();
    expect(within(timeline).getByText("QA handoff")).toBeTruthy();
    expect(within(timeline).getByText("Ready for QA handoff.")).toBeTruthy();
    expect(within(timeline).getByText("Runtime notes")).toBeTruthy();
    expect(within(timeline).getByText("Context memory: Commit style")).toBeTruthy();
    const story = timeline.textContent ?? "";
    expect(story.indexOf("Release gate")).toBeLessThan(
      story.indexOf("Memory candidate: Generated summary"),
    );
    expect(story.indexOf("Memory candidate: Generated summary")).toBeLessThan(
      story.indexOf("QA handoff"),
    );
    expect(story.indexOf("QA handoff")).toBeLessThan(story.indexOf("Runtime notes"));
    expect(story.indexOf("Runtime notes")).toBeLessThan(
      story.indexOf("Context memory: Commit style"),
    );

    const decisionLog = screen.getByLabelText("Decision log");
    expect(within(decisionLog).getByText("Release gate")).toBeTruthy();
    expect(within(decisionLog).getByText("reviewer")).toBeTruthy();

    await userEvent.click(
      within(timeline).getByRole("button", {
        name: /Open timeline task task_1/,
      }),
    );
    expect(onOpenTask).toHaveBeenCalledWith("task_1", "run_1");

    await userEvent.click(
      within(timeline).getByRole("button", {
        name: /Open timeline chat for Build cockpit UI/,
      }),
    );
    expect(onOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({
        projectID: project.id,
        model: "qwen2.5-coder",
      }),
    );
  });

  it("shows compact counts when timeline and decisions are truncated", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectMemoryCandidates).mockResolvedValue({
      object: "project_memory_candidates",
      data: Array.from({ length: 6 }, (_, index) => ({
        ...memoryCandidate,
        id: `memcand_${index + 1}`,
        title: `Candidate ${index + 1}`,
        body: `Candidate body ${index + 1}.`,
        updated_at: `2026-06-02T11:${20 + index}:00Z`,
      })),
    });
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: {
        project_id: project.id,
        summary: {
          work_item_count: 1,
          assignment_count: 1,
          active_count: 0,
          blocked_count: 1,
          completed_count: 0,
          recent_count: 1,
        },
        buckets: {
          active: [],
          blocked: [
            {
              id: hecateAssignment.id,
              project_id: project.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "running",
                priority: workItem.priority,
              },
              assignment: hecateAssignment,
              role,
              status: "awaiting_approval",
              blocking_signal: "awaiting_approval",
              status_summary: "2 approval pending",
              linked_task_id: "task_1",
              linked_run_id: "run_1",
              artifact_summary: {
                count: 6,
                latest_kind: "decision_note",
                latest_title: "Release decision 6",
                latest_at: "2026-06-02T11:16:00Z",
              },
              handoff_summary: { count: 0 },
              recent_artifacts: Array.from({ length: 6 }, (_, index) => ({
                id: `art_decision_${index + 1}`,
                project_id: project.id,
                work_item_id: workItem.id,
                assignment_id: hecateAssignment.id,
                kind: "decision_note",
                title: `Release decision ${index + 1}`,
                body: `Decision body ${index + 1}.`,
                created_at: `2026-06-02T11:${10 + index}:00Z`,
                updated_at: `2026-06-02T11:${10 + index}:00Z`,
              })),
              updated_at: "2026-06-02T11:00:00Z",
            },
          ],
          completed: [],
          recent: [],
        },
        recent: [],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Timeline/);
    await waitFor(() => {
      expect(screen.getByText("Showing 12 of 13 story items.")).toBeTruthy();
    });
    expect(screen.getByText("Showing 5 of 6 decisions.")).toBeTruthy();
  });

  it("keeps the decision log explicit when no decision artifacts exist", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Timeline/);
    expect(
      screen.getByText(/No decision notes yet. Recorded collaboration decisions/),
    ).toBeTruthy();
  });

  it("keeps live approval rows in activity inbox while needs attention owns setup gaps", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [memoryEntry],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await screen.findByText("Work Queue");
    expect(screen.queryByText("Project Health")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Show blocked assignments" }));
    const activity = screen.getByLabelText("Work queue");
    expect(
      within(activity).getByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    ).toBeTruthy();
    const health = await openProjectAttentionMenu();
    expect(within(health).queryByText(/Approval waiting: Build cockpit UI/i)).toBeNull();
    expect(within(health).getByText("No project attention items detected.")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Project settings" }));
    expect(screen.getByRole("complementary", { name: "Project settings panel" })).toHaveStyle({
      width: "380px",
    });
    expect(
      within(screen.getByRole("region", { name: "Selected work item" })).queryByRole(
        "complementary",
        { name: "Project settings panel" },
      ),
    ).toBeNull();
    expect(screen.getByText("Launch defaults")).toBeTruthy();
    expect(screen.getByText("Local files")).toBeTruthy();
  });

  it("uses the shared chat right-panel width for project settings", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    window.localStorage.setItem("hecate.chat.rightPanelWidth", "432");
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Project settings" }));
    const panel = screen.getByRole("complementary", {
      name: "Project settings panel",
    });
    expect(panel).toHaveStyle({ width: "432px" });

    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize right panel" }), {
      key: "ArrowLeft",
    });
    expect(panel).toHaveStyle({ width: "440px" });
    expect(window.localStorage.getItem("hecate.chat.rightPanelWidth")).toBe("440");
  });

  it("keeps live failures in activity inbox while stale links remain in needs attention", async () => {
    resetProjectWorkMocks();
    const failedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_failed",
      status: "failed",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        run_id: "run_failed",
        status: "failed",
      },
      execution: {
        ...hecateAssignment.execution,
        run_id: "run_failed",
        status: "failed",
        pending_approval_count: 0,
      },
      updated_at: "2026-06-02T12:00:00Z",
    };
    const staleAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_stale_health",
      status: "running",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        run_id: "run_missing",
        status: "running",
        missing: true,
      },
      execution: {
        ...hecateAssignment.execution,
        run_id: "run_missing",
        status: "running",
        pending_approval_count: 0,
        missing: true,
      },
      updated_at: "2026-06-01T08:00:00Z",
    };
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: {
        project_id: project.id,
        summary: {
          work_item_count: 1,
          assignment_count: 3,
          active_count: 0,
          blocked_count: 3,
          completed_count: 0,
          recent_count: 3,
        },
        buckets: {
          active: [],
          blocked: [
            {
              id: hecateAssignment.id,
              project_id: project.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "running",
                priority: workItem.priority,
              },
              assignment: hecateAssignment,
              role,
              status: "awaiting_approval",
              blocking_signal: "awaiting_approval",
              status_summary: "2 approval pending",
              linked_task_id: "task_1",
              linked_run_id: "run_1",
              artifact_summary: { count: 0 },
              handoff_summary: { count: 0 },
              updated_at: "2026-06-02T11:00:00Z",
            },
            {
              id: failedAssignment.id,
              project_id: project.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "running",
                priority: workItem.priority,
              },
              assignment: failedAssignment,
              role,
              status: "failed",
              blocking_signal: "failed",
              status_summary: "execution failed",
              linked_task_id: "task_1",
              linked_run_id: "run_failed",
              artifact_summary: { count: 0 },
              handoff_summary: { count: 0 },
              updated_at: "2026-06-02T12:00:00Z",
            },
            {
              id: staleAssignment.id,
              project_id: project.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "running",
                priority: workItem.priority,
              },
              assignment: staleAssignment,
              role,
              status: "running",
              blocking_signal: "stale_unknown",
              status_summary: "linked run missing",
              linked_task_id: "task_1",
              linked_run_id: "run_missing",
              artifact_summary: { count: 0 },
              handoff_summary: { count: 0 },
              updated_at: "2026-06-01T08:00:00Z",
            },
          ],
          completed: [],
          recent: [],
        },
        recent: [],
      },
    });
    vi.mocked(getProjectHealth).mockResolvedValue({
      object: "project_health",
      data: projectHealthData(project.id, [
        {
          id: staleAssignment.id,
          project_id: project.id,
          title: "Stale or unknown assignment: Build cockpit UI",
          detail: "linked run missing",
          status: "stale_unknown",
          action: projectHealthAction(project.id, "open_work_item", {
            activity_bucket: "blocked",
            work_item_id: workItem.id,
          }),
          bucket: "blocked",
          work_item_id: workItem.id,
          task_id: "task_1",
          run_id: "run_missing",
          action_label: "View blocked",
        },
      ]),
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await screen.findByText("Work Queue");
    await userEvent.click(screen.getByRole("button", { name: "Show blocked assignments" }));
    const activity = screen.getByLabelText("Work queue");
    expect(
      within(activity).getByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    ).toBeTruthy();
    const health = await openProjectAttentionMenu();
    expect(within(health).queryByText(/Execution needs review: Build cockpit UI/i)).toBeNull();
    expect(within(health).getByText(/Stale or unknown assignment: Build cockpit UI/i)).toBeTruthy();
  });

  it("surfaces handoff and memory candidate health after project promotion surfaces load", async () => {
    resetProjectWorkMocks();
    const handoffActivity: ProjectActivityData = {
      project_id: project.id,
      summary: {
        work_item_count: 1,
        assignment_count: 1,
        active_count: 0,
        blocked_count: 0,
        completed_count: 0,
        recent_count: 1,
      },
      buckets: {
        active: [],
        blocked: [],
        completed: [],
        recent: [
          {
            id: hecateAssignment.id,
            project_id: project.id,
            work_item: {
              id: workItem.id,
              title: workItem.title,
              status: "running",
              priority: workItem.priority,
            },
            assignment: {
              ...hecateAssignment,
              execution: {
                ...hecateAssignment.execution,
                status: "running",
                pending_approval_count: 0,
              },
            },
            role,
            status: "running",
            blocking_signal: "running",
            status_summary: "work recently updated",
            linked_task_id: "task_1",
            linked_run_id: "run_1",
            artifact_summary: { count: 0 },
            handoff_summary: {
              count: 4,
              pending_count: 1,
              accepted_count: 1,
              latest_status: "pending",
              latest_title: "QA handoff",
              latest_at: "2026-06-04T10:00:00Z",
            },
            recent_handoffs: [
              {
                id: "handoff_pending",
                project_id: project.id,
                work_item_id: workItem.id,
                source_assignment_id: hecateAssignment.id,
                target_role_id: "reviewer_qa",
                title: "QA handoff",
                summary: "Implementation is ready for review.",
                recommended_next_action: "Create a queued QA assignment.",
                status: "pending",
                provenance_kind: "agent_draft",
                trust_label: "operator_reviewed",
                created_at: "2026-06-04T10:00:00Z",
                updated_at: "2026-06-04T10:00:00Z",
                status_changed_at: "2026-06-04T10:00:00Z",
              },
              {
                id: "handoff_superseded",
                project_id: project.id,
                work_item_id: workItem.id,
                title: "Old QA handoff",
                summary: "Earlier handoff.",
                recommended_next_action: "Ignore the old handoff.",
                status: "superseded",
                provenance_kind: "operator",
                trust_label: "operator_reviewed",
                created_at: "2026-06-04T09:00:00Z",
                updated_at: "2026-06-04T09:30:00Z",
                status_changed_at: "2026-06-04T09:30:00Z",
              },
              {
                id: "handoff_accepted",
                project_id: project.id,
                work_item_id: workItem.id,
                title: "Accepted QA handoff",
                summary: "Already accepted.",
                recommended_next_action: "Use the accepted target assignment.",
                status: "accepted",
                provenance_kind: "operator",
                trust_label: "operator_reviewed",
                created_at: "2026-06-04T08:45:00Z",
                updated_at: "2026-06-04T09:15:00Z",
                status_changed_at: "2026-06-04T09:15:00Z",
              },
              {
                id: "handoff_dismissed",
                project_id: project.id,
                work_item_id: workItem.id,
                title: "Dismissed QA handoff",
                summary: "No longer needed.",
                recommended_next_action: "No action.",
                status: "dismissed",
                provenance_kind: "operator",
                trust_label: "operator_reviewed",
                created_at: "2026-06-04T08:00:00Z",
                updated_at: "2026-06-04T08:30:00Z",
                status_changed_at: "2026-06-04T08:30:00Z",
              },
            ],
            updated_at: "2026-06-04T10:00:00Z",
          },
        ],
      },
      recent: [],
    };
    const sourceHandoffItem = handoffActivity.buckets.recent[0]!;
    vi.mocked(getProjectHandoffs).mockResolvedValue({
      object: "project_handoffs",
      data: sourceHandoffItem.recent_handoffs ?? [],
    });
    handoffActivity.buckets.recent.push({
      ...sourceHandoffItem,
      id: "asgn_target",
      assignment: {
        ...sourceHandoffItem.assignment,
        id: "asgn_target",
        role_id: "reviewer_qa",
      },
      role: {
        ...role,
        id: "reviewer_qa",
        name: "Reviewer QA",
      },
    });
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: handoffActivity,
    });
    vi.mocked(getProjectMemoryCandidates).mockResolvedValue({
      object: "project_memory_candidates",
      data: [
        memoryCandidate,
        {
          ...memoryCandidate,
          id: "memcand_promoted",
          title: "Promoted convention",
          status: "promoted",
        },
        {
          ...memoryCandidate,
          id: "memcand_rejected",
          title: "Rejected guess",
          status: "rejected",
        },
      ],
    });
    vi.mocked(getProjectHealth).mockResolvedValue({
      object: "project_health",
      data: projectHealthData(
        project.id,
        [
          {
            id: "asgn_1:handoff",
            project_id: project.id,
            title: "Pending handoff: Build cockpit UI",
            detail: "QA handoff - Reviewer QA - updated 2026-06-04T10:00:00Z",
            status: "awaiting_approval",
            action: projectHealthAction(project.id, "open_work_item", {
              activity_bucket: "recent",
              assignment_id: hecateAssignment.id,
              handoff_id: "handoff_pending",
              work_item_id: workItem.id,
            }),
            bucket: "recent",
            work_item_id: workItem.id,
            action_label: "View recent",
          },
          {
            id: `${memoryCandidate.id}:memory-candidate`,
            project_id: project.id,
            title: "Memory candidate pending review",
            detail: `${memoryCandidate.title} - ${memoryCandidate.suggested_trust_label}`,
            status: "awaiting_approval",
            action: projectHealthAction(project.id, "review_memory_candidate", {
              candidate_id: memoryCandidate.id,
            }),
            candidate_id: memoryCandidate.id,
          },
        ],
        { pending_memory_candidate_count: 1, pending_handoff_count: 1 },
      ),
    });

    const user = userEvent.setup();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<ProjectsView />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await screen.findByRole("region", { name: "Project overview" });
    const health = await openProjectAttentionMenu();
    expect(within(health).getByLabelText("Project health summary")).toBeTruthy();
    expect(within(health).getByText("1 candidate pending")).toBeTruthy();
    expect(within(health).getByText("1 follow-up")).toBeTruthy();
    expect(within(health).getByText("1 handoff")).toBeTruthy();
    expect(within(health).getByText(/Pending handoff: Build cockpit UI/i)).toBeTruthy();
    expect(within(health).getByText(/QA handoff/i)).toBeTruthy();
    expect(within(health).getByText("Memory candidate pending review")).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: "Review memory suggestion Promoted convention before saving",
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Dismiss memory suggestion Rejected guess",
      }),
    ).toBeNull();

    await user.click(
      within(health).getByRole("button", {
        name: "Open attention item Pending handoff: Build cockpit UI",
      }),
    );
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute("id", "project-work-handoff-handoff_pending"),
    );

    await openProjectWorkspaceTab("Overview");
    const refreshedHealth = await openProjectAttentionMenu();
    await user.click(
      within(refreshedHealth).getByRole("button", {
        name: "Review memory candidate: Memory candidate pending review",
      }),
    );
    expect(screen.getByRole("button", { name: "Save to project memory" })).toBeTruthy();
  });

  it("uses activity inbox tabs to focus activity buckets", async () => {
    resetProjectWorkMocks();
    const activeActivity: ProjectActivityData = {
      project_id: project.id,
      summary: {
        work_item_count: 1,
        assignment_count: 1,
        active_count: 1,
        blocked_count: 0,
        completed_count: 0,
        recent_count: 1,
      },
      buckets: {
        active: [
          {
            id: "asgn_active",
            project_id: project.id,
            work_item: {
              id: workItem.id,
              title: workItem.title,
              status: "running",
              priority: workItem.priority,
            },
            assignment: {
              ...hecateAssignment,
              id: "asgn_active",
              status: "running",
              execution: { ...hecateAssignment.execution, status: "running" },
            },
            role,
            status: "running",
            blocking_signal: "running",
            status_summary: "run live now",
            linked_task_id: "task_1",
            linked_run_id: "run_1",
            artifact_summary: { count: 1 },
            updated_at: "2026-06-02T11:05:00Z",
          },
        ],
        blocked: [],
        completed: [],
        recent: [],
      },
      recent: [],
    };
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: activeActivity,
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    expect(await screen.findByText("Work Queue")).toBeTruthy();
    const inbox = screen.getByText("Work Queue").closest("div");
    expect(inbox).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Show blocked assignments" }));
    expect(await screen.findByText("No blocked assignments for this project.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Show active assignments" }));

    await waitFor(() => {
      expect(
        within(screen.getByLabelText("Work queue")).getByRole("link", {
          name: "Open work item Build cockpit UI",
        }),
      ).toBeTruthy();
    });
  });

  it("surfaces missing defaults and empty context in needs attention", async () => {
    resetProjectWorkMocks();
    const projectWithoutDefaults: ProjectRecord = {
      ...project,
      default_provider: undefined,
      default_model: undefined,
      context_sources: [
        {
          id: "ctx_1",
          kind: "doc",
          title: "Notes",
          path: "notes.md",
          enabled: false,
          created_at: "2026-06-02T09:00:00Z",
          updated_at: "2026-06-02T09:00:00Z",
        },
      ],
    };
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [],
    });
    vi.mocked(getProjectHealth).mockResolvedValue({
      object: "project_health",
      data: projectHealthData(projectWithoutDefaults.id, [
        {
          id: `${projectWithoutDefaults.id}:defaults`,
          project_id: projectWithoutDefaults.id,
          title: "Provider/model defaults missing",
          detail: "Native project starts and assignment chats need a default provider and model.",
          status: "awaiting_approval",
          action: projectHealthAction(projectWithoutDefaults.id, "open_project_settings"),
        },
        {
          id: `${projectWithoutDefaults.id}:context`,
          project_id: projectWithoutDefaults.id,
          title: "No project memory or context sources enabled",
          detail: "Project-scoped context is empty for new chats and linked context packets.",
          status: "stale_unknown",
          action: projectHealthAction(projectWithoutDefaults.id, "open_memory_review"),
        },
      ]),
    });
    window.localStorage.setItem("hecate.project", projectWithoutDefaults.id);
    const state = createRuntimeConsoleFixture({
      projects: [projectWithoutDefaults],
      activeProjectID: projectWithoutDefaults.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await screen.findByText("Work Queue");
    const health = await openProjectAttentionMenu();
    expect(within(health).getByText("Provider/model defaults missing")).toBeTruthy();
    expect(within(health).getByText("No project memory or context sources enabled")).toBeTruthy();

    const contextAttentionItem = within(health).getByRole("button", {
      name: "Open attention item No project memory or context sources enabled",
    });
    expect(contextAttentionItem.closest("li")).toHaveClass("project-attention-item");

    await userEvent.click(contextAttentionItem);
    expect(screen.getByRole("tab", { name: /Memory/ })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByRole("button", { name: "Add memory" }));
    expect(screen.getByRole("dialog", { name: "New project memory" })).toBeTruthy();
  });

  it("opens project skills from skill-related needs attention rows", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_roles",
      data: [{ ...role, skill_ids: ["backend"] }],
    });
    vi.mocked(getProjectSkills).mockResolvedValue({
      object: "project_skills",
      data: [{ ...projectSkill, enabled: false }],
    });
    vi.mocked(getProjectHealth).mockResolvedValue({
      object: "project_health",
      data: projectHealthData(project.id, [
        {
          id: `${project.id}:skills`,
          project_id: project.id,
          title: "Project skills need review",
          detail: "disabled: backend.",
          status: "awaiting_approval",
          action: projectHealthAction(project.id, "open_skills"),
        },
      ]),
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await screen.findByText("Work Queue");
    const health = await openProjectAttentionMenu();
    const skillsAttentionItem = within(health).getByRole("button", {
      name: "Open attention item Project skills need review",
    });

    await userEvent.click(skillsAttentionItem);

    expect(screen.getByRole("tab", { name: /Skills/ })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("heading", { level: 1, name: "Skills" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Enable skill Backend" })).toBeTruthy();
    expect(screen.getByDisplayValue("Backend")).toBeTruthy();
  });

  it("opens agent presets from preset-related needs attention rows", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectHealth).mockResolvedValue({
      object: "project_health",
      data: projectHealthData(project.id, [
        {
          id: `${project.id}:presets`,
          project_id: project.id,
          title: "Agent Preset reference missing",
          detail: "Missing preset: implementation.",
          status: "awaiting_approval",
          action: projectHealthAction(project.id, "open_agent_presets"),
        },
      ]),
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await screen.findByText("Work Queue");
    const health = await openProjectAttentionMenu();
    const presetAttentionItem = within(health).getByRole("button", {
      name: "Open attention item Agent Preset reference missing",
    });

    await userEvent.click(presetAttentionItem);

    expect(await screen.findByRole("dialog", { name: "Work policies" })).toBeTruthy();
  });

  it("surfaces stale and missing linked execution in needs attention", async () => {
    resetProjectWorkMocks();
    const staleAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_stale",
      status: "running",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        run_id: "run_missing",
        status: "running",
        missing: true,
      },
      execution: {
        ...hecateAssignment.execution,
        run_id: "run_missing",
        status: "running",
        pending_approval_count: 0,
        missing: true,
      },
      updated_at: "2026-06-01T08:00:00Z",
    };
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: {
        project_id: project.id,
        summary: {
          work_item_count: 1,
          assignment_count: 1,
          active_count: 0,
          blocked_count: 1,
          completed_count: 0,
          recent_count: 1,
        },
        buckets: {
          active: [],
          blocked: [
            {
              id: staleAssignment.id,
              project_id: project.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "running",
                priority: workItem.priority,
              },
              assignment: staleAssignment,
              role,
              status: "running",
              blocking_signal: "stale_unknown",
              status_summary: "linked run missing",
              linked_task_id: "task_1",
              linked_run_id: "run_missing",
              artifact_summary: { count: 0 },
              updated_at: "2026-06-01T08:00:00Z",
            },
          ],
          completed: [],
          recent: [],
        },
        recent: [],
      },
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [staleAssignment] }],
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [staleAssignment],
    });
    vi.mocked(getProjectHealth).mockResolvedValue({
      object: "project_health",
      data: projectHealthData(project.id, [
        {
          id: staleAssignment.id,
          project_id: project.id,
          title: "Stale or unknown assignment: Build cockpit UI",
          detail: "linked run missing",
          status: "stale_unknown",
          action: projectHealthAction(project.id, "open_activity_bucket", {
            activity_bucket: "blocked",
          }),
          bucket: "blocked",
          work_item_id: workItem.id,
          task_id: "task_1",
          run_id: "run_missing",
          action_label: "View blocked",
        },
      ]),
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<ProjectsView />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await screen.findByRole("region", { name: "Project overview" });
    const health = await openProjectAttentionMenu();
    expect(within(health).getByText(/Stale or unknown assignment: Build cockpit UI/i)).toBeTruthy();
    expect(within(health).getByText(/linked run missing/i)).toBeTruthy();

    await userEvent.click(
      within(health).getByRole("button", {
        name: "View blocked: Stale or unknown assignment: Build cockpit UI",
      }),
    );
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /Work/ })).toHaveAttribute("aria-selected", "true");
      expect(screen.getAllByText(/linked runtime record is missing/i).length).toBeGreaterThan(0);
    });
  });

  it("renders an all-clear needs attention state when context and defaults are ready", async () => {
    resetProjectWorkMocks();
    const readyProject: ProjectRecord = {
      ...project,
      context_sources: [
        {
          id: "ctx_ready",
          kind: "doc",
          title: "Runbook",
          path: "docs/runbook.md",
          enabled: true,
          created_at: "2026-06-04T09:00:00Z",
          updated_at: "2026-06-04T09:00:00Z",
        },
      ],
    };
    const completedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      status: "completed",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        run_id: "run_1",
        status: "completed",
      },
      execution: {
        ...hecateAssignment.execution,
        status: "completed",
        pending_approval_count: 0,
        finished_at: "2026-06-04T10:00:00Z",
      },
      updated_at: "2026-06-04T10:00:00Z",
      completed_at: "2026-06-04T10:00:00Z",
    };
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: {
        project_id: readyProject.id,
        summary: {
          work_item_count: 1,
          assignment_count: 1,
          active_count: 0,
          blocked_count: 0,
          completed_count: 1,
          recent_count: 1,
        },
        buckets: {
          active: [],
          blocked: [],
          completed: [
            {
              id: completedAssignment.id,
              project_id: readyProject.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "done",
                priority: workItem.priority,
              },
              assignment: completedAssignment,
              role,
              status: "completed",
              blocking_signal: "completed",
              status_summary: "completed",
              linked_task_id: "task_1",
              linked_run_id: "run_1",
              artifact_summary: { count: 1 },
              updated_at: "2026-06-04T10:00:00Z",
            },
          ],
          recent: [],
        },
        recent: [],
      },
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, status: "done", assignments: [completedAssignment] }],
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [completedAssignment],
    });
    vi.mocked(getProjectMemory).mockResolvedValue({
      object: "project_memory",
      data: [memoryEntry],
    });
    window.localStorage.setItem("hecate.project", readyProject.id);
    const state = createRuntimeConsoleFixture({
      projects: [readyProject],
      activeProjectID: readyProject.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await screen.findByText("Work Queue");
    const health = await openProjectAttentionMenu();
    expect(within(health).getByText("No project attention items detected.")).toBeTruthy();
  });

  it("starts not-started assignments from the activity inbox", async () => {
    resetProjectWorkMocks();
    const notStartedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_not_started",
      status: "queued",
      execution_ref: undefined,
      execution: undefined,
      started_at: undefined,
    };
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: {
        project_id: project.id,
        summary: {
          work_item_count: 1,
          assignment_count: 1,
          active_count: 0,
          blocked_count: 1,
          completed_count: 0,
          recent_count: 1,
        },
        buckets: {
          active: [],
          blocked: [
            {
              id: notStartedAssignment.id,
              project_id: project.id,
              work_item: {
                id: workItem.id,
                title: workItem.title,
                status: "ready",
                priority: workItem.priority,
              },
              assignment: notStartedAssignment,
              role,
              status: "queued",
              blocking_signal: "not_started",
              status_summary: "not started",
              artifact_summary: { count: 0 },
              updated_at: "2026-06-02T11:00:00Z",
            },
          ],
          completed: [],
          recent: [],
        },
        recent: [],
      },
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [notStartedAssignment] }],
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [notStartedAssignment],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await screen.findByText("Work Queue");
    await userEvent.click(screen.getByRole("button", { name: "Show blocked assignments" }));
    const activity = screen.getByLabelText("Work queue");
    expect(
      within(activity).getByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    ).toBeTruthy();
    await openProjectWorkspaceTab(/Timeline/);
    const timeline = screen.getByLabelText("Project timeline");
    expect(within(timeline).queryByText("not started")).toBeNull();
    await openProjectWorkspaceTab(/^Work/);

    await userEvent.click(await screen.findByRole("button", { name: "Review & start" }));
    const preflight = await screen.findByRole("dialog", {
      name: "Assignment asgn_not_started launch details",
    });
    expect(within(preflight).getByText("Launch details")).toBeTruthy();
    expect(startProjectAssignment).not.toHaveBeenCalled();
    await userEvent.click(within(preflight).getByRole("button", { name: "Start assignment" }));

    expect(startProjectAssignment).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      notStartedAssignment.id,
      "hecate_task",
      undefined,
    );
  });

  it("starts a related chat from an assignment using the projected model", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const onOpenChat = vi.fn();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects onOpenChat={onOpenChat} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByText("Execution details"));
    await userEvent.click(screen.getByRole("button", { name: "Start related chat" }));

    expect(onOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({
        projectID: project.id,
        provider: "ollama",
        model: "qwen2.5-coder",
        title: "Build cockpit UI - Software developer",
      }),
    );
    const request = onOpenChat.mock.calls[0]?.[0];
    expectLaunchContextContract(request.draft);
    expect(request.draft).toContain("Launch context");
    expect(request.draft).toContain("Project: Hecate (proj_1)");
    expect(request.draft).toContain("- Title: Build cockpit UI");
    expect(request.draft).toContain("- Status: awaiting_approval");
    expect(request.draft).toContain("- Driver: hecate_task");
    expect(request.draft).toContain("- Name: Software developer");
    expect(request.draft).toContain("- Provider: ollama");
    expect(request.draft).toContain("- Model: qwen2.5-coder");
    expect(request.draft).toContain(
      "Role defaults: driver=hecate_task, provider=anthropic, model=claude-sonnet-4, preset=implementation",
    );
    expect(request.draft).toContain("Linked runtime ids:");
    expect(request.draft).toContain("task=task_1, run=run_1");
    expect(request.draft).toContain("Request:\n- ");
  });

  it("indents multiline launch-context values in assignment chat drafts", async () => {
    resetProjectWorkMocks();
    const multilineRole: ProjectWorkRoleRecord = {
      ...role,
      description: "Owns implementation work.\nCoordinates with review.",
      instructions: "Keep changes reviewable.\nCall out risks.",
    };
    const multilineWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      brief: "Expose project work and native starts.\nKeep the first launch editable.",
    };
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_roles",
      data: [multilineRole],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...multilineWorkItem, assignments: [hecateAssignment] }],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: multilineWorkItem,
    });
    window.localStorage.setItem("hecate.project", project.id);
    const onOpenChat = vi.fn();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects onOpenChat={onOpenChat} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByText("Execution details"));
    await userEvent.click(screen.getByRole("button", { name: "Start related chat" }));

    const request = onOpenChat.mock.calls[0]?.[0];
    expect(request.draft).toContain(
      "- Brief: Expose project work and native starts.\n  Keep the first launch editable.",
    );
    expect(request.draft).toContain(
      "- Description: Owns implementation work.\n  Coordinates with review.",
    );
    expect(request.draft).toContain("- Instructions: Keep changes reviewable.\n  Call out risks.");
  });

  it("starts a related chat using role defaults when no run is linked", async () => {
    resetProjectWorkMocks();
    const unstartedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      execution_ref: undefined,
      execution: undefined,
      status: "queued",
      started_at: undefined,
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [unstartedAssignment] }],
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [unstartedAssignment],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const onOpenChat = vi.fn();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects onOpenChat={onOpenChat} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByText("Execution details"));
    await userEvent.click(screen.getByRole("button", { name: "Start related chat" }));

    expect(onOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({
        projectID: project.id,
        provider: "anthropic",
        model: "claude-sonnet-4",
        title: "Build cockpit UI - Software developer",
      }),
    );
    const request = onOpenChat.mock.calls[0]?.[0];
    expect(request.draft).toContain("- Status: queued");
    expect(request.draft).toContain("- Provider: anthropic");
    expect(request.draft).toContain("- Model: claude-sonnet-4");
    expect(request.draft).not.toContain("Linked runtime ids:");
  });

  it("creates work items from the Projects cockpit", async () => {
    resetProjectWorkMocks();
    const refreshedOperations = {
      ...emptyOperationsBriefData(),
      project_id: project.id,
      summary: {
        ...emptyOperationsBriefData().summary,
        item_count: 1,
        medium_count: 1,
      },
      items: [
        {
          id: "prepare_first_assignment:proj_1:work_new",
          kind: "prepare_first_assignment",
          priority: "medium",
          title: "Prepare first assignment: New cockpit work",
          detail: "This work item has no assignments yet.",
          action_label: "Draft assignment",
          target: {
            surface: "work",
            project_id: project.id,
            work_item_id: "work_new",
          },
          action: {
            type: "draft_project_proposal",
            project_id: project.id,
            work_item_id: "work_new",
            request: "Queue an assignment for New cockpit work",
          },
        },
      ],
    };
    vi.mocked(getProjectOperationsBrief)
      .mockResolvedValueOnce({
        object: "project_operations_brief",
        data: emptyOperationsBriefData(),
      })
      .mockResolvedValue({
        object: "project_operations_brief",
        data: refreshedOperations,
      });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Work" }));
    const operationsCallsBeforeCreate = vi.mocked(getProjectOperationsBrief).mock.calls.length;
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "New cockpit work" },
    });
    fireEvent.change(screen.getByLabelText("Brief"), {
      target: { value: "Make project work creatable in the UI." },
    });
    fireEvent.change(screen.getByLabelText("Priority"), {
      target: { value: "urgent" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Create work item" }));

    expect(createProjectWorkItem).toHaveBeenCalledWith(project.id, {
      title: "New cockpit work",
      brief: "Make project work creatable in the UI.",
      status: "ready",
      priority: "urgent",
      owner_role_id: "software_developer",
    });
    await openProjectWorkspaceTab(/Overview/);
    expect(await screen.findByText("Prepare first assignment: New cockpit work")).toBeTruthy();
    expect(vi.mocked(getProjectOperationsBrief).mock.calls.length).toBeGreaterThan(
      operationsCallsBeforeCreate,
    );
  });

  it("finishes work creation without waiting for the overview projection refresh", async () => {
    resetProjectWorkMocks();
    const createdWork = {
      ...workItem,
      id: "work_new",
      title: "New cockpit work",
      assignments: [],
    };
    let resolveOperations = (_value: {
      object: "project_operations_brief";
      data: ProjectOperationsBrief;
    }) => {};
    const operationsRequest = new Promise<{
      object: "project_operations_brief";
      data: ProjectOperationsBrief;
    }>((resolve) => {
      resolveOperations = resolve;
    });
    vi.mocked(getProjectOperationsBrief)
      .mockResolvedValueOnce({
        object: "project_operations_brief",
        data: emptyOperationsBriefData(),
      })
      .mockImplementation(async () => operationsRequest);
    vi.mocked(createProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: createdWork,
    });
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item",
      data: workItemID === createdWork.id ? createdWork : workItem,
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await user.click(await screen.findByRole("button", { name: "Work" }));
    const dialog = await screen.findByRole("dialog", { name: "New work item" });
    fireEvent.change(within(dialog).getByLabelText("Title"), {
      target: { value: createdWork.title },
    });
    await user.click(within(dialog).getByRole("button", { name: "Create work item" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "New work item" })).toBeNull();
      expect(screen.getByRole("heading", { name: createdWork.title })).toBeTruthy();
      expect(vi.mocked(getProjectOperationsBrief).mock.calls.length).toBeGreaterThan(1);
    });

    await act(async () => {
      resolveOperations({
        object: "project_operations_brief",
        data: emptyOperationsBriefData(),
      });
      await operationsRequest;
    });
  });

  it("submits a pending work item only once and keeps its dialog open", async () => {
    resetProjectWorkMocks();
    const createdWork = {
      ...workItem,
      id: "work_once",
      title: "Create exactly once",
      assignments: [],
    };
    let resolveCreate = (_value: { object: "project_work_item"; data: typeof createdWork }) => {};
    const createRequest = new Promise<{
      object: "project_work_item";
      data: typeof createdWork;
    }>((resolve) => {
      resolveCreate = resolve;
    });
    vi.mocked(createProjectWorkItem).mockImplementation(async () => createRequest);
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: createdWork,
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Work" }));
    const dialog = await screen.findByRole("dialog", { name: "New work item" });
    fireEvent.change(within(dialog).getByLabelText("Title"), {
      target: { value: createdWork.title },
    });
    const form = within(dialog).getByLabelText("Title").closest("form");
    act(() => {
      fireEvent.submit(form!);
      fireEvent.submit(form!);
    });

    expect(createProjectWorkItem).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole("button", { name: "Creating…" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "New work item" })).toBeTruthy();

    await act(async () => {
      resolveCreate({ object: "project_work_item", data: createdWork });
      await createRequest;
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "New work item" })).toBeNull();
      expect(screen.getByRole("heading", { name: createdWork.title })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Assign work" })).toHaveFocus();
    });
  });

  it("releases first-work creation while its detail refresh is still pending", async () => {
    resetProjectWorkMocks();
    const createdWork = {
      ...workItem,
      id: "work_slow_detail",
      title: "Created before detail refresh",
      assignments: [],
    };
    let resolveDetail = (_value: { object: "project_work_item"; data: typeof createdWork }) => {};
    const detailRequest = new Promise<{
      object: "project_work_item";
      data: typeof createdWork;
    }>((resolve) => {
      resolveDetail = resolve;
    });
    let resolveOperations = (_value: {
      object: "project_operations_brief";
      data: ProjectOperationsBrief;
    }) => {};
    const operationsRequest = new Promise<{
      object: "project_operations_brief";
      data: ProjectOperationsBrief;
    }>((resolve) => {
      resolveOperations = resolve;
    });
    vi.mocked(getProjectOperationsBrief)
      .mockResolvedValueOnce({
        object: "project_operations_brief",
        data: emptyOperationsBriefData(),
      })
      .mockImplementation(async () => operationsRequest);
    vi.mocked(createProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: createdWork,
    });
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) =>
      workItemID === createdWork.id
        ? detailRequest
        : { object: "project_work_item", data: workItem },
    );
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await user.click(await screen.findByRole("button", { name: "Work" }));
    const firstDialog = await screen.findByRole("dialog", { name: "New work item" });
    await user.type(within(firstDialog).getByLabelText("Title"), createdWork.title);
    await user.click(within(firstDialog).getByRole("button", { name: "Create work item" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "New work item" })).toBeNull();
      expect(getProjectWorkItem).toHaveBeenCalledWith(project.id, createdWork.id);
      expect(vi.mocked(getProjectOperationsBrief).mock.calls.length).toBeGreaterThan(1);
    });

    vi.mocked(createProjectWorkItem).mockRejectedValueOnce(new Error("Second create failed."));
    await user.click(screen.getByRole("button", { name: "Work" }));
    const secondDialog = await screen.findByRole("dialog", { name: "New work item" });
    await user.type(within(secondDialog).getByLabelText("Title"), "Another work item");
    expect(within(secondDialog).getByRole("button", { name: "Create work item" })).toBeEnabled();
    await user.click(within(secondDialog).getByRole("button", { name: "Create work item" }));
    expect(await within(secondDialog).findByRole("alert")).toHaveTextContent(
      "Second create failed.",
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "New work item" })).toBeNull();

    await act(async () => {
      resolveOperations({
        object: "project_operations_brief",
        data: emptyOperationsBriefData(),
      });
      await operationsRequest;
      resolveDetail({ object: "project_work_item", data: createdWork });
      await detailRequest;
    });
  });

  it("ignores a pending work-item response after Projects unmounts", async () => {
    resetProjectWorkMocks();
    const createdWork = {
      ...workItem,
      id: "work_after_unmount",
      title: "Late first work",
      assignments: [],
    };
    let resolveCreate = (_value: { object: "project_work_item"; data: typeof createdWork }) => {};
    const createRequest = new Promise<{
      object: "project_work_item";
      data: typeof createdWork;
    }>((resolve) => {
      resolveCreate = resolve;
    });
    vi.mocked(createProjectWorkItem).mockImplementation(async () => createRequest);
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const onNavigate = vi.fn();
    function Harness() {
      const [inProjects, setInProjects] = useState(true);
      return (
        <>
          <button onClick={() => setInProjects(false)}>Leave Projects</button>
          {inProjects ? (
            <WorkProjects onNavigate={onNavigate} />
          ) : (
            <main aria-label="Chats workspace">Chats</main>
          )}
        </>
      );
    }
    render(withRuntimeConsole(<Harness />, { state, actions: createRuntimeConsoleActions() }));

    await userEvent.click(await screen.findByRole("button", { name: "Work" }));
    const dialog = await screen.findByRole("dialog", { name: "New work item" });
    fireEvent.change(within(dialog).getByLabelText("Title"), {
      target: { value: createdWork.title },
    });
    fireEvent.submit(within(dialog).getByLabelText("Title").closest("form")!);
    await waitFor(() => expect(createProjectWorkItem).toHaveBeenCalledTimes(1));
    onNavigate.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Leave Projects" }));
    expect(screen.getByRole("main", { name: "Chats workspace" })).toBeTruthy();

    await act(async () => {
      resolveCreate({ object: "project_work_item", data: createdWork });
      await createRequest;
    });

    expect(screen.getByRole("main", { name: "Chats workspace" })).toBeTruthy();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(getProjectWorkItem).not.toHaveBeenCalledWith(project.id, createdWork.id);
  });

  it("does not commit a slow work-item response after an A-B-A project switch", async () => {
    resetProjectWorkMocks();
    const secondProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
    };
    const secondProjectWork = {
      ...workItem,
      id: "work_apollo",
      project_id: secondProject.id,
      title: "Plan Apollo delivery",
      assignments: [],
    };
    const createdWork = {
      ...workItem,
      id: "work_slow",
      title: "Slow Hecate work",
      assignments: [],
    };
    let resolveCreate = (_value: { object: "project_work_item"; data: typeof createdWork }) => {};
    const createRequest = new Promise<{
      object: "project_work_item";
      data: typeof createdWork;
    }>((resolve) => {
      resolveCreate = resolve;
    });
    vi.mocked(createProjectWorkItem).mockImplementation(async () => createRequest);
    vi.mocked(getProjectWorkItems).mockImplementation(async (projectID) => ({
      object: "project_work_items",
      data:
        projectID === secondProject.id
          ? [secondProjectWork]
          : [{ ...workItem, assignments: [hecateAssignment] }],
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project, secondProject],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<ProjectsView />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await user.click(await screen.findByRole("tab", { name: /Work/ }));
    await user.click(await screen.findByRole("button", { name: "Work" }));
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: createdWork.title },
    });
    await user.click(screen.getByRole("button", { name: "Create work item" }));
    await waitFor(() => {
      expect(createProjectWorkItem).toHaveBeenCalledWith(
        project.id,
        expect.objectContaining({ title: createdWork.title }),
      );
    });

    const apolloProject = screen.getByRole("link", {
      name: "Open project Apollo",
    });
    await user.click(apolloProject);
    await waitFor(() => {
      expect(apolloProject).toHaveAttribute("aria-current", "page");
      expect(getProjectWorkItems).toHaveBeenCalledWith(secondProject.id);
    });

    const hecateProject = screen.getByRole("link", {
      name: "Open project Hecate",
    });
    await user.click(hecateProject);
    await waitFor(() => {
      expect(hecateProject).toHaveAttribute("aria-current", "page");
      expect(
        vi.mocked(getProjectWorkItems).mock.calls.filter(([projectID]) => projectID === project.id),
      ).toHaveLength(2);
    });

    await act(async () => {
      resolveCreate({ object: "project_work_item", data: createdWork });
      await createRequest;
    });

    expect(hecateProject).toHaveAttribute("aria-current", "page");
    await user.click(screen.getByRole("tab", { name: /Work/ }));
    expect((await screen.findAllByText(workItem.title)).length).toBeGreaterThan(0);
    expect(screen.queryByText(createdWork.title)).toBeNull();
  });

  it("never renders the previous work controls while the next detail loads or fails", async () => {
    resetProjectWorkMocks();
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      title: "Verify cockpit accessibility",
      assignments: [],
    };
    let rejectSecondDetail: (reason?: unknown) => void = () => {};
    const secondDetailRequest = new Promise<Awaited<ReturnType<typeof getProjectWorkItem>>>(
      (_resolve, reject) => {
        rejectSecondDetail = reject;
      },
    );
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [hecateAssignment] }, secondWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockImplementation((_projectID, workItemID) =>
      workItemID === secondWorkItem.id
        ? secondDetailRequest
        : Promise.resolve({ object: "project_work_item", data: workItem }),
    );
    vi.mocked(getProjectAssignments).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_assignments",
      data: workItemID === secondWorkItem.id ? [] : [hecateAssignment],
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    expect(
      await within(detail).findByRole("article", {
        name: "Build cockpit UI work item",
      }),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("link", {
        name: "Open work item Verify cockpit accessibility",
      }),
    );
    await waitFor(() =>
      expect(getProjectWorkItem).toHaveBeenCalledWith(project.id, secondWorkItem.id),
    );
    expect(
      within(detail).queryByRole("article", {
        name: "Build cockpit UI work item",
      }),
    ).toBeNull();
    expect(within(detail).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(detail).getByText("Loading detail…")).toBeTruthy();

    await act(async () => {
      rejectSecondDetail(new Error("second detail unavailable"));
      await secondDetailRequest.catch(() => undefined);
    });

    await waitFor(() => {
      expect(
        within(detail).queryByRole("article", {
          name: "Build cockpit UI work item",
        }),
      ).toBeNull();
      expect(within(detail).queryByRole("button", { name: "Edit" })).toBeNull();
      expect(within(detail).queryByRole("button", { name: "Delete" })).toBeNull();
      expect(within(detail).getByText("second detail unavailable")).toBeTruthy();
    });
  });

  it("keeps the first work item visible when its overview refresh cannot confirm readiness", async () => {
    resetProjectWorkMocks();
    const createdWorkItem = {
      ...workItem,
      id: "work_new",
      title: "First coordinated work",
      assignments: [],
    };
    const bootstrappedProject: ProjectRecord = {
      ...project,
      context_sources: [
        {
          id: "ctx_agents",
          kind: "workspace_instruction",
          title: "AGENTS.md",
          path: "AGENTS.md",
          enabled: true,
          source_category: "workspace_guidance",
          trust_label: "workspace_guidance",
          created_at: "2026-06-02T09:00:00Z",
          updated_at: "2026-06-02T09:00:00Z",
        },
      ],
    };
    vi.mocked(getProjectActivity).mockResolvedValue({
      object: "project_activity",
      data: emptyActivityData(),
    });
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_work_roles",
      data: [role],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: createdWorkItem,
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [],
    });
    vi.mocked(createProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: createdWorkItem,
    });
    vi.mocked(getProjectSetupReadiness).mockImplementation(async () => {
      if (vi.mocked(createProjectWorkItem).mock.calls.length > 0) {
        throw new Error("Setup status refresh failed.");
      }
      return {
        object: "project_setup_readiness",
        data: projectSetupReadinessData(project.id, {
          show_onboarding: false,
          setup_started: true,
          first_work_ready: true,
          summary: {
            work_item_count: 0,
            role_count: 1,
            skill_count: 0,
            enabled_context_source_count: 1,
            saved_memory_count: 0,
            pending_memory_candidate_count: 0,
            has_purpose: true,
            has_active_root: true,
            missing_defaults: false,
          },
        }),
      };
    });
    window.localStorage.setItem("hecate.project", bootstrappedProject.id);
    render(<ProjectsView />, {
      wrapper: directWrapper({ projects: [bootstrappedProject] }),
    });

    const assistant = await screen.findByRole("region", {
      name: "Project Assistant",
    });
    await userEvent.click(within(assistant).getByRole("button", { name: "Create first work" }));
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: createdWorkItem.title },
    });
    await userEvent.click(screen.getByRole("button", { name: "Create work item" }));

    expect(await screen.findByRole("heading", { name: createdWorkItem.title })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Project onboarding" })).toBeNull();
    expect(screen.getByRole("tablist", { name: "Project workspace views" })).toBeTruthy();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Project coordination status could not be refreshed.",
    );
    expect(screen.getByRole("button", { name: "Refresh project work" })).toBeTruthy();
  });

  it("sends selected project roots when creating work items", async () => {
    resetProjectWorkMocks();
    const rootedProject: ProjectRecord = {
      ...project,
      roots: [
        ...project.roots,
        {
          id: "root_feature",
          path: "/Users/alice/dev/hecate/.worktrees/feature",
          kind: "git_worktree",
          git_branch: "feature/project-roots",
          active: true,
          created_at: "2026-06-01T10:00:00Z",
          updated_at: "2026-06-01T10:00:00Z",
        },
      ],
    };
    window.localStorage.setItem("hecate.project", rootedProject.id);
    const state = createRuntimeConsoleFixture({
      projects: [rootedProject],
      activeProjectID: rootedProject.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Work" }));
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Rooted work" },
    });
    fireEvent.change(screen.getByLabelText("Root"), {
      target: { value: "root_feature" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Create work item" }));

    expect(createProjectWorkItem).toHaveBeenCalledWith(rootedProject.id, {
      title: "Rooted work",
      brief: undefined,
      status: "ready",
      priority: "normal",
      owner_role_id: "software_developer",
      root_id: "root_feature",
    });
  });

  it("edits and deletes work items from the selected detail", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    expect(await within(detail).findByText("Expose project work and native starts.")).toBeTruthy();

    await userEvent.click(within(detail).getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Edited cockpit UI" },
    });
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "review" },
    });
    fireEvent.change(screen.getByLabelText("Priority"), {
      target: { value: "urgent" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save work item" }));

    expect(updateProjectWorkItem).toHaveBeenCalledWith(project.id, workItem.id, {
      title: "Edited cockpit UI",
      brief: "Expose project work and native starts.",
      status: "review",
      priority: "urgent",
      owner_role_id: "software_developer",
      root_id: workItem.root_id,
      reviewer_role_ids: ["reviewer_qa"],
    });

    await userEvent.click(within(detail).getByRole("button", { name: "Delete" }));
    expect(
      screen.getByText(/Linked tasks, runs, chats, workspace files, and git history/i),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Delete work item" }));

    expect(deleteProjectWorkItem).toHaveBeenCalledWith(project.id, workItem.id);
  });

  it("marks a closeout-ready work item done from the selected detail", async () => {
    resetProjectWorkMocks();
    let workClosed = false;
    const completedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      status: "completed",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        run_id: "run_1",
        status: "completed",
      },
      execution: {
        ...hecateAssignment.execution,
        status: "completed",
        task_status: "completed",
        run_status: "completed",
        pending_approval_count: 0,
      },
      completed_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:00:00Z",
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [completedAssignment] }],
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [completedAssignment],
    });
    vi.mocked(getProjectWorkItemReadiness).mockImplementation(async () => ({
      object: "project_work_item_readiness",
      data: workItemReadiness({
        ready: !workClosed,
        status: workClosed ? "done" : "ready",
        title: workClosed ? "Work item is done" : "Ready to mark done",
        detail: workClosed
          ? "This work item has already been marked done by the operator."
          : "Assignments, evidence, handoffs, and review follow-up are clear. The operator can mark this work item done.",
        blockers: [],
        assignment_count: 1,
        completed_assignments: 1,
      }),
    }));
    vi.mocked(updateProjectWorkItem).mockImplementation(async () => {
      workClosed = true;
      return {
        object: "project_work_item",
        data: {
          ...workItem,
          status: "done",
          updated_at: "2026-06-02T12:30:00Z",
        },
      };
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await within(detail).findByText("Ready to mark done");
    await userEvent.click(within(detail).getByRole("button", { name: "Review closeout" }));
    expect(updateProjectWorkItem).not.toHaveBeenCalled();
    await userEvent.click(
      within(screen.getByRole("dialog", { name: "Review closeout" })).getByRole("button", {
        name: "Mark work done",
      }),
    );

    expect(updateProjectWorkItem).toHaveBeenCalledWith(project.id, workItem.id, {
      status: "done",
    });
    expect(await within(detail).findByText("Work closed")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Review closeout" })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute("id", "project-work-follow-through"),
    );
  });

  it("refreshes authoritative readiness when closeout is rejected", async () => {
    resetProjectWorkMocks();
    let closeoutRejected = false;
    const completedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      status: "completed",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        run_id: "run_1",
        status: "completed",
      },
      completed_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:00:00Z",
    };
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [completedAssignment],
    });
    vi.mocked(getProjectWorkItemReadiness).mockImplementation(async () => ({
      object: "project_work_item_readiness",
      data: workItemReadiness(
        closeoutRejected
          ? {
              ready: false,
              status: "blocked",
              title: "Closeout changed",
              detail: "Resolve the remaining handoff before marking this work done.",
              blockers: ["1 handoff still needs a decision"],
              assignment_count: 1,
              completed_assignments: 1,
              pending_handoffs: 1,
              open_handoff_ids: ["handoff_pending"],
            }
          : {
              ready: true,
              status: "ready",
              title: "Ready to mark done",
              blockers: [],
              assignment_count: 1,
              completed_assignments: 1,
            },
      ),
    }));
    vi.mocked(updateProjectWorkItem).mockImplementation(async () => {
      closeoutRejected = true;
      throw new ApiError("Closeout changed before it could be recorded.", 409, "conflict");
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await within(detail).findByText("Ready to mark done");
    await userEvent.click(within(detail).getByRole("button", { name: "Review closeout" }));
    const dialog = screen.getByRole("dialog", { name: "Review closeout" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Mark work done" }));

    expect(await within(dialog).findByText("Closeout changed")).toBeTruthy();
    expect(within(dialog).getByText("1 handoff still needs a decision")).toBeTruthy();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Closeout changed before it could be recorded.",
    );
    expect(getProjectWorkItemReadiness).toHaveBeenCalledTimes(2);
  });

  it("refreshes closeout readiness after resolving the sole pending handoff", async () => {
    resetProjectWorkMocks();
    let handoffPending = true;
    const completedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      status: "completed",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        status: "completed",
      },
      completed_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:00:00Z",
    };
    const pendingHandoff: ProjectHandoffRecord = {
      id: "handoff_pending",
      project_id: project.id,
      work_item_id: workItem.id,
      title: "Release decision",
      summary: "The release needs an operator decision.",
      recommended_next_action: "Accept or dismiss this handoff.",
      status: "pending",
      provenance_kind: "operator",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T11:00:00Z",
      updated_at: "2026-06-02T11:00:00Z",
      status_changed_at: "2026-06-02T11:00:00Z",
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, status: "review", assignments: [completedAssignment] }],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: {
        ...workItem,
        status: "review",
        assignments: [completedAssignment],
      },
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [completedAssignment],
    });
    vi.mocked(getProjectHandoffs).mockImplementation(async () => ({
      object: "project_handoffs",
      data: [{ ...pendingHandoff, status: handoffPending ? "pending" : "accepted" }],
    }));
    vi.mocked(getProjectWorkItemReadiness).mockImplementation(async () => ({
      object: "project_work_item_readiness",
      data: workItemReadiness(
        handoffPending
          ? {
              ready: false,
              status: "blocked",
              title: "Closeout is blocked",
              detail: "Resolve the remaining handoff before marking this work done.",
              blockers: ["1 handoff is pending"],
              open_handoff_ids: [pendingHandoff.id],
              assignment_count: 1,
              completed_assignments: 1,
            }
          : {
              ready: true,
              status: "ready",
              title: "Ready to mark done",
              detail: "Assignments, evidence, handoffs, and review follow-up are clear.",
              blockers: [],
              open_handoff_ids: [],
              assignment_count: 1,
              completed_assignments: 1,
            },
      ),
    }));
    vi.mocked(updateProjectHandoffStatus).mockImplementation(async () => {
      handoffPending = false;
      return {
        object: "project_handoff",
        data: { ...pendingHandoff, status: "accepted" },
      };
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    expect(await within(detail).findByText("Closeout is blocked")).toBeTruthy();
    expect(within(detail).queryByRole("button", { name: "Review closeout" })).toBeNull();
    const readinessCallsBeforeDecision = vi.mocked(getProjectWorkItemReadiness).mock.calls.length;

    await userEvent.click(within(detail).getByRole("button", { name: "Accept" }));

    expect(updateProjectHandoffStatus).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      pendingHandoff.id,
      "accepted",
      pendingHandoff.updated_at,
    );
    expect(await within(detail).findByText("Ready to mark done")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute("id", "project-work-handoff-handoff_pending"),
    );
    expect(within(detail).getByRole("button", { name: "Review closeout" })).toBeEnabled();
    expect(vi.mocked(getProjectWorkItemReadiness).mock.calls.length).toBeGreaterThan(
      readinessCallsBeforeDecision,
    );
  });

  it("reloads authoritative handoff state after a stale status conflict", async () => {
    resetProjectWorkMocks();
    let authoritativeStatus = "pending";
    const pendingHandoff: ProjectHandoffRecord = {
      id: "handoff_conflict",
      project_id: project.id,
      work_item_id: workItem.id,
      title: "Release decision",
      summary: "Another operator may decide this handoff.",
      recommended_next_action: "Review the latest decision.",
      status: "pending",
      provenance_kind: "operator",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T11:00:00Z",
      updated_at: "2026-06-02T11:00:00Z",
      status_changed_at: "2026-06-02T11:00:00Z",
    };
    vi.mocked(getProjectHandoffs).mockImplementation(async () => ({
      object: "project_handoffs",
      data: [{ ...pendingHandoff, status: authoritativeStatus }],
    }));
    vi.mocked(updateProjectHandoffStatus).mockImplementation(async () => {
      authoritativeStatus = "dismissed";
      throw new ApiError("This handoff changed before your decision was saved.", 409, "conflict");
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", { name: "Selected work item" });
    await userEvent.click(await within(detail).findByRole("button", { name: "Accept" }));

    expect(
      await within(detail).findByText("This handoff changed before your decision was saved."),
    ).toBeTruthy();
    const reconciled = within(detail).getByRole("group", {
      name: "Release decision handoff",
    });
    expect(reconciled).toHaveTextContent("Dismissed");
    expect(within(reconciled).queryByRole("button", { name: "Accept" })).toBeNull();
    await waitFor(() => expect(reconciled).toHaveFocus());
    expect(getProjectHandoffs).toHaveBeenCalledTimes(2);
  });

  async function beginStaleHandoffEdit(status: 404 | 409, keepsHandoff: boolean) {
    resetProjectWorkMocks();
    const originalHandoff: ProjectHandoffRecord = {
      id: "handoff_edit_conflict",
      project_id: project.id,
      work_item_id: workItem.id,
      title: "Editorial handoff",
      summary: "Original summary.",
      recommended_next_action: "Review the latest handoff.",
      target_role_id: role.id,
      status: "pending",
      provenance_kind: "operator",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T11:00:00Z",
      updated_at: "2026-06-02T11:00:00Z",
      status_changed_at: "2026-06-02T11:00:00Z",
    };
    let authoritativeHandoff: ProjectHandoffRecord | null = originalHandoff;
    vi.mocked(getProjectHandoffs).mockImplementation(async () => ({
      object: "project_handoffs",
      data: authoritativeHandoff ? [authoritativeHandoff] : [],
    }));
    vi.mocked(updateProjectHandoff).mockImplementationOnce(async () => {
      authoritativeHandoff = keepsHandoff
        ? {
            ...originalHandoff,
            summary: "Another operator updated this summary.",
            updated_at: "2026-06-02T11:05:00Z",
          }
        : null;
      throw new ApiError(
        keepsHandoff
          ? "This handoff changed before your edit was saved."
          : "This handoff no longer exists.",
        status,
        keepsHandoff ? "conflict" : "not_found",
      );
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", { name: "Selected work item" });
    const originalRow = await within(detail).findByRole("group", {
      name: "Editorial handoff handoff",
    });
    await user.click(within(originalRow).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit handoff" });
    await user.clear(within(dialog).getByLabelText("Summary"));
    await user.type(within(dialog).getByLabelText("Summary"), "Operator summary.");
    await user.click(within(dialog).getByRole("button", { name: "Save handoff" }));
    return { detail, originalHandoff, user };
  }

  it("closes a conflicting handoff edit and reopens from the authoritative revision", async () => {
    const { detail, originalHandoff, user } = await beginStaleHandoffEdit(409, true);

    expect(updateProjectHandoff).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      originalHandoff.id,
      { summary: "Operator summary." },
      originalHandoff.updated_at,
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit handoff" })).toBeNull());
    const handoffsRegion = within(detail).getByRole("region", { name: "Handoffs" });
    expect(within(handoffsRegion).getByRole("alert")).toHaveTextContent(
      "This handoff changed before your edit was saved.",
    );
    const reconciledRow = within(detail).getByRole("group", {
      name: "Editorial handoff handoff",
    });
    expect(reconciledRow).toHaveTextContent("Another operator updated this summary.");
    await waitFor(() => expect(reconciledRow).toHaveFocus());
    await user.click(within(reconciledRow).getByRole("button", { name: "Edit" }));
    expect(
      within(await screen.findByRole("dialog", { name: "Edit handoff" })).getByLabelText("Summary"),
    ).toHaveValue("Another operator updated this summary.");
    expect(getProjectHandoffs).toHaveBeenCalledTimes(2);
  });

  it("closes a removed handoff edit and restores work-item focus", async () => {
    const { detail, originalHandoff } = await beginStaleHandoffEdit(404, false);

    expect(updateProjectHandoff).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      originalHandoff.id,
      { summary: "Operator summary." },
      originalHandoff.updated_at,
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit handoff" })).toBeNull());
    const handoffsRegion = within(detail).getByRole("region", { name: "Handoffs" });
    expect(within(handoffsRegion).getByRole("alert")).toHaveTextContent(
      "This handoff no longer exists.",
    );
    expect(within(handoffsRegion).getByText("No structured handoffs recorded yet.")).toBeTruthy();
    const selectedWorkItem = within(detail).getByRole("article", {
      name: "Build cockpit UI work item",
    });
    await waitFor(() => expect(selectedWorkItem).toHaveFocus());
    expect(getProjectHandoffs).toHaveBeenCalledTimes(2);
  });

  it("adds assignments from the selected work item", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole(
      "region",
      { name: "Selected work item" },
      { timeout: 10_000 },
    );
    await userEvent.click(
      await within(detail).findByRole("button", { name: "Add assignment" }, { timeout: 10_000 }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Add assignment",
    });
    fireEvent.change(within(dialog).getByLabelText("Work done by"), {
      target: { value: "external_agent" },
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "Add assignment" }));

    expect(createProjectAssignment).toHaveBeenCalledWith(project.id, workItem.id, {
      role_id: "software_developer",
      driver_kind: "external_agent",
    });
  });

  it("adds a responsibility before explicitly assigning pristine work", async () => {
    resetProjectWorkMocks();
    const pristineWork = {
      ...workItem,
      assignments: [],
      owner_role_id: undefined,
      reviewer_role_ids: [],
    };
    const researcher: ProjectWorkRoleRecord = {
      id: "researcher",
      project_id: project.id,
      name: "Researcher",
      built_in: false,
    };
    const humanAssignment: ProjectAssignmentRecord = {
      id: "asgn_kickoff",
      project_id: project.id,
      work_item_id: workItem.id,
      role_id: researcher.id,
      root_id: workItem.root_id,
      driver_kind: "manual",
      status: "queued",
      created_at: "2026-07-14T00:00:00Z",
      updated_at: "2026-07-14T00:00:00Z",
    };
    let roles: ProjectWorkRoleRecord[] = [];
    let assignments: ProjectAssignmentRecord[] = [];
    vi.mocked(getProjectWorkRoles).mockImplementation(async () => ({
      object: "project_work_roles",
      data: roles,
    }));
    vi.mocked(getProjectWorkItems).mockImplementation(async () => ({
      object: "project_work_items",
      data: [{ ...pristineWork, assignments }],
    }));
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: pristineWork,
    });
    vi.mocked(getProjectAssignments).mockImplementation(async () => ({
      object: "project_assignments",
      data: assignments,
    }));
    vi.mocked(createProjectWorkRole).mockImplementation(async () => {
      roles = [researcher];
      return { object: "project_role", data: researcher };
    });
    vi.mocked(createProjectAssignment).mockImplementation(async () => {
      assignments = [humanAssignment];
      return { object: "project_assignment", data: humanAssignment };
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", { name: "Selected work item" });
    const addResponsibility = await within(detail).findByRole("button", {
      name: "Add responsibility",
    });
    expect(addResponsibility).toHaveClass("btn-primary");
    await userEvent.click(addResponsibility);
    const responsibilityDialog = await screen.findByRole("dialog", {
      name: "Add responsibility",
    });
    expect(
      within(responsibilityDialog)
        .getByText("Instructions & execution defaults")
        .closest("details"),
    ).not.toHaveAttribute("open");
    await userEvent.type(within(responsibilityDialog).getByLabelText("Name"), "Researcher");
    await userEvent.click(
      within(responsibilityDialog).getByRole("button", { name: "Add responsibility" }),
    );

    expect(createProjectWorkRole).toHaveBeenCalledWith(project.id, {
      name: "Researcher",
      description: "",
      instructions: "",
      default_driver_kind: "",
      default_provider: "",
      default_model: "",
      default_agent_profile: "",
      skill_ids: [],
    });
    expect(createProjectAssignment).not.toHaveBeenCalled();
    const assignWork = await within(detail).findByRole("button", { name: "Assign work" });
    await waitFor(() => expect(assignWork).toHaveFocus());
    await userEvent.click(assignWork);
    const assignmentDialog = await screen.findByRole("dialog", { name: "Add assignment" });
    expect(within(assignmentDialog).getByLabelText("Responsibility")).toHaveValue(researcher.id);
    expect(within(assignmentDialog).getByLabelText("Responsibility")).toHaveFocus();
    fireEvent.change(within(assignmentDialog).getByLabelText("Work done by"), {
      target: { value: "manual" },
    });
    await userEvent.click(within(assignmentDialog).getByRole("button", { name: "Add assignment" }));

    expect(createProjectAssignment).toHaveBeenCalledWith(project.id, workItem.id, {
      role_id: researcher.id,
      driver_kind: "manual",
    });
    expect(startProjectAssignment).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute(
        "id",
        `project-work-assignment-${humanAssignment.id}`,
      ),
    );
  });

  it("drafts a guided assignment proposal from a pristine work item", async () => {
    resetProjectWorkMocks();
    const emptyWorkItem = {
      ...workItem,
      reviewer_role_ids: [],
      assignments: [],
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [emptyWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: emptyWorkItem,
    });
    vi.mocked(getProjectAssignments).mockResolvedValueOnce({
      object: "project_assignments",
      data: [],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await within(detail).findByText("Choose who does this work");
    const assistantBeforeProposal = await openProjectAssistant();
    expect(within(detail).getByRole("button", { name: "Assign work" })).toHaveClass("btn-primary");
    expect(
      within(assistantBeforeProposal).getByRole("button", {
        name: "Draft proposal",
      }),
    ).toHaveClass("btn-ghost");
    expect(screen.getByRole("button", { name: "Add" })).toHaveClass("btn-ghost");
    await userEvent.click(within(detail).getByText("More options"));
    await userEvent.click(
      within(detail).getByRole("button", { name: "Draft with Project Assistant" }),
    );

    await waitFor(() =>
      expect(draftProjectAssistant).toHaveBeenCalledWith({
        project_id: project.id,
        work_item_id: workItem.id,
        request: "Queue Software developer for Build cockpit UI",
      }),
    );
    const assistant = await screen.findByRole("region", {
      name: "Project Assistant",
    });
    expect(await within(assistant).findByText("Create assignment")).toBeTruthy();
    expect(within(assistant).getByRole("button", { name: "Apply proposal" })).toHaveClass(
      "btn-primary",
    );
    expect(within(detail).getByRole("button", { name: "Assign work" })).toHaveClass("btn-ghost");
    expect(createProjectAssignment).not.toHaveBeenCalled();
    expect(getProjectAssignmentPreflight).not.toHaveBeenCalled();
    expect(startProjectAssignment).not.toHaveBeenCalled();
  });

  it("drafts a Project Assistant proposal from an operations brief item", async () => {
    resetProjectWorkMocks();
    const emptyWorkItem = {
      ...workItem,
      reviewer_role_ids: [],
      assignments: [],
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [emptyWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: emptyWorkItem,
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [],
    });
    vi.mocked(getProjectOperationsBrief).mockResolvedValue({
      object: "project_operations_brief",
      data: {
        project_id: project.id,
        generated_at: "2026-06-14T00:00:00Z",
        summary: {
          item_count: 1,
          high_count: 0,
          medium_count: 1,
          low_count: 0,
          pending_memory_candidate_count: 0,
          pending_handoff_count: 0,
        },
        items: [
          {
            id: "prepare_first_assignment:proj_1:work_1",
            kind: "prepare_first_assignment",
            priority: "medium",
            title: "Prepare first assignment: Build cockpit UI",
            detail: "This work item has no queued or running assignments yet.",
            action_label: "Draft assignment",
            target: {
              surface: "work",
              project_id: project.id,
              work_item_id: workItem.id,
            },
            action: {
              type: "draft_project_proposal",
              project_id: project.id,
              work_item_id: workItem.id,
              request: "Queue an assignment for Build cockpit UI",
            },
            updated_at: "2026-06-14T00:00:00Z",
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Overview/);
    const operations = await screen.findByRole("region", {
      name: "Project operations",
    });
    await userEvent.click(within(operations).getByRole("button", { name: /Draft assignment/ }));

    await waitFor(() =>
      expect(draftProjectAssistant).toHaveBeenCalledWith({
        project_id: project.id,
        work_item_id: workItem.id,
        request: "Queue an assignment for Build cockpit UI",
      }),
    );
    expect(createProjectAssignment).not.toHaveBeenCalled();
    expect(startProjectAssignment).not.toHaveBeenCalled();
  });

  it("opens a linked task from an operations brief action", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectOperationsBrief).mockResolvedValue({
      object: "project_operations_brief",
      data: {
        project_id: project.id,
        generated_at: "2026-06-14T00:00:00Z",
        summary: {
          item_count: 1,
          high_count: 1,
          medium_count: 0,
          low_count: 0,
          pending_memory_candidate_count: 0,
          pending_handoff_count: 0,
        },
        items: [
          {
            id: "open_task:task_2",
            kind: "blocked_assignment",
            priority: "high",
            title: "Resolve blocked task",
            detail: "Inspect the linked task and approval state.",
            action_label: "Open task",
            target: { surface: "work", project_id: project.id },
            action: {
              type: "open_task",
              project_id: project.id,
              task_id: "task_2",
              run_id: "run_2",
            },
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const onOpenTask = vi.fn();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects onOpenTask={onOpenTask} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Overview/);
    const operations = await screen.findByRole("region", {
      name: "Project operations",
    });
    await user.click(within(operations).getByRole("button", { name: /Open task:/ }));

    expect(onOpenTask).toHaveBeenCalledWith("task_2", "run_2");
  });

  it("opens a work activity bucket from an operations brief action", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectOperationsBrief).mockResolvedValue({
      object: "project_operations_brief",
      data: {
        project_id: project.id,
        generated_at: "2026-06-14T00:00:00Z",
        summary: {
          item_count: 1,
          high_count: 1,
          medium_count: 0,
          low_count: 0,
          pending_memory_candidate_count: 0,
          pending_handoff_count: 0,
        },
        items: [
          {
            id: "open_blocked_activity",
            kind: "blocked_assignment",
            priority: "high",
            title: "Review blocked work",
            detail: "One assignment needs operator attention.",
            action_label: "View blocked",
            target: {
              surface: "work",
              project_id: project.id,
              activity_bucket: "blocked",
            },
            action: {
              type: "open_activity_bucket",
              project_id: project.id,
              activity_bucket: "blocked",
            },
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Overview/);
    const operations = await screen.findByRole("region", {
      name: "Project operations",
    });
    await user.click(within(operations).getByRole("button", { name: /View blocked:/ }));

    expect(screen.getByRole("tab", { name: /Work/ })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Show blocked assignments" })).toHaveClass(
      "btn-primary",
    );
  });

  it("opens assignment preflight from an operations brief item without starting it", async () => {
    resetProjectWorkMocks();
    const queuedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      status: "queued",
      execution: undefined,
      execution_ref: undefined,
      started_at: undefined,
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [queuedAssignment] }],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: { ...workItem, assignments: [queuedAssignment] },
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [queuedAssignment],
    });
    vi.mocked(getProjectOperationsBrief).mockResolvedValue({
      object: "project_operations_brief",
      data: {
        project_id: project.id,
        generated_at: "2026-06-14T00:00:00Z",
        summary: {
          item_count: 1,
          high_count: 1,
          medium_count: 0,
          low_count: 0,
          pending_memory_candidate_count: 0,
          pending_handoff_count: 0,
        },
        items: [
          {
            id: "start_queued_assignment:proj_1:asgn_1",
            kind: "start_queued_assignment",
            priority: "high",
            title: "Review queued assignment: Build cockpit UI",
            detail: "Review launch details before starting this assignment.",
            action_label: "Review start",
            status: "not_started",
            target: {
              surface: "work",
              project_id: project.id,
              work_item_id: workItem.id,
              assignment_id: queuedAssignment.id,
              activity_bucket: "blocked",
            },
            action: {
              type: "open_assignment_preflight",
              project_id: project.id,
              work_item_id: workItem.id,
              assignment_id: queuedAssignment.id,
              activity_bucket: "blocked",
            },
            updated_at: "2026-06-14T00:00:00Z",
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Overview/);
    const operations = await screen.findByRole("region", {
      name: "Project operations",
    });
    await userEvent.click(within(operations).getByRole("button", { name: /Review start/ }));

    expect(getProjectAssignmentPreflight).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      queuedAssignment.id,
    );
    const preflight = await screen.findByRole("dialog", {
      name: "Assignment asgn_1 launch details",
    });
    expect(within(preflight).getByText("Launch details")).toBeTruthy();
    expect(startProjectAssignment).not.toHaveBeenCalled();
    await userEvent.click(within(preflight).getByRole("button", { name: "Start assignment" }));

    expect(startProjectAssignment).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      queuedAssignment.id,
      "hecate_task",
      undefined,
    );
  });

  it("retains a routed assignment preflight while its target work item loads", async () => {
    resetProjectWorkMocks();
    const targetWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      title: "Verify routed launch",
    };
    const targetAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_2",
      work_item_id: targetWorkItem.id,
      status: "queued",
      execution: undefined,
      execution_ref: undefined,
      started_at: undefined,
    };
    let resolveTargetDetail: (
      value: Awaited<ReturnType<typeof getProjectWorkItem>>,
    ) => void = () => {};
    const targetDetailRequest = new Promise<Awaited<ReturnType<typeof getProjectWorkItem>>>(
      (resolve) => {
        resolveTargetDetail = resolve;
      },
    );
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [
        { ...workItem, assignments: [hecateAssignment] },
        { ...targetWorkItem, assignments: [targetAssignment] },
      ],
    });
    vi.mocked(getProjectWorkItem).mockImplementation((_projectID, workItemID) =>
      workItemID === targetWorkItem.id
        ? targetDetailRequest
        : Promise.resolve({ object: "project_work_item", data: workItem }),
    );
    vi.mocked(getProjectAssignments).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_assignments",
      data: workItemID === targetWorkItem.id ? [targetAssignment] : [hecateAssignment],
    }));
    vi.mocked(getProjectAssignmentLaunchReadiness).mockResolvedValue({
      object: "project_assignment_launch_readiness",
      data: assignmentLaunchReadiness({
        work_item_id: targetWorkItem.id,
        assignment_id: targetAssignment.id,
      }),
    });
    vi.mocked(getProjectOperationsBrief).mockResolvedValue({
      object: "project_operations_brief",
      data: {
        project_id: project.id,
        generated_at: "2026-06-14T00:00:00Z",
        summary: {
          item_count: 1,
          high_count: 1,
          medium_count: 0,
          low_count: 0,
          pending_memory_candidate_count: 0,
          pending_handoff_count: 0,
        },
        items: [
          {
            id: "start_queued_assignment:proj_1:asgn_2",
            kind: "start_queued_assignment",
            priority: "high",
            title: "Review queued assignment: Verify routed launch",
            detail: "Review the launch packet before starting.",
            action_label: "Review start",
            target: {
              surface: "work",
              project_id: project.id,
              work_item_id: targetWorkItem.id,
              assignment_id: targetAssignment.id,
            },
            action: {
              type: "open_assignment_preflight",
              project_id: project.id,
              work_item_id: targetWorkItem.id,
              assignment_id: targetAssignment.id,
            },
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Overview/);
    const operations = await screen.findByRole("region", {
      name: "Project operations",
    });
    await user.click(within(operations).getByRole("button", { name: /Review start:/ }));

    expect(screen.getByRole("tab", { name: /Work/ })).toHaveFocus();
    expect(getProjectAssignmentPreflight).not.toHaveBeenCalledWith(
      project.id,
      targetWorkItem.id,
      targetAssignment.id,
    );

    await act(async () => {
      resolveTargetDetail({
        object: "project_work_item",
        data: targetWorkItem,
      });
      await targetDetailRequest;
    });

    expect(getProjectAssignmentPreflight).toHaveBeenCalledWith(
      project.id,
      targetWorkItem.id,
      targetAssignment.id,
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Assignment asgn_2 launch details",
      }),
    ).toBeTruthy();
    expect(startProjectAssignment).not.toHaveBeenCalled();
  });

  it("opens selected work follow-through from an operations brief item without mutating work", async () => {
    resetProjectWorkMocks();
    const reviewWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_review_followup",
      title: "Review requested changes",
      brief: "Follow up on review findings.",
      status: "review",
      assignments: [],
    };
    const reviewArtifact = {
      id: "artifact_review",
      project_id: project.id,
      work_item_id: reviewWorkItem.id,
      kind: "review",
      title: "Architecture review",
      body: "Changes requested before closeout.",
      review_verdict: "changes_requested",
      review_follow_up_required: true,
      created_at: "2026-06-14T00:00:00Z",
      updated_at: "2026-06-14T00:00:00Z",
    };
    let resolveTargetDetail: (
      value: Awaited<ReturnType<typeof getProjectWorkItem>>,
    ) => void = () => {};
    const targetDetailRequest = new Promise<Awaited<ReturnType<typeof getProjectWorkItem>>>(
      (resolve) => {
        resolveTargetDetail = resolve;
      },
    );
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [workItem, reviewWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockImplementation((_projectID, workItemID) =>
      workItemID === reviewWorkItem.id
        ? targetDetailRequest
        : Promise.resolve({ object: "project_work_item", data: workItem }),
    );
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [],
    });
    vi.mocked(getProjectCollaborationArtifacts).mockImplementation(
      async (_projectID, workItemID) => ({
        object: "project_collaboration_artifacts",
        data: workItemID === reviewWorkItem.id ? [reviewArtifact] : [],
      }),
    );
    vi.mocked(getProjectWorkItemReadiness).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item_readiness",
      data: workItemReadiness(
        workItemID === reviewWorkItem.id
          ? {
              work_item_id: reviewWorkItem.id,
              ready: false,
              status: "blocked",
              review_follow_up_count: 1,
              review_follow_up_artifact_ids: [reviewArtifact.id],
              review_follow_ups: [
                {
                  artifact_id: reviewArtifact.id,
                  title: reviewArtifact.title,
                  status: "needs_path",
                },
              ],
            }
          : {},
      ),
    }));
    vi.mocked(getProjectOperationsBrief).mockResolvedValue({
      object: "project_operations_brief",
      data: {
        project_id: project.id,
        generated_at: "2026-06-14T00:00:00Z",
        summary: {
          item_count: 1,
          high_count: 0,
          medium_count: 1,
          low_count: 0,
          pending_memory_candidate_count: 0,
          pending_handoff_count: 0,
        },
        items: [
          {
            id: "review_follow_up:proj_1:artifact_review",
            kind: "review_follow_up",
            priority: "medium",
            title: "Review follow-up: Review requested changes",
            detail: "Review artifact Architecture review needs a follow-up path before closeout.",
            action_label: "Open review",
            status: "awaiting_approval",
            target: {
              surface: "work",
              project_id: project.id,
              work_item_id: reviewWorkItem.id,
              artifact_id: reviewArtifact.id,
            },
            action: {
              type: "open_work_item",
              project_id: project.id,
              work_item_id: reviewWorkItem.id,
              artifact_id: reviewArtifact.id,
            },
            metadata: {
              artifact_id: "artifact_review",
              review_verdict: "changes_requested",
            },
            updated_at: "2026-06-14T00:00:00Z",
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Overview/);
    const operations = await screen.findByRole("region", {
      name: "Project operations",
    });
    await userEvent.click(within(operations).getByRole("button", { name: /Open review/ }));

    await waitFor(() =>
      expect(getProjectWorkItem).toHaveBeenCalledWith(project.id, reviewWorkItem.id),
    );
    expect(document.activeElement).not.toHaveAttribute(
      "id",
      "project-work-artifact-artifact_review",
    );
    await act(async () => {
      resolveTargetDetail({
        object: "project_work_item",
        data: reviewWorkItem,
      });
      await targetDetailRequest;
    });
    expect(
      await screen.findByRole("article", {
        name: "Review requested changes work item",
      }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute("id", "project-work-artifact-artifact_review"),
    );
    expect(draftProjectAssistant).not.toHaveBeenCalled();
    expect(createProjectHandoff).not.toHaveBeenCalled();
    expect(createProjectAssignment).not.toHaveBeenCalled();
    expect(startProjectAssignment).not.toHaveBeenCalled();
  });

  it("opens missing-evidence follow-through with the exact assignment selected", async () => {
    resetProjectWorkMocks();
    const decoyAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "assignment_decoy",
      status: "completed",
      execution: undefined,
      execution_ref: { kind: "none", status: "completed" },
    };
    const targetAssignment: ProjectAssignmentRecord = {
      ...decoyAssignment,
      id: "assignment_target",
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [
        {
          ...workItem,
          status: "review",
          assignments: [decoyAssignment, targetAssignment],
        },
      ],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: {
        ...workItem,
        status: "review",
        assignments: [decoyAssignment, targetAssignment],
      },
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [decoyAssignment, targetAssignment],
    });
    vi.mocked(getProjectWorkItemReadiness).mockResolvedValue({
      object: "project_work_item_readiness",
      data: workItemReadiness({
        ready: false,
        status: "blocked",
        assignment_count: 2,
        completed_assignments: 2,
        missing_evidence_assignment_ids: [decoyAssignment.id, targetAssignment.id],
      }),
    });
    vi.mocked(getProjectOperationsBrief).mockResolvedValue({
      object: "project_operations_brief",
      data: {
        project_id: project.id,
        generated_at: "2026-06-14T00:00:00Z",
        summary: {
          item_count: 2,
          high_count: 0,
          medium_count: 0,
          low_count: 2,
          pending_memory_candidate_count: 0,
          pending_handoff_count: 0,
        },
        items: [
          {
            id: `record_completion_evidence:${project.id}:${decoyAssignment.id}`,
            kind: "record_completion_evidence",
            priority: "low",
            title: "Record completion evidence: Decoy assignment",
            detail: "The earlier assignment also needs evidence.",
            action_label: "Open work",
            target: {
              surface: "work",
              project_id: project.id,
              work_item_id: workItem.id,
              assignment_id: decoyAssignment.id,
            },
            action: {
              type: "open_work_item",
              project_id: project.id,
              work_item_id: workItem.id,
              assignment_id: decoyAssignment.id,
            },
          },
          {
            id: `record_completion_evidence:${project.id}:${targetAssignment.id}`,
            kind: "record_completion_evidence",
            priority: "low",
            title: "Record completion evidence: Build cockpit UI",
            detail: "Completed assignments should leave reviewable evidence before work is closed.",
            action_label: "Open work",
            target: {
              surface: "work",
              project_id: project.id,
              work_item_id: workItem.id,
              assignment_id: targetAssignment.id,
            },
            action: {
              type: "open_work_item",
              project_id: project.id,
              work_item_id: workItem.id,
              assignment_id: targetAssignment.id,
            },
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Overview/);
    const operations = await screen.findByRole("region", {
      name: "Project operations",
    });
    await userEvent.click(
      within(operations).getByRole("button", {
        name: "Open work: Record completion evidence: Build cockpit UI",
      }),
    );
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute(
        "id",
        "project-work-assignment-assignment_target",
      ),
    );
    expect(within(detail).getByText("Record completion evidence: Build cockpit UI")).toBeTruthy();
    const workActivity = screen.getByRole("region", { name: "Work activity" });
    const assistantPanel = screen.getByRole("region", {
      name: "Project Assistant",
    });
    expect(within(workActivity).getByRole("button", { name: /^Work$/ })).toHaveClass("btn-ghost");
    expect(within(assistantPanel).getByRole("button", { name: "Draft proposal" })).toHaveClass(
      "btn-ghost",
    );
    expect(detail.querySelectorAll("button.btn-primary")).toHaveLength(1);

    await userEvent.click(within(detail).getByRole("button", { name: "Record evidence" }));
    let dialog = await screen.findByRole("dialog", { name: "Record evidence" });
    expect(within(dialog).getByLabelText("Assignment")).toHaveValue(targetAssignment.id);
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    await userEvent.click(within(detail).getByRole("button", { name: "Add evidence" }));
    dialog = await screen.findByRole("dialog", { name: "Record evidence" });
    expect(within(dialog).getByLabelText("Assignment")).toHaveValue("");
  });

  it("recovers visibly when an operation points to a record missing from selected work", async () => {
    resetProjectWorkMocks();
    const decoyAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "assignment_decoy",
      status: "completed",
      execution: undefined,
      execution_ref: { kind: "none", status: "completed" },
    };
    const removedAssignmentID = "assignment_removed";
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, status: "review", assignments: [decoyAssignment] }],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: { ...workItem, status: "review", assignments: [decoyAssignment] },
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [decoyAssignment],
    });
    vi.mocked(getProjectWorkItemReadiness).mockResolvedValue({
      object: "project_work_item_readiness",
      data: workItemReadiness({
        ready: false,
        status: "blocked",
        assignment_count: 1,
        completed_assignments: 1,
        missing_evidence_assignment_ids: [removedAssignmentID],
      }),
    });
    vi.mocked(getProjectOperationsBrief).mockResolvedValue({
      object: "project_operations_brief",
      data: {
        project_id: project.id,
        generated_at: "2026-06-14T00:00:00Z",
        summary: {
          item_count: 1,
          high_count: 0,
          medium_count: 0,
          low_count: 1,
          pending_memory_candidate_count: 0,
          pending_handoff_count: 0,
        },
        items: [
          {
            id: `record_completion_evidence:${project.id}:${removedAssignmentID}`,
            kind: "record_completion_evidence",
            priority: "low",
            title: "Record completion evidence: Build cockpit UI",
            detail: "The completed assignment needs reviewable evidence.",
            action_label: "Open work",
            target: {
              surface: "work",
              project_id: project.id,
              work_item_id: workItem.id,
              assignment_id: removedAssignmentID,
            },
            action: {
              type: "open_work_item",
              project_id: project.id,
              work_item_id: workItem.id,
              assignment_id: removedAssignmentID,
            },
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await openProjectWorkspaceTab(/Overview/);
    const operations = await screen.findByRole("region", {
      name: "Project operations",
    });
    await userEvent.click(within(operations).getByRole("button", { name: /Open work/ }));

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    expect(
      await within(detail).findByText(
        "The requested record is no longer available. Showing the selected work item instead.",
      ),
    ).toBeTruthy();
    expect(document.activeElement).toHaveAttribute("id", `project-work-item-${workItem.id}`);
    expect(document.activeElement).not.toHaveAttribute(
      "id",
      `project-work-assignment-${decoyAssignment.id}`,
    );
    expect(within(detail).queryByRole("button", { name: "Record evidence" })).toBeNull();
    expect(within(detail).getByRole("button", { name: "Refresh work" })).toHaveClass("btn-primary");
  });

  it("sends selected project roots when creating assignments", async () => {
    resetProjectWorkMocks();
    const rootedProject: ProjectRecord = {
      ...project,
      roots: [
        ...project.roots,
        {
          id: "root_feature",
          path: "/Users/alice/dev/hecate/.worktrees/feature",
          kind: "git_worktree",
          git_branch: "feature/project-roots",
          active: true,
          created_at: "2026-06-01T10:00:00Z",
          updated_at: "2026-06-01T10:00:00Z",
        },
      ],
    };
    window.localStorage.setItem("hecate.project", rootedProject.id);
    const state = createRuntimeConsoleFixture({
      projects: [rootedProject],
      activeProjectID: rootedProject.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Add assignment" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Add assignment",
    });
    fireEvent.change(screen.getByLabelText("Workspace (optional)"), {
      target: { value: "root_feature" },
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "Add assignment" }));

    expect(createProjectAssignment).toHaveBeenCalledWith(rootedProject.id, workItem.id, {
      role_id: "software_developer",
      driver_kind: "hecate_task",
      root_id: "root_feature",
    });
  });

  it("accepts handoffs atomically without starting the returned assignment", async () => {
    resetProjectWorkMocks();
    const qaRole: ProjectWorkRoleRecord = {
      id: "reviewer_qa",
      project_id: project.id,
      name: "QA reviewer",
      default_driver_kind: "external_agent",
      default_provider: "anthropic",
      default_model: "claude-sonnet-4",
      default_agent_profile: "qa_external",
      built_in: false,
    };
    const followUpWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_followup",
      title: "Review cockpit behavior",
      assignments: [],
    };
    let sourceHandoff: ProjectHandoffRecord = {
      id: "handoff_1",
      project_id: project.id,
      work_item_id: workItem.id,
      source_assignment_id: "asgn_1",
      source_run_id: "run_1",
      source_chat_session_id: "chat_1",
      source_message_id: "msg_1",
      title: "QA handoff",
      summary: "Ready for review.",
      recommended_next_action: "Create a QA assignment.",
      target_role_id: "reviewer_qa",
      target_work_item_id: followUpWorkItem.id,
      context_refs: ["ctx_1"],
      status: "pending",
      provenance_kind: "agent_draft",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:00:00Z",
      status_changed_at: "2026-06-02T12:00:00Z",
    };
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_roles",
      data: [role, qaRole],
    });
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [workItem, followUpWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item",
      data: workItemID === followUpWorkItem.id ? followUpWorkItem : workItem,
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_assignments",
      data: workItemID === followUpWorkItem.id ? [] : [hecateAssignment],
    }));
    vi.mocked(getProjectHandoffs).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_handoffs",
      data: workItemID === workItem.id ? [sourceHandoff] : [],
    }));
    let resolveAccept: (
      value: Awaited<ReturnType<typeof acceptProjectHandoffWithFollowUp>>,
    ) => void = () => {};
    const acceptRequest = new Promise<Awaited<ReturnType<typeof acceptProjectHandoffWithFollowUp>>>(
      (resolve) => {
        resolveAccept = resolve;
      },
    );
    vi.mocked(acceptProjectHandoffWithFollowUp).mockReturnValueOnce(acceptRequest);
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await waitFor(() => {
      expect(within(detail).getAllByText("QA handoff").length).toBeGreaterThan(0);
    });
    const sourceEvidence = within(detail).getByRole("group", {
      name: "Source evidence",
    });
    expect(within(sourceEvidence).getByText("assignment asgn_1")).toBeTruthy();
    expect(within(sourceEvidence).getByText("chat chat_1")).toBeTruthy();
    expect(within(sourceEvidence).getByText("context ctx_1")).toBeTruthy();
    await user.click(
      within(detail).getByRole("button", {
        name: "Accept and create follow-up",
      }),
    );

    await waitFor(() => {
      expect(acceptProjectHandoffWithFollowUp).toHaveBeenCalledWith(
        project.id,
        workItem.id,
        sourceHandoff.id,
        {
          expected_updated_at: "2026-06-02T12:00:00Z",
          idempotency_key: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
          ),
          intent: "accept_and_ensure_follow_up",
        },
      );
    });
    await user.click(
      screen.getByRole("link", {
        name: "Open work item Review cockpit behavior",
      }),
    );
    await screen.findByRole("article", {
      name: "Review cockpit behavior work item",
    });
    await user.click(screen.getByRole("link", { name: "Open work item Build cockpit UI" }));
    await screen.findByRole("article", { name: "Build cockpit UI work item" });
    const returnedHandoff = screen.getByRole("group", { name: "QA handoff handoff" });
    expect(returnedHandoff).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status", { name: "Handoff update status" })).toHaveTextContent(
      "Updating handoff…",
    );
    expect(
      within(returnedHandoff).getByRole("button", { name: "Accept and create follow-up" }),
    ).toBeDisabled();
    expect(acceptProjectHandoffWithFollowUp).toHaveBeenCalledTimes(1);

    await act(async () => {
      sourceHandoff = {
        ...sourceHandoff,
        target_assignment_id: "asgn_new",
        status: "accepted",
        updated_at: "2026-06-02T12:10:00Z",
        status_changed_at: "2026-06-02T12:10:00Z",
      };
      resolveAccept({
        object: "project_handoff_follow_up",
        data: {
          handoff: sourceHandoff,
          assignment: {
            ...hecateAssignment,
            id: "asgn_new",
            work_item_id: followUpWorkItem.id,
            role_id: "reviewer_qa",
            driver_kind: "external_agent",
            status: "queued",
          },
          outcome: "created",
          replayed: false,
        },
      });
      await acceptRequest;
    });

    await waitFor(() => {
      expect(returnedHandoff).toHaveTextContent("Accepted");
      expect(returnedHandoff).not.toHaveAttribute("aria-busy");
      expect(returnedHandoff).toHaveFocus();
    });
    expect(acceptProjectHandoffWithFollowUp).toHaveBeenCalledTimes(1);
    expect(createProjectAssignment).not.toHaveBeenCalled();
    expect(updateProjectHandoff).not.toHaveBeenCalled();
    expect(startProjectAssignment).not.toHaveBeenCalled();
  });

  it("reuses the atomic handoff idempotency key after a transport failure", async () => {
    resetProjectWorkMocks();
    const pendingHandoff: ProjectHandoffRecord = {
      id: "handoff_retry",
      project_id: project.id,
      work_item_id: workItem.id,
      title: "Retry-safe handoff",
      summary: "Ready for a follow-up.",
      recommended_next_action: "Create the implementation follow-up.",
      target_role_id: role.id,
      status: "pending",
      provenance_kind: "operator",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:00:00Z",
      status_changed_at: "2026-06-02T12:00:00Z",
    };
    vi.mocked(getProjectHandoffs).mockResolvedValue({
      object: "project_handoffs",
      data: [pendingHandoff],
    });
    vi.mocked(acceptProjectHandoffWithFollowUp)
      .mockRejectedValueOnce(new Error("Connection interrupted."))
      .mockResolvedValueOnce({
        object: "project_handoff_follow_up",
        data: {
          handoff: {
            ...pendingHandoff,
            target_assignment_id: "asgn_retry",
            status: "accepted",
            updated_at: "2026-06-02T12:05:00Z",
            status_changed_at: "2026-06-02T12:05:00Z",
          },
          assignment: {
            ...hecateAssignment,
            id: "asgn_retry",
            execution: undefined,
            status: "queued",
          },
          outcome: "created",
          replayed: true,
        },
      });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", { name: "Selected work item" });
    const accept = await within(detail).findByRole("button", {
      name: "Accept and create follow-up",
    });
    await user.click(accept);
    expect(await within(detail).findByText("Connection interrupted.")).toBeTruthy();
    await waitFor(() => expect(accept).toBeEnabled());

    const firstPayload = vi.mocked(acceptProjectHandoffWithFollowUp).mock.calls[0]?.[3];
    await user.click(accept);
    await waitFor(() => expect(acceptProjectHandoffWithFollowUp).toHaveBeenCalledTimes(2));
    const secondPayload = vi.mocked(acceptProjectHandoffWithFollowUp).mock.calls[1]?.[3];

    expect(firstPayload?.idempotency_key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(secondPayload?.idempotency_key).toBe(firstPayload?.idempotency_key);
    expect(startProjectAssignment).not.toHaveBeenCalled();
  });

  it("keeps an atomic handoff failure with its work item across navigation", async () => {
    resetProjectWorkMocks();
    const otherWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_other",
      title: "Review cockpit behavior",
    };
    let sourceHandoff: ProjectHandoffRecord = {
      id: "handoff_navigation_failure",
      project_id: project.id,
      work_item_id: workItem.id,
      title: "Retry-safe navigation handoff",
      summary: "Ready for a follow-up.",
      recommended_next_action: "Create the implementation follow-up.",
      target_role_id: role.id,
      status: "pending",
      provenance_kind: "operator",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:00:00Z",
      status_changed_at: "2026-06-02T12:00:00Z",
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [workItem, otherWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item",
      data: workItemID === otherWorkItem.id ? otherWorkItem : workItem,
    }));
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [],
    });
    vi.mocked(getProjectHandoffs).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_handoffs",
      data: workItemID === workItem.id ? [sourceHandoff] : [],
    }));
    let rejectAccept: (reason: Error) => void = () => {};
    const acceptRequest = new Promise<Awaited<ReturnType<typeof acceptProjectHandoffWithFollowUp>>>(
      (_resolve, reject) => {
        rejectAccept = reject;
      },
    );
    vi.mocked(acceptProjectHandoffWithFollowUp)
      .mockReturnValueOnce(acceptRequest)
      .mockImplementationOnce(async () => {
        sourceHandoff = {
          ...sourceHandoff,
          target_assignment_id: "asgn_navigation_retry",
          status: "accepted",
          updated_at: "2026-06-02T12:05:00Z",
          status_changed_at: "2026-06-02T12:05:00Z",
        };
        return {
          object: "project_handoff_follow_up",
          data: {
            handoff: sourceHandoff,
            assignment: {
              ...hecateAssignment,
              id: "asgn_navigation_retry",
              execution: undefined,
              status: "queued",
            },
            outcome: "created",
            replayed: true,
          },
        };
      });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", { name: "Selected work item" });
    await user.click(
      await within(detail).findByRole("button", { name: "Accept and create follow-up" }),
    );
    const firstPayload = vi.mocked(acceptProjectHandoffWithFollowUp).mock.calls[0]?.[3];
    await user.click(screen.getByRole("link", { name: "Open work item Review cockpit behavior" }));
    await screen.findByRole("article", { name: "Review cockpit behavior work item" });

    await act(async () => {
      rejectAccept(new Error("Connection interrupted."));
      await acceptRequest.catch(() => undefined);
    });

    await user.click(screen.getByRole("link", { name: "Open work item Build cockpit UI" }));
    await screen.findByRole("article", { name: "Build cockpit UI work item" });
    const handoffsRegion = await within(detail).findByRole("region", { name: "Handoffs" });
    expect(within(handoffsRegion).getByRole("alert")).toHaveTextContent("Connection interrupted.");
    const retry = within(handoffsRegion).getByRole("button", {
      name: "Accept and create follow-up",
    });
    expect(retry).toBeEnabled();

    await user.click(retry);
    await waitFor(() => expect(acceptProjectHandoffWithFollowUp).toHaveBeenCalledTimes(2));
    const secondPayload = vi.mocked(acceptProjectHandoffWithFollowUp).mock.calls[1]?.[3];
    expect(secondPayload?.idempotency_key).toBe(firstPayload?.idempotency_key);
    await waitFor(() =>
      expect(
        within(detail).getByRole("group", { name: "Retry-safe navigation handoff handoff" }),
      ).toHaveTextContent("Accepted"),
    );
    expect(within(handoffsRegion).queryByRole("alert")).toBeNull();
    expect(startProjectAssignment).not.toHaveBeenCalled();
  });

  it("keeps atomic handoff errors visible and restores work-item focus after a 404", async () => {
    resetProjectWorkMocks();
    const pendingHandoff: ProjectHandoffRecord = {
      id: "handoff_removed",
      project_id: project.id,
      work_item_id: workItem.id,
      title: "Removed handoff",
      summary: "Another operator may remove this handoff.",
      recommended_next_action: "Create the implementation follow-up.",
      target_role_id: role.id,
      status: "pending",
      provenance_kind: "operator",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:00:00Z",
      status_changed_at: "2026-06-02T12:00:00Z",
    };
    let handoffExists = true;
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [] }],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: { ...workItem, assignments: [] },
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [],
    });
    vi.mocked(getProjectHandoffs).mockImplementation(async () => ({
      object: "project_handoffs",
      data: handoffExists ? [pendingHandoff] : [],
    }));
    vi.mocked(acceptProjectHandoffWithFollowUp).mockImplementationOnce(async () => {
      handoffExists = false;
      throw new ApiError("This handoff no longer exists.", 404, "not_found");
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", { name: "Selected work item" });
    await userEvent.click(
      await within(detail).findByRole("button", { name: "Accept and create follow-up" }),
    );

    const handoffsRegion = await within(detail).findByRole("region", { name: "Handoffs" });
    expect(within(handoffsRegion).getByRole("alert")).toHaveTextContent(
      "This handoff no longer exists.",
    );
    expect(within(handoffsRegion).getByText("No structured handoffs recorded yet.")).toBeTruthy();
    const selectedWorkItem = within(detail).getByRole("article", {
      name: "Build cockpit UI work item",
    });
    await waitFor(() => expect(selectedWorkItem).toHaveFocus());
    expect(getProjectHandoffs).toHaveBeenCalledTimes(2);
  });

  it("opens a handoff target on the canonical assignment launch surface", async () => {
    resetProjectWorkMocks();
    const targetAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_review",
      status: "queued",
      execution_ref: undefined,
      execution: undefined,
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [targetAssignment] }],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: { ...workItem, assignments: [targetAssignment] },
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [targetAssignment],
    });
    vi.mocked(getProjectHandoffs).mockResolvedValue({
      object: "project_handoffs",
      data: [
        {
          id: "handoff_1",
          project_id: project.id,
          work_item_id: workItem.id,
          source_assignment_id: "asgn_1",
          title: "Review handoff",
          summary: "Ready for review.",
          recommended_next_action: "Start the linked review assignment.",
          target_role_id: role.id,
          target_assignment_id: targetAssignment.id,
          status: "pending",
          provenance_kind: "operator",
          trust_label: "operator_reviewed",
          created_at: "2026-06-02T12:00:00Z",
          updated_at: "2026-06-02T12:00:00Z",
          status_changed_at: "2026-06-02T12:00:00Z",
        },
      ],
    });
    vi.mocked(getProjectAssignmentPreflight).mockResolvedValue({
      object: "context_packet",
      data: {
        id: "ctx_review_preflight",
        execution_mode: "hecate_task",
        provider: "ollama",
        model: "qwen2.5-coder",
        execution_profile: "implementation",
        workspace: "/tmp/hecate-project",
        refs: {
          project_id: project.id,
          work_item_id: workItem.id,
          assignment_id: targetAssignment.id,
          role_id: role.id,
        },
        items: [
          {
            section: "runtime",
            kind: "launch_preflight",
            trust_level: "runtime_state",
            origin: "project_assignment.preflight",
            title: "Launch details",
            body: "Preview only.\nTask: created on start\nRun: created on start",
            included: false,
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await waitFor(() => {
      expect(within(detail).getAllByText("Review handoff").length).toBeGreaterThan(0);
    });
    await userEvent.click(within(detail).getByRole("button", { name: "Open linked assignment" }));
    expect(document.activeElement).toBe(
      within(detail).getByRole("article", {
        name: `Software developer assignment execution ${targetAssignment.id}`,
      }),
    );
    expect(within(detail).queryByRole("button", { name: "Start from handoff" })).toBeNull();
    await userEvent.click(within(detail).getByRole("button", { name: "Review & start" }));

    expect(getProjectAssignmentPreflight).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      targetAssignment.id,
    );
    expect(startProjectAssignment).not.toHaveBeenCalled();
    const preflight = await screen.findByRole("dialog", {
      name: "Assignment asgn_review launch details",
    });
    expect(within(preflight).getByText("Launch details")).toBeTruthy();
    await userEvent.click(within(preflight).getByRole("button", { name: "Start assignment" }));

    expect(startProjectAssignment).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      targetAssignment.id,
      "hecate_task",
      undefined,
    );
    expect(updateProjectHandoffStatus).not.toHaveBeenCalled();
  });

  it("keeps an assignment launch pending across navigation without changing its handoff", async () => {
    resetProjectWorkMocks();
    const targetAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_review",
      status: "queued",
      execution_ref: undefined,
      execution: undefined,
    };
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      title: "Document cockpit behavior",
      assignments: [],
    };
    const pendingHandoff: ProjectHandoffRecord = {
      id: "handoff_pending",
      project_id: project.id,
      work_item_id: workItem.id,
      source_assignment_id: "asgn_source",
      title: "Review handoff",
      summary: "Ready for review.",
      recommended_next_action: "Start the linked review assignment.",
      target_role_id: role.id,
      target_assignment_id: targetAssignment.id,
      status: "pending",
      provenance_kind: "operator",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:00:00Z",
      status_changed_at: "2026-06-02T12:00:00Z",
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [targetAssignment] }, secondWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item",
      data:
        workItemID === secondWorkItem.id
          ? secondWorkItem
          : { ...workItem, assignments: [targetAssignment] },
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_assignments",
      data: workItemID === secondWorkItem.id ? [] : [targetAssignment],
    }));
    vi.mocked(getProjectHandoffs).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_handoffs",
      data: workItemID === workItem.id ? [pendingHandoff] : [],
    }));
    let rejectLaunch: (reason?: unknown) => void = () => {};
    const launchRequest = new Promise<Awaited<ReturnType<typeof startProjectAssignment>>>(
      (_resolve, reject) => {
        rejectLaunch = reject;
      },
    );
    vi.mocked(startProjectAssignment).mockReturnValue(launchRequest);
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await waitFor(() => {
      expect(within(detail).getAllByText("Review handoff").length).toBeGreaterThan(0);
    });
    await user.click(within(detail).getByRole("button", { name: "Review & start" }));
    const preflight = await screen.findByRole("dialog", {
      name: "Assignment asgn_review launch details",
    });
    await user.click(within(preflight).getByRole("button", { name: "Start assignment" }));
    expect(startProjectAssignment).toHaveBeenCalledTimes(1);
    expect(updateProjectHandoffStatus).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("link", {
        name: "Open work item Document cockpit behavior",
      }),
    );
    await screen.findByRole("article", {
      name: "Document cockpit behavior work item",
    });
    await user.click(screen.getByRole("link", { name: "Open work item Build cockpit UI" }));
    await screen.findByRole("article", { name: "Build cockpit UI work item" });

    const pendingButtons = await screen.findAllByRole("button", {
      name: /Starting/,
    });
    expect(pendingButtons.length).toBeGreaterThan(0);
    for (const button of pendingButtons) expect(button).toBeDisabled();
    expect(getProjectAssignmentPreflight).toHaveBeenCalledTimes(1);
    expect(updateProjectHandoffStatus).not.toHaveBeenCalled();

    await act(async () => {
      rejectLaunch(new ApiError("launch failed", 500, "internal_error"));
      await launchRequest.catch(() => undefined);
    });

    expect(await screen.findByText("launch failed")).toBeTruthy();
    expect(startProjectAssignment).toHaveBeenCalledTimes(1);
    expect(updateProjectHandoffStatus).not.toHaveBeenCalled();
  });

  it("uses atomic project authority for same-work follow-up defaults", async () => {
    resetProjectWorkMocks();
    const reviewRole: ProjectWorkRoleRecord = {
      id: "role_review",
      project_id: project.id,
      name: "Review",
      built_in: false,
    };
    let sourceHandoff: ProjectHandoffRecord = {
      id: "handoff_driver_fallback",
      project_id: project.id,
      work_item_id: workItem.id,
      title: "Review handoff",
      summary: "Ready for review.",
      recommended_next_action: "Create a review assignment.",
      target_role_id: reviewRole.id,
      status: "pending",
      provenance_kind: "agent_draft",
      trust_label: "operator_reviewed",
      created_at: "2026-06-02T12:00:00Z",
      updated_at: "2026-06-02T12:00:00Z",
      status_changed_at: "2026-06-02T12:00:00Z",
    };
    const followUpAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_review",
      role_id: reviewRole.id,
      driver_kind: "hecate_task",
      status: "queued",
      execution: undefined,
    };
    let assignmentRecords = [hecateAssignment];
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_roles",
      data: [role, reviewRole],
    });
    vi.mocked(getProjectAssignments).mockImplementation(async () => ({
      object: "project_assignments",
      data: assignmentRecords,
    }));
    vi.mocked(getProjectHandoffs).mockImplementation(async () => ({
      object: "project_handoffs",
      data: [sourceHandoff],
    }));
    vi.mocked(acceptProjectHandoffWithFollowUp).mockImplementationOnce(async () => {
      sourceHandoff = {
        ...sourceHandoff,
        target_assignment_id: followUpAssignment.id,
        status: "accepted",
        updated_at: "2026-06-02T12:05:00Z",
        status_changed_at: "2026-06-02T12:05:00Z",
      };
      assignmentRecords = [hecateAssignment, followUpAssignment];
      return {
        object: "project_handoff_follow_up",
        data: {
          handoff: sourceHandoff,
          assignment: followUpAssignment,
          outcome: "created",
          replayed: false,
        },
      };
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await waitFor(() => {
      expect(within(detail).getAllByText("Review handoff").length).toBeGreaterThan(0);
    });
    await userEvent.click(
      within(detail).getByRole("button", {
        name: "Accept and create follow-up",
      }),
    );

    await waitFor(() => {
      expect(acceptProjectHandoffWithFollowUp).toHaveBeenCalledWith(
        project.id,
        workItem.id,
        "handoff_driver_fallback",
        {
          expected_updated_at: "2026-06-02T12:00:00Z",
          idempotency_key: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
          ),
          intent: "accept_and_ensure_follow_up",
        },
      );
    });
    expect(
      await within(detail).findByRole("article", {
        name: "Review assignment execution asgn_review",
      }),
    ).toBeTruthy();
    expect(createProjectAssignment).not.toHaveBeenCalled();
    expect(updateProjectHandoff).not.toHaveBeenCalled();
    expect(startProjectAssignment).not.toHaveBeenCalled();
  });

  it("requires a handoff target role before creating a follow-up assignment", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectHandoffs).mockResolvedValue({
      object: "project_handoffs",
      data: [
        {
          id: "handoff_missing_role",
          project_id: project.id,
          work_item_id: workItem.id,
          title: "Unassigned review handoff",
          summary: "Ready for a reviewer.",
          recommended_next_action: "Choose who should review this work.",
          status: "pending",
          provenance_kind: "agent_draft",
          trust_label: "operator_reviewed",
          created_at: "2026-06-02T12:00:00Z",
          updated_at: "2026-06-02T12:00:00Z",
          status_changed_at: "2026-06-02T12:00:00Z",
        },
      ],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    await user.click(
      await within(detail).findByRole("button", {
        name: "Accept and create follow-up",
      }),
    );

    expect(
      await within(detail).findByText(
        "Choose a target role before creating a follow-up assignment.",
      ),
    ).toBeTruthy();
    expect(createProjectAssignment).not.toHaveBeenCalled();
  });

  it("uses a role default driver when adding assignments", async () => {
    const externalRole: ProjectWorkRoleRecord = {
      id: "role_external",
      project_id: project.id,
      name: "External reviewer",
      default_driver_kind: "external_agent",
      built_in: false,
    };
    resetProjectWorkMocks();
    vi.mocked(getProjectWorkRoles).mockResolvedValue({
      object: "project_roles",
      data: [role, externalRole],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Add assignment" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Add assignment",
    });
    fireEvent.change(within(dialog).getByLabelText("Responsibility"), {
      target: { value: "role_external" },
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "Add assignment" }));

    expect(createProjectAssignment).toHaveBeenCalledWith(project.id, workItem.id, {
      role_id: "role_external",
      driver_kind: "external_agent",
    });
  });

  it("creates custom roles with execution defaults", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectSkills).mockResolvedValue({
      object: "project_skills",
      data: [
        {
          ...projectSkill,
          id: "frontend",
          title: "Frontend",
          path: ".agents/skills/frontend/SKILL.md",
        },
        {
          ...projectSkill,
          id: "ui",
          title: "UI",
          path: ".agents/skills/ui/SKILL.md",
        },
      ],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Roles" }));
    const dialog = screen.getByRole("dialog", { name: "Project roles" });
    await userEvent.click(within(dialog).getByRole("button", { name: /New custom role/i }));
    fireEvent.change(within(dialog).getByLabelText("Name"), {
      target: { value: "Frontend implementer" },
    });
    fireEvent.change(within(dialog).getByLabelText("Description"), {
      target: { value: "Builds UI" },
    });
    fireEvent.change(within(dialog).getByLabelText("Instructions"), {
      target: { value: "Use existing UI primitives." },
    });
    fireEvent.change(within(dialog).getByLabelText("Default destination"), {
      target: { value: "hecate_task" },
    });
    fireEvent.change(within(dialog).getByLabelText("Default work policy"), {
      target: { value: "implementation" },
    });
    fireEvent.change(within(dialog).getByLabelText("Default provider"), {
      target: { value: "ollama" },
    });
    fireEvent.change(within(dialog).getByLabelText("Default model"), {
      target: { value: "ministral-3:latest" },
    });
    await userEvent.click(await within(dialog).findByLabelText("Use skill Frontend"));
    await userEvent.click(within(dialog).getByLabelText("Use skill UI"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create role" }));

    expect(createProjectWorkRole).toHaveBeenCalledWith(project.id, {
      name: "Frontend implementer",
      description: "Builds UI",
      instructions: "Use existing UI primitives.",
      default_driver_kind: "hecate_task",
      default_provider: "ollama",
      default_model: "ministral-3:latest",
      default_agent_profile: "implementation",
      skill_ids: ["frontend", "ui"],
    });
    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: "Save role" })).toBeTruthy();
    });
    expect(within(dialog).getByRole("button", { name: "Delete role" })).toBeTruthy();
  });

  it("creates agent presets with project skill selections", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectSkills).mockResolvedValue({
      object: "project_skills",
      data: [projectSkill],
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Work policies" }));
    const dialog = screen.getByRole("dialog", { name: "Work policies" });
    await userEvent.click(within(dialog).getByRole("button", { name: "New policy" }));
    fireEvent.change(within(dialog).getByLabelText("Policy ID"), {
      target: { value: "reviewer" },
    });
    fireEvent.change(within(dialog).getByLabelText("Name"), {
      target: { value: "Reviewer" },
    });
    fireEvent.change(within(dialog).getByLabelText("Purpose"), {
      target: { value: "Reviews implementation assignments." },
    });
    fireEvent.change(within(dialog).getByLabelText("Instructions for new work"), {
      target: { value: "Review the diff and surface risks." },
    });
    fireEvent.change(within(dialog).getByLabelText("Applies to"), {
      target: { value: "hecate_task" },
    });
    fireEvent.change(within(dialog).getByLabelText("Execution profile"), {
      target: { value: "review" },
    });
    fireEvent.change(within(dialog).getByLabelText("Preferred provider"), {
      target: { value: "ollama" },
    });
    fireEvent.change(within(dialog).getByLabelText("Preferred model"), {
      target: { value: "qwen2.5-coder" },
    });
    await userEvent.click(within(dialog).getByLabelText("Allow workspace changes"));
    fireEvent.change(within(dialog).getByLabelText("Approval policy"), {
      target: { value: "require" },
    });
    fireEvent.change(within(dialog).getByLabelText("Memory policy"), {
      target: { value: "include" },
    });
    fireEvent.change(within(dialog).getByLabelText("Context source policy"), {
      target: { value: "visible_only" },
    });
    await userEvent.click(await within(dialog).findByLabelText("Use skill Backend"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create policy" }));

    expect(createAgentPreset).toHaveBeenCalledWith({
      id: "reviewer",
      name: "Reviewer",
      description: "Reviews implementation assignments.",
      instructions: "Review the diff and surface risks.",
      surface: "hecate_task",
      provider_hint: "ollama",
      model_hint: "qwen2.5-coder",
      execution_profile: "review",
      tools_enabled: true,
      writes_allowed: true,
      network_allowed: false,
      browser_allowed: false,
      browser_interactions_allowed: false,
      browser_text_entry_allowed: false,
      browser_allowed_origins: [],
      approval_policy: "require",
      project_memory_policy: "include",
      context_source_policy: "visible_only",
      skill_ids: ["backend"],
      external_agent_kind: "",
    });
  });

  it("updates and deletes agent presets", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Work policies" }));
    const dialog = screen.getByRole("dialog", { name: "Work policies" });
    fireEvent.change(within(dialog).getByLabelText("Name"), {
      target: { value: "Implementation reviewer" },
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "Save policy" }));

    expect(updateAgentPreset).toHaveBeenCalledWith(
      "implementation",
      expect.objectContaining({
        name: "Implementation reviewer",
        surface: "hecate_task",
        project_memory_policy: "visible_only",
        context_source_policy: "include_enabled",
      }),
    );

    await userEvent.click(await within(dialog).findByRole("button", { name: "Delete policy" }));
    expect(deleteAgentPreset).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Other projects may also reference this global work policy/i),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Delete work policy" }));
    expect(deleteAgentPreset).toHaveBeenCalledWith("implementation");
  });

  it("edits and deletes assignments from the selected work item", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Edit assignment asgn_1" }));
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "running" },
    });
    const dialog = screen.getByRole("dialog", { name: "Edit assignment" });
    expect(within(dialog).getByLabelText("Work done by")).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Save assignment" }));

    expect(updateProjectAssignment).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      hecateAssignment.id,
      {
        role_id: "software_developer",
        root_id: "",
        driver_kind: "hecate_task",
        status: "running",
        execution_ref: {
          kind: "task_run",
          task_id: "task_1",
          run_id: "run_1",
          context_snapshot_id: "ctx_assignment_1",
        },
      },
    );

    await userEvent.click(screen.getByRole("button", { name: "Delete assignment asgn_1" }));
    expect(
      screen.getByText(/Linked tasks, runs, chats, and coding agent executions/i),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Delete assignment" }));

    expect(deleteProjectAssignment).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      hecateAssignment.id,
    );
  });

  it("keeps a replacement conflict visible after loading the winning attempt", async () => {
    resetProjectWorkMocks();
    const failed: ProjectAssignmentRecord = {
      ...hecateAssignment,
      driver_kind: "mcp_pull",
      status: "failed",
      execution: undefined,
      execution_ref: undefined,
      updated_at: "2026-07-12T10:00:00.123456789Z",
    };
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [failed],
    });
    const message = "Another operator already replaced this assignment.";
    vi.mocked(replaceProjectAssignment).mockImplementationOnce(async () => {
      vi.mocked(getProjectAssignments).mockResolvedValue({
        object: "project_assignments",
        data: [
          failed,
          {
            ...failed,
            id: "asgn_2",
            status: "queued",
            replaces_assignment_id: failed.id,
            replacement_reason: "Another reason",
          },
        ],
      });
      throw new ApiError(message, 409, "conflict");
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state: createRuntimeConsoleFixture({ projects: [project], activeProjectID: project.id }),
        actions: createRuntimeConsoleActions(),
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByText("Replace assignment"));
    await user.type(screen.getByLabelText(/Reason for replacing/), "My reason");
    await user.click(screen.getByRole("button", { name: "Queue replacement" }));
    expect(replaceProjectAssignment).toHaveBeenCalledWith(project.id, workItem.id, failed.id, {
      reason: "My reason",
      expected_updated_at: failed.updated_at,
    });
    expect(await screen.findByText(/Replaced by asgn_2/)).toBeVisible();
    expect(await screen.findByText(message)).toBeVisible();
  });

  it("refreshes and reports a reservation made while Delete is open", async () => {
    resetProjectWorkMocks();
    const queued: ProjectAssignmentRecord = {
      ...hecateAssignment,
      driver_kind: "mcp_pull",
      status: "queued",
      execution: undefined,
      execution_ref: undefined,
    };
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [queued],
    });
    const message = "Cannot delete a reserved assignment.";
    vi.mocked(deleteProjectAssignment).mockImplementationOnce(async () => {
      vi.mocked(getProjectAssignments).mockResolvedValue({
        object: "project_assignments",
        data: [{ ...queued, status: "claimed", claimed_by: "ada" }],
      });
      throw new ApiError(message, 409, "conflict");
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state: createRuntimeConsoleFixture({ projects: [project], activeProjectID: project.id }),
        actions: createRuntimeConsoleActions(),
      }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "Delete assignment asgn_1" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete assignment" }));
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Delete assignment/ })).toBeNull();
    expect(screen.getAllByText(/Reserved by ada/).length).toBeGreaterThan(0);
  });

  it("updates project defaults needed by native starts", async () => {
    resetProjectWorkMocks();
    const projectWithUpdatedDefaults = {
      ...project,
      default_model: "ministral-3:latest",
    };
    window.localStorage.setItem("hecate.project", projectWithUpdatedDefaults.id);
    const state = createRuntimeConsoleFixture({
      projects: [projectWithUpdatedDefaults],
      activeProjectID: projectWithUpdatedDefaults.id,
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "ollama",
            name: "Ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            credential_configured: false,
          },
        ],
        policy_rules: [],
        events: [],
      },
      providers: [],
      providerPresets: [
        {
          id: "ollama",
          name: "Ollama",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:11434/v1",
        },
      ],
      models: [
        {
          id: "qwen2.5-coder",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local" },
        },
        {
          id: "ministral-3:latest",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local" },
        },
      ],
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Project settings" }));
    expect(screen.getByRole("button", { name: /Ollama/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Model picker: ministral-3:latest/i })).toBeTruthy();
    expect(screen.queryByLabelText("Provider ID")).toBeNull();
    expect(screen.queryByLabelText("Model")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Ollama/ }));
    const providerMenu = document.querySelector(".dropdown-menu") as HTMLElement;
    expect(within(providerMenu).getByRole("option", { name: /Ollama/i })).toBeTruthy();
    await userEvent.click(document.body);
    await userEvent.click(screen.getByRole("button", { name: /Model picker/i }));
    await userEvent.click(await screen.findByText("qwen2.5-coder"));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Workspace behavior" }), [
      "ephemeral",
    ]);
    expect(screen.getByRole("complementary", { name: "Project settings panel" })).toHaveStyle({
      width: "380px",
    });
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));

    expect(updateProject).toHaveBeenCalledWith(projectWithUpdatedDefaults.id, {
      default_provider: "ollama",
      default_model: "qwen2.5-coder",
      default_agent_profile: "",
      default_workspace_mode: "ephemeral",
      default_root_id: "root_1",
    });
    expect(createProjectRoot).not.toHaveBeenCalled();
    expect(updateProjectRoot).not.toHaveBeenCalled();
    expect(deleteProjectRoot).not.toHaveBeenCalled();
  });

  it("preserves inherited project model defaults when saving settings", async () => {
    resetProjectWorkMocks();
    const projectWithInheritedModel = {
      ...project,
      default_provider: "ollama",
      default_model: undefined,
    };
    window.localStorage.setItem("hecate.project", projectWithInheritedModel.id);
    const state = createRuntimeConsoleFixture({
      projects: [projectWithInheritedModel],
      activeProjectID: projectWithInheritedModel.id,
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "ollama",
            name: "Ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            credential_configured: false,
          },
        ],
        policy_rules: [],
        events: [],
      },
      providerPresets: [
        {
          id: "ollama",
          name: "Ollama",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:11434/v1",
        },
      ],
      models: [
        {
          id: "qwen2.5-coder",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            provider_kind: "local",
            default: true,
          },
        },
      ],
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Project settings" }));
    expect(
      screen.getByRole("button", {
        name: /Model picker: inherit runtime default/i,
      }),
    ).toBeTruthy();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Workspace behavior" }), [
      "ephemeral",
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));

    expect(updateProject).toHaveBeenCalledWith(projectWithInheritedModel.id, {
      default_provider: "ollama",
      default_model: "",
      default_agent_profile: "",
      default_workspace_mode: "ephemeral",
      default_root_id: "root_1",
    });
    expect(createProjectRoot).not.toHaveBeenCalled();
    expect(updateProjectRoot).not.toHaveBeenCalled();
    expect(deleteProjectRoot).not.toHaveBeenCalled();
  });

  it("preserves Cairnline root IDs that resemble unsaved form keys", async () => {
    resetProjectWorkMocks();
    const portableRootID = "unsaved-root:portable-root";
    const portableProject: ProjectRecord = {
      ...project,
      roots: [{ ...project.roots[0], id: portableRootID }],
      default_root_id: portableRootID,
    };
    window.localStorage.setItem("hecate.project", portableProject.id);
    vi.mocked(updateProject).mockResolvedValue({
      object: "project",
      data: portableProject,
    });
    const state = createRuntimeConsoleFixture({
      projects: [portableProject],
      activeProjectID: portableProject.id,
      providers: [],
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Project settings" }));
    expect(screen.getByLabelText("Default folder")).toHaveValue(`persisted-root:${portableRootID}`);
    await userEvent.selectOptions(screen.getByLabelText("Workspace behavior"), "ephemeral");
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));

    expect(updateProject).toHaveBeenCalledWith(portableProject.id, {
      default_provider: "ollama",
      default_model: "qwen2.5-coder",
      default_agent_profile: "",
      default_workspace_mode: "ephemeral",
      default_root_id: portableRootID,
    });
    expect(createProjectRoot).not.toHaveBeenCalled();
    expect(updateProjectRoot).not.toHaveBeenCalled();
    expect(deleteProjectRoot).not.toHaveBeenCalled();
  });

  it("creates project roots through root-specific settings mutations", async () => {
    resetProjectWorkMocks();
    const rootlessProject: ProjectRecord = {
      ...project,
      roots: [],
      default_root_id: "",
    };
    const projectWithCreatedRoot: ProjectRecord = {
      ...rootlessProject,
      roots: [
        {
          id: "root_created",
          path: "/Users/alice/dev/hecate",
          kind: "local",
          git_branch: "main",
          active: true,
          created_at: "2026-06-20T12:00:00Z",
          updated_at: "2026-06-20T12:00:00Z",
        },
      ],
      default_root_id: "root_created",
    };
    window.localStorage.setItem("hecate.project", rootlessProject.id);
    vi.mocked(chooseWorkspaceDirectory).mockResolvedValue({
      object: "workspace_dialog",
      data: { path: "/Users/alice/dev/hecate", branch: "main" },
    });
    vi.mocked(createProjectRoot).mockResolvedValue({
      object: "project",
      data: projectWithCreatedRoot,
    });
    vi.mocked(updateProject).mockResolvedValue({
      object: "project",
      data: projectWithCreatedRoot,
    });
    const state = createRuntimeConsoleFixture({
      projects: [rootlessProject],
      activeProjectID: rootlessProject.id,
      providers: [],
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Project settings" }));
    await userEvent.click(screen.getByRole("button", { name: "Add folder" }));
    expect(await screen.findAllByText("/Users/alice/dev/hecate")).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));

    expect(createProjectRoot).toHaveBeenCalledWith(rootlessProject.id, {
      path: "/Users/alice/dev/hecate",
      kind: "local",
      git_branch: "main",
      active: true,
    });
    expect(updateProjectRoot).not.toHaveBeenCalled();
    expect(deleteProjectRoot).not.toHaveBeenCalled();
    expect(updateProject).toHaveBeenCalledWith(rootlessProject.id, {
      default_provider: "ollama",
      default_model: "qwen2.5-coder",
      default_agent_profile: "",
      default_workspace_mode: "",
      default_root_id: "root_created",
    });
  });

  it("resolves a newly attached folder before saving it as the default", async () => {
    resetProjectWorkMocks();
    const existingProject: ProjectRecord = {
      ...project,
      default_root_id: "root_1",
    };
    const createdRoot = {
      id: "root_created",
      path: "/Users/alice/dev/hecate-feature",
      kind: "local",
      git_branch: "feature/default-root",
      active: true,
      created_at: "2026-06-20T12:00:00Z",
      updated_at: "2026-06-20T12:00:00Z",
    };
    const projectWithCreatedRoot: ProjectRecord = {
      ...existingProject,
      roots: [...existingProject.roots, createdRoot],
    };
    vi.mocked(chooseWorkspaceDirectory).mockResolvedValue({
      object: "workspace_dialog",
      data: { path: createdRoot.path, branch: createdRoot.git_branch },
    });
    vi.mocked(createProjectRoot).mockResolvedValue({
      object: "project",
      data: projectWithCreatedRoot,
    });
    vi.mocked(updateProject).mockResolvedValue({
      object: "project",
      data: { ...projectWithCreatedRoot, default_root_id: createdRoot.id },
    });
    window.localStorage.setItem("hecate.project", existingProject.id);
    const state = createRuntimeConsoleFixture({
      projects: [existingProject],
      activeProjectID: existingProject.id,
      providers: [],
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Project settings" }));
    await userEvent.click(screen.getByRole("button", { name: "Add folder" }));
    await userEvent.selectOptions(
      screen.getByLabelText("Default folder"),
      screen.getByRole("option", { name: /\/Users\/alice\/dev\/hecate-feature/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));

    expect(createProjectRoot).toHaveBeenCalledWith(existingProject.id, {
      path: createdRoot.path,
      kind: "local",
      git_branch: createdRoot.git_branch,
      active: true,
    });
    expect(updateProject).toHaveBeenCalledWith(existingProject.id, {
      default_provider: "ollama",
      default_model: "qwen2.5-coder",
      default_agent_profile: "",
      default_workspace_mode: "",
      default_root_id: createdRoot.id,
    });
  });

  it("discovers project worktrees from settings", async () => {
    resetProjectWorkMocks();
    const projectWithWorktree: ProjectRecord = {
      ...project,
      roots: [
        ...project.roots,
        {
          id: "root_worktree",
          path: "/Users/alice/dev/hecate/.claude/worktrees/fix-array-sort",
          kind: "git_worktree",
          git_branch: "fix-array-sort",
          active: false,
          created_at: "2026-06-01T10:00:00Z",
          updated_at: "2026-06-01T10:00:00Z",
        },
      ],
    };
    vi.mocked(discoverProjectRoots).mockResolvedValue({
      object: "project",
      data: projectWithWorktree,
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Project settings" }));
    await userEvent.click(screen.getByRole("button", { name: "Find worktrees" }));

    expect(discoverProjectRoots).toHaveBeenCalledWith(project.id);
    expect(
      await screen.findByText("/Users/alice/dev/hecate/.claude/worktrees/fix-array-sort"),
    ).toBeTruthy();
    expect(
      screen.getByRole("checkbox", {
        name: "Active project root /Users/alice/dev/hecate/.claude/worktrees/fix-array-sort",
      }),
    ).not.toBeChecked();
  });

  it("creates project worktrees from settings", async () => {
    resetProjectWorkMocks();
    const projectWithCreatedWorktree: ProjectRecord = {
      ...project,
      roots: [
        ...project.roots,
        {
          id: "root_created",
          path: "/Users/alice/dev/hecate/.worktrees/feature-project-roots",
          kind: "git_worktree",
          git_branch: "feature/project-roots",
          active: true,
          created_at: "2026-06-01T10:00:00Z",
          updated_at: "2026-06-01T10:00:00Z",
        },
      ],
      default_root_id: "root_created",
    };
    vi.mocked(createProjectWorktreeRoot).mockResolvedValue({
      object: "project",
      data: projectWithCreatedWorktree,
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Project settings" }));
    await userEvent.click(screen.getByRole("button", { name: "Create worktree" }));
    const dialog = screen.getByRole("dialog", {
      name: "Create project worktree",
    });
    fireEvent.change(within(dialog).getByLabelText("Branch"), {
      target: { value: "feature/project-roots" },
    });
    fireEvent.change(within(dialog).getByLabelText("Start point"), {
      target: { value: "origin/main" },
    });
    await userEvent.click(within(dialog).getByLabelText("Make default root"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));

    expect(createProjectWorktreeRoot).toHaveBeenCalledWith(project.id, {
      branch: "feature/project-roots",
      base_root_id: "root_1",
      start_point: "origin/main",
      path: undefined,
      active: true,
      set_default: true,
    });
    expect(
      await screen.findAllByText("/Users/alice/dev/hecate/.worktrees/feature-project-roots"),
    ).toHaveLength(2);
  });

  it("deduplicates an in-flight launch across a work-item A-B-A selection", async () => {
    resetProjectWorkMocks();
    const queuedAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      status: "queued",
      execution: undefined,
      execution_ref: undefined,
      started_at: undefined,
    };
    const runningAssignment: ProjectAssignmentRecord = {
      ...queuedAssignment,
      status: "running",
      execution_ref: {
        kind: "task_run",
        task_id: "task_started",
        run_id: "run_started",
        status: "running",
      },
    };
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      title: "Document cockpit behavior",
      assignments: [],
    };
    let launchResolved = false;
    let resolveLaunch: (
      value: Awaited<ReturnType<typeof startProjectAssignment>>,
    ) => void = () => {};
    const launchRequest = new Promise<Awaited<ReturnType<typeof startProjectAssignment>>>(
      (resolve) => {
        resolveLaunch = resolve;
      },
    );
    vi.mocked(startProjectAssignment).mockReturnValue(launchRequest);
    vi.mocked(getProjectWorkItems).mockImplementation(async () => ({
      object: "project_work_items",
      data: [
        {
          ...workItem,
          assignments: [launchResolved ? runningAssignment : queuedAssignment],
        },
        secondWorkItem,
      ],
    }));
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item",
      data: workItemID === secondWorkItem.id ? secondWorkItem : workItem,
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_assignments",
      data:
        workItemID === secondWorkItem.id
          ? []
          : [launchResolved ? runningAssignment : queuedAssignment],
    }));
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await user.click(await screen.findByRole("button", { name: "Review & start" }));
    const preflight = await screen.findByRole("dialog", {
      name: "Assignment asgn_1 launch details",
    });
    await user.click(within(preflight).getByRole("button", { name: "Start assignment" }));
    expect(startProjectAssignment).toHaveBeenCalledTimes(1);

    await user.click(
      screen.getByRole("link", {
        name: "Open work item Document cockpit behavior",
      }),
    );
    expect(
      await screen.findByRole("article", {
        name: "Document cockpit behavior work item",
      }),
    ).toBeTruthy();
    await user.click(screen.getByRole("link", { name: "Open work item Build cockpit UI" }));
    await screen.findByRole("article", { name: "Build cockpit UI work item" });

    const pendingButton = await screen.findByRole("button", {
      name: /Starting/,
    });
    expect(pendingButton).toBeDisabled();
    expect(
      screen.queryByRole("dialog", {
        name: "Assignment asgn_1 launch details",
      }),
    ).toBeNull();
    expect(getProjectAssignmentPreflight).toHaveBeenCalledTimes(1);
    expect(startProjectAssignment).toHaveBeenCalledTimes(1);

    await act(async () => {
      launchResolved = true;
      resolveLaunch({ object: "project_assignment", data: runningAssignment });
      await launchRequest;
    });

    await waitFor(() => {
      expect(startProjectAssignment).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("button", { name: "Review & start" })).toBeNull();
      expect(getProjectWorkItem).toHaveBeenCalledTimes(4);
    });
  });

  it("starts native Hecate assignments and refreshes detail state", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const queuedAssignment = {
      ...hecateAssignment,
      status: "running",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        run_id: "run_1",
        status: "queued",
      },
      execution: { ...hecateAssignment.execution, status: "queued" },
    };
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [queuedAssignment],
    });
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Review & start" }));
    const preflight = await screen.findByRole("dialog", {
      name: "Assignment asgn_1 launch details",
    });
    expect(within(preflight).getByText(/Task: created on start/)).toBeTruthy();
    expect(startProjectAssignment).not.toHaveBeenCalled();
    await userEvent.click(within(preflight).getByRole("button", { name: "Start assignment" }));

    expect(startProjectAssignment).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      queuedAssignment.id,
      "hecate_task",
      undefined,
    );
    await waitFor(() => {
      expect(getProjectWorkItem).toHaveBeenCalledTimes(2);
    });
  });

  it("keeps a stale teammate conflict visible after refreshing the assignment", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const teammate = {
      teammate_id: "tm_1",
      name: "Athena",
      role_id: hecateAssignment.role_id,
      membership_revision: "m7",
    };
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [{ ...hecateAssignment, execution: undefined, execution_ref: undefined }],
    });
    vi.mocked(getProjectAssignmentLaunchReadiness).mockResolvedValueOnce({
      object: "project_assignment_launch_readiness",
      data: assignmentLaunchReadiness({ eligible_teammates: [teammate] }),
    });
    const message = "Roster changed. Reopen launch review.";
    vi.mocked(startProjectAssignment).mockRejectedValueOnce(new ApiError(message, 409, "conflict"));
    render(
      withRuntimeConsole(<WorkProjects />, {
        state: createRuntimeConsoleFixture({ projects: [project], activeProjectID: project.id }),
        actions: createRuntimeConsoleActions(),
      }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "Review & start" }));
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.selectOptions(
      await dialog.findByRole("combobox", { name: "Teammate (optional)" }),
      teammate.teammate_id,
    );
    await userEvent.click(dialog.getByRole("button", { name: "Start assignment" }));
    expect(await screen.findByText(message)).toBeVisible();
    expect(startProjectAssignment).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      hecateAssignment.id,
      "hecate_task",
      teammate,
    );
    expect(startProjectAssignment).toHaveBeenCalledTimes(1);
    expect(getProjectWorkItem).toHaveBeenCalledTimes(2);
  });

  it("blocks native assignment confirmation when launch readiness is blocked", async () => {
    resetProjectWorkMocks();
    const queuedAssignment = {
      ...hecateAssignment,
      status: "running",
      execution_ref: {
        kind: "task_run",
        task_id: "task_1",
        run_id: "run_1",
        status: "queued",
      },
      execution: { ...hecateAssignment.execution, status: "queued" },
    };
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [queuedAssignment],
    });
    vi.mocked(getProjectAssignmentLaunchReadiness).mockResolvedValueOnce({
      object: "project_assignment_launch_readiness",
      data: assignmentLaunchReadiness({
        ready: false,
        status: "blocked",
        title: "Launch is blocked",
        detail: "Resolve launch blockers before starting this assignment.",
        blockers: ['No routable provider reports model "dogfood-model".'],
        provider: "",
        model: "dogfood-model",
        model_readiness: {
          ready: false,
          status: "blocked",
          provider: "auto",
          model: "dogfood-model",
          reason: "model_not_discovered",
          message: 'No routable provider reports model "dogfood-model".',
          operator_action: "Pick one of the discovered models.",
        },
      }),
    });
    vi.mocked(getProjectAssignmentPreflight).mockResolvedValueOnce({
      object: "context_packet",
      data: {
        id: "ctx_preflight_blocked",
        execution_mode: "hecate_task",
        provider: "",
        model: "dogfood-model",
        execution_profile: "implementation",
        workspace: "/tmp/hecate-project",
        refs: {
          project_id: project.id,
          work_item_id: workItem.id,
          assignment_id: hecateAssignment.id,
          role_id: role.id,
        },
        items: [
          {
            section: "runtime",
            kind: "launch_preflight",
            trust_level: "runtime_state",
            origin: "project_assignment.preflight",
            title: "Launch details",
            body: "Preview only: no task, run, chat session, memory entry, artifact, or assignment update has been created.\nTask: created on start\nRun: created on start",
            included: false,
          },
        ],
      },
    });
    window.localStorage.setItem("hecate.project", project.id);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const onOpenConnections = vi.fn();
    render(
      withRuntimeConsole(<WorkProjects onOpenConnections={onOpenConnections} />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(await screen.findByRole("button", { name: "Review & start" }));
    expect(getProjectAssignmentLaunchReadiness).toHaveBeenCalledWith(
      project.id,
      workItem.id,
      queuedAssignment.id,
    );
    const preflight = await screen.findByRole("dialog", {
      name: "Assignment asgn_1 launch details",
    });
    const notice = within(preflight).getByRole("status");
    expect(within(notice).getByText("Provider/model not ready")).toBeTruthy();
    expect(notice.textContent).toContain('No routable provider reports model "dogfood-model"');
    expect(within(preflight).getByRole("button", { name: "Open project settings" })).toBeTruthy();
    expect(within(preflight).getByRole("button", { name: "Manage roles" })).toBeTruthy();
    expect(within(preflight).getByRole("button", { name: "Work policies" })).toBeTruthy();
    expect(within(preflight).getByRole("button", { name: "Open Connections" })).toBeTruthy();
    const confirm = within(preflight).getByRole("button", {
      name: "Start assignment",
    });
    expect(confirm).toBeDisabled();
    expect(startProjectAssignment).not.toHaveBeenCalled();
    await userEvent.click(within(preflight).getByRole("button", { name: "Open Connections" }));
    expect(onOpenConnections).toHaveBeenCalledTimes(1);
  });

  it("renders finished-only assignment timestamps without a blank started label", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [
        {
          ...hecateAssignment,
          status: "completed",
          started_at: undefined,
          completed_at: "2026-06-02T12:00:00Z",
          execution_ref: {
            ...hecateAssignment.execution_ref,
            kind: "task_run",
            status: "completed",
          },
          execution: {
            ...hecateAssignment.execution,
            status: "completed",
            started_at: undefined,
            finished_at: "2026-06-02T12:00:00Z",
          },
        },
      ],
    });
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    expect(await screen.findByText("Finished", { exact: true })).toBeTruthy();
    expect(screen.queryByText("Started", { exact: true })).toBeNull();
  });

  it("exposes chat preparation for queued external-agent assignments", async () => {
    resetProjectWorkMocks();
    window.localStorage.setItem("hecate.project", project.id);
    const externalAssignment: ProjectAssignmentRecord = {
      ...hecateAssignment,
      id: "asgn_external",
      driver_kind: "external_agent",
      status: "queued",
      execution_ref: undefined,
      execution: undefined,
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [externalAssignment] }],
    });
    vi.mocked(getProjectWorkItem).mockResolvedValue({
      object: "project_work_item",
      data: { ...workItem, assignments: [externalAssignment] },
    });
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [externalAssignment],
    });
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    render(
      withRuntimeConsole(<WorkProjects />, {
        state,
        actions: createRuntimeConsoleActions(),
      }),
    );

    await userEvent.click(
      await screen.findByRole("link", {
        name: "Open work item Build cockpit UI",
      }),
    );
    const detail = await screen.findByRole("region", {
      name: "Selected work item",
    });
    expect(within(detail).getByRole("button", { name: "Review & prepare chat" })).toBeTruthy();
    expect(screen.queryByText(/No prepared coding agent chat is linked/)).toBeNull();
  });
});

describe("ProjectsView navigation destinations", () => {
  it("rejects a routed project change while an image draft owns the current project", async () => {
    resetProjectWorkMocks();
    const otherProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
      roots: [{ ...project.roots[0], id: "root_2", path: "/Users/alice/dev/apollo" }],
    };
    const state = createRuntimeConsoleFixture({
      projects: [project, otherProject],
      activeProjectID: project.id,
      pendingChatAttachments: [
        {
          id: "draft-route",
          file: new File(["image"], "route.png", { type: "image/png" }),
        },
      ],
    });
    const selectProject = vi.fn(async () => undefined);
    const actions = { ...createRuntimeConsoleActions(), selectProject };
    const onNavigate = vi.fn();
    const route = (projectID: string) =>
      withRuntimeConsole(
        <ProjectsView
          navigation={{ projectID, view: "overview", workItemID: null }}
          onNavigate={onNavigate}
        />,
        { state, actions },
      );
    const rendered = render(route(project.id));
    await screen.findByRole("region", { name: "Project overview" });
    onNavigate.mockClear();
    selectProject.mockClear();

    rendered.rerender(route(otherProject.id));

    await waitFor(() =>
      expect(onNavigate).toHaveBeenCalledWith(
        { projectID: project.id, view: "overview", workItemID: null },
        "replace",
      ),
    );
    expect(selectProject).not.toHaveBeenCalledWith(otherProject.id);
    expect(getProjectSetupReadiness).not.toHaveBeenCalledWith(otherProject.id);
    expect(screen.getByRole("region", { name: "Project overview" })).toBeTruthy();
  });

  it("restores the accepted project when image ownership starts before a direct route persists", async () => {
    resetProjectWorkMocks();
    const otherProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
      roots: [{ ...project.roots[0], id: "root_2", path: "/Users/alice/dev/apollo" }],
    };
    let ownershipStarted = false;
    const chatOwnershipMutationBlockReason = vi.fn(() =>
      ownershipStarted ? "Remove attached files before changing or deleting chat ownership." : "",
    );
    const selectProject = vi.fn(async () => undefined);
    const onNavigate = vi.fn();
    function Harness() {
      const [navigation, setNavigation] = useState<ProjectNavigationState>({
        projectID: otherProject.id,
        view: "overview",
        workItemID: null,
      });
      useLayoutEffect(() => {
        ownershipStarted = true;
      }, []);
      return (
        <ProjectsView
          navigation={navigation}
          onNavigate={(destination, mode) => {
            onNavigate(destination, mode);
            if (mode !== "replace") return;
            setNavigation({
              projectID: destination.projectID ?? null,
              view: destination.view ?? "overview",
              workItemID: destination.workItemID ?? null,
            });
          }}
        />
      );
    }
    window.localStorage.setItem("hecate.project", project.id);
    render(
      <CoordinatorOverridesProvider
        value={{
          chatSlice: { chatOwnershipMutationBlockReason },
          projectsSlice: { selectProject },
        }}
      >
        <Harness />
      </CoordinatorOverridesProvider>,
      {
        wrapper: directWrapper({ projects: [project, otherProject], loaded: true }),
      },
    );

    await waitFor(() =>
      expect(onNavigate).toHaveBeenCalledWith(
        { projectID: project.id, view: "overview", workItemID: null },
        "replace",
      ),
    );
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(selectProject).not.toHaveBeenCalledWith(otherProject.id);
    expect(window.localStorage.getItem("hecate.project")).toBe(project.id);
    expect(await screen.findByRole("region", { name: "Project overview" })).toBeTruthy();
  });

  it("clears the previous project work when the next routed project fails to load", async () => {
    resetProjectWorkMocks();
    const secondProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
      roots: [{ ...project.roots[0], id: "root_2", path: "/Users/alice/dev/apollo" }],
    };
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      project_id: secondProject.id,
      title: "Verify Apollo navigation",
      brief: "This item must not reveal work from another project while loading.",
      assignments: [],
    };
    let rejectSecondWork = (_reason?: unknown) => {};
    const secondWorkRequest = new Promise<{
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }>((_resolve, reject) => {
      rejectSecondWork = reject;
    });
    vi.mocked(getProjectWorkItems).mockImplementation(async (projectID) => {
      if (projectID === secondProject.id) return secondWorkRequest;
      return {
        object: "project_work_items",
        data: [{ ...workItem, assignments: [] }],
      };
    });
    const state = createRuntimeConsoleFixture({
      projects: [project, secondProject],
      activeProjectID: project.id,
    });
    const actions = createRuntimeConsoleActions();
    const route = (projectID: string, workItemID: string) =>
      withRuntimeConsole(<ProjectsView navigation={{ projectID, view: "work", workItemID }} />, {
        state,
        actions,
      });
    const view = render(route(project.id, workItem.id));

    expect(
      await screen.findByRole("article", {
        name: "Build cockpit UI work item",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open work item Build cockpit UI" })).toBeTruthy();

    view.rerender(route(secondProject.id, secondWorkItem.id));
    await waitFor(() => {
      expect(getProjectWorkItems).toHaveBeenCalledWith(secondProject.id);
    });
    expect(screen.queryByRole("link", { name: "Open work item Build cockpit UI" })).toBeNull();
    expect(screen.queryByRole("article", { name: "Build cockpit UI work item" })).toBeNull();

    await act(async () => {
      rejectSecondWork(new Error("Apollo work unavailable."));
      await secondWorkRequest.catch(() => undefined);
    });

    expect(await screen.findByText("Apollo work unavailable.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open work item Build cockpit UI" })).toBeNull();
    expect(screen.queryByRole("article", { name: "Build cockpit UI work item" })).toBeNull();
    expect(getProjectWorkItem).not.toHaveBeenCalledWith(secondProject.id, secondWorkItem.id);
  });

  it("opens an explicit second-project route without loading the stored first project", async () => {
    resetProjectWorkMocks();
    const secondProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Apollo",
      roots: [{ ...project.roots[0], id: "root_2", path: "/Users/alice/dev/apollo" }],
    };
    vi.mocked(getProjectWorkItems).mockImplementation(async (projectID) => ({
      object: "project_work_items",
      data: projectID === secondProject.id ? [] : [workItem],
    }));
    const selectProject = vi.fn(async () => undefined);
    const state = createRuntimeConsoleFixture({
      projects: [project, secondProject],
      activeProjectID: project.id,
    });

    render(
      withRuntimeConsole(
        <ProjectsView
          navigation={{ projectID: secondProject.id, view: "overview", workItemID: null }}
        />,
        {
          state,
          actions: { ...createRuntimeConsoleActions(), selectProject },
        },
      ),
    );

    await waitFor(() => {
      expect(getProjectWorkItems).toHaveBeenCalledWith(secondProject.id);
      expect(selectProject).toHaveBeenCalledWith(secondProject.id);
    });
    const apolloProjectLink = screen.getByRole("link", { name: "Open project Apollo" });
    expect(apolloProjectLink).toHaveAttribute("aria-current", "page");
    expect(apolloProjectLink).toHaveAttribute("href", "/projects?project=proj_2");
    expectNoProjectSubresourceCalls(project.id);
  });

  it("selects and fetches the exact non-first work item from a route", async () => {
    resetProjectWorkMocks();
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      title: "Verify cockpit navigation",
      brief: "Open the exact linked work item.",
      assignments: [],
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [hecateAssignment] }, secondWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item",
      data: workItemID === secondWorkItem.id ? secondWorkItem : workItem,
    }));
    vi.mocked(getProjectWorkItemReadiness).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item_readiness",
      data: workItemReadiness({ work_item_id: workItemID }),
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_assignments",
      data: workItemID === secondWorkItem.id ? [] : [hecateAssignment],
    }));
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });

    render(
      withRuntimeConsole(
        <ProjectsView
          navigation={{ projectID: project.id, view: "work", workItemID: secondWorkItem.id }}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    expect(
      await screen.findByRole("article", { name: "Verify cockpit navigation work item" }),
    ).toBeTruthy();
    expect(getProjectWorkItem).toHaveBeenCalledWith(project.id, secondWorkItem.id);
    expect(getProjectAssignments).toHaveBeenCalledWith(project.id, secondWorkItem.id);
    expect(getProjectWorkItem).not.toHaveBeenCalledWith(project.id, workItem.id);
  });

  it("shows a missing routed project only after the catalog resolves and loads no subresources", async () => {
    resetProjectWorkMocks();
    const selectProject = vi.fn(async () => undefined);
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });

    render(
      withRuntimeConsole(
        <ProjectsView
          navigation={{ projectID: "proj_missing", view: "overview", workItemID: null }}
        />,
        {
          state,
          actions: { ...createRuntimeConsoleActions(), selectProject },
        },
      ),
    );

    const emptyState = await screen.findByRole("region", { name: "Project empty state" });
    expect(within(emptyState).getByText("Project not found")).toBeTruthy();
    expect(
      screen.getByText(
        "Project not found. It may have been deleted or this link may belong to another Hecate runtime.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add" })).toHaveClass("btn-ghost");
    expect(screen.getByRole("button", { name: "Add" })).not.toHaveClass("btn-primary");
    expect(selectProject).not.toHaveBeenCalled();
    expectNoProjectSubresourceCalls("proj_missing");
    expectNoProjectSubresourceCalls(project.id);
  });

  it("keeps catalog catch-up active for a missing project without polling its subresources", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjects).mockResolvedValue({ object: "projects", data: [project] });
    render(
      <ProjectsView
        navigation={{ projectID: "proj_missing", view: "overview", workItemID: null }}
      />,
      {
        wrapper: directWrapper({ projects: [project], loaded: true }),
      },
    );

    expect(await screen.findByText("Project not found")).toBeTruthy();
    act(returnProjectsToForeground);

    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(1));
    expectNoProjectSubresourceCalls("proj_missing");
  });

  it("makes retry the primary action when a routed project catalog cannot load", async () => {
    await act(async () => {
      render(
        <ProjectsView navigation={{ projectID: project.id, view: "overview", workItemID: null }} />,
        {
          wrapper: directWrapper({
            projects: [],
            loaded: false,
            catalogError: "Projects are unavailable.",
          }),
        },
      );
    });

    expect(screen.getByText("Project unavailable")).toBeTruthy();
    expect(
      screen.getByText(
        "Hecate could not verify this project yet. Retry loading projects to keep the link intact.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toHaveClass("btn-primary");
    expect(screen.getByRole("button", { name: "Add" })).toHaveClass("btn-ghost");
  });

  it("shows a failed bare Projects route as unavailable", async () => {
    await act(async () => {
      render(
        <ProjectsView navigation={{ projectID: null, view: "overview", workItemID: null }} />,
        {
          wrapper: directWrapper({
            projects: [],
            loaded: false,
            catalogError: "Projects are unavailable.",
          }),
        },
      );
    });

    expect(screen.getByText("Projects unavailable")).toBeTruthy();
    expect(screen.getByText("Hecate could not load projects. Retry to check again.")).toBeTruthy();
    expect(screen.queryByText("Loading projects…")).toBeNull();
    expect(screen.queryByText("Checking available projects.")).toBeNull();
    expect(screen.queryByText("No projects yet")).toBeNull();
    expect(screen.queryByText(/Create a project for any durable work area/)).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toHaveClass("btn-primary");
    expect(screen.getByRole("button", { name: "Add" })).toHaveClass("btn-ghost");
  });

  it("keeps external catalog recovery focus stable and moves it to content on success", async () => {
    let startExternalRecovery!: () => Promise<ProjectCatalogLoadResult>;
    let resolveRecovery!: (value: { object: "projects"; data: ProjectRecord[] }) => void;
    vi.mocked(getProjects).mockReturnValueOnce(
      new Promise<{ object: "projects"; data: ProjectRecord[] }>((resolve) => {
        resolveRecovery = resolve;
      }),
    );
    const registerRecovery = (load: () => Promise<ProjectCatalogLoadResult>) => {
      startExternalRecovery = load;
    };
    const user = userEvent.setup();
    render(
      <>
        <ProjectCatalogExternalRecoveryProbe register={registerRecovery} />
        <ProjectImageOwnershipProbe />
        <ProjectNoticeProbe />
        <ProjectsView navigation={{ projectID: null, view: "overview", workItemID: null }} />
      </>,
      {
        wrapper: directWrapper({
          projects: [],
          loaded: false,
          catalogError: "Projects are unavailable.",
        }),
      },
    );

    const retryButton = screen.getByRole("button", { name: "Retry" });
    retryButton.focus();
    let recovery!: Promise<ProjectCatalogLoadResult>;
    act(() => {
      recovery = startExternalRecovery();
    });
    const retryingButton = await screen.findByRole("button", { name: "Retrying…" });
    expect(retryingButton).toBe(retryButton);
    expect(retryingButton).toHaveAttribute("aria-disabled", "true");
    expect(retryingButton).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Attach project test image" }));
    retryingButton.focus();
    await user.click(retryingButton);
    expect(getProjects).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Project notice")).toHaveTextContent("None");

    resolveRecovery({ object: "projects", data: [] });
    await act(async () => {
      await recovery;
    });

    expect(await screen.findByText("Projects loaded.")).toBeTruthy();
    const workspaceContent = screen.getByRole("region", { name: "Project workspace content" });
    await waitFor(() => expect(workspaceContent).toHaveFocus());
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  });

  it("preserves Retry focus when external catalog recovery fails", async () => {
    let startExternalRecovery!: () => Promise<ProjectCatalogLoadResult>;
    let rejectRecovery!: (reason: Error) => void;
    vi.mocked(getProjects).mockReturnValueOnce(
      new Promise<{ object: "projects"; data: ProjectRecord[] }>((_resolve, reject) => {
        rejectRecovery = reject;
      }),
    );
    const registerRecovery = (load: () => Promise<ProjectCatalogLoadResult>) => {
      startExternalRecovery = load;
    };
    render(
      <>
        <ProjectCatalogExternalRecoveryProbe register={registerRecovery} />
        <ProjectsView navigation={{ projectID: null, view: "overview", workItemID: null }} />
      </>,
      {
        wrapper: directWrapper({
          projects: [],
          loaded: false,
          catalogError: "Projects are unavailable.",
        }),
      },
    );

    const retryButton = screen.getByRole("button", { name: "Retry" });
    retryButton.focus();
    let recovery!: Promise<ProjectCatalogLoadResult>;
    act(() => {
      recovery = startExternalRecovery();
    });
    const retryingButton = await screen.findByRole("button", { name: "Retrying…" });
    expect(retryingButton).toBe(retryButton);
    expect(retryingButton).toHaveFocus();

    rejectRecovery(new Error("Projects are still unavailable."));
    await act(async () => {
      await recovery;
    });

    await waitFor(() => {
      const restoredRetry = screen.getByRole("button", { name: "Retry" });
      expect(restoredRetry).toBe(retryButton);
      expect(restoredRetry).toHaveFocus();
    });
    expect(screen.queryByText("Projects loaded.")).toBeNull();
  });

  it("keeps an operation failure visible during managed catalog recovery", async () => {
    await act(async () => {
      render(
        <ProjectsView navigation={{ projectID: null, view: "overview", workItemID: null }} />,
        {
          wrapper: directWrapper({
            projects: [],
            loaded: false,
            catalogError: "raw catalog failure",
            error: "Project rename failed.",
          }),
        },
      );
    });

    expect(screen.getByText("Projects unavailable")).toBeTruthy();
    expect(screen.getByRole("alert")).toHaveTextContent("Project rename failed.");
    expect(screen.queryByText("raw catalog failure")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("keeps unrelated operation feedback outside a locally owned create failure", async () => {
    let setProjectError!: (message: string) => void;
    function Harness() {
      const projectActions = useProjects().actions;
      setProjectError = projectActions.setError;
      return <ProjectsView navigation={{ projectID: null, view: "overview", workItemID: null }} />;
    }
    const actions = {
      ...createRuntimeConsoleActions(),
      createProject: vi.fn(async () => {
        throw new Error("create failed");
      }),
    };
    const state = createRuntimeConsoleFixture({ projects: [], activeProjectID: "" });
    const user = userEvent.setup();
    render(withRuntimeConsole(<Harness />, { state, actions }));

    await user.click(screen.getByRole("button", { name: "Add" }));
    act(() => setProjectError("select failed"));

    const dialog = screen.getByRole("dialog", { name: "Create project" });
    expect(screen.getByRole("alert")).toHaveTextContent("select failed");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).queryByText("select failed")).toBeNull();

    await user.type(within(dialog).getByLabelText("Name"), "Keep this draft");
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("create failed");
    expect(screen.getAllByText("create failed")).toHaveLength(1);
    expect(screen.getAllByText("select failed")).toHaveLength(1);
  });

  it("replaces a failed catalog state with one pending retry", async () => {
    let resolveRetry!: (value: { object: "projects"; data: ProjectRecord[] }) => void;
    vi.mocked(getProjects).mockReturnValueOnce(
      new Promise<{ object: "projects"; data: ProjectRecord[] }>((resolve) => {
        resolveRetry = resolve;
      }),
    );
    const user = userEvent.setup();
    render(
      <>
        <ProjectCatalogReloadProbe />
        <ProjectsView navigation={{ projectID: null, view: "overview", workItemID: null }} />
      </>,
      {
        wrapper: directWrapper({
          projects: [],
          loaded: false,
          catalogError: "Projects are unavailable.",
        }),
      },
    );

    const retryButton = screen.getByRole("button", { name: "Retry" });
    retryButton.focus();
    await user.click(retryButton);
    await waitFor(() => {
      expect(screen.queryByText("Projects unavailable")).toBeNull();
      expect(screen.getAllByText("Loading projects…")).toHaveLength(2);
    });
    const retryingButton = screen.getByRole("button", { name: "Retrying…" });
    expect(retryingButton).toBe(retryButton);
    expect(retryingButton).toHaveAttribute("aria-disabled", "true");
    expect(retryingButton).toBeEnabled();
    expect(retryingButton).toHaveFocus();
    expect(retryingButton.closest('[role="status"]')).toBeNull();
    expect(screen.getByText("Retrying projects…").closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText("No projects yet")).toBeNull();
    expect(getProjects).toHaveBeenCalledTimes(1);

    resolveRetry({ object: "projects", data: [] });
    expect(await screen.findByText("No projects yet")).toBeTruthy();
    expect(await screen.findByText("Projects loaded.")).toBeTruthy();
    const workspaceContent = screen.getByRole("region", { name: "Project workspace content" });
    await waitFor(() => expect(workspaceContent).toHaveFocus());
    expect(screen.getByText("Add a project to begin")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();

    vi.mocked(getProjects).mockRejectedValueOnce(new Error("catalog unavailable again"));
    await user.click(screen.getByRole("button", { name: "Reload project catalog" }));
    expect(await screen.findByText("catalog unavailable again")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Projects loaded.")).toBeNull());
  });

  it("keeps retry focus when the catalog remains unavailable", async () => {
    let rejectRetry!: (reason: Error) => void;
    vi.mocked(getProjects).mockReturnValueOnce(
      new Promise<{ object: "projects"; data: ProjectRecord[] }>((_resolve, reject) => {
        rejectRetry = reject;
      }),
    );
    const user = userEvent.setup();
    render(<ProjectsView navigation={{ projectID: null, view: "overview", workItemID: null }} />, {
      wrapper: directWrapper({
        projects: [],
        loaded: false,
        catalogError: "Projects are unavailable.",
      }),
    });

    const retryButton = screen.getByRole("button", { name: "Retry" });
    retryButton.focus();
    await user.click(retryButton);
    const retryingButton = screen.getByRole("button", { name: "Retrying…" });
    expect(retryingButton).toBe(retryButton);
    expect(retryingButton).toHaveAttribute("aria-disabled", "true");
    expect(retryingButton).toBeEnabled();
    expect(retryingButton).toHaveFocus();

    rejectRetry(new Error("Projects are still unavailable."));
    await waitFor(() => {
      const restoredRetry = screen.getByRole("button", { name: "Retry" });
      expect(restoredRetry).toBe(retryButton);
      expect(restoredRetry).toBeEnabled();
      expect(restoredRetry).toHaveFocus();
      expect(
        screen.getByText("Projects could not be loaded. This link has been kept so you can retry."),
      ).toBeTruthy();
    });
    expect(screen.queryByText("Projects loaded.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(getProjects).toHaveBeenCalledTimes(1);
  });

  it("does not apply an explicit catalog retry after image ownership starts", async () => {
    resetProjectWorkMocks();
    let resolveRetry!: (value: { object: "projects"; data: ProjectRecord[] }) => void;
    vi.mocked(getProjects).mockReturnValueOnce(
      new Promise<{ object: "projects"; data: ProjectRecord[] }>((resolve) => {
        resolveRetry = resolve;
      }),
    );
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();
    render(
      <>
        <ProjectImageOwnershipProbe />
        <ProjectNoticeProbe />
        <ProjectsView navigation={{ projectID: project.id, view: "overview", workItemID: null }} />
      </>,
      {
        wrapper: directWrapper({
          projects: [project],
          loaded: false,
          catalogError: "Projects are unavailable.",
        }),
      },
    );

    const retryButton = await screen.findByRole("button", { name: "Retry" });
    await user.click(retryButton);
    await waitFor(() => expect(getProjects).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Attach project test image" }));
    await act(async () => {
      resolveRetry({ object: "projects", data: [] });
    });

    await waitFor(() => expect(retryButton).toHaveAccessibleName("Retry"));
    expect(screen.getByRole("link", { name: "Open project Hecate" })).toBeTruthy();
    expect(window.localStorage.getItem("hecate.project")).toBe(project.id);
    expect(screen.queryByText("Projects loaded.")).toBeNull();
    expect(screen.getByLabelText("Project notice")).toHaveTextContent(
      "Remove attached files before changing or deleting chat ownership.",
    );

    await user.click(retryButton);
    expect(getProjects).toHaveBeenCalledTimes(1);
  });

  it("keeps the Work queue visible for a missing routed work item without fetching another detail", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [hecateAssignment] }],
    });
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });

    render(
      withRuntimeConsole(
        <ProjectsView
          navigation={{ projectID: project.id, view: "work", workItemID: "work_missing" }}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    expect(
      await screen.findByText(
        "Work item not found in this project. Choose another item from the queue.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("region", { name: "Work coordination" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open work item Build cockpit UI" })).toBeTruthy();
    expect(getProjectWorkItem).not.toHaveBeenCalled();
    expect(getProjectAssignments).not.toHaveBeenCalled();
    expect(getProjectWorkItemReadiness).not.toHaveBeenCalled();
  });

  it("emits one destination when the operator changes project tabs", async () => {
    resetProjectWorkMocks();
    const onNavigate = vi.fn();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();

    render(
      withRuntimeConsole(
        <ProjectsView
          navigation={{ projectID: project.id, view: "overview", workItemID: null }}
          onNavigate={onNavigate}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    await screen.findByRole("region", { name: "Project overview" });
    onNavigate.mockClear();
    await user.click(screen.getByRole("tab", { name: "Timeline" }));

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith({
      projectID: project.id,
      view: "timeline",
      workItemID: null,
    });
  });

  it("emits one exact destination when the operator selects work", async () => {
    resetProjectWorkMocks();
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      title: "Document navigation behavior",
      brief: "Keep links shareable and restorable.",
      assignments: [],
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [hecateAssignment] }, secondWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item",
      data: workItemID === secondWorkItem.id ? secondWorkItem : workItem,
    }));
    vi.mocked(getProjectAssignments).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_assignments",
      data: workItemID === secondWorkItem.id ? [] : [hecateAssignment],
    }));
    const onNavigate = vi.fn();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const user = userEvent.setup();

    render(
      withRuntimeConsole(
        <ProjectsView
          navigation={{ projectID: project.id, view: "work", workItemID: workItem.id }}
          onNavigate={onNavigate}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    await screen.findByRole("article", { name: "Build cockpit UI work item" });
    onNavigate.mockClear();
    await user.click(
      screen.getByRole("link", { name: "Open work item Document navigation behavior" }),
    );

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith({
      projectID: project.id,
      view: "work",
      workItemID: secondWorkItem.id,
    });
  });

  it("restores route-driven tab focus without emitting operator navigation", async () => {
    resetProjectWorkMocks();
    const onNavigate = vi.fn();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const actions = createRuntimeConsoleActions();
    const route = (view: "memory" | "work") =>
      withRuntimeConsole(
        <ProjectsView
          navigation={{
            projectID: project.id,
            view,
            workItemID: view === "work" ? workItem.id : null,
          }}
          onNavigate={onNavigate}
        />,
        { state, actions },
      );
    const rendered = render(route("memory"));

    await screen.findByRole("region", { name: "Project memory" });
    const memoryTab = screen.getByRole("tab", { name: /Memory/ });
    memoryTab.focus();
    expect(memoryTab).toHaveFocus();
    onNavigate.mockClear();

    rendered.rerender(route("work"));

    const workTab = screen.getByRole("tab", { name: /Work/ });
    await waitFor(() => {
      expect(workTab).toHaveAttribute("aria-selected", "true");
      expect(workTab).toHaveFocus();
    });
    expect(onNavigate).not.toHaveBeenCalled();

    const settingsButton = screen.getByRole("button", {
      name: "Project settings",
    });
    settingsButton.focus();
    rendered.rerender(route("memory"));

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /Memory/ })).toHaveAttribute("aria-selected", "true");
      expect(settingsButton).toHaveFocus();
    });
    const restoredViewAnnouncement = await screen.findByText("Memory opened for Hecate.");
    const restoredViewStatus = restoredViewAnnouncement.closest('[role="status"]');
    expect(restoredViewStatus).not.toBeNull();
    expect(restoredViewStatus).toHaveAttribute("aria-live", "polite");
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("never announces a known project history destination as missing", async () => {
    resetProjectWorkMocks();
    const otherProject: ProjectRecord = {
      ...project,
      id: "proj_2",
      name: "Atlas",
    };
    const state = createRuntimeConsoleFixture({
      projects: [project, otherProject],
      activeProjectID: project.id,
    });
    const actions = createRuntimeConsoleActions();
    const route = (projectID: string) =>
      withRuntimeConsole(
        <ProjectsView
          navigation={{ projectID, view: "overview", workItemID: null }}
          onNavigate={vi.fn()}
        />,
        { state, actions },
      );
    const rendered = render(route(project.id));
    await screen.findByRole("region", { name: "Project overview" });
    const emittedText: string[] = [];
    const captureMutations: MutationCallback = (records) => {
      for (const record of records) {
        emittedText.push(record.target.textContent ?? "");
        for (const node of record.addedNodes) emittedText.push(node.textContent ?? "");
      }
    };
    const observer = new MutationObserver(captureMutations);
    observer.observe(rendered.container, { characterData: true, childList: true, subtree: true });

    rendered.rerender(route(otherProject.id));

    await waitFor(() => {
      expect(getProjectSetupReadiness).toHaveBeenLastCalledWith(otherProject.id);
    });
    captureMutations(observer.takeRecords(), observer);
    observer.disconnect();
    expect(emittedText.join(" ")).not.toContain("Project not found");
    expect(screen.queryByText("Project not found", { exact: true })).toBeNull();
  });

  it("announces exact same-view work-item history changes", async () => {
    resetProjectWorkMocks();
    const secondWorkItem: ProjectWorkItemRecord = {
      ...workItem,
      id: "work_2",
      title: "Document navigation behavior",
      brief: "Keep same-view history changes understandable.",
      assignments: [],
    };
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [] }, secondWorkItem],
    });
    vi.mocked(getProjectWorkItem).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item",
      data: workItemID === secondWorkItem.id ? secondWorkItem : workItem,
    }));
    vi.mocked(getProjectWorkItemReadiness).mockImplementation(async (_projectID, workItemID) => ({
      object: "project_work_item_readiness",
      data: workItemReadiness({ work_item_id: workItemID }),
    }));
    vi.mocked(getProjectAssignments).mockResolvedValue({
      object: "project_assignments",
      data: [],
    });
    const onNavigate = vi.fn();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });
    const actions = createRuntimeConsoleActions();
    const route = (workItemID: string) =>
      withRuntimeConsole(
        <ProjectsView
          navigation={{ projectID: project.id, view: "work", workItemID }}
          onNavigate={onNavigate}
        />,
        { state, actions },
      );
    const rendered = render(route(workItem.id));

    await screen.findByRole("article", { name: "Build cockpit UI work item" });
    expect(await screen.findByText("Work item opened: Build cockpit UI")).toBeTruthy();
    const settingsButton = screen.getByRole("button", { name: "Project settings" });
    settingsButton.focus();
    onNavigate.mockClear();

    rendered.rerender(route(secondWorkItem.id));
    expect(await screen.findByText("Work item opened: Document navigation behavior")).toBeTruthy();
    expect(
      await screen.findByRole("article", { name: "Document navigation behavior work item" }),
    ).toBeTruthy();

    rendered.rerender(route(workItem.id));
    expect(await screen.findByText("Work item opened: Build cockpit UI")).toBeTruthy();
    expect(await screen.findByRole("article", { name: "Build cockpit UI work item" })).toBeTruthy();
    expect(settingsButton).toHaveFocus();

    const workTab = screen.getByRole("tab", { name: /Work/ });
    workTab.focus();
    rendered.rerender(route(secondWorkItem.id));
    expect(await screen.findByText("Work item opened: Document navigation behavior")).toBeTruthy();
    expect(
      await screen.findByRole("article", { name: "Document navigation behavior work item" }),
    ).toBeTruthy();
    expect(workTab).toHaveFocus();

    rendered.rerender(route("work_missing"));
    const missingWorkNotice = await screen.findByText(
      "Work item not found in this project. Choose another item from the queue.",
    );
    expect(missingWorkNotice.closest('[role="status"]')).not.toBeNull();
    await waitFor(() => {
      expect(screen.queryByText("Work item opened in Hecate.")).toBeNull();
      expect(screen.queryByText("Opening linked work item in Hecate.")).toBeNull();
    });
    expect(workTab).toHaveFocus();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("resolves a pending work announcement after the project name refreshes", async () => {
    resetProjectWorkMocks();
    let resolveWorkItems!: (value: {
      object: "project_work_items";
      data: ProjectWorkItemRecord[];
    }) => void;
    vi.mocked(getProjectWorkItems).mockReturnValueOnce(
      new Promise<{ object: "project_work_items"; data: ProjectWorkItemRecord[] }>((resolve) => {
        resolveWorkItems = resolve;
      }),
    );
    window.localStorage.setItem("hecate.project", project.id);
    const user = userEvent.setup();

    function ProjectRefreshHarness() {
      const projects = useProjects();
      return (
        <>
          <button
            onClick={() =>
              projects.actions.setProjects((current) =>
                current.map((item) =>
                  item.id === project.id ? { ...item, name: "Hecate refreshed" } : item,
                ),
              )
            }
            type="button"
          >
            Refresh project name
          </button>
          <ProjectsView
            navigation={{ projectID: project.id, view: "work", workItemID: workItem.id }}
          />
        </>
      );
    }

    render(<ProjectRefreshHarness />, {
      wrapper: directWrapper({ projects: [project], loaded: true }),
    });

    expect(await screen.findByText("Opening linked work item in Hecate.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Refresh project name" }));
    await waitFor(() => {
      expect(screen.getAllByText("Hecate refreshed").length).toBeGreaterThan(0);
    });

    resolveWorkItems({
      object: "project_work_items",
      data: [{ ...workItem, assignments: [] }],
    });
    expect(await screen.findByText("Work item opened: Build cockpit UI")).toBeTruthy();
    expect(screen.queryByText("Opening linked work item in Hecate.")).toBeNull();
  });

  it("replaces a child route with Overview while the project is onboarding", async () => {
    resetProjectWorkMocks();
    vi.mocked(getProjectWorkItems).mockResolvedValue({
      object: "project_work_items",
      data: [],
    });
    vi.mocked(getProjectWorkRoles).mockResolvedValue({ object: "project_roles", data: [] });
    vi.mocked(getProjectSetupReadiness).mockResolvedValue({
      object: "project_setup_readiness",
      data: projectSetupReadinessData(project.id, {
        show_onboarding: true,
        setup_started: false,
        first_work_ready: false,
        summary: {
          work_item_count: 0,
          role_count: 0,
          skill_count: 0,
          enabled_context_source_count: 0,
          saved_memory_count: 0,
          pending_memory_candidate_count: 0,
          has_purpose: true,
          has_active_root: true,
          missing_defaults: false,
        },
      }),
    });
    const onNavigate = vi.fn();
    const state = createRuntimeConsoleFixture({
      projects: [project],
      activeProjectID: project.id,
    });

    render(
      withRuntimeConsole(
        <ProjectsView
          navigation={{ projectID: project.id, view: "skills", workItemID: null }}
          onNavigate={onNavigate}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    expect(await screen.findByRole("region", { name: "Project onboarding" })).toBeTruthy();
    await waitFor(() => {
      expect(onNavigate).toHaveBeenCalledTimes(1);
      expect(onNavigate).toHaveBeenCalledWith({ projectID: project.id }, "replace");
    });
    expect(screen.queryByRole("tablist", { name: "Project workspace views" })).toBeNull();
  });
});
