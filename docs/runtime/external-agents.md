# Coding agents

<a id="external-agents"></a>

You can start with a coding agent without adding a model provider. See the
[quick start](#quick-start-from-the-operator-ui) to choose an app and a folder.
For Hecate Tasks or other teammates, connect a model with tool support.
Choose **Cloud model** or **Local model** during setup, or open
**Connections → Add provider** later.

From **Teammates**, Hecate supervises Codex, Claude Code,
Grok Build, Gemini CLI, DeepSeek Harness and Mistral Vibe through ACP. The built-in
Codex and Claude Code adapters launch their vendor CLIs as the operator's OS user. Grok Build,
Gemini CLI, DeepSeek Harness and Mistral Vibe expose ACP directly and run as supervised child processes.

Hecate sends prompts over ACP, records transcripts and diagnostics, handles
approvals and shows Git diffs. The CLI uses its own credentials and account.
Hecate's `/v1` model gateway handles model provider requests separately.

Each submitted coding agent turn has one stable `turn_id`, shared by its
durable user and assistant messages and repeated in assistant context refs.
Coding agent turns do not create Hecate Tasks or Runs, so their messages do
not carry `run_id`. Clients must not reinterpret an older or unrelated
`run_id` as a Chat Turn identity when `turn_id` is absent.

With `HECATE_BACKEND=sqlite` or `postgres`, Hecate keeps the transcript and the
agent's native ACP session id. After restart, Hecate asks the agent to restore
the session with `session/load` on v1 or `session/resume` on v2 and DeepSeek
Harness. Hecate does not replay the transcript to the provider. Durable or
unknown native session scopes fail closed when restoration fails. For a
process-scoped ID, Hecate persists a replacement and shows the recovery
before sending the first prompt after restart.

Some command-backed adapters can load a host-known id before the provider has
actually created the matching native conversation. A supporting adapter reports
that exact prompt failure as `native_session_missing` without retrying.
A v2 idle error follows prompt insertion and never authorizes a resend.
For v1 recovery, Hecate requires the command bridge's exact outer
start/failed-finish lifecycle with no provider output, inner tool, diff or
unknown update. Hecate then derives replacement authority from its
durable pre-turn transcript through the chat application boundary. HTTP
handlers do not interpret transcript evidence. Hecate may
replace the native id only when every earlier assistant turn failed or was
cancelled without agent output, completed tools, file changes, or compacted
history. Hecate creates one fresh ACP session, persists its native id, shows a
`session_recovery` activity, and only then retries the same prompt once. File
inputs are rebuilt through the normal live-capability and private-staging path
for that retry. Any established or ambiguous history keeps the old native id
and surfaces an actionable failure instead.

When a turn fails, look for a recovery action in the transcript:

- **Review app** opens the agent's row in Connections if approval is missing
  or the executable changed. Review the current path and fingerprint before
  deciding whether to approve it.
- **Open setup** or **Open sign-in settings** takes you to the same row for
  installation, remote credential, or agent sign-in problems. Agent sign-in
  is separate from Hecate's model provider credentials.
- If the native conversation is gone, choose **New chat** to start a separate
  conversation. The existing Hecate transcript stays available.

Opening the row does not run a check, sign in, approve the app, or resend a
prompt. These notices describe a past failure, not current readiness. Older
messages and unclassified failures may have no shortcut. See the trace and
raw diagnostics when available.

```mermaid
flowchart LR
    Start["Start ACP session"] --> Stored{"Stored native id?"}
    Stored -->|"no"| Prompt["Prompt ACP session"]
    Stored -->|"yes"| Load["Restore with session/load or session/resume"]
    Load -->|"success"| Prompt
    Load -->|"process-scoped failure"| ProcessFresh["Create fresh ACP session"]
    ProcessFresh --> ProcessPersist["Persist replacement native id"]
    ProcessPersist --> Prompt
    Load -->|"durable or unknown failure"| LoadClosed["Keep native ID on load failure"]
    Prompt -->|"Harness fails or stops"| Stop["Close the worker without retrying"]
    Prompt -->|"v2 idle failure"| NoRetry["Report the failure without resending"]
    Prompt --> Missing{"V1 adapter proves native session missing?"}
    Missing -->|"no"| Result["Return normal result or failure"]
    Missing -->|"yes"| History{"Durable transcript proves no successful agent turn?"}
    History -->|"no / ambiguous"| Closed["Fail closed; keep native id and history"]
    History -->|"yes"| Fresh["Create replacement ACP session"]
    Fresh --> Persist["Persist replacement native id"]
    Persist --> Retry["Retry prompt once with rebuilt file blocks"]
    Closed --> Guidance["Show New chat guidance and keep this transcript"]
    Result -->|"Recognized setup failure"| Setup["Offer navigation to Connections"]
```

The built-in Go Codex and Claude Code adapters use command-backed sessions today.
Both support in-memory `session/load` / `session/resume` / `session/fork` while
the Hecate runtime is alive, and later prompt commands receive a bounded
transcript prelude for multi-turn continuity. Claude Code adapter
`v0.1.0-alpha.12` also uses Claude-native UUID session ids with
`claude --session-id`, so Hecate can reload a stored Claude native session id
after a Hecate restart. Codex does not yet claim vendor-native durable history
across Hecate restarts; if a load is stale, Hecate falls back to a fresh native
session. Hecate compiles adapter module versions into its binary and treats
versions older than `v0.1.0` as outside the tested range because the stable
release line is the first supported floor that includes
the current continuity, permission-control, structured stream, session metadata,
external MCP handoff surface, ACP authenticate/logout mapping, prompt auth
failure/stop-reason classification, local-login environment contract,
`session/close` cleanup behavior, structured tool output preservation,
permission-outcome, rejected-tool-result, post-cancel stream, MCP
permission-label hardening, sparse Codex tool-completion metadata carry-over,
real-provider stdio MCP smoke coverage, and current prompt permission
selectors.
The `v0.1.0-alpha.8` adapters added supported Codex and Claude Code JSON stream
translation into ACP assistant-message, thought, tool-call, tool-result, and
usage updates, so Hecate can render External Agent activity without exposing raw
JSONL output in the chat transcript. The `v0.1.0-alpha.9` adapters added
config-option update notifications and richer command-backed `session/list`
metadata. The `v0.1.0-alpha.10` adapters also publish ACP
`session_info_update` notifications with command-backed session title and
updated-time metadata. Codex adapter `v0.1.0-alpha.11` adds the advertised
`/review` command backed by `codex review --uncommitted`, and
`v0.1.0-alpha.12` adds an ACP config option that maps normal Codex turns to
`codex exec --search` when enabled, and `v0.1.0-alpha.13` propagates
session-level stdio/HTTP MCP server config into Codex CLI config overrides.
Codex adapter `v0.1.0-alpha.14` also advertises `/init` through the normal
`codex exec` prompt path so operators can ask Codex to inspect the workspace and
create or update repository agent instructions from Hecate.
Codex adapter `v0.1.0-alpha.15` classifies more provider-native tool updates as
ACP tool kinds, including file, web/fetch, MCP, image, plan, TODO, goal, and
review updates, so the External Agent transcript can show those activities more
clearly.
Codex adapter `v0.1.0-alpha.16` maps ACP `logout` to the native `codex logout`
command.
Codex adapter `v0.1.0-alpha.17` maps ACP `authenticate` to the native
`codex login` command.
Codex adapter `v0.1.0-alpha.18` pins the shared Go ACP adapter kit to its
first tagged alpha release.
Codex adapter `v0.1.0-alpha.19` classifies prompt command auth failures as ACP
authentication-required errors so Hecate can surface the login action instead of
a generic prompt command failure.
Codex adapter `v0.1.0-alpha.20` propagates terminal stop reasons from the
structured Codex stream so Hecate can show actionable stops such as token limits
or refusals in the chat activity timeline.
Codex adapter `v0.1.0-alpha.21` maps parsed Codex stream permission requests to
ACP `session/request_permission`, so Hecate can record and resolve adapter tool
approvals instead of silently auto-continuing parsed permission events.
Codex adapter `v0.1.0-alpha.22` keeps first-party CLI local-login detection
visible to the spawned Codex process while retaining the sanitized adapter
environment, and the release is covered by the opt-in real CLI smoke suite.
Codex adapter `v0.1.0-alpha.23` classifies native Codex HTTP 401 prompt
failures as ACP authentication-required errors so Hecate can surface the login
action instead of a generic prompt command failure.
Codex adapter `v0.1.0-alpha.24` removes a stale Codex CLI approval flag that is
not accepted by current Codex CLI releases; command approvals continue through
Codex sandbox behavior and parsed permission-request events.
Codex adapter `v0.1.0-alpha.25` cancels active command-backed work and frees
in-memory command session state when Hecate closes the ACP session.
Codex adapter `v0.1.0-alpha.26` preserves structured Codex tool output in ACP
tool updates so Hecate can keep rendering detailed command/file/tool results.
Codex adapter `v0.1.0-alpha.27` hardens ACP permission outcomes so selected
options must match an adapter-offered option, and expands source-shaped
permission-request parsing for option aliases and defaults.
Codex adapter `v0.1.0-alpha.28` preserves MCP permission request labels as
`server/tool` when the Codex stream includes MCP server and tool fields.
Codex adapter `v0.1.0-alpha.29` marks denied, rejected, blocked, timed-out,
interrupted, and aborted provider tool results as failed ACP tool updates, and
uses the shared command bridge guard that drops stream chunks delivered after a
prompt has been cancelled.
Codex adapter `v0.1.0-alpha.30` advertises stable ACP session capabilities for
list, resume, close, delete, and additional directories during initialization,
so hosts can discover the supported lifecycle surface without probing calls.
Codex adapter `v0.1.0-alpha.31` adds GitHub artifact attestations for release
archives and documents the stable-readiness parity gate that remains before a
stable adapter tag.
Codex adapter `v0.1.0-alpha.32` adds an ACP approval-policy config selector,
including explicit bypass mode, and expands the opt-in real CLI smoke suite to
verify a local stdio MCP echo tool call.
Codex adapter `v0.1.0-alpha.33` carries tool title/kind metadata from start
events onto sparse completion updates, so Hecate can keep rendering MCP and
provider tool timeline entries with stable labels even when the completion event
only carries the result payload.
Codex adapter `v0.1.0` is the stable supported floor for Hecate's embedded Codex
adapter path. It keeps the alpha.33 behavior, pins the shared ACP adapter kit to
its first stable release, and documents draft ACP RFD work as non-blocking
future work.
Claude Code adapter `v0.1.0-alpha.11` adds command-backed stdio/HTTP MCP server
config propagation into Claude `--mcp-config`, and `v0.1.0-alpha.12` adds
Claude-native `--session-id` reload after adapter restarts. Early alpha releases
also supplied a small adapter-maintained set of prompt suggestions.
Claude Code adapter `v0.1.0-alpha.15` exposes Claude Code's
`bypassPermissions` permission mode as an ACP session config option for
operators who intentionally want the full-access Claude Code boundary.
Claude Code adapter `v0.1.0-alpha.16` classifies more provider-native tool
updates as ACP tool kinds, including web/fetch, task, and memory updates, so the
External Agent transcript can show those activities more clearly.
Claude Code adapter `v0.1.0-alpha.17` advertises additional prompt-backed
commands (`/compact`, `/debug`, `/run`, and `/verify`) so Hecate can show them
in the External Agent command picker.
Claude Code adapter `v0.1.0-alpha.18` maps ACP `logout` to the native
`claude auth logout` command.
Claude Code adapter `v0.1.0-alpha.19` maps ACP `authenticate` to the native
`claude /login` command.
Claude Code adapter `v0.1.0-alpha.20` pins the shared Go ACP adapter kit to its
first tagged alpha release.
Claude Code adapter `v0.1.0-alpha.21` classifies prompt command auth failures
as ACP authentication-required errors so Hecate can surface the login action
instead of a generic prompt command failure.
Claude Code adapter `v0.1.0-alpha.22` propagates terminal stop reasons from the
structured Claude result stream so Hecate can show actionable stops such as turn
limits or refusals in the chat activity timeline.
Claude Code adapter `v0.1.0-alpha.23` maps parsed Claude Code stream permission
requests to ACP `session/request_permission`, so Hecate can record and resolve
adapter tool approvals instead of silently auto-continuing parsed permission
events.
Claude Code adapter `v0.1.0-alpha.24` keeps first-party CLI local-login
detection visible to the spawned Claude process while retaining the sanitized
adapter environment, and the release is covered by the opt-in real CLI smoke
suite.
Claude Code adapter `v0.1.0-alpha.25` resumes established or host-adopted native
Claude sessions with `claude --resume`, while keeping `claude --session-id` for
fresh session creation, so follow-up turns continue the same Claude session
without hitting native session locks.
Claude Code adapter `v0.1.0-alpha.26` cancels active command-backed work and
frees in-memory command session state when Hecate closes the ACP session.
Claude Code adapter `v0.1.0-alpha.27` preserves structured Claude Code tool
output in ACP tool updates so Hecate can keep rendering detailed
command/file/tool results.
Claude Code adapter `v0.1.0-alpha.28` hardens ACP permission outcomes so
selected options must match an adapter-offered option, and expands
source-shaped permission-request parsing for option aliases and defaults.
Claude Code adapter `v0.1.0-alpha.29` preserves MCP permission request labels
as `server/tool` and infers MCP permission kind from typed MCP payloads.
Claude Code adapter `v0.1.0-alpha.30` marks denied, rejected, blocked,
timed-out, interrupted, aborted, and non-zero-exit provider tool results as
failed ACP tool updates, and uses the shared command bridge guard that drops
stream chunks delivered after a prompt has been cancelled.
Claude Code adapter `v0.1.0-alpha.31` advertises stable ACP session
capabilities for list, resume, close, delete, and additional directories during
initialization, so hosts can discover the supported lifecycle surface without
probing calls.
Claude Code adapter `v0.1.0-alpha.32` adds GitHub artifact attestations for
release archives and documents the stable-readiness parity gate that remains
before a stable adapter tag.
Claude Code adapter `v0.1.0-alpha.33` expands the opt-in real CLI smoke suite
to verify a local stdio MCP echo tool call, delimits Claude's variadic
`--mcp-config` option before prompt text, and preserves provider tool metadata
on matching result updates.
Claude Code adapter `v0.1.0` remains the minimum stable compatibility baseline
for Hecate's embedded Claude Code adapter path. Hecate embeds Claude Code adapter
`v0.3.1`, which replaces the early fixed suggestion list with a live Claude CLI
command catalog: the adapter discovers a provider-owned bare/minimal inventory
and publishes it as an ACP replacement snapshot. Hecate therefore does not
promise that a particular slash command, alias, workspace skill, or plugin
command is available; it renders only what the installed provider actually
advertises. The `v0.1.0` release keeps the alpha.33 behavior, pins the shared
ACP adapter kit to its first stable release, and documents draft ACP RFD work as
non-blocking future work.

<a id="supported-external-agents"></a>

## Supported coding agents

| External agent   | How Hecate starts it                   | Local auth mode                                         | Remote-safe auth mode                            |
| ---------------- | -------------------------------------- | ------------------------------------------------------- | ------------------------------------------------ |
| Codex            | Built-in adapter -> `codex` CLI        | Operator-owned Codex CLI auth visible to the adapter    | `OPENAI_API_KEY` or `CODEX_API_KEY`              |
| Claude Code      | Built-in adapter -> `claude` CLI       | Operator-owned Claude Code login visible to Claude Code | `ANTHROPIC_API_KEY`                              |
| Grok Build       | `grok --no-auto-update agent stdio`    | Operator-owned Grok login visible to `grok`             | `XAI_API_KEY` or Hecate's `PROVIDER_XAI_API_KEY` |
| Gemini CLI       | `gemini --acp --approval-mode default` | Eligible Gemini Code Assist login or `GEMINI_API_KEY`   | `GEMINI_API_KEY`                                 |
| DeepSeek Harness | `dsh --profile acp`                    | Harness ACP profile or `DEEPSEEK_API_KEY`               | Local only                                       |
| Mistral Vibe     | `vibe-acp`                             | Vibe sign-in or `MISTRAL_API_KEY`                       | Local only                                       |

### Mistral Vibe

1. Install the [Vibe CLI](https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides)
   on the computer running Hecate. It provides `vibe-acp`. The tested version
   is 3.2.9. Run `vibe --setup` in Terminal to choose an account or API key.
   See [Vibe authentication](https://docs.mistral.ai/vibe/code/cli/api-keys-profiles)
   for account and key precedence. The Mistral cloud model connection and
   `PROVIDER_MISTRAL_API_KEY` are separate.
2. In **Teammates → Coding agent**, choose **Review** for **Mistral Vibe**.
   Check the executable and approve it if you trust the installation. For a
   script, approval covers the launcher only. It cannot verify Python or the
   installed packages. **Check** is optional.
3. Choose Vibe and a trusted folder, then send a message. **Stop** requests
   cancellation. When reopening a saved conversation, Hecate asks Vibe to
   load its native session. If that fails, the Hecate transcript remains.

Hecate requests `ask` as Vibe’s default policy and asks Vibe to disable
auto-approve mode, telemetry, tracing and experiments. It passes through the
host’s tool, agent and skill filters, disabled plugins, strict config and
client hook opt-out flags, and `VIBE_OUTSIDE_WORKDIR=deny`. Managed Vibe
settings can take precedence. Verify the active mode and tool settings, especially
when resuming a session or using a custom Vibe agent.

Hecate limits Vibe permission requests to a single operation. For a request
that gives only a tool ID, Hecate matches it to the active turn. Subagent
requests carry their own tool details. Hecate declines unmatched references
and requests to extend access outside the workspace. Vibe
can also run its own tools under its own settings. Review those settings
and the project’s configuration before using Vibe. Hecate does not sandbox
Vibe or intercept every action.

Vibe is local only. Remote requests cannot start it, even with an API key
or personal remote logins enabled. On a desktop that accepts remote
connections, Vibe conversations and approvals stay local. Hecate does not
bundle Vibe.

### Gemini CLI

For a supervised coding session, install [Gemini CLI](https://github.com/google-gemini/gemini-cli)
on the runtime host. Check that `gemini --help` lists [native ACP](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md).
The tested CLI baseline is 0.74.1. The desktop app and the **Google Gemini**
model provider do not supply this executable.

1. Run `gemini` in Terminal with an eligible Code Assist account, or supply
   `GEMINI_API_KEY` to the process starting Hecate. See
   [Google's account transition notice](https://geminicli.com/) before choosing
   a login. Personal free, Pro and Ultra logins no longer serve CLI requests.
   Hecate never maps `PROVIDER_GEMINI_API_KEY` or saved provider keys to the CLI.
2. In **Connections**, review and approve the discovered launcher. For an npm
   script, approval covers the launcher only. It cannot verify Node, imported
   packages or the publisher. **Check** is optional.
3. In **Teammates**, choose **Gemini CLI** and a trusted
   folder. Gemini owns its model, account and local execution. Hecate uses
   the default approval mode, presents ACP permission requests, and forwards
   Stop. The CLI may still use its own settings, local files and tool policy.
   On restart Hecate requests `session/load` and keeps the existing transcript
   if loading fails.

For Personal or project teammates, add a tool-capable model in **Connections**
instead. A CLI session cannot act as a roster member.

### DeepSeek Harness

1. Install the [official CLI](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/README.md)
   on the local runtime host. The tested release is
   `@deepseek-ai/dsh@0.4.0-rc.1`, which requires Node `^24.22.3 || >=26.13.1`.
   Make both `dsh` and Node available to Hecate. Hecate does not download the CLI.
2. Configure the [Harness ACP profile](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)
   or set `DEEPSEEK_API_KEY` in the environment that starts Hecate. The
   DeepSeek model connection and its gateway key are separate. A model
   request can incur charges on the account used by Harness.
3. In **Connections → Coding agents**, review the executable before approving
   it. Other tools also use the name `dsh`. With an npm launcher the
   fingerprint covers the launcher only. Review Node, installed packages
   and profile plugins separately.
4. Choose **DeepSeek Harness** in setup or **Teammates** and pick a trusted
   folder. **Check** is optional. It verifies the native ACP handshake and
   resume support without creating a session log. Model access is checked
   on the first message.

Before sending a message, check which account the runtime user has configured
under `~/.dsh`. Hecate does not forward a custom `DSH_HOME`. In the
[shipped profile](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/bundle/base/cordis.patch.yml),
managed credentials take precedence over `DEEPSEEK_API_KEY`, followed by
the project's `.env` and the Harness home's `.env`.

The default profile allows workspace writes and asks for escalations.
Set `DSH_PERMISSION_MODE=read-only` before starting Hecate for a stricter
default on new sessions. Saved sessions can retain their own permission
preset, and custom profiles can change these defaults. Hecate filters
other permission environment overrides and sets
`DSH_TELEMETRY_DISABLED=1` for the supervised process.

Harness runs its own tools on your machine. Hecate shows one-time decisions
for permission requests that match a live tool call in the same turn and
session. It does not expose ACP terminal callbacks to Harness. The CLI may
run other operations under its own profile policy.

Hecate resumes the saved session with the original profile and workspace.
Closing a conversation leaves Harness-owned logs intact. If a request fails
or you stop it, Hecate closes that worker without an automatic retry. Check
the workspace and Harness session before sending the same request again.
The agent may already have queued or acted on it.

Harness is available on local runtimes only. Remote access stays disabled
even with personal remote logins enabled.

### Grok Build

Install the [Grok Build CLI](https://docs.grok.com/build/overview) on the
runtime host. Sign in with `grok login`, refresh **Connections**, and review
the executable before approving it. Start a new **Grok Build** conversation
to use [its ACP mode](https://docs.grok.com/build/cli/headless-scripting#acp).

Hecate passes `--no-auto-update` when starting Grok Build over ACP so the CLI
doesn't update itself during a managed launch. Update it separately, then
review and approve the new executable identity in **Connections**.

## Install and discovery

Hecate embeds its owned ACP integrations, not a desktop copy of each provider
CLI. Bare-binary, source, web, and desktop deployments use the provider CLI
installed on the runtime host. The published Docker runtime image is the
exception. It includes selected pinned CLIs. Supply Gemini CLI, DeepSeek Harness and Mistral Vibe separately.

Catalog discovery first resolves the provider command from the Hecate process's
`PATH`, then checks a small allowlist of standard installer locations:

| External agent                  | Additional locations Hecate recognizes                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex                           | `CODEX_INSTALL_DIR`, `~/.local/bin`, Homebrew/Linuxbrew, Volta, Unix npm/pnpm, and the Codex/ChatGPT macOS app bundles; on Windows, the native installer directory and standard WinGet links |
| Claude Code                     | `~/.local/bin`, legacy `~/.claude/local`, Homebrew/Linuxbrew, Volta, and Unix npm/pnpm locations; on Windows, the native installer directory and standard WinGet links                       |
| Grok Build                      | `GROK_BIN_DIR`, `$GROK_HOME/bin`, `~/.grok/bin`, `~/.local/bin`, `/usr/local/bin`, and the system or per-user macOS Grok Build app bundle                                                    |
| Gemini CLI and DeepSeek Harness | `~/.local/bin`, Volta, Unix npm/pnpm, `~/.bun/bin`, Homebrew and Linuxbrew                                                                                                                   |
| Mistral Vibe                    | `~/.local/bin`, Homebrew, Linuxbrew and `/usr/local/bin`. On Windows, `%USERPROFILE%/.local/bin/vibe-acp.exe`.                                                                               |

Package managers and version managers with arbitrary per-version directories
remain supported when their active command is on `PATH`. Grok Build
discovery looks for `grok`. A generic `agent` command cannot identify a
specific provider.

Environment-provided install roots must be absolute; unset, blank, relative, or
unknown placeholders are ignored. Hecate preserves the selected invocation
path, resolves any symlink only to validate that its target is a regular
executable file, and launches through the original path so `argv[0]`-dispatch
version managers continue to work.

Windows external agents currently require a native `.exe`. Hecate rejects
`.cmd`, `.bat`, `.ps1`, and other launcher forms because direct ACP launch does
not invoke a command shell or accept an unmeasured wrapper/interpreter layer.
Native direct peers are started suspended and assigned to Hecate's kill-on-close
Job Object before provider code runs.

`GET /hecate/v1/agent-adapters` and the compatibility `GET
/hecate/v1/agent-adapters/{id}/health` only resolve and inspect these paths.
Both are passive; the catalog also measures the selected executable identity,
while the compatibility health response reports path lookup state only. Neither
runs `--version`, auth commands, help/model discovery, or ACP. Opening Teammates or
Connections therefore does not execute a newly discovered app. When an eligible
path is found, the app is **Available** but requires explicit identity approval
before Hecate may run it. This passive result does not claim that its account,
version, ACP implementation, publisher, or behavior is trustworthy.

After approval, choose **Send** during setup or use the sidebar action
for your agent, such as **New Claude Code chat**. The sidebar action
prepares a session without sending your draft. Both paths revalidate the
executable, perform ACP `Initialize` and create the session.
Direct ACP peers start during that setup; embedded bridges may run bounded
provider discovery without sending a prompt. In particular, the Claude bridge
can start a short-lived `--bare` command-catalog process during session setup.
The prompt-serving vendor invocation and prompt-time auth result can remain
deferred until the first message. **Check**, authentication, and logout also
execute the selected app and require the same approval.

### Executable identity approval

The catalog's `executable_trust` object has four states:

| State         | Meaning                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------- |
| `unavailable` | Hecate could not find or measure the app, or its trust store is unavailable.                  |
| `unapproved`  | A current identity was measured, but this runtime host and adapter have no matching approval. |
| `approved`    | The current identity matches the stored approval.                                             |
| `changed`     | The installed app no longer matches the approved identity.                                    |

Connections shows the canonical path, shortened SHA-256 fingerprint, file
identity, mode and size, coverage, launcher chain when present, and publisher evidence. Publisher verification is
not implemented in V1, so the publisher status is `unavailable`. Approval means
only “allow this measured identity to run”; it does not certify that the app is
safe, malware-free, or from the expected vendor.

`coverage="binary"` measures the selected native executable bytes.
`coverage="launcher_only"` means the selected script, Volta shim, or other
launcher can dispatch another mutable interpreter or program. Hecate records
the observed launcher chain, but approval covers the measured launcher bytes,
not the complete downstream chain. Keep provider CLIs and their launcher trees
in directories writable only by the trusted runtime user.

Approval is an explicit compare-and-swap operation. Connections sends the
reviewed `identity_token` to
`PUT /hecate/v1/agent-adapters/{id}/executable-trust`; Hecate ignores client
paths and digests, re-resolves and re-measures server-side, and rejects a stale
token. The decision is scoped to the runtime host plus adapter and is stored in
the configured Hecate backend: memory is process-local, while SQLite and
Postgres survive restart. `DELETE` on the same route revokes it. Authenticated
remote operators may approve or revoke the app on the supervised runtime host;
the managed `authenticate` action remains local-only.

Hecate revalidates the approved identity at every process-start boundary:
explicit checks, version/auth/help/model diagnostics, authenticate/logout,
direct ACP peers, and every provider CLI process started by an embedded adapter,
including launches deferred until a prompt. `unapproved` and `changed` fail
with stable `409` errors; an unavailable measurement fails with `503`.
Revocation blocks future launches but does not promise to kill a direct ACP peer
that is already running—close or stop that session separately.

The final check holds a process-local lease across child start, preventing a
concurrent Hecate approval or revocation from crossing it. V1 still executes a
path rather than a pinned open file handle, so another process running as the
same OS user can replace the path in the small interval between final
measurement and OS exec. Executable approval narrows accidental or unexpected
replacement; it is not a complete same-user TOCTOU defense.

## Hecate ACP Capability Contract

`GET /hecate/v1/agent-adapters` includes a `capabilities` array for each
adapter. This is Hecate's contract for the surfaces it knows how to supervise;
each real chat session's fresh ACP `Initialize` decides which live features are
available to that session. An operator-triggered Connections check reports what
its own disposable session advertised, but it is not launch authority for a
later chat.

| Capability          | Catalog status                                                                                    | What Hecate does                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt_session`    | `supported`                                                                                       | Starts, reuses, and closes ACP sessions; missing-native recovery is one fail-closed, transcript-authorized retry after the replacement id is durable.                      |
| `structured_stream` | `supported`                                                                                       | Converts ACP assistant messages, thoughts, tool calls/results, terminal rows, usage, and stop reasons into External Agent activity.                                        |
| `cancel`            | `supported`                                                                                       | Sends operator stop/cancel through the ACP session boundary and ignores late stream chunks after cancellation.                                                             |
| `permissions`       | `supported`                                                                                       | Routes requests to the approval coordinator. Harness accepts only one-time decisions.                                                                                      |
| `mcp_servers`       | `supported`                                                                                       | Passes configured stdio/HTTP MCP servers on ACP session creation and restore.                                                                                              |
| `config_options`    | `adapter_dependent`                                                                               | Renders and persists agent-owned model, effort, mode, and similar selectors when the adapter reports them.                                                                 |
| `terminal_rpc`      | `operator_opt_in` except Harness (`not_supported`)                                                | Enables ACP terminal callbacks only when the operator opts in with `HECATE_AGENT_ADAPTER_TERMINALS=1`; remote runtime also requires `HECATE_REMOTE_ALLOW_ACP_TERMINALS=1`. |
| `authenticate`      | `supported` for Codex and Claude Code, `not_supported` for Harness, otherwise `adapter_dependent` | Calls ACP `agent-login` only when the live adapter advertises that method.                                                                                                 |
| `logout`            | `supported` for Codex and Claude Code, `not_supported` for Harness, otherwise `adapter_dependent` | Calls ACP `auth.logout` only when the live adapter advertises logout.                                                                                                      |

Connections renders this matrix as compact chips on each adapter row. If a
Connections check succeeds, its ACP `Initialize` capabilities override the
static login and logout expectation for that checked row so the UI does not
show actions the inspected session did not advertise. A subsequent chat still
uses the capabilities from its own fresh initialization.

The Docker runtime image includes selected agent CLIs, while the
Hecate-owned ACP adapters are compiled into the Hecate binary. Local/self-host
Docker deployments can therefore use External Agents without installing extra
adapter executables at runtime. Bare binary and desktop deployments use the
vendor agent CLIs installed on the operator's machine. Local launches resolve
each provider CLI from the adapter catalog's direct command and allowlisted
standard locations. For Gemini CLI and DeepSeek Harness in a local desktop session, Hecate
appends the launcher's directory to the child search path if it contains
Node. If Node is elsewhere, make it available on the runtime's `PATH`.
Windows requires a native executable, so an npm `.cmd` shim alone is
insufficient. For the embedded adapters Hecate prepends
only the resolved executable directory to the adapter's sanitized `PATH`, so a
desktop launch can use common per-user installations such as `~/.local/bin` or
`~/.volta/bin` without importing a login shell environment. Remote runtimes keep
their separate fail-closed credential and process-environment policy.

## Credential and account boundaries

The selected external agent owns its model/runtime/account relationship:

- Hecate does not call vendor SDKs or model APIs directly for External Agent sessions.
- Hecate does not proxy, pool, resell, or bypass external-agent credentials,
  accounts, credits, or vendor policy.
- Hecate does not store External Agent credentials. The local agent process reads the
  operator's local CLI login files and environment.
- Local CLI login files remain owned by the upstream CLI. Do not copy them
  between users or machines.
- Remote runtimes use vendor-supported API-key style credentials by default.
  Runtime-local browser login state is only considered when explicitly enabled
  for a one-person personal remote runtime.
- External Agent vendors may restrict or forbid shared/account-delegated use of
  browser or CLI login state. Hecate does not interpret, bypass, or relax those
  terms; check the vendor-supported auth mode for the way you deploy.

When `HECATE_REMOTE_RUNTIME_MODE=1`, External Agent launches fail closed unless
the selected adapter has a declared remote-safe credential mode and the matching
environment variable is present. The bundled CLIs do not make personal
browser login state sufficient for remote mode by default. Runtime-local CLI
login state is ignored for this decision unless the personal remote opt-in below
is enabled. The runtime accepts API-key style
credentials for Codex (`OPENAI_API_KEY` / `CODEX_API_KEY`), Claude Code
(`ANTHROPIC_API_KEY`), Gemini CLI (`GEMINI_API_KEY`) and Grok Build
(`XAI_API_KEY`, or `PROVIDER_XAI_API_KEY` bridged to `XAI_API_KEY` only for
Grok). Login tokens such as `CODEX_AUTH_TOKEN` and `ANTHROPIC_AUTH_TOKEN`
are local-only for this policy. Remote-mode provider CLI
processes also get an ephemeral `HOME` / XDG config directory instead of the
runtime process home.

Single-user personal remote runtimes can deliberately opt into runtime-local
External Agent login state with:

```bash
HECATE_PERSONAL_REMOTE_EXTERNAL_AGENT_LOGINS=1
```

Use it only when one human owns the runtime boundary, the runtime home/XDG
directories are on that runtime's persistent volume, and logins are created
inside the runtime, for example from Hecate Terminal or SSH. Keep it unset
unless that ownership boundary is true. Use API keys, team/project credentials,
enterprise tokens, or future vendor auth flows for anything beyond personal
remote use. The `hecate_remote` build tag still strips local-login credential
modes entirely.

This is the same practical boundary used by ACP-capable editors such as
[Zed](https://zed.dev/docs/ai/external-agents): the client supervises a local
agent runtime, while authentication and billing stay with the provider.

## Starting from the sidebar

In the conversation list, expand the note under the new conversation button
to see where Hecate last found the coding agent and when it may start.
Opening the note does not run the app or send a message. If the agent needs
a folder, the note explains what files it can access. Review the app’s
identity and approval status in **Connections**.

## Quick start from the operator UI

Choose **Select** for an available app. **Review** opens its setup in
Connections if it needs attention. Neither action sends a prompt. Your
first message can incur charges on the agent’s account.

![Six installed coding agents, with Select for approved apps and Review for the others](../screenshots/choose-coding-agent.png)

1. On a fresh install, open **Teammates → Coding agent**. Choose **Review**
   beside the app to open **Connections → Coding agents**. Check the app’s
   path, fingerprint and launcher coverage before choosing **Approve app**.
   **Refresh** discovers installed apps without launching them. **Check** is
   optional.
2. Return to **Teammates → Coding agent** and choose **Select** beside the
   approved app. If you already have a model provider, use the new conversation
   menu in **Teammates**.
3. Choose a folder you trust the agent to read or edit. It uses its own
   sign-in and billing.
4. If model, reasoning, or mode controls appear above the message composer,
   choose the values you want. Some controls are launch-time choices and some
   appear after the ACP session is prepared.
5. On first setup, choosing a folder reveals the message box. Write your
   first message and choose **Send** to start the session. You can also start
   a session from the sidebar before writing. Hecate revalidates the approved
   executable and prepares the ACP session before forwarding text or files.
   Direct ACP peers start during session setup. Embedded bridges may run
   bounded provider discovery. The Claude bridge uses a short-lived
   `--bare` process to discover commands. The first message starts any
   deferred vendor process and confirms whether you need to sign in.
6. Optionally attach up to four non-empty files by choosing, dropping, or
   pasting them. Each file can be up to 5 MiB and one turn can carry up to
   12 MiB combined. Hecate uses the live ACP session's supported inline image
   or embedded-resource form when available; otherwise it privately stages the
   file and sends a resource link. The built-in Codex and Claude adapters use
   this secure resource-link form because their CLIs consume attachment paths,
   not inline ACP image/blob bodies. Non-image transcript files are never
   rendered inline and require an explicit **Download** action.
   Resource-link callbacks admit only the exact per-turn files. Body-free stage
   and quarantine namespaces remain denied across later callbacks and turns
   until cleanup proves removal. Absolute, file-URI, and workspace-relative
   spellings share the same fence, which remains held through ordinary
   WorkspaceFS fallback while cleanup registers a quarantine alias before
   rename. Body-free alias redactors remain for the ACP session lifetime, so
   delayed approval requests, command/config updates, and direct config-write
   responses still redact display metadata and drop entries whose protocol
   identifiers or values would change; original typed-update raw records are
   withheld. Built-in command bridges include a resource-link URI only in the
   originating provider command; their bounded transcript retains attachment
   name and MIME metadata and removes URI/path aliases from assistant history
   without replaying the ephemeral path on later turns.
   Hecate also redacts complete
   temporary path aliases and ordinary accumulated ACP chunking from
   operator-visible output, approvals, activities, errors, and late terminal
   previews. Staged-turn raw ACP diagnostics are withheld when present, and
   native close/delete failures retain only fixed classifications and numeric
   codes. These controls are not DLP against a selected agent deliberately
   transforming or segmenting a path. The protected stage reduces accidental
   exposure but is not isolation from another process running as your OS user.
   On macOS, every temporary-path
   mount must be local. On Linux, the canonical temporary path and its ancestor
   mounts must use ext2/3/4, XFS, Btrfs, tmpfs, overlayfs, ramfs, or F2FS. Every
   other model rejects resource-link staging, including NFS, SMB/CIFS, FUSE,
   ZFS, AUFS, eCryptfs, and 9p. If the default path fails, launch Hecate with
   `TMPDIR` on an allowlisted local filesystem whose canonical ancestors also
   pass. If four protected cleanup remnants are already pending for the same
   ACP session, or 16 file turns/remnants already reserve process-wide cleanup
   capacity, another file-bearing turn fails closed until the process janitor
   makes room; text-only turns remain available. Hecate rechecks cancellation
   after the final staged-file identity audit and before prompt dispatch, so a
   cancellation that wins during that audit cleans up without sending the
   resource link. Bounded adapter stderr is retained only for startup failures;
   after initial session and model/config setup succeeds, that buffer is zeroed
   and later stderr is discarded before a prompt can carry file data.
7. If chat creation or the first message fails, or the agent row shows a
   previous check issue, open **Connections**. Review and approve the current
   executable identity, then use **Check** after fixing setup. A check starts a
   temporary ACP process and may execute the selected app to
   diagnose sign-in, subscription, version or startup problems. You can
   start a session and send a message without running **Check**. A successful
   check does not establish that the app is safe.
8. For example, in a Git repository, ask the agent to summarize your edits.

   ```text
   Show me git status and summarize what changed.
   ```

Coding agents use their own models, accounts and runtime. They run outside
Hecate’s task sandbox. Hecate supervises the local process, approvals,
transcript, diagnostics, traces, guardrails and Git diff review.

There are two types of coding agent controls.

- **Launch controls** are owned by Hecate's adapter integration and can appear
  in the separately resolved projection returned by an explicit Connections check before
  a concrete chat session exists. Generating them may execute bounded
  help/model discovery, so the passive catalog omits them. Hecate passes
  selected values as process arguments when it starts or restarts the coding
  agent. No current built-in requires one before session creation; a future
  required control must first have a passive schema path so the catalog remains
  useful before a check completes.
- **ACP session controls** come from the agent during `session/new`,
  `session/load`, `session/resume` or `session/set_config_option`. Hecate surfaces model,
  reasoning, mode, and similar selectors in the composer after the coding
  agent chat exists. If an agent reports ACP model state from `session/new` or
  `session/load`, Hecate surfaces that state as the model control and applies
  model changes with ACP `session/set_model`. Chat settings are reserved for
  session details and agent-provided text/instruction settings.

Each agent decides which model, mode, or reasoning selectors exist and what
the labels mean. Each conversation keeps its original coding agent. Start a
new conversation to use a different agent. Hecate saves the control state
with the conversation and sends changes through ACP `session/set_config_option`.
These settings are separate from Hecate provider and model settings.

Coding agent chat sessions can also carry session-level `mcp_servers`
configuration. Hecate persists the configured stdio/HTTP server list with the
chat session and passes it to the adapter during ACP `session/new`,
`session/load` or `session/resume`. That is a transport handoff, not Hecate-owned MCP dispatch:
the selected coding agent decides whether and how those MCP servers are
exposed inside its own runtime. Hecate-owned Chat tool turns use per-message
`mcp_servers` instead, because each tool-backed turn creates or continues an
explicit task segment with its own recorded server set.

In the operator UI, expand **MCP servers** in the new coding agent composer
controls before the session is created. Session-level MCP config is fixed at
ACP session start; existing chats show the configured servers in Chat settings.

ACP agents may also advertise **available slash commands** with
`available_commands_update`. Each update is a complete provider-owned
replacement snapshot, including an explicit empty snapshot when the provider
no longer offers any commands. Hecate persists the latest live snapshot as
`available_commands`; it never merges it with an adapter-maintained allowlist
or assumes a command exists for every coding agent. A later asynchronous ACP
update wins over an older session-create, prompt-result, or config-result
snapshot, so aliases and workspace-provided commands remain provider-defined.
The list can arrive as you open or resume a conversation, or change while you
work. Refreshing it keeps the stop controls for active tools, terminals and
subagents on the message that started them. These controls expire when the
agent disconnects.

Commands are still submitted as normal `session/prompt` text such as `/web
agent client protocol`; ACP does not define a separate execute-command RPC. The
operator UI can surface the advertised list when the composer starts with `/`,
but choosing an item only inserts the command text. These are
external-agent-native commands, not Hecate-owned project mutations. Hecate Chat
shortcuts such as `/proposal` are separate local UI commands, not ACP commands.
Project-shaping shortcuts such as `/plan`, `/work`, `/handoff`, and `/review`
should remain intent hints that go through the usual proposal, validation, and
operator-apply boundaries instead of directly mutating project records.
The composer picker labels ACP-advertised commands as **Coding agent**.
Hecate-owned local shortcuts use **Project** for proposal-oriented project
commands and **Hecate** for local navigation/runtime commands.

Inspect passive discovery:

```sh
curl -s http://127.0.0.1:8765/hecate/v1/agent-adapters | jq
```

Discovery reports passive command availability, selected path, static tested
range, and `auth_status: unknown`; **Available** means Hecate found an eligible
app to try, not that it has authenticated or completed an ACP handshake. **New
chat** re-resolves that executable and prepares the real ACP session. Direct
peers launch during setup. Embedded bridges may run bounded provider discovery
during setup without sending a prompt; their prompt-serving vendor invocation
and prompt-time auth result can remain deferred until the first message. The
explicit check response adds live ACP capabilities from its temporary
process and separate auth/version classification when provider-specific checks
can classify them. A ready ACP check alone does not mean vendor auth
succeeded. For built-in adapters, that response can report `adapter_version`
for the compiled Go module and `agent_version` for the underlying vendor CLI.
Direct ACP CLIs report their
executable version as the agent version when available.

To set up DeepSeek Harness, follow its [profile instructions](#deepseek-harness).
Other agents provide a sign-in command.

| External agent | Sign-in command |
| -------------- | --------------- |
| Codex          | `codex login`   |
| Claude Code    | `claude /login` |
| Grok Build     | `grok login`    |
| Gemini CLI     | `gemini`        |
| Mistral Vibe   | `vibe --setup`  |

If chat creation, the first message, or an explicit Connections check reports
an auth failure, run the matching command in Terminal, then use **Check again**
or retry the message in a fresh session if needed. If a check reports a timeout
or `context deadline exceeded`, the adapter did not finish ACP session creation
inside the bounded check window. Hecate did not send a prompt; close any stuck
browser or login prompt, fix the CLI if needed, then retry the chat.

Connections labels newly discovered eligible apps **Available** without
executing them, shows their measured identity, and requires explicit approval.
It does not probe on open. **Check** starts a temporary ACP runtime only on
request. Harness stops after initialization because even an empty session
writes a durable log. Other agents open a no-prompt session. Version or auth
diagnostics may also execute the installed app. **Check again** repeats that
bounded session check after an operator repairs an install or signs in. The
same check is available through the API:

![Connections showing an approved Mistral Vibe app and identity warnings for Gemini CLI and DeepSeek Harness](../screenshots/connections-external-agents.png)

```sh
curl -X POST http://127.0.0.1:8765/hecate/v1/agent-adapters/codex/probe | jq
```

Check results make ACP `Initialize` capabilities authoritative for that row.
The catalog tells Hecate what the built-in adapter is expected to support; a
check tells the UI what the disposable inspected session
advertised (`supports_authenticate`, `supports_logout`,
`supports_load_session`, optional `supports_resume_session` and non-secret `auth_methods`). They do not authorize
or block a later chat, whose fresh initialization remains authoritative. Before
any check completes, Connections may offer **Sign in** or **Sign out**
from the built-in catalog's expected capabilities. A check with known live
capabilities overrides that fallback for its row. The action itself always
opens a fresh ACP session and enforces the live capability before invoking ACP
`agent-login` or `auth.logout`, so a completed check is never a prerequisite.
Checks stay short so the UI can classify broken adapters quickly, while
the managed local `authenticate` action allows a longer native sign-in flow
because Codex and Claude Code may open a browser or terminal login.

Codex and Claude Code use Go ACP adapter libraries compiled into Hecate and
backed by the operator's local vendor CLI. Grok Build, Gemini CLI, DeepSeek Harness and Mistral Vibe
expose ACP directly. Only the selected vendor CLI must be installed in a
recognized standard location or visible on `PATH`. Hecate does not pin an
external-agent model by default. When
an ACP agent reports model state, the agent-provided model list and current
model become the chat model control.

Hecate's default integration tests exercise process compatibility through a
repo-local fake ACP peer and exercise both built-in adapters through strict fake
vendor CLIs. The embedded tests cover probe/auth/logout, exact executable
selection, sanitized provider environments, private image/file links, stream
translation, and cleanup. Provider-specific command and stream parity remains
in the standalone adapter repositories.

For the built-in adapters, operators can run `just test-acp-real-embedded` (or
pass one adapter id as its argument). The opt-in smoke uses the installed,
authenticated vendor CLI, verifies a minimal text turn, then verifies that the
same prepared native session can read a privately staged text-file input. It may
consume provider quota. For Claude Code, it also verifies that Hecate receives
the provider-owned command-catalog replacement snapshot and continues the
same conversation through a fresh session manager. Discovery is best-effort
and an explicit empty catalog is valid. Claude Code runs discovery in its
bare startup mode inside the prepared session.

To check a trusted DeepSeek Harness installation, run
`HECATE_DEEPSEEK_HARNESS_HANDSHAKE=1 go test -tags real_cli -count=1 -run TestDeepSeekHarnessACPHandshake ./internal/agentadapters`.
This opt-in test approves the discovered launcher in an in-memory store,
uses a disposable home without an API key and verifies session creation,
shutdown and resume across a process restart. It sends no prompt.

To check a trusted Vibe installation without sending a prompt, use
`HECATE_VIBE_ACP_HANDSHAKE=1 go test -tags real_cli -count=1 -run TestMistralVibeACPHandshake ./internal/agentadapters`.
Use an isolated account without saved credentials. The test approves the
discovered launcher for its own process, supplies a temporary home and
expects the sign-in challenge. The authenticated test
`just test-acp-real-direct mistral_vibe` may consume quota.

To check an installed, trusted Gemini CLI without sending a prompt, run
`HECATE_GEMINI_ACP_HANDSHAKE=1 go test -tags real_cli -count=1 -run TestGeminiCLIACPHandshake ./internal/agentadapters`.
This explicitly launches the discovered CLI with a temporary home and no
API key. It verifies ACP initialization and the sign-in challenge. Only use
`just test-acp-real-direct gemini_cli` for an authenticated, potentially
billable prompt and file test.

To test Grok Build without sending a prompt, run the
[ACP handshake check](../contributor/development.md#grok-build-acp-checks).
For a full test, run `just test-acp-real-direct grok_build`. The test starts
the installed vendor CLI, checks Hecate's live probe and
session preparation, sends a minimal text turn, then verifies that the same
prepared native session can read a privately staged text-file input. It uses
local vendor authentication and may consume provider quota.

## Launch and troubleshooting

Sign in to the coding agent on the runtime host and make sure Hecate can
find the CLI. You do not need a separate model provider.

Use this order when launching or troubleshooting:

1. **Discovery** — `GET /hecate/v1/agent-adapters` tells you whether Hecate can
   find the selected vendor CLI. This catalog path is intentionally cheap: it
   does not start ACP runtimes or run CLIs for auth or capability discovery. A
   missing app, rejected launcher, or absent required remote credential is a
   real launch blocker; an eligible discovered app is **Available**. Use
   **Refresh** in Connections after installing or moving an agent; it repeats
   only this passive discovery and does not start the app.
2. **Approve** — review the current canonical path, SHA-256, coverage, and any
   launcher chain in Connections, then approve that exact identity. A changed
   identity must be reviewed and approved again.
3. **Start a session** — Hecate revalidates the current executable, performs ACP
   `Initialize`, and opens the real session. Direct ACP peers start during this
   setup. Embedded bridges may run bounded provider discovery while deferring
   their prompt-serving vendor invocation and prompt-time auth result until the
   first message. No earlier check result is required, and a cached
   check failure must not prevent this fresh session attempt after the
   operator fixes the underlying issue.
4. **Connections check / explicit retry** — after executable approval, an
   operator can call `POST /hecate/v1/agent-adapters/{id}/probe` with **Check**;
   **Check again** repeats it. The endpoint starts the adapter and, except for
   Harness, opens a disposable ACP session to refresh version, auth/capability, and
   launch-control troubleshooting details. It may consume a no-op session and
   is advisory rather than a launch gate. Hecate re-reads passive discovery
   after it completes so repaired installs become selectable without treating
   the check result itself as authority. The UI may keep
   process-derived version, auth, capability, and launch-control details beside
   cached check details, but availability, status, error, path, and
   remote-credential gates always come from the latest passive catalog
   response.
5. **Chat turn** — after the real session exists, send a prompt. The first
   message is authoritative for any vendor CLI launch or auth check deferred by
   an embedded bridge. If a turn fails, open the message's raw diagnostics
   disclosure; the normalized transcript is for reading, raw ACP output is for
   debugging.
   File-bearing turns that use private resource-link staging withhold raw ACP
   diagnostics when present so split temporary paths cannot be reconstructed.

### Codex ACP

```sh
command -v codex
curl -s http://127.0.0.1:8765/hecate/v1/agent-adapters | jq '.data[] | select(.id=="codex")'
```

If `available` is true, Hecate found `codex`; the Go ACP adapter is already
compiled into Hecate. No separate adapter executable is required.

### Claude ACP

```sh
command -v claude
curl -s http://127.0.0.1:8765/hecate/v1/agent-adapters | jq '.data[] | select(.id=="claude_code")'
```

If `available` is true, Hecate found `claude`; the Go ACP adapter is already
compiled into Hecate. No separate adapter executable is required.

### Direct CLI adapters

```sh
command -v grok
grok --no-auto-update agent stdio --help
grok login
```

Headless and hosted environments can use vendor-supported API keys.

```sh
export OPENAI_API_KEY=...
export ANTHROPIC_API_KEY=...
export GEMINI_API_KEY=...
export XAI_API_KEY=...
```

In local mode, Hecate passes only the matching credential family to each vendor
CLI process: Codex receives `CODEX_` / `OPENAI_`, Claude Code receives `CLAUDE_`
/ `ANTHROPIC_`, Grok Build receives `XAI_`, Gemini CLI receives only
`GEMINI_API_KEY`, DeepSeek Harness receives only `DEEPSEEK_API_KEY` and
Vibe receives only `MISTRAL_API_KEY` for authentication. Hecate also
passes the [Vibe policy settings](#mistral-vibe).
For Grok Build, an absolute `GROK_HOME` also selects the CLI profile in local
and opted-in personal local-login mode. Hosted API-key sessions do not inherit it.
Provider or gateway-scoped secrets are not shared across adapters. In remote
runtime mode this narrows further to the declared remote-safe env keys plus
runtime essentials such as `PATH`, locale, temp, and certificate variables.
The Hecate-managed ACP `authenticate` action is local-only; hosted runtimes use
these declared env-key credential modes instead of starting an interactive CLI
login. Hosted adapter probes and chat starts still run ACP `Initialize`, but
they authenticate the underlying vendor CLI through the remote-safe environment
Hecate passed to the vendor CLI process.

If discovery cannot find a direct CLI adapter, install the vendor CLI in a
recognized standard location or restart Hecate from an environment where the
command is on `PATH`. If a turn
fails with an authentication-required message, authenticate the CLI in the same
environment that starts Hecate.

## Manual smoke

1. Start Hecate:

   ```sh
   just dev
   ```

2. Open **Teammates → Coding agent** during setup. If you have already
   connected a model, use the new conversation menu in the sidebar.

3. Pick an available app, such as **Grok Build**. If it needs approval,
   [review the executable](#executable-identity-approval) first.

4. Choose a workspace directory from the folder button. If the native folder
   dialog is not available, Hecate falls back to a manual path entry. Hecate
   stores the canonical path and shows the full path plus Git branch in the
   shell status bar.

5. Send a prompt, for example:

   ```text
   Show me git status and summarize what changed.
   ```

6. Confirm the assistant message shows:
   - structured activity markers such as starting, running, files changed, or failed
   - normalized transcript text
   - per-block thinking entries when the agent streams ACP
     `agent_thought_chunk` updates (chunks sharing a `messageId` collapse into
     one row; a new `messageId` starts a fresh row)
   - per-file `file_change` rows for each completed mutating tool call (kind =
     edit / delete / move) in addition to the end-of-turn diff-stat aggregate
   - context usage in the shell status bar when the agent reports it
   - a file-count badge when the turn reports workspace changes
   - the header workspace-changes button opens the current workspace panel:
     **Review** shows changed files with collapsible rich diffs, while **Files**
     shows the bounded, curated workspace tree separately
   - raw ACP diagnostics under the inline diagnostic disclosure when they differ
     from the normalized transcript, except when private resource-link staging
     requires them to be withheld

## Runtime behavior

Each External Agent chat session maps to one native ACP session. Hecate starts or
restores the selected agent process when the chat is created, creates the ACP
session before the first prompt, and reuses it for later prompts in the same
External Agent chat session. The external agent is fixed for the chat session;
start a new External Agent chat to choose another agent.
Rename the visible chat title in **Teammates** without changing
the ACP native session, workspace, or agent selection.
Unlike an External Agent session, a Hecate-owned conversation can change
provider or model between segments in one transcript.

Before ACP dispatch, Hecate persists the user message. A keyed user-row/key
commit may use its own bounded server-owned persistence window, while an unkeyed
user-message write remains request-bound until it succeeds. Hecate then creates
the running assistant in a fresh bounded persistence window. Once both rows are
durable, the External Agent turn belongs to the Hecate runtime rather than the
browser or desktop webview connection. Reloading, navigating away, or losing the
message POST/session SSE connection ends only that client waiter; ACP execution,
approvals, streamed transcript persistence, and terminal settlement continue.
Reopen the chat to read the authoritative snapshot and follow its stream.
**Stop**, chat close/delete, and Hecate shutdown remain cancellation
authorities. The 30-minute turn timeout instead ends and terminalizes the turn as
failed. Quitting the native desktop app requests Hecate shutdown, so it cancels
and drains active agents rather than leaving them running. A Hecate process
restart does not resume an in-flight turn: startup reconciliation marks its
running assistant interrupted, while a later prompt may still restore the
stored native ACP session where the adapter supports it.

Project assignments can also prepare External Agent sessions. Starting a
`driver_kind="external_agent"` assignment from Projects creates and prepares the
linked External Agent chat session, records assignment/profile/workspace context,
stores the ACP adapter metadata, advertised command list, and session link on
the assignment-linked chat. It does not append a visible chat message, create a
`message_id`, or send the assignment prompt automatically. After a successful
prepare from the Projects cockpit, the UI opens the linked chat with an editable
launch-context draft so the operator can review or change the first turn before
sending it. That successful prepare seeds the draft once. Later **Continue in
chat**, **Open chat**, **Review in chat**, or **Inspect chat** navigation selects
the existing session without replacing that session's composer draft. Drafts
remain scoped by chat, and the initial launch draft survives a transient
selection failure so a later retry can restore it. Because composer drafts are
not persisted, reopening a prepared assignment after an app reload rebuilds a
launch-context fallback from its current project, work, assignment, and role
records. Within the running app, a live edit or intentional clear wins over
that fallback. A draft detached before session creation completes carries a
transient ownership token plus its project, agent, workspace, and Hecate
provider/model route. Recovery is consumed only by the matching chat creation,
so an identical string or a different project cannot claim it. Session
creation is also serialized across Projects and Teammates. A preparation request
that has not submitted a turn does not project agent work or expose **Stop**.
After the operator submits an implicit first turn, however, that exact detached
composer owns a local busy/Stop projection while the session ID is unknown. Stop
passes the turn's `AbortSignal` into session creation and fences every later
message and ACP dispatch. If an adapter or intermediary ignores abort
and returns a known create acknowledgement, Hecate keeps the message-empty
session shell and its create-time title metadata. Stop does not roll that
metadata back, but once cancellation wins the exact turn sends no message and
starts no model or ACP work. After the session ID is allocated, the same turn
generation remains bound to that session through message and stream completion.
Server cancellation is unavailable until the bound session is authoritatively
busy. A newer chat selection therefore cannot inherit the background turn's
transcript, working state, or Stop control. The submitted
composer stays locked during the short unknown-session interval so a second
draft cannot replace the prompt being recovered or sent; its route,
configuration, and MCP controls are frozen with the same request while the
focused composer remains keyboard reachable. Explicitly prepared launch text
can still be edited during preparation, while its captured route and
configuration remain fixed. Once a canonical session exists, a failed message is saved
against that source session independently of the
currently selected chat or any newer composer draft. The operator can restore
saved messages explicitly without silently retrying them.

Projects presents an available `chat_session_id` without `message_id` as a
prepared **Chat ready** state. A reference marked missing or unavailable stays
unavailable and offers no chat action even if it retains an ID. Once an
assistant `message_id` is recorded, the linked turn has active continuity; the
authoritative projected status still chooses between open, review, inspect,
and completed follow-through. Project assignment and activity rows project the
linked chat's latest assistant-message status, session status, adapter
identity, and missing-session diagnostics so the Projects cockpit can show
follow-through state without embedding the full chat transcript. When the
External Agent turn settles, Hecate also best-effort
reconciles the linked assignment row to the chat outcome, including the
assistant `message_id` and terminal status. Handoffs created from these
assignments can carry the source assignment, Chat, Turn, Message, and context
refs for provenance. If the work item declares reviewer roles, the
Projects cockpit can prefill a review handoff from the External Agent
assignment, but accepting the handoff, creating the follow-up assignment, and
starting that assignment remain operator-controlled.

Hecate validates the workspace before creating a session, sanitizes the
environment passed to the ACP agent process, applies timeout/cancel behavior,
captures ACP updates with an output cap, and records Git diff / diff stat after
each turn. External agents are still trusted subprocesses in the
selected workspace; this is not equivalent to the task runtime sandbox.
Read [Security](../operator/security.md) for the full runtime-boundary and workspace-safety
model.

When `HECATE_AGENT_ADAPTER_TERMINALS=1`, live External Agent chat sessions
advertise ACP client terminal support during `Initialize`. This is disabled by
default because ACP `terminal/create` runs a command in the selected workspace.
Remote runtime mode also requires `HECATE_REMOTE_ALLOW_ACP_TERMINALS=1` before
startup accepts the setting. `terminal/create` is routed through the same
External Agent approval coordinator as adapter `RequestPermission`: prompt mode
pauses before spawn, deny mode rejects before spawn, and auto mode remains an
explicit operator opt-in. If approved, Hecate starts the requested command in
the selected workspace, rejects working directories outside that workspace,
applies the same static command policy checks and OS sandbox wrapper path used
by one-shot shell tasks, retains bounded merged stdout/stderr for
`terminal/output`, supports `terminal/wait_for_exit`, `terminal/kill`, and
invalidates the terminal after `terminal/release`. On Unix, known
process-group/session detachers are rejected in literal spawn commands and in
stdin that is actually interactive shell/interpreter code; ordinary stdin data
is not scanned. Shell writes retain up to 64 KiB of syntactically incomplete
input for cross-write supervision and fail closed at that bound; validated,
newline-terminated commands leave no cumulative history. Interpreter writes
retain only fixed-size raw and whitespace-compacted tails needed to recognize
split detachment forms. Explicit shell stdin (`sh`/`bash -`) and
force-interactive interpreter modes remain code-scanned even when an inline
command or script also runs. This validation is best effort and does not cover
arbitrary wrappers, sourced/generated/encoded code, custom binaries, or
delegation to an external service manager. Terminal output retention truncates
from the beginning at a valid UTF-8 boundary when the agent
supplies `outputByteLimit`. Env variable names are included in approval
context; env values are not persisted in the approval payload. Terminal
lifecycle callbacks are also projected into the
chat activity timeline as `terminal` rows: Hecate records the command, working
directory, running/completed/failed/cancelled status, exit code when available,
and a bounded output preview after the process exits. Each terminal captures an
immutable activity sink for the assistant message whose turn created it. If the
process exits after that turn returns, while the session is idle, or during a
later turn, its final status and preview still merge into the originating row;
they are never resolved through mutable current-turn state. Terminal callbacks
enqueue into a per-session settlement dispatcher, so older-terminal activity,
current streaming output, turn-final metadata, and live session snapshots are
persisted and published in one order. The callback returns without waiting for
storage. A matching terminal-closed signal follows the authoritative final
activity and ends callback ownership; the ordinary Turn-scoped activity callback
is never retained as a fallback. When an ACP tool-call update references a
terminal, Hecate also reuses the retained terminal output preview in the
`tool_call` activity detail and artifact preview when available. This makes
approved client-side commands visible after refresh even though Hecate does not
expose an embedded operator terminal UI.

Each approved terminal acquires its own shared workspace writer admission
immediately before spawn. That admission outlives the creating turn and is
released only after terminal exit is observed, including every descendant in
the owned Unix process group or Windows Job Object and all terminal output
drain, during release or session shutdown. Current-workspace discard therefore
returns `409 workspace_active` while an unreleased ACP terminal can still
modify the selected workspace. A close deadline can return before drain, but
the watcher retains the writer admission until it observes completion.

On Hecate shutdown, active External Agent turns are cancelled first. Hecate waits
briefly for the ACP turn to drain, closes any unreleased ACP terminals, asks the
native ACP session to close, and then kills the owned agent process group if it
is still alive. Closing unreleased terminals marks them cancelled in the active
originating chat activity timeline and retains their bounded output preview when
available, even when the creating turn already returned.
If the close deadline expires before process/output drain, that cancellation is
authoritative for the transcript and Hecate detaches its activity callbacks.
The process watcher continues only to drain output and release the workspace
writer lease; its eventual exit does not publish a second terminal final.

Chat close, delete, idle cleanup, and project cleanup close normal
session admission before native cleanup. After pre-existing mutations drain,
Hecate gives the serialized terminal dispatcher the same destructive owner,
cancels any active turn, closes the native ACP session, and waits for its queued
terminal finals before clearing or deleting the transcript. New callbacks are
rejected once that queue is sealed. If settlement misses the bounded drain
window, the operation reports that the chat is still stopping and leaves the
transcript and lifecycle fence intact until the worker exits; Hecate does not
publish a deleted transcript from a stale callback.
This keeps app quit / restart from leaving external processes behind. If an ACP peer does not implement `session/close`,
Hecate treats that as an optional shutdown method and still terminates the owned
process group.
Operators can also close an External Agent chat session manually to release the
external agent process while keeping the Hecate chat history. Deleting a chat is
destructive: Hecate asks the ACP peer to delete the native session with
`session/delete` before removing the persisted Hecate transcript. If an adapter
does not implement `session/delete`, Hecate falls back to `session/close` and
still terminates the owned process group.
Hecate does not advertise ACP elicitation UI support yet. If an experimental
adapter still sends unstable `elicitation/create`, Hecate replies with the ACP
`cancel` outcome instead of surfacing a JSON-RPC method-not-found error; unstable
`elicitation/complete` notifications are ignored.

Every prompt also gets OTel-shaped observability. The message response includes
`request_id`, `trace_id`, and `span_id`, and `GET
/hecate/v1/traces?request_id=<request_id>` shows the `chat.turn` span with adapter
identity, workspace, status, duration, output byte counts, and diff-capture
state. Approval gating adds two more spans:
`agent_adapter.approval.request` covers the coordinator's decision (grant
short-circuit, mode default, or prompt-mode wait) and carries
`hecate.agent_adapter.approval.path` once the path is known;
`agent_adapter.approval.resolve` wraps the operator's decision-application
path with `decision` and `scope` attributes.
Transcript-authorized native-session replacement adds
`chat.session_replaced` to the `chat.turn` span with
`hecate.agent_adapter.native_session.replaced=true` and the new opaque native
session id. Prompt bodies and file contents are never trace attributes.

Durable approval grants are part of the chat-session storage bundle. When
`HECATE_BACKEND=sqlite` or `postgres`, grants survive Hecate server restarts and
are listed from `GET /hecate/v1/chat/grants`; the operator can revoke them from
Connections. Pending approvals from a dead process are not
replayed as actionable prompts — startup reconcile marks them `timed_out` with
`path=startup_reconcile` before Hecate accepts traffic.
Grant matching uses Hecate's normalized `tool_kind` (`file_write`, `shell_exec`,
`mcp`, and so on), while the adapter's raw tool name stays on the approval row
for display and audit. That means a broad `mcp` grant applies to MCP tool
requests from that adapter within the chosen session/workspace/adapter scope,
not only to one vendor-specific `server/tool` label.

Open **Chat settings → Chat details** in a coding agent conversation to see
the **Protocol** used by its last recorded handshake, such as **ACP v2**.
**Implementation** identifies the adapter and its software version. Hecate
saves the handshake on the session and assistant messages. Older records
without a confirmed protocol omit the row.

After you choose **Check** in **Connections**, expand **Technical details**
to see which protocol the last check used. The check starts a separate
connection. For example, a Codex check can use v2 while a chat with a
relative stdio MCP command uses v1.

![Teammates workspace with a coding agent file write awaiting review](../screenshots/chat-agent-approval.png)

![Agent approval modal with ACP options, scope choices, and audit note](../screenshots/chat-agent-approval-modal.png)

## Approval mode

`HECATE_AGENT_ADAPTER_APPROVAL_MODE` controls how Hecate responds to ACP
`RequestPermission` from external agents. Three values:

- `prompt` (default) — Hecate records a pending row and waits for an
  operator decision via the conversation banner or dialog in Teammates or the
  `/hecate/v1/chat/sessions/{id}/approvals` REST surface. Without an operator
  reviewing within `HECATE_AGENT_ADAPTER_APPROVAL_TIMEOUT` (default 5m), the
  approval times out and the adapter receives ACP `Cancelled`.
- `auto` — every agent request is permitted without review. Surfaces a red
  danger banner across every chat session because every agent call runs
  unsupervised. Useful only for headless / CI usage where no operator is
  available; never the right setting for interactive use.
- `deny` — every agent request is refused.

Prompt-mode decisions are forwarded back to the ACP adapter as native ACP
permission outcomes. Approving selects the operator-chosen allow option and can
create a durable grant when the operator chooses a session/workspace/tool scope;
rejecting selects the operator-chosen reject option; cancelling or timing out
returns ACP `Cancelled`. Hecate clears the active turn after each terminal
outcome, so the same local ACP session can continue accepting later turns unless
the adapter runtime itself exits.

## Runtime guardrails

### Per-session turn ceiling

`HECATE_CHAT_MAX_TURNS_PER_SESSION` caps the number of user→assistant
round-trips per chat session. When a session reaches the ceiling,
`POST /hecate/v1/chat/sessions/{id}/messages` returns HTTP 422:

```json
{
  "error": {
    "type": "chat.session_limit_exceeded",
    "message": "Chat has reached the 50-turn limit; start a new Chat to continue",
    "limit": 50,
    "turns_used": 50
  }
}
```

| Setting                                | Behavior                            |
| -------------------------------------- | ----------------------------------- |
| `HECATE_CHAT_MAX_TURNS_PER_SESSION=0`  | Unlimited (default)                 |
| `HECATE_CHAT_MAX_TURNS_PER_SESSION=50` | Enforce 50-turn ceiling per session |

When a limit is set, the chat header shows a `{turns_used}/{max} turns` badge.
The badge turns amber when the ceiling is reached.

Turns are counted per session, not per workspace — starting a new session in
the same workspace resets the counter.

### Wall-clock and idle limits

Two optional time-based limits protect long-lived ACP sessions from turning
into invisible background processes:

| Setting                               | Behavior                                                  |
| ------------------------------------- | --------------------------------------------------------- |
| `HECATE_CHAT_MAX_SESSION_DURATION=0s` | Unlimited wall-clock age (default)                        |
| `HECATE_CHAT_MAX_SESSION_DURATION=2h` | Reject new turns once the session is at least 2 hours old |
| `HECATE_CHAT_IDLE_TIMEOUT=0s`         | No idle sweeper (default)                                 |
| `HECATE_CHAT_IDLE_TIMEOUT=1h`         | Auto-close idle sessions after 1 hour without updates     |

When the wall-clock limit is exceeded, `POST
/hecate/v1/chat/sessions/{id}/messages` returns HTTP 422 with
`chat.session_duration_limit_exceeded`.

When the idle limit is exceeded, the background sweeper cancels the session,
clears the native ACP handle, and appends an `interrupted` activity to the last
assistant message when one exists. If the operator sends a new prompt before
the sweeper has closed the stale session, the request returns HTTP 422 with
`chat.session_idle_timeout`; start a new chat to continue.

## Stable alpha scope

External agents are stable enough for alpha use when the operator
accepts the trusted-subprocess model: external agents run as
their own runtimes in the selected workspace while Hecate supervises lifecycle,
approvals, output capture, diagnostics, observability, guardrails, captured
turn diffs, current staged/working-tree/untracked workspace review, and bounded
curated workspace file-tree browsing and search. Workspace review is Hecate-owned and
uses the same contract for every supervised agent; it does not depend on an
adapter exposing a provider-specific diff shape.

## Future enhancements

- Patch review is intentionally "already applied" for now. Hecate captures
  per-turn diff data in the transcript and exposes a separate live Workspace
  review with staged, working-tree, and untracked groups. Staged and untracked
  entries are read-only; only an exact complete unstaged tracked snapshot can
  authorize selected-path discard. Side-by-side hunks, staging/unstaging,
  untracked-file deletion, conflict resolution, richer batch actions, and
  artifact history remain future work.
- Adapter-specific ACP mappers can make External Agent progress
  updates prettier over time. The current generic mapper plus raw diagnostics is
  sufficient for alpha stability.
- External Agent chat is a lightweight API around opaque external runtimes.
  Future work may reuse more task-runtime primitives for artifacts, event
  history, retention, and trace correlation, but Hecate should not pretend it
  owns the external agent's runtime loop.

## Experimental ACP v2

Hecate prefers v2 for its embedded Codex and Claude Code adapters. Third-party
agents and process overrides stay on v1. Choose each embedded protocol in
the runtime environment before starting Hecate.

| Variable                          | Values             | Default |
| --------------------------------- | ------------------ | ------- |
| `HECATE_ACP_CODEX_PROTOCOL`       | `auto`, `v1`, `v2` | `auto`  |
| `HECATE_ACP_CLAUDE_CODE_PROTOCOL` | `auto`, `v1`, `v2` | `auto`  |

For example, set `HECATE_ACP_CLAUDE_CODE_PROTOCOL=v1` to roll back Claude
while leaving Codex on automatic selection. Restart Hecate to apply the
change. An explicit per-adapter value takes precedence over the legacy
`HECATE_EXPERIMENTAL_ACP_V2` switch (`0` for v1, `1` for v2). Invalid
settings select v1. If your `.env` came from an older example, remove
`HECATE_EXPERIMENTAL_ACP_V2=0` to enable automatic selection by default.

Automatic selection uses v1 for a stdio MCP command without an absolute path.
It also preserves v1 when restoring a prepared Claude session for which the
host authorized first-turn recovery. Forcing v2 disables both exceptions.
Selection happens before connecting. Errors never trigger a protocol switch
or a v2 prompt retry.

Standalone native adapters negotiate with the client. Pass
`--experimental-acp-v2=false` to keep v1, or explicitly enable
`--experimental-acp-v2` for a trusted runtime proxy. For the editor-facing
bridge, see [Hecate as an ACP agent](acp.md#experimental-acp-v2).

### Sessions and commands

Hecate negotiates capabilities against the v2 beta.9 schema. An explicit local
probe can check the signed-in state of a trusted CLI when the adapter advertises
`auth/status`. The console receives a status without account details or CLI
output. If the executable changes or its approval is revoked between setup
and launch, Hecate reports the local trust failure. Review the executable in
Connections before trying again. Sign in through the provider CLI. Probing a
remote runtime does not inspect the operator's local credentials.

Session setup and configuration return complete lists of selectors. A change
takes effect on the next provider invocation. Commands come from the provider
and can be replaced while the session is open. An empty catalog clears the
previous one. Claude Code can initially return an empty list while it discovers
commands. The prompt path waits for the matching message insertion and
foreground completion. If a disconnect leaves delivery uncertain, inspect the
conversation before submitting again.

V2 supports stdio MCP servers with absolute executable paths and HTTP servers
when the adapter advertises the transport. Names must be unique. Resume replaces
the client-provided set, so omission removes those servers. The provider receives
MCP credentials, but session listings and history replay exclude them.

A live peer can list, resume, replay, title, close and delete sessions. Replay
and insertion keys stay in memory. Hecate stores Claude's native UUID and
authorizes its use in the original workspace on restart, including switches
between v1 and v2. Claude continues its own conversation with `--resume`.
Hecate does not write a separate standalone adapter marker. Codex IDs and the
opaque Claude IDs from the earlier v2 preview were process-scoped. Hecate
preserves the transcript and saves a fresh ID before prompting after a restart
with one of those IDs. Replayed activity has no stop authority until a live
peer advertises it.

### Activity and approvals

The transcript shows assistant messages, provider-reported thoughts, plans,
usage, tool output, file changes and bounded terminal previews when available.
Snapshots replace earlier values, including explicit clears. Tool progress and
the answer after a tool call use separate message IDs. Child sessions and
background activity stay with the assistant message that started them. A new
turn can begin while background activity is still running.

A live tool, terminal or child session can offer a Stop action. It targets
only that activity and waits for a status update. Stopping a foreground
provider terminal can end its invocation. A disconnected activity may have an
unknown outcome. Agent-owned display streams never enable Hecate's v1
client-side terminal execution callbacks, shell input or terminal resizing.

V2 approvals cover one operation. Review the tool or command, working directory
and explanation in the existing approval dialog. A saved denial still applies.
A saved allow grant cannot silently answer a new v2 request. Hecate declines
requests it cannot safely represent and does not advertise form or URL
elicitation. Existing executable trust, environment allowlists, workspace
policy, staged-resource redaction and process cleanup apply throughout.
