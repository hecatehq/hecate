# GitHub App connection

## Connect your GitHub account

1. In **Connections → GitHub**, choose **Connect GitHub** (or **Open GitHub
   in Cloud** if your runtime already has a separate App). This opens the
   [personal GitHub view](https://console.hecatehq.com/console?view=github)
   in Hecate Cloud. Sign in if needed. On mobile and in a remote desktop
   window, copy the displayed address into your browser.
2. Choose **Connect GitHub** in Cloud. Select the account and installation.
   If necessary, install Hecate on GitHub for only the repositories you need.
3. Select and save the repositories in Cloud. Pick a repository and enter
   the pull request number to inspect its current head and checks.

The managed connection belongs to your Cloud user, not your whole organization.
No App private key is needed. Inspection and disconnect happen in Cloud. A
browser handoff does not configure the local runtime, supply credentials to
agents or import results into Chat. If Cloud says the integration is
unavailable, the Cloud operator needs to enable the managed App first.

```mermaid
sequenceDiagram
    participant Operator
    participant Hecate
    participant Cloud
    participant GitHub
    Operator->>Hecate: Connect GitHub
    Hecate->>Cloud: Open fixed personal view in browser
    Operator->>Cloud: Sign in and authorize account
    Cloud->>GitHub: Verify user and installation access
    Operator->>Cloud: Save repositories and inspect one PR
    Cloud->>GitHub: Recheck access and read current checks
    Cloud-->>Operator: Show evidence in browser
```

## Optional self-managed runtime App

Only use this path if the runtime operator wants to provide a separate App
to trusted runtime users. It is independent of the personal Cloud connection.
Opening Connections reads local configuration only. Inspection is an explicit
network action and does not invoke an agent or charge a model provider.

1. Register a GitHub App with repository permissions **Checks: read**,
   **Commit statuses: read**, and **Pull requests: read**. GitHub includes
   **Metadata: read**. Webhooks are not needed for this inspection feature.
2. Install it on selected repositories. Keep its private key outside agent
   workspaces, readable only by the runtime operator. Never paste it into chat.
3. Configure the runtime and restart it:

   ```dotenv
   HECATE_GITHUB_APP_CLIENT_ID=your-app-client-id
   HECATE_GITHUB_APP_INSTALLATION_ID=your-installation-number
   HECATE_GITHUB_APP_PRIVATE_KEY_FILE=/host/secrets/github-app.pem
   HECATE_GITHUB_REPOSITORIES=owner/repository,owner/another-repository
   ```

All four settings are required together. The allowlist accepts exact
`owner/repository` names, not URLs or wildcards. The private key must be an
unencrypted RSA PEM key (PKCS#1 or PKCS#8), 2048–8192 bits, at most 64 KiB,
at an absolute path to a regular file (not a symlink or special file).
GitHub Enterprise Server is not supported by this first connection contract.
On Unix, the key must have no group or other permissions (use mode `0600`).
The local App is unavailable in hosted runtimes and through remote access to
a desktop. Use the personal Cloud flow instead. The local allowlist identifies
repositories by name; review it after a rename, deletion or transfer.

**Configured** is not a successful authentication claim. The runtime reads the
key and verifies repository access only when you press **Inspect pull request**.

### Inspect through the runtime

Enter a URL such as `https://github.com/owner/repository/pull/123` without query
parameters or a fragment. Hecate requests a short-lived token restricted to
that one repository and read-only permissions, verifies the returned scope,
and reads the PR's head commit, check runs, and commit statuses. It rechecks
the PR head and base before returning, so a concurrent push requires a refresh.

The panel shows at most 100 check runs and 100 commit statuses. Larger sets are
explicitly **incomplete**, never passed. If a check name or status context is
blank after Hecate shortens and cleans it for display, inspection fails.
The panel distinguishes **No checks have been reported** and **All reported
checks were skipped or neutral** from **Reported checks passed**. The last
message requires at least one passing result. This snapshot does not prove
that required checks exist, branch protection is satisfied, or merging is allowed.

Inspections have a 30-second overall deadline, bounded responses, and two
concurrent slots. The runtime attempts to revoke each token when inspection
settles; if that cleanup fails, GitHub's expiry remains the backstop. Tokens,
private keys, and raw upstream error bodies never enter API results, agent
prompts, tool environments, or Hecate persistence. Inspection results remain in
the open UI component only, not browser storage. Existing HTTP access tracing
still applies; this is not a no-metadata network mode.

This connection does **not** yet attach a PR to a Task, monitor CI, read job
logs, launch repairs, publish commits, rerun checks, or merge. Those require
separate explicit execution and retry contracts. A passing panel must not be
used to bypass independent review or repository protection.

```mermaid
sequenceDiagram
    participant Operator
    participant Hecate
    participant GitHub
    Operator->>Hecate: Inspect allowed PR URL
    Hecate->>GitHub: App JWT, one-repository read-only token request
    GitHub-->>Hecate: Scoped installation token
    Hecate->>Hecate: Verify repository and permission scope
    Hecate->>GitHub: Read PR, exact-head checks and statuses
    Hecate->>GitHub: Recheck PR head and base
    Hecate->>GitHub: Revoke temporary token
    Hecate-->>Operator: Bounded snapshot or actionable error
```

See GitHub's [App authentication guide](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)
for installation and token details.
