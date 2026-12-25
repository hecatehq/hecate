import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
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
const finish = "Finish current work, then remove";
const stop = "Stop work and remove now";

function busy(token = "r1", title = "Review design", mode?: "finish" | "stop") {
  return new ApiError("Active work", 409, "roster.busy", {
    fields: {
      review_token: token,
      removal_mode: mode,
      active_runs: [{ task_id: "t", run_id: "r", title, status: "awaiting_approval" }],
    },
  });
}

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

  it("removes the selected idle teammate immediately, even when names match", async () => {
    const user = userEvent.setup();
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [athena, { ...athena, id: "teammate_12345678" }],
    });
    vi.mocked(getProjectRoster).mockResolvedValueOnce({
      object: "project_roster",
      data: [member, { ...member, teammate_id: "teammate_12345678", membership_revision: "m2" }],
    });
    render(<Harness />);
    await user.click(
      await screen.findByRole("button", { name: "Remove Athena · 12345678 from project" }),
    );
    expect(await screen.findByText(/No teammates yet/)).toBeVisible();
    expect(deleteProjectRosterMember).toHaveBeenCalledExactlyOnceWith(
      "first",
      "teammate_12345678",
      {
        expected_membership_revision: "m2",
      },
    );
    expect(deleteTeammate).not.toHaveBeenCalled();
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

  it("prevents duplicate removal or dismissal while checking for work", async () => {
    const late = deferred<void>();
    vi.mocked(getProjectRoster).mockResolvedValueOnce({ object: "project_roster", data: [member] });
    vi.mocked(deleteProjectRosterMember).mockReturnValue(late.promise);
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText("Athena");
    await user.click(button("Remove Athena from project"));
    expect(screen.getByRole("status")).toHaveTextContent("Removing Athena");
    expect(button("Cancel")).toBeDisabled();
    expect(button("Close")).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(deleteProjectRosterMember).toHaveBeenCalledExactlyOnceWith("first", "a", {
      expected_membership_revision: "m1",
    });
    expect(deleteTeammate).not.toHaveBeenCalled();
    await act(async () => late.resolve());
    await waitFor(() => expect(button("Add teammate")).toHaveFocus());
  });

  it("shows only the reviewed work, focuses Cancel, and cancels without a second request", async () => {
    vi.mocked(getProjectRoster).mockResolvedValue({ object: "project_roster", data: [member] });
    vi.mocked(deleteProjectRosterMember).mockRejectedValueOnce(busy());
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Remove Athena from project" }));
    expect(button("Cancel")).toHaveFocus();
    expect(button("Cancel")).toHaveAccessibleDescription(/Remove Athena from first/);
    expect(screen.getByText("Review design · awaiting approval")).toBeVisible();
    expect(button(finish)).toBeEnabled();
    expect(button(stop)).toBeEnabled();
    await user.tab({ shift: true });
    expect(screen.getByRole("region", { name: "Affected work" })).toHaveFocus();
    await user.tab();
    expect(button("Cancel")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(button("Remove Athena from project")).toBeEnabled();
    expect(screen.queryByRole("region", { name: "Affected work" })).toBeNull();
    expect(deleteProjectRosterMember).toHaveBeenCalledTimes(1);
  });

  it("requires a fresh decision after work changes and locks the modal during confirmation", async () => {
    const late = deferred<void>();
    vi.mocked(getProjectRoster).mockResolvedValueOnce({ object: "project_roster", data: [member] });
    vi.mocked(deleteProjectRosterMember)
      .mockRejectedValueOnce(busy())
      .mockRejectedValueOnce(busy("r2", "Check release"))
      .mockReturnValueOnce(late.promise);
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Remove Athena from project" }));
    await user.click(button(finish));
    expect(screen.getByRole("alert")).toHaveTextContent("Current work changed");
    expect(button("Cancel")).toHaveFocus();
    expect(screen.queryByText(/Review design/)).toBeNull();
    expect(screen.getByText(/Check release/)).toBeVisible();
    expect(deleteProjectRosterMember).toHaveBeenCalledTimes(2);
    expect(deleteProjectRosterMember).toHaveBeenLastCalledWith("first", "a", {
      expected_membership_revision: "m1",
      mode: "finish",
      review_token: "r1",
    });
    await user.click(button(stop));
    for (const action of ["Cancel", finish, stop, "Close"]) expect(button(action)).toBeDisabled();
    await user.keyboard("{Escape}");
    fireEvent.click(screen.getByRole("dialog").parentElement!);
    expect(onClose).not.toHaveBeenCalled();
    expect(deleteProjectRosterMember).toHaveBeenCalledTimes(3);
    expect(deleteProjectRosterMember).toHaveBeenLastCalledWith("first", "a", {
      expected_membership_revision: "m1",
      mode: "stop",
      review_token: "r2",
    });
    await act(async () => late.resolve());
    expect(await screen.findByText(/No teammates yet/)).toBeVisible();
  });

  it("excludes departing teammates from responsibility hints", async () => {
    vi.mocked(getProjectRoster).mockResolvedValue({
      object: "project_roster",
      data: [{ ...member, removal_mode: "finish" }],
    });
    const { result } = renderHook(() => useProjectRoster("first"));
    await waitFor(() => expect(result.current.members).toHaveLength(1));
    expect(result.current.byRole.has("review")).toBe(false);
  });

  it("refreshes pending removals with reads only and stops polling after departure", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(getProjectRoster).mockResolvedValueOnce({
        object: "project_roster",
        data: [{ ...member, removal_mode: "finish" }],
      });
      await act(async () => {
        render(<Harness />);
      });
      expect(screen.getByText("Finishing current work before removal")).toBeVisible();
      expect(screen.queryByRole("button", { name: /Change responsibility/ })).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.getByText(/No teammates yet/)).toBeVisible();
      await act(() => vi.advanceTimersByTimeAsync(6000));
      expect(getProjectRoster).toHaveBeenCalledTimes(2);
      expect(deleteProjectRosterMember).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("requires a fresh review after a failed stop and never offers to undo stopping", async () => {
    vi.mocked(getProjectRoster).mockResolvedValue({
      object: "project_roster",
      data: [{ ...member, removal_mode: "stop" }],
    });
    vi.mocked(deleteProjectRosterMember)
      .mockRejectedValueOnce(busy())
      .mockRejectedValueOnce(new ApiError("Partial stop", 500, "roster.stop_failed"))
      .mockRejectedValueOnce(busy("r2", "Last run", "stop"));
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Review removal of Athena" }));
    expect(screen.queryByRole("button", { name: finish })).toBeNull();
    await user.click(button(stop));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not confirm all work stopped");
    await user.click(button("Refresh roster"));
    expect(screen.getByText("Stopping work before removal")).toBeVisible();
    expect(deleteProjectRosterMember).toHaveBeenCalledTimes(2);
    await user.click(button("Review removal of Athena"));
    expect(deleteProjectRosterMember).toHaveBeenLastCalledWith("first", "a", {
      expected_membership_revision: "m1",
    });
    expect(screen.getByText(/Last run/)).toBeVisible();
    expect(button("Cancel")).toHaveFocus();
  });

  it("respects a stop requested elsewhere while the roster was open", async () => {
    vi.mocked(getProjectRoster)
      .mockResolvedValueOnce({ object: "project_roster", data: [member] })
      .mockResolvedValueOnce({
        object: "project_roster",
        data: [{ ...member, removal_mode: "stop" }],
      });
    vi.mocked(deleteProjectRosterMember).mockRejectedValueOnce(busy("r2", "Last run", "stop"));
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Remove Athena from project" }));
    expect(screen.queryByRole("button", { name: finish })).toBeNull();
    await user.click(button("Cancel"));
    expect(await screen.findByText("Stopping work before removal")).toBeVisible();
    expect(deleteProjectRosterMember).toHaveBeenCalledTimes(1);
  });

  it.each([new Error("connection lost"), busy(""), new ApiError("No details", 409, "roster.busy")])(
    "requires a refresh after an ambiguous or incomplete reply: %s",
    async (failure) => {
      vi.mocked(getProjectRoster).mockResolvedValueOnce({
        object: "project_roster",
        data: [member],
      });
      vi.mocked(deleteProjectRosterMember).mockRejectedValueOnce(failure);
      const user = userEvent.setup();
      render(<Harness />);
      await user.click(await screen.findByRole("button", { name: "Remove Athena from project" }));
      expect(screen.getByRole("alert")).toHaveTextContent("Removal could not be confirmed");
      expect(screen.queryByRole("button", { name: stop })).toBeNull();
      await user.click(button("Refresh roster"));
      expect(await screen.findByText(/No teammates yet/)).toBeVisible();
      expect(deleteProjectRosterMember).toHaveBeenCalledTimes(1);
    },
  );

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
