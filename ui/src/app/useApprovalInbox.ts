import { useEffect, useState } from "react";
import { getPendingApprovals } from "../lib/api";
import type { PendingApprovalsResponse } from "../types/approval-inbox";

type Snapshot = PendingApprovalsResponse | "loading" | "unavailable";

// Refresh the entire projection, never append to a cached list of decisions.
// The viewer is not an approval owner: aborting a read must not stop a run.
export function useApprovalInbox(open: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>("loading");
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
        const next = await getPendingApprovals(controller.signal);
        if (request !== controller) return;
        if (
          controller.signal.aborted ||
          next.object !== "pending_approvals" ||
          !Array.isArray(next.data)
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
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      clear();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [open, revision]);
  return {
    snapshot,
    refresh: () => {
      setSnapshot("loading");
      setRevision((v) => v + 1);
    },
  };
}
