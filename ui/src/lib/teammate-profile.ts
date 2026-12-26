import type { AgentPresetRecord } from "../types/agent-preset";
import type { ChatAgentPresetSnapshotRecord } from "../types/chat";
import type { TeammateRecord } from "../types/teammate";

type Preview = Omit<
  ChatAgentPresetSnapshotRecord,
  "instructions" | "id" | "name" | "tools_enabled"
>;

export function isHecateChatPreset(preset: AgentPresetRecord): boolean {
  const surface = preset.surface.trim();
  return surface === "any" || surface === "hecate_chat";
}

export function teammatePermissions(preset: Preview): string {
  const permissions = [
    preset.writes_allowed ? "Writes allowed" : "Read-only",
    preset.network_allowed ? "network on" : "network off",
    `approvals: ${preset.approval_policy || "inherit"}`,
  ];
  const grants = [
    preset.browser_allowed && "evidence",
    preset.browser_interactions_allowed && "interaction",
    preset.browser_interactions_allowed &&
      preset.browser_text_entry_allowed &&
      "non-secret text entry",
  ].filter(Boolean);
  if (grants.length) {
    const origins = preset.browser_allowed_origins?.join(", ") || "no origins";
    const approval =
      preset.approval_policy === "block" ? "blocked by approval policy" : "per-call approval";
    permissions.push(`local browser: ${grants.join(", ")} (${origins}; ${approval})`);
  } else permissions.push("browser off");
  return permissions.join(" · ");
}

// The directory preview explains the choice. Only its revision, never the
// preview itself or the preset ID, is sent to authorize the selected profile.
export function teammateProfile(teammate: TeammateRecord) {
  const { agent_preset_id: id, agent_preset: preset, execution_revision: revision } = teammate;
  if (id === undefined && preset === undefined && revision === undefined)
    return { disabled: false };
  if (
    typeof id !== "string" ||
    !id.trim() ||
    preset?.id !== id ||
    typeof preset.name !== "string" ||
    !preset.name.trim() ||
    preset.tools_enabled !== true ||
    typeof preset.writes_allowed !== "boolean" ||
    typeof preset.network_allowed !== "boolean" ||
    typeof revision !== "string" ||
    !revision ||
    revision.trim() !== revision
  ) {
    return { disabled: true, detail: "Chat profile unavailable. Refresh or edit this teammate." };
  }
  const detail = `Chat profile: ${preset.name} · ${teammatePermissions(preset)}`;
  return {
    disabled: false,
    detail,
    title: detail,
    expectedExecutionRevision: revision,
    preset,
  };
}
