import { useId } from "react";

import {
  isHecateChatPreset,
  teammatePermissions,
  teammateProfile,
} from "../../lib/teammate-profile";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { TeammateRecord } from "../../types/teammate";
import { InlineError } from "../shared/ui";
import {
  projectWorkFieldLabelStyle,
  projectWorkFieldStyle,
  projectWorkSubtleTextStyle,
} from "./projectWorkModalStyles";

export function TeammateProfileLabel({ teammate }: { teammate: TeammateRecord }) {
  const { detail, disabled } = teammateProfile(teammate);
  if (!detail) return null;
  return (
    <div style={{ ...projectWorkSubtleTextStyle, color: disabled ? "var(--amber)" : "var(--t2)" }}>
      {detail}
    </div>
  );
}

export function TeammateProfileField({
  teammate,
  presets,
  error,
  value,
  onChange,
  disabled,
}: {
  teammate?: TeammateRecord;
  presets: AgentPresetRecord[] | undefined;
  error: string;
  value: string;
  onChange: (id: string) => void;
  disabled: boolean;
}) {
  const id = useId();
  const savedID = teammate?.agent_preset_id;
  const saved = teammate && teammateProfile(teammate).preset;
  // The directory resolves the saved binding. A stale catalog entry must not
  // make an unavailable profile look usable, or replace its permissions.
  const choices = (presets ?? []).filter(
    (preset) => preset.id !== savedID && preset.tools_enabled && isHecateChatPreset(preset),
  );
  const selected = value === savedID ? saved : choices.find((preset) => preset.id === value);
  const route = [
    selected?.provider_hint && `provider: ${selected.provider_hint}`,
    selected?.model_hint && `model: ${selected.model_hint}`,
  ].filter(Boolean);
  return (
    <div style={{ ...projectWorkFieldStyle, minWidth: 0 }}>
      <label htmlFor={id} style={projectWorkFieldLabelStyle}>
        Chat profile
      </label>
      <select
        id={id}
        className="input"
        style={{ minWidth: 0, textOverflow: "ellipsis" }}
        aria-describedby={id + "-details"}
        disabled={disabled || (!savedID && !choices.length)}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">No profile</option>
        {savedID && (
          <option value={savedID} disabled={!saved}>
            {saved?.name ?? "Unavailable profile"} ({savedID})
          </option>
        )}
        {choices.map((preset) => (
          <option key={preset.id} value={preset.id}>
            {preset.name} ({preset.id})
          </option>
        ))}
      </select>
      <div id={id + "-details"} style={projectWorkSubtleTextStyle}>
        A Work policy sets instructions and permissions for new personal chats and this teammate’s
        turns in all projects. Assignments are unchanged.
        <div role="status">
          {selected ? (
            <>
              <div>{teammatePermissions(selected)}</div>
              {route.length > 0 && <div>New conversation defaults only · {route.join(" · ")}</div>}
            </>
          ) : value ? (
            <span style={{ color: "var(--amber)" }}>
              Chat profile unavailable. Choose another profile or select No profile to clear it.
            </span>
          ) : !presets ? (
            "Loading work policies…"
          ) : !error && !saved && !choices.length ? (
            "No eligible profiles. In Work policies, enable tools for Hecate Chat or All Hecate work."
          ) : null}
        </div>
      </div>
      {error && <InlineError message={error} />}
    </div>
  );
}
