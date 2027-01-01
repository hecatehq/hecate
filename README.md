<h1 align="center">
  <img src="docs/assets/brand/hecate-lockup-horizontal-dark-2x.png" alt="Hecate" width="420">
</h1>

<p align="center">
  <strong>An open-source, local-first AI assistant for project work.</strong>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="https://github.com/hecatehq/hecate/releases">Releases</a> ·
  <a href="LICENSE">MIT license</a>
</p>

Ask Hecate to update a guide, investigate a failing test or draft a release
checklist. Use an installed coding agent, a cloud model or a local model.
You can review requests for approval, inspect file changes and pick up the
same conversation tomorrow.

![Hecate, Athena and Hermes in the sidebar, with Hecate’s release checklist and the Git diff for RELEASE.md](docs/screenshots/chat-workspace-diff.png)

<a id="what-hecate-is"></a>

## Quick start

[Install the desktop app](#desktop-app), [run from source](#from-source)
or [use Docker](#docker). Open **Teammates**. Hecate is ready to set up
under **No project**. You can start on your own and add teammates later.

> This guide follows the development version. [Published builds](https://github.com/hecatehq/hecate/releases)
> may have different screens. Hecate is pre-1.0. Read the
> [known limitations](docs/operator/known-limitations.md) before relying on it.

<a id="use-the-console"></a>

### Choose what powers Hecate

![The welcome screen offers Coding agent, Cloud model and Local model](docs/screenshots/chat-empty.png)

- **Coding agent** uses an installed app’s own sign-in and billing. Hecate
  supports Claude Code, Codex, Grok Build, Gemini CLI, DeepSeek Harness
  and Mistral Vibe. If you see **Review**, verify the app in **Connections**
  and approve it if you trust it. Back in **Teammates**, choose **Select**
  and pick a folder the agent can read and edit. No separate model is needed.
- **Cloud model** lets you choose a provider such as OpenRouter, Fireworks AI
  or Meta Muse. Enter your API key and select a model that supports tools.
  The provider receives the content you send.
- **Local model** shows detected servers such as Ollama and LM Studio.
  Pick one or choose **Browse local providers**. If the server has no models,
  load one with tool support in the app, then choose **Refresh models**.

With either model option, Hecate manages a workspace for you. Open
**Connections** later to change [providers](docs/operator/providers.md)
or review [coding agents](docs/runtime/external-agents.md). Discovery checks
the machine running Hecate. An agent installed on your laptop won't
automatically appear inside a container or on a remote server.

### Try a first message

> Draft a release checklist in RELEASE.md. Separate the checks I can run
> locally from the ones that need a reviewer.

1. **Check the workspace.** For a coding agent, use a folder you trust it
   to edit. For a model, review **Work policy** before starting.
2. **Review requests.** When **Inbox** says **Waiting for you**, select
   a request to open the exact task action or coding agent permission.
   Check the command or file path before allowing it. Native tasks follow
   Hecate’s policy. Coding agents run outside Hecate’s task sandbox and can
   act without sending an approval request.
3. **Inspect the result.** Open **Workspace changes → Files** to find
   `RELEASE.md`. In a Git workspace, **Review** shows available previews
   and diffs. Ask Hecate to show you the checklist or revise a step.
4. **Resume.** Reopen a coding agent conversation from history. If you
   chose a cloud or local model, select **Hecate** in the sidebar.
   Use **…** beside a name for earlier conversations or to start a new one.
   Search finds both teammates and conversations.

<details>
<summary>See an approval request</summary>

![A coding agent asking to edit RELEASE.md](docs/screenshots/chat-agent-approval.png)

![Allow or deny the requested edit and review its scope](docs/screenshots/chat-agent-approval-modal.png)

Close the permission dialog to decide later. **Cancel approval** ends the
request. If you close the browser while a coding agent is working, it keeps running
on the host. Use **Stop** to interrupt it. Quitting the desktop app shuts down
its local runtime.

</details>

### Bring in a teammate

You can keep working with Hecate alone. To add a specialist, open
**Teammates → No project** and choose **New teammate** beside search.
Describe the job, give your teammate a name and confirm the model.

> Compare release notes with merged changes and flag anything missing.

[Named teammates](docs/runtime/chat-sessions.md#create-a-teammate-from-instructions)
use a cloud or local model with tool support. Creating one from instructions
saves a read-only work policy that requires approval for tool calls.
You can also use a saved profile or set one up later.

<p>
  <img src="docs/screenshots/teammate-list.png" width="245" alt="Hecate and two teammates above recent conversations on a phone">
  <img src="docs/screenshots/teammate-create.png" width="245" alt="Creating a release reviewer with instructions, a local model and read-only permissions">
</p>

In a personal conversation, a teammate can
[use Slack, Gmail or Google Calendar](docs/operator/connected-apps.md).
Add its account in **App access**. You decide whether it can read, send
or create events. Every outgoing action and every read of your own account
needs your approval.

For shared work, add teammates to
a [project roster](docs/operator/projects.md#teammates-and-project-rosters).
Choose a member when starting a project conversation. You can then
[delegate a turn](docs/runtime/chat-sessions.md#delegating-a-project-turn),
[set a background goal](docs/runtime/chat-sessions.md#background-goals)
or follow a run in **Tasks**.

For a second opinion, choose **Message teammate** on a completed project
run. Check the excerpt, select **Request a one-time review**, and set the
model and cost ceiling. Follow the [review](docs/operator/projects.md#one-time-reviews)
in **Inbox**. Sending a message alone never starts a task.

To compare two approaches, choose [**Parallel work**](docs/operator/projects.md#parallel-work)
on the project roster. Give two teammates separate instructions, policies
and budgets. Each gets a private Git checkout of the same commit. Review
each patch in **Tasks** and decide what to integrate.

Want a local bot to check for pending handoffs or reviews? Preview the
[read-only bot guide](docs/runtime/mcp.md#read-only-bot-guide) with
`hecate mcp bot --project proj_example --preview`. Replace `proj_example`
with the project ID from the URL. Hecate generates the guide from the
tools the bot can call.

To delegate a work item, choose **External MCP worker** and connect a
[project worker](docs/runtime/mcp.md#project-worker) using
`hecate mcp worker --project proj_example --worker worker_1`. The worker
claims queued assignments and reports evidence through the local gateway.

![Project overview with a pending review and a link to the work item](docs/screenshots/projects.png)

### Where work runs

The desktop app starts Hecate on your computer. By default the local
service listens on loopback. Your choice of model or coding agent
determines which services receive your prompts and files. The
[phone app](docs/operator/mobile-app.md) connects to a running instance.
Its files, credentials and processes stay on that host.

Hecate runs tasks, enforces its tool policies, handles approvals and
collects results. [Cairnline](docs/operator/projects.md#cairnline-coordination-boundary)
keeps the portable project record, including assignments and handoffs.

<details>
<summary>Runtime capabilities and limits</summary>

## Current Capabilities

| Surface              | What works today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Model gateway**    | OpenAI-compatible Chat Completions, Anthropic-shaped Messages, streaming, vision, model discovery, provider health, failover, retry, usage events, and custom OpenAI-compatible endpoints.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Connections**      | Cloud presets plus Ollama, LM Studio, LocalAI, llama.cpp-compatible servers, local discovery, health checks, credentials, dictation-route readiness, passive coding agent executable measurement and approval, optional diagnostics, and durable action grants.                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Teammates**        | Conversations and [profiles](docs/runtime/chat-sessions.md#teammate-profiles) for personal and project work. Provider-routed dictation, client-side read aloud through browser-reported local voices, Hecate turns with image and text/code attachments, coding agent turns with arbitrary file inputs, Hecate Chat selection of a frozen named runtime preset including additive tool-approval posture, tools-on task-backed turns with managed-workspace or current-folder execution, queued prompts, task/run/trace links, inline approvals, inline MCP Apps views, context packet snapshots, project-aware history, and workspace changes with rich per-file diffs. |
| **Projects**         | Cairnline-backed project identity, roots, context and skill metadata, roles, work items, assignments, handoffs, project memory, review artifacts, and memory candidates, presented through Hecate's native operator cockpit and execution links. Native assignment Tasks freeze and enforce their selected Work policy's tools, writes, network, approval, and browser posture.                                                                                                                                                                                                                                                                                         |
| **Tasks**            | Native `agent_loop` Runs, globally reusable Work policies, one-time and cron Schedules with durable occurrence history, queue/lease execution, blocking approvals, streamed activity, artifacts, retry/resume, stale-Run recovery, MCP tool/App integration, MCP probe, MCP registry discovery, and a built-in report-only `qa` workflow that records its read-only contract and clearly labels agent-reported findings separately from Hecate-observed posture/evidence.                                                                                                                                                                                               |
| **Browser tools**    | Optional local tools for Work-policy-backed native Tasks and tools-on Hecate Chats with explicit frozen grants. `browser_inspect` captures script-disabled static text; independent `browser_flow` runs one approved exact-origin sequence of 1–6 accessibility actions. Click/wait is the baseline; non-secret text entry needs a separate grant and exact-value approval. Every call uses a fresh process/profile and bounded text evidence. No uploads, downloads, screenshots, reusable saved browser state, coding agents, QA, or remote runtime. Private-IP controls apply per call. [See the contract.](docs/runtime/agent-runtime.md#browser-capabilities)      |
| **Coding agent**     | Supervised local ACP sessions for Codex, Claude Code, Grok Build, Gemini CLI, DeepSeek Harness and Mistral Vibe, including file inputs, passive executable identity measurement, explicit runtime-host approval and start-time revalidation, fresh session handshakes, prompt-time vendor readiness, optional version/auth diagnostics, prompt-first action approvals, cancellation, and Git diff inspect/revert. Coding agents keep their own accounts/billing.                                                                                                                                                                                                        |
| **ACP agent**        | `hecate acp serve` exposes Hecate's native `agent_loop` to local ACP-capable editors and clients. Text prompts map to durable tasks and runs; Hecate retains provider routing, policy, approvals, artifacts, and observability. [See the ACP agent contract.](docs/runtime/acp.md)                                                                                                                                                                                                                                                                                                                                                                                      |
| **Observability**    | OpenTelemetry traces/metrics/logs, response trace headers, local trace view, route reports, runtime stats, timing, token usage, and provider-reported cost where available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Desktop app**      | Native bundles run the Hecate runtime as a sidecar. macOS Apple Silicon is launch-tested; Linux and Windows bundles are CI-built but still experimental.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Mobile companion** | Source-buildable iOS and Android apps sign in through Hecate Cloud, list hosted/desktop connections, and open the selected remote-safe Hecate UI in-app. They do not run agents or a local Hecate sidecar on the phone. [See current limits and build steps.](docs/operator/mobile-app.md)                                                                                                                                                                                                                                                                                                                                                                              |
| **Sandbox policy**   | WorkspaceFS boundaries, ProcessRunner/GitRunner seams, env sanitisation, output caps, timeouts, and `bwrap` / `sandbox-exec` wrappers where available. This is not container-level isolation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

Design direction that is not yet a runtime contract:

- Named workflow modes beyond the available report-only `qa` slice: `review`,
  `investigate`, `ship`, `security-audit`, and `design-review`.

</details>

## Installation

### Desktop app

Open the [latest release](https://github.com/hecatehq/hecate/releases/latest)
or choose a bundle below. macOS on Apple Silicon has the most launch testing.
Linux and Windows builds are experimental.

<!-- desktop-release-links:start -->

| Platform              | Bundle                                                                                                                                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS (Apple Silicon) | [Hecate_0.8.0_aarch64.dmg](https://github.com/hecatehq/hecate/releases/download/v0.8.0/Hecate_0.8.0_aarch64.dmg)                                                                                                                       |
| Linux x86_64          | [Hecate_0.8.0_amd64.deb](https://github.com/hecatehq/hecate/releases/download/v0.8.0/Hecate_0.8.0_amd64.deb) or [Hecate_0.8.0_amd64.AppImage](https://github.com/hecatehq/hecate/releases/download/v0.8.0/Hecate_0.8.0_amd64.AppImage) |
| Windows x86_64        | [Hecate_0.8.0_x64_en-US.msi](https://github.com/hecatehq/hecate/releases/download/v0.8.0/Hecate_0.8.0_x64_en-US.msi)                                                                                                                   |

<!-- desktop-release-links:end -->

Launch Hecate to start the local runtime and open the app. For storage
locations, updates and optional remote access, see the
[desktop guide](docs/operator/desktop-app.md).

### Docker

```bash
docker run --rm -p 127.0.0.1:8765:8765 -v hecate-data:/data \
  ghcr.io/hecatehq/hecate:0.8.0
```

Open `http://127.0.0.1:8765`.

The container intentionally publishes only on `127.0.0.1`. If you bind it
beyond loopback, put your own access control, firewall, or reverse proxy in
front. See [Security](docs/operator/security.md) for the current threat model.

Pinned image tags, binary tarballs, checksums, compose examples, storage notes,
and lost-token recovery live in [Deployment](docs/operator/deployment.md).

### From source

For a fresh checkout, build the embedded UI and run with local persistence.

```bash
just ui-install
just build
./hecate serve
```

Open [the console](http://127.0.0.1:8765). SQLite keeps teammates, conversations
and connections across restarts by default. If you copied an older `.env`,
check for `HECATE_BACKEND=memory` before starting. That setting discards
Hecate state on restart. See [storage options](docs/operator/deployment.md#storage-backend)
and [development prerequisites](docs/contributor/development.md).
Export [optional overrides](.env.example) before starting the binary or use
`just serve` to load a local `.env` file.

<a id="architecture-and-docs"></a>

## Reference

- [Conversation history, files and permissions](docs/runtime/chat-sessions.md)
- [Tasks, tools and approvals](docs/runtime/agent-runtime.md)
- [Model gateway and runtime API](docs/runtime/runtime-api.md)
- [Use Hecate from an ACP editor](docs/runtime/acp.md)
- [Tracing and usage](docs/runtime/telemetry.md)
- [Architecture and diagrams](docs/contributor/architecture.md)
- [Security and trust boundaries](docs/operator/security.md)
- [What’s planned](docs/contributor/beta-roadmap.md)

<details>
<summary>Returning from an older version</summary>

Existing conversations open in **Teammates**. Older sessions can include
direct model replies and task-backed replies. Open **Message details**
to see the available run and trace links.

In older conversations, Hecate locks the workspace after the first task so the
chat cannot silently switch execution boundaries.

![Conversation with direct and task-backed replies and collapsed Message details](docs/screenshots/chat.png)

If tool support isn't confirmed, choose a tool-capable model for your
teammate. Only non-teammate chats support direct-model fallback.

Hecate embeds ACP adapters for Codex and Claude Code. For
[Grok Build](docs/runtime/external-agents.md#grok-build), install the
[Grok CLI](https://docs.grok.com/build/overview) on the runtime host.
Hecate uses its built-in ACP mode.

[Gemini CLI](docs/runtime/external-agents.md#gemini-cli) also supports direct
ACP. Install it separately on the runtime host. Its sign-in is independent of
the Google Gemini model provider.

[DeepSeek Harness](docs/runtime/external-agents.md#deepseek-harness) runs
locally through `dsh --profile acp`. Install the CLI separately and configure
its ACP profile or provide `DEEPSEEK_API_KEY` to the Hecate runtime. The
DeepSeek model connection does not supply the agent's credentials.

[Mistral Vibe](docs/runtime/external-agents.md#mistral-vibe) runs locally.
Install the Vibe CLI and run `vibe --setup`. Hecate discovers `vibe-acp`
and uses Vibe’s own account. No separate Mistral model connection is needed.

Before first use, open **Connections**, review the measured canonical path and
SHA-256, and approve that exact app identity. Opening Connections leaves
the CLI idle. **Check** is optional and can launch the approved app.

</details>

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the
[development guide](docs/contributor/development.md). For AI-assisted changes,
start with [AGENTS.md](AGENTS.md) and [docs-ai](docs-ai/README.md).

## License

MIT. See [LICENSE](LICENSE).
