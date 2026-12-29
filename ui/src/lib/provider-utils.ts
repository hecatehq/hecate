import type {
  ConfiguredProviderRecord,
  ProviderPresetRecord,
  ProviderRecord,
} from "../types/provider";

const PROVIDER_ICON_COLORS: Record<string, string> = {
  alibaba: "var(--teal)",
  anthropic: "var(--brand-anthropic)",
  cerebras: "var(--teal)",
  cohere: "var(--t2)",
  deepinfra: "var(--teal)",
  deepseek: "var(--teal)",
  fireworks: "var(--t2)",
  gemini: "var(--brand-gemini)",
  groq: "var(--brand-groq)",
  huggingface: "var(--t2)",
  llamacpp: "var(--t2)",
  lmstudio: "var(--t2)",
  localai: "var(--t2)",
  meta_muse: "var(--t2)",
  mistral: "var(--brand-mistral)",
  moonshot: "var(--teal)",
  nvidia: "var(--t2)",
  ollama: "var(--teal)",
  openai: "var(--brand-openai)",
  openrouter: "var(--teal)",
  perplexity: "var(--teal)",
  requesty: "var(--teal)",
  together_ai: "var(--t2)",
  vercel_ai_gateway: "var(--t0)",
  xai: "var(--t0)",
  zai: "var(--t2)",
};

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  alibaba: "Alibaba Cloud Qwen",
  anthropic: "Anthropic",
  cerebras: "Cerebras",
  cohere: "Cohere",
  deepinfra: "DeepInfra",
  deepseek: "DeepSeek",
  fireworks: "Fireworks AI",
  gemini: "Google Gemini",
  groq: "Groq",
  huggingface: "Hugging Face",
  llamacpp: "llama.cpp",
  lmstudio: "LM Studio",
  localai: "LocalAI",
  meta_muse: "Meta Muse",
  mistral: "Mistral",
  moonshot: "Moonshot AI",
  nvidia: "NVIDIA",
  ollama: "Ollama",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  perplexity: "Perplexity",
  requesty: "Requesty",
  together_ai: "Together AI",
  vercel_ai_gateway: "Vercel AI Gateway",
  xai: "xAI",
  zai: "z.ai",
};

export function resolvedBaseURL(
  name: string,
  cp?: ConfiguredProviderRecord,
  presets?: ProviderPresetRecord[],
): string {
  if (cp?.base_url) return cp.base_url;
  const presetID = cp?.preset_id || name;
  return presets?.find((p) => p.id === presetID)?.base_url ?? "";
}

export function providerRemovalHint(
  provider: Pick<ConfiguredProviderRecord, "id" | "credential_source">,
  action: "connection" | "key",
): string {
  if (provider.credential_source === "env") {
    const prefix = "PROVIDER_" + provider.id.toUpperCase().replace(/[-.]/g, "_");
    const scope =
      action === "connection"
        ? "The environment can keep this connection active."
        : "Saving a key here overrides the environment key.";
    return `${scope} To disable it, unset ${prefix}_PRECONFIGURED and ${prefix}_API_KEY, then restart Hecate.`;
  }
  return action === "connection"
    ? "If a matching connection is configured in the environment, Hecate will restore it on reload."
    : "Clearing the saved key restores the matching environment key, if configured.";
}

export function providerDotColor(enabled: boolean, healthy: boolean): "green" | "amber" | "red" {
  if (!enabled) return "red";
  if (healthy) return "green";
  return "amber";
}

export function providerIconColor(id: string): string {
  return PROVIDER_ICON_COLORS[id.toLowerCase()] ?? "var(--teal)";
}

export function normalizeProviderKey(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function canonicalProviderDisplayName(
  key: string | null | undefined,
  presets: ProviderPresetRecord[] = [],
): string | undefined {
  const normalized = normalizeProviderKey(key);
  if (!normalized) return undefined;
  return (
    presets.find((preset) => normalizeProviderKey(preset.id) === normalized)?.name ||
    PROVIDER_DISPLAY_NAMES[normalized]
  );
}

type ProviderIdentity = Pick<ConfiguredProviderRecord, "id" | "name" | "preset_id">;

export function configuredProviderAliases(provider: ProviderIdentity | null | undefined): string[] {
  const seen = new Set<string>();
  return [provider?.id, provider?.name, provider?.preset_id].flatMap((alias) => {
    const key = normalizeProviderKey(alias);
    if (!alias || !key || seen.has(key)) return [];
    seen.add(key);
    return [alias];
  });
}

export function configuredProviderRouteKey(provider: ProviderIdentity | null | undefined): string {
  return provider?.id || provider?.name || provider?.preset_id || "";
}

export function configuredProviderMatches(
  provider: ProviderIdentity | null | undefined,
  key: string | null | undefined,
): boolean {
  const target = normalizeProviderKey(key);
  return Boolean(
    target &&
    configuredProviderAliases(provider).some((alias) => normalizeProviderKey(alias) === target),
  );
}

// The saved ID identifies an instance. A legacy family/name alias is usable
// only if it cannot point to another instance (including a disabled one).
export function configuredProviderForKey<T extends ProviderIdentity>(
  key: string | null | undefined,
  configuredProviders: T[],
): T | undefined {
  const target = normalizeProviderKey(key);
  if (!target) return undefined;
  const exact = configuredProviders.find(
    (provider) => normalizeProviderKey(provider.id) === target,
  );
  if (exact) return exact;
  const matches = configuredProviders.filter((provider) =>
    configuredProviderMatches(provider, target),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function providerAliasesForKey(
  key: string,
  configuredProviders: ProviderIdentity[] = [],
): Set<string> {
  const configured = configuredProviderForKey(key, configuredProviders);
  if (!configured) {
    const target = normalizeProviderKey(key);
    const ambiguous = configuredProviders.some((entry) => configuredProviderMatches(entry, target));
    return new Set(target && !ambiguous ? [target] : []);
  }
  return new Set(
    configuredProviderAliases(configured)
      .filter((alias) => configuredProviderForKey(alias, configuredProviders) === configured)
      .map(normalizeProviderKey),
  );
}

export function providerKeyMatches(
  key: string | null | undefined,
  aliases: Set<string> | string[],
): boolean {
  const normalized = normalizeProviderKey(key);
  if (!normalized) return false;
  return aliases instanceof Set
    ? aliases.has(normalized)
    : aliases.some((alias) => normalizeProviderKey(alias) === normalized);
}

export function runtimeProviderForKey(
  key: string,
  runtimeProviders: ProviderRecord[] = [],
  configuredProviders: ProviderIdentity[] = [],
): ProviderRecord | undefined {
  const configured = configuredProviderForKey(key, configuredProviders);
  const route = normalizeProviderKey(configuredProviderRouteKey(configured) || key);
  const aliases = providerAliasesForKey(key, configuredProviders);
  if (!aliases.size) return undefined;
  const exact = runtimeProviders.find((provider) => normalizeProviderKey(provider.name) === route);
  if (exact) return exact;
  const matches = runtimeProviders.filter((provider) => providerKeyMatches(provider.name, aliases));
  return matches.length === 1 ? matches[0] : undefined;
}

export function runtimeProviderForConfigured(
  provider: ProviderIdentity | null | undefined,
  runtimeProviders: ProviderRecord[] = [],
  configuredProviders: ProviderIdentity[] = provider ? [provider] : [],
): ProviderRecord | undefined {
  return runtimeProviderForKey(
    configuredProviderRouteKey(provider),
    runtimeProviders,
    configuredProviders,
  );
}

export function providerDisplayName(
  providerID: string,
  configuredProviders: ConfiguredProviderRecord[] = [],
  presets: ProviderPresetRecord[] = [],
  runtimeProviders: ProviderRecord[] = [],
): string {
  const configured = configuredProviderForKey(providerID, configuredProviders);
  if (configured) {
    const label = (entry: ConfiguredProviderRecord) => {
      const base =
        canonicalProviderDisplayName(entry.preset_id, presets) ||
        canonicalProviderDisplayName(entry.name, presets) ||
        canonicalProviderDisplayName(entry.id, presets) ||
        entry.name ||
        entry.id;
      return entry.custom_name ? `${base} (${entry.custom_name})` : base;
    };
    const name = label(configured);
    const duplicate = configuredProviders.some(
      (other) => other.id !== configured.id && label(other) === name,
    );
    return duplicate ? `${name} · ${configured.id}` : name;
  }
  return (
    canonicalProviderDisplayName(providerID, presets) ||
    runtimeProviderForKey(providerID, runtimeProviders, configuredProviders)?.name ||
    providerID
  );
}
