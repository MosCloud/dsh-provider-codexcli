# OpenAI models in DeepSeek Harness, through the codex CLI

A model route for DeepSeek Harness that serves OpenAI models over the locally
signed-in `codex` CLI. It reuses the login and the allowance the CLI already has, so no
second credential, no OAuth screen, no API key.

## Three things to know before installing

**This is a model, not an agent.** The route answers; it does not call Codex's own tools or
skills on your behalf, and it cannot read or edit files unless you ask it to run a command —
which it does under Codex's sandbox, not the harness's. If you want a model that works with
DSH's tools, use a provider route instead; this one is for asking and drafting.

**Its work happens outside the harness.** Whatever the model runs is executed by Codex's own
system sandbox. It does not pass through harness approvals and does not appear in the session
log: the conversation shows you the answer, not the commands.

**It does not add quota.** It connects the Codex subscription you already pay for. It is a
second way to spend it, not a second allowance.

The three file policies in the conversation reach the CLI unchanged — view only, modify in
the workspace, full access. Full access is literal: Codex can read and write any file this
process can, `~/.codex/auth.json` included, and what it reads travels to the model provider
with the conversation.

## Install

`lib/` is committed. A fresh checkout still has to be built:

```bash
git clone <this repository> dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci
npm run build          # required: the bundle's entry point lives in lib/
```

Then add the directory to your profile. In `~/.dsh/profiles/<profile>/cordis.patch.yml`:

```yaml
- insert:
    - id: llm-codex-cli
      name: dsh-provider-codexcli
      config:
        routes:
          codex-cli-chat:
            displayName: OpenAI (Codex CLI) · Chat
```

Restart DSH, then open the plugin's settings: it should say **Codex CLI is connected**. If it
says **not answering**, the CLI is the thing to look at, not the plugin.

## First run

1. **`codex` must be on `PATH`** — or give its full path in the settings. With nvm, Homebrew
   or pnpm the binary often is not on the `PATH` a GUI app inherits; `which codex` prints the
   path to paste.
2. **The CLI must be signed in.** `codex login status` should report an account. This route
   never signs in on its own.
3. **The session's directory is where the model works.** It follows the conversation,
   including into and out of a worktree. There is a `cwd` key in the configuration file, but
   it only applies to calls that carry no session.

## Settings the panel shows

`codexBin` and the model ticks. Everything else — the working directory, the catalogue cache,
the idle re-attach window, the thread pool ceiling — lives in the configuration file, because
a reader would not want to change any of them.

One behaviour worth knowing: **ticking nothing means every model is available**, not none.
That is the same convention the harness uses elsewhere, and it is why the panel reports the
count as `n / m` rather than treating an empty list as "none".

## Behaviour, limits, and internals

The full account of what this route does — prompt cost, thread reuse across restarts, how a
policy change reaches an existing thread, what happens when the CLI dies — is in
[`docs/DETAIL.md`](docs/DETAIL.md), which is also the page DSH shows in the plugin details.

## Development

```bash
npm run verify     # 17 steps: typecheck, build, gates, package shape, fixture digests
npm run smoke      # starts a real codex child and takes one turn
```

`npm run verify` is the contract. It runs the probes under `probe/scripts/` against a fake
child and, for two of them, against the real CLI. [`probe/README.md`](probe/README.md)
explains which probes are gates and which are snapshots of an investigation. What the gate
cannot see — real rendering, real DPR, a packed install — is a short manual walk in
[`docs/P2-7-MANUAL-WALK.md`](docs/P2-7-MANUAL-WALK.md), run before a release.

Two rules this repository keeps:

- **`lib/` is tracked and must match the sources.** DSH links a bundle directory and never
  builds it, so a clone without `lib/` produces a plugin that silently does not load. The
  gate fails if the committed output drifts from what `npm run build` produces.
- **A behaviour change carries its assertion.** Every fix in `docs/FIX-LOG.md` records the
  assertion that would fail without it, and the probes were shown to fail before the fix.

What changed between versions is in [`docs/CHANGELOG.md`](docs/CHANGELOG.md). Internal
history — review rounds, acceptance records, the reasoning behind each protocol decision —
is in [`docs/FIX-LOG.md`](docs/FIX-LOG.md) and [`docs/archive/`](docs/archive/).
