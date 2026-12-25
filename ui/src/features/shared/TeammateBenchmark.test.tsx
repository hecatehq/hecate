import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ProvidersAndModelsProvider,
  useProvidersAndModels,
} from "../../app/state/providersAndModels";
import { ApiError, previewTeammateBenchmark, runTeammateBenchmark } from "../../lib/api";
import type { TeammateBenchmarkPreview, TeammateBenchmarkResponse } from "../../types/teammate";
import { TeammateBenchmark } from "./TeammateBenchmark";

vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  previewTeammateBenchmark: vi.fn(),
  runTeammateBenchmark: vi.fn(),
}));

const target = {
  scope: "project",
  project_id: "p1",
  membership_revision: "m1",
  teammate_id: "tm_1",
} as const;
const route = { provider: "lab", model: "small" };
const models = [
  { id: "large", owned_by: "paid", metadata: { provider: "paid", provider_kind: "cloud" } },
  {
    id: "broken",
    owned_by: "lab",
    metadata: { provider: "lab", provider_kind: "local", readiness: { ready: false } },
  },
  { id: "small", owned_by: "lab", metadata: { provider: "lab", provider_kind: "local" } },
];
const lesson = {
  id: "l1",
  selected: true,
  scope: "project",
  reason: "saved",
  version: 2,
  text: "Use Bun.",
} as const;
const preview = {
  object: "teammate_benchmark_preview",
  data: {
    ...target,
    ...route,
    lessons: [
      lesson,
      { ...lesson, id: "paused", text: "hidden", selected: false, reason: "paused" },
    ],
    review_token: "consent",
  },
} satisfies TeammateBenchmarkPreview;
const result: TeammateBenchmarkResponse = {
  object: "teammate_benchmark",
  data: { ...target, ...route, results: [{ without: "fail", with: "pass" }] },
};
const input = { ...route, cases: [{ question: "Package manager?", expected: "Bun" }] };
const btn = (name: string) => screen.getByRole("button", { name });
const field = (name: string) => screen.getByRole("textbox", { name });
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

function CatalogRefresh() {
  const { actions } = useProvidersAndModels();
  return (
    <button type="button" onClick={() => actions.setModels([])}>
      Remove models
    </button>
  );
}

async function setup() {
  const user = userEvent.setup();
  const view = (revision: string, generation = 0) => (
    <ProvidersAndModelsProvider initialState={{ models }}>
      <CatalogRefresh />
      <TeammateBenchmark
        target={{ ...target, membership_revision: revision }}
        label="Athena"
        notebookGeneration={generation}
      />
    </ProvidersAndModelsProvider>
  );
  const rendered = render(view("m1"));
  await user.click(btn("Benchmark lessons"));
  await user.click(btn("Benchmark model"));
  expect(await screen.findAllByRole("option")).toHaveLength(1);
  await user.click(screen.getByRole("option", { name: "lab · small" }));
  fill("Question 1", "  Package manager?");
  fill("Expected answer 1", "Bun  ");
  return {
    user,
    replace: () => rendered.rerender(view("m2")),
    forget: () => rendered.rerender(view("m1", 1)),
  };
}

describe("Teammate lesson benchmark", () => {
  beforeEach(() => {
    vi.mocked(previewTeammateBenchmark).mockReset().mockResolvedValue(preview);
    vi.mocked(runTeammateBenchmark).mockReset().mockResolvedValue(result);
  });

  it("uses only explicit local routes and runs the exact reviewed cases once", async () => {
    const { user } = await setup();
    expect(previewTeammateBenchmark).not.toHaveBeenCalled();
    await user.click(btn("Add case"));
    expect(field("Question 2")).toHaveFocus();
    fill("Question 2", "What is 2 + 2?");
    fill("Expected answer 2", "4");
    const cases = [...input.cases, { question: "What is 2 + 2?", expected: "4" }];
    await user.click(btn("Review benchmark"));
    expect(previewTeammateBenchmark).toHaveBeenCalledExactlyOnceWith(
      target,
      { ...route, cases },
      expect.any(AbortSignal),
    );
    expect(runTeammateBenchmark).not.toHaveBeenCalled();
    expect(screen.getByText("Athena · This project")).toBeVisible();
    expect(screen.getByText("lab · small")).toBeVisible();
    expect(screen.getByText(/Up to 4 model calls/)).toBeVisible();
    expect(screen.getByText(/Use Bun/)).toBeVisible();
    expect(screen.queryByText(/hidden|consent/)).toBeNull();
    vi.mocked(runTeammateBenchmark).mockResolvedValueOnce({
      ...result,
      data: {
        ...result.data,
        results: [...result.data.results, { without: "pass", with: "fail" }],
      },
    });
    await user.dblClick(btn("Run benchmark"));
    expect(runTeammateBenchmark).toHaveBeenCalledExactlyOnceWith(
      target,
      { ...route, cases, review_token: "consent" },
      expect.any(AbortSignal),
    );
    expect(screen.getByRole("status")).toHaveTextContent("1 win · 1 regression");
    expect(screen.getByText("With lessons: Pass")).toBeVisible();
    expect(screen.getByText("Without lessons: Pass")).toBeVisible();
    expect(screen.queryByText(/Use Bun/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Run benchmark" })).toBeNull();
  });

  it("limits case count, duplicate questions, invisible controls and UTF-8 bytes before preview", async () => {
    const { user } = await setup();
    fill("Expected answer 1", "é".repeat(129));
    expect(btn("Review benchmark")).toBeDisabled();
    fill("Expected answer 1", "ok");
    fill("Question 1", "α".repeat(513));
    expect(btn("Review benchmark")).toBeDisabled();
    fill("Question 1", "test\u202e");
    expect(btn("Review benchmark")).toBeDisabled();
    fill("Question 1", "test");
    await user.click(btn("Add case"));
    fill("Question 2", "test ");
    fill("Expected answer 2", "ok");
    expect(btn("Review benchmark")).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("different question");
    await user.click(btn("Add case"));
    expect(btn("Add case")).toBeDisabled();
    await user.click(btn("Remove last case"));
    await user.click(btn("Remove last case"));
    expect(field("Question 1")).toHaveFocus();
    expect(btn("Review benchmark")).toBeEnabled();
    expect(previewTeammateBenchmark).not.toHaveBeenCalled();
  });

  it.each([
    { membership_revision: "other" },
    { provider: "cloud" },
    { review_token: undefined },
    { lessons: [{ ...lesson, scope: "personal" as const }] },
    { lessons: [{ ...lesson, scope: "shared" as const, reason: "shared" }] },
  ])("refuses an unsafe preview %j", async (change) => {
    const { user } = await setup();
    vi.mocked(previewTeammateBenchmark).mockResolvedValueOnce({
      ...preview,
      data: { ...preview.data, ...change },
    });
    await user.click(btn("Review benchmark"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify");
    expect(screen.queryByText(/Use Bun|Run benchmark/)).toBeNull();
  });

  it("resets consent on edit and cannot run a preview without a lesson", async () => {
    const { user } = await setup();
    await user.click(btn("Review benchmark"));
    await user.click(btn("Edit cases"));
    expect(field("Question 1")).toHaveValue("  Package manager?");
    vi.mocked(previewTeammateBenchmark).mockResolvedValueOnce({
      ...preview,
      data: { ...preview.data, lessons: [], review_token: undefined },
    });
    await user.click(btn("Review benchmark"));
    expect(screen.getByRole("status")).toHaveTextContent("No eligible lessons");
    expect(screen.queryByText(/Run benchmark/)).toBeNull();
    expect(runTeammateBenchmark).not.toHaveBeenCalled();
  });

  it("removes displayed lessons and consent after a conversational memory change", async () => {
    const { user, forget } = await setup();
    await user.click(btn("Review benchmark"));
    expect(screen.getByText(/Use Bun/)).toBeVisible();
    forget();
    expect(screen.queryByText(/Use Bun|Run benchmark/)).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Private memory");
    expect(field("Question 1")).toHaveValue("  Package manager?");
    expect(btn("Review benchmark")).toBeEnabled();
    expect(runTeammateBenchmark).not.toHaveBeenCalled();
  });

  it("expires visible reviews five minutes after requesting the preview", async () => {
    await setup();
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(btn("Review benchmark"));
      });
      act(() => {
        vi.advanceTimersByTime(299_999);
      });
      expect(screen.getByText(/Use Bun/)).toBeVisible();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.queryByText(/Use Bun|Run benchmark/)).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent("Review expired");
      expect(runTeammateBenchmark).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["replace", "forget"] as const)("discards late lessons on %s", async (action) => {
    const { user, replace, forget } = await setup();
    let finish!: (value: TeammateBenchmarkPreview) => void;
    vi.mocked(previewTeammateBenchmark).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await user.click(btn("Review benchmark"));
    const signal = vi.mocked(previewTeammateBenchmark).mock.calls[0][2];
    if (action === "replace") replace();
    else forget();
    expect(signal.aborted).toBe(true);
    await act(async () => finish(preview));
    expect(field("Question 1")).toHaveValue(action === "replace" ? "" : "  Package manager?");
    expect(screen.queryByText(/Use Bun|Run benchmark/)).toBeNull();
  });

  it("keeps a verified report and its original route after the last model disappears", async () => {
    const { user } = await setup();
    await user.click(btn("Review benchmark"));
    await user.click(btn("Run benchmark"));
    await user.click(btn("Remove models"));
    expect(screen.getByRole("status")).toHaveTextContent("1 win");
    expect(screen.getByText("lab · small")).toBeVisible();
    expect(screen.getByText("Without lessons: Fail")).toBeVisible();
    await user.click(btn("Edit cases"));
    expect(screen.getByRole("status")).toHaveTextContent("Connect a local model");
  });

  it("warns about possible disclosure when a refresh interrupts a run with no routes left", async () => {
    const { user } = await setup();
    let finish!: (value: TeammateBenchmarkResponse) => void;
    vi.mocked(runTeammateBenchmark).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await user.click(btn("Review benchmark"));
    await user.click(btn("Run benchmark"));
    await user.click(btn("Remove models"));
    expect(vi.mocked(runTeammateBenchmark).mock.calls[0][2].aborted).toBe(true);
    await act(async () => finish(result));
    expect(screen.getByRole("alert")).toHaveTextContent("Calls may have reached the provider");
    expect(screen.getByRole("status")).toHaveTextContent("Connect a local model");
    expect(screen.queryByText(/1 win|Use Bun|Run benchmark/)).toBeNull();
  });

  it("aborts on close, ignores late results and never resends", async () => {
    const { user } = await setup();
    let finish!: (value: TeammateBenchmarkResponse) => void;
    vi.mocked(runTeammateBenchmark).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await user.click(btn("Review benchmark"));
    await user.click(btn("Run benchmark"));
    expect(screen.getByRole("status")).toHaveTextContent("Running");
    const signal = vi.mocked(runTeammateBenchmark).mock.calls[0][2];
    await user.click(btn("Benchmark lessons"));
    expect(signal.aborted).toBe(true);
    await user.click(btn("Benchmark lessons"));
    await act(async () => finish(result));
    expect(screen.queryByText(/1 win|Use Bun|Run benchmark/)).toBeNull();
    expect(runTeammateBenchmark).toHaveBeenCalledTimes(1);
  });

  it("keeps unavailable and unattempted checks separate from mismatches", async () => {
    const { user } = await setup();
    vi.mocked(runTeammateBenchmark).mockResolvedValueOnce({
      ...result,
      data: {
        ...result.data,
        results: [{ without: "inconclusive", with: "not_run" }],
        stop_reason: "unavailable",
      },
    });
    await user.click(btn("Review benchmark"));
    await user.click(btn("Run benchmark"));
    expect(screen.getByRole("status")).toHaveTextContent("0 wins · 0 regressions");
    expect(screen.getByRole("alert")).toHaveTextContent("couldn’t complete");
    expect(screen.getByText("Without lessons: Inconclusive")).toBeVisible();
    expect(screen.getByText("With lessons: Not run")).toBeVisible();
  });

  it.each([409, 429, 500])(
    "drops one-use consent and hides private errors on %d",
    async (status) => {
      const { user } = await setup();
      vi.mocked(runTeammateBenchmark).mockRejectedValueOnce(new ApiError("raw secret", status));
      await user.click(btn("Review benchmark"));
      await user.click(btn("Run benchmark"));
      expect(screen.getByRole("alert")).not.toHaveTextContent("raw secret");
      expect(screen.queryByText(/Use Bun|Run benchmark/)).toBeNull();
      expect(btn("Review benchmark")).toBeEnabled();
      expect(runTeammateBenchmark).toHaveBeenCalledTimes(1);
    },
  );

  it.each([{ teammate_id: "other" }, { model: "other" }, { results: [] }])(
    "checks the result identity and case count for %j",
    async (change) => {
      const { user } = await setup();
      vi.mocked(runTeammateBenchmark).mockResolvedValueOnce({
        ...result,
        data: { ...result.data, ...change },
      });
      await user.click(btn("Review benchmark"));
      await user.click(btn("Run benchmark"));
      expect(screen.getByRole("alert")).toHaveTextContent("No verified result");
      expect(screen.queryByText(/1 win|Use Bun|Run benchmark/)).toBeNull();
    },
  );
});
