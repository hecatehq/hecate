import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { ProvidersAndModelsProvider } from "../../app/state/providersAndModels";
import { reviewParallelWork, startParallelWork } from "../../lib/api";
import type { AgentPresetRecord } from "../../types/agent-preset";
import { ParallelWorkModal } from "./ParallelWorkModal";

vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  reviewParallelWork: vi.fn(),
  startParallelWork: vi.fn(),
}));

const policy: AgentPresetRecord = {
  id: "builder",
  name: "Builder",
  surface: "hecate_task",
  tools_enabled: true,
  writes_allowed: true,
  network_allowed: false,
  browser_interactions_allowed: false,
  approval_policy: "require",
  project_memory_policy: "inherit",
  context_source_policy: "inherit",
};
const members = [
  { id: "a", label: "Athena", revision: "m1" },
  { id: "b", label: "Hermes", revision: "m2" },
];
const source = {
  id: "source",
  path: "/project",
  active: true,
  kind: "git",
  created_at: "",
  updated_at: "",
};
const input = {
  source_root: source.path,
  members: members.map((m, i) => ({
    teammate_id: m.id,
    expected_membership_revision: m.revision,
    title: "Task " + i,
    prompt: "Update " + i,
    agent_preset_id: policy.id,
    budget_micros_usd: (i + 1) * 1_000_000,
  })),
};

function setup() {
  const onOpenTask = vi.fn();
  const user = userEvent.setup();
  render(
    <ProvidersAndModelsProvider
      initialState={{
        models: [
          {
            id: "shared",
            owned_by: "one",
            metadata: { provider: "one", capabilities: { tool_calling: "none" } },
          },
          {
            id: "shared",
            owned_by: "two",
            metadata: { provider: "two", capabilities: { tool_calling: "basic" } },
          },
          {
            id: "supported",
            owned_by: "two",
            metadata: { provider: "two", capabilities: { tool_calling: "basic" } },
          },
        ],
      }}
    >
      <ParallelWorkModal
        projectID="p"
        projectName="Release"
        members={members}
        roots={[source, { ...source, id: "stale", active: false, path: "/inactive" }]}
        agentPresets={[
          policy,
          { ...policy, id: "chat", name: "Chat", surface: "hecate_chat" },
          { ...policy, id: "off", name: "Text", tools_enabled: false },
        ]}
        agentPresetsError=""
        providerOptions={[
          { id: "one", name: "One" },
          { id: "two", name: "Two" },
        ]}
        onOpenTask={onOpenTask}
        onBack={vi.fn()}
      />
    </ProvidersAndModelsProvider>,
  );
  fireEvent.change(screen.getByLabelText("Git source"), { target: { value: "/project" } });
  for (const [i, m] of members.entries()) {
    const row = within(screen.getByRole("group", { name: "Task " + (i + 1) }));
    const set = (label: string, value: string) =>
      fireEvent.change(row.getByLabelText(label), { target: { value } });
    set("Teammate", m.revision);
    set("Task title", "Task " + i);
    set("Instructions", "Update " + i);
    set("Work policy", "builder");
    set("Cost ceiling (USD)", String(i + 1));
  }
  return { user, onOpenTask, review: screen.getByRole("button", { name: "Review both Tasks" }) };
}

describe("Parallel work", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(reviewParallelWork).mockResolvedValue({
      object: "parallel_work_preview",
      data: {
        review_digest: "review",
        queue_workers: 1,
        tasks: input.members.map((order, i) => ({
          ...order,
          id: "",
          status: "not_started",
          project_id: "p",
          agent_preset_tools_enabled: true,
          parallel_base_commit: "abc",
          teammate: {
            name: members[i].label,
            teammate_id: members[i].id,
            role_id: "",
            membership_revision: members[i].revision,
          },
        })),
      },
    });
  });
  it("requires two different members and bounded orders, then starts only the reviewed pair", async () => {
    vi.mocked(startParallelWork).mockResolvedValue({
      object: "parallel_work",
      data: {
        group_id: "g",
        tasks: [
          { task_id: "t1", run_id: "r1", status: "admitted" },
          { task_id: "t2", status: "start_unconfirmed" },
        ],
      },
    });
    const { user, onOpenTask, review } = setup();
    expect(
      screen.queryByRole("option", { name: /^Chat$|^Text$|inactive/ }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("option", { name: "Athena" })[1]).toBeDisabled();
    const budget = screen.getAllByLabelText("Cost ceiling (USD)")[0];
    fireEvent.change(budget, { target: { value: "0.0000009" } });
    expect(review).toBeDisabled();
    fireEvent.change(budget, { target: { value: "1" } });
    await user.click(review);
    expect(reviewParallelWork).toHaveBeenCalledWith("p", input);
    expect(startParallelWork).not.toHaveBeenCalled();
    expect(screen.getByText(/One worker/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Start both Tasks" }));
    expect(startParallelWork).toHaveBeenCalledWith("p", { ...input, review_digest: "review" });
    expect(screen.getByText(/Start unconfirmed/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open Task 1" }));
    expect(onOpenTask).toHaveBeenCalledWith("t2");
  });
  it("requires a capable provider before offering a model with mixed tool support", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: /Model picker/ }));
    expect(screen.queryByRole("option", { name: /shared/ })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /supported/ })).toBeVisible();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Policy defaults" }));
    await user.click(screen.getByRole("option", { name: /Two/ }));
    await user.click(screen.getByRole("button", { name: /Model picker/ }));
    expect(screen.getByRole("option", { name: /shared/ })).toBeVisible();
  });
  it("does not replay an uncertain start", async () => {
    vi.mocked(startParallelWork).mockRejectedValue(new Error("network"));
    const { user, review } = setup();
    await user.click(review);
    await user.click(screen.getByRole("button", { name: "Start both Tasks" }));
    expect(screen.getByText(/Launch could not be confirmed/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Start both Tasks" })).not.toBeInTheDocument();
    expect(startParallelWork).toHaveBeenCalledTimes(1);
  });
});
