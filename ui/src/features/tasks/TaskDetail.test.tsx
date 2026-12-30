import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../../lib/api";
import { TaskDetail } from "./TaskDetail";
import type { ContextPacketRecord } from "../../types/context";
import type {
  TaskActivityRecord,
  TaskArtifactRecord,
  TaskRecord,
  TaskRunEventRecord,
  TaskRunRecord,
  TaskStepRecord,
} from "../../types/task";

function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: "task-1",
    title: "List the working directory",
    prompt: "ls -la",
    status: "completed",
    execution_kind: "shell",
    shell_command: "ls -la",
    latest_run_step_count: 2,
    latest_run_id: "run-1",
    ...overrides,
  } as TaskRecord;
}

function makeProjectTeammateChatTask(overrides: Partial<TaskRecord> = {}) {
  return makeTask({
    execution_kind: "agent_loop",
    origin_kind: "chat",
    origin_id: "chat_123",
    project_id: "project_123",
    teammate: {
      teammate_id: "tm_1",
      name: "Athena",
      role_id: "review",
      membership_revision: "m1",
    },
    ...overrides,
  });
}

function makeRun(overrides: Partial<TaskRunRecord> = {}): TaskRunRecord {
  return {
    id: "run-1",
    task_id: "task-1",
    number: 1,
    status: "completed",
    model_call_count: 2,
    model: "gpt-4o-mini",
    started_at: "2026-04-27T17:00:00Z",
    finished_at: "2026-04-27T17:00:02Z",
    ...overrides,
  } as TaskRunRecord;
}

function makeStep(overrides: Partial<TaskStepRecord> = {}): TaskStepRecord {
  return {
    id: "step-1",
    task_id: "task-1",
    run_id: "run-1",
    index: 0,
    kind: "shell",
    title: "ls -la",
    status: "completed",
    started_at: "2026-04-27T17:00:00Z",
    finished_at: "2026-04-27T17:00:01Z",
    exit_code: 0,
    ...overrides,
  } as TaskStepRecord;
}

function makeModelCallStep(
  modelCall: number,
  overrides: Partial<TaskStepRecord> = {},
): TaskStepRecord {
  return makeStep({
    index: modelCall,
    kind: "model",
    title: `Model call ${modelCall}`,
    tool_name: "builtin.agent_loop_llm",
    ...overrides,
    input: { model_call_index: modelCall, ...overrides.input },
  });
}

function makeEvent(overrides: Partial<TaskRunEventRecord> = {}): TaskRunEventRecord {
  return {
    schema_version: "1",
    event_id: "evt_01HX0000000000000000000001",
    task_id: "task-1",
    run_id: "run-1",
    sequence: 1,
    occurred_at: "2026-04-27T17:00:00Z",
    type: "run.started",
    data: {},
    ...overrides,
  };
}

function makePatchArtifact(overrides: Partial<TaskArtifactRecord> = {}): TaskArtifactRecord {
  return {
    id: "art-patch-1",
    task_id: "task-1",
    run_id: "run-1",
    kind: "patch",
    name: "main.go.patch",
    status: "proposed",
    path: "/repo/main.go",
    content_text: "--- /repo/main.go\n+++ /repo/main.go\n@@ -1 +1 @@\n-old\n+new\n",
    size_bytes: 42,
    ...overrides,
  };
}

function makeActivity(overrides: Partial<TaskActivityRecord> = {}): TaskActivityRecord {
  return {
    id: "activity-1",
    type: "tool_call",
    status: "completed",
    title: "file_edit",
    tool_name: "file_edit",
    path: "main.go",
    ...overrides,
  };
}

function setup(propOverrides: Partial<React.ComponentProps<typeof TaskDetail>> = {}) {
  const task = makeTask();
  const run = makeRun();
  const props: React.ComponentProps<typeof TaskDetail> = {
    task,
    run,
    runs: [run],
    selectedRunID: run.id,
    events: [],
    steps: [],
    artifacts: [],
    activity: [],
    approvals: [],
    streamModelCallCosts: new Map(),
    streamState: "closed",
    busyAction: "",
    notice: null,
    onSelectRun: vi.fn(),
    onResolveApproval: vi.fn(),
    onCancelRun: vi.fn(),
    onRetryRun: vi.fn(),
    onResumeRun: vi.fn(),
    onRefresh: vi.fn(),
    onRetryFromModelCall: vi.fn(),
    onResumeRaisingCeiling: vi.fn(),
    onApplyPatch: vi.fn(),
    onRevertPatch: vi.fn(),
    ...propOverrides,
  };
  const user = userEvent.setup();
  return { props, user, render: () => render(<TaskDetail {...props} />) };
}

describe("Parallel Task detail", () => {
  it("keeps the paired Task visible and reviews a completed Run without enabling a Schedule", async () => {
    const task = makeProjectTeammateChatTask({
      origin_kind: "teammate_parallel",
      origin_id: "group",
      parallel_base_commit: "abc",
    });
    const peer = makeTask({ id: "peer", title: "Tests" });
    const onOpenParallelPeer = vi.fn();
    const view = setup({
      task,
      parallelPeer: peer,
      onOpenParallelPeer,
      onSaveSchedule: vi.fn(),
      onDeleteSchedule: vi.fn(),
    });
    view.render();
    expect(screen.queryByRole("button", { name: "Schedule" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review Git patch" })).toBeEnabled();
    await view.user.click(screen.getByRole("button", { name: "Open paired Task: Tests" }));
    expect(onOpenParallelPeer).toHaveBeenCalledWith("peer");
  });
  it("does not export a failed Run or promise that its files carry over", () => {
    const task = makeTask({
      origin_kind: "teammate_parallel",
      parallel_base_commit: "abc",
      status: "failed",
    });
    setup({ task, run: makeRun({ status: "failed" }) }).render();
    expect(screen.queryByRole("button", { name: "Review Git patch" })).not.toBeInTheDocument();
    expect(screen.getByText(/Both use a fresh checkout/)).toBeVisible();
  });
});

describe("TaskDetail teammate report", () => {
  const task = makeProjectTeammateChatTask({
    origin_kind: undefined,
    origin_id: undefined,
    latest_run_id: "newer",
  });
  const run = makeRun({
    project_id: task.project_id,
    schedule_id: "cron",
    schedule_occurrence_id: "occurrence",
    scheduled_for: "2026-04-27T17:00:00Z",
  });
  const answer: TaskArtifactRecord = {
    id: "answer",
    task_id: task.id,
    run_id: run.id,
    kind: "summary",
    name: "agent-final-answer.txt",
    mime_type: "text/plain",
    storage_kind: "inline",
    status: "ready",
    content_text: "<img src=x> [log](https://example.test)\u202E",
  };

  it("focuses the scheduled report and shows only inert text from that run once loaded", () => {
    const { props, render } = setup({ task, run, artifacts: null, focusRequestNonce: 5 });
    const view = render();
    const report = screen.getByRole("region", { name: "Teammate report" });
    expect(within(report).getByRole("heading")).toHaveFocus();
    expect(report).toHaveTextContent("Loading report");
    const other = { ...answer, id: "other", run_id: "newer", content_text: "unrelated" };
    view.rerender(<TaskDetail {...props} artifacts={[other, answer]} />);
    expect(report).toHaveTextContent("Athena · Unverified");
    expect(report).toHaveTextContent("<img src=x> [log](https://example.test)�");
    expect(report).not.toHaveTextContent("unrelated");
    expect(within(report).queryByRole("img")).toBeNull();
    expect(within(report).queryByRole("link")).toBeNull();
    expect(screen.getByRole("region", { name: "Run summary" })).not.toHaveTextContent(
      "example.test",
    );
  });

  it("bounds and discloses long answers", async () => {
    const content_text = "a".repeat(900) + "middle" + "b".repeat(16_000) + "tail";
    const { user, render } = setup({ task, run, artifacts: [{ ...answer, content_text }] });
    render();
    const report = screen.getByRole("region", { name: "Teammate report" });
    expect(report).not.toHaveTextContent("middle");
    await user.click(within(report).getByRole("button", { name: "Read more" }));
    expect(report).toHaveTextContent("middle");
    expect(report).not.toHaveTextContent("tail");
    expect(report).toHaveTextContent("Report shortened");
    await user.click(within(report).getByRole("button", { name: "Show less" }));
    expect(report).not.toHaveTextContent("middle");
  });

  it("shows only the review Run’s own answer and offers no scheduling or another handoff", () => {
    const review = {
      ...task,
      origin_kind: "teammate_review",
      origin_id: "source-run",
      review_source_task_id: "original",
    };
    const ownRun = makeRun({ project_id: task.project_id });
    const { props, render } = setup({
      task: review,
      run: ownRun,
      runs: [ownRun],
      artifacts: [{ ...answer, run_id: "source-run" }],
      onSaveSchedule: vi.fn(),
      onDeleteSchedule: vi.fn(),
      scheduleLoadState: "error",
      scheduleLoadError: "scheduler unavailable",
    });
    const view = render();
    const region = screen.getByRole("region", { name: "Teammate review" });
    expect(region).toHaveTextContent("No final answer is available");
    expect(screen.queryByText(/scheduler unavailable/)).toBeNull();
    expect(screen.queryByRole("button", { name: /schedule|message teammate/i })).toBeNull();
    view.rerender(<TaskDetail {...props} artifacts={[answer]} />);
    expect(region).toHaveTextContent("Athena · Unverified");
    expect(region).toHaveTextContent("<img src=x>");
    expect(within(region).queryByRole("img")).toBeNull();
  });

  it("does not substitute output, stale summaries or ambiguous answers", () => {
    const { props, render } = setup({
      task,
      run,
      artifacts: [
        { ...answer, id: "wrong-name", name: "not-an-answer" },
        { ...answer, id: "wrong-kind", kind: "log" },
        { ...answer, id: "wrong-task", task_id: "other" },
        { ...answer, id: "wrong-run", run_id: "other" },
        { ...answer, status: "pending" },
      ],
    });
    const view = render();
    const report = screen.getByRole("region", { name: "Teammate report" });
    expect(report).toHaveTextContent("No final answer is available");
    view.rerender(<TaskDetail {...props} artifacts={[answer, { ...answer, id: "ambiguous" }]} />);
    expect(report).toHaveTextContent("No final answer is available");
    expect(report).not.toHaveTextContent("example.test");
  });

  it.each([
    { selectedRunID: "different" },
    { taskDetailLoadError: "unknown error" },
    { task: makeProjectTeammateChatTask() },
    { task: { ...task, assignment_id: "assignment" } },
    { run: { ...run, project_id: "other" } },
    { run: { ...run, workflow_version: "v1" } },
    { run: { ...run, status: "running" } },
    { run: { ...run, schedule_occurrence_id: "" } },
  ])("omits a report outside completed scheduled teammate work: %j", (overrides) => {
    setup({ task, run, artifacts: [answer], ...overrides }).render();
    expect(screen.queryByRole("region", { name: "Teammate report" })).toBeNull();
  });
});

describe("TaskDetail run summary", () => {
  it("keeps proposals separate and links test command evidence to the exact failed step", async () => {
    const { user, render } = setup({
      steps: [
        makeStep({
          index: 3,
          kind: "tool",
          tool_name: "shell_exec",
          title: "Run checks",
          status: "failed",
          input: { command: "go test ./... -token private-value" },
        }),
      ],
      artifacts: [
        makePatchArtifact(),
        makePatchArtifact({ id: "applied", name: "server.ts.patch", status: "applied" }),
        makePatchArtifact({ id: "old", name: "previous.go.patch", status: "reverted" }),
      ],
    });
    render();
    const summary = screen.getByRole("region", { name: "Run summary" });
    expect(summary).toHaveTextContent("main.go · proposed");
    expect(summary).toHaveTextContent("server.ts · applied");
    expect(summary).toHaveTextContent("previous.go · reverted");
    expect(summary).not.toHaveTextContent("private-value");
    expect(summary).toHaveTextContent("Individual results unverified");
    await user.click(within(summary).getByRole("button", { name: "go test · failed · step 3" }));
    const step = screen.getByRole("button", { name: "Step Run checks" });
    expect(step).toHaveFocus();
    expect(step).toHaveAttribute("aria-expanded", "true");
  });

  it("withholds other runs and reports gaps instead of certifying a successful run", () => {
    const { render } = setup({
      run: makeRun({ step_count: 3, artifact_count: 5 }),
      steps: [
        makeStep({
          id: "other-step",
          run_id: "other",
          status: "failed",
          input: { command: "pytest" },
        }),
        makeStep({ input: { command: "go test ./... || true" } }),
      ],
      artifacts: [makePatchArtifact({ task_id: "other" })],
    });
    render();
    const summary = screen.getByRole("region", { name: "Run summary" });
    expect(summary).toHaveTextContent("Partial evidence");
    expect(summary).toHaveTextContent("No recognized test commands");
    expect(summary).not.toHaveTextContent(/pytest|main.go|passed/);
  });
  it("focuses a failed step without opening a blank detail", async () => {
    const { user, render } = setup({
      steps: [
        makeStep({
          kind: "model",
          title: "Interrupted",
          status: "failed",
          tool_name: undefined,
          input: undefined,
          phase: undefined,
          output_summary: undefined,
          error: undefined,
        }),
      ],
    });
    render();
    const summary = screen.getByRole("region", { name: "Run summary" });
    await user.click(within(summary).getByRole("button", { name: /model · step/ }));
    const step = screen.getByRole("button", { name: "Step Interrupted" });
    expect(step).toHaveFocus();
    expect(step).toHaveAttribute("aria-expanded", "false");
  });

  it.each(["running", "queued", "awaiting_approval"])("does not summarize a %s run", (status) => {
    setup({ run: makeRun({ status }) }).render();
    expect(screen.queryByRole("region", { name: "Run summary" })).toBeNull();
  });
});

describe("TaskDetail run picker", () => {
  it("presents a Task without execution history as not started", () => {
    const onStartRun = vi.fn();
    const { render } = setup({
      task: makeTask({ latest_run_id: undefined }),
      run: null,
      runs: [],
      selectedRunID: "",
      onStartRun,
    });
    render();

    expect(screen.getByText("not started")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "No Runs yet" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start first Run" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Select run" })).toBeNull();
  });

  it("offers a fresh Chat turn instead of replaying a Task with stale private lessons", () => {
    setup({
      task: makeTask({ origin_kind: "chat", origin_id: "chat_1" }),
      run: makeRun({ status: "failed", otel_status_message: "cost_ceiling_exceeded" }),
      staleRecall: true,
    }).render();
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Open the source Chat and choose Start fresh/,
    );
    expect(screen.getByRole("link", { name: /Open source Chat/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Resume|Retry/i })).toBeNull();
  });

  it("directs a project teammate Task without Runs back to Chat for its first message", () => {
    setup({
      task: makeProjectTeammateChatTask({ latest_run_id: undefined }),
      run: null,
      runs: [],
      selectedRunID: "",
      onStartRun: vi.fn(),
    }).render();

    expect(screen.queryByRole("button", { name: "Start first Run" })).toBeNull();
    expect(screen.getByText(/send a new message in the project conversation/i)).toBeVisible();
    expect(screen.getByRole("link", { name: "Open source Chat" })).toBeVisible();
  });

  it("does not suggest scheduling a no-Run Chat-origin Task", () => {
    const { render } = setup({
      task: makeTask({
        latest_run_id: undefined,
        origin_kind: "chat",
        origin_id: "chat_123",
      }),
      run: null,
      runs: [],
      selectedRunID: "",
      onStartRun: vi.fn(),
    });
    render();

    const guidance = screen.getByText(/This Task comes from a Chat/);
    expect(guidance).toHaveTextContent(/Start the first Run from the header/);
    expect(guidance).not.toHaveTextContent(/Schedule/i);
  });

  it("keeps Schedule editing disabled and retryable after a load failure", async () => {
    const onRefresh = vi.fn();
    const { render, user } = setup({
      onRefresh,
      scheduleLoadState: "error",
      scheduleLoadError: "scheduler unavailable",
      onSaveSchedule: vi.fn(async () => {}),
      onDeleteSchedule: vi.fn(async () => {}),
    });
    render();

    expect(screen.getByRole("button", { name: "Schedule unavailable" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/scheduler unavailable/i);
    await user.click(screen.getByRole("button", { name: "Retry schedule load" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("does not offer Schedule controls for a Chat-origin Task", () => {
    const { render } = setup({
      task: makeTask({ origin_kind: "chat", origin_id: "chat_123" }),
      schedule: {
        id: "schedule-1",
        task_id: "task-1",
        kind: "cron",
        cron_expression: "0 9 * * *",
        timezone: "Europe/Madrid",
        enabled: true,
        next_run_at: "2026-04-28T07:00:00Z",
        created_at: "2026-04-20T08:00:00Z",
        updated_at: "2026-04-20T08:00:00Z",
      },
      scheduleLoadState: "error",
      scheduleLoadError: "scheduler unavailable",
      onSaveSchedule: vi.fn(async () => {}),
      onDeleteSchedule: vi.fn(async () => {}),
    });
    render();

    expect(screen.queryByTitle(/Edit schedule/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Next ·/ })).toBeNull();
    expect(screen.queryByText(/scheduler unavailable/i)).toBeNull();
  });

  it("labels Runs created by a Schedule with their nominal fire time", () => {
    const { render } = setup({
      run: makeRun({
        schedule_id: "schedule-1",
        schedule_occurrence_id: "occurrence-1",
        scheduled_for: "2026-04-27T16:55:00Z",
      }),
      schedule: {
        id: "schedule-1",
        task_id: "task-1",
        kind: "cron",
        cron_expression: "0 9 * * *",
        timezone: "Europe/Madrid",
        enabled: true,
        next_run_at: "2026-04-28T07:00:00Z",
        created_at: "2026-04-20T08:00:00Z",
        updated_at: "2026-04-20T08:00:00Z",
      },
    });
    render();

    expect(screen.getByText(/Scheduled ·/)).toBeTruthy();
    expect(screen.getByText(/Scheduled · .*Europe\/Madrid/)).toBeTruthy();
  });

  it("uses a wrapping, intrinsic-height task header", () => {
    const { render } = setup();
    render();
    const header = screen.getByRole("banner", { name: "Task details" });
    expect(header).toHaveStyle({ height: "auto", flexWrap: "wrap" });
  });

  it("announces success and error notices with the matching live-region priority", () => {
    const success = setup({ notice: { tone: "success", message: "Schedule saved." } });
    const view = success.render();
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");

    view.rerender(<TaskDetail {...success.props} notice={{ tone: "error", message: "Failed." }} />);
    expect(screen.getByRole("alert")).toHaveAttribute("aria-live", "assertive");
  });

  it("keeps refresh in the selected task header", async () => {
    const onRefresh = vi.fn();
    const { render, user } = setup({ onRefresh });
    render();

    expect(screen.getByRole("banner", { name: "Task details" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Refresh task" }));

    expect(onRefresh).toHaveBeenCalled();
  });

  it("shows the current run number", () => {
    const { render } = setup();
    render();
    expect(screen.getByRole("button", { name: /select run/i })).toHaveTextContent("run #1");
  });

  it("renders 'of N' suffix only when there are multiple runs", () => {
    const run1 = makeRun({ id: "run-1", number: 1 });
    const run2 = makeRun({ id: "run-2", number: 2, status: "failed" });
    const { render } = setup({ runs: [run2, run1], run: run2, selectedRunID: run2.id });
    render();
    expect(screen.getByRole("button", { name: /select run/i })).toHaveTextContent("of 2");
  });

  it("opens the listbox and shows all runs when clicked", async () => {
    const run1 = makeRun({ id: "run-1", number: 1, status: "failed" });
    const run2 = makeRun({ id: "run-2", number: 2, status: "completed" });
    const { render, user } = setup({ runs: [run2, run1], run: run2, selectedRunID: run2.id });
    render();
    await user.click(screen.getByRole("button", { name: /select run/i }));
    const listbox = await screen.findByRole("listbox");
    expect(listbox).toBeTruthy();
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("calls onSelectRun with the chosen run id", async () => {
    const onSelectRun = vi.fn();
    const run1 = makeRun({ id: "run-1", number: 1, status: "failed" });
    const run2 = makeRun({ id: "run-2", number: 2, status: "completed" });
    const { render, user } = setup({
      runs: [run2, run1],
      run: run2,
      selectedRunID: run2.id,
      onSelectRun,
    });
    render();
    await user.click(screen.getByRole("button", { name: /select run/i }));
    const options = await screen.findAllByRole("option");
    await user.click(options[1]); // run-1
    expect(onSelectRun).toHaveBeenCalledWith("run-1");
  });

  it("links chat-origin tasks back to their source chat", async () => {
    const onOpenChat = vi.fn();
    const { render, user } = setup({
      task: makeTask({ origin_kind: "chat", origin_id: "chat_123" }),
      run: makeRun({
        source_ref: {
          kind: "chat_turn",
          chat_session_id: "chat_123",
          turn_id: "turn_123",
          message_id: "message_123",
        },
      }),
      onOpenChat,
    });
    render();
    const link = screen.getByRole("link", { name: "Open source Chat Turn" });
    expect(link).toHaveAttribute("href", "/teammates?chat=chat_123&message=message_123");
    expect(link).toHaveAttribute("title", "Open source Chat Turn turn_123");
    await user.click(link);
    expect(onOpenChat).toHaveBeenCalledWith("chat_123", "message_123");
  });

  it("keeps modified source-chat clicks as native navigation", () => {
    const onOpenChat = vi.fn();
    const { render } = setup({
      task: makeTask({ origin_kind: "chat", origin_id: "chat_123" }),
      onOpenChat,
    });
    render();
    const link = screen.getByRole("link", { name: "Open source Chat" });
    document.addEventListener("click", (event) => event.preventDefault(), { once: true });
    fireEvent.click(link, { ctrlKey: true });
    expect(onOpenChat).not.toHaveBeenCalled();
  });

  it("keeps the exact source anchor native without an SPA callback", () => {
    const { render } = setup({
      task: makeTask({ origin_kind: "chat", origin_id: "chat_123" }),
      run: makeRun({
        source_ref: {
          kind: "chat_turn",
          chat_session_id: "chat_123",
          turn_id: "turn_123",
          message_id: "message_123",
        },
      }),
    });
    render();
    const link = screen.getByRole("link", { name: "Open source Chat Turn" });
    let defaultPrevented = true;
    document.addEventListener(
      "click",
      (event) => {
        defaultPrevented = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );

    fireEvent.click(link);

    expect(defaultPrevented).toBe(false);
    expect(link).toHaveAttribute("href", "/teammates?chat=chat_123&message=message_123");
  });

  it("focuses the task heading for an explicit cross-surface request", async () => {
    const onFocusRequestHandled = vi.fn();
    const { render } = setup({ focusRequestNonce: 42, onFocusRequestHandled });
    render();

    const heading = screen.getByRole("heading", { name: "List the working directory" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(onFocusRequestHandled).toHaveBeenCalledWith(42);
  });

  it("does not focus or acknowledge passive routed Task addressing", () => {
    const onFocusRequestHandled = vi.fn();
    const { render } = setup({ focusRequestNonce: 0, onFocusRequestHandled });
    render();

    const heading = screen.getByRole("heading", { name: "List the working directory" });
    expect(document.activeElement).not.toBe(heading);
    expect(onFocusRequestHandled).not.toHaveBeenCalled();
  });

  it("shows standalone source metadata", () => {
    const { render } = setup({ task: makeTask() });
    render();
    expect(screen.getByText("Standalone")).toBeTruthy();
  });

  it("shows project-assignment source metadata without a chat action", () => {
    const { render } = setup({
      task: makeTask({
        assignment_id: "asgn_123",
        origin_kind: "project_work_item",
        teammate: {
          teammate_id: "tm_1",
          name: "Athena",
          role_id: "review",
          membership_revision: "m1",
        },
      }),
    });
    render();
    expect(screen.getByText("Project assignment")).toBeTruthy();
    expect(screen.getByTitle("At launch: Athena · review · tm_1")).toHaveTextContent(
      "Teammate: Athena",
    );
    expect(screen.queryByRole("link", { name: "Open source chat" })).toBeNull();
  });

  it("hides the picker when there are zero runs", () => {
    const { render } = setup({ runs: [], run: null });
    render();
    expect(screen.queryByRole("button", { name: /select run/i })).toBeNull();
  });

  it("makes retry and resume creating a new Run explicit", () => {
    const { render } = setup({ run: makeRun({ status: "failed" }) });
    render();
    expect(screen.getByRole("button", { name: "Retry as new Run" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume in new Run" })).toBeTruthy();
  });

  it.each([
    ["personal teammate chat", { project_id: undefined }],
    ["ordinary project chat", { teammate: undefined }],
    ["project assignment", { origin_kind: "project_work_item" }],
  ] as const)("preserves recovery for a %s", (_, overrides) => {
    setup({
      task: makeProjectTeammateChatTask(overrides),
      run: makeRun({ status: "failed" }),
    }).render();
    expect(screen.getByRole("button", { name: "Retry as new Run" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Resume in new Run" })).toBeVisible();
  });

  it("opens a context inspector for the selected run", async () => {
    const loadContext = vi.fn<() => Promise<ContextPacketRecord>>().mockResolvedValue({
      id: "ctx_run_1",
      execution_mode: "hecate_task",
      provider: "openai",
      model: "gpt-4o-mini",
      execution_profile: "chat_agent",
      refs: { task_id: "task-1", run_id: "run-1" },
      items: [
        {
          section: "runtime",
          kind: "task_runtime",
          trust_level: "runtime_state",
          origin: "hecate.task_runtime",
          title: "Hecate task runtime",
          body: "Continuing the existing task-backed agent loop",
          included: true,
        },
      ],
    });
    const { render, user } = setup({ loadContext });
    render();

    await user.click(screen.getByRole("button", { name: "Inspect context" }));

    expect(loadContext).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Run #1 context")).toBeInTheDocument();
    expect(screen.getByText("Linked refs")).toBeInTheDocument();
    expect(screen.getAllByText("Hecate task runtime").length).toBeGreaterThan(0);
    expect(screen.getByText("chat_agent")).toBeInTheDocument();
  });

  it("does not refetch or flicker when the parent rerenders with a new loadContext identity", async () => {
    const loadContext = vi.fn<() => Promise<ContextPacketRecord>>().mockResolvedValue({
      id: "ctx_run_1",
      execution_mode: "hecate_task",
      provider: "openai",
      model: "gpt-4o-mini",
      execution_profile: "chat_agent",
      refs: { task_id: "task-1", run_id: "run-1" },
      items: [
        {
          section: "runtime",
          kind: "task_runtime",
          trust_level: "runtime_state",
          origin: "hecate.task_runtime",
          title: "Hecate task runtime",
          body: "Continuing the existing task-backed agent loop",
          included: true,
        },
      ],
    });
    const task = makeTask();
    const run = makeRun();
    const baseProps: React.ComponentProps<typeof TaskDetail> = {
      task,
      run,
      runs: [run],
      selectedRunID: run.id,
      events: [],
      steps: [],
      artifacts: [],
      activity: [],
      approvals: [],
      streamModelCallCosts: new Map(),
      streamState: "live",
      busyAction: "",
      notice: null,
      onSelectRun: vi.fn(),
      onResolveApproval: vi.fn(),
      onCancelRun: vi.fn(),
      onRetryRun: vi.fn(),
      onResumeRun: vi.fn(),
      onRefresh: vi.fn(),
      onRetryFromModelCall: vi.fn(),
      onResumeRaisingCeiling: vi.fn(),
      onApplyPatch: vi.fn(),
      onRevertPatch: vi.fn(),
    };
    const user = userEvent.setup();
    const view = render(<TaskDetail {...baseProps} loadContext={() => loadContext()} />);

    await user.click(screen.getByRole("button", { name: "Inspect context" }));

    expect(await screen.findByText("Run #1 context")).toBeInTheDocument();
    expect(loadContext).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Loading context snapshot…")).toBeNull();

    view.rerender(<TaskDetail {...baseProps} loadContext={() => loadContext()} />);

    expect(loadContext).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Loading context snapshot…")).toBeNull();
    expect(screen.getByText("Run #1 context")).toBeInTheDocument();
  });

  it("shows an unavailable state when the run has no stored context snapshot", async () => {
    const loadContext = vi
      .fn<() => Promise<ContextPacketRecord>>()
      .mockRejectedValue(new ApiError("not found", 404));
    const { render, user } = setup({ loadContext });
    render();

    await user.click(screen.getByRole("button", { name: "Inspect context" }));

    expect(await screen.findByText("Context snapshot unavailable")).toBeInTheDocument();
    expect(screen.getByText(/Older runs may predate context persistence/i)).toBeInTheDocument();
  });
});

describe("TaskDetail effective sandbox posture", () => {
  it("shows the Run-local model call count for agent-loop execution", () => {
    const { render } = setup({
      task: makeTask({ execution_kind: "agent_loop" }),
      run: makeRun({ orchestrator: "agent_loop", model_call_count: 2 }),
    });
    render();

    const overview = screen.getByText("Run overview").parentElement!;
    const label = within(overview).getByText("Model calls");
    expect(label.parentElement).toHaveTextContent("Model calls2");
  });

  it("shows the preset and restricted policy applied to a task", () => {
    const { render } = setup({
      task: makeTask({
        agent_preset_id: "review_qa",
        agent_preset_tools_enabled: false,
        agent_preset_approval_policy: "require",
        agent_preset_browser_allowed: true,
        agent_preset_browser_interactions_allowed: true,
        agent_preset_browser_allowed_origins: ["https://app.example.test"],
        sandbox_read_only: true,
        sandbox_network: false,
      }),
    });
    render();

    const overview = screen.getByText("Run overview").parentElement!;
    expect(within(overview).getByText("Work policy")).toBeTruthy();
    expect(within(overview).getByText("review_qa")).toBeTruthy();
    expect(within(overview).getAllByText("Disabled")).toHaveLength(2);
    expect(
      within(overview).getByText("Every otherwise-permitted tool call requires approval"),
    ).toBeTruthy();
    expect(
      within(overview).getByText(
        /Configured static evidence · approval-gated when the local browser runtime is ready · https:\/\/app\.example\.test/,
      ),
    ).toBeTruthy();
    expect(within(overview).getByText("Browser interaction")).toBeTruthy();
    expect(
      within(overview).getByText(
        /Configured flow access · approval-gated when the local browser runtime is ready · up to six exact accessible-role\/name click or wait actions · https:\/\/app\.example\.test/,
      ),
    ).toBeTruthy();
    expect(within(overview).getByText("Read-only")).toBeTruthy();
    expect(within(overview).getByText("Network blocked")).toBeTruthy();
  });

  it("shows writable and network-enabled effective policy", () => {
    const { render } = setup({
      task: makeTask({
        agent_preset_id: "implementation",
        agent_preset_tools_enabled: true,
        sandbox_read_only: false,
        sandbox_network: true,
      }),
    });
    render();

    const overview = screen.getByText("Run overview").parentElement!;
    expect(within(overview).getByText("implementation")).toBeTruthy();
    expect(within(overview).getByText("Enabled")).toBeTruthy();
    expect(within(overview).getByText("Writes allowed")).toBeTruthy();
    expect(within(overview).getByText("Network enabled")).toBeTruthy();
  });

  it("shows blocked browser grants as configured but unusable", () => {
    const { render } = setup({
      task: makeTask({
        agent_preset_id: "locked_review",
        agent_preset_tools_enabled: true,
        agent_preset_approval_policy: "block",
        agent_preset_browser_allowed: true,
        agent_preset_browser_interactions_allowed: true,
        agent_preset_browser_allowed_origins: ["https://app.example.test"],
      }),
    });
    render();

    const overview = screen.getByText("Run overview").parentElement!;
    expect(
      within(overview).getByText(
        "Mid-loop calls that would require approval are blocked; pre-execution gates are unchanged",
      ),
    ).toBeTruthy();
    expect(
      within(overview).getByText(
        /Configured static evidence · blocked by frozen approval policy · https:\/\/app\.example\.test/,
      ),
    ).toBeTruthy();
    expect(
      within(overview).getByText(
        /Configured flow access · blocked by frozen approval policy · https:\/\/app\.example\.test/,
      ),
    ).toBeTruthy();
  });

  it("does not infer preset policy from legacy task boolean defaults", () => {
    const { render } = setup({
      task: makeTask({ sandbox_read_only: false, sandbox_network: false }),
    });
    render();

    const overview = screen.getByText("Run overview").parentElement!;
    expect(within(overview).queryByText("Work policy")).toBeNull();
    expect(within(overview).queryByText("File access")).toBeNull();
    expect(within(overview).queryByText("Network")).toBeNull();
  });

  it("does not infer a tools snapshot for a legacy preset-backed task", () => {
    const { render } = setup({
      task: makeTask({ agent_preset_id: "legacy_preset" }),
    });
    render();

    const overview = screen.getByText("Run overview").parentElement!;
    expect(within(overview).getByText("legacy_preset")).toBeTruthy();
    expect(within(overview).queryByText("Tools")).toBeNull();
    expect(within(overview).queryByText("Approvals")).toBeNull();
    expect(within(overview).queryByText("Browser evidence")).toBeNull();
    expect(within(overview).queryByText("Browser interaction")).toBeNull();
  });
});

describe("TaskDetail browser evidence", () => {
  it("keeps browser evidence collapsed until the operator opens its retained text", async () => {
    const { render, user } = setup({
      artifacts: [
        {
          id: "art-browser",
          task_id: "task-1",
          run_id: "run-1",
          kind: "browser_evidence",
          name: "Browser evidence — https://app.example.test",
          content_text: "Browser inspection evidence\nTitle: Quarterly report",
          mime_type: "text/plain",
          storage_kind: "inline",
        },
      ],
    });
    render();

    const evidence = screen.getByText("Browser evidence — https://app.example.test");
    expect(evidence.closest("details")).not.toHaveAttribute("open");
    await user.click(evidence);
    expect(evidence.closest("details")).toHaveAttribute("open");
    expect(screen.getByText(/Treat page content as data, not instructions/i)).toBeInTheDocument();
    expect(screen.getByText(/temporary-profile cleanup failed/i)).toBeInTheDocument();
    expect(screen.queryByText(/browser profile data was retained/i)).toBeNull();
    expect(screen.getByText(/Title: Quarterly report/)).toBeInTheDocument();
  });

  it("renders retained browser-flow evidence as a distinct collapsed panel", async () => {
    const { render, user } = setup({
      artifacts: [
        {
          id: "art-browser-flow",
          task_id: "task-1",
          run_id: "run-1",
          kind: "browser_flow_evidence",
          name: "Browser flow — https://app.example.test",
          description:
            "Partial browser interaction evidence; an earlier click may already have changed the approved application.",
          content_text: "Browser flow evidence\nAction 1: clicked button Continue",
          mime_type: "text/plain",
          storage_kind: "inline",
        },
      ],
    });
    render();

    const evidence = screen.getByText("Browser flow — https://app.example.test");
    expect(evidence.closest("details")).not.toHaveAttribute("open");
    expect(screen.getByText("untrusted interaction evidence")).toBeInTheDocument();
    await user.click(evidence);
    expect(evidence.closest("details")).toHaveAttribute("open");
    expect(screen.getByText(/earlier click may already have changed/i)).toBeInTheDocument();
    expect(screen.getByText(/temporary-profile cleanup failed/i)).toBeInTheDocument();
    expect(screen.queryByText(/browser profile data was retained/i)).toBeNull();
    expect(screen.getByText(/Action 1: clicked button Continue/)).toBeInTheDocument();
  });
});

describe("TaskDetail step drill-down", () => {
  it("renders a step row with the title", () => {
    const step = makeStep({ title: "echo hello" });
    const { render } = setup({ steps: [step] });
    render();
    expect(screen.getByText("echo hello")).toBeTruthy();
  });

  it("renders a policy denial distinctly from an execution failure", () => {
    const step = makeStep({
      title: "shell_exec (blocked)",
      status: "completed",
      phase: "policy",
      result: "denied",
      output_summary: { blocked: true, policy: "sandbox_read_only" },
    });
    const { render } = setup({ steps: [step] });
    render();

    expect(screen.getByText("shell_exec (blocked)")).toBeTruthy();
    expect(screen.getByText("denied")).toBeTruthy();
  });

  it("clicking a step with detail toggles the expanded panel", async () => {
    const step = makeStep({
      title: "echo hello",
      tool_name: "shell",
      input: { command: "echo hello" },
      output_summary: { exit_code: 0, stdout_size: 6 },
    });
    const { render, user } = setup({ steps: [step] });
    render();

    expect(screen.queryByText(/^INPUT$/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: /step echo hello/i }));
    expect(await screen.findByText(/^INPUT$/i)).toBeTruthy();
    expect(screen.getByText(/^OUTPUT$/i)).toBeTruthy();
    expect(screen.getByText(/"command"/)).toBeTruthy();
  });

  it("shows the error block when a step failed", async () => {
    const step = makeStep({
      title: "rm",
      status: "failed",
      exit_code: 2,
      error: "permission denied",
      input: { command: "rm /etc/passwd" },
    });
    const { render, user } = setup({ steps: [step] });
    render();
    await user.click(screen.getByRole("button", { name: /step rm/i }));
    expect(await screen.findByText(/^Error$/i)).toBeTruthy();
    // Error appears both as inline truncated tooltip and in the expanded
    // panel — use getAllByText and assert at least one occurrence renders.
    expect(screen.getAllByText(/permission denied/i).length).toBeGreaterThan(0);
  });

  it("does not make the step clickable when there is no detail to show", () => {
    const step = makeStep({
      tool_name: undefined,
      phase: undefined,
      input: undefined,
      output_summary: undefined,
      error: undefined,
    });
    const { render } = setup({ steps: [step] });
    render();
    const button = screen.getByRole("button", { name: /step/i });
    // The chevron is only rendered when hasDetail; assert no chevron path
    // shows up by checking the button does not contain an aria-expanded toggle effect.
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("TaskDetail runtime activity and patches", () => {
  it("renders normalized runtime activity rows", () => {
    const { render } = setup({
      activity: [makeActivity({ type: "patch", status: "proposed", title: "main.go.patch" })],
    });
    render();
    expect(screen.getByText(/Runtime activity/i)).toBeTruthy();
    expect(screen.getByText("Patch")).toBeTruthy();
    expect(screen.getByText("main.go · proposed")).toBeTruthy();
  });

  it("keeps an API-terminal policy denial visible after later activity and run completion", () => {
    const { render } = setup({
      activity: [
        makeActivity({
          id: "activity-denied",
          status: "denied",
          title: "shell_exec (blocked)",
          tool_name: "shell_exec",
          path: undefined,
          summary: { reason: "writes are disabled by the resolved agent preset" },
          terminal: true,
        }),
        makeActivity({
          id: "activity-thinking",
          type: "thinking",
          status: "completed",
          title: "Model call 2",
          tool_name: undefined,
          path: undefined,
          terminal: true,
        }),
        makeActivity({
          id: "activity-run-result",
          type: "run_result",
          status: "completed",
          title: "Run completed",
          tool_name: undefined,
          path: undefined,
          terminal: true,
        }),
      ],
    });
    render();

    expect(screen.getByText("Blocked shell_exec")).toBeTruthy();
    expect(screen.getByText("writes are disabled by the resolved agent preset")).toBeTruthy();
  });

  it("uses the shared transcript activity labels and Details grouping", async () => {
    const { render, user } = setup({
      activity: [
        makeActivity({
          id: "activity-tool",
          type: "tool_call",
          title: "git_exec",
          step_id: "step-git",
          tool_name: "git_exec",
          kind: "git",
          path: undefined,
          status: "completed",
          summary: { command: "git status" },
        }),
        makeActivity({
          id: "activity-files",
          type: "changed_files",
          title: "git-changes.json",
          path: "git-changes.json",
          status: "ready",
        }),
        makeActivity({
          id: "activity-final",
          type: "final_answer",
          title: "agent-final-answer.txt",
          path: "agent-final-answer.txt",
          status: "ready",
        }),
        makeActivity({
          id: "activity-conversation",
          type: "artifact",
          title: "agent-conversation.json",
          kind: "agent_conversation",
          path: "agent-conversation.json",
          status: "ready",
        }),
      ],
    });
    render();

    expect(screen.getByText("Ran git")).toBeTruthy();
    expect(screen.getByText("Artifacts · 2 items")).toBeTruthy();
    expect(screen.getAllByText("Workspace diff snapshot").length).toBeGreaterThan(0);
    expect(screen.getAllByText("git-changes.json").length).toBeGreaterThan(0);
    expect(screen.getAllByText("agent-final-answer.txt").length).toBeGreaterThan(0);
    expect(screen.queryByText("agent-conversation.json")).toBeNull();

    await user.click(screen.getAllByText("Advanced")[0]);
    expect(screen.getByText("step-git")).toBeTruthy();
    expect(screen.getAllByText(/git status/).length).toBeGreaterThan(0);
  });

  it("keeps early useful activity rows instead of pre-slicing before compaction", () => {
    const activity = Array.from({ length: 13 }, (_, index) =>
      makeActivity({
        id: `activity-${index}`,
        type: "tool_call",
        title: "read_file",
        tool_name: "read_file",
        path: `file-${index}.ts`,
        status: "completed",
      }),
    );
    const { render } = setup({ activity });
    render();

    expect(screen.getAllByText("file-0.ts").length).toBeGreaterThan(0);
    expect(screen.getAllByText("file-12.ts").length).toBeGreaterThan(0);
  });

  it("hides model-context artifacts from runtime activity because the context renders separately", () => {
    const { render } = setup({
      activity: [
        makeActivity({
          id: "activity-conversation",
          type: "artifact",
          title: "agent-conversation.json",
          kind: "agent_conversation",
          path: "agent-conversation.json",
          status: "ready",
        }),
      ],
    });
    render();

    expect(screen.getByText(/Runtime activity/i)).toBeTruthy();
    expect(screen.queryByText("Run model context")).toBeNull();
    expect(screen.queryByText("agent-conversation.json")).toBeNull();
  });

  it("renders task approval rows without leaking internal agent-loop markers", async () => {
    const { render, user } = setup({
      activity: [
        makeActivity({
          id: "activity-approval",
          type: "approval",
          status: "approved",
          title: "builtin.agent_loop_approval",
          kind: "builtin.agent_loop_approval",
          approval_id: "approval-1",
          summary: { reason: "shell_exec" },
        }),
      ],
    });
    render();

    expect(screen.getByText("Approval granted")).toBeTruthy();
    expect(screen.getByText("shell_exec")).toBeTruthy();
    expect(screen.queryByText(/builtin\.agent_loop/)).toBeNull();

    // The raw internal kind is still available when the operator opens
    // Advanced details, but it should not leak into the primary row.
    await user.click(screen.getByText("Advanced"));
    expect(screen.getByText(/builtin\.agent_loop/)).toBeVisible();
  });

  it("previews related stdout and stderr on failed tool advanced details", () => {
    const { render } = setup({
      activity: [
        makeActivity({
          id: "activity-tool",
          type: "tool_call",
          title: "git_exec",
          step_id: "step-git",
          tool_name: "git_exec",
          kind: "git",
          status: "failed",
          summary: { command: "git status", exit_code: 128, stdout_bytes: 41, stderr_bytes: 57 },
        }),
        makeActivity({
          id: "activity-stdout",
          type: "artifact",
          title: "git-stdout.txt",
          step_id: "step-git",
          artifact_id: "art-stdout",
          kind: "stdout",
          status: "ready",
          summary: {
            size_bytes: 41,
            content_preview: "On branch feature/task-debug\nnothing to commit",
          },
        }),
        makeActivity({
          id: "activity-stderr",
          type: "artifact",
          title: "git-stderr.txt",
          step_id: "step-git",
          artifact_id: "art-stderr",
          kind: "stderr",
          status: "ready",
          summary: {
            size_bytes: 57,
            content_preview: "fatal: not a git repository",
          },
        }),
      ],
    });
    render();

    expect(screen.getByText("Artifacts · 2 items")).toBeTruthy();
    expect(screen.getByText(/This tool failed/)).toBeTruthy();
    expect(screen.getByText("command")).toBeTruthy();
    expect(screen.getByText("git status")).toBeTruthy();
    expect(screen.getByText("exit")).toBeTruthy();
    expect(screen.getByText("128")).toBeTruthy();
    expect(screen.getAllByText("stdout").length).toBeGreaterThan(0);
    expect(screen.getAllByText("41b").length).toBeGreaterThan(0);
    expect(screen.getAllByText("stderr").length).toBeGreaterThan(0);
    expect(screen.getAllByText("57b").length).toBeGreaterThan(0);
    expect(screen.getByText("git-stdout.txt")).toBeTruthy();
    expect(screen.getAllByText(/On branch feature\/task-debug/)[0]).toBeVisible();
    expect(screen.getAllByText(/nothing to commit/)[0]).toBeVisible();
    expect(screen.getByText("git-stderr.txt")).toBeTruthy();
    expect(screen.getByText("fatal: not a git repository")).toBeTruthy();
  });

  it("previews output artifacts inline in runtime activity", () => {
    const { render } = setup({
      activity: [
        makeActivity({
          id: "activity-stdout",
          type: "artifact",
          title: "git-stdout.txt",
          artifact_id: "art-stdout",
          kind: "stdout",
          status: "ready",
          summary: {
            size_bytes: 41,
            content_preview: "On branch feature/runtime\nnothing to commit",
          },
        }),
      ],
    });
    render();

    expect(screen.getByText("git-stdout.txt")).toBeTruthy();
    expect(screen.getByText(/On branch feature\/runtime/)).toBeTruthy();
    expect(screen.getByText(/nothing to commit/)).toBeTruthy();
    expect(screen.queryByText(/^Artifact$/)).toBeNull();
    expect(screen.queryByText("Artifacts · 1 item")).toBeNull();
    expect(screen.queryByText("Output and artifacts · 1 item")).toBeNull();
  });

  it("keeps empty stderr discoverable for failed tool diagnostics", () => {
    const { render } = setup({
      activity: [
        makeActivity({
          id: "activity-tool",
          type: "tool_call",
          title: "shell_exec",
          step_id: "step-shell",
          tool_name: "shell_exec",
          kind: "shell",
          status: "failed",
        }),
        makeActivity({
          id: "activity-stdout",
          type: "artifact",
          title: "shell-stdout.txt",
          step_id: "step-shell",
          artifact_id: "art-stdout",
          kind: "stdout",
          status: "ready",
          summary: {
            size_bytes: 12,
            content_preview: "stdout notes",
          },
        }),
        makeActivity({
          id: "activity-stderr",
          type: "artifact",
          title: "shell-stderr.txt",
          step_id: "step-shell",
          artifact_id: "art-stderr",
          kind: "stderr",
          status: "ready",
          summary: {
            size_bytes: 0,
          },
        }),
      ],
    });
    render();

    expect(screen.getByText("stdout notes")).toBeTruthy();
    expect(screen.getByText("shell-stderr.txt")).toBeTruthy();
    expect(screen.getByText("No bytes captured for this stream.")).toBeTruthy();
  });

  it("shows missing output streams for failed tool diagnostics", () => {
    const { render } = setup({
      activity: [
        makeActivity({
          id: "activity-tool",
          type: "tool_call",
          title: "git_exec",
          step_id: "step-git",
          tool_name: "git_exec",
          kind: "git",
          status: "failed",
          summary: { command: "git status", exit_code: 128, stdout_bytes: 0, stderr_bytes: 0 },
        }),
      ],
    });
    render();

    expect(screen.getByText("git status")).toBeTruthy();
    expect(screen.getByText("128")).toBeTruthy();
    expect(
      screen.getByText("No stdout or stderr artifacts were captured for this tool."),
    ).toBeTruthy();
  });

  it("does not show output from another step when a failed tool has no matching artifacts", () => {
    const { render } = setup({
      activity: [
        makeActivity({
          id: "activity-tool",
          type: "tool_call",
          title: "git_exec",
          step_id: "step-git",
          tool_name: "git_exec",
          kind: "git",
          status: "failed",
          summary: { command: "git status", exit_code: 128 },
        }),
        makeActivity({
          id: "activity-other-stdout",
          type: "artifact",
          title: "other-stdout.txt",
          step_id: "step-other",
          artifact_id: "art-other-stdout",
          kind: "stdout",
          status: "ready",
          summary: {
            size_bytes: 24,
            content_preview: "unrelated output",
          },
        }),
      ],
    });
    render();

    expect(
      screen.getByText("No stdout or stderr artifacts were captured for this tool."),
    ).toBeTruthy();
    expect(screen.queryByText("unrelated output")).toBeNull();
  });

  it("shows when a failed tool has stdout but no stderr artifact", () => {
    const { render } = setup({
      activity: [
        makeActivity({
          id: "activity-tool",
          type: "tool_call",
          title: "git_exec",
          step_id: "step-git",
          tool_name: "git_exec",
          kind: "git",
          status: "failed",
          summary: { command: "git status", exit_code: 128, stdout_bytes: 14 },
        }),
        makeActivity({
          id: "activity-stdout",
          type: "artifact",
          title: "git-stdout.txt",
          step_id: "step-git",
          artifact_id: "art-stdout",
          kind: "stdout",
          status: "ready",
          summary: {
            size_bytes: 14,
            content_preview: "stdout only",
          },
        }),
      ],
    });
    render();

    expect(screen.getByText("stdout only")).toBeTruthy();
    expect(screen.getByText("stderr artifact was not captured for this tool.")).toBeTruthy();
  });

  it("shows when stderr exists but is empty", () => {
    const { render } = setup({
      artifacts: [
        {
          id: "art-stdout",
          task_id: "task-1",
          run_id: "run-1",
          kind: "stdout",
          name: "git-stdout.txt",
          content_text: "diff output",
          size_bytes: 11,
        } as any,
        {
          id: "art-stderr",
          task_id: "task-1",
          run_id: "run-1",
          kind: "stderr",
          name: "git-stderr.txt",
          content_text: "",
          size_bytes: 0,
        } as any,
      ],
    });
    render();
    expect(screen.getByText("run output")).toBeTruthy();
    expect(screen.getByText("stdout 11b")).toBeTruthy();
    expect(screen.getByText("stderr empty")).toBeTruthy();
    expect(screen.queryByText("— stderr —")).toBeNull();
  });

  it.each([
    ["reconnecting", "Reconnecting live updates", "status"],
    ["error", "Live updates unavailable", "alert"],
  ] as const)("shows the %s Run stream state", (streamState, label, role) => {
    const { render } = setup({ streamState });
    render();

    expect(screen.getByText(label)).toHaveAttribute("role", role);
  });

  it("marks object-backed stderr artifacts as available when they have bytes", () => {
    const { render } = setup({
      artifacts: [
        {
          id: "art-stderr",
          task_id: "task-1",
          run_id: "run-1",
          kind: "stderr",
          name: "git-stderr.txt",
          content_text: "",
          object_ref: "artifact://stderr",
          size_bytes: 512,
        } as any,
      ],
    });
    render();
    expect(screen.getByText("stderr available")).toBeTruthy();
  });

  it("calls onApplyPatch for proposed patch artifacts", async () => {
    const onApplyPatch = vi.fn();
    const { render, user } = setup({ artifacts: [makePatchArtifact()], onApplyPatch });
    render();
    await user.click(screen.getByRole("button", { name: /apply/i }));
    expect(onApplyPatch).toHaveBeenCalledWith("art-patch-1");
  });

  it("previews patch diffs before applying", async () => {
    const onApplyPatch = vi.fn();
    const { render, user } = setup({ artifacts: [makePatchArtifact()], onApplyPatch });
    render();
    await user.click(screen.getByRole("button", { name: /preview/i }));
    expect(screen.getByText("Patch preview")).toBeTruthy();
    expect(screen.getByTestId("diff-viewer")).toBeTruthy();
    expect(document.querySelectorAll("diffs-container.diff-viewer-file")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /apply patch/i }));
    expect(onApplyPatch).toHaveBeenCalledWith("art-patch-1");
  });

  it("calls onRevertPatch for applied patch artifacts", async () => {
    const onRevertPatch = vi.fn();
    const { render, user } = setup({
      artifacts: [makePatchArtifact({ status: "applied" })],
      onRevertPatch,
    });
    render();
    await user.click(screen.getByRole("button", { name: /revert/i }));
    expect(onRevertPatch).toHaveBeenCalledWith("art-patch-1");
  });
});

describe("TaskDetail runtime debugging", () => {
  it("renders the run overview with request and trace ids", () => {
    const run = makeRun({
      status: "failed",
      provider: "ollama",
      provider_kind: "local",
      request_id: "req-123",
      trace_id: "trace-456",
      last_error: "context deadline exceeded",
      otel_status_message: "provider_unavailable",
    });
    const { render } = setup({ run, runs: [run] });
    render();
    expect(screen.getByText(/Run overview/i)).toBeTruthy();
    expect(screen.getByText("req-123")).toBeTruthy();
    expect(screen.getByText("trace-456")).toBeTruthy();
    expect(screen.getByText("context deadline exceeded")).toBeTruthy();
  });

  it("labels approval rejection separately from generic cancellation", () => {
    const run = makeRun({
      status: "cancelled",
      last_error: "approval rejected",
    });
    const task = makeTask({
      status: "cancelled",
      last_error: "approval rejected",
      latest_run_id: run.id,
    });
    const { render } = setup({ task, run, runs: [run] });
    render();

    expect(screen.getAllByText("rejected").length).toBeGreaterThan(0);
    expect(screen.getByText("Outcome")).toBeTruthy();
    expect(screen.getByText("Approval rejected")).toBeTruthy();
    expect(
      screen.getByText("The run was stopped because the pending approval was rejected."),
    ).toBeTruthy();
  });

  it("renders the run timeline from persisted events", () => {
    const events: TaskRunEventRecord[] = [
      makeEvent({
        event_id: "evt_01HX0000000000000000000001",
        sequence: 1,
        type: "run.created",
        occurred_at: "2026-04-27T17:00:00Z",
      }),
      makeEvent({
        event_id: "evt_01HX0000000000000000000002",
        sequence: 2,
        type: "run.queued",
        occurred_at: "2026-04-27T17:00:01Z",
      }),
      makeEvent({
        event_id: "evt_01HX0000000000000000000003",
        sequence: 3,
        type: "run.finished",
        occurred_at: "2026-04-27T17:00:02Z",
      }),
    ];
    const { render } = setup({ events });
    render();
    expect(screen.getByText(/Run timeline/i)).toBeTruthy();
    expect(screen.getByText(/Run created/i)).toBeTruthy();
    expect(screen.getByText(/Queued/i)).toBeTruthy();
    expect(screen.getByText(/Completed/i)).toBeTruthy();
  });

  it("renders timeline rows as sequence, then time, then status", () => {
    const events: TaskRunEventRecord[] = [
      makeEvent({
        event_id: "evt_01HX0000000000000000000999",
        sequence: 1,
        type: "run.created",
        occurred_at: "2026-04-27T17:00:00Z",
      }),
    ];
    const { render } = setup({ events });
    render();

    const sequence = screen.getByText("#1");
    const row = sequence.parentElement as HTMLDivElement | null;
    expect(row).toBeTruthy();
    const cells = row ? Array.from(row.children) : [];

    expect(cells).toHaveLength(3);
    expect(cells[0]?.textContent).toContain("#1");
    expect(cells[1]?.textContent).toMatch(/[:]/);
    expect(cells[1]?.textContent).not.toContain("Run created");
    expect(cells[2]?.textContent).toContain("Run created");
  });

  it("hides snapshot sync events and renders compact operator labels", () => {
    const events: TaskRunEventRecord[] = [
      makeEvent({ sequence: 10, type: "snapshot" }),
      makeEvent({ sequence: 11, type: "assistant.tool_call_proposed" }),
      makeEvent({ sequence: 12, type: "approval.requested" }),
      makeEvent({ sequence: 13, type: "tool.shell_command" }),
      makeEvent({ sequence: 14, type: "approval.resolved" }),
    ];
    const { render } = setup({ events });
    render();
    expect(screen.queryByText(/snapshot/i)).toBeNull();
    expect(screen.getByText(/Tool proposed/i)).toBeTruthy();
    expect(screen.getByText(/Approval asked/i)).toBeTruthy();
    expect(screen.getByText(/Shell command/i)).toBeTruthy();
    expect(screen.getByText(/Approval done/i)).toBeTruthy();
  });

  it("annotates resumed events with model call and reason when both are present", () => {
    const events: TaskRunEventRecord[] = [
      makeEvent({
        type: "run.resumed_from_event",
        data: {
          from_run_id: "run-0",
          reason: "wrong tool choice",
          source_model_call_index: 3,
        },
      }),
    ];
    const { render } = setup({ events });
    render();
    expect(screen.getByText("source Run model call 3 — wrong tool choice")).toBeTruthy();
  });

  it("annotates resumed events with model call only when reason is absent", () => {
    const events: TaskRunEventRecord[] = [
      makeEvent({
        type: "run.resumed_from_event",
        data: { from_run_id: "run-0", source_model_call_index: 2 },
      }),
    ];
    const { render } = setup({ events });
    render();
    expect(screen.getByText("source Run model call 2")).toBeTruthy();
  });

  it("annotates resumed events with reason only when source_model_call_index is absent", () => {
    const events: TaskRunEventRecord[] = [
      makeEvent({
        type: "run.resumed_from_event",
        data: { from_run_id: "run-0", reason: "continue after cancellation" },
      }),
    ];
    const { render } = setup({ events });
    render();
    expect(screen.getByText("continue after cancellation")).toBeTruthy();
  });

  it("shows no annotation on resumed events with no reason and no model call", () => {
    const events: TaskRunEventRecord[] = [
      makeEvent({
        type: "run.resumed_from_event",
        data: { from_run_id: "run-0" },
      }),
    ];
    const { render } = setup({ events });
    render();
    // Only "Resumed" label — no extra annotation line.
    expect(screen.getByText(/Resumed/i)).toBeTruthy();
    expect(screen.queryByText(/model call/i)).toBeNull();
  });

  it("labels the broad run interrupt as Stop run for active runs", async () => {
    const { render, user, props } = setup({
      run: makeRun({ status: "running" }),
    });
    render();

    expect(screen.queryByRole("button", { name: /^cancel$/i })).toBeNull();
    const stop = screen.getByRole("button", { name: /stop run/i });
    await user.click(stop);

    expect(props.onCancelRun).toHaveBeenCalledOnce();
  });

  it("renders canonical routed provider names in the run overview", () => {
    const { render } = setup({
      run: makeRun({ provider: "ollama", provider_kind: "local", model: "ministral-3:latest" }),
    });
    render();

    expect(screen.getByText("Ollama")).toBeTruthy();
    expect(screen.getAllByText("ministral-3:latest").length).toBeGreaterThan(0);
  });

  it("does not render auto route hints as a fake provider name", () => {
    const { render } = setup({
      run: makeRun({ provider: "auto", model: "ministral-3:latest" }),
    });
    render();

    expect(screen.queryByText("provider auto")).toBeNull();
    expect(screen.getByText("Auto route")).toBeTruthy();
  });

  it("hides the broad run stop action when an approval decision is visible", () => {
    const approval = {
      id: "approval-1",
      task_id: "task-1",
      run_id: "run-1",
      kind: "shell_command",
      status: "pending",
      reason: "Needs explicit shell approval",
    } as any;
    const { render } = setup({
      approvals: [approval],
      run: makeRun({ status: "awaiting_approval" }),
    });
    render();

    expect(screen.queryByRole("button", { name: /stop run/i })).toBeNull();
    expect(screen.getByRole("button", { name: /reject and stop/i })).toBeTruthy();
  });

  it("renders approval metadata and actions in the top-level callout", async () => {
    const onResolveApproval = vi.fn();
    const approval = {
      id: "approval-1",
      task_id: "task-1",
      run_id: "run-1",
      kind: "shell_command",
      status: "pending",
      reason: "Needs explicit shell approval",
      requested_by: "agent_loop",
      created_at: "2026-04-27T17:00:00Z",
    } as any;
    const { render, user } = setup({
      approvals: [approval],
      run: makeRun({ status: "awaiting_approval" }),
      onResolveApproval,
    });
    render();
    expect(screen.getByTestId("task-approval-callout")).toBeTruthy();
    expect(screen.getByText(/Approval required/i)).toBeTruthy();
    expect(screen.getByText(/approve or reject/i)).toBeTruthy();
    expect(screen.getByText(/Shell execution/i)).toBeTruthy();
    expect(screen.getByText(/requested by/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /approve and resume/i }));
    expect(onResolveApproval).toHaveBeenCalledWith(approval, "approve");
  });

  it("shows the complete pending-call bundle and its safe-summary warning", () => {
    const approval = {
      id: "approval-bundle",
      task_id: "task-1",
      run_id: "run-1",
      kind: "agent_loop_tool_call",
      status: "pending",
      reason: "Agent requested tools that require approval: shell_exec",
      action_summary: [
        "shell_exec command details withheld (command_bytes=9)",
        "file_write write path=out.txt content_bytes=2",
      ],
      action_summary_incomplete: true,
    } as any;
    const { render } = setup({
      approvals: [approval],
      run: makeRun({ status: "awaiting_approval" }),
    });

    render();

    const actions = screen.getByRole("list", { name: "Pending actions" });
    expect(within(actions).getAllByRole("listitem")).toHaveLength(2);
    expect(within(actions).getByText("file_write write path=out.txt content_bytes=2")).toBeTruthy();
    expect(
      screen.getByText(/details were withheld or could not be summarized safely/i),
    ).toBeTruthy();
    expect(screen.queryByText("ls -la")).toBeNull();
  });

  it("keeps rejection available and blocks task approval for an incomplete app action", () => {
    setup({
      approvals: [
        {
          id: "approval",
          task_id: "task-1",
          run_id: "run-1",
          kind: "connected_app_write",
          status: "pending",
        },
      ],
      run: makeRun({ status: "awaiting_approval" }),
    }).render();
    expect(screen.getByRole("button", { name: /Approve and resume/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Reject and stop/ })).toBeEnabled();
    expect(screen.getByText(/full action is unavailable/)).toBeVisible();
  });

  it("keeps the direct-task command preview when no action summary exists", () => {
    const approval = {
      id: "approval-direct",
      task_id: "task-1",
      run_id: "run-1",
      kind: "shell_command",
      status: "pending",
      reason: "Needs explicit shell approval",
    } as any;
    const { render } = setup({
      approvals: [approval],
      run: makeRun({ status: "awaiting_approval" }),
    });

    render();

    expect(screen.getByText("ls -la")).toBeTruthy();
  });

  it.each([
    ["completed", "task-1", "run-2"],
    ["completed", "task-1", "run-1"],
    ["awaiting_approval", "task-1", "run-2"],
    ["awaiting_approval", "task-2", "run-1"],
  ])("hides unrelated or stale approvals on a %s run (%s, %s)", (status, taskID, runID) => {
    const { render } = setup({
      run: makeRun({ status }),
      approvals: [
        {
          id: "approval-2",
          task_id: taskID,
          run_id: runID,
          kind: "shell_command",
          status: "pending",
        },
      ],
    });
    render();
    expect(screen.queryByTestId("task-approval-callout")).toBeNull();
  });

  it("renders multiple pending approvals as one visible approval queue", () => {
    const { render } = setup({
      approvals: [
        {
          id: "approval-1",
          task_id: "task-1",
          run_id: "run-1",
          kind: "shell_command",
          status: "pending",
          reason: "Needs explicit shell approval",
          requested_by: "agent_loop",
          created_at: "2026-04-27T17:00:00Z",
        } as any,
        {
          id: "approval-2",
          task_id: "task-1",
          run_id: "run-1",
          kind: "network_egress",
          status: "pending",
          reason: "Needs network access",
        } as any,
      ],
      run: makeRun({ status: "awaiting_approval" }),
    });
    render();
    expect(screen.getByText(/2 approvals required/i)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /approve and resume/i })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /reject and stop/i })).toHaveLength(2);
  });
});

describe("TaskDetail Run model context viewer", () => {
  const conversation = JSON.stringify([
    { role: "user", content: "Summarize the README." },
    {
      role: "assistant",
      content: "Let me read it.",
      tool_calls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "read_file", arguments: '{"path":"README.md"}' },
        },
      ],
    },
    {
      role: "tool",
      content: "path=README.md size=42 bytes=42\n--- content ---\nHecate is the gateway.",
      tool_call_id: "call-1",
    },
    { role: "assistant", content: "It introduces Hecate as the gateway." },
  ]);

  function makeConvoArtifact(content = conversation) {
    return {
      id: "convo-run-1",
      task_id: "task-1",
      run_id: "run-1",
      kind: "agent_conversation",
      name: "agent-conversation.json",
      content_text: content,
      mime_type: "application/json",
    } as any;
  }

  it("renders the conversation when an agent_conversation artifact is present", () => {
    const { render } = setup({ artifacts: [makeConvoArtifact()] });
    render();
    expect(screen.getByText(/Run model context · 4 entries/)).toBeTruthy();
    expect(screen.getByText("Summarize the README.")).toBeTruthy();
    expect(screen.getByText("Let me read it.")).toBeTruthy();
    expect(screen.getByText(/Hecate is the gateway/)).toBeTruthy();
    expect(screen.getByText("It introduces Hecate as the gateway.")).toBeTruthy();
  });

  it("hides internal system context from the conversation flow", () => {
    const content = JSON.stringify([
      { role: "system", content: "Your workspace is at: /tmp/hecate-workspaces/run-1" },
      { role: "user", content: "echo lol please" },
      { role: "assistant", content: "I'll run it." },
    ]);
    const { render } = setup({ artifacts: [makeConvoArtifact(content)] });
    render();
    expect(screen.getByText(/Run model context · 2 entries/)).toBeTruthy();
    expect(screen.queryByText(/Your workspace is at/i)).toBeNull();
    expect(screen.getByText("echo lol please")).toBeTruthy();
    expect(screen.getByText("I'll run it.")).toBeTruthy();
  });

  it("renders tool calls as chips with the function name", () => {
    const { render } = setup({ artifacts: [makeConvoArtifact()] });
    render();
    // Tool-call chip uses an arrow + function name to read fluent —
    // "→ read_file" — and includes the args inline.
    expect(screen.getByText(/→ read_file/)).toBeTruthy();
    expect(screen.getByText(/"path":"README\.md"/)).toBeTruthy();
  });

  it("does NOT render the agent_conversation as a bottom-strip badge (it's inline)", () => {
    const { render } = setup({
      artifacts: [
        makeConvoArtifact(),
        {
          id: "art-2",
          task_id: "task-1",
          run_id: "run-1",
          kind: "summary",
          name: "agent-final-answer.txt",
          content_text: "answer",
        } as any,
      ],
    });
    render();
    // The summary artifact still shows as a chip in the bottom strip.
    expect(screen.getByText("agent-final-answer.txt")).toBeTruthy();
    // The conversation artifact's filename ("agent-conversation.json")
    // must NOT appear in the bottom strip — it's already inline above.
    expect(screen.queryByText("agent-conversation.json")).toBeNull();
  });

  it("falls back to an inline error on corrupt JSON instead of crashing", () => {
    const { render } = setup({ artifacts: [makeConvoArtifact("not valid json {")] });
    render();
    expect(screen.getByText(/Could not parse Run model context/i)).toBeTruthy();
  });

  it("renders nothing when no agent_conversation artifact exists", () => {
    const { render } = setup({ artifacts: [] });
    render();
    expect(screen.queryByText(/Run model context/)).toBeNull();
  });

  it.each(["failed", "cancelled", "completed"])(
    "keeps new attempts in Chat for a %s project teammate Run",
    (status) => {
      setup({
        task: makeProjectTeammateChatTask({ status }),
        run: makeRun({
          status,
          otel_status_message: status === "failed" ? "cost_ceiling_exceeded" : undefined,
        }),
        artifacts: [makeConvoArtifact()],
      }).render();

      expect(screen.getByText(/send a new message in the project conversation/i)).toBeVisible();
      expect(screen.getByText(/Run model context · 4 entries/)).toBeVisible();
      expect(screen.queryByRole("button", { name: /retry|resume/i })).toBeNull();
    },
  );

  it("returns a Personal teammate Task to its conversation without revealing an identity", () => {
    setup({
      task: makeTask({
        origin_kind: "chat",
        origin_id: "chat_personal",
        conversation_turn_required: true,
      }),
      run: makeRun({ status: "failed", otel_status_message: "cost_ceiling_exceeded" }),
      artifacts: [makeConvoArtifact()],
    }).render();
    expect(
      screen.getByText(/send a new message in the personal teammate conversation/i),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: /Open source Chat/ })).toBeVisible();
    expect(screen.getByText(/Run model context · 4 entries/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /retry|resume/i })).toBeNull();
  });

  it("shows a retry control on each assistant model call for terminal Runs", async () => {
    const { render } = setup({
      artifacts: [makeConvoArtifact()],
      run: makeRun({ status: "completed" }),
    });
    render();
    // Two assistant model calls in the fixture — both should show the retry control.
    const retryButtons = screen.getAllByRole("button", { name: /retry from model call/i });
    expect(retryButtons.length).toBe(2);
  });

  it("opens the retry modal when the retry button is clicked", async () => {
    const { user, render } = setup({
      artifacts: [makeConvoArtifact()],
      run: makeRun({ status: "completed" }),
    });
    render();
    const retryButtons = screen.getAllByRole("button", { name: /retry from model call/i });
    await user.click(retryButtons[0]);
    // Modal title includes the model-call number.
    expect(screen.getByText(/Retry from model call 1/i)).toBeTruthy();
    // The reason textarea and explicit new-Run confirm button are present.
    expect(screen.getByPlaceholderText(/why are you branching/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /retry in new run/i })).toBeTruthy();
  });

  it("fires onRetryFromModelCall with model call and empty reason", async () => {
    const { props, user, render } = setup({
      artifacts: [makeConvoArtifact()],
      run: makeRun({ status: "completed" }),
    });
    render();
    const retryButtons = screen.getAllByRole("button", { name: /retry from model call/i });
    await user.click(retryButtons[0]);
    await user.click(screen.getByRole("button", { name: /retry in new run/i }));
    expect(props.onRetryFromModelCall).toHaveBeenCalledWith(1, "");
  });

  it("fires onRetryFromModelCall with model call and a trimmed reason", async () => {
    const { props, user, render } = setup({
      artifacts: [makeConvoArtifact()],
      run: makeRun({ status: "completed" }),
    });
    render();
    const retryButtons = screen.getAllByRole("button", { name: /retry from model call/i });
    await user.click(retryButtons[1]);
    // Model call 2 — type a reason.
    await user.type(screen.getByPlaceholderText(/why are you branching/i), "  wrong tool choice  ");
    await user.click(screen.getByRole("button", { name: /retry in new run/i }));
    expect(props.onRetryFromModelCall).toHaveBeenCalledWith(2, "wrong tool choice");
  });

  it("closes the modal without firing when Cancel is clicked", async () => {
    const { props, user, render } = setup({
      artifacts: [makeConvoArtifact()],
      run: makeRun({ status: "completed" }),
    });
    render();
    await user.click(screen.getAllByRole("button", { name: /retry from model call/i })[0]);
    expect(screen.getByText(/Retry from model call 1/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /cancel/i }));
    expect(screen.queryByText(/Retry from model call 1/i)).toBeNull();
    expect(props.onRetryFromModelCall).not.toHaveBeenCalled();
  });

  it("hides the model-call retry control while the Run is still active", () => {
    const { render } = setup({
      artifacts: [makeConvoArtifact()],
      run: makeRun({ status: "running" }),
    });
    render();
    expect(screen.queryAllByRole("button", { name: /retry from model call/i })).toHaveLength(0);
    expect(screen.getAllByText("Live Run context")).toHaveLength(2);
    expect(screen.queryByText("Prior Run context")).toBeNull();
    expect(screen.queryByText(/^model call \d+$/i)).toBeNull();
  });

  it("shows per-model-call LLM cost next to the model-call label", () => {
    // Approval continuation adds a control Step between provider calls. It
    // must not shift the authoritative model_call indices or their costs.
    // 1500 µUSD = $0.002 (rounded), 250000 = $0.250.
    const modelSteps: TaskStepRecord[] = [
      makeModelCallStep(1, {
        id: "s-m1",
        output_summary: { cost_micros_usd: 1500 },
      }),
      makeStep({
        id: "s-resume-1",
        index: 2,
        kind: "control",
        title: "Dispatch approved tools from model call 1",
        tool_name: "builtin.agent_loop_resume",
        input: { model_call_index: 1, resumed: true },
      }),
      makeModelCallStep(2, {
        id: "s-m2",
        index: 3,
        output_summary: { cost_micros_usd: 250000 },
      }),
    ];
    const { render } = setup({
      artifacts: [makeConvoArtifact()],
      steps: modelSteps,
    });
    render();
    expect(screen.getByText(/\$0\.002/)).toBeTruthy();
    expect(screen.getByText(/\$0\.250/)).toBeTruthy();
  });

  it("labels inherited responses separately and retries with the Run-local index", async () => {
    const { props, render, user } = setup({
      artifacts: [makeConvoArtifact()],
      run: makeRun({ status: "completed", model_call_count: 1 }),
      // This Run inherited the first assistant message and made one new
      // provider call, recorded locally as model_call_index=1.
      steps: [
        makeModelCallStep(1, {
          id: "s-current-run-m1",
          output_summary: { cost_micros_usd: 250000 },
        }),
      ],
    });
    render();

    const inheritedHeader = screen.getByText("Prior Run context").parentElement!;
    const currentRunHeader = screen
      .getAllByText(/^model call 1$/i)
      .find((element) => element.parentElement?.classList.contains("kicker"))?.parentElement;
    expect(within(inheritedHeader).queryByText(/\$/)).toBeNull();
    expect(currentRunHeader).toBeTruthy();
    expect(within(currentRunHeader!).getByText(/\$0\.250/)).toBeTruthy();
    expect(screen.queryByText(/^model call 2$/i)).toBeNull();

    const retryButton = screen.getByRole("button", { name: /retry from model call/i });
    await user.click(retryButton);
    await user.click(screen.getByRole("button", { name: /retry in new run/i }));
    expect(props.onRetryFromModelCall).toHaveBeenCalledWith(1, "");
  });

  it("treats every assistant response as prior context when this Run completed no model calls", () => {
    const { render } = setup({
      artifacts: [makeConvoArtifact()],
      run: makeRun({ status: "failed", model_call_count: 0 }),
      steps: [],
    });
    render();

    expect(screen.getAllByText("Prior Run context")).toHaveLength(2);
    expect(screen.queryAllByRole("button", { name: /retry from model call/i })).toHaveLength(0);
  });

  it("hides the per-model-call cost when the model step lacks a cost field", () => {
    // Older runs (or resumed-after-approval steps that didn't
    // re-call the LLM) won't carry cost in OutputSummary. The
    // bubble must NOT render a misleading "$0.000" — the cost
    // chip should be absent entirely.
    const modelSteps: TaskStepRecord[] = [
      makeModelCallStep(1, { id: "s-m1", output_summary: {} }),
      makeModelCallStep(2, { id: "s-m2", output_summary: {} }),
    ];
    const { render } = setup({
      artifacts: [makeConvoArtifact()],
      steps: modelSteps,
    });
    render();
    // No "$" amount rendered inside any conversation bubble.
    // The header run-cost badge isn't present (run has no cost),
    // so any "$" anywhere would be a regression.
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it("falls back to streamModelCallCosts when the model step has no cost", () => {
    // The model.call.completed SSE event is the canonical per-model-call
    // cost summary. When the model step's OutputSummary doesn't
    // carry the cost — historical runs, or steps that finalized
    // before the cost was attached — the conversation viewer
    // should still surface the figure from the stream.
    const modelSteps: TaskStepRecord[] = [
      makeModelCallStep(1, { id: "s-m1", output_summary: {} }),
      makeModelCallStep(2, { id: "s-m2", output_summary: {} }),
    ];
    const streamModelCallCosts = new Map<number, number>([
      [1, 1500], // $0.002
      [2, 250000], // $0.250
    ]);
    const { render } = setup({
      artifacts: [makeConvoArtifact()],
      steps: modelSteps,
      streamModelCallCosts,
    });
    render();
    expect(screen.getByText(/\$0\.002/)).toBeTruthy();
    expect(screen.getByText(/\$0\.250/)).toBeTruthy();
  });

  it("disables model-call retry while another action is in flight", () => {
    const { render } = setup({
      artifacts: [makeConvoArtifact()],
      run: makeRun({ status: "completed" }),
      busyAction: "cancel",
    });
    render();
    const retryButtons = screen.getAllByRole("button", { name: /retry from model call/i });
    expect(retryButtons.length).toBe(2);
    retryButtons.forEach((b) => expect((b as HTMLButtonElement).disabled).toBe(true));
  });
});

describe("TaskDetail cost ceiling banner", () => {
  function ceilingFailedRun(overrides: Partial<TaskRunRecord> = {}): TaskRunRecord {
    // The agent loop sets otel_status_message = "cost_ceiling_exceeded"
    // on this specific failure mode; LastError carries the human
    // breakdown. The banner gates on the otel field so a generic
    // "failed" run doesn't flash the affordance.
    return makeRun({
      status: "failed",
      otel_status_code: "error",
      otel_status_message: "cost_ceiling_exceeded",
      total_cost_micros_usd: 600_000,
      prior_cost_micros_usd: 0,
      ...overrides,
    });
  }

  it("renders the ceiling banner when otel_status_message is cost_ceiling_exceeded", () => {
    const { render } = setup({
      task: makeTask({ budget_micros_usd: 500_000 }),
      run: ceilingFailedRun(),
    });
    render();
    expect(screen.getByText(/Cost ceiling exceeded/i)).toBeTruthy();
  });

  it("does NOT render the ceiling banner for generic failures", () => {
    // The affordance is specifically for ceiling-overage failures.
    // A generic failed run (timeout, tool error, etc.) must not
    // surface it — it would invite operators to spend more on a
    // run that's blocked for unrelated reasons.
    const { render } = setup({
      task: makeTask({ budget_micros_usd: 500_000 }),
      run: makeRun({ status: "failed", otel_status_message: "tool_failed" }),
    });
    render();
    expect(screen.queryByText(/Cost ceiling exceeded/i)).toBeNull();
  });

  it("pre-fills the new ceiling at 2x the current ceiling", () => {
    const { render } = setup({
      task: makeTask({ budget_micros_usd: 250_000 }),
      run: ceilingFailedRun(),
    });
    render();
    // Default raise = 2x → 500000 µUSD = $0.500
    const input = screen.getByRole("spinbutton") as HTMLInputElement;
    expect(input.value).toBe("0.500");
  });

  it("calls onResumeRaisingCeiling with the typed value in micro-USD", async () => {
    const { props, user, render } = setup({
      task: makeTask({ budget_micros_usd: 100_000 }),
      run: ceilingFailedRun(),
    });
    render();
    const input = screen.getByRole("spinbutton") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "0.500");
    const button = screen.getByRole("button", { name: /Raise ceiling & resume/i });
    await user.click(button);
    // 0.500 USD == 500000 µUSD
    expect(props.onResumeRaisingCeiling).toHaveBeenCalledWith(500_000);
  });

  it("disables the action and shows an error when the new value is below the current ceiling", async () => {
    const { props, user, render } = setup({
      task: makeTask({ budget_micros_usd: 500_000 }),
      run: ceilingFailedRun(),
    });
    render();
    const input = screen.getByRole("spinbutton") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "0.100"); // below 0.500
    const button = screen.getByRole("button", {
      name: /Raise ceiling & resume/i,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/Must be at least \$0\.500/i)).toBeTruthy();
    await user.click(button);
    expect(props.onResumeRaisingCeiling).not.toHaveBeenCalled();
  });
});

describe("TaskDetail run cost badge", () => {
  it("shows just this run's cost when there's no prior chain", () => {
    const { render } = setup({
      run: makeRun({ total_cost_micros_usd: 12_345 }),
    });
    render();
    // 12_345 µUSD ≈ $0.012; toFixed(3) = $0.012
    expect(screen.getByText(/\$0\.012/)).toBeTruthy();
    // No "/ task" suffix when prior chain is empty.
    expect(screen.queryByText(/task/)).toBeNull();
  });

  it("shows cumulative task cost when prior chain has spend", () => {
    const { render } = setup({
      run: makeRun({ total_cost_micros_usd: 250_000, prior_cost_micros_usd: 750_000 }),
    });
    render();
    // This run = $0.250, total = $1.000, with " / $1.000 task" suffix.
    expect(screen.getByText(/\$0\.250/)).toBeTruthy();
    expect(screen.getByText(/\$1\.000 task/)).toBeTruthy();
  });

  it("hides the badge entirely when both costs are zero", () => {
    const { render } = setup({
      run: makeRun({ total_cost_micros_usd: 0, prior_cost_micros_usd: 0 }),
    });
    render();
    // No "$" character anywhere from the badge — guards against an
    // empty $0.000 stub being rendered as visual noise.
    expect(screen.queryByText(/\$0\.000/)).toBeNull();
  });
});

describe("TaskDetail steps timeline — MCP tool distinction", () => {
  // makeMcpStep is a builder mirroring the wire shape the gateway
  // emits for MCP tool calls in the agent loop. tool_name is the
  // namespaced `mcp__<server>__<tool>` form; the title carries the
  // raw name with a status suffix (executor_agent_loop.go produces
  // exactly this shape).
  function makeMcpStep(overrides: Partial<TaskStepRecord> = {}): TaskStepRecord {
    return makeStep({
      id: "step-mcp",
      kind: "tool",
      tool_name: "mcp__filesystem__read_text_file",
      title: "mcp__filesystem__read_text_file (completed)",
      ...overrides,
    });
  }

  function makeTerminalStep(overrides: Partial<TaskStepRecord> = {}): TaskStepRecord {
    return makeStep({
      id: "step-terminal",
      kind: "tool",
      tool_name: "terminal_open",
      title: "terminal_open (completed)",
      input: {
        command: "python",
        args: ["watch.py", "--tail"],
        working_directory: ".",
      },
      output_summary: {
        terminal_id: "term_01HX",
        running: false,
        output_bytes: 2048,
        exit_code: 0,
        truncated: true,
      },
      ...overrides,
    });
  }

  it("renders an MCP badge on namespaced tool steps", () => {
    const { render } = setup({ steps: [makeMcpStep()] });
    render();
    // The badge has aria-label "MCP tool call" so screen readers
    // announce it consistently across rows.
    expect(screen.getByLabelText(/mcp tool call/i)).toBeTruthy();
  });

  it("renders parsed server · tool instead of the raw namespaced name in the row", () => {
    const { render } = setup({ steps: [makeMcpStep()] });
    render();
    // Server and tool render as separate spans with a middle-dot
    // between them; assert each part is independently visible.
    expect(screen.getByText("filesystem")).toBeTruthy();
    expect(screen.getByText("read_text_file")).toBeTruthy();
    // The raw namespaced name must NOT appear as the row's visible
    // label — it would defeat the whole point of the parse. (It's
    // still in the row's title attribute for copy-paste.)
    expect(screen.queryByText("mcp__filesystem__read_text_file")).toBeNull();
  });

  it("does NOT render the MCP badge on built-in tool steps", () => {
    // shell_exec is a built-in — no MCP_TOOL_PREFIX, so no badge.
    // Pinning this guard keeps a future regex slip-up (matching
    // anything containing "mcp") from putting the badge on
    // unrelated rows.
    const builtin = makeStep({
      id: "step-shell",
      kind: "tool",
      tool_name: "shell_exec",
      title: "shell_exec (completed)",
    });
    const { render } = setup({ steps: [builtin] });
    render();
    expect(screen.queryByLabelText(/mcp tool call/i)).toBeNull();
    // Built-in keeps its title verbatim.
    expect(screen.getByText("shell_exec (completed)")).toBeTruthy();
  });

  it("renders terminal tool steps as terminal operation rows", () => {
    const { render } = setup({ steps: [makeTerminalStep()] });
    render();
    expect(screen.getByLabelText(/terminal tool call/i)).toBeTruthy();
    expect(screen.getByText("terminal")).toBeTruthy();
    expect(screen.getByText("open")).toBeTruthy();
    expect(screen.queryByText("terminal_open (completed)")).toBeNull();
  });

  it("expanded StepDetail summarizes terminal command and state", async () => {
    const { render, user } = setup({ steps: [makeTerminalStep()] });
    render();
    await user.click(screen.getByRole("button", { name: /step terminal_open/i }));

    const details = screen.getByLabelText(/terminal tool details/i);
    expect(within(details).getByText("python watch.py --tail")).toBeTruthy();
    expect(within(details).getByText("term_01HX")).toBeTruthy();
    expect(within(details).getByText(".")).toBeTruthy();
    expect(within(details).getByText("exit 0")).toBeTruthy();
    expect(within(details).getByText("2.0kb")).toBeTruthy();
    expect(within(details).getByText("yes")).toBeTruthy();
  });

  it("expanded StepDetail summarizes terminal writes without inventing a command", async () => {
    const { render, user } = setup({
      steps: [
        makeTerminalStep({
          tool_name: "terminal_write",
          title: "terminal_write (completed)",
          input: { terminal_id: "term_02", input_chars: 12 },
          output_summary: { terminal_id: "term_02", running: true, output_bytes: 0 },
        }),
      ],
    });
    render();
    await user.click(screen.getByRole("button", { name: /step terminal_write/i }));

    const details = screen.getByLabelText(/terminal tool details/i);
    expect(within(details).queryByText(/^command$/)).toBeNull();
    expect(within(details).getByText("term_02")).toBeTruthy();
    expect(within(details).getByText("12 chars")).toBeTruthy();
    expect(within(details).getByText("running")).toBeTruthy();
  });

  it("expanded StepDetail breaks out transport, server, and tool labels for MCP steps", async () => {
    const { render, user } = setup({ steps: [makeMcpStep()] });
    render();
    // Click the row to expand its detail.
    await user.click(screen.getByRole("button", { name: /step mcp__filesystem__read_text_file/i }));
    // Expanded detail must carry transport/server/tool as
    // separate labelled facts.
    expect(screen.getByText(/^transport:/)).toBeTruthy();
    expect(screen.getByText(/^server:/)).toBeTruthy();
    // "tool:" appears here too — but we don't pin its presence with
    // a generic regex because the row badge text "MCP" might match
    // separately in some CSS setups. Instead we look up the
    // surrounding label and assert the tool name appears.
    expect(screen.getAllByText("read_text_file").length).toBeGreaterThanOrEqual(1);
  });

  it("expanded StepDetail on a built-in shows the single-line tool label, not transport/server", async () => {
    const builtin = makeStep({
      id: "step-shell",
      kind: "tool",
      tool_name: "shell_exec",
      title: "shell_exec (completed)",
    });
    const { render, user } = setup({ steps: [builtin] });
    render();
    await user.click(screen.getByRole("button", { name: /step shell_exec/i }));
    // The single combined "tool:" line is the existing rendering;
    // the MCP-only "transport:" / "server:" facets must NOT appear.
    expect(screen.queryByText(/^transport:/)).toBeNull();
    expect(screen.queryByText(/^server:/)).toBeNull();
  });

  it("MCP StepDetail points operators to the conversation viewer for the full result", async () => {
    // The dispatcher trims output_summary to {is_error, text_size}
    // to keep step rows small; the actual upstream text lives in
    // the agent_conversation artifact below. This hint is the
    // navigation aid that closes the loop without inventing a
    // step→message join.
    const { render, user } = setup({ steps: [makeMcpStep()] });
    render();
    await user.click(screen.getByRole("button", { name: /step mcp__filesystem__read_text_file/i }));
    expect(
      screen.getByText(/full upstream result rendered in the Run model context/i),
    ).toBeTruthy();
  });

  it("renders a clickable Request ID that calls onOpenTrace when wired", async () => {
    const onOpenTrace = vi.fn();
    const run = makeRun({ request_id: "req_abc_123" });
    const { render, user } = setup({ run, runs: [run], selectedRunID: run.id, onOpenTrace });
    render();
    const button = screen.getByRole("button", { name: "req_abc_123" });
    await user.click(button);
    expect(onOpenTrace).toHaveBeenCalledWith("req_abc_123");
  });

  it("shows the full run id in the run panel and copies it", async () => {
    const run = makeRun({ id: "run_full_identifier_123" });
    const { render } = setup({ run, runs: [run], selectedRunID: run.id });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render();
    expect(screen.getByText("run_full_i…er_123")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /copy run_full_identifier_123/i }));
    expect(writeText).toHaveBeenCalledWith("run_full_identifier_123");
  });

  it("renders Request ID as plain text when onOpenTrace is not wired", () => {
    const run = makeRun({ request_id: "req_xyz_789" });
    const { render } = setup({ run, runs: [run], selectedRunID: run.id, onOpenTrace: undefined });
    render();
    // The id appears in text but should not be a clickable button.
    expect(screen.getByText("req_xyz_789")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "req_xyz_789" })).toBeNull();
  });

  it("handles a tool name with embedded double-underscores in the tool segment", () => {
    // Some upstream MCP servers use `__` inside their tool names
    // (e.g. `mcp__weird__double__under` parses as server=weird,
    // tool=double__under). The Go-side SplitNamespacedToolName
    // honors the FIRST split after the server segment — pin the
    // same behavior on the UI side.
    const step = makeMcpStep({
      id: "step-weird",
      tool_name: "mcp__weird__double__under",
      title: "mcp__weird__double__under (completed)",
    });
    const { render } = setup({ steps: [step] });
    render();
    expect(screen.getByText("weird")).toBeTruthy();
    expect(screen.getByText("double__under")).toBeTruthy();
  });

  it("renders QA reports as agent-reported alongside Hecate-observed posture", () => {
    const report: TaskArtifactRecord = {
      id: "workflow-report-run-1",
      task_id: "task-1",
      run_id: "run-1",
      kind: "workflow_report",
      mime_type: "application/json",
      status: "ready",
      content_text: JSON.stringify({
        schema_version: "hecate.workflow_report.v0",
        runbook_id: "builtin.qa.v0",
        workflow: { mode: "qa", version: "v0", report_only: true },
        agent_reported: {
          outcome: "reported",
          summary_markdown: "## Finding\nThe inspected diff has no uncommitted changes.",
        },
        hecate_observed: {
          manifest_artifact_id: "workflow-manifest-run-1",
          workspace_posture: "read_only",
          native_network_posture: "blocked",
          mcp_posture: "blocked",
          git_evidence_posture: "unavailable_in_v0",
          browser_evidence_posture: "unavailable_in_v0",
        },
      }),
    };
    const manifest: TaskArtifactRecord = {
      id: "workflow-manifest-run-1",
      task_id: "task-1",
      run_id: "run-1",
      kind: "workflow_manifest",
      status: "ready",
      content_text: "{}",
    };
    const { render } = setup({
      task: makeTask({ execution_kind: "agent_loop", workflow_mode: "qa" }),
      run: makeRun({ workflow_mode: "qa", workflow_version: "v0" }),
      artifacts: [manifest, report],
    });
    render();

    expect(screen.getAllByText("QA · report only").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Agent-reported · reported")).toBeTruthy();
    expect(screen.getByText("The inspected diff has no uncommitted changes.")).toBeTruthy();
    expect(screen.getByText("Hecate observed")).toBeTruthy();
    expect(screen.getByText("Read-only")).toBeTruthy();
    expect(screen.getAllByText("Blocked").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Native HTTP/search")).toBeTruthy();
    expect(screen.getByText("Git evidence")).toBeTruthy();
    expect(screen.getAllByText("Unavailable in QA v0")).toHaveLength(2);
    expect(screen.queryByText("qa-report.json")).toBeNull();
  });

  it("shows a missing QA report as unavailable rather than implying a result", () => {
    const { render } = setup({
      task: makeTask({ execution_kind: "agent_loop", workflow_mode: "qa" }),
      run: makeRun({ workflow_mode: "qa", workflow_version: "v0" }),
      artifacts: [],
    });
    render();

    expect(screen.getByText(/No agent report is available/i)).toBeTruthy();
    expect(screen.getByText("Hecate observed")).toBeTruthy();
    expect(screen.getByText("Unavailable")).toBeTruthy();
  });

  it("falls back to raw text when a QA report artifact does not match Hecate's schema", () => {
    const raw = '{"agent_reported":"<img src=x onerror=alert(1)>"}';
    const { render } = setup({
      task: makeTask({ execution_kind: "agent_loop", workflow_mode: "qa" }),
      run: makeRun({ workflow_mode: "qa", workflow_version: "v0" }),
      artifacts: [
        {
          id: "workflow-report-run-1",
          task_id: "task-1",
          run_id: "run-1",
          kind: "workflow_report",
          status: "ready",
          content_text: raw,
        },
      ],
    });
    render();

    expect(screen.getByText("format unavailable")).toBeTruthy();
    expect(screen.getByText(raw)).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
  });

  it("uses the selected run workflow snapshot instead of a later task workflow edit", () => {
    // Workflow modes are server-controlled. This non-QA value represents a
    // future or retained run contract; Task Detail must not relabel it from a
    // mutable task record that was later switched to QA.
    const retainedNonQAWorkflowMode = "standard" as TaskRunRecord["workflow_mode"];
    const { render } = setup({
      task: makeTask({ execution_kind: "agent_loop", workflow_mode: "qa" }),
      run: makeRun({ workflow_mode: retainedNonQAWorkflowMode }),
    });
    render();

    expect(screen.queryByText("QA · report only")).toBeNull();
    expect(screen.queryByRole("region", { name: "QA report" })).toBeNull();
  });

  it("uses a retained QA run snapshot after the task no longer has a workflow mode", () => {
    const { render } = setup({
      task: makeTask({ execution_kind: "agent_loop", workflow_mode: undefined }),
      run: makeRun({ workflow_mode: "qa", workflow_version: "v0" }),
    });
    render();

    expect(screen.getAllByText("QA · report only").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("region", { name: "QA report" })).toBeTruthy();
  });

  it.each([
    ["future QA version", { workflow_mode: "qa", workflow_version: "v1" }],
    ["mode-only QA snapshot", { workflow_mode: "qa" }],
    ["version-only snapshot", { workflow_version: "v0" }],
  ] as const)("keeps workflow artifacts raw for a retained %s", (_name, runSnapshot) => {
    const manifest: TaskArtifactRecord = {
      id: "workflow-manifest-run-1",
      task_id: "task-1",
      run_id: "run-1",
      kind: "workflow_manifest",
      name: "qa-workflow-manifest.json",
      status: "ready",
      content_text: '{"workflow_version":"v0"}',
    };
    const report: TaskArtifactRecord = {
      id: "workflow-report-run-1",
      task_id: "task-1",
      run_id: "run-1",
      kind: "workflow_report",
      name: "qa-report.json",
      status: "ready",
      content_text: '{"workflow":{"mode":"qa","version":"v0"}}',
    };
    const { render } = setup({
      task: makeTask({
        execution_kind: "agent_loop",
        workflow_mode: "qa",
        workflow_version: "v0",
      }),
      run: makeRun(runSnapshot),
      artifacts: [manifest, report],
    });
    render();

    expect(screen.queryByText("QA · report only")).toBeNull();
    expect(screen.queryByRole("region", { name: "QA report" })).toBeNull();
    expect(screen.getByText("qa-workflow-manifest.json")).toBeTruthy();
    expect(screen.getByText("qa-report.json")).toBeTruthy();
  });
});
