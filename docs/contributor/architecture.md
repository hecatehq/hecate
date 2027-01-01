# Architecture

Hecate is the default assistant in **Teammates** outside projects. Its
**task runtime** runs each new teammate turn and uses the **gateway** to
call a cloud or local model. The same process and port also serve
OpenAI- and Anthropic-compatible clients independently of Tasks.
The **coding agent supervisor** connects to an approved CLI over ACP.
That CLI uses its own account and manages its own conversation.

> Contributing here? Start at [`AGENTS.md`](../../AGENTS.md) for the codebase map and runtime invariants; conventions, workflow, and verification ladders live under [`docs-ai/`](../../docs-ai/README.md).

## Contents

- [Gateway request flow](#gateway-request-flow)
- [Dictation flow](#dictation-flow)
- [Starting a conversation](#starting-a-conversation-in-the-operator-ui)
- [Personal teammate conversations](#personal-teammate-conversations)
- [Project teammate conversations](#project-teammate-conversations)
- [Chat attachment flow](#chat-attachment-flow)
- [Workspace review and mutation coordination](#workspace-review-and-mutation-coordination)
- [Task runtime flow](#task-runtime-flow)
- [What the orchestrator owns](#what-the-orchestrator-owns)
- [Agent-loop model-call cycle](#agent-loop-model-call-cycle)
- [Storage tiers](#storage-tiers)
- [Why two flows share one gateway](#why-two-flows-share-one-gateway)

## Gateway request flow

Requests to `/v1/chat/completions` and `/v1/messages` share this pipeline.
Policy, routing and rate limits can reject a request before the provider
spends tokens. Each check returns a specific status code to the client.

```mermaid
flowchart TD
    Caller["POST /v1/chat/completions<br/>or /v1/messages"] --> SameOrigin["Same-origin check"]
    SameOrigin -->|"cross-origin"| ErrOrigin["403 forbidden"]
    SameOrigin --> RateLimit["Rate limit"]
    RateLimit -->|"exhausted"| ErrRateLimit["429 rate_limit_exceeded"]
    RateLimit --> BodyRead["Bounded JSON body<br/>32 MiB + 60s deadline"]
    BodyRead -->|"too large"| ErrBodySize["413 request_too_large"]
    BodyRead -->|"stalled"| ErrBodyTimeout["408 request_body_timeout"]
    BodyRead --> Validate["Request validation"]
    Validate -->|"invalid"| ErrInvalid["400 invalid_request"]
    Validate --> Governor["Governor<br/>(deny rules)"]
    Governor -->|"denied"| ErrDenied["403 forbidden"]
    Governor --> Rewrite["Policy model rewrite<br/>(optional)"]
    Rewrite --> Router["Router<br/>(connection ID and model)"]
    Router -->|"ambiguous provider alias"| ErrAlias["422 provider_ambiguous"]
    Router --> Preflight["Route preflight<br/>(policy + route gates)"]
    Preflight -->|"denied"| ErrRoute["403 route_denied"]
    Preflight --> Provider["Provider call<br/>(OpenAI-compat or Anthropic)"]
    Provider -->|"upstream 4xx/5xx"| ErrUpstream["502/4xx upstream_error"]
    Provider --> Usage["Usage normalization"]
    Usage --> RecordUsage["Append usage event"]
    RecordUsage --> Telemetry["X-Runtime-* headers<br/>+ traces/metrics/logs"]
    Telemetry --> Response["Response"]
```

Key invariants:

- **A preset is not a connection.** Each saved connection's stable ID keys its
  models, readiness and execution. Resolve aliases across the entire catalog
  before dispatch. Preserve the preset for capability lookup and deny rules;
  never use a family match to share credentials or grant access.

- **Local operator boundary.** Hecate defaults to `127.0.0.1:8765` and rejects cross-origin browser requests. That same-origin check is browser protection, not a network security boundary. If you bind the gateway beyond the local machine, put your own access controls, firewall, or reverse proxy in front.
- **Policy can deny without an upstream call.** Deny rules, provider/model
  allowlists, route mode, and rate limits fail before provider tokens are spent.
- **Compatibility ingress is bounded.** Chat Completions and Messages accept one
  JSON value up to 32 MiB and apply a route-local 60-second body-read deadline.
  Long-lived response streams do not inherit a global server timeout.
- **Usage events are append-only.** Hecate records tokens and known/reported
  cost for operator visibility, but it does not enforce a global spend gate.

## Dictation flow

Dictation is a composer capability, not a chat-router mode. It has a client
recognition branch and a provider-upload branch. The client branch uses Web
Speech directly through an explicit browser-managed route that may use the
browser vendor's cloud service. Its audio never enters the Hecate API. Hecate
does not query experimental static language-pack availability during composer
startup. The provider
branch remains the cross-browser baseline: the browser or desktop webview
records audio, the API owns binary admission and media validation,
`dictationapp` owns provider selection and the exact-instance disclosure fence,
and the provider adapter owns the OpenAI-compatible multipart call. The Tauri
layer handles only native webview permission integration; no dictation audio
crosses Tauri IPC. No chat handler or provider failover path receives the
audio, and Hecate never silently switches branches after a failure.

```mermaid
sequenceDiagram
    participant UI as Chat composer
    participant Client as Browser / desktop webview
    participant API as Dictation API
    participant App as dictationapp
    participant Registry as Provider registry
    participant Provider as Selected transcription provider
    UI->>API: GET /dictation/options
    API->>App: list explicit transcription capabilities
    App->>Registry: snapshot available instances (local first)
    Registry-->>UI: provider, kind, default model, availability
    UI->>Client: detect a Web Speech constructor
    Client-->>UI: browser-managed route availability
    alt client Web Speech route selected
        UI->>Client: start selected recognizer
        Note over Client: browser vendor may process audio in cloud
        Client-->>UI: transcript text
    else provider route selected (baseline)
        UI->>Client: request audio-only MediaRecorder stream
        Client-->>UI: stream after site / OS permission
        UI->>API: POST multipart audio + explicit provider
        API->>API: 10 MiB + 60s + signature + two-slot admission
        API->>App: resolve route after bounded upload
        App->>Registry: capture opaque provider generation
        API->>App: transcribe with five-minute bound
        App->>Registry: re-read exact name + generation
        alt generation still matches
            App->>Provider: one multipart transcription call
            Provider-->>App: bounded transcript
            App-->>UI: transcript text
        else provider changed or disappeared
            App-->>UI: conflict before audio disclosure
        end
    end
    UI->>UI: insert editable draft; never auto-submit
```

Provider-route audio and transcript bodies are transient and must not enter
Hecate storage, usage events, traces, metrics, logs, or artifacts. Client-route
audio does not enter Hecate at all; its transcript remains browser-local until
the operator sends the draft. Provider configuration fingerprints include the
transcription path and default model but exclude credentials. The UI stops
microphone tracks or client recognition on stop/unmount/chat switch, inserts
returned text at the current selection, and never submits it. System dictation
on macOS and Windows is outside this route graph and types into the focused
textarea under OS-owned privacy policy. Text-to-speech/read-aloud is a separate
output capability. On Linux, the desktop host grants WebKitGTK user-media
requests only when they are audio-only, the active document matches the exact
loopback sidecar origin, and the owned gateway child is still running; camera,
mismatched-origin,
stale-sidecar, and pre-readiness requests fail closed.

## Starting a conversation in the operator UI

The [first-use choices](../runtime/chat-sessions.md#personal-teammate-conversations)
depend on the runtime. Remote connections hide local model setup.
Discovering or selecting an app never starts it. **Check** is optional.
Hecate checks the approved executable again at launch. Before sending a
draft or files to a coding agent, the UI requires a session ID, the chosen
agent and matching project scope. The session must have no teammate.

```mermaid
flowchart TD
    New{"What powers Hecate?"} -->|"Coding agent"| Review["Approve app identity in Connections"]
    Review --> Folder["Select agent and trusted folder"]
    Folder -->|"Send or start a session"| ACP["Start supervised ACP session"]
    ACP --> Confirm{"Coding agent session confirmed?"}
    Confirm -->|"No"| Hold
    Confirm -->|"Yes"| Intent{"Did you choose Send?"}
    Intent -->|"Yes"| Send["Send draft to selected agent"]
    Intent -->|"Sidebar setup only"| Ready["Keep draft in the new session until Send"]
    New -->|"Cloud model"| Cloud["Choose provider and add key"]
    New -->|"Local model"| Local["Add detected app or local endpoint"]
    Cloud --> Model["Select model with tool support"]
    Local --> Model
    Model --> Native{"Project selected?"}
    Native -->|"No project"| Personal["Hecate by default · optional teammate"]
    Native -->|"Project"| Roster["Choose member and check membership revision"]
    Personal --> Create["Create persistent teammate session"]
    Roster --> Create
    Create --> Check{"Owner, policy and workspace confirmed?"}
    Check -->|"No"| Hold["Keep draft unsent"]
    Check -->|"Yes"| Chat["Send to Hecate or the selected teammate"]
```

## Personal teammate conversations

```mermaid
flowchart LR
    UI["Teammates · /teammates"] --> Picker["New conversation · Hecate by default"]
    UI -->|select name| Resume{"Single eligible thread?"}
    Resume -->|yes| Existing["Open saved conversation"]
    Resume -->|no| Operator
    Picker --> App["chatapp"]
    UI -->|profile button| Operator["Teammate profile"]
    Operator -->|same guarded start| Picker
    Operator -->|identity| Directory
    Operator -->|expand history| Outcomes
    Operator -->|app permissions| Apps["connectedapps · versioned grants"]
    Settings["Local app accounts"] -->|encrypted credentials| Apps
    App -->|personal| Builtin["Built-in Hecate"]
    App -->|named ID| Directory["projectruntime directory"]
    Directory -->|optional preset ID| Policy["Chat Work policy"]
    Operator -->|new instructions and model| Job["projectapp · atomic create"]
    Job -->|identity and retry receipt| Directory
    Job -->|read-only review preset| Policy
    Policy -->|verify revision| App
    App -->|freeze contact and optional policy| Session["chat.Session"]
    Session -->|tools required| Task["Chat-origin Task"]
    Session -->|failed or cancelled| Drain["Wait for executor exit and terminal cleanup"]
    Drain -->|next turn · fresh Task, same files| Task
    Task -->|new attempt| Gate["taskruncoord origin check"]
    Gate -->|require owning turn and check contact| App
    Gate -->|direct Task attempt| Blocked["409 · return to conversation"]
    Gate -->|admitted| Run["Supervised run"]
    Run --> Workspace["Managed workspace"]
    Run -->|private, native, permitted| Apps
    Apps -->|operator read or teammate write| GateApp["Exact action approval"]
    GateApp -->|same run, current grant| AppModel["Check requesting model connection"]
    Apps -->|teammate read after policy gates| AppModel
    AppModel -->|recheck before each request| Client["Fixed app client"]
    Workspace -->|SQLite or Postgres| FilesOnDisk["Private data volume · workspaces"]
    Workspace -->|memory| TemporaryFiles["System temporary directory"]
    Operator -->|select completed source and run| Link["Same contact and scope · verify Task and Run"]
    Link -->|atomic source and new session binding| Session
    Session -->|shared origin| Family["One active turn across linked conversations"]
    Family --> Workspace
    Run -->|attempt metadata| History["Task state"]
    Existing -->|active pair without a watcher| Recover["Verify owner and exact run"]
    History -->|progress, approvals and result| Recover
    Recover -->|commit a finished reply once| Session
    History -->|first attempts only| Outcomes["Scoped work history"]
    Composer["Operator · teammate composer"] -->|private request| Editor["Notebook editor"]
    Operator --> Editor
    Editor -->|preview / confirm| Lessons["projectapp · scope and version"]
    Lessons -->|read or compare-and-set| Notebook["projectruntime · private notebook"]
    Composer -->|separate route and selection review| Review["projectapp · bounded recall"]
    Review -->|references only| Task
    Notebook --> Review
    Run -->|revalidate grant per dispatch| Review
    Review -->|transient advisory only| Dispatch["Gateway · pinned provider and model"]
    Dispatch -->|attempt and confirmation| History
```

Private lessons follow their directory or roster owner, with a separate
singleton for the built-in personal contact. The store checks active
membership and notebook revision in the write itself. Native conversations
and named assignments share the selector. A reviewed task pins the route
and lesson versions. The gateway replaces a budget reservation with
untrusted user-level advice only on the provider-bound copy. Hecate
records attempts before dispatch; an unconfirmed attempt is uncertain,
including on recovery. There is no notebook bridge to Cairnline or ACP.

The identity is an attribution snapshot, not an instruction or grant.
Only a separate tools-enabled Chat preset can supply a teammate's policy.
The session keeps the selected snapshot even if the preset changes later.
The first turn provisions an empty workspace unless the operator links files.
Follow-ups use the ordinary
managed Chat workspace and task lifecycle. Only an admitted turn in this
conversation may start a new attempt. The origin gate rechecks the directory;
an existing run may finish or receive an approval decision.
This path uses neither project membership nor Cairnline coordination.

### App clients

`internal/connectedapps` defines a fixed catalog for Gmail, Google Calendar
and Slack. Each operation has one credential type, a closed argument
schema and a fixed destination. The client validates inputs before
obtaining a token, projects bounded read results, and translates upstream
errors into messages safe for task history. Its transport has no ambient
proxy, cookies or redirect handling. A write with an uncertain outcome
requires checking the destination before trying again. Authorization and
approval belong to the caller.

### App account ownership

The [account and permission APIs](../runtime/runtime-api.md#app-accounts-and-permissions)
separate the operator (`me`), Hecate (`personal`) and each named teammate.
`internal/connectedapps` owns service-specific tools, encrypted records
and current-grant checks. The runtime supplies the client with just the
chosen account. The model receives tool schemas and bounded results.
Cairnline and the project roster never store or resolve credentials.

The orchestrator binds the reviewed tool call and grant version to its
same-run approval. The gateway checks the requesting model's identity in
the live provider registry without a network call. The app client repeats
that check before each request. A current workspace check excludes both sides of any
file-sharing relationship. Review payloads survive restart while raw
read results are omitted from persisted tool messages. See
[connected app tools](../runtime/agent-runtime.md#connected-apps).

## Project teammate conversations

```mermaid
sequenceDiagram
    participant UI as Chat composer
    participant App as Hecate chatapp
    participant Roster as Project runtime roster
    participant Policy as Agent Presets
    participant Task as Task runner
    UI->>App: Select member, membership and optional policy revision
    App->>Roster: Verify current membership under read lock
    Roster-->>App: Active member, optional responsibility
    opt Member has a Chat profile
        App->>Policy: Read current preset by directory reference
        Policy-->>App: Tools-enabled Chat policy
    end
    App->>App: Verify policy revision, record recipient on both messages
    alt Same member, policy and segment
        App->>Task: Continue the linked Task
    else New recipient, policy or segment
        App->>Task: Start Task with reviewed policy and bounded history
    end
    Task->>Roster: Check membership at admission
    Task-->>App: Link Task and Run to managed workspace
    App-->>UI: Attributed transcript and supervised activity
    opt Reopen a tools-on conversation during a Task
        UI->>App: Subscribe to the existing session stream
        App-->>UI: Current snapshot, approval updates and final result
    end
```

The project thread owns its transcript and may share its managed workspace
with another thread. Its first contact is historical
attribution, not an authorization check for future recipients. Each Task
owns one membership snapshot and participates in the same reviewed removal
and approval lifecycle as assignment work. Handoffs neither change project
coordination records nor transfer role instructions or permissions.
The first recipient can supply routing defaults at creation. Each turn
resolves its own recipient's policy, never changing the shared model or
storing recipient grants as the session's Work policy.

The chat store marks both ends of a [shared workspace](../runtime/chat-sessions.md#reuse-files-in-a-new-conversation)
in one memory lock or SQL transaction. The original conversation ID is a
stable key, not a live foreign key. Each conversation owns separate Tasks.
Turn admission holds that key through background execution and handoffs,
checks the canonical root and scans durable active owners while workspace
admission is closed. This serializes teammate turns on one runtime, not
multiple servers or arbitrary host processes. Reused roots retain untracked
files and never elevate shared workspace guidance to system instructions.

### Delegated project turns

```mermaid
sequenceDiagram
    participant UI as Operator
    participant Chat as Live project conversation
    participant Lead as Lead Task
    participant Peer as Colleague Task
    UI->>Chat: Select lead, eligible colleagues and route for this message
    Chat->>Lead: Start with current request and scoped tool
    loop At most three sequential requests
        Lead-->>Chat: Completed run with typed delegation request
        Chat->>Chat: Drain executor and verify roster, profiles and route
        Chat->>Peer: Fresh Task, own policy, shared managed files
        Peer-->>Chat: Completed final answer
        Chat->>Chat: Drain and recheck before returning control
        Chat->>Lead: Fresh Task with bounded reports as untrusted context
    end
    Lead-->>UI: Final answer in the same turn
```

Only the live coordinator can advance a delegation. An approval resumes
the current Run, not the team. No executor runs another executor or holds
the roster lease during inference. A restart cannot reconstruct authority
from an old tool request. The session follows each Task atomically without
rewriting the original user's link. Each subsequent human turn starts a
new segment after delegation. Cairnline receives no assignments or grants.

### Background goal execution

```mermaid
sequenceDiagram
    participant UI as Operator
    participant Chat as Native Chat
    participant Store as Transcript
    participant Worker as Live goal coordinator
    participant Runner as Task runner
    UI->>Chat: Start or continue with goal, owner and optional helper revisions
    Chat->>Store: Commit user row, goal link and idempotency key
    Chat->>Worker: Transfer registered turn and lifecycle lease
    Chat-->>UI: 202 with goal snapshot
    loop At most three Tasks per launch
        Worker->>Runner: Start a fresh Task under reviewed policy
        Runner-->>Worker: Run status, approvals and result
        Worker->>Store: Settle attributed assistant row
        alt First owner Task requested an approved helper
            Worker->>Runner: Drain and recheck roster and route before helper Task
        else Helper completed with a final answer
            Worker->>Runner: Drain and recheck before final owner Task
        else Owner reported continue and steps remain
            Worker->>Runner: Drain executor and verify next admission
        else Blocker, review, limit, failure or Stop
            Worker-->>UI: Publish settled conversation
        end
    end
    UI->>Chat: Reopen conversation
    Chat->>Store: Read objective and latest checkpoints
    Chat-->>UI: Goal projection with live status if still attached
    opt Ready for review
        alt Operator accepts
            UI->>Chat: Accept exact goal and latest launch
            Chat->>Store: Under exclusive admission, reload and mark final answer
            Chat-->>UI: Accepted and history · no Task launch
        else Operator sends feedback
            UI->>Chat: Continue with guidance and reviewed turn
            Chat->>Store: Record review link on next user row at admission
            Note over Chat,Worker: Normal launch limits and approvals still apply
        end
    end
```

Chat owns the launch; the runner owns each Task. Only the live coordinator
may act on a typed progress or delegation result. Task approval recovery cannot restart
the coordinator. Shutdown cancels and drains registered background workers.
On restart an unfinished launch needs a new, explicit operator decision.
The same transcript stores checkpoints and ownership; there is no separate
portable goal store or scheduler.

### Project learning

```mermaid
flowchart LR
    Read["First native Task · complete read_file"] -->|authorized manifest| Fact["projectlearning · declaration and lockfile metadata"]
    Fact -->|fixed labels and observation time| Scope["Project gate · live project and exact membership"]
    Scope -->|bounded comparison| Rule["projectapp · corroborate, expire or withdraw"]
    Rule -->|atomic evidence and suspension| Store["projectruntime · private roster notebook"]
    Store -->|two independent Tasks| Suggestion["Private memory · proposal"]
    Suggestion -->|operator preview and confirmation| Store
    Store -->|only approved, current versions| Review["Separate recall review"]
```

The runner observes the existing read, never a transcript or an agent's
conclusion. A typed observation cannot add an instruction. Internal matching
uses the original source folder, not the generated copy, and a fixed set of
package directories. Project-level advice can span workspaces: a conflicting
read can suspend it even when a different root cannot corroborate it.
Observation is best effort; removal, cancellation, unavailable storage or a
busy roster can skip it without changing the tool result. This is not a
filesystem monitor or a guarantee of current workspace contents.

The memory, SQLite and PostgreSQL stores compare membership and notebook
revision on the same write. Each package slot holds at most three Task
references, a private source comparison key and bounded evidence metadata,
not manifest or lockfile bodies. Expiry is evaluated at use; stale slots are
replaced on new evidence, not by a background deletion worker. Removing the
membership deletes its notebook. No observation is a Cairnline record.

### Sharing a project lesson

```mermaid
flowchart LR
    Book["Source project notebook"] -->|saved version| Decision["Operator reviews wording and recipient"]
    Decision -->|confirm both memberships and source revision| Grant["projectruntime · revocable reference"]
    Grant -->|resolve current source version| View["Recipient · read-only lesson"]
    View -->|separate route and selection review| Task["Native Task · share ID only"]
    Task -->|recheck grant and source on dispatch| Provider["Provider-bound advisory"]
```

The source notebook remains authoritative. Each grant binds one version,
both current roster memberships and a digest. The source revision and grant
change atomically; the recipient notebook doesn't change. Each membership
has at most 20 active incoming and 20 outgoing grants. Corrections, pauses,
stale evidence and deletion invalidate references with the notebook change.
Role changes and removal invalidate membership checks. Expiry is checked
on read. A new share gets a new ID, even for the same wording.

Dispatch resolves only selected grants and verifies they remain active after
reading the source notebooks. Recipients cannot forward a reference.
Benchmarks, External Agents and Cairnline never resolve these grants.

### Teammate outcome baseline

The runner marks native teammate attempts at admission. Task state owns
the first result and its usage. The operator reads a bounded projection,
not a second ledger or a scan of conversation text. `projectapp` resolves
the personal identity or current membership; `taskstate` filters by that
exact scope before limiting the sample. Follow-up prompts don't turn a
completed Task into a retry. This read path cannot write memory, trigger
inference or change a Cairnline record.

Work history compares equal windows within one response. It uses
response-local tool groups, not a durable policy fingerprint. The separate
benchmark is an explicit operator diagnostic with no execution workspace,
Task, learning write, transcript or outcome attribution.

```mermaid
flowchart LR
    Runs["Task state · first runs"] -->|scoped sample| History["Work history"]
    History -->|comparable runs only| Trends["Trends"]
    History -->|operator enters cases| Preview["Review benchmark"]
    Book["projectapp · scoped recall"] --> Preview
    Preview -->|single-use confirmation| Compare["projectapp · paired checks"]
    Compare -->|revalidate each arm| Book
    Compare -->|exact route · no tools| Gateway["Gateway · local provider only"]
    Gateway -->|transient answer| Grade["Exact match in Hecate"]
    Grade -->|scores only| UI["Temporary comparison"]
```

Only the selected arm receives advisory text, substituted at dispatch.
The answer key stays out of the model request. The runtime keeps only a
bounded set of expiring confirmation digests between requests. One active
comparison per handler can issue up to six calls without gateway retries,
failover or redirects. The provider kind is configuration, not proof of
physical locality or price.

## Chat attachment flow

Chat attachments deliberately split durable file-body storage from durable
transcript metadata. The staged upload is session-owned but does not create a
message. A direct-model or External Agent send references attachment ids; Hecate atomically claims
the immutable bodies against concurrent deletion, stores only metadata on the
user message, and links the bodies after that append. Direct-model turns create
canonical text/image content blocks transiently for the normal gateway/router path.
UTF-8 text uses a separate internal `AttachmentInput` provenance marker; file
contents never enter the message's plain `Content` or Task prompt. The marker
survives live model calls but is replaced with a body-free notice in checkpoints.
OpenAI-compatible serialization flattens text blocks only at the provider wire
boundary; Anthropic keeps text blocks. Both paths suppress upstream error text
for marked file input before health, logs, or telemetry can retain an echo.
Tools-off text uses a conservative model-aware inline budget. Tools-on passes
a metadata-only manifest and an execution-scoped typed attachment reader into
the orchestrator. Read/search tools revalidate the current input's claim,
metadata, digest, lifecycle, and provider generation before returning bounded
private excerpts. No attachment is materialized in the workspace. Tool-result
bodies use the same private marker, with explicit checkpoint/budget omissions;
model-generated search queries and answers retain ordinary persistence semantics.
External Agent turns resolve live ACP capabilities and otherwise fall back to a
private staged resource link; non-image file bytes are never rendered inline by
the operator UI. A failure before
the transcript append releases the claim. Each claim is fenced by the intended
user-message id, so an ambiguous append result can be resolved against the
authoritative transcript without making a committed image deletable.

```mermaid
sequenceDiagram
    participant UI as Operator UI
    participant API as Chat API
    participant Transcript as Chat store
    participant Bodies as Attachment store
    participant Tasks as Task state
    participant Recovery as Startup reconciler
    participant Gateway as Gateway/router
    participant Turn as Server-owned External turn
    participant ACP as External Agent ACP session
    participant Cleanup as Process ACP stage janitor
    UI->>API: POST multipart file
    API->>Bodies: validate for selected chat mode + store bytes/metadata
    Bodies-->>UI: attachment metadata
    UI->>API: POST message with attachment_ids
    API->>Bodies: atomically claim session-owned drafts
    Bodies-->>API: immutable bodies
    API->>Transcript: append message metadata only
    API->>Bodies: mark claimed bodies linked
    API->>Transcript: append running assistant row
    alt Hecate direct-model attachment turn
        API->>Gateway: transient text + image blocks + provider generation
        Gateway->>Gateway: revalidate live name + generation
        Gateway-->>API: provider response
    else Hecate tools-on attachment turn
        API->>Tasks: persist opaque chat-message input reference
        API->>Gateway: file manifest + transient images + scoped read/search tools
        Gateway->>Gateway: require vision only for images; no failover; fence generation
        Gateway-->>API: read_attachment or search_attachment
        API->>Bodies: revalidate scoped claim + metadata + digest; load bounded file
        API->>Gateway: bounded transient private tool result
        API->>Tasks: metadata + explicit private-result omission markers
    else External Agent file turn
        API->>Turn: admit after durable user + running assistant
        opt browser/webview connection closes
            UI--xAPI: response or SSE waiter ends
            Note over Turn,ACP: admitted ACP turn continues
        end
        Turn->>ACP: inline image/embedded resource only when live capability allows
        Turn->>Turn: otherwise verify retained stage handles + register body-free namespace/redactor
        Turn->>ACP: private staged resource_link
        ACP-->>Turn: supervised agent response
        Turn->>Turn: clear bodies + keep namespace denied through removal proof
        opt synchronous cleanup exhausts
            Turn->>Cleanup: transfer exact stage identities (4/session, 16/process)
            Cleanup->>Cleanup: retry after readers/process release
        end
        opt ACP session shutdown
            API->>Turn: close admission and cancel active full-turn owner
            Turn->>ACP: terminate provider process after bounded cancel wait
            API->>Turn: drain registered turn again before backlog snapshot
            API->>Cleanup: wake janitor and wait bounded cleanup
        end
    end
    API->>Transcript: finalize assistant status and output
    UI->>API: Hecate-native content GET (token or remote identity when configured)
    API->>Bodies: scoped body read
    Bodies-->>UI: private/no-store bytes for preview or explicit download
    Recovery->>Transcript: verify pending message-id fences
    Recovery->>Bodies: link committed, release absent, purge orphan sessions
```

External Agent attachment blocks are resolved from the live ACP Initialize
capabilities at dispatch. A supported raster may use `image`; an embedded
`resource` requires explicit context support. The baseline `resource_link`
points to one exact read-only file in a private per-turn staging directory.
ACP filesystem callbacks can read only that path while the turn is live, and
Hecate attempts to remove the staging directory when `session/prompt` settles.
Darwin/Linux creation and removal stay relative to retained directory handles.
Darwin requires local mounts, while Linux restricts every verified handle to a
mode-bit/POSIX-ACL filesystem allowlist. On Windows, Hecate supplies the
protected owner/DACL in its relative directory create, then uses
non-inheritable DACLs for the sealed and cleanup states because every child has
an explicit protected DACL. All implementations verify the
parent/ancestor/stage/child identity before dispatch. Cleanup clears body
references and quarantines the retained stage under a fresh random
parent-relative name. Windows re-verifies the child identities, then closes
Hecate's retained child handles immediately before quarantine because the OS
does not rename directories with open descendants. Cleanup retries the complete
quarantine/prepare/remove transition. A body-free namespace fence outlives the
turn and denies original and quarantine paths until removal proof. Body-free
callback comparison covers absolute, file-URI, and workspace-relative spellings
under lexical and canonical roots. Reads and writes retain the shared fence
through the complete WorkspaceFS fallback; cleanup registers one stable pending
quarantine alias under the exclusive fence before rename. Body-free alias
redactors remain session-owned after proof so delayed approvals, command/config
updates, and direct config-write responses cannot repersist a disclosed path.
They remove complete aliases and ordinary accumulated chunking from output,
approvals, command/config display metadata, errors, and late terminal previews;
entries are dropped rather than
mutating protocol identifiers or values, and unsanitized typed-control and
staged-turn raw diagnostics are withheld. This is not DLP against a selected
agent deliberately transforming or segmenting a path. If every cleanup attempt
fails, the turn reports an error and preserves the protected identity for retry. This
stage is not a same-OS-user isolation boundary; another operator-owned process
may change owner-controlled modes or DACLs or inspect a discovered path.

Hecate image-bearing turns set an explicit internal image-input requirement. The
router admits only an initial route with explicit support; unknown support is
not permission. Text attachments do not need that capability. Once file bytes are hydrated, cross-provider failover is
disabled, while retries may repeat the request on that same provider. A
provider-bound request requires the exact canonical runtime name and opaque
provider generation to remain configured. The router carries the generation
from its catalog snapshot and the executor compares it with the live registry
immediately before dispatch. Removal, alias reassignment, or replacement by a
different endpoint/account under the same name fails instead of retargeting the
bytes. Managed-provider generations are derived only from non-secret
control-plane generation/configuration data; unknown providers receive a
process-scoped fence. Legacy or missing generations are not eligible for
historical image hydration, and the fence is never rendered into public API or
telemetry data. Failed calls retain the attempted provider/model/generation and
trace correlation internally when an upstream received the request.
Attachment-bearing user rows receive that generation only from attempted-call
metadata; failures before the provider call leave it empty and therefore cannot
make the stored bytes eligible for later history replay.
Historical bytes are rehydrated only when the active configured provider name
and generation are the ones recorded on the original turn; legacy rows,
provider switches, recreated runtime-only providers, and unresolved Auto
boundaries receive an omission marker instead. Provider-compatible `/v1`
requests do not set this Hecate runtime requirement, so rich-content
passthrough remains available for custom providers with incomplete discovery
metadata. Compatibility requests with image blocks still disable
cross-provider failover, while allowing same-provider retries. Their selected
provider instance is revalidated immediately before both non-streaming and
streaming dispatch, and their encoded JSON bodies remain subject to the 32 MiB
/ 60-second ingress boundary.
Uploaded bodies must not enter transcript JSON, SSE, traces, logs,
metrics, or client-side persisted queues.
Hecate gates the ACP receive loop until a structural SDK diagnostic logger is
installed. SDK records retain only fixed event names and bounded queue counters;
peer-controlled protocol lines, identifiers, methods, and error values are
discarded before they can reach local or exported logs, including outside file
turns. Native close/delete RPC failures retain only a fixed classification and
numeric code. Session-owned alias redactors sanitize delayed approvals, typed
command/config updates, and direct config-write responses even after cleanup
proof, drop entries whose protocol identifiers or values would change, and
suppress original typed-update raw records. A body-free deny
set covers every original and quarantine stage namespace until handle-bound
removal proof, including across later turns. The bounded adapter stderr capture
exists only for startup failures; a successful initial session/model/config
setup zeroes and disables that sink before prompt dispatch.

## Workspace review and mutation coordination

Live Workspace review is Hecate execution state, not portable coordination
intent. Hecate owns its Git inventory, bounded previews, discard capability,
writer supervision, and telemetry; Cairnline does not persist or mirror any of
them. The same review contract applies to native Hecate tasks and every
supervised External Agent.

```mermaid
flowchart TB
    ReviewRequest["GET live Workspace review"] --> Passive["GitRunner passive view<br/>snapshot ignores, index flags, and status"]
    Passive -->|"temporary metadata inside checkout"| TempOverlap["422 · restart with an external temporary directory"]
    Passive --> Stability{"Inventory stable<br/>across capture?"}
    Stability -->|"no after retry"| ReviewConflict["409; refresh after writers settle"]
    Stability -->|"yes"| Layers["Fixed read-only layers<br/>staged / working_tree / untracked"]
    Layers --> Previews["Opaque entry ids + bounded inline previews<br/>private, no-store"]
    Layers --> Capability{"Exact complete unstaged tracked<br/>DiffSnapshot available?"}
    Capability -->|"no"| Closed["discard.available = false"]
    Capability -->|"yes"| Token["discard.revision<br/>exact mutation precondition"]
    Previews --> ReviewResponse["Layered review response"]
    Closed --> ReviewResponse
    Token --> ReviewResponse

    subgraph Writers["Hecate-owned workspace writers"]
        Task["Task provisioning / start / execution<br/>and native terminals through drain"]
        ACP["External Agent turn<br/>and ACP terminal through drain"]
        Patch["Task patch<br/>apply / revert"]
        Terminal["Operator terminal<br/>through process-unit / output drain"]
    end

    subgraph Registry["Shared workspacecoord.Registry<br/>(one process; canonical overlapping roots)"]
        WriterLease["Writer leases"]
        Exclusive["Exclusive discard closure"]
    end

    Task --> WriterLease
    ACP --> WriterLease
    Patch --> WriterLease
    Terminal --> WriterLease

    Token -. "operator confirms" .-> Discard["POST discard<br/>strict body + selected working-tree paths"]
    Discard --> Initial["Validate exact live DiffSnapshot<br/>and expected revision"]
    Initial -->|"temporary metadata inside checkout"| TempOverlap
    Initial -->|"not exact / staged / hidden / incomplete"| Refuse["409 or 422; no mutation"]
    Initial -->|"exact match"| Session["Close and drain<br/>session lifecycle"]
    Session --> Exclusive
    WriterLease -. "active overlap blocks" .-> Exclusive
    Exclusive -. "blocks or delays new overlap" .-> WriterLease

    Exclusive --> Owners["Reread canonical session and scan<br/>durable active tasks / chats"]
    Owners --> Snapshot["Recapture exact index → worktree patch<br/>recheck hidden + staged state"]
    Snapshot -->|"changed / incomplete"| MutationConflict["409; no selected file changed"]
    Snapshot --> IndexLock["Reserve Git index lock<br/>recheck visibility + staged state"]
    IndexLock -->|"busy / hidden / staged drift"| MutationConflict
    IndexLock --> Preflight["Recheck baseline + root identity<br/>reverse-apply --check"]
    Preflight -->|"baseline / overlapping drift"| MutationConflict
    Preflight -->|"passes"| Apply["Mutating conditional reverse apply<br/>of selected paths"]
    Apply -->|"success"| Preserve["Unrelated and non-overlapping<br/>edits preserved"]
    Apply -->|"failure after preflight"| OutcomeUnknown["200 outcome_unknown<br/>refresh + inspect selected files"]
```

`SnapshotReview` is read-only evidence and deliberately carries no mutation
precondition. It returns distinct staged (HEAD → index), working-tree (index →
worktree), and untracked layers. Effective external Git excludes are copied
into the passive view before inventory, hidden index flags and unmerged paths become
bounded issues, and path sets are checked against status captured before and
after the tracked patches. A staged-only or mixed workspace therefore remains
reviewable instead of returning `422`. Opaque entry ids distinguish one path in
multiple layers but never authorize a write.

Tracked inline patches and the source bytes inspected for untracked previews
share a 4 MiB preview budget; an untracked source is capped at 256 KiB. Binary
source bytes consume that budget even though their bodies are not returned, so
classification work stays bounded. Binary, oversized, symlink, special-file,
nested-repository, conflict, and unavailable
states stay explicit. Tracked Gitlinks use `nested_repository` with
`reason=gitlink` and cannot authorize discard. WorkspaceFS reads untracked
content from a pinned root without following path components. Both Unix and
Windows refuse hardlinks; Unix additionally refuses cross-device entries,
while Windows confines traversal with `os.Root`. Every live review/discard
response is `private, no-store`.
Remote operators may receive raw bounded untracked text, but paths, content,
and revisions never become telemetry values.

Discard authority comes from a separate exact, complete raw unstaged tracked
`DiffSnapshot`. Only `data.discard.revision` exposes it. The layered review,
opaque ids, and legacy top-level `revision` / `diff` / `files` projection are
not independent authority. Staged changes, intent-to-add, assume-unchanged,
skip-worktree, unmerged paths, incomplete or truncated working-tree previews,
and Gitlinks close discard. Staged and untracked layers remain read-only, and
untracked-file deletion is outside this contract. The mutation endpoint accepts
one known-field JSON object up to 1 MiB.

The discard path validates the live exact snapshot before mutation, closes and
drains the owning `agentChatLive` lifecycle, acquires the workspace closure,
and rereads durable state after both admission domains are closed. A complete
task-run scan catches queued or recovered non-terminal work that is not
represented by a currently executing writer lease; the chat scan catches
another active session on the same overlapping root. With those checks held,
GitRunner recaptures the exact scoped index-to-worktree patch and compares the
discard revision. Selected changes are removed by reverse-applying those bytes,
not by restoring a path from `HEAD` or generating a new mutation patch.

After the final owner checks, discard switches to a bounded server-owned
context so client disconnect cannot interrupt mutation. GitRunner carries the
reviewed workspace-directory identity into the mutation, pins index-lock
cleanup across directory renames, rechecks root identity and the index
baseline, and runs a non-mutating reverse-apply preflight. A preflight failure
is a no-mutation conflict; a failure from the real apply is conservatively an
`outcome_unknown` response that forces refresh and inspection. Completed apply
with lock-cleanup failure is also surfaced to the operator and cannot advertise
new discard authority.

The registry is deliberately process-local. It does not exclude another Hecate
replica or an external editor. Before mutation, GitRunner additionally reserves
Git's conventional index lock, rechecks workspace identity, visibility, and
staged state, and proves that the reviewed patch's old side still applies to
the live index baseline.
This excludes cooperating Git index writers but not direct filesystem or
non-cooperating index writes. A committed baseline change or ordinary
overlapping edit caught by preflight returns `409`; a real-apply failure is an
explicit unknown outcome because files may already have changed. Unrelated and
non-overlapping edits survive. The durable scan, root checks, transient index
reservation, preflight, and conditional apply reduce different risks; none
should be removed or described as distributed atomic coordination.

## Task runtime flow

Tasks are durable: a Run survives process restarts, can be resumed from a
terminal state, and is leased to one worker at a time so two replicas can share
a queue without stepping on each other. A Schedule is a separate durable
trigger attached to one Task; it creates an ordinary Run only when it fires.

```mermaid
flowchart TD
    Caller["POST /hecate/v1/tasks/{id}/start"] --> TasksApi["Tasks API"]
    TasksApi --> Runner["Orchestrator runner"]
    Pair["Project roster · Parallel work"] -->|"review commit, owners, policies and budgets"| PairReview["Single-use review<br/>15 minutes"]
    PairReview -->|"recheck, then consume and save both atomically"| PairPlan["Two separate Tasks<br/>same origin ID"]
    PairPlan -->|"independent starts"| Runner
    Workspace -->|"parallel: one private Git checkout per Run"| Private["Pinned commit · no linked metadata"]
    Private -->|"completed Run"| Export["Review and download patch<br/>manual integration only"]
    Roster["Project roster · Recurring work"] -->|"pin membership and Work policy"| Saved["Standalone Task<br/>no trigger yet"]
    Saved -->|"operator review"| ScheduleEditor
    ScheduleEditor["PUT /hecate/v1/tasks/{id}/schedule"] --> ScheduleApi["Schedule API"]
    ScheduleApi -->|"on enable for named work"| Admission["Check membership and applicable source"]
    ScheduleApi --> ScheduleState["Schedule state<br/>+ occurrence ledger"]
    Failure["First failed Run transition"] -->|"same project, explicit source Task"| Pending["Replace pending signal<br/>with latest Run ID"]
    Success["Completed cron or failure-triggered responsibility"] -->|"opt-in peer review only"| Pending
    Pending -->|"same terminal commit"| ScheduleState
    Clock["In-process scheduler<br/>polls due times"] --> Scheduler["Schedule manager"]
    Scheduler -->|"list due"| ScheduleState
    ScheduleState -->|"atomic claim + advance"| Scheduler
    Scheduler -->|"no active Run"| Runner
    Runner -->|"each new named attempt"| Admission
    Admission -->|"review: pin both memberships"| Excerpt["Exact final summary · bounded untrusted quote"]
    Excerpt -->|"reviewer Run only"| Workspace
    Scheduler -->|"another Run active"| Skipped["Occurrence skipped<br/>(no backlog)"]

    Runner -->|"agent_loop, incomplete explicit route"| ErrModel["422 model_not_configured<br/>(no run created)"]
    Runner --> Workspace["Workspace manager<br/>(clone source to temp dir,<br/>or use source in_place)"]
    Workspace --> Queue["Run queue<br/>(leased)"]

    Reconciler["Periodic reconciler<br/>(every 30 s — re-queues runs<br/>stuck in running > 3× lease)"]
    Reconciler -->|"stale run detected<br/>gap.run_disconnected"| Queue

    subgraph Workers["Workers (each with its own lease)"]
        WorkerA["Worker A"]
        WorkerB["Worker B"]
    end

    Queue -->|"claim(worker_id, lease_seconds)"| WorkerA
    Queue -->|"claim"| WorkerB
    WorkerA -->|"heartbeat / extend_lease"| Queue
    WorkerA -->|"ack on success / nack on retryable"| Queue

    WorkerA --> Recovery{"Unconfirmed model call<br/>from a previous claim?"}
    Recovery -->|"yes"| Interrupted["Fail Run and advise checking usage"]
    Interrupted --> State
    Recovery -->|"no"| PreApproval{"Pre-execution approval?<br/>(shell_exec, git_exec, file_write,<br/>network_egress, all_tools policies)"}
    PreApproval -->|"yes — block"| Pending["awaiting_approval"]
    PreApproval -->|"no / approved"| Executor

    Executor["Executor<br/>(shell / git / file / agent_loop)"]
    Executor --> AgentLoop{"agent_loop?"}
    AgentLoop -->|"yes"| LoopRef["See: Agent-loop model-call cycle<br/>(runtime + frozen Work-policy<br/>mid-loop approval posture,<br/>cost events, built-ins + MCP)"]
    AgentLoop -->|"no"| Sandbox["Sandbox executor<br/>+ ProcessRunner / GitRunner<br/>(policy-validated,<br/>output-capped + timed out,<br/>bwrap/sandbox-exec wrapped<br/>where available)"]
    LoopRef --> Sandbox
    LoopRef --> McpServers["External MCP servers<br/>(stdio / HTTP, per-server<br/>approval policy)"]

    Sandbox --> State["Task state<br/>(runs, steps, artifacts)"]
    LoopRef --> State
    McpServers --> State
    Sandbox --> RunEvents["Run events<br/>(monotonic sequence)"]
    LoopRef --> RunEvents
    McpServers --> RunEvents

    State --> Snapshot["Run state payload<br/>(includes approvals)"]
    State -->|"Paused Runs · local app labels omit arguments"| Inbox["Read-only approval inbox"]
    ACPWaiters["Live coding agent permission requests"] --> Inbox
    Inbox -->|"Approvals first"| Waiting["Waiting for you"]
    GoalMetadata["Current Chat goal + live turn"] --> Signals["Read-only teammate inbox"]
    State -->|"Active Run check + latest recurring outcomes"| Signals
    State -->|"Active teammate Runs"| Activity["teammateactivity · scoped snapshot"]
    GoalMetadata -->|"Project goal owner + latest launch"| Activity
    Owners["Personal directory or current roster"] --> Activity
    Activity -->|"Status + goal links only"| Profiles["Teammates sidebar"]
    Signals -->|"Goal alerts + recurring failures"| Waiting
    Signals -->|"Completed occurrences · metadata only"| Reports["Reports · separate limit"]
    Reports -->|"Open exact Task and Run"| Answer["Task detail · unverified final answer"]
    State -->|"Selected Run's summary artifact"| Answer
    Answer -->|"Ask · preview quote"| FollowUp["Check original membership + current Chat profile"]
    FollowUp -->|"Open draft · runtime confirms recipient"| Draft["New project conversation · unsent quote"]
    Answer -->|"Operator reviews peer and excerpt"| Mailbox["projectruntime · pending message references"]
    Answer -->|"Explicit one-time review · model and ceiling"| PeerReview["Verify excerpt + both current memberships"]
    PeerReview -->|"Insert once · source Run + recipient"| ReviewTask["Task · Review QA · fresh workspace"]
    ReviewTask --> State
    State -->|"One-time review status + source IDs"| Signals
    Owners -->|"Both membership revisions"| Mailbox
    Mailbox -->|"Recipient profile · Messages"| ReadMessage["projectapp · validate original Run and digest"]
    State -->|"Exact final answer"| ReadMessage
    ReadMessage -->|"Open draft · recipient policy"| Draft
    Draft -->|"Operator sends"| ChatTurn["Normal teammate turn"]
    Waiting -->|"Open original Task or Chat"| Review["Owner rechecks decision"]
    RunEvents --> Snapshot
    Snapshot --> Stream["GET /runs/{id}/stream<br/>(SSE, resumable via<br/>after_sequence / Last-Event-ID)"]
    RunEvents --> PublicEvents["GET /hecate/v1/events<br/>GET /hecate/v1/events/stream<br/>(cross-run feed)"]

    Queue --> Stats["GET /hecate/v1/system/stats<br/>(queue depth, worker count, backend)"]
    State --> Stats
```

Key invariants:

- **A Schedule triggers; a Run executes.** No future Run is parked in the
  queue. Manual and scheduled starts meet at the task application and
  orchestrator boundary, so scheduled work retains the ordinary active-Run
  guard, workspace, sandbox, approval, model, and budget behavior. Run
  provenance records `schedule_id`, `schedule_occurrence_id`, and
  `scheduled_for`; it does not create a Chat Turn.
- **Occurrence admission is durable.** Claiming inserts one occurrence for the
  unique `(schedule_id, scheduled_for)` key and advances or disables the
  Schedule in the same memory lock or SQL transaction. Schedule definitions
  carry an internal revision: both operator edits and claims advance it, so a
  stale due snapshot cannot overwrite a newer cron definition and an edit
  cannot restore a consumed occurrence. A second atomic transition validates
  the claim owner and either links an idempotently existing Run, records an
  active-Run overlap as skipped, or inserts the Run, projects the parent Task,
  marks the occurrence started, appends the initial lifecycle events, and
  creates any required pre-execution approval together. A live owner renews
  its claim at no more than one-third of the stale-owner window while workspace
  provisioning is in progress. Stale recovery therefore cannot create a
  second Run, strand an approval-gated Run, or revive a skipped occurrence
  after a crash. Queue insertion is the only post-commit side effect; it is
  duplicate-safe, enters targeted reconciliation on failure, and is also
  recovered by the normal boot scan.
- **Failure triggers use the same ledger.** Only a standalone teammate
  responsibility can subscribe, and no responsibility can be a source.
  The first failed terminal transition atomically arms each enabled matching
  subscription, replacing its unclaimed Run reference and advancing the
  revision. Claim moves the reference to occurrence history and leaves
  the subscription enabled but idle. Configuration changes invalidate
  outstanding event claims in the same write; the ordinary scheduled Run
  admission fence protects against a stale worker. No prompt or tool
  output passes from the source to the reacting Task.
- **Report reviews are one hop.** A completed recurring responsibility
  can arm a different project teammate's review through the same terminal
  commit and event ledger. The frozen Run kind and matching source receipt
  prevent manual work or a review from becoming a signal after a schedule
  edit. Losing eligibility as a source pauses downstream reviews and retires
  unstarted claims. Admission pins both memberships and selects only the
  exact final-answer artifact. The bounded untrusted quote is durable input
  to the reviewer Run; the reviewer keeps its own read-only policy, budget
  and workspace. Neither Inbox nor Cairnline drives execution.
- **Catch-up is bounded.** A due one-time Schedule produces one occurrence.
  Missed recurring times coalesce into one occurrence, then advance to the
  first time after the current clock. If any Run is active—including
  `awaiting_approval`—the occurrence is recorded as skipped instead of waiting
  behind it.
- **Workspace before queue.** Every run has a workspace before a worker can claim it. The runtime creates an isolated copy or clone under `HECATE_DATA_DIR/workspaces/<task_id>/<run_id>` for durable backends. Memory uses `${TMPDIR}/hecate-workspaces`. Opt in to `workspace_mode=in_place` to run directly in the source. A Hecate Chat task segment may carry internal `WorkspaceReuse` only when its working directory matches the prior durable run workspace, preserving dirty managed work without changing the session's managed posture. The sandbox `AllowedRoot` is the workspace path in every case.
- **Lease before work.** A worker doesn't see a `task_run` until it has claimed a lease; if it crashes, the lease expires and another worker can pick the run up. Pinned by `HECATE_TASK_QUEUE_LEASE_SECONDS`.
- **Workspace IO goes through WorkspaceFS.** Hecate-mediated file, search, and write tools resolve paths through `internal/workspacefs` before touching the filesystem. That shared resolver keeps traversal and symlink checks in one place instead of duplicating them across tools.
- **Shell execution goes through the sandbox and ProcessRunner.** The sandbox layer validates policy, sanitises the environment, prepares the optional OS isolation wrapper (`bwrap` / `sandbox-exec`) where available, then `internal/processrunner` starts the child process with bounded cwd, timeout, streaming output, and output caps.
- **Git helpers go through GitRunner.** Hecate-owned Git helpers (`git_status`, `git_diff`, workspace setup, change review) use `internal/gitrunner` rather than ad hoc shell commands. GitRunner validates the workspace directory and dispatches Git through the controlled process path with a sanitised environment. Ordinary agent-loop structured reads use an immutable temporary gitdir containing only safe core settings plus snapshotted HEAD/ref/info metadata; the source config is never reloaded by the actual status/diff process. Report-only QA v0 is deliberately stricter: its copied evidence workspace excludes every `.git` entry, and its Git tool names report that evidence is unavailable without starting Git. A workspace nested inside a checkout is resolved against the true repository top-level while status/diff pathspecs and returned paths remain scoped to that workspace. Optional locks, lazy fetch, fsmonitor, global/system config and attributes, and recursion are disabled; bounded NUL-safe effective-attribute resolution fails closed when a scoped path has an effective or ambiguous content-conversion filter; and the OS wrapper supplies a read-only root plus network isolation where available. The broad `git_exec` tool still goes through the sandbox command executor because it intentionally accepts a shell-shaped Git subcommand string.
- **Execution remains per-call.** There is no separate sandbox daemon — the safety properties are applied inline for each Hecate-owned call. Container/chroot/VM-level isolation is not provided. See [`sandbox.md`](../runtime/sandbox.md) for the full isolation-layer model.
- **Work policy resolution belongs at Task creation.** `taskapp` resolves an
  explicit `agent_preset_id` only for a standard native `agent_loop`, validates
  its Hecate Task surface, composes its instructions, and stores the effective
  route/profile plus tool, sandbox, approval, and browser snapshots. Explicit
  provider/model selections override only their corresponding hints; an
  explicit provider conflict suppresses the preset model hint, and an effective
  provider without a model fails creation. The
  standalone path activates no Cairnline/project memory, context, or skills.
  Start, Schedule dispatch, Retry, Resume, Continue, and retry-from-model-call
  consume the stored Task and never re-resolve the preset. Project assignments
  resolve their coordinated context separately in `projectworkapp`. Chat
  creation freezes its own Chat-compatible policy, including independent
  browser grants and exact origins. New tools-on backing Tasks copy that
  snapshot through `hecateAgentTaskOrchestrator`; old chats never gain browser
  authority from a later preset edit. Both browser tools still use the same
  local runtime, mandatory approval, process ownership, and evidence paths.
- **Approvals are blocking and come in two flavors.** Pre-execution approval (shell/git/file kinds, or `sandbox_network=true`) halts the run at `awaiting_approval` before the executor runs. An `agent_loop` task whose Agent Preset snapshot explicitly disables tools skips the network gate because it has no executable network capability to approve. Mid-loop approval (`agent_loop_tool_call`, see below) halts an `agent_loop` run after a model call produced a gated tool call. A standard Work-policy-backed native Task adds its frozen preset approval posture only to this mid-loop decision: `require` gates every otherwise-permitted advertised call, `block` denies only calls another policy would gate, and `inherit` / `allow` add no gate or override. Hard denials precede this layer, and an absent non-preset snapshot changes nothing. Both approval flavors resolve via `POST /approvals/{id}/resolve`.
- **Events are appended, not mutated.** Every step transition writes a `run_event` with a monotonic sequence number. The SSE stream replays from `after_sequence=N` or `Last-Event-ID`, so a disconnected client can re-join exactly where it left off. Each state payload carries the run's approvals so the operator UI's banner stays in sync without a separate refetch. The full catalog of event types and their payload shapes lives in [`events.md`](../runtime/events.md).
- **Resume creates a new attempt.** A resumed run gets a fresh `run_id`; the original run stays terminal. The new run normally reuses the prior workspace so file state carries forward, gets the prior checkpoint context in step input, and inherits the chain's cumulative cost via `PriorCostMicrosUSD` so the per-task ceiling holds across the full chain. The report-only `workflow_mode="qa"` contract is the exception: retry, resume, and retry-from-model-call receive a new Hecate-managed workspace for their new run.

## What the orchestrator owns

`internal/orchestrator/` is the task-runtime coordinator. It is not the
provider router and it is not a separate daemon; it is the in-process boundary
that turns task API requests into durable work.

The orchestrator owns:

- workspace preparation before a run is queued
- process-local workspace writer admission during durable run start and for the
  complete execution attempt, using the registry shared with destructive
  workspace mutations
- per-handle native-terminal writer admission through process-unit and output
  drain, including while a same-run approval is pending and during shutdown
- run creation, queueing, leases, worker heartbeats, retries, resumes, and stale-run reconciliation
- executor dispatch for `shell`, `git`, `file`, and `agent_loop`
- blocking task approvals and the transition back to the queue after approval
- run events, steps, artifacts, stdout/stderr capture, final-answer artifacts, and trace correlation

`internal/taskschedule/` owns Schedule validation, CRUD application semantics,
and the in-process due/claim/recovery loop. It does not execute Tasks. After a
claim it calls `taskapp.StartScheduledTask`, which stamps occurrence provenance
and enters the same orchestrator start path as ordinary Task work. Startup
starts the scheduler after persisted-Run recovery is wired; shutdown joins the
scheduler before draining the runner so no new Run can enter a stopped queue.

The orchestrator does **not** own OpenAI/Anthropic request routing for normal
chat traffic, and it does not own external-agent adapter runtimes such as Codex,
Claude Code, Gemini CLI, DeepSeek Harness, Mistral Vibe or Grok Build. The External Agent supervisor manages
the embedded adapters and direct ACP peers in the selected workspace. Task-runtime
`agent_loop` work is the path that uses the orchestrator, task approvals,
workspace manager, and sandbox boundary described here.

## Agent-loop model-call cycle

When an `agent_loop` run executes, the worker drives the LLM through a tool-using loop. Each model call round-trips the model, optionally pauses for approval, dispatches tools, and persists the conversation. See [`agent-runtime.md`](../runtime/agent-runtime.md) for the detailed contract.

```mermaid
sequenceDiagram
    autonumber
    participant Worker
    participant Agent
    participant LLM
    participant Tools
    participant Sandbox
    participant Browser as Fresh local Chromium
    participant MCP as External MCP server
    participant Store
    Worker->>Agent: Execute
    Agent->>Store: load conversation if resume
    Note over Agent: prepend workspace env message + system prompt layers and reuse frozen Work policy tool and approval posture
    alt Agent Preset tools enabled or legacy task
        Agent->>MCP: bring up configured MCP clients
        MCP-->>Agent: merge namespaced tools into the catalog
    else Agent Preset tools explicitly disabled
        Note over Agent,MCP: skip MCP startup and send no tool catalog
    end
    loop model-call cycle
        Agent->>Store: reserve Run-local call index for this worker trace
        Agent->>LLM: Chat with messages, tools, and ProviderHint
        LLM-->>Agent: assistant message
        Agent->>Store: record thinking step, route metadata, and conversation snapshot
        Agent->>Store: confirm usage and clear this claim's reservation
        Note over Agent,Store: runner later emits model.call.completed from the model-call cost record
        alt assistant emitted tool_calls
            alt Agent Preset tools explicitly disabled
                Agent->>Store: record policy.tool_blocked (agent_preset_tools)
                Note over Agent,MCP: skip approval and dispatch, then append a denied tool result
            else tools available
                alt hard-denied by workflow, sandbox, capability, runtime, or MCP block
                    Agent->>Store: retain the authoritative policy denial without approval
                else frozen preset blocks a call another policy would gate
                    Agent->>Store: record policy.tool_blocked (agent_preset_approval)
                    Note over Agent,MCP: do not pause or dispatch the blocked call and keep ungated calls eligible
                else otherwise permitted
                opt runtime-gated call, frozen preset require, browser call, or MCP require_approval
                    Agent->>Store: persist agent_loop_tool_call approval
                    Agent-->>Worker: pause as awaiting_approval
                end
                Agent->>Tools: dispatch each tool_call
                alt built-in tool (mcp__ prefix absent)
                    alt browser_inspect
                        Tools->>Browser: approved exact-origin, script-disabled fresh-profile inspection
                        Browser-->>Tools: bounded text evidence
                    else browser_flow
                        Tools->>Browser: approved query-free URL + 1–6 exact accessibility actions
                        Note over Browser: scripts enabled on one exact origin with GET/HEAD only
                        Browser-->>Tools: bounded complete or partial action evidence
                    else other built-in tool
                        Tools->>Sandbox: shell_exec / file_write / http_request / ...
                        Sandbox-->>Tools: result
                    end
                else mcp__server__tool
                    Tools->>MCP: call upstream tool
                    MCP-->>Tools: result (or is_error=true)
                    Tools->>Store: emit tool.completed / failed or policy.tool_blocked
                end
                Tools-->>Agent: tool result text
                end
            end
            Agent->>Store: persist updated conversation
        else assistant emitted final answer
            Agent->>Store: persist final-answer artifact
            Agent-->>Worker: status completed
        end
    end
```

Native Chat projects Task activity with optional typed `step_id` provenance.
Its browser-result disclosure reads the existing authenticated artifact endpoint
using the assistant message's original Task/run references, not the session's
latest run. The view correlates artifact and tool-step status without parsing
report text, renders evidence as bounded inert text, and cancels pending reads
when closed or replaced. Artifact readiness is not execution success; legacy
unlinked reports remain neutral. This adds no execution path or artifact store.

Three runtime invariants worth pinning (full mechanics in [`agent-runtime.md`](../runtime/agent-runtime.md)):

- **Workspace environment system message.** The loop prepends a machine-generated system message naming the workspace path so the model uses the cloned cwd. See [`agent-runtime.md#workspace-environment-system-message`](../runtime/agent-runtime.md#workspace-environment-system-message) for the wire shape and rationale.
- **Provider hint.** `ChatRequest.Scope.ProviderHint` is set from `run.Provider` (mirrored from `task.RequestedProvider`), so the operator's pinned provider actually routes — no fallback to the default for generic model ids.
- **Resolved route survives streaming.** Streaming and non-streaming model calls both copy the resolved provider, provider kind, and model back onto the run result, so task detail and resumes see what actually served the call.
- **Cost ceiling is task-cumulative.** The per-task `BudgetMicrosUSD` is checked against `priorCost + costSpent` after each model call, where `priorCost` includes every prior run in the resume chain. A chain of resumes can't escape the ceiling.
- **Frozen preset approval is additive and native-Task-local.** Only a standard
  native Task with a complete resolved Work policy snapshot uses the preset
  approval layer. This includes a tools-on Hecate Chat backing Task when its
  session froze an explicit approval value. `require` gates every otherwise-permitted call from
  the advertised catalog; `block` turns an existing runtime, browser, or MCP
  approval decision into `policy.tool_blocked`; `inherit` and `allow` do not
  weaken those policies. Hard denials run first. Pre-execution approval,
  direct Chat turns, legacy Chat snapshots without the field, External Agents,
  QA, and non-preset Tasks are unchanged.
- **Browser setup and execution are separate ownership boundaries.**
  `browserapp` owns passive installed-browser discovery, host-scoped saved
  selection, live admission, and path-free readiness. `browserrunner` owns the
  actual fresh-process browser boundary. Settings reads never launch candidates;
  an explicit enable makes future eligible calls available without restart.
  An environment override takes precedence and fails closed. Selection authorizes
  the installation path, not pinned executable bytes or publisher identity.
  A successful approved call marks only its current selection generation as
  working; that evidence lasts for the process. Disable blocks future admission
  without cancelling calls already admitted. Each execution attempt freezes the
  same availability snapshot for its catalog, approval gate, and dispatcher, so
  a mid-attempt enable cannot authorize an unadvertised, ungated call. Live
  dispatch still rechecks for later disable. Installation details are restricted
  to local-runtime, loopback-only routes; general Settings stays path-free.
- **Browser grants are independent runtime capabilities.** Only a native
  Work-policy-backed Task whose immutable snapshot grants the
  requested capability and shared exact origins can reach the local browser
  runtime. `browser_inspect` disables scripts and returns bounded static text;
  `browser_flow` enables scripts for one approval-bound sequence of 1–6 exact
  accessibility click/wait actions, or non-secret `fill_text` only with the
  additional frozen text-entry grant, and retains partial evidence if a later
  action fails. Both start a fresh owned process tree/profile, permit only one selected
  origin and `GET`/`HEAD` URL-loader traffic, block downloads, use one bounded
  deadline, response budget, and browser-to-Hecate DevTools relay budget, and
  always require approval when otherwise available. A frozen `block` posture
  therefore refuses the configured call instead of pausing. Tools-on Hecate Chat
  uses its frozen policy on backing Tasks. External Agents, QA, non-preset
  Tasks, and remote-runtime execution never
  receive them. Fresh-profile isolation does not override OS or enterprise browser
  identity policy, and origin/private-IP checks are application controls, not
  OS-level browser network isolation.

The interaction authority and audit path is intentionally one-way:

```mermaid
flowchart LR
    Direct["Standalone Task create<br/>agent_preset_id"] --> Resolve["taskapp resolves Work policy"]
    Assignment["Project assignment launch"] --> ResolveAssignment["projectworkapp resolves policy<br/>plus coordinated context"]
    Resolve --> Snapshot["Immutable native Task snapshot"]
    ResolveAssignment --> Snapshot
    Preset["Work policy<br/>interaction + optional text-entry grant + origins"] --> Resolve
    Preset --> ResolveAssignment
    Chat["New Chat freezes compatible Work policy"] --> ChatTask["Tools-on backing Task"]
    ChatTask --> Snapshot
    Settings["Passive installed-browser list<br/>explicit operator enable"] --> Setup["browserapp<br/>host-scoped selection and live readiness"]
    Environment["Explicit executable override<br/>wins without fallback"] --> Setup
    Setup --> Eligibility
    Snapshot --> Eligibility{"Grant, exact origin,<br/>and runtime available?"}
    Eligibility -->|"no"| HardDenied["Authoritative hard denial<br/>no approval"]
    Eligibility -->|"yes"| PresetPolicy{"Frozen approval policy"}
    PresetPolicy -->|"block"| PolicyDenied["policy.tool_blocked<br/>agent_preset_approval"]
    PresetPolicy -->|"inherit / allow / require"| Approval["One approval<br/>query-free URL + ordered actions + exact text"]
    Approval --> Browser["Fresh Chromium process/profile<br/>one exact origin"]
    Browser --> Relay["Loopback bounded DevTools relay<br/>per-message + per-call budgets"]
    Relay --> Evidence["Bounded browser_flow_evidence<br/>complete or partial action audit"]
    Evidence --> Teardown["Process-tree drain + profile removal<br/>cleanup failure is explicit"]
    Teardown -->|"successful call for current selection"| Working["Process-lifetime working evidence"]
    Working --> Setup
```

## Storage tiers

Three tiers — `memory`, `sqlite`, and `postgres` — selected globally with
`HECATE_BACKEND`. The bare binary, desktop app and Docker image default
to `sqlite`. Choose `memory` for disposable state. `HECATE_SQLITE_PATH`
configures the shared SQLite client for local durable state, while
`HECATE_POSTGRES_URL` / `DATABASE_URL` configures the shared Postgres client for
hosted/cloud-runtime durable state.

The local app store follows the control-plane backend and namespace.
SQLite and Postgres keep encrypted accounts and grants in the
`connected_apps` table. In-memory records last for the process lifetime.

This selector covers Hecate-owned state. Portable Projects coordination is
owned by embedded Cairnline and stored in
`<HECATE_DATA_DIR>/cairnline/embedded/projects.db`; Hecate stores only runtime
overlays such as task/chat references and context snapshots in its configured
backend. Do not introduce a second Hecate Projects authority or dual-write
mirror.

The `projectruntime` store also owns the [teammate directory and roster
links](../runtime/runtime-api.md#teammates-and-project-rosters). One directory
entry can appear on many rosters. It can hold an optional Chat preset ID;
the Agent Preset store remains authoritative for its settings. Each roster
link stores the project and teammate
IDs, an opaque membership revision and an optional project role ID, not a copy of the role or its launch
defaults. Project deletion removes its links, not the shared identities.

For a native assignment, `projectworkapp` lists exact role matches and
revalidates the operator's selection at start. The API serializes named
launches against roster changes in this process. The Task payload holds the
launch name, teammate ID, role ID and revision. The assignment projection
reads that snapshot through its execution reference only if the Task matches
the project, work item and assignment. The origin gate checks the durable
membership again on subsequent admissions, including claimed queue jobs.

`projectapp.RosterDepartures` fences new attempts for one membership through
`taskruncoord`. The review uses only task/run IDs, titles and status. A
conditional roster write records the decision and reviewed task/run pairs
before any cancellation. A terminal hook and roster refresh can settle a
deferred removal under the project mutation gate without deleting a later
membership. Cancellation runs outside the roster lock. Only the operator can
retry a failed stop; the pending decision survives restart on durable backends.
Retries recheck ownership and drain even cancelled workers through the runner
to settle late approvals.

```mermaid
flowchart LR
    Role["Cairnline assignment role"] --> Review["Native launch review"]
    Roster["Hecate roster and revision"] --> Review
    Review -->|Optional selection| Task["Task with launch attribution"]
    Task --> Gate{"Unnamed, current member,<br/>or reviewed finishing run?"}
    Roster --> Gate
    Gate -->|Yes| Run["Normal run and policy checks"]
    Gate -->|No| Stop["Block new execution"]
    Roster --> Removal{"Remove member"}
    Removal -->|Idle| Removed["Remove this membership"]
    Removal -->|Finish| Wait["Await reviewed runs"]
    Removal -->|Stop| Cancel["Cancel reviewed runs and drain workers"]
    Wait -->|All terminal| Removed
    Cancel -->|Confirmed| Removed
```

Project facade mutations use a process-local, project-keyed fence in the API
composition layer. It does not persist coordination state or replace
Cairnline. Ordinary mutations are shared admissions. A Cairnline-authoritative
delete closes its key, waits for admitted mutations, and holds the closure
through Hecate-owned cleanup and a project-scoped rollback import; new
same-project mutations fail with a conflict while different projects remain
concurrent. A delete acquires the process-wide destructive-state closure before
closing its project key. A multi-project mutation declares its full scope up
front; the gate normalizes and sorts that set and admits every key atomically.
Nested calls reuse any subset of the context-carried lease, while incremental
expansion is rejected to avoid cross-project lock cycles. Pathless Project
Assistant draft/propose/apply routes derive the full typed action scope before
writing, add the existing project of a moved chat, and retain the lease through
proposal ledgers, compatibility mirrors, and the response decision. The first
typed action scope is validated and persisted as the proposal record's primary
project.
Project-scoped manual Task creation uses the same composition-layer fence: it
holds the project key across Cairnline-backed existence validation and durable
Hecate Task creation, so same-project deletion wins with a `409` instead of
leaving an execution row linked to deleted coordination intent. This is runtime
admission only; Cairnline remains the project authority.
The existing state, project, chat, and workspace gates are not a runtime-wide
reset protocol: task workers and reconcilers, retention, ACP callbacks, gateway
finalizers, and writer-capable Cairnline opens can all outlive an HTTP request
and repopulate state. The live
`POST /hecate/v1/system/reset-data` endpoint therefore returns `409 conflict`
before mutation. Enabling online reset requires one reversible top-level
quiescer with admission and generation fencing across all of those writers.
This is in-process coordination, not a replica-wide CAS guarantee. Terminal
and idle chat assignment reconciliation uses nonblocking admission because
project deletion may hold the key while it waits for that Chat Turn to clear; a
skipped best-effort projection is retried by later terminal or read
reconciliation.

The full storage reference lives in [`docs/operator/deployment.md`](../operator/deployment.md#storage-backend). Implementation notes worth pinning here:

- SQLite uses the pure-Go `modernc.org/sqlite` driver — no CGO, no native extensions.
- Postgres uses `pgx` through `database/sql`; shared SQL stores keep `?`
  placeholders and the storage layer rebinds them to `$N`.
- Browser installation choices use the configured control-plane backend, keyed
  by runtime host so one host does not inherit another host's executable path.
  Memory choices are process-lifetime; SQLite and Postgres choices survive
  restart. Browser working evidence is process-lifetime for every backend.
- Chat attachment bodies follow the chat backend and live in a separate
  session-scoped store; chat message rows persist metadata and digests only.
  Before serving, startup reconciliation resolves durable message-id claim
  fences and performs a metadata-only orphan-session sweep. Exact committed
  metadata links a claim, an absent row releases it, a deleted owner purges all
  bodies, and conflicting metadata remains fenced. This recovery assumes one
  Chat API writer; task queue leases do not make Chat writes active-active.
- Optional queued-message `client_request_id` values live in a session-scoped
  `chat_message_requests` ledger. The ledger stores a SHA-256 payload
  fingerprint rather than request bodies and commits its marker in the same
  transaction as the user transcript row before turn dispatch. Memory,
  SQLite, and Postgres share the same claim/replay/conflict contract; a bounded
  pending-owner lease permits safe runtime replacement without granting
  general active-active Chat mutation semantics. `chatapp` renews the pending
  lease throughout pre-commit admission work at one-third of its stale window
  or faster, then performs one final conditional renewal before the atomic
  commit. A renewal that no longer matches the pending owner token and payload
  fingerprint fails closed before provider, task, or ACP dispatch.
- Task Schedules and their occurrence ledger use the optional
  `taskstate.ScheduleStore` seam so narrow task-store test doubles do not grow
  scheduler methods. Memory, SQLite, and Postgres implement the same CRUD,
  due-list, atomic claim/advance, owner-fenced claim renewal, stale-reclaim,
  completion, and history
  contract. SQL uses a unique `(schedule_id, scheduled_for)` key; Task or
  Schedule deletion cascades its occurrences.
- The SQLite task queue uses `BEGIN IMMEDIATE` plus `UPDATE … RETURNING` for
  atomic claim under WAL. The Postgres queue uses `FOR UPDATE SKIP LOCKED`.
  Both are race-tested; the required disposable-Postgres CI job covers real
  dialect behavior. Run it locally with `just test-postgres` against a
  disposable database, as described in [development](development.md#postgres-storage-checks).

## Why two flows share one gateway

The shared deployment is deliberate. An operator who only needs LLM-gateway features still gets the task runtime endpoints (returning empty lists) without configuring anything; an operator who runs agent tasks shares the same observability and usage-event stream with the model traffic. There is no separate "task daemon" to deploy.
