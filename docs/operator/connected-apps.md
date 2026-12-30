# Gmail, Google Calendar and Slack

A teammate can work through its own accounts. You can also let a specific
teammate ask to read your account. For example, Hecate can check a Slack
conversation you can see, draft an update and post it as its own bot.
The read and the post are two separate decisions.

## Connect an account

1. On the local runtime, open **Teammates → No project** and choose **…**
   beside Hecate or a named teammate. Open **App access** and select an app.
2. Choose **Add Slack bot** or **Add teammate account** for the teammate's
   identity. For optional personal reads, choose **Add my account**.
   Enter the [credentials](#credentials) in this form.
   Keep them out of messages, instructions and files.
3. Choose **Save account**. Access starts off. Enable only the actions
   this teammate needs, then choose **Save access**. Connecting your own
   account once lets you grant **Ask to read my account** separately in
   each profile.
4. Start a personal conversation with a tool-capable cloud or local model
   and a [work policy](#if-an-app-is-missing) that permits the operation.
   Ask for a read first. For example, replace the example ID below with a
   channel ID from your Slack workspace.

> Use your bot account to read C12345678. Summarize the last few messages
> and draft a reply here.

You can also set up accounts together in **Settings → App accounts →
Manage accounts**. Choose **Me · read only**, **Hecate** or a named
teammate before entering credentials. Each owner has one slot per app.
Saving checks the credential format locally. The first permitted request
is when the app can confirm the account, scopes and access to the resource.

## What each account can do

| App             | Teammate account                                                                                     | Your account                                                                 |
| --------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Slack           | Read up to 10 recent messages or post plain text in a channel with a `C` ID.                         | Read up to 10 recent messages from a conversation with a `C`, `G` or `D` ID. |
| Gmail           | Search up to 5 message previews or send a plain-text email to one address.                           | Search up to 5 message previews.                                             |
| Google Calendar | List up to 10 events in a time range or create a timed event without guests on the primary calendar. | List up to 10 events on your primary calendar.                               |

The two identities have independent permissions. A failed request never
switches accounts. Hecate has no tool for sending or creating as you.
Always use a dedicated account for a teammate. In particular, if you
supply your own Google credentials in a teammate slot, Google will see
that teammate's actions as yours. Hecate cannot infer who owns a Google
token from the text you enter.

## Review a request

Every read using your account and every send, post or event creation
pauses for approval, including under a permissive work policy. Choose
**Review** in the conversation or find the app action in **Inbox** on
the local computer. Open the request and check the account, channel ID,
query, recipient, time range and full text as
applicable. Closing the review leaves it pending. **Reject** stops the
run. Approving covers only the displayed action. To approve, use the
local address on the computer running Hecate. If the teammate is missing
in Inbox, open the original conversation to review the request.

For example, try “Check my primary calendar for tomorrow afternoon, then
suggest two free times here.” Check the dates and timezone offsets before
approving. A teammate can read its own account without a prompt if both
its profile and the work policy permit that. Use a policy that requires
approval if you want to review those reads too.

## Credentials

### Slack

Create or use a [Slack app](https://docs.slack.dev/quickstart/), configure
OAuth scopes and install it in the intended workspace. Reinstall after
changing scopes if Slack requires it. Follow the workspace's administrator
approval process.

- For a teammate use a [bot token](https://docs.slack.dev/authentication/tokens/)
  (`xoxb-`). Invite the bot to the channel. Grant `channels:history` for
  public channel reads, `groups:history` for private channel reads and
  [`chat:write`](https://docs.slack.dev/reference/methods/chat.postMessage/)
  for posts. Use separate Slack bot identities for distinct teammates.
  Sharing one token makes them appear as the same bot.
- For yourself use a user token (`xoxp-`) with only the
  [history scopes](https://docs.slack.dev/reference/methods/conversations.history/)
  you need. These include `channels:history`, `groups:history`, `im:history`
  and `mpim:history`. Hecate does not need a user posting scope.

Supply the conversation ID. Hecate makes requests during
a conversation. It does not listen for Slack mentions, join channels,
send direct messages or renew expiring Slack tokens.

### Google

Enable the corresponding API in your Google Cloud project and authorize
the intended Google account using a trusted OAuth client. See
[Google's installed app OAuth guide](https://developers.google.com/identity/protocols/oauth2/native-app).
This version accepts existing credentials. It does not open a Google
sign-in window.

- **Temporary access token** works until it expires.
- **Refresh credentials** takes a matching client ID, client secret and
  refresh token. Hecate obtains an access token from Google when needed.

Use the smallest scopes that cover the actions. Prefix each name below
with `https://www.googleapis.com/auth/`.

| Service                                                                                          | Reading                          | Additional access for the teammate                                                                                                          |
| ------------------------------------------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| [Gmail](https://developers.google.com/workspace/gmail/api/auth/scopes)                           | `gmail.readonly`                 | `gmail.send` for sending                                                                                                                    |
| [Google Calendar](https://developers.google.com/workspace/calendar/api/v3/reference/events/list) | `calendar.events.owned.readonly` | `calendar.events.owned` covers both reading and [creating](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) |

## If an app is missing

- Open a native personal conversation without a shared workspace.
  Project conversations, scheduled work, coding agents and remote
  runtimes do not get these tools. Both conversations lose access when
  you reuse files from an earlier conversation. Start with a new workspace.
- If an older conversation still lacks app tools, start a new personal
  conversation. Hecate can recover a reply from a Task created before
  it recorded the teammate ID. That Task cannot use connected apps.
- Check **App access** in the profile. Check the owner in **Settings →
  App accounts**. A saved account and a permission are both required.
- Review **Settings → Work policies**. A teammate created from instructions
  starts with network and writes off. Apps require **Allow network**.
  Sending or creating also requires a policy that permits writes
  (**Allow workspace changes**). This broadens workspace access too.
  A policy blocking approvals prevents actions that need one.
  Existing conversations keep their original policy. Start a new
  conversation after changing it.
- If the profile shows **Reset access**, saved permissions could not be
  decrypted. Restore the [original key](security.md#secrets-and-local-state)
  if available. Otherwise, choose **Reset permissions**, replace any
  unreadable credentials in Settings and grant access again.
- If the service denies a request, check token expiry, account, scopes
  and channel membership. If a write has an unknown outcome, check the
  destination before requesting another attempt.
- For work that may wait for approval across a restart, save your model
  connection in **Connections**. Hecate can recognize an unchanged saved
  connection. If an environment variable supplies the key, Hecate
  cannot verify the original connection after a restart or a reload
  of the provider list. Even editing another connection can trigger
  a reload. Save the key in Connections for future requests. Check
  the destination before requesting a fresh review.
- Upgrading from a development build can leave an older app request
  for a saved local model without a reliable record of how it connected.
  Hecate stops that request. Check the linked Task and the destination,
  then send a new request if needed. Your saved model stays configured.
- A model reply can fail after a message was sent or an event created.
  Check the app action in **Tasks** and the destination. Never repeat a
  confirmed write just to get a reply.

## Remove access and protect data

Turn off a permission in the profile and save it. To change the account,
open **Settings → App accounts**, choose the owner and app, then
**Replace credentials** or **Disconnect**. Either action invalidates the
permissions tied to that account, including personal reads across all
teammates for **Me**. Review pending requests again after any change.
An action already sent to a service cannot be recalled here. Revoke the
token at the service to invalidate it outside Hecate.

The [local encryption key](security.md#secrets-and-local-state) protects
saved credentials and grants. SQLite and Postgres retain them across
restarts. Memory storage is temporary. The API returns status and
revisions only. The runtime supplies credentials directly to the app.

Reads send selected content back to the model that requested it.
If you replace the connection, ask for a new read. Hecate stops a
pending handoff if the connection changes.
Cloud models can receive private data. Hecate omits raw read results from
saved tool results, but the model can quote them in answers or later
actions. Queries, outgoing messages and review details can remain in the
task record. Review sensitive material before sharing history, exports
or screenshots.
