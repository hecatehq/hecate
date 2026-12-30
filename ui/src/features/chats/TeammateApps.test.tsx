import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TeammateApp } from "../../types/teammate";
import { TeammateApps } from "./TeammateApps";

afterEach(() => vi.unstubAllGlobals());

const ids: TeammateApp["id"][] = ["gmail", "calendar", "slack"];
function list(overrides: Partial<TeammateApp> = {}, teammate_id = "tm/a") {
  return Response.json({
    object: "teammate_apps",
    data: {
      teammate_id,
      apps: ids.map((id) => ({
        id,
        configured: false,
        revision: "initial",
        personal_configured: false,
        read_as_me: false,
        read: false,
        write: false,
        ...(id === overrides.id && overrides),
      })),
    },
  });
}

function setup(initial = list(), policy?: React.ComponentProps<typeof TeammateApps>["policy"]) {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(initial);
  vi.stubGlobal("fetch", request);
  function Profile() {
    const [saving, setSaving] = useState(false);
    return (
      <TeammateApps
        label="Athena"
        teammateID="tm/a"
        disabled={saving}
        onSaving={setSaving}
        policy={policy}
      />
    );
  }
  render(<Profile />);
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /App access/ }));
  expect(request).toHaveBeenCalledWith(
    "/hecate/v1/teammates/tm%2Fa/apps",
    expect.objectContaining({
      method: "GET",
      cache: "no-store",
      redirect: "error",
    }),
  );
  return request;
}

async function edit(name: RegExp) {
  fireEvent.click(await screen.findByRole("button", { name }));
  return within(screen.getByRole("group"));
}

describe("TeammateApps", () => {
  it.each([
    [false, false, "require", "network access is off"],
    [true, false, "require", "blocks sending messages and creating events"],
    [true, true, "block", "blocks actions that need approval"],
  ] as const)(
    "explains network %s, writes %s and approval %s for new conversations",
    async (network_allowed, writes_allowed, approval_policy, expected) => {
      setup(list(), { network_allowed, writes_allowed, approval_policy });
      expect(await screen.findByText(/Review it in Settings/)).toHaveTextContent(expected);
    },
  );

  it.each([
    ["gmail", "Gmail"],
    ["calendar", "Google Calendar"],
    ["slack", "Slack"],
  ] as const)(
    "grants personal reads of %s without granting a teammate credential",
    async (id, label) => {
      const initial = { id, personal_configured: true };
      const request = setup(list(initial));
      const form = await edit(new RegExp("^" + label + "$"));
      const mine = form.getByRole("checkbox", { name: /Ask to read my account/ });
      expect(mine).not.toBeChecked();
      expect(form.getAllByRole("checkbox")).toHaveLength(1);
      expect(
        form.getByRole("button", { name: /Add Slack bot|Add teammate account/ }),
      ).toBeEnabled();
      expect(screen.queryByLabelText(/token/i)).toBeNull();
      fireEvent.click(mine);
      request.mockResolvedValueOnce(list({ ...initial, revision: "saved", read_as_me: true }));
      fireEvent.click(form.getByRole("button", { name: "Save access" }));
      expect(await screen.findByText(label + " access saved.")).toBeVisible();
      expect(request.mock.calls[1][0]).toBe("/hecate/v1/teammates/tm%2Fa/apps/" + id);
      expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
        revision: "initial",
        read: false,
        write: false,
        read_as_me: true,
      });
      expect(screen.getByRole("button", { name: label })).toHaveAccessibleDescription(
        "Ask to read mine",
      );
    },
  );
  it("adds a personal account in place without granting permission or exposing a saved value", async () => {
    const request = setup();
    const form = await edit(/^Slack$/);
    function account(saved: boolean) {
      return Response.json({
        object: "app_accounts",
        data: {
          owner_id: "me",
          apps: ids.map((id) => ({
            id,
            configured: id === "slack" && saved,
            revision: saved ? "v2" : "",
          })),
        },
      });
    }
    request.mockResolvedValueOnce(account(false));
    fireEvent.click(form.getByRole("button", { name: /Add my account/ }));
    const token = await screen.findByLabelText("Slack user token");
    expect(request.mock.calls[1][0]).toBe("/hecate/v1/settings/app-accounts/me");
    fireEvent.change(token, { target: { value: "xoxp-test" } });
    request.mockResolvedValueOnce(account(true));
    request.mockResolvedValueOnce(list({ id: "slack", personal_configured: true }));
    fireEvent.click(screen.getByRole("button", { name: "Save account" }));
    expect(
      await screen.findByRole("checkbox", { name: /Ask to read my account/ }),
    ).not.toBeChecked();
    expect(screen.queryByDisplayValue("xoxp-test")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Slack account saved. Access starts off.");
    expect(screen.getByRole("button", { name: "Slack" })).toHaveFocus();
    expect(request.mock.calls[2][0]).toBe("/hecate/v1/settings/app-accounts/me/slack");
    expect(request.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);

    // Another tab grants access before this tab can save. Reload must report
    // the current state without reusing the separate setup confirmation.
    fireEvent.click(screen.getByRole("checkbox", { name: /Ask to read my account/ }));
    request.mockResolvedValueOnce(Response.json({}, { status: 409 }));
    fireEvent.click(screen.getByRole("button", { name: "Save access" }));
    request.mockResolvedValueOnce(
      list({ id: "slack", personal_configured: true, read_as_me: true, revision: "other" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Reload apps" }));
    expect(await screen.findByRole("button", { name: "Slack" })).toHaveAccessibleDescription(
      "Ask to read mine",
    );
    expect(screen.queryByText(/Access starts off/)).toBeNull();
  });

  it("warns before entering a teammate Google credential and restores focus without saving on cancel", async () => {
    const user = userEvent.setup();
    const request = setup();
    const form = await edit(/^Gmail$/);
    request.mockResolvedValueOnce(
      Response.json({
        object: "app_accounts",
        data: {
          owner_id: "tm/a",
          apps: ids.map((id) => ({ id, configured: false, revision: "" })),
        },
      }),
    );
    await user.click(form.getByRole("button", { name: "Add teammate account" }));
    expect(await screen.findByText(/Use a separate Google account/)).toHaveTextContent(
      /without asking/,
    );
    request.mockResolvedValueOnce(list());
    const cancel = screen.getByRole("button", { name: "Cancel" });
    cancel.focus();
    await user.keyboard("{Enter}");
    const row = await screen.findByRole("button", { name: "Gmail" });
    expect(row).toHaveFocus();
    expect(screen.queryByRole("status")).toBeNull();
    expect(request.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("blocks an unexpected replacement when another tab has finished setup", async () => {
    const request = setup();
    const form = await edit(/^Slack$/);
    request.mockResolvedValueOnce(
      Response.json({
        object: "app_accounts",
        data: {
          owner_id: "tm/a",
          apps: ids.map((id) => ({ id, configured: true, revision: "v2" })),
        },
      }),
    );
    fireEvent.click(form.getByRole("button", { name: "Add Slack bot" }));
    expect(await screen.findByRole("button", { name: /Reload access/ })).toBeVisible();
    expect(screen.queryByLabelText("Slack bot token")).toBeNull();
    expect(screen.queryByRole("button", { name: /Replace/ })).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("resets only unreadable permissions with the reviewed revision", async () => {
    const request = setup(list({ id: "gmail", configured: true, reset_required: true }));
    const form = await edit(/^Gmail$/);
    expect(form.getByRole("alert")).toHaveTextContent("Access is off");
    expect(form.queryByRole("checkbox")).toBeNull();
    request.mockResolvedValueOnce(list({ id: "gmail", configured: true, revision: "reset" }));
    fireEvent.click(form.getByRole("button", { name: "Reset permissions" }));
    expect(await screen.findByText("Gmail access reset.")).toBeVisible();
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
      revision: "initial",
      read: false,
      write: false,
      read_as_me: false,
    });
  });
  it("keeps the bot's permissions separate and blocks a stale edit", async () => {
    const request = setup(list({ id: "slack", configured: true }));
    const form = await edit(/^Slack$/);
    expect(form.getByRole("button", { name: /Add my account/ })).toBeEnabled();
    fireEvent.click(form.getByRole("checkbox", { name: /Post as this bot/ }));
    request.mockResolvedValueOnce(
      Response.json({ error: { message: "private" } }, { status: 409 }),
    );
    fireEvent.click(form.getByRole("button", { name: "Save access" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("App settings changed elsewhere");
    expect(screen.queryByText("private")).toBeNull();
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
      revision: "initial",
      read: false,
      write: true,
      read_as_me: false,
    });
    request.mockResolvedValueOnce(list());
    fireEvent.click(screen.getByRole("button", { name: "Reload apps" }));
    expect(await screen.findByRole("button", { name: "Slack" })).toHaveAccessibleDescription(
      "Set up",
    );
  });
  it.each([
    () => list({}, "someone-else"),
    () => list({ id: "slack", write: true }),
    () => list({ id: "calendar", read_as_me: true }),
  ])("refuses stale or inconsistent grants", async (response) => {
    setup(response());
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load");
    expect(screen.queryByRole("button", { name: "Slack" })).toBeNull();
  });
});
