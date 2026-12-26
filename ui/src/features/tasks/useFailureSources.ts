import { useEffect, useState } from "react";

import { getTasks } from "../../lib/api";
import type { TaskRecord } from "../../types/task";

type Sources = {
  projectID: string;
  tasks: Pick<TaskRecord, "id" | "title">[];
  error?: string;
};

// Fetch only while the operator is editing this trigger. Keep prompts and
// diagnostics out of component state, including on an error path.
export function useFailureSources(projectID: string | undefined) {
  const [sources, setSources] = useState<Sources>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    setSources(undefined);
    if (!projectID) return;
    let current = true;
    void getTasks(200, projectID)
      .then(({ data }) => {
        if (!current) return;
        const tasks = data
          .filter(
            (task) =>
              task.id &&
              task.project_id === projectID &&
              task.origin_kind !== "chat" &&
              (!task.teammate?.teammate_id || task.assignment_id || task.work_item_id),
          )
          .map(({ id, title }) => ({ id, title }));
        setSources({ projectID, tasks });
      })
      .catch(() => {
        if (current) setSources({ projectID, tasks: [], error: "Could not load project Tasks." });
      });
    return () => {
      current = false;
    };
  }, [projectID, revision]);
  return {
    sources: projectID && sources?.projectID === projectID ? sources : undefined,
    refresh: () => setRevision((value) => value + 1),
  };
}
