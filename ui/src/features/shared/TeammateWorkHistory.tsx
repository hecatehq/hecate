import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";

import { ApiError, getTeammateOutcomes } from "../../lib/api";
import {
  formatAbsoluteTime,
  formatDurationMs,
  formatInteger,
  formatMicrosUSD,
} from "../../lib/format";
import type {
  TeammateOutcomeRecord,
  TeammateOutcomeTarget,
  TeammateOutcomesResponse,
} from "../../types/teammate";
import { CopyableID } from "./CopyableID";
import { Icon, Icons } from "./Icons";

type Props = {
  label: string;
  target: TeammateOutcomeTarget;
  disabled?: boolean;
};
type Sample = TeammateOutcomesResponse["data"];

export function TeammateWorkHistory(props: Props) {
  // A new membership must start collapsed, even for the same teammate and project.
  const { teammate_id, scope, project_id, membership_revision } = props.target;
  const key = JSON.stringify([teammate_id, scope, project_id, membership_revision, props.disabled]);
  return <HistoryDisclosure key={key} {...props} />;
}

function HistoryDisclosure({ label, target, disabled }: Props) {
  const id = useId();
  const [history, setHistory] = useState<Sample | "loading" | "error" | "unavailable">();
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);

  async function toggle() {
    request.current?.abort();
    if (history) {
      setHistory(undefined);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setHistory("loading");
    try {
      const { object, data } = await getTeammateOutcomes(target, signal);
      if (signal.aborted) return;
      if (
        object !== "teammate_outcomes" ||
        data.teammate_id !== target.teammate_id ||
        data.scope !== target.scope ||
        data.project_id !== target.project_id ||
        data.membership_revision !== target.membership_revision ||
        !Array.isArray(data.outcomes)
      ) {
        setHistory("error");
        return;
      }
      setHistory(data);
    } catch (error) {
      if (!signal.aborted)
        setHistory(error instanceof ApiError && error.status === 404 ? "unavailable" : "error");
    }
  }

  const name = `Work history for ${label}`;
  return (
    <div style={{ minWidth: 0, overflowWrap: "anywhere", color: "var(--t1)", fontSize: 12 }}>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-label={name}
        aria-expanded={!!history}
        aria-controls={history ? id : undefined}
        disabled={disabled}
        onClick={() => void toggle()}
      >
        <Icon d={history ? Icons.chevD : Icons.chevR} size={12} />
        Work history
      </button>
      {history && (
        <section id={id} aria-label={name} style={{ padding: "4px 8px", lineHeight: 1.5 }}>
          {history === "loading" ? (
            <div role="status">Loading work history…</div>
          ) : history === "unavailable" ? (
            <div role="alert">
              {target.scope === "project"
                ? "This project is no longer available."
                : "This teammate is no longer available."}
            </div>
          ) : history === "error" ? (
            <div role="alert">
              Could not load work history.{" "}
              {target.scope === "project"
                ? "Reopen the roster to check this membership."
                : "Close and reopen work history to try again."}
            </div>
          ) : (
            <OutcomeSample sample={history} />
          )}
        </section>
      )}
    </div>
  );
}

function OutcomeSample({ sample }: { sample: Sample }) {
  const { outcomes, scope, sample_limit } = sample;
  const counts = { completed: 0, failed: 0, cancelled: 0 };
  let reattempts = 0;
  for (const outcome of outcomes) {
    counts[outcome.status]++;
    reattempts += outcome.reattempts;
  }
  const context = scope === "personal" ? "Personal chats" : "This project · current membership";
  if (!outcomes.length) {
    return <div role="status">{context} · No finished first runs yet.</div>;
  }
  return (
    <>
      <div role="status" style={{ marginBottom: 8 }}>
        <div style={{ color: "var(--t2)" }}>
          {context} · Up to {sample_limit} recent tasks
        </div>
        <strong>
          {outcomes.length} first {outcomes.length === 1 ? "run" : "runs"}
        </strong>
        <div>
          {counts.completed} completed · {counts.failed} failed · {counts.cancelled} cancelled
        </div>
        <div>Retries and resumes: {reattempts} (excludes new messages)</div>
      </div>
      {outcomes.map((outcome) => (
        <Outcome key={outcome.run_id} run={outcome} />
      ))}
    </>
  );
}

function Outcome({ run }: { run: TeammateOutcomeRecord }) {
  const { elapsed_ms, cost_micros_usd, total_tokens } = run;
  const cost =
    cost_micros_usd == null
      ? "Unknown"
      : cost_micros_usd > 0 && cost_micros_usd < 1000
        ? "<$0.001"
        : formatMicrosUSD(cost_micros_usd);
  return (
    <details style={{ borderTop: "1px solid var(--border)" }}>
      <summary style={{ cursor: "pointer", padding: "6px 0" }}>
        {run.kind === "assignment" ? "Assignment" : "Conversation"} · {run.status}
        <span style={{ display: "block", color: "var(--t2)" }}>
          {formatAbsoluteTime(run.started_at) || "Start time unknown"}
        </span>
      </summary>
      <dl
        style={{
          display: "grid",
          gridTemplateColumns: "fit-content(42%) minmax(0, 1fr)",
          gap: "3px 8px",
          margin: "0 0 8px",
        }}
      >
        <Field label="Provider">{run.provider?.trim() || "Unknown"}</Field>
        <Field label="Model">{run.model?.trim() || "Unknown"}</Field>
        <Field label="Execution profile">{run.execution_profile?.trim() || "Unknown"}</Field>
        <Field label="Duration">
          {elapsed_ms == null ? "Unknown" : formatDurationMs(elapsed_ms)}
        </Field>
        <Field label="Cost">{cost}</Field>
        <Field label="Tokens">
          {total_tokens == null ? "Unknown" : formatInteger(total_tokens)}
        </Field>
        <Field label="Retries and resumes">{run.reattempts}</Field>
        <Field label="Task">
          <CopyableID text={run.task_id} compact />
        </Field>
        <Field label="Run">
          <CopyableID text={run.run_id} compact />
        </Field>
      </dl>
    </details>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt style={{ color: "var(--t2)" }}>{label}</dt>
      <dd style={{ margin: 0 }}>{children}</dd>
    </>
  );
}
