# MCP integration

Hecate participates in MCP (Model Context Protocol) on both sides:

1. **Hecate as MCP server** — connect a local bot to one project's read-only guide, or give a trusted operator client access to tasks, approvals and observability.
2. **Hecate as MCP client** — `agent_loop` tasks can configure external MCP servers whose tools become callable to the LLM alongside Hecate's built-ins. Lets an agent use, say, the GitHub MCP server (to open PRs) or the filesystem MCP server (typed file access) without baking those into Hecate itself.

Both sides speak [MCP spec](https://modelcontextprotocol.io/) `2025-11-25`.

## Contents

- [Hecate as MCP server](#hecate-as-mcp-server) — expose Hecate to Claude Desktop / Grok Build / Zed
  - [Read-only bot guide](#read-only-bot-guide)
  - [Project worker](#project-worker)
  - [Operator tools](#operator-tools)
  - [Resources](#resources)
  - [Prompts](#prompts)
  - [Local scenarios and built-in presets](#local-scenarios-and-built-in-presets)
  - [Configure it](#configure-it)
  - [Verify it locally](#verify-it-locally)
  - [Behavior notes](#behavior-notes)
  - [Spec compliance](#spec-compliance)
- [Hecate as MCP client](#hecate-as-mcp-client) — call external MCP servers from `agent_loop` tasks
  - [Configuration](#configuration)
  - [Transports](#transports)
  - [Secrets in `env` and `headers`](#secrets-in-env-and-headers)
  - [Approval policy](#approval-policy)
  - [Tool namespacing](#tool-namespacing)
  - [Lifecycle and caching](#lifecycle-and-caching)
  - [Resource limits](#resource-limits)
  - [Shutdown](#shutdown)
  - [Error handling](#error-handling)
  - [End-to-end examples](#end-to-end-examples)
    - [Parallel web research](#parallel-web-research)

---

## Hecate as MCP server

Run Hecate first. A local MCP client can then start a second `hecate`
process over stdio. Choose the command according to what that client needs.

### Read-only bot guide

Use `hecate mcp bot` when a bot should answer questions such as “Do any
reviews need follow-up?” without seeing the underlying work.

1. In the web app, open **Projects**, select a project and copy the value
   of `project` from the URL. Replace `proj_example` below with that ID.
2. Preview what the bot will see. This reads the running project once,
   prints the guide and exits. It makes no model calls.

   ```sh
   hecate mcp bot --project proj_example --preview
   ```

3. In a trusted local MCP client, configure the same command without
   `--preview`. For clients that use an `mcpServers` map, add this entry.

   ```json
   {
     "mcpServers": {
       "hecate-project": {
         "command": "hecate",
         "args": ["mcp", "bot", "--project", "proj_example"]
       }
     }
   }
   ```

The client receives instructions generated from the registered tools during
[initialization](https://modelcontextprotocol.io/specification/2025-11-25/schema#initializeresult).
Clients that ignore instructions can still discover the tools with
`tools/list`. Both tools take `{}`. Neither accepts a project override.

| Tool                 | What the bot receives                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `get_started`        | The same guide as the preview, with the current counts, access limits, tool descriptions and a suggested next step. |
| `get_project_status` | The selected project ID, number of reviews needing follow-up and number of pending handoffs.                        |

Both results include the same three fields in `structuredContent` —
`project_id`, `review_follow_up_count` and `pending_handoff_count`.
The counts come from [project health](runtime-api.md#get-hecatev1projectsidhealth).
They describe review artifacts and handoffs. They do not measure outstanding
tool approvals. Project names, descriptions, attention items, files, messages,
credentials and raw gateway errors stay out of both results.

```mermaid
sequenceDiagram
    participant Client as Local bot client
    participant Bot as Hecate project bot
    participant Runtime as Local Hecate runtime
    Client->>Bot: Initialize
    Bot-->>Client: Guide to the registered read tools
    Client->>Bot: get_started or get_project_status
    Bot->>Runtime: Read health for the configured project
    alt Runtime accepts the request and project ID matches
        Bot-->>Client: Current counts and requested guidance
    else Access denied or project unavailable
        Bot-->>Client: Error without cached results
    end
```

**Connection boundary.** Bot mode uses a separate tool registry. It exposes
no operator tools, resources or prompts. It checks project health on every
call. Stop the process to disconnect, or restart with a different project ID
to switch projects. If the project is deleted or the runtime rejects its
credentials, the next call fails.

The default runtime is `http://127.0.0.1:8765`. For another port, set
`HECATE_BASE_URL` to an HTTP or HTTPS origin with a literal loopback IP.
Redirects and hostnames are rejected. If the runtime requires
`HECATE_RUNTIME_TOKEN`, supply it through the trusted local process environment.
That token grants runtime-wide access. Keep it out of prompts, shared client
configuration and remote services. The tool restriction applies only to
this stdio connection. A local host with access to the token can still call
the runtime directly. This command does not create a remote connector or
a per-bot credential.

### Project worker

Run a dedicated local stdio process to take one external assignment at a
time. Use the same loopback `HECATE_BASE_URL` and optional
`HECATE_RUNTIME_TOKEN` as the gateway. The host starts the process and keeps
these settings private.

```sh
hecate mcp worker --project proj_example --worker reviewer_1
```

This command requires embedded Cairnline assignment authority. The bot
command remains read-only. The worker bridge sends each request through the
local project mutation gate. It never opens the embedded SQLite file.
Use distinct stable worker IDs and grant clients access only to their own
stdio connection. Worker IDs and claim IDs do not authenticate a principal.
A client with the gateway token, local host access or unrestricted process
execution may have broader authority.

1. Call `assignments.claim_next` with `{}` or compatibility filters. An empty
   `structuredContent.items` means no work is available. Save the single
   result's `id` and `claim.id` as `assignment_id` and `claim_id`.
2. Read `assignments.context` with those two IDs. Use `assignments.renew_claim`
   before expiry, or `assignments.release` if the work cannot start.
3. Send both IDs and `status: "running"` to `assignments.update_status`.
   The pre-start lease ends and the generation continues to fence writes.
4. Send both IDs, `work_item_id`, `title` and `body` to `evidence.record`.
   The gateway records worker evidence as `agent_reported`. Use
   `awaiting_review` for a review pause and `assignments.complete` for
   the final outcome.
5. The operator checks evidence and closes the work item separately.
   A stale worker must stop on conflict. Never automatically recover a claim
   or retry a lost reservation by launching another execution.

The restricted catalog also offers `assignments.next`, `assignments.claim`
and `assignments.prepare`. Omit `project_id` and `claimed_by`. The host fixes
both outside tool arguments. No general resource reader, destructive tools,
project mutations, approvals or memory decisions are exposed to the worker.

### Operator tools

`hecate mcp serve` exposes four reads and three writes. Use it only with
trusted operator clients. If your gateway requires `HECATE_RUNTIME_TOKEN`,
set it in the server process environment.

| Tool                       | Kind                            | Description                                                                                                                             |
| -------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `list_tasks`               | read                            | Recent agent tasks: id, title, status, execution kind, step count                                                                       |
| `get_task_status`          | read                            | Detailed status of one task by id, including its latest run                                                                             |
| `summarize_recent_traffic` | read                            | Aggregated request stats: by-provider breakdown, error rate, avg latency                                                                |
| `search_traces`            | read                            | Search recent trace summaries by text, or fetch one exact trace by `request_id` with span/event details                                 |
| `create_task`              | write                           | Create a not-started `agent_loop` Task with optional title / working_directory / model / provider / budget. It creates no Run           |
| `resolve_approval`         | write (destructive)             | Approve or reject a pending approval gate (pre-execution or mid-loop). Approve resumes; reject cancels the run with `approval rejected` |
| `cancel_run`               | write (destructive, idempotent) | Cancel an in-flight task run. Cooperative — the worker stops at the next safe checkpoint                                                |

Together the write tools turn the MCP surface into an operator-grade control plane: list tasks → see approvals → approve/reject → create new tasks → cancel runaway runs without leaving the editor.

### Resources

Hecate also exposes read-only MCP resources for clients that support attaching
server-provided context directly to a prompt:

| Resource / template            | MIME type          | Description                                                                                              |
| ------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------- |
| `hecate://tasks/recent`        | `application/json` | Recent task records, capped at 30, with status, execution kind, latest-Run step count, and latest Run id |
| `hecate://tasks/{task_id}`     | `application/json` | Detailed status for one task by id                                                                       |
| `hecate://traces/recent`       | `application/json` | Recent trace summaries, capped at 100, with status, latency, trace id, and route metadata                |
| `hecate://traces/{request_id}` | `application/json` | Detailed trace spans and route metadata for one gateway request id                                       |

The two exact `recent` resources are returned from `resources/list`; the
parameterized task and trace forms are advertised via
`resources/templates/list`. `resources/read` returns the same Hecate-native
`{data: ...}` envelope shape operators see over HTTP, formatted as JSON text.

### Prompts

MCP clients that render server prompts as slash commands can use these
workflow templates:

| Prompt              | Arguments                                | Description                                                              |
| ------------------- | ---------------------------------------- | ------------------------------------------------------------------------ |
| `create_agent_task` | `prompt` (required), `working_directory` | Guides the client to create a not-started `agent_loop` Task              |
| `investigate_task`  | `task_id` (required)                     | Inspect one task and summarize state, latest run, approvals, or failures |
| `investigate_trace` | `request_id` (required)                  | Inspect one trace and explain routing, latency, status, and span clues   |
| `operator_briefing` | none                                     | Produce a short handoff from recent tasks and recent traffic             |

Streamable HTTP transport for the server side is tracked on the roadmap. The client-side direction — Hecate consuming external MCP servers — is shipped; see ["Hecate as MCP client"](#hecate-as-mcp-client) below.

### Local scenarios and built-in presets

The MCP server is a local operator surface. It is useful when an MCP-aware
assistant should see or control Hecate without bypassing Hecate's own runtime,
approval, and audit model.

Hecate should ship a small set of built-in local MCP toolset presets as agent
preset support matures. These presets are templates for which Hecate tools are
exposed through the MCP server; after a preset is applied, the resolved Agent
Preset configuration should be persisted like any other preset setting.

| Preset          | Scenario                                | Tool exposure                                                                                                                  | Security posture                                                                                    |
| --------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `readonly`      | Let an editor assistant inspect Hecate. | Read-only task status, traffic summary, system health, recent errors, and workspace/Git context.                               | Safe default. No state-changing tools.                                                              |
| `operator`      | Run Hecate from an editor.              | Current control-plane surface: list/get tasks, search traces, summarize traffic, create tasks, resolve approvals, cancel runs. | Local stdio only. Writes and destructive tools rely on MCP annotations and Hecate approval gates.   |
| `observability` | Investigate runtime behavior.           | Traffic, traces, recent errors, provider health, queue depth, and per-run diagnostics.                                         | Read-heavy. Trace bodies and request metadata must follow Hecate's redaction settings.              |
| `security`      | Review local safety posture.            | Security warnings, grants, credential/config health, bootstrap-key health, bind-address checks, revoke grants.                 | Read-heavy with narrowly guarded writes. Revocation is destructive and should require confirmation. |
| `support`       | Prepare a bug report or support bundle. | Version info, redacted config summary, recent errors, adapter/provider probes, redacted support bundle.                        | Must redact secrets and sensitive request bodies before returning or writing bundle contents.       |

The `hecate mcp serve` command behaves closest to `operator`: all seven initial tools are
registered, with MCP annotations distinguishing read-only, write, destructive,
and idempotent operations. Preset-scoped tool selection is roadmap work.

Remote or Streamable HTTP MCP server mode should wait for authentication,
client identity, per-client capability scoping, and audit events. Until then,
the intended deployment model is local stdio inside the operator boundary.

#### Behavioral hints

Each tool declares MCP `annotations` so clients know whether to auto-approve invocations:

- Reads have `readOnlyHint: true` — auto-approve safe.
- `create_task` has no destructive hint (creating new state ≠ destroying existing).
- `resolve_approval` has `destructiveHint: true` — irreversible decision, expect the client to prompt.
- `cancel_run` has `destructiveHint: true, idempotentHint: true` — destructive but safe to retry.

### Configure it

The following examples configure **operator access**, including approval decisions. For read-only project counts, use the [bot guide](#read-only-bot-guide).

| Variable          | Default                 | Notes                             |
| ----------------- | ----------------------- | --------------------------------- |
| `HECATE_BASE_URL` | `http://127.0.0.1:8765` | URL of the running Hecate gateway |

#### Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or the Windows / Linux equivalent:

```json
{
  "mcpServers": {
    "hecate": {
      "command": "hecate",
      "args": ["mcp", "serve"],
      "env": {
        "HECATE_BASE_URL": "http://127.0.0.1:8765"
      }
    }
  }
}
```

Restart Claude Desktop. The connector should appear in the tools menu; mention `@hecate` in a conversation to invoke a tool.

#### Grok Build / Zed / other MCP clients

[Grok Build](https://docs.grok.com/build/agents-window/mcp) still reads `~/.cursor/mcp.json`. That file and Zed's MCP settings both accept the `command` / `args` / `env` format above.

### Verify it locally

A quick smoke test without an MCP client:

```bash
printf '%s\n%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","clientInfo":{"name":"smoke","version":"0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | hecate mcp serve
```

Expected output: two JSON-RPC responses on stdout (initialize result + tools list). The startup line `hecate mcp serve: started on stdio, talking to ...` goes to stderr, which the protocol channel ignores.

### Behavior notes

- **Tool errors are not protocol errors.** When the upstream gateway is unreachable or returns a 5xx, the tool's `CallToolResult` carries `isError: true` with the error text in the content block. The MCP envelope itself stays a successful JSON-RPC response — that's what the spec requires, and it's also what clients render meaningfully.
- **Pure-Go hecate subcommand.** The MCP server has no extra dependencies; it runs from the hecate binary you already have, dispatched by the first arg.

### Spec compliance

- **Protocol version**: `2025-11-25` (current MCP revision). We track the breaking-change-free surface and adopt the additive bits that improve client UX (`title`, `annotations`, server `description`, input-validation-as-tool-error). Negotiation downgrades to whatever the client speaks.
- **Transport**: stdio with newline-delimited JSON-RPC 2.0 messages. Streamable HTTP is on the roadmap.
- The operator server declares `tools`, `resources` and `prompts`. The project bot declares only `tools`.

---

## Hecate as MCP client

> The other half of the MCP integration: external MCP servers as tool sources for `agent_loop` tasks. The section above (Hecate as MCP server) is independent — read either standalone.

An `agent_loop` task configures one or more external MCP servers, the agent loop brings them up at run start, and their tools become callable by the LLM alongside Hecate's built-ins (`shell_exec`, `git_exec`, `file_write`, `file_edit`, `read_file`, `list_dir`, `http_request`, and optional `web_search`). A Work-policy-backed native Task whose launch snapshot has `agent_preset_tools_enabled=false` is the master exception: a standalone create rejects `mcp_servers`, and the runtime starts no MCP host, sends an empty tool catalog, and rejects unexpected namespaced calls before contacting a server. Existing project-assignment Tasks with a frozen tools-off snapshot retain the same runtime denial.

A server vending tool `read_file` under the operator-chosen alias `filesystem` shows up to the LLM as `mcp__filesystem__read_file`. The double-underscore is the namespace separator; the LLM picks the namespaced name and Hecate routes the call back to the right upstream.

### Configuration

External servers live on the task's `mcp_servers` field at create time:

```json
POST /hecate/v1/tasks
{
  "execution_kind": "agent_loop",
  "prompt": "Read README.md and summarize.",
  "mcp_servers": [
    {
      "name": "fs",
      "command": "bunx",
      "args": ["--bun", "@modelcontextprotocol/server-filesystem", "/workspace"],
      "approval_policy": "auto"
    }
  ]
}
```

`name` is the operator-chosen alias used to namespace the server's tools. When task tool policy allows tools, each server entry produces one MCP client and the agent loop hands the LLM a merged catalog (built-ins + every server's tools) on every model call. When tools are disabled, no client starts and the catalog is empty.

The same shape is reachable from the UI under "New task → Agent loop → MCP SERVERS → Add MCP server".

### Transports

Each entry uses **exactly one** transport. The gateway rejects configs that set both or neither.

| Transport | Required  | Optional      |
| --------- | --------- | ------------- |
| **stdio** | `command` | `args`, `env` |
| **HTTP**  | `url`     | `headers`     |

**stdio** — for local servers (`npx`, `bunx`, `uvx`, a binary on PATH):

```json
{
  "name": "fs",
  "command": "bunx",
  "args": ["--bun", "@modelcontextprotocol/server-filesystem", "/workspace"]
}
```

**HTTP** — for remote / cloud MCP servers, using the [Streamable HTTP](https://spec.modelcontextprotocol.io/specification/basic/transports/) protocol. Hecate handles both `application/json` (single response) and `text/event-stream` (SSE, multi-frame) responses, and threads the `Mcp-Session-Id` header across requests.

```json
{
  "name": "github",
  "url": "https://api.example.com/mcp",
  "headers": { "Authorization": "Bearer $GITHUB_TOKEN" }
}
```

### Secrets in `env` and `headers`

Values in `env` (stdio) and `headers` (HTTP) are stored in one of three forms. Same rules apply to both:

| Form                  | Example            | Behavior                                                                                                                                                   |
| --------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Process-env reference | `$GITHUB_TOKEN`    | Resolved from Hecate's process environment at subprocess spawn time. The reference is what's stored on the task; the token itself never hits the database. |
| Encrypted literal     | `enc:<base64>`     | AES-GCM encrypted with the startup-resolved control-plane key. Decrypted at spawn time.                                                                    |
| Bare literal          | `secret-token-xyz` | Stored as-is. Acceptable for non-secret values.                                                                                                            |

Behavior of the API layer:

- **On create**: any value that is NOT a `$VAR_NAME` reference and NOT already `enc:<base64>` gets auto-encrypted to `enc:...` if a settings encryption key is configured, or stored bare if not.
- **On render** (`GET /hecate/v1/tasks/...`): `$VAR_NAME` values come back verbatim; everything else (encrypted ciphertext, bare literals) is replaced with `[redacted]`. Stored secrets cannot leak through the task API.

The control-plane key comes from `HECATE_CONTROL_PLANE_SECRET_KEY` when set,
or from the bootstrap key file otherwise. See
[`security.md`](../operator/security.md#bootstrap-key-today) for the local storage model.

If a value arrives as `enc:...` and no settings encryption key is configured, the run fails fast at spawn time with a clear error rather than forwarding ciphertext to the subprocess.

Stdio MCP subprocesses inherit only runtime essentials from the Hecate process
environment (`PATH`, home/temp/locale/user variables, Windows app-data paths,
custom CA bundle paths, and common toolchain shims). Provider keys, Hecate
bootstrap/control-plane secrets, telemetry headers, proxy variables, and other
gateway-scoped secrets are not inherited implicitly. Put any server-specific
credential or proxy setting in that server's `env` map as a `$VAR_NAME`
reference or encrypted literal so the boundary is explicit.

### MCP Apps extension

When Hecate connects to an external MCP server, its initialize request advertises
the MCP Apps extension:

```json
{
  "capabilities": {
    "extensions": {
      "io.modelcontextprotocol/ui": {
        "mimeTypes": ["text/html;profile=mcp-app"]
      }
    }
  }
}
```

That lets servers expose tools with `_meta.ui.resourceUri` links to `ui://`
resources and `_meta.ui.visibility` declarations. `ui://` is the MCP Apps
resource URI scheme: it is not fetched by the browser or the model directly.
Hecate resolves it through MCP `resources/read`, captures the returned
`text/html;profile=mcp-app` resource, and then renders that HTML inside the
local chat host. Hecate preserves the raw `_meta` object, `structuredContent`,
tool-result `_meta`, resource descriptor `_meta`, and resource-content `_meta`
in its MCP client layer. The dry-run probe returns the raw `_meta` plus
`ui_resource_uri`, `ui_visibility`, and `model_visible` so operators can inspect
MCP Apps-aware servers before using them in a task.

Agent-loop model exposure follows the MCP Apps visibility rule:

- Missing visibility defaults to model-visible.
- Tools whose `_meta.ui.visibility` omits `"model"` stay visible in probe output
  but are hidden from the LLM tool catalog and cannot be dispatched by the
  agent loop.
- The deprecated flat `_meta["ui/resourceUri"]` field is still recognized when
  deriving `ui_resource_uri`.

When an agent-loop tool call uses a model-visible MCP Apps tool, Hecate calls
`resources/read` for the tool's `ui_resource_uri`, stores the returned HTML
resource on the tool activity, and renders it inline in Hecate Chat as a
sandboxed iframe. The chat host injects a restrictive CSP from
`resource._meta.ui.csp`, performs the Apps JSON-RPC initialization handshake,
and sends the captured tool arguments plus `CallToolResult` via
`ui/notifications/tool-input` and `ui/notifications/tool-result`.

The saved activity retains the server's original tool name and
`tool_input_schema`. Chat sends the descriptor in `hostContext.toolInfo`
only when the saved schema describes an object. Older messages omit
`toolInfo` entirely. On capture failure or a ten-second initialization
timeout, Chat shows the tool's saved text when available.

The first renderer is intentionally read-mostly: apps can `ping`, read the
embedded resource, report their preferred size, and receive the initial
tool-input/tool-result payloads. Follow-up `tools/call` requests from historical
chat views are rejected with a clear unsupported error because the per-run MCP
server connection may already be closed by the time an operator reopens the
transcript.

#### Try the local app demo in Chat

The repo includes a dependency-free stdio MCP Apps server at
`examples/mcp-weather-app-server.mjs`. It exposes one `show_weather` tool with
`_meta.ui.resourceUri = "ui://demo/weather"` and returns a tiny
`text/html;profile=mcp-app` weather dashboard resource.

The Chat composer does not yet have MCP server rows, so send a Hecate Chat turn
through the API. Replace `SESSION_ID` with a Hecate Chat session ID, and add
`X-Hecate-Runtime-Token` if your local runtime requires it:

```bash
curl -sS \
  -H 'content-type: application/json' \
  -X POST http://127.0.0.1:8765/hecate/v1/chat/sessions/SESSION_ID/messages \
  -d '{
    "execution_mode": "hecate_task",
    "tools_enabled": true,
    "workspace": "/absolute/path/to/a/workspace",
    "provider": "openai",
    "model": "gpt-4o-mini",
    "content": "Call mcp__weather__show_weather with location Barcelona, then show the result.",
    "mcp_servers": [
      {
        "name": "weather",
        "command": "node",
        "args": ["/absolute/path/to/hecate/examples/mcp-weather-app-server.mjs"]
      }
    ]
  }'
```

When the model calls the tool, the Chat transcript should show the weather app
frame directly in the assistant message body. The compact activity row below it
is still useful audit metadata (`completed · 1 tool`), but the app itself should
not require expanding a disclosure.

#### Test MCP Apps support

To replay a real Project Status result across both checkouts, start from
their common parent with Go, Bun, the UI dependencies and Playwright's
Chromium installed. The SDK creates a disposable in-memory project. The
test reopens the chat with and without the stored input schema.

```sh
replay="$(mktemp -d)"
(cd cairnline && make views && go build -o "$replay/cairnline" ./cmd/cairnline &&
  bun internal/app/views/verify/stdio.ts "$replay/cairnline" "$replay/result.json")
(cd hecate/ui && CAIRNLINE_APP_FIXTURE="$replay/result.json" bun run test:e2e chat-browser-results.spec.ts -g Cairnline)
```

Useful focused checks while developing MCP Apps support:

```bash
go test ./internal/mcp/... ./internal/orchestrator ./internal/api ./internal/taskapp
cd ui && bun run test -- src/features/transcript/TranscriptMessageRow.test.tsx
```

The Go tests cover initialize capabilities, tool `_meta` passthrough,
`structuredContent`, `resources/read`, visibility filtering, app-resource
capture on tool calls, registry discovery, and chat activity projection. The UI
test pins inline rendering, sandbox attributes, the Apps JSON-RPC host bridge,
tool-input/tool-result delivery, iframe resizing, CSP source filtering, and the
no-empty-iframe error fallback.

### Approval policy

`approval_policy` defines the server-local baseline for how tool calls dispatch.
It is per-server, not per-tool.

| Value                        | Server-local behavior                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto` (default — omittable) | Adds no server approval gate, so an otherwise-permitted call dispatches immediately.                                                                                                                                                                                                                                                                                        |
| `require_approval`           | Adds approval to every otherwise-permitted call to this server. The run goes to `awaiting_approval` with a pending approval record; the operator approves or rejects via `POST /hecate/v1/tasks/{id}/approvals/{approval_id}/resolve`; the same run resumes from the saved conversation and dispatches the previously pending call unless a stricter policy now refuses it. |
| `block`                      | Never dispatch. The agent loop returns a tool error to the LLM ("blocked by policy") so the model picks a different path on the next model call. Distinct from `require_approval` — block is a hard refusal, not a pause. The run does NOT go to `awaiting_approval`.                                                                                                       |

The pause-and-resume machinery is the same the gateway already uses for built-in `shell_exec` gating; MCP gating reuses it without changing the runner or resume path.

These values are server-local baselines. A Work-policy-backed native Task can
also carry a frozen, additive Agent Preset approval layer: preset `require`
gates an otherwise-`auto` MCP call, while preset `block` denies a call whose
server uses `require_approval`. Preset `inherit` and `allow` add no gate and do
not weaken the server policy; server `block` always remains a hard refusal.
Tools-on Hecate Chat backing Tasks use this layer when their Chat-safe Work
policy snapshot carries an explicit approval posture. External Agents, QA,
legacy Chat snapshots without that field, and non-preset Tasks remain outside
it. See [Work policy
endpoints](runtime-api.md#work-policy-endpoints) for the complete composition
and compatibility contract.

Per-tool granularity (e.g. allow read tools on a server while gating write tools) is on the roadmap; for now, gate the whole server or split your task across multiple server entries with different policies.

### Tool namespacing

A server named `github` vending `create_pr` surfaces as `mcp__github__create_pr` in the tool catalog. The split is `mcp__<server>__<tool>`. Tool names that themselves contain `__` round-trip correctly: `mcp__weird__double__under` parses as server=`weird`, tool=`double__under` — only the FIRST `__` after the server segment is treated as the separator.

### Lifecycle and caching

Hecate maintains a shared client cache so multiple tasks targeting the same upstream pay the spawn cost once.

- **Cache key**: SHA-256 over the resolved transport fields (`Command`+`Args`+`Env` for stdio, `URL`+`Headers` for HTTP) AFTER secret resolution. The operator-chosen `name` is intentionally NOT in the key — two tasks aliasing the same upstream as `fs` and `filesystem` share one subprocess.
- **Idle TTL**: 5 minutes. Entries with refcount=0 evict after this; in-use entries are never evicted regardless of age.
- **Reaper interval**: 30 seconds.
- **Reactive eviction**: a transport-closed error from a tool call drops the entry so the next task respawns, instead of being handed back the same dead client.
- **Proactive health check**: a background loop pings each idle cached client every `HECATE_TASK_MCP_CLIENT_CACHE_PING_INTERVAL` (default 60s, `0` disables). Failure or `HECATE_TASK_MCP_CLIENT_CACHE_PING_TIMEOUT` (default 5s) deadline-exceeded evicts the entry. Catches wedged subprocesses (event-loop deadlock, tight CPU loop) before the next real tool call hits the wall — reactive eviction only fires AFTER a call has already failed. In-use entries are never pinged (the active call's response would race with the ping reply on the same channel).
- **Max-entries soft cap**: 256 by default (`HECATE_TASK_MCP_CLIENT_CACHE_MAX_ENTRIES`). On a fresh insert that would push the cache over the cap, the least-recently-used IDLE entry is evicted first. If every entry is in-use, the over-cap insert is allowed (rejecting an Acquire would break a legitimate run; TTL eviction catches up once anything goes idle). Set to `0` to disable the cap.
- **Live snapshot**: `GET /hecate/v1/system/mcp/cache` returns the current `{entries, in_use, idle}` plus a `configured` boolean (false on deploys without a cache). Surfaced on the observability view alongside queue depth and worker count.
- **HTTP-transport seam**: every HTTP MCP client the cache spawns shares one `*http.Client`. Default-constructed (5-minute timeout, Go's `http.DefaultTransport`) but overridable in code via `SharedClientCacheOptions.HTTPClient` for deploys that need a corporate proxy, mTLS, alternate `DialContext`, or different timeouts. Stdio servers ignore this; uncached pools (built via `NewPool` rather than `NewPoolWithCache`) keep the prior per-transport default.
- **Dry-run probe**: `POST /hecate/v1/mcp/probe` brings a single MCP server up exactly the way a task would, calls `tools/list`, and returns the catalog without touching the cache. Lets operators confirm a config (and discover what tools an upstream vends) before committing it to a task. See [`runtime-api.md`](runtime-api.md#runtime-backend-and-queue-configuration) for the request/response shape.

### Registry discovery

`GET /hecate/v1/mcp/registry/servers` queries the read-only MCP Registry REST API. It defaults to `https://registry.modelcontextprotocol.io` and forwards the registry's list/search filters: `search`, `cursor`, `limit`, `updated_since`, `version`, and `include_deleted`. `registry_url` can point at a private registry, but the endpoint is local-only: non-loopback sockets and forwarded-client headers are rejected before Hecate performs any outbound fetch.

The response keeps registry server metadata intact (`server`, `_meta`) and adds Hecate-specific `install_hints`. A `streamable-http` remote with a URL gets a ready-to-probe `hecate_config` containing `name`, `url`, and header placeholders such as `$MCP_AUTHORIZATION`. Package entries and legacy `sse` remotes remain visible for discovery, but Hecate does not treat them as one-click runnable configs. Operators still review the selected config and can use `POST /hecate/v1/mcp/probe` to inspect the actual tool catalog before adding it to a task.

Registry discovery is API-only for the initial MCP Apps PR. The UI follow-up
should present registry search results, install hints, required secret
placeholders, and a probe-before-use review step together instead of silently
adding servers to Chat.

### Resource limits

| Knob                                       | Default | What it does                                                                                                                                                                                                                    |
| ------------------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HECATE_TASK_MAX_MCP_SERVERS_PER_TASK`     | `16`    | Per-task cap on `mcp_servers` entries. The gateway rejects creates that exceed this with a 400 — protects the worker from a single misconfigured task spawning hundreds of subprocesses before failing. `0` disables the check. |
| `HECATE_TASK_MCP_CLIENT_CACHE_MAX_ENTRIES` | `256`   | Gateway-wide soft cap on cached MCP clients. See "Lifecycle and caching" above for the LRU-idle eviction contract. `0` disables.                                                                                                |

### Shutdown

On `SIGTERM`/`SIGINT` the gateway runs a 10-second graceful shutdown:

1. The task runner, External Agent session manager, and operator-terminal owner begin draining concurrently so each receives the full shared deadline. The runner cancels every in-flight agent loop; each loop's `defer host.Close()` releases its cached clients back to the cache.
2. After the runner returns, the cache closes every cached `Client`, which tears down stdio subprocesses (cooperative on EOF) and HTTP connections.
3. The HTTP server drains pending requests and exits.

Order still matters between the runner and cache and is enforced by the handler: closing the cache before the runner drained would yank live subprocesses out from under in-flight runs. The other process owners do not depend on that cache and therefore start their cleanup without waiting for the runner.

### Error handling

| Failure                                                         | What you see                                                                                                                                                                           |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subprocess can't spawn (`npx not found`, exec error)            | Run fails at start. `last_error` carries the spawn diagnostic.                                                                                                                         |
| `initialize` handshake fails                                    | Run fails at start. For stdio servers, the error message includes the captured stderr — usually pinpoints missing deps, bad args, or auth failures the upstream prints before exiting. |
| Tool call returns `isError: true`                               | The agent loop forwards the upstream's error text as a tool message with `is_error: true`. The LLM gets a chance to retry or pick a different tool; the run does NOT fail.             |
| Transport closed mid-run (subprocess died, HTTP server hung up) | The cache evicts the entry; the call returns a transport error to the loop, which surfaces it as a tool error before the next model call. The next task respawns.                      |
| `enc:` value cannot be decrypted with the startup-resolved key  | Run fails fast at spawn time with a clear error.                                                                                                                                       |

Bring-up (initialize + tools/list) gets one bounded retry with a 500ms backoff, rebuilding the transport from scratch between attempts. Absorbs ordinary flakiness — slow-booting subprocess, brief network blip, transient 5xx — without hiding real failures: a permanent broken config (missing binary, bad args, auth rejected) fails twice and surfaces the same diagnostic, just delayed by ~500ms. Cancellation aborts the retry promptly rather than waiting out the backoff, so runner shutdown stays responsive.

### End-to-end examples

**Filesystem server, no gating** — the simplest config:

```json
{
  "execution_kind": "agent_loop",
  "prompt": "Read README.md and summarize.",
  "mcp_servers": [
    {
      "name": "fs",
      "command": "bunx",
      "args": ["--bun", "@modelcontextprotocol/server-filesystem", "/workspace"]
    }
  ]
}
```

**HTTP server with bearer token, gated** — the operator approves every call:

```json
{
  "execution_kind": "agent_loop",
  "prompt": "Open a PR for branch feat/x.",
  "mcp_servers": [
    {
      "name": "github",
      "url": "https://api.example.com/mcp",
      "headers": { "Authorization": "Bearer $GITHUB_TOKEN" },
      "approval_policy": "require_approval"
    }
  ]
}
```

The `$GITHUB_TOKEN` reference resolves from Hecate's process environment at spawn time; set it in your deployment's secret manager. `require_approval` ensures the operator sees and OKs every PR-create call before it lands.

**Two servers, mixed gating** — auto-allow the read-only filesystem, gate the destructive github surface:

```json
{
  "execution_kind": "agent_loop",
  "prompt": "Read CHANGELOG.md, then open a PR if today's section is empty.",
  "mcp_servers": [
    {
      "name": "fs",
      "command": "bunx",
      "args": ["--bun", "@modelcontextprotocol/server-filesystem", "/workspace"]
    },
    {
      "name": "github",
      "url": "https://api.example.com/mcp",
      "headers": { "Authorization": "Bearer $GITHUB_TOKEN" },
      "approval_policy": "require_approval"
    }
  ]
}
```

#### Parallel web research

[Parallel MCP](https://docs.parallel.ai/integrations/mcp/quickstart)
adds web search and page fetching without a Parallel account or API key.
Anonymous searches use Fast mode. This is an optional external MCP server;
it does not replace Hecate's configured native `web_search` provider.
The example uses Parallel's current endpoint; its older standalone Search MCP
endpoint remains available for existing integrations.

With your local Hecate runtime running, probe the server before adding it to a
task. Add `X-Hecate-Runtime-Token` if your runtime requires it:

```bash
curl -fsS http://127.0.0.1:8765/hecate/v1/mcp/probe \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "parallel",
    "url": "https://mcp.parallel.ai/mcp",
    "headers": { "User-Agent": "Hecate" }
  }'
```

The response's `data.tools` should include `web_search` and `web_fetch` with
their input schemas. The probe discovers tools without creating a task or
running a search.

Merge these fields into your usual `POST /hecate/v1/tasks` request, keeping
your workspace and tools-capable provider/model selections:

```json
{
  "execution_kind": "agent_loop",
  "prompt": "Use mcp__parallel__web_search to find the current MCP Streamable HTTP transport specification. Use mcp__parallel__web_fetch to read the relevant official page, then summarize the requirements with source URLs.",
  "mcp_servers": [
    {
      "name": "parallel",
      "url": "https://mcp.parallel.ai/mcp",
      "headers": { "User-Agent": "Hecate" },
      "approval_policy": "require_approval"
    }
  ]
}
```

Keep any other servers you need in `mcp_servers`. Start the created task with
`POST /hecate/v1/tasks/{id}/start` and resolve pending approvals in Task Detail.
The server's tools appear as `mcp__parallel__web_search` and
`mcp__parallel__web_fetch`; `require_approval` asks before each tool call.
Tools must be enabled for the task, and stricter runtime or preset policy still
applies. Queries and requested URLs are sent to Parallel. Anonymous access is
rate limited; see the linked Parallel setup guide for authenticated access with
higher limits and the additional `web_research` tool. Authenticated calls are
billed to the configured Parallel account.
