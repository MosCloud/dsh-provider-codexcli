# Use OpenAI models in DSH

Chat through the Codex CLI on your computer, or keep your current model, such as DeepSeek, and delegate a task to an OpenAI child agent. An online OpenAI (Codex CLI) ordinary main session can also ask the main agent for a new DSH child task in natural language, or look up and continue a direct child task in that main session. The plugin uses your signed-in Codex account and quota. You don't need a separate API key.

## Getting started

1. Run `codex login status` in a terminal to check that you're signed in. To delegate Codex tasks, install the [full bundle](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/README.en.md#install).
2. Open **Settings → Codex CLI**. Check that `codex-cli` says **Registered in this instance**. Click **Fetch available models** and make sure at least one available model is on.
3. Check the session's working directory and file permissions. At the bottom right of the input box, pick a model under **OpenAI (Codex CLI)**. Try “Explain a Git branch in one sentence.”

To keep your current main model, skip step 3 and enter `/codex-cli Review this branch`.

## Models and conversations

Choose the model and reasoning effort at the bottom right of the input box. `/model` changes only the model. The picker shows your choice for the next request. It can't tell you which model handled an earlier task. In a main session, DSH also tries to save your choice for new sessions. Changes in a child session apply only to that child's follow-ups.

<a id="choosing-a-response-speed"></a>

### Response speed

Use the lightning control in the model menu to choose Standard, Fast or Ultrafast. Select **Follow default** to clear your session override. New child tasks use **Settings → Codex CLI → Default speed**, initially Standard. They don't inherit a parent's override.

Faster speeds may cost more credits. Available speeds depend on the model, account and workspace. If the plugin can't confirm acceleration before sending, it uses Standard for that request, shows a notice and keeps your preference. If the service rejects the request, the plugin won't resend it.

<a id="sending-images"></a>

### Send images

Paste an image or choose **+ → File** in a main session or a child that accepts follow-ups. Send images alone or with text. Multiple images keep their order, including duplicates. PNG, JPG, WebP and GIF are supported, subject to DSH size and count limits.

The model must declare image support. Codex receives the image data validated by DSH. Ordinary files go through as references or notes. Follow-ups on the same thread send only new content. A text-only model can't see past images. Switching back restores only images still available in the current history.

<a id="session-roles-and-native-activity"></a>

### Review progress and results

Click an action while a task runs to see details. The full answer appears when the turn succeeds. To review the steps, expand the elapsed time before the answer, then click the step count. Consecutive successful generic commands share a row. DSH keeps up to 50 steps per turn.

Anyone with session access can see file and directory names in the summaries. Parent paths, arguments and output are omitted.

<a id="dispatching-from-a-codex-main-session"></a>
<a id="dispatching-from-a-main-session"></a>

## Delegate across models

### Delegate and continue in natural language

In an online **OpenAI (Codex CLI)** ordinary main session, you can describe a task in natural language; the main model decides whether to start a DSH child task and which permitted model to use. For example:

```text
Ask HuoShan's DeepSeek V4.1 Flash to independently review this change and tell me whether it can be merged.
Ask Terra low to check whether the tests cover error paths.
Assess whether this change can be merged; if needed, ask another model to review it independently.
```

The main model interprets the request and chooses the target. Simple tasks may be answered directly. Natural language isn't a precise control surface: to explicitly control whether a task is started, and its provider, model or reasoning effort, use `/codex-cli` or `/delegate` below.

Delegation still follows DSH session permissions, tool approvals, depth and concurrency limits, and permitted models. The main model can start new independent tasks, look up permitted models on demand, and look up or continue continuable tasks in the current main session. It can't call other DSH tools. OpenAI targets keep the dedicated defaults and Auto rule. Naming only the model uses that model's own default effort. The target model and effort must be permitted and available, and the plugin won't silently switch models or lower the effort.

The main model may first show `已受理 · 选型 · 任务号 · 标题` after you ask it to start a task. This means the task has been created. DSH sends progress and the final result back to the original online main conversation. If the conversation is interrupted, open the child session to check progress before sending it again to avoid creating a duplicate task. You can also continue the task in the current main session.

### Continue a task in the main conversation

In the same main conversation, you can ask:

```text
Who is reviewing?
Ask it to check exception handling too.
```

The main agent checks continuable tasks in this conversation on demand. Tasks created there through `/delegate`, `/codex-cli` or natural language are eligible. Looking never nudges, wakes, sends to or creates a task. “Delivered” only means the requirement reached the child. It doesn't mean the task was handled or finished.

A running task gets the addition at its next step. An idle task resumes its own conversation. If the reference is unclear, the main agent should first ask which task you mean. The model decides whether to look and how to interpret the request.

### Find a task across main sessions

Enter `/find-subagent` in the composer, then choose **Find delegated subagents** from the menu to open the native task picker. Search by task name or owning main-session title; each row shows the task, its status and owning main session. For example, if two main sessions both delegated "Proofread translation", filter by the main-session title "Release notes".

"Idle" only means the task isn't running now; it doesn't mean the task is complete. The list includes local direct child tasks you can access. Archived tasks stay listed after available ones: dimmed, searchable and not continuable. An archived main session gives the hint **The main session is archived. Unarchive it in the workspace first.**; an individually archived subtask gives **The subtask is archived. Restore it in its original main session first.** Clicking a gray row or selecting it with Enter or Tab only shows the matching hint; DSH closes the picker and nothing is opened, restored or sent.

Selecting an ordinary option checks access, relation and archive state again: a task archived after the picker opened is still refused and isn't opened. Searching for or opening an ordinary task sends no message and calls no model. Selecting it returns to the original child session; follow-up results still go back to the original main session. When using natural-language lookup, the main model can only see tasks in the current session; models also cannot find or continue archived tasks. After restoring a task, the original conversation can still be found and opened by its task name.

### Archive, restore and Codex threads

When you archive a session in DSH, DSH first marks it archived and stops its work. The plugin archives the current Codex threads it still manages together: the main session's own thread and eligible current threads of its child tasks. A managed thread here already has a binding, is still in the archive-time Codex group, its last completed turn can be verified, and it isn't running or taken over by another client when archived. Archiving one child task affects only that branch; a separately archived child isn't processed again when its parent is archived, and restoring the parent later doesn't bring it back.

These records stay as they are:

- Old threads moved to **DSH · 历史** when the plugin replaces a managed thread normally. This is only a Codex group, not archive, and doesn't change DSH's archive state.
- Threads you moved to another group in Codex, that another client continued or took over, that you already archived manually, or that the plugin doesn't manage.
- Threads still busy or whose state can't be confirmed when archived.

Unarchiving restores only threads linked by this session's operation that still belong to the original session; it doesn't restore other records or threads you manage by hand. Archive isn't deletion: deleting a DSH session doesn't delete Codex records, and this version doesn't follow deletion.

**Restore and continue in DSH**

- A single child task: open **Subagents** in the original main session's session panel. Normally hovering or moving keyboard focus to the task's time reveals the archive icon; the original arrow at the far right still opens the sidebar. Running tasks don't offer archive and are never stopped forcibly. An archived local child is dimmed there and keeps **Archived** and a restore icon at the row end; click the restore icon to restore it. Clicking the gray task itself shows the native notice **The subtask is archived. Restore it in its original main session first.** and doesn't open or continue it.
- A whole main session with its child tasks: in the sidebar choose **View options → All conversations (show archived)**, then **Unarchive session** from the target session's native menu. In `/find-subagent`, child tasks of an archived main session remain searchable but are all dimmed after available rows; selecting one only shows **The main session is archived. Unarchive it in the workspace first.** They can be opened again only after restoring the main session.
- After restoring, send a new message in the original DSH session. Native Codex unarchive only puts the thread files back; the current connection doesn't reload them automatically. On the next continuation the plugin reconnects the original thread and checks its last completed turn. If it verifies, the original thread and its history are kept; only when it can't verify does it start a new thread from the current valid history.

**Visible cases where linkage is skipped**: if a task is still busy when archived, if its thread was moved to another group in Codex or advanced by another client, or if the Codex group name (`threadSection`) is cleared or changed to another group, that thread is skipped. The DSH archive or unarchive still takes effect. Keep `threadSection` at the archive-time group (default **DSH**) so later archive and restore operations can keep attempting linkage; handle manually managed threads in Codex yourself. A single failure doesn't affect other matching threads and is never shown as success.

### Dispatch with commands

In the `/` menu, `/codex-cli` and `/delegate` show short hints beside their command names: the task goes to an OpenAI model, or you choose a provider and model. The lookup entry appears as **Find delegated subagents** with the hint **Find and continue tasks across sessions**.

| Command | Online main session | Child model |
| --- | --- | --- |
| `/codex-cli` | Any provider, including DeepSeek | OpenAI |
| `/delegate` | OpenAI (Codex CLI) | Another permitted provider |

**Short forms read the selection at the start; every example includes a task**

```text
/codex-cli Terra low Review this branch
/delegate HuoShan DeepSeek V4.1 Flash Review the proposed design
/codex-cli -- Terra 评审代码
```

- `/codex-cli` sends `Terra 评审代码` to Terra and `Terra low Review this branch` to Terra at low effort; `派发一个Terra low，让他直接回复“Ready”。` follows the same start-of-line selection. Naming only the model uses that model's default effort, shown as Auto in the receipt; with neither, dedicated defaults apply. Terra, Sol and Astra ignore case and match whole series names, not version guesses. Chinese efforts use `低/中/高推理强度`.
- By contrast, `Terra 和 Astra 有什么区别` is a question about models and goes to the default model unchanged. A bare name with an unclear task such as `Terra 代码评审` asks you to rewrite it without creating a task.
- `/delegate` resolves the provider by exact ID or unique display name, then finds the model boundary in that provider's catalogue. Full names keep base models separate from channel variants; a short name with several candidates lists the IDs instead of switching targets.
- The acceptance receipt shows the selection before the task number, for example `已受理 · Terra · low · <number> · Review this branch`; cross-provider receipts also show the provider and channel.

**Flag forms and literal text**

`--model`, `--effort`, `--label`, the Chinese `使用模型 …、推理强度 …` form and `/delegate --provider … --model … -- …` still work. Multi-word model names can be quoted or end at `--`. Commands accept text only, with `--` between options and task text. If the task starts with `--`, `使用模型` or flags, use `/codex-cli -- Terra 评审代码` to send it literally.

Set a title with `--label "Code review"` or let the plugin use the first nonblank line. Keep sensitive details out of the title since it can enter the main session's context.

### Defaults for Codex tasks

Open **Settings → Codex CLI → Codex delegation**, pick a model and reasoning effort, then click **Save pair**. Once you see **Saved · Active**, new `/codex-cli` tasks, OpenAI targets named in natural language, and dedicated delegation from parents with DSH tool access use that pair. The factory settings are `gpt-6.3-astra` and **Auto**.

- With only `--model`, the task uses that model's default effort, regardless of the parent's choice.
- With only `--effort`, it uses the dedicated default model. Choose `auto` for that model's default effort.
- An unavailable model or unsupported effort stops the task before it starts. The plugin won't substitute a model or lower the effort.

### Check the child session

Each accepted command creates a child and keeps your main model unchanged. **An acceptance receipt doesn't mean the task is complete.** Continue it in the current main session, or open the child to check progress or follow up. When it finishes, DSH returns the result to the original online parent for its next request. If you disconnect, check the child list before resubmitting. You may have missed the notice.

## Plugin settings

The DSH Owner manages these under **Settings → Codex CLI**. Model switches, default speed and the third-party prompt switch save on click.

<a id="the-model-list"></a>

### Available models

Main and child sessions share one list. **Fetch available models** only refreshes the list. All available models, including future additions, start enabled. After you narrow the list, enable new models manually.

Disabling a model leaves existing selections in place. Switch models or re-enable it before the next request. Keep at least one available model on. Before disabling the dedicated default, save a different pair. If offered **Restore to…**, review the old list before confirming.

### CLI path and prompts

- **codex executable** uses `PATH` when blank. Enter an absolute path and press Enter to save. Wait for tasks to finish first. Changing the path interrupts active requests.
- **Third-party profile prompt injection** starts off. Enabling it sends recognized third-party instructions to Codex from the next turn and may start a new thread.

### Advanced configuration

A manual override under `llm-codex-cli` in `~/.dsh/profiles/<profile>/cordis.patch.yml` replaces the whole `config`. Include all fields you want to keep.

| Setting | Default | Purpose |
| --- | --- | --- |
| `cwd` | Process directory | Working directory outside a session. Sessions use their own directory. |
| `modelCacheTtlMinutes` | 60 | Model list cache lifetime in minutes |
| `idleRecycleMinutes` | 60 | Idle minutes before rechecking a thread. History stays on disk. |
| `maxThreads` | 32 | Limits cached threads only. Saved sessions stay on disk. |
| `threadSection` | DSH | Codex group name. Leave empty to disable grouping; when empty or different from the archive-time group, archive/restore linkage skips the thread. |

## Permissions and limits

**Codex can run commands and edit files in its own sandbox.** DSH tool approvals and tool logs don't cover these native Codex actions. Natural-language delegation and continuation are available only in online OpenAI (Codex CLI) ordinary main sessions: the main agent can start, look up and continue direct DSH child tasks of that main session and look up permitted models on demand, but can't call other DSH tools. Child sessions, auxiliary requests and other main sessions can't call these DSH tools. Delegation and delivery still go through DSH approvals and permission checks. Your conversation, images and content the model reads go to the model provider.

| Session policy | File and network access |
| --- | --- |
| `read-only` | Read files only. No network. |
| `workspace-write` | Write in the session directory, `/tmp` and the process's `$TMPDIR`. No network. |
| `danger-full-access` | Read and write any file the process can access, including credentials. |

Directory and permission changes apply to the next request. **Stopping a task or losing the reply won't undo completed actions.** Check your working directory and pending messages before retrying.

<a id="where-these-threads-show-up-in-the-codex-app"></a>

### History and follow-ups

After a restart, the plugin tries to resume the same Codex thread. If it can't verify the thread, or you edit or compact history, it may resend the current history. The next reply may take longer. Avoid continuing the same thread in two clients at once. After upgrading from 0.3.8, the first request in an existing OpenAI main session may start a new Codex thread and carry over the recoverable DSH conversation. Existing child sessions can stay in use.

In the Codex app, saved threads usually appear under **DSH**. Replaced threads may move to **DSH · 历史**. That is only the old-thread group from normal replacement, not archive; see the archive section above for the difference between archive, restore and deletion. Deleting a DSH session leaves its Codex records intact.

### Read-state sync after delivery

After DSH receives the complete answer from an OpenAI main session or child agent, the plugin tries to mark the matching Codex thread as read while keeping DSH's completion notice. Earlier unread messages or messages you marked unread manually stay unread. Blue dots and badges in the ChatGPT / Codex desktop app may take a while to refresh.

### Thread title sync

- After a main session's first successful reply, the Codex desktop app shows the title DSH has at that time. When a formal title arrives later or you rename in DSH, the new title syncs one way to the matching thread without another message.
- A child task appears as `子任务 · 校对翻译`, and follow-ups keep that name. If DSH has no title yet (for example, an image-only message), nothing is written until DSH gives one.
- Ordinary follow-ups, restarts and moves to history keep existing names; no bulk renaming. A rename made in ChatGPT isn't written back to DSH.
- Writes reuse the existing connection and don't affect the reply or read state if they fail. If you don't see the new title, switch back to the desktop window; renames made while offline may not be sent later.

## Troubleshooting

**No models or disabled switches?** If the terminal finds Codex but DSH doesn't, enter the full path from `which codex` under **codex executable**. Reload DSH for **Pending reload**. For **Not registered**, check the reason shown. Fetch the list again if it's incomplete or stale.

**Can't send an image?** DSH keeps the draft if the model only accepts text. Switch to a model with image support. If any pending image is unreadable or fails validation, the entire turn stays unsent. Remove or re-add the image and try again.

**Task not started?** Check that the main session is online and the model and effort are permitted. Natural-language delegation only applies to online OpenAI (Codex CLI) ordinary main sessions; the main agent may also choose to answer directly or only compare models. Delegating to an OpenAI child task requires the full bundle's built-in dedicated delegation tool; delegating to HuoShan or another provider uses DSH's native subagent tools and depends on the tools, permitted models and permissions enabled in the host. `/codex-cli` also needs the full bundle; `/delegate` also needs local delegation and model selection. Approval, depth and concurrency limits apply. DSH 0.3.0-rc.5 can't handle commands that need approval while the session is idle.

<a id="route-configuration-upgrade"></a>

### Upgrade or roll back

Version 0.3.13 is a personal evaluation build, not a public release; the first public release is planned for 1.0.0. Mixing old and new pages can still overwrite shared settings.

Use the single-file [dsh-provider-codexcli-update.mjs](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/scripts/dsh-provider-codexcli-update.mjs) to check or download: no repository clone, dependency install or GitHub login. `check` reports `NO_RELEASE` when no official release exists; `download` verifies checksums and digest before saving to a versioned path, and only a printed `Path:` means an installable package exists. A download isn't installed or active.

On personal Desktop, quit Desktop and run `dsh plugin --profile desktop add "/absolute/path/dsh-provider-codexcli-0.3.13.tgz" --offline`, then start and check; roll back with the old absolute path. The isolated rc.5 Web profile was tested switching or rolling back on the plugin page by choosing another version's tgz, then Install and Enable now, without a restart and with existing settings kept; this applies only to that environment, so follow any refusal or restart prompt. Keep the old tgz and configuration; upgrading from 0.3.3 through 0.3.9 keeps settings, and earlier versions need routes, disabled entries and tool overrides checked; rename any custom route using the built-in ID first. When rolling back to a version that doesn't recognize v4 settings, restore the backed-up matching configuration together. Full steps, backups and the mixed-version risk are in [README: Upgrade and rollback](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/README.en.md#upgrade-and-rollback).
