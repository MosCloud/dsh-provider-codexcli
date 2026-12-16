# Probes

This directory is how the route's protocol facts were established. The codex app-server is
an experimental interface: its schema is generated, its behaviour is version-specific, and
several decisions in this bundle exist only because a probe showed the alternative was not
available. For the upgrade workflow, candidate audit, risk matrix and evidence rules, follow
[`docs/CODEX-UPGRADE.md`](../docs/CODEX-UPGRADE.md).

## `scripts/` — three kinds, three purposes

**Gates** are the scripts a failure must not be explained away. These probe scripts run on every
`npm run verify`; `b0-smoke-m0.mjs` is the shorter `npm run smoke` and runs on its own
because it starts a real child. Do not edit one to make a change pass; fix the change, or
explain why the assertion itself was wrong.

```
b0-smoke-m0.mjs             npm run smoke: the child answers and reports a catalogue
p0-lost-frame-check.mjs     early/late frames, cancellation, cleanup and commit timing
i0-empty-config-check.mjs   blank codexBin resolves to the PATH binary
d0-client-render-smoke.mjs  the settings panel renders, and its states are honest
d0-inject-check.mjs         the client bundle injects without leaking state
e0-model-policy-check.mjs   which models are served, refused, and how a dead child reads
f0-turn-input-check.mjs     which text a thread receives on every path
g0-settings-live-check.mjs  [real CLI child] saved settings reach a running route without a restart
h0-rpc-deadline-check.mjs   a hung child fails the turn instead of hanging it
9a-thread-filing-check.mjs  [real CLI/model] completed managed threads land in their S group (DB readback)
9c-resume-binding-check.mjs one session stays one thread, including after an idle window
9d-binding-persistence-check.mjs  v2 binding persistence/restore plus managed staging, ack/ledger failures
9e-session-surface-check.mjs  every-turn policy/roots and unresolved-surface failures reach the wire
v011-protocol-contract-check.mjs   offline protocol observations and fixture schema contract
v011-aux-ownership-check.mjs       helpers stay outside bindings/pool/gates/S
v011-store-contract-check.mjs      atomic binding+placement CAS, journal and durable ack contract
v011-execution-coordinator-check.mjs  shared gate, generations, recovery protections
v011-display-lifecycle-check.mjs   H staging, committed-only promote/retire, barriers, no delete
v012-context-projection-check.mjs  projected history/route+subagent contracts, dynamic runtime/time,
                                   input classification, helper read-only, v3 binding migration
```

**Maintained upgrade probes** are not default gates and only spend model quota with an explicit
flag. They run in a temporary `CODEX_HOME` with a private auth copy and clean up after themselves:

```
9b-upgrade-compat-check.mjs --live    one real streamed turn, store filing and DSH group
i7-idle-resume-check.mjs --live       two real turns proving idle resume and turns-list verification
```

`9b --self-test` is a no-inference maintenance check in `npm run verify`.

The remaining scripts are **snapshots**: each one answered a question at a point in time, and
the answer is written down in `docs/FIX-LOG.md`. They carry a header saying so. Several no
longer even parse against the current adapter signature — that is expected, and it is why
they are not wired to any npm script.

Round-2 snapshots include `i1-abort-cleanup-check.mjs`, `i2-policy-matrix-check.mjs`,
`i3-resume-settings-check.mjs`, `i4-turn-policy-check.mjs`, `i5-adapter-switch-check.mjs`,
and `i6-apply-persistence-check.mjs`; i1's evidence is recorded in FIX-LOG, and i2–i6's
redacted JSON evidence lives in `evidence/`.

`i6-apply-persistence-check.mjs` is a real apply/CLI/model lifecycle snapshot and requires
explicit live authorization; it is not part of the default gate.

**Evidence** lives one level up: `REPORT-*.md` records what the CLI does, `codex-schema/`
and `app-server-ts/` are the generated schema those reports cite by line, and
`reference/` holds the DSH mock the adapter was measured against.

## `auth/` and `logs/` are not in the repository

They held a generated CA key pair and raw app-server traffic, including this account's own
tokens. `.gitignore` keeps them out; a committed secret cannot be removed by a later delete.

## Generated protocol evidence

```bash
codex app-server generate-ts --out probe/app-server-ts
codex app-server generate-json-schema --experimental --out probe/codex-schema
```

These directories are tracked because the protocol reports cite them by line, and a line
number only means something for the version it came from. They were generated against
`codex-cli 0.178.0`, the current verified baseline. TypeScript bindings use
the default (non-experimental) surface; the JSON wire authority includes experimental
methods because the route carries an explicit sandbox policy.

Use `npm run upgrade:audit` to compare a candidate without modifying these files. Only after
review and required live checks, follow the promote steps in
[`docs/CODEX-UPGRADE.md`](../docs/CODEX-UPGRADE.md) and replace each whole directory together;
a mixed tree would leave citations resolving against schema the reports never saw.
