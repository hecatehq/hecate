import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { previewTeammateRecall } from "../../lib/api";
import type { TeammateRecallResponse } from "../../types/teammate";
import { useTeammateRecall } from "./useTeammateRecall";

vi.mock("../../lib/api", () => ({ previewTeammateRecall: vi.fn() }));

const personal = { scope: "personal", teammate_id: "tm_1" } as const;
const project = {
  ...personal,
  scope: "project",
  project_id: "p",
  membership_revision: "m",
} as const;
const reviewed: TeammateRecallResponse = {
  object: "teammate_recall",
  data: {
    ...personal,
    provider: "cloud",
    model: "small",
    review_token: "opaque-token",
    lessons: [
      {
        id: "l1",
        version: 1,
        scope: "personal",
        selected: true,
        reason: "saved",
        text: "Operator note",
      },
    ],
  },
};

function Controls({
  provider = "cloud",
  model = "small",
  owner = "chat_1",
  active = false,
  inProject = false,
}) {
  const [freshFor, setFreshFor] = useState<string>();
  const { controls, token, fresh } = useTeammateRecall({
    owner,
    target: inProject ? project : personal,
    provider,
    model,
    chat: {
      active,
      stale: false,
      fresh: freshFor === owner,
      setFresh: (enabled) => setFreshFor(enabled ? owner : undefined),
    },
  });
  return (
    <>
      {controls}
      {token && <span>Opted in</span>}
      {fresh && <span>Fresh turn</span>}
    </>
  );
}

describe("private lesson review", () => {
  const shared = {
    ...reviewed.data.lessons[0],
    scope: "shared" as const,
    reason: "shared",
    id: "grant",
  };

  it("labels a shared project lesson and still requires opt-in", async () => {
    vi.mocked(previewTeammateRecall).mockResolvedValueOnce({
      ...reviewed,
      data: { ...reviewed.data, ...project, lessons: [shared] },
    });
    render(<Controls inProject />);
    await userEvent.click(screen.getByRole("button", { name: "Preview private lessons" }));
    expect(screen.getByText("Project · v1 · Shared by a project teammate")).toBeVisible();
    expect(screen.getByText("Operator note")).toBeVisible();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(screen.queryByText("Opted in")).toBeNull();
  });

  it.each([
    { target: personal, lesson: shared },
    { target: project, lesson: { ...shared, reason: "saved" } },
    { target: project, lesson: { ...shared, scope: "project" as const } },
  ])("rejects a mismatched shared scope or reason: %j", async ({ target, lesson }) => {
    vi.mocked(previewTeammateRecall).mockResolvedValueOnce({
      object: "teammate_recall",
      data: { ...target, provider: "cloud", model: "small", review_token: "r", lessons: [lesson] },
    });
    render(<Controls inProject={target.scope === "project"} />);
    await userEvent.click(screen.getByRole("button", { name: "Preview private lessons" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not verify");
    expect(screen.queryByText("Operator note")).toBeNull();
  });
  it.each([{ provider: "auto" }, { model: "" }])("requires an explicit route: %j", (props) => {
    render(<Controls {...props} />);
    expect(screen.queryByRole("button", { name: "Preview private lessons" })).toBeNull();
    expect(screen.getByText(/Choose a specific provider and model/)).toBeVisible();
  });

  it("aborts pending reads and ignores late wording after a route change", async () => {
    let finish!: (response: TeammateRecallResponse) => void;
    vi.mocked(previewTeammateRecall).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const view = render(<Controls />);
    await userEvent.click(screen.getByRole("button", { name: "Preview private lessons" }));
    const signal = vi.mocked(previewTeammateRecall).mock.lastCall![2];
    view.rerender(<Controls model="large" />);
    expect(signal.aborted).toBe(true);
    await act(async () => finish(reviewed));
    expect(screen.queryByText("Operator note")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("drops consent on route changes but keeps the fresh choice until the Task changes", async () => {
    vi.mocked(previewTeammateRecall).mockResolvedValueOnce(reviewed);
    const view = render(<Controls active />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Start fresh" }));
    await user.click(screen.getByRole("button", { name: "Preview private lessons" }));
    await user.click(screen.getByRole("checkbox", { name: "Use these lessons" }));
    expect(screen.getByText("Opted in")).toBeVisible();
    expect(screen.getByText("Fresh turn")).toBeVisible();
    view.rerender(<Controls provider="other" active />);
    view.rerender(<Controls active />);
    expect(screen.queryByText("Opted in")).toBeNull();
    expect(screen.getByText("Fresh turn")).toBeVisible();
    expect(screen.queryByText("Operator note")).toBeNull();
    view.rerender(<Controls owner="next-task" active />);
    expect(screen.queryByText("Fresh turn")).toBeNull();
  });

  it("rejects an unexpected destination before displaying the wording", async () => {
    vi.mocked(previewTeammateRecall).mockResolvedValueOnce(reviewed);
    render(<Controls provider="other" />);
    await userEvent.click(screen.getByRole("button", { name: "Preview private lessons" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify");
    expect(screen.queryByText("Operator note")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("shows why no lessons are selected and never offers to send hidden text", async () => {
    vi.mocked(previewTeammateRecall).mockResolvedValueOnce({
      object: "teammate_recall",
      data: {
        ...personal,
        provider: "cloud",
        model: "small",
        lessons: [{ ...reviewed.data.lessons[0], reason: "paused", selected: false }],
      },
    });
    render(<Controls />);
    await userEvent.click(screen.getByRole("button", { name: "Preview private lessons" }));
    expect(await screen.findByText(/0 selected · 1 withheld: Paused/)).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText("Operator note")).toBeNull();
  });
});
