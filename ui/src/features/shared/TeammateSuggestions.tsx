import { useLayoutEffect, useState } from "react";

import { formatAbsoluteTime } from "../../lib/format";
import type { TeammateMemoryChange, TeammateSuggestion } from "../../types/teammate";

// Keep an open review honest across long-lived desktop sessions. The server
// still rechecks the evidence and membership when confirming.
export function useSuggestionExpired(suggestion?: TeammateSuggestion) {
  const [expiredAt, setExpiredAt] = useState<number>();
  const until = suggestion ? Date.parse(suggestion.expires_at) : undefined;
  useLayoutEffect(() => {
    if (until == null || !Number.isFinite(until)) return;
    let timer: ReturnType<typeof setTimeout>;
    function check(expiry: number) {
      const remaining = expiry - Date.now();
      if (remaining <= 0) setExpiredAt(expiry);
      // Evidence can outlive the browser's signed 32-bit timer limit.
      else timer = setTimeout(() => check(expiry), Math.min(remaining, 2_147_483_647));
    }
    check(until);
    return () => clearTimeout(timer);
  }, [until]);
  return until != null && (!Number.isFinite(until) || expiredAt === until || until <= Date.now());
}

export function SuggestionEvidence({ item }: { item: TeammateSuggestion }) {
  return (
    <div>
      {item.task_count} tasks found {item.manager} in{" "}
      <code>{item.directory === "." ? "" : item.directory + "/"}package.json</code> and a matching
      lockfile in copies of the same source. Last counted {formatAbsoluteTime(item.observed_at)}.
      Check that this applies across the project before accepting.
    </div>
  );
}

export function SuggestionRow({
  item,
  revision,
  full,
  pending,
  onEdit,
  onPreview,
}: {
  item: TeammateSuggestion;
  revision: string;
  full: boolean;
  pending: boolean;
  onEdit: (item: TeammateSuggestion) => void;
  onPreview: (change: TeammateMemoryChange) => void;
}) {
  const expired = useSuggestionExpired(item);
  const target = { expected_revision: revision, suggestion_id: item.id };
  return (
    <div
      role="group"
      aria-label={`Package manager for ${item.directory === "." ? "the project root" : item.directory}`}
      style={{ borderTop: "1px solid var(--border)", paddingTop: 6 }}
    >
      <strong style={{ color: "var(--t0)" }}>{item.text}</strong>
      <SuggestionEvidence item={item} />
      {expired ? (
        <div role="status">Suggestion expired. Reopen private memory to refresh.</div>
      ) : (
        <>
          <div>Expires {formatAbsoluteTime(item.expires_at)}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={pending || full}
              onClick={() => onPreview({ ...target, action: "accept", text: item.text })}
            >
              Accept
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={pending || full}
              onClick={() => onEdit(item)}
            >
              Edit
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={pending}
              onClick={() => onPreview({ ...target, action: "dismiss" })}
            >
              Dismiss
            </button>
          </div>
        </>
      )}
    </div>
  );
}
