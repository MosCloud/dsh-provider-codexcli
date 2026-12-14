# DSH LLM provider integration spec — and how to back a provider with the local `codex` CLI

Investigation target: the installed **DeepSeek Harness 0.2.2-rc.5** desktop app.

- DSH install root (quoted everywhere; contains a space):
  `"/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/"`
- Packages: `"<root>/node_modules/@deepseek-ai/"`
- Profile (not modified): `~/.dsh/profiles/desktop/`
- Codex CLI: `codex-cli 0.177.3` at `/Users/zbw/.nvm/versions/node/v26.15.0/bin/codex`, logged in via `~/.codex/auth.json`
- Probe artifacts (written by this investigation): `probe/` in this directory — `codex-schema/` (450 generated JSON-Schema files), `smoke-*.mjs`, `turn2.log`

All shipped packages include their TypeScript `src/`, so every claim below quotes real installed source. Nothing outside `probe/` was written.

---

## 0. Decisive answer up front

**A provider backed by a local subprocess is fully supported. The cleanest design is (a) — a native provider plugin.** Nothing in `@deepseek-ai/dsh-llm` mentions HTTP. The contract is one abstract method:

```ts
// "<root>/node_modules/@deepseek-ai/dsh-llm/src/index.ts:317"
abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>
```

URL/`api_key` handling lives **entirely inside the two shipped adapters** (`dsh-llm-deepseek` uses `fetch`; `dsh-llm-pi-ai` uses pi-ai's HTTP SDKs). No config schema, no registry, no UI path forces a provider through HTTP.

Evidence that this is the intended extension point, not a tolerated accident:

1. `ctx.llm.registerAdapter(providers, adapter)` accepts any `LlmAdapter` subclass; the only runtime requirements are `providerInfo()`, `prepareCall()`, `stream()` (all others have safe defaults).
2. pi-ai itself is constructed from a pluggable object: `createProvider({ id, name, baseUrl, auth, models, api })` where `api` is `{ stream(model, context, options) }` ("<root>/node_modules/@earendil-works/pi-ai/dist/models.js:528–605").
3. A **real installed third-party bundle already does exactly this**: `dsh-connect-workbuddy@5.38.16` subclasses `PiAiAdapter` and overrides `stream()`, then calls `ctx.llm.registerAdapter([...], adapter)` and `ctx.llm.registerConfigurableProviders([...])` — `"~/.dsh/profiles/desktop/node_modules/dsh-connect-workbuddy/lib/index.js:3307, 19988"`.
4. The `openai-codex` route this project wants to imitate is a **first-class pi-ai catalog provider** (`"<root>/node_modules/@earendil-works/pi-ai/dist/providers/openai-codex.js"`), and `dsh-llm-pi-ai` already knows it needs OAuth, not an API key — see `routeAuth()` in `dsh-llm-pi-ai/src/provider.ts`.

The one real design problem is **not** transport, it is **who owns the tool loop** (§8.4): `codex app-server` runs its own agent loop with its own tools, while DSH's agent loop expects a provider that returns `tool-call` blocks and then executes them itself. Section 8 gives the exact mapping that keeps DSH in charge.

---

## 1. Core abstraction: `@deepseek-ai/dsh-llm`

`"<root>/node_modules/@deepseek-ai/dsh-llm/package.json"` → version `0.2.2-rc.5`, `"type": "module"`, `main: lib/index.js`.

Entry points (the `exports` map is real, quote it when writing a plugin):

| subpath | file |
|---|---|
| `.` | `lib/index.js` + `lib/types/index.d.ts` |
| `./types` | `lib/types/types.d.ts` |
| `./message` | `lib/types/message.d.ts` |
| `./assistant-stream` | `lib/types/assistant-stream.d.ts` |
| `./typert`, `./remote` | Remote-service halves (`typert.host.js`, `typert.remote-client.js`) |
| `./src/*` | raw TypeScript sources (so plugins may import `@deepseek-ai/dsh-llm/src/*`) |

### 1.1 The Cordis service

```ts
// dsh-llm/src/index.ts — module augmentation at the top of the file
declare module '@deepseek-ai/cordis' {
  interface Context { llm: LlmRuntime }
  interface Events {
    /** @mode waterfall */
    'llm/stream'(this: LlmRuntime, options: GenerateOptions,
                 next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk>
  }
}
export default LlmRuntime           // the service class
```

- Service name: **`llm`** → `ctx.llm` (`class LlmRuntime extends TypertRemoteService { constructor(ctx) { super(ctx, 'llm') } }`, `src/index.ts:378`).
- Every Remote-exposed method is decorated `@Remote` (`listProviders`, `listModels`, `remoteDiscoverModels`, …) so the browser half can call it through `dsh-api-gateway`.
- Events: `llm/stream` (waterfall around every model call), `llm/adapters-updated` (emit, topology changed), `llm/models-updated(provider)` (emit, catalog changed).

### 1.2 `LlmAdapter` — what an implementation must provide

```ts
// dsh-llm/src/index.ts:223–317 (abridged; all method bodies quoted verbatim in file)
export abstract class LlmAdapter {
  providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: provider } }
  providerRetryPolicy(_provider: string): ResolvedRetryPolicy | undefined { return undefined }
  imageRequestPricing(_provider: string, _model: string): LlmImageRequestPricing | undefined { return undefined }
  imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef): ImageRequestTarget
  listModels(_provider: string): Promise<readonly LlmModelInfo[]> { return Promise.resolve([]) }
  resolveModel(provider: string, model: string, _signal?: AbortSignal): Promise<LlmResolvedModelInfo>
  async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall>
  abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>   // ← the only required member
}
```

Runtime enforcement in `registerAdapter()`/`listModels()`:

- `providerInfo(id)` **must** return a non-empty `name` and `id === provider`, else `LlmError('INVALID_ADAPTER')` (`src/index.ts:462`).
- `listModels()` entries are validated: `provider === route`, non-empty `id` and `name`, no duplicate ids, else `INVALID_CATALOG` (`src/index.ts:733`).
- `resolveModel()` results are validated and **detached**: `context.contextWindow` must be a positive integer; `reasoning.efforts` must be non-empty with unique non-empty ids and a known `defaultEffort`; `systemPromptUpdate` may only be `'in-history'`; `toolUpdate` only `'in-history' | 'addition-only'`; `defaultMaxTokens` must be a positive safe integer (`src/index.ts:793`).
- Registration is all-or-nothing and duplicate-rejecting (`DUPLICATE_ADAPTER`), and `registerAdapter` returns `AdapterRegistrationHandle` = disposer + `.replace(providers)` for atomic route-set swaps.

**Defaults cost nothing**: an adapter that only implements `stream()` + `providerInfo()` streams fine for hand-built (`ctx.llm.stream`) requests; it simply advertises no models, which hides it from the GUI picker (`README.md:28`: *"The base implementation returns an empty list and therefore offers no GUI models"*).

### 1.3 `GenerateOptions` — the request an adapter receives

```ts
// dsh-llm/src/types.ts:564
export interface GenerateOptions<Purpose extends string = LlmRequestPurpose> {
  provider: string                       // route selecting the adapter
  model: string
  reasoningEffort?: ReasoningEffortId    // adapter-owned effort id
  messages: RequestMessage[]             // Message | RequestUserInput, exactly as the provider sees them
  system?: string                        // one-shot callers only; loop-built requests carry a system-role message
  tools?: ToolSchema[]
  toolHistory?: ToolHistory
  temperature?: number
  maxTokens?: number
  stop?: string[]
  signal?: AbortSignal                   // MUST be honored
  sessionId?: Branded<'SessionId'>
  purpose?: Purpose
}
```

Guarantees the runtime gives an adapter before `stream()` is called (`adapterStream`, `src/index.ts:1083`):

1. `maxTokens` / `reasoningEffort` defaults materialized from the adapter's own `resolveModel()`.
2. All `file` blocks **projected to text** handle placeholders — adapters never see files.
3. Images projected to text when the model's `inputModalities` omits `image`.
4. Tool changes projected per the model's declared `toolUpdate` mode.
5. Replay state stripped from history owned by a *different* adapter instance.
6. Loop-built requests arrive **deep-frozen** — adapters must not mutate them.

### 1.4 Messages

`dsh-llm/src/message.ts` — `Message = SystemMessage | DeveloperMessage | UserMessage | AssistantMessage | ToolResultMessage`, discriminated by `role`:

| role | source.kind | notes |
|---|---|---|
| `system` | `'system-prompt'` | rendered prompt; `content: []` means "no prompt" |
| `developer` | any | carries `tool-addition` / `tool-removal` blocks |
| `user` | any | may carry `image` / `file` blocks |
| `assistant` | `'model'` + `{ provider, model, replayState? }` | produced by the model |
| `tool` | `'tool'` + `{ callId }` | also has `toolCallId` and `isError?` |

Content blocks (`types.ts`, merge-extensible via `ContentBlockMap`): `text` `{text}`, `reasoning` `{text}`, `image` `{attachment, offloaded?}`, `file` `{attachment}`, `tool-call` `{id, name, arguments /* raw JSON string */}`, `tool-addition` `{toolName}`, `tool-removal` `{toolName}`.

---

## 2. How a provider gets registered

### 2.1 Plugin export form (Cordis convention)

A provider is an ordinary Cordis plugin. The three shipped adapters agree exactly:

```ts
// dsh-llm-pi-ai/src/index.ts
export const name = 'llm-pi-ai'
export const inject = ['llm']
export const Config = /* schemastery object */   // from './config.ts'
export function apply(ctx: Context, config: Config): void { … }

// dsh-llm-deepseek-api-key/src/index.ts
export const name = 'llm-deepseek-api-key'
export const inject = ['llm']
export function apply(ctx: Context, config: Config): void { … }
```

`apply()` must register everything inside a fiber-scoped effect (`ctx.effect`, `ctx.inject`) so disposal is automatic.

### 2.2 The three registration call sites an adapter uses

```ts
// 1. live routes — the provider actually serves requests
const reg: AdapterRegistrationHandle = ctx.llm.registerAdapter(['my-provider'], adapter)
reg.replace(['my-provider'])          // atomic route-set change (also on dispose-safe guard)

// 2. the configurable-provider directory — makes the route visible/editable in the Models page
ctx.llm.registerConfigurableProviders([{
  provider: 'my-provider',
  displayName: 'My Provider',
  settingsNs,                    // settings namespace owning its section
  settingsPath: ['providers', 'my-provider'],   // path from that section root
  declared: true,                // true = only configuration declared this route
  defaultBaseURL: 'https://…',   // optional; absent when there is no fixed endpoint
  baseURLEnv: ['MY_BASE_URL'],   // optional
  nativeAuth: { env: ['MY_TOKEN'], oauth: true },  // optional
}])

// 3. optional — "which models does this endpoint serve?" for a draft in the UI
ctx.llm.registerModelDiscovery(settingsNs, async (request, signal) => [...])
```

Validation is strict: provider/displayName/settingsNs non-empty, no empty `settingsPath` segment, no route already declared elsewhere (`INVALID_DIRECTORY`).

Real-world shape of all three, from the installed profile bundle:

```js
// "~/.dsh/profiles/desktop/node_modules/dsh-connect-workbuddy/lib/index.js:19988"
releaseAdapterCn = registration.cn.adapter = ctx.llm.registerAdapter([WORKBUDDY_PROVIDER], adapters.cn.adapter);
releaseAdapterGlobal = registration.global.adapter = ctx.llm.registerAdapter([WORKBUDDY_GLOBAL_PROVIDER], adapters.global.adapter);
releaseDirectory = registration.cn.directory = ctx.llm.registerConfigurableProviders([{
  provider: WORKBUDDY_PROVIDER,
  displayName: WORKBUDDY_PROVIDER_DISPLAY_NAMES.cn,
  settingsNs,
  settingsPath: [],
  declared: false
}, { /* global region */ }]);
```

### 2.3 Where rows live: composition patches, not package files

There is **no `cordis.patch.yml` inside `dsh-llm*` packages**. Composition is a layered patch tree; each bundle contributes a patch file, and the user layer is last.

Shipped base layer — `"<root>/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml"` (its `package.json` declares `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }`):

```yaml
# dsh-base/cordis.patch.yml:34–38
    - id: llm
      name: '@deepseek-ai/dsh-llm'
    - id: deepseek-llm-api-extensions
      name: '@deepseek-ai/dsh-deepseek-llm-api-extensions'

# dsh-base/cordis.patch.yml:129–136 — the multi-provider adapter, mounted dormant
    # The pi-ai multi-provider twin, mounted dormant: zero routes (and no extra
    # models in the picker) until a `llm-pi-ai:` settings section supplies provider
    # profiles …
    - id: llm-pi-ai
      name: '@deepseek-ai/dsh-llm-pi-ai'

# dsh-base/cordis.patch.yml:546–553
    - id: llm-deepseek
      name: '@deepseek-ai/dsh-llm-deepseek-api-key'
    - id: llm-deepseek-account
      name: '@deepseek-ai/dsh-llm-deepseek-account'
```

User layer — `~/.dsh/profiles/desktop/cordis.patch.yml` (this is the file the Models page writes through the config editor):

```yaml
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      opencode-go:
        models:
          - id: deepseek-v4.1-flash
            name: DeepSeek V4.1 Flash 1017
            contextWindow: 1000000
            maxTokens: 384000
            input: [text, image]
        apiKeyEnv: OPENCODE_GO_API_KEY
      huoshan:
        displayName: HuoShan
        apiKeyEnv: HUOSHAN_API_KEY
        api: openai-completions
        baseURL: https://st8tp3ajl0df3n8b8l8qu.apigateway-cn-beijing.volceapi.com/v1
        models:
          - id: deepseek-v4.1-flash
            name: DeepSeek V4.1 Flash · ×0.15
            input: [text, image]
            reasoningEfforts: { off: null, low: low, medium: medium, high: high }
```

Note the two independent layers for the *same* row: `config:` in the patch (deployment) and the `llm-pi-ai` **settings section** (user, live-editable, `.volatile()`). `dsh-llm-pi-ai` reads both through the same schema; `ctx.fiber.entry?.options.id` is the settings namespace, falling back to `'llm-pi-ai'`.

### 2.4 Config schema (what a user actually sets)

`dsh-llm-pi-ai/src/config.ts:383`:

```ts
export const Config = z.object({
  providers: z.dict(profile).default({}).volatile(),
})
```

Provider profile keys (`PiAiProviderProfile`, `config.ts:105–190`):

| key | meaning |
|---|---|
| `<dict key>` | **the route id** (e.g. `huoshan`) — this is `GenerateOptions.provider` |
| `displayName` | label in selectors; defaults to the route key |
| `apiKeyEnv` | credential **reference** (env-var name), resolved per request via `ctx.credentials`; `MISSING_CREDENTIAL` if set-but-absent |
| `api` | wire protocol; only for routes pi-ai does not ship. Allowed: `openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai` (`provider.ts:48–53`) |
| `baseURL` | endpoint override |
| `models[]` | replaces the route's catalog; `{ id, name?, contextWindow?, maxTokens?, input?, reasoningEfforts?, compat? }` |
| `modelOverrides` | per-model reshape without replacing the catalog |
| `compat` | wire-compat switches (`thinkingFormat`, …) |
| `defaultContextWindow`, `defaultMaxTokens`, `defaultInput` | fallbacks (1,000,000 / 128,000 / `['text']`) |
| `headers`, `timeoutMs`, `streamIdleTimeoutMs`, `transport`, `cacheRetention`, … | transport knobs |
| `retryPolicy` | `{ mode, maxRetries, retryableCodes, … }` — captured at registration, change ⇒ re-register |

**Key consequence:** `api` is a *closed enum of HTTP wire protocols*. There is no `"exec"`, `"command"`, or `"custom"` protocol value, and no field anywhere in `Config` that accepts a function or a command. A codex-CLI backend cannot be expressed in `llm-pi-ai` configuration — only a native adapter (or a local HTTP shim) can do it.

---

## 3. Is a NON-HTTP provider possible? Yes — with evidence

### 3.1 What is actually forced

| layer | HTTP forced? | evidence |
|---|---|---|
| `dsh-llm` registry + `LlmAdapter` | **No** | `abstract stream(options): AsyncIterable<StreamChunk>` — no endpoint, client, or credential type in the signature |
| `dsh-llm` registry `registerConfigurableProviders` | No | only `defaultBaseURL`/`baseURLEnv`/`nativeAuth` are *optional display metadata* for config surfaces |
| `dsh-llm-pi-ai` config | Yes | `api` ∈ 4 HTTP protocols; `LlmModelDiscoveryRequest` is `{baseURL, api, apiKey}` |
| `dsh-llm-deepseek` | Yes | `fetch(messagesApiRoot(baseURL) + '/messages')`, SSE |
| `dsh-api-session-controller` (UI catalog) | No | calls `listModels()`/`resolveModelInfo()`, never the network |
| `dsh-token-meter` | No | reads `usage` chunks and optional `imageRequestPricing()` |

### 3.2 Three viable architectures, ranked

**(a) Native provider plugin — recommended.**
`class CodexAdapter extends LlmAdapter` with `stream()` that spawns/drives `codex app-server` and translates its notifications into `StreamChunk`s. Pros: no extra process, no port, no auth duplication, full control of `finish` reasons and usage, can expose `reasoning` efforts and `contextWindow` properly, cancellable via `options.signal`. Cons: ~400–700 lines of translation code (the two shipped adapters are 182 and 515 lines).

**(b) Local HTTP shim + `llm-pi-ai` config.**
Run a sibling process exposing `POST /v1/chat/completions` (SSE) backed by codex, then configure:
```yaml
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      openai-codex-cli:
        displayName: Codex (local CLI)
        api: openai-completions
        baseURL: http://127.0.0.1:PORT/v1
        apiKeyEnv: CODEX_LOCAL_KEY      # any non-empty value
        models: [{ id: gpt-6.2-sol, name: GPT-6.2-Sol, contextWindow: 500000 }]
```
Pros: **zero DSH code**, works today, survives DSH upgrades. Cons: another daemon to babysit, a port, an invented key, SSE re-serialization, and the shim must still solve the same tool-loop problem — plus `llm-pi-ai` will refuse `reasoningEfforts` values it cannot map, and streaming reasoning fidelity depends on how faithfully you emit `reasoning_content`/`thinking` fields for `compat.thinkingFormat`.
A plugin bundle can start/stop that shim for the user (`dsh-connect-workbuddy` already spawns a local HTTP server from `node:http` — `lib/index.js` imports `createServer`), which removes most of its operational cost.

**(c) "command"/"exec" provider backend in existing config.**
**Does not exist.** No such schema field, no such `api` value, no such registry hook. Grep of `dsh-llm-pi-ai` config + `dsh-llm` types finds no command/exec/spawn transport. (A probe confirmed the refusal is explicit: an unknown `api` throws `PiAiCatalogError: provider "X" names api "Y", which this build cannot serve` — `provider.ts:186`.)

### 3.3 Note for a codex-backed adapter: attribution headers

`dsh-llm`'s `LlmAdapter` docblock says *"Every provider HTTP request must include `attributionHeaders()`"* (`src/index.ts:219`). A codex-backed adapter makes **no** provider HTTP request of its own — codex owns the egress — so `attributionHeaders()` is not applicable, and DSH cannot stamp its `User-Agent` onto ChatGPT traffic. Flag this as a deliberate, documented deviation.

---

## 4. What `dsh-llm-pi-ai` actually wraps

- Wrapper: `"<root>/node_modules/@deepseek-ai/dsh-llm-pi-ai"` v0.2.2-rc.5, self-described as *"design-verification twin of dsh-llm-deepseek"*.
- Underlying SDK: **`@earendil-works/pi-ai@1.3.0`**, at `"<root>/node_modules/@earendil-works/pi-ai"` (dependency of `dsh-llm-pi-ai`'s `dependencies`). Only `dist/` is shipped — **no `.d.ts` files** (`package.json.types` points at a non-existent `dist/index.d.ts`), so types must come from upstream source, not the install.
- Also present: `@earendil-works/pi-telemetry@1.3.0`.

### 4.1 pi-ai's pluggable provider interface

```js
// "<root>/node_modules/@earendil-works/pi-ai/dist/models.js:528"
export function createProvider(input) {
  const single = input.api && typeof input.api.stream === "function" ? input.api : undefined
  const byApi  = single || !input.api ? undefined : input.api
  …
  const provider = {
    id, name, baseUrl, headers, auth,
    getModels: () => currentModels().filter(m => isModelType(m, "chat")),
    getAllModels: currentModels,
    refreshModels, filterModels, filterAllModels,
    stream:       (model, context, options) => dispatch(model, s => s.stream(model, context, options)),
    streamSimple: (model, context, options) => dispatch(model, s => s.streamSimple(model, context, options)),
    fetchDeferred, cancelDeferred, generateImages, classify,
  }
  return provider
}
```

So a pi-ai provider is a **plain object** and an "Api" (`ProviderStreams`) is `{ stream(model, context, options) }`. Both are substitutable in principle — which is why `dsh-connect-workbuddy` can import `createProvider` and `openAICompletionsApi` directly and build its own.

**However, `dsh-llm-pi-ai` exposes no injection point for a custom `api` object.** `buildProvider()` has exactly two branches (`provider.ts:158–193`):

```ts
export function buildProvider(spec: ProviderSpec): Provider {
  const catalog = catalogProvider(spec.provider)
  // (1) a catalog route keeping its catalog protocol → reuse the catalog provider
  if (catalog !== undefined && spec.api === undefined) return reuseCatalogProvider(catalog, spec)
  // (2) everything else → protocol table lookup by NAME
  const factory = spec.api === undefined ? undefined : PROTOCOLS[spec.api]
  if (factory === undefined) throw new PiAiCatalogError(…)
  return createProvider({ id, name, baseUrl, auth: routeAuth(spec, catalog), models: spec.models, api: factory() })
}
```

`PROTOCOLS` = `{ openai-completions, openai-responses, anthropic-messages, google-generative-ai }` (`provider.ts:48`). Docblock: *"Bedrock … Codex authenticates through OAuth — none of which this configuration shape can express."*

### 4.2 The `openai-codex` provider is already in the catalog

```js
// "<root>/node_modules/@earendil-works/pi-ai/dist/providers/openai-codex.js"
export function openaiCodexProvider() {
  return createProvider({
    id: "openai-codex",
    name: "OpenAI Codex (legacy)",
    baseUrl: "https://chatgpt.com/backend-api",
    auth: { oauth: lazyOAuth({ name: "OpenAI (ChatGPT Plus/Pro)", isSubscription: true,
                               load: loadOpenAICodexOAuth }) },
    models: Object.values(OPENAI_CODEX_MODELS),
    api: openAICodexResponsesApi(),
  })
}
```

- Its OAuth flow is **pi-ai's own** (`dist/auth/oauth/openai-codex.js`: its own `CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"`, PKCE, `localhost:1455/auth/callback`, device-code fallback). It persists into **pi-ai's `CredentialStore`**, and a grep of the whole `dist/` finds **no reference to `~/.codex`** — it does **not** reuse the codex CLI's `auth.json`.
- Because it is OAuth-only, `dsh-llm-pi-ai`'s `routeAuth()` contains a purpose-built carve-out for it:

```ts
// dsh-llm-pi-ai/src/provider.ts:120
 * pi-ai resolves a request's `apiKey` override only when the provider declares one …
 * so an OAuth-only provider — `openai-codex` is the one the installed catalog ships —
 * would refuse a profile's explicit key with `Provider is not configured`…
```

**Implication for this project:** `openai-codex` in the catalog proves the ChatGPT-subscription backend (`chatgpt.com/backend-api`, Responses-style) is reachable from DSH, but *reusing it* would mean a second, independent OAuth login inside DSH — the exact thing the project wants to avoid. Using the **already-logged-in `codex` CLI** instead requires our own transport, i.e. architecture (a) or (b).

### 4.3 `PiAiAdapter` is itself a usable base class

Exported (`dsh-llm-pi-ai/src/index.ts`: `export { PiAiAdapter } from './adapter.ts'`). A plugin may subclass and override `stream`/`prepareCall`/`listModels`/`resolveModel`; that is precisely what `dsh-connect-workbuddy` does. Useful if you want pi-ai's message translation and only replace the transport — but for a `codex app-server` backend the wire shape is entirely different from any pi-ai api, so subclassing `LlmAdapter` directly is cleaner.

---

## 5. Streaming and tool-calling: the exact protocol

### 5.1 `StreamChunk` (verbatim, `src/types.ts:496`)

```ts
export type StreamChunk =
  | { type: 'block-start'; index: number; blockType: ContentBlockType }
  | { type: 'text-delta'; index: number; text: string }
  | { type: 'reasoning-delta'; index: number; text: string }
  | { type: 'tool-call-delta'; index: number; id: ToolCallId; name?: string; argumentsDelta: string }
  | { type: 'block-end'; index: number; block: ContentBlock }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'finish'; reason: FinishReason; replayState?: ReplayEnvelope }
```

Contract notes from the docblock and `BlockAssembler`:

- **`index` correlates deltas into blocks.** Blocks are counted from 0 in stream order; an index is opened by `block-start` *or* implicitly by its first delta (`ensure()` in `assembler.ts`).
- **`block-end` is authoritative** and freezes the partial: the `block` you pass wins, and later deltas for that index are dropped. Emit it for `text`/`reasoning`/`tool-call`. An *unclosed unknown* block type throws at assembly time.
- **Tool arguments stay raw JSON strings.** `tool-call-delta.argumentsDelta` is appended to a string; `block-end.block.arguments` is that string. (pi-ai gives parsed objects and `stream.ts` re-`JSON.stringify`s them — don't repeat that mistake with codex, whose `arguments` is also a parsed object: stringify it.)
- **Order at the end:** `… → usage → finish`, and nothing after `finish`.
- **Exactly one terminal `finish`.** If an adapter throws, `LlmRuntime.adapterStream` normalizes it into `{type:'finish', reason:{kind:'error'|'aborted', failure}}` — so throwing is safe, but yielding an explicit `finish` preserves the reason you know best.
- Ending the iterable without `finish` is tolerated by `BlockAssembler` (`finish` getter defaults to `{kind:'stop'}`) but loses usage and reason — don't.

### 5.2 `FinishReason`, `TokenUsage`, `ToolSchema`

```ts
export interface FinishReasonMap {
  'stop':       { kind: 'stop' }
  'tool-calls': { kind: 'tool-calls' }
  'max-tokens': { kind: 'max-tokens' }
  'aborted':    { kind: 'aborted'; failure: LlmFailure }
  'error':      { kind: 'error';   failure: LlmFailure }
}
// "Merge-extensible so adapters can surface provider-specific reasons" — switch on kind, fall through unknowns.

export interface TokenUsage {           // counts are DISJOINT
  inputTokens: number                   // uncached input only
  outputTokens: number
  totalTokens?: number                  // exact full-call total, omit when unavailable
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

export interface ToolSchema { deferLoading?: true; name: string; description: string; parameters: Record<string, unknown> }
```

`LlmFailure` = `{ message, code, status?, providerRetryAfterMs?, requestId?, offloadImages? }`; `code` is a stable string (`AUTH`, `RATE_LIMIT`, `NO_ADAPTER`, `MISSING_CREDENTIAL`, `CONTEXT_WINDOW_EXCEEDED`, `QUOTA`, `TIMEOUT`, `TRANSPORT`, `INVALID_REQUEST`, `EMPTY_RESPONSE`, …) — consumers route on the code, never on message text (`dsh-llm/README.md`, "Failures and recovery").

### 5.3 Replay state

`ReplayEnvelope = { response: unknown; blocks?: readonly unknown[] }` — adapter-private lossless JSON carried on the terminal `finish`, stored on the assembled assistant message's `source.replayState`, and handed back to the adapter in later requests **only while the same adapter instance owns both routes** (`forAdapter()`, `src/index.ts`). `blocks[]` is positional: if the length does not match the emitted block count, assembly discards the envelope. If you keep a provider-side conversation cursor (e.g. a codex `threadId`), this is the sanctioned place for it.

### 5.4 Conformance checklist for a new adapter

1. Honor `options.signal` — abort the subprocess/socket and end with `{kind:'aborted'}`.
2. Emit `block-start` before deltas where you know the block type up front (codex does).
3. One index per content block, contiguous from 0.
4. `usage` before `finish`; skip `totalTokens` if you cannot derive it.
5. Map provider stop conditions to `stop` / `tool-calls` / `max-tokens`; map refusals to `error` with a stable `code`.
6. Never mutate `options` (loop requests are frozen).
7. Throw only for programmer errors; report provider/transport problems as terminal `finish`.

---

## 6. Model catalog and the UI

The picker has **no static model list**. It is projected live from the adapter:

```ts
// "<root>/node_modules/@deepseek-ai/dsh-api-session-controller/src/catalog.ts:20"
export async function buildModelCatalog(ctx, defaultSelection) {
  const providers = ctx.llm.listProviders()
  const catalog = await Promise.all(providers.map(async (provider) => {
    const models = await ctx.llm.listModels(provider.id)
    const entries = await Promise.all(models.map(async (model) => {
      const resolved = await ctx.llm.resolveModelInfo(provider.id, model.id)   // efforts, default, context
      return { id: model.id, name: model.name, description?, reasoning?, badge? }
    }))
    return { kind: 'group', group: { id: provider.id, name: provider.name, models: entries } }
  }))
  // groups with zero models are dropped; per-provider failures become `failures`
}
```

Consumers:
- Host: `dsh-api-session-controller` (Remote method), `dsh-api-settings-controller`.
- Browser: **`dsh-client-ui-model-selection`** (the composer picker) and **`dsh-client-ui-settings-models`** (the Models page, which also reads `ctx.llm.listConfigurableProviders()`).
- Also `dsh-tool-subagent` (`src/list-models.ts`) and `dsh-acp` (`src/model-control.ts`) read `listModels()`.

So: **declaring a model = returning it from `listModels()` and describing it from `resolveModel()`.** Fields that matter:

| what | where | types |
|---|---|---|
| model id | `LlmModelInfo.id` | `string`, must equal what `GenerateOptions.model` accepts |
| display name | `LlmModelInfo.name` | non-empty |
| selector subtitle | `LlmModelInfo.description` | optional |
| badge ("NEW", "×0.15") | `LlmModelInfo.badge` | `{ text: string \| {en,…}, tone: 'neutral'\|'info'\|'success'\|'warning' }` — **only** from `listModels()`, `resolveModelInfo()` drops it |
| vision | `LlmModelInfo.inputModalities` | `('text'\|'image')[]`; absence = unknown, explicit omission = *negative* capability (images get projected to text) |
| context window | `LlmResolvedModelInfo.context.contextWindow` | positive integer — drives the context-pressure meter and overflow preflights |
| output default | `LlmResolvedModelInfo.defaultMaxTokens` | positive int, materialized into requests that omit `maxTokens` |
| reasoning levels | `LlmResolvedModelInfo.reasoning.efforts[]` + `defaultEffort` | `{ id, name, description? }[]`, ordered least→greatest; `defaultEffort` is materialized into every request that omits one |
| tool-update mode | `toolUpdate` | `'in-history' | 'addition-only'` |
| system-prompt mode | `systemPromptUpdate` | `'in-history'` |

Publish `ctx.emit('llm/models-updated', provider)` when the catalog changes so open pickers reload.

---

## 7. Bundle packaging: minimal layout for a provider bundle

### 7.1 Package skeleton

```
dsh-provider-codexcli/
├── package.json
├── cordis.patch.yml
├── index.js                 # Host plugin: apply(ctx, config)
├── locale/{en,zh,...}.json  # meta.title / meta.description / meta.detail
├── icon.svg
├── docs/DETAIL.md
└── README.md
```

`package.json` — modelled on `"<root>/…/skills/dsh-doc/templates/mcp/package.json"` and the installed `dsh-connect-workbuddy`:

```json
{
  "name": "dsh-provider-codexcli",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./index.js",
    "./cordis.patch.yml": "./cordis.patch.yml",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg",
    "./package.json": "./package.json"
  },
  "files": ["index.js", "cordis.patch.yml", "locale/*.json", "docs", "icon.svg", "README.md"],
  "icon": "./icon.svg",
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

`cordis.patch.yml`:

```yaml
- insert:
    - id: llm-codex-cli
      name: 'dsh-provider-codexcli'
      config:
        codexBinary: codex
        defaultModel: gpt-6.2-sol
```

### 7.2 No dependencies on DSH packages — and why that works

`plugin-development.md` states: *"Packages shipped with dsh resolve from the dsh installation, so the bundle declares no dependencies on them."* The mechanism, verified in code:

- The desktop host spawns the runtime with `--expose-internals` (`"/Applications/DeepSeek Harness.app/Contents/Resources/app/lib/main.js:11787"`).
- `runProfile()` then calls `hostCtx.plugin(PluginPackages, { resolution: composed.resolution })` (`dsh/lib/profile-boot-QhDEDXsF.js:317`),
- `PluginPackages` installs `installRuntimeInterception(resolution)` into Node's internal ESM/CJS resolver (`dsh-app-boot/lib/index.js:2637`),
- and `createRuntimeResolution()` builds the map from `collectInstallationScopePackages(installAnchor, …)` and `collectProfileScopePackages(profile, …)` (`dsh-app-boot/lib/index.js:1550`), tagging each entry `scope: "installation"` or `"profile"`.

Practical consequence (verified empirically): plain `node` **cannot** resolve `@deepseek-ai/dsh-llm` from a profile plugin —

```
$ node -e "require.resolve('@deepseek-ai/dsh-llm')"   # from the profile plugin path
FAIL MODULE_NOT_FOUND
```

— but inside DSH it resolves. So: **do not declare `@deepseek-ai/*` or `@earendil-works/pi-ai` as dependencies, and do not try to `node`-require the plugin standalone.** Use `node --check index.js` for syntax only. (If you need pi-ai utilities, import them bare — `@earendil-works/pi-ai` is in the installation scope: `dsh-llm-pi-ai` depends on it.)

### 7.3 Host plugin export shape

```js
// index.js
import { LlmAdapter, LlmError, attributionHeaders } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'

export const name = 'llm-codex-cli'
export const inject = ['llm']
export const Config = z.object({
  codexBinary: z.string().default('codex'),
  defaultModel: z.string().default('gpt-6.2-sol'),
  models: z.array(z.object({ id: z.string(), name: z.string(), contextWindow: z.number().default(128000) })).default([]),
})

export function apply(ctx, config) {
  const adapter = new CodexAdapter(config)
  const settingsNs = ctx.fiber.entry?.options.id ?? name
  ctx.effect(() => ctx.llm.registerAdapter([PROVIDER], adapter), 'codex-cli adapter')
  ctx.effect(() => ctx.llm.registerConfigurableProviders([{
    provider: PROVIDER, displayName: 'Codex (local CLI)', settingsNs, settingsPath: [], declared: false,
    nativeAuth: { env: [], oauth: true },   // it reuses ~/.codex/auth.json
  }]), 'codex-cli directory')
}
```

Notes taken from the shipped plugins:
- `Config` uses `@deepseek-ai/schemastery` (`z.object(...)`, `z.dict`, `.volatile()`, `.role('credential-ref')`).
- For live-editable fields use `.volatile()` and read them with `config.field.get()` (see `dsh-llm-pi-ai`, which also registers `ctx.inject(['settings'], …)` and re-registers on `loader/volatile-update`).
- Persist your own config only through `ctx.get('configEditor').edit(entry, fn)` — never by rewriting the profile patch (`configuration.md`).

### 7.4 Locale and display metadata

`locale/en.json` (required), plus one file per supported language:

```json
{ "meta": { "title": "Codex CLI provider", "description": "Adds a provider whose inference runs through the locally installed codex CLI.", "detail": "docs/DETAIL.md" } }
```

Exports `./locale/*.json` and `./icon`; icon ≤ 256 KiB, SVG/PNG/JPEG/WebP, inside the package. Keep every runtime file in `files`.

### 7.5 Install

`plugin_manager` `action: install_bundle` with the absolute package dir (or **Plugins → Add plugin** for a local directory). It edits `dsh.profile.bundles` and installs; **do not** hand-write the profile `package.json`/`cordis.patch.yml`. Replacing an installed package requires a restart to load a fresh JS module generation.

---

## 8. Codex CLI backend: transport, mapping, and the tool-loop decision

### 8.1 Available transports

| transport | shape | verdict |
|---|---|---|
| `codex app-server` | JSON-RPC 2.0, **newline-delimited JSON over stdio**, v1 + v2 protocol | **recommended**: streaming deltas, item lifecycle, dynamic tools, usage, interrupt |
| `codex exec --json` | JSONL events on stdout, `-o/--output-last-message`, `--output-schema` | workable but coarse: no mid-turn tool callback, no usage stream |
| `codex exec-server` / `remote-control` | experimental services over WS/unix sockets | unnecessary |

Protocol schema generated read-only into `probe/codex-schema/` (450 JSON-Schema files) via
`codex app-server generate-json-schema --out probe/codex-schema --experimental`.

Typed bindings for the same protocol are generated with `codex app-server generate-ts --out DIR`
(`ts-rs` output; `probe/app-server-ts/` — 97 v1 types + **721** v2 types, e.g. `v2/Turn.ts`,
`v2/ThreadItem.ts`, `v2/ThreadStartParams.ts`). An implementer should code against these rather
than hand-rolled interfaces; they carry field-level doc comments (e.g. *"Codex-generated turn IDs
are UUIDv7"*).

### 8.2 Verified wire facts (probe logs: `probe/smoke-app-server.mjs`, `probe/turn2.log`)

```
+0.1s initialized {"userAgent":"dsh-probe/0.177.3 (Mac OS 27.2.1; arm64) …","codexHome":"/Users/zbw/.codex",…}
+1.8s thread 01a26a9a-733c-7012-a0c3-945109951b6b model gpt-6.3-astra
+1.8s turn/start {"turn":{"id":"01a26a9a-79db-…","items":[],"itemsView":"notLoaded",…}}
+3.1s item/started   userMessage …
+5.3s turn/moderationMetadata …
+5.4s item/started   dynamicToolCall {"id":"exec-bd55…","tool":"dsh_probe_echo","arguments":{"text":"hi"},"status":"inProgress"}
+5.4s SERVER-REQUEST item/tool/call  {"callId":"exec-bd55…","tool":"dsh_probe_echo","arguments":{"text":"hi"},
                                     "threadId":"…","turnId":"…","supportedResultFormat":"structuredContent"}
+5.4s item/completed dynamicToolCall {"status":"completed","contentItems":[{"type":"inputText","text":"echoed-by-dsh"}],"success":true}
+5.4s USAGE {"tokenUsage":{"total":{"totalTokens":17571,"inputTokens":17548,"cachedInputTokens":0,
             "cacheWriteInputTokens":0,"outputTokens":23,"reasoningOutputTokens":0},
             "last":{…},"modelContextWindow":258400}}
+8.1s item/started   agentMessage {"phase":"final_answer","text":""}
      DONE                                    ← item/agentMessage/delta
+8.2s item/completed agentMessage {"text":"DONE"}
+8.3s TURN completed err= null
```

Also confirmed:
- `thread/start` requires no `threadId`; `result.thread.id` is the handle. `ephemeral: true` avoids persisting sessions.
- **`dynamicTools` requires the `experimentalApi` capability**: without it, `{"code":"-32600","message":"thread/start.dynamicTools requires experimentalApi capability"}`. Declare `capabilities: { experimentalApi: true }` in `initialize`.
- `turn/start` returns immediately with the `Turn` object; the work streams as notifications.
- A capacity/serving error arrives in-band, not as a throw: `{"method":"error","params":{"error":{"message":"Reconnecting... 1/5","codexErrorInfo":"serverOverloaded","additionalDetails":"Selected model is at capacity…"},"willRetry":true}}` — this must map to a retryable `finish` failure (`RATE_LIMIT`/`SERVER`), not a hard error.
- A default-effort trivial turn cost **17.5k input tokens** because codex injects its own base instructions and tool surface. Caching works (`cachedInputTokens: 17536` on the second call of the same thread).

### 8.3 Method / notification inventory (for the adapter's switch statements)

Requests: `initialize`, `thread/start`, `thread/resume`, `thread/fork`, `thread/read`, `turn/start`, `turn/steer`, `turn/interrupt`, `model/list`, `modelProvider/list`, `account/read`, `account/login/start`, `thread/compact/start`, …

Notifications (stream): `thread/started`, `turn/started`, `turn/completed` (`status: completed|interrupted|failed|inProgress`), `turn/plan/updated`, `item/started`, `item/completed`, `item/agentMessage/delta`, `item/reasoning/textDelta`, `item/reasoning/summaryTextDelta`, `item/reasoning/summaryPartAdded`, `item/commandExecution/outputDelta`, `item/fileChange/outputDelta`, `item/mcpToolCall/progress`, `item/plan/delta`, `thread/tokenUsage/updated`, `error`, `model/rerouted`, `thread/closed`, `turn/moderationMetadata`.

Server→client requests (must be answered): `item/tool/call` (`DynamicToolCallParams`), `*Approval*` (`CommandExecutionRequestApproval`, `ApplyPatchApproval`, `FileChangeRequestApproval`, `ExecCommandApproval`, `PermissionsRequestApproval`), `ToolRequestUserInput`, `McpServerElicitationRequest`.

`ThreadItem` variants (`item/started|completed`): `userMessage`, `agentMessage`, `reasoning`, `commandExecution`, `fileChange`, `mcpToolCall`, `dynamicToolCall`, `collabAgentToolCall`, `subAgentActivity`, `webSearch`, `imageView`, `imageGeneration`, `plan`, `functionCallOutput`, `hookPrompt`, `contextCompaction`, `enteredReviewMode`, `exitedReviewMode`, `sleep`.

`model/list` row → DSH catalog (verified against `probe/smoke-models.mjs`):

```json
{ "id":"gpt-6.2-sol", "model":"gpt-6.2-sol", "displayName":"GPT-6.2-Sol",
  "description":"Fast, go-to model for coding and everyday work.", "hidden":false,
  "supportedReasoningEfforts":[{"reasoningEffort":"low","description":"…"}, … 6 levels],
  "defaultReasoningEffort":"low", "inputModalities":["text","image"], "isDefault":false }
```

`codex debug models` additionally exposes `context_window` / `max_context_window` per slug (13 entries incl. 4 hidden; visible: `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-luna`).

### 8.4 The decisive design issue: codex owns an agent loop

DSH's contract is *one model step* per `stream()`: the adapter emits `tool-call` blocks, finishes with `{kind:'tool-calls'}`, and **DSH's** agent loop executes the tools and issues the next request (`dsh-agent-loop/src/agent.ts:496` consumes the stream; the loop then appends `assistant/message` and runs the tools). Codex's `turn` is the opposite: one turn runs the whole loop, calling the client back through `item/tool/call`.

Two honest mappings:

**Strategy A — "codex as an agent behind a text-only provider" (rejected as the default).**
Answer `item/tool/call` by executing DSH's own tools inside the adapter (`ctx.tools`), let the turn finish, emit one `text` block. Works mechanically, but: no tool rows in the DSH transcript, DSH's approval/sandbox policy bypassed, token accounting collapses into one opaque turn, `max-tokens` semantics gone. Only defensible if you deliberately want "codex as a black-box agent".

**Strategy B — "codex as a model step" (recommended).**
1. `thread/start` with `ephemeral: true`, `baseInstructions: <DSH system prompt>`, `developerInstructions: ''`, and `dynamicTools` = the `options.tools` array converted 1:1:
   `{ type:'function', name: t.name, description: t.description, inputSchema: t.parameters }`.
2. `turn/start` with `cwd`, `approvalPolicy:'never'`, `sandbox:'read-only'`, `effort` from `options.reasoningEffort`, `model` from `options.model`, and `input` = a single `{type:'text'}` item built from the *delta* of the conversation since the last turn (see below).
3. Stream `item/agentMessage/delta` → `block-start{blockType:'text'}` + `text-delta`; `item/reasoning/textDelta` → `reasoning-delta`; `item/completed(agentMessage)` → `block-end`.
4. On `item/tool/call`: record `{ callId, tool, arguments }`, answer with a neutral
   `{ success: true, contentItems: [{ type:'inputText', text:'queued for harness execution' }] }`
   (the answer is discarded because the thread is ephemeral and the next step rebuilds from history), emit `block-start{blockType:'tool-call'}` + `tool-call-delta{id: callId, name: tool, argumentsDelta: JSON.stringify(arguments)}` + `block-end{block: {type:'tool-call', id, name, arguments: JSON.stringify(arguments)}}`, then `turn/interrupt` and finish with `{kind:'tool-calls'}`.
   Codex's `callId` is a real model-issued id and correlates with DSH's `ToolCallId`, so tool results line up on the next request.
5. On `turn/completed`: `usage` from the last `thread/tokenUsage/updated` (map `total.inputTokens → inputTokens`, `total.cachedInputTokens → cacheReadTokens`, `total.cacheWriteInputTokens → cacheWriteTokens`, `total.outputTokens → outputTokens`, `total.reasoningOutputTokens → reasoningTokens`, `total.totalTokens → totalTokens`), then `finish` with `stop` or `tool-calls`.
6. Cache the codex `threadId` in `finish.replayState` and `thread/resume` on the next step, sending only the appended messages. On any history rewrite (compaction, `llm/retry` re-run, replay-state loss) fall back to a fresh ephemeral thread with the full rendered history.

### 8.5 Concrete adapter skeleton

```js
// index.js (excerpt) — transport = codex app-server over stdio
import { spawn } from 'node:child_process'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'

class CodexAdapter extends LlmAdapter {
  #pump // per-call app-server child + pending RPC map

  override providerInfo(provider) { return { id: provider, name: 'Codex (local CLI)' } }
  override providerRetryPolicy() { return undefined }               // or a resolved policy

  override async listModels(provider) {
    const rows = await this.#rpc('model/list', {})                  // cached; refresh on demand
    return rows.data.filter(m => !m.hidden).map(m => ({
      provider, id: m.id, name: m.displayName, description: m.description,
      inputModalities: m.inputModalities.filter(x => x === 'text' || x === 'image'),
    }))
  }

  override async resolveModel(provider, model) {
    const m = await this.#model(model)
    return {
      provider, id: model, name: m.displayName, description: m.description,
      inputModalities: m.inputModalities.filter(x => x === 'text' || x === 'image'),
      context: { contextWindow: m.contextWindow ?? 258400 },
      reasoning: {
        efforts: m.supportedReasoningEfforts.map(e => ({ id: e.reasoningEffort, name: e.reasoningEffort, description: e.description })),
        defaultEffort: m.defaultReasoningEffort,
      },
      toolUpdate: 'in-history',
      systemPromptUpdate: 'in-history',
    }
  }

  async *stream(options) {                       // ← the whole contract
    const pump = await this.#pumpFor(options)    // spawn 'codex app-server', initialize w/ experimentalApi
    try {
      const threadId = await pump.begin(options) // thread/start (ephemeral, baseInstructions, dynamicTools) or thread/resume
      yield* this.#translate(pump.events(threadId, options), options)
    } finally {
      await pump.dispose(options.signal)
    }
  }
}
```

### 8.6 Risks and mitigations

| risk | mitigation |
|---|---|
| codex injects ~17k tokens of its own base instructions per fresh thread | reuse the thread via `replayState`; or accept cost and rely on prompt caching (verified: `cachedInputTokens: 17536` on step 2) |
| codex's own tool surface (shell, apply_patch, web_search) may fire instead of DSH's tools | `baseInstructions` + `developerInstructions` state "use only the provided tools"; additionally `sandbox:'read-only'` and `approvalPolicy:'never'` make its shell/apply_patch calls fail fast rather than mutate the workspace |
| capacity/overload errors arrive in-band (`method:'error'`, `willRetry`) | map `codexErrorInfo: serverOverloaded` → `RATE_LIMIT`, `willRetry:true` → retryable code; let `dsh-llm-retry` own re-runs |
| `arguments` is a parsed object | re-serialize with `JSON.stringify` (DSH keeps raw JSON strings) |
| one long-lived app-server child per DSH process | keep one child, one `initialize`; multiple threads are cheap. Kill it on fiber dispose |
| CLI upgrades changing the protocol | pin against the generated JSON-Schema in `probe/codex-schema/` and fail loud on unknown notifications |
| `item/commandExecution` / `fileChange` items appear anyway | map them to `text` blocks (tool output text) or drop them; never invent DSH tool calls from them |

### 8.7 What remains unverified

- **A full multi-step Strategy-B loop end to end** (tool call → interrupt → fresh turn with tool results). The individual pieces are proven (`item/tool/call` arrives with `callId`; `turn/interrupt` exists; `thread/resume` exists), but no DSH-side adapter was built in this read-only pass.
- Whether `baseInstructions: ''` fully suppresses codex's built-in instructions; the probe used a custom string, which replaced their content but not their volume.
- Whether `thread/interrupt` preserves `thread/tokenUsage/updated` accounting for the interrupted turn.
- `dynamicTools` + `experimentalApi` stability across codex upgrades (documented as experimental).
- The pi-ai `openai-codex` streaming path was not exercised — it is an OAuth path unrelated to the CLI and irrelevant to this design.
- `.d.ts` typings for `@earendil-works/pi-ai` are **not shipped** in the app; TypeScript consumers must take types from upstream or use JSDoc/`any`.

---

## 9. Recommendation

**Build a native Host-only provider bundle, `dsh-provider-codexcli`,** on `LlmAdapter` + `codex app-server` (Strategy B), roughly:

1. `index.js` — `CodexAdapter extends LlmAdapter`: `stream()` drives one app-server child; `listModels()`/`resolveModel()` project `model/list` + `codex debug models` (context windows) into the DSH catalog; `providerInfo()` names the route (e.g. `openai-codex-cli`).
2. Register the route with `ctx.llm.registerAdapter(['openai-codex-cli'], adapter)` and publish the directory entry via `registerConfigurableProviders` so it appears on the Models page with `nativeAuth: { env: [], oauth: true }` (it reuses `~/.codex/auth.json`; no second login).
3. `cordis.patch.yml` inserts one row; `locale/*.json` + `icon.svg` complete the inventory entry.
4. Ship no dependencies on `@deepseek-ai/*` (installation-scope resolution handles it); validate with `node --check` only, then install via `plugin_manager install_bundle`.

Fallback if the tool-loop bridging proves too fragile: **(b)**, a small Host bundle that spawns a local OpenAI-compatible shim over `codex app-server` and configures `llm-pi-ai` with `api: openai-completions`, `baseURL: http://127.0.0.1:PORT/v1`. This trades adapter code for a daemon and an invented API key, and cannot express codex's reasoning-effort vocabulary cleanly — but it needs no `@deepseek-ai/dsh-llm` API surface at all.

Method choice summary:

| option | feasible | effort | fidelity | verdict |
|---|---|---|---|---|
| (a) native `LlmAdapter` plugin | **yes, first-class** | medium (~600 LOC) | full (usage, reasoning, tool ids, cancel) | **recommended** |
| (b) local HTTP shim + `llm-pi-ai` config | yes | low DSH-side, medium shim | degraded (closed protocol enum, compat hacks) | fallback |
| (c) "command"/"exec" backend in config | **does not exist** | — | — | not possible |

---

## Appendix A — file map of the evidence

| path (relative to `"<root>/node_modules/@deepseek-ai/"` unless absolute) | what it proves |
|---|---|
| `dsh-llm/src/index.ts` | `LlmRuntime` service, `LlmAdapter`, `registerAdapter` (:416), `registerConfigurableProviders` (:510), `registerModelDiscovery` (:584), `listModels` (:733), `resolveModelInfo` (:775) |
| `dsh-llm/src/types.ts` | `StreamChunk` (:496), `ToolSchema` (:517), `GenerateOptions` (:564), `TokenUsage` (:182), `LlmConfigurableProvider` (:252), `LlmModelInfo` (:369), `LlmResolvedModelInfo` (:454) |
| `dsh-llm/src/message.ts` | message/role/source shapes, `createAssistantMessage`, `freezeMessage` |
| `dsh-llm/src/assembler.ts` | `BlockAssembler`: index/block-end/usage/finish semantics |
| `dsh-llm/src/attribution.ts` | `attributionHeaders()` / `APP_IDENTITY` |
| `dsh-llm/README.md` | GUI requires `listModels`; failures/terminal-finish contract |
| `dsh-llm-deepseek/src/adapter.ts` | canonical 182-line adapter: `providerInfo`/`listModels`/`resolveModel`/`prepareCall`/`stream`/`generate` |
| `dsh-llm-pi-ai/src/{index,provider,stream,config,catalog}.ts` | plugin form, `PROTOCOLS`, `routeAuth`/`openai-codex` note, pi-ai→DSH event mapping, `Config` |
| `dsh-llm-deepseek-api-key/src/{index,config}.ts` | second reference adapter; schemastery `Config` with `credential-ref` + `.volatile()` |
| `dsh-base/cordis.patch.yml` | real loader rows for `llm`, `llm-pi-ai`, `llm-deepseek` |
| `dsh-api-session-controller/src/catalog.ts` | `buildModelCatalog` — how the picker is built |
| `dsh-app-boot/lib/index.js` :1550, :2637 | `createRuntimeResolution`, `installRuntimeInterception` (bare-specifier routing) |
| `dsh/lib/profile-boot-QhDEDXsF.js` :317 | `hostCtx.plugin(PluginPackages, { resolution })` |
| `~/.dsh/profiles/desktop/cordis.patch.yml` | a live `llm-pi-ai` provider profile with 6+ routes and per-model reasoning efforts |
| `~/.dsh/profiles/desktop/node_modules/dsh-connect-workbuddy/` | installed third-party provider bundle: `package.json` (`dsh.bundle.patch`), `cordis.patch.yml`, `PiAiAdapter` subclass, `registerAdapter` call |
| `<root>/node_modules/@earendil-works/pi-ai/dist/{models.js,providers/openai-codex.js,auth/oauth/openai-codex.js}` | pluggable provider/api; existing ChatGPT-subscription catalog route and its independent OAuth |
| `probe/codex-schema/**` | generated codex app-server v1/v2 JSON-Schema (450 files) |
| `probe/{smoke-app-server,smoke-models,smoke-turn2}.mjs`, `probe/turn2.log` | verified wire behaviour: initialize, `model/list`, thread/turn, `item/tool/call`, usage, `turn/completed` |

## Appendix B — probe reproduction

```bash
R="/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh"
node -e '…'                                  # see probe/smoke-app-server.mjs  (initialize + model/list)
codex app-server generate-json-schema --out probe/codex-schema --experimental
codex debug models | python3 -m json.tool    # context windows, display names, reasoning levels
node probe/smoke-turn2.mjs                   # one ephemeral turn, dynamic tool, usage  (spends subscription tokens)
```
