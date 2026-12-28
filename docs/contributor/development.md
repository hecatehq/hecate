# Development

This guide covers the source-build toolchain, local-build path, UI hot reload,
website development, the test surface, and the screenshot tooling. For the
simplest get-it-running flow, see [Start Here](../README.md#start-here) — the
desktop app is the recommended on-ramp for macOS personal use; Docker is the
more predictable path for server use and for Linux/Windows until those desktop
bundles are manually tested.
The Tauri desktop app's local build (`just tauri-dev`) lives in
[`docs-ai/skills/tauri/SKILL.md`](../../docs-ai/skills/tauri/SKILL.md).

## Contents

- [Toolchain](#toolchain)
- [Local build](#local-build)
- [UI hot reload](#ui-hot-reload)
- [Website](#website)
- [Reset state](#reset-state)
- [Testing](#testing)
- [CI workflow](#ci-workflow)
- [Project layout](#project-layout)
- [Capturing documentation screenshots](#capturing-documentation-screenshots)

## Toolchain

Required for the main runtime + embedded UI:

- **Go** — pinned via `go.mod`; `just build` runs `go build`.
- **Bun** — pinned via `ui/package.json` and `website/package.json`
  (`packageManager: "bun@..."`); used for UI/website installs, scripts, tests,
  screenshots, and CI.
- **just** — task runner for local build/test/dev recipes; replaces Make.

Required only for the native desktop app:

- **Rust 1.90.0 or newer + Cargo** — installed via `rustup`; needed for `just tauri-dev`, `just tauri-build`, and native smoke tests. The Tauri 2.12/updater 2.14.1 stack requires this floor; use `rustup update stable` if an existing toolchain is older.

Optional:

- **Docker** — only required for the docker-smoke test job and container workflows; not needed for the local runtime itself.
- **Node.js 20+** — required only by the checked-in iOS and Android native build hooks; the UI and website still use Bun.
- **RTK** — optional local helper used by Hecate Chat's per-chat “compact command output” setting. It is off by default; when the `rtk` command is present in the gateway `PATH`, the UI offers an opt-in hint. Hecate still applies policy validation, env sanitisation, output caps, timeouts, and the OS sandbox wrapper.

Install examples:

```bash
# macOS with Homebrew
brew install go bun just rustup-init
rustup-init

# Linux with shell installers / package manager
curl -fsSL https://bun.sh/install | bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
# Install Go and just through your distro package manager, asdf, mise, or:
cargo install just

# Verify the tools Hecate expects
go version
bun --version
just --version
cargo --version
```

If `cargo install just` fails because Cargo is not installed yet, install Rust
with `rustup` first, then retry. On macOS, `brew install just` is usually the
fastest path because it does not require compiling `just` locally.

Do not use npm, pnpm, yarn, Corepack, Volta, or Node-specific workflow setup
for the UI or website. The committed lockfiles are `ui/bun.lock` and
`website/bun.lock`, the install command is `bun install`, and all scripts run
through `bun run ...`.

The generated Xcode and Gradle projects are the exception: their native build
hooks invoke `node` directly, so install Node.js 20 or newer before using the
mobile build recipes.

The `hecate` runtime embeds the React UI via `//go:embed ui/dist`. There's no separate UI deployment.

## Local build

1. Optionally copy env defaults if you want local overrides or secrets:

   ```bash
   cp .env.example .env
   # Edit .env for local overrides, or configure providers later in Connections.
   ```

2. Build `hecate` with the UI bundled in:

   ```bash
   just                    # lists available project recipes
   just ui-install         # installs UI dependencies (bun install)
   just build              # ui-build + go build → ./hecate
   just serve              # run prebuilt ./hecate; sources .env if present
   just serve --reset      # same, but wipe .data/ first
   ```

The gateway and the operator UI are both served from `http://127.0.0.1:8765`. `just serve` stops any earlier `./hecate` process still bound to that port before starting, so re-running it is always safe.

For iterative changes that don't touch the embed boundary, skip the binary build and run from source: `just run` is `go run` with quick defaults; `just dev` is the same but sources `.env` when present so provider keys are available.

## Cairnline-backed Projects

Normal `just dev` runs Hecate with embedded Cairnline as the Projects
coordination authority; no feature flags or alternate recipe are required. Use
`just reset-dev` when you intentionally want a clean Hecate and Cairnline
local state directory.

For focused API confidence, run:

```bash
just test-projects-cairnline
```

That journey creates project coordination through the normal Hecate facade,
launches a Hecate task, and verifies runtime references and context evidence
without configuring Hecate-native portable stores. Backend/runtime changes must
still run the normal race suite.

The standalone Cairnline repository owns MCP-server interoperability tests.
Hecate currently embeds the Go service; it does not expose a selectable
standalone sidecar connector.

## UI hot reload

For live UI iteration, run `just dev` (gateway on `:8765`) and the Vite dev server side by side:

```bash
just ui-dev       # Vite on :5173, proxying API calls to :8765
```

Default addresses:

- gateway + bundled UI (production): `http://127.0.0.1:8765`
- Vite dev server (UI hot reload): `http://127.0.0.1:5173`

The Vite dev server proxies every `/hecate/*`, `/v1/*`, and `/healthz` request to `:8765`, so the UI runs hot while the gateway runs as-is.
`just dev` allows the two default Vite origins (`http://127.0.0.1:5173` and `http://localhost:5173`) through the same-origin guard. If you use a different dev server or port, set `HECATE_ALLOWED_ORIGINS` to that exact origin before starting the gateway.

## Website

The public homepage lives in `website/` and builds with Astro. It is separate
from the embedded operator UI: `website/` publishes [hecate.sh](https://hecate.sh),
while `ui/` is bundled into the `hecate` binary.

```bash
just website-install
just website-dev       # Astro dev server
just website-check     # astro check + TypeScript
just website-build     # production build
just website-test-e2e  # production-preview browser + accessibility tests
```

Website-only pull requests run the dedicated Website workflow (lint, format,
Astro/TypeScript checks, production build, and Chromium browser/accessibility
tests) and do not wake the main Hecate Go/Rust/UI test workflow. Pushes to
`master` deploy `website/dist` to GitHub Pages.

## Reset state

```bash
just reset-dev        # local dev: stops :8765, removes .data/
just reset-docker     # docker stack: `docker compose down -v`
just dev --reset      # reset local state, then start from source
just serve --reset    # reset local state, then start the prebuilt binary
```

## Testing

```bash
just test              # go test ./...
just vet               # go vet ./...
just test-race         # go test -race ./...
just test-postgres     # real Postgres stores + binary API; requires disposable database URL
just coverage          # go test -coverprofile + writes coverage.html
just go-format-check   # Go gofmt -s formatting check
just go-format         # format Go source with gofmt -s
just ui-lint           # UI oxlint checks
just ui-format-check   # UI Oxfmt formatting check
just ui-format         # format UI source with Oxfmt
just ui-test           # UI unit tests (vitest)
just ui-test-e2e       # UI end-to-end tests (Playwright)
just website-lint      # website oxlint checks
just website-format-check # website Oxfmt formatting check
just website-format    # format website source with Oxfmt
just website-test-e2e  # production-preview browser + accessibility tests
just docs-format-check # Markdown and .mdc Oxfmt formatting check
just docs-format       # format tracked Markdown and .mdc docs with Oxfmt
just format-check      # Go + UI + website + docs formatting check
just format            # auto-format Go + UI + website + docs
just website-build     # Astro website check + production build
just ui-coverage       # UI coverage report (vitest --coverage)
just test-docker-smoke # boots the production image and probes /healthz, /v1/models
just test-codeintel-dogfood # opt-in real-model code-intelligence scorecard
just test-tauri-smoke  # macOS native app smoke: build .app, probe /healthz, quit
just tauri-ios-build-debug # unsigned Apple Silicon iOS Simulator companion
just tauri-android-build-debug aarch64 # Android arm64 debug APK; requires SDK/NDK/JDK env
just verify            # full gate: docs/env check, Go, Docker, UI, build
just verify-desktop    # desktop-specific Rust/Tauri check
just release vX.Y.Z --notes docs/releases/vX.Y.Z.md # verify, then release
```

Pull-request CI runs both mobile recipes on their native hosted runners after
the cheaper checks pass. The manual `tauri-mobile-build` Actions workflow also
uploads a simulator bundle and debug APK for short-lived testing.

The race detector is the strongest correctness check (and the slowest); CI runs it on every push. The Go e2e suite also includes binary-level External Agent approval smokes for SQLite startup reconcile and durable grant persistence; run them with `go test -tags e2e -run 'TestApproval' ./e2e` when touching approval storage or cmd/hecate startup wiring. Gateway e2e helpers auto-set `PROVIDER_<NAME>_PRECONFIGURED=1` for providers described with `PROVIDER_<NAME>_*` vars; when a test posts an explicit model that the fake `/v1/models` endpoint does not advertise, seed it with `PROVIDER_<NAME>_MODELS` instead of reintroducing provider default-model env vars. `test-docker-smoke` requires Docker but doesn't need any other infrastructure — it spins up its own compose project to avoid colliding with a developer's running stack. `verify-desktop` runs the Tauri Rust test suite and requires Rust/Cargo. `test-tauri-smoke` builds only the packaged macOS `.app`, waits for the sidecar gateway to answer `/healthz`, quits Hecate, and confirms the sidecar exits. The native smoke is opt-in because it opens a real GUI window.

### Tauri dependency checks

`just tauri-rust-test` stages a placeholder sidecar, runs the shell and
dependency-policy tests, checks the locked Windows updater graph and declared
Rust requirements, then runs `cargo test --locked`. It does not launch the
installed app. CI also selects this job for `ui/package.json` or `ui/bun.lock`
changes, without selecting the desktop/mobile packaging matrices. Workflow
fixtures check both dependency-file paths before CI applies its path filters.
The dependency guard can also run alone:

```bash
bun tauri/scripts/check-updater-dependencies.ts
just tauri-test-sidecar
cargo +1.90.0 check --locked --all-targets --manifest-path tauri/src-tauri/Cargo.toml
```

Install that exact toolchain with `rustup toolchain install 1.90.0 --profile
minimal` before checking the floor. `--all-targets` checks the host's library,
binaries, examples and tests, not every operating system. Cargo metadata
checks cannot replace Windows installation/restart tests or Linux/mobile CI.
The native GUI smoke uses the real app support directory and quits Hecate by
name; do not run it against an operator's data or running app.

### Postgres storage checks

`just test-postgres` requires `HECATE_POSTGRES_TEST_URL` and fails before
running tests when it is unset or blank. Use a **disposable database**: the
migration smoke clears test-prefixed data, and the store and binary API tests
create tables and records. Never point this command at an operator database.

```bash
docker run --rm -d --name hecate-postgres-test \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=hecate_test \
  -p 127.0.0.1:15432:5432 postgres:17-alpine
# Wait until `docker exec hecate-postgres-test pg_isready -U postgres` succeeds.
HECATE_POSTGRES_TEST_URL='postgres://postgres:postgres@127.0.0.1:15432/hecate_test?sslmode=disable' just test-postgres
docker stop hecate-postgres-test
```

The recipe runs migration, storage conformance, Agent Preset browser-grant
round trips and default-deny migration, quota/lock, and timestamp regressions
with the race detector, then exercises attachment upload, content,
session isolation, and deletion through the real Hecate binary. SQLite runs
the same attachment API journey in the ordinary e2e suite. When adding a
Postgres-tested package, include it in this recipe.

CI provides a fresh PostgreSQL 17 service for each of two toolchains: the
minimum from `go.mod` and current Go stable. Both run `just test-postgres`;
failure blocks the required-check gate and the expensive native builds.
Ordinary `just test` and `just test-race` still skip the database-specific
checks when the URL is absent.

The [code-intelligence model dogfood](code-intelligence-dogfood.md) is also
opt-in because it sends fixed repository questions to an operator-configured
tool-capable model and may consume provider quota. It launches through real
Project assignments, writes sanitized local reports below `.dogfood/`, and is
observational by default so stochastic model behavior does not become a normal
CI failure.

Before cutting a public tag, run `just verify` and follow the checklist in [Release](release.md).

TypeScript linting uses Oxc with type-aware checks through `oxlint-tsgolint`.
`just ui-lint`, `just website-lint`, and `just format-check` are part of
`just verify` and CI. `just format` is the local auto-format pass for Go, UI,
website, and docs; use it before pushing when CI reports formatting drift, then
review the resulting diff like any other code change. The shared
`.oxlintrc.json` enables React, accessibility, Vitest, import, TypeScript,
Unicorn, and Oxc rules for both UI surfaces. Markdown and `.mdc` docs use
Oxfmt for formatting; lychee still validates links and fragments.

## CI workflow

GitHub Actions is split by surface so small changes do not wake the whole
project:

| Workflow                  | Trigger                                                                    | Purpose                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `test.yml`                | Every PR; pushes to `master` except markdown-only and website-only changes | Main quality gate: Go, UI, e2e, Docker smoke, Tauri Rust tests, and gated desktop bundle validation.                  |
| `website.yml`             | Website changes                                                            | Lint, format, Astro/TypeScript build, browser/accessibility tests, and [hecate.sh](https://hecate.sh) deploy.         |
| `links.yml`               | PRs and pushes                                                             | Markdown formatting, link, fragment, and Mermaid validation.                                                          |
| `maintenance.yml`         | Nightly and manual dispatch                                                | Repeatable maintenance and race-test report, with external link drift kept informational.                             |
| `cursor-agent-update.yml` | Weekly and manual dispatch                                                 | Validate official Cursor Agent artifacts; check-only without App configuration, otherwise open a protected review PR. |
| `release.yml`             | `v*` tags and manual dispatch                                              | Goreleaser artifacts, Docker images, signed desktop bundles, updater manifest, delivery proposal.                     |
| `release-delivery.yml`    | Release workflow call and manual recovery                                  | Validate a published manifest and upload a bounded documentation patch for review.                                    |
| `tauri-build.yml`         | Manual dispatch only                                                       | Explicit desktop bundle rebuild/debug run from the Actions tab.                                                       |

The nightly job installs `ripgrep` explicitly. `just docs-env-check` accepts
only a successful search with no obsolete variables found; missing tools and
search errors fail the gate instead of silently passing it.

The UI Playwright job uses Ubuntu 24.04 explicitly because its pinned browser
release does not support Ubuntu 26.04. Upgrade that runner together with
Playwright after browser installation and e2e checks pass on the new image.

The main `Test` workflow starts every PR with a path filter. Go, TypeScript,
Docker, and Tauri Rust jobs run only when their inputs changed, while workflow
edits force the full matrix so CI changes test themselves. The TypeScript job
runs Oxc lint and Oxfmt format checks before build and Vitest, so mechanical
issues fail before the slower unit suite. Its always-present `Required checks`
job fails when any selected job fails or is cancelled and is the stable context
to require in the default-branch ruleset. Even documentation-only PRs run the
lightweight detector and aggregator so that required context is never absent.

The Website workflow runs Oxc lint and Oxfmt format checks before Astro /
TypeScript checks and the production build.

### Cursor Agent update publication

The Cursor Agent updater uses a dedicated GitHub App so its PRs trigger the
same CI as maintainer-authored PRs without enabling the repository-wide Actions
setting that also permits workflow tokens to approve PRs. Publication is
optional: with neither App setting configured, follow the check-only behavior
documented in [the release guide](release.md#image-build). Configuring only one
App value fails with setup guidance.

Before installing the App or storing its key, a repository administrator must
configure classic
[branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
for `master` that:

- requires a pull request; zero required approving reviews is accepted;
- requires strict status checks, including the stable `Required checks` job
  from `test.yml`;
- blocks branch deletion and force-pushes;
- enables **Do not allow bypassing the above settings**, including administrator
  enforcement; and
- restricts pushes to an explicit, nonempty allowlist of maintainer users or
  teams, with **no Apps** allowed.

Choosing the maintainer allowlist is an operator decision, not something the
workflow changes. The empty App allowlist, together with the updater's verified
non-administrative permissions, prevents the updater from updating `master`,
including through PR merges. This also affects other non-administrative Apps
that rely on allowlisted push or merge access; it does not establish a boundary
against administrative Apps. Human maintainers on the allowlist can review and
merge updater PRs. This does not require a second human to approve every
maintainer-authored PR. Existing
rulesets are left unchanged and
[continue to layer with classic protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets).
Rulesets alone do not satisfy the updater's publication gate: its read-only
inspection cannot prove exclusion from private ruleset bypass lists.

Install a dedicated App only on `hecatehq/hecate`, with exactly these repository
permissions: **Administration: read-only**, **Contents: read/write**,
**Pull requests: read/write**, and the automatic **Metadata: read-only**.
Do not grant Administration write or any additional permissions. Store its
client ID as repository variable `CURSOR_UPDATE_APP_CLIENT_ID` and one private
key as repository secret `CURSOR_UPDATE_APP_PRIVATE_KEY`.

After artifact validation identifies an update to publish, the workflow mints
a separate repository-scoped App token narrowed to Administration read (plus
automatic Metadata read). It checks the App registration against the configured client ID
and permission allowlist, then inspects the full classic `master` protection.
Missing, malformed, inaccessible, or insufficient protection fails closed;
missing allowlist data is never treated as an empty App list. Only after that
gate passes does it mint the separate Contents-write/Pull-requests-write token
used to push the proposal and open its PR. The workflow pins its actions to
immutable commits and never approves or merges its generated PR.

The workflow never changes repository settings, installs an App, or creates its
credentials. Trusted administrators can change protection after inspection;
the gate is not a defense against repository administrators. To disable
publication, remove **both** the client-ID variable and private-key secret.
The next run returns to check-only mode; removing just one value is a setup
error. Revoke the App key or uninstall the dedicated App when retiring it.

### Release delivery and desktop packaging

Release delivery deliberately does not reuse that privileged shape. The
repository-wide setting that lets `GITHUB_TOKEN` create or approve pull
requests remains disabled, and `release-delivery.yml` has read-only repository
permission. It validates the canonical Release asset, then uploads an
allowlisted patch plus checksummed provenance. A maintainer applies the
proposal on current `master` and opens the PR, which preserves ordinary
Required checks, Website, Links, and maintainer review without another
App/PAT secret or ruleset bypass.

Desktop packaging is intentionally gated inside `test.yml`: the
`Tauri desktop bundles` matrix waits for the cheaper Go, TypeScript, e2e,
Docker smoke, and Tauri Rust jobs to pass (or skip by path filter) before
building macOS, Linux, and Windows bundles. PR bundle validation does **not**
upload unsigned artifacts; it only proves the bundles build. It does not
manually launch Linux or Windows desktop artifacts. Release tags still upload
signed/notarized artifacts through `release.yml`.

This shape keeps PR feedback fast for normal code changes and avoids burning
desktop runner minutes when a cheaper test has already failed. If a desktop
packaging issue needs an explicit rerun, use the manual `tauri-build` workflow
from the Actions tab. If a reviewer needs a pre-merge bundle to test-launch,
dispatch `tauri-build.yml` manually from the PR branch.

### Skipping CI for inert changes

Pure markdown commits already skip CI via `paths-ignore: '**/*.md'` in the workflow triggers. For inert changes inside source files (e.g. fixing a typo in a `//` comment, renaming an unexported test helper that no test references), include one of GitHub's [skip-ci markers](https://docs.github.com/en/actions/managing-workflow-runs/skipping-workflow-runs) in the commit message and Actions will skip the run:

```bash
git commit -m "chore: fix typo in agent_loop comment [skip ci]"
```

Recognized markers: `[skip ci]`, `[ci skip]`, `[no ci]`, `[skip actions]`, `[actions skip]`. Use sparingly — when in doubt, let CI run.

## Project layout

Top-level entry points:

```
cmd/hecate/            # main runtime entry point (gateway service, embedded UI, CLI commands)
ui/                     # React app (Vite + Bun); src/ is the source, dist/ is the embed target
website/                # Astro homepage for hecate.sh
tauri/                  # Tauri 2.x desktop sidecar app plus Cloud-only iOS/Android companion
e2e/                    # Go end-to-end tests (build tag: e2e; sub-tags: ollama, docker)
scripts/                # release tooling (release.ts, stamp-version.ts) + documentation tooling (capture-screenshots)
docs/                   # markdown references + screenshots
pkg/types/              # public types shared with external Go code
```

Internal packages (each `internal/<name>/` is a single Go package):

```
agentadapters           # external coding-agent adapter framework (Codex, Claude Code, Grok Build, legacy Cursor Agent)
api                     # HTTP handlers — chat, messages, tasks, settings, telemetry
bootstrap               # first-run secret-key generation and persistence
catalog                 # provider/model discovery and registration
chat                    # chat session storage and replay (memory / sqlite / postgres)
config                  # env-driven config loading
controlplane            # persisted providers, secrets, and policy settings
eventprotocol           # typed agent-event envelope + emitter (see docs/event-protocol-v1.md)
gateway                 # request lifecycle: policy, router, retry/fallback
governor                # policy rules, route gates, and append-only usage events
mcp                     # Hecate-as-MCP-server implementation (the `hecate mcp serve` command)
models                  # model identity + canonical-name resolution
orchestrator            # task runtime: queue, runner, executors, sandbox boundary
policy                  # declarative deny / rewrite policy rules
profiler                # internal trace recorder + OTel SDK adapter
providers               # provider adapters (OpenAI-compat + Anthropic Messages)
ratelimit               # token bucket for HTTP throttling
requestscope            # request-scoped routing hints carried through the gateway
retention               # retention worker + history store
router                  # provider/model routing engine (rules, failover)
sandbox                 # sandbox-policy types used by orchestrator
secrets                 # AES-GCM provider-credential encryption
storage                 # shared SQLite/Postgres clients and SQL dialect helpers
taskstate               # task / run / step / artifact / approval persistence
telemetry               # OTel attribute keys, metrics, structured logging
version                 # build-time version metadata
```

<a id="external-agent-adapter-smoke-states"></a>

## Coding agent adapter smoke states

Coding agent onboarding depends on vendor CLIs (`codex`, `claude`,
`grok`, `gemini`, legacy `cursor-agent`) and their local authentication.
The Codex and Claude ACP adapters are Go libraries compiled into Hecate. For manual UI smoke
tests and Playwright fixtures, you can force the visual state without
uninstalling anything. These
fixture env vars are intentionally not listed in `.env.example`; keep them in
one-off test commands or `just` recipes instead of normal operator config.

```bash
just dev-no-agent-adapters
```

That starts the gateway with every external adapter connector reported as
missing, which is useful for checking first-run onboarding copy.

For finer control, pass a comma-separated override list:

```bash
just dev-agent-adapters 'codex=ready,claude_code=no_auth,cursor_agent=app_missing,grok_build=ready'
```

The backing env var is `HECATE_AGENT_ADAPTER_DEV_OVERRIDES`. It accepts
`all=...` or per-adapter entries using:

- `missing` / `connector_missing` / `acp_missing` — ACP connector unavailable.
- `app_missing` / `cli_missing` — connector exists, but the underlying agent CLI
  is missing.
- `no_auth` / `auth_required` / `unauthenticated` — local CLI auth missing.
- `ready` / `ok` — startup/auth/ACP session visually ready.
- `billing` or `error` — billing/usage-limit or generic probe failure.

This is visual-only: it changes Connections and Chats readiness UI and fake
probe results, but it does not start adapter runtimes or make a chat send
succeed.

There is also a narrower discovery-only fixture env var,
`HECATE_AGENT_ADAPTER_DISCOVERY_OVERRIDES`, used by backend tests that only
need catalog states (`all=missing`, `codex=available`). Prefer
`just dev-agent-adapters` for UI work because it keeps catalog and probe visuals
aligned.

### Built-in ACP adapter checks

The built-in Go ACP adapters can be checked against authenticated local vendor
CLIs:

```bash
just test-acp-real-embedded
```

That opt-in smoke runs Hecate's built-in adapter, probe, session preparation,
and prompt path against the installed `codex` and `claude` CLIs. It sends a
minimal text turn followed by a privately staged text-file turn on the same
native session. It uses local vendor authentication, may consume provider
quota, and is intentionally outside the normal unit-test ladder. For Claude
Code, it also waits for the provider-owned available-command replacement
snapshot. Discovery is best-effort and an explicit empty catalog is valid; it
uses Claude Code's safe bare/minimal startup boundary, not an unrestricted
workspace/plugin inventory. Hermetic
integration coverage uses strict fake vendor CLIs and includes private
image/file links and environment isolation.

### Grok Build ACP checks

With a trusted `grok` on `PATH`, test the ACP handshake without sending a
prompt:

```bash
HECATE_GROK_ACP_HANDSHAKE=1 go test -tags real_cli -run '^TestGrokBuildACPHandshake$' -count=1 -v ./internal/agentadapters
```

To verify Hecate's live probe, session creation, prompt, and prepared-session
reuse with the installed Grok Build CLI, run:

```bash
just test-acp-real-direct grok_build
```

Pass `cursor_agent` instead to test a separate legacy installation.
This smoke uses the operator's local CLI authentication and sends a minimal text
turn followed by a privately staged text-file turn on the same native session
for each selected adapter, so it may consume provider quota and remains outside
the default verification ladder.

## Capturing documentation screenshots

For a Teammates-only refresh, use an isolated Vite server with
`VITE_DISABLE_API_PROXY=1`, Chromium at 1280 × 800 in dark mode, and
[`mockGatewayAPIs`](../../ui/e2e/fixtures.ts). Block unhandled API and external
requests. Use sample paths, never real operator profiles. Two examples differ
from the full capture script:

- For the workspace diff, use Hecate (`personal`) with a persistent
  workspace and one tools-on turn. Keep the mixed direct and task-backed
  example for existing sessions in `chat.png`. Capture that example at
  1280 × 880 so both replies and their details controls fit.
- Use the same `mockExecutableTrust` fixtures on Teammates and Connections.
  Include approved agents and an unapproved Gemini CLI with launcher-only
  coverage. Capture the greeting with **Coding agent**, **Cloud model** and
  **Local model** visible. Open **Coding agent** and verify that **Select**
  and **Review** match the app identities. Save the expanded list as
  `choose-coding-agent.png`.
  Leave approval pending and keep the warning and **Approve app** visible
  in the Connections screenshot.

For the narrow browser examples, set a 390 × 844 viewport on the local
welcome screen. Capture `teammates-mobile.png`, then open **More** for
`more-mobile.png`. Use a local fixture because remote sessions have
different model discovery options.

Use the task and run URL for `tasks.png`. Verify that the Git error, model
call count and run timeline are visible. Capture `projects.png` on Overview
with the review waiting, and `observe.png` after selecting a request.

Stage images separately and inspect them before replacing files. Copy these
files from `docs/screenshots/` into `website/public/product/` after optimization.

| Documentation             | Website                   |
| ------------------------- | ------------------------- |
| `chat-workspace-diff.png` | `chat-workspace-diff.png` |
| `chat-agent-approval.png` | `approval-required.png`   |
| `observe.png`             | `observe.png`             |

Use the full capture only with disposable dev data. **It stops processes on
port 8765 and resets dev state.** It also seeds the gateway and can send a
model request. To skip the optional Ollama request, run

```bash
HECATE_SKIP_OLLAMA=1 just screenshots
```

Optional inputs:

- **Ollama on `:11434`** with `ollama pull llama3.1:8b` can seed one real trace for the Observability screenshot. The conversation fixtures work without Ollama.
- **A PNG optimizer on `PATH`** — the script auto-detects in preference order `pngquant` > `oxipng` > `magick`. Without one, captures are 3× larger. Recommended: `brew install pngquant` — lossy palette quantization with Floyd-Steinberg dithering, perceptually indistinguishable from the source on UI screenshots. `HECATE_SKIP_OPTIMIZE=1` skips the optimize pass entirely.

Outputs land in `docs/screenshots/`.
