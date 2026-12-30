# Known Limitations

Hecate ships stable pre-1.0 releases. This page is the plain-language list of what
operators should not assume yet.

The current quality gate for reaching `v1.0.0` is tracked in the
[pre-1.0 roadmap](../contributor/beta-roadmap.md). Until that gate closes, APIs,
storage, and operational behavior can still evolve across stable `v0.x.y` releases.

## API And Schema Stability

- Public APIs are designed to be stable, but pre-1.0 changes are still possible.
- Persisted SQLite and Postgres schemas are young. Back up data before
  upgrading.
- There is not yet a dedicated migration CLI or rollback workflow.
- The gateway defaults to `127.0.0.1:8765` and enforces same-origin browser
  requests, but same-origin is not a network security boundary. If you bind it
  beyond the local machine, Hecate requires `HECATE_ALLOW_NON_LOOPBACK_BIND=1`;
  bring your own access controls, firewall, or reverse proxy. The practical
  threat model lives in [Security](security.md).

## Provider Lifecycle

- The [personal GitHub connection](github.md) opens in Hecate Cloud. It does
  not authorize a runtime or import evidence into Chat. A separate local-only
  App can inspect allowlisted GitHub.com repositories. Neither path monitors
  checks, publishes repairs, creates/merges PRs, or executes lifecycle hooks. Reported
  check success is not a branch-protection or merge-readiness decision.

- Operators add providers from the built-in preset catalog or an
  OpenAI-compatible custom endpoint flow. `PROVIDER_<NAME>_*` env vars
  also auto-import into the Connections view on first boot; subsequent
  boots leave operator UI edits untouched. See [providers.md](providers.md)
  for the full env-vs-UI lifecycle.
- Credentials, base URLs, and provider defaults are managed through
  the persisted settings store. Taking a provider out of rotation is done by
  deleting it — there is no enable/disable toggle.
- Custom clients are supported separately: external callers can use Hecate's
  OpenAI-compatible or Anthropic-compatible endpoints without requiring a custom
  provider record.
- Provider model discovery depends on each upstream's OpenAI-compatible or
  Anthropic-compatible catalog behavior; local runtimes can differ.
- Provider-specific response extensions are not all preserved yet. For example,
  Perplexity's `citations` and `search_results` fields are currently consumed
  by the upstream adapter but not forwarded through Hecate's normalized chat
  response.

## Usage And Cost Reporting

- Hecate records token usage events for gateway-controlled model calls, but it
  does not enforce global spend controls.
- Provider cost is shown only when it is known from provider-reported fields or
  agent-reported usage. Treat it as operator visibility, not billing
  enforcement.
- Coding agent sessions often run through the agent's own subscription or
  account. Hecate labels those values as agent-reported and does not enforce
  external spend.
- Local models report tokens when the runtime provides them; host, GPU, and
  electricity cost are not measured.

## Task Runtime And Sandbox

- [Retry and Resume](../runtime/agent-runtime.md#retry-and-resume) create new
  Runs, not file rollbacks. For agent Tasks, Retry starts a fresh conversation
  and cost total; Resume uses saved history when available and carries prior
  spend forward. Repeated actions can have effects on existing files. When a
  start cannot be confirmed, refresh the Task before choosing again.
- `agent_loop` and MCP integration are alpha. They are useful for controlled
  workflows, but the behavior surface is still expanding.
- `agent_loop` tasks can omit both `requested_provider` and
  `requested_model` to use Hecate auto-routing. Supplying a provider without a
  model is rejected at start time with 422 `model_not_configured`; tool support
  is still ultimately enforced by the provider at call time, so stale or
  incomplete capability metadata can still surface as a model/tool error during
  the first LLM call.
- Runs that are stuck in `running` state (e.g. after a worker crash or process
  restart) are recovered automatically by the periodic reconciler and re-queued
  without operator intervention. The recovery window is three times the
  configured lease duration (`HECATE_TASK_QUEUE_LEASE_SECONDS`); the scan
  cadence is `HECATE_TASK_RECONCILE_INTERVAL` (default `30s`).
- Task scheduling is hosted by the Hecate runtime process, not an external
  wake-up service. The owning runtime must remain running for prompt dispatch;
  explicitly quitting the desktop app or stopping the gateway pauses it. Merely
  closing the main desktop window keeps the process running in the tray. The
  scheduler polls on a 15-second cadence, so a scheduled time is an eligibility
  time, not a real-time deadline. On restart, an overdue one-time Schedule
  produces one due occurrence and missed cron times coalesce into one occurrence
  rather than backfilling every interval.
- Scheduling currently supports one Schedule per Task: either one future
  RFC3339 instant or a five-field cron expression in an IANA timezone. There
  are no seconds, calendars, holiday exclusions, multiple triggers, or
  configurable catch-up/overlap policies. If any Run for the Task is active,
  including one awaiting approval, the occurrence is recorded as skipped. A
  scheduled Run otherwise uses the Task's normal sandbox and approval policy;
  scheduling does not grant unattended permission.
- Chat-owned Tasks (`origin_kind="chat"`) cannot be scheduled. A scheduled
  occurrence does not create a Chat Turn, so use a standalone Task for timed or
  recurring work instead of trying to automate a Chat-backed Task.
- The sandbox is a per-call `sh` subprocess with env sanitisation, output cap,
  and wall-clock timeout applied inline by the gateway. It is not a container,
  chroot, or VM; the subprocess runs as the same OS user as the gateway.
  Where `bwrap` (Linux) or `sandbox-exec` (macOS) is available, every shell /
  git / file call is additionally wrapped for filesystem and network
  confinement — auto-detected at startup, no opt-in flag (see
  `docs/runtime/sandbox.md`).
- Long-lived terminals own a Windows Job Object or a dedicated Unix process
  group and retain workspace admission until descendants/output are observed
  drained. Unix preflight and interactive-code checks reject known detachment
  patterns, but sourced/generated/encoded code, arbitrary wrappers, custom
  binaries, and external service managers can escape that group. This is
  best-effort trusted-subprocess supervision, not hard descendant containment.
- Network allowlisting for task tools is best-effort static command parsing.
  When the Layer 2 wrapper is active (Linux with `bwrap` installed, or macOS),
  the network half is also enforced at the kernel — `bwrap --unshare-net` or
  Seatbelt `(deny network*)`. Windows runs without the wrapper; pattern-match
  is the only check there.
- Approval policies cover shell, git, file, and network pre-execution gates plus
  per-tool `agent_loop` gating (`read_file`, `network_egress` for `http_request`
  and configured `web_search`, and `all_tools`). Unknown policy names are
  rejected at startup. The per-MCP-server `approval_policy` axis
  (`auto` / `require_approval` / `block`) is separate.
- Work-policy-backed native Tasks enforce policy surface, tools, write,
  network, and additive mid-loop approval posture. The stable Task reference is
  `agent_preset_id`, and the API resource remains `agent_presets`. The Task
  snapshots the policy id, tools and approval settings, and effective sandbox
  flags. `require` gates every
  otherwise-permitted advertised tool call; `block` denies only calls that
  global runtime, mandatory browser, or per-MCP-server policy would otherwise
  gate. `inherit` and `allow` add no gate and cannot weaken a stricter policy.
  This snapshot does not change pre-execution gates. Tools-on Hecate Chat
  backing Tasks use the explicit approval posture frozen with a new Chat;
  legacy Chat snapshots without it keep runtime defaults. Coding agents, QA,
  and Tasks without the snapshot do not use this layer.
  Tools-disabled Tasks run as supervised model-only Tasks: they expose no native
  or MCP tools, start no MCP host, and reject unexpected tool calls before
  dispatch. Tasks without the tools snapshot retain their prior catalog
  behavior. Network-disabled preset Tasks neither
  advertise nor dispatch Hecate's native HTTP or web-search tools. Read-only
  Tasks omit broad shell, Git, file-write, and interactive-terminal tools;
  structured inspection and proposal-only patch creation remain available.
  Tasks without a snapshot
  retain their prior native-network and approval behavior. Hard workflow,
  tools, sandbox, network, browser-capability/runtime, and MCP blocks remain
  non-approvable. A preset that combines `approval_policy=block` with browser
  grants keeps their configuration but cannot use those always-approval-gated
  calls; project launch readiness and the standalone New Task preview warn
  about that posture.
- The built-in `workflow_mode="qa"` slice is report-only inspection, not a
  test runner or general workflow engine. It is available only to native
  `agent_loop` Tasks and forces an ephemeral read-only/native-network-tool-disabled posture. It
  rejects MCP servers and blocks shell/terminal commands, writes, patch or
  proposal creation, semantic and structural code intelligence, native
  HTTP/search, and browser automation. Hecate writes a
  `workflow_manifest` at Run start and a `workflow_report` only after the
  agent returns a final response. The report's narrative is agent-reported; it
  is not proof that tests or browser checks ran. QA excludes repository
  `CLAUDE.md` / `AGENTS.md` from system prompt composition, uses a safe local
  directory copy rather than Git checkout for local Git sources, excludes every
  `.git` entry from its evidence snapshot, and skips automatic Git-summary
  capture. `git_status` / `git_diff` report Git evidence unavailable in QA v0
  rather than invoking Git. A separate constrained test runner would need
  its own explicit permission model.
- QA v0 blocks both `browser_inspect` and `browser_flow`. The public QA Task
  surface does not select either browser grant, so QA does not claim a
  conditional capability that operators cannot launch. It has no general
  URL-check endpoint or interactive browser controls.
- Native browser capability remains a narrow alpha surface. It is available
  only to a local Work-policy-backed native Task whose policy snapshots an
  exact-origin allowlist and only when the operator configured a local
  Chromium-compatible executable. Tools-on Hecate Chat also receives these
  tools when created with an explicit Chat-compatible browser policy; existing
  chats and absent legacy grants remain unchanged. `browser_allowed` independently grants
  script-disabled static evidence; `browser_interactions_allowed` grants one
  fully declared approval-bound accessibility flow. Enabling either does not
  enable the other. Tools-off Chat, coding agent sessions, QA, non-preset
  Tasks, and remote runtime receive neither tool.
- Every `browser_flow` contains 1–6 exact accessibility `click` / `wait_for`
  actions, optionally `fill_text` with the separate immutable
  `browser_text_entry_allowed` grant, and stays on the query-free start URL's
  exact origin. Text entry is limited to ordinary non-secret text/search inputs
  and textareas, with exact-value approval and 1024 UTF-8 bytes per action.
  Text is disclosed to page scripts and normal tool-call history; known
  password/autofill fields are rejected, but this is not secret detection.
  It supports no secret entry, selectors, coordinates, arbitrary JavaScript, uploads,
  downloads, screenshots, or retained session. Page scripts are enabled, and
  same-origin `GET`/`HEAD` requests, approved clicks, and input/change handlers may change the
  application. Approval is authorization for the complete ordered flow, not a
  promise that it is read-only.
- Each browser call launches a fresh owned process tree/profile and emits only
  bounded plain-text evidence. Hecate removes the profile after teardown; a
  removal failure fails the tool and gives path-free stale-profile cleanup
  guidance rather than claiming that no state remains. A known network,
  FUSE, or unknown temporary filesystem is rejected before browser data is
  written; physical local-device failures remain an OS boundary. A failed flow can still have
  completed an earlier click; Hecate preserves partial-action evidence and
  warns about that possible application change instead of claiming rollback.
- A fresh Hecate browser profile does not prevent machine or enterprise
  Chromium policy from supplying integrated authentication or a client
  certificate outside profile storage. For identity-sensitive sites, use a
  dedicated unmanaged browser/container with the required OS/network controls.
- Browser traffic permits only selected-origin `GET`/`HEAD` URL-loader
  requests. Static inspection also disables scripts and service workers; an
  interaction flow enables scripts but blocks workers, popups, realtime
  transports, file choosers, and downloads. One timeout covers preflight,
  startup, and the complete capture or flow. Hecate cancels after CDP observes
  4 MiB of aggregate streamed response data, including unknown-length streams;
  browser/socket buffering can overshoot before cancellation reaches Chromium.
  A loopback relay also rejects individual inbound DevTools messages over
  4 MiB and stops the call after 32 MiB of aggregate browser-to-Hecate protocol
  payload. Flow origin storage is quota-limited to 8 MiB and browser audio is
  muted, but Chromium's own transient bookkeeping can exceed those values.
  Hecate launches Chromium with Breakpad crash reporting disabled; host or
  enterprise browser policy remains outside Hecate's temporary-profile control.
  Private-IP rejection is initial application-level preflight with an explicit
  opt-in, and hostname origins are pinned to one selected address. None of
  these controls is an OS/network firewall, VM, or complete browser-process
  sandbox.
- Hecate has a registry-only plugin metadata slice for native manifests. It can
  validate and show plugin-declared MCP server mount candidates, but it does not
  execute plugin code, start plugin-declared MCP servers, mount plugin tools,
  grant plugin secrets, or call connector APIs yet. General-purpose or
  plugin-provided browser automation, WASM plugins, arbitrary plugin hooks, and
  broad tool marketplaces remain out of scope for the current alpha. Design
  notes live in `docs/design/proposals/plugin-architecture.md`.

## Teammate conversations and existing chats

- **Coding agent** uses the app’s credentials and a folder you choose.
  It does not configure a model for Hecate Tasks or teammates. For those,
  choose **Cloud model** or **Local model** and select a model with tool support.
- New native conversations in **Teammates** run as Tasks in a managed
  workspace. Outside projects, Hecate is the default assistant and
  the sidebar lists optional teammates. Inside a project, choose a roster
  member. Existing non-teammate Hecate sessions
  can mix direct model turns and task-backed turns. Message-level runtime snapshots are
  persisted so old turns keep their original provider/model/task context even
  when the header selection changes later.
- Only one task-backed segment can be active in a Hecate Chat session at a time.
  **Send now** can add text guidance to a queued/running native loop at its next
  safe boundary, without creating another turn. It does not interrupt current
  operations. Direct model, coding agent and QA turns and approval pauses do not
  support it; files must use a subsequent turn. Delivery status remains visible
  in run activity. See [live guidance](../runtime/agent-runtime.md#live-guidance).
  The HTTP API rejects new turns with `409 chat.agent_session_busy` while
  the backing task is queued, running, or awaiting approval. The operator UI
  turns this into a local **Queued next** composer FIFO and sends the prompt
  after the active backing Task Run settles. Queue entries are synchronously persisted in
  independent per-item records before dispatch. Same-origin tabs in that
  browser profile merge those records and preserve another tab's in-flight
  delivery fence, but the queue is not server-owned or portable to another
  profile, browser, or device until the transcript commit succeeds.
  Browser-storage write or removal failures keep affected work blocked and
  visible, warn before reload, and may require clearing site data manually.
  In-process data reset is currently unavailable. The reserved API returns
  `409 conflict` without deleting server or browser state, because Hecate cannot
  yet quiesce every background writer. Stop the runtime before following the
  deployment-specific data-directory reset procedure; restart a memory-backed
  runtime to clear its state.
- A teammate requires a tool-capable model (`tool_calling="basic"` or
  `parallel`). If tool support is unknown, choose a supported model or
  [verify the model in Connections](providers.md#verify-model-tool-support). Verification sends a
  request that may incur a charge. Only non-teammate Hecate sessions can fall
  back to a direct model turn.
- File attachments are available for Hecate-owned turns with tools on or
  off, and for coding agent turns. Native Chat accepts UTF-8 text/code files
  (5 MiB each, 12 MiB total per message) and
  PNG/JPEG/WebP images. Only images require confirmed model image capability.
  Invalid UTF-8 and binary documents are rejected; PDF/DOCX extraction, OCR,
  and archives are not implemented. File picking and drag-and-drop work in the
  web and desktop composer. Clipboard file input depends on the browser/webview;
  the current Windows/Linux desktop Ctrl+V fallback pastes text only, so use the
  file picker or drop for attachments there. Tools-on reads/searches private text
  on demand in bounded parts; Tools-off requires whole text to fit a conservative
  model-aware inline budget (64 KiB before conversation overhead when the context
  window is unknown). Oversized current inline input is rejected with Tools-on
  or excerpt guidance, while older history receives explicit omission markers;
  task-backed turns retain only an opaque input reference, metadata, and omission markers
  in conversation artifacts rather than persisting raw private read results.
  Model-generated answers, search queries, and other tool arguments may quote
  file contents and follow ordinary task persistence; this is not a DLP boundary.
  Coding agents accept up to four non-empty files of any type within the same
  5 MiB per-file and 12 MiB combined limits. Two file-bearing coding agent turns
  may run concurrently per Hecate process; later file turns receive a typed
  retryable `429`, while text-only turns remain available. Message
  submission accepts a session-scoped `client_request_id`, and the operator UI
  reuses its persisted queued-item id so same-payload retries cannot dispatch a
  second turn. A process failure after the user row and key commit but before a
  terminal assistant is durable can leave that turn without terminal proof;
  the UI keeps it blocked for transcript review and does not dispatch later FIFO
  work automatically. Uploads still do not accept client idempotency keys, and
  there is no draft-list recovery surface. An upload whose success response is
  lost can remain as a hidden draft until it is at least 24 hours old and a
  later upload runs stale-draft reclamation. The console restores the local
  prompt and Files with an ambiguity warning but never retries automatically.
  To avoid accumulating hidden drafts, delete the chat before uploading those
  files again, or remove them and wait until after 24 hours before a later
  upload triggers reclamation.
- Workspace modes are available for task/project starts, and named Work
  policies have a core API, global preset-management UI, standalone Task
  selection, project/role default selection,
  project-skill pickers, and preset-driven assignment context-packet
  memory/source activation. Hecate Chat can now select a `hecate_chat` or `any`
  preset when the session is created and freezes its narrow runtime snapshot.
  That Chat slice applies provider/model hints, instructions, execution profile,
  tool/write/network posture, and additive mid-loop approval posture to
  tools-on backing Tasks, but deliberately does not inherit project
  memory/source policy, skills, MCP selection, or
  coding agent options. It freezes independent browser grants and exact
  origins for tools-on backing Tasks, with the same local-runtime and mandatory
  per-call approval limits as standalone browser tools. Standalone native Tasks freeze the
  policy's execution, route-hint, instruction, tools, write, network, approval,
  and browser posture at creation but deliberately do not activate Project
  memory, context-source bodies, preset-named skills, or Cairnline coordination.
  Independently, API clients creating non-teammate native chats and operators
  creating standard agent-loop Tasks can explicitly select bounded workspace
  `SKILL.md` files. This opt-in freezes selected bytes
  for model requests; it is not a skill installer, plugin system, implicit
  role/preset activation, script runner, or permission grant. Coding agents
  retain their own skill-loading behavior. Native
  project assignments can include bounded project memory and portable
  `AGENTS.md` workspace-instruction bodies
  when the resolved Work policy explicitly asks for inclusion. Broader
  prompt-content policy for chats, coding agent launches, host-specific guidance
  files, and arbitrary project source documents is still beta-hardening work.
  Tools-on chat still uses the selected workspace with the current chat runtime
  posture.
- Open **Tasks** for full run history, artifacts, and patch review. To retry
  or continue a teammate's work, send a new message in the original conversation.
  Task-level retry and resume are disabled for these runs because several Tasks
  can share the same files.

<a id="external-agents"></a>

## Coding agents

- [DeepSeek Harness](../runtime/external-agents.md#deepseek-harness) is local
  only. Its ACP profile may queue input before reporting a failure. Check
  for changes before retrying. Closing a worker leaves its native log intact.
- Coding agents run as trusted local subprocesses
  in the selected workspace. Hecate supervises lifecycle, approvals, timeouts,
  diagnostics, and Git diff capture, but it does not sandbox those agents or
  own their internal runtime loops.
- Once its user message and running assistant are durable, a coding agent
  turn continues if the originating browser/webview or HTTP connection closes.
  Use **Stop** when it must not keep modifying the workspace. Runtime shutdown,
  including native desktop app Quit—but not merely closing its main window—
  cancels and drains active agents. A Hecate process restart does not resume an
  in-flight turn; startup reconciliation
  marks its running assistant interrupted, although a later prompt may restore
  the stored native ACP session where supported.
- Coding agents require an explicit executable-identity approval per
  runtime host and adapter. Passive discovery measures the canonical path and
  SHA-256 without execution; checks, auth/logout, diagnostics, session startup,
  and deferred embedded-provider launches revalidate the approved identity at
  process start. Opening Teammates or Connections does not run a discovered app.
  This is change detection, not malware or publisher verification:
  `publisher.status` is `unavailable` in V1, and `launcher_only` covers the
  measured wrapper rather than every interpreter or program it dispatches.
  The final launch still uses a filesystem path, so a same-user process can in
  principle swap it after measurement and before OS exec. Revocation blocks
  future launches but does not terminate an already-running direct ACP peer.
- On Windows, every coding agent currently requires a native `.exe`. Hecate
  rejects `.cmd`, `.bat`, `.ps1`, and other launcher forms rather than invoking
  a command shell and trusting an unmeasured wrapper/interpreter chain. Native
  direct peers are assigned to a kill-on-close Job Object before they run.
- Coding agent resource-link file input requires a trusted temporary
  filesystem path. macOS rejects any non-local mount in the canonical temporary
  path or its ancestors. Linux accepts only ext2/3/4, XFS, Btrfs, tmpfs,
  overlayfs, ramfs, or F2FS and rejects every other model, including NFS,
  SMB/CIFS, FUSE, ZFS, AUFS, eCryptfs, and 9p. If the default or a custom
  temporary path fails this check, launch Hecate with `TMPDIR` on an allowlisted
  local filesystem whose canonical ancestors also pass. Rich inputs can still
  overflow into resource-link staging, so advertised image/resource support is
  not a reliable workaround. Cleanup transfers to a runtime-owned janitor that
  outlives the ACP session. Four persistent protected remnants block further
  file-bearing turns for that session; 16 reserved or retained stages block
  file-bearing turns process-wide. Text-only turns remain available.
- Temporary-path redaction covers complete aliases and ordinary accumulated ACP
  chunks, but it is not DLP against the selected trusted agent. A deliberately
  evasive agent can transform a path or split it into unrelated short message
  or activity records that are not individually recognizable as that alias.
- Agent auth and billing state belongs to the underlying CLI account. Hecate
  can classify common failures during a fresh chat launch or an explicit
  Connections **Check** and surface friendly hints, but operators still need to
  use each agent's own login/status flow when credentials expire.
- Cached check results and readiness fixtures are advisory only. They can force
  status indicators in Connections and Teammates for UI testing, but they neither
  authorize nor block a later launch. Real coding agent chats re-resolve and
  revalidate the approved executable and require the underlying CLI and ACP
  adapter to start successfully. Missing, rejected, unapproved, changed, or
  unmeasurable executables and absent required remote credentials remain actual
  launch gates.
- Workspace review is alpha-grade: Hecate keeps captured per-turn Git diffs as
  historical evidence and separately reviews live staged, working-tree, and
  untracked layers with bounded inline previews. Staged and untracked entries
  are read-only; Hecate can discard selected paths only from an exact,
  revision-bound, complete unstaged tracked snapshot. Untracked deletion,
  staging/unstaging, Gitlink/submodule discard, conflict resolution,
  side-by-side hunks, and artifact history are not part of this surface yet.
  **Review** needs a Git checkout and Git available to Hecate. For a plain
  folder, use **Files** to browse the workspace. Recovery instructions stay
  in **Review** when you switch to **Files** and back. After fixing the
  problem, select **Refresh** in **Review** to check again.
  If the runtime's temporary directory is inside the Git checkout, **Review**
  and discard are unavailable. This can affect personal workspaces inside a
  parent checkout. You can still browse **Files**. Set `TMPDIR` (`TMP` or
  `TEMP` on Windows) to a local folder outside the checkout, restart Hecate
  and refresh **Review**.
  Stable previews reject hardlinks on Unix and Windows. Linux/macOS review also
  rejects recognized network, FUSE, and unknown descendant mounts beneath the
  selected workspace and canonical Git metadata/object trees; Git object
  alternates are unsupported. Initial bounded Git discovery still runs before
  those canonical paths are known and can parse live repository configuration.
  OS symlink resolution and root metadata inspection also occur while Hecate
  establishes identity. Windows proves a fixed/RAM drive and stable preview
  handles, but a Git child can still encounter a nested junction/reparse target.
  Those operations and a failing physical local disk are not synchronously
  cancellable, so selected roots, config includes, Git object stores, link
  targets, and host storage health remain availability boundaries. Same-device
  bind mounts and allowlisted overlay backing stores still require host policy.
  Discard rechecks the reviewed workspace directory identity before and after
  Git apply, but Git still enters the worktree by pathname. An adversarial
  same-user process can race a root replacement inside the final syscall
  interval; Hecate reports a post-check mismatch as an unknown outcome, while
  host process/filesystem isolation remains the prevention boundary.

## Deployment

- Docker, bare-binary, and desktop deployments are the supported paths.
- SQLite is the durable default in Docker.
- Postgres is supported for hosted/cloud-runtime state, but schema migration
  tooling is still alpha.
- Multi-node / clustered deployment is out of scope.
- Kubernetes, Helm, Nomad, and hosted deployment matrices are not release
  targets.

## Observability

- Hecate is OpenTelemetry-first for traces, metrics, and logs.
- The [local trace inspector](../runtime/telemetry.md#local-trace-history)
  keeps up to 2,000 completed traces by default. A runtime restart clears
  the list. Use an OpenTelemetry collector for longer history.
- OTLP exporter failures should be treated like deployment misconfiguration;
  Hecate keeps structured stdout logs as the local fallback.

## Operator UI

- The operator UI is usable for the main alpha workflows: provider setup,
  Teammates for conversations and coding agent sessions, request inspection, usage,
  task approvals, and task-run debugging.
- Teammates and Tasks intentionally remain separate top-level surfaces but share
  the same master/detail, list-row, header, selection, status, and action
  grammar. Scheduling lives in Task Detail rather than a third Scheduled
  screen. The Tasks list offers **All**, **Needs attention** (pending
  approval, `awaiting_approval` or failed), **Scheduled** (including paused)
  and **Conversations** (`origin_kind=chat`). On phones and touch screens
  these choices are in the **All tasks** menu next to **New task**.
- Some bulk-management flows and deeper side-by-side artifact review are still
  lighter than a mature settings/governance product.

## Desktop App

- macOS Apple Silicon is the only desktop bundle maintainers currently
  launch-test. Linux `.deb` / `.AppImage` and Windows `.msi` artifacts are
  generated by CI but have not yet been manually tested on real machines, so
  expect bugs. Prefer Docker or the standalone binary tarballs on Linux and
  Windows if you need the more predictable alpha path today.
- Windows bundles are not yet code-signed. SmartScreen shows
  "Windows protected your PC." on first launch; the user-facing
  escape is **More info → Run anyway**. macOS bundles cut by
  `release.yml` with the `APPLE_*` secrets configured are signed
  with Developer ID Application and notarized — first launch on
  a clean Mac shows no Gatekeeper warning. Earlier alpha bundles
  (pre-signing rollout) and any fork build without the secrets
  remain unsigned; right-click → Open on first launch. See
  [desktop-app.md](desktop-app.md) for the full first-launch story.
- Homebrew distribution is not published yet. When it exists, it will improve
  installation and upgrades, but it will not replace Apple Developer ID
  signing/notarization for the native macOS app.
- Desktop artifacts currently built: macOS (Apple Silicon), Linux x86_64,
  Windows x86_64. Only macOS is manually exercised today. macOS Intel, Linux
  arm64, and Windows arm64 are not yet built.
- Per-platform data dir: settings on macOS don't migrate to a Linux
  build of the same version. Multi-machine users keep separate config
  per OS.
