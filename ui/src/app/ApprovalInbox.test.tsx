import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { getPendingApprovals, getTeammateInbox } from "../lib/api";
import { notifyApprovalResolved } from "../lib/approval-changes";
import { ApprovalInbox } from "./ApprovalInbox";
import type { PendingApprovalsResponse, TeammateInboxResponse } from "../types/approval-inbox";
import type { ChatSessionSummaryRecord } from "../types/chat";

vi.mock("../lib/api", () => ({ getPendingApprovals: vi.fn(), getTeammateInbox: vi.fn() }));
const fetchApprovals = vi.mocked(getPendingApprovals);
const fetchTeammates = vi.mocked(getTeammateInbox);
const teammateInbox: TeammateInboxResponse = {
  object: "teammate_inbox",
  data: [],
  has_more: false,
};
const owner = {
  project_id: "project",
  teammate_id: "tm",
  teammate_name: "Athena",
  updated_at: "2026-02-01T12:00:04Z",
};
const goal = {
  ...owner,
  source: "goal",
  session_id: "chat",
  goal_id: "goal",
  turn_id: "turn",
  status: "blocked",
} as const;
const responsibility = {
  ...owner,
  source: "responsibility",
  task_id: "task",
  occurrence_id: "occurrence",
  title: "Test changes",
  status: "trigger_failed",
} as const;
const report = {
  ...responsibility,
  status: "completed",
  run_id: "run-1",
  step_count: 3,
  artifact_count: 1,
} as const;
const withReport = { ...teammateInbox, reports: [report], reports_have_more: false };
const review = {
  ...owner,
  status: "running",
  task_id: "review",
  run_id: "review-run",
  source_task_id: "original",
  source_run_id: "original-run",
} as const;
const withReview = { ...teammateInbox, reviews: [review], reviews_have_more: false };
const snapshot: PendingApprovalsResponse = {
  object: "pending_approvals",
  data: [
    {
      source: "task",
      kind: "shell_command",
      task_id: "task-1",
      run_id: "run-4",
      id: "a",
      created_at: "2026-02-01T12:00:00Z",
    },
    {
      source: "external_agent",
      kind: "file_write",
      session_id: "chat-9",
      adapter_id: "agent",
      id: "a",
      created_at: "2026-02-01T12:00:04Z",
    },
  ],
  has_more: false,
};
beforeEach(() => {
  fetchApprovals.mockReset().mockResolvedValue(snapshot);
  fetchTeammates.mockReset().mockResolvedValue(teammateInbox);
});
function setup(sessions?: ChatSessionSummaryRecord[]) {
  const user = userEvent.setup();
  const onReview = vi.fn();
  const view = render(
    <ApprovalInbox
      sessions={sessions}
      disabled={false}
      onReview={onReview}
      agentName={() => "Test agent"}
      projectName={() => "My project"}
    />,
  );
  return { user, onReview, ...view };
}
it.each(["Task · shell command", "Test agent · file write"])(
  "navigates to the owner of %s without making a decision",
  async (name) => {
    const { user, onReview } = setup();
    await user.click(await screen.findByRole("button", { name: "Waiting for you · 2" }));
    await user.click(await screen.findByRole("button", { name: new RegExp(name) }));
    expect(onReview).toHaveBeenCalledWith(snapshot.data[name.startsWith("Task") ? 0 : 1]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  },
);
it.each<[string, string | undefined, string]>([
  ["connected_app_read", "slack_user_history", "Read my Slack messages"],
  ["connected_app_write", "gmail_send", "Send from the teammate’s Gmail"],
  ["connected_app_write", "calendar_create", "Add to the teammate’s Google Calendar"],
  ["connected_app_read", "slack_post", "Personal account read"],
  ["connected_app_read", "constructor", "Personal account read"],
  ["connected_app_write", undefined, "Teammate account action"],
])("labels %s safely with the hint %s", async (kind, appAction, label) => {
  const task = {
    source: "task" as const,
    id: "slot",
    created_at: goal.updated_at,
    task_id: "task-1",
    run_id: "run-4",
    kind,
    app_action: appAction,
  };
  fetchApprovals.mockResolvedValue({ ...snapshot, data: [task] });
  const { user, onReview } = setup();
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 1" }));
  const button = await screen.findByRole("button", { name: new RegExp("Task · " + label) });
  expect(button).not.toHaveTextContent(/connected_app|constructor|slack_post/);
  expect(onReview).not.toHaveBeenCalled();
  await user.click(button);
  expect(onReview).toHaveBeenCalledWith(task);
});

it("updates the count when another tab stops the waiting conversation", async () => {
  const inbox = (waitingSessionID?: string) => (
    <ApprovalInbox
      waitingSessionID={waitingSessionID}
      disabled={false}
      onReview={vi.fn()}
      agentName={() => "Test agent"}
      projectName={() => "My project"}
    />
  );
  const { rerender } = render(inbox("session"));
  await screen.findByRole("button", { name: "Waiting for you · 2" });
  rerender(inbox("session"));
  expect(fetchApprovals).toHaveBeenCalledTimes(1);
  fetchApprovals.mockResolvedValueOnce({ ...snapshot, data: [] });
  rerender(inbox());
  await screen.findByRole("button", { name: "Inbox" });
  expect(fetchApprovals).toHaveBeenCalledTimes(2);
  expect(fetchTeammates).toHaveBeenCalledTimes(1);
});

it("refreshes only approvals after a decision and discards a late response", async () => {
  const { unmount } = setup();
  await screen.findByRole("button", { name: "Waiting for you · 2" });
  let finish: () => void;
  const stale = new Promise<PendingApprovalsResponse>((resolve) => {
    finish = () => resolve(snapshot);
  });
  fetchApprovals.mockReturnValueOnce(stale).mockResolvedValueOnce({ ...snapshot, data: [] });
  await act(async () => {
    notifyApprovalResolved();
    notifyApprovalResolved();
  });
  await screen.findByRole("button", { name: "Inbox" });
  await act(async () => {
    finish();
  });
  expect(screen.getByRole("button", { name: "Inbox" })).toBeVisible();
  expect(fetchTeammates).toHaveBeenCalledTimes(1);
  unmount();
  notifyApprovalResolved();
  expect(fetchApprovals).toHaveBeenCalledTimes(3);
});

it("labels only matching owners and never substitutes IDs or workspace details", async () => {
  const summary = {
    workspace: "/secret/workspace",
    message_count: 7,
    status: "running",
    project_id: "proj-42",
  };
  const { user, onReview } = setup([
    { ...summary, id: "c1", title: "Wrong attempt", task_id: "task-1", latest_run_id: "old" },
    {
      ...summary,
      id: "c2",
      title: "Release notes",
      task_id: "task-1",
      latest_run_id: "run-4",
      teammate: { id: "tm", name: "Athena" },
    },
    { ...summary, id: "chat-9", agent_id: "agent", title: "Fix build" },
  ]);
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 2" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(
    await dialog.findByRole("button", {
      name: /Task · shell command.*My project · Release notes/,
    }),
  ).toBeVisible();
  expect(dialog.queryByText(/Athena|Wrong attempt|task-1|chat-9|secret|proj-42/)).toBeNull();
  await user.click(
    dialog.getByRole("button", { name: /Test agent · file write.*My project · Fix build/ }),
  );
  expect(onReview).toHaveBeenCalledWith(snapshot.data[1]);
});

it("keeps requests with identical labels distinct without exposing IDs", async () => {
  const second = { ...snapshot.data[0], id: "another" };
  fetchApprovals.mockResolvedValue({ ...snapshot, data: [snapshot.data[0], second] });
  const { user, onReview } = setup();
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 2" }));
  await user.click(await screen.findByRole("button", { name: /Review in Tasks · Request 2/ }));
  expect(onReview).toHaveBeenCalledWith(second);
});

it("keeps reports below pending work and out of its count", async () => {
  fetchTeammates.mockResolvedValue({ ...withReport, data: [goal] });
  const { user, onReview } = setup();
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 3" }));
  const dialog = within(screen.getByRole("dialog"));
  const reports = await dialog.findByRole("region", { name: "Reports" });
  expect(dialog.getAllByRole("region").map((el) => el.getAttribute("aria-label"))).toEqual([
    "Approvals",
    "Teammates",
    "Reports",
  ]);
  await user.click(
    within(reports).getByRole("button", {
      name: /^Athena · Test changes · My project · 3 steps · 1 artifact ·/,
    }),
  );
  expect(onReview).toHaveBeenCalledWith(report);
});

it("distinguishes similar reviews and opens the corresponding original", async () => {
  const second = {
    ...review,
    task_id: "second-review",
    run_id: "second-run",
    source_run_id: "second-original",
  };
  fetchApprovals.mockResolvedValue({ ...snapshot, data: [] });
  fetchTeammates.mockResolvedValue({ ...withReview, reviews: [review, second] });
  const { user, onReview } = setup();
  await user.click(await screen.findByRole("button", { name: "Reviews · 2" }));
  await user.click(
    await screen.findByRole("button", { name: /^Open original: .*One-time review 2/ }),
  );
  expect(onReview).toHaveBeenCalledWith({
    source: "review_source",
    project_id: second.project_id,
    task_id: second.source_task_id,
    run_id: second.source_run_id,
  });
});

it("keeps reviews out of the action count and resurfaces progress when status changes", async () => {
  fetchApprovals.mockResolvedValue({ ...snapshot, data: [] });
  fetchTeammates.mockResolvedValue(withReview);
  const { user, onReview } = setup();
  const trigger = await screen.findByRole("button", { name: "Reviews · 1" });
  expect(trigger).toHaveAttribute("data-waiting", "false");
  await user.click(trigger);
  await user.click(
    await screen.findByRole("button", {
      name: /Hide for this session: Athena · Review in progress/,
    }),
  );
  expect(trigger).toHaveTextContent(/^Inbox$/);
  const completed = { ...review, status: "completed" as const };
  fetchTeammates.mockResolvedValue({
    ...withReview,
    reviews: [completed],
    reviews_have_more: true,
  });
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText(/latest 20 reviews/)).toBeVisible();
  expect(trigger).toHaveTextContent("Reviews · 1+");
  await user.click(screen.getByRole("button", { name: /^Athena · Review complete/ }));
  expect(onReview).toHaveBeenCalledWith({ ...completed, source: "teammate_review" });
  await user.click(trigger);
  await user.click(await screen.findByRole("button", { name: /^Open original: Athena/ }));
  expect(onReview).toHaveBeenLastCalledWith({
    source: "review_source",
    project_id: "project",
    task_id: "original",
    run_id: "original-run",
  });
});

it.each([
  { reviews: [{ ...review, run_id: "" }] },
  { reviews: [{ ...review, status: "not_started" }] },
  { reviews: [{ ...review, source_run_id: "" }] },
  { reviews: [review, review] },
  { reviews_have_more: undefined },
])("isolates malformed reviews from approvals and reports ($#)", async (invalid) => {
  fetchTeammates.mockResolvedValue({
    ...withReview,
    ...withReport,
    ...invalid,
  } as TeammateInboxResponse);
  const { user } = setup();
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 2 · partial" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load reviews");
  expect(screen.getByRole("button", { name: /^Task · shell command/ })).toBeEnabled();
  expect(screen.getByRole("button", { name: /^Athena · Test changes/ })).toBeEnabled();
  expect(screen.queryByRole("button", { name: /^Open original/ })).toBeNull();
});

it("hides one report without muting the next occurrence or claiming it needs action", async () => {
  fetchApprovals.mockResolvedValue({ ...snapshot, data: [] });
  fetchTeammates.mockResolvedValue(withReport);
  const { user, onReview } = setup();
  const trigger = await screen.findByRole("button", { name: "Reports · 1" });
  expect(trigger).toHaveAttribute("data-waiting", "false");
  await user.click(trigger);
  await user.click(await screen.findByRole("button", { name: /Hide for this session/ }));
  expect(trigger).toHaveTextContent(/^Inbox$/);
  expect(screen.getByRole("button", { name: /Show hidden/ })).toHaveFocus();
  const next = {
    ...report,
    occurrence_id: "next",
    run_id: "run-2",
    step_count: 1,
    artifact_count: 0,
  };
  fetchTeammates.mockResolvedValue({ ...withReport, reports: [next] });
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await user.click(await screen.findByRole("button", { name: /^Athena .*1 step · 0 artifacts/ }));
  expect(onReview).toHaveBeenCalledWith(next);
});

it.each(
  [
    [null],
    [{ ...report, run_id: "" }],
    [{ ...report, status: "failed" }],
    [{ ...report, step_count: -1 }],
    [{ ...report, artifact_count: 1.5 }],
    [{ ...report, title: {} }],
    Array.from({ length: 21 }, () => report),
  ].map((rows) => ({ rows })),
)("keeps alerts and approvals usable if reports are malformed ($#)", async ({ rows }) => {
  fetchTeammates.mockResolvedValue({
    ...withReport,
    data: [goal],
    reports: rows,
  } as TeammateInboxResponse);
  const { user } = setup();
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 3 · partial" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load reports");
  expect(screen.getByRole("button", { name: /^Athena · Goal needs input/ })).toBeEnabled();
  expect(screen.getByRole("button", { name: /Task · shell command/ })).toBeEnabled();
});

it("distinguishes an unavailable feed from an empty inbox and restores focus", async () => {
  fetchApprovals.mockRejectedValue(new Error("private diagnostic"));
  const { user } = setup();
  const trigger = await screen.findByRole("button", { name: /Inbox · partial/ });
  await user.click(trigger);
  expect(await screen.findByRole("alert")).not.toHaveTextContent("private diagnostic");
  fetchApprovals.mockResolvedValue({ ...snapshot, data: [] });
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText("No pending approvals.")).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
});
it("aborts on unmount and marks truncated results", async () => {
  fetchApprovals.mockResolvedValue({ ...snapshot, has_more: true });
  const { user, unmount } = setup();
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 2+" }));
  expect(await screen.findByText(/oldest 50/)).toBeVisible();
  fetchApprovals.mockImplementationOnce(() => new Promise<PendingApprovalsResponse>(() => {}));
  fetchTeammates.mockImplementationOnce(() => new Promise<TeammateInboxResponse>(() => {}));
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  const signal = fetchApprovals.mock.calls.at(-1)?.[0];
  const teammateSignal = fetchTeammates.mock.calls.at(-1)?.[0];
  unmount();
  expect(signal?.aborted).toBe(true);
  expect(teammateSignal).not.toBe(signal);
  expect(teammateSignal?.aborted).toBe(true);
});

it("keeps approvals actionable when teammate updates fail and refreshes independently", async () => {
  fetchTeammates.mockRejectedValue(new Error("private diagnostic"));
  const { user, onReview } = setup();
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 2 · partial" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load teammate updates");
  expect(screen.queryByText(/private diagnostic/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Task · shell command/ })).toBeEnabled();
  fetchTeammates.mockResolvedValue({ ...teammateInbox, data: [goal], has_more: true });
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText(/Older updates/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Waiting for you · 3" })).toBeVisible();
  const [approvals, teammates] = screen.getAllByRole("region");
  expect(approvals).toHaveAccessibleName("Approvals");
  expect(within(approvals).queryByRole("button", { name: /Hide/ })).not.toBeInTheDocument();
  expect(teammates).toHaveAccessibleName("Teammates");
  await user.click(screen.getByRole("button", { name: /Task · shell command/ }));
  expect(onReview).toHaveBeenCalledWith(snapshot.data[0]);
});

it.each([
  { ...goal, session_id: "" },
  { ...responsibility, run_id: "unexpected" },
  { ...responsibility, status: "run_failed" as const },
])("keeps a malformed teammate row (%j) from breaking a pending decision", async (row) => {
  fetchTeammates.mockResolvedValue({ ...teammateInbox, data: [row] });
  const { user, onReview } = setup();
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 2 · partial" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load teammate updates");
  await user.click(screen.getByRole("button", { name: /Task · shell command/ }));
  expect(onReview).toHaveBeenCalledWith(snapshot.data[0]);
});

it.each([
  null,
  { ...snapshot.data[0], kind: 42 },
  { ...snapshot.data[0], run_id: "" },
  { ...snapshot.data[1], session_id: "" },
  { ...snapshot.data[1], source: "unknown" },
])("keeps a malformed approval (%j) from breaking teammate navigation", async (row) => {
  fetchApprovals.mockResolvedValue({ ...snapshot, data: [row] } as PendingApprovalsResponse);
  fetchTeammates.mockResolvedValue({ ...teammateInbox, data: [goal] });
  const { user, onReview } = setup();
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 1 · partial" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load approvals");
  await user.click(screen.getByRole("button", { name: /^Athena · Goal needs input/ }));
  expect(onReview).toHaveBeenCalledWith(goal);
});

it("never waits for unavailable approvals before showing an update", async () => {
  fetchApprovals.mockImplementation(() => new Promise<PendingApprovalsResponse>(() => {}));
  fetchTeammates.mockResolvedValue({ ...teammateInbox, data: [responsibility] });
  const { user, onReview, unmount } = setup();
  await user.click(await screen.findByRole("button", { name: "Waiting for you · 1" }));
  expect(screen.getByText("Checking for approvals…")).toBeVisible();
  await user.click(
    await screen.findByRole("button", { name: /^Athena .* My project · Test changes/ }),
  );
  expect(onReview).toHaveBeenCalledWith(responsibility);
  unmount();
  expect(fetchApprovals.mock.calls.at(-1)?.[0].aborted).toBe(true);
});

it("hides only the current event, preserves keyboard focus and lets the operator restore it", async () => {
  fetchApprovals.mockResolvedValue({ ...snapshot, data: [] });
  fetchTeammates.mockResolvedValue({ ...teammateInbox, data: [goal] });
  const { user, onReview } = setup();
  const trigger = await screen.findByRole("button", { name: "Waiting for you · 1" });
  await user.click(trigger);
  await user.click(await screen.findByRole("button", { name: /Hide for this session/ }));
  expect(screen.getByRole("button", { name: /Show hidden/ })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(trigger).toHaveTextContent(/^Inbox$/);
  fetchTeammates.mockResolvedValue({
    ...teammateInbox,
    data: [{ ...goal, updated_at: "2026-02-02T18:00:00Z" }],
  });
  await user.click(trigger);
  await user.click(await screen.findByRole("button", { name: /Show hidden/ }));
  expect(trigger).toHaveTextContent(/^Inbox$/);
  await user.click(screen.getByRole("button", { name: /Restore/ }));
  expect(trigger).toHaveTextContent("Waiting for you · 1");
  expect(onReview).not.toHaveBeenCalled();
  await user.click(
    screen.getByRole("button", { name: /^Athena · Goal needs input .*Conversation/ }),
  );
  expect(onReview).toHaveBeenCalledWith(expect.objectContaining({ goal_id: goal.goal_id }));
});

it.each([
  [goal, { ...goal, status: "review" as const }],
  [goal, { ...goal, turn_id: "turn-2" }],
  [responsibility, { ...responsibility, occurrence_id: "next" }],
])("resurfaces new work for %j", async (initial, changed) => {
  fetchApprovals.mockResolvedValue({ ...snapshot, data: [] });
  fetchTeammates.mockResolvedValue({ ...teammateInbox, data: [initial] });
  const { user } = setup();
  const trigger = await screen.findByRole("button", { name: "Waiting for you · 1" });
  await user.click(trigger);
  await user.click(await screen.findByRole("button", { name: /Hide for this session/ }));
  expect(trigger).toHaveTextContent(/^Inbox$/);
  fetchTeammates.mockResolvedValue({ ...teammateInbox, data: [changed] });
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByRole("button", { name: /Hide for this session/ })).toBeEnabled();
  expect(trigger).toHaveTextContent("Waiting for you · 1");
});
