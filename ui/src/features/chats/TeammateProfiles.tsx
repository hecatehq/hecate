import { useLayoutEffect, useEffect, useId, useRef, useState, type RefObject } from "react";
import { getProjectWorkRoles } from "../../lib/api";
import { formatAbsoluteTime } from "../../lib/format";
import { matchesWorkspaceSource, teammateWorkspaceSource } from "../../lib/teammate-conversation";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { ChatSessionSummaryRecord, NewTeammateChat } from "../../types/chat";
import type { TeammateOutcomeTarget } from "../../types/teammate";
import { TeammateExperience } from "../shared/TeammateWorkHistory";
import { BrandAvatar, Icon, Icons, Modal } from "../shared/ui";
import { TeammateCurrentWork } from "./TeammateCurrentWork";
import { TeammateApps } from "./TeammateApps";
import { TeammateMailbox } from "./TeammateMailbox";
import { TeammateEditor } from "./TeammateEditor";
import { activityLabels, useTeammateActivity } from "./useTeammateActivity";
import { newTeammateChat, useTeammateDirectory, type TeammateChoice } from "./useChatTeammates";

// An optional, unsent quote for the Chat coordinator, never a create payload.
export type ProfileConversation = NewTeammateChat & { reportDraft?: string };

type Props = {
  projectID: string;
  localHostID?: string;
  projectName?: string;
  workspace: string;
  personalPolicy?: AgentPresetRecord;
  sessions: ChatSessionSummaryRecord[];
  activeSessionID: string;
  disabled: boolean;
  onCreate: (selection: ProfileConversation) => void;
  onOpenSession: (id: string) => Promise<void>;
  onOpenTask?: (id: string, runID?: string) => void;
  query: string;
  onQueryChange: (value: string) => void;
  searchRef?: (input: HTMLInputElement | null) => void;
  recentSessionIDs?: string[];
  onReady?: () => void;
  expanded?: boolean;
  onExpand?: (expanded: boolean) => void;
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

function latest(session?: ChatSessionSummaryRecord) {
  return Date.parse(session?.updated_at || session?.created_at || "") || 0;
}

// An activity goal can belong to a different participant in a shared thread.
// Only project sessions already matched to this starter are resume targets.
// With several equally urgent choices the profile lets the operator choose.
function resumeTarget(
  threads: ChatSessionSummaryRecord[],
  activity: ReturnType<typeof activityFor>,
  active: string,
  recent: string[] = [],
) {
  if (activity.stale || !threads.length) return undefined;
  // A project summary describes the shared thread, not the current
  // recipient. Only ownership from the activity endpoint is authoritative.
  const states = new Map(threads.filter((t) => !t.project_id).map((t) => [t.id, t.status]));
  for (const goal of activity.member?.goals ?? []) states.set(goal.session_id, goal.status);
  for (const priority of [
    ["awaiting_approval", "blocked", "review"],
    ["running", "queued"],
  ]) {
    const matches = Array.from(states).filter(([, status]) => priority.includes(status));
    if (matches.length) {
      // A shared or unloaded goal can be reached from the profile. Never
      // substitute another conversation just because the starter matches.
      return matches.length === 1 ? threads.find((t) => t.id === matches[0][0]) : undefined;
    }
    if (activity.member && priority.includes(activity.member.status)) return undefined;
  }
  const byID = new Map(threads.map((thread) => [thread.id, thread]));
  const last = recent.find((id) => byID.has(id));
  return byID.get(active) ?? (last ? byID.get(last) : undefined) ?? threads[0];
}

export function TeammateSearch({
  query,
  onQueryChange,
  searchRef,
}: Pick<Props, "query" | "onQueryChange" | "searchRef">) {
  return (
    <input
      ref={searchRef}
      className="input"
      aria-label="Search teammates and conversations"
      placeholder="Search"
      value={query}
      onChange={(event) => onQueryChange(event.target.value)}
    />
  );
}

export function TeammateProfiles(props: Props) {
  const { projectID, personalPolicy, sessions, disabled } = props;
  const live = useTeammateActivity(projectID);
  const { frame, refresh: refreshActivity } = live;
  const descriptionID = useId();
  const { choices, loading, failed, refresh } = useTeammateDirectory(projectID, personalPolicy);
  const { query, onQueryChange: setQuery } = props;
  const { onReady } = props;
  useLayoutEffect(() => {
    if (!loading) onReady?.();
  }, [loading, onReady]);
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = props.expanded ?? localExpanded;
  const setExpanded = props.onExpand ?? setLocalExpanded;
  const [selectedID, setSelectedID] = useState("");
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = choices.find((choice) => choice.value === selectedID);
  const needle = query.trim().toLowerCase();
  const rows = choices
    .filter(({ label, record, preset }) =>
      [label, record?.description, preset?.name].some((text) =>
        text?.toLowerCase().includes(needle),
      ),
    )
    .map((choice) => {
      const activity = activityFor(live, choice);
      const threads = conversationsFor(sessions, projectID, choice).sort(
        (a, b) => latest(b) - latest(a),
      );
      const target = resumeTarget(threads, activity, props.activeSessionID, props.recentSessionIDs);
      return { choice, activity, threads, target };
    })
    .sort(
      (a, b) =>
        Number(b.choice.value === "personal") - Number(a.choice.value === "personal") ||
        latest(b.threads[0]) - latest(a.threads[0]),
    );
  const visible = expanded || needle ? rows : rows.slice(0, 5);
  const close = () => setSelectedID("");
  function reload() {
    setSaved("");
    refresh();
    refreshActivity();
  }
  return (
    <>
      <div className="teammate-profile-controls">
        <TeammateSearch
          query={query}
          onQueryChange={setQuery}
          searchRef={(node) => {
            search.current = node;
            props.searchRef?.(node);
          }}
        />
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-label="Refresh profiles"
          title="Refresh profiles"
          disabled={loading}
          onClick={reload}
        >
          <Icon d={Icons.refresh} size={14} />
        </button>
        {!projectID && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label="New teammate"
            title="New teammate"
            disabled={disabled || loading || failed}
            onClick={() => setEditing(true)}
          >
            <Icon d={Icons.userPlus} size={17} />
          </button>
        )}
      </div>
      {saved && (
        <div role="status" className="teammate-list-note">
          Saved <bdi>{saved}</bdi>.
        </div>
      )}
      {typeof frame !== "string" && frame.partial && (
        <div className="teammate-list-note">Showing recent activity only.</div>
      )}
      <div className="teammate-contacts">
        {visible.map(({ choice, activity, threads, target }, index) => {
          function openProfile(button: HTMLButtonElement) {
            trigger.current = button;
            setSelectedID(choice.value);
          }
          const goal = activity.member?.goals.find((g) => g.session_id === target?.id);
          const status = goal?.status ?? activity.member?.status;
          const pending =
            !projectID &&
            !activity.member &&
            (target?.status === "awaiting_approval" || target?.status === "running")
              ? activityLabels[target.status]
              : undefined;
          const showActivity =
            activity.stale || (status && status !== "idle" && status !== "unknown");
          const detail = choice.disabled
            ? "Profile unavailable"
            : target
              ? target.title || "Untitled"
              : threads.length
                ? threads.length + (threads.length === 1 ? " conversation" : " conversations")
                : choice.record?.description ||
                  choice.preset?.name ||
                  (choice.value === "personal" ? "Personal assistant" : "View profile");
          return (
            <div
              className="teammate-contact"
              key={choice.value}
              data-current={threads.some((t) => t.id === props.activeSessionID)}
            >
              <button
                type="button"
                className="teammate-row"
                aria-label={target ? "Resume with " + choice.label : "View " + choice.label}
                aria-describedby={descriptionID + index}
                disabled={Boolean(target) && disabled}
                onClick={(event) =>
                  target ? void props.onOpenSession(target.id) : openProfile(event.currentTarget)
                }
              >
                <ProfileMark choice={choice} size={28} />
                <span className="teammate-row-label">
                  <bdi>{choice.label}</bdi>
                  <small id={descriptionID + index}>
                    {showActivity && (
                      <>
                        {goal ? (
                          <span className="teammate-activity" data-status={goal.status}>
                            {activityLabels[goal.status]}
                          </span>
                        ) : (
                          <ActivityLabel activity={activity} />
                        )}{" "}
                        ·{" "}
                      </>
                    )}
                    {!showActivity && pending && <>{pending} · </>}
                    <bdi>{detail}</bdi>
                  </small>
                </span>
              </button>
              <button
                type="button"
                className="btn btn-ghost teammate-more"
                aria-label={"Profile for " + choice.label}
                title="Profile and conversations"
                aria-describedby={descriptionID + index}
                aria-haspopup="dialog"
                onClick={(event) => openProfile(event.currentTarget)}
              >
                <Icon d="M5 12h.01M12 12h.01M19 12h.01" size={18} />
              </button>
            </div>
          );
        })}
        {!needle && rows.length > 5 && (
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show fewer" : "All teammates (" + rows.length + ")"}
          </button>
        )}
      </div>
      {failed && (
        <div role="alert" className="teammate-list-note">
          Could not load {projectID ? "the roster" : "the directory"}. Refresh profiles to try
          again.
        </div>
      )}
      {!loading && !failed && needle && !visible.length && !sessions.length && (
        <div className="teammate-list-note">No matching teammates or conversations</div>
      )}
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
  localHostID,
  personalPolicy,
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
  const [savingApps, setSavingApps] = useState(false);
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
  const conversations = conversationsFor(sessions, projectID, choice).sort(
    (a, b) => latest(b) - latest(a),
  );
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
  const blocked = disabled || confirming || savingApps;
  return (
    <Modal
      title="Teammate profile"
      focusToken={activity}
      returnFocusRef={returnFocusRef}
      ariaLabel={`Profile for ${choice.label}`}
      onClose={onClose}
      dismissible={!confirming && !savingApps}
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
        {!projectID && localHostID && (
          <TeammateApps
            key={JSON.stringify([localHostID, choice.value])}
            teammateID={choice.value}
            label={choice.label}
            policy={choice.value === "personal" ? personalPolicy : choice.preset}
            disabled={blocked}
            onSaving={setSavingApps}
          />
        )}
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
                      Object.hasOwn(activityLabels, session.status)
                        ? activityLabels[session.status as keyof typeof activityLabels]
                        : session.status.replaceAll("_", " "),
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
        <section inert={savingApps}>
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
      </div>
    </Modal>
  );
}
