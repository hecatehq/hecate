import { type RefObject, useRef, useState } from "react";

import { sha256Hex } from "../../lib/sha256";
import type {
  ChatWorkspaceLayeredDiffRecord,
  ChatWorkspaceReviewFileRecord,
} from "../../types/chat";

// null means the previous mark was invalidated; never revive it on a later refresh.
export type WorkspaceReviewMarks = ReadonlyMap<string, string | null>;

export function hasReviewablePreview(file: ChatWorkspaceReviewFileRecord) {
  if (!file.id || file.preview.reason) return false;
  // An empty untracked file has neither content nor size in the wire response.
  if (file.preview.kind === "text") return Boolean(file.preview.content) || !file.size_bytes;
  return file.preview.kind === "text_diff" && Boolean(file.preview.content);
}

// Entry IDs identify paths within a layer, not revisions. Only fingerprint
// marked previews, and never cache a copy of the snapshot in the Chat view.
function previewFingerprint(file: ChatWorkspaceReviewFileRecord, workspace?: string) {
  return sha256Hex(
    JSON.stringify([
      workspace,
      file.layer,
      file.path,
      file.status,
      file.size_bytes,
      file.additions,
      file.deletions,
      file.preview.kind,
      file.preview.content,
    ]),
  );
}

export function useWorkspaceReviewProgress(cache?: RefObject<WorkspaceReviewMarks>) {
  const localCache = useRef<WorkspaceReviewMarks>(new Map());
  const marks = cache ?? localCache;
  const [reviewed, setReviewed] = useState<WorkspaceReviewMarks>(() => new Map());

  function update(next: WorkspaceReviewMarks) {
    marks.current = next;
    setReviewed(next);
  }

  function reconcile(snapshot: ChatWorkspaceLayeredDiffRecord | null) {
    const retained = new Map<string, string | null>();
    if (marks.current.size && snapshot) {
      for (const layer of snapshot.layers) {
        if (!Array.isArray(layer.files)) continue;
        for (const file of layer.files) {
          const previous = marks.current.get(file.id);
          if (previous === undefined || file.layer !== layer.kind || !hasReviewablePreview(file))
            continue;
          retained.set(
            file.id,
            previous && previous === previewFingerprint(file, snapshot.workspace) ? previous : null,
          );
        }
      }
    }
    update(retained);
  }

  function toggle(file: ChatWorkspaceReviewFileRecord, workspace?: string) {
    if (!hasReviewablePreview(file)) return;
    const next = new Map(marks.current);
    if (next.get(file.id)) next.delete(file.id);
    else next.set(file.id, previewFingerprint(file, workspace));
    update(next);
  }

  return { reviewed, reconcile, toggle };
}
