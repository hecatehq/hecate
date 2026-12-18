import type { ProviderPresetRecord } from "../../types/provider";

// This only orders the catalog supplied by the runtime. Never add presets the
// runtime didn't advertise, and keep newly introduced ones discoverable.
const shortcuts = ["openai", "anthropic", "gemini", "openrouter", "deepseek", "groq"];
const platforms = new Set([
  "cerebras",
  "deepinfra",
  "fireworks",
  "huggingface",
  "nvidia",
  "together_ai",
]);
const gateways = new Set(["requesty", "vercel_ai_gateway"]);
const aliases: Record<string, string[]> = {
  alibaba: ["Qwen", "DashScope", "Model Studio"],
  anthropic: ["Claude"],
  gemini: ["Google AI Studio"],
  huggingface: ["HF"],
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

export function isAlibabaWorkspaceURL(value: string): boolean {
  return /^https:\/\/[a-zA-Z0-9][a-zA-Z0-9-]*\.[a-zA-Z0-9][a-zA-Z0-9-]*\.maas\.aliyuncs\.com\/compatible-mode\/v1\/?$/.test(
    value.trim(),
  );
}

export const alibabaDocsURL =
  "https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope";
