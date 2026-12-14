# 评审 · rev-minimax · 第 2 轮（交叉质询）

> 回应 `docs/REVIEW-r1-glm.md`（rev-glm，协议/状态机视角）的 4 个质询点。
> 本轮新增实测：**全部零模型、零配额**（`/tmp/r2_probe.mjs`），不消耗任何窗口额度。

---

## 零、本轮独立实测（零模型，零配额）

### 0.1 `historyMode` 默认就是 `paginated`

```
thread/start (不传 historyMode)  → thread.historyMode = "paginated"
thread/start (historyMode:"paginated") → "paginated"
```

**好消息**：`thread/revert`（描述里写「Replace a **paginated** thread's durable history」）开箱可用，不需要显式配置。设计没提这个字段，但也不需要动它。

### 0.2 三个历史类 RPC 都要求 thread 已 **loaded**

对一个刚 `thread/start`、还没跑过任何 turn 的 thread：

| RPC | 错误 |
|---|---|
| `thread/revert` | `-32600 "no rollout found for thread id <id>"` |
| `thread/inject_items` | `-32600 "thread not found: <id>"` |
| `thread/turns/list` | `-32600 "thread not loaded: <id>"` |

**这是本轮对我自己方案的一个硬约束**：`thread/inject_items` 注入路径在冷启动时需要先 `thread/resume` 把 thread 载入。设计没写这一步。
同时也说明：**`thread/turns/list` 不能用来做 turn 存活性检查**（对未 loaded 的 thread 直接报错），必须用常驻分发器在本地跟踪 `turn/completed`。

### 0.3 工具名规则：8 条全部独立复现

| 用例 | 结果 |
|---|---|
| `dsh_bash` | OK |
| `mcp__github__create_issue` | `-32600 "dynamic tool name is reserved: mcp__github__create_issue"` |
| `dsh.web` / `dsh:web` / `dsh web` / `dsh_工具` | `-32600 "must match ^[a-zA-Z0-9_-]+$ to match Responses API"` |
| 129 字符 | `-32600 "must be at most 128 characters"` |
| 128 字符 | OK |
| `deferLoading:true`（无 namespace） | `-32600 "deferred dynamic tool must include a namespace: dsh_x"` |
| **`wait_agent` / `web_search` / `exec`** | **OK（不报错）** |

### 0.4 新发现：与 codex 内置嵌套工具同名**不报错**，而 DSH 正好有一个冲突

codex `tools` JS 命名空间的内置成员（从 `probe/logs/prompt-final.json` 的 8 个 `declare const tools:` 块提取）：

```
apply_patch   exec_command   view_image   write_stdin
clock__curr_time   list_mcp_resources   list_mcp_resource_templates   read_mcp_resource
```

`dsh-tool-fs` 的工具名（本机实测）：`apply_patch`、`edit`、`read`、`read_image`、`write`。

> **`apply_patch` 是确认的静默冲突。** codex 不拒绝它（0.3 已验证同类名字全部 `OK`），所以 `thread/start` 会成功，然后在 JS 沙箱里 DSH 的 `tools.apply_patch` 与 codex 原生的 `tools.apply_patch` 撞名。
>
> **未验证谁赢**，但两种结果都坏：
> - DSH 的赢 ⇒ codex 原生补丁能力消失（可接受）
> - codex 的赢 ⇒ **DSH 的 `apply_patch` 静默不可达**，模型改用 codex 原生补丁，在 `sandbox: read-only` 下失败；若沙箱配置不同则**绕过 DSH 的审批/权限层直接写文件**
>
> 这比 `mcp__` 前缀被拒严重得多：**被拒是响亮失败，遮蔽是静默失败。**

---

## 一、逐条表态

### 1. F1 对我「每步一个 turn + inject_items」方案的影响

**同意 F1。我 r1 里「立即应答 `{errorMessage:"deferred"}` 让 turn 收尾」这一步是错的，我撤回它。**

我在 r1 里的隐含假设是：`item/tool/call` 是模型签发的 function call，应答它等于给模型一个 tool result，模型拿到结果就没有下一步了。F1 证明这个假设不成立——它是 `functions.exec` JS isolate 里的一个 promise：

```js
// 模型实际发的
custom_tool_call {"name":"exec","input":"await tools.dsh_a({x:\"first\"})\n"}
```

应答 `{errorMessage:"deferred", success:false}` 只是让 `await tools.dsh_a(...)` reject 或 resolve 成错误值。exec 把这个错误回给模型，**模型拿到控制权，turn 不结束**。

**推断的三个去向（未验证）**：

| 去向 | 后果 |
|---|---|
| (a) 重试同一个工具 | 新 exec cell + 新模型请求，DSH 侧还没执行工具，模型在空转 |
| (b) 放弃工具，直接答用户 | **静默错误答案**——DSH 的工具结果永远不会送达，用户拿到一个基于「工具失败」的答案 |
| (c) 调 `functions.wait` 继续等 | turn 继续挂，30 s 后再让出，循环 |

**验证计划（1 个 turn，≈30k token，窗口重置后跑）**：

单工具 thread，prompt「Call dsh_a, then reply DONE」。`item/tool/call` 到达时立即应答 `{errorMessage:"deferred", success:false}`。采集 5 个观测点：

1. `item/completed{dynamicToolCall}` 的 `success` 字段与 `contentItems`/`errorMessage` 哪个被填
2. 是否出现新的 `item/started` / 新 cell id（即 exec 是否重开）
3. 是否出现新的 `item/tool/call`（新 `callId`）
4. `turn/completed` 是否到达、`status`、最终 `agentMessage` 文本
5. `thread/tokenUsage/updated` 的下发次数（= 额外模型请求数）

**修正后的机制：把「应答 deferred」换成 `turn/interrupt`。** GLM 已验证 interrupt 会让挂起的调用收到 `dynamic tool call was cancelled before receiving a response`——这是确定性的终止，不是「把决定权交给模型」。

### 2. 工具名映射层：我的成本模型漏了它

**同意 P0-2，我独立复现了全部 8 条规则（0.3）。**

**我 r1 的成本模型没有算映射层。** 名字约 20 字符、不进 prompt，**token 成本可忽略**——这部分我没错。但我漏了它的**正确性面**：

1. **映射必须按 thread 持久化**，不能每次从 `options.tools` 重算。工具集变化后，当前 `options.tools` 里已经没有模型正在用的那个 codex 名了，反向映射会 miss。
2. **DSH 重启后要能重建映射** ⇒ 要么把映射存进 `replayState`，要么从 `thread/read` / `thread/items/list` 读回该 thread 的 `dynamicTools`。**设计两条都没写。**
3. **必须主动拒绝与内置命名空间冲突的名字**（0.4），不能只处理 `mcp__` 前缀。`apply_patch` 是确认的静默冲突。
4. 映射层引入一个 fidelity 损失：把 `mcp__github__create_issue` 改成 `dsh_mcp__github__create_issue` 之后，模型看到的是一个奇怪的名字。**未验证**这是否影响模型的工具选择倾向。

**对 `thread/fork` 的影响：我 r1 的 P2-1 建议要撤回一半。**

`ThreadForkParams` 的全部 21 个属性里**没有 `dynamicTools`**：

```
approvalPolicy approvalsReviewer attachToSource baseInstructions beforeTurnId config cwd
deferGoalContinuation developerInstructions ephemeral excludeTurns experimentalDisablePredictionMcp
experimentalPredictionMode lastTurnId model modelProvider path permissions runtimeWorkspaceRoots
sandbox serviceTier threadId threadSource useSearchMcp
```

⇒ fork **继承父 thread 的工具集，无法表达工具集变化**。
⇒ `experimentalPredictionMode`（"maximize prompt-cache reuse"）**只对历史漂移有效，对工具集漂移无效**。
⇒ 工具集变化必须新建 `thread/start`，而新 thread 的 `cachedInputTokens` 实测为 0（r1 P0-1）——**每个工具集变化 = 5.9 点**。

### 3. 暂停—恢复 vs 放弃：重新裁决

**我改变立场：从「完全放弃」改为「带 25 s 截止时间的混合」。但我仍然不采纳 GLM 的「无限期暂停 + 队列」。**

**F1 之后，暂停—恢复的代价不是「状态机复杂」，是「暂停期模型持有控制权」。** 这带来四件不可消除的事：

| # | 后果 | 证据 | 成本 |
|---|---|---|---|
| 1 | 每 30 s 一次额外模型请求 | GLM 实测 +48.20s / +174.02s / +477.17s，每次 ~9.7k 输入、9.6k 缓存 | 假设 B（缓存 0.1×）≈ 0.2 点/次；假设 C（1×）≈ 1.3 点/次 |
| 2 | 模型可在前一个调用未应答时发下一个 | GLM 实测 +10.78s 与 +129.61s | 队列复杂度 + DSH 批次语义混乱 |
| 3 | 模型可在暂停期结束 turn | 可推断，未观察到 | **DSH 的工具结果成孤儿**，用户拿到错误答案 |
| 4 | 模型拿到控制权后可调 `collaboration.spawn_agent` / `exec_command` / `apply_patch` / `web_search` | GLM 遗漏 #1 | **消耗配额且 DSH 完全不知情**。`sandbox: read-only` 能限制写，**限制不了配额** |

**这不是边缘情况**：DSH 的 `bash` 工具超过 30 s 是常态（工具描述里只有 `run_in_background` 才「No timeout applies」）。一次 10 分钟的构建 = 3 次额外模型请求 = 0.6–3.9 点，且模型有 3 次机会做 DSH 不知道的事。

**我的方案：25 s 截止时间。**

```
item/tool/call 到达 → 记 pending，记 deadlineAt = now + 25s
  ├─ DSH 在 25s 内回来 → 正常应答 pending 反向请求
  │    （纯暂停—恢复，1 个 RPC，零让出，零额外模型请求）
  └─ 25s 到期 → turn/interrupt
       → thread/revert {beforeTurnId}  丢掉这个半截 turn
       → 下一次 stream()：
            thread/inject_items（重建的历史尾部：assistant 文本
                                + function_call + function_call_output）
            turn/start（开新 turn）
```

**25 s < exec 默认 30 s 让出点，所以模型永远拿不到控制权。** F1 的四个后果全部不发生。

**代价**：长工具路径是 4 个 RPC（interrupt / revert / inject / turn-start）而不是 1 个。但 interrupt / revert / inject 都是本地或轻量 RPC，唯一的模型请求（`turn/start`）本来也要发。

**未验证的关键风险（必须验）**：`turn/interrupt` 后 thread 里会留下一个没有 output 的 `custom_tool_call{name:"exec"}`。Responses API 通常要求每个 `function_call` / `custom_tool_call` 都有配对 output——**如果这个孤儿项会让下一次 `turn/start` 报 400，那 `thread/revert` 就是强制的而不是可选的**。这是我的方案里最需要先验的一条。

#### 对 GLM P1-1 的直接回答：如何避免 `turn/start` 打在活动 turn 上

**协议层没有守卫**：`turn/start` 是三个输入方法里**唯一没有 `expectedTurnId` 前置条件**的（`turn/steer` 和 `thread/sample` 都有）。所以必须 adapter 自己守。三层：

1. **本地权威状态**：常驻通知分发器按 `threadId` 路由，`SessionState.turnStatus` 由 `turn/completed` 驱动。冷入口前检查；`inProgress` ⇒ 先 `turn/interrupt`，等 `turn/completed{status:"interrupted"}` 再 `turn/start`。
2. **不要用 `thread/turns/list` 做这件事**：0.2 实测它对未 loaded 的 thread 报 `thread not loaded`。常驻分发器拿 `turn/completed` 是免费的，且没有 loaded 前置条件。
3. **后置断言（关键）**：`turn/start` 的返回值里有 `turn.id`。GLM 已验证 steer 会返回**同一个 turn id**。所以：

   ```js
   const r = await rpc('turn/start', {...})
   if (r.turn.id === session.lastTurnId) {
     // 我们意外 steer 了 —— 新输入被静默并入旧 turn，effort/outputSchema 被忽略
     await rpc('turn/interrupt', { threadId, turnId: r.turn.id })
     session.turnStatus = 'interrupted'
     return retryOnce()   // 或直接 finish{error} 转重建
   }
   ```

   **成本是一次整数比较，把一个静默失败变成确定性可检测失败。**

另外：`input: []` 被拒（GLM 实测 `-32603 "failed to submit turn input: EmptyInput"`），所以「发一个空 turn 探测存活性」不是安全手段。

### 4. 缓存结论定稿

**定稿：缓存能靠 thread 复用兜住成本。**

证据（`/tmp/cache_ttl.mjs`，60 工具，tamed，`ephemeral:false`）：

| turn | 间隔 | inputTokens | cached | 命中率 |
|---|---|---|---|---|
| T0 | 新 thread | 28,136 | 0 | **0%** |
| T1 | 紧接 | 28,156 | 28,032 | 99.6% |
| T2 | 6 分钟空闲 | 28,176 | 28,032 | 99.5% |
| T3 | 12 分钟空闲 | 28,196 | 28,160 | **99.9%** |

热步边际成本 **36–144 未缓存 token**。

**「每窗 1.3 个会话」确实过于悲观——而且我在 r1 交付前已经改掉了。** 那个数字来自我的初稿（80% 命中率那一行）。r1 文件现行 P0-2 写的是「缓存不是瓶颈（实测 12 分钟空闲后 99.9% 命中）」，给出的是 **每窗 2.9 个会话 / 每周 22 个（≈3.1/天）**，前提是「1 会话 + 1 压缩」。初稿遗留，不是现行结论。

**但 r1 的数字仍需按 F1 修正一次**：F1 证明长工具执行期间每 30 s 有一次额外模型请求（~9.7k 输入 / 9.6k 缓存）。按假设 B ≈ 0.2 点/次，按 C ≈ 1.3 点/次；一次 10 分钟的 DSH 工具执行 = 3 次 = **0.6–3.9 点**。这是 25 s 截止方案的第二个理由。

**与缓存无关、仍未解决的三条成本**：

| 项 | 未缓存 token | 占 5h 窗（假设 B） |
|---|---|---|
| 每个新 thread 首轮（60 工具） | 28,136 | **5.9 点** |
| 一次压缩（`purpose:'compaction'`）+ 强制重建 | ~110,000 + 28,136 | **29 点** |
| 缓存 token 是否计入窗口 | — | **未决，A/B/C 相差 33 倍** |

**关于 GLM 的假设 7「成立」与我的「不成立」**：两条不矛盾，是同一件事的两半。

- 他说的 9.6k = **每个请求都在的固定包装**（实测 9,475，缓存后 ~0）
- 我说的 28.1k = **每个新 thread 付一次的一次性成本**（9,475 + 60 工具的 18,660，实测 `cached=0`）

设计必须把两半都写进去：**9,475 是每请求的（缓存后免费），28,136 是每新 thread 的（不缓存）。**

---

## 二、与 GLM 的合并方案

| 层 | 取谁 | 内容 |
|---|---|---|
| 传输 | 一致 | 进程内 adapter + tamed app-server + NDJSON |
| 常驻分发器 | **GLM** | 按 `threadId` 路由，不依附 `stream()` 帧 |
| `SessionState` | GLM + 我 | `turnStatus`（GLM）+ `queue`（GLM，但 25s 截止后队列几乎恒空）+ **`deadlineAt`（我）** + **`nameMap`（我）** + `historyDigest` |
| 工具调用 | **我（带截止）** | < 25 s 走暂停—恢复应答；≥ 25 s 走 interrupt → revert → inject → 新 turn。**两条分支都不让 exec 让出** |
| 冷入口 | **我（后置断言）** | 本地 `turnStatus` 检查 + `turn/start` 后比较 `turn.id` |
| 工具声明层 | GLM + 我 | 双向名字映射（GLM）+ **主动拒绝与内置命名空间冲突的名字（我）** + **按 thread 持久化映射（我）** + 去掉 `deferLoading` 透传（GLM）+ `arguments` 非对象回错误（GLM） |
| 历史 | GLM + 我 | 前缀链摘要（GLM）+ 尾部按角色分类（GLM）+ 重入分支（GLM）+ **工具集/系统提示变更一律新建 thread，不 fork（我，`ThreadForkParams` 无 `dynamicTools`）** |
| usage | **GLM** | `experimentalRawEvents` 读 `rawResponse/completed.usage`（比第一个 `item/tool/call` 早 ~100 ms），或结转 + turn 末对账 |
| 反向请求 | 一致 | 10 类全注册默认应答 |
| 错误 | **GLM** | 以 `turn/completed` 为终止判据（不是 `error` 通知）；`CodexErrorInfo` 是开放联合，必须有 default 分支 |
| 成本 | **我** | 每新 thread 5.9 点 / 每次压缩 29 点 / 25 s 截止消掉让出请求 |
| 交付顺序 | **我** | v1 只上无工具 `codex-cli-chat`（`thread/sample`），有工具路由 opt-in |

**合并后比我 r1 的方案多的东西**：GLM 的 `turnStatus` + `queue` + 前缀链摘要 + `rawResponse/completed` usage。
**比我 r1 的方案少的东西**：无条件的「立即应答 deferred」（撤回）。

---

## 三、我改变 / 坚持了哪些原判断

### 改变（5 条）

1. **撤回「立即应答 `{errorMessage:"deferred"}` 让 turn 收尾」** —— F1 证明它不成立。改为 `turn/interrupt`。
2. **撤回「完全放弃暂停—恢复」** —— 改为「带 25 s 截止的混合」。短工具（< 25 s）走暂停—恢复是零成本的，放弃它没有收益。
3. **撤回 r1 P2-1 的一半** —— `experimentalPredictionMode` 不能用于工具集变化（`ThreadForkParams` 无 `dynamicTools`），只对历史漂移有效。
4. **r1 成本表补一行** —— F1 的让出请求：0.2–1.3 点/次，长工具下 0.6–3.9 点。
5. **r1 P0-2「每窗 1.3 个会话」确认已在交付前改为 2.9**（初稿遗留，不是现行结论）。

### 坚持（5 条）

1. **固定开销 28.1k / 每新 thread 5.9 点** —— 与 GLM 的假设 7「成立」不矛盾（见第一节第 4 条）。
2. **5h 窗打满是静默溢出到 credits，不是限流** —— 实测 100% 仍 200 OK；12-10 的 126 条响应头 primary 全程 100 + `x-codex-active-limit: premium`，credits 两天净 −877 无补充。
3. **v1 只上无工具聊天路由** —— 与 F1 无关，纯粹是配额。
4. **DSH 重试（r1 P0-4）** —— GLM 的 P1-4 第 3 条从另一个角度命中同一件事（「同一请求重入没有分支」）。**合并**：重试必须先 `thread/revert` 再重建，不能原样重发。
5. **进程 / 可观测性 / 升级必须在 M0 做** —— F1 之后更重要：让出行为是**语义漂移，schema 上看不出来**，只能靠 `callId` 前缀（`exec-`）做行为冒烟。GLM 的 P3-1 已提，我附议。

### 新增（3 条，本轮）

1. **`thread/inject_items` / `thread/revert` / `thread/turns/list` 都要求 thread 已 loaded**（0.2）。新建但没跑过 turn 的 thread 不算 loaded ⇒ 注入路径在冷启动时需要一次 `thread/resume`。设计没写。
2. **与内置命名空间同名不报错，`apply_patch` 是确认的静默冲突**（0.4）。
3. **`historyMode` 默认 `paginated`**（0.1）—— `thread/revert` 开箱可用。

---

## 四、最终推荐路线

分三段，每段有明确退出判据。

### 第 0 段 · 零模型自检固化（0.5 天）

把本轮所有零模型事实做成启动期自检：

- `codex app-server generate-json-schema --experimental --out <tmp>`（**必须带 `--experimental`**，否则 `dynamicTools` 出现 0 次）
- 名字规则预校验：`^[a-zA-Z0-9_-]+$`、≤128、`mcp__` 前缀、`deferLoading` 需 namespace、**与内置命名空间成员冲突**（8 个：apply_patch / exec_command / view_image / write_stdin / clock__curr_time / list_mcp_resources / list_mcp_resource_templates / read_mcp_resource）
- 断言 `thread.historyMode === "paginated"`
- 断言 `thread/inject_items` 可用（先 `thread/resume`）

**退出判据**：自检能对「故意改坏的名字」和「故意改坏的 schema」报错。

### 第 1 段 · 无工具聊天路由（1 天）

只做 `codex-cli-chat`，用 `thread/sample {stream:true}`：单步采样，不跑 codex 的 agent loop，没有 turn 生命周期、没有 item 状态机、没有 pending 队列。

**退出判据**：`session-title` / `compaction` / `auto-review` 三个 `purpose` 调用跑通；`usage` 非零且与实际相符；配额条在 `ordinaryUsageAllowed === false` 时正确显示「已溢出到 credits 池」。

> **这一段就能交付日常可用的东西**，而且绕开了 F1、绕开了名字映射、绕开了暂停—恢复。

### 第 2 段 · 有工具路由（4–5 天）

按「25 s 截止混合」实现。**每条验收都要真实跑，不能靠推断**：

| 验收 | 判据 |
|---|---|
| 短工具（< 25 s） | 暂停—恢复，1 个 RPC，`cachedInputTokens` 保持 > 99% |
| 长工具（≥ 25 s） | interrupt → revert → inject → 新 turn，**全程零 `exec` 让出**。用 `thread/tokenUsage/updated` 的下发次数断言：**一次 DSH step 内不应超过 1 次** |
| DSH 重试 | 先 `thread/revert` 再重建，不原样重发 |
| 工具集变化 | 新建 thread（**不 fork**），名字映射按 thread 持久化 |
| `turn/start` 后置断言 | 人为制造「turn 仍活动」，验证 steer 被检测并回滚 |
| 中断后的孤儿 `custom_tool_call` | 验 `turn/interrupt` + 不 revert 时，下一次 `turn/start` 是否 400 |

### 开工前必须先跑的两个 10 分钟实验

1. **缓存 token 是否计入窗口**（A/B/C 相差 33 倍）—— 等 5h 窗重置后做：tamed thread 连发 3 个 turn（1 冷 + 2 热），每次 turn 前后各调一次免费的 `account/rateLimits/read`，读 `usedPercent` 与 `credits.balance`。
2. **`deferred` 应答后 exec 的实际行为**（第一节第 1 条的 5 个观测点）—— 决定 25 s 截止的必要性。如果模型在 deferred 后**立刻结束 turn**（去向 b），那 25 s 截止可以放宽为「仅当 DSH 工具超时配置 > 25 s 时启用」；如果模型**重试**（去向 a），25 s 截止就是强制的。

### 与 r1 的排期对比

| 段 | r1 估计 | r2 估计 | 变化原因 |
|---|---|---|---|
| 零模型自检 | 含在 M0 | 0.5 d（独立） | 从 M0 里拆出来，因为它是纯零模型、可并行 |
| 无工具聊天 | 1 d | 1 d | 不变（`thread/sample` 让它更简单） |
| 有工具路由 | 4–5 d | 4–5 d | 不变，但内部换成 25 s 截止混合 |
| **合计** | **11–13 d** | **11–13 d** | 结构变了，总量不变 |

---

## 附录 · 本轮探针

`/tmp/r2_probe.mjs` —— 零模型、零配额。17 次 RPC：2 次 `thread/start`（historyMode 对照）、2 次 `thread/revert`、2 次 `thread/inject_items`、2 次 `thread/turns/list`、12 次 `thread/start`（名字规则矩阵）。

**局限**：
- `thread/revert` / `thread/inject_items` 只在「无 turn 的 thread」上试过，报的是 not-loaded 错误。**它们在「跑过一个 turn 的 thread」上的行为未验证** —— 这是第 2 段开工前要补的第一件事。
- `apply_patch` 撞名只验证了「codex 不拒绝」，**没有验证运行时谁赢**。
- 25 s 截止方案本身**完全没有实测**，是本轮的设计提案，不是结论。
