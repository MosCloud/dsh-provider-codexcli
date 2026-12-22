# OpenAI models via codex CLI

Adds an OpenAI model route to DeepSeek Harness whose inference runs through the
**locally signed-in `codex` CLI** instead of a separate OAuth sign-in.

## What it does

The bundle publishes one built-in provider, `codex-cli`, backed by a long-lived
`codex app-server`. DSH sends the conversation; the CLI handles authentication.
A trusted DSH session origin, not the provider name or prompt, determines the
execution role. Both roles buffer progress and deliver one final answer after
a successful terminal turn. Automatic provider retries are disabled.

Because the request leaves through the CLI, **no new login state is created**:
no OAuth window, no second credential store, no separate refresh cycle.

## What ships in 0.3.0 (personal build)

- Tool-free chat: the model answers, it does not call DSH's tools.
- Bundle-owned DSH tool `subagent_codex_local` and `codex-agent` preset. The tool
  targets the same public provider. No DSH tools or `dynamicTools` go to Codex.
- User commands for [delegation from a Codex main session](#dispatching-from-a-codex-main-session).
- Separate ordinary and delegated answer rules, with zero automatic provider retries
  because Codex-native tools may already have executed before a failure is observed.
- Live, display-only `commandExecution` / `fileChange` summaries for main and child
  turns, then one collapsible history entry. Stored in plugin-owned `storageDomain`,
  not in the DSH session log.
- Model list, context capacity and thinking levels read from the CLI's own
  catalog.
- Per-turn token usage, as the CLI accounts for it. The current mapping subtracts cached input from inputTokens, forwards cachedInputTokens as cacheReadTokens, and keeps totalTokens from the wire `last` payload. The wire schema also permits an optional cache-write counter; its real relationship to `last`/`total` and reasoning counters is awaiting authorized multi-turn CLI samples, so no cache-write bucket is emitted yet and no claim is made that upstream never reports one. This bundle does not fetch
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
- **Late `turn/start` confirmation stays correlated.** The caller's 10 s confirmation
  deadline no longer discards a `turn/start` response at the 60 s control-RPC ceiling:
  the request is observed through the detached transport lifetime on its exact server
  instance, thread and subsequent turn id. Ordinary timeout isolates the shared child
  and keeps one cleanup lease until a matching terminal (including terminal-before-ACK),
  positive termination, or the 90 s isolation hard stop; a valid late ACK sends at most
  one `turn/interrupt`, a JSON-RPC error releases cleanup, and a malformed/no-id reply
  stays conservative until the hard stop. Cancellation and auxiliary calls reuse the
  same observer/interrupt path without isolating or acquiring the hard-stop cleanup
  token, and abandon only their own waiter at the bounded limit. Timed-out/cancelled
  turns never replay `turn/start` or commit a binding; the attempted thread stays dirty
  and rebuilds. Ordinary and detached dispatch share the same pre-dispatch guard budget
  exactly once per actual dispatch.
- **An unreadable or invalid session surface fails that request.** If a session is named
  but the harness policy service or workspace directory is missing, unknown or invalid,
  no thread or turn request is sent and the previous turn's permission is not retained.
- **A call with no session works read-only in the deployment directory**, because there is
  no session directory or policy to read. A configured `cwd` for those calls must be a
  valid absolute directory.
- **No DSH tools on this route.** The model is not given the harness's tools.
  Codex's own tools still run as described above.
- **Reverse-request policy (U1c).** Child-to-host requests receive a schema-valid declining result for command/file approval (`decision:'decline'`), MCP elicitation (`action:'decline'`) and dynamic tool calls (`success:false` with fixed message); legacy patch/exec approvals use `decision:{denied:{rejection:'unsupported'}}`. Request-user-input, permissions approval, auth-token refresh and attestation generation return fixed sanitized RPC errors; unknown methods return a legal RPC error, never fabricated success or credentials. Logger absence is harmless.
- **Contribution and candidate evidence (F5).** New contributors start from docs/CONTRIBUTING.md: Node/npm and build are required, zstd/sqlite3 only for specific probes, DSH host for host-layer probes, and no CLI login/account is needed for build plus offline checks. `scripts/lib/verify-plan.mjs` is the single schedule source; `probe/README.md` has a generated, read-only-checked index (`node scripts/check-probe-index.mjs --write` only for explicit maintenance). Candidate evidence (`npm run candidate:check -- --expected-sha <full SHA> --output-dir <new external dir>`) allows only a clean explicit-SHA Git tree, checks client/embedded runtime/tracked lib before build, independently compiles into an empty outDir to compare exact tracked sets/bytes, then runs build/typecheck and a selected offline probe subset (the complete verify --offline layer remains NOT_RUN) plus actual `npm pack`/tarball validation, writing candidate.json/md plus the actual tgz and manifest; failure is preserved as FAIL. It is separate from D1c host evaluation and is not a release approval.
- **Live probe isolation and fake-path status (F4b/F4c).** Isolated 9d roots clean only their own per-process temporary tree. The g0 `--fake-path` host arm runs production apply against recording fake CLIs (invalid paths reject `INVALID_CONFIG` with zero thread/turn dispatch). Real g0 lifecycle and 9a `--live` remain explicitly blocked/NOT RUN; 9a's isolated fake-CLI + temporary SQLite matrix is offline evidence only, not real CLI/model validation.
- **Per-session activity read barrier (10b).** Each of `AgentActivityRemote.readTurn` and the older `read` waits only the requested session's current pending tail captured synchronously after sealing any open step batch; later writes to other or same sessions do not extend that wait. Cancellation stops waiting without cancelling shared writes; after the wait the caller's authorization and the store instance are rechecked (revocation returns `remote-access/denied`, unmounted store returns unavailable). Global flush remains for release/close. Only the old `read` uses the O(N) sorted `readSession`; `readTurn` uses one map lookup and returns at most one copied record.
- **Activity summary batching (10a).** AgentActivityStore still serializes writes on one Promise chain with the same JSON domain/layout, but consecutive same-identity steps queued before I/O begins are reduced in order and written once. start/finish/flush/read seal the open batch; flush waits only writes scheduled before it. Per-event schema/byte validation rejects a bad event alone; a failed batch publishes neither records nor omittedSeen and rejects its dependent callers, while ordinary later writes continue from the last committed checkpoint. Limits remain 50 steps, 256 code-point labels, 65,536 UTF-8 bytes, and omitted IDs count once across started/completed.
- **In-turn threadSection authority (09c).** Each ordinary session request freezes normalized `threadSection` plus a process-local epoch at entry; mid-turn changes may only shrink or revoke display authority, never expand it. Closed-at-entry never takes over; DSH→Other→DSH stays revoked (conservative ABA), with the first revocation reason sticky (`display_disabled` vs `scope_changed`). Already-managed bindings still commit durably and update target/lineage, but are suspended rather than promoted or cleaned; unsent create/move tokens are discarded, already-sent moves complete by original-token readback and cannot grant clean/confirmed active state. Getter failure is non-managed; recovery advances the epoch. No persistent schema or UI change.
- **Replacement-candidate diagnostics (09b, S3).** When an already managed session replaces thread A with candidate B and B fails, is cancelled, or the consumer returns before durable success, the store may append an existing-schema `unresolved` issue `{threadId:B, generation:A's committed generation, reason:'target_not_confirmed', at}`. This is a unified "candidate not confirmed" record, not a permanent classification of failure vs cancel vs early return; it stores no body, command, raw error or path. It does not advance generation/target, move or delete threads, grant clean evidence, or auto-retry. Duplicate callbacks dedupe by candidate+generation+reason. Unknown commit results are never presumed failed; diagnostics are best-effort and never replace the original error. Old readers keep the existing schema valid and preserve the issue across unrelated commits and legal same-session appends.
- **Valid bindings do not expire from idle time (09a policy A).** Cold loads keep all format-valid persisted bindings regardless of `lastUsed` age; resuming still verifies the live thread, latest turn and digests before appending. Old `inactive`/`binding_expired` history stays readable and inert (never auto-revived). Persisted metadata therefore grows with session count; loading/caching cost grows accordingly, and explicit cleanup is a separate future feature. No automatic deletion, archival or rollback is performed.
- **Delegation is a session role.** The fixed tool requires a DSH-tool-capable parent;
  a Codex CLI parent does not have those tools. Other DSH children using this provider
  have the same delegated responsibilities. Legacy `mode: agent` routes remain child-only.
- **Agent answers are terminal-only in this version.** Commentary/partial agentMessages
  are not streamed as DSH answers. The route waits for a successful terminal turn and
  selects the final answer; commentary-only reports an error. A completed terminal with
  `itemsView:'full'` folds its complete `items` snapshot into the same itemId/phase
  evidence before selection, while `summary` (non-complete) and `notLoaded`/missing
  snapshots are not authoritative answer sources. Identical replays are idempotent,
  provable text-prefix extensions complete a truncated item, phase-unknown can be
  corrected to a known phase, commentary/partial never replace `final_answer`, and
  incompatible evidence fails the turn with `MALFORMED_RESPONSE` before text, finish or
  binding commit. Automatic provider retry is zero on every route because native
  commands/file changes may already have taken effect. This plugin does not request host
  automatic retries; CLI in-turn retry frames and explicit user retries are separate.
  Cancel is best-effort and does not roll back completed work.
- **Work answers use strict 17B progress isolation.** Work buffers agentMessage
  deltas/started/completed evidence until a successful terminal, then publishes the selected
  final body once (`block-start → text-delta → block-end → finish`). Recognized commentary
  never enters the answer; an explicit empty completed snapshot is authoritative and does
  not revive old deltas; multiple final answers choose the last explicit final. A completed
  terminal with `itemsView:'full'` merges its complete item snapshot by itemId/phase before
  selection; `summary` and `notLoaded`/missing snapshots do not supply authoritative
  answer evidence, and a full snapshot disables the lone delta-only legacy fallback.
  Duplicate/out-of-order evidence is idempotent or suffix-completed when provable, while
  an unexplained contradiction fails with `MALFORMED_RESPONSE` and commits no answer or
  binding. A lone delta-only legacy item with no completed record remains a post-terminal
  compatibility exception for non-full terminals. Consumers therefore see first text only
  after terminal completion, and failed or cancelled turns commit no partial body or
  binding.
- **Activity summaries are deliberately small.** Only command executable names and file
  change counts with states/times are stored; raw arguments, output, patches, paths and
  reasoning are omitted. Limits are 50 steps, 256 characters per label and 64 KiB per DSH
  turn. Missing/corrupt storage or a failed read degrades only the summary; answer,
  finish, binding and session recovery are unaffected.
- **Images and files reach the model only as host-assembled text.** This route sends
  text blocks only and never forwards image or file bytes. Catalogue-resolved models
  declare `inputModalities: ["text"]`, so the harness replaces images with
  `[image omitted because this model accepts text only; ...]` and files with a handle
  naming the file, its size/hash and a read-only path when the host can resolve one
  (otherwise a limitation message). A message left with only such placeholder text is
  sent as text, not rejected. Manual unknown IDs on legacy custom chat routes omit that modality
  declaration: the harness leaves image blocks unprojected, so mixed messages drop
  images and pure-image messages fail `INVALID_REQUEST`, while pure files still use the
  file handle. Unifying the fallback declaration and accepting placeholder-only prompts
  (08b) remain pending product confirmation.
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
  `codex-cli`, that includes DSH tool definitions and skill-catalog messages which the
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

The single-column **Flat Ledger** has no form-wide Save, Revert or draft.
Only the dedicated delegation pair has a separate Save button. For shared settings, Profile and model switches commit on click through the Host settings
service; the CLI text is a local draft that normally commits on Enter or blur, and a typing
pause alone writes nothing. After an explicit conflict/dependent rejection the draft is kept
with its own input (including an empty string) and an error while the Host keeps its value;
ordinary blur no longer writes that unconfirmed draft, and an explicit Enter or a new edit
is required before it can be submitted again. A queued CLI successor waits for its direct
predecessor's confirmed write; explicit rejection or an external same-field reversion cancels
dependents instead of silently overwriting. Old success ACKs may confirm a predecessor without
replacing a newer visible snapshot, but only when the confirmed CLI state still matches the
latest trusted state (unrelated field changes are allowed). Revocation invalidates older
describes/retries/ACKs; a later trusted writable snapshot may authorize new work without
reviving old intents. A plain same-value version conflict may display convergence without a
write error only for Profile/models or genuine CLI inheritance with no dependent; explicit
`base-value`, rejected/forbidden and validation failures still show their error. Profile shows its own pending state and each field keeps localized
errors/retries separate; model switches paint the persisted snapshot (never held/lifted or
optimistic state), serialize intents through the controller, disable while a model write is
pending, and use a desired-state idempotent activation derived from the painted switch. A
repeated activation of a switch still showing ON therefore cannot become a full-enable `[]`
normalization; only seeing the switch OFF and explicitly enabling the last missing model
does. Unknown outcomes are reconciled by re-reading the document before retrying. The page is
used in light/dark themes,
at desktop and narrow widths, and from the keyboard. The public header and exact
`当前插件版本 v0.3.0` / `Plugin version v0.3.0` span render in loading, ready, failure and
read-only states. The Profile switch, CLI input and model group carry per-instance
`aria-describedby` links to their help text.

- **Strict public catalogue.** Both roles use the same enabled, visible models. A
  fresh complete empty or all-hidden catalogue means no eligible model. Incomplete,
  invalid or unavailable evidence is a catalogue error, not proof of absence.
  The adapter rechecks the exact model and effort before dispatch. No model fallback.
**Current model editing (06c/8R-B).** A trusted live owner Remote catalogue enables explicit model switches and read-only re-fetch. Mount and every new connection (reconnect/reset/restart rebuilding the session) each perform one initial live catalogue read; successful same-context ACK events and unrelated external document updates—including the confirmation event after a user-initiated Profile toggle—cause no additional configuration write or background catalogue read; the user Profile toggle itself still commits its normal settings write. An external `[]` without complete evidence or an explicit selection with unknown ids triggers one silent read. The explicit “Fetch available models” action re-reads only the Remote without writing configuration. A user model-switch activation validates on demand: healthy display evidence remains operable after the local proof TTL; clicking with an expired local proof first performs a fresh read (one extra read-only Remote request) and proceeds only when context, selection, permissions and catalogue evidence match, then synchronously checks existing evidence and asynchronously re-reads the latest catalogue for the existing write validation. Each click creates one target modification intent and never flips on repeated clicks; an unrelated settings change causing a revision conflict may still be revalidated and retried once under the existing controller rule (one successful commit is not one physical write request). No background polling is used. A model write pending disables switches with visible “Saving…” and repeated activation is idempotent for the painted target. Local proof TTL expiry never disables a healthy list or shows a stale warning; real partial/stale/failed/empty/context-changed states remain disabled with an accurate reason, while real catalogue read failure or lost Remote authorization clears live rows; a non-writable settings snapshot disables editing without necessarily clearing the displayed catalogue. A write-validation read crossing local TTL with unchanged evidence succeeds; changed evidence, partial/stale, failure or revocation still write nothing. Errors distinguish read failure, incomplete/stale list, updated list, settings conflict, permission-to-save/read-only and uncertain writes; a successful re-fetch clears resolved catalogue-class errors but preserves real write errors and retry targets. Without a trusted live owner Remote the section stays read-only; Web Locks and localStorage are not prerequisites. Old pages can still generic mutate, so controlled cutover (8R-C2) remains OPEN/BLOCKED.
  **Update (06c/8R-B):** When a live owner Remote catalogue is available, the model section is no longer uniformly write-disabled. An empty real V∩E publishes no provider model rows (never ghost ids); the settings page keeps historical selected ids visible as unavailable/unconfirmed so the user can first enable a real model and then remove history. Without usable live owner evidence the read-only degraded state remains.
- **Model-switch semantics after 8R re-enables editing (retained controller design).** One switch per model; no All/Custom controls. `models: []` means unrestricted: every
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
- **Inventory and evidence are separate.** With a live owner Remote the displayed rows and
  route runtime come from its last accepted view; only the legacy fallback without that Remote
  uses the per routes/CLI `localStorage` display cache (`dsh-codexcli.catalogue.v2:<context>`).
  Ordinary switches never shrink, sort by state, add a loading row or drop
  focus; a disabled model stays OFF in place. Under `[]` an id is shown ON only when it is
  in the last confirmed available set; a historical row outside that set stays in place OFF
  and non-operable (“当前不可用” / “Currently unavailable”). In explicit mode a cached model
  can be explicitly re-enabled without becoming confirmed; it does not disarm the
  last-confirmed-available guard until a complete read confirms it.
- **Catalogue read policy.** Mount and every new connection (reconnect/reset/restart rebuilding the session) perform one initial live read (one shared task per route/CLI/token context and connection generation). Successful same-context ACK events and unrelated background/external document updates—including the confirmation event for a user-initiated Profile toggle—trigger no extra background catalogue read; the Profile toggle itself still commits its normal settings write and does not read the model catalogue. An external `[]` without complete evidence, or an explicit selection with unknown ids, triggers one silent read. Model switch activation validates on demand: healthy display remains usable after local proof TTL; an expired-proof click first re-reads a fresh catalogue and continues only when context, selection, permissions and evidence match, then synchronously checks existing evidence and asynchronously re-reads the latest catalogue for existing write validation. Each click creates one target modification intent and never flips on repeated clicks; an unrelated settings change causing a revision conflict may still be revalidated and retried once under the existing controller rule. No background polling is used. Write validation starting before or after a manual refresh coordinates same-context reads (join an existing in-flight task; write validation takes priority) without mutual cancellation; context, connection or source changes still invalidate old reads and discard late replies. A real failed read, malformed source, failed DTO or lost Remote authorization for the current request clears live-derived inventory and shows the accurate failure; a read-only settings snapshot disables editing without necessarily clearing displayed rows; failed DTO/throw crossing the proof TTL still clears. Changed evidence during validation updates the displayed catalogue and writes nothing with a catalogue-updated message; partial/stale/empty/non-ready results stay disabled with the corresponding reason; a same-evidence read crossing local TTL succeeds. A successful refresh clears resolved catalogue-class errors only; real write conflicts, rejections, unknown outcomes and retry targets are preserved. Local TTL expiry of `CatalogViewGate` revokes only write proof and no longer disables healthy display. Unknown contexts cannot use another context's `getCatalogInfo`, sync or async proof.
- **Fetch and model switches after 06c/8R-B.** With a trusted owner Remote, fetch re-reads only and model switches synchronously check existing evidence and asynchronously re-read the latest live catalogue in the same context before writing (revision-conflict retry may revalidate and retry once under the existing rule); without it, the section remains read-only degraded with zero public fallback. Public listModels publishes only the real V∩E (no ghost rows); historical settings ids are marked unconfirmed/unavailable and removed only through explicit edits, never automatic `[]`.
- **Legacy marker hint and explicit restore.** On snapshot admission (mount, pull, external event, reconnect, error finalization) the page only reads local markers and displays a non-blocking hint when the current effective settings are explicit `[]` and the matching marker records a non-empty prior scope. It never assumes an incident, never locks model editing, never removes/tombstones a marker and never writes settings automatically. Explicit restore binds revision, connection/session generation, namespace, token, marker content and target list; inside the controller's exclusive lane it re-describes and re-checks that the current value is still writable explicit `[]` and the marker is unchanged. Conflict, unknown ACK, disconnect or any change cancels that confirmation and only re-reads; the same confirmation is never migrated to a newer revision. A successful restore writes only `set models` once and leaves marker cleanup to a later design. Corrupt, completed, token-mismatched, empty-prior or unset/inherited/unknown-origin `[]` records offer no restore action.
- **Unknown results and CLI changes.** Unknown transport results are reconciled by a fresh
  describe instead of blindly replaying a write. `codexBin` changes take effect immediately,
  restart the app-server and invalidate the old CLI's catalogue cache; a cold or corrected
  CLI starts its app-server and reads its first catalogue inside one shared waiting budget
  (6 s total by default). The 6 s bounds how long the settings read waits, not a guarantee
  that the CLI starts within 6 s; on timeout the read reports catalogue failure and a later
  call may retry.
- **06c catalogue discovery without synthetic ghost rows.** A healthy CLI with no intersection between the real catalogue V and the enabled scope E now publishes `[]` rather than fabricating setting ids as available rows. The built-in `codex-cli` provider requires a confirmed model for both roles. Only legacy or custom chat routes can resolve an allowed unknown id. Legacy or custom agent-mode routes require a confirmed model and publish no public catalogue. Settings keeps historical selected ids visible as unavailable/unconfirmed and lets the user enable a real confirmed model and then remove history; it never auto-normalizes to `[]` from history removal. 08b placeholder-only acceptance and unified text-only declaration for manual/unknown legacy or custom chat ids remain pending product confirmation; known catalogue models already declare text-only and use host placeholders.
- **CLI restore provenance (rc.4).** `unset codexBin` is resolved by rc.4 `dsh-settings` to
  the inherited base value, while `dsh-config-editor` deletes the namespace override only
  when the whole config equals base. When a sibling override exists (for example explicit
  `models`), the Host therefore stores an explicit `codexBin` (or explicit `null`) equal to
  the current base. The bridge exposes base/user provenance and the controller distinguishes
  genuine inheritance (`unset`, later base changes follow) from value-level restoration
  (`effective === base` with an explicit override remaining). Normal `unset` success and a
  lost/unknown ACK whose readback changes the CLI field from a different value to the target
  base settle without false `unexpected-response`; the page labels the latter as still
  explicit and not following upper-layer changes. A different explicit value, a pre-write
  concurrent edit, or a revision-only/irrelevant change with unchanged CLI evidence is still
  rejected/conflicted. When the Host explicitly returns `settings/conflict` and readback is
  still an explicit base-value (sibling override remains), the controller reports `conflict`
  instead of silently settling; only a genuinely inherited convergence or an unknown/lost
  ACK readback may settle. The same rule applies to the first write and to conflict-retry
  readback; no Host protocol or override deletion is emulated. A `settings/document-updated`
  snapshot is current-state evidence, not a successful `unset` ACK. When such an update
  arrives before the ACK while the same controller/connection is awaiting settlement of its
  current attempted restore intent (still pending in the same generation with the null
  restore target) and the readback is an explicit `base-value`, the controller only updates
  the visible snapshot and keeps the intent pending/generation so the ACK, conflict retry or
  final readback decides whether it settles or reports conflict. It must not silently
  cancel the intent or clear a newer CLI draft/error (including an empty draft typed
  while a restore receipt is pending); a newer CLI intent, revoked/read-only
  snapshot, different external CLI value or rebuilt connection/controller is not covered by
  this preservation, and an old receipt cannot overwrite it. Event-before-ACK and
  ACK-before-event both report explicit conflict with one `unset` per attempt.
- **CLI draft baseline, invalidated intent receipts and retry (R7).** The controller
  compares the complete CLI state key (effective presence/value, explicit user key
  presence/value, origin and base presence/value), so a same-text source change from
  explicit to genuinely inherited is still a field change. In the covered pending
  CLI-write scenario, an uncommitted independent draft formed before that change
  keeps its text but becomes invalidated: neither
  ordinary blur nor an immediate Enter overwrites the newer source; the user must
  edit again, which recaptures the current baseline. The same invalidation applies
  when the latest trusted snapshot arrives via a lost-ACK reconciliation read
  (first attempt or conflict retry) or a writable ACK; when an older intent settles,
  it does not advance an independent draft's baseline or clear its external-edit
  error—only a draft that truly depends on that intent advances. The committed current intent's
  own matching `document-updated` event is not treated as an external edit. When an
  external third CLI value invalidates the displayed pending intent, the active intent
  becomes cancelled and its late success, explicit conflict, unknown receipt or
  conflict-retry result cannot cancel, clear or bind to a newly formed intent. A
  predecessor rejection only affects drafts/descendants that genuinely depend on it;
  an unrelated independent draft C after surviving B still commits on blur or Enter.
  Manual retry still replays the exact original intent. For a restore-inheritance
  target (`null`), it is available only while no draft exists; any draft—including an
  empty or whitespace string—is a different target and hides/refuses retry. A string
  target matches the trimmed displayed draft, including an explicit `''` target. A
  stale retry callback is refused by the controller as well as hidden by the UI.
- **Ordinary set source changes and persistent invalidation (R8).** The same
  source-only protection applies while an ordinary explicit set is in flight:
  when the effective CLI text stays the same but the complete state moves from
  explicit base-value to genuine inheritance, an independent uncommitted draft is
  kept invalidated rather than cleared as a third external value. Invalidated
  drafts keep showing `external-edit` through source round-trips, repeated events,
  new revisions with the same state, and old success/conflict/lost ACK receipts;
  only re-editing recaptures the baseline. Settling an old intent only clears a
  draft submitted by that same intent, not an independent draft whose trimmed text
  happens to equal the old target. Re-editing an invalidated draft to the Host's
  current explicit value and submitting performs zero writes and clears the stale
  error; an inherited target still requires an explicit set to override it.
  A later genuine effective change—such as `/base` becoming `/third`, whether the
  event arrives before the ACK, after it, or the lost-ACK reconciliation read sees
  it first—clears the invalidated draft, shows the new Host value, keeps
  `external-edit`, and causes no extra write; truly same-effective source
  round-trips and repeated events still preserve the invalidated draft. The same
  snapshot admission applies to exclusive model-legacy recovery: both exclusive
  `describe()` and successful `mutate()` receipts route through the shared
  admission path, so a genuine third value read before its matching event clears
  the stale draft and displays the new value while keeping `external-edit`.
- **8R-C cutover gate.** Real isolated Chrome (same-context tabs and independent contexts) and mixed-version tests are required before closing 06b/02; see `docs/CUTOVER-RUNBOOK.md`. Until browser evidence is executed, the controlled-cutover gate remains open.
- **8R-A owner-only read-only catalogue Remote.** `codexCliCatalog.read` returns `{protocolVersion:1,snapshot}` from the current in-memory `CatalogSnapshot` only: it never spawns/refreshes/reads files and exposes no path, child, cursor, stderr or unknown fields. Authorization positively checks the actual call invocation (`this.ctx.invocation`), owner principal, service/namespace/method and empty arguments before any catalog getter; missing invocation, guests, malformed/extra arguments and cancellation are refused with zero snapshot reads. Duplicate active instances per context are rejected; disposed instances refuse reads. Service construction is independent of Agent routes/storage and of Typert availability; Gateway/resource policies remain host-owned.
- **Pagination and V/E/C separation (Step 7 kernel).** Catalogue refresh keeps the fixed 20-page hard limit (30 s shared budget): only an explicit `nextCursor:null` on or before page 20 closes complete; a further cursor on page 20 leaves `partial` and page 21 is never requested; missing/blank/non-string/repeated cursors, bad rows, conflicts and legacy `models`-only pages never grant complete evidence. Empty middle pages with explicit cursors are followed. Pure helpers in the settings kernel separate V (complete visible rows, keyed by wire `model`), E (settings `[]` = all, explicit lists including historical ghost ids; invalid values never collapse to all) and C=V∩E; complete empty/all-hidden snapshots do not authorize range conversion. Enable/disable proofs bind action, target id, baseline, instance, routes, source epoch, snapshot generation and freshness, and are revalidated on first write, conflict retry and manual retry. The production 8R-B settings page is integrated bidirectionally with the live owner catalogue Remote as described above; the earlier 8S uniformly read-only stage is historical.
- **Catalogue identity and shared read-only snapshot.** The plugin activation owns one opaque
  `instanceId`, a normalized `configuredBin` and a monotonic `sourceEpoch`; a settings source
  change, child retirement/restart, transport close and unload invalidate old cache evidence
  even before a new child is ready (same-path content changes are detected only via a new
  child/source, not by path inspection). `ModelCatalog` binds every refresh task to source,
  child reference and snapshot generation; `snapshotGeneration` advances when an attempt
  starts or invalidates, same-source concurrent callers share one RPC sequence, caller wait
  budgets do not cancel the shared task, and a late/old result or `finally` cannot publish or
  clear a newer task. The shared `CatalogSnapshot` exposes routes from actual registered
  profiles, status (`not-ready/refreshing/ready/empty/all-hidden/partial/failed/stale`),
  `complete/fresh`, immutable visible rows (`id` is wire `model`, not a second alias) and fixed
  failure codes, without binary paths/child/cursor/stderr. `fresh` is only a complete-catalogue
  validity flag: partial results remain displayable as `status:'partial'`, `complete:false`,
  `fresh:false` while their attempt is recent, never extend the complete TTL and are retried
  in the background with capped 15/30/60 s backoff (reset by complete success, source change
  and invalidation; explicit refresh bypasses backoff). Step 6 only marks a single explicit
  `nextCursor:null` page with valid full metadata complete; complex pagination stays partial for
  Step 7. Adapter reads require a fresh complete snapshot for pending-refresh proof; Agent
  stale non-empty or refreshing caches trigger/join a same-source refresh within the shared
  wait budget and partial/unavailable catalogues return a SERVER-style catalogue error instead
  of treating the model as confirmed-absent, while an explicitly switched-off model stays
  `MODEL_UNSUPPORTED` and is rechecked after any wait.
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
  leaves the old one alone. Legacy v2 bindings remain usable without being retroactively
  managed. Strict legacy v1 files (`v:1`, four required fields plus an optional complete
  `cwd`+`mode` pair per row, mixed forms allowed, expired rows still validated) load as
  readable but empty: their old threads are never resumed, no digests/placement are
  synthesized, and their rows are dropped from the active file after the first successful
  replacement. Any malformed row, unknown version/shape, invalid UTF-8 or read failure
  blocks the whole store with a sanitized diagnostic. Before the first write to a valid
  v1 file the store creates `${bindingsPath}.legacy-v1.orig` exclusively (0600, trusted
  regular file, `wx`, sync, byte readback) and rechecks source bytes immediately before
  rename; an existing identical trusted backup is reused, while a different/untrusted
  backup refuses without overwrite. Any first-migration failure (backup, temp write,
  source change, clear rename failure, unknown outcome/timeout late failure) sets an
  instance-permanent migration fence covering all queued sessions; `isReadable()` stays
  false until writers stop and a fresh store reloads a verified file. The backup is
  retained permanently and is never auto-restored over committed v2. External writes
  during a live instance are outside this single-writer contract. Malformed or unknown
  placement data is preserved read-only while management is disabled. The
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
  Two former maintenance batch tools (`scripts/purge-probe-threads.mjs` and
  `scripts/file-existing-threads.mjs`) have been removed; users of older packages should
  stop using them. Existing threads remain under manual user management.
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

## Starting a dedicated local task

`subagent_codex_local` starts a new task using the enabled `codex-cli` catalogue.
With no saved selection the target is `gpt-6.3-astra` / Auto. Auto uses the
target model's current default, even when its parent uses the same model at a
different level. In **Settings → Codex CLI → Codex delegation**, the Owner can
choose an enabled model and Auto or a supported level, then click **Save pair**.
The Owner-only `codexCliDelegationSettings` service reads and saves one versioned
record in the current profile (`codex-cli-delegation.json`), not a shared patch.
It checks the enabled catalogue, exact level and runtime context. After a save, **Active** means
the saved revision was read back and verified by the live delegation resolver.
New dedicated tool and `/codex-cli` tasks then use it without restarting.
If a save conflicts or its outcome is unclear, click **Reload** before deciding
whether to edit again. If saved but not confirmed active, restart DSH and verify.

A disabled model remains visible as unavailable, not as a fallback. The default and last usable model
are protected separately. Before narrowing the shared range, including on retry
or explicit restoration of an old range, the page rechecks the dedicated default.
An unconfirmed read blocks narrowing, not re-enabling models. A missing tool is
identified by its registration in the Owner catalogue, not by a failed settings
request. External changes can still invalidate the selection. Re-enable the
model or save an available pair before delegating again.
Neither the main session default nor the selection of an existing child comes from this panel.

- `model` alone selects that exact ID with Auto; `reasoning_effort` alone
  applies an exact supported ID or `auto` to the dedicated default model.
  Supplying both overrides both, once. Never pass a provider or preset.
- Explicit selection must match the host's allowed routes. When selection is
  off, only the current parent route is eligible for an explicit request.
  The normal fixed call is separate. Depth, concurrency and tool access still apply.
- A missing default, incompatible level, unreadable record or unverified
  catalogue stops creation. Check enabled models, refresh the catalogue or
  specify a valid permitted selection. No silent fallback or automatic resend.
- If shared settings disable or replace the built-in route, the tool may
  remain visible until DSH reloads, but it rejects new tasks immediately.
  To use it again, restore the built-in route and reload DSH.
- Existing children use their own session choices. Ordinary DSH delegation
  does not use this default. A Codex CLI parent does not receive DSH tools.

Restart DSH when replacing the legacy tool. The bundle keeps the row ID
`tool-subagent-codex-local` but changes its module to
`dsh-provider-codexcli/delegation`. The upgrade respects effective overrides
qualified by the old module name, including those from later bundles. Do not
run old and new registrations side by side. Ask the owner to check any old
overrides and the factory selection before removing overrides and restarting.

## Dispatching from a Codex main session

Use the DSH composer in an online main session with the built-in `codex-cli`
model selected. These are **user commands**, not instructions parsed from chat,
attachments or model output. Each submission asks for one new child.

```text
/codex-cli Review this branch
/codex-cli --model gpt-6.3-astra --effort auto --label "Tests" -- Check the failure cases
/codex-cli 使用模型 gpt-6.3-astra、推理强度 auto -- 检查异常处理
/delegate --provider PROVIDER_ID --model MODEL_ID -- Review the design independently
```

- `/codex-cli` uses the dedicated tool and the same selection rules as above.
  The Chinese prefix `使用模型` requires a nonblank model name or ID. The effort
  clause is optional. A blank name is rejected, not replaced by the default.
  Use `/codex-cli -- ` before literal task text starting with flags or `使用模型`.
- `/delegate` requires a different provider ID and a model allowed by DSH. It
  uses the parent's native local `subagent` with model selection, not the Codex
  preset or dedicated defaults. Replace both placeholders. Optional `--effort`
  accepts a supported ID or `auto` (target default).
- Prefer exact model IDs. A unique full display name is also accepted; quote
  values with spaces. Separate options from the task with a standalone `--`.
  Everything after the separator and one whitespace character is task text,
  including line breaks. Attachments are not accepted. Use `--label` to choose
  the title shared with the parent; otherwise the first nonblank line is used.
  Titles are limited to 64 Unicode characters. Avoid sensitive titles.

You need permission to run commands in that session. The scoped tool, approvals,
model policy, depth and capacity limits still apply. On DSH 0.3.0-rc.4 an approval
request needs an open turn; a command requiring approval while idle is rejected.
Unavailable tools do not fall back to another route. If a command name is already
taken, the plugin leaves it to its existing owner.

An acceptance receipt identifies the child, not its outcome. A lost receipt can
still mean a task started: check the child list before submitting again. The plugin
never resubmits automatically. DSH delivers child messages and settlement notices.
The parent sees the original short title and task name alongside a matched notice,
including on continuation. A message is not completion. Sending one before finishing
can cause two parent turns; DSH may then omit the closing answer. Busy parents may
receive multiple notices together. Offline delivery is not guaranteed; inspect the
saved child session.

## Changing a session's model

In a main session or a continuable child, use the model menu at the bottom
right of the composer. Choose a model, then choose a reasoning level if the
model offers one. The `/model` popup selects a model, not a reasoning level.
In DSH 0.3.0-rc.4, switching models through the menu leaves the level unset;
`/model` can save the new model's default level explicitly. Both can show the
same level. The picker shows the current choice, not what an earlier or
already running request used. One-shot child records are read-only.

Child changes apply to that child alone. In a main session DSH also attempts
to save the choice as the default for new sessions. This is host behavior,
not a separate Codex delegation setting. Changing the model or level does not
by itself require a new thread. Switching providers can require rebuilding
the thread from the conversation history.

If the saved model is unavailable, the picker may ask you to select a model.
Retry a failed catalogue load, re-enable the model in Settings, or pick another
available model. There is no automatic substitution. If a switch fails with
`MODEL_SWITCH_COMPACTION_FAILED` and “no context capacity”, DSH could not verify
the target's context window before dispatch. Choose a model with known capacity.
**Check pending messages before resending:** in a main session DSH can keep the
unsent input queued and process it first on the next send.

## Session roles and native activity

Ordinary and delegated turns share the adapter, app-server, catalogue, binding store,
coordinator and placement manager. During execution the adapter keeps the same session
identity and rechecks the workspace and policy after asynchronous waits. A missing
session is not a sessionless call. Only `subagent` uses the delegated role and answer
rule. A structured host replacement of an active model persona can update the base
when switching providers; arbitrary mid-history instructions are still rejected.
Sessionless and auxiliary requests are ephemeral and read-only, with no activity.
Old threads are not deleted or archived.

Command and file-change notifications become tiny display summaries keyed by DSH session,
DSH turn number (from the live agent turn-boundary projection), Codex thread and turn IDs.
The adapter captures the original Session and any confirmed open turn before waiting.
A late CLI acknowledgement cannot attach activity to a newer turn. Without an initial
turn number the adapter skips collection. It rechecks ownership before delivery and
commit: a stale execution cannot report success or promote a binding or placement.
If ownership changes after finish was delivered, the adapter skips the commit.
The store is a plugin-owned `storageDomain`; a re-opened in-flight turn is shown as unknown
and unfinished steps as failed. The client reads each visible turn through the session-authorized
`codexCliAgentActivity/readTurn` Remote. The input dock watches a running Codex turn
only while the page is visible and connected. The local timer adds no requests.
The first read is immediate, then at least 520 ms after the last response.
Reads coalesce by session and turn and serialize per session. Hidden, ended,
disconnected or replaced turns discard late replies. Unavailable or denied reads
stop live updates; they do not interfere with execution.

Concurrent steps share the same snapshot and appear on separate lines (scroll
after three). A finished Codex execution clears the dock but does not close an
open DSH turn: a steer may start another execution under the same key. Live reads
never populate the history cache. At DSH turn close the dock yields to
`conversation.chat.turnTail`. The visible historical row can read the latest
execution once, never treating a running record as final. No steps means no empty
card. Neither raw output nor drafts, paths or step lists enter parent notifications
or model history. Both main and child turns retain their own final answer rules.
The fixed tool requires the preset registry and a verified stock
provider; a missing preset registry does not stop the provider from loading.

### Route configuration upgrade

`routeDefaultsVersion: 4` merges only known factory tables: v1 Chat, v2 Chat + Agent
or v3 Work + Agent. Historical Chat and Work rows may omit `mode: chat`; every other
field and the Agent row must still match. Unrelated custom rows are preserved. Missing `routes` inherits
the bundle without a new override. An empty map or a complete opt-out stays off.
Automatic persistence requires matching raw and effective settings, an eligible
profile layer, a stable revision and a verified readback. Any expression prevents
automatic writes. An expression outside the routing inputs (for example `cwd`)
does not block use of an otherwise verified default provider. A dynamic root or
routing input, a partial table, conflicting opt-outs, custom legacy fields or an existing custom
`codex-cli` ID must be reviewed manually. A matching ID is not authority to use
a custom route for fixed delegation. Legacy agent-mode routes remain non-public.

Finish running tasks, close old clients and stop DSH instances sharing the
profile before replacing the plugin. Back up the plugin and profile configuration
together, including any `codex-cli-delegation.json`. This single-user procedure
does not resolve the mixed-version public release blocker (33B / 8R-C2). An older Owner page can reconnect and modify shared settings; one
browser refresh is not proof that all writers have switched.

Give any conflicting custom provider a distinct ID and review the v4 example
below. Customized tool configuration is not retargeted automatically. After a
restart check registration, model availability, the dedicated default and any
allowlists referencing old IDs. Migration does not rewrite global selections,
saved sessions, historical bindings or threads. Reselect the model and effort
in DSH if an old provider ID is no longer registered.

To roll back, stop the new instance and restore both the old plugin and its
matching configuration before restarting. Do not expect v4 settings to be
downgraded automatically. Preserve session and thread data and check pending
task results before retrying.

## Where settings live

The dedicated pair above is separate. Shared route settings have three layers:

1. **Settings → Codex CLI.** The bundle ships its own settings section and turns off
   the generated form (`auto: false`), so this is the normal place to set the CLI path,
   which models the route serves, and the third-party profile injection switch. Cache TTL,
   idle recycle, the thread cap and cwd live in the profile configuration file. The
   routes configured in the settings snapshot are shown, not edited; this is not a
   runtime registration table. Writes are applied
   to the profile patch by the settings service with optimistic locking; rejected writes
   roll back with a localized field error, and the panel disables controls when the
   document is not writable.
   The route area shows configured IDs and compares them with runtime registrations.
   Only the verified built-in gets unified main/child help. An agent-only legacy
   profile does not get a fictional public catalogue; an empty profile can still
   open settings.
   The page header also shows the loaded plugin client version (for example
   `Plugin version v0.3.0`), visible in loading, ready and read-only states. The value is
   synced from `package.json` into the client bundle at build time; it identifies the
   loaded client build, not the DSH, Codex CLI or backend process version.
   Shared fields commit without a form-wide Save: Profile and model switches apply on click,
   while the CLI text commits on Enter or blur. Changing `codexBin` has one deliberate
   consequence: it stops the running `codex app-server`. A turn that is already running then
   fails, saying the binary changed. This plugin advertises automatic provider retry as zero
   on every route, so an interrupted turn is not replayed automatically;
   a failure after `turn/start` may have executed native commands/file changes, so the error
   asks the reader to check them before retrying. A later explicit request uses the new binary.
   A child that crashes is replaced the same way, on the next request.
2. **The profile patch.** `~/.dsh/profiles/<profile>/cordis.patch.yml` under the
   `llm-codex-cli` row. Note the patch dialect replaces a row's whole `config`, so a
   hand-written override must restate every field it wants to keep.
3. **The bundle default.** The bundled `cordis.patch.yml` registers one provider,
   `codex-cli`, displayed as **OpenAI (Codex CLI)**. Main and child sessions share its model list.
   The plugin uses the DSH session identity to determine whether a task is delegated.

This route appears in Settings → Models only as a row: that page's editors are
curated per adapter family (`deepseek` and `pi-ai`), so a third-party adapter gets
no editor fields there — the row says so and its apply button stays disabled.
Configuration lives in its own Settings → Codex CLI section instead.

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

This example shows the provider configuration. The shipped bundle also
declares the child preset and fixed delegation tool.


## CLI binary clearing and inheritance (05c)

Clearing the CLI field or entering whitespace writes an explicit `codexBin: ""` override, which means use PATH. Below the input, the current state offers a secondary “Restore base value” / “Try restoring inheritance” action that sends `unset codexBin` and never promises automatic following when an explicit base value remains; it also offers local “Cancel edit” for an unsaved draft. The four visible states are inherited (uses the upper-layer setting and follows changes), base-value (same path now, not following changes), explicit (custom path), and unknown (source cannot be confirmed; never claims inheritance but keeps available restore action). Mouse and keyboard focus transitions to cancel/restore suppress the ordinary blur commit, so cancelling is purely local zero-write and restore sends only unset instead of first saving the abandoned draft. A base-value restored result is shown only after confirmed readback, not on revoke, cancellation or a late rejection. The bridge exposes `baseCodexBin`, `userCodexBin` and `cliOrigin` to distinguish these semantics without losing field-level CAS.


## Route defaults migration (Step 11 / raw-layer conservative)

Automatic route-default migration now runs only through the raw-layer planner and a locked `configEditor.edit` attempt. Writes require a proven active profile target: non-empty absolute profile/home paths, matching document path, empty overlay paths, no home `cordis.patch.yml` (only `ENOENT` is accepted), unique entry/fiber/revision/configuration evidence, and raw/effective agreement. Any dynamic expression, shared-home/unknown target, inherited legacy Chat that `unset` would resurrect, invalid/unsupported marker, concurrent raw/inherited/override change, or identity replacement stays runtime-only with zero persistence. The pure planner may create only the missing `routes` object for approved `set` operations while preserving unrelated raw fields. After edit, full routes, disabled defaults, and target marker are re-read and compared; mismatches report failure without auto-rollback or overwrite. When the editor/profile proof services are unavailable, the plugin runs without persistence and never falls back to the old projected-settings migration.


## Zero-route activation (Step 12 / R1)

When no routes are active (`profiles.length === 0`), activation skips both the initial
`ensureServer` prewarm and the 15-second catalogue refresh timer. It does not start
the CLI, check its version or list models. Settings remain accessible, with no routes
and a `not-ready` catalogue. Without the built-in `codex-cli` route, the plugin does
not register `subagent_codex_local`. Existing thread bindings are preserved.
Profiles with active routes retain the usual prewarm and TTL refresh behavior.


## Runtime registration metadata (Step 13 / 05d)

`codexCliCatalog.read` can include `routeState` alongside the protocol-version-1 snapshot.
`registered[]` reflects adapters actually registered in this instance. Only a proven
`codex-cli` registration in chat mode carries `builtin: true`. This distinguishes a
custom provider with the same name without granting any Remote access or proving
the fixed tool's registration. `rejected[]` carries rejection reasons. The settings
page distinguishes a pending reload, a still-running provider, a rejected entry
and unavailable registration evidence.
