import { useLayoutEffect, useState, type RefObject } from "react";
import { formatLocaleDateTime } from "../../lib/format";
import {
  activeGoal,
  goalOwnerMatches,
  goalStatusLabels,
  projectGoalBlock,
} from "../../lib/project-chat-recipient";
import type { ChatGoalRecord, ChatSessionRecord } from "../../types/chat";
import type { ChatDelegationTarget, ChatGoalRequest } from "../../types/teammate";
import type { useProjectRecipient } from "./ProjectRecipientPicker";
import { DelegationPicker, delegationRoster } from "./useTeammateDelegation";

type Props = {
  session?: ChatSessionRecord;
  recipient: ReturnType<typeof useProjectRecipient>;
  provider: string;
  model: string;
  fresh: boolean;
  privateLessons: boolean;
  attachments: boolean;
  unavailable: boolean;
  acceptanceBlocked: boolean;
  message: string;
  focusMessage: () => void;
  accept: () => Promise<boolean>;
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
  acceptanceBlocked,
  message,
  focusMessage,
  accept,
  detailsRef,
}: Props) {
  const goal = session?.goal;
  const roster = delegationRoster(recipient);
  const owner = recipient?.selected;
  const [acceptance, setAcceptance] = useState<{ turn: string; pending: boolean }>();
  const reviewing = goal?.status === "review";
  const accepted = goal?.status === "accepted";
  const result = reviewing && acceptance?.turn === goal.turn_id ? acceptance : undefined;
  const pending = result?.pending;
  const busy = activeGoal(goal);
  const reason = session && projectGoalBlock(session, provider, model, privateLessons, attachments);
  // Pin intent to the reviewed destination and latest goal, never to the draft.
  // If anything changes, require explicit cancellation before an ordinary send.
  const key =
    session && owner && !unavailable && !busy && !reason && !pending
      ? JSON.stringify([
          session.id,
          session.project_id,
          session.task_id,
          session.latest_run_id,
          recipient.address,
          roster.revisions,
          provider,
          model,
          fresh,
          goal?.id,
          goal?.turn_id,
          goal?.status,
        ])
      : "";
  const [choice, setChoice] = useState<{
    sessionID: string;
    key: string;
    request: ChatGoalRequest;
    targets: ChatDelegationTarget[];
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
  const replacing = goal && !accepted;
  const label = continuing
    ? reviewing
      ? "Send feedback"
      : "Continue goal"
    : replacing
      ? "Replace goal"
      : "Start goal";
  const limitExceeded = Boolean(selected && new TextEncoder().encode(message.trim()).length > 8192);
  const clear = () => setChoice(undefined);
  const canContinue = Boolean(goal && goalOwnerMatches(goal, recipient?.address ?? null));
  function choose(request: ChatGoalRequest) {
    if (!session || !key) return;
    setChoice({ sessionID: session.id, key, request, targets: [] });
    focusMessage();
  }
  function start() {
    choose(
      goal
        ? { action: "start", goal_id: goal.id, expected_turn_id: goal.turn_id }
        : { action: "start" },
    );
  }
  async function acceptReview() {
    if (!reviewing || pending || acceptanceBlocked) return;
    const turn = goal.turn_id;
    detailsRef?.current?.querySelector("summary")?.focus({ preventScroll: true });
    setAcceptance({ turn, pending: true });
    const confirmed = await accept().catch(() => false);
    setAcceptance((current) =>
      current?.turn !== turn ? current : confirmed ? undefined : { turn, pending: false },
    );
  }
  const controls = session && (goal || selected || (owner && !unavailable)) && (
    <div style={{ maxWidth: "100%", fontSize: 12, color: "var(--t1)", overflowWrap: "anywhere" }}>
      {goal && (
        <details ref={detailsRef} key={goal.turn_id} open={Boolean(selected)}>
          <summary style={{ cursor: "pointer", paddingBlock: 5 }}>
            <span aria-live="polite">
              Goal · @{goal.teammate.name} · {goalStatusLabels[goal.status]} · {goal.steps}{" "}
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
          {reviewing && !selected && (
            <div style={{ display: "grid", gap: 6, marginBlock: 6 }}>
              <div>
                Check the results first. Accepting closes only this goal. It doesn't merge changes
                or approve tools.
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={acceptanceBlocked || pending}
                  onClick={() => void acceptReview()}
                >
                  {pending ? "Accepting…" : "Accept & close"}
                </button>
                {canContinue && !reason && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={unavailable || pending}
                    onClick={() =>
                      choose({
                        action: "continue",
                        goal_id: goal.id,
                        expected_turn_id: goal.turn_id,
                      })
                    }
                  >
                    Request changes
                  </button>
                )}
              </div>
              {!unavailable && (reason || !canContinue) && (
                <span>To request changes: {reason || "Choose the original owner."}</span>
              )}
              {result && !pending && (
                <div role="alert">
                  Couldn’t confirm acceptance. Refresh the conversation and check the latest goal.
                </div>
              )}
            </div>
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
      {session.goal_reviews?.length ? <ReviewHistory key={session.id} session={session} /> : null}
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
                ? reviewing
                  ? "Describe the changes. Sending resumes this goal with your feedback."
                  : "Send your guidance with the objective and latest report."
                : replacing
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
        !pending &&
        owner &&
        !unavailable && (
          <GoalActions
            goal={goal}
            reason={reason}
            canContinue={canContinue}
            choose={choose}
            start={start}
          />
        )
      )}
      {selected && valid && (
        <DelegationPicker
          goal
          roster={roster}
          targets={selected.targets}
          onChange={(targets) => setChoice({ ...selected, targets })}
        />
      )}
    </div>
  );
  return {
    controls,
    canStart: Boolean(key && !selected),
    start,
    request: selected?.request,
    targets: valid && selected?.targets.length ? selected.targets : undefined,
    label: selected ? label : undefined,
    blocked: Boolean(pending || (selected && (!valid || limitExceeded))),
    clear,
  };
}

function GoalActions({
  goal,
  reason,
  canContinue,
  choose,
  start,
}: {
  goal?: ChatGoalRecord;
  reason?: string;
  canContinue: boolean;
  choose: (request: ChatGoalRequest) => void;
  start: () => void;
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
        goal.status !== "review" &&
        goal.status !== "accepted" &&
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
      <button className="btn btn-ghost btn-sm" type="button" onClick={start}>
        {goal?.status === "accepted" ? "New goal" : goal ? "Replace this goal" : "Background goal"}
      </button>
    </>
  );
}

function ReviewHistory({ session }: { session: ChatSessionRecord }) {
  const reviews = session.goal_reviews ?? [];
  const [open, setOpen] = useState(false);
  const messages = new Map(open ? session.messages?.map((message) => [message.id, message]) : []);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary style={{ cursor: "pointer", paddingBlock: 5 }}>
        Review history · {reviews.length}
      </summary>
      {open && (
        <ol style={{ margin: 0, paddingLeft: 20, maxHeight: "20vh", overflowY: "auto" }}>
          {reviews.map((item) => {
            const message = messages.get(item.message_id);
            const report =
              message?.role === "assistant" && message.turn_id === item.turn_id
                ? message
                : undefined;
            const excerpt = report?.content
              .slice(0, 180)
              .replace(/\p{Cs}$/u, "")
              .replace(/[\p{Cc}\p{Cf}]/gu, " ");
            return (
              <li key={item.turn_id}>
                {item.action === "accepted"
                  ? "Accepted"
                  : item.action === "changes_requested"
                    ? "Changes requested"
                    : "Reviewed"}{" "}
                · <time dateTime={item.created_at}>{formatLocaleDateTime(item.created_at)}</time>
                {report && excerpt && (
                  <div>
                    {report.teammate && (
                      <strong>
                        <bdi>@{report.teammate.name}</bdi>:{" "}
                      </strong>
                    )}
                    <bdi>
                      {excerpt}
                      {excerpt.length < report.content.length && "…"}
                    </bdi>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </details>
  );
}
