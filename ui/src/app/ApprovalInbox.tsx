import { useRef, useState } from "react";
import { Modal } from "../features/shared/Overlays";
import { agentApprovalToolKindLabel } from "../lib/agent-approval-labels";
import { formatAbsoluteTime, formatDurationRange } from "../lib/format";
import type { PendingApproval } from "../types/approval-inbox";
import { useApprovalInbox } from "./useApprovalInbox";

type Props = {
  disabled: boolean;
  onReview: (entry: PendingApproval) => void;
  agentName: (id: string) => string;
};

export function ApprovalInbox({ disabled, onReview, agentName }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { snapshot, refresh } = useApprovalInbox(open);
  const ready = typeof snapshot !== "string";
  const count = ready ? snapshot.data.length : 0;
  const label =
    count && ready ? `Waiting for you · ${count}${snapshot.has_more ? "+" : ""}` : "Approvals";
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
          snapshot === "unavailable" ? "Approvals unavailable · Retry" : "Review pending approvals"
        }
        onClick={() => {
          refresh();
          setOpen(true);
        }}
      >
        {label}
        {snapshot === "unavailable" ? " · unavailable" : ""}
      </button>
      {open && (
        <Modal
          title="Waiting for you"
          returnFocusRef={trigger}
          onClose={() => setOpen(false)}
          footer={
            <button
              className="btn btn-sm"
              type="button"
              disabled={snapshot === "loading"}
              onClick={refresh}
            >
              Refresh
            </button>
          }
        >
          {snapshot === "loading" && <p role="status">Checking for approvals…</p>}
          {snapshot === "unavailable" && (
            <p role="alert">Couldn’t load approvals. Refresh to try again.</p>
          )}
          {ready &&
            (!count ? (
              <p role="status">No pending approvals.</p>
            ) : (
              <>
                <p className="approval-inbox-note">
                  Review each request in its Task or Chat.{" "}
                  {snapshot.has_more ? "Showing the oldest 50 requests." : ""}
                </p>
                <ul className="approval-inbox-list">
                  {snapshot.data.map((entry) => {
                    const native = entry.source === "task";
                    const name = native ? "Task" : agentName(entry.adapter_id);
                    const kind =
                      entry.kind === "agent_loop_tool_call"
                        ? "tool call"
                        : agentApprovalToolKindLabel(entry.kind);
                    return (
                      <li key={JSON.stringify([entry.source, entry.id])}>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            setOpen(false);
                            onReview(entry);
                          }}
                        >
                          <span>
                            <strong>
                              {name} · {kind}
                            </strong>
                            <small>{native ? entry.task_id : entry.session_id}</small>
                          </span>
                          <time
                            dateTime={entry.created_at}
                            title={formatAbsoluteTime(entry.created_at)}
                          >
                            {formatDurationRange(entry.created_at)}
                          </time>
                          <span aria-hidden="true">›</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            ))}
        </Modal>
      )}
    </>
  );
}
