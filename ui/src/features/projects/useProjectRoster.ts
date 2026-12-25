import { useCallback, useLayoutEffect, useState } from "react";

import {
  ApiError,
  createTeammate,
  deleteProjectRosterMember,
  deleteTeammate,
  getProjectRoster,
  getTeammates,
  putProjectRosterMember,
  updateTeammate,
} from "../../lib/api";
import type {
  ProjectRosterMemberRecord,
  RosterRemovalPayload,
  RosterRemovalReview,
  TeammatePayload,
  TeammateRecord,
} from "../../types/teammate";
import { projectErrorMessage } from "./projectDisplay";

export type RosterChange =
  | { kind: "create"; payload: TeammatePayload; roleID: string }
  | { kind: "edit"; id: string; payload: TeammatePayload }
  | { kind: "assign"; id: string; roleID: string }
  | { kind: "remove"; id: string; payload: RosterRemovalPayload }
  | { kind: "delete"; id: string };

type Snapshot = {
  projectID: string;
  signal: AbortSignal;
  teammates: TeammateRecord[];
  members: ProjectRosterMemberRecord[];
};

type Result = { error?: string; createdID?: string; review?: RosterRemovalReview };

function removalReview(cause: unknown): RosterRemovalReview | undefined {
  if (!(cause instanceof ApiError) || cause.status !== 409 || cause.code !== "roster.busy") return;
  const { active_runs, review_token, removal_mode } = cause.fields;
  if (
    typeof review_token !== "string" ||
    !review_token.trim() ||
    (removal_mode !== undefined && removal_mode !== "finish" && removal_mode !== "stop") ||
    !Array.isArray(active_runs) ||
    !active_runs.length ||
    !active_runs.every(
      (run) =>
        run &&
        typeof run.task_id === "string" &&
        run.task_id &&
        typeof run.run_id === "string" &&
        run.run_id &&
        typeof run.title === "string" &&
        typeof run.status === "string" &&
        run.status,
    )
  ) {
    return;
  }
  return { review_token, active_runs, removal_mode };
}

async function loadRoster(projectID: string, signal: AbortSignal) {
  const [directory, roster] = await Promise.all([
    getTeammates(signal),
    getProjectRoster(projectID, signal),
  ]);
  const ids = new Set(directory.data.map((item) => item.id));
  if (
    roster.data.some(
      (item) =>
        item.project_id !== projectID || !ids.has(item.teammate_id) || !item.membership_revision,
    )
  ) {
    throw new Error("Roster and teammate records do not match. Refresh the roster.");
  }
  return { teammates: directory.data, members: roster.data };
}

// Load only while a roster or assignment dialog needs the directory. A project
// switch retires this particular read and any continuations of a two-step add.
export function useProjectRoster(projectID?: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((value) => value + 1);
  useLayoutEffect(() => {
    setSnapshot(undefined);
    setError("");
    if (!projectID) return;
    const controller = new AbortController();
    const { signal } = controller;
    void loadRoster(projectID, signal)
      .then((data) => {
        if (!signal.aborted) setSnapshot({ projectID, signal, ...data });
      })
      .catch((cause) => {
        if (!signal.aborted) setError(projectErrorMessage(cause, "Could not load the roster."));
      });
    return () => controller.abort();
  }, [projectID, revision]);

  const current = snapshot?.projectID === projectID ? snapshot : undefined;
  // Only watch the visible list. Entering a form or removal review pins its
  // snapshot and cancels any in-flight refresh without retiring the mutation.
  const watchDepartures = useCallback(() => {
    if (!current?.members.some((item) => item.removal_mode)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      void loadRoster(current.projectID, signal).then(
        (data) => {
          if (!signal.aborted && !current.signal.aborted) setSnapshot({ ...current, ...data });
        },
        () => {
          if (signal.aborted || current.signal.aborted) return;
          setSnapshot(undefined);
          setError("Could not check pending removals. Refresh the roster.");
        },
      );
    }, 3000);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [current]);
  const teammates = current?.teammates ?? [];
  const members = current?.members ?? [];
  const counts = new Map<string, number>();
  for (const { name } of teammates) {
    const key = name.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  // Display names aren't unique. Keep disambiguation separate from the
  // editable name, and use the random suffix rather than the shared ID prefix.
  const labels = new Map(
    teammates.map(({ id, name }) => [
      id,
      counts.get(name.toLowerCase()) === 1 ? name : `${name} · ${id.slice(-8)}`,
    ]),
  );
  const byRole = new Map<string, string[]>();
  for (const member of members) {
    const label = labels.get(member.teammate_id);
    if (member.role_id && label && !member.removal_mode) {
      const names = byRole.get(member.role_id) ?? [];
      names.push(label);
      byRole.set(member.role_id, names);
    }
  }

  async function save(change: RosterChange): Promise<Result> {
    if (!current || current.signal.aborted) return { error: "Refresh the roster." };
    const { projectID: target, signal } = current;
    let created: TeammateRecord | undefined;
    try {
      switch (change.kind) {
        case "create":
          created = (await createTeammate(change.payload)).data;
          if (signal.aborted) return {};
          await putProjectRosterMember(target, created.id, change.roleID);
          break;
        case "assign":
          await putProjectRosterMember(target, change.id, change.roleID);
          break;
        case "edit":
          await updateTeammate(change.id, change.payload);
          break;
        case "remove":
          await deleteProjectRosterMember(target, change.id, change.payload);
          break;
        case "delete":
          await deleteTeammate(change.id);
          break;
      }
      if (!signal.aborted) reload();
      return {};
    } catch (cause) {
      if (signal.aborted) return {};
      if (change.kind === "remove") {
        const review = removalReview(cause);
        if (review) return { review };
        // A dropped reply or a partial stop may already have changed the
        // membership. Require a fresh read before offering another decision.
        setSnapshot(undefined);
        setError(
          cause instanceof ApiError && cause.code === "roster.stop_failed"
            ? "Could not confirm all work stopped. Refresh the roster to review and retry."
            : "Removal could not be confirmed. Refresh the roster to check the current status.",
        );
        return {};
      }
      if (created) {
        // Creation succeeded. Keep the new identity selected so retrying the
        // membership never accidentally creates a second global teammate.
        setSnapshot({ ...current, teammates: [...teammates, created] });
        return {
          createdID: created.id,
          error:
            "Teammate created, but the project membership could not be confirmed. " +
            projectErrorMessage(cause, "Check the responsibility and try again."),
        };
      }
      if (change.kind === "delete" && cause instanceof ApiError && cause.status === 409) {
        return {
          error: "Remove this teammate from every project before deleting them from the runtime.",
        };
      }
      return { error: projectErrorMessage(cause, "Could not save changes.") };
    }
  }

  return {
    loading: !current && !error,
    error,
    teammates,
    labels,
    members,
    byRole,
    save,
    reload,
    watchDepartures,
  };
}
