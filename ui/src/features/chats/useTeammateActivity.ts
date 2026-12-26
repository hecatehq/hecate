import { useEffect, useState } from "react";

import { getTeammateActivity } from "../../lib/api";
import { goalStatusLabels } from "../../lib/project-chat-recipient";
import type { TeammateActivity, TeammateActivityResponse } from "../../types/teammate";

export const activityLabels: Record<TeammateActivity["status"], string> = {
  ...goalStatusLabels,
  queued: "Queued",
  idle: "Idle",
  unknown: "Status incomplete",
};

type Snapshot =
  | {
      projectID: string;
      profiles: Map<string, TeammateActivity>;
      partial: boolean;
    }
  | "loading"
  | "unavailable";

function present(id: string) {
  return typeof id === "string" && id.length > 0 && id.trim() === id;
}

function goalStatus(value: unknown) {
  return (
    typeof value === "string" &&
    value !== "cancelled" &&
    value !== "accepted" &&
    (value === "queued" || Object.hasOwn(goalStatusLabels, value))
  );
}

// Navigation is by validated session identity only. Reject the whole frame
// on mismatched scope, ambiguity or a false idle claim in partial data.
function snapshot(projectID: string, response: TeammateActivityResponse): Snapshot {
  if (
    response.object !== "teammate_activity" ||
    response.scope !== (projectID ? "project" : "personal") ||
    response.project_id !== (projectID || undefined) ||
    !Array.isArray(response.data) ||
    typeof response.has_more !== "boolean"
  )
    return "unavailable";
  const profiles = new Map<string, TeammateActivity>();
  const sessions = new Set<string>();
  for (const member of response.data) {
    if (
      !present(member.teammate_id) ||
      profiles.has(member.teammate_id) ||
      (projectID
        ? !present(member.membership_revision ?? "")
        : member.membership_revision !== undefined) ||
      !Array.isArray(member.goals) ||
      (!projectID && member.goals.length) ||
      !(member.status === "idle" || member.status === "unknown" || goalStatus(member.status)) ||
      (response.has_more && member.status === "idle")
    )
      return "unavailable";
    for (const goal of member.goals) {
      if (
        !present(goal.session_id) ||
        sessions.has(goal.session_id) ||
        sessions.size >= 200 ||
        !present(goal.goal_id) ||
        !present(goal.turn_id) ||
        !Number.isInteger(goal.launch_steps) ||
        goal.launch_steps < 0 ||
        !goalStatus(goal.status) ||
        typeof goal.updated_at !== "string" ||
        !Number.isFinite(Date.parse(goal.updated_at))
      )
        return "unavailable";
      sessions.add(goal.session_id);
    }
    profiles.set(member.teammate_id, member);
  }
  return { projectID, profiles, partial: response.has_more };
}

// One request per visible directory, not per row. Replacing the whole frame
// retires checkpoints after a restart, a new launch or a roster revision.
export function useTeammateActivity(projectID: string) {
  const [frame, setFrame] = useState<Snapshot>("loading");
  // An outage must remove stale goal links but not undo evidence that a
  // displayed membership has already been replaced. Keep only the IDs.
  const [verified, setVerified] = useState<{
    projectID: string;
    revisions: Map<string, string | undefined>;
  }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let request: AbortController | undefined;
    let timer: number | undefined;
    function clear() {
      window.clearTimeout(timer);
      request?.abort();
      request = undefined;
    }
    async function load() {
      clear();
      if (document.hidden) {
        setFrame("loading");
        return;
      }
      const controller = new AbortController();
      request = controller;
      timer = window.setTimeout(() => {
        clear();
        setFrame("unavailable");
        timer = window.setTimeout(load, 30000);
      }, 10000);
      let next: Snapshot = "unavailable";
      try {
        const result = await getTeammateActivity(projectID, controller.signal);
        if (request !== controller) return;
        next = snapshot(projectID, result);
      } catch {
        if (request !== controller) return;
      }
      window.clearTimeout(timer);
      request = undefined;
      if (typeof next !== "string")
        setVerified({
          projectID,
          revisions: new Map(Array.from(next.profiles, ([id, m]) => [id, m.membership_revision])),
        });
      setFrame(next);
      timer = window.setTimeout(load, next === "unavailable" ? 30000 : 10000);
    }
    function refresh() {
      void load();
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      clear();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [projectID, revision]);
  return {
    membership: verified?.projectID === projectID ? verified.revisions : undefined,
    frame:
      typeof frame !== "string" && frame.projectID !== projectID ? ("loading" as const) : frame,
    refresh: () => {
      setVerified(undefined);
      setFrame("loading");
      setRevision((n) => n + 1);
    },
  };
}
