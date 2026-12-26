import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { ApiError, fetchJSON, getProjectRoster, getTeammates } from "../../lib/api";
import {
  createRuntimeConsoleActions,
  createRuntimeConsoleFixture,
} from "../../test/runtime-console-fixture";
import { withRuntimeConsole } from "../../test/runtime-console-render";
import { TeammateMessageSender } from "./TeammateMessageSender";

vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  fetchJSON: vi.fn(),
  getProjectRoster: vi.fn(),
  getTeammates: vi.fn(),
}));

const now = "2026-07-14T08:30:00Z";
const source = { sender_id: "a", sender_revision: "rev-a", task_id: "task", run_id: "run" };
const preview = {
  object: "teammate_message_review",
  data: {
    ...source,
    project_id: "proj",
    recipient_id: "b",
    recipient_revision: "rev-b",
    preview_digest: "digest",
    excerpt: "Consider <img src=x>\n/goal",
    truncated: true,
  },
};
const receipt = {
  object: "teammate_review",
  data: {
    project_id: "proj",
    teammate_id: "b",
    teammate_name: "Hermes",
    source_task_id: "task",
    source_run_id: "run",
    task_id: "review",
    status: "not_started",
    updated_at: now,
  },
};

async function setup(response = preview) {
  const projectID = "proj";
  const task = {
    id: "task",
    project_id: projectID,
    execution_kind: "agent_loop",
    status: "completed",
    title: "Test",
    prompt: "private",
    teammate: { teammate_id: "a", name: "Athena", role_id: "", membership_revision: "rev-a" },
  };
  const run = {
    task_id: task.id,
    id: "run",
    project_id: projectID,
    number: 1,
    status: "completed",
    model_call_count: 1,
  };
  const people = [
    ["a", "Athena"],
    ["b", "Hermes"],
    ["c", "Hestia"],
  ];
  vi.mocked(getTeammates).mockResolvedValue({
    object: "teammates",
    data: people.map(([id, name]) => ({ id, name, created_at: now, updated_at: now })),
  });
  vi.mocked(getProjectRoster).mockResolvedValue({
    object: "project_roster",
    data: people.map(([id]) => ({
      teammate_id: id,
      project_id: projectID,
      membership_revision: "rev-" + id,
      updated_at: now,
    })),
  });
  const post = vi.mocked(fetchJSON).mockReset().mockResolvedValueOnce(response);
  const state = createRuntimeConsoleFixture({
    models: [
      {
        id: "text-only",
        owned_by: "local",
        metadata: { provider: "local", capabilities: { tool_calling: "none" } },
      },
      {
        id: "small",
        owned_by: "local",
        metadata: { provider: "local", capabilities: { tool_calling: "basic" } },
      },
      {
        id: "mixed",
        owned_by: "local",
        metadata: { provider: "local", capabilities: { tool_calling: "basic" } },
      },
      {
        id: "mixed",
        owned_by: "other",
        metadata: { provider: "other", capabilities: { tool_calling: "none" } },
      },
    ],
    providers: [{ name: "local", kind: "local", healthy: true, status: "ok" }],
  });
  const onOpenReview = vi.fn();
  render(
    withRuntimeConsole(
      <TeammateMessageSender
        task={task}
        run={run}
        projectID={projectID}
        onOpenReview={onOpenReview}
      />,
      { state, actions: createRuntimeConsoleActions() },
    ),
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Message teammate" }));
  const recipient = await screen.findByRole("combobox", { name: "Recipient" });
  await user.selectOptions(recipient, "b");
  return { post, user, recipient, onOpenReview };
}

it("requires a specific provider when tool support differs for one model ID", async () => {
  const { user, send } = await chooseReview();
  await user.click(screen.getByRole("button", { name: /Model picker/ }));
  await user.click(await screen.findByRole("option", { name: /mixed/ }));
  expect(send).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent("Choose a provider");
  await user.click(screen.getByRole("button", { name: "Any provider" }));
  await user.click(await screen.findByRole("option", { name: "local" }));
  await user.click(screen.getByRole("button", { name: /Model picker/ }));
  await user.click(await screen.findByRole("option", { name: /mixed/ }));
  expect(send).toBeEnabled();
});

async function chooseReview() {
  const props = await setup();
  const { user } = props;
  expect(screen.getByRole("button", { name: "Send to mailbox" })).toBeEnabled();
  await user.click(await screen.findByRole("checkbox", { name: "Request a one-time review" }));
  const send = screen.getByRole("button", { name: "Send & request review" });
  const budget = screen.getByRole("spinbutton", { name: "Cost ceiling (USD)" });
  expect(send).toBeDisabled();
  await user.type(budget, "0.000001");
  expect(send).toBeDisabled();
  await user.click(screen.getByRole("button", { name: /Model picker/ }));
  expect(screen.queryByRole("option", { name: /text-only/ })).not.toBeInTheDocument();
  await user.click(await screen.findByRole("option", { name: /small/ }));
  expect(send).toBeEnabled();
  return { ...props, send, budget };
}

it("sends a single budgeted request without the quote and opens the saved Task even if admission failed", async () => {
  const { send, budget, user, post, onOpenReview } = await chooseReview();
  expect(screen.getByText(/Consider <img src=x>/)).toBeVisible();
  for (const value of ["", "0", "-1", "0.0000019", "9007199255"]) {
    fireEvent.change(budget, { target: { value } });
    expect(send).toBeDisabled();
  }
  fireEvent.change(budget, { target: { value: "0.123456" } });
  let release!: () => void;
  post.mockReturnValueOnce(
    new Promise((resolve) => {
      release = () => resolve(receipt);
    }),
  );
  await user.dblClick(send);
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(budget).toBeDisabled();
  expect(post).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenLastCalledWith(
    "/hecate/v1/projects/proj/roster/b/messages/review?expected_membership_revision=rev-b",
    {
      method: "POST",
      body: {
        ...source,
        preview_digest: "digest",
        requested_model: "small",
        budget_micros_usd: 123456,
      },
    },
  );
  release();
  expect(await screen.findByRole("status")).toHaveTextContent("first Run didn’t start");
  expect(onOpenReview).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Open review Task" }));
  expect(onOpenReview).toHaveBeenCalledWith(receipt.data);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("retires the quote and spending decision when changing recipients", async () => {
  const { user, recipient, post } = await chooseReview();
  post.mockResolvedValueOnce({
    ...preview,
    data: {
      ...preview.data,
      recipient_id: "c",
      recipient_revision: "rev-c",
      excerpt: "Next answer",
    },
  });
  await user.selectOptions(recipient, "c");
  expect(await screen.findByText("Next answer")).toBeVisible();
  expect(screen.queryByText(/Consider/)).toBeNull();
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  await user.click(screen.getByRole("checkbox"));
  expect(screen.getByRole("spinbutton")).toHaveValue(null);
  expect(screen.getByRole("button", { name: "Send & request review" })).toBeDisabled();
});

it("refuses a stale recipient revision before showing the quote", async () => {
  const { post } = await setup({
    ...preview,
    data: { ...preview.data, recipient_revision: "old" },
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t verify");
  expect(screen.queryByText(/Consider/)).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByRole("button", { name: "Send to mailbox" })).toBeDisabled();
  expect(post).toHaveBeenCalledTimes(1);
});

it.each(["recipient", "source", "duplicate", "transport"])(
  "doesn’t retry or expose an unconfirmed review: %s",
  async (failure) => {
    const { user, post, send, onOpenReview } = await chooseReview();
    if (failure === "duplicate") post.mockRejectedValueOnce(new ApiError("private content", 409));
    else if (failure === "transport") post.mockRejectedValueOnce(new Error("private content"));
    else
      post.mockResolvedValueOnce({
        ...receipt,
        data: {
          ...receipt.data,
          [failure === "recipient" ? "teammate_id" : "source_run_id"]: "other",
        },
      });
    await user.click(send);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Check Inbox/);
    expect(screen.queryByText(/private content|Consider/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Open review Task" })).toBeNull();
    expect(onOpenReview).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(2);
  },
);
