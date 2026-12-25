import { useEffect, useRef, useState } from "react";

import { getTeammates } from "../../lib/api";
import { personalTeammateLabel, teammateLabels } from "../../lib/teammate-labels";
import { EntityIndexGroupLabel } from "../shared/EntityWorkspace";
import { Icon, Icons } from "../shared/ui";

export function ChatTeammatePicker({
  disabled,
  onCreate,
}: {
  disabled: boolean;
  onCreate: (teammateID: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div
      role="group"
      aria-label="Teammates"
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
        Teammates
        <button
          ref={trigger}
          type="button"
          className="btn btn-ghost btn-sm"
          aria-expanded={open}
          aria-label="New teammate conversation"
          disabled={disabled}
          onClick={() => setOpen(!open)}
        >
          <Icon d={Icons.plus} size={11} /> New
        </button>
      </EntityIndexGroupLabel>
      {open && (
        <TeammateChoices
          disabled={disabled}
          onPick={(id) => {
            close();
            onCreate(id);
          }}
        />
      )}
    </div>
  );
}

function TeammateChoices({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (id: string) => void;
}) {
  const [directory, setDirectory] = useState<Map<string, string> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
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
  }, []);

  const choices = new Map([["personal", personalTeammateLabel], ...(directory ?? [])]);
  return (
    <div
      style={{ display: "grid", gap: 2, padding: "0 8px 8px", fontSize: 11, color: "var(--t3)" }}
    >
      {Array.from(choices, ([id, label]) => (
        <button
          key={id}
          className="btn btn-ghost btn-sm"
          type="button"
          disabled={disabled}
          onClick={() => onPick(id)}
          style={{ minWidth: 0, justifyContent: "flex-start" }}
          title={label}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {label}
          </span>
        </button>
      ))}
      {failed ? (
        <span role="status">Could not load teammates. Reopen to retry.</span>
      ) : !directory ? (
        <span role="status">Loading teammates…</span>
      ) : !directory.size ? (
        <span>No other teammates yet.</span>
      ) : null}
    </div>
  );
}
