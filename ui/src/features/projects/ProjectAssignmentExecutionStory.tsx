import type { CSSProperties, ReactNode } from "react";

import { formatAbsoluteTime } from "../../lib/format";
import type {
  ProjectAssignmentRecord,
  ProjectRecord,
  ProjectWorkRoleRecord,
} from "../../types/project";
import { AssignmentTeammate } from "../shared/AssignmentTeammate";
import { Badge, CopyableID, Icon, Icons, InlineError } from "../shared/ui";
import { projectAssignmentDestinationLabel } from "./projectAssignmentDestinations";
import {
  toProjectAssignmentEvidenceViewModel,
  toProjectAssignmentExecutionViewModel,
  type ProjectAssignmentEvidenceViewModel,
  type ProjectExternalAgentPhase,
} from "./projectAssignmentViewModels";
import { assignmentStatusLabel, projectRootDisplayLabel, projectRootTitle } from "./projectDisplay";

export type ProjectAssignmentExecutionStoryProps = {
  assignment: ProjectAssignmentRecord;
  chatModel: string;
  contextControl: ReactNode;
  elementID?: string;
  error: string;
  handoffPending?: boolean;
  onCreateHandoff: () => void;
  onCreateReviewArtifact?: () => void;
  onCreateReviewHandoff?: () => void;
  onCompleteWork: () => void;
  onDelete: () => void;
  onEdit: () => void;
  onOpenChat?: () => void;
  onOpenTask?: (taskID: string, runID?: string) => void;
  onReviewLaunch: () => void;
  onResumeWork: () => void;
  onStartWork: () => void;
  project: ProjectRecord | null;
  primaryEmphasis?: boolean;
  promoteCompletionAction?: boolean;
  readOnly?: boolean;
  readinessControl?: ReactNode;
  role?: ProjectWorkRoleRecord;
  starting: boolean;
};

export type ProjectAssignmentExecutionMilestone = {
  at?: string;
  current: boolean;
  detail: string;
  key: "assigned" | "started" | "current" | "finished";
  label: string;
};

type ProjectAssignmentPrimaryAction = {
  ariaLabel?: string;
  disabled?: boolean;
  icon: string;
  key: "launch" | "open-chat" | "open-task" | "progress-work" | "record-review" | "request-review";
  label: string;
  onClick: () => void;
};

type ProjectAssignmentFollowThroughAction = {
  ariaLabel: string;
  disabled?: boolean;
  icon: string;
  key: "handoff" | "record-review" | "request-review" | "resume-work";
  label: string;
  onClick: () => void;
};

export function ProjectAssignmentExecutionStory({
  assignment,
  chatModel,
  contextControl,
  elementID,
  error,
  handoffPending = false,
  onCreateHandoff,
  onCreateReviewArtifact,
  onCreateReviewHandoff,
  onCompleteWork,
  onDelete,
  onEdit,
  onOpenChat,
  onOpenTask,
  onReviewLaunch,
  onResumeWork,
  onStartWork,
  project,
  primaryEmphasis = true,
  promoteCompletionAction = true,
  readOnly = false,
  readinessControl,
  role,
  starting,
}: ProjectAssignmentExecutionStoryProps) {
  const execution = toProjectAssignmentExecutionViewModel(assignment);
  const evidence = toProjectAssignmentEvidenceViewModel(assignment);
  const status = execution.status || assignment.status;
  const destination = projectAssignmentDestinationLabel(assignment.driver_kind);
  const external = assignment.driver_kind === "external_agent";
  const externalPrepared = execution.externalAgentPhase === "prepared";
  const manual = assignment.driver_kind === "manual";
  const manualMissingStart = Boolean(
    manual &&
    (status === "running" || status === "claimed") &&
    !assignment.started_at &&
    !assignment.execution?.started_at,
  );
  const manualStartClaimBlocked = manualMissingStart && execution.hasAnyLink;
  const manualStartInterrupted = manualMissingStart && !execution.hasAnyLink;
  const manualTerminal =
    manual && (status === "completed" || status === "failed" || status === "cancelled");
  const runtimeMissing = Boolean(execution.missing || assignment.execution?.missing);
  const startable =
    (assignment.driver_kind === "hecate_task" || external) &&
    status === "queued" &&
    !(external && runtimeMissing);
  const canOpenTask = Boolean(execution.taskID && onOpenTask);
  const canOpenChat = Boolean(onOpenChat && execution.chatSessionID && !runtimeMissing);
  const canStartRelatedChat = Boolean(
    onOpenChat && assignment.driver_kind === "hecate_task" && !execution.chatSessionID && chatModel,
  );
  const milestones = projectAssignmentExecutionMilestones(assignment);
  const primaryAction = projectAssignmentPrimaryAction({
    assignmentID: assignment.id,
    canOpenChat,
    canOpenTask,
    execution,
    external,
    externalAgentPhase: execution.externalAgentPhase,
    handoffPending,
    manual,
    manualStartClaimBlocked,
    manualStartInterrupted,
    onCompleteWork,
    onCreateReviewArtifact,
    onCreateReviewHandoff,
    onOpenChat,
    onOpenTask,
    onReviewLaunch,
    onResumeWork,
    onStartWork,
    promoteCompletionAction,
    startable,
    starting,
    status,
  });
  const statusSummary = manual
    ? projectManualAssignmentStatusSummary(
        status,
        execution.pendingApprovalCount,
        manualStartInterrupted,
        manualStartClaimBlocked,
      )
    : external
      ? projectExternalAgentStatusSummary(
          assignment,
          execution.externalAgentPhase,
          execution.pendingApprovalCount,
        )
      : projectAssignmentStatusSummary(assignment, destination, execution.pendingApprovalCount);
  const primaryKey = primaryAction?.key;
  const followThroughActions: ProjectAssignmentFollowThroughAction[] = [];
  const canFollowThrough = manual || assignment.driver_kind === "mcp_pull" || execution.hasAnyLink;
  if (canFollowThrough) {
    followThroughActions.push({
      ariaLabel: `Create handoff from assignment ${assignment.id}`,
      disabled: handoffPending,
      key: "handoff",
      label: "Handoff",
      icon: Icons.plus,
      onClick: onCreateHandoff,
    });
  }
  if (canFollowThrough && onCreateReviewHandoff && primaryKey !== "request-review") {
    followThroughActions.push({
      ariaLabel: `Request review for assignment ${assignment.id}`,
      disabled: handoffPending,
      key: "request-review",
      label: "Request review",
      icon: Icons.check,
      onClick: onCreateReviewHandoff,
    });
  }
  if (onCreateReviewArtifact && primaryKey !== "record-review") {
    followThroughActions.push({
      ariaLabel: `Record review for assignment ${assignment.id}`,
      key: "record-review",
      label: "Record review",
      icon: Icons.check,
      onClick: onCreateReviewArtifact,
    });
  }
  if (
    manual &&
    (status === "awaiting_approval" || status === "awaiting_review") &&
    primaryKey === "record-review"
  ) {
    followThroughActions.unshift({
      ariaLabel: `Resume work on assignment ${assignment.id}`,
      disabled: starting,
      key: "resume-work",
      label: "Resume work",
      icon: Icons.refresh,
      onClick: onResumeWork,
    });
  }
  return (
    <article
      aria-label={`${role?.name ?? assignment.role_id} assignment execution ${assignment.id}`}
      className="project-work-focus-target"
      id={elementID}
      style={storyStyle}
      tabIndex={-1}
    >
      <header style={storyHeaderStyle}>
        <div style={storyIdentityStyle}>
          <div style={storyBadgesStyle}>
            <Badge
              status={manualStartClaimBlocked ? "warn" : status}
              label={
                manual
                  ? manualStartClaimBlocked
                    ? "Start blocked"
                    : manualStartInterrupted
                      ? "Starting"
                      : projectManualAssignmentStateLabel(status)
                  : externalPrepared
                    ? "Chat ready"
                    : projectAssignmentStateLabel(
                        status,
                        execution.pendingApprovalCount,
                        assignment.driver_kind === "mcp_pull",
                      )
              }
            />
            <span className="badge badge-muted">{destination}</span>
            {assignment.teammate && <AssignmentTeammate teammate={assignment.teammate} />}
          </div>
          <h3 style={storyTitleStyle}>{role?.name ?? assignment.role_id}</h3>
          <p aria-busy={starting} aria-live="polite" role="status" style={storySummaryStyle}>
            {statusSummary}
          </p>
          {status === "claimed" && assignment.claim_expires_at && (
            <p style={storySummaryStyle}>
              Reservation expires{" "}
              <time dateTime={assignment.claim_expires_at}>
                {formatAbsoluteTime(assignment.claim_expires_at)}
              </time>
            </p>
          )}
          {assignment.replaces_assignment_id && (
            <p style={storySummaryStyle}>
              Replaces {assignment.replaces_assignment_id} · {assignment.replacement_reason}
            </p>
          )}
          {assignment.driver_kind === "mcp_pull" &&
            status !== "claimed" &&
            assignment.claimed_by && (
              <p style={storySummaryStyle}>Worker {assignment.claimed_by}</p>
            )}
        </div>
        {!readOnly && primaryAction && (
          <button
            aria-label={primaryAction.ariaLabel}
            className={`btn ${primaryEmphasis ? "btn-primary" : "btn-ghost"} btn-sm`}
            type="button"
            onClick={primaryAction.onClick}
            disabled={primaryAction.disabled}
          >
            <Icon d={primaryAction.icon} size={12} />
            {primaryAction.label}
          </button>
        )}
      </header>

      <ol
        aria-label={manual ? "Assignment progress" : "Execution milestones"}
        style={milestoneListStyle}
      >
        {milestones.map((milestone) => (
          <li key={milestone.key} style={milestoneStyle}>
            <span
              aria-hidden="true"
              style={{
                ...milestoneMarkerStyle,
                background: milestone.current ? "var(--teal)" : "var(--bg2)",
                borderColor: milestone.current ? "var(--teal)" : "var(--border-hi)",
              }}
            />
            <div style={milestoneContentStyle}>
              <div style={milestoneHeaderStyle}>
                <span style={milestoneLabelStyle}>{milestone.label}</span>
                {milestone.current && <span style={currentLabelStyle}>Current</span>}
                {milestone.at && (
                  <time dateTime={milestone.at}>{formatAbsoluteTime(milestone.at)}</time>
                )}
              </div>
              <div style={milestoneDetailStyle}>{milestone.detail}</div>
            </div>
          </li>
        ))}
      </ol>

      {!manual && runtimeMissing && (
        <div aria-live="polite" role="status" style={attentionStyle}>
          <Icon d={Icons.warning} size={13} />
          <span>The linked runtime record is missing or unavailable.</span>
        </div>
      )}
      {!runtimeMissing &&
        assignment.driver_kind === "hecate_task" &&
        status !== "queued" &&
        !execution.taskID &&
        !execution.chatSessionID && (
          <div aria-live="polite" role="status" style={attentionStyle}>
            <Icon d={Icons.warning} size={13} />
            <span>No linked task or chat is available for this assignment.</span>
          </div>
        )}
      {!runtimeMissing && external && !startable && !execution.chatSessionID && (
        <div aria-live="polite" role="status" style={attentionStyle}>
          <Icon d={Icons.warning} size={13} />
          <span>No prepared coding agent chat is linked to this assignment.</span>
        </div>
      )}
      {assignment.execution?.last_error && (
        <InlineError message={assignment.execution.last_error} />
      )}
      {error && <InlineError message={error} />}

      <details style={detailsStyle}>
        <summary style={detailsSummaryStyle}>
          {manual ? "Assignment details" : "Execution details"}
        </summary>
        <div style={detailsBodyStyle}>
          <div style={detailsActionsStyle}>
            {canOpenTask && (readOnly || primaryKey !== "open-task") && (
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                onClick={() => onOpenTask?.(execution.taskID, execution.runID)}
              >
                <Icon d={Icons.tasks} size={12} />
                Open task
              </button>
            )}
            {canOpenChat && (readOnly || primaryKey !== "open-chat") && (
              <button className="btn btn-ghost btn-sm" type="button" onClick={onOpenChat}>
                <Icon d={Icons.chat} size={12} />
                Open chat
              </button>
            )}
            {!readOnly && canStartRelatedChat && (
              <button
                className="btn btn-ghost btn-sm"
                disabled={starting}
                type="button"
                onClick={onOpenChat}
              >
                <Icon d={Icons.chat} size={12} />
                Start related chat
              </button>
            )}
            {contextControl}
            {!readOnly &&
              !manualTerminal &&
              (assignment.driver_kind !== "mcp_pull" || status === "queued") && (
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  aria-label={`Edit assignment ${assignment.id}`}
                  disabled={starting || manualStartClaimBlocked}
                  onClick={onEdit}
                >
                  <Icon d={Icons.edit} size={12} />
                  Edit
                </button>
              )}
            {!readOnly &&
              !assignment.replaces_assignment_id &&
              (assignment.driver_kind !== "mcp_pull" || status === "queued") && (
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  aria-label={`Delete assignment ${assignment.id}`}
                  disabled={starting}
                  onClick={onDelete}
                  style={{ color: "var(--red)" }}
                >
                  <Icon d={Icons.trash} size={12} />
                  Delete
                </button>
              )}
          </div>
          <div style={detailsMetadataStyle}>
            {execution.taskID && <CopyableID text={execution.taskID} compact />}
            {execution.runID && <CopyableID text={execution.runID} compact />}
            {execution.chatSessionID && <CopyableID text={execution.chatSessionID} compact />}
            {typeof assignment.execution?.step_count === "number" && (
              <span className="badge badge-muted">
                {projectCountLabel(assignment.execution.step_count, "step")}
              </span>
            )}
            {typeof assignment.execution?.artifact_count === "number" && (
              <span className="badge badge-muted">
                {projectCountLabel(assignment.execution.artifact_count, "artifact")}
              </span>
            )}
            {assignment.execution?.provider || assignment.execution?.model ? (
              <span className="badge badge-muted">
                {[assignment.execution.provider, assignment.execution.model]
                  .filter(Boolean)
                  .join(" / ")}
              </span>
            ) : null}
            {assignment.root_id && project && (
              <span
                className="badge badge-muted"
                title={projectRootTitle(project, assignment.root_id)}
              >
                root {projectRootDisplayLabel(project, assignment.root_id)}
              </span>
            )}
          </div>
          {readinessControl}
          {evidence.hasEvidence && <ProjectAssignmentExecutionEvidence evidence={evidence} />}
        </div>
      </details>

      {!readOnly && followThroughActions.length > 0 && (
        <div aria-label="Follow through" role="group" style={followThroughStyle}>
          <span style={followThroughLabelStyle}>Follow through</span>
          {followThroughActions.map((action) => (
            <button
              key={action.key}
              aria-label={action.ariaLabel}
              className="btn btn-ghost btn-sm"
              type="button"
              disabled={starting || action.disabled}
              onClick={action.onClick}
            >
              <Icon d={action.icon} size={12} />
              {action.label}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

export function projectAssignmentExecutionMilestones(
  assignment: ProjectAssignmentRecord,
): ProjectAssignmentExecutionMilestone[] {
  const execution = toProjectAssignmentExecutionViewModel(assignment);
  const status = execution.status || assignment.status;
  const manual = assignment.driver_kind === "manual";
  const external = assignment.driver_kind === "external_agent";
  const externalPrepared = execution.externalAgentPhase === "prepared";
  const startedAt = assignment.execution?.started_at || assignment.started_at;
  const finishedAt = assignment.execution?.finished_at || assignment.completed_at;
  const manualMissingStart = Boolean(
    manual && (status === "running" || status === "claimed") && !startedAt,
  );
  const manualStartClaimBlocked = manualMissingStart && execution.hasAnyLink;
  const manualStartInterrupted = manualMissingStart && !execution.hasAnyLink;
  const terminal = status === "completed" || status === "failed" || status === "cancelled";
  const milestones: ProjectAssignmentExecutionMilestone[] = [
    {
      at: assignment.created_at,
      current: status === "queued",
      detail:
        status === "queued"
          ? manual
            ? "Ready for a person to begin."
            : assignment.driver_kind === "mcp_pull"
              ? "Waiting for an MCP worker."
              : "Waiting for launch review."
          : "Assignment recorded.",
      key: "assigned",
      label: "Assigned",
    },
  ];
  if (startedAt) {
    milestones.push({
      at: startedAt,
      current: externalPrepared,
      detail: manual
        ? "Work began."
        : external
          ? "The supervised chat became ready."
          : "Execution began.",
      key: "started",
      label: external ? "Chat prepared" : "Started",
    });
  }
  if (externalPrepared && startedAt) return milestones;
  if (terminal && finishedAt) {
    milestones.push({
      at: finishedAt,
      current: true,
      detail: manual
        ? projectManualAssignmentTerminalDetail(status)
        : projectAssignmentTerminalDetail(status),
      key: "finished",
      label: "Finished",
    });
  } else if (status !== "queued") {
    milestones.push({
      current: true,
      detail: manual
        ? manualStartClaimBlocked
          ? "This start was prepared elsewhere and cannot be recovered here."
          : manualStartInterrupted
            ? "The start claim was saved, but work did not begin. Finish starting to recover."
            : projectManualAssignmentCurrentMilestoneDetail(status, execution.pendingApprovalCount)
        : external
          ? projectExternalAgentCurrentMilestoneDetail(
              execution.externalAgentPhase,
              execution.pendingApprovalCount,
            )
          : projectAssignmentCurrentMilestoneDetail(
              status,
              execution.pendingApprovalCount,
              assignment.driver_kind === "mcp_pull",
            ),
      key: "current",
      label: manual
        ? manualStartClaimBlocked
          ? "Start blocked"
          : manualStartInterrupted
            ? "Starting"
            : projectManualAssignmentStateLabel(status)
        : external
          ? projectExternalAgentCurrentMilestoneLabel(
              execution.externalAgentPhase,
              execution.pendingApprovalCount,
              status,
            )
          : projectAssignmentStateLabel(
              status,
              execution.pendingApprovalCount,
              assignment.driver_kind === "mcp_pull",
            ),
    });
  }
  return milestones;
}

function projectAssignmentPrimaryAction({
  assignmentID,
  canOpenChat,
  canOpenTask,
  execution,
  external,
  externalAgentPhase,
  handoffPending,
  manual,
  manualStartClaimBlocked,
  manualStartInterrupted,
  onCompleteWork,
  onCreateReviewArtifact,
  onCreateReviewHandoff,
  onOpenChat,
  onOpenTask,
  onReviewLaunch,
  onResumeWork,
  onStartWork,
  promoteCompletionAction,
  startable,
  starting,
  status,
}: {
  assignmentID: string;
  canOpenChat: boolean;
  canOpenTask: boolean;
  execution: ReturnType<typeof toProjectAssignmentExecutionViewModel>;
  external: boolean;
  externalAgentPhase: ProjectExternalAgentPhase | null;
  handoffPending: boolean;
  manual: boolean;
  manualStartClaimBlocked: boolean;
  manualStartInterrupted: boolean;
  onCompleteWork: () => void;
  onCreateReviewArtifact?: () => void;
  onCreateReviewHandoff?: () => void;
  onOpenChat?: () => void;
  onOpenTask?: (taskID: string, runID?: string) => void;
  onReviewLaunch: () => void;
  onResumeWork: () => void;
  onStartWork: () => void;
  promoteCompletionAction: boolean;
  startable: boolean;
  starting: boolean;
  status: string;
}): ProjectAssignmentPrimaryAction | null {
  if (manual && status === "queued") {
    return {
      disabled: starting,
      icon: Icons.send,
      key: "progress-work",
      label: starting ? "Starting…" : "Start work",
      onClick: onStartWork,
    };
  }
  if (manual && (status === "running" || status === "claimed")) {
    if (manualStartClaimBlocked) return null;
    if (manualStartInterrupted) {
      return {
        disabled: starting,
        icon: Icons.refresh,
        key: "progress-work",
        label: starting ? "Finishing start…" : "Finish starting",
        onClick: onStartWork,
      };
    }
    return {
      disabled: starting,
      icon: Icons.check,
      key: "progress-work",
      label: starting ? "Completing…" : "Mark complete",
      onClick: onCompleteWork,
    };
  }
  if ((manual && status === "awaiting_approval") || status === "awaiting_review") {
    if (onCreateReviewArtifact) {
      return {
        ariaLabel: `Record review for assignment ${assignmentID}`,
        disabled: starting,
        icon: Icons.check,
        key: "record-review",
        label: "Record review",
        onClick: onCreateReviewArtifact,
      };
    }
    if (!manual) return null;
    return {
      disabled: starting,
      icon: Icons.refresh,
      key: "progress-work",
      label: starting ? "Resuming…" : "Resume work",
      onClick: onResumeWork,
    };
  }
  if (startable) {
    return {
      disabled: starting,
      icon: external ? Icons.chat : Icons.send,
      key: "launch",
      label: starting
        ? external
          ? "Preparing…"
          : "Starting…"
        : external
          ? "Review & prepare chat"
          : "Review & start",
      onClick: onReviewLaunch,
    };
  }
  if (status === "completed") {
    if (!promoteCompletionAction) return null;
    if (onCreateReviewArtifact) {
      return {
        ariaLabel: `Record review for assignment ${assignmentID}`,
        icon: Icons.check,
        key: "record-review",
        label: "Record review",
        onClick: onCreateReviewArtifact,
      };
    }
    if ((manual || execution.hasAnyLink) && onCreateReviewHandoff) {
      return {
        ariaLabel: `Request review for assignment ${assignmentID}`,
        disabled: handoffPending,
        icon: Icons.check,
        key: "request-review",
        label: "Request review",
        onClick: onCreateReviewHandoff,
      };
    }
  }
  if (external && canOpenChat && onOpenChat) {
    const label =
      externalAgentPhase === "prepared"
        ? "Continue in chat"
        : externalAgentPhase === "needs_review"
          ? "Review in chat"
          : externalAgentPhase === "failed" || externalAgentPhase === "cancelled"
            ? "Inspect chat"
            : "Open chat";
    return {
      icon: Icons.chat,
      key: "open-chat",
      label,
      onClick: onOpenChat,
    };
  }
  if (canOpenTask && onOpenTask) {
    const label =
      status === "awaiting_approval"
        ? execution.pendingApprovalCount > 0
          ? "Review in task"
          : "Review task"
        : status === "failed" || status === "cancelled"
          ? "Inspect task"
          : "Open task";
    return {
      icon: Icons.tasks,
      key: "open-task",
      label,
      onClick: () => onOpenTask(execution.taskID, execution.runID),
    };
  }
  if (canOpenChat && onOpenChat) {
    return {
      icon: Icons.chat,
      key: "open-chat",
      label: status === "failed" || status === "cancelled" ? "Inspect chat" : "Open chat",
      onClick: onOpenChat,
    };
  }
  return null;
}

function projectAssignmentStatusSummary(
  assignment: ProjectAssignmentRecord,
  destination: string,
  pendingApprovalCount: number,
): string {
  const execution = toProjectAssignmentExecutionViewModel(assignment);
  const status = execution.status || assignment.status;
  switch (status) {
    case "queued":
      if (assignment.driver_kind === "mcp_pull") return "Waiting for an MCP worker.";
      return `Review launch context before starting this ${destination}.`;
    case "claimed":
      return "Reserved by " + (assignment.claimed_by || "a worker") + ". Work has not started.";
    case "awaiting_review":
      return "Result ready for review. Check the evidence and record a decision.";
    case "running":
      return `${destination} is running.`;
    case "awaiting_approval":
      if (assignment.driver_kind === "mcp_pull")
        return "The worker needs approval. Check the external host.";
      return pendingApprovalCount > 0
        ? `${pendingApprovalCount} approval${pendingApprovalCount === 1 ? "" : "s"} ${pendingApprovalCount === 1 ? "needs" : "need"} operator review.`
        : "Assignment needs operator review.";
    case "failed":
      return assignment.driver_kind === "mcp_pull"
        ? "The worker reported a failure. Review the evidence."
        : "Execution failed. Inspect the linked runtime.";
    case "cancelled":
      return "Execution was cancelled.";
    case "completed":
      return "Execution completed. Review the outcome and choose the follow-through.";
    default:
      return `Current state: ${assignmentStatusLabel(status)}.`;
  }
}

function projectExternalAgentStatusSummary(
  assignment: ProjectAssignmentRecord,
  phase: ProjectExternalAgentPhase | null,
  pendingApprovalCount: number,
): string {
  switch (phase) {
    case "queued":
      return "Review launch context before preparing this coding agent chat.";
    case "prepared":
      return "Chat is prepared; no agent response is recorded yet.";
    case "working":
      return "Coding agent work is continuing in the linked chat.";
    case "needs_review":
      return pendingApprovalCount > 0
        ? `${pendingApprovalCount} approval${pendingApprovalCount === 1 ? "" : "s"} ${pendingApprovalCount === 1 ? "needs" : "need"} operator review in the linked chat.`
        : "Coding agent work needs operator review in the linked chat.";
    case "failed":
      return "Coding agent work failed. Inspect the linked chat.";
    case "cancelled":
      return "Coding agent work was cancelled. Inspect the linked chat.";
    case "completed":
      return "Coding agent work completed. Review the outcome and choose the follow-through.";
    case "unlinked":
      return "No linked coding agent chat is available for this assignment.";
    default:
      return projectAssignmentStatusSummary(assignment, "Coding agent", pendingApprovalCount);
  }
}

function projectManualAssignmentStatusSummary(
  status: string,
  pendingApprovalCount: number,
  startInterrupted = false,
  startClaimBlocked = false,
): string {
  switch (status) {
    case "queued":
      return "Ready for a person to begin.";
    case "claimed":
    case "running":
      if (startClaimBlocked) {
        return "This start was prepared elsewhere. Resolve it with the owning operator or system.";
      }
      if (startInterrupted) {
        return "Starting was interrupted before work began. Finish starting to continue.";
      }
      return "Human work is in progress.";
    case "awaiting_review":
    case "awaiting_approval":
      return pendingApprovalCount > 0
        ? "Human work needs review."
        : "This work is waiting for review.";
    case "completed":
      return "Human work is complete. Add evidence or choose the follow-through.";
    case "failed":
      return "This work failed and blocks closeout. Review the evidence before deciding whether to replace this record.";
    case "cancelled":
      return "This work was cancelled and blocks closeout. Review the record before choosing the next step.";
    default:
      return `Current state: ${assignmentStatusLabel(status)}.`;
  }
}

function projectManualAssignmentCurrentMilestoneDetail(
  status: string,
  pendingApprovalCount: number,
): string {
  switch (status) {
    case "running":
      return "Human work is in progress.";
    case "awaiting_review":
    case "awaiting_approval":
      return pendingApprovalCount > 0
        ? "Work is paused for operator review."
        : "Work is waiting for review.";
    case "failed":
      return "Work is currently marked failed; no finish time was recorded.";
    case "cancelled":
      return "Work is currently marked cancelled; no finish time was recorded.";
    case "completed":
      return "Work is currently marked complete; no finish time was recorded.";
    default:
      return `Current assignment state: ${assignmentStatusLabel(status)}.`;
  }
}

function projectManualAssignmentTerminalDetail(status: string): string {
  switch (status) {
    case "completed":
      return "Work marked complete.";
    case "failed":
      return "Work finished without completion.";
    case "cancelled":
      return "Work was cancelled.";
    default:
      return `Work finished with status ${assignmentStatusLabel(status)}.`;
  }
}

function projectManualAssignmentStateLabel(status: string): string {
  switch (status) {
    case "queued":
      return "Ready";
    case "running":
      return "In progress";
    case "awaiting_review":
    case "awaiting_approval":
      return "Needs review";
    case "completed":
      return "Done";
    default:
      return assignmentStatusLabel(status);
  }
}

function projectAssignmentCurrentMilestoneDetail(
  status: string,
  pendingApprovalCount: number,
  worker: boolean,
): string {
  if (worker && status === "awaiting_approval") return "Waiting for approval on the external host.";
  switch (status) {
    case "claimed":
      return "Reserved, awaiting start.";
    case "awaiting_review":
      return "The result is awaiting review.";
    case "running":
      return "Execution is in progress.";
    case "awaiting_approval":
      return pendingApprovalCount > 0
        ? "Execution is paused."
        : "Assignment is waiting for review.";
    case "failed":
      return "Execution is currently failed; no finish time was recorded.";
    case "cancelled":
      return "Execution is currently cancelled; no finish time was recorded.";
    case "completed":
      return "Execution is currently marked complete; no finish time was recorded.";
    default:
      return `Current assignment state: ${assignmentStatusLabel(status)}.`;
  }
}

function projectExternalAgentCurrentMilestoneDetail(
  phase: ProjectExternalAgentPhase | null,
  pendingApprovalCount: number,
): string {
  switch (phase) {
    case "prepared":
      return "The supervised chat is ready for the first prompt.";
    case "working":
      return "The coding agent is working in the linked chat.";
    case "needs_review":
      return pendingApprovalCount > 0
        ? "The linked chat is paused for operator approval."
        : "The linked chat is waiting for operator review.";
    case "failed":
      return "Coding agent work failed without a recorded finish time.";
    case "cancelled":
      return "Coding agent work was cancelled without a recorded finish time.";
    case "completed":
      return "Coding agent work finished without a recorded finish time.";
    case "unlinked":
      return "No linked coding agent chat is available.";
    default:
      return "Coding agent execution state is unavailable.";
  }
}

function projectExternalAgentCurrentMilestoneLabel(
  phase: ProjectExternalAgentPhase | null,
  pendingApprovalCount: number,
  status: string,
): string {
  switch (phase) {
    case "prepared":
      return "Chat prepared";
    case "working":
      return "Agent working";
    case "needs_review":
      return pendingApprovalCount > 0 ? "Approval" : "Review";
    default:
      return projectAssignmentStateLabel(status, pendingApprovalCount);
  }
}

function projectAssignmentTerminalDetail(status: string): string {
  switch (status) {
    case "completed":
      return "Execution finished successfully.";
    case "failed":
      return "Execution finished with a failure.";
    case "cancelled":
      return "Execution was cancelled.";
    default:
      return `Execution finished with status ${assignmentStatusLabel(status)}.`;
  }
}

function projectAssignmentStateLabel(
  status: string,
  pendingApprovalCount: number,
  worker = false,
): string {
  if (status === "awaiting_review") return "Needs review";
  if (status === "claimed") return "Reserved";
  if (status === "awaiting_approval") {
    return worker ? "External approval" : pendingApprovalCount > 0 ? "approval" : "review";
  }
  return assignmentStatusLabel(status);
}

function projectCountLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function ProjectAssignmentExecutionEvidence({
  evidence,
}: {
  evidence: ProjectAssignmentEvidenceViewModel;
}) {
  if (!evidence.hasEvidence) return null;
  return (
    <section aria-label="Execution evidence" style={evidenceStyle}>
      <div style={sectionLabelStyle}>Canonical evidence</div>
      {evidence.items.length > 0 && (
        <div style={evidenceGridStyle}>
          {evidence.items.map((item) => (
            <div key={item.key} style={evidenceItemStyle}>
              <span style={evidenceLabelStyle}>{item.label}</span>
              <span style={evidenceValueStyle}>{item.value}</span>
            </div>
          ))}
        </div>
      )}
      {evidence.warnings.length > 0 && (
        <div style={evidenceWarningStyle}>
          {evidence.warnings.map((warning) => (
            <div key={warning}>{warning}</div>
          ))}
        </div>
      )}
    </section>
  );
}

const storyStyle: CSSProperties = {
  background: "var(--bg1)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  display: "grid",
  gap: 12,
  minWidth: 0,
  padding: 12,
};

const storyHeaderStyle: CSSProperties = {
  alignItems: "flex-start",
  display: "flex",
  flexWrap: "wrap",
  gap: 12,
  justifyContent: "space-between",
  minWidth: 0,
};

const storyIdentityStyle: CSSProperties = { flex: "1 1 320px", minWidth: 0 };

const storyBadgesStyle: CSSProperties = {
  alignItems: "center",
  display: "flex",
  flexWrap: "wrap",
  gap: 6,
};

const storyTitleStyle: CSSProperties = {
  color: "var(--t0)",
  fontSize: 14,
  fontWeight: 650,
  lineHeight: 1.3,
  margin: "8px 0 0",
  overflowWrap: "anywhere",
};

const storySummaryStyle: CSSProperties = {
  color: "var(--t2)",
  fontSize: 12,
  lineHeight: 1.45,
  margin: "5px 0 0",
  maxWidth: 700,
  overflowWrap: "anywhere",
};

const milestoneListStyle: CSSProperties = {
  borderLeft: "1px solid var(--border-hi)",
  display: "grid",
  gap: 10,
  listStyle: "none",
  margin: "0 0 0 5px",
  padding: "0 0 0 18px",
};

const milestoneStyle: CSSProperties = { minWidth: 0, position: "relative" };

const milestoneMarkerStyle: CSSProperties = {
  border: "2px solid",
  borderRadius: "50%",
  height: 9,
  left: -24,
  position: "absolute",
  top: 3,
  width: 9,
};

const milestoneContentStyle: CSSProperties = { display: "grid", gap: 3, minWidth: 0 };

const milestoneHeaderStyle: CSSProperties = {
  alignItems: "baseline",
  color: "var(--t2)",
  display: "flex",
  flexWrap: "wrap",
  fontSize: 10,
  gap: 7,
};

const milestoneLabelStyle: CSSProperties = {
  color: "var(--t1)",
  fontSize: 12,
  fontWeight: 600,
  overflowWrap: "anywhere",
  textTransform: "capitalize",
};

const currentLabelStyle: CSSProperties = {
  color: "var(--teal)",
  fontFamily: "var(--font-mono)",
  fontSize: 9,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
};

const milestoneDetailStyle: CSSProperties = {
  color: "var(--t2)",
  fontSize: 11,
  lineHeight: 1.4,
  overflowWrap: "anywhere",
};

const attentionStyle: CSSProperties = {
  alignItems: "flex-start",
  background: "var(--amber-bg)",
  border: "1px solid var(--amber-border)",
  borderRadius: "var(--radius-sm)",
  color: "var(--amber-lo)",
  display: "flex",
  fontSize: 12,
  gap: 8,
  lineHeight: 1.4,
  overflowWrap: "anywhere",
  padding: "8px 10px",
};

const detailsStyle: CSSProperties = {
  borderTop: "1px solid var(--border)",
  color: "var(--t2)",
  paddingTop: 10,
};

const detailsSummaryStyle: CSSProperties = {
  color: "var(--t2)",
  cursor: "pointer",
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
};

const detailsBodyStyle: CSSProperties = { display: "grid", gap: 10, paddingTop: 10 };

const detailsActionsStyle: CSSProperties = {
  alignItems: "center",
  display: "flex",
  flexWrap: "wrap",
  gap: 6,
};

const detailsMetadataStyle: CSSProperties = {
  alignItems: "center",
  display: "flex",
  flexWrap: "wrap",
  gap: 7,
  minWidth: 0,
};

const followThroughStyle: CSSProperties = {
  alignItems: "center",
  borderTop: "1px solid var(--border)",
  display: "flex",
  flexWrap: "wrap",
  gap: 6,
  paddingTop: 10,
};

const followThroughLabelStyle: CSSProperties = {
  color: "var(--t2)",
  fontFamily: "var(--font-mono)",
  fontSize: 9,
  letterSpacing: "0.05em",
  marginRight: 2,
  textTransform: "uppercase",
};

const sectionLabelStyle: CSSProperties = {
  color: "var(--teal)",
  fontFamily: "var(--font-mono)",
  fontSize: 9,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
};

const evidenceStyle: CSSProperties = {
  background: "var(--bg2)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  display: "grid",
  gap: 9,
  minWidth: 0,
  padding: "10px 11px",
};

const evidenceGridStyle: CSSProperties = {
  display: "grid",
  gap: "8px 14px",
  gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
  minWidth: 0,
};

const evidenceItemStyle: CSSProperties = { display: "grid", gap: 3, minWidth: 0 };

const evidenceLabelStyle: CSSProperties = {
  color: "var(--t2)",
  fontFamily: "var(--font-mono)",
  fontSize: 9,
  textTransform: "uppercase",
};

const evidenceValueStyle: CSSProperties = {
  color: "var(--t1)",
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  overflowWrap: "anywhere",
};

const evidenceWarningStyle: CSSProperties = {
  color: "var(--amber)",
  display: "grid",
  fontSize: 11,
  gap: 3,
  lineHeight: 1.4,
  overflowWrap: "anywhere",
};
