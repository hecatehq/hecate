<h1 align="center">
  <img src="docs/assets/brand/hecate-lockup-horizontal-dark-2x.png" alt="Hecate - AI Workspace and Runtime" width="720">
</h1>

<p align="center">
  <a href="https://github.com/hecatehq/hecate/releases">
    <img alt="Latest release" src="https://img.shields.io/github/v/release/hecatehq/hecate">
  </a>
  <a href="docs/operator/deployment.md#image-pinning">
    <img alt="Container image" src="https://img.shields.io/badge/container-ghcr.io-2496ED?logo=docker&logoColor=white">
  </a>
  <a href="https://github.com/hecatehq/hecate/actions/workflows/test.yml">
    <img alt="Test workflow" src="https://github.com/hecatehq/hecate/actions/workflows/test.yml/badge.svg?branch=master">
  </a>
  <a href="go.mod">
    <img alt="Go version" src="https://img.shields.io/github/go-mod/go-version/hecatehq/hecate">
  </a>
  <a href="LICENSE">
    <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-yellow.svg">
  </a>
  <a href="https://opentelemetry.io/">
    <img alt="OpenTelemetry enabled" src="https://img.shields.io/badge/OpenTelemetry-enabled-f5a800?logo=opentelemetry&logoColor=white">
  </a>
</p>

<p align="center">
  <strong>AI workspace and runtime for projects, chats, providers, and supervised agents.</strong><br>
  Run Hecate on your machine as the personal control plane for agent work:
  create projects, chat with models, supervise external agents, use Hecate from
  ACP-capable clients, approve risky actions, inspect diffs, and trace what
  happened.
</p>

> **Status: pre-1.0.** Hecate is useful today as an AI workspace for
> model-provider routing, Hecate Chat, External Agent sessions,
> project-scoped work, approvals, artifacts, usage, and observability. It is not
> production-stable infrastructure yet: the bounded report-only QA runbook is
> available, while additional workflow modes, broader browser interaction and visual
> capture, broader Work policy integrations, and sandbox hardening are still evolving
> work. Read
> [known limitations](docs/operator/known-limitations.md) before depending on it.

## Contents

- [What Hecate Is](#what-hecate-is)
- [Positioning](#positioning)
- [System Shape](#system-shape)
- [Current Capabilities](#current-capabilities)
- [Quick Start](#quick-start)
- [Use The Console](#use-the-console)
- [Project, Context, And Memory Flow](#project-context-and-memory-flow)
- [Architecture And Docs](#architecture-and-docs)
- [Status And Roadmap](#status-and-roadmap)
- [Contributing](#contributing)
- [License](#license)

## What Hecate Is

Hecate is an AI workspace and runtime for people who want one place for
projects, chats, model providers, memory, approvals, and supervised agent work.
It gives you a product surface to talk to models, run Hecate-native agent tasks,
supervise external agent CLIs, inspect project context, approve risky actions,
collect evidence, and see what happened after the run.

The open-source runtime can run as a desktop app, from source, in Docker, or
behind an access layer for personal remote use. In the default desktop/source
setup, Hecate-owned state is stored locally and the gateway binds to loopback;
hosted deployments provide their own access-control and storage boundary.

Hecate is not trying to be the only agent framework in your stack. It is the
place where agents, agent frameworks, model calls, local tools, and project
coordination become visible and controllable by the operator.

The short version:

- **Gateway:** one local API for OpenAI-compatible Chat Completions,
  Anthropic-shaped Messages, model discovery, failover, rate limits, provider
  health, and usage visibility.
- **Console:** a React operator UI for Teammates, Connections, Tasks, Projects,
  Usage, Observability, and Settings.
- **Native runtime:** queued task runs, tool-calling `agent_loop`, approvals,
  per-call sandbox policy, artifacts, retries, resumes, and event streams.
- **External Agent supervision:** long-lived local ACP sessions for coding-agent
  CLIs, with passive discovery, fresh ACP session setup, first-message vendor
  readiness, optional diagnostics, approvals, and Git diff review.
- **ACP agent:** a local stdio endpoint that lets an ACP-capable editor use
  Hecate's native task runtime without bypassing its policy or evidence trail.
- **Agent orchestration:** project work, roles, assignments, handoffs, review
  artifacts, activity health, context snapshots, memory candidates, and
  operator-gated follow-up.
- **Evidence:** traces, route reports, task artifacts, diffs, logs, screenshots
  where available, and final run output close to the decision that produced it.
- **GitHub inspection:** choose **Connect GitHub** in Connections to select
  repositories and inspect PR checks in Hecate Cloud. A self-managed runtime
  can use a separate read-only App. [Setup and scope](docs/operator/github.md).

The product goal is not just to make model calls. It is to give you a single
place to coordinate personal and project-scoped agent work and understand what
is happening, what context it used, what it changed, what it cost, what needs
approval, and where the evidence lives.

## Positioning

Hecate sits beside agent frameworks and agent CLIs rather than replacing all of
them.

| Question                                 | Hecate answer                                                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Is Hecate a personal assistant?**      | It can be the runtime and memory base for one, but it stays grounded in visible chats, projects, tools, approvals, and evidence rather than a hidden bot. |
| **Is Hecate an agent?**                  | It includes a native task agent loop, but Hecate itself is the operator console and runtime boundary around agent work, not a single autonomous persona.  |
| **Is Hecate an orchestrator?**           | Yes, when it coordinates projects, assignments, native tasks, external-agent sessions, approvals, handoffs, and reviews. The operator remains in control. |
| **Is Hecate an agent framework?**        | Not primarily. Hecate exposes APIs and runtime contracts, but it does not require teams to rewrite their agents into a Hecate SDK.                        |
| **Is Hecate a model gateway?**           | Yes, but the gateway is one subsystem. It exists so chats, tasks, external tools, and compatible clients share routing, policy, usage, and observability. |
| **Is Hecate a project-management tool?** | No. Projects are a coordination graph for AI work: context, assignments, evidence, memory candidates, reviews, handoffs, and runtime links.               |
| **Is this Hecate Cloud?**                | No. This repo is the open-source Hecate runtime and app. Hecate Cloud is the separate hosted deployment and remote-access product at hecatehq.com.        |

The practical model is:

```text
operator
  -> Hecate console / runtime control plane
    -> model gateway
    -> Hecate-native task agent loop
    -> supervised external agent CLIs
    -> portable project coordination state
    -> approvals, artifacts, traces, and review evidence
```

That makes Hecate useful whether the work is done by Hecate's own task runtime,
an external coding-agent CLI, a local app using `/v1`, or a future agent system
that claims project assignments through a portable coordination server.

## System Shape

```mermaid
flowchart LR
    Operator["Operator"] --> Console["Browser / desktop console<br/>served by Hecate"]
    APIClients["Compatible API clients<br/>SDKs · tools · local apps"]
    ACPClients["ACP-capable editors / clients"]
    ACPBridge["hecate acp serve<br/>local stdio bridge"]

    subgraph HecateProcess["Local Hecate runtime process"]
        direction LR
        HTTP["Loopback HTTP server<br/>embedded UI assets<br/>/v1 · /hecate/v1"]
        Gateway["Model gateway<br/>routing · failover · usage"]
        TaskRuntime["Hecate task runtime<br/>Work policy snapshots · queue · agent_loop<br/>retry/resume"]
        AgentSupervisor["External Agent supervisor<br/>identity trust · ACP sessions · diagnostics"]
        State["Local state<br/>chats · tasks · settings<br/>runtime overlays"]
        Projects["Portable project coordination<br/>embedded Cairnline"]
        Evidence["Evidence + observability<br/>approvals · artifacts · events<br/>route reports · trace export"]

        HTTP --> Gateway
        HTTP --> TaskRuntime
        HTTP --> AgentSupervisor
        HTTP --> State
        HTTP --> Projects
        Gateway --> Evidence
        TaskRuntime --> Evidence
        AgentSupervisor --> Evidence
        Projects --> Evidence
        State --> Evidence
    end

    Providers["Cloud + local model providers"]
    Tools["Sandboxed workspace tools<br/>WorkspaceFS · ProcessRunner · GitRunner"]
    ExternalCLIs["Vendor agent CLIs / frameworks<br/>operator-installed or runtime-image supplied<br/>own accounts · own runtime"]

    Console --> HTTP
    APIClients --> HTTP
    ACPClients --> ACPBridge
    ACPBridge --> HTTP
    Gateway --> Providers
    TaskRuntime --> Tools
    AgentSupervisor --> ExternalCLIs
```

The runtime is deliberately boring in the good way: request handling, routing,
task execution, approvals, artifacts, and telemetry are all ordinary
subsystems with memory, SQLite, and Postgres storage parity where persistence
matters.

## Current Capabilities

| Surface              | What works today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Model gateway**    | OpenAI-compatible Chat Completions, Anthropic-shaped Messages, streaming, vision, model discovery, provider health, failover, retry, usage events, and custom OpenAI-compatible endpoints.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Connections**      | Cloud presets plus Ollama, LM Studio, LocalAI, llama.cpp-compatible servers, local discovery, health checks, credentials, dictation-route readiness, passive coding agent executable measurement and approval, optional diagnostics, and durable action grants.                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Teammates**        | Conversations and [profiles](docs/runtime/chat-sessions.md#teammate-profiles) for personal and project work. Provider-routed dictation, client-side read aloud through browser-reported local voices, Hecate turns with image and text/code attachments, coding agent turns with arbitrary file inputs, Hecate Chat selection of a frozen named runtime preset including additive tool-approval posture, tools-on task-backed turns with managed-workspace or current-folder execution, queued prompts, task/run/trace links, inline approvals, inline MCP Apps views, context packet snapshots, project-aware history, and workspace changes with rich per-file diffs. |
| **Projects**         | Cairnline-backed project identity, roots, context and skill metadata, roles, work items, assignments, handoffs, project memory, review artifacts, and memory candidates, presented through Hecate's native operator cockpit and execution links. Native assignment Tasks freeze and enforce their selected Work policy's tools, writes, network, approval, and browser posture.                                                                                                                                                                                                                                                                                         |
| **Tasks**            | Native `agent_loop` Runs, globally reusable Work policies, one-time and cron Schedules with durable occurrence history, queue/lease execution, blocking approvals, streamed activity, artifacts, retry/resume, stale-Run recovery, MCP tool/App integration, MCP probe, MCP registry discovery, and a built-in report-only `qa` workflow that records its read-only contract and clearly labels agent-reported findings separately from Hecate-observed posture/evidence.                                                                                                                                                                                               |
| **Browser tools**    | Optional local tools for Work-policy-backed native Tasks and tools-on Hecate Chats with explicit frozen grants. `browser_inspect` captures script-disabled static text; independent `browser_flow` runs one approved exact-origin sequence of 1–6 accessibility actions. Click/wait is the baseline; non-secret text entry needs a separate grant and exact-value approval. Every call uses a fresh process/profile and bounded text evidence. No uploads, downloads, screenshots, reusable saved browser state, coding agents, QA, or remote runtime. Private-IP controls apply per call. [See the contract.](docs/runtime/agent-runtime.md#browser-capabilities)      |
| **Coding agent**     | Supervised local ACP sessions for Codex, Claude Code, Grok Build, Gemini CLI, and legacy Cursor Agent installations, including file inputs, passive executable identity measurement, explicit runtime-host approval and start-time revalidation, fresh session handshakes, prompt-time vendor readiness, optional version/auth diagnostics, prompt-first action approvals, cancellation, and Git diff inspect/revert. Coding agents keep their own accounts/billing.                                                                                                                                                                                                    |
| **ACP agent**        | `hecate acp serve` exposes Hecate's native `agent_loop` to local ACP-capable editors and clients. Text prompts map to durable tasks and runs; Hecate retains provider routing, policy, approvals, artifacts, and observability. [See the ACP agent contract.](docs/runtime/acp.md)                                                                                                                                                                                                                                                                                                                                                                                      |
| **Observability**    | OpenTelemetry traces/metrics/logs, response trace headers, local trace view, route reports, runtime stats, timing, token usage, and provider-reported cost where available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Desktop app**      | Native bundles run the Hecate runtime as a sidecar. macOS Apple Silicon is launch-tested; Linux and Windows bundles are CI-built but still experimental.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Mobile companion** | Source-buildable iOS and Android apps sign in through Hecate Cloud, list hosted/desktop connections, and open the selected remote-safe Hecate UI in-app. They do not run agents or a local Hecate sidecar on the phone. [See current limits and build steps.](docs/operator/mobile-app.md)                                                                                                                                                                                                                                                                                                                                                                              |
| **Sandbox policy**   | WorkspaceFS boundaries, ProcessRunner/GitRunner seams, env sanitisation, output caps, timeouts, and `bwrap` / `sandbox-exec` wrappers where available. This is not container-level isolation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

Design direction that is not yet a runtime contract:

- Named workflow modes beyond the available report-only `qa` slice: `review`,
  `investigate`, `ship`, `security-audit`, and `design-review`.
- Browser visual capture, retained sessions, and broader browser-backed
  QA beyond the narrow approved accessibility-flow slice.
- Richer Work policy integrations and preset workflows.
- Broader context-window management and external memory provider selection.
- A first-class workflow/runbook API if the report-only QA experiment proves
  valuable.

## Quick Start

Choose the path that matches how you want to run Hecate.

| Path                                 | Best for                                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| [Desktop app](#desktop-app)          | Personal Hecate on your laptop. No Docker required. macOS is the most-tested path; Linux/Windows bundles are experimental. |
| [Docker](#docker)                    | Local container, scripted local deploys, and Linux/Windows alpha use today.                                                |
| [From source](#from-source)          | Contributors and local development.                                                                                        |
| [Hecate Cloud](https://hecatehq.com) | Hosted Hecate plus authenticated browser access to a running Hecate desktop app.                                           |

### Desktop app

Download the current alpha from [hecate.sh](https://hecate.sh) or from the
versioned GitHub Release assets below:

<!-- desktop-release-links:start -->

| Platform              | Bundle                                                                                                                                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS (Apple Silicon) | [Hecate_0.8.0_aarch64.dmg](https://github.com/hecatehq/hecate/releases/download/v0.8.0/Hecate_0.8.0_aarch64.dmg)                                                                                                                       |
| Linux x86_64          | [Hecate_0.8.0_amd64.deb](https://github.com/hecatehq/hecate/releases/download/v0.8.0/Hecate_0.8.0_amd64.deb) or [Hecate_0.8.0_amd64.AppImage](https://github.com/hecatehq/hecate/releases/download/v0.8.0/Hecate_0.8.0_amd64.AppImage) |
| Windows x86_64        | [Hecate_0.8.0_x64_en-US.msi](https://github.com/hecatehq/hecate/releases/download/v0.8.0/Hecate_0.8.0_x64_en-US.msi)                                                                                                                   |

<!-- desktop-release-links:end -->

Open the bundle and launch Hecate. The app starts the bundled runtime on a
private loopback port, waits for it to become healthy, and opens the operator UI
automatically. State lives in the platform data dir:

- macOS: `~/Library/Application Support/sh.hecate.app/`
- Windows: `%APPDATA%\sh.hecate.app\`
- Linux: `~/.local/share/sh.hecate.app/`

Open **Settings → Hecate Cloud** to sign in once, then use **Open another
Hecate** to start or open a controllable instance in an isolated app window.
The picker shows reachable remote-access computers plus hosted runtimes that
are online, starting, or startable; stale and disabled computer registrations
stay hidden. Account sign-in does not expose this computer: enable the separate
**Remote access** toggle only when you want phones, browsers, or other desktop
apps to reach its local runtime. Installing the `hec` CLI is not required.
Remote chats and tasks continue to execute on the selected runtime; Hecate does
not migrate its work or unlock that runtime's local-only actions.

macOS release bundles are signed and notarized. Linux and Windows bundles are
published by CI but have not yet had the same manual launch coverage. The
desktop status, updater behavior, signing notes, and footguns live in
[Desktop app](docs/operator/desktop-app.md).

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
HECATE_BACKEND=sqlite ./hecate serve
```

Open [the console](http://127.0.0.1:8765). SQLite keeps conversations and
connections across restarts. The source runtime defaults to memory if you
omit `HECATE_BACKEND`. See [Development](docs/contributor/development.md)
for prerequisites and live UI iteration. To use [optional overrides](.env.example),
export them before starting the binary or use `just serve` to load a local
`.env` file. Set `HECATE_BACKEND=sqlite` there to keep local history.

## Use The Console

### Add a provider

On first boot, the Teammates workspace opens immediately. If Hecate detects a local runtime
such as Ollama or LM Studio, the first-run card can add it in one click. For
manual setup, open **Connections → Add provider**. Choose a model with tool
support for a Personal or project teammate. To use an installed coding CLI
with its own account, go straight to [External Agents](#supervise-external-agents).

![Teammates first-run state with detected local providers and one-click setup](docs/screenshots/chat-empty.png)

You can also choose **Add provider** directly in **Teammates** to stay on
the same screen. For an installed coding agent, choose **Review**, check the
executable in **Connections**, then return to **Teammates** and select the
approved app. It uses its own sign-in and needs a folder.

Cloud providers need an API key. Local providers need a running local server
URL, usually the preset default. Custom OpenAI-compatible endpoints can be added
from the same modal when the preset catalog is not enough.

After a provider is saved, Hecate discovers models and the model picker becomes
routable. The full provider catalog, env bootstrapping, custom-endpoint
walk-through, and credential rotation live in
[Providers](docs/operator/providers.md).

### Message a teammate

Open **Teammates → No project** and choose a tool-capable model. With no
conversation selected, send a message to start with your **Personal teammate**.
To start over, choose **New personal conversation**. To work with someone
else, choose **New** beside **Teammates** and pick someone from the
[teammate directory](docs/operator/projects.md#teammates-and-project-rosters).
If your selected Personal policy changes, use **Refresh work policies**,
review the permissions and choose a policy again before sending.
Hecate starts an empty
workspace for this conversation. Reopen the same thread to keep working
with its files, approvals and run history. [How teammate conversations work](docs/runtime/chat-sessions.md#personal-teammate-conversations).

Use [**Profiles**](docs/runtime/chat-sessions.md#teammate-profiles) to find or
create a teammate, check their live status and background goals, review lessons
and work history, or resume a conversation.
To give a named teammate instructions and permissions for Chat, choose a Work
policy under **No project → Profiles → Edit teammate → Chat profile**.
A personal thread keeps the
profile it starts with. A project thread uses the selected teammate's profile
for each turn. Project responsibilities and assignments are separate.

Open **Work history** in personal Chat settings or beside a project roster
member to see how recent native tasks went on the first attempt. Retries
and resumes are counted separately. Hecate flags rising first-run failures
among [comparable runs](docs/runtime/chat-sessions.md#teammate-work-history).
Use [Benchmark lessons](docs/runtime/chat-sessions.md#benchmark-lessons) to
try the same questions with and without reviewed lessons on a local provider.

Use **Private memory** alongside it to save, correct, pause or forget a
lesson. In a teammate conversation, try `Remember that we use Bun.` When
**Review memory** replaces Send, check the teammate and scope, preview the
wording and confirm. Use `/correct` or `/forget` to choose an existing lesson.
[Private lessons](docs/runtime/chat-sessions.md#private-teammate-memory)
stay out of model requests by default. Choose a provider and model, then
**Preview private lessons** to review the wording and destination before
using them on a native teammate task.

On a project roster, **Private memory** can also [suggest a package
manager](docs/runtime/chat-sessions.md#learning-from-project-work) after two
tasks find matching evidence. Review, edit or dismiss the suggestion.
Nothing is adopted or shared automatically. To [share a saved project
lesson](docs/runtime/chat-sessions.md#sharing-a-project-lesson), choose
**Share** and review the exact version and teammate. You can stop sharing
without deleting your lesson.

Want to keep yesterday's files without the transcript? Open a teammate in
**Profiles**, choose **Reuse files from…** under **Workspace**, then select
**New conversation**. Both conversations [use the same live files](docs/runtime/chat-sessions.md#reuse-files-in-a-new-conversation).

For a shared thread, select a project in **Teammates**, then **New project teammate conversation**.
If it's empty, choose **Open project roster** and add a teammate first.
Choose someone on the roster. Use the **@** picker to hand the next turn to a
different teammate. They get the same managed files and recent non-private exchanges,
with a separate task you can inspect. [Project conversations](docs/runtime/chat-sessions.md#project-teammate-conversations).

Want the lead to coordinate the work? Choose a provider and model, open
**Delegate this turn**, then select up to two colleagues. Ask Athena to
have Hermes implement a change, Apollo review it, and report back.
[Delegation](docs/runtime/chat-sessions.md#delegating-a-project-turn)
stays within that message and uses each teammate's own permissions.

Want work to continue while you leave the thread? Choose
[**Background goal**](docs/runtime/chat-sessions.md#background-goals).
Optionally open **Goal helpers** and choose up to two project teammates.
The owner can ask one of them for help, then returns to verify and report.
Each launch, including help, runs up to three Tasks while Hecate is open. Return to
review the result, answer a blocker or continue from the last report.
When the goal is **Ready for review**, choose **Accept & close** to record
your decision, or **Request changes** to send the teammate feedback.

For a repeating check, open **Recurring work** beside a teammate on the
project roster. [Create a Task and review its permissions](docs/operator/projects.md#recurring-work)
before scheduling it. For example, ask Athena to check the release checklist
every weekday at 09:00, or choose **When a Task fails** to run her review
only after a specific project Task fails.

Open **Inbox** in the status bar. **Waiting for you** counts approvals, goals
that need attention and failed recurring work. **Reports** shows completed
recurring work separately. Open a [teammate report](docs/operator/projects.md#teammate-inbox)
to read the final answer in the original Task run. Choose **Ask Athena**
to start a new conversation with a quote from the report. You can edit the
question and quote before sending.

### Tools and approvals in Chat

New native conversations always use teammates. Tools stay on, but a
teammate can answer without calling a tool. Each turn uses the task runtime
with approvals, artifacts, sandbox policy, and traces. Existing non-teammate
chats retain their direct-model and task-backed modes.

When a Chat uses a Work policy, its tools-on backing Tasks also keep the
policy's frozen approval posture. `require` asks before every otherwise allowed
tool call; `block` refuses actions that would otherwise ask for approval.
Direct turns have no tool calls to approve. A Chat Work policy may independently
grant static browser inspection and approved click/wait flows for exact origins,
with separately granted non-secret text entry and exact-value approval.
Choose **Personal teammate · Work policy** before starting a personal
conversation. Named teammates use their Chat profile. A personal thread keeps
its original permissions, while a project thread checks the recipient's
profile on each turn.
Enable an installed browser once in **Settings → Browser setup**. Hecate lists
supported installations without running them; the first successful approved
use confirms that the selected browser works. There is no recurring Check
prerequisite. These tools still require a local runtime and approval for every call.
Expand **Browser result** beneath a Chat turn to read its retained text evidence
and see the linked tool outcome, including partial interactions. Reloading a
report does not rerun the browser.
See [browser tools in Chat](docs/runtime/chat-sessions.md#browser-tools-in-hecate-chat).

Teammates use a managed workspace. In existing non-teammate chats, before
task-backed work starts, chat settings choose **Managed workspace** or
**Current folder**. Managed execution works in a separate Hecate-owned
workspace and leaves the selected source folder untouched; Current folder lets
tools edit the selected working tree directly. Hecate snapshots that posture
onto the backing task and locks it after the first task-backed segment so the
chat cannot silently switch execution boundaries.

![Hecate Chat transcript with direct turns, task-backed turns, run links, trace links, and activity details](docs/screenshots/chat.png)

If tool support isn't confirmed, choose a tool-capable model for your
teammate. Only non-teammate chats support direct-model fallback.

Native Hecate Chat accepts UTF-8 text and code files (including Markdown, JSON,
CSV, and source code) with Tools on or off, without requiring image support.
All files share the four-file, 5 MiB per-file, and 12 MiB per-message limits.
With Tools on, the model receives file references and reads/searches private
text in bounded parts. With Tools off, text must fit a conservative budget based
on the model's advertised context window; overflow asks you to enable Tools or
attach an excerpt. Unknown context windows use a 64 KiB inline allowance minus
ordinary conversation overhead. Invalid UTF-8, binary files, PDFs, and
archives are rejected; there is no extraction, execution, or silent truncation.
Non-image files appear as metadata with an explicit **Download** action.

Image-capable models also accept PNG, JPEG, and WebP attachments with tools on or
off, by picker, drag-and-drop, or paste. Hecate stores the image body outside the
transcript, loads its preview through the normal Hecate-native API path
(including the runtime-token header when that optional guard is configured),
and sends it only through an explicitly image-capable provider route.
All attachment-bearing requests may retry on that exact provider generation but never
fail over or follow a same-name replacement. Tools-on turns resolve an opaque
run input reference immediately before the agent loop starts; text stays behind
scoped read/search tools, while images hydrate inline. Task conversation
artifacts retain metadata and omission markers, never raw private excerpts. Image
blocks and remote image URLs are not persisted in those artifacts. Same-input
resume and retry runs revalidate access through the opaque reference; completed
text reads are not replayed automatically. At the final
provider-dispatch boundary, Hecate atomically records the exact resolved route
on the run before provider I/O, so a worker restart cannot Auto-route the image
elsewhere; the first model may be policy-rewritten, then every later model call
stays on that same route and instance. This private may-disclose fence is
distinct from the transcript marker, which is set only after a dispatched
provider call reports its route. A pre-dispatch failure does not mark the
transcript as having disclosed the file. File drafts never enter the local busy-message queue, and
the UI keeps submitted in-memory `File` values owned by their turn until it
settles.

External Agent chats accept up to four non-empty files of any type, with the
same 5 MiB per-file and 12 MiB per-message limits. Hecate resolves those inputs
through the live ACP session: it uses supported inline image or embedded
resource forms when available and otherwise supplies a private staged resource
link. Transcript images keep their guarded previews; every other file stays
inert until the operator chooses its explicit **Download** action. Malformed
image-like inputs remain available to an External Agent as opaque files rather
than becoming inline previews. Staged path aliases are removed from
operator-visible output and approvals, and staged-turn raw ACP diagnostics are
withheld when present.

Standard native Tasks can also select a global **Work policy** in the New Task
panel. Hecate freezes its execution profile, route hints, instructions, tools,
write, network, approval, and browser posture when the Task is created; later
policy edits do not change that Task or its retries. Standalone Tasks do not
activate Project memory, context sources, skills, or Cairnline coordination.

The composer supports two explicit dictation routes. The provider baseline
records for at most two minutes and sends the bounded audio only to the selected
OpenAI, Groq, LocalAI, or env-configured OpenAI-compatible transcription
provider. A browser-managed route is available where Web Speech is exposed,
but must be chosen explicitly because the browser may use its vendor's cloud
service. Hecate does not invoke experimental on-device language-pack probes and
never silently moves dictation between routes after a failure.

Every route inserts the returned transcript at the cursor as an editable draft
and is independent of the selected chat model or External Agent, so it works
with Claude, Codex, and every other target. Connections reports provider-route
readiness; client speech support is detected in the composer. macOS Dictation
and Windows voice typing (`Win+H`) can also type directly into the focused
composer under their operating-system privacy settings. Client recognition and
OS dictation do not send audio through Hecate or Tauri IPC; provider recordings
use the Hecate dictation API, which does not retain them. Linux and Windows
desktop provider capture remain experimental until they have real-machine audio
smoke coverage. Dictation never sends the chat message automatically, and
text-to-speech/read-aloud is a separate capability.

Settled assistant responses also expose **Read aloud** when the current browser
or desktop webview reports an installed local text-to-speech voice. Hecate uses
that explicit device voice without calling a model, adapter, or Hecate backend
speech route, so the same control works for Hecate and every External Agent.
Only the visible response text is spoken: Markdown formatting is flattened,
literal JSX/HTML-like examples and entity spellings remain audible, URI-shaped
text—including link labels, inline code, and tag-like attribute values—becomes
“link,” fenced code is announced as omitted, and attachments, tool activity,
diffs, raw output, context packets, and debug data stay out of the speech queue.
A new read stops the previous one, and changing chats stops playback.

![Hecate Chat with a selected model that cannot call tools, falling back to direct chat](docs/screenshots/chat-tools-fallback.png)

### Review workspace changes

Workspace changes sit beside the chat as session context. You can inspect the
current staged, working-tree, and untracked layers without digging through
transcript noise. Expand tracked files for bounded rich diffs or untracked
regular text files for bounded inline previews; binary, oversized, symlink,
special-file, conflict, and nested-repository entries stay visible as explicit
metadata states. Staged and untracked entries are review-only. Hecate offers
discard only for an exact, complete unstaged tracked snapshot, so the control
closes when staged or hidden index state, conflicts, truncation, or concurrent
workspace changes make that authority ambiguous.

Check off each preview as you read it. **Next unreviewed** follows your search
and opens the next unchecked preview. If a reviewed diff changes, Hecate clears
its checkmark on refresh and labels it **Changed since review**.

![Teammates workspace with the Workspace changes panel open, file tree filtering, and a rich per-file diff](docs/screenshots/chat-workspace-diff.png)

### Supervise External Agents

Hecate embeds ACP adapters for Codex and Claude Code. For **Grok Build**
(formerly Cursor), install the [unified CLI](https://docs.grok.com/build/overview)
on the runtime host. Hecate uses its built-in ACP mode. Existing **Cursor Agent
(legacy)** chats keep their original adapter; start a new Grok Build chat to
switch. See [Grok Build and legacy Cursor Agent](docs/runtime/external-agents.md#grok-build-and-legacy-cursor-agent)
for discovery and upgrade details.

[Gemini CLI](docs/runtime/external-agents.md#gemini-cli) also supports direct
ACP. Install it separately on the runtime host. Its sign-in is independent of
the Google Gemini model provider.

Before first use, open **Connections**, review the measured canonical path and
SHA-256, and approve that exact app identity. Discovery and opening Connections
remain passive; **Check**, **New chat**, auth/logout, and deferred embedded
provider launches revalidate approval at process start. Approval detects an
unexpected change but does not certify a publisher, prove the app is safe, or
eliminate the residual same-user path-swap window.
After Hecate durably admits a turn, reloading or closing its browser/webview
connection does not stop the agent; reopen the chat to follow it, or use
**Stop** when it should not continue. Quitting the desktop app is different:
the app shuts down the Hecate runtime and cancels and drains active agents.

![Teammates workspace with an external-agent file-write approval waiting for operator review](docs/screenshots/chat-agent-approval.png)

Approvals surface as blocking operator prompts before gated actions can proceed.

![Agent approval modal with ACP options, scope choices, and audit note](docs/screenshots/chat-agent-approval-modal.png)

See [Chat sessions](docs/runtime/chat-sessions.md), [Agent runtime](docs/runtime/agent-runtime.md),
and [External Agents](docs/runtime/external-agents.md)
for the deeper contracts.

### Review pending approvals

While working across chats and Tasks, use **Approvals** in the status bar.
**Waiting for you** shows the pending count. Open it to see the oldest requests
and their wait times, then select a row to review the actual decision in its
Task or External Agent chat. The list refreshes while the app is visible;
**Refresh** checks again without approving anything. A request may have
expired or been handled elsewhere before you open it.

### Use Hecate as an ACP agent

`hecate acp serve` is the opposite direction from External Agent supervision:
an ACP-capable editor launches Hecate over local stdio, and Hecate maps the
session to its native durable `agent_loop` tasks. That keeps provider routing,
task sandbox/tool policy, approvals, artifacts, and traces in Hecate rather
than in a new editor-side runtime. ACP V1 does not expose Agent Preset
selection.

This first slice supports text prompts and local workspace file references. File
links stay inside the ACP session workspace and reach the native task as
relative paths; the bridge does not copy their bodies. It does not transfer
image/audio/embedded-resource bodies, attach editor
terminals/filesystems, launch client-supplied MCP servers, reload ACP sessions,
or connect an editor to a remote Hecate runtime. See
[Hecate as an ACP agent](docs/runtime/acp.md) for setup, the exact capability
boundary, and local security model.

## Project, Context, And Memory Flow

The newer Hecate shape starts with projects. A project is the durable local
identity for a work area: code, research, writing, design, ops, planning, or
support. A project can start without a workspace; a workspace is the concrete
filesystem root used later by a chat, task, or external-agent session when local
files matter.

Hecate ships the operator cockpit and runtime integration for this flow.
[Cairnline](https://github.com/hecatehq/cairnline), embedded in the current
runtime, is the agent-neutral authority for durable project, work, memory, and
evidence coordination. Hecate owns runtime launch, model routing, approvals,
sandboxing, traces, External Agent supervision, context snapshots, and the
richer operator UI. A separately installed Cairnline connector may replace the
embedded package boundary later without changing the Projects experience.

![Projects workspace showing work queue, closeout checks, assignment evidence, and pending review](docs/screenshots/projects.png)

```mermaid
flowchart LR
    Project["Project<br/>stable local identity"] --> Roots["Workspace roots"]
    Project --> Sources["Project sources<br/>URLs · notes · files · guidance"]
    Project --> Memory["Project memory<br/>operator-approved entries"]
    Project --> Work["Work items · assignments · handoffs"]
    Project -.-> Roster["Project roster<br/>optional responsibility"]
    Teammates["Hecate teammates<br/>optional Chat profile"] --> Roster
    Roster -.->|Select at launch| Owner["Native task attribution"]
    Work --> Owner

    Roots --> Session["Chat · task · external-agent session"]
    Sources --> Packet["Context packet snapshot"]
    Memory --> Packet
    Work --> Packet
    Session --> Packet
    Packet --> Call["Model or adapter call"]

    Session --> Artifacts["Artifacts · diffs · traces · reports"]
    Artifacts --> Candidates["Memory candidates"]
    Candidates --> Approval["Operator review"]
    Approval --> Memory
```

Important boundaries:

- [Teammates](docs/operator/projects.md#teammates-and-project-rosters) can
  have different responsibilities in different projects. Choose a teammate
  when launching a native assignment to see who owns the task across retries.
  The choice grants no access and stays out of model context. When removing a
  busy teammate, let their current work finish or stop it immediately.
- Context packets snapshot what Hecate assembled for a call. They are audit
  evidence, not durable memory by themselves.
- Project memory is explicit operator-approved context. Hecate does not write
  memory automatically.
- Project sources are provenance and source metadata first; Hecate does not
  fetch source URLs or include source bodies unless a supported context policy
  path explicitly does so.
- Memory candidates can be proposed by chats, tasks, handoffs, or future
  workflows. They stay out of context until the operator promotes them.
- External-agent private memory stays outside Hecate unless the operator imports
  or writes Hecate memory explicitly.

Read the implemented contract in [Runtime API](docs/runtime/runtime-api.md#project-endpoints),
then the design records for [Projects](docs/design/accepted/projects.md),
[Context assembly](docs/design/proposals/context-assembly-and-injection-boundaries.md),
[Agent memory](docs/design/proposals/agent-memory.md), and
[Workflow runbooks v0](docs/design/proposals/workflow-runbooks-v0.md).

## Architecture And Docs

The full docs index lives at [docs/README.md](docs/README.md). Start with the
bucket that matches your job.

| You are...                         | Start here                                                                                                                                                                   |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Running Hecate locally             | [Desktop app](docs/operator/desktop-app.md), [Deployment](docs/operator/deployment.md), [Security](docs/operator/security.md), [Providers](docs/operator/providers.md)       |
| Calling Hecate from a client       | [Runtime API](docs/runtime/runtime-api.md), [Chat sessions](docs/runtime/chat-sessions.md), [Agent runtime](docs/runtime/agent-runtime.md), [Events](docs/runtime/events.md) |
| Connecting an ACP client to Hecate | [ACP agent](docs/runtime/acp.md), [Agent runtime](docs/runtime/agent-runtime.md), [Events](docs/runtime/events.md)                                                           |
| Building coding-agent integrations | [External Agents](docs/runtime/external-agents.md), [ACP agent](docs/runtime/acp.md), [MCP integration](docs/runtime/mcp.md), [Events](docs/runtime/events.md)               |
| Changing the codebase              | [Architecture](docs/contributor/architecture.md), [Development](docs/contributor/development.md), [Release](docs/contributor/release.md), [docs-ai](docs-ai/README.md)       |
| Planning future runtime behavior   | [Design records](docs/design/README.md), especially the proposal/accepted/candidate bucket before implementation starts.                                                     |

Runtime references:

- [Runtime API](docs/runtime/runtime-api.md) - Hecate-native endpoints, task
  lifecycle, approvals, streaming, projects, memory, work items, and handoffs.
- [Agent runtime](docs/runtime/agent-runtime.md) - `agent_loop`, tools, costs,
  retry-from-model-call, stdout/stderr, and system prompt layers.
- [Chat sessions](docs/runtime/chat-sessions.md) - transcript segments, direct
  turns, task-backed turns, queued prompts, context packets, and External Agent
  chats.
- [ACP agent](docs/runtime/acp.md) - `hecate acp serve`, its local stdio
  contract, task mapping, capability boundary, and security posture.
- [Events](docs/runtime/events.md) - run-event names, payloads, and SSE replay.
- [Telemetry](docs/runtime/telemetry.md) - OpenTelemetry spans, metrics, logs,
  trace headers, local trace view, and retention.
- [Sandbox](docs/runtime/sandbox.md) - subprocess boundaries, policy
  validation, env sanitisation, output caps, timeouts, and OS wrappers.

Operator guides:

- [Providers](docs/operator/providers.md) - provider presets, custom endpoints,
  credentials, model discovery, health, and circuit breaking.
- [Security](docs/operator/security.md) - runtime threat model, workspace
  safety, approvals, secrets, and advisory handling.
- [Known limitations](docs/operator/known-limitations.md) - the plain-language
  pre-1.0 boundary.

## Status And Roadmap

Hecate ships stable pre-1.0 releases. The fastest-moving areas are supervised agent
execution, memory/context visibility, External Agent ergonomics, desktop
packaging, the report-only QA runbook experiment, and sandbox hardening.

Near-term design direction:

1. Keep embedded Cairnline as the portable Projects authority while Hecate
   evolves as the operator cockpit and runtime/orchestration layer.
2. Keep projects, context packets, memory, artifacts, approvals, and traces as
   the shared substrate for all agent work.
3. Add reversible runtime-wide writer quiescence before enabling in-process data
   reset; the reserved endpoint currently fails closed without deleting state.
4. Evaluate the built-in report-only `qa` workflow's manifest/report UX before
   considering a separately permissioned test runner or a standalone workflow
   engine.
5. Evaluate static browser evidence and the separately granted accessibility
   flow against their approval, privacy, and state-isolation boundaries before
   adding screenshots or retained sessions. Non-secret text entry is separately
   granted and exact-value approved; it is not credential entry or secret detection.
6. Promote successful workflow lessons only as memory candidates with
   provenance and operator approval.

The broader pre-1.0 quality gate lives in the
[pre-1.0 roadmap](docs/contributor/beta-roadmap.md). Proposed, accepted,
candidate, implemented, and parked design records live in
[Design records](docs/design/README.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). If you work with an AI assistant, start
with [AGENTS.md](AGENTS.md); the provider-neutral guidance layer lives in
[docs-ai](docs-ai/README.md).

## License

MIT. See [LICENSE](LICENSE).
