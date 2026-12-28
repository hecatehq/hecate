import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { getProjectWorkRoles } from "../../lib/api";
import { formatAbsoluteTime } from "../../lib/format";
import { matchesWorkspaceSource, teammateWorkspaceSource } from "../../lib/teammate-conversation";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { ChatSessionSummaryRecord, NewTeammateChat } from "../../types/chat";
import type { TeammateOutcomeTarget } from "../../types/teammate";
import { EntityIndexList, EntityIndexState } from "../shared/EntityWorkspace";
import { TeammateExperience } from "../shared/TeammateWorkHistory";
import { BrandAvatar, Icon, Icons, Modal } from "../shared/ui";
import { EmptyProjectRoster } from "./ChatTeammatePicker";
import { TeammateCurrentWork } from "./TeammateCurrentWork";
import { TeammateMailbox } from "./TeammateMailbox";
import { TeammateEditor } from "./TeammateEditor";
import { activityLabels, useTeammateActivity } from "./useTeammateActivity";
import { newTeammateChat, useTeammateDirectory, type TeammateChoice } from "./useChatTeammates";

// An optional, unsent quote for the Chat coordinator, never a create payload.
export type ProfileConversation = NewTeammateChat & { reportDraft?: string };

type Props = {
  projectID: string;
  projectName?: string;
  workspace: string;
  personalPolicy?: AgentPresetRecord;
  sessions: ChatSessionSummaryRecord[];
  activeSessionID: string;
  disabled: boolean;
  onCreate: (selection: ProfileConversation) => void;
  onOpenSession: (id: string) => Promise<void>;
  onOpenTask?: (id: string, runID?: string) => void;
  onOpenProjectRoster?: (projectID: string) => void;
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

function activityFor(
  { frame, membership }: ReturnType<typeof useTeammateActivity>,
  choice: TeammateChoice,
) {
  if (
    membership &&
    (!membership.has(choice.value) || membership.get(choice.value) !== choice.revision)
  )
    return { label: "Refresh profiles", stale: true };
  if (typeof frame === "string")
    return { label: frame === "loading" ? "Checking status…" : "Status unavailable" };
  const member = frame.profiles.get(choice.value);
  if (!member || member.membership_revision !== choice.revision)
    return { label: "Refresh profiles", stale: true };
  return { label: activityLabels[member.status], member, partial: frame.partial };
}

function ActivityLabel({ activity }: { activity: ReturnType<typeof activityFor> }) {
  return (
    <span className="teammate-activity" data-status={activity.member?.status}>
      {activity.label}
    </span>
  );
}

function ProfileMark({ choice, size }: { choice: TeammateChoice; size: number }) {
  return (
    <span className="teammate-mark" aria-hidden="true">
      {choice.value === "personal" ? (
        <BrandAvatar brand="hecate" boxed={false} size={size} />
      ) : (
        <Icon d={Icons.user} size={size / 2} />
      )}
    </span>
  );
}

export function TeammateProfiles(props: Props) {
  const { projectID, personalPolicy, sessions, disabled } = props;
  const live = useTeammateActivity(projectID);
  const { frame, refresh: refreshActivity } = live;
  const descriptionID = useId();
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
    refreshActivity();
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
        {typeof frame !== "string" && frame.partial && (
          <div className="teammate-list-note">Showing recent activity only.</div>
        )}
        {visible.map((choice, index) => {
          const activity = activityFor(live, choice);
          const count = conversationsFor(sessions, projectID, choice).length;
          return (
            <button
              key={choice.value}
              type="button"
              className="teammate-row"
              aria-label={`Profile for ${choice.label}`}
              aria-describedby={descriptionID + index}
              onClick={(event) => {
                trigger.current = event.currentTarget;
                setSelectedID(choice.value);
              }}
            >
              <ProfileMark choice={choice} size={28} />
              <span className="teammate-row-label">
                <bdi>{choice.label}</bdi>
                <small id={descriptionID + index}>
                  <ActivityLabel activity={activity} /> ·{" "}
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
              {projectID && !choices.length ? (
                <EmptyProjectRoster
                  projectID={projectID}
                  disabled={disabled}
                  onOpenProjectRoster={props.onOpenProjectRoster}
                />
              ) : (
                "No matching profiles"
              )}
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
            refreshActivity();
            search.current?.focus();
          }}
        />
      ) : (
        selected && (
          <Profile
            {...props}
            choice={selected}
            activity={activityFor(live, selected)}
            membership={live.membership}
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
  activity,
  membership,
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
  activity: ReturnType<typeof activityFor>;
  membership: ReturnType<typeof useTeammateActivity>["membership"];
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  choices: TeammateChoice[];
  onClose: () => void;
  onEdit: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [workspaceFrom, setWorkspaceFrom] = useState<NewTeammateChat["workspaceFrom"]>();
  const workspaceHintID = useId();
  const target: TeammateOutcomeTarget = projectID
    ? {
        scope: "project",
        project_id: projectID,
        teammate_id: choice.value,
        membership_revision: choice.revision!,
      }
    : { scope: "personal", teammate_id: choice.value };
  const conversations = conversationsFor(sessions, projectID, choice);
  const sources = conversations.flatMap((session) => {
    const source = teammateWorkspaceSource(session);
    return source
      ? [
          {
            source,
            title: session.title,
            updated: session.updated_at,
            shared: !!session.teammate?.workspace_origin_id,
          },
        ]
      : [];
  });
  // Keep the reviewed run even if a refresh replaces or removes its row.
  const reviewedSource =
    workspaceFrom && sources.find(({ source }) => matchesWorkspaceSource(source, workspaceFrom));
  const staleSource = workspaceFrom && !reviewedSource;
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
      focusToken={activity}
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
            disabled={blocked || choice.disabled || activity.stale || staleSource}
            onClick={() => {
              onClose();
              onCreate({ ...newTeammateChat(choice), ...(workspaceFrom && { workspaceFrom }) });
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
            <ProfileMark choice={choice} size={44} />
            <div>
              <h3>
                <bdi>{choice.label}</bdi>
              </h3>
              <span>
                <ActivityLabel activity={activity} /> ·{" "}
                {choice.value === "personal"
                  ? "Your personal assistant"
                  : projectName || "No project"}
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
        {projectID && activity.member && (activity.member.goals.length > 0 || activity.partial) && (
          <section aria-label="Background goals">
            <h4>Background goals</h4>
            {activity.member.goals.map((goal) => {
              const thread = sessions.find((session) => session.id === goal.session_id);
              // A missing summary is normal for an older thread. A known
              // different owner or scope is not a valid navigation target.
              const conflict =
                thread && (thread.agent_id !== "hecate" || thread.project_id !== projectID);
              if (conflict) return <p key={goal.session_id}>Conversation unavailable</p>;
              return (
                <div key={goal.session_id} className="teammate-thread">
                  <button
                    type="button"
                    className="teammate-row"
                    disabled={blocked}
                    onClick={() => {
                      onClose();
                      void onOpenSession(goal.session_id);
                    }}
                  >
                    <span className="teammate-row-label">
                      <bdi>{thread?.title || "Open conversation"}</bdi>
                      <small>
                        {activityLabels[goal.status]} · {goal.launch_steps}{" "}
                        {goal.launch_steps === 1 ? "task" : "tasks"} this launch
                      </small>
                      <small>{formatAbsoluteTime(goal.updated_at)}</small>
                    </span>
                    <Icon d={Icons.chevR} size={12} />
                  </button>
                </div>
              );
            })}
            {activity.partial && <p>Showing recent activity only.</p>}
          </section>
        )}
        <section>
          <h4>New conversation</h4>
          {(sources.length > 0 || workspaceFrom) && (
            <label style={{ display: "grid", gap: 4, minWidth: 0 }}>
              Workspace
              <select
                className="input"
                style={{ minWidth: 0, width: "100%" }}
                aria-describedby={workspaceHintID}
                aria-invalid={staleSource || undefined}
                disabled={blocked}
                value={staleSource ? "changed" : (workspaceFrom?.sessionID ?? "")}
                onChange={(event) => {
                  const id = event.target.value;
                  const selected = sources.find(({ source }) => source.sessionID === id);
                  if (selected || !id) setWorkspaceFrom(selected?.source);
                }}
              >
                <option value="">Fresh workspace</option>
                {staleSource && (
                  <option value="changed" disabled>
                    Selection changed
                  </option>
                )}
                {sources.map(({ source, title, updated }) => (
                  <option value={source.sessionID} key={source.sessionID}>
                    Reuse files from {title || "Untitled"}
                    {updated && " · " + formatAbsoluteTime(updated)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {staleSource ? (
            <p id={workspaceHintID} role="alert">
              This conversation changed or is unavailable. Choose a workspace again.
            </p>
          ) : (
            <p id={workspaceHintID} role="status">
              Tools on ·{" "}
              {workspaceFrom ? (
                <>
                  Edits are shared across conversations. Messages stay separate.
                  {projectID
                    ? " Teammates you hand off to can see these files."
                    : !reviewedSource?.shared &&
                      " Your next message in the original conversation starts a new Task. Its transcript stays visible, but model history and lesson approvals don’t carry over."}
                </>
              ) : projectID && workspace ? (
                <>
                  Managed copy of <bdi>{workspace}</bdi>
                </>
              ) : (
                "Empty managed workspace"
              )}
            </p>
          )}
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
          {target.scope === "project" && !activity.stale && (
            <TeammateCurrentWork target={target} onOpenTask={openTask} disabled={blocked} />
          )}
          {target.scope === "project" && !activity.stale && (
            <TeammateMailbox
              projectID={projectID}
              recipient={choice}
              membership={membership}
              choices={choices}
              disabled={blocked}
              onDismissing={setConfirming}
              onOpenTask={openTask}
              onDraft={(reportDraft) => {
                onClose();
                onCreate({ ...newTeammateChat(choice), reportDraft });
              }}
            />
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
                      session.teammate?.workspace_origin_id ? "Shared files" : null,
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
