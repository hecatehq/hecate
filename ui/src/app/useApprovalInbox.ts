import { useEffect, useState } from "react";
import { getPendingApprovals, getTeammateInbox } from "../lib/api";
import { onApprovalResolved } from "../lib/approval-changes";
import { validTeammateReview } from "../lib/teammate-messages";
import type {
  PendingApprovalsResponse,
  TeammateInboxResponse,
  TeammateReport,
} from "../types/approval-inbox";

type Snapshot<T> = T | "loading" | "unavailable";

// Keep independent deadlines and retries. A failing teammate feed must never
// delay an approval or make a pending decision disappear.
export function useApprovalInbox(open: boolean, reviewTurn?: string, waitingSessionID?: string) {
  // A decision or Stop can come from another tab. Refresh when the
  // conversation enters or leaves approval, never on every streamed token.
  const approvals = useInboxSnapshot(
    open,
    getPendingApprovals,
    "pending_approvals",
    waitingSessionID,
  );
  const teammates = useInboxSnapshot(open, getTeammateInbox, "teammate_inbox", reviewTurn);
  return {
    approvals: approvals.snapshot,
    teammates: teammates.snapshot,
    reports: typeof teammates.snapshot === "string" ? [] : reportRows(teammates.snapshot),
    reviews: typeof teammates.snapshot === "string" ? [] : reviewRows(teammates.snapshot),
    refresh: () => {
      approvals.refresh();
      teammates.refresh();
    },
  };
}

// Refresh the entire projection, never append to a cached list of decisions.
// The viewer is not an approval owner: aborting a read must not stop a run.
function useInboxSnapshot<T extends PendingApprovalsResponse | TeammateInboxResponse>(
  open: boolean,
  read: (signal: AbortSignal) => Promise<T>,
  object: T["object"],
  refreshKey?: string,
) {
  const [snapshot, setSnapshot] = useState<Snapshot<T>>("loading");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let request: AbortController | undefined;
    let timer: number | undefined;
    let timeout: number | undefined;
    function clear() {
      window.clearTimeout(timer);
      window.clearTimeout(timeout);
      request?.abort();
      request = undefined;
    }
    async function load() {
      clear();
      if (document.hidden) return;
      const controller = new AbortController();
      request = controller;
      timeout = window.setTimeout(() => controller.abort(), 10000);
      let delay = open ? 10000 : 30000;
      try {
        const next = await read(controller.signal);
        if (request !== controller) return;
        if (
          controller.signal.aborted ||
          next.object !== object ||
          !Array.isArray(next.data) ||
          typeof next.has_more !== "boolean" ||
          next.data.length > 50 ||
          (next.object === "teammate_inbox" && !next.data.every(validUpdate)) ||
          (next.object === "pending_approvals" && !next.data.every(validApproval))
        )
          throw new Error("Missing inbox");
        setSnapshot(next);
      } catch {
        if (request !== controller) return;
        setSnapshot("unavailable");
        delay = 60000;
      } finally {
        if (request === controller) {
          window.clearTimeout(timeout);
          request = undefined;
          timer = window.setTimeout(() => void load(), delay);
        }
      }
    }
    function refresh() {
      void load();
    }
    refresh();
    const unsubscribe = object === "pending_approvals" ? onApprovalResolved(refresh) : undefined;
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      clear();
      unsubscribe?.();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [open, revision, read, object, refreshKey]);
  return {
    snapshot,
    refresh: () => {
      setSnapshot("loading");
      setRevision((v) => v + 1);
    },
  };
}

// A malformed row must not break the dialog (including the other feed)
// or send an operator to a missing owner.
function present(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

function validTime(value: unknown): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validApproval(item: PendingApprovalsResponse["data"][number]): boolean {
  if (!item || !present(item.id) || typeof item.kind !== "string" || !validTime(item.created_at))
    return false;
  return (
    (item.source === "task" && present(item.task_id) && present(item.run_id)) ||
    (item.source === "external_agent" && present(item.session_id) && present(item.adapter_id))
  );
}

function validAttribution(item: TeammateInboxResponse["data"][number] | TeammateReport): boolean {
  return (
    !!item &&
    [item.project_id, item.teammate_id, item.teammate_name].every(present) &&
    validTime(item.updated_at)
  );
}

// Keep malformed reports isolated from actionable alerts. Older hosts
// omit both fields; don't treat a missing half of the pair as empty.
function reportRows({ reports, reports_have_more }: TeammateInboxResponse) {
  if (reports === undefined && reports_have_more === undefined) return [];
  if (
    !Array.isArray(reports) ||
    reports.length > 20 ||
    typeof reports_have_more !== "boolean" ||
    !reports.every(
      (row) =>
        validAttribution(row) &&
        row.source === "responsibility" &&
        row.status === "completed" &&
        [row.task_id, row.run_id, row.occurrence_id].every(present) &&
        (row.title === undefined || typeof row.title === "string") &&
        [row.step_count, row.artifact_count].every((n) => Number.isSafeInteger(n) && n >= 0),
    )
  )
    return null;
  return reports;
}

function reviewRows({ reviews, reviews_have_more }: TeammateInboxResponse) {
  if (reviews === undefined && reviews_have_more === undefined) return [];
  if (
    !Array.isArray(reviews) ||
    reviews.length > 20 ||
    typeof reviews_have_more !== "boolean" ||
    !reviews.every(validTeammateReview) ||
    new Set(reviews.map((row) => row.task_id)).size !== reviews.length
  )
    return null;
  return reviews.map((row) => ({ ...row, source: "teammate_review" as const }));
}

function validUpdate(item: TeammateInboxResponse["data"][number]): boolean {
  if (!validAttribution(item)) return false;
  if (item.source === "goal")
    return (
      [item.goal_id, item.turn_id, item.session_id].every(present) &&
      ["blocked", "paused", "failed", "interrupted", "review"].includes(item.status)
    );
  return (
    item.source === "responsibility" &&
    [item.task_id, item.occurrence_id].every(present) &&
    (item.title === undefined || typeof item.title === "string") &&
    ((item.status === "trigger_failed" && item.run_id === undefined) ||
      (item.status === "run_failed" && present(item.run_id)))
  );
}
