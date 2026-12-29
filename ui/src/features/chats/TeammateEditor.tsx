import { useId, useLayoutEffect, useRef, useState } from "react";

import { ApiError, createTeammate, getAgentPresets, updateTeammate } from "../../lib/api";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { TeammateRecord } from "../../types/teammate";
import { TeammateProfileField } from "../projects/TeammateProfileField";
import {
  projectWorkFieldLabelStyle,
  projectWorkFieldStyle,
  projectWorkSubtleTextStyle,
} from "../projects/projectWorkModalStyles";
import { InlineError, Modal } from "../shared/ui";

type Props = {
  teammate?: TeammateRecord;
  onClose: (uncertain: boolean) => void;
  onSaved: (item: TeammateRecord) => void;
};

export function TeammateEditor(props: Props) {
  if (props.teammate?.id === "personal") return null;
  return <EditorForm key={props.teammate?.id} {...props} />;
}

function EditorForm({ teammate, onClose, onSaved }: Props) {
  const formID = useId();
  const nameRef = useRef<HTMLInputElement>(null);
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
      mounted.current = false;
    };
  }, []);

  const invalidName = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name.trim());

  async function save() {
    if (saving.current || uncertain || !name.trim() || invalidName) return;
    saving.current = true;
    setPending(true);
    setError("");
    // Omission preserves a saved binding, even if its policy is unavailable.
    // Only an explicit switch to No profile should clear it.
    const payload = {
      name: name.trim(),
      description: description.trim(),
      ...(presetID !== (teammate?.agent_preset_id ?? "") && { agent_preset_id: presetID }),
    };
    try {
      const { object, data } = teammate
        ? await updateTeammate(teammate.id, payload)
        : await createTeammate(payload);
      if (!mounted.current) return;
      if (
        object !== "teammate" ||
        !data.id?.trim() ||
        data.id !== data.id.trim() ||
        !data.name?.trim() ||
        data.id === "personal" ||
        (teammate && data.id !== teammate.id)
      ) {
        throw new Error("Unconfirmed teammate identity");
      }
      onSaved(data);
    } catch (cause) {
      if (!mounted.current) return;
      const rejected = cause instanceof ApiError && cause.status === 400;
      // Creation has no idempotency key. A lost acknowledgement can hide a
      // successful write, so don't submit a second identity from this form.
      if (!rejected) setUncertain(true);
      setError(
        rejected
          ? "Check the name, description and selected work policy before saving."
          : "Could not confirm the save. Check Teammates before trying again.",
      );
      setPending(false);
      saving.current = false;
    }
  }

  return (
    <Modal
      title={teammate ? "Edit teammate" : "New teammate"}
      dismissible={!pending}
      initialFocusRef={nameRef}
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
            disabled={pending || uncertain || !name.trim() || invalidName}
          >
            {pending ? "Saving…" : teammate ? "Save teammate" : "Create teammate"}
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
        <div style={projectWorkSubtleTextStyle}>
          {teammate
            ? "Changes apply to this teammate in every project on this runtime."
            : "Create a teammate for personal conversations. Add them to projects separately."}
        </div>
        <label style={projectWorkFieldStyle}>
          <span style={projectWorkFieldLabelStyle}>Name</span>
          <input
            ref={nameRef}
            className="input"
            required
            maxLength={80}
            value={name}
            aria-invalid={invalidName}
            disabled={pending}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {invalidName && (
          <InlineError message="Use a single line without control or direction marks." />
        )}
        <label style={projectWorkFieldStyle}>
          <span style={projectWorkFieldLabelStyle}>Description</span>
          <textarea
            className="input"
            rows={3}
            maxLength={400}
            value={description}
            disabled={pending}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <TeammateProfileField
          teammate={teammate}
          presets={presets}
          error={policyError}
          value={presetID}
          onChange={setPresetID}
          disabled={pending}
        />
        {error && <InlineError message={error} />}
      </form>
    </Modal>
  );
}
