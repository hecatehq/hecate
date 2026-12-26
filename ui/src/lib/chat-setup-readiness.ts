import type { SelectedModelIssue } from "./provider-issues";
import type { ExternalAgentReadiness } from "./external-agent-readiness";
import type { ModelRecord } from "../types/model";
import type { ProjectRecord } from "../types/project";
import type { ConfiguredProviderRecord, ProviderFilter } from "../types/provider";
import { providerAliasesForKey, providerKeyMatches } from "./provider-utils";

export type ChatSetupTarget = "agent" | "external_agent";

export type ChatSetupRepairKind =
  | "no_provider"
  | "no_routable_model"
  | "selected_model_not_ready"
  | "teammate_tools_unavailable"
  | "workspace_required"
  | "external_agent_unavailable"
  | "external_agent_setup";

export type ChatSetupRepairAction =
  | "open_connections"
  | "open_project"
  | "choose_workspace"
  | "use_suggested_model"
  | "open_agent_setup";

export type ChatSetupRepairState = {
  kind: ChatSetupRepairKind;
  title: string;
  message: string;
  action: ChatSetupRepairAction;
  actionLabel: string;
  tone: "amber" | "red";
  suggestedModel?: string;
};

export function resolveChatSetupRepairState({
  target,
  hasConfiguredProviders,
  modelRouteUnavailable,
  selectedModelIssue,
  workspace,
  workspaceRequired,
  teammateToolsUnavailable,
  providerFilter,
  selectedAgentID,
  selectedAgentName,
  selectedAgentAvailable,
  anyAgentAvailable,
  externalAgentSetupRequired,
  selectedAgentReadiness,
  newAgentProject,
}: {
  target: ChatSetupTarget;
  hasConfiguredProviders: boolean;
  modelRouteUnavailable: boolean;
  selectedModelIssue: SelectedModelIssue | null;
  workspace: string;
  workspaceRequired?: boolean;
  teammateToolsUnavailable?: boolean;
  providerFilter?: ProviderFilter;
  selectedAgentID?: string;
  selectedAgentName?: string;
  selectedAgentAvailable: boolean;
  anyAgentAvailable: boolean;
  externalAgentSetupRequired: boolean;
  selectedAgentReadiness?: ExternalAgentReadiness;
  // Undefined for a standalone launch or a resumed session. Null means the
  // selected project is missing from this catalog.
  newAgentProject?: ProjectRecord | null;
}): ChatSetupRepairState | null {
  if (target === "external_agent") {
    // A hosted missing-credential response is also `available: false`. Route
    // that real wire shape to its credential repair before the generic local
    // executable/install fallback.
    if (
      externalAgentSetupRequired &&
      selectedAgentReadiness?.kind === "sign_in" &&
      selectedAgentReadiness.launchBlocked
    ) {
      const agent = selectedAgentName || "Selected agent";
      return {
        kind: "external_agent_setup",
        title: externalAgentSetupTitle(agent, selectedAgentReadiness),
        message: externalAgentSetupMessage(selectedAgentID, agent, selectedAgentReadiness),
        action: "open_agent_setup",
        actionLabel: "Open setup",
        tone: "amber",
      };
    }
    if (!anyAgentAvailable || !selectedAgentAvailable) {
      const agent = selectedAgentName || "Selected agent";
      return {
        kind: "external_agent_unavailable",
        title: anyAgentAvailable ? `${agent} is unavailable` : "No available coding agent",
        message: anyAgentAvailable
          ? `Hecate cannot start ${agent} because its CLI or adapter runner is not ready in this environment.`
          : "Install or connect a supported coding agent before starting an External Agent chat.",
        action: "open_connections",
        actionLabel: "Open Connections",
        tone: "amber",
      };
    }
    if (externalAgentSetupRequired) {
      const agent = selectedAgentName || "Selected agent";
      return {
        kind: "external_agent_setup",
        title: externalAgentSetupTitle(agent, selectedAgentReadiness),
        message: externalAgentSetupMessage(selectedAgentID, agent, selectedAgentReadiness),
        action: "open_agent_setup",
        actionLabel: "Open setup",
        tone: "amber",
      };
    }
    if (!workspace.trim()) {
      if (newAgentProject !== undefined) return projectFolderRepair(newAgentProject);
      return workspaceRepair();
    }
    return null;
  }

  const shouldRequireWorkspace = workspaceRequired ?? target === "agent";

  if (target === "agent" && shouldRequireWorkspace && hasConfiguredProviders && !workspace.trim()) {
    return workspaceRepair();
  }

  if (modelRouteUnavailable) {
    return {
      kind: hasConfiguredProviders ? "no_routable_model" : "no_provider",
      title: hasConfiguredProviders ? "No routable model" : "No model provider configured",
      message: hasConfiguredProviders
        ? "Providers are configured, but none currently report a routable model. Start the local provider or refresh Connections after loading a model."
        : "Add a model provider before sending through Hecate.",
      action: "open_connections",
      actionLabel: "Open Connections",
      tone: "amber",
    };
  }

  if (selectedModelIssue) {
    return {
      kind: "selected_model_not_ready",
      title: selectedModelIssue.title,
      message: selectedModelIssue.message,
      action: selectedModelIssue.suggestedModel ? "use_suggested_model" : "open_connections",
      actionLabel: selectedModelIssue.suggestedModel
        ? `Use ${selectedModelIssue.suggestedModel}`
        : "Open Connections",
      tone: "amber",
      suggestedModel: selectedModelIssue.suggestedModel,
    };
  }

  if (teammateToolsUnavailable) {
    return {
      kind: "teammate_tools_unavailable",
      title: "Choose a tool-capable model",
      message:
        providerFilter === "auto"
          ? "Auto needs matching tool support across providers. Choose a specific provider with confirmed tool support or select another model."
          : "Teammates require tools. Choose a model with tool support or check its capabilities in Connections.",
      action: "open_connections",
      actionLabel: "Open Connections",
      tone: "amber",
    };
  }

  if (target === "agent" && shouldRequireWorkspace && !workspace.trim()) {
    return workspaceRepair();
  }

  return null;
}

function externalAgentSetupTitle(agent: string, readiness?: ExternalAgentReadiness): string {
  switch (readiness?.kind) {
    case "approval":
      return `Approve ${agent}`;
    case "changed":
      return `Review ${agent} update`;
    case "billing":
      return `Check ${agent} billing`;
    case "issue":
      return `Check ${agent}`;
    default:
      return `Set up ${agent}`;
  }
}

function externalAgentSetupMessage(
  agentID: string | undefined,
  agent: string,
  readiness?: ExternalAgentReadiness,
): string {
  if (readiness) {
    switch (readiness.kind) {
      case "approval":
      case "changed":
        return (
          readiness.detail ||
          `Review and approve the exact ${agent} app identity in Connections before Hecate runs it.`
        );
      case "sign_in":
        return readiness.signInHint || readiness.detail || `${agent} needs local CLI sign-in.`;
      case "setup":
        return readiness.detail || readiness.setupHint;
      case "billing":
        return (
          readiness.detail ||
          `Check ${agent}'s billing or subscription, then retry the chat. Use Check in Connections after fixing setup.`
        );
      case "issue":
        return (
          readiness.detail || `Retry the chat, or open Connections and use Check again for details.`
        );
      default:
        break;
    }
  }

  switch (agentID) {
    case "cursor_agent":
      return "For new chats, set up Grok Build. Existing Cursor Agent chats need the legacy CLI and cursor-agent login.";
    case "grok_build":
      return "Install the Grok Build CLI in a standard location or on PATH, then run grok login.";
    case "claude_code":
      return "Claude Code needs local CLI sign-in before Hecate can start an External Agent chat.";
    default:
      return `${agent} needs local CLI sign-in before Hecate can start an External Agent chat.`;
  }
}

export function projectFolderRepair(project: ProjectRecord | null): ChatSetupRepairState {
  return {
    kind: "workspace_required",
    title: project ? "Project folder required" : "Project unavailable",
    message: project
      ? "Choose Add folder in Project settings and save, or select No project to work outside this project."
      : "This project is unavailable. Check Projects or select No project to choose a folder.",
    action: "open_project",
    actionLabel: "Open project",
    tone: "amber",
  };
}

function workspaceRepair(): ChatSetupRepairState {
  return {
    kind: "workspace_required",
    title: "Choose a workspace",
    message: "Hecate uses the workspace as the working directory for this chat.",
    action: "choose_workspace",
    actionLabel: "Choose workspace",
    tone: "amber",
  };
}

type ModelSelection = {
  models: ModelRecord[];
  providerFilter: ProviderFilter;
  model: string;
  configuredProviders: ConfiguredProviderRecord[];
};

function matchingModels({ models, providerFilter, model, configuredProviders }: ModelSelection) {
  // Model resolution uses EqualFold: Auto must include case variants even
  // when the picker displayed the spelling from just one provider.
  const modelID = model.trim().toLowerCase();
  if (!modelID) return [];
  const providerAliases = providerAliasesForSelection(providerFilter, configuredProviders);
  return models.filter((entry) => {
    if (entry.id.toLowerCase() !== modelID) return false;
    return !providerAliases || providerKeyMatches(entry.metadata?.provider, providerAliases);
  });
}

function routableModels(selection: ModelSelection) {
  return matchingModels(selection).filter((entry) => {
    const readiness = entry.metadata?.readiness;
    return !readiness || (readiness.ready && readiness.routing_ready !== false);
  });
}

// Like modelcaps.Aggregate, Auto requires agreement on the exact tool mode.
// A manual check is tied to one provider instance and cannot qualify Auto.
export function modelSelectionSupportsTaskMode(selection: ModelSelection): boolean {
  const routes = routableModels(selection);
  const mode = routes[0]?.metadata?.capabilities?.tool_calling;
  if (!toolCallingSupportsTaskMode(mode)) return false;
  if (selection.providerFilter && selection.providerFilter !== "auto") return true;
  return routes.every(({ metadata }) => {
    const caps = metadata?.capabilities;
    if (!caps || caps.tool_calling !== mode) return false;
    // The internal verification-applied flag is not on the wire. Treat the
    // mixed basic result produced by modelapp.applyToolVerification as exact-only.
    return !(
      mode === "basic" &&
      caps.source === "mixed" &&
      caps.tool_verification?.status === "supported"
    );
  });
}

export function modelSelectionHasNoToolCalling(selection: ModelSelection): boolean {
  const matches = matchingModels(selection);
  if (matches.length === 0) return false;
  return matches.every(
    (entry) => !toolCallingSupportsTaskMode(entry.metadata?.capabilities?.tool_calling),
  );
}

export function toolCallingSupportsTaskMode(value?: string): boolean {
  return value === "basic" || value === "parallel";
}

export type ImageInputCapability = "unknown" | "none" | "supported";

export function modelSelectionImageInputCapability(
  selection: ModelSelection,
): ImageInputCapability {
  const matches = routableModels(selection);
  if (matches.length === 0) return "unknown";
  const capabilities = matches.map((entry) =>
    normalizeImageInputCapability(entry.metadata?.capabilities?.image_input),
  );
  if (capabilities.some((capability) => capability === "supported")) return "supported";
  if (capabilities.every((capability) => capability === "none")) return "none";
  return "unknown";
}

export function normalizeImageInputCapability(value?: string): ImageInputCapability {
  if (value === "supported" || value === "none") return value;
  return "unknown";
}

function providerAliasesForSelection(
  providerFilter: ProviderFilter,
  configuredProviders: ConfiguredProviderRecord[],
): Set<string> | null {
  if (!providerFilter || providerFilter === "auto") return null;
  return providerAliasesForKey(providerFilter, configuredProviders);
}
