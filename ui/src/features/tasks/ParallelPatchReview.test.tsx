import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { getParallelPatch } from "../../lib/api";
import { ParallelPatchReview } from "./ParallelPatchReview";

vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  getParallelPatch: vi.fn(),
}));

const task = {
  id: "t",
  title: "Library",
  prompt: "Change",
  status: "completed",
  parallel_base_commit: "base",
};
const run = { task_id: task.id, id: "r", number: 1, status: "completed", model_call_count: 1 };
const diff =
  "diff --git a/test.txt b/test.txt\n--- a/test.txt\n+++ b/test.txt\n@@ -1 +1 @@\n-before\n+after  \n";

describe("Parallel patch review", () => {
  it("only requests an export on explicit review and downloads the exact preview", async () => {
    const user = userEvent.setup();
    vi.mocked(getParallelPatch)
      .mockReset()
      .mockResolvedValue({ object: "parallel_patch", data: { base_commit: "base", diff } });
    render(<ParallelPatchReview task={task} run={run} />);
    expect(getParallelPatch).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Review Git patch" }));
    expect(screen.getByText(/Untracked files/)).toBeVisible();
    const raw = screen.getByText(/Raw patch/);
    await user.click(raw);
    expect(raw.parentElement?.querySelector("pre")?.textContent).toBe(diff);
    expect(getParallelPatch).toHaveBeenCalledWith("t", "r", expect.any(AbortSignal));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    try {
      await user.click(screen.getByRole("button", { name: "Download patch" }));
      expect(click).toHaveBeenCalledTimes(1);
      expect(await (create.mock.calls[0][0] as Blob).text()).toBe(diff);
      expect(getParallelPatch).toHaveBeenCalledTimes(1);
    } finally {
      click.mockRestore();
      create.mockRestore();
    }
  });

  it("hides the local-only action during remote access", () => {
    render(<ParallelPatchReview task={task} run={run} allowPatch={false} />);
    expect(screen.queryByRole("button", { name: "Review Git patch" })).not.toBeInTheDocument();
  });
  it("rejects a response for another base", async () => {
    vi.mocked(getParallelPatch).mockResolvedValue({
      object: "parallel_patch",
      data: { base_commit: "other", diff },
    });
    render(<ParallelPatchReview task={task} run={run} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Review Git patch" }));
    expect(screen.getByText(/Patch unavailable/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Download patch" })).not.toBeInTheDocument();
  });
});
