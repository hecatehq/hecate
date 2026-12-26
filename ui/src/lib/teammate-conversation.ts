import type { AgentPresetRecord } from "../types/agent-preset";
import type {
  ChatAgentPresetSnapshotRecord,
  ChatSessionRecord,
  ChatSessionSummaryRecord,
  TeammateWorkspaceSource,
} from "../types/chat";

export type TeammateDestination = {
  teammateID: string;
  projectID?: string;
  expectedMembershipRevision?: string;
  expectedExecutionRevision?: string;
  teammatePresetID?: string;
  personalPolicy?: AgentPresetRecord;
  workspace?: string;
  workspaceFrom?: TeammateWorkspaceSource;
};

// Summaries are enough to offer a candidate. Only the runtime can authorize
// the managed directory; never send the path back as a source folder.
export function teammateWorkspaceSource(
  session: ChatSessionSummaryRecord,
): TeammateWorkspaceSource | undefined {
  const { teammate, latest_run_id: runID } = session;
  if (
    session.agent_id !== "hecate" ||
    !teammate ||
    session.workspace_mode !== "persistent" ||
    session.status !== "completed" ||
    !session.workspace?.trim() ||
    !session.id?.trim() ||
    !session.task_id?.trim() ||
    !runID?.trim()
  )
    return;
  return {
    sessionID: session.id,
    runID,
    originID: teammate.workspace_origin_id ?? session.id,
    workspace: session.workspace,
  };
}

export function matchesWorkspaceSource(
  current: TeammateWorkspaceSource | undefined,
  selected: TeammateWorkspaceSource,
) {
  return (
    current?.sessionID === selected.sessionID &&
    current.runID === selected.runID &&
    current.originID === selected.originID &&
    current.workspace === selected.workspace
  );
}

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
  const from = request.workspaceFrom;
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
    owner.workspace_origin_id === from?.originID &&
    owner.workspace_source_run_id === from?.runID &&
    (from
      ? session.id !== from.sessionID && session.workspace === from.workspace
      : Boolean(session.workspace) === Boolean(request.workspace)) &&
    session.workspace_mode === "persistent",
  );
}
