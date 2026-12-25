import { useEffect, useRef, useState } from "react";

import { getTeammates } from "../../lib/api";
import { personalTeammateLabel, teammateLabels } from "../../lib/teammate-labels";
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
  onCreate: (teammateID: string, revision?: string) => void;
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
          onPick={(id, revision) => {
            close();
            onCreate(id, revision);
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
  onPick: (id: string, revision?: string) => void;
}) {
  const project = useChatTeammates(projectID);
  const [directory, setDirectory] = useState<Map<string, string> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (projectID) return;
    const controller = new AbortController();
    const { signal } = controller;
    getTeammates(signal)
      .then(({ data }) => {
        if (!signal.aborted) setDirectory(teammateLabels(data, personalTeammateLabel));
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [projectID]);
  const available = projectID
    ? project.choices
    : Array.from(
        new Map([["personal", personalTeammateLabel], ...(directory ?? [])]),
        ([value, label]) => ({ value, label, revision: undefined }),
      );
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
      {available.map(({ value: id, label, revision }) => (
        <button
          key={id}
          className="btn btn-ghost btn-sm"
          type="button"
          disabled={disabled}
          onClick={() => onPick(id, revision)}
          style={{ minWidth: 0, justifyContent: "flex-start" }}
          title={label}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {label}
          </span>
        </button>
      ))}
      {(projectID ? project.failed : failed) ? (
        <span role="status">Could not load teammates. Reopen to retry.</span>
      ) : (projectID ? project.loading : !directory) ? (
        <span role="status">Loading teammates…</span>
      ) : (projectID ? !available.length : !directory?.size) ? (
        <span>
          {projectID ? "Add a teammate to this project’s roster first." : "No other teammates yet."}
        </span>
      ) : null}
    </div>
  );
}
