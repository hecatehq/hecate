import { useLayoutEffect, useRef, useState } from "react";

import { formatAbsoluteTime } from "../../lib/format";
import type {
  TeammateLesson,
  TeammateMemoryChange,
  TeammateMemoryResponse,
  TeammateReceived,
  TeammateShare,
} from "../../types/teammate";
import { useMemoryExpired } from "./TeammateSuggestions";

type Notebook = TeammateMemoryResponse["data"];
type SharingChange = Extract<TeammateMemoryChange, { action: "share" | "retire" }>;
export type SharingPeer = { id: string; label: string; revision: string };
export const shareLimit = 20;

function peerLabel(peers: SharingPeer[], id: string, revision: string) {
  return peers.find((peer) => peer.id === id && peer.revision === revision)?.label;
}

export function validSharing(book: Notebook, peers: SharingPeer[]) {
  const { shares = [], received = [] } = book;
  if (!Array.isArray(shares) || !Array.isArray(received)) return false;
  const ids = new Set([...shares, ...received].map((item) => item.id));
  return (
    ids.size === shares.length + received.length &&
    shares.every((share) => {
      const lesson = book.lessons.find((item) => item.id === share.lesson_id);
      return (
        share.id?.trim() &&
        lesson?.status === "saved" &&
        lesson.versions.length === share.version &&
        peerLabel(peers, share.recipient_id, share.recipient_membership_revision)
      );
    }) &&
    received.every(
      (item) =>
        item.id?.trim() &&
        item.text?.trim() &&
        Number.isInteger(item.version) &&
        item.version > 0 &&
        (item.expires_at === undefined || Number.isFinite(Date.parse(item.expires_at))) &&
        peerLabel(peers, item.source_id, item.source_membership_revision),
    )
  );
}

function sameGrant(share: TeammateShare, other: Omit<TeammateShare, "id">) {
  return (
    share.lesson_id === other.lesson_id &&
    share.version === other.version &&
    share.recipient_id === other.recipient_id &&
    share.recipient_membership_revision === other.recipient_membership_revision
  );
}

// The preview's new ID is provisional. Match its complete destination and
// lesson version instead, and require every unrelated grant to stay intact.
export function sharingReview(
  book: Notebook,
  next: Notebook,
  change: SharingChange,
  peers: SharingPeer[],
) {
  const previous = book.shares ?? [];
  const projected = next.shares ?? [];
  const grant =
    change.action === "share" ? change : previous.find((item) => item.id === change.share_id);
  const before = book.lessons.find((item) => item.id === grant?.lesson_id);
  const after = next.lessons.find((item) => item.id === grant?.lesson_id);
  const recipient =
    grant && peerLabel(peers, grant.recipient_id, grant.recipient_membership_revision);
  const retained = previous.filter(
    (item) => change.action !== "retire" || item.id !== change.share_id,
  );
  if (
    !recipient ||
    !grant ||
    !next.preview_digest?.trim() ||
    next.revision !== change.expected_revision ||
    before?.status !== "saved" ||
    after?.status !== "saved" ||
    before.versions.length !== grant.version ||
    after.versions.length !== grant.version ||
    before.versions.at(-1)?.text !== after.versions.at(-1)?.text ||
    before.versions.at(-1)?.expires_at !== after.versions.at(-1)?.expires_at ||
    retained.some((old) => !projected.some((item) => old.id === item.id && sameGrant(old, item))) ||
    (change.action === "share"
      ? projected.length !== retained.length + 1 ||
        previous.some((item) => sameGrant(item, change)) ||
        !projected.some((item) => sameGrant(item, change))
      : projected.length !== retained.length)
  )
    throw new Error("Unverified sharing preview");
  return { before, recipient, body: { ...change, preview_digest: next.preview_digest } };
}

export function LessonSharing({
  book,
  lesson,
  number,
  peers,
  pending,
  onPreview,
}: {
  book: Notebook;
  lesson: TeammateLesson;
  number: number;
  peers: SharingPeer[];
  pending: boolean;
  onPreview: (change: SharingChange) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [id, setID] = useState("");
  const select = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => {
    if (choosing) select.current?.focus();
  }, [choosing]);
  const version = lesson.versions.at(-1);
  const expired = useMemoryExpired(version);
  const shared = book.shares?.filter((item) => item.lesson_id === lesson.id) ?? [];
  const available = peers.filter((peer) => !shared.some((item) => item.recipient_id === peer.id));
  const recipient = available.find((peer) => peer.id === id);
  // Local time can run ahead of the runtime. Never hide a server-reported
  // grant or prevent the operator from withdrawing it on that basis.
  const canShare = !expired && available.length > 0 && (book.shares?.length ?? 0) < shareLimit;
  const suggest = version?.learned && shared.length === 0 && !choosing;
  return (
    <>
      {canShare && (
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={pending}
          aria-expanded={choosing}
          aria-label={
            suggest
              ? `Share this learned lesson? Lesson ${number}`
              : `${choosing ? "Cancel sharing" : "Share"} lesson ${number}`
          }
          onClick={() => {
            setChoosing(!choosing);
            setID("");
          }}
        >
          {suggest ? "Share this learned lesson?" : choosing ? "Cancel sharing" : "Share"}
        </button>
      )}
      {canShare && choosing && (
        <div
          style={{
            display: "flex",
            flex: "0 0 100%",
            minWidth: 0,
            gap: 6,
            alignItems: "end",
            flexWrap: "wrap",
          }}
        >
          <label style={{ flex: "1 1 160px", minWidth: 0 }}>
            Share with
            <select
              ref={select}
              className="input"
              style={{ width: "100%", textOverflow: "ellipsis" }}
              disabled={pending}
              value={id}
              onChange={(event) => setID(event.target.value)}
            >
              <option value="">Choose a project teammate</option>
              {available.map((peer) => (
                <option key={peer.id} value={peer.id}>
                  {peer.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-sm"
            disabled={pending || !recipient}
            onClick={() =>
              recipient &&
              onPreview({
                action: "share",
                expected_revision: book.revision,
                lesson_id: lesson.id,
                version: lesson.versions.length,
                recipient_id: recipient.id,
                recipient_membership_revision: recipient.revision,
              })
            }
          >
            Review sharing
          </button>
        </div>
      )}
      {shared.map((item) => {
        const label = peerLabel(peers, item.recipient_id, item.recipient_membership_revision);
        return (
          <div key={item.id} style={{ flex: "0 0 100%", minWidth: 0 }}>
            Shared with {label}{" "}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={pending}
              aria-label={`Stop sharing lesson ${number} with ${label}`}
              onClick={() =>
                onPreview({ action: "retire", expected_revision: book.revision, share_id: item.id })
              }
            >
              Stop sharing
            </button>
          </div>
        );
      })}
    </>
  );
}

export function ReceivedLesson({ item, peers }: { item: TeammateReceived; peers: SharingPeer[] }) {
  const expired = useMemoryExpired(item);
  if (expired) return null;
  return (
    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 6 }}>
      <strong>
        Shared by {peerLabel(peers, item.source_id, item.source_membership_revision)} · v
        {item.version}
      </strong>
      <div style={{ whiteSpace: "pre-wrap", color: "var(--t0)" }}>{item.text}</div>
      <div>
        Read only · This project only
        {item.expires_at && ` · Expires ${formatAbsoluteTime(item.expires_at)}`}
      </div>
    </div>
  );
}
