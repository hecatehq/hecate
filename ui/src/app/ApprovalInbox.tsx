import { useLayoutEffect, useRef, useState } from "react";
import { Modal } from "../features/shared/Overlays";
import { agentApprovalToolKindLabel } from "../lib/agent-approval-labels";
import { formatAbsoluteTime } from "../lib/format";
import { formatRelativeTime } from "../lib/runtime-utils";
import type { PendingApproval, TeammateInboxItem } from "../types/approval-inbox";
import { useApprovalInbox } from "./useApprovalInbox";

type Props = {
  disabled: boolean;
  onReview: (entry: PendingApproval | TeammateInboxItem) => void;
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
function eventKey(entry: TeammateInboxItem) {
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

export function ApprovalInbox({ disabled, onReview, agentName, projectName }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(() => new Set<string>());
  const { approvals, teammates, refresh } = useApprovalInbox(open);
  const rows =
    typeof teammates === "string"
      ? []
      : teammates.data.map((entry) => {
          const key = eventKey(entry);
          return { entry, key, hidden: hidden.has(key) };
        });
  const hiddenCount = rows.filter((row) => row.hidden).length;
  const count =
    (typeof approvals === "string" ? 0 : approvals.data.length) + rows.length - hiddenCount;
  // Only approvals guarantee another actionable row. The teammate feed
  // may have reached its scan bound without finding any additional work.
  const truncated = typeof approvals !== "string" && approvals.has_more;
  const unavailable = approvals === "unavailable" || teammates === "unavailable";
  const label = count ? `Waiting for you · ${count}${truncated ? "+" : ""}` : "Inbox";

  function review(entry: PendingApproval | TeammateInboxItem) {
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
        title="Review approvals and teammate updates"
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
          title="Waiting for you"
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
                <p>
                  Review each request in its Task or Chat.{" "}
                  {approvals.has_more ? "Showing the oldest 50 requests." : ""}
                </p>
                <ul className="approval-inbox-list">
                  {approvals.data.map((entry) => {
                    const native = entry.source === "task";
                    const name = native ? "Task" : agentName(entry.adapter_id);
                    const kind =
                      entry.kind === "agent_loop_tool_call"
                        ? "tool call"
                        : agentApprovalToolKindLabel(entry.kind);
                    return (
                      <li key={JSON.stringify([entry.source, entry.id])}>
                        <InboxButton
                          disabled={disabled}
                          onClick={() => review(entry)}
                          name={`${name} · ${kind}`}
                          detail={native ? entry.task_id : entry.session_id}
                          time={entry.created_at}
                        />
                      </li>
                    );
                  })}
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
                rows={rows}
                hiddenCount={hiddenCount}
                hasMore={teammates.has_more}
                onToggle={toggleHidden}
                onReview={review}
                projectName={projectName}
                disabled={disabled}
              />
            )}
          </section>
        </Modal>
      )}
    </>
  );
}

function TeammateUpdates({
  rows,
  hiddenCount,
  hasMore,
  onToggle,
  onReview,
  projectName,
  disabled,
}: Pick<Props, "onReview" | "projectName" | "disabled"> & {
  rows: { entry: TeammateInboxItem; key: string; hidden: boolean }[];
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
        <h3>Teammates</h3>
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
      {hasMore && <p>Older updates may be omitted.</p>}
      {!rows.length && !hasMore && <p role="status">No teammate updates.</p>}
      {rows.length > 0 && (
        <ul className="approval-inbox-list">
          {rows.map(({ entry, key, hidden }) => {
            if (hidden && !showHidden) return null;
            const name = `${entry.teammate_name} · ${reasons[entry.status]}`;
            const destination =
              entry.source === "goal"
                ? `Chat · ${entry.session_id}`
                : `Task · ${entry.title || entry.task_id}`;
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
