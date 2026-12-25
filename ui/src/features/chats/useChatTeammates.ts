import { personalTeammateLabel, teammateLabels } from "../../lib/teammate-labels";
import { teammateProfile } from "../../lib/teammate-profile";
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
  const choices = active.map(({ teammate_id, membership_revision }) => ({
    value: teammate_id,
    label: labels.get(teammate_id)!,
    revision: membership_revision,
    ...teammateProfile(directory.get(teammate_id)!),
  }));
  return { choices, loading, failed, refresh: reload };
}
