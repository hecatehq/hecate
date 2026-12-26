import { useId } from "react";
import type { TaskRecord, TaskRunRecord } from "../../types/task";

type Props = {
  task: TaskRecord;
  run: TaskRunRecord;
  isQAV0Workflow: boolean;
  disabled: boolean;
  onRetry: () => void;
  onResume: () => void;
};

function workspaceGuidance(task: TaskRecord, run: TaskRunRecord, isQAV0Workflow: boolean) {
  if (task.origin_kind === "teammate_parallel") {
    return {
      shared: "Both use a fresh checkout of the original commit. Changes in this Run stay here.",
    };
  }
  if (isQAV0Workflow) return { shared: "Both use a fresh, read-only QA workspace." };
  if (run.workflow_mode || run.workflow_version || task.workflow_mode || task.workflow_version) {
    return { shared: "Check the workflow before assuming files will carry over." };
  }
  if (task.workspace_mode === "in_place") {
    return { shared: "Both use the current folder without undoing edits." };
  }

  // Managed Chat segments can reuse a previously provisioned root. The
  // runtime owns that decision; workspace_mode alone cannot guarantee a copy.
  const managed = task.workspace_mode === "persistent" || task.workspace_mode === "ephemeral";
  return {
    retry: !managed
      ? "Uses the Task’s workspace settings."
      : task.origin_kind === "chat"
        ? "Chat may reuse its managed workspace."
        : "Creates a new managed workspace.",
    resume: run.workspace_path
      ? "Reuses this Run’s workspace as it is now."
      : "Uses the Task’s workspace settings.",
  };
}

export function TaskRunRecovery({ task, run, isQAV0Workflow, disabled, onRetry, onResume }: Props) {
  const id = useId();
  const agent = task.execution_kind === "agent_loop";
  const limited = (task.budget_micros_usd ?? 0) > 0;
  const files = workspaceGuidance(task, run, isQAV0Workflow);
  const choices = [
    {
      label: "Retry as new Run",
      action: onRetry,
      description: agent
        ? "Starts a new conversation."
        : "Starts the task again without a checkpoint.",
      workspace: files.retry,
      budget: agent && limited ? "Prior spend does not count toward the ceiling." : null,
    },
    {
      label: "Resume in new Run",
      action: onResume,
      description: agent
        ? "Continues the saved conversation if available."
        : "Runs the task again with checkpoint details.",
      workspace: files.resume,
      budget: agent && limited ? "Prior spend still counts toward the ceiling." : null,
    },
  ];

  return (
    <div
      role="group"
      aria-label={`Recovery options for Run #${run.number}`}
      style={{
        display: "flex",
        flexWrap: "wrap",
        flexShrink: 0,
        gap: "8px 18px",
        padding: "12px 16px",
        borderBottom: "1px solid var(--border)",
        fontSize: 12,
        lineHeight: 1.5,
        color: "var(--t1)",
      }}
    >
      {choices.map(({ label, action, description, workspace, budget }, index) => (
        <div key={label} style={{ flex: "1 1 260px", minWidth: 0 }}>
          <button
            type="button"
            className="btn btn-sm"
            aria-describedby={`${id}-choice-${index} ${id}-shared`}
            disabled={disabled}
            onClick={action}
          >
            {label}
          </button>
          <div id={`${id}-choice-${index}`} style={{ marginTop: 4 }}>
            {description} {workspace} {budget}
          </div>
        </div>
      ))}
      <div id={`${id}-shared`} style={{ flexBasis: "100%", color: "var(--t2)" }}>
        {files.shared} Actions may repeat. Approval rules still apply.
      </div>
    </div>
  );
}
