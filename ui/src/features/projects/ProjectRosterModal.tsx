import { useId, useRef, useState } from "react";

import type { ProjectWorkRoleRecord } from "../../types/project";
import type { TeammateRecord } from "../../types/teammate";
import { InlineError, Modal } from "../shared/ui";
import {
  projectWorkFieldLabelStyle,
  projectWorkFieldStyle,
  projectWorkSubtleTextStyle,
} from "./projectWorkModalStyles";
import type { RosterChange, useProjectRoster } from "./useProjectRoster";

type Props = {
  projectName: string;
  roles: ProjectWorkRoleRecord[];
  roster: ReturnType<typeof useProjectRoster>;
  onClose: () => void;
};

type Mode = "list" | "add" | "edit" | "responsibility" | "remove" | "delete";

export function ProjectRosterModal({ projectName, roles, roster, onClose }: Props) {
  const [mode, setMode] = useState<Mode>("list");
  const [id, setID] = useState("");
  const [roleID, setRoleID] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const teammateRef = useRef<HTMLSelectElement>(null);
  const roleRef = useRef<HTMLSelectElement>(null);
  const formID = useId();
  const memberships = new Map(roster.members.map((item) => [item.teammate_id, item]));
  const currentRole = memberships.get(id)?.role_id;
  const available = roster.teammates.filter((item) => !memberships.has(item.id));
  const members = roster.teammates.filter((item) => memberships.has(item.id));
  const selected = roster.teammates.find((item) => item.id === id);
  const creating = mode === "add" && !id;
  const identity = mode === "edit" || creating;
  const destructive = mode === "delete" || mode === "remove";
  const missingRole = roleID && !roles.some((item) => item.id === roleID);
  const valid = (!identity || name.trim().length > 0) && !missingRole;
  const initialFocus = {
    list: addRef,
    add: available.length ? teammateRef : nameRef,
    edit: nameRef,
    responsibility: roleRef,
    remove: cancelRef,
    delete: cancelRef,
  };
  const action = {
    add: creating ? "Create and add" : "Add to project",
    edit: "Save teammate",
    responsibility: "Save responsibility",
    remove: "Remove from project",
    delete: "Delete from runtime",
  };

  function show(next: Mode, teammate?: TeammateRecord) {
    setMode(next);
    setID(teammate?.id ?? "");
    setRoleID(
      next === "responsibility" && teammate ? (memberships.get(teammate.id)?.role_id ?? "") : "",
    );
    setName(next === "edit" ? (teammate?.name ?? "") : "");
    setDescription(next === "edit" ? (teammate?.description ?? "") : "");
    setError("");
  }

  async function submit() {
    if (inFlight.current || !valid || mode === "list") return;
    const payload = { name: name.trim(), description: description.trim() };
    let change: RosterChange;
    if (mode === "edit") change = { kind: "edit", id, payload };
    else if (creating) change = { kind: "create", payload, roleID };
    else if (mode === "remove" || mode === "delete") change = { kind: mode, id };
    else change = { kind: "assign", id, roleID };
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      const result = await roster.save(change);
      if (result.createdID) setID(result.createdID);
      if (result.error) setError(result.error);
      else show("list");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <Modal
      title="Project roster"
      dismissible={!pending}
      focusToken={`${mode}:${roster.loading}:${pending}`}
      initialFocusRef={initialFocus[mode]}
      onClose={onClose}
      footer={
        mode === "list" ? (
          <button
            ref={addRef}
            className="btn btn-primary"
            type="button"
            disabled={roster.loading || !!roster.error}
            onClick={() => show("add", available[0])}
          >
            Add teammate
          </button>
        ) : (
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
            <button
              ref={cancelRef}
              type="button"
              className="btn btn-ghost"
              onClick={() => show("list")}
              disabled={pending}
            >
              Cancel
            </button>
            <button
              type="submit"
              form={formID}
              className={destructive ? "btn btn-danger" : "btn btn-primary"}
              disabled={!valid || pending}
            >
              {pending ? "Saving…" : action[mode]}
            </button>
          </div>
        )
      }
    >
      <div style={{ display: "grid", gap: 12, overflowWrap: "anywhere", fontSize: 13 }}>
        <strong>{projectName}</strong>
        {error && <InlineError message={error} />}
        {roster.loading ? (
          <div role="status">Loading roster…</div>
        ) : roster.error ? (
          <>
            <InlineError message={roster.error} />
            <button type="button" className="btn btn-ghost" onClick={roster.reload}>
              Retry
            </button>
          </>
        ) : mode === "list" ? (
          <>
            <div style={projectWorkSubtleTextStyle}>
              {members.length === 0 && "No teammates yet. "}
              Adding a teammate does not grant access or start work.
            </div>
            {members.map((item) => {
              const role = memberships.get(item.id)?.role_id;
              const label = roster.labels.get(item.id);
              return (
                <div
                  key={item.id}
                  style={{
                    display: "grid",
                    gap: 6,
                    borderTop: "1px solid var(--border)",
                    paddingTop: 12,
                  }}
                >
                  <div>
                    <strong>{label}</strong> ·{" "}
                    {role
                      ? (roles.find((entry) => entry.id === role)?.name ??
                        "Unavailable responsibility")
                      : "No responsibility"}
                  </div>
                  {item.description && (
                    <div style={projectWorkSubtleTextStyle}>{item.description}</div>
                  )}
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      aria-label={`Change responsibility for ${label}`}
                      onClick={() => show("responsibility", item)}
                    >
                      Change responsibility
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      aria-label={`Edit ${label}`}
                      onClick={() => show("edit", item)}
                    >
                      Edit
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      aria-label={`Remove ${label} from project`}
                      onClick={() => show("remove", item)}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        ) : (
          <form
            id={formID}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            style={{ display: "grid", gap: 12, minWidth: 0 }}
          >
            {mode === "add" && (
              <>
                <div style={{ ...projectWorkFieldStyle, minWidth: 0 }}>
                  <label htmlFor={formID + "-teammate"} style={projectWorkFieldLabelStyle}>
                    Teammate
                  </label>
                  <select
                    id={formID + "-teammate"}
                    style={{ minWidth: 0, textOverflow: "ellipsis" }}
                    ref={teammateRef}
                    disabled={pending}
                    className="input"
                    value={id}
                    onChange={(event) => {
                      setID(event.target.value);
                      setError("");
                    }}
                  >
                    {available.map((item) => (
                      <option key={item.id} value={item.id}>
                        {roster.labels.get(item.id)}
                      </option>
                    ))}
                    <option value="">Create new teammate</option>
                  </select>
                </div>
                {selected && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <div style={{ ...projectWorkSubtleTextStyle, flex: "1 1 160px" }}>
                      {selected.description}
                    </div>
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      disabled={pending}
                      onClick={() => show("edit", selected)}
                    >
                      Edit
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      disabled={pending}
                      onClick={() => show("delete", selected)}
                    >
                      Delete from runtime
                    </button>
                  </div>
                )}
              </>
            )}
            {identity && (
              <>
                <div style={projectWorkSubtleTextStyle}>
                  {creating
                    ? "This teammate can be reused across projects on this runtime."
                    : "Changing this teammate updates every project on this runtime."}
                </div>
                <label style={projectWorkFieldStyle}>
                  <span style={projectWorkFieldLabelStyle}>Name</span>
                  <input
                    ref={nameRef}
                    className="input"
                    required
                    maxLength={80}
                    value={name}
                    disabled={pending}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <label style={projectWorkFieldStyle}>
                  <span style={projectWorkFieldLabelStyle}>Description</span>
                  <textarea
                    className="input"
                    rows={3}
                    maxLength={400}
                    value={description}
                    disabled={pending}
                    onChange={(event) => setDescription(event.target.value)}
                  />
                </label>
              </>
            )}
            {mode === "responsibility" && <strong>{roster.labels.get(id)}</strong>}
            {(mode === "add" || mode === "responsibility") && (
              <div style={{ ...projectWorkFieldStyle, minWidth: 0 }}>
                <label htmlFor={formID + "-role"} style={projectWorkFieldLabelStyle}>
                  Project responsibility
                </label>
                <select
                  id={formID + "-role"}
                  style={{ minWidth: 0, textOverflow: "ellipsis" }}
                  ref={roleRef}
                  className="input"
                  disabled={pending}
                  value={roleID}
                  onChange={(event) => setRoleID(event.target.value)}
                >
                  <option value="">No responsibility</option>
                  {missingRole && (
                    <option value={roleID} disabled>
                      Unavailable responsibility
                    </option>
                  )}
                  {roles.map((role) => (
                    <option value={role.id} key={role.id}>
                      {role.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {mode === "remove" && (
              <div>
                Remove <strong>{roster.labels.get(id)}</strong> from this project? Their profile and
                other projects will stay unchanged.
              </div>
            )}
            {currentRole &&
              (mode === "remove" || (mode === "responsibility" && currentRole !== roleID)) && (
                <div role="status" style={projectWorkSubtleTextStyle}>
                  Existing tasks keep their history. Changing or removing this responsibility blocks
                  further runs of those tasks as this teammate.
                </div>
              )}
            {mode === "delete" && (
              <div>
                Permanently delete <strong>{roster.labels.get(id)}</strong> from this runtime? Only
                teammates who are not on any project roster can be deleted.
              </div>
            )}
          </form>
        )}
      </div>
    </Modal>
  );
}
