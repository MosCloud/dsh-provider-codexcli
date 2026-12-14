# 0.3.0 升级增量评审终稿

> 评审对象：DSH `0.2.2-rc.5` → `0.3.0-rc.1` 对本项目结论的影响
> 参与者：GLM-5.4（协议/状态机）、GLM-5.3（破坏面审计）、Kimi-K3.1-Pro（DSH 契约）、MiniMax-M4（工程/新接口）
> 主评审人：lead（独立复核 + 裁决分歧）
> 前置文档：`REVIEW-FINAL.md`（0.2.2-rc.5 基线的三方评审终稿）

---

## 0. 一句话结论

**codex 侧结论 100% 不变；DSH 侧核心 adapter 契约也未变，但有 5 处实质变化会改动设计，其中 1 处直接推翻原设计的系统提示投递方式。**

不需要重新探索方向，需要改 5 处实现 + 采纳 3 个新接口。

---

## 1. 评审过程与分歧

| 轮次 | 参与者 | 形式 |
|---|---|---|
| 增量 R1 | GLM-5.4 / GLM-5.3 / Kimi-K3.1-Pro / MiniMax-M4 | 四路独立，同简报不同视角 |
| 复核 | lead | 独立验证 20+ 条，并用官方升级指南比对 |

**四路结论有一处实质分歧，我裁决如下：**

> **GLM-5.3 判定「零破坏性变更，不需要重新探索」。这个结论是错的——但错在范围，不在方法。**
>
> 它做了一件很有价值的事：从 npm 取回 0.2.2-rc.5 与 0.3.0-rc.1 两个版本的 17 个包，
> 逐文件比对，确认 `adapterStream`、`forAdapter`、`registerAdapter`、
> `registerConfigurableProviders` 四个函数体**两版逐字相同**。这解释了为什么我列的
> 12 条契约全部未变。
>
> 但它只核了**类型面**（`GenerateOptions`/`FinishReason`/`TokenUsage`/`ToolSchema`/
> `ReplayEnvelope`/`LlmAdapter` 成员集），**没有查系统提示投递路径**。
> 而那一处恰恰变了，且官方升级指南明确点名 adapter 需要迁移。
> 因此「零破坏性变更」不成立，「核心类型面零差异」成立。

其余三路（GLM-5.4 / Kimi / MiniMax）各自独立发现了我漏掉的实质变化，彼此不重叠，
说明视角切分有效。

---

## 2. 不变的部分（可放心沿用）

### 2.1 codex 侧：全部结论不变

`codex --version` = **0.177.3，与评审时相同**。因此以下全部继续成立：

- `dynamicTools` 走 `functions.exec` code-mode，`callId` 形如 `exec-<uuid>`
- exec 默认 30 s 让出，让出后模型继续行动
- `mcp__` 前缀保留、名字须 `^[a-zA-Z0-9_-]{1,128}$`、内置名静默遮蔽
- `thread/inject_items`（收任意 JSON）、`thread/revert`、`thread/sample`（不持久化）
- 服务端接受 197 个方法、TS 绑定只声明 113 个
- usage 语义（`inputTokens` 含 cached）、配额溢出到 credits
- 成本：每请求 9.5k ＋ 每新 thread 约 28k（零缓存）

### 2.2 DSH 侧：12 条核心契约复核通过

GLM-5.3 用 npm 双版本差分确认**逐字段零差异**，我另行抽查一致：

| 契约 | 位置 |
|---|---|
| `StreamChunk` 7 变体 | `dsh-llm/src/types.ts:496-508` |
| `TokenUsage` 计数互斥 | `types.ts:177` |
| `LlmAdapter` + 6 个可选方法 | `index.ts:190,284` |
| `registerAdapter` / `registerConfigurableProviders` | 函数体两版逐字相同 |
| `LlmCallConfig` 四轴、无扩展位 | `call-config.ts:22`，`TODO(call-config-shape)` 原样在 |
| `GenerateOptions` 13 字段 | 无新增 |
| `FinishReasonMap` 5 变体 | 无变化 |
| `iterator.return()` 在 finally | `index.ts:1146-1151`（GLM-5.4 R1 P1-3 无需修正） |
| `sessionId` 无条件注入 | `dsh-agent-loop/src/agent.ts:722`（0.2.2 是 :746，纯行号漂移） |
| `normalizeUsage` 校验 | `dsh-token-meter/src/turn-usage.ts:92-113` |
| `patch` 整棵替换 | `cordis-plugin-include/src/patch.ts:168`，行号未动 |
| `mcp__<server>__<rawName>` | `dsh-mcp-client/src/tools.ts:156` |
| pi-ai 协议枚举仍封闭 4 种 | 非 HTTP provider 仍必须自己写 `LlmAdapter` |

**⇒ 「路由即档位」「缓存在前必须减」「非 HTTP 必须自写 adapter」三条核心结论不变。**

---

## 3. 变化的部分（本增量评审的净产出）

### 3.1 系统提示改为章节增量 —— **推翻原设计的投递方式**

**已验证**：

- `SystemPromptMessageSource` 新增 `complete?` / `reset?` / `sections?`
  （`dsh-llm/src/message.ts:54-62`）；`sections` 里每条含 `state: 'active'|'retired'`、
  `order`、`contentIndex`、`noticeIndex`，retired 无 `contentIndex`。
- agent loop **不再理会** adapter 的 `systemPromptUpdate` 声明，无条件写入
  `assembly.systemUpdates()`（`dsh-agent-loop/src/agent.ts:442`）；
  `systemPromptUpdate` 现在只用于请求上下文的记录与相等比较（`:692-703`）。
- 官方升级指南（`v0.2.2-rc.5/system-prompt-integrations`）明确要求
  「更新自定义 transcript、SDK、**适配器**和查看器消费方，以累计章节」。

**影响**：原设计 §6 把「system 消息」整体映射到 `thread/start.baseInstructions`，
并声明 `systemPromptUpdate: 'in-history'` 来控制投递 —— **这套在 0.3.0 失效**。

**修法**（有官方先例）：pi-ai 对不支持中途系统消息的模型就是这么做的
（`dsh-llm-pi-ai/src/context.ts:116-125` 合并前导 system 到初始 prompt；
`:205-206` 后续 system 文本转成 user 角色 `<system-reminder>` 并转义闭合标签）：

```
新建 thread 时：把当前所有活跃章节折叠成初始提示 → baseInstructions
后续增量：     包成 user-role <system-reminder> → 下一次 turn/start 发送
遇到 reset/complete：重建 thread
```

**这同时消掉了原设计的一个成本隐患**：因为 `baseInstructions` 在 codex 侧建 thread 时冻结，
若每章节变化都改 `baseInstructions`，就会频繁重建 thread（每次 28k 未缓存 + 5.9 点）。
改为「初始折叠 + 增量注入」后，只有 `reset`/`complete` 才重建。

### 3.2 `INVALID_TOOL_ARGUMENTS` 进入默认可重试集

**已验证**：`DEFAULT_RETRYABLE_CODES` 从 5 项变 6 项
（`dsh-llm/src/retry-policy.ts:19-26`）：`EMPTY_RESPONSE`、**`INVALID_TOOL_ARGUMENTS`**、
`RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT`。
升级指南明写「请求会重新发送，而不是结束本轮」，并说明
「显式设置了 `retryableCodes` 的 `retryPolicy` 保留其列表」。

**影响**：code-mode 下模型可能给嵌套工具传字符串参数（GLM R1 P2-1(b)），
若 adapter 按惯例抛 `INVALID_TOOL_ARGUMENTS`，DSH 会**重发 5 次**，
而重试路径正是已证明会**静默污染 codex thread** 的那条。

**修法**：`providerRetryPolicy()` 显式给出 `retryableCodes`，在 attempt 去重完成前
**关闭自动重试**（或至少排除该码）。

### 3.3 `ACCOUNT_QUOTA` 是配额错误的正确落点

**已验证**：`ACCOUNT_QUOTA`（`error.ts:19,92`）存在，**不在**默认可重试集；
而 `RATE_LIMIT` **在**默认集里。

⇒ codex 用完额度时映射到 `ACCOUNT_QUOTA`，**绝不映射 `RATE_LIMIT`**，
且不带 `providerRetryAfterMs`（>10 s 时 normal 模式直接放弃）。
这比我之前「别用 RATE_LIMIT」的口头建议精确到具体码。

### 3.4 `totalTokens` 从可选升为硬约束

**已验证**：`turn-usage.ts:99-113` —— 省略 `totalTokens` 时，
**必须同时**给出 `cacheReadTokens` 与 `cacheWriteTokens`，否则 `return undefined`（整条 usage 被丢弃）。
codex 没有 cacheWrite ⇒ **必须提供 `totalTokens`**。

### 3.5 `ImageRequestTarget` 破坏性变更

**已验证**：`imageRequestTarget()` 默认返回 `{width, height, maxImageBytes, imageTargetBytes}`
（`dsh-llm/src/index.ts:222-232`），旧的单个 `maxBytes` 已不存在于此类型
（`maxBytes` 仍在 `LlmImageRequestBudget` 上，是另一个类型）。
升级指南 `v0.2.2-rc.5/pi-image-resize-defaults` 也确认「字节上限在编码后执行」。

⇒ M4 的视觉支持要按 0.3 签名重写。

### 3.6 `apply_patch` 默认开启，撞名从假设变成默认

**已验证**：`dsh-tool-fs/src/apply-patch.ts:21` 有 `apply_patch`；
升级指南 `v0.2.3-alpha.2/apply-patch-default-on` 说明它现在**默认取 `edit` 的值**，
即每个保留 `edit` 的 tool-fs 行都会提供它。另有 `dsh-tool-web/src/search.ts:358` 的
`web_search` 同样命中 codex 内置名。

⇒ 名字映射层的「拒绝内置命名空间成员」不是防御性措施，而是**默认配置下的必需项**。

### 3.7 `listModels()` 进入关键路径且不能抛错

**已验证**：新增 `isModelInCatalog(provider, model)`（`dsh-llm/src/index.ts:741-744`），
内部直接 `await this.listModels(provider)`。界面选择与子 agent 创建都会走它。

⇒ `listModels()` **必须从缓存返回、绝不抛错**；否则模型选择器与子 agent 创建一并失效。

### 3.8 中止后退回消息，账本不能只靠摘要判重试

**已验证**：中止或失败后，已认领的收件箱消息会退回（`dsh-agent-loop/src/agent.ts:400`）。
用户中止后的下一条请求可能**带着相同的用户消息，但不是重试**。

⇒ turn 账本必须看「上一个 turn 的终态」而非「请求摘要是否相同」：
- 失败 → 先 `thread/revert` 再重发
- 因中止而中断 → 保留历史、开新 turn
- 已完成 → 回放结果

### 3.9 其余较小变化

| 变化 | 影响 |
|---|---|
| `purpose` 是开放集，新增第 4 值 `timeline-report`（`dsh-timeline/src/summary.ts:11`，默认未装配） | 分流按请求形状，不按枚举穷举 |
| Models 新增 `adapterNs` 分派（layout / slot key / discovery namespace 均读它） | 影响 v1.1 的 companion UI |
| bundle 行的包解析：`dependencies` 里声明则加载 **bundle 自带副本** | 不能把 `@deepseek-ai/dsh-llm` 放 dependencies，否则版本错位 |
| Node.js 需 24.22.3+ 或 26.13.1+ | 构建目标 |
| Client：React 19、`useTheme`/`responsive`/`document` 标准 props、slot 不收 `className`、`models` Remote namespace | 仅影响 v1.1 companion |
| HMR：本地 link 包改文件后 `set_plugin(enabled:true)` 即重载；`install_bundle` 对已装 spec 返回 `already-installed` 且不重载 | 开发流程改善 |
| `tool-registry-roots` 重命名 | profile patch 引用旧 id 会**静默失效**（我们暂未引用） |

---

## 4. 三个新接口的裁决

| 接口 | 裁决 | 依据 |
|---|---|---|
| **`engines.dsh`** | **采纳（v1.0）** | 自有 range 单独决定兼容性、忽略 peer deps；安装期与启动期都检查，失败为 `incompatible-version` + `requirements`。我们零 dsh 依赖，不声明则任何版本静默加载；建议 `"dsh": "^0.3.0-rc.1"`。**但它管不到 codex 版本**，codex 守卫仍要自己做 |
| **`ctx.cliAccounts`** | **不采纳** | 四路一致。硬阻断：`stdio.stdin='ignore'`（app-server 要双向 NDJSON）、stdout 1 MiB 上限、30 s 超时、`finally` 里 terminate、`cwd: homedir()`。且它**以 `required: true` 向每个会话注入 CLI 路径上下文**，与 DESIGN §13.5「禁止模型直接用 CLI」直接冲突。串行化只覆盖账号操作、不是 per-thread mutex |
| **`settings.models.provider-card`** | **v1.1 采纳** | 槽位本身不解锁原生 Apply（owner props 只有 `provider`/`configured`/`keyConfigured`，无写回回调），但**可自建可提交表单**：draft + revision 自管，写回走 `remote.settings.mutate(ns, ops, expectedRevision)`（`operations.ts:105-111`，与 `CustomProviderCard` 同机制、有乐观锁）。约 150–300 LOC 专用表单 + 1.5–2 d |
| **`@deepseek-ai/dsh-llm-mock`** | **作参考件** | 官方唯一的非 HTTP adapter，56 行，两版逐字节相同。已存入 `probe/reference/`。注意它**不调** `registerConfigurableProviders`（我们要调），且声明精确版本 peer、无 `engines` |
| **`dsh-sdk-protocol` 的 `JsonRpcLineTransport`** | **M0 半天 spike** | 通用行式 JSON-RPC 传输，自带 request 关联、反向请求处理、通知分派，帧规则与 codex app-server 同构。**待验点**：它出站总带 `jsonrpc: '2.0'`（codex 接受），但不清楚入站是否要求该字段——codex 的响应**不带** `jsonrpc`。若接受，可省掉手写编解码 |

---

## 5. 对设计的具体修改

### v1.0（必做，增量约 +0.5 d）

1. **系统提示改为「初始折叠 + 增量注入」**（§3.1），只有 `reset`/`complete` 才重建 thread
2. **`providerRetryPolicy()` 显式收窄**，排除 `INVALID_TOOL_ARGUMENTS`（§3.2）
3. **配额错误映射到 `ACCOUNT_QUOTA`**，不带 `providerRetryAfterMs`（§3.3）
4. **usage 映射必须提供 `totalTokens`**（§3.4）
5. **`listModels()` 读缓存、不抛错**（§3.7）
6. **turn 账本按 turn 终态判定**，不靠摘要（§3.8）
7. **名字映射层拒绝内置名**，`apply_patch`/`web_search` 现在是默认撞名（§3.6）
8. **`package.json` 加 `engines.dsh`**；`@deepseek-ai/dsh-llm` 只能放 `peerDependencies` 或不声明（§3.9）
9. **名字映射层额外预校验**：DSH 侧 `publicToolName` 已净化到 `[A-Za-z0-9_-]`/64 字符
   （`dsh-mcp-client/src/tools.ts:122-160`），所以字符集/长度问题**在 DSH 侧已不可能发生**，
   只剩 `mcp__` 前缀与内置名两件事——GLM R1 P0-2 的面积被高估了

### v1.1（可选，+1.5–2 d）

- `provider-card` companion Client 表单
- M4 视觉按 `ImageRequestTarget` 0.3 签名重写

### 排期

| 阶段 | 原估 | 修订 |
|---|---|---|
| v1.0 聊天路由 | 1.5 d | **2 d** |
| v1.1 工具路由 | 4–5 d | 4–5 d（不变） |
| 历史对账与稳健性 | 3–4 d | 3–4 d |
| 体验 + 打包 | 2.5 d | **2.5 d**（视觉签名改动 +0） |
| 0 自检固化 | 0.5 d | 0.5 d |
| **合计** | 11.5–13.5 d | **12–14.5 d** |

---

## 6. 残留未验

| 项 | 说明 |
|---|---|
| `JsonRpcLineTransport` 入站是否容忍缺 `jsonrpc` | M0 半天 spike |
| 系统章节折叠的实际边界 | 需要看 `PromptAssembly` 产出的真实形状；建议 M0 打一条真会话的 system 消息序列 |
| `provider-card` 端到端 | 本机零第三方 registrant，效果未验证 |
| codex 0.177.3 的 experimental 协议 | `engines.dsh` 管不到，仍需独立版本守卫 + 行为冒烟 |

---

## 7. 官方升级指南（此前遗漏，现已补上）

**位置**：`<dsh安装>/node_modules/@deepseek-ai/dsh/docs/upgrade-guide/`（**不是** app 根目录）。
我最初在 app 根目录找、误判为「缺失」，Kimi 沿用了这个误判，两者均已订正。
GLM-5.4 与 MiniMax 独立找到了正确位置。

从 `0.2.2-rc.5` 升到 `0.3.0-rc.1` 需读 6 段：`v0.2.2-rc.5`、`v0.2.3-alpha.1` 到 `alpha.4`、
`v0.3.0-alpha.1`。语义是「vT 是被离开的版本，不是目标」。
本报告 §3 的条目均有对应指南条目可回溯。
