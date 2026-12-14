# 评审 · rev-glm · 第 2 轮（交叉质询）

> 对象：`docs/REVIEW-r1-minimax.md`。本轮新增探针 `probe/scripts/97–99d-review-glm2-*.mjs`，日志 `probe/logs/review-glm2-*`，约 35 次模型请求。
> 标注：`已验证` / `可推断` / `未验证`。小样本处注明 n。
> 本轮两次遇到上游断连（"Reconnecting… / tls handshake eof"），一次因此作废的可见性实验已重跑，下面只引用干净的运行。

## 一、逐条表态

### 1. 放弃暂停—恢复，改走"立即 deferred + `thread/inject_items`"：方向上部分同意，反对"彻底放弃"，也反对按原样采用

**他的路线能成立的部分（已验证）**

- `item/tool/call` 立即回 `{errorMessage:"deferred", success:false}`，`item/completed{failed}` 即刻到达。
- 注入的 `function_call` + `function_call_output` 对确实被模型读取：注入后直接询问工具输出，得到注入值（`review-glm2-inject-visibility2.log` 的 KIWI、`review-glm2-inject-visibility.log` 的 EMU）。
- 注入项是持久的：经过 `thread/revert` 之后仍在，新进程 `thread/resume` 之后仍在（同上两个日志）。
- 注入后前缀缓存保留：19,717 输入中 16,000 命中（`review-glm2-defer.log`）。
- `thread/inject_items` 属于非 experimental 方法集；`thread/revert` 在默认 thread 上可用（新建 thread 的 `historyMode` 就是 `paginated`）。

**需要更正的三处**

- "让 turn 正常收尾"应改为"应答后立即 `turn/interrupt`"。等模型自己收尾会多一次模型请求（实测 5.7 s 后回 "Tool returned an error: `deferred`."，本步共 2 次请求）。立即中断只要 12 到 38 ms，没有反应输出，请求数与暂停—恢复相同（`review-glm2-notice.log`：两个工具步加最终回答共 3 次请求）。
- "工具变了就 `thread/fork`"不成立。`DynamicToolSpec` 在完整的 experimental 绑定里只出现在 `ThreadStartParams`，fork、resume、settings/update 都没有这个字段（详见第 5 点）。
- "DSH 重试天然安全"要加一个前提：下一次 `turn/start` 之前 turn 必须已经终止，否则会被并入旧 turn（第 1 轮 P1-1）。

**反对把它作为唯一主机制的理由：模型对注入结果的读取不稳定（已验证，5 类场景、6 次观察）**

| 场景 | 模型是否用上了注入的结果 | 证据 |
|---|---|---|
| 让 turn 自然结束，注入后发 "[tool results delivered] Continue" | 用上，回答 WALRUS | `review-glm2-defer.log` |
| 立即中断，发中性的 "Continue where you left off" | 没用上，重复发起第一个调用（x=1），没有前进到 x=2 | `review-glm2-chain.log` |
| 立即中断，通知里写明每个调用的输出值 | 用上（也可能只是读了通知里的值），正确完成 x=1、x=2 两步 | `review-glm2-notice.log` |
| 并行两个调用，立即中断，注入两对，通知不带值 | **没用上**，回答 "I can't see either tool's output. Please resend both." | `review-glm2-notice-parallel.log` |
| 注入后直接问工具输出是什么 | 用上 | `review-glm2-inject-visibility*.log` |

最后一行失败的后果是用户可见的：模型要么让用户重发，要么重复调用工具。adapter 的代码逻辑无法纠正这一点，只能靠提示词。把输出值写进通知或许能稳住，但那样工具输出就以 user 消息的身份进入上下文，信任级别不对，而且目前只有 n=1。

**暂停—恢复仍然值得保留的理由（已验证，n=2）**

exec 的让出点可以用指令推后。在 `baseInstructions` 里要求"每次运行代码，第一行必须是 `// @exec: {"yield_time_ms": 600000}`"，模型两次都照做了（抓到的 `custom_tool_call` 输入第一行就是这串 pragma）。扣住 45 s 和 75 s 期间，模型请求次数为 0，应答后正常完成，整个工具步共 2 次请求（`review-glm2-pragma.log`、`review-glm2-pragma2.log`）。也就是说，第 1 轮 F1 的主要代价（让出引发额外请求）在模型遵守指令时消失。

**裁决**：两条路线的请求数相同，差别在失败类型。

- 暂停—恢复的失败全部在 adapter 逻辑层（挂起请求的存活、中止、超时），可以用确定性代码防守；模型侧只依赖 pragma，而 pragma 只影响成本，不影响正确性。
- inject 路线没有挂起请求，重试与 revert 语义干净，但正确性依赖模型读取注入结果，已经观察到一次失败。

所以我的建议是：**主机制保留暂停—恢复，并加 pragma 规则和挂起时限；inject 路线作为超时后的出口和重建历史的手段**，不作为唯一机制。

### 2. v1 只上无工具聊天路由，工具路由显式 opt-in：同意作为发布节奏；`thread/sample` 不能替代多轮 `turn/start`

- **同意 chat 优先、工具 opt-in**，但理由不只是配额。工具路由的正确性还依赖两类实验性接口（`dynamicTools`、code mode 的 exec 行为）和模型是否遵守指令，这本身就应当显式开启。
- **`thread/sample` 不适合多轮聊天（已验证）**：
  - 它要求 `expectedTurnId` 指向一个已结束的 turn，thread 上没有 turn 时报 "no rollout found"，所以第一轮仍然要用 `turn/start`。
  - 它不持久化。第一次 sample 记住并回答了 ZEBRA，第二次 sample 问"我上一个问题你答了什么"，回答的是第一轮的 "OK"，输入 token 也没有增长；`thread/turns/list` 里没有 sample 产生的 turn（`review-glm2-sample.log`）。
  - 流式可用（`thread/sample/textDelta`），返回值自带 usage。
  - 它是 experimental 方法。
- **结论**：聊天路由继续用 `turn/start`，没有工具时本来就没有挂起状态，并不复杂。
- **`thread/sample` 的真正价值在辅助调用**：直接以会话自己的 thread 为源做一次性采样，历史前缀是缓存命中的（实测 22,110 输入中 17,152 命中）。这正好回应 MiniMax 的 P1-9 和 P1-10：压缩和 auto-review 不必新开 ephemeral thread 重发整段历史。两个注意点：模型尝试调用工具时 `text` 为 null；会话还没有任何 turn 时要回退到 `turn/start`。
- 假设 7 我改为**存疑**，采用他的数字：带 60 个工具的新 thread 是 28.1k，不带工具约 9.5k，按新 thread 计。

### 3. DSH 重试污染 thread：同意他的诊断，合并方案见第二节

他的源码结论（默认 5 次、无 attempt id、可重试码包含 RATE_LIMIT 等）我没有异议，并且与我在第 1 轮 P1-4 指出的"同一请求重入无分支"是同一个问题。`thread/revert` 我做了验证：

- 能把指定 turn 及其后的历史移除，之前的注入项保留（KIWI 在 revert 之后仍可读）。
- turn id 不存在时返回 "turn not found"。
- 一次上游失败后的实验里，revert 让 thread 进入 `systemError`（该次运行受断连污染，未复现）。保守做法是只在 thread 空闲时 revert。

### 4. 5h 窗打满后静默扣 credits：同意，并且它改变了挂起时间的性质

- 他的实测（`ordinaryUsageAllowed:false` 时请求仍然成功、credits 下降、推送里的 `rateLimitReachedType` 为 null）我引用，不重复验证。
- 对 F1 的影响：溢出状态下，挂起期间每一次额外请求都是直接扣 credits。按他统计的均值 4.86 credits/次，不遵守 pragma 时每 2 到 5 分钟一次请求，即每小时大约 60 到 150 credits，界面上只有一个 100% 的进度条。
- 所以"挂起多久必须有上限"从成本问题升级为硬性要求。 pragma 遵守时额外请求为 0（n=2）；不遵守或等待超过 pragma 时限时，必须中断并转 inject 路线。
- 侧栏应显示"已溢出到 credits 池"，并且用 `account/rateLimits/read` 轮询，不依赖推送。
- 配额类错误不要映射成 `RATE_LIMIT`（它是 DSH 的默认可重试码），否则重试会继续扣 credits。需要带上 `providerRetryAfterMs`，或者直接不重试。

### 5. 复核"工具集在建 thread 时冻结"：结论同意，197 个方法里没有隐藏的更新途径

- 我重新生成了完整的 experimental 绑定（顶层 104 项，v2 下 895 项），用 `DynamicToolSpec` 做全量检索，只有 `ThreadStartParams` 引用它。fork、resume、`thread/settings/update`、`turn/settings/update`、`inject_items` 的参数里都没有工具字段。
- 未绑定那批方法里与 thread 和 turn 相关的共 37 个。其中参数有具体类型定义的，没有携带工具声明；以泛型 `JsonValue` 形式携带内容的（如队列类方法的条目）我没有逐一排查。
- 服务端内部具备更新能力：二进制里有 `thread_dynamic_tools` 表和 rollout 行类型 `dynamic_tools_updated`。但没有找到触发它的客户端方法（未验证：没有类型定义的方法；`thread/start.config` 的未知键在不加 `--strict-config` 时被静默接受，不能据此判断键是否存在）。
- `thread/settings/update` 和 `thread/sample` 一样属于 experimental 方法集。
- 所以工具集变更只能新建 thread。`thread/fork` 能继承工具，但不能更换。

## 二、与 MiniMax 的合并方案

两部分合并后，工具路由的状态机如下。

**1. turn 账本（采纳他的 `thread/revert` 思路）**

每个会话维护一张有序账本，每条记录四个字段：`turnId`、`stepKey`（对本次请求的 messages 做摘要）、`state`（`started`、`completed`、`failed`、`interrupted-by-adapter`）、`calls`（本 turn 上抛过的调用）。每个 DSH 步骤对应账本里的一条或几条记录。

`stream()` 入口的处理顺序：

1. 计算 `stepKey`。
2. 如果与账本最后一条相同，说明是 DSH 重试：
   - 上一个 turn 是 `failed`：先 `turn/interrupt`（若仍在进行），线程空闲后 `thread/revert {beforeTurnId}`，再按正常流程处理。
   - 上一个 turn 是 `completed` 但 DSH 没拿到结果：从账本缓存的输出回放，不重新请求。
3. 如果是新的步骤：`thread/read` 检查状态，`active` 就先 `turn/interrupt`。
4. 用 `thread/turns/list` 的条数与账本对账，多出来的 turn 一律 revert 或放弃该 thread。

**2. 每个工具步的主路径（暂停—恢复）**

1. `turn/start`，收集同一数据块内到达的 `item/tool/call`，上抛 tool-call 块，`finish{tool-calls}`。
2. 挂起期间运行一个计时器，同时观察是否出现让出迹象（usage 下发、新的 reasoning 或 agentMessage item）。
3. DSH 的结果在时限内到达：应答挂起的调用，继续消费同一个 turn。
4. 出现下列任一情况就 `turn/interrupt`，把这一步标记为"待注入"：到达挂起时限、观察到让出、收到 `turn/completed`、会话被中止。
5. 被标记的步骤在 DSH 的结果到达后走第 3 条。

**3. 出口路径（他的 inject 路线，仅在上一条第 4 种情况下使用）**

1. 确认 thread 空闲。
2. `thread/inject_items` 注入 `function_call` 和 `function_call_output` 对。
3. `turn/start`，输入一条明确的宿主通知：列出每个调用的工具名、参数、`call_id` 和输出值，并声明"不要对相同输入重复调用"。
4. 如果模型仍然重复发起参数完全相同的调用，直接用已存的结果按正常应答返回，不再交给 DSH 执行。

通知里带输出值是为了绕开"模型看不到注入项"的问题。它的代价是工具输出以 user 消息的身份出现，所以只作为出口路径使用，并应把"并行两个调用后模型能继续"写进 M2 的验收用例。

**4. 两边共同的部分**

- 所有 server→client 请求都注册默认应答。
- DSH 工具名做双向映射（第 1 轮 P0-2）。
- 冷启动先 `getAuthStatus`。
- 辅助调用用 `thread/sample`，以会话 thread 为源。
- 压缩、工具集变更、系统提示变更一律走"新 thread 加结构化重建"。`message` 类型的注入项只验证了 RPC 接受，模型是否可见未验证。

## 三、改变与坚持的原判断

**改变的**

1. 工具循环：从"保留暂停—恢复并补暂停期队列"改为"暂停—恢复加 pragma 规则和挂起时限，inject 作为出口"。第 1 轮提出的常驻事件队列仍然需要，但规模变小：挂起时间有上限，让出会被立即中断。
2. 假设 7：从"成立"改为"存疑"，采用 28.1k 和 9.5k 两个数字，按新 thread 计。
3. `thread/inject_items` 和 `thread/revert`：从"遗漏的现成能力"升级为设计组成部分。
4. 配额：接受"溢出到 credits"的结论，并把挂起时限从优化项改为硬性要求。
5. 辅助调用：从"ephemeral thread"改为优先用 `thread/sample` 以会话 thread 为源。

**坚持的**

1. F1 的事实：exec 默认 30 s 让出，让出后会产生新的模型请求，模型可能在前一个调用未应答时发起下一个调用。
2. 不建议彻底放弃暂停—恢复：它的模型侧历史是原生的，而 inject 路线已经观察到一次模型读取失败。
3. `turn/start` 落在活动 turn 上会变成 steer，冷入口之前必须检查 `thread.status`。
4. DSH 的 MCP 工具名会被 `thread/start` 整体拒绝，必须做名字映射。这一点对 inject 路线同样成立。
5. 工具集和系统提示在 thread 级不可变。
6. `usage` 的来源：`thread/tokenUsage/updated` 下发偏晚，建议开启 `experimentalRawEvents` 读取 `rawResponse/completed.usage`，它在工具调用到达之前就出现；否则用 `tokenUsage.total` 的差值结转。

**对 MiniMax 结论的保留意见**

- `thread/inject_items` 返回 `OK {}` 不代表校验通过。它对 `{type:"nope"}` 同样返回 OK（`review-glm2-inject-shapes.log`），校验发生在下一次模型请求时。注入项也不会出现在 `thread/items/list` 里，所以服务端对账看不到它们。
- "每步一个 turn 代价基本为零"只在"应答后立即中断"时成立，按他原稿的"让 turn 收尾"会多一次请求。

## 四、最终推荐路线

1. **v1.0 默认只注册无工具的聊天路由**，用 `turn/start`；三个辅助调用用 `thread/sample`，以会话 thread 为源。界面显示 credits 溢出状态。
2. **工具路由显式 opt-in**，按第二节的状态机实现：主路径是带 pragma 规则和挂起时限的暂停—恢复，出口是 inject，重试用 turn 账本加 `thread/revert`。
3. **动工前先做三项验证**，每项半天以内：
   - pragma 的遵守率：换 3 到 5 种自然语言任务各跑一次，统计第一行是否带 pragma。
   - inject 出口在并行调用下的可靠性：至少 5 次，通知带输出值和不带值各一半。
   - MiniMax 提出的"缓存 token 是否计入窗口"受控实验。它决定工具路由要不要在 `ordinaryUsageAllowed:false` 时默认停用。
4. **如果第 3 项实验表明配额承受不了工具路由**，就停在 v1.0。这种情况下第 1、2 项验证也不必做。

## 附：本轮证据索引

| 文件 | 内容 |
|---|---|
| `probe/scripts/97-review-glm2-defer-inject.mjs`，`probe/logs/review-glm2-defer.log` | 立即 deferred、让 turn 自然结束、注入后继续；revert 可用 |
| `probe/scripts/98-review-glm2-chain.mjs`，`review-glm2-chain.log` | 立即中断加中性 "Continue"：模型重复发起第一个调用 |
| `probe/scripts/98b-review-glm2-notice.mjs`，`review-glm2-notice.log` | 立即中断加带值通知：两步链正确完成，每步 1 次请求 |
| `probe/scripts/98c-review-glm2-notice-parallel.mjs`，`review-glm2-notice-parallel.log` | 并行两个调用加不带值通知：模型回答看不到输出 |
| `probe/scripts/99-review-glm2-pragma.mjs`，`review-glm2-pragma.log`、`review-glm2-pragma2.log` | pragma 遵守（n=2），45 s 与 75 s 挂起期间 0 次额外请求 |
| `probe/scripts/99b-review-glm2-inject-visibility.mjs`，`review-glm2-inject-visibility.log`、`review-glm2-inject-visibility2.log` | 注入项的可见性、跨 revert 和跨进程 resume 的持久性；`review-glm2-inject-visibility.log` 含一次作废运行 |
| `probe/scripts/99c-review-glm2-inject-shapes.mjs`，`review-glm2-inject-shapes.log` | `inject_items` 对任意 JSON 都返回 OK |
| `probe/scripts/99d-review-glm2-sample.mjs`，`review-glm2-sample.log` | `thread/sample` 不持久化、需要已结束的源 turn、流式可用 |
| `probe/logs/review-glm2-tool-update-routes.log` | `thread/start.config` 的未知键被接受（该脚本此后超时，仅首两行有效） |
