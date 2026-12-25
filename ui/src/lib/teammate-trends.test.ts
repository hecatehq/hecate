import { describe, expect, it } from "vitest";
import type { TeammateOutcomeRecord as Run } from "../types/teammate";
import { teammateTrends } from "./teammate-trends";

const runs = Array.from({ length: 7 }, (_, i): Run => ({
  task_id: "t" + i,
  run_id: "r" + i,
  started_at: new Date(Date.UTC(2026, 1, 7 - i)).toISOString(),
  kind: "assignment",
  status: i < 3 ? "completed" : "failed",
  provider: "lab",
  model: "small",
  execution_profile: "review",
  tool_group: 1,
  lesson_delivery: "none",
  elapsed_ms: i === 1 ? null : i * 10,
  cost_micros_usd: null,
  total_tokens: i,
  reattempts: 0,
}));

describe("teammate trends", () => {
  it("takes equal disjoint windows, dropping the oldest odd entry", () => {
    const [trend] = teammateTrends(runs);
    expect(trend.recent).toMatchObject({
      size: 3,
      failures: 0,
      elapsed: { count: 2, median: 10 },
      tokens: { count: 3, median: 1 },
    });
    expect(trend.prior).toMatchObject({
      size: 3,
      failures: 3,
      elapsed: { count: 3, median: 40 },
      cost: { count: 0, median: null },
    });
  });
  it.each<Partial<Run>>([
    { status: "cancelled" },
    { provider: "other" },
    { model: "different" },
    { kind: "conversation" },
    { execution_profile: "other" },
    { tool_group: 2 },
    { tool_group: null },
    { model: null },
    { provider: " " },
    { execution_profile: "" },
  ])("does not pool %o to reach the minimum", (patch) => {
    const base = runs.slice(0, 5);
    expect(teammateTrends([...base, { ...runs[5], ...patch }])).toEqual([]);
  });
  it("does not group unknowns together", () => {
    for (const patch of [
      { tool_group: null },
      { provider: null },
      { model: null },
      { execution_profile: " " },
    ]) {
      expect(teammateTrends(runs.map((run) => ({ ...run, ...patch })))).toEqual([]);
    }
  });
});
