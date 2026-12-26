import { useEffect, useState } from "react";

import { getProjectRoster, getTasks, getTaskSchedules } from "../../lib/api";
import type { TaskRecord } from "../../types/task";

type Sources = {
  projectID: string;
  reviewerID?: string;
  tasks: Pick<TaskRecord, "id" | "title">[];
  error?: string;
};

async function loadSources(projectID: string, reviewerID?: string): Promise<Sources["tasks"]> {
  const { data } = await getTasks(200, projectID);
  const tasks = data.filter((task) => task.id && task.project_id === projectID);
  if (!reviewerID) {
    return tasks
      .filter((task) => task.failure_trigger_source)
      .map(({ id, title }) => ({ id, title }));
  }
  const candidates = tasks.filter(
    (task) =>
      task.report_trigger_candidate &&
      task.teammate?.teammate_id &&
      task.teammate.teammate_id !== reviewerID,
  );
  if (!candidates.length) return [];
  const [schedules, roster] = await Promise.all([
    getTaskSchedules(candidates.map(({ id }) => id)),
    getProjectRoster(projectID),
  ]);
  const enabled = new Set(
    schedules.data
      .filter((s) => s.enabled && (s.kind === "cron" || s.kind === "task_failed"))
      .map((s) => s.task_id),
  );
  return candidates.flatMap(({ id, title, teammate }) => {
    if (
      !enabled.has(id) ||
      !teammate ||
      !roster.data.some(
        (m) =>
          m.project_id === projectID &&
          !m.removal_mode &&
          m.teammate_id === teammate.teammate_id &&
          m.membership_revision === teammate.membership_revision &&
          (m.role_id ?? "") === teammate.role_id,
      )
    )
      return [];
    return [{ id, title: `${teammate.name} · ${title}` }];
  });
}

// Keep prompts and diagnostics out of component state, including on an error
// path. A late failure-trigger list cannot satisfy a report selection.
export function useScheduleSources(projectID: string | undefined, reviewerID?: string) {
  const [sources, setSources] = useState<Sources>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    setSources(undefined);
    if (!projectID) return;
    let current = true;
    void loadSources(projectID, reviewerID)
      .then((tasks) => {
        if (current) setSources({ projectID, reviewerID, tasks });
      })
      .catch(() => {
        if (current)
          setSources({ projectID, reviewerID, tasks: [], error: "Could not load project Tasks." });
      });
    return () => {
      current = false;
    };
  }, [projectID, reviewerID, revision]);
  return {
    sources:
      projectID && sources?.projectID === projectID && sources.reviewerID === reviewerID
        ? sources
        : undefined,
    refresh: () => setRevision((value) => value + 1),
  };
}
