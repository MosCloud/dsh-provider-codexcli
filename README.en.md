[简体中文](README.md) | **English**

# Use OpenAI models in DeepSeek Harness with Codex CLI

Choose **OpenAI (Codex CLI)** in a main or child session. The plugin uses the account already signed in to the Codex CLI on your computer and draws on the same quota. You don't need another API key.

**0.3.13 is a personal evaluation build, not a public release.** The first public release is planned for 1.0.0. Mixing old and new pages can still overwrite shared settings and remains a public-release blocker. Read [Upgrade and rollback](#upgrade-and-rollback) before switching.

## Install

Install DeepSeek Harness (DSH) and Codex CLI first. Run `codex login status` in a terminal to check that you're signed in. The plugin won't sign in for you. The compatibility baseline is DSH 0.3.0-rc.5.

**We recommend the full bundle.** It includes the model provider, child preset and dedicated tool for chat, natural-language delegation and `/codex-cli` tasks. If you only have the source, [build the package first](#build-from-source).

For the first install, open **Plugins → Add plugin dropdown → Install a third-party plugin**, paste the versioned tgz's absolute path, click **Install**, then **Enable now**. An existing local package has no separate check-update button; enter another version's package path instead. If DSH asks for a restart or refuses the package, follow that prompt.

On personal Desktop, quit Desktop and switch with the stopped CLI (replace the path and, if needed, `desktop` with the actual profile name):

```sh
dsh plugin --profile desktop add "/absolute/path/dsh-provider-codexcli-0.3.13.tgz" --offline
```

Offline installation requires the dependencies to be available locally. Start DSH, check that the bundle is enabled, and open **Settings → Codex CLI** to check the client version, the registration status of `codex-cli` and the available models; a route listed as configured isn't necessarily running. Installation updates the selected profile's dependencies; don't edit the profile or lockfile by hand. Keep the package and don't add a separate symlink or patch.

If you only want chat and don't need dedicated delegation, you can [install the provider manually](#install-the-provider-manually) instead. Choose one installation method.

## Check and download updates

The single-file [dsh-provider-codexcli-update.mjs](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/scripts/dsh-provider-codexcli-update.mjs) uses only Node built-ins. It doesn't need a repository clone, `npm install`, a GitHub login or other dependencies, and contacts official `MosCloud/dsh-provider-codexcli` GitHub Releases only while it runs. It was tested on macOS with Node 26; other platforms weren't tested. There is no official GitHub Release yet: save that file locally and run it. From the first public release onward, it is planned to ship as a standalone GitHub Releases attachment.

```sh
node dsh-provider-codexcli-update.mjs check --current 0.3.13
node dsh-provider-codexcli-update.mjs download --current 0.3.13
```

Replace `0.3.13` with the current version; see `--help` for exact-version and output options. `check` reports `NO_RELEASE` when there is no official release, without claiming an update. `download` checks `SHA256SUMS` and the downloaded digest, then saves to `~/.dsh/plugin-packages/dsh-provider-codexcli/<version>/`; a matching local package is reused and a different file is not overwritten. Install only when the command prints a `Path:` absolute path; when it prints `NO_RELEASE`, `UP_TO_DATE` or another status without a path, don't install. A successful download isn't installed or active yet.

## Send your first message

1. Open a conversation. In the bottom-right model menu, pick a model under **OpenAI (Codex CLI)**. Check the session's working directory and [file permissions](#file-access-and-data).
2. Try “Explain a Git branch in one sentence.” DSH shows the status and elapsed time. When Codex runs a command or edits a file, click the action in the conversation for details.
3. The answer appears all at once when the turn succeeds. To review the last run, expand the elapsed time before the answer, then click the step count. Closing and reopening the duration preserves your choice. For older turns without an expandable duration, click the step count directly. A run without steps adds no control.

**Progress display:** Main and child sessions each show their own Codex CLI actions. A summary can now save and show a file or directory name without its parent path. If the CLI doesn't identify the action, you may only see “Running command”. Each turn retains up to 50 steps. When the list fills up, new steps replace finished ones, starting at the top. The list opens at the bottom. Scroll up to read, then return to the bottom to follow new steps. Missing names and steps in older records aren't reconstructed. [Storage and access](docs/DETAIL_EN.md#session-roles-and-native-activity)

**No models in the menu?** Check that `codex` is on the `PATH` that DSH uses. If it works in your terminal but not in the desktop app, paste the full path from `which codex` into **codex executable**, press Enter, then click **Fetch available models**. Enable at least one available model or the provider may not appear in the menu.

## Send images

When the selected model supports images, paste into the composer in a main session or a child session that accepts follow-ups, or click **+** at the bottom left and choose **File**. You can send images alone, with text, several at once, or add the same image again; click the close button on a thumbnail to remove one before sending. PNG, JPG, WebP and GIF are supported, with DSH's limits on count and size. Image support comes from Codex CLI's model list. A text-only model shows “The current model does not support images; switch to a model that does” and keeps your draft.

If you switch to a text-only model, you can still send text. DSH replaces old images with omission notes, so that model can't see them. Switching back to a vision model restores images that are still valid in the current history.

If an image won't send, check that the model supports images and the attachment is still readable; then remove the image, switch models or add it again. If any image to be sent can't be read or fails validation, the whole turn isn't sent and no successful record is saved. Images that DSH omitted or unloaded aren't reconstructed. Ordinary files still travel as file references or notes.

## Read-state sync after delivery

After DSH receives the complete answer from an OpenAI main session or child agent, the plugin tries to mark the matching Codex thread as read while keeping DSH's completion notice. Earlier unread messages or messages you marked unread manually stay unread. Blue dots and badges in the ChatGPT / Codex desktop app may take a while to refresh.

## Thread title sync

After a main session's first successful reply, the Codex desktop app shows the title DSH has at that time; renaming in DSH later syncs the new title without another message. A child task appears as `子任务 · 校对翻译` for example, and follow-ups keep that name. If you don't see the new title, switch back to the desktop window; renames made while offline may not be sent later.

## Choose a model and reasoning effort

| What you want to change | Where to change it | What it affects |
| --- | --- | --- |
| Your current conversation | Pick the model and effort in the bottom-right menu. `/model` selects only the model. | The next request. In a main session DSH also tries to save the choice as the default for new sessions. |
| One child task | Open a child session that accepts follow-ups and use the same menu. | Only that child's future requests. The parent, siblings and global default stay unchanged. |
| Future Codex tasks | Settings → Codex CLI → Codex delegation | New dedicated tasks once the saved pair is active. Existing sessions and ordinary DSH delegation keep their own settings. |

The menu shows your current selection, not what a past or running request used. Changing it doesn't affect a request already in progress.

### Choose a response speed

The built-in **OpenAI (Codex CLI)** provider starts on Standard. The DSH Owner can change the profile default in **Settings → Codex CLI → Default speed**. New child tasks follow that default, not the parent's override.

- **Change one session.** Open the model menu at the bottom right of a main chat or a child chat that accepts follow-ups. Click the lightning row to switch between Standard and Fast. If Ultrafast is available, the row opens a list instead. Only speeds supported by the current account, workspace and model appear.
- **Stay on Standard or follow the default.** Choosing Standard keeps this session on Standard even if the default changes to Fast. When acceleration is temporarily unavailable, choose **Use Standard for this session**. Click the curved arrow to follow the default again.
- **Check the next request.** A lightning mark by the model means you've selected acceleration. Changing speed doesn't change the model, reasoning effort or a running request. Faster speeds may use more credits and aren't guaranteed to save time.

If the plugin can't confirm the selected speed before sending, it requests Standard and shows a notice. It won't substitute another paid speed. If the service rejects a request, the plugin won't resend it. Switch to Standard and retry manually. See [available speeds and recovery](docs/DETAIL_EN.md#choosing-a-response-speed).

### Set the defaults for Codex tasks

As the DSH Owner, open **Settings → Codex CLI → Codex delegation**. Pick an enabled model and reasoning effort, then click **Save pair**. Once you see **Saved · Active**, new tasks use those settings without a restart.

- The factory settings are `gpt-6.3-astra` and **Auto**. Auto uses the target model's own default, even if the parent uses the same model with a different effort.
- If you switch to a model that doesn't support the previous level, select another level. Tasks won't start with an unavailable model or unsupported effort. Enable the model or choose another valid pair. The plugin won't silently switch models or lower the effort.
- If another page changed the settings or you're unsure whether a save succeeded, click **Reload** and check before trying again. If the pair is saved but not confirmed active, restart DSH and check again.

## Delegate a task

### Delegate and continue in natural language

In an online **OpenAI (Codex CLI)** ordinary main session, you can describe a task in natural language; the main model decides whether to start a DSH child task and which permitted model to use. For example:

```text
Ask HuoShan's DeepSeek V4.1 Flash to independently review this change and tell me whether it can be merged.
Ask Terra low to check whether the tests cover error paths.
Assess whether this change can be merged; if needed, ask another model to review it independently.
```

The main model interprets the request and chooses the target. Simple tasks may be answered directly. For explicit control over whether a task is started and over its model and effort, use `/codex-cli` or `/delegate` below. Delegation still follows DSH permissions, approvals and permitted models.

The acceptance information the main model receives only says that the task was created and which selection was used. It isn't completion. When the child gives feedback or settles, DSH delivers it automatically to the original online main conversation. You can also check progress or follow up in the main conversation itself, as described next.

After upgrading from 0.3.8, the first request in an existing main session may start a new Codex thread and carry over the recoverable DSH conversation. Existing child sessions can stay in use.

### Continue a task in the main conversation

In the same main conversation, you can ask:

```text
Who is reviewing?
Ask it to check exception handling too.
```

The main agent checks continuable child tasks in this conversation on demand. Tasks created there through `/delegate`, `/codex-cli` or natural language are eligible. Looking never nudges, wakes, sends to or creates a task. “Delivered” only means the requirement reached the child. It doesn't mean the task was handled or finished.

A running task gets the addition at its next step. An idle task resumes its own conversation. If the reference is unclear, the main agent should first ask which task you mean. The model decides whether to look and how to interpret the request.

### Find a task across main sessions

Enter `/find-subagent` in the composer, then choose **Find delegated subagents** from the menu to open the task picker. Search by task name or main-session title; each row shows the task, current status and owning main session. For example, if two main sessions both delegated "Proofread translation", filter by the main-session title "Release notes" to pick the right one.

"Idle" only means the task isn't running now; it doesn't mean the task is complete. The list includes local direct child tasks you can access. Archived tasks stay listed after available ones: dimmed, searchable and not continuable. Clicking a gray row, or selecting it with Enter or Tab, only shows the matching restore hint—to unarchive the main session in the workspace, or restore the subtask in its original main session—and doesn't open, restore or send anything. After restoring, the original conversation can still be found by its task name.

Searching for or opening an ordinary task does not send a message or call a model. Selecting a task returns to its original child session; follow-up results still go back to the original main session. When using natural-language lookup, the main model can only see tasks in the current session; models also cannot find or continue archived tasks.

### Archive, restore and Codex threads

- **Which Codex threads follow**: when you archive a session in DSH, the plugin archives the current Codex threads it still manages—the main session's own and eligible current threads of its child tasks. Archiving one child task affects only that branch; a separately archived child isn't brought back by its parent. Old threads in **DSH · 历史** from normal replacement, threads you moved or took over in Codex, threads you archived manually, and unmanaged threads stay as they are. Archive isn't deletion: deleting a DSH session doesn't delete Codex records.
- **Restore a single child task**: in the original main session's **Subagents** panel, click the task's restore icon. Hovering or moving keyboard focus to an active task's time reveals the archive icon; the rightmost arrow still opens the sidebar. An archived row is dimmed and keeps **Archived** and a restore icon.
- **Restore a whole main session**: in the sidebar choose **View options → All conversations (show archived) → the target session → Unarchive session**.
- **Continue after restoring**: send a new message in the original DSH session; the plugin reconnects the original thread and keeps its history.

Which threads are skipped, how the Codex group name (`threadSection`) affects linkage and the full rules are in [plugin details](docs/DETAIL_EN.md#archive-restore-and-codex-threads).

### Dispatch with commands

Enter these commands in the composer. You submit each one, and it asks DSH to start a new child. `/codex-cli` works in any online main session, including DeepSeek and other non-OpenAI models, without switching the main model. `/delegate` is only for an OpenAI (Codex CLI) main session and delegates to another permitted provider. The `/` menu shows a short hint beside each command name: for `/codex-cli` it says the task goes to an OpenAI model, and for `/delegate` it says to choose a provider and model.

```text
/codex-cli Terra low Review the current branch
/delegate HuoShan DeepSeek V4.1 Flash Review the proposed design
/codex-cli -- Terra 评审代码
/codex-cli --effort auto --label "Test review" -- Check coverage of failure paths
/delegate --provider PROVIDER_ID --model MODEL_ID -- Review the proposed design
```

- `/codex-cli` only reads the selection at the start: `Terra 评审代码` delegates to Terra (with only a model named, that model's default effort applies and the receipt shows Auto), while `Terra low Review the current branch` sets both. With neither, dedicated defaults apply. `Terra 和 Astra 有什么区别` is a question about models and goes to the default model unchanged. A bare name with an unclear task such as `Terra 代码评审` asks you to rewrite it and creates nothing. Chinese efforts use `低/中/高推理强度`.
- `/delegate` resolves provider and model names, keeping base models separate from channel variants. A short name with several candidates lists the IDs instead of choosing one.
- Use `/codex-cli -- Terra 评审代码` to send text starting with `--`, `使用模型` or flags literally. The flag forms `--model`, `--effort`, `--label`, the Chinese `使用模型 …、推理强度 …` form and exact IDs still work.
- The acceptance receipt shows the selection before the task number, for example `已受理 · Terra · low · <number> · Review the current branch`; cross-provider receipts also include the provider and channel.
- `/delegate` uses ordinary DSH delegation. Replace both placeholders in the flag form with another permitted provider's ID and a model ID. The main session needs native local delegation and model selection enabled.
- A parent model with access to DSH tools can also use the built-in dedicated delegation tool. It shares the dedicated defaults and preset with `/codex-cli`; a model or effort given for one task applies only to that task.

Natural-language delegation is available only in online OpenAI (Codex CLI) ordinary main sessions; child sessions, auxiliary requests and other main sessions still can't call DSH delegation tools directly. If you specify a model or effort for one task, the target model must be on the DSH allowlist. When model selection is off, an explicit choice for a dedicated task must match the parent's model and provider.

Session permissions, tool approvals, depth and concurrency limits still apply. On the DSH 0.3.0-rc.5 compatibility baseline, the host rejects commands that require approval while the session is idle.

**Accepted doesn't mean completed.** Open the child session to check progress or follow up. When the child finishes, DSH sends the result and completion notice to the original online parent, so the parent model's next request receives the child's result without changing the main model. The task title defaults to the first nonblank line of the task and may enter the main session context. Keep sensitive information out of it. If you disconnect, check the child before resubmitting. Delivery to an offline parent isn't guaranteed. See [commands and approvals](docs/DETAIL_EN.md#dispatching-from-a-main-session).

## Settings

Only the dedicated model and effort need **Save pair**. Speed choices, model switches and the third-party profile switch save on click. The CLI path saves on Enter or when focus leaves the field. The version at the top identifies the loaded plugin client, not DSH, the CLI or the backend.

- **Models:** Main and child sessions share the list. Disabling a model doesn't change existing selections. The next request using that model will fail. Re-enable it or pick another model in the session. Save another dedicated default before disabling the current one. You can't disable the last confirmed available model.
- **Fetch available models:** This reads the list without changing settings. Switches are unavailable if the list is incomplete or stale, there's no public route, or you lack permission. Wait for the list to load or fetch it again. The plugin checks again before saving. If the list changed, review your choice. If the browser offers a previous list, check it before clicking **Restore to …**. Nothing is restored automatically. See [model access and recovery](docs/DETAIL_EN.md#the-model-list).
- **codex executable:** A blank field uses `PATH`. That's different from inheriting a path. **Cancel edit** discards your draft. After **Restore base value** or **Try restoring inheritance**, check the note below the field. Matching the base path doesn't guarantee it will follow later changes. **Changing the path stops the running `codex app-server`.** Wait for tasks to finish first.
- **Third-party profile prompt injection:** Off by default. Turn it on to send recognized third-party prompts to Codex from the next turn. This may start a new thread.

## File access and data

Codex runs its own file and command tools in its sandbox. They don't go through DSH tool approvals or appear in the DSH tool log. The step summary isn't a full log. Content the model reads goes to the model provider with the conversation.

- `read-only`: no writes or network access.
- `workspace-write`: writes are allowed in the session directory, `/tmp` and the process's inherited `$TMPDIR`. No network access or extra configured writable directories.
- `danger-full-access`: Codex can read and write any file the process can access, including `~/.codex/auth.json`.

Each turn uses the session's current directory and policy, including when you switch worktrees. Changes don't affect operations already underway. Stopping a task or encountering an error won't undo changes. The plugin doesn't replay requests automatically. Check the workspace before retrying.

Models that support images receive images and text; ordinary files are sent only as references or notes. See [plugin details](docs/DETAIL_EN.md#sending-images) for delivery, failure and rebuild behavior.

Each session reuses its own Codex thread. After a restart, the plugin checks the thread before resuming it; if it can't verify it, it starts another from the current valid history. Don't write to the same thread from another client at the same time. When the plugin replaces a managed thread normally, it only moves the old thread to **DSH · 历史**. That is a group, not archive or deletion; threads are archived only for an archive you perform in DSH, as described above. Deleting a DSH session doesn't delete Codex records either. See [thread storage and grouping](docs/DETAIL_EN.md#where-these-threads-show-up-in-the-codex-app).

## Upgrade and rollback

Keep the verified old tgz and configuration before switching (`cordis.patch.yml`, custom routes and tool overrides, `codex-cli-delegation.json`, `codex-cli-speed.json`). The updater keeps old packages in a stable versioned directory and doesn't overwrite them; keep manual backups in a fixed location too. Let DSH install and roll back; don't edit the profile or lockfile by hand.

**Personal Desktop: stop DSH first.** Let tasks finish, close old pages and quit Desktop, then run `dsh plugin --profile desktop add "/absolute/path/another-version.tgz" --offline`, start again and check the version, routes, models, dedicated defaults and delegation allowlist. Don't mix old and new versions.

**The isolated DSH 0.3.0-rc.5 Web profile** (HMR enabled, no concurrent tasks or other old pages) was tested: use the page entry in [Install](#install) to choose another version's tgz absolute path, click **Install**, then **Enable now**; repeat with the old path to roll back. No manual uninstall or restart was needed, and existing settings were kept. This applies only to that isolated Web environment, not personal Desktop or other DSH versions. If the page refuses the package or asks for a restart, follow it. The stopped CLI uses `--profile web`.

**Rollback** keeps the old tgz and configuration and uses the old absolute path through the same path. For settings changes from earlier versions, see [plugin details](docs/DETAIL_EN.md#route-configuration-upgrade). Keep sessions, threads and the records that link them; check accepted tasks before resubmitting. After upgrading from 0.3.8, the first request in an existing OpenAI main session may start a new Codex thread and carry over the recoverable DSH conversation; existing child sessions can stay in use.

Old Owner pages can reconnect and still change the shared model list. Refreshing just one page isn't enough. Don't mix old and new clients. **This risk still blocks public release (33B / 8R-C2).**

## Build from source

Skip this section if you already have a package. You'll need Node.js and npm. After cloning, check out the version you want before running `npm ci`. The default branch may differ. DSH loads `lib/` directly, so build after a fresh checkout.

```bash
git clone https://github.com/MosCloud/dsh-provider-codexcli.git dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci --include=peer --no-audit --no-fund
npm run build
```

The lockfile uses the standard npm registry. To use npmmirror, substitute this command for the `npm ci` above before building. There's no need to edit the lockfile or your global configuration:

```bash
npm ci --include=peer --no-audit --no-fund --registry=https://registry.npmmirror.com
```

If an older lockfile still has mirror URLs in `resolved`, add `--replace-registry-host=registry.npmmirror.com` when using the default registry. After building, run `npm pack` and [install the resulting package](#install).

### Install the provider manually

Don't enable the bundle as well. This method doesn't install the `codex-agent` preset or dedicated tool, so you can't use `/codex-cli` or save dedicated defaults.

1. Replace both occurrences of `<profile>` with the actual profile name before running these commands from the project root after building:

   ```bash
   mkdir -p ~/.dsh/profiles/<profile>/node_modules
   ln -sfn "$PWD" ~/.dsh/profiles/<profile>/node_modules/dsh-provider-codexcli
   ```

2. Add this entry to `~/.dsh/profiles/<profile>/cordis.patch.yml`. Keep the ID `llm-codex-cli`: the settings panel uses it to find the configuration.

   ```yaml
   - insert:
       - id: llm-codex-cli
         name: dsh-provider-codexcli
         config:
           routeDefaultsVersion: 4
           routes:
             codex-cli:
               displayName: OpenAI (Codex CLI)
               mode: chat
               tools: false
               serviceTier: default
   ```

Restart DSH and check the registered provider and model list. To diagnose duplicate installations, check the actual providers, tools and presets, not just how often an ID occurs in the configuration.

## Development

Building and running offline checks don't require a Codex login. Some checks need `zstd` or `sqlite3`. Use `DSH_BIN` or `DSH_INSTALL_DIR` to locate the host for DSH checks. Native Windows and Linux hosts haven't been verified.

```bash
npm run verify -- --offline # offline layer only (no real DSH/CLI/model)
npm run verify -- --host    # offline + isolated host/fake-CLI layer (g0 --fake-path arm runs; real lifecycle/live and 9a live remain BLOCKED)
npm run verify -- --cli     # offline + real CLI non-inference checks (e0 currently BLOCKED)
npm run verify -- --help    # modes; --list lists responsibilities, both start zero children
npm run smoke             # starts a real codex child and reads its model catalogue (no model inference)
npm run upgrade:audit     # static candidate protocol audit (no repo writes, no model calls)
npm run upgrade:check     # static audit + real handshake; add -- --live for one isolated model turn (uses quota)
```

For offline checks only, run `npm run verify -- --offline`. Running `npm run verify` without a mode or with just `--quiet` exits with code 2. Some `--cli` checks remain blocked. `--live` and `--full` aren't available even with `--authorized-by` and `--budget-turns`. The `--cli`, `--live` and `--full` layers weren't run for this personal build. Desktop testing doesn't replace them.

The repository tracks `lib/`, which must match the source. A change in behavior needs a test that catches the old behavior. For Codex CLI upgrades, follow the `audit → review → promote` process. Before release, check the actual UI at different pixel densities and install the packaged build. Version checks require a match for DSH versions, local declarations and the reviewed distribution packages. Differences in installed runtime files are informational by default. For a byte-for-byte comparison, run `node scripts/check-versions.mjs --strict-runtime`.

- Usage and versions: [Plugin details](docs/DETAIL_EN.md) · [Changelog](docs/CHANGELOG.md)
- Maintenance: [Contributing](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/CONTRIBUTING.md) · [Architecture](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/ARCHITECTURE.md) · [Maintainer guide](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/MAINTAINER-GUIDE.md) · [Probe index](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/probe/README.md)
- Delivery: [Installation and UI checks](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/P2-7-MANUAL-WALK.md) · [Codex CLI upgrades](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/CODEX-UPGRADE.md) · [Fix log](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/FIX-LOG.md) · [Archive](https://github.com/MosCloud/dsh-provider-codexcli/tree/main/docs/archive)
- Project: [Roadmap](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/ROADMAP.md) · [Document index](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/README.md)
