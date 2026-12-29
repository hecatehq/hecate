import { useState } from "react";
import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getProjectRoster,
  getTeammateActivity,
  getTeammates,
  getTeammateMemory,
  getTeammateOutcomes,
} from "../../lib/api";
import type { ChatSessionSummaryRecord } from "../../types/chat";
import { TeammateProfiles } from "./TeammateProfiles";

vi.mock("../../lib/api", () => ({
  ApiError: class extends Error {},
  getProjectRoster: vi.fn(),
  getTeammateActivity: vi.fn(),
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

const completed: ChatSessionSummaryRecord = {
  ...thread,
  status: "completed",
  workspace_mode: "persistent",
  workspace: "/managed/review",
};

function setup(
  projectID = "",
  sessions: ChatSessionSummaryRecord[] = [thread],
  activeSessionID = "",
  recentSessionIDs: string[] = [],
) {
  const props = {
    projectID,
    projectName: projectID ? "Mercury" : undefined,
    workspace: "",
    disabled: false,
    activeSessionID,
    recentSessionIDs,
    sessions,
    onOpenSession: vi.fn(async () => {}),
    onOpenTask: vi.fn(),
    onCreate: vi.fn(),
  };
  function Directory() {
    const [query, setQuery] = useState("");
    return <TeammateProfiles {...props} query={query} onQueryChange={setQuery} />;
  }
  render(<Directory />);
  return props;
}

describe("TeammateProfiles", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getTeammateActivity).mockRejectedValue(new Error("offline"));
    vi.mocked(getTeammates).mockResolvedValue({ object: "teammates", data: [sam] });
    vi.mocked(getProjectRoster).mockResolvedValue({ object: "project_roster", data: [member] });
  });
  it("resumes a single request before work and history, without starting anything", async () => {
    const props = setup("", [
      { ...completed, id: "last", updated_at: "2026-03-01T10:00:00Z" },
      thread,
      { ...thread, id: "waiting", title: "Confirm edits", status: "awaiting_approval" },
      { ...thread, id: "different", project_id: "proj", status: "awaiting_approval" },
      { ...thread, id: "agent", agent_id: "grok_build", status: "awaiting_approval" },
    ]);
    const row = await screen.findByRole("button", { name: "Resume with Sam" });
    expect(row).toHaveAccessibleDescription(/Confirm edits/);
    fireEvent.click(row);
    expect(props.onOpenSession).toHaveBeenCalledWith("waiting");
    expect(props.onCreate).not.toHaveBeenCalled();
    expect(getTeammateMemory).not.toHaveBeenCalled();
  });
  it.each([
    ["first", ["second"], "first"],
    ["", ["elsewhere", "second"], "second"],
    ["", [], "newest"],
  ] as const)(
    "prefers current, last visited, then newest (%s, %j)",
    async (active, recent, expected) => {
      const props = setup(
        "",
        [
          { ...completed, id: "first" },
          { ...completed, id: "second" },
          { ...completed, id: "newest", updated_at: "2026-03-04T10:00:00Z" },
        ],
        active,
        [...recent],
      );
      fireEvent.click(await screen.findByRole("button", { name: "Resume with Sam" }));
      expect(props.onOpenSession).toHaveBeenCalledWith(expected);
    },
  );
  it("asks the user to choose when multiple conversations are running", async () => {
    const props = setup("", [thread, { ...thread, id: "other", title: "Second" }]);
    fireEvent.click(await screen.findByRole("button", { name: "View Sam" }));
    const profile = within(screen.getByRole("dialog"));
    expect(profile.getByText("Review")).toBeVisible();
    expect(profile.getByText("Second")).toBeVisible();
    expect(props.onOpenSession).not.toHaveBeenCalled();
    expect(props.onCreate).not.toHaveBeenCalled();
  });
  it("does not resume a thread owned by an earlier roster revision", async () => {
    const current = { ...sam, project_id: "proj", membership_revision: "current" };
    const props = setup("proj", [
      {
        ...thread,
        id: "old",
        project_id: "proj",
        teammate: { ...current, membership_revision: "previous" },
      },
      { ...completed, id: "eligible", project_id: "proj", teammate: current },
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "Resume with Sam" }));
    expect(props.onOpenSession).toHaveBeenCalledWith("eligible");
  });
  it("offers only finished work for the current membership and binds the reviewed run", async () => {
    const teammate = {
      ...sam,
      project_id: "proj",
      membership_revision: "current",
      workspace_origin_id: "original",
      workspace_source_run_id: "previous",
    };
    const source = { ...completed, project_id: "proj", teammate };
    const props = setup("proj", [
      source,
      { ...source, id: "busy", status: "running" },
      { ...source, id: "no-run", latest_run_id: undefined },
      { ...source, id: "former", teammate: { ...teammate, membership_revision: "former" } },
      { ...source, id: "unmanaged", workspace_mode: "in_place" },
      { ...completed, id: "private" },
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam" }));
    const picker = screen.getByRole("combobox", { name: "Workspace" });
    expect(picker).toHaveValue("");
    expect(within(picker).getAllByRole("option")).toHaveLength(2);
    fireEvent.change(picker, { target: { value: source.id } });
    expect(picker).toHaveAccessibleDescription(
      /Edits are shared.*Messages stay separate.*hand off/,
    );
    expect(picker).not.toHaveAccessibleDescription(/new Task/);
    expect(props.onOpenSession).not.toHaveBeenCalled();
    expect(props.onCreate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(props.onCreate).toHaveBeenCalledWith({
      teammateID: sam.id,
      expectedMembershipRevision: "current",
      workspaceFrom: {
        sessionID: source.id,
        runID: source.latest_run_id,
        originID: "original",
        workspace: source.workspace,
      },
    });
  });

  it("explains the original personal thread’s context reset only when first sharing files", async () => {
    setup("", [
      completed,
      { ...completed, id: "shared", teammate: { ...sam, workspace_origin_id: "shared" } },
    ]);
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam" }));
    const picker = screen.getByRole("combobox", { name: "Workspace" });
    expect(picker).not.toHaveAccessibleDescription(/new Task/);
    fireEvent.change(picker, { target: { value: completed.id } });
    expect(picker).toHaveAccessibleDescription(
      /original conversation starts a new Task.*transcript stays visible.*model history and lesson approvals/,
    );
    fireEvent.change(picker, { target: { value: "shared" } });
    expect(picker).toHaveAccessibleDescription(/Edits are shared/);
    expect(picker).not.toHaveAccessibleDescription(/new Task/);
  });

  it("blocks a refreshed source until explicitly reselected or reset", async () => {
    const props = {
      query: "",
      onQueryChange: vi.fn(),
      projectID: "",
      workspace: "",
      activeSessionID: "",
      disabled: false,
      onOpenSession: vi.fn(),
      onCreate: vi.fn(),
    };
    const { rerender } = render(<TeammateProfiles {...props} sessions={[completed]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam" }));
    const picker = screen.getByRole("combobox", { name: "Workspace" });
    fireEvent.change(picker, { target: { value: completed.id } });
    const launch = screen.getByRole("button", { name: "New conversation" });
    rerender(
      <TeammateProfiles {...props} sessions={[{ ...completed, latest_run_id: "changed" }]} />,
    );
    expect(launch).toBeDisabled();
    expect(picker).toHaveAccessibleDescription(/Choose a workspace again/);
    fireEvent.change(picker, { target: { value: completed.id } });
    expect(launch).toBeEnabled();
    rerender(<TeammateProfiles {...props} sessions={[]} />);
    expect(launch).toBeDisabled();
    fireEvent.change(picker, { target: { value: "" } });
    fireEvent.click(launch);
    expect(props.onCreate).toHaveBeenCalledWith({ teammateID: sam.id });
  });

  it("leaves empty roster setup to the project picker while the directory refreshes", async () => {
    vi.mocked(getProjectRoster)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ object: "project_roster", data: [] });
    const props = setup("proj", []);
    const open = { name: "Open project roster" };
    expect(screen.queryByRole("button", open)).toBeNull();
    await screen.findByText(/Could not load the roster/);
    expect(screen.queryByRole("button", open)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh profiles" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Refresh profiles" })).toBeEnabled(),
    );
    expect(screen.queryByRole("button", open)).toBeNull();
    expect(props.onOpenSession).not.toHaveBeenCalled();
    expect(props.onCreate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh profiles" }));
    await screen.findByRole("button", { name: "Profile for Sam" });
    fireEvent.change(screen.getByRole("textbox", { name: "Search teammates and conversations" }), {
      target: { value: "absent" },
    });
    expect(screen.getByText("No matching teammates or conversations")).toBeVisible();
    expect(screen.queryByRole("button", open)).toBeNull();
  });
  it.each(["running", "awaiting_approval"] as const)(
    "shows %s goals by owner even when someone else started the conversation",
    async (status) => {
      vi.mocked(getTeammateActivity).mockResolvedValue({
        object: "teammate_activity",
        scope: "project",
        project_id: "proj",
        has_more: false,
        data: [
          {
            ...member,
            status,
            goals: [
              {
                session_id: "thread",
                goal_id: "goal",
                turn_id: "launch",
                launch_steps: 2,
                updated_at: "2026-07-14T08:30:00Z",
                status: "running",
              },
            ],
          },
        ],
      });
      const props = setup("proj", [
        {
          ...thread,
          project_id: "proj",
          teammate: { id: "other", name: "Lee", project_id: "proj", membership_revision: "other" },
        },
        {
          ...completed,
          id: "history",
          title: "Old work",
          project_id: "proj",
          teammate: { ...sam, project_id: "proj", membership_revision: "current" },
        },
      ]);
      const row = await screen.findByRole("button", { name: "Profile for Sam" });
      expect(screen.getByRole("button", { name: "View Sam" })).toHaveAccessibleDescription(
        status === "running" ? /Working/ : /Waiting for approval/,
      );
      fireEvent.click(row);
      const goals = within(screen.getByRole("region", { name: "Background goals" }));
      expect(goals.getByText("Working · 2 tasks this launch")).toBeVisible();
      expect(props.onOpenSession).not.toHaveBeenCalled();
      fireEvent.click(goals.getByRole("button", { name: /Review/ }));
      expect(props.onOpenSession).toHaveBeenCalledWith("thread");
      expect(props.onCreate).not.toHaveBeenCalled();
      expect(props.onOpenTask).not.toHaveBeenCalled();
    },
  );

  it("distinguishes an unloaded thread from a conflicting one and keeps focus on a failed refresh", async () => {
    const goal = {
      session_id: "older",
      goal_id: "initial",
      turn_id: "launch",
      launch_steps: 1,
      updated_at: "2026-07-14T08:30:00Z",
      status: "blocked" as const,
    };
    vi.mocked(getTeammateActivity).mockResolvedValueOnce({
      object: "teammate_activity",
      scope: "project",
      project_id: "proj",
      has_more: false,
      data: [{ ...member, status: "blocked", goals: [goal, { ...goal, session_id: thread.id }] }],
    });
    const props = setup("proj", [{ ...thread, project_id: "unrelated" }]);
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam" }));
    const profile = screen.getByRole("dialog");
    const goals = within(screen.getByRole("region", { name: "Background goals" }));
    expect(goals.getByText("Conversation unavailable")).toBeVisible();
    expect(goals.getAllByRole("button")).toHaveLength(1);
    const open = goals.getByRole("button", { name: /Open conversation/ });
    open.focus();
    fireEvent.focus(window);
    await within(profile).findByText("Status unavailable");
    // The failed snapshot removes the goal button before the dialog's
    // focus-repair effect runs. Verify the effect, not just the render.
    await waitFor(() => expect(profile.contains(document.activeElement)).toBe(true));
    expect(props.onOpenSession).not.toHaveBeenCalled();
  });

  it("retires outdated links on a roster change without moving a goal to the new membership", async () => {
    vi.mocked(getTeammateActivity).mockResolvedValue({
      object: "teammate_activity",
      scope: "project",
      project_id: "proj",
      has_more: false,
      data: [
        {
          ...member,
          membership_revision: "rejoined",
          status: "blocked",
          goals: [
            {
              session_id: "other",
              goal_id: "goal",
              turn_id: "launch",
              launch_steps: 1,
              updated_at: "2026-07-14T08:30:00Z",
              status: "blocked",
            },
          ],
        },
      ],
    });
    setup("proj");
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam" }));
    const profile = within(screen.getByRole("dialog"));
    expect(profile.getByText("Refresh profiles")).toBeVisible();
    expect(profile.queryByRole("button", { name: "Current work" })).toBeNull();
    vi.mocked(getTeammateActivity).mockRejectedValue(new Error("offline"));
    fireEvent.focus(window);
    await waitFor(() => expect(getTeammateActivity).toHaveBeenCalledTimes(2));
    expect(profile.getByText("Refresh profiles")).toBeVisible();
    expect(profile.queryByText("Background goals")).toBeNull();
    expect(profile.getByRole("button", { name: "New conversation" })).toBeDisabled();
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
    expect(profile.getByText("Status unavailable")).toBeVisible();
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
    expect(screen.queryByText(/Away|Visitor|Hecate/)).toBeNull();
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
    fireEvent.change(screen.getByRole("textbox", { name: "Search teammates and conversations" }), {
      target: { value: "integration" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam" }));
    expect(screen.getByRole("button", { name: "New conversation" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit teammate" })).toBeEnabled();
  });
  it("keeps Hecate's conversations and memory separate from a named teammate with the same name", async () => {
    const named = { ...sam, name: "HECATE" };
    vi.mocked(getTeammates).mockResolvedValue({ object: "teammates", data: [named] });
    const target = { scope: "personal" as const, teammate_id: "personal" };
    vi.mocked(getTeammateMemory).mockResolvedValue({
      object: "teammate_memory",
      data: { ...target, revision: "memory", lessons: [] },
    });
    const props = setup("", [
      { ...thread, teammate: named },
      { ...thread, id: "home", teammate: { id: "personal", name: "Hecate" }, title: "Plan" },
    ]);
    expect(
      await screen.findByRole("button", { name: "Profile for HECATE · 00001111" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Profile for Hecate" }));
    const profile = within(screen.getByRole("dialog"));
    expect(profile.getByText(/Your personal assistant/)).toBeVisible();
    expect(profile.getByText("Plan")).toBeVisible();
    expect(profile.queryByText("Review")).toBeNull();
    expect(getTeammateMemory).not.toHaveBeenCalled();
    fireEvent.click(profile.getByRole("button", { name: "Private memory for Hecate" }));
    await waitFor(() =>
      expect(getTeammateMemory).toHaveBeenCalledWith(target, expect.any(AbortSignal)),
    );
    fireEvent.click(profile.getByText("Plan"));
    expect(props.onOpenSession).toHaveBeenCalledWith("home");
  });
  it("does not grant a named identity the built-in profile when the directory is offline", async () => {
    vi.mocked(getTeammates).mockRejectedValue(new Error("offline"));
    const props = setup();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Profile for Hecate" }));
    expect(screen.queryByRole("button", { name: "Edit teammate" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(props.onCreate).toHaveBeenCalledWith({ teammateID: "personal" });
  });
});
