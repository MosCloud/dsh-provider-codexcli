# Use OpenAI models in DSH

Chat through the Codex CLI on your computer, or keep your current model, such as DeepSeek, and delegate a task to an OpenAI child agent. An online OpenAI (Codex CLI) ordinary main session can also ask the main agent for a new DSH child task in natural language. The plugin uses your signed-in Codex account and quota. You don't need a separate API key.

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

### Ask for a new task in natural language (0.3.8)

In an online **OpenAI (Codex CLI)** ordinary main session, you can describe a task in natural language; the main model decides whether to start a DSH child task and which permitted model to use. For example:

```text
Ask HuoShan's DeepSeek V4.1 Flash to independently review this change and tell me whether it can be merged.
Ask Terra low to check whether the tests cover error paths.
Assess whether this change can be merged; if needed, ask another model to review it independently.
```

The main model interprets the request and chooses the target. Simple tasks may be answered directly. Natural language isn't a precise control surface: to explicitly control whether a task is started, and its provider, model or reasoning effort, use `/codex-cli` or `/delegate` below.

Delegation still follows DSH session permissions, tool approvals, depth and concurrency limits, and permitted models. The main model can only start new independent DSH child tasks and look up permitted models on demand; it can't call other DSH tools. OpenAI targets keep the dedicated defaults and Auto rule: naming only the model uses that model's own default effort. The target model and effort must be permitted and available; the plugin won't silently switch models or lower the effort.

The acceptance information the main model receives contains the task name, actual selection and unfinished state; it isn't completion. It is for the main model to keep working with and may not appear separately to the user. When the child gives feedback or settles, DSH delivers it automatically to the original online main conversation. To check progress or follow up, open the child session yourself. This version only starts new tasks and doesn't look up or add to an existing child agent; that is planned for 0.3.9.

### Dispatch with commands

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

Each accepted command creates a child and keeps your main model unchanged. **An acceptance receipt doesn't mean the task is complete.** Open the child to check progress or follow up. When it finishes, DSH returns the result to the original online parent for its next request. If you disconnect, check the child list before resubmitting. You may have missed the notice.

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
| `threadSection` | DSH | Codex group name. Leave empty to disable grouping. |

## Permissions and limits

**Codex can run commands and edit files in its own sandbox.** DSH tool approvals and tool logs don't cover these native Codex actions. Natural-language delegation is available only in online OpenAI (Codex CLI) ordinary main sessions: the main agent can start DSH child tasks and look up permitted models on demand, but can't call other DSH tools; child sessions, auxiliary requests and other main sessions can't call DSH delegation tools. Delegation itself still goes through DSH approvals and permission checks. Your conversation, images and content the model reads go to the model provider.

| Session policy | File and network access |
| --- | --- |
| `read-only` | Read files only. No network. |
| `workspace-write` | Write in the session directory, `/tmp` and the process's `$TMPDIR`. No network. |
| `danger-full-access` | Read and write any file the process can access, including credentials. |

Directory and permission changes apply to the next request. **Stopping a task or losing the reply won't undo completed actions.** Check your working directory and pending messages before retrying.

<a id="where-these-threads-show-up-in-the-codex-app"></a>

### History and follow-ups

After a restart, the plugin tries to resume the same Codex thread. If it can't verify the thread, or you edit or compact history, it may resend the current history. The next reply may take longer. Avoid continuing the same thread in two clients at once. The first request that gives an existing OpenAI main session natural-language delegation may start a new Codex thread and carry the conversation DSH can recover into it; that old thread's own runtime state may not carry over. Later turns keep using the new thread.

In the Codex app, saved threads usually appear under **DSH**. Replaced threads may move to **DSH · 历史**. Grouping doesn't archive a thread. Deleting a DSH session leaves its Codex records intact.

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

Version 0.3.8 is a personal evaluation build for one user switching versions with DSH stopped. Let tasks finish, close old pages and quit all DSH instances sharing the profile. Back up the plugin and configuration together. Don't mix versions.

Keep your settings when upgrading from 0.3.3 through 0.3.7. For earlier versions, check custom routes, disabled entries and tool overrides. Rename any custom route using the built-in ID. After restarting, check registration, enabled models and delegation defaults. To roll back, restore the old plugin and its matching settings together.
