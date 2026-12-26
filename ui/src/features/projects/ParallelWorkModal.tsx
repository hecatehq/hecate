import { useRef, useState } from "react";

import { useProvidersAndModels } from "../../app/state/providersAndModels";
import { ApiError, reviewParallelWork, startParallelWork } from "../../lib/api";
import { teammatePermissions } from "../../lib/teammate-profile";
import type {
  ParallelWorkPayload,
  ParallelWorkPreview,
  ParallelWorkResult,
} from "../../types/teammate";
import { InlineError, Modal, ModelPicker, ProviderPicker } from "../shared/ui";
import type { RecurringTaskOptions } from "./RecurringTaskForm";
import { projectErrorMessage } from "./projectDisplay";

type Props = Omit<RecurringTaskOptions, "member" | "label"> & {
  projectID: string;
  members: { id: string; label: string; revision: string }[];
  onOpenTask: (id: string) => void;
  onBack: () => void;
};

const emptyOrder = { revision: "", title: "", prompt: "", preset: "", budget: "" };
const columns = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit,minmax(min(100%, 255px),1fr))",
  gap: 18,
};

function micros(value: string) {
  if (!/^\d+(?:\.\d{1,6})?$/.test(value)) return 0;
  const [whole, fraction = ""] = value.split(".");
  const n = Number(whole + fraction.padEnd(6, "0"));
  return Number.isSafeInteger(n) ? n : 0;
}

export function ParallelWorkModal({
  projectName,
  projectID,
  members,
  roots,
  providerOptions,
  agentPresets,
  agentPresetsError,
  onOpenTask,
  onBack,
}: Props) {
  const { models, providerPresets, providers } = useProvidersAndModels().state;
  const [orders, setOrders] = useState([emptyOrder, emptyOrder]);
  const [root, setRoot] = useState("");
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [review, setReview] = useState<{
    preview: ParallelWorkPreview;
    payload: ParallelWorkPayload;
  }>();
  const [result, setResult] = useState<ParallelWorkResult>();
  const [pending, setPending] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState("");
  const working = useRef(false);
  const sourceRef = useRef<HTMLSelectElement>(null);
  const headingRef = useRef<HTMLDivElement>(null);
  const sources = roots.filter((r) => r.active);
  const policies = (agentPresets ?? []).filter(
    (p) => p.tools_enabled && (p.surface === "any" || p.surface === "hecate_task"),
  );
  // An unscoped ModelPicker returns only an ID. If that ID is unsuitable
  // on any route, require an explicit provider before offering it.
  const unsupported = models.filter((m) => m.metadata?.capabilities?.tool_calling === "none");
  function lacksTools(providerID?: string, modelID?: string) {
    return (
      !!modelID &&
      unsupported.some(
        (m) => m.id === modelID && (!providerID || m.metadata?.provider === providerID),
      )
    );
  }
  const scopedModels = models.filter(
    (m) => (!provider || m.metadata?.provider === provider) && !lacksTools(provider, m.id),
  );
  const pair = orders.map((o) => ({
    teammate_id: members.find((m) => m.revision === o.revision)?.id ?? "",
    expected_membership_revision: o.revision,
    title: o.title.trim(),
    prompt: o.prompt.trim(),
    agent_preset_id: o.preset,
    budget_micros_usd: micros(o.budget),
  }));
  const duplicate = pair[0].prompt && pair[0].prompt === pair[1].prompt;
  const valid =
    projectID &&
    sources.some((r) => r.path === root) &&
    !agentPresetsError &&
    pair[0].teammate_id !== pair[1].teammate_id &&
    !duplicate &&
    pair.every(
      (o) =>
        o.teammate_id &&
        o.title &&
        Array.from(o.title).length <= 120 &&
        o.prompt &&
        new TextEncoder().encode(o.prompt).length <= 8192 &&
        o.budget_micros_usd > 0 &&
        policies.some((p) => p.id === o.agent_preset_id),
    ) &&
    (!provider || model) &&
    (!model || scopedModels.some((m) => m.id === model));

  async function submit() {
    if (working.current || result || unknown || !valid) return;
    working.current = true;
    setPending(true);
    setError("");
    try {
      if (review) {
        const { data } = await startParallelWork(projectID, {
          ...review.payload,
          review_digest: review.preview.review_digest,
        });
        if (!data.group_id || data.tasks.length !== 2 || data.tasks.some((t) => !t.task_id))
          throw new Error();
        setResult(data);
      } else {
        const payload = {
          source_root: root,
          members: pair,
          ...(provider && { requested_provider: provider }),
          ...(model && { requested_model: model }),
        };
        const { data } = await reviewParallelWork(projectID, payload);
        if (
          !data.review_digest ||
          data.tasks.length !== 2 ||
          data.tasks.some(
            (t, i) =>
              t.project_id !== projectID ||
              t.teammate?.teammate_id !== pair[i].teammate_id ||
              t.teammate.membership_revision !== pair[i].expected_membership_revision ||
              !t.agent_preset_tools_enabled ||
              !t.parallel_base_commit ||
              t.parallel_base_commit !== data.tasks[0].parallel_base_commit,
          )
        )
          throw new Error();
        if (data.tasks.some((t) => lacksTools(t.requested_provider, t.requested_model))) {
          setError(
            "A policy default may route to a model without tool calling. Select a provider and a tool-capable model.",
          );
          return;
        }
        setReview({ preview: data, payload });
      }
    } catch (cause) {
      if (review && (!(cause instanceof ApiError) || cause.status >= 500)) {
        setUnknown(true);
        setError("Launch could not be confirmed. Check both Tasks before starting more work.");
      } else {
        setReview(undefined);
        setError(
          projectErrorMessage(
            cause,
            "Could not review this work. Check the roster and Git folder.",
          ),
        );
      }
    } finally {
      working.current = false;
      setPending(false);
    }
  }

  const done = !!result || unknown;
  const preview = review?.preview;
  return (
    <Modal
      title={result ? "Parallel Tasks" : preview ? "Review parallel work" : "Parallel work"}
      width={720}
      onClose={onBack}
      dismissible={!pending}
      initialFocusRef={preview ? headingRef : sourceRef}
      focusToken={done ? "done" : preview ? "review" : "edit"}
      footer={
        <>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={pending}
            onClick={() => {
              if (preview && !done) {
                setReview(undefined);
                setError("");
              } else onBack();
            }}
          >
            {preview && !done ? "Edit" : "Back to roster"}
          </button>
          {!done && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={pending || !valid}
              onClick={() => void submit()}
            >
              {pending
                ? preview
                  ? "Starting…"
                  : "Checking…"
                : preview
                  ? "Start both Tasks"
                  : "Review both Tasks"}
            </button>
          )}
        </>
      }
    >
      <div
        style={{
          display: "grid",
          gap: 14,
          fontSize: 13,
          lineHeight: 1.55,
          overflowWrap: "anywhere",
        }}
      >
        <div ref={headingRef} tabIndex={-1}>
          <strong>{projectName}</strong> · Two private checkouts of the same commit. Nothing merges
          automatically.
        </div>
        <InlineError message={error} />
        {result ? (
          <>
            <div>Open each Task for approvals, progress and patch review.</div>
            {result.tasks.map((t, i) => (
              <div key={t.task_id}>
                <button type="button" className="btn" onClick={() => onOpenTask(t.task_id)}>
                  Open {preview?.tasks[i].title}
                </button>{" "}
                {preview?.tasks[i].teammate?.name} ·{" "}
                {t.status === "admitted" && t.run_id
                  ? "Run admitted"
                  : "Start unconfirmed. Inspect this Task before retrying."}
              </div>
            ))}
          </>
        ) : preview ? (
          <WorkPreview preview={preview} />
        ) : (
          <>
            <label className="field">
              <span className="field-label">Git source</span>
              <select
                ref={sourceRef}
                className="input"
                value={root}
                onChange={(e) => setRoot(e.target.value)}
                disabled={pending}
              >
                <option value="">Choose an active project folder</option>
                {sources.map((r) => (
                  <option key={r.id} value={r.path}>
                    {r.path}
                  </option>
                ))}
              </select>
            </label>
            <div className="field-hint">
              {sources.length
                ? "Only committed files are copied. Choose a repository both agents may read. Copies can remain on disk."
                : "Add an active Git folder in Project settings first."}
            </div>
            {agentPresetsError ? (
              <InlineError message={agentPresetsError} />
            ) : !agentPresets ? (
              <div role="status">Loading policies…</div>
            ) : !policies.length ? (
              <div role="status">Enable tools for a Task policy in Settings → Work policies.</div>
            ) : null}
            <div style={columns}>
              {orders.map((order, i) => {
                const change = (fields: Partial<typeof order>) =>
                  setOrders((rows) =>
                    rows.map((row, index) => (index === i ? { ...row, ...fields } : row)),
                  );
                const long = new TextEncoder().encode(order.prompt.trim()).length > 8192;
                return (
                  <fieldset
                    key={i}
                    disabled={pending}
                    style={{
                      display: "grid",
                      alignContent: "start",
                      gap: 10,
                      minWidth: 0,
                      padding: 0,
                      margin: 0,
                      border: 0,
                    }}
                  >
                    <legend className="kicker" style={{ marginBottom: 8 }}>
                      Task {i + 1}
                    </legend>
                    <label className="field">
                      <span className="field-label">Teammate</span>
                      <select
                        className="input"
                        value={order.revision}
                        onChange={(e) => change({ revision: e.target.value })}
                      >
                        <option value="">Choose a teammate</option>
                        {members.map((m) => (
                          <option
                            key={m.id}
                            disabled={m.revision === orders[1 - i].revision}
                            value={m.revision}
                          >
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span className="field-label">Task title</span>
                      <input
                        className="input"
                        maxLength={120}
                        value={order.title}
                        onChange={(e) => change({ title: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">Instructions</span>
                      <textarea
                        className="input"
                        rows={3}
                        value={order.prompt}
                        onChange={(e) => change({ prompt: e.target.value })}
                      />
                    </label>
                    {long && <InlineError message="Instructions must fit in 8,192 UTF-8 bytes." />}
                    <label className="field">
                      <span className="field-label">Work policy</span>
                      <select
                        className="input"
                        value={order.preset}
                        onChange={(e) => change({ preset: e.target.value })}
                      >
                        <option value="">Choose a Task policy</option>
                        {policies.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span className="field-label">Cost ceiling (USD)</span>
                      <input
                        className="input"
                        inputMode="decimal"
                        value={order.budget}
                        onChange={(e) => change({ budget: e.target.value })}
                      />
                    </label>
                    {order.budget && !micros(order.budget) && (
                      <InlineError message="Use a positive amount with up to six decimal places." />
                    )}
                  </fieldset>
                );
              })}
            </div>
            {duplicate && <InlineError message="Give each teammate distinct instructions." />}
            <div className="field-label">Provider and model for both Tasks</div>
            <div inert={pending} style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <ProviderPicker
                value={provider}
                options={providerOptions}
                includeAuto
                autoValue=""
                autoLabel="Policy defaults"
                onChange={(v) => {
                  setProvider(v);
                  setModel("");
                }}
                triggerWidth={180}
              />
              <ModelPicker
                value={model}
                onChange={setModel}
                models={scopedModels}
                presets={providerPresets}
                runtimeProviders={providers}
                showProvider={!provider}
                includeAll
                allLabel={provider ? "Choose a model" : "Policy defaults"}
                triggerWidth={210}
              />
            </div>
            {unsupported.length > 0 && (
              <div className="field-hint">
                Models without tool calling are hidden. Select a provider to see models supported
                only there.
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

function WorkPreview({ preview }: { preview: ParallelWorkPreview }) {
  return (
    <>
      <div>
        {preview.tasks[0].working_directory}
        <br />
        Base: <code>{preview.tasks[0].parallel_base_commit}</code>
      </div>
      <div style={columns}>
        {preview.tasks.map((t) => (
          <div key={t.teammate?.teammate_id}>
            <strong>
              {t.teammate?.name} · {t.title}
            </strong>
            <p style={{ whiteSpace: "pre-wrap" }}>{t.prompt}</p>
            <div>
              {t.requested_provider || "Auto provider"} · {t.requested_model || "Default model"} ·
              USD {(t.budget_micros_usd ?? 0) / 1_000_000}
            </div>
            <div>
              {t.agent_preset_id} ·{" "}
              {teammatePermissions({
                writes_allowed: !t.sandbox_read_only,
                network_allowed: !!t.sandbox_network,
                approval_policy: t.agent_preset_approval_policy,
                browser_allowed: t.agent_preset_browser_allowed,
                browser_interactions_allowed: t.agent_preset_browser_interactions_allowed,
                browser_text_entry_allowed: t.agent_preset_browser_text_entry_allowed,
                browser_allowed_origins: t.agent_preset_browser_allowed_origins,
              })}
            </div>
            {t.system_prompt && (
              <details>
                <summary>Policy instructions</summary>
                <div style={{ whiteSpace: "pre-wrap" }}>{t.system_prompt}</div>
              </details>
            )}
          </div>
        ))}
      </div>
      <div className="field-hint">
        {preview.queue_workers > 1
          ? "Both Tasks can run concurrently as workers become available."
          : "One worker runs these Tasks in sequence. For overlap, restart with HECATE_TASK_QUEUE_WORKERS=2."}{" "}
        Each starts independently and may need approval.
      </div>
    </>
  );
}
