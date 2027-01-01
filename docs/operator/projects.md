# Projects

Projects are durable coordination spaces inside Hecate. Use them when you want
history, memory, roles, assignments, evidence, handoffs, and context inspection
to stay attached to one body of work over time.

A project does not have to be a GitHub project, a code repository, or even a
folder on disk. Rootless projects work for planning, research, writing, ops, and
design. Add a local folder only when Hecate should discover workspace guidance,
register local skills, or launch work against files.

## First Setup

1. Create a project with a clear name and optional purpose.
2. Attach a local folder only if the project starts from files.
3. If a folder is attached, run **Set up project** to discover portable
   workspace guidance and local skill metadata, then review the proposed memory
   candidates and role changes before applying them. A rootless project starts
   directly with **Create first work**.
4. Set provider, model, Work policy, memory, and source defaults when the
   project needs teammate conversations, Hecate Tasks, or coding agents.
5. Review and create the first work item.

The guided start stays on Project Overview until the first work item exists.
It presents one primary action at a time; supporting setup choices remain
available without competing with that action.

The UI calls reusable launch posture **Work policies**. The stable stored and
API names remain `agent_presets` for the resource and `agent_preset_id` for
references while that alpha-era terminology is retired from operator-facing
language.

Work policies are global Hecate runtime configuration, not Project records.
Manage them from Settings and select a `hecate_task` or `any` policy directly
when creating a standard Task, or reference one from Project and role defaults.
A standalone Task freezes the selected policy's runtime posture at creation but
does not activate project memory, context sources, skills, roles, assignments,
or any other Cairnline state. Project-assignment launch adds those coordinated
context rules separately.

| Guided state           | Primary action                       | Operator control                                                                        |
| ---------------------- | ------------------------------------ | --------------------------------------------------------------------------------------- |
| Checking setup         | None                                 | Wait for the server-backed readiness projection.                                        |
| Setup unavailable      | **Retry**                            | Hecate assumes neither setup nor work state.                                            |
| New rooted project     | **Set up project**                   | Review checklist details or open Project Settings first.                                |
| New rootless project   | **Create first work**                | Add files, sources, roles, and launch defaults later if the work needs them.            |
| Setup proposal         | **Apply setup**                      | Inspect every proposed action, or dismiss it without writing.                           |
| Setup started, no work | **Create first work**                | Edit the suggested title, brief, owner, priority, and optional root before creating it. |
| First work created     | The server's current Overview action | Open the exact work item and continue from its selected-work next action.               |

```mermaid
flowchart TD
  A["Add project"] --> B{"Needs local files?"}
  B -->|"No"| C["Rootless project"]
  B -->|"Yes"| D["Attach optional workspace"]
  C --> I["Review and create first work item"]
  D --> E["Guided start on Overview"]
  E --> F["Set up project"]
  F --> G["Review setup proposal"]
  G -->|"Dismiss"| E
  G -->|"Apply"| H["Ready for first work"]
  H --> I
  I --> J["Open exact work item"]
```

Setup is reviewable. Hecate may propose roles or memory candidates, but the
operator applies or dismisses them. Setup does not launch agents, write project
memory automatically, install skills, or inject skill bodies into prompts. A
rootless project does not need a placeholder folder: purpose, sources, memory,
and roles can provide setup context without claiming that a local folder
exists. If a new project has no active workspace and therefore no local setup
inputs, server readiness makes **Create first work** the primary action. Sources,
roles, files, and runtime defaults can be added later when the work needs them.
If setup reports that there is no guidance or skill metadata to apply, the
guided start makes **Create first work instead** the primary recovery and keeps
**Retry setup** available as a supporting action. Other setup failures keep
**Retry setup** primary and surface first-work creation as an alternative.

The onboarding checklist is backed by
`GET /hecate/v1/projects/{id}/setup-readiness`, a read-only server projection
over project defaults, roots, context sources, memory, memory candidates,
skills, roles, and work items. Use the checklist for missing settings and setup
detail. The server returns **Set up project** when an active workspace can be
inspected for guidance and skills, and **Create first work** when a rootless
project can begin without that setup. The guided rail consumes the returned
readiness flags and typed actions; it does not store a second setup-complete flag
or derive portable project state in the browser.
When setup context exists and the project has no work items yet, first-work
creation opens with a draft title, brief, and owner role for operator review.

Project names and concrete root paths are unique in the Projects coordination store.

## Open, Copy, And Return To Project Work

Hecate uses stable browser paths for its workspaces: `/teammates`, `/projects`,
`/tasks`, `/connections`, `/observability`, `/usage`, and `/settings`. Switching
workspaces updates the address and removes project-only details from any
non-Projects path. Old `/chats` links still open in **Teammates**. For example,
`/chats?chat=<session_id>&message=<message_id>` becomes
`/teammates?chat=<session_id>&message=<message_id>` without losing the target.

Projects addresses become more specific as you move into the cockpit:

| Destination      | Address                                                        |
| ---------------- | -------------------------------------------------------------- |
| Projects         | `/projects`                                                    |
| Project Overview | `/projects?project=<project_id>`                               |
| Work queue       | `/projects?project=<project_id>&view=work`                     |
| Exact work item  | `/projects?project=<project_id>&view=work&work=<work_item_id>` |
| Timeline         | `/projects?project=<project_id>&view=timeline`                 |
| Memory           | `/projects?project=<project_id>&view=memory`                   |
| Skills           | `/projects?project=<project_id>&view=skills`                   |

Overview is the default, so it does not add `view=overview`. If Work has no
item in the address, Hecate selects a valid current or first item and replaces
the address with its exact identifier. The project named in the address takes
priority over the project or workspace you last opened.

In a browser, open the project, view, and work item you want, then copy the
address from the browser. Reload restores that destination. Back and Forward
return through workspace, project, tab, and work-item choices without creating
duplicate project records. A shared link works only for someone connected to
the same Hecate runtime and Cairnline project store; it is not a portable export
and does not grant permission to launch or change work.

Workspace icons, project rows, workspace tabs, and work-item rows are browser
links. Use the browser context menu, middle click, or Command/Ctrl-click to copy
or open a destination separately; an ordinary click stays in the current Hecate
session.

Hecate keeps an exact link in place while it checks the project catalog. If the
project does not exist in this runtime, the cockpit shows **Project not found**
and does not open another project. If the project exists but the work item does
not, Work remains open with a notice and the valid queue; choose another item
explicitly. New projects that still need onboarding always open the guided
Overview, even if an old link names Work, Memory, Timeline, or Skills.

The Tauri desktop app uses the same paths inside its webview, but V1 does not
show an address bar, provide a native **Copy link** action, or register an
operating-system deep link. Copy/share entry is therefore a browser workflow;
use Hecate's browser address on the target runtime when a restorable link is
needed.

## Teammates and project rosters

A teammate has one name, description and optional Chat profile across this
Hecate runtime. For example, Athena can be the Architect on one project and
a reviewer on another. You can [create a teammate from instructions](../runtime/chat-sessions.md#create-a-teammate-from-instructions)
before choosing a project. The new Work policy applies to native conversations.
Adding the teammate to a project and assigning work are separate steps.

Open **Teammates** and choose a scope. Use **…** beside a name for the profile.

- **No project** shows the personal directory. Choose **New teammate** to
  create someone without adding them to a project, or open a named profile
  and choose **Edit teammate**. Changes apply across the runtime.
- Select a project to see its active roster. Open a profile to inspect
  **Work history** or **Private memory** for this membership. Expand
  **Current work** to see recurring work and active assignments among the
  last 30 project tasks. Reopen this section for a fresh snapshot.

Status updates about every 10 seconds while the sidebar is visible. It
reflects work in the selected scope only. A pending approval takes priority
over running work. Missing or incomplete data doesn't mean someone is idle.

Choose **New conversation** or reopen a listed thread. A project profile
lists conversations started with that teammate during the current membership.
It also shows [background goals](../runtime/chat-sessions.md#background-goals)
they own, even in threads started with someone else. If another teammate
helps, their Task appears under their own activity. The goal stays with
its owner, including while a helper waits for approval.

Use **Projects → Project roster** to manage membership, responsibilities
and removal. If a selected project has no teammates, choose **Open project
roster** in the new conversation picker.
This opens the roster for that project without adding anyone or starting
a conversation. To add someone:

1. Choose **Add teammate**. Pick an existing teammate or **Create new
   teammate** and enter a name and optional description.
2. Choose a **Project responsibility** or leave **No responsibility**.
   Several teammates can share a responsibility. Each teammate has at most
   one responsibility per project.
3. Choose **Create and add** or **Add to project**. Use **Change
   responsibility** to update just this project, including when a previous
   responsibility is no longer available.

Set **Chat profile** when creating a teammate or choose **Edit** on an
existing entry. Pick a Work policy with tools enabled for **Hecate Chat**
or **All Hecate work**. Review the write, network, approval and browser
settings before saving. Manage these policies in **Settings → Work policies**.
Choose **No profile** to clear the link. If a profile is unavailable,
replace or clear it before starting a chat or addressing a new project
message to that teammate.

The profile applies to new [personal conversations](../runtime/chat-sessions.md#personal-teammate-conversations)
and to that teammate's turns in **every** project. Existing personal chats
keep their original policy. A project responsibility grants no permissions,
and the Chat profile doesn't change assignments or coding agents.

Open **Work history** beside a current member to inspect their recent
native conversation tasks and assignments for this membership. Changing
responsibility or leaving and rejoining starts a separate sample. A rename
doesn't. [How to read the results](../runtime/chat-sessions.md#teammate-work-history).
Expand a trend to compare similar first attempts. To check a lesson separately,
use [Benchmark lessons](../runtime/chat-sessions.md#benchmark-lessons). This
doesn't start an assignment or publish anything to the project.

**Private memory** beside that member is for [operator-approved lessons](../runtime/chat-sessions.md#private-teammate-memory)
specific to this membership. In a project conversation, choose the member
with **@**, then use `/remember`, `/correct` or `/forget` to review changes to
that same notebook. It is not Cairnline project guidance. Changing
roles suspends applicability until you review and correct the lesson. A
departing member's notebook becomes inaccessible; completing removal or
deleting the project deletes it, even if the same teammate rejoins later.

Look for **Suggested from project work** in that same panel. Hecate can
[recognize a package manager](../runtime/chat-sessions.md#learning-from-project-work)
from matching manifest and lockfile observations. Confirming adds a private,
expiring lesson. It doesn't publish project guidance or authorize recall.

To [share a saved lesson](../runtime/chat-sessions.md#sharing-a-project-lesson),
open the source teammate's **Private memory**, choose **Share**, pick another
roster member and review the wording. **Confirm sharing** makes only that
version available to that teammate. **Stop sharing** ends future access;
it doesn't withdraw past messages or change anyone's files.

To [use private lessons](../runtime/chat-sessions.md#using-lessons-on-a-task)
on an assignment, select a roster member in **Review & start**. Use a
native task preset with **Project memory** set to **Include** and a specific
provider and model. Preview the lessons and check **Use these lessons**.
The default visible-only preset doesn't send them. A stale selection needs
a new assignment or a fresh review before launch. The notebook and delivery
records stay in Hecate, separate from portable coordination.

To work together in one thread, select the project in **Teammates**, open
the first responder’s profile and select **New conversation**. Switch with the
**@** picker to [hand over the next turn](../runtime/chat-sessions.md#project-teammate-conversations).
Members without a responsibility can participate too. These conversations
use Hecate's task runtime and do not create portable assignments.
To let the selected member ask colleagues to work in the same files,
choose [**Delegate this turn**](../runtime/chat-sessions.md#delegating-a-project-turn).
Select only members whose permissions you want available for this request.

For ongoing work by one member, choose [**Background goal**](../runtime/chat-sessions.md#background-goals)
instead. The goal stays with this conversation and its managed files. It
doesn't create a Cairnline work item, assignment or schedule.

When you **Assign work**, choose a responsibility. For a Hecate Task, open
**Review & start**. If the roster has matching teammates, choose one under
**Teammate (optional)** or leave **No teammate** selected. Hecate never
picks someone automatically, even if only one person matches. Human and
coding agent assignments still use the responsibility alone.

The assignment and task show the teammate's name at launch, even after a
rename or retry. This is attribution only: it does not change the prompt,
model, Work policy, approvals or access. If the selection is out of date,
reopen the launch review and choose again.

**Remove** affects only this project. Review the member and the loss of their
private project lessons, then choose **Confirm removal**. An idle teammate leaves immediately.
If the teammate has queued or running tasks, or work waiting for approval,
Hecate lists the affected tasks and asks you to choose:

- **Finish current work, then remove** keeps the listed runs going, including
  their normal approval steps. The teammate leaves automatically after the
  last one ends. Use **Review removal** to stop the remaining work sooner.
- **Stop work and remove now** cancels those runs and their pending approvals.
  Stopping does not undo actions already taken. If Hecate cannot confirm
  cancellation, refresh the roster and review the remaining work before retrying.
- **Cancel** leaves the roster and work as they were.

Both removal choices block new assignments to this teammate and new attempts
on the old membership. Changing responsibility also blocks new attempts on
the previous membership. Adding someone back does not revive old tasks.
Start a new assignment to change owners.

**Edit** updates the directory entry across this runtime. Deleting a project leaves its
teammates in the directory. To delete a directory entry, remove the teammate
from all projects, then select them under **Add teammate** and choose
**Delete from runtime**. Existing tasks retain the teammate's ID and name
at launch.

The [directory and rosters](../runtime/runtime-api.md#teammates-and-project-rosters)
use Hecate's [storage backend](deployment.md#storage-backend). With
`HECATE_BACKEND=memory`, they reset on restart even though the project and its
responsibilities persist in Cairnline.

### Teammate messages

Suppose Athena found a failing build and you want Hermes to investigate
later. Select the project and open Athena's completed Run in **Tasks**.
Under **Run overview**, choose **Message teammate** and select Hermes.
Check the excerpt for sensitive information before choosing **Send to
mailbox**. This works with native project teammate conversations,
assignments and recurring work. It doesn't start a Run.

In **Teammates**, select the same project, open Hermes's profile
and expand **Messages**. Choose **Review message** to read the unverified
excerpt or **Source run** to inspect the original. **Open draft** checks the
message again and starts a fresh conversation with Hermes under his current
Chat profile. Edit the quoted draft and send it when ready. No files, tools,
permissions or private notebooks transfer with the message.

Messages stay until you **Dismiss** them, even after opening a draft.
Dismissal removes the reference, not the original Run or an existing draft.
There are 20 slots per project member, one per Run. Close and reopen
**Messages** to refresh. If the roster changed, close the profile and
choose **Refresh profiles** before reviewing new senders.
SQLite and Postgres preserve messages across
restarts; the memory backend does not. Removing either teammate or changing
their role invalidates the message. If the original Task is deleted or its
answer changes, the message can no longer be opened. Dismiss the reference
to free its slot.

### One-time reviews

To get a second opinion on Athena's report, open the completed Run in
**Tasks → Run overview → Message teammate**. Pick Hermes, check the exact
excerpt for sensitive information and select **Request a one-time review**.
Choose a model, enter a positive cost ceiling and choose **Send & request
review**. This creates a separate Task instead of a mailbox message.

Hermes evaluates the quote, not the underlying files. The built-in
**Review QA** policy requires approval for tools and starts in an empty
read-only workspace without network or browser access. The model still
receives the quote, which is retained in the review Task's prompt, even
if you delete the source. No private notebook, previous approvals,
transcript or other files are copied.

Open **Inbox** to check progress and open the review or its source Run.
The newest 20 reviews appear separately from pending approvals. If the
request times out, check **Inbox** or **Tasks** before trying again. A
saved Task that hasn't started can be started from Tasks. You can retry
the review there; a second request for the same Run and membership is
blocked while the review Task exists. A review can't be scheduled, used
as a failure trigger or forwarded as another teammate message.

### Parallel work

Use **Projects → Project roster → Parallel work** on a local runtime with
two current teammates. For example, ask Athena to fix a parser bug and
Hermes to add a regression test. The two Tasks are independent: neither
sees the other's edits. They don't create Cairnline assignments.

1. Choose an active project folder at the root of a local Git checkout.
   Keep the runtime data directory outside that checkout so the private
   copies stay separate from the source.
   Both teammates can read **every committed file at HEAD**. Commit any
   inputs first. Local edits and untracked files aren't copied.
2. Select two different members. Give each a title, distinct instructions,
   a tools-enabled Task Work policy and a positive cost ceiling. Choose
   routing for both or keep the policy defaults. Chat profiles, private
   lessons and conversation history don't carry over.
3. Choose **Review both Tasks**. Check the commit, prompts, access and
   budgets before **Start both Tasks**. Each review can create one pair
   and expires after 15 minutes. Hecate saves both Tasks together, then
   starts each separately. With the default single worker, Runs queue in
   sequence. For overlap, start Hecate with
   `HECATE_TASK_QUEUE_WORKERS=2`. Capacity and approvals still apply.
4. Open either Task for progress, approvals and cancellation. If you lose
   the response or a start isn't confirmed, check **Tasks** first. A new
   review can create another pair even with identical instructions.
   Approving a tool keeps that Run's checkout. A new Run gets a fresh
   checkout of the original commit. If HEAD moved, review a new pair
   instead. Copies may remain on disk.
5. In a completed Run, choose **Review Git patch**. Apply or Revert on a
   proposed edit affects only that private checkout. The download contains
   the reviewed net changes to tracked files, including staged additions,
   not unapplied proposals or untracked files. Keep HEAD unchanged. Inspect
   the Run workspace directly for unsupported changes such as binary files,
   symlinks, conflicts or patches over 1 MiB.

Nothing merges automatically. Inspect each patch before downloading. In
a clean destination checkout, verify `git rev-parse HEAD` matches the
displayed base. Run `git apply --check <patch>` before `git apply <patch>`
for each selected patch. Stop on conflicts. Inspect the combined diff,
test and commit yourself. Separate Git metadata prevents accidental shared
edits; it isn't a security boundary for unrestricted tools.

### Recurring work

Use a **Background goal** to advance one objective in a conversation.
Use **Recurring work** to repeat instructions on a clock, when a Task
fails or when another teammate reports, starting fresh each time. This is a Hecate Task, separate from a portable project
responsibility (role). A teammate doesn't need a role to own one.

1. Open the project roster. Next to a teammate, choose **Recurring work**
   → **New recurring work**. Name the Task and give standalone instructions,
   for example: “Read RELEASE.md and flag unchecked items. List the blockers
   in your final answer. Don't change files.”
2. Select a tools-enabled Task Work policy, such as **Review QA**. For this
   example, choose a copy of the active folder containing RELEASE.md.
   Otherwise each run starts with an empty workspace. The teammate's Chat
   profile, conversation, private lessons and other members' access do not
   carry over.
3. Create the Task. Nothing starts yet. Review the saved instructions,
   permissions, requested model, folder and cost ceiling. Then set a
   [Schedule](../runtime/runtime-api.md#schedule-fields-and-endpoints).
   For weekdays at 09:00 in Madrid, use `0 9 * * 1-5` and `Europe/Madrid`.
4. Return here for the next trigger and recent occurrences. Choose **Open
   Task** to inspect runs, handle approvals or read the result. Pause to
   stop new triggers without interrupting an active run. Deleting the
   Schedule removes its trigger history, not the Task or its runs.

If Hecate restarts during a model request, **Open Task** may show an
interrupted call and a failed Run. Check usage with the provider before
choosing **Retry**. The first request may have incurred a charge. A retry
starts a new Run. Future scheduled triggers remain independent.

For a failure-triggered review, choose **Set schedule → When a Task fails**
and select one Task in the same project. For example, watch a build Task
and give Athena these instructions: “Inspect the release configuration in
your project copy. Report any missing files and suggest what to check next.”
Athena sees her saved instructions and the folder you chose, **not** the
failed Task's prompt, output, or workspace. **Recent occurrences** shows
the source Task and failed Run IDs so you can inspect that failure in Tasks.

The picker lists eligible Tasks among the latest 200 in the project.
Conversations, Tasks with private recall and other teammate responsibilities cannot trigger work on failure.
Only new **failed** Runs count, not cancellations, old failures or missed
triggers while paused. If several fail before the scheduler picks up work,
only the latest triggers a review. Pausing, changing the watched Task or
deleting that Task drops pending triggers. A deleted source leaves the
schedule paused. Check **Inbox → Reports** for the latest completed review.

Only select small, trusted folders. Each scheduled run copies the current files,
including ignored and untracked files that may contain secrets. It excludes
`.git` metadata and doesn't run in place. Copies can accumulate on the
runtime host. Each new occurrence can incur model costs; a ceiling applies
to each fresh run, not to the total over time. Raising the Task ceiling on
resume also affects future runs.

Keep the runtime running for timely starts. Missed times coalesce into one
occurrence on restart. If the previous run is active, including waiting for
approval, Hecate skips the next occurrence. Use SQLite or Postgres to keep
work across restarts.

If a trigger fails, check that the original folder is still active and
available and the teammate's membership hasn't changed. Removing and
re-adding someone doesn't reactivate old work. Pause or delete the old
Schedule from **Tasks**, then set up new work for the current member.

#### Automatic report reviews

To have Hermes check Athena's reports:

1. Enable Athena's recurring schedule or failure trigger. Under Hermes,
   create separate **Recurring work** with instructions such as “Check
   the reported risks and list any missing evidence.” Choose **Review QA**
   or another read-only policy without network or browser access, and set
   a positive cost ceiling per run.
2. On Hermes's Task choose **Set schedule → When a teammate reports**.
   Select Athena's Task, check the permissions, workspace, requested model
   and cost, then confirm sharing and **Save schedule**.
3. Check **Inbox → Reports** for the latest review. **Recent occurrences**
   on Hermes's schedule identifies the source Task and Run.

Each new successful scheduled run can send the first 16 lines or 1,600
characters of its final answer, whichever comes first, to the reviewer's
model. That unverified text may contain sensitive details. Hermes gets
a fresh workspace and his own instructions, not Athena's workspace,
permissions, logs or private lessons. Manual runs and reviews never
trigger another review. Pending reports coalesce; a busy reviewer skips
that occurrence. Each enabled rule can incur its own costs: two reviewer
Tasks watching the same source can start two separate reviews.

Uncheck **Schedule enabled** and save, or remove Hermes's schedule, to stop
future sharing. Pausing or removing Athena's schedule, or changing it to a
one-off or a review, also pauses Hermes's rule. Re-enable it explicitly.
This discards pending work, not active runs or already delivered excerpts.

### Teammate inbox

Open **Inbox** in the status bar. The button reads **Waiting for you**
when something needs attention. Otherwise it shows **Reports** for
completed recurring work, **Reviews** for [one-time reviews](#one-time-reviews)
or **Inbox** when both are available.

**Approvals** appear first. Choose a request to jump to the exact action
in its Task or open the coding agent's permission dialog in its conversation.
Opening or dismissing the review leaves the request pending. Read the
details before you decide. If the request has already been handled, reopen
**Inbox** for the current list.

The **Teammates** section shows:

- **Background goals** that need your input or review, paused, failed or
  were interrupted. Open the conversation to inspect the latest report.
  If a linked Task is still running or waiting for approval, check the Task
  first. Opening a goal never continues it. For **Ready for review**,
  [accept the result or request changes](../runtime/chat-sessions.md#review-a-result)
  in the original conversation. Unlike **Hide**, acceptance clears that
  goal across tabs and devices using the same runtime.
- **Recurring work** whose latest trigger failed to start, or whose latest
  scheduled run failed. Open the Task to check its schedule or failed run.
  Pausing the schedule or a newer successful occurrence clears the alert.

**Reports** appears automatically below requests when a teammate finishes
recurring work. For example, after Athena's daily build check, open
**Athena · Check builds** to read the final answer in that run. The inbox
shows the project, completion time, steps and artifact count, not the
answer itself. If the run disappears before you open it, refresh the
inbox. Hecate won't substitute a different run. A completed run can still
report problems. Check the
evidence in the Task before relying on the answer. If no final answer was
retained, the Task says so. Long answers have a **Read more** preview.

To ask about a finding, choose **Ask Athena** beside the answer in the
original project. Check the recipient, Chat profile, workspace and quoted
text, then choose **Open draft**. In **Teammates**, edit the question
(for example, “Which failed build should we fix first?”), remove anything
you don't want to share, check the model and press **Send**.

The draft includes the source run's path and up to 16 lines (1,600 characters)
of the unverified answer. It doesn't copy logs, tools, files or the Task's
permissions. This starts a [new project conversation](../runtime/chat-sessions.md#project-teammate-conversations),
not a rerun or a change to the schedule. Opening the draft makes no model
call. If Athena left the roster, even if she rejoined later, the old report
stays readable but you can't start a follow-up from it.

Only the latest occurrence of each enabled recurring Task can produce a
report. A newer occurrence, a different latest run or pausing the schedule
removes it from the inbox. Manual starts don't generate reports. Open
**Tasks** to inspect past runs. Reports don't add to the **Waiting for you**
count. Reading Inbox doesn't send messages or make extra model calls.

Use **Hide** to set a teammate request, report or review aside until this tab reloads.
**Show hidden** lets you restore it. A new launch, occurrence or changed
status can bring the work back. You can't hide approvals.

This is a view of current work, not a notification history. It shows up
to 50 teammate requests, 20 reports and 20 reviews, newest first in each section,
considering the 200 most recently active goals. An unavailable
section doesn't mean it's empty; refresh it to try again.

## Work Flow

For each work item:

1. If pristine work has no responsibility, choose **Add responsibility**. Name
   and description are enough; expand **Instructions & execution defaults**
   only when needed.
2. Choose **Assign work**, then select the responsibility and who does the work:
   **Human**, **Hecate Task**, **Coding agent**, or **External MCP worker**.
3. Optionally open **More options** to draft with Project Assistant, record
   evidence, or create a handoff.
4. Start Human work directly. For local execution, review readiness and
   context first. External MCP work waits for a connected worker to claim it.
5. Use the selected work item's **Next action** to record evidence, resolve a
   review, decide a handoff, or return to the assignment that needs attention.
6. Review closeout and mark the work done only after the readiness checks are
   clear.

Assignments keep their own execution records. Projects coordinate the work.
Use Tasks and Teammates to supervise runs and coding agent sessions.
Starting a Hecate Task assignment requires the task runtime. Preparing a
coding agent assignment uses the agent-chat adapter runtime and does not
require the Hecate task runtime to be configured.
Human assignments create neither runtime. **Start work** claims the portable
assignment for the Hecate operator and records its Cairnline start time;
**Mark complete** records Cairnline completion. **Resume work** returns work
that is waiting for review to active progress. Advanced assignment editing can
record review, failure, or cancellation explicitly, but responsibility,
destination, and workspace stay fixed once Human work starts. A workspace is
optional, so the same flow works for rootless research, planning, design, and
administrative projects. Failed and cancelled assignments block closeout.
Open **Replace assignment**, enter a reason and select **Queue replacement**.
The new attempt inherits the responsibility, workspace and destination. The
old result remains visible in history. Only one successor can be created per
attempt. If someone else replaces it first, Hecate refreshes the assignment
and shows the conflict. Check the recorded reason before continuing. Add
evidence linked to the new assignment before closing work.

**External MCP worker** queues work for a [project-scoped worker](../runtime/mcp.md#project-worker).
New assignments default to Hecate Task when neither the responsibility nor
the assignment specifies a destination. Before connecting a worker to an
existing project, check its responsibilities and queued assignments. Earlier
Hecate versions could store an unspecified destination as `mcp_pull`. Set
those records to **Hecate Task** if they should run locally.

The worker reserves the assignment, reads its context and reports progress.
A reservation does not mean execution has started. The operator can inspect
the worker label and review evidence. Only the external host can launch this
work. Resolve worker approval requests on the external host. Operations
flags expired reservations for attention. Before recovering one, verify that
the host has not started execution.

Projects using only Human or external MCP work can run without local model,
provider or workspace settings. Health checks launch prerequisites when work
needs a local launch.

The project header's **Needs Attention** panel is server-derived from
`GET /hecate/v1/projects/{id}/health`. It surfaces compact setup and operations
signals such as missing defaults, missing roots, Work policy or skill
reference issues, pending handoffs, review follow-up, stale assignment links,
empty memory/context posture, and pending memory candidates. The menu also
shows the server summary counts for setup, memory, context, and work follow-up
so the operator can see why the project needs attention before opening a
specific item. The panel opens existing surfaces only; it does not create
records, launch agents, or write memory. Like Project Operations, Needs
Attention rows use a typed server-provided `action` object for follow-through;
compact row fields are display metadata, not a second routing authority.
The trigger moves keyboard focus into the panel, **Escape** returns focus to
the trigger, and each row's primary and supporting actions remain separate
keyboard controls. At narrow widths the panel stays inside the project
workspace, including a 320px viewport. The project identity and global actions
use separate header rows there so the identity remains readable and every
header action keeps a 44px touch target.

The default **Overview** starts with Project Operations when the server finds
actionable project state: missing launch defaults, pending approvals, blocked
or stale assignments, queued assignments that need preflight, pending handoffs,
memory candidates awaiting review, review artifacts that need follow-up,
missing completion evidence, work items ready for closeout, or work items that
need their first assignment. When no actionable work remains, the server can
offer a low-priority latest-work operation so the operator can reopen the most
recently updated work item without the client inventing a separate fallback
order. Each operation routes to an existing surface such as Project Settings,
Work, Memory, or assignment preflight.
Clients route these items through the server-provided `action.type`; `kind`
explains why the item appears, while `action` is the follow-through contract.
Draftable operations seed the normal Project Assistant proposal rail; the
operator still reviews and applies typed changes before Hecate creates durable
project records.
After a project mutation, the client reloads Overview activity, health, setup
readiness, and operations from the server. These are refreshed projections, not
locally maintained project state, and a response for a previously selected
project must not replace the current project's Overview.
While Projects remains visible, Hecate quietly rechecks operational projections,
the work list, and selected-work detail about every 10 seconds. It checks the
project catalog about every 30 seconds so projects created, renamed, or removed
through Cairnline appear without an app reload. Returning to Hecate after the
window or tab was inactive performs one full catch-up; Memory or Skills also
refreshes when it is the active supporting view.

Passive refresh keeps the last-good content on screen and preserves keyboard
focus. If a refreshed action no longer exists, focus moves to a stable nearby
control and Hecate announces the change. Refresh pauses while Project Settings,
an editor, or a confirmation is open so unsaved operator input is not replaced.
If a read fails, Projects says it is showing the last-known state and keeps that
source represented in the notice until it recovers. Use **Refresh project work**
for operational state, or the active supporting view's own Refresh action for
Memory or Skills.
That explicit foreground refresh clears the previous operation while its read
is in flight; passive refresh does not. If
setup readiness cannot be confirmed before the first work item exists, Projects
shows an explicit retry state instead of assuming setup is complete. If work
already exists, a projection failure is announced without hiding that work, and
the operator can use **Refresh project work** to retry.
When there is no server-backed operation to show, Overview keeps only compact
activity continuity; clients should not derive a second actionable next-action
cascade from project state.
The operations brief is intentionally compact. The server sorts operations by
operator urgency before applying its item cap, and the response summary reports
how many operations were available, returned, and omitted so the UI can show
when lower-priority work is hidden by the cap.

Memory/Context source edits use typed server mutations per source. Adding,
editing, or deleting a source changes project source metadata only; it does not
read local files, fetch remote content, write memory, or change launch context
policy until the operator separately chooses a launch or Work policy posture
that includes enabled sources.

Use the top Project Operations action for the single most useful operator step,
then jump to blocked, active, recent, or memory-review work from the activity
summary before drilling into the full Work queue. Review follow-up and closeout
operations open selected-work detail and focus the named assignment, review, or
handoff when the server provides that target in the typed action. If that exact
record disappeared before detail loaded, Hecate focuses the selected work item,
announces the stale record, and offers **Refresh work** instead of falling back
to a different assignment or artifact. The recovery remains in place while a
refresh is running or fails, and only clears when the exact record appears or a
loaded operations brief no longer requests it. The selected work item's **Next
action** keeps the exact operation chosen from Overview; when that operation is
resolved and disappears from a loaded brief, the rail advances to the next
server-ordered operation for the item. Direct work selection starts with that
same server order. The client does not derive another priority from blocker
text or section order.
Routine queue creation and Project Assistant drafting remain secondary while
that guided action is available.

Closeout readiness is the server contract shared by Project Operations and
selected-work detail. Its structured assignment, review, and open-handoff
references let the UI open the right follow-through without guessing from
display copy. The operator still records evidence, applies a follow-up
proposal, decides a handoff, or closes work explicitly from the existing
surface. If no project operation currently promotes that work item, its
closeout checks remain visible without inventing another primary action.

Before **Start assignment** for a Hecate Task or **Prepare chat** for a
coding agent, the detail view loads
`GET /hecate/v1/projects/{id}/work-items/{work_item_id}/assignments/{assignment_id}/launch-readiness`
and uses its typed `ready`/`blockers` fields as the launch gate. The separate
preflight context packet remains inspectable evidence for the operator; it is
not parsed by the client as the readiness authority.
Human work does not use launch readiness or preflight because it has no runtime
to configure or dispatch.

Each assignment is presented as an execution story. The leading action follows
the current assignment state: **Start work** and **Mark complete** for Human
work, **Record review** while Human work waits for review, **Review & start** or
**Review & prepare chat** while an agent assignment is queued, **Continue in
chat** after a coding agent chat is prepared, **Open task/chat** while work
is active, **Review in task/chat** when operator attention is needed, **Inspect
task/chat** after failure or cancellation, and a review action after completion
when the work item has a suitable reviewer role. **Resume work** remains a
secondary action while Human work waits for review. The
Assigned, Started, current, and Finished milestones use timestamps actually
recorded by Cairnline or the linked Hecate runtime. If no start or finish time
exists, Projects says so instead of using the assignment's general update time
as execution history.

Preparing a coding agent chat leaves the prompt unsent. Projects
derives its presentation from the assignment's canonical execution reference:

| Recorded assignment/runtime facts             | Projects presentation                                                | Leading chat action       |
| --------------------------------------------- | -------------------------------------------------------------------- | ------------------------- |
| Queued assignment, no prepared chat           | Queued                                                               | **Review & prepare chat** |
| Available `chat_session_id`, no `message_id`  | Chat ready; the chat was prepared, but no agent response is recorded | **Continue in chat**      |
| Available chat and `message_id` while running | Agent working                                                        | **Open chat**             |
| Linked chat waiting for operator attention    | Review or approval, according to the authoritative projection        | **Review in chat**        |
| Linked chat failed or was cancelled           | Failed or cancelled                                                  | **Inspect chat**          |
| Linked runtime marked missing or unavailable  | Linked chat unavailable                                              | No chat action            |

After preparation succeeds, Hecate opens the linked chat and seeds its editable
launch draft once. The operator can review or change that draft before sending
the first turn. Unsent drafts stay scoped to their chat session, and returning
to the prepared chat restores its draft without copying text from another
chat. A transient initial selection failure also retains the launch draft for
the next attempt. After an app reload clears transient composer state,
**Continue in chat** rebuilds the launch-context fallback from the current
canonical assignment; a live edit or intentional clear still takes precedence.
If preparation is interrupted before a chat ID is available, Hecate keeps the
latest draft only for the same project and chat setup; changing project, agent,
workspace, provider, or model cannot pull that text into the new chat. While a
chat is being prepared, **Send** and **New chat** stay unavailable, but Hecate
does not label preparation as active agent work or offer **Stop** before a real
turn begins. After you send the first prompt, the exact detached turn is shown
as working and offers **Stop** even while Hecate is still allocating its chat
ID. Stop aborts that create where possible and guarantees that, after
cancellation wins, the exact turn does not send a message or start model, task,
or coding agent work. If the create completes despite the abort, the
acknowledged message-empty chat shell and its create-time title metadata remain
available; Stop is a dispatch fence, not metadata rollback. Once submitted, a
turn stays attached to its chat even if you open another one: late responses do
not replace the newer selection. You can queue a message for another selected
chat, but a detached new-chat draft waits until the current local turn finishes
rather than being attached to the wrong chat. During allocation the submitted
composer stays locked, keeps keyboard focus, and fixes its provider, model,
agent configuration, and MCP controls to the captured request. Selecting an
existing chat releases those controls for that chat. An explicitly prepared
launch draft remains editable while its chat is being prepared, but its captured
route and configuration stay fixed. If a message fails after the chat exists, Hecate keeps it as an
unsent message in that source chat. **Restore saved message** swaps it into the
composer without discarding a newer draft.
While a linked chat is loading, Hecate announces **Loading chat…** and withholds
the composer until the selected chat ID and server record agree. A late
dashboard refresh or older chat-create response cannot replace the operator's
newer chat choice, remove its queued prompt, or pair its draft with another
chat.

Projects does not persist another prepared/active lifecycle; Cairnline remains
the portable assignment authority, and Hecate projects the linked chat and
message IDs into the existing execution reference.

If a Human start was interrupted after Cairnline saved the operator claim but
before work began, the story says **Starting** and offers **Finish starting**.
Only a pristine same-operator claim can use this recovery; a prepared or
competing claim remains blocked without offering progress actions. Editing is
hidden after Human work reaches a terminal outcome. Marking Human work failed
or cancelled requires a second, explicit confirmation; choosing a progress
change resets unsaved destination edits so the two changes remain reviewable.
Cancelling work that never started keeps the start time empty.

A reserved assignment is `claimed` until work starts. A submitted result
awaiting review is `awaiting_review`. Review its evidence and record a
decision. An execution paused for permission is `awaiting_approval`.
Resolve a permission request only in the owning runtime. A task or chat
action requires a real execution link.
**Start related chat** is a separate supporting action that creates a new draft.

Pending approvals, errors, missing runtime links, and missing prepared coding
agent chats stay visible. Open **Execution details** for task/run/chat IDs,
provider/model, root, readiness, Context Inspector, and canonical evidence.
The selected assignment projection is authoritative for those facts and
actions; the separately refreshed activity inbox does not fill in or override
them. These are supporting facts; Tasks, Hecate Chat, and coding agents remain the
execution authorities.

Preset surface is part of readiness: a native Hecate Task assignment accepts
presets for `hecate_task` or `any`, while a coding agent assignment accepts
`external_agent` or `any`. A mismatch blocks launch instead of treating the
preset as a loose hint. For native assignments, Hecate also turns the selected
preset's tools/write/network posture into the created task's runtime policy.
It also freezes the preset's approval posture for that native assignment's
mid-loop tool calls. `require` adds approval to every otherwise-permitted tool
call; `block` refuses only calls that the runtime, mandatory browser gate, or an
MCP server would otherwise send for approval. `inherit` and `allow` add no gate
and cannot weaken those stricter controls. This Work policy layer does not
change pre-execution approval.

After launch, Task Detail shows the snapshotted preset id, effective tools,
approval posture, file access, and network state in **Run overview**. Editing
the preset later does not change an existing task's retries or resumes. An
absent approval snapshot on a non-preset Task adds no Work policy gate.
Read-only assignment tasks keep structured
inspection and proposal-only patch tools, but Hecate omits and rejects broad
shell, Git, direct-write, and interactive-terminal tools. A network-disabled
preset snapshot similarly omits and rejects native HTTP/search without changing
non-preset Task behavior. A tools-disabled snapshot exposes no
native or MCP catalog, starts no MCP host, and denies any unexpected tool call.
A Work policy can retain browser grants while using `block`, but every browser
call requires approval, so launch review warns that those configured browser
capabilities will be blocked.

Coding agent CLIs remain trusted local subprocesses. Their preset
write/network fields are visible launch posture, not a Hecate sandbox around
the vendor CLI; the preset approval field likewise does not replace ACP
permission controls. A tools-on Hecate Chat backing Task uses the approval
policy frozen for that chat or, in a project teammate conversation, for the
selected recipient's turn. It does not borrow project-assignment permissions.
Use the adapter's own controls for coding agents and review the workspace diff.

For a pristine work item, selected-work detail presents one kickoff action.
**Add responsibility** appears only when no project role can back an assignment.
Saving it creates only the Cairnline-backed role and returns focus to the same
control, now labeled **Assign work**. **Assign work** opens the existing
assignment form; creating the assignment does not start it, and focus moves to
the returned assignment story.

Project Assistant follows the queue and selected-work detail in a disclosure.
It is collapsed while idle and opens when a proposal, draft progress, inspected
context, result, or error needs attention. **Draft with Project Assistant**
remains under **More options**; once a proposal exists, **Apply proposal** owns
the primary emphasis.

After a work item has activity, use its Add strip to attach more assignments,
evidence, or handoffs without scanning each section header for separate
actions. A next action for missing evidence opens the same evidence form with
the relevant assignment already selected. The routine path asks for the title,
link, external reference, assignment, and summary; source classification,
provider, and trust details remain under **Advanced source details**.
Assignment choices use project role names and plain status labels. While an
evidence, review, or handoff record is being saved, its dialog cannot be
dismissed or submitted again. After reconciliation, keyboard focus moves to
the saved artifact or surviving handoff instead of falling out of the cockpit.
Handoff edits send only fields the operator changed; a form opened before an
agent decision cannot replay its hidden status or links over newer project
state.

Recording a review now requires the operator to choose a verdict and write the
outcome for the named source assignment before saving. The form separately
identifies the **Review assignment** that is authoring the result. A result that needs follow-up
returns to the normal reviewable Project Assistant proposal flow; it does not
create or start work automatically.

Creating a handoff starts with its title, summary, recommended next action,
source assignment, and target role. Existing target links, execution references,
linked evidence or memory, context references, and provenance stay available
under **Advanced links and provenance**. A pending handoff must still be
accepted, dismissed, superseded, or linked to follow-up work by the operator.
Opening a linked assignment moves focus to its assignment story; the handoff
does not provide a second launch control. Every handoff create, edit, status
decision, or deletion reloads closeout readiness so the next action reflects
the authoritative handoff state immediately. Routine artifact and handoff rows
use product labels such as **Evidence**, **Document**, and **Operator reviewed**;
assignment choices use role display names, while storage vocabulary remains in
advanced forms and API documentation.

Only one handoff change per work item is submitted at a time. Its visible
**Updating handoff…** state and disabled decision controls survive work-item
navigation within Projects, so returning to the work item cannot repeat an
in-flight decision. The combined **Accept and create follow-up** action makes
its handoff decision explicit. A stale or conflicting response reloads the
authoritative handoff before controls return and restores focus to the surviving
handoff or selected work item. Creating a follow-up assignment also accepts the
linked handoff but never starts the assignment. Acceptance, assignment creation
or reuse, and linking commit as one Cairnline operation; a failed request leaves
no half-linked assignment, and retrying the same in-flight action cannot create
a duplicate.

When readiness reports that closeout is ready, **Review closeout** opens a
confirmation summarizing completed assignments, unresolved review follow-ups,
and open handoffs. **Mark work done** records the explicit closeout decision; it
does not delete assignments, linked Tasks or conversations, reviews, evidence, or
handoffs. A server conflict leaves the work open, shows the failure in the
confirmation, and automatically reloads its readiness checks. The manual
**Refresh** action remains available. Once closeout is recorded, the work item
becomes a read-only record: operators can still inspect and refresh its history,
but edit, add, launch, handoff, review, and deletion controls are no longer
offered. Persisted `done` or `cancelled` status keeps that read-only posture even
when a later readiness refresh is temporarily unavailable.

## Supporting Project Surfaces

Use **Memory** to review suggested guidance before managing the rest of the
project's saved context. A pending suggestion is the surface's primary action.
Saved memory remains visible as a compact title and body summary, while its
classification, provenance, and edit controls open under details. Resolved
suggestions and **Sources** stay collapsed until needed. Adding or editing a
source still changes metadata only; it does not fetch or inject the source.
**Find from folders** is available only when the project has an active folder
with a nonblank path.

Use **Skills** as a status-first registry. Each row keeps its enabled state,
availability, and warnings visible; editing, source paths, trust, tools, and
suggested access stay under **Settings and source**. Rootless projects can
inspect, edit, enable, and disable existing registered skills normally. **Find
skills** remains unavailable until an active folder exists because a folderless
discovery pass cannot safely describe what is present on disk.

Project Settings describes launch behavior without changing its stored value:

- **Isolated copy (recommended)** preserves an unset workspace setting and
  keeps launches away from direct writes to the attached folder.
- **Isolated copy (ephemeral setting)** and **Isolated copy (persistent
  setting)** preserve those explicit settings separately.
- **Attached folder (writes directly)** is the only choice that launches in
  place.

Unknown existing settings remain selectable so saving another default does not
silently change workspace behavior. At narrow widths, Project Settings replaces
the workspace body with a full-width inspector. Focus moves to the Settings
heading; **Back** or a successful save returns to the exact project control that
opened it, including after the project refreshes. Settings and its navigation
stay locked while a save is in progress so later edits are not lost. Timeline,
Memory, Skills, sources, roots, roles, and Work policies remain supporting
surfaces. They do not create a second project state outside Cairnline or launch
work without operator confirmation.

## V1 Stop Line

Projects V1 is good enough for Hecate dogfooding when an operator can:

- create a rootless planning/research/design project and manage Human work
  without attaching a workspace;
- create a workspace-backed code project, run setup, review proposed memory and
  roles, then create the first work item;
- inspect assignment context, start supervised work, record evidence or review
  artifacts, create handoffs, and close work only after blockers are clear.

Prefer dogfooding and small friction fixes over adding new Projects concepts
until those journeys break down in real Hecate development work.

### Hecate development dogfood loop

For Hecate-on-Hecate coding, register the checkout as a project root and keep
**Isolated copy** as the default workspace mode. Use a `hecate_task`-compatible
Work policy with tools and writes enabled; choose its network posture together
with the host sandbox. Semantic code intelligence can run network-denied under
`bwrap` or `sandbox-exec`, while a wrapper-less host requires an explicitly
network-enabled task. Normal write and shell approval policies still apply.

Run `just doctor` on the runtime host before the first assignment. The agent can
then call `code_intelligence` with `operation=capabilities`, use LSP for
definitions/references/symbols/diagnostics, use optional `ast-grep` for
structural patterns (including a node-kind selector for contextual patterns),
and fall back to bounded `grep` when a provider is absent.
Install code-intelligence providers globally or pin an operator-owned exact
path rather than trusting the worktree's `node_modules`; hydrate ordinary
project dependencies inside the isolated workspace when its compiler needs
them.

Keep each work item and assignment bounded to one reviewable improvement. Start
it deliberately, inspect the Task's tool steps and changed-file evidence, record
the verification result, and create a follow-up assignment only for a concrete
gap found during the run. Projects remains a supervised coordination loop: it
does not continuously dispatch new coding work, auto-approve tools, or accept
project memory without an operator decision.

## Roots And Worktrees

Project roots are concrete workspace paths, not project identity. A single
project can include a main checkout and linked Git worktrees. Work items and
assignments may select a root; launch resolution uses assignment root, then
work-item root, then project default root, then the first active root.

**Default folder** and **Active** are separate Cairnline settings. Making the
default folder inactive does not select a different default; choose another
default explicitly when that is the intended launch fallback. A folder added
and selected in the same Settings edit becomes the default only after Cairnline
returns its portable root ID.

Root edits use typed server mutations per root. Adding, editing, or deleting a
root changes project metadata only; it does not create or delete folders,
branches, files, assignments, conversations, Tasks, or coding agent turns. Worktree
creation remains a separate explicit action.

Worktree creation is an explicit operator action. In V1, Hecate creates
worktrees under the selected root's `.worktrees/` directory and does not create
sibling workspaces outside the registered project root.

## Cairnline Coordination Boundary

Hecate's Projects API and cockpit use the embedded [Cairnline](https://github.com/hecatehq/cairnline) coordination store. Cairnline owns the portable project graph: project identity, roots, context-source and skill metadata, roles, work items, assignments, evidence, reviews, handoffs, accepted project memory, memory candidates, and Project Assistant proposal records.

Hecate owns the host-specific layer around that graph: runtime host identity, Work policies, provider and model selection, task and coding agent launch, workspace and Git side effects, approvals, sandboxing, chats, execution references, context snapshots, traces, and the operator UI. Starting an assignment resolves Cairnline coordination intent into Hecate runtime behavior; Cairnline records never bypass Hecate policy. A remote operator can supervise this layer on its named runtime host, but the browser does not move running work or host-local state to another device.

The Hecate facade remains at `/hecate/v1/projects*`, so the Projects UI does not depend on Cairnline's transport. Hecate stores embedded Cairnline state under its local data directory. There is no Hecate-native coordination backend, backend selector, mirror, or migration endpoint. A process-local project mutation fence only prevents Hecate cleanup rollback from interleaving with an acknowledged facade write to the same Cairnline graph; it does not store or duplicate coordination records. Multi-project Project Assistant operations, including chat moves, admit their complete project set together. Alpha dogfood records created by the removed native store are intentionally not migrated.

Cairnline itself remains agent-neutral and can also be used directly over MCP by other agent hosts. A separately installed Cairnline connector is future work; Hecate currently uses the embedded Go package.

Cross-host continuity therefore has two distinct checks: the project
coordination graph must be reachable on the target host, and that host must have
the required project root, Work policy, provider/model route, credentials, and
coding agent adapter. Hecate does not currently claim that a task, chat, or
running process can migrate between runtime hosts.

## What Projects V1 Does Not Do

- It does not replace issue trackers or team project-management systems.
- It does not infer every project from Git remotes automatically.
- It does not auto-promote memory, auto-dispatch handoffs, or launch work from
  setup without operator review.
- It does not treat local skill metadata as permission to run tools or load
  `SKILL.md` bodies into prompts.
- It does not include a coding agent's private memory in Hecate project memory.
