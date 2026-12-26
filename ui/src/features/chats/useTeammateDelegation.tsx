import { useId, useLayoutEffect, useState } from "react";
import { maxDelegationTargets, projectDelegationBlock } from "../../lib/project-chat-recipient";
import type { ChatSessionRecord } from "../../types/chat";
import type { ChatDelegationTarget } from "../../types/teammate";
import type { useProjectRecipient } from "./ProjectRecipientPicker";

type Props = {
  recipient: ReturnType<typeof useProjectRecipient>;
  session?: ChatSessionRecord;
  provider: string;
  model: string;
  fresh: boolean;
  privateLessons: boolean;
  attachments: boolean;
  unavailable: boolean;
};

export function delegationRoster(recipient: Props["recipient"]) {
  const lead = recipient?.selected;
  const peers = recipient?.choices.filter((choice) => choice.value !== lead?.value) ?? [];
  return {
    lead,
    peers,
    revisions: peers.map((peer) => [
      peer.value,
      peer.label,
      peer.revision,
      peer.expectedExecutionRevision,
      peer.disabled,
    ]),
  };
}

// A grant belongs to this exact lead, roster snapshot and route, not to
// the conversation or the draft. Never reacquire a revision on refresh.
export function useTeammateDelegation({
  recipient,
  session,
  provider,
  model,
  fresh,
  privateLessons,
  attachments,
  unavailable,
}: Props) {
  const roster = delegationRoster(recipient);
  const visible = Boolean(roster.lead && session && roster.peers.length && !unavailable);
  const reason =
    session && projectDelegationBlock(session, provider, model, privateLessons, attachments);
  const key =
    visible && !reason
      ? JSON.stringify([
          session?.id,
          session?.project_id,
          session?.task_id,
          session?.latest_run_id,
          provider,
          model,
          fresh,
          recipient?.address,
          roster.revisions,
        ])
      : "";
  const [grant, setGrant] = useState<{ key: string; targets: ChatDelegationTarget[] }>();
  useLayoutEffect(() => setGrant(undefined), [key]);
  const targets = key && grant?.key === key ? grant.targets : [];
  const controls = visible && (
    <DelegationPicker
      roster={roster}
      reason={reason}
      targets={targets}
      onChange={(targets) => setGrant({ key, targets })}
    />
  );
  return { controls, targets, clear: () => setGrant(undefined) };
}

export function DelegationPicker({
  roster: { lead, peers },
  goal = false,
  reason,
  targets,
  onChange,
}: {
  roster: ReturnType<typeof delegationRoster>;
  goal?: boolean;
  reason?: string;
  targets: ChatDelegationTarget[];
  onChange: (targets: ChatDelegationTarget[]) => void;
}) {
  const descriptionID = useId();
  if (!lead || !peers.length) return null;
  const selected = peers.filter((peer) => targets.some((item) => item.teammate_id === peer.value));
  return (
    <details
      style={{ maxWidth: "100%", fontSize: 12, color: "var(--t1)", overflowWrap: "anywhere" }}
    >
      <summary style={{ cursor: "pointer", paddingBlock: 5 }}>
        {goal ? "Goal helpers" : "Delegate this turn"}
        {selected.length > 0 && `: ${selected.map((peer) => peer.label).join(", ")}`}
      </summary>
      {reason ? (
        <div>{reason}</div>
      ) : (
        <fieldset
          aria-describedby={descriptionID}
          style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
        >
          <legend style={{ padding: 0 }}>
            {goal
              ? `Choose up to two teammates. On the first task, @${lead.label} can ask one to help.`
              : `Choose up to two teammates for @${lead.label} to ask for help.`}
          </legend>
          <div style={{ maxHeight: "24vh", overflowY: "auto", marginBlock: 4 }}>
            {peers.map((peer) => {
              const checked = targets.some((item) => item.teammate_id === peer.value);
              return (
                <label
                  key={peer.value}
                  style={{ display: "flex", gap: 6, alignItems: "baseline", paddingBlock: 4 }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={peer.disabled || (!checked && targets.length >= maxDelegationTargets)}
                    onChange={() => {
                      const target = {
                        teammate_id: peer.value,
                        expected_membership_revision: peer.revision,
                        ...(peer.expectedExecutionRevision
                          ? { expected_execution_revision: peer.expectedExecutionRevision }
                          : {}),
                      };
                      onChange(
                        checked
                          ? targets.filter((item) => item.teammate_id !== peer.value)
                          : [...targets, target],
                      );
                    }}
                  />
                  <span>
                    {peer.label} · {peer.detail ?? "Default permissions"}
                  </span>
                </label>
              );
            })}
          </div>
          <div id={descriptionID}>
            {goal
              ? `This launch only. The helper sees the goal, your guidance, the brief and shared files. They use the same model but may have broader permissions. @${lead.label} returns to verify and report within the 3-task limit.`
              : "Participants see this message and shared files, not earlier messages or private lessons. They use the same model but may have broader permissions. Up to 3 handoffs, one at a time (7 tasks total). Extra model calls may cost more."}
          </div>
        </fieldset>
      )}
    </details>
  );
}
