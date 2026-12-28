import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";

import type { NewTeammateChat } from "../../types/chat";
import { EntityIndexGroupLabel } from "../shared/EntityWorkspace";
import { Icon, Icons } from "../shared/ui";
import { newTeammateChat, useChatTeammates } from "./useChatTeammates";

export type PickerTrigger = {
  ref: Ref<HTMLButtonElement>;
  expanded: boolean;
  toggle: () => void;
};

export function ChatTeammatePicker({
  disabled,
  projectID,
  workspace,
  onCreate,
  onOpenProjectRoster,
  renderTrigger,
}: {
  disabled: boolean;
  projectID: string;
  workspace: string;
  onCreate: (selection: NewTeammateChat) => void;
  onOpenProjectRoster?: (projectID: string) => void;
  renderTrigger?: (trigger: PickerTrigger) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const projectChoices = useRef<HTMLDivElement>(null);

  // Skip the split button's separate agent menu when entering the roster.
  // Focus the container once so late directory results never steal focus.
  useLayoutEffect(() => {
    if (open) projectChoices.current?.focus();
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div
      role="group"
      aria-label="Project teammates"
      onKeyDown={(event) => {
        if (open && event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          close();
        }
      }}
    >
      {renderTrigger ? (
        renderTrigger({ ref: trigger, expanded: open, toggle: () => setOpen(!open) })
      ) : (
        <EntityIndexGroupLabel
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
        >
          Project teammates
          <button
            ref={trigger}
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={open}
            aria-label="New project teammate conversation"
            disabled={disabled}
            onClick={() => setOpen(!open)}
          >
            <Icon d={Icons.plus} size={11} /> New
          </button>
        </EntityIndexGroupLabel>
      )}
      {open && (
        <div
          ref={projectChoices}
          role="group"
          aria-label="Choose a project teammate"
          tabIndex={-1}
          style={
            renderTrigger ? { maxHeight: "30dvh", overflowY: "auto", marginTop: 6 } : undefined
          }
        >
          <TeammateChoices
            disabled={disabled}
            projectID={projectID}
            workspace={workspace}
            onOpenProjectRoster={onOpenProjectRoster}
            onPick={(selection) => {
              close();
              onCreate(selection);
            }}
          />
        </div>
      )}
    </div>
  );
}

export function TeammateChoices({
  disabled,
  projectID,
  workspace,
  onOpenProjectRoster,
  onPick,
}: {
  disabled: boolean;
  projectID: string;
  workspace: string;
  onOpenProjectRoster?: (projectID: string) => void;
  onPick: (selection: NewTeammateChat) => void;
}) {
  const { choices: available, failed: loadFailed, loading, refresh } = useChatTeammates(projectID);
  return (
    <div
      style={{ display: "grid", gap: 2, padding: "0 8px 8px", fontSize: 11, color: "var(--t3)" }}
    >
      {available.length > 0 && (
        <span style={{ overflowWrap: "anywhere", lineHeight: 1.5 }}>
          {workspace ? (
            <>
              Managed copy of <bdi>{workspace}</bdi>.
            </>
          ) : (
            "Empty managed workspace."
          )}{" "}
          Tools on.
        </span>
      )}
      {available.some((item) => item.preset) && (
        <span style={{ lineHeight: 1.5 }}>Each turn uses the chosen teammate’s profile.</span>
      )}
      {available.map((choice) => {
        const { value: id, label, disabled: unavailable, detail, preset } = choice;
        return (
          <button
            key={id}
            className="btn btn-ghost btn-sm"
            type="button"
            disabled={disabled || unavailable}
            onClick={() => onPick(newTeammateChat(choice))}
            style={{ minWidth: 0, display: "grid", gap: 2, textAlign: "left" }}
            title={label}
          >
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {label}
            </span>
            {detail && (
              <span
                style={{
                  whiteSpace: "normal",
                  overflowWrap: "anywhere",
                  color: "var(--t2)",
                  lineHeight: 1.45,
                }}
              >
                {detail}
                {(preset?.provider_hint || preset?.model_hint) && (
                  <>
                    {" "}
                    · Default:{" "}
                    {[preset.provider_hint, preset.model_hint].filter(Boolean).join(" / ")}
                  </>
                )}
              </span>
            )}
          </button>
        );
      })}
      {loadFailed ? (
        <span role="status">Could not load teammates.</span>
      ) : loading ? (
        <span role="status">Loading teammates…</span>
      ) : !available.length ? (
        <EmptyProjectRoster
          projectID={projectID}
          disabled={disabled}
          onOpenProjectRoster={onOpenProjectRoster}
        />
      ) : null}
      {(loadFailed || available.some((item) => item.disabled)) && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={disabled}
          onClick={refresh}
        >
          <Icon d={Icons.refresh} size={12} /> Refresh teammates
        </button>
      )}
    </div>
  );
}

export function EmptyProjectRoster({
  projectID,
  disabled,
  onOpenProjectRoster,
}: {
  projectID: string;
  disabled: boolean;
  onOpenProjectRoster?: (projectID: string) => void;
}) {
  return (
    <div style={{ display: "grid", gap: 6, lineHeight: 1.5 }}>
      <span>Add a teammate to this project’s roster first.</span>
      {onOpenProjectRoster && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-haspopup="dialog"
          disabled={disabled}
          onClick={() => onOpenProjectRoster(projectID)}
        >
          <Icon d={Icons.users} size={13} /> Open project roster
        </button>
      )}
    </div>
  );
}
