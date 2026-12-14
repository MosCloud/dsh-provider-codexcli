# 独立审查 · dsh-llm-architect

> 审查对象：`docs/MASTER.md`（471 行）／ 基线 DSH **0.3.0-rc.1**（`@deepseek-ai/dsh/package.json` 已核）、codex-cli 0.177.3
> 我的视角：DSH LLM 接缝（`@deepseek-ai/dsh-llm`）的实现者视角。只读探查，未装 bundle、未改 profile、未改安装。
> 证据强度标注：`已验证`／`可推断`／`未验证`。

---

## 一、结论

**一句话**：架构判断（进程内原生 `LlmAdapter` → `codex app-server`）在 0.3.0-rc.1 上成立且仍是唯一正确解；但 MASTER 的 **§3.4 的六行表对着官方的 9 条 MUST 漏了 5 条、另 1 条只写了一半**、**§10 的"同一 adapter 实例注册两条路由"会静默串号**、**§11.12 的打包结论缺了"本机一个 `.d.ts` 都没有"**，这三处不修就进 M0 会返工。

**是否签字**：**有条件签字**。三个 P0（见 §五）落地后放行；这三条都不推翻方案，只改局部设计，改动量合计不到 1 天。

> 说明：按简报的"阻断"定义（方案不成立 / 会静默错数据）我**没有**给出阻断级发现——方案能成立。下面两条已接近阻断（S1、S2），因为它们的失败形态是**静默**的。

---

## 二、发现的问题（按严重度）

### 阻断

无。

### 严重

#### S1（§10 / §3.4 replayState 行）两条路由共用一个 adapter 实例 → replayState 交叉污染，工具路由会静默失去工具能力
`已验证`（代码）+ `可推断`（后果）

`dsh-llm/src/index.ts:1022-1036`，`forAdapter()` 的判据是**实例身份**，不是路由身份：

```ts
private forAdapter(options: GenerateOptions, adapter: LlmAdapter): GenerateOptions {
  const messages = options.messages.map((message) => {
    if (message.role !== 'assistant') return message
    const source = message.source
    if (source.replayState === undefined) return message
    if (this.adapters.get(source.provider)?.adapter === adapter) return message   // ← 实例相等即保留
    return freezeMessage({ ...message, source: { kind: 'model', provider: source.provider, model: source.model } })
  })
```

官方文档把这条写成了契约（`dsh/docs/subsystems/llm-streaming.md:312`）：
> "`LlmRuntime` passes the state only when the historical provider and target provider are currently registered to **the exact same adapter instance**."

于是：v1.0 在 `codex-cli-chat`（无 `dynamicTools`）下沉淀的 `{threadId}`，用户切到 `codex-cli`（工具路由）后**会被原样交给同一个实例**。而 MASTER §5.4 自己已经证明工具集在 thread 级不可变（`ThreadResumeParams` 无重声明字段）——结果是 adapter 拿着一个**没有工具的 thread** 去续跑：模型不会发 `item/tool/call`，会直接写答案，**表现成"模型不肯用工具"，没有任何报错**。

**改法（一行）**：两条路由注册**两个 adapter 实例**。同一 class，`new CodexAdapter({route:'chat'})` / `new CodexAdapter({route:'tools'})`：

```ts
ctx.effect(() => ctx.llm.registerAdapter(['codex-cli-chat'], new CodexAdapter({ tools: false })), 'codex chat route')
ctx.effect(() => ctx.llm.registerAdapter(['codex-cli'],      new CodexAdapter({ tools: true  })), 'codex tools route')
```

另外：`LLM_FAILURE_CODES` 里已有 `INVALID_REPLAY_STATE`（`src/error.ts:44`），说明"replay 不可用"是**有专门码**的正规路径；adapter 收到不属于本路由/本代的 `threadId` 时应丢弃并降级为全量重放（文档原文："degrades that one message to provider-neutral conversion with a diagnostic"）。

#### S2（§3.4）六行表对着官方 9 条 MUST，漏 5 条、半条 1 条、正当例外 1 条；其中 2 条决定"长会话会不会挂"和"会不会静默空答"
`已验证`（文档 + 代码）

官方 `dsh/docs/subsystems/llm-streaming.md:298-312` 明确列出 **Every adapter MUST obey these** 共 9 条。逐条对 MASTER §3.4 的六行：

| # | 官方 MUST | MASTER §3.4 | 影响 |
|---|---|---|---|
| 1 | `usage` 在 `finish` 前，其后不再有 chunk | 有（§3.2 注释） | — |
| 2 | tool-call `arguments` 全程原始 JSON 字符串 | 有（§3.2） | — |
| 3 | **两条合法错误路径 + 一个 `LlmFailure`**：可从 `stream()` 抛，也可 `finish{kind:'error'|'aborted'}` | **缺** | 决定 §5.3 的"超时明确报错"该走哪条路 |
| 4 | **一次 adapter 调用 = 一次 provider 尝试；adapter 内部禁用库级重试** | **缺** | 与 codex 内部重试冲突（见 N1） |
| 5 | **传输层必须有 `streamIdleTimeoutMs`（默认 5min）看门狗**，自身到期→`TIMEOUT`，调用方取消→`ABORTED` | **缺** | 与 pragma 挂起 45–605s 直接冲突（见 S4） |
| 6 | **上下文溢出必须归一到 `CONTEXT_WINDOW_EXCEEDED`**，消费者按 code 路由、不看文案 | **缺** | 没有它 → 长会话不触发压缩，直接整轮失败 |
| 7 | **空补全 = 可重试错误 `EMPTY_RESPONSE`，不是静默成功** | **缺** | 静默空答 |
| 8 | 每个 provider HTTP 请求带 `attributionHeaders()` | 缺（本方案无自建 HTTP，**属正当例外**，但应写明） | 审计会问 |
| 9 | **replayState 由 adapter 校验**，不可用时降级 + 诊断 | 半有（只说"自由字段"） | S1 的根 |

第 6、7 条不是"锦上添花"：DSH 的压缩链（`dsh-compaction-basic`）与 `replay`（`dsh-llm-retry`）都靠 failure code 决策，MASTER §7.2 自己把"每次历史压缩 ≈ 29 点"算进成本模型——**压缩要能触发，前提就是溢出被归一到那个 code**。
第 5 条对应代码：`dsh-llm-deepseek/src/types.ts:68`、`dsh-llm-pi-ai/src/config.ts:51`（`DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000`）。

#### S3（§5.5）`systemPromptUpdate` 的机制写错了：loop 确实不投影，但这个字段没失效，且正被官方 adapter 自己消费
`已验证`

MASTER §5.5 原文："0.3.0 起系统提示是章节增量…agent loop **不再理会** adapter 的 `systemPromptUpdate` 声明。"

三处事实：
1. **字段仍在，仍被校验**：`dsh-llm/src/index.ts:804-805` 仍只接受 `'in-history'`，非法值抛 `INVALID_MODEL_INFO`；`:992` 仍把它放进 `PreparedLlmCall.systemPromptUpdate`。
2. **loop 确实不拿它做投递决策**，但**会记进会话**：`dsh-agent-loop/src/agent.ts:692-703` 把它写进 `RequestContext`（`request/context` 事件），并参与"上下文变了"的判定。
3. **它在 adapter 内部被消费**：`dsh-llm-deepseek/src/serialize.ts:65`（`const inHistory = model?.systemPromptUpdate === 'in-history'` 决定后续 system 消息是就地插入还是折叠）、`dsh-llm-pi-ai/src/adapter.ts:504,512`（传给 `toPiContext(..., updates.systemPromptUpdate === 'in-history', ...)`）。

准确表述应为：
> **没有任何运行时投影**：`content.ts` 只投影文件/图片/工具变更，**不碰 system 消息**（`projectToolUpdates` 是唯一与"声明"相关的投影）。多条 `system` 消息会原样交给 adapter，"怎么折叠/用什么分隔"**由 adapter 自己决定**（`upgrade-guide/v0.2.2-rc.5/system-prompt-integrations/guide.md`："Adapters choose separators when formatting requests"）。`systemPromptUpdate` 是 adapter 对**自己**的声明，不是给 loop 的开关。

对方案的影响：结论（折叠 + 增量注入）**仍然正确**；但如果不改这两句，实现者会以为"声明可删"或"声明会让 loop 帮忙"，两种误解都会踩空。

#### S4（§5.3 / §3.4）缺"空闲看门狗 vs 挂起窗口"的对齐，挂起期间会被自己的超时打死
`可推断`（契约已验证，冲突强度未实测）

官方 MUST #5 要求传输层有 `streamIdleTimeoutMs`（5min 默认），且"看门狗只在 iterator `next()` 未回来时武装"。本方案的**主路径**恰恰是"扣住 `item/tool/call` 应答，等 DSH 执行完再续"——期间 NDJSON 上**可能一个字节都没有**（§5.2 实测挂起 45s/75s，另一实验 605s 仍存活）。

两种坏结局：
- 照抄 5min → 605s 级挂起会被判 `TIMEOUT`，而模型其实在等 DSH；
- 干脆不设 → 真挂死时永久挂住，与 §5.3 的"挂起过久 → interrupt"没有接上。

**改法**：`streamIdleTimeoutMs` 设为 ≥ pragma 窗口（例如 `yield_time_ms` 的 1.5 倍），并明确一句话：**挂起期不算 idle**（要么在扣住应答时暂停看门狗，要么让 `thread/tokenUsage/updated` 之类的通知 pulse 它——`dsh-llm-deepseek` 的 `watchdog.pulse()` 就是这个模式）。同时写清 `TIMEOUT`（自身到期）与 `ABORTED`（`options.signal` 已中止）的优先级：**调用方取消永远赢**。

#### S5（§11.12 / §12 M0-M1）安装里**零个 `.d.ts`**：TS 实现无法对着安装副本类型检查，0.5 天的 M0 不成立
`已验证`（实测）

```
$ find "<root>/node_modules/@deepseek-ai" -name "*.d.ts" | wc -l
0
```

而 `dsh-llm/package.json` 的 `files` 明确列了 `lib/types/**/*.d.ts`，`types` 字段也指向 `lib/types/index.d.ts`——**在桌面版安装里是死指针**（同样的问题 0.2.2 时存在于 `@earendil-works/pi-ai`）。`lib/types/` 只剩 `.js`。

后果：`import { LlmAdapter } from '@deepseek-ai/dsh-llm'` 在 TS 下**类型解析失败**，`peerDependencies` 声明了也没用（peer 是运行时版本要求，不提供类型）。这不是"建议加强测试"级别的细节，它直接决定 M0 的第一个 commit 能不能编译。

三条可选路（按推荐序）：
1. **JS + JSDoc**——零类型基建；本机现成的两个先例都是纯 `lib/*.js`（`dsh-provider-show`、`dsh-image-gen`），说明这条路在社区侧是常态；
2. 从 npm 拉同版本发布包取 `.d.ts`，vendored 进 `types/`，`tsconfig` 里 `paths` 映射到它；
3. `paths` 指向安装里的 `src/*.ts`（`exports` 有 `"./src/*": "./src/*"`，且 `files` 含 `src`），配 `allowImportingTsExtensions` + `rewriteRelativeImportExtensions`——**能编译，但运行时会去 import `.ts`**，需确认 Node 类型剥离在 Electron 运行时可用（`未验证`）。

### 一般 / 建议

| # | 问题 | 证据 | 严重度 |
|---|---|---|---|
| N1 | **重试叠乘**：DSH 默认 5 次重试（`retry-policy.ts:16,20`：`maxRetries 5 / 500ms / 10s`）与 codex 内部重试（0.177.3 实测在 `error` 通知里报 `"Reconnecting... 1/5"`、`willRetry:true`）相乘，最坏 25 次上游请求；MASTER §7.4 只谈了"重试污染 thread"，没谈放大 | `已验证`（两处） | 一般 |
| N2 | **§3.1 的"官方先例"在本机不存在**：`@deepseek-ai/dsh-llm-mock` 未随 0.3.0 安装（`ls` 无此目录；`dsh-base/package.json` 只依赖 `dsh-llm-retry`），`probe/reference/dsh-llm-mock-adapter.ts` 是 12:10 生成的**重建物**，不是安装源码（`未验证`）。另外 0.2.2 时代我核过的第三方先例 `dsh-connect-workbuddy` 已从 profile 卸载；0.3.0 现有 profile 里**没有任何插件注册 LLM 路由**（`dsh-image-gen` 只是把 `LlmRuntime` 源码**内联**进了 bundle，从没调用 `ctx.llm`） | `已验证` | 一般（但影响"先例可信度"的论证强度） |
| N3 | §3.4 "`listModels()` 绝不抛错"方向对，可补路径：`isModelInCatalog`（`dsh-llm/src/index.ts:741`）文档明写 `@throws the provider's catalog failure, unchanged`，且它被 `dsh-api-session-controller/src/catalog.ts:13`（界面可用性）与 `dsh-tool-subagent/src/index.ts:586`（子 agent 创建）调用 | `已验证` | 建议 |
| N4 | **目录页是 N+1，且并发**：`dsh-api-settings-controller/src/models.ts:23-27` 先 `listModels()`，再对**每个模型** `Promise.all` 调 `resolveModelInfo()`。所以"读缓存"要求不止 `listModels`，`resolveModel` 同样必须纯缓存；否则一次开设置页会**并发拉起 N 个 codex 子进程**（需单飞/记忆化） | `已验证` | 一般 |
| N5 | §9 把"视觉输入"列为"能做到"，但没说**必须在 `resolveModel()` 里正声明 `inputModalities:['text','image']`**：`dsh-api-session-controller/src/commands.ts:379` 只在**显式排除** image 时拒图；`dsh-cua/src/index.ts:194` 与 `dsh-acp/src/content.ts:76` 则要求**包含** image 才给图 | `已验证` | 一般 |
| N6 | §3.2 "usage 必须在 finish 之前"是**文档约定，不是运行时校验**（`BlockAssembler.push` 接受任意位置；`turn-usage.ts:77` 用"最后一个 usage chunk"）。别把它当断言写进自检 | `已验证` | 建议 |
| N7 | §11.11 若把 peer 写成精确版 `"0.3.0-rc.1"`，**0.3.0 正式版一发布就会被判不兼容并拒绝加载**（`evaluatePluginCompatibility` 用 `semver.satisfies`，且 `engines.dsh` 存在时"独自裁决、忽略 peers"）。用 `^0.3.0-rc.1` | `已验证` | 一般 |
| N8 | §12 M1 验收"各 10–12 个模型"与实测不符（0.177.3 下 `model/list` 返回 13 条、`hidden:false` **9** 条），而且档位/模型是**服务端按账户**下发的，把它写成验收判据等于让验收依赖第三方 | `已验证`（0.177.3 实测） | 一般 |
| N9 | `call-config.ts:22-23` 留着 `TODO(call-config-shape): … where provider-specific request options belong` ——DSH 自己认为"档位/采样参数该放哪"未定。§3.4 的"只能编码进路由或模型 id"是**当前**事实，不是永久契约；模型 id 的档位编码要留可迁移余量 | `已验证` | 建议 |

---

## 三、MASTER.md 写错或写过头的地方（节号 + 应该怎么改）

| 节 | 原文（缩写） | 判定 | 应改为 | 强度 |
|---|---|---|---|---|
| §3.1 | "`dsh-llm` 内部没有任何 HTTP 假设——这是根本原因。官方先例：`dsh-llm-mock`（56 行）" | **成立，但先例不可核** | 断言保留（`index.ts:284` docblock 原文 "The only required method"，`:196-283` 全是默认实现）。先例改成"官方文档声明的契约 + `dsh-llm-mock` 的公开包行为（本机未安装，未亲验）"，并补一句 0.3.0 的**两处变动**：`imageRequestTarget` 返回结构由 `{width,height,maxBytes}` 改为 `{width,height,maxImageBytes,imageTargetBytes}`；新增 `isModelInCatalog` | 已验证 |
| §3.4 | 六行契约表 | **不完整** | 换成官方 9 条 MUST + 本方案附加 3 条（N4 缓存单飞、N5 模态声明、attribution 例外说明），见 S2 表格 | 已验证 |
| §3.4 `replayState` 行 | "adapter 私有自由字段…可按 {threadId,turnId} 沉淀" | **缺关键约束** | 补："仅当历史路由与目标路由注册在**同一实例**时才可见（`forAdapter`，`index.ts:1022`）；不可用时必须用 `INVALID_REPLAY_STATE` 降级并重建，不得硬用" | 已验证 |
| §3.4 `LlmCallConfig` 行 | "无 provider 私有扩展位 ⇒ 档位只能编码进路由或模型 id" | 对，但**可加时间戳** | 保留并注明 `call-config.ts:22` 的 TODO：这是当前形状，DSH 自己留了改口 | 已验证 |
| §3.2 | "`usage` …必须在 `finish` 之前" | **过强** | "文档约定；assembler 不校验位置，取最后一个 usage chunk" | 已验证 |
| §5.5 | "agent loop 不再理会 adapter 的 `systemPromptUpdate` 声明" | **机制写错** | 见 S3 的准确表述：无运行时投影 → 多条 system 原样给 adapter，分隔由 adapter 定；字段仍被校验并记入 `request/context`，官方 adapter 仍在消费 | 已验证 |
| §10 | "同一 adapter 实例注册两条路由" | **会静默串号** | 拆两个实例，见 S1 | 已验证 |
| §11.7 | "在 `dependencies` 里声明 `@deepseek-ai/*`（会加载 bundle 自带副本，版本错位）" | **成立，且比原文更严重** | 补两条实证：① profile 里**至今躺着 5 个 0.2.2-rc.5 的 `@deepseek-ai/*` 副本**（`dsh-brand`/`dsh-sdk-protocol`/`dsh-subagent-claude-code`/`dsh-subagent-codex`/`dsh-tool-subagent`，而运行时已是 0.3.0-rc.1）——因为 profile 的 `package.json` 把两个**官方包**写进了 `dependencies`；② 本地开发走 symlink 安装时，`routeLinked` 只有在**导入方目录把该名写进 `peerDependencies`** 时才路由到安装副本（`dsh-app-boot/lib/index.js:8620` 的 `readPeerNames`）⇒ **本地联调阶段 peer 声明是机制、不是礼仪** | 已验证 |
| §11.11 | "`engines.dsh: "^0.3.0-rc.1"`；`@deepseek-ai/dsh-llm` 只放 `peerDependencies`" | 对，**但 peer 的版本写法有坑** | 保留 `engines.dsh`（它"独自裁决"，见 `plugin-compatibility.ts:57-61`）；peer 用 `^0.3.0-rc.1`，**禁止精确 pin** | 已验证 |
| §11.12 | "`package.json` 的 `files` 必须含 `lib/`" | 对但**答错了题** | 真正的坑是"没有类型可对"（S5）。`files` 含 `lib/` 只是打包完整性 | 已验证 |
| §12 M1 | "各 10–12 个模型" | **判据错** | 改成"≥1 且等于 `model/list` 中 `hidden:false` 的集合"，见 N8 | 已验证 |

---

## 四、计划可行性（工时/顺序/验收判据）

**工时**（只评与我相关的 E/M0/M1/M3 边缘）：

- **M0 0.5 d → 建议 1 d**。多出的半天不是代码，是 S5 的类型策略决策 + 一次"插件能否解析到安装副本"的实证（本地 symlink 安装 + `peerDependencies` 的组合必须先跑通，否则后面全在流沙上）。
- **M1 2 d 可行**，前提是 M0 已定 JS/JSDoc 或 vendored 类型。JS 路线下 M1 的真实工作量在协议状态机（你已测过），接缝侧只有 `providerInfo/listModels/resolveModel/prepareCall/stream` 五个方法与一次 usage 映射，**接缝不是瓶颈**。
- **M2/M3 我不评**（协议与账本属其他视角），但 **M3"历史对账"与 §7.2 成本模型强耦合**：DSH 每次压缩都会重写 `request/header` 与消息集合（`agent.ts:706-725` 用 `boundaryMessages` + `deriveMessages()` 重新构造），持久 thread 的前缀必然失配 → 只能重建 thread（≈5.9 点）。所以"压缩≈29 点"里应显式包含"重建 thread 的 5.9 点"，否则成本模型偏低约 20%。

**顺序**：E1/E2 → M2 的判断是对的（pragma 遵守率决定暂停—恢复能不能当主路径）。补一条：**E0（类型/解析可行性）应插在 M0 之前，半天**，与 E1–E3 并列——它失败的概率不低，且失败方式会让 M0/M1 的估算整体翻倍。

**最可能卡住的一步**：不是 pragma，而是 **thread 生命周期 × DSH 历史重写（压缩/重试/回退）的一致性**。理由：DSH 侧"请求必须是会话日志的纯函数"（`llm-streaming.md` 与 `markAgentLoopRequest`），而 codex 侧"工具集与 baseInstructions 在 thread 内不可变"（§5.4 已证）。两者交叉处只有一个安全解：**thread 只是一个缓存，任何前缀不一致都必须整条重建**。这条如果不写成硬不变量，会以"偶发丢上下文/偶发重复计费"的形式出现。

**验收判据补三条**（都可断言，不需要新工具）：
1. usage 四元组自洽：`inputTokens + cacheRead + cacheWrite + outputTokens` 与 `totalTokens` 一致；且 **`totalTokens` 缺省时必须同时给 cacheRead 与 cacheWrite**，否则 `normalizeUsage` 整条丢弃——`dsh-token-meter/src/turn-usage.ts:100-112`，关键在 `:109` 的 `if (cacheReadTokens === undefined || cacheWriteTokens === undefined) return undefined`（`已验证`。这条正是 §3.3 的机制，我复核为**完全正确**，只需把"硬性给 totalTokens"改写成"或者给 totalTokens、或者两个 cache 字段都给"）；
2. 溢出：构造一次超窗请求，断言 finish code 为 `CONTEXT_WINDOW_EXCEEDED` 且压缩链被触发；
3. 空补全：构造一次零内容 `stop`，断言 `EMPTY_RESPONSE` 而不是落一条空 assistant 消息。

---

## 五、如果只能改三处

1. **§10：两条路由拆两个 adapter 实例**（S1）。一行代码，消灭一个静默故障；同时把"replayState 只在同实例可见 + 不可用则 `INVALID_REPLAY_STATE` 降级"写进 §3.4，作为硬不变量。
2. **§3.4：把六行表换成官方 9 条 MUST（`llm-streaming.md:298-312`）+ 3 条本方案附加**（S2/N4/N5）。尤其补 `CONTEXT_WINDOW_EXCEEDED`、`EMPTY_RESPONSE`、两条错误路径、idle 看门狗四条——它们各自对应一个"用户能看见、日志不报错"的故障。
3. **§11.12 + §12 M0：先解决类型来源，把 M0 改 1 天**（S5）。本机 `*.d.ts` 数量为 0 是实测事实，不是配置问题；JS+JSDoc 是成本最低的解，决定要在写第一行代码前做出。

---

### 附：本次核对过的 0.3.0 关键坐标（供后续复用）

| 主题 | 坐标 |
|---|---|
| 唯一必需方法 / 默认实现 | `dsh-llm/src/index.ts:284`（docblock "The only required method"）、`:196-283` |
| replay 隔离 | `dsh-llm/src/index.ts:1022-1036`；`docs/subsystems/llm-streaming.md:312` |
| prepared call 一次性 | `dsh-llm/src/index.ts:166-173`；loop 每次重试重取（`dsh-agent-loop/src/agent.ts:432,626,543`） |
| 工具声明投影 | `dsh-llm/src/content.ts:366-437`（`toolUpdate===undefined` ⇒ 剥 developer 消息、`deferLoading` 拍平） |
| 系统提示章节 | `dsh-llm/src/message.ts:54-62`；`upgrade-guide/v0.2.2-rc.5/system-prompt-integrations/guide.md` |
| usage 归一化 | `dsh-token-meter/src/turn-usage.ts:81-125` |
| 重试默认值 | `dsh-llm/src/retry-policy.ts:16-21`（5 / 500ms / 10s / jitter 0.1）、`:22-28`（默认可重试码） |
| 失败码表 | `dsh-llm/src/error.ts:16-60` |
| 目录页 N+1 | `dsh-api-settings-controller/src/models.ts:23-27` |
| 解析注入 | `dsh-app-boot/lib/index.js:8463`（Router）、`:8620`（linked+peer）、`:8806`（install interception）、`:9177`（linked roots）；`app/lib/main.js:17788`（`--expose-internals`） |
| 兼容性预检 | `dsh-app-boot/src/plugin-compatibility.ts:55-90` |
| 活体反例（副本错位） | `~/.dsh/profiles/desktop/node_modules/@deepseek-ai/*` 五个 0.2.2-rc.5 目录 |
