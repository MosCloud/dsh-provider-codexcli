# Changelog

## 0.1.0

First release. One route, `codex-cli-chat`, serving OpenAI models through the locally
signed-in `codex` CLI.

- Model list, context capacity and thinking levels come from the CLI's own catalogue;
  ticking no model means every available model is served.
- The conversation's file policy (view only / modify in the workspace / full access) reaches
  the CLI unchanged, and the model works in the session's own directory, following it into
  and out of a worktree.
- One DSH conversation stays one codex thread: an idle return re-attaches instead of starting
  a second one, the bindings survive a restart, and a restored thread's history is checked
  against the CLI before anything is sent.
- A policy or directory change reaches an existing thread on its next re-attach rather than
  waiting for a new conversation.
- The settings panel reports whether the CLI is actually answering, and keeps only the
  settings a reader would change.
- Abandoned turns are interrupted rather than left running; a hung child fails the turn
  instead of hanging it; a retry never sends an empty turn to the CLI.

Not in this release: tool calls (the model answers, it does not drive DSH's tools), image
input, sampling parameters (the CLI protocol has none), and reasoning pass-through.
