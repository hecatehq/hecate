import { useId, useLayoutEffect, useRef, useState } from "react";

import { useProvidersAndModels } from "../../app/state/providersAndModels";
import { ApiError, previewTeammateBenchmark, runTeammateBenchmark } from "../../lib/api";
import { verifiedRecallData } from "../../lib/teammate-recall";
import type { ModelRecord } from "../../types/model";
import type {
  TeammateBenchmarkInput,
  TeammateBenchmarkPreview,
  TeammateBenchmarkResponse,
  TeammateOutcomeTarget,
} from "../../types/teammate";
import { DropdownPicker } from "./DropdownPicker";
import { Icon, Icons } from "./Icons";

type Props = {
  label: string;
  target: TeammateOutcomeTarget;
  notebookGeneration?: number;
  notebookPending?: boolean;
};
type Cases = TeammateBenchmarkInput["cases"];
type Report = TeammateBenchmarkResponse["data"];
type Stage =
  | { step: "edit"; error?: string }
  | { step: "previewing"; generation: number }
  | { step: "running" }
  | {
      step: "review";
      generation: number;
      expiresAt: number;
      preview: TeammateBenchmarkPreview["data"];
    }
  | { step: "results"; report: Report };

const expiredReview = {
  step: "edit",
  error: "Review expired. Review the current lessons again.",
} as const;
const actions = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 } as const;
const stack = {
  display: "grid",
  gap: 6,
  minWidth: 0,
  gridTemplateColumns: "minmax(0, 1fr)",
} as const;
const checks = { pass: "Pass", fail: "Fail", inconclusive: "Inconclusive", not_run: "Not run" };
const stops = {
  changed: "Lessons, membership or model changed. Review again.",
  unavailable: "The model couldn’t complete the comparison.",
  limit: "The comparison reached its limit.",
};

function localRoutes(models: ModelRecord[]) {
  return models.flatMap(({ id, metadata }) => {
    const provider = metadata?.provider;
    const ready = metadata?.readiness;
    if (
      metadata?.provider_kind !== "local" ||
      !provider ||
      !id ||
      [provider, id].some(
        (v) => v.trim() !== v || v.toLowerCase() === "auto" || /[\p{Cc}\p{Bidi_Control}]/u.test(v),
      ) ||
      (ready && (!ready.ready || ready.routing_ready === false))
    )
      return [];
    return [
      { value: JSON.stringify([provider, id]), label: provider + " · " + id, provider, model: id },
    ];
  });
}

function casesError(cases: Cases) {
  const size = (value: string) => new TextEncoder().encode(value).length;
  for (const { question, expected } of cases) {
    if (size(question) > 1024 || size(expected) > 256)
      return "Limit each question to 1,024 bytes and each answer to 256 bytes.";
    if (/[\p{Cc}\p{Bidi_Control}\p{Cs}]/u.test((question + expected).replaceAll(/[\t\n]/g, "")))
      return "Remove control characters before reviewing.";
  }
  const questions = cases.map((item) => item.question).filter(Boolean);
  if (new Set(questions).size !== questions.length)
    return "Choose a different question for each case.";
}

function verifiedReport(
  { object, data }: TeammateBenchmarkResponse,
  target: TeammateOutcomeTarget,
  input: TeammateBenchmarkInput,
) {
  if (
    object !== "teammate_benchmark" ||
    data.teammate_id !== target.teammate_id ||
    data.scope !== target.scope ||
    data.project_id !== target.project_id ||
    data.membership_revision !== target.membership_revision ||
    data.provider !== input.provider ||
    data.model !== input.model ||
    !Array.isArray(data.results) ||
    data.results.length !== input.cases.length ||
    (data.stop_reason !== undefined &&
      (typeof data.stop_reason !== "string" || !Object.hasOwn(stops, data.stop_reason))) ||
    data.results.some((pair) =>
      [pair.without, pair.with].some(
        (check) =>
          typeof check !== "string" ||
          !Object.hasOwn(checks, check) ||
          (!data.stop_reason && check !== "pass" && check !== "fail"),
      ),
    )
  )
    throw new Error("Unverified benchmark");
  return data;
}

export function TeammateBenchmark({ target, label, ...notebook }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div style={{ marginBottom: 8 }}>
      <button
        className="btn btn-ghost btn-sm"
        aria-controls={open ? id : undefined}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon d={open ? Icons.chevD : Icons.chevR} size={12} /> Benchmark lessons
      </button>
      {open && (
        <section
          id={id}
          aria-label={`Benchmark lessons for ${label}`}
          style={{ ...stack, marginBlock: 6, overflowWrap: "anywhere" }}
        >
          <strong>
            {label} · {target.scope === "project" ? "This project" : "Personal"}
          </strong>
          <BenchmarkForm
            key={JSON.stringify([
              target.teammate_id,
              target.project_id,
              target.membership_revision,
            ])}
            target={target}
            {...notebook}
          />
        </section>
      )}
    </div>
  );
}

function BenchmarkForm({ target, notebookGeneration = 0, notebookPending }: Omit<Props, "label">) {
  const routes = localRoutes(useProvidersAndModels().state.models);
  const [choice, setChoice] = useState("");
  const route = routes.find((item) => item.value === choice);
  const [draft, setDraft] = useState<Cases>([{ question: "", expected: "" }]);
  const cases = draft.map(({ question, expected }) => ({
    question: question.trim(),
    expected: expected.trim(),
  }));
  const [stage, setStage] = useState<Stage>({ step: "edit" });
  const pending = useRef<AbortController | null>(null);
  const busy = stage.step === "previewing" || stage.step === "running";
  const issue = casesError(cases);
  const valid =
    route && !notebookPending && !issue && cases.every((item) => item.question && item.expected);
  const panel = useRef<HTMLDivElement>(null);
  const lastQuestion = useRef<HTMLTextAreaElement>(null);
  const previousCount = useRef(draft.length);
  useLayoutEffect(() => {
    if (previousCount.current !== draft.length) lastQuestion.current?.focus();
    previousCount.current = draft.length;
  }, [draft.length]);

  useLayoutEffect(() => () => pending.current?.abort(), []);
  useLayoutEffect(() => {
    // Catalog refreshes can invalidate a review, but cannot undo completed calls.
    if (choice && !route) {
      setChoice("");
      if (stage.step === "results" || (stage.step === "edit" && stage.error)) return;
      pending.current?.abort();
      pending.current = null;
      setStage({
        step: "edit",
        error:
          stage.step === "running"
            ? "Comparison interrupted. Calls may have reached the provider. Review again before repeating."
            : "Model unavailable. Choose a local model and review again.",
      });
    } else if (
      (stage.step === "previewing" || stage.step === "review") &&
      (stage.generation !== notebookGeneration || notebookPending)
    ) {
      pending.current?.abort();
      pending.current = null;
      setStage({ step: "edit", error: "Private memory may have changed. Review again." });
    }
  }, [choice, route, stage, notebookGeneration, notebookPending]);

  useLayoutEffect(() => {
    if (stage.step !== "review") return;
    const remaining = stage.expiresAt - Date.now();
    if (remaining <= 0) {
      setStage(expiredReview);
      return;
    }
    const timer = window.setTimeout(() => {
      setStage((current) => (current === stage ? expiredReview : current));
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [stage]);

  async function submit() {
    if (!valid || pending.current || (stage.step !== "edit" && stage.step !== "review")) return;
    const run = stage.step === "review";
    if (run && Date.now() >= stage.expiresAt) {
      setStage(expiredReview);
      return;
    }
    const token = run ? stage.preview.review_token : undefined;
    if (run && !token) return;
    const request = new AbortController();
    pending.current = request;
    const input = { provider: route.provider, model: route.model, cases };
    setStage(token ? { step: "running" } : { step: "previewing", generation: notebookGeneration });
    panel.current?.focus();
    try {
      if (token) {
        const result = await runTeammateBenchmark(
          target,
          { ...input, review_token: token },
          request.signal,
        );
        if (!request.signal.aborted)
          setStage({ step: "results", report: verifiedReport(result, target, input) });
      } else {
        const expiresAt = Date.now() + 5 * 60_000;
        const result = await previewTeammateBenchmark(target, input, request.signal);
        if (request.signal.aborted) return;
        if (result.object !== "teammate_benchmark_preview") throw new Error("Unverified preview");
        const preview = verifiedRecallData(
          result.data,
          target,
          input.provider,
          input.model,
          "benchmark",
        );
        setStage({ step: "review", generation: notebookGeneration, expiresAt, preview });
      }
    } catch (error) {
      if (request.signal.aborted) return;
      setStage({
        step: "edit",
        error:
          error instanceof ApiError && error.status === 409
            ? "Review expired or changed. Check this teammate and review again."
            : error instanceof ApiError && error.status === 429
              ? "Benchmark busy. Review again later."
              : token
                ? "No verified result. Calls may have reached the provider. Review again before repeating."
                : "Could not verify the preview. Check the local model and membership.",
      });
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  if (!routes.length && stage.step === "edit")
    return (
      <>
        {stage.error && <div role="alert">{stage.error}</div>}
        <div role="status">Connect a local model in Connections to benchmark lessons.</div>
      </>
    );
  const edit = () => {
    setStage({ step: "edit" });
    panel.current?.focus();
  };
  return (
    <div ref={panel} tabIndex={-1} style={stack}>
      {stage.step === "edit" ? (
        <>
          <div>
            Ask up to three questions with and without lessons. Use short, exact answers. This won’t
            change memory or work history.
          </div>
          <DropdownPicker
            ariaLabel="Benchmark model"
            options={routes}
            value={choice}
            onChange={setChoice}
            placeholder="Choose local model"
            buttonStyle={{ width: "100%", maxWidth: "100%" }}
          />
          {draft.map((item, index) => (
            <div key={index} style={stack}>
              {(["question", "expected"] as const).map((field) => (
                <label key={field}>
                  {field === "question" ? "Question" : "Expected answer"} {index + 1}
                  <textarea
                    ref={
                      field === "question" && index === draft.length - 1 ? lastQuestion : undefined
                    }
                    className="input"
                    rows={field === "question" ? 2 : 1}
                    style={{ resize: "vertical" }}
                    autoComplete="off"
                    spellCheck={false}
                    value={item[field]}
                    onChange={(event) =>
                      setDraft(
                        draft.map((entry, i) =>
                          i === index ? { ...item, [field]: event.target.value } : entry,
                        ),
                      )
                    }
                  />
                </label>
              ))}
            </div>
          ))}
          <div style={actions}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={draft.length === 3}
              onClick={() => setDraft([...draft, { question: "", expected: "" }])}
            >
              Add case
            </button>
            {draft.length > 1 && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setDraft(draft.slice(0, -1))}
              >
                Remove last case
              </button>
            )}
          </div>
          {(issue || stage.error) && <div role="alert">{issue || stage.error}</div>}
          <div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!valid}
              onClick={() => void submit()}
            >
              Review benchmark
            </button>
          </div>
        </>
      ) : (
        <>
          <strong>
            {stage.step === "results"
              ? `${stage.report.provider} · ${stage.report.model}`
              : route?.label}
          </strong>
          {busy && (
            <div role="status">
              {stage.step === "running"
                ? "Running comparison… Closing stops the request, but calls may already have reached the provider."
                : "Preparing review…"}
            </div>
          )}
          {stage.step === "review" && (
            <>
              {cases.map(({ question, expected }, index) => (
                <div key={question} style={{ whiteSpace: "pre-wrap" }}>
                  <strong>Case {index + 1}</strong> · {question}
                  {"\n"}Expected: {expected}
                </div>
              ))}
              <LessonReview preview={stage.preview} calls={cases.length * 2} />
            </>
          )}
          {stage.step === "results" && <ReportView report={stage.report} cases={cases} />}
          {!busy && (
            <div style={actions}>
              <button type="button" className="btn btn-sm" onClick={edit}>
                Edit cases
              </button>
              {stage.step === "review" && stage.preview.review_token && route && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void submit()}
                >
                  Run benchmark
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function LessonReview({
  preview,
  calls,
}: {
  preview: TeammateBenchmarkPreview["data"];
  calls: number;
}) {
  const lessons = preview.lessons.filter((item) => item.selected);
  if (!lessons.length)
    return (
      <div role="status">
        No eligible lessons. Check Private memory before running a comparison.
      </div>
    );
  return (
    <>
      <strong role="status">
        {lessons.length} selected · Up to {calls} model calls
      </strong>
      {lessons.map((item) => (
        <div key={item.scope + ":" + item.id} style={{ whiteSpace: "pre-wrap" }}>
          {item.scope === "project"
            ? "Project"
            : item.reason === "reusable"
              ? "Reusable personal"
              : "Personal"}{" "}
          · v{item.version}
          {"\n"}
          {item.text}
        </div>
      ))}
      <div>
        The provider receives each question twice, once with these lessons. Expected answers stay in
        Hecate. No tools or workspace. A local provider may still use the network or charge fees.
      </div>
      <div>Review valid for five minutes, once only.</div>
    </>
  );
}

function ReportView({ report, cases }: { report: Report; cases: Cases }) {
  const wins = report.results.filter(
    (pair) => pair.without === "fail" && pair.with === "pass",
  ).length;
  const regressions = report.results.filter(
    (pair) => pair.without === "pass" && pair.with === "fail",
  ).length;
  return (
    <>
      <strong role="status">
        {wins} {wins === 1 ? "win" : "wins"} · {regressions}{" "}
        {regressions === 1 ? "regression" : "regressions"}
      </strong>
      {report.stop_reason && <div role="alert">{stops[report.stop_reason]}</div>}
      {report.results.map((pair, index) => (
        <div
          key={cases[index].question}
          style={{ borderTop: "1px solid var(--border)", paddingTop: 4 }}
        >
          <div style={{ whiteSpace: "pre-wrap" }}>{cases[index].question}</div>
          <div>Without lessons: {checks[pair.without]}</div>
          <div>With lessons: {checks[pair.with]}</div>
        </div>
      ))}
      <div>Exact matches only. A single comparison can vary.</div>
    </>
  );
}
