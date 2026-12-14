# 验收 Oracle · dsh-provider-codexcli

> 目标：M1a 只做 happy path，M1b 做回归与故障矩阵，M2 做工具路由。
> 原则：**用独立抓包证明行为，不用“看起来正常”代替证据。**
> 本文是执行规范，不是实验结果。耗时是工时上限，不是已耗时。

## 0. 统一取证与发布规则

### 0.1 证据层级

- **A｜硬门槛**：NDJSON、DSH Session event、RPC 返回值可以精确断言；任一失败即停止发布。
- **B｜UI 观测**：模型选择器、标题、配额文案需在真实新会话里看到；若只有 Host 日志，没有 UI 证据，标“UI 未验证”，不得写“界面正常”。
- **C｜实时配额状态**：真实 `ordinaryUsageAllowed:false` 只能在当前账户状态中观察，禁止为了验收烧穿窗口。若取不到该状态，只做状态机夹具测试，并把“真实溢出分类”列为未验证。
- **D｜模型自由文本**：只断言唯一标记、结构化字段和调用关系，不断言整段自然语言措辞。

### 0.2 通用 NDJSON 工具片段

以下片段可直接放进 `probe/scripts/` 的验收脚本；不依赖第三方包。

```js
import fs from 'node:fs'
import assert from 'node:assert/strict'

export const readNdjson = path => fs.readFileSync(path, 'utf8')
  .split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))

export const last = (xs, pred) => xs.findLast(pred)
export const lastMethod = (xs, method) => last(xs, x => x.method === method)

export const lastUsage = xs => {
  const notification = lastMethod(xs, 'thread/tokenUsage/updated')
  assert.ok(notification, 'missing thread/tokenUsage/updated')
  return notification.params.tokenUsage.last
}

export const totalUsage = xs => {
  const notification = lastMethod(xs, 'thread/tokenUsage/updated')
  assert.ok(notification, 'missing cumulative tokenUsage.total')
  return notification.params.tokenUsage.total
}

export const lastDshUsage = chunks => {
  const usage = last(chunks, x => x.type === 'usage')
  assert.ok(usage, 'missing DSH usage chunk before finish')
  return usage.usage
}

export const countNewModelCalls = (xs, fromMs, toMs) => xs.filter(x =>
  x.method === 'rawResponse/completed' && x.__tMs >= fromMs && x.__tMs < toMs).length

export const unique = label => `${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
```

### 0.3 DSH usage 聚合断言

```js
import { pathToFileURL } from 'node:url'
const { deriveTurnTokenUsage } = await import(pathToFileURL(
  '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-token-meter/src/turn-usage.ts',
).href)

const dshTurn = deriveTurnTokenUsage(sessionEvents)
assert.notEqual(dshTurn, undefined, 'DSH turn usage became undefined')

const finalTotal = totalUsage(allNotifications)
const codexDelta = {
  inputTokens: finalTotal.inputTokens - baselineUsage.inputTokens,
  cachedInputTokens: finalTotal.cachedInputTokens - baselineUsage.cachedInputTokens,
  cacheWriteInputTokens: finalTotal.cacheWriteInputTokens - baselineUsage.cacheWriteInputTokens,
  outputTokens: finalTotal.outputTokens - baselineUsage.outputTokens,
  totalTokens: finalTotal.totalTokens - baselineUsage.totalTokens,
}

assert.equal(dshTurn.totalTokens, codexDelta.totalTokens)
assert.equal(
  dshTurn.uncachedInputTokens + (dshTurn.cacheReadTokens ?? 0)
    + (dshTurn.cacheWriteTokens ?? 0) + dshTurn.outputTokens,
  codexDelta.totalTokens,
  'DSH aggregate differs from codex delta; possible double count or missing usage',
)
```

`baselineUsage` 是本轮第一个 `turn/start` 前最近一次 `tokenUsage.total`。若本轮从空 thread 开始，基线为全 0。

## 1. M1a · happy path（2 天）

### A1. 单聊天路由、catalog 与 effort

**判据**

1. 选择器只有 `codex-cli-chat` 一个组，没有 `codex-cli` 工具组。
2. 该组模型 id 与 `model/list` 的 `hidden === false` 集合完全相同；不得硬编码 10–12 个。
3. 每个模型的 `reasoning.efforts` 与 codex `supportedReasoningEfforts[].reasoningEffort` 完全相同，`defaultEffort` 与 `defaultReasoningEffort` 相同。
4. 对 `codex-cli-chat` 发一次真实请求，证明不是只有目录没有可用 route。

**观测与断言**

```js
const visible = modelList.data.filter(m => m.hidden === false)
const expectedIds = visible.map(m => m.model ?? m.id).sort()
const chatIds = catalog.groups.find(g => g.id === 'codex-cli-chat')?.models.map(m => m.id).sort() ?? []
assert.deepEqual(chatIds, expectedIds)
assert.equal(catalog.groups.filter(g => g.id === 'codex-cli').length, 0)

for (const m of visible) {
  const resolved = await ctx.llm.resolveModelInfo('codex-cli-chat', m.model ?? m.id)
  assert.deepEqual(
    resolved.reasoning.efforts.map(e => e.id),
    m.supportedReasoningEfforts.map(e => e.reasoningEffort),
  )
  assert.equal(resolved.reasoning.defaultEffort, m.defaultReasoningEffort)
}
assert.equal(catalog.failures.some(f => f.id === 'codex-cli-chat'), false)
```

**失败表现**：出现工具组、模型被填充、defaultEffort 被改写、真实请求 `NO_ADAPTER` 或 catalog failure 被吞掉，均为 A 级失败。

### A2. 多轮记忆确实来自持久 thread

**测试标记**：`EARLY-OMEGA-7Q2` 与 `LATE-SIGMA-4X8`（实际运行用 `unique()` 生成）。

**步骤**

1. 第一轮用户输入：`Remember codeword EARLY-OMEGA-7Q2. Reply only OK.`
2. 第二轮只发新增文本：`Which codeword did I ask you to remember? Reply with that codeword only.`
3. 第二轮回复必须与标记完全相同。
4. `thread/turns/list` 在同一 `threadId` 下有两条已结束 turn；没有 ephemeral 新建 thread。
5. 第二轮 `cachedInputTokens > 0`，证明同 thread 前缀复用。

**失败表现**：回答 `OK` 或“没有记忆”不算通过；新建 thread、历史重发整段、第二轮无缓存都判失败。

```js
const threadId = startedThread.id
const secondText = completedTurns.at(-1).params.turn.items.at(-1)?.text ?? ''
assert.equal(secondText.trim(), 'EARLY-OMEGA-7Q2')

const turns = (await rpc('thread/turns/list', { threadId, limit: 10 })).data
assert.equal(turns.length, 2)
assert.ok(turns.every(t => t.status === 'completed'))
assert.equal(secondUsage.cachedInputTokens > 0, true)
```

若使用流式增量事件，最终文本可由 `item/agentMessage/delta` 拼接，不依赖 `turn.items` 是否完整加载。

### A3. usage 不做双算

**判据**

对每次 `thread/tokenUsage/updated.last` 与 adapter 发出的 usage：

```js
const c = lastUsage(appNotifications)
const d = lastDshUsage(adapterChunks)

assert.equal(d.inputTokens, c.inputTokens - c.cachedInputTokens)
assert.equal(d.cacheReadTokens, c.cachedInputTokens)
assert.equal(d.cacheWriteTokens, c.cacheWriteInputTokens)
assert.equal(d.outputTokens, c.outputTokens)
assert.equal(d.totalTokens, c.totalTokens)
assert.equal(d.inputTokens + d.cacheReadTokens + d.cacheWriteTokens, c.inputTokens)
```

另外执行 §0.3 的 `deriveTurnTokenUsage`，必须非 `undefined`，且聚合总量等于 codex delta。特别覆盖 `cachedInputTokens > 0` 的第二轮，第一轮 `cachedInputTokens=0` 不足以发现双算。

**失败表现**：`inputTokens` 等于 codex 原值、cached 再加一次、`totalTokens` 对不上、聚合 usage 为 `undefined`，均为 A 级失败。

### A4. 标题确实由目标 route 生成

**前置**：显式把标题 route/default 设为 `codex-cli-chat`，不要沿用当前 profile 的 `huoshan/deepseek-v4.1-flash`。

**判据**

- `session/title-llm-request.data.route.provider === 'codex-cli-chat'`。
- `titleProvider` 非空，标题文本非空，且标题请求 `purpose === 'session-title'`。
- 标题 route 的 model 与 `agentDefaultModel.model` 一致。

```js
const observed = await ctx.sessionQuery.observeSession(sessionId)
const e = observed.events.find(e => e.type === 'session/title-llm-request')
assert.ok(e, 'missing session/title-llm-request')
assert.equal(e.data.route.provider, 'codex-cli-chat')
assert.equal(e.data.route.model, defaultModel)
assert.ok(e.data.titleProvider.length > 0)
assert.ok(newTitle.trim().length > 0)
```

**失败表现**：标题实际由 huoshan 产生、只有静态 fallback、只有 `session/title` 改名事件而没有 LLM 请求事件，均为失败。

### A5. 配额分类不用 credits 余额下降冒充溢出

**正确规则**

优先级固定：

1. `activeLimit === 'premium'` 或明确 `serviceTier === 'priority'`：记为 **premium/fast 消耗**，不是普通溢出。
2. `activeLimit === 'codex'` 且 `ordinaryUsageAllowed === false`：记为 **普通窗口溢出**。
3. 其余正常 codex 情况：正常消耗。
4. `activeLimit` 未知：标 **分类未验证**，不得从余额下降猜测。

`rateLimitReachedType` 若为 `rate_limit_reached` 可作附加证据；`account/rateLimits/updated` 的 null 永远不参与肯定/否定判定。credits 的增减量本身不是分类证据。

**夹具断言**

```js
function quotaKind({ activeLimit, read }) {
  if (activeLimit === 'premium') return 'premium-fast'
  if (activeLimit !== 'codex') return 'unverified'
  if (read.ordinaryUsageAllowed === false) return 'overflow'
  return 'normal'
}

assert.equal(quotaKind({ activeLimit: 'premium', read: { ordinaryUsageAllowed: true }), 'premium-fast')
assert.equal(quotaKind({ activeLimit: 'codex', read: { ordinaryUsageAllowed: false }), 'overflow')
assert.equal(quotaKind({ activeLimit: 'codex', read: { ordinaryUsageAllowed: true }), 'normal')
assert.equal(quotaKind({ activeLimit: undefined, read: { ordinaryUsageAllowed: true }), 'unverified')
```

真实文案只接受四种：`normal` / `overflow` / `premium-fast` / `unverified`。`activeLimit` 取响应头 `x-codex-active-limit`；没有该头时用明确选择的 `serviceTier`，否则只能标未验证。

### A6. M1a 最小通过包

必须同时有：

- A1 的 catalog 与真实请求；
- A2 的两轮同 thread 记忆；
- A3 的第二轮 usage 全字段对账；
- A4 的标题 route；
- A5 的四态分类单测；
- 真实新会话 UI 检查。没有 UI 证据时，只允许签“Host happy path”，不得签“v1.0 UI 完成”。

## 2. M1b · 回归与故障矩阵（再 2 天）

### B1. compaction 允许 sample 的唯一正例

**前置条件全部成立**

- `expectedTurnId` 是源前缀末端的已结束 turn，且 thread idle；
- active system head 与 `baseInstructions` 等价；
- `dynamicTools` 的名称、顺序、schema 完全一致；
- `options.messages` 与独立构建的 codex 历史逐项相同；
- 从未调用 `thread/inject_items`，也没有用不完整 items/list 冒充全量历史。

**执行与断言**

- `thread/sample` 的 `sourceTurnId === expectedTurnId`。
- 输入含早期 `EARLY-OMEGA`，保留段后有 `LATE-SIGMA`，模型返回要求只给早期标记，必须与早期标记完全一致。
- `turns/list` 不新增 sample 产生的 turn；sample 的文本不作为对话历史。
- usage 字段存在且数值非负；prefix cache 可有命中，但命中不是正确性的替代证明。

**失败表现**：`sourceTurnId` 不同、总结读了 retained-suffix、sample 产生 turn、items/list 曾用于掩盖 inject 历史，均判失败。

### B2. compaction 必须回退 one-shot 的负例矩阵

逐项独立执行，每项都先 spy `thread/sample`：

| 故障 | 期望 |
|---|---|
| 早期 assistant 改一个字 | `thread/sample` 调用数 0，走 one-shot |
| dynamicTools 改 schema/顺序/增删工具 | 调用数 0，重建或 one-shot |
| `reset` / `complete` | 调用数 0，重建 thread |
| fork / route / model 改变且未证明兼容 | 调用数 0，不直接复用旧 thread |
| turn active / inProgress | 调用数 0，先 steer 或 interrupt 等终态 |
| 曾 `thread/inject_items`，items/list 不含注入项 | 调用数 0，不拿不完整清单证明一致 |
| 无已结束 turn | 调用数 0，走 one-shot，不把 `no rollout found` 当空答案 |
| sample 因工具尝试返回 `text:null` | 返回 `EMPTY_RESPONSE` 或 one-shot，不接受空摘要 |

```js
assert.equal(calls.filter(x => x.method === 'thread/sample').length, 0)
assert.equal(fallback.kind, 'one-shot')
assert.notEqual(fallback.acceptEmptyText, true)
```

### B3. active turn / 意外 steer / 中止

**判据**

1. `turn/start` 前由本地 `turnStatus` 判 active；active 增量只能走 `turn/steer`，或 interrupt 后等 interrupted。
2. 若错误实现仍调用 `turn/start` 且返回 `result.turn.id === previousTurnId`，必须识别为意外 steer：interrupt、记错误、转重建，不应静默继续。
3. 中止时同时满足：codex `turn/completed{status:'interrupted'}`、pending map 为空、无 late notification；随后新 turn 可完成。
4. `input: []` 不得用于探活，因为它本身会被拒。

```js
assert.notEqual(startResult.turn.id, previousTurnId)
assert.equal(pending.size, 0)
assert.equal(lastTurn.params.turn.status, 'interrupted')
assert.equal(eventsAfterAbort.some(isLateToolResult), false)
assert.equal(reusedTurn.params.turn.status, 'completed')
```

若第二步返回相同 id，而实现仍输出正常 stop 并假装新 turn，判 A 级失败。

### B4. `timeline-report` 默认走 one-shot

分别覆盖 `children.length === 0` 与 `children.length > 0`：

- 空调用保留 snapshot.system/messages + 新问题；
- 非空调用保留独立 style + 单个 user message；
- `thread/sample` 调用数为 0；
- 没有 tool-call chunk，`finish.kind === 'stop'`；
- 输出未超过 `maxResponseBytes`，不会因 codex 无 max_tokens 而被静默截断。

```js
assert.equal(calls.filter(x => x.method === 'thread/sample').length, 0)
assert.equal(assembler.finish.kind, 'stop')
assert.equal(assembler.blocks().some(b => b.type === 'tool-call'), false)
assert.ok(Buffer.byteLength(resultText, 'utf8') <= maxResponseBytes)
```

### B5. catalog 失效与陈旧缓存

**判据**

- `model/list` 失败且缓存存在：允许使用缓存，但 `catalog.failures` 或 `LlmConfigurableProvider.error` 必须明确标记 stale；UI 文案显示“目录陈旧/不可用”，不得装成正常。
- 无缓存：`groups` 可以为空，但 failure 必须可见，不应返回空数组冒充“无模型”。
- `agentDefaultModel` 不被陈旧 id 自动改写；对 chat route 的真实请求若失败要显示具体错误。
- `resolveModel` 的 effort/defaultEffort 不完整时返回错误，不伪造默认档位。

```js
const failure = catalog.failures.find(f => f.id === 'codex-cli-chat')
assert.ok(failure, 'stale catalog failure hidden')
assert.ok(failure.message.length > 0)
assert.notEqual(currentDefault.model, removedStaleId)
```

## 3. M2 · 工具路由（4–5 天）

### C1. 单工具闭环与 usage 必须可用

**流程**：模型调用 DSH `bash ls` → DSH 记录 tool-call/result → adapter 应答 pending → 模型根据结果回答。

**判据**

- DSH assistant tool-call 的 `id` 与 tool result 的 `toolCallId` 完全相同；最终回答包含结果中的唯一文件名。
- pending 期间（首个 `item/tool/call` 到结果应答前）`rawResponse/completed` 新增数为 0；结果应答后允许最终回答再产生一次模型请求。
- 整个工具步通常两次 usage，**不得要求 ≤1**。
- 每个 `finish` 前必须有 usage chunk，或带来源 id 的显式结转 usage；不得静默缺 usage。
- `deriveTurnTokenUsage(events) !== undefined`，且 §0.3 聚合等式成立。

```js
const call = assistantMessage.content.find(b => b.type === 'tool-call')
assert.equal(toolResult.toolCallId, call.id)
assert.ok(finalText.includes('UNIQUE_FILENAME_7Q2'))
assert.equal(countNewModelCalls(allNotifications, firstToolCallMs, resultAnsweredMs), 0)
const hasUsageBeforeFinish = chunks.some((chunk, index) =>
  chunk.type === 'usage' && chunks.slice(index + 1).some(next => next.type === 'finish')
assert.ok(hasUsageBeforeFinish || carriedUsageWithSourceId)
assert.notEqual(deriveTurnTokenUsage(sessionEvents), undefined)
```

**usage 缺失的特别失败**：如果 tool-calls finish 先到、`thread/tokenUsage/updated` 尚未到，adapter 必须采用 `rawResponse/completed.usage` 或带来源 id 的结转；若两者都无，应报 `MISSING_USAGE`，而不是让整轮计量变 `undefined` 后照常发布。一次 DSH turn 中若有多个 `finish{tool-calls}` 与最终 `finish{stop}`，每个 finish 都要独立检查 usage 覆盖，不得用第一段 usage 掩盖后续缺段。

### C2. 并行两个工具调用按 callId 正确配平

**判据**

- 两个 `item/tool/call` 的 `callId` 全部上抛；DSH 两条 result 与各自 `toolCallId` 一致，A/B 输出不应对调。
- 所有 pending RPC 都有应答，无 `cancelled before receiving a response`。
- 最终答案同时含 A/B 两个唯一结果；usage 聚合仍非 `undefined`。

```js
assert.deepEqual(new Set(dshResults.map(r => r.toolCallId)), new Set(codexCalls.map(c => c.callId)))
for (const c of codexCalls) assert.ok(answeredRpcIds.has(c.rpcId))
assert.ok(finalText.includes('A-RESULT-7Q2') && finalText.includes('B-RESULT-4X8'))
assert.equal(events.some(e => /cancelled before receiving a response/.test(e)), false)
```

### C3. 长工具 pragma 与 pending 零新增请求

**判据**

- 抓到的 `custom_tool_call` 第一行必须是 `// @exec: {"yield_time_ms": 600000}`；缺 pragma 时只能走 30s 前短截止，不应假设模型一定遵守。
- 45s 或 75s hold 期间 usage 次数为 0；应答后允许出现两次 usage（工具步与最终回答）。
- `turn/completed.status === 'completed'`，最终文本 DONE。

```js
assert.ok(rawCustomToolCall.startsWith('// @exec: {"yield_time_ms": 600000}\n'))
assert.equal(usageDuringHold.length, 0)
assert.equal(turn.params.turn.status, 'completed')
assert.ok(totalUsageFlushes >= 1 && totalUsageFlushes <= 2)
```

### C4. 中止、自动 retry 与意外 steer

- 中止按 B3 全项验收，额外断言 aborted 后没有第二次工具执行。
- 注入一次 `SERVER` 后 DSH 自动 retry：先 `thread/revert {beforeTurnId}`，再重新 turn/start；同一 user 文本与工具副作用都只出现一次。
- 新 turn id 必须不同；若相同，按意外 steer 处理，禁止记为成功 retry。
- `providerRetryPolicy()` 未显式配置前不得继承扩大后的默认集合，尤其 `INVALID_TOOL_ARGUMENTS` 不得触发重放。

### C5. 工具集变化、名字与真实执行归属

**判据**

- 工具集变化触发新的 `thread/start`，不是 `thread/settings/update` 或假装支持 fork 换工具。
- `deferLoading` 不原样透传。
- `mcp__` 前缀、`apply_patch`、`web_search`、`list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource` 都有合规映射或被明确报障并说明原因。
- 验收不是“thread/start 成功”而是“实际 DSH 执行”：让 DSH 工具返回唯一 sentinel，断言 sentinel 出现在 tool result，codex 无同名内置 `commandExecution`。
- `apply_patch` 另验证 DSH 审批路径；原生补丁未被误当作 DSH `apply_patch`。

### C6. 反向请求与 inject 默认关闭

- 10 类 server→client 请求都有默认应答，未知请求显式报错，不应永久挂住。
- `account/chatgptAuthTokens/refresh` 不触碰 token，明确返回“不支持”并映射失败。
- `thread/inject_items` 默认关闭；若实验开启，必须另有带值通知、相同调用去重与失败检测。并行出现“看不到输出”或重复调用即关闭并阻止发布。

## 4. 最小端到端流程与耗时

### 阶段 E（1.5 天，可与 M0/M1a 并行）

1. **E1｜pragma（0.5d）**：5 种自然语言任务各一次；逐个检查 `custom_tool_call` 首行。缺 pragma 一律短截止，禁止按平均遵守率放行。
2. **E2｜inject（0.5d）**：≥10 次，带值/不带值各半且含并行。出现重复调用、看不到输出或错误下一调用即保持 inject 默认关闭。
3. **E3｜缓存计费（0.5d 计划窗）**：窗口重置后、排除其它流量，以足够大的受控 delta 比较 `rateLimits/read` 前后值。没有可分辨结果时只标“计费口径未验证”，不得承诺 0.5 天必达，也不发布成本百分比。

E1/E2 是 M2 的开工门；E3 是成本文案的开工门。M1a 可先验证 Host happy path，但在 E3 有结论前不得签“成本可接受”。

### 阶段 M0（0.5 天）

1. `node --check`、manifest、`engines.dsh`、`settingsPath=['routes', provider]`、`files` 含 `lib/`。
2. codex 版本固定 0.177.3，schema 用 `--experimental` 生成；NDJSON  smoke 无 HTTP 代理。
3. 工具名预校验、10 类反向请求默认应答、appserver 启停与 stderr ring buffer。
4. 验收：`initialize` 成功、`thread/start` 成功、无遗留进程。

### 阶段 M1a（2 天）

| 步骤 | 上限 | 必须留下的证据 |
|---|---:|---|
| A1 catalog/effort | 0.25d | model/list 对照、catalog groups/failures、真实请求 |
| A2 持久聊天 | 0.5d | 同一 threadId 两轮、唯一标记、turns/list、缓存 |
| A3 usage | 0.25d | 第二轮全字段 usage、deriveTurnTokenUsage 非 undefined |
| A4 标题 | 0.25d | title-llm-request route 与新标题 |
| A5 配额分类 | 0.25d | 四态单测；实时状态可用则另附 read |
| 新会话 UI 与修复 | 0.5d | 新会话截图/观察记录；无 UI 则标 Host-only |

### 阶段 M1b（再 2 天）

| 步骤 | 上限 | 必须留下的证据 |
|---|---:|---|
| B1 唯一 sample 正例 | 0.25d | sourceTurnId、早期标记、无新增 turn |
| B2 七类负例 | 0.5d | 每项 sample=0 与 one-shot 证据 |
| B3 active turn/中止 | 0.5d | interrupted、pending=0、无 late、可复用 |
| B4 timeline-report 两分支 | 0.25d | one-shot、stop、无工具、长度上限 |
| B5 catalog 故障 | 0.25d | failures/stale 可见、默认模型不被改写 |
| 真实 tarball + 新会话回归 | 0.25d | 包内 `lib` 完整、安装后上述 A 级用例全过 |

### 阶段 M2（4–5 天）

1. **第 1 天**：C1 单工具闭环、usage 缺失保护、两个工具并行。
2. **第 2 天**：C3 长工具 pragma、C4 中止与自动 retry、意外 steer。
3. **第 3 天**：C5 工具集变更与内置名真实归属、C6 全部反向请求。
4. **第 4 天**：重试/压缩/fork/并发回归，消息 id、角色、toolCallId 全对账。
5. **第 5 天（可选缓冲）**：真实 tarball、中英文 UI、未验证项清单与发布说明。

## 5. 明确降级与禁止假通过的项目

- **没有 UI 观察**：只能签 Host/API 结果，UI 标未验证。
- **没有真实 `ordinaryUsageAllowed:false`**：只做配额状态机夹具；真实溢出标未验证，不烧窗口制造它。
- **缺 `x-codex-active-limit` 与明确 serviceTier**：配额分类标未验证，不用 credits delta 推断。
- **曾有 inject_items 且拿不到完整历史**：compaction sample 标未验证并回退 one-shot，不得用 items/list 假装完整。
- **模型没有按唯一标记回答**：记行为失败，不用“语义相近”放行。
- **任何 usage 为 `undefined`**：发布阻断，不用“ UI 有数字”或“下一轮可能恢复”掩盖。
- **sample 返回 `text:null`**：不是空摘要，按 `EMPTY_RESPONSE` 或 one-shot 处理。
- **未完成 B/M/C 任一项**：发布说明必须列未验证，不应用“基本可用/应该没问题”替代。
