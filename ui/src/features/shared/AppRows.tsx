import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../../lib/api";
import type { AppAccount } from "../../types/teammate";
import { Icon, Icons } from "./ui";
import "./AppRows.css";

export const appNames = { gmail: "Gmail", calendar: "Google Calendar", slack: "Slack" };

function checked<T extends AppAccount>(apps: T[]) {
  if (
    !Array.isArray(apps) ||
    apps.length !== Object.keys(appNames).length ||
    new Set(apps.map(({ id }) => id)).size !== apps.length ||
    !apps.every(
      ({ id, configured, revision }) =>
        Object.hasOwn(appNames, id) &&
        typeof configured === "boolean" &&
        typeof revision === "string" &&
        (!configured || revision !== ""),
    )
  )
    throw new Error("Unconfirmed app list");
  return apps;
}

export type AppEditorProps<T extends AppAccount> = {
  app: T;
  disabled: boolean;
  onClose: () => void;
  onSave: (apply: () => Promise<T[]>, message: string) => void;
};

export type AppSetup = { id: AppAccount["id"]; onDone: (saved: boolean) => void };
export type AppResume = { id: AppAccount["id"]; saved: boolean };

// Account editors and permission forms share request guards, never their payloads.
// Callers key this component by runtime and owner so drafts cannot change owners.
export function AppRows<T extends AppAccount>({
  ownerID,
  load,
  status,
  disabled,
  onSaving,
  editor,
  initialApp,
  setup,
}: {
  ownerID: string;
  load: (id: string, signal: AbortSignal) => Promise<T[]>;
  status: (app: T) => string;
  disabled: boolean;
  onSaving: (pending: boolean) => void;
  editor: (props: AppEditorProps<T>) => ReactNode;
  initialApp?: AppResume;
  setup?: AppSetup;
}) {
  const id = useId();
  const [apps, setApps] = useState<T[]>();
  const [selected, setSelected] = useState(initialApp?.id);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(
    initialApp?.saved
      ? appNames[initialApp.id] + " account saved. Access starts off. Choose permissions below."
      : "",
  );
  const [refresh, setRefresh] = useState(0);
  const request = useRef<AbortController | null>(null);
  const saving = useRef(false);
  const returnRow = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(Boolean(initialApp));

  useLayoutEffect(() => {
    if (restoreFocus.current && !disabled && returnRow.current) {
      returnRow.current.focus();
      restoreFocus.current = false;
    }
  }, [apps, disabled]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    void load(ownerID, signal)
      .then((result) => {
        if (!signal.aborted) setApps(checked(result));
      })
      .catch((cause) => {
        if (signal.aborted) return;
        setError(
          cause instanceof ApiError && cause.status === 403
            ? "Manage app settings on the local runtime."
            : "Could not load these apps.",
        );
      });
    return () => {
      controller.abort();
      if (saving.current) onSaving(false);
    };
  }, [ownerID, load, refresh, onSaving]);

  async function save(app: T, apply: () => Promise<T[]>, message: string) {
    const signal = request.current?.signal;
    if (disabled || saving.current || !signal || signal.aborted) return;
    saving.current = true;
    setNotice("");
    onSaving(true);
    try {
      const result = await apply();
      if (signal.aborted) return;
      const next = checked(result);
      if (next.find((item) => item.id === app.id)?.revision === app.revision) {
        throw new Error("Unconfirmed app revision");
      }
      setApps(next);
      if (setup) setup.onDone(true);
      else setNotice(message);
    } catch (cause) {
      if (signal.aborted) return;
      // A lost response may have applied the change. Never echo a response
      // containing credentials or retry without reading the revision again.
      setApps(undefined);
      const code = cause instanceof ApiError ? cause.status : 0;
      setError(
        code === 409
          ? "App settings changed elsewhere. Reload before trying again."
          : code === 400
            ? "Check the credentials and permissions."
            : "Could not confirm the change. Reload to check the current settings.",
      );
    } finally {
      saving.current = false;
      if (!signal.aborted) {
        setSelected(undefined);
        onSaving(false);
      }
    }
  }

  if (error)
    return (
      <div role="alert">
        {error}{" "}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={disabled}
          onClick={() => {
            setError("");
            setRefresh((n) => n + 1);
          }}
        >
          Reload apps
        </button>
      </div>
    );
  if (!apps) return <p role="status">Loading apps…</p>;
  if (setup) {
    const target = apps.find((a) => a.id === setup.id);
    // A concurrent save must never turn quick setup into a replacement form.
    if (!target || target.configured)
      return (
        <button type="button" className="btn btn-ghost" onClick={() => setup.onDone(false)}>
          Account changed. Reload access
        </button>
      );
    return (
      <div className="teammate-app">
        {editor({
          app: target,
          disabled,
          onClose: () => setup.onDone(false),
          onSave: (apply, message) => void save(target, apply, message),
        })}
      </div>
    );
  }
  return (
    <>
      {apps.map((app) => {
        const active = selected === app.id;
        return (
          <div key={app.id} className="teammate-app">
            <button
              type="button"
              className="teammate-row"
              ref={initialApp?.id === app.id ? returnRow : undefined}
              aria-label={appNames[app.id]}
              aria-describedby={id + app.id + (active && notice ? " " + id + "-saved" : "")}
              aria-expanded={active}
              disabled={disabled}
              onClick={() => {
                setNotice("");
                setSelected(active ? undefined : app.id);
              }}
            >
              <Icon d={active ? Icons.chevD : Icons.chevR} size={14} />
              {appNames[app.id]}
              <span id={id + app.id}>{status(app)}</span>
            </button>
            {active && notice && (
              <p id={id + "-saved"} role="status">
                {notice}
              </p>
            )}
            {active &&
              editor({
                app,
                disabled,
                onClose: () => setSelected(undefined),
                onSave: (apply, message) => void save(app, apply, message),
              })}
          </div>
        );
      })}
      {!selected && notice && <p role="status">{notice}</p>}
    </>
  );
}
