# Mobile app

Hecate has source-buildable iOS and Android projects under
[`tauri/`](../../tauri/). The mobile app is a Cloud client, not a phone port of
the local runtime: agents, workspaces, provider credentials, and subprocesses
continue to run on a hosted Hecate runtime or a computer where Hecate desktop
is running with Remote access enabled. Its main window may be visible or hidden
in the system tray. The phone selects one of those Hecate instances and opens
its Teammates workspace, projects, tasks, approvals, and live activity.
The selected runtime stores conversation history and manages the workspace.

## Open your teammates

1. Tap **Sign in with Hecate Cloud** and approve the request in your
   browser. If you return before approving, use **Open sign-in again**
   to resume or **Cancel** to start over.
2. Under **Your instances**, choose the computer or hosted runtime that
   has your teammates. Each instance keeps its own conversations and projects.
3. Use **Instances** to switch. Open **Settings** from the chooser to
   manage notifications or sign out.

If the app process restarts, sign in again. Your work stays on the instance.

## What the app can do

The native shell can:

- open Hecate Cloud sign-in in the system browser for explicit approval;
- keep the resulting `happ_` app session in native process memory, never in the
  shell's JavaScript or a URL;
- list active hosted runtimes and the signed-in owner's remote-enabled desktop
  hosts, refreshing reachability every ten seconds while the app is visible;
- start a stopped Cloud-managed hosted runtime, then refresh its authenticated
  health until it becomes available;
- present those instances as the signed-in home, with account, notification,
  and security details kept in a separate Settings view;
- request iPhone notification permission only after an explicit in-app action,
  register that installation with Hecate Cloud, and alert for approval requests
  and finished or failed runs;
- ask Cloud for a short-lived, single-use browser bootstrap; and
- navigate the app WebView through that bootstrap to the selected Hecate UI,
  where a persistent **Instances** action returns to the chooser. Runtime roots
  open on Teammates.

The phone app and narrow browser windows share four tabs. Use **Teammates**
for conversations, **Projects** for shared work and **Tasks** for runs.
**More** opens Connections, Observability, Usage and Settings. **Inbox**
stays at the top for approvals, including in landscape. Wider browser
windows show the full navigation on the left. **Instances** belongs to
the mobile app only.

When **Inbox** says **Waiting for you**, tap it and select a request.
Hecate brings the matching task action or coding agent permission into
view. Close the permission dialog to decide later. **Cancel approval**
ends the request.

<p>
  <img src="../screenshots/teammate-inbox.png" width="260" alt="Inbox showing a coding agent’s file write request in the Release notes conversation">
  <img src="../screenshots/teammate-approval.png" width="260" alt="The matching request to edit RELEASE.md with Allow once selected">
</p>

In **Tasks**, open **All tasks** next to **New task** to filter the list.
**Needs attention** shows failed tasks and pending approvals. **Scheduled**
includes paused schedules. **Conversations** shows tasks started from
conversations. If a task is already open, tap **Tasks** in its header to
return to the list.

<img src="../screenshots/tasks-mobile.png" width="260" alt="The Tasks list in a narrow browser with All tasks and New task on the same row">

Under **Settings → Appearance**, choose **System**, **Light** or **Dark**.
System follows your device as it changes. The app or browser remembers
your choice locally for this Hecate address.

In a conversation with a workspace, tap **Workspace changes** to browse
files and review changes. The mobile app and phone layout in a browser
hide shortcuts that open desktop editors, terminals or file managers.

The iOS and Android shells never bundle or start the Go sidecar. Desktop-only
plugins, menus, updater behavior, workspace launchers, and process controls are
compiled out of mobile builds. Once connected, Hecate's existing remote route
policy keeps local-only operations unavailable.

## Starting a conversation

Open **Teammates** and choose what powers Hecate on the connected instance.
**Back to teammates** returns to the list. Tap a name to resume work.
Use **…** for that teammate’s profile, conversation history and **New
conversation**. Search finds both teammates and conversations in this scope.
On a phone, open a saved conversation to read the latest replies. Tap
**Message** when you want to bring up the keyboard and reply.
Press Return for a new line and tap **Send** to send the message.
In the mobile app, turning the phone closes the keyboard and keeps your
draft. Tap **Message** again to continue writing.

- **Coding agent** uses an app installed on the selected Mac or hosted runtime.
  It uses its own credentials and needs no separate model provider. Review the
  app in **Connections**, then select it and choose a trusted folder. The
  picker offers project roots and recent in-place session folders. You can
  also enter an existing absolute path on that host. The agent can read or
  edit files there.
- **Cloud model** opens the provider catalog. Choose a model with tool
  support to message Hecate without a project or folder. In a project,
  choose a roster member. Reopen the conversation to continue with the same
  files in the managed workspace.

In an open conversation with Hecate, tap **+** beside the message field to
attach files or choose an available action. Try **Remember privately** to
review a lesson before saving it. In a project, **Work toward a goal** opens
goal setup. Select **Draft a project plan**, describe the work, then tap
**Draft plan** to review the proposal in Projects. No model is required for
this step. **Summarize older messages** is available with an empty draft in
longer conversations. When there are no actions to show, **+ Files** opens the file
picker directly.

## Sign-in and connection security

The native client sends a random app token to Cloud once over HTTPS, and Cloud
stores only its hash. Cloud returns a ten-minute authorization ID and a
same-origin `/desktop-login` approval URL. A non-secret `request` query repeats
the authorization ID so every attempt loads a fresh browser document instead
of reusing an earlier Safari tab. Its fragment contains that authorization ID,
a bound one-time browser ticket, and the `mobile` client marker. The native
layer validates the exact origin, path, query, fragment shape, identifier,
ticket, and client marker before opening the system browser. The browser ticket
never enters the query or referrer, and there is no verification-code or
copy-code flow.

While authorization is pending, the validated approval URL remains in native
memory so **Open sign-in again** can retry the browser handoff without exposing
the URL or ticket to the local HTML/JavaScript shell. Cloud atomically consumes
the matching transaction and one-time browser ticket before enabling the app
session. The native client then polls Cloud with the bearer token, but the
browser and local HTML/JavaScript shell never receive that token.

If Cloud returns temporary unavailability (`503`) or rate limiting (`429`),
the native client honors `Retry-After` before further authenticated reads.
The chooser keeps the last connection list and your sign-in. While it is
visible, it shows a countdown and checks again when the wait ends. Manual
refresh, returning to the foreground, and the browser-approval
callback cannot bypass that pause. Pending sign-in remains cancellable and
keeps its original expiry. An actual expired-session response (`401`) still
clears sign-in. Retry guidance accepts seconds and HTTP dates, bounded to
1 second–24 hours, with a 30-second fallback for missing or invalid values.
Runtime starts and one-time browser sessions are never automatically replayed;
background push-registration reconciliation is also paused during the cooldown.

When a hosted runtime is opened, the native layer requests a 60-second,
single-use continuation bound to the app session, actor, organization, target
path, and a durable nonce. The app navigates its own WebView to that
same-origin continuation. Cloud sets a separate HTTP-only browser cookie and
re-authorizes the runtime before redirecting. The app bearer is never put in
the WebView, runtime request, log, or response body.

The mobile WebView uses private browsing where the platform supports it, and
the native shell clears WebView browsing data on app start and sign-out. On
Android, that includes an explicit, completion-checked clear and flush of the
platform WebView cookie store. This keeps the derived runtime cookie aligned
with the memory-only app session on both platforms.

Desktop-host discovery returns no host credential or pre-minted relay ticket.
Cloud creates the relay session only after the operator chooses that host.

The selected runtime exposes a normal link to the internal
`hecate-mobile://connections/` address. The native shell intercepts only that
exact address and navigates back to the packaged startup page it captured at
launch. It does not accept a caller-provided return URL, add remote Tauri
permissions, reuse an expiring bootstrap URL, or expose the app bearer. The
Cloud app session remains in native memory, so the reloaded chooser can fetch
the current instance list without another approval.

## iPhone run notifications

In Hecate, open **Settings** and choose **Turn on notifications**.
If access is blocked, tap **Open iPhone Settings**. If the main Settings
screen opens, go to **Apps → Hecate → Notifications** and turn on
**Allow Notifications**. On older iOS versions, search Settings for Hecate.
Return to Hecate to check the status and finish turning notifications on.
See [Apple’s notification settings guide](https://support.apple.com/en-us/120681).

Run notifications are opt-in and iOS-only in this slice. The native bridge asks
for alert, sound, and badge permission, obtains the APNs device token, and hands
it directly to Rust. Rust posts the lowercase token, the signed build's APNs
environment, and a stable `hpi_` installation identifier to
`POST /api/v1/app/push-devices`. The APNs token, installation identifier, Cloud
push-device id, and app bearer never enter the WebView, a URL, or a log.

The installation identifier is 32 random bytes stored in the iOS Keychain with
`WhenUnlockedThisDeviceOnly` accessibility. The non-secret Cloud push-device id
and the operator's on/off preference are stored in native user defaults so
notifications can remain active when the app process exits. The APNs token and
account details are never persisted by the app. After a later sign-in the app
registers again, allowing Cloud to update token rotation in place.

Turning notifications off unregisters locally immediately. If the app is
signed in, it also deletes the Cloud push-device record. If Cloud is temporarily
unreachable, the native device id remains only as a pending cleanup marker and
the next authenticated reconciliation retries the delete. Explicit sign-out
attempts that delete before revoking the app session. Merely terminating the app
does not sign out or disable background alerts.

APNs payloads contain only an opaque notification id and a generic event kind.
The app never treats either as authorization or forwards either to JavaScript.
A tap foregrounds the current signed-in root, whose normal visibility refresh
loads live state; a signed-out app remains on sign-in. Resource-specific deep
links are intentionally not part of this version.

## Honest alpha limits

- App sign-in is memory-only. Restarting a terminated app process requires
  approval again; persistent sessions need a reviewed Keychain/Android
  Keystore implementation.
- Android FCM notifications and resource-specific notification deep links are
  not implemented yet.
- There is no general offline mutation queue. Chat submissions already have a
  client request ID, but other writes and attachment uploads do not yet share a
  safe idempotency contract.
- A desktop-host connection works only while the Hecate desktop process is
  running and Remote access is enabled. Closing the desktop window keeps it
  available in the tray; explicitly quitting Hecate takes it offline. The
  phone cannot wake a sleeping or powered-off Mac or launch its desktop app.
- Only organization owners and admins can start hosted runtimes managed by
  Hecate Cloud from the app. Manually registered runtimes must be started by
  their own operator.
- Store signing is wired but still requires maintainer-owned Apple and Google
  credentials. Store metadata, privacy disclosures, signed store-delivery CI,
  and real-device smoke tests remain release gates. Unsigned iOS Simulator and
  Android debug compilation already run in pull-request CI and before a tagged
  release publishes public artifacts.

## Build prerequisites

Install the normal Tauri/Rust dependencies, Node.js 20 or newer for the
checked-in Xcode and Gradle build hooks, plus the mobile toolchains:

- iOS: full Xcode, an iOS Simulator runtime matching the selected SDK,
  CocoaPods, XcodeGen, `libimobiledevice`, and Rust targets
  `aarch64-apple-ios` and `aarch64-apple-ios-sim`. With Xcode 27, install
  Rust's LLVM tools before building so Swift plugins link correctly.
- Android: Android SDK Platform 36, Build Tools 35/36, NDK
  `29.0.14206865`, the four Android Rust targets, and Java 21. Java 26 is too
  new for the generated Gradle 8 build.

The generated Xcode and Gradle projects are checked in under
`tauri/src-tauri/gen/apple` and `tauri/src-tauri/gen/android`. Do not rerun
`tauri ios init` or `tauri android init` casually: regeneration overwrites
project-level fixes, including the explicit repository-local Tauri CLI paths
used by Xcode and Gradle.

Compare the SDK version with the installed runtimes. If the matching
runtime is missing, install it in Xcode → Settings → Components.
An older runtime can still run the app after the build.

```bash
xcrun --sdk iphonesimulator --show-sdk-version
xcrun simctl list runtimes
rustup component add llvm-tools
```

Build the unsigned iOS Simulator app:

```bash
just tauri-ios-build-debug
```

Build an Android arm64 debug APK:

```bash
export JAVA_HOME=/path/to/jdk-21/Contents/Home
export ANDROID_HOME=/path/to/android-sdk
export NDK_HOME="$ANDROID_HOME/ndk/29.0.14206865"
just tauri-android-build-debug aarch64
```

Outputs:

- iOS Simulator:
  `tauri/src-tauri/gen/apple/build/arm64-sim/Hecate.app`
- Android:
  `tauri/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`

These commands build only the mobile Cloud companion. They do not build or
stage the desktop Go sidecar.

## Mobile CI

Relevant pull requests must pass both mobile compilation jobs in
`.github/workflows/_tauri-mobile-shared.yml`:

- an unsigned Apple Silicon iOS Simulator `.app` on macOS;
- an arm64 Android debug APK on Ubuntu.

The same reusable workflow runs as the first tagged-release preflight. A broken
mobile target therefore blocks Go, Docker, and desktop artifacts from being
published. Neither job receives Apple or Google signing credentials.

For a downloadable test build, dispatch `tauri-mobile-build` from the Actions
tab. Its artifacts are retained for seven days. The iOS artifact is
simulator-only; the Android artifact is debug-signed by the ephemeral CI runner
and may be sideloaded, but neither is a store-release artifact.

## Store identity and signed builds

The mobile companion uses the permanent identifier `sh.hecate.mobile` on both
iOS and Android. Desktop keeps `sh.hecate.app`; do not reuse the desktop ID when
registering either mobile store record.

For iOS, register `sh.hecate.mobile` in the Apple Developer portal, configure
the matching App Store Connect app and provisioning profile, sign in to the
correct account in Xcode, and enable Push Notifications for that identifier.
The checked-in project declares the Push capability and binds the debug
configuration to `development` and release to `production`. Code signing still
fails closed if the selected profile does not carry the matching entitlement.
The direct commands below repeat the value as an explicit build-setting
override so the intended signing environment is visible at the call site.

For a development build installed on a connected iPhone:

```bash
export APPLE_DEVELOPMENT_TEAM=<Apple team ID>
export IPHONE_UDID=<device identifier>
cd tauri/src-tauri/gen/apple
xcodebuild \
  -project hecate-app.xcodeproj \
  -scheme hecate-app_iOS \
  -configuration debug \
  -destination "id=$IPHONE_UDID" \
  DEVELOPMENT_TEAM="$APPLE_DEVELOPMENT_TEAM" \
  HECATE_APNS_ENVIRONMENT=development \
  -allowProvisioningUpdates \
  build
```

For an App Store or TestFlight archive, pass `production` explicitly:

```bash
export APPLE_DEVELOPMENT_TEAM=<Apple team ID>
cd tauri/src-tauri/gen/apple
xcodebuild \
  -project hecate-app.xcodeproj \
  -scheme hecate-app_iOS \
  -configuration release \
  -destination 'generic/platform=iOS' \
  -archivePath build/hecate-app_iOS.xcarchive \
  DEVELOPMENT_TEAM="$APPLE_DEVELOPMENT_TEAM" \
  HECATE_APNS_ENVIRONMENT=production \
  -allowProvisioningUpdates \
  archive
```

An arbitrary exported shell or scheme environment variable is not an Xcode
build setting and must not be used to select APNs. The checked-in configuration
values, or an explicit `xcodebuild` assignment, drive both Info.plist and the
signed entitlements. Automatic signing can update the profile only when the
Apple account has authority for the Push-enabled identifier; otherwise
provisioning remains an explicit release blocker.

The existing release export places the IPA at
`tauri/src-tauri/gen/apple/build/arm64/Hecate.ipa`. The
checked-in privacy manifest records the app-container file timestamp access
used by the native shell. The generated Info.plist also declares microphone and
speech-recognition purpose strings and that the app uses no non-exempt
encryption. These bundle declarations do not replace the privacy policy or App
Store privacy answers for account information and user content handled by
Hecate Cloud.

For Android, create a Play upload key, copy
`tauri/src-tauri/gen/android/keystore.properties.example` to the ignored
`keystore.properties`, and replace every placeholder. Keep the keystore itself
outside the repository and back it up separately. Then build the signed AAB:

```bash
export JAVA_HOME=/path/to/jdk-21/Contents/Home
export ANDROID_HOME=/path/to/android-sdk
export NDK_HOME="$ANDROID_HOME/ndk/29.0.14206865"
just tauri-android-build-release
```

The AAB lands at
`tauri/src-tauri/gen/android/app/build/outputs/bundle/universalRelease/app-universal-release.aab`.
The first Play upload is intentionally manual so Google can bind the package
name and upload certificate to the new app record.

## Cloud configuration

Cloud must configure a dedicated app-browser ticket signing secret before
runtime opening is enabled:

```text
HCLOUD_APP_BROWSER_TICKET_SECRET=<at least 32 random characters>
HCLOUD_APP_BROWSER_TICKET_TTL_SECONDS=60
```

Cloud must also configure APNs provider credentials and a 32-byte device-token
encryption key before registration succeeds. Cloud returns a safe 503 response
when APNs is intentionally not configured; see the Cloud deployment runbook for
the current `HCLOUD_APNS_*` variables.

Use a key distinct from runtime and desktop-relay secrets. Keep the console URL,
cookie domain, runtime host suffix, and secure cookies configured for the
console and wildcard runtime hosts. The mobile shell defaults to
`https://console.hecatehq.com`; loopback HTTP is accepted only for development.
