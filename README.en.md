[简体中文](README.md) | **English**

# OpenAI models in DeepSeek Harness, through the codex CLI

Contribution and clean-environment offline reproduction: [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md).

A model route for DeepSeek Harness that serves OpenAI models over the locally signed-in
`codex` CLI. It reuses the login the CLI already holds: no second credential, no OAuth
screen, no API key.

## Three things to know before installing

**Main and child sessions share one model list.** The 0.3.0 personal build ships
`OpenAI (Codex CLI)` (`codex-cli`). Select a model directly. In a child session the
adapter retains the delegated role, regardless of how the child was created.
Both roles can use Codex-native tools, not DSH tools.

In a main session or a continuable child, use the bottom-right picker to change
the model or reasoning effort. `/model` selects a model. The picker shows the
current choice; changing it does not alter an in-flight request. A child's
choice leaves its parent, siblings and global default alone. For main sessions,
DSH 0.3.0-rc.4 also tries to save the choice as the default for new sessions.

A parent that supports DSH tools can delegate using `subagent_codex_local`.
The bundled tool uses the `codex-agent` preset. New tasks default to `gpt-6.3-astra`
and the model’s own effort (Auto), not the parent’s level. Where permitted, pass
`model` and/or `reasoning_effort` for one task. Model alone means Auto.
Dedicated delegation rejects new tasks if the model is disabled or the effort is
unsupported. Ordinary delegation uses its own selection rules. Existing sessions
keep their selection. If the selected model is disabled, the next request is
rejected rather than switched to another model. Re-enable it or select an available model.

In **Settings → Codex CLI → Codex delegation**, the Owner can choose the model and
effort and click **Save pair**. Once marked **Active**, the pair applies to new
`subagent_codex_local` and `/codex-cli` tasks without restarting. On a conflict or
uncertain save, click **Reload** before editing again. If saved but not confirmed
active, restart DSH and check again. Save a different available pair before
disabling the dedicated default. The last available model is protected separately.

**From an OpenAI (Codex CLI) main session, you can submit a task without switching models:**

```text
/codex-cli Review the current branch
/codex-cli --effort auto --label "Test review" -- Check coverage of failure paths
/delegate --provider PROVIDER_ID --model MODEL_ID -- Review the proposed design
```

The first two use the dedicated tool. For the third, substitute another authorized
provider and model; native local delegation and model selection must be enabled.
These are user commands subject to DSH tool policy, not autonomous model calls.
The title (by default the first task line) accompanies results in the parent context.
**Accepted does not mean completed.** After a disconnect, check the children before
resubmitting. See [commands and approvals](docs/DETAIL.md#dispatching-from-a-codex-main-session).

**Codex-native tools run outside the harness.** They execute in Codex's own system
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

- **Bundle (recommended):** enable it in the DSH plugin manager to install the provider, child preset and fixed tool.
- **Manual (provider only):** use the profile `node_modules` symlink and the patch below. This does not install the preset or the fixed tool.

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

**Manual provider installation:**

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
           routeDefaultsVersion: 4
           routes:
             codex-cli:
               displayName: OpenAI (Codex CLI)
               mode: chat
               tools: false
               serviceTier: default
   ```

**Do not install both ways.** The bundle needs neither the manual link nor the patch.
Check the actual provider, preset and tool registrations rather than counting IDs in YAML.

Open the plugin's settings: it should show the **Codex CLI** page in the Flat Ledger layout.
The route configuration area lists the routes present in the profile and marks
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

In addition to the separately saved delegation pair, the panel offers `codexBin`, the model switches and the **third-party profile prompt injection** switch. Clearing the CLI field (or whitespace) commits explicit `codexBin=""` (use PATH); below the input, the current state offers “Restore base value” or “Try restoring inheritance”, which sends `unset codexBin` and differs from an explicit empty string. rc.4 resolves `unset` to the current base value and deletes the override only when the whole plugin config equals the base: with sibling overrides (for example an explicit `models` list) the Host keeps an explicit `codexBin` (or explicit `null`) equal to the current base. The page shows four states: inherited (uses the upper-layer setting and follows path changes automatically; no restore action without a draft), matches the upper-layer path but will not follow changes (action “Try restoring inheritance”), custom path (action “Restore base value”), and source temporarily unknown (never claims inheritance; keeps available restore action). Success is shown only after actual readback; when an explicit base value remains it says “The base path was restored, but this path is still stored explicitly and won't follow later upper-layer changes.” An unsaved draft offers “Cancel edit”, which discards it locally without writing; clicking restore also suppresses that blur commit and sends only `unset`, never first saving the draft being abandoned. The working directory, catalogue cache, idle re-attach window and thread-pool ceiling live in the configuration file, because a reader would not want to change them.

**Current model editing (06c/8R-B) conditions.**

- Display: a readable settings snapshot shows persisted `models` plus rows/route runtime from the last successful owner catalogue view. Real catalogue read failures or lost Remote authorization clear live-derived rows; a non-writable settings snapshot disables editing without necessarily clearing the displayed catalogue; partial/stale and other non-healthy states disable editing and show the corresponding reason. Natural expiry of the local 5 s client write proof no longer greys out a healthy list or shows an expiry warning: the list stays operable and a click revalidates on demand; idle time causes no background polling.
- “Fetch available models”: available when the live owner catalogue Remote exists and no fetch is pending; it only re-reads the Remote and writes no config.
- Model switches: require a writable settings snapshot, a live owner catalogue Remote and a trusted healthy view (`status:'ready'`, `complete:true`, `fresh:true`, convertible with at least one public chat route); last-available-model protection remains after local TTL expiry. Before writing, the client synchronously checks existing evidence and asynchronously re-reads the latest catalogue for validation, requiring the same instance/source epoch/snapshot generation and the same routes/CLI/refreshToken context; otherwise it writes nothing and reports the accurate reason (read failure / incomplete list / stale / updated list / settings conflict / no permission). When the local proof has expired, a click first re-reads a fresh catalogue on demand and enters the existing write validation only when the evidence matches; an expired click may cost one extra read-only Remote read. Each click creates one target modification intent and never flips direction on repeated clicks; an unrelated settings change causing a revision conflict may still be revalidated and retried once under the existing controller rule (one successful commit is not one physical write request). While a model write is pending its switches are disabled and show “Saving…”, and repeated activation is idempotent for the target the user saw; explicitly enabling the last missing model after seeing it OFF still normalizes to `[]` with the existing proof.
- Context and failure: mount and every new connection (reconnect/reset/restart rebuilding the session) perform one initial live catalogue read; same-context in-flight reads are coalesced, and write validation and manual refresh coordinate in either order without cancelling each other. Successful same-context confirmations and unrelated external document updates cause no extra config write or background catalogue read; a user Profile toggle still commits its normal settings write. An external `[]` without complete evidence or an explicit selection with unknown ids triggers one silent read. “Fetch available models” explicitly re-reads only the Remote without writing config. CLI, route or refreshToken changes immediately revoke the old catalogue generation, in-flight read, timer, inventory and write proof, so a late old reply cannot unlock the new context or overwrite newer rows. Real catalogue read failures, malformed sources, failed DTOs or lost Remote authorization clear live rows and show the accurate reason, including same-source failures crossing the write-proof TTL; a read-only settings snapshot disables editing without necessarily clearing the displayed catalogue; failed or thrown old requests superseded by a newer request epoch/refresh are discarded without touching newer rows. A write validation read crossing the local TTL with unchanged context and catalogue evidence completes normally; changed evidence, partial/stale, failures and revocation still write nothing and show the corresponding reason. A successful re-fetch clears only resolved catalogue-class errors; real write conflicts, rejections, unknown outcomes and retry targets remain.
- **Web Locks and `localStorage` are not prerequisites for model editing.** They are used only for legacy marker history hints/compatibility caches; when unavailable, old hints or caches are merely absent and a trusted live owner catalogue still permits editing. Model read-only state comes from no trusted owner Remote, incomplete/non-fresh evidence, no public chat route or a non-writable snapshot. Profile and CLI keep their ordinary writes.
- If real V∩E is empty, public discovery publishes no synthetic ghost rows and the provider may temporarily disappear; settings keeps historical selected ids as unconfirmed/unavailable so a real model can be enabled first and history removed without auto-normalizing to `[]`.

Old pages can still call generic mutate; controlled cutover remains an open release gate.

Existing new or legacy browser markers are read-only history: only when the effective settings are an explicit `[]` (All) and the recorded prior scope is non-empty does the page show a notice naming the current All scope and the recorded `[ids]`. The notice says this is history and cannot prove All was a mistake; it does not automatically restore, lock model display, or delete/overwrite a marker. Only an explicit “Restore to `[ids]`” click submits: it binds the seen revision, connection/session generation, token, marker content and target list, then re-reads and re-checks inside the exclusive write lane. If settings are still writable explicit `[]` and the marker is unchanged it writes `set models` once, never `refreshToken`. Conflict, unknown acknowledgement, disconnect or any change cancels that confirmation and only re-reads; it never retries against a newer revision. Marker cleanup is not automatic even after success; a non-empty scope hides the hint. Unset/inherited or unknown-origin `[]`, corrupt/completed tombstone, token mismatch or an empty recorded prior scope offer no restore action. `[]` without a marker is never assumed to be an incident.

An old page can still call generic mutate/lift, so mixed-version risk remains open. This still blocks public release (33B / 8R-C2). The personal build supports a single user switching versions with DSH stopped, not mixed clients. Model read-only conditions are listed above and do not depend on Web Locks or browser storage.

The page supports light/dark themes, keyboard and screen readers (native button `role=switch`,
persistent polite/assertive live regions), long list collapse (over 12 shows 8; toggling does
not collapse it again), and 720/430 px narrow layouts.

The page header shows the current plugin version (for example `v0.3.0`), identifying the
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

The built-in provider requires an exact, enabled model and supported reasoning effort.
Refresh an unverifiable catalogue; the plugin will not pick a different model.
Both roles deliver one answer only after a successful terminal turn, excluding commentary.
Children prefer a completed `final_answer`, otherwise the last completed non-commentary
answer. Ordinary sessions retain compatibility with one legacy delta-only item.
Failure or cancellation never publishes a partial answer. Provider retries are disabled:
cancellation does not roll back actions. Check the workspace before retrying manually.

Native steps persist only bounded safe summaries (executable name, file-change count,
state/time and omitted count; no full arguments, output, patches, paths or reasoning) in
the plugin's own `storageDomain`, never DSH session events, with per-turn limits of 50
steps / 256 characters / 64 KiB. A session-resource-authorized read-only Remote serves the
client. Main and child sessions each show elapsed time and safe step labels above the
input, with concurrent steps on separate lines. Progress follows the latest execution
if you steer a running turn. At turn close, the live display disappears and the last
execution retains one collapsible summary if it had steps. This is not
token streaming. Store/read failures affect neither delivery nor binding or recovery.
The provider remains usable without the preset service.

**Upgrading.** Missing `routes` inherits the bundle; an explicit empty map stays empty.
Exact v1 Chat, v2 Chat + Agent and v3 Work + Agent factory tables merge into v4
`codex-cli`, preserving unrelated custom rows. This includes stock Work rows
without `mode` produced by older Chat upgrades. Expressions in unrelated fields
such as `cwd` prevent automatic writes but do not disable verified built-ins.
Dynamic routing, partial tables or opt-outs, customized or colliding IDs and
conflicts are not forcibly merged.

1. Let running tasks finish, stop DSH instances sharing the profile and close old
   clients. Back up the old plugin and profile configuration, including
   `codex-cli-delegation.json` if present, custom routes and tool overrides. An old Owner page could reconnect and still write
   shared settings; refreshing one page is not a cutover guarantee.
2. Give a conflicting custom provider a distinct ID, review the v4 example above,
   update the plugin and restart. Review disabled or customized legacy tools;
   confirm the factory selection before removing any overrides.
3. Check the registered route, shared model range and dedicated pair in Settings.
   Correct any mismatch before dispatching.
   Migration does not rewrite sessions, bindings or global selections. Reselect
   the model and effort in DSH if an old ID is missing, and check delegation allowlists.

**Rollback:** stop the new instance and restore the matching old plugin and
pre-upgrade configuration together. Do not rely on a reverse migration from v4.
Keep sessions, bindings and Codex threads. Check accepted tasks before resubmitting.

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
