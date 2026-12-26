import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";

import { getTeammates } from "../../lib/api";
import { personalTeammateLabel, teammateLabels } from "../../lib/teammate-labels";
import { teammatePermissions, teammateProfile } from "../../lib/teammate-profile";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { NewTeammateChat } from "../../types/chat";
import type { TeammateRecord } from "../../types/teammate";
import { EntityIndexGroupLabel } from "../shared/EntityWorkspace";
import { Icon, Icons } from "../shared/ui";
import { useChatTeammates } from "./useChatTeammates";

export type PickerTrigger = {
  ref: Ref<HTMLButtonElement>;
  expanded: boolean;
  toggle: () => void;
};

export function ChatTeammatePicker({
  disabled,
  projectID,
  workspace,
  personalPolicy,
  onCreate,
  renderTrigger,
}: {
  disabled: boolean;
  projectID: string;
  workspace: string;
  personalPolicy?: AgentPresetRecord;
  onCreate: (selection: NewTeammateChat) => void;
  renderTrigger?: (trigger: PickerTrigger) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const projectChoices = useRef<HTMLDivElement>(null);
  const group = projectID ? "Project teammates" : "Teammates";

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
      aria-label={group}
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
          {group}
          <button
            ref={trigger}
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={open}
            aria-label={
              projectID ? "New project teammate conversation" : "New teammate conversation"
            }
            disabled={disabled}
            onClick={() => setOpen(!open)}
          >
            <Icon d={Icons.plus} size={11} /> New
          </button>
        </EntityIndexGroupLabel>
      )}
      {open && (
        <div
          ref={renderTrigger ? projectChoices : undefined}
          role={renderTrigger ? "group" : undefined}
          aria-label={renderTrigger ? "Choose a project teammate" : undefined}
          tabIndex={renderTrigger ? -1 : undefined}
          style={
            renderTrigger ? { maxHeight: "30dvh", overflowY: "auto", marginTop: 6 } : undefined
          }
        >
          <TeammateChoices
            disabled={disabled}
            projectID={projectID}
            workspace={workspace}
            personalPolicy={personalPolicy}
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
  personalPolicy,
  onPick,
}: {
  disabled: boolean;
  projectID: string;
  workspace: string;
  personalPolicy?: AgentPresetRecord;
  onPick: (selection: NewTeammateChat) => void;
}) {
  const project = useChatTeammates(projectID);
  const [directory, setDirectory] = useState<TeammateRecord[] | null>(null);
  const [refresh, setRefresh] = useState(0);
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
  }, [projectID, refresh]);
  const labels = teammateLabels(directory ?? [], personalTeammateLabel);
  const available: (ReturnType<typeof teammateProfile> & {
    value: string;
    label: string;
    revision?: string;
  })[] = projectID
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
        ...(directory ?? []).map((item) => ({
          value: item.id,
          label: labels.get(item.id)!,
          ...teammateProfile(item),
        })),
      ];
  const loadFailed = projectID ? project.failed : failed;
  return (
    <div
      style={{ display: "grid", gap: 2, padding: "0 8px 8px", fontSize: 11, color: "var(--t3)" }}
    >
      {projectID && available.length > 0 && (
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
        <span style={{ lineHeight: 1.5 }}>
          {projectID
            ? "Each turn uses the chosen teammate’s profile."
            : "This chat keeps the profile it starts with."}
        </span>
      )}
      {available.map(
        ({
          value: id,
          label,
          revision,
          disabled: unavailable,
          detail,
          expectedExecutionRevision,
          preset,
        }) => (
          <button
            key={id}
            className="btn btn-ghost btn-sm"
            type="button"
            disabled={disabled || unavailable}
            onClick={() =>
              onPick({
                teammateID: id,
                ...(revision ? { expectedMembershipRevision: revision } : {}),
                ...(preset ? { expectedExecutionRevision, teammatePreset: preset } : {}),
              })
            }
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
        ),
      )}
      {loadFailed ? (
        <span role="status">Could not load teammates.</span>
      ) : (projectID ? project.loading : !directory) ? (
        <span role="status">Loading teammates…</span>
      ) : (projectID ? !available.length : !directory?.length) ? (
        <span>
          {projectID ? "Add a teammate to this project’s roster first." : "No other teammates yet."}
        </span>
      ) : null}
      {(loadFailed || available.some((item) => item.disabled)) && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={disabled}
          onClick={() => {
            if (projectID) project.refresh();
            else {
              setFailed(false);
              setDirectory(null);
              setRefresh((n) => n + 1);
            }
          }}
        >
          <Icon d={Icons.refresh} size={12} /> Refresh teammates
        </button>
      )}
    </div>
  );
}
