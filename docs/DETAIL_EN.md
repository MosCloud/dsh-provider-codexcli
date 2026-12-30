# Use OpenAI models in DSH

Chat directly through the Codex CLI already signed in on this computer, or keep a DeepSeek or other main model and delegate work to OpenAI child agents. An online OpenAI (Codex CLI) ordinary main session can also delegate a new DSH child task in natural language, or inspect and continue its direct child tasks. The plugin uses the same Codex account and quota without a separate API key.

## Getting started

1. Run `codex login status` in a terminal to confirm you're signed in. Natural-language delegation, `/codex-cli` and dedicated defaults need the [full bundle](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/README.en.md#install).
2. Open **Settings → Codex CLI** (or use **Manage Codex CLI** at the bottom of **Settings → Models** to reach the same page), confirm `codex-cli` is registered, click **Fetch available models**, and make sure at least one model is enabled.
3. Check the session's working directory and file permissions, pick a model under **OpenAI (Codex CLI)** in the bottom-right menu, and send a message. To let OpenAI assist the current main session directly, enter `/codex-cli Review the current branch`.

If the first install fails and there is no older package to roll back to, disable the plugin on the Plugins page first, verify the downloaded `.tgz`, checksum and configuration, then enable it again or reinstall.

<a id="choosing-a-response-speed"></a>
## Choose a model, reasoning effort and speed

### Models and reasoning effort

Pick the **model and reasoning effort** in the bottom-right menu. `/model` changes only the model. The menu shows the selection for the next request, not what a previous request used.

| What you want to change | Where to change it | What it affects |
| --- | --- | --- |
| Current conversation | Bottom-right model menu | The next request; in a main session DSH also tries to save it as the default for new sessions |
| One child task | Open a child session that accepts follow-ups and use the same menu | Only that child's future requests |
| Future Codex dedicated tasks | **Settings → Codex CLI → Codex delegation** | New tasks once the saved pair is active |

Changing the selection while a request is running doesn't affect that request.

### Response speed

Click the lightning icon in the model menu to choose **Standard**, **Fast** or **Ultrafast**; click **Follow default again** to clear this session's override. New child tasks follow **Settings → Codex CLI → Default speed** (Standard initially), not the parent's override.

Faster speeds may use more credits, and available tiers depend on the model, account and workspace. If the plugin can't confirm the selected speed before sending, it requests Standard and keeps your preference. It doesn't resend a request rejected by the service; switch to Standard and retry manually.

### Dedicated delegation defaults

As the DSH Owner, open **Settings → Codex CLI → Codex delegation**, pick a model and reasoning effort, then click **Save pair**. Once you see **Saved · Active**, new `/codex-cli` tasks, OpenAI tasks named in natural language and dedicated delegation with DSH tools use that pair. The factory default is `gpt-6.3-astra` with **Auto**.

Naming only `--model` uses the target model's own default effort; naming only `--effort` uses the dedicated default model, and `auto` means that model's default. Tasks aren't created when the model is unavailable or the effort is unsupported; the plugin won't switch models or lower the effort. If a save is reported but not confirmed active, restart DSH and check again.

<a id="sending-images"></a>
## Send images

In a main session or a child session that accepts follow-ups, paste an image or choose **+ → File**. You can send images alone, with text, several at once, or add the same image again; click a thumbnail's close button to remove it before sending. PNG, JPG, WebP and GIF are supported, with DSH's limits on count and size.

Image support comes from Codex CLI's model list. The plugin sends image content validated by DSH to Codex; ordinary files travel only as references or notes. A follow-up on an existing thread sends only the new content. A text-only model can't see earlier images; switching back to a vision model restores only images still valid in the current history. If any pending image can't be read or fails validation, the whole turn isn't sent and no successful binding advances; remove the image, switch models or add it again.

<a id="session-roles-and-native-activity"></a>
## Progress, results and sync

### Review progress and results

Main and child sessions each show the actions reported by Codex CLI. When identifiable, the summary shows the file or directory name at the end of a path; otherwise it says only **Running command**. Click a step for details. Consecutive successful ordinary commands merge into one row. Each turn keeps up to 50 steps, dropping the earliest finished ones first while keeping running steps; the list opens at the bottom, pauses following when you scroll up, and resumes at the bottom. Missing names and steps in older records aren't reconstructed.

Anyone who can view the session can see file or directory names in its steps. Summaries don't include parent paths, command arguments or output, and aren't a full log.

### Read-state sync

After DSH receives a complete answer from an OpenAI main session or child agent, the plugin tries to mark the matching Codex thread as read while keeping DSH's completion notice. Earlier unread messages or messages you marked unread manually stay unread. Blue dots and badges in the ChatGPT / Codex desktop app may take a while to refresh.

### Thread title sync

After a main session's first successful reply, the Codex desktop app uses the title DSH has at that time; later renames in DSH sync one-way to the thread without another message. A child task appears as `子任务 · Proofread translation`, for example, and follow-ups keep that name. No title is written while none is available, such as an image-only start; ordinary follow-ups, restarts and moves to History keep existing names. Names changed in ChatGPT aren't written back to DSH. If you don't see a new title, switch back to the desktop window; renames made while offline may not be sent later.

<a id="delegating-and-collaborating"></a>
## Delegation and collaboration

### Delegate and continue in natural language

An online **OpenAI (Codex CLI)** ordinary main session can describe a task in natural language; the main model decides whether to start a DSH child task and which permitted model to use. For example:

```text
Ask HuoShan's DeepSeek V4.1 Flash to independently review this change and tell me whether it can be merged.
Ask Terra low to check whether the tests cover error paths.
Assess whether this change can be merged; if needed, ask another model to review it independently.
```

The main model interprets the request and chooses the target. Simple tasks may be answered directly. For explicit control over whether a task is started, the provider, model or effort, use `/codex-cli` or `/delegate`. Delegation still follows DSH session permissions, tool approvals, depth, concurrency and the permitted model scope. The main model can create independent child tasks, query permitted models on demand, and inspect or continue continuable child tasks in the current main session; it can't call other DSH tools. OpenAI targets keep the dedicated defaults and Auto rules.

The main model may first show `已受理 · selection · task id · title`. That only means the task was created. DSH sends progress and results back to the original online main conversation when the child gives feedback or settles. If the conversation disconnects, open the child to check progress before resending to avoid duplicates.

### Continue a child task in the main conversation

Ask in the same main conversation, for example **Who is reviewing?** or **Ask it to check exception handling too.** The main agent checks continuable child tasks in this main session on demand. Tasks handed to DSH through `/delegate`, `/codex-cli` or natural language are eligible. Looking never nudges, wakes or creates a task. **Delivered** only means the request reached the child, not that it was handled or finished. A running task gets the addition at its next step; an idle task resumes in its original conversation. If the reference is unclear, the main agent should first ask which task you mean.

<a id="cross-session-find"></a>
### Find a task across main sessions

Enter `/find-subagent`, then choose **Find delegated subagents** from the menu to open the native task picker. Search by task name or owning main-session title; each row shows the task, status and owning main session. For example, if two main sessions both delegated "Proofread translation", filter by the main-session title "Release notes".

**Idle** only means the task isn't running now, not that it completed. The list includes local direct child tasks you can access. Archived tasks remain listed after available ones: dimmed, searchable and not continuable. A main session archived shows `主会话已归档，请先在工作区取消归档`; a separately archived child shows `子任务已归档，请先在原主会话恢复`. Clicking a gray row or selecting it with Enter or Tab shows the matching native hint once and closes the picker without opening, restoring or sending anything.

Selecting an ordinary row rechecks permissions, relation and archive state; a task archived after the picker opened is still blocked. Looking for or opening ordinary tasks sends no message and makes no model call. Selection returns to the original child session, and follow-up results still go back to the original main session. With natural-language lookup, the main model sees only tasks in the current session and can't find or continue archived tasks. After restoring, the original task name finds and opens the original session again.

<a id="archive-restore-and-codex-threads"></a>
### Archive, restore and Codex threads

When you archive a session in DSH, DSH first marks it archived and stops its work. The plugin archives the current Codex threads it still manages: the main session's own and eligible current threads of its child tasks. A managed thread needs a binding, its current Codex section must match the section at archive time, its latest completed turn must verify, and it must not be running or taken over by another client. Archiving one child task affects only that branch; a separately archived child isn't processed again when the parent is archived and isn't brought back when the parent is restored.

These records stay as they are:

- Old threads moved to **DSH · 历史** during normal replacement. That is a Codex group, not archive, and doesn't change DSH archive state.
- Threads you moved to another Codex group, threads continued or taken over by another client, threads you archived manually, and threads not managed by the plugin.
- Threads still busy or not verifiable at archive time.

Unarchiving restores only threads linked by that archive that still belong to the original session, not other records or manually managed threads. Archive isn't deletion: deleting a DSH session doesn't delete Codex records, and this version doesn't follow deletion.

**Restore and continue in DSH**

- One child task: open the original main session's **Subagents** panel. Hovering or moving keyboard focus to an active task's time reveals the archive icon; the rightmost existing arrow still opens the sidebar. Running tasks aren't archived or stopped. Archived local child tasks are dimmed there with **Archived** and a restore icon at the row end; click the restore icon to restore. Clicking the gray task itself shows `子任务已归档，请先在原主会话恢复` without opening or continuing.
- The whole main session and its child tasks: choose **View options → All conversations (show archived)** in the sidebar, then **Unarchive session** from the target session's native menu. An archived main session's child tasks remain searchable in `/find-subagent` but all appear dimmed after available ones; selecting one shows `主会话已归档，请先在工作区取消归档` and doesn't continue. Restore the main session before opening them.
- After restoring, send a new message in the original DSH session. Native Codex unarchive only puts the thread file back; the current connection doesn't reload it automatically. The plugin reattaches the original thread on the next follow-up and verifies its latest completed turn. If it verifies, the original thread and history continue; otherwise the existing safe rebuild applies.

**Visible cases where linkage skips:** when the task is busy at archive time, the thread was moved to another Codex group or advanced by another client, or the Codex section name (`threadSection`) was cleared or changed. DSH archive or restore still takes effect; keep `threadSection` at the group from before archive (default **DSH**) for later archive/restore linkage. Threads already managed manually should be handled in Codex. One skipped thread doesn't affect other matching threads and isn't reported as success.

<a id="dispatching-from-a-main-session"></a>
<a id="dispatching-from-a-codex-main-session"></a>
### Dispatch with commands

In the `/` menu, `/codex-cli` shows the hint **Hand work to an OpenAI model**, `/delegate` shows **Choose a provider and model**, and the finder shows **Find delegated subagents** with **Find and continue tasks across sessions**.

| Enter in a main session | Available from | Sends to |
| --- | --- | --- |
| `/codex-cli` | Any online main session, including DeepSeek | OpenAI models |
| `/delegate` | An online OpenAI (Codex CLI) main session | Other permitted model providers |

**Short forms: only the selection at the start counts, and examples include the task**

```text
/codex-cli Terra low Review the current branch
/delegate HuoShan DeepSeek V4.1 Flash Review the proposed design
/codex-cli -- Terra 评审代码
```

- `/codex-cli Terra 评审代码` delegates to Terra; `Terra low Review the current branch` sets both model and effort. Naming only a model uses that model's default effort and the receipt shows Auto; naming neither uses the dedicated defaults. Short names Terra / Sol / Astra ignore case and match the full family name without guessing versions. Chinese efforts use `低/中/高推理强度`.
- In contrast, `Terra 和 Astra 有什么区别` is a question and goes to the default model unchanged; ambiguous bare names such as `Terra 代码评审` ask you to rewrite the command and create nothing.
- `/delegate` resolves a provider ID or unique display name first, then determines model boundaries from that provider's directory. Full names distinguish base models from channel variants; multiple candidates for a short name list IDs instead of choosing one.
- The acceptance receipt shows the selection before the task number, for example `已受理 · Terra · low · <number> · Review the current branch`; cross-provider receipts also include the provider and channel.

**Full flags and literal text**

Legacy forms `--model`, `--effort`, `--label`, `使用模型 …、推理强度 …` and `/delegate --provider … --model … -- …` remain available. Multi-word model names may be quoted or written before `--`. Commands accept text only; use `--` to separate options from the task. If the task starts with `--`, `使用模型` or flags, send it literally with `/codex-cli -- Terra 评审代码`. `--label "Code review"` sets the title; by default the first nonblank task line is used. Titles may enter the main-session context, so keep sensitive information out.

Natural-language delegation is available only in online OpenAI (Codex CLI) ordinary main sessions; child sessions, auxiliary requests and other main sessions can't call these DSH tools directly. When you specify a model or effort for one task, the target model must be on the DSH allowlist; when model selection is off, a dedicated task's explicit choice must match the parent's provider and model. Commands still follow session permissions, tool approvals, depth and concurrency limits. On the DSH 0.4.0-rc.2 baseline, the host rejects commands that require approval while the session is idle.

**Accepted doesn't mean completed.** Open the child session to check progress or follow up. When the child finishes, DSH sends the result and completion notice back to the original online parent for the parent model's next request. Notifications may be lost after disconnection; check the child before resending.

### Check the child session

After **Accepted**, continue in the current main session or open the new child session to inspect progress and continue the conversation. Dispatching doesn't switch the main model. After the task finishes, DSH sends the result to the original online main session; after a disconnection, check the child before deciding to resend.

<a id="the-model-list"></a>
## Plugin settings

The DSH Owner can manage these options in **Settings → Codex CLI**. Model switches, default speed and the third-party prompt switch save on click. **Manage Codex CLI** at the bottom of **Settings → Models** is only a shortcut to this page; when the host doesn't provide settings navigation, the shortcut is hidden and the original standalone entry still works.

### Available models

Main and child sessions share the model list. **Fetch available models** only refreshes the list. By default all available models are enabled, including future models; once you disable some, new models must be enabled manually. Disabling a model doesn't change existing sessions; switch or re-enable it before the next request. Keep at least one available model; before disabling the dedicated default, save another valid pair. If **Restore to…** appears, check the old list before restoring. Switches are unavailable when the list is incomplete or stale, no route is registered, or you lack permission.

### Path and prompts

- **codex executable:** blank uses `PATH`. Enter a full path and press Enter to save. Changing the path stops the running `codex app-server` and interrupts running requests; wait for tasks to finish first.
- **CLI version and configuration source:** below the input, the page shows the CLI version last confirmed by the current source's handshake and the effective command source (blank or a bare command resolves through `PATH`; a value with path separators is shown as **Custom path**). After saving a new path the old version is not shown for the new source; until an existing catalogue read confirms it, the page says **CLI version unconfirmed**. This read-only display starts no CLI process and doesn't affect the model catalogue, authorization or write decisions.
- **Third-party profile prompt injection:** off by default. Turning it on sends recognized third-party prompts to Codex from the next turn and may start a new thread.

### Advanced configuration

When editing `llm-codex-cli` in `~/.dsh/profiles/<profile>/cordis.patch.yml` manually, the whole `config` object is replaced; keep fields you still need.

| Field | Default | Purpose |
| --- | --- | --- |
| `cwd` | process directory | Working directory without a session; sessions follow their own directory |
| `modelCacheTtlMinutes` | 60 | Model catalogue cache time in minutes |
| `idleRecycleMinutes` | 60 | Minutes before rechecking an idle thread; doesn't delete history |
| `maxThreads` | 32 | Threads cached in memory, not a limit on saved sessions |
| `threadSection` | DSH | Codex group name; empty disables grouping, archive/restore linkage skips affected threads |

<a id="where-these-threads-show-up-in-the-codex-app"></a>
## History, follow-ups and local data

After a restart the plugin tries to reuse the original Codex thread. If it can't verify the thread, edit an old message or compact context, it may resend valid history and the next turn can be slower. Don't write to the same thread from two clients at once. After upgrading from 0.3.8, the first request in an existing OpenAI main session may start a new Codex thread carrying the recoverable DSH conversation; existing child sessions can stay in use.

In the Codex app, successfully saved threads usually appear under **DSH**, and replaced threads may move to **DSH · 历史**. The latter is a normal replacement group, not archive; see above for archive, restore and deletion. Deleting a DSH session doesn't delete the matching Codex record.

Local data locations:

- `$DSH_HOME/profiles/<profile>/cordis.patch.yml`: models, routes, CLI path and other plugin settings.
- `$DSH_HOME/profiles/<profile>/codex-cli-delegation.json`: dedicated delegation defaults.
- `$DSH_HOME/profiles/<profile>/codex-cli-speed.json`: default and per-session speed preferences.
- `~/.dsh/codex-cli-bindings.json` (or `DSH_CODEXCLI_BINDINGS`): thread bindings and display state; a custom `DSH_HOME` doesn't move this default.
- `$DSH_HOME/storages/codex_cli_archive_links.json` and `codex_cli_agent_activity.json`: archive linkage records and bounded activity summaries.

The default `$DSH_HOME` is `~/.dsh`. The plugin doesn't store an API key; Codex manages its own login file. Messages, images and content the model reads go to the model provider; titles may enter the main-session context.

## Permissions and limits

**Codex can run commands and modify files in its own sandbox.** These native Codex operations don't go through DSH tool approvals or appear in the DSH tool log. Natural-language delegation and continuation are available only in online OpenAI (Codex CLI) ordinary main sessions: the main agent can create, find and continue direct DSH child tasks in the current main session and query permitted models on demand, but can't call other DSH tools; child sessions, auxiliary requests and other main sessions can't call these DSH tools. Delegation and delivery still go through DSH approvals and permission checks. Conversations, images and content the model reads go to the model provider.

| Session permission | What Codex can do |
| --- | --- |
| `read-only` | Read files; no network access |
| `workspace-write` | Write in the session directory, `/tmp` and the process's `$TMPDIR`; no network access |
| `danger-full-access` | Read and write any file the process can access, including credential files |

Directory and permission changes take effect on the next request. **Stopping or failing doesn't undo operations already executed.** Check the workspace and pending queue before retrying.

The plugin routes models through the local Codex CLI stdio protocol; it isn't an HTTP or OpenAI API proxy, doesn't expose sampling parameters and doesn't forward reasoning content. Manual child-task renaming, automatic deletion and history cleanup aren't supported. The baseline is DSH 0.4.0-rc.2 Desktop/Web and Codex CLI 0.180.0 on macOS; native Windows/Linux hosts haven't been verified.

## Troubleshooting

- **`codex` not found (for example `ENOENT`):** Codex CLI isn't installed or isn't on the `PATH` DSH uses. Install Codex CLI; if it works in the terminal but not the desktop app, paste the full output of `which codex` into **codex executable**.
- **Codex CLI not signed in:** run `codex login status`; if not signed in, run `codex login`. The plugin won't sign in for you or refresh your login.
- **Signed in but no available models or switches unavailable:** in **Settings → Codex CLI**, click **Fetch available models** and enable at least one model. Reload DSH if the route says **Reload needed**; check the rejection reason if it says **Not registered**; if the list is incomplete or stale, fetch available models again.
- **Request failure messages:** only a failed Codex turn terminal state and a standalone non-retrying `error` notification use the new messages. `unauthorized` shows “身份验证失败，请用 codex login status 检查本机登录状态” (authentication failed; check the local sign-in first); `rateLimitExceeded` shows “请求受到限流，请稍后再试” (rate limited; retry later); other causes show a generic hint, with a numeric status for known HTTP-style errors. These two paths no longer show raw protocol objects, upstream messages or additional details in the conversation; connection-close, process-exit and other error messages are unchanged. Existing error codes, retry policy and manual continuation behavior are unchanged. A failure after dispatch still carries the existing English reminder that the previous turn may have made changes and to check them before retrying; checking the workspace and pending queue specifically is usage advice, not plugin text.
- **An image won't send:** a text-only model keeps your draft; switch to a model that supports images. If any pending image can't be read or validated, the whole turn isn't sent; remove or add the image again.
- **Delegation not accepted:** confirm the main session is online and the model and effort are permitted. Natural-language delegation applies only to online OpenAI (Codex CLI) ordinary main sessions; the main agent may also answer directly or only compare models. Delegating to an OpenAI child task needs the full bundle's dedicated tool; delegating to another provider such as HuoShan uses DSH's native child-task tools, depending on enabled tools, permitted models and permissions. `/codex-cli` also needs the full bundle; `/delegate` additionally needs native local delegation and model selection. Commands follow approvals, depth and concurrency limits; DSH 0.4.0-rc.2 rejects commands that need approval while the session is idle.
- **Settings conflict or read-only page:** reload the current settings before acting. If an old settings page can't change available models, reopen the settings page and select again. Don't mix old and new pages during an upgrade or rollback; refreshing one page isn't enough.
- **Archive/restore didn't follow:** check whether the task was running at archive time, the thread was moved or taken over, or `threadSection` was cleared or changed. DSH archive/restore still takes effect; handle manually managed threads in Codex.
- **Upgrade or rollback failed:** confirm Desktop is fully quit, tasks have ended, and the old `.tgz` and configuration backups are complete. Follow [Upgrade, backup and recovery](#upgrade-backup-and-recovery); don't hand-edit the profile or lockfile. If it still fails, open a [GitHub Issue](https://github.com/MosCloud/dsh-provider-codexcli/issues) with versions, steps and redacted logs; never post tokens, `~/.codex/auth.json` or private conversations.

<a id="route-configuration-upgrade"></a>
<a id="upgrade-backup-and-recovery"></a>
## Upgrade, backup and recovery

Before upgrading or rolling back, wait until all main sessions, child tasks and result delivery have finished. Then back up the old `.tgz` and the files below that actually exist; skip missing ones. The default `DSH_HOME` is `$HOME/.dsh`; when `DSH_HOME` is customized, profile and storages paths follow it, but bindings remain under `~/.dsh` unless `DSH_CODEXCLI_BINDINGS` is set. The examples use `desktop`; replace it with `web` for a Web profile:

- `$DSH_HOME/profiles/desktop/cordis.patch.yml`
- `$DSH_HOME/profiles/desktop/codex-cli-delegation.json`
- `$DSH_HOME/profiles/desktop/codex-cli-speed.json`
- `~/.dsh/codex-cli-bindings.json` (or the file named by `DSH_CODEXCLI_BINDINGS`)
- `$DSH_HOME/storages/codex_cli_archive_links.json`
- `$DSH_HOME/storages/codex_cli_agent_activity.json`

Keep the old `.tgz` and the files that actually exist in a fixed backup directory. The backup covers only data that existed before switching; if you created bindings, archive records or activity after upgrading, save a copy of the current files first and don't overwrite those new records with the old backup. Let DSH install and roll back; don't edit `package.json` or lockfiles by hand.

**Switch on Web while idle:** on the DSH Web Plugins page, choose another version's `.tgz` and click **Install → Enable now**. The no-restart, settings-preserving behavior was verified on DSH 0.3.0-rc.5 with all tasks finished and no other old pages open; it has not been re-verified on the DSH 0.4 series. When old pages remain open, or if the page refuses or asks for a restart, follow the page's prompt. Running tasks may be interrupted.

**Desktop: quit first:** quit Desktop completely, then run:

```sh
dsh plugin --profile desktop add "/absolute/path/new-version.tgz" --offline
```

Start DSH and confirm the version, routes, models, CLI path, dedicated defaults and delegation allowlist. Running tasks are interrupted; don't mix old and new pages.

**Rollback and selective restore:** Install the backed-up old `.tgz` through the same entry point; replace `desktop` with `web` for a Web profile, or choose the old package on the Plugins page. Before restoring configuration or data, save a copy of the current files from after the upgrade. Restore only the individual files that actually changed and need to be rolled back; don't overwrite a whole directory, and don't overwrite bindings, archive records or activity created after the upgrade. Reinstalling the old package alone doesn't restore changed configuration or data. Example install command (adjust paths):

```sh
BACKUP="/path/to/backup"          # holds the old tgz and the files you backed up
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
# Install the old package; replace desktop with web for a Web profile, or use the Plugins page
dsh plugin --profile desktop add "$BACKUP/dsh-provider-codexcli-old-version.tgz" --offline
```

To restore a configuration file, copy that backed-up file to the actual default path listed above. Do the same for only the other individual files you actually need; don't copy a whole directory back. Check `DSH_CODEXCLI_BINDINGS` before restoring bindings.

After restarting Desktop, check the version, routes/models, CLI path, dedicated defaults, speed preferences, bindings and archive records. For older configuration migration: upgrading from 0.3.3 through 0.3.9 keeps existing settings; earlier versions need routes, disabled entries and tool overrides checked, and custom routes using the built-in ID should be renamed first. When rolling back to a version that doesn't recognize v4 configuration, restore the matching backed-up configuration together.

**Settings page after switching:** if an old settings page can't change available models, reopen the settings page and select again. Don't mix old and new pages; refreshing one page isn't enough.

<a id="updater"></a>
### Updater

The standalone [dsh-provider-codexcli-update.mjs](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/scripts/dsh-provider-codexcli-update.mjs) uses only Node built-ins. It doesn't need a repository clone, `npm install`, a GitHub login or other dependencies; it contacts official `MosCloud/dsh-provider-codexcli` GitHub Releases only while it runs. It **only checks, downloads and verifies**; it doesn't install, activate or modify the profile. It has been tested only on macOS with Node 26; other platforms haven't been verified.

If the release page has no official GitHub Release yet, `check` returns `NO_RELEASE`. After release, save that single file from the Release attachments and run:

```sh
node dsh-provider-codexcli-update.mjs check --current 1.1.0
node dsh-provider-codexcli-update.mjs download --current 1.1.0
```

Replace `1.1.0` with the current version; see `--help` for exact-version and output options. `check` reports `NO_RELEASE` when there is no official release and doesn't claim an update. `download` checks `SHA256SUMS` and the downloaded digest, then saves to `~/.dsh/plugin-packages/dsh-provider-codexcli/<version>/`; a matching local package is reused and a different file isn't overwritten. Install only when the command prints an absolute `Path:`; when it prints `NO_RELEASE`, `UP_TO_DATE` or another status without a path, don't install. A successful download isn't installed or active yet; then switch from the Plugins page on an idle Web profile, or quit Desktop and install from a terminal.
