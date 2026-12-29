import { useEffect, useState } from "react";
import { ApiError } from "../../lib/api";
import { deliverTeammateMessage, previewTeammateMessage } from "../../lib/teammate-messages";
import type { TaskRecord, TaskRunRecord } from "../../types/task";
import type { TeammateMessageReview, TeammateMessageSource } from "../../types/teammate-message";
import { useChatTeammates } from "../chats/useChatTeammates";
import { Modal } from "../shared/Overlays";

export function TeammateMessageSender({
  task,
  run,
  projectID,
}: {
  task: TaskRecord;
  run: TaskRunRecord;
  projectID: string;
}) {
  const [open, setOpen] = useState(false);
  const member = task.teammate;
  if (
    !projectID ||
    projectID !== task.project_id ||
    projectID !== run.project_id ||
    task.id !== run.task_id ||
    !member?.membership_revision ||
    !member.teammate_id ||
    member.teammate_id === "personal" ||
    task.execution_kind !== "agent_loop" ||
    task.workflow_mode ||
    run.workflow_mode ||
    run.status !== "completed"
  )
    return null;
  return (
    <>
      <button
        className="btn btn-ghost btn-sm"
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Message teammate
      </button>
      {open && (
        <SendReview
          projectID={projectID}
          source={{
            sender_id: member.teammate_id,
            sender_revision: member.membership_revision,
            task_id: task.id,
            run_id: run.id,
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function SendReview({
  projectID,
  source,
  onClose,
}: {
  projectID: string;
  source: TeammateMessageSource;
  onClose: () => void;
}) {
  const { choices, loading, failed } = useChatTeammates(projectID);
  const from = choices.find(
    (c) => c.value === source.sender_id && c.revision === source.sender_revision,
  );
  const peers = choices.filter((c) => c.value !== source.sender_id);
  const [id, setID] = useState("");
  const to = peers.find((c) => c.value === id);
  const revision = to?.revision;
  const [review, setReview] = useState<TeammateMessageReview>();
  const [status, setStatus] = useState<"idle" | "unavailable" | "sending" | "sent" | "failed">(
    "idle",
  );
  const [error, setError] = useState("");
  const { sender_id, sender_revision, task_id, run_id } = source;
  const pending = status === "sending";
  useEffect(() => {
    if (!id || !revision) return;
    const controller = new AbortController();
    const { signal } = controller;
    void previewTeammateMessage(
      { project_id: projectID, recipient_id: id, recipient_revision: revision },
      { sender_id, sender_revision, task_id, run_id },
      signal,
    )
      .then((result) => {
        if (!signal.aborted) setReview(result);
      })
      .catch(() => {
        if (!signal.aborted) setStatus("unavailable");
      });
    return () => controller.abort();
  }, [id, revision, projectID, sender_id, sender_revision, task_id, run_id]);
  const ready =
    status === "idle" &&
    review &&
    from &&
    to &&
    review.recipient_id === to.value &&
    review.recipient_revision === to.revision;
  async function send() {
    if (!ready || !review || !revision) return;
    setStatus("sending");
    try {
      await deliverTeammateMessage(
        { project_id: projectID, recipient_id: id, recipient_revision: revision },
        source,
        review.preview_digest,
      );
      setStatus("sent");
    } catch (err) {
      setStatus("failed");
      setError(
        err instanceof ApiError && err.status === 409
          ? err.message
          : "Could not confirm delivery. Check the recipient’s messages before trying again.",
      );
    }
  }
  return (
    <Modal
      title="Message teammate"
      onClose={onClose}
      dismissible={!pending}
      focusToken={status}
      footer={
        status === "sent" || status === "failed" ? (
          <button className="btn btn-primary" type="button" onClick={onClose}>
            Close
          </button>
        ) : (
          <button
            className="btn btn-primary"
            type="button"
            disabled={!ready}
            onClick={() => void send()}
          >
            {pending ? "Sending…" : "Send to mailbox"}
          </button>
        )
      }
    >
      <div
        style={{
          display: "grid",
          gap: 12,
          lineHeight: 1.55,
          fontSize: 13,
          overflowWrap: "anywhere",
        }}
      >
        {loading ? (
          <span role="status">Checking project roster…</span>
        ) : failed || !from ? (
          <span role="alert">Couldn’t confirm the original sender’s project membership.</span>
        ) : !peers.length ? (
          <p>Add another teammate to this project to send a message.</p>
        ) : status === "sent" ? (
          <span role="status">
            Sent to <bdi>{to?.label}</bdi>. Open the teammate’s profile → Messages to review it. No
            work started.
          </span>
        ) : status === "failed" ? (
          <span role="alert">{error}</span>
        ) : (
          <>
            <span>
              Forward <bdi>{from.label}</bdi>’s final answer. This won’t start work or share the
              workspace.
            </span>
            <label>
              Recipient
              <select
                className="input"
                style={{ width: "100%", textOverflow: "ellipsis" }}
                value={id}
                disabled={pending}
                onChange={(e) => {
                  setReview(undefined);
                  setStatus("idle");
                  setID(e.target.value);
                }}
              >
                <option value="">Choose a project teammate</option>
                {peers.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            {status === "unavailable" ? (
              <span role="alert">
                Couldn’t verify this final answer or membership. Refresh the run before trying
                again.
              </span>
            ) : review ? (
              <>
                <strong>Unverified answer{review.truncated ? " (excerpt)" : ""}</strong>
                <div dir="auto" style={{ whiteSpace: "pre-wrap" }}>
                  {review.excerpt}
                </div>
                <small>
                  Check for sensitive information before sending. Only this text and a reference to
                  the run will be available in Messages.
                </small>
              </>
            ) : (
              id && <span role="status">Checking final answer…</span>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
