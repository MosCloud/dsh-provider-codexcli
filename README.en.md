[简体中文](README.md) | **English**

# OpenAI models in DeepSeek Harness, through the codex CLI

Contribution and clean-environment offline reproduction: [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md).

A model route for DeepSeek Harness that serves OpenAI models over the locally signed-in
`codex` CLI. It reuses the login the CLI already holds: no second credential, no OAuth
screen, no API key.

## Three things to know before installing

**`codex-cli-work` is a model, not an agent.** It has no harness tools. It does have Codex's own
command tool, which runs under Codex's sandbox at whatever file policy the conversation is
set to. If you want a model that drives DSH's tools, use a provider route; this one answers,
and runs commands when the task needs it.

The default bundle also provides `codex-cli-agent` for a parent DSH Agent to delegate a
local Codex CLI child through `subagent_codex_local`. It **does not appear in the ordinary
model picker, search or `/model`, and publishes no models to the public catalog**; fixed
delegation still starts it with the configured strict model. The child runs under the
`codex-agent` tool-free preset and uses Codex-native tools without receiving DSH tools;
the parent model must itself support DSH tool calls. The child appears in DSH's Subagents
panel, and completed turns show a collapsible bounded `commandExecution` / `fileChange`
summary at the turn tail.

**Its work happens outside the harness.** Whatever it runs is executed by Codex's own system
sandbox. It does not pass through harness approvals, and DSH's log records the answer rather
than what ran. What the model reads travels to the model provider with the conversation.

**It does not add quota.** It connects the Codex subscription you already pay for: a second
way to spend it, not a second allowance.

The three file policies in the conversation are mapped to explicit Codex sandbox policies
on every turn, and Codex enforces them with its own sandbox. Workspace-write keeps the
session directory, `/tmp` and the app-server-inherited `$TMPDIR`, with network off and no
configured extra roots; read-only closes network too. Full access is literal: Codex can
read and write any file this process can, `~/.codex/auth.json` included.

## Install

### Choose the installation path and know the dependencies

- **Bundle (recommended, full installation):** enable the packaged bundle through the DSH plugin manager. It supplies Work, Agent, presets and fixed tools without hand-written patch entries or a manual checkout symlink.
- **Manual path (Work only):** use the profile `node_modules` symlink and the hand-written patch below. This suits deployments enabling only `codex-cli-work` without Agent, activity summaries or fixed delegation.

Self-check/development dependencies: Node.js and npm (build, TypeScript, offline probes); `zstd` (some session/Agent integration probes decompress logs); `sqlite3` (some real-CLI probes read thread databases); and an installed, logged-in Codex CLI with account entitlement (only real turns need it). Locate DSH with `DSH_BIN` or `DSH_INSTALL_DIR`; probes fail clearly when a required tool or host integration is missing. Native Windows and Linux host support is **NOT RUN (unverified)**; offline Node gates can run on a platform but do not establish native-platform support.

The **read-only registration checks** described here never rewrite or repair profile configuration; actually installing/enabling the plugin (build, symlink, Bundle enablement or writing a patch) changes the target profile or its dependencies. To judge registration, inspect raw YAML layers, the effective provider table, tool rows and presets; do not treat a `grep` count as proof.

DSH runs a linked directory as shipped, so `lib/` is committed and the gate keeps it equal
to the sources — you still have to build after a fresh checkout:

```bash
git clone https://github.com/MosCloud/dsh-provider-codexcli.git dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci --include=peer --no-audit --no-fund
npm run build
```

The lockfile uses the standard npm registry. Install directly from the default registry with the command above. To install through the npmmirror mirror, keep the lockfile unchanged and add a one-off registry flag:

```bash
npm ci --include=peer --no-audit --no-fund --registry=https://registry.npmmirror.com
```

If you still use an older lockfile whose `resolved` entries point at `registry.npmmirror.com`, add `--replace-registry-host=registry.npmmirror.com` once to map those mirror hosts to the current default registry. Do not change global npm configuration for this.

**Manual Work-only path:**

1. Make the checkout reachable from the profile:

   ```bash
   mkdir -p ~/.dsh/profiles/<profile>/node_modules
   ln -sfn "$PWD" ~/.dsh/profiles/<profile>/node_modules/dsh-provider-codexcli
   ```

2. Add this entry to `~/.dsh/profiles/<profile>/cordis.patch.yml` (`id` must stay `llm-codex-cli`; the settings panel looks up its namespace by that id):

   ```yaml
   - insert:
       - id: llm-codex-cli
         name: dsh-provider-codexcli
         config:
           routeDefaultsVersion: 3
           disabledDefaultRoutes:
             - codex-cli-agent
           routes:
             codex-cli-work:
               displayName: OpenAI (Codex CLI) · Work
   ```

In v0.2.2 a profile without `routes` first initializes the canonical Work + Agent table and then applies `disabledDefaultRoutes`; the example uses marker 3 and disables Agent to run only `codex-cli-work`, with no activity storage/Remote. Explicit empty `routes: {}` stays empty (legacy v1/v2 rules remain) and can load.

**The Bundle path** needs neither that manual link nor the patch: enable the packaged bundle in the DSH plugin manager and it supplies Work + Agent, presets and fixed tools. Do not also add the manual patch. The real leak risk is two entries sharing one adapter/runtime state, not the raw count of an ID in a file: a legal `insert` + `override` can show two occurrences of the same ID, two IDs can collide on one provider, and two inserts do not automatically register two providers. Diagnose installation from raw YAML layers, the effective provider table, tool rows and presets — not a `grep` count, not an empty Agent public catalogue, and not whether the CLI merely started.

Open the plugin's settings: it should show the **Codex CLI** page in the Flat Ledger layout.
The route configuration area lists the Work/Agent rows present in the profile and marks
them as configured; that means the settings snapshot contains the entry, **not that the
route is registered or healthy at runtime**. When a trusted live owner catalogue view is
available (complete `ready` evidence and a writable snapshot), the Models area shows the real
intersection, allows explicit switches and lets “Fetch available models” re-read. If the real
catalogue ∩ enabled scope is empty, the ordinary picker may temporarily hide that provider;
open settings, enable a real confirmed model first, then edit. Without a trusted live owner
catalogue Remote (or when evidence is incomplete/stale or the snapshot is not writable) the
section stays read-only degraded; Web Locks/browser storage are not model-editing conditions.
Mixed-version risk remains open until controlled cutover.

## First run

1. **`codex` must be on `PATH`** — or give its full path in the settings. With nvm, Homebrew
   or pnpm the binary often is not on the `PATH` a GUI app inherits; `which codex` prints the
   path to paste.
2. **The CLI must be signed in.** `codex login status` should report an account. This route
   never signs in on its own.
3. **The session's directory is where the model works.** It follows the conversation,
   including into and out of a worktree.

## Settings the panel shows

`codexBin`, the model switches and the **third-party profile prompt injection** switch. Clearing the CLI field (or whitespace) commits explicit `codexBin=""` (use PATH); below the input, the current state offers “Restore base value” or “Try restoring inheritance”, which sends `unset codexBin` and differs from an explicit empty string. rc.4 resolves `unset` to the current base value and deletes the override only when the whole plugin config equals the base: with sibling overrides (for example an explicit `models` list) the Host keeps an explicit `codexBin` (or explicit `null`) equal to the current base. The page shows four states: inherited (uses the upper-layer setting and follows path changes automatically; no restore action without a draft), matches the upper-layer path but will not follow changes (action “Try restoring inheritance”), custom path (action “Restore base value”), and source temporarily unknown (never claims inheritance; keeps available restore action). Success is shown only after actual readback; when an explicit base value remains it says “The base path was restored, but this path is still stored explicitly and won't follow later upper-layer changes.” An unsaved draft offers “Cancel edit”, which discards it locally without writing; clicking restore also suppresses that blur commit and sends only `unset`, never first saving the draft being abandoned. The working directory, catalogue cache, idle re-attach window and thread-pool ceiling live in the configuration file, because a reader would not want to change them.
working directory, catalogue cache, idle re-attach window and thread-pool ceiling live in
the configuration file, because a reader would not want to change them.

**Current model editing (06c/8R-B) conditions.**

- Display: a readable settings snapshot shows persisted `models` plus rows/route runtime from the last successful owner catalogue view. Real catalogue read failures or lost Remote authorization clear live-derived rows; a non-writable settings snapshot disables editing without necessarily clearing the displayed catalogue; partial/stale and other non-healthy states disable editing and show the corresponding reason. Natural expiry of the local 5 s client write proof no longer greys out a healthy list or shows an expiry warning: the list stays operable and a click revalidates on demand; idle time causes no background polling.
- “Fetch available models”: available when the live owner catalogue Remote exists and no fetch is pending; it only re-reads the Remote and writes no config.
- Model switches: require a writable settings snapshot, a live owner catalogue Remote and a trusted healthy view (`status:'ready'`, `complete:true`, `fresh:true`, convertible with at least one public chat route); last-available-model protection remains after local TTL expiry. Before writing, the client synchronously checks existing evidence and asynchronously re-reads the latest catalogue for validation, requiring the same instance/source epoch/snapshot generation and the same routes/CLI/refreshToken context; otherwise it writes nothing and reports the accurate reason (read failure / incomplete list / stale / updated list / settings conflict / no permission). When the local proof has expired, a click first re-reads a fresh catalogue on demand and enters the existing write validation only when the evidence matches; an expired click may cost one extra read-only Remote read. Each click creates one target modification intent and never flips direction on repeated clicks; an unrelated settings change causing a revision conflict may still be revalidated and retried once under the existing controller rule (one successful commit is not one physical write request). While a model write is pending its switches are disabled and show “Saving…”, and repeated activation is idempotent for the target the user saw; explicitly enabling the last missing model after seeing it OFF still normalizes to `[]` with the existing proof.
- Context and failure: mount and every new connection (reconnect/reset/restart rebuilding the session) perform one initial live catalogue read; same-context in-flight reads are coalesced, and write validation and manual refresh coordinate in either order without cancelling each other. Successful same-context confirmations and unrelated external document updates cause no extra config write or background catalogue read; a user Profile toggle still commits its normal settings write. An external `[]` without complete evidence or an explicit selection with unknown ids triggers one silent read. “Fetch available models” explicitly re-reads only the Remote without writing config. CLI, route or refreshToken changes immediately revoke the old catalogue generation, in-flight read, timer, inventory and write proof, so a late old reply cannot unlock the new context or overwrite newer rows. Real catalogue read failures, malformed sources, failed DTOs or lost Remote authorization clear live rows and show the accurate reason, including same-source failures crossing the write-proof TTL; a read-only settings snapshot disables editing without necessarily clearing the displayed catalogue; failed or thrown old requests superseded by a newer request epoch/refresh are discarded without touching newer rows. A write validation read crossing the local TTL with unchanged context and catalogue evidence completes normally; changed evidence, partial/stale, failures and revocation still write nothing and show the corresponding reason. A successful re-fetch clears only resolved catalogue-class errors; real write conflicts, rejections, unknown outcomes and retry targets remain.
- **Web Locks and `localStorage` are not prerequisites for model editing.** They are used only for legacy marker history hints/compatibility caches; when unavailable, old hints or caches are merely absent and a trusted live owner catalogue still permits editing. Model read-only state comes from no trusted owner Remote, incomplete/non-fresh evidence, no public chat route or a non-writable snapshot. Profile and CLI keep their ordinary writes.
- If real V∩E is empty, public discovery publishes no synthetic ghost rows and the provider may temporarily disappear; settings keeps historical selected ids as unconfirmed/unavailable so a real model can be enabled first and history removed without auto-normalizing to `[]`.

Old pages can still call generic mutate; controlled cutover remains an open release gate.

Existing new or legacy browser markers are read-only history: only when the effective settings are an explicit `[]` (All) and the recorded prior scope is non-empty does the page show a notice naming the current All scope and the recorded `[ids]`. The notice says this is history and cannot prove All was a mistake; it does not automatically restore, lock model display, or delete/overwrite a marker. Only an explicit “Restore to `[ids]`” click submits: it binds the seen revision, connection/session generation, token, marker content and target list, then re-reads and re-checks inside the exclusive write lane. If settings are still writable explicit `[]` and the marker is unchanged it writes `set models` once, never `refreshToken`. Conflict, unknown acknowledgement, disconnect or any change cancels that confirmation and only re-reads; it never retries against a newer revision. Marker cleanup is not automatic even after success; a non-empty scope hides the hint. Unset/inherited or unknown-origin `[]`, corrupt/completed tombstone, token mismatch or an empty recorded prior scope offer no restore action. `[]` without a marker is never assumed to be an incident.

An old page can still call generic mutate/lift, so mixed-version risk remains open. Controlled cutover remains the 8R-C2 release gate (currently OPEN/BLOCKED). Model read-only conditions are listed above and do not depend on Web Locks or browser storage.

The page supports light/dark themes, keyboard and screen readers (native button `role=switch`,
persistent polite/assertive live regions), long list collapse (over 12 shows 8; toggling does
not collapse it again), and 720/430 px narrow layouts.

The page header shows the current plugin version (for example `v0.2.3`), identifying the
loaded client build rather than the DSH or Codex CLI version. The value is synced from
`package.json` into the client by `npm run build`.

## Behaviour, limits, and internals

The full account — prompt cost, thread reuse across restarts, how a policy change reaches an
existing thread, what happens when the CLI dies — is in [`docs/DETAIL.md`](docs/DETAIL.md),
which is also the page DSH shows in the plugin details.

A normal chat session binds one Codex thread, whose binding and presentation state are
persisted atomically and restored across restarts. Completed managed conversations are
promoted into the configured `threadSection` (`DSH` by default); on a verified replacement
only an eligible old managed thread is moved to `<section> · 历史`, and **no thread is ever
deleted or archived automatically**. Failures, cancellation, external changes, unknown
states and legacy bindings are kept conservatively; when a managed placement record already
exists, failures/cancellation/external changes/unknown states are reported as unresolved,
while first-attempt failures, cancellation before a managed record, and legacy bindings
remain untouched with no placement record created. Auxiliary and sessionless requests do
not take bindings or participate in grouping; setting
`threadSection` to an empty string disables presentation management while ordinary
conversation reuse still works.
Legacy v1 binding files accept only strict four-field rows (or a complete `cwd`+`mode`
six-field extension, mixed in one table; expired rows are still validated and
`lastUsed=0` is valid). They load as readable-but-empty: old threads are not resumed,
no digests/placement are synthesized, and no legacy RPC is issued. Before the first
persistent write, original bytes are preserved exclusively at the sibling
`${file}.legacy-v1.orig` (0600, sync, byte readback; an existing trusted identical
backup is reused), and source bytes are rechecked immediately before rename; after a
successful replacement only active v2 rows remain. Invalid rows/versions/UTF-8/read
errors block the store. Any first-migration failure (backup conflict/permission/symlink,
temp write, source change/disappearance, rename/unknown outcome, late timeout failure)
sets an instance-permanent fence covering already queued sessions; recovery requires
stopping writers, manual inspection, and reloading a new store. The backup is retained
and never auto-restores over committed v2. External edits during a live instance are
outside the single-writer contract.
This release assumes a **single plugin instance and single writer**: hot-thread
follow-ups do not query the latest CLI turn, so concurrent or prior changes by another
Codex client may not be noticed; external-change protection applies only where a cold
restore/resume or pre-retirement readback actually verifies and finds a mismatch.

Valid persisted bindings no longer expire on idle age (09a policy A): restart verifies and attempts to reuse existing threads, while old inactive history stays inert and is never auto-revived; metadata grows with session count and explicit cleanup is a separate future feature.

`codex-cli-agent` accepts only DSH subagent sessions for ordinary requests (ordinary and
sessionless requests are rejected before RPC); auxiliary purposes remain ephemeral. The
agent model must be present and enabled in the Codex catalog; `gpt-6.3-astra` is the
explicit configurable default. Agent mode aggregates agentMessages by item ID and delivers
one determined final answer only after successful terminal completion (prefer
`final_answer`, else the last non-commentary; commentary-only is an error). DSH automatic
retry is declared as zero on every route (Work and Agent) so native tool side effects are not
replayed; a post-dispatch failure asks the reader to check changes before retrying, while an
explicit retry remains a new user operation and CLI in-turn retry frames are unaffected.
Cancellation is best-effort and does not roll back executed changes. The `codex-cli-work` route (formerly `codex-cli-chat`) uses strict 17B progress isolation: agentMessage itemId/phase/completed evidence is buffered and one selected final body is published only after a successful terminal (first text may arrive only at turn completion), recognized commentary never enters the answer, an explicit empty completed snapshot never revives deltas, and failed/cancelled turns deliver no partial answer or binding; a lone delta-only legacy item without a completed record remains a post-terminal compatibility exception. Because Agent publishes no
public model catalog, a continuable child can no longer pick a different model from the
selector menu; its current model label may appear as a prompt to choose. Fixed delegation,
follow-up, stop and activity summaries do not depend on that menu.

Native steps persist only bounded safe summaries (executable name, file-change count,
state/time and omitted count; no full arguments, output, patches, paths or reasoning) in
the plugin's own `storageDomain`, never DSH session events, with per-turn limits of 50
steps / 256 characters / 64 KiB. A session-resource-authorized read-only Remote serves the
client, which renders a collapsible `conversation.chat.turnTail` for completed child turns.
Store/read failures degrade display only and never affect the final answer, binding or
session recovery. Profiles without a preset registry keep `codex-cli-work` usable while
the optional agent rows wait for the registry.
The v0.2.2 v3 migration renames the legacy `codex-cli-chat` route to `codex-cli-work`
(rather than adding a new route): the old default label becomes Work, custom labels and
fields are preserved, disabled entries using the old id are remapped, and the marker is
written back; a second start is idempotent. Routes the user removed are not resurrected,
and dual-key conflicts or an explicit conflict on the reserved Agent id are reported or
refused without overwriting settings. This development release does not migrate historical
OpenAI primary/subagent sessions, old model selections or reasoning levels;
`!!js`-dynamic route maps or disabled lists that cannot be converted losslessly warn and
skip persistence. To remain Work-only, set `disabledDefaultRoutes: [codex-cli-agent]` in
the profile. An explicit route with the same id always wins over its built-in default.
This opt-out controls route registration only; it does not automatically unload a separately
loaded delegation-tool row.

Normal chat projects DSH-injected context by structure: unavailable DSH tool, CUA, PTC and
skill-catalog instructions are omitted, while real tasks, subagent identity/reporting duties,
project instructions, compact checkpoints and tool results are retained. Unknown custom
prompt sections stay intact; recognized third-party profile sections are omitted by default
and kept verbatim when the switch is enabled. Current cwd, file policy, network limits and changed
runtime/time facts travel in that turn's `turn/start.input` only, never in base instructions or
the binding digest; a reminder with no new task is refused before any RPC. The frontier digest
uses the projected `history:v3` format while the on-disk container remains v2; an old digest
resumes/verifies and then safely rebuilds. Thread deletion/display lifecycle is unchanged.
Auxiliary calls keep their producer prompt and run ephemeral, read-only, without network or
bindings; compaction prompt trimming is not enabled in this release.

**About the context-usage display:** DSH's built-in `token-meter` uses a heuristic over the
raw DSH session and request header. Its panel can include DSH tool definitions, skill-catalog
text and uncut third-party profile sections that this route does not actually send; those
numbers are not the request sent to OpenAI. What goes to Codex is the projected
`baseInstructions` plus the current-turn input, with unavailable DSH tools, CUA, PTC and
skill-catalog instructions removed; recognized third-party profile sections are omitted by
default (and can be enabled in Settings), while the DSH panel may still count the raw
sections. See
[`docs/DETAIL.md`](docs/DETAIL.md) for the measured Terra subagent comparison.

## Development

```bash
npm run verify -- --offline # offline layer only (no real DSH/CLI/model)
npm run verify -- --host    # offline + isolated host/fake-CLI layer (g0 --fake-path arm runs; real lifecycle/live and 9a live remain BLOCKED)
npm run verify -- --cli     # offline + real CLI non-inference checks (e0 currently BLOCKED)
npm run verify -- --help    # modes; --list lists responsibilities, both start zero children
npm run smoke             # starts a real codex child and reads its model catalogue (no model inference)
npm run upgrade:audit     # static candidate protocol audit (no repo writes, no model calls)
npm run upgrade:check     # static audit + real handshake; add -- --live for one isolated model turn (uses quota)
```

`npm run verify -- --offline` is the offline gate entry; bare verify/bare --quiet exits 2 with migration guidance. `--full/--live` require explicit `--authorized-by` and `--budget-turns`, and real live/full stays explicitly BLOCKED until shared selection gates and authorized host/CLI prerequisites are wired (Step 29) — not a real full pass. It runs the probes under `probe/scripts/`; what it cannot
see — real rendering, real DPR, a packed install — is a short manual walk in
[`docs/P2-7-MANUAL-WALK.md`](docs/P2-7-MANUAL-WALK.md), run before a release.
[`probe/README.md`](probe/README.md) explains which probes are gates and which are snapshots
of an investigation.
For a Codex CLI update, follow the `audit → review → promote` workflow and risk matrix in
[`docs/CODEX-UPGRADE.md`](docs/CODEX-UPGRADE.md).

DSH versions, local declarations and reviewed distribution tarballs are hard gates. An
installed runtime file that differs from your local copy of the reviewed upstream baseline
is reported as an informational diagnostic, because locally patching the host is normal.
Run `node scripts/check-versions.mjs --strict-runtime` when you specifically need to confirm
that the audited runtime baseline files are byte-for-byte identical to upstream.

The public roadmap is in [`docs/ROADMAP.md`](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/ROADMAP.md).
The current architecture is described in [`docs/ARCHITECTURE.md`](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/ARCHITECTURE.md),
and the document map is in [`docs/README.md`](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/README.md).

Two rules this repository keeps:

- **`lib/` is tracked and must match the sources** — see Install for why, and the gate for
  how it is enforced.
- **A behaviour change carries its assertion.** Every fix in `docs/FIX-LOG.md` records the
  assertion that would fail without it, and the probes were shown to fail before the fix.

What changed between versions is in [`docs/CHANGELOG.md`](docs/CHANGELOG.md). Internal
history — review rounds, acceptance records, the reasoning behind each protocol decision —
is in [`docs/FIX-LOG.md`](docs/FIX-LOG.md) and [`docs/archive/`](docs/archive/).
