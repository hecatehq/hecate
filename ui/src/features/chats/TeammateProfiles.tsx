import { useEffect, useRef, useState, type RefObject } from "react";
import { getProjectWorkRoles } from "../../lib/api";
import { formatAbsoluteTime } from "../../lib/format";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { ChatSessionSummaryRecord, NewTeammateChat } from "../../types/chat";
import type { TeammateOutcomeTarget } from "../../types/teammate";
import { EntityIndexList, EntityIndexState } from "../shared/EntityWorkspace";
import { TeammateExperience } from "../shared/TeammateWorkHistory";
import { Icon, Icons, Modal } from "../shared/ui";
import { TeammateCurrentWork } from "./TeammateCurrentWork";
import { TeammateEditor } from "./TeammateEditor";
import { newTeammateChat, useTeammateDirectory, type TeammateChoice } from "./useChatTeammates";

type Props = {
  projectID: string;
  projectName?: string;
  workspace: string;
  personalPolicy?: AgentPresetRecord;
  sessions: ChatSessionSummaryRecord[];
  activeSessionID: string;
  disabled: boolean;
  onCreate: (selection: NewTeammateChat) => void;
  onOpenSession: (id: string) => Promise<void>;
  onOpenTask?: (id: string, runID?: string) => void;
  onMemoryChange?: (target: TeammateOutcomeTarget) => void;
};

// The summary names the teammate who started a shared thread, not every
// recipient. Do not fetch transcripts to infer participants or current work.
function conversationsFor(
  sessions: ChatSessionSummaryRecord[],
  projectID: string,
  choice: TeammateChoice,
) {
  return sessions.filter(
    ({ agent_id, teammate, project_id }) =>
      agent_id === "hecate" &&
      teammate?.id === choice.value &&
      (project_id ?? "") === projectID &&
      (teammate.project_id ?? "") === projectID &&
      teammate.membership_revision === choice.revision,
  );
}

function ProjectRole({ projectID, roleID }: { projectID: string; roleID: string }) {
  const [name, setName] = useState("");
  useEffect(() => {
    let current = true;
    void getProjectWorkRoles(projectID)
      .then(({ data }) => {
        const role = data.find((row) => row.id === roleID && row.project_id === projectID);
        if (current && role) setName(role.name);
      })
      .catch(() => {
        /* Keep the saved responsibility ID visible when roles are unavailable. */
      });
    return () => {
      current = false;
    };
  }, [projectID, roleID]);
  return (
    <>
      {" "}
      · <bdi>{name || roleID}</bdi>
    </>
  );
}

export function TeammateProfiles(props: Props) {
  const { projectID, personalPolicy, sessions, disabled } = props;
  const { choices, loading, failed, refresh } = useTeammateDirectory(projectID, personalPolicy);
  const [query, setQuery] = useState("");
  const [selectedID, setSelectedID] = useState("");
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = choices.find((choice) => choice.value === selectedID);
  const needle = query.trim().toLowerCase();
  const visible = choices.filter(({ label, record, preset }) =>
    [label, record?.description, preset?.name].some((text) => text?.toLowerCase().includes(needle)),
  );
  const close = () => setSelectedID("");
  function reload() {
    setSaved("");
    refresh();
  }
  return (
    <>
      <div className="teammate-profile-controls">
        <input
          ref={search}
          className="input"
          aria-label="Search profiles"
          placeholder="Search profiles"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-label="Refresh profiles"
          title="Refresh profiles"
          disabled={loading}
          onClick={reload}
        >
          <Icon d={Icons.refresh} size={13} />
        </button>
      </div>
      <EntityIndexList>
        {!projectID && (
          <button
            type="button"
            className="btn btn-ghost btn-sm teammate-add"
            disabled={disabled || loading || failed}
            onClick={() => setEditing(true)}
          >
            <Icon d={Icons.plus} size={13} /> New teammate
          </button>
        )}
        {saved && (
          <div role="status" className="teammate-list-note">
            Saved <bdi>{saved}</bdi>.
          </div>
        )}
        {visible.map((choice) => {
          const count = conversationsFor(sessions, projectID, choice).length;
          return (
            <button
              key={choice.value}
              type="button"
              className="teammate-row"
              aria-label={`Profile for ${choice.label}`}
              onClick={(event) => {
                trigger.current = event.currentTarget;
                setSelectedID(choice.value);
              }}
            >
              <span className="teammate-mark" aria-hidden="true">
                <Icon d={Icons.user} size={15} />
              </span>
              <span className="teammate-row-label">
                <bdi>{choice.label}</bdi>
                <small>
                  {choice.disabled
                    ? "Profile unavailable"
                    : choice.preset?.name ||
                      choice.record?.description ||
                      (count
                        ? count + " conversation" + (count === 1 ? "" : "s")
                        : "No conversations")}
                </small>
              </span>
              <Icon d={Icons.chevR} size={12} />
            </button>
          );
        })}
        {loading ? (
          <EntityIndexState>Loading profiles…</EntityIndexState>
        ) : failed ? (
          <div role="alert" className="teammate-list-note">
            Could not load {projectID ? "the roster" : "the directory"}. Refresh profiles to try
            again.
          </div>
        ) : (
          !visible.length && (
            <EntityIndexState>
              {choices.length
                ? "No matching profiles"
                : "Add teammates in Projects → Project roster."}
            </EntityIndexState>
          )
        )}
      </EntityIndexList>
      {editing && !projectID ? (
        <TeammateEditor
          teammate={selected?.record}
          onClose={(uncertain) => {
            setEditing(false);
            if (uncertain) {
              close();
              setQuery("");
              reload();
              search.current?.focus();
            }
          }}
          onSaved={(item) => {
            setEditing(false);
            close();
            setQuery("");
            setSaved(item.name);
            refresh();
            search.current?.focus();
          }}
        />
      ) : (
        selected && (
          <Profile
            {...props}
            choice={selected}
            choices={choices}
            returnFocusRef={trigger}
            onClose={close}
            onEdit={() => setEditing(true)}
          />
        )
      )}
    </>
  );
}

function Profile({
  returnFocusRef,
  choice,
  choices,
  projectID,
  projectName,
  workspace,
  sessions,
  activeSessionID,
  disabled,
  onEdit,
  onClose,
  onOpenSession,
  onCreate,
  onOpenTask,
  onMemoryChange,
}: Props & {
  choice: TeammateChoice;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  choices: TeammateChoice[];
  onClose: () => void;
  onEdit: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const target: TeammateOutcomeTarget = projectID
    ? {
        scope: "project",
        project_id: projectID,
        teammate_id: choice.value,
        membership_revision: choice.revision!,
      }
    : { scope: "personal", teammate_id: choice.value };
  const conversations = conversationsFor(sessions, projectID, choice);
  const openTask =
    onOpenTask &&
    ((id: string, runID?: string) => {
      onClose();
      onOpenTask(id, runID);
    });
  const blocked = disabled || confirming;
  return (
    <Modal
      title="Teammate profile"
      returnFocusRef={returnFocusRef}
      ariaLabel={`Profile for ${choice.label}`}
      onClose={onClose}
      dismissible={!confirming}
      footer={
        <>
          {!projectID && choice.record && (
            <button className="btn btn-ghost" type="button" disabled={blocked} onClick={onEdit}>
              Edit teammate
            </button>
          )}
          <button
            className="btn btn-primary"
            type="button"
            disabled={blocked || choice.disabled}
            onClick={() => {
              onClose();
              onCreate(newTeammateChat(choice));
            }}
          >
            <Icon d={Icons.plus} size={13} /> New conversation
          </button>
        </>
      }
    >
      <div className="teammate-profile">
        <section>
          <div className="teammate-identity">
            <span className="teammate-mark" aria-hidden="true">
              <Icon d={Icons.user} size={22} />
            </span>
            <div>
              <h3>
                <bdi>{choice.label}</bdi>
              </h3>
              <span>
                {projectName || "No project"}
                {projectID && choice.roleID && (
                  <ProjectRole projectID={projectID} roleID={choice.roleID} />
                )}
              </span>
            </div>
          </div>
          {choice.record?.description && (
            <p>
              <bdi>{choice.record.description}</bdi>
            </p>
          )}
        </section>
        <section>
          <h4>New conversation</h4>
          <p>
            Tools on ·{" "}
            {projectID && workspace ? (
              <>
                Managed copy of <bdi>{workspace}</bdi>
              </>
            ) : (
              "Empty managed workspace"
            )}
          </p>
          <p role={choice.disabled ? "alert" : undefined}>
            {choice.detail || "Default work policy"}
          </p>
          {(choice.preset?.provider_hint || choice.preset?.model_hint) && (
            <p>
              Default route:{" "}
              {[choice.preset.provider_hint, choice.preset.model_hint].filter(Boolean).join(" / ")}
            </p>
          )}
        </section>
        <section>
          <h4>{target.scope === "project" ? "Project experience" : "Personal experience"}</h4>
          <TeammateExperience
            label={choice.label}
            target={target}
            projectName={projectName}
            peers={
              projectID
                ? choices.flatMap((peer) =>
                    peer.value !== choice.value && peer.revision
                      ? [{ id: peer.value, label: peer.label, revision: peer.revision }]
                      : [],
                  )
                : undefined
            }
            onConfirming={(pending) => {
              setConfirming(pending);
              if (pending) onMemoryChange?.(target);
            }}
          />
          {target.scope === "project" && (
            <TeammateCurrentWork target={target} onOpenTask={openTask} disabled={blocked} />
          )}
        </section>
        <section>
          <h4>
            {projectID ? "Project conversations started with this teammate" : "Conversations"}
          </h4>
          {!conversations.length && <p>No conversations in this list yet.</p>}
          {conversations.map((session) => (
            <div key={session.id} className="teammate-thread">
              <button
                type="button"
                className="teammate-row"
                disabled={blocked}
                onClick={() => {
                  onClose();
                  void onOpenSession(session.id);
                }}
              >
                <Icon d={Icons.chat} size={14} />
                <span className="teammate-row-label">
                  <bdi>{session.title || "Untitled"}</bdi>
                  <small>
                    {[
                      session.id === activeSessionID ? "Current" : null,
                      session.status,
                      session.updated_at && formatAbsoluteTime(session.updated_at),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
                <Icon d={Icons.chevR} size={12} />
              </button>
              {!projectID && openTask && session.task_id && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={blocked}
                  aria-label={`Open task for ${session.title || "Untitled"}`}
                  onClick={() => openTask(session.task_id!, session.latest_run_id)}
                >
                  Task
                </button>
              )}
            </div>
          ))}
        </section>
      </div>
    </Modal>
  );
}
