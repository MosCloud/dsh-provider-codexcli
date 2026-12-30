[简体中文](README.md) | **English**

# Use OpenAI models in DeepSeek Harness with Codex CLI

Choose **OpenAI (Codex CLI)** in a main or child session. The plugin calls the Codex CLI already signed in on this computer, so it uses the same account and quota without a separate API key.

In a DeepSeek or other main session, you can also enter `/codex-cli Review the current branch` to have an OpenAI child agent review the code while the main session keeps its model. Upgrading an existing installation? Go to [Upgrade and rollback](#upgrade-and-rollback).

<a id="install"></a>
## Get the package, verify it, and install

Install DeepSeek Harness (DSH) and Codex CLI first. The compatibility baseline for this source tree is DSH 0.4.0-rc.2 and Codex CLI 0.180.0 on macOS. Run `codex login status` in a terminal to confirm you're signed in; the plugin won't sign in for you.

> **Release status:** `1.1.0` supports DSH 0.4.0-rc.1 (`engines.dsh` `^0.4.0-rc.1`); `1.1.1` updates the requirement and verified baseline to DSH 0.4.0-rc.2 (`^0.4.0-rc.2`). The `1.0.0` package targets DSH 0.3.0-rc.5 only. For DSH 0.4.0-rc.2, install `dsh-provider-codexcli-1.1.1.tgz` or [build from source](#build-from-source).

### 1. Get the package

Download `dsh-provider-codexcli-1.1.1.tgz` and `SHA256SUMS` from [GitHub Releases](https://github.com/MosCloud/dsh-provider-codexcli/releases). The `1.0.0` package targets DSH 0.3.0-rc.5; use `1.1.1` for DSH 0.4.0-rc.2 (`1.1.0` works on DSH 0.4.0-rc.1). If the release page doesn't have a package yet, [build from source](#build-from-source) or use an existing local tgz.

### 2. Verify it

Enter the directory that holds both files, then run:

```sh
cd /path/to/download
shasum -a 256 dsh-provider-codexcli-1.1.1.tgz
grep 'dsh-provider-codexcli-1.1.1.tgz' SHA256SUMS
```

The two SHA-256 values must match. Don't install if the digest differs, is missing or comes from an untrusted source.

### 3. Install the full bundle (recommended)

Install the full bundle so chat, natural-language delegation and `/codex-cli` are all available. For the first install, open **Plugins → Add plugin dropdown → Install a third-party plugin**, paste the absolute path to the `.tgz`, click **Install**, then **Enable now**. If DSH asks for a restart or refuses the package, follow that prompt.

If the first install fails and you have no older package to go back to: disable the plugin on the Plugins page first, verify the downloaded `.tgz`, checksum and configuration, then enable it again or reinstall.

### 4. Receive your first answer

1. Start DSH and check that the bundle is enabled. Open **Settings → Codex CLI** (or use **Manage Codex CLI** at the bottom of **Settings → Models** to open the same page), confirm `codex-cli` is registered, click **Fetch available models**, and enable at least one model.
2. Open a conversation and pick a model under **OpenAI (Codex CLI)** in the bottom-right menu. Check the session's working directory and [file permissions](#file-access-and-data).
3. Send a message such as "Explain a Git branch in one sentence." DSH shows the running status and elapsed time. A complete reply confirms the setup works; expand the elapsed time before the answer to review actions.

**No model or can't send? Check these separately:**

- **`codex` not found (for example `ENOENT`):** Codex CLI isn't installed or isn't on the `PATH` DSH uses. Install Codex CLI; if it works in your terminal but not the desktop app, paste the full output of `which codex` into **codex executable**, press Enter, then click **Fetch available models**.
- **Codex CLI installed but not signed in:** run `codex login status`; if not signed in, run `codex login`. The plugin won't sign in for you or refresh your login.
- **Signed in but no available models:** in **Settings → Codex CLI**, click **Fetch available models** and enable at least one model. A route listed as configured isn't necessarily running; the provider appears in the model menu only when at least one available model is enabled.
- **Request failure messages (since 1.1.1):** only a failed Codex turn terminal state and a standalone non-retrying `error` notification use the new messages. If you see “身份验证失败，请用 codex login status 检查本机登录状态” (authentication failed), check the local sign-in first; “请求受到限流，请稍后再试” (rate limited) means retry later or switch models; other causes show a generic hint, with a numeric status for known HTTP-style errors. These two error paths no longer show raw protocol objects, upstream messages or additional details in the conversation; connection-close, process-exit and other error messages are unchanged. A failure after dispatch still carries the existing English reminder that the previous turn may have made changes and to check them before retrying. Checking the workspace and pending queue specifically is documentation advice, not plugin wording.

## What it can do

- **Chat and images:** Main and child sessions can choose a model, reasoning effort and speed. When the model supports images, paste them into the composer or add them through **+ → File**. See [Send images](docs/DETAIL_EN.md#sending-images).
- **Response speed:** Standard, Fast and Ultrafast are offered according to the current account, workspace and model. See [Choose a response speed](docs/DETAIL_EN.md#choosing-a-response-speed).
- **Settings and diagnostics (since 1.1.1):** use **Manage Codex CLI** at the bottom of **Settings → Models** to reach the existing settings page. Its CLI area shows the last handshake-confirmed CLI version and the effective configuration source (PATH or custom path), marked unconfirmed until available.
- **Delegation and collaboration:** An online OpenAI main session can delegate in natural language; `/codex-cli` hands work to OpenAI from any online main session; `/delegate` hands work from an OpenAI main session to another permitted provider; `/find-subagent` finds tasks across main sessions; an online OpenAI main session can continue its direct child tasks. See [Delegation and collaboration](docs/DETAIL_EN.md#delegating-and-collaborating).
- **Archive and restore:** Archiving a DSH session follows the current managed Codex threads; after restoring, the plugin prefers to continue the original thread. Archived child tasks remain findable with a restore hint. See [Archive, restore and Codex threads](docs/DETAIL_EN.md#archive-restore-and-codex-threads).

## File access and data

Messages, images and content the model reads go through the local Codex CLI to the model provider, using the account and quota already signed in to Codex CLI. The plugin doesn't collect a separate API key or refresh your login.

Codex's native command and file tools run in Codex's own sandbox. They don't go through DSH tool approvals or appear in the DSH tool log. The step summary isn't a full log.

| DSH session permission | What Codex can do |
| --- | --- |
| `read-only` | Read files; no network access |
| `workspace-write` | Write in the session directory, `/tmp` and the inherited `$TMPDIR`; no network access |
| `danger-full-access` | Read and write any file the process can access, including `~/.codex/auth.json` |

Each turn uses the session's current directory and policy. Changes don't affect requests already underway. Stopping, failing or cancelling doesn't undo executed changes, and the plugin doesn't resend automatically; check the workspace before retrying.

Local settings and records live in the DSH data directory (default `~/.dsh`) and the bindings file (default `~/.dsh/codex-cli-bindings.json`, overridable with `DSH_CODEXCLI_BINDINGS`); see [plugin details](docs/DETAIL_EN.md#where-these-threads-show-up-in-the-codex-app) for full paths. Titles may enter the main session context; keep sensitive information out of them.

## Requirements and limits

- The baseline is DSH 0.4.0-rc.2 Desktop/Web and Codex CLI 0.180.0 on macOS; native Windows/Linux hosts haven't been verified.
- The plugin routes models through a local `codex app-server --listen stdio://` process. It isn't an HTTP/OpenAI API proxy and doesn't expose sampling parameters (`temperature`, `top_p`, `max_tokens`, `stop`) or forward reasoning content.
- Natural-language delegation is available only in online OpenAI (Codex CLI) ordinary main sessions. Child sessions, auxiliary requests and other main sessions can't call those DSH tools directly. Delegation still follows DSH permissions, approvals, depth and concurrency limits.
- Manual child-task renaming isn't supported (DSH 0.4.0-rc.2 has no interface for it). Automatic deletion or cleanup isn't supported either. Archive isn't deletion.

<a id="upgrade-and-rollback"></a>
## Upgrade and rollback

Updating can interrupt a running task. **Wait for main and child tasks to finish and for results to reach the parent session.** Close old settings tabs and [back up the previous package, settings and session data](docs/DETAIL_EN.md#upgrade-backup-and-recovery).

- **Web** — Install the new `.tgz` on the Plugins page and click **Enable now**. The no-restart, settings-preserving behavior was verified on DSH 0.3.0-rc.5 with all tasks finished and no other old pages open; it has not been re-verified on the DSH 0.4 series. If prompted to restart, follow the prompt.
- **Desktop** — Quit the app, then run `dsh plugin --profile desktop add "/absolute/path/new-version.tgz" --offline`. Reopen the app and check the version, models, CLI path and delegation defaults.

To roll back, install the previous package the same way. Reinstalling alone won’t undo changes to settings. Save a copy of the current data before [restoring individual files](docs/DETAIL_EN.md#upgrade-backup-and-recovery) so you don’t overwrite newer records. If an old settings tab won’t save a model selection, reopen it and try again.

The [updater](docs/DETAIL_EN.md#updater) checks for releases and downloads packages. It prints `Path:` after verification. You still need to install the package. `NO_RELEASE` means no official release is available.

## Help and feedback

Report issues at [GitHub Issues](https://github.com/MosCloud/dsh-provider-codexcli/issues). Include the plugin version, DSH version, Codex CLI version, reproduction steps and redacted error text or screenshots. Never post `~/.codex/auth.json`, tokens, API keys or private conversation content.

This project is licensed under the [MIT License](LICENSE). Maintenance and development entry points: [Contributing](docs/CONTRIBUTING.md), [Architecture](docs/ARCHITECTURE.md), [Maintainer guide](docs/MAINTAINER-GUIDE.md).

<a id="build-from-source"></a>
## Optional and maintenance notes

### Build from source

Skip this section if you already have a package. You need Node.js and npm. After cloning, check out the target version before `npm ci`; the default branch may not be the latest release. DSH loads `lib/` directly, so build after a fresh checkout.

```bash
git clone https://github.com/MosCloud/dsh-provider-codexcli.git dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci --include=peer --no-audit --no-fund
npm run build
```

The lockfile uses the standard npm registry. To use npmmirror, substitute this command for the `npm ci` above before building:

```bash
npm ci --include=peer --no-audit --no-fund --registry=https://registry.npmmirror.com
```

If an older lockfile still has mirror URLs in `resolved`, add `--replace-registry-host=registry.npmmirror.com` when using the default registry. After building, run `npm pack` and [install the resulting package](#install).

<a id="install-the-provider-manually"></a>
### Install the provider manually

Don't enable the bundle as well. This method doesn't install the `codex-agent` preset or dedicated tool, so you can't use `/codex-cli` or save dedicated defaults.

1. Replace both occurrences of `<profile>` with the actual profile name, then run these commands from the built project root:

   ```bash
   mkdir -p ~/.dsh/profiles/<profile>/node_modules
   ln -sfn "$PWD" ~/.dsh/profiles/<profile>/node_modules/dsh-provider-codexcli
   ```

2. Add this entry to `~/.dsh/profiles/<profile>/cordis.patch.yml`. Keep the ID `llm-codex-cli`: the settings panel uses it to find the configuration.

   ```yaml
   - insert:
       - id: llm-codex-cli
         name: dsh-provider-codexcli
         config:
           routeDefaultsVersion: 4
           routes:
             codex-cli:
               displayName: OpenAI (Codex CLI)
               mode: chat
               tools: false
               serviceTier: default
   ```

Restart DSH and check the registered provider and model list. To diagnose duplicate installations, check the actual providers, tools and presets, not just how often an ID occurs in the configuration.

Development commands, verification layers and contribution rules are in [Contributing](docs/CONTRIBUTING.md); current architecture and maintainer notes are in [Architecture](docs/ARCHITECTURE.md) and [Maintainer guide](docs/MAINTAINER-GUIDE.md); version changes and verification records are in [Changelog](docs/CHANGELOG.md) and [Fix log](docs/FIX-LOG.md).
