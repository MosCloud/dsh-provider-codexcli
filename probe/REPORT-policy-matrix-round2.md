# P0-3 policy / resume experiments (codex-cli 0.177.4)

Date: 2026-12-14. Environment: macOS, codex-cli 0.177.4, isolated temporary
`CODEX_HOME` with only `auth.json` symlinked; all homes, targets and threads were
removed after the run. No user conversation or credential was copied into the
evidence. Raw outputs are in:

- [policy-matrix-0.177.4.json](evidence/policy-matrix-0.177.4.json)
- [resume-settings-0.177.4.json](evidence/resume-settings-0.177.4.json)
- [turn-policy-0.177.4.json](evidence/turn-policy-0.177.4.json)
- [adapter-switch-0.177.4.json](evidence/adapter-switch-0.177.4.json)
- [apply-persistence-0.177.4.json](evidence/apply-persistence-0.177.4.json)

## Policy matrix (`i2-policy-matrix-check.mjs`)

The matrix uses `command/exec` because the committed schema describes its
`sandboxPolicy` as using the same shape as thread/turn execution. Every arm
executed a real shell command and wrote marker files; network was checked
against a local HTTP server bound to 127.0.0.1. The probe also checked the
control line in command output, so a command that never ran could not look like
a denied write.

The base config deliberately enabled `network_access`, disabled temporary
areas, and added an extra `writable_roots` entry. The app-server inherited a
custom `TMPDIR` from its environment before it started.

| arm | inside cwd | config extra root | outside | `/tmp` | `$TMPDIR` (inherited) | network |
|---|---|---|---|---|---|---|
| effective config, no object | OK | OK | DENY | DENY | DENY | OK |
| bare `{type:'workspaceWrite'}` | OK | DENY | DENY | OK | OK | DENY |
| chosen explicit object (`networkAccess:false`, excludes false, roots `[]`) | OK | DENY | DENY | OK | OK | DENY |
| chosen object + `excludeTmpdirEnvVar:true` | OK | DENY | DENY | OK | DENY | DENY |
| chosen object + `excludeSlashTmp:true` | OK | DENY | DENY | DENY | OK | DENY |
| chosen object + `writableRoots:[extra]` | OK | OK | DENY | OK | OK | DENY |
| readOnly `{networkAccess:false}` | DENY | DENY | DENY | DENY | DENY | DENY |

Network arms on a second config with `network_access=false`:

- omitted policy: network DENY;
- object `{type:'workspaceWrite', networkAccess:true, ...}`: network OK.

Conclusions:

1. **Bare `workspaceWrite` objects use defaults that overwrite config**: extra
   config roots are dropped, both temporary areas are allowed, and network is
   closed. Sending nothing is the only tested way to retain all effective config
   fields.
2. **The chosen explicit object matches DSH's documented workspace-write
   surface**: cwd plus `/tmp` and the server-inherited `$TMPDIR`, no Codex
   config roots, and no network. It is not a complete mirror of Codex config;
   that is a deliberate v0.1.0 policy choice and must be documented as such.
3. **Both temporary exclusion flags really control their respective areas**:
   `$TMPDIR` is the temp directory inherited by the app-server process, not an
   arbitrary per-command `TMPDIR` override. This is the relevant path for the
   plugin because the app-server is this plugin's child.
4. **`networkAccess:true` works**: it opened locally reachable network even
   when config said false. Arm 4 is no longer unresolved.
5. **DSH's additional roots are not part of this matrix**: `command/exec` takes
   only the OpenAI `SandboxPolicy`; DSH-granted roots are a separate DSH
   interface question and remain deliberately unpassthrough in v0.1.0.
6. **Per-command `TMPDIR` env override is not accepted as the allowed temp
   root**: with the server-inherited `TMPDIR` excluded and an explicit object,
   a command specifying `env:{TMPDIR:other}` still got DENY; the server-start
   inherited directory is the one the temporary-area rule follows.

## Named permission profiles (`i2-policy-matrix-check.mjs`, part 2)

The isolated config declared a named profile:

```toml
default_permissions = "probe-readonly"
[permissions.probe-readonly]
extends = ":read-only"
```

- `permissionProfile/list` returned the built-ins plus `probe-readonly`.
- With no explicit policy, `command/exec` followed the read-only default
  profile (all writes and network denied).
- An explicit `sandboxPolicy` workspaceWrite overrode that default in the same
  process.
- Selecting `permissionProfile:'probe-readonly'` by name enforced read-only.
- Sending `permissionProfile` and `sandboxPolicy` together was rejected by the
  CLI (`cannot be combined`).
- `thread/start` with an explicit `sandbox:'workspace-write'` reported
  `activePermissionProfile:null` and a workspaceWrite sandbox; the explicit
  argument beat the configured default profile.

For v0.1.0 the adapter should continue to send explicit `sandboxPolicy` and
never combine it with `permissions`. A user's configured default profile does
not excuse omitting the explicit policy.

## Resume and unsubscribe (`i3-resume-settings-check.mjs`)

Real model turns were used to produce external marker files; model text alone
was not the proof. A non-ephemeral thread was seeded in the isolated home so a
rollout existed.

1. **Hot resume while the thread is still attached is ignored.** Starting a
   thread with `danger-full-access` in A, then calling `thread/resume
   {cwd:B, sandbox:'read-only'}` in the same process, returned A/danger and
   the next turn still wrote in A and B from cwd A.
2. **`thread/unsubscribe` returned `unsubscribed`, but `thread/loaded/list`
   still contained the thread id.** Despite that loaded-list entry, a following
   `thread/resume {cwd:B, sandbox:'read-only'}` returned B/readOnly and the next
   turn actually denied writes from cwd B. Loaded-list presence is therefore
   not evidence that resume will ignore settings.
3. **Cold-process resume applied settings.** After stopping the first
   app-server and starting a second process on the same isolated home,
   `thread/resume {cwd:B, sandbox:'read-only'}` returned B/readOnly and the next
   turn actually denied writes from cwd B.

Important correction for the old rationale: “resume ignores sandbox/cwd” is
true for a **still-attached hot thread without unsubscribe**, not universally.
The adapter does not send `thread/unsubscribe`, so its idle resume is in the
ignored case. The per-turn `cwd + sandboxPolicy` design remains the primary
fix because it does not depend on attach state, but documentation must not
claim that resume is universally ignored or that loaded-list proves no effect.
Each enforcement is taken from a real `commandExecution` item matched by
threadId/turnId/script path, with status completed, exit 0, actual cwd, output
markers and external files all verified; model prose alone is not accepted.

## `thread/settings/update` (`i3-resume-settings-check.mjs`, part 2)

On an ephemeral thread started read-only in A:

- `thread/settings/update {threadId, cwd:B, sandboxPolicy:{type:'dangerFullAccess'}}`
  returned `{}`;
- a `thread/settings/updated` notification arrived with
  `threadSettings.cwd = B` and `sandboxPolicy.type = dangerFullAccess`;
- `thread/read` reported cwd B;
- the next model turn with no turn-level overrides wrote to A and B from cwd B,
  proving the update affected actual execution.

The method is callable and useful as an optional update/readback mechanism even
though the generated TS snapshot does not list it. It is not required by the
v0.1.0 per-turn design; if used, its notification/`thread/read` result must be
checked, not merely the empty RPC response.

## Real turn/start policy checks (`i4-turn-policy-check.mjs`)

`command/exec` is not assumed to cover turn sticky state. This probe ran real
model turns on isolated ephemeral threads and required a matching
`commandExecution` item for every result (threadId/turnId/script command,
status completed, exit 0, expected cwd, expected stdout markers and external
files). All arms passed.

### Five-round sticky policy, same thread

| round | turn sandboxPolicy | inside workspace | outside dir |
|---|---|---|---|
| 1 | dangerFullAccess | OK | OK |
| 2 | readOnly | DENY | DENY |
| 3 | omitted | DENY | DENY |
| 4 | dangerFullAccess | OK | OK |
| 5 | omitted | OK | OK |

Omitted policy inherits the previous turn policy in both directions. This
reproduces the old five-round experiment as a repository script.

### Chosen object, extra roots and network in real turns

Hostile config: `network_access=false`, both temporary exclusions true,
`writable_roots=[extra]`.

- `turn/start {cwd:work, sandboxPolicy:chosen}` **without**
  `runtimeWorkspaceRoots`: inside OK, **extra still writable**, outside DENY,
  `/tmp` OK, `$TMPDIR` OK, network DENY.
- Same with `runtimeWorkspaceRoots:[work]`: inside OK, **extra DENY**, outside
  DENY, `/tmp` OK, `$TMPDIR` OK, network DENY.
- Same with `networkAccess:true` and `runtimeWorkspaceRoots:[work]`: network
  OK; other boundaries unchanged.

**Critical implementation consequence:** the thread's runtime workspace roots
can be seeded from Codex config (`writable_roots`) or other clients and are
independent of `sandboxPolicy.writableRoots`. `writableRoots:[]` in the policy
does not clear them, and sending `runtimeWorkspaceRoots:null`/`[]` does not
restore the cwd root. To keep the boundary under DSH's authority, Step 3 must
send **`runtimeWorkspaceRoots:[cwd]` on every `turn/start`** together with
`cwd` and `sandboxPolicy`. Without it, the chosen object alone leaves extra
roots writable.

### runtimeWorkspaceRoots / environments residual

A thread started with `runtimeWorkspaceRoots:[extra]` and
`environments:[{environmentId:'local',cwd:work,runtimeWorkspaceRoots:[extra]}]`,
then a turn with chosen object and cwd work but no runtime-root override:
inside DENY, extra OK. Replacing `runtimeWorkspaceRoots:[work]` on the next
turn restores inside OK and extra DENY; also explicitly replacing the local
environment roots with `[work]` keeps that narrow boundary.
`runtimeWorkspaceRoots:null` preserves the residual [extra] boundary (inside
DENY, extra OK), while `[]` leaves both cwd and extra unwritable (inside DENY,
extra DENY); neither restores cwd.

### Named default profile in a real turn

With `default_permissions="probe-readonly"` (profile extends `:read-only`), a
thread started **without** an explicit sandbox reported
`activePermissionProfile.id=probe-readonly` and `sandbox.type=readOnly`; its
baseline turn denied every write/network path. An explicit workspaceWrite
`sandboxPolicy` plus cwd work and `runtimeWorkspaceRoots:[work]` then wrote
inside, denied extra/outside/network, and the matching completed command item
proves execution. The explicit per-turn policy resolves over the still-active
named profile in a real turn as well as in `command/exec`.

## Adapter move A→B regression (`i5-adapter-switch-check.mjs`)

The real `CodexChatAdapter` was driven over a real app-server in an isolated
home. Its DSH surface started workspace-write in A and moved to workspace-write
in B for the second turn of the same session/thread:

- turn A: real commandExecution item matched by turnId/script path, cwd A,
  status completed/exit 0, A marker created, B marker not created;
- turn B: same live thread, cwd B, B marker created, old A marker not created.

This is the Step 3 regression for the §D3 contract: every turn replaces
`runtimeWorkspaceRoots:[cwd]`; a stale A root left from thread start cannot
survive when the session moves to B. The evidence is
`adapter-switch-0.177.4.json` (2/2 records, CLI/anchor 0.177.4, failed=0).

## Apply lifecycle persistence (`i6-apply-persistence-check.mjs`)

The real `apply()` entry was mounted with real Codex CLI turns and a temporary
bindings path in an isolated CODEX_HOME:

- `maxThreads=1`, the persist 1s timer is captured/held while A1→B1→B2 complete:
  before the first controlled flush the file does not exist (zero writes),
  session-a is already evicted from adapter memory and session-b is live.
  Triggering that first timer writes both `session-a` (thread/turn from A1) and
  `session-b` (thread/turn from B2); after dispose both remain, proving recycle
  cannot erase the dormant record.
- Two route adapters import the same old record; adapter0 commits a newer
  `session-a` turn while adapter1 still holds the old snapshot; after dispose
  the file keeps adapter0's newer `lastTurnId` and the dormant `session-b`.
- A FIFO blocks `loadBindings`; disposing before load completes leaves the path
  as a FIFO (no `{}` write). The old implementation's unconditional dispose
  write would rename a regular file over it.

Evidence `apply-persistence-0.177.4.json`: 3 arms, failed=0, CLI/anchor
0.177.4.
