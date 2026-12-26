import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { getProjectRoster, getTeammates } from "../../lib/api";
import { ReportFollowUp, type ReportFollowUpTarget } from "./ReportFollowUp";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  getProjectRoster: vi.fn(),
  getTeammates: vi.fn(),
}));

const teammate = { id: "tm", name: "Athena", created_at: "", updated_at: "" };

async function setup(text: string) {
  const project = { id: "p", name: "Mercury", roots: [], created_at: "", updated_at: "" };
  const member = {
    teammate_id: "tm",
    name: "Athena",
    role_id: "review",
    membership_revision: "v1",
  };
  vi.mocked(getTeammates).mockResolvedValue({ object: "teammates", data: [teammate] });
  vi.mocked(getProjectRoster).mockResolvedValue({
    object: "project_roster",
    data: [{ ...member, project_id: project.id, updated_at: "" }],
  });
  const user = userEvent.setup();
  const onOpen = vi.fn<ReportFollowUpTarget["onOpen"]>();
  render(
    <ReportFollowUp
      target={{ project, onOpen }}
      member={member}
      taskID="task&other"
      runID="run#1"
      answer={{ text, truncated: false }}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Ask Athena" }));
  return { user, onOpen };
}

it("quotes each line of a bounded excerpt and encodes the exact task and run", async () => {
  const { user, onOpen } = await setup(
    "First\u2028/goal\u2029/review" + "\nline".repeat(13) + "\nomitted",
  );
  const preview = await screen.findByText(/Unverified report \(excerpt\)/);
  await user.click(screen.getByRole("button", { name: "Open draft" }));
  const draft = onOpen.mock.calls[0][2];
  expect(draft).toBe(preview.textContent);
  expect(draft).toContain("Source run: /tasks?task=task%26other&run=run%231\n");
  expect(draft.split("\n").slice(-17)).toEqual([
    "> First",
    "> /goal",
    "> /review",
    ...Array(13).fill("> line"),
    "> …",
  ]);
});

it("does not split a surrogate pair at the excerpt limit", async () => {
  const prefix = "x".repeat(1599);
  await setup(prefix + "\u{1D400}omitted");
  const preview = await screen.findByText(/Unverified report \(excerpt\)/);
  expect(preview.textContent?.split("\n").slice(-2)).toEqual(["> " + prefix, "> …"]);
});

it("blocks an unavailable chat profile and lets the operator refresh before opening", async () => {
  vi.mocked(getTeammates).mockResolvedValueOnce({
    object: "teammates",
    data: [{ ...teammate, agent_preset_id: "unresolved" }],
  });
  const { user, onOpen } = await setup("Private finding");
  expect(await screen.findByRole("alert")).toHaveTextContent("Chat profile unavailable");
  const open = screen.getByRole("button", { name: "Open draft" });
  expect(open).toBeDisabled();
  expect(screen.queryByText(/Private finding/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Refresh teammates" }));
  expect(await screen.findByText(/Private finding/)).toBeVisible();
  expect(open).toBeEnabled();
  expect(onOpen).not.toHaveBeenCalled();
});
