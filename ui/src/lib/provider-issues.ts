import type { ModelRecord } from "../types/model";
import type { ConfiguredProviderRecord, ProviderRecord } from "../types/provider";
import { toolCallingSupportsTaskMode } from "./chat-setup-readiness";
import { providerAliasesForKey, providerDisplayName, providerKeyMatches } from "./provider-utils";

export type LocalProviderIssue = {
  provider: string;
  model: string;
  message: string;
  command?: string;
};

export type SelectedModelIssue = {
  title: string;
  message: string;
  providerLabel: string;
  model: string;
  suggestion?: { provider: string; model: string; label: string };
  details: Array<{ label: string; value: string }>;
  steps: string[];
};

export function buildLocalProviderIssue(provider: ProviderRecord): LocalProviderIssue | null {
  if (provider.kind !== "local" || !provider.default_model) {
    return null;
  }
  if (provider.models?.includes(provider.default_model)) {
    return null;
  }

  const issue: LocalProviderIssue = {
    provider: provider.name,
    model: provider.default_model,
    message:
      "This usually means the model is not installed yet, the local runtime is not fully up, or the provider's model discovery endpoint is returning a different set than your env config expects.",
  };
  if (provider.name === "ollama") {
    issue.command = `ollama pull ${provider.default_model}`;
  }
  return issue;
}

// The gateway's suggestion IDs are hints, not permission to change providers.
// Check the actual picker catalog and keep the exact provider for confirmation.
function replacementRoute(
  model: string,
  models: ModelRecord[],
  configured: ConfiguredProviderRecord[],
  providers: ProviderRecord[],
  needsImage: boolean,
  hints: string[] = [],
): SelectedModelIssue["suggestion"] {
  let best: SelectedModelIssue["suggestion"];
  let rank = hints.length + 1;
  for (const { id, metadata } of models) {
    const readiness = metadata?.readiness;
    if (!id.trim() || id.trim().toLowerCase() === model.trim().toLowerCase()) continue;
    if (!readiness?.ready || readiness.routing_ready === false) continue;
    if (!toolCallingSupportsTaskMode(metadata?.capabilities?.tool_calling)) continue;
    if (needsImage && metadata?.capabilities?.image_input !== "supported") continue;
    // A provider family alias can also be the name of an unsaved runtime.
    // Only the catalog's exact instance can vouch for this model.
    const provider = metadata?.provider;
    if (!provider || provider === "auto") continue;
    const connection = configured.find((entry) => entry.id === provider);
    if (!connection || (connection.kind === "cloud" && !connection.credential_configured)) continue;
    const runtime = providers.find((entry) => entry.name === provider);
    if (runtime?.routing_ready === false || runtime?.credential_ready === false) continue;
    const index = hints.indexOf(id);
    const priority = index < 0 ? hints.length : index;
    if (priority >= rank) continue;
    rank = priority;
    best = {
      provider,
      model: id,
      label: `Use ${id} via ${providerDisplayName(provider, configured)}`,
    };
    if (rank === 0) break;
  }
  return best;
}

export function buildSelectedModelIssue({
  model,
  providerFilter,
  selectableModels,
  visibleModels = selectableModels,
  runtimeProviders = [],
  needsImage = false,
  configuredProvider,
  configuredProviders = configuredProvider ? [configuredProvider] : [],
  runtimeProvider,
}: {
  model: string;
  providerFilter: string;
  selectableModels: ModelRecord[];
  visibleModels?: ModelRecord[];
  runtimeProviders?: ProviderRecord[];
  needsImage?: boolean;
  configuredProvider?: ConfiguredProviderRecord;
  configuredProviders?: ConfiguredProviderRecord[];
  runtimeProvider?: ProviderRecord;
}): SelectedModelIssue | null {
  if (!model) {
    return null;
  }
  const matchingModels = selectableModels.filter((entry) => entry.id === model);
  const providerAliases = providerAliasesForKey(providerFilter, configuredProviders);
  if (runtimeProvider?.name) {
    providerAliases.add(runtimeProvider.name.toLowerCase());
  }
  const providerMatches =
    providerFilter === "auto"
      ? matchingModels
      : matchingModels.filter((entry) =>
          providerKeyMatches(entry.metadata?.provider, providerAliases),
        );
  const readinessCandidates =
    providerMatches.length > 0
      ? providerMatches
      : matchingModels.filter((entry) => !entry.metadata?.provider);
  if (readinessCandidates.length > 0) {
    const readyCandidate = readinessCandidates.find(
      (entry) =>
        entry.metadata?.readiness?.ready !== false &&
        entry.metadata?.readiness?.routing_ready !== false,
    );
    if (readyCandidate) {
      return null;
    }
    const readiness = readinessCandidates[0]?.metadata?.readiness;
    if (readiness) {
      const providerLabel =
        providerFilter === "auto"
          ? readiness.matched_provider || readiness.provider || "All providers"
          : providerDisplayName(
              providerFilter,
              configuredProviders,
              [],
              runtimeProvider ? [runtimeProvider] : [],
            );
      const details = [
        { label: "Selected model", value: model },
        { label: "Provider route", value: providerLabel },
        { label: "Reason", value: readiness.reason || "not ready" },
      ];
      if (readiness.provider_status) {
        details.push({ label: "Health", value: readiness.provider_status });
      }
      if (readiness.provider_blocked_reason) {
        details.push({ label: "Blocked by", value: readiness.provider_blocked_reason });
      }
      const suggestion = replacementRoute(
        model,
        visibleModels,
        configuredProviders,
        runtimeProviders,
        needsImage,
        readiness.suggested_models,
      );
      const steps = [
        readiness.operator_action ||
          "Check the provider’s credentials and model availability in Connections.",
        "Refresh Connections after making changes.",
      ];
      return {
        title: "Selected model is not ready",
        message: readiness.message || `The selected model "${model}" is not routable right now.`,
        providerLabel,
        model,
        suggestion,
        details,
        steps,
      };
    }
  }
  if (matchingModels.length > 0 && providerFilter === "auto") {
    return null;
  }

  const providerLabel =
    providerFilter === "auto"
      ? "All providers"
      : providerDisplayName(
          providerFilter,
          configuredProviders,
          [],
          runtimeProvider ? [runtimeProvider] : [],
        );
  const isLocal = configuredProvider?.kind === "local" || runtimeProvider?.kind === "local";
  const modelCount =
    runtimeProvider?.model_count ?? runtimeProvider?.models?.length ?? selectableModels.length;
  const details = [
    { label: "Selected model", value: model },
    { label: "Provider route", value: providerLabel },
    { label: "Discovered models", value: modelCount > 0 ? String(modelCount) : "none" },
  ];
  if (runtimeProvider?.status) {
    details.push({ label: "Health", value: runtimeProvider.status });
  }
  if (runtimeProvider?.routing_blocked_reason) {
    details.push({ label: "Blocked by", value: runtimeProvider.routing_blocked_reason });
  }
  if (runtimeProvider?.last_error) {
    details.push({ label: "Last error", value: runtimeProvider.last_error });
  }

  const title =
    providerFilter === "auto"
      ? "Selected model is not routable"
      : "Selected model is not available from this provider";
  const message =
    providerFilter === "auto"
      ? `No configured provider currently reports "${model}". Pick a discovered model or add a provider that serves it.`
      : `${providerLabel} is configured, but it does not currently report "${model}" in model discovery.`;
  const steps =
    providerFilter === "auto"
      ? [
          "Pick a model that appears in the model picker.",
          "Open Connections to inspect discovery, health, routing readiness, and credential state.",
          "If the model should be served locally, start the local provider and refresh Connections.",
        ]
      : isLocal
        ? [
            "Start the local provider app or server.",
            `Pull or load ${model} in that provider, or pick one of its discovered models.`,
            "Refresh Connections to update the discovered model list.",
          ]
        : [
            "Check provider credentials and account model access.",
            "Pick a model that appears in the model picker, or add a provider that serves this model.",
            "Open Connections to inspect health, discovery, and routing readiness.",
          ];

  return { title, message, providerLabel, model, details, steps };
}
