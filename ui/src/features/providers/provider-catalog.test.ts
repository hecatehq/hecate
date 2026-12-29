import { describe, expect, it } from "vitest";
import {
  cloudProviderCatalog,
  isAlibabaWorkspaceURL,
  localProviderCatalog,
} from "./provider-catalog";

function provider(id: string) {
  return { id, name: id, kind: "cloud", protocol: "openai", base_url: "" };
}

describe("local provider catalog", () => {
  it("keeps all advertised local choices without synthesizing unavailable ones", () => {
    const local = ["new-local", "lmstudio", "llamacpp", "ollama"].map((id) => ({
      ...provider(id),
      kind: "local",
    }));
    expect(localProviderCatalog([...local, provider("anthropic")]).map((p) => p.id)).toEqual([
      "ollama",
      "lmstudio",
      "new-local",
      "llamacpp",
    ]);
    expect(localProviderCatalog([provider("anthropic")])).toEqual([]);
  });
});

describe("cloud provider catalog", () => {
  it("only shows entries from the runtime, keeping unknown providers available exactly once", () => {
    const presets = [
      "custom-vendor",
      "vercel_ai_gateway",
      "gemini",
      "groq",
      "xai",
      "mistral",
      "openrouter",
      "openai",
      "fireworks",
    ].map(provider);
    const { featured, groups } = cloudProviderCatalog(presets, "");
    expect(featured.map((item) => item.id)).toEqual(["openai", "gemini", "xai", "mistral"]);
    expect(groups.flatMap((group) => group.presets.map((item) => item.id))).toEqual([
      "custom-vendor",
      "groq",
      "fireworks",
      "vercel_ai_gateway",
      "openrouter",
    ]);
  });

  it.each([
    ["Claude", "anthropic"],
    ["GPT", "openai"],
    ["Grok", "xai"],
    ["Groq", "groq"],
    ["Open Router", "openrouter"],
    ["Meta", "meta_muse"],
    ["muse", "meta_muse"],
    ["Muse Spark", "meta_muse"],
    ["wonder", "meta_muse"],
    ["Ember", "meta_muse"],
    ["KiMi", "moonshot"],
    ["Qwen", "alibaba"],
    ["GLM", "zai"],
    ["z.ai", "zai"],
    ["Together AI", "together_ai"],
  ])("finds %s without opening groups", (query, id) => {
    expect(cloudProviderCatalog([provider(id)], query)).toEqual({
      featured: [provider(id)],
      groups: [],
    });
  });
});

describe("Alibaba endpoint for new connections", () => {
  const endpoint = "https://ws-demo.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1";
  it("accepts a pasted region and workspace URL", () => {
    expect(isAlibabaWorkspaceURL(endpoint)).toBe(true);
    expect(isAlibabaWorkspaceURL(" " + endpoint + "/ ")).toBe(true);
  });
  it.each([
    "",
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
    endpoint.replace("https:", "http:"),
    endpoint.replace("ws-demo", "demo@other"),
    endpoint.replace(".com/", ".com.example.org/"),
    endpoint.replace(".com/", ".com:443/"),
    endpoint + "?redirect=yes",
    endpoint + "#fragment",
  ])("rejects unscoped or altered endpoint %s", (value) => {
    expect(isAlibabaWorkspaceURL(value)).toBe(false);
  });
});
