# v0.1.0 repair decisions (round 2)

Status: Step 0 accepted (GPT review PASS). Baseline: `a7ee355`, clean worktree,
22 commits at HEAD before this decision record.
This record freezes the product and verification decisions that the remaining
repair steps depend on. It does not claim that the corresponding code is done.

## Scope

This release finishes correctness, safety, and verification for the existing
tool-free `codex-cli-chat` route. It does not add a DSH tool route, multimodal
input, reasoning pass-through, or new configuration surfaces.

The following were found while reviewing the repair work and are part of the
plan rather than silently deferred:

- Abort after `turn/start` has returned but before the abort listener is
  registered.
- Abort after `turn/start` has been written but before its response arrives,
  when the turn id is unknown.
- Abort after the listener is registered and an interrupt has been sent, when
  the CLI never answers with a terminal frame.
- Deleting the old thread when the replacement turn is accepted, rather than
  when it succeeds.
- Advancing durable history state when a turn is merely accepted, or when the
  consumer leaves early.
- Losing a live-session binding from the file when its in-memory entry is
  recycled.
- Falling back to the deployment directory when a session has an id but its
  surface cannot be resolved.

## D1 — Version authority

1. **DSH compatibility is explicit evidence; installed runtime bytes are a
   separate host-integrity diagnostic.** The packed Desktop ASAR does not
   contain `lib/types/index.d.ts` for the affected packages (verified for
   `dsh-llm`, `dsh-sdk-protocol`, `dsh-brand`, `dsh-settings`, `dsh-sandbox`,
   and `cordis`), so hashing declarations "from the installed app" is not
   executable. The guard checks:
   - the SHA-256 of each local declaration file;
   - the integrity and declaration-file SHA-256 of the reviewed rc.2 npm
     tarball used for comparison;
   - the installed ASAR package versions, the local/installed version pair and
     verification date;
   - by comparison only, the digests of the reviewed installed runtime/source
     files recorded in `verified-compat.json`.
   The version, declaration and reviewed-tarball checks, plus required `lib/`
   runtime entry files being present, remain hard gates. Missing records,
   changed declarations, broken tarballs, missing runtime entries or unknown
   versions fail; when they all pass the guard prints an explicit
   `type-surface verified` line.

   Installed runtime byte differences are informational by default. Local
   host patches, hotfixes or different builds of the same upstream version
   are legitimate operator choices, and byte equality is neither necessary
   nor sufficient for API compatibility. The comparison does not recognise
   markers such as `[dsh-purge]` and does not allow-list specific files: every
   same-version implementation difference is reported uniformly, and absent
   optional `src/` files are informational too. `--strict-runtime` opts into
   failing on those differences for reproducible-build CI or release checks
   that explicitly require pristine upstream bytes. The reviewed upstream
   baseline in `verified-compat.json` is not re-signed for local host patches;
   the default plugin gate instead relies on the version/declaration contract
   plus the behaviour probes.
   The fixed set covers every DSH package whose types or runtime shape this
   bundle reads. It distinguishes `dsh-sandbox` from the `dsh-sandbox-policy`
   service that supplies `sandboxPolicy`; the final list is fixed with the
   guard. `checkEngines` must read packed installations through
   `readAsarFile` rather than skipping them.
2. **Codex is pinned to `0.178.0`.** A manifest outside the generated
   directories records the CLI version, generated-file count, and a stable
   digest over sorted relative paths and file contents, covering both
   missing and newly added files. The guard compares the actual CLI version
   and the recorded schema digest, and fails when either differs. All probes
   resolve their CLI through the same source. The generated TS snapshot is
   supporting evidence, not the wire authority; the self-contained v2 JSON
   schemas are.
3. (Amended 2026-12-16) Local `[dsh-purge]` host patches are operator-installed
   customizations, not incompatibilities of this plugin. They are reported as
   runtime-baseline diagnostics and do not make the default plugin gate fail;
   strict pristine-runtime enforcement remains available explicitly.

## D2 — Binding format v2 and history identity

1. **A v2 binding is committed only after a successful turn.**
   Acceptance records a pending turn id in memory. Only a terminal
   `completed` turn whose non-empty text has been fully delivered commits
   the new frontier and `lastTurnId`. Rejection, failure, interruption,
   timeout, or a consumer leaving early marks the binding dirty and leaves
   the previous committed frontier intact. A restore first checks the
   committed `lastTurnId` against the CLI's latest turn id/status; a
   mismatch, an unreadable thread, or an unverifiable state rebuilds.
2. **The canonical domain is the history actually represented to Codex.**
   The digest covers a format-version prefix, folded system/base
   instructions, message roles, and ordered complete content blocks. It
   excludes message ids, timestamps, sources, and replay metadata. Hashing
   the flattened display text is not sufficient.
3. **The frontier has an explicit deterministic contract.**
   - Preferred model: `frontierMessageCount = request.messages.length + 1`.
     The extra entry is the single assistant message produced by this turn;
     `frontierDigest` covers the canonical history through that assistant.
     `lastTurnId` is committed with it. `lastAnswerDigest` is not needed.
   - Fallback model: `frontierMessageCount = request.messages.length` and
     `frontierDigest` covers the pre-assistant prefix; a separately stored,
     required `lastAnswerDigest` plus `lastTurnId` are checked next time.
   - The preferred model requires one real probe of the assistant message
     shape DSH persists before the canonical encoder is frozen. If that
     shape cannot be reconstructed exactly, use the fallback.
   - In both models the next request must have at least one newly appended,
     non-empty user input, and the current history must equal the recorded
     prefix followed by the exact expected assistant (when applicable) and
     only new user messages. No new user or any mismatch rebuilds.
   - A dirty binding forbids append. Crash recovery verifies the latest CLI
     turn; an old `restored` snapshot may not overwrite a newer invalid
     record. External modification or an unverifiable state keeps the old
     thread out of the automatic-delete path.
4. **No fuzzy migration or content matching.** `FORMAT_VERSION` becomes 2.
   A v1 record is intentionally ignored: first use starts a new thread,
   sends the whole transcript, and does not delete the old thread. New
   threads without a frontier also send the whole transcript. There is no
   ascending-cursor text-matching migration.
5. **Privacy is disclosed.** The binding file holds SHA-256-derived
   transcript fingerprints, not plaintext. With file mode 0600, a
   same-permission local HMAC key would not add meaningful secrecy. The
   docs will say that derived fingerprints are stored and that short
   prompts can be confirmation-tested if the file leaks; HMAC via a
   separate secret service is future work.
6. **P1-7 uses the same type and v2 is the only persisted shape.**
   `exportBindings()` and `PersistedBinding` share one type. `cwd` and
   `mode` are no longer persisted after P0-3 makes them per-turn inputs.
   `countUserMessages` and the old item-count correction are removed.
   Persistence keeps live and dormant/recycled records so a memory sweep
   cannot erase a binding from disk.
7. Tests must cover multi-user turns followed by restart, rebuild + several
   appends + restart, compaction, edited user/assistant content, repeated
   identical text, failure/abort retry, external thread changes/deletion,
   v1 migration, recycle + restart, and a field-complete
   export→save→load→import round trip.

## D3 — File policy, working directory, and network

1. **DSH is the sole authority for the files and working directory Codex
   may use.** The plugin does not mirror Codex's own sandbox config. For
   v0.1.0 the semantic mapping is:
   - `read-only`: object policy `readOnly` with `networkAccess: false`;
   - `workspace-write`: object policy `workspaceWrite`, no extra writable
     roots from Codex config, `networkAccess: false`,
     `excludeSlashTmp: false`, `excludeTmpdirEnvVar: false` (DSH's
     documented workspace-write surface includes the system temporary
     areas);
   - `danger-full-access`: object policy `dangerFullAccess`, with no claim
     that network is disabled.
   The exact wire form of the empty roots/flag fields (explicit fields
   versus schema defaults) follows the Step 2C experiments; the semantic
   choice above is frozen.
2. **Requests carry the whole policy every turn.** Each `turn/start` sends
   the resolved `cwd`, `runtimeWorkspaceRoots:[cwd]`, the complete
   `sandboxPolicy`, `approvalPolicy:'never'`, and the current model/reasoning
   effort. Step 2C found that config `writable_roots` can seed the thread's
   runtime roots and that `sandboxPolicy.writableRoots:[]` does not clear
   them; `null`/`[]` also do not restore cwd, while `[cwd]` does. It never
   sends `permissions` alongside `sandboxPolicy`. Local memory of what was
   last sent is not trusted for policy enforcement.
3. **Deliberate v0.1.0 choices are documented, not silent.** Codex config's
   four workspace-write fields (`network_access`, `writable_roots`,
   `exclude_slash_tmp`, `exclude_tmpdir_env_var`) are all intentionally
   ignored by the explicit object policy. Turning network off and omitting
   extra roots are narrowing relative to config; setting both temporary
   exclusions to false can be an **expansion**: it overrides a user's
   `true` and allows the temporary areas where Codex config excluded them.
   DSH's wording says platform temporary areas *may* be writable, not that
   both directories are always writable on every platform. The document
   must state both the permission-expanding and permission-narrowing
   effects. `config/read` is diagnostic/experimental input only and has
   no silent `false` fallback in the critical path. The arm 4/5/6
   experiments are still recorded, including what happens when `$TMPDIR`
   points to a custom directory.
4. **DSH's own additional roots are kept narrow for v0.1.0.** The service
   interface currently reads only mode and workspace root; local-plugin
   `additionalWritableRoots` are not passed. This is documented as a
   deliberate narrowing, not as parity with DSH. A faithful passthrough
   of DSH-granted roots is a separate candidate after experiments; Codex
   config roots are never a source for that expansion.
5. **Uncertain safety inputs fail the current request.** Having a
   `sessionId` with a missing surface, an unknown mode, or an invalid cwd
   terminates the request before sending `turn/start`; the deployment
   directory fallback is only for calls that have no session id, and those
   calls remain read-only. Retaining the last confirmed permissive value is
   not allowed: full access last turn followed by a resolution failure
   would otherwise keep full access. `activePermissionProfile` in the
   `thread/start` and `thread/resume` responses includes an implicit
   built-in profile, so its mere presence is not a reason to reject;
   distinguish built-in from user-defined/unknown profiles. Step 2C measured
   that an explicit per-turn policy overrides a configured default profile,
   while combining `permissionProfile` and `sandboxPolicy` is rejected;
   unsupported/unknown profile cases keep the fail-visible rule.
   `turn/start.sandboxPolicy` affects the next turn, not a command already
   running; tightening an in-flight turn requires the interrupt path and
   must be documented as such.
6. **The old resume-refresh story is removed.** Step 2C measured that a
   `thread/resume` while a thread is still attached is ignored, but resume
   after `thread/unsubscribe` (even though `thread/loaded/list` still lists
   the id) and cold-process resume apply `cwd`/sandbox to subsequent turns.
   The adapter does not unsubscribe, so its idle resume falls in the ignored
   case. It no longer
   sends `cwd`/`sandbox` as a supposed refresh, `moved` and the
   `entry.cwd`/`entry.mode` update are deleted, and DETAIL's "next
   reattach" promise is replaced by the per-turn behavior.

## D4 — Scope of newly found issues

- **Required for v0.1.0:** all three cancellation windows — response
  received before the listener, request written with unknown turn id, and
  listener registered/interrupt sent with no terminal frame from the CLI —
  plus delaying old-thread deletion until a replacement turn succeeds,
  success-only binding commits, lifecycle of reused bindings on recycle,
  and failing the request on unresolved session surface above. Each abort
  window must end in bounded time without waiting out the full idle
  timeout, send at most one interrupt, leave zero listeners, and commit no
  success state. The unknown-turn-id cleanup experiment runs before its
  implementation and checks that other sessions sharing the child are not
  harmed.
- **Must be handled explicitly:** a mid-history system message is not
  silently dropped by `flatten`/`foldSystem`; the implementation either
  includes it in the represented history or rejects the request with a
  clear limitation. An empty-text user message is not silently hidden by
  history slicing: it occupies a canonical slot or is rejected.
- **Documented limits / later work:** DSH additional-root passthrough,
  full CLI-side transcript verification if item text proves stable,
  `thread/settings/update` readback, and unified display prefixes.
  The future tool-bearing route considered at the time is no longer in the
  roadmap. Catalog cache read/parse failures currently
  have no diagnostic; add a low-priority log so missing context capacity
  is observable. These do not expand v0.1.0.

## Experimental gates before implementation

- DSH persisted assistant shape for D2's preferred frontier model.
- arm 4: object `networkAccess:true`; arm 5/6: temporary exclusions,
  extra roots, runtime workspace roots/environments, named profiles;
  arm 7: cold-process resume on a clean thread; arm 8:
  `thread/settings/update` readback if considered.
- Unknown-turn-id abort behavior: does a late turn remain active/listed,
  and which cleanup path avoids an orphan without harming other sessions?
- Full `thread/turns/list` item text stability, only if used for the
  stronger restored-state verifier.

Every experiment needs positive and negative controls, actual execution
results rather than an RPC success acknowledgement, and a redacted record
committed to the repository. All probes use the same resolved CLI binary
source.

## Step status

- [x] Step 0 — baseline and these decisions ✅
- [x] Step 1 — P0-1 three abort windows, delayed deletion, success-only commit ✅
- [x] Step 2A — low-risk gates (`check-defaults`, `i0`) and count/FIX-LOG docs ✅
- [x] Step 2B — schema anchor/Ajv validation and 9e wire-only reframing ✅
- [x] Step 2C — P0-3 policy experiments and recorded evidence ✅
- [x] Step 3 — P0-3 per-turn policy implementation ✅
- [x] Step 4 — P0-2 + P1-7 binding format v2 ✅
- [x] Step 5 — version guard, final docs, full verification and package check ✅
