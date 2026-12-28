import { type CSSProperties, type Ref, useId, useState } from "react";
import "./TeammateStart.css";

import { type ChatSetupRepairState } from "../../lib/chat-setup-readiness";
import {
  externalAgentLoginCommand,
  externalAgentSetupHint,
  externalAgentSignInHint,
  isExternalAgentChoice,
} from "../../lib/external-agent-readiness";
import type { SelectedModelIssue } from "../../lib/provider-issues";
import type { AgentAdapterHealthRecord, AgentAdapterRecord } from "../../types/agent-adapter";
import type { LocalProviderDiscoveryRecord, ProviderPresetRecord } from "../../types/provider";
import { AgentSetupDocsLink } from "../shared/AgentSetupDocsLink";
import { BrandAvatar, Icon, Icons, InlineError } from "../shared/ui";

import { chatAgentOptionStatus } from "./ChatAgentControls";
import { SelectedModelReadinessNotice, repairActionIcon } from "./ChatComposer";

type FirstConnectionActions = {
  headingRef: Ref<HTMLHeadingElement>;
  onAddProvider: (kind: "cloud" | "local") => void;
  onSelectAgent: (adapterID: string) => void;
  agentHealth: ReadonlyMap<string, AgentAdapterHealthRecord>;
  busy: boolean;
};

type Props = {
  newNative?: boolean;
  needsRoster?: boolean;
  isTeammate?: boolean;
  sharedWorkspace?: boolean;
  isProjectTeammate?: boolean;
  isHecateChat: boolean;
  isExternalAgentChat: boolean;
  externalAgentSessionPrepared: boolean;
  isRemoteRuntime: boolean;
  setupRepair: ChatSetupRepairState | null;
  modelRouteUnavailable: boolean;
  selectedModelIssue: SelectedModelIssue | null;
  modelMutationDisabled?: boolean;
  agentDiscoveryFailed?: boolean;
  agentRouteUnavailable: boolean;
  needsFirstConnection: boolean;
  firstConnection?: FirstConnectionActions;
  codingSetup?: {
    name: string;
    folder: string;
    onBack?: () => void;
  };
  modelSetup?: {
    providerID: string;
    localApp?: string;
    onRefresh: () => Promise<void>;
  };
  agentAdapters: AgentAdapterRecord[];
  selectedAgent?: AgentAdapterRecord;
  selectedAgentUnavailable: boolean;
  hasConfiguredProviders: boolean;
  providerPresets: ProviderPresetRecord[];
  quickLocalProviders: LocalProviderDiscoveryRecord[];
  quickLocalLoading: boolean;
  quickLocalError: string;
  quickAddingProviders: boolean;
  onOpenProviders: () => void;
  onUseSuggestedModel: (model: string) => void;
  onChooseWorkspace: () => void;
  onOpenProject: () => void;
  onOpenAgentSetup: (adapterID?: string) => void;
  onQuickAddLocalProvider: (provider: LocalProviderDiscoveryRecord) => void;
  onRefreshQuickLocalProviders: () => void;
};

export function ChatEmptyState({
  newNative,
  needsRoster,
  isTeammate,
  sharedWorkspace,
  isProjectTeammate,
  isHecateChat,
  isExternalAgentChat,
  externalAgentSessionPrepared,
  isRemoteRuntime,
  setupRepair,
  modelRouteUnavailable,
  selectedModelIssue,
  modelMutationDisabled = false,
  agentDiscoveryFailed,
  agentRouteUnavailable,
  needsFirstConnection,
  firstConnection,
  codingSetup,
  modelSetup,
  agentAdapters,
  selectedAgent,
  selectedAgentUnavailable,
  hasConfiguredProviders,
  providerPresets,
  quickLocalProviders,
  quickLocalLoading,
  quickLocalError,
  quickAddingProviders,
  onOpenProviders,
  onUseSuggestedModel,
  onChooseWorkspace,
  onOpenProject,
  onOpenAgentSetup,
  onQuickAddLocalProvider,
  onRefreshQuickLocalProviders,
}: Props) {
  const providerSetup =
    isHecateChat &&
    modelRouteUnavailable &&
    !hasConfiguredProviders &&
    (isRemoteRuntime ? (
      <HostedRuntimeProviderSetup agents={agentAdapters} />
    ) : (
      <QuickLocalProviderAdd
        discoveries={quickLocalProviders}
        error={quickLocalError}
        loading={quickLocalLoading}
        presets={providerPresets}
        adding={quickAddingProviders || Boolean(firstConnection?.busy)}
        onAdd={onQuickAddLocalProvider}
        onRefresh={onRefreshQuickLocalProviders}
      />
    ));
  if (firstConnection) {
    return (
      <FirstConnection
        agents={agentAdapters}
        discoveryFailed={agentDiscoveryFailed}
        actions={firstConnection}
        remote={isRemoteRuntime}
        onReview={onOpenAgentSetup}
        onOpenProviders={onOpenProviders}
        localSetup={providerSetup}
        localNames={quickLocalProviders.map((item) => item.name)}
      />
    );
  }
  if (codingSetup && (!setupRepair || setupRepair.kind === "workspace_required")) {
    const { name, folder, onBack } = codingSetup;
    return (
      <section className="teammate-start hecate-greeting" aria-label="Coding agent setup">
        <BrandAvatar brand="hecate" boxed={false} size={56} />
        <h1 className="teammate-start-title">
          {folder ? "What should we work on?" : "Choose a folder"}
        </h1>
        <p>Powered by {name}</p>
        {folder ? (
          <div className="setup-folder">
            <span>{folder}</span>
            {onBack && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={onChooseWorkspace}>
                Change folder
              </button>
            )}
          </div>
        ) : (
          <>
            <p>{name} can read and edit files in the folder you choose.</p>
            <button type="button" className="btn btn-primary" onClick={onChooseWorkspace}>
              <Icon d={Icons.folder} size={16} /> Choose folder
            </button>
          </>
        )}
        {onBack && (
          <button
            className="btn btn-ghost btn-sm teammate-connections"
            type="button"
            onClick={onBack}
          >
            <Icon d={Icons.chevL} size={12} /> Change setup
          </button>
        )}
      </section>
    );
  }
  if (modelSetup) {
    return (
      <ModelSetup key={modelSetup.providerID} {...modelSetup} onOpenProviders={onOpenProviders} />
    );
  }
  const hecateModelUnavailable =
    isHecateChat && (modelRouteUnavailable || Boolean(selectedModelIssue));
  const readyTitle = isExternalAgentChat
    ? externalAgentSessionPrepared
      ? `${selectedAgent?.name || "Coding agent"} session ready`
      : `${selectedAgent?.name || "Coding agent"} found`
    : needsRoster
      ? "Choose a project teammate"
      : newNative
        ? "What should we work on?"
        : "Ready when you are";
  const readyDetail = isExternalAgentChat
    ? externalAgentSessionPrepared
      ? "Send a message to start work in this folder. You may need to sign in."
      : "Start a conversation in the selected folder. You may need to sign in on the first message."
    : needsRoster
      ? "Select New project teammate conversation in the sidebar and choose who starts."
      : newNative
        ? "Hecate starts in a fresh workspace with tools on."
        : sharedWorkspace
          ? "This conversation shares files with earlier work. Previous messages aren’t copied."
          : isProjectTeammate
            ? "Use @ to choose who replies next. Teammates share this conversation and its managed workspace."
            : isTeammate
              ? "This conversation starts with an empty managed workspace outside your projects."
              : "Ask a question, inspect the workspace, or describe the change you want to make.";
  const title = selectedAgentUnavailable
    ? `${selectedAgent?.name || "Selected agent"} is unavailable`
    : isExternalAgentChat && agentRouteUnavailable
      ? agentDiscoveryFailed
        ? "Couldn’t load coding agents"
        : "No available coding agent"
      : needsFirstConnection
        ? "Connect a model or agent"
        : selectedModelIssue
          ? selectedModelIssue.title
          : setupRepair
            ? setupRepair.title
            : hecateModelUnavailable
              ? "No routable model"
              : readyTitle;
  const detail = selectedAgentUnavailable
    ? `Hecate could not start ${selectedAgent?.name || "the selected agent"} because its CLI is not ready in this environment.`
    : isExternalAgentChat && agentRouteUnavailable
      ? agentDiscoveryFailed
        ? "Open Connections and refresh discovery to try again."
        : "Hecate did not find any supported coding-agent CLI in the known operator locations."
      : needsFirstConnection
        ? "Open Connections to add a model with tool support for your teammates or set up a coding agent."
        : selectedModelIssue
          ? selectedModelIssue.message
          : setupRepair
            ? setupRepair.message
            : hecateModelUnavailable
              ? "Add a provider with discovered models before sending through Hecate."
              : readyDetail;
  const emptyRepairAction = setupRepair;
  function runEmptyRepairAction() {
    if (!emptyRepairAction) return;
    switch (emptyRepairAction.action) {
      case "open_connections":
        onOpenProviders();
        return;
      case "use_suggested_model":
        if (emptyRepairAction.suggestedModel) onUseSuggestedModel(emptyRepairAction.suggestedModel);
        return;
      case "choose_workspace":
        onChooseWorkspace();
        return;
      case "open_project":
        onOpenProject();
        return;
      case "open_agent_setup":
        onOpenAgentSetup();
        return;
    }
  }

  return (
    <div className="teammate-intro">
      <div style={emptyStateHeaderStyle}>
        {newNative && !needsRoster && !setupRepair && (
          <BrandAvatar brand="hecate" boxed={false} size={56} />
        )}
        <h1 className="teammate-start-title">{title}</h1>
        <div style={emptyStateDetailStyle}>{detail}</div>
      </div>
      {!agentDiscoveryFailed && (agentRouteUnavailable || selectedAgentUnavailable) && (
        <AgentSetupHints adapters={agentAdapters} selectedID={selectedAgent?.id} />
      )}
      {isHecateChat && selectedModelIssue && (
        <SelectedModelReadinessNotice
          issue={selectedModelIssue}
          compact
          disabled={modelMutationDisabled}
          onUseSuggestedModel={onUseSuggestedModel}
        />
      )}
      {(emptyRepairAction ||
        modelRouteUnavailable ||
        selectedModelIssue ||
        agentRouteUnavailable) && (
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            gap: 8,
            marginTop: 14,
            flexWrap: "wrap",
          }}
        >
          {emptyRepairAction && (
            <button
              className="btn btn-primary btn-sm"
              disabled={modelMutationDisabled && emptyRepairAction.action === "use_suggested_model"}
              onClick={runEmptyRepairAction}
              type="button"
              style={{ display: "flex", alignItems: "center", gap: 4 }}
            >
              <Icon d={repairActionIcon(emptyRepairAction)} size={13} />{" "}
              {emptyRepairAction.actionLabel}
            </button>
          )}
          {!emptyRepairAction && (modelRouteUnavailable || selectedModelIssue) && isHecateChat && (
            <button
              className="btn btn-primary btn-sm"
              onClick={onOpenProviders}
              type="button"
              style={{ display: "flex", alignItems: "center", gap: 4 }}
            >
              <Icon d={Icons.connections} size={13} /> Open Connections
            </button>
          )}
        </div>
      )}
      {providerSetup}
    </div>
  );
}

function ModelSetup({
  localApp,
  onRefresh,
  onOpenProviders,
}: NonNullable<Props["modelSetup"]> & { onOpenProviders: () => void }) {
  const [status, setStatus] = useState<"idle" | "loading" | "empty" | "failed">("idle");
  const refreshing = status === "loading";
  async function refresh() {
    setStatus("loading");
    try {
      await onRefresh();
      setStatus("empty");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <div className="teammate-start hecate-greeting">
      <BrandAvatar brand="hecate" boxed={false} size={64} />
      <h1 className="teammate-start-title">
        {localApp ? `Load a model in ${localApp}` : "Hecate needs a model"}
      </h1>
      <p>
        {localApp
          ? `Start ${localApp} and load a model with tool support, then refresh here.`
          : "No models are available for this selection. Check your provider’s settings and model access, then refresh here."}
      </p>
      <button className="btn btn-primary" type="button" disabled={refreshing} onClick={refresh}>
        {refreshing ? "Refreshing…" : "Refresh models"}
      </button>
      <div role="status">
        {status === "empty" && <p>No models available yet. Check the provider in Connections.</p>}
        {status === "failed" && <p>Couldn’t refresh models. Check the connection and try again.</p>}
      </div>
      <button
        type="button"
        className="btn btn-ghost btn-sm teammate-connections"
        onClick={onOpenProviders}
      >
        Open Connections <Icon d={Icons.chevR} size={12} />
      </button>
    </div>
  );
}

function SetupChoice({
  label,
  detail,
  icon,
  disabled,
  expanded,
  onClick,
}: {
  label: string;
  detail: string;
  icon: string | string[];
  disabled: boolean;
  expanded?: boolean;
  onClick: () => void;
}) {
  const hint = useId();
  return (
    <button
      type="button"
      className="teammate-choice setup-choice"
      aria-label={label}
      aria-describedby={hint}
      aria-expanded={expanded}
      aria-haspopup={expanded === undefined ? "dialog" : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="setup-icon">
        <Icon d={icon} size={20} />
      </span>
      <span>
        <strong>{label}</strong>
        <small id={hint}>{detail}</small>
      </span>
      <Icon d={expanded ? Icons.chevD : Icons.chevR} size={16} />
    </button>
  );
}

function FirstConnection({
  discoveryFailed,
  agents,
  actions,
  remote,
  onReview,
  onOpenProviders,
  localSetup,
  localNames,
}: {
  agents: AgentAdapterRecord[];
  discoveryFailed?: boolean;
  actions: FirstConnectionActions;
  remote: boolean;
  onReview: (adapterID: string) => void;
  onOpenProviders: () => void;
  localSetup: React.ReactNode;
  localNames: string[];
}) {
  const [expanded, setExpanded] = useState<"agents" | "local" | null>(null);
  const detected = agents.filter(
    (agent) =>
      isExternalAgentChoice(agent) && (agent.available || agent.remote_credential_ok === false),
  );
  const agentHint = remote
    ? "Use an agent on your connected runtime."
    : detected.length
      ? `Use an app’s own sign-in · ${detected.length} detected`
      : "Set up an app with its own sign-in.";
  return (
    <section className="teammate-start" aria-label="Connection options">
      <div className="hecate-greeting">
        <BrandAvatar brand="hecate" boxed={false} size={64} />
        <h1 className="teammate-start-title" ref={actions.headingRef} tabIndex={-1}>
          Hi, I’m Hecate
        </h1>
        <p>Choose what powers Hecate.</p>
      </div>
      <div className="setup-path">
        <SetupChoice
          label="Coding agent"
          icon={Icons.terminal}
          detail={agentHint}
          expanded={expanded === "agents"}
          disabled={actions.busy}
          onClick={() => setExpanded(expanded === "agents" ? null : "agents")}
        />
        {expanded === "agents" && (
          <div className="setup-options">
            {detected.length ? (
              <>
                <p>Choose an app and a folder. No model provider needed.</p>
                <AgentChoices actions={actions} agents={detected} onReview={onReview} />
              </>
            ) : (
              <p>
                {discoveryFailed
                  ? "Couldn’t load coding agents. Open Connections and refresh discovery."
                  : remote
                    ? "No coding agents found on the connected runtime. Check Connections for setup help."
                    : "No coding agents found. Install a supported CLI, sign in, then refresh in Connections."}
              </p>
            )}
          </div>
        )}
      </div>
      <div className="setup-path">
        <SetupChoice
          label="Cloud model"
          icon={Icons.cloud}
          detail="OpenRouter, Fireworks AI and more · API key"
          disabled={actions.busy}
          onClick={() => actions.onAddProvider("cloud")}
        />
      </div>
      {remote ? (
        localSetup
      ) : (
        <div className="setup-path">
          <SetupChoice
            label="Local model"
            icon={Icons.computer}
            detail={
              localNames.length
                ? "Detected " + localNames.join(", ")
                : "Connect Ollama, LM Studio or a local server."
            }
            expanded={expanded === "local"}
            disabled={actions.busy}
            onClick={() => setExpanded(expanded === "local" ? null : "local")}
          />
          {expanded === "local" && (
            <div className="setup-options">
              {localSetup}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-haspopup="dialog"
                disabled={actions.busy}
                onClick={() => actions.onAddProvider("local")}
              >
                Browse local providers <Icon d={Icons.chevR} size={12} />
              </button>
            </div>
          )}
        </div>
      )}
      <button
        type="button"
        className="btn btn-ghost btn-sm teammate-connections"
        disabled={actions.busy}
        onClick={onOpenProviders}
      >
        Open Connections
        <Icon d={Icons.chevR} size={12} />
      </button>
    </section>
  );
}

function AgentChoices({
  agents,
  actions,
  onReview,
}: {
  agents: AgentAdapterRecord[];
  actions: FirstConnectionActions;
  onReview: (adapterID: string) => void;
}) {
  const id = useId();
  return agents.map((agent) => {
    const status = chatAgentOptionStatus(agent.id, agent, actions.agentHealth.get(agent.id));
    const name = agent.name || agent.id;
    const action = status.ready ? "Select" : "Review";
    return (
      <button
        key={agent.id}
        type="button"
        className="teammate-choice"
        disabled={actions.busy}
        title={status.title}
        aria-describedby={id + agent.id}
        aria-label={action + " " + name}
        onClick={() => (status.ready ? actions.onSelectAgent(agent.id) : onReview(agent.id))}
      >
        <BrandAvatar brand={agent.id} fallback={name} size={32} />
        <span id={id + agent.id}>
          <strong>{name}</strong>
          {agent.remote_credential_ok === false ? (
            <small>Credential required</small>
          ) : agent.executable_trust?.state === "changed" ? (
            <small style={{ color: "var(--amber)" }}>App changed</small>
          ) : null}
        </span>
        <span className="teammate-choice-action">
          {action}
          <Icon d={Icons.chevR} size={12} />
        </span>
      </button>
    );
  });
}

function AgentSetupHints({
  adapters,
  selectedID,
}: {
  adapters: AgentAdapterRecord[];
  selectedID?: string;
}) {
  const ordered = adapters
    .filter((adapter) => adapter.id === selectedID || isExternalAgentChoice(adapter))
    .sort((a, b) => {
      if (a.id === selectedID) return -1;
      if (b.id === selectedID) return 1;
      if (a.available !== b.available) return a.available ? 1 : -1;
      return a.name.localeCompare(b.name);
    });

  if (ordered.length === 0) {
    return (
      <div
        style={{
          margin: "14px auto 0",
          maxWidth: 520,
          borderTop: "1px solid var(--border)",
          paddingTop: 12,
          fontSize: 12,
          color: "var(--t2)",
          lineHeight: 1.5,
        }}
      >
        No coding agents are registered by this Hecate build.
      </div>
    );
  }

  return (
    <div
      style={{
        margin: "16px auto 0",
        maxWidth: 620,
        textAlign: "left",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius)",
        background: "var(--bg2)",
        overflow: "hidden",
      }}
    >
      {ordered.map((adapter, index) => {
        const hint = agentSetupHint(adapter);
        return (
          <div
            key={adapter.id}
            style={{
              padding: "10px 12px",
              borderTop: index === 0 ? 0 : "1px solid var(--border)",
              display: "grid",
              gridTemplateColumns: "minmax(120px, 0.7fr) minmax(0, 1.3fr)",
              gap: 10,
              alignItems: "start",
            }}
          >
            <ExternalAgentSetupSummary adapter={adapter} hint={hint} />
          </div>
        );
      })}
    </div>
  );
}

function ExternalAgentSetupSummary({
  adapter,
  hint,
}: {
  adapter: AgentAdapterRecord;
  hint: ReturnType<typeof agentSetupHint>;
}) {
  return (
    <>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span
            style={{
              color: adapter.available ? "var(--teal)" : "var(--red)",
              display: "inline-flex",
              flexShrink: 0,
            }}
          >
            <Icon d={adapter.available ? Icons.check : Icons.x} size={11} />
          </span>
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "var(--t1)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {adapter.name}
          </span>
        </div>
        <div
          style={{
            marginTop: 3,
            fontFamily: "var(--font-mono)",
            fontSize: 10,
            color: "var(--t3)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {hint.label}
        </div>
      </div>
      <div style={{ minWidth: 0, fontSize: 11, color: "var(--t2)", lineHeight: 1.45 }}>
        <div style={{ color: adapter.available ? "var(--teal)" : "var(--t1)" }}>
          {adapter.available ? agentFoundLabel(adapter) : hint.action}
        </div>
        {!adapter.available && hint.commands.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 7 }}>
            {hint.commands.map((command) => (
              <CopyCommandLink
                key={command.command}
                command={command.command}
                label={command.label}
              />
            ))}
          </div>
        )}
        {!adapter.available && adapter.error && (
          <div
            style={{
              marginTop: 6,
              fontFamily: "var(--font-mono)",
              fontSize: 10,
              color: "var(--t3)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {adapter.error}
          </div>
        )}
        {hint.note && <div style={{ marginTop: 5, color: "var(--t3)" }}>{hint.note}</div>}
        <AgentSetupDocsLink adapter={adapter} />
      </div>
    </>
  );
}

function CopyCommandLink({ command, label }: { command: string; label?: string }) {
  async function copyCommand() {
    try {
      await navigator.clipboard?.writeText(command);
    } catch {
      // Clipboard access can be unavailable in tests or locked-down webviews.
    }
  }
  return (
    <button
      type="button"
      onClick={() => void copyCommand()}
      title={`Copy ${command}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        border: 0,
        background: "transparent",
        color: "var(--teal)",
        padding: 0,
        cursor: "pointer",
        fontFamily: "var(--font-mono)",
        fontSize: 11,
      }}
    >
      <span>{label || command}</span>
      <Icon d={Icons.copy} size={11} />
    </button>
  );
}

function agentSetupHint(adapter: AgentAdapterRecord): {
  label: string;
  action: string;
  commands: Array<{ label: string; command: string }>;
  note?: string;
} {
  switch (adapter.id) {
    case "gemini_cli":
      return {
        label: adapter.name,
        action: externalAgentSetupHint(adapter),
        commands: [{ label: "Auth", command: externalAgentLoginCommand(adapter.id) }],
        note: externalAgentSignInHint(adapter),
      };
    case "codex":
      return {
        label: "Codex",
        action: "Install Codex CLI, then sign in with Codex.",
        commands: [{ label: "Auth", command: "codex login" }],
        note: "The ACP adapter is built into Hecate; install the provider CLI from its official instructions. Hecate also recognizes the installed macOS app bundle and uses local CLI auth without storing provider tokens.",
      };
    case "claude_code":
      return {
        label: "Claude Code",
        action: "Install Claude Code, then sign in with Claude Code.",
        commands: [{ label: "Auth", command: "claude /login" }],
        note: "The ACP adapter is built into Hecate; install Claude Code from its official instructions. Windows requires the native CLI build. Hecate uses Claude Code's local auth and does not store Claude tokens.",
      };
    case "cursor_agent":
      return {
        label: "Cursor Agent (legacy)",
        action: "For new chats, set up Grok Build.",
        commands: [{ label: "Auth", command: "cursor-agent login" }],
        note: "Existing Cursor Agent chats use the legacy CLI and keep their own sign-in and app approval.",
      };
    case "grok_build":
      return {
        label: "Grok Build",
        action: "Install the Grok Build CLI, then sign in with Grok.",
        commands: [{ label: "Auth", command: "grok login" }],
        note: "Hecate does not install Grok Build. Use xAI's CLI installation instructions; headless environments can set XAI_API_KEY instead of using browser sign-in.",
      };
    default:
      return {
        label: adapter.command || adapter.id,
        action:
          "Install the local agent command, then start a chat and send a message to verify its ACP connection.",
        commands: adapter.command
          ? [{ label: "Check", command: `${adapter.command} --version` }]
          : [],
      };
  }
}

function agentFoundLabel(adapter: AgentAdapterRecord): string {
  if (adapter.auth_status === "unauthenticated" || adapter.auth_status === "billing") {
    return adapter.auth_error || `Auth status: ${adapter.auth_status}`;
  }
  if (adapter.agent_version) return `Available · agent ${adapter.agent_version}`;
  if (adapter.adapter_version) return `Available · adapter ${adapter.adapter_version}`;
  return "Available";
}

function HostedRuntimeProviderSetup({ agents }: { agents: AgentAdapterRecord[] }) {
  const personalLogin = agents.some(
    (agent) => agent.remote_credential_ok && agent.remote_credential_mode === "local_login",
  );
  return (
    <p style={emptyStateDetailStyle}>
      <strong>Hosted runtime</strong>
      <br />
      {personalLogin
        ? "Use this Mac's configured CLI sign-ins. Credentials stay on the Mac."
        : "Add an API-key provider or agent credential in Connections. Local model discovery is off."}
    </p>
  );
}

function QuickLocalProviderAdd({
  discoveries,
  error,
  loading,
  presets,
  adding,
  onAdd,
  onRefresh,
}: {
  discoveries: LocalProviderDiscoveryRecord[];
  error: string;
  loading: boolean;
  presets: ProviderPresetRecord[];
  adding: boolean;
  onAdd: (provider: LocalProviderDiscoveryRecord) => void;
  onRefresh: () => void;
}) {
  const id = useId();
  const candidates = discoveries.filter((discovery) => discovery.preset_id != null);
  const shared = (item: LocalProviderDiscoveryRecord) =>
    Boolean(item.base_url) &&
    candidates.some((other) => other !== item && other.base_url === item.base_url);
  if (!loading && !error && !candidates.length) return null;
  return (
    <section aria-label="Local models">
      <div className="teammate-choice-caption">
        Detected locally
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={loading || adding}
          onClick={onRefresh}
        >
          {loading ? "Checking…" : "Check again"}
        </button>
      </div>
      {error && <InlineError message={error} />}
      {candidates.some(shared) && (
        <p style={{ fontSize: 12, color: "var(--amber)" }}>
          Several apps share an endpoint. Only add the app you started.
        </p>
      )}
      {candidates.map((item) => {
        const preset = presets.find((p) => p.id === item.preset_id);
        const name = preset?.name || item.name;
        const status = !item.http_available ? "Installed" : shared(item) ? "Responding" : "Running";
        const endpoint = item.base_url || preset?.base_url;
        const needsModel =
          item.http_available && !shared(item) && !item.model_count && !item.models?.length;
        return (
          <button
            key={item.preset_id}
            type="button"
            className="teammate-choice"
            aria-label={"Add " + name}
            aria-describedby={id + item.preset_id}
            disabled={adding || loading}
            onClick={() => onAdd(item)}
          >
            <BrandAvatar brand={item.preset_id || name} fallback={name} size={32} />
            <span>
              <strong>{name}</strong>
              <small id={id + item.preset_id}>
                <span>{status}</span>
                {needsModel && " · No models reported"}
                {endpoint && " · " + endpoint}
              </small>
            </span>
            <span className="teammate-choice-action">
              <Icon d={Icons.plus} size={14} /> Add
            </span>
          </button>
        );
      })}
    </section>
  );
}

const emptyStateHeaderStyle: CSSProperties = {
  margin: "0 auto",
  maxWidth: 620,
  textAlign: "center",
};

const emptyStateDetailStyle: CSSProperties = {
  color: "var(--t2)",
  fontSize: 13,
  lineHeight: 1.5,
  margin: "8px auto 0",
  maxWidth: 520,
  textAlign: "center",
};
