# DSH × Codex CLI Provider — 设计与实施规划

> 状态：设计草案 v1（已用本机实测证据支撑）
> **⚠️ 本文件已被 `REVIEW-FINAL.md` 部分推翻。三方评审（GLM-5.4 / Kimi-K3.1-Pro / MiniMax-M4）
> 两轮交叉后确认：§0.6、§3.2、§5.2、§6、§9、§12.1、§14.3、§15 均有实质错误。
> 阅读顺序：先读 `REVIEW-FINAL.md`，再读本文件作为细节参考。**
> **本文件为历史设计文稿，不代表现行路线。** 现行公开计划见
> [`ROADMAP.md`](ROADMAP.md)；文中基于 `dynamicTools` 的 DSH 工具路由已不再规划。
> 工作目录：`/Users/zbw/Developer/dsh-provider-codexcli`
> 证据来源：`probe/REPORT-dsh-llm.md`、`probe/REPORT-codex-protocol.md`、`probe/REPORT-auth.md`，以及本轮 3 个自建探针脚本。

---

## 0. 结论摘要

**目标可达成，而且比预期干净得多。**

关键结论按重要性排序：

1. **DSH 根本不需要 HTTP**。provider 是一个抽象类 `LlmAdapter`，只需实现 `stream(options): AsyncIterable<StreamChunk>`，再 `ctx.llm.registerAdapter()`。写**进程内原生 adapter** 即可，不需要本地代理、不需要假 API key、不需要守护进程。
2. **codex CLI 有一个未公开的、能力完备的程序化接口**：`codex app-server --listen stdio://`，换行分隔 JSON-RPC。它能流式吐 token、能声明**客户端自定义工具**并由客户端执行、能替换系统提示词。
3. **`thread/start.dynamicTools` 让 DSH 自己的工具集直接透传给模型**，字段级同构（DSH `ToolSchema.parameters` → codex `inputSchema`）。模型调用后，codex 通过**反向请求** `item/tool/call` 把执行权交回客户端。DSH 的 agent loop 可以保持权威。
4. **工具循环可以"暂停—恢复"**：实测把 `item/tool/call` 扣住 20 秒再应答，codex 的 turn 照常继续并 `status: completed`。这是整个架构成立的支点。
5. **完全不需要碰 OAuth 和 token**。认证、刷新、指纹全部由 codex 进程自己持有，"风控"问题的根源被结构性消除——因为请求就是 CLI 自己发的。
6. **代价必须接受（评审后已订正）**：固定开销要算**两项**——
   每请求约 **9.5k** 包装输入（命中缓存后接近免费）**＋ 每新 thread 约 28.1k**
   （60 个 DSH 量级工具时，且 `cached=0`，因为 `dynamicTools` 插在可缓存前缀之前）。
   原文只写了 9.6k，是零工具数字，漏掉了每新 thread 的那一半。
   `temperature`/`top_p`/`max_tokens`/`stop` 不存在；reasoning delta 不可靠。

---

## 1. 需求与目标

### 1.1 原始诉求
在 DSH 中增加一个 OpenAI provider 及其模型能力，但**不走 OAuth 登录**，而是复用本机已登录的 codex CLI 能力，避免 OAuth 带来的风控问题。

### 1.2 目标澄清（我理解的三层）

| 层次 | 含义 | 是否满足 |
|---|---|---|
| 表层 | 模型选择器里出现 GPT 系列，能对话 | 是 |
| 中层 | DSH 的 agent loop 完整工作：工具调用、计划、子 agent、会话日志 | 是（靠 dynamicTools + 暂停恢复） |
| 深层 | 与 CLI 共享同一份订阅额度，不新增任何登录态、不新增任何被识别的客户端 | 是（传输完全由 CLI 进程承担） |

### 1.3 为什么不用现成路径

DSH 自带的 `dsh-llm-pi-ai` 里，pi-ai 已经有一个叫 `openai-codex` 的 catalog provider。**但它是 pi-ai 自己的 OAuth**：`client_id=app_EMoamEEZ73f0CkXaXp7hrann`、`localhost:1455/auth/callback`，且 `dist/` 中没有任何 `~/.codex` 引用。也就是说它**不会**复用 CLI 的登录，反而会新开一条 OAuth 会话——正是要规避的东西。所以必须自己写 adapter。

---

## 2. DSH 侧契约（已核实）

### 2.1 唯一的必需方法

```ts
// <dsh-root>/node_modules/@deepseek-ai/dsh-llm/src/index.ts
export abstract class LlmAdapter {
  abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>
  // 以下均有默认实现，按需覆写：
  providerInfo(provider): LlmProviderInfo
  providerRetryPolicy(provider): ResolvedRetryPolicy | undefined
  listModels(provider): Promise<readonly LlmModelInfo[]>
  resolveModel(provider, model, signal): Promise<LlmResolvedModelInfo>
  prepareCall(provider, model, signal): Promise<PreparedAdapterCall>
  imageRequestPricing(provider, model)
  imageRequestTarget(provider, model, image)
}
```

`dsh-llm` 内部**没有任何 HTTP 假设**；`baseURL`/`apiKey` 只存在于两个自带 adapter 里。

**外部先例**：本机已安装的第三方 bundle `dsh-connect-workbuddy@5.38.16` 就是继承 `PiAiAdapter` 覆写 `stream()`，然后 `ctx.llm.registerAdapter() + registerConfigurableProviders()`。说明这是被支持的扩展点，不是巧合。

### 2.2 注册方式

```ts
export const name = 'llm-codex-cli'
export const inject = ['llm']
export function apply(ctx, config) {
  const adapter = new CodexCliAdapter(...)
  // v1 两条路由；codex-cli-fast 已预留，配置出现时才注册（§14.8）
  const routes = Object.keys(config.routes)                    // ['codex-cli','codex-cli-chat']
  ctx.llm.registerAdapter(routes, adapter)
  ctx.llm.registerConfigurableProviders(
    routes.map(provider => ({                                  // Models 页可配置
      provider,
      displayName: config.routes[provider].displayName,
      settingsNs: ..., settingsPath: ['providers', provider],
      declared: true,
      nativeAuth: { env: [], oauth: false },                   // 明示：不需要 OAuth 登录
    })),
  )
}
```

### 2.3 流协议（`StreamChunk`）

```
block-start {index, blockType}
text-delta {index, text}
reasoning-delta {index, text}
tool-call-delta {index, id, name?, argumentsDelta}   // arguments 是原始 JSON 字符串
block-end {index, block}
usage {usage}                                         // 必须在 finish 之前
finish {reason, replayState?}
```

- `FinishReason.kind`: `stop | tool-calls | max-tokens | aborted | error`
- `TokenUsage`: `inputTokens/outputTokens/totalTokens` 互斥计数，`cacheReadTokens` 单独上报
- `replayState: { response: unknown, blocks?: unknown[] }` 是 **adapter 私有自由字段**，会被持久化到 assistant 消息的 `source.replayState`。**用来沉淀 thread 句柄。**

### 2.4 请求侧（`GenerateOptions`）

```
provider, model, reasoningEffort?, messages[], system?, tools?: ToolSchema[],
toolHistory?, temperature?, maxTokens?, stop?, signal?, sessionId?, purpose?
```

`sessionId` 语义明确写了"adapters may map it to model-hidden transport metadata"——正是我们要用的。

---

## 3. Codex 侧传输层（已实测）

### 3.1 帧格式

**换行分隔 JSON-RPC，不是 LSP `Content-Length`。**

```
→ {"jsonrpc":"2.0","id":N,"method":…}\n
← {"id":N,"result":{…}}\n          // 注意：回包不带 jsonrpc 成员
← {"method":…,"params":{…}}\n      // 通知
← {"id":N,"method":…,"params":…}   // 服务端反向请求，必须应答
```

### 3.2 握手与建 thread

```jsonc
// 1. 必须开 experimentalApi，否则 dynamicTools 无效
{"id":1,"method":"initialize","params":{
  "clientInfo":{"name":"codex_exec","title":"codex","version":"0.177.3"},
  "capabilities":{"experimentalApi":true}}}

// 2. 建 thread：替换系统提示 + 声明 DSH 的工具 + 关掉原生工具的实际能力
{"id":2,"method":"thread/start","params":{
  "model":"gpt-6.3-astra",
  "cwd":"/path/to/workspace",
  "sandbox":"read-only",              // 原生 shell 工具失去写能力
  "approvalPolicy":"never",
  "baseInstructions":"<DSH 的完整 system prompt>",   // 整体替换 codex 原生 prompt
  "developerInstructions":null,
  "ephemeral":false,
  "dynamicTools":[{ "type":"function", "name":"bash",
                    "description":"…", "inputSchema":{…} }]}}
```

**`ThreadStartParams` 里需注意的字段**：`dynamicTools`、`experimentalRawEvents`、`historyMode`、
`multiAgentMode`、`useSearchMcp`、`permissions`、`runtimeWorkspaceRoots`。
**两个生成器都是 experimental 门控，必须都带 `--experimental`**：

```bash
codex app-server generate-json-schema --experimental --out <dir>   # 333→495 文件，dynamicTools 0→4
codex app-server generate-ts        --experimental --out <dir>     # 不带则 ThreadStartParams 无 dynamicTools
```

原文「以 schema 为准、不要以 TS 为准」的说法**不准确**——带开关后 TS 绑定同样包含
`dynamicTools?: Array<DynamicToolSpec> | null`。正确说法是**两者都要带开关**。
另：TS 的 `DynamicToolCallResponse` 把三选一枚举压成了第一个变体，**应答形状要以 schema 为准**。

### 3.3 每轮

```jsonc
{"id":3,"method":"turn/start","params":{
  "threadId":"…",
  "effort":"low",                              // reasoning effort
  "outputSchema":{…},                          // 可选，等价 response_format
  "input":[{"type":"text","text":"…","text_elements":[]}]}}
```

只发**新增**的用户文本；历史由服务端持有。
视觉：`{"type":"image","url":…}` 或 `{"type":"localImage","path":…}`。

### 3.4 订阅的通知

| 通知 | 用途 | 映射 |
|---|---|---|
| `item/agentMessage/delta` | 模型文本增量（已实测逐 token） | `text-delta` |
| `item/reasoning/textDelta`、`summaryTextDelta` | 推理增量 | `reasoning-delta`（**实测 low/medium/high 下从不触发**，不可依赖） |
| `item/started`/`item/completed`（`item.type`） | `agentMessage`/`reasoning`/`dynamicToolCall`/`commandExecution` | 块边界 |
| `item/tool/call` | **服务端反向请求**：模型要调 DSH 的工具 | `tool-call` 块 + `finish{tool-calls}` |
| `thread/tokenUsage/updated` | `tokenUsage.last.{inputTokens,outputTokens,cachedInputTokens}` | `usage` |
| `account/rateLimits/updated` | 每轮免费推送配额 | 侧栏展示 |
| `turn/completed` | `turn.status` | `finish` |

### 3.5 取消

`turn/interrupt {threadId, turnId}` —— 对应 `GenerateOptions.signal`。

---

## 4. 核心难题：谁拥有工具循环

这是**唯一**真正的架构难点，其它都是工程细节。

### 4.1 冲突

- **DSH** 的模型是"一次模型步 → 返回 `tool-call` 块 → **DSH 执行工具** → 下一模型步"。
- **Codex** 的模型是"一个 turn 内自己跑完整循环，遇到工具就**回调客户端**，等结果，继续同一个 turn"。

两者对同一件事有两个所有者。

### 4.2 实测事实（三条，决定方案）

| 实验 | 结果 |
|---|---|
| 声明 1 个 dynamicTool，模型调用 | 收到 `item/tool/call`（含 `callId/tool/arguments`），客户端应答后 turn 继续并完成 |
| **扣住应答 20 秒**再回 | turn **照常继续**，`status: completed`。→ 暂停—恢复可行 |
| 让模型**并行**调 2 个工具 | 两个 `item/tool/call` **同毫秒并发下发**，必须**全部**应答；只答一个 → 两个都 `cancelled before receiving a response`，但 turn 不死 |

### 4.3 三个候选

**方案 A：暂停—恢复（推荐，高保真）**

```
DSH loop                    Adapter                       codex app-server
  stream() ───────────────►  turn/start
                             ◄── item/agentMessage/delta ──► 转发 text-delta
                             ◄── item/tool/call (N 个)   ──► 记住 pending，暂不应答
  ◄── tool-call 块 ×N, finish{tool-calls}
  执行工具（DSH 的权限/日志/审批全部生效）
  stream() 带 tool results ─► 用 tool results 应答 pending ×N
                             ◄── 继续消费同一 turn 的增量 ──► 转发 text-delta
                             ◄── turn/completed ───────────► finish{stop}
```

- 优点：DSH 的 agent loop 完全权威；权限、审批、计划、会话日志、子 agent 全部照旧；prompt cache 保留（实测恢复后 `cachedInputTokens: 9600`）。
- 关键机制：**adapter 自己决定工具调用 id**，把 codex 的 `callId` 直接当作 DSH `ToolCallId` 上抛，DSH 回传的结果就能精确对号入座。
- 需要的簿记：`sessionId → {threadId, turnId, pending: Map<callId, serverRequestId>}`。
- 收尾判定：收到第一个 `item/tool/call` 后，用一个很短的静默窗（≈150 ms）把并发调用收齐，或在 `item/completed(agentMessage)` 时收尾。

**方案 B：Codex 拥有循环（聊天模式，低保真）**

adapter 内部直接执行工具（注入 `ctx.tools`），把整轮结果当一条大 assistant 消息吐出。
- 优点：实现最简单。
- 缺点：DSH 的工具事件、权限审批、计划追踪全部旁路，会话日志里看不到工具调用。**只适合做辅助调用**（`purpose` 非空：会话标题、记忆摘要等），不适合主对话。

**方案 C：借用 token 自己发 HTTP**

绕过 CLI，直接打 `wss://chatgpt.com/backend-api/codex/responses`。
- 优点：真正的 raw Responses 语义，`temperature`/`tools` 全可控。
- 缺点：需要复刻整套头（`originator`、`x-codex-turn-metadata`、`installation_id`）、WSS upgrade、以及 rustls 级 TLS 指纹；还要自己处理 refresh token 轮换——而**实测 refresh token 是一次性轮换的，插件自己刷新必然与 CLI 抢，输的一方被强制重新浏览器登录**。
- 结论：**放弃**。投入产出比最差，且恰好重新引入你想规避的风险面。

### 4.4 结论

**A 用于主对话，B 用于辅助调用（`purpose` 非空时自动降级）。** C 不采纳。

---

## 5. 架构

```
DSH 进程
├── @deepseek-ai/dsh-llm        (LlmRuntime, 已有)
│     └── ctx.llm.registerAdapter(['codex-cli'], CodexCliAdapter)
│
└── bundle: dsh-provider-codexcli
      ├── index.js               apply/inject/Config，注册 adapter + provider 目录
      ├── adapter.js             CodexCliAdapter extends LlmAdapter
      ├── appserver.js           app-server 进程池 + NDJSON 编解码 + 反向请求分发
      ├── session.js             sessionId ↔ threadId 映射、pending 工具调用队列
      ├── catalog.js             模型目录（slug/上下文/effort 档位）
      └── stream.js              codex 通知 → StreamChunk 翻译
                    │
                    ▼  spawn 一次，长驻
      codex app-server --listen stdio://   (codex-cli 0.177.3)
                    │
                    ▼  由 CLI 自己持有全部认证状态
      ~/.codex/auth.json  →  wss://chatgpt.com/backend-api/codex/responses
```

### 5.1 进程模型

- **一个 app-server 长驻进程**，由 adapter 在首次使用时 `spawn`，`ctx.effect` 负责销毁。
- 多 thread 复用一个进程；`sessionId` 决定用哪个 thread。
- 冷启动实测：spawn→initialize **69 ms**（catalog 热）。但 **catalog 刷新卡住时可达 11–31 s**——所以必须加启动超时与降级（启动后 catalog 异步刷新，不阻塞首轮）。

### 5.2 启动参数（把 codex 的"人格"压到最小）

```
codex app-server --listen stdio:// \
  --disable plugins --disable hooks --disable apps --disable memories \
  --disable browser_use --disable computer_use \
  -c 'notify=[]' \
  -c 'include_permissions_instructions=false' \
  -c 'include_apps_instructions=false' \
  -c 'include_collaboration_mode_instructions=false' \
  -c 'include_environment_context=false'
```

实测效果：首轮 `inputTokens` 从 **20,991 → 9,475**（−55%）。
残余 ~9.6k 是 codex 内置工具 schema + multi_agent 块，**无法在请求层关闭**（`tools.disabled_tools`、`tool_mode`、`features.skills` 实测均被拒）。

> 注意：`$CODEX_HOME/AGENTS.md` 会以用户指令身份进入上下文，可能与你自己的 system prompt 冲突。缓解：把 `cwd` 指向不含 `AGENTS.md` 的目录（`project_doc_max_bytes=0` 实测无效）。

---

## 6. 关键映射表

| DSH | codex | 备注 |
|---|---|---|
| `system` / 首条 system 消息 | `thread/start.baseInstructions` | 整体替换原生 18.7 KB prompt |
| `tools[]` | `thread/start.dynamicTools[]` | `parameters` → `inputSchema`；`deferLoading` 同名 |
| 新增 user 轮次 | `turn/start.input[]` | 只发增量，历史服务端持有 |
| `reasoningEffort` | `turn/start.effort` / `thread/start.config` | 档位：low…ultra (+persistent) |
| 图片 | `input[].type = localImage` | 需先把 DSH 图片引用落盘 |
| `outputSchema`（等价 response_format） | `turn/start.outputSchema` | 可用 |
| `temperature`/`top_p`/`max_tokens`/`stop` | **无** | 声明为 no-op；`maxTokens` 仅用于本地预算告警 |
| `signal` | `turn/interrupt` | |
| 工具调用 | `item/tool/call` 反向请求 | id 直接用 codex `callId` |
| 工具结果 | 应答反向请求 `{contentItems, success}` | 或 `{structuredContent, success}` / `{errorMessage, success:false}` |
| `usage` | `thread/tokenUsage/updated` | **必须减缓存**：`inputTokens = codex.inputTokens − cached`；`cacheReadTokens = cached`。见下方修正 |
| `replayState.response` | `{threadId, turnId}` | 持久化，用于恢复 |

---

### 6.1 usage 映射修正（评审发现的数值 bug）

`TokenUsage` 的契约是**计数互斥**：`inputTokens` 只含未缓存输入
（`dsh-llm/src/types.ts:174-181`）。而 codex 的 `inputTokens` **已包含** cached。
直接映射会让 `knownPrompt = input + cached` 双算，`normalizeUsage`
（`dsh-token-meter/src/turn-usage.ts:80-115`）判定 `exactPrompt !== knownPrompt` 后
**静默丢弃整条 usage**——表现为 DSH 里 token 计量全为 0，无报错。

```ts
inputTokens     = codex.inputTokens - (codex.cachedInputTokens ?? 0)
cacheReadTokens = codex.cachedInputTokens > 0 ? codex.cachedInputTokens : undefined
outputTokens    = codex.outputTokens
totalTokens     = codex.totalTokens
reasoningTokens = 仅在 ≤ outputTokens 时设置
```

另：以 tool-calls 结束的步，codex 的 usage 要等工具完成或 exec 让出才下发，
而 DSH 要求 usage 在 finish 之前。确定性来源是 `rawResponse/completed`
（需 `experimentalRawEvents: true`）；否则把上一步 usage 结转到下一步，
turn 末用 `tokenUsage.total` 差分对账。

---

## 7. 线程生命周期与历史同步（第二大难点）

DSH 拥有会话日志；codex 拥有服务端 thread 历史。二者会漂移。

**漂移来源**：DSH 压缩历史、重试/重生成、fork、回退、并行子 agent。

**策略：摘要比对 + 自动重建**

1. 每次 `stream()` 计算 DSH 历史摘要（角色序列 + 文本 hash + 工具 id 序列）。
2. `sessionId` 命中且摘要与上次一致、且存在 pending 工具调用 → **恢复路径**（应答 pending，继续消费）。
3. `sessionId` 命中但摘要不一致 → **结算当前 turn**（`turn/interrupt`），用 `thread/fork` 从最后一致点分叉；不可行则新建 thread 并把完整历史作为结构化 transcript 一次性灌入（降级但正确）。
4. `sessionId` 未命中 → 新建 thread。
5. 空闲 thread 按 LRU 回收（`thread/archive`），避免 codex 侧累积。

**`purpose` 非空**（会话标题、记忆摘要等辅助调用）→ 一律新建 `ephemeral: true` thread、不声明 dynamicTools、不提任何持久状态。

---

## 8. 认证与风控（实测结论）

这部分直接回答你最初的顾虑。

### 8.1 凭证在哪里

唯一存储在 `~/.codex/auth.json`（0600）。`auth_mode=chatgpt`，`OPENAI_API_KEY=null`。
keychain 中**没有** OpenAI/Codex OAuth 项；sqlite 中无 token。`access_token` 是 RS256 JWT，`exp` 10 天。

### 8.2 出站真实形状（本地 TLS 监听器抓包）

- Base：`https://chatgpt.com/backend-api/codex`
- 推理：**主用 WSS** `wss://chatgpt.com/backend-api/codex/responses`（日志 3055 次 WS vs 1072 次 SSE），SSE 为兜底
- 头：`chatgpt-account-id`、`authorization`、`originator: codex_exec`、`openai-beta: responses_websockets=2026-02-06`、`version: 0.177.3`、`x-codex-turn-metadata`（内含 `installation_id`）、`x-codex-routing-hint`
- TLS：TLSv1.3 / rustls + aws-lc-rs

### 8.3 刷新机制（决定方案的关键）

实测：CLI 在收到 401 后**一秒内自动刷新并就地轮换 auth.json**，且 **`refresh_token` 也一并轮换**。
`refresh_token` 是**一次性**的——被使用后旧值立即作废。

**推论（重要）**：任何"插件自己借 token 并发起请求"的设计，一旦与 CLI 的刷新竞争，输的一方必然被强制重新浏览器登录。**因此插件绝不自己刷新、绝不写 `auth.json`。**

非交互刷新路径存在（`account/read {refreshToken:true}`、`getAuthStatus {includeToken,refreshToken}`），但仍应由**进程内**调用，不要另起一套。

### 8.4 风险对比

| 可识别信号 | 借用 token 自建 HTTP | 驱动 codex 子进程（本方案） |
|---|---|---|
| `originator` / `user-agent` / `version` / `openai-beta` / `x-codex-*` | 需逐一照抄 | 原生 |
| `installation_id`（藏在 `x-codex-turn-metadata`） | 需伪造 | 原生 |
| TLS/ALPN/密码套件/头序/`zstd` | 最难，需 rustls 或 curl-impersonate | 原生 |
| WSS 传输（74% 流量） | 需自行实现 upgrade | 原生 |
| analytics / 远控注册 / 请求节奏 | 无 | 原生 |
| token 是否绑定客户端 | 不绑定（`aud` 是资源）→ 服务端只能靠头和行为区分 | — |

**结论：本方案在构造上不可区分。** 唯一自曝点是 app-server 的 `clientInfo.name`（实测 UA 会变成 `<clientName>/0.177.3 (…)`）与 analytics 的 `app_server_client.client_name`——**这两个字段我们可自行设为 `codex_exec`**，成本为零。这必须在实现里落实。

### 8.5 配额（只读，零消耗）

```
account/rateLimits/read →
  planType "plus", limitId "codex", ordinaryUsageAllowed true
  primary   {usedPercent, windowDurationMins:300,  resetsAt}
  secondary {usedPercent, windowDurationMins:10080, resetsAt}
  credits   {hasCredits, unlimited:false, balance}
```
每轮还会免费推送 `account/rateLimits/updated`。**不要为查额度去打推理接口**；`rateLimitResetCredit/consume` 是消耗型，禁止用于轮询。

---

## 9. 能力边界（必须如实告知用户）

能做到：

- 文本流式对话，逐 token 增量（已验证）
- DSH 工具完整透传（dynamicTools）
- 推理档位 low / medium / high / xhigh / max / ultra / persistent
- 视觉输入（`localImage`）
- `outputSchema`（结构化输出）
- 取消（`turn/interrupt`）
- 配额展示

做不到 / 有损：

| 项 | 状态 | 影响 |
|---|---|---|
| `temperature` / `top_p` | 不存在 | 采样不可控 |
| `max_tokens` | 不存在 | 只能本地截断或忽略 |
| `stop` 序列 | 不存在 | 需要客户端模拟 |
| reasoning delta | 实测不触发（`reasoningOutputTokens: 0`） | DSH 的思考面板对这条路由基本空白 |
| 原生工具关闭 | 无法在请求层关闭 | 固定开销：**每请求 9.5k ＋ 每新 thread 28.1k（60 工具时，零缓存）**；模型仍可能尝试调用原生工具，需靠 `baseInstructions` 约束 + read-only 沙箱兜底 |
| 严格 OpenAI 兼容 | 不成立 | 这是"借 CLI 的模型能力"，不是"实现 OpenAI 协议" |
| 首 token 延迟 | 冷进程 ~8.2 s，热 thread ~2.2 s | 明显慢于直连 API |
| 并行 subagent | 每 session 一个 thread，可并行；进程级共享 | 需注意 codex 侧并发上限 |

---

## 10. 分阶段实施计划

### M0 · 骨架跑通（约半天）
- bundle 脚手架：`package.json`（`dsh.bundle.patch`）+ `cordis.patch.yml` + `index.js` + `locale/{en,zh}.json` + `icon.svg`
- `CodexCliAdapter` 最小实现：`providerInfo` / `listModels` / `resolveModel` / `stream`
- `appserver.js`：spawn、NDJSON 编解码、反向请求分发、`initialize`（**clientInfo 伪装成 `codex_exec`**）
- 目标：模型选择器出现 `codex-cli`，发一句话能流式回来

**验收**：DSH 里选 `gpt-6.3-astra` 问"1+1"，逐字流出 `2`。

### M1 · 辅助调用可用（约半天）
- `purpose` 非空走 ephemeral thread + 无工具（方案 B）
- 映射 `usage`
- 目标：会话标题、记忆摘要这类调用走通

**验收**：新会话标题由 codex 生成；`ctx.llm` 无报错。

### M2 · 工具循环暂停—恢复（核心，约 2 天）
- `tool-call` 块上抛 + `finish{tool-calls}`
- pending 队列 + 并发收齐（静默窗 150 ms）
- 恢复路径：应答 pending → 继续消费
- 错误路径：未应答调用被取消时不能挂死；`turn/interrupt` 兜底
- `replayState` 沉淀 `{threadId, turnId}`

**验收**：让 DSH 用 `bash` 工具 `ls` 一次并基于结果作答；会话日志里能看到工具调用与结果；`cachedInputTokens > 0`。

### M3 · 历史同步与稳健性（约 1–2 天）
- 摘要比对 + 自动重建/fork
- thread LRU 回收
- 启动超时、catalog 刷新卡顿降级
- 并发 session 压测

**验收**：DSH 压缩历史后继续对话不崩；连开 3 个会话互不串线。

### M4 · 体验补齐（约 1 天）
- 配额条（`account/rateLimits/updated`）
- 模型目录：`slug`/`display_name`/`context_window`/`reasoning levels`
- `localImage` 视觉
- `outputSchema`
- 文档与`DETAIL.md`

### M5 · 打包交付
- `plugin_manager install_bundle`（用绝对路径）
- 在**新会话**验证；英文 + 中文界面各过一遍
- 图标、`meta.title`/`meta.description`/`meta.detail`

**总计约 5–6 个工作日**，M0–M2 是价值拐点（3 天左右就能日常使用）。

---

## 11. 风险登记

| 风险 | 等级 | 应对 |
|---|---|---|
| app-server 是 `[experimental]`，协议随版本漂移 | **高** | 固定 `codex --version` 检查；`generate-json-schema` 做启动期自检；协议适配层隔离 |
| `dynamicTools` 未在 TS 绑定中导出，属未文档化能力 | 高 | 以 JSON schema 为准；加冒烟测试，CLI 升级后自动跑 |
| 并行工具调用收齐时机 | 中 | 静默窗 + `item/completed` 双判据 |
| 历史漂移导致上下文错乱 | 中 | 摘要比对 + 自动重建 |
| 固定 9.6k token 开销抬高消耗 | 中 | 复用 thread 吃 prompt cache；辅助调用走 ephemeral 小档 effort |
| 模型仍可能调用 codex 原生工具 | 中 | `baseInstructions` 明令禁止 + `sandbox: read-only` + 适配层过滤非 `agentMessage` item |
| 配额（plus 计划，5h 窗会打满） | 中 | 展示配额；高消耗操作走 low effort |
| 一次性 refresh token 竞争 | 中 | **绝不自己刷新**；401 交给 CLI 自己恢复 |

---

## 12. 决策记录（已锁定）

| # | 决策 | 结论 |
|---|---|---|
| 1 | 路由 id / 显示名 | `codex-cli` / `OpenAI (Codex CLI)`。**不可用 `openai-codex`**——pi-ai catalog 已占用该 key，会触发 `DUPLICATE_ADAPTER` |
| 2 | 工具循环归属 | **A/B 分场景共存**：主对话走 A（暂停—恢复），聊天档与辅助调用走 B |
| 3 | 首版范围 | **冲到 M2**：主对话 + 工具调用可用即交付 |
| 4 | 聊天模式开关 | **做**，作为独立路由 `codex-cli-chat`（无工具，方案 B） |
| 4b | Fast 选项 | **v1 挂起**：不注册 fast 路由，但保留 `serviceTier` 透传管线；将来启用只加一行配置（第 14.8 节） |
| 4c | Thinking effort | 逐模型声明 `reasoning.efforts`，沿用 codex 原文命名，DSH 选择器自动生成档位 |
| 5 | 历史同步 | 摘要比对 + 自动重建/fork；漂移时接受 prompt cache 丢失（第 7 节） |
| 6 | 风控路线 | 传输完全交给 codex 进程；**绝不自行刷新 token**（第 8.3 节） |

### 12.1 A/B 分流判定

> **评审后修订**：原稿把聊天路由定为「每请求新建 ephemeral thread」，这是错的——
> 只发增量就没有历史，补发全历史则每轮重付。`thread/sample` **不持久化**，不能替代多轮。
> 聊天路由改为**持久 thread + `turn/start`**，ephemeral 只用于 one-shot 辅助调用。

由 `options.provider`（路由）与 `purpose` 决定，判定顺序固定：

```
1. purpose 非空                              → 按形状分流（见 REVIEW-FINAL §6.1）
2. provider 命中 routes[*].tools === false   → 持久 thread，无 dynamicTools，仍用 turn/start
3. 其余                                      → A（持久 thread，动态工具，可暂停恢复）
```

路由与能力的对应见第 14.3 节：`codex-cli` 走 A，`codex-cli-chat` 走 B，
辅助调用（`purpose` 非空）无论落在哪条路由都走 B。

用户在同一 provider 列表下看到按路由分组的两组模型，选哪组就决定了走哪条路径——
不需要额外的开关 UI。


---

## 13. 实现细节：A 的状态机

这是全项目唯一容易写出死锁的地方，单独展开。

### 13.1 会话状态

```ts
type SessionState = {
  threadId: string
  turnId?: string
  // codex 已发出、我们故意未应答的反向请求
  pending: Map<string /* callId */, { requestId: number; name: string; arguments: string }>
  // 本轮已上抛给 DSH 的工具调用 id → 结果（下一次 stream() 时取用）
  expected: Set<string /* callId */>
  historyDigest: string
  lastUsed: number
  idleTimer?: NodeJS.Timeout
}
```

### 13.2 一次 stream() 的两种入口

**冷入口**（`expected` 为空）：新建或复用 thread，`turn/start` 发**新增**的 user 文本。

**恢复入口**（`expected` 非空）：不发 `turn/start`。改为：
1. 从 `messages` 里取出上一轮 assistant 的 tool-call 块与对应的 tool 结果
2. 按 `callId` 逐一应答挂起的反向请求：
   ```jsonc
   { "id": <requestId>, "result": {
       "contentItems": [{ "type": "inputText", "text": <工具输出文本> }],
       "success": !isError } }
   ```
   失败的工具用 `{ "errorMessage": <文本>, "success": false }`
3. 继续消费同一个 turn 的通知流

### 13.3 收尾判定（并发工具调用）

收到**第一个** `item/tool/call` 时开始计时，满足任一条件即收尾上抛：

- 距最后一个 `item/tool/call` 静默 ≥ 150 ms
- 收到 `item/completed` 且 `item.type === 'agentMessage'`

收尾动作：为每个 pending 调用发 `block-start`/`tool-call-delta`/`block-end`，
然后 `finish{reason:{kind:'tool-calls'}}`，**但绝不应答**那些反向请求。

### 13.4 必须覆盖的异常路径

| 情况 | 处理 |
|---|---|
| 未应答调用被 codex 取消（`cancelled before receiving a response`） | 清 pending，本轮 `finish{error}`，下次冷入口重建 |
| DSH 中途 `signal.abort` | `turn/interrupt`，清 pending，结束会话状态 |
| 会话空闲 > 10 min | `turn/interrupt`（若有挂起）+ `thread/archive`，释放 |
| codex 进程崩溃 | 全量 pending 置错，所有会话状态作废，下次重新 spawn |
| 历史摘要不一致 | 按第 7 节重建（优先 `thread/fork`，否则新建 + 灌 transcript） |
| 模型调用了原生工具（`commandExecution` 等） | 该 item 不映射为 tool-call，仅记录日志；`sandbox: read-only` 兜底 |

### 13.5 `baseInstructions` 的构造

每次 `thread/start` 时拼装：

```
<DSH 的 system prompt 原文>

--- 运行约束（由宿主注入）---
你只能通过上面声明的工具行事。不要使用任何内置的 shell、文件编辑、
网页搜索或 MCP 工具；这些工具在此环境中不可用。
```

第二段是为了压住 codex 原生工具的误用——它们**无法在请求层关闭**
（`tools.disabled_tools`/`tool_mode`/`features.skills` 实测均被拒），只能靠指令约束 +
read-only 沙箱 + 适配层过滤三层兜底。

### 13.6 目录结构

```
dsh-provider-codexcli/
├── package.json          dsh.bundle.patch / exports / files / ./locale / ./icon
├── cordis.patch.yml      insert: llm-codex-cli 行
├── index.js              apply / inject=['llm'] / Config
├── lib/
│   ├── adapter.js        CodexCliAdapter extends LlmAdapter
│   ├── appserver.js      进程池 + NDJSON + 反向请求分发
│   ├── session.js        SessionState 管理 + LRU
│   ├── stream.js         通知 → StreamChunk
│   └── catalog.js        模型目录 + -chat 变体
├── locale/{en,zh}.json   meta.title / description / detail
├── docs/{DETAIL.md,DESIGN.md}
└── icon.svg
```

`package.json` **不声明任何 `@deepseek-ai/*` 依赖**——dsh 启动时通过
`installRuntimeInterception` + `--expose-internals` 把裸说明符路由到安装目录，
手写依赖反而会在 profile 里安装第二份。

---

## 14. 能力对齐：Fast / 模型 / Thinking Effort

目标：让这条 provider 在三个维度上与 codex CLI 自身对齐，同时完全落在
DSH 现有的 provider/model 配置模型之内。

### 14.1 codex 侧的三个维度（实测）

| 维度 | 事实 |
|---|---|
| **模型** | 13 个 slug；`visibility: "list"` 的 10 个，`hide` 的 3 个（`gpt-reserve`、`gpt-5.6-sol`、`gpt-5.6-terra`、`codex-auto-review`） |
| **thinking effort** | 逐模型不同：`low / medium / high / xhigh / max`，部分加 `ultra`、`persistent`。默认档 `default_reasoning_level` 多为 `low`，少数 `medium` |
| **Fast** | **全部模型**都有 `service_tiers: [{id:"priority", name:"Fast", description:"2x speed, increased usage"}]`。语义是**会话级**开关，不是模型级能力。注意 `additional_speed_tiers` 已废弃，**权威 id 是 `priority`**（传 `"fast"` 会被归一化，见 §14.7）。`defaultServiceTier` 均为 `null` ⇒ 默认标准档 |
| **上下文** | `context_window`（272k 或 500k）× `effective_context_window_percent` 95% → codex 自报 `modelContextWindow` 258,400 |

结论：**Fast 是全局开关，模型是枚举，effort 是逐模型的枚举。**

### 14.2 DSH 侧能承载什么（源码事实）

- `LlmCallConfig` 只有四个轴：`provider / model / reasoningEffort / temperature / maxTokens / stop`（`dsh-llm/src/call-config.ts`）。
  **没有给 provider 私有选项留扩展位**，源码里挂着 `TODO(call-config-shape)` 明确承认这个缺口。
- 模型选择器读 `listModels()` + `resolveModelInfo().reasoning.efforts`，自动长出 effort 档位选择器（`effortChoices` / `defaultEffort` / `effortLabel`）。
- `badge: {text: LocalizedText, tone}` 只做**展示**，不参与请求。
- `agentDefaultModel` 的配置是 `{provider, model, reasoningEffort}` 三个**字符串**。

**推论**：要让 Fast 成为"可记录、可回放、能当默认值"的状态，只有两条合法路径——
换 **provider 路由**，或换 **model id**。挂在插件私有 settings 上不行：它不进会话头，
切换时不会被记录，违反 call-config 的"epoch 级快照"原则。

### 14.3 决策：用 provider 路由表达档位

因为档位对**全部**模型可用，做成 model id 后缀会让模型列表翻倍；
做成路由则每个路由的模型列表完全相同，只有分组表头不同。

**v1 注册两条路由：**

| 路由 id | 显示名 | serviceTier | 工具 | 用途 |
|---|---|---|---|---|
| `codex-cli` | OpenAI (Codex CLI) | `default` | 动态工具（方案 A） | 默认，覆盖绝大多数场景 |
| `codex-cli-chat` | OpenAI (Codex CLI) · 聊天 | `default` | 无（方案 B） | 纯问答，最快最省 |

两条路由由**同一个 adapter 实例**持有
（`registerAdapter(['codex-cli','codex-cli-chat'], adapter)`），`stream()` 按 `options.provider` 分派。

模型选择器因此是 **2 组 × 可见模型**（当前 10–12 个），而不是 3–4 组。

选择理由：

1. `provider` 会进会话头与 `agentDefaultModel`，档位因此成为**一等可记录状态**，可回放、可断点恢复。
2. 模型列表保持与 codex CLI 的 picker 一一对应，跨工具对照不打折。
3. 与用户既有习惯一致——现有 profile 里已有 `DeepSeek V4.1 Flash · ×0.15` 这类后缀命名。

### 14.8 Fast 档位（v1 挂起）

**决定**：v1 不注册 `codex-cli-fast` 路由，不向用户暴露 Fast。

**但保留管线**，理由是成本几乎为零、将来切换零摩擦：

- 路由配置里已有 `serviceTier` 字段，透传实现只有几行（配置 → `thread/start.serviceTier`）
- 未注册的路由不会产生任何请求，也不占选择器位置
- 启用时只改配置，不改代码、不重装：

```yaml
routes:
  codex-cli:      { serviceTier: priority, tools: true }   # 直接把标准档提速
  codex-cli-fast: { serviceTier: priority, tools: true }   # 或新增独立分组
```

**为什么挂起是对的**：`priority` 的两条关键性质（是否真 2× 提速、是否走独立配额池）
都还没验证。在没验之前把它摆在用户面前，等于把一个可能误导配额判断的开关交出去。

**启用前必须验掉**（详见 §14.7）：

1. `priority` 是否真的带来速度提升
2. 是否消耗独立额度（真实响应头曾见 `x-codex-active-limit: premium`，普通档为 `codex`）
3. `serviceTier` 与 `serviceTierForTurn` 的语义取舍

### 14.4 模型目录构建规则

**双源合成**——`model/list` 的信息不全（`Model` 类型里**没有** `contextWindow`），
上下文窗口只能从 catalog 缓存取：

| 字段 | 来源 |
|---|---|
| 模型集合、`displayName`、`hidden` | `model/list` |
| 档位 `supportedReasoningEfforts[].reasoningEffort`、`defaultReasoningEffort` | `model/list` |
| `inputModalities`（`text`/`image`/`audio`） | `model/list` |
| `serviceTiers`、`defaultServiceTier` | `model/list` |
| `contextWindow` | `~/.codex/models_cache.json` 的 `context_window × effective_context_window_percent`（`model/list` 不提供） |

```
主源：app-server model/list
兜底：codex debug models（JSON，含 context_window）
再兜底：~/.codex/models_cache.json 本地缓存

过滤：hidden === false          # 注意是布尔 hidden，不是旧的 visibility 字符串
id         = model              # 不加后缀，与 codex 原文一致
name       = displayName
contextWindow = round(context_window * effective_context_window_percent)
inputModalities = 映射为 DSH 的 ModelModality（audio 暂不透出）
reasoning.efforts = supportedReasoningEfforts[].reasoningEffort
reasoning.defaultEffort = defaultReasoningEffort
```

**badge 在 v1 不使用**——原本用于标注 fast 路由，随 Fast 一并挂起。
将来启用 fast 路由时，该路由下的模型加 `{ text: { en: 'Fast', zh: '快速' }, tone: 'info' }`。

模型目录带 TTL 缓存（默认 60 min）。缓存失效或 CLI 升级后重新探测；
探测失败时用上一次的缓存继续服务，不阻塞请求。

### 14.5 effort 档位命名

`efforts[].name` 是**单值字符串**（不是 `LocalizedText`），运行时不做翻译。
直接沿用 codex 原文：`Low / Medium / High / Extra high / Max / Ultra / Persistent`。

理由：用户在 codex CLI 里看到的就是这些词，两个界面用同一套词汇，心智不打折。
如需中文，可在 Config 的 `reasoningLabels` 里覆写（`{ ultra: '极限' }`），默认不覆写。

### 14.6 与现有 DSH 配置的兼容清单

| # | 要求 | 做法 | 状态 |
|---|---|---|---|
| 1 | 不与现有路由撞名 | 用 `codex-cli*`；**不可用 `openai-codex`**（pi-ai catalog 已占用 → `DUPLICATE_ADAPTER`） | 已定 |
| 2 | 现有 `llm-pi-ai` 的 `opencode-go` / `huoshan` 不受影响 | 只 `insert` 自己的行，绝不改动他人行 | 已定 |
| 3 | 用户能覆盖我们的配置 | profile 的 `cordis.patch.yml` **在 bundle 层之后应用**（文件头注释明确），用户层覆盖生效 | 已核实 |
| 4 | 出现在 Models 设置页 | `registerConfigurableProviders` + `settingsNs`/`settingsPath`；`nativeAuth: {env: [], oauth: false}` 表明不需要 OAuth 登录 | 已定 |
| 5 | 可设为默认模型 | `agentDefaultModel: {provider: 'codex-cli', model: 'gpt-6.3-astra', reasoningEffort: 'high'}` | 已核实 |
| 6 | 复用 DSH 的重试策略 | 不自己重试；由 `providerRetryPolicy()` 返回，注册时捕获 | 已定 |
| 7 | 不装第二份 dsh 包 | `package.json` 不声明 `@deepseek-ai/*` 依赖 | 已核实 |
| 8 | 模型可覆写/收窄 | Config 的 `models` 数组可选覆写 name/contextWindow/efforts，语义同 pi-ai 的 `models` | 已定 |

### 14.7 待实测

| 项 | 现状 | 何时验 |
|---|---|---|
| `serviceTier` 协议层是否接受 | ✅ **已确认**：`result.serviceTier` 回显；`"fast"` 归一化为 `"priority"`；省略即 `"default"`（零推理探针 `probe/scripts/81-service-tier-echo.mjs`） | 已完成，v1 用不到 |
| `priority` 是否真的 2× 速度 | **无证据**——回显只证明服务端接受了值，不证明限流/路由层真的切档 | **随 Fast 挂起**；启用前必验 |
| Fast 的配额计量方式 | 尚无定论。真实响应头曾见 `x-codex-active-limit: premium`（普通档为 `codex`），**怀疑走独立额度**，若成立配额条必须分档显示 | **随 Fast 挂起**；启用前必验 |
| `serviceTier` vs `serviceTierForTurn` 取舍 | 前者改线程及后续轮次，后者只改本次新轮次（`"default"` = 标准速度）。v1 用 `thread/start.serviceTier` | **随 Fast 挂起** |
| 每模型档位与 `model/list` 是否一致 | 实测 `model/list` 12 条、`debug models` 15 条，且随 catalog 刷新漂移 | **M0** |
| `model/list` 缺 `contextWindow` | 已确认 `Model` 类型无此字段，须从缓存/`debug models` 合成（§14.4） | **M0** |

---

## 15. Config schema（草案）

bundle 的 `cordis.patch.yml`：

```yaml
- insert:
    - id: llm-codex-cli
      name: dsh-provider-codexcli
      config:
        routes:
          codex-cli:      { serviceTier: default, tools: true  }
          codex-cli-chat: { serviceTier: default, tools: false }
          # Fast 档位 v1 挂起（§14.8）。管线已实现，启用时取消下面这行注释即可：
          # codex-cli-fast: { serviceTier: priority, tools: true }
        codexBin: codex            # 可指向 ChatGPT.app 内置的那份
        cwd: null                  # null = 用 DSH 会话工作目录
        models: null               # 可选：覆写/收窄模型目录
        reasoningLabels: null      # 可选：覆写档位显示名
        modelCacheTtlMinutes: 60
        holdSettleMs: 150          # 并发工具调用的收齐静默窗
        idleRecycleMinutes: 10
        maxThreads: 8              # 进程内 thread 池上限
```

用户在自己的 profile patch 里可以整段覆盖。例如将来把标准档直接提到 Fast：

```yaml
- id: llm-codex-cli
  config:
    routes:
      codex-cli: { serviceTier: priority, tools: true }
```

> **评审订正**：`cordis-plugin-include/src/patch.ts:62-105` 执行的是 `target[key] = value`——
> 同 id 的 `config` 是**整棵替换，不是深合并**。所以上面的局部写法会**丢掉另一条 route
> 和其余全部设置**。用户 override 必须 restate 全部有效字段：

```yaml
- id: llm-codex-cli
  config:
    routes:
      codex-cli:      { serviceTier: priority, tools: true }
      codex-cli-chat: { serviceTier: default,  tools: false }
    codexBin: codex
    cwd: null
    models: null
    reasoningLabels: null
    modelCacheTtlMinutes: 60
    holdSettleMs: 150
    idleRecycleMinutes: 10
    maxThreads: 8
```

另：`package.json` 的 `files` **必须包含 `"lib"`**。`installBundle` 走 `pnpm add`，
本地目录 link 安装不经过 `files` 过滤，会把漏 `lib/` 的问题掩盖到 tarball 安装才暴露。
```
