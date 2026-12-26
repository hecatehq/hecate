import { useState, type Ref } from "react";
import type { TaskArtifactRecord, TaskRecord, TaskRunRecord } from "../../types/task";
import { ReportFollowUp, type ReportFollowUpTarget } from "./ReportFollowUp";

type Props = {
  task: TaskRecord;
  run: TaskRunRecord;
  artifacts: TaskArtifactRecord[] | null;
  headingRef: Ref<HTMLHeadingElement>;
  target?: ReportFollowUpTarget;
};

const reportLimit = 16_000;

function standalone(work: TaskRecord | TaskRunRecord) {
  return !work.assignment_id && !work.work_item_id && !work.workflow_mode && !work.workflow_version;
}

// Only the native agent loop's final answer is a report. Don't substitute a
// conversation, tool output, activity preview, or another run's summary.
function finalAnswer(run: TaskRunRecord, artifacts: TaskArtifactRecord[]) {
  const answers = artifacts.filter(
    (a) =>
      a.task_id === run.task_id &&
      a.run_id === run.id &&
      a.kind === "summary" &&
      a.name === "agent-final-answer.txt",
  );
  const answer = answers[0];
  if (
    answers.length !== 1 ||
    answer.status !== "ready" ||
    answer.storage_kind !== "inline" ||
    answer.mime_type !== "text/plain" ||
    typeof answer.content_text !== "string"
  )
    return null;
  const text = answer.content_text
    .slice(0, reportLimit)
    .replace(/\r\n?/g, "\n")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, (c) => (c === "\n" || c === "\t" ? c : "�"))
    .trim();
  return text ? { text, truncated: answer.content_text.length > reportLimit } : null;
}

export function TeammateReport({ task, run, artifacts, headingRef, target }: Props) {
  const [expanded, setExpanded] = useState(false);
  const member = task.teammate;
  const review = task.origin_kind === "teammate_review";
  const title = review ? "Teammate review" : "Teammate report";
  // Use frozen attribution, even if the schedule or roster has since changed.
  if (
    !member?.teammate_id?.trim() ||
    member.teammate_id === "personal" ||
    !member.membership_revision?.trim() ||
    !task.project_id?.trim() ||
    task.project_id !== run.project_id ||
    task.execution_kind !== "agent_loop" ||
    (review
      ? !task.origin_id?.trim() ||
        !task.review_source_task_id?.trim() ||
        run.schedule_id ||
        run.schedule_occurrence_id
      : task.origin_kind ||
        task.origin_id ||
        !run.schedule_id?.trim() ||
        !run.schedule_occurrence_id?.trim() ||
        !run.scheduled_for ||
        !Number.isFinite(Date.parse(run.scheduled_for))) ||
    run.source_ref ||
    !standalone(task) ||
    !standalone(run) ||
    run.status !== "completed"
  )
    return null;
  const answer = artifacts && finalAnswer(run, artifacts);
  const preview = answer?.text
    .slice(0, 640)
    .replace(/\p{Cs}$/u, "")
    .split("\n", 8)
    .join("\n");
  const long = answer && preview !== answer.text;
  return (
    <section
      aria-label={title}
      style={{
        padding: "12px 16px",
        borderBottom: "1px solid var(--border)",
        fontSize: 13,
        lineHeight: 1.55,
        overflowWrap: "anywhere",
      }}
    >
      <div
        style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 8 }}
      >
        <h2
          className="kicker cross-surface-focus-target"
          ref={headingRef}
          tabIndex={-1}
          style={{ margin: 0 }}
        >
          {title}
        </h2>
        <span style={{ fontSize: 12, color: "var(--t1)" }}>
          <bdi>{(member.name || member.teammate_id).replace(/[\p{Cc}\p{Cf}]/gu, "�")}</bdi>
          {answer && " · Unverified"}
        </span>
        {long && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show less" : "Read more"}
          </button>
        )}
        {!review && answer && target && target.project.id === task.project_id && (
          <ReportFollowUp
            key={JSON.stringify([task.id, run.id, member.teammate_id, member.membership_revision])}
            target={target}
            member={member}
            taskID={task.id}
            runID={run.id}
            answer={answer}
          />
        )}
      </div>
      {artifacts === null ? (
        <span role="status">Loading report…</span>
      ) : !answer ? (
        <span>No final answer is available for this run.</span>
      ) : (
        <>
          <div dir="auto" style={{ whiteSpace: "pre-wrap" }}>
            {long && !expanded ? preview + "…" : answer.text}
          </div>
          {answer.truncated && (!long || expanded) && (
            <small>Report shortened. Check the run conversation for the full answer.</small>
          )}
        </>
      )}
    </section>
  );
}
