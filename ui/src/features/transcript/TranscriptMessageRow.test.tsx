import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type {
  ChatActivityRecord,
  ChatContextPacketRecord,
  ChatMCPAppRecord,
  ChatTimingRecord,
  ChatUsageRecord,
} from "../../types/chat";
import { TranscriptMessageRow } from "./TranscriptMessageRow";

const baseProps = {
  id: "m1",
  role: "assistant" as const,
  model: "gpt-4o",
  content: "hello",
  time: "10:01",
  onCopy: () => {},
  copied: false,
};

function weatherMCPAppActivity(app: Partial<ChatMCPAppRecord> = {}): ChatActivityRecord {
  return {
    type: "tool_call",
    title: "mcp__weather__get_weather (completed)",
    status: "completed",
    kind: "tool",
    mcp_app: {
      resource_uri: "ui://weather/dashboard",
      mime_type: "text/html;profile=mcp-app",
      html: "<!doctype html><html><head></head><body><div>weather app</div></body></html>",
      tool_name: "mcp__weather__get_weather",
      tool_input: { city: "Lisbon" },
      tool_result: { content: [{ type: "text", text: "72F" }] },
      resource_meta: {
        ui: {
          csp: { resourceDomains: ["https://cdn.example.com"] },
          prefersBorder: true,
        },
      },
      ...app,
    },
  };
}

describe("TranscriptMessageRow", () => {
  it("anchors the rendered row to its exact Chat message id", () => {
    const { container } = render(<TranscriptMessageRow {...baseProps} id="msg_exact" />);
    expect(container.querySelector("#msg_exact")).toBeTruthy();
  });

  it("renders assistant content as markdown", () => {
    render(<TranscriptMessageRow {...baseProps} content="**bold** and `code`" />);
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.getByText("code").tagName).toBe("CODE");
  });

  it("renders the badge when supplied", () => {
    render(<TranscriptMessageRow {...baseProps} badge="running" />);
    expect(screen.getByText("running")).toBeInTheDocument();
  });

  it("renders an agent turn failure notice when badge=failed and an error message is present", () => {
    render(<TranscriptMessageRow {...baseProps} badge="failed" error="adapter exited 1" />);
    expect(screen.getByText("agent turn failed")).toBeInTheDocument();
    expect(screen.getByText("adapter exited 1")).toBeInTheDocument();
  });

  it("keeps failed run content when it differs from the error", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="failed"
        content="I updated the README before the tool failed."
        error="adapter exited 1"
      />,
    );

    expect(screen.getByText("I updated the README before the tool failed.")).toBeInTheDocument();
    expect(screen.getByText("agent turn failed")).toBeInTheDocument();
    expect(screen.getByText("adapter exited 1")).toBeInTheDocument();
  });

  it("does not duplicate failed run content when content is just the error", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="failed"
        content="adapter exited 1"
        error="adapter exited 1"
      />,
    );

    expect(screen.getAllByText("adapter exited 1")).toHaveLength(1);
  });

  it("does not render whitespace-only failed run content", () => {
    render(
      <TranscriptMessageRow {...baseProps} badge="failed" content="   " error="adapter exited 1" />,
    );

    expect(screen.getByText("agent turn failed")).toBeInTheDocument();
    expect(screen.getByText("adapter exited 1")).toBeInTheDocument();
    expect(screen.queryByText(/^\s+$/)).toBeNull();
  });

  it("hides generic failed activity rows that repeat the failure notice", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="failed"
        content=""
        error="launch model required: select a model for Grok Build before starting the external agent"
        activities={[
          {
            type: "failed",
            title: "Failed",
            status: "failed",
            detail:
              "launch model required: select a model for Grok Build before starting the external agent",
          },
        ]}
      />,
    );

    expect(screen.getByText("agent turn failed")).toBeInTheDocument();
    expect(screen.getAllByText(/launch model required/)).toHaveLength(1);
    expect(screen.queryByText("Failed")).toBeNull();
  });

  it("hides stale running placeholders after a failed run", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="failed"
        content=""
        error="launch model required: select a model for Grok Build before starting the external agent"
        activities={[
          {
            type: "running",
            title: "Running",
            status: "running",
            detail: "Waiting for ACP output",
          },
        ]}
      />,
    );

    expect(screen.getByText("agent turn failed")).toBeInTheDocument();
    expect(screen.queryByText(/working/)).toBeNull();
    expect(screen.queryByText("Running")).toBeNull();
    expect(screen.queryByText("Waiting for ACP output")).toBeNull();
  });

  it("keeps failed tool diagnostics while hiding stale running placeholders", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="failed"
        content=""
        error="tool failed"
        activities={[
          {
            type: "running",
            title: "Running",
            status: "running",
            detail: "Waiting for ACP output",
          },
          {
            type: "tool_call",
            title: "git_exec",
            status: "failed",
            detail: "git status failed",
          },
        ]}
      />,
    );

    expect(screen.queryByText("Running")).toBeNull();
    expect(screen.getByText(/1 failed tool/)).toBeInTheDocument();
    expect(screen.getByText("Ran git")).toBeInTheDocument();
  });

  it("hides resumed-session metadata after a cancelled Chat Turn", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="cancelled"
        content=""
        activities={[
          {
            type: "resumed",
            title: "Resumed external session",
            status: "completed",
            detail: "Grok Build restored native-1",
          },
          {
            type: "cancelled",
            title: "Cancelled",
            status: "cancelled",
            detail: "stopped before the Chat Turn finished",
          },
        ]}
      />,
    );

    expect(screen.getByText("agent turn cancelled")).toBeInTheDocument();
    expect(screen.queryByText("Resumed external session")).toBeNull();
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
  });

  it("keeps diagnostic failed activity rows with distinct details", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="failed"
        content=""
        error="agent turn failed"
        activities={[
          {
            type: "run_result",
            title: "LLM call failed on model call 2: timeout",
            status: "failed",
            terminal: true,
            detail: "rate limit exceeded",
          },
        ]}
      />,
    );

    expect(screen.getByText("LLM call failed on model call 2: timeout")).toBeInTheDocument();
  });

  it("keeps failed tool-call rows even when their title looks generic", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="failed"
        content=""
        error="tool failed"
        activities={[
          {
            type: "tool_call",
            title: "failed",
            status: "failed",
            detail: "tool failed",
          },
        ]}
      />,
    );

    expect(screen.getByText("agent turn failed")).toBeInTheDocument();
    expect(screen.getByText(/1 failed tool/)).toBeInTheDocument();
    expect(screen.getAllByText("failed")).toHaveLength(2);
  });

  it("strips the recovery marker from the visible failure message", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="failed"
        error="Claude Code isn't signed in. Click the button below. (claude_code_auth_required)"
      />,
    );
    expect(screen.getByText(/Claude Code isn't signed in/)).toBeInTheDocument();
    expect(screen.queryByText(/claude_code_auth_required/)).toBeNull();
  });

  it("renders the setup-action button on a failed agent turn", () => {
    const onClick = vi.fn();
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="failed"
        error="Claude Code isn't signed in. (claude_code_auth_required)"
        setupAction={{ label: "Open Claude Code setup", onClick }}
      />,
    );
    const button = screen.getByRole("button", { name: "Open Claude Code setup" });
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not render the setup-action button when the run is cancelled (only on failure)", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="cancelled"
        error="user pressed stop"
        setupAction={{ label: "Open Claude Code setup", onClick: vi.fn() }}
      />,
    );
    expect(screen.queryByRole("button", { name: "Open Claude Code setup" })).toBeNull();
  });

  it("keeps cancelled run content and appends a cancellation notice", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="cancelled"
        content="partial answer before stop"
        error="operator stopped the run"
      />,
    );
    expect(screen.getByText("agent turn cancelled")).toBeInTheDocument();
    expect(screen.getByText("partial answer before stop")).toBeInTheDocument();
    expect(screen.getByText("operator stopped the run")).toBeInTheDocument();
  });

  it("shows the waiting-for-output indicator when assistant has no content but a running activity", () => {
    const activities: ChatActivityRecord[] = [
      { type: "tool_call", title: "read_file", status: "running" },
    ];
    render(<TranscriptMessageRow {...baseProps} content="" activities={activities} />);
    expect(screen.getByText(/Waiting for agent output/)).toBeInTheDocument();
  });

  it("shows the waiting-for-output indicator for in-progress plan-only activity", () => {
    const activities: ChatActivityRecord[] = [
      { type: "plan", title: "Check the diff", status: "in_progress" },
    ];
    render(<TranscriptMessageRow {...baseProps} content="" activities={activities} />);
    expect(screen.getByText(/Waiting for agent output/)).toBeInTheDocument();
  });

  it("renders the user role label for role=user", () => {
    render(<TranscriptMessageRow {...baseProps} role="user" content="hi there" />);
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByText("hi there")).toBeInTheDocument();
  });

  it("keeps the reply and file actions visible while grouping routine diagnostics", async () => {
    const user = userEvent.setup();
    const onFiles = vi.fn();
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="completed"
        teammate={{ id: "personal", name: "Rae" }}
        agentUsage={{ reported_cost_amount: "0.42", reported_cost_currency: "USD" }}
        agentTiming={{ total_ms: 12400 }}
        changedFilesLink={{ label: "1 file", onClick: onFiles }}
        runtimeMeta="Turn turn_1"
        rawOutput="raw logs"
        readAloud={{ active: false, onToggle: vi.fn() }}
      />,
    );

    expect(screen.getByText("Rae")).toBeVisible();
    expect(screen.getByText("hello")).toBeVisible();
    expect(screen.getByRole("button", { name: "Copy message" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Read response aloud" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open 1 file" }));
    expect(onFiles).toHaveBeenCalledOnce();
    const diagnostics = [
      screen.getByText("gpt-4o"),
      screen.getByText("completed"),
      screen.getByText("Turn turn_1"),
      screen.getByText("0.42 USD"),
      screen.getByText(/reported usage/),
      screen.getByLabelText("Hecate Chat timing summary"),
      screen.getByText(/raw agent output/),
    ];
    for (const element of diagnostics) expect(element).not.toBeVisible();
    const details = screen.getByText("Message details");
    await user.click(details);
    for (const element of diagnostics) expect(element).toBeVisible();
    await user.click(details);
    for (const element of diagnostics) expect(element).not.toBeVisible();
  });

  it("preserves focus on active run links when the reply completes", async () => {
    const taskLink = { label: "Run run_1", href: "/tasks?task=task_1&run=run_1" };
    const { rerender } = render(
      <TranscriptMessageRow {...baseProps} badge="running" taskLink={taskLink} />,
    );
    const link = screen.getByRole("link", { name: "Open Run run_1" });
    link.focus();
    rerender(<TranscriptMessageRow {...baseProps} badge="completed" taskLink={taskLink} />);
    expect(link).toHaveFocus();
    expect(link).toBeVisible();
    await userEvent.click(screen.getByText("Message details"));
    expect(link).not.toBeVisible();
  });

  it("keeps an open raw output panel visible after completion even if focus leaves", async () => {
    const props = { ...baseProps, rawOutput: "raw logs" };
    const { rerender } = render(<TranscriptMessageRow {...props} badge="running" />);
    await userEvent.click(screen.getByText(/raw agent output/));
    screen.getByRole("button", { name: "Copy message" }).focus();
    rerender(<TranscriptMessageRow {...props} badge="completed" />);
    expect(screen.getByText("raw logs")).toBeVisible();
  });

  it("collapses untouched diagnostics on completion", () => {
    const traceLink = { label: "Trace req_1", onClick: vi.fn() };
    const { rerender } = render(
      <TranscriptMessageRow {...baseProps} badge="running" traceLink={traceLink} />,
    );
    const trace = screen.getByRole("button", { name: "Open Trace req_1" });
    expect(trace).toBeVisible();
    rerender(<TranscriptMessageRow {...baseProps} badge="completed" traceLink={traceLink} />);
    expect(trace).not.toBeVisible();
    expect(screen.getByText("Message details")).toBeVisible();
  });

  it("shows status and trace links when a completed turn has no answer", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        content=" "
        badge="completed"
        traceLink={{ label: "Trace req_1", onClick: vi.fn() }}
      />,
    );
    expect(screen.getByText("completed")).toBeVisible();
    expect(screen.getByRole("button", { name: "Open Trace req_1" })).toBeVisible();
  });

  it("shows a pending decision instead of a spinner and keeps diagnostics available", async () => {
    const user = userEvent.setup();
    const props = {
      ...baseProps,
      content: "",
      taskLink: { label: "Run run_1", href: "/tasks?task=task_1&run=run_1" },
      activities: [{ type: "task_run", title: "Backing task", status: "running" }],
    };
    const { rerender } = render(<TranscriptMessageRow {...props} badge="running" />);
    expect(screen.getByText(/Waiting for agent output/)).toBeVisible();
    rerender(<TranscriptMessageRow {...props} badge="awaiting_approval" />);
    expect(screen.getByText("Waiting for approval")).toBeVisible();
    expect(screen.queryByText(/Waiting for agent output|awaiting_approval|working/)).toBeNull();
    expect(screen.getByText("Activity").closest("details")).not.toHaveAttribute("open");
    const details = screen.getByText("Message details");
    expect(details.closest("details")).not.toHaveAttribute("open");
    await user.click(details);
    expect(screen.getByRole("link", { name: "Open Run run_1" })).toBeVisible();
    rerender(<TranscriptMessageRow {...props} badge="running" />);
    expect(screen.getByText(/Waiting for agent output/)).toBeVisible();
    expect(screen.getByText("working").closest("details")).toHaveAttribute("open");
  });

  it("retains the current text and focused run link when approval is requested", () => {
    const props = {
      ...baseProps,
      taskLink: { label: "Run run_1", href: "/tasks?task=task_1&run=run_1" },
    };
    const { rerender } = render(<TranscriptMessageRow {...props} badge="running" />);
    const link = screen.getByRole("link", { name: "Open Run run_1" });
    link.focus();
    rerender(<TranscriptMessageRow {...props} badge="awaiting_approval" />);
    expect(link).toHaveFocus();
    expect(link).toBeVisible();
    expect(screen.getByText("hello")).toBeVisible();
    expect(screen.getByText("Waiting for approval")).toBeVisible();
  });

  it("links a failed reply to the exact task instead of showing an old pending approval", () => {
    const href = "/tasks?task=task_1&run=run_1";
    const onClick = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
    const error = "This reply timed out.";
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="failed"
        content={error}
        error={error}
        taskLink={{ label: "Run run_1", href, onClick }}
        activities={[
          { type: "task_run", title: "Backing task", status: "awaiting_approval" },
          { type: "approval", title: "Post to Slack", status: "pending", needs_action: true },
          { type: "approval", title: "Prior decision", status: "rejected" },
          { type: "tool_call", title: "slack_post", status: "running" },
        ]}
      />,
    );
    expect(screen.getAllByText(error)).toHaveLength(1);
    expect(screen.queryByText(/waiting for approval|working/i)).toBeNull();
    expect(screen.getByText("Approval rejected")).toBeInTheDocument();
    expect(screen.getByText(/1 tool/)).toBeInTheDocument();
    expect(screen.getByText(/slack_post/)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Open task" });
    expect(link).toHaveAttribute("href", href);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    fireEvent.click(link);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it.each(["running", "failed", "cancelled"])(
    "keeps %s replies and execution links in view",
    (status) => {
      render(
        <TranscriptMessageRow
          {...baseProps}
          badge={status}
          taskLink={{ label: "Run run_1", href: "/tasks?task=task_1&run=run_1" }}
        />,
      );
      expect(screen.getByText("Message details")).not.toBeVisible();
      expect(screen.getByText(status)).toBeVisible();
      expect(screen.getByRole("link", { name: "Open Run run_1" })).toBeVisible();
    },
  );

  it("invokes onCopy with id+content when the copy button is clicked", async () => {
    const onCopy = vi.fn();
    const user = userEvent.setup();
    render(<TranscriptMessageRow {...baseProps} onCopy={onCopy} />);
    await user.click(screen.getByRole("button", { name: "Copy message" }));
    expect(onCopy).toHaveBeenCalledWith("m1", "hello");
  });

  it("offers settled assistant responses to the read-aloud controller", async () => {
    const onToggle = vi.fn();
    const user = userEvent.setup();
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="completed"
        readAloud={{ active: false, onToggle }}
      />,
    );

    const button = screen.getByRole("button", { name: "Read response aloud" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    await user.click(button);
    expect(onToggle).toHaveBeenCalledWith("m1", "hello");
  });

  it("keeps the active stop control visible and exposes its pressed state", () => {
    const { container } = render(
      <TranscriptMessageRow
        {...baseProps}
        badge="completed"
        readAloud={{ active: true, onToggle: vi.fn() }}
      />,
    );

    expect(screen.getByRole("button", { name: "Read response aloud" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(container.querySelector(".transcript-message-actions")).toHaveAttribute(
      "data-active",
      "true",
    );
  });

  it("keeps unavailable system-voice guidance accessible on keyboard and touch", async () => {
    const onToggle = vi.fn();
    const user = userEvent.setup();
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="completed"
        readAloud={{
          active: false,
          disabledReason: "Install or enable a local system voice to use read aloud.",
          onToggle,
        }}
      />,
    );

    const button = screen.getByRole("button", { name: "Read response aloud" });
    expect(button).not.toBeDisabled();
    expect(button).not.toHaveAttribute("aria-disabled");
    expect(button).not.toHaveAttribute("aria-pressed");
    expect(button).toHaveAccessibleDescription(
      "Install or enable a local system voice to use read aloud.",
    );
    expect(button).toHaveAttribute(
      "title",
      "Install or enable a local system voice to use read aloud.",
    );
    await user.click(button);
    expect(onToggle).toHaveBeenCalledWith("m1", "hello");
  });

  it("keeps Stop operable if availability changes during active speech", async () => {
    const onToggle = vi.fn();
    const user = userEvent.setup();
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="completed"
        readAloud={{
          active: true,
          disabledReason: "Install or enable a local system voice to use read aloud.",
          onToggle,
        }}
      />,
    );

    const button = screen.getByRole("button", { name: "Read response aloud" });
    expect(button).not.toHaveAttribute("aria-disabled");
    await user.click(button);
    expect(onToggle).toHaveBeenCalledWith("m1", "hello");
  });

  it("does not offer read aloud for user, empty, running, or failed rows", () => {
    const readAloud = { active: false, onToggle: vi.fn() };
    const { rerender } = render(
      <TranscriptMessageRow {...baseProps} role="user" readAloud={readAloud} />,
    );
    expect(screen.queryByRole("button", { name: "Read response aloud" })).toBeNull();

    rerender(<TranscriptMessageRow {...baseProps} content="  " readAloud={readAloud} />);
    expect(screen.queryByRole("button", { name: "Read response aloud" })).toBeNull();

    rerender(<TranscriptMessageRow {...baseProps} badge="running" readAloud={readAloud} />);
    expect(screen.queryByRole("button", { name: "Read response aloud" })).toBeNull();

    rerender(<TranscriptMessageRow {...baseProps} badge="failed" readAloud={readAloud} />);
    expect(screen.queryByRole("button", { name: "Read response aloud" })).toBeNull();
  });

  it("keeps message actions keyboard reachable without pointer hover", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <TranscriptMessageRow
        {...baseProps}
        badge="completed"
        readAloud={{ active: false, onToggle: vi.fn() }}
      />,
    );

    await user.tab();
    expect(container.querySelector(".transcript-message-actions")).toContainElement(
      document.activeElement as HTMLElement,
    );
  });

  it("copies a quiet turn debug bundle for assistant messages", async () => {
    const onCopy = vi.fn();
    const user = userEvent.setup();
    const contextPacket: ChatContextPacketRecord = {
      execution_mode: "external_agent",
      provider: "grok",
      model: "grok-build",
      workspace: "/tmp/hecate",
      message_count: 2,
      sources: [
        {
          kind: "workspace",
          label: "Workspace",
          detail: "/tmp/hecate",
          trust: "local",
        },
      ],
    };
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_shell",
        status: "completed",
        kind: "execute",
        detail: "execute",
      },
    ];

    render(
      <TranscriptMessageRow
        {...baseProps}
        activities={activities}
        badge="completed"
        contextPacket={contextPacket}
        onCopy={onCopy}
        runtimeMeta="Run run_123 · 2.0s"
        runtimeMetaTitle="Run run_123 · Native session native_123"
        taskLink={{ label: "Task task_123", href: "/tasks?task=task_123", onClick: vi.fn() }}
        traceLink={{ label: "Trace req_1234", title: "request req_1234", onClick: vi.fn() }}
        turnPrompt="What changed?"
      />,
    );

    await user.click(screen.getByText("Message details"));
    await user.click(screen.getByRole("button", { name: "Copy turn debug bundle" }));

    expect(onCopy).toHaveBeenCalledWith(
      "m1:debug",
      expect.stringContaining("Prompt\nWhat changed?"),
    );
    const bundle = onCopy.mock.calls[0][1] as string;
    expect(bundle).toContain("Response\nhello");
    expect(bundle).toContain("trace: Trace req_1234 (request req_1234)");
    expect(bundle).toContain("task: Task task_123");
    expect(bundle).toContain("Activity\n[completed] tool_call Ran command");
    expect(bundle).toContain("Context packet\n");
    expect(bundle).toContain('"workspace": "/tmp/hecate"');
  });

  it("renders task and trace header links as compact debug actions", async () => {
    const onOpenTask = vi.fn();
    const onOpenTrace = vi.fn();
    const user = userEvent.setup();
    render(
      <TranscriptMessageRow
        {...baseProps}
        runtimeMeta="Run run_123 · 2.0s"
        runtimeMetaTitle="Run run_123 · Native session native_123"
        taskLink={{
          label: "Task task_123",
          href: "/tasks?task=task_123",
          onClick: onOpenTask,
        }}
        traceLink={{ label: "Trace req_1234", onClick: onOpenTrace }}
      />,
    );

    const taskLink = screen.getByRole("link", { name: "Open Task task_123" });
    expect(taskLink).toHaveAttribute("href", "/tasks?task=task_123");
    document.addEventListener("click", (event) => event.preventDefault(), { once: true });
    await user.click(taskLink);
    await user.click(screen.getByRole("button", { name: "Open Trace req_1234" }));

    expect(onOpenTask).toHaveBeenCalledTimes(1);
    expect(onOpenTrace).toHaveBeenCalledTimes(1);
    const meta = screen.getByText("Run run_123 · 2.0s");
    expect(meta).toBeInTheDocument();
    expect(meta).toHaveAttribute("title", "Run run_123 · Native session native_123");
  });

  it("renders the changed-files chip as a compact action when it is wired", async () => {
    const onOpenWorkspaceChanges = vi.fn();
    const user = userEvent.setup();
    render(
      <TranscriptMessageRow
        {...baseProps}
        changedFilesLink={{
          label: "1 file",
          title: "Workspace changes · 1 file changed",
          onClick: onOpenWorkspaceChanges,
        }}
      />,
    );

    const chip = screen.getByRole("button", { name: "Open 1 file" });
    expect(chip).toHaveAttribute("title", "Workspace changes · 1 file changed");
    await user.click(chip);

    expect(onOpenWorkspaceChanges).toHaveBeenCalledTimes(1);
  });

  it("renders the agent usage line when reported usage is present", () => {
    const usage: ChatUsageRecord = {
      reported_cost_amount: "0.42",
      reported_cost_currency: "USD",
      context_used: 12000,
      context_size: 200000,
    };
    render(<TranscriptMessageRow {...baseProps} agentUsage={usage} />);
    expect(screen.getByText(/0\.42 USD/)).toBeInTheDocument();
    expect(screen.getByText(/12000\/200000 context/)).toBeInTheDocument();
    expect(screen.getByText(/reported usage/)).toBeInTheDocument();
  });

  it("hides the agent usage line when all usage fields are empty/zero", () => {
    const usage: ChatUsageRecord = {
      reported_cost_amount: "",
      reported_cost_currency: "",
      context_used: 0,
      context_size: 0,
    };
    render(<TranscriptMessageRow {...baseProps} agentUsage={usage} />);
    expect(screen.queryByText(/reported usage/)).toBeNull();
  });

  it("renders the Hecate Chat timing summary when timing is present", () => {
    const timing: ChatTimingRecord = {
      total_ms: 12_400,
      queue_ms: 120,
      model_ms: 8_500,
      tool_ms: 700,
      approval_wait_ms: 2_000,
      overhead_ms: 1_080,
      model_call_count: 2,
      tool_count: 1,
      bottleneck: "model",
      bottleneck_ms: 8_500,
    };
    render(<TranscriptMessageRow {...baseProps} agentTiming={timing} />);
    expect(screen.getByLabelText("Hecate Chat timing summary")).toBeInTheDocument();
    expect(screen.getByText(/bottleneck · model 8\.5s/)).toBeInTheDocument();
    expect(screen.getByText(/total 12s/)).toBeInTheDocument();
    expect(screen.getByText(/2 model calls · 1 tool/)).toBeInTheDocument();
  });

  it("renders a collapsed context inspector for assistant context packets", async () => {
    const user = userEvent.setup();
    const contextPacket: ChatContextPacketRecord = {
      execution_mode: "hecate_task",
      provider: "ollama",
      model: "llama3.1:8b",
      workspace: "/tmp/hecate",
      message_count: 3,
      sources: [
        {
          kind: "system_prompt",
          label: "System prompt",
          detail: "Configured for this turn",
          trust: "system",
        },
      ],
      items: [
        {
          section: "instructions",
          kind: "system_prompt",
          trust_level: "system_instruction",
          origin: "task.system_prompt",
          title: "System prompt",
          body_ref: "task_system_prompt",
          included: true,
          inclusion_reason: "Configured for this turn",
        },
        {
          section: "workspace",
          kind: "workspace",
          trust_level: "workspace_guidance",
          origin: "/tmp/hecate",
          title: "Workspace",
          body_ref: "/tmp/hecate",
          included: true,
          inclusion_reason: "Workspace path selected",
        },
        {
          section: "runtime",
          kind: "transcript",
          trust_level: "runtime_state",
          origin: "chat.transcript",
          title: "Chat transcript",
          body: "Current user message",
          included: true,
        },
      ],
    };

    render(<TranscriptMessageRow {...baseProps} contextPacket={contextPacket} />);
    const summary = screen.getByText(/what the agent saw · 3 messages · ollama · llama3\.1:8b/);
    expect(summary).toBeInTheDocument();

    await user.click(summary);

    expect(screen.getByText("Launch summary")).toBeInTheDocument();
    expect(screen.getByText("Instructions")).toBeInTheDocument();
    expect(screen.getAllByText("Workspace").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Hecate task runtime").length).toBeGreaterThan(0);
    expect(screen.getAllByText("/tmp/hecate")).toHaveLength(2);
    expect(screen.queryByText("/tmp/hecate · /tmp/hecate")).toBeNull();
    expect(screen.getByText("Not captured")).toBeInTheDocument();
    expect(screen.getByText("3 chat messages in scope")).toBeInTheDocument();
    expect(screen.getByText("system instruction")).toBeInTheDocument();
    expect(screen.getByText("workspace guidance")).toBeInTheDocument();
    expect(screen.getAllByText("System prompt").length).toBeGreaterThan(0);
    expect(screen.getByText("Current turn input")).toBeInTheDocument();
    expect(screen.queryByText("Current user message")).toBeNull();
    expect(screen.getByText("Configured for this turn")).toBeInTheDocument();
  });

  it("shows delivery evidence and withheld reasons without private lesson bodies", async () => {
    const contextPacket: ChatContextPacketRecord = {
      items: ["sent", "uncertain", "selected", "withheld"].map((status, index) => ({
        section: "teammate_memory",
        kind: "teammate_lesson",
        trust_level: "operator_memory",
        title: "Private lesson",
        included: status === "sent",
        origin: "private source",
        body: "private wording",
        body_ref: "private location",
        metadata: {
          scope: status === "sent" ? "shared" : "project",
          lesson_id: status === "sent" ? "grant" : "l" + index,
          version: "3",
          provider: "local",
          model: "small",
          status,
          reason: status === "withheld" ? "expired" : status === "sent" ? "shared" : "saved",
        },
      })),
    };
    render(<TranscriptMessageRow {...baseProps} contextPacket={contextPacket} />);
    await userEvent.click(screen.getByText(/what the agent saw/));
    for (const label of ["Sent", "Delivery uncertain", "Selected", "Withheld"]) {
      expect(screen.getByText(label)).toBeVisible();
    }
    expect(screen.getByText(/project · l3 · v3 · Expired · local · small/)).toBeVisible();
    expect(screen.getByText(/Shared lesson/)).toBeVisible();
    expect(screen.getByText(/shared · grant · v3 · Shared by a project teammate/)).toBeVisible();
    expect(
      screen.queryByText(/private wording|private source|private location|inspect-only/),
    ).toBeNull();
  });

  it("renders legacy context sources when itemized packet data is absent", async () => {
    const user = userEvent.setup();
    const contextPacket: ChatContextPacketRecord = {
      execution_mode: "external_agent",
      workspace: "/tmp/hecate",
      message_count: 2,
      sources: [
        {
          kind: "adapter_session",
          label: "Gemini CLI ACP session",
          detail: "The adapter owns model packing inside its native session",
          trust: "adapter",
        },
      ],
    };

    render(<TranscriptMessageRow {...baseProps} contextPacket={contextPacket} />);
    const summary = screen.getByText(/what the agent saw · 2 messages/);
    await user.click(summary);

    expect(screen.getByText("Legacy sources")).toBeInTheDocument();
    expect(screen.getByText("Gemini CLI ACP session")).toBeInTheDocument();
    expect(
      screen.getByText("The adapter owns model packing inside its native session"),
    ).toBeInTheDocument();
  });

  it("calls out project-linked Hecate context packets", async () => {
    const user = userEvent.setup();
    const contextPacket: ChatContextPacketRecord = {
      execution_mode: "hecate_task",
      provider: "openai",
      model: "gpt-4o-mini",
      workspace: "/tmp/hecate",
      system_prompt_included: true,
      message_count: 2,
      refs: {
        project_id: "proj_1",
        session_id: "chat_1",
        turn_id: "turn_1",
        message_id: "msg_1",
      },
      items: [
        {
          section: "project",
          kind: "project",
          trust_level: "project",
          origin: "proj_1",
          title: "Hecate",
          included: true,
          inclusion_reason: "Project linked to this chat session",
        },
        {
          section: "skills",
          kind: "project_skills",
          trust_level: "workspace_guidance",
          origin: "project.skills",
          title: "Project skills",
          body: "Backend Skill (backend): Backend changes. Path: .hecate/skills/backend/SKILL.md",
          included: true,
        },
        {
          section: "project_work",
          kind: "project_work",
          trust_level: "project",
          origin: "project.work",
          title: "Project work",
          body: "Work item Plan chat context (work_1): status=ready",
          included: true,
        },
        {
          section: "memory",
          kind: "memory",
          trust_level: "operator_memory",
          origin: "mem_1",
          title: "Project boundary",
          body: "Use Project Assistant proposals for durable changes.",
          included: true,
        },
      ],
    };

    render(<TranscriptMessageRow {...baseProps} contextPacket={contextPacket} />);
    await user.click(screen.getByText(/what the agent saw · 2 messages · openai · gpt-4o-mini/));

    expect(screen.getByText("Project prelude")).toBeInTheDocument();
    expect(screen.getAllByText("Included").length).toBeGreaterThan(0);
    expect(screen.getByText("Project-linked Hecate context")).toBeInTheDocument();
    expect(
      screen.getByText(/root files and SKILL\.md bodies are metadata-only/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Project Assistant proposal review\/apply/)).toBeInTheDocument();
    expect(
      screen.getByText(/Itemized sections here: project, skills, active work, memory\./),
    ).toBeInTheDocument();
  });

  it("links failed tools to related stdout and stderr artifacts", async () => {
    const onOpenTask = vi.fn();
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "git_exec (failed)",
        status: "failed",
        kind: "git",
        detail: "git_exec - failed",
      },
      {
        type: "artifact",
        title: "git-stdout.txt",
        status: "ready",
        artifact_id: "artifact_stdout",
        artifact_size_bytes: 42,
        artifact_preview: "  diff --git a/README.md b/README.md\n+hello\n",
      },
      {
        type: "artifact",
        title: "git-stderr.txt",
        status: "ready",
        artifact_id: "artifact_stderr",
        artifact_size_bytes: 19,
        artifact_preview: "fatal: not a git repository",
      },
      { type: "failed", title: "Run failed", status: "failed", terminal: true },
    ];

    const { container } = render(
      <TranscriptMessageRow
        {...baseProps}
        activities={activities}
        taskLink={{
          label: "Task task_123",
          href: "/tasks?task=task_123",
          onClick: onOpenTask,
        }}
      />,
    );

    document.addEventListener("click", (event) => event.preventDefault(), { once: true });
    await user.click(screen.getByRole("link", { name: "Open Task task_123" }));
    expect(onOpenTask).toHaveBeenCalledTimes(1);

    await user.click(screen.getByText(/1 failed tool/));
    await user.click(screen.getByText(/Output and artifacts · 2 items/));
    for (const summary of screen.getAllByText("Output")) {
      await user.click(summary);
    }
    expect(
      [...container.querySelectorAll("pre")].some((node) =>
        node.textContent?.startsWith("  diff --git"),
      ),
    ).toBe(true);
    expect(screen.getByText(/\+hello/)).toBeInTheDocument();
    expect(screen.getByText("fatal: not a git repository")).toBeInTheDocument();
  });

  it("does not link empty stderr artifacts from failed tools", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "git_exec (failed)",
        status: "failed",
        kind: "git",
        detail: "git_exec - failed",
      },
      {
        type: "artifact",
        title: "git-stdout.txt",
        status: "ready",
        artifact_id: "artifact_stdout",
        artifact_size_bytes: 42,
        artifact_preview: "stdout details",
      },
      {
        type: "artifact",
        title: "git-stderr.txt",
        status: "ready",
        artifact_id: "artifact_stderr",
        artifact_size_bytes: 0,
      },
    ];

    render(
      <TranscriptMessageRow
        {...baseProps}
        activities={activities}
        taskLink={{ label: "Task task_123", href: "/tasks?task=task_123", onClick: vi.fn() }}
      />,
    );

    await user.click(screen.getByText(/1 failed tool/));
    await user.click(screen.getByText(/Output and artifacts · 1 item/));
    await user.click(screen.getByText("Output"));
    expect(screen.getByText("stdout details")).toBeInTheDocument();
    expect(screen.queryByText("Preview unavailable in this snapshot.")).toBeNull();
  });

  it("lets read-context activity reveal captured output without cluttering the row", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_read",
        status: "completed",
        kind: "read",
        detail: "read · output: 1>import foo from 'foo' 2>const enabled = true",
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    expect(screen.queryByText("read · output captured")).toBeNull();
    expect(screen.queryByText(/import foo/)).toBeNull();

    await user.click(screen.getByText("Output"));

    expect(screen.getByText("Read output")).toBeInTheDocument();
    expect(screen.getByText(/import foo/)).toBeInTheDocument();
    expect(screen.getByText(/const enabled = true/)).toBeInTheDocument();
    expect(screen.queryByText(/1 │/)).toBeNull();
  });

  it("shows full captured command output from artifact preview only in the output card", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_shell",
        status: "completed",
        kind: "execute",
        detail: "execute · output: total 88064 drwxr-xr-x@ 45 chicoxyzzy staff 144...",
        artifact_preview:
          "total 88064\n" +
          "drwxr-xr-x@ 45 chicoxyzzy staff 1440 May 27 17:43 .\n" +
          "drwxr-xr-x@ 20 chicoxyzzy staff 640 May 27 17:40 ..",
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    expect(screen.queryByText("execute · output captured")).toBeNull();
    expect(screen.queryByText(/total 88064/)).toBeNull();

    await user.click(screen.getByText("Output"));

    expect(screen.getByText("Tool output")).toBeInTheDocument();
    expect(screen.getByText(/drwxr-xr-x@ 45 chicoxyzzy staff 1440/)).toBeInTheDocument();
    expect(screen.getByText(/drwxr-xr-x@ 20 chicoxyzzy staff 640/)).toBeInTheDocument();
  });

  it("shows terminal output from terminal activity previews", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        id: "terminal:term_123",
        type: "terminal",
        status: "completed",
        kind: "execute",
        title: "Terminal command",
        detail: "sh -c 'printf ok' · cwd /repo · exit code 0",
        artifact_preview: "ok\nall good",
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    expect(screen.getByText(/1 terminal/)).toBeInTheDocument();
    expect(screen.queryByText(/all good/)).toBeNull();

    await user.click(screen.getByText("Output"));

    expect(screen.getByText("Terminal output")).toBeInTheDocument();
    expect(screen.getByText(/all good/)).toBeInTheDocument();
  });

  it("renders a Project Assistant proposal activity action", async () => {
    const user = userEvent.setup();
    const onOpenProjectProposal = vi.fn();
    const activity: ChatActivityRecord = {
      type: "project_assistant_proposal",
      kind: "project_assistant_proposal",
      title: "Project Assistant proposal",
      detail: "Plan next project work - 1 action - ready for review",
      status: "ready",
      artifact_id: "artifact_project_proposal",
    };

    render(
      <TranscriptMessageRow
        {...baseProps}
        activities={[activity]}
        onOpenProjectProposal={onOpenProjectProposal}
      />,
    );

    await user.click(screen.getByText("Proposal"));
    expect(
      screen.getAllByText("Plan next project work - 1 action - ready for review").length,
    ).toBeGreaterThanOrEqual(1);
    await user.click(screen.getByRole("button", { name: "Review in Projects" }));

    expect(onOpenProjectProposal).toHaveBeenCalledWith(activity);
  });

  it("shows full captured command output from detail-only output-captured rows", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_shell",
        status: "completed",
        kind: "execute",
        detail:
          "execute · output captured · total 88064\n" +
          "drwxr-xr-x@ 45 chicoxyzzy staff 1440 May 27 17:43 .\n" +
          "drwxr-xr-x@ 20 chicoxyzzy staff 640 May 27 17:40 ..",
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    expect(screen.queryByText(/total 88064/)).toBeNull();
    expect(screen.queryByText(/drwxr-xr-x@ 45/)).toBeNull();

    await user.click(screen.getByText("Output"));

    expect(screen.getByText("Tool output")).toBeInTheDocument();
    expect(screen.getByText(/total 88064/)).toBeInTheDocument();
    expect(screen.getByText(/drwxr-xr-x@ 45 chicoxyzzy staff 1440/)).toBeInTheDocument();
    expect(screen.getByText(/drwxr-xr-x@ 20 chicoxyzzy staff 640/)).toBeInTheDocument();
  });

  it("strips ANSI color codes from captured command output", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_shell",
        status: "completed",
        kind: "execute",
        detail: "execute · output: done",
        artifact_preview: `${String.fromCharCode(27)}[31mfailed${String.fromCharCode(27)}[0m\nnext line`,
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    await user.click(screen.getByText("Output"));

    const output = screen.getByText(/failed/);
    expect(output.textContent).toContain("failed\nnext line");
    expect(output.textContent).not.toContain(String.fromCharCode(27));
  });

  it("preserves surrounding whitespace in copied raw command output", async () => {
    const user = userEvent.setup();
    const originalClipboard = navigator.clipboard;
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_shell",
        status: "completed",
        kind: "execute",
        detail: "execute · output: wrapped",
        artifact_preview: `\n  ${String.fromCharCode(27)}[32mraw line${String.fromCharCode(27)}[0m  \n`,
      },
    ];

    try {
      render(<TranscriptMessageRow {...baseProps} activities={activities} />);

      await user.click(screen.getByText("Output"));
      await user.click(screen.getByRole("button", { name: "Show raw Tool output" }));

      const output = screen.getByText(/raw line/);
      expect(output.textContent).toContain("\n  raw line");
      expect(output.textContent).not.toContain(String.fromCharCode(27));

      const writeText = vi.fn(() => Promise.resolve());
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });

      await user.click(screen.getByRole("button", { name: "Copy Tool output" }));
      expect(writeText).toHaveBeenCalledWith("\n  raw line  \n");
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  it("renders arrow-separated read-context output with real line breaks", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_read",
        status: "completed",
        kind: "read",
        detail:
          'read · output: 1→import { parsePatchFiles } from "@pierre/diffs"; 2→import { FileDiff } from "@pierre/diffs/react";',
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    await user.click(screen.getByText("Output"));

    const output = screen.getByText(/import \{ parsePatchFiles \}/);
    expect(output.textContent).toContain(
      'import { parsePatchFiles } from "@pierre/diffs";\nimport { FileDiff } from "@pierre/diffs/react";',
    );
    expect(output).not.toHaveTextContent(/1(?:>|→|\|)/);
  });

  it("renders pipe-separated read-context output with real line breaks", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_read",
        status: "completed",
        kind: "read",
        detail:
          'read · output: 1 | <h1 align="center"> 2 | <img src="docs/assets/brand/hecate-lockup-horizontal-dark-2x.png">',
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    await user.click(screen.getByText("Output"));

    const output = screen.getByText(/<h1 align="center">/);
    expect(output.textContent).toContain(
      '<h1 align="center">\n<img src="docs/assets/brand/hecate-lockup-horizontal-dark-2x.png">',
    );
    expect(output).not.toHaveTextContent(/\d+\s*\|/);
  });

  it("strips right-aligned line gutters from read-context output", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_read",
        status: "completed",
        kind: "read",
        detail: "read · output:   41 | function run() {\n  42 |   return true;\n  43 | }",
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    await user.click(screen.getByText("Output"));

    const output = screen.getByText(/function run/);
    expect(output.textContent).toContain("function run() {\nreturn true;\n}");
    expect(output).not.toHaveTextContent(/\d+\s*\|/);
  });

  it("strips padded read-context gutters without leaving stray spacing", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_read",
        status: "completed",
        kind: "read",
        detail: "read · output:   42 | const answer = 42;\n  43 | return answer;",
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    await user.click(screen.getByText("Output"));

    const output = screen.getByText(/const answer = 42/);
    expect(output.textContent).toBe("const answer = 42;\nreturn answer;");
    expect(output).not.toHaveTextContent(/\d+\s*\|/);
  });

  it("strips box-drawing line gutters from read-context output", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "tool_call",
        title: "call_read",
        status: "completed",
        kind: "read",
        detail: 'read · output: 1 │ <h1 align="center">\n2 │ <img src="docs/assets/brand.png">',
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    await user.click(screen.getByText("Output"));

    const output = screen.getByText(/<h1 align="center">/);
    expect(output.textContent).toContain('<h1 align="center">\n<img src="docs/assets/brand.png">');
    expect(output).not.toHaveTextContent(/\d+\s*│/);
  });

  it("does not duplicate captured diffs when the workspace-changes chip is available", () => {
    const diff = [
      "diff --git a/README.md b/README.md",
      "index 1111111..2222222 100644",
      "--- a/README.md",
      "+++ b/README.md",
      "@@ -1 +1,2 @@",
      " # Hecate",
      "+Local runtime console",
    ].join("\n");

    render(
      <TranscriptMessageRow
        {...baseProps}
        diff={diff}
        diffStat="README.md | 1 +\n1 file changed, 1 insertion(+)"
        changedFilesLink={{ label: "1 file", onClick: vi.fn() }}
      />,
    );

    expect(screen.getByRole("button", { name: "Open 1 file" })).toBeInTheDocument();
    expect(screen.queryByText(/workspace changes · 1 file changed/)).toBeNull();
    expect(screen.queryByTestId("diff-viewer")).toBeNull();
  });

  it("hides backend changed-files activity rows when the workspace-changes chip is available", () => {
    const activities: ChatActivityRecord[] = [
      {
        type: "files_changed",
        title: "Workspace changes",
        status: "completed",
        detail: "README.md | 1 +\n1 file changed, 1 insertion(+)",
      },
    ];

    render(
      <TranscriptMessageRow
        {...baseProps}
        activities={activities}
        diffStat="README.md | 1 +\n1 file changed, 1 insertion(+)"
        changedFilesLink={{ label: "1 file", onClick: vi.fn() }}
      />,
    );

    expect(screen.getByRole("button", { name: "Open 1 file" })).toBeInTheDocument();
    expect(screen.queryByText("Workspace changes")).toBeNull();
    expect(screen.queryByText("Files")).toBeNull();
  });

  it("shows the rich diff viewer for file-change activity when a patch is captured", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "files_changed",
        title: "Workspace changes",
        status: "completed",
        detail: "1 file changed, 1 insertion(+)",
      },
      { type: "completed", title: "Run completed", status: "completed" },
    ];
    const diff = [
      "diff --git a/README.md b/README.md",
      "index 1111111..2222222 100644",
      "--- a/README.md",
      "+++ b/README.md",
      "@@ -1 +1,2 @@",
      " # Hecate",
      "+Local runtime console",
    ].join("\n");

    render(
      <TranscriptMessageRow
        {...baseProps}
        activities={activities}
        diff={diff}
        diffStat="README.md | 1 +\n1 file changed, 1 insertion(+)"
      />,
    );

    const changesSummary = screen.getByText(/^workspace diff snapshot/);
    expect(changesSummary.tagName).toBe("SUMMARY");
    await user.click(changesSummary);

    expect(screen.getByTestId("diff-viewer")).toBeInTheDocument();
  });

  it("lets output detail rows reveal captured previews", async () => {
    const user = userEvent.setup();
    const activities: ChatActivityRecord[] = [
      {
        type: "output",
        title: "stdout",
        status: "ready",
        artifact_size_bytes: 18,
        artifact_preview: "command output\n",
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    await user.click(screen.getByText("Output · 1 item"));
    await user.click(screen.getAllByText("Output")[1]);

    expect(screen.getByText("command output")).toBeInTheDocument();
  });

  it("renders MCP Apps inline from tool activity payloads", () => {
    const activities = [weatherMCPAppActivity()];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    expect(screen.getByText("Rendered app")).toBeInTheDocument();
    const frame = screen.getByTestId("mcp-app-frame") as HTMLIFrameElement;
    expect(screen.getAllByTestId("mcp-app-frame")).toHaveLength(1);
    expect(frame.closest("details")).toBeNull();
    expect(screen.queryByText("App")).toBeNull();
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    expect(frame.title).toBe("MCP App");
    expect(frame).toHaveAttribute("aria-label", "mcp__weather__get_weather");
    expect(frame.srcdoc).toContain("weather app");
    expect(frame.srcdoc).toContain("https://cdn.example.com");
  });

  it("filters unsafe MCP App CSP sources from resource metadata", () => {
    const activities = [
      weatherMCPAppActivity({
        resource_meta: {
          ui: {
            csp: {
              resourceDomains: [
                "https://cdn.example.com/assets",
                "http://localhost:5173/static/app.js",
                "http://[::1]:5174/static/app.js",
                "wss://cdn.example.com/assets",
                "ws://localhost:5173/static/app.js",
                "*",
                "'unsafe-eval'",
                "javascript:alert(1)",
                "http://cdn.example.com",
                "http://127.example.com/static/app.js",
              ],
              connectDomains: [
                "https://api.example.com/v1",
                "wss://events.example.com/socket",
                "ws://localhost:4000/socket",
                "http://127.0.0.1:8787/mcp",
                "http://[::1]:8788/mcp",
                "ws://[::1]:4001/socket",
                "http://api.example.com",
                "http://127.0.0.1.example.com/mcp",
              ],
              frameDomains: [
                "https://frames.example.com/embed",
                "http://localhost:4173/frame",
                "http://[::1]:4174/frame",
                "wss://frames.example.com/embed",
                "ws://localhost:4173/frame",
                "http://frames.example.com/embed",
              ],
              baseUriDomains: [
                "https://base.example.com/path",
                "http://[::1]:3000/base",
                "wss://base.example.com/path",
                "ws://localhost:3000/base",
                "data:",
              ],
            },
          },
        },
      }),
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    const frame = screen.getByTestId("mcp-app-frame") as HTMLIFrameElement;
    const csp = frame.srcdoc.match(/Content-Security-Policy" content="([^"]+)"/)?.[1] ?? "";
    expect(csp).toContain(
      "script-src 'self' 'unsafe-inline' https://cdn.example.com http://localhost:5173 http://[::1]:5174",
    );
    expect(csp).toContain(
      "connect-src https://api.example.com wss://events.example.com ws://localhost:4000 http://127.0.0.1:8787 http://[::1]:8788 ws://[::1]:4001",
    );
    expect(csp).toContain(
      "frame-src https://frames.example.com http://localhost:4173 http://[::1]:4174",
    );
    expect(csp).toContain("base-uri https://base.example.com http://[::1]:3000");
    expect(csp).not.toContain("*");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("javascript:");
    expect(csp).not.toContain("http://cdn.example.com");
    expect(csp).not.toContain("http://api.example.com");
    expect(csp).not.toContain("http://frames.example.com");
    expect(csp).not.toContain("http://127.example.com");
    expect(csp).not.toContain("http://127.0.0.1.example.com");
    expect(csp).not.toContain("wss://cdn.example.com");
    expect(csp).not.toContain("ws://localhost:5173");
    expect(csp).not.toContain("wss://frames.example.com");
    expect(csp).not.toContain("ws://localhost:4173");
    expect(csp).not.toContain("wss://base.example.com");
    expect(csp).not.toContain("ws://localhost:3000");
  });

  it("exchanges initialization and tool payloads with inline MCP Apps", () => {
    const activities = [
      weatherMCPAppActivity({
        tool_result: {
          content: [{ type: "text", text: "72F" }],
          structuredContent: { temperature: "72F", conditions: "Sunny" },
        },
        tool_meta: { title: "Weather" },
        tool_name: "get_weather",
        tool_input_schema: { type: "object", required: ["city"] },
      }),
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    const frame = screen.getByTestId("mcp-app-frame") as HTMLIFrameElement;
    const appWindow = frame.contentWindow;
    if (!appWindow) throw new Error("iframe contentWindow is missing");
    const postMessage = vi.spyOn(appWindow, "postMessage").mockImplementation(() => {});

    fireEvent(
      window,
      new MessageEvent("message", {
        source: appWindow,
        data: { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} },
      }),
    );
    fireEvent(
      window,
      new MessageEvent("message", {
        source: appWindow,
        data: { jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} },
      }),
    );
    fireEvent(
      window,
      new MessageEvent("message", {
        source: appWindow,
        data: {
          jsonrpc: "2.0",
          method: "ui/notifications/size-changed",
          params: { height: 244 },
        },
      }),
    );

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 1,
        jsonrpc: "2.0",
        result: expect.objectContaining({
          hostContext: expect.objectContaining({
            availableDisplayModes: ["inline"],
            displayMode: "inline",
            toolInfo: {
              tool: expect.objectContaining({
                _meta: { title: "Weather" },
                name: "get_weather",
                inputSchema: { type: "object", required: ["city"] },
              }),
            },
          }),
        }),
      }),
      "*",
    );
    expect(postMessage).toHaveBeenCalledWith(
      {
        jsonrpc: "2.0",
        method: "ui/notifications/tool-input",
        params: { arguments: { city: "Lisbon" } },
      },
      "*",
    );
    expect(postMessage).toHaveBeenCalledWith(
      {
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: {
          content: [{ type: "text", text: "72F" }],
          structuredContent: { temperature: "72F", conditions: "Sunny" },
        },
      },
      "*",
    );
    expect(frame).toHaveStyle({ height: "244px" });
  });

  it("omits toolInfo when reopening a transcript without an input schema", () => {
    render(<TranscriptMessageRow {...baseProps} activities={[weatherMCPAppActivity({})]} />);
    const frame = screen.getByTestId("mcp-app-frame") as HTMLIFrameElement;
    const source = frame.contentWindow;
    if (!source) throw new Error("iframe contentWindow is missing");
    const post = vi.spyOn(source, "postMessage").mockImplementation(() => {});
    fireEvent(
      window,
      new MessageEvent("message", {
        source,
        data: { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} },
      }),
    );
    expect(post.mock.calls[0]?.[0]).toHaveProperty("result.hostContext");
    expect(post.mock.calls[0]?.[0]).not.toHaveProperty("result.hostContext.toolInfo");
  });

  it("shows a saved text result when the app never initializes", async () => {
    vi.useFakeTimers();
    try {
      render(
        <TranscriptMessageRow
          {...baseProps}
          activities={[
            weatherMCPAppActivity({
              tool_result: { content: [{ type: "text", text: "Saved result" }] },
            }),
          ]}
        />,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10001);
      });
      expect(screen.getByText("Saved result")).toBeVisible();
      expect(screen.getByTestId("mcp-app-frame")).not.toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders MCP App capture errors without an empty iframe", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        activities={[weatherMCPAppActivity({ html: undefined, error: "resources/read failed" })]}
      />,
    );

    expect(screen.getByText("Could not render MCP App: resources/read failed")).toBeInTheDocument();
    expect(screen.queryByTestId("mcp-app-frame")).toBeNull();
  });

  it("hides output detail rows without captured previews", () => {
    const activities: ChatActivityRecord[] = [
      {
        type: "output",
        title: "ACP output",
        status: "ready",
        detail: "ACP output",
      },
    ];

    render(<TranscriptMessageRow {...baseProps} activities={activities} />);

    expect(screen.queryByText("Output · 1 item")).toBeNull();
    expect(screen.queryByText("No output preview was captured for this snapshot.")).toBeNull();
  });

  it("renders the raw agent output details when rawOutput differs from content", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        content="final answer"
        rawOutput="I'll do this. final answer"
      />,
    );
    expect(screen.getByText(/raw agent output/)).toBeInTheDocument();
  });

  it("does not render the raw agent output details when rawOutput equals content", () => {
    render(<TranscriptMessageRow {...baseProps} content="final answer" rawOutput="final answer" />);
    expect(screen.queryByText(/raw agent output/)).toBeNull();
  });

  it("does not render routine cancellation raw output", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="cancelled"
        content=""
        rawOutput="context canceled"
      />,
    );
    expect(screen.getByText("agent turn cancelled")).toBeInTheDocument();
    expect(screen.queryByText(/raw agent output/)).toBeNull();
    expect(screen.queryByText("context canceled")).toBeNull();
  });

  it("keeps non-routine raw output on cancelled runs", () => {
    render(
      <TranscriptMessageRow
        {...baseProps}
        badge="cancelled"
        content=""
        rawOutput="adapter refused cancellation: pending approval"
      />,
    );
    expect(screen.getByText(/raw agent output/)).toBeInTheDocument();
  });
});
