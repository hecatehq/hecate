import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getTasks, getTeammateResponsibilities } from "../../lib/api";
import type { TaskRecord, TasksResponse } from "../../types/task";
import type { TeammateResponsibilitiesResponse } from "../../types/teammate";
import { TeammateCurrentWork } from "./TeammateCurrentWork";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  getTasks: vi.fn(),
  getTeammateResponsibilities: vi.fn(),
}));

const target = {
  scope: "project",
  project_id: "proj",
  teammate_id: "sam",
  membership_revision: "rev-1",
} as const;
const recurring: TeammateResponsibilitiesResponse = {
  object: "teammate_responsibilities",
  data: [{ id: "check", title: "Check builds", status: "not_started" }],
  has_more: true,
};
const assigned: TaskRecord = {
  id: "fix",
  title: "Fix a build",
  status: "awaiting_approval",
  project_id: "proj",
  origin_kind: "project_work_item",
  origin_id: "work",
  work_item_id: "work",
  assignment_id: "assignment",
  teammate: { teammate_id: "sam", name: "Sam", membership_revision: "rev-1", role_id: "dev" },
  latest_run_id: "run",
  prompt: "private prompt",
  system_prompt: "private instructions",
};
const toggle = () => screen.getByRole("button", { name: "Current work" });

describe("Teammate current work", () => {
  beforeEach(() => {
    vi.mocked(getTeammateResponsibilities).mockReset().mockResolvedValue(recurring);
    vi.mocked(getTasks).mockReset().mockResolvedValue({ object: "tasks", data: [] });
  });

  it("only opens current assignments and recurring Tasks for this membership on demand", async () => {
    const others: Partial<TaskRecord>[] = [
      { project_id: "other" },
      { teammate: { ...assigned.teammate!, teammate_id: "alex" } },
      { teammate: { ...assigned.teammate!, membership_revision: "old" } },
      { teammate: undefined },
      { origin_kind: "chat" },
      { assignment_id: undefined },
      { origin_id: "other" },
      { status: "completed" },
    ];
    vi.mocked(getTasks).mockResolvedValue({
      object: "tasks",
      data: [
        assigned,
        ...others.map((patch, i) => ({
          ...assigned,
          ...patch,
          id: "other" + i,
          title: "private task " + i,
        })),
      ],
    });
    const onOpenTask = vi.fn();
    const user = userEvent.setup();
    render(<TeammateCurrentWork target={target} onOpenTask={onOpenTask} />);
    expect(getTasks).not.toHaveBeenCalled();
    expect(getTeammateResponsibilities).not.toHaveBeenCalled();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    const fix = await screen.findByRole("button", { name: "Fix a build" });
    expect(getTeammateResponsibilities).toHaveBeenCalledWith(
      "proj",
      "sam",
      "rev-1",
      expect.any(AbortSignal),
    );
    expect(getTasks).toHaveBeenCalledWith(30, "proj");
    expect(screen.getByText("awaiting approval")).toBeVisible();
    expect(screen.getByText("not started")).toBeVisible();
    expect(screen.getByText(/older recurring work/)).toBeVisible();
    expect(screen.getByRole("region", { name: "Current work" })).not.toHaveTextContent("private");
    await user.click(fix);
    await user.click(screen.getByRole("button", { name: "Check builds" }));
    expect(onOpenTask.mock.calls).toEqual([
      ["fix", "run"],
      ["check", undefined],
    ]);
  });

  it("withholds assignments when membership cannot be confirmed", async () => {
    vi.mocked(getTeammateResponsibilities).mockRejectedValue(new Error("private diagnostic"));
    const user = userEvent.setup();
    render(<TeammateCurrentWork target={target} />);
    await user.click(toggle());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "refresh profiles to check membership",
    );
    expect(screen.queryByText(/private/)).not.toBeInTheDocument();
    expect(getTasks).not.toHaveBeenCalled();
  });

  it("retires open rows and ignores late replies on rejoining the roster", async () => {
    let resolve!: (tasks: TasksResponse) => void;
    vi.mocked(getTasks).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const user = userEvent.setup();
    const { rerender } = render(<TeammateCurrentWork target={target} />);
    await user.click(toggle());
    expect(await screen.findByText("Check builds")).toBeVisible();
    const signal = vi.mocked(getTeammateResponsibilities).mock.calls[0][3];
    rerender(<TeammateCurrentWork target={{ ...target, membership_revision: "rev-2" }} />);
    expect(signal?.aborted).toBe(true);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Check builds")).not.toBeInTheDocument();
    vi.mocked(getTeammateResponsibilities).mockResolvedValue({
      ...recurring,
      data: [],
      has_more: false,
    });
    await user.click(toggle());
    await act(async () => resolve({ object: "tasks", data: [assigned] }));
    expect(screen.queryByText("Fix a build")).not.toBeInTheDocument();
    expect(await screen.findByText("No recurring tasks.")).toBeVisible();
    expect(screen.getByText(/No active assignments/)).toBeVisible();
  });

  it("keeps recurring tasks readable if loading assignments fails", async () => {
    vi.mocked(getTasks).mockRejectedValue(new Error("private diagnostic"));
    const user = userEvent.setup();
    render(<TeammateCurrentWork target={target} />);
    await user.click(toggle());
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load assignments");
    expect(screen.getByText("Check builds")).toBeVisible();
    expect(screen.queryByText(/private/)).not.toBeInTheDocument();
  });

  it("cancels the ownership read when collapsed and blocks reads when disabled", async () => {
    let resolve!: (response: TeammateResponsibilitiesResponse) => void;
    vi.mocked(getTeammateResponsibilities).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const user = userEvent.setup();
    const { rerender } = render(<TeammateCurrentWork target={target} />);
    await user.click(toggle());
    await user.click(toggle());
    expect(vi.mocked(getTeammateResponsibilities).mock.calls[0][3]?.aborted).toBe(true);
    await act(async () => resolve(recurring));
    expect(getTasks).not.toHaveBeenCalled();
    rerender(<TeammateCurrentWork target={target} disabled />);
    expect(toggle()).toBeDisabled();
    rerender(<TeammateCurrentWork target={{ ...target, membership_revision: "" }} />);
    expect(toggle()).toBeDisabled();
  });
});
