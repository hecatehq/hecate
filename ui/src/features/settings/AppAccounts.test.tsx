import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppAccount } from "../../types/teammate";
import { AppAccounts } from "./AppAccounts";

afterEach(() => vi.unstubAllGlobals());

function list(owner_id: string, account?: Partial<AppAccount>) {
  return Response.json({
    object: "app_accounts",
    data: {
      owner_id,
      apps: ["gmail", "calendar", "slack"].map((id) => ({
        id,
        revision: "",
        configured: false,
        ...(account?.id === id && account),
      })),
    },
  });
}

async function setup(first = list("me"), teammates = [{ id: "tm/a", name: "Athena" }]) {
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  render(<AppAccounts />);
  expect(request).not.toHaveBeenCalled();
  request.mockImplementation((path) => {
    if (String(path).endsWith("/teammates"))
      return Promise.resolve(Response.json({ object: "teammates", data: teammates }));
    if (String(path).endsWith("/app-accounts/me")) return Promise.resolve(first);
    return Promise.reject(new Error("Unexpected request"));
  });
  fireEvent.click(screen.getByRole("button", { name: "Manage accounts" }));
  await screen.findAllByRole("option", { name: /Athena/ });
  return request;
}

async function edit(app: string) {
  fireEvent.click(await screen.findByRole("button", { name: app }));
  return within(screen.getByRole("group", { name: app + " account" }));
}

describe("App accounts", () => {
  it("uses the same distinct names in the owner picker and credential form", async () => {
    const request = await setup(list("me"), [
      { id: "tm-11111111", name: "Athena" },
      { id: "tm-22222222", name: "Athena" },
      { id: "tm-33333333", name: "Hecate" },
    ]);
    expect(screen.getByRole("option", { name: "Hecate" })).toHaveValue("personal");
    for (const [id, label] of [
      ["tm-11111111", "Athena · 11111111"],
      ["tm-22222222", "Athena · 22222222"],
      ["tm-33333333", "Hecate · 33333333"],
    ]) {
      expect(screen.getByRole("option", { name: "Teammate · " + label })).toHaveValue(id);
      request.mockResolvedValueOnce(list(id));
      fireEvent.change(screen.getByRole("combobox", { name: "Account owner" }), {
        target: { value: id },
      });
      const bot = await edit("Slack");
      expect(bot.getByText(label)).toBeVisible();
    }
  });

  it("binds tokens to the visible owner and separates credentials from permissions", async () => {
    const request = await setup();
    const personal = await edit("Slack");
    const userToken = personal.getByLabelText("Slack user token");
    expect(userToken).toHaveAttribute("type", "password");
    expect(userToken).toHaveAttribute("autocomplete", "new-password");
    fireEvent.change(userToken, { target: { value: "xoxb-fake" } });
    expect(personal.getByRole("button", { name: "Save account" })).toBeDisabled();
    fireEvent.change(userToken, { target: { value: "xoxp-user" } });
    expect(personal.getByRole("button", { name: "Save account" })).toBeEnabled();
    request.mockResolvedValueOnce(list("tm/a"));
    fireEvent.change(screen.getByRole("combobox", { name: "Account owner" }), {
      target: { value: "tm/a" },
    });
    const bot = await edit("Slack");
    expect(bot.getByLabelText("Slack bot token")).toHaveValue("");
    fireEvent.change(bot.getByLabelText("Slack bot token"), { target: { value: "xoxb-teammate" } });
    request.mockResolvedValueOnce(list("tm/a", { id: "slack", configured: true, revision: "new" }));
    fireEvent.click(bot.getByRole("button", { name: "Save account" }));
    expect(await screen.findByText(/Slack credentials saved/)).toBeVisible();
    const [url, options] = request.mock.calls.at(-1)!;
    expect(url).toBe("/hecate/v1/settings/app-accounts/tm%2Fa/slack");
    expect(options).toMatchObject({ method: "PUT", cache: "no-store", redirect: "error" });
    expect(JSON.parse(String(options?.body))).toEqual({
      revision: "",
      credentials: { access_token: "xoxb-teammate" },
    });
    expect(screen.queryByDisplayValue("xoxb-teammate")).toBeNull();
  });
  it("only sends the selected Google authorization method and never echoes failed changes", async () => {
    const request = await setup();
    const form = await edit("Gmail");
    fireEvent.change(form.getByLabelText("Access token"), { target: { value: "temporary" } });
    fireEvent.change(form.getByRole("combobox"), { target: { value: "refresh" } });
    expect(form.queryByLabelText("Access token")).toBeNull();
    fireEvent.change(form.getByLabelText("Client ID"), { target: { value: "client" } });
    fireEvent.change(form.getByLabelText("Client secret"), { target: { value: "private" } });
    fireEvent.change(form.getByLabelText("Refresh token"), { target: { value: "refresher" } });
    request.mockResolvedValueOnce(
      Response.json({ error: { message: "private" } }, { status: 409 }),
    );
    fireEvent.click(form.getByRole("button", { name: "Save account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("App settings changed elsewhere");
    expect(screen.queryByText("private")).toBeNull();
    expect(screen.queryByDisplayValue("private")).toBeNull();
    expect(JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body))).toEqual({
      revision: "",
      credentials: { client_id: "client", client_secret: "private", refresh_token: "refresher" },
    });
  });
  it("requires a second decision to revoke access for the operator account", async () => {
    const request = await setup(list("me", { id: "calendar", revision: "one", configured: true }));
    const form = await edit("Google Calendar");
    fireEvent.click(form.getByRole("button", { name: "Disconnect" }));
    expect(form.getByText(/All teammates lose permission/)).toBeVisible();
    expect(request).toHaveBeenCalledTimes(2);
    request.mockResolvedValueOnce(
      list("me", { id: "calendar", revision: "two", configured: false }),
    );
    fireEvent.click(form.getByRole("button", { name: "Confirm disconnect" }));
    expect(await screen.findByText("Google Calendar disconnected.")).toBeVisible();
    expect(JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body))).toEqual({
      revision: "one",
      disconnect: true,
    });
  });
  it("rejects account data belonging to another teammate", async () => {
    await setup(list("personal"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load");
  });
});
