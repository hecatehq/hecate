import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, createTeammate, getAgentPresets, updateTeammate } from "../../lib/api";
import type { TeammateRecord, TeammateResponse } from "../../types/teammate";
import { TeammateEditor } from "./TeammateEditor";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  getAgentPresets: vi.fn(),
  createTeammate: vi.fn(),
  updateTeammate: vi.fn(),
}));

const routes = vi.hoisted(() => ({
  models: [
    { id: "writer", metadata: { provider: "other", capabilities: { tool_calling: "parallel" } } },
    { id: "writer", metadata: { provider: "local", capabilities: { tool_calling: "basic" } } },
    { id: "text", metadata: { provider: "local", capabilities: { tool_calling: "none" } } },
    {
      id: "down",
      metadata: {
        provider: "local",
        readiness: { ready: false },
        capabilities: { tool_calling: "basic" },
      },
    },
    { id: "missing", metadata: { provider: "noKey", capabilities: { tool_calling: "basic" } } },
  ],
  providers: ["other", "local", "noKey"].map((name) => ({ name })),
  providerPresets: [],
}));
vi.mock("../../app/state/chat", () => ({
  useChat: () => ({ state: { providerFilter: "local", model: "writer" } }),
}));
vi.mock("../../app/state/providersAndModels", () => ({
  useProvidersAndModels: () => ({ state: routes }),
}));
vi.mock("../../app/state/settings", () => ({
  useSettings: () => ({
    state: {
      config: {
        providers: [
          { id: "local", name: "LocalAI", kind: "local" },
          { id: "other", name: "Cloud", kind: "cloud", credential_configured: true },
          { id: "noKey", name: "No key", kind: "cloud", credential_configured: false },
        ],
      },
    },
  }),
}));

const member = { id: "tm_1", name: "Sam", created_at: "", updated_at: "" };
const policy = {
  id: "review",
  name: "Review",
  surface: "hecate_chat",
  tools_enabled: true,
  writes_allowed: false,
  network_allowed: false,
  approval_policy: "require",
  browser_interactions_allowed: false,
  project_memory_policy: "inherit",
  context_source_policy: "inherit",
  instructions: "Private instructions",
};

function setup(teammate?: TeammateRecord) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const user = userEvent.setup();
  const editor = render(<TeammateEditor teammate={teammate} onClose={onClose} onSaved={onSaved} />);
  return { onClose, onSaved, user, editor };
}

describe("TeammateEditor", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAgentPresets).mockResolvedValue({
      object: "agent_presets",
      data: [policy, { ...policy, id: "tasks", surface: "hecate_task", name: "Task only" }],
    });
  });

  it("starts from a job, keeps provider instances distinct and retries only the same draft", async () => {
    const saved = {
      ...member,
      agent_preset_id: policy.id,
      execution_revision: "rev",
      agent_preset: { ...policy, provider_hint: "local", model_hint: "writer" },
    };
    vi.mocked(createTeammate)
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce({ object: "teammate", data: saved });
    const { user, onSaved } = setup();
    const job = screen.getByRole("textbox", { name: /What should/ });
    expect(job).toHaveFocus();
    expect(screen.getAllByRole("option")).toHaveLength(2);
    const model = screen.getByRole("combobox", { name: "Default model" });
    expect(model).toHaveDisplayValue("writer");
    expect(model).toHaveAccessibleDescription(/Local · LocalAI/);
    const save = screen.getByRole("button", { name: "Create teammate" });
    await user.type(job, "  Review changes ");
    expect(save).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Sam");
    expect(getAgentPresets).not.toHaveBeenCalled();
    await user.click(save);
    expect(job).toBeDisabled();
    expect(createTeammate).toHaveBeenCalledWith({
      name: "Sam",
      job: {
        request_id: expect.stringMatching(/^[a-f0-9]{32}$/),
        instructions: "Review changes",
        provider: "local",
        model: "writer",
      },
    });
    expect(onSaved).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Retry save" }));
    expect(vi.mocked(createTeammate).mock.calls[1]).toEqual(
      vi.mocked(createTeammate).mock.calls[0],
    );
    expect(onSaved).toHaveBeenCalledWith(saved);
  });

  it("stops a retry when the directory entry changed and refreshes on close", async () => {
    vi.mocked(createTeammate)
      .mockRejectedValueOnce(new Error("lost"))
      .mockRejectedValueOnce(new ApiError("private detail", 409, "conflict"));
    const { user, onClose, onSaved } = setup();
    await user.type(screen.getByRole("textbox", { name: /What should/ }), "Review");
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Sam");
    await user.click(screen.getByRole("button", { name: "Create teammate" }));
    await user.click(screen.getByRole("button", { name: "Retry save" }));
    expect(screen.getByText(/teammate or policy changed/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Create teammate" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Use a saved profile/ })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledWith(true);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("does not silently switch a draft to another connection when the chosen route disappears", async () => {
    const { user, editor, onClose, onSaved } = setup();
    const props = { onClose, onSaved };
    await user.type(screen.getByRole("textbox", { name: /What should/ }), "Review");
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Sam");
    const prior = routes.models;
    try {
      routes.models = prior.slice(0, 1);
      editor.rerender(<TeammateEditor {...props} />);
      expect(screen.getByRole("combobox", { name: "Default model" })).toHaveValue("");
      expect(screen.getByRole("button", { name: "Create teammate" })).toBeDisabled();
      routes.models = [];
      editor.rerender(<TeammateEditor {...props} />);
      expect(screen.getByText(/tool-capable cloud or local model/)).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(onClose).toHaveBeenCalledWith(false);
      expect(createTeammate).not.toHaveBeenCalled();
    } finally {
      routes.models = prior;
    }
  });

  it("reviews eligible grants and creates only the named identity and its policy reference", async () => {
    const saved = { ...member, agent_preset_id: policy.id, description: "Review patches" };
    vi.mocked(createTeammate).mockResolvedValue({ object: "teammate", data: saved });
    const { user, onSaved } = setup();
    await user.click(screen.getByRole("button", { name: /Use a saved profile/ }));
    const name = screen.getByRole("textbox", { name: "Name" });
    const save = screen.getByRole("button", { name: "Create teammate" });
    expect(name).toHaveFocus();
    expect(save).toBeDisabled();
    await user.type(name, "  Sam ");
    await user.type(screen.getByRole("textbox", { name: "Description" }), " Review patches ");
    await user.selectOptions(screen.getByRole("combobox", { name: "Chat profile" }), policy.id);
    expect(screen.queryByRole("option", { name: /Task only/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Read-only · network off · approvals: require/)).toBeVisible();
    expect(screen.queryByText(policy.instructions)).not.toBeInTheDocument();
    await user.click(save);
    expect(createTeammate).toHaveBeenCalledWith({
      name: "Sam",
      description: "Review patches",
      agent_preset_id: policy.id,
    });
    expect(onSaved).toHaveBeenCalledWith(saved);
  });

  it("never submits a hidden saved profile when returning from instructions", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: /Use a saved profile/ }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Sam");
    await user.selectOptions(screen.getByRole("combobox", { name: "Chat profile" }), policy.id);
    await user.click(screen.getByRole("button", { name: "Write new instructions" }));
    vi.mocked(getAgentPresets).mockRejectedValueOnce(new Error("network"));
    await user.click(screen.getByRole("button", { name: /Use a saved profile/ }));
    expect(await screen.findByText(/Could not load work policies/)).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Chat profile" })).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Create teammate" }));
    expect(createTeammate).toHaveBeenCalledWith({ name: "Sam", description: "" });
  });

  it("preserves an unavailable profile on rename even if the catalog fails", async () => {
    vi.mocked(getAgentPresets).mockRejectedValue(new Error("private provider details"));
    const edit = { ...member, agent_preset_id: "missing" };
    vi.mocked(updateTeammate).mockResolvedValue({
      object: "teammate",
      data: { ...edit, name: "Sam II" },
    });
    const { user } = setup(edit);
    expect(await screen.findByText(/Could not load work policies/)).toBeVisible();
    expect(screen.getByText(/every project/)).toBeVisible();
    await user.type(screen.getByRole("textbox", { name: "Name" }), " II");
    await user.click(screen.getByRole("button", { name: "Save teammate" }));
    expect(updateTeammate).toHaveBeenCalledWith(member.id, { name: "Sam II", description: "" });
  });

  it("clears a profile only by explicit selection and holds the dialog during save", async () => {
    let finish!: (result: TeammateResponse) => void;
    vi.mocked(updateTeammate).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { user, onClose, onSaved } = setup({ ...member, agent_preset_id: "missing" });
    await user.selectOptions(screen.getByRole("combobox"), "");
    await user.click(screen.getByRole("button", { name: "Save teammate" }));
    expect(updateTeammate).toHaveBeenCalledWith(member.id, {
      name: "Sam",
      description: "",
      agent_preset_id: "",
    });
    const name = screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
    expect(name).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await user.keyboard("{Escape}");
    fireEvent.submit(name.form!);
    expect(updateTeammate).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish({ object: "teammate", data: member }));
    expect(onSaved).toHaveBeenCalledWith(member);
  });

  it("retains inputs after rejection without reflecting raw errors or treating a different identity as saved", async () => {
    vi.mocked(updateTeammate)
      .mockRejectedValueOnce(new ApiError("internal detail", 400))
      .mockResolvedValueOnce({ object: "teammate", data: { ...member, id: "wrong" } });
    const { user, onSaved, onClose } = setup(member);
    const name = screen.getByRole("textbox", { name: "Name" });
    await user.type(name, " II");
    const save = screen.getByRole("button", { name: "Save teammate" });
    await user.click(save);
    expect(await screen.findByText(/Check the name/)).toBeVisible();
    expect(screen.queryByText(/internal detail/)).not.toBeInTheDocument();
    expect(name).toHaveValue("Sam II");
    await user.click(save);
    expect(await screen.findByText(/Could not confirm/)).toBeVisible();
    expect(onSaved).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it("prevents duplicate creation when the response was lost", async () => {
    vi.mocked(createTeammate).mockRejectedValue(new Error("network"));
    const { user, onSaved, onClose } = setup();
    await user.click(screen.getByRole("button", { name: /Use a saved profile/ }));
    const name = screen.getByRole("textbox", { name: "Name" });
    const save = screen.getByRole("button", { name: "Create teammate" });
    fireEvent.change(name, { target: { value: "Sam\u202e" } });
    expect(save).toBeDisabled();
    fireEvent.change(name, { target: { value: "Sam" } });
    await user.click(save);
    expect(await screen.findByText(/Check Teammates/)).toBeVisible();
    expect(save).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(createTeammate).toHaveBeenCalledOnce();
    expect(onSaved).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it("ignores an old save after switching to another identity", async () => {
    let finish!: (result: TeammateResponse) => void;
    vi.mocked(updateTeammate).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { editor, onSaved, onClose, user } = setup(member);
    await user.click(screen.getByRole("button", { name: "Save teammate" }));
    editor.rerender(
      <TeammateEditor
        teammate={{ ...member, id: "tm_2", name: "Lee" }}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );
    await act(async () => finish({ object: "teammate", data: member }));
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Lee");
  });

  it("does not allow editing the built-in personal identity", () => {
    setup({ ...member, id: "personal" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(getAgentPresets).not.toHaveBeenCalled();
  });
});
