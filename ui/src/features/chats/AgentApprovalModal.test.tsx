import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { ChatApprovalRecord } from "../../types/chat";
import { AgentApprovalModal } from "./AgentApprovalModal";

function approvalRecord(overrides: Partial<ChatApprovalRecord> = {}): ChatApprovalRecord {
  return {
    id: "ap-1",
    session_id: "s",
    adapter_id: "codex",
    tool_kind: "fs",
    tool_name: "write_file",
    status: "pending",
    acp_options: [
      { option_id: "approve_once", kind: "allow_once", name: "Approve once" },
      { option_id: "approve_session", kind: "allow_always", name: "Approve for the session" },
    ],
    scope_choices: ["once", "session", "adapter_tool"],
    created_at: "2026-04-21T10:00:00Z",
    expires_at: "2026-04-21T10:05:00Z",
    ...overrides,
  };
}

function setup(
  fetchResult: ChatApprovalRecord | null = approvalRecord(),
  resolveResult = true,
  cancelResult = true,
) {
  const fetchApproval = vi.fn(async () => fetchResult);
  const onResolve = vi.fn(async () => resolveResult);
  const onCancel = vi.fn(async () => cancelResult);
  const onClose = vi.fn();
  return { fetchApproval, onResolve, onCancel, onClose };
}

describe("AgentApprovalModal", () => {
  it.each([
    { status: "resolved" },
    { id: "other" },
    { session_id: "other" },
    { adapter_id: "other" },
  ])("keeps changed or mismatched approval %j inert", async (overrides) => {
    const props = setup(approvalRecord(overrides));
    render(<AgentApprovalModal sessionID="s" approvalID="ap-1" adapterID="codex" {...props} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/no longer pending/);
    expect(screen.getByTestId("agent-approval-modal-submit")).toBeDisabled();
    expect(screen.getByTestId("agent-approval-modal-cancel")).toBeDisabled();
    expect(screen.queryByText(/write_file/)).toBeNull();
    expect(props.onResolve).not.toHaveBeenCalled();
    expect(props.onCancel).not.toHaveBeenCalled();
  });
  it("shows a loading state until the full row resolves, then renders adapter / tool identity", async () => {
    let resolveFetch!: (row: ChatApprovalRecord | null) => void;
    const fetchApproval = vi.fn(
      () =>
        new Promise<ChatApprovalRecord | null>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const { onResolve, onCancel, onClose } = setup();
    render(
      <AgentApprovalModal
        sessionID="s"
        approvalID="ap-1"
        onClose={onClose}
        fetchApproval={fetchApproval}
        onResolve={onResolve}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByTestId("agent-approval-modal-loading")).toBeTruthy();
    resolveFetch(approvalRecord());
    await waitFor(() => expect(screen.queryByTestId("agent-approval-modal-loading")).toBeNull());
    expect(screen.getByText(/codex/)).toBeTruthy();
    expect(screen.getByText(/fs · write_file/)).toBeTruthy();
  });

  it("shows a v2 operation as inert text and only offers the requested scope", async () => {
    const props = setup(
      approvalRecord({
        tool_name: "Run tests",
        scope_choices: ["once"],
        acp_options: [{ option_id: "accept", kind: "allow_once", name: "Allow once" }],
        operation: {
          description: "Run the workspace suite",
          command: "echo <b>text</b>\u202e",
          cwd: "/tmp/project",
          tool_title: "Run",
          tool_call_id: "call-1",
          terminal_id: "term-1",
          child_session_id: "reviewer",
        },
      }),
    );
    render(<AgentApprovalModal sessionID="s" approvalID="ap-1" {...props} />);
    const context = await screen.findByRole("region", { name: "Operation details" });
    expect(context.textContent).toContain("Run the workspace suite");
    expect(context.textContent).toContain("echo <b>text</b>\\u{202e}");
    expect(context.querySelector("b")).toBeNull();
    for (const field of ["/tmp/project", "call-1", "term-1", "reviewer"]) {
      expect(context.textContent).toContain(field);
    }
    expect(screen.queryByTestId("agent-approval-modal-scope-session")).toBeNull();
    await userEvent.click(screen.getByTestId("agent-approval-modal-submit"));
    expect(props.onResolve).toHaveBeenCalledWith("s", "ap-1", {
      decision: "approve",
      scope: "once",
      selected_option: "accept",
    });
  });

  it("seeds defaults from the row (first scope choice + first ACP option) and posts them on submit", async () => {
    const { fetchApproval, onResolve, onCancel, onClose } = setup();
    render(
      <AgentApprovalModal
        sessionID="s"
        approvalID="ap-1"
        onClose={onClose}
        fetchApproval={fetchApproval}
        onResolve={onResolve}
        onCancel={onCancel}
      />,
    );
    await waitFor(() => expect(fetchApproval).toHaveBeenCalled());
    const user = userEvent.setup();
    await user.click(screen.getByTestId("agent-approval-modal-submit"));
    await waitFor(() =>
      expect(onResolve).toHaveBeenCalledWith("s", "ap-1", {
        decision: "approve",
        scope: "once",
        selected_option: "approve_once",
      }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("explains deny/cancel semantics and selected grant scope", async () => {
    const { fetchApproval, onResolve, onCancel, onClose } = setup();
    render(
      <AgentApprovalModal
        sessionID="s"
        approvalID="ap-1"
        onClose={onClose}
        fetchApproval={fetchApproval}
        onResolve={onResolve}
        onCancel={onCancel}
      />,
    );
    await waitFor(() => expect(fetchApproval).toHaveBeenCalled());

    expect(await screen.findByText(/Deny rejects the action/)).toBeTruthy();
    expect(screen.getByText("allow always")).toBeTruthy();
    expect(screen.getByTestId("agent-approval-modal-scope-description").textContent).toContain(
      "Only this pending request",
    );

    const user = userEvent.setup();
    await user.click(screen.getByTestId("agent-approval-modal-scope-session"));
    expect(screen.getByTestId("agent-approval-modal-scope-description").textContent).toContain(
      "coding agent chat session",
    );
  });

  it("requires a confirm step when the broad agent-tool scope is picked", async () => {
    const { fetchApproval, onResolve, onCancel, onClose } = setup();
    render(
      <AgentApprovalModal
        sessionID="s"
        approvalID="ap-1"
        onClose={onClose}
        fetchApproval={fetchApproval}
        onResolve={onResolve}
        onCancel={onCancel}
      />,
    );
    await waitFor(() => expect(fetchApproval).toHaveBeenCalled());
    const user = userEvent.setup();

    // Pick the broad scope.
    await user.click(await screen.findByTestId("agent-approval-modal-scope-adapter_tool"));
    expect(screen.getByTestId("agent-approval-modal-broad-warning")).toBeTruthy();
    expect(screen.getByText("agent tool kind")).toBeTruthy();
    expect(screen.getByTestId("agent-approval-modal-scope-description").textContent).toContain(
      "Every future fs request",
    );
    expect(screen.queryByText("adapter_tool")).toBeNull();

    // First submit click only arms — must not have called onResolve yet.
    await user.click(screen.getByTestId("agent-approval-modal-submit"));
    expect(onResolve).not.toHaveBeenCalled();

    // Second submit click sends the resolve.
    await user.click(screen.getByTestId("agent-approval-modal-submit"));
    await waitFor(() => expect(onResolve).toHaveBeenCalled());
    expect(onResolve).toHaveBeenCalledWith(
      "s",
      "ap-1",
      expect.objectContaining({ decision: "approve", scope: "adapter_tool" }),
    );
  });

  it("renders MCP approvals and broad MCP scopes without raw tool-kind leakage", async () => {
    const { fetchApproval, onResolve, onCancel, onClose } = setup(
      approvalRecord({
        tool_kind: "mcp",
        tool_name: "docs/search",
        scope_choices: ["once", "workspace_tool", "adapter_tool"],
      }),
    );
    render(
      <AgentApprovalModal
        sessionID="s"
        approvalID="ap-1"
        onClose={onClose}
        fetchApproval={fetchApproval}
        onResolve={onResolve}
        onCancel={onCancel}
      />,
    );
    await waitFor(() => expect(fetchApproval).toHaveBeenCalled());
    expect(await screen.findByText("MCP tool · docs/search")).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByTestId("agent-approval-modal-scope-adapter_tool"));

    expect(screen.getByText("agent MCP tools")).toBeTruthy();
    expect(screen.getByTestId("agent-approval-modal-scope-description").textContent).toContain(
      "Every future MCP tool request",
    );
    expect(screen.getByTestId("agent-approval-modal-broad-warning").textContent).toContain(
      "future MCP tool requests",
    );
  });

  it("forwards a cancel-approval click to onCancel", async () => {
    const { fetchApproval, onResolve, onCancel, onClose } = setup();
    render(
      <AgentApprovalModal
        sessionID="s"
        approvalID="ap-1"
        onClose={onClose}
        fetchApproval={fetchApproval}
        onResolve={onResolve}
        onCancel={onCancel}
      />,
    );
    await waitFor(() => expect(fetchApproval).toHaveBeenCalled());
    const user = userEvent.setup();
    await user.click(screen.getByTestId("agent-approval-modal-cancel"));
    await waitFor(() => expect(onCancel).toHaveBeenCalledWith("s", "ap-1"));
    expect(onClose).toHaveBeenCalled();
  });

  it("renders an error without approval actions when the row fetch returns null", async () => {
    const { fetchApproval, onResolve, onCancel, onClose } = setup(null);
    render(
      <AgentApprovalModal
        sessionID="s"
        approvalID="ap-1"
        onClose={onClose}
        fetchApproval={fetchApproval}
        onResolve={onResolve}
        onCancel={onCancel}
      />,
    );
    await waitFor(() => expect(fetchApproval).toHaveBeenCalled());
    expect(await screen.findByText(/Could not load this approval/)).toBeTruthy();
  });

  it("flips the decision to deny and selects a reject option when available", async () => {
    const { fetchApproval, onResolve, onCancel, onClose } = setup(
      approvalRecord({
        acp_options: [
          { option_id: "approve_once", kind: "allow_once", name: "Approve once" },
          { option_id: "reject_once", kind: "reject_once", name: "Reject once" },
        ],
      }),
    );
    render(
      <AgentApprovalModal
        sessionID="s"
        approvalID="ap-1"
        onClose={onClose}
        fetchApproval={fetchApproval}
        onResolve={onResolve}
        onCancel={onCancel}
      />,
    );
    await waitFor(() => expect(fetchApproval).toHaveBeenCalled());
    const user = userEvent.setup();
    // findByTestId: the deny radio only renders after the row
    // resolves, and the loading skeleton can still be on screen
    // when fetchApproval's call is observed but its promise
    // microtask hasn't flushed yet (CI flake).
    await user.click(await screen.findByTestId("agent-approval-modal-decision-deny"));
    expect(
      screen.getByTestId("agent-approval-modal-option-approve_once").querySelector("input"),
    ).toBeDisabled();
    await user.click(screen.getByTestId("agent-approval-modal-submit"));
    await waitFor(() =>
      expect(onResolve).toHaveBeenCalledWith(
        "s",
        "ap-1",
        expect.objectContaining({
          decision: "deny",
          selected_option: "reject_once",
        }),
      ),
    );
  });

  it("does not send an allow selected_option when denying without reject options", async () => {
    const { fetchApproval, onResolve, onCancel, onClose } = setup();
    render(
      <AgentApprovalModal
        sessionID="s"
        approvalID="ap-1"
        onClose={onClose}
        fetchApproval={fetchApproval}
        onResolve={onResolve}
        onCancel={onCancel}
      />,
    );
    await waitFor(() => expect(fetchApproval).toHaveBeenCalled());
    const user = userEvent.setup();
    await user.click(screen.getByTestId("agent-approval-modal-decision-deny"));
    await user.click(screen.getByTestId("agent-approval-modal-submit"));
    await waitFor(() =>
      expect(onResolve).toHaveBeenCalledWith("s", "ap-1", {
        decision: "deny",
        scope: "once",
      }),
    );
  });

  it("keeps the submitted choice fixed until the response arrives", async () => {
    const props = setup();
    let finish!: (ok: boolean) => void;
    props.onResolve.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<AgentApprovalModal sessionID="s" approvalID="ap-1" {...props} />);
    const user = userEvent.setup();
    await screen.findByTestId("agent-approval-modal-decision-deny");
    await user.click(screen.getByTestId("agent-approval-modal-submit"));
    await user.keyboard("{Escape}");
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("agent-approval-modal-decision-deny")).toBeDisabled();
    expect(screen.getByTestId("agent-approval-modal-scope-once")).toBeDisabled();
    expect(screen.getByTestId("agent-approval-modal-note")).toBeDisabled();
    expect(screen.getByTestId("agent-approval-modal-cancel")).toBeDisabled();
    finish(true);
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
  });

  it("disables every decision mutation while the session is stopping", async () => {
    const { fetchApproval, onResolve, onCancel, onClose } = setup();
    render(
      <AgentApprovalModal
        sessionID="s"
        approvalID="ap-1"
        disabled
        onClose={onClose}
        fetchApproval={fetchApproval}
        onResolve={onResolve}
        onCancel={onCancel}
      />,
    );
    await waitFor(() => expect(fetchApproval).toHaveBeenCalled());

    expect(screen.getByTestId("agent-approval-modal-submit")).toBeDisabled();
    expect(screen.getByTestId("agent-approval-modal-cancel")).toBeDisabled();
    expect(screen.getByTestId("agent-approval-modal-decision-allow")).toBeDisabled();
    expect(screen.getByTestId("agent-approval-modal-scope-once")).toBeDisabled();
    expect(screen.getByTestId("agent-approval-modal-note")).toBeDisabled();
    expect(onResolve).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });
});
