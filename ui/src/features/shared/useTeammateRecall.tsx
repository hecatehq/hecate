import { useId, useLayoutEffect, useRef, useState } from "react";
import { previewTeammateRecall } from "../../lib/api";
import { lessonReason, verifiedRecall } from "../../lib/teammate-recall";
import type { TeammateOutcomeTarget, TeammateRecallResponse } from "../../types/teammate";

type Props = {
  owner: string;
  target?: TeammateOutcomeTarget;
  provider?: string;
  resolvedProvider?: string;
  model?: string;
  disabled?: boolean;
  chat?: { active: boolean; stale: boolean };
};

type Review = TeammateRecallResponse["data"];
type State = {
  key: string;
  preview?: Review | "loading" | "error";
  useLessons?: boolean;
};

function isExplicitRoute(value?: string): value is string {
  return Boolean(value && value.trim() === value && value.toLowerCase() !== "auto");
}

// Neither the review token nor the private text belongs in session state, drafts or the queue.
export function useTeammateRecall({
  owner,
  target,
  provider,
  resolvedProvider,
  model,
  disabled,
  chat,
}: Props) {
  const id = useId();
  // A recovered draft must not silently resume the old Task. Keep this local
  // choice across failed submissions, route changes and transient errors.
  const freshKey = JSON.stringify([owner, target?.teammate_id]);
  const [freshFor, setFreshFor] = useState<string>();
  const fresh = freshFor === freshKey;
  useLayoutEffect(() => setFreshFor(undefined), [freshKey]);
  const key = JSON.stringify([owner, target, provider, resolvedProvider, model, chat?.stale]);
  const [state, setState] = useState<State>();
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setState(undefined);
    return () => request.current?.abort();
  }, [key]);
  const current = state?.key === key ? state : undefined;
  const preview = current?.preview;
  const token =
    current?.useLessons && typeof preview === "object" ? preview.review_token : undefined;
  const explicit = isExplicitRoute(provider) && isExplicitRoute(model);
  const submitted = () => {
    request.current?.abort();
    setState(undefined);
    if (token && chat?.active) setFreshFor(freshKey);
  };
  async function togglePreview() {
    if (preview) {
      request.current?.abort();
      setState(undefined);
      return;
    }
    if (!target || !explicit || disabled) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ key, preview: "loading" });
    try {
      const result = await previewTeammateRecall(target, { provider, model }, controller.signal);
      if (controller.signal.aborted) return;
      setState({
        key,
        preview: verifiedRecall(result, target, resolvedProvider || provider, model),
      });
    } catch {
      if (!controller.signal.aborted) setState({ key, preview: "error" });
    }
  }
  const mustStartFresh = Boolean(chat?.stale && !fresh);
  const controls = target && (
    <div
      style={{
        display: "grid",
        gap: 5,
        maxWidth: "100%",
        fontSize: 12,
        color: "var(--t1)",
        overflowWrap: "anywhere",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        {chat?.active && !chat.stale && !fresh && (
          <span>Private lessons active for this Task.</span>
        )}
        {mustStartFresh && <span>Private lessons changed. Start fresh to send your draft.</span>}
        {(chat?.active || chat?.stale || fresh) && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={disabled}
            onClick={() => {
              request.current?.abort();
              setState(undefined);
              setFreshFor(fresh ? undefined : freshKey);
            }}
          >
            {fresh ? "Cancel fresh start" : "Start fresh"}
          </button>
        )}
        {!mustStartFresh &&
          (explicit ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={disabled}
              aria-expanded={Boolean(preview)}
              aria-controls={preview ? id : undefined}
              onClick={() => void togglePreview()}
            >
              {preview ? "Close preview" : "Preview private lessons"}
            </button>
          ) : (
            <span>Choose a specific provider and model to preview private lessons.</span>
          ))}
      </div>
      {fresh && !token && (
        <span role="status">
          Your next message starts a new Task with the same files, without previous messages or
          private lessons.
        </span>
      )}
      {preview && (
        <div id={id} style={{ maxHeight: "28vh", overflowY: "auto", display: "grid", gap: 6 }}>
          {preview === "loading" ? (
            <span role="status">Loading private lessons…</span>
          ) : preview === "error" ? (
            <span role="alert">Could not verify this preview. Close it and review again.</span>
          ) : (
            <LessonReview
              preview={preview}
              chat={Boolean(chat)}
              disabled={disabled}
              checked={Boolean(token)}
              onChange={(useLessons) => setState({ key, preview, useLessons })}
            />
          )}
        </div>
      )}
    </div>
  );
  return { controls, submitted, token, fresh, mustStartFresh };
}

function LessonReview({
  preview,
  checked,
  onChange,
  disabled,
  chat,
}: {
  preview: Review;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  chat: boolean;
}) {
  const selected = preview.lessons.filter((lesson) => lesson.selected);
  const withheld = preview.lessons.filter((lesson) => !lesson.selected);
  const reasons = [...new Set(withheld.map((lesson) => lessonReason(lesson.reason)))];
  return (
    <>
      <span>
        {preview.provider} / {preview.model} · {selected.length} selected · {withheld.length}{" "}
        withheld{reasons.length > 0 && `: ${reasons.join(", ")}`}
      </span>
      {selected.map((lesson) => (
        <div key={lesson.scope + lesson.id}>
          <div style={{ color: "var(--t2)" }}>
            {lesson.scope === "project" ? "Project" : "Personal"} · v{lesson.version} ·{" "}
            {lessonReason(lesson.reason)}
          </div>
          <div style={{ whiteSpace: "pre-wrap" }}>{lesson.text}</div>
        </div>
      ))}
      {selected.length > 0 && (
        <>
          <span>
            This provider may be in the cloud. If you opt in, it may receive the selected text and
            repeat it in replies or files. Context limits can reduce what is sent.
            {chat &&
              " Using these lessons starts a new Task with the same files. Follow-ups keep using these lessons until you start fresh."}
          </span>
          <label>
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={(event) => onChange(event.target.checked)}
            />{" "}
            Use these lessons
          </label>
        </>
      )}
    </>
  );
}
