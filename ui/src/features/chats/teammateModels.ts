import { toolCallingSupportsTaskMode } from "../../lib/chat-setup-readiness";
import {
  configuredProviderForKey,
  providerDisplayName,
  runtimeProviderForConfigured,
} from "../../lib/provider-utils";
import type { ModelRecord } from "../../types/model";
import type {
  ConfiguredProviderRecord,
  ProviderPresetRecord,
  ProviderRecord,
} from "../../types/provider";

// A job needs one concrete tool-capable route. Keep identical model names on
// different accounts distinct and never bind to an ambiguous family alias.
export function teammateModels({
  models,
  providers,
  configured,
  presets,
  providerFilter,
  model,
}: {
  models: ModelRecord[];
  providers: ProviderRecord[];
  configured: ConfiguredProviderRecord[];
  presets: ProviderPresetRecord[];
  providerFilter: string;
  model: string;
}) {
  const preferred = configuredProviderForKey(providerFilter, configured);
  return models
    .flatMap(({ id, metadata }) => {
      const connection = configuredProviderForKey(metadata?.provider, configured);
      const runtime = runtimeProviderForConfigured(connection, providers, configured);
      if (
        !connection ||
        !runtime ||
        !toolCallingSupportsTaskMode(metadata?.capabilities?.tool_calling) ||
        (connection.kind === "cloud" && !connection.credential_configured) ||
        runtime.routing_ready === false ||
        runtime.credential_ready === false ||
        metadata?.readiness?.ready === false ||
        metadata?.readiness?.routing_ready === false
      )
        return [];
      const provider = connection.id;
      const label = providerDisplayName(provider, configured, presets, providers);
      return [
        {
          key: JSON.stringify([provider, id]),
          provider,
          model: id,
          label: `${connection.kind === "local" ? "Local" : "Cloud"} · ${label}`,
          rank:
            (connection === preferred ? 4 : 0) +
            (id === model ? 2 : 0) +
            (metadata?.default ? 1 : 0),
        },
      ];
    })
    .sort((a, b) => b.rank - a.rank);
}
