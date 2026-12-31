import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../mobile/index.html", import.meta.url), "utf8");

describe("mobile authorization markup", () => {
  it("offers only a validated approval-page recovery action", () => {
    const recovery = html.match(/<button[^>]*id="openApprovalButton"[^>]*>/)?.[0] ?? "";
    expect(recovery).toContain("hidden");
    expect(recovery).toContain("disabled");
    expect(recovery).not.toContain("aria-label=");
    expect(html).toContain("Open sign-in again</span>");
    expect(recovery).toContain('aria-describedby="statusMessage"');
    expect(html).toContain('id="statusMessage" role="status"');
    expect(html).not.toContain("verificationCode");
    expect(html).not.toContain("copyCodeButton");
    expect(html).not.toContain("copyCodeFeedback");
    expect(html).not.toContain("Copy code");
  });
});
