# Changelog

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
