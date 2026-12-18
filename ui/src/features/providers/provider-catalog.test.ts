import { describe, expect, it } from "vitest";
import { cloudProviderCatalog, isAlibabaWorkspaceURL } from "./provider-catalog";

function provider(id: string) {
  return { id, name: id, kind: "cloud", protocol: "openai", base_url: "" };
}

describe("cloud provider catalog", () => {
  it("only shows entries from the runtime, keeping unknown providers available exactly once", () => {
    const presets = [
      "custom-vendor",
      "vercel_ai_gateway",
      "gemini",
      "groq",
      "openai",
      "fireworks",
    ].map(provider);
    const { featured, groups } = cloudProviderCatalog(presets, "");
    expect(featured.map((item) => item.id)).toEqual(["openai", "gemini", "groq"]);
    expect(groups.flatMap((group) => group.presets.map((item) => item.id))).toEqual([
      "custom-vendor",
      "fireworks",
      "vercel_ai_gateway",
    ]);
  });

  it.each([
    ["Claude", "anthropic"],
    ["GPT", "openai"],
    ["Grok", "xai"],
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
