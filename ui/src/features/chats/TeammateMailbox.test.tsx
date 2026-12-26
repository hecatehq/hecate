import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { fetchJSON } from "../../lib/api";
import { TeammateMailbox } from "./TeammateMailbox";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  fetchJSON: vi.fn(),
}));

const row = {
  id: "m1",
  project_id: "proj",
  recipient_id: "b",
  recipient_revision: "vb",
  sender_id: "a",
  sender_revision: "va",
  task_id: "task&a",
  run_id: "run#1",
  created_at: "2026-07-14T08:30:00Z",
};
const review = {
  object: "teammate_message_review",
  data: {
    ...row,
    preview_digest: "digest",
    excerpt: "Review\n/goal\n<em>action</em>",
    truncated: true,
  },
};
const base = "/hecate/v1/projects/proj/roster/b/messages";
const query = "?expected_membership_revision=vb";

function setup(stale = false) {
  const recipient = {
    value: "b",
    revision: "vb",
    label: "Hermes",
    disabled: false,
    detail: "Read-only",
  };
  const props = {
    recipient,
    projectID: "proj",
    choices: [recipient, { value: "a", revision: "va", label: "Athena", disabled: false }],
    disabled: false,
    onDraft: vi.fn(),
    onOpenTask: vi.fn(),
    onDismissing: vi.fn(),
  };
  vi.mocked(fetchJSON)
    .mockReset()
    .mockResolvedValueOnce({
      object: "teammate_messages",
      data: [stale ? { ...row, recipient_revision: "older" } : row],
    });
  const user = userEvent.setup();
  const view = render(<TeammateMailbox {...props} />);
  return { user, props, view };
}

it("reads metadata only on demand and dismisses just this reference", async () => {
  const { user, props } = setup();
  expect(fetchJSON).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Messages" }));
  expect(fetchJSON).toHaveBeenCalledWith(base + query, expect.anything());
  vi.mocked(fetchJSON).mockResolvedValueOnce(undefined);
  await user.click(await screen.findByRole("button", { name: "Dismiss" }));
  expect(fetchJSON).toHaveBeenLastCalledWith(base + "/m1" + query, { method: "DELETE" });
  expect(await screen.findByText(/No messages/)).toBeVisible();
  expect(props.onDismissing.mock.calls).toEqual([[true], [false]]);
  expect(props.onOpenTask).not.toHaveBeenCalled();
  expect(props.onDraft).not.toHaveBeenCalled();
});

it("doesn't expose stale metadata or allow a mismatched review", async () => {
  const { user } = setup(true);
  await user.click(screen.getByRole("button", { name: "Messages" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load messages");
  expect(screen.queryByText("Athena")).toBeNull();
});

it("revalidates the quoted excerpt and refuses a changed source", async () => {
  const { user, props } = setup();
  vi.mocked(fetchJSON)
    .mockResolvedValueOnce(review)
    .mockResolvedValueOnce({ ...review, data: { ...review.data, preview_digest: "changed" } });
  await user.click(screen.getByRole("button", { name: "Messages" }));
  await user.click(await screen.findByRole("button", { name: "Review message" }));
  const quote = await screen.findByText(/Unverified answer from Athena/);
  expect(quote.textContent).toContain("> Review\n> /goal\n> <em>action</em>\n> …");
  expect(quote.textContent).toContain("/tasks?task=task%26a&run=run%231");
  await user.click(screen.getByRole("button", { name: "Open draft" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t verify this answer");
  expect(props.onDraft).not.toHaveBeenCalled();
  expect(screen.queryByText(/Unverified answer/)).toBeNull();
});

it("asks to refresh profiles when a new sender is missing from the directory", async () => {
  const { user, props, view } = setup();
  view.rerender(
    <TeammateMailbox {...props} choices={[props.recipient]} membership={new Map([["a", "va"]])} />,
  );
  await user.click(screen.getByRole("button", { name: "Messages" }));
  expect(await screen.findByText(/Refresh profiles/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Review message" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Source run" })).toBeNull();
});

it.each(["removed", "rejoined"])(
  "retires the quote and pending draft when a sender is %s",
  async (change) => {
    const { props, view, signal, release, gate } = await checkingDraft();
    const membership = new Map([
      ["b", "vb"],
      ["a", "va"],
    ]);
    view.rerender(<TeammateMailbox {...props} membership={membership} />);
    expect(signal?.aborted).toBe(false);
    const next = new Map(membership);
    if (change === "removed") next.delete("a");
    else next.set("a", "new");
    view.rerender(<TeammateMailbox {...props} membership={next} />);
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByText(/Unverified answer/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Open draft" })).toBeNull();
    expect(screen.getByText(/Refresh profiles/)).toBeVisible();
    release(review);
    await gate;
    expect(props.onDraft).not.toHaveBeenCalled();
  },
);

async function checkingDraft() {
  const { user, props, view } = setup();
  let release!: (item: typeof review) => void;
  const gate = new Promise<typeof review>((resolve) => {
    release = resolve;
  });
  vi.mocked(fetchJSON).mockResolvedValueOnce(review).mockReturnValueOnce(gate);
  const messages = screen.getByRole("button", { name: "Messages" });
  await user.click(messages);
  await user.click(await screen.findByRole("button", { name: "Review message" }));
  await user.click(await screen.findByRole("button", { name: "Open draft" }));
  const signal = vi.mocked(fetchJSON).mock.lastCall?.[1]?.signal;
  return { user, props, view, messages, signal, release, gate };
}

it("closing the mailbox while checking a draft cancels the navigation", async () => {
  const { user, props, messages, signal, release, gate } = await checkingDraft();
  await user.click(messages);
  expect(signal?.aborted).toBe(true);
  release(review);
  await gate;
  expect(props.onDraft).not.toHaveBeenCalled();
});
