import type { TeammateOutcomeRecord as Run } from "../types/teammate";

// The API orders the bounded scope by first start, newest first. Tool group
// numbers have no meaning outside a single response.
export function teammateTrends(outcomes: Run[]) {
  const groups = new Map<string, Run[]>();
  for (const run of outcomes) {
    if (
      run.status === "cancelled" ||
      !run.provider?.trim() ||
      !run.model?.trim() ||
      !run.execution_profile?.trim() ||
      !run.tool_group
    )
      continue;
    const key = JSON.stringify([
      run.kind,
      run.provider,
      run.model,
      run.execution_profile,
      run.tool_group,
    ]);
    const group = groups.get(key) ?? [];
    group.push(run);
    groups.set(key, group);
  }
  return Array.from(groups, ([key, runs]) => ({ key, runs })).flatMap(({ key, runs }) => {
    const n = Math.floor(runs.length / 2);
    if (n < 3) return [];
    return [
      {
        key,
        example: runs[0],
        recent: sample(runs.slice(0, n)),
        prior: sample(runs.slice(n, n * 2)),
      },
    ];
  });
}

function sample(runs: Run[]) {
  const values = (field: "elapsed_ms" | "cost_micros_usd" | "total_tokens") => {
    const known = runs
      .map((run) => run[field])
      .filter((n): n is number => n != null)
      .sort((a, b) => a - b);
    const middle = Math.floor(known.length / 2);
    return {
      count: known.length,
      median:
        known.length === 0
          ? null
          : known.length % 2
            ? known[middle]
            : (known[middle - 1] + known[middle]) / 2,
    };
  };
  return {
    size: runs.length,
    failures: runs.filter((run) => run.status === "failed").length,
    reattempted: runs.filter((run) => run.reattempts > 0).length,
    sent: runs.filter((run) => run.lesson_delivery === "sent").length,
    elapsed: values("elapsed_ms"),
    cost: values("cost_micros_usd"),
    tokens: values("total_tokens"),
  };
}
