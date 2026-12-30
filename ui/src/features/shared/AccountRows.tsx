import { useState } from "react";
import { getAppAccounts, updateAppAccount } from "../../lib/api";
import type { AppAccount, AppAccountChange, AppAccountsResponse } from "../../types/teammate";
import { appNames, AppRows, type AppEditorProps, type AppSetup } from "./AppRows";

function accounts({ object, data }: AppAccountsResponse, id: string) {
  if (object !== "app_accounts" || data.owner_id !== id)
    throw new Error("Unconfirmed account owner");
  return data.apps;
}

async function load(id: string, signal: AbortSignal) {
  return accounts(await getAppAccounts(id, signal), id);
}

export function AccountRows({
  ownerID,
  ownerName,
  disabled,
  onSaving,
  setup,
}: {
  ownerID: string;
  ownerName: string;
  disabled: boolean;
  onSaving: (pending: boolean) => void;
  setup?: AppSetup;
}) {
  return (
    <AppRows
      key={ownerID}
      ownerID={ownerID}
      load={load}
      onSaving={onSaving}
      disabled={disabled}
      status={(app) => (app.configured ? "Saved" : "Set up")}
      editor={(props) => <AccountEditor {...props} ownerID={ownerID} ownerName={ownerName} />}
      setup={setup}
    />
  );
}

function scopeHelp(app: AppAccount["id"], personal: boolean) {
  switch (app) {
    case "slack":
      return personal
        ? "Use a Slack user token (xoxp-). Grant only the history scopes you need for public channels (channels:history), private channels (groups:history), direct messages (im:history) or group messages (mpim:history)."
        : "Use this teammate’s bot token (xoxb-). Invite the bot to a channel. Grant channels:history or groups:history to read, and chat:write to post.";
    case "calendar":
      return personal
        ? "Use calendar.events.owned.readonly for your primary calendar."
        : "Use calendar.events.owned.readonly to read events or calendar.events.owned to create events.";
    case "gmail":
      return personal
        ? "Use gmail.readonly to search your inbox."
        : "Use gmail.readonly to search or gmail.send to send mail.";
  }
}

function AccountEditor({
  app,
  disabled,
  onSave,
  onClose,
  ownerID,
  ownerName,
}: AppEditorProps<AppAccount> & { ownerID: string; ownerName: string }) {
  const personal = ownerID === "me";
  const slack = app.id === "slack";
  const [mode, setMode] = useState<"token" | "refresh">("token");
  const [action, setAction] = useState<"replace" | "disconnect">();
  const [values, setValues] = useState<Record<string, string>>({});
  const name = appNames[app.id];
  const reset = personal
    ? "All teammates lose permission to read this account."
    : "This teammate loses access to this account.";
  const token = values.token?.trim() ?? "";
  const validToken = slack
    ? (personal ? /^(?:xoxe\.)?xoxp-\S+$/ : /^(?:xoxe\.)?xoxb-\S+$/).test(token)
    : token.length > 0;
  const filled =
    mode === "token"
      ? validToken
      : values.client?.trim() && values.secret?.trim() && values.refresh?.trim();
  function field(key: string, label: string) {
    return (
      <label>
        {label}
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          autoCapitalize="none"
          maxLength={key === "client" ? 1024 : 8192}
          value={values[key] ?? ""}
          onChange={(event) => setValues({ ...values, [key]: event.target.value })}
        />
      </label>
    );
  }
  function save() {
    const body: AppAccountChange =
      action === "disconnect"
        ? { revision: app.revision, disconnect: true }
        : {
            revision: app.revision,
            credentials:
              mode === "token"
                ? { access_token: token }
                : {
                    client_id: values.client.trim(),
                    client_secret: values.secret.trim(),
                    refresh_token: values.refresh.trim(),
                  },
          };
    setValues({});
    onSave(
      async () => {
        const result = accounts(await updateAppAccount(ownerID, app.id, body), ownerID);
        if (result.find((item) => item.id === app.id)?.configured !== (action !== "disconnect"))
          throw new Error("Unconfirmed account change");
        return result;
      },
      action === "disconnect"
        ? name + " disconnected."
        : name + " credentials saved. Set access in the teammate’s profile.",
    );
  }
  return (
    <fieldset disabled={disabled} aria-label={name + " account"}>
      <strong>
        <bdi>{ownerName}</bdi> · {name}
      </strong>
      {app.configured && !action ? (
        <>
          <p>Credentials are encrypted. Saved values stay hidden.</p>
          <div className="teammate-app-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setAction("replace")}>
              Replace credentials
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setAction("disconnect")}>
              Disconnect
            </button>
          </div>
        </>
      ) : (
        <>
          {action && (
            <p>
              {reset}{" "}
              {action === "disconnect"
                ? "You can also revoke the token in the app."
                : "Grant access again after saving."}
            </p>
          )}
          {action !== "disconnect" && (
            <>
              {!personal && !slack && (
                <p>
                  Use a separate Google account for this teammate. If you enter your own credentials
                  here, the teammate could read your data without asking and act under your name.
                </p>
              )}
              {!slack && (
                <label>
                  Google authorization
                  <select
                    className="input"
                    value={mode}
                    onChange={(event) => {
                      setValues({});
                      setMode(event.target.value === "refresh" ? "refresh" : "token");
                    }}
                  >
                    <option value="token">Temporary access token</option>
                    <option value="refresh">Refresh credentials</option>
                  </select>
                </label>
              )}
              {mode === "token" ? (
                field(
                  "token",
                  slack ? (personal ? "Slack user token" : "Slack bot token") : "Access token",
                )
              ) : (
                <>
                  {field("client", "Client ID")}
                  {field("secret", "Client secret")}
                  {field("refresh", "Refresh token")}
                </>
              )}
              <p>{scopeHelp(app.id, personal)}</p>
            </>
          )}
          <div className="teammate-app-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={action !== "disconnect" && !filled}
              onClick={save}
            >
              {action === "disconnect"
                ? "Confirm disconnect"
                : action === "replace"
                  ? "Save replacement"
                  : "Save account"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
          </div>
        </>
      )}
    </fieldset>
  );
}
