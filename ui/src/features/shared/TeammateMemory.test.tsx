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
const peers = [{ id: "b", label: "Artemis", revision: "m2" }];
const grant = {
  id: "g",
  lesson_id: lesson.id,
  version: 1,
  recipient_id: "b",
  recipient_membership_revision: "m2",
};
const received = {
  id: "incoming",
  source_id: "b",
  source_membership_revision: "m2",
  version: 1,
  text: "Peer wording",
};
const roster = { target: project, label: "Athena", projectName: "Research", peers };

const suggestion = {
  id: "proposal",
  text: "Use Bun for the UI.",
  directory: "ui",
  manager: "bun",
  task_count: 2,
  observed_at: "2099-07-01T10:00:00Z",
  expires_at: "2099-07-31T10:00:00Z",
};
const learned = {
  ...version,
  learned: true,
  package_directory: suggestion.directory,
  text: suggestion.text,
  expires_at: suggestion.expires_at,
};
const offered: TeammateMemoryResponse = {
  object: "teammate_memory",
  data: { ...project, revision: "r1", suggestions: [suggestion], lessons: [] },
};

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

function setup(
  target: TeammateOutcomeTarget = personal,
  conversation?: React.ComponentProps<typeof TeammateMemory>["conversation"],
) {
  const user = userEvent.setup();
  const view = render(
    <TeammateMemory
      label="Athena"
      projectName="Research"
      target={target}
      conversation={conversation}
    />,
  );
  return { user, view };
}

describe("Teammate private memory", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    { revision: "changed" },
    { shares: [] },
    { shares: [{ ...grant, version: 2 }] },
    { shares: [{ ...grant, recipient_id: "a" }] },
    { shares: [{ ...grant, recipient_membership_revision: "old" }] },
    { lessons: [{ ...lesson, versions: [{ ...version, text: "Substituted" }] }] },
  ])("rejects a mismatched sharing preview %# before confirmation", async (change) => {
    const user = userEvent.setup();
    const original = book(project, [lesson]);
    vi.mocked(getTeammateMemory).mockResolvedValue(original);
    vi.mocked(previewTeammateMemory).mockResolvedValue({
      ...original,
      data: { ...original.data, shares: [grant], preview_digest: "digest", ...change },
    });
    render(<TeammateMemory {...roster} />);
    await user.click(button(name));
    await user.click(button("Share lesson 1"));
    await user.selectOptions(screen.getByRole("combobox"), "b");
    await user.click(button("Review sharing"));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByText("Substituted")).toBeNull();
    expect(screen.queryByRole("button", { name: "Confirm sharing" })).toBeNull();
    expect(confirmTeammateMemory).not.toHaveBeenCalled();
  });

  it("drops incoming lessons and pending reviews when a peer changes membership", async () => {
    const user = userEvent.setup();
    const original = book(project, [lesson]);
    vi.mocked(getTeammateMemory).mockResolvedValue({
      ...original,
      data: { ...original.data, received: [received] },
    });
    vi.mocked(previewTeammateMemory).mockResolvedValue({
      ...original,
      data: { ...original.data, shares: [grant], preview_digest: "digest" },
    });
    const view = render(<TeammateMemory {...roster} />);
    await user.click(button(name));
    expect(screen.getByText(received.text)).toBeVisible();
    await user.click(button("Share lesson 1"));
    await user.selectOptions(screen.getByRole("combobox"), "b");
    await user.click(button("Review sharing"));
    expect(button("Confirm sharing")).toBeEnabled();
    view.rerender(<TeammateMemory {...roster} peers={[{ ...peers[0], revision: "new" }]} />);
    expect(button(name)).toHaveAttribute("aria-expanded", "false");
    await user.click(button(name));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByText(received.text)).toBeNull();
    expect(confirmTeammateMemory).not.toHaveBeenCalled();
  });

  it("warns before pausing a shared lesson and never offers to share unsaved versions", async () => {
    const user = userEvent.setup();
    const paused = { ...lesson, status: "paused" as const };
    const original = book(project, [lesson, { ...paused, id: "p" }]);
    vi.mocked(getTeammateMemory).mockResolvedValue({
      ...original,
      data: { ...original.data, shares: [grant] },
    });
    vi.mocked(previewTeammateMemory).mockResolvedValue(book(project, [paused], "digest"));
    render(<TeammateMemory {...roster} />);
    await user.click(button(name));
    expect(screen.queryByRole("button", { name: /^Share lesson/ })).toBeNull();
    await user.click(button("Pause lesson 1"));
    expect(screen.getByText(/permanently ends sharing/)).toBeVisible();
    await user.click(button("Cancel"));
    expect(button("Stop sharing lesson 1 with Artemis")).toBeEnabled();
    expect(confirmTeammateMemory).not.toHaveBeenCalled();
  });

  it("never exposes incoming lessons in personal memory", async () => {
    const original = book(personal, [lesson]);
    vi.mocked(getTeammateMemory).mockResolvedValue({
      ...original,
      data: { ...original.data, received: [received] },
    });
    render(<TeammateMemory {...roster} target={personal} />);
    await userEvent.click(button(name));
    expect(screen.queryByText(received.text)).toBeNull();
    expect(screen.queryByRole("button", { name: /shar/i })).toBeNull();
  });

  it("keeps withdrawals available when the outgoing share limit is reached", async () => {
    const original = book(project, [lesson]);
    const others = Array.from({ length: 20 }, (_, i) => ({
      id: "p" + i,
      label: "Peer " + i,
      revision: "m2",
    }));
    const shares = others.map(({ id }) => ({ ...grant, id: "g" + id, recipient_id: id }));
    vi.mocked(getTeammateMemory).mockResolvedValue({
      ...original,
      data: { ...original.data, shares },
    });
    render(<TeammateMemory {...roster} peers={[...others, ...peers]} />);
    await userEvent.click(button(name));
    expect(screen.getByText(/20 active shares/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Share lesson 1" })).toBeNull();
    expect(button("Stop sharing lesson 1 with Peer 0")).toBeEnabled();
  });

  it("withdraws incoming text and sharing choices at expiry", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(suggestion.observed_at));
      const original = book(project, [{ ...lesson, versions: [learned] }]);
      vi.mocked(getTeammateMemory).mockResolvedValue({
        ...original,
        data: { ...original.data, received: [{ ...received, expires_at: learned.expires_at }] },
      });
      render(<TeammateMemory {...roster} />);
      await act(async () => {
        fireEvent.click(button(name));
      });
      expect(button("Share this learned lesson? Lesson 1")).toBeEnabled();
      expect(screen.getByText(received.text)).toBeVisible();
      act(() => {
        vi.advanceTimersByTime(30 * 24 * 60 * 60 * 1000);
      });
      expect(screen.queryByRole("button", { name: /Share this learned lesson/ })).toBeNull();
      expect(screen.queryByText(received.text)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows withdrawal when the client clock is ahead of the runtime", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2100-01-01T00:00:00Z"));
      const current = { ...lesson, versions: [learned] };
      const original = book(project, [current]);
      vi.mocked(getTeammateMemory).mockResolvedValue({
        ...original,
        data: { ...original.data, shares: [grant] },
      });
      vi.mocked(previewTeammateMemory).mockResolvedValue(book(project, [current], "digest"));
      vi.mocked(confirmTeammateMemory).mockResolvedValue(original);
      render(
        <TeammateMemory
          {...roster}
          peers={[...peers, { id: "c", label: "Apollo", revision: "m3" }]}
        />,
      );
      await act(async () => {
        fireEvent.click(button(name));
      });
      expect(screen.queryByRole("button", { name: /^Share/ })).toBeNull();
      expect(screen.getByText("Shared with Artemis")).toBeVisible();
      await act(async () => {
        fireEvent.click(button("Stop sharing lesson 1 with Artemis"));
      });
      expect(button("Confirm stop sharing")).toBeEnabled();
      await act(async () => {
        fireEvent.click(button("Confirm stop sharing"));
      });
      expect(confirmTeammateMemory).toHaveBeenCalledExactlyOnceWith(
        project,
        { action: "retire", expected_revision: "r1", share_id: grant.id, preview_digest: "digest" },
        expect.any(AbortSignal),
      );
      expect(screen.queryByText("Shared with Artemis")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reviews an edited project suggestion before accepting it", async () => {
    const text = "Use Bun in this project's UI only.";
    const proposed = { ...lesson, versions: [{ ...learned, text }] };
    vi.mocked(getTeammateMemory).mockResolvedValue(offered);
    vi.mocked(previewTeammateMemory).mockResolvedValue(book(project, [proposed], "digest"));
    vi.mocked(confirmTeammateMemory).mockResolvedValue(book(project, [proposed]));
    const { user } = setup(project);
    await user.click(button(name));
    const group = screen.getByRole("group", { name: "Package manager for ui" });
    expect(group).toHaveTextContent("2 tasks found bun in ui/package.json and a matching lockfile");
    expect(group).toHaveTextContent(suggestion.text);
    await user.click(button("Edit"));
    const input = screen.getByRole("textbox", { name: "Lesson text" });
    expect(input).toHaveFocus();
    expect(input).toHaveValue(suggestion.text);
    expect(screen.queryByLabelText("Expires (local time)")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.change(input, { target: { value: text } });
    expect(previewTeammateMemory).not.toHaveBeenCalled();
    await user.click(button("Preview change"));
    const change = {
      expected_revision: "r1",
      action: "accept",
      suggestion_id: suggestion.id,
      text,
    };
    expect(previewTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      project,
      change,
      expect.any(AbortSignal),
    );
    expect(confirmTeammateMemory).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Review memory change" })).toHaveFocus();
    expect(screen.getByText(text)).toBeVisible();
    expect(screen.getByText(/From project work · ui\/ · Expires .*2099/)).toBeVisible();
    await user.click(button("Confirm acceptance"));
    expect(confirmTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      project,
      { ...change, preview_digest: "digest" },
      expect.any(AbortSignal),
    );
    expect(button(name)).toHaveFocus();
    expect(button("Correct lesson 1")).toBeVisible();
    expect(screen.queryByText("Suggested from project work")).toBeNull();
  });

  it("can dismiss a suggestion in a full notebook without saving or echoing its contents", async () => {
    const lessons = Array.from({ length: 20 }, (_, i) => ({ ...lesson, id: String(i) }));
    vi.mocked(getTeammateMemory).mockResolvedValue({
      ...offered,
      data: { ...offered.data, lessons },
    });
    vi.mocked(previewTeammateMemory).mockResolvedValue(book(project, lessons, "d"));
    vi.mocked(confirmTeammateMemory).mockResolvedValue(book(project, lessons));
    const { user } = setup(project);
    await user.click(button(name));
    expect(button("Accept")).toBeDisabled();
    expect(button("Edit")).toBeDisabled();
    await user.click(button("Dismiss"));
    expect(screen.getByText(suggestion.text)).toBeVisible();
    expect(confirmTeammateMemory).not.toHaveBeenCalled();
    await user.click(button("Confirm dismissal"));
    expect(confirmTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      project,
      {
        action: "dismiss",
        suggestion_id: suggestion.id,
        expected_revision: "r1",
        preview_digest: "d",
      },
      expect.any(AbortSignal),
    );
    expect(screen.queryByText(suggestion.text)).toBeNull();
  });

  it("rejects mismatched evidence or stale revisions without retrying", async () => {
    vi.mocked(getTeammateMemory).mockResolvedValue(offered);
    vi.mocked(previewTeammateMemory)
      .mockResolvedValueOnce(
        book(project, [{ ...lesson, versions: [{ ...learned, text: "unrelated" }] }], "d"),
      )
      .mockResolvedValueOnce(book(project, [{ ...lesson, versions: [learned] }], "fresh"));
    vi.mocked(confirmTeammateMemory).mockRejectedValue(new ApiError("raw runtime details", 409));
    const { user } = setup(project);
    await user.click(button(name));
    await user.click(button("Accept"));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Confirm acceptance" })).toBeNull();
    await user.click(button(name));
    await user.click(button(name));
    await user.click(button("Accept"));
    await user.click(button("Confirm acceptance"));
    expect(screen.getByRole("alert")).toHaveTextContent(/review again/);
    expect(screen.queryByText(suggestion.text)).toBeNull();
    expect(confirmTeammateMemory).toHaveBeenCalledTimes(1);
  });

  it.each([
    [personal, suggestion],
    [project, { ...suggestion, expires_at: "invalid" }],
    [project, { ...suggestion, task_count: 1 }],
  ] as const)("fails closed on unverified suggestions %#", async (target, item) => {
    vi.mocked(getTeammateMemory).mockResolvedValue({
      object: "teammate_memory",
      data: { ...target, revision: "r1", suggestions: [item], lessons: [] },
    });
    const { user } = setup(target);
    await user.click(button(name));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByText(suggestion.text)).toBeNull();
    expect(previewTeammateMemory).not.toHaveBeenCalled();
  });

  it("retires an open suggestion review when its evidence expires", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(suggestion.observed_at));
      vi.mocked(getTeammateMemory).mockResolvedValue(offered);
      vi.mocked(previewTeammateMemory).mockResolvedValue(
        book(project, [{ ...lesson, versions: [learned] }], "d"),
      );
      setup(project);
      await act(async () => {
        fireEvent.click(button(name));
      });
      await act(async () => {
        fireEvent.click(button("Accept"));
      });
      expect(button("Confirm acceptance")).toBeEnabled();
      act(() => {
        vi.advanceTimersByTime(30 * 24 * 60 * 60 * 1000);
      });
      expect(button("Confirm acceptance")).toBeDisabled();
      expect(screen.getByRole("alert")).toHaveTextContent("Suggestion expired");
      expect(confirmTeammateMemory).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not show incoming lessons or sharing controls during a conversational correction", async () => {
    vi.mocked(getTeammateMemory).mockResolvedValue({
      ...offered,
      data: { ...offered.data, lessons: [lesson], received: [received], shares: [grant] },
    });
    setup(project, {
      request: { action: "correct", text: "New text" },
      onClose: vi.fn(),
      onSaved: vi.fn(),
    });
    expect(await screen.findByRole("button", { name: "Correct lesson 1" })).toBeVisible();
    expect(screen.queryByText(received.text)).toBeNull();
    expect(screen.queryByRole("button", { name: /shar/i })).toBeNull();
    expect(screen.queryByText(suggestion.text)).toBeNull();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  });

  it.each(["Correct", "Forget"])(
    "explains suppression when choosing %s for a suspended suggestion",
    async (action) => {
      const current: TeammateLesson = { ...lesson, versions: [learned], status: "needs_review" };
      vi.mocked(getTeammateMemory).mockResolvedValue(book(project, [current]));
      vi.mocked(previewTeammateMemory).mockResolvedValue(
        book(project, action === "Correct" ? [lesson] : [], "d"),
      );
      const { user } = setup(project);
      await user.click(button(name));
      expect(screen.getByText(/evidence or responsibility changed/)).toBeVisible();
      expect(screen.queryByRole("button", { name: /Pause|Resume/ })).toBeNull();
      await user.click(button(action + " lesson 1"));
      if (action === "Correct") await user.click(button("Preview change"));
      expect(screen.getByText(/suggestions for this directory will stop/)).toBeVisible();
    },
  );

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

  it("uses a conversation correction as editable wording only after choosing a project lesson", async () => {
    const request = { action: "correct", text: "Use Bun" } as const;
    const onSaved = vi.fn();
    const second = { ...lesson, id: "other", versions: [{ ...version, text: "Use npm" }] };
    const text = "Use Bun for tests";
    const updated = { ...second, versions: [...second.versions, { ...version, text }] };
    vi.mocked(getTeammateMemory).mockResolvedValue(book(project, [lesson, second]));
    vi.mocked(previewTeammateMemory).mockResolvedValue(book(project, [lesson, updated], "d"));
    vi.mocked(confirmTeammateMemory).mockResolvedValue(book(project, [lesson, updated]));
    const conversation = { request, onClose: vi.fn(), onSaved };
    const { user, view } = setup(project, conversation);

    expect(await screen.findByRole("button", { name: "Correct lesson 1" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Forget|Pause|Add lesson/ })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Lesson text" })).toBeNull();
    await user.click(button("Correct lesson 2"));
    const editor = screen.getByRole("textbox", { name: "Lesson text" });
    expect(editor).toHaveValue(request.text);
    await user.type(editor, " for tests");
    view.rerender(
      <TeammateMemory
        target={project}
        label="Athena"
        projectName="Research team"
        conversation={conversation}
      />,
    );
    expect(editor).toHaveValue(text);
    expect(getTeammateMemory).toHaveBeenCalledTimes(1);
    expect(previewTeammateMemory).not.toHaveBeenCalled();
    await user.click(button("Preview change"));
    const change = { expected_revision: "r1", action: "correct", lesson_id: second.id, text };
    expect(previewTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      project,
      change,
      expect.any(AbortSignal),
    );
    expect(screen.getByText(second.versions[0].text)).toBeVisible();
    expect(screen.getByText(text)).toBeVisible();
    expect(confirmTeammateMemory).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    await user.click(button("Confirm correction"));
    expect(confirmTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      project,
      { ...change, preview_digest: "d" },
      expect.any(AbortSignal),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("locks a chosen forget request until a stale confirmation settles without retry", async () => {
    const request = { action: "forget", text: "release" } as const;
    const onClose = vi.fn();
    const onSaved = vi.fn();
    const first = { ...lesson, id: "a", versions: [{ ...version, text: "Tag the release" }] };
    const second = { ...lesson, id: "b", versions: [{ ...version, text: "Sign the release" }] };
    vi.mocked(getTeammateMemory).mockResolvedValue(book(personal, [lesson, first, second]));
    vi.mocked(previewTeammateMemory).mockResolvedValue(book(personal, [lesson, first], "d"));
    let rejectConfirm!: (error: Error) => void;
    vi.mocked(confirmTeammateMemory).mockReturnValue(
      new Promise<TeammateMemoryResponse>((_, reject) => {
        rejectConfirm = reject;
      }),
    );
    const { user } = setup(personal, { request, onClose, onSaved });
    const dialog = screen.getByRole("dialog", { name: /Private memory/ });
    expect(await screen.findByRole("button", { name: "Forget lesson 2" })).toBeVisible();
    expect(screen.getByRole("searchbox", { name: "Find a lesson" })).toHaveValue(request.text);
    expect(screen.queryByRole("button", { name: "Forget lesson 1" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Correct|Pause|Add lesson/ })).toBeNull();
    expect(previewTeammateMemory).not.toHaveBeenCalled();
    await user.click(button("Forget lesson 3"));
    const change = { expected_revision: "r1", action: "forget", lesson_id: second.id };
    expect(previewTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      personal,
      change,
      expect.any(AbortSignal),
    );
    expect(screen.getByText(second.versions[0].text)).toBeVisible();
    expect(screen.queryByText(first.versions[0].text)).toBeNull();
    expect(dialog).toHaveTextContent(/separate copies/i);
    expect(confirmTeammateMemory).not.toHaveBeenCalled();
    await user.click(button("Confirm forget"));
    expect(button("Confirm forget")).toBeDisabled();
    expect(button("Cancel")).toBeDisabled();
    expect(button("Close")).toBeDisabled();
    await user.keyboard("{Escape}");
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => rejectConfirm(new ApiError("raw runtime details", 409)));
    expect(screen.getByRole("alert")).toHaveTextContent(/review again/i);
    expect(dialog).not.toHaveTextContent(second.versions[0].text);
    expect(screen.queryByRole("button", { name: "Confirm forget" })).toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
    expect(confirmTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      personal,
      { ...change, preview_digest: "d" },
      expect.any(AbortSignal),
    );
    expect(getTeammateMemory).toHaveBeenCalledExactlyOnceWith(personal, expect.any(AbortSignal));
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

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
