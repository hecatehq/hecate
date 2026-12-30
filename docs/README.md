# Hecate documentation

Hecate is an open-source AI assistant for project work. It runs on your
computer by default. You can start with one conversation and add teammates
when you want help with a particular part of a project.

## Start Here

1. [Install Hecate](../README.md#quick-start) and open **Teammates**.
   Leave **No project** selected to work directly with Hecate.
2. **Choose what powers Hecate.** A [coding agent](runtime/external-agents.md#quick-start-from-the-operator-ui)
   uses its own sign-in and a folder you choose. For a cloud or local model,
   [connect a provider](operator/providers.md#adding-a-provider) and choose a
   model with tool support. Hecate prepares the workspace for you.
3. **Try a small edit.** Ask for a checklist in `RELEASE.md`. Review requests
   for approval in the conversation or **Inbox**. Open **Workspace changes →
   Files** to find the checklist. In a Git workspace, **Review** shows
   available diffs. Reopen the conversation to continue with the same files.

Select a name in the [Teammates sidebar](runtime/chat-sessions.md#teammate-profiles)
to resume work. You can [create a teammate from instructions](runtime/chat-sessions.md#create-a-teammate-from-instructions)
without setting up a project. For shared work, [set up a project roster](operator/projects.md#teammates-and-project-rosters)
and choose who should receive the next conversation.

### On a small screen

The bottom bar keeps **Teammates**, **Projects** and **Tasks** in reach.
Choose **More** for Connections, Observability, Usage and Settings.
Change the theme in **Settings → Appearance**.

<p>
  <img src="screenshots/teammates-mobile.png" width="245" alt="Hecate setup in a narrow browser with three choices and a four-item navigation bar">
  <img src="screenshots/more-mobile.png" width="245" alt="More opens Connections, Observability, Usage and Settings">
</p>

These browser examples show Hecate running locally. The
[mobile companion](operator/mobile-app.md) connects to another machine.
It can use models already configured there. Local model discovery runs
on that machine and is unavailable from a remote session.

### Find a guide

| You are...                                  | Read in this order                                                                                                                                                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starting a conversation                     | [Talking to Hecate](runtime/chat-sessions.md#personal-teammate-conversations), [Model providers](operator/providers.md), [Coding agents](runtime/external-agents.md#quick-start-from-the-operator-ui)         |
| Running or supervising Hecate               | [Desktop app](operator/desktop-app.md), [Mobile companion](operator/mobile-app.md), [Projects](operator/projects.md), [Deployment](operator/deployment.md), [Security](operator/security.md)                  |
| Calling Hecate from a client                | [Runtime API](runtime/runtime-api.md), [Conversations](runtime/chat-sessions.md), [Agent runtime](runtime/agent-runtime.md), [Events](runtime/events.md)                                                      |
| Connecting an ACP client to Hecate          | [ACP agent](runtime/acp.md), [Agent runtime](runtime/agent-runtime.md), [Events](runtime/events.md)                                                                                                           |
| Building or using coding-agent integrations | [Coding agents](runtime/external-agents.md), [ACP agent](runtime/acp.md), [Runtime API](runtime/runtime-api.md), [Events](runtime/events.md), [MCP integration](runtime/mcp.md)                               |
| Changing the codebase                       | [Architecture](contributor/architecture.md), [Development](contributor/development.md), [Pre-1.0 roadmap](contributor/beta-roadmap.md), [`docs-ai/`](../docs-ai/README.md), [Release](contributor/release.md) |
| Planning future behavior                    | [Design records](design/), especially the relevant lifecycle bucket before implementation starts.                                                                                                             |
| Working as an AI agent                      | [`AGENTS.md`](../AGENTS.md), [`docs-ai/README.md`](../docs-ai/README.md), then the relevant `docs-ai/skills/*/SKILL.md`.                                                                                      |

## Operator Guides

| Doc                                                            | What it answers                                                                                                |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [Deployment](operator/deployment.md)                           | Docker, binary install, image pinning, storage backends, rate limits, lost-token recovery.                     |
| [Desktop app](operator/desktop-app.md)                         | Native bundles, tested-platform status, first-launch warnings, platform data dirs, sidecar lifecycle, roadmap. |
| [Mobile companion](operator/mobile-app.md)                     | iOS/Android Cloud-client architecture, auth boundary, build commands, and honest alpha limits.                 |
| [Projects](operator/projects.md)                               | Project setup, roots/worktrees, assignments, reviews, handoffs, evidence, and V1 boundaries.                   |
| [Security](operator/security.md)                               | Local-first threat model, runtime boundaries, workspace safety, approvals, secrets, and advisory handling.     |
| [Connected apps](operator/connected-apps.md)                   | Teammate accounts, optional personal reads, approvals and credential storage for Slack, Gmail and Calendar.    |
| [Providers](operator/providers.md)                             | Built-in provider presets, custom endpoints, credentials, model discovery, health, circuit breaking.           |
| [Desktop updater signing](operator/desktop-updater-signing.md) | Tauri updater signing key custody and release integration.                                                     |
| [macOS signing](operator/macos-signing.md)                     | Developer ID, notarization, and maintainer-side macOS release signing setup.                                   |
| [Known limitations](operator/known-limitations.md)             | The honest alpha boundary: API/schema stability, sandbox limits, desktop gaps, deployment scope.               |

## Runtime References

| Doc                                         | What it answers                                                                                                                           |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [Runtime API](runtime/runtime-api.md)       | `/hecate/v1/tasks/*`, Task Schedules, `/hecate/v1/chat/*`, approvals, Run streaming, queue/lease semantics, health/discovery endpoints.   |
| [Agent runtime](runtime/agent-runtime.md)   | `agent_loop` configuration, built-in tools, stdout/stderr handling, system prompt layers, approvals, cost ceiling, retry-from-model-call. |
| [Conversations](runtime/chat-sessions.md)   | Teammate profiles, project conversations, workspace reuse, task-backed turns, approvals, queued prompts, and existing sessions.           |
| [Coding agents](runtime/external-agents.md) | Installed coding agents in Teammates, executable trust, sign-in, session persistence, and troubleshooting.                                |
| [ACP agent](runtime/acp.md)                 | `hecate acp serve`: use Hecate's native task runtime from an ACP-capable editor or client over local stdio.                               |
| [Events](runtime/events.md)                 | Implemented event names, payloads, stdout/stderr stream chunks, and when each is emitted.                                                 |
| [MCP integration](runtime/mcp.md)           | Hecate as an MCP server and external MCP servers as task tools.                                                                           |
| [Sandbox](runtime/sandbox.md)               | Per-call subprocess execution, policy validation, env sanitisation, output cap, timeout, and OS wrappers.                                 |
| [Telemetry](runtime/telemetry.md)           | OpenTelemetry traces, metrics, logs, response headers, local trace view, runtime stats, retention.                                        |

## Contributor Docs

| Doc                                            | What it answers                                                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| [Architecture](contributor/architecture.md)    | Gateway flow, orchestrator and scheduler responsibilities, task-runtime queue/lease model, agent model-call cycle, storage tiers.     |
| [Development](contributor/development.md)      | Go + Bun + just + Rust/Cargo setup, local dev, test ladder, screenshot tooling, package map.                                          |
| [Release](contributor/release.md)              | Versioning, verification gate, release script, image build, recovery, release-note shape.                                             |
| [Pre-1.0 roadmap](contributor/beta-roadmap.md) | Stable v0.x releases, the v1 quality bar, core runtime work, view-by-view UX order, cleanup/refactoring, and branch/release workflow. |
| [`docs-ai/`](../docs-ai/README.md)             | Vendor-neutral agent guidance: workflow, verification, skills, task recipes.                                                          |

## Design Records

Design records are not runtime contracts. They say what is proposed, accepted,
candidate-shaped, already implemented, or intentionally parked.

| Bucket                             | Meaning                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------ |
| [Proposals](design/proposals/)     | Direction is written down, but implementation has not started or is only partial.          |
| [Accepted](design/accepted/)       | Direction is agreed for alpha, with implementation either partial or ongoing.              |
| [Candidates](design/candidates/)   | Some implementation exists, but the wire/payload shape is not stable.                      |
| [Implemented](design/implemented/) | Work landed; the record remains as design history. Current behavior lives in runtime docs. |
| [Parking lot](design/parking-lot/) | Future or experimental ideas that should not drive implementation by themselves.           |

Start with the [design index](design/) before changing projects, context,
memory, workflow runbooks, event contracts, artifact contracts, external-agent
adapters, or other cross-cutting runtime behavior.

## External Entry Points

- [`.env.example`](../.env.example) — minimal first-run environment knobs.
- [`SECURITY.md`](../SECURITY.md) — supported versions and vulnerability reporting.
- [`AGENTS.md`](../AGENTS.md) — contributor and AI-agent orientation.
- [`CONTRIBUTING.md`](../CONTRIBUTING.md) — contribution workflow.
