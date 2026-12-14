# 0.3.0 增量评审 · rev-glm53（破坏面审计）

> 视角：0.2.2-rc.5 → 0.3.0-rc.1 的破坏性变更（breaking changes）审计。
> 方法：直接读 `"/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/"` 下
> `node_modules/@deepseek-ai/*` 的源码，并与 `probe/REPORT-dsh-llm.md`（该报告写于
> **0.2.2-rc.5**，逐字引用了当时的接口与行号）做字段级差分。
> 这份 0.2.2 探针快照是本机唯一可用的"旧版真源"，比记忆可靠。
>
> 版本核实：安装目录 `package.json` = `0.3.0-rc.1`；`codex --version` = `codex-cli 0.177.3`
> （本机实测）。**codex 侧全部结论不受影响，本报告只审 DSH 侧。**

---

## 一、对 §1.1「未变」的复核（逐条）

结论先行：**12 条全部成立，无一被推翻。** 逐条证据：

| # | 基线断言 | 裁决 | 证据（0.3.0-rc.1 实测） |
|---|---|---|---|
| 1 | `StreamChunk` 7 变体原样 | **确认** | `dsh-llm/src/types.ts:496-508`：`block-start`/`text-delta`/`reasoning-delta`/`tool-call-delta`/`block-end`/`usage`/`finish`，与 0.2.2 探针快照逐字段一致。`usage` 必须在 `finish` 前的注释仍在（types.ts:493-494） |
| 2 | `TokenUsage` 计数互斥注释仍在 | **确认** | `dsh-llm/src/types.ts:177-180`："Counts are DISJOINT: `inputTokens` is uncached input only"（基线引 177，实际 177-181，行号漂移） |
| 3 | `LlmAdapter` 形状不变 | **确认** | `dsh-llm/src/index.ts:190-285`：`abstract stream` + `providerInfo`/`providerRetryPolicy`/`imageRequestPricing`/`imageRequestTarget`/`listModels`/`resolveModel`/`prepareCall`，与 0.2.2 探针报告 §1.2 的成员清单完全一致，无增删 |
| 4 | 注册 API 均在 | **确认** | `registerAdapter` index.ts:383、`registerConfigurableProviders` index.ts:477；两者返回的 handle 都带原子 `replace()`（0.2.2 已有，非新增） |
| 5 | `LlmCallConfig` 无私有扩展位 | **确认** | `dsh-llm/src/call-config.ts:15-33`：仍只有 `provider`/`model` + `reasoningEffort`/`temperature`/`maxTokens`/`stop`；`TODO(call-config-shape)` 注释原样在 call-config.ts:22。**"路由即档位"结论成立** |
| 6 | `sessionId` 无条件注入 | **确认** | `dsh-agent-loop/src/agent.ts:722`：`sessionId: this.session.id`，无条件（0.2.2 在 :746，纯行号漂移） |
| 7 | usage 校验逻辑未变 | **确认** | `dsh-token-meter/src/turn-usage.ts:81-124`：`knownPrompt`（:92-97）与 `exactPrompt`（:99-113）判定与 0.2.2 一致；**减缓存的修正仍然必须** |
| 8 | MCP 命名 `mcp__<server>__<rawName>` | **确认** | `dsh-mcp-client/src/tools.ts:156`：`` `mcp__${serverName}__${rawName}` `` |
| 9 | pi-ai 过滤 `deferLoading` | **确认** | `dsh-llm-pi-ai/src/context.ts:105`：`options.tools?.filter(tool => !tool.deferLoading)` |
| 10 | patch 语义整棵替换 | **确认** | `cordis-plugin-include/src/patch.ts:168`：`target[key] = value`（行号与基线完全一致）。`composition-reference.md:10` 明文："config is replaced wholesale, never deep-merged, so restate every field" |
| 11 | pi-ai 协议枚举封闭 4 种 | **确认，需精确表述** | 可配置路由协议确实封闭 4 种：`dsh-llm-pi-ai/src/provider.ts:48-53`（`PROTOCOLS` = openai-completions/openai-responses/anthropic-messages/google-generative-ai）。**但** catalog 兼容门（`catalog.ts:389-399`）覆盖 9 个 `KnownApi`，含 `azure-openai-responses`、`openai-codex-responses`、`bedrock-converse-stream`、`google-vertex`、`mistral-conversations`——这些是 pi-ai **内置 catalog 模型**的协议，不是可配置路由能选的。结论不受影响：pi-ai 仍是 HTTP 库适配器；`openai-codex` 仍是 OAuth-only（`provider.ts:122-127`），`dsh-llm-pi-ai` 全 src **零处** 引用 `~/.codex`/`auth.json`（grep 实测为空）⇒ **不复用 CLI 登录，必须自己写 `LlmAdapter` 未变** |
| 12 | Models 页 curated 只有 deepseek/pi-ai | **确认** | `dsh-client-ui-settings-models/src/client/ProviderEditor.tsx:56-57`：`type EditorLayout = 'deepseek' | 'pi-ai' | 'unknown'`；:506-510 注释明确 unknown namespace 只走 hint |

另复核 REVIEW-FINAL §3 的两条实现级断言：

- **V3（UNSUPPORTED_REASONING_EFFORT 硬抛错）确认**：`dsh-llm/src/index.ts:919-931`，`resolveCallWithInfo` 中不支持即 throw（0.2.2 探针引 :937-953，行号漂移，语义一致）。
- **V1（sessionId 无条件存在）确认**，且补一个细节：辅助调用**也带 sessionId**——`dsh-session-title-llm/src/index.ts:268-270`（`system:` + `sessionId:` + `purpose:'session-title'`）、`dsh-compaction-basic/src/summarizer.ts:134-137`（`tools:` + `sessionId:` + `purpose:'compaction'`）。**sessionId 存在与否不是主循环/辅助的判别式，`purpose` 才是**——与 REVIEW-FINAL §6.1 的形状分流一致，无冲突。

**最强证据**：0.2.2 探针报告 §1.3/§5.2/§5.3 逐字引用的 `GenerateOptions`、`FinishReasonMap`、`TokenUsage`、`ToolSchema`、`ReplayEnvelope`，与 0.3.0-rc.1 的 `types.ts:564-606`/`:163-172`/`:182-196`/`:517-528`/`:474-486` **逐字段比对零差异**（含 `toolHistory`、`offloadImages`、`blocks` 位置对齐规则）。`message.ts`/`assembler.ts` 的 replayState 持久化与 max-tokens 丢块规则也一致（`assembler.ts:135-158`）。

---

## 二、我发现的破坏性变更或遗漏

**主结论：零破坏性变更。** 本设计依赖的全部 8 个 DSH 表面（dsh-llm 导出与类型、agent-loop、token-meter、llm-retry、mcp-client 命名、tool-fs 工具名、打包面、patch 方言）在 0.3.0-rc.1 与 0.2.2-era 设计假设兼容。以下是差分中发现的**非破坏性精化**，其中 3 条值得写回设计：

### 2.1 配额错误码有了精确落点（修正 P0-A 的表述，结论不变）

`dsh-llm/src/error.ts:88-92` 定义了 `QUOTA`（"exhausted account quota or balance"）与 `ACCOUNT_QUOTA`。默认可重试集（`retry-policy.ts` `DEFAULT_RETRYABLE_CODES`）= `EMPTY_RESPONSE`/`INVALID_TOOL_ARGUMENTS`/`RATE_LIMIT`/`SERVER`/`TIMEOUT`/`TRANSPORT`——**`QUOTA` 可作为 retryChoice 但不在默认集，`ACCOUNT_QUOTA` 连 retryChoice 都不是**。

⇒ P0-A "配额类错误不要映射成 RATE_LIMIT" 现在有精确写法：**codex 配额耗尽/credits 溢出 → `ACCOUNT_QUOTA`**（或 `QUOTA`）。另注意 `LlmError` 构造器对 `providerRetryAfterMs` 要求正有限（index.ts:118-121）；且 `dsh-llm-retry/src/index.ts:228-230`：provider 延迟 > `maxDelayMs`（默认 10s）且 normal 模式时**直接放弃重试**——配额错误不要带 retry-after。

### 2.2 `totalTokens` 对本适配器是强制项（P0-B 的隐含约束，现在显式化）

`turn-usage.ts:108-109`：**省略 `totalTokens` 时必须同时上报 `cacheReadTokens` 与 `cacheWriteTokens`**，否则整条 usage 丢弃。codex 只给 `cachedInputTokens`（无 cache write）⇒ 本适配器**每次都必须给出合法 `totalTokens`**。P0-B 已这么写（`totalTokens = codex.totalTokens`），但设计应把"totalTokens 不可省"写成硬约束；且 :103 的 `exactPrompt < knownPrompt` 判定意味着 codex 侧数字若自不一致会静默丢账——turn 末差分对账（P0-B）仍然必要。

### 2.3 `purpose` 是开放集合，0.3.0 出现了第 4 个值（修正 REVIEW-FINAL V2）

V2 说 purpose 三种取值。0.3.0 里 `LlmRequestPurposeMap` 的模块增强有**四个**：`session-title`（dsh-session-title-llm/src/index.ts:10-13）、`compaction`（dsh-compaction-basic/src/types.ts:8-11）、`auto-review`（dsh-experimental-auto-review/src/index.ts:12-15）、**`timeline-report`（dsh-timeline/src/summary.ts:11-14，新）**。实测本机默认组合未装配 dsh-timeline（dsh-web/dsh-base patch 与 desktop profile 均无此行），当前有效值仍是三个，但**实现不得把 purpose 当封闭三值枚举**——形状分流（system 有无、messages 是否全历史投影）是对的判别法，purpose 只做路由提示。这是对 REVIEW-FINAL V2 的小修正，不改变分流设计。

### 2.4 重试状态现在是持久的（强化 P0-D 的必要性）

`dsh-llm-retry/src/index.ts:123-136`：重试计数通过 session projection `llmRetry`（stateVersion 1）持久化，跨重启保留；重试按 `(provider, policyKey)` 计数。另有 `mode: 'always'`（无界重试，retry-policy.ts）。⇒ P0-D 的 turn 账本不仅要防进程内重试污染，还要防**重启后继续的重试**。默认 5 次确认（`DEFAULT_MAX_RETRIES = 5`）。

### 2.5 工具投影语义（确认 P0-E，并带来一个好消息）

`dsh-llm/src/index.ts:1106` 在 adapter 边界调用 `projectToolUpdates`；本适配器不声明 `toolUpdate` 时走 `content.ts:372-378`：**developer 消息被整体剥离，`deferLoading` 标记从 tools 里去掉，收到的是干净的完整当前工具集**。这意味着 (a) P0-E 成立不变——工具集变化对我们只体现在 `thread/start` 一次；(b) 好消息：我们不需要在适配器里处理 `tool-addition`/`tool-removal` 块，输入视图天然干净。P0-C 的"过滤 deferLoading"由 runtime 代劳了一半（但 codex 名字映射/黑名单仍必须自己做）。

### 2.6 其余确认（无变更，仅记录）

- `dsh-tool-fs` 仍有名为 `apply_patch` 的工具（`apply-patch.ts:21`）——与 codex 内置名冲突的 P0-C 前提成立；**另注意 `dsh-tool-web/src/search.ts:358` 有 `name: 'web_search'`**，同样命中 codex 内置名黑名单（REVIEW-FINAL P0-C 已列，这里给出 0.3.0 的精确出处）。
- 循环构建的请求 deep-frozen 且带进程内标记（`call-config.ts:12, 83-95`）——适配器不得改 `options`；`llm/stream` waterfall 可观察到 `isAgentLoopRequest` 标记（可用于调试主循环 vs 辅助调用，免费）。
- `installRuntimeInterception` 仍在（`dsh-app-boot/src/profile-resolution/resolver.ts:858`）——"package.json 不声明 `@deepseek-ai/*` 依赖"的打包策略架构未变。
- `replayState` 跨适配器剥离规则不变（`index.ts:1022-1036` `forAdapter`）：同一 adapter 实例注册的两条路由（codex-cli / codex-cli-chat）互相可见 replayState，设计成立。
- desktop profile 已有用户层 `llm-pi-ai` override（`~/.dsh/profiles/desktop/cordis.patch.yml:23-`，`providers` 根 + opencode-go/huoshan 路由）——与我们的 insert 行无冲突，且实证了"用户层在 bundle 后应用"。
- 本机安装确认**无** `docs/upgrade-guide/`（find 实测为空）——基线 §1.3 如实。本报告改用 0.2.2 探针快照做差分，等价达成了"官方指南比对"的目的。

---

## 三、§1.2 新增接口的真实可用性评估

### 3.1 `engines.dsh` — **真实、建议 v1.0 就采纳**（已验证：`references/dsh-version.md` 全文 + 安装行为语义）

语义（dsh-version.md）：声明后**单独**决定兼容性（忽略 DSH peer deps）；不声明且无任一 peer dep 则任意版本可加载；空/非法值拒绝一切；拒绝码 `incompatible-version` 附 `runtimeVersion`。预发布参与匹配：`^0.3.0-rc.1` 接受 0.3.0-rc.x/0.3.x，拒绝 0.4.0。

对本项目：我们的插件零 `@deepseek-ai/*` 依赖 ⇒ 不声明则**任何版本静默加载**——未来 0.4.0 若改契约，坏法是静默的。加一行 `"engines": { "dsh": "^0.3.0-rc.1" }` 把它变成响亮失败。成本一行。（加载侧 enforcement 源码未读，语义依文档，标 可推断。）

### 3.2 `ctx.cliAccounts` — **真实，但不能承接进程管理/串行化；只值一个 v1.1 的账号展示**（已验证：`dsh-cli-account/src/types.ts` 全文 + dsh-base/cordis.patch.yml:251-253 默认装配）

精确边界（读 `CliAccountRegistration`/`CliOperationControl` 后的判定）：

| 简报期望 | 实际能力 | 裁决 |
|---|---|---|
| codex 进程管理 | `control.run()` 是一次性、有 deadline、stdout 上限 1 MiB 的命令执行（types.ts:63-73）；**不适合长驻双向 NDJSON 的 app-server** | ✗ 不能承接，appserver.js/session.js 留在自己手里 |
| 串行化 | 只有**账号操作**（check/login 类 `perform`）一次一个；`stream()` 的模型调用完全不经此服务 | ✗ 与推理请求无关 |
| 账号展示 | `present()`/`publish()` 在 Plugins 页渲染账号区块（types.ts:163-171），凭据永不入视图 | ✓ 可以做：plan 类型、配额状态、登录态 |
| CLI 路径 | `cli`（CliPathContext）进 runtime context，模型可按绝对路径跑 codex | ✓ 附带价值 |

要拿到账号展示需实现完整 `CliAccountRegistration`（dictionaries/operations/copy/present/authorizationHosts 全套 UI 插件管道）。**裁决：v1.1 可选采纳（展示用），v1.0 不碰。**

### 3.3 `settings.models.provider-card` — **能做出真正可提交的表单了**（已验证：`slot-contract.ts` + `operations.ts:76-118` + `CustomProviderCard.tsx`）

简报问"谁负责写回设置"——**答案：注册槽位的 companion Client 插件自己**，通过 `ctx.remote.settings.mutate(ns, ops, expectedRevision)`（`operations.ts:105-111` `writeSettings` 的实现），正是 `CustomProviderCard.tsx` 的现行机制（其头注释："One `settings.mutate` sets the whole profile at `providers.<route>`"）。带乐观锁（expectedRevision → `settings/conflict`）。

边界不变的部分：槽位**不解锁原生 Apply**——curated 编辑器仍只认 deepseek/pi-ai family（§一 #12），你的表单是槽位里的自绘 UI，不是原生编辑器。新增红利：`registerModelDiscovery`（`dsh-llm/src/index.ts:551`）+ `remote.llm.discoverModels` 让自绘表单可以做"探测模型列表"按钮。

**裁决：升级 REVIEW-FINAL §11.1 的"v1 接受只读+advancedHint"——0.3.0 存在正规可提交表单路径，但要多写一个 Client bundle。v1 立场不必改（advancedHint 够用），v1.1+ 若用户抱怨设置体验，这是官方 sanctioned 的路。**

### 3.4 `dsh-llm-mock` — **仅目录意义**（已验证：packages.md:285 在列；`ls` 实测本机未安装）

官方"Keyless mock model route"是非 HTTP adapter 的正式先例（对评审有用：证明我们的架构模式被官方认可），但本机没有源码可参考。无可执行价值。

### 3.5 HMR — **真实，直接改善 M0-M5 迭代**（已验证：host-plugin.md:77 原文）

本地目录 link 安装的包，文件变化后对该行调 `set_plugin(enabled: true)` 触发 profile 重组即重载，不需重启。`install_bundle` 对已装 spec 返回 `already-installed` 且**不重载**——记住这一点，别用重复安装当刷新。

### 3.6 简报没列的：`dsh-sdk-protocol`（净新发现，可推断/未验证）

`@deepseek-ai/dsh-sdk-protocol`（本机已装）的 `JsonRpcLineTransport`（`src/transport.ts:65`）是通用换行分隔 JSON-RPC 2.0 传输：**帧分派规则与 codex app-server 完全同构**——`id+method`=请求、仅 `id`=响应、仅 `method`=通知、畸形行忽略（transport.ts:1-7 模块注释）。候选替代 appserver.js 的手写 NDJSON 编解码。未验证点：它发出的帧带 `jsonrpc:'2.0'` 成员（codex 自己的响应不带，但已实测接受带该成员的请求；反向响应带不带需冒烟）。**建议 M0 花半天 spike，省掉一整块手写编解码。**

---

## 四、对本项目的净影响

### 不变（占绝对多数）

- DESIGN.md §2 全部 DSH 契约、REVIEW-FINAL §3-§5 全部实测结论与 P0-A~G 全部修复项：**逐条在 0.3.0-rc.1 复核成立**。
- 架构路线（v1.0 聊天路由 → v1.1 工具路由 opt-in）、排期、E1-E3 实验：不受影响。
- codex 侧（0.177.3 未变）：全部结论原样。
- 打包策略（`files` 必含 `lib/`、不声明 `@deepseek-ai/*` 依赖、locale/icon/detail 规范）：0.3.0 的五份 references 与 0.2.2-era 理解一致，无新增强制要求（`engines.dsh` 是**可选**强化）。

### 要改（3 条，均为精化，非返工）

1. **P0-A 配额映射落点**：codex 配额耗尽/credits 溢出 → 错误码 `ACCOUNT_QUOTA`（不可重试），绝不用 `RATE_LIMIT`（默认可重试，会重试进饱和窗口）；不带 `providerRetryAfterMs`。
2. **V2 purpose 表述**：改为"开放集合，当前已知 4 值（session-title/compaction/auto-review/timeline-report），本机默认组合生效 3 值"；分流逻辑继续按请求形状，不按 purpose 枚举。
3. **P0-B 硬约束**：`totalTokens` 不可省略（省略则因无 cacheWriteTokens 整条 usage 被丢）。

### 建议采纳

| 项 | 时机 | 成本 | 收益 |
|---|---|---|---|
| `engines.dsh: ^0.3.0-rc.1` | **v1.0** | 1 行 | 未来版本不兼容变响亮失败 |
| HMR 开发循环 | 即刻（流程） | 0 | M0-M5 每次改动省一次重启 |
| `dsh-sdk-protocol` transport spike | M0 | 0.5d | 可能砍掉手写 NDJSON 编解码 |
| provider-card + `settings.mutate` 表单 | v1.1+ | 1 个 Client bundle | 摆脱 advancedHint 只读体验 |
| `ctx.cliAccounts` 账号展示 | v1.1+（可选） | 全套 UI 注册管道 | Plugins 页显示 codex 账号/配额 |

---

## 五、结论

**此前全部评审结论在 0.3.0-rc.1 上成立，不需要重新探索，也不需要重写任何设计章节。**

主评审人的 §1.1 基线 12/12 复核通过，§1.2 五项新增全部属实。破坏面审计结果：**0.2.2 → 0.3.0 对本项目是零破坏**——这得益于一份写于 0.2.2-rc.5 的探针报告逐字冻结了当时的核心接口，字段级比对零差异，使该判断达到"已验证"强度而非猜测。需要动的只有三处精化（配额错误码、purpose 开放集、totalTokens 硬约束），全部是写文档层面的修正，不动架构。值得拿的新能力按性价比排序：`engines.dsh`（一行）> HMR（流程）> `dsh-sdk-protocol` 编解码复用（半天 spike）> provider-card 表单（v1.1+）> cliAccounts（可选）。

按 REVIEW-FINAL §8 的排期开工，零额外返工。
