# OpenAI models via Codex CLI

Use the Codex account already signed in on your computer to chat in DeepSeek
Harness (DSH) or delegate work to a child session. Both use **OpenAI (Codex CLI)**.
The CLI handles sign-in and uses your existing quota. The plugin doesn't open
another OAuth window, store credentials, refresh them or check your balance.

**0.3.4 is a personal evaluation build, not a public release.** If you're
[upgrading or rolling back](#route-configuration-upgrade), close the old pages
and stop DSH first. Don't run two versions together.

## Requirements

- Run `codex login status` in a terminal. You need an existing CLI sign-in.
- DSH must be able to find `codex` on its `PATH`. If the desktop app can't find
  it, paste the absolute path from `which codex` into **Settings → Codex CLI →
  codex executable** and press Enter.
- For dedicated Codex tasks, install the **bundle** with the `codex-agent`
  preset and `subagent_codex_local` tool. The provider alone supports chat
  without the preset registry. Don't combine the bundle with a manual link
  and patch.

The compatibility baseline is DSH 0.3.0-rc.4; isolated checks for this build
also covered DSH 0.3.0-rc.5. To install the bundle from a terminal, you need
the `dsh` command and the package dependencies available locally. Open the
directory containing the package. Replace `web` with your DSH profile name and run
`dsh plugin --profile web add "$PWD/dsh-provider-codexcli-0.3.4.tgz" --offline`.
Start DSH and check that the bundle is enabled in the plugin manager. See
[installation instructions](../README.en.md#install) or [中文安装说明](../README.md#安装)
for building from source and installing the provider alone.

## Send your first message

Check the working directory and [file access](#file-access) for the session.
Pick a model under **OpenAI (Codex CLI)** at the bottom right and try
“Explain a Git branch in one sentence.” Starting the CLI can take several
seconds. You'll see progress first and the answer all at once when the turn
succeeds.

If the provider is missing, open **Settings → Codex CLI**. Check that
`codex-cli` is registered, click **Fetch available models** and make sure
at least one available model is on. If a route is only configured, check
[its registration status](#route-registration-status).
The version in the header identifies the loaded plugin client, not DSH,
the CLI or the backend.

## Sending images

You can send images from a main session or a child session that accepts
follow-ups. Paste an image into the composer, or click **+** at the bottom left
and choose **File**. PNG, JPG, WebP and GIF are supported. DSH's limits on the
number of images, each image's size and the total size still apply.

Images can be sent alone or with text. Multiple images keep the order in which
you added them, and the same image added more than once keeps every occurrence.
Use the close button on a thumbnail to remove an image before sending.

Image support is enabled only when Codex CLI's model list explicitly declares
image input and DSH can read the attachment. The model list and exact model
lookup follow the same capability. A model with missing or conflicting
capability information is treated as text-only. If the current model only
accepts text, DSH shows “The current model does not support images; switch to a
model that does” and keeps the draft. Remove the image or switch to a model
that supports images before sending again.

DSH stores and validates the image. The plugin reads the validated bytes and
media type and sends them inline as native image input in the original
positions. It doesn't switch to a local file path and doesn't keep a separate
image copy or temporary file. Ordinary files still travel as file references or
notes, not raw bytes.

On a reusable thread, a follow-up sends only the new message. A text-only
follow-up doesn't reread or resend earlier images. If you switch a session to a
text-only model, text follow-ups still work; DSH replaces old images with
omission notes, so the text-only model can't see them. Switching back to a
vision model restores images that remain valid in the current history.

If any image to be sent can't be read or fails validation, the whole turn isn't
sent: no partial message is delivered and the thread binding doesn't advance.
Re-add the image, switch to a supported model, or check that the attachment is
available before retrying. DSH's own downscaling and image limits still apply.

## Changing a session's model

Pick a model in the menu, then choose a reasoning effort if the model offers
one. The `/model` popup selects only the model. In DSH 0.3.0-rc.4 the menu
leaves the effort unset when you switch models, while `/model` can save the
new model's default explicitly. Both may show the same level.

The picker shows your **current choice**, not what an earlier or running
request used. Your change applies to the next request.

- **Main session:** DSH also tries to save the selection as the default for
  new sessions. This doesn't change the defaults for dedicated tasks.
- **Child session:** If the child accepts follow-ups, the change affects only
  that child. Its parent, siblings and global defaults stay as they were.
  One-shot child records are read-only.
- **Switching back:** Changing model or effort alone doesn't require a new
  Codex thread. Switching providers may require rebuilding the thread from
  conversation history.

If a model disappears, try fetching the list again, re-enable it in Settings
or choose another available model. The plugin won't substitute one. If a
previous effort carries over and the new model rejects it
(`UNSUPPORTED_REASONING_EFFORT`), choose a level that model supports.

`MODEL_SWITCH_COMPACTION_FAILED` with “no context capacity” means DSH couldn't
verify the new model's context window before sending. Choose a model with known
capacity. **Check the queue before resending:** a main session can keep the
unsent message and process it first on your next send.

## Choosing a response speed

The built-in **OpenAI (Codex CLI)** provider starts on Standard. As the DSH
Owner, open **Settings → Codex CLI → Default speed**. Choose a speed for
sessions that follow this profile's default. New child tasks follow it too,
even if the parent has its own setting.

To change just one session, open its model menu beside the input. This works
in main chats and child chats that accept follow-ups.

- Click the lightning row to switch between Standard and Fast. If Ultrafast
  is available, the row opens a list instead. You may see Standard and
  Ultrafast without Fast.
- Choosing Standard overrides the default. Click the curved arrow to follow
  the default again. Hover over the control or focus it to check the scope.
- A lightning mark by the model shows your choice for the next request.
  It doesn't confirm a speedup or a charge. Faster speeds may use more
  credits. Changing speed doesn't restart a healthy thread, change the
  model or effort, or affect a running request or a follow-up that steers it.

**Missing a speed?** Settings lists speeds across enabled models. The session
menu checks the selected model, account and workspace. If no faster speed
is available and there's no previous choice to manage, the control stays
hidden. After changing accounts, reopen the menu and check your choice.
If saving fails or the page can't confirm a change, check again before sending.

**Before sending**, the plugin checks the actual thread. If the selected
speed can't be confirmed, it requests Standard and shows a notice. It never
picks a different paid speed. The preference stays saved. After the next
successful accelerated request, the lightning mark returns and the notice
clears, even if you refocused the window as the request finished.

If you chose acceleration but only Standard is available now, choose
**Use Standard for this session** in the model menu to stay on Standard
when acceleration returns. This leaves the profile default unchanged.
A disabled model still needs to be re-enabled or replaced.

**If the service rejects a request**, the plugin doesn't resend it. Check
the error and any work already done. You can switch to Standard and retry.

## Starting a dedicated local task

In **Settings → Codex CLI → Codex delegation**, the DSH Owner can select an
enabled **Default model** and **Reasoning effort**, then click **Save pair**.
If the previous effort isn't available on the new model, select one explicitly.

- **Factory default:** `gpt-6.3-astra` and **Auto**. Auto uses the target model's
  current default, even if the parent uses that model at a different level.
- **Saved · Active:** The plugin read the saved settings back and checked that
  the running service can use them. New `/codex-cli` and `subagent_codex_local`
  tasks use them immediately. Existing sessions and ordinary DSH delegation
  keep their own choices.
- **Conflict or uncertain result:** Click **Reload** and check the saved values
  before trying again. If saved but not confirmed active, restart DSH and
  check again.

A parent with access to `subagent_codex_local` can call it with a short
`description` and a self-contained `prompt`. A Codex CLI parent can't. Use the [commands below](#dispatching-from-a-main-session)
instead. Both ways of starting a dedicated task use the same rules:

| For this task only | Command option | Tool argument | Result |
| --- | --- | --- | --- |
| No override | None | None | Saved pair, or factory settings if never saved |
| Model only | `--model` | `model` | Selected model with Auto |
| Effort only | `--effort` | `reasoning_effort` | Dedicated default model at that level or `auto` |
| Both | Both options | Both arguments | Selected model and effort |

Use model IDs and supported effort IDs in tool calls. Don't pass a provider
or preset. Explicit selections must match DSH's allowed routes. If model
selection is off, an explicit request can only use the parent's current
provider and model. A task without overrides uses the dedicated defaults.

If the selected model is disabled, its level is unsupported, the settings
can't be read or the list can't be verified, the plugin stops before starting
the task. Re-enable the model, refresh the list or save a valid pair. The
plugin never silently changes the model or lowers the effort.

<a id="dispatching-from-a-codex-main-session"></a>

## Dispatching from a main session

You submit these commands in the input box of an online main session.
`/codex-cli` works whether the main session uses OpenAI or another model: it
starts a Codex child under the built-in `codex-cli` provider without changing
the main model. `/delegate` requires an OpenAI (Codex CLI) main session and
starts a child under another permitted provider. Each accepted command starts
one new child. The plugin doesn't turn chat text, attachments or model replies
into commands.

```text
/codex-cli Review this branch
/codex-cli --model gpt-6.3-astra --effort auto --label "Tests" -- Check the failure cases
/codex-cli 使用模型 gpt-6.3-astra、推理强度 auto -- 检查异常处理
/delegate --provider PROVIDER_ID --model MODEL_ID -- Review the design independently
```

- `/codex-cli` uses the dedicated tool and the built-in `codex-cli` provider
  for the child. In the Chinese form, `使用模型` needs a nonblank model name or
  ID. The `、推理强度` clause is optional. If the task itself starts with
  `使用模型` or flags, put `/codex-cli -- ` before it.
- `/delegate` uses the parent's ordinary DSH `subagent` tool, not the Codex
  preset or defaults. It is available only in an OpenAI (Codex CLI) main
  session. Replace both placeholders with a different provider's ID and an
  allowed model ID. The parent needs native local delegation (`spawn`) and
  model selection. Optional `--effort` accepts a supported ID or `auto` for
  the target model's default.
- `/codex-cli` checks for an exact model ID first. If that model is disabled,
  the command stops instead of sending the task to another model with that
  display name. If no ID matches, you can use a full display name that's
  unique among enabled models.
- Quote flag values with spaces. Put `--` between options and the task.
  Everything after the separator and one whitespace character is task text,
  including line breaks. Commands don't accept attachments.
- `--label` sets the task title. Otherwise it defaults to the first nonblank
  line of the task. Titles are limited to 64 Unicode characters and may enter
  the main session context. Keep sensitive information out of them.

You need permission to run commands in that session. Tool access, approvals,
model policy, depth and concurrency limits still apply. A command records the
parent's provider and model when dispatch starts and checks both again before
creating the child. If the session is offline or either has changed, the
command is rejected without creating a child. On the DSH 0.3.0-rc.4
compatibility baseline, an approval needs an open turn, so a command that
needs approval is rejected while idle. The plugin won't substitute a missing
tool or take over another plugin's command name.

**Accepted doesn't mean completed.** If the receipt is lost, the child may
already be running. Check the child list before resubmitting. The plugin
doesn't resend automatically.

When the child finishes, DSH sends its result and completion notice to the
original online parent, so the parent model's next request receives the
child's result even when that model uses another provider. For an OpenAI
(Codex CLI) parent, this plugin adds the original title and task name to
matched notices, including on follow-ups. Other parent sessions receive the
host's notice without this plugin's title annotation. A message isn't a
completion notice. Sending a message before finishing can trigger two parent
turns, and DSH may omit the closing answer. A busy parent may get several
notices at once. If the parent was offline, check the saved child session.
Delivery isn't guaranteed.

## Session roles and native activity

Main and child sessions share the same provider and enabled models. DSH
identifies a child by its session origin, not the model name or the wording
of a prompt. This applies even if a child started with a different provider.

**Progress display.** On the built-in `codex-cli` route, look
just above the running status in the conversation. DSH shows elapsed time.
The plugin shows actions reported by Codex CLI, such as reading a file,
browsing a directory, searching code or changing files. If the CLI doesn't
identify a command, the plugin shows a generic action instead of parsing
the shell command. Concurrent actions have separate lines. Scroll after three.

Click an action for details. A step can finish before the answer is ready.
If you steer the conversation, a new run replaces the previous run's steps.
DSH shows the final answer once, when the turn succeeds. To review the last
run, expand the elapsed time **before** the answer, then click the step
count. This toggles only the list, not injected context or the answer.
Closing and reopening the duration preserves the list's state for that turn.
A private flag in the reply's replay metadata indicates that this run
submitted steps for storage. It contains no details and grants no access.
The answer doesn't wait for writes. If the record is missing or access
is denied, no details appear. Older replies can show the count directly
if the duration isn't expandable. With folding off, the list stays open and the
heading isn't a button. A run without steps adds no control.

In expanded details, consecutive successful “Run command” steps share
one row, such as “Ran 3 commands”. Failed or running commands and
recognized actions stay separate and break the group. Only adjacent
entries in the retained list count toward a group. For example, if 55 of
105 steps were omitted, the remaining 50 successful generic commands
can share one row. The heading still reports 105 steps and 55 omitted.

The list opens at the bottom and fits up to three, five or seven rows,
depending on window height. Scroll up to review earlier steps or focus the
list and use the keyboard. Return to the bottom to follow new steps.
The heading includes any omitted steps in the total and reports how many
were omitted. Older records show only what was saved, not necessarily the
last steps.

- **What gets saved:** Each DSH turn retains at most 50 steps, 256 characters
  per label and 64 KiB total, including status, timing and the omitted count.
  At capacity, a new step replaces the first finished step in list order.
  If all 50 are running, the new step counts as omitted.
- **What others can see:** People with access to this session can now see
  the last component of a file or directory path when the CLI supplies a
  recognizable action and name. Names may be sensitive. Summaries exclude
  parent directories, command arguments, search terms, output, patches,
  drafts and reasoning. They stay separate from the DSH tool log and aren't
  sent to the model or copied into the parent conversation.
- **Who can read it:** `codexCliAgentActivity/readTurn` checks access to the
  session and reads at most one record. The visible, connected page reads
  immediately, then waits at least 520 ms after a reply before reading again.
  This polling applies only to a running turn, not its history. The client
  also recognizes the legacy `codex-cli-work` and `codex-cli-agent` IDs.
  Changing the selection doesn't interrupt the current progress display.
  A follow-up in the same turn uses the next request's provider. Custom
  route IDs aren't polled. Visible history can request one authorized
  record regardless of route name; steps from before the last execution
  are not shown.
- **If progress is unavailable:** The answer and thread recovery still work.
  Permission loss stops live updates. A run still open when storage reopens
  shows as unknown, with unfinished steps marked failed. Late confirmations
  can't move steps to a newer turn or commit an outdated thread or group.

## The model list

Open **Settings → Codex CLI**, not **Settings → Models**. In DSH 0.3.0-rc.4
the latter can list this provider but has no editor for it. In the plugin
panel, switches save on click. Only the dedicated pair needs **Save pair**.
Model switches show the saved state and pause while saving. If there are more
than 12 rows, expand the first eight to see the rest. The list stays expanded
when you use a switch. The panel supports keyboard and screen reader use,
light and dark themes, and narrow windows (including 720 and 430 pixels).

**Which models can I use?** Main and child sessions can use only visible CLI
models enabled in the shared list. Turning a model off doesn't change an
existing selection. The next request using it will fail (`MODEL_UNSUPPORTED`).
Re-enable it or change the session's model.

- `models: []` means **all**, including future additions. Turning one off
  saves an explicit list of the remaining available IDs. Later additions
  then stay off until you enable them.
- Turning the last missing model back on can restore `[]` if the confirmed
  list matches exactly, with no extra IDs or pending recovery. Opening the
  page, fetching the list or deleting a historical ID never makes that change.
- An old ID can stay visible in Settings as unconfirmed or unavailable. It
  doesn't count toward the last available model and won't create a menu
  entry. Enable a confirmed model before removing an old ID. If there are
  no enabled, available models, the entire provider may disappear from the menu.

**Why can't I switch a model off?** You must keep at least one confirmed
available model. Separately, save a different dedicated default before
disabling the current one. The page checks that default again on retries
and when restoring an old list. If it can't read the default, it blocks
narrowing the list but still lets you re-enable models. A failed read isn't
proof the tool is absent. Another settings writer can still disable the
default, in which case new tasks relying on it fail until you fix it.

**Why is the list read-only?** Editing needs writable settings, a registered
public route and a complete, current list from the Owner's connection.
A partial, stale or empty list disables editing. A failed read or loss of read
access clears live rows. Read-only settings can still show the list. Neither
Web Locks nor `localStorage` is required. The CLI path and third-party switch
can still be editable when only the model list is unavailable.

**What does Fetch available models do?** It asks the running plugin for its
current list. It doesn't change settings or launch the CLI. The page reads
once when it opens or reconnects, not continuously while idle. After five
seconds the list stays usable. Clicking a switch may trigger an extra read
before saving. If the list or permissions changed, review the new state
before trying again. An unrelated settings conflict can cause one
rechecked retry. Repeated clicks don't reverse a pending change.

**What if I'm offered an old list?** A browser record can suggest **Restore
to …** only for a matching nonempty previous list and an explicitly unrestricted
current list. It's a hint, not proof that anything was lost. Nothing is restored
automatically. If you confirm, the page rechecks the saved settings and the
record. A conflict, disconnect or uncertain result calls for another read,
not an automatic retry.

### If the list won't load

Check your CLI path, login and route registration first. The settings panel
may give up waiting after six seconds on a cold start. Try again later.
The Owner-only `codexCliCatalog.read` returns an in-memory snapshot, not a
forced refresh. The backend allows 30 seconds across at most 20 pages.
An incomplete list isn't proof that a model is missing. Background retries
for partial results back off for 15, 30 and then 60 seconds. A complete empty
or all-hidden result means there really are no eligible models.

The built-in provider checks the model and effort again before dispatch.
Only older or custom chat routes can accept an allowed but unknown ID.
Legacy agent-only routes require a confirmed model and don't publish a list.

## File access

Check the directory and permissions before you send a message. Codex uses
its own sandbox to run commands and edit files. **DSH tool approvals don't
cover this work.** The plugin doesn't give Codex any DSH tools. What the
model reads travels to the model provider with your conversation.

| Session policy | What Codex can do |
| --- | --- |
| `read-only` | Read files. No writes or network access. |
| `workspace-write` | Write in the session directory, `/tmp` and the `$TMPDIR` inherited by the CLI process. No network access. |
| `danger-full-access` | Read and write any file the process can access, including `~/.codex/auth.json`. |

The plugin sends the full policy each turn. For workspace writes, the two
temporary directories are included even if your CLI configuration excludes
them. Additional writable roots from DSH or the CLI aren't included.

The directory follows the session, including switches into and out of a
worktree. Changes take effect on the next request, not on work already in
progress. If the session, policy or directory can't be verified, the plugin
won't start a thread or turn using the previous permissions. A call without
a session uses a fresh, read-only thread in the configured `cwd` or the
process directory. A configured `cwd` must be a valid absolute directory.

If the CLI asks DSH to approve a command or file change, the plugin declines.
It also declines MCP prompts and dynamic tool calls. It won't provide user
input, extra permissions, authentication tokens or attestations on demand.

## Known limits

- **Answers arrive all at once.** The plugin waits for a successful turn and
  sends the final answer once. It doesn't stream drafts, progress messages or
  reasoning as answers. A child uses the completed `final_answer`, or the
  last completed reply that isn't commentary. Commentary alone is an error.
  Main sessions can also accept a single text-only update from older CLI
  responses with no completed item or full answer snapshot.
  Conflicting answer data (`MALFORMED_RESPONSE`), failure or cancellation won't
  save a partial answer or advance the thread binding.
- **Stop isn't undo.** Commands and edits may have taken effect even if the
  answer never arrived. Stopping is best effort. Check the working directory
  before trying again. The plugin requests zero automatic provider retries;
  the CLI can still retry within a turn.
- **Timeouts measure inactivity.** After 30 minutes without a Codex event
  for the turn, the plugin interrupts it with `TIMEOUT`. That's not a limit
  on total run time. Starting a thread has a 60-second limit. Resuming it
  or listing turns has 30 seconds. A normal turn has 10 seconds to confirm
  startup. A late confirmation can still trigger one interrupt. Cleanup of
  the isolated process has a 90-second hard stop. The plugin doesn't replay
  the request or resume the uncertain thread.
- **Images need model support and readable attachments.** Images are sent only
  when the CLI model list declares image input and DSH can read the attachment.
  Missing or conflicting capability information is treated as text-only.
  Ordinary files are never forwarded as raw bytes; DSH may replace files with
  references that include size, hash and a read-only path, or with an
  explanation if unavailable. A failed image read, an unsupported model or
  cancellation with pending images sends no turn and doesn't advance the
  binding. DSH's image limits and omission rules still apply.
- **Generation options:** The CLI protocol doesn't support `temperature`,
  `top_p`, `max_tokens` or `stop`. Setting them has no effect here.

## What the CLI does with the conversation

DSH conversations use persistent Codex threads. You can see them in
`codex resume` and under `~/.codex/sessions`. Removing a DSH session doesn't
remove its Codex thread. The plugin never automatically deletes or archives
threads. Only one ordinary request can run per session at a time. A second
concurrent request to that session is refused rather than queued by the
plugin. Use separate sessions for parallel work.

The CLI adds `$CODEX_HOME/AGENTS.md` if present, after its developer instructions
and before the request. The plugin sets `project_doc_max_bytes=0` to skip
repository instructions that the CLI would otherwise load from the working
directory. That doesn't remove your global file.

## Prompt projection and helper requests

The DSH context meter estimates the size of the **original DSH conversation**.
It can count tools and instructions that never reach Codex. For per-turn
usage the plugin uses the CLI's `last` counters. It subtracts cached input
from `inputTokens`, reports it as `cacheReadTokens` and keeps `totalTokens` as
reported. It doesn't report a separate cache-write figure: the protocol allows
one, but its relationship to the other counters hasn't been verified.

**What goes to Codex?** The plugin leaves out instructions for DSH tools,
computer use, PTC, workflows, skill lists, timeline planning and delegation
depth. It adapts file references, deliverable links and team rules to the
route's capabilities. Unknown sections stay intact. A real child gets
delegated task instructions even if its name can't be established. Prompt
text can't grant permissions.

Project instructions, tool results, real tasks and compaction checkpoints
stay in the conversation. The plugin sends the current directory, file policy,
network and approval limits with the turn, not as permanent instructions. Older reminders already
in a thread stay there. A message, task result or child notice can start
a turn. A request containing only updated instructions, clock or environment
reminders, catalogs or compaction checkpoints fails with `INVALID_REQUEST`
before the plugin contacts the CLI.

**Third-party profile prompt injection** is off by default. Turn it on to send
these seven sections verbatim from the next chat request: `dsh-purge`,
`dsh-purge-tail`, `dsh-purge-boost`, `dsh-purge:probe`, `dsh-purge:post`,
`dshpg-capabilities` and `agent-teams:usage`. Similar names, `dsh-im:*` and
official sections aren't controlled by this switch. If the instructions
actually change, the plugin may rebuild the thread. If enabling the switch
exposes an unsupported mid-conversation instruction change, the request
fails before dispatch. Turn it off to continue with the previous history.

**Helpers** such as title generation, auto-review, timeline reports and
compaction keep their own prompts and output requirements. They use fresh
temporary threads with read-only access and no network, even with a session
ID. Compaction prompts aren't trimmed. Helpers and sessionless requests
don't take a persistent binding, use a chat slot, show activity or join a group.
Helper requests containing images are refused before dispatch.

**Images and history.** For user messages with images, projection keeps ordered
text and image parts in the history fingerprint, so replacing, reordering,
removing or repeating an image changes the frontier. Historical tool-result
images aren't sent as native images. On a text-only route, DSH replaces old
images with omission notes before the plugin sees them. A rebuild sends only
images that are still valid in the current history; images already marked
offloaded aren't read or sent again.

**Historical example, not a measurement of this build.** On 2026-12-17, before the
0.1.4 third-party switch, DSH estimated about 16.8K system tokens (71,261 bytes),
21.1K tool tokens (75 DSH tools) and 3.4K skill-list tokens for a child using
`gpt-6.1-terra` at low effort. Neither the tools nor the skill list went to
Codex. The actual `baseInstructions` took 47,582 bytes. Codex reported 22,368
input tokens cold and 22,493 warm, including its own instructions, tools and
thread history. Those counts predate the current default filtering.

## Resuming a conversation

A new thread pays the CLI's initial prompt cost. Continuing usually reuses
the same thread. Editing or regenerating a message, retrying, compacting
history or changing instructions can require a fresh thread with the full
conversation. Expect a slower first reply after a rebuild.

- After a restart or `idleRecycleMinutes` (60 by default), the plugin checks
  the thread and latest completed turn before appending. If they're missing,
  changed elsewhere or can't be verified, it rebuilds without deleting the old
  thread. Idle time alone never expires a valid binding.
- A rebuilt thread resends valid images from the current history in their
  original order. Old images omitted or marked offloaded by DSH aren't
  reconstructed. Switching back from a text-only model restores images from
  the current effective history when a rebuild is required.
- `maxThreads` (32 by default) limits the in-memory cache, not saved sessions.
  The least recently used idle entry leaves the cache first. The next request
  can still restore it from disk.
- **Use one writer.** An active conversation appends without checking the latest
  CLI turn each time. Work added by another client may go unnoticed. Don't
  continue the same thread in two clients or run two plugin instances against
  the same binding file.

### What's in the binding file?

`~/.dsh/codex-cli-bindings.json` stores thread and turn IDs, history and
answer fingerprints, counts, timestamps and group changes. It doesn't store
a plain-text transcript. Keep it private: fingerprints can help confirm a
guessed short prompt. The file grows with session count. The plugin waits
for a confirmed write before updating the active binding or moving a thread.

The current file format is v2. Its history fingerprint uses `history:v3`.
An older fingerprint may require rebuilding. Older inactive records aren't
automatically revived. A malformed binding, unknown format, invalid UTF-8
or read failure blocks the store. Unrecognized group metadata is preserved
without moving threads.

The plugin reads a valid v1 file but doesn’t resume its old threads. All rows, even expired ones,
must have the four required fields and either both `cwd` and `mode` or neither.
`lastUsed=0` is valid.

The first write saves an exact backup as `${bindingsPath}.legacy-v1.orig`
(mode `0600`), checks the original again and replaces the active file with
v2 records only. An existing trusted, identical backup can be reused. The
plugin won't overwrite a different backup or automatically restore one.
If migration fails, stop all writers, keep both copies, check them and reload
the plugin. Further writes stay blocked in that instance.

## Where these threads show up in the Codex app

With the default `threadSection: DSH`, new threads start in `DSH · 历史`.
After a successful answer and confirmed save, the plugin moves the thread
to `DSH`. A replaced thread moves to `<name> · 历史` only if the plugin can
verify its last completed turn and the group hasn't changed. Groups live in
the CLI's store and survive restarts. Set `threadSection` to an empty string
to stop grouping without affecting conversation recovery.

- Failed, cancelled or unverified threads can stay in history or unfiled.
  Changing the group during a turn can stop a move, not authorize a new one.
  Renamed, moved or duplicate groups may leave changes pending. Where a
  group record exists, an unconfirmed replacement can be marked
  `target_not_confirmed`. It doesn't mean the old thread was deleted. A
  first run that fails before a record exists leaves no such marker.
- Older threads aren't moved retroactively. Move them manually if needed.
  The batch tools `scripts/purge-probe-threads.mjs` and
  `scripts/file-existing-threads.mjs` were removed. Don't run old copies.
- **Grouping isn't archiving.** A grouped thread may still appear in ChatGPT's
  **Recents**. DSH children appear as ordinary Codex threads, not nested
  children. An earlier CLI check saw “thread not found” after an archive
  was marked successful. Archive manually only if you no longer need to
  resume the thread or accept that risk. See
  [the Recents issue](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/KNOWN-ISSUES.md)
  for the original observation.

## Route configuration upgrade

**0.3.4 supports one user switching versions with DSH stopped.** An older Owner
page can reconnect and change shared settings, including the enabled model list.
Refreshing one tab doesn't rule this out. Mixing versions is unsupported and
still blocks public release (33B / 8R-C2).

1. Let tasks finish. Close all old clients and stop every DSH instance using
   the profile. Back up the old plugin and profile configuration together,
   including custom route or tool settings and any `codex-cli-delegation.json`
   or `codex-cli-speed.json` files.
2. Check the cases below. Replace the plugin using one [installation method](../README.en.md#install).
   Don't load a manual copy alongside the bundle.
3. Restart DSH. Check that `codex-cli` is registered, the models you need are
   enabled, the dedicated default works and your delegation allowlists use
   the right IDs. The plugin doesn't rewrite global selections, existing
   sessions, thread bindings or threads. If an old chat prompts you to choose
   a model, select the model and effort again.

**Coming from 0.3.1?** Keep your routes and speed settings. Existing step
records need no migration. To roll back, stop DSH and restore the old plugin
and its matching configuration together. Version 0.3.1 may show newer read,
directory and search steps as generic commands. Keep the sessions, threads
and bindings.

**Coming from 0.3.3?** Keep your routes, speed settings and dedicated
defaults. No configuration rewrite is needed.

**Coming from 0.3.0?** Keep the same route. The first upgrade starts on
Standard if you have no saved speed preference. Version 0.3.0 ignores
these preferences on rollback. If you return to 0.3.2 with the file still
in place, check the saved choices before sending.

**What changes automatically?** `routeDefaultsVersion: 4` merges recognized
factory configurations for v1 Chat, v2 Chat + Agent and v3 Work + Agent into
`codex-cli`. A stock Chat or Work entry may omit `mode: chat`. The remaining
fields and any required Agent entry must match. Unrelated custom routes stay
in place. Missing `routes` inherits the bundle. An empty map or a complete
opt-out stays off.

**What needs review?** Check partial tables, custom fields, conflicting
opt-outs and dynamic route settings yourself. Give a custom `codex-cli`
provider a different ID. That name alone doesn't qualify it for dedicated
delegation. Legacy `mode: agent` routes remain child-only.

The plugin only writes a migration to a verified profile when the raw and
effective settings agree, the revision is stable and the result can be
checked. Expressions prevent automatic writes. An unrelated expression
such as `cwd` needn't stop a verified provider from running. If the profile
can't be identified unambiguously, the editor is unavailable or a change
can't be confirmed, check the file yourself. The plugin won't force another
write or roll back over your changes.

**If the tool is missing:** The bundle keeps the ID `tool-subagent-codex-local`
but now uses `dsh-provider-codexcli/delegation`. It respects disabled or
customized legacy entries, including overrides from later bundles that specify
the old module name. Check overrides and the preset before removing anything.
Don't register old and new tools side by side. If you disable or replace the
built-in provider while DSH is running, the tool can stay visible until reload
but will reject new tasks. Restore the built-in route and reload DSH to use it.

**To roll back**, stop DSH again. Keep any newer changes you need separately.
Restore the old plugin and its matching configuration together, then restart
and verify the selection. Older versions don't automatically downgrade v4
routes. Keep session and thread data. Check accepted tasks before retrying.

## Where settings live

- The Owner's [**speed choices**](#choosing-a-response-speed) for the profile
  and individual sessions are stored in `codex-cli-speed.json`. They don't
  change the CLI's own settings.
- **Dedicated defaults** are a separate versioned record in the current
  profile, `codex-cli-delegation.json`. Only the Owner can read and save
  them through `codexCliDelegationSettings`.
- **Shared settings** in **Settings → Codex CLI** write to the profile patch
  through DSH. Model and third-party profile switches save on click. Errors
  appear next to the relevant field. A read-only document disables editing.
  Routes are shown for reference, not edited here.
- **Profile overrides** live under `llm-codex-cli` in
  `~/.dsh/profiles/<profile>/cordis.patch.yml`. Use the file for cache duration,
  idle checks, thread limits and `cwd`. A hand-written patch **replaces the
  row's entire `config`**. Include every field you want to keep.
- **Bundle defaults** come from the bundled `cordis.patch.yml`. The example
  below shows only the provider. The complete bundle also declares the child
  preset and dedicated tool.

## Configuration

```yaml
- id: llm-codex-cli
  config:
    routeDefaultsVersion: 4
    routes:
      codex-cli:
        displayName: OpenAI (Codex CLI)
        mode: chat
        tools: false
        serviceTier: default
    codexBin: null          # null uses PATH
    cwd: null               # null uses process cwd; sessions override each turn
    modelCacheTtlMinutes: 60
    idleRecycleMinutes: 60
    maxThreads: 32
    # injectThirdPartyProfile: false # optional; schema default is false
```

### Changing the CLI path

**Wait for tasks to finish.** A change to `codexBin` stops the running
`codex app-server`. An in-progress request fails and isn't replayed. Check
for edits before retrying. The next request starts the new executable.
A crashed process is also replaced on the next request.

Press Enter or leave the field to save. Pausing while typing doesn't save.
**Cancel edit** discards the draft locally. If there's a conflict, check
the new value before editing again. Leaving the field won't silently submit
a rejected draft. Even if the visible text is the same, its source may have
changed. In that case edit again before submitting.

| What you want | What to do |
| --- | --- |
| Find `codex` on `PATH` | Clear the field and press Enter. Blank or whitespace writes `codexBin: ""` explicitly. |
| Use a specific executable | Enter the full path. It overrides the inherited value. |
| Remove your override | Use **Restore base value** or **Try restoring inheritance**. This sends only `unset codexBin`, without saving an abandoned draft. |

Read the note below the field after restoring. An **inherited** path follows
later changes to the base. A **base value** can match the base today but
remain explicit. DSH 0.3.0-rc.4 can keep that override, even an explicit
`null`, if another setting such as `models` differs. A custom path is
explicit. An unknown source doesn't confirm inheritance.

### When no routes are active

Settings remain available. With no active routes at startup, the plugin
doesn't launch the CLI, check its version or schedule the 15-second model
refresh check. The list is `not-ready`. Without the built-in route it doesn't
register `subagent_codex_local`. Existing bindings stay on disk.

### Route registration status

A configured route may be waiting for reload. A removed one may still be
running. The settings page distinguishes both from rejected registrations
and cases where the runtime status can't be checked.

If you inherit the default route or still have the original Work and
Agent settings, you may see just one registered `codex-cli` entry. This is
normal: DSH can use the unified route without rewriting your file. An
explicit `routes: {}` means no routes, not “use the defaults”.

For maintainers, `codexCliCatalog.read` can return `routeState` alongside
the protocol-version-1 snapshot. `registered[]` lists adapters in this
instance. Only the verified built-in `codex-cli` in chat mode has
`builtin: true`. The optional `builtinPlanned` flag tells the page whether
the current configuration still selects that built-in route. Neither flag
grants access or proves that the dedicated tool is registered.
`rejected[]` lists the reasons other entries were refused.

## Further reading

- [Architecture](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/ARCHITECTURE.md)
  and [maintainer guide](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/MAINTAINER-GUIDE.md):
  answer selection, activity storage, settings conflicts and thread recovery.
  The [fix log](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/FIX-LOG.md)
  records past checks. The [cutover runbook](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/CUTOVER-RUNBOOK.md)
  is for isolated checks, not a live upgrade procedure.
- [Contributing](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/CONTRIBUTING.md)
  and [probe index](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/probe/README.md):
  dependencies, commands and checks. `scripts/lib/verify-plan.mjs` defines the
  schedule. Use `node scripts/check-probe-index.mjs --write` only when deliberately
  updating the index.
- For a clean Git checkout, `npm run candidate:check -- --expected-sha <full SHA> --output-dir <new external dir>`
  compares the tracked build with an independent compile, runs selected offline
  checks and verifies the package made by `npm pack`. It saves the reports,
  manifest and tarball. It doesn't run the entire offline suite or authorize
  a release. The `--host` checks use a fake CLI, including `--fake-path` for
  the executable setting. Neither these checks nor personal desktop use count
  as `npm run verify -- --cli`, `--live` or `--full`. Those layers weren't run
  for this build.
