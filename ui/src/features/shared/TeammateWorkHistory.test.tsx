import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, getTeammateOutcomes } from "../../lib/api";
import type {
  TeammateOutcomeRecord,
  TeammateOutcomeTarget,
  TeammateOutcomesResponse,
} from "../../types/teammate";
import { TeammateWorkHistory } from "./TeammateWorkHistory";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  getTeammateOutcomes: vi.fn(),
}));

const target = {
  scope: "project",
  project_id: "one",
  teammate_id: "a",
  membership_revision: "m1",
} as const;
const personal = { scope: "personal", teammate_id: "a" } as const;
const run: TeammateOutcomeRecord = {
  task_id: "task_1",
  run_id: "run_1",
  status: "failed",
  kind: "conversation",
  started_at: "2026-07-12T10:00:00Z",
  provider: null,
  model: "  ",
  execution_profile: "",
  elapsed_ms: null,
  cost_micros_usd: null,
  total_tokens: null,
  reattempts: 2,
  lesson_delivery: "none",
  tool_group: 1,
};
const name = "Work history for Athena";

function response(
  identity: TeammateOutcomeTarget,
  ...outcomes: TeammateOutcomeRecord[]
): TeammateOutcomesResponse {
  return { object: "teammate_outcomes", data: { ...identity, sample_limit: 20, outcomes } };
}

function setup(identity: TeammateOutcomeTarget = target) {
  const user = userEvent.setup();
  const view = render(<TeammateWorkHistory label="Athena" target={identity} />);
  const toggle = () => screen.getByRole("button", { name });
  return { user, view, toggle };
}

describe("Teammate work history", () => {
  beforeEach(() => {
    vi.mocked(getTeammateOutcomes).mockReset();
  });

  it("counts finished first runs separately from retries and shows each run's own evidence", async () => {
    vi.mocked(getTeammateOutcomes).mockResolvedValue(
      response(
        target,
        run,
        {
          ...run,
          task_id: "task_2",
          run_id: "run_2",
          kind: "assignment",
          status: "completed",
          provider: "local",
          model: "small",
          execution_profile: "review",
          elapsed_ms: 0,
          cost_micros_usd: 2500,
          total_tokens: 47,
          reattempts: 0,
        },
        { ...run, task_id: "task_3", run_id: "run_3", status: "cancelled", reattempts: 0 },
      ),
    );
    const { user, toggle } = setup();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(getTeammateOutcomes).not.toHaveBeenCalled();
    await user.tab();
    await user.keyboard("{Enter}");
    const history = within(await screen.findByRole("region", { name }));
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(history.getByRole("status")).toHaveTextContent("This project · current membership");
    expect(history.getByText("3 first runs")).toBeVisible();
    expect(history.getByText("1 completed · 1 failed · 1 cancelled")).toBeVisible();
    expect(history.getByText("Retries and resumes: 2 (excludes new messages)")).toBeVisible();
    const conversation = history.getByText(/Conversation · failed/);
    await user.click(conversation);
    const failed = within(conversation.closest("details")!);
    expect(failed.getAllByText("Unknown")).toHaveLength(6);
    expect(failed.getByRole("button", { name: "Copy task_1" })).toBeVisible();
    expect(failed.getByRole("button", { name: "Copy run_1" })).toBeVisible();
    await user.click(history.getByText(/Assignment · completed/));
    for (const value of ["local", "small", "review", "0ms", "$0.003", "47"]) {
      expect(history.getByText(value)).toBeVisible();
    }
    expect(getTeammateOutcomes).toHaveBeenCalledTimes(1);
  });

  it("calls attention to higher failure counts and reports unknown usage without blaming lessons", async () => {
    const rows = Array.from({ length: 6 }, (_, i): TeammateOutcomeRecord => ({
      ...run,
      task_id: "task_" + i,
      run_id: "run_" + i,
      provider: "lab",
      model: "small",
      execution_profile: "review",
      status: i < 2 ? "failed" : "completed",
      cost_micros_usd: i === 0 ? 2345 : null,
      lesson_delivery: i === 0 ? "uncertain" : i < 3 ? "sent" : "none",
      reattempts: i === 2 ? 3 : 0,
    }));
    vi.mocked(getTeammateOutcomes).mockResolvedValue(response(target, ...rows));
    const { user, toggle } = setup();
    await user.click(toggle());
    await user.click(screen.getByText("More first-run failures · 0/3 → 2/3 failed"));
    const table = within(screen.getByRole("table"));
    expect(table.getByRole("row", { name: "Retried or resumed 0 1" })).toBeVisible();
    expect(table.getByRole("row", { name: "Lessons sent 0 2" })).toBeVisible();
    expect(table.getByRole("row", { name: "Median cost Unknown $0.002 (1/3)" })).toBeVisible();
    await user.click(screen.getAllByText(/Conversation · failed/)[0]);
    expect(screen.getByText("Delivery uncertain")).toBeVisible();
    expect(getTeammateOutcomes).toHaveBeenCalledTimes(1);
  });

  it("keeps a reported zero distinct from an unknown cost or token count", async () => {
    vi.mocked(getTeammateOutcomes).mockResolvedValue(
      response(personal, { ...run, cost_micros_usd: 0, total_tokens: 0 }),
    );
    const { user, toggle } = setup(personal);
    await user.click(toggle());
    expect(screen.getByText("1 first run")).toBeVisible();
    await user.click(screen.getByText(/Conversation · failed/));
    expect(screen.getByText("$0.000")).toBeVisible();
    expect(screen.getByText("0")).toBeVisible();
  });

  it("retires a closed read even when the response arrives after reopening", async () => {
    let resolve!: (value: TeammateOutcomesResponse) => void;
    vi.mocked(getTeammateOutcomes)
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValueOnce(response(personal));
    const { user, toggle } = setup(personal);
    await user.click(toggle());
    expect(screen.getByRole("status")).toHaveTextContent("Loading work history");
    const signal = vi.mocked(getTeammateOutcomes).mock.calls[0][1];
    await user.click(toggle());
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole("region", { name })).toBeNull();
    await user.click(toggle());
    await act(async () => resolve(response(personal, run)));
    expect(screen.getByRole("status")).toHaveTextContent("No finished first runs yet");
    expect(screen.queryByText(/Conversation · failed/)).toBeNull();
  });

  it.each([
    { ...target, membership_revision: "m2" },
    { ...target, project_id: "two" },
    { ...target, teammate_id: "b" },
    personal,
  ])("rejects a response for a different identity and resets on a switch to %o", async (other) => {
    vi.mocked(getTeammateOutcomes)
      .mockResolvedValueOnce(response(other, run))
      .mockResolvedValueOnce(response(target, run));
    const { user, view, toggle } = setup();
    await user.click(toggle());
    expect(screen.getByRole("alert")).toHaveTextContent("Reopen the roster");
    expect(screen.queryByText(/Conversation · failed/)).toBeNull();
    await user.click(toggle());
    await user.click(toggle());
    expect(screen.getByText(/Conversation · failed/)).toBeVisible();
    view.rerender(<TeammateWorkHistory label="Athena" target={{ ...target }} />);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    view.rerender(<TeammateWorkHistory label="Athena" target={other} />);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/Conversation · failed/)).toBeNull();
    expect(getTeammateOutcomes).toHaveBeenCalledTimes(2);
  });

  it("does not suggest retrying a deleted teammate", async () => {
    vi.mocked(getTeammateOutcomes).mockRejectedValue(new ApiError("runtime details", 404));
    const { user, toggle } = setup(personal);
    await user.click(toggle());
    expect(screen.getByRole("alert")).toHaveTextContent("This teammate is no longer available");
  });

  it("shows a safe failure and never substitutes another scope", async () => {
    vi.mocked(getTeammateOutcomes).mockRejectedValue(new Error("runtime details"));
    const { user, toggle } = setup(personal);
    await user.click(toggle());
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load work history");
    expect(screen.queryByText(/runtime details/)).toBeNull();
    expect(getTeammateOutcomes).toHaveBeenCalledExactlyOnceWith(personal, expect.any(AbortSignal));
  });
});
