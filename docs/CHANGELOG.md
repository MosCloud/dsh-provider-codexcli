# Changelog

## 0.2.3

- Replaced the settings page with the **Flat Ledger** production UI and an embedded tested
  runtime. There is no Save/Revert draft: Profile, model scope/model switches commit on
  click, while the CLI path commits on Enter or blur (a typing pause writes nothing). Fields
  show per-field pending/localized errors and retry, reconcile unknown outcomes by
  re-reading, and roll back rejected writes. The public header and exact version span show
  in loading, ready, failure and read-only states; the Profile switch, CLI input and scope
  radiogroup carry per-instance `aria-describedby` help links. The legacy Section, ModelPicker,
  draft state machine and old refresh helpers were removed; the production slot registers
  the new section directly behind the existing render boundary.
- Added pure TypeScript settings modules embedded into `client.js` at build time:
  `settings-controller` (single serial writer, intent generations/baselines, optimistic
  fields, CLI draft/base, exclusive lease/draining, refresh window, model-context
  validation), `settings-refresh` (strict/legacy markers, restore decisions, two-axis
  outcomes), `settings-refresh-coordinator` (Web Locks, atomic lift, restore retry,
  startup recovery, token-bound refresh outcomes, tombstones/pending invalidation) and
  `settings-client-bridge` (exact namespace/revision/writable/origin mapping, gateway
  carrier error normalization, dynamic catalog reading). `npm run build` regenerates the
  single embedded runtime region and a read-only gate checks it is current.
- Refresh now uses a cross-tab Web Lock and a recovery marker before lifting: a Custom
  selection atomically writes `models: []` plus a new `refreshToken`, while an already-All
  selection writes only `refreshToken` (never an extra `models` write). While waiting/running, model editing is blocked, Profile stays
  writable and CLI commits are deferred until restore. Passive tabs protect a foreign lift
  from the marker, wait on the same lock and recover interrupted work; explicit All writes
  check shared storage so leftover markers cannot overwrite a deliberate selection.
  Completed markers become tombstones when removal fails, and unresolved invalidation blocks
  dangerous explicit All writes until storage recovers. Recovery never overwrites unknown
  tokens or unknown-origin/dynamic `__jsExpr` model config; this protects recovery only,
  not ordinary user edits. v0.2.2 legacy markers (fractional
  tokens and All-mode empty arrays) are decoded conservatively; stale valid legacy markers
  do not lock the page.
- Catalogue refresh is now generation-aware: `ModelCatalog.refresh()` reports whether a
  fresh non-empty snapshot committed and `invalidate()` drops stale cache/generation on
  `codexBin` changes; the settings catalogue read awaits the token-bound refresh outcome
  (even when delayed) and never reports old cache as fresh after a failure. Cold/corrected
  CLI starts share one bounded 6 s startup + catalogue wait, fail honestly with `SERVER`,
  and recover without waiting for a chat turn. Agent `listModels()` still returns `[]`
  without starting a child.
- Added keyboard and accessibility behavior: labelled radio group with arrow/Home/End and
  roving focus (with focus rescue across catalogue rereads), persistent polite status and
  assertive alert regions, localized error field names, focus-visible rings, distinct
  ON/OFF switch tokens in both themes, long model-list collapse (>12 → first 8), responsive
  container/viewport rules for 720/430 px, and context-scoped known-model cache. Added
  real Chromium + isolated DSH + fake Codex acceptance (52 checks, plus 6 real-Chromium control-style checks) covering immediate
  writes, rejection rollback, theme/viewport layouts, model-picker Work filtering/Agent
  hiding, live two-tab Web Lock refresh, recovery, reconnect, CLI A→B→invalid→A and cold
  catalogue failure/recovery. The model-scope control is now a
  native-looking segmented pill (translucent track, raised layer-1 selected pill with `elevation-soft`,
  interactive hover label) and Fetch available models / inline Retry use the native outline-button
  recipe (28 px, radius 8, transparent fill, inset hairline `--dsh-button-outline-color`, native
  hover/active fill, 0.4 disabled opacity), matching the settings header's Open config file button.

- Added offline v0.2.3 probes for controller/events, refresh decisions, coordinator,
  bridge, two-tab integration, catalogue refresh/bounded startup and real ReactDOM/jsdom
  UI (533 assertions total; 403 wired into verify), rewrote d0 source smoke/injection negative controls and migrated
  v020 Agent UI/activity/integration and model-policy regressions. `npm run verify` now
  has 38 steps; live probes still require explicit model/CLI authorization.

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
