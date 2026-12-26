import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";

import type { AgentPresetRecord } from "../../types/agent-preset";
import type { ProjectRootRecord, ProjectWorkRoleRecord } from "../../types/project";
import type { RosterRemovalMode, RosterRemovalReview, TeammateRecord } from "../../types/teammate";
import { TeammateExperience } from "../shared/TeammateWorkHistory";
import { InlineError, Modal, type ProviderOption } from "../shared/ui";
import { ProjectRecurringWork } from "./ProjectRecurringWork";
import { ParallelWorkModal } from "./ParallelWorkModal";
import { TeammateProfileField, TeammateProfileLabel } from "./TeammateProfileField";
import { workStatusLabel } from "./projectDisplay";
import {
  projectWorkFieldLabelStyle,
  projectWorkFieldStyle,
  projectWorkSubtleTextStyle,
} from "./projectWorkModalStyles";
import type { RosterChange, useProjectRoster } from "./useProjectRoster";

type Props = {
  allowParallelWork?: boolean;
  projectName: string;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
  roots: ProjectRootRecord[];
  providerOptions: ProviderOption[];
  onOpenTask?: (id: string) => void;
  agentPresets: AgentPresetRecord[] | undefined;
  agentPresetsError: string;
  roles: ProjectWorkRoleRecord[];
  roster: ReturnType<typeof useProjectRoster>;
  onClose: () => void;
};

type Mode = "list" | "add" | "edit" | "responsibility" | "remove" | "delete";
type Review = RosterRemovalReview & { revision: string; changed: boolean };

export function ProjectRosterModal({
  allowParallelWork,
  projectName,
  returnFocusRef,
  roots,
  providerOptions,
  onOpenTask,
  agentPresets,
  agentPresetsError,
  roles,
  roster,
  onClose,
}: Props) {
  const [mode, setMode] = useState<Mode>("list");
  const [parallel, setParallel] = useState(false);
  const [returnToParallel, setReturnToParallel] = useState(false);
  const parallelRef = useRef<HTMLButtonElement>(null);
  const [id, setID] = useState("");
  const [recurring, setRecurring] = useState<{ id: string; revision: string }>();
  const recurringRef = useRef<HTMLButtonElement>(null);
  // The recurring-work dialogs replace the roster, so its original Modal
  // unmounts before the operator actually leaves this flow.
  const rosterTrigger = useRef(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const [roleID, setRoleID] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [presetID, setPresetID] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [confirmingMember, setConfirmingMember] = useState("");
  const confirmingMemory = !!confirmingMember;
  const [review, setReview] = useState<Review>();
  const [removalRevision, setRemovalRevision] = useState("");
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
  const sharingPeers = members.flatMap((item) => {
    const membership = memberships.get(item.id)!;
    if (membership.removal_mode || !item.name.trim()) return [];
    return [
      {
        id: item.id,
        label: roster.labels.get(item.id) ?? item.name,
        revision: membership.membership_revision,
      },
    ];
  });
  const selected = roster.teammates.find((item) => item.id === id);
  const creating = mode === "add" && !id;
  const identity = mode === "edit" || creating;
  const stopping = review?.removal_mode === "stop" || memberships.get(id)?.removal_mode === "stop";
  const missingRole = roleID && !roles.some((item) => item.id === roleID);
  const valid = (!identity || name.trim().length > 0) && !missingRole;
  const initialFocus = {
    list: id && memberships.has(id) ? recurringRef : returnToParallel ? parallelRef : addRef,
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
    delete: "Delete from runtime",
  };

  const { watchDepartures } = roster;
  useLayoutEffect(() => {
    if (mode === "list" && !pending && !confirmingMemory && !recurring && !parallel)
      return watchDepartures();
  }, [mode, pending, confirmingMemory, recurring, parallel, watchDepartures]);

  function show(next: Mode, teammate?: TeammateRecord) {
    setReturnToParallel(false);
    setReview(undefined);
    setRemovalRevision(
      next === "remove" && teammate
        ? (memberships.get(teammate.id)?.membership_revision ?? "")
        : "",
    );
    setMode(next);
    setID(teammate?.id ?? "");
    setRoleID(
      next === "responsibility" && teammate ? (memberships.get(teammate.id)?.role_id ?? "") : "",
    );
    setName(next === "edit" ? (teammate?.name ?? "") : "");
    setDescription(next === "edit" ? (teammate?.description ?? "") : "");
    setPresetID(next === "edit" ? (teammate?.agent_preset_id ?? "") : "");
    setError("");
  }

  function submit() {
    if (!valid || mode === "list" || mode === "remove") return;
    const payload = {
      name: name.trim(),
      description: description.trim(),
      ...(presetID !== (selected?.agent_preset_id ?? "") && { agent_preset_id: presetID }),
    };
    let change: RosterChange;
    if (mode === "edit") change = { kind: "edit", id, payload };
    else if (creating) change = { kind: "create", payload, roleID };
    else if (mode === "delete") change = { kind: mode, id };
    else change = { kind: "assign", id, roleID };
    void save(change);
  }

  function confirmRemoval(choice: RosterRemovalMode) {
    if (!review || (stopping && choice === "finish")) return;
    void save({
      kind: "remove",
      id,
      payload: {
        expected_membership_revision: review.revision,
        mode: choice,
        review_token: review.review_token,
      },
    });
  }

  async function save(change: RosterChange) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      const result = await roster.save(change);
      if (change.kind === "remove" && result.review) {
        setReview({
          ...result.review,
          revision: change.payload.expected_membership_revision,
          changed: !!change.payload.mode,
        });
        return;
      }
      if (result.createdID) setID(result.createdID);
      if (result.error) setError(result.error);
      else show("list");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  if (parallel && allowParallelWork && onOpenTask) {
    return (
      <ParallelWorkModal
        projectName={projectName}
        projectID={roster.members[0]?.project_id ?? ""}
        roots={roots}
        members={sharingPeers}
        providerOptions={providerOptions}
        agentPresets={agentPresets}
        agentPresetsError={agentPresetsError}
        onOpenTask={onOpenTask}
        onBack={() => {
          setID("");
          setReturnToParallel(true);
          setParallel(false);
        }}
      />
    );
  }
  if (recurring) {
    const member = memberships.get(recurring.id);
    if (!member || member.removal_mode || member.membership_revision !== recurring.revision) {
      return (
        <Modal
          title="Recurring work"
          returnFocusRef={returnFocusRef ?? rosterTrigger}
          onClose={onClose}
          footer={null}
        >
          <InlineError message="Membership changed. Reopen the roster and choose a current teammate." />
        </Modal>
      );
    }
    return (
      <ProjectRecurringWork
        member={member}
        label={roster.labels.get(recurring.id) ?? ""}
        projectName={projectName}
        roots={roots}
        providerOptions={providerOptions}
        agentPresets={agentPresets}
        agentPresetsError={agentPresetsError}
        onOpenTask={onOpenTask}
        onBack={() => {
          setID(recurring.id);
          setRecurring(undefined);
        }}
      />
    );
  }

  return (
    <Modal
      title="Project roster"
      returnFocusRef={returnFocusRef ?? rosterTrigger}
      bodyRegionLabel={review ? "Affected work" : undefined}
      dismissible={!pending && !confirmingMemory}
      focusToken={!pending && review ? review : `${mode}:${roster.loading}:${pending}`}
      initialFocusRef={initialFocus[mode]}
      onClose={onClose}
      footer={
        mode === "list" ? (
          <>
            {allowParallelWork && onOpenTask && sharingPeers.length >= 2 && (
              <button
                type="button"
                ref={parallelRef}
                className="btn btn-ghost"
                disabled={roster.loading || !!roster.error || confirmingMemory}
                onClick={() => setParallel(true)}
              >
                Parallel work
              </button>
            )}
            <button
              ref={addRef}
              className="btn btn-primary"
              type="button"
              disabled={roster.loading || !!roster.error || confirmingMemory}
              onClick={() => show("add", available[0])}
            >
              Add teammate
            </button>
          </>
        ) : (
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
            <button
              ref={cancelRef}
              type="button"
              className="btn btn-ghost"
              aria-describedby={mode === "remove" && !error ? formID + "-review" : undefined}
              onClick={() => {
                if (
                  review?.removal_mode &&
                  review.removal_mode !== memberships.get(id)?.removal_mode
                ) {
                  roster.reload();
                }
                show("list");
              }}
              disabled={pending}
            >
              Cancel
            </button>
            {mode === "remove" ? (
              review ? (
                <>
                  {!stopping && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={pending}
                      onClick={() => confirmRemoval("finish")}
                    >
                      Finish current work, then remove
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={pending}
                    onClick={() => confirmRemoval("stop")}
                  >
                    Stop work and remove now
                  </button>
                </>
              ) : (
                !pending &&
                !error &&
                !roster.error &&
                !memberships.get(id)?.removal_mode && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={
                      !removalRevision ||
                      removalRevision !== memberships.get(id)?.membership_revision
                    }
                    onClick={() =>
                      void save({
                        kind: "remove",
                        id,
                        payload: { expected_membership_revision: removalRevision },
                      })
                    }
                  >
                    Confirm removal
                  </button>
                )
              )
            ) : (
              <button
                type="submit"
                form={formID}
                className={mode === "delete" ? "btn btn-danger" : "btn btn-primary"}
                disabled={!valid || pending}
              >
                {pending ? "Saving…" : action[mode]}
              </button>
            )}
          </div>
        )
      }
    >
      <div style={{ display: "grid", gap: 12, overflowWrap: "anywhere", fontSize: 13 }}>
        {!review && <strong>{projectName}</strong>}
        {error && <InlineError message={error} />}
        {roster.loading ? (
          <div role="status">Loading roster…</div>
        ) : roster.error ? (
          <>
            <InlineError message={roster.error} />
            <button type="button" className="btn btn-ghost" onClick={roster.reload}>
              Refresh roster
            </button>
          </>
        ) : mode === "list" ? (
          <fieldset disabled={confirmingMemory} style={{ display: "contents" }}>
            <div style={projectWorkSubtleTextStyle}>
              {members.length === 0 && "No teammates yet. "}
              Adding a teammate does not grant access or start work.
              {members.length > 0 &&
                " Removing a teammate deletes their private lessons in this project."}
            </div>
            {members.map((item) => {
              const membership = memberships.get(item.id)!;
              const role = membership.role_id;
              const removing = membership.removal_mode;
              const label = roster.labels.get(item.id) ?? item.name;
              const target = {
                scope: "project",
                teammate_id: item.id,
                project_id: membership.project_id,
                membership_revision: membership.membership_revision,
              } as const;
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
                  <TeammateProfileLabel teammate={item} />
                  <TeammateExperience
                    peers={sharingPeers.filter((peer) => peer.id !== item.id)}
                    changingPeer={confirmingMember !== item.id ? confirmingMember : undefined}
                    onConfirming={(active) => setConfirmingMember(active ? item.id : "")}
                    label={label}
                    target={target}
                    projectName={projectName}
                    disabled={!!removing}
                  />
                  {removing && (
                    <div role="status">
                      {removing === "finish"
                        ? "Finishing current work before removal"
                        : "Stopping work before removal"}
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {!removing && (
                      <button
                        ref={id === item.id ? recurringRef : undefined}
                        className="btn btn-ghost btn-sm"
                        type="button"
                        aria-label={`Recurring work for ${label}`}
                        onClick={() =>
                          setRecurring({ id: item.id, revision: membership.membership_revision })
                        }
                      >
                        Recurring work
                      </button>
                    )}
                    {!removing && (
                      <button
                        className="btn btn-ghost btn-sm"
                        type="button"
                        aria-label={`Change responsibility for ${label}`}
                        onClick={() => show("responsibility", item)}
                      >
                        Change responsibility
                      </button>
                    )}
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
                      aria-label={
                        removing ? `Review removal of ${label}` : `Remove ${label} from project`
                      }
                      onClick={() => {
                        show("remove", item);
                        if (!removing) return;
                        void save({
                          kind: "remove",
                          id: item.id,
                          payload: { expected_membership_revision: membership.membership_revision },
                        });
                      }}
                    >
                      {removing ? "Review removal" : "Remove"}
                    </button>
                  </div>
                </div>
              );
            })}
          </fieldset>
        ) : mode === "remove" ? (
          <>
            {!review && !pending && !error && (
              <div id={formID + "-review"}>
                Remove <strong>{roster.labels.get(id)}</strong> from {projectName}? This permanently
                deletes their private lessons in this project and ends sharing with them. If work is
                active, you’ll review it before removal.
              </div>
            )}
            {review && (
              <div id={formID + "-review"} style={{ display: "grid", gap: 10 }}>
                <div>
                  Remove <strong>{roster.labels.get(id)}</strong> from {projectName}?
                </div>
                {review.changed && (
                  <div role="alert">Current work changed. Review it again before removing.</div>
                )}
                <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
                  {review.active_runs.map((run) => (
                    <li key={run.run_id}>
                      {run.title.trim() || "Untitled task"} · {workStatusLabel(run.status)}
                    </li>
                  ))}
                </ul>
                <div style={projectWorkSubtleTextStyle}>
                  {stopping
                    ? "Stopping has already been requested. You can retry if work is still active."
                    : "We recommend letting current work finish. Stopping now cancels the listed runs."}{" "}
                  Removal deletes this member’s private lessons here, ends sharing with them and
                  blocks new runs. Task history and other projects stay intact.
                </div>
              </div>
            )}
            {pending && <div role="status">Removing {roster.labels.get(id)}…</div>}
          </>
        ) : (
          <form
            id={formID}
            onSubmit={(event) => {
              event.preventDefault();
              submit();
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
                      <TeammateProfileLabel teammate={selected} />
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
                <TeammateProfileField
                  teammate={selected}
                  presets={agentPresets}
                  error={agentPresetsError}
                  value={presetID}
                  onChange={setPresetID}
                  disabled={pending}
                />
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
            {mode === "responsibility" && (currentRole ?? "") !== roleID && (
              <div role="status" style={projectWorkSubtleTextStyle}>
                Existing tasks keep their history. Changing or removing this responsibility blocks
                further runs of those tasks as this teammate, including recurring work. Private
                lessons in this project will need review and correction. Sharing with this teammate
                will end.
              </div>
            )}
            {mode === "delete" && (
              <div>
                Permanently delete <strong>{roster.labels.get(id)}</strong> from this runtime? Only
                teammates who are not on any project roster can be deleted. This also deletes their
                personal lessons.
              </div>
            )}
          </form>
        )}
      </div>
    </Modal>
  );
}
