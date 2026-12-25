import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TaskRunRecovery } from "./TaskRunRecovery";

const task = {
  id: "task-1",
  title: "Check changes",
  prompt: "Check changes",
  execution_kind: "agent_loop",
  workspace_mode: "persistent",
  budget_micros_usd: 250_000,
  status: "failed",
};
const run = {
  id: "run-1",
  task_id: task.id,
  number: 2,
  status: "failed",
  model_call_count: 2,
  workspace_path: "/private/working/directory",
};

function setup(overrides: Partial<React.ComponentProps<typeof TaskRunRecovery>> = {}) {
  const props = {
    task,
    run,
    disabled: false,
    isQAV0Workflow: false,
    onRetry: vi.fn(),
    onResume: vi.fn(),
    ...overrides,
  };
  const user = userEvent.setup();
  render(<TaskRunRecovery {...props} />);
  const retry = screen.getByRole("button", { name: "Retry as new Run" });
  const resume = screen.getByRole("button", { name: "Resume in new Run" });
  return { props, user, retry, resume };
}

describe("TaskRunRecovery", () => {
  it("explains managed files, history, spend and approval rules before each action", async () => {
    const { props, user, retry, resume } = setup();
    expect(screen.getByRole("group", { name: "Recovery options for Run #2" })).toBeVisible();
    expect(retry).toHaveAccessibleDescription(
      /new conversation.*new managed workspace.*does not count.*Approval rules still apply/,
    );
    expect(resume).toHaveAccessibleDescription(
      /saved conversation if available.*workspace as it is now.*still counts.*Approval rules still apply/,
    );
    expect(screen.queryByText(run.workspace_path, { exact: false })).not.toBeInTheDocument();
    await user.tab();
    expect(retry).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(props.onRetry).toHaveBeenCalledTimes(1);
    expect(props.onResume).not.toHaveBeenCalled();
    await user.tab();
    expect(resume).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(props.onResume).toHaveBeenCalledTimes(1);
  });

  it("does not imply a reset for in-place operations or promise a shell continuation", () => {
    const { retry, resume } = setup({
      task: { ...task, execution_kind: "shell", workspace_mode: "in_place" },
    });
    expect(retry).toHaveAccessibleDescription(/without a checkpoint.*without undoing edits/);
    expect(resume).toHaveAccessibleDescription(/checkpoint details.*Actions may repeat/);
    expect(screen.queryByText(/conversation|ceiling/i)).not.toBeInTheDocument();
  });

  it("does not promise a fresh workspace for managed Chat segments or reusing an absent path", () => {
    const { retry, resume } = setup({
      task: { ...task, origin_kind: "chat", budget_micros_usd: 0 },
      run: { ...run, workspace_path: undefined },
    });
    expect(retry).toHaveAccessibleDescription(/Chat may reuse its managed workspace/);
    expect(resume).toHaveAccessibleDescription(/workspace settings/);
    expect(screen.queryByText(/ceiling/i)).not.toBeInTheDocument();
  });

  it("uses the retained QA workflow for both actions and respects the busy state", () => {
    const { retry, resume } = setup({
      run: { ...run, workflow_mode: "qa", workflow_version: "v0" },
      isQAV0Workflow: true,
      disabled: true,
    });
    for (const button of [retry, resume]) {
      expect(button).toHaveAccessibleDescription(/fresh, read-only QA workspace/);
      expect(button).toBeDisabled();
    }
    expect(screen.queryByText(/reuses this run/i)).not.toBeInTheDocument();
  });

  it("does not infer QA v0 behavior from a future workflow version", () => {
    const { resume } = setup({ run: { ...run, workflow_mode: "qa", workflow_version: "v1" } });
    expect(resume).toHaveAccessibleDescription(/Check the workflow/);
    expect(screen.queryByText(/read-only QA workspace/i)).not.toBeInTheDocument();
  });
});
