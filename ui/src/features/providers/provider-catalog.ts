import type { ProviderPresetRecord } from "../../types/provider";

// This only orders the catalog supplied by the runtime. Never add presets the
// runtime didn't advertise, and keep newly introduced ones discoverable.
// Start with providers for which modelcaps recognizes tool-capable families.
// Only the selected model's runtime metadata determines teammate eligibility.
const shortcuts = ["openai", "anthropic", "gemini", "xai", "deepseek", "mistral"];
const localShortcuts = ["ollama", "lmstudio"];
const platforms = new Set([
  "cerebras",
  "deepinfra",
  "fireworks",
  "groq",
  "huggingface",
  "nvidia",
  "together_ai",
]);
const gateways = new Set(["openrouter", "requesty", "vercel_ai_gateway"]);
const aliases: Record<string, string[]> = {
  alibaba: ["Qwen", "DashScope", "Model Studio"],
  anthropic: ["Claude"],
  gemini: ["Google AI Studio"],
  huggingface: ["HF"],
  meta_muse: ["Meta Model API", "Muse Spark", "Muse Wonder", "Muse Ember"],
  moonshot: ["Kimi"],
  openai: ["GPT", "ChatGPT"],
  perplexity: ["Sonar"],
  xai: ["Grok"],
  zai: ["GLM", "Zhipu"],
};

function searchKey(value: string) {
  return value.toLowerCase().replace(/[\s._-]+/g, "");
}

export function cloudProviderCatalog(presets: ProviderPresetRecord[], query: string) {
  const search = searchKey(query);
  const featured = shortcuts.flatMap((id) => presets.filter((preset) => preset.id === id));
  const remaining = presets.filter((preset) => !shortcuts.includes(preset.id));
  const groups = [
    {
      name: "More model providers",
      presets: remaining.filter((p) => !platforms.has(p.id) && !gateways.has(p.id)),
    },
    { name: "Inference platforms", presets: remaining.filter((p) => platforms.has(p.id)) },
    { name: "Gateways", presets: remaining.filter((p) => gateways.has(p.id)) },
  ].filter((group) => group.presets.length);
  if (!search) return { featured, groups };
  const matches = [...featured, ...remaining].filter((preset) =>
    [preset.id, preset.name, ...(aliases[preset.id] ?? [])].some((value) =>
      searchKey(value).includes(search),
    ),
  );
  return { featured: matches, groups: [] };
}

// Show runtimes with native tool metadata first. Discovery can change badges
// while the picker is open, so never move a button based on live status.
export function localProviderCatalog(presets: ProviderPresetRecord[]) {
  const local = presets.filter((preset) => preset.kind === "local");
  return [
    ...localShortcuts.flatMap((id) => local.filter((preset) => preset.id === id)),
    ...local.filter((preset) => !localShortcuts.includes(preset.id)),
  ];
}

export function isAlibabaWorkspaceURL(value: string): boolean {
  return /^https:\/\/[a-zA-Z0-9][a-zA-Z0-9-]*\.[a-zA-Z0-9][a-zA-Z0-9-]*\.maas\.aliyuncs\.com\/compatible-mode\/v1\/?$/.test(
    value.trim(),
  );
}

export const alibabaDocsURL =
  "https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope";
