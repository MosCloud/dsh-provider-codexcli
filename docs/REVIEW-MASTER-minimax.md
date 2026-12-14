# 独立审查 · rev-minimax

> 视角：成本/配额数字 + 运维可行性 + 排期现实性。
> 本轮实测（全部免费 RPC，零模型调用）：7 次 `account/rateLimits/read` 间隔 60s 采样、1 次 `account/usage/read`、
> 源码核对 `dsh-llm` / `dsh-agent-loop` / `dsh-llm-deepseek` / `dsh-tool-fs` / `dsh-mcp-client`。

---

## 一、结论

**有条件签字。** 技术骨架（进程内 adapter + codex 子进程 + 不碰凭证）是对的，成本模型方向正确、量级可信。但：

1. **§5.5 有一条关于 DSH 0.3.0 的事实错误**，且 §5.5 的整个方案建立在它上面；
2. **§7 的数字有三处口径不一致**，其中"每个新 thread 5.9 点"很可能**高估 2–4 倍**（它来自一个 1,689 字符/工具的合成工具集，真实 DSH 工具集从未被测量）；
3. **§14 把"配额"评为"中"是错的** —— 实测该账户周配额已无余量（24.1 小时用掉 35%，按此速率 2.9 天耗尽，窗口是 7 天）；
4. **§10/§16 的"日常可用"缺一个前提**：只有当这条路由**替代**用户在 CLI 里的用量时才成立；如果是净增，账户 3 天内打满。

我签字的前提是下面第五节的三处修改。

---

## 二、发现的问题（按严重度）

### 阻断

#### 阻断-1 · §10/§16「日常可用」缺前提：账户周配额已无余量

**已验证**（今天 04:44–04:51 UTC，7 次 `account/rateLimits/read`，间隔 60s，全部免费）：

```
+4s   primary=8%  resetsIn=297min  secondary=33%  credits=35169.90  ordinary=true
+67s  primary=10% resetsIn=296min  secondary=33%
+132s ERR failed to fetch codex rate limits: .../backend-api/wham/usage
+198s primary=15% resetsIn=294min  secondary=34%
+263s primary=17% resetsIn=293min  secondary=34%
+325s primary=20% resetsIn=292min  secondary=34%
+389s primary=24% resetsIn=291min  secondary=35%
```

- **周窗**：起点 `2026-12-12T04:38:36Z`，现在 24.1 小时，**已用 35%**。按此速率 100% 出现在 **68.9 小时 = 2.87 天**，而窗口是 7 天 ⇒ **用户已在 2.4× 的可持续速率上**。
- **5h 窗**：6.4 分钟 +16 点 = **2.5 点/分钟**。但这个数被污染了 —— 4 个评审 agent + lead 都在跑 codex 探针。干净的历史基线是 12-12 的 0.50 点/分钟（167 分钟烧 84%，其中我的探针只占 4–5 点）。
- **credits**：35,169.90，比 13.7 小时前的 35,383.83 少 213.93；比 12-10 的 36,439.24 少 1,269.34。窗口未饱和时 credits 不动（这 6.4 分钟里 credits 恒定），符合"溢出才扣"的模型。

**v1.0 自身的消耗（用我自己的实测数字算）**：

| 场景 | 每会话未缓存 | 10 会话/天 | 占周配额 |
|---|---|---|---|
| codex 原生前缀热（新 thread 5,888 命中） | 3,587 + 4×100 + 3,587(title) = **7,574** | 75,740 tok = **17.0 点/天** | **14.9%** |
| 前缀冷（无近期 codex 活动） | 9,475 + 400 + 9,475 = **19,350** | 193,500 tok = **43.5 点/天** | **38.0%** |

（换算：445k billable / 100 primary 点；周窗 ≈ 8× = 3.56M）

**结论**：v1.0 的绝对消耗不大（17–43 点/天），但**账户本来就没有余量**。用户现有用量 2.9 天打满周配额，v1.0 若净增会把它加速到约 2.2 天。

> MASTER 全文没有区分「替代 CLI 用量」与「净增用量」。§10 的「可以日常使用，是新的止损点」和 §16 的「先交无工具的聊天路由（2 天）验证成本与体感」在当前账户状态下**只在替代场景成立**。

#### 阻断-2 · §5.5「agent loop 不再理会 adapter 的 `systemPromptUpdate` 声明」是事实错误

**已验证（源码）**：

```ts
// dsh-agent-loop/src/agent.ts:692,697,703
const systemPromptUpdate = preparedCall?.systemPromptUpdate
const requestContext: RequestContext = { ..., ...systemPromptUpdate === undefined ? {} : { systemPromptUpdate } }
if (previousContext?.systemPromptUpdate !== requestContext.systemPromptUpdate) session.append('request/context', requestContext)
```

loop **仍然**读它、放进 `requestContext`、变化时写 `request/context` 事件。DeepSeek adapter 也仍然按模型声明它：

```ts
// dsh-llm-deepseek/src/listing.ts:43,193
readonly systemPromptUpdate?: 'in-history' | 'leading-only'
// dsh-llm-deepseek/src/listed-catalog.ts:60-70
const { systemPromptUpdate, toolUpdate, ...rest } = base
```

§5.5 的前半句是对的 —— `SystemPromptMessageSource`（`dsh-llm/src/message.ts:54-61`）确实带 `complete?: true` / `reset?: true` / `sections?: readonly SystemPromptSectionState[]`。但后半句错，且 §5.5 的方案（「后续增量包成 user 角色 `<system-reminder>` → 下次 turn/start 发送」）是**从这句错话推出来的**。

**必须先决定**：我们的 `resolveModel()` 声明 `systemPromptUpdate: 'in-history'`（让 DSH 发中途 system 消息，我们再转成 `<system-reminder>`），还是留空（DSH 每请求发完整当前 system prompt，我们自己侦测变化并重建 thread）？两条路的成本与正确性完全不同，MASTER 没写。

### 严重

#### 严重-1 · §7.1 的三行不是一条缩放曲线，是两种合成工具形状

**已验证**。两行来自两个不同探针，schema 详细度差 3.8 倍：

| 来源 | 工具数 | JSON 字符 | 字符/工具 | Δtoken | **token/工具** |
|---|---|---|---|---|---|
| `probe/scripts/95-tools-cost.mjs`（4 个属性，短描述） | 30 | 13,381 | 446 | +2,910 | **97** |
| 我的 `/tmp/tools_cost.mjs`（7 个属性，长描述） | 60 | 101,321 | 1,689 | +18,660 | **311** |

§7.1 把它们并列成一张表，读者会读成"工具数翻倍 ⇒ 成本翻倍"，实际是"schema 详细度翻 3.8 倍"。两点线性拟合得 **Δ ≈ 514 + 0.179 × chars**，不是 §7.1 写的 0.21 token/字符（0.21 是 30 工具那一行的比值；60 工具那行是 0.184）。

**真实 DSH 工具集的 schema 大小从未被测量过。** 我粗估 16 个 `dsh-tool-*` 包的描述字符串共 42,168 字符（含错误文案等非 schema 字符串，是高估），实际 schema JSON 可能在 25–45k 字符 ⇒ **4.5k–8.1k 额外 token，远低于 18,660**。

⇒ **"每个新 thread ≈ 5.9 点"可能高估 2–4 倍。** §7.2 / §9 / §10.1（"每次新会话约消耗 6% 的 5 小时额度"）都引用了这个数，UI 标注可能是错的。

#### 严重-2 · §7.2 内部口径不一致

**已验证（算术）**：

- "5h 窗 ≈ **445k billable**" ⇒ 4,450 token/点。这是**假设 A**（缓存 token 不计窗口）。
- "每个新 thread ≈ **5.9 点**" ⇒ 28,135/5.9 = 4,768 token/点。这是**假设 B**（缓存按 0.1× 计）。

用 §7.2 自己的 445k 算：**28,135 / 4,450 = 6.32 点，不是 5.9**。差 7%。

而且 §13 的 E3 正是要分辨 A/B/C（相差 33 倍）—— 在 E3 出结果之前，§7.2 不应该同时用两个假设的数字。

#### 严重-3 · §9「热 thread 2.2s（需同 thread 且间隔 ≤12min）」条件写错了

**已验证**。2.2s 取决于**进程与配额状态**，不是 thread 缓存。我的 `cache_ttl` 探针在 primary=100% 下：

| turn | 间隔 | 首字/完成耗时 |
|---|---|---|
| T1 | 紧接 | 4.5 s |
| T2 | 6 分钟 | 4.2 s |
| T3 | 再 6 分钟 | 2.9 s |

间隔几乎不影响，**配额饱和才是主因**（REPORT 的 2.24s 是在 primary 91–92% 测的；我实测 100% 时冷启动 18.3s / 22s）。而"12 分钟"是我测的**缓存存活**时间，不是**延迟**条件 —— §9 把两件事混成了一条。

正确表述应是：**热进程 + 配额未饱和时同 thread 连续 turn 约 2.2–2.5s；配额饱和时 2.9–4.5s；新 thread 首轮 8.2s（未饱和）/ 18–22s（饱和）。**

#### 严重-4 · §14「配额 | 中」应为「高」

见阻断-1。这是可测量的资源约束，不是"用户使用习惯"。当前"残余：用户使用习惯"把一个**账户已经 2.4× 超速**的事实推给了用户。

#### 严重-5 · §5.3 关掉了 inject 出口，但 E1 失败时没有替代路径

§5.3 把 `thread/inject_items` 默认关闭（理由：模型读取注入结果不稳定），而超时分支是「`turn/interrupt` + 明确报错」—— **报错不是路径**。

⇒ **如果 E1（pragma 遵守率）不过，工具路由没有任何可用实现。** 我 R2 提的「25 s 截止 + interrupt + revert + inject」正是这条备用路径，但 §5.3 已经把它关了。E1 是一扇没有后备的门。

#### 严重-6 · §13 E3 与评审过程抢同一个窗口

E3 要"等窗口重置"，但窗口刚在 `04:42:16 UTC` 重置，6.4 分钟就烧到 24% —— 因为 4 个评审 agent + lead 都在跑 codex 探针。**E3 必须在没有任何其他探针运行时做**，否则测的是评审噪声。计划里没有这条约束。

#### 严重-7 · §7.3 推荐的 `account/rateLimits/read` 会失败，且端点已变

**已验证**。今天第一次调用返回：

```
{"code":-32603,"message":"failed to fetch codex rate limits: error sending request for url (https://chatgpt.com/backend-api/wham/usage)"}
```

随后 3 次成功。§7.3 写"必须用 `account/rateLimits/read`（免费）"，但**没写失败兜底** —— 而这正是配额条的数据源。

**而且端点变了**：REPORT-auth §2.2 记的是 `/api/codex/usage`，现在打的是 `/backend-api/wham/usage`。这是协议漂移的又一证据，应进 §14 的"语义漂移"清单（schema 上看不出来）。

### 一般 / 建议

| # | 节 | 问题 |
|---|---|---|
| 1 | §7.1 | "零工具 9,535" 与我的实测 **9,475** 差 60 token（0.6%）。三行来自三个不同探针，应标注来源 |
| 2 | §10 | **没算辅助调用成本**。`session-title` 每会话一次 one-shot ephemeral thread ≈ +3,587（前缀热）/ +9,475（冷）。10 会话/天 = 额外 8–21 点/天 |
| 3 | §14 | "排期 \| 中 \| M2/M3 已按 2 倍修正" 不准确：M0 0.5d **低于**我 R1 的 1d 估计；M4 2.5d 是我 1.5d 的 1.67 倍 |
| 4 | §5.2 | pragma 证据 n=2 且两次用**同一个 trivial prompt**（`await tools.dsh_a({x:"1"})`）。日志确认 `usageFlushes=0`（`review-glm2-pragma.log`、`review-glm2-pragma2.log`），机制成立，但**遵守率未知**。§13 E1 的门控是对的，§5.2 应标弱证据 |
| 5 | §3.3 | `cacheWriteTokens` 分支未闭合。codex 的 `cacheWriteInputTokens` 实测恒为 0。若报 `undefined`，`normalizeUsage` 走 `totalTokens` 分支（OK）；若报 `0`，`dsh-token-meter/src/turn-usage.ts` 的 `exactPrompt !== knownPrompt` 会 `return undefined` **丢整条 usage**。§3.3 只写了 `cacheReadTokens` 的条件 |
| 6 | §12 | M1 验收"多轮对话有记忆（持久 thread）"没定义怎么验；"token 计量非零且与实际相符"的"实际"没有对账基准 |
| 7 | §15 | `probe/reference/dsh-llm-mock-adapter.ts` 存在（2,145 B），但我在 0.3.0 复核里指出官方包**声明了精确版本 peer 且无 engines**，与 §11 第 7 条「不在 `dependencies` 里声明 `@deepseek-ai/*`」的边界需要对齐（§11 第 11 条说只放 `peerDependencies`，是对的） |

---

## 三、MASTER.md 写错或写过头的地方

| 节 | 现状 | 应改为 |
|---|---|---|
| **§5.5** | "agent loop 不再理会 adapter 的 `systemPromptUpdate` 声明" | **事实错误**。`dsh-agent-loop/src/agent.ts:692,697,703` 仍读它并写 `request/context`；`dsh-llm-deepseek/src/listing.ts:43,193` 仍按模型声明。改为："`SystemPromptMessageSource` 带 `complete?`/`reset?`/`sections?`（`dsh-llm/src/message.ts:54-61`），但 `systemPromptUpdate` 仍是活契约 —— 需先决定我们声明 `'in-history'` 还是留空" |
| **§7.1** | 三行并列成表 + "约 0.21 token/字符" | 标注两行来自不同 schema 形状（446 vs 1,689 字符/工具，97 vs 311 token/工具）；系数改为拟合值 **Δ ≈ 514 + 0.179×chars**；补一句"真实 DSH 工具集未测" |
| **§7.1** | "零工具 9,535" | 我的实测是 **9,475**（`cached 5,888`）。标注来源 |
| **§7.2** | "445k billable" 与 "5.9 点" 并列 | 两者来自不同假设（A vs B）。在 E3 出结果前统一用一个，并注明"5.9 点 = 28,135/4,768（假设 B）；按 445k 算是 6.32 点（假设 A）" |
| **§9** | "热 thread 2.2s（需同 thread 且间隔 ≤12min）" | 条件写错。2.2s 取决于进程热度 + 配额未饱和，与 thread 缓存无关。实测 100% 配额下紧接 turn 4.5s、6 分钟间隔后 4.2s。12 分钟是缓存存活，不是延迟条件 |
| **§10** | "可以日常使用，是新的止损点" | 加前提："仅当替代用户在 CLI 的用量时成立；账户周配额已无余量（24.1h 用 35%），净增用量会 3 天内打满" |
| **§10** | v1.0 成本只算主路径 | 补 `session-title` 的 one-shot 成本（+3,587 或 +9,475 未缓存 / 会话） |
| **§14** | "配额 \| 中 \| 残余：用户使用习惯" | 改为 **高**，残余改为"账户已 2.4× 超速，本路由不能净增用量" |
| **§14** | "排期 \| M2/M3 已按 2 倍修正" | 不准确。M0 0.5d 低于我 R1 的 1d；M4 2.5d 是 1.67×。改为"M2/M3 按 2 倍、M4 按 1.7 倍、M0 未上修" |
| **§5.2** | pragma 一行作为机制陈述 | 标 n=2、同 prompt、遵守率未知（§13 E1 的门控保留） |
| **§7.3** | "必须用 `account/rateLimits/read`（免费）" | 补失败兜底（实测会 `-32603` 打到 `/backend-api/wham/usage`），并把端点变更记入语义漂移清单 |

---

## 四、计划可行性

### 4.1 工时：14.5–16.5 天与我的算术一致，不算乐观

我 R1 的估计是 11–13 天（M0 1d / M1 0.5d / M2 4–5d / M3 3–4d / M4 1.5d / M5 1d）。差异拆解：

| 段 | MASTER | 我 R1 | 差 | 评价 |
|---|---|---|---|---|
| E | 1.5 d | — | +1.5 | 新增，我 R1 没算，合理 |
| M0 | 0.5 d | 1.0 d | **−0.5** | 偏乐观（自检固化 + 骨架 + 名字预校验 + `--experimental` 哈希） |
| M1 | 2 d | 0.5 d | +1.5 | MASTER 的 M1 是完整聊天路由，我 R1 的 M1 只是辅助调用，合理 |
| M2 | 4–5 d | 4–5 d | 0 | 一致 |
| M3 | 3–4 d | 3–4 d | 0 | 一致 |
| M4 | 2.5 d | 1.5 d | +1.0 | 合理（配额条要处理 credits 溢出） |
| M5 | 1 d | 1 d | 0 | 一致 |
| | **14.5–16.5** | **11–13** | **+3.5** | **MASTER 的数字与我的算术一致** |

**结论：不算乐观，但 M0 偏紧。**

### 4.2 最可能爆的一段：M2（4–5 天）

理由：M2 是唯一**同时**依赖三个未验事实的阶段 —— pragma 遵守率（E1）、并行收齐时机、挂起期中止 —— 而 §5.3 已经关掉了备用路径（严重-5）。E1 不过 ⇒ M2 无解，不是延期而是**改方案**。

次可能：**E（1.5 天）**，因为 E3 与评审过程抢窗口（严重-6），且 E1/E2 各要跑多次真实 turn，会进一步污染 E3 的测量。

### 4.3 验收判据

- **M2 的「长工具路径零 exec 让出（`tokenUsage` 下发次数 ≤ 1 次）」是这份计划里最好的一条判据** —— 可机器断言，且 `review-glm2-pragma.log` 证明 pragma 生效时 usage 是在**应答后**才下发（`+104.37s item/completed` → `+104.38s usage flush #1`），所以 ≤1 是对的。
- M1 的「多轮对话有记忆」缺验证方法；「token 计量与实际相符」缺对账基准。
- M1 的「配额条显示正常」需要补一条：**`account/rateLimits/read` 失败时的显示**（严重-7）。

### 4.4 依赖顺序

E → M0 → M1 的顺序是对的（E3 决定聊天路由撑不撑得住，M0 是零成本自检）。但 **E1/E2 依赖 M0 的自检产物**（`--experimental` schema + 名字规则），而计划把 E 排在 M0 之前 —— E1/E2 需要真实 turn，真实 turn 需要一个能跑的最小 adapter。**E1/E2 应排在 M0 之后、M1 之后**，只有 E3 可以独立前置。这是一处顺序倒置。

---

## 五、如果只能改三处

### 1. 把 v1.0 的定位从「日常可用」改成「把你在 CLI 里会做的对话搬进 DSH」

**具体改法**（§10 / §16 / §14）：

- §10 的 v1.0 描述加一句：**"本路由是替代 CLI 用量，不是新增用量。账户周配额已无余量（实测 24.1h 用 35%，2.9 天耗尽），净增会 3 天内打满。"**
- §14 把「配额」提到 **高**，残余从"用户使用习惯"改为"账户已 2.4× 超速"。
- M1 加一条硬护栏验收：**侧栏在 `secondary.usedPercent` 的 1 小时增量 > 3 点时显示告警**（今天实测 1 小时约 18.75 点，正常 CLI 用量约 30 点/小时，所以 3 点/小时的阈值只能抓异常尖峰，抓不住正常使用 —— 更实际的做法是**显示"本周已用 X%，按当前速率约 N 天后耗尽"的线性外推**）。
- 文档/UI 明确写：这条路由**不省钱**，它只是把同一份订阅额度搬到 DSH 里用。

### 2. 先测真实 DSH 工具集的 schema 大小，再定「5.9 点」

**具体改法**（§7.1 / §7.2）：

- 写一个零配额探针：把 DSH 真实 `options.tools` 的 JSON 字符数打出来（可以先从 `dsh-tool-*` 源码抽出 `name`/`description`/`parameters`，或在一个真实 DSH 会话里 hook `ctx.llm`），再跑一次 `0 工具 vs 真实工具集` 的 `thread/start` + 1 turn 对比。
- 成本：**半天，一次 turn（~10–30k token）**。
- **收益**：§7.2 的"每个新 thread 5.9 点"、§9 的"工具集变化 5.9 点"、§10.1 的 UI 标注"每次新会话约消耗 6% 的 5 小时额度"全部依赖这个数。当前 28,135 来自 1,689 字符/工具的合成集，真实 DSH 工具可能只有 1/3 —— **UI 上那句 6% 可能是 2%**。这个数字直接决定 v1.1 该不该做。
- 顺手把 §7.1 的表改成标注来源与 schema 形状，系数改为拟合值 `Δ ≈ 514 + 0.179×chars`。

### 3. 给工具路由留一条 E1 失败时的备用路径，并把 E1/E2 排到 M1 之后

**具体改法**（§5.3 / §12 / §13）：

- §5.3 把 `thread/inject_items` 从「默认关闭」改成「**默认关闭，但保留为 E1 不达标时的分支**」，并写清备用路径：`item/tool/call` → `deadlineAt = now + 25s` → 超期则 `turn/interrupt` → `thread/revert {beforeTurnId}` → 下次 `stream()` `thread/inject_items` 重建尾部 + `turn/start`。25s < exec 默认 30s 让出点，所以模型拿不到控制权。
- E1 的判据从「pragma 遵守率」改成可判定的：**「5 种自然语言任务里 ≥4 种在代码首行写了 `yield_time_ms` pragma，且挂起 60s 期间 `tokenUsage` 下发次数为 0」**。不达标就切备用路径，而不是把 v1.1 停掉。
- §12 把 E 拆开：**E3 留在最前**（它独立、且决定聊天路由），**E1/E2 移到 M1 之后**（它们需要真实 turn + 自检产物）。这同时缓解严重-6 的窗口争抢。

---

## 附录 · 本轮实测

| 项 | 值 | 来源 |
|---|---|---|
| 现在 | `2026-12-13T04:44Z` | — |
| primary 窗 | 起点 `04:42:16Z`（2.5 分钟前），8%→24% / 6.4 min = **2.5 点/分钟** | 7 次免费 `account/rateLimits/read` |
| secondary 窗 | 起点 `2026-12-12T04:38:36Z`（24.1h 前），**35%** ⇒ 100% @ 68.9h = **2.87 天** | 同上 |
| credits | 35,169.90（13.7h 前 35,383.83；12-10 36,439.24） | 同上 |
| `rateLimits/read` 失败 | `-32603 failed to fetch ... /backend-api/wham/usage`（第 1 次失败，随后 3 次成功） | 同上 |
| 干净历史基线 | 12-12：167 分钟烧 84% = **0.50 点/分钟**（我的探针只占 4–5 点） | `probe/logs/*.ndjson` |
| 0 工具新 thread | **9,475** in / 5,888 cached / 3,587 uncached | 我的 `/tmp/tools_cost.mjs` |
| 60 合成工具 | **28,135** in / 0 cached | 同上 |
| 30 合成工具 | 12,385 in / 0 cached（13,381 字符，446 字符/工具） | `probe/scripts/95-tools-cost.mjs` |
| 缓存存活 | 6 min 99.5% / 12 min 99.9%；热步 36–144 uncached | 我的 `/tmp/cache_ttl.mjs` |
| 饱和配额下的 turn 延迟 | 紧接 4.5s / 6min 间隔 4.2s / 再 6min 2.9s | 同上 |
| pragma | 2/2 遵守，`usageFlushes=0` | `probe/logs/review-glm2-pragma*.log` |
| `systemPromptUpdate` 仍活 | `agent.ts:692,697,703` + `dsh-llm-deepseek/src/listing.ts:43,193` | 源码 |
| DSH 工具描述字符串粗估 | 16 个 `dsh-tool-*` 包共 42,168 字符（高估，含非 schema 字符串） | 源码扫描 |
