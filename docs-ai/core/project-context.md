# Project context

Hecate is an open-source AI assistant and the runtime that supervises its
work. In **Teammates → No project**, Hecate is the default assistant.
The sidebar lists optional teammates and their conversations. Inside a project,
new native conversations require a choice from the current roster.

On a fresh local install, **Cloud model** and **Local model** connect
Hecate to a model with tool support. Hecate manages the workspace.
**Coding agent** lets you use an installed CLI with its own account
and a trusted folder. Keep discovery and selection passive. Require
approval of the measured executable in **Connections** before launch.
Keep agent credentials separate from Hecate's model providers.

The Go runtime embeds the React UI, serves OpenAI- and Anthropic-compatible
gateway requests and runs native tool-enabled turns as visible `agent_loop`
Tasks. It supervises coding agents through ACP and serves local ACP clients
through `hecate acp serve`. The runtime and UI run locally by default.
The gateway binds to `127.0.0.1`. Local deployments use `memory` or `sqlite`
and hosted deployments can use Postgres.

Hecate owns execution, tool policy, approvals, artifacts, usage and
OpenTelemetry traces. Cairnline owns portable project coordination.
Build assistant behavior from Work policies, profiles, project memory
and explicit context. Keep decisions, costs, failures and traces visible.

The Projects surface is the operator cockpit for coordinating project-scoped
teams of agents: project roles describe who should do the work, assignments and
handoffs record collaboration state, Tasks and Teammates remain the execution
surfaces, project memory/context carries reviewed knowledge forward, and the
project skills registry exposes local `SKILL.md` metadata for roles and agent
presets without granting tools, injecting bodies, or executing skill scripts.
The operator UI can manage agent presets and pick registered project skills for
roles/presets; those selections remain metadata until launch-time resolution.
Projects V1 is a usable local cockpit substrate, not a Planner/Manager agent:
new project work should improve setup, inspection, evidence, and deliberate
operator actions unless a separate proposal changes that boundary.
Agent preset responses include immutable built-in presets such as
`implementation`, `planning`, and `review_qa`; those built-ins are selectable
defaults, not persisted rows or operator-editable project memory.
Project roots are concrete checkouts, not project identity: one project can span
the main checkout and linked Git worktrees, while newly discovered worktree roots
stay inactive until the operator enables them. Context discovery must not treat
nested `.worktrees`, `.claude/worktrees`, or other nested Git checkouts as
inherited guidance for the parent root.
Work items and assignments may select a concrete project root; launch resolution
uses assignment root, then work-item root, then project default root, then the
first active root. Worktree creation is an explicit operator action and is
bounded to a direct child of the selected base root's `.worktrees/` directory
in V1; do not create or assume sibling/nested checkout paths outside registered
roots.
Preset memory/source policies now control whether assignment context packets
mark project memory and source metadata active, visible-only, or omitted. Native
project assignments can include bounded project memory and portable `AGENTS.md`
workspace-instruction bodies only when the resolved preset explicitly includes
them; host-specific guidance files and skill bodies remain metadata-only.
Project-linked Hecate Chat uses a bounded project prelude in the chat system
prompt and records that policy in the context packet; project context-source
file bodies, host-specific guidance file bodies, and `SKILL.md` bodies are not
loaded through project-prelude resolution. Independently, new native Chats and
standard native Tasks may explicitly select `workspace_skills` by path and
fingerprint. `workspaceskills` reads bounded files through stable WorkspaceFS,
freezes bodies as private runtime state, and adds them only to transient model
requests. API/Context Inspector metadata and conversation artifacts must never
contain these source bodies. Selection grants no tools, scripts, reference
autoload, or permission changes; preset/role `skill_ids` remain inert metadata.
External Agent chat and External Agent
project-assignment starts record project metadata for inspection, but Hecate
does not inject project memory bodies, source bodies, or skill bodies into
adapter prompts; the adapter owns private prompt packing inside its native
session.
When a Hecate Chat is created with a named Agent Preset, accept only a
`hecate_chat` or `any` surface and persist a narrow immutable snapshot: id,
name, provider/model hints, instructions, execution profile, and
tool/write/network/approval posture, and independent browser grants with exact
origins. Fill only omitted provider/model selections from
the hints. Compose the frozen instructions after the bounded project prelude
and before the operator's per-chat instructions; a tools-disabled snapshot
must keep the chat on the direct-model path. A permitted tools-on turn maps the
same frozen posture to the backing native Task. Do not re-resolve the preset
later or borrow project-assignment behavior: Chat presets do not activate
project-memory/context-source policy, skills, MCP servers,
or External Agent options. The approval posture is additive only for tools-on
backing Tasks; direct turns have no tools, and legacy snapshots without an
explicit value retain runtime defaults. Browser grants are separate optional
snapshot fields: absent legacy fields never grant access. Copy explicit grants
and deep-copied exact origins only into new backing Tasks; retry/continuation
uses the Task snapshot. Every browser call retains runtime/origin checks and
mandatory approval. This is Hecate execution
state, not Cairnline coordination; it must not create or mutate portable
Projects, roles, assignments, or handoffs.

Native browser setup belongs to `browserapp`: passive discovery, explicit
host-scoped selection in the configured memory/SQLite/Postgres backend, and
dynamic runtime admission. Discovery never executes candidates. The explicit
executable environment override wins without fallback; enabling a path is not
publisher verification or immutable-byte trust. Configured means eligible for
use, while working means a successful approved call in this process for the
current selection generation. Disabling prevents future admissions without
cancelling already-admitted calls. Local setup routes may show installation
paths only behind the local-runtime and loopback boundary; shared Settings
readiness remains path-free. Browser setup cannot broaden frozen Work-policy
grants or bypass per-call approval.

When a standard standalone native Task selects `agent_preset_id`, resolve it in
`taskapp` at creation and accept only a `hecate_task` or `any` surface. Freeze
the preset execution profile (falling back to its id), fill only omitted
provider/model selections from its hints, and never pair its model hint with an
explicitly different provider. Reject an effective provider without a model at
creation. Prepend preset instructions to the
optional per-Task instructions, and snapshot tools, write, network, approval,
and browser posture. Reject QA, non-`agent_loop` execution kinds, and a
tools-disabled preset combined with MCP servers. This path must not activate
project memory, context-source bodies, preset-named skills, roles, assignments, or any other
Cairnline state. Start, Schedule dispatch, Retry, Resume, Continue, and
retry-from-model-call consume the frozen Task and never re-resolve the preset.
Cairnline is the sole production authority for portable Projects coordination.
The embedded Cairnline service stores project identity, roots, context-source
and skill metadata, roles, work items, assignments, collaboration artifacts,
handoffs, accepted project memory, memory candidates, and Project Assistant
proposal records. Hecate keeps the `/hecate/v1/projects*` API and operator UI as
its facade over that state; do not add a second Hecate-native portable store,
backend selector, mirror, migration route, or fallback authority.

Teammates are runtime-wide identities, not accounts or Agent Presets.
Keep the directory and project roster links in Hecate's `projectruntime` store.
Key a membership by project and teammate IDs. Its optional responsibility
references an existing project role by ID; never copy the role, guess a
replacement, or infer assignment ownership, execution settings, prompt
context, or permissions from membership. Native assignment launch can
select a matching teammate explicitly. Use the ID and membership revision
from launch readiness, validate them again before claim, and keep the
snapshot on the Task. Do not copy it into Cairnline, context packets or
prompts. Preserve the origin and membership checks on retries, queued runs
and approvals. Removing a member invalidates that project's binding, not
historical attribution. Reject deletion of a teammate still on any roster.
Use `projectapp.RosterDepartures` for removal. Only idle membership can be
removed without a reviewed decision. Bind the decision to the exact membership
revision and active runs. Persist a pending departure before cancelling work.
While finishing, admit only the reviewed task/run pairs, never a new attempt.
Retry an interrupted stop through the runner, even for cancelled runs, to
drain workers and settle late approvals. Fence completion cleanup against
project deletion.

Named teammates can reference one optional tools-enabled Chat Agent Preset.
Keep only its ID in the directory. Omitted IDs on metadata edits preserve
the binding; only an explicit empty ID clears it. Resolve the Chat snapshot
in `chatapp`, compare the reviewed execution revision and reject unavailable
or changed policies. Never expose instructions in directory previews, mix
the binding with a separate session preset or use it for assignment dispatch.
Provider and model hints are creation defaults, not handoff overrides.

Teammates is the console workspace for conversations and profiles.
Profiles reuse runtime directory identities, project roster revisions,
Work policies and existing scoped experience APIs. They do not introduce
an alternate chat, task or project store. Project conversations are listed
by their starter, not everyone who later participated. In contrast,
`teammateactivity` attributes current goals to their actual owner. Match
active Runs and sparse goal metadata to the personal contact or exact
project membership and role. Keep live status distinct from inbox alerts;
neither grants permission to start, continue or approve work.

Personal teammate conversations are native Chat sessions outside projects.
For Hecate, send `agent_id="hecate"`, `teammate_id="personal"` and
`workspace_mode="persistent"`. Match by ID even if a named teammate is
also called Hecate. For a named teammate, use the chosen directory ID.
For a project teammate, send `expected_membership_revision`. Include
`expected_execution_revision` for a teammate with a Chat profile. Use
`agent_preset_id` for Hecate's selected Work policy. Verify the returned
owner, workspace mode and policy before transferring drafts or files.
For a coding agent, send its adapter ID and workspace, omit `teammate_id`
and keep `execution_mode="external_agent"` on turns.

Keep existing sessions, API clients and ACP launches separate; never upgrade
an old detached draft, stale session ID or retry to tools-enabled work.
Resolve the reserved `personal` contact or a directory ID in `chatapp`. Freeze
the identity and any selected policy on the session; recheck existence for new turns
and backing Task attempts, but let already admitted runs finish.
Require exclusive conversation admission for every new personal or project
teammate Task attempt. Different Tasks can reuse the same files. Surface
`conversation_turn_required` in Tasks, not the private contact ID; retain
approval and cancellation controls on admitted Runs.
Never put directory data into a prompt, select a roster role, link these
sessions to a project, or reuse assignment bindings on their backing Tasks.
Require tools and a persistent managed workspace per conversation. Do not
downgrade to direct-model turns or inherit a source folder.
Drain interrupted teammate runs and retained terminal writers before
committing another turn. A failed
or cancelled Task may have no continuation artifact: keep the managed files,
start a new Task on the next explicit message and never transfer a recall
grant, pending tool or interrupted prompt.
Never use a roster refresh to replay a stop or a departure to revoke grants.

Project teammate conversations use an immutable project and initial contact
on the Chat session. Bind each user/assistant pair to the explicitly selected
member and revision. Never parse names or text as routing authority, retarget
a queued turn, or infer permission from a role. Only native supervised tools
and persistent managed workspaces are allowed. Validate any source against
current project roots and never expose the source as an editable workspace.
Use the roster read lease through task admission and the existing Task
membership gate on later attempts. Members without roles are valid here.
Check the reviewed profile on every project turn, including queued messages.
Keep its grants on the Task, not on the shared session. A change of recipient
or execution revision starts a separate Task with bounded completed exchanges as
untrusted user context, never system instructions or private tool logs.
Keep this runtime attribution and transcript out of Cairnline.

Project delegation is opt-in for one live text turn. Preserve the explicit
lead and allowlist, membership and policy checks, provider generation pin,
three-request cap, sequential drain, approval gates and cancellation fence.
Only a completed, typed native tool proposal can advance the live coordinator.
Do not infer work from text or restore authority from a queue or retry.
Give every participant a fresh Task. Bind assistant rows to their own runs;
keep the single original user link. Forward only bounded untrusted final
reports, never command output, raw history or private lesson grants.

Project background goals belong to Hecate, not Cairnline. Derive the
current goal from typed transcript links and settled progress, not message
text. Commit the keyed user row before accepting background work. Keep
the lifecycle lease until terminal writes drain; HTTP disconnect is not
Stop. Only the first owner Task with explicit helpers can delegate instead
of reporting. Spend the same three sequential Tasks on owner → helper →
owner. Use one goal provider pin and managed workspace. Recheck the
reviewed roster and rebuild each participant's own policy on handoff.
Exclude mutable workspace system instructions on both automatic handoffs.
Give the helper neither coordination tool. Persist the requested helper
ID for attribution only; match the active step to its actor but keep goal
ownership, progress and acceptance with the owner. Keep the goal out
of normal project history. A restart loses launch authority; preserve
pending Task approvals and require an explicit versioned continuation.
Do not silently replace a goal, replay a draft or schedule it.

Keep durable teammate messages separate from the operator inbox and
Cairnline handoffs. Resolve the exact project's active sender and recipient
under roster admission. Persist only bounded, revision-pinned Run references
and digests in `projectruntime`. Recheck the native final answer and both
memberships in `projectapp.Mailbox`; never copy a transcript into a mailbox,
log the excerpt, follow a replacement Run, or launch work on delivery.
Review the quoted draft and recheck the reference before opening a fresh
conversation under the recipient's own policy. Dismissal is explicit and
does not retract previously opened drafts.

One-off peer review is a distinct operator launch, never a mailbox delivery
side effect. Hold project and roster admission, re-resolve the exact source
and recipient through the mailbox preview and compare the digest before
saving untrusted quoted text in a fresh Review QA Task. Keep insert-only
admission scoped to project, source Task/Run and recipient membership.
An ambiguous start must not replay the request. Keep reviews out of
schedules, failure triggers and mailbox sources. Inbox reads only the
bounded review status projection, not the prompt or result.

Goal acceptance requires exclusive conversation admission, a fresh read,
no live or unsettled backing work and the exact goal and latest turn IDs.
Mark only that completed assistant report. Never grant permissions, create
a turn or change Cairnline work. Exclude accepted goals before limiting
sparse projections. A continuation from review records its source turn on
the next user message. Derive decision history from those typed markers,
not prose, cancelled drafts or ordinary continuations.

The teammate inbox is a bounded, read-only Hecate projection. Reduce sparse
goal metadata through `chatapp.CurrentGoal` with the live overlay; exclude
active linked Runs and pending approvals. Only the newest occurrence of an
enabled recurring responsibility can signal a failure or completion. Require
an exact latest Run match for Run outcomes. Rank completion metadata separately
so reports never displace alerts. Never copy transcript, answer, instructions
or failure payloads into the inbox, reconstruct membership
from today's roster, or turn a notification into launch authority.
Report follow-ups are operator-reviewed, unsent drafts for a new project
conversation with the exact original membership and current Chat profile.
Do not continue the scheduled Run or inherit its workspace or permissions.

Parallel work is a pair of local-only native Tasks, not a shared workspace,
Chat delegation or Cairnline assignment. Freeze both roster revisions, Task
policies, cost ceilings and the same canonical source HEAD in preflight;
recompute before creating either. Keep only a fingerprint and a 15-minute
expiry for each pending review in Hecate taskstate. Prune expired reviews
on preflight. Consume the matching review and insert both Tasks atomically
in memory, SQLite and Postgres. Never refresh a review automatically:
inspect Tasks after an ambiguous launch. Admit and gate each Run separately.
Keep the approval checkout, but provision each new attempt from that exact
commit via `gitrunner.CheckoutParallel`. Never link Git metadata, inherit
source configuration or authorize in-place edits. Only export a bounded
tracked text diff from the exact completed Run's managed checkout. Review
doesn't grant discard, apply-to-source, schedule or mailbox authority.

Recurring teammate work is a standalone Hecate Task, not a goal, Chat,
portable role or assignment. Resolve the current roster member under the
project/roster gate, freeze a tools-enabled Task policy via
`taskapp.CreateResponsibility`, then let the operator review the Task before
enabling its ordinary Schedule. Filter by exact project and membership
before limiting. No Chat history, private recall or execution profile grants.
Recheck membership and any active canonical project source at enrollment
and each new attempt. Preserve pause/delete on stale membership and the
normal finish-vs-stop choice for active runs. Keep fresh managed snapshots
separate from their source, without Git metadata or workspace system prompts.

Work history is a read-only baseline, not verified evidence. Derive a
bounded first-run sample from task state only for explicitly attributed
native work. Keep personal contact IDs distinct from project membership.
Check the current membership and revision; never revive a departed scope.
Separate retries/resumes from follow-up prompts, leave unmeasured usage
unknown and never copy transcript or task bodies into history or telemetry.
Group comparable first attempts only within one scoped sample. Keep goal
and delegation steps in history but out of trends. Check both coordination
pins on the first run, even when it has no delegation targets. Keep tool
group numbers response-local and confirmed lesson delivery distinct from
uncertainty. A trend is not evidence that memory caused a change.

Benchmarking is opt-in. Keep single-use reviews separate from Task recall,
pin the local-kind model generation and recheck scope and lessons for
each arm. Check answers independently inside Hecate. No tools, workspace,
automatic retries, redirects, durable scores, learning or normal work
attribution. Do not retain prompts, keys, private wording or model output
in diagnostics or browser storage.

Private teammate lessons are separate operator-owned records. Resolve an
explicit personal or exact current membership scope in `projectapp`; guard
confirmation with a reviewed change digest and a `projectruntime` revision
CAS. Never bind to a name, copy private text into directory or roster
projections, telemetry, browser storage, Cairnline, durable prompts, tools or ACP.
Role changes suspend prior advice. Removal erases the notebook. Reuse
approval applies only to the exact personal version. Native recall requires
separate operator review of the provider, model and selection. Freeze only
references in Task state. Recheck them at admission and every dispatch;
reserve budget with a placeholder, substitute advisory text only in the
provider-bound request, and keep receipts on TaskRun, not public events.
Preserve the fresh-start history boundary and never queue a recall grant.

Project sharing is a reviewed, revocable reference to one saved version
for one other current roster member. Bind both membership revisions, the
source revision and version digest. Never copy a notebook, forward received
advice or expose source IDs in Task receipts. Use only a fresh share ID
for each approval. Revalidate on dispatch, excluding expired or withdrawn
grants. A shared version still needs the operator's destination review.
Keep received advice out of benchmarks, External Agents and Cairnline.

Only project-scoped native first attempts with a known original workspace
can contribute package observations. Use `projectlearning` on authorized,
complete reads, not transcript text, shell output or replayed outcomes.
Only fixed labels cross the observation boundary. Match independent Tasks
within one membership, source and directory. Keep reset order separate
from evidence expiry. Invalidate inconsistent accepted versions even if
suggestions are muted; never extend reviewed expiry. Evidence, corrections
and withdrawals use the same notebook CAS. Proposals stay outside recall,
benchmarking and prompts until explicit review and confirmation. A saved
lesson still needs the separate destination review. Keep raw source paths,
comparison keys and Task references out of public projections and telemetry.

Only recognize private memory requests in the operator's native teammate
composer. Keep recognized drafts ephemeral and out of message dispatch,
attachment recovery, live guidance, queues and Project Assistant. Bind the
shared profile editor to the personal owner or selected project membership;
never infer a target from lesson text or an assistant/tool result. Require
explicit lesson choice for corrections and deletion, then preview and
confirm against the same revision. Editing does not opt into recall.
Do not drain or replay a restored teammate memory request, even through
a keyed delivery check. Keep ambiguous cross-tab submission fences intact.

Hecate still owns execution concerns: stable runtime host identity and remote
supervision posture, Agent Presets, provider/model defaults,
task and External Agent dispatch, approvals, sandbox and workspace operations,
runtime references, context snapshots, traces, and the operator shell.
The built-in report-only QA runbook belongs to that Hecate execution boundary:
`workflow_mode="qa"` is native `agent_loop` Task/Run metadata, with a
server-assigned `workflow_version="v0"` snapshot. It is not Cairnline
coordination intent, a Project role, an Agent Preset capability grant, or an
External Agent/ACP command. QA creation forces an ephemeral read-only,
native-network-tool-disabled workspace and rejects MCP servers; the agent-loop catalog and
dispatcher independently permit only structured inspection. Do not weaken that
boundary by treating ordinary read-only mode as equivalent: QA also blocks
patch/proposal creation, shell/terminal execution, semantic and structural code
intelligence, HTTP/search, and browser automation. Its workspace `CLAUDE.md` /
`AGENTS.md` compatibility prompt layer
is excluded, and a local Git source is copied rather than checked out with
`git clone` while every `.git` entry is excluded, so repository guidance, host
global Git filters, and linked-worktree metadata cannot become agent
instruction, pre-dispatch execution, or later source-state disclosure. QA v0
reports `git_status` / `git_diff` as unavailable without invoking Git; inspect
copied files instead. It writes a path/prompt-free
`workflow_manifest` at Run start and a `workflow_report` only after an agent
final response exists. The report must keep `agent_reported` prose distinct
from `hecate_observed` posture/evidence; never describe agent text as proof
that tests or browser checks ran. Existing `browser_inspect` and `browser_flow`
remain separately available only to eligible Work-policy-backed native Tasks
with their independently snapshotted grants and per-call approval. QA
v0 blocks both entirely; a later QA contract needs an explicit Hecate-owned
assignment-launch selection before it can claim a constrained browser
capability.

Assignment launch and preflight therefore combine Cairnline coordination state
with Hecate runtime policy. The shared launch-plan seam validates preset surface
compatibility; native assignment tasks snapshot the preset id, tools posture,
and approval posture and enforce write/network posture through task sandbox
fields. The same frozen approval posture applies to standard standalone native
Tasks resolved from a Work policy and to tools-on Hecate Chat backing Tasks
whose session snapshot carries an explicit value. It is additive and applies only to mid-loop
tool calls. `require` gates every
otherwise-permitted call selected from the exact advertised catalog; `block`
denies only a call that runtime-wide policy, the mandatory browser gate, or the
matching MCP server would otherwise send for approval. `inherit` and `allow`
add no gate and never weaken those stricter policies. Workflow, tools,
read-only, network, browser availability/grant, and MCP hard denials take
precedence and cannot be made approvable by a preset. The snapshot does not
alter pre-execution approval and is never inferred for legacy Hecate Chat
snapshots, External Agents, QA, non-preset Tasks, or Tasks whose snapshot is
absent. Chat approval authority never implies browser authority. A tools-disabled
snapshot runs as a supervised model-only task: it exposes no native, Project
Assistant, or MCP tools, starts no MCP host, and rejects unexpected calls before
dispatch. Preset-backed native HTTP/search tools fail closed when that snapshot
disables network access;
read-only tasks omit and reject broad shell, Git, file-write, and interactive
terminal surfaces while retaining structured inspection and proposal-only
edits. Browser capability is separate from generic network: a native Task or Chat
preset independently grants script-disabled `browser_inspect` and
approval-bound `browser_flow`, and either grant requires their shared exact
origin list. Native Task or Chat creation snapshots both booleans and the normalized
origins; new Chat backing Tasks copy that snapshot. Neither is inferred from `sandbox_network`, later preset edits, or a
non-preset Task. Every call uses one query-free URL at one exact origin,
requires approval, starts a fresh local browser process/profile, and returns
bounded plain-text evidence. A native preset that both grants a browser
capability and sets `approval_policy=block` keeps the grant configured but makes
otherwise-available browser calls unusable; launch readiness must warn about
that effective posture. A flow runs 1–6 fully declared exact accessibility
click/wait actions with scripts enabled; same-origin `GET`/`HEAD` requests and
clicks may change the application, and a failure retains partial action audit.
The separate immutable `browser_text_entry_allowed` grant adds non-secret
`fill_text` on exact ordinary native text/search fields or textareas, bounded
to 1024 UTF-8 bytes and exact-value approval. Legacy interaction grants never
enable it. Text reaches page scripts and normal tool-call history; this is not
secret detection. A fixed isolated-world node setter emits input/change events,
not Enter or submit commands. Direct value descendants are omitted from evidence,
but page-controlled echoes are not DLP-filtered.
There is no secret entry, upload, download, screenshot, authentication import,
retained state, External Agent, QA, or remote-runtime surface. Eligible tools-on
Hecate Chats use the same tools through their frozen policy-backed Tasks. One
timeout spans preflight, startup, and the call; Hecate cancels after observing
4 MiB of aggregate response data, including unknown-length streams, though
browser/socket buffering can overshoot before cancellation. Do not treat
private-IP preflight as an OS/network sandbox. Non-preset Tasks without a
tools snapshot keep their prior tool behavior, and tasks without the respective
preset snapshots keep their prior native network-tool and approval behavior, so
do not infer policy from an absent snapshot or a zero-valued sandbox flag.
Persist task/run or chat-session references in the Hecate project-runtime
overlay, while assignment
lifecycle state remains in Cairnline. Linked External Agent reconciliation
follows the same split.

Hecate Chat attachments are Hecate runtime state, not Projects
coordination. Keep session-scoped binary bodies in `internal/chatattachments`
and immutable metadata in `internal/chat`; never put bytes or base64 in
transcript JSON, SSE, traces, logs, or the UI's persisted queued prompts.
Hecate turns accept supported raster images and UTF-8 text/code with tools on or off; External
Agent turns accept files and resolve them into capability-gated ACP
image/resource blocks or private per-turn resource links. External rich blocks share a cumulative
768 KiB encoded wire budget so prompt text, JSON escaping, and base64 expansion
cannot cross the supported adapters' 1 MiB message cap; stage overflow files as
links, preflight allocations, and reject oversized text before dispatch. A
separate two-slot process gate bounds file-bearing External turns through ACP
return, and cancelled turns are rechecked immediately before disclosure.
Hecate image-bearing sends set an explicit internal request requirement and must
fail closed unless the selected initial route has effective
image-input support. Text input does not require vision. Native text is bounded
to the shared 5 MiB per-file / 12 MiB message storage envelope. Tools-off uses
a conservative model-aware inline budget (unknown window: 64 KiB before ordinary
conversation overhead), rejecting current overflow with Tools-on/excerpt guidance.
Tools-on exposes only current-input private read/search tools, never workspace
copies, with bounded pages and explicit omission of older retained excerpts.
Reject invalid UTF-8/binary content rather than truncating or extracting.
Keep transient text in separately marked `ContentBlock.AttachmentInput` blocks,
never `Message.Content`, task prompts, transcript JSON, or context packets.
The internal marker is excluded from JSON; replace it with body-free checkpoint
notices before serialization and revalidate only through `InputRef` on same-input
resume; completed reads are not replayed. Body-free file metadata can persist.
Model-generated answers/search queries/tool arguments follow ordinary persistence,
not DLP. Suppress provider-error details on these requests before diagnostic
recording because upstream errors may echo arbitrary file text.
Hydrated file requests may retry on that provider but
must not cross-provider fail over. Rehydrate
historical bytes only for the same configured provider name and opaque
generation recorded on the original turn; use an omission marker for legacy
rows without a generation, provider replacement (including same-name
replacement), provider switches, recreated runtime-only providers, or
unresolved Auto routing. Carry the generation through catalog, routing, gateway
metadata, and chat persistence, and revalidate it against the live registry
immediately before dispatch. Derive durable generations only from non-secret
control-plane generation/configuration data and never expose them through APIs,
telemetry, logs, or errors. A tools-on task may retain an admitted generation
only beside its opaque run input reference; at final provider-dispatch
admission, atomically persist the exact resolved route there before provider
I/O. Keep that final-dispatch marker separate from admission: its first model
may be governor-rewritten, while later model calls, approval continuations, and
same-input retries must replay the persisted route and instance. Do not treat
that fence as proof of disclosure. Mark the transcript only after a dispatched
provider call returns attempted-route metadata. A durability or final-validation
failure must block provider I/O and leave the transcript marker empty.
Do not derive provider-native capability provenance from model discovery alone,
and do not apply Hecate's strict attachment requirement to ordinary
provider-compatible `/v1` rich-content passthrough. Keep that compatibility
ingress bounded to one JSON value, 32 MiB encoded, and a route-local 60-second
body-read deadline. Image-bearing compatibility requests must set only the
cross-provider disclosure fence (`NoProviderFailover`), not Hecate-native
`ImageInput` admission. `NoProviderFailover` also requires immediate
provider-instance revalidation before streaming and non-streaming dispatch; do
not let same-name replacement retarget the request. Provider HTTP/SSE error
messages and error-type fields must cross `internal/safetext` before clients,
logs, traces, health, telemetry, or persistence. Task-backed execution may
retain only its opaque run input reference and must hydrate bodies at the final
provider boundary; ACP execution keeps its separate capability-gated staging
and cleanup ownership.

`internal/cairnlinebridge` is the live mapping boundary between Cairnline's
agent-neutral coordination model and Hecate's API/runtime views. Keep the bridge
free of Hecate execution authority: Cairnline assignment metadata is intent,
not permission to bypass Hecate approvals, sandboxing, model policy, or adapter
policy. A separately installed Cairnline connector may be added later, but the
current runtime embeds Cairnline and does not expose transition or sidecar
diagnostic routes.
Model-backed assistant turns should carry a small context-inspector packet:
execution mode, route/workspace metadata, source provenance, and visible
transcript counts. Do not store full prompt bodies, raw transcript text, file
contents, or adapter-private prompt packing in that packet.
Hosted/cloud-runtime work keeps the local architecture but changes the request
boundary. New Hecate-native HTTP routes must be classified in
`internal/api/remote_runtime_policy.go` as remote-safe or local-only; the route
coverage test guards the registration list. External Agent subprocesses
launched from a cloud-identified request must use the cloud process-env helper
so personal CLI login homes and broad local auth-token envs are not inherited.

## Repository layout

```
cmd/hecate/               main runtime entry: gateway service, embedded UI, MCP/ACP subcommands

pkg/types/                 public types (ChatRequest, Message, ContentBlock, ...)
                             — no internal/ imports

internal/api/              inbound HTTP shapes + handlers
                             OpenAIChatMessage, OpenAIMessageContent (uppercase)
internal/providers/        outbound HTTP per provider (openai, anthropic)
                             openAIChatMessage, openAIMessageContent (lowercase)
                             — same JSON shape as api/, deliberate duplication
internal/orchestrator/     task runtime (queue, runner, agent_loop, sandbox)
internal/taskschedule/     Task Schedule validation, CRUD, occurrence claims,
                             claim renewal, and due-dispatch loop
internal/taskworkflow/     small built-in Task workflow contracts; no scheduler,
                             Project coordination, or durable workflow store
internal/browserapp/       passive browser discovery, host-scoped selection,
                             readiness, and live runtime admission
internal/browserrunner/    narrow local Chromium seam for native static evidence
                             and approved accessibility flows; fresh process/profile,
                             exact origin, bounded text evidence
internal/codeintel/        native read-only code intelligence: fixed allowlisted
                             LSP/ast-grep processes, bounded protocol/results,
                             workspace-confined normalization and cleanup
internal/workspacefs/      shared workspace path resolver for file/search/write
                             operations owned by Hecate
internal/processrunner/    bounded local subprocess seam: cwd, env, timeout,
                             streaming output, output caps
internal/gitrunner/        Git-specific runner for Hecate-owned Git helpers
internal/sandbox/          policy validation + OS isolation wrapper for tool
                             subprocesses; shell uses ProcessRunner, broad git_exec
                             still runs through this executor
internal/taskstate/        task / run / step / artifact / approval persistence
internal/storage/          SQLite/Postgres SQL clients + dialect helpers
internal/retention/        retention worker (subsystems: traces, usage_events, audit,
                             provider_history, model_call_events,
                             chat_approvals)
internal/mcp/              stdio MCP server (operator tools or a read-only project bot)
internal/agentadapters/    ACP/process adapters for Codex, Claude Code, Grok Build,
                             Gemini CLI, DeepSeek Harness and Mistral Vibe
internal/acpserver/        local ACP agent bridge: ACP sessions to native tasks/runs
internal/chat/        chat transcript persistence and runtime linkage
internal/chatattachments/ session-scoped attachment bodies outside transcript JSON
internal/modelcaps/        model tool/image capability merge logic and defaults
internal/cairnlinebridge/  live Cairnline-to-Hecate mapping and coordination adapter

ui/                        React/Vite operator UI (embedded via //go:embed ui/dist)
e2e/                       binary-startup tests, build tag e2e (sub-tags: ollama, docker)
docs/                      long-form references (canonical product/runtime docs)

CLAUDE.md                  Claude Code compatibility shim importing AGENTS.md
docs-ai/                   canonical, provider-neutral agent instruction layer (this directory)
```

ACP has two intentionally separate directions. `internal/agentadapters` makes
Hecate an ACP **client** that supervises external coding-agent CLIs. The
`internal/acpserver` package makes Hecate an ACP **agent** for a local editor or
client, mapping that session to Hecate-native `agent_loop` tasks. Keep
provider-specific adapter behavior in the adapters and generic protocol
plumbing in `acp-adapter-kit`; keep Hecate task routing, policy, approvals, and
observability in Hecate. ACP V1 does not turn editor-provided files, terminals,
or MCP configurations into Hecate runtime authority.

## Architecture rings

The codebase has three concentric rings; cross-ring imports go inward only:

- **`pkg/types/`** — public types, no `internal/` imports. The wire-shape contract.
- **`internal/api/`** — inbound HTTP shapes + handlers. Translates HTTP requests into internal types; never touches providers directly.
- **`internal/providers/`** — outbound HTTP per provider (OpenAI-compat, Anthropic). Translates internal types to provider wire shapes. Never imports `internal/api/`.
- **`internal/orchestrator/`** — task runtime (queue, runner, `agent_loop`, sandbox boundary). Sits above providers, called by api.
- **`internal/<feature>/`** — gateway services (governor, router, retention, taskstate, mcp, …). Each owns one concern.

The api↔providers parallel-struct duplication (`OpenAIChatMessage` ↔ `openAIChatMessage`) is **intentional**. It keeps `internal/providers/` free of `internal/api/` imports and lets the wire shapes evolve independently. See [`../skills/providers/SKILL.md`](../skills/providers/SKILL.md) for full reasoning.

## Storage tier rule

Every Hecate-owned backend-bound concern (taskstate, Task Schedules and their
occurrence ledger, chat, approvals, governor, retention history) ships with
mirrored tiers:

- `memory` — opt in to disposable in-process state with `HECATE_BACKEND=memory`.
- `sqlite` — local default via `modernc.org/sqlite` (no CGO). A fresh server
  keeps its database with the bootstrap key. Isolate test data directories
  and pin `HECATE_SQLITE_PATH` when explicitly selecting SQLite.
- `postgres` — hosted/cloud-runtime persistence via `pgx`.

When adding a new persisted thing, mirror memory and both SQL backends unless
the operator explicitly scopes the change differently. Add a `<thing>_test.go`
that runs against memory and SQLite, and add or extend the opt-in Postgres
smoke when real Postgres behavior matters.

Portable Projects coordination is the explicit exception: Cairnline owns its
SQLite-backed graph. Do not add Hecate memory/SQLite/Postgres copies of
Cairnline-owned project records. Hecate project-runtime overlays still follow
Hecate's normal storage-tier rule.

When adding or moving a backend selector, also update the two selector guards:
`internal/config/config_test.go` for validation/DSN fan-out and
`cmd/hecate/banner_test.go` for runtime SQL-client requirements. If the task
queue backend changes, update the closed telemetry label set and metric test so
Postgres remains observable as `hecate.queue.backend=postgres`.

## Toolchain pins

- **Go**: see `go.mod` for the exact pinned version. CGO is not used; `modernc.org/sqlite` is the pure-Go sqlite driver.
- **Task runner**: just. Use `just <recipe>` for repo-level build/test/dev flows; do not add Makefile targets or document `make ...` commands.
- **UI / website package manager**: Bun (pinned via `packageManager` in
  `ui/package.json` and `website/package.json`). Lockfiles are `bun.lock`; there
  is no `package-lock.json`. Use `bun install`, `bun run <script>`,
  `bun add <pkg>`, `bun x <tool>`. Do not introduce npm/yarn/pnpm lockfiles or
  workflow steps.
- **Native app toolchain**: Rust 1.90.0 or newer + Cargo via rustup for Tauri work (`tauri/`, `just tauri-*`). Tauri 2.12/updater 2.14.1 require this floor; keep the locked ZIP dependency >=9.0.5 and preserve the vendored glib backport. Backend and UI-only work should not require Cargo.
- **UI stack**: React 19, TypeScript, Vite, Vitest + Testing Library + jsdom. Plain CSS with design tokens in `ui/src/styles.css` — no CSS-in-JS, no utility-class framework.
- **Critical command distinction**: `bun run test` ≠ `bun test`. The latter skips the testing-library DOM setup and panics with `document[isPrepared]` errors. Always `bun run test` (which dispatches to vitest).

## Risky and sensitive areas

These earn extra scrutiny; changes here are not drive-by territory.

- **Workspace and subprocess boundary** (`internal/workspacefs/`, `internal/processrunner/`, `internal/gitrunner/`, `internal/codeintel/`, `internal/sandbox/`) — Hecate-mediated file/search/write operations resolve paths through WorkspaceFS. Shell commands go through the sandbox executor and ProcessRunner; Hecate-owned Git helpers use GitRunner where they do not need the broad `git_exec` shell-shaped interface. Native semantic/structural inspection belongs in CodeIntel, which alone owns fixed-argv LSP/ast-grep provider trust, protocol bounds, and process-tree cleanup. The sandbox layer still applies policy validation, env sanitisation, output caps, wall-clock timeout, and optional `bwrap` / `sandbox-exec` OS isolation (auto-detected at startup via `internal/sandbox/wrapper.go`, no opt-in flag). No separate `sandboxd` daemon — the safety properties run inline. CPU / FD / address-space caps are _not_ applied per-call (`setrlimit` would shrink the long-running gateway) — operators who need them run under systemd or in a container with `--cpus` / `--memory` flags. New workspace tool kinds use WorkspaceFS / ProcessRunner / GitRunner / CodeIntel as appropriate rather than raw filesystem, process, or git calls. See `docs/runtime/sandbox.md` for the layer model and `docs/runtime/agent-runtime.md` for the network-egress policy that sits on top.
- **Approval lifecycle** (`internal/taskstate`, `awaiting_approval`) —
  pre-execution and mid-loop approvals halt the run. New gates use the same
  `TaskApproval` shape. Resolving a pending approval is one cross-backend
  taskstate transition with the awaiting run/task, mandatory lifecycle events,
  and rejection cleanup; handlers and runners must not split those writes or
  route lifecycle resolution through low-level approval updates.
- **Local trace history** (`internal/profiler`) applies `HECATE_RETENTION_TRACES_MAX_COUNT` to completed snapshots on finalization, even with the retention worker off. Keep active traces available, order by start time and preserve zero as unlimited by count. Age applies during retention passes. See [local trace history](../../docs/runtime/telemetry.md#local-trace-history).
- **Retention worker** (`internal/retention`) sweeps `trace_snapshots`, `usage_events`, `audit_events`, `provider_history`, `model_call_events` and `chat_approvals`. Keep persistent storage backends in sync.
- **Usage/cost fields** — money fields are `int64` micro-USD (`1_000_000` = `$1`) when present. Never `float64`; Hecate records usage events for visibility, not spend enforcement.
- **No built-in multi-user auth layer in local mode.** Every local-mode request
  is processed as the operator. The gateway binds to `127.0.0.1` by default;
  bind elsewhere only behind a reverse proxy or firewall. Remote runtime mode
  trusts remote identity headers only after the internal runtime secret is
  validated. Remote runtime mode disables local model providers unless
  `HECATE_REMOTE_ALLOW_LOCAL_PROVIDERS=1` is set for an intentionally isolated
  sidecar deployment. The provider gate is based on `kind=local`, not URL
  destination inspection.

## Which doc answers which question

Long-form references live in `docs/`. Update them in the same change as the
code, not as a follow-up. Don't restate their content here — link and move on.

| Question                                                                      | Doc                                                                                                                                                                                              |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| How does a request flow through the gateway? What are the storage tiers?      | [`docs/contributor/architecture.md`](../../docs/contributor/architecture.md)                                                                                                                     |
| What `agent_loop` tools exist? What are the system prompt layers? Cost model? | [`docs/runtime/agent-runtime.md`](../../docs/runtime/agent-runtime.md)                                                                                                                           |
| What are the task / run / step / approval HTTP endpoints?                     | [`docs/runtime/runtime-api.md`](../../docs/runtime/runtime-api.md)                                                                                                                               |
| What does this SSE event payload look like?                                   | [`docs/runtime/events.md`](../../docs/runtime/events.md)                                                                                                                                         |
| What OTel spans and metrics does the gateway emit?                            | [`docs/runtime/telemetry.md`](../../docs/runtime/telemetry.md)                                                                                                                                   |
| How do I configure a provider? What providers are supported?                  | [`docs/operator/providers.md`](../../docs/operator/providers.md)                                                                                                                                 |
| How do I configure MCP? What tools does the server expose?                    | [`docs/runtime/mcp.md`](../../docs/runtime/mcp.md)                                                                                                                                               |
| How does an ACP client use Hecate's native agent runtime?                     | [`docs/runtime/acp.md`](../../docs/runtime/acp.md)                                                                                                                                               |
| How do Hecate Chat segments and model capabilities work?                      | [`docs/runtime/chat-sessions.md`](../../docs/runtime/chat-sessions.md), [`docs/design/accepted/hecate-chat-model-capabilities.md`](../../docs/design/accepted/hecate-chat-model-capabilities.md) |
| How do External Agents work?                                                  | [`docs/runtime/external-agents.md`](../../docs/runtime/external-agents.md)                                                                                                                       |
| How do I deploy? What are the Compose profiles?                               | [`docs/operator/deployment.md`](../../docs/operator/deployment.md)                                                                                                                               |
| How do I build and test locally? What does `[skip ci]` mean?                  | [`docs/contributor/development.md`](../../docs/contributor/development.md)                                                                                                                       |
| What sandbox isolation layers are shipped? How do namespaces work?            | [`docs/runtime/sandbox.md`](../../docs/runtime/sandbox.md)                                                                                                                                       |
