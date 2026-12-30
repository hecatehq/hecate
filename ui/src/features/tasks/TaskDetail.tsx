import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { chatNavigationURL, isPlainNavigationClick } from "../../app/navigation";
import type { ContextPacketRecord } from "../../types/context";
import type {
  TaskActivityRecord,
  TaskApprovalRecord,
  TaskArtifactRecord,
  TaskRecord,
  TaskRunEventRecord,
  TaskRunRecord,
  TaskScheduleOccurrenceRecord,
  TaskScheduleRecord,
  TaskStepRecord,
} from "../../types/task";
import type { UpsertTaskSchedulePayload } from "../../lib/api";
import {
  formatDurationRange,
  formatLocaleDateTime,
  formatLocaleTime,
  formatMicrosUSD,
} from "../../lib/format";
import {
  agentTerminalToolOperation,
  agentTerminalToolTitle,
  isAgentTerminalToolName,
} from "../../lib/agent-terminal-tools";
import { providerDisplayName } from "../../lib/provider-utils";
import { ContextInspectorModalTrigger } from "../shared/ContextInspector";
import { AppActionReview, appActionReview } from "../shared/AppActionReview";
import { AssignmentTeammate } from "../shared/AssignmentTeammate";
import { EntityDetailHeader, EntityDetailPane } from "../shared/EntityWorkspace";
import { Badge, BrandAvatar, CopyableID, Dot, Icon, Icons, Modal } from "../shared/ui";
import { DiffViewer } from "../shared/DiffViewer";
import { BrowserEvidenceBody } from "../shared/BrowserEvidence";
import { TranscriptActivityTimeline } from "../transcript/TranscriptActivityTimeline";
import { TranscriptMarkdown } from "../transcript/TranscriptMarkdown";

import { RunSummary } from "./RunSummary";
import { ParallelPatchReview } from "./ParallelPatchReview";
import { TeammateReport } from "./TeammateReport";
import { TeammateMessageSender } from "./TeammateMessageSender";
import type { TeammateReview } from "../../types/approval-inbox";
import type { ReportFollowUpTarget } from "./ReportFollowUp";
import { AgentConversationView } from "./TaskAgentConversation";
import { TaskRunRecovery } from "./TaskRunRecovery";
import {
  browserTimezone,
  formatScheduleDateTime,
  type ScheduleHistoryState,
  type ScheduleLoadState,
  TaskScheduleControl,
} from "./TaskScheduleControl";
import {
  type OutputActivityIndex,
  approvalCommandPreview,
  artifactHasBytes,
  buildOutputActivityIndex,
  describeApprovalKind,
  describeRunEventRecord,
  describeRunEventNote,
  failedToolOutputArtifacts,
  isOutputArtifactActivity,
  isVisibleArtifactBadge,
  isVisibleRunEvent,
  outputActivityStream,
  parseQAWorkflowReport,
  splitNamespacedToolName,
  stepColor,
  summaryNumber,
  summaryString,
  taskActivityAdvancedRows,
  taskActivityArtifactPreview,
  taskActivityArtifactSize,
  taskActivityToTranscriptActivity,
  taskBadgeProps,
  taskChatSourceRef,
  taskRunOutcome,
  taskSource,
} from "./taskDetailHelpers";

type StreamState = "idle" | "connecting" | "reconnecting" | "live" | "closed" | "error";

function hasStepDetail(step: TaskStepRecord) {
  return !!(step.input || step.output_summary || step.error || step.tool_name || step.phase);
}

// RunCostBadge shows this run's cost — and, when prior runs exist
// in the resume chain, the task-cumulative figure too. Operators
// scan it to spot runaway spend across a chain of resumes/retries.
function RunCostBadge({ run }: { run: TaskRunRecord }) {
  const total = run.total_cost_micros_usd ?? 0;
  const prior = run.prior_cost_micros_usd ?? 0;
  const cumulative = total + prior;
  // Whole-task figure only adds value when prior > 0; otherwise
  // it's identical to total and would just be visual noise.
  const showCumulative = prior > 0;
  const tooltip = showCumulative
    ? `This run: ${formatMicrosUSD(total)} · Prior runs in resume chain: ${formatMicrosUSD(prior)} · Task total: ${formatMicrosUSD(cumulative)}`
    : `LLM spend for this run: ${formatMicrosUSD(total)}`;
  return (
    <span
      title={tooltip}
      style={{
        fontFamily: "var(--font-mono)",
        fontSize: 11,
        color: "var(--t2)",
        background: "var(--bg2)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        padding: "1px 6px",
      }}
    >
      {formatMicrosUSD(total)}
      {showCumulative && (
        <span style={{ color: "var(--t3)" }}> / {formatMicrosUSD(cumulative)} task</span>
      )}
    </span>
  );
}

function QAWorkflowReportPanel({
  reportArtifact,
  manifestArtifact,
  report,
}: {
  reportArtifact: TaskArtifactRecord | null;
  manifestArtifact: TaskArtifactRecord | null;
  report: ReturnType<typeof parseQAWorkflowReport>;
}) {
  const observations: Array<[string, string]> = [
    [
      "Report artifact",
      report ? "Captured" : reportArtifact ? "Unrecognized format" : "Unavailable",
    ],
    ["Workflow manifest", manifestArtifact ? "Recorded" : "Missing"],
    [
      "Workspace posture",
      report?.workspacePosture === "read_only" ? "Read-only" : "Read-only contract",
    ],
    [
      "Native HTTP/search",
      report?.nativeNetworkPosture === "blocked" ? "Blocked" : "Blocked by QA contract",
    ],
    ["External MCP", report?.mcpPosture === "blocked" ? "Blocked" : "Blocked by QA contract"],
    [
      "Git evidence",
      report?.gitEvidencePosture === "unavailable_in_v0"
        ? "Unavailable in QA v0"
        : "Unavailable by QA contract",
    ],
    ["Browser evidence", "Unavailable in QA v0"],
  ];
  return (
    <section
      aria-label="QA report"
      style={{
        margin: "0 16px 12px",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        background: "var(--bg1)",
      }}
    >
      <details open={Boolean(reportArtifact)}>
        <summary
          style={{
            cursor: "pointer",
            padding: "10px 12px",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            color: "var(--teal)",
          }}
        >
          <span id="qa-report-heading">QA report</span>
          <span style={{ color: "var(--t3)", marginLeft: 8 }}>
            {report
              ? "agent-reported"
              : reportArtifact
                ? "format unavailable"
                : "not available yet"}
          </span>
        </summary>
        <div style={{ borderTop: "1px solid var(--border)", padding: "10px 12px" }}>
          <div style={{ color: "var(--t2)", fontSize: 12, marginBottom: 10, lineHeight: 1.5 }}>
            The narrative below is agent-reported. It does not verify that tests or browser actions
            ran; Hecate-observed runtime evidence is listed separately.
          </div>
          {report ? (
            <div style={{ color: "var(--t1)", fontSize: 13, lineHeight: 1.55 }}>
              <div
                style={{
                  color: "var(--t3)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 10,
                  marginBottom: 6,
                  textTransform: "uppercase",
                }}
              >
                Agent-reported · {report.agentOutcome}
              </div>
              {report.summaryMarkdown.trim() ? (
                <TranscriptMarkdown content={report.summaryMarkdown} />
              ) : (
                <span style={{ color: "var(--t2)" }}>The agent returned an empty report.</span>
              )}
            </div>
          ) : reportArtifact ? (
            <pre
              style={{
                margin: "0 0 12px",
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                color: "var(--t2)",
                fontFamily: "var(--font-mono)",
                fontSize: 11,
                lineHeight: 1.55,
              }}
            >
              {reportArtifact.content_text || "The retained report artifact has no text."}
            </pre>
          ) : (
            <div style={{ color: "var(--t2)", fontSize: 12, marginBottom: 12 }}>
              No agent report is available. The run may still be active, or it may have ended before
              the agent produced a final report.
            </div>
          )}
          <div
            style={{
              borderTop: "1px solid var(--border)",
              marginTop: 12,
              paddingTop: 10,
              display: "grid",
              gap: 5,
            }}
          >
            <div
              style={{
                color: "var(--t3)",
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                textTransform: "uppercase",
              }}
            >
              Hecate observed
            </div>
            {observations.map(([label, value]) => (
              <div key={label} style={{ display: "flex", gap: 8, fontSize: 12 }}>
                <span style={{ color: "var(--t2)", minWidth: 130 }}>{label}</span>
                <span style={{ color: "var(--t1)" }}>{value}</span>
              </div>
            ))}
          </div>
        </div>
      </details>
    </section>
  );
}

// CostCeilingBanner is the inline affordance shown when a run failed
// specifically because of the per-task cost ceiling. Surfaces what
// was spent vs. the ceiling, suggests a doubled value as a sensible
// next step, and pairs the budget update with the resume in a
// single server call. The banner only renders for runs whose
// otel_status_message is "cost_ceiling_exceeded" — TaskDetail gates
// rendering, this component just owns the inline form.
function CostCeilingBanner({
  run,
  task,
  busy,
  onResumeRaisingCeiling,
}: {
  run: TaskRunRecord;
  task: TaskRecord;
  busy: boolean;
  onResumeRaisingCeiling: (budgetMicrosUSD: number) => void;
}) {
  const currentCeilingMicros = task.budget_micros_usd ?? 0;
  // Pre-fill with double the current ceiling — common operator move
  // ("clearly underestimated, give it more room"). Operators can
  // type any value >= the current ceiling. Stored as a USD string
  // so the input retains "1.50" rather than collapsing to "1.5".
  const defaultRaisedUSD = (() => {
    if (currentCeilingMicros > 0) return ((currentCeilingMicros * 2) / 1_000_000).toFixed(3);
    return "";
  })();
  const [raisedUSD, setRaisedUSD] = useState(defaultRaisedUSD);

  const totalSpentMicros = (run.total_cost_micros_usd ?? 0) + (run.prior_cost_micros_usd ?? 0);
  const proposedMicros = Math.max(0, Math.round(parseFloat(raisedUSD || "0") * 1_000_000));
  const isValid = proposedMicros >= currentCeilingMicros && proposedMicros > 0;

  return (
    <div
      style={{
        margin: "14px 16px",
        border: "1px solid var(--amber-border)",
        borderRadius: "var(--radius)",
        background: "var(--amber-bg)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          padding: "10px 14px",
          borderBottom: "1px solid var(--amber-border)",
          display: "flex",
          alignItems: "center",
          gap: 8,
        }}
      >
        <Icon d={Icons.warning} size={15} />
        <span style={{ fontWeight: 500, color: "var(--amber)", fontSize: 13 }}>
          Cost ceiling exceeded
        </span>
        <span
          style={{
            fontSize: 11,
            color: "var(--amber-lo)",
            fontFamily: "var(--font-mono)",
            marginLeft: "auto",
          }}
        >
          spent {formatMicrosUSD(totalSpentMicros)} · ceiling{" "}
          {formatMicrosUSD(currentCeilingMicros)}
        </span>
      </div>
      <div style={{ padding: "12px 14px" }}>
        <div style={{ fontSize: 12, color: "var(--amber)", marginBottom: 10 }}>
          The agent loop hit the per-task budget. Raise the ceiling and resume in a new Run to
          continue from where it stopped. The new ceiling persists on the Task and applies to every
          future Run.
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <label style={{ fontSize: 11, color: "var(--t2)", fontFamily: "var(--font-mono)" }}>
            NEW CEILING
          </label>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              background: "var(--bg0)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              padding: "0 8px",
            }}
          >
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 12,
                color: "var(--t3)",
                marginRight: 4,
              }}
            >
              $
            </span>
            <input
              className="input"
              style={{
                border: "none",
                background: "transparent",
                padding: "5px 0",
                width: 90,
                fontFamily: "var(--font-mono)",
              }}
              type="number"
              step="0.01"
              min={(currentCeilingMicros / 1_000_000).toFixed(3)}
              value={raisedUSD}
              onChange={(e) => setRaisedUSD(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && isValid && !busy) onResumeRaisingCeiling(proposedMicros);
              }}
            />
          </div>
          <button
            className="btn btn-primary btn-sm"
            disabled={busy || !isValid}
            onClick={() => onResumeRaisingCeiling(proposedMicros)}
            title={!isValid ? `Must be >= ${formatMicrosUSD(currentCeilingMicros)}` : undefined}
            style={{ gap: 5 }}
          >
            <Icon d={Icons.refresh} size={13} />
            Raise ceiling & resume in new Run
          </button>
        </div>
        {!isValid && raisedUSD !== "" && (
          <div
            style={{
              fontSize: 10,
              color: "var(--red)",
              fontFamily: "var(--font-mono)",
              marginTop: 6,
            }}
          >
            Must be at least {formatMicrosUSD(currentCeilingMicros)} (the current ceiling).
          </div>
        )}
      </div>
    </div>
  );
}

function TaskApprovalCallout({
  task,
  teammateLabel,
  appHostID,
  approvals,
  focusApprovalID,
  approvalRef,
  busyAction,
  onResolveApproval,
}: {
  task: TaskRecord;
  teammateLabel?: string;
  appHostID?: string;
  approvals: TaskApprovalRecord[];
  focusApprovalID?: string;
  approvalRef: RefObject<HTMLDivElement | null>;
  busyAction: string;
  onResolveApproval: (approval: TaskApprovalRecord, decision: "approve" | "reject") => void;
}) {
  const requests = approvals.map((approval) => ({
    approval,
    app: appActionReview(
      approval.kind,
      approval.action_summary,
      approval.action_summary_incomplete,
      { hostID: appHostID, teammateLabel },
    ),
  }));
  return (
    <div
      data-testid="task-approval-callout"
      style={{
        flexShrink: 0,
        maxHeight: "55%",
        overflowY: "auto",
        borderBottom: "1px solid var(--amber-border)",
        background: "var(--amber-bg)",
        padding: "12px 16px",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Icon d={Icons.warning} size={15} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, color: "var(--amber)", fontSize: 13 }}>
            {approvals.length === 1
              ? "Approval required"
              : `${approvals.length} approvals required`}
          </div>
          <div
            style={{
              color: "var(--amber-lo)",
              fontSize: 11,
              fontFamily: "var(--font-mono)",
              marginTop: 2,
            }}
          >
            This run is paused until you approve or reject the pending action.
          </div>
        </div>
      </div>

      {requests.map(({ approval, app }) => (
        <div
          key={approval.id}
          ref={approval.id === focusApprovalID ? approvalRef : undefined}
          role="group"
          aria-label={app?.title ?? describeApprovalKind(approval.kind)}
          tabIndex={-1}
          className="task-approval-request"
          style={{
            display: "flex",
            flexDirection: "column",
            flexShrink: 0,
            gap: 12,
            alignItems: "stretch",
            border: "1px solid var(--amber-border)",
            borderRadius: "var(--radius)",
            background: "rgba(0,0,0,0.16)",
            padding: "10px 12px",
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              {app ? (
                <strong style={{ color: "var(--amber)", fontSize: 13 }}>{app.title}</strong>
              ) : (
                <Badge status="awaiting" label={describeApprovalKind(approval.kind)} />
              )}
              {approval.requested_by && (
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--t2)" }}>
                  requested by <span style={{ color: "var(--t1)" }}>{approval.requested_by}</span>
                </span>
              )}
              {approval.created_at && (
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--t3)" }}>
                  {formatLocaleTime(approval.created_at)}
                </span>
              )}
            </div>
            {app && <AppActionReview review={app} teammateLabel={teammateLabel} />}
            {!app && approval.reason && (
              <div style={{ color: "var(--amber)", fontSize: 12, marginTop: 6, lineHeight: 1.45 }}>
                {approval.reason}
              </div>
            )}
            {!app && approval.action_summary && approval.action_summary.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <div
                  style={{
                    color: "var(--t2)",
                    fontSize: 10,
                    fontWeight: 600,
                    letterSpacing: "0.04em",
                    textTransform: "uppercase",
                  }}
                >
                  Pending actions
                </div>
                <ol
                  aria-label="Pending actions"
                  style={{
                    color: "var(--t1)",
                    fontFamily: "var(--font-mono)",
                    fontSize: 11,
                    lineHeight: 1.5,
                    margin: "5px 0 0",
                    paddingLeft: 20,
                    overflowWrap: "anywhere",
                  }}
                >
                  {approval.action_summary.map((line, index) => (
                    <li key={`${approval.id}-action-${index}`}>{line}</li>
                  ))}
                </ol>
              </div>
            )}
            {!app && approval.action_summary_incomplete && (
              <div
                style={{
                  color: "var(--amber-lo)",
                  fontSize: 10,
                  lineHeight: 1.4,
                  marginTop: 5,
                }}
              >
                Some call details were withheld or could not be summarized safely.
              </div>
            )}
            {!app &&
              (!approval.action_summary || approval.action_summary.length === 0) &&
              approvalCommandPreview(task) && (
                <div
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 11,
                    color: "var(--t1)",
                    marginTop: 8,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {approvalCommandPreview(task)}
                </div>
              )}
          </div>
          <div
            style={{
              display: "flex",
              gap: 8,
              flexWrap: "wrap",
              justifyContent: "flex-end",
            }}
          >
            <button
              className="btn btn-primary btn-sm"
              disabled={busyAction !== "" || Boolean(app && (!app.fields || app.blockedReason))}
              onClick={() => onResolveApproval(approval, "approve")}
              style={{ gap: 5 }}
            >
              <Icon d={Icons.approve} size={13} /> Approve and resume
            </button>
            <button
              className="btn btn-danger btn-sm"
              disabled={busyAction !== ""}
              onClick={() => onResolveApproval(approval, "reject")}
              title="Rejecting cancels this run with reason: approval rejected."
              style={{ gap: 5 }}
            >
              <Icon d={Icons.deny} size={13} /> Reject and stop
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

type Props = {
  task: TaskRecord;
  focusRequestNonce?: number;
  focusApprovalID?: string;
  run: TaskRunRecord | null;
  runs: TaskRunRecord[];
  selectedRunID: string;
  events: TaskRunEventRecord[];
  steps: TaskStepRecord[];
  artifacts: TaskArtifactRecord[] | null;
  activity: TaskActivityRecord[];
  approvals: TaskApprovalRecord[];
  // streamModelCallCosts holds per-model-call LLM spend pushed by the SSE stream
  // (one entry per `model.call.completed` event). Used as a fallback
  // for the model-step output_summary path so old runs or steps
  // missing the cost field still show a per-model-call figure.
  streamModelCallCosts: Map<number, number>;
  streamState: StreamState;
  busyAction: string;
  staleRecall?: boolean;
  sourceTeammateLabel?: string;
  appHostID?: string;
  notice: { tone: "success" | "error"; message: string } | null;
  onSelectRun: (runID: string) => void;
  onResolveApproval: (approval: TaskApprovalRecord, decision: "approve" | "reject") => void;
  onCancelRun: () => void;
  onStartRun?: () => void;
  onRetryRun: () => void;
  onResumeRun: () => void;
  onRefresh: () => void;
  // onRetryFromModelCall re-runs the agent_loop from model call N (1-indexed),
  // preserving the conversation up to that model call's assistant message.
  // The button appears next to each assistant bubble in the
  // conversation viewer. Only meaningful for terminal agent_loop runs;
  // the conversation viewer itself only renders for those, so we don't
  // need to gate the button further at the bubble level.
  // reason is the operator's annotation for why they're branching —
  // stored in run events and shown in the timeline.
  onRetryFromModelCall: (modelCall: number, reason: string) => void;
  onOpenChat?: (sessionID: string, messageID?: string) => void;
  reportTarget?: ReportFollowUpTarget;
  onOpenReview?: (review: TeammateReview) => void;
  onOpenTaskList?: () => void;
  parallelPeer?: TaskRecord;
  allowParallelPatch?: boolean;
  onOpenParallelPeer?: (taskID: string) => void;
  onFocusRequestHandled?: (nonce: number) => void;
  // onResumeRaisingCeiling raises the task's per-task cost ceiling
  // and resumes the run in one server-side transaction. Surfaced
  // only when the run failed with otel_status_message =
  // "cost_ceiling_exceeded" — the inline banner inside this
  // component drives it via an embedded budget input.
  onResumeRaisingCeiling: (budgetMicrosUSD: number) => void;
  onApplyPatch: (artifactID: string) => void;
  onRevertPatch: (artifactID: string) => void;
  loadContext?: (() => Promise<ContextPacketRecord>) | null;
  // onOpenTrace opens the Observability drawer pre-targeted on the
  // run's request_id. Surfaced as a clickable Request ID in the run
  // metadata grid when both the callback and the run.request_id are
  // present. Optional so unit tests can render TaskDetail in
  // isolation without wiring AppShell.
  onOpenTrace?: (requestID: string) => void;
  schedule?: TaskScheduleRecord | null;
  scheduleOccurrences?: TaskScheduleOccurrenceRecord[];
  scheduleLoadState?: ScheduleLoadState;
  scheduleLoadError?: string;
  scheduleHistoryState?: ScheduleHistoryState;
  scheduleHistoryError?: string;
  taskListLoadError?: string;
  taskDetailLoadError?: string;
  onSaveSchedule?: (payload: UpsertTaskSchedulePayload) => Promise<boolean | void>;
  onDeleteSchedule?: () => Promise<boolean | void>;
};

export function TaskDetail({
  task,
  focusRequestNonce,
  focusApprovalID,
  run,
  runs,
  selectedRunID,
  events,
  steps,
  artifacts: loadedArtifacts,
  activity,
  approvals,
  streamModelCallCosts,
  streamState,
  busyAction,
  staleRecall = false,
  sourceTeammateLabel,
  appHostID,
  notice,
  onSelectRun,
  onResolveApproval,
  onCancelRun,
  onStartRun,
  onRetryRun,
  onResumeRun,
  onRefresh,
  onRetryFromModelCall,
  onOpenChat,
  reportTarget,
  onOpenReview,
  onOpenTaskList,
  parallelPeer,
  allowParallelPatch,
  onOpenParallelPeer,
  onFocusRequestHandled,
  onResumeRaisingCeiling,
  onApplyPatch,
  onRevertPatch,
  loadContext,
  onOpenTrace,
  schedule = null,
  scheduleOccurrences = [],
  scheduleLoadState = "loaded",
  scheduleLoadError = "",
  scheduleHistoryState = schedule ? "loaded" : "idle",
  scheduleHistoryError = "",
  taskListLoadError = "",
  taskDetailLoadError = "",
  onSaveSchedule,
  onDeleteSchedule,
}: Props) {
  const termRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const reportRef = useRef<HTMLHeadingElement>(null);
  const approvalRef = useRef<HTMLDivElement>(null);
  const stepButtons = useRef(new Map<string, HTMLButtonElement>());
  const [runPickerOpen, setRunPickerOpen] = useState(false);
  const [expandedStepID, setExpandedStepID] = useState<string>("");
  const [previewPatchID, setPreviewPatchID] = useState<string>("");
  const artifacts = loadedArtifacts ?? [];
  const detailRun =
    run && run.task_id === task.id && run.id === selectedRunID && !taskDetailLoadError ? run : null;
  const stdoutArtifact = artifacts.find((a) => a.kind === "stdout") ?? null;
  const stderrArtifact = artifacts.find((a) => a.kind === "stderr") ?? null;
  const conversationArtifact = artifacts.find((a) => a.kind === "agent_conversation") ?? null;
  const browserEvidenceArtifacts = artifacts.filter(
    (a) => a.kind === "browser_evidence" || a.kind === "browser_flow_evidence",
  );
  const workflowManifestArtifact = artifacts.find((a) => a.kind === "workflow_manifest") ?? null;
  const workflowReportArtifact = artifacts.find((a) => a.kind === "workflow_report") ?? null;
  // A selected run is an immutable execution record. It owns the workflow
  // contract whenever either snapshot field is present, including malformed
  // or future pairs. Only legacy runs with neither field may use the mutable
  // Task value. Do not present an unrecognised retained contract as QA v0.
  const runHasWorkflowSnapshot = Boolean(
    run && (run.workflow_mode !== undefined || run.workflow_version !== undefined),
  );
  const effectiveWorkflowMode = runHasWorkflowSnapshot ? run?.workflow_mode : task.workflow_mode;
  const effectiveWorkflowVersion = runHasWorkflowSnapshot
    ? run?.workflow_version
    : task.workflow_version;
  const isQAV0Workflow = effectiveWorkflowMode === "qa" && effectiveWorkflowVersion === "v0";
  const qaWorkflowReport = parseQAWorkflowReport(workflowReportArtifact?.content_text);
  // Known QA v0 has a dedicated evidence panel. Retained future or malformed
  // snapshots must leave their workflow artifacts visible as neutral raw
  // artifacts rather than applying the v0 posture to data we cannot verify.
  const visibleArtifacts = artifacts.filter(
    (artifact) =>
      isVisibleArtifactBadge(artifact) ||
      (!isQAV0Workflow &&
        (artifact.kind === "workflow_manifest" || artifact.kind === "workflow_report")),
  );
  const previewPatch = artifacts.find((a) => a.id === previewPatchID && a.kind === "patch") ?? null;
  // The approvals endpoint covers the whole task, including other runs.
  const pendingApprovals =
    detailRun?.status === "awaiting_approval"
      ? approvals.filter(
          (a) => a.status === "pending" && a.task_id === task.id && a.run_id === detailRun.id,
        )
      : [];
  const taskHasRun = Boolean(task.latest_run_id || runs.length > 0);
  const conversationTurnRequired = Boolean(
    task.conversation_turn_required ||
    // Older Personal tasks predate private attribution. Only a positive
    // match in the existing session list identifies their origin.
    sourceTeammateLabel !== undefined ||
    (task.origin_kind === "chat" && task.project_id?.trim() && task.teammate),
  );
  const blockNewRun = conversationTurnRequired || staleRecall;
  const staleRecovery =
    task.origin_kind === "chat"
      ? "Open the source Chat and choose Start fresh before sending your next message."
      : "Create a new assignment in Projects and review the current lessons before starting.";
  const teammateChatGuidance = task.project_id
    ? "To continue, send a new message in the project conversation."
    : "To continue, send a new message in the personal teammate conversation.";
  const runIsTerminal =
    run?.status === "completed" || run?.status === "failed" || run?.status === "cancelled";
  const source = taskSource(task);
  const canSchedule =
    source.kind !== "chat" &&
    source.kind !== "teammate_review" &&
    source.kind !== "teammate_parallel";
  const sourceChat = taskChatSourceRef(task, run);
  const requestedAutoProvider = run?.provider?.toLowerCase() === "auto";
  const resolvedProviderID = run?.provider && !requestedAutoProvider ? run.provider : "";
  const routeProviderLabel = resolvedProviderID
    ? providerDisplayName(resolvedProviderID)
    : requestedAutoProvider
      ? "Auto route"
      : "";
  const routeBrand = resolvedProviderID || run?.model || "";
  const showRunStopControl = Boolean(
    run &&
    (run.status === "queued" || run.status === "running" || run.status === "awaiting_approval") &&
    pendingApprovals.length === 0,
  );
  const visibleEvents = events.filter(isVisibleRunEvent);
  const runOutcome = run ? taskRunOutcome(run.status, run.last_error) : null;
  const streamStatus =
    streamState === "live"
      ? { color: "green" as const, label: "Live updates", pulse: true }
      : streamState === "connecting"
        ? { color: "amber" as const, label: "Connecting live updates", pulse: true }
        : streamState === "reconnecting"
          ? { color: "amber" as const, label: "Reconnecting live updates", pulse: true }
          : streamState === "error"
            ? { color: "red" as const, label: "Live updates unavailable", pulse: false }
            : null;
  const scheduledRunTimezone =
    run?.schedule_id && run.schedule_id === schedule?.id ? schedule.timezone : browserTimezone();

  useEffect(() => {
    if (termRef.current) termRef.current.scrollTop = termRef.current.scrollHeight;
  }, [stdoutArtifact]);

  useEffect(() => {
    setExpandedStepID("");
  }, [selectedRunID]);

  useEffect(() => {
    if (!focusRequestNonce || focusRequestNonce < 1 || !titleRef.current) return;
    const target = focusApprovalID ? approvalRef.current : reportRef.current;
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "start" });
    } else titleRef.current.focus({ preventScroll: true });
    onFocusRequestHandled?.(focusRequestNonce);
  }, [focusRequestNonce, focusApprovalID, onFocusRequestHandled]);

  return (
    <EntityDetailPane>
      <EntityDetailHeader
        aria-label="Task details"
        className="task-detail-header"
        style={{
          height: "auto",
          minHeight: "var(--topbar-h)",
          padding: "6px 16px",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        {onOpenTaskList && (
          <button
            aria-label="Back to tasks"
            className="btn btn-ghost btn-sm task-list-open"
            onClick={onOpenTaskList}
            title="Back to tasks"
            type="button"
          >
            <Icon d={Icons.chevL} size={13} />
            Tasks
          </button>
        )}
        <Badge
          {...(taskHasRun
            ? taskBadgeProps(task.status, task.last_error)
            : { status: "disabled", label: "not started" })}
        />
        {isQAV0Workflow && (
          <span
            className="badge badge-muted"
            title="Hecate report-only QA workflow"
            style={{ fontFamily: "var(--font-mono)", fontSize: 9 }}
          >
            QA · report only
          </span>
        )}
        <h1
          ref={titleRef}
          className="cross-surface-focus-target"
          tabIndex={-1}
          style={{
            margin: 0,
            fontWeight: 500,
            fontSize: 13,
            color: "var(--t0)",
            flex: 1,
            minWidth: 140,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {task.title || task.prompt || "Untitled"}
        </h1>
        {task.teammate && <AssignmentTeammate teammate={task.teammate} />}
        {sourceChat ? (
          <a
            className="btn btn-ghost btn-sm"
            href={chatNavigationURL(window.location, {
              chatID: sourceChat.chatSessionID,
              messageID: sourceChat.messageID,
            })}
            onClick={
              onOpenChat
                ? (event) => {
                    if (!isPlainNavigationClick(event)) return;
                    event.preventDefault();
                    onOpenChat(sourceChat.chatSessionID, sourceChat.messageID || undefined);
                  }
                : undefined
            }
            title={
              sourceChat.turnID
                ? `Open source Chat Turn ${sourceChat.turnID}`
                : `Open source chat ${sourceChat.chatSessionID}`
            }
            style={{ fontFamily: "var(--font-mono)", fontSize: 10, textDecoration: "none" }}
          >
            {sourceChat.messageID ? "Open source Chat Turn" : "Open source Chat"}
          </a>
        ) : (
          <span
            className="badge badge-muted"
            title={source.title}
            style={{ fontFamily: "var(--font-mono)", fontSize: 9 }}
          >
            {source.label}
          </span>
        )}
        {runs.length > 0 && (
          <div style={{ position: "relative" }}>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setRunPickerOpen((o) => !o)}
              aria-haspopup="listbox"
              aria-expanded={runPickerOpen}
              aria-label="Select run"
              style={{ fontFamily: "var(--font-mono)", fontSize: 11, gap: 6 }}
            >
              <span>run #{run?.number ?? "?"}</span>
              {runs.length > 1 && <span style={{ color: "var(--t3)" }}>of {runs.length}</span>}
              <Icon d={Icons.chevD} size={11} />
            </button>
            {runPickerOpen && (
              <>
                <div
                  style={{ position: "fixed", inset: 0, zIndex: 40 }}
                  onClick={() => setRunPickerOpen(false)}
                />
                <div
                  role="listbox"
                  style={{
                    position: "absolute",
                    top: "calc(100% + 4px)",
                    right: 0,
                    zIndex: 41,
                    minWidth: 220,
                    maxHeight: 320,
                    overflowY: "auto",
                    background: "var(--bg1)",
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius)",
                    boxShadow: "var(--shadow-dropdown)",
                  }}
                >
                  {runs.map((r) => (
                    <button
                      key={r.id}
                      role="option"
                      aria-selected={r.id === selectedRunID}
                      onClick={() => {
                        onSelectRun(r.id);
                        setRunPickerOpen(false);
                      }}
                      style={{
                        width: "100%",
                        textAlign: "left",
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "8px 10px",
                        border: "none",
                        background: r.id === selectedRunID ? "var(--bg2)" : "transparent",
                        cursor: "pointer",
                        borderBottom: "1px solid var(--border)",
                      }}
                    >
                      <Badge {...taskBadgeProps(r.status, r.last_error)} />
                      <span
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: 12,
                          color: "var(--t0)",
                          flex: 1,
                        }}
                      >
                        run #{r.number}
                      </span>
                      {r.started_at && (
                        <span
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontSize: 10,
                            color: "var(--t3)",
                          }}
                        >
                          {formatLocaleTime(r.started_at)}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {run?.model && (
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--t2)" }}>
            {run.model}
          </span>
        )}
        {run && (run.total_cost_micros_usd || run.prior_cost_micros_usd) ? (
          <RunCostBadge run={run} />
        ) : null}
        {canSchedule && onSaveSchedule && onDeleteSchedule && (
          <TaskScheduleControl
            key={task.id}
            responsibility={
              task.teammate?.teammate_id &&
              !task.origin_kind &&
              !task.origin_id &&
              !task.work_item_id &&
              !task.assignment_id &&
              task.execution_kind === "agent_loop" &&
              !task.workflow_mode
                ? task
                : undefined
            }
            schedule={schedule}
            occurrences={scheduleOccurrences}
            availability={scheduleLoadState}
            availabilityError={scheduleLoadError}
            historyState={scheduleHistoryState}
            historyError={scheduleHistoryError}
            operation={
              busyAction === "schedule-save"
                ? "save"
                : busyAction === "schedule-delete"
                  ? "delete"
                  : null
            }
            disabled={busyAction !== ""}
            onSave={onSaveSchedule}
            onDelete={onDeleteSchedule}
          />
        )}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, minWidth: 0 }}>
          {!taskHasRun && !blockNewRun && onStartRun && (
            <button
              className="btn btn-primary btn-sm"
              disabled={busyAction !== ""}
              onClick={onStartRun}
              type="button"
            >
              Start first Run
            </button>
          )}
          {showRunStopControl && (
            <button
              className="btn btn-danger btn-sm"
              disabled={busyAction === "cancel"}
              onClick={onCancelRun}
              title={
                run?.status === "awaiting_approval"
                  ? "Stop the whole run without making an approval decision."
                  : "Stop the running task run."
              }
            >
              Stop run
            </button>
          )}
          <button
            className="btn btn-ghost btn-sm"
            onClick={onRefresh}
            title="Refresh"
            aria-label="Refresh task"
            type="button"
          >
            <Icon d={Icons.refresh} size={13} />
          </button>
          {run && (
            <ContextInspectorModalTrigger
              buttonLabel="Inspect context"
              buttonTitle="Inspect the stored context snapshot for this run."
              loadPacket={loadContext}
              modalTitle={`Run #${run.number} context`}
              resourceKey={run.id}
              unavailableDetail="This run has no stored context snapshot yet. Older runs may predate context persistence, and unrelated runs may have no linked chat packet to fall back to."
            />
          )}
        </div>
      </EntityDetailHeader>

      {taskListLoadError && (
        <div
          role="alert"
          aria-live="assertive"
          style={{
            alignItems: "center",
            background: "var(--red-bg)",
            borderBottom: "1px solid var(--border)",
            color: "var(--red)",
            display: "flex",
            flexWrap: "wrap",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            gap: 8,
            padding: "6px 16px",
          }}
        >
          <span style={{ flex: 1, minWidth: 180 }}>
            Tasks could not be refreshed: {taskListLoadError}
          </span>
          <button className="btn btn-ghost btn-sm" type="button" onClick={onRefresh}>
            Retry task load
          </button>
        </div>
      )}

      {taskDetailLoadError && (
        <div
          role="alert"
          aria-live="assertive"
          style={{
            alignItems: "center",
            background: "var(--red-bg)",
            borderBottom: "1px solid var(--border)",
            color: "var(--red)",
            display: "flex",
            flexWrap: "wrap",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            gap: 8,
            padding: "6px 16px",
          }}
        >
          <span style={{ flex: 1, minWidth: 180 }}>
            Task details could not be loaded: {taskDetailLoadError}
          </span>
          <button className="btn btn-ghost btn-sm" type="button" onClick={onRefresh}>
            Retry task details
          </button>
        </div>
      )}

      {canSchedule && scheduleLoadState === "error" && (
        <div
          role="alert"
          aria-live="assertive"
          style={{
            alignItems: "center",
            background: "var(--red-bg)",
            borderBottom: "1px solid var(--border)",
            color: "var(--red)",
            display: "flex",
            flexWrap: "wrap",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            gap: 8,
            padding: "6px 16px",
          }}
        >
          <span style={{ flex: 1, minWidth: 180 }}>
            Schedule unavailable: {scheduleLoadError || "unknown error"}. Editing is disabled until
            the Schedule is refreshed.
          </span>
          <button className="btn btn-ghost btn-sm" type="button" onClick={onRefresh}>
            Retry schedule load
          </button>
        </div>
      )}

      {notice && (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          aria-live={notice.tone === "error" ? "assertive" : "polite"}
          aria-atomic="true"
          style={{
            padding: "6px 16px",
            fontSize: 12,
            fontFamily: "var(--font-mono)",
            background: notice.tone === "success" ? "var(--green-bg)" : "var(--red-bg)",
            color: notice.tone === "success" ? "var(--green)" : "var(--red)",
            borderBottom: "1px solid var(--border)",
          }}
        >
          {notice.message}
        </div>
      )}

      {pendingApprovals.length > 0 && (
        <TaskApprovalCallout
          teammateLabel={sourceTeammateLabel}
          appHostID={appHostID}
          task={task}
          approvals={pendingApprovals}
          focusApprovalID={focusApprovalID}
          approvalRef={approvalRef}
          busyAction={busyAction}
          onResolveApproval={onResolveApproval}
        />
      )}

      <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column" }}>
        {staleRecall && (
          <p role="alert" style={{ margin: "12px 16px", fontSize: 12, color: "var(--amber)" }}>
            Private lessons or the destination changed. This Task cannot continue. {staleRecovery}
          </p>
        )}
        {conversationTurnRequired && !staleRecall && runIsTerminal && (
          <p style={{ margin: "12px 16px", fontSize: 12, color: "var(--t1)" }}>
            {teammateChatGuidance}
          </p>
        )}
        {!blockNewRun && (run?.status === "failed" || run?.status === "cancelled") && (
          <TaskRunRecovery
            task={task}
            run={run}
            isQAV0Workflow={isQAV0Workflow}
            disabled={busyAction !== ""}
            onRetry={onRetryRun}
            onResume={onResumeRun}
          />
        )}
        {!run && !taskHasRun && !staleRecall && (
          <div
            style={{
              alignItems: "center",
              display: "flex",
              flex: 1,
              flexDirection: "column",
              justifyContent: "center",
              padding: 24,
              textAlign: "center",
            }}
          >
            <h2 style={{ color: "var(--t0)", fontSize: 15, margin: 0 }}>No Runs yet</h2>
            <p
              style={{
                color: "var(--t3)",
                fontSize: 12,
                lineHeight: 1.6,
                margin: "8px 0 0",
                maxWidth: 460,
              }}
            >
              {conversationTurnRequired
                ? teammateChatGuidance
                : source.kind === "teammate_review"
                  ? "This one-time review did not start. Start the first Run from the header."
                  : task.origin_kind === "chat"
                    ? "This Task comes from a Chat and has no execution history yet. Start the first Run from the header."
                    : task.origin_kind === "teammate_parallel"
                      ? "Start unconfirmed. Refresh this Task before starting a Run."
                      : schedule
                        ? "This Task has a Schedule but has not started a Run yet. You can inspect the Schedule or start the first Run from the header."
                        : "This Task is not running and has no execution history. Add a Schedule or start the first Run from the header."}
            </p>
          </div>
        )}
        {task.origin_kind === "teammate_parallel" && (
          <ParallelPatchReview
            key={JSON.stringify([
              task.id,
              detailRun?.id,
              detailRun?.status,
              task.parallel_base_commit,
              allowParallelPatch,
            ])}
            task={task}
            run={detailRun}
            peer={parallelPeer}
            allowPatch={allowParallelPatch}
            onOpenPeer={onOpenParallelPeer}
          />
        )}
        {detailRun && (
          <TeammateReport
            key={detailRun.id}
            task={task}
            run={detailRun}
            artifacts={loadedArtifacts}
            headingRef={reportRef}
            target={reportTarget}
          />
        )}
        {run && (
          <div
            style={{
              padding: "12px 16px",
              borderBottom: "1px solid var(--border)",
              background: "var(--bg1)",
            }}
          >
            <div className="kicker" style={{ marginBottom: 8 }}>
              Run overview
            </div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 10,
                alignItems: "center",
                marginBottom: 10,
              }}
            >
              {run.schedule_id && (
                <span
                  className="badge badge-muted"
                  title={
                    run.scheduled_for
                      ? `Scheduled for ${formatScheduleDateTime(
                          run.scheduled_for,
                          scheduledRunTimezone,
                        )}`
                      : "Started by a Task Schedule"
                  }
                  style={{ fontFamily: "var(--font-mono)", fontSize: 9 }}
                >
                  Scheduled
                  {run.scheduled_for
                    ? ` · ${formatScheduleDateTime(run.scheduled_for, scheduledRunTimezone)}`
                    : ""}
                </span>
              )}
              {(routeProviderLabel || run.model) && (
                <div style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                  <BrandAvatar
                    brand={routeBrand || routeProviderLabel}
                    fallback={routeProviderLabel || run.model}
                    size={22}
                  />
                  {routeProviderLabel && (
                    <span style={{ fontSize: 12, fontWeight: 500, color: "var(--t0)" }}>
                      {routeProviderLabel}
                    </span>
                  )}
                  {run.model && (
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 11,
                        color: "var(--t2)",
                        maxWidth: 260,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {run.model}
                    </span>
                  )}
                </div>
              )}
              <div
                style={{ display: "inline-flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
              >
                <Badge {...taskBadgeProps(run.status, run.last_error)} />
                {run.provider_kind && (
                  <Badge
                    status={run.provider_kind === "local" ? "healthy" : "disabled"}
                    label={run.provider_kind}
                  />
                )}
                {run.otel_status_message && run.status === "failed" && (
                  <Badge status="error" label={run.otel_status_message} />
                )}
                {reportTarget && detailRun && (
                  <TeammateMessageSender
                    key={JSON.stringify([
                      task.id,
                      detailRun.id,
                      task.teammate?.membership_revision,
                    ])}
                    task={task}
                    run={detailRun}
                    projectID={reportTarget.project.id}
                    onOpenReview={onOpenReview}
                  />
                )}
              </div>
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
                gap: "8px 14px",
              }}
            >
              {(
                [
                  ["Model", run.model || "—"],
                  ["Duration", formatDurationRange(run.started_at, run.finished_at) || "—"],
                  ...(task.workspace_skills?.length
                    ? [
                        [
                          "Workspace skills",
                          task.workspace_skills
                            .map((skill) => `${skill.name} · ${skill.sha256.slice(0, 8)}`)
                            .join(", "),
                        ],
                      ]
                    : []),
                  ...(run.orchestrator === "agent_loop" || task.execution_kind === "agent_loop"
                    ? [["Model calls", String(run.model_call_count)]]
                    : []),
                  ...(isQAV0Workflow
                    ? [["Workflow", "QA · report only"]]
                    : task.agent_preset_id
                      ? [
                          ["Work policy", task.agent_preset_id],
                          ...(task.agent_preset_tools_enabled !== undefined
                            ? [["Tools", task.agent_preset_tools_enabled ? "Enabled" : "Disabled"]]
                            : []),
                          ...(task.agent_preset_approval_policy
                            ? [
                                [
                                  "Approvals",
                                  agentPresetApprovalPolicyDescription(
                                    task.agent_preset_approval_policy,
                                  ),
                                ],
                              ]
                            : []),
                          ...(task.agent_preset_browser_allowed !== undefined
                            ? [
                                [
                                  "Browser evidence",
                                  task.agent_preset_browser_allowed
                                    ? task.agent_preset_approval_policy === "block"
                                      ? `Configured static evidence · blocked by frozen approval policy · ${(task.agent_preset_browser_allowed_origins ?? []).join(", ") || "no origin snapshot"}`
                                      : `Configured static evidence · approval-gated when the local browser runtime is ready · ${(task.agent_preset_browser_allowed_origins ?? []).join(", ") || "no origin snapshot"}`
                                    : "Disabled",
                                ],
                              ]
                            : []),
                          ...(task.agent_preset_browser_interactions_allowed !== undefined
                            ? [
                                [
                                  "Browser interaction",
                                  task.agent_preset_browser_interactions_allowed
                                    ? task.agent_preset_approval_policy === "block"
                                      ? `Configured flow access · blocked by frozen approval policy · ${(task.agent_preset_browser_allowed_origins ?? []).join(", ") || "no origin snapshot"}`
                                      : `Configured flow access · approval-gated when the local browser runtime is ready · up to six exact accessible-role/name click or wait actions · ${(task.agent_preset_browser_allowed_origins ?? []).join(", ") || "no origin snapshot"}`
                                    : "Disabled",
                                ],
                              ]
                            : []),
                          ["File access", task.sandbox_read_only ? "Read-only" : "Writes allowed"],
                          [
                            "Browser text entry",
                            task.agent_preset_browser_interactions_allowed &&
                            task.agent_preset_browser_text_entry_allowed
                              ? "Non-secret text only · exact text approved per flow"
                              : "Disabled",
                          ],
                          ["Network", task.sandbox_network ? "Network enabled" : "Network blocked"],
                        ]
                      : []),
                  [
                    "Run ID",
                    run.id ? <CopyableID key={`run-${run.id}`} text={run.id} compact /> : "—",
                  ],
                  // Request ID becomes a clickable trace link when both
                  // the run carries a request_id and the parent wired an
                  // onOpenTrace callback. Otherwise it's plain text — same
                  // shape as the other cells.
                  [
                    "Request ID",
                    run.request_id && onOpenTrace ? (
                      <button
                        key={`request-${run.request_id}`}
                        type="button"
                        onClick={() => onOpenTrace(run.request_id!)}
                        title={`Open trace for ${run.request_id}`}
                        style={{
                          background: "none",
                          border: "none",
                          padding: 0,
                          cursor: "pointer",
                          fontFamily: "var(--font-mono)",
                          fontSize: 12,
                          color: "var(--teal)",
                          textAlign: "left",
                          wordBreak: "break-word",
                        }}
                      >
                        {run.request_id}
                      </button>
                    ) : (
                      run.request_id || "—"
                    ),
                  ],
                  ["Trace ID", run.trace_id || "—"],
                  runOutcome
                    ? [
                        runOutcome.label,
                        <>
                          <span>{runOutcome.value}</span>
                          {runOutcome.detail && (
                            <span
                              style={{
                                display: "block",
                                marginTop: 4,
                                color: "var(--t2)",
                                fontFamily: "var(--font-ui)",
                                fontSize: 11,
                                lineHeight: 1.45,
                              }}
                            >
                              {runOutcome.detail}
                            </span>
                          )}
                        </>,
                        runOutcome.tone,
                      ]
                    : ["Last error", "—", "muted"],
                ] as Array<[string, ReactNode, "muted" | "error" | "warning" | undefined]>
              ).map(([label, value, tone]) => (
                <div key={label}>
                  <div className="kicker" style={{ marginBottom: 3 }}>
                    {label}
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color:
                        tone === "muted"
                          ? "var(--t3)"
                          : tone === "error"
                            ? "var(--red)"
                            : tone === "warning"
                              ? "var(--amber)"
                              : "var(--t1)",
                      fontFamily: "var(--font-mono)",
                      wordBreak: "break-word",
                    }}
                  >
                    {value}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {detailRun && !effectiveWorkflowMode && (
          <RunSummary
            run={detailRun}
            steps={steps}
            artifacts={artifacts}
            onInspect={(step) => {
              setExpandedStepID(hasStepDetail(step) ? step.id : "");
              const target = stepButtons.current.get(step.id);
              target?.focus();
              target?.scrollIntoView?.({ block: "center" });
            }}
          />
        )}
        {visibleEvents.length > 0 && (
          <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)" }}>
            <div className="kicker" style={{ marginBottom: 8 }}>
              Run timeline
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {visibleEvents
                .slice()
                .sort((left, right) => left.sequence - right.sequence)
                .map((event) => {
                  const meta = describeRunEventRecord(event);
                  return (
                    <div
                      key={event.event_id || `${event.sequence}-${event.type}`}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "64px minmax(116px, auto) minmax(0, 1fr)",
                        gap: 10,
                        alignItems: "start",
                      }}
                    >
                      <div
                        style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--t3)" }}
                      >
                        #{event.sequence}
                      </div>
                      <div
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: 11,
                          color: "var(--t2)",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {event.occurred_at ? formatLocaleTime(event.occurred_at) : "streamed"}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <span style={{ minWidth: 0 }} title={meta.label}>
                          <Badge status={meta.tone} label={meta.label} />
                        </span>
                        {(() => {
                          const note = describeRunEventNote(event);
                          return note ? (
                            <div
                              style={{
                                fontSize: 11,
                                color: "var(--t2)",
                                marginTop: 2,
                                wordBreak: "break-word",
                              }}
                            >
                              {note}
                            </div>
                          ) : null;
                        })()}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {activity.length > 0 && <RuntimeActivity activity={activity} />}

        {/* Cost-ceiling banner: shown only when this run failed
            specifically because of the per-task budget. Lets the
            operator raise the ceiling and resume in one click rather
            than calling two endpoints. */}
        {!blockNewRun &&
          run?.status === "failed" &&
          run.otel_status_message === "cost_ceiling_exceeded" && (
            <CostCeilingBanner
              run={run}
              task={task}
              busy={busyAction !== ""}
              onResumeRaisingCeiling={onResumeRaisingCeiling}
            />
          )}

        {steps.length > 0 && (
          <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)" }}>
            <div className="kicker" style={{ marginBottom: 8 }}>
              Steps
            </div>
            <div style={{ display: "flex", flexDirection: "column" }}>
              {steps.map((step, i) => {
                const expanded = expandedStepID === step.id;
                const hasDetail = hasStepDetail(step);
                return (
                  <div key={step.id} style={{ display: "flex", flexDirection: "column" }}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      ref={(node) => {
                        if (node) stepButtons.current.set(step.id, node);
                        else stepButtons.current.delete(step.id);
                      }}
                      aria-label={`Step ${step.title || step.kind || step.tool_name || "step"}`}
                      onClick={() => hasDetail && setExpandedStepID(expanded ? "" : step.id)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        padding: "5px 0",
                        position: "relative",
                        background: "transparent",
                        border: "none",
                        textAlign: "left",
                        cursor: hasDetail ? "pointer" : "default",
                        color: "inherit",
                      }}
                    >
                      {i < steps.length - 1 && (
                        <div
                          style={{
                            position: "absolute",
                            left: 6,
                            top: "50%",
                            width: 1,
                            height: "100%",
                            background: "var(--border)",
                            zIndex: 0,
                          }}
                        />
                      )}
                      <div
                        style={{
                          width: 13,
                          height: 13,
                          borderRadius: "50%",
                          background: stepColor(step.status, step.result),
                          flexShrink: 0,
                          zIndex: 1,
                          boxShadow:
                            step.status === "running"
                              ? `0 0 8px ${stepColor(step.status, step.result)}`
                              : "none",
                        }}
                      />
                      <StepRowTitle step={step} />
                      {step.exit_code !== undefined &&
                        step.exit_code !== 0 &&
                        step.status !== "running" && (
                          <span
                            style={{
                              fontFamily: "var(--font-mono)",
                              fontSize: 10,
                              color: "var(--red)",
                            }}
                          >
                            exit {step.exit_code}
                          </span>
                        )}
                      {step.started_at && step.status === "completed" && (
                        <span
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontSize: 10,
                            color: "var(--t3)",
                          }}
                        >
                          {formatLocaleTime(step.started_at)}
                        </span>
                      )}
                      {step.status === "running" && (
                        <span
                          className="badge badge-teal"
                          style={{ fontSize: 10, animation: "pulse 1.5s infinite" }}
                        >
                          running
                        </span>
                      )}
                      {step.status === "awaiting_approval" && (
                        <span className="badge badge-amber" style={{ fontSize: 10 }}>
                          awaiting
                        </span>
                      )}
                      {step.result === "denied" && (
                        <span className="badge badge-amber" style={{ fontSize: 10 }}>
                          denied
                        </span>
                      )}
                      {step.status === "failed" && step.error && (
                        <span
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontSize: 10,
                            color: "var(--red)",
                            maxWidth: 120,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                          title={step.error}
                        >
                          {step.error}
                        </span>
                      )}
                      {hasDetail && (
                        <span
                          style={{
                            display: "inline-flex",
                            color: "var(--t3)",
                            transform: expanded ? "rotate(180deg)" : undefined,
                            transition: "transform 0.1s",
                          }}
                        >
                          <Icon d={Icons.chevD} size={11} />
                        </span>
                      )}
                    </button>
                    {expanded && <StepDetail step={step} />}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {conversationArtifact?.content_text && (
          <AgentConversationView
            raw={conversationArtifact.content_text}
            // Only show the per-model-call retry control once the run is
            // terminal — retrying mid-flight would race the running
            // worker. The button is also disabled while another
            // action is in flight (e.g. cancel) to avoid stacking.
            canRetryFromModelCall={!blockNewRun && runIsTerminal && run.model_call_count > 0}
            busy={busyAction !== ""}
            onRetryFromModelCall={onRetryFromModelCall}
            runModelCallCount={run?.model_call_count ?? 0}
            runActive={!!run && !runIsTerminal}
            // Pass model-kind steps so each assistant bubble can show
            // the LLM cost for its Run-local model call.
            steps={steps}
            // Stream-pushed per-model-call costs are a fallback when the
            // model-step output_summary path doesn't carry the cost
            // (older runs, or step writes that completed before the
            // cost was attached). Same key (model-call number).
            streamModelCallCosts={streamModelCallCosts}
          />
        )}

        {isQAV0Workflow && (
          <QAWorkflowReportPanel
            reportArtifact={workflowReportArtifact}
            manifestArtifact={workflowManifestArtifact}
            report={qaWorkflowReport}
          />
        )}

        {browserEvidenceArtifacts.map((artifact) => (
          <details
            key={artifact.id}
            style={{
              margin: "0 16px 12px",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              background: "var(--bg1)",
            }}
          >
            <summary
              style={{
                cursor: "pointer",
                padding: "10px 12px",
                fontFamily: "var(--font-mono)",
                fontSize: 12,
                color: "var(--teal)",
              }}
            >
              {artifact.name ||
                (artifact.kind === "browser_flow_evidence"
                  ? "Browser flow evidence"
                  : "Browser evidence")}
              <span style={{ color: "var(--t3)", marginLeft: 8 }}>
                {artifact.kind === "browser_flow_evidence"
                  ? "untrusted interaction evidence"
                  : "untrusted static evidence"}
              </span>
            </summary>
            <div style={{ borderTop: "1px solid var(--border)", padding: "10px 12px" }}>
              <BrowserEvidenceBody artifact={artifact} />
            </div>
          </details>
        ))}

        <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 180 }}>
          <div
            style={{
              padding: "8px 16px",
              borderBottom: "1px solid var(--border)",
              display: "flex",
              alignItems: "center",
              gap: 8,
              background: "var(--bg1)",
            }}
          >
            <Icon d={Icons.terminal} size={13} />
            <span style={{ fontSize: 11, color: "var(--t2)", fontFamily: "var(--font-mono)" }}>
              run output
            </span>
            {stdoutArtifact && (
              <span style={{ fontSize: 10, color: "var(--t3)", fontFamily: "var(--font-mono)" }}>
                stdout{stdoutArtifact.size_bytes ? ` ${stdoutArtifact.size_bytes}b` : ""}
              </span>
            )}
            {streamStatus && (
              <span
                aria-live={streamState === "error" ? "assertive" : "polite"}
                role={streamState === "error" ? "alert" : "status"}
                style={{
                  alignItems: "center",
                  color: streamState === "error" ? "var(--red)" : "var(--t2)",
                  display: "inline-flex",
                  fontFamily: "var(--font-mono)",
                  fontSize: 10,
                  gap: 5,
                }}
              >
                <Dot color={streamStatus.color} pulse={streamStatus.pulse} />
                {streamStatus.label}
              </span>
            )}
            {stderrArtifact && (
              <span
                style={{
                  fontSize: 10,
                  color: artifactHasBytes(stderrArtifact) ? "var(--red)" : "var(--t3)",
                  fontFamily: "var(--font-mono)",
                  marginLeft: "auto",
                }}
              >
                stderr {artifactHasBytes(stderrArtifact) ? "available" : "empty"}
              </span>
            )}
          </div>
          <div
            ref={termRef}
            style={{
              flex: 1,
              overflowY: "auto",
              padding: "10px 16px",
              background: "var(--bg0)",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              lineHeight: 1.8,
            }}
          >
            {stdoutArtifact?.content_text ? (
              stdoutArtifact.content_text.split("\n").map((line, i) => (
                <div key={i} style={{ color: "var(--t1)" }}>
                  {line || " "}
                </div>
              ))
            ) : (
              <div style={{ color: "var(--t3)" }}>
                {run?.status === "queued"
                  ? "Waiting in queue…"
                  : run?.status === "running"
                    ? "Running…"
                    : run?.status === "awaiting_approval"
                      ? "Awaiting approval…"
                      : "No output."}
              </div>
            )}
            {stderrArtifact?.content_text && (
              <>
                <div
                  style={{
                    color: "var(--t3)",
                    marginTop: 8,
                    borderTop: "1px solid var(--border)",
                    paddingTop: 8,
                  }}
                >
                  — stderr —
                </div>
                {stderrArtifact.content_text.split("\n").map((line, i) => (
                  <div key={i} style={{ color: "var(--red)" }}>
                    {line || " "}
                  </div>
                ))}
              </>
            )}
            {task.status === "running" && (
              <div style={{ color: "var(--teal)", animation: "blink 0.8s step-end infinite" }}>
                █
              </div>
            )}
          </div>
        </div>

        {/* Bottom artifacts strip — excludes stdout/stderr (rendered
            in the terminal pane above) and agent_conversation
            (rendered as the chat-bubble timeline). */}
        {visibleArtifacts.length > 0 && (
          <div
            style={{
              padding: "10px 16px",
              borderTop: "1px solid var(--border)",
              display: "flex",
              flexWrap: "wrap",
              gap: 6,
              background: "var(--bg1)",
            }}
          >
            <span className="kicker" style={{ alignSelf: "center", marginRight: 4 }}>
              artifacts
            </span>
            {visibleArtifacts.map((a) => (
              <div
                key={a.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  background: "var(--bg3)",
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-sm)",
                  padding: "3px 8px",
                }}
              >
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--t0)" }}>
                  {a.name || a.kind}
                </span>
                {a.kind === "patch" && a.status && (
                  <Badge
                    status={
                      a.status === "proposed" ? "warn" : a.status === "applied" ? "ok" : "disabled"
                    }
                    label={a.status}
                  />
                )}
                {a.size_bytes != null && a.size_bytes > 0 && (
                  <span
                    style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--green)" }}
                  >
                    {a.size_bytes}b
                  </span>
                )}
                {a.kind === "patch" && (
                  <button className="btn btn-ghost btn-sm" onClick={() => setPreviewPatchID(a.id)}>
                    Preview
                  </button>
                )}
                {a.kind === "patch" && a.status === "proposed" && (
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={busyAction !== ""}
                    onClick={() => onApplyPatch(a.id)}
                  >
                    Apply
                  </button>
                )}
                {a.kind === "patch" && a.status === "applied" && (
                  <button
                    className="btn btn-ghost btn-sm"
                    disabled={busyAction !== ""}
                    onClick={() => onRevertPatch(a.id)}
                  >
                    Revert
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {previewPatch && (
        <Modal
          title="Patch preview"
          width={760}
          onClose={() => setPreviewPatchID("")}
          footer={
            <>
              <button className="btn btn-ghost" onClick={() => setPreviewPatchID("")}>
                Close
              </button>
              {previewPatch.status === "proposed" && (
                <button
                  className="btn btn-primary"
                  disabled={busyAction !== ""}
                  onClick={() => onApplyPatch(previewPatch.id)}
                >
                  Apply patch
                </button>
              )}
              {previewPatch.status === "applied" && (
                <button
                  className="btn btn-ghost"
                  disabled={busyAction !== ""}
                  onClick={() => onRevertPatch(previewPatch.id)}
                >
                  Revert patch
                </button>
              )}
            </>
          }
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <Badge
                status={
                  previewPatch.status === "proposed"
                    ? "warn"
                    : previewPatch.status === "applied"
                      ? "ok"
                      : "disabled"
                }
                label={previewPatch.status || "patch"}
              />
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 12,
                  color: "var(--t0)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {previewPatch.path || previewPatch.name || previewPatch.id}
              </span>
            </div>
            <PatchDiffPreview
              diff={previewPatch.content_text || "No diff content captured for this patch."}
            />
          </div>
        </Modal>
      )}
    </EntityDetailPane>
  );
}

function agentPresetApprovalPolicyDescription(policy: string): string {
  switch (policy) {
    case "require":
      return "Every otherwise-permitted tool call requires approval";
    case "block":
      return "Mid-loop calls that would require approval are blocked; pre-execution gates are unchanged";
    case "allow":
      return "Preset adds no gate; runtime and tool-source policies still apply";
    case "inherit":
      return "Runtime and tool-source policies apply";
    default:
      return `Unknown frozen policy (${policy}); runtime fails safely to approval`;
  }
}

function PatchDiffPreview({ diff }: { diff: string }) {
  return (
    <div data-testid="patch-diff-preview">
      <DiffViewer diff={diff} />
    </div>
  );
}

// StepRowTitle renders the headline label for one row in the steps
// timeline. For built-in tools and non-tool steps (model thinking,
// approvals, etc.) we keep the existing "title or kind" fallback —
// changing it would churn every other surface. For MCP tool calls we
// swap in a small "MCP" badge plus a parsed "server · tool" label so
// the operator can scan the timeline and immediately distinguish
// external-server calls from built-ins. The raw namespaced name
// remains available via the row's title attribute for accessibility
// and copy-paste.
function StepRowTitle({ step }: { step: TaskStepRecord }) {
  const baseStyle = {
    fontSize: 12,
    color: step.status === "queued" || !step.status ? "var(--t3)" : "var(--t0)",
    flex: 1,
  } as const;
  const mcp = splitNamespacedToolName(step.tool_name);
  const terminalToolTitle = agentTerminalToolTitle(step.tool_name);
  const terminalOperation = agentTerminalToolOperation(step.tool_name);
  if (terminalToolTitle && terminalOperation) {
    return (
      <span
        style={{ ...baseStyle, display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}
        title={step.tool_name}
      >
        <span
          className="badge badge-muted"
          aria-label="Terminal tool call"
          style={{ fontSize: 9, fontFamily: "var(--font-mono)", padding: "1px 5px", flexShrink: 0 }}
        >
          TERM
        </span>
        <span
          style={{
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          <span style={{ color: "var(--t2)" }}>terminal</span>
          <span style={{ color: "var(--t3)", margin: "0 4px" }}>·</span>
          <span style={{ color: "var(--t0)", fontFamily: "var(--font-mono)" }}>
            {terminalOperation}
          </span>
        </span>
      </span>
    );
  }
  if (mcp) {
    return (
      <span
        style={{ ...baseStyle, display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}
        title={step.tool_name}
      >
        <span
          className="badge badge-muted"
          aria-label="MCP tool call"
          style={{ fontSize: 9, fontFamily: "var(--font-mono)", padding: "1px 5px", flexShrink: 0 }}
        >
          MCP
        </span>
        <span
          style={{
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          <span style={{ color: "var(--t2)" }}>{mcp.server}</span>
          <span style={{ color: "var(--t3)", margin: "0 4px" }}>·</span>
          <span style={{ color: "var(--t0)", fontFamily: "var(--font-mono)" }}>{mcp.tool}</span>
        </span>
      </span>
    );
  }
  return <span style={baseStyle}>{step.title || step.kind || step.tool_name || "step"}</span>;
}

function RuntimeActivity({ activity }: { activity: TaskActivityRecord[] }) {
  const visibleActivity = useMemo(
    () =>
      activity.filter(
        (item) => !(item.type === "artifact" && (item.kind ?? "").trim() === "agent_conversation"),
      ),
    [activity],
  );
  const activityByID = new Map(visibleActivity.map((item) => [item.id, item]));
  const outputArtifacts = useMemo(
    () => buildOutputActivityIndex(visibleActivity),
    [visibleActivity],
  );
  const rows = visibleActivity.map(taskActivityToTranscriptActivity);
  return (
    <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)" }}>
      <div className="kicker" style={{ marginBottom: 8 }}>
        Runtime activity
      </div>
      <TranscriptActivityTimeline
        activities={rows}
        defaultOpen
        renderAdvancedActivity={(item) =>
          item.id ? (
            <TaskActivityAdvancedDetails
              activity={activityByID.get(item.id)}
              outputArtifacts={outputArtifacts}
            />
          ) : null
        }
      />
    </div>
  );
}

function TaskActivityAdvancedDetails({
  activity,
  outputArtifacts,
}: {
  activity?: TaskActivityRecord;
  outputArtifacts: OutputActivityIndex;
}) {
  if (!activity) return null;
  const rows = taskActivityAdvancedRows(activity);
  const diagnostics = failedToolOutputArtifacts(activity, outputArtifacts);
  const isFailedTool = activity.type === "tool_call" && activity.status === "failed";
  const isOutputArtifact = activity.type === "artifact" && isOutputArtifactActivity(activity);
  if (rows.length === 0 && diagnostics.length === 0 && !isFailedTool && !isOutputArtifact)
    return null;

  return (
    <div style={{ display: "grid", gap: 5 }}>
      {isOutputArtifact && <TaskActivityOutputPreview artifact={activity} />}
      {isFailedTool && (
        <TaskActivityFailureDiagnostics activity={activity} artifacts={diagnostics} />
      )}
      {rows.length > 0 && !isOutputArtifact && (
        <details open={!isFailedTool}>
          <summary
            style={{
              cursor: "pointer",
              fontFamily: "var(--font-mono)",
              fontSize: 10,
              color: "var(--t3)",
            }}
          >
            Raw metadata
          </summary>
          <div style={{ display: "grid", gap: 5, marginTop: 6 }}>
            {rows.map((row) => (
              <div
                key={row.label}
                style={{
                  display: "grid",
                  gridTemplateColumns: "92px minmax(0, 1fr)",
                  gap: 8,
                  alignItems: "baseline",
                }}
              >
                <span style={{ color: "var(--t3)", fontFamily: "var(--font-mono)", fontSize: 10 }}>
                  {row.label}
                </span>
                <span
                  style={{
                    color: "var(--t1)",
                    fontFamily: "var(--font-mono)",
                    fontSize: 10,
                    overflowWrap: "anywhere",
                    whiteSpace: row.multiline ? "pre-wrap" : "normal",
                  }}
                >
                  {row.value}
                </span>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function TaskActivityFailureDiagnostics({
  activity,
  artifacts,
}: {
  activity: TaskActivityRecord;
  artifacts: TaskActivityRecord[];
}) {
  const command = summaryString(activity, "command");
  const exitCode = summaryNumber(activity, "exit_code");
  const stdoutBytes = summaryNumber(activity, "stdout_bytes");
  const stderrBytes = summaryNumber(activity, "stderr_bytes");
  const hasStdout = artifacts.some((artifact) => outputActivityStream(artifact) === "stdout");
  const hasStderr = artifacts.some((artifact) => outputActivityStream(artifact) === "stderr");
  const facts = [
    command ? { label: "command", value: command } : null,
    exitCode !== undefined ? { label: "exit", value: String(exitCode) } : null,
    stdoutBytes !== undefined ? { label: "stdout", value: `${stdoutBytes}b` } : null,
    stderrBytes !== undefined ? { label: "stderr", value: `${stderrBytes}b` } : null,
  ].filter((item): item is { label: string; value: string } => Boolean(item));

  return (
    <div style={{ display: "grid", gap: 7 }}>
      <div style={{ color: "var(--t2)", fontSize: 11, lineHeight: 1.5 }}>
        This tool failed. The summary below shows what Hecate captured for the tool call; full
        streams remain in run output when artifacts exist.
      </div>
      {facts.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 6,
          }}
        >
          {facts.map((fact) => (
            <span
              key={fact.label}
              style={{
                border: "1px solid var(--border)",
                borderRadius: 999,
                color: "var(--t2)",
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                padding: "3px 7px",
              }}
            >
              <span style={{ color: "var(--t3)" }}>{fact.label}</span>{" "}
              <span
                style={{
                  color: fact.label === "exit" && fact.value !== "0" ? "var(--red)" : "var(--t1)",
                }}
              >
                {fact.value}
              </span>
            </span>
          ))}
        </div>
      )}
      <div style={{ display: "grid", gap: 7 }}>
        {artifacts.length > 0 ? (
          artifacts.map((artifact) => (
            <TaskActivityOutputPreview
              key={artifact.artifact_id || artifact.id}
              artifact={artifact}
            />
          ))
        ) : (
          <TaskActivityMissingOutput message="No stdout or stderr artifacts were captured for this tool." />
        )}
        {!hasStdout && artifacts.length > 0 && (
          <TaskActivityMissingOutput message="stdout artifact was not captured for this tool." />
        )}
        {!hasStderr && artifacts.length > 0 && (
          <TaskActivityMissingOutput message="stderr artifact was not captured for this tool." />
        )}
      </div>
    </div>
  );
}

function TaskActivityMissingOutput({ message }: { message: string }) {
  return (
    <div
      style={{
        border: "1px dashed var(--border)",
        borderRadius: "var(--radius-sm)",
        color: "var(--t3)",
        fontSize: 11,
        padding: "7px",
      }}
    >
      {message}
    </div>
  );
}

function TaskActivityOutputPreview({ artifact }: { artifact: TaskActivityRecord }) {
  const stream = outputActivityStream(artifact);
  const isStderr = stream === "stderr";
  const preview = taskActivityArtifactPreview(artifact);
  const size = taskActivityArtifactSize(artifact);
  const sizeLabel = size === undefined ? "unknown size" : size === 0 ? "empty" : `${size}b`;
  const emptyMessage =
    size === undefined
      ? "Preview unavailable in this snapshot."
      : size === 0
        ? "No bytes captured for this stream."
        : "Preview unavailable in this snapshot.";
  return (
    <div
      style={{
        border: `1px solid ${isStderr ? "rgba(239, 95, 95, 0.28)" : "var(--border)"}`,
        borderRadius: "var(--radius-sm)",
        background: "var(--bg0)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          alignItems: "center",
          borderBottom: "1px solid var(--border)",
          display: "flex",
          gap: 8,
          padding: "4px 7px",
        }}
      >
        <span
          style={{
            color: isStderr ? "var(--red)" : "var(--t1)",
            fontFamily: "var(--font-mono)",
            fontSize: 10,
          }}
        >
          {artifact.title || stream}
        </span>
        <span style={{ color: "var(--t3)", fontFamily: "var(--font-mono)", fontSize: 10 }}>
          {sizeLabel}
        </span>
      </div>
      {preview ? (
        <pre
          style={{
            color: isStderr ? "var(--red)" : "var(--t1)",
            fontFamily: "var(--font-mono)",
            fontSize: 10,
            lineHeight: 1.55,
            margin: 0,
            maxHeight: 130,
            overflow: "auto",
            padding: "7px",
            whiteSpace: "pre-wrap",
          }}
        >
          {preview}
        </pre>
      ) : (
        <div style={{ color: "var(--t3)", fontSize: 11, padding: "7px" }}>{emptyMessage}</div>
      )}
    </div>
  );
}

function TerminalStepSummary({ step }: { step: TaskStepRecord }) {
  const input = step.input ?? {};
  const output = step.output_summary ?? {};
  const command = terminalCommandPreview(input);
  const cwd = stringField(input, "working_directory");
  const terminalID = stringField(output, "terminal_id") || stringField(input, "terminal_id");
  const inputChars = numberField(input, "input_chars");
  const timeoutMS = numberField(input, "timeout_ms");
  const outputBytes = numberField(output, "output_bytes");
  const error = stringField(output, "error");
  const state = terminalStateLabel(output);
  const facts = [
    terminalID ? { label: "terminal", value: terminalID } : null,
    cwd ? { label: "cwd", value: cwd } : null,
    inputChars !== undefined ? { label: "stdin", value: `${inputChars} chars` } : null,
    timeoutMS !== undefined ? { label: "timeout", value: `${timeoutMS}ms` } : null,
    state ? { label: "state", value: state, tone: stateTone(state) } : null,
    outputBytes !== undefined ? { label: "output", value: formatTerminalBytes(outputBytes) } : null,
    boolField(output, "truncated") ? { label: "truncated", value: "yes" } : null,
  ].filter((item): item is { label: string; value: string; tone?: "green" | "red" | "amber" } =>
    Boolean(item),
  );

  return (
    <div
      aria-label="Terminal tool details"
      style={{
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        background: "var(--bg0)",
        padding: "7px 8px",
        display: "grid",
        gap: 7,
      }}
    >
      {command && (
        <div
          style={{
            display: "grid",
            gap: 3,
          }}
        >
          <span style={{ color: "var(--t3)", fontFamily: "var(--font-mono)", fontSize: 10 }}>
            command
          </span>
          <code
            style={{
              color: "var(--t1)",
              fontFamily: "var(--font-mono)",
              fontSize: 11,
              overflowWrap: "anywhere",
              whiteSpace: "pre-wrap",
            }}
          >
            {command}
          </code>
        </div>
      )}
      {facts.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {facts.map((fact) => (
            <span
              key={fact.label}
              style={{
                border: "1px solid var(--border)",
                borderRadius: 999,
                color: "var(--t2)",
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                padding: "3px 7px",
              }}
            >
              <span style={{ color: "var(--t3)" }}>{fact.label}</span>{" "}
              <span style={{ color: terminalFactValueColor(fact.tone) }}>{fact.value}</span>
            </span>
          ))}
        </div>
      )}
      {error && (
        <pre
          style={{
            margin: 0,
            padding: "6px 8px",
            fontSize: 11,
            fontFamily: "var(--font-mono)",
            color: "var(--red)",
            background: "var(--bg2)",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-sm)",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {error}
        </pre>
      )}
    </div>
  );
}

function terminalCommandPreview(input: Record<string, unknown>): string {
  const command = stringField(input, "command");
  const args = stringArrayField(input, "args");
  const parts = [command, ...args].filter(Boolean);
  if (parts.length === 0) return "";
  return parts.map(quoteTerminalCommandPart).join(" ");
}

function quoteTerminalCommandPart(value: string): string {
  if (!/[\s"'\\$`]/.test(value)) return value;
  return JSON.stringify(value);
}

function terminalStateLabel(output: Record<string, unknown>): string {
  if (boolField(output, "timeout")) return "timed out";
  const running = booleanField(output, "running");
  if (running === true) return "running";
  const exitCode = numberField(output, "exit_code");
  if (exitCode !== undefined) return `exit ${exitCode}`;
  if (running === false) return "closed";
  return "";
}

function stateTone(state: string): "green" | "red" | "amber" | undefined {
  if (state === "running") return "amber";
  if (state === "timed out") return "amber";
  if (state === "exit 0" || state === "closed") return "green";
  if (state.startsWith("exit ")) return "red";
  return undefined;
}

function terminalFactValueColor(tone?: "green" | "red" | "amber"): string {
  switch (tone) {
    case "green":
      return "var(--green)";
    case "red":
      return "var(--red)";
    case "amber":
      return "var(--amber)";
    default:
      return "var(--t1)";
  }
}

function formatTerminalBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}b`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)}kb`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}mb`;
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value.trim() : "";
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function booleanField(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}

function boolField(record: Record<string, unknown>, key: string): boolean {
  return booleanField(record, key) === true;
}

function stringArrayField(record: Record<string, unknown>, key: string): string[] {
  const value = record[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function StepDetail({ step }: { step: TaskStepRecord }) {
  const duration = formatDurationRange(step.started_at, step.finished_at);
  const mcp = splitNamespacedToolName(step.tool_name);
  const isTerminalTool = isAgentTerminalToolName(step.tool_name);
  return (
    <div
      style={{
        margin: "4px 0 8px 24px",
        padding: "10px 12px",
        background: "var(--bg2)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 12,
          fontSize: 10,
          fontFamily: "var(--font-mono)",
          color: "var(--t3)",
        }}
      >
        {/* Tool identity. MCP tool calls carry a `mcp__<server>__<tool>`
            namespaced name; we break it out here so the operator
            sees transport/server/tool as separate facts rather than
            one long opaque token. Built-in tools fall through to
            the existing single-line rendering. */}
        {step.tool_name && mcp && (
          <>
            <span>
              transport: <span style={{ color: "var(--t1)" }}>MCP</span>
            </span>
            <span>
              server: <span style={{ color: "var(--t1)" }}>{mcp.server}</span>
            </span>
            <span>
              tool: <span style={{ color: "var(--t1)" }}>{mcp.tool}</span>
            </span>
          </>
        )}
        {step.tool_name && !mcp && (
          <span>
            tool: <span style={{ color: "var(--t1)" }}>{step.tool_name}</span>
          </span>
        )}
        {step.phase && (
          <span>
            phase: <span style={{ color: "var(--t1)" }}>{step.phase}</span>
          </span>
        )}
        {step.error_kind && (
          <span>
            error kind: <span style={{ color: "var(--t1)" }}>{step.error_kind}</span>
          </span>
        )}
        {step.exit_code !== undefined && (
          <span>
            exit:{" "}
            <span style={{ color: step.exit_code === 0 ? "var(--green)" : "var(--red)" }}>
              {step.exit_code}
            </span>
          </span>
        )}
        {duration && (
          <span>
            took: <span style={{ color: "var(--t1)" }}>{duration}</span>
          </span>
        )}
        {step.started_at && (
          <span>
            started:{" "}
            <span style={{ color: "var(--t1)" }}>{formatLocaleDateTime(step.started_at)}</span>
          </span>
        )}
        {step.trace_id && (
          <span>
            trace: <span style={{ color: "var(--t1)" }}>{step.trace_id}</span>
          </span>
        )}
      </div>
      {isTerminalTool && <TerminalStepSummary step={step} />}
      {/* Hint pointing operators to the conversation viewer where
          the upstream server's full text result is rendered. The
          step's output_summary captures only is_error + text_size
          (the dispatcher trims to keep step rows small in the
          store); the full text lives as a tool-role message in the
          agent_conversation artifact, which the bottom timeline
          already shows as a chat bubble. */}
      {mcp && (
        <div style={{ fontSize: 10, fontFamily: "var(--font-mono)", color: "var(--t3)" }}>
          Full upstream result rendered in the Run model context below.
        </div>
      )}
      {step.error && (
        <div>
          <div className="kicker" style={{ marginBottom: 4 }}>
            Error
          </div>
          <pre
            style={{
              margin: 0,
              padding: "6px 8px",
              fontSize: 11,
              fontFamily: "var(--font-mono)",
              color: "var(--red)",
              background: "var(--bg0)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {step.error}
          </pre>
        </div>
      )}
      {step.input && Object.keys(step.input).length > 0 && (
        <div>
          <div className="kicker" style={{ marginBottom: 4 }}>
            Input
          </div>
          <pre
            style={{
              margin: 0,
              padding: "6px 8px",
              fontSize: 11,
              fontFamily: "var(--font-mono)",
              color: "var(--t1)",
              background: "var(--bg0)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              overflowX: "auto",
              maxHeight: 200,
            }}
          >
            {JSON.stringify(step.input, null, 2)}
          </pre>
        </div>
      )}
      {step.output_summary && Object.keys(step.output_summary).length > 0 && (
        <div>
          <div className="kicker" style={{ marginBottom: 4 }}>
            Output
          </div>
          <pre
            style={{
              margin: 0,
              padding: "6px 8px",
              fontSize: 11,
              fontFamily: "var(--font-mono)",
              color: "var(--t1)",
              background: "var(--bg0)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              overflowX: "auto",
              maxHeight: 200,
            }}
          >
            {JSON.stringify(step.output_summary, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
