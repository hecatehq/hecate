import type { ChatSessionRecord, ProjectChatRecipient } from "../types/chat";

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
