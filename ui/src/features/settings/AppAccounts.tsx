import { useEffect, useState } from "react";
import { getTeammates } from "../../lib/api";
import { personalTeammateLabel, teammateLabels } from "../../lib/teammate-labels";
import { AccountRows } from "../shared/AccountRows";
import { SettingsSectionHeader } from "./SettingsSectionHeader";

export function AppAccounts() {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  return (
    <section aria-label="App accounts" className="app-accounts teammate-apps">
      <SettingsSectionHeader
        title="App accounts"
        description="Save encrypted credentials for Gmail, Google Calendar and Slack."
        actions={
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={open}
            disabled={saving}
            onClick={() => setOpen(!open)}
          >
            {open ? "Close" : "Manage accounts"}
          </button>
        }
      />
      {open && <AccountPicker saving={saving} onSaving={setSaving} />}
    </section>
  );
}

type Owner = { id: string; name: string };

function AccountPicker({
  saving,
  onSaving,
}: {
  saving: boolean;
  onSaving: (value: boolean) => void;
}) {
  const [others, setOthers] = useState<Owner[]>([]);
  const [error, setError] = useState(false);
  const [ownerID, setOwnerID] = useState("me");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void getTeammates(signal)
      .then(({ data }) => {
        if (!signal.aborted) setOthers(data.filter(({ id }) => id !== "me" && id !== "personal"));
      })
      .catch(() => {
        if (!signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, []);
  const personal = ownerID === "me";
  const labels = teammateLabels(others, personalTeammateLabel);
  const ownerName = personal
    ? "My account"
    : ownerID === "personal"
      ? personalTeammateLabel
      : labels.get(ownerID);
  return (
    <div className="card">
      <label className="app-owner">
        Account owner
        <select
          className="input"
          disabled={saving}
          value={ownerID}
          onChange={(event) => setOwnerID(event.target.value)}
        >
          <option value="me">Me · read only</option>
          <option value="personal">{personalTeammateLabel}</option>
          {others.map(({ id }) => (
            <option key={id} value={id}>
              Teammate · {labels.get(id)}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <p role="alert">Could not load teammates. Close and reopen App accounts to retry.</p>
      )}
      <p>
        {personal
          ? "You approve each read of your account. Teammates can’t send or create as you."
          : "Use a dedicated account for this teammate. Every send or new event needs your approval."}
      </p>
      <p>Choose permissions in the teammate’s profile after setup.</p>
      {ownerName && (
        <AccountRows
          ownerID={ownerID}
          ownerName={ownerName}
          onSaving={onSaving}
          disabled={saving}
        />
      )}
    </div>
  );
}
