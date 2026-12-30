import { useEffect, useRef, useState, type ReactNode } from "react";

import type { ChatActivityRecord } from "../../types/chat";

import {
  activityDisplay,
  activityEffectiveStatus,
  activityLinePrefix,
  activityStatusColor,
  compactAgentActivities,
  compactDetailActivities,
  detailSummaryLabel,
  formatDiffStatSummary,
  isActiveAgentActivity,
  isOutputArtifactActivity,
  orderVisibleActivities,
  parseDiffStatRows,
  summarizeTimelineActivities,
  terminalAgentActivity,
  terminalStatusLabel,
} from "./transcriptActivityHelpers";

export { formatDiffStatSummary } from "./transcriptActivityHelpers";

export function DiffStatList({ diffStat }: { diffStat: string }) {
  const rows = parseDiffStatRows(diffStat);
  const summary = formatDiffStatSummary(diffStat);

  if (rows.length === 0) {
    return (
      <div style={{ color: "var(--t2)", fontFamily: "var(--font-mono)", fontSize: 11 }}>
        {summary}
      </div>
    );
  }

  return (
    <div
      style={{
        display: "grid",
        gap: 5,
        padding: "8px 10px",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        background: "var(--bg2)",
      }}
    >
      {rows.map((row) => (
        <div
          key={row.path}
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr) auto",
            gap: 10,
            alignItems: "baseline",
          }}
        >
          <span
            style={{
              color: "var(--t1)",
              fontFamily: "var(--font-mono)",
              fontSize: 11,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {row.path}
          </span>
          <span
            style={{
              color: "var(--t3)",
              fontFamily: "var(--font-mono)",
              fontSize: 11,
              whiteSpace: "nowrap",
            }}
          >
            {row.change}
          </span>
        </div>
      ))}
      {summary && (
        <div
          style={{
            borderTop: "1px solid var(--border)",
            color: "var(--t2)",
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            marginTop: 2,
            paddingTop: 6,
          }}
        >
          {summary}
        </div>
      )}
    </div>
  );
}

type CancelActivity = (id: string, token: string) => Promise<void>;

export function TranscriptActivityTimeline({
  activities,
  awaitingApproval = false,
  snapshot = false,
  diffStat,
  defaultOpen = false,
  onCancelActivity,
  renderAdvancedActivity,
}: {
  activities: ChatActivityRecord[];
  awaitingApproval?: boolean;
  snapshot?: boolean;
  diffStat?: string;
  defaultOpen?: boolean;
  onCancelActivity?: CancelActivity;
  renderAdvancedActivity?: (activity: ChatActivityRecord) => ReactNode;
}) {
  const visible = orderVisibleActivities(compactAgentActivities(activities, Boolean(diffStat)));
  const details = orderVisibleActivities(compactDetailActivities(activities, Boolean(diffStat)));
  const primaryRaw = visible;
  const primary = summarizeTimelineActivities(primaryRaw);
  const detailsAreOnlyOutputArtifacts =
    primary.length === 0 &&
    details.length > 0 &&
    details.every((activity) => activity.type === "artifact" && isOutputArtifactActivity(activity));
  const terminal = terminalAgentActivity(activities);
  const hasLive = activities.some((a) => a.live);
  const paused = awaitingApproval && !terminal;
  const hasRunning =
    hasLive || (!paused && !snapshot && !terminal && activities.some(isActiveAgentActivity));
  const timeline = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(hasRunning || defaultOpen);

  useEffect(() => {
    if (hasRunning) {
      setOpen(true);
    } else if (
      paused &&
      timeline.current &&
      !timeline.current.contains(document.activeElement) &&
      !timeline.current.querySelector("details[open]")
    ) {
      setOpen(false);
    }
  }, [hasRunning, paused]);

  if (primary.length === 0 && details.length === 0) return null;

  const plan = primaryRaw.filter((activity) => activity.type === "plan");
  const tools = primaryRaw.filter((activity) => activity.type === "tool_call");
  const terminals = primaryRaw.filter((activity) => activity.type === "terminal");
  const proposals = primaryRaw.filter(isProjectAssistantProposalActivity);
  const failedTools = tools.filter(
    (activity) => activityEffectiveStatus(activity) === "failed",
  ).length;
  const summary = [
    terminal
      ? terminalStatusLabel(terminal.status)
      : paused
        ? "Activity"
        : hasRunning
          ? "working"
          : "details",
    (terminal || paused) && hasLive ? "background work" : "",
    plan.length > 0
      ? `${plan.filter((item) => item.status === "completed").length}/${plan.length} plan`
      : "",
    tools.length > 0
      ? terminal?.status === "cancelled" && failedTools > 0
        ? `${failedTools} interrupted tool${failedTools === 1 ? "" : "s"}`
        : failedTools > 0
          ? `${failedTools} failed tool${failedTools === 1 ? "" : "s"}`
          : `${tools.length} tool${tools.length === 1 ? "" : "s"}`
      : "",
    terminals.length > 0 ? `${terminals.length} terminal${terminals.length === 1 ? "" : "s"}` : "",
    proposals.length > 0
      ? `${proposals.length} proposal${proposals.length === 1 ? "" : "s"} ready`
      : "",
    diffStat ? "workspace diff snapshot" : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <details
      ref={timeline}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      open={open}
      style={{ marginTop: 8 }}
    >
      <summary
        style={{
          cursor: "pointer",
          fontFamily: "var(--font-mono)",
          fontSize: 11,
          color: "var(--t3)",
        }}
      >
        {summary}
      </summary>
      <div
        style={{
          display: "grid",
          gap: 5,
          marginTop: 6,
          padding: "8px 10px",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-sm)",
          background: "var(--bg2)",
        }}
      >
        {primary.map((activity, index) => (
          <TimelineActivityLine
            key={activity.id || `${activity.type}-${activity.created_at ?? index}`}
            activity={activity}
            onCancelActivity={onCancelActivity}
            renderAdvancedActivity={renderAdvancedActivity}
          />
        ))}
        {detailsAreOnlyOutputArtifacts &&
          details.map((activity, index) => (
            <TimelineActivityLine
              key={activity.id || `detail-${activity.type}-${activity.created_at ?? index}`}
              activity={activity}
              inlineOutputArtifactPreview
              renderAdvancedActivity={renderAdvancedActivity}
            />
          ))}
        {details.length > 0 && !detailsAreOnlyOutputArtifacts && (
          <details
            style={{
              borderTop: primary.length > 0 ? "1px solid var(--border)" : "none",
              marginTop: primary.length > 0 ? 4 : 0,
              paddingTop: primary.length > 0 ? 6 : 0,
            }}
          >
            <summary
              style={{
                cursor: "pointer",
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                color: "var(--t3)",
              }}
            >
              {detailSummaryLabel(details)}
            </summary>
            <div style={{ display: "grid", gap: 5, marginTop: 6 }}>
              {details.map((activity, index) => (
                <TimelineActivityLine
                  key={activity.id || `detail-${activity.type}-${activity.created_at ?? index}`}
                  activity={activity}
                  renderAdvancedActivity={renderAdvancedActivity}
                />
              ))}
            </div>
          </details>
        )}
      </div>
    </details>
  );
}

function TimelineActivityLine({
  activity,
  inlineOutputArtifactPreview = false,
  onCancelActivity,
  renderAdvancedActivity,
}: {
  activity: ChatActivityRecord;
  inlineOutputArtifactPreview?: boolean;
  onCancelActivity?: CancelActivity;
  renderAdvancedActivity?: (activity: ChatActivityRecord) => ReactNode;
}) {
  const children = activity.children ?? [];
  const advancedContent = renderAdvancedActivity?.(activity);
  const shouldAutoOpenAdvanced =
    Boolean(activity.mcp_app) ||
    (activity.type !== "tool_group" && activityEffectiveStatus(activity) === "failed");
  const shouldInlineAdvanced =
    inlineOutputArtifactPreview &&
    activity.type === "artifact" &&
    isOutputArtifactActivity(activity) &&
    children.length === 0;
  const label =
    activity.type === "plan" ? (
      <PlanActivityLine activity={activity} />
    ) : (
      <ActivityLine activity={activity} prefix={activityLinePrefix(activity)} />
    );
  const line =
    onCancelActivity && activity.id && activity.live && activity.cancel_token ? (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          justifyContent: "space-between",
          minWidth: 0,
        }}
      >
        {label}
        <ActivityStop
          key={activity.cancel_token}
          title={activity.title}
          kind={activity.type}
          id={activity.id}
          token={activity.cancel_token}
          onStop={onCancelActivity}
        />
      </div>
    ) : (
      label
    );
  const hasAdvanced = children.length > 0 || Boolean(advancedContent);
  const [advancedOpen, setAdvancedOpen] = useState(shouldAutoOpenAdvanced);
  useEffect(() => {
    if (shouldAutoOpenAdvanced) setAdvancedOpen(true);
  }, [shouldAutoOpenAdvanced]);
  if (!hasAdvanced) return line;
  if (shouldInlineAdvanced) {
    return advancedContent ? <div style={{ minWidth: 0 }}>{advancedContent}</div> : line;
  }

  return (
    <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
      {line}
      <details
        onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
        open={advancedOpen}
        style={{ marginLeft: 15 }}
      >
        <summary
          style={{
            cursor: "pointer",
            fontFamily: "var(--font-mono)",
            fontSize: 10,
            color: "var(--t3)",
          }}
        >
          {advancedSummaryLabel(activity)}
        </summary>
        {advancedOpen && (
          <div
            style={{
              display: "grid",
              gap: 6,
              marginTop: 6,
              padding: "7px 9px",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              background: "var(--bg1)",
            }}
          >
            {activity.type === "tool_group" && children.length > 0 ? (
              <CommandGroupActivities
                activities={children}
                renderAdvancedActivity={renderAdvancedActivity}
              />
            ) : children.length > 0 ? (
              <div style={{ display: "grid", gap: 5 }}>
                {children.map((child, index) => (
                  <TimelineActivityLine
                    key={child.id || `child-${child.type}-${child.created_at ?? index}`}
                    activity={child}
                    renderAdvancedActivity={renderAdvancedActivity}
                  />
                ))}
              </div>
            ) : null}
            {advancedContent}
          </div>
        )}
      </details>
    </div>
  );
}

function ActivityStop({
  id,
  token,
  title,
  kind,
  onStop,
}: {
  id: string;
  token: string;
  title: string;
  kind: string;
  onStop: CancelActivity;
}) {
  const [state, setState] = useState<"ready" | "pending" | "sent" | "error">("ready");
  useEffect(() => {
    if (state !== "sent") return;
    const timer = window.setTimeout(() => setState("ready"), 10000);
    return () => window.clearTimeout(timer);
  }, [state]);
  const noun = kind === "terminal" ? "terminal" : kind === "subagent" ? "subagent" : "tool";
  const busy = state === "pending" || state === "sent";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
      {state === "error" && (
        <span role="alert" style={{ fontSize: 11, color: "var(--red)" }}>
          Stop unconfirmed
        </span>
      )}
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        disabled={busy}
        aria-label={`Stop ${noun} ${title}`}
        onClick={async () => {
          setState("pending");
          try {
            await onStop(id, token);
            setState("sent");
          } catch {
            setState("error");
          }
        }}
      >
        {state === "sent" ? "Stop requested" : state === "pending" ? "Stopping…" : "Stop"}
      </button>
    </div>
  );
}

function CommandGroupActivities({
  activities,
  renderAdvancedActivity,
}: {
  activities: ChatActivityRecord[];
  renderAdvancedActivity?: (activity: ChatActivityRecord) => ReactNode;
}) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {activities.map((activity, index) => {
        const advancedContent = renderAdvancedActivity?.(activity);
        const line =
          activity.type === "plan" ? (
            <PlanActivityLine activity={activity} />
          ) : (
            <ActivityLine activity={activity} prefix={activityLinePrefix(activity)} />
          );

        return (
          <div
            key={activity.id || `command-${activity.type}-${activity.created_at ?? index}`}
            style={{ display: "grid", gap: 5, minWidth: 0 }}
          >
            {line}
            {advancedContent && <div style={{ marginLeft: 15 }}>{advancedContent}</div>}
          </div>
        );
      })}
    </div>
  );
}

function advancedSummaryLabel(activity: ChatActivityRecord): string {
  if (activity.type === "run_steering") return "Guidance";
  if (activity.mcp_app) return "App";
  if (activity.type === "tool_group" && (activity.children?.length ?? 0) > 0) return "Commands";
  if (
    activity.type === "project_assistant_proposal" ||
    activity.kind === "project_assistant_proposal"
  )
    return "Proposal";
  if (activity.type === "changed_files" || activity.type === "files_changed")
    return "Workspace diff";
  if (activity.type === "output") return "Output";
  if (activity.type === "artifact" && isOutputArtifactActivity(activity)) return "Output";
  if (
    activity.type === "tool_call" &&
    /\boutput(?:\s+captured)?\s*(?::|·)/i.test(activity.detail ?? "")
  )
    return "Output";
  if (activity.type === "terminal" && activity.artifact_preview?.trim()) return "Output";
  return "Advanced";
}

function isProjectAssistantProposalActivity(activity: ChatActivityRecord): boolean {
  return (
    activity.type === "project_assistant_proposal" || activity.kind === "project_assistant_proposal"
  );
}

function PlanActivityLine({ activity }: { activity: ChatActivityRecord }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
      <span
        style={{
          color:
            activity.status === "completed"
              ? "var(--green)"
              : activity.status === "in_progress"
                ? "var(--teal)"
                : "var(--t3)",
          flexShrink: 0,
          fontFamily: "var(--font-mono)",
          fontSize: 11,
        }}
      >
        {activity.status === "completed" ? "x" : activity.status === "in_progress" ? ">" : "-"}
      </span>
      <span
        style={{
          color: "var(--t1)",
          fontSize: 11,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {activity.title}
      </span>
      {activity.kind && (
        <span
          style={{
            color: "var(--t3)",
            flexShrink: 0,
            fontFamily: "var(--font-mono)",
            fontSize: 10,
          }}
        >
          {activity.kind}
        </span>
      )}
    </div>
  );
}

function ActivityLine({ activity, prefix }: { activity: ChatActivityRecord; prefix?: string }) {
  const display = activityDisplay(activity);
  const status = activityEffectiveStatus(activity);
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
      <span
        style={{
          width: 7,
          height: 7,
          borderRadius: 999,
          background: activityStatusColor(status),
          flexShrink: 0,
        }}
      />
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "baseline",
          columnGap: 8,
          minWidth: 0,
        }}
      >
        <span
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            color: "var(--t1)",
            overflowWrap: "anywhere",
          }}
        >
          {prefix && <span style={{ fontSize: 10, color: "var(--t3)" }}>{prefix} </span>}
          <span>
            {display.title}
            {["paused", "unknown", "requires_action"].includes(status) &&
              ` · ${status.replaceAll("_", " ")}`}
          </span>
        </span>
        {display.detail && (
          <span
            style={{
              fontSize: 11,
              color: "var(--t3)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {display.detail}
          </span>
        )}
      </div>
    </div>
  );
}
