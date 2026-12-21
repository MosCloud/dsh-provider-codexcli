# Controlled Cutover Runbook (8R-C)

This runbook is for an isolated test deployment only. Do not use a real user profile or account.

## Isolation

- Dedicated fresh `HOME`, `DSH_HOME`, `CODEX_HOME`, `TMPDIR`, npm cache and config.
- Absolute fake CLI and PATH sentinels; temporary bindings file; telemetry disabled.
- Real Google Chrome headless with a fresh temporary `--user-data-dir`; never reuse the user's browser profile or session.
- Allow only the isolated loopback origin; reject external network.
- Do not log full authenticated URLs, cookies or auth headers.

## Controlled cutover

1. Stop settings writes.
2. Drain in-flight requests, pending recovery and late replies.
3. Retire old connections, tabs and resources.
4. Verify a frozen old page cannot reconnect and write.
5. Verify and preserve the current model scope/configuration.
6. Open the new version and run zero-write + explicit-edit smoke tests.

Closing a tab, changing a port, or a transient failed request alone does **not** prove old writers are isolated.

## Rollback

1. Stop settings writes first.
2. Preserve the current state.
3. Replace the package with the previous tarball.
4. Reload only after confirming the old write path is intentionally accepted/rejected for the deployment.
5. Run explicit smoke checks and record every mutate attempt.

## Release gate evidence table

| Field | Required |
|---|---|
| Package identities | candidate/old tgz SHA-256, loaded `client.js` digest, server build identity |
| Browser contexts | same-context shared tabs and two independent contexts |
| Every mutate | timestamp, context/tab, action, expected revision, result, actual config change |
| State | `models`, `refreshToken`, markers, Web Locks, post-restart persistence |
| CLI | fake CLI spawn/dispatch log; real CLI sentinels zero |
| Scope checks | `[a]` fixed: a works; Work b dispatches zero; Agent b exact resolves zero; Agent public catalogue empty |
| External arm | independent external `[b]` and `[b]→[]` writes only |
| Verdict | new-version independent stop-loss, mixed-version risk state, controlled-cutover gate status |

## Known risk boundary

A version label alone cannot prove a cutover. If the evidence shows old pages can re-authenticate and mutate, record:

- New version independent containment: PASS/FAIL
- Mixed-version risk: OPEN
- Controlled-cutover release gate: BLOCKED pending a verifiable retirement mechanism by the host owner.

## Offline evidence verdict (33A)

`probe/scripts/lib/cutover-evidence.mjs` classifies sanitized/offline timeline evidence; it never launches a browser or host. CDP write association keys by context/CDP session **plus** requestId; colliding IDs across sessions are not conflated, and a write that cannot be attributed or has no response receipt is `UNKNOWN` rather than zero-write.

Required evidence includes old/new tgz, loaded client.js and server digests; explicit declared contexts (`contextId`, `generation`, mount status) plus observed `mount`/`read`/`reconnect`/`restart` lifecycle events for the new context; initial/final config + markers; cutover retirement timestamp, in-flight drain, old request rejection and preserved scope; explicit new-version user edit and confirmation; independent external edit identities; rollback write-policy confirmation. Lifecycle events must have valid timestamps, belong to a declared new context, contain no explicit failure/contradiction (`ok:false`, `failed:true`, non-empty `error`, non-2xx `status`, non-success `outcome`, or invalid `ok`/`responseReceived` type; a failure combined with a success claim/receipt is a contradiction), and carry the required success evidence (`responseReceived:true` for read/reconnect, `ok:true` or receipt for mount/restart). The four kinds must be observed in one declared new context in nondecreasing timestamp order `mount <= read <= reconnect <= restart`; missing, failed, contradictory, out-of-order or cross-context-split lifecycle evidence never combines into PASS. Successful new-generation edits must be attributed to a context with complete valid lifecycle evidence and must not be earlier than that context's mount; a declaration alone (`mount:'ok'`) is not observed lifecycle evidence. The zero-write summary booleans are only corroborating claims, never a substitute for these events. Every mutate attempt is attributed: unauthorized new-generation rejected writes (e.g. `explicitUserAction:false`) are listed in `unexpectedWriteAttempts` even when rejected; explicitly user-attributed rejected attempts are not unexpected-write risk. Mutate evidence is also checked for field consistency: `ok`/`failed`/`configChanged`/`policyRejected` must be booleans (`policyRejected:null` or strings are invalid), `status` a finite number, and `error` a string/null; an `outcome:'ok'` write carrying any explicit failure (`ok:false`, `failed:true`, non-2xx `status`, non-empty `error`), `policyRejected:true` (even alongside `status:200`, `ok:true`, `configChanged:true`, or alone), or a `configChanged` claim contradicting its actual models change is a contradiction (`UNKNOWN`/`BLOCKED`, never a successful edit, and new-write containment cannot PASS). Absent `policyRejected` or `policyRejected:false` remains valid success evidence; unauthorized-write risk keeps priority over the UNKNOWN contradiction. Successful new-generation edits must actually change `models` from the preceding successful edit (or initial config), with `ops`/`requestModels`/`responseModels`/`confirmed` agreement and same-context lifecycle attribution; no-op successful edits are unproven. Old-generation rejection counts as retirement evidence only for an explicit policy rejection (`outcome:'rejected'`, `configChanged:false`, receipt, valid fields, no transient/unavailable failure, and an undefined/2xx or policy-compatible 4xx status); transient failures such as HTTP 408/429/5xx, `failed:true`, or temporary-unavailable errors do not prove policy rejection (when no clear policy rejection exists this yields UNKNOWN/BLOCKED).

Verdict classes: `PASS`, `MIXED_VERSION_RISK`, `BLOCKED`, `UNKNOWN`. Missing or null context identity, missing/failed/contradictory lifecycle evidence (including a deleted read event or failed response with receipt), missing receipt, unparseable timestamps, lifecycle order/context-attribution errors, or a new edit before its context mount gives UNKNOWN/BLOCKED, never PASS. Old successful writes, re-authenticated old writes, a temporary internal widen/restore (even if final config matches), or observed `unexpectedWriteAttempts` (unexpected-write-attempt risk) set controlled-cutover gate BLOCKED; unexpected write attempts also make independent containment non-PASS and mixed-version risk OPEN. External independent `[b]` / `[b] -> []` edits must be attributed separately. Rollback to the old package without reconfirming write policy remains BLOCKED. `PASS` requires complete lifecycle evidence, proof of retirement/drain/rejection/scope plus an explicit confirmed new edit and no unexpected write attempts; contradictory write fields (including `policyRejected:true` on an `outcome:'ok'` edit), no-op edits, or old rejections that are only transient failures give UNKNOWN/BLOCKED rather than PASS, and the verdict only validates the evidence, not the host's absent retirement mechanism.

## 33B host retirement mechanism admission (feasibility review)

Feasibility review is complete for installed DSH 0.3.0-rc.4, but the required host retirement mechanism is **not delivered**. Current host facts (Gateway owner path, non-owner RemoteAccess policies, optional expectedRevision, serialized config writes, peer disconnect/auth revocation) do not prove old owner pages cannot reconnect, re-authenticate and call generic settings mutate.

Until the host provides a stop-write barrier over all equivalent commit paths, drain evidence for queued/in-flight/late writes, trusted writer identification independent of client claims, and pre-commit identity/cutover-generation recheck, keep mixed-version risk OPEN and controlled-cutover gate BLOCKED. Plugin-side hints/locks/tags/new Remote auth alone are insufficient. Host retirement mechanism remains an external dependency; Rollback still requires reconfirmed write policy. See implementation/step-33b-retirement-feasibility.md.
