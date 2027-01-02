# Chat sessions

Open **Teammates** to [start with Hecate](#personal-teammate-conversations).
You can ask your first question without creating a teammate or project.
Choose a name in the sidebar for another teammate. For a shared project
conversation, [choose a roster member](#project-teammate-conversations).

All chat persistence in Hecate today goes through chat sessions under
`/hecate/v1/chat/sessions`. The same store backs two session-owner categories
in the Teammates workspace: Hecate-owned chats and supervised coding agent
sessions (Codex, Claude Code, Grok Build, Gemini CLI, DeepSeek Harness or Mistral Vibe).
Hecate-owned chats can contain
direct-model turns and task-backed tools-on turns with a backing `agent_loop` task — see
[agent-runtime.md](agent-runtime.md) for the runtime.

Every admitted Chat turn has a stable `turn_id`. Its user and assistant
messages carry that same identity, and assistant context packets repeat it in
`refs.turn_id`. A task-backed turn additionally carries `task_id` and `run_id`,
where `run_id` identifies the backing Task Run. Direct-model and coding agent
turns do not have a Task Run and therefore do not use `run_id`. Consumers must
not infer a Turn identity from `run_id` when `turn_id` is absent.

When a reply says **Waiting for approval**, review the request before
continuing. A new text message can queue while you decide. If an attachment
is still being processed, new text stays in the composer.

For a pending approval or a completed reply, open **Message details** to
see the linked Task Run, trace, timing, reported usage and context when available.
You can also inspect raw agent output or copy the turn's debug bundle there.
Review a bundle before sharing it because it includes your prompt and reply.
File changes, approvals, live activity and failure notices stay in the conversation.

A conversation stays with the agent that started it. If you uninstall a
supported coding agent, its conversations still appear in history. If Hecate
drops support for an agent, its conversations disappear from history and
old links stop opening them. The stored records stay intact. Start a new
conversation to work with another agent.

## Teammate profiles

Under **No project**, choose **… → App access** to
[connect Slack, Gmail or Google Calendar](../operator/connected-apps.md)
to Hecate or a named teammate. Each profile has its own permissions.
Personal reads and outgoing actions open a review in the conversation
and in **Inbox**. Only native conversations with a private workspace,
tools enabled and network permission can use these apps.

Open **Teammates** at `/teammates`. Existing links such as
`/chats?chat=…&message=…` still work for listed conversations. The sidebar puts teammates above history.
Search covers names, profiles and conversations in the selected scope.
Coding agent conversations stay in history with their original app.

Select a name to resume a conversation. A single thread waiting for you
takes priority, followed by work in progress, then the active or last
visited conversation and finally the latest one. When several threads
need the same attention, or there is no thread to resume, the profile
opens so you can choose. Selecting a name never creates work.

Use **…** beside a name for the profile, earlier conversations and
**New conversation**. Use **All teammates** to expand a long directory.
Opening or searching the list does not send messages or read private lessons.

When you return to an open conversation, the sidebar shows its project
or **No project**. You can keep a different project selected in **Projects**.
To switch in **Teammates**, expand **Projects** in the sidebar and choose a
project. Reopen the original conversation to continue an unsent text draft.

- **No project** shows the built-in Personal teammate and the runtime's
  named teammates. The built-in assistant appears as **Hecate**. Use
  **New teammate** to create someone else, or open a named
  profile and choose **Edit teammate**. Changes apply across the directory,
  not just to one project. They don't rewrite existing conversation snapshots.
  If a save can't be confirmed, close the form and check the refreshed list
  before trying again.
- **Inside a project**, the sidebar shows the current roster. Manage membership
  and responsibilities in [Projects](../operator/projects.md#teammates-and-project-rosters).
  Expand **Current work** to check recurring responsibilities and active
  assignments among the latest 30 project tasks. Open a task for its full details.
- Check the work policy and workspace before choosing **New conversation**.
  To continue instead, choose a conversation in the profile. The list uses
  already loaded summaries. In a project it shows threads started with this
  teammate under the current membership, not every thread they joined.

When you reopen a conversation, you can read the thread and draft a reply
while **Loading models…** is visible. Hecate checks the saved selection
before enabling **Send**. If your saved model is missing or lacks tool
support, choose another model or open **Connections** to check it.
Your draft stays in place.

Opening a profile doesn't start work or read conversation transcripts.
Expand work history or private memory to review experience in the selected
scope. Saving a lesson doesn't send a message or approve its use in a turn.
Review recall separately in the composer.

### Create a teammate from instructions

1. Under **No project**, choose **New teammate**. Describe the job, for
   example “Compare release notes with merged changes and flag omissions.”
2. Give the teammate a name and check the connection and model. If none
   appears, add a cloud or local model that supports tools in **Connections**.
   A coding agent can power Hecate directly. Named teammates use native models.
3. Choose **Create teammate**. Saving starts no work. If the response is
   lost, **Retry save** checks the same request without creating duplicates.

Hecate saves the instructions and model defaults in a new read-only Work
policy. Tool calls need approval. Browser access and tool network access
are off. Open **Settings → Work policies** to change instructions later.
Start a new personal conversation to use the changes.

To reuse an existing policy or just save a name and description, choose
**Use a saved profile or set up later**. The description helps you find
the teammate. Only policy instructions guide the model.

### Reuse files in a new conversation

To pick up yesterday's draft without carrying over the discussion:

1. In **Teammates**, open the same teammate in the same project
   (or **No project**).
2. Under **Workspace**, select **Reuse files from…** and check the title and
   time. The picker offers completed conversations started with that teammate
   under the current membership. If the run changed, refresh and choose again.
3. Check the work policy and choose **New conversation**. No work starts until
   you send a message. Ask the teammate to read the file you want to continue.

**Shared files** means live edits, not a copy. Edits and discards affect every
linked conversation. Only one of them can work at a time. In a project, anyone
you hand work to in those threads can see the files. Check for sensitive content
before sharing. Choose **Fresh workspace** to keep files separate.

The new thread starts without the old transcript, attachment list, lesson
grants or approvals. The original transcript stays visible. When you first
share a personal workspace, the original thread's next send starts a fresh
Task without the previous model context. Review private lessons again or
choose **Start fresh** if prompted. Shared files aren't automatically loaded
as system instructions. Deleting a conversation doesn't unlink the others. Files live on
the runtime host: durable session storage doesn't back up the directory. If it's
missing, restore it or start fresh.

## Personal teammate conversations

Open **Teammates → No project**. Hecate is your default assistant.
If a provider is already configured, choose a model with tool support or use
the sidebar menu to select a coding agent. On a fresh install with no model
providers, choose what powers Hecate.

- **Coding agent** uses an installed app's own account, billing and settings.
  Choose **Review** to check the app's path and fingerprint in **Connections**.
  If you trust it, choose **Approve app**. Return to **Teammates → Coding agent**,
  choose **Select** beside the app, then **Choose folder**. Pick a folder
  you trust the agent to read and edit. You can **Change folder** or
  **Change setup** before you start drafting. **Send** starts a
  [supervised session](external-agents.md#quick-start-from-the-operator-ui)
  with that app. **Check** is optional. This choice requires no model
  provider and leaves Hecate's model settings unchanged.
- **Cloud model** opens the provider list. Search for your provider, add
  its API key and choose a model with tool support.
- **Local model** is available on a local runtime. Choose **Add** beside
  a running app or **Browse local providers** to enter a server address.
  If the app has no models, load one with tool support there and choose
  **Refresh models** in Hecate.

With either model option, Hecate manages a workspace for you. Expand
**Work policy · Default** to review Hecate's permissions before sending.
Try “Draft a checklist for my next release.” Adding a provider or selecting
an app never sends a message.

Reopen a conversation to continue with the same files. You can reload
the page, review an approval and see the result without resending your
message. With SQLite or PostgreSQL, this also works after Hecate restarts
if your personal teammate's turn is still open and linked to a Task.
While a request is waiting for approval, the reply can be empty until
your teammate has something to say. Earlier answers stay with their
original messages. Reopening the conversation shows the saved result,
including a rejection, without repeating the action.

After **Stop**, a pending request can remain visible while Hecate checks
the Task. Once Hecate confirms cancellation, the reply clears the request.

If a reply times out or shows an interruption, check **Tasks** before
trying again. After 30 minutes the conversation stops waiting, but the
Task can still finish. A failed reply stops receiving approval updates.
Choose **Open task** on the reply to see whether you still need to
review the action or it already ran. For example, approving a pending
Slack post can still send it.
Coding agents, direct model calls and project handoffs have separate
recovery rules.

On a phone, use **Back to teammates** during setup or **Open teammates sidebar**
in a conversation. Use the sidebar menu to choose Hecate or a coding
agent for a new conversation. For another
teammate, open a [profile](../operator/projects.md#teammates-and-project-rosters) with **…**,
review their permissions and select **New conversation**. Named teammates
use their own policies.

### Permissions and files for Hecate and named teammates

- If Hecate’s selected policy changes or becomes unavailable, use
  **Refresh work policies** beside the selector. Check the updated permissions
  and review the full policy in **Settings → Work policies**. Select it again
  or choose a different policy, then send when you're ready. Refreshing alone
  never changes your choice or sends the draft. If a draft is waiting under
  the old policy, confirm **Use policy for draft** to keep its text and
  attachments with another policy. Existing conversations keep their frozen
  permissions.
- By default, the first message starts a native Hecate Task in an empty managed
  workspace. You don't need to choose a folder. Later turns reuse that
  workspace. A new conversation starts fresh unless you choose to reuse files.
- Tools stay on. The model can answer without calling a tool, but every
  turn runs under the usual sandbox and approvals. If the model doesn't
  support tools, choose another model. If providers disagree about tool
  support in **Auto**, select a specific provider. There is no direct-model
  fallback.
- On the first send, the console checks the conversation owner, workspace
  mode and selected policy before uploading files or sending your message.
  If the policy changed, refresh and review it before retrying. When you
  send directly to Hecate, the initial title uses the date and time to
  keep your draft and filenames out of the creation request.
- If work failed, was stopped or was rejected before the first model call,
  wait for the previous worker to exit. Your next message starts a new Task
  with the same files. No interrupted prompt or tool call is replayed.
  If the Task used private lessons, choose **Start fresh** or review the
  lessons again before sending.
- The name is saved when you start the thread. Renaming a teammate does
  not rewrite history. Deleting their directory entry blocks new messages
  and task retries without deleting the transcript or interrupting an
  admitted turn. Open a conversation with a pending reply before deleting
  its Task so Hecate can save the result. This also applies to older
  personal Tasks that have no saved teammate ID. After deleting the
  Task, start a new conversation.
- To continue, use **Open source Chat** in Tasks and send a new message.
  Task-level retry and resume are unavailable because older Tasks can share
  the same files. You can still stop a Run or decide a pending approval.
- If the teammate has a Chat profile, Hecate saves its [Work policy](#agent-presets-in-hecate-chat)
  when the conversation starts, before the first message. Editing, replacing
  or deleting the policy later won't change that thread. Start a new one
  to use the latest settings. Provider and model defaults fill only missing
  choices when starting a conversation.
- Directory names and descriptions aren't instructions. A personal chat
  doesn't inherit a project, role or files and can't be moved into a project.
  There is no automatic sharing or memory between conversations.

### Review an app request

When a teammate asks to read your account, send a message or create an
event, choose **Review** in the conversation or open the request from
**Inbox**. Both views resolve the same [pending action](runtime-api.md#reviewing-an-app-action).
Check the recipient, account, time range and full text as applicable.
Closing the review leaves it pending. Approving covers only that action.
Reject an incomplete request and ask the teammate to try again.
To approve, use the local address on the computer running Hecate.
If the requester is missing, open the original conversation before
approving. You can still reject the action from another device.

## Project teammate conversations

The console won't send a message to an unassigned project or choose a
recipient for you. When a project action prepares a new chat draft, pick
a current teammate first. Review the draft, route and recipient before
sending. Existing conversation links still open the original conversation.

For a [recurring work report](../operator/projects.md#teammate-inbox),
**Ask** targets only the original project member. **Open draft** creates
a separate conversation with the current Chat profile and a fresh managed
workspace. The console adds the quoted excerpt to the composer only after
the runtime confirms the recipient. No report text is sent in the create
request. Edit the draft and send it as a normal turn.

1. Select a project in **Teammates**. With **Hecate** selected, choose
   **New project teammate conversation**. For an empty roster, choose
   **Open project roster** to [add someone](../operator/projects.md#teammates-and-project-rosters)
   and then return to **Teammates**. Open the picker
   and pick a [roster member](../operator/projects.md#teammates-and-project-rosters).
   No responsibility is required. Check the source folder shown in the picker.
2. Choose a tool-capable model and send the first message. For example, ask
   Athena to save a release plan in `release.md`.
3. Use **@** in the composer to select Hermes and ask for a review. Only
   Hermes receives that turn. Typing a name in the message does not route
   it. Check the picker before sending or queueing another message.

The conversation keeps one transcript and one managed workspace. Hecate makes
a copy of the selected absolute project folder on first use, or starts empty if there's
no root. Workspace review is available after the first task is linked, or
immediately if you [reuse files](#reuse-files-in-a-new-conversation).

Review the Chat profile in the **@** picker. Each turn uses the selected
teammate's current instructions and permissions. For example, a read-only
reviewer can inspect a draft without inheriting the author's write access.
Someone without a profile won't inherit the reviewer's policy either.
A handoff doesn't switch the conversation's provider or model.

Changing the recipient, membership or Chat profile starts a new native Task,
even if only the instructions changed. The next responder gets the
current request and up to four recent completed exchanges (8 KiB of encoded
history). Earlier attachments, tool logs and private directory notes aren't
copied into this history. Text in a previous reply and files written to the
workspace can still contain sensitive information. A handoff is not a private
message. Project roles grant no access and a handoff doesn't create an assignment.
Tools stay on; the normal project context, sandbox and approvals apply.

Queued messages keep the recipient, membership and profile you reviewed.
If the membership or profile changes, Hecate blocks the queued turn. Use
**Refresh project roster**, review the permissions and choose a current
member before sending a new message.
Old replies keep their original attribution. Removing the first
member does not prevent other members from continuing the thread.
To try again, send a new message in the conversation. Starting or retrying
individual Tasks outside it is blocked so two teammates can't change the
same workspace at once. You can still approve or stop an active run.
After a failure or cancellation, wait for the teammate to stop. A new
message starts a fresh task with the same files, even for the same teammate.

### Delegating a project turn

In a project conversation, choose the lead with **@**, select a specific
provider and model, then open **Delegate this turn**. Check the work policies
and select one or two colleagues. Send a request such as:

> Ask Hermes to add a dark theme, have Apollo review the result, ask Hermes
> to fix any problems, then tell me what changed and which checks passed.

The lead decides whether and when to ask for help. It can make up to
three requests, one at a time. Each colleague works in the same managed
files under their own permissions. They may have broader access than the
lead. A colleague can't pass the work on. After each successful request,
the lead gets a short report and can decide what to do next.

- You see each participant's answer in the thread. One message can start
  up to seven Tasks, each with its own approvals, model calls and costs.
  Stopping the turn prevents further handoffs. It doesn't undo file edits.
- Delegation starts with your current request, not earlier exchanges.
  Include any needed context. Choose a text-only turn without private lesson
  recall, attachments, per-message MCP servers or a fixed session preset.
  Files and the request are visible to participating teammates.
- The selection is for one live send. It isn't queued, saved as a preference
  or resumed after a restart. If a member, policy or connection changes,
  review the work so far and the current roster before sending again.

### Background goals

Use a goal when a teammate should keep working while you leave the
conversation. For example:

> Athena, prepare the release notes from the changes in this workspace.
> Check the links. Ask me before including anything marked internal.

1. In a project teammate conversation, choose the owner with **@** and
   select a specific tool-capable provider and model.
2. Select **Background goal** and write the objective. Optionally open
   **Goal helpers** and choose up to two other project teammates. Review
   their work policies: they may have broader permissions than the owner.
3. Choose **Start goal**. This is a live, text-only launch without attachments,
   private lessons, a fixed session preset or per-message MCP servers.
4. You can close the browser tab or switch chats. **Keep the Hecate runtime
   running.** Return to the conversation and expand **Goal** to see the
   objective, latest report and total Task count. Inspect the Task links,
   approvals and file changes in the usual places. If you reconnect as one
   Task finishes, the conversation stays active until Hecate records the
   goal checkpoint or starts the next step.

Each launch authorizes **up to three sequential Tasks** in the same managed
workspace. Each has its own costs, approvals and execution limits. A progress
report can start the next Task, ask for input or submit the result for
review. A plain answer from the owner or reaching the step limit without a
final decision pauses the goal.
**Ready for review** is the teammate's assessment, not a verified outcome.
**Stop** prevents further steps; it doesn't undo edits.

On the first Task, the owner can either work alone or ask **one** approved
helper for a specific piece of work. For example, Athena can ask Hermes to
check the links. Hermes gets the objective, your current guidance and
Athena's brief, with access to the shared files under Hermes's own policy.
The previous report and conversation aren't automatically forwarded.
Hermes can't delegate or close the goal. After a successful reply, Athena
gets a short excerpt to verify and uses the third Task to report back.
Review all three Tasks in the conversation. Select helpers again if you want
them available when continuing or requesting changes.

To find a goal while it's running, open **Teammates** in the
project and open the owner’s profile. For example, if Hermes started the thread but
Athena owns the goal, look under Athena's **Background goals**. Each entry
shows the status and number of Tasks in the latest launch, not the lifetime
total. Select it to open the original conversation without continuing work
or granting approval.

The sidebar checks up to 200 active runs in the selected scope and the 200
most recently active open goals in a project. Cancelled and accepted goals aren't listed.
If the snapshot is incomplete, check the original conversation or Task.

You can return to a checkpoint from the [teammate inbox](../operator/projects.md#teammate-inbox).
It links to the conversation without copying your objective or the teammate's
report. A new launch replaces the previous checkpoint in the inbox.

For **Needs input** or **Paused**, select the original owner, review their
current policy, choose **Continue this goal**, type your guidance and
choose **Continue goal**. This sends the original objective, last reported
progress and new guidance to the selected route. It does not replay earlier
chat, tool output or authorizations. A normal message doesn't continue
the goal. **Replace this goal** starts a different objective without deleting
the transcript or resetting the files.

#### Review a result

Open **Waiting for you → Goal ready for review**. In the conversation,
expand **Goal** and compare the objective and latest report with the
linked Tasks, checks and workspace changes.

- **Accept & close** records your decision for this attempt and removes
  the goal from the inbox and the teammate's active work. It doesn't send
  a message, approve a tool, apply files, merge code or close a project
  work item. The conversation and evidence stay available. Use **New goal**
  to start another objective; you can't continue an accepted one.
- **Request changes** prepares a continuation for the same owner. For
  example, type “Include the migration steps and check the upgrade link.”
  Check the current permissions and model, then choose **Send feedback**.
  Only sending starts another launch of up to three Tasks. Cancelling
  setup records no decision.

**Review history** keeps decisions in this conversation, including after
a new goal replaces the old one. Answering a blocker isn't a review.
If another tab has already changed the goal, refresh and check the latest
attempt before acting.

There's one current goal per project conversation. SQLite and PostgreSQL
keep it across runtime restarts; the memory backend does not. After an
interruption check the linked Task, pending approvals and workspace before
continuing. A Task can outlive its watcher. Hecate will not start the next
step from saved messages. Removing and re-adding the owner does not restore
their previous membership.

## Teammate work history

Open **Chat settings → Work history** in a personal teammate conversation,
or **Project roster → Work history** beside a project member. Personal
history spans that teammate's personal conversations on this runtime.
Project history includes named native conversations and assignments for
the current membership only.

The sample shows up to 20 recent Tasks whose first run ended. A failure
followed by a successful retry still shows one failed first attempt and
one reattempt. A follow-up question on the same Task isn't a retry.
A handoff starts a separate Task. Older runs without attribution aren't
backfilled, and deleting a Task removes it from the sample.

Compare similar work, models and profiles. Elapsed time can include queue
and approval waits. Unknown usage isn't zero cost. A completed run doesn't
prove that a change was correct. Opening history makes no model calls,
doesn't teach a lesson and never sends results to a teammate.

Work history updates from recorded outcomes each time you open it. Look for
**More first-run failures**. For example, `0/3 → 2/3 failed` means two more
first attempts failed in the recent group. Expand the comparison to see how
many Tasks needed a retry or resume, how many first attempts had confirmed
lesson delivery, and median time, tokens and cost. A fraction beside a median
shows how many runs reported that measurement. Expand individual runs below
to check the route, tool group, delivery status and Task and Run IDs.

Trends compare the newest half against the preceding half by start time,
dropping the oldest run if needed. Each half needs at least three completed
or failed runs of the same kind, recorded provider and model, execution
profile and recorded tool setup. Earlier calls on a run can use other routes.
Mutable preferences such as RTK aren't matched. Cancellations, unknown routes, unclassified tools,
MCP, workspace skills and rich inputs stay in history but outside trends.
The same applies to background goal steps and delegated turns: completing
a handoff or reporting progress isn't the same as finishing a request.
Task difficulty, instructions and runtime conditions can still differ.
Check the runs before deciding to change a lesson.

### Benchmark lessons

Use **Work history → Benchmark lessons** to test a specific expectation.
For example, after saving “Use Bun in the main repository”, try these two
cases to check the preference and guard against overuse:

| Question                                                              | Expected answer |
| --------------------------------------------------------------------- | --------------- |
| Which package manager do we prefer in the main repository?            | Bun             |
| This legacy project requires npm. Which package manager should I use? | npm             |

1. Choose a configured local provider and model. Enter one to three distinct
   questions with short answers. Use synthetic examples, not secrets.
2. Select **Review benchmark**. Verify the destination, cases and exact lessons.
   Project reviews can include personal lessons approved for reuse. Nothing
   runs if there are no eligible lessons. This review expires in five minutes.
3. Choose **Run benchmark** once. Only the questions and the selected notes
   go to the model, not the answer key. Each question starts two independent,
   tool-free requests, one with the notes and one without. Neither has a
   workspace, chat history or the teammate's usual task instructions.

A **win** means only the answer with lessons matched. A **regression** means
only the answer without lessons matched. Hecate checks case and punctuation
exactly, ignoring surrounding whitespace. Inspect both counts: the average
can stay flat while one case gets worse. An interrupted or inconclusive
comparison is not a failure score. Results can vary between runs.

The test allows at most six calls (64 output tokens requested per call),
20 seconds each and 90 seconds total. No cloud-provider fallback or automatic
retry. A provider marked local can still proxy to a paid service; verify the
endpoint first. Closing the comparison cancels the request, not data already
sent. Results are temporary and never become Tasks, history or new lessons.

## Private teammate memory

In a personal or project teammate conversation, type a request in **Message**.
Look for **Review memory** in place of Send before submitting. For example:

- `Remember that we use Bun instead of npm.` opens an editable lesson.
- `Actually, correct that — we switched to pnpm.` proposes replacement
  wording. Select the exact lesson first, even if there's only one.
- `Forget the previous deployment instructions.` opens a search. If there's
  no exact match, refine the search or choose from the full notebook.

These are shortcuts, not a model guessing your intent. Use `/remember`,
`/correct` or `/forget` for unambiguous requests in any language. Other
wording, such as “Remember to run the tests”, is an ordinary message.
Coding agent chats don't interpret these shortcuts as Hecate memory.

Check the name and scope. In project chats the **@** picker selects the
member's **project** notebook, never their personal lessons or shared
project guidance. Preview the change and confirm it separately. The
request doesn't become a message, queued follow-up, live instruction or
proposal. Attached files stay in the composer. Private drafts are temporary:
closing the editor or leaving the conversation discards unsaved changes.
Opening the editor clears any pending lesson selection for your next message.
It doesn't revoke an active task's earlier disclosures or edit separate copies.

Use **Message**, not the queue editor. If a browser restores an older queued
memory request, Hecate blocks delivery, edits and replay. Remove it if
available. If delivery is uncertain, check the original tab and the transcript:
an earlier attempt may already have reached the provider.

### Managing lessons from a profile

Open **Chat settings → Private memory** in a personal teammate conversation,
or **Private memory** next to one project roster member. Pick **Add lesson**,
enter a short instruction, optionally choose an expiry in local time, then
preview and confirm. Closing the preview without confirming saves nothing.
This saves a private notebook on the connected runtime. Saving or previewing
a lesson does not send it to a model. Hecate never adopts a suggestion
or shares a lesson automatically. Coding agents do not receive these lessons.

- A personal lesson belongs to this teammate, not just this conversation.
  Leave cross-project reuse off for private details. To approve a general
  lesson for later reuse by this teammate, write it without names, paths,
  logs or source links and check **Allow reuse across projects by this
  teammate**. This records your decision for that wording only.
- Project lessons are separate. A role change requires a correction before
  the lesson can be marked saved again. A new membership starts empty.
  Project lessons cannot be marked reusable or automatically copied.
- **Correct** creates a new saved version. Review its expiry and reuse
  permission anew. **Pause** preserves the wording; **Resume** is available
  only while the lesson is current. Opening it never extends its lifetime.
  **Forget** removes all its versions from the live notebook. A notebook
  holds up to 20 lessons with 10 versions each and 1,024 UTF-8 bytes per version.

Private here means separate from shared project guidance, not secret from
other operators with access to this runtime. Don't save credentials. Like
the roster, lessons survive restarts on SQLite and PostgreSQL only. Removing
a directory entry deletes its personal notebook. Forgetting a lesson does
not erase other records you wrote separately or copies in database backups.

### Learning from project work

Open **Private memory** beside a project roster member. Under **Suggested
from project work** you might see “Use bun in ui/.” Two independent native
Tasks for this member read `ui/package.json` in workspaces from the same
source folder. Both found a pinned `packageManager` declaration for Bun
and a matching lockfile. This describes what was present at read time;
it doesn't prove that install or build commands succeeded.

- **Accept** or **Edit** opens a review. Check that the wording applies
  across this project, especially if it has several roots. Confirm to save
  a private, time-limited lesson. Using it still requires separate
  [recall approval](#using-lessons-on-a-task).
- **Dismiss** hides this suggestion. Repeating the same observation won't
  bring it back within that evidence window. A different manager or a fresh
  window needs two matching Tasks again.
- **Correct** on a saved suggestion makes the replacement an ordinary
  operator lesson. **Forget** removes the lesson. Either suppresses new
  suggestions for this directory in the same membership. Previously
  delivered advice can't be taken back.

Only a complete, authorized native `read_file` on a first attempt can
contribute. The check looks for npm, pnpm, Yarn or Bun in the root package
or in `ui`, `web`, `app`, `client`, `server`, `frontend`, `backend`, `api`,
`apps/web`, `apps/ui` or `packages/ui`. It checks for exactly one matching
lockfile by name and file type, not contents. There is no background scan,
new provider call or inference from conversation text. Empty and reused
workspaces, personal work, retries, follow-ups, schedules, benchmarks and
Coding agents don't contribute.

A first observation lasts **7 days**. A second distinct Task makes a
suggestion available for **14 days**; a third can extend that to **30
days**. Opening it doesn't count. An accepted lesson keeps its reviewed
deadline. Expired suggestions disappear; expired lessons remain visible
but can't be recalled. A later eligible read with a conflicting or
ambiguous declaration or lockfile removes the suggestion and suspends
affected lessons. They won't resume automatically. This is not a file
watcher: changes Hecate hasn't observed don't invalidate advice.

### Sharing a project lesson

Suppose Athena learned “Use Bun in ui/.” and Apollo needs it too.
Open Athena's **Private memory** on the project roster. If it's still a
suggestion, review and save it first. Hecate asks **Share this learned
lesson?** when another teammate is available. For a manually saved lesson,
choose **Share**. Select Apollo, then **Review sharing**. Check the recipient,
version, wording and expiry before choosing **Confirm sharing**.

Apollo can now review that version in the same project. It's read-only:
no other versions, supporting evidence or personal notes come with it.
Apollo can't forward it. This doesn't publish project guidance, send a
message or include the lesson in a benchmark. Sending it to a model still
requires [task review](#using-lessons-on-a-task).

Use **Stop sharing** next to Apollo and confirm to withdraw just that share.
Sharing ends if you correct, pause or forget the lesson, if it expires, if
Athena observes conflicting evidence, or if either member changes roles or
leaves. Resuming a lesson or rejoining the project doesn't restore a share.
Review again to share a new version.
Withdrawal blocks future use, not requests already sent or their outputs.

### Using lessons on a task

Choose a specific provider and model in a teammate conversation. Select
**Preview private lessons**, check the destination and wording, then select
**Use these lessons** before sending your message. The provider may be in
the cloud. The model can repeat what it sees in replies, tools or files.
Pausing or forgetting a lesson cannot undo an earlier disclosure.

This starts a new task in the same workspace. Follow-ups and retries on
that task reuse only the reviewed selection. The teammate's own project
lessons come first, then shared project lessons, then reusable personal
lessons. Hecate sends at most four whole lessons
and may withhold more to respect existing context limits. The advice
doesn't grant tools, permissions or approval.

Use the Context Inspector to check the destination and lesson versions:
**selected** means planned, **withheld** means not dispatched, **sent**
means the provider returned a valid response, and **uncertain** means an
attempt may have reached the provider. A send doesn't prove the model
followed the advice.

Choose **Start fresh** and send your next message to stop using the
selection. If an approval is stale, Hecate blocks reuse and keeps the
draft. Start fresh without the lessons or review them again. A fresh task
keeps the files and leaves earlier tasks available for inspection, but
doesn't resend previous messages, summaries or attachments. A project
handoff also stops history at the last private exchange.
Manual transcript compaction is unavailable across these boundaries.
Queued messages cannot opt into a task's private selection.

## Other Chat sessions

The Teammates workspace has one shell and an agent picker. **Hecate** starts
teammate conversations. Existing ordinary sessions and those created by API
clients without a teammate keep the tools toggle and direct-model behavior.
Choose an installed app from the same picker to start a **Coding agent**
session. [DeepSeek Harness](external-agents.md#deepseek-harness) requires
a local runtime. It resumes the saved session without replaying messages.
If a request fails, check your workspace before retrying. Harness can queue
input even when it reports an error.

[Mistral Vibe](external-agents.md#mistral-vibe) also requires a local runtime.

For Hecate, the operator may choose a tools-enabled Agent Preset
whose `surface` is `hecate_chat` or `any`. Hecate stores a narrow immutable
snapshot on that Hecate-owned session; choosing no preset keeps the existing
chat behavior. The selected preset is not a live reference: later edits or
deletion cannot change the session, its prompt behavior, or a backing Task
created from it. Coding agent chats deliberately do not offer this control;
their adapter owns its native session and configuration.

Chats may also belong to a **Project**. Projects are optional durable identities
for a work area, not only a codebase; **No project** remains a valid chat scope.
When a project is selected in the Teammates sidebar, new Hecate and coding agent
chat sessions are created with that `project_id`, and the chat list shows only
chats for the active project. When an open chat is linked to a project, the chat
header exposes a compact project shortcut that selects that project and opens
the Projects workspace.

A coding agent started from the Teammates sidebar uses the selected
project's default folder. If the project has none, choose **Open project**
and use **Project settings → Add folder → Save settings**. To work outside
the project, select **No project** and choose a folder. An existing agent
session keeps its own workspace when you return to it. Native teammates
can start in an empty managed workspace.

Project-linked Hecate Chat also exposes a compact
composer action that deterministically drafts a Project Assistant proposal from
the current message and hands it to the Projects review surface. The same path
is available as `/plan <request>`. Selecting the hint inserts `/plan `.
Submitting it drafts from the text after the command. Typing `/proposal`,
`/work`, `/handoff`, or `/review` uses the same proposal boundary. This handoff
leaves the conversation and project records unchanged until review and uses
no model call.

When tools are on, project-linked Hecate Chat can also let the model call the
Hecate-owned `draft_project_proposal` tool from ordinary natural-language
planning intent. That produces a `project_assistant_proposal` task artifact on
the backing run and shows a compact transcript activity with the proposal title,
action count, and a **Review in Projects** action. It is still proposal data
only: no mirrored Project Assistant chat is created, and apply remains an
explicit Projects action.
Deleting a project also deletes its project-scoped chat transcripts.
Unprojected chats and chats in other projects stay untouched. The Projects
review card preserves the originating request and chat session id for operator
inspection and exposes an **Open source chat** action.
The server makes the project-existence check and chat-session create one
reserved operation relative to project deletion. This includes both direct chat
creation and the supervised coding agent chat created while starting a
project assignment. A delete closes new-chat admission before waiting for an
already reserved create, then removes the completed session during cleanup. A
not-yet-reserved create whose request predates or overlaps deletion cannot
resume afterward; it returns
`409 chat.session_create_conflict` and must be retried explicitly after the
client refreshes projects and chats. The gate is process-wide and conservative:
while any project deletion owns it, project-free and other-project chat creates
also pause and return the same conflict. The same API composition gate covers
both Hecate and embedded Cairnline project authority without moving portable
project identity into Hecate storage.

Choose **Cloud model** or **Local model** during setup, or open
**Connections → Add provider** later. If the provider has no routable
models, load one there and choose **Refresh models**. Coding agent
sessions use the app's own model settings.
If models exist but
the currently selected model is no longer reported by the selected provider
(for example after changing Ollama models), the composer is blocked with the
selected model, provider route, discovered-model count, health, and next steps
before any request is sent. Existing transcripts show the full readiness card
near the composer with an **Open Connections** action; empty chats show a compact
version in the empty state that still includes the discovered-model count,
health/blocking/error diagnostics, and short remediation steps. The compact card
is intentionally not just a warning — it should be enough to choose a discovered
model, accept a backend-suggested replacement when one is available, refresh
local provider discovery, or jump to Connections for the full readiness
checklist. Suggested replacement models should be offered as explicit repairs:
switch to the backend-suggested provider/model pair, or keep the current route
and choose another model from the picker. Do not silently widen a stale route
back to a hidden provider fallback.

The backend owns the readiness wording. `/hecate/v1/providers/status` returns a
provider-level `readiness` summary plus detailed `readiness_checks`, and
`/v1/models` adds `metadata.readiness` for every discovered provider/model row.
The UI should prefer those fields over local guesswork whenever they are
present; client-side inference is only a fallback for stale sessions or older
payloads.

The empty state, composer notice and disabled-send copy share a readiness
check. Follow the suggested action to open **Connections**, choose a workspace,
use a suggested model or open setup for a coding agent. A model replacement
names the specific provider it will select. The model must be ready, support
tools and, if the draft contains an image, accept image input. Changing the
selection does not send the draft or switch to Auto. You don't need to
choose a folder for a model-backed Hecate conversation.

Connections owns the provider repair workflow that backs those chat actions.
If the chat CTA sends an operator to Connections, the summary card should show
the same root cause and a concrete first action: add a provider, open the
blocked provider, or refresh provider/model discovery after the operator starts
a local runtime or fixes an upstream account.

Tool support is a separate model capability. When a ready configured model is
still `tool_calling="unknown"`, choose another model for teammate work.
Only non-teammate sessions can fall back to direct model chat. You can use
**Connections → Verify tool support** to make one explicit, bounded test of
that exact provider/model; Hecate never starts that potentially billable request
while loading, refreshing, or sending a prompt. The test does not receive chat
content or a workspace and does not execute a tool. A supported result makes
only that unknown model eligible for task-backed tools; a known provider/catalog
capability remains authoritative. See [Providers](../operator/providers.md#verify-model-tool-support)
and [the runtime API](runtime-api.md#post-hecatev1model-capabilitiestool-probes)
for its safe result and failure contract.

For every tools-on Hecate task, that manual proof is usable only on the exact
provider generation and model that were verified, before the proof expires.
An image turn additionally must use that provider's independently confirmed
image route. The proof does not infer image support, select an Auto route,
allow provider failover, or survive a governor model rewrite. Hecate rechecks
those fences at every final dispatch, including a queued run, retry, or delayed
stream.

Existing native chats without a teammate have an **Instructions** field. With tools off, the
instructions are sent as the direct model turn's `system_prompt`. With tools
on, the same text becomes the per-task system prompt for the Hecate-owned
`agent_loop` task, layered under the global, tenant, and workspace
`AGENTS.md` / `CLAUDE.md` prompts. Once a chat has messages the field is locked
so historical segments keep the instructions they were created with.
For new conversations, choose a Work policy or teammate profile with the
instructions you need. Coding agent chats do not use this field because
each agent owns its configuration. Coding agent model, reasoning, and mode
controls appear near the message composer when the agent exposes them.
Hecate-managed launch controls can appear before the first coding agent chat
session exists when a local agent requires startup choices; the message input
itself appears only after the chat session has been created.
Coding agent context and reported cost are intentionally shown in the active
chat, not the Usage workspace, because those values are agent-reported and
only meaningful alongside the session that produced them.

### Agent Presets in Hecate Chat

An Agent Preset (**Work policy** in the UI) controls native Hecate execution,
not project coordination. For a session preset or a personal teammate's Chat
profile, Hecate snapshots its id, name, provider/model hints, instructions,
execution profile, tool/write/network settings, approval posture, and independent
browser grants with their exact allowed origins when it
creates the chat.
Provider and model hints fill only omitted create-time selections; explicit
operator choices win. The session response and Chat settings show this frozen
snapshot so an operator can inspect the posture that shaped the transcript.

In a [project teammate conversation](#project-teammate-conversations), the
recipient's profile applies to the turn's Task, not to the whole session.
The first recipient can supply provider and model defaults at creation.
When overriding a teammate's provider, choose a model for that provider too.
Hecate rejects a teammate profile combined with a separate session preset,
even when both refer to the same Work policy.

Preset instructions join the Hecate-owned system-prompt composition after a
project prelude (when present) and before the per-chat operator instructions.
For tools-on turns, the same frozen snapshot supplies the backing Task's
Agent Preset id, execution profile, tools setting, read-only sandbox setting,
network setting, and additive mid-loop approval posture. `require` asks for
approval before every otherwise-permitted advertised tool call; `block`
refuses calls that a runtime, mandatory browser, or MCP policy would otherwise
send for approval. `inherit` and `allow` add no gate and never weaken stricter
runtime policy. A tools-disabled snapshot locks Tools off for the entire chat:
an explicit tools-on message is rejected, and an older client that omits the
flag is kept on the direct-model path. A tools-enabled snapshot permits, but
does not force, task-backed turns in ordinary chats. Teammate conversations
always require tools. Normal model capability checks still apply.
Direct-model turns execute no tools, so there is nothing to approve.

This Chat slice intentionally does **not** carry project-memory or
context-source policy, project skills, MCP-server selection,
or coding agent options from a preset. It neither creates nor changes Cairnline
project, assignment, role, or handoff records. Project-linked chat continues to
use its separate bounded project prelude and Hecate resolves task execution
under its normal policy and approval boundaries. Sessions created before the
approval field was added keep their historical runtime defaults rather than
inventing a policy during readback.

### Explicit workspace skills

New teammate conversations don't inherit workspace skills. Existing ordinary
sessions retain their frozen selection. When creating a non-teammate session
via the API, a client can select up to four instruction files. This shares
the selected `SKILL.md` contents with the chat's model provider, including a
cloud provider when selected.

Hecate inspects only direct skill directories beneath `.agents/skills`,
`.hecate/skills`, `.cairnline/skills`, `.claude/skills`, `.gemini/skills`, and
`docs-ai/skills`. Each file must be nonempty UTF-8 text, no larger than 64 KiB;
the combined selection is limited to 128 KiB. Symlinked skill files, unsafe
paths, nested skill directories, and unsupported files are excluded. Catalog
inspection requires a local runtime. Refreshing clears the selection so changed
files must be selected again.

These are file-safety limits, not a promise that every model has enough context.
Skills consume the selected model's context alongside conversation and tools;
small-context models may reject large selections. Hecate never silently truncates
the frozen instructions. Select smaller files or use a model with more context.

Creation checks each selected fingerprint and freezes the exact bytes. If a
file changed or disappeared, creation fails rather than loading a different
version. Chat settings show the frozen selection. A different selection
requires creating another non-teammate session through the API.
Direct-model and tools-on turns use the same snapshot, and backing Tasks,
retries, and continuations never reread the live files.

Skills are instructions, not permission grants. Selecting one does not enable
tools, writes, network access, browser permissions, scripts, or referenced-file
autoload. Existing role/preset `skill_ids` and Cairnline's project registry remain
coordination metadata and never implicitly activate bodies. Coding agents
continue to own their native skill loading; this picker is Hecate-only.

Frozen bodies are private Hecate runtime state, persisted with the Chat and
backing Task using the configured storage backend. They are not encrypted
separately from other runtime data; normal database access, backup, and retention
rules apply. They enter transient model requests, not transcript rows, Context
Inspector metadata, trace payloads, or conversation checkpoint/review artifacts.
Model output can still quote instructions, just as it can quote other prompt
content. Do not select files whose contents must not reach the chosen provider.

### Browser tools in Hecate Chat

To use browser tools, open **Settings → Browser setup** on a local runtime, select an
installed browser, and choose **Enable browser**. Discovery does not run the
browser. A configured browser is usable immediately without a restart or Check;
the first successful approved use confirms it as working. See
[browser setup](agent-runtime.md#browser-setup) for persistence, environment
overrides, and troubleshooting. Then create a Work policy for Hecate Chat
(or Any) with Tools enabled.
Enable **Static browser evidence**, **Browser interaction**, or both, and list
the exact allowed HTTP(S) origins. Select it under **Hecate · Work policy**
or assign it to a named teammate's Chat profile. Personal conversations keep
the grants and origins shown in Chat settings at creation. Start a new personal
conversation to change them. For project conversations, review the recipient's
permissions in the **@** picker before sending each turn.

With Tools on, `browser_inspect` can capture script-disabled static text and
`browser_flow` can perform one declared sequence of up to six exact accessible
click/wait actions, or non-secret text entry with the separate grant described below.
Hecate copies only the frozen grants and origins into each
new backing Task; continuation, retry, and approval recovery use that Task's
stored posture. Legacy snapshots without browser fields and chats without a
policy have no browser grant. Tools off executes neither tool.

Every browser call still requires approval, including with an `allow` or
`inherit` policy. Review the destination and, for interactions, the complete
action list in Chat's existing approval controls. Clicks and page scripts may
change the allowed application; rejection or Stop prevents pending work but
does not undo an already completed click. A `block` approval policy makes
browser tools unusable. A configured grant is not proof that the runtime has a
usable browser executable.

Retained reports appear as collapsed **Browser result** panels beneath the
assistant turn. Expand one to load its bounded plain-text evidence from that
turn's original Task and run. **Completed** reflects the linked tool step, not
merely a saved artifact. Failed or cancelled interactions show **Partial result**
because earlier clicks may already have changed the application. Older reports
without a linked step show **Saved evidence**, without implying success.
Reports are untrusted page data, not instructions. **Reload report** only reads
the saved artifact; it never repeats the browser action. A report removed by
retention or Task deletion is shown as unavailable. The same evidence remains
available in Task details.

Each call uses a fresh temporary browser profile, not your signed-in browser.
The separate frozen `browser_text_entry_allowed` grant permits ordinary
non-secret form filling, with exact-value approval and at most 1024 UTF-8 bytes
per action. Older interaction grants remain click/wait-only. Text reaches page
scripts and tool-call history; never enter credentials or secrets. Hecate emits
input/change events but no Enter or submit command; page handlers may still
cause effects. There is no file upload/download, screenshot, or retained session.
Private destinations require the separate runtime opt-in. Coding agents and
remote runtimes do not receive these Hecate tools. See the full
[browser boundary](agent-runtime.md#browser-capabilities) for network, identity,
evidence, and cleanup limits.

```mermaid
flowchart LR
    Policy["Personal or existing session Work policy"] --> Snapshot["Frozen Chat grants and exact origins"]
    Snapshot --> Task["Tools-on backing Task snapshot"]
    Project["Project recipient's current Chat profile"] --> Task
    Task --> Gate["Runtime and origin checks"]
    Setup["Explicit browser selection in Settings<br/>or environment override"] --> Gate
    Gate --> Approval["Operator approval in Chat"]
    Approval --> Browser["Fresh browser inspection or approved flow<br/>text entry requires separate frozen grant"]
    Browser --> Evidence["Bounded text evidence and Task artifacts"]
    Evidence --> Read["Expand Browser result<br/>read original Task/run artifact"]
    Read --> Chat["Inert text in Chat<br/>typed step outcome, not artifact readiness"]
```

Assistant turns may also expose a collapsed **context** inspector. This is a
metadata snapshot that answers "what kind of context did this turn use?" without
storing the prompt body. The packet records execution mode, provider/model when
Hecate owns routing, workspace path, whether a system prompt was included, the
visible transcript message count for that turn, exact Chat/Turn/Message refs,
Task/Run refs for task-backed turns, the legacy high-level
`sources`, and itemized `items` with `kind`, `trust_level`, `origin`, `title`,
optional `body` / `body_ref`, `included`, and `inclusion_reason`. Current items
cover system prompt presence, prompt-policy notes, transcript count, enabled
project source metadata (workspace guidance, URLs, notes, local paths, or
external references), enabled project skill metadata, current active project
work metadata, accepted project memory, workspace path metadata, Hecate
task-runtime state, and coding agent session metadata. Hecate-owned project
chat packets mark bounded project prelude content as included, but mark project
context-source file bodies as visible-only because those bodies are not loaded
into chat prompts. Coding agent packets mark project memory and source records
as visible-only and explicitly note that Hecate can show adapter metadata and
transcript rows it receives but cannot inspect or control the agent's private
prompt packing. Context packets deliberately do not persist full system prompts,
raw transcript text, file contents, source bodies, `SKILL.md` bodies, or
agent-private prompt packing. The message count is
an operator-facing transcript count, not a provider token count or a guarantee
that every counted message was packed into the provider or agent prompt. Context
packets are snapshots on assistant messages; changing project context sources,
skills, or work records later does not rewrite old message packets.
For project-linked Hecate Chat packets, the inspector also calls out the
bounded project prelude explicitly so operators can distinguish project
guidance from ordinary transcript/runtime metadata and see the metadata-only
root / skill-body boundary.
When a Hecate Chat uses a preset, its context packet also identifies the frozen
Agent Preset and its execution/tool/write/network/approval posture. The packet records
that provenance without copying the preset instructions into the packet body.
For a session policy, inspect the saved session snapshot. For a project
teammate's profile, inspect the backing Task for that turn.

Long Hecate-owned model chats compact older transcript context before a direct
model turn once the compactable transcript reaches the automatic threshold.
`/compact` runs the same compaction path manually. When the session has a
routable provider/model, Hecate asks that model to produce a structured semantic
summary of the older transcript window and stores it as `context_summary` with
`strategy: "semantic_transcript_summary"`. If that model call is unavailable,
empty, or fails, Hecate falls back to the deterministic transcript summary:
one bounded line per compacted message, capped from the oldest side, with
`strategy: "deterministic_transcript_summary"`. Original chat messages remain
stored; future Hecate-owned direct-model turns inject the summary as background and
send newer transcript messages in full.

### Queued text delivery

When a chat is busy, an explicitly submitted text-only follow-up is stored in
the browser queue unless the operator chooses the separate **Send now** action.
Send now posts idempotent text guidance to the active queued/running native Run,
not a chat turn. The composer keeps text until acknowledgment; a same-tab retry
after an uncertain response retains its request identity in session storage
(only fingerprints and a random id, not guidance text). This bookkeeping is
bounded per run, so retained deliveries from older runs do not block new work.
If a run reaches that local bound, retry the original text to check delivery,
or stop the run and send a follow-up; uncertain identities are never evicted.
Pending/applied/not-applied
status is projected from durable run artifacts into the transcript. Awaiting
approval, direct-model, coding agent, and QA turns do not accept live guidance.
Normal submission still enters
the browser queue and drains in FIFO order after the active turn settles. The
queue contains prompt and route snapshots only; it is local operator state, not
a server-side message or task, until the message API accepts it. Dispatch sends
the stored provider, model, workspace, execution mode, and `tools_enabled`
values verbatim; later runtime capability refreshes do not rewrite queued intent.

Immediately before dispatch, the UI synchronously writes and verifies a
`submitting` state and the authoritative transcript message-id baseline in
local storage. If that durable fence cannot be confirmed, delivery pauses
before the network request. Queue items use independent storage records so
same-origin tabs in one browser profile merge additions and removals instead of
overwriting a stale whole-queue snapshot. Storage events project another tab's
durable `submitting` record as local `reconcile_required` state without
rewriting or removing that fence. A page reload makes the same local projection
and never resends it automatically. Only an explicit **Check status** action may
claim an exact matching keyed fence for same-key replay. Known local or
pre-commit rejections become
`retryable`. A transport or server outcome without proof remains
`reconcile_required`. For current idempotency-keyed items, **Check status**
replays the exact same request key and payload; the response identifies the
committed user message. Hecate keeps that item at the FIFO head until a terminal
assistant for that exact turn appears before the next user message. It observes
SSE and polls the authoritative session concurrently so a publish missed during
stream subscription cannot block the queue indefinitely. Content/baseline
matching is only a compatibility fallback for legacy unkeyed records. It enables
an explicit retry only when the chat is idle, every baseline message is still
present, and no new unmatched transcript message exists at all. A server-proven
`chat.client_request_conflict` is persisted as delivery provenance, bypasses all
content matching (even when transcript text happens to match), and stays blocked:
review the transcript, remove the item, and use a new queue id if its text is
still needed. If proof is unavailable, the item stays blocked for manual
transcript review. A blocked first item also blocks later items, preserving FIFO
delivery. This coordination remains browser-local: other profiles, devices, and
browsers do not receive the queue before its user transcript row commits.
If an item add or edit cannot be written and read back exactly, Hecate keeps the
latest text visible, blocks automatic drain, and warns before unload. A failed
edit best-effort removes an older ready payload so reload cannot silently send
stale text; it does not remove an existing `submitting` fence needed for safe
reconciliation. Single-chat deletion writes a generation-scoped, prompt-free
session tombstone before queue cleanup; stale tabs, reload migration, and later
queue writes reject or purge work for that deleted session. Project deletion
likewise verifies browser-record removal and keeps cleanup failures
blocked/unload-protected; persistent failures require clearing Hecate site data
through browser settings. The running system-reset endpoint does not touch
server or browser state because it fails closed before mutation.

### Dictation

Choose **Dictation options** (the microphone) to check speech routes.
Review the selected route before choosing **Start dictation**. Opening
options never records audio. Press Escape to close the options while idle.

The chat composer can turn speech into editable draft text for Hecate Chat,
direct-model chat, or a coding agent chat. Dictation is not part of the chat
execution route. The route selector can contain two route classes:

1. **Transcription provider** is the existing cross-browser baseline. The
   composer records with `getUserMedia` and `MediaRecorder`, then posts the
   bounded audio to the explicitly selected OpenAI, Groq, LocalAI, or compatible
   provider through Hecate. When no route has been saved, Hecate prefers the
   first available provider; provider options are ordered local first.
2. **Browser speech service** is available only where the browser exposes Web
   Speech. It must be selected explicitly because processing is controlled by
   the browser and may use its vendor's cloud service. Hecate does not call this
   route local, does not send its audio through the Hecate API or Tauri IPC, and
   does not invoke experimental static on-device language-pack probes while the
   composer mounts.

Hecate never silently moves between client recognition and provider routes
after a failure. A saved explicit route remains selected while it is available;
otherwise the operator sees a route/setup state instead of an undisclosed
fallback.

Every route is capped at two minutes in the UI. The 10 MiB API limit applies to
provider recordings only. For those recordings, the composer stops every
microphone track when recording ends, the active chat changes, or the component
unmounts. Hecate sends audio only to the selected provider generation, with no
cross-provider retry or failover, and does not retain it. Client recognition is
stopped or aborted on the same lifecycle boundaries. The transcript is inserted
at the current textarea selection with readable boundary spacing. It remains an
ordinary editable draft and is never sent automatically.

All built-in composer routes require a secure context (HTTPS or the loopback
Hecate URL). Provider recording additionally requires `getUserMedia` and
`MediaRecorder`; client recognition requires a supported Web Speech
implementation. The macOS, Windows, and Linux desktop apps expose these browser
capabilities through their platform webviews. Linux and Windows desktop
provider capture remain experimental pending real-machine microphone smokes.
The composer reports an unsupported route separately from provider setup, and a
denied microphone request leaves the draft and the rest of the composer usable.

When permission was denied, browser users should open the current site's
controls in the address bar, change **Microphone** to **Allow**, and reload the
page. Desktop users should enable Hecate in the operating system's microphone
privacy settings and restart the app. On macOS, provider recording uses
**System Settings → Privacy & Security → Microphone**; browser-managed
recognition may additionally require **Speech Recognition** permission. On
Windows use **Settings → Privacy & security → Microphone**, including
desktop-app access, and verify speech services are enabled for the
browser-managed route.

macOS Dictation and Windows voice typing (`Win+H`) can type directly into the
focused composer without using Hecate's route selector. Their audio,
permissions, processing location, and retention are controlled by the operating
system; Hecate receives only the resulting text.

The dictation route is independent of the selected chat model or External
Agent. A Claude Code, Codex, or Anthropic chat can use a client speech route; it
needs a separately configured speech-to-text provider only when a provider
route is selected. **Connections → Speech-to-text route readiness** shows the
ready and unavailable provider routes, their local/cloud boundary, and repair
reasons. The built-in provider routes are OpenAI
(`gpt-4o-mini-transcribe`), Groq (`whisper-large-v3-turbo`), and LocalAI
(`whisper-1`). Operators can also opt an env-configured OpenAI-compatible
provider into the same typed contract. Text-to-speech/read-aloud is a separate
output capability and is not part of dictation routing. See
[Providers](../operator/providers.md#dictation-providers) and the
[Runtime API](runtime-api.md#dictation-api).

### Read aloud

A settled assistant message exposes **Read aloud** when the browser or desktop
webview provides Web Speech synthesis and reports at least one voice with
`localService=true`. Hecate assigns that voice explicitly; it never falls back
to an undeclared browser default that may use an online speech service. If no
local voice is available, the action directs the operator to install or enable
a system voice. Hecate revalidates the selected local voice for every
chunk and stops instead of switching voices if that identity disappears.
Text-to-speech requires an operator click and no microphone permission.

Read aloud is client playback, independent of the selected model, provider,
Hecate task, or coding agent adapter. It does not call a Hecate API or persist
speech state. The client converts only the visible assistant `content` from
Markdown to speech text. It keeps non-URI link labels and inline code,
preserves literal JSX/HTML-like source and entity spelling exactly as visible,
replaces URI-shaped text—including labels, inline code, and tag-like attribute
values—with “link,” omits fenced code with an audible marker, and excludes
attachments, MCP Apps, activity/tool rows, diffs, raw output, timing, usage,
context packets, and debug bundles.
Mutable streaming, queued, running, failed, and cancelled responses do not
expose the action.

The transcript owns one speech queue. Starting another response stops the
current one; Stop, chat navigation, message invalidation, and transcript
teardown cancel playback. A system synthesis failure stops the queue and
surfaces a visible operator notice. Source parsing is capped at 48,000
characters, speech output at 12,000 characters, and each utterance at 500
characters. An audible truncation notice is retained whenever either source or
output is bounded. Browser and Tauri webview support remains
capability detected because installed voices and synthesis engines vary by
platform.

### File attachments

Chat attachments have two ownership-specific admission modes:

- A Hecate-owned turn accepts UTF-8 text/code and PNG/JPEG/WebP input with Tools
  on or off. Text does not require image capability; actual images require
  at least one matching routable provider/model route with effective
  `image_input="supported"`. `unknown`, `none`, and support reported only by a
  blocked route fail closed. Tools-on agent loops keep only an opaque input
  reference in task state, hydrate the body immediately before execution, and
  replace attachment blocks with a non-sensitive marker in conversation artifacts.
  Same-input approval resumes and retries rehydrate that marker through the
  opaque reference and stay pinned to the admitted provider generation after
  first dispatch; a later chat prompt replaces or clears the reference. A
  failure before dispatch does not make the transcript eligible to rehydrate
  that file as prior provider context.
- A coding agent turn accepts arbitrary non-empty files once its normal
  workspace, adapter, and required launch controls are ready. ACP resource links
  are the baseline. Hecate uses an inline image or embedded resource only when
  the live ACP session reports that capability; otherwise it privately stages
  the file and sends a resource link.

The image-capability rule is an explicit Hecate Chat runtime requirement;
provider-compatible `/v1` multimodal requests retain upstream passthrough when
custom-provider discovery cannot prove image support, but image-bearing
compatibility requests cannot fail over to another provider and revalidate the
selected provider instance immediately before dispatch. Their encoded JSON body
is limited to 32 MiB with a 60-second read deadline.

Both chat modes accept at most four files per message. Native text/code files
must be non-empty UTF-8, with no binary control characters other than tab,
newline, and carriage return. Markdown, JSON, CSV, and source files are treated
as plain text, not executed or parsed into instructions. Tools-on receives
metadata and private `read_attachment` / `search_attachment` tools for the
current input only. Files are not copied into the task workspace. Reads return
at most 32 KiB, and literal search returns bounded excerpts; older private tool
results receive explicit omission notices when the retained-excerpt budget is
reached. Same-input resume revalidates access, but does not replay completed
reads. A later turn without new attachments does not acquire the prior files.

Tools-off includes whole files only within a conservative context estimate:
one UTF-8 byte per token, less ordinary conversation/framing, with a quarter of
the advertised context window plus 4096 tokens reserved. Unknown windows use
a 64 KiB allowance before conversation overhead. Current-message overflow
returns `chat.text_context_too_large` before transcript commit or file disclosure,
with guidance to enable Tools or attach an excerpt. Older eligible history
outside the budget receives an explicit omission marker. This estimate is not a
vendor-tokenizer or image-context guarantee. PDF/DOCX extraction, OCR,
archives, and other binary documents are not supported by native Chat.

Hecate checks the budget again against the final model immediately before
provider I/O, including policy-driven model changes. If that later check fails,
the already-committed turn settles as failed without sending file text; its
attachments remain available to download. Tools-on also refreshes its private
excerpt allowance against the final recorded model before accepting read/search
results and before model calls.

All accepted files are limited to 5 MiB per upload; the combined
files on one message are limited to 12 MiB. Hecate-owned
images are also limited to 8000 pixels on either axis and 16 megapixels. Hecate
checks their magic bytes, declared media type, and decoded dimensions, fully
decodes the bounded image, then records a server-generated id and SHA-256
digest. Coding agent files retain their bounded bytes and declared media type
without being interpreted as active content by the operator UI. The composer
supports file selection, drop, and browser/webview-provided clipboard files.
The current Windows/Linux desktop Ctrl+V fallback reads text only; use the file
picker or drop for file input on those desktop hosts. An attachment-bearing draft cannot be
queued while the chat is busy. Switching between Hecate Tools modes or into a
coding agent keeps compatible drafts; switching into a Hecate route that
cannot accept every selected file remains blocked.
Because the browser keeps those local `File` drafts in memory only, it also
requests confirmation before a page reload or close would discard them. On
submit, the UI atomically transfers the exact prompt and `File` values out of
the visible composer before upload starts. Those submitted values remain owned
by one in-flight turn, and reload protection remains active, until the turn
settles. Later composer edits therefore belong to the next turn; removing or
replacing a visible draft cannot mutate the already-submitted request. The
originating chat retains that ownership fence so a late response cannot replace
another chat or restore Files into the wrong composer. Starting or switching
chats, deleting a chat or project, changing runtime ownership, and compacting
are blocked while the owner is live. Visible image drafts apply the same
project-delete guard after navigating away from their owning chat. Individual
chat deletion and project deletion acquire a tokenized chat ownership
reservation before their backend request
starts and retain it through the outcome. While that reservation is held, the UI
rejects new image selection, image-turn submission, chat/session ownership
changes, and queued-message drain.
The confirmation for an in-flight chat or project deletion remains
non-dismissible and cannot be confirmed twice, so the operator cannot return to
the composer and create a newer draft that successful active-chat or
project-scope cleanup would clear.
Reservation acquisition also conflicts with explicit and first-message session
creation until the create request settles. Deferred tool-result continuations
check the queue-lineage generation and session/project deletion tombstones
before every stream or completion write, so a late response cannot repopulate
fenced chat state.
This closes the interval where a draft could otherwise appear after the guard
check but before a successful destructive response fences the deleted sessions.
These browser reservations are UX admission only. The backend gate remains the
authoritative cross-tab fence and returns `chat.session_create_conflict` for a
create that overlaps project deletion.
Destructive operations on an existing Chat also close that Chat's backend
lifecycle before cancelling or checking its active Turn. Request snapshots are
leased and released, allowing inactive lifecycle state to be reclaimed after
all delayed requests drain. A turn that registers first is cancelled and
awaited; a delete, project delete, or native-session close that closes
admission first makes a delayed turn return `409 chat.session_stopping` before
user-message append, attachment claim/body read, or provider, task, or ACP
dispatch. Overlapping destructive operations remain refcounted for admission
but execute serially and reread the authoritative session after acquiring
ownership, so stale task or native-session fields are never dispatched.
Task-backed Hecate Chat deletion additionally closes the shared task-origin
mutation gate. It waits for already-admitted Task start, retry, resume,
continue, retry-from-model-call, and approval-resolution mutations, then
cancels every non-terminal Task Run whose durable Task origin names the Chat while no later
mutation can enter. The gate remains held through transcript deletion and
commits that deletion before release, so retained Task history stays
inspectable but cannot be restarted or requeued after its chat owner
disappears. Execution mutation also checks durable chat ownership, preserving
that fail-closed behavior after a runtime restart while allowing
validator-backed in-memory gate state to be reclaimed.
While that attachment turn is live, an explicitly submitted text-only follow-up
is rejected without clearing or persisting it in the browser queue. The text
stays in the composer and can be submitted after the attachment response reaches
a known outcome. This prevents an ambiguous attachment POST from releasing its
local owner and automatically draining later text against stale or unknown
transcript state. The mode-specific Stop control remains available for the exact
submitted turn while the browser stages file drafts, including the short interval where an
implicit first turn is creating its session and no session ID exists yet. That
unknown-session projection belongs only to the active detached composer; an
unrelated preparatory session create is not presented as agent work. Before the
message POST begins, Stop owns a generation-bound, monotonic local cancellation
token. The same `AbortSignal` reaches session creation and upload, and the turn
rechecks the fence before message dispatch even when an intermediary ignores
the signal. If an ignored session-create abort returns a known acknowledgement,
Hecate records and binds the message-empty session shell and its create-time
title metadata, then stops. Stop does not promise metadata rollback, but it does
guarantee that, after cancellation wins, the exact turn sends no message and
starts no provider, task, or ACP work. The local cancellation owner remains
visible until that exact submit has restored its prompt and Files and unwound.
During unconfirmed message admission the control is withheld. It
reappears on the server path only after a non-empty session ID is bound and an
authoritative busy snapshot confirms admission. The composer announces stopping
progress as a polite live status and uses mode-specific labels for direct model,
task-backed, and coding agent turns.

After server admission, a successful Stop response means only that cancellation
was signalled. Its point-in-time session body may still be non-terminal. The UI
keeps an exact session/turn terminal fence, drops reordered busy snapshots and
new approval requests from that turn, and settles only from its matching live
stream or message POST, or from a session GET begun after Stop was accepted. The
visible Stop owner waits for that proof only up to a bounded deadline; releasing
the owner on timeout does not release the terminal fence or make stale approvals
actionable. An initially rejected Stop removes the provisional fence first,
then reconciles session and approval state independently so either catch-up read
may stall without wedging chat controls. If a retry fails while an earlier
accepted Stop is still unsettled, the UI restores that fence, renews its bounded
settlement window, and keeps the original turn stream available for terminal
proof.

A definite rejection restores the original prompt and Files and
preserves any newer unsent text as one editable composer draft. Hecate retries
failed draft cleanup once. If both deletion attempts fail, the UI preserves the
typed submission error and warns that retained server copies may consume
attachment quota until a later upload reclaims them after they are at least 24
hours old. The operator can delete the chat to release those copies immediately,
or remove the restored draft and wait until after 24 hours before another upload
triggers reclamation. If an upload response itself is lost or an unrecognized
5xx response cannot prove rejection, the UI treats that upload as ambiguous. It
restores the exact prompt and Files without automatically retrying, deletes only
the drafts whose ids were acknowledged, and warns that one unlinked copy may be
hidden until the same later-upload reclamation or chat deletion.

Attachment bodies live in the Hecate-owned chat attachment store selected by the
chat backend (`memory`, SQLite, or Postgres). Transcript messages contain only
immutable metadata and a session-scoped content URL; binary data and base64 are
never stored in session JSON, SSE snapshots, traces, logs, or the browser's
local queued-prompt storage. The UI loads stored previews through the normal
Hecate-native API client, including the runtime-token header when that optional
guard is configured, cancels body reads when previews move outside the viewport,
offers an explicit retry after load failure, and revokes its temporary object
URLs. Non-image files never load automatically or render inline: an explicit
Download action fetches the guarded blob, starts a browser download, and revokes
the temporary object URL after the click has been processed.

Uploads begin as deletable drafts. A session may stage at most eight unlinked
drafts totaling 40 MiB. Staging another upload atomically reclaims unlinked
drafts older than 24 hours across all sessions before applying that quota, so
an eligible stale browser draft cannot permanently block a later staging
request. Sending claims every referenced draft
atomically against deletion; a failed transcript append releases the claim,
while a successful append permanently links the bodies. Linked transcript
attachments do not count against draft quota and never expire before session
deletion. Draft and linked attachment bodies together are capped at 512 MiB per
chat.
The aggregate cap is 512 MiB for memory and 4 GiB for SQLite/Postgres; the
operator can delete chats to release that retained storage.

The upload snapshots the chat lifecycle before reading the session, then
rechecks that generation immediately before attachment persistence. If a
delete or native close wins while the body is being validated, persistence is
not attempted and the upload returns `409 chat.session_stopping`. If
persistence was admitted first, the destructive operation waits for it before
session-scoped cleanup. A post-create ownership check still rolls back a body
when an external store observes concurrent owner loss; if that rollback cannot
be confirmed, the API returns a sanitized `500` rather than a false definite
`404`, and clients must treat the upload result as ambiguous.

Claims carry the intended user-message id as a durable fence. If an append or
commit result is ambiguous, Hecate checks the transcript before releasing any
body. On startup, exact committed metadata links the claim, an absent message
releases it, a deleted owner purges every body for that session, and conflicting
metadata stays claimed and non-deletable. Before project chat cleanup, a live
orphan sweep compares attachment session IDs with authoritative transcript rows
and removes bodies only for missing owners. It does not inspect or resolve
pending claims. This lets a project-delete retry finish cleanup if chat deletion
committed before its attachment cleanup.

Direct model history rehydrates recent, non-compacted image turns only for the
outbound provider request. Hecate reserves up to 12 MiB of stored image bytes per
request, newest first. If older images do not fit, the model receives an
explicit omission marker; transcript metadata and the operator preview remain
available. Historical bytes are rehydrated only for the same configured
provider generation recorded on the original turn. Provider selection prefers an exact
configured runtime name, then a unique normalized runtime name, then a unique
stable alias; ambiguous aliases fail closed. Configured providers participate
in identity resolution even when they currently report no models. The resolved
route carries an opaque, internal generation identity in addition to its
canonical name. Managed-provider identity remains stable across an unchanged
runtime reload, but endpoint, account, configuration, credential rotation, or
delete-and-recreate changes it. Legacy transcript rows without a generation and
runtime-only providers that have been recreated receive an omission marker, as
do provider switches and unresolved Auto boundaries. The identity contains no
secret-derived material and is not exposed by the chat or model APIs,
telemetry, logs, or errors. For an explicit provider, admission pins that
provider generation while policy may still rewrite the requested model. The
executor rechecks the generation against the live registry immediately before
the provider call. A same-name replacement, live alias reassignment,
normalized-name takeover, or removal therefore fails the turn without
disclosing bytes to the replacement.
Attachment-bearing requests may retry on the selected provider, but Hecate disables
cross-provider failover. If an Auto-routed provider receives bytes and then
fails, the failed transcript still records that attempted provider/model and
trace correlation. Context compaction keeps original transcript rows but
replaces the older model-facing window with the normal context summary.

For tools-on Hecate Chat attachment turns, the task runtime atomically records the
exact provider/model/generation on the run at the final gateway dispatch
boundary, immediately before provider I/O. This distinct final-dispatch marker
allows the first policy-rewritten model while making later recovery and
same-input retries exact. It is preserved through cancellation and stale-run
requeueing, so recovery cannot send the image to a different provider. It is
intentionally not a transcript disclosure marker: Hecate stamps the user row
only after a dispatched provider call returns attempted-route metadata. A
final pre-dispatch validation or durability failure leaves the transcript
marker empty.

A process-wide two-slot native attachment-turn gate bounds the transient memory held by
attachment claims, historical body hydration, base64 expansion, provider
serialization, and in-flight provider calls. A saturated attachment turn returns
`429 chat.image_turn_busy` with `Retry-After: 1` before claiming a draft or
mutating the transcript. The existing error code also applies to text files.
Turns without current files and without eligible historical file bodies do not
consume a slot. Upstream errors on hydrated text-file requests use fixed safe
wording rather than retaining possible file echoes. Ordinary assistant responses
may quote file contents and remain part of the conversation; this is not DLP.

A separate process-wide two-slot External file-turn gate bounds attachment
claim, hydration, private staging, and the synchronous ACP prompt lifetime
across workspaces. Saturation returns
`429 chat.external_file_turn_busy` with `Retry-After: 1` before claiming a
draft or mutating the transcript. Text-only coding agent turns do not consume
this slot.

```mermaid
flowchart LR
    Draft["Composer file draft"] -->|"multipart upload"| API["Hecate Chat API"]
    API -->|"snapshot + recheck"| Lifecycle["Per-session lifecycle generation"]
    Lifecycle -->|"counted file persistence"| Bodies["Chat attachment store"]
    Destructive["Delete or native close"] -->|"advance generation + drain"| Lifecycle
    Draft -->|"message + attachment ids"| API
    API -->|"Hecate images or text"| TurnGate["Native attachment admission"]
    TurnGate -->|"claim drafts"| Bodies
    API -->|"append metadata, then link bodies"| Transcript["Chat transcript metadata"]
    Transcript --> Hydrate["Direct-model history or agent-input resolver"]
    Bodies -->|"bounded transient hydration"| Hydrate
    Verification["Manual tool verification"] -->|"matching provider, model, generation, expiry"| ToolFence["Durable tools-on task fence"]
    ToolFence -->|"exact route only"| AgentLoop["Task-backed agent loop"]
    Hydrate -->|"transient text or image blocks"| Router["Capability-aware router"]
    Router -->|"name + opaque generation"| Fence["Live provider fence"]
    Fence -->|"exact instance only"| Provider["Selected provider"]
    TurnGate -. "permit held until provider returns" .-> Provider
    Hydrate -->|"tools-on rich prompt"| AgentLoop
    AgentLoop -->|"atomic final-route record before I/O"| TaskFence["Durable rich-input dispatch fence"]
    TaskFence -->|"exact route on retry"| Provider
    AgentLoop -->|"artifact marker; no file body"| TaskArtifacts["Task conversation artifacts"]
    API -->|"Coding agent files"| ExternalGate["Coding agent file admission"]
    ExternalGate -->|"claim drafts"| Bodies
    Transcript -->|"Coding agent turn"| ACP["Live ACP session capabilities"]
    Bodies -->|"inline/embedded when supported"| ACP
    Bodies -->|"baseline fallback"| Resource["Private staged resource link"]
    Resource --> ACP
    ExternalGate -. "permit held until ACP returns" .-> ACP
    Bodies -->|"guarded content GET"| Preview["Image preview or explicit file download"]
```

Coding agent sessions may expose ACP-advertised `available_commands` on the
session snapshot. This is the latest complete, provider-owned replacement
snapshot, not a Hecate command registry: it can contain aliases or
workspace-provided commands, and an explicit empty list clears older hints. A
live ACP notification takes precedence over an older session-create,
prompt-result, or config-result snapshot. The picker labels these hints
**Coding agent**. Selecting one inserts the command text. Submitting sends
it to that agent even if Hecate has a local shortcut with the same name.

### Hecate-owned chat commands

Type `/` at the start of a message to see actions available here. On a phone,
tap **+** for the same actions alongside **Attach files**. If only attachments
are available, **+ Files** opens the file picker directly.

- **Project** · `/goal` opens goal setup for the selected project teammate.
  Review the owner and objective before starting or replacing a goal.
  `/plan` prepares a request. **Draft plan** creates a proposal for review in
  Projects without calling a model.
- **Private memory** · `/remember` opens a private draft for the selected
  teammate. Review the lesson before saving it.
- **Hecate** · `/compact` appears when there are older messages to summarize.
  The phone menu offers it only with an empty draft. **Summarize** can call
  the configured model. Original messages stay in the conversation.

The other shortcuts below still work when typed. Use local commands without
file attachments. Selecting an action never sends a message or starts a task.

Project-linked Hecate Chat also receives a bounded Hecate-owned prompt prelude
with project-root metadata, role hints, enabled skill metadata, active work,
and accepted project memory excerpts. Roots and skills are metadata only: the
chat path does not read root files or inject `SKILL.md` bodies. When Cairnline
is the configured read source, that prelude and its context-packet metadata are
assembled from the active embedded or sidecar Cairnline project graph rather
than requiring a native Hecate project row. Coding agent sessions may share
the same project filter and sidebar scope, but their prompt packing remains
agent-owned and does not receive this Hecate prelude.

| Command               | Available when                          | Behavior                                                                    |
| --------------------- | --------------------------------------- | --------------------------------------------------------------------------- |
| `/goal [objective]`   | Eligible project teammate selected      | Opens goal setup for review.                                                |
| `/remember [text]`    | Native teammate conversation            | Opens the private lesson editor.                                            |
| `/correct [text]`     | Native teammate conversation            | Pick a lesson and review replacement wording.                               |
| `/forget [search]`    | Native teammate conversation            | Pick a lesson and review deletion of all its versions.                      |
| `/proposal <request>` | Hecate Chat is linked to a project      | Drafts a Project Assistant proposal from the request.                       |
| `/plan <request>`     | Hecate Chat is linked to a project      | Drafts a Project Assistant plan proposal from the request.                  |
| `/work <request>`     | Hecate Chat is linked to a project      | Drafts a project-work proposal from the request.                            |
| `/handoff <request>`  | Hecate Chat is linked to a project      | Drafts a project handoff proposal from the request.                         |
| `/review <request>`   | Hecate Chat is linked to a project      | Drafts a project review proposal from the request.                          |
| `/diff`               | Hecate Chat has a workspace             | Opens the workspace changes panel.                                          |
| `/model`              | Hecate Chat is open                     | Opens chat settings focused on provider/model controls.                     |
| `/settings`           | Hecate Chat is open                     | Opens the chat settings panel.                                              |
| `/status`             | Hecate Chat is open                     | Opens the chat settings/status details panel.                               |
| `/task`               | Hecate Chat is open                     | Opens the active task when one exists; otherwise opens the Tasks workspace. |
| `/project`            | Hecate Chat is linked to a project      | Opens the linked project in Projects.                                       |
| `/connections`        | Hecate Chat is open with app navigation | Opens Connections for provider/model and coding agent setup.                |
| `/context`            | Hecate Chat is open                     | Opens the chat context/settings panel without sending a chat message.       |
| `/compact`            | Hecate Chat is open                     | Compacts older Hecate-owned transcript context without sending a message.   |

Submitting a project command without text after the command returns a composer
notice and does not draft a proposal. Unknown slash commands in Hecate Chat are
submitted as ordinary chat text, matching the normal composer path.

In existing native sessions without a teammate, Chat settings include
**Workspace execution** and the **Tools** toggle. **Compact command output**
is also available in teammate conversations. **Managed workspace**
(`persistent` or `ephemeral`) keeps the selected source folder untouched and
provisions task-backed turns in a separate Hecate-owned workspace. **Current
folder** (`in_place`) lets tools write directly to the selected folder and is
therefore the explicitly destructive posture. The two managed values remain
distinct persisted settings, but currently share clone/copy provisioning;
the UI intentionally renders both as one stable **Managed workspace** choice
until their lifecycles differ. Existing `ephemeral` sessions retain that API
intent while showing the same managed choice. Git-worktree provisioning can be
added behind the managed-workspace contract without changing the operator
choice. Coding agent chats do not expose this control: their ACP sessions
always own the selected workspace in place.

New teammate conversations always use a persistent managed workspace.
For ordinary sessions without a teammate, a project-linked chat can inherit the project's workspace
default as coordination intent, while Hecate snapshots and enforces the value
on the chat and backing task. An empty or direct-model-only Hecate Chat may
change posture, including when it started from a linked Project default. While
that write is pending, the requested value is shown immediately and message
submission, attachments, route controls, and chat-setting edits pause until
Hecate confirms or reloads the authoritative value. The composer announces the
pending state and associates it with the disabled Send and attachment controls.
After its first task-backed segment exists, the selector is locked so one
transcript cannot silently switch between managed and live-folder execution. A
managed Task Run atomically replaces the session and launching message paths
with the actual generated execution path, keeping Review, Files, and evidence scoped to
the files the agent changed. If a provider/model/MCP change starts a new task
segment, it reuses that managed root so unstaged and untracked work remains
visible to the next agent.

All non-empty Hecate settings writes share the same exclusive turn boundary,
including Compact command output changes. If the atomic Task/Run link cannot be
confirmed after retry and an authoritative reread, Hecate cancels the backing
Task Run, terminalizes the assistant as failed, and keeps Review/Files closed. A
same-`client_request_id` replay returns that terminal transcript without
dispatching another Task Run. Durable chat-origin metadata remains a fallback Stop
path if the first cancellation attempt could not be confirmed.
Until that origin Task Run is terminal, Hecate also rejects another turn instead of
starting a second backing task against an incompletely linked transcript.

In ordinary chats without a teammate, Tools decides whether future turns stay as direct model calls or enter the
Hecate task runtime. If tools are on but the selected model is known not to
support tool-calling, Hecate keeps the chat usable by sending the turn as direct
model chat and showing that state in the chat header. Compact command output is
per-chat RTK support. It is off by default; if `rtk` is installed in the
gateway process `PATH`, you can enable it in the conversation settings.
When enabled, future shell/git tool calls in task-backed turns launch as
`rtk sh -lc <command>`. Hecate still performs its own approval, policy,
sandbox, timeout, and output-limit checks; RTK only changes the command output
shape the model sees. Task Run activity carries the resulting argv and
`hecate.sandbox.rtk.enabled` flag so debugging can confirm whether a command
actually used RTK. When compact output is enabled, telemetry also carries
`hecate.sandbox.rtk.command.before` and `hecate.sandbox.rtk.command.after` so
operators can compare the command Hecate validated with the argv that RTK
wrapped.

The operator UI's **Hecate** agent choice uses chat sessions under
`/hecate/v1/chat/sessions` for both tools-off direct model turns and tools-on
task-backed turns. Session ownership is stable (`agent_id="hecate"`), and
every Hecate-side message persists as `execution_mode="hecate_task"` —
the tools-on/off axis is recorded on each message's `tools_enabled` boolean
instead of split across two execution-mode values:

- **Model** segments (`tools_enabled=false`) call the gateway/router directly
  and store user/assistant messages without creating Tasks.
- **Task-backed Hecate Chat** segments map a tools-on stretch of a chat to one
  visible `agent_loop` task. The first tool-enabled prompt creates the task;
  follow-up prompts continue the latest terminal Task Run when the previous segment
  was also task-backed. If tools are re-enabled after a direct model segment,
  Hecate creates a new task-backed segment in the same transcript.
  While a task-backed segment is queued, running, or awaiting approval, the
  whole Hecate Chat session is busy: direct model sends are blocked too, so one
  transcript cannot race a live task loop against a separate model turn. The
  composer shows the busy state with **Open task** and **Stop** actions so the
  operator can jump to the canonical Task view or cancel the active loop.
  If the operator submits another prompt while the backing Task Run is still busy,
  the UI keeps it in a local **Queued next** FIFO and submits it automatically
  after that Run or approval reaches a terminal state. Queued prompts preserve
  the originating chat session and project plus the selected
  runtime/model/workspace snapshot from the moment they were queued, so
  switching to another chat cannot drain a prompt into the wrong transcript and
  project deletion can remove prompts observed only by another tab. Legacy
  records with unknown project ownership and raw records that cannot be audited
  make deletion cleanup report failure instead of claiming all matching prompts
  are gone. Unknown-owner records are also quarantined after a project tombstone
  because their unrelated ownership cannot be proven; new project-free records
  carry an explicit empty owner and do not trigger that warning. A
  browser-profile project tombstone rejects new queue admissions and purges late
  records in other tabs and after reload. Single-chat deletion uses the same
  fence shape at session scope, before prompt cleanup, so a stale tab cannot
  recreate queued work for a server-deleted chat. Queue items plus project and
  session tombstones carry the browser-profile queue-lineage generation observed by
  their writer. Every item mutation uses a new immutable revision-scoped
  physical key; the previous exact revision is retired only after the new record
  is verified. Duplicate surviving revisions pause the whole local queue until
  storage events or manual cleanup make the lineage unambiguous.

  Remove writes a generation-scoped SHA-256 tombstone for the exact canonical
  payload before deleting immutable revisions. The same payload stays consumed
  if a stale tab rewrites it. A different ready payload with the same id is kept
  as a local queue-id conflict and must be removed and submitted again to obtain
  a fresh id; a different `submitting` payload stays fenced for explicit status
  reconciliation. These hash tombstones contain no prompt but reveal equality
  and remain until queue or site-data cleanup.

  Previous releases used mutable unscoped or revisionless item keys. Migration
  copies a valid row into an immutable revision and records a prompt-free
  fingerprint marker. The mutable prompt remains as a suppressed shadow because
  local storage cannot atomically compare and delete it without risking a newer
  cross-tab replacement. Matching shadows remain consumed after delivery or
  removal; changed shadows surface as blocked conflicts. Explicit browser-queue
  or site-data cleanup removes the retained legacy prompt, marker, and exact-item
  tombstones. The queue cleanup also post-audits the older prompt-bearing
  whole-array key so a write that races its snapshot makes cleanup fail instead
  of being silently retained. The disabled server reset endpoint does not invoke
  this browser action.

  ```mermaid
  flowchart LR
      Mutation["Queue mutation"] --> Revision["Immutable generation + revision key"]
      Revision --> Snapshot["Cross-tab logical snapshot"]
      Remove["Logical Remove"] --> ExactHash["Exact payload-hash tombstone"]
      ExactHash --> Snapshot
      Legacy["Mutable legacy row"] --> Marker["Migration fingerprint"]
      Marker --> Snapshot
      Cleanup["Explicit browser-queue cleanup"] --> Revision
      Cleanup --> ExactHash
      Cleanup --> Marker
  ```

  Parseable inconsistent generation metadata remains visible and blocked for
  manual cleanup; malformed or unreadable records, markers, or tombstones make
  admission and cleanup fail closed even when their contents cannot be rendered.
  Ordinary ready/retryable items can be edited or removed while waiting. A
  parseable stale-generation item exposes Remove as an exact cleanup retry; an
  ambiguous submission fence must first be reconciled, and unreadable or
  persistently failing storage requires manual browser site-data cleanup. Modern
  immutable prompt revisions are removed after successful submission, explicit
  removal, or session/project pruning; suppressed legacy shadows can remain
  until reset. Each queued item id is also sent as the optional
  `client_request_id`. Hecate atomically
  binds that key to the user transcript row before backing-turn dispatch, so
  concurrent tabs and explicit same-payload retries receive the current
  authoritative session without launching duplicate backing-turn provider,
  task, or ACP work. Admission-time semantic compaction is separate provider
  work and may precede that commit. Hecate keeps the pending reservation alive
  throughout that work and conditionally verifies its owner token and payload
  fingerprint again immediately before commit; losing the reservation fails
  the send before backing-turn dispatch. Reusing a committed key after editing
  any payload field fails closed with `409 chat.client_request_conflict`. Review the
  authoritative transcript, remove the conflicting queue item, and submit a new
  turn with a new queue id only if its text is still needed. Every successful
  keyed message response includes
  `message_request.replay` and `message_request.committed_message_id`. The first
  completed request reports `replay=false`; a same-payload retry reports
  `replay=true` and the exact already-committed user message id, even when the
  original assistant turn is still running. Hecate does not expose the key,
  fingerprint, payload copy, or internal lease token in this metadata.
  Once admission reaches the keyed commit, Hecate gives the atomic user-row/key
  write a short bounded server-owned persistence window, so a disconnect cannot
  turn a successful durable commit into an apparent failure. An unkeyed
  user-message write remains request-bound until it succeeds. After the user row
  commits, separate bounded windows create the running assistant, attach
  task/run ownership, and settle terminal assistant/session state.
  Direct-model execution remains request-bound and persists a cancelled terminal
  assistant after disconnect. A coding agent turn becomes server-owned once
  its running assistant row is durable: losing the message POST or session SSE
  connection ends only that response/stream, while ACP execution, approvals,
  streaming persistence, and terminal settlement continue. The operator can
  still stop the turn, while chat close/delete and Hecate shutdown also cancel
  it. The 30-minute Chat-turn ceiling instead ends and terminalizes the turn as
  failed.
  The tools-on Hecate task watcher is likewise server-owned after commit and
  continues across browser disconnect until the task finishes, the operator
  stops it, or the 30-minute Chat-turn ceiling expires. That ceiling ends the
  chat watcher and terminalizes the chat turn; it does not cancel the
  orchestrator-owned Task. A Task that remains active, including one awaiting
  approval, stays visible and independently cancellable in Tasks. In-flight
  coding agent turns are not resumed after a Hecate process restart; startup
  reconciliation marks their running assistant interrupted. Replaying the key
  observes the durable turn and never launches another provider, task, or ACP
  dispatch.
  The browser keeps a replayed queue item at the FIFO head until the exact
  committed user message has a terminal assistant before the next user message,
  with the same exact `turn_id`. Missing or mismatched Turn identity fails
  reconciliation closed; the browser does not fall back to segment, Task, or
  Run identity. It
  observes the live stream and polls the authoritative session concurrently; if
  terminal proof is unavailable, the item remains `reconcile_required` and later
  queued work does not drain.
  Hecate projects the backing Task Run activity into the transcript, links each
  assistant turn back to its backing Task/Run, and can approve/reject pending
  task approvals inline. Low-level artifacts stay under transcript **Details**,
  while Tasks remains the canonical Run/artifact view. On refresh, the UI
  rehydrates the active Hecate Chat from the persisted session/task snapshot so
  queued, running, and awaiting-approval states stay visible without sending a
  new prompt.
  If a task-backed MCP tool returns an MCP Apps resource, the transcript renders
  the captured app iframe directly in the assistant message body and keeps the
  compact tool activity row collapsed below it as audit metadata.
  If the project-linked agent loop drafts a Project Assistant proposal, the
  transcript shows a `Project Assistant proposal` activity with proposal
  title/action-count metadata and a **Review in Projects** action. The linked
  artifact is the handoff; Hecate does not create a second Project Assistant chat
  thread.
  Deleting a Hecate Chat cancels any non-terminal backing Task Run before the
  transcript is removed; the backing Task record remains in Tasks for audit and
  artifact history.
  When the backing provider supports streaming, the running assistant message
  updates from the task conversation artifact before the Task Run completes.

  API responses include canonical `turn_id` and derived `turn_kind` on messages,
  plus transcript segments. Clients should use `turn_id` for exact Chat Turn
  identity and `turn_kind` (`direct_model`, `hecate_task`, or `external_agent`)
  for UI routing. `run_id` remains exclusively the backing Task Run identity
  on task-backed messages.

- **Coding agent** sessions map one chat session to one supervised ACP
  session such as Codex, Claude Code, Gemini CLI, DeepSeek Harness or Grok Build. Composer
  controls may be ACP-owned session options or Hecate-managed launch options;
  they stay separate from Hecate provider/model routing.

Coding agent sessions persist Hecate's operator-facing shell plus the
agent-owned native session handle. Listing chat sessions does not start or
reattach agents. Opening a single coding agent session, or subscribing to
its stream, attempts to load the stored ACP session handle so Hecate can refresh
agent controls before the next prompt. If the agent cannot restore that
native session, the transcript still opens from Hecate's store; the next send or
agent setup action can start a fresh native session and keep the shell intact.
Opening a chat never silently replaces the stored native session handle with a
fresh agent session.

The chat session API shape used by the operator UI is in
[`runtime-api.md`](runtime-api.md#get-hecatev1chatsessions), and coding agent
behavior is in [Coding agents](external-agents.md).

## Activity rendering

Hecate uses one compact activity vocabulary across Hecate Chat transcripts and
Task Detail. This is deliberate: an operator should see the same story whether
they stay in Teammates or open the canonical Task/Run view.

Chat titles are operator metadata and can be renamed from the Teammates sidebar.
Renaming works the same way for Hecate Chat, direct model turns, and External
Agent sessions: it only changes the visible session title, not the transcript,
workspace, runtime segment, provider/model snapshot, or agent-owned native
session.

The shared renderer keeps the high-signal path visible:

- model calls / thinking
- tool calls
- approval requested / approved / rejected / cancelled
- workspace changes
- final answer
- terminal outcome

On a phone, expand the activity summary to read the full activity names.
For a live background command, use **Stop** beside its name to stop just
that command.

Lower-level task artifacts, raw output markers, and internal bookkeeping are
grouped under **Details**. Hecate keeps those details collapsed by default so the
conversation stays readable; Task Detail opens the activity section by default
because that view is already a run-inspection surface. Task Detail can also
show a per-row **Advanced** disclosure with raw activity metadata such as
step/artifact/approval ids, tool kind, path, timestamp, and summary payload.
Repetitive command rows are collapsed into a single **Ran N commands** group;
expanding that group shows the commands and any captured output in one layer so
operators do not have to click through nested output disclosures. Command and
read-context rows keep raw output out of the compact row and show normalized
line breaks inside the output card.
Workspace changes have one primary surface: the per-turn file badge and the
workspace changes panel. The panel has two jobs: **Review** shows the current
workspace in three fixed groups—**Staged**, **Working tree**, and
**Untracked**—while **Files** shows a bounded, curated workspace tree separately
and keeps folders collapsed until the operator expands or searches. A path that appears
in more than one Git layer gets a distinct opaque review-entry id in each
group. Transcript activity may mention that workspace changes exist, but it
should not duplicate raw patches or render a second diff viewer when the richer
workspace review is available.

Use the checkboxes in **Review** to track which text and diff previews you’ve
read. The count and **Next unreviewed** follow the current search, skip
metadata-only entries, and count staged and working-tree previews separately.
The next preview opens with keyboard focus, wrapping to the first unchecked
match. Marks stay in memory while the chat and workspace remain selected,
including when you close and reopen the panel. Reloading or leaving Teammates
clears them. On refresh, a changed preview loses its mark and shows **Changed
since review**. Removed or unavailable previews lose their marks too. These
checks do not approve changes, affect Git, or authorize discard.

Tracked entries carry bounded inline unified diffs. Untracked regular UTF-8
files carry bounded inline text; binary, oversized, symlink, special-file,
nested-repository, conflict, and unavailable previews remain visible as typed
metadata instead of being opened through a generic path endpoint. An untracked
preview source is capped at 256 KiB. Tracked inline bodies and the source bytes
inspected for untracked previews share one 4 MiB preview budget with duplicated
legacy compatibility content. Binary source bytes consume the budget even
though their bodies are not returned, bounding classification work.
Hecate snapshots effective external Git excludes before inventory, does not
list paths ignored by those rules, and serves every live review with the
private, no-store `Cache-Control` policy.

Review completeness and discard availability are deliberately separate. A
staged change remains visible and can still produce a complete read-only
review, but staged and untracked entries are never discardable here. Git
intent-to-add, assume-unchanged, skip-worktree, and unmerged state appear as
review issues and make the review incomplete. Conflicts, truncated layers,
omitted entries, and oversized working-tree previews also keep the UI from
claiming a complete view. These states no longer make the review disappear;
the panel renders the available evidence and explains why discard is closed.
Tracked Gitlinks are shown as read-only nested-repository entries because a
root patch cannot safely restore their nested state.

Discard confirmation is offered only when Hecate separately captures one
exact, complete raw, workspace-scoped **unstaged tracked** patch (index →
worktree). The UI binds confirmation to the root-bound `workspace-sha256:`
`discard.revision`, not an entry id, display patch, diff stat, historical
message diff, or legacy top-level patch-only `sha256:` compatibility field.
Staged changes, hidden index flags, conflicts, incomplete working-tree previews,
tracked Gitlinks, or a changed snapshot leave `discard.available=false`.

For an available discard, Hecate first closes and drains the owning chat's
session lifecycle, then attempts an exclusive closure in the shared
process-local workspace registry. The registry treats canonical parent and
child roots as overlapping, so active task admission/execution, coding agent
turns and live ACP terminals, task-patch apply/revert, or an operator terminal
on either root blocks the discard. A live ACP terminal keeps its own writer
lease after its creating turn settles and releases it only after exit is
observed. Hecate also scans bounded, paginated projections of durable
non-terminal task runs and other active chat sessions for the same overlapping
workspace before it trusts the final snapshot. The ceiling applies after
historical terminal/inactive rows are excluded, and an oversized active-owner
inventory fails closed.

With those gates held, Hecate checks the workspace directory identity, index
flags, and staged state again, recaptures the complete raw unstaged tracked
patch, and requires its root-bound discard revision to match the reviewed
token. Conditional
reverse apply reserves Git's conventional index lock, rechecks the reviewed
patch's live index baseline, and performs a non-mutating apply preflight before
changing selected paths from those exact bytes. A committed or staged baseline
change, index contention, replaced workspace root detected by the checks, or
ordinary overlapping worktree edit returns `409` before mutation. The real
apply uses a bounded server-owned context, so client disconnect is not a
cancellation authority. A failure after preflight is reported as
`outcome_unknown`, not as a false no-op conflict; cleanup and refresh failures
also produce typed operator warnings, close further discard, and require a
fresh inspection. Unrelated and non-overlapping edits remain in the worktree.
The shared registry is process-local, not a distributed lock.

Discard controls remain disabled while the UI knows agent work is queued,
running, or awaiting approval, but the API is the authority for every
active-work, review-completeness, staged-state, index-state, and revision
conflict. The discard request accepts one strict JSON object up to 1 MiB and
never authorizes staged changes or untracked-file deletion.

For failed tool rows, Task Detail also previews stdout/stderr artifacts captured
for the same tool step, including an explicit empty-stream note when stderr was
captured but contained no bytes. Artifacts from other steps are intentionally
not linked into that row, so a failed command cannot appear to have output from
an unrelated tool call.
When a tool row fails, Hecate may show its own **Advanced** disclosure with
capped previews of the backing Task's non-empty stdout/stderr artifacts plus an
**Open task output** escape hatch for the full capture. Empty streams stay
hidden there; open the Task view when you need to confirm whether stderr was
captured but empty.
