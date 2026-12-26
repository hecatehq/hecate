import type { ChatSessionRecord, ProjectChatRecipient } from "../types/chat";

export const maxDelegationTargets = 2;

export function projectDelegationBlock(
  session: ChatSessionRecord,
  provider: string,
  model: string,
  privateLessons: boolean,
  attachments: boolean,
): string {
  if (session.workspace_mode !== "persistent" && session.workspace_mode !== "ephemeral")
    return "Start a project conversation with an isolated workspace to delegate.";
  if (session.agent_preset || session.mcp_servers?.length)
    return "Start a project conversation without a fixed policy or MCP servers to delegate.";
  if ([provider, model].some((value) => !value?.trim() || value.trim().toLowerCase() === "auto"))
    return "Choose a specific provider and model to delegate.";
  if (privateLessons) return "Delegate without private lessons. Start fresh if lessons are active.";
  if (attachments) return "Remove attachments to delegate this message.";
  return "";
}

// Only an operator choice or a committed turn can change the recipient.
// Refreshing either revision here would silently accept a changed membership
// or a different work policy, including one with broader permissions.
export function resolveProjectChatRecipient(
  session: ChatSessionRecord | null | undefined,
  selection: ProjectChatRecipient | null,
): ProjectChatRecipient | null {
  if (!session?.project_id || session.teammate?.project_id !== session.project_id) return null;
  if (selection?.sessionID === session.id) return selection;
  const messages = session.messages ?? [];
  let teammate = session.teammate;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === "user" && message.teammate) {
      teammate = message.teammate;
      break;
    }
  }
  if (
    !teammate.membership_revision ||
    teammate.project_id !== session.project_id ||
    (teammate.agent_preset_id && !teammate.execution_revision)
  )
    return null;
  return {
    sessionID: session.id,
    teammateID: teammate.id,
    expectedMembershipRevision: teammate.membership_revision,
    expectedExecutionRevision: teammate.execution_revision,
  };
}
