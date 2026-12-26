import { useEffect, useId, useState } from "react";

import { getTasks, getTeammateResponsibilities } from "../../lib/api";
import type { TaskRecord } from "../../types/task";
import type { TeammateOutcomeTarget } from "../../types/teammate";
import { workStatusLabel } from "../projects/projectDisplay";
import { Icon, Icons } from "../shared/Icons";

type Target = Extract<TeammateOutcomeTarget, { scope: "project" }>;
type Props = {
  target: Target;
  onOpenTask?: (id: string, runID?: string) => void;
  disabled?: boolean;
};
type Row = Pick<TaskRecord, "id" | "title" | "status" | "latest_run_id">;
const projectTaskLimit = 30;

function validID(value: unknown): value is string {
  return typeof value === "string" && !!value && value.trim() === value;
}

function validRow(task: Row) {
  return validID(task.id) && typeof task.title === "string" && validID(task.status);
}

async function activeAssignments(project: string, teammate: string, revision: string) {
  const { object, data } = await getTasks(projectTaskLimit, project);
  if (object !== "tasks" || !Array.isArray(data)) throw new Error("Invalid task list");
  // Work belongs to the frozen recipient, not anyone with the same role.
  // Never retain full Task records (prompts, paths, errors) on the profile.
  return data
    .filter(
      (task) =>
        task.project_id === project &&
        task.teammate?.teammate_id === teammate &&
        task.teammate.membership_revision === revision &&
        task.origin_kind === "project_work_item" &&
        validID(task.assignment_id) &&
        validID(task.work_item_id) &&
        task.origin_id === task.work_item_id &&
        ["queued", "running", "awaiting_approval"].includes(task.status) &&
        validRow(task),
    )
    .map(({ id, title, status, latest_run_id }) => ({
      id,
      title,
      status,
      latest_run_id: validID(latest_run_id) ? latest_run_id : undefined,
    }));
}

export function TeammateCurrentWork(props: Props) {
  const { project_id, teammate_id, membership_revision } = props.target;
  const key = JSON.stringify([project_id, teammate_id, membership_revision, props.disabled]);
  return <CurrentWorkDisclosure key={key} {...props} />;
}

function CurrentWorkDisclosure({ target, onOpenTask, disabled }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div style={{ minWidth: 0, overflowWrap: "anywhere", color: "var(--t1)", fontSize: 12 }}>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={
          disabled ||
          ![target.project_id, target.teammate_id, target.membership_revision].every(validID)
        }
        onClick={() => setOpen(!open)}
      >
        <Icon d={open ? Icons.chevD : Icons.chevR} size={12} />
        Current work
      </button>
      {open && (
        <section id={id} aria-label="Current work" style={{ padding: "4px 8px", lineHeight: 1.5 }}>
          <small>Snapshot when opened. Close and reopen to refresh.</small>
          <CurrentWorkList target={target} onOpenTask={onOpenTask} />
        </section>
      )}
    </div>
  );
}

function CurrentWorkList({ target, onOpenTask }: Props) {
  const { project_id, teammate_id, membership_revision } = target;
  const [recurring, setRecurring] = useState<{ rows: Row[]; more: boolean } | "error">();
  const [assignments, setAssignments] = useState<Row[] | "error">();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      // Only the revision-bound endpoint can confirm this is still the
      // current membership and that no removal is pending.
      try {
        const { object, data, has_more } = await getTeammateResponsibilities(
          project_id,
          teammate_id,
          membership_revision,
          signal,
        );
        if (signal.aborted) return;
        if (
          object !== "teammate_responsibilities" ||
          !Array.isArray(data) ||
          !data.every(validRow) ||
          typeof has_more !== "boolean"
        ) {
          setRecurring("error");
          return;
        }
        setRecurring({
          rows: data.map(({ id, title, status }) => ({ id, title, status })),
          more: has_more,
        });
      } catch {
        if (!signal.aborted) setRecurring("error");
        return;
      }
      try {
        const rows = await activeAssignments(project_id, teammate_id, membership_revision);
        if (!signal.aborted) setAssignments(rows);
      } catch {
        if (!signal.aborted) setAssignments("error");
      }
    }
    void load();
    return () => controller.abort();
  }, [project_id, teammate_id, membership_revision]);

  if (!recurring) return <div role="status">Loading current work…</div>;
  if (recurring === "error")
    return (
      <div role="alert">
        Could not confirm current work. Close this profile and refresh profiles to check membership.
      </div>
    );
  return (
    <>
      <strong>Recurring work</strong>
      {recurring.rows.length ? (
        <TaskRows rows={recurring.rows} onOpenTask={onOpenTask} />
      ) : (
        <div>No recurring tasks.</div>
      )}
      {recurring.more && <div>See Tasks for older recurring work.</div>}
      <div style={{ marginTop: 8 }}>
        <strong>Active assignments</strong> · Last {projectTaskLimit} project tasks
      </div>
      {!assignments ? (
        <div role="status">Loading assignments…</div>
      ) : assignments === "error" ? (
        <div role="alert">Could not load assignments. Reopen current work to retry.</div>
      ) : assignments.length ? (
        <TaskRows rows={assignments} onOpenTask={onOpenTask} />
      ) : (
        <div>No active assignments in recent tasks.</div>
      )}
    </>
  );
}

function TaskRows({ rows, onOpenTask }: { rows: Row[]; onOpenTask: Props["onOpenTask"] }) {
  return (
    <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
      {rows.map(({ id, title, status, latest_run_id }) => (
        <li
          key={id}
          style={{
            display: "flex",
            gap: 8,
            justifyContent: "space-between",
            alignItems: "center",
            borderTop: "1px solid var(--border)",
          }}
        >
          {onOpenTask ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ minWidth: 0, whiteSpace: "normal", textAlign: "left" }}
              onClick={() => onOpenTask(id, latest_run_id)}
            >
              {title || "Untitled task"}
            </button>
          ) : (
            <span>{title || "Untitled task"}</span>
          )}
          <span style={{ color: "var(--t2)", maxWidth: "45%" }}>{workStatusLabel(status)}</span>
        </li>
      ))}
    </ul>
  );
}
