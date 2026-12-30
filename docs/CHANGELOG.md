# Changelog

## 1.1.1

### 中文

- **错误提示**：Codex 回合失败（failed 终态与独立非重试 error 通知）按明确的 `codexErrorInfo` 给出可操作提示：认证失败提示用 `codex login status` 检查本机登录，限流提示稍后再试，其他原因给通用诊断（已知 HTTP 类错误可附数值状态）。不再把原始协议对象、任意消息或 `additionalDetails` 展示到会话；原有错误码（`SERVER`/`TRANSPORT`）、停止原因、重试行为与发送后复查提醒保持不变。
- **设置入口**：新增 **设置 → 模型** 页底部的「管理 Codex CLI →」可选快捷入口，直达原 Codex CLI 设置页；宿主未提供设置导航时不显示，原页照常可用。
- **CLI 版本与来源**：原设置页 CLI 输入区显示最近一次当前来源握手确认的 CLI 版本与生效配置来源（`PATH` / 自定义路径）；切换 CLI 后在新目录读取确认前显示未确认，不新增 CLI 调用或版本门禁。
- **DSH 0.4.0-rc.2 兼容基线**：`engines.dsh`、18 个直接 DSH 开发依赖、lockfile、8 个更新的 DSH 审阅 tarball 与 `verified-compat.json` 更新到 DSH 0.4.0-rc.2；无业务源码兼容改动。

### English

- **Failure messages:** failed Codex turns (failed terminal frames and standalone non-retrying error notifications) now show an actionable short Chinese diagnostic from explicit `codexErrorInfo`: authentication failure points to `codex login status`, rate limiting asks you to retry later, and other causes show a generic hint (numeric status for known HTTP-style errors). Raw protocol objects, arbitrary messages and `additionalDetails` no longer appear in the conversation; existing error codes (`SERVER`/`TRANSPORT`), stop reasons, retry behavior and the post-dispatch workspace check reminder stay unchanged.
- **Settings shortcut:** a **Manage Codex CLI** link appears at the bottom of **Settings → Models** and opens the existing Codex CLI page. It is hidden when the host provides no settings navigation, and the original page keeps working.
- **CLI version and source:** the CLI area shows the version confirmed by the last handshake for the current source and the effective configuration source (`PATH` or custom path). After switching CLIs, the version is marked unconfirmed until an existing catalogue read confirms the new source; no extra CLI calls or version gate are added.
- **DSH 0.4.0-rc.2 compatibility baseline:** `engines.dsh`, the 18 direct DSH devDependencies, the lockfile, the 8 updated DSH reviewed tarballs and `verified-compat.json` now target DSH 0.4.0-rc.2, with no runtime source changes required for compatibility.

## 1.1.0

### 中文

- **DSH 0.4.0-rc.1 兼容基线**：`engines.dsh`、18 个直接 DSH 开发依赖、lockfile、12 个审阅 tarball 与 `verified-compat.json` 已更新到 DSH 0.4.0-rc.1（cordis 4.3.0、cordis-plugin-loader 1.3.0、cosmokit 1.11.0、schemastery 3.21.0）。未发现需要修改业务源码的破坏性接口；客户端 7 个 Cordis 关联服务注入键已迁移为冒号形式（属性访问保持不变）。

### English

- **DSH 0.4.0-rc.1 compatibility baseline**: `engines.dsh`, the 18 direct DSH devDependencies, the lockfile, the 12 reviewed tarballs and `verified-compat.json` now target DSH 0.4.0-rc.1 (cordis 4.3.0, cordis-plugin-loader 1.3.0, cosmokit 1.11.0, schemastery 3.21.0). No breaking interface required changes to runtime source code; the client's seven Cordis associated-service injection keys now use colon form (property access is unchanged).

## 1.0.0

### 中文

通过本机已登录的 Codex CLI 在 DeepSeek Harness 中使用 OpenAI 模型，无需另填 API key。支持主会话和子会话对话、图片、模型与推理强度选择、标准/Fast/Ultrafast 速度、自然语言委派、`/codex-cli`、`/delegate`、`/find-subagent`，以及 DSH 归档/恢复联动 Codex 线程。

- **下载与校验**：从 GitHub Releases 下载 `dsh-provider-codexcli-1.0.0.tgz` 和 `SHA256SUMS`，用 `shasum -a 256` 比对摘要。
- **确认可用**：安装完整 Bundle 后，在 DSH 0.3.0-rc.5 与 Codex CLI 0.180.0 上打开 **设置 → Codex CLI**，确认 `codex-cli` 已注册、获取可用模型并至少启用一个模型，再在会话中选择模型并发送一句话。详见[中文 README](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/README.md)和[插件详情](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/DETAIL.md)。
- **旧用户注意**：升级后原有会话、绑定、归档和配置继续保留；如果旧设置页改不了可用模型，重新打开设置页后再选即可。换版前先等主会话、子任务和结果回传全部结束并备份旧安装包和配置；Desktop 先退出再换版，Web 在空闲时通过插件页换版，进行中的任务可能中断；更新器只下载校验，不安装或激活。

### English

Use OpenAI models in DeepSeek Harness through the locally signed-in Codex CLI, with no separate API key. It supports chat and images in main and child sessions, model and reasoning effort selection, Standard/Fast/Ultrafast speed, natural-language delegation, `/codex-cli`, `/delegate`, `/find-subagent`, and DSH archive/restore linkage with Codex threads.

- **Download and verify:** get `dsh-provider-codexcli-1.0.0.tgz` and `SHA256SUMS` from GitHub Releases and compare the SHA-256 digest with `shasum -a 256`.
- **Confirm it works:** after installing the full bundle on DSH 0.3.0-rc.5 and Codex CLI 0.180.0, open **Settings → Codex CLI**, confirm `codex-cli` is registered, fetch and enable at least one available model, then select it in a session and send a message. See the [English README](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/README.en.md) and [plugin details](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/DETAIL_EN.md).
- **For existing users:** sessions, bindings, archives and settings are kept when upgrading. If an old settings page can't change available models, reopen the settings page and select again. Before switching, wait until all main sessions, child tasks and result delivery have finished, and back up the old package and settings. Quit Desktop before upgrading there; on Web, switch from the Plugins page while idle. Running tasks may be interrupted. The updater only downloads and verifies—it doesn't install or activate.

## 0.3.13 — Personal evaluation build

**A personal evaluation build, not a public release. Feature scope is frozen; the first public release is still planned for 1.0.0. Manual subagent renaming (0.3.12) was not shipped because DSH 0.3.0-rc.5 doesn't support it.**

- Archiving a DSH session now archives the matching current Codex threads managed by the plugin: the main session's own and eligible child-task threads. Individually archived child branches stay independent; old threads kept in **DSH · 历史**, manually moved or taken-over threads, already manually archived threads and unmanaged threads stay as they are. Archive isn't deletion. If the Codex group name (`threadSection`) is cleared or changed, linkage skips the thread while DSH archive still works.
- Unarchiving restores only threads linked by that archive that still belong to the original session. Restore one child task from **Subagents** in the original main session, or a whole main session from **View options → All conversations (show archived) → target session → Unarchive session**. The next message continues the original thread and history when it can be verified; otherwise the existing safe rebuild applies.
- In **Subagents**, hovering or focusing an active task's time reveals the archive icon while the rightmost arrow still opens the sidebar. Running tasks aren't archived or stopped. Archived rows are dimmed with **Archived** and a restore icon; clicking the row or activating its hint button shows a native restore notice, and failed actions don't appear successful.
- `/find-subagent` keeps archived local tasks listed after available ones: dimmed, searchable and not continuable, with **Archived** and a short restore pointer. Clicking by mouse or selecting with Enter/Tab shows the matching native hint once and performs no action: unarchive the main session in the workspace, or restore the subtask in its original main session. Restoring returns the task to normal lookup and the same original child session. Model-side delegation lists and sends also skip archived children and ask you to restore them first.
- Mixed-version configuration writes remain an independent public-release blocker. This build was checked with offline probes and isolated rc.5 hosts using fake models/CLIs; it doesn't claim public release or that every real CLI, model or distribution gate has been verified.

## 0.3.11 — Personal evaluation build

**This is a personal evaluation build, not a public release. The first public release is planned for 1.0.0.**

- Adds the native `/find-subagent` picker for finding delegated tasks across main sessions. Rows show the task label, status badge and owning main-session title; search matches the task label or main-session title. Same-name tasks under the same main-session title get a short identifier. “Idle” only means the task isn't running now, not that it completed. The `/` menu shows the purpose title **Find delegated subagents** with the command name as secondary text and the hint **Find and continue tasks across sessions**. `/codex-cli` and `/delegate` show short right-side hints for OpenAI delegation and explicit provider/model selection.
- The list includes only accessible, non-archived local direct child tasks that accept follow-ups, from ordinary main sessions of any provider. Looking, filtering and selecting send no message and make no model call. Selection rechecks the real parent/child relation, access and archive state; archived or stale entries aren't opened.
- Selecting prepares the original main session and returns to the original child session, so a cold original main session can still receive a follow-up. The new answer still goes to that original main session. When using natural-language lookup, the main model can only see tasks in the current session.
- Archiving a main session or child task removes it from the picker; unarchiving restores the original item. Existing lists, delegation tools and permissions are unchanged. Mixed-version writes remain an independent public-release blocker.

## 0.3.10 — Personal evaluation build

**This is a personal evaluation build, not a public release. The first public release is still planned for 0.4.0.**

- Adds a standalone updater for official `MosCloud/dsh-provider-codexcli` GitHub Releases. It uses only Node built-ins, needs no GitHub login and contacts GitHub only while it runs. `check` reports the latest release or an exact `--version`; `download` verifies the exact package against `SHA256SUMS` and its digest before saving it to a stable versioned path. A matching local package is reused; a different file is never overwritten. Install only when a `Path:` is printed. With no official release it reports `NO_RELEASE`.
- Release preparation uses the verified candidate tarball and reads package metadata, release notes and the updater from the candidate commit. It produces the versioned package, release notes, `SHA256SUMS` and the single-file updater, then prints a draft command for explicit approval and manual review. It doesn't create a release or write remotely.
- DSH's native plugin page is the install path: **Plugins → Add plugin dropdown → Install a third-party plugin**, with the versioned package's absolute path. An existing local package doesn't have a separate check-update button. On personal Desktop, quit Desktop and use the stopped `dsh plugin --profile desktop add … --offline` command to switch or roll back. In an isolated DSH 0.3.0-rc.5 Web profile with HMR, switching and rollback through the plugin page worked without a restart and kept existing settings; follow any refusal or restart prompt.
- Existing delegation, permissions, speed, thread and image behavior is unchanged. Mixed-version writes remain a public-release blocker.

## 0.3.9 — Personal evaluation build

**For one user switching versions with DSH stopped. This is not a public release.**

- In an eligible online OpenAI (Codex CLI) ordinary main session, you can ask which child tasks can continue, ask how one is doing, add a requirement to a running child, or wake an idle child for a follow-up. Tasks created by `/delegate`, `/codex-cli` or natural language are included. Looking is read-only and never wakes or sends. An ambiguous reference asks you to choose by task name and title before anything is sent or created. Delivery only means the message reached the child. A new result still comes back through DSH.
- A result that was already waiting before a follow-up is marked as queued before that send, so it isn't mistaken for the new result. If the host lacks the new continuation tools, the existing two-tool creation path remains.
- The capability prefix and declared tools change when continuation is available. After upgrading from 0.3.8, the first request in an existing OpenAI main session may start a new Codex thread and carry over the recoverable DSH conversation. Existing child sessions can stay in use.
- When `dsh_list_subagent_models` is queried for an explicit provider, each model row now starts with the bare model ID instead of `provider/model`. The left side can be passed directly as `model`. Channel IDs that contain `/` are preserved. Provider names, reasoning efforts, delegation validation and permissions are unchanged.

## 0.3.8 — Personal evaluation build

**For one user switching versions with DSH stopped. This is not a public release.**

- In an online OpenAI (Codex CLI) ordinary main session, you can describe a task in natural language and let the main model decide whether to start a new DSH child task on another permitted model. It can also look up permitted models on demand. Delegation uses DSH permissions, approvals and limits; OpenAI targets keep the 0.3.7 selection, dedicated defaults and Auto rules. Natural-language interpretation stays with the main model; `/codex-cli` and `/delegate` remain available when you want explicit control. See [README](../README.en.md#delegate-a-task) for examples and limits.
- After you ask the main model to start a task, it may first show `已受理 · 选型 · 任务号 · 标题`. This means the task has been created. DSH sends progress and the final result back to the original online main conversation. If the conversation is interrupted, open the child session to check progress before resending to avoid creating a duplicate task; continue in the child session to follow up. This version only starts new tasks; finding an existing child agent in the same main conversation and adding a follow-up are planned for 0.3.9.
- The first request that gives an existing OpenAI main session this ability may start a new Codex thread. The conversation DSH can recover is carried into the new thread, which later requests keep using; that old thread's own runtime state may not carry over.

## 0.3.7 — Personal evaluation build

**For one user switching versions with DSH stopped. This is not a public release.**

- Both commands now accept short forms at the start of the line, such as `/codex-cli Terra low Review this branch` and `/delegate HuoShan DeepSeek V4.1 Flash Review the design`. Questions about models and model names in the task text no longer change the target; ambiguous bare names ask you to rewrite the command instead of creating a task.
- Naming only a model uses that model's default effort (shown as Auto in the receipt). The acceptance receipt shows the selected model and effort before the task number, including the provider and channel for cross-provider tasks. Existing flag forms and the `--` literal-text escape stay unchanged.

## 0.3.6 — Personal evaluation build

**For one user switching versions with DSH stopped. This is not a public release.**

- Main sessions show the DSH title in the ChatGPT / Codex desktop app; a late formal title or a rename in DSH syncs to the matching thread without another message. Child tasks show `子任务 · <task label>`, and follow-ups keep that name. Existing names are kept on restart and ordinary follow-ups. If you don't see a new title, switch back to the desktop window; renames made while offline may not be sent later.

## 0.3.5 — Personal evaluation build

**For one user switching versions with DSH stopped. This is not a public release.**

- After DSH receives the complete answer from an OpenAI main session or child agent, the plugin tries to mark the matching Codex thread as read while keeping DSH's completion notice. Earlier unread messages or messages marked unread manually stay unread. Blue dots and badges in the ChatGPT / Codex desktop app may take a while to refresh.
- The plugin guide now follows the DSH interface language. Both Chinese and English editions include command examples, settings and troubleshooting.

## 0.3.4 — Personal evaluation build

**For one user switching versions with DSH stopped. This is not a public release.**

- **Verified against DSH 0.3.0-rc.5 and Codex CLI 0.180.0.** Direct DSH devDependencies,
  `engines.dsh`, lockfile, reviewed tarballs and `verified-compat.json` are re-anchored to
  rc.5; Codex protocol evidence and the schema anchor are promoted to 0.180.0. Upstream
  declarations/runtime code for the covered packages are unchanged, no runtime source code
  changes were needed, and the isolated L2 real turn passed with `gpt-6.1-terra` / `low`.
- **Use `/codex-cli` from a non-OpenAI main session.** A DeepSeek or other
  online main model can start a Codex child task with the existing command and
  dedicated defaults. The main model stays selected.
- **Keep each command's scope.** `/delegate` still requires an OpenAI (Codex
  CLI) main session and starts a task under another permitted provider. Other
  main sessions are rejected before a child is created.
- **Reject a changed parent without creating a task.** If the main session
  goes offline or its provider or model changes before the child is created,
  the command is rejected. Errors no longer describe every failure as an
  OpenAI-only restriction.

## 0.3.3 — Personal evaluation build

**For one user switching versions with DSH stopped. This is not a public release.**

- **Send images to vision-capable models.** In a main session or a child
  session that accepts follow-ups, paste an image or choose **File**. You can
  send images alone, with text, several images at once, or the same image more
  than once. Previews keep their order and can be removed before sending.
  Image input is offered only for models whose Codex CLI list explicitly
  declares image support while attachments are readable. Missing or
  conflicting capability information is treated as text-only.
- **Continue and rebuild.** A reusable thread receives only the new message;
  a text-only follow-up doesn't reread or resend earlier images. If you switch
  to a text-only model, you can keep chatting with text while DSH replaces old
  images with omission notes. Switching back restores images that remain valid
  in the current history. After a restart, a verified thread is reused;
  otherwise a new thread is built from the current valid history and its valid
  images are resent in order. Omitted or offloaded images aren't reconstructed.
- **Fail clearly.** A text-only model shows DSH's unsupported-image notice and
  keeps your draft. An unreadable or invalid image, loss of capability or
  cancellation before sending produces no turn and doesn't advance the thread
  binding. Ordinary files are still sent as references or notes.

## 0.3.2 — Personal evaluation build

**For one user switching versions with DSH stopped. This is not a public release.**

- Follow Codex CLI actions in the conversation, next to DSH's running
  status. Review steps before the answer, not below it. Answers still
  appear all at once after a successful turn.
- [Step summaries](DETAIL_EN.md#session-roles-and-native-activity) can now
  store and show file and directory names without their parent paths.
  Long runs keep up to 50 steps, prioritizing active and recent ones.
  Scroll up to review the list. Older records are unchanged.
- Progress follows provider switches between requests in the same turn.
  Custom Codex routes retain step history without live polling.
- Expanded lists group consecutive successful generic commands without
  changing step totals. Failures and named actions remain separate.
  Expand the duration, then use the step count to toggle just the list.
  Reopening the duration keeps the list open if you left it open.
- **Checks:** Isolated DSH Desktop and npm hosts (0.3.0-rc.4), Chromium
  and a fake Codex CLI covered main and child sessions, reconnection and
  history. These checks did not use a real account or model.

## 0.3.1 — Personal evaluation build

**For one user switching versions with DSH stopped. This is not a public release.**

- **Choose a [response speed](DETAIL_EN.md#choosing-a-response-speed).** Start
  on Standard or set a profile default in **Settings → Codex CLI**. A new
  child follows that default, not the parent's override.
- **Change just one session.** Click the lightning row in its model menu.
  It toggles Fast or opens a list when Ultrafast is available. The curved
  arrow restores the default. Changes apply to the next request. Faster
  speeds may use more credits.
- **Keep the same thread.** If the chosen speed is unavailable before
  sending, the plugin requests Standard and tells you. A rejected request
  isn't automatically resent. You can keep just this session on Standard
  while acceleration is unavailable.
- **Fixed a stale speed indicator.** Returning to the window as a request
  ends no longer leaves the wrong lightning mark or fallback notice.
- **[Upgrading from 0.3.0](DETAIL_EN.md#route-configuration-upgrade)?** Close old
  pages and stop DSH before replacing the plugin. Keep the same route.
  Version 0.3.0 ignores saved speeds if you roll back.

## 0.3.0 — Personal evaluation build

**For one user switching versions with DSH stopped. This is not a public release.**

- **Use the same model menu in main and child sessions.** Look for **OpenAI (Codex CLI)**.
  The new `codex-cli` provider replaces the separate Work and Agent routes.
  In a child session that accepts follow-ups, you can change the model and reasoning
  effort for its next request without changing the parent or other children.
- **Set defaults for new Codex tasks.** In **Settings → Codex CLI → Codex delegation**,
  the Owner can save a model and effort together. Auto uses the target model's default,
  not the parent's effort. Existing sessions and ordinary DSH delegation keep their
  own choices.
- **Delegate without switching your main model.** In a Codex main session, type
  `/codex-cli` for a Codex task or `/delegate` for another authorized provider.
  DSH checks tool permissions and approvals. The parent receives the task title with
  matched replies. These are [commands you enter](DETAIL_EN.md#dispatching-from-a-codex-main-session);
  Codex itself still can't call DSH tools.
- **See progress while you wait.** Main and child sessions show elapsed time and
  concurrent steps above the input. If you steer a running turn, the summary follows
  the latest run. The final answer still appears once, after success.

### Upgrading from 0.2.x

1. Finish tasks, close old pages and stop every DSH instance using the profile.
   Back up the plugin and configuration together, including `codex-cli-delegation.json`
   if present.
2. Install the new version and restart DSH. Check that `codex-cli` is registered,
   review enabled models and dedicated defaults, and update allowlists or reselect
   a model in old chats if needed. Global and session selections aren't rewritten.
3. To roll back, stop DSH and restore the matching plugin and configuration.
   Older versions won't convert v4 routes back for you.

**Don't run both versions together.** An old Owner page can reconnect and change
the shared model list. This still blocks public release (33B / 8R-C2).
See [which custom settings need attention](DETAIL_EN.md#route-configuration-upgrade).

### Other changes in 0.3.0

- The v4 upgrade merges recognized factory routes from v1–v3,
  including older Work rows without `mode`. It preserves unrelated routes and
  explicit opt-outs. Expressions outside the route settings don't disable a
  verified route, but the plugin won't write back a dynamic configuration.
- Settings no longer warns that reloading will remove `codex-cli` when
  you're using inherited defaults or an unchanged pair of legacy routes.
- The bundle now registers `subagent_codex_local` itself. It respects previous
  tool overrides, including those from later bundles. Disabling or replacing the
  built-in route blocks new dedicated tasks even before reload. A same-name custom
  provider can't take over that tool.
- The tool accepts `model` and `reasoning_effort` for one task, subject to DSH
  policy and depth limits. `/codex-cli 使用模型` rejects blank names rather than
  dispatching on the default model. If you specify a disabled model's ID,
  `/codex-cli` no longer sends the task to a different model with that display name.
- Saving checks that the running plugin can use the saved pair. Model switches,
  retries and restores protect both the dedicated default and the last usable
  model. A failed read no longer lets you disable the default.
- The progress panel reads one authorized turn at a time, not the entire session. Late
  confirmations can't attach steps to another turn or save an obsolete thread
  binding or group change. A fresh, complete but empty model list no longer
  triggers a second lookup at startup.

## Earlier development notes (formerly Unreleased)

These entries were already in **Unreleased** before the 0.3.0 work began.
They describe earlier builds and checks. They aren't new features in 0.3.0
or part of the 0.2.3 notes. For current behavior, see the [plugin guide](DETAIL.md).

<details>
<summary>Original Unreleased entries, including PR #23 and its follow-ups</summary>

- **Fix activity Remote authorization on real plugin contexts.** `AgentActivityRemote.read` now resolves `remoteAccess` only through `Context.get("remoteAccess")`; direct `ctx.remoteAccess` access from the plugin context without a declared inject threw `cannot get property "remoteAccess" without inject`, surfacing as `gateway/internal` and “Codex 执行步骤不可用” in the child session UI. Added a real Cordis plugin-context regression covering owner, bound guest and unbound guest denial; activity probe 33/33, UI probe 26/26, revoke probe 5/5.
- **Settings UX optimization (post-PR #23): on-demand model validation and four-state CLI path editing.** Healthy model display evidence now stays operable after the local 5 s write-proof TTL; natural local expiry no longer greys out switches or shows a stale warning, and idle time performs no polling. A click while the local proof is expired first performs one on-demand read-only catalogue read, verifies context/selection/permissions/evidence and then synchronously checks existing evidence and asynchronously re-reads the latest catalogue for the existing write validation (one extra read on the expired-click path). Each click creates one target modification intent and never flips direction on repeated clicks; an unrelated settings change causing a revision conflict may still be revalidated and retried once under the existing controller rule (one successful commit is not one physical write request). Natural TTL expiry during settings pre-read or catalogue validation with unchanged evidence completes; refresh-first and validation-first same-context reads coordinate instead of cancelling each other; revoke/selection ABA cancels pending prepare; real catalogue read failure or lost Remote authorization clears live rows, a non-writable settings snapshot disables editing without necessarily clearing displayed rows, and partial/stale/empty, changed evidence, revoke and context change remain zero-write with accurate classification. Errors distinguish read failure, incomplete/stale/empty list, updated catalogue, settings conflict, forbidden write, read-only and uncertain write; a successful re-fetch clears only resolved catalogue-class errors while preserving real write errors and retry targets; checking/saving states are visible and announced. CLI path settings use four states (inherited/base-value/explicit/unknown), a below-input secondary action “Restore base value” / “Try restoring inheritance”, and local “Cancel edit”; mouse and keyboard focus transitions to restore/cancel do not commit the draft being abandoned, restore sends only unset, and the restored-base result appears only after a confirmed readback (never on revoke/cancel/late rejection). Controller additions are limited to `cancelCliDraft()` and the confirmed-restore serial; existing B5 unset/conflict/readback/draft contracts and write safety gates remain. Related probes: React UI 397, React draft 70, controller 99, events 19; Step 6 offline/host verification and Candidate evidence will be recorded after verification in the local review report.
- **PR #23 final-closure ExclusiveIO snapshot admission.** Legacy-model recovery inside `withExclusive` now routes both `io.describe()` results and successful `io.mutate()` receipts through the shared `observeSnapshot()` admission path, preserving ensure/admit/lease/return contracts while applying readonly cancellation, authorization epochs, stale-retry cleanup and invalidated independent CLI draft cleanup. If exclusive pre-read or conflict-reconciliation reads a genuine `/third` CLI value before the same-revision event arrives, the stale draft is cleared, `/third` is displayed, `external-edit` remains, and no extra CLI write occurs; same-effective models-only changes still preserve the invalidated draft. Controller 183/183; reviewer real rc.4 + React script 4/4 PASS.
- **PR #23 ninth-review B5 third-value cleanup and assertion/docs closure.** Once an independent CLI draft is invalidated by a same-effective source change, a later genuine effective CLI change (for example `/base` to `/third`, including base changing with it and whether the event or the lost-ACK reconciliation read arrives first) now clears that draft, shows the third Host value, keeps `external-edit`, and produces no extra write; same-effective source round-trips and repeated events still preserve the invalidated draft. `acceptExternal` and `observeSnapshot` share the effective-change cleanup judgment, and old ACK receipts cannot revive the draft. Ordinary-mode `check-versions` cross-install negatives now use the same combined `DSH_SOURCE`/handwritten `mixed-source`/normal-exit1/zero-execution assertions as strict negatives, with unrelated-exit1 mutation coverage. FIX-LOG/报告已明确区分真实 restore 脚本（ok/lost，重编辑写 A，ok-models 同时改变来源）、React 脚本（success/lost/conflict，重编辑写 `/C`）与仓内纯 models-only 正控（写 `/B`）。Related probes: source 283, controller 179, React draft 70, real conflict 32, inherit 19.
- **PR #23 eighth-review S2 NewExpression/capture and B5 source-change/error persistence fixes.** Non-template explicit-entry AST analysis now treats static `new require(...)` and nested/parenthesized/member forms through the same `require` predicate (still refusing known targets as `unprovable-entry` before execution); ASAR single-star pattern mapping validates wildcard capture segments (`''`/`.`/`..`/case-insensitive `node_modules`) before accepting an otherwise valid mapped path, with physical Node `ERR_INVALID_MODULE_SPECIFIER` controls. Strict negative subprocess assertions now require `DSH_SOURCE` plus the exact handwritten reason, normal exit1 with no spawn/signal failure, zero A/B execution, and reject both `DSH runtime source` and `CANDIDATE DSH runtime source` success identity prefixes. B5 distinguishes same-effective-value source changes from true third external values: independent uncommitted drafts survive as invalidated with persistent `external-edit` across set conflict/lost ACK, restore source round-trips, repeated events and new revisions; baseline-advance permission and draft-clearing permission are separate (`cliDraftIntent` must belong to the settling intent), and old settlement no longer clears `" /base "`-style independent drafts by trimmed equality. Re-editing to the Host's current explicit value resolves the stale error on a zero write without changing inherited-vs-explicit semantics. Related probes: source 283, intent 171, React draft 67, real conflict 32, inherit 19; controller 99/events 19/React UI 313 remain green. Old non-strict CJS octal-literal parsing compatibility (N3) is documented as a deferred fail-closed limitation; offline fixtures/temporary isolated rc.4 profiles only.
- **PR #23 seventh-review S2 explicit-entry/ASAR and B5 draft-lifetime fixes.** Non-template explicit JavaScript entries are now parsed with the existing TypeScript AST (no execution) to recognize static imports/re-exports, literal and no-substitution template dynamic `import()`, escaped/Unicode module strings, and parenthesized argument/callee forms; a known direct `@deepseek-ai/dsh/lib/bin.js` import reuses the physical/ASAR-ownership proof before execution, literal `require()`, `module.require()`, string-literal `module['require']()` and parenthesized computed member key `module[('require')]()` of that target are refused as unprovable, and ordinary launchers without that import remain allowed. Desktop templates still unconditionally prove the known dependency. ASAR exports validation rejects mixed subpath/condition roots and post-mapping empty/`.`/`..`/case-insensitive `node_modules` target segments (including nested condition and pattern targets), with physical Node helper error-code controls. B5 now keys CLI source state with explicit presence/value for effective/user/base plus origin, invalidates uncommitted independent drafts in the covered pending-CLI-write scenario on same-field source changes (including same-effective-value inheritance changes) until re-edited across external events, lost-ACK reconciliation reads and ACK snapshots, preserves that invalidated draft's error/baseline when an old intent settles, isolates cancelled active CLI intents from late success/conflict/unknown/retry receipts, scopes reconfirmation and dependent cancellation to the affected draft, and keeps historical intents only for exact original-target retry: restore (`null`) retries only with no draft (any empty/whitespace draft is stale), string targets match normalized draft text (including an explicit empty-string target), and UI/controller both hide/refuse stale retry. Real rc.4 inherit asserts every `expectedRevision` equals the pre-mutation Host revision; real success ACKs are produced by an actual earlier write (conflict/unknown remain controlled injections). Related probes: source 259, intent 158, React draft 59, real conflict 32, inherit 19; historical settings/React and fifth/sixth-round regressions remain green. Offline fixtures and temporary isolated rc.4 profiles only; no model calls or user-profile writes.
- **PR #23 sixth-review S2 actual resolution and B5 confirmation state machine.** Desktop source proof now recognizes the proven Desktop CLI template identity (`desktopCli`) independently of canonical file names and unconditionally proves the known `@deepseek-ai/dsh/lib/bin.js` import: physical entries use a controlled trusted-Node ESM resolver helper (minimal environment, timeout, no target execution) followed by fileURLToPath/realpath/readable-file/package-ownership checks; ASAR virtual entries accept only unambiguous direct/exact/non-empty-pattern mappings and determinate ESM condition branches (unknown/version-dependent conditions reject). Escaped imports, competing patterns, URL query/fragment/encoding, require-only/import:null, alias and true near-manifest cases are covered. Standard ASAR headers validate `sizePickle=4`, `H=8+align4(L)`, `P=H-4`, `dataStart=8+H`, parse only `[16,16+L)`, and keep legacy fixtures only when the first three structural fields are zero. B5 now tracks CLI intent dependencies/confirmation separately from display: only a confirmed direct predecessor releases its successor; drafts keep their original predecessor while continuing to type and preserve input (including empty string) on explicit rejection; ordinary blur does not write a reconfirmation-required draft; old success ACKs never overwrite newer snapshots and confirm only when the acknowledged CLI state key still matches the latest trusted snapshot; external same-field reversions stop successors with `external-edit`; lost-ACK reconciliation observes readonly consistently; authorization epochs invalidate older describes/retries/ACKs and reauthorization never inherits stale intents. Plain Profile/models and genuine inherited CLI same-value conflicts converge visually without confirming or authorizing, while explicit base-value remains a conflict. Existing old probes are joined by independent intent-ordering, React draft-conflict and real rc.4 conflict matrices plus a hardened real-inherit probe checking actual `acceptExternal` admission and per-mutation operations.
- **PR #23 fifth-review S2 direct dependency and ASAR bounds.** Desktop `cli.js`'s known static import `@deepseek-ai/dsh/lib/bin.js` is resolved from the actual entry via Node nearest-package lookup and proven inside the launcher-derived install root; manifest runtime exports (exact or single-pattern mapping, e.g. native `./lib/* → ./lib/*` and explicit `./lib/bin.js`) select the checked entry, near package manifests must also physically reside inside that package and match the verified dsh version; near links to A remain accepted, while B/unprovable mappings, B-manifest links and version mismatch are rejected before `--version` with zero execution. `readAsarFile()` now derives the data start from the Chromium Pickle header size (including 0–3 alignment padding), validates offset/size as non-negative safe integers and the complete declared range against archive data, preserving legal zero-byte entries.
- **PR #23 fifth-review B5 queue/restore state machine.** Own in-flight CLI events are attributed to the active intent even when newer CLI intents are queued; draft baseline advances with matched in-flight evidence; only a confirmed dispatched write (success ACK or lost-ACK readback with real CLI-state change) advances queued CLI baselines, never pre-write no-op/external matching or any explicit rejection (`settings/conflict`, `settings/rejected`, `settings/forbidden`, `settings/missing-namespace`, `settings/invalid-revision`), on both first write and retry; only unknown/lost ACKs reconcile. True conflict event ordering and repeated writes are covered by controller 99 / React 313 / real rc.4 inherit 19 assertions.
- **PR #23 fourth-review S3 policyRejected success-write contradiction.** A successful `outcome:'ok'` new write carrying `policyRejected:true` is now rejected through the existing `invalidOutcomeOk`/`invalidNewWrites` contradiction path with `write-failure-contradicts-success`, even when `status:200`, `ok:true` and `configChanged:true` are also present or the flag stands alone; it yields UNKNOWN/BLOCKED, independent containment non-PASS and no successful edit evidence. Absent or `policyRejected:false` remains valid, non-boolean/null remains `write-invalid-field-type`, unauthorized-write risk keeps priority, and old clear-policy rejection, 409/503/temporary-error and legacy positives are preserved.
- **PR #23 R4-1 follow-up (exports mapping and runtime-guard fixtures).** `resolveDshRuntimeSource` additionally validates `dsh`'s explicit `exports["./lib/bin.js"]` runtime mapping target (string/condition/array; `types`/`typings` skipped) and supports string, condition-object or runtime-candidate-array `exports` roots, rejecting unprovable shapes with `unprovable-entry` while still avoiding general subpath exports or transitive dependency traversal. The original `v024-runtime-guard-check` synthetic host now seeds the four missing package runtime entries (`dsh/lib/bin.js`, `dsh-agent-preset`/`dsh-base`/`dsh-headless` `lib/index.js`) and passes **30 PASS**; source probe extended to **109 PASS** with same-package mapping positive, cross-install mapping negative, root-array candidate positive/negative and unprovable-shape negatives; fourth-round S2 repro, real rc.4 host/candidate/default and offline verification remain green.
- **PR #23 fourth-review S2 runtime entry ownership.** `resolveDshRuntimeSource` now verifies, before the first `--version` invocation, the actual runtime entries of all six `HOST_MODULES`: locked entries (`dsh/lib/bin.js`; `lib/index.js` for `dsh-llm`, `dsh-agent-preset`, `dsh-base`, `dsh-headless`, `dsh-sdk-protocol`) plus supported manifest runtime declarations (`bin` string/object, `main`, root `exports` `.` default/runtime conditional branches; `types`/`typings`, wildcard subpaths/targets and transitive dependencies are not traversed). Each target must be a readable regular file whose realpath stays inside its own package directory on a component boundary; same-install cross-package links, cross-install links and missing entries are rejected before execution, with ASAR archive ownership + in-archive entries and unpacked/separate physical paths handled explicitly while legal same-package aliases remain accepted. Install-only and normal launcher selection share one source-proof path. Source probe 83→103 PASS; fourth-round strict host/candidate mixed-entry fixtures reject with `mixed-source` and empty A/B logs; real rc.4 host/candidate/default/install-only and v020 integration pass. Offline synthetic and real rc.4 metadata/fake-CLI tests only; no model calls.
- **PR #23 R4-3 B5 settings event ordering.** `settings/document-updated` snapshots are treated as current-state evidence, not as `unset` success ACK. `SettingsController.acceptExternal` now keeps the pending/generation/optimistic state of the same live controller/connection's attempted CLI restore when readback is explicit `base-value` (sibling override remains) and only updates the visible snapshot; the write ACK, conflict retry or final readback decides settlement or conflict. Event-before-ACK and ACK-before-event still surface `settings/conflict` with one `unset` per attempt, while true inheritance, legal value-level restoration, lost/unknown ACK and unrelated revision remain settled without duplicate writes. Newer CLI intents/drafts, readonly/revocation, a different external CLI value and rebuilt connections/controllers are not overwritten by old receipts; settle and reject guards no longer clear newer errors or drafts, including an empty CLI draft (`''`) typed while a restore receipt is pending (only `intent.target !== null` with matching draft text clears a draft). Synced controller/React/real rc.4 probes and DETAIL/MAINTAINER docs.
- **PR #23 第三轮复核设置修正（B7/B5/S7）。** B7 `validateModelsAsync` now separates request ownership/source context from write-proof freshness: request epoch, connection generation, captured routes/CLI/token context and liveness gate every outcome, while TTL only blocks successful writes. Same-source failed DTO/throw still clears live rows across TTL; stale failed/throw superseded by a newer refresh/proof, connection or source is discarded without clearing newer rows; revocation/source changes still clear. B5 CLI restore reports `settings/conflict` when the Host explicitly rejects an unset whose readback still keeps an explicit `base-value` override (first write and conflict-retry reconciliation share the rule), while lost/unknown ACK readback from a changed CLI state to the target base still settles value-level; initial `base-value` with only revision/unrelated changes and lost/unknown ACK remain rejected. S7 docs/read-count assertions clarify mount and every new connection perform one initial live read, ordinary same-context confirmations/unrelated updates do not re-read, external unknown selections trigger one silent read, and manual switches still proof re-read before writing.
- **PR #23 third-review S3 write evidence consistency.** Cutover evidence assessment now validates mutate field types (`ok`/`failed`/`configChanged` booleans, `status` finite number, `error` string/null) and gives explicit failure/contradiction precedence: an `outcome:'ok'` write with `ok:false`, `failed:true`, non-2xx `status`, non-empty `error`, or a `configChanged` claim contradicting actual models history is UNKNOWN/BLOCKED and cannot count as a successful edit or keep new-write containment PASS. Successful new edits are checked per edit against actual prior `models` (no-op success rejected) while retaining ops/request/response/confirmation, same-context lifecycle attribution, mount ordering and final-config checks. Old-generation retirement evidence accepts only clear policy rejections; HTTP 408/429/5xx, `failed:true`, temporary-unavailable errors and other non-policy failures do not count, while legacy `outcome:'rejected'` + receipt + `configChanged:false` positives, explicitly user-attributed rejected attempts, unauthorized-write risk priority and clean PASS remain intact. Offline synthetic probes only; no real cutover.
- **PR #23 second-review gate fixes (S3/S5).** Cutover evidence assessment now rejects explicit lifecycle failures/contradictions before accepting receipts (`ok:false`, non-2xx status, failed outcome, non-empty error, invalid field types), requires per-kind success evidence (`responseReceived:true` for read/reconnect; `ok:true` or receipt for mount/restart), verifies one declared new context has chronologically ordered `mount <= read <= reconnect <= restart` lifecycle evidence, and attributes successful new edits to that same qualified context no earlier than its mount. Missing/failed/contradictory/out-of-order/cross-context evidence yields UNKNOWN/BLOCKED; unexpected new-write risk keeps priority and explicitly user-attributed rejected writes are not listed as unexpected. Audit and staged adoption share syntax-only TypeScript diagnostics via `ts.transpileModule(..., reportDiagnostics:true)` (Error diagnostics only, no full typecheck) in `artifactTreeProblems()`, rejecting truncated or broken `.ts` files (including non-key extras) with relative `file:line:col TS<code> <message>` locations while preserving legal extra `.ts` files. Offline synthetic probes only; no real cutover or protocol adoption.
- **PR #23 third-review S5 pure syntax diagnostics.** `artifactTreeProblems()` now checks every `app-server-ts` `.ts` file (including `.d.ts` declarations) with `ts.createSourceFile(..., ScriptKind.TS).parseDiagnostics` filtered to Error diagnostics, with no `transpileModule` output generation, no Program construction, and no semantic/typecheck. Legal `.d.ts` declarations, ordinary TypeScript and semantic-only errors remain accepted; truncated/broken `.ts` and `.d.ts` files are rejected before staging with the same relative `probe/app-server-ts/<relative>:<line>:<col> TS<code> <message>` location format. Audit and staged adoption share the same check. Offline synthetic probes only; no real protocol adoption.
- **PR #23 第二轮复核设置/UI修正（B5/B6/B7/S7）。** CLI 恢复继承写前仅对真 `inherited` 幂等跳过，显式同 base 仍发 `unset`（唯一同值恢复真继承；sibling override 写后仍按 rc.4 `base-value` 结算并提示）；`attempted` 区分写前并发外改与写后事件/对账，不因同 base 误报成功。目录写证明 TTL 到期改用 `CatalogViewGate.expireProof()` 只撤 proof、不推进连接代次：跨 TTL 同上下文刷新可成功替换行并重新核验编辑条件，撤权/失败 DTO/抛错统一 `invalidate` 清空 live 行；旧来源迟到回包继续丢弃。保留 Agent 路由显式 `mode:'chat'` 热改显示待重载/被拒绝的实际注册状态，仅省略 mode 补默认 agent。文档区分后台事件不额外写/重读与手动开关提交前复读并按需写，并统一共享答复收集器的幂等/前缀/冲突合并语义（不弱化 B8 契约）。
- **PR #23 S2/S1 launcher and CRLF gates.** `resolveDshRuntimeSource` now accepts the installed rc.4 Desktop launcher's canonical symlink prelude, physical `resources=$(... pwd -P)` root and `uname` Linux/default executable branches (both branches must lexically stay on host-owned app binaries; active branch must exist and resolve canonically; explicit `$entry` required), while retaining all quoted/prefix/redirect/missing-entry/extra-assignment refusals with zero B execution. `.gitattributes` pins all tracked text to LF (`* text=auto eol=lf`, `*.tgz -text`), so clean `core.autocrlf=true/eol=crlf` checkouts build the same candidate tgz as LF checkouts; candidate/source probes include real-template and LF/CRLF + tamper/tarball negative regressions. `resources` variable occurrences are whitelisted to the recognized assignment forms or pure `$resources`/`${resources}` expansions; bare reads, `printf -v`, eval/quoting concatenation, parameter operators and post-assignment overwrites are refused before execution.
- **Catalogue freshness/retry and Agent confirmation (B2/B3/B11; 02/06b/07a).** `ModelCatalog` now keeps complete freshness (`loadedAt`, updated only by complete success) separate from partial attempt display time (`attemptedAt`): partial snapshots remain displayable with `complete:false/fresh:false`, never extend the complete TTL or authorize conversion, and background `refreshIfStale` retries with 15→30→60 s capped backoff (reset on complete success, source change or invalidation; explicit refresh bypasses backoff). Agent `resolveModel` keeps its entry fast reject, rechecks the enabled scope after waits, and for stale non-empty or in-flight refreshing catalogues ensures the server and joins/starts a same-source refresh within the total catalogue wait budget while respecting cancellation; incomplete/unavailable catalogues still yield SERVER and the partial retry policy is not bypassed. Work/stream dispatch behavior and source/generation isolation are preserved.
- **Attachment contract wording correction (B12/08b documentation only).** Updated `docs/DETAIL.md` and `docs/ARCHITECTURE.md` to state actual current behavior: known catalogue models declare text-only and the host replaces images with omission markers and files with handle text (read-only path when resolvable, otherwise a limitation); pure attachments can become non-empty placeholder text and are sent rather than rejected. Unknown/manual Work ids currently omit the modality declaration (mixed images drop, pure image INVALID_REQUEST) and placeholder-only product acceptance remains pending; no dispatch behavior changed.
- **PR #23 复核设置/UI 修复（B1/B4/B5/B7/S7）。** 模型写入 pending 期间禁用开关，并新增按同次渲染目标幂等的 `setModelEnabled`（保留 `toggleModel` 兼容），连点/延迟回读不再把显示 ON 的开关误归一为 `[]`，看到 OFF 后主动启用最后缺失项的合法 `[]` 路径保留。live owner 目录读/证明按 routes+CLI+refreshToken 上下文单飞与撤销：context 变化在 early-return 前失效 gate 代次/读 seq/epoch/在途任务/定时器/库存，旧迟到回包不得解锁，新上下文读完可写；写前同步+异步 proof 绑定当前上下文，普通同上下文切换不额外读。CLI 恢复继承按 rc.4 区分真 `unset` 继承与同 namespace 其他覆盖时的值级 `base-value`，不再误报 `unexpected-response`，UI 明示仍显式覆盖不随上层变化；不同显式值/并发冲突仍拒绝。目录写证明 TTL 与 `CatalogViewGate` 共用 5 s 寿命，到期只清写证明、保留最近成功只读行与中性过期提示；真实读取失败/撤权/畸形来源/成功失败快照仍清空 live 行并报失败。同步 README 中英、DETAIL、MAINTAINER-GUIDE、ARCHITECTURE 条件表，明确 Web Locks/localStorage 不是模型编辑前提；扩展 controller/bridge/catalog-client/React UI/真实 rc.4 host 探针。
- **PR #23 gate robustness (S1–S6, S8).** Candidate evidence now rejects hidden Git index flags and verifies worktree/package bytes against HEAD; DSH launcher templates prove actual entry/order/conditions and reject same-version A/B mixing; `check-versions` rejects conflicting layer/strict-runtime arguments with exit 2; stage results require non-empty candidate-bound evidence and consistent status/exitCode/error; audit/adoption require complete readable `.json`/`.ts` artifact trees; consumed-surface checks filter known forward/notification roots by actually consumed methods and record unused changes only; probes/docs updated. Offline synthetic tests only (no real model/CLI execution).

- **Late `turn/start` ACK lifecycle (B9).** `turn/start` now uses the detached
  transport observation so the 10 s caller deadline no longer drops a response at the
  60 s `request()` ceiling or lets a healthy already-admitted session be hard-retired
  with an unresolved cleanup. Ordinary timeouts isolate and retain one cleanup token
  until a matching terminal/termination or the 90 s hard limit; cancellation and
  auxiliary calls share the same observer/interrupt path without isolating or taking
  the hidden kill token, with bounded abandonment of their own waiter. Valid late ACK
  sends exactly one interrupt, matching terminal-before-ACK skips interrupt, JSON-RPC
  error releases cleanup, malformed ids stay conservative, process exit/transport
  closure releases observers, and timeout/cancel never replay or commit. Ordinary and
  detached dispatch share `guardTurnRequests`/i7 pre-dispatch checks without double
  budget charges (including 9a/9b/i7 fake-CLI regressions and the real
  `CodexAppServer`+fake-CLI 11 s/62 s/cancel/no-ACK/terminal-before-ACK/exit matrix).
- **Method-valid reverse RPC policy (U1c, Step 27).** Updated child-to-host request responses: valid declining objects for command/file/MCP/dynamic tool, schema-valid legacy denied objects, and fixed sanitized top-level errors for unsupported auth/attestation/input/permissions/unknown methods; optional logger cannot change responses, no token fields echoed.
- **Candidate evidence mode (F5b, Step 26B).** Added `scripts/candidate-evidence.mjs` / `npm run candidate:check`: strict clean full-tree Git + expected SHA, pre-build client/embedded/tracked-lib checks, independent empty-outDir compile set/byte comparison, build/typecheck/offline probes, actual tgz F3 check and JSON/Markdown/package manifest evidence; positive/negative isolated tests, not release approval.
- **Contribution entry and single-source probe index (F5a, Step 26A).** Added docs/CONTRIBUTING.md dependency/reproduction flow and a generated probe README index checked against scripts/lib/verify-plan.mjs (5 default v020, 8 v023 = 3 default + 5 independent); stale Step-25 live-block wording updated.
- **Probe isolation/fake-path arms (F4b/F4c, Step 25).** 9d uses per-process mkdtemp roots with exit/error/signal cleanup and concurrent isolation; g0 gained an offline `--fake-path` recording-CLI arm wired to `verify --host`; live probe authorization/source/tool preflight is explicit and fail-closed. 9a live remains blocked until the shared selection gate; isolated fake-CLI/SQLite tests are not real-live proof. No product runtime change.
- **Usage-mapping comment correction (08c, comments only).** Removed the outdated claim that Codex has no cache-write counter; numeric mapping is unchanged and cache-write/real multi-turn accounting semantics remain pending authorized CLI samples. Clean two-path fixture keeps 120 total / 40 cache-read with no double counting.
- **Per-session activity read barrier (10b).** Remote.read now seals the open batch and waits only that session's captured tail instead of global flush; cancellable wait cleans listeners, post-wait checks revoke or replaced store safely. readSession remains O(N) deep-copy scan; no index introduced.
- **Activity summary write batching (10a).** Same-identity activity steps queued before I/O starts merge into one ordered reduce and one table.put (start/finish remain separate); a bad event rejects alone, failed batches publish no partial records/seen, and flush seals only already-queued work. JSON schema/layout and limits unchanged.
- **In-turn threadSection authority (09c).** Ordinary session requests freeze normalized section + process epoch at entry; mid-turn changes only revoke (`display_disabled`/`scope_changed`, first reason sticky; DSH→Other→DSH conservative). Managed bindings still commit while display is suspended, unsent tokens are discarded, sent tokens complete by readback without clean/active confirmation; loader volatile updates and getter recovery advance epoch; unrelated/normalized-equal changes do not.
- **Replacement-candidate unconfirmed diagnostics (09b S3).** Existing managed A plus replacement B failure/cancel/early-return may append an existing-schema `unresolved` record `{threadId:B, generation:A, reason:'target_not_confirmed', at}` without advancing binding/generation/target or writing body/command/error text. Unified category (product-signed), idempotent, CAS+readback, best-effort warn-only; old readers preserve it across unrelated commits and legal same-session appends.
- **Idle bindings never expire (09a policy A, product-signed).** Removed seven-day cold-load filtering and its production constant; valid persisted bindings survive any idle age and are still verified against the live thread/latest turn/digests before append. Historical `binding_expired` inactive records remain readable/inert without revival; no automatic delete/archive. Metadata growth and load cost scale with session count (synthetic 100/1000/5000 rows measured); explicit cleanup remains separate.
- **Terminal answer snapshot reconciliation (B8).** A completed `turn/completed` with `itemsView:'full'` now merges its complete `agentMessage` snapshot into the shared Work/Agent `AgentAnswerCollector` by itemId/phase; schema `summary` (non-complete) and `notLoaded`/missing views never supply authoritative answer evidence. Identical replays are idempotent, provable prefix extensions complete truncated items, unknown phases can be corrected while commentary/partial never replace `final_answer`, and unexplained conflicts fail with `MALFORMED_RESPONSE` before any text/finish/binding commit. Full snapshots disable the lone delta-only Work compatibility fallback; normal incremental/notLoaded behavior and terminal-only delivery remain.
- **Work answer accuracy 17B (signed).** Work and Agent share the itemId/phase/completed answer collector; recognized commentary never mixes into answers, explicit empty completed is authoritative for Work, the final explicit `final_answer` wins, and Work publishes one selected body only after a successful terminal (`block-start → text-delta → block-end → finish`). This deliberately trades first-token latency for accuracy (first text may wait for turn completion); a lone delta-only legacy item remains post-terminal compatible. Failed/cancelled/early-return turns do not commit partial bodies or bindings.
- **Zero-route prewarm (R1).** With no registered routes, activation skips server prewarm and the 15s catalogue timer; fixed tools stay visible and return `NO_ADAPTER`, while persisted bindings remain intact. Routed profiles still warm and refresh after TTL expiry.
- **Reserved Agent explicit-mode conflict (B6, 05b/05d).** Route schema no longer materializes `mode:'chat'` for an omitted mode; apply distinguishes an explicit non-agent mode from omission on the evaluated route object, so conflicts returned by a row, routes-table or root-level `!!js` expression warn and refuse registration as `reserved-agent-mode` like static/field conflicts, while omitted mode still registers as Agent and other routes default to chat. Raw expressions are not re-evaluated or written back; `v024-route-reserved-agent-mode-check.mjs` covers static/field/row/table/root × omitted/chat/agent against actual providers, settings snapshot and owner routeState.
- **Route defaults migration (05a/05b).** Activation and persistence share a raw-layer planner: explicit v3 routes/empty table stay intact, dynamic roots/fields use evaluated runtime values, inherited legacy Chat runs as Work without unsafe persists, and profile-target edits use locked raw-layer proof with full post-read verification; legacy projected migration fallback removed.
- **06d/06e/05c settings robustness.** Failed first load now offers an accessible same-connection retry (shared startPending, no automatic loop, full startSession recovery, reconnect-safe). Duplicate valid model ids canonicalize in first-seen order for explicit edits/proofs while raw snapshots and CAS remain unchanged; null/non-array/invalid members are rejected before edit/proof with zero writes. CLI empty input writes explicit `codexBin=""` for PATH; separate Restore inherited uses `unset`; controller/bridge track base/user/origin and validate actions by source, advancing queued baselines only after own ACK while still rejecting external reversions.
- **06c public ghost removal.** `listModels` now returns only the real catalogue ∩ enabled scope; an empty intersection returns `[]` instead of synthesizing setting ids, while Work unknown exact fallback and Agent strict/public-empty behavior remain. Historical selected ids show unconfirmed/unavailable without weakening last-confirmed protection, and removing them with empty confirmed intersection asks the user to enable a real model first. Text-only capability/host placeholder behavior (08b) awaits product confirmation.
- **8R-A read-only owner catalogue Remote.** Added `codexCliCatalog.read` with protocol version 1 returning a whitelisted snapshot DTO from existing in-memory state only (no spawn/refresh/file read; no path/child/cursor/stderr). Positive authorization checks rebound `this.ctx.invocation`, owner principal, service/namespace/method and empty args before any getter; missing invocation/guest/extra args/cancel reject with zero cache access. Duplicate instances per context reject and disposed instances stop serving. Service is independent of Agent/storage/Typert availability; full operation is covered by Step 6/7 frozen snapshot semantics.
- **06b pagination completeness and V/E/C conversion kernel.** Fixed 20-page catalogue traversal follows explicit cursors (including empty middle pages), grants complete only on explicit `nextCursor:null` within 20 pages, and never requests page 21; loops/blank/non-string cursors, bad rows, conflicts and legacy `models`-only pages remain partial. Added pure `catalogSets` (V/E/C; ghost-preserving/invalid-safe E; non-empty complete status required for conversion) and identity-bound `validateCatalogToggleProof` (`instanceId`, routes, `sourceEpoch`, `snapshotGeneration`, freshness/action/id/baseline, rechecked on writes/conflicts/retries) to the embedded settings kernel. Production 8S UI remains read-only; full bidirectional settings integration stays in 8R.
- **06a catalogue source/epoch and shared snapshot contract.** Plugin activations now carry an opaque `instanceId`, normalized configured binary and monotonic `sourceEpoch`; settings source changes, child retirement/restart, transport close and unload invalidate catalogue evidence. `ModelCatalog` binds refresh tasks to source/child/generation, advances `snapshotGeneration` at attempt start and invalidation, shares one same-source RPC sequence, separates caller wait from shared budget, and rejects late/old commits/finally cleanup. The immutable `CatalogSnapshot` exposes actual registered routes, status (`not-ready/refreshing/ready/empty/all-hidden/partial/failed/stale`), complete/fresh, visible rows keyed by wire `model` (not id alias), and fixed failure codes without paths/child/cursor/stderr. Adapter read chain requires a fresh complete snapshot for pending refresh, bounds cold `resolveModel`, and keeps Agent unavailable vs disabled semantics distinct. Complex pagination remains partial for Step 7.
- **4b layered verify scheduling.** `scripts/verify.mjs` now requires a mode: bare/quiet-only exit 2 with migration guidance, `--help/-h/--list` start zero children, `--offline` runs only offline probes, `--host` adds isolated host/fake-CLI (g0 host arm explicitly BLOCKED), `--cli` adds hard-blocked real-CLI checks (e0 explicitly BLOCKED), and `--live/--full` require `--authorized-by` plus positive integer `--budget-turns` and preflight BLOCKED before Step 25. `scripts/check-versions.mjs` is split into offline/host/cli modes without host discovery on offline start; `scripts/lib/verify-schedule.mjs` provides pure parsing/layered scheduling, fixture-digest preflight, NOT_RUN/BLOCKED statuses and failure propagation. New `v024-verify-schedule-check.mjs` covers the argument matrix and injected-runner simulations.
- **0.3 legacy v1 binding compatibility with original-byte preservation.** Strict v1 files (four required fields or complete six-field `cwd`+`mode` extension, mixed/empty/expired valid rows, `lastUsed>=0` safe integer, `cwd=""` allowed) now load as readable empty bindings without resuming old threads, synthesizing digests/placement or issuing legacy RPCs. Before any first persistent write (including journal updates or other queued sessions), original bytes are preserved exclusively at `${file}.legacy-v1.orig` (0600, sync, readback; identical trusted backup reuse), source bytes are rechecked before rename, and the active file becomes v2-only after success. Malformed rows/versions/UTF-8/read errors block the whole store; any first-migration failure becomes an instance-permanent fence for all queued sessions with a restart-required diagnostic; backups are never auto-restored over committed v2.
- **F3 package gate rebuilt.** `scripts/lib/package-shape.mjs` independently compiles to a fresh outDir, compares all `lib/**/*.js` full relative paths bidirectionally against an actual npm tarball, checks the frozen exports/patch/locale/detail/version/README/CHANGELOG/removed-command/forbidden-file contract, AST-exact `client.js` `PLUGIN_VERSION` declaration, non-empty compiled output and a TypeScript-AST relative import/re-export/literal-dynamic-import closure (first argument, extra arguments allowed); `verify` reuses it in place. Offline `v024-package-gate-check.mjs` (72 PASS default) covers exhaustive individual deletion of every compiled/fixed file and runtime dependency, all static/export/dynamic import forms, comment/version-decoy false-positive controls, legal add/shrink, non-empty outDir preservation, and 10 actual variant tarballs through `checkTarball` (version/exports/patch/entry/two-hop/locale-detail/client-version/appserver/version-comment-decoy/dynamic-import-extra-arg). Explicit `V024_HOST_SMOKE=1` opt-in runs `v024-package-host-smoke.mjs` with isolated offline npm/HOME/CODEX_HOME: `dsh plugin --profile headless add` installs the real tarball without any manual `@deepseek-ai` link, byte-compares every installed file against the tarball, structurally binds fixed tool/preset/Agent provider and bilingual titles/detail, boots Work (`CHAT_OK`, helper+ordinary turns), runs real fixed-tool delegation through `codex-agent` → `codex-cli-agent` with two same-thread child turns and settlement notices, and boots an independent directory-link arm (116 PASS total with opt-in).
- **8S emergency settings write-stop (02 partial).** Removed the refresh lift/restore/tombstone
  coordinator execution chain: refresh is disabled and returns no applied selection, recovery
  is a no-op, with zero lock/catalog/storage/marker/mutation activity. The settings Models
  section is display-only in this build: fetch button and all model switches are disabled,
  the controller rejects queued/retried/stale model intents before `host.mutate`, and Profile
  and CLI keep their ordinary writes. A saved new/legacy marker is only a historical notice;
  explicit restore requires writable explicit `[]`, exact seen revision/connection/token/
  marker/target match, writes only `models` once, and never auto-retries or removes markers.
  No-marker `[]` is never assumed to be an incident. Mixed-version protection is not closed:
  old pages can still call generic mutate/lift; controlled cutover and the trusted read-only
  catalogue service remain 8R/release gates.
- Disabled automatic provider retries on every chat route (`codex-cli-work`, custom chat
  routes and omitted mode; Agent was already zero). After `turn/start` is attempted, a
  failure now retains its original classification and appends a reminder to check changes
  before retrying; cancellation stays `ABORTED`, pre-dispatch errors and `willRetry` frames
  are untouched. This prevents DSH from replaying native commands/file changes after a
  lost ACK, timeout, disconnect, partial output or failed terminal.
- Removed the two shipped maintenance batch scripts (`purge-probe-threads` and
  `file-existing-threads`) together with their npm commands and package allowlist entries.
  Guess-based title/path cleanup could select ordinary threads and delete rollout files
  before RPC confirmation; normal placement and `threadSection` behavior is unchanged.
  Users of older packages should stop using those commands and manage historical threads
  manually.
- Normalized all 146 lockfile `resolved` URLs from `registry.npmmirror.com` to the standard
  `registry.npmjs.org` host. Package versions, integrity, optional/peer flags and dependency
  paths are unchanged; fresh installs from the default npm registry no longer fail npm 12's
  remote-source policy. Mirror users can pass `--registry=https://registry.npmmirror.com`;
  older lockfiles can pass `--replace-registry-host=registry.npmmirror.com`.

</details>

## 0.2.3

- Verified against `codex-cli 0.179.0`: protocol evidence, schema checks and probes are
  re-anchored to the new release. Real handshake, isolated turn, model catalogue and
  sandbox-policy checks pass without route code changes. The maintained 9b live probe now
  wires the real binding store, session coordinator and placement manager after the adapter
  moved DSH-group filing out of its own runtime, so its store assertions exercise actual
  filing again.
- Verified against **DSH 0.3.0-rc.4**: direct DSH development dependencies, `engines.dsh`,
  vendored reviewed tarballs and `verified-compat.json` are re-anchored to rc.4. Upstream
  declarations and runtime files for the covered packages are byte-identical to rc.3; no
  plugin runtime source changes were needed. `installedRuntimeFiles` now records upstream
  rc.4 hashes, so the four locally patched `[dsh-purge]` runtime files are reported as
  informational drift by default and fail only under `--strict-runtime`. The installed-host
  integration probe now selects the actual Desktop rc.4 CLI/module root and rejects
  CLI/module version mismatches. Raising `engines.dsh` to rc.4 updates the reviewed install
  baseline; it is not a finding that rc.3 hosts are functionally incompatible.
- Replaced the settings page with the **Flat Ledger** production UI and an embedded tested
  runtime. There is no Save/Revert draft: Profile and model switches commit on click, while
  the CLI path commits on Enter or blur (a typing pause writes nothing). Fields keep
  localized errors/retries separate; Profile has a pending state while model switches use
  optimistic updates and roll back rejected writes without a separate pending label. Unknown
  outcomes are reconciled by re-reading. The public header and exact version span render in loading, ready,
  failure and read-only states. The legacy Section, ModelPicker, draft state machine, old
  refresh helpers and the All/Custom scope controls were removed.
- **Model control simplified to one switch per model.** The persisted meaning is unchanged
  (`models: []` is unrestricted, including future models; a non-empty array is an explicit
  allowlist), but the UI no longer exposes All/Custom radios or counts. Turning a model off
  from `[]` writes the complete catalogue minus that id; enabling the last missing model
  normalizes to `[]` only with a trustworthy complete catalogue for the same context and
  refresh-token generation, carried as an `enable` proof through first write, conflict retry
  and manual retry (a stale proof cancels with zero writes and never falls back to another
  target). Disabling from `[]` carries the symmetric `disable` proof so a stale retry can
  never silently disable a newly discovered model. At least one confirmed available model
  remains; the last switch is focusable `aria-disabled` with a described reason. Under `[]`
  a historical row outside the complete catalogue stays in place OFF and non-operable
  (“当前不可用”); explicit cached models can be re-enabled without becoming confirmed.
- **Stable inventory and quieter feedback.** Displayed rows come from a stable inventory
  separate from catalogue evidence; ordinary switches never reload the catalogue, reorder
  rows, insert a loading/hint row or drop focus. A failed read keeps rows and selection,
  invalidates confirmation and locks switches; a full success clears stale model write
  errors and retries. The fixed note shows one state-driven sentence: “新模型也会自动启用。”
  for `[]`, “关闭的模型不会出现在对话的模型列表中。” for complete explicit evidence,
  “获取可用模型，查看其他选项。” for partial evidence, with recovery/catalogue/route
  explanations replacing the same slot by priority. Normal successful outcomes are silent
  visually; only the polite sr-only status announces the count from the active complete
  fetch, never recomputed from a later filtered read. The old per-row seen/unconfirmed
  hint, visible catalogue-loading line, refresh-result jargon and All/Custom copy are gone.
- **Refresh correctness hardened.** Refresh uses Web Locks and a recovery marker before
  lifting with `models: [] + new refreshToken` (only the token when already `[]`). A full
  catalogue candidate is committed only after a fresh describe proves the Host was still
  unrestricted with the same routes/token and an unchanged revision; revision changes
  with a final `[]` (external `[A,B] → []` ABA) retry the actual probe once, then downgrade
  to partial evidence or fail. A candidate whose fresh describe fails is reported as a
  failed catalogue even though restore still runs. Suspicious filtered results never
  overwrite trusted complete evidence. Failed/invalidated/empty probes never grant
  normalization, and failed refresh from `[]` preserves the three-row display.
  `RefreshOutcome` now carries optional `failure: lock | storage | rejected` for active
  fetches that never applied; engine and UI distinguish “未能获取模型，请重试。”, lock and
  storage causes, clear on next successful fetch, and never show a model-write retry for a
  fetch failure. A newer write error clears the older fetch failure; stale write
  errors/retries are revoked on CLI/route/token context changes while a context conflict
  genuinely raised by the current write stays announced. The assertive alert merges and
  de-duplicates current model errors with other field errors (including when Agent-only
  routes make the model section inapplicable). Inline Retry is rendered only when the
  visible error is a write error and the retry is currently executable.
- **Recovery and refresh:** cross-tab Web Lock critical section; passive tabs protect a
  foreign lift, wait on the same lock, then silently re-confirm under the new token
  generation before unlocking; Profile stays writable and CLI commits are deferred. Lost
  ACK/lift reconcile via fresh describe; resolved restore without a catalogue read drops
  stale evidence and silently confirms once before edits unlock. v0.2.2 legacy markers
  (fractional tokens and All-mode empty arrays) decode conservatively; completed markers
  become tombstones when removal fails; unresolved invalidation blocks normalization to
  `[]` until durable cleanup succeeds. Recovery never overwrites foreign non-empty
  selections, unknown tokens, or unknown-origin/dynamic `__jsExpr` model config; this
  protection is for recovery only, not ordinary user edits. A real catalogue read or full
  candidate-verification failure invalidates evidence and locks switches until retry;
  `not-read` restores re-confirm silently. A fetch that never applied (Host-rejected lift,
  lock acquisition failure, marker persistence failure) only reports its reason, creates no
  recovery obligation and leaves an existing valid list/selection editable.
- **Catalogue generation and bounded cold start:** `ModelCatalog.refresh()` reports whether
  a fresh non-empty snapshot committed and `invalidate()` drops stale cache/generation on
  `codexBin` changes; the settings catalogue read awaits the token-bound refresh outcome
  even when delayed and never reports old cache as fresh after a failure. Cold/corrected
  CLI starts share one bounded 6 s startup + catalogue wait, fail honestly with `SERVER`,
  and recover without waiting for a chat turn. Agent `listModels()` still returns `[]`
  without starting a child.
- **Accessibility and visual details:** native button `role=switch` rows, last-model and
  unavailable reasons via per-instance `aria-describedby`, busy refresh uses the same
  focusable outline button with `aria-busy`/`aria-disabled` (never placed on the model group),
  persistent polite/assertive live regions, focus-visible rings, distinct ON/OFF switch
  tokens in both themes, long model-list collapse (>12 → first 8; toggling keeps it
  expanded), responsive container/viewport rules for 720/430 px. The outline button
  (28 px, 12 px/18 px type, radius 8, transparent fill, inset hairline
  `--dsh-button-outline-color`, native hover/active fill, 0.4 disabled opacity) matches the
  settings header's native button.
- Added/updated offline v0.2.3 probes: controller 31, controller events 19, refresh 13,
  refresh coordinator 68, client bridge 19, two-tab integration 21, catalogue refresh 13
  and real ReactDOM/jsdom production UI 480 — **664 assertions** total; 514 are wired into
  `npm run verify` (UI 480 + integration 21 + catalogue 13), the other 150 controller/
  refresh/coordinator/bridge assertions are standalone. Probes cover enable/disable proof
  truth tables, last-confirmed protection, inventory/cache behaviour, read policy, delayed
  and failed probes, fresh-describe token/revision verification, ABA retries, lost-ACK
  re-confirmation, failure preservation, multi-tab protection, no stale retries/copy,
  layout-stable note states and error-source binding. `npm run verify` remains 38 steps;
  live probes still require explicit model/CLI authorization. Real isolated DSH rc4 +
  fake Codex Chromium acceptance was rerun and archived separately from the shipped gate:
  basic 18, advanced 15, refresh/two-tab 12, control geometry 7 and new model-section S5 43
  = **95 PASS**, including 1440/430 []↔explicit row-Y/section-height stability, fresh-browser
  explicit [A,B] first read (only A/B, zero writes; C appears OFF only after full fetch), English
  error-note wrapping, light/dark OFF pixels, keyboard Tab/Space/Enter, focused busy buttons,
  passive-tab wait DOM, native Host rejection + inline retry, real catalogue failure, startup
  recovery and the rebuilt [] local demo. Demo catalogue cache uses its own
  `dsh-codexcli-demo.catalogue.v2:` prefix; same-origin jsdom isolation regression 10 PASS (default and cleared CLI paths).

## 0.2.2

- Renamed the ordinary model route from `codex-cli-chat` to `codex-cli-work`. Work keeps
  the original chat execution path: streaming, retries, ordinary/sessionless admission,
  Codex-native tools inside the Codex sandbox, and no DSH-tool injection.
- Hid `codex-cli-agent` from ordinary model selection. Its adapter still registers and
  resolves the configured strict model, so fixed `subagent_codex_local` delegation,
  follow-up, stop and activity summaries continue to work. It advertises no public models,
  so child-session model reselection and its current model label are no longer supported.
- Added route-defaults v3 migration: legacy Chat entries are renamed to Work (not added as
  duplicates), custom labels/fields are preserved, the exact old default label becomes
  Work, disabled ids are remapped, removed routes stay removed, and the marker is written
  atomically with CAS conflict re-reads. Explicit empty/disabled/zero-route profiles load
  without empty-directory errors. Dual-key conflicts are left untouched and do not register
  the legacy chat id; `!!js`-dynamic route configuration that cannot be transformed
  losslessly warns and skips persistence without advancing the marker.
- Preserved reserved Agent identity independently of schema-materialized `mode`: an omitted
  mode still registers as Agent, while an explicitly resolved non-Agent mode is refused
  with a warning. The settings panel treats the reserved id as non-public, reports
  Agent-only health as unknown, ignores remembered models and disables catalogue refresh;
  a zero-route profile shows that the catalogue is inapplicable.
- Configuration and documents now use `codex-cli-work`; historical OpenAI primary/subagent
  sessions, old model selections and old reasoning levels are intentionally not migrated.

## 0.2.1

- Fixed the v0.2.0 upgrade gap where an existing profile's explicit `routes` snapshot
  kept `codex-cli-agent` hidden after the plugin bundle gained the new default. Built-in
  routes are now versioned (`routeDefaultsVersion`, legacy profiles default to v1, current
  defaults v2); the runtime immediately adds the new agent route for legacy snapshots, and
  the plugin persists the missing route plus `routeDefaultsVersion: 2` through DSH's
  optimistic settings API with bounded conflict retry.
- Existing route entries are never overwritten: custom chat display names, tools/service
  tier values, model selection and other profile fields are preserved. A second start is
  idempotent. `disabledDefaultRoutes: [codex-cli-agent]` explicitly keeps a legacy/custom
  profile chat-only; a profile already at the current marker remains authoritative when a
  route is removed later, and explicitly configured route ids always win over defaults.
- Added pure route migration/conflict/opt-out assertions and a real isolated DSH upgrade
  test that loads a legacy chat-only profile, delegates immediately through the migrated
  agent route, verifies the persisted marker/routes/custom display name, and checks the
  second-start idempotence. Existing chat-only minimal-host and no-registry paths remain
  unchanged.

## 0.2.0

- Added `codex-cli-agent` as a distinct agent-mode LLM route while preserving
  `codex-cli-chat`. It is used by the new `codex-agent` tool-free preset
  (`dsh-tool-registry-native allow: []`) through the host `subagent_codex_local`
  delegation tool and local DSH spawn; Codex receives no DSH tools or `dynamicTools`.
- Agent turns aggregate completed agent messages by item ID and deliver only the selected
  final answer after a successful terminal turn. Commentary-only, failed, interrupted,
  disconnected and late-arrival cases do not fabricate answers; agent automatic retries are
  disabled to avoid replaying native tool side effects.
- Added bounded, display-only Codex activity summaries for native `commandExecution` and
  `fileChange` items, stored in a plugin-owned `storageDomain` (not DSH session events)
  with zod validation, 50-step/256-char/64KiB limits, strict session-scoped read access
  through the Host Remote resource contract, and shutdown flush. Raw arguments, output,
  patches, paths and reasoning are not persisted.
- The client mounts the read-only activity Remote and contributes a collapsible
  `conversation.chat.turnTail` summary for completed DSH subagent turns. It shows only
  bounded labels/states/omitted counts; unavailable reads degrade without affecting chat
  or the final answer. Per-tab reads are shared/cancelled safely and running snapshots are
  never treated as completed.
- The settings connection card now documents both registered route kinds inline: the
  page intro is route-kind-neutral, and an actual `codex-cli-chat` or `codex-cli-agent`
  row gets one compact localized help line (ordinary chat versus delegated child use and
  DSH-tool boundary). Known rows order chat then agent then custom ids; a chat-only profile
  renders no fictional agent row and custom ids get no invented help. No route behavior,
  settings fields or profile document changes.
- The plugin bundle now ships the default `codex-cli-agent` route, `codex-agent` preset and
  `subagent_codex_local` tool row. Profiles without a preset registry keep the original chat
  route usable while the optional agent rows wait for the registry. Model
  `gpt-6.3-astra` is the explicit default and can be overridden in the profile.
- Added offline v0.2 gates: route policy, final-answer aggregation, activity store/Gateway
  authorization, real isolated DSH integration with fake Codex backend, and client turn-tail
  rendering. `npm run verify` now has 34 steps; existing live probes remain real-model/live
  calls requiring authorization.
- Added runtime/test dependencies for `storageDomain`, Typert protocol/Gateway test harness,
  storage-json and zod; version guard checks the three new runtime dependencies against the
  local and installed harness.

- Raised the default per-turn Codex inactivity timeout from 180 seconds to **1,800 seconds
  (30 minutes)**, shared through `DEFAULT_IDLE_TIMEOUT_MS`; the watchdog still only fires
  after a continuous silent interval, not as a total turn-duration cap. Other control-plane
  and storage deadlines are unchanged and documented in the timeout audit.
- Recorded the v0.2.0 `codex-cli-agent` direction in the Roadmap: local DSH Codex subagent
  using Codex's own tools, not DSH tools, with no change to `codex-cli-chat`.
- Documented known issue KI-001 and the decision to keep current display behavior:
  section grouping does not guarantee exclusion from ChatGPT's Recents list, and
  DSH-delegated child-agent sessions are ordinary persisted Codex threads without a
  native Codex parent relationship. No runtime behavior changed.

## 0.1.4

- Added the opt-in `injectThirdPartyProfile` setting (default `false`): by default the
  seven recognized third-party profile system sections (`dsh-purge`, `dsh-purge-tail`,
  `dsh-purge-boost`, `dsh-purge:probe`, `dsh-purge:post`, `dshpg-capabilities`,
  `agent-teams:usage`) are omitted from ordinary chat projection; enabling the switch
  restores them verbatim. Unknown/similar names, `dsh-im:*`, official sections and
  always-dropped DSH tool/CUA/PTC/skill/depth guidance are unaffected.
- The settings page now exposes the switch with a default-off checkbox, zh/en labels and
  help text; missing config is treated as `false`, and explicit `false` saves as a set
  operation. The panel intro wording now says DSH tools are not forwarded.
- The switch is read once per normal chat request; controlled sections changing projected
  base/digest trigger the existing safe rebuild path, while histories with a controlled
  mid-system update keep the safe `INVALID_REQUEST` behavior when enabled. Projection
  policy version and storage containers are unchanged.
- Extended the existing v012 projection/integration and d0 client-render probes,
  `check-defaults` boolean default check, and g0/i6 config stubs; verification remains
  29 steps.

## 0.1.3

Delegation-depth cleanup and visible client version:

- Normal chat/runtime projection now removes the exact unavailable DSH
  `tool:subagent:depth` and `tool:subagent_fork:depth` runtime sections. The host's
  delegation-depth enforcement is independent of prompt text; unknown depth-like names
  and ordinary system/user text remain untouched, and existing `CLEARED`/dynamic-digest
  semantics and storage containers are unchanged.
- The settings page header now shows the loaded plugin client version
  (`当前插件版本 v0.1.3` / `Plugin version v0.1.3`) in loading, ready and read-only states.
  `package.json` is the single source; `npm run build` idempotently syncs the marked
  `client.js` constant, while the render smoke detects version drift instead of allowing
  the verification gate to rewrite the client silently.
- Extended the existing v012 context-projection and d0 client-render probes; the default
  verification gate remains 29 steps.

## 0.1.2

Projected context and auxiliary request hardening for `codex-cli-chat`:

- Normal chat now projects structured DSH system/runtime/time messages and roles before
  calling Codex: unavailable DSH tool/CUA/PTC/skill-catalog instructions are removed,
  file/deliverable/team guidance uses route-safe replacements, and unknown/profile
  sections remain opaque. A fixed route contract and the real Session's subagent
  identity/reporting contract are appended to the stable base.
- Current cwd, file policy, network restriction and approval limitation are delivered in
  a short turn-scoped environment note rather than base instructions or binding digest.
  Runtime-context snapshots and sampled time reminders are incremental (latest state on
  rebuild, effective changes only on append) and malformed snapshots act as a state barrier.
  Reminder-only requests are rejected with zero RPC, while actionable agent/team/completion
  notices continue to run.
- The frontier digest moves to projected `history:v3` with a policy version while the
  on-disk binding/placement container and fields remain v2. Filtered-only changes no
  longer force rebuilds; old v2-digest bindings still load/resume/verify and rebuild safely
  through the existing placement lifecycle without deleting or archiving threads.
- Auxiliary purposes keep their producer-owned system/messages (including compaction;
  prompt trimming is not enabled) and run ephemeral, read-only and network-disabled with
  the current turn environment note, without touching chat bindings, locks or placement.
- Added the v0.1.2 projection/integration probe and updated affected offline probes; the
  default verification gate is now 29 steps. Real CLI/model steps remain explicit and
  quota-consuming.

## 0.1.1

Multi-session lifecycle and display uniqueness for the `codex-cli-chat` route:

- Managed per-session bindings plus a versioned placement ledger share the durable
  `codex-cli-bindings.json` file. Writes are atomic, compared per session, and every
  committed turn requires an exact durable ack; failed or unknown acks never advance
  local binding, display state or exported bindings.
- A new managed chat candidate is staged in `<threadSection> · 历史` and promoted to
  `threadSection` (default `DSH`) only after a complete delivered answer commits with
  confirmation. A replaced managed thread is retired to the history group only with
  clean evidence, matching generation/turn/status, current scope and readback after
  any ambiguous RPC outcome. The route no longer sends `thread/delete` or
  `thread/archive`; failures, cancellation, external changes, unknown outcomes and
  legacy bindings stay conservatively untouched.
- Auxiliary purposes and sessionless calls no longer share a chat binding, session
  gate, pool slot or display placement; auxiliary purposes run on fresh ephemeral
  threads. Setting `threadSection` to an empty string disables display management
  while ordinary binding persistence and resume continue to work.
- Version-2 bindings remain compatible; legacy bindings are never retroactively
  managed. Placement ambiguity, unavailable sections, user changes and interrupted
  journals are preserved or isolated rather than guessed.
- Added offline protocol/store/coordinator/ownership/lifecycle probes and updated
  the existing filing, persistence, turn-input and client fixture probes; the full
  gate is now 28 steps. Real CLI/model steps remain explicit and quota-consuming.
- Updated the reviewed DSH compatibility baseline and development toolchain to
  `0.3.0-rc.3` (including the reviewed package tarballs and runtime hashes).
- Cold exact-model resolution now warms a lazy app-server and fills the catalogue
  before reporting reasoning capabilities, so an explicit `reasoningEffort: low`
  works on a freshly started headless process instead of racing the catalogue.

## 0.1.0

First release. One route, `codex-cli-chat`, serving OpenAI models through the locally
signed-in `codex` CLI.

- Model list, context capacity and thinking levels come from the CLI's own catalogue;
  ticking no model means every available model is served.
- The conversation's file policy (view only / modify in the workspace / full access) is
  mapped to explicit Codex sandbox policies on every turn together with the session cwd and
  `runtimeWorkspaceRoots:[cwd]`; workspace-write allows the session directory plus the
  platform temporary areas, with network and configured extra roots closed. The model
  follows the session directory into and out of a worktree, and policy/directory changes
  apply to the next answer rather than waiting for a new conversation.
- One DSH conversation stays one codex thread: an idle return re-attaches instead of starting
  a second one, and the bindings survive a restart. Version-2 bindings store SHA-256-derived
  history/answer fingerprints and the last completed turn id (never transcript plaintext);
  a restored or idle thread is checked against the CLI's latest completed turn before an
  append, and any mismatch rebuilds from the full transcript.
- The settings panel reports whether the CLI is actually answering, and keeps only the
  settings a reader would change.
- Abandoned turns are interrupted rather than left running; a hung child fails the turn
  instead of hanging it; a retry never sends an empty turn to the CLI.
- Release verification pins Codex to a reviewed schema anchor and verifies the rc.2 DSH
  runtime against reviewed local declarations and npm tarballs through
  `verified-compat.json`.
- Verified against `codex-cli 0.178.0`: protocol evidence, schema checks and probes are
  re-anchored to the new release. Real turns, idle resume and sandbox-policy checks pass
  without route code changes.
- The DSH compatibility guard now keeps version, declaration and reviewed-tarball checks
  strict while reporting local runtime-file differences as informational. Pass
  `--strict-runtime` to enforce pristine upstream host bytes in CI.
- Added a repeatable Codex CLI upgrade workflow: `npm run upgrade:audit` statically
  compares a candidate against the committed anchor without writing the repo or calling a
  model; `npm run upgrade:check` adds the real handshake, and `-- --live` adds one isolated
  real turn. The maintained 9b and new i7 probes use temporary homes and explicit live
  flags; see `docs/CODEX-UPGRADE.md` for the runbook and risk matrix.

Not in this release: tool calls (the model answers, it does not drive DSH's tools), image
input, sampling parameters (the CLI protocol has none), and reasoning pass-through.
