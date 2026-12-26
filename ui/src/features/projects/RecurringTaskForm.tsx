import { useId, useRef, useState } from "react";

import { useProvidersAndModels } from "../../app/state/providersAndModels";
import { ApiError, createTeammateResponsibility } from "../../lib/api";
import { teammatePermissions } from "../../lib/teammate-profile";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { ProjectRootRecord } from "../../types/project";
import type { TaskRecord } from "../../types/task";
import type { ProjectRosterMemberRecord } from "../../types/teammate";
import { InlineError, Modal, ModelPicker, ProviderPicker, type ProviderOption } from "../shared/ui";
import { projectErrorMessage } from "./projectDisplay";
import { projectWorkSubtleTextStyle } from "./projectWorkModalStyles";

export type RecurringTaskOptions = {
  member: ProjectRosterMemberRecord;
  label: string;
  projectName: string;
  agentPresets?: AgentPresetRecord[];
  agentPresetsError: string;
  roots: ProjectRootRecord[];
  providerOptions: ProviderOption[];
};

export function RecurringTaskForm({
  member,
  label,
  projectName,
  agentPresets,
  agentPresetsError,
  roots,
  providerOptions,
  onBack,
  onCreated,
}: RecurringTaskOptions & { onBack: () => void; onCreated: (task: TaskRecord) => void }) {
  const { models, providerPresets, providers } = useProvidersAndModels().state;
  const formID = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [presetID, setPresetID] = useState("");
  const [root, setRoot] = useState("");
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [budget, setBudget] = useState("");
  const [pending, setPending] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState("");
  const policies = (agentPresets ?? []).filter(
    (p) => p.tools_enabled && (p.surface === "hecate_task" || p.surface === "any"),
  );
  const policy = policies.find((p) => p.id === presetID);
  const sourceRoots = roots.filter((r) => r.active && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(r.path));
  const route = provider || policy?.provider_hint || "";
  const scopedModels = route ? models.filter((m) => m.metadata?.provider === route) : models;
  const modelHint = policy?.model_hint?.trim();
  const matchingModels = models.filter((entry) => entry.id === modelHint);
  const hint =
    !provider ||
    ((!policy?.provider_hint || provider === policy.provider_hint) &&
      (!matchingModels.length ||
        matchingModels.some((entry) => entry.metadata?.provider === provider)))
      ? modelHint
      : undefined;
  const needModel = route && !hint && !model;
  const longTitle = Array.from(title.trim()).length > 120;
  const longPrompt = new TextEncoder().encode(prompt.trim()).byteLength > 8192;
  const micros = Math.round(Number(budget) * 1_000_000);
  const invalidBudget = budget && (!Number.isSafeInteger(micros) || micros <= 0);
  const staleRoot = root && !sourceRoots.some((entry) => entry.path === root);
  const disabled = Boolean(
    !title.trim() ||
    !prompt.trim() ||
    !policy ||
    agentPresetsError ||
    longTitle ||
    longPrompt ||
    invalidBudget ||
    staleRoot ||
    needModel ||
    pending ||
    unknown,
  );

  async function create() {
    if (disabled || submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      const result = await createTeammateResponsibility(member.project_id, member.teammate_id, {
        expected_membership_revision: member.membership_revision,
        title: title.trim(),
        prompt: prompt.trim(),
        agent_preset_id: presetID,
        ...(root && { source_root: root }),
        ...(provider && { requested_provider: provider }),
        ...(model && { requested_model: model }),
        ...(micros && { budget_micros_usd: micros }),
      });
      if (!result.data?.id) throw new Error();
      onCreated(result.data);
    } catch (cause) {
      // Creation has no idempotency key. Do not retry an uncertain POST.
      if (!(cause instanceof ApiError) || cause.status >= 500) {
        setUnknown(true);
        setError(
          "Task creation could not be confirmed. Return to the list and check for the Task before creating another.",
        );
      } else {
        setError(projectErrorMessage(cause, "Could not create the Task."));
      }
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <Modal
      title="New recurring work"
      initialFocusRef={titleRef}
      onClose={onBack}
      dismissible={!pending}
      footer={
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            gap: 8,
            width: "100%",
          }}
        >
          <button type="button" className="btn btn-ghost" onClick={onBack} disabled={pending}>
            Back to list
          </button>
          <button className="btn btn-primary" type="submit" form={formID} disabled={disabled}>
            {pending ? "Creating…" : "Create Task for review"}
          </button>
        </div>
      }
    >
      <form
        id={formID}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <fieldset
          disabled={pending || unknown}
          style={{
            display: "grid",
            gap: 12,
            border: 0,
            minWidth: 0,
            margin: 0,
            padding: 0,
            fontSize: 13,
            overflowWrap: "anywhere",
          }}
        >
          <strong>
            {label} · {projectName}
          </strong>
          <div style={projectWorkSubtleTextStyle}>
            Nothing runs until you start or schedule this Task. Each scheduled run uses a fresh
            managed workspace, without chat history or private lessons.
          </div>
          <label className="field">
            <span className="field-label">Task title</span>
            <input
              ref={titleRef}
              className="input"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          {longTitle && <InlineError message="Use up to 120 characters for the title." />}
          <label className="field">
            <span className="field-label">Instructions for each run</span>
            <textarea
              className="input"
              rows={3}
              required
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          {longPrompt && <InlineError message="Instructions must fit in 8,192 UTF-8 bytes." />}
          <label className="field">
            <span className="field-label">Work policy</span>
            <select
              className="input"
              required
              value={presetID}
              disabled={!policies.length || !!agentPresetsError}
              onChange={(e) => {
                setPresetID(e.target.value);
                setProvider("");
                setModel("");
              }}
            >
              <option value="">Choose a Task policy</option>
              {policies.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                </option>
              ))}
            </select>
          </label>
          {agentPresetsError ? (
            <InlineError message={agentPresetsError} />
          ) : !agentPresets ? (
            <div role="status">Loading policies…</div>
          ) : !policies.length ? (
            <div role="status">
              In Settings → Work policies, enable tools for a Task or Any policy.
            </div>
          ) : (
            <div style={projectWorkSubtleTextStyle}>
              {policy
                ? teammatePermissions(policy)
                : "This Task uses its own policy, not the teammate’s Chat profile."}
            </div>
          )}
          <label className="field">
            <span className="field-label">Workspace source</span>
            <select className="input" value={root} onChange={(e) => setRoot(e.target.value)}>
              <option value="">Empty workspace</option>
              {staleRoot && (
                <option value={root} disabled>
                  Unavailable folder
                </option>
              )}
              {sourceRoots.map((r) => (
                <option key={r.id} value={r.path}>
                  Copy of {r.path}
                </option>
              ))}
            </select>
          </label>
          {root && (
            <div className="field-hint">
              Each scheduled run copies the folder without .git. Copies can remain on disk. Ignored
              and untracked files can include secrets. Only choose a folder the agent may read.
            </div>
          )}
          <div className="field">
            <span className="field-label">Provider &amp; model</span>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <ProviderPicker
                value={provider}
                options={providerOptions}
                includeAuto
                autoValue=""
                autoLabel={policy?.provider_hint || "Any provider"}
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
                showProvider={!route}
                includeAll
                allLabel={hint || (route ? "Choose a model" : "Runtime default")}
                triggerWidth={210}
              />
            </div>
            {needModel && <span className="field-hint">Choose a model for this provider.</span>}
          </div>
          <label className="field">
            <span className="field-label">Cost ceiling per run (USD, optional)</span>
            <span className="field-hint">
              Required for automatic report reviews. Choose a read-only policy without network or
              browser access.
            </span>
            <input
              className="input"
              type="number"
              min="0.000001"
              step="0.000001"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
            />
          </label>
          {invalidBudget && (
            <InlineError message="Enter a positive amount with up to six decimal places." />
          )}
          <InlineError message={error} />
        </fieldset>
      </form>
    </Modal>
  );
}
