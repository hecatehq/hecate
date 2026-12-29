import { useId, useLayoutEffect, useRef, useState } from "react";

import { useChat } from "../../app/state/chat";
import { useProvidersAndModels } from "../../app/state/providersAndModels";
import { useSettings } from "../../app/state/settings";
import { teammateProfile } from "../../lib/teammate-profile";
import { ApiError, createTeammate, getAgentPresets, updateTeammate } from "../../lib/api";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { TeammateRecord, TeammateJob } from "../../types/teammate";
import { TeammateProfileField } from "../projects/TeammateProfileField";
import {
  projectWorkFieldLabelStyle,
  projectWorkFieldStyle,
  projectWorkSubtleTextStyle,
} from "../projects/projectWorkModalStyles";
import { InlineError, Modal } from "../shared/ui";

import { teammateModels } from "./teammateModels";

type Props = {
  teammate?: TeammateRecord;
  onClose: (uncertain: boolean) => void;
  onSaved: (item: TeammateRecord) => void;
};

export function TeammateEditor(props: Props) {
  if (props.teammate?.id === "personal") return null;
  if (!props.teammate) return <NewTeammate {...props} />;
  return <EditorForm key={props.teammate.id} {...props} />;
}

function NewTeammate(props: Props) {
  const { models, providers, providerPresets } = useProvidersAndModels().state;
  const { providerFilter, model } = useChat().state;
  const configured = useSettings().state.config?.providers ?? [];
  const routes = teammateModels({
    models,
    providers,
    configured,
    presets: providerPresets,
    providerFilter,
    model,
  });
  return <EditorForm {...props} routes={routes} />;
}

function confirmsJob(data: TeammateRecord, job: TeammateJob) {
  const { preset } = teammateProfile(data);
  return (
    preset &&
    preset.provider_hint === job.provider &&
    preset.model_hint === job.model &&
    !preset.writes_allowed &&
    !preset.network_allowed &&
    !preset.browser_allowed &&
    !preset.browser_interactions_allowed &&
    preset.approval_policy === "require"
  );
}

function EditorForm({
  teammate,
  onClose,
  onSaved,
  routes = [],
}: Props & { routes?: ReturnType<typeof teammateModels> }) {
  const formID = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const jobRef = useRef<HTMLTextAreaElement>(null);
  const [instructions, setInstructions] = useState("");
  const [useProfile, setUseProfile] = useState(Boolean(teammate));
  const [routeKey, setRouteKey] = useState(routes[0]?.key);
  const [retry, setRetry] = useState<TeammateJob>();
  const route = routes.find((entry) => entry.key === routeKey);
  const groups = new Map<string, typeof routes>();
  for (const entry of routes) {
    const group = groups.get(entry.provider);
    if (group) group.push(entry);
    else groups.set(entry.provider, [entry]);
  }
  const [requestID] = useState(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  );
  const mounted = useRef(false);
  const saving = useRef(false);
  const [name, setName] = useState(teammate?.name ?? "");
  const [description, setDescription] = useState(teammate?.description ?? "");
  const [presetID, setPresetID] = useState(teammate?.agent_preset_id ?? "");
  const [presets, setPresets] = useState<AgentPresetRecord[]>();
  const [policyError, setPolicyError] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const close = () => onClose(uncertain);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (!useProfile) return;
    let active = true;
    getAgentPresets()
      .then(({ data }) => {
        if (active) setPresets(data);
      })
      .catch(() => {
        if (!active) return;
        setPresets([]);
        setPolicyError("Could not load work policies. Reopen this form to try again.");
      });
    return () => {
      active = false;
    };
  }, [useProfile]);

  const invalidName = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name.trim());

  const invalid =
    !name.trim() || invalidName || (!useProfile && !retry && (!route || !instructions.trim()));
  const locked = pending || uncertain;

  async function save() {
    if (saving.current || (uncertain && !retry) || invalid) return;
    const job =
      retry ??
      (!useProfile && route
        ? {
            request_id: requestID,
            instructions: instructions.trim(),
            provider: route.provider,
            model: route.model,
          }
        : undefined);
    saving.current = true;
    setPending(true);
    setError("");
    // Omission preserves a saved binding, even if its policy is unavailable.
    // Only an explicit switch to No profile should clear it.
    const payload = {
      name: name.trim(),
      description: description.trim(),
      ...(useProfile &&
        presetID !== (teammate?.agent_preset_id ?? "") && { agent_preset_id: presetID }),
    };
    try {
      const { object, data } = teammate
        ? await updateTeammate(teammate.id, payload)
        : await createTeammate(job ? { name: payload.name, job } : payload);
      if (!mounted.current) return;
      if (
        object !== "teammate" ||
        !data.id?.trim() ||
        data.id !== data.id.trim() ||
        !data.name?.trim() ||
        data.id === "personal" ||
        (job && (data.name !== payload.name || !confirmsJob(data, job))) ||
        (teammate && data.id !== teammate.id)
      ) {
        throw new Error("Unconfirmed teammate identity");
      }
      onSaved(data);
    } catch (cause) {
      if (!mounted.current) return;
      const rejected = cause instanceof ApiError && cause.status === 400;
      // Only a job carries a durable retry key. Freeze the reviewed inputs
      // on a lost acknowledgement and send exactly the same request again.
      const conflict = cause instanceof ApiError && cause.status === 409;
      if (conflict || !rejected || retry) setUncertain(true);
      setRetry(!rejected && !conflict ? job : undefined);
      setPending(false);
      saving.current = false;
      if (conflict || (retry && rejected)) {
        setError("The teammate or policy changed. Close this form and check the directory.");
        return;
      }
      if (job) {
        setError(
          rejected
            ? "Check the name, instructions and model before saving."
            : "Could not confirm the save. Retry to check this exact request.",
        );
        return;
      }
      setError(
        rejected
          ? "Check the name, description and selected work policy before saving."
          : "Could not confirm the save. Check Teammates before trying again.",
      );
    }
  }

  return (
    <Modal
      title={teammate ? "Edit teammate" : "New teammate"}
      dismissible={!pending}
      initialFocusRef={useProfile ? nameRef : jobRef}
      focusToken={pending}
      onClose={close}
      footer={
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <button type="button" className="btn btn-ghost" onClick={close} disabled={pending}>
            Cancel
          </button>
          <button
            type="submit"
            form={formID}
            className="btn btn-primary"
            disabled={pending || (uncertain && !retry) || invalid}
          >
            {pending
              ? "Saving…"
              : retry
                ? "Retry save"
                : teammate
                  ? "Save teammate"
                  : "Create teammate"}
          </button>
        </div>
      }
    >
      <form
        id={formID}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        style={{ display: "grid", gap: 12, minWidth: 0 }}
      >
        {useProfile ? (
          <div style={projectWorkSubtleTextStyle}>
            {teammate
              ? "Changes apply to this teammate in every project on this runtime."
              : "Create a personal teammate with a saved policy or choose No profile to set up later."}
          </div>
        ) : (
          <label style={projectWorkFieldStyle}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>What should this teammate do?</span>
            <textarea
              className="input"
              ref={jobRef}
              rows={3}
              required
              maxLength={2000}
              style={{ resize: "vertical", lineHeight: 1.5, minHeight: 76 }}
              placeholder="Check release notes against merged changes and flag omissions."
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              disabled={locked}
            />
          </label>
        )}
        <label style={projectWorkFieldStyle}>
          <span style={projectWorkFieldLabelStyle}>Name</span>
          <input
            ref={nameRef}
            className="input"
            required
            maxLength={80}
            value={name}
            aria-invalid={invalidName}
            disabled={locked}
            placeholder="Release reviewer"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {invalidName && (
          <InlineError message="Use a single line without control or direction marks." />
        )}
        {useProfile ? (
          <>
            <label style={projectWorkFieldStyle}>
              <span style={projectWorkFieldLabelStyle}>Description</span>
              <textarea
                className="input"
                rows={3}
                maxLength={400}
                value={description}
                disabled={locked}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <TeammateProfileField
              teammate={teammate}
              presets={presets}
              error={policyError}
              value={presetID}
              onChange={setPresetID}
              disabled={locked}
            />
          </>
        ) : (
          <>
            {routes.length || retry ? (
              <label style={{ ...projectWorkFieldStyle, minWidth: 0 }}>
                <span
                  style={{
                    display: "flex",
                    gap: 8,
                    justifyContent: "space-between",
                    alignItems: "baseline",
                  }}
                >
                  <span id={formID + "-model"} style={projectWorkFieldLabelStyle}>
                    Default model
                  </span>
                  <span
                    id={formID + "-provider"}
                    style={{
                      ...projectWorkSubtleTextStyle,
                      textAlign: "right",
                      overflowWrap: "anywhere",
                    }}
                  >
                    {route?.label ?? retry?.provider}
                  </span>
                </span>
                <select
                  aria-labelledby={formID + "-model"}
                  aria-describedby={formID + "-provider"}
                  title={route?.model}
                  className="input"
                  style={{ minWidth: 0, textOverflow: "ellipsis" }}
                  required
                  disabled={locked}
                  value={route?.key ?? ""}
                  onChange={(event) => setRouteKey(event.target.value)}
                >
                  {!route && (
                    <option value="" disabled>
                      {retry?.model ?? "Choose a model"}
                    </option>
                  )}
                  {Array.from(groups, ([provider, options]) => (
                    <optgroup key={provider} label={options[0].label}>
                      {options.map((entry) => (
                        <option key={entry.key} value={entry.key}>
                          {entry.model}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            ) : (
              <div role="status" style={projectWorkSubtleTextStyle}>
                Named teammates need a tool-capable cloud or local model. Add one in Connections.
                Coding agents can power Hecate directly.
              </div>
            )}
            <div style={projectWorkSubtleTextStyle}>
              New conversations use this model by default. Saving creates a read-only Work policy.
              Tools require approval. Browser and tool network access are off.
            </div>
          </>
        )}
        {!teammate && (
          <button
            type="button"
            className="btn btn-ghost"
            style={{ justifySelf: "start", whiteSpace: "normal", height: "auto" }}
            disabled={locked}
            onClick={() => {
              setError("");
              setPolicyError("");
              setPresets(undefined);
              setPresetID("");
              setUseProfile(!useProfile);
            }}
          >
            {useProfile ? "Write new instructions" : "Use a saved profile or set up later"}
          </button>
        )}
        {error && <InlineError message={error} />}
      </form>
    </Modal>
  );
}
