import type { TaskArtifactRecord, TaskRunRecord, TaskStepRecord } from "../../types/task";
import { runEvidence } from "./runEvidence";

type SummaryProps = {
  run: TaskRunRecord;
  steps: TaskStepRecord[];
  artifacts: TaskArtifactRecord[];
  onInspect: (step: TaskStepRecord) => void;
};

function patchLabel(patch: TaskArtifactRecord) {
  const name = patch.name
    ?.split(/[\\/]/)
    .at(-1)
    ?.replace(/\.patch$/, "")
    .replace(/[\p{Cc}\p{Cf}]/gu, "�")
    .slice(0, 120);
  const status = ["proposed", "applied", "reverted"].includes(patch.status ?? "")
    ? patch.status
    : "unknown state";
  return (
    <span key={patch.id}>
      <bdi>{name || "Patch"}</bdi> · {status}
    </span>
  );
}

export function RunSummary({ run, steps, artifacts, onInspect }: SummaryProps) {
  if (!["completed", "failed", "cancelled"].includes(run.status)) return null;
  const { incomplete, patches, failures, commands } = runEvidence(run, steps, artifacts);
  const reportedTests = commands.filter((item) => item.label !== "Shell command");
  const stepLink = (step: TaskStepRecord, label: string) => (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      style={{
        whiteSpace: "normal",
        overflowWrap: "anywhere",
        maxWidth: "100%",
        height: "auto",
        textAlign: "left",
      }}
      key={step.id}
      onClick={() => onInspect(step)}
    >
      <span>
        <bdi>{label.replace(/[\p{Cc}\p{Cf}]/gu, "�").slice(0, 100)}</bdi> · step {step.index}
      </span>
    </button>
  );
  return (
    <section
      aria-label="Run summary"
      style={{
        padding: "12px 16px",
        borderBottom: "1px solid var(--border)",
        fontSize: 12,
        lineHeight: 1.55,
        overflowWrap: "anywhere",
      }}
    >
      <h3 className="kicker" style={{ margin: "0 0 8px" }}>
        Run summary
      </h3>
      {incomplete && (
        <p style={{ color: "var(--amber)" }}>
          Partial evidence. Refresh to check for missing steps or artifacts.
        </p>
      )}
      <dl
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 7em) minmax(0, 1fr)",
          gap: "6px 12px",
          margin: 0,
        }}
      >
        <dt>Patches</dt>
        <dd style={{ display: "grid", margin: 0, color: "var(--t1)" }}>
          {patches.length === 0
            ? "No patch records. Other edits may exist."
            : patches.slice(0, 4).map(patchLabel)}
          {patches.length > 4 && <span>+{patches.length - 4} more in artifacts</span>}
        </dd>
        <dt>Test commands</dt>
        <dd style={{ margin: 0, color: "var(--t1)" }}>
          {reportedTests.length === 0 ? (
            "No recognized test commands."
          ) : (
            <>
              {reportedTests
                .slice(0, 4)
                .map(({ step, label }) => stepLink(step, label + " · " + step.status))}
              {reportedTests.length > 4 && <span>+{reportedTests.length - 4} more in Steps</span>}
            </>
          )}
          <div>
            Individual results unverified.
            {commands.length > reportedTests.length &&
              ` Other shell commands: ${commands.length - reportedTests.length}.`}
          </div>
        </dd>
        <dt>Failed steps</dt>
        <dd style={{ margin: 0, color: "var(--t1)" }}>
          {failures.length === 0
            ? "None recorded"
            : failures.slice(0, 4).map((step) => stepLink(step, step.tool_name || step.kind))}
          {failures.length > 4 && <span>+{failures.length - 4} more in Steps</span>}
        </dd>
      </dl>
    </section>
  );
}
