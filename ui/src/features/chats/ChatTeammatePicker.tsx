import { useEffect, useRef, useState } from "react";

import { getTeammates } from "../../lib/api";
import { personalTeammateLabel, teammateLabels } from "../../lib/teammate-labels";
import { teammateProfile } from "../../lib/teammate-profile";
import type { NewTeammateChat } from "../../types/chat";
import type { TeammateRecord } from "../../types/teammate";
import { EntityIndexGroupLabel } from "../shared/EntityWorkspace";
import { Icon, Icons } from "../shared/ui";
import { useChatTeammates } from "./useChatTeammates";

export function ChatTeammatePicker({
  disabled,
  projectID,
  workspace,
  onCreate,
}: {
  disabled: boolean;
  projectID: string;
  workspace: string;
  onCreate: (selection: NewTeammateChat) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const group = projectID ? "Project teammates" : "Teammates";

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div
      role="group"
      aria-label={group}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
    >
      <EntityIndexGroupLabel
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
      >
        {group}
        <button
          ref={trigger}
          type="button"
          className="btn btn-ghost btn-sm"
          aria-expanded={open}
          aria-label={projectID ? "New project teammate conversation" : "New teammate conversation"}
          disabled={disabled}
          onClick={() => setOpen(!open)}
        >
          <Icon d={Icons.plus} size={11} /> New
        </button>
      </EntityIndexGroupLabel>
      {open && (
        <TeammateChoices
          disabled={disabled}
          projectID={projectID}
          workspace={workspace}
          onPick={(selection) => {
            close();
            onCreate(selection);
          }}
        />
      )}
    </div>
  );
}

function TeammateChoices({
  disabled,
  projectID,
  workspace,
  onPick,
}: {
  disabled: boolean;
  projectID: string;
  workspace: string;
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
        { value: "personal", label: personalTeammateLabel, disabled: false },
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
          Tools on. New chat work policy and skills don’t carry over.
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
