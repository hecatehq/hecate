import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { getGitHubConnection, inspectGitHubPullRequest } from "../../lib/api";
import { openDesktopExternalURL } from "../../lib/external-url";
import { isTauriRuntime, isMobileTauriRuntime, isRemoteDesktopTauriRuntime } from "../../lib/tauri";
import { GitHubConnectionSection } from "./GitHubConnectionSection";

vi.mock("../../lib/external-url", () => ({ openDesktopExternalURL: vi.fn() }));
vi.mock("../../lib/tauri", () => ({
  isTauriRuntime: vi.fn(),
  isMobileTauriRuntime: vi.fn(),
  isRemoteDesktopTauriRuntime: vi.fn(),
}));

vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  getGitHubConnection: vi.fn(),
  inspectGitHubPullRequest: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(isTauriRuntime).mockReturnValue(false);
  vi.mocked(isMobileTauriRuntime).mockReturnValue(false);
  vi.mocked(isRemoteDesktopTauriRuntime).mockReturnValue(false);
  vi.mocked(openDesktopExternalURL).mockReset();
  vi.mocked(getGitHubConnection).mockReset();
  vi.mocked(inspectGitHubPullRequest).mockReset();
  vi.mocked(getGitHubConnection).mockResolvedValue({
    object: "github_connection",
    data: {
      configured: true,
      mode: "read_only",
      repositories: ["owner/repo"],
      setup_hint: "Configure the runtime.",
    },
  });
});

it("does not read local installation settings in a remote browser", () => {
  render(<GitHubConnectionSection allowRuntime={false} />);
  expect(screen.getByRole("link", { name: "Connect GitHub" })).toBeVisible();
  expect(getGitHubConnection).not.toHaveBeenCalled();
});

it.each(["mobile", "remote desktop"])(
  "gives a copyable destination on %s without invoking the local bridge",
  (host) => {
    vi.mocked(isMobileTauriRuntime).mockReturnValue(host === "mobile");
    vi.mocked(isRemoteDesktopTauriRuntime).mockReturnValue(host === "remote desktop");
    render(<GitHubConnectionSection allowRuntime={false} />);
    expect(screen.getByText("https://console.hecatehq.com/console?view=github")).toBeVisible();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(openDesktopExternalURL).not.toHaveBeenCalled();
    expect(getGitHubConnection).not.toHaveBeenCalled();
  },
);

it("loads passive settings without inspecting a pull request", async () => {
  render(<GitHubConnectionSection allowRuntime />);
  expect(await screen.findByLabelText("Pull request URL")).toBeVisible();
  expect(inspectGitHubPullRequest).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Inspect pull request" })).toBeDisabled();
  expect(screen.getByText(/cannot change code, rerun checks, or merge/)).toBeVisible();
});

it("opens personal GitHub setup in Cloud without sending runtime data", async () => {
  vi.mocked(getGitHubConnection).mockResolvedValue({
    object: "github_connection",
    data: {
      configured: false,
      mode: "read_only",
      repositories: [],
      setup_hint: "Configure the runtime.",
    },
  });
  render(<GitHubConnectionSection allowRuntime />);
  const link = await screen.findByRole("link", { name: "Connect GitHub" });
  expect(link).toHaveAttribute("href", "https://console.hecatehq.com/console?view=github");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(link).toHaveAttribute("target", "_blank");
  expect(screen.queryByText(/private key/i)).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(inspectGitHubPullRequest).not.toHaveBeenCalled();
});

it("uses the system browser on desktop and offers a copyable destination on failure", async () => {
  vi.mocked(isTauriRuntime).mockReturnValue(true);
  vi.mocked(openDesktopExternalURL).mockRejectedValue(new Error("private diagnostic"));
  const user = userEvent.setup();
  render(<GitHubConnectionSection allowRuntime />);
  await screen.findByLabelText("Pull request URL");
  expect(openDesktopExternalURL).not.toHaveBeenCalled();
  await user.click(screen.getByRole("link", { name: "Open GitHub in Cloud" }));
  expect(openDesktopExternalURL).toHaveBeenCalledWith(
    "https://console.hecatehq.com/console?view=github",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "https://console.hecatehq.com/console?view=github",
  );
  expect(screen.queryByText(/private diagnostic/)).not.toBeInTheDocument();
  expect(inspectGitHubPullRequest).not.toHaveBeenCalled();
});

const skipped = { name: "test", source: "check", state: "skipped" } as const;
const passed = { name: "build", source: "status", state: "success" } as const;

it.each([
  { checks: [], message: "No checks have been reported" },
  { checks: [skipped], message: "All reported checks were skipped or neutral" },
  { checks: [passed], message: "Reported checks passed" },
  { checks: [skipped, passed], message: "Reported checks passed" },
])("inspects only on request and reports $message for $checks", async ({ checks, message }) => {
  vi.mocked(inspectGitHubPullRequest).mockResolvedValue({
    object: "github_pull_request",
    data: {
      url: "https://github.com/owner/repo/pull/7",
      repository: "owner/repo",
      number: 7,
      head_sha: "a".repeat(40),
      base_sha: "b".repeat(40),
      state: "open",
      draft: false,
      merged: false,
      complete: true,
      checks_state: checks.length ? "success" : "not_reported",
      checks,
      observed_at: "2026-10-27T12:00:00Z",
    },
  });
  const user = userEvent.setup();
  render(<GitHubConnectionSection allowRuntime />);
  await user.type(
    await screen.findByLabelText("Pull request URL"),
    "https://github.com/owner/repo/pull/7",
  );
  await user.click(screen.getByRole("button", { name: "Inspect pull request" }));
  expect(await screen.findByText(message)).toHaveAttribute("role", "status");
  expect(inspectGitHubPullRequest).toHaveBeenCalledWith(
    "https://github.com/owner/repo/pull/7",
    expect.any(AbortSignal),
  );
  expect(screen.getByText(/not proof that required checks passed/)).toBeVisible();
  await user.clear(screen.getByLabelText("Pull request URL"));
  expect(screen.queryByText(message)).not.toBeInTheDocument();
});

it("aborts an inspection on unmount and ignores its late result", async () => {
  vi.mocked(inspectGitHubPullRequest).mockReturnValue(new Promise(() => {}));
  const user = userEvent.setup();
  const { unmount } = render(<GitHubConnectionSection allowRuntime />);
  await user.type(
    await screen.findByLabelText("Pull request URL"),
    "https://github.com/owner/repo/pull/7",
  );
  await user.click(screen.getByRole("button", { name: "Inspect pull request" }));
  await waitFor(() => expect(inspectGitHubPullRequest).toHaveBeenCalledOnce());
  const signal = vi.mocked(inspectGitHubPullRequest).mock.calls[0][1];
  unmount();
  expect(signal?.aborted).toBe(true);
});

it("keeps failures visible without retrying automatically", async () => {
  vi.mocked(inspectGitHubPullRequest).mockRejectedValue(new Error("Repository is not enabled."));
  const user = userEvent.setup();
  render(<GitHubConnectionSection allowRuntime />);
  await user.type(
    await screen.findByLabelText("Pull request URL"),
    "https://github.com/owner/repo/pull/7",
  );
  await user.click(screen.getByRole("button", { name: "Inspect pull request" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Repository is not enabled.");
  expect(inspectGitHubPullRequest).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Inspect pull request" })).toBeEnabled();
});
