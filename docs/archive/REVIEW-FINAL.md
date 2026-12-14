# 评审终稿 · dsh-provider-codexcli

> 评审对象：`docs/DESIGN.md`（v1 设计）+ `docs/PLAN.md`（实现梳理）
> 评审方式：三路独立评审 → 两轮交叉质询 → 主评审人独立复核
> 参与者：GLM-5.4（协议/状态机）、Kimi-K3.1-Pro（DSH 契约）、MiniMax-M4（工程/运维）
> 主评审人：lead（对每条结论做独立复现，不采信转述）

---

## 0. 一句话结论

**方向成立，实施必须重写；且 v1 不应该从"工具循环"开始。**

三份评审在这一点上独立收敛：进程内 `LlmAdapter` + 驱动 `codex app-server` + 不碰凭证，
这个判断是对的，绕开了 OAuth、TLS 指纹、refresh 轮换三座山。但**当前设计的三个支点
与 0.177.3 实测不符**，按现稿实现会在第一次真实使用时出现：错答、错账、协议拒建。

---

## 1. 评审过程

| 轮次 | 参与者 | 形式 | 产出 |
|---|---|---|---|
| R1 | GLM-5.4 / Kimi-K3.1-Pro / MiniMax-M4 | 三路**独立**评审，同简报、不同视角，互不可见 | `REVIEW-r1-{glm,kimi,minimax}.md` |
| R2 | GLM-5.4 / MiniMax-M4 | 交叉质询：各自读对方 R1，逐条表态、允许改变立场 | `REVIEW-r2-{glm,minimax}.md` |
| R2 | Kimi-K3.1-Pro | 三方收口：裁决仍未收敛的三问 | `REVIEW-r2-kimi.md` |
| 复核 | lead | 对 20 条关键结论逐条独立复现 | 本文 §3、§4 |

**过程本身的产出**：R2 中两位评审各自**撤回了 3–5 条 R1 判断**（详见各文件「我改变的」章节）。
MiniMax 撤回了「立即应答 deferred 让 turn 收尾」——因为 F1 证明那只是让 `await tools.X()` 抛错，
模型拿回控制权、turn 不结束；也撤回了「`thread/fork` 能处理工具集变化」，因为
`ThreadForkParams` 21 个属性里没有 `dynamicTools`。

### 1.1 最终裁决的收敛点与分歧点

| 议题 | GLM-5.4 | MiniMax-M4 | Kimi-K3.1-Pro | 终审 |
|---|---|---|---|---|
| 工具循环主路径 | 暂停—恢复 + pragma + 时限 | 25s 截止混合 | 暂停—恢复 + pragma | **pragma 暂停—恢复为主**（三者收敛） |
| inject 出口 | 可作出口，但模型读取不稳定 | 作为超时出口 | **不足以作自动出口**，默认关闭 | **默认关闭，仅受控实验分支** |
| 聊天路由 | 持久 thread + `turn/start` | `thread/sample` | 持久 thread + `turn/start` | **持久 thread + `turn/start`**（2:1） |
| 工具路由是否值得做 | 值得 | 值得但 opt-in | 值得但 opt-in | **做，opt-in** |


---

## 2. 三方结论对照

| 维度 | GLM-5.4 | Kimi-K3.1-Pro | MiniMax-M4 |
|---|---|---|---|
| 总体判断 | 需重大修改 | 需重大修改 | 需重大修改 |
| 暂停—恢复 | 保留为主路径 + pragma + 超时出口 | 状态机须重写 | 25s 截止混合 |
| 工具循环最大风险 | 挂起期间 turn 不静止 | 恢复会吞掉 steer 输入 | DSH 重试静默污染 thread |
| 固定开销 | 9.6k（每请求包装） | — | 28.1k（每新 thread） |
| 是否建议 v1 只做聊天 | 同意（发布节奏） | 隐含同意（修 chatter 矛盾） | 强烈建议 |
| 排期 | 未给 | 需重写契约层 | 6d → 11–13d |

**评测质量差异**：MiniMax 的成本标定（4,437 billable/点）、GLM 的 code-mode 发现（F1）、
Kimi 的 usage 双算 bug 是三方各自的独有贡献，且都经我复现成立。

---

## 3. 我独立复核的事实

### 3.1 推翻我自己原设计的（必须改）

| # | 原设计说法 | 实测结论 | 证据 |
|---|---|---|---|
| C1 | 固定开销约 **9.6k** | **9.5k 是无工具数字；带 30 个 DSH 量级工具 = 12,385，且缓存命中 0**。工具 schema 约 **0.21 token/字符**；`dynamicTools` 插在可缓存前缀之前，把跨 thread 共享的原生前缀缓存整个打掉 | 我的探针 `probe/scripts/95-tools-cost.mjs`：A(0工具)=9,535/5,888 → B(30工具,13,381字符)=12,385/**0** |
| C2 | "TS 绑定故意省略 `dynamicTools`，以 schema 为准" | **成因判断错误**。两个生成器都是 experimental 门控：`generate-ts --experimental` 会产出 `dynamicTools?: Array<DynamicToolSpec> \| null`；不带则 0。正确的是**两者都必须带 `--experimental`** | 我的验算：`rvts/v2/ThreadStartParams.ts` 命中 1；`probe/app-server-ts/` 命中 0；schema 333→495 文件、`dynamicTools` 0→4 |
| C3 | `cachedInputTokens → cacheReadTokens`（直接映射） | **缓存 token 双算 bug**。`TokenUsage` 契约为「计数互斥：`inputTokens` 只含未缓存」。codex 的 `inputTokens` 已含 cached。直接映射会让 `knownPrompt` 双算，`normalizeUsage` 判定不一致后**静默丢弃整条 usage** | `dsh-llm/src/types.ts:174-181`、`dsh-token-meter/src/turn-usage.ts:80-115` |
| C4 | 工具名 1:1 透传 | **`mcp__` 前缀被硬拒**（`dynamic tool name is reserved`）；名字必须 `^[a-zA-Z0-9_-]+$`、≤128 字符；`deferLoading` 必须配 namespace。DSH 的 MCP 工具名正是 `mcp__<server>__<tool>` ⇒ **挂一个 MCP server 就整条 `thread/start` 建不出** | 我的探针 `97-tool-names.mjs`，8 个名字实测 |
| C5 | （未考虑） | **内置名静默遮蔽**：`exec`/`apply_patch`/`exec_command`/`wait_agent`/`web_search` 作为 dynamicTool 名**全部静默接受**。DSH 的 `dsh-tool-fs` 有 `apply_patch` ⇒ 若 codex 内置的胜出，DSH 那个静默不可达，模型改用原生补丁**绕过 DSH 审批层直接写文件**。被拒是响亮失败，遮蔽是静默失败 | 我的探针 `98-shadow-names.mjs`，8 个内置名全部 ACCEPT |
| C6 | 聊天路由「每请求新建 ephemeral + 只发增量」 | **自相矛盾**：只发增量就没有历史；补发全历史则每轮重付。`thread/sample` **不持久化**，不能替代多轮 | 我自查 + Kimi P0-4 + GLM R2 实测 |
| C7 | `thread/inject_items` 返回 OK ⇒ 可用 | **"OK" ≠ 校验通过**：对任意 JSON（含 `{type:"nope"}`）都返回 OK。注入项不出现在 `thread/items/list`。模型是否读取注入结果**不稳定** | GLM R2：5 场景 6 次观察 |

### 3.2 复核成立、设计已覆盖但证据不足的

| # | 事实 | 证据 |
|---|---|---|
| V1 | `sessionId` 在 loop-built 请求里**无条件**存在 | `dsh-agent-loop/src/agent.ts:746`，我直接读源码确认 |
| V2 | `purpose` 三种取值：`session-title` / `compaction` / `auto-review` | grep 全仓确认 |
| V3 | `UNSUPPORTED_REASONING_EFFORT` 是**硬抛错**，档位声明必须稳定 | `dsh-llm/src/index.ts:937-953` |
| V4 | `thread/inject_items` / `thread/revert` / `thread/sample` 都是**真实方法** | 我的探针 `96-inject-and-sample.mjs`：报 thread-store / turn 错，不是 unknown-variant |
| V5 | 服务端接受 **197** 个方法，TS 绑定只声明 **113** 个（覆盖率 57%）；84 个未绑定 | 我的探针：故意发未知方法，错误信息列出全部合法方法名 |
| V6 | 180s 挂起后应答，turn 正常 `completed` | 我的探针 `90-hold-long.mjs` |
| V7 | `turn/start` 落在活动 turn 上会变成 steer，返回同一 turnId | GLM 已验证；`TurnStartParams` 注释 "Ignored when this request steers an already-active turn" |

---

## 4. 承重假设最终裁决

| # | 假设 | R1 裁决 | 终审裁决 | 说明 |
|---|---|---|---|---|
| 1 | 暂停—恢复可行 | 可行 | **有条件成立** | 机制成立（180s/605s 挂起后仍能续跑），但「挂起期间 turn 静止」**不成立**：exec 默认 30s 让出，让出后模型会继续行动。需 pragma + 时限 + 出口路径 |
| 2 | `dynamicTools` 稳定 | 稳定 | **能力可用，用法须重写** | 实际走 `functions.exec` 代码沙箱；名字规则严苛；内置名静默遮蔽 |
| 3 | `sessionId` 可用 | 成立 | **成立**，但需无状态兜底 | hand-built 一次性调用可能不带 |
| 4 | `purpose` 区分辅助调用 | 成立 | **成立**，但降档策略要改 | 一律 low effort 会拖累压缩摘要质量 |
| 5 | 历史可对账 | 成立 | **不成立** | 摘要判据自相矛盾；codex 侧会自发压缩；`thread/fork` 粒度是 turn 级，表达不了 DSH 的 step 级；`fork` 无 `dynamicTools` 字段 |
| 6 | 单进程多 thread 并发 | 未验证 | **成立（n=2）** | 更多并发未测 |
| 7 | 固定开销可接受 | 9.6k | **不成立（原数字错一半）** | 每请求 9.5k（可缓存）**+ 每新 thread 28.1k（零缓存）**，两者都要算 |
| 8 | 路由即档位 | 成立 | **成立** | `LlmCallConfig` 确无私有扩展位 |

**站不住的仍是 2 条（#5、#7），但 #7 的性质变了**——不是「开销大得没法用」，
而是「原数字只算了一半，必须按 thread 生命周期重算成本模型」。

---

## 5. 必须修复的 P0（按修复顺序）

### P0-A · 成本模型重算（写代码之前，0.5d）

1. 固定开销改写为**两项**：
   - 每请求 9.5k 包装输入（命中缓存后接近免费）
   - **每新 thread +18.7k（60 工具规模）且 `cached=0`**
2. 配额标定（MiniMax 实测）：5h 窗 ≈ **445k billable**，周窗 ≈ 8×；
   **每个新 thread ≈ 5.9 点**（约窗口的 1.3%）；每次压缩 ≈ 29 点。
3. **5h 窗打满不是限流，是静默溢出到 credits 池**：`ordinaryUsageAllowed:false` 时请求仍 200 OK，
   credits 两天净 −877 无补充。侧栏必须显示「已溢出到 credits」而不是一个 100% 进度条。
   且不能用 `rateLimits/updated` 推送判断（实测 `rateLimitReachedType` 是 `null`），
   必须用 `account/rateLimits/read`（免费）。
4. **配额类错误不要映射成 `RATE_LIMIT`**——那是 DSH 的默认可重试码，会重试进一个已饱和的窗口。

### P0-B · usage 映射修正（一行代码，但错了就静默丢数据）

```ts
inputTokens     = codex.inputTokens - (codex.cachedInputTokens ?? 0)
cacheReadTokens = codex.cachedInputTokens > 0 ? codex.cachedInputTokens : undefined
outputTokens    = codex.outputTokens
totalTokens     = codex.totalTokens
reasoningTokens = ≤ outputTokens 时才设
```

另：以 tool-calls 结束的 DSH 步，codex 的 usage 要等工具完成或 exec 让出才下发，
而 DSH 要求 usage 在 finish 之前。确定性来源是 `rawResponse/completed`
（需 `experimentalRawEvents: true`，比第一个 `item/tool/call` 早约 100ms）。
折中：上一步 usage 结转到下一步，turn 末用 `tokenUsage.total` 差分对账。

### P0-C · 工具声明层（新增，原设计完全没有）

1. **双向名字映射**：DSH 名 ↔ codex 名，必须满足 `^[a-zA-Z0-9_-]{1,128}$`。
2. **主动拒绝三类名字**：
   - `mcp__` 前缀（codex 保留）→ 映射为 `dshmcp_<hash>_<name>`
   - codex 内置 `tools` 命名空间成员（`exec`、`apply_patch`、`exec_command`、`view_image`、
     `write_stdin`、`wait_agent`、`web_search`、`clock__curr_time`、`list_mcp_resources` 等）
     → **必须拒绝或加前缀**，否则静默遮蔽、绕过 DSH 审批
   - 非法字符 / 超长 → 本地预校验，不要让 `thread/start` 整条失败
3. **`deferLoading` 不要透传**（pi-ai 也是过滤掉的）；且它必须配 namespace，与 1:1 透传冲突。
4. 映射表**按 thread 持久化**，并可从 `replayState` / `thread/read` 重建。
5. `arguments` 必须是对象；模型可能传字符串（嵌套工具 "take either a string or an object"），
   非对象时直接回错误结果，不要 `JSON.stringify` 了事。

### P0-D · turn 账本与重试（原设计完全没有）

每个会话记录 `{turnId, 请求摘要, 状态, 已上抛的调用}`。

- **DSH 重试无 attempt id**（`GenerateOptions` 里没有），默认 5 次、状态持久化在 session。
  重试时 `messages` 与原请求相同 ⇒ 摘要判据会误判为「一致」⇒ 同一句用户输入被再发一遍，
  thread 里留下重复 turn，而 DSH 日志里什么都没有。
- 规则：
  - 上一个 turn 是 `failed` + DSH 重试 → 先 `turn/interrupt`，再 `thread/revert`，再正常处理
  - 上一个 turn 已完成但 DSH 没拿到结果 → 从账本回放，不重新请求
  - 每次 `turn/start` 前检查 thread 状态，`active` 先中断
- **防意外 steer**：`turn/start` 是三个输入方法里唯一没有 `expectedTurnId` 的
  （`turn/steer` / `thread/sample` 都有）。必须断言 `result.turn.id === lastTurnId`，
  不等则判定意外 steer，立即 interrupt 重试。这是确定性检测，成本一次整数比较。
- `input: []` 被拒（`EmptyInput`），空 turn 不能当探测手段。

### P0-E · 工具集与系统提示的不可变性

codex 侧 `dynamicTools` 与 `baseInstructions` **只在 `thread/start` 生效**：
`ThreadResumeParams` 无重声明字段，`thread/settings/update` 无 `dynamicTools`，
`ThreadForkParams` 21 个属性里也没有 `dynamicTools`（fork 继承父工具集）。

而 DSH 侧工具集会中途变化（模式切换、MCP 上下线、skill 激活）。

⇒ 工具集变化**只能新建 thread**（约 5.9 点），没有便宜路径。
设计必须明确这条，并把它计入摘要判据。

### P0-F · 服务端反向请求要全注册

服务端会向客户端发 **10 类**请求，原设计只处理 1 类（`item/tool/call`）：

```
account/chatgptAuthTokens/refresh   attestation/generate
applyPatchApproval                  execCommandApproval
item/commandExecution/requestApproval  item/fileChange/requestApproval
item/permissions/requestApproval    item/tool/requestUserInput
mcpServer/elicitation/request       item/tool/call
```

**任何一类到达而无人应答，turn 会永久挂住且无超时。**
`account/chatgptAuthTokens/refresh` 尤其危险：它向客户端索要 access token，
而本设计的整个前提是「插件绝不碰凭证」。

统一默认应答器：未知一律 `{errorMessage:"unsupported by dsh-provider-codexcli", success:false}`
或 `{decision:"decline"}`，并记 warn。绝不静默。

### P0-G · 自检必须带 `--experimental`

```bash
codex app-server generate-json-schema --experimental --out <tmp>
codex app-server generate-ts        --experimental --out <tmp>
```

不带该开关时 `dynamicTools` **完全不存在**（schema 333→495 文件、命中 0→4）。
按原设计字面实现的自检，每次启动都会判定「工具透传失效」——把正确实现判成坏的，
然后（按降级逻辑）把有工具的路由关掉。

自检内容：`ThreadStartParams.properties.dynamicTools` 存在 +
`DynamicToolCallResponse` 存在 + `ThreadStartParams.properties.baseInstructions` 存在。
失败 → 有工具路由自动降级为无工具注册，聊天路由不受影响，badge 标「工具不可用」。

---

## 6. 最终架构

### 6.1 v1.0（先交付，可用）

```
codex-cli-chat  ——  无工具，持久 thread + turn/start 多轮
                     · 固定开销 9.5k，命中缓存后近乎免费
                     · 无挂起状态、无工具协议、无名字映射、无 code-mode 风险
                     · 这一档就能日常使用
辅助调用        ——  按请求形状分流，不是一律用 sample
```

**辅助调用的分流规则**（Kimi R2 裁决）：

| purpose | 请求形状 | 走法 |
|---|---|---|
| `session-title` | 独立 `system`，与主线程无关 | one-shot `thread/start` + `turn/start` |
| `compaction` | 整段历史投影 | 仅当 `expectedTurnId` 前缀与 DSH `input.messages + tools` **完全一致**时用 `thread/sample`，否则重放当前投影 |
| `auto-review` | 独立 `REVIEW_POLICY + reviewMessages` | 专用 one-shot |

`thread/sample` 的 `text: null`（模型尝试了工具调用或没产出文本）必须显式处理；
thread 上没有已结束 turn 时回退 `turn/start`。

**关键修正**：聊天路由用**持久 thread + `turn/start`**，不是 ephemeral-per-request。
`thread/sample` **不持久化**——第二次仍引用同一个 `sourceTurnId`，input 不增长，
`turns/list` 没有新增 turn。它只能做前缀严格等价的辅助调用，不能做多轮聊天。

### 6.2 v1.1（工具路由，显式 opt-in）

```
codex-cli  ——  工具，暂停—恢复为主 + 超时出口
  thread/start:
    baseInstructions = DSH system prompt
                     + 强制规则：「每个代码块首行必须写
                        // @exec: {"yield_time_ms": 600000}」
    dynamicTools     = 映射后的工具（拒绝内置名与 mcp__）
    sandbox          = read-only, approvalPolicy = never
  主路径：item/tool/call 暂不应答 → 上抛 → DSH 执行 → 下次 stream() 应答 → 续跑
  兜底：挂起超过 T → turn/interrupt → thread/revert → next stream() 用
        thread/inject_items 注入 function_call + function_call_output
        + 通知里**写明工具名/参数/call_id/输出值** → turn/start 开新 turn
```

**救命发现（GLM 实测）**：在 `baseInstructions` 里要求代码块首行写
`// @exec: {"yield_time_ms": 600000}`，模型两次都照做；扣住 45s / 75s 期间
**额外请求为 0**。这消除了「exec 30s 让出后模型继续行动」这个最大隐患。

**inject 出口默认关闭**（Kimi R2 终裁）。理由：已观察到两类**正确性**失败——

| 场景 | 结果 |
|---|---|
| 立即中断 + 中性 "Continue" | 模型**重复发起第一个调用** |
| 并行调用 + 通知不带输出值 | 模型答「我看不到任何工具输出」 |

这是用户可见的错误，adapter 代码纠正不了，只能靠提示词。所以：

- inject 仅作**受控实验分支**，默认关闭
- 开启的前提：通知必须**携带输出值**、对参数完全相同的重复调用**用已存结果去重**、
  有失败检测。并行可靠性过验收前不对外启用
- 超时（挂起过久、未带 pragma、turn 已结束、会话中止）时**明确报错**并**排除自动重试**，
  避免重复副作用；不要静默降级成 inject

**pragma 未生效时**（模型没照做）：用 30s 让出点之前的短截止（≤25s），
到点即中断报错，不给模型拿回控制权的机会。

### 6.3 这条路由的真实代价（必须写进 UI）

| 项 | 数值 |
|---|---|
| 每个新会话的首次请求 | 约 28k 未缓存输入 ≈ **6% 的 5 小时额度** |
| 每次工具集变化 | 新建 thread，再付一次 6% |
| 每次历史压缩 | 约 **29 点** ≈ 6.5% 窗口 |
| 挂起期间不遵守 pragma 时 | 每 30s 一次额外请求，溢出状态下直接扣 credits |
| 冷启动首 token | 8.2s（配额充裕）/ **18–22s（窗口打满）** |
| 热 thread 首 token | 2.2s，前提是同 thread 且间隔 ≤12 min（实测 12min 后缓存仍 99.9% 命中） |

---

## 7. 开工前必须做的三项实验

每项半天以内，**不做完不写生产代码**。

| # | 实验 | 为什么必须先做 |
|---|---|---|
| E1 | **pragma 遵守率**：5 种自然语言任务各跑一次，看模型是否在代码块首行写 `yield_time_ms` | 决定暂停—恢复能不能作为主路径。若不遵守，工具路由的成本与风险都要重算 |
| E2 | **inject 出口可靠性**：≥10 次，通知带值/不带值各半，含并行调用 | 决定工具路由是否值得做。若重复执行率过高，v1.1 应该砍掉 |
| E3 | **缓存 token 是否计入配额窗口**（A/B/C 三假设相差 33 倍） | 决定 v1.0 的聊天路由是否也撑不住。等窗口重置后做受控实验 |

---

## 8. 修订后的排期

| 阶段 | 内容 | 原估 | 修订 |
|---|---|---|---|
| 0 | 零成本自检固化（`--experimental` schema、名字规则、`historyMode`、`inject_items` 可用性） | — | **0.5d** |
| 1 | **v1.0 聊天路由**（持久 thread + `turn/start`、usage 修正、`thread/sample` 辅助调用、credits 溢出显示） | — | **1.5d** |
| 2 | v1.1 工具路由（名字映射层 + turn 账本 + 暂停恢复 + pragma + 出口） | 2d | **4–5d** |
| 3 | 历史对账与稳健性（前缀链摘要、revert、fork、进程/可观测性/升级） | 1.5d | **3–4d** |
| 4 | 体验（配额条、视觉、`structured_output` 工具对接） | 1d | **1.5d** |
| 5 | 打包（`files` 含 `lib/`、真实 pack 验证、中英文、图标） | 0.5d | **1d** |
| | **合计** | **6d** | **11.5–13.5d** |

**v1.0 在 2 天内可交付**，且不依赖任何实验结论——这是新的止损点。

---

## 9. 残留风险

| 级别 | 风险 | 说明 |
|---|---|---|
| 高 | code-mode 是未文档化机制 | 所有模型 `tool_mode: code_mode_only`，四种关闭方式全无效。上游改行为无法从 schema 发现，只能靠 `callId` 前缀 `exec-` 做行为冒烟 |
| 高 | 协议 57% 未绑定 | 服务端 197 方法、TS 绑定 113。任何实现都必须以运行时行为为准 |
| 中 | inject 出口的不确定性 | 模型是否读取注入结果不稳定，adapter 代码纠正不了，只能靠提示词 + 防重复执行 |
| 中 | 内置名遮蔽 | 已验证静默接受；谁覆盖谁未验证。可能绕过 DSH 审批层 |
| 中 | 排期 | M2/M3 是主要低估点，已按 2 倍修正 |
| 低 | 跨进程恢复 | `thread/resume` 可恢复工具集，但挂起的 `serverRequestId` 只在进程内，无法恢复 |
| 不可消除 | 9.5k/28.1k 开销 | code-mode 包装 + 内置工具 schema，请求层关不掉 |
| 不可消除 | 采样参数缺失 | `temperature`/`top_p`/`max_tokens`/`stop` 不存在 |
| 不可消除 | 冷启动延迟 | 8.2s / 打满时 18–22s |

---

## 10. 对原设计的增删清单

**新增（原设计完全没有）**
1. 工具声明层：名字映射 + 内置名黑名单 + 参数校验
2. turn 账本：`turnId` / 摘要 / 状态 / 已上抛调用
3. 暂停期事件队列 + turn 终态跟踪
4. `@exec yield_time_ms` pragma 规则
5. 10 类反向请求的默认应答器
6. credits 溢出检测与显示
7. 自检必须带 `--experimental`
8. 工具集/系统提示不可变性的处理策略
9. `thread/sample` 用于辅助调用
10. `thread/revert` 用于清脏 turn

**删除/降级**
1. 「灌 transcript 重建」——协议层不存在，改为 `thread/inject_items`
2. `deferLoading` 透传——必须过滤
3. ephemeral-per-request 聊天路由——改为持久 thread
4. 「固定开销 9.6k」——改为 9.5k/请求 + 28.1k/新 thread
5. `purpose` 一律 low effort——压缩与 auto-review 要保档
6. `outputSchema` 等价 response_format——`GenerateOptions` 没有该字段，DSH 用 `structured_output` 工具

**修正**
1. usage 映射减缓存
2. `settingsPath` 为 `['routes', provider]`
3. profile 同 id patch 的 `config` 是**整棵替换**，示例必须 restate 全部字段
4. `package.json files` 必须含 `lib/`
5. `openai-codex` 冲突是 directory 级，不必然 `DUPLICATE_ADAPTER`

---

## 11. DSH 契约层三处实现级确认（Kimi R2，附源码位置）

### 11.1 Models 设置页

- `settingsPath` 正确时，configured row 会显示，**Edit 可打开**
- 未知 namespace 只显示 `advancedHint`，**Apply 禁用**——新 provider 的原生表单不会自动出现
- `settingsPath` 写错（例如 `['providers', x]` 而 schema 是 `routes`）会让 row **失去 configured 状态**，
  转而掉进「Add provider」候选列表，看起来像配置丢了
- 想让设置真正可编辑，需要 companion Client 的 `settings.models.provider-card` slot 自定义表单；
  但 slot 本身**不会解锁原生 Apply**，摆脱 `advancedHint` 需要上游增加 codex editor family
  ⇒ **v1 应接受「只读 + advancedHint」这个体验，不要在这上面花时间**

### 11.2 配置覆盖语义

`cordis-plugin-include/src/patch.ts:62-105` 执行的是 `target[key] = value`——**同 id 的 `config` 整棵替换，不是深合并**。

- bundle 默认 `insert` 写完整配置即可
- **用户 override 必须 restate 全部有效字段**。原 `DESIGN.md §15` 里那个「只写 `routes.codex-cli` 的局部覆盖示例」是错的——它会丢掉另一条 route 和其余全部设置

### 11.3 打包

- `installBundle` 直接 `pnpm add`；**本地目录 link 安装不经过 `files` 过滤**，漏 `lib/` 会被验收掩盖
- registry / tarball 安装则装打包产物，漏 `lib/` 会在**激活期 import 时失败**
- 必须：`files` 加 `"lib"`，并做 `npm pack --dry-run --json` + 真实 tarball 安装验收，
  不能只验本地 link

---

## 12. 一句话最终意见

**按 v1.0（聊天路由，2 天）先交付，用真实使用验证成本模型和体感；
工具路由等 E1/E2 两项实验过关再投，且必须带着 pragma、名字映射层、turn 账本一起上。**
原设计的问题不在于方向，而在于把「未验证的实验机制」当成了「已确认的工程基础」。


---

> **⚠️ 0.3.0 增量更新**：DSH 已升级到 `0.3.0-rc.1`（codex CLI 仍为 0.177.3）。
> 本文件的 codex 侧结论 **100% 仍然成立**；DSH 侧有 5 处实质变化，其中
> **§6.1 的系统提示投递方式已被推翻**（0.3.0 改为章节增量，`systemPromptUpdate` 不再是控制手段）。
> 请以 [`REVIEW-030-FINAL.md`](REVIEW-030-FINAL.md) 为准。
