import { useChat } from "../../app/state/chat";
import { resolveProjectChatRecipient } from "../../lib/project-chat-recipient";
import { DropdownPicker } from "../shared/DropdownPicker";
import { Icon, Icons } from "../shared/ui";
import { useChatTeammates } from "./useChatTeammates";

export function useProjectRecipient() {
  const { activeChatSession: session, projectChatRecipient } = useChat().state;
  const projectID = session?.teammate ? session.project_id : undefined;
  const roster = useChatTeammates(projectID);
  if (!projectID || !session) return null;
  const address = resolveProjectChatRecipient(session, projectChatRecipient);
  const selected = roster.choices.find(
    (choice) =>
      choice.value === address?.teammateID &&
      choice.revision === address.expectedMembershipRevision,
  );
  return { ...roster, address, selected, sessionID: session.id };
}

export function ProjectRecipientPicker({
  recipient,
  disabled,
}: {
  recipient: NonNullable<ReturnType<typeof useProjectRecipient>>;
  disabled: boolean;
}) {
  const { actions } = useChat();
  const { sessionID, choices, selected, loading, failed, refresh } = recipient;
  const label = selected?.label ?? "Choose teammate";
  const notice = loading
    ? "Loading project roster…"
    : failed
      ? "Could not load the project roster."
      : !choices.length
        ? "Add a teammate to this project’s roster first."
        : !selected
          ? "Membership changed. Choose a teammate to send."
          : "";

  return (
    <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
      <DropdownPicker
        ariaLabel={`Project recipient: @${label}`}
        options={choices}
        value={selected?.value ?? ""}
        placeholder={label}
        triggerPrefix="@"
        triggerMaxWidth={192}
        placement="up"
        disabled={disabled}
        onChange={(teammateID) => {
          const choice = choices.find((item) => item.value === teammateID);
          if (!choice || disabled) return;
          actions.setProjectChatRecipient({
            sessionID,
            teammateID,
            expectedMembershipRevision: choice.revision,
          });
        }}
      />
      <button
        type="button"
        aria-label="Refresh project roster"
        title="Refresh project roster"
        className="btn btn-ghost btn-sm"
        disabled={disabled || loading}
        onClick={refresh}
      >
        <Icon d={Icons.refresh} size={12} />
      </button>
      {notice && (
        <span role="status" style={{ fontSize: 11, color: "var(--t2)" }}>
          {notice}
        </span>
      )}
    </div>
  );
}
