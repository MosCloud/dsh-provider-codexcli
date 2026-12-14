# OpenAI models via codex CLI

Adds an OpenAI model route to DeepSeek Harness whose inference runs through the
**locally signed-in `codex` CLI** instead of a separate OAuth sign-in.

## What it does

The bundle registers one route, `codex-cli-chat`, backed by a long-lived
`codex app-server` child process. DSH sends the conversation, the CLI performs
the model request with its own stored credentials, and the reply streams back
token by token.

Because the request leaves through the CLI, **no new login state is created**:
no OAuth window, no second credential store, no separate refresh cycle.

## What ships in this version

- Tool-free chat: the model answers, it does not call DSH's tools.
- Model list, context capacity and thinking levels read from the CLI's own
  catalog.
- Per-turn token usage, as the CLI accounts for it. This bundle does not fetch
  quota or balance.

## Known limits

- **The file policy and working directory are the session's.** Each turn sends DSH's
  resolved directory and a complete Codex sandbox policy: read-only (network off),
  workspace-write (cwd plus `/tmp` and the app-server-inherited `$TMPDIR`, no extra roots,
  network off), or full access. Codex's own workspace-write config fields are ignored.
  That narrows away configured extra roots and network, while forcing the two temporary
  exclusions to false can expand a config that excluded those areas. DSH-granted
  additional writable roots are not passed in this release.
- **Codex's own tools run and are recorded outside the harness.** The model's file and
  command work is executed by Codex's system sandbox, not by the harness's tools: it does
  not pass through harness approvals and does not appear in the session log — what you see
  in the conversation is the model's answer, not the commands it ran. With `full access`,
  Codex can read and write any file this process can, `~/.codex/auth.json` included, and
  what it reads travels to the model provider with the conversation.
- **A policy change reaches the next answer.** Every turn carries the current directory,
  explicit runtime root (`[cwd]`), policy object and no-approval choice; a directory or
  policy change applies without waiting for reattach. The answer already in flight still
  runs under the previous setting — to stop it, interrupt and send again.
- **An unreadable or invalid session surface fails that request.** If a session is named
  but the harness policy service or workspace directory is missing, unknown or invalid,
  no thread or turn request is sent and the previous turn's permission is not retained.
- **A call with no session works read-only in the deployment directory**, because there is
  no session directory or policy to read. A configured `cwd` for those calls must be a
  valid absolute directory.
- **No tools in this version.** The tool-bearing route is not included; it needs
  the codex code-mode sandbox and the dynamic-tool callback loop, and whether those
  are worth shipping is still open.
- **Images and files do not reach the model as such.** This route declares text
  only, so an attachment arrives as the placeholder text the harness assembles for
  it (a name and a read-only path), not as image bytes. A message that carries
  nothing but an attachment is refused with an error rather than answered.
- **Sampling knobs do not exist.** The CLI protocol has no `temperature`,
  `top_p`, `max_tokens` or `stop`, so those request fields are inert here.
- **Reasoning is not surfaced here.** The CLI protocol carries reasoning items;
  this route does not forward them to DSH.
- **First token is slow on a cold process** (several seconds), faster once the
  thread is warm.
- **Each new conversation pays a fixed prompt cost** for the CLI's own
  instruction block, so reusing one conversation amortises it — but only while the
  thread survives. Idle time does not drop it — a thread is only forgotten when more
  than `maxThreads` sessions (32 by default) have been bound, least recently used first;
  the next message then starts a fresh thread and sends the history again.
- **A rebuilt thread pays that cost again.** When the conversation no longer matches
  the CLI thread — a retry, a regenerate, an edited message, or a compaction — the
  route starts a fresh CLI thread and sends the whole conversation into it, because
  the alternative is answering inside turns the session no longer has. The old
  thread is only deleted when it was committed and eligible in this process, the
  replacement succeeded, its latest CLI turn still matches the recorded completed
  turn at deletion time, and the delete request succeeds; otherwise it is left
  alone as the reader's conversation. Expect a slower first token and one extra
  fixed prompt pass on rebuild turns; ordinary follow-up messages are unaffected.

## What the CLI does with the conversation

Two consequences of running through `codex` are worth knowing before you use the
route:

- **The CLI persists the thread.** A request that carries a session id opens a
  non-ephemeral CLI thread, so the conversation is stored under `~/.codex/sessions`
  and shows up in `codex resume` alongside the reader's own CLI sessions. Those
  records stay until something deletes them: they are not pruned with the DSH session,
  so they accumulate on disk.
- **One turn per session at a time.** A second request for a session that already has a
  turn running is refused rather than queued, so the answer is never split across two
  threads. Parallel work needs distinct session ids.
- **A request without a session id starts a new thread every time.** Auxiliary calls
  (a generated session title, for instance) carry no id, so each one pays the cold
  prompt cost and leaves its own CLI thread behind.
- **The reader's own instructions are injected.** When `$CODEX_HOME/AGENTS.md`
  exists, the CLI adds it to every request as user-role instructions — not at the
  very front of the prompt, but after its own developer instructions and before the
  request itself. `instructionSources` lists the file. This bundle already passes
  `project_doc_max_bytes=0`, which removes repository instructions found in the
  working directory but does not remove this one, so answers here are shaped by
  those global instructions even though the bundle adds none of its own.

## Requirements

- `codex` on `PATH`, or an absolute path set in the plugin configuration.
- An existing CLI sign-in (`codex login status` reports it). This bundle never
  signs in, refreshes, or stores credentials.

## The model list

The Models block of the settings section mirrors the system provider editor:

- **One row per model** the CLI reports, each with a checkbox. Ticking a row exposes
  that model on this route; unticking hides it. Nothing ticked means "no restriction",
  which is why the stored value collapses back to an empty array when every row is on.
- **A switched-off model leaves the selector entirely.** The catalogue advertises exactly
  the models the route serves; nothing is listed "but disabled", because a badge is still
  an entry the reader did not ask for.
- **The panel keeps its own record** of every model it has seen, in this browser
  (`localStorage`), so switching one off never removes the row that switches it back on.
  This record is a UI cache and never configuration: it lives in this browser and
  is not part of the settings document. (The panel's own writes go through the
  settings service, and only when the reader asks for them.)
- **Fetch available models** lifts the restriction, asks the Host to re-probe the
  CLI, then puts the previous selection back. It has to work that way: this route
  advertises only the models it serves, so a plain re-read could never reveal one the
  CLI added. The snapshot itself also refreshes on activation and every
  `modelCacheTtlMinutes`. Every outcome of a refresh appears in the status line at the top
  of the settings panel. The report afterwards states two separate facts — whether
  the catalogue could be read, and whether the selection was restored — because one
  of them succeeding says nothing about the other.
- **A refresh is fenced, and can refuse to run.** The window between lifting the old
  selection and putting it back is a few seconds long, and another writer (a second tab,
  the Models page, a script) can land in it. The panel therefore writes against the
  revision it read: if the document moved, the newer selection is kept and the message
  says which of the two happened. A refresh that cannot read the document does not write at
  all and says so. When it can read the document but cannot tell whose the empty selection
  is, it says so and puts the selection back **without having checked** — that write may
  have replaced a change somebody made in the meantime. Editing a field disables the button
  until you save or revert,
  because a refresh writes the whole selection and would otherwise commit an unsaved tick.
- **An interrupted refresh is finished later.** Lifting the restriction is a persistent
  write, so a tab closed mid-refresh would leave the route open to every model with
  nothing to put back. The panel records the pending selection in this browser before it
  lifts, clears it once the selection is back, and — on the next mount, or immediately
  after a failed write — finishes the job itself; if that attempt fails too, the record
  stays until the panel is opened again. **Until then the route really is open to every
  model** — reopening the panel is what puts the restriction back. When the panel does
  finish that job you see "your model selection was put back"; when the browser refuses to
  store the record in the first place you see that the refresh could not run safely, and the
  catalogue is only re-read. It only acts when the document still looks like its own lift
  (the selection is empty and carries that refresh's marker), so a selection another surface
  set **as a list** is never overwritten; a write that leaves the selection empty and the
  marker untouched cannot be told apart from its own lift, and would be replaced.
- **One DSH session stays one conversation.** The route keeps its thread binding after
  the conversation goes quiet: the next turn resumes that same codex thread instead of
  starting a second one, so the Codex app shows one conversation and the prompt prefix
  stays warm. `idleRecycleMinutes` (default 60) is how long a binding is trusted without
  a check; past it the route re-attaches once, checks the latest CLI turn, and starts a
  fresh thread if the old one is gone, was advanced externally, or the latest turn is
  unverifiable; the old thread is left alone. Idle time alone never discards the
  committed binding. `maxThreads`
  (default 32) bounds how many bindings are remembered at all; the least recently used
  goes first, and a session whose turn is still running is never dropped.
- **The bindings outlive the process.** They are kept in `~/.dsh/codex-cli-bindings.json`
  — the thread id, the pre-assistant frontier count, SHA-256-derived history and answer
  fingerprints, the last completed turn id and last-used time. No transcript plaintext is
  stored. Fingerprints can still confirm a short guessed prompt if the file leaks; a
  separate-secret HMAC is future work. A restored v2 binding is checked against the CLI's
  latest turn id/status before appending; a mismatch, unreadable thread or unverifiable
  answer starts a fresh thread from the full transcript and leaves the old one alone. v1
  records are ignored rather than migrated. Records untouched for a week are discarded,
  and an unreadable file is treated as no records at all. The `maxThreads` memory cap
  never erases a committed stored record for a dormant/recycled session.
- **A conversation already using a switched-off model fails its next turn**, with an
  error naming the model and pointing at the settings section. The row disappearing is
  not the whole story: sessions hold their model from before the change.
- **Rows show the id**, and the display name only when it says something the id does not.
- **Switching the model mid-conversation** applies to the next answer: the CLI accepts
  a model override per turn, and this route sends it with every turn, so going back to
  the earlier model also takes effect immediately.
- **The working directory is the session's on every turn**, including into and out of a
  worktree: the resolved cwd and `[cwd]` runtime root travel with each turn. The
  configuration file's `cwd` key still selects the directory where the app-server child
  starts and the directory for calls that carry no session; a session's own workspace
  overrides both for its turns, and an invalid configured cwd is refused.
- **Thinking level** applies per model and is sent to the CLI as chosen. A level the
  model does not list is refused with `UNSUPPORTED_REASONING_EFFORT` rather than
  quietly replaced by the default, so an unsupported choice shows up as an error.
  Leaving it unset uses the model's own default, and a level already in the thread
  carries over to later turns, so a level the previous model accepted can be refused
  after a model switch — the error names the level and the model.

## Where these threads show up in the Codex app

Every conversation here runs on a real codex thread, and a codex thread is a conversation
the Codex app can list — so without help, each DSH conversation appears beside your own
work as a new conversation. The route files its threads instead: `threadSection` names a
group (default `DSH`), and every thread this route starts is moved into it. The group is
created on first use and reused afterwards, and it survives restarts because it lives in
the CLI's own store, not in this plugin.

- Set `threadSection` to an empty string to leave threads unfiled, which is what older
  versions did.
- Threads started before this existed stay where they are. There is no reliable way to
  tell them apart from your own conversations — the CLI records the same client name for
  both — so moving them is a manual drag in the app.
- Archiving instead of grouping is not offered: the CLI's `thread/archive` does mark the
  thread archived, but it unloads the thread first and then answers "thread not found",
  which the protocol layer reports as an unhandled rejection. Grouping gets the same
  result without that failure mode.

## Where settings live

Three layers, in precedence order:

1. **Settings → Codex CLI.** The bundle ships its own settings section and turns off
   the generated form (`auto: false`), so this is the normal place to set the CLI path,
   cache TTL, idle recycle, the thread cap and which models the route serves. The
   registered routes are shown, not edited. Saves are written
   to the profile patch by the settings service with optimistic locking, and the panel
   goes read-only, disabling every control, when the document is not writable.
   Every field here applies on save, with one deliberate consequence: changing
   `codexBin` stops the running `codex app-server`. A turn that is already running then
   fails, saying the binary changed; DSH retries it, the new binary starts, and the
   conversation continues in a thread rebuilt from its history (see known limits).
   A child that crashes is replaced the same way, on the next request.
2. **The profile patch.** `~/.dsh/profiles/<profile>/cordis.patch.yml` under the
   `llm-codex-cli` row. Note the patch dialect replaces a row's whole `config`, so a
   hand-written override must restate every field it wants to keep.
3. **The bundle default.** `cordis.patch.yml` in this package, which registers the
   tool-free chat route out of the box.

This route appears in Settings → Models only as a row: that page's editors are
curated per adapter family (`deepseek` and `pi-ai`), so a third-party adapter gets
no editor fields there — the row says so and its apply button stays disabled.
Configuration lives in its own Settings → Codex CLI section instead.

## Configuration

```yaml
- id: llm-codex-cli
  config:
    routes:
      codex-cli-chat:
        displayName: OpenAI (Codex CLI) · Chat
        tools: false
        serviceTier: default
    codexBin: null          # null uses PATH
    cwd: null               # null uses process cwd; sessions override each turn
    modelCacheTtlMinutes: 60
    idleRecycleMinutes: 60
    maxThreads: 32
```

Only `codex-cli-chat` is registered by default. `codex-cli` (tool-bearing) and
`codex-cli-fast` (priority service tier) are reserved names for a possible later
version; nothing in this package activates them.
