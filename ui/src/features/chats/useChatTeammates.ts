import { createContext, useContext, useEffect, useState } from "react";
import { getTeammates } from "../../lib/api";
import { personalTeammateLabel, teammateLabels } from "../../lib/teammate-labels";
import { teammatePermissions, teammateProfile } from "../../lib/teammate-profile";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { NewTeammateChat } from "../../types/chat";
import type { TeammateRecord } from "../../types/teammate";
import { useProjectRoster } from "../projects/useProjectRoster";

export function useChatTeammates(projectID?: string) {
  const { members, teammates, loading, error, reload } = useProjectRoster(projectID);
  const failed =
    Boolean(error) ||
    members.some(
      (member) =>
        typeof member.membership_revision !== "string" ||
        !member.membership_revision ||
        member.membership_revision.trim() !== member.membership_revision,
    );
  const active = failed
    ? []
    : members.filter((member) => !member.removal_mode && member.teammate_id !== "personal");
  const ids = new Set(active.map((member) => member.teammate_id));
  const directory = new Map(teammates.map((item) => [item.id, item]));
  const labels = teammateLabels(
    teammates.filter(({ id }) => ids.has(id)),
    personalTeammateLabel,
  );
  const choices = active.map(({ teammate_id, membership_revision, role_id }) => ({
    value: teammate_id,
    label: labels.get(teammate_id)!,
    revision: membership_revision,
    roleID: role_id,
    record: directory.get(teammate_id)!,
    ...teammateProfile(directory.get(teammate_id)!),
  }));
  return { projectID, choices, loading, failed, refresh: reload };
}

// The composer and sidebar must agree on the active conversation's roster.
// Keep a single scope-bound snapshot, including refresh and failure states.
// The explicit new-conversation picker still checks the roster on open.
export const ConversationRoster = createContext<ReturnType<typeof useChatTeammates> | null>(null);

export function useConversationRoster(projectID?: string) {
  const active = useContext(ConversationRoster);
  const shared = projectID && active?.projectID === projectID ? active : null;
  const local = useChatTeammates(shared ? undefined : projectID);
  return shared ?? local;
}

export type TeammateChoice = ReturnType<typeof teammateProfile> & {
  value: string;
  label: string;
  revision?: string;
  roleID?: string;
  record?: TeammateRecord;
};

// Both the conversation picker and directory authorize new work by ID and
// revision. Never send directory descriptions or use a label as an address.
export function newTeammateChat(choice: TeammateChoice): NewTeammateChat {
  return {
    teammateID: choice.value,
    ...(choice.revision ? { expectedMembershipRevision: choice.revision } : {}),
    ...(choice.preset
      ? {
          expectedExecutionRevision: choice.expectedExecutionRevision,
          teammatePreset: choice.preset,
        }
      : {}),
  };
}

// The directory is scoped to the visible sidebar or picker.
export function useTeammateDirectory(projectID: string, personalPolicy?: AgentPresetRecord) {
  const project = useConversationRoster(projectID);
  const [directory, setDirectory] = useState<TeammateRecord[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (projectID) return;
    const controller = new AbortController();
    const { signal } = controller;
    getTeammates(signal)
      .then(({ data }) => {
        if (!signal.aborted) setDirectory(data.filter((item) => item.id !== "personal"));
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [projectID, revision]);
  function refresh() {
    if (projectID) return project.refresh();
    setFailed(false);
    setDirectory(null);
    setRevision((n) => n + 1);
  }
  const labels = teammateLabels(directory ?? [], personalTeammateLabel);
  const choices: TeammateChoice[] = projectID
    ? project.choices
    : [
        {
          value: "personal",
          label: personalTeammateLabel,
          disabled: false,
          detail: personalPolicy
            ? `Work policy: ${personalPolicy.name || personalPolicy.id} · ${teammatePermissions(personalPolicy)}`
            : "",
        },
        ...(directory ?? []).map((record) => ({
          value: record.id,
          label: labels.get(record.id)!,
          record,
          ...teammateProfile(record),
        })),
      ];
  return {
    choices,
    loading: projectID ? project.loading : !directory && !failed,
    failed: projectID ? project.failed : failed,
    refresh,
  };
}
