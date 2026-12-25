import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  createTeammate,
  deleteProjectRosterMember,
  deleteTeammate,
  getProjectRoster,
  getTeammates,
  putProjectRosterMember,
  updateTeammate,
} from "../../lib/api";
import { ProjectRosterModal } from "./ProjectRosterModal";
import { useProjectRoster } from "./useProjectRoster";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  createTeammate: vi.fn(),
  updateTeammate: vi.fn(),
  deleteTeammate: vi.fn(),
  deleteProjectRosterMember: vi.fn(),
  putProjectRosterMember: vi.fn(),
  getProjectRoster: vi.fn(),
  getTeammates: vi.fn(),
}));

const now = "2026-06-01T10:00:00Z";
const athena = { id: "a", name: "Athena", created_at: now, updated_at: now };
const member = {
  teammate_id: "a",
  project_id: "first",
  role_id: "review",
  updated_at: now,
  membership_revision: "m1",
};
const onClose = vi.fn();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function Harness({ projectID = "first" }: { projectID?: string }) {
  const roster = useProjectRoster(projectID);
  return (
    <ProjectRosterModal
      key={projectID}
      roster={roster}
      projectName={projectID}
      roles={[{ id: "review", project_id: projectID, name: "Review", built_in: true }]}
      onClose={onClose}
    />
  );
}

const button = (name: string) => screen.getByRole("button", { name });

describe("Project roster", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getTeammates).mockResolvedValue({ object: "teammates", data: [athena] });
    vi.mocked(getProjectRoster).mockResolvedValue({ object: "project_roster", data: [] });
  });

  it("disambiguates identical names before removing a teammate", async () => {
    const user = userEvent.setup();
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [athena, { ...athena, id: "teammate_12345678" }],
    });
    vi.mocked(getProjectRoster).mockResolvedValue({
      object: "project_roster",
      data: [member, { ...member, teammate_id: "teammate_12345678" }],
    });
    render(<Harness />);
    await user.click(
      await screen.findByRole("button", { name: "Remove Athena · 12345678 from project" }),
    );
    expect(screen.getByText("Athena · 12345678")).toBeVisible();
    expect(button("Cancel")).toHaveFocus();
    await user.click(button("Remove from project"));
    expect(deleteProjectRosterMember).toHaveBeenCalledExactlyOnceWith("first", "teammate_12345678");
  });

  it("reuses a newly created teammate after a membership failure", async () => {
    const user = userEvent.setup();
    vi.mocked(getTeammates).mockResolvedValueOnce({ object: "teammates", data: [] });
    vi.mocked(createTeammate).mockResolvedValue({ object: "teammate", data: athena });
    vi.mocked(putProjectRosterMember)
      .mockRejectedValueOnce(new ApiError("Role unavailable", 400))
      .mockResolvedValueOnce({ object: "project_roster_member", data: member });
    render(<Harness />);
    await screen.findByText(/No teammates yet/);
    await user.click(button("Add teammate"));
    expect(button("Create and add")).toBeDisabled();
    expect(screen.getByLabelText("Name")).toHaveFocus();
    await user.type(screen.getByLabelText("Name"), " Athena ");
    await user.type(screen.getByLabelText("Description"), "Reviewer");
    await user.selectOptions(screen.getByLabelText("Project responsibility"), "review");
    await user.click(button("Create and add"));
    expect(await screen.findByText(/Teammate created/)).toBeVisible();
    expect(createTeammate).toHaveBeenCalledWith({ name: "Athena", description: "Reviewer" });
    expect(screen.getByLabelText("Teammate")).toHaveValue("a");
    expect(screen.getByLabelText("Project responsibility")).toHaveValue("review");
    vi.mocked(getProjectRoster).mockResolvedValue({ object: "project_roster", data: [member] });
    await user.click(button("Add to project"));
    expect(await screen.findByText("Athena")).toBeVisible();
    expect(createTeammate).toHaveBeenCalledTimes(1);
    expect(putProjectRosterMember).toHaveBeenCalledTimes(2);
    expect(putProjectRosterMember).toHaveBeenLastCalledWith("first", "a", "review");
  });

  it("ignores an obsolete directory read after switching projects", async () => {
    const late = deferred<Awaited<ReturnType<typeof getProjectRoster>>>();
    vi.mocked(getProjectRoster).mockReturnValueOnce(late.promise);
    const { rerender } = render(<Harness />);
    rerender(<Harness projectID="second" />);
    await screen.findByText(/No teammates yet/);
    await act(async () => late.resolve({ object: "project_roster", data: [member] }));
    expect(screen.queryByText("Athena")).toBeNull();
    expect(screen.getByText("second")).toBeVisible();
  });

  it("does not start the second write if the project changed during creation", async () => {
    const late = deferred<Awaited<ReturnType<typeof createTeammate>>>();
    vi.mocked(getTeammates).mockResolvedValueOnce({ object: "teammates", data: [] });
    vi.mocked(createTeammate).mockReturnValueOnce(late.promise);
    const { rerender } = render(<Harness />);
    await screen.findByText(/No teammates yet/);
    fireEvent.click(button("Add teammate"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Athena" } });
    fireEvent.click(button("Create and add"));
    expect(createTeammate).toHaveBeenCalledTimes(1);
    rerender(<Harness projectID="second" />);
    await act(async () => late.resolve({ object: "teammate", data: athena }));
    expect(putProjectRosterMember).not.toHaveBeenCalled();
    expect(screen.getByText("second")).toBeVisible();
  });

  it("separates shared edits from clearing an unavailable responsibility", async () => {
    const user = userEvent.setup();
    vi.mocked(getProjectRoster).mockResolvedValue({
      object: "project_roster",
      data: [{ ...member, role_id: "gone" }],
    });
    render(<Harness />);
    await screen.findByText("Athena");
    await user.click(button("Edit Athena"));
    expect(screen.getByText(/every project on this runtime/)).toBeVisible();
    await user.type(screen.getByLabelText("Description"), "Shared notes");
    await user.click(button("Save teammate"));
    expect(updateTeammate).toHaveBeenCalledWith("a", {
      name: "Athena",
      description: "Shared notes",
    });
    expect(putProjectRosterMember).not.toHaveBeenCalled();
    await screen.findByText("Athena");
    await user.click(button("Change responsibility for Athena"));
    expect(button("Save responsibility")).toBeDisabled();
    expect(screen.queryByText(/Existing tasks keep their history/)).toBeNull();
    await user.selectOptions(screen.getByLabelText("Project responsibility"), "");
    expect(screen.getByText(/Existing tasks keep their history/)).toBeVisible();
    await user.click(button("Save responsibility"));
    expect(putProjectRosterMember).toHaveBeenCalledWith("first", "a", "");
  });

  it("requires confirmation and prevents duplicate removal or dismissal during a write", async () => {
    const late = deferred<void>();
    vi.mocked(getProjectRoster).mockResolvedValueOnce({ object: "project_roster", data: [member] });
    vi.mocked(deleteProjectRosterMember).mockReturnValue(late.promise);
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText("Athena");
    await user.click(button("Remove Athena from project"));
    expect(screen.getByText(/Existing tasks keep their history/)).toBeVisible();
    expect(deleteProjectRosterMember).not.toHaveBeenCalled();
    await user.dblClick(button("Remove from project"));
    expect(button("Close")).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(deleteProjectRosterMember).toHaveBeenCalledExactlyOnceWith("first", "a");
    expect(deleteTeammate).not.toHaveBeenCalled();
    await act(async () => late.resolve());
    await waitFor(() => expect(button("Add teammate")).toHaveFocus());
  });

  it("surfaces global deletion conflicts for teammates used elsewhere", async () => {
    const user = userEvent.setup();
    vi.mocked(deleteTeammate).mockRejectedValue(new ApiError("In use", 409));
    render(<Harness />);
    await screen.findByText(/No teammates yet/);
    await user.click(button("Add teammate"));
    await user.click(button("Delete from runtime"));
    expect(deleteTeammate).not.toHaveBeenCalled();
    await user.click(button("Delete from runtime"));
    expect(await screen.findByText(/Remove this teammate from every project/)).toBeVisible();
    expect(deleteTeammate).toHaveBeenCalledExactlyOnceWith("a");
    expect(deleteProjectRosterMember).not.toHaveBeenCalled();
  });
});
