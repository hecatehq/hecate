import type { TeammateOutcomeRecord } from "../../types/teammate";
import { formatDurationMs, formatInteger, formatMicrosUSD } from "../../lib/format";
import { teammateTrends } from "../../lib/teammate-trends";

function metric(
  { median, count }: { median: number | null; count: number },
  size: number,
  format: (value: number) => string,
) {
  if (median == null) return "Unknown";
  return format(median) + (count === size ? "" : " (" + count + "/" + size + ")");
}

export function outcomeCost(cost: number) {
  return cost > 0 && cost < 1000 ? "<$0.001" : formatMicrosUSD(cost);
}

export function TeammateTrends({ outcomes }: { outcomes: TeammateOutcomeRecord[] }) {
  const trends = teammateTrends(outcomes);
  if (!trends.length)
    return (
      <p className="field-hint">
        Trends need six completed or failed first runs with the same work type, model route, profile
        and tool setup.
      </p>
    );
  return (
    <>
      {trends.map(({ key, example: r, prior, recent }) => {
        const higher = recent.failures > prior.failures;
        const row = (label: string, left: string | number, right: string | number) => (
          <tr>
            <th scope="row" style={{ fontWeight: 400, textAlign: "left" }}>
              {label}
            </th>
            <td>{left}</td>
            <td>{right}</td>
          </tr>
        );
        const measured = (
          key: "elapsed" | "cost" | "tokens",
          label: string,
          format: (value: number) => string,
        ) =>
          row(
            label,
            metric(prior[key], prior.size, format),
            metric(recent[key], recent.size, format),
          );
        return (
          <details key={key} style={{ borderTop: "1px solid var(--border)" }}>
            <summary style={{ cursor: "pointer", paddingBlock: 6 }}>
              <strong style={{ color: higher ? "var(--t0)" : "var(--t1)" }}>
                {higher ? "More first-run failures" : "First-run trend"} · {prior.failures}/
                {prior.size} → {recent.failures}/{recent.size} failed
              </strong>
              <span style={{ display: "block", color: "var(--t2)" }}>
                {r.kind === "conversation" ? "Conversation" : "Assignment"} · {r.provider} /{" "}
                {r.model} · {r.execution_profile} · Group {r.tool_group}
              </span>
            </summary>
            <table
              style={{ width: "100%", textAlign: "right", fontVariantNumeric: "tabular-nums" }}
            >
              <caption style={{ textAlign: "left" }}>
                {recent.size} runs per period · newest by start time
              </caption>
              <thead>
                <tr>
                  <th scope="col" style={{ textAlign: "left" }}>
                    First attempts
                  </th>
                  <th scope="col">Earlier</th>
                  <th scope="col">Recent</th>
                </tr>
              </thead>
              <tbody>
                {row("Failed", prior.failures, recent.failures)}
                {row("Retried or resumed", prior.reattempted, recent.reattempted)}
                {row("Lessons sent", prior.sent, recent.sent)}
                {measured("elapsed", "Median time", formatDurationMs)}
                {measured("tokens", "Median tokens", formatInteger)}
                {measured("cost", "Median cost", outcomeCost)}
              </tbody>
            </table>
            <p className="field-hint">
              Only known measurements count toward medians. Fractions show coverage. Time includes
              waits. Inspect the runs below; failures alone don’t establish a cause.
            </p>
          </details>
        );
      })}
    </>
  );
}
