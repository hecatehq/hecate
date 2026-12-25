import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { getPendingApprovals } from "../lib/api";
import { ApprovalInbox } from "./ApprovalInbox";
import type { PendingApprovalsResponse } from "../types/approval-inbox";

vi.mock("../lib/api", () => ({ getPendingApprovals: vi.fn() }));
const fetchApprovals = vi.mocked(getPendingApprovals);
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
});
function setup() {
  const user = userEvent.setup();
  const onReview = vi.fn();
  const view = render(
    <ApprovalInbox disabled={false} onReview={onReview} agentName={() => "Test agent"} />,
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
it("distinguishes an unavailable feed from an empty inbox and restores focus", async () => {
  fetchApprovals.mockRejectedValue(new Error("private diagnostic"));
  const { user } = setup();
  const trigger = await screen.findByRole("button", { name: /Approvals · unavailable/ });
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
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  const signal = fetchApprovals.mock.calls.at(-1)?.[0];
  unmount();
  expect(signal?.aborted).toBe(true);
});
