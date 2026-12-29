import { useChat } from "../../app/state/chat";
import { resolveProjectChatRecipient } from "../../lib/project-chat-recipient";
import { DropdownPicker } from "../shared/DropdownPicker";
import { Icon, Icons } from "../shared/ui";
import { useConversationRoster } from "./useChatTeammates";

export function useProjectRecipient() {
  const { activeChatSession: session, projectChatRecipient } = useChat().state;
  const projectID = session?.teammate ? session.project_id : undefined;
  const roster = useConversationRoster(projectID);
  if (!projectID || !session) return null;
  const address = resolveProjectChatRecipient(session, projectChatRecipient);
  const choices = session.agent_preset
    ? roster.choices.map((choice) => {
        if (!choice.preset) return choice;
        const detail = "This chat has a fixed Work policy. Start a new chat to use this profile.";
        return { ...choice, disabled: true, detail, title: detail };
      })
    : roster.choices;
  const member = choices.find(
    (choice) =>
      choice.value === address?.teammateID &&
      choice.revision === address.expectedMembershipRevision,
  );
  const selected =
    member &&
    !member.disabled &&
    member.expectedExecutionRevision === address?.expectedExecutionRevision
      ? member
      : undefined;
  return { ...roster, choices, address, member, selected, sessionID: session.id };
}

export function ProjectRecipientPicker({
  recipient,
  disabled,
}: {
  recipient: NonNullable<ReturnType<typeof useProjectRecipient>>;
  disabled: boolean;
}) {
  const { actions } = useChat();
  const { sessionID, choices, member, selected, loading, failed, refresh } = recipient;
  const label = selected?.label ?? "Choose teammate";
  const notice = loading
    ? "Loading project roster…"
    : failed
      ? "Could not load the project roster."
      : !choices.length
        ? "Add a teammate to this project’s roster first."
        : !member
          ? "Membership changed. Choose a teammate to send."
          : member.disabled
            ? member.detail
            : !selected
              ? "Chat profile changed. Review and choose a teammate to send."
              : selected.detail;

  return (
    <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
      <DropdownPicker
        ariaLabel={`Project recipient: @${label}`}
        options={choices}
        value={selected?.value ?? ""}
        placeholder={label}
        triggerPrefix="@"
        triggerMaxWidth={192}
        menuMinWidth={300}
        placement="up"
        disabled={disabled}
        onChange={(teammateID) => {
          const choice = choices.find((item) => item.value === teammateID);
          if (!choice || choice.disabled || disabled) return;
          actions.setProjectChatRecipient({
            sessionID,
            teammateID,
            expectedMembershipRevision: choice.revision,
            expectedExecutionRevision: choice.expectedExecutionRevision,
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
        <span role="status" style={{ fontSize: 11, color: "var(--t2)", overflowWrap: "anywhere" }}>
          {notice}
        </span>
      )}
    </div>
  );
}
