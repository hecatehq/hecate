import type { AgentPresetRecord } from "../types/agent-preset";
import type { ChatAgentPresetSnapshotRecord, ChatSessionRecord } from "../types/chat";

export type TeammateDestination = {
  teammateID: string;
  projectID?: string;
  expectedMembershipRevision?: string;
  expectedExecutionRevision?: string;
  teammatePresetID?: string;
  personalPolicy?: AgentPresetRecord;
  workspace?: string;
};

// Personal policies have no execution revision. Compare the Chat projection
// the runtime froze, not project-only settings or a mutable policy ID alone.
export function matchesPersonalPolicy(
  snapshot: ChatAgentPresetSnapshotRecord,
  selected: AgentPresetRecord,
) {
  const origins = selected.browser_allowed_origins ?? [];
  return (
    snapshot.id === selected.id &&
    snapshot.tools_enabled === true &&
    selected.tools_enabled === true &&
    snapshot.writes_allowed === selected.writes_allowed &&
    snapshot.network_allowed === selected.network_allowed &&
    (snapshot.approval_policy || "inherit") === (selected.approval_policy || "inherit") &&
    (snapshot.browser_allowed ?? false) === (selected.browser_allowed ?? false) &&
    (snapshot.browser_interactions_allowed ?? false) ===
      (selected.browser_interactions_allowed ?? false) &&
    (snapshot.browser_text_entry_allowed ?? false) ===
      (selected.browser_text_entry_allowed ?? false) &&
    (snapshot.browser_allowed_origins?.length ?? 0) === origins.length &&
    origins.every((origin, index) => snapshot.browser_allowed_origins?.[index] === origin) &&
    (snapshot.instructions ?? "") === (selected.instructions ?? "").trim() &&
    (snapshot.provider_hint ?? "") === (selected.provider_hint ?? "").trim() &&
    (snapshot.model_hint ?? "") === (selected.model_hint ?? "").trim() &&
    (snapshot.execution_profile ?? "") === (selected.execution_profile ?? "").trim()
  );
}

// A successful create alone is insufficient: older runtimes can ignore the
// teammate fields. Check the destination before transferring any draft or file.
export function confirmsTeammate(
  session: ChatSessionRecord,
  request: TeammateDestination,
): boolean {
  const owner = session.teammate;
  const projectID = request.projectID ?? "";
  const policy = projectID ? undefined : (request.personalPolicy?.id ?? request.teammatePresetID);
  return Boolean(
    session.id?.trim() &&
    session.agent_id === "hecate" &&
    owner?.id === request.teammateID &&
    owner.name?.trim() &&
    (session.project_id ?? "") === projectID &&
    (owner.project_id ?? "") === projectID &&
    owner.membership_revision === request.expectedMembershipRevision &&
    owner.execution_revision === request.expectedExecutionRevision &&
    owner.agent_preset_id === request.teammatePresetID &&
    (policy
      ? session.agent_preset?.id === policy && session.agent_preset.tools_enabled === true
      : !session.agent_preset) &&
    (!request.personalPolicy ||
      (session.agent_preset &&
        matchesPersonalPolicy(session.agent_preset, request.personalPolicy))) &&
    !session.workspace_skills?.length &&
    !session.task_id &&
    !session.latest_run_id &&
    !session.messages?.length &&
    Boolean(session.workspace) === Boolean(request.workspace) &&
    session.workspace_mode === "persistent",
  );
}
