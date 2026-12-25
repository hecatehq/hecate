import { useEffectEvent, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import {
  ApiError,
  confirmTeammateMemory,
  getTeammateMemory,
  previewTeammateMemory,
} from "../../lib/api";
import { formatAbsoluteTime } from "../../lib/format";
import type { TeammateMemoryRequest } from "../../lib/teammate-memory-request";
import type {
  TeammateLesson,
  TeammateLessonVersion,
  TeammateMemoryChange,
  TeammateMemoryResponse,
  TeammateOutcomeTarget,
  TeammateSuggestion,
} from "../../types/teammate";
import { Icon, Icons } from "./Icons";
import { Modal } from "./Overlays";
import {
  LessonSharing,
  ReceivedLesson,
  shareLimit,
  sharingReview,
  validSharing,
  type SharingPeer,
} from "./TeammateSharing";
import { SuggestionEvidence, SuggestionRow, useMemoryExpired } from "./TeammateSuggestions";

type Props = {
  target: TeammateOutcomeTarget;
  label: string;
  projectName?: string;
  peers?: SharingPeer[];
  changingPeer?: string;
  disabled?: boolean;
  onConfirming?: (pending: boolean) => void;
  conversation?: {
    request: TeammateMemoryRequest;
    onClose: () => void;
    onSaved: () => void;
    returnFocusRef?: RefObject<HTMLElement | null>;
  };
};
type Notebook = TeammateMemoryResponse["data"];
type Editor = { lesson?: TeammateLesson; suggestion?: TeammateSuggestion };
type Review = {
  body: TeammateMemoryChange & { preview_digest: string };
  suggestion?: TeammateSuggestion;
  before?: TeammateLesson;
  after?: TeammateLesson;
  recipient?: string;
  endsSharing?: boolean;
};
const actions = { display: "flex", flexWrap: "wrap", gap: 4 } as const;
const statusLabel = {
  saved: "Saved",
  paused: "Paused",
  expired: "Expired",
  needs_review: "Needs review",
};

function readBook(
  response: TeammateMemoryResponse,
  target: TeammateOutcomeTarget,
  peers?: SharingPeer[],
) {
  const { object, data } = response;
  if (
    object !== "teammate_memory" ||
    data.teammate_id !== target.teammate_id ||
    data.scope !== target.scope ||
    data.project_id !== target.project_id ||
    data.membership_revision !== target.membership_revision ||
    typeof data.revision !== "string" ||
    (data.suggestions !== undefined &&
      (target.scope !== "project" ||
        !Array.isArray(data.suggestions) ||
        new Set(data.suggestions.map((item) => item.id)).size !== data.suggestions.length ||
        data.suggestions.some(
          (item) =>
            !item.id?.trim() ||
            !item.text?.trim() ||
            !item.directory?.trim() ||
            !item.manager?.trim() ||
            !Number.isInteger(item.task_count) ||
            item.task_count < 2 ||
            !(Date.parse(item.expires_at) > Date.parse(item.observed_at)),
        ))) ||
    !Array.isArray(data.lessons) ||
    data.lessons.some(
      (lesson) =>
        !lesson.versions.length ||
        lesson.versions.some(
          (v) =>
            v.source !== "operator" ||
            typeof v.text !== "string" ||
            (v.learned &&
              (target.scope !== "project" ||
                !v.package_directory?.trim() ||
                !v.expires_at ||
                !Number.isFinite(Date.parse(v.expires_at)))) ||
            (target.scope === "project" && v.reusable),
        ),
    )
  )
    throw new Error("Unverified memory");
  if (peers && !validSharing(data, peers)) throw new Error("Unverified sharing");
  return data;
}

function reviewChange(
  book: Notebook,
  next: Notebook,
  change: TeammateMemoryChange,
  peers?: SharingPeer[],
): Review {
  if (change.action === "share" || change.action === "retire")
    return sharingReview(book, next, change, peers ?? []);
  const digest = next.preview_digest;
  if ("suggestion_id" in change) {
    const suggestion = book.suggestions?.find((item) => item.id === change.suggestion_id);
    const after = change.action === "accept" ? next.lessons.at(-1) : undefined;
    const version = after?.versions[0];
    if (
      !digest?.trim() ||
      !suggestion ||
      next.revision !== change.expected_revision ||
      next.suggestions?.some((item) => item.id === change.suggestion_id) ||
      (change.action === "dismiss"
        ? next.lessons.length !== book.lessons.length
        : next.lessons.length !== book.lessons.length + 1 ||
          after?.status !== "saved" ||
          after.versions.length !== 1 ||
          !version?.learned ||
          version.package_directory !== suggestion.directory ||
          version.text !== change.text.trim() ||
          version.expires_at !== suggestion.expires_at)
    )
      throw new Error("Unverified suggestion preview");
    return { suggestion, after, body: { ...change, preview_digest: digest } };
  }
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
    endsSharing: !!before && book.shares?.some((share) => share.lesson_id === before.id),
    body: { ...change, preview_digest: digest },
  };
}

export function TeammateMemory(props: Props) {
  // Never carry private text or a pending confirmation into a different membership.
  const { teammate_id, scope, project_id, membership_revision } = props.target;
  const peers = scope === "project" && !props.conversation ? props.peers : undefined;
  const key = JSON.stringify([
    teammate_id,
    scope,
    project_id,
    membership_revision,
    props.disabled,
    // The project catalog can resolve a display name mid-confirmation.
    // Leave the dialog bound to the reviewed identity, not its label.
    props.conversation ? undefined : props.label,
    props.conversation ? undefined : props.projectName,
    peers,
  ]);
  return <MemoryDisclosure key={key} {...props} peers={peers} />;
}

function MemoryDisclosure({
  label,
  projectName,
  peers,
  changingPeer,
  target,
  disabled,
  onConfirming,
  conversation,
}: Props) {
  const id = useId();
  const [book, setBook] = useState<Notebook>();
  const [sharingStale, setSharingStale] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [review, setReview] = useState<Review>();
  const [pending, setPending] = useState<"load" | "preview" | "confirm">();
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const open = !!(book || pending || error);
  const name = `Private memory for ${label}`;
  const confirming = useRef(false);
  const loadConversation = useEffectEvent(() => void send({ kind: "load" }));
  const cancelConfirmation = useEffectEvent(() => onConfirming?.(false));
  const autoLoad = !!conversation && !disabled;
  useLayoutEffect(() => {
    // Strict Mode can immediately retire the first mount. Only open a
    // private notebook for a dialog that still owns the request.
    let active = true;
    if (autoLoad)
      queueMicrotask(() => {
        if (active) loadConversation();
      });
    return () => {
      active = false;
      request.current?.abort();
      request.current = null;
      if (confirming.current) cancelConfirmation();
    };
  }, [autoLoad]);
  // A peer can withdraw a lesson even if its confirmation reply is lost.
  // Retire that source and stale reads without discarding private drafts.
  useLayoutEffect(() => {
    if (!changingPeer) return;
    if (pending === "load") {
      request.current?.abort();
      request.current = null;
      setPending(undefined);
    }
    if (!book) return;
    setSharingStale(true);
    if (book.received?.some((item) => item.source_id === changingPeer)) {
      setBook({
        ...book,
        received: book.received.filter((item) => item.source_id !== changingPeer),
      });
    }
  }, [changingPeer, pending, book]);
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
      const data = readBook(response, target, peers);
      if (operation.kind === "preview" && book) {
        setReview(reviewChange(book, data, operation.change, peers));
      } else {
        if (data.preview_digest) throw new Error("Unexpected preview");
        setBook(data);
        setSharingStale(false);
        if (operation.kind === "confirm") {
          reset();
          conversation?.onSaved();
        } else if (conversation?.request.action === "add" && data.lessons.length < 20) {
          setEditor({});
        }
      }
    } catch (cause) {
      if (signal.aborted) return;
      // Discard the old notebook as well: a failed request can mean the
      // teammate or membership has been removed. Never echo server details.
      setBook(undefined);
      reset();
      const status = cause instanceof ApiError ? cause.status : 0;
      const action =
        operation.kind === "preview"
          ? operation.change.action
          : operation.kind === "confirm"
            ? operation.review.body.action
            : undefined;
      setError(
        status === 400 && action === "share"
          ? `Could not share this lesson. Check the roster and the lesson expiry. Each teammate can send and receive up to ${shareLimit} active shares here.`
          : status === 404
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

  const content = open && (
    <section
      id={id}
      aria-label={name}
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        gap: 8,
        padding: "4px 8px",
        overflowWrap: "anywhere",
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
            {conversation ? (
              <div>Visible to operators on this runtime.</div>
            ) : (
              <div>
                Visible to operators on this runtime. Saving does not send lessons to a model.
                Review them separately before using them in a Chat or assignment.
              </div>
            )}
            {target.scope === "project" && (
              <div>
                Changing responsibility suspends lessons until corrected. Removing this teammate
                deletes these lessons. Either change ends sharing.
              </div>
            )}
          </div>
          {sharingStale && !review && !editor && (
            <div role="status">
              Shared lessons may have changed. Reopen private memory to refresh.
            </div>
          )}
          {review ? (
            <ReviewChange
              review={review}
              pending={!!pending}
              onCancel={conversation?.onClose ?? reset}
              onConfirm={() => void send({ kind: "confirm", review })}
            />
          ) : editor ? (
            <LessonEditor
              book={book}
              {...editor}
              initialText={conversation?.request.text}
              pending={!!pending}
              onCancel={conversation?.onClose ?? reset}
              onPreview={(change) => void send({ kind: "preview", change })}
            />
          ) : (
            <LessonList
              book={book}
              peers={peers}
              request={conversation?.request}
              pending={!!pending}
              onEdit={setEditor}
              onPreview={(change) => void send({ kind: "preview", change })}
            />
          )}
        </>
      )}
    </section>
  );
  if (conversation) {
    return createPortal(
      <Modal
        title="Private memory"
        ariaLabel={name}
        onClose={conversation.onClose}
        returnFocusRef={conversation.returnFocusRef}
        dismissible={pending !== "confirm"}
        footer={
          <span style={{ fontSize: 12, color: "var(--t1)" }}>
            Saving does not send lessons to a model.
            {conversation.request.action !== "add" &&
              " Separate copies and previous disclosures are not changed."}
          </span>
        }
      >
        {content}
      </Modal>,
      document.body,
    );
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
      {content}
    </div>
  );
}

function Version({ value, saved = false }: { value: TeammateLessonVersion; saved?: boolean }) {
  return (
    <div>
      <div style={{ whiteSpace: "pre-wrap", color: "var(--t0)" }}>{value.text}</div>
      <div style={{ color: "var(--t2)" }}>
        {value.learned
          ? `From project work · ${value.package_directory === "." ? "Project root" : value.package_directory + "/"}`
          : "Operator"}
        {saved && ` · ${formatAbsoluteTime(value.created_at)}`} ·{" "}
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
  peers,
  request,
  pending,
  onEdit,
  onPreview,
}: ChangeProps & {
  peers?: SharingPeer[];
  request?: TeammateMemoryRequest;
  onEdit: (lesson: Editor) => void;
}) {
  const [filter, setFilter] = useState(request?.action === "forget" ? request.text : "");
  const query = filter.trim().toLowerCase();
  const matches = book.lessons.map(
    (lesson) => !query || lesson.versions.at(-1)?.text.toLowerCase().includes(query),
  );
  const hasMatch = matches.includes(true);
  if (request?.action === "add")
    return <div>20 lesson limit reached. Forget a lesson to add another.</div>;
  return (
    <>
      {!request && book.suggestions && book.suggestions.length > 0 && (
        <>
          <strong>Suggested from project work</strong>
          {book.suggestions.map((item) => (
            <SuggestionRow
              key={item.id}
              item={item}
              revision={book.revision}
              pending={pending}
              full={book.lessons.length >= 20}
              onEdit={(suggestion) => onEdit({ suggestion })}
              onPreview={onPreview}
            />
          ))}
        </>
      )}
      {peers &&
        book.received?.map((item) => <ReceivedLesson key={item.id} item={item} peers={peers} />)}
      {peers && (book.shares?.length ?? 0) >= shareLimit && (
        <div>{shareLimit} active shares. Stop sharing a lesson to share another.</div>
      )}
      {!book.lessons.length && <div role="status">No saved lessons yet.</div>}
      {request ? (
        book.lessons.length > 0 && (
          <>
            <strong>Choose the exact lesson to {request.action}.</strong>
            <label>
              Find a lesson
              <input
                type="search"
                className="input"
                spellCheck={false}
                style={{ width: "100%" }}
                value={filter}
                autoComplete="off"
                disabled={pending}
                onChange={(event) => setFilter(event.target.value)}
              />
            </label>
            {!hasMatch && <div role="status">No exact matches. Showing all lessons.</div>}
          </>
        )
      ) : book.lessons.length >= 20 ? (
        <div>20 lesson limit reached. Forget a lesson to add another.</div>
      ) : (
        <button
          type="button"
          className="btn btn-sm"
          style={{ justifySelf: "start" }}
          disabled={pending}
          onClick={() => onEdit({})}
        >
          Add lesson
        </button>
      )}
      {book.lessons.map((lesson, i) => {
        if (!matches[i] && hasMatch) return null;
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
            {status === "needs_review" && versions.at(-1)?.learned && (
              <div>The evidence or responsibility changed. This lesson is no longer used.</div>
            )}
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
              {request?.action !== "forget" && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`Correct lesson ${i + 1}`}
                  disabled={pending || versions.length >= 10}
                  onClick={() => onEdit({ lesson })}
                >
                  Correct
                </button>
              )}
              {!request && action && (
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
              {request?.action !== "correct" && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`Forget lesson ${i + 1}`}
                  disabled={pending}
                  onClick={() => preview("forget")}
                >
                  Forget
                </button>
              )}
              {peers && status === "saved" && (
                <LessonSharing
                  book={book}
                  lesson={lesson}
                  number={i + 1}
                  peers={peers}
                  pending={pending}
                  onPreview={onPreview}
                />
              )}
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
  suggestion,
  initialText,
  pending,
  onCancel,
  onPreview,
}: ChangeProps &
  Editor & {
    initialText?: string;
    onCancel: () => void;
  }) {
  const current = lesson?.versions.at(-1);
  const [text, setText] = useState(initialText || current?.text || suggestion?.text || "");
  const expired = useMemoryExpired(suggestion);
  const [expires, setExpires] = useState(localExpiry(current?.expires_at));
  const [reusable, setReusable] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const byteHint = useId();
  useLayoutEffect(() => input.current?.focus(), []);
  const bytes = new TextEncoder().encode(text).length;
  const validText = bytes <= 1024 && !!text.trim();
  const validExpiry = !expires || new Date(expires).getTime() > Date.now();
  function preview() {
    if (!validText || !validExpiry || expired) return;
    if (suggestion) {
      onPreview({
        action: "accept",
        suggestion_id: suggestion.id,
        expected_revision: book.revision,
        text,
      });
      return;
    }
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
      <strong>{suggestion ? "Edit suggestion" : lesson ? "Correct lesson" : "Add lesson"}</strong>
      {suggestion && <SuggestionEvidence item={suggestion} />}
      {current?.learned && (
        <div>Correcting this creates a manual lesson independent of future evidence.</div>
      )}
      {current && initialText && <div>Current: {current.text}</div>}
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
      {suggestion ? (
        expired ? (
          <div role="alert">Suggestion expired. Reopen private memory to refresh.</div>
        ) : (
          <div>Expires with the evidence on {formatAbsoluteTime(suggestion.expires_at)}.</div>
        )
      ) : (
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
      )}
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
          disabled={pending || !validText || !validExpiry || expired}
          onClick={preview}
        >
          Preview change
        </button>
      </div>
    </>
  );
}

const effects = {
  share:
    "Only this version becomes available for review in this project. Sharing does not send it to a model. Correcting, pausing or forgetting the lesson ends sharing.",
  retire:
    "This teammate will no longer be able to recall this version. Previous disclosures cannot be undone.",
  accept: "Save this private project lesson. Conflicting evidence can suspend it.",
  dismiss: "Dismiss without saving. Hecate won’t suggest this again from the same evidence.",
  add: "Save this new lesson.",
  correct: "Save a new version and mark it saved. Earlier versions stay in history.",
  pause: "Pause this lesson without removing any version.",
  resume: "Return this lesson to saved status.",
  forget: "Permanently delete this lesson and all its versions. This cannot be undone.",
};

const confirmationLabels = {
  share: "Confirm sharing",
  retire: "Confirm stop sharing",
  accept: "Confirm acceptance",
  dismiss: "Confirm dismissal",
  add: "Confirm add",
  correct: "Confirm correction",
  pause: "Confirm pause",
  resume: "Confirm resume",
  forget: "Confirm forget",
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
    recipient,
    suggestion,
    body: { action },
  } = review;
  const expired = useMemoryExpired(action === "share" ? before?.versions.at(-1) : suggestion);
  return (
    <>
      <h4 ref={heading} tabIndex={-1} style={{ margin: 0 }}>
        {recipient
          ? `${action === "share" ? "Share" : "Stop sharing"} with ${recipient}?`
          : "Review memory change"}
      </h4>
      {suggestion && (
        <div>
          {suggestion.text !== after?.versions[0].text && <strong>{suggestion.text}</strong>}
          <SuggestionEvidence item={suggestion} />
        </div>
      )}
      {before && (
        <div>
          <strong>
            {recipient
              ? `Lesson · v${before.versions.length}`
              : `Current · ${statusLabel[before.status]} · ${before.versions.length} ${before.versions.length === 1 ? "version" : "versions"}`}
          </strong>
          <Version value={before.versions[before.versions.length - 1]} saved={!recipient} />
        </div>
      )}
      {after && (
        <div>
          <strong>After confirmation · {statusLabel[after.status]}</strong>
          <Version value={after.versions[after.versions.length - 1]} />
        </div>
      )}
      <div>{effects[action]}</div>
      {review.endsSharing && <div>This permanently ends sharing of the current version.</div>}
      {before?.versions.at(-1)?.learned && (action === "correct" || action === "forget") && (
        <div>
          {action === "correct" && "The new version is independent of future evidence. "}
          For lessons from this membership, package manager suggestions for this directory will
          stop.
        </div>
      )}
      {expired && !pending && (
        <div role="alert">
          {recipient ? "Lesson" : "Suggestion"} expired. Reopen private memory to refresh.
        </div>
      )}
      <div style={actions}>
        <button type="button" className="btn btn-sm" disabled={pending} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className={action === "forget" ? "btn btn-sm btn-danger" : "btn btn-sm btn-primary"}
          disabled={pending || expired}
          onClick={onConfirm}
        >
          {confirmationLabels[action]}
        </button>
      </div>
    </>
  );
}
