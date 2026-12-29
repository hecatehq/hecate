import { useLayoutEffect, useRef, useState } from "react";
import { Modal } from "../features/shared/Overlays";
import { agentApprovalToolKindLabel } from "../lib/agent-approval-labels";
import { formatAbsoluteTime } from "../lib/format";
import { formatRelativeTime } from "../lib/runtime-utils";
import { chatTeammateLabeler } from "../lib/teammate-labels";
import type { PendingApproval, TeammateInboxItem, TeammateReport } from "../types/approval-inbox";
import type { ChatSessionSummaryRecord } from "../types/chat";
import { useApprovalInbox } from "./useApprovalInbox";

type Update = TeammateInboxItem | TeammateReport;

type Props = {
  sessions?: ChatSessionSummaryRecord[];
  reviewTurn?: string;
  disabled: boolean;
  onReview: (entry: PendingApproval | Update) => void;
  agentName: (id: string) => string;
  projectName: (id: string) => string;
};

const reasons: Record<TeammateInboxItem["status"], string> = {
  blocked: "Goal needs input",
  paused: "Goal paused",
  interrupted: "Goal interrupted",
  failed: "Goal failed",
  review: "Goal ready for review",
  trigger_failed: "Responsibility didn’t start",
  run_failed: "Responsibility run failed",
};

// Keep only event identities in memory, never names, titles or timestamps:
// ordinary edits shouldn't resurface a hidden request, but new work should.
function eventKey(entry: Update) {
  const identity =
    entry.source === "goal"
      ? [entry.session_id, entry.goal_id, entry.turn_id]
      : [entry.task_id, entry.occurrence_id, entry.run_id];
  return JSON.stringify([
    entry.project_id,
    entry.teammate_id,
    entry.source,
    ...identity,
    entry.status,
  ]);
}

function updateRows(entries: Update[], hidden: Set<string>) {
  const rows = entries.map((entry) => {
    const key = eventKey(entry);
    return { entry, key, hidden: hidden.has(key) };
  });
  const hiddenCount = rows.filter((row) => row.hidden).length;
  return { rows, hiddenCount, visible: rows.length - hiddenCount };
}

// Labels use only summaries already visible to this operator. Do not fetch
// transcripts, commands or Task details when opening the Inbox.
function approvalRows(
  entries: PendingApproval[],
  sessions: ChatSessionSummaryRecord[],
  { projectName, agentName }: Pick<Props, "projectName" | "agentName">,
) {
  const label = chatTeammateLabeler(sessions);
  const rows = entries.map((entry) => {
    const native = entry.source === "task";
    const session = sessions.find((row) =>
      native
        ? row.task_id === entry.task_id && row.latest_run_id === entry.run_id
        : row.id === entry.session_id && row.agent_id === entry.adapter_id,
    );
    // A project conversation names its starter. A later turn can belong
    // to another teammate, so it only supplies the conversation context.
    const owner = native
      ? session?.teammate && !session.project_id
        ? label(session.teammate)
        : "Task"
      : agentName(entry.adapter_id);
    const kind =
      entry.kind === "agent_loop_tool_call" ? "tool call" : agentApprovalToolKindLabel(entry.kind);
    const context = [session?.project_id && projectName(session.project_id), session?.title?.trim()]
      .filter(Boolean)
      .join(" · ");
    const detail = context || (native ? "Review in Tasks" : "Review in conversation");
    return { entry, name: `${owner} · ${kind}`, detail };
  });
  // Two pending operations can have identical metadata and age. Keep their
  // display positions distinct while routing exclusively by owner and id.
  return rows.map(({ entry, name, detail }, index) => {
    const duplicate = rows.some(
      (row, i) => i !== index && row.name === name && row.detail === detail,
    );
    return { entry, name, detail: duplicate ? `${detail} · Request ${index + 1}` : detail };
  });
}

export function ApprovalInbox({
  disabled,
  onReview,
  agentName,
  projectName,
  reviewTurn,
  sessions,
}: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(() => new Set<string>());
  const { approvals, teammates, reports, refresh } = useApprovalInbox(open, reviewTurn);
  const attention = updateRows(typeof teammates === "string" ? [] : teammates.data, hidden);
  const completed = updateRows(reports ?? [], hidden);
  const count = (typeof approvals === "string" ? 0 : approvals.data.length) + attention.visible;
  // Only approvals guarantee another actionable row. The teammate feed
  // may have reached its scan bound without finding any additional work.
  const truncated = typeof approvals !== "string" && approvals.has_more;
  const unavailable =
    approvals === "unavailable" || teammates === "unavailable" || reports === null;
  const moreReports = typeof teammates !== "string" && teammates.reports_have_more === true;
  const reportLabel = `Reports · ${completed.visible}${moreReports ? "+" : ""}`;
  const label = count
    ? `Waiting for you · ${count}${truncated ? "+" : ""}`
    : completed.visible
      ? reportLabel
      : "Inbox";

  function review(entry: PendingApproval | Update) {
    setOpen(false);
    onReview(entry);
  }

  function toggleHidden(key: string) {
    setHidden((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next.size > 200 ? new Set([...next].slice(-200)) : next;
    });
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="approval-inbox-trigger"
        data-waiting={count > 0}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          completed.visible
            ? `Review approvals and teammate updates · ${reportLabel}`
            : "Review approvals and teammate updates"
        }
        onClick={() => {
          refresh();
          setOpen(true);
        }}
      >
        {label}
        {unavailable &&
          (approvals === "unavailable" && teammates === "unavailable"
            ? " · unavailable"
            : " · partial")}
      </button>
      {open && (
        <Modal
          title="Inbox"
          returnFocusRef={trigger}
          focusToken={[approvals, teammates, hidden]}
          onClose={() => setOpen(false)}
          footer={
            <button
              className="btn btn-sm"
              type="button"
              disabled={approvals === "loading" && teammates === "loading"}
              onClick={refresh}
            >
              Refresh
            </button>
          }
        >
          <section aria-label="Approvals" className="approval-inbox-section">
            <h3>Approvals</h3>
            {approvals === "loading" ? (
              <p role="status">Checking for approvals…</p>
            ) : approvals === "unavailable" ? (
              <p role="alert">Couldn’t load approvals. Refresh to try again.</p>
            ) : !approvals.data.length ? (
              <p role="status">No pending approvals.</p>
            ) : (
              <>
                {approvals.has_more && <p>Showing the oldest 50 requests.</p>}
                <ul className="approval-inbox-list">
                  {approvalRows(approvals.data, sessions ?? [], { projectName, agentName }).map(
                    ({ entry, name, detail }) => (
                      <li key={JSON.stringify([entry.source, entry.id])}>
                        <InboxButton
                          disabled={disabled}
                          onClick={() => review(entry)}
                          name={name}
                          detail={detail}
                          time={entry.created_at}
                        />
                      </li>
                    ),
                  )}
                </ul>
              </>
            )}
          </section>
          <section aria-label="Teammates" className="approval-inbox-section">
            {typeof teammates === "string" ? (
              <>
                <h3>Teammates</h3>
                {teammates === "loading" ? (
                  <p role="status">Checking for teammate updates…</p>
                ) : (
                  <p role="alert">Couldn’t load teammate updates. Refresh to try again.</p>
                )}
              </>
            ) : (
              <TeammateUpdates
                title="Teammates"
                sessions={sessions}
                {...attention}
                hasMore={teammates.has_more}
                onToggle={toggleHidden}
                onReview={review}
                projectName={projectName}
                disabled={disabled}
              />
            )}
          </section>
          {reports === null ? (
            <section aria-label="Reports" className="approval-inbox-section">
              <h3>Reports</h3>
              <p role="alert">Couldn’t load reports. Refresh to try again.</p>
            </section>
          ) : (
            completed.rows.length > 0 && (
              <section aria-label="Reports" className="approval-inbox-section">
                <TeammateUpdates
                  title="Reports"
                  {...completed}
                  hasMore={moreReports}
                  onToggle={toggleHidden}
                  onReview={review}
                  projectName={projectName}
                  disabled={disabled}
                />
              </section>
            )
          )}
        </Modal>
      )}
    </>
  );
}

function TeammateUpdates({
  title,
  sessions,
  rows,
  hiddenCount,
  hasMore,
  onToggle,
  onReview,
  projectName,
  disabled,
}: Pick<Props, "onReview" | "projectName" | "disabled" | "sessions"> & {
  title: "Teammates" | "Reports";
  rows: { entry: Update; key: string; hidden: boolean }[];
  hiddenCount: number;
  hasMore: boolean;
  onToggle: (key: string) => void;
}) {
  const [showHidden, setShowHidden] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const transferFocus = useRef(false);
  useLayoutEffect(() => {
    if (transferFocus.current) toggle.current?.focus();
    transferFocus.current = false;
  }, [hiddenCount]);
  return (
    <>
      <div className="approval-inbox-heading">
        <h3>{title}</h3>
        {hiddenCount > 0 && (
          <button
            ref={toggle}
            type="button"
            className="btn btn-ghost btn-sm"
            aria-pressed={showHidden}
            onClick={() => setShowHidden(!showHidden)}
          >
            {showHidden ? "Hide again" : "Show hidden"} ({hiddenCount})
          </button>
        )}
      </div>
      {hiddenCount > 0 && <p>Hidden updates stay out of the count until you reload.</p>}
      {title === "Reports" ? (
        <p>
          Open a completed run to read the teammate’s answer.
          {hasMore && " Showing the latest 20 reports."}
        </p>
      ) : (
        hasMore && <p>Older updates may be omitted.</p>
      )}
      {!rows.length && !hasMore && <p role="status">No teammate requests.</p>}
      {rows.length > 0 && (
        <ul className="approval-inbox-list">
          {rows.map(({ entry, key, hidden }) => {
            if (hidden && !showHidden) return null;
            const name =
              entry.status === "completed"
                ? `${entry.teammate_name} · ${entry.title || "Completed task"}`
                : `${entry.teammate_name} · ${reasons[entry.status]}`;
            const destination =
              entry.status === "completed"
                ? `${entry.step_count} step${entry.step_count === 1 ? "" : "s"} · ${entry.artifact_count} artifact${entry.artifact_count === 1 ? "" : "s"}`
                : entry.source === "goal"
                  ? sessions?.find(
                      (row) => row.id === entry.session_id && row.project_id === entry.project_id,
                    )?.title || "Conversation"
                  : entry.title || "Recurring task";
            const detail = `${projectName(entry.project_id)} · ${destination}`;
            const action = hidden ? "Restore" : "Hide for this session";
            return (
              <li key={key}>
                <InboxButton
                  disabled={disabled}
                  onClick={() => onReview(entry)}
                  name={name}
                  detail={detail}
                  time={entry.updated_at}
                />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  title={action}
                  aria-label={`${action}: ${name} · ${detail}`}
                  onClick={() => {
                    if (hidden && hiddenCount === 1) setShowHidden(false);
                    transferFocus.current = !hidden && !showHidden;
                    onToggle(key);
                  }}
                >
                  {hidden ? "Restore" : "Hide"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function InboxButton({
  name,
  detail,
  time,
  disabled,
  onClick,
}: {
  name: string;
  detail: string;
  time: string;
  disabled: boolean;
  onClick: () => void;
}) {
  const age = formatRelativeTime(time).label;
  return (
    <button
      className="approval-inbox-open"
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={`${name} · ${detail} · ${age}`}
    >
      <span>
        <strong>{name}</strong>
        <small>{detail}</small>
      </span>
      <time dateTime={time} title={formatAbsoluteTime(time)}>
        {age}
      </time>
      <span aria-hidden="true">›</span>
    </button>
  );
}
