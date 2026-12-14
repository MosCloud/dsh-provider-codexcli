# Codex CLI 0.177.3 — programmatic integration surfaces (empirically probed)

Probe date: 2026-12-12 · machine: macOS (Darwin, arm64) · `codex-cli 0.177.3`
Auth: ChatGPT subscription (`auth_mode=chatgpt`), account plan `plus`
Everything below was **captured from real traffic**, not inferred from docs.

Artifacts in this directory:

| Path | What it is |
|---|---|
| `scripts/lib/appserver.mjs` | Reusable NDJSON JSON-RPC client for `codex app-server` |
| `scripts/00-framing-probe.mjs` | Wire-framing probe (LSP vs NDJSON) |
| `scripts/10-appserver-turn.mjs` | initialize → model/list → thread/start → turn/start, notification capture |
| `scripts/20-prompt-variants.mjs` | `codex debug prompt-input` config matrix (wrapper-text suppression) |
| `scripts/30-exec-timed.mjs` | `codex exec --json` with per-line ms timestamps |
| `scripts/40-appserver-deep.mjs` | Full session: auth/quota RPCs, 3 turns on one thread, `outputSchema`, `thread/read` |
| `scripts/50-reasoning-deltas.mjs` | Reasoning-delta + per-method verbatim payload capture |
| `logs/*.ndjson` | Raw app-server wire captures (every inbound message, timestamped) |
| `logs/*.json` | Structured summaries of each run |

---

## 0. TL;DR — the decision

**Use `codex app-server` over stdio, NDJSON framed, one long-lived process, thread-per-conversation.**
`codex exec --json` is unusable as a token transport: it emits **no deltas at all** (whole messages only).

| Need | Surface | Verdict |
|---|---|---|
| Token streaming for a chat UI | `app-server` → `item/agentMessage/delta` | ✅ only surface that streams |
| Multi-turn conversation | `app-server` → reuse `threadId`, **server keeps history** | ✅ client does not resend |
| Structured output | `turn/start.outputSchema` | ✅ works (returned `{"word":"PONG"}`) |
| Quota display | `account/rateLimits/read` + `account/rateLimits/updated` | ✅ |
| One-shot batch | `codex exec --json` | ⚠️ works, but 15–47 s, zero streaming |
| Raw LLM without codex wrapper | — | ❌ does not exist; wrapper is reducible to ~9.5 k input tokens, never to zero |

---

## 1. Wire framing — NDJSON, **not** LSP

`codex app-server --listen stdio://` speaks **newline-delimited JSON**, one JSON object per line.
There are **no `Content-Length` headers**, no `\r\n\r\n` separator, no LSP-style body.

Raw hex of the first bytes on stdout (`logs/00-framing.log` equivalent, `scripts/00-framing-probe.mjs`):

```
7b226964223a312c22726573756c74223a   →  {"id":1,"result":
7b22757365724167656e74223a22647368   →  {"userAgent":"dsh
```

Response to `initialize`, verbatim:

```json
{"id":1,"result":{"userAgent":"dsh-probe/0.177.3 (Mac OS 27.2.1; arm64) dumb (dsh-probe; 0.0.1)","codexHome":"/Users/zbw/.codex","platformFamily":"unix","platformOs":"macos"}}
```

Framing rules observed:

* Client → server: `{"jsonrpc":"2.0","id":N,"method":"...","params":{...}}\n` — the `jsonrpc` member is accepted (and echoed in nothing).
* Server → client responses: `{"id":N,"result":{...}}\n` or `{"id":N,"error":{"code":...,"message":"..."}}\n` — **no `jsonrpc` member**.
* Server → client notifications: `{"method":"...","params":{...},"emittedAtMs":<unix ms>}\n`.
* Server → client **requests** (approvals, tool calls, token refresh) reuse the same shape with an `id`; they must be answered or the turn hangs.
* One message per line; no length prefix; a 200 KB `model/list` payload arrives on a single line.

Errors are proper JSON-RPC error objects, e.g.:

```json
{"code":-32600,"message":"ephemeral threads do not support includeTurns"}
```

---

## 2. `codex app-server` session walkthrough (captured)

### 2.1 `initialize`

Request (from `scripts/10-appserver-turn.mjs`):

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{
  "clientInfo":{"name":"dsh-probe","title":"DSH Probe","version":"0.0.1"},
  "capabilities":{"experimentalApi":true,"requestAttestation":false,
    "optOutNotificationMethods":["remoteControl/status/changed","mcpServer/startupStatus/updated",
      "app/list/updated","fs/changed","skills/changed","thread/readState/changed"]}}}
```

Response: `{"id":1,"result":{"userAgent":"…","codexHome":"/Users/zbw/.codex","platformFamily":"unix","platformOs":"macos"}}`

`InitializeCapabilities` fields (`app-server-ts/InitializeCapabilities.ts`):

| Field | Type | Effect |
|---|---|---|
| `experimentalApi` | bool | opt into experimental methods/fields |
| `requestAttestation` | bool | opt into `attestation/generate` upstream header signing |
| `requiredHumanApproval` | bool? | route approvals to a human, one-shot decisions |
| `explicitGatewayOauth` | bool? | gateway OAuth login instead of browser |
| `optOutNotificationMethods` | string[]? | **suppress named notifications per connection** (use this to cut noise: `remoteControl/status/changed`, `mcpServer/startupStatus/updated`, `fs/changed`, `app/list/updated`) |
| `mcpServerOpenaiFormElicitation` | bool? | legacy `openai/form` MCP extension |
| `extensions` | map? | MCP extension settings |

### 2.2 `model/list`

Request: `{"jsonrpc":"2.0","id":2,"method":"model/list","params":{"limit":50,"includeHidden":false}}`

Response: `{"id":2,"result":{"data":[ …Model… ],"nextCursor":null}}` (5–5000 ms; see latency section).

### 2.3 `thread/start`

Request actually sent:

```json
{"jsonrpc":"2.0","id":3,"method":"thread/start","params":{
  "cwd":"/Users/zbw/Developer/dsh-provider-codexcli/probe/scratch",
  "model":"gpt-6.3-astra","approvalPolicy":"never","sandbox":"read-only","ephemeral":true,
  "baseInstructions":"You are a bare chat completion endpoint. Answer the user's message directly in plain text. Never call tools. Never describe plans.",
  "developerInstructions":null,
  "config":{"model_reasoning_effort":"low"}}}
```

Response (trimmed, but every top-level key shown):

```json
{"id":3,"result":{
  "thread":{"id":"01a26a97-a4c7-7752-9ef7-2716fca5501b","sessionId":"01a26a97-…",
            "model":"gpt-6.3-astra","modelProvider":"openai","reasoningEffort":"low",
            "status":{"type":"idle"},"ephemeral":true,"path":null,
            "cwd":"…/probe/scratch","originator":"dsh-probe","source":"vscode",
            "cliVersion":"0.177.3","canAcceptDirectInput":true,
            "environments":[{"environmentId":"local","cwd":"…/probe/scratch"}],"turns":[]},
  "model":"gpt-6.3-astra","modelProvider":"openai","serviceTier":"default",
  "disabledPluginIds":[],"cwd":"…/probe/scratch","runtimeWorkspaceRoots":["…/probe/scratch"],
  "instructionSources":["/Users/zbw/.codex/AGENTS.md"],
  "approvalPolicy":"never","approvalsReviewer":"auto_review",
  "sandbox":{"type":"readOnly","networkAccess":false},
  "activePermissionProfile":null,"reasoningEffort":"low","multiAgentMode":"explicitRequestOnly"}}
```

`instructionSources` is the smoking gun for prompt pollution: `$CODEX_HOME/AGENTS.md` is **always** injected.

#### `ThreadStartParams` — every field

| Field | Type | Controls | Probe result |
|---|---|---|---|
| `model` | `string\|null` | model id | ✅ `"gpt-6.3-astra"` honoured |
| `modelProvider` | `string\|null` | provider id (`openai`) | ✅ default `openai` |
| `serviceTier` | `string\|null` | `"priority"` = Fast (2× speed, more usage) | not exercised |
| `cwd` | `string\|null` | workspace root; drives AGENTS.md/project discovery | ✅ |
| `approvalPolicy` | `AskForApproval\|null` | `untrusted \| on-request \| never \| {granular:{…}}` | ✅ `never` → zero approval prompts |
| `approvalsReviewer` | `ApprovalsReviewer\|null` | `auto_review` | inherited from user config |
| `sandbox` | `SandboxMode\|null` | `read-only \| workspace-write \| danger-full-access` | ✅ `read-only` → `{"type":"readOnly","networkAccess":false}` |
| `config` | `map<string,JsonValue>\|null` | **per-thread config overrides**, same keys as `-c` | ✅ `{"model_reasoning_effort":"low"}` → `thread.reasoningEffort:"low"` |
| `serviceName` | `string\|null` | analytics service name | — |
| `baseInstructions` | `string\|null` | **replaces codex's 18.7 KB base prompt** | ✅ largest single win |
| `developerInstructions` | `string\|null` | extra developer message (appended, does not replace) | ✅ |
| `personality` | `Personality\|null` | **deprecated**, no longer selects a style | — |
| `ephemeral` | `bool\|null` | don't materialise the thread on disk (`path:null`) | ✅ |
| `sessionStartSource` | `"startup"\|"clear"` | analytics | — |
| `threadSource` | `string\|null` | free-form client classification | — |

There is **no `tools` field**. Tool availability is not negotiable per request (see §3.4).

### 2.4 `turn/start`

Request:

```json
{"jsonrpc":"2.0","id":4,"method":"turn/start","params":{
  "threadId":"01a26a97-a4c7-7752-9ef7-2716fca5501b",
  "input":[{"type":"text","text":"reply with exactly: PONG","text_elements":[]}]}}
```

Response (returns immediately, `status:"inProgress"`, 6 ms):

```json
{"id":4,"result":{"turn":{"id":"01a26a92-457c-7492-9e59-d02280efea78","status":"inProgress","items":[],…}}}
```

Structured-output turn:

```json
{"jsonrpc":"2.0","id":7,"method":"turn/start","params":{
  "threadId":"…","input":[{"type":"text","text":"Return the word PONG as JSON.","text_elements":[]}],
  "outputSchema":{"type":"object","properties":{"word":{"type":"string"}},
                  "required":["word"],"additionalProperties":false}}}
```

→ assistant text `{"word":"PONG"}` ✅

#### `TurnStartParams` — every field

| Field | Type | Purpose / probe result |
|---|---|---|
| `threadId` | `string` | **required**; reuse for follow-up turns ✅ |
| `input` | `UserInput[]` | `{type:"text",text,text_elements:[]}`; also `image`/`localImage`/`audio`/`localAudio`/`skill`/`mention` |
| `outputSchema` | `JsonValue\|null` | JSON-Schema-constrained final assistant message ✅ |
| `effort` | `ReasoningEffort\|null` (free string) | `low…persistent`; per-turn override ✅ |
| `summary` | `"auto"\|"concise"\|"detailed"\|"none"` | reasoning summary mode (no summaries emitted in practice, see §3.5) |
| `model` | `string\|null` | per-turn model override |
| `serviceTier` / `serviceTierForTurn` | `string\|null` | speed tier |
| `cwd` | `string\|null` | per-turn cwd override |
| `approvalPolicy` / `approvalsReviewer` / `sandboxPolicy` | null-able | per-turn permission overrides (`sandboxPolicy` is the object form: `{type:"readOnly",networkAccess:false}`) |
| `clientUserMessageId` | `string\|null` | client-side correlation id |
| `turnTrigger`, `parentTurnId`, `rootTurnId` | `string\|null` | sub-agent / delegation attribution only |
| `toolOutput` | `TurnToolOutput\|null` | inject tool results (for a client-side tool loop) |
| `disabledPluginIds` | `string[]\|null` | `[]` clears, omit preserves |
| `personality` | `Personality\|null` | deprecated |

---

## 3. The codex agent wrapper: how much can be removed

### 3.1 What the model actually receives (`codex debug prompt-input`)

Baseline (`logs/prompt-input.json`), 7 items / **75,211 JSON chars** ≈ **20,985 input tokens** — matching the
`inputTokens: 20985` reported by `thread/tokenUsage/updated`. So the prompt *is* the whole bill.

| # | type | role | chars | content |
|---|---|---|---|---|
| 0 | `additional_tools` | developer | 29,057 | 14 tool schemas: `functions.exec`, `functions.wait`, `functions.request_user_input_async`, `functions.send_message_to_user_async`, `functions.list_agent_models`, `clock.sleep`, `collaboration.{followup_task,interrupt_agent,list_agents,send_message,spawn_agent,wait_agent}`, `mcp__cua_repl.{js,js_reset}` |
| 1 | `message` | developer | 18,668 | **"You are Codex, an agent based on GPT-6…"** full agent system prompt |
| 2 | `message` | developer | 22,124 | `<skills_instructions>` + skill catalog (14 skill roots) |
| 3 | `message` | developer | 2,572 | `<multi_agent_role>` |
| 4 | `message` | developer | 897 | `<multi_agent_mode>` |
| 5 | `message` | user | 1,523 | `# AGENTS.md instructions` (from `$CODEX_HOME/AGENTS.md`) |
| 6 | `message` | user | 345 | the actual user prompt |

### 3.2 Suppression matrix (measured, `logs/prompt-variants.json` + `logs/prompt-*.json`)

| Variant | Total chars | Δ | Notes |
|---|---|---|---|
| baseline | 75,211 | — | user config as-is |
| `-c instructions="…"` | 56,944 | −18,267 | base prompt 18,668 → **401 chars** |
| + `include_permissions_instructions=false`, `include_apps_instructions=false`, `include_collaboration_mode_instructions=false`, `include_environment_context=false` | 46,285 | −10,659 | skills/tools block 22,124 → 12,029 |
| + `--disable plugins --disable hooks --disable memories` + `-c 'mcp_servers={}'` | 35,762 | −10,523 | `additional_tools` 29,057 → 20,413 |
| + `--disable apps` | 33,511 | −2,251 | app MCP namespaces dropped from `<tools>` |
| **`--disable apps,browser_use,computer_use,unified_exec,multi_agent` + all of the above** | **33,511** | **−55 %** | `unified_exec`/`multi_agent` flags did **not** remove `functions.exec` or `collaboration.*` |
| app-server measured `inputTokens` with `baseInstructions` + this config | **9,475** | −55 % vs 20,991 | `logs/appserver-tamed.ndjson` |

**Irreducible residue** (35,511 → ~9.5 k tokens after caching/prefix effects):

* `additional_tools` (12 tool schemas: `functions.exec`, `functions.wait`, `functions.request_user_input_async`, `functions.send_message_to_user_async`, `functions.list_agent_models`, `clock.sleep`, `collaboration.*`) — **20,413 chars, ~7 KB of it irreducible**
* `$CODEX_HOME/AGENTS.md` — `project_doc_max_bytes=0` does **not** remove it (it is user instructions, not project doc)
* `<multi_agent_role>` + `<multi_agent_mode>` blocks (feature `multi_agent_mode` is `removed`, `multi_agent` is `deprecated:true`, so neither flag turns them off)
* `<tools>` deferred-namespace text for any configured MCP server. `-c mcp_servers={}` **merges** rather than replaces,
  so the `node_repl` entry survives; **verified fix:** `-c 'mcp_servers.node_repl.enabled=false'` shrinks that block
  7,939 → 7,670 chars (`logs/prompt-final.json`, total 33,304 chars).

Rejected keys, verified by error message — do not waste time on them:

```
Error: unknown configuration field `tools.disabled_tools` for -c/--config.
Error: unknown configuration field `tool_mode` for -c/--config.
Error: unknown configuration field `features.skills` for -c/--config.
```

`-c experimental_use_unified_exec_tool=false` is *accepted* but changes nothing (tool count stays 12, 33,487 chars).

### 3.3 Working levers (verified)

```bash
codex app-server --listen stdio:// \
  --disable plugins --disable hooks --disable apps \
  --disable memories --disable browser_use --disable computer_use \
  -c 'notify=[]' \
  -c 'mcp_servers.node_repl.enabled=false' \
  -c 'include_permissions_instructions=false' \
  -c 'include_apps_instructions=false' \
  -c 'include_collaboration_mode_instructions=false' \
  -c 'include_environment_context=false' \
  -c 'model_reasoning_effort="low"' \
  -c 'instructions="You are a bare chat completion endpoint. Answer directly in plain text. Never call tools."'
```

and/or per-thread: `thread/start.baseInstructions`. Both routes work; `baseInstructions` is the cleaner one for a
DSH adapter because it is per-thread and needs no process restart.

`--ignore-user-config` exists **only** on `codex exec`. `app-server` and `debug prompt-input` reject it
(`error: unexpected argument '--ignore-user-config' found`). So an adapter that keeps `~/.codex/config.toml`
must neutralise it key-by-key, as above. (`CODEX_HOME` re-pointing would need a copy of `auth.json`; that risks
rotating the refresh token away from the live CLI, so it was not done.)

### 3.4 Can tool execution be disabled? — No switch, but the model can be told not to use it

* There is no `tools` field in `ThreadStartParams`/`TurnStartParams`, and no config key that removes the
  native tool schemas (`--disable unified_exec`, `--disable multi_agent` had no effect on `additional_tools`).
* `sandbox: "read-only"` + `approvalPolicy: "never"` makes any tool attempt either read-only or auto-denied.
* With `baseInstructions` = "… Never call tools …", **every** probe turn produced only
  `userMessage` + `agentMessage` items — no `commandExecution`, no `mcpToolCall`, no approval requests:

```json
{"t":4927.9,"method":"item/started","params":{"item":{"type":"userMessage","id":"01a26a97-b86d-…","content":[{"type":"text","text":"reply with exactly: PONG","text_elements":[]}]}}}
{"t":8317.1,"method":"item/completed","params":{"item":{"type":"agentMessage","id":"msg_0feebcb3…","text":"PONG","phase":"final_answer"},"contentTokenCount":3}}
```

For contrast, a prompt that *does* use a tool (via `codex exec`) yields `command_execution` items — see §4.3.
Tool-emission is therefore prompt-controlled, not policy-controlled. An adapter should keep
`approvalPolicy:"never"` + `sandbox:"read-only"` as the blast-radius backstop.

### 3.5 Reasoning deltas

Protocol supports `item/reasoning/textDelta` (with `contentIndex`) and
`item/reasoning/summaryTextDelta` (with `summaryIndex`) + `item/reasoning/summaryPartAdded`.
**Neither was ever emitted** in any probe: `reasoningOutputTokens: 0` at `effort=low`, `medium`, **and** `high`
with `model_reasoning_summary:"detailed"`, `show_raw_agent_reasoning:true`, `hide_agent_reasoning:false`.
Conclusion: this backend (ChatGPT-subscription Responses route) does not stream reasoning for these models —
the adapter must treat reasoning deltas as *possible but not promised*, never as a latency dependency.

---

## 4. `codex exec --json`

### 4.1 Event vocabulary (real, `logs/exec-timed-*.json`)

Trivial prompt:

```jsonl
{"type":"thread.started","thread_id":"01a26a93-c8f8-7743-9908-0ae9800fd38f"}
{"type":"turn.started"}
{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"PONG","phase":"final_answer"}}
{"type":"turn.completed","usage":{"input_tokens":23085,"cached_input_tokens":11008,"cache_write_input_tokens":0,"output_tokens":6,"reasoning_output_tokens":0}}
```

Tool-using prompt (`echo HELLO_FROM_TOOL`), showing every event type observed:

```jsonl
{"type":"thread.started","thread_id":"01a26a99-66c1-7c00-8aaf-839c64ac6dae"}
{"type":"turn.started"}
{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Running the command.","phase":"commentary"}}
{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"/bin/zsh -lc 'echo HELLO_FROM_TOOL'","aggregated_output":"","exit_code":null,"status":"in_progress"}}
{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"/bin/zsh -lc 'echo HELLO_FROM_TOOL'","aggregated_output":"HELLO_FROM_TOOL\n","exit_code":0,"status":"completed"}}
{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"HELLO_FROM_TOOL","phase":"final_answer"}}
{"type":"turn.completed","usage":{"input_tokens":46765,"cached_input_tokens":34304,"output_tokens":47,"reasoning_output_tokens":0}}
```

| Event | Payload | Notes |
|---|---|---|
| `thread.started` | `thread_id` | once per run |
| `turn.started` | — | |
| `item.started` | `item{id,type,…}` | **only for long-running items** (`command_execution`) — never for `agent_message` |
| `item.completed` | `item{id,type,text|command|aggregated_output|exit_code,status,phase}` | `phase`: `commentary` \| `final_answer` |
| `turn.completed` | `usage{input_tokens,cached_input_tokens,cache_write_input_tokens,output_tokens,reasoning_output_tokens}` | |
| *absent* | `item.updated`, `*.delta`, reasoning events | **no partial text, ever** |

`-o/--output-last-message <FILE>` and `--output-schema <FILE>` exist; `exec resume/fork <id>` exists.

### 4.2 Deltas: none. exec vs app-server

| | `codex exec --json` | `codex app-server` |
|---|---|---|
| Text streaming | ❌ whole `agent_message` only | ✅ `item/agentMessage/delta`, per token/chunk |
| Time to first visible char | = time to **full** message (11.5–21.9 s observed) | 2.24–8.25 s warm |
| Reasoning stream | none | methods exist, never fired |
| Usage | one `turn.completed.usage` | `thread/tokenUsage/updated` per turn + `account/rateLimits/updated` |
| Multi-turn | new process per run; `exec resume <id>` re-opens | in-memory thread, no resend |
| Verdict | batch only | **transport** |

---

## 5. Model catalog

### 5.1 `codex debug models` (live catalog, bundled+refreshed) — 15 entries

| slug | visibility | ctx | max ctx | effective | efforts | tool_mode | multi_agent |
|---|---|---|---|---|---|---|---|
| `gpt-6.3-astra` | list | 272,000 | 872,000 | 95 % | low/medium/high/xhigh/max/ultra/**persistent** | code_mode_only | v2 |
| `gpt-6.2-sol` | list | 500,000 | 872,000 | 95 % | low…ultra | code_mode_only | v2 |
| `gpt-6.2-astra` | list | 272,000 | 872,000 | 95 % | low…ultra | code_mode_only | v2 |
| `gpt-6-astra` | list | 272,000 | 872,000 | 95 % | low…ultra | code_mode_only | v2 |
| `gpt-6.1-sol` | list | 500,000 | 872,000 | 95 % | low…ultra | code_mode_only | v2 |
| `gpt-6.1-terra` | list | 500,000 | 872,000 | 95 % | low…ultra | code_mode_only | v2 |
| `gpt-6-sol` | list | 272,000 | 872,000 | 95 % | low…ultra | code_mode_only | v2 |
| `gpt-6-luna` | list | 272,000 | 872,000 | 95 % | low…max | code_mode_only | v2 |
| `gpt-5.6-sol` | list | 272,000 | 872,000 | 95 % | low…ultra | code_mode_only | v2 |
| `gpt-5.6-terra` | list | 272,000 | 872,000 | 95 % | low…ultra | code_mode_only | v2 |
| `gpt-5.6-luna` | list | 272,000 | 872,000 | 95 % | low…max | code_mode_only | v1 |
| `gpt-5.5` | list | 272,000 | 272,000 | 95 % | low/medium/high/xhigh | — | — |
| `gpt-daybreak-blue-latest` | **hide** | 272,000 | 872,000 | 95 % | low…ultra | code_mode_only | v2 |
| `gpt-daybreak-red-latest` | **hide** | 372,000 | 372,000 | 95 % | low…ultra | code_mode_only | v2 |
| `codex-auto-review` | **hide** | 272,000 | 872,000 | 95 % | low…max | code_mode_only | v1 |

### 5.2 `model/list` RPC — picker list, `Model` object fields

Run A (baseline process, 12 models, 5.0 s): `gpt-6.3-astra, gpt-6.2-sol, gpt-6.2-astra, gpt-6.1-terra, gpt-6.1-sol,
gpt-6-astra, gpt-6-sol, gpt-6-luna, gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna, gpt-5.5`
Run B (deep process, 9 models, 5 ms): same minus `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.5`.

`nextCursor: null` in both — the difference is **catalog-refresh state**, not pagination:
run A's process had refreshed (model refresh timed out repeatedly in stderr), run B's had fallen back to a
smaller cached set. An adapter must tolerate a shrinking/`null`-ish list and cache its own.

Per-model fields returned (`app-server-ts/v2/Model.ts`):

```json
{"id":"gpt-6.3-astra","model":"gpt-6.3-astra","displayName":"GPT-6.3-Astra",
 "description":"Our most capable and intuitive model.","upgrade":null,"upgradeInfo":null,
 "availabilityNux":null,"modelSpecialty":null,"hidden":false,"isDefault":true,
 "defaultReasoningEffort":"low",
 "supportedReasoningEfforts":[{"reasoningEffort":"low","description":"Fast responses with lighter reasoning"}, …],
 "inputModalities":["text","image","audio"],"supportsPersonality":false,
 "multiAgentVersion":"v2","additionalSpeedTiers":["fast"],
 "serviceTiers":[{"id":"priority","name":"Fast","description":"2x speed, increased usage"}],
 "defaultServiceTier":null,"availableAccessPrograms":null}
```

`modelContextWindow` reported in usage notifications: **258,400** = 272,000 × 95 % (the effective window).

### 5.3 `~/.codex/models_cache.json`

Top-level keys: `fetched_at`, `etag`, `client_version`, `identity`, `models`.
Sample header: `fetched_at: "2026-12-12T14:13:47.322783Z"`, `etag: W/"921e07e7c067e2b53760218ec711897e"`,
`client_version: 0.177.1`, `identity: "dc445148…"`.
`models` = array of 13 records; one record's keys:

```
slug, display_name, description, default_reasoning_level, supported_reasoning_levels,
shell_type, visibility, supported_in_api, priority, additional_speed_tiers, service_tiers,
available_access_programs, availability_nux, upgrade, model_messages,
include_skills_usage_instructions, include_plugin_usage_instructions,
include_apps_usage_instructions, default_reasoning_summary, support_verbosity,
default_verbosity, apply_patch_tool_type, web_search_tool_type, truncation_policy,
supports_image_detail_original, context_window, max_context_window, comp_hash,
effective_context_window_percent, experimental_supported_tools, input_modalities,
supports_search_tool, supports_experimental_context, use_responses_lite,
supports_reasoning_effort_updates, node_repl_auto_review_required, node_repl_disabled,
tool_mode, multi_agent_version, multi_agent_reasoning_effort
```

---

## 6. Latency (wall clock, this machine, this network)

| What | Measurement |
|---|---|
| `initialize` on a warm catalog cache | **69 ms** spawn→result |
| `initialize` when catalog refresh stalls | **10.9 s / 24.2 s / 31.0 s** |
| `thread/start` (warm) | **108 ms** |
| `thread/start` (cold process) | 5.2 s |
| `model/list` (warm) | 5 ms |
| `model/list` (refresh in flight) | 5.0 s |
| **turn 1** on a fresh-but-warm process, `effort=low` | 4.93 s → `userMessage` item, **8.25 s → first delta**, 8.35 s complete |
| **turn 2** same thread (warm) | 21 ms → `userMessage`, **2.24 s → first delta**, 2.51 s complete |
| **turn 3** same thread, `outputSchema` | 18 ms → `userMessage`, **2.46 s → first delta**, 2.57 s complete |
| heavy-taming process, turn 1 | 15.0 s → `userMessage`, 24.0 s → first delta (cold, catalog refresh stalling) |
| `codex exec --json` trivial | thread.started 3.9–5.2 s, turn.started 4.8–10.4 s, single message 11.5–21.9 s, **process exit 22.9–47.9 s** |
| `codex exec --json` tool round-trip (2 model calls + 1 command) | 28.7 s total |

Structure of a turn (from the timestamped sequence):

```
turn/start (6 ms) → turn/started → [4.9 s: prompt assembly, skills/MCP/hook setup] →
item/started(userMessage) → [3.3 s: model call] → item/started(agentMessage) →
item/agentMessage/delta ×N → turn/moderationMetadata → item/completed(agentMessage) →
thread/tokenUsage/updated → account/rateLimits/updated → turn/completed
```

**Everything expensive is per-process, not per-token.** Same-process follow-ups are 2.2–2.5 s; a fresh process
pays 8 s–31 s. That single fact dictates a pooled-process design.

stderr during startup (pollutes nothing on stdout, but explains the variance):

```
ERROR codex_models_manager::manager: failed to refresh available models: request timed out
ERROR codex_api::endpoint::responses_websocket: failed to connect to Responses WebSocket stage=Unknown
```

(`responses_websockets` is a `removed` feature in 0.177.3, so `--disable responses_websockets` does nothing.)

---

## 7. Multi-turn: state lives on the server

* Second `turn/start` with only the new user text on the **same** `threadId` answered "PONG" — i.e. the model saw
  turn 1. **No history is resent by the client.**
* `thread/tokenUsage/updated` grows cumulatively: turn 1 `total 17,498`, turn 2 `total 35,023` (`last` 17,525).
* `thread/read` exists but for `ephemeral:true` threads is rejected:
  `{"code":-32600,"message":"ephemeral threads do not support includeTurns"}`. With a persisted thread,
  `thread/read{includeTurns:true}` hydrates history; the doc-comment steers bulk clients to
  `thread/turns/list` + `thread/items/list` (paginated).
* `thread/resume`, `thread/fork`, `thread/archive`, `thread/unarchive`, `thread/compact/start`, `thread/revert`,
  `turn/steer`, `turn/interrupt` all exist as RPCs.

→ **Adapter design: session-based.** One `threadId` per DSH conversation; `turn/start` per user message.
Stateless-per-request (spawn fresh each time) costs 8–31 s per request — not viable for chat.

---

## 8. Quota / auth / error surfaces

`getAuthStatus{includeToken:false,refreshToken:false}`:

```json
{"authMethod":"chatgpt","authToken":null,"requiresOpenaiAuth":true}
```

`account/read`:

```json
{"account":{"type":"chatgpt","email":"<redacted>","planType":"plus","workspaceName":null},
 "userId":"user-Ni6xi0E6OaYG81Tvx0uvJfWp","requiresOpenaiAuth":true,
 "workspaceRouting":{"chatgptAccountId":"5c64d683-…","backendOrigin":"https://chatgpt.com",
                     "accountRoutingOverride":"NO_CONSTRAINT"}}
```

`account/rateLimits/read` (params `{}`), trimmed:

```json
{"ordinaryUsageAllowed":true,
 "rateLimits":{"limitId":"codex","limitName":null,
   "primary":{"usedPercent":91,"windowDurationMins":300,"resetsAt":1797092275},
   "secondary":{"usedPercent":30,"windowDurationMins":10080,"resetsAt":1797655116},
   "credits":{"hasCredits":true,"unlimited":false,"balance":"35737.8485230001"},
   "individualLimit":null,"spendControlReached":false,"planType":"plus","rateLimitReachedType":null},
 "rateLimitsByLimitId":{"codex":{ …same… }},
 "rateLimitResetCredits":{"availableCount":1,"credits":[{"id":"RateLimitResetCredit_…",
   "resetType":"codexRateLimits","status":"available","expiresAt":1798261624,
   "title":"Full reset (Weekly + 5 hr)"}]},
 "accountId":"5c64d683-1a97-4953-af6c-c0cf06b3a1b7","rateLimitUpsell":null}
```

`account/usage/read` → `{summary:{lifetimeTokens, peakDailyTokens, longestRunningTurnSec, currentStreakDays,
longestStreakDays}, dailyUsageBuckets:[{startDate,tokens}…]}` (accepts `{threadId}` for thread-scoped estimate).

**Free push channel:** every turn ends with `account/rateLimits/updated`

```json
{"method":"account/rateLimits/updated","params":{"rateLimits":{"limitId":"codex",
  "primary":{"usedPercent":91,"windowDurationMins":300,"resetsAt":1797092275},
  "secondary":{"usedPercent":30,"windowDurationMins":10080,"resetsAt":1797655116},
  "credits":{"hasCredits":true,"unlimited":false,"balance":"35737.8485230001"},
  "planType":"plus","rateLimitReachedType":null}},"emittedAtMs":1797084661163}
```

so a DSH adapter can surface quota without polling.

Turn-level failures arrive as `{"method":"error","params":ErrorNotification}` and/or
`turn/completed.turn.status:"failed"` with `turn.error`. `TurnStatus` = `inProgress|completed|failed|interrupted`
(and `turn.error` = `{message,…}`). Server→client requests that must be answered during a turn:
`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/tool/requestUserInput`,
`item/permissions/requestApproval`, `item/tool/call`, `mcpServer/elicitation/request`,
`account/chatgptAuthTokens/refresh`, `attestation/generate`, `applyPatchApproval`, `execCommandApproval`.
With `approvalPolicy:"never"` none were ever sent in our probes.

---

## 9. Notification reference (what to map where)

Observed on the wire (14 methods in a single plain turn), plus the full vocabulary from
`app-server-ts/ServerNotification.ts` (86 methods) and `ServerNotificationEnvelope.ts`.

### Text / reasoning / tool / usage / completion

| Method | Payload | DSH mapping |
|---|---|---|
| `thread/started` | `{thread}` | session created; read `thread.id` |
| `thread/status/changed` | `{threadId,status:{type:"idle"\|"active",activeFlags:[]}}` | busy indicator |
| `turn/started` | `{threadId,turn}` | request accepted |
| `item/started` | `{item,threadId,turnId,startedAtMs}` | begin block; `item.type` discriminates |
| **`item/agentMessage/delta`** | `{threadId,turnId,itemId,delta}` | **OpenAI `stream` chunk (`choices[0].delta.content`)** |
| `item/completed` | `{item,threadId,turnId,contentTokenCount?,completedAtMs}` | finalize block; `item.phase` = `commentary`\|`final_answer` |
| `item/reasoning/textDelta` | `{threadId,turnId,itemId,delta,contentIndex}` | raw CoT (never fired here) |
| `item/reasoning/summaryTextDelta` | `{…,delta,summaryIndex}` | `reasoning_content` (never fired here) |
| `item/reasoning/summaryPartAdded` | `{…,summaryIndex}` | reasoning section break |
| `item/plan/delta` | `{…}` | plan-mode text |
| `item/commandExecution/outputDelta` | `{…,chunk}` | tool stdout stream |
| `item/commandExecution/terminalInteraction` | `{…}` | PTY stdin echo |
| `item/fileChange/outputDelta`, `item/fileChange/patchUpdated` | `{…}` | patch stream |
| `item/mcpToolCall/progress` | `{…}` | MCP tool progress |
| `item/started/completed` with `item.type:"commandExecution"` | `{command,cwd,status,aggregatedOutput,exitCode,durationMs,commandActions}` | tool call block |
| `item.type:"mcpToolCall"` | `{server,tool,arguments,result,error,durationMs}` | MCP tool block |
| `item.type:"dynamicToolCall"` | `{tool,arguments,contentItems,success}` | client-provided tool |
| `item.type:"webSearch"`, `imageView`, `imageGeneration`, `collabAgentToolCall`, `contextCompaction` | per `ThreadItem` union | other block types |
| **`thread/tokenUsage/updated`** | `{threadId,turnId,tokenUsage:{total,last,modelContextWindow}}` | **usage / context gauge** |
| `account/rateLimits/updated` | `{rateLimits:{primary,secondary,credits,planType,…}}` | quota |
| `turn/moderationMetadata` | `{threadId,turnId,metadata:{prompt,generation,tool_call,tool_response}}` | safety classifier result (`is_blocked`, category flags) |
| **`turn/completed`** | `{threadId,turn:{id,status,items,error,durationMs,startedAt,completedAt}}` | **`[DONE]` + finish_reason** |
| `turn/diff/updated`, `turn/plan/updated` | `{…}` | diff/plan panels |
| `error` | `ErrorNotification` | error frame |
| `warning`, `configWarning`, `deprecationNotice`, `guardianWarning` | `{…}` | non-fatal notices |
| `hook/started`, `hook/completed` | `{…}` | user hook lifecycle (3× per turn in baseline — disable with `--disable hooks`) |
| `account/updated`, `account/login/completed`, `account/gatewayOAuth/changed` | `{…}` | auth state |
| `mcpServer/startupStatus/updated`, `mcpServer/oauthLogin/completed`, `mcpServer/event/stream/notification` | `{…}` | MCP lifecycle |
| `fs/changed`, `skills/changed`, `app/list/updated`, `remoteControl/status/changed` | `{…}` | noise → `optOutNotificationMethods` |
| `thread/realtime/*` (11 methods) | `{…}` | realtime voice/SDP — unused |
| `rawResponse/completed`, `rawResponseItem/completed` | raw Responses API items | escape hatch: **the underlying model payload** |
| `model/rerouted`, `model/verification`, `model/safetyBuffering/updated` | `{…}` | routing/safety |
| `process/outputDelta`, `process/exited`, `command/exec/outputDelta` | `{…}` | standalone `command/exec` RPC |

`_meta`: every notification carries `emittedAtMs` (unix ms) — useful for measuring server-side vs transport latency.

---

## 10. Recommendation for the DSH "OpenAI" provider

### 10.1 Transport choice

```
codex app-server --listen stdio://        (NDJSON, long-lived, pooled)
```

* One process serves many threads; keep it warm (cold start 8–31 s, warm turn 2.2 s).
* Pool size 1–2 is enough (threads are independent); recycle on crash, on `model/list` shape change, or after N turns.
* Never spawn per request. Never use `codex exec --json` for streaming.

### 10.2 Request/response mapping

| OpenAI-compatible | codex app-server |
|---|---|
| `model` | `thread/start.model` (+ `turn/start.model` on change) |
| `messages[system]` | `thread/start.baseInstructions` (per-thread; replaces codex's 18.7 KB prompt) |
| `messages[developer]` | `thread/start.developerInstructions` |
| `messages[user]` (each turn) | `turn/start.input:[{type:"text",text,text_elements:[]}]` — **send only the new user text**; the server owns history |
| `temperature` / `top_p` / `max_tokens` | **absent** — no such knobs. `max_tokens` must be emulated client-side (cut the stream) |
| `response_format` / JSON mode | `turn/start.outputSchema` |
| `reasoning_effort` | `turn/start.effort` (`low…persistent`) or `thread/start.config.model_reasoning_effort` |
| `tools` / `tool_choice` | **unsupported.** Codex's own tool set is always advertised; tools cannot be added or removed per request |
| stream chunk | `item/agentMessage/delta.delta` |
| `finish_reason:"stop"` | `turn/completed` with `turn.status:"completed"` |
| `finish_reason:"length"` | `turn/completed` after `contextCompaction` / truncation; inspect `thread/tokenUsage/updated.last` |
| `usage.prompt_tokens` | `thread/tokenUsage/updated.tokenUsage.last.inputTokens` |
| `usage.completion_tokens` | `…last.outputTokens` (+ `reasoningOutputTokens`) |
| `usage.cached_tokens` | `…last.cachedInputTokens` |
| error frame | `error` notification, or `turn.status:"failed"` + `turn.error` |
| cancel | `turn/interrupt {threadId, turnId}` |
| quota endpoint | `account/rateLimits/read`; push via `account/rateLimits/updated` |
| auth check | `getAuthStatus` → `{authMethod:"chatgpt"}` |
| `[DONE]` | after `turn/completed` closes the stream |

### 10.3 Process spawn recipe (copy-paste)

```bash
codex app-server --listen stdio:// \
  --disable plugins --disable hooks --disable apps --disable memories \
  --disable browser_use --disable computer_use \
  -c 'notify=[]' \
  -c 'mcp_servers.node_repl.enabled=false' \
  -c 'include_permissions_instructions=false' \
  -c 'include_apps_instructions=false' \
  -c 'include_collaboration_mode_instructions=false' \
  -c 'include_environment_context=false' \
  -c 'model_reasoning_effort="low"' \
  -c 'instructions="You are a bare chat completion endpoint. Answer the user directly in plain text. Never call tools."'
```

then per conversation:

```json
{"jsonrpc":"2.0","id":1,"method":"thread/start","params":{
  "cwd":"<writable scratch dir>","model":"gpt-6.3-astra","ephemeral":true,
  "approvalPolicy":"never","sandbox":"read-only",
  "baseInstructions":"You are a bare chat completion endpoint. Answer directly in plain text. Never call tools.",
  "config":{"model_reasoning_effort":"low"}}}
```

and per user message:

```json
{"jsonrpc":"2.0","id":2,"method":"turn/start","params":{
  "threadId":"<thread.id>","input":[{"type":"text","text":"<user>","text_elements":[]}]}}
```

### 10.4 Residual costs to accept (and to surface)

* **~9.5 k input tokens of fixed overhead** per fresh thread (tool schemas, `multi_agent_*` blocks,
  `$CODEX_HOME/AGENTS.md`). Cached after the first turn (`cachedInputTokens` 5.9–17.4 k), but the first turn
  of every thread pays it — count it against the subscriber's 5 h/weekly windows.
* **`AGENTS.md` leakage**: the user's `~/.codex/AGENTS.md` (plus any project `AGENTS.md` under `cwd`) is injected
  as *user* instructions and can override DSH's own system prompt. Mitigation: `cwd` → a directory with no
  `AGENTS.md`/`CLAUDE.md`, and accept the `$CODEX_HOME` one as unavoidable.
* **Codex's tool surface is always advertised.** A model that ignores "never call tools" can emit
  `commandExecution`; `sandbox:"read-only"` + `approvalPolicy:"never"` bounds the damage, but a DSH adapter
  should still filter non-`agentMessage` items out of the stream.
* **No `temperature`/`max_tokens`/`stop`**: strict OpenAI parity is impossible; expose these as no-ops or reject.
* **Variance from network-dependent startup** (model-catalog refresh, WebSocket probe, MCP launch): keep a warm
  pool and a health check on `initialize` latency.
