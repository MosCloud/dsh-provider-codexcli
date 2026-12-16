# Changelog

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
