# 总方案 · dsh-provider-codexcli

> 基线：**DSH 0.3.0-rc.1** ／ **codex-cli 0.177.3**
>
> **七路独立审查提出的 10 处事实错误与 12 处设计缺口已全部订正进本文。**
> 过程记录见 [`REVIEW-MASTER-FINAL.md`](REVIEW-MASTER-FINAL.md)。
> 已订正：§3.3（`cacheWriteTokens`/`totalTokens`）、§3.4（补 5 条 MUST）、
> §4.2（`project_doc_max_bytes=0`）、§5.4（`baseInstructions` 可在 resume/fork 改）、
> §5.5（`systemPromptUpdate` 机制）、§6（`mcp__` 改写而非拒绝）、§7.1/§7.2（E0 实测数字）、
> §8.3（同源而非不可区分）、§9、§10、§12、§13、§14。
>
> 状态：**M0 已完成**（脚手架 + 类型检查零错误 + 零成本与真实轮次冒烟均通过）。
> 进度与剩余步骤见 [`M0-PROGRESS.md`](M0-PROGRESS.md)。

---

## 1. 定位

在 DeepSeek Harness 里新增一个**进程内原生 LLM provider**，底层驱动本机已登录的
`codex` CLI 子进程完成推理，从而在**不产生任何新的 OAuth 登录态**的前提下，
把 GPT 系列模型及其工具调用、思考档位接入 DSH。

不是 HTTP 代理，不是 OpenAI 协议兼容层，而是"把 codex CLI 当成一个可编程的推理后端"。

**为什么不用现成的**：`dsh-llm-pi-ai` 里已有名为 `openai-codex` 的 provider，但它走 pi-ai
自己的 OAuth（`localhost:1455/auth/callback`），全 src 零处引用 `~/.codex`——**不复用 CLI 登录**，
正是要规避的东西。必须自己写 adapter。

---

## 2. 系统全景

```
┌──────────────────────── DSH 进程 ────────────────────────┐
│  dsh-agent-loop  ──messages/tools──►  ctx.llm            │
│                                   LlmRuntime             │
│                          ┌─────────────▼──────────────┐  │
│                          │  CodexCliAdapter           │  │
│                          │  extends LlmAdapter        │  │
│                          │  路由: codex-cli（工具）    │  │
│                          │        codex-cli-chat（无） │  │
│                          └─────────────┬──────────────┘  │
│                                        │ NDJSON / stdio  │
└────────────────────────────────────────┼─────────────────┘
                                         │
                    ┌────────────────────▼─────────────────┐
                    │  codex app-server（长驻子进程）        │
                    │  持有 thread 池 + 全部认证状态         │
                    └────────────────────┬─────────────────┘
                                         │ WSS（主）/ SSE（兜底）
                                         │ 由 CLI 自己签名、自己刷新
                    ┌────────────────────▼─────────────────┐
                    │ chatgpt.com/backend-api/codex        │
                    └──────────────────────────────────────┘
```

**关键性质**：DSH 侧不接触任何凭证、不发起外网推理请求。出网流量由 codex 进程发出，
与用户直接用 CLI 时在构造上不可区分（唯一自曝点是 app-server 的 `clientInfo.name`，
设为 `codex_exec` 即消除）。

---

## 3. DSH 侧契约（0.3.0 实测）

### 3.1 唯一的必需方法

```ts
export abstract class LlmAdapter {
  abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>
  // 均有默认实现：providerInfo / providerRetryPolicy / listModels
  //              resolveModel / prepareCall / imageRequestPricing / imageRequestTarget
}
```

`dsh-llm` 内部**没有任何 HTTP 假设**——这是"进程内 adapter"成立的根本原因。
官方先例：`@deepseek-ai/dsh-llm-mock`（56 行，无网络无凭证）。

### 3.2 流协议（`StreamChunk`，7 个变体）

```
block-start {index, blockType}
text-delta / reasoning-delta {index, text}
tool-call-delta {index, id, name?, argumentsDelta}   // arguments 是原始 JSON 字符串
block-end {index, block}
usage {usage}                                        // 必须在 finish 之前
finish {reason, replayState?}                        // stop|tool-calls|max-tokens|aborted|error
```

### 3.3 usage 映射（**易错，错了静默丢数据**）

`TokenUsage` 契约是**计数互斥**：`inputTokens` 只含未缓存输入。codex 的 `inputTokens`
**已含** cached。直接映射会让 `knownPrompt` 双算，`normalizeUsage` 判不一致后**丢弃整条 usage**
（表现为 token 计量全为 0，无报错）。

```ts
inputTokens     = codex.inputTokens - (codex.cachedInputTokens ?? 0)
cacheReadTokens = codex.cachedInputTokens > 0 ? codex.cachedInputTokens : undefined
outputTokens    = codex.outputTokens
totalTokens     = codex.totalTokens          // 硬性：无 cacheWrite 时必须给
```

### 3.4 其他必须遵守的契约

| 契约 | 要求 |
|---|---|
| `LlmCallConfig` | 只有 `provider`/`model` + 4 个控制项，**无 provider 私有扩展位** ⇒ 档位只能编码进路由或模型 id |
| `sessionId` | loop 构造的请求无条件带；hand-built 一次性调用可能不带，需无状态兜底 |
| `purpose` | 开放集（`session-title`/`compaction`/`auto-review`/`timeline-report`），按**请求形状**分流，不穷举 |
| `listModels()` | 进了 `isModelInCatalog` 关键路径（界面选择、子 agent 创建），**必须读缓存、绝不抛错** |
| `replayState` | adapter 私有自由字段，持久化在 assistant 消息上；可按 `{threadId, turnId}` 沉淀 |
| `providerRetryPolicy()` | 默认重试 5 次、500ms 起、上限 10s，可重试码含 `INVALID_TOOL_ARGUMENTS`/`RATE_LIMIT` 等 |

**官方 `docs/subsystems/llm-streaming.md` 的 "Every adapter MUST" 还有五条，原表漏了**：

| 遗漏项 | 后果 |
|---|---|
| **`CONTEXT_WINDOW_EXCEEDED` 归一** | 长会话不触发压缩、直接整轮失败。而 §7.2 的成本模型**依赖压缩能发生**，其前提就是这个码 |
| **`EMPTY_RESPONSE`** | 零内容 `stop` 必须变成可重试错误，否则落一条静默空 assistant 消息 |
| **`streamIdleTimeoutMs` 看门狗**（5 min 默认） | adapter 自己也要有超时，不能只靠外层 |
| **两条合法错误路径** | 抛错（传输/协议）或 `finish{kind:'error'\|'aborted'}`（带内错误），二者只用一个 `LlmFailure` 类型 |
| **一次 adapter 调用 = 一次 provider 尝试** | adapter 必须关掉库内重试；重试由 agent 层另开一轮 |

**另**：`ATTRIBUTION` 条款（每个 provider HTTP 请求带 `attributionHeaders()`）**对本 adapter 不适用**——
我们不发 provider HTTP 请求，出网由 CLI 完成。

---

## 4. codex 侧传输层（0.177.3 实测）

### 4.1 帧格式

**换行分隔 JSON-RPC，不是 LSP `Content-Length`**：

```
→ {"jsonrpc":"2.0","id":N,"method":…}\n
← {"id":N,"result":{…}}\n          // 回包不带 jsonrpc
← {"method":…,"params":{…}}\n      // 通知
← {"id":N,"method":…}\n            // 反向请求，必须应答
```

服务端接受 **197** 个方法，TS 绑定只声明 **113** 个——实现必须以运行时行为为准。
自检必须带 `--experimental`（两个生成器都受该开关门控）：
`generate-json-schema` 333→495 文件、`generate-ts` 才含 `dynamicTools`。

### 4.2 建 thread

```jsonc
{"method":"thread/start","params":{
  "model":"gpt-6.3-astra",
  "cwd":"<DSH 会话目录>",
  "sandbox":"read-only",
  "approvalPolicy":"never",
  "baseInstructions":"<折叠后的 DSH 系统提示 + 运行约束>",
  "dynamicTools":[{ "type":"function","name":"bash","description":"…","inputSchema":{…} }],
  "ephemeral":false}}
```

启动参数把 codex 的"人格"压到最小：

```
codex app-server --listen stdio:// \
  --disable plugins --disable hooks --disable apps --disable memories \
  --disable browser_use --disable computer_use \
  -c 'notify=[]' -c 'include_permissions_instructions=false' \
  -c 'include_apps_instructions=false' \
  -c 'include_collaboration_mode_instructions=false' \
  -c 'include_environment_context=false'
```

### 4.3 订阅的通知

| 通知 | 映射 |
|---|---|
| `item/agentMessage/delta` | `text-delta`（实测逐 token） |
| `item/reasoning/textDelta` | `reasoning-delta`（**实测 low/medium/high 下从不触发，不可依赖**） |
| `item/tool/call` | **反向请求**：模型要调 DSH 的工具 |
| `thread/tokenUsage/updated` | `usage`（以 tool-calls 结束时延迟下发，见 §5.4） |
| `account/rateLimits/updated` | 配额展示 |
| `turn/completed` | `finish`（判终态以此为准，不以 `error` 通知为准） |

### 4.4 必须处理的 10 类反向请求

`item/tool/call`、`item/tool/requestUserInput`、三类审批、`applyPatchApproval`、
`execCommandApproval`、`mcpServer/elicitation/request`、`attestation/generate`、
**`account/chatgptAuthTokens/refresh`**。

**任何一类到达而无人应答，turn 永久挂住且无超时。**统一默认应答器，绝不静默。
最后一类尤其危险——它向客户端索要 token，而本方案的整个前提是"插件绝不碰凭证"。

---

## 5. 核心难题与解法

### 5.1 冲突

DSH 的模型是「一个模型步 → 返回 tool-call 块 → **DSH 执行工具** → 下一模型步」；
codex 的模型是「一个 turn 内自己跑循环，遇到工具就**回调客户端**，等结果，继续同一 turn」。

### 5.2 实测事实（决定解法）

| 实验 | 结果 |
|---|---|
| 声明 dynamicTool，模型调用 | 收到 `item/tool/call`，应答后 turn 继续 |
| **扣住应答 180 秒** | turn 照常继续、`status: completed`（605s 仍存活） |
| 并行两个工具 | 两个请求**同毫秒并发下发**，必须全部应答 |
| **`dynamicTools` 实际走 `functions.exec` code-mode** | 模型写 `await tools.X(...)`，`callId` 形如 `exec-<uuid>`；exec **默认 30s 让出**，让出后模型继续行动 |
| **在 `baseInstructions` 里要求代码首行写 `// @exec: {"yield_time_ms": 600000}`** | 模型两次都照做，45s/75s 挂起期间**零额外请求** |

### 5.3 解法：pragma + 暂停—恢复，超时明确报错

```
主路径：item/tool/call 暂不应答 → 上抛 tool-call + finish{tool-calls}
        → DSH 执行 → 下次 stream() 应答 pending → 续跑同一 turn
保护：  baseInstructions 强制 yield_time_ms pragma，避免 30s 让出
超时：  挂起过久/未带 pragma/turn 已结束/会话中止 → turn/interrupt + 明确报错
        并**排除自动重试**（避免重复副作用）
```

**`thread/inject_items` 出口默认关闭**：它接受任意 JSON（连 `{type:"nope"}` 都返回 OK，
所以"返回 OK ≠ 校验通过"），且实测模型是否读取注入结果**不稳定**——立即中断 + 中性提示会
**重复发起第一个调用**；并行调用不带值通知时模型答"看不到任何工具输出"。
可作受控实验分支，前提是通知**携带输出值** + 相同调用结果去重 + 失败检测。

### 5.4 工具集在 thread 级不可变，系统提示**可以**改

> **订正（七路审查）**：原文写"`baseInstructions` 只在 `thread/start` 生效"是**错的**。
> 实测 schema：`thread/start`(29 属性)、`thread/resume`(19)、`thread/fork`(24) **三者都含**
> `baseInstructions` 与 `developerInstructions`；**只有 `dynamicTools` 是 start-only**。
> 实测用 fork 换指令后，新 thread 按新指令作答、历史保留、命中 7,552 token 缓存。

| 变更 | 能否避免重建 |
|---|---|
| `dynamicTools` 变化 | ❌ 只能新建 thread（约 4.2–5.7 点，随工具数） |
| `baseInstructions` 变化 | ✅ 走 `thread/fork`/`thread/resume`，保留历史与缓存 |

⇒ 系统提示的 `reset`/`complete` 应当用 **fork 重建**，不是全量新建。

### 5.5 系统提示：折叠 + 增量（0.3.0 新增要求）

0.3.0 起系统提示是**章节增量**：`SystemPromptMessageSource` 带
`complete?`/`reset?`/`sections?`。

> **订正**：原文说"agent loop 不再理会 `systemPromptUpdate` 声明"是**错的**。
> 真相是 `systemPromptUpdate` **从来没有运行时投影**（只有 `toolUpdate` 有）；
> 它仍被读取、记入 `request/context`，官方 adapter 仍在消费它。
> **准确表述**：多条 system 消息原样交给 adapter，**分隔与折叠是 adapter 自己的职责**。

```
首次：  把所有活跃章节折叠成初始提示 → thread/start.baseInstructions
增量：  resume/fork 带新 baseInstructions（保留历史），或
        包成 user 角色 <system-reminder> 随下一轮送达
reset/complete：用 thread/fork 重建
```

（官方先例：pi-ai 对不支持中途系统消息的模型就这么做，`context.ts:116-125, 205-206`。）

**注意**：暂停—恢复期间一个 codex turn 横跨多个 DSH 步骤，**步骤之间没有 `turn/start`**，
所以增量会被推迟整整一轮。恢复入口应先用 `turn/steer` 送达，再应答挂起的调用。

---

## 6. 工具声明层（新增，原设计没有）

### 6.1 名字规则（实测）

- 必须匹配 `^[a-zA-Z0-9_-]+$`，长度 ≤128
- **`mcp__` 前缀被保留**，重名报错
- `deferLoading: true` 必须配 namespace ⇒ 不要透传

> **订正（七路审查）：`mcp__` 必须"改写"，不能"拒绝"。**
> `publicToolName`（`dsh-mcp-client/src/tools.ts:156`）**恒以 `mcp__` 开头**：
> `mcp__${serverName}__${rawName}`。拒绝它等于**这个 provider 下永远没有 MCP 工具**。
> 正确做法：`mcp__<server>__<tool>` → `mcp_<server>_<tool>` 或统一 `dsh_` 前缀，并反向映射。

### 6.2 内置名遮蔽（比被拒更危险）

prober 实测 **21 个**内置名可静默声明。**GLM-5.4 实测确认**：
`apply_patch` **确实被遮蔽**（DSH 的同名工具零调用，模型答 "FAILED"）；
但 `web_search` / `wait_agent` **没有被遮蔽**——内置的是 `web__run`、`collaboration.*` 命名空间形式。

> **订正**：原文列的 9 个清单**不准且会过期**（`clock__curr_time` 实为 `clock.sleep`，
> 且因字符集限制根本声明不出来）。策略也不该是"拒绝"。

⇒ 正确做法：**deny-list 启动时从 `additional_tools` 自动生成**（不要手写），
对冲突项做前缀重命名 + 反向映射。

> **订正**：原文"绕过审批层直接写文件"说重了。`sandbox: read-only` 下原生补丁调用**失败**，
> 真实后果是 **DSH 的工具静默不可达**（模型以为成功、实际什么都没发生）。

### 6.3 DSH 侧已做净化的部分

`dsh-mcp-client` 的 `publicToolName` 已把名字限制到 `[A-Za-z0-9_-]` 且 ≤64 字符
（比 codex 的 128 更严）⇒ **对 MCP 工具**，字符集/长度问题不可能发生。

> **订正**：这条**只对 MCP 工具成立**。DSH 自带的非 MCP 工具（`bash`/`read`/`apply_patch`…）
> 不走 `publicToolName`，字符集与长度预校验仍然必要。

---

## 7. 成本模型与配额

### 7.1 固定开销是两项，不是一项

| 场景 | 输入 | 缓存命中 | 来源 |
|---|---|---|
| 零工具 | 9,475–9,535 | 5,888 | 实测 |
| **53 个真实 DSH 工具（46,734 字符，882/个）** | **18,806** | **0** | **E0 实测** |
| 30 个工具（13,381 字符，446/个） | 12,385 | 0 | 合成集，仅作对照 |
| 60 个工具（101,321 字符，1,689/个） | 28,135 | 0 | 合成集，仅作对照 |

> **E0 实测订正**：真实 DSH 工具集（本机 31 个 `dsh-tool-*` 包，53 个工具，1 个因缺 provider 失败）
> = **46,734 JSON 字符 = 18,806 inputTokens**，冷态 `cached=0`、热态 `cached=18,688`。
> **Δ = 9,331 token = 176.1 token/工具 = 0.1997 token/字符**（18,806 多次重复逐次一致）。
>
> ⇒ MASTER 原来写的「+18,660」**高估 2.00×**，但那**不是系数错，是字符数错**：
> 它用 1,689 字符/工具的合成集代表 DSH，真实是 **882 字符/工具**。
> 系数 0.21 vs 0.1997 —— 原值基本正确。
>
> payload 构成：`description` 13,636 字符（29%）、`inputSchema` 29,155（62%）、结构开销 3,943（9%）。
> 最大 `workflow` 3,496 字符，最小 `terminal_list` 178。

> **订正（七路审查）**：这三行**不是一条缩放曲线**，是两种合成形状。
> 按单个工具算：97 token/工具 vs 311 token/工具，差 3.2 倍。
> 真实拟合是 **Δ ≈ 514 + 0.179 × chars**，不是 0.21。
> **真实 DSH 工具集的 schema 大小从未测过**——这是新增实验 E0 的目的，
> **已完成（E0）**：真实值是 18,806 tokens / 4.2 点（53 工具），
> 原「5.9 点」在 90 工具的富会话下才成立。见 §7.1。

`dynamicTools` 插在可缓存前缀之前，**把跨 thread 共享的原生前缀缓存整个打掉**
⇒ 每个新 thread 全价付一次。

**另有隐藏成本**：`cwd` 里的 `AGENTS.md` 会进 prompt（`instructionSources` 含
`<cwd>/AGENTS.md`），默认 `project_doc_max_bytes = 32768`，能把 9.5k 地板抬到 17k+。
⇒ 启动参数加 `-c 'project_doc_max_bytes=0'`（实测有效）。

### 7.2 配额标定

- 5h 窗 ≈ **445k billable**；周窗 ≈ 8×
- **每个新 thread ≈ 4.2–5.7 点（即窗口的 4–6%），随 profile 工具数变化**：
  53 工具 → 4.2 点；70 工具 → 4.9 点；90 工具（含 qwen/h3/image）→ 5.7 点。
  其中约一半是 codex 自带脚手架（2.0–2.1 点），另一半是工具 schema（1.97–2.10 点 @53 工具）。
- 每次历史压缩 ≈ **29 点**
- 热步缓存命中后仅剩 36–144 未缓存 token

> **订正**：原文写「5.9 点（约窗口 1.3%）」是**单位混用**——
> 5.9 点是 100 点窗口的 **5.9%**；1.3% 是拿点数去除 445k token 得到的，
> 与 §10.1 的「约 6%」互相矛盾。现统一为「点数 = 窗口百分比」。

### 7.3 打满不是限流，是静默溢出

实测 `ordinaryUsageAllowed: false` 时请求**仍 200 OK**，credits 被静默扣除
（两天净 −877，无自动补充）。侧栏必须显示"已溢出到 credits"而不是一个 100% 进度条。
且不能用 `rateLimits/updated` 推送判断（实测 `rateLimitReachedType` 是 `null`），
必须用 `account/rateLimits/read`（免费）。

### 7.4 错误码落点

| 情况 | 映射 | 理由 |
|---|---|---|
| 额度耗尽 | **`ACCOUNT_QUOTA`** | 不在默认可重试集 |
| 限流 | `RATE_LIMIT` | 在默认集里，会重试 |
| 工具参数不合法 | 显式**排除**重试 | `INVALID_TOOL_ARGUMENTS` 已进默认集，重试会污染 thread |

---

## 8. 认证与风控

### 8.1 唯一凭证存储

`~/.codex/auth.json`（0600）：`auth_mode=chatgpt`，`access_token` 为 RS256 JWT（10 天），
`refresh_token` 是 `rt.1.<blob>` 形态的一次性轮换凭据。keychain 无相关项。

### 8.2 刷新是致命的共享资源

实测：CLI 收到 401 后**一秒内自动刷新并就地轮换 `auth.json`，连 `refresh_token` 一起换掉**。

⇒ **插件绝不自己刷新、绝不写 `auth.json`。** 否则一旦与 CLI 竞争，输的一方被强制重新浏览器登录——
正好制造要规避的场景。

### 8.3 为什么本方案在构造上同源

> **订正（七路审查）**：原文说"唯一自曝点是 `clientInfo.name`"是**事实错误**。
> auth 用本地 TLS 监听器抓到真包：WSS 升级头**逐行逐序**与 `codex exec` 一致、
> `installation_id` 相同 —— **设计前提成立**。但有 5 处可辨差异，其中 2 处不可修。

| 差异 | 状态 |
|---|---|
| UA 的 `client_version` 段（`codex_exec; 0.3.0` vs `0.177.3`） | ✅ 补 `clientInfo.version` |
| `x-codex-turn-metadata` 缺 `thread_source` | ✅ 传 `threadSource:"user"` |
| 同字段 `sandbox`/`auto_review_enabled` 反映配置 | ⚠️ 与 read-only 设计冲突，需取舍 |
| analytics `rpc_transport: "stdio"` vs `in_process` | ❌ 不可修 |
| analytics `experimental_api_enabled: true` vs `null` | ❌ 不可修（且由 §11.1 自己要求） |

**诚实边界**：只能写"**构造上同源，残余 2 处不可修的服务端可见标记**"，
不能写"不可区分"。

另：`capabilities.requestAttestation: false` **必须显式传**，否则会真的收到
`attestation/generate` 反向请求，撞上"绝不静默"就挂住 turn。

对照：「借 token 自建 HTTP」需要复刻整套头、WSS upgrade、rustls 级指纹，且必须自己处理
refresh 轮换——投入产出比最差，且重新引入要规避的风险。

---

## 9. 能力边界

**能做到**：文本流式对话、DSH 工具完整透传、思考档位（low…ultra/persistent）、
视觉输入（`localImage`）、取消、配额展示。

**做不到 / 有损**：

| 项 | 影响 |
|---|---|
| `temperature`/`top_p`/`max_tokens`/`stop` | codex 协议无对应字段，只能声明为 no-op |
| reasoning delta | 实测不触发，思考面板对这条路由基本空白 |
| 原生工具关闭 | 请求层关不掉，靠 pragma + read-only 沙箱 + 适配层过滤三层兜底 |
| 严格 OpenAI 兼容 | 不成立——这是"借 CLI 的模型能力" |
| 首 token 延迟 | 冷 8.2s；窗口打满时 **18–22s**；热 thread 2.2s。**订正**：2.2s 取决于进程热度与配额是否饱和，**与间隔无关**（实测空闲 12 分钟后缓存仍命中、延迟仍低）；12 分钟是**缓存存活**边界，不是延迟条件 |
| 工具集变化 | 只能新建 thread，约 4.2–5.7 点（随 profile 工具数） |

---

## 10. 最终架构

### v1.0（先交付）

```
codex-cli-chat  ——  无工具，持久 thread + turn/start 多轮
                     · 固定开销 9.5k，命中缓存后近乎免费
                     · 无挂起状态、无工具协议、无名字映射、无 code-mode 风险
                     · 是新的止损点
辅助调用        ——  按请求形状分流（不是一律用 thread/sample）
                     session-title / auto-review / timeline-report / 其它 → one-shot
                     compaction → 仅在完整资格满足时才用 thread/sample（见裁决稿 B3）
```

> **订正（七路审查）**：
> ①「可以日常使用」缺前提——账户周窗实测 24.1h 已用 35%，按当前速率 2.87 天打满，
> 用户已在 **2.4× 可持续速率**上。v1.0 的定位应是**「把你在 CLI 里会做的对话搬进 DSH」**
> （替代既有用量），不是净增容量。
> ② 两条路由**必须注册两个不同的 adapter 实例**——`LlmRuntime` 只在"同一实例"时才传
> `replayState`，共用实例会让 chat 路由的 `{threadId}` 串到工具路由，导致模型拿无工具
> thread 续跑、**零报错**。
> ③ `purpose` 必须有 `default = one-shot` 分支。

聊天路由**必须**是持久 thread + `turn/start`。`thread/sample` **不持久化**
（第二次仍引用同一 `sourceTurnId`、input 不增长、不产生 turn），只能做前缀严格等价的辅助调用。

### v1.1（工具路由，opt-in，4–5 天）

```
codex-cli  ——  声明 dynamicTools + pragma 暂停—恢复 + 超时明确报错
```

UI 上标注"每次新会话约消耗 **4–6%** 的 5 小时额度（取决于当前 profile 的工具数）"。

### v1.2（可选，1.5–2 天）

`settings.models.provider-card` companion Client，自建可提交表单，
写回走 `remote.settings.mutate`（带乐观锁），约 150–300 LOC。

---

## 11. 关键设计要点（速查清单）

**必须做**

1. `clientInfo.name = codex_exec`；`capabilities.experimentalApi: true`
2. usage 减缓存 + 必给 `totalTokens`
3. 名字映射层：拒绝 `mcp__` 前缀与内置名；不透明 `deferLoading`
4. `baseInstructions` 里强制 `yield_time_ms` pragma
5. 系统提示初始折叠 + 增量注入；`reset`/`complete` 才重建
6. 全部 10 类反向请求注册默认应答器
7. turn 账本按 turn 终态判定（中止后会退回消息，摘要相同不等于重试）
8. `providerRetryPolicy()` 显式收窄；配额映射 `ACCOUNT_QUOTA`
9. 自检带 `--experimental`，失败时自动降级为无工具路由
10. `listModels()` 读缓存、绝不抛错
11. `engines.dsh: "^0.3.0-rc.1"`；`@deepseek-ai/dsh-llm` 只放 `peerDependencies`
12. `package.json` 的 `files` 必须含 `lib/`

**必须避免**

1. 自己刷新 token 或写 `auth.json`
2. `RATE_LIMIT` 映射配额错误（会重试进饱和窗口）
3. 把工具集/系统提示当成 thread 内可变
4. `turn/start` 打在一个活动 turn 上（会变 steer 且静默吞输入）
5. 用 `thread/sample` 做多轮聊天
6. 用 `thread/inject_items` 的"返回 OK"当作校验通过
7. 在 `dependencies` 里声明 `@deepseek-ai/*`（会加载 bundle 自带副本，版本错位）

---

## 12. 实施计划

| 阶段 | 内容 | 工时 | 出口判据 |
|---|---|---|---|
| **E** | 开工前三项实验 | 1.5 d | 见 §13 |
| **M0** | 零成本自检固化 + 骨架 | 0.5 d | 冒烟跑通、自检带开关、名字规则预校验 |
| **M1** | **v1.0 聊天路由** | 2 d | 见下 |
| **M2** | v1.1 工具路由 | 4–5 d | 见下 |
| **M3** | 历史对账与稳健性 | 3–4 d | 压缩/重试/并发不崩 |
| **M4** | 体验（配额条、视觉、结构化输出） | 2.5 d | — |
| **M5** | 打包（真实 tarball 验证、中英文、图标） | 1 d | — |
| | **合计** | **14.5–16.5 d** | |

> 其中 **E+M0+M1 = 4 天**即可交付一个日常可用的聊天 provider——这是止损点。
> M2 之后的 10.5–12.5 天是工具能力与稳健性的投入，应由 E1/E2 的结论决定是否继续。

### M1 验收（v1.0）

- 选择器出现 **`OpenAI (Codex CLI) · Chat` 一组**（工具组属 v1.1），
  模型数**等于 `model/list` 的 `hidden:false` 集合**（本机实测 **9** 个），不硬编码数量
- 每个模型展开能看到对应思考档位
- 多轮对话有记忆（持久 thread），token 计量非零且与实际相符
- 配额条显示正常，窗口打满时显示"已溢出到 credits"
- 新会话标题由 codex 生成

### M2 验收（v1.1）

- 模型调用 `bash` → 结果进会话日志 → 基于结果作答
- **长工具路径零 exec 让出**（用 `tokenUsage` 下发次数断言：一次 DSH step ≤ 1 次）
- 并行两个工具调用正确收齐、全部返回
- 挂起期间用户中止 → turn 被 interrupt，无残留
- `apply_patch`、`web_search` 等内置名被正确改名而非遮蔽

---

## 13. 实验清单（顺序已按依赖重排）

| # | 实验 | 决定什么 | 成本 | 状态 |
|---|---|---|---|---|
| **E0** | 真实 DSH 工具集 schema 大小 | 每新 thread 的成本（4.2–5.7 点） | 1 turn | ✅ **已完成** |
| **E3** | 缓存 token 是否计入配额窗口（三假设相差 33 倍） | 连聊天路由撑不撑得住 | 需**干净窗口** | ⏳ 等重置 |
| **E4** | 挂起上界补测 600s 一档 | 长工具能否撑住 | 1 turn | ⏳ |
| **E1** | pragma 遵守率（**加强版**：30–60 工具、长系统提示、10+ 轮、含 ≥180s 挂起） | 工具路由能否以暂停—恢复为主路径 | 1 天；**全量在缓存全额计费时烧 4 个窗口 ⇒ 必须在 E3 之后** | ⏳ 设计已完成 |
| **E5** | 工具步 usage 的合成方案 | v1.1 的**阻断项**：没有它整轮计量变 `undefined` | 半天 | ⏳ |
| **E2** | inject 出口可靠性 | 出口要不要保留（E1 达标则降为可选） | 半天 | ⏳ |

**顺序**：E0（已完成）→ E3 → M1a 实现与验收 → E4 → E5 → E1 → E2。

> 原稿把 E1/E2 排在 M0 之前，但两者都需要 M0 的自检产物与真实 turn，顺序是倒的。
> 只有 E3 能独立前置。

---

## 14. 风险登记

| 级别 | 风险 | 应对 | 残余 |
|---|---|---|---|
| **高** | code-mode 是未文档化机制，四种关闭方式全无效 | pragma + 行为冒烟（看 `callId` 前缀 `exec-`）；`engines.dsh` 管不到 codex 版本，需独立版本守卫 | 不可消除 |
| **高** | `codex app-server` 标 `[experimental]`，协议会漂移 | 启动期 schema 哈希自检（**带 `--experimental`**）+ 语义行为冒烟；建议关掉 codex 自动更新 | 中 |
| **高** | 协议 **43%** 未绑定（197 个方法中 113 个已绑定） | 一切以运行时行为为准，不以 TS 绑定为准；注意运行时门控是 `capabilities.experimentalApi`，与 CLI 的 `--experimental` 是两个机制 | 中 |
| 中 | 内置名遮蔽 | 映射层主动拒绝 | 谁覆盖谁未验证 |
| 中 | 历史漂移 | 前缀链摘要 + `thread/revert`；工具集/系统提示变化只能重建 | 丢 cache |
| 中 | 配额 | 展示溢出状态；高消耗操作降档 | 用户使用习惯 |
| 中 | 排期 | M2/M3 已按 2 倍修正 | — |
| 不可消除 | 9.5k/thread 起跳的固定开销 | 摊薄不可归零 | — |
| 不可消除 | 采样参数缺失、reasoning delta 不可用、冷启动延迟 | 文档说明 | — |

---

## 15. 文档索引

| 文档 | 内容 | 权威性 |
|---|---|---|
| **本文** | 0.3.0 之后的方案总览 | **权威** |
| `REVIEW-030-FINAL.md` | 0.3.0 增量终稿：5 处变化、新接口裁决、分歧裁决 | **权威** |
| `REVIEW-FINAL.md` | 0.2.2 基线的三方评审终稿（P0 清单、增删清单） | 已被本文与上条部分覆盖 |
| `DESIGN.md` | 技术细节（协议字段、状态机、映射表） | 细节参考，含已订正处 |
| `PLAN.md` | 早期实现梳理 | 演化记录 |
| `REVIEW-r1-*.md` / `REVIEW-r2-*.md` | 三路独立评审 + 两轮交叉质询全过程 | 证据 |
| `REVIEW-030-*.md` | 0.3.0 四路增量评审 | 证据 |
| `probe/REPORT-*.md` | codex 协议 / 认证 / DSH 契约的实测报告 | 证据 |
| `probe/reference/dsh-llm-mock-adapter.ts` | 官方最简非 HTTP adapter 骨架 | 参考实现 |
| `probe/scripts/*.mjs` | 全部探针脚本（可重跑） | 证据 |

---

## 16. 一句话

**先交无工具的聊天路由（2 天）验证成本与体感；工具路由等 E1/E2 过关再投，
且必须带着 pragma、名字映射层、turn 账本一起上。**
