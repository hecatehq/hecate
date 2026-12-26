import { useEffect, useRef, useState } from "react";

import { getParallelPatch } from "../../lib/api";
import type { TaskRecord, TaskRunRecord } from "../../types/task";
import { DiffViewer } from "../shared/DiffViewer";
import { InlineError, Modal } from "../shared/ui";

type Props = {
  task: TaskRecord;
  run: TaskRunRecord | null;
  peer?: TaskRecord;
  allowPatch?: boolean;
  onOpenPeer?: (id: string) => void;
};

// TaskDetail keys this component to the exact Task, Run and pinned base.
export function ParallelPatchReview({ task, run, peer, onOpenPeer, allowPatch = true }: Props) {
  const request = useRef<AbortController | null>(null);
  const [diff, setDiff] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);

  async function review() {
    if (request.current || !run || run.status !== "completed" || !task.parallel_base_commit) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const { data } = await getParallelPatch(task.id, run.id, controller.signal);
      if (data.base_commit !== task.parallel_base_commit || typeof data.diff !== "string")
        throw new Error();
      if (!controller.signal.aborted) setDiff(data.diff);
    } catch {
      if (!controller.signal.aborted)
        setError(
          "Patch unavailable. Inspect the Run checkout for a changed HEAD, unsupported files or more than 1 MiB of changes.",
        );
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function download() {
    if (!diff) return;
    const url = URL.createObjectURL(new Blob([diff], { type: "text/x-diff;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "teammate-" + run?.id + ".patch";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div
      style={{
        padding: "12px 16px",
        fontSize: 12,
        lineHeight: 1.55,
        borderBottom: "1px solid var(--border)",
        overflowWrap: "anywhere",
      }}
    >
      <div>
        Private checkout · Base <code>{task.parallel_base_commit}</code>
      </div>
      <div className="field-hint">
        Apply and Revert affect only this checkout. Each new Run starts from the original commit.
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        {allowPatch && run?.status === "completed" && task.parallel_base_commit && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => void review()}
          >
            {busy ? "Reading changes…" : "Review Git patch"}
          </button>
        )}
        {peer && onOpenPeer && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onOpenPeer(peer.id)}
          >
            Open paired Task: {peer.title}
          </button>
        )}
      </div>
      <InlineError message={error} />
      {diff !== undefined && (
        <Modal
          title="Review Git patch"
          width={780}
          bodyRegionLabel="Patch details"
          onClose={() => setDiff(undefined)}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setDiff(undefined)}>
                Close
              </button>
              <button type="button" className="btn btn-primary" disabled={!diff} onClick={download}>
                Download patch
              </button>
            </>
          }
        >
          <div
            style={{ fontSize: 13, lineHeight: 1.6, overflowWrap: "anywhere", marginBottom: 10 }}
          >
            <strong>{task.title}</strong> · {task.teammate?.name}
            <br />
            This snapshot includes tracked and staged edits. Untracked files and unapplied proposals
            are excluded.
            {diff && (
              <p>
                Verify <code>git rev-parse HEAD</code> matches{" "}
                <code>{task.parallel_base_commit}</code> in the destination. Check with{" "}
                <code>git apply --check &lt;patch&gt;</code> before applying each downloaded file
                manually. Stop on conflicts.
              </p>
            )}
          </div>
          {diff ? (
            <>
              <details>
                <summary>Raw patch (preserves whitespace)</summary>
                <pre style={{ overflow: "auto", maxHeight: 360, whiteSpace: "pre" }}>{diff}</pre>
              </details>
              <DiffViewer diff={diff} />
            </>
          ) : (
            <p>No tracked changes to download.</p>
          )}
        </Modal>
      )}
    </div>
  );
}
