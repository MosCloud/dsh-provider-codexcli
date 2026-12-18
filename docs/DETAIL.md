# OpenAI models via codex CLI

Adds an OpenAI model route to DeepSeek Harness whose inference runs through the
**locally signed-in `codex` CLI** instead of a separate OAuth sign-in.

## What it does

The bundle registers `codex-cli-work` and, by default in this release,
`codex-cli-agent`, both backed by a long-lived `codex app-server` child process.
DSH sends the conversation, the CLI performs the model request with its own stored
credentials, and the reply streams back token by token. The agent route is used for
DSH-delegated local Codex CLI child sessions and is not published in the ordinary model
selector or `/model`; Work keeps the original chat route's
projection, streaming, retry and binding behavior.

Because the request leaves through the CLI, **no new login state is created**:
no OAuth window, no second credential store, no separate refresh cycle.

## What ships in this version

- Tool-free chat: the model answers, it does not call DSH's tools.
- Host delegation tool `subagent_codex_local`, `codex-agent` tool-free preset, and
  `codex-cli-agent` route for local DSH child sessions. The child uses Codex-native tools;
  no DSH tools or `dynamicTools` are sent to Codex. The route stays registered and
  configurable but advertises no public models, so it is absent from ordinary model
  selection; fixed delegation resolves its strict configured model directly.
- Agent final-answer selection and disabled automatic retry for native-tool turns.
- Bounded display-only `commandExecution` / `fileChange` summaries for completed child
  turns in the collapsible `conversation.chat.turnTail`; stored in plugin-owned
  `storageDomain`, not in the DSH session log.
- Model list, context capacity and thinking levels read from the CLI's own
  catalog.
- Per-turn token usage, as the CLI accounts for it. This bundle does not fetch
  quota or balance.

## Known limits

- **The file policy and working directory are the session's.** Each turn sends DSH's
  resolved directory and a complete Codex sandbox policy: read-only (network off),
  workspace-write (cwd plus `/tmp` and the app-server-inherited `$TMPDIR`, no extra roots,
  network off), or full access. Codex's own workspace-write config fields are ignored.
  That narrows away configured extra roots and network, while forcing the two temporary
  exclusions to false can expand a config that excluded those areas. DSH-granted
  additional writable roots are not passed in this release.
- **Codex's own tools run and are recorded outside the harness.** The model's file and
  command work is executed by Codex's system sandbox, not by the harness's tools: it does
  not pass through harness approvals and does not appear in the session log — what you see
  in the conversation is the model's answer, not the commands it ran. With `full access`,
  Codex can read and write any file this process can, `~/.codex/auth.json` included, and
  what it reads travels to the model provider with the conversation.
- **A policy change reaches the next answer.** Every turn carries the current directory,
  explicit runtime root (`[cwd]`), policy object and no-approval choice; a directory or
  policy change applies without waiting for reattach. The answer already in flight still
  runs under the previous setting — to stop it, interrupt and send again.
- **Turn inactivity watchdog is 30 minutes.** A turn that emits no turn-scoped Codex event
  for 30 minutes is interrupted with `TIMEOUT`; this is not a cap on total turn duration.
  Control RPCs keep shorter fixed ceilings (`thread/start` 60 s, `thread/resume` and
  `thread/turns/list` 30 s, ordinary `turn/start` confirmation 10 s); they are not user
  settings in this release.
- **An unreadable or invalid session surface fails that request.** If a session is named
  but the harness policy service or workspace directory is missing, unknown or invalid,
  no thread or turn request is sent and the previous turn's permission is not retained.
- **A call with no session works read-only in the deployment directory**, because there is
  no session directory or policy to read. A configured `cwd` for those calls must be a
  valid absolute directory.
- **No DSH tools on this route.** The model is not given the harness's tools.
  Codex's own tools still run as described above.
- **Agent route is for DSH child sessions.** Ordinary and sessionless requests to
  `codex-cli-agent` fail before RPC; auxiliary purposes remain ephemeral. A parent model
  that wants to delegate must itself support DSH tools (the `codex-cli-work` route does
  not). Child model selection is explicit and must exist in the enabled Codex catalog.
- **Agent answers are terminal-only in this version.** Commentary/partial agentMessages
  are not streamed as DSH answers. The route waits for a successful terminal turn and
  selects the final answer; commentary-only reports an error. DSH automatic retry is
  disabled because native commands/file changes may already have taken effect. Cancel is
  best-effort and does not roll back completed work.
- **Activity summaries are deliberately small.** Only command executable names and file
  change counts with states/times are stored; raw arguments, output, patches, paths and
  reasoning are omitted. Limits are 50 steps, 256 characters per label and 64 KiB per DSH
  turn. Missing/corrupt storage or a failed read degrades only the summary; answer,
  finish, binding and session recovery are unaffected.
- **Images and files do not reach the model as such.** This route declares text
  only, so an attachment arrives as the placeholder text the harness assembles for
  it (a name and a read-only path), not as image bytes. A message that carries
  nothing but an attachment is refused with an error rather than answered.
- **Sampling knobs do not exist.** The CLI protocol has no `temperature`,
  `top_p`, `max_tokens` or `stop`, so those request fields are inert here.
- **Reasoning is not surfaced here.** The CLI protocol carries reasoning items;
  this route does not forward them to DSH.
- **First token is slow on a cold process** (several seconds), faster once the
  thread is warm.
- **Each new conversation pays a fixed prompt cost** for the CLI's own
  instruction block, so reusing one conversation amortises it — but only while the
  thread survives. Idle time does not drop it — a thread is only forgotten when more
  than `maxThreads` sessions (32 by default) have been bound, least recently used first.
  That cap only evicts the local cache entry; the stored binding remains, and the next
  message cold-restores and verifies it against the CLI's latest turn, reusing the same
  thread when it still matches. A fresh thread is started only when the thread is gone,
  externally advanced or unverifiable.
- **A rebuilt thread pays that cost again.** When the conversation no longer matches
  the CLI thread — a retry, a regenerate, an edited message, or a compaction — the
  route starts a fresh CLI thread and sends the whole conversation into it, because
  the alternative is answering inside turns the session no longer has. The old
  managed thread is never deleted or archived: after a successful replacement it
  is retired to the scope's history group only when this process has clean
  evidence for its exact completed turn, the thread is eligible and the display
  RPC is positively read back. Failed, cancelled, externally changed or unknown
  cases leave the threads alone as the reader's conversation; when a managed
  placement record exists they are reported as unresolved. Legacy bindings have
  no managed placement record, remain usable and are never retroactively managed
  or reported. Expect a slower first token and one extra fixed prompt pass on
  rebuild turns; ordinary follow-up messages are unaffected.

- **Display management is committed-only and conservative.** A fresh managed chat
  candidate is staged in `<threadSection> · 历史` before its first turn, but is
  promoted into `threadSection` only after the complete answer has been delivered
  and the binding plus placement intent has a durable exact ack and readback.
  Scope changes, user moved/renamed groups, ambiguous same-name sections, failed
  turns, cancellation and unknown RPC outcomes never authorize a move or delete;
  once a managed placement record exists they stay in place with pending and/or
  unresolved records. A first-turn failure or cancellation before any managed
  placement exists, and legacy bindings, simply remain untouched without such a
  record. Auxiliary purposes and sessionless ephemeral calls never take a
  binding, session gate, pool slot or placement record. Setting `threadSection`
  to an empty string disables display management while ordinary binding reuse
  continues.

## What the CLI does with the conversation

Two consequences of running through `codex` are worth knowing before you use the
route:

- **The CLI persists the thread.** An ordinary chat request that carries a session id
  opens a non-ephemeral CLI thread; auxiliary-purpose calls are ephemeral
  even when they carry the same session id and do not touch that chat thread or its
  binding. For ordinary chat the conversation is stored under `~/.codex/sessions` and
  shows up in `codex resume` alongside the reader's own CLI sessions. Those
  records stay until the reader explicitly deletes them: this route never deletes
  or archives them automatically, and they are not pruned with the DSH session.
  Failed candidates and historical groups may therefore remain visible in the
  Codex app; where a managed placement record exists the plugin reports them as
  unresolved rather than hiding them, while first-turn failures/cancellation
  without such a record and legacy bindings carry no unresolved report.
- **One ordinary chat turn per session id at a time.** A second ordinary chat request
  for a session that already has a turn running is refused rather than queued, so the
  answer is never split across two threads. Auxiliary-purpose calls branch before this
  gate and never share it. Parallel work needs distinct session ids or auxiliary calls.
- **Auxiliary and sessionless requests always use fresh ephemeral threads.** Auxiliary
  calls (a generated session title or compaction, for instance) are ephemeral whether
  or not they carry a session id, and never take a chat binding, session gate, pool slot
  or display placement and are not grouped. Ordinary chat without a session id also
  starts a fresh ephemeral thread and pays the cold prompt cost; it follows the chat
  path and its cancellation semantics, but does not persist a resumable binding.
- **The reader's own instructions are injected.** When `$CODEX_HOME/AGENTS.md`
  exists, the CLI adds it to every request as user-role instructions — not at the
  very front of the prompt, but after its own developer instructions and before the
  request itself. `instructionSources` lists the file. This bundle already passes
  `project_doc_max_bytes=0`, which removes repository instructions found in the
  working directory but does not remove this one, so answers here are shaped by
  those global instructions; this bundle adds only its projected route and subagent
  contracts on top.

## Prompt projection and helper requests

- **Normal chat context is projected by structure, not by phrase matching.** Leading DSH
  system sections are reconciled as `active/retired/reset` state. Instructions for DSH
  tools, CUA, PTC, workflow/skills catalogs, timeline planning, delegation-depth runtime
  guidance (`tool:subagent:depth` / `tool:subagent_fork:depth`) and other capabilities this
  route cannot call are omitted; file-reference, deliverable-link and team-policy text is
  replaced with route-safe constraints; unknown sections remain verbatim. By default the
  seven recognized third-party profile system sections (`dsh-purge`, `dsh-purge-tail`,
  `dsh-purge-boost`, `dsh-purge:probe`, `dsh-purge:post`, `dshpg-capabilities`,
  `agent-teams:usage`) are omitted; enabling `injectThirdPartyProfile` restores them
  verbatim. A fixed route-capability note is appended once to the resulting base prompt.
- **Third-party profile injection is opt-in and request-scoped.** The switch is read once
  per normal chat request before the first await and defaults to off; helper requests keep
  their independent contract. Unknown/similar names, `dsh-im:*`, official sections and
  already-dropped sections (tools, CUA, PTC, skill catalogs, delegation-depth runtime) are
  never changed by the switch. Turning it on/off changes projected base/digest when a
  recognized third-party section is present, and rebuilds through the normal lifecycle only
  when the effective projected base changes. A history retaining a controlled mid-system
  update ignores that update in projection while off, then rejects with `INVALID_REQUEST`
  before any RPC when enabled, leaving the history and binding unchanged; switching off
  again continues normally. Projection policy version and storage containers are unchanged.
- **Subagent identity and duties survive.** A real subagent Session's identity template is
  read only through the strict known format; invalid or missing templates fall back to a
  generic delegated-task contract without guessing names. The route keeps the distinction
  between delegated work, agent/team messages and host completion notices, and never copies
  permission claims from prompt text. Real policy comes from each turn's sandbox request.
- **Current environment and dynamic facts are turn-scoped.** The current working directory,
  actual file policy, network restriction and approval limitation are sent in a short
  `<system-reminder>` at the front of `turn/start.input`, not in base instructions or the
  binding digest. Runtime-context snapshots and sampled time reminders do not enter the
  projected semantic history; only effective changes after the committed assistant are
  delivered on an append, while a new/rebuilt thread receives the latest effective state
  once. Old environment reminders already written into a Codex thread remain part of that
  CLI thread's own history.
- **No-task tails are refused early.** A request whose fresh tail contains only
  runtime/time/agent-instructions/skill-catalog/PTC reset or compact checkpoints is refused
  with `INVALID_REQUEST` before any server start or RPC. Fresh actionable agent/tool-job
  notices, team/agent messages, subagent-settled notices and ordinary user text continue to
  start or continue a turn. Malformed runtime snapshots end stale structured state and
  require a safe rebuild (unless the request has no actionable task at all).
- **Bindings keep the v2 container but use a projected frontier digest.** The on-disk
  binding fields and placement ledger are unchanged (`FORMAT_VERSION=2`); the frontier hash
  uses the projected `history:v3` semantic messages and policy version. Filtered-only
  prompt/tool/catalog changes no longer change the digest; real conversation edits, tool
  results, retained rules or compaction checkpoints still trigger a verified rebuild.
  Existing v2-digest bindings remain loadable and resume/verify, then rebuild safely through
  the normal placement lifecycle; no old thread is deleted or archived.
- **Auxiliary calls preserve producer prompts and are read-only.** Session-title,
  auto-review, timeline-report, compaction and unknown-purpose helpers keep their own
  system/messages and output contracts, run on fresh ephemeral threads with a read-only,
  no-network sandbox and the current-turn environment note, and never take chat bindings,
  locks or placement records. Compaction prompt trimming is not enabled in this release;
  all producer text is passed through unchanged.
- **The DSH context-usage breakdown is not the Codex request.** DSH's built-in
  `token-meter` estimates `systemTokens`, `toolsTokens` and `messageTokens` from the raw DSH
  session surface and request header (fixed character-density heuristic). For
  `codex-cli-work`, that includes DSH tool definitions and skill-catalog messages which the
  adapter omits, and raw third-party profile sections (of which only the seven recognized
  names are omitted from the request by default; enabling the switch sends them verbatim);
  it therefore does not describe what was sent to OpenAI. In a real Terra (`gpt-6.1-terra`,
  low) subagent check on 2026-12-17 — a **historical measurement taken before the v0.1.4
  third-party switch existed** — the DSH panel heuristics showed about 16.8K system tokens
  (raw DSH system 71,261 bytes), 21.1K tool-definition tokens (75 DSH tools that were
  **not** forwarded) and 3.4K skill-catalog tokens (also not forwarded). The actual Codex
  rollout at that time had 47,582 bytes of projected `baseInstructions`, and Codex reported
  `inputTokens` 22,368 (cold) / 22,493 (warm), including Codex's own native prompt, tools
  and thread history; these are not the post-filter figures with the seven recognized
  third-party profile sections omitted by default. Treat DSH's breakdown as a raw
  DSH-side estimate, not actual provider usage; v0.1.4 does not modify the system
  `token-meter`; third-party profile injection defaults off and can be enabled in Settings.

## Requirements

- `codex` on `PATH`, or an absolute path set in the plugin configuration.
- An existing CLI sign-in (`codex login status` reports it). This bundle never
  signs in, refreshes, or stores credentials.

## The model list

The v0.2.3 settings page is a single-column **Flat Ledger**. There is no Save, Revert or
form-wide draft state: Profile and model switches commit on click through the Host settings
service; the CLI text is a local draft that commits on Enter or blur, and a typing pause
alone writes nothing. Profile shows its own pending state and each field keeps localized
errors/retries separate; model switches update optimistically and roll back a rejected write
to the last confirmed snapshot without rendering a separate pending label. Unknown outcomes
are reconciled by re-reading the document before retrying. The page is used in light/dark themes,
at desktop and narrow widths, and from the keyboard. The public header and exact
`当前插件版本 v0.2.3` / `Plugin version v0.2.3` span render in loading, ready, failure and
read-only states. The Profile switch, CLI input and model group carry per-instance
`aria-describedby` links to their help text.

- **Agent is execution-only here.** `codex-cli-agent` publishes no public model list, so it
  is absent from the ordinary selector and cannot be chosen from that menu. Fixed delegation
  still resolves its strict configured model. The reserved id (and any route with
  `mode: 'agent'`) is treated as non-public by the settings page too.
- **One switch per model; no All/Custom controls.** `models: []` means unrestricted: every
  current model is on and models added later default on. A non-empty array is an explicit
  allowlist. Turning a model off from `[]` writes the complete available catalogue minus that
  id; turning a model on from an explicit set normally appends it. At least one confirmed
  available model must remain: the last such switch is focusable but `aria-disabled`, with
  the localized reason linked by `aria-describedby` and a handler guard for mouse/Space/Enter.
  Removing the last historical id from an explicit list is refused rather than writing `[]`.
- **Normalization to `[]` needs an enable proof.** Re-enabling a model normalizes back to
  unrestricted only when the user actively enables it, a trustworthy complete catalogue for
  the same routes/CLI/refresh-token generation is present, the pre-action explicit baseline
  plus that id equals the complete catalogue exactly (no ids outside it), there is no foreign
  lift/recovery/marker cleanup pending, and the fresh snapshot still matches the baseline.
  The intent carries `{action:'enable', id, baseline, contextKey, generation}` through the
  controller and every conflict/manual retry. A stale or unverifiable proof cancels the
  write with zero mutations and is never downgraded to a different explicit target. Mount,
  refresh completion, external sync and cache never normalize by themselves. Because `[]`
  also opts into future models, re-enabling every available model means later additions
  default on. The symmetric `[] → explicit` disable intent carries `{action:'disable', id,
  contextKey, generation}` and is accepted only while the target equals the same complete
  catalogue minus id.
- **Inventory and evidence are separate.** The displayed rows come from a stable inventory
  per routes/CLI context (`localStorage` key `dsh-codexcli.catalogue.v2:<context>` is only a
  display cache). Ordinary switches never shrink, sort by state, add a loading row or drop
  focus; a disabled model stays OFF in place. Under `[]` an id is shown ON only when it is
  in the last confirmed available set; a historical row outside that set stays in place OFF
  and non-operable (“当前不可用” / “Currently unavailable”). In explicit mode a cached model
  can be explicitly re-enabled without becoming confirmed; it does not disarm the
  last-confirmed-available guard until a complete read confirms it.
- **Catalogue read policy.** Mount performs one initial read (`[]` complete; explicit
  filtered). Ordinary switches, successful ACK events and Profile edits do not reread the
  catalogue. An external `[]` without complete evidence, or an explicit selection with
  unknown ids, triggers a silent read. Route/CLI changes and a changed refresh token clear
  evidence and stale model write errors/retries and reread; ordinary same-field ACK revision
  bumps do not invalidate evidence. A failed read keeps the inventory and selection,
  invalidates confirmation, locks switches and shows a concise failure; it does not write
  `[]` or clear the user's selection.
- **Fetch available models is verified, not just awaited.** Refresh first writes a recovery
  marker, then lifts with `models: [] + new refreshToken` (only the token when already `[]`),
  waits for the Host to really re-probe the CLI, restores the previous selection and clears
  the marker. A full candidate is only committed after a fresh describe proves the Host was
  still unrestricted with the same routes/token and the same revision as before the read;
  a changed revision with a final `[]` (an external `[A,B] → []` ABA) triggers one bounded
  reread, then partial evidence or failure. A candidate whose fresh describe fails or whose
  token/context differs is reported as a failed catalogue, never as success. Suspicious
  filtered results are at most partial evidence and never overwrite a trusted complete
  inventory. Internal two-axis `RefreshOutcome` facts (`catalogue`, `selection`,
  `recoveryRequired`, optional failure reason) remain for correctness, but normal outcomes
  are not rendered as banners. The visible note shows one current fact: “新模型也会自动启用。”
  for `[]`; “关闭的模型不会出现在对话的模型列表中。” for complete explicit evidence; “获取
  可用模型，查看其他选项。” for partial evidence; route/read-only/failure instructions replace
  the same fixed slot by priority. Success is silent visually and only announces the fixed
  count from that active complete fetch (“模型列表已更新，共 {n} 个。”); a later filtered read
  or token/selection change cannot recompute or resurrect that count.
- **Errors are local, concise and executable.** The fixed model note distinguishes: unresolved
  recovery (“模型设置尚未恢复，请重新获取。”); a fetch that never applied (“未能获取模型，请
  重试。”, with lock/storage-specific wording when known); catalogue failure (“获取失败，请
  检查 Codex CLI 后重试。”); explicit write rejection (“未能保存模型设置，请重试。”); conflict
  or external context change (“模型设置已在别处修改，请重新选择。”); uncertain outcome (“暂时
  无法确认模型设置，请稍后再试。”). Field-level inline Retry is shown only when the visible
  error is a write error, a retry target exists, evidence is valid and the retry is currently
  executable; fetch failures retry through Fetch available models. A newer write error clears
  an older fetch failure; write errors/retries from an old CLI/route/token context are revoked,
  while a context-conflict from the current write stays announced. The assertive alert merges
  and de-duplicates the current model error with other field errors. Fetch available models and the Profile/CLI inline retry buttons reuse the native
  outline-button recipe (28 px high, 12 px/18 px type, 8 px radius, transparent fill, inset
  hairline from `--dsh-button-outline-color`, native hover/active fill, 0.4 disabled opacity);
  model switches use the theme ON/OFF tokens. `aria-busy` is placed only on the
  refresh button, never on the model group or note.
- **Refresh is a cross-tab critical section.** Refresh requires Web Locks; without it the
  button is disabled with the real reason and coordinator entry points write nothing. The
  lock spans lift, probe and restore. While waiting/running, model editing is disabled,
  Profile remains writable, CLI writes are deferred, and the busy button stays focusable with
  `aria-busy`/`aria-disabled`. A passive tab protects a foreign lift, waits on the same lock
  and, after the new token generation is restored, silently re-confirms before unlocking;
  leftover markers are never allowed to override a non-empty explicit selection. Normalized
  `[]` writes also require durable marker invalidation (`ensureExplicitAllSafe`) and are
  refused until removal/tombstone succeeds.
- **Interrupted or legacy refreshes recover safely.** On startup and when writable access
  returns, the page checks a fresh snapshot against the local marker. Recovery restores only
  when namespace, writable state, revision, full numeric token and explicit `modelsOrigin`
  match; refresh recovery never overwrites foreign tokens, unset/dynamic (`__jsExpr`) model
  config or non-empty foreign selections. When a restore resolves without a catalogue read,
  the page keeps rows/selection, drops stale evidence and silently confirms once before
  unlocking. v0.2.2 legacy markers (`dsh-codexcli.pending.<ns>`, including fractional tokens
  and an All-mode empty array) are decoded conservatively; a well-formed marker for another
  token is ignored. Completed markers that cannot be removed are replaced with a
  non-recoverable tombstone; if storage refuses both, normalization to `[]` remains blocked.
- **Unknown results and CLI changes.** Unknown transport results are reconciled by a fresh
  describe instead of blindly replaying a write. `codexBin` changes take effect immediately,
  restart the app-server and invalidate the old CLI's catalogue cache; a cold or corrected
  CLI starts its app-server and reads its first catalogue inside one shared waiting budget
  (6 s total by default). The 6 s bounds how long the settings read waits, not a guarantee
  that the CLI starts within 6 s; on timeout the read reports catalogue failure and a later
  call may retry.
- **One DSH session stays one conversation.** The route keeps its thread binding after
  the conversation goes quiet: the next turn resumes that same codex thread instead of
  starting a second one, so the Codex app shows one conversation and the prompt prefix
  stays warm. `idleRecycleMinutes` (default 60) is how long a binding is trusted without
  a check; past it the route re-attaches once, checks the latest CLI turn, and starts a
  fresh thread if the old one is gone, was advanced externally, or the latest turn is
  unverifiable; the old thread is left alone. Idle time alone never discards the
  committed binding. `maxThreads`
  (default 32) bounds only the local in-memory cache; the least recently used local
  entry goes first, a session whose turn is still running is never dropped, and the
  durable binding remains for cold restore. Only a cold-restored/resumed binding runs
  the latest-turn check: a hot in-memory binding appends directly without polling the
  CLI's latest turn. This release assumes a single plugin instance and single writer,
  so a turn another Codex client appends to a hot thread may not be noticed; once this
  route appends, its own turn becomes the latest record.
- **The bindings outlive the process.** They are kept atomically in
  `~/.dsh/codex-cli-bindings.json` — the thread id, pre-assistant frontier count,
  SHA-256-derived history/answer fingerprints, last completed turn id and last-used
  time, plus a shared placement ledger with per-scope sections, pending promotions and
  retirements, unresolved issues and in-flight journal tokens. Every accepted commit
  is flushed immediately with an exact durable ack; failed or unknown acks do not
  advance local or presentation state and are fenced across adapters. No transcript
  plaintext is stored. Fingerprints can still confirm a short guessed prompt if the
  file leaks; a separate-secret HMAC is future work. A restored v2 binding is checked
  against the CLI's latest turn id/status before appending; a mismatch, unreadable
  thread or unverifiable answer starts a fresh thread from the full transcript and
  leaves the old one alone. Legacy v1 records are ignored rather than migrated, and
  legacy v2 bindings remain usable without being retroactively managed. Malformed or
  unknown placement data is preserved read-only while management is disabled. The
  `maxThreads` memory cap only evicts local cache entries and never erases a committed
  stored record.
- **A conversation already using a switched-off model fails its next turn**, with an
  error naming the model and pointing at the settings section. The row disappearing is
  not the whole story: sessions hold their model from before the change.
- **Rows show the id**, and the display name only when it says something the id does not.
- **Switching the model mid-conversation** applies to the next answer: the CLI accepts
  a model override per turn, and this route sends it with every turn, so going back to
  the earlier model also takes effect immediately.
- **The working directory is the session's on every turn**, including into and out of a
  worktree: the resolved cwd and `[cwd]` runtime root travel with each turn. The
  configuration file's `cwd` key still selects the directory where the app-server child
  starts and the directory for calls that carry no session; a session's own workspace
  overrides both for its turns, and an invalid configured cwd is refused.
- **Thinking level** applies per model and is sent to the CLI as chosen. A level the
  model does not list is refused with `UNSUPPORTED_REASONING_EFFORT` rather than
  quietly replaced by the default, so an unsupported choice shows up as an error.
  Leaving it unset uses the model's own default, and a level already in the thread
  carries over to later turns, so a level the previous model accepted can be refused
  after a model switch — the error names the level and the model.

## Where these threads show up in the Codex app

Every conversation here runs on a real codex thread, and a codex thread is a conversation
the Codex app can list — so without help, each DSH conversation appears beside your own
work as a new conversation. The route files its threads instead: `threadSection` names a
group (default `DSH`). A candidate is first staged in `<name> · 历史`; it reaches the
configured group only after a complete successful turn commits with a durable ack and
confirmed readback. A replaced managed thread is retired to the history group only when
its exact completed turn and clean evidence are still valid and no scope/user change
intervened. Groups are created on first use and reused, and survive restarts because
they live in the CLI's own store, not in this plugin. The route never deletes or archives
a thread.

- Set `threadSection` to an empty string to disable display management and leave threads
  unfiled, which is what older versions did; binding persistence and normal conversation
  resume still work.
- Threads started before this existed stay where they are. There is no reliable way to
  tell them apart from your own conversations — the CLI records the same client name for
  both — so legacy bindings are never retroactively managed or moved. Moving them is a
  manual drag in the app.
- Failed, cancelled or unverifiable candidates remain conservatively in the history
  group or unfiled; when a managed placement record exists they are reported as
  unresolved. Scope ambiguity or a renamed/moved group pauses actions instead of
  guessing. External-turn protection applies only where this process actually verifies
  the latest turn — cold restore/resume or a retirement readback — and finds a
  mismatch; it is not a cross-client lock. A hot-bound append does not check latest
  first, so another Codex client's advancement may go undetected and this route's next
  successful append can become the new latest record. A first-turn failure/cancellation
  before a managed placement exists and legacy bindings are simply left untouched with
  no placement or unresolved record. Auxiliary and sessionless ephemeral calls are not
  filed.
- Archiving instead of grouping is not offered: an earlier probe observed that
  `thread/archive` marked the thread archived but, after unloading it, answered
  "thread not found", which the protocol layer reported as an unhandled rejection. That
  is a historical observation, not a claim about every CLI version. Grouping is **not**
  archiving: in the current desktop build, grouped threads keep `archived=0` and can
  still appear in ChatGPT's **Recents** list. DSH-delegated child-agent sessions are
  also separate ordinary persisted Codex threads without a native Codex parent
  relationship, so the desktop app shows them as ordinary entries. You can archive
  threads manually in ChatGPT if needed, but archive only threads you no longer need to
  continue, or whose recovery risk you accept; new child sessions can appear again. This
  is tracked as KI-001 in the repository's `docs/KNOWN-ISSUES.md`.

## Agent route and native activity

`codex-cli-agent` shares the same `CodexChatAdapter` lifecycle, app-server, model catalog,
binding store, coordinator and placement manager as chat, but runs with explicit agent
policy. Agent turns require the trusted DSH Session origin to be `subagent`; a known model
is required up front, automatic DSH retries are zero, and its route capability contract and
frontier digest differ from chat. Switching the same DSH session between chat and agent
therefore safely rebuilds a thread instead of appending to the other route's thread; old
threads are retained, not deleted or archived.

Command and file-change notifications become tiny display summaries keyed by DSH session,
DSH turn number (from the live agent turn-boundary projection), Codex thread and turn IDs.
The store is a plugin-owned `storageDomain`; a re-opened in-flight turn is shown as unknown
and unfinished steps as failed. The client reads summaries through a session-resource
authorized Remote, checks `origin === 'subagent'`, binds its rendered snapshot to the
current session and turn, and never renders raw command/output fields. A running snapshot is
not treated as a completed result; otherwise the summary stays hidden until refreshed.

No preset registry is required for the chat route: the bundle's optional preset/delegation
tool rows wait for `agentPresets` and do not stop `codex-cli-work` from loading. The agent
rows ship as default bundle configuration but can be overridden in a profile; the default
delegation model is `gpt-6.3-astra`.

Built-in routes are versioned (`routeDefaultsVersion: 3` in this release). v3 renames the
legacy `codex-cli-chat` entry to `codex-cli-work` rather than adding a duplicate: it updates
only the exact old default label to Work, preserves custom labels and fields, remaps the
legacy disabled id, honors routes the user removed, and persists the marker through DSH's
optimistic settings API. It also preserves the v1/v2 rule that an omitted v2 Agent default
is introduced once, while a current-version profile remains authoritative. A second start is
idempotent. Routes whose raw configuration uses `!!js` expressions for the map, disabled
list, version marker or renamed Chat route cannot be converted losslessly here; migration
warns and skips persistence without advancing the marker, while runtime still uses resolved
values. A dual-key Chat/Work conflict leaves the profile untouched and does not register the
legacy chat id. Zero-route configuration is valid and skips the Host's empty provider
directory registration.

`disabledDefaultRoutes` opts a legacy/custom profile out of named built-in defaults (for
example `[codex-cli-agent]` keeps an explicitly Work-only profile), and a profile whose raw
config omits `routes` initializes the complete canonical table before applying that list.
An explicit empty map follows the versioned legacy rule. An explicitly declared route with
the same id wins over its default. This switch only removes route registration: when the
bundle's separate `subagent_codex_local` row is still loaded, the parent tool remains listed
and a call fails with `NO_ADAPTER`; disable/override that separate tool row if the delegation
entry itself should disappear. Historical OpenAI main/subagent sessions and old model or
reasoning selections are deliberately not migrated in this development release.

## Where settings live

Three layers, in precedence order:

1. **Settings → Codex CLI.** The bundle ships its own settings section and turns off
   the generated form (`auto: false`), so this is the normal place to set the CLI path,
   which models the route serves, and the third-party profile injection switch. Cache TTL,
   idle recycle, the thread cap and cwd live in the profile configuration file. The
   routes configured in the settings snapshot are shown, not edited; this is not a
   runtime registration table. Writes are applied
   to the profile patch by the settings service with optimistic locking; rejected writes
   roll back with a localized field error, and the panel disables controls when the
   document is not writable.
   Each configured route row shows its id and display name. Known ids get one line of
   localized inline help: `codex-cli-work` is for directly selectable ordinary sessions
   with no DSH tool calls, while `codex-cli-agent` is only for delegated child sessions
   whose DSH-tool-capable parent calls `subagent_codex_local` and is hidden from the
   ordinary model menu; neither route injects DSH tools into Codex.
   Rows list Work, then agent, then custom ids; unknown/custom ids keep their own name
   without invented help, and a Work-only profile shows no fictional agent row. The panel
   treats the reserved Agent id as non-public even when an old schema materializes a
   missing mode as chat. An Agent-only profile shows the explicit delegated-only catalogue
   explanation (there is no health indicator), ignores remembered models and offers no
   catalogue refresh; a zero-route profile shows an inapplicable-catalogue message.
   The page header also shows the loaded plugin client version (for example
   `Plugin version v0.2.3`), visible in loading, ready and read-only states. The value is
   synced from `package.json` into the client bundle at build time; it identifies the
   loaded client build, not the DSH, Codex CLI or backend process version.
   Every field here commits without a form-wide Save: Profile and model switches apply on click,
   while the CLI text commits on Enter or blur. Changing `codexBin` has one deliberate
   consequence: it stops the running `codex app-server`. A turn that is already running then
   fails, saying the binary changed. For Work, DSH may retry according to its retry policy;
   the new binary starts and the conversation continues in a thread rebuilt from its
   history (see known limits). Agent has automatic retry disabled (zero), so an interrupted
   Agent turn is not replayed automatically; a later explicit request uses the new binary.
   A child that crashes is replaced the same way, on the next request.
2. **The profile patch.** `~/.dsh/profiles/<profile>/cordis.patch.yml` under the
   `llm-codex-cli` row. Note the patch dialect replaces a row's whole `config`, so a
   hand-written override must restate every field it wants to keep.
3. **The bundle default.** `cordis.patch.yml` in this package, which registers the Work
   (tool-free chat) and Agent (fixed delegation) routes out of the box.

This route appears in Settings → Models only as a row: that page's editors are
curated per adapter family (`deepseek` and `pi-ai`), so a third-party adapter gets
no editor fields there — the row says so and its apply button stays disabled.
Configuration lives in its own Settings → Codex CLI section instead.

## Configuration

```yaml
- id: llm-codex-cli
  config:
    routeDefaultsVersion: 3
    routes:
      codex-cli-work:
        displayName: OpenAI (Codex CLI) · Work
        tools: false
        serviceTier: default
    codexBin: null          # null uses PATH
    cwd: null               # null uses process cwd; sessions override each turn
    modelCacheTtlMinutes: 60
    idleRecycleMinutes: 60
    maxThreads: 32
    # injectThirdPartyProfile: false # optional; schema default is false
```

This minimal configuration registers only Work. The shipped bundle patch additionally
declares the default Agent route, preset and delegation tool; disable or remove those
separate rows if they should not load.
