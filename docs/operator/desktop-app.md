# Desktop app

Hecate ships a native desktop app (`tauri/`) alongside the binary tarball and
Docker image. It's a thin Tauri 2.x chrome around the same `hecate` runtime
binary used everywhere else: on launch, the Rust layer spawns it in gateway
mode on a free loopback port, polls `/healthz`, then navigates a webview to
`http://127.0.0.1:{port}/` where the gateway serves its embedded UI.

Code: [`tauri/`](../../tauri/) · agent guide: [`docs-ai/skills/tauri/SKILL.md`](../../docs-ai/skills/tauri/SKILL.md) · CI: [`.github/workflows/test.yml`](../../.github/workflows/test.yml), [`.github/workflows/release.yml`](../../.github/workflows/release.yml), [`.github/workflows/tauri-build.yml`](../../.github/workflows/tauri-build.yml).

The same Tauri crate now has a Cloud-only iOS/Android companion target. It does
not bundle this desktop sidecar; see [Mobile companion](mobile-app.md).

## Distribution

Released alongside the rest of the alpha. The release pipeline builds three
matrix legs in parallel and attaches bundles to the GitHub Release entry:

| Platform              | Bundle                                                  |
| --------------------- | ------------------------------------------------------- |
| macOS (Apple Silicon) | `Hecate_X.Y.Z_aarch64.dmg`                              |
| Linux x86_64          | `Hecate_X.Y.Z_amd64.deb`, `Hecate_X.Y.Z_amd64.AppImage` |
| Windows x86_64        | `Hecate_X.Y.Z_x64_en-US.msi`                            |

PR validation: [`test.yml`](../../.github/workflows/test.yml) runs the desktop
bundle matrix only after the cheaper Go, TypeScript, e2e, Docker smoke, and
Tauri Rust checks pass or skip by path filter. PR validation proves that the
macOS, Linux, and Windows bundles build, but does not upload unsigned bundles
as workflow artifacts. [`tauri-build.yml`](../../.github/workflows/tauri-build.yml)
is manual-only for explicit desktop rebuild/debug runs from the Actions tab. To
test-launch a bundle before merge, dispatch `tauri-build.yml` manually from the
PR branch.

Build success is not the same as platform confidence:

| Platform              | Current confidence                                                                                                                                          |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS (Apple Silicon) | Maintainer-tested alpha path. Release bundles are signed, notarized, launch-smoked, and covered by the local `just test-tauri-smoke` macOS app smoke.       |
| Linux x86_64          | CI-built only. The `.deb` and `.AppImage` have not yet been manually launched or exercised on a Linux desktop, so expect packaging and runtime bugs.        |
| Windows x86_64        | CI-built only. The `.msi` has not yet been manually installed or exercised on Windows, and it is not code-signed yet, so SmartScreen warnings are expected. |

For Linux or Windows operators who need the safest path today, use Docker or
the standalone binary tarballs until the desktop bundles get real-machine
smoke coverage.

## Current state — `v0.10.0`

What works:

- Sidecar lifecycle: spawn, `/healthz` wait on startup. Closing the main window
  (red-X or `cmd+W`) hides it while the gateway, Cloud relay, and active work
  keep running. On explicit app Quit (`cmd+Q`, the application menu, or the
  tray menu), the app asks the gateway to drain via
  `POST /hecate/v1/system/shutdown`, polls `/healthz` until it stops
  responding (12 s deadline), then exits — same code path as
  `SIGINT`/`SIGTERM` from a terminal. `pgrep hecate` is empty after explicit
  Quit. When agent work is in flight, a native confirmation dialog appears
  before that Quit.
- Installing a desktop update uses the same task confirmation and gateway
  drain before Hecate restarts; the webview cannot request a raw, undrained
  process restart. Choosing **Keep running** leaves the installed update ready
  to restart later instead of reporting an error.
- Runtime discovery file (`hecate.runtime.json`) written by the sidecar gateway
  on successful startup and removed on app exit for native diagnostics.
- Same-origin loading of the embedded gateway UI from the sidecar port.
- Chat dictation through explicit webview routes on macOS, Windows, and Linux.
  The provider route remains the baseline: it records with `MediaRecorder` and
  sends audio only to the selected Hecate transcription provider. A
  browser-managed Web Speech route may use the webview vendor's cloud service
  and must be chosen explicitly. Hecate does not query experimental on-device
  language-pack APIs during startup, and no route silently fails over to
  another. macOS displays Hecate's native purpose
  string, Windows uses WebView2's site permission prompt, and the Linux host
  grants WebKitGTK only audio-only requests from the exact active loopback
  sidecar origin. Denying access leaves the composer usable. Client recognition
  audio does not enter the Hecate API, and no dictation audio crosses Tauri IPC.
  Browser provider capture has automated end-to-end coverage; Linux and Windows
  native provider capture are permission-logic- and bundle-tested but remain
  experimental until exercised with real microphones on those platforms.
  If access was denied, enable Hecate in the operating system's privacy
  settings and restart the app. On macOS, provider recording needs **System
  Settings → Privacy & Security → Microphone**; browser-managed recognition may
  additionally need Hecate enabled under **Speech Recognition**. On Windows use
  **Settings → Privacy & security → Microphone**, enable desktop-app microphone
  access, and verify speech services are enabled for the browser-managed route.
- System dictation also works while the composer textarea is focused. Use the
  configured macOS Dictation shortcut or Windows voice typing (`Win+H`); this is
  owned by the operating system, bypasses Hecate's route selector, and gives
  Hecate only the resulting text. Text-to-speech/read-aloud is a separate
  output capability.
- Capability-gated Chat read aloud through the platform webview's Web Speech
  synthesis engine. Hecate enables the action only when the webview reports an
  installed local voice, uses that voice explicitly, and never sends response
  text through the gateway, model route, or coding agent adapter. It requires
  no microphone permission. Voice availability still varies by operating
  system and webview installation, so unsupported hosts keep the action
  available for system-voice setup guidance.
- Native Hecate menu with actions to focus the window, open the gateway log,
  open the data directory, and quit. A system-tray/status-bar item exposes
  **Show Hecate** and **Quit Hecate**; clicking its icon restores the main
  window where the platform supports tray click events.
- Single-instance desktop startup: launching Hecate while it is hidden restores
  and focuses the existing app instead of starting a second gateway sidecar.
- Per-platform writable data dir (`~/Library/Application Support/sh.hecate.app/`,
  `%APPDATA%\sh.hecate.app\`, `~/.local/share/sh.hecate.app/`).
- Durable sqlite storage in that data dir (`hecate.db`) for settings,
  provider connections, projects, chats, tasks, usage, and approval state
  across app launches.
- Sidecar stderr piped to `<data_dir>/gateway.log` (truncated per launch);
  the startup splash shows failures with the log and data-directory paths, and
  adds a bootstrap-key recovery hint when startup fails before the gateway
  serves the web UI.
- Native app lifecycle breadcrumbs are written to the Tauri `app.log`: app
  startup, gateway sidecar spawn/readiness/shutdown, update-check dispatch,
  badge failures, and fallback sidecar termination. Use `gateway.log` for the
  gateway process stderr and `app.log` for the desktop wrapper lifecycle.
- On a local desktop, use **Choose workspace opener** in a conversation with
  a workspace to open the folder in an editor, terminal or file manager.
  Hecate remembers the last app that opened successfully. The desktop app
  uses Tauri and the browser uses the local gateway over loopback. The
  launcher stays hidden in the phone layout and on remote runtimes.
- Settings has a desktop-only **Hecate Cloud** section. Account sign-in opens
  Hecate Cloud in the system browser for one-tap explicit approval; there is no
  code to copy back into the app. Signing in alone does not register or expose
  this computer. The separate **Remote access** toggle registers it and
  maintains the outbound relay when the operator explicitly enables that
  access. Turning Remote access off preserves the signed-in account; signing
  out revokes the app session and computer registration. New registrations use
  the operating system hostname unless `HECATE_DESKTOP_HOST_NAME` overrides it.
- The same section has an **Open another Hecate** picker. It contains only
  controllable targets: reachable remote-access computers, hosted runtimes
  that are online or starting, and stopped hosted runtimes that Cloud can
  start. The current computer appears only in **Remote access for this
  computer** and cannot be opened through Cloud back into itself. Offline or
  disabled computer registrations stay out of the picker until they become
  reachable, so an old host record never looks actionable. Opening an
  available entry creates a short-lived browser session and shows that
  runtime's normal Hecate UI in a separate window of the same native app. It
  does not launch or install a second Hecate app. The selected runtime owns
  the conversations, Tasks, and Projects you create there. Remote supervision
  keeps processes, workspaces, and sessions on that runtime.
- If Cloud is temporarily unavailable (`503`) or limiting requests (`429`),
  sign-in polling and connection-list/readiness checks honor its `Retry-After`
  waiting period. Settings shows the temporary condition, keeps the signed-in
  account and the last connection list, and resumes checks automatically.
  Refresh and foregrounding the app do not bypass the waiting period. Pending
  browser approval still expires at its original deadline and can be cancelled.
  Missing or invalid guidance uses 30 seconds; accepted seconds or HTTP-date
  values are bounded to 1 second–24 hours. Starting a runtime, opening a runtime
  browser session, and registering this computer are not automatically replayed
  after a failed request. An actual expired-session response (`401`) still
  requires sign-in again.
- A remote runtime window is incognito and receives no Tauri command
  capability. The native layer keeps the Cloud account bearer, one-time
  bootstrap URL, desktop relay ticket, and server-authored navigation paths out
  of JavaScript. Navigation is limited to the configured Cloud origin and the
  selected connection's exact browser origin returned by Cloud. A window that
  does not reach its expected final origin/path within 30 seconds closes so
  **Open** can establish a fresh session. Some WebView backends report a
  final-origin network error as a completed load; if an error document remains,
  close that window and choose **Open** again. Closing the window discards its
  browser-local state, including unsent drafts or queued prompts, but admitted
  work continues on the selected runtime. Signing out or native account expiry
  closes every remote runtime window and invalidates its parent Cloud session.
- **Settings** in a remote runtime window starts with a **Controlled instance**
  context rather than rendering the opening desktop's Cloud controls. Host-local
  Cloud connection and plugin-registry controls are intentionally hidden there;
  maintenance actions continue to operate on the controlled runtime itself.
- Phone and remote-browser requests execute against this same running Hecate
  and its local projects, conversations, Task Runs, providers, and coding
  agents. Hecate does not copy that state into Cloud or move a live process to
  the phone. The runtime status identifies the laptop being supervised.
- The desktop companion is a single-user personal runtime: authenticated
  remote sessions may launch External Agents with the Codex, Claude Code,
  Grok Build or Gemini CLI login already configured for this operating
  system account. Mistral Vibe remains local only. Credentials and login files stay on the computer and are
  never copied to the phone, but remotely supervised work can use the associated
  account or subscription. Local-only agents such as DeepSeek Harness stay
  unavailable over remote access. Turn Remote access off when you do not want
  authenticated Cloud sessions to start coding agent work on this computer.
- Cloud session and computer credentials are stored in the operating system's
  credential store. `<data_dir>/cloud-connection.json` contains only reconnect
  posture and non-secret account/host identifiers. Credential and reconnect
  state is restored in the background with interaction disabled, so a slow or
  locked credential store cannot delay the local runtime, main Hecate window,
  or open a surprise operating-system password dialog. If macOS no longer
  recognizes the app's code identity, startup treats the Cloud session as
  unavailable and leaves consent to an explicit sign-in action. Debug builds
  use a separate credential namespace and never reuse release credentials.
  The signed desktop app moved to a versioned credential namespace after the
  stable 0.5.0 release, so the first updated launch requires one fresh browser
  sign-in instead of asking for access to a credential created by an older or
  local build. Automatic reconnect keeps both the account and computer-token
  paths non-interactive; if either credential needs attention, Hecate waits for
  an explicit reconnect instead of cleaning up or rewriting Keychain in the
  background.
  When Remote access remains on, the app reconnects after both credential
  restoration and its local runtime are ready on the next launch.
  While running, it also sends heartbeat frames and replaces a connection that
  stops receiving Cloud traffic, so network transitions and Cloud restarts do
  not leave the computer indefinitely marked offline.
- Each desktop launch creates an ephemeral connector secret shared only with
  the loopback sidecar. The connector stamps relayed requests with the signed-in
  Cloud owner, organization, and registered-computer identity; browser headers
  cannot override them. Hecate's Go API then applies its canonical remote route
  policy. Workspace dialogs, local terminal surfaces, shutdown, reset, local
  credential setup, and other local-only operations remain unavailable from a
  phone even though they continue to work in the desktop webview.
- The desktop opens only an outbound WebSocket to Cloud. It does not expose the
  sidecar port to the internet, and neither the per-launch connector secret nor
  Cloud credentials are returned through Tauri IPC to the webview.
- Startup splash fonts are vendored for offline startup; their OFL license
  texts live next to the font files under `tauri/splash/fonts/`.
- Window size and position persistence across launches. Hidden/background
  visibility is deliberately not persisted, so a normal launch never reopens
  as an invisible process.
- Cross-platform CI matrix with PR validation, draft skipping, and run
  cancellation on push.
- macOS bundles signed with a Developer ID Application certificate and
  notarized by Apple on release-workflow runs (any invocation of
  `release.yml` — tag push or manual `workflow_dispatch` — sets
  `inputs.tagName`, satisfying the env gate; missing `APPLE_*` /
  `KEYCHAIN_PASSWORD` repo secrets fail the release). CI verifies the staged
  bundle, exact disk image, exact updater archive, and every updater signature
  against Hecate's checked-in keys before any desktop asset can be published; see
  [`macos-signing.md`](macos-signing.md) for the maintainer-side setup
  and rotation playbook. PR validation builds and Windows/Linux bundles
  remain unsigned by design.
- macOS bundle launch-validated end-to-end: build `.app` + `.dmg`, launch
  the app, confirm the hecate sidecar listens on loopback and `/healthz`
  returns `ok`, then quit and confirm both app and hecate processes exit.
- Linux and Windows bundles build green in CI, including Tauri Rust tests and
  sidecar staging. They have not yet been manually launched on real hardware,
  so treat them as experimental and expect bugs until smoke coverage exists.
- The desktop shell uses local platform typography (macOS system font, Segoe
  UI/Cascadia on Windows, and the installed Linux system font) instead of
  fetching web fonts at launch. That keeps startup offline-friendly and avoids
  a third-party font request.
- Auto-update is active. Each release emits a `latest.json` manifest
  containing signed payload references and signatures as a GitHub Release
  asset. Desktop bundles read GitHub's stable
  `/releases/latest/download/latest.json` route on launch. The status bar has a compact **Updates**
  control; its details dialog shows the installed and available versions,
  publication date, plain-text release notes, progress, and retry guidance.
  The native **Check for Updates…** menu action is safe during startup too:
  Hecate queues it until the console is ready, then opens the same dialog.
  The downloaded package is verified before installation. Release-note text is
  advisory metadata rather than signed payload content, so treat it as useful
  context—not a security assertion. This flow is exercised on macOS; Linux and
  Windows updater behavior still needs real-machine testing. Maintainer-side
  keypair custody and rotation playbook:
  [`desktop-updater-signing.md`](desktop-updater-signing.md).

What doesn't yet:

- No Windows code signing — SmartScreen warns on every install. Real users
  click "More info → Run anyway"; documented in release notes. Authenticode
  - EV cert is roadmap.
- No Homebrew formula or cask yet. A formula would help CLI installation, and
  a cask would help app distribution. macOS now signs+notarizes via
  `APPLE_*` repo secrets; a cask would still be additional polish.
- Remote access requires a Hecate Cloud account, Remote access enabled, and the
  Hecate desktop process running. Closing its main window keeps that process
  and outbound connection available in the tray; explicitly quitting Hecate,
  logging out of the operating-system account, powering off, or sleeping the
  computer makes it unavailable. There is no launch-at-login preference yet,
  so start Hecate once after a restart.
- No launch-at-login preference or deep links.
- Linux and Windows: build-only and currently untested by maintainers. Need an
  actual launch on each platform before claiming they work.

## Roadmap

Three tiers by dependency, not by enthusiasm. Anything in Tier 1 is
"contained code change, do whenever"; Tier 2 needs a decision or a secret
before it ships; Tier 3 is real feature scope that's only worth doing once
the bundle is polished enough to recommend.

### Tier 1 — polish before the next alpha

| Item                                 | Scope                 | Notes                                                                                                                                                                                                                                                                                                |
| ------------------------------------ | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Test the Linux + Windows bundles** | ~30 min per OS        | Download from the current alpha release, install the `.deb` / `.AppImage` / `.msi`, configure a provider, send one chat, quit (confirm the running-work dialog appears while agent work is active), relaunch, confirm config persists. macOS is done; these two are the remaining platform unknowns. |
| **Homebrew distribution**            | Formula/cask decision | Useful for install ergonomics, especially the CLI. Does not remove the need for macOS signing/notarization for the desktop app; treat it as distribution, not trust.                                                                                                                                 |

### Tier 2 — operational gates

| Item                     | Cost / decision     | Notes                                                                                                                                                                           |
| ------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Windows code signing** | EV cert (~$300+/yr) | Lower priority. Reputation builds over hundreds of installs anyway, so signing a low-volume alpha is mostly about removing the SmartScreen warning, not unlocking distribution. |

### Tier 3 — features

| Item                            | Scope  | Notes                                                                                                                                                                       |
| ------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Launch at login**             | ~1 day | Opt-in only. Needs a saved preference and an explicit background-start argument so login does not flash the main window. It cannot wake a sleeping or powered-off computer. |
| **Deep links (`hecate://...`)** | ~1 day | Open specific runs, configure providers from a link. Real value depends on whether such links would appear anywhere — premature today.                                      |

### Skip / reconsider later

- **CSP design.** Real but blocked on the gateway UI not setting a CSP header
  itself. Revisit when the gateway UI grows a CSP.
- **Crash reporting (Sentry / similar).** Premature for an alpha; the
  `gateway.log` capture covers most diagnostics.
- **Mobile store distribution.** Source-buildable iOS/Android companion
  projects now exist. The iPhone companion can opt in to generic APNs alerts
  for approvals and terminal runs, while Android notifications, store
  submission, persistent app sign-in, production APNs credentials, and
  real-device delivery coverage remain release work. See
  [Mobile companion](mobile-app.md).

## Sandbox executor

The desktop app bundles the `hecate` binary. Agent tool calls (`shell_exec`,
`git_exec`, `file_write`) spawn a per-call `sh` subprocess directly from the
gateway with env sanitisation, output cap, and wall-clock timeout applied inline
(Layer 1). On macOS the call is additionally wrapped by `sandbox-exec` (Layer 2) for filesystem and network confinement; `sandbox-exec` ships on every macOS
install so this is automatic.

See [`docs/runtime/sandbox.md`](../runtime/sandbox.md) for the layer model and policy
reference.

## Native smoke test

```bash
just test-tauri-smoke
```

The target builds only the native `.app` bundle, launches the packaged macOS
app, waits for the hecate sidecar to answer `/healthz`, quits Hecate, and
verifies the sidecar process exits. It intentionally skips `.dmg` packaging so
local smoke runs are faster and less vulnerable to temporary disk-image mount
flakes. It is not part of `just verify` because it opens a real GUI app
and is macOS-specific today.

The automated smoke sends an explicit app Quit. It does not exercise
close-to-background or tray restoration; verify those paths manually on each
supported desktop platform.

## Footguns to know

Captured in detail at [`docs-ai/skills/tauri/SKILL.md`](../../docs-ai/skills/tauri/SKILL.md);
the ones likely to bite an operator:

- **Gatekeeper / SmartScreen on first launch.** macOS bundles produced
  by a release-workflow run are required to be signed+notarized — no
  first-launch warning. Pre-signing alpha bundles, fork builds, or releases
  cut before the signing gate landed need
  right-click → Open the first time. Windows is unsigned regardless;
  click "More info" on the SmartScreen warning. Document in release
  notes when shipping an unsigned build.
- **Window close hides; explicit Quit drains.** The red-X and `cmd+W` keep
  Hecate, remote access, and active work running in the tray. Reopen it from the
  tray/status-bar item, the Dock on macOS, or by launching Hecate again.
  `cmd+Q`, the application-menu Quit, and tray **Quit Hecate** use the graceful
  shutdown path. If agent work is in flight, a native confirmation dialog
  appears ("X tasks still running. Quitting Hecate will stop them.") with Quit
  anyway / Keep running. On confirm — or when there is no active work — the
  gateway drains via `POST /hecate/v1/system/shutdown` (the same code path as
  `SIGINT`/`SIGTERM`) before the app exits, so MCP subprocesses are torn down
  cleanly and no Task Run or Chat Turn is left stuck in `running`. If the
  platform cannot create a tray icon, closing the main window falls back to
  this graceful Quit path rather than leaving an unreachable hidden process.
- **Reset local data is unavailable while the app is running.** Settings →
  Maintenance → Danger zone shows the action disabled. Quit Hecate completely
  from the application or tray menu—closing its main window is not enough—
  before removing or replacing its platform data directory; the reserved
  `POST /hecate/v1/system/reset-data` route returns `409 conflict` without
  deleting anything until runtime-wide writer quiescence exists. Back up the
  directory first if you may need provider setup, chats, tasks, or project
  coordination state later.
- **Data dir is platform-specific.** Settings saved on macOS don't migrate
  to a Linux build of the same version. Multi-machine users keep separate
  config per platform.

## Why we keep `//go:embed` instead of `frontendDist`

The default Tauri pattern is to point `frontendDist` at the UI build output and
let the webview load files directly. We don't, on purpose: the gateway serves
the UI from the same origin as the API, which keeps browser same-origin
enforcement intact. Splitting them would be a meaningful refactor for ~13 MB of
disk savings. Full rationale in the agent skill doc.
