import { useId, useState } from "react";
import { getTeammateApps, updateTeammateApp } from "../../lib/api";
import type { ChatAgentPresetSnapshotRecord } from "../../types/chat";
import type { TeammateApp, TeammateAppsResponse } from "../../types/teammate";
import { appNames, AppRows, type AppEditorProps, type AppResume } from "../shared/AppRows";
import { AccountRows } from "../shared/AccountRows";
import { Icon, Icons } from "../shared/ui";

const actions = {
  gmail: ["Search email previews", "Send email"],
  calendar: ["Read events", "Create events"],
  slack: ["Read channel history", "Post as this bot"],
};

function checkedGrants({ object, data }: TeammateAppsResponse, id: string) {
  if (
    object !== "teammate_apps" ||
    data.teammate_id !== id ||
    !data.apps.every(
      (app) =>
        app.revision &&
        typeof app.read === "boolean" &&
        typeof app.write === "boolean" &&
        typeof app.personal_configured === "boolean" &&
        typeof app.read_as_me === "boolean" &&
        (app.reset_required === undefined || typeof app.reset_required === "boolean") &&
        (!app.reset_required || !(app.read || app.write || app.read_as_me)) &&
        (app.configured || (!app.read && !app.write)) &&
        (app.personal_configured || !app.read_as_me),
    )
  )
    throw new Error("Unconfirmed app access");
  return data.apps;
}

async function load(id: string, signal: AbortSignal) {
  return checkedGrants(await getTeammateApps(id, signal), id);
}

function status(app: TeammateApp) {
  if (app.reset_required) return "Reset access";
  if (!app.configured && !app.personal_configured) return "Set up";
  const granted = [app.read && "Read", app.write && "Write", app.read_as_me && "Ask to read mine"];
  return granted.filter(Boolean).join(" · ") || "Off";
}

type Props = {
  teammateID: string;
  label: string;
  policy?: Pick<
    ChatAgentPresetSnapshotRecord,
    "network_allowed" | "writes_allowed" | "approval_policy"
  >;
  disabled: boolean;
  onSaving: (pending: boolean) => void;
};

function policyRestriction(policy: Props["policy"]) {
  if (!policy) return;
  if (!policy.network_allowed) return "blocks apps because network access is off";
  if (policy.approval_policy === "block") return "blocks actions that need approval";
  if (!policy.writes_allowed) return "blocks sending messages and creating events";
}

export function TeammateApps({ teammateID, label, disabled, onSaving, policy }: Props) {
  const id = useId();
  const restriction = policyRestriction(policy);
  const [open, setOpen] = useState(false);
  const [setup, setSetup] = useState<{ id: TeammateApp["id"]; personal: boolean }>();
  const [resume, setResume] = useState<AppResume>();
  return (
    <section className="teammate-apps">
      <button
        type="button"
        className="teammate-row"
        aria-label="App access"
        aria-describedby={open ? undefined : id + "-hint"}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={() => {
          setSetup(undefined);
          setResume(undefined);
          setOpen(!open);
        }}
      >
        <Icon d={open ? Icons.chevD : Icons.chevR} size={14} />
        <strong>App access</strong>
        {!open && <span id={id + "-hint"}>Gmail, Google Calendar and Slack</span>}
      </button>
      {open && (
        <div id={id}>
          {setup ? (
            <AccountRows
              ownerID={setup.personal ? "me" : teammateID}
              ownerName={setup.personal ? "My account" : label}
              onSaving={onSaving}
              disabled={disabled}
              setup={{
                id: setup.id,
                onDone: (saved) => {
                  setResume({ id: setup.id, saved });
                  setSetup(undefined);
                },
              }}
            />
          ) : (
            <>
              <p>
                Personal conversations only, without shared files. App content can reach the
                selected model and task history.
              </p>
              {restriction && (
                <p style={{ color: "var(--amber)", marginTop: 6 }}>
                  The policy for new conversations {restriction}. Review it in Settings → Work
                  policies.
                </p>
              )}
              <AppRows
                initialApp={resume}
                ownerID={teammateID}
                load={load}
                status={status}
                disabled={disabled}
                onSaving={onSaving}
                editor={(props) => (
                  <Permissions
                    {...props}
                    teammateID={teammateID}
                    label={label}
                    onSetup={(personal) => setSetup({ id: props.app.id, personal })}
                  />
                )}
              />
              <p>Manage saved accounts in Settings → App accounts.</p>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function Permissions({
  app,
  disabled,
  onSave,
  teammateID,
  label,
  onSetup,
}: AppEditorProps<TeammateApp> &
  Pick<Props, "teammateID" | "label"> & { onSetup: (personal: boolean) => void }) {
  const [read, setRead] = useState(app.read);
  const [write, setWrite] = useState(app.write);
  const [personal, setPersonal] = useState(app.read_as_me);
  const changed = read !== app.read || write !== app.write || personal !== app.read_as_me;
  const [readLabel, writeLabel] = actions[app.id];
  const name = appNames[app.id];
  async function save() {
    const next = checkedGrants(
      await updateTeammateApp(teammateID, app.id, {
        revision: app.revision,
        read,
        write,
        read_as_me: personal,
      }),
      teammateID,
    );
    const updated = next.find((item) => item.id === app.id);
    if (
      !updated ||
      updated.reset_required ||
      updated.read !== read ||
      updated.write !== write ||
      updated.read_as_me !== personal
    ) {
      throw new Error("Unconfirmed app permissions");
    }
    return next;
  }

  if (app.reset_required) {
    return (
      <fieldset disabled={disabled} aria-label={name + " access"}>
        <p role="alert">
          Saved permissions can’t be read. Access is off. Reset permissions for this app, then
          replace any unreadable credentials in Settings → App accounts.
        </p>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => onSave(save, name + " access reset.")}
        >
          Reset permissions
        </button>
      </fieldset>
    );
  }

  return (
    <fieldset className="teammate-app-grants" aria-label={name + " access"} disabled={disabled}>
      <strong>
        <bdi>{label}</bdi> · {app.id === "slack" ? "Bot account" : "Teammate account"}
      </strong>
      {!app.configured ? (
        <button
          type="button"
          className="btn btn-ghost"
          disabled={changed}
          onClick={() => onSetup(false)}
        >
          {app.id === "slack" ? "Add Slack bot" : "Add teammate account"}
        </button>
      ) : (
        <>
          <label>
            <input
              type="checkbox"
              checked={read}
              onChange={(event) => setRead(event.target.checked)}
            />
            {readLabel}
          </label>
          <label>
            <input
              type="checkbox"
              checked={write}
              onChange={(event) => setWrite(event.target.checked)}
            />
            {writeLabel} with approval
          </label>
        </>
      )}
      <strong>My account</strong>
      {!app.personal_configured ? (
        <button
          type="button"
          className="btn btn-ghost"
          disabled={changed}
          onClick={() => onSetup(true)}
        >
          Add my account
        </button>
      ) : (
        <label>
          <input
            type="checkbox"
            checked={personal}
            onChange={(event) => setPersonal(event.target.checked)}
          />
          Ask to read my account
        </label>
      )}
      {changed && (
        <div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!changed}
            onClick={() => onSave(save, name + " access saved.")}
          >
            Save access
          </button>
        </div>
      )}
    </fieldset>
  );
}
