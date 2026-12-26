import { useEffect, useRef, useState } from "react";

import {
  ApiError,
  deleteTaskSchedule,
  getTask,
  getTaskScheduleOccurrences,
  getTaskSchedules,
  getTeammateResponsibilities,
  upsertTaskSchedule,
  type UpsertTaskSchedulePayload,
} from "../../lib/api";
import { formatAbsoluteTime, formatMicrosUSD } from "../../lib/format";
import { teammatePermissions } from "../../lib/teammate-profile";
import type {
  TaskRecord,
  TaskScheduleOccurrenceRecord,
  TaskScheduleRecord,
} from "../../types/task";
import type {
  ProjectRosterMemberRecord,
  TeammateResponsibilitiesResponse,
} from "../../types/teammate";
import { InlineError, Modal } from "../shared/ui";
import {
  scheduleVisibleStatus,
  TaskScheduleControl,
  type ScheduleHistoryState,
  type ScheduleOperation,
} from "../tasks/TaskScheduleControl";
import { RecurringTaskForm, type RecurringTaskOptions } from "./RecurringTaskForm";
import { projectErrorMessage, workStatusLabel } from "./projectDisplay";
import { projectWorkSubtleTextStyle } from "./projectWorkModalStyles";

type Props = RecurringTaskOptions & { onBack: () => void; onOpenTask?: (id: string) => void };

type View =
  | { kind: "list" }
  | { kind: "create" }
  | { kind: "review"; id: string; created?: TaskRecord };

const stack = {
  display: "grid",
  gap: 12,
  minWidth: 0,
  fontSize: 13,
  overflowWrap: "anywhere",
} as const;

export function ProjectRecurringWork({ onBack, onOpenTask, ...options }: Props) {
  const [view, setView] = useState<View>({ kind: "list" });
  const [rows, setRows] = useState<TeammateResponsibilitiesResponse>();
  const [schedules, setSchedules] = useState<TaskScheduleRecord[]>();
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const { member, label, projectName } = options;
  const list = () => setView({ kind: "list" });

  useEffect(() => {
    if (view.kind !== "list") return;
    const controller = new AbortController();
    const { signal } = controller;
    setRows(undefined);
    setSchedules(undefined);
    setError("");
    void getTeammateResponsibilities(
      member.project_id,
      member.teammate_id,
      member.membership_revision,
      signal,
    )
      .then(async (result) => {
        if (signal.aborted) return;
        setRows(result);
        if (!result.data.length) return;
        const response = await getTaskSchedules(result.data.map((task) => task.id));
        if (!signal.aborted) setSchedules(response.data);
      })
      .catch((cause) => {
        if (!signal.aborted) setError(projectErrorMessage(cause, "Could not load recurring work."));
      });
    return () => controller.abort();
  }, [member, view]);

  if (view.kind === "create") {
    return (
      <RecurringTaskForm
        {...options}
        onBack={list}
        onCreated={(task) => setView({ kind: "review", id: task.id, created: task })}
      />
    );
  }
  if (view.kind === "review") {
    return (
      <RecurringTaskReview
        taskID={view.id}
        created={view.created}
        label={label}
        member={member}
        onOpenTask={onOpenTask}
        onBack={list}
      />
    );
  }
  return (
    <Modal
      title="Recurring work"
      onClose={onBack}
      initialFocusRef={heading}
      footer={
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            gap: 8,
            width: "100%",
          }}
        >
          <button type="button" className="btn btn-ghost" onClick={onBack}>
            Back to roster
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!rows}
            onClick={() => setView({ kind: "create" })}
          >
            New recurring work
          </button>
        </div>
      }
    >
      <div style={stack}>
        <h3 ref={heading} tabIndex={-1} style={{ fontSize: 14, margin: 0 }}>
          {label} · {projectName}
        </h3>
        <InlineError message={error} />
        {!rows && !error && <div role="status">Loading recurring work…</div>}
        {rows?.data.length === 0 && (
          <div style={projectWorkSubtleTextStyle}>
            No recurring work yet. Create a Task, review its permissions, then choose a time or a
            Task failure.
          </div>
        )}
        {rows?.data.map((task) => {
          const schedule = schedules?.find((entry) => entry.task_id === task.id);
          return (
            <div
              key={task.id}
              style={{
                display: "flex",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
                borderTop: "1px solid var(--border)",
                paddingTop: 10,
              }}
            >
              <div style={{ flex: "1 1 200px", minWidth: 0 }}>
                <strong>{task.title}</strong> · {workStatusLabel(task.status)}
                <div style={projectWorkSubtleTextStyle}>
                  {schedule
                    ? scheduleVisibleStatus(schedule)
                    : schedules
                      ? "Not scheduled"
                      : error
                        ? "Schedule unavailable"
                        : "Loading schedule…"}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label={`Review ${task.title}`}
                onClick={() => setView({ kind: "review", id: task.id })}
              >
                Review
              </button>
            </div>
          );
        })}
        {rows?.has_more && (
          <div style={projectWorkSubtleTextStyle}>
            Showing the latest {rows.data.length} Tasks. Open Tasks for older work.
          </div>
        )}
        {rows?.data.length || error ? (
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            style={{ justifySelf: "start" }}
            onClick={list}
          >
            Refresh
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

function RecurringTaskReview({
  member,
  label,
  taskID,
  created,
  onOpenTask,
  onBack,
}: {
  member: ProjectRosterMemberRecord;
  label: string;
  taskID: string;
  created?: TaskRecord;
  onOpenTask?: (id: string) => void;
  onBack: () => void;
}) {
  const [task, setTask] = useState<TaskRecord>();
  const [schedule, setSchedule] = useState<TaskScheduleRecord | null>();
  const [occurrences, setOccurrences] = useState<TaskScheduleOccurrenceRecord[]>([]);
  const [history, setHistory] = useState<ScheduleHistoryState>("idle");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(false);
  const [operation, setOperation] = useState<ScheduleOperation>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let current = true;
    setError("");
    setTask(undefined);
    setSchedule(undefined);
    void (async () => {
      const row = created && !revision ? created : (await getTask(taskID)).data;
      if (!current) return;
      if (
        row.id !== taskID ||
        row.project_id !== member.project_id ||
        row.teammate?.teammate_id !== member.teammate_id ||
        row.teammate.role_id !== (member.role_id ?? "") ||
        row.teammate.membership_revision !== member.membership_revision ||
        row.origin_kind ||
        row.origin_id ||
        row.work_item_id ||
        row.assignment_id ||
        row.execution_kind !== "agent_loop" ||
        row.workflow_mode ||
        !row.agent_preset_id ||
        !row.agent_preset_tools_enabled ||
        row.workspace_mode !== "ephemeral"
      ) {
        throw new Error("Task details do not match this membership. Reopen the roster to refresh.");
      }
      setTask(row);
      const result = await getTaskSchedules([taskID]);
      if (current) setSchedule(result.data.find((entry) => entry.task_id === taskID) ?? null);
    })().catch((cause) => {
      if (current) setError(projectErrorMessage(cause, "Could not review this Task."));
    });
    return () => {
      current = false;
    };
  }, [member, taskID, created, revision]);

  useEffect(() => {
    if (!schedule) return;
    let current = true;
    setOccurrences([]);
    setHistory("loading");
    void getTaskScheduleOccurrences(taskID, 8).then(
      (response) => {
        if (!current) return;
        setOccurrences(
          response.data.filter(
            (entry) => entry.task_id === taskID && entry.schedule_id === schedule.id,
          ),
        );
        setHistory("loaded");
      },
      () => {
        if (current) setHistory("error");
      },
    );
    return () => {
      current = false;
    };
  }, [schedule, taskID]);

  async function changeSchedule(payload?: UpsertTaskSchedulePayload) {
    setOperation(payload ? "save" : "delete");
    try {
      if (payload) {
        const saved = await upsertTaskSchedule(taskID, payload);
        if (saved.data.task_id !== taskID) throw new Error();
        setSchedule(saved.data);
      } else {
        await deleteTaskSchedule(taskID);
        setSchedule(null);
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status < 500) throw cause;
      setEditing(false);
      setSchedule(undefined);
      setError(
        "The schedule change could not be confirmed. Refresh this Task before trying again.",
      );
      return false;
    } finally {
      setOperation(null);
    }
  }

  if (editing && schedule !== undefined) {
    return (
      <TaskScheduleControl
        dialog={{ defaultKind: "cron", onClose: () => setEditing(false) }}
        responsibilityProjectID={member.project_id}
        schedule={schedule}
        occurrences={occurrences}
        historyState={history}
        operation={operation}
        onSave={changeSchedule}
        onDelete={() => changeSchedule()}
      />
    );
  }

  return (
    <Modal
      title="Review recurring work"
      onClose={onBack}
      initialFocusRef={task && schedule !== undefined ? editRef : heading}
      footer={
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, width: "100%" }}>
          <button type="button" className="btn btn-ghost" onClick={onBack}>
            Back to list
          </button>
          {task && onOpenTask && (
            <button type="button" className="btn btn-ghost" onClick={() => onOpenTask(taskID)}>
              Open Task
            </button>
          )}
          <button
            type="button"
            style={{ marginLeft: "auto" }}
            className="btn btn-primary"
            ref={editRef}
            disabled={!task || schedule === undefined}
            onClick={() => setEditing(true)}
          >
            {schedule ? "Edit schedule" : "Set schedule"}
          </button>
        </div>
      }
    >
      <div style={stack}>
        <h3 ref={heading} tabIndex={-1} style={{ fontSize: 14, margin: 0 }}>
          {label}
          {task && ` · ${task.title}`}
        </h3>
        {task && (
          <>
            <div style={{ whiteSpace: "pre-wrap" }}>{task.prompt}</div>
            <div style={projectWorkSubtleTextStyle}>
              <strong>Frozen policy · {task.agent_preset_id}</strong> · Tools on ·{" "}
              {teammatePermissions({
                writes_allowed: !task.sandbox_read_only,
                network_allowed: Boolean(task.sandbox_network),
                approval_policy: task.agent_preset_approval_policy,
                browser_allowed: task.agent_preset_browser_allowed,
                browser_interactions_allowed: task.agent_preset_browser_interactions_allowed,
                browser_text_entry_allowed: task.agent_preset_browser_text_entry_allowed,
                browser_allowed_origins: task.agent_preset_browser_allowed_origins,
              })}
              {task.system_prompt && (
                <details>
                  <summary>Saved instructions</summary>
                  <div style={{ whiteSpace: "pre-wrap" }}>{task.system_prompt}</div>
                </details>
              )}
            </div>
            <div style={projectWorkSubtleTextStyle}>
              <div>
                Requested route · {task.requested_provider || "Any provider"} ·{" "}
                {task.requested_model || "Runtime default"}
              </div>
              <div>
                Scheduled workspace ·{" "}
                {task.working_directory
                  ? `Fresh copy of ${task.working_directory} without .git. Ignored and untracked files can be copied and retained on disk.`
                  : "Empty for each scheduled run"}
              </div>
              <div>
                Each scheduled run incurs its own costs.{" "}
                {task.budget_micros_usd
                  ? `Ceiling per run: ${task.budget_micros_usd % 1000 ? "$" + (task.budget_micros_usd / 1_000_000).toFixed(6) : formatMicrosUSD(task.budget_micros_usd)}.`
                  : "No Task cost ceiling."}{" "}
                Normal approvals apply.
              </div>
            </div>
            <div>
              <div>
                Task · {workStatusLabel(task.status)}
                {task.started_at && ` · First started ${formatAbsoluteTime(task.started_at)}`}
              </div>
              {schedule !== undefined && (
                <div role="status">
                  {schedule ? scheduleVisibleStatus(schedule) : "Not scheduled"}
                </div>
              )}
              {schedule && history === "loaded" && occurrences[0] && (
                <div>
                  Last occurrence · {formatAbsoluteTime(occurrences[0].scheduled_for)} ·{" "}
                  {occurrences[0].status}
                </div>
              )}
              {schedule && history === "error" && (
                <div role="status">Occurrence history unavailable.</div>
              )}
            </div>
          </>
        )}
        {!error && schedule === undefined && <div role="status">Loading Task and schedule…</div>}
        <InlineError message={error} />
        {error && (
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => setRevision((value) => value + 1)}
          >
            Refresh Task
          </button>
        )}
      </div>
    </Modal>
  );
}
