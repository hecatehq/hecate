import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProvidersAndModelsProvider } from "../../app/state/providersAndModels";
import {
  ApiError,
  createTeammate,
  deleteProjectRosterMember,
  deleteTeammate,
  getProjectRoster,
  getTeammateOutcomes,
  getTeammateMemory,
  previewTeammateBenchmark,
  previewTeammateMemory,
  confirmTeammateMemory,
  getTeammates,
  putProjectRosterMember,
  updateTeammate,
} from "../../lib/api";
import type { AgentPresetRecord } from "../../types/agent-preset";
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
  getTeammateOutcomes: vi.fn(),
  getTeammateMemory: vi.fn(),
  previewTeammateBenchmark: vi.fn(),
  previewTeammateMemory: vi.fn(),
  confirmTeammateMemory: vi.fn(),
  getTeammates: vi.fn(),
}));

const now = "2026-06-01T10:00:00Z";
const athena = { id: "a", name: "Athena", created_at: now, updated_at: now };
const reviewPolicy: AgentPresetRecord = {
  id: "reviewer",
  name: "Reviewer",
  surface: "hecate_chat",
  built_in: true,
  tools_enabled: true,
  writes_allowed: false,
  network_allowed: false,
  browser_interactions_allowed: false,
  approval_policy: "require",
  project_memory_policy: "inherit",
  context_source_policy: "inherit",
  provider_hint: "local",
  model_hint: "small",
  instructions: "Review privately.",
};
const presets = [
  reviewPolicy,
  {
    ...reviewPolicy,
    id: "author",
    name: "Author",
    built_in: false,
    surface: "any",
    writes_allowed: true,
  },
  { ...reviewPolicy, id: "direct", tools_enabled: false },
  { ...reviewPolicy, id: "tasks", surface: "hecate_task" },
  { ...reviewPolicy, id: "external", surface: "external_agent" },
];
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
      roots={[]}
      providerOptions={[]}
      agentPresets={presets}
      agentPresetsError=""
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

  it("shares only a reviewed version with a chosen active peer and retires it from open notebooks", async () => {
    const user = userEvent.setup();
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [
        athena,
        { ...athena, id: "b" },
        { ...athena, id: "c", name: "Leaving" },
        { ...athena, id: "d", name: "Elsewhere" },
      ],
    });
    vi.mocked(getProjectRoster).mockResolvedValue({
      object: "project_roster",
      data: [
        member,
        { ...member, teammate_id: "b", membership_revision: "m2" },
        { ...member, teammate_id: "c", membership_revision: "m3", removal_mode: "finish" },
      ],
    });
    const target = {
      scope: "project",
      project_id: "first",
      teammate_id: "a",
      membership_revision: "m1",
    } as const;
    const version = {
      text: "Use Bun.",
      source: "operator",
      created_at: now,
      reusable: false,
    } as const;
    const lesson = {
      id: "l",
      status: "saved" as const,
      versions: [{ ...version, text: "Old text" }, version],
    };
    const data = { ...target, revision: "r1", lessons: [lesson] };
    const object = "teammate_memory" as const;
    const peer = {
      ...target,
      teammate_id: "b",
      membership_revision: "m2",
      lessons: [],
      revision: "",
    };
    const grant = {
      recipient_id: "b",
      recipient_membership_revision: "m2",
      lesson_id: "l",
      version: 2,
    };
    const shared = { ...data, revision: "r2", shares: [{ ...grant, id: "issued" }] };
    const received = {
      id: "issued",
      source_id: "a",
      source_membership_revision: "m1",
      version: 2,
      text: "Use Bun.",
    };
    const late = deferred<Awaited<ReturnType<typeof getTeammateMemory>>>();
    vi.mocked(getTeammateMemory)
      .mockResolvedValueOnce({ object, data })
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ object, data: { ...peer, received: [received] } });
    vi.mocked(previewTeammateMemory)
      .mockResolvedValueOnce({
        object,
        data: { ...data, preview_digest: "share", shares: [{ ...grant, id: "temporary" }] },
      })
      .mockResolvedValueOnce({ object, data: { ...data, revision: "r2", preview_digest: "stop" } });
    vi.mocked(confirmTeammateMemory)
      .mockResolvedValueOnce({ object, data: shared })
      .mockResolvedValueOnce({ object, data: { ...data, revision: "r3" } });

    render(<Harness />);
    const owner = await screen.findByRole("button", { name: "Private memory for Athena · a" });
    const other = () => button("Private memory for Athena · b");
    await user.click(owner);
    await user.click(other());
    await user.click(button("Share lesson 1"));
    const select = screen.getByRole("combobox", { name: "Share with" });
    expect(select).toHaveFocus();
    expect(select).toHaveValue("");
    expect(
      within(select)
        .getAllByRole("option")
        .map((item) => item.textContent),
    ).toEqual(["Choose a project teammate", "Athena · b"]);
    expect(button("Review sharing")).toBeDisabled();
    await user.selectOptions(select, "b");
    expect(previewTeammateMemory).not.toHaveBeenCalled();
    await user.click(button("Review sharing"));
    const share = { action: "share", expected_revision: "r1", ...grant };
    expect(previewTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      target,
      share,
      expect.any(AbortSignal),
    );
    expect(screen.getByRole("heading", { name: "Share with Athena · b?" })).toHaveFocus();
    expect(screen.getByText("Use Bun.")).toBeVisible();
    expect(screen.queryByText("Old text")).toBeNull();
    expect(confirmTeammateMemory).not.toHaveBeenCalled();
    await user.click(button("Confirm sharing"));
    expect(confirmTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      target,
      { ...share, preview_digest: "share" },
      expect.any(AbortSignal),
    );
    expect(owner).toHaveFocus();
    await act(async () => late.resolve({ object, data: peer }));
    expect(other()).toHaveAttribute("aria-expanded", "false");
    await user.click(other());
    const incoming = within(screen.getByRole("region", { name: "Private memory for Athena · b" }));
    expect(incoming.getByText("Shared by Athena · a · v2")).toBeVisible();
    expect(incoming.getByText("Use Bun.")).toBeVisible();
    expect(incoming.queryByRole("button", { name: /Share|Pause|Correct|Forget/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Share lesson 1" })).toBeNull();
    await user.click(button("Stop sharing lesson 1 with Athena · b"));
    const stop = { action: "retire", expected_revision: "r2", share_id: "issued" };
    expect(previewTeammateMemory).toHaveBeenLastCalledWith(target, stop, expect.any(AbortSignal));
    expect(screen.getByRole("heading", { name: "Stop sharing with Athena · b?" })).toHaveFocus();
    expect(confirmTeammateMemory).toHaveBeenCalledTimes(1);
    await user.click(button("Confirm stop sharing"));
    expect(confirmTeammateMemory).toHaveBeenLastCalledWith(
      target,
      { ...stop, preview_digest: "stop" },
      expect.any(AbortSignal),
    );
    expect(other()).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText(/Shared by/)).toBeNull();
    expect(incoming.getByText(/Shared lessons may have changed/)).toBeVisible();
    expect(button("Share lesson 1")).toBeEnabled();
  });

  it.each(["succeeds", "fails"])(
    "keeps a second member's draft when a peer's save %s",
    async (outcome) => {
      const user = userEvent.setup();
      vi.mocked(getTeammates).mockResolvedValue({
        object: "teammates",
        data: [athena, { ...athena, id: "b", name: "Artemis" }],
      });
      vi.mocked(getProjectRoster).mockResolvedValue({
        object: "project_roster",
        data: [member, { ...member, teammate_id: "b", membership_revision: "m2" }],
      });
      const object = "teammate_memory" as const;
      const owner = {
        scope: "project",
        project_id: "first",
        teammate_id: "a",
        membership_revision: "m1",
        revision: "",
      } as const;
      const peer = { ...owner, teammate_id: "b", membership_revision: "m2" };
      const version = {
        text: "Athena note",
        source: "operator",
        created_at: now,
        reusable: false,
      } as const;
      const lesson = { id: "l", status: "saved" as const, versions: [version] };
      vi.mocked(getTeammateMemory)
        .mockResolvedValueOnce({ object, data: { ...peer, lessons: [] } })
        .mockResolvedValueOnce({ object, data: { ...owner, lessons: [] } });
      vi.mocked(previewTeammateMemory).mockResolvedValue({
        object,
        data: { ...owner, lessons: [lesson], preview_digest: "digest" },
      });
      if (outcome === "fails")
        vi.mocked(confirmTeammateMemory).mockRejectedValue(new Error("lost reply"));
      else
        vi.mocked(confirmTeammateMemory).mockResolvedValue({
          object,
          data: { ...owner, revision: "r1", lessons: [lesson] },
        });

      render(<Harness />);
      await user.click(await screen.findByRole("button", { name: "Private memory for Artemis" }));
      await user.click(button("Add lesson"));
      const draft = screen.getByRole("textbox", { name: "Lesson text" });
      await user.type(draft, "Keep this draft");
      await user.click(button("Private memory for Athena"));
      const notebook = within(screen.getByRole("region", { name: "Private memory for Athena" }));
      await user.click(notebook.getByRole("button", { name: "Add lesson" }));
      await user.type(notebook.getByRole("textbox", { name: "Lesson text" }), version.text);
      await user.click(notebook.getByRole("button", { name: "Preview change" }));
      await user.click(button("Confirm add"));
      expect(confirmTeammateMemory).toHaveBeenCalledTimes(1);
      expect(draft).toBeVisible();
      expect(draft).toHaveValue("Keep this draft");
      expect(draft).toBeEnabled();
      expect(getTeammateMemory).toHaveBeenCalledTimes(2);
    },
  );

  it("loads work history for the selected membership only and retires it on project switch", async () => {
    const user = userEvent.setup();
    vi.mocked(getProjectRoster).mockResolvedValueOnce({ object: "project_roster", data: [member] });
    const late = deferred<Awaited<ReturnType<typeof getTeammateOutcomes>>>();
    vi.mocked(getTeammateOutcomes).mockReturnValue(late.promise);
    const view = render(<Harness />);
    const toggle = await screen.findByRole("button", { name: "Work history for Athena" });
    expect(button("Private memory for Athena")).toHaveAttribute("aria-expanded", "false");
    expect(getTeammateOutcomes).not.toHaveBeenCalled();
    await user.click(toggle);
    const target = {
      scope: "project",
      project_id: "first",
      teammate_id: "a",
      membership_revision: "m1",
    } as const;
    expect(getTeammateOutcomes).toHaveBeenCalledExactlyOnceWith(target, expect.any(AbortSignal));
    const signal = vi.mocked(getTeammateOutcomes).mock.calls[0][1];
    view.rerender(<Harness projectID="second" />);
    expect(signal?.aborted).toBe(true);
    await act(async () =>
      late.resolve({
        object: "teammate_outcomes",
        data: { ...target, sample_limit: 20, outcomes: [] },
      }),
    );
    expect(screen.queryByRole("region", { name: /Work history/ })).toBeNull();
  });

  it("confirms the selected idle teammate before removal, even when names match", async () => {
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
    expect(deleteProjectRosterMember).not.toHaveBeenCalled();
    expect(button("Cancel")).toHaveFocus();
    expect(button("Cancel")).toHaveAccessibleDescription(
      /permanently deletes their private lessons/,
    );
    await user.click(button("Confirm removal"));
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

  it("binds only a tools-enabled Chat or Any policy and keeps the project responsibility separate", async () => {
    const user = userEvent.setup();
    vi.mocked(getTeammates).mockResolvedValueOnce({ object: "teammates", data: [] });
    vi.mocked(createTeammate).mockResolvedValue({ object: "teammate", data: athena });
    render(<Harness />);
    await screen.findByText(/No teammates yet/);
    await user.click(button("Add teammate"));
    await user.type(screen.getByLabelText("Name"), "Athena");
    const picker = screen.getByRole("combobox", { name: "Chat profile" });
    expect(picker).toHaveValue("");
    expect(picker).toHaveAccessibleDescription(/new personal chats.*turns in all projects/);
    expect(
      within(picker)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["No profile", "Reviewer (reviewer)", "Author (author)"]);
    await user.selectOptions(picker, "reviewer");
    expect(picker).toHaveAccessibleDescription(/Read-only.*network off.*approvals: require/);
    expect(picker).toHaveAccessibleDescription(
      /New conversation defaults only.*provider: local.*model: small/,
    );
    expect(screen.queryByText(reviewPolicy.instructions!)).toBeNull();
    await user.selectOptions(screen.getByLabelText("Project responsibility"), "review");
    await user.click(button("Create and add"));
    expect(createTeammate).toHaveBeenCalledExactlyOnceWith({
      name: "Athena",
      description: "",
      agent_preset_id: "reviewer",
    });
    expect(putProjectRosterMember).toHaveBeenCalledExactlyOnceWith("first", "a", "review");
  });

  it("shows directory permissions and omits the binding on unrelated edits", async () => {
    const user = userEvent.setup();
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [
        {
          ...athena,
          agent_preset_id: "reviewer",
          execution_revision: "revision",
          agent_preset: {
            id: "reviewer",
            name: "Editor",
            tools_enabled: true,
            writes_allowed: true,
            network_allowed: true,
            approval_policy: "inherit",
          },
        },
      ],
    });
    vi.mocked(getProjectRoster).mockResolvedValue({ object: "project_roster", data: [member] });
    render(<Harness />);
    expect(
      await screen.findByText(/Chat profile: Editor.*Writes allowed.*network on/),
    ).toBeVisible();
    await user.click(button("Edit Athena"));
    const picker = screen.getByLabelText("Chat profile");
    expect(picker).toHaveDisplayValue("Editor (reviewer)");
    expect(picker).toHaveAccessibleDescription(/Writes allowed.*network on/);
    await user.type(screen.getByLabelText("Description"), "Shared notes");
    await user.click(button("Save teammate"));
    expect(updateTeammate).toHaveBeenCalledExactlyOnceWith("a", {
      name: "Athena",
      description: "Shared notes",
    });
    expect(putProjectRosterMember).not.toHaveBeenCalled();
  });

  it.each([
    ["clears", ""],
    ["replaces", "author"],
  ])("%s an unavailable binding even when the policy catalog is stale", async (_, choice) => {
    const user = userEvent.setup();
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [{ ...athena, agent_preset_id: "reviewer" }],
    });
    vi.mocked(getProjectRoster).mockResolvedValue({ object: "project_roster", data: [member] });
    render(<Harness />);
    expect(await screen.findByText(/Chat profile unavailable/)).toBeVisible();
    await user.click(button("Edit Athena"));
    const picker = screen.getByLabelText("Chat profile");
    expect(picker).toHaveDisplayValue("Unavailable profile (reviewer)");
    expect(picker).toHaveAccessibleDescription(/select No profile to clear/);
    await user.selectOptions(picker, choice);
    expect(screen.queryByText(/Chat profile unavailable/)).toBeNull();
    await user.click(button("Save teammate"));
    expect(updateTeammate).toHaveBeenCalledExactlyOnceWith("a", {
      name: "Athena",
      description: "",
      agent_preset_id: choice,
    });
    expect(putProjectRosterMember).not.toHaveBeenCalled();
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

  it("clears benchmark consent and keeps the roster open during a reviewed forget of an expired lesson", async () => {
    const user = userEvent.setup();
    const late = deferred<void>();
    const book = {
      scope: "project" as const,
      teammate_id: "a",
      project_id: "first",
      membership_revision: "m1",
      revision: "r1",
    };
    vi.mocked(getProjectRoster).mockResolvedValue({ object: "project_roster", data: [member] });
    vi.mocked(getTeammateMemory).mockResolvedValue({
      object: "teammate_memory",
      data: {
        ...book,
        lessons: [
          {
            id: "lesson",
            status: "saved",
            versions: [
              { source: "operator", text: "Check dependencies", reusable: false, created_at: now },
            ],
          },
        ],
      },
    });
    vi.mocked(previewTeammateMemory).mockResolvedValue({
      object: "teammate_memory",
      data: {
        ...book,
        lessons: [],
        preview_digest: "digest",
        prior_status: "expired",
      },
    });
    vi.mocked(confirmTeammateMemory).mockImplementation(async () => {
      await late.promise;
      return { object: "teammate_memory", data: { ...book, revision: "r2", lessons: [] } };
    });
    vi.mocked(getTeammateOutcomes).mockResolvedValue({
      object: "teammate_outcomes",
      data: { ...book, sample_limit: 20, outcomes: [] },
    });
    vi.mocked(previewTeammateBenchmark).mockResolvedValue({
      object: "teammate_benchmark_preview",
      data: {
        ...book,
        provider: "lab",
        model: "small",
        review_token: "review",
        lessons: [
          {
            id: "lesson",
            scope: "project",
            selected: true,
            reason: "saved",
            text: "Check dependencies",
            version: 1,
          },
        ],
      },
    });
    const models = [
      { id: "small", owned_by: "lab", metadata: { provider: "lab", provider_kind: "local" } },
    ];
    render(
      <ProvidersAndModelsProvider initialState={{ models }}>
        <Harness />
      </ProvidersAndModelsProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Work history for Athena" }));
    await user.click(button("Benchmark lessons"));
    await user.click(button("Benchmark model"));
    await user.click(await screen.findByRole("option", { name: "lab · small" }));
    fireEvent.change(screen.getByLabelText("Question 1"), { target: { value: "What to check?" } });
    fireEvent.change(screen.getByLabelText("Expected answer 1"), {
      target: { value: "Dependencies" },
    });
    await user.click(button("Review benchmark"));
    const benchmark = within(screen.getByRole("region", { name: "Benchmark lessons for Athena" }));
    expect(benchmark.getByText(/Check dependencies/)).toBeVisible();
    await user.click(button("Private memory for Athena"));
    await user.click(button("Forget lesson 1"));
    expect(screen.getByText(/Current · Expired/)).toBeVisible();
    await user.click(button("Confirm forget"));
    expect(benchmark.queryByText(/Check dependencies|Run benchmark/)).toBeNull();
    expect(button("Review benchmark")).toBeDisabled();
    for (const action of ["Close", "Edit Athena", "Remove Athena from project", "Add teammate"]) {
      expect(button(action)).toBeDisabled();
    }
    await user.keyboard("{Escape}");
    fireEvent.click(screen.getByRole("dialog").parentElement!);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => late.resolve());
    expect(await screen.findByText("No saved lessons yet.")).toBeVisible();
    expect(button("Review benchmark")).toBeEnabled();
    expect(button("Private memory for Athena")).toHaveFocus();
    expect(button("Close")).toBeEnabled();
  });

  it("prevents duplicate removal or dismissal while checking for work", async () => {
    const late = deferred<void>();
    vi.mocked(getProjectRoster).mockResolvedValueOnce({ object: "project_roster", data: [member] });
    vi.mocked(deleteProjectRosterMember).mockReturnValue(late.promise);
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText("Athena");
    await user.click(button("Remove Athena from project"));
    await user.click(button("Confirm removal"));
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
    await user.click(button("Confirm removal"));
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
    await user.click(button("Confirm removal"));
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
      expect(button("Work history for Athena")).toBeDisabled();
      expect(button("Private memory for Athena")).toBeDisabled();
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
    await user.click(button("Confirm removal"));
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
      await user.click(button("Confirm removal"));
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
