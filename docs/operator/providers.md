# Providers

Hecate uses a vendor-neutral provider layer at the runtime boundary. It treats OpenAI-compatible upstreams and the Anthropic Messages API as first-class paths — every other supported model lives behind one of those two protocols.

> Contributing here? Start at [`AGENTS.md`](../../AGENTS.md) for the codebase map and runtime invariants; provider-package depth (the seven-step "add a wire field" chain, the api↔providers parallel-struct rule, capability cache seeding, streaming gotchas) lives in [`docs-ai/skills/providers/SKILL.md`](../../docs-ai/skills/providers/SKILL.md).

![Connections view — configured providers, readiness, models and actions](../screenshots/connections.png)

## Contents

- [Providers vs. clients](#providers-vs-clients)
- [Adding a provider](#adding-a-provider)
- [Verify model tool support](#verify-model-tool-support)
- [Built-in presets](#built-in-presets)
- [Env-configured providers](#env-configured-providers)
- [Anthropic prompt caching](#anthropic-prompt-caching)
- [Settings API](#settings-api)
- [Health and circuit breaking](#health-and-circuit-breaking)

## Providers vs. clients

- **Clients** call Hecate. Codex, Claude Code, OpenAI SDKs, Anthropic SDKs, curl scripts, and internal tools are supported as long as they speak Hecate's OpenAI-compatible or Anthropic-compatible gateway endpoints.
- **Model providers** serve the models Hecate calls. For Hecate’s built-in assistant or project teammates, add a provider in **Connections** and choose a model with tool support.
- **[Coding agents](../runtime/external-agents.md#quick-start-from-the-operator-ui)** use their own credentials. You can start one without adding a model provider. In **Connections → Coding agents**, review the executable path and fingerprint before you approve an app. Then choose the agent and a folder in **Teammates**.

Hecate discovers installed agents without running them. Once it finds a local
app, expand **Other supported agents** for installation help with missing
apps. Use **Refresh** after installing one. Expand **Technical details** for
versions, ACP capabilities and results from previous checks. Opening these
details never runs the app. **Check** is optional and may run the approved
app in a temporary session without sending a prompt.

## Adding a provider

On a fresh install, **Connections** can show coding agents before you've
added a model provider.

![Empty Connections view — Add provider CTA](../screenshots/connections-empty.png)

Click **Add provider** to open the modal:

![Add provider modal — Local preset catalog with detected runtime status](../screenshots/connections-add-provider.png)

1. Pick **Cloud** or **Local** at the top.
2. Select a preset or **Custom** for an OpenAI-compatible endpoint. The Cloud
   tab shows OpenAI, Anthropic, Google Gemini, xAI, DeepSeek and Mistral
   first. Hecate recognizes tool support for specific model families from
   these providers. Look for Groq in **Inference platforms** and OpenRouter in
   **Gateways**. Expand **More model providers**, **Inference platforms** or
   **Gateways**, or search all groups by provider or model family (for example
   Claude, Kimi, GLM or Qwen). This order has no effect on routing.
3. Fill in the form:
   - **Name** is locked to the preset name; Custom lets you choose.
   - **Endpoint URL** is shown for local and custom providers and for Alibaba Cloud, which requires your workspace endpoint.
   - **API Key** is required for new cloud connections, including custom cloud endpoints. Hecate stores the key encrypted at rest with `HECATE_CONTROL_PLANE_SECRET_KEY`. Local connections need no key.
4. Click **Add provider**.

The Local tab starts with Ollama and LM Studio when available. They can
report tool support through their native model metadata. Check the specific
model before choosing it for a teammate. All advertised local presets remain
visible, and discovery never changes their order.

The Local tab also runs a lightweight discovery check before you choose a
preset. Hecate checks whether the expected command is on `PATH` (`ollama`,
`lms`, `llama-server`, `local-ai` / `localai`) and probes each unique local
HTTP endpoint once. The preset cards then show:

- **Running** — the local HTTP API responded; model count is shown when the
  provider returned one.
- **Installed** — the command is available, but the HTTP server is not running
  yet.
- **Not detected** — no command on `PATH` and no response from the default
  endpoint.

`llamacpp` and `localai` share `127.0.0.1:8080` by default, so Hecate sends one
HTTP request and shows **Responding** for both cards when it succeeds. This
doesn't establish which server owns the port. The signal is advisory:
adding the provider still uses the configured endpoint URL, and routing health
continues to come from the normal `/hecate/v1/providers/status` probes.

After adding a provider, check **Readiness** and open its row to inspect
**Models**, credentials and diagnostics. Look for **Tool support available**
or **Tool support verified** on a model from a ready provider. In
**Teammates**, select that provider and model to start a conversation.

![Connections view populated with three providers](../screenshots/connections.png)

### Multiple instances

Give connections to different servers a label when you add them. For example,
two Ollama endpoints labelled Dev and Prod get separate IDs, `ollama-dev` and
`ollama-prod`. Each has its own models, readiness and routing, even if both
servers offer the same model. This also applies to custom endpoints. Editing
a label later does not change the ID. With **Any provider**, a shared model
appears once for automatic routing; select a provider to pin its endpoint.
Adding a second connection with the same explicit endpoint returns HTTP 409.

Use the ID shown in `/v1/models` → `metadata.provider` to pin a route. An exact
connection wins over a preset alias. A unique alias still works; an ambiguous
one asks you to choose a connection instead of guessing. If upgrading with a
provider allowlist, include the individual connection IDs. A deny on a preset
such as `ollama` still covers its named connections.

### Editing a provider

Click any row in the providers table to open the edit modal:

- **Cloud / custom-cloud** — rotate the saved key or clear it. A saved key
  cannot move to another endpoint: add a new connection with its own key.
- **Local / custom-local** — change the endpoint URL. Save URL is disabled when the new value matches the current one.

The edit modal also shows live runtime status: health, route readiness, model count, last check time, and a collapsible diagnostics section with the last error, error class, latency, and totals.

## Verify model tool support

Some local and custom providers can report that a model exists without saying
whether it accepts tool definitions. When a model is both route-ready and
marked **Tool support unknown**, its row in **Connections** offers **Verify
tool support**. This optional diagnostic runs only when you request it.

The action sends one bounded, static request to that exact configured provider
and model. It asks for one harmless forced function call and only observes
whether that call is returned. Hecate does not execute the function, inspect
its arguments, start a task, read the current workspace, or include a Chat
prompt, attachment, or coding agent data. There is no retry or provider
failover. Because it is a real model request, the selected provider may bill
for it.

The result is shown on the model row and in the model metadata:

- **Tool support verified** — the previously unknown model is eligible for Hecate
  Chat's task-backed tools-on turns.
- **No tool support** — the provider explicitly rejected the tool schema.
  Choose another model for teammate work. Only legacy conversations without
  a teammate can continue without tools.
- **Tool support not confirmed** — authentication, policy, network, rate-limit,
  timeout, or other inconclusive outcomes leave the model unknown. Repair the
  route or provider state and try again later.

The operator-facing observation contains only the status, times, and a short
safe reason code. Hecate does not persist raw probe prompts, model output, tool
arguments, credentials, or endpoints. Internally, it retains the configured
provider, selected model, and opaque configuration identity only to bind the
observation to that route and expiry; it never exposes that identity. Changing
or replacing the provider, switching models, or waiting for expiry requires a
new verification. Repeated clicks reuse a current result rather than creating
another provider call.

Verification is evidence only for an otherwise unknown capability. It never
overrides tool support already known from provider-native metadata or Hecate's
catalog. Use the model's capability details and
[`GET /v1/models`](../runtime/runtime-api.md#get-v1models) for the precise
operator/API state.

For every Hecate Chat task-backed tools-on turn, a supported result applies
only to the same pinned provider generation and model before it expires. It
proves tool support, not image input: an attachment turn must still explicitly
support images. Hecate never uses the result to select an Auto route, fail over
to another provider, or authorize a policy-rewritten model. Hecate rechecks
those fences at every final dispatch, including a queued run, retry, or delayed
stream.

### Deleting a provider

Use the trash button and confirm to remove the saved record and its vault
credential. This does **not** disable deployment configuration. Removing a
saved key can restore the matching environment key, and deleting the record
can immediately restore the bootstrap route. To retire a preconfigured
connection, unset its `PRECONFIGURED` flag and key, restart Hecate, then
delete the saved record.

## Built-in presets

Choose a preset when adding a provider. Presets do not create connections automatically.

### Cloud presets

| ID                  | Name               | Default base URL                                          |
| ------------------- | ------------------ | --------------------------------------------------------- |
| `alibaba`           | Alibaba Cloud Qwen | Workspace endpoint required (see below)                   |
| `anthropic`         | Anthropic          | `https://api.anthropic.com`                               |
| `cerebras`          | Cerebras           | `https://api.cerebras.ai/v1`                              |
| `cohere`            | Cohere             | `https://api.cohere.ai/compatibility/v1`                  |
| `deepinfra`         | DeepInfra          | `https://api.deepinfra.com/v1/openai`                     |
| `deepseek`          | DeepSeek           | `https://api.deepseek.com/v1`                             |
| `fireworks`         | Fireworks AI       | `https://api.fireworks.ai/inference/v1`                   |
| `gemini`            | Google Gemini      | `https://generativelanguage.googleapis.com/v1beta/openai` |
| `groq`              | Groq               | `https://api.groq.com/openai/v1`                          |
| `huggingface`       | Hugging Face       | `https://router.huggingface.co/v1`                        |
| `meta_muse`         | Meta Muse          | `https://api.meta.ai/v1`                                  |
| `mistral`           | Mistral            | `https://api.mistral.ai/v1`                               |
| `moonshot`          | Moonshot AI        | `https://api.moonshot.ai/v1`                              |
| `nvidia`            | NVIDIA             | `https://integrate.api.nvidia.com/v1`                     |
| `openai`            | OpenAI             | `https://api.openai.com`                                  |
| `openrouter`        | OpenRouter         | `https://openrouter.ai/api/v1`                            |
| `perplexity`        | Perplexity         | `https://api.perplexity.ai`                               |
| `requesty`          | Requesty           | `https://router.requesty.ai/v1`                           |
| `together_ai`       | Together AI        | `https://api.together.ai/v1`                              |
| `vercel_ai_gateway` | Vercel AI Gateway  | `https://ai-gateway.vercel.sh/v1`                         |
| `xai`               | xAI                | `https://api.x.ai/v1`                                     |
| `zai`               | z.ai               | `https://api.z.ai/api/paas/v4`                            |

For **Meta Muse**, search for Muse, Spark, Wonder or Ember under **Cloud**, or
open **More model providers**. Enter a [Meta Model API key](https://dev.meta.ai/docs/quickstart),
then choose a chat model returned by your account. Hecate uses
[Chat Completions](https://dev.meta.ai/docs/protocols) for streaming, image
input and function calls. Meta's media-generation models use separate endpoints
and stay out of this picker. For environment setup, set
`PROVIDER_META_MUSE_PRECONFIGURED=1` and `PROVIDER_META_MUSE_API_KEY`.

For Alibaba Cloud, copy the [Model Studio workspace endpoint](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope)
for the same region as your key:
`https://<workspace>.<region>.maas.aliyuncs.com/compatible-mode/v1`.
Hecate does not choose a region for you or rewrite saved Alibaba or Together
endpoints. For other deployment-specific OpenAI-compatible endpoints use
**Custom**.

### Local presets

| ID         | Name      | Default base URL            |
| ---------- | --------- | --------------------------- |
| `llamacpp` | llama.cpp | `http://127.0.0.1:8080/v1`  |
| `lmstudio` | LM Studio | `http://127.0.0.1:1234/v1`  |
| `localai`  | LocalAI   | `http://127.0.0.1:8080/v1`  |
| `ollama`   | Ollama    | `http://127.0.0.1:11434/v1` |

`llamacpp` and `localai` share the same default port (`127.0.0.1:8080`); only one of them can be added to the gateway at a time, since the base URL conflict is rejected at create time. Operators who run both should change the port on one of them via the Custom flow or `PROVIDER_*_BASE_URL`.

### Dictation providers

Provider transcription remains the dependable cross-browser dictation route.
Three built-in presets advertise a separately verified audio-transcription
contract:

| Provider | Transcription path         | Default model            |
| -------- | -------------------------- | ------------------------ |
| OpenAI   | `/v1/audio/transcriptions` | `gpt-4o-mini-transcribe` |
| Groq     | `/audio/transcriptions`    | `whisper-large-v3-turbo` |
| LocalAI  | `/audio/transcriptions`    | `whisper-1`              |

These models are deliberately separate from chat model discovery. A provider
appears in the composer dictation selector only when both its transcription
path and default transcription model are configured. Missing credentials,
disabled providers, and invalid provider configuration remain visible as
unavailable choices so the operator can repair the intended route.

**Connections → Speech-to-text route readiness** lists the ready and unavailable routes,
their local/cloud boundary, default transcription model, and a bounded repair
reason. If the composer says that dictation needs setup, use that card to add or
repair a route; it is intentionally separate from coding agent setup. The
card reports provider-route readiness only; the composer separately reports
browser or desktop microphone-permission problems and detects client-side Web
Speech support. On a hosted runtime the card offers cloud transcription setup
and does not suggest the machine-local LocalAI route.

Where the browser exposes Web Speech, the composer can also offer client-side
a route that is not a provider record and therefore does not appear in
Connections. **Browser speech service** is an explicit alternative that may use
the browser vendor's cloud service; it is not a local route and is never an
implicit fallback. It does not send audio through the Hecate API or Tauri IPC.
Hecate does not invoke experimental static on-device language-pack probes while
the composer mounts.

The dictation choice is independent of the chat target. Claude Code, Codex, and
other coding agents receive the returned text normally, but their local
sign-ins do not configure a provider transcription route. Operators who choose
that route must separately configure OpenAI, Groq, LocalAI, or an explicitly
compatible transcription endpoint; the browser speech route needs no
provider credential.

Hecate sends each provider recording to the explicitly selected provider only.
It does not use Auto routing or fail over dictation audio to another provider
or client recognition route. The provider's name and opaque configuration
generation are revalidated immediately before disclosure. Dictation routes are
speech-to-text inputs; text-to-speech/read-aloud configuration is separate.

## Env-configured providers

Set `PROVIDER_<NAME>_PRECONFIGURED=1` **and** the key or base URL to add a
connection at startup. A key alone does not register a provider. Alibaba also
requires `PROVIDER_ALIBABA_BASE_URL`. Existing rows are not overwritten on
restart. Import does not copy an environment key into the vault: the runtime
uses it only for the matching connection ID, endpoint, kind and protocol when
there is no saved credential. To remove an environment key, unset it and
restart the runtime.

Env vars are convenient for first-run bootstrapping in `.env` / Docker compose; the Connections view is the source of truth thereafter.

```bash
PROVIDER_ANTHROPIC_PRECONFIGURED=1
PROVIDER_ANTHROPIC_API_KEY=sk-ant-...
PROVIDER_OPENAI_PRECONFIGURED=1
PROVIDER_OPENAI_API_KEY=sk-...
PROVIDER_PERPLEXITY_PRECONFIGURED=1
PROVIDER_PERPLEXITY_API_KEY=pplx-...
```

An env-preconfigured OpenAI-compatible provider can opt into dictation with:

```bash
PROVIDER_SPEECH_PRECONFIGURED=1
PROVIDER_SPEECH_BASE_URL=https://speech.example.test/v1
PROVIDER_SPEECH_API_KEY=...
PROVIDER_SPEECH_TRANSCRIPTION_PATH=/audio/transcriptions
PROVIDER_SPEECH_TRANSCRIPTION_MODEL=whisper-1
```

Those variables are an explicit operator assertion that the endpoint accepts
the OpenAI-compatible multipart transcription contract. They do not add the
transcription model to the provider's chat catalog.

Perplexity's Sonar API is OpenAI Chat Completions-compatible but uses a
provider-specific endpoint layout: Hecate sends chat traffic to
`https://api.perplexity.ai/chat/completions` and model discovery to
`https://api.perplexity.ai/v1/models`. Perplexity-specific response extension
fields such as `citations` and `search_results` are not forwarded yet; the
normalized assistant text, model, and token usage are.

Fireworks AI is also OpenAI Chat Completions-compatible, but its public model
catalog is account-scoped. Hecate sends chat traffic to
`https://api.fireworks.ai/inference/v1` and discovers the public Fireworks model
list through `https://api.fireworks.ai/v1/accounts/fireworks/models` by
default. Set the provider's **Fireworks account ID** to discover private,
fine-tuned, or organization-scoped model catalogs instead. The chat request still
uses the full Fireworks model ID returned by discovery, while the UI displays the
short model name in pickers.

## Anthropic prompt caching

Hecate automatically attaches `cache_control: {"type":"ephemeral"}`
markers to outbound Anthropic Messages API requests so the static
prefix (system prompt + tools catalog) is reused across turns. The
billing impact is asymmetric: the first turn writes the cache and
Anthropic returns those tokens as `cache_creation_input_tokens`
(charged at ~1.25× the base input rate); subsequent turns reuse
the prefix and Anthropic returns them as `cache_read_input_tokens`
(charged at ~0.1× the base rate). The win lands on turn 2 onwards.
Markers are applied to:

- the last block of the `system` field (lifted to a block list
  when the caller sends a string system prompt — `cache_control`
  requires the block shape)
- the last entry in `tools`

Caller intent wins on the tail: when the last block of `system`
or the last entry in `tools` already carries a caller-supplied
`cache_control`, Hecate skips the auto-marker for that section
and leaves the caller's boundary in place. Earlier caller-supplied
markers elsewhere in the same section are always preserved
unchanged, so an operator who has placed their own breakpoints
keeps them either way.

Anthropic accepts up to four `cache_control` breakpoints per
request, and Hecate does not currently count or enforce that
limit — its auto-attach can contribute up to two markers (one
on the `system` tail, one on the `tools` tail) on top of whatever
the caller already set. Callers placing three or more of their
own markers should either leave room for the auto-markers or
place a `cache_control` on the `system` and `tools` tails to
suppress Hecate's auto-attach for those sections.

Reads show up in the response as non-zero
`cache_read_input_tokens`, which Hecate plumbs through as
`Usage.CachedPromptTokens` for observability. Cache writes
(`cache_creation_input_tokens`) currently fold into
`Usage.PromptTokens`; Hecate records the token counts but does not
try to infer provider-specific cache pricing.

The behavior is controlled by `HECATE_PROVIDER_ANTHROPIC_CACHE_ENABLED`
(default `true`). The toggle is global — every Anthropic-protocol
provider, however it was added (env, Connections view, programmatic),
inherits the same value. Operators flip it to `false` for cost-tier
comparisons or to debug a suspected cache-related issue. The
Anthropic adapter is the only place this knob applies; non-Anthropic
providers are unaffected.

## Settings API

Every UI action maps to a Hecate-native settings endpoint:

- `POST /hecate/v1/settings/providers` — add a provider. Body `{name, kind, protocol, base_url?, api_key?, custom_name?, preset_id?, account_id?}`.
- `GET /hecate/v1/settings/providers/local-discovery` — probe local presets
  for command presence and default endpoint availability. Used by the Add
  provider modal before a provider is created. Remote runtime mode blocks this
  endpoint and hides local presets by default.
- `DELETE /hecate/v1/settings/providers/{id}` — remove it.
- `PATCH /hecate/v1/settings/providers/{id}` — partial update; accepts `base_url`, `name`, `custom_name`, and provider-specific fields such as Fireworks `account_id`.
- `PUT /hecate/v1/settings/providers/{id}/api-key` — set the API key (empty `key` clears it).

The full surface lives in [`runtime-api.md`](../runtime/runtime-api.md) and is implemented in [`internal/api/handler_settings.go`](../../internal/api/handler_settings.go). Useful for terraforming a fleet of gateways from a single config source of truth.

## Health and circuit breaking

Each provider has a per-process health tracker. After a configurable threshold of consecutive retryable failures the breaker opens — the router skips that provider and falls over to the next eligible one. After a cooldown, a half-open probe lets a single request through; if it succeeds, the breaker closes and normal traffic resumes. Upstream `429 Too Many Requests` responses cool a provider down immediately so later requests stop hammering a rate-limited backend and can fail over cleanly.

When `HECATE_PROVIDER_HEALTH_LATENCY_DEGRADED_THRESHOLD` is set to a positive duration, successful calls that take at-or-above that latency mark the provider `degraded` with health reason `latency` instead of `healthy`. Degraded providers remain routable, but the router scores them behind healthy peers and route diagnostics surface them as `provider_slow` with the last observed latency.

Within the same health tier, the router now also prefers the more stable provider: fewer recent retryable failures, fewer rate limits/timeouts/server errors, then lower observed latency. When a healthy candidate loses on that dimension, route diagnostics surface it as `provider_less_stable` instead of silently dropping it from the route report.

The current snapshot lives at `GET /hecate/v1/providers/status`. A short persisted event history now also lives at `GET /hecate/v1/providers/history`, with optional `provider` and `limit` query params. History rows are operator-facing state transitions such as:

- `success`
- `slow_success`
- `failure`
- `cooldown_opened`
- `cooldown_recovered`
- `failover_triggered`
- `failover_selected`

Each row includes the resulting health status, error class, last observed latency, current failure counters, and correlation fields like `request_id` and `trace_id` so operators can answer whether a provider is transiently failing, rate-limited, just getting slow over time, or repeatedly losing traffic during failover.

Failover rows now also capture:

- `reason` — the failover cause or phase, such as `provider_retry_exhausted`, `policy_denied`, or `candidate_selected`
- `route_reason` — why that provider/model candidate was in play
- `peer_provider` / `peer_model` — the adjacent provider on the failover edge
- `peer_route_reason` — why the next or previous candidate was in play
- `health_status` / `peer_health_status` — the runtime health snapshot around the failover
- `attempt_count` — retry attempts exhausted before failover when applicable
- `estimated_micros_usd` — reserved for callers that provide their own preflight estimate; usually `0`

Provider history follows the global Hecate storage backend:

- `HECATE_BACKEND` — `memory`, `sqlite`, or `postgres`
- `HECATE_PROVIDER_HISTORY_LIMIT` — default page size for `/hecate/v1/providers/history`

The Connections view shows the current state on each card:

- 🟢 **Healthy** — recent successful traffic
- 🟡 **Degraded / half-open** — recent failures, probing for recovery
- 🔴 **Open** — circuit open, requests skip this provider entirely
- ⚪ **Unknown** — no traffic yet to evaluate

Health state is in-process and resets on restart by design — durable health tracking would re-include known-broken upstreams that recovered while the gateway was down.

`GET /hecate/v1/providers/status` is the operator diagnostics surface for provider
readiness. In addition to raw health and discovery fields, each provider
returns:

- `credential_ready` — whether credentials are configured or not required
- `routing_ready` — whether the router can currently send traffic to it
- `auto_route_ready` — whether an unpinned, model-less request can include it through a provider default or matching gateway default
- `routing_blocked_reason` — stable reason when routing is blocked, such as `credential_missing`, `provider_disabled`, `provider_rate_limited`, `circuit_open`, `provider_unhealthy`, or `no_models`
- `readiness` — compact provider-level summary for cards/tables with `status`, `reason`, operator-facing `message`, and optional `operator_action`
- `readiness_checks` — a normalized checklist for `credentials`, `models`, `health`, and `routing`. Each check has `status` (`ok`, `warning`, `blocked`, or `unknown`), `reason`, an operator-facing `message`, and an optional `operator_action` repair step. Non-routing checks can use scoped reasons such as `default_model_only`, `discovery_failed`, `self_referential`, or `provider_slow`.
- `model_count`, `discovery_source`, `last_checked_at`, and `last_error` for model-discovery freshness and failure context
- `last_error_class`, `open_until`, `last_latency_ms`, `consecutive_failures`, `timeouts`, `server_errors`, `rate_limits`, `total_successes`, and `total_failures` for richer health debugging

The UI keeps the checklist message verbatim and shows `operator_action` as the
short **Next** hint when the backend provides one. That means
`credential_missing` points directly at credential setup, `no_models` points at
starting/pulling a local model, `self_referential` points at fixing a base URL
that loops back to Hecate, and `provider_rate_limited` points at waiting or
routing elsewhere. The raw diagnostic fields remain available in the provider
details disclosure.

For stale selected models, Hecate Chat returns
`422 model_not_configured` with the same readiness vocabulary: the selected
provider/model, a stable reason such as `provider_missing`,
`provider_not_ready`, or `model_not_discovered`, optional replacement models,
and an `operator_action` that can be shown directly in the UI. Provider identity
resolves by exact canonical runtime name, then a unique normalized canonical
name, then a unique stable alias. Alias collisions return
`422 provider_ambiguous`; readiness reports `provider_ambiguous` without
catalog-order suggestions. Disabled and zero-model providers still participate
in identity resolution even though they contribute no `/v1/models` rows.

If a selected route is blocked, **Open Connections** to repair it. Teammates
may also offer **Use _model_ via _provider_** when another configured model
is ready and supports tools. Check the named provider before switching:
your next message will use that connection. Choosing it does not send the draft.

Route reports in the trace inspector reuse the same readiness vocabulary when
they explain why a provider/model candidate was skipped.

Connections is the canonical repair surface for provider and model readiness.
The top summary card tells the operator whether the provider fleet is ready for
chat or names the next repair, while the provider rows carry the full
credential, discovery, health, routing, and model-count details. The summary can
offer safe first-step actions such as **Add provider**, **Open provider**, or
**Refresh providers**; deeper edits still happen in the provider detail panel.
Teammates and Projects link back to Connections rather than duplicating
provider-editing controls, except for safe one-click repairs such as accepting a
backend-suggested model or refreshing provider readiness. Project assignment
preflight may also point at Project Settings, Roles, or Agent Presets when the
bad provider/model choice came from project-local defaults.

The Teammates workspace uses the same readiness checks as you compose a message. A
provider can be configured and healthy while the selected model is still not
routable, usually because discovery reports a different local model set or a
cloud account does not expose that model. `/v1/models` includes
`metadata.readiness` on each discovered provider/model row so the composer can block
before sending when a discovered model is still not usable because credentials,
health, or routing are blocked. In that case the composer shows the selected model,
provider route, backend readiness message, and next steps, and links the
operator back to Connections for the full checklist. If the backend supplies a
suggested replacement model, the composer can offer it as a one-click repair and
switch to the suggested provider/model pair explicitly. It should not silently
widen a stale route to a hidden provider fallback. The same contract applies in
the empty-chat state: compact readiness copy must still show the
discovered-model count plus the highest-signal health/block/error diagnostics
and a short repair path, so operators are not forced to send a doomed prompt or
inspect raw provider JSON.
If configured local providers appear in the empty-chat state but no routable
model is available, treat it as a discovery freshness issue first: start the
local provider app, pull or load a model there, then refresh Connections.

Hosted/remote runtimes disable local model providers by default. Local discovery
returns `403`, local presets are hidden, `kind=local` creates/updates are
rejected, env-preconfigured local providers are skipped, and existing local
provider rows do not enter the runtime registry. Only private deployments that
intentionally attach a local model server inside the runtime isolation boundary
should set `HECATE_REMOTE_ALLOW_LOCAL_PROVIDERS=1`.
This is a provider-kind policy, not destination inspection: custom providers
marked `kind=cloud` are not blocked merely because their `base_url` points at a
private or loopback address. Use the surrounding deployment or control plane for
network egress restrictions when destination-level enforcement is required.
