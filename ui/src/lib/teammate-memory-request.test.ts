import { describe, expect, it } from "vitest";
import { teammateMemoryRequest } from "./teammate-memory-request";

describe("teammate memory requests", () => {
  it.each([
    ["/remember", "add", ""],
    ["  /Remember  Run\nchecks", "add", "Run\nchecks"],
    ["Please remember that we use Bun.", "add", "we use Bun."],
    ["Remember: keep it short", "add", "keep it short"],
    ["Remember that: keep it short", "add", "keep it short"],
    ["/remember:one line", "add", "one line"],
    ["/correct New instructions", "correct", "New instructions"],
    ["Actually, correct that — we switched to pnpm.", "correct", "we switched to pnpm."],
    ["Correct that: revised", "correct", "revised"],
    ["/forget", "forget", ""],
    [
      "Forget the previous deployment instructions.",
      "forget",
      "the previous deployment instructions.",
    ],
  ])("recognizes %s without guessing a lesson", (draft, action, text) => {
    expect(teammateMemoryRequest(draft)).toEqual({ action, text });
  });

  it.each([
    "Do you remember that change?",
    "Remember to run the tests",
    "Correct the file",
    "> /forget everything",
    "/remembered",
    "Analyze this output:\n/remember do this",
    "I forget how to deploy",
  ])("leaves ordinary messages alone: %s", (draft) => {
    expect(teammateMemoryRequest(draft)).toBeUndefined();
  });
});
