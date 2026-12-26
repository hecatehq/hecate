import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getProjectRoster,
  getTeammates,
  getTeammateMemory,
  getTeammateOutcomes,
} from "../../lib/api";
import type { ChatSessionSummaryRecord } from "../../types/chat";
import { TeammateProfiles } from "./TeammateProfiles";

vi.mock("../../lib/api", () => ({
  getProjectRoster: vi.fn(),
  getTeammates: vi.fn(),
  getTeammateMemory: vi.fn(),
  getTeammateOutcomes: vi.fn(),
}));

const sam = {
  id: "tm_00001111",
  name: "Sam",
  description: "Integration review",
  created_at: "",
  updated_at: "",
};
const member = {
  teammate_id: sam.id,
  project_id: "proj",
  membership_revision: "current",
  updated_at: "",
};
const thread: ChatSessionSummaryRecord = {
  id: "thread",
  title: "Review",
  workspace: "",
  status: "running",
  agent_id: "hecate",
  teammate: sam,
  message_count: 1,
  task_id: "task",
  latest_run_id: "run",
};

function setup(projectID = "", sessions: ChatSessionSummaryRecord[] = [thread]) {
  const props = {
    projectID,
    projectName: projectID ? "Mercury" : undefined,
    workspace: "",
    disabled: false,
    activeSessionID: "",
    sessions,
    onOpenSession: vi.fn(async () => {}),
    onOpenTask: vi.fn(),
    onCreate: vi.fn(),
  };
  render(<TeammateProfiles {...props} />);
  return props;
}

describe("TeammateProfiles", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getTeammates).mockResolvedValue({ object: "teammates", data: [sam] });
    vi.mocked(getProjectRoster).mockResolvedValue({ object: "project_roster", data: [member] });
  });
  it("shows relevant conversations and opens the exact backing run without loading private data", async () => {
    const props = setup("", [
      thread,
      { ...thread, id: "other", teammate: { id: "other", name: "Sam" }, title: "Other person" },
      { ...thread, id: "roster", project_id: "p", title: "Project thread" },
      { ...thread, id: "external", agent_id: "acp", title: "Adapter" },
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam" }));
    const profile = within(screen.getByRole("dialog"));
    expect(profile.getByText("Review")).toBeVisible();
    expect(profile.queryByText(/Other person|Project thread|Adapter/)).toBeNull();
    expect(getTeammateMemory).not.toHaveBeenCalled();
    expect(getTeammateOutcomes).not.toHaveBeenCalled();
    fireEvent.click(profile.getByRole("button", { name: "Open task for Review" }));
    expect(props.onOpenTask).toHaveBeenCalledWith("task", "run");
    expect(props.onOpenSession).not.toHaveBeenCalled();
    expect(props.onCreate).not.toHaveBeenCalled();
  });
  it("limits the project directory and conversation links to the current membership", async () => {
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [
        sam,
        { ...sam, id: "away", name: "Away" },
        { ...sam, id: "nonmember", name: "Visitor" },
      ],
    });
    vi.mocked(getProjectRoster).mockResolvedValue({
      object: "project_roster",
      data: [member, { ...member, teammate_id: "away", removal_mode: "finish" }],
    });
    const owner = { ...sam, project_id: "proj", membership_revision: "current" };
    const active = { ...thread, project_id: "proj", teammate: owner };
    const props = setup("proj", [
      active,
      {
        ...active,
        id: "left",
        title: "Removed",
        teammate: { ...owner, membership_revision: "old" },
      },
      { ...thread, id: "private", title: "Private" },
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam" }));
    expect(screen.queryByText(/Away|Visitor|Personal teammate/)).toBeNull();
    const profile = within(screen.getByRole("dialog"));
    expect(profile.queryByText(/^(Removed|Private)$/)).toBeNull();
    expect(profile.queryByRole("button", { name: /Edit teammate|Open task/ })).toBeNull();
    fireEvent.click(profile.getByText("Review"));
    expect(props.onOpenSession).toHaveBeenCalledWith(thread.id);
    expect(props.onCreate).not.toHaveBeenCalled();
  });
  it("requests memory only on demand and addresses new work by membership and execution revision", async () => {
    const preset = {
      id: "p",
      name: "Review",
      tools_enabled: true,
      network_allowed: false,
      writes_allowed: false,
    };
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [
        {
          ...sam,
          agent_preset_id: preset.id,
          agent_preset: preset,
          execution_revision: "profile-a",
        },
      ],
    });
    const target = {
      scope: "project" as const,
      teammate_id: sam.id,
      project_id: "proj",
      membership_revision: "current",
    };
    vi.mocked(getTeammateMemory).mockResolvedValue({
      object: "teammate_memory",
      data: { ...target, revision: "memory", lessons: [] },
    });
    const props = setup("proj");
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam" }));
    expect(screen.getByText(/Chat profile: Review/)).toHaveTextContent("Read-only");
    expect(getTeammateMemory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Private memory for Sam" }));
    await waitFor(() =>
      expect(getTeammateMemory).toHaveBeenCalledWith(target, expect.any(AbortSignal)),
    );
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(props.onCreate).toHaveBeenCalledWith({
      teammateID: sam.id,
      expectedMembershipRevision: "current",
      expectedExecutionRevision: "profile-a",
      teammatePreset: preset,
    });
  });
  it("keeps unavailable profiles inspectable without using another profile", async () => {
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [{ ...sam, agent_preset_id: "missing" }],
    });
    setup();
    fireEvent.change(screen.getByRole("textbox", { name: "Search profiles" }), {
      target: { value: "integration" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam" }));
    expect(screen.getByRole("button", { name: "New conversation" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit teammate" })).toBeEnabled();
  });
  it("does not grant a named identity the built-in profile when the directory is offline", async () => {
    vi.mocked(getTeammates).mockRejectedValue(new Error("offline"));
    const props = setup();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Profile for Personal teammate" }));
    expect(screen.queryByRole("button", { name: "Edit teammate" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(props.onCreate).toHaveBeenCalledWith({ teammateID: "personal" });
  });
});
