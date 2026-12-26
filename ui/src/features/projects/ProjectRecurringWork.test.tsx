import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProvidersAndModelsProvider } from "../../app/state/providersAndModels";
import {
  ApiError,
  createTeammateResponsibility,
  deleteTaskSchedule,
  getProjectRoster,
  getTask,
  getTasks,
  getTaskScheduleOccurrences,
  getTaskSchedules,
  getTeammateResponsibilities,
  upsertTaskSchedule,
} from "../../lib/api";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { TaskRecord, TaskScheduleRecord } from "../../types/task";
import { ProjectRecurringWork } from "./ProjectRecurringWork";

vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  createTeammateResponsibility: vi.fn(),
  getProjectRoster: vi.fn(),
  getTeammateResponsibilities: vi.fn(),
  getTask: vi.fn(),
  getTasks: vi.fn(),
  getTaskSchedules: vi.fn(),
  getTaskScheduleOccurrences: vi.fn(),
  upsertTaskSchedule: vi.fn(),
  deleteTaskSchedule: vi.fn(),
}));

const now = "2026-07-01T10:00:00Z";
const policy: AgentPresetRecord = {
  id: "review",
  name: "Reviewer",
  surface: "hecate_task",
  tools_enabled: true,
  writes_allowed: false,
  network_allowed: false,
  browser_interactions_allowed: false,
  approval_policy: "require",
  project_memory_policy: "inherit",
  context_source_policy: "inherit",
  provider_hint: "local",
  model_hint: "small",
};
const member = {
  project_id: "first",
  teammate_id: "tm",
  membership_revision: "m8",
  updated_at: now,
};
const task: TaskRecord = {
  id: "t",
  project_id: "first",
  title: "Look for regressions",
  prompt: "Review the changes.",
  status: "not_started",
  execution_kind: "agent_loop",
  workspace_mode: "ephemeral",
  teammate: { teammate_id: "tm", name: "Athena", role_id: "", membership_revision: "m8" },
  agent_preset_id: "review",
  agent_preset_tools_enabled: true,
  agent_preset_approval_policy: "require",
  sandbox_read_only: true,
  requested_provider: "local",
  requested_model: "small",
};
const schedule: TaskScheduleRecord = {
  id: "schedule",
  task_id: "t",
  kind: "cron",
  enabled: true,
  cron_expression: "0 9 * * 1-5",
  timezone: "UTC",
  created_at: now,
  updated_at: now,
  next_run_at: "2026-07-02T09:00:00Z",
};

function setup(overrides: Partial<React.ComponentProps<typeof ProjectRecurringWork>> = {}) {
  const root = {
    id: "r",
    path: "/project",
    kind: "local",
    active: true,
    created_at: now,
    updated_at: now,
  };
  const props: React.ComponentProps<typeof ProjectRecurringWork> = {
    label: "Athena",
    projectName: "First",
    member,
    roots: [
      root,
      { ...root, id: "inactive", path: "/inactive", active: false },
      { ...root, id: "invalid", path: "relative" },
    ],
    agentPresets: [
      policy,
      { ...policy, id: "chat", name: "Chat only", surface: "hecate_chat" },
      { ...policy, id: "off", name: "No tools", tools_enabled: false },
    ],
    providerOptions: [],
    agentPresetsError: "",
    onBack: vi.fn(),
    onOpenTask: vi.fn(),
    ...overrides,
  };
  const user = userEvent.setup();
  const view = render(
    <ProvidersAndModelsProvider>
      <ProjectRecurringWork {...props} />
    </ProvidersAndModelsProvider>,
  );
  return { user, props, view };
}

const button = (name: string) => screen.getByRole("button", { name });

async function enterForm(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(button("New recurring work")).toBeEnabled());
  await user.click(button("New recurring work"));
  await user.type(screen.getByLabelText("Task title"), task.title);
  await user.type(screen.getByLabelText("Instructions for each run"), task.prompt);
  await user.selectOptions(screen.getByLabelText("Work policy"), "review");
}

describe("Recurring teammate work", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getTeammateResponsibilities).mockResolvedValue({
      object: "teammate_responsibilities",
      data: [],
      has_more: false,
    });
    vi.mocked(createTeammateResponsibility).mockResolvedValue({ object: "task", data: task });
    vi.mocked(getTask).mockResolvedValue({ object: "task", data: task });
    vi.mocked(getTaskSchedules).mockResolvedValue({ object: "task_schedules", data: [] });
    vi.mocked(getTaskScheduleOccurrences).mockResolvedValue({
      object: "task_schedule_occurrences",
      data: [],
    });
  });

  it("watches only an explicit project Task and shows the matching failure history", async () => {
    vi.mocked(getTeammateResponsibilities).mockResolvedValueOnce({
      object: "teammate_responsibilities",
      data: [task],
      has_more: false,
    });
    const source = {
      ...task,
      id: "build",
      title: "Check builds",
      teammate: undefined,
      failure_trigger_source: true,
    };
    vi.mocked(getTasks).mockResolvedValueOnce({
      object: "tasks",
      data: [
        task,
        source,
        { ...source, id: "foreign", project_id: "second" },
        { ...source, id: "review", origin_kind: "teammate_review" },
        { ...task, id: "chat", origin_kind: "chat" },
        { ...task, id: "private", assignment_id: "assignment" },
      ],
    });
    vi.mocked(upsertTaskSchedule).mockResolvedValueOnce({
      object: "task_schedule",
      data: {
        ...schedule,
        kind: "task_failed",
        source_task_id: "build",
        cron_expression: undefined,
        next_run_at: undefined,
      },
    });
    vi.mocked(getTaskScheduleOccurrences).mockResolvedValueOnce({
      object: "task_schedule_occurrences",
      data: [
        {
          id: "occ",
          task_id: task.id,
          schedule_id: schedule.id,
          status: "started",
          claimed_at: now,
          scheduled_for: now,
          source_task_id: "build",
          source_run_id: "failed-build",
          run_id: "review",
        },
      ],
    });
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: "Review Look for regressions" }));
    await user.click(await screen.findByRole("button", { name: "Set schedule" }));
    expect(getTasks).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText("When a Task fails"));
    expect(getTasks).toHaveBeenCalledWith(200, member.project_id);
    expect(screen.queryByLabelText("Timezone")).not.toBeInTheDocument();
    expect(button("Save schedule")).toBeDisabled();
    await screen.findByRole("option", { name: "Check builds · build" });
    expect(screen.getAllByRole("option")).toHaveLength(2);
    await user.selectOptions(screen.getByLabelText("Watch project Task"), "build");
    await user.click(button("Save schedule"));
    expect(upsertTaskSchedule).toHaveBeenCalledWith(task.id, {
      kind: "task_failed",
      source_task_id: "build",
      timezone: "UTC",
      enabled: true,
    });
    await screen.findByText("When a project Task fails");
    await screen.findByText(/Last occurrence/);
    vi.mocked(getTasks).mockRejectedValueOnce(new Error("down"));
    await user.click(button("Edit schedule"));
    await screen.findByText(/Source Task build · Run failed-build/);
    await screen.findByText(/Could not load project Tasks/);
    expect(button("Save schedule")).toBeDisabled();
    await user.click(screen.getByLabelText(/Schedule enabled/));
    expect(button("Save schedule")).toBeEnabled();
  });

  it("requires explicit consent for another current member's active recurring reports and always allows pause", async () => {
    const reviewer = { ...task, report_trigger_reviewer: true, budget_micros_usd: 250000 };
    vi.mocked(getTeammateResponsibilities).mockResolvedValueOnce({
      object: "teammate_responsibilities",
      data: [reviewer],
      has_more: false,
    });
    vi.mocked(getTask).mockResolvedValueOnce({ object: "task", data: reviewer });
    const sender = { ...member, teammate_id: "hermes", membership_revision: "m2" };
    vi.mocked(getProjectRoster).mockResolvedValue({
      object: "project_roster",
      data: [member, sender],
    });
    const source = {
      ...task,
      id: "check",
      title: "Check changes",
      report_trigger_candidate: true,
      teammate: { teammate_id: "hermes", role_id: "", membership_revision: "m2", name: "Hermes" },
    };
    vi.mocked(getTasks).mockResolvedValueOnce({
      object: "tasks",
      data: [
        source,
        { ...source, id: "more" },
        { ...source, id: "paused" },
        { ...source, id: "review" },
        { ...source, id: "stale", teammate: { ...source.teammate, membership_revision: "m1" } },
        { ...source, id: "same", teammate: task.teammate },
        { ...source, id: "foreign", project_id: "other" },
      ],
    });
    const save = {
      kind: "teammate_report",
      source_task_id: "check",
      timezone: "UTC",
      enabled: true,
    } as const;
    vi.mocked(upsertTaskSchedule).mockResolvedValueOnce({
      object: "task_schedule",
      data: { ...schedule, ...save, cron_expression: undefined, next_run_at: undefined },
    });
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: "Review Look for regressions" }));
    await user.click(await screen.findByRole("button", { name: "Set schedule" }));
    vi.mocked(getTaskSchedules).mockResolvedValueOnce({
      object: "task_schedules",
      data: [
        { ...schedule, task_id: "check" },
        { ...schedule, task_id: "more", kind: "task_failed" },
        { ...schedule, task_id: "paused", enabled: false },
        { ...schedule, task_id: "review", kind: "teammate_report" },
        { ...schedule, task_id: "stale" },
      ],
    });
    await user.click(screen.getByLabelText("When a teammate reports"));
    await screen.findByRole("option", { name: "Hermes · Check changes · check" });
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByText(/1,600 characters/)).toBeVisible();
    expect(screen.getByText(/Ceiling per run: \$0.250000/)).toBeVisible();
    const select = screen.getByLabelText("Review reports from");
    const confirm = screen.getByLabelText(/Share future excerpts/);
    expect(confirm).toBeDisabled();
    await user.selectOptions(select, "more");
    await user.click(confirm);
    await user.selectOptions(select, "check");
    expect(confirm).not.toBeChecked();
    expect(button("Save schedule")).toBeDisabled();
    await user.click(confirm);
    await user.click(button("Save schedule"));
    expect(upsertTaskSchedule).toHaveBeenCalledWith(task.id, save);
    await screen.findByText("Automatic report review");
    vi.mocked(getTasks).mockRejectedValueOnce(new Error("down"));
    await user.click(button("Edit schedule"));
    await screen.findByText(/Could not load project Tasks/);
    await user.click(screen.getByLabelText(/Schedule enabled/));
    await user.click(button("Save schedule"));
    expect(upsertTaskSchedule).toHaveBeenLastCalledWith(task.id, { ...save, enabled: false });
  });

  it("creates an unscheduled Task, reviews the returned policy and retries only a rejected schedule", async () => {
    const { user, props } = setup();
    expect(getTeammateResponsibilities).toHaveBeenCalledWith(
      "first",
      "tm",
      "m8",
      expect.any(AbortSignal),
    );
    await enterForm(user);
    expect(
      screen.queryByRole("option", { name: /Chat only|No tools|inactive|relative/ }),
    ).toBeNull();
    await user.selectOptions(screen.getByLabelText("Workspace source"), "/project");
    expect(screen.getByText(/Ignored and untracked files/)).toBeVisible();
    await user.type(screen.getByLabelText(/Cost ceiling/), "0.15");
    vi.mocked(createTeammateResponsibility).mockResolvedValueOnce({
      object: "task",
      data: {
        ...task,
        working_directory: "/canonical",
        budget_micros_usd: 150000,
        agent_preset_approval_policy: "block",
        agent_preset_browser_allowed: true,
        agent_preset_browser_allowed_origins: ["https://example.test"],
      },
    });
    await user.click(button("Create Task for review"));
    expect(createTeammateResponsibility).toHaveBeenCalledWith("first", "tm", {
      expected_membership_revision: "m8",
      title: task.title,
      prompt: task.prompt,
      agent_preset_id: "review",
      source_root: "/project",
      budget_micros_usd: 150000,
    });
    expect(upsertTaskSchedule).not.toHaveBeenCalled();
    await screen.findByText("Not scheduled");
    expect(screen.getByText(/Fresh copy of \/canonical/)).toBeVisible();
    expect(screen.getByText(/approvals: block/)).toHaveTextContent("https://example.test");
    expect(screen.getByText(/Requested route/)).toHaveTextContent("local · small");
    expect(screen.getByText(/Ceiling per run/)).toHaveTextContent("$0.150");
    await user.click(button("Set schedule"));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByLabelText("Cron expression")).toHaveValue("0 9 * * 1-5");
    await user.click(button("Daily at 09:00"));
    expect(screen.getByLabelText("Cron expression")).toHaveValue("0 9 * * *");
    await user.click(button("Weekdays at 09:00"));
    expect(screen.getByLabelText("Cron expression")).toHaveValue("0 9 * * 1-5");
    vi.mocked(upsertTaskSchedule)
      .mockRejectedValueOnce(new ApiError("Invalid cron expression", 400))
      .mockResolvedValueOnce({ object: "task_schedule", data: schedule });
    await user.click(button("Save schedule"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid cron expression");
    await user.click(button("Save schedule"));
    await screen.findByText(/Next ·/);
    expect(createTeammateResponsibility).toHaveBeenCalledTimes(1);
    expect(upsertTaskSchedule).toHaveBeenCalledTimes(2);
    await user.click(button("Open Task"));
    expect(props.onOpenTask).toHaveBeenCalledWith("t");
  });

  it("preserves the draft when dismissing a picker or pressing Enter without a match", async () => {
    const { user } = setup();
    await enterForm(user);
    expect(button("Create Task for review")).toBeEnabled();
    const provider = button("local");
    await user.click(provider);
    const providerOption = await screen.findByRole("option", { name: "local" });
    providerOption.focus();
    await user.keyboard("{Escape}");
    expect(provider).toHaveFocus();
    const model = button("Model picker: small");
    await user.click(model);
    const input = screen.getByRole("textbox", { name: "Filter models" });
    await user.type(input, "unavailable{Enter}");
    expect(screen.getByText("No models match")).toBeVisible();
    expect(createTeammateResponsibility).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}{Escape}");
    expect(model).toHaveFocus();
    expect(screen.getByLabelText("Task title")).toHaveValue(task.title);
    expect(screen.getByLabelText("Instructions for each run")).toHaveValue(task.prompt);
  });

  it("checks UTF-8 bytes and requires a model for a provider-only policy", async () => {
    const { user } = setup({ agentPresets: [{ ...policy, model_hint: undefined }] });
    await enterForm(user);
    expect(screen.getByText("Choose a model for this provider.")).toBeVisible();
    expect(button("Create Task for review")).toBeDisabled();
    await user.click(screen.getByLabelText("Instructions for each run"));
    await user.paste("é".repeat(4096));
    expect(screen.getByRole("alert")).toHaveTextContent("8,192");
  });

  it("blocks resubmission when Task creation has an unknown outcome", async () => {
    vi.mocked(createTeammateResponsibility).mockRejectedValueOnce(new Error("network"));
    const { user } = setup();
    await enterForm(user);
    await user.click(button("Create Task for review"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Return to the list");
    expect(button("Create Task for review")).toBeDisabled();
    expect(createTeammateResponsibility).toHaveBeenCalledWith("first", "tm", {
      expected_membership_revision: "m8",
      title: task.title,
      prompt: task.prompt,
      agent_preset_id: "review",
    });
    await user.click(button("Back to list"));
    expect(getTeammateResponsibilities).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["an older membership", { teammate: { ...task.teammate!, membership_revision: "m7" } }],
    ["a different role", { teammate: { ...task.teammate!, role_id: "writer" } }],
    ["a Chat", { origin_kind: "chat", origin_id: "session" }],
    ["a project assignment", { assignment_id: "assignment" }],
  ])("does not allow scheduling work from %s", async (_, mismatch) => {
    vi.mocked(getTeammateResponsibilities).mockResolvedValueOnce({
      object: "teammate_responsibilities",
      data: [task],
      has_more: true,
    });
    vi.mocked(getTask).mockResolvedValueOnce({
      object: "task",
      data: { ...task, ...mismatch },
    });
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: "Review Look for regressions" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("do not match");
    expect(button("Set schedule")).toBeDisabled();
  });

  it("shows a recent occurrence only for the selected schedule and Task", async () => {
    vi.mocked(getTeammateResponsibilities).mockResolvedValueOnce({
      object: "teammate_responsibilities",
      data: [task],
      has_more: false,
    });
    vi.mocked(getTaskSchedules).mockResolvedValue({ object: "task_schedules", data: [schedule] });
    const occurrence = {
      id: "latest",
      task_id: task.id,
      schedule_id: schedule.id,
      scheduled_for: now,
      claimed_at: now,
      status: "skipped",
    } as const;
    vi.mocked(getTaskScheduleOccurrences).mockResolvedValueOnce({
      object: "task_schedule_occurrences",
      data: [
        { ...occurrence, task_id: "other", status: "started" },
        { ...occurrence, schedule_id: "earlier", status: "failed" },
        occurrence,
      ],
    });
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: "Review Look for regressions" }));
    expect(await screen.findByText(/Last occurrence/)).toHaveTextContent("skipped");
  });

  it("requires a fresh read after an ambiguous schedule save, then allows removal without recreating the Task", async () => {
    vi.mocked(getTeammateResponsibilities).mockResolvedValueOnce({
      object: "teammate_responsibilities",
      data: [task],
      has_more: false,
    });
    vi.mocked(getTaskSchedules).mockResolvedValue({ object: "task_schedules", data: [schedule] });
    vi.mocked(upsertTaskSchedule).mockRejectedValueOnce(new Error("network"));
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: "Review Look for regressions" }));
    await user.click(await screen.findByRole("button", { name: "Edit schedule" }));
    await user.click(screen.getByLabelText(/Schedule enabled/));
    await user.click(button("Save schedule"));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be confirmed");
    expect(button("Set schedule")).toBeDisabled();
    await user.click(button("Refresh Task"));
    await user.click(await screen.findByRole("button", { name: "Edit schedule" }));
    await user.click(button("Remove schedule"));
    await user.click(button("Confirm remove"));
    await screen.findByText("Not scheduled");
    expect(deleteTaskSchedule).toHaveBeenCalledWith("t");
    expect(createTeammateResponsibility).not.toHaveBeenCalled();
  });

  it("retires a delayed listing without issuing schedule reads", async () => {
    let resolve!: (value: Awaited<ReturnType<typeof getTeammateResponsibilities>>) => void;
    vi.mocked(getTeammateResponsibilities).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const { view } = setup();
    view.unmount();
    expect(vi.mocked(getTeammateResponsibilities).mock.calls[0][3]?.aborted).toBe(true);
    await act(async () =>
      resolve({ object: "teammate_responsibilities", data: [task], has_more: false }),
    );
    expect(getTaskSchedules).not.toHaveBeenCalled();
  });
});
