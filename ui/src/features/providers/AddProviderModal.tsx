import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  useEnsureProviderPresetsLoaded,
  useProvidersAndModels,
} from "../../app/state/providersAndModels";
import { useRuntime } from "../../app/state/runtime";
import { useSettings } from "../../app/state/settings";
import { useWiredProviderActions } from "../../app/state/coordinators/wired";
import { discoverLocalProviders } from "../../lib/api";
import { resolvedBaseURL } from "../../lib/provider-utils";
import { isRemoteRuntimeSession } from "../../lib/runtime-utils";
import type { LocalProviderDiscoveryRecord, ProviderPresetRecord } from "../../types/provider";
import { BrandAvatar, Icon, Icons, InlineError, Modal } from "../shared/ui";
import { isTauriRuntime } from "../../lib/tauri";
import { openDesktopExternalURL } from "../../lib/external-url";
import {
  alibabaDocsURL,
  cloudProviderCatalog,
  isAlibabaWorkspaceURL,
  localProviderCatalog,
} from "./provider-catalog";
import "./provider-mobile.css";

type Props = {
  open: boolean;
  initialTab?: "cloud" | "local";
  onClose: () => void;
};

type AddFormState = {
  name: string;
  custom_name: string;
  account_id: string;
  base_url: string;
  api_key: string;
  kind: string;
  protocol: string;
};

export function AddProviderModal({ open, initialTab = "local", onClose }: Props) {
  const fieldIDPrefix = useId();
  useEnsureProviderPresetsLoaded(open);
  const settings = useSettings();
  const runtime = useRuntime();
  const providersAndModels = useProvidersAndModels();
  const providerActions = useWiredProviderActions();
  const providerPresets = providersAndModels.state.providerPresets;
  const settingsConfig = settings.state.config;
  const localProvidersAllowed = !isRemoteRuntimeSession(runtime.state.sessionInfo);
  const [step, setStep] = useState<"pick" | "form">("pick");
  const [pickTab, setPickTab] = useState<"cloud" | "local">(initialTab);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState("");
  const [preset, setPreset] = useState<ProviderPresetRecord | null>(null);
  const [form, setForm] = useState<AddFormState>(emptyAddForm("cloud"));
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [localDiscovery, setLocalDiscovery] = useState<LocalProviderDiscoveryRecord[]>([]);
  const [localDiscoveryLoading, setLocalDiscoveryLoading] = useState(false);
  const [localDiscoveryError, setLocalDiscoveryError] = useState("");
  const nameInputRef = useRef<HTMLInputElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const apiKeyInputRef = useRef<HTMLInputElement>(null);
  const returnToCard = useRef<string | null>(null);
  const localDiscoveryRequestRef = useRef(0);

  useEffect(() => {
    localDiscoveryRequestRef.current++;
    // Drop the previous fields on close so they never remount when reopening.
    const nextTab = localProvidersAllowed ? initialTab : "cloud";
    setStep("pick");
    setPickTab(nextTab);
    setQuery("");
    setExpanded("");
    setPreset(null);
    setForm(emptyAddForm(nextTab));
    setError("");
    setLocalDiscovery([]);
    setLocalDiscoveryLoading(false);
    setLocalDiscoveryError("");
  }, [initialTab, localProvidersAllowed, open]);

  useEffect(() => {
    if (!open || step !== "pick" || pickTab !== "local" || !localProvidersAllowed) return;
    void refreshLocalDiscovery();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localProvidersAllowed, open, step, pickTab]);

  // Replace the suggested name on first input. Preserve the caret on later edits.
  useEffect(() => {
    const name = nameInputRef.current;
    if (open && step === "form" && !preset && name && name === document.activeElement) {
      name.select();
    }
  }, [open, step, preset]);

  // Restore focus as the picker mounts, before the user can choose another control.
  useLayoutEffect(() => {
    if (open && step === "pick" && returnToCard.current) {
      document.getElementById(returnToCard.current)?.focus();
    }
    returnToCard.current = null;
  }, [open, step]);

  if (!open) return null;

  const localPresets = localProviderCatalog(providerPresets);
  const cloudPresets = providerPresets.filter((p) => p.kind === "cloud");
  const configuredProviders = settingsConfig?.providers ?? [];

  function close() {
    onClose();
  }

  async function refreshLocalDiscovery() {
    if (!localProvidersAllowed) {
      setLocalDiscovery([]);
      setLocalDiscoveryLoading(false);
      setLocalDiscoveryError("");
      return;
    }
    const requestID = ++localDiscoveryRequestRef.current;
    setLocalDiscoveryLoading(true);
    setLocalDiscoveryError("");
    try {
      const response = await discoverLocalProviders();
      if (requestID !== localDiscoveryRequestRef.current) return;
      setLocalDiscovery(response.data ?? []);
    } catch (e) {
      if (requestID !== localDiscoveryRequestRef.current) return;
      setLocalDiscoveryError(e instanceof Error ? e.message : "Failed to discover local providers");
    } finally {
      if (requestID === localDiscoveryRequestRef.current) {
        setLocalDiscoveryLoading(false);
      }
    }
  }

  async function submitAdd() {
    setLoading(true);
    setError("");
    try {
      await providerActions.createProvider({
        name: form.name.trim(),
        preset_id: preset?.id,
        custom_name: form.custom_name.trim() || undefined,
        account_id: form.account_id.trim() || undefined,
        base_url: form.base_url.trim() || undefined,
        api_key: form.api_key.trim() || undefined,
        kind: form.kind,
        protocol: form.protocol,
      });
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to add provider");
    } finally {
      setLoading(false);
    }
  }

  function pickPreset(nextPreset: ProviderPresetRecord) {
    const discovery = localDiscovery.find((item) => item.preset_id === nextPreset.id);
    setPreset(nextPreset);
    setForm({
      name: nextPreset.name,
      custom_name: "",
      account_id: nextPreset.id === "fireworks" ? "fireworks" : "",
      base_url: nextPreset.id === "alibaba" ? "" : discovery?.base_url || nextPreset.base_url,
      api_key: "",
      kind: nextPreset.kind,
      protocol: nextPreset.protocol ?? "openai",
    });
    setStep("form");
  }

  function pickCustom(kind: "cloud" | "local") {
    setPreset(null);
    setForm(emptyAddForm(localProvidersAllowed ? kind : "cloud"));
    setStep("form");
  }

  function renderPickStep() {
    const effectivePickTab = localProvidersAllowed ? pickTab : "cloud";
    const cloud = effectivePickTab === "cloud";
    const catalog = cloudProviderCatalog(cloudPresets, query);
    const llamaURL = localPresets.find((p) => p.id === "llamacpp")?.base_url;
    const sharedPort = Boolean(
      llamaURL?.includes(":8080/") &&
      localPresets.some((p) => p.id === "localai" && p.base_url === llamaURL),
    );

    function grid(presets: ProviderPresetRecord[]) {
      if (!presets.length) return null;
      return (
        <div
          className="add-provider-picker-grid"
          data-kind={effectivePickTab}
          style={{ display: "grid" }}
        >
          {presets.map((item) => (
            <PresetButton
              key={item.id}
              id={`${fieldIDPrefix}-pick-${item.id}`}
              preset={item}
              discovery={
                cloud ? undefined : localDiscovery.find((result) => result.preset_id === item.id)
              }
              sharedEndpoint={sharedPort && (item.id === "llamacpp" || item.id === "localai")}
              onClick={() => pickPreset(item)}
            />
          ))}
        </div>
      );
    }

    return (
      <div
        className="add-provider-pick-step"
        style={{ display: "flex", flexDirection: "column", gap: 16 }}
      >
        <div
          className="add-provider-tabs"
          style={{
            display: "flex",
            gap: 4,
            borderBottom: "1px solid var(--border)",
            marginBottom: 4,
          }}
        >
          <TabButton
            id="cloud"
            label="Cloud"
            active={effectivePickTab === "cloud"}
            onClick={() => setPickTab("cloud")}
          />
          {localProvidersAllowed && (
            <TabButton
              id="local"
              label="Local"
              active={effectivePickTab === "local"}
              onClick={() => setPickTab("local")}
            />
          )}
          {localProvidersAllowed && effectivePickTab === "local" && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void refreshLocalDiscovery()}
              disabled={localDiscoveryLoading}
              style={{ marginLeft: "auto", padding: "6px 8px", color: "var(--t2)" }}
            >
              {localDiscoveryLoading ? "Checking..." : "Check local"}
            </button>
          )}
        </div>
        {cloud ? (
          <>
            <input
              type="search"
              className="input"
              aria-label="Search providers"
              placeholder="Search providers, e.g. Claude or Kimi"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {grid(catalog.featured)}
            {query.trim() && catalog.featured.length === 0 && (
              <div role="status" className="add-provider-hint">
                No matching providers. Try a different name or add a custom endpoint.
              </div>
            )}
            {catalog.groups.length > 0 && (
              <div>
                {catalog.groups.map((group, index) => {
                  const panelID = `${fieldIDPrefix}-group-${index}`;
                  const visible = expanded === group.name;
                  return (
                    <div className="add-provider-group" key={group.name}>
                      <button
                        type="button"
                        className="btn btn-ghost add-provider-disclosure"
                        aria-expanded={visible}
                        aria-controls={panelID}
                        onClick={() => setExpanded(visible ? "" : group.name)}
                      >
                        <Icon d={visible ? Icons.chevD : Icons.chevR} size={12} />
                        <span>{group.name}</span>
                        <span className="add-provider-group-count">{group.presets.length}</span>
                      </button>
                      <div hidden={!visible} id={panelID}>
                        {visible && grid(group.presets)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <>
            {grid(localPresets)}
            <div className="add-provider-hint" role="status">
              {localDiscoveryError ||
                (sharedPort
                  ? "llama.cpp and LocalAI share port 8080. A response confirms the endpoint, not which app is running. Choose the app you started."
                  : "Checks command availability and probes each unique local endpoint once.")}
            </div>
          </>
        )}
        <button
          id={`${fieldIDPrefix}-pick-custom`}
          type="button"
          className="btn btn-ghost add-provider-picker-card add-provider-custom"
          onClick={() => pickCustom(effectivePickTab)}
        >
          <Icon d={Icons.edit} size={14} />
          <span>Custom</span>
          <span className="add-provider-hint">OpenAI-compatible endpoint</span>
        </button>
      </div>
    );
  }

  function renderFormStep() {
    const workspaceRequired = preset?.id === "alibaba";
    const showURL = form.kind === "local" || !preset || workspaceRequired;
    const invalidWorkspace = workspaceRequired && !isAlibabaWorkspaceURL(form.base_url);
    const workspaceDocs = preset?.docs_url?.startsWith("https://www.alibabacloud.com/help/")
      ? preset.docs_url
      : alibabaDocsURL;
    const showAPIKey = form.kind === "cloud";
    const missingAPIKey = showAPIKey && !form.api_key.trim();
    const whitespaceOnlyKey = missingAPIKey && form.api_key.length > 0;
    const currentBaseURL = resolvedBaseURL(
      preset?.id ?? "",
      preset
        ? {
            id: preset.id,
            name: preset.name,
            kind: preset.kind,
            protocol: preset.protocol,
            base_url: preset.base_url,
            credential_configured: false,
          }
        : undefined,
      providerPresets,
    );
    const effectiveBaseURL = (showURL ? form.base_url.trim() : currentBaseURL).trim();
    const baseURLTakenBy = effectiveBaseURL
      ? configuredProviders.find((p) => {
          const url = resolvedBaseURL(p.id, p, providerPresets);
          return url && url === effectiveBaseURL;
        })
      : undefined;
    const duplicateProvider = findDuplicateProviderID(
      configuredProviders,
      form.name,
      form.custom_name,
    );
    const duplicateMessage = duplicateProvider
      ? providerDuplicateMessage(duplicateProvider, form.name, form.custom_name, preset !== null)
      : "";
    const saveDisabled =
      loading ||
      invalidWorkspace ||
      missingAPIKey ||
      !form.name.trim() ||
      Boolean(baseURLTakenBy) ||
      Boolean(duplicateProvider);
    return (
      <div
        className="add-provider-form-step"
        style={{ display: "flex", flexDirection: "column", gap: 14 }}
      >
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            returnToCard.current = `${fieldIDPrefix}-pick-${preset?.id ?? "custom"}`;
            setStep("pick");
            setError("");
          }}
          disabled={loading}
          style={{
            alignSelf: "flex-start",
            padding: "2px 6px 2px 0",
            color: "var(--t2)",
            display: "flex",
            alignItems: "center",
            gap: 4,
          }}
        >
          <Icon d={Icons.chevL} size={11} />
          <span style={{ fontSize: 11 }}>All providers</span>
        </button>
        <div>
          <label
            className="kicker-lg"
            htmlFor={`${fieldIDPrefix}-name`}
            style={{ display: "block", marginBottom: 6 }}
          >
            Name
          </label>
          <input
            id={`${fieldIDPrefix}-name`}
            className="input"
            type="text"
            value={form.name}
            ref={nameInputRef}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            placeholder="My Provider"
            readOnly={preset !== null}
            disabled={preset !== null}
            title={
              preset !== null
                ? "Preset names are fixed — use Custom name below to disambiguate two instances of the same preset"
                : undefined
            }
          />
        </div>
        {showURL && (
          <div>
            <label
              className="kicker-lg"
              htmlFor={`${fieldIDPrefix}-endpoint`}
              style={{ display: "block", marginBottom: 6 }}
            >
              Endpoint URL
            </label>
            <input
              id={`${fieldIDPrefix}-endpoint`}
              className="input"
              type="text"
              value={form.base_url}
              ref={urlInputRef}
              onChange={(e) => setForm((f) => ({ ...f, base_url: e.target.value }))}
              placeholder={
                workspaceRequired
                  ? "https://<workspace>.<region>.maas.aliyuncs.com/compatible-mode/v1"
                  : currentBaseURL || "http://localhost:11434/v1"
              }
              required={workspaceRequired}
              aria-invalid={Boolean(invalidWorkspace && form.base_url)}
              aria-describedby={workspaceRequired ? `${fieldIDPrefix}-workspace-hint` : undefined}
              style={{ fontFamily: "var(--font-mono)" }}
            />
            {workspaceRequired && (
              <div className="add-provider-hint" id={`${fieldIDPrefix}-workspace-hint`}>
                Copy the HTTPS endpoint for your workspace and region from{" "}
                <a
                  href={workspaceDocs}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => {
                    if (!isTauriRuntime()) return;
                    event.preventDefault();
                    void openDesktopExternalURL(workspaceDocs).catch(() =>
                      setError("Could not open Alibaba Cloud documentation."),
                    );
                  }}
                >
                  Alibaba Cloud Model Studio
                </a>
                .
                {invalidWorkspace && form.base_url && (
                  <div role="status">
                    Use
                    https://&lt;workspace&gt;.&lt;region&gt;.maas.aliyuncs.com/compatible-mode/v1
                  </div>
                )}
              </div>
            )}
            {baseURLTakenBy && (
              <div
                role="status"
                style={{ marginTop: 6, fontSize: 11, color: "var(--amber)", lineHeight: 1.4 }}
              >
                Endpoint already used by{" "}
                <span style={{ fontFamily: "var(--font-mono)" }}>
                  {baseURLTakenBy.name || baseURLTakenBy.id}
                </span>
                . Choose another URL to continue.
              </div>
            )}
          </div>
        )}
        {!showURL && baseURLTakenBy && (
          <div role="status" style={{ fontSize: 11, color: "var(--amber)", lineHeight: 1.4 }}>
            Endpoint <span style={{ fontFamily: "var(--font-mono)" }}>{effectiveBaseURL}</span> is
            already used by{" "}
            <span style={{ fontFamily: "var(--font-mono)" }}>
              {baseURLTakenBy.name || baseURLTakenBy.id}
            </span>
            . Choose another provider entry or remove the existing one first.
          </div>
        )}
        {preset?.id === "fireworks" && (
          <div>
            <label
              className="kicker-lg"
              htmlFor={`${fieldIDPrefix}-account-id`}
              style={{ display: "block", marginBottom: 6 }}
            >
              Fireworks account ID
            </label>
            <input
              id={`${fieldIDPrefix}-account-id`}
              className="input"
              type="text"
              value={form.account_id}
              onChange={(e) => setForm((f) => ({ ...f, account_id: e.target.value }))}
              placeholder="fireworks"
              style={{ fontFamily: "var(--font-mono)" }}
            />
            <div style={{ marginTop: 6, fontSize: 11, color: "var(--t3)", lineHeight: 1.4 }}>
              Keep <span style={{ fontFamily: "var(--font-mono)" }}>fireworks</span> for the public
              catalog, or use your Fireworks account ID for private and fine-tuned models.
            </div>
          </div>
        )}
        {showAPIKey && (
          <div>
            <label
              className="kicker-lg"
              htmlFor={`${fieldIDPrefix}-api-key`}
              style={{ display: "block", marginBottom: 6 }}
            >
              API Key{" "}
              <span
                aria-hidden="true"
                style={{ color: "var(--t2)", fontWeight: 400, textTransform: "none" }}
              >
                required
              </span>
            </label>
            <input
              id={`${fieldIDPrefix}-api-key`}
              className="input"
              type="password"
              name="hecate-provider-api-key"
              autoComplete="new-password"
              autoCorrect="off"
              spellCheck={false}
              data-1p-ignore="true"
              data-lpignore="true"
              data-form-type="other"
              value={form.api_key}
              ref={apiKeyInputRef}
              onChange={(e) => setForm((f) => ({ ...f, api_key: e.target.value }))}
              placeholder="Paste your API key"
              required
              aria-invalid={whitespaceOnlyKey}
              aria-describedby={whitespaceOnlyKey ? `${fieldIDPrefix}-key-error` : undefined}
              style={{ fontFamily: "var(--font-mono)", letterSpacing: "0.1em" }}
            />
            {whitespaceOnlyKey && (
              <div id={`${fieldIDPrefix}-key-error`} className="add-provider-hint" role="status">
                The API key contains only spaces. Paste the key again.
              </div>
            )}
          </div>
        )}
        <div>
          <label
            className="kicker-lg"
            htmlFor={`${fieldIDPrefix}-custom-name`}
            style={{ display: "block", marginBottom: 6 }}
          >
            Custom name{" "}
            <span style={{ color: "var(--t3)", fontWeight: 400, textTransform: "none" }}>
              optional
            </span>
          </label>
          <input
            id={`${fieldIDPrefix}-custom-name`}
            className="input"
            type="text"
            value={form.custom_name}
            onChange={(e) => setForm((f) => ({ ...f, custom_name: e.target.value }))}
            placeholder="e.g. Prod, Dev, Staging"
            aria-invalid={Boolean(duplicateProvider)}
          />
          {duplicateMessage && (
            <div
              role="status"
              style={{ marginTop: 6, fontSize: 11, color: "var(--amber)", lineHeight: 1.4 }}
            >
              {duplicateMessage}
            </div>
          )}
        </div>
        {error && <InlineError message={error} />}
        <button
          className="btn btn-primary btn-sm"
          style={{ justifyContent: "center", marginTop: 4 }}
          disabled={saveDisabled}
          onClick={() => void submitAdd()}
        >
          {loading ? "Adding..." : "Add provider"}
        </button>
      </div>
    );
  }

  const firstInput =
    preset === null
      ? nameInputRef
      : form.kind === "local" || preset.id === "alibaba"
        ? urlInputRef
        : apiKeyInputRef;

  return (
    <Modal
      title={step === "pick" ? "Add provider" : preset ? preset.name : "Custom provider"}
      initialFocusRef={step === "form" ? firstInput : undefined}
      onClose={close}
      footer={null}
      width={680}
    >
      <div className="add-provider-content">
        {step === "pick" ? renderPickStep() : renderFormStep()}
      </div>
    </Modal>
  );
}

function emptyAddForm(kind: "cloud" | "local"): AddFormState {
  return {
    name: "Custom",
    custom_name: "",
    account_id: "",
    base_url: "",
    api_key: "",
    kind,
    protocol: "openai",
  };
}

function providerSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function providerIDFor(name: string, customName: string): string {
  const idSource = [name.trim(), customName.trim()].filter(Boolean).join(" ");
  return providerSlug(idSource);
}

function findDuplicateProviderID(
  providers: Array<{ id: string; name: string; custom_name?: string }>,
  name: string,
  customName: string,
) {
  const id = providerIDFor(name, customName);
  if (!id) return undefined;
  return providers.find((provider) => provider.id === id);
}

function providerDisplayName(provider: { id: string; name: string; custom_name?: string }): string {
  return provider.custom_name
    ? `${provider.name} (${provider.custom_name})`
    : provider.name || provider.id;
}

function providerDuplicateMessage(
  provider: { id: string; name: string; custom_name?: string },
  name: string,
  customName: string,
  isPreset: boolean,
): string {
  const displayName = providerDisplayName(provider);
  if (customName.trim()) {
    return `Custom name is already used by ${displayName}. Choose another custom name to continue.`;
  }
  if (isPreset) {
    return `${name.trim()} is already configured. Add a custom name, like Dev or Local, to create another instance.`;
  }
  return `A provider named ${displayName} already exists. Add a custom name to create another instance.`;
}

function PresetButton({
  id,
  preset,
  discovery,
  sharedEndpoint,
  onClick,
}: {
  id: string;
  preset: ProviderPresetRecord;
  discovery?: LocalProviderDiscoveryRecord;
  sharedEndpoint: boolean;
  onClick: () => void;
}) {
  const status = localDiscoveryStatus(discovery, sharedEndpoint);
  return (
    <button
      type="button"
      id={id}
      className="btn btn-ghost add-provider-picker-card"
      title={preset.description}
      onClick={onClick}
    >
      <BrandAvatar brand={preset.id} fallback={preset.name} size={22} />
      <span className="add-provider-preset-heading">
        <span>{preset.name}</span>
        {status && (
          <span
            title={status.title}
            style={{
              fontSize: 11,
              color: status.color,
            }}
          >
            {status.label}
          </span>
        )}
      </span>
    </button>
  );
}

function TabButton({
  id: _id,
  label,
  active,
  onClick,
}: {
  id: "cloud" | "local";
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      onClick={onClick}
      aria-pressed={active}
      style={{
        padding: "6px 12px",
        borderRadius: 0,
        borderBottom: `2px solid ${active ? "var(--teal)" : "transparent"}`,
        color: active ? "var(--t0)" : "var(--t2)",
        fontWeight: active ? 500 : 400,
      }}
    >
      {label}
    </button>
  );
}

function localDiscoveryStatus(
  item: LocalProviderDiscoveryRecord | undefined,
  sharedEndpoint: boolean,
): {
  label: string;
  title: string;
  color: string;
} | null {
  if (!item) return null;
  if (item.http_available) {
    const models = item.model_count
      ? ` · ${item.model_count} model${item.model_count === 1 ? "" : "s"}`
      : "";
    return {
      label: sharedEndpoint ? "Responding" : "Running",
      title: `HTTP probe passed at ${item.probe_url}${models}`,
      color: "var(--green)",
    };
  }
  if (item.command_available) {
    return {
      label: "Installed",
      title: `${item.command || "Command"} found${item.command_path ? ` at ${item.command_path}` : ""}; local HTTP endpoint is not running`,
      color: "var(--amber)",
    };
  }
  return {
    label: "Not detected",
    title:
      item.error || `No ${item.command || "provider"} command on PATH and no local HTTP response`,
    color: "var(--t3)",
  };
}
