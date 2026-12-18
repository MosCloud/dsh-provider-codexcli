[简体中文](README.md) | **English**

# OpenAI models in DeepSeek Harness, through the codex CLI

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

DSH runs a linked directory as shipped, so `lib/` is committed and the gate keeps it equal
to the sources — you still have to build after a fresh checkout:

```bash
git clone https://github.com/MosCloud/dsh-provider-codexcli.git dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci --include=peer --no-audit --no-fund
npm run build
```

The loader resolves a bundle's name from the profile, so the checkout has to be reachable
from there:

```bash
mkdir -p ~/.dsh/profiles/<profile>/node_modules
ln -sfn "$PWD" ~/.dsh/profiles/<profile>/node_modules/dsh-provider-codexcli
```

Not every profile has a `node_modules` yet, and `-sfn` makes the step repeatable when a
checkout moves.

Then enable it, one of two ways — **not both**:

- **Bundle path.** Enable the bundle in DSH's plugin manager. It applies the patch the
  package already carries, so nothing has to be written by hand — and it links the checkout
  itself, which makes the symlink above redundant (harmless, but only the manual path needs
  it).
- **Manual path.** Add the row to `~/.dsh/profiles/<profile>/cordis.patch.yml`. **Keep the
  `id` exactly as written**: the settings panel finds its namespace by that id, and a
  renamed row leaves the plugin loaded but its settings claiming nothing was found.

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

  In v0.2.2, a profile with no `routes` declaration first initializes the complete canonical
  table (Work + Agent) and then applies `disabledDefaultRoutes`. The example above instead
  uses marker 3 plus the disabled Agent entry to run only `codex-cli-work` and installs no activity
  storage/Remote. For the complete out-of-the-box setup (also adding `codex-cli-agent`, the
  `codex-agent` preset and `subagent_codex_local` tool row), use the Bundle path or declare
  the full set from the package's `cordis.patch.yml`. At the current version an explicit
  empty `routes: {}` stays empty (legacy profiles still follow v1/v2 rules), and a
  zero-route profile can load.

The package carries its own insertion of the same row. Doing both registers the route twice,
which the patch file itself warns is how one route's state leaks into another. If the bundle
already shows as enabled once the symlink is in place, the bundle path was taken — do not add
the row. After a restart, the row should appear exactly once:

```bash
grep -c llm-codex-cli ~/.dsh/profiles/<profile>/cordis.patch.yml   # 1 by hand, 0 via the bundle
```

(`grep -c` exits 1 when nothing matches, which is the successful bundle case — read the
number, do not script the exit code.)

Open the plugin's settings: it should show the **Codex CLI** page in the Flat Ledger layout.
The route configuration area lists the Work/Agent rows present in the profile and marks
them as configured; that means the settings snapshot contains the entry, **not that the
route is registered or healthy at runtime**. Actual catalogue results appear in the Models
area: a successful read shows model rows and one short state note; while fetching, the
button reads “Fetching…”, and a failure shows “Couldn't load models. Check Codex CLI and
try again.” in the fixed note slot and locks model switches. If the catalogue fails or the
public model selector lacks Work models, check the CLI.

## First run

1. **`codex` must be on `PATH`** — or give its full path in the settings. With nvm, Homebrew
   or pnpm the binary often is not on the `PATH` a GUI app inherits; `which codex` prints the
   path to paste.
2. **The CLI must be signed in.** `codex login status` should report an account. This route
   never signs in on its own.
3. **The session's directory is where the model works.** It follows the conversation,
   including into and out of a worktree.

## Settings the panel shows

`codexBin`, the model switches and the **third-party profile prompt injection** switch. The
working directory, catalogue cache, idle re-attach window and thread-pool ceiling live in
the configuration file, because a reader would not want to change them.

v0.2.3 uses a single-column Flat Ledger with **no Save/Revert draft**: Profile and model
switches commit on click; the CLI text commits on Enter or blur and does not write while
typing. Profile shows its own pending state and every field keeps localized errors/retries
separate; model switches update optimistically and roll back rejected writes to the confirmed value without a
separate pending label. Unknown outcomes are reconciled by re-reading. The model area is one
stable list with one switch per model; the All/Custom controls are gone.

- **`models: []` means unrestricted**: all current models are enabled and new models added
  later are enabled automatically. A non-empty array is an explicit allowlist. Switches
  only express this meaning.
- Turning any model off from `[]` writes “complete available catalogue − that model”. When
  a trusted complete catalogue is present and the user actively re-enables the last missing
  model so the set equals that catalogue, it normalizes back to `[]` — so after reopening
  every model, future additions default on. Partial catalogues, mount, external sync and
  cache never trigger normalization.
- At least one confirmed available model is kept: the last one stays focusable but
  `aria-disabled`, with “Keep at least one available model enabled.” Explicit historical ids
  can be removed. Under `[]`, a historical row outside the complete catalogue stays in
  place OFF and non-operable (“Currently unavailable”) and produces no error. In explicit
  mode a cached, not-yet-confirmed model can be re-enabled, but that does not upgrade it to
  confirmed.
- Ordinary switches never reread the catalogue, reorder rows, insert a hint row or drop
  focus; a disabled model stays OFF in place. A failed read keeps rows and selection and
  locks switches; a successful fetch clears stale model write errors and retries.

**Fetch available models** first records a browser recovery marker, lifts the restriction
with `models: [] + new refreshToken` (only the token when already `[]`), waits for the Host
to really re-probe the CLI and verifies the result was a complete catalogue before restoring
the selection. Selection, token or revision changes during the read (including an external
`[A,B] → []` ABA) are never accepted as complete evidence: the probe is retried a bounded
number of times, then downgraded to partial evidence or reported as failed. Success is
silent visually and only announces the updated count to assistive tech; failure shows one
actionable sentence in the fixed note. Only a real catalogue read or complete-candidate
verification failure invalidates evidence and locks switches; a fetch that never ran (Host
rejected the lift, lock acquisition failed, marker persistence failed) reports its reason,
creates no recovery obligation and does not lock an existing valid list. Refresh requires Web Locks: mutually exclusive across
tabs, blocks model editing while waiting/running, keeps Profile writable and defers CLI
commits; other tabs protect a foreign lift, silently re-confirm under the new token
generation and wait on the same lock. Interrupted refreshes are reconciled on the next open
or when writability returns; refresh recovery never overwrites foreign non-empty selections,
unknown tokens, or model configuration whose origin is unknown/dynamic `__jsExpr`. That
protection is for recovery only, not a restriction on the user's own edits. Without Web
Locks or readable browser storage the button is disabled, shows the real reason and writes
nothing.

The fixed model note shows one current fact: “New models are enabled automatically.” for
`[]`; “Disabled models won't appear in the chat model picker.” for a complete explicit set;
“Fetch available models to see more options.” when only a partial catalogue is known. Failure,
recovery and route-specific explanations replace the same slot by priority without moving
the model rows.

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
This release assumes a **single plugin instance and single writer**: hot-thread
follow-ups do not query the latest CLI turn, so concurrent or prior changes by another
Codex client may not be noticed; external-change protection applies only where a cold
restore/resume or pre-retirement readback actually verifies and finds a mismatch.

`codex-cli-agent` accepts only DSH subagent sessions for ordinary requests (ordinary and
sessionless requests are rejected before RPC); auxiliary purposes remain ephemeral. The
agent model must be present and enabled in the Codex catalog; `gpt-6.3-astra` is the
explicit configurable default. Agent mode aggregates agentMessages by item ID and delivers
one determined final answer only after successful terminal completion (prefer
`final_answer`, else the last non-commentary; commentary-only is an error). DSH automatic
retry is disabled so native tool side effects are not replayed; cancellation is best-effort
and does not roll back executed changes. The `codex-cli-work` (formerly `codex-cli-chat`)
projection, streaming, retry and thread behavior is unchanged. Because Agent publishes no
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
npm run verify            # 38 steps: typecheck, build, protocol/lifecycle and v0.2 offline probes, context projection, gates, upgrade-tool self-test, package shape, fixture digests
npm run smoke             # starts a real codex child and reads its model catalogue (no model inference)
npm run upgrade:audit     # static candidate protocol audit (no repo writes, no model calls)
npm run upgrade:check     # static audit + real handshake; add -- --live for one isolated model turn (uses quota)
```

`npm run verify` is the contract. It runs the probes under `probe/scripts/`; what it cannot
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
