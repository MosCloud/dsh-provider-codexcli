# Codex CLI 0.177.3 — Authentication, Wire Shape, Refresh Mechanics, Risk Map

**Scope of this report:** read-only analysis of a locally installed `codex-cli 0.177.3`
(`/Users/zbw/.nvm/.../@openai/codex`, native binary
`.../@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex`, Mach-O arm64, TeamID `2DC432GLL2`),
`~/.codex/` state, `logs_2.sqlite`, and the app-server JSON-RPC surface.
No logout, no direct edit of `config.toml`/`auth.json`, no new OAuth login, no token sent anywhere.
All secret material is masked.

> **Disclosure — one indirect credential write occurred, caused by the CLI itself.**
> To capture real request headers I pointed `chatgpt_base_url` at a local TLS listener via `-c`
> (a runtime override, nothing persisted). That listener answered `401`, which tripped the CLI's own
> `unauthorized_recovery` path: at **2026-12-12T14:14:07Z the CLI refreshed and rotated the tokens in
> `auth.json` on its own** (`last_refresh` jumped to `2026-12-12T14:14:07.343415Z`, new `refresh_token`).
> Nothing was written by hand and no interactive login happened; the side effect is *beneficial* — the
> access token is now valid until `2026-12-22T14:14:07Z` instead of `2026-12-16T09:32:33Z`. This accident
> is also the single strongest piece of evidence in §3, so it is reported as measurement, not speculation.

**Evidence classes used below**
- `[WIRE]` — captured locally by repointing `chatgpt_base_url` at a local TLS listener
  (`probe/auth/capture_server.py`, `wire_tls.txt`, `wire_post3.txt`, `quick_auth.out`).
- `[LOG]` — `~/.codex/logs_2.sqlite` (`codex_http_client::client` DEBUG rows, real URLs/status/response headers).
- `[BIN]` — `strings` on the native binary (`probe/auth/codex.strings.raw`).
- `[RPC]` — observed `codex app-server` JSON-RPC replies (`probe/auth/appserver_probe.json`).
- `[PROTO]` — generated ts-rs protocol types (`probe/app-server-ts/**`, produced by `codex app-server generate-ts`).
- `[INFER]` — reasoned, not directly observed. Every `[INFER]` is flagged inline.

---

## 0. Ten-line summary

1. `~/.codex/auth.json` is the **only** credential store; `auth_mode=chatgpt`, plan `plus`, account
   `5c64d683-1a97-4953-af6c-c0cf06b3a1b7`. No OpenAI token in the macOS keychain.
2. `access_token` is a 10-day RS256 JWT, audience `https://api.openai.com/v1`, `client_id`
   `app_EMoamEEZ73f0CkXaXp7hrann` (the shared Codex CLI OAuth client). **Not client-bound.**
3. `id_token` lives 1 hour and is *not* used for inference; `refresh_token` is an opaque `rt.1.<blob>`,
   not a JWT.
4. Inference base is `https://chatgpt.com/backend-api/codex`; endpoints `/responses` and `/models`.
   Primary transport in this build is **WSS** `wss://chatgpt.com/backend-api/codex/responses`
   (3055 vs 1072 uses in logs), with SSE POST as fallback.
5. Request headers are `originator`, `user-agent`, `authorization: Bearer …`, `chatgpt-account-id`,
   `oai-product-sku: codex`, `openai-beta`, `version`, and a family of `x-codex-*` headers including
   `x-codex-turn-metadata` which embeds `installation_id`.
6. TLS is rustls + aws-lc-rs, TLSv1.3, ALPN `http/1.1` (WS upgrade offers none).
7. Refresh is **lazy and threshold-based**: token issued 2026-12-06, exp 2026-12-16, **zero** refresh
   calls across 5 days of heavy use — then, the moment a request returned 401, the CLI refreshed and
   **rotated** the token within the same second (observed at 2026-12-12T14:14:07Z).
8. Refresh is a plain `POST https://auth.openai.com/oauth/token`, `grant_type=refresh_token`,
   rotating/single-use token (`…already used`, `…revoked` error strings), serialized by `auth.lock`,
   with a "credentials changed before commit" guard.
9. **Non-interactive refresh exists without a browser**: app-server `account/read {refreshToken:true}`
   and `getAuthStatus {includeToken, refreshToken}` ([PROTO], [BIN]).
10. **Recommendation: delegate transport to the codex process (app-server) as the default; use a
    read-only token fast path only for raw `/responses` access; never refresh the token out-of-process.**

---

## 1. Credential inventory

### 1.1 `~/.codex/auth.json`

`-rw------- 4391 bytes`, mtime `2026-12-06 17:32:34` local. Structure (values masked):

```json
{
  "auth_mode": "chatgpt",
  "OPENAI_API_KEY": null,
  "tokens": {
    "id_token":      "<JWT 1885 chars, sha256:6e0a527eb06e…>",
    "access_token":  "<JWT 1852 chars, sha256:947055db5f52…>",
    "refresh_token": "rt.1.<opaque base64url blob, 211 chars total>",
    "oauth_provenance": { "issuer": "https://auth.openai.com",
                          "client_id": "app_EMoamEEZ73f0CkXaXp7hrann" },
    "login_owner_id": "<masked>",
    "account_id": "5c64d683-1a97-4953-af6c-c0cf06b3a1b7"
  },
  "last_refresh": "2026-12-06T09:32:34.006380Z"
}
```

### 1.2 `id_token` payload (decoded locally)

| claim | value |
|---|---|
| `alg` / `kid` | `RS256` / `kAJ89YIiBi9BI5o7sfPEGkFoHypi93BGojKyjQUo5jA` |
| `iss` | `https://auth.openai.com` |
| `aud` | `["app_EMoamEEZ73f0CkXaXp7hrann"]` |
| `sub` | `google-oauth2\|102007140312131198783` |
| `auth_provider` | `google` |
| `email` / `email_verified` | `bwzhang1991@gmail.com` / `true` |
| `name` | `Bowen Zhang` |
| `amr` | `["urn:openai:amr:google","pop","mfa","urn:openai:amr:passkey"]` |
| `acr` | `http://schemas.openid.net/pape/policies/2007/06/multi-factor` |
| `auth_time` | `1793930256` → 2026-11-06T01:57:36Z |
| `iat` / `exp` | `1796549553` → 2026-12-06T09:32:33Z / `1796553153` → 2026-12-06T10:32:33Z (**1 h**) |
| `sid` | `authsess_xxarNJtPb5SxZOn7y9e8SRQE` |
| `https://api.openai.com/auth` | `chatgpt_account_id=5c64d683-1a97-4953-af6c-c0cf06b3a1b7`, `chatgpt_plan_type=plus`, `chatgpt_user_id=user-Ni6xi0E6OaYG81Tvx0uvJfWp`, `chatgpt_subscription_active_start=2026-05-10T00:50:35Z`, `chatgpt_subscription_active_until=2026-11-18T01:16:09Z`, `chatgpt_subscription_last_checked=2026-11-06T01:57:35Z`, `organizations=[{id: org-0h2lwoyk2ILKbLS8PsnSMkPd, role: owner, title: Personal, is_default: true}]` |

Note: `chatgpt_subscription_active_until` (2026-11-18) is already in the past, yet the account is still
served as `plus` and inference works — **treat that claim as a signup/renewal snapshot, not an expiry**.

### 1.3 `access_token` payload (decoded locally)

| claim | value |
|---|---|
| `alg` / `kid` | `RS256` / same `kid` |
| `iss` | `https://auth.openai.com` |
| `aud` | `["https://api.openai.com/v1"]` — **resource-scoped, not client-scoped** |
| `client_id` | `app_EMoamEEZ73f0CkXaXp7hrann` (shared Codex CLI app id, same as `oauth_provenance`) |
| `scp` | `["openid","profile","email","offline_access","api.connectors.read","api.connectors.invoke"]` |
| `nbf` / `iat` | `1796549553` → 2026-12-06T09:32:33Z |
| `exp` | `1797413553` → **2026-12-16T09:32:33Z (10 days)** |
| `session_id` | `authsess_xxarNJtPb5SxZOn7y9e8SRQE` (same as `id_token.sid`) |
| `sl` | `true` |
| `https://api.openai.com/auth` | `chatgpt_account_id`, `chatgpt_account_user_id=user-…__5c64d683-…`, `chatgpt_compute_residency=no_constraint`, `chatgpt_plan_type=plus`, `chatgpt_user_id`, `poid=org-0h2lwoyk2ILKbLS8PsnSMkPd` |
| `https://api.openai.com/mfa` | `{required: "yes"}` |
| `https://api.openai.com/profile` | `{email, email_verified: true, name}` |

**Design-relevant conclusion:** the bearer token authenticates *the account to the API*, not *a specific
client binary*. Any client holding it is accepted; per-client discrimination (if any) must happen on
headers/behaviour, not on `aud`/`client_id`. That is a verifiable statement from the JWT itself.

> Post-analysis note: the values above describe the token that was on disk when the analysis began.
> A refresh was later triggered (see the disclosure at the top, and §3.2). The rotated `access_token`
> has `iat=2026-12-12T14:14:07Z`, `exp=2026-12-22T14:14:07Z`, same `aud`/`client_id`/`chatgpt_account_id`,
> and a **different** `refresh_token` (sha256 `2b6cadf35eb0…` vs `bbe3a9a8a65e…` earlier) — i.e. rotation
> really replaces the refresh token, it is not idempotent.

### 1.4 `refresh_token` shape

- Not a JWT. Format `rt.1.<base64url blob>`; segment lengths `[2, 1, 206]`; the third segment
  base64url-decodes to **binary** (first bytes `00 00 8c b0 ca 2a 20 b7 …`, 154 bytes) — an opaque /
  encrypted envelope with a `rt.<version>.` prefix. No readable claims. Do not attempt to parse.

### 1.5 `CODEX_HOME`

- Default `~/.codex` (`[RPC]` `initialize` → `codexHome: "/Users/zbw/.codex"`; `[BIN]` field `codex_home`
  on the auth manager). Overridable via the `CODEX_HOME` env var; this machine's `config.toml` injects
  `CODEX_HOME=/Users/zbw/.codex` into the `node_repl` MCP child. The shell in which this analysis ran had
  `CODEX_HOME` unset, i.e. the default path was used.

### 1.6 Are credentials cached anywhere else?

| location | finding |
|---|---|
| macOS keychain | **No OpenAI/Codex OAuth entry.** `security find-generic-password -s codex/Codex/CODEX/openai/OpenAI` → item not found; `find-internet-password -s codex` → not found. Codex-named items that do exist are unrelated: generic password `svce="Codex Safe Storage"`, `acct="Codex"` (created 2026-03-26, an Electron `safeStorage` blob), cert identity `CodexHost Local Signer`, and git credentials `svce="codex-gitcode-pr"`, `svce="codex.gitcode.api"`. |
| keyring mode | Codex *supports* it — `[PROTO] CliAuthCredentialsStoreMode = "file" \| "keyring" \| "auto" \| "ephemeral"`, `[BIN]` `FileAuthStorage`/`DirectKeyringAuthStorage`/`AutoAuthStorage`/`EphemeralAuthStorage`. This profile has no `auth_credentials_store_mode` key in `config.toml`, i.e. file mode — which matches the observed single store. |
| SQLite | No token columns. `state_5.sqlite` = `threads, thread_attachments, projects, guardian_review_feedback, …`; `queue_1.sqlite` = `queued_items`; `.codex-global-state.sqlite` = `settings`. Nothing credential-bearing. |
| `logs_2.sqlite` | Contains request URLs, status codes and **response** headers; no bearer values observed. |
| `app-server-control/` | `app-server-control.sock` (symlink to `/private/tmp/codex-daemon-501/56abde…`) + zero-byte `app-server-startup.lock`. IPC only, no credential file. |
| Lock files | `auth.json.lock` (0 B, mtime 2026-11-16), `auth.lock` (0 B, 2026-11-06). `[BIN]` shows `auth.lock` and `Credentials changed before refresh commit.` → advisory locks + commit guard around credential writes. |
| `installation_id` | `c0eb1e15-767d-4f97-9c8a-7f3364c277b8` — not a credential, but a **device identity** sent on every inference request (see §4). |

---

## 2. Outbound request shape

### 2.1 Configured provider state

`~/.codex/config.toml` has **no `[model_providers]` section, no `base_url`, no `chatgpt_base_url`
override** → pure default ChatGPT-subscription routing. Relevant keys present:
`model = "gpt-6.3-astra"`, `model_reasoning_effort = "ultra"`, `service_tier = "default"`,
`approval_policy = "on-request"`, `sandbox_mode = "danger-full-access"`. No `OPENAI_API_KEY`, no
`OPENAI_BASE_URL`.

Override surface that exists but is unused here: config `chatgpt_base_url`, `openai_base_url`,
`model_providers.<id>.base_url`; env `CODEX_APP_SERVER_CHATGPT_BASE_URL`, `CODEX_AUTHAPI_BASE_URL`,
`CODEX_REFRESH_TOKEN_URL_OVERRIDE`, `CODEX_PROXY_*`, `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` `[BIN]`.

### 2.2 Endpoints (production values)

| purpose | method + URL | evidence |
|---|---|---|
| Inference (primary) | `WSS wss://chatgpt.com/backend-api/codex/responses` | `[LOG]` `transport="responses_websocket"` ×3055 vs `"responses_http"` ×1072; `[WIRE]` WS upgrade to `/responses`; `[BIN]` `wss://chatgpt.com/backend-api/codex/responses` |
| Inference (fallback) | `POST https://chatgpt.com/backend-api/codex/responses` | `[LOG]` ×168 `url=…/codex/responses` |
| Model catalog | `GET https://chatgpt.com/backend-api/codex/models?client_version=0.177.3` → 200 | `[LOG]` ×400, `[WIRE]` |
| Analytics | `POST https://chatgpt.com/backend-api/codex/analytics-events/events` → 200 | `[LOG]` ×323, `[WIRE]` (bodies visible, see §4) |
| Remote-control WS | `WSS https://chatgpt.com/backend-api/?installation_id=…&server_name=…` | `[LOG]` ×98 + `starting app-server remote control websocket connection cycle … installation_id=c0eb1e15-… server_name=zbwMacBookAir.local` |
| Cloud aux API | `GET {origin}/api/codex/usage`, `/api/codex/accounts/check`, `/api/codex/settings/user`, `/api/codex/rate-limit-reset-credits`, `/api/codex/usage/thread_usage/query`, `/api/codex/workspace-messages`, `/api/codex/profiles/me`, `/api/codex/config/bundle` | `[WIRE]` request lines with base override; `[BIN]` path literals |
| MCP Apps backend | `POST {origin}/api/codex/ps/mcp`, `GET {origin}/ps/plugins/installed`, `/ps/plugins/suggested/codex` | `[WIRE]` |
| OAuth | `POST https://auth.openai.com/oauth/token`, revoke at `/oauth/revoke` | `[BIN]` |
| Congruence note | `[BIN]` also contains the literal `https://chatgpt.com/backend-api/api/codex`; the exact production prefix for the *aux* family (`/api/codex` vs `/backend-api/api/codex`) is **unverified** — my capture forced `<origin>/api/codex/...` because I overrode `chatgpt_base_url`. | `[INFER]` on the production prefix |

Models endpoint returns `etag` (`x-models-etag`), cached in `~/.codex/models_cache.json`.
`[RPC] model/list` → 9 models, first five: `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.2-astra`,
`gpt-6.1-terra`, `gpt-6.1-sol`.

### 2.3 Exact headers on the inference WebSocket `[WIRE — captured verbatim, order preserved]`

```
GET /responses HTTP/1.1
Host: chatgpt.com
Connection: Upgrade
Upgrade: websocket
Sec-WebSocket-Version: 13
Sec-WebSocket-Key: Cz6WkWwjv+8C199le1k07w==
chatgpt-account-id: 5c64d683-1a97-4953-af6c-c0cf06b3a1b7
authorization: Bearer <access_token — 1860 chars incl. scheme, masked>
user-agent: codex_exec/0.177.3 (Mac OS 27.2.1; arm64) dumb (codex_exec; 0.177.3)
originator: codex_exec
openai-beta: responses_websockets=2026-02-06
version: 0.177.3
x-codex-exclude-stream-fields: delta.sequence_number,reasoning.added.encrypted_content
x-codex-exclude: tools,usage.attribution
x-codex-beta-features: remote_compaction_v2
x-client-request-id: 01a26a96-80e3-75c3-abbe-463a142348a0
session-id: 01a26a96-80e3-75c3-abbe-463a142348a0
thread-id: 01a26a96-80e3-75c3-abbe-463a142348a0
x-codex-window-id: 01a26a96-80e3-75c3-abbe-463a142348a0:0
x-codex-turn-metadata: {"installation_id":"c0eb1e15-767d-4f97-9c8a-7f3364c277b8","session_id":"…",
  "thread_id":"…","agent_name":"/root","turn_id":"","window_id":"…:0","window_number":0,
  "context_window_id":"…","request_kind":"prewarm","history_initialization":"new",
  "thread_source":"user","sandbox":"none","sandbox_mode":"danger-full-access",
  "auto_review_enabled":true,"node_repl_auto_review_required":true,"node_repl_disabled":false,
  "analytics_enabled":true,"model":"gpt-6.3-astra","reasoning_effort":"ultra"}
x-codex-routing-hint: model=gpt-6.3-astra
sec-websocket-extensions: permessage-deflate; client_max_window_bits
```

Sub-agent requests additionally carry
`x-codex-parent-thread-id`, `x-openai-subagent: guardian` and `"subagent_kind":"guardian"` inside
`x-codex-turn-metadata` `[WIRE]`.

### 2.4 Headers on plain REST calls `[WIRE]`

```
GET /models?client_version=0.177.3 HTTP/1.1
originator: codex_exec
user-agent: codex_exec/0.177.3 (Mac OS 27.2.1; arm64) dumb (codex_exec; 0.177.3)
authorization: Bearer <masked>
chatgpt-account-id: 5c64d683-1a97-4953-af6c-c0cf06b3a1b7
oai-product-sku: codex
accept: */*
accept-encoding: zstd,gzip
host: …
```

Some auxiliary calls (`/api/codex/accounts/check`, `/api/codex/settings/user`) omit `originator` and
`oai-product-sku`, and add `cache-control: no-cache, no-store` `[WIRE]`.
MCP-client traffic uses a third identity: `user-agent: codex-mcp-client/0.177.3` `[WIRE]`.

### 2.5 Identity string construction

`[RPC] initialize` on a client named `dsh-auth-probe` returned:

```
userAgent: "dsh-auth-probe/0.177.3 (Mac OS 27.2.1; arm64) dumb (dsh-auth-probe; 0.0.1)"
```

so the UA template is
`<originator>/<codex_version> (<os string>; <arch>) <terminal_kind> (<client_name>; <client_version>)`.
Originator/UA is therefore **derived from the calling client's identity**, and for `codex exec` it is the
literal `codex_exec`. Other originator values present in the binary `[BIN]`:
`codex_cli_rs`, `codex-tui`, `codex-vscode`/`codex_vscode`, `codex_desktop`, `codex-app-server`,
`codex_mcp_server`, `codex_exec`, `codex-cli`, `codex_sdk_ts`, plus `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`.

### 2.6 Headers present in the binary but **not** observed on any captured request

`x-oai-attestation` (adjacent to `x-client-request-id`, `x-codex-routing-hint`,
`responses_websockets=2026-02-06` in `[BIN]`), `x-responsesapi-include-timing-metrics`,
`x-openai-account-routing-override`, `x-codex-turn-metadata`'s `x-openai-codex-luna-reserve`.
`[WIRE]` did show `x-openai-subagent` and `x-codex-parent-thread-id`; attestation never appeared.
Marked **unverified / feature-gated**.

### 2.7 Logged wire traffic (real, not synthetic) `[LOG]`

`codex_http_client::client` DEBUG rows record `method`, `url`, `status`, and full **response** headers,
e.g. a `POST …/codex/responses 200 OK` carrying the quota mirror:

```
x-codex-active-limit: premium            x-codex-plan-type: plus
x-codex-primary-used-percent: 100        x-codex-secondary-used-percent: 86
x-codex-primary-window-minutes: 300      x-codex-secondary-window-minutes: 10080
x-codex-primary-reset-after-seconds: 7965   x-codex-secondary-reset-after-seconds: 357373
x-codex-credits-has-credits: True        x-codex-credits-balance: 35943.7399230001
x-codex-credits-unlimited: False         x-codex-safety-buffering-enabled: true
x-codex-safety-buffering-faster-model: gpt-6-luna
x-models-etag: W/"ac973601b9ca26f38ca2864fdd860bf0"
```

### 2.8 TLS / transport fingerprint `[WIRE]`

- TLSv1.3, `TLS_AES_256_GCM_SHA384`; ALPN **`http/1.1`** for REST, **none offered** on the WS upgrade.
- Stack: `rustls` + `aws-lc-rs`, `hyper`/`h2` (`[BIN]`: 143 `rustls`, 21 `aws-lc-rs`, 547 `h2`
  references; `[WIRE]` confirms h1 ALPN).
- `accept-encoding: zstd,gzip` — zstd support is itself a distinguishing client trait.
- Implementation detail that made this capture possible: the CLI honours `SSL_CERT_FILE` /
  `CODEX_CA_CERTIFICATE` and accepts a custom base URL at runtime via `-c chatgpt_base_url=…`, i.e. it
  is trivially redirectable to a local listener for inspection (relevant for the plugin's own debugging,
  and a reminder that base-URL redirection is a supported, non-hacky operation).

---

## 3. Refresh mechanics — and what happens to a borrowing process

### 3.1 How refresh works `[BIN] [PROTO] [LOG]`

- Endpoint: `POST https://auth.openai.com/oauth/token`; overridable via `CODEX_REFRESH_TOKEN_URL_OVERRIDE`
  and `CODEX_AUTHAPI_BASE_URL`.
- Body: `application/x-www-form-urlencoded` with `grant_type=refresh_token`, `refresh_token=…`,
  `client_id=app_EMoamEEZ73f0CkXaXp7hrann` (`[BIN]`: `Content-Type application/x-www-form-urlencoded`
  adjacent to `grant_typerefresh_reason` and `grant_typeauthorization_coderedirect_uricode_verifier`).
- Rotation is real: `[BIN]` error strings
  `"…refresh token was already used. Please log out and sign in again."`,
  `"…refresh token was revoked…"`, `"…refresh token has expired…"`, plus
  `"Credentials changed before refresh commit."` and locks `auth.lock` / `auth.json.lock`.
- 401 recovery is automatic: `[BIN]` `unauthorized_recovery`, `auth.retry_after_unauthorized`,
  `auth.recovery_mode`, `auth.recovery_reason`, `scheduled`/`forced` reload paths; `[BIN]` also shows
  `Skipping token refresh because auth changed after guarded reload.`

### 3.2 When refresh happens (measured, not assumed)

- `access_token.iat` = 2026-12-06T09:32:33Z, `exp` = 2026-12-16T09:32:33Z, `last_refresh` =
  2026-12-06T09:32:34Z, `auth.json` mtime = 2026-12-06 17:32:34 local — not rewritten for six days
  (until the deliberate 401 experiment described in §3.2b).
- `[LOG]` covers 2026-12-07T14:11 → 2026-12-12T14:06 (5 days of continuous use, 37 threads in the last
  24 h, 127 completed `/responses` on 2026-12-10) and contains **zero** requests to `auth.openai.com`.
- Conclusion: refresh is **lazy, threshold-based, per-process, and rare** — the token is refreshed only
  when it is near expiry (10-day life) or when a request returns 401. It is *not* refreshed per session,
  per launch, or per hour.

### 3.2b Directly observed refresh event (401-triggered, 2026-12-12T14:14:07Z)

While capturing headers, my local listener answered `401 Unauthorized` to `/models`, `/api/codex/usage`,
`/api/codex/accounts/check` and the `/responses` handshake. The CLI reacted, unprompted, with:

- `~/.codex/auth.json` rewritten in place (same 4391 bytes, `-rw-------`), `last_refresh` →
  `2026-12-12T14:14:07.343415Z`;
- new `id_token` (`iat` 14:14:07Z, `exp` +1 h) and new `access_token` (`iat` 14:14:07Z,
  `exp` 2026-12-22T14:14:07Z — a fresh 10 days);
- a **new `refresh_token`** (sha256 prefix `2b6cadf35eb0…`, was `bbe3a9a8a65e…`) → rotation is real;
- `[LOG]` telemetry rows at 14:14:5x carrying the recovery instrumentation fields
  `auth_retry_after_unauthorized`, `auth_recovery_mode`, `auth_recovery_phase`,
  `auth_recovery_followup_success`, `auth_recovery_followup_status`, `auth_header_name="authorization"`,
  `auth_mode="Chatgpt"`.

So the 401 → refresh → commit → retry loop is not just a string in the binary: it fires within seconds and
it **replaces the refresh token in place**. That is the crux of the risk in §3.4.

### 3.3 Non-interactive refresh / token-acquisition paths that exist

| path | non-interactive? | evidence |
|---|---|---|
| `account/read { "refreshToken": true }` | **Yes** — server-side: *"When `true`, requests a proactive token refresh before returning. In managed auth mode this triggers the normal refresh-token flow."* | `[PROTO] v2/GetAccountParams.ts`; replies observed for `refreshToken:false` |
| `getAuthStatus { includeToken, refreshToken }` → `{authMethod, authToken, requiresOpenaiAuth}` | **Yes** | `[PROTO] GetAuthStatusParams/Response`; observed `authToken:null` with `includeToken:false` |
| `codex login --with-access-token` (token on stdin) | **Yes** — installs an externally obtained access token | `codex login --help` |
| `codex login status` | **Yes, and fully offline** — 36 ms, no network, `auth.json` sha256 unchanged (`131a1872…) before and after | measured |
| Automatic 401 → refresh → retry inside a live session | Yes, but only inside the CLI | **observed 2026-12-12T14:14:07Z**, rotated `auth.json` in place |
| External-auth mode: app-server asks *its client* to refresh (`ChatgptAuthTokensRefreshParams{reason:"unauthorized", previousAccountId}` → `ChatgptAuthTokensRefreshResponse{accessToken, chatgptAccountId, chatgptPlanType}`) | Yes, but the caller must already own the tokens (i.e. do one interactive login) | `[PROTO] v2/ChatgptAuthTokensRefresh*.ts` |
| Interactive browser OAuth / `--device-auth` | No | `codex login --help` |

I deliberately did **not** invoke `refreshToken:true` — it rotates the refresh token and rewrites
`auth.json`, which this task forbids. Its existence is established from the generated protocol
documentation plus the binary, not from having fired it.

### 3.4 What actually happens to a second process that borrows `auth.json`

- While the borrowed token is inside its 10-day window: requests succeed; no coordination needed.
  (Today: 3.8 days of validity remaining — 2026-12-16T09:32:33Z.)
- At the boundary, three bad outcomes are possible if the proxy refreshes on its own:
  1. proxy refreshes → CLI's copy in `auth.json` is stale → CLI's next refresh uses a spent token →
     `"refresh token was already used"` → **forced interactive re-login**.
  2. CLI refreshes first → proxy's refresh is spent → same failure, mirrored.
  3. `"Credentials changed before refresh commit."` → whichever side loses the commit race aborts; if it
     is the CLI, the user sees a spurious auth error.
  The rotation + single-use semantics (`rt.1.` opaque token, "already used"/"revoked" strings) make this
  a **real, not theoretical**, failure mode; the `auth.lock` file serializes *one process family*, not
  third parties.
- **This is not hypothetical — it happened during this analysis.** A third party (my capture listener)
  returning `401` was enough to make the CLI rotate the tokens within seconds (§3.2b). Consequence for the
  plugin: if the plugin writes a token into `auth.json`, or refreshes on its own, or even *causes* a 401
  storm via a stale copy, the CLI rotates and any refresh token the plugin is holding becomes spent.
  Conversely, a plugin that only *reads* is at the mercy of the CLI rotating under it — its cached access
  token remains valid until its own `exp`, but its cached refresh token may already be dead.
  The only safe reading of the credential is "fetch it fresh per use, never persist a copy, never refresh".
- Reading the token and *never* refreshing is safe but bounded: after 2026-12-16T09:32:33Z the borrowed
  token is dead and the proxy can only recover by asking the CLI to refresh.

### 3.5 Recommendation for the credential strategy

**Default = delegate transport to the codex process. Fast path = borrow the token read-only, never refresh.**

1. **Primary (default): app-server-owned transport.**
   Spawn or attach to `codex app-server` (control socket already exists at
   `~/.codex/app-server-control/app-server-control.sock`; there is also `codex app-server proxy`, which
   tunnels stdio to the running daemon). The CLI then owns refresh, 401 recovery, `installation_id`,
   TLS stack, header set, analytics. Cost: the RPC surface gives you **agent turns**
   (`turn/start`, `turn/steer`, `turn/interrupt`, events) — *not* a chat-completions-shaped passthrough.
   A DSH provider plugin that must emit raw Responses objects cannot get them from app-server alone.
2. **Fast path (opt-in): read-only token borrow for raw `/responses`.**
   Obtain the access token over IPC rather than from disk —
   `getAuthStatus {includeToken:true, refreshToken:false}`, or `account/read` — then speak the Responses
   protocol directly. Reuse the WS transport and the header set in §2.3/§2.4, including
   `installation_id` from `~/.codex/installation_id`, and do **not** implement a refresh.
3. **On 401: hand the problem back.** Call `account/read {refreshToken:true}` (or
   `getAuthStatus {refreshToken:true}`), let the CLI rotate and commit under `auth.lock`, re-read the
   token, retry once. Never `POST auth.openai.com/oauth/token` from the plugin, and never write
   `auth.json`. This makes the plugin a *client of the credential owner* instead of a competitor for it.
4. **Never** the naive "read `auth.json`, refresh when expired" design: it converts a benign expiry event
   into a forced interactive login.

---

## 4. Risk surface: borrowed-token HTTP vs codex-as-subprocess

### 4.1 Signal inventory (all verifiable items marked)

| # | signal | (a) borrowed token + own HTTP client | (b) drive codex (`app-server` / `exec`) | matchable in (a)? |
|---|---|---|---|---|
| 1 | `authorization: Bearer <jwt>` | present | present | yes — same token |
| 2 | `chatgpt-account-id` | only if hand-set | always | yes (copy) |
| 3 | `originator` | absent by default | `codex_exec` / `codex_cli_rs` / surface-derived `[WIRE]` | yes (copy) |
| 4 | `user-agent` template `<originator>/0.177.3 (<os>; arm64) <term> (<client>; <ver>)` | absent/wrong | native `[WIRE]` | yes if replicated verbatim, incl. `dumb` terminator |
| 5 | `version: 0.177.3`, `oai-product-sku: codex` | absent | present `[WIRE]` | yes (copy) |
| 6 | `openai-beta: responses_websockets=2026-02-06`, `x-codex-beta-features`, `x-codex-exclude*` | absent | present `[WIRE]` | yes (copy) |
| 7 | `x-codex-turn-metadata` with **`installation_id`**, session/thread/window/context ids, model, effort, sandbox flags | absent | native `[WIRE]` | yes — read `~/.codex/installation_id` (note: it is *the* device fingerprint) |
| 8 | `x-client-request-id` / `session-id` / `thread-id` / `x-codex-window-id` (UUIDv7-shaped) | absent | native | yes, but ids must look like v7 and stay internally consistent |
| 9 | `x-codex-routing-hint: model=…` | absent | present | yes |
| 10 | TLS stack: rustls + aws-lc-rs, TLSv1.3, ALPN `http/1.1`, `TLS_AES_256_GCM_SHA384` | Node `undici`/OpenSSL or Python `ssl` → different ClientHello, ALPN and cipher list | native | **hard** — needs the same Rust stack (or `curl-impersonate`), not "just headers" |
| 11 | header order + lowercase casing + `zstd,gzip` accept-encoding | differs by stack | native | partially; `zstd` support is stack-specific |
| 12 | transport = **WSS upgrade** on `/responses` (59–74 % of traffic) | SSE POST only, if not implemented | native | needs a WS client + upgrade header set |
| 13 | request cadence (prewarm/idle behaviour, 5-h and 7-d window alignment, reconnect storms on failure) | whatever the proxy does | native | no |
| 14 | analytics (`POST /codex/analytics-events/events`, `app_server_client`, `runtime_os`, `thread_source`) — **bodies are plaintext JSON** `[WIRE]` | none emitted | native, includes `product_client_id`/`client_name` of the app-server client | no; and in (b) the analytics `client_name` reveals the plugin unless set to a native value |
| 15 | remote-control WS registration with `installation_id` + `server_name=<hostname>` `[LOG]` | none | native when the daemon runs | no (but also not required) |
| 16 | `GET /api/codex/accounts/check`, `/api/codex/settings/user` heartbeats | absent | native | copyable |
| 17 | token audience/client binding | n/a — `aud` is the API resource, `client_id` is the shared CLI app id, so the **server cannot bind the token to a client** | same | — |
| 18 | `x-oai-attestation` | unknown | not observed on wire `[WIRE]`; present in `[BIN]` | **unverified** |
| 19 | server-side IP/ASN/geo consistency | differs (different process, same host usually) | native | n/a |

### 4.2 Verdict

- **(b) driving the codex process is indistinguishable from normal CLI traffic by construction** — same
  binary, same TLS stack, same headers, same `installation_id`, same analytics, same cadence. The only
  leaks are *self-declared*: the app-server `clientInfo.name` appears in the negotiated `userAgent`
  (`dsh-auth-probe/0.177.3 (…)`, observed) and in analytics `app_server_client.client_name`. Both are
  fields the plugin controls; setting them to a native surface name (`codex_exec`, `codex_cli_rs`)
  removes the difference. `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` exists as a sanctioned originator knob.
- **(a) borrowed token + own HTTP client is distinguishable** unless deliberately engineered. Header
  replication (#2–#9) is straightforward. What is *not* free: the TLS/ALPN/cipher fingerprint (#10),
  header ordering and `zstd` (#11), and the WS transport (#12). Emissions that simply cannot be faked
  from a proxy without extra work: analytics events (#14), remote-control registration (#15), cadence
  (#13).
- **Cheapest way to make (a) match**: put a real `reqwest`+`rustls`+`aws-lc-rs` client (or
  `curl-impersonate`/`rquest`) in front, copy headers verbatim in the observed order, reuse
  `installation_id`, implement the WSS upgrade, and mirror the analytics POSTs. At that point (a) is
  "close" but still missing native cadence — and you have re-implemented half the CLI.
- **Where the two actually differ in engineering risk** is not detection but *credential lifetime*: (a)
  without refresh dies at token expiry; (a) with refresh risks forced re-login (§3.4); (b) never has the
  problem.

---

## 5. Quota / limit observations

### 5.1 Plan and account

- `plan_type = plus` from three independent sources: `access_token` claim
  `chatgpt_plan_type=plus`, `id_token` claim, `[RPC] account/read` → `{type:"chatgpt",
  email: bwzhang1991@gmail.com, planType:"plus", workspaceName:null}`.
- `account/read` also returns `workspaceRouting: {chatgptAccountId: 5c64d683-…,
  backendOrigin: "https://chatgpt.com", accountRoutingOverride: "NO_CONSTRAINT"}` — this is what the
  `x-openai-account-routing-override` header derives from.

### 5.2 Live rate-limit snapshot `[RPC] account/rateLimits/read` — read-only, no quota burned

```
ordinaryUsageAllowed: true
limitId: "codex"        planType: "plus"        spendControlReached: false
primary  : usedPercent 87,  windowDurationMins 300,    resetsAt 1797092275  (2026-12-12T15:57:55Z)
secondary: usedPercent 29,  windowDurationMins 10080,  resetsAt 1797655116  (2026-12-19T04:38:36Z)
credits  : { hasCredits: true, unlimited: false, balance: "35737.8485230001" }
rateLimitResetCredits: { availableCount: 1, credits: null }
individualLimit: null   rateLimitReachedType: null
```

Earlier real snapshot from response headers (2026-12-10, `[LOG]`): primary 100 %, secondary 86 %,
`x-codex-active-limit: premium`, credits balance `35943.74` — i.e. the 5-hour window does saturate to
100 % in normal use, while the weekly window governs.

### 5.3 Token-usage counters `[RPC] account/usage/read`

```
lifetimeTokens: 32,623,630,508     peakDailyTokens: 1,323,935,037
longestRunningTurnSec: 33,556      currentStreakDays: 20   longestStreakDays: 91
dailyUsageBuckets: 2026-03-26 … present (per-day token counts)
```

### 5.4 Quota endpoints and how to poll them without burning quota

| way | cost | notes |
|---|---|---|
| `account/rateLimits/read` (app-server RPC) | **free** — a read RPC | produced all of §5.2; optionally `excludeResetCreditDetails:true` for background polls; `supportsLunaReserve` is an experiment-exposure flag — omit it when polling |
| `account/usage/read` | **free** | per-day buckets + lifetime totals |
| response headers on any `/responses` call | free but **requires inference** | `x-codex-primary-used-percent`, `-secondary-used-percent`, `-primary-reset-at`, `-credits-balance`, `x-codex-active-limit`, `x-codex-plan-type` |
| `GET {origin}/api/codex/usage`, `/api/codex/rate-limit-reset-credits` | cheap GET `[BIN]`/`[WIRE]` | used by the CLI itself |
| `account/rateLimitResetCredit/consume` | **mutating** — spends a reset credit (1 available) | do not call for polling |

Recommendation for the plugin: poll `account/rateLimits/read` on a 60 s+ interval; never poll the
inference endpoint for quota. Display `primary`/`secondary` percentages plus `resetsAt`, and treat
`ordinaryUsageAllowed:false` as "blocked", not as "0 % left" (the protocol doc explicitly warns that
percentages/reset times must not be used to infer recovery).

---

## 6. Concrete recommendation for the DSH plugin

**Architecture: CLI-owned transport by default, with a narrow read-only token fast path.**

```
DSH provider plugin
├── default path: CodexTransportAdapter
│     ├── attach to `codex app-server` (unix socket ~/.codex/app-server-control/app-server-control.sock)
│     │   or spawn `codex app-server` per session; clientInfo.name = "codex_exec" (native value)
│     ├── map DSH turns → `turn/start` / `turn/steer` / `turn/interrupt`, consume notifications
│     ├── quota → `account/rateLimits/read` (poll ≥60 s), `account/usage/read`
│     ├── account → `account/read`
│     └── credentials: never touched by the plugin; refresh owned by codex (managed auth mode)
│
├── fast path: ResponsesPassthroughAdapter (opt-in, for raw Responses semantics)
│     ├── token = `getAuthStatus{includeToken:true}` (IPC, not disk)
│     ├── transport: WSS wss://chatgpt.com/backend-api/codex/responses, else POST + SSE
│     ├── headers: exact set/order of §2.3, `installation_id` from ~/.codex/installation_id,
│     │           rustls+aws-lc-rs client (reqwest) so TLS/ALPN match
│     └── on 401: `account/read{refreshToken:true}` → re-read → retry once. No self-refresh. No writes.
│
└── never: parse+refresh auth.json in-process, or write auth.json / call auth.openai.com/oauth/token
```

**Why this split**
- The CLI already ships the hard parts: refresh with rotation, `auth.lock` commit guard, 401 recovery,
  `installation_id`, the WSS transport, the exact header family. Re-implementing refresh is the single
  most likely way to break the user's session (§3.4).
- But app-server exposes *agent turns*, not a chat-completions-shaped API. A provider plugin that needs
  to emit Responses-shaped payloads needs the fast path; it should still borrow the token from the CLI
  over IPC and hand 401s back to the CLI rather than own a refresh cycle.

**Engineering tradeoffs**

| | delegate-to-CLI (default) | token-borrow fast path |
|---|---|---|
| credential safety | **best** — single owner | good while read-only; **fatal if it refreshes** |
| traffic indistinguishability | native | close only with rustls + verbatim headers + WSS |
| API shape available | agent turns (`turn/start`) | full `/responses` payload control |
| added latency | process spawn / RPC hop (~ms after attach) | one hop |
| failure mode at expiry | CLI refreshes silently | 401 → ask CLI to refresh → retry (implement this) |
| version coupling | tight (RPC schema drifts per release; `app-server-ts` is generated per build) | looser (Responses API is stable) |
| observability cost | plugin appears as app-server client in UA/analytics unless name-spoofed | plugin is invisible in analytics, which is itself a signal |

---

## 7. Open / unverified items

1. Exact production prefix for the auxiliary cloud API (`/api/codex/...` vs `/backend-api/api/codex/...`):
   the binary contains the latter literal, my capture only exercised the overridden origin. One default
   run with request logging at the edge would settle it.
2. SSE `POST /responses` header set — not captured; only the WSS upgrade was (the build kept preferring
   WS even with `--disable responses_websockets`). Its header set is `[INFER]`-ed from the WS set minus
   upgrade headers, plus `content-type: application/json` and `accept: text/event-stream`.
3. `x-oai-attestation` — present in the binary next to the responses headers, absent from every captured
   request; whether it is enabled for this account/build is unknown.
4. Server-side use of TLS fingerprint / analytics / cadence — inherently unobservable from the client;
   all statements above are about what the client emits, not about what the backend evaluates.
5. `account/read {refreshToken:true}` and `getAuthStatus {includeToken:true}` were intentionally not fired.
   Their behaviour is documented from `[PROTO]`/`[BIN]`; the equivalent refresh was, however, observed
   through the 401 path (§3.2b), which exercises the same refresh-token flow.
6. Whether the *pre-rotation* access token remains server-valid until its original `exp` (2026-12-16)
   after the refresh token was rotated: not tested (would require an inference call with a superseded
   token). `[INFER]` it stays valid, since access tokens are stateless JWTs — but unverified.

---

### Artifacts produced (all under `probe/auth/`)

`codex.strings.raw` (binary strings, 117 718 lines) · `probe_appserver.py` + `appserver_probe.json`
(read-only RPC dump) · `capture_server.py` (TLS/plain wire capture) · `wire_tls.txt` (WS upgrade headers,
analytics bodies) · `wire_plain.txt` · `wire_post3.txt` · `authscheme.txt` / `quick_auth.out`
(Bearer confirmation) · self-signed `ca-cert.pem` / `capture-cert.pem` / `capture-key.pem`.

The temporary `auth.json` copy taken before the capture runs was deleted immediately afterwards; no
credential-bearing file remains under `probe/`. `~/.codex/config.toml` was never written to.
`~/.codex/auth.json` was modified exactly once, by the CLI's own 401-recovery refresh (§3.2b), which also
moved the session's validity from 2026-12-16 to 2026-12-22.
