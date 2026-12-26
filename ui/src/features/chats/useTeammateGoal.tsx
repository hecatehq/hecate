import { useLayoutEffect, useState, type RefObject } from "react";
import { activeGoal, goalOwnerMatches, projectGoalBlock } from "../../lib/project-chat-recipient";
import type { ChatGoalRecord, ChatSessionRecord } from "../../types/chat";
import type { ChatGoalRequest } from "../../types/teammate";
import type { useProjectRecipient } from "./ProjectRecipientPicker";

const statusLabels: Record<ChatGoalRecord["status"], string> = {
  running: "Working",
  awaiting_approval: "Waiting for approval",
  blocked: "Needs input",
  review: "Ready for review",
  paused: "Paused",
  failed: "Failed",
  cancelled: "Stopped",
  interrupted: "Interrupted",
};

type Props = {
  session?: ChatSessionRecord;
  recipient: ReturnType<typeof useProjectRecipient>;
  provider: string;
  model: string;
  fresh: boolean;
  privateLessons: boolean;
  attachments: boolean;
  unavailable: boolean;
  message: string;
  focusMessage: () => void;
  detailsRef?: RefObject<HTMLDetailsElement | null>;
};

export function useTeammateGoal({
  session,
  recipient,
  provider,
  model,
  fresh,
  privateLessons,
  attachments,
  unavailable,
  message,
  focusMessage,
  detailsRef,
}: Props) {
  const goal = session?.goal;
  const owner = recipient?.selected;
  const busy = activeGoal(goal);
  const reason = session && projectGoalBlock(session, provider, model, privateLessons, attachments);
  // Pin intent to the reviewed destination and latest goal, never to the draft.
  // If anything changes, require explicit cancellation before an ordinary send.
  const key =
    session && owner && !unavailable && !busy && !reason
      ? JSON.stringify([
          session.id,
          session.project_id,
          session.task_id,
          session.latest_run_id,
          recipient.address,
          provider,
          model,
          fresh,
          goal?.id,
          goal?.turn_id,
        ])
      : "";
  const [choice, setChoice] = useState<{
    sessionID: string;
    key: string;
    request: ChatGoalRequest;
  }>();
  useLayoutEffect(() => {
    setChoice((current) => {
      if (current?.sessionID !== session?.id) return undefined;
      return current && current.key && current.key !== key ? { ...current, key: "" } : current;
    });
  }, [session?.id, key]);
  const selected = choice?.sessionID === session?.id ? choice : undefined;
  const valid = Boolean(key && selected?.key === key);
  const continuing = selected?.request.action === "continue";
  const label = continuing ? "Continue goal" : goal ? "Replace goal" : "Start goal";
  const limitExceeded = Boolean(selected && new TextEncoder().encode(message.trim()).length > 8192);
  const clear = () => setChoice(undefined);
  const controls = session && (goal || selected || (owner && !unavailable)) && (
    <div style={{ maxWidth: "100%", fontSize: 12, color: "var(--t1)", overflowWrap: "anywhere" }}>
      {goal && (
        <details ref={detailsRef} key={goal.turn_id} open={Boolean(selected)}>
          <summary style={{ cursor: "pointer", paddingBlock: 5 }}>
            <span aria-live="polite">
              Goal · @{goal.teammate.name} · {statusLabels[goal.status]} · {goal.steps}{" "}
              {goal.steps === 1 ? "task" : "tasks"}
            </span>
          </summary>
          <div style={{ maxHeight: "20vh", overflowY: "auto", whiteSpace: "pre-wrap" }}>
            <strong>Objective: </strong>
            {goal.objective}
            {goal.report && (
              <div>
                <strong>Latest report: </strong>
                {goal.report}
              </div>
            )}
          </div>
          {goal.status === "review" && (
            <div>Reported complete. Verify the results before relying on them.</div>
          )}
          {goal.status === "interrupted" && (
            <div>
              Check the linked task, pending approvals and workspace before continuing. Edits may
              already be present.
            </div>
          )}
          {busy && <div>You can leave this conversation. Keep the Hecate runtime open.</div>}
        </details>
      )}
      {selected ? (
        <div role="status">
          {!valid ? (
            reason || "Goal setup changed. Cancel and review the current settings."
          ) : (
            <>
              <strong>
                {label} · @{owner?.label}
              </strong>{" "}
              · {provider} / {model}.{" "}
              {continuing
                ? "Send your guidance with the objective and latest report."
                : goal
                  ? "Your message replaces the current goal. Earlier work stays in the conversation."
                  : "Your message becomes the objective."}{" "}
              Uses shared files. Up to 3 consecutive tasks, each with its own approvals, limits and
              costs. You can leave the chat. After a runtime restart, continue manually.
              {limitExceeded && " Shorten the message to 8 KiB."}
            </>
          )}{" "}
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            onClick={() => {
              clear();
              focusMessage();
            }}
          >
            Cancel goal setup
          </button>
        </div>
      ) : (
        !busy &&
        owner &&
        !unavailable && (
          <GoalActions
            goal={goal}
            reason={reason}
            canContinue={Boolean(goal && goalOwnerMatches(goal, recipient?.address ?? null))}
            choose={(request) => {
              if (!key) return;
              setChoice({ sessionID: session.id, key, request });
              focusMessage();
            }}
          />
        )
      )}
    </div>
  );
  return {
    controls,
    request: selected?.request,
    label: selected ? label : undefined,
    blocked: Boolean(selected && (!valid || limitExceeded)),
    clear,
  };
}

function GoalActions({
  goal,
  reason,
  canContinue,
  choose,
}: {
  goal?: ChatGoalRecord;
  reason?: string;
  canContinue: boolean;
  choose: (request: ChatGoalRequest) => void;
}) {
  if (reason)
    return (
      <details>
        <summary style={{ cursor: "pointer", paddingBlock: 5 }}>Background goal</summary>
        {reason}
      </details>
    );
  const previous = goal && { goal_id: goal.id, expected_turn_id: goal.turn_id };
  return (
    <>
      {previous &&
        (canContinue ? (
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            onClick={() => choose({ action: "continue", ...previous })}
          >
            Continue this goal
          </button>
        ) : (
          <span>Choose the original owner to continue.</span>
        ))}
      <button
        className="btn btn-ghost btn-sm"
        type="button"
        onClick={() => choose(previous ? { action: "start", ...previous } : { action: "start" })}
      >
        {goal ? "Replace this goal" : "Background goal"}
      </button>
    </>
  );
}
