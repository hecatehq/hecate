import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  confirmTeammateMemory,
  getTeammateMemory,
  previewTeammateMemory,
} from "../../lib/api";
import type {
  TeammateLesson,
  TeammateMemoryResponse,
  TeammateOutcomeTarget,
} from "../../types/teammate";
import { TeammateMemory } from "./TeammateMemory";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  getTeammateMemory: vi.fn(),
  previewTeammateMemory: vi.fn(),
  confirmTeammateMemory: vi.fn(),
}));
const personal = { scope: "personal", teammate_id: "a" } as const;
const project = {
  scope: "project",
  teammate_id: "a",
  project_id: "p",
  membership_revision: "m1",
} as const;
const version = {
  text: "[private](https://example.org)",
  source: "operator",
  created_at: "2026-07-12T10:00:00Z",
  reusable: false,
} as const;
const lesson: TeammateLesson = { id: "l", status: "saved", versions: [version] };
const button = (name: string) => screen.getByRole("button", { name });
const name = "Private memory for Athena";

function book(
  target: TeammateOutcomeTarget,
  lessons: TeammateLesson[] = [],
  preview_digest?: string,
): TeammateMemoryResponse {
  return {
    object: "teammate_memory",
    data: { ...target, revision: lessons.length ? "r1" : "", lessons, preview_digest },
  };
}

function setup(target: TeammateOutcomeTarget = personal) {
  const user = userEvent.setup();
  const view = render(<TeammateMemory label="Athena" projectName="Research" target={target} />);
  return { user, view };
}

describe("Teammate private memory", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("previews a personal lesson with explicit reuse and confirms the same change", async () => {
    const expires = "2099-07-10T09:00";
    const expires_at = new Date(expires).toISOString();
    const proposed = { ...lesson, versions: [{ ...version, expires_at, reusable: true }] };
    vi.mocked(getTeammateMemory).mockResolvedValue(book(personal));
    vi.mocked(previewTeammateMemory).mockResolvedValue(book(personal, [proposed], "digest"));
    vi.mocked(confirmTeammateMemory).mockResolvedValue(
      book(personal, [{ ...proposed, id: "final" }]),
    );
    const { user } = setup();
    expect(getTeammateMemory).not.toHaveBeenCalled();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByText("No saved lessons yet.")).toBeVisible();
    await user.click(button("Add lesson"));
    const text = screen.getByRole("textbox", { name: "Lesson text" });
    expect(text).toHaveFocus();
    expect(button("Preview change")).toBeDisabled();
    fireEvent.change(text, { target: { value: "あ".repeat(342) } });
    expect(button("Preview change")).toBeDisabled();
    fireEvent.change(text, { target: { value: version.text } });
    const date = screen.getByLabelText("Expires (local time)");
    fireEvent.change(date, { target: { value: "2001-01-01T10:00" } });
    expect(button("Preview change")).toBeDisabled();
    fireEvent.change(date, { target: { value: expires } });
    const reuse = screen.getByRole("checkbox");
    expect(reuse).not.toBeChecked();
    await user.click(reuse);
    await user.click(button("Preview change"));
    const change = {
      expected_revision: "",
      action: "add",
      text: version.text,
      reusable: true,
      expires_at,
    };
    expect(previewTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      personal,
      change,
      expect.any(AbortSignal),
    );
    expect(confirmTeammateMemory).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Review memory change" })).toHaveFocus();
    expect(screen.getByText(version.text)).toBeVisible();
    expect(screen.getByText(/Expires .*2099.*Approved for reuse/)).toBeVisible();
    expect(screen.queryByRole("link")).toBeNull();
    await user.click(button("Confirm add"));
    expect(confirmTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      personal,
      { ...change, preview_digest: "digest" },
      expect.any(AbortSignal),
    );
    expect(button("Correct lesson 1")).toBeVisible();
    expect(button(name)).toHaveFocus();
    await user.click(button("Correct lesson 1"));
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(screen.getByRole("textbox")).toHaveValue(version.text);
  });

  it.each(["expired", "needs_review"] as const)(
    "requires a correction for a %s project lesson",
    async (status) => {
      vi.mocked(getTeammateMemory).mockResolvedValue(book(project, [{ ...lesson, status }]));
      const updated = { ...lesson, versions: [version, { ...version, text: "Updated" }] };
      vi.mocked(previewTeammateMemory).mockResolvedValue(book(project, [updated], "d"));
      vi.mocked(confirmTeammateMemory).mockResolvedValue(book(project, [updated]));
      const { user } = setup(project);
      await user.click(button(name));
      expect(screen.queryByRole("button", { name: /Pause|Resume/ })).toBeNull();
      await user.click(button("Correct lesson 1"));
      expect(screen.queryByRole("checkbox")).toBeNull();
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "Updated" } });
      await user.click(button("Preview change"));
      const change = {
        expected_revision: "r1",
        action: "correct",
        lesson_id: "l",
        text: "Updated",
      };
      expect(previewTeammateMemory).toHaveBeenCalledExactlyOnceWith(
        project,
        change,
        expect.any(AbortSignal),
      );
      expect(screen.getByText(/Athena · Project: Research · current membership/)).toBeVisible();
      expect(screen.getByText(version.text)).toBeVisible();
      expect(screen.getByText("Updated")).toBeVisible();
      await user.click(button("Confirm correction"));
      expect(confirmTeammateMemory).toHaveBeenCalledExactlyOnceWith(
        project,
        { ...change, preview_digest: "d" },
        expect.any(AbortSignal),
      );
      await user.click(screen.getByText("Previous versions (1)"));
      expect(screen.getByText(version.text)).toBeVisible();
    },
  );

  it.each(["pause", "resume", "forget"] as const)(
    "requires a separate decision to %s without resending the text",
    async (action) => {
      const before: TeammateLesson = {
        ...lesson,
        status: action === "resume" ? "paused" : "saved",
      };
      const after: TeammateLesson[] =
        action === "forget" ? [] : [{ ...lesson, status: action === "pause" ? "paused" : "saved" }];
      vi.mocked(getTeammateMemory).mockResolvedValue(book(project, [before]));
      vi.mocked(previewTeammateMemory).mockResolvedValue(book(project, after, "d"));
      vi.mocked(confirmTeammateMemory).mockResolvedValue(book(project, after));
      const { user } = setup(project);
      await user.click(button(name));
      const control = `${action[0].toUpperCase()}${action.slice(1)} lesson 1`;
      await user.click(button(control));
      const change = { action, lesson_id: "l", expected_revision: "r1" };
      expect(previewTeammateMemory).toHaveBeenCalledExactlyOnceWith(
        project,
        change,
        expect.any(AbortSignal),
      );
      expect(screen.queryAllByText(/all its versions/)).toHaveLength(action === "forget" ? 1 : 0);
      await user.click(button("Cancel"));
      expect(confirmTeammateMemory).not.toHaveBeenCalled();
      await user.click(button(control));
      await user.click(button("Confirm " + action));
      expect(confirmTeammateMemory).toHaveBeenCalledExactlyOnceWith(
        project,
        { ...change, preview_digest: "d" },
        expect.any(AbortSignal),
      );
      expect(screen.queryAllByText(version.text)).toHaveLength(after.length);
    },
  );

  it.each([404, 409, 500])(
    "clears private text on HTTP %i with no retry or error echo",
    async (status) => {
      vi.mocked(getTeammateMemory).mockResolvedValue(book(project, [lesson]));
      vi.mocked(previewTeammateMemory).mockResolvedValue(book(project, [], "d"));
      vi.mocked(confirmTeammateMemory).mockRejectedValue(
        new ApiError("raw runtime details", status),
      );
      const { user } = setup(project);
      await user.click(button(name));
      await user.click(button("Forget lesson 1"));
      await user.click(button("Confirm forget"));
      expect(screen.getByRole("alert")).not.toHaveTextContent("raw runtime details");
      expect(screen.queryByText(version.text)).toBeNull();
      expect(screen.queryByRole("button", { name: "Confirm forget" })).toBeNull();
      expect(confirmTeammateMemory).toHaveBeenCalledTimes(1);
      expect(getTeammateMemory).toHaveBeenCalledTimes(1);
    },
  );

  it("retires an outstanding preview on revision change and rejects a different teammate's response", async () => {
    let resolve!: (value: TeammateMemoryResponse) => void;
    vi.mocked(getTeammateMemory)
      .mockResolvedValueOnce(book(project, [lesson]))
      .mockResolvedValueOnce(book(personal, [lesson]));
    vi.mocked(previewTeammateMemory).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const { user, view } = setup(project);
    await user.click(button(name));
    await user.click(button("Forget lesson 1"));
    const signal = vi.mocked(previewTeammateMemory).mock.calls[0][2];
    view.rerender(
      <TeammateMemory
        label="Athena"
        projectName="Research"
        target={{ ...project, membership_revision: "m2" }}
      />,
    );
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve(book(project, [], "d")));
    expect(button(name)).toHaveAttribute("aria-expanded", "false");
    await user.click(button(name));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByText(version.text)).toBeNull();
    expect(confirmTeammateMemory).not.toHaveBeenCalled();
  });
});
