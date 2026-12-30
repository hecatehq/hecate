# Security

Hecate is local-first, single-operator software. This page documents the security model that exists today, what Hecate tries to protect, and what remains the operator's responsibility.

## Threat model

Hecate assumes the operator trusts their own machine, local user account, and selected workspaces.

- The gateway binds to `127.0.0.1:8765` by default.
- Browser requests are same-origin checked: by default, an `Origin` header must match the gateway host. Custom browser frontends must be listed in `HECATE_ALLOWED_ORIGINS`.
- `HECATE_RUNTIME_TOKEN` can require `X-Hecate-Runtime-Token` on Hecate-native `/hecate/v1/*` APIs. This protects the Hecate control plane, including Hecate-native chat and task routes that can spend configured provider credentials. It is an opt-in local guard for Hecate-aware clients, not multi-user authentication, and it does not wrap `/v1/*` endpoints.
- `HECATE_INFERENCE_TOKEN` can require `Authorization: Bearer <token>` or `x-api-key: <token>` on the provider-compatible inference routes: `GET /v1/models`, `POST /v1/chat/completions`, and `POST /v1/messages`. It does not protect Hecate-native `/hecate/v1/*`, `/healthz`, static UI assets, or OTLP `/v1/traces`, `/v1/metrics`, and `/v1/logs`.
- Hecate is not designed to be exposed directly on a network.
- If you bind Hecate to anything other than loopback, startup requires `HECATE_ALLOW_NON_LOOPBACK_BIND=1`. Set it only when you have your own firewall, reverse proxy, or access-control layer in front.
- Hosted runtimes must use `HECATE_REMOTE_RUNTIME_MODE=1` behind the Hecate
  trusted proxy. In that mode, non-health requests require trusted
  `X-Hecate-Remote-*` identity headers plus the internal runtime secret, and
  local-only endpoints remain blocked. Local model providers are also disabled
  unless the runtime is explicitly launched with
  `HECATE_REMOTE_ALLOW_LOCAL_PROVIDERS=1` for an isolated sidecar deployment.
  Local CLI login for coding agents remains disabled unless a single-user personal
  remote runtime explicitly sets `HECATE_PERSONAL_REMOTE_EXTERNAL_AGENT_LOGINS=1`
  and keeps the runtime home/XDG directories on its persistent volume.
  The runtime secret is not public auth; keep the runtime network-private.
- The native Desktop app explicitly enables that personal coding agent login
  posture for its own sidecar. Requests forwarded by its authenticated Cloud
  connector may therefore launch coding agents with the current desktop
  user's existing CLI login state. The login files remain on the computer, but
  remote work can use the associated account or subscription. Turning Remote
  access off stops the connector from accepting those requests; use a separate
  runtime account instead when the registered computer is not a one-person
  boundary.
- Do not put local-only endpoints such as workspace folder selection, "open in editor", local provider discovery, MCP registry discovery, MCP probe, reset-data, or shutdown behind a forwarding proxy. Those endpoints reject non-loopback sockets and `X-Forwarded-For` / `X-Real-IP` headers because they can inspect host-local state, open local OS UI, spawn diagnostic subprocesses, or mutate local operator state. Reset-data is additionally reserved and currently returns `409 conflict` before mutation.
- Plugin registry APIs are also blocked in remote-runtime mode. Plugin rows are
  metadata for operator review: installing a manifest records requested
  capabilities, permissions, auth bindings, and validated MCP-server mount
  candidates, but does not execute plugin code, start plugin-declared MCP
  servers, mount tools, grant secrets, or make connector network calls.
- Do not run Hecate on a shared host where untrusted local users can access the gateway port or data directory.

An [automatic report review](projects.md#automatic-report-reviews) authorizes
future model calls without a separate preview each time. The quoted answer
may include sensitive text or misleading instructions. Quoting is not a
secret filter. The recipient has a separate read-only policy with network and
browser tools disabled; this does not prevent disclosure to its configured
model provider. Use only a trusted route and workspace. The excerpt persists
with the reviewer Run and its conversation, even if the source is later deleted.

The runtime host ID and `HECATE_RUNTIME_HOST_LABEL` are display and continuity
metadata, not authentication credentials. A remote browser must still reach
Hecate through the deployment's authenticated access boundary. When the shell
says `Supervising <host>`, files, tasks, credentials, and coding agents remain
on that runtime host; the browser has not acquired a local shell or copied the
runtime state to its device.

## Runtime boundaries

The [managed GitHub connection](github.md) opens a fixed Hecate Cloud browser
destination. GitHub authorization, repository grants and inspection stay in
the signed-in user's Cloud session. Hecate sends no workspace, runtime token,
repository, PR URL or referrer to that destination.

The separate self-managed GitHub App uses a host-configured private key only
for explicit read-only PR/check inspection. Each temporary installation token
is requested and verified for one allowlisted repository and read-only access;
tokens are never supplied to agents or ordinary tools. Setup reads are passive,
GitHub redirects are refused, and upstream errors are not reflected verbatim.
Keep the App key outside agent workspaces. This is not protection against an
unrestricted process running as the same OS user, which may read that user's
secret files. The settings and inspection routes are local-only: a remote
identity does not establish access to a host-wide installation.

Hecate has different execution and shell-access surfaces with different trust
levels.

| Surface                                               | Boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hecate Chat with tools on / native `agent_loop` tasks | Hecate owns the task loop. Tool calls use WorkspaceFS, ProcessRunner, or GitRunner as appropriate, with env sanitisation, output caps, timeouts, policy checks, approvals, and `bwrap` / `sandbox-exec` wrappers where available. This is not a VM or container boundary.                                                                                                                                                                                                                                                                                                                                                                                   |
| Native browser tools                                  | Eligible Work-policy-backed native Tasks, project assignments, and tools-on Hecate Chat backing Tasks can receive independently granted `browser_inspect` or `browser_flow`. Each call uses one query-free URL, one exact origin, explicit approval, a fresh process/profile, GET/HEAD controls, and bounded plain-text evidence. Inspection disables scripts; flows enable scripts and declared accessibility actions. Non-secret text entry additionally needs its own frozen grant and exact-value approval. These controls are not an OS browser sandbox, hard identity boundary, or guarantee that page handlers or GET requests are side-effect-free. |
| Coding agents                                         | Codex, Claude Code, Grok Build, Gemini CLI, DeepSeek Harness and Mistral Vibe run as trusted local subprocesses in the selected workspace. Hecate supervises lifecycle, approvals, diagnostics, Git diffs, and opt-in workspace-scoped ACP terminal RPCs, but it does not sandbox the agent's internal runtime.                                                                                                                                                                                                                                                                                                                                             |
| Operator shell access                                 | Hecate can open the operator's normal OS terminal from the workspace menu. It can also expose opt-in operator terminal sessions over the local runtime API when `HECATE_OPERATOR_TERMINALS=1`; those sessions are loopback-only, blocked in remote runtime mode, workspace-scoped, env-sanitized, output-bounded, and routed through the same static command checks / OS wrapper path as shell tools where available. Remote and container operators should otherwise use the surrounding infrastructure shell (`ssh`, `docker exec`, `kubectl exec`, provider console, or equivalent) when they need direct host access.                                   |

If you need a hard isolation boundary, run Hecate and its workspaces inside a VM, container, or dedicated OS user that you are comfortable letting tools modify.

The Hecate runtime owns each coding agent turn it admits. Reloading or closing
the browser tab or remote webview does not stop the trusted subprocess, which
may continue modifying its selected workspace.
Use **Stop** before leaving when the work must not continue. Quitting the native
desktop app follows the separate runtime-shutdown path and cancels and drains
active agents.

Hecate-owned command execution should go through governed task-runtime tools,
where WorkspaceFS, ProcessRunner, GitRunner, approvals, timeouts, output caps,
and sandbox policies can apply. Direct operator shells from the local OS or
deployment platform are administrative access to the runtime host, not Hecate
agent tools. Operator terminal sessions created through Hecate are an explicit
local opt-in for supervised command processes; they are not a replacement for a
VM/container boundary and they do not grant agents a new tool by themselves.
Hecate owns a terminal's full Windows Job Object or, on Unix, its dedicated
process group; output drain and workspace writer admission continue until the
owned unit is observed empty. Unix spawn and interactive-code validation blocks
known process-group/session detachers, but it is static best-effort enforcement:
sourced/generated code, arbitrary wrappers, custom binaries, and external
service managers can escape the group. Treat terminal commands as trusted local
subprocesses rather than a hard containment boundary.

Native web discovery is opt-in. The `web_search` agent tool is only advertised
when an operator configures a search provider and API key; it returns bounded
search results, while fetching a result URL still goes through `http_request`
and that tool's SSRF/host policy.

## Native browser capability boundary

Browser setup is an explicit local-operator decision. **Settings → Browser setup**
lists installed candidates without running them; selecting and enabling one
authorizes that installation path, not a checksum-pinned binary, verified
publisher, or malware-free app. Installed updates can change its bytes. Hecate
revalidates the selected canonical path before use, and an explicit executable
environment override takes precedence without fallback. Configuration and
working evidence are separate: successful approved use verifies operation for
the current selection in this process, not trustworthiness. Disable prevents
future admissions but does not cancel an already-running call. Installation
details are available only through local-runtime, loopback-only setup routes;
shared readiness responses do not expose paths. See
[browser setup](../runtime/agent-runtime.md#browser-setup).

Browser capability belongs to Hecate runtime policy, not Cairnline coordination
intent. An Agent Preset may independently grant script-disabled static evidence
with `browser_allowed` and approved interaction with
`browser_interactions_allowed`; both grants share
`browser_allowed_origins`. Hecate snapshots those values when a standard native
Task resolves the Work policy directly or through a project assignment, or
when a new Hecate Chat freezes its selected Chat-compatible policy. Tools-on
Chat backing Tasks copy that frozen grant; Tools off and legacy or non-preset
chats do not gain browser access. Coding agent sessions over ACP, QA, non-preset
Tasks, and remote runtimes never receive these tools.

Non-secret text entry additionally requires `browser_text_entry_allowed`.
Existing interaction grants remain click/wait-only. The exact field and text
must be approved per flow. Supported targets are native main-document
text/search inputs and textareas; password, hidden, file, disabled, read-only,
contenteditable, and autocomplete-marked fields are blocked (explicit `off`
is allowed). Text is limited to 1024 UTF-8 bytes per action. It is disclosed to
the page and retained in tool-call history, so never supply credentials,
payment details, tokens, or personal secrets. This is not DLP or general secret
detection. A fixed isolated-world function sets the exact node rather than
typing into whichever element has keyboard focus. It emits input/change
events, never Enter or a submit command; page handlers may still cause effects.

Each browser call rejects credentials, queries, and fragments, then permits one
exact origin even when the Task snapshot lists more. Loopback, private,
link-local, multicast, and other non-public addresses fail preflight unless the
operator deliberately enables `HECATE_TASK_BROWSER_ALLOW_PRIVATE_IPS`.
Hostname calls pin one preflight-selected address. Origin checks, DNS pinning,
method interception, and private-IP policy reduce accidental scope; they are
application-level checks, not a browser-process firewall or a substitute for a
VM/container network boundary.

`browser_inspect` disables page scripts and service workers and captures only
bounded static text evidence. `browser_flow` enables scripts for one fully
declared approval-bound sequence of 1–6 exact accessibility `click` /
`wait_for` actions and separately granted `fill_text`. It does not accept selectors, coordinates, arbitrary
JavaScript, keyboard commands, secrets, uploads, downloads, screenshots, popups, workers,
realtime transports, or retained sessions. The approval names the query-free
URL and every ordered action. Treat it as authorization for the scripts,
same-origin `GET`/`HEAD` requests, and clicks in that complete flow: a read-like
HTTP method or link click can still change server or application state.

Every call starts a fresh Chromium process and temporary profile, owns the
browser process tree, and removes the profile after teardown. Hecate retries a
failed removal and fails the tool with path-free operator guidance rather than
claiming that cleanup succeeded; a stale temporary profile can remain until the
operator stops Hecate and removes it. Before creation, Hecate canonicalizes the
temporary base, rejects known network/FUSE/unknown filesystem classes, and
rechecks the created directory's opened filesystem handle. Hecate does not
import cookies, saved
logins, storage, extensions, downloads, clipboard, or device permissions.
Machine or enterprise browser policy can nevertheless supply integrated
authentication or client certificates outside profile storage. Use a dedicated
unmanaged browser/container for identity-sensitive destinations.

Evidence is bounded plain text. Static inspection emits `browser_evidence`;
interaction emits `browser_flow_evidence` with ordered action outcomes,
initial/final accessibility snapshots, and network counters. Neither artifact
contains screenshots, directly captured form values or their accessibility descendants, cookies, storage, raw protocol data, or
request/response bodies. If a flow fails after an earlier click, Hecate retains
bounded partial-action evidence and warns that the application may already have
changed. That audit record is evidence of attempted actions, not transactional
rollback.

Page scripts can copy entered text into ordinary visible content, titles, or
accessible labels. Such echoes remain untrusted page evidence; Hecate does not
promise to redact every transformation of non-secret input.

The DevTools relay rejects any browser-to-Hecate protocol message over 4 MiB
and stops a call after 32 MiB of aggregate inbound protocol payload. Security
events are checked synchronously at that bounded relay, scoped to the
browser or exact page session, before they reach the DevTools client. Teardown
waits for admitted observations before deciding whether evidence is complete.
Interactive origin storage is independently quota-limited to 8 MiB inside the ephemeral
profile, and Chromium audio output is muted. These application bounds protect
Hecate's evidence path; they are not a browser sandbox or a precise upper bound
on Chromium's own transient memory and filesystem bookkeeping.
Hecate also disables Chromium Breakpad crash reporting for the launched
process. Machine or enterprise policy outside the temporary profile remains an
operator-controlled boundary and can weaken browser-level privacy assumptions.

<a id="external-agent-executable-trust"></a>

## Coding agent executable trust

Hecate cannot prove that an external program is malware-free. A filename,
`--version` result, auth response, ACP handshake, SHA-256 digest, or operator
approval is not a safety certificate. Version, auth, help, probe, and ACP
commands already execute the candidate, so Hecate treats them as diagnostics,
not authenticity checks.

Catalog discovery and the compatibility health GET are passive. Both resolve
the selected invocation path and validate its canonical regular target; the
catalog additionally measures that target without running it. The catalog's
`executable_trust` object reports one of four states:

- `unavailable` — no eligible executable could be measured, or measurement or
  trust storage failed;
- `unapproved` — Hecate measured a current identity but the operator has not
  approved it for this runtime host and adapter;
- `approved` — the current measurement matches the stored approval;
- `changed` — an approval exists, but the current measurement no longer
  matches it.

The evidence includes invocation and canonical paths, the measured bytes'
SHA-256, file identity, mode and size, a coverage classification, and a publisher
evidence object. Publisher verification is not implemented in V1, so
`publisher.status` is `unavailable`; Hecate does not infer a publisher from the
path, package manager, or filename. `coverage="binary"` means the selected
native executable bytes were measured. `coverage="launcher_only"` means the
measured file can dispatch another mutable program—for example a shebang
script, Volta shim, or package-manager launcher. Hecate displays the observed
launcher chain, but V1 approval covers only the measured launcher bytes, not
every interpreter or downstream program it may select. Windows continues to
reject `.cmd`, `.bat`, `.ps1`, and other non-native launcher forms.

Review and approve the app in **Connections → Coding agents**. The client sends
only the reviewed `identity_token`. The runtime host resolves and measures the
executable again before saving the decision. A stale token fails closed. Decisions are keyed
by runtime host plus adapter and use the configured Hecate backend: memory
decisions last for the process, while SQLite and Postgres decisions survive
restart. They are separate from ACP tool grants.

Every execution surface is gated: **Check**, version/auth/help/model
diagnostics, authenticate/logout, direct ACP session startup, and provider CLI
processes launched by embedded adapters—including a launch deferred until the
first prompt. Hecate measures again immediately before process start and blocks
an unapproved or changed identity. Opening Teammates or Connections never starts a
discovered app. Revocation blocks later launches, but it does not promise to
terminate a direct ACP process that was already running; close or stop that
session separately when immediate cessation matters. Authenticated remote
operators may approve or revoke an identity on the supervised runtime host;
managed ACP authentication remains local-only.

The final check holds a process-local lease across child start so a concurrent
Hecate approval or revocation cannot cross that boundary. The operating system
is still asked to execute a path rather than a pinned open file handle. Another
process running as the same OS user can therefore replace that path in the
small interval between Hecate's final measurement and the OS exec. Protect the
runtime account and installation directories accordingly; V1 does not claim to
close that same-user path-swap/TOCTOU risk.

Hecate does not upload executable bytes or fingerprints to a reputation
service. Future publisher-signature or attestation support can add provenance
evidence, but provenance still would not prove that software is harmless.

## Workspaces

Hecate supports isolated generated workspaces and opt-in in-place workspaces.

- Isolated native task runs create workspaces under a Hecate-managed root from validated task/run IDs.
- In isolated mode, when the task source is a Git repository, Hecate clones it with `git clone --no-hardlinks -- <source> <workspace>`.
- In isolated mode, when the task source is a plain directory, Hecate copies it into the generated workspace.
- Generated workspace paths reject traversal and symlink components before Hecate creates files. Provisioning opens stable root-relative filesystem handles before mutation, populates an owner-writable private staging directory with exclusive no-follow creates, restores copied directory modes while still private, and publishes with an atomic no-replace rename before its final identity check. A destination reservation, path swap, or symlink swap therefore fails closed without redirecting writes or replacing another creator's directory. Failed stages are identity-gated, made owner-writable for cleanup, and report cleanup failures instead of silently leaking private trees. Git sources are first cloned into a private `0700` temporary stage, then copied through the same confined placement path. Platforms without an atomic no-replace primitive fail closed rather than weakening placement.
- Hecate-mediated workspace file operations use the shared WorkspaceFS resolver. This covers native `agent_loop` file/search tools, sandboxed file writes, generated workspace setup, and ACP adapter read/write callbacks. Opt-in ACP terminal RPCs and operator terminal sessions are constrained to the selected workspace before spawn, but still run as trusted subprocess work. They do not sandbox coding agent subprocess internals.
- Operator-selected source directories are canonicalized. Symlinked source repos/folders are allowed by design, because operators may intentionally select them.
- `workspace_mode=in_place` skips clone/copy and runs tools directly in the selected source directory. Treat it as destructive.
- Adding or selecting a workspace in the UI does not clone it. Clone/copy happens only when a native task run provisions an isolated workspace.

Git is used for workspace setup and change review, not as a security boundary. Hecate also uses Git status/diff information to show branch state, changed files, and revertable workspace changes. Hecate-owned Git calls go through the shared GitRunner seam, which validates the workspace directory and runs Git with a sanitized environment; coding agent subprocesses can still run their own Git commands internally.

Live Workspace review is read-only evidence from three distinct Git layers:
staged (HEAD → index), working tree (index → worktree), and untracked. GitRunner
captures the tracked layers and status inventory through its hardened passive
view, scopes a nested workspace to that workspace rather than the surrounding
checkout, and snapshots effective external Git excludes before
inventory. Its private temporary Git metadata directory must remain outside the
inspected worktree; Darwin containment uses Unicode NFD normalization and case
folding so case or NFC/NFD aliases cannot bypass that check. Ignored paths are
not returned. Paths with intent-to-add,
assume-unchanged, skip-worktree, or unmerged state are reported as bounded
review issues instead of being silently treated as clean.

Untracked regular text previews are a deliberate content-disclosure surface.
Each source is limited to 256 KiB. Tracked inline bodies and untracked source
bytes inspected for preview classification share a 4 MiB budget with legacy
compatibility content. Binary source bytes consume the budget even though their
bodies are not returned. Invalid UTF-8, NUL content, binaries, oversized
entries, symlinks, special files, and nested repositories return only a typed
state. On Unix, WorkspaceFS walks from a
pinned root with no-follow directory handles, accepts only a single-link
regular file on the root device, and rewalks the path to prove identity; this
also refuses hardlinks and files reached across a different device. On Windows
it uses `os.Root`, rejects symlink/reparse-like components with `Lstat`, verifies
the opened identity, and refuses files with multiple hardlinks. Before opening
sensitive metadata or preview content, Hecate classifies the most-specific
mounted filesystem and then validates the opened handle. On Linux and macOS it
also rejects recognized network, FUSE, or unknown descendant mounts beneath the
selected review tree and canonical Git metadata/object trees before status or
diff. Non-empty Git object alternates are unsupported. Hecate compares identity,
size, and modification time again after the bounded read. A replacement,
unsupported filesystem, or platform without a safe primitive yields
`unavailable`, never a weaker raw-path read.

This is not a universal storage sandbox. Initial bounded `git rev-parse`
discovery happens before Hecate knows the canonical Git directory and may parse
the live repository configuration; OS symlink resolution and root metadata
inspection also precede final handle validation. On Windows the preflight proves
a fixed or RAM-backed drive and stable preview handles, but the Git child can
still encounter a nested junction/reparse target on that drive. Git subprocess
deadlines bound those children, not synchronous OS metadata calls or a failing
physical local disk. Operators must keep selected roots, Git metadata/object
stores, configuration includes, symlink/junction targets, and host storage on
healthy trusted local storage. Same-device bind mounts and allowlisted overlay
backing stores still require host mount policy.

Every live review response uses `Cache-Control: private, no-store`. In remote
runtime mode, an authenticated operator can still receive the raw bounded text
of an untracked file, so deployment authentication, TLS, reverse-proxy, and
browser-origin controls protect this endpoint as data access—not merely Git
metadata. Review telemetry contains only low-cardinality layer counts,
completeness, discard availability, and bounded reasons. Paths, preview bodies,
and revision values must never become log or telemetry attributes.

Workspace discard separately uses the complete raw **unstaged tracked** Git
patch (index → worktree) as optimistic-concurrency authority. Only the
root-bound `workspace-sha256:` value in `data.discard.revision`, issued from that
exact `DiffSnapshot`, is accepted. The legacy top-level `sha256:` revision is
display evidence only.
Read-only layer patches, opaque entry ids, the legacy top-level projection,
trimmed output, diff stats, stored historical message diffs, and truncated
prefixes are never mutation authority. Staged changes remain visible in Review
but close discard. Intent-to-add, assume-unchanged, skip-worktree, unmerged
state, incomplete or truncated working-tree previews, and exact patches above
the safe limit also prevent authority from being issued. Tracked Gitlinks are
reported as nested repositories and remain read-only because reverse-applying a
root patch cannot safely restore their nested state. The discard endpoint
accepts exactly one known-field JSON object up to 1 MiB and never authorizes
staged changes or untracked-file deletion.

Before the final snapshot, Hecate closes and drains the owning chat lifecycle,
then acquires an exclusive closure from one shared process-local workspace
registry. Canonical equal, parent, and child roots conflict; ordinary siblings
remain independent. Darwin comparisons conservatively normalize every path
component to Unicode NFD and apply Unicode case folding, so case aliases and
NFC/NFD-equivalent spellings, including future paths, share one coordination
domain. Windows comparisons retain case folding. This may serialize case-only
or canonically equivalent siblings on a stricter Darwin volume.
Task provisioning/start admission and execution, coding agent
turns, task-patch apply/revert, opt-in operator terminals, each live opt-in ACP
terminal, and each native agent-loop terminal hold writer admission for the
period in which they can change files. ACP and native agent-loop terminals keep
their own leases after the owning turn or execution attempt ends and release
them only after process-unit exit and output drain are observed. A live writer
makes discard return `409`, while the closure rejects or delays new work
according to that runtime's admission contract. Hecate then rereads the session
and scans bounded, paginated projections of durable non-terminal task runs and
active chats for overlapping workspaces, covering queued or recovered work that
has no currently executing writer lease. Historical terminal runs and inactive
transcripts are excluded before the safety cap is applied; an oversized
active-owner inventory fails closed. SQL backends maintain those projections in
database triggers, so writes from an older gateway during a rolling deployment
cannot disappear from the destructive-admission scan.

With those checks held, Hecate verifies the scoped index flags and staged state,
captures the exact scoped index-to-worktree patch, and compares its root-bound
discard revision with the reviewed token. Conditional reverse apply pins and rechecks the selected
workspace directory identity, reserves Git's conventional index lock through a
handle that survives directory renames, rechecks index visibility, staged
state, and the reviewed patch's live index baseline, and runs `git apply
--reverse --check` before mutation. A committed baseline change or ordinary
overlapping worktree edit found by those gates returns `409` without changing
selected files. The real apply runs under a bounded server-owned context so a
client disconnect cannot cancel it. If that mutating subprocess fails after
preflight, Hecate reports a typed `outcome_unknown` success envelope and forces
refresh/inspection instead of claiming a no-op conflict; an index-lock cleanup
failure is likewise surfaced as a fixed operator warning and closes further
discard. The transient lock excludes well-behaved Git index writers during the
final recheck and apply; it does not exclude direct filesystem or
non-cooperating index writes. Unrelated and non-overlapping edits are preserved.
The registry coordinates one Hecate process only. It is not a distributed lock
or protection against an external editor. The Git child still resolves its
working directory by pathname; a same-user process that replaces that root in
the narrow interval after the last identity check is outside process-local
coordination. Hecate rechecks afterward and reports an unknown outcome, but host
filesystem/process isolation remains the boundary against an adversarial race.
The durable-owner scan, root
identity checks, preflight, and conditional Git apply remain independent
fail-closed
layers rather than a claim of replica-wide atomic exclusion. The revision token
is neither workspace content nor a durable identity, but it can reveal equality
with a known complete unstaged tracked patch. Treat it as sensitive operational
metadata and do not log or persist it.

## Approvals

Approvals are safety gates, not a sandbox.

- Native task approvals block the run until the operator approves or rejects.
- By default, Hecate prompts you when a coding agent asks for permission.
- Review and revoke durable grants in **Connections → Coding agent grants**.
- Auto-approval modes are dangerous for interactive use because they let tool requests proceed without operator review.

A standard Work-policy-backed native Task also freezes the selected policy's
approval posture for mid-loop tool calls. This is an additive Hecate runtime
control, not a portable Cairnline permission and not an override:

- `require` gates every otherwise-permitted call selected from the exact tool
  catalog advertised to the model;
- `block` denies only calls that runtime-wide policy, mandatory browser
  approval, or a `require_approval` MCP-server policy would otherwise gate;
- `inherit` and `allow` add no gate, and `allow` never auto-approves or weakens a
  stricter runtime, browser, workflow, sandbox, or MCP-server decision.

Hard denials are evaluated before the Work policy approval layer. A tools-off,
read-only, network-disabled, browser-unavailable/ungranted, workflow-blocked,
or MCP-blocked action cannot become approvable. The frozen field affects no
pre-execution gate. Tools-on Hecate Chat backing Tasks consume the explicit
approval posture frozen on new Chat sessions; legacy Chat snapshots without it
retain runtime defaults. Coding agents, QA, and Tasks without a snapshot skip
this layer. Coding agent permission requests continue through the ACP approval
and durable-grant path.
A Work policy that combines `block` with a browser grant keeps its configured
origins for inspection but cannot execute the always-approval-gated browser
call. Project-assignment launch readiness and the standalone New Task preview
warn about this combination.

Review broad grants carefully, especially workspace-wide or adapter-wide grants
for file writes, shell commands, Git commands, network access, and MCP tools.
Coding agent grants match Hecate's normalized `tool_kind`, not a vendor's
raw tool label, so an `mcp` grant applies to matching MCP tool requests from
that adapter within the selected scope.

## Secrets and local state

Run local-only endpoints directly on loopback. A proxy can hide the
original client address. Hecate treats the presence of `Forwarded`,
`X-Forwarded-For`, `X-Real-IP`, `X-Forwarded-Host` or `X-Forwarded-Proto`
as a reason to reject these requests, including blank values.

### Connected app accounts

The runtime stores [app accounts](../runtime/runtime-api.md#app-accounts-and-permissions) separately from
teammate profiles. App credentials and profile permissions are encrypted
with the same control-plane key as provider credentials. Each encrypted
record is bound to the namespace, purpose, owner, app and record version.
The local settings API accepts secrets on write and returns status only.
It rejects forwarded requests. Treat access to the runtime, data directory
and bootstrap key as privileged. Encryption does not protect against a
process with access to both the database and that key.

Each operation uses one account. Operator credentials are read-only in
these tools. Personal reads and teammate writes require an exact local
decision. The runtime checks the active grant before each app request
and never falls back to a different identity. Replacing or disconnecting an account
invalidates grants tied to that credential. Deleting a teammate removes
its own credentials and permissions. Provider-side revocation is separate.

The model can see bounded mail, messages and events. Treat all returned
text as untrusted. Avoid broad tool access and review what the model
proposes to disclose. Review records, generated answers and later tool
arguments may contain private content. A credential in a message, shell
command or other ordinary field is outside the account store's protections.

Hecate stores local configuration and operational state on disk.

- Provider credentials and settings are local to the gateway data directory / desktop app data directory.
- Missing SQLite data directories are created as owner-only on POSIX (`0700`), and database files are created or repaired as `0600`. Hecate does not chmod existing parent directories supplied by the operator.
- Postgres DSNs often include usernames and passwords. Store
  `HECATE_POSTGRES_URL` / `DATABASE_URL` in your secret manager, not in code,
  traces, artifacts, or screenshots.
- Do not commit `.env`, SQLite databases, Postgres dumps or DSNs, release keys,
  update signing keys, or platform credential files.
- Coding agent credentials belong to the underlying CLI account. A fresh
  chat launch or an operator-triggered **Check** can surface auth failures, but
  Hecate does not own, proxy, or pool those accounts. See [Coding
  agents](../runtime/external-agents.md#credential-and-account-boundaries) for
  credential and billing notes for individual adapters.
- Stdio MCP servers inherit only runtime-essential environment variables from the gateway. Server credentials must be configured explicitly on that MCP server entry.
- If you expose Hecate beyond loopback while provider credentials are configured, anyone who can reach an unprotected inference path may be able to spend those credentials. Use your own network access control; set `HECATE_INFERENCE_TOKEN` for provider-compatible `/v1/*` clients and `HECATE_RUNTIME_TOKEN` for Hecate-native chat, task, and control-plane clients.
- On self-hosted non-loopback starts, Hecate logs warnings when configured
  provider credentials exist and either shared token is missing. Remote runtime
  mode uses trusted proxy identity instead, so those local token warnings do not
  apply there. The self-hosted warning is conservative advisory output and can
  still appear behind an authenticating reverse proxy.

### Dictation speech and audio

Microphone audio is sensitive operator input. The composer exposes explicit
routes with different disclosure boundaries:

- **Browser speech service** must be selected explicitly. Recognition is owned
  by the browser and may send audio to the browser vendor's cloud service.
  Hecate cannot inspect or enforce that service's retention or network policy,
  so this route is never labelled local. Hecate does not invoke experimental
  static on-device language-pack probes during composer startup.
- **Transcription provider** is the existing cross-browser baseline. Hecate
  records audio, accepts it only on the Hecate-native runtime API, bounds it to
  10 MiB, validates its declared media type against its file signature, and
  holds at most two requests in process at a time. The body exists only in
  transient request/provider memory: Hecate does not write audio to the chat
  attachment store, transcript rows, usage events, traces, metrics, logs, or
  artifacts.

The operator selects one route independently of the chat model or coding
agent that will receive the editable transcript. Hecate never silently retries
through another client service or provider after a failure. Anthropic chat and
coding agent credentials alone do not configure a transcription provider.
For a provider route, Hecate captures the provider's opaque generation and
revalidates it immediately before the upstream call; provider removal,
endpoint/account replacement, or capability removal fails closed before
disclosure. There is no Auto provider route or cross-provider failover. A
configured cloud provider receives the recording; the `local` label describes
provider configuration and is not a network egress firewall. Use a local
LocalAI endpoint when provider-routed audio must stay on the operator's machine,
and enforce destination policy outside Hecate for non-loopback custom URLs.

macOS Dictation and Windows voice typing (`Win+H`) are operating-system input
features that can type directly into the focused composer. Their audio and
recognition remain under the operating system's privacy and network policy;
Hecate receives only the resulting text. They do not use the Hecate dictation
route selector.

Every returned transcript becomes ordinary editable composer text. It is not
auto-sent, but once the operator sends it, normal chat transcript retention and
provider/agent disclosure rules apply. The desktop app requests microphone
permission only when a selected route needs it; browser deployments are subject
to the browser and origin's microphone permission policy. Client speech routes
require HTTPS or a loopback Hecate URL. Provider recording also requires
`getUserMedia` and `MediaRecorder`. The Linux desktop host handles WebKitGTK's
media permission signal but grants only audio-only requests from the exact
active sidecar origin while the owned gateway child is still running; it denies
camera, mismatched-origin, stale-sidecar, and pre-readiness requests. macOS
declares native Microphone and Speech Recognition purpose strings; denied
browser-managed recognition may require enabling Hecate in both macOS privacy
panes. Windows retains WebView2's site permission prompt.
Text-to-speech/read-aloud is separate from these input routes.

### Read-aloud speech output

Read aloud is operator-triggered client playback, not a model or provider
route. Hecate requires a browser-reported voice with `localService=true`,
assigns that voice explicitly, and refuses remote-only/default voices. Response
text does not cross the Hecate API, Tauri IPC, model gateway, or coding agent
adapter for synthesis.

The speech queue derives only from settled assistant `content`. It excludes
attachments, tools and activity, diffs, raw output, context packets, and debug
bundles; announces fenced code as omitted; suppresses Markdown destinations;
replaces URI-shaped visible values with “link”; and bounds both source parsing
and spoken output. For labelled Markdown links, Hecate speaks the non-URI label.
Literal JSX/HTML-like examples and entity spelling outside URI candidates
remain audible because Hecate renders them as ordinary visible text rather than
HTML.
Navigation, message mutation, voice loss, errors, and replacement reads cancel
the prior queue. These controls reduce accidental disclosure but do not make
audio private from people or recording devices near the operator.

### Chat attachment data

Files attached to Hecate Chat are operator data and can be sensitive. Hecate
stores their binary bodies in the chat attachment backend (`memory`, SQLite, or
Postgres), separately from transcript JSON. Message rows and API snapshots keep
only immutable metadata; file bytes and base64 are not written to SSE frames,
traces, logs, metrics, errors, or the browser's persisted queued-prompt state.
Deleting a chat deletes its attachment bodies, while deleting an already-linked
individual attachment is blocked to preserve transcript integrity.

Queued chat message idempotency stores a session-scoped client request id, a
SHA-256 fingerprint of the canonical request payload, ownership/commit state,
and the committed message id. It does not store the prompt, system prompt, MCP
configuration, or attachment body a second time. The fingerprint still reveals
request equality and may be guessable for low-entropy content, so protect
SQLite files and Postgres backups as operator data.

Before commit, the operator UI stores each queued text prompt and route snapshot
in a separate local-storage record. Same-origin tabs in the same browser profile
can therefore observe that content and coordinate its delivery fence. The queue
is not copied to Hecate's server, another browser profile, or another device
until the message API commits the user transcript row. Browser-profile access
should be treated as access to unsent prompt content.
Hecate verifies queue writes and removals instead of assuming the browser
accepted them. Each mutation writes a new immutable physical key containing the
queue-lineage generation (called the reset generation internally), a random
revision, and the logical item id, verifies that
record, and only then retires the exact previous revision. Multiple surviving
revisions are quarantined instead of choosing one silently. Failed edits do not
revoke an ambiguous `submitting` fence; a failed edit of a ready item removes
only its exact older revision and blocks the in-memory replacement.

A logical Remove first records an immutable, generation-scoped tombstone for the
SHA-256 fingerprint of the exact canonical queue payload (excluding its storage
revision). A matching payload is suppressed; a different payload with the same
logical id is preserved as a manual conflict, and a concurrent `submitting`
replacement remains fenced for status reconciliation. Tombstones contain no
prompt, but their hashes reveal payload equality and may be guessable for
low-entropy prompts. They remain until explicit queue cleanup or browser site-data
cleanup, so protect browser-profile storage as operator data.

Earlier queue formats used mutable revisionless keys. Because browser storage
has no compare-and-delete operation, Hecate cannot safely erase one of those
keys while another tab may be replacing it. Migration writes a prompt-free
SHA-256 fingerprint marker and leaves the mutable row as a suppressed legacy
shadow. A matching shadow stays consumed after its immutable revision is
submitted or removed; a changed shadow is surfaced as blocked conflict state.
The legacy prompt and equality-revealing marker can remain until explicit queue cleanup or
manual browser site-data cleanup.

New queue records retain their originating project id solely for browser-side
deletion cleanup; legacy records whose project owner cannot be inferred and raw
records that cannot be audited make that cleanup fail closed. Single-chat
deletion first writes a queue-lineage-generation-scoped session tombstone containing no
prompt metadata; queue admission, cross-tab events, reload, and cleanup all use
that fence to prevent a stale tab from resurrecting work for the deleted chat.
After any project
tombstone, unknown-owner records are quarantined from delivery because Hecate
cannot prove they are unrelated. An explicit empty id distinguishes a newly
project-free prompt from a legacy prompt with unknown ownership. Project
deletion writes a profile-wide id tombstone, stamped with the queue-lineage generation,
before cleanup; enqueue admission, cross-tab notifications, and reload recovery
use it to reject or purge late records. Explicit all-session browser-queue
cleanup can advance the profile-wide queue-lineage epoch to quarantine stale
open tabs; the disabled server reset endpoint does not invoke this action. That
cleanup snapshots and post-audits item revisions, project and session tombstones, exact-item
tombstones, legacy-migration markers, and the prompt-bearing legacy whole-array key;
old-generation cleanup cannot address a fresh same-id revision in the new
generation. Unreadable epoch, item, marker, or tombstone metadata fails closed.
Empty or whitespace-padded epochs are noncanonical and fail closed too.

Content reads are session-scoped Hecate-native API requests. Loopback clients
remain inside the normal local operator boundary; remote-runtime and protected
self-hosted clients must send the configured runtime credential. Supported
PNG, JPEG, and WebP responses use `Content-Disposition: inline`; other files
use `Content-Disposition: attachment`. Every response carries its normalized
stored media type, `X-Content-Type-Options: nosniff`,
`Content-Security-Policy: sandbox; default-src 'none'`, and private/no-store
caching. The UI fetches content through its normal API client, which adds the
runtime-token header when that optional guard is configured, and uses revocable
Blob URLs for image display. A four-slot process gate is acquired before the
attachment store is read and held through integrity validation and the body
write. Saturated reads fail with a typed `429`; admitted writes have a
route-local 30-second socket deadline. Content delivery is also a counted chat
lifecycle operation, so chat deletion waits for an admitted lookup and write
instead of deleting the body while it is being served.

Hecate-owned turns accept PNG, JPEG, and WebP images with Tools on or off.
Coding agent turns also accept arbitrary files as opaque inputs. Both modes
accept at most four files per message, with a 5 MiB per-file limit and a 12 MiB
combined-message limit. Direct-model rasters require MIME/magic-byte agreement,
full decoding, an 8000-pixel axis limit, and a 16-megapixel decoded limit. A
coding agent file detected as one of those rasters is promoted to image
handling only after the same bounded decode succeeds; malformed or
over-dimension image-like bytes remain accepted as an inert
`application/octet-stream` file. Hecate does not decode, scan, or sanitize
other coding agent file formats. It normalizes filenames, generates ids,
computes SHA-256 digests, and preserves the accepted original bytes. In particular, it
does not strip EXIF, GPS, color-profile, or other embedded image metadata.
Remove sensitive metadata before uploading. The normalized filename and raw SHA-256
digest are also returned in Hecate-native upload and session metadata. They are
operator-visible metadata, not confidentiality controls: a filename can reveal
sensitive wording, while a stable digest reveals repeated content and lets a
client that can read the session API test for a known file. Rename sensitive
files before upload when the display name itself matters, and do not treat the
digest as proof of secrecy or ownership. Protect session API responses,
database snapshots, and backups as sensitive metadata even when attachment
bodies are handled separately. SVG and other arbitrary formats are not
direct-model image inputs. A coding agent receives them only as files.
Remote image URLs and filesystem paths supplied by the client remain outside
this attachment surface. Tools-on task state persists only an opaque chat
message reference; the runtime hydrates the body under the image-turn gate and
replaces image blocks (including remote URLs) with an omission marker before
writing conversation artifacts. Same-input resumes and retries rehydrate from
the reference instead of persisting the body.
A fixed two-slot gate per Hecate process bounds concurrent upload body reads and
image decodes; a saturated upload is rejected with `429` before
its body is read. Each admitted body must finish reading within 60 seconds;
Hecate applies a route-local socket read deadline, closes a stalled body and its
expired HTTP/1 connection, and releases its slot without imposing a global
server read timeout on SSE or other streaming routes. Unlinked drafts are
bounded to eight and 40 MiB per session. They become reclaimable after 24 hours
and are deleted when another attachment is staged anywhere in the attachment store;
linked transcript bodies
never expire before chat deletion. Draft and linked bodies together are capped
at 512 MiB per chat. The aggregate cap is 512 MiB for the memory backend and 4
GiB for SQLite/Postgres. Direct-model history has a 12 MiB stored-image budget
and fails closed on stored filename, creation-time, size, or digest mismatch.
A separate two-slot process gate bounds concurrent attachment claims,
historical body reads, base64 expansion, provider serialization, and provider
calls for image-bearing turns. Saturation returns `429 chat.image_turn_busy`
before draft claim or transcript mutation; text-only turns remain available.
A second two-slot process gate bounds coding agent attachment claims,
hydration, private staging, and synchronous ACP prompt lifetime across
workspaces. Saturation returns `429 chat.external_file_turn_busy` before draft
claim or transcript mutation; text-only coding agent turns remain available.
Immediately before persistence, an upload rechecks the per-session lifecycle
generation captured before its first session read. That snapshot is a bounded
request lease rather than a permanent process tombstone. Delete and native
close serialize with each other, reread the authoritative session, and wait for
writes admitted first; an upload delayed behind destructive ownership is
rejected without persisting. If an independent attachment store commits after
owner loss and its compensating draft delete cannot be verified, Hecate returns
a fixed `500` without attachment identifiers, filenames, digests, body bytes,
or raw storage errors. Clients treat that result as ambiguous and do not
automatically retry the bytes. Unknown upload, content-read, draft-delete, and
session-cleanup failures use the same fixed-message boundary; SQL text,
database connection strings, and store error bodies remain internal. A replay
of the exact `client_request_id` and attachment-bearing payload repairs a pending
claim for an already-committed user message before it reports success.

Attaching a file to a coding agent turn authorizes Hecate to disclose it to
that selected local agent process. At the final `session/prompt` boundary,
Hecate uses only the live capabilities returned when that exact ACP session was
initialized. A supported raster becomes an ACP `image` block only when the
session advertises image input. Otherwise Hecate uses an embedded `resource`
only when embedded context is advertised. The baseline fallback is a
`resource_link` to an exact read-only file in a private per-turn temporary
directory. Rich blocks share a cumulative 768 KiB encoded wire budget, leaving
256 KiB of headroom below the supported adapters' 1 MiB JSON-RPC line limit.
The accounting uses actual serialized block sizes, so prompt text, base64
expansion, and JSON escaping all consume that budget; an overflow file is
staged even when the corresponding rich capability is advertised, while prompt
text that exceeds the budget fails before ACP dispatch. Hecate preflights raw
payload size before allocating base64 or serialized rich-block copies.
Built-in command bridges render the staged URI only into the originating
provider command. Their bounded transcript records attachment name and MIME
metadata and removes URI/path aliases echoed in assistant text, so a deleted
path is not replayed in a later turn.
An already-cancelled turn also fails before prompt construction, and the
runtime rechecks cancellation immediately before `session/prompt`. Hecate's ACP
filesystem callback allows only that exact staged path, never widens the
workspace filesystem boundary, and rejects every other read or write inside the
stage namespace before workspace fallback. Immediately before dispatch, Hecate
rechecks the retained parent, ancestor, directory, and child identities.
If the adapter proves that the provider-native conversation is missing before
any output, Hecate may rebuild and disclose the same prompt blocks once to a
fresh session of that same selected adapter. This requires a durable transcript
with no successful or ambiguous agent turn, and Hecate persists the replacement
native id before retrying. A persistence failure, cancellation before the
commit, partial output, file change, completed tool, compacted history, unknown
activity, or unclassified adapter error prevents redisclosure.
The current turn must contain only the command bridge's outer prompt-subprocess
start and failed-finish records; any provider update or inner tool fails closed.
Historical raw diagnostics must either contain that exact pair or the narrowly
recognized process-command-not-found failure. When file privacy replaces raw
diagnostics with the fixed withheld marker, one matching failed outer-command
activity is required instead. Unknown or empty activity statuses are never
treated as proof that a tool was harmless.
The separate process-scoped adapter path may replace an unloadable id after an
adapter restart because that catalog contract explicitly says the id cannot
outlive the process. It keeps the fresh in-memory session unpublished while the
durable callback runs, then uses the same persist-before-prompt rule. Durable
and unknown scopes do not take that path. After either callback commits, every
shutdown or cancellation result retains the replacement id so final settlement
cannot write the stale id back.

On Darwin and Linux, Hecate retains handles for the canonical temporary parent
and its ancestors, requires root/current-user ownership, requires sticky
protection on writable directories, and rejects extended ACLs. It creates the
random directory and children relative to those handles with no-follow,
exclusive operations. Every verified Darwin handle must report `MNT_LOCAL`
before Hecate relies on mode bits and the native ACL tools. Every verified Linux
handle must report ext2/3/4, XFS, Btrfs, tmpfs, overlayfs, ramfs, or F2FS through
`fstatfs`; every other model fails closed, including NFS, SMB/CIFS, FUSE, ZFS,
AUFS, eCryptfs, and 9p. Linux tolerates an unsupported POSIX ACL xattr operation
only after that filesystem check, where mode bits remain the complete effective
model. Darwin and Linux remove and read back ACL state before any prompt byte is written;
Hecate also verifies the directory as `0700` and each empty file as `0600`, then
seals files as `0400` and the directory as `0500`. A custom temporary path and
every canonical ancestor mount must satisfy these checks. When the default does
not, launch Hecate with `TMPDIR` on an allowlisted local filesystem whose
canonical ancestors also pass. Other Unix builds fail this fallback closed
rather than relying on inherited defaults.

On Windows, the temporary parent and every retained ancestor must resolve to
non-reparse directories on a local drive owned by the current user,
LocalSystem, Administrators, or the fixed Windows Modules Installer
(TrustedInstaller) service SID and without an effective untrusted DACL grant
for delete-child, direct delete, DACL replacement, or owner replacement.
TrustedInstaller is accepted only while auditing pre-existing managed parents
and ancestors; Hecate-created staging directories remain current-user-owned and
never grant that service access.
Inherit-only entries do not control the directory on which they appear; every
existing descendant is audited separately and the new stage cannot inherit
them. The stage directory is created relative to the retained parent with a
current-user owner and a protected inheritable DACL granting only the current
user and LocalSystem in the atomic create operation. Hecate reads that exact
shape back before creating children. Each empty child is created relative to
the retained directory with an explicit current-user owner and protected DACL
for the current user and LocalSystem, then read back before writing. Completed
files receive protected read-only DACLs, while the completed directory receives
the same process-user and LocalSystem access without inheritable ACEs. Both are
verified again. Before dispatch, Hecate replaces each
write-capable construction handle with a read/identity-only retained handle
whose sharing permits ordinary readers that decline write sharing. After prompt
settlement and identity verification, cleanup first reopens the exact directory
relative to the retained parent with owner `WRITE_DAC` plus identity rights,
verifies the sealed DACL, and restores a non-inheritable private full-control
DACL through that handle. Avoiding propagation during seal and cleanup also
avoids filesystem normalization of generic inheritable ACEs. Hecate records
that intermediate state across retries, then reacquires the
same directory with mutation rights. After re-verifying child identity, Hecate
closes its own retained child handles immediately before the same-parent
quarantine rename because Windows forbids renaming a directory with open
descendants. A still-open external reader makes that transition retry and
eventually report failure rather than weakening identity checks. UNC,
remote-drive, or reparse resolutions fail before staging.

Prompt completion first clears Hecate's body references, moves the retained
stage to a fresh random quarantine name relative to its retained parent, and
removes children and the directory relative to retained handles. The complete
quarantine, permission-preparation, and removal transition is retried four
times with bounded backoff. After removal succeeds, Hecate records that state
and gives the retained-handle removal proof its own bounded retries; it never
re-enters pathname-based quarantine or permission work after the name may have
disappeared. Cleanup never changes permissions through the
advertised pathname; substitution or identity drift fails closed and preserves
the retained identity for a later retry. If every synchronous attempt fails,
the turn reports an error and transfers the exact identities to one
runtime-owned cleanup quarantine. Its single background janitor retries them,
including after the originating ACP session has retired, and session shutdown
wakes it again after the agent process releases its handles. At most four
failed stages are retained for one session and at most 16 file-turn
reservations or failed stages exist process-wide. Further file-bearing turns
fail closed when either bound is full until cleanup makes room; text-only turns
remain available. A persistently protected remnant can remain in the OS
temporary directory; stop Hecate and its agent processes before removing it.

Session shutdown closes new-turn admission before observing the active turn.
Each turn owns that lifecycle from before workspace-diff capture through final
result settlement. After bounded cancellation and provider-process termination,
shutdown drains that full-turn owner again before it snapshots or waits for the
cleanup backlog. A stubborn turn or stage returns an explicit close error while
the runtime-owned bounded janitor keeps the retained identity for later cleanup.
After the final handle-bound identity audit, Hecate rechecks turn cancellation
immediately before `session/prompt`. If cancellation won during that audit, it
clears the in-memory prompt files and removes or retains cleanup ownership
without disclosing the resource link to the agent.

The per-turn redactor retains only staged path aliases, never attachment bodies.
It masks complete path/URI aliases and ordinary accumulated ACP chunking from
visible output, activities, terminal previews (including late exits), stop
reasons, and errors. Permission requests are reconstructed from sanitized typed
data before approval persistence and fail closed if a protocol identifier would
change. Available commands, config-option updates, and direct config-write
responses redact human-facing fields and drop entries whose protocol identifiers
or values would change. The body-free alias redactors remain for the ACP session
lifetime, so delayed permission requests and direct config responses stay covered
after the originating turn and cleanup proof. Original typed-control wire records
are withheld so a delayed update cannot repersist an old alias in a later turn.
Raw ACP diagnostics are also withheld for turns that
emitted staged-turn raw data because arbitrary protocol chunking cannot be
reconstructed safely. This
turn redaction is complemented by a process-wide ACP SDK diagnostic boundary:
the receive loop cannot start until its structural logger is installed, and
peer-controlled protocol payloads, identifiers, methods, and error values are
dropped before local or exported logging. Only fixed diagnostic event names and
bounded queue counters survive. Native close/delete RPC failures likewise retain
only a fixed classification and numeric code, never peer message or data.
Together, these controls defend against
accidental disclosure; they are not DLP against the selected trusted
agent: an agent can deliberately transform a path or segment it into unrelated
short message/activity records that are not individually identifiable as an
alias. The exact callback read remains available only while the prompt is
active. Its body-free stage and quarantine namespaces remain denied across
later callbacks and turns until handle-bound cleanup proves removal, so a
protected remnant cannot fall through to ordinary workspace reads. Absolute,
file-URI, and relative spellings are compared against lexical and canonical
workspace roots, and alias registration cannot cross an in-flight WorkspaceFS
read or write.

Adapter stderr is captured only as a bounded startup-failure diagnostic. After
initialization and initial session/model/config selection succeed, Hecate
zeroes that buffer under its writer lock and discards later stderr for the
session lifetime before any prompt can carry attachment bytes or staged paths.

This stage is not an isolation boundary against another process running as the
same OS user. Such a process can change owner-controlled modes or DACLs, or
inspect the stage if it discovers the path. Staging limits accidental exposure
and untrusted-principal inheritance; it is a disclosure mechanism for the
selected trusted subprocess, not a sandbox around that subprocess. The agent
and any service it contacts can process supplied content under their own
security and retention terms.

Attaching an image authorizes Hecate to send that image to an upstream model
provider. With an explicit provider route, that is the selected provider. With
Auto, Hecate resolves an eligible image-capable provider only when the turn is
sent, so the concrete egress destination cannot be reviewed in advance. Select
an explicit provider when deterministic provider or account egress matters,
and review the image contents before sending. Local-first storage does not make
a cloud provider call local. A same-provider retry can resend the image after a
transient failure, and later text turns can resend recent stored images to that
same configured provider generation as bounded model history. Hecate binds
hydrated bytes to both the canonical runtime name and an opaque, non-secret
configuration generation, then revalidates both immediately before the provider
call. Credential rotation, endpoint/account/configuration changes,
delete-and-recreate, and same-name replacement therefore cannot inherit prior
image access. Legacy rows
without a generation and recreated runtime-only providers omit historical
bytes. A turn that fails before any provider call also keeps no generation, so
its stored bytes are omitted from later history. The internal generation is
persisted only as a disclosure fence and is not returned by APIs or written to
telemetry, logs, or errors. Hecate also
disables cross-provider failover for hydrated image requests and omits
historical bytes when an Auto provider boundary is unresolved.

Provider-compatible `/v1/chat/completions` and `/v1/messages` image blocks are
not retained as Hecate attachments and do not require Hecate-native capability
admission, so custom providers can receive their native rich-content shape.
Their encoded JSON body is capped at 32 MiB and must arrive within 60 seconds.
Auto routing may choose the initial destination, and a same-provider retry may
resend the image, but Hecate does not fail the request over to a second
provider. The selected opaque provider instance is revalidated immediately
before each non-streaming or streaming dispatch, so a same-name replacement
cannot retarget the request. Compatibility image URLs are limited to HTTP(S) or
valid base64 image data URIs. Provider HTTP and SSE errors are converted to typed failures;
Hecate constrains error-type tokens and removes hierarchical URL userinfo,
query, and fragment components before error text reaches clients, logs, traces,
telemetry, or provider health. URL paths remain diagnostic text; do not place
credentials in path segments.

Hecate does not apply application-layer encryption to attachment bodies. The
memory backend holds them as process memory; SQLite and Postgres persist the
original bytes as database blobs. At-rest, transport, snapshot, and backup
protection therefore comes from the host filesystem or volume encryption and
the configured database. Restrict access to the Hecate data directory (for
Docker, `/data`), Postgres roles and network paths, volume snapshots, and
backups as carefully as the source attachments.

### Bootstrap key today

Persisted app, provider and MCP literal credentials are encrypted
with a gateway-local AES-GCM control-plane key. Hecate resolves that key at
startup:

1. If `HECATE_CONTROL_PLANE_SECRET_KEY` is set, Hecate validates that
   base64-encoded 32-byte key, uses it for this run, and persists it to the
   bootstrap file.
2. Otherwise Hecate loads `hecate.bootstrap.json` from the data directory, or
   from `HECATE_BOOTSTRAP_FILE` when that path is set.
3. If no bootstrap file exists, Hecate generates a new key and writes the file.

The file-backed bootstrap path is intentionally local and boring:

- An env-provided key is not env-only storage. On startup it overwrites the
  bootstrap file at the resolved path, and that path must be writable.
- POSIX platforms create the bootstrap file with `0600` permissions and repair
  broader group/world modes on startup. Stricter owner-only modes such as
  `0400` are accepted.
- Windows uses Go's cross-platform file-mode APIs for the file-backed path, but
  those APIs do not rewrite existing DACLs. Treat the OS account and data
  directory ACL as part of the local operator boundary on Windows.
- Docker and headless installs keep using the file-backed path by default. If
  you mount the data directory or `HECATE_BOOTSTRAP_FILE` separately, keep the
  host-side permissions private to the operator or service account.

If Hecate cannot validate or secure the bootstrap source, startup fails closed.
The desktop app startup screen and `gateway.log` include the affected path or
environment override; fix ownership, ACLs, POSIX mode bits, or unset an invalid
`HECATE_CONTROL_PLANE_SECRET_KEY` override before restarting.

This protects against accidental disclosure from the settings database alone,
but it is not a vault boundary. A process running as the same OS user that can
read both the database and bootstrap key can decrypt stored credentials.

Back up the settings database and bootstrap key together when you want stored
credentials to survive a restore. If the bootstrap key is deleted, lost, or
changed while keeping the old database, existing encrypted credentials cannot be
decrypted. Changing `HECATE_CONTROL_PLANE_SECRET_KEY` has the same effect
unless you also rekey the encrypted rows. Restore the original key if
possible. Otherwise, re-enter provider, MCP and app credentials. For each
app reporting `reset_required`, [clear its saved permissions](../runtime/runtime-api.md#app-accounts-and-permissions)
with all three flags off, then grant the intended permissions again.

### Key storage roadmap

The file-backed key is good enough for the local operator console today, but
desktop builds should eventually prefer OS-backed storage:

- macOS: store the bootstrap key in Keychain, scoped to the signed Hecate app
  or current user, with the file-backed path kept for explicit overrides and
  non-desktop launches.
- Windows: store the key in Credential Manager or a DPAPI/CNG-protected secret
  bound to the current user profile. Do not claim DACL hardening for existing
  files until Hecate actively manages those ACLs.
- Linux desktop: use Secret Service/libsecret when a user session service is
  available, with file-backed bootstrap as the fallback for servers, CI, Docker,
  and minimal window managers.

The migration should be explicit in metadata: record which key source is in
use, import an existing file-backed key into the OS key store on first eligible
desktop launch, keep migration idempotent, and preserve `HECATE_BOOTSTRAP_FILE`
and `HECATE_CONTROL_PLANE_SECRET_KEY` as operator-controlled escape hatches.
Tests should cover missing keychain items, locked or unavailable keychains,
idempotent migration, fallback behavior, and recovery messaging.

## Native app and sidecar

The desktop app is a Tauri shell that bundles the main `hecate` runtime, which
it launches in gateway mode as its sidecar.

- The app launches `hecate` as a sidecar on a free loopback port.
- macOS release bundles cut by `release.yml` with the `APPLE_*` secrets configured are signed + notarized (Developer ID Application) and are the only desktop bundles maintainers currently launch-test.
- Linux and Windows desktop artifacts are CI-built but have not yet been manually tested on real machines. Treat them as experimental and expect platform-specific bugs until that smoke coverage exists.
- Windows bundles are not yet code-signed, so SmartScreen warnings are expected on first launch once the MSI is manually tested.
- Closing the main window keeps the sidecar running in background mode when the
  tray is available; explicit Quit drains and stops it. If tray creation fails,
  closing falls back to graceful Quit.
- The tray, icon, and native menus are owned by Rust code. The remote gateway
  webview is not granted Tauri image, tray, or menu permissions, so it cannot
  read arbitrary local images or remove the recovery path for a hidden window.
- The webview is not granted the Tauri process-restart permission. Desktop
  updates use narrow native commands and a native-issued monotonic attempt
  token. The token can only cancel or execute its matching updater restart, so
  a newer attempt cannot resurrect a stale one. Cancellation and the native
  pre-drain commit share one state-machine lock: cancellation wins before the
  irreversible boundary, while a later request reports `too_late`. The native
  flow confirms active-task interruption, drains the sidecar, and only then
  requests a process restart.

## Dependency and advisory handling

Hecate uses GitHub Dependabot and CodeQL to catch dependency and code-scanning issues.

- Fixable advisories should be handled by updating dependencies or hardening the relevant code path.
- Windows updater extraction uses `tauri-plugin-updater` 2.14.1 with locked
  `zip` 9.3.0. The regression guard rejects ZIP versions below 9.0.5, the first
  release fixing all three reported ZIP advisories: [header interpretation
  mismatch](https://github.com/zip-rs/zip2/security/advisories/GHSA-m665-v7pm-7grj),
  [symlink allocation denial of service](https://github.com/zip-rs/zip2/security/advisories/GHSA-q7v9-x93c-xqv3),
  and [incomplete AES authentication](https://github.com/zip-rs/zip2/security/advisories/GHSA-8hxf-qr8p-62x4).
  [Upstream updater 2.14.1](https://github.com/tauri-apps/plugins-workspace/releases/tag/updater-v2.14.1)
  accepts ZIP 9; the old updater's ZIP 4 constraint cannot resolve those fixes.
  This requires the Tauri 2.12 stack and Rust 1.90.0 or newer.
- Downloaded updater payloads still require the configured signature before
  extraction/installation; release-side verification uses the same
  `minisign-verify` 0.3 as the updater. Release notes and availability metadata
  are not signed. Existing unversioned signatures remain accepted; this
  upgrade does not opt into `requireSignedVersion` or change signing keys,
  native drain/restart commands, or webview grants. The updater retains
  rustls/archive support without newly enabling the optional `system-proxy`
  feature. Dependency graph checks are not Windows runtime validation.
- Some transitive advisories can be upstream-blocked. The current Tauri Linux
  stack depends on `gtk ^0.18`, which requires `glib ^0.18`; `glib >=0.20`
  cannot be forced safely until the Tauri/GTK stack moves.
- Hecate vendors the published `glib` 0.18.5 source with the byte-identical
  upstream `VariantStrIter` soundness fix for RUSTSEC-2024-0429. Linux CI runs
  the upstream iterator regression under release optimization, where the
  unpatched code crashes. The provenance and removal condition live in
  `tauri/vendor/glib-0.18.5/HECATE-PATCH.md`.
- Remove a downstream patch as soon as a maintained compatible dependency is
  available. Until then, keep its provenance, regression, and release impact
  explicit instead of silently suppressing the advisory.

## Operator checklist

- Keep the default loopback bind unless you add your own network protection.
- Use trusted workspaces, especially for in-place mode and coding agent sessions.
- Review each coding agent's canonical path, fingerprint, and coverage before
  approval; investigate every `changed` state instead of approving reflexively.
- Prefer prompt-mode approvals for interactive use.
- Revoke durable grants you no longer need.
- Keep Hecate, the desktop app, and coding agent CLIs updated.
- Run high-risk workflows under a dedicated OS user, VM, or container.

## Reporting vulnerabilities

Use the repository-level [security policy](../../SECURITY.md) for supported
versions, reporting steps, and response expectations. If private vulnerability
reporting is unavailable, open a minimal public issue asking for a private
security contact and avoid posting exploit details publicly.
