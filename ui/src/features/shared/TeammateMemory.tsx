import { useId, useLayoutEffect, useRef, useState } from "react";

import {
  ApiError,
  confirmTeammateMemory,
  getTeammateMemory,
  previewTeammateMemory,
} from "../../lib/api";
import { formatAbsoluteTime } from "../../lib/format";
import type {
  TeammateLesson,
  TeammateLessonVersion,
  TeammateMemoryChange,
  TeammateMemoryResponse,
  TeammateOutcomeTarget,
} from "../../types/teammate";
import { Icon, Icons } from "./Icons";

type Props = {
  target: TeammateOutcomeTarget;
  label: string;
  projectName?: string;
  disabled?: boolean;
  onConfirming?: (pending: boolean) => void;
};
type Notebook = TeammateMemoryResponse["data"];
type Review = {
  body: TeammateMemoryChange & { preview_digest: string };
  before?: TeammateLesson;
  after?: TeammateLesson;
};
const actions = { display: "flex", flexWrap: "wrap", gap: 4 } as const;
const statusLabel = {
  saved: "Saved",
  paused: "Paused",
  expired: "Expired",
  needs_review: "Needs review",
};

function readBook(response: TeammateMemoryResponse, target: TeammateOutcomeTarget) {
  const { object, data } = response;
  if (
    object !== "teammate_memory" ||
    data.teammate_id !== target.teammate_id ||
    data.scope !== target.scope ||
    data.project_id !== target.project_id ||
    data.membership_revision !== target.membership_revision ||
    typeof data.revision !== "string" ||
    !Array.isArray(data.lessons) ||
    data.lessons.some(
      (lesson) =>
        !lesson.versions.length ||
        lesson.versions.some(
          (v) =>
            v.source !== "operator" ||
            typeof v.text !== "string" ||
            (target.scope === "project" && v.reusable),
        ),
    )
  )
    throw new Error("Unverified memory");
  return data;
}

function reviewChange(book: Notebook, next: Notebook, change: TeammateMemoryChange): Review {
  const digest = next.preview_digest;
  const before =
    change.action === "add" ? undefined : book.lessons.find((item) => item.id === change.lesson_id);
  const after =
    change.action === "add"
      ? next.lessons.at(-1)
      : next.lessons.find((item) => item.id === change.lesson_id);
  if (
    !digest?.trim() ||
    (change.action !== "add" && !before) ||
    (change.action === "forget" ? !!after : !after) ||
    (change.action === "add" && next.lessons.length !== book.lessons.length + 1)
  )
    throw new Error("Unverified preview");
  return {
    before: before && next.prior_status ? { ...before, status: next.prior_status } : before,
    after,
    body: { ...change, preview_digest: digest },
  };
}

export function TeammateMemory(props: Props) {
  // Never carry private text or a pending confirmation into a different membership.
  const { teammate_id, scope, project_id, membership_revision } = props.target;
  const key = JSON.stringify([
    teammate_id,
    scope,
    project_id,
    membership_revision,
    props.disabled,
    props.label,
    props.projectName,
  ]);
  return <MemoryDisclosure key={key} {...props} />;
}

function MemoryDisclosure({ label, projectName, target, disabled, onConfirming }: Props) {
  const id = useId();
  const [book, setBook] = useState<Notebook>();
  const [editor, setEditor] = useState<"add" | TeammateLesson>();
  const [review, setReview] = useState<Review>();
  const [pending, setPending] = useState<"load" | "preview" | "confirm">();
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const open = !!(book || pending || error);
  const name = `Private memory for ${label}`;
  const confirming = useRef(false);
  useLayoutEffect(
    () => () => {
      request.current?.abort();
      if (confirming.current) onConfirming?.(false);
    },
    [onConfirming],
  );
  useLayoutEffect(() => {
    if (!pending && returnFocus.current) {
      trigger.current?.focus();
      returnFocus.current = false;
    }
  }, [pending, review, editor, open]);

  function reset() {
    setReview(undefined);
    setEditor(undefined);
    returnFocus.current = true;
  }

  function close() {
    request.current?.abort();
    request.current = null;
    setPending(undefined);
    setBook(undefined);
    setError("");
    reset();
  }

  async function send(
    operation:
      | { kind: "load" }
      | { kind: "preview"; change: TeammateMemoryChange }
      | { kind: "confirm"; review: Review },
  ) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setPending(operation.kind);
    if (operation.kind === "confirm") {
      confirming.current = true;
      onConfirming?.(true);
    }
    try {
      const response =
        operation.kind === "load"
          ? await getTeammateMemory(target, signal)
          : operation.kind === "preview"
            ? await previewTeammateMemory(target, operation.change, signal)
            : await confirmTeammateMemory(target, operation.review.body, signal);
      if (signal.aborted) return;
      const data = readBook(response, target);
      if (operation.kind === "preview" && book) {
        setReview(reviewChange(book, data, operation.change));
      } else {
        if (data.preview_digest) throw new Error("Unexpected preview");
        setBook(data);
        if (operation.kind === "confirm") reset();
      }
    } catch (cause) {
      if (signal.aborted) return;
      // Discard the old notebook as well: a failed request can mean the
      // teammate or membership has been removed. Never echo server details.
      setBook(undefined);
      reset();
      const status = cause instanceof ApiError ? cause.status : 0;
      setError(
        status === 404
          ? "Private memory is unavailable for this teammate."
          : status === 409
            ? "Memory, membership or preview changed. Reopen private memory and review again."
            : status === 400
              ? "Invalid change. Reopen private memory and check the text and expiry."
              : operation.kind === "confirm"
                ? "Could not confirm the change. Reopen private memory to check before trying again."
                : "Could not load private memory. Close and reopen to try again.",
      );
    } finally {
      if (!signal.aborted) {
        request.current = null;
        // Re-enable the enclosing fieldset in the same commit that returns focus.
        if (confirming.current) {
          confirming.current = false;
          onConfirming?.(false);
        }
        setPending(undefined);
      }
    }
  }

  return (
    <div style={{ minWidth: 0, overflowWrap: "anywhere", color: "var(--t1)", fontSize: 12 }}>
      <button
        ref={trigger}
        type="button"
        className="btn btn-ghost btn-sm"
        aria-label={name}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled || pending === "confirm"}
        onClick={() => (open ? close() : void send({ kind: "load" }))}
      >
        <Icon d={open ? Icons.chevD : Icons.chevR} size={12} /> Private memory
      </button>
      {open && (
        <section
          id={id}
          aria-label={name}
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr)",
            gap: 8,
            padding: "4px 8px",
            lineHeight: 1.5,
          }}
        >
          {pending && (
            <div role="status">
              {pending === "load"
                ? "Loading private memory…"
                : pending === "preview"
                  ? "Preparing preview…"
                  : "Saving change…"}
            </div>
          )}
          {error && <div role="alert">{error}</div>}
          {book && (
            <>
              <div>
                <strong>
                  {label} ·{" "}
                  {target.scope === "personal"
                    ? "Personal"
                    : `Project: ${projectName} · current membership`}
                </strong>
                <div>
                  Visible to operators on this runtime. Saving does not send lessons to a model.
                  Review them separately before using them in a Chat or assignment.
                </div>
                {target.scope === "project" && (
                  <div>
                    Changing responsibility suspends lessons until corrected. Removing this teammate
                    deletes these lessons.
                  </div>
                )}
              </div>
              {review ? (
                <ReviewChange
                  review={review}
                  pending={!!pending}
                  onCancel={reset}
                  onConfirm={() => void send({ kind: "confirm", review })}
                />
              ) : editor ? (
                <LessonEditor
                  book={book}
                  lesson={editor === "add" ? undefined : editor}
                  pending={!!pending}
                  onCancel={reset}
                  onPreview={(change) => void send({ kind: "preview", change })}
                />
              ) : (
                <LessonList
                  book={book}
                  pending={!!pending}
                  onEdit={setEditor}
                  onPreview={(change) => void send({ kind: "preview", change })}
                />
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

function Version({ value, saved = false }: { value: TeammateLessonVersion; saved?: boolean }) {
  return (
    <div>
      <div style={{ whiteSpace: "pre-wrap", color: "var(--t0)" }}>{value.text}</div>
      <div style={{ color: "var(--t2)" }}>
        Operator{saved && ` · ${formatAbsoluteTime(value.created_at)}`} ·{" "}
        {value.expires_at ? `Expires ${formatAbsoluteTime(value.expires_at)}` : "No expiry"}
        {value.reusable
          ? " · Approved for reuse across projects by this teammate"
          : " · No cross-project reuse"}
      </div>
    </div>
  );
}

type ChangeProps = {
  book: Notebook;
  pending: boolean;
  onPreview: (change: TeammateMemoryChange) => void;
};

function LessonList({
  book,
  pending,
  onEdit,
  onPreview,
}: ChangeProps & {
  onEdit: (lesson: TeammateLesson | "add") => void;
}) {
  return (
    <>
      {!book.lessons.length && <div role="status">No saved lessons yet.</div>}
      {book.lessons.length >= 20 ? (
        <div>20 lesson limit reached. Forget a lesson to add another.</div>
      ) : (
        <button
          type="button"
          className="btn btn-sm"
          style={{ justifySelf: "start" }}
          disabled={pending}
          onClick={() => onEdit("add")}
        >
          Add lesson
        </button>
      )}
      {book.lessons.map((lesson, i) => {
        const { versions, status, id } = lesson;
        const action = status === "saved" ? "pause" : status === "paused" ? "resume" : undefined;
        const preview = (action: "pause" | "resume" | "forget") =>
          onPreview({ action, lesson_id: id, expected_revision: book.revision });
        return (
          <div key={id} style={{ borderTop: "1px solid var(--border)", paddingTop: 6 }}>
            <strong>
              Lesson {i + 1} · {statusLabel[status]}
            </strong>
            <Version value={versions[versions.length - 1]} saved />
            {(status === "expired" || status === "needs_review") && (
              <div>Correct this lesson to use it again.</div>
            )}
            {versions.length > 1 && (
              <details>
                <summary style={{ cursor: "pointer", paddingBlock: 4 }}>
                  Previous versions ({versions.length - 1})
                </summary>
                {versions.slice(0, -1).map((version, index) => (
                  <Version key={index} value={version} saved />
                ))}
              </details>
            )}
            {versions.length >= 10 && <div>10 version limit reached.</div>}
            <div style={actions}>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label={`Correct lesson ${i + 1}`}
                disabled={pending || versions.length >= 10}
                onClick={() => onEdit(lesson)}
              >
                Correct
              </button>
              {action && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`${action === "pause" ? "Pause" : "Resume"} lesson ${i + 1}`}
                  disabled={pending}
                  onClick={() => preview(action)}
                >
                  {action === "pause" ? "Pause" : "Resume"}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label={`Forget lesson ${i + 1}`}
                disabled={pending}
                onClick={() => preview("forget")}
              >
                Forget
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}

function localExpiry(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}

function LessonEditor({
  book,
  lesson,
  pending,
  onCancel,
  onPreview,
}: ChangeProps & {
  lesson?: TeammateLesson;
  onCancel: () => void;
}) {
  const current = lesson?.versions.at(-1);
  const [text, setText] = useState(current?.text ?? "");
  const [expires, setExpires] = useState(localExpiry(current?.expires_at));
  const [reusable, setReusable] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const byteHint = useId();
  useLayoutEffect(() => input.current?.focus(), []);
  const bytes = new TextEncoder().encode(text).length;
  const validText = bytes <= 1024 && !!text.trim();
  const validExpiry = !expires || new Date(expires).getTime() > Date.now();
  function preview() {
    if (!validText || !validExpiry) return;
    onPreview({
      ...(lesson
        ? { action: "correct" as const, lesson_id: lesson.id }
        : { action: "add" as const }),
      expected_revision: book.revision,
      text,
      ...(expires && { expires_at: new Date(expires).toISOString() }),
      ...(book.scope === "personal" && { reusable }),
    });
  }
  return (
    <>
      <strong>{lesson ? "Correct lesson" : "Add lesson"}</strong>
      <label>
        Lesson text
        <textarea
          ref={input}
          className="input"
          style={{ width: "100%", resize: "vertical" }}
          rows={4}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={byteHint}
          disabled={pending}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <div id={byteHint}>{bytes} / 1024 bytes · Required</div>
      <label>
        Expires (local time)
        <input
          type="datetime-local"
          step="1"
          className="input"
          style={{ width: "100%", minWidth: 0 }}
          disabled={pending}
          value={expires}
          onChange={(event) => setExpires(event.target.value)}
        />
      </label>
      {!validExpiry && <div role="alert">Choose a future expiry or clear it.</div>}
      {book.scope === "personal" && (
        <div>
          <label>
            <input
              type="checkbox"
              checked={reusable}
              disabled={pending}
              onChange={(event) => setReusable(event.target.checked)}
            />{" "}
            Allow reuse across projects by this teammate
          </label>
          <div>
            Approve only general wording you wrote. Nothing is copied or sent automatically.
          </div>
        </div>
      )}
      <div style={actions}>
        <button type="button" className="btn btn-sm" disabled={pending} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={pending || !validText || !validExpiry}
          onClick={preview}
        >
          Preview change
        </button>
      </div>
    </>
  );
}

const effects = {
  add: "Save this new lesson.",
  correct: "Save a new version and mark it saved. Earlier versions stay in history.",
  pause: "Pause this lesson without removing any version.",
  resume: "Return this lesson to saved status.",
  forget: "Permanently delete this lesson and all its versions. This cannot be undone.",
};

function ReviewChange({
  review,
  pending,
  onCancel,
  onConfirm,
}: {
  review: Review;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => heading.current?.focus(), []);
  const {
    before,
    after,
    body: { action },
  } = review;
  return (
    <>
      <h4 ref={heading} tabIndex={-1} style={{ margin: 0 }}>
        Review memory change
      </h4>
      {before && (
        <div>
          <strong>
            Current · {statusLabel[before.status]} · {before.versions.length}{" "}
            {before.versions.length === 1 ? "version" : "versions"}
          </strong>
          <Version value={before.versions[before.versions.length - 1]} saved />
        </div>
      )}
      {after && (
        <div>
          <strong>After confirmation · {statusLabel[after.status]}</strong>
          <Version value={after.versions[after.versions.length - 1]} />
        </div>
      )}
      <div>{effects[action]}</div>
      <div style={actions}>
        <button type="button" className="btn btn-sm" disabled={pending} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className={action === "forget" ? "btn btn-sm btn-danger" : "btn btn-sm btn-primary"}
          disabled={pending}
          onClick={onConfirm}
        >
          Confirm {action === "correct" ? "correction" : action}
        </button>
      </div>
    </>
  );
}
