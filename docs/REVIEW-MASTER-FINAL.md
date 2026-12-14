# 七路独立审查 · 裁决终稿

> 审查对象：`docs/MASTER.md`
> 参与者：GLM-5.4 / GLM-5.3 / Kimi-K3.1-Pro / MiniMax-M4 / dsh-llm-architect / codex-protocol-prober / auth-risk-analyst
> 方式：七路**独立**审查，互不参考；主评审人逐条复核并裁决
> 结论：**MASTER 有 10 处事实错误、12 处设计缺口、5 处计划问题，须订正后再实现**

---

## 0. 签字状态汇总

| 审查者 | v1.0 | v1.1 |
|---|---|---|
| codex-protocol-prober | **签字** | **不签字** |
| rev-glm（GLM-5.4） | **签字** | 有条件签字 |
| auth-risk-analyst | **签字** | 不签字（M2 按现文） |
| dsh-llm-architect | 有条件 | 有条件 |
| rev-glm53（GLM-5.3） | 有条件 | 有条件 |
| rev-minimax | 有条件 | 有条件 |
| rev-kimi | **不签字** | **不签字** |

**读法**：v1.0（无工具聊天路由）方向无争议，修完事实错误即可开工；
**v1.1（工具路由）是分歧核心** —— 两个最懂协议的审查者（prober、auth）明确不签字，
理由都指向同一个未解问题：**工具步拿不到 usage 会让 DSH 整轮计量静默失效**。

---

## 1. MASTER 的事实错误（必须订正，按节号）

这些不是"可以改进"，是**写错了**。每条都有至少一位审查者给出源码或实测证据，我逐条复核。

### E1 · §5.4 `baseInstructions` 不是 thread 级不可变 —— **我写错了**

我写"`baseInstructions` 只在 `thread/start` 生效"。实测 schema（`probe/codex-schema/v2/`）：

| 方法 | 属性数 | `baseInstructions` | `dynamicTools` |
|---|---|---|---|
| `thread/start` | 29 | ✅ | ✅ |
| `thread/resume` | 19 | ✅ | ❌ |
| `thread/fork` | 24 | ✅ | ❌ |

GLM-5.4 进一步实测：**用 fork 更换指令后，新 thread 按新指令作答、历史保留、命中 7,552 token 缓存。**

⇒ **只有 `dynamicTools` 是 start-only。** 这条错误连带影响 §5.5（系统章节方案）
和 §10（重建成本）——系统提示变化可以走 `thread/fork` 换提示保历史，**不必然重建**。

### E2 · §5.5 机制表述错误（两位审查者独立指出）

我写"agent loop 不再理会 adapter 的 `systemPromptUpdate` 声明"。

真相：`systemPromptUpdate` **从来没有运行时投影**（只有 `toolUpdate` 有，见 `dsh-llm/src/index.ts:1106`）；
`agent.ts:692-703` 仍读取它、放进 `requestContext`、变化时写 `request/context`；
官方 adapter 仍在消费它（`dsh-llm-deepseek/src/listing.ts:43,193`、`pi-ai/src/adapter.ts:504-512`）。

**正确表述**：多条 system 消息原样交给 adapter，**分隔与折叠是 adapter 自己的职责**。
⇒ 我的"包成 `<system-reminder>`"方案结论对，**但推导理由是错的**，必须重写。

### E3 · §6 `mcp__` 应当"改写"而不是"拒绝" —— 策略性错误

`publicToolName`（`dsh-mcp-client/src/tools.ts:156`）**恒以 `mcp__` 开头**：

```ts
const joined = `mcp__${serverName}__${rawName}`
```

⇒ 若按 MASTER §6.2 的"主动拒绝内置名"顺带把 `mcp__` 也拒掉，
**这个 provider 下永远没有 MCP 工具**。
正确做法：`mcp__<server>__<tool>` → `mcp_<server>_<tool>`（单下划线）或统一 `dsh_` 前缀。

### E4 · §6.2 内置名清单不准，且"拒绝"不是正确策略

- **`apply_patch` 确实被遮蔽**（GLM-5.4 实测：DSH 的同名工具零调用，模型答 "FAILED"）
- **`web_search` / `wait_agent` 实测没有被遮蔽** —— 内置的是命名空间形式 `web__run`、`collaboration.*`
- 清单取决于 codex 配置，**会过期**；prober 测出 21 个可静默声明的名字，
  MASTER 只列了 9 个，确定的同命名空间冲突还漏 `wait`/`list_agent_models`/
  `request_user_input_async`/`send_message_to_user_async`
- `clock__curr_time` 实为 `clock.sleep`，**因字符集限制根本声明不出来**

⇒ 正确做法：**给所有 DSH 工具统一加前缀重命名 + 返回时反向映射**，
deny-list 改为启动时从 `additional_tools` 自动生成，不要手写。

### E5 · §6.2 后果说重了

我写"绕过审批层直接写文件"。实际在 `sandbox: read-only` 下，原生补丁调用**失败**；
真实后果是 **DSH 的工具静默不可达**（模型以为成功、实际什么都没发生）。
这仍然严重，但不是"绕过审批"。

### E6 · §6.3 "字符集问题不可能发生"只对 MCP 工具成立

DSH 自带的非 MCP 工具（`bash`、`read`、`apply_patch`…）不走 `publicToolName`，
字符集与长度预校验仍然必要。

### E7 · §7.1 的"0.21 token/字符"是错的拟合

MiniMax 复核我的三行数据：30 工具/446 字符每工具 → **97 token/工具**；
60 工具/1,689 字符 → **311 token/工具**，差 3.2 倍。
真实拟合是 **Δ ≈ 514 + 0.179 × chars**，且**真实 DSH 工具集的 schema 大小从未测过**。

⇒ §7.1 的三行是"两种合成形状"，不是一条缩放曲线。

### E8 · §7.2 单位不一致

"445k billable" 用的是假设 A（4,450/点），"5.9 点" 用的是假设 B（4,768/点）。
按其自身的 445k 算应为 **6.32 点**。而 §13 的 E3 正是要分辨 A/B/C 三个假设
（相差 33 倍）——**在 E3 出结果前不该发布固定比例**。

### E9 · §9 "热 thread 2.2s 需间隔 ≤12min" 方向写反

12 分钟是**缓存存活**的边界，不是**延迟**的条件。
MiniMax 实测：100% 配额下紧接 4.5s / 6min 后 4.2s / 又 6min 后 2.9s —— 间隔几乎不影响延迟。

### E10 · §14 "57% 未绑定" 算反了

197 个方法中 113 个已绑定 ⇒ **未绑定 43%**，不是 57%。

### E11 · §4.1 "197 vs 113" 混淆了两个门控

197 = 194（带 `--experimental` 的 schema）+ 3 个仅 TS 的旧方法，只数客户端请求；
**运行时门控是 `capabilities.experimentalApi`，不是 CLI 的 `--experimental`**。
两者是不同机制，MASTER 混为一谈。

---

## 2. 设计缺口（MASTER 没写或写反）

### D1 · 两条路由必须两个 adapter 实例（**会静默串号**）

官方文档第 9 条 MUST 明写：`LlmRuntime` 只在历史 provider 与目标 provider
**注册到同一个 adapter 实例**时才传 `replayState`。
同一实例承载两条路由 ⇒ chat 路由沉淀的 `{threadId}` 会被交给工具路由，
而工具集 thread 级不可变 ⇒ 拿无工具 thread 续跑，模型直接写答案、
**不发 `item/tool/call`、零报错**。

⇒ 一行修复：两条路由注册**两个不同实例**。

### D2 · 工具步拿不到 usage ⇒ 整轮计量静默变 `undefined`（**v1.1 阻断**）

prober 用 300s 挂起第一手实测：

```
+20.54s TOOL-CALL → HOLDING 300000 ms
+320.54s RESUME answering
+320.55s USAGE in=9663 out=35      ← 应答后 10ms 才到，挂起期间 0 次
```

原因：`thread/tokenUsage/updated` 在**模型请求结束**时下发，而挂着待应答工具调用的
请求此时还开着。于是工具步必然**无 usage 结束**，而 MASTER §3.2 要求 usage 在 finish 之前。

DSH 侧后果（`dsh-token-meter/src/turn-usage.ts`）：
`sample === undefined` → `closeOpen()` 返回 false → `invalid = true` → **整轮 usage 变 `undefined`**，
不是"这一步为 0"，是"这一轮没有数值"，且无报错。

⇒ 必须新增 E5 实验，并用 `tokenUsage.total` 累计差值合成工具步 usage。

### D3 · §3.4 漏了官方 9 条 MUST 中的 5 条

官方 `docs/subsystems/llm-streaming.md` 有 "Every adapter MUST obey these" 列表，MASTER 只覆盖 4 条。漏掉的里面两条是**用户可见但日志不报错**级：

- **`CONTEXT_WINDOW_EXCEEDED` 归一** —— 没有它长会话不触发压缩、直接整轮失败
  （而 §7.2 把"压缩 ≈29 点"算进成本模型，**压缩要能发生的前提就是这个码**）
- **`EMPTY_RESPONSE`** —— 零内容 `stop` 必须变成可重试错误，否则落一条静默空 assistant 消息

另漏：`streamIdleTimeoutMs` 看门狗（5 min 默认）、两条合法错误路径（抛 vs `finish{error}`）、
"一次 adapter 调用 = 一次 provider 尝试"（adapter 必须关掉库内重试）。

### D4 · 活动 turn 检测缺失，且 §5.5 的增量投递会踩 §11.4

§11 只说"避免活动 turn 上的 `turn/start`"，没给检测手段；
§5.5 又要求后续系统增量"下次 `turn/start` 发送"。而暂停期间 turn 仍是 active，
`turn/start` 会退化成 steer（实测 `sameTurnId=true`）。

⇒ 需要：常驻分发器按 threadId/turnId 跟踪 `turn/started`/`turn/completed`；
active 时走 `turn/steer {expectedTurnId}`；`turn/start` 返回后断言
`result.turn.id !== previousTurnId`（成本一次整数比较）。

### D5 · 步骤之间的消息在暂停—恢复下会被推迟整整一轮

一个 codex turn 横跨多个 DSH 步骤，**步骤之间没有 `turn/start`**。
系统增量、运行时上下文、用户中途消息都要等这一轮结束才送达。
⇒ 恢复入口应先用 `turn/steer` 送达，再应答挂起的调用。

### D6 · 超时报错之后怎么继续，没有定义

中断时 DSH 可能已执行了工具，而 codex 的 thread 从未见过这些结果。
若继续用同一 thread，**模型会在缺少工具结果的情况下作答且不报错**。
⇒ 最小重建能力必须随 M2 交付，不能排到 M3。

### D7 · §5.3 的保护策略过于激进

现稿：只要漏写 pragma，所有 >30s 的工具步都变成用户可见失败 —— 放大本来不存在的失败率。
GLM-5.4 实测：不带 pragma 的五次长挂起里，**四次让出后模型没有发起新调用或新回答**，
三次应答后正常完成，只有一次在没拿到结果时发起了下一个调用。

⇒ 改成三级处置：
1. 让出后模型只是在等 → 继续挂起，记录额外请求次数
2. 暂停期间出现新工具调用或完成的回答 → 中断并报错
3. 超过绝对时限（< pragma 的 600s）→ 中断并报错

检测信号可用：不带 pragma 时约 31s 出现一次 usage 下发；带 pragma 时 45/75/180s 期间下发次数都是 0。

### D8 · `requestAttestation:false` 缺失（**会挂死 turn**）

§4.4 说要注册 10 类反向请求的默认应答器，但 §11.1 的 `initialize` 参数里
没写 `requestAttestation: false`。不写就会真的收到 `attestation/generate` 反向请求，
撞上"绝不静默"就挂住。

### D9 · `clientInfo.version` 必须跟 codex 版本

UA 括号段是 `(client_name; client_version)`。只设 `name` 会得到 `(codex_exec; 0.3.0)`，
与原生 `(codex_exec; 0.177.3)` 不同。⇒ 必须同时设 `version`，并随 codex 升级同步；
建议自检断言 `initialize.userAgent` 逐字等于预期串。

### D10 · §8.3 "唯一自曝点"是事实错误

auth 用本地 TLS 监听器抓到真包：WSS 升级头**逐行逐序**与 `codex exec` 一致、
`installation_id` 相同 —— 设计前提成立。但有 5 处可辨差异：

| 差异 | 可否修 |
|---|---|
| UA 的 `client_version` 段 | ✅ 补 `version` |
| `x-codex-turn-metadata` 缺 `thread_source` | ✅ 传 `threadSource:"user"` |
| 同字段 `sandbox`/`auto_review_enabled` 反映配置（read-only vs danger-full-access） | ⚠️ 与 §4.2 的 read-only 设计冲突 |
| analytics `rpc_transport: "stdio"` vs `in_process` | ❌ |
| analytics `experimental_api_enabled: true` vs `null` | ❌（且由 §11.1 自己要求） |

⇒ 只能写"**构造上同源，残余 2 处不可修的服务端可见标记**"，不能写"不可区分"。

### D11 · 配额判定手段错

三次采样 `ordinaryUsageAllowed` 全 `true`、`rateLimitReachedType` 全 `null`，
而 credits 从 35943.74 → 35737.85 → **35169.90**。按 §7.3 的判定法，
侧栏会在"正在花钱"时显示正常。

⇒ 正确信号是 **`credits.balance` 的一阶差分**。
另：`account/rateLimits/read` 本身会失败（端点已从 `/api/codex/usage` 变为
`/backend-api/wham/usage`），需要失败兜底。

**我补充一点审查没说透的**：credits 流失不只是"配额溢出"。实测此刻
`ordinaryUsageAllowed=true`、primary 仅 19%，credits 仍在减少 ⇒
**premium/fast 档消耗也会扣 credits**。所以 credits 差分是"花钱"信号，不是"溢出"信号。

### D12 · `AUTH_EXPIRED` 必须不可重试

否则 401 会被默认 5 次重试放大成 refresh 轮换风暴（而 refresh token 是一次性的）。

### D13 · `cacheWriteTokens` 分支未闭合

codex 的 `cacheWriteInputTokens` 实测恒 0。报 `0` 有让
`turn-usage.ts` 的 `exactPrompt !== knownPrompt` **丢整条 usage** 的风险。
⇒ **永不报该字段**（留 `undefined`）。

### D14 · `listModels()` "绝不抛错"是坏策略

DSH 的 catalog 构建明确允许 provider 失败（`dsh-api-settings-controller/src/models.ts:20-71`
把失败放进 `failures`）。"永不抛错"会掩盖失效：返回空数组则选择器静默消失，
返回陈旧缓存则 defaultModel 指向已不存在的模型。
⇒ 缓存优先但 **stale/error 必须显式**，写进 `LlmConfigurableProvider.error`。

### D15 · `purpose` 缺 default 分支

`timeline-report` 已在 `dsh-timeline/src/summary.ts:10-13` 正式声明，
§10 的分流没给它路径。⇒ 设 `default = one-shot`。

### D16 · 类型来源不存在（**M0 阻断**）

`find <安装>/node_modules/@deepseek-ai -name "*.d.ts" | wc -l` = **0**（393 个包全无）。
`dsh-llm` 的 `package.json` 声明 `types: lib/types/index.d.ts`，**该文件不存在**。
⇒ TS 实现**无法对着安装副本类型检查**。三条路：JS+JSDoc / 指向 `src/*.ts`
（`allowImportingTsExtensions`）/ vendor 类型。**必须在第一行代码前决定。**

---

## 3. 计划问题

| # | 问题 | 来源 |
|---|---|---|
| P1 | **M1 验收自相矛盾**：§10 只交付 chat 路由，§12 却要求"两组"模型 | glm53, kimi |
| P2 | **M1 工时低估约一倍**：§5.5 的系统章节折叠、模型目录双源合成都没排进任何里程碑 | glm53 |
| P3 | **M2 验收判据错误**：正常"工具调用 + 最终回答"天然有两次 usage；要求 ≤1 会诱导丢弃最终回答 | kimi, prober |
| P4 | **E1/E2 顺序倒置**：需要 M0 产物却排在 M0 之前；只有 E3 能独立前置 | minimax |
| P5 | **v1.0 "日常可用"缺前提**：账户周窗 24.1h 已用 35% ⇒ 2.87 天打满，用户已在 **2.4× 可持续速率**上 | minimax |
| P6 | **E1 试验强度不足**：只跑 5 种任务、一两个工具，无法代表真实负载 | rev-glm |
| P7 | **M0 0.5d 不够**：须含类型决策 + 移植官方 wire/run | architect, glm53, minimax |
| P8 | **M3 的"不崩"允许重复 user、重复工具、错上下文通过** | kimi |

---

## 4. 七路共同确认的好消息

### G1 · 官方参考实现就在本机

`~/.dsh/profiles/desktop/node_modules/@deepseek-ai/dsh-subagent-codex`（v0.2.2-rc.5，1,280 行源码）：

- `wire.ts`（711 行）：**"The shared JSON-RPC transport owns framing and request correlation"**，
  直接 `import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'`
- 调用的正是我们计划的 RPC：`initialize`/`thread/start`/`turn/start`/`turn/interrupt`
- 处理的正是四类反向请求，并有 `unattendedDecision()` 的"未知即 decline"策略
- 自带 `CodexWireFailureFacts` 错误分类（`limit`/`access-policy`/`service`/`transport`/`product-error`/`invalid-result`/`unknown`）
- `run.ts`（439 行）：通过 `createRequire().resolve('@openai/codex/package.json')`
  **锁定自带 codex 二进制**，经 `ctx.subprocess` spawn

⇒ **M0 从"从零手写"变成"移植 + 改写"，这大幅降低风险。**
它也解决了"codex 版本守卫"这个我原本认为无解的问题——**pin 依赖即可**。

### G2 · 打包依赖规则有官方答案

官方包把 `dsh-sdk-protocol`/`dsh-brand`/`schemastery`/**`@openai/codex`** 放 `dependencies`，
只把服务接口包（`dsh-llm`/`dsh-session`/`dsh-subagent`/`dsh-subprocess`/`dsh-timeout`）
放 `peerDependencies`。**MASTER §11 的"一律只放 peer"是错的。**

### G3 · 代码模式可压

`-c 'project_doc_max_bytes=0'` **实测有效**，能阻止 `cwd` 里的 `AGENTS.md` 进入 prompt。
否则 `instructionSources` 会含 `<cwd>/AGENTS.md`，把 9.5k 地板抬到 **17k+**。

---

## 5. 我的裁决

### 5.1 立即订正（进实现前，约 0.5 天纯文档 + 决策）

E1–E11 全部、D1、D8、D9、D11、D12、D13、D14、D15、D16。

其中 **D16（类型来源）必须先决策**，否则 M0 无法开工。

### 5.2 v1.0 可以开工，但要带三条前提

1. 定位从"日常可用"改为 **"把你在 CLI 里会做的对话搬进 DSH"**（替代用量，不是净增）
2. 侧栏必须显示 credits 一阶差分 + 线性外推（"本周已用 X%，按当前速率约 N 天耗尽"）
3. 验收只验 **chat 一组**，并按 §5.6 重写 oracle

### 5.3 v1.1 暂缓，直到两件事有结论

- **E5（工具步 usage 来源）**：D2 是 v1.1 的阻断，没有合成方案就不该开工
- **E1（pragma 遵守率，加强版）+ E3（配额口径）**：两者任一不达标，工具路由不值得投

rev-glm 给了明确判据，我采纳：
> E1 遵守率低于七成，或 E3 表明缓存 token 全额计入窗口 ⇒ 工具路由不值得投入。

### 5.4 我不同意的两处审查意见

- **kimi 的"不签字"对 v1.0 过严**。它的四条阻断全部落在 v1.1 与验收 oracle 上，
  v1.0 的 chat 路径不受影响。v1.0 修完 §5.6 的 oracle 即可开工。
- **prober 的"§6 一律统一前缀"我认同方向，但代价要算**：所有工具改名意味着
  模型看到的名字与 DSH 文档/技能里的名字不一致，可读性下降。我倾向
  **只对冲突项与 `mcp__` 前缀改写**，其余保持原名——但前提是 deny-list 从
  `additional_tools` 自动生成而非手写。这一点需要在 M0 里实测确认 deny-list 可自动获取。

---

## 6. 修订后的计划

| 阶段 | 内容 | 工时 | 变化 |
|---|---|---|---|
| **D** | 文档订正 + 类型来源决策 | 0.5 d | 新增 |
| **E0** | 测真实 DSH 工具集 schema 大小（一次 turn） | 0.5 d | 新增，决定 6% 还是 2% |
| **E3** | 缓存 token 是否计入窗口 | 0.5 d | 可与 D 并行，但**可能等窗口重置** |
| **M0** | 类型方案落地 + 移植官方 wire/run + 自检固化 | **1 d** | 0.5 → 1 |
| **M1a** | v1.0 happy path | 2 d | — |
| **M1b** | v1.0 契约与故障回归 | 2 d | 新增（kimi 建议） |
| **E1/E5** | pragma 遵守率（加强版）+ 工具步 usage 来源 | 1 d | E1 加强、E5 新增 |
| **M2** | v1.1 工具路由（含最小重建） | **6 d** | 4–5 → 6（D2/D6 计入） |
| **M3** | 历史对账与稳健性 | **5 d** | 3–4 → 5 |
| **M4** | 体验 | 2.5 d | — |
| **M5** | 打包 | 1 d | — |
| | **合计** | **19.5–21 d** | 原 14.5–16.5 |

**v1.0 交付点**：D + M0 + M1a + M1b = **5.5 天**（原 4 天）。
**M2 之后**：6 + 5 + 2.5 + 1 = 14.5 天，且以 E1/E3/E5 达标为前提。

---

## 7. 实验清单（修订）

| # | 实验 | 判据 | 成本 | 可否阻塞 |
|---|---|---|---|---|
| E0 | 真实 DSH 工具集 schema 大小 | 得到 token 数 → 定 §7.1 与 UI 标注 | 半天/1 turn | 否 |
| E1 | pragma 遵守率（**加强版**：30–60 工具、长系统提示、10+ 轮、含一次 ≥180s 挂起） | **≥4/5 任务写 pragma 且挂起 60s 内 `tokenUsage` 下发 0 次** | 1 天 | **是**（v1.1 准入） |
| E3 | 缓存 token 是否计入窗口 | 三假设 A/B/C 之一 | 半天计算 + 可能等窗口 | **是**（连 v1.0 都影响） |
| E5 | 工具步 usage 来源 | 找到可合成方案（`tokenUsage.total` 累计差值） | 半天 | **是**（v1.1 阻断） |
| E4 | 挂起上界补测 600s 一档 | ≥600s 仍可恢复 | 半天 | 否 |
| E2 | inject 出口可靠性 | 若 E1 达标，此实验降为可选 | 半天 | 否 |

---

## 8. 一句话

**七路一致认为技术主体成立，但 MASTER 作为实现依据还不够格**：
10 处事实错误会直接误导实现，其中 §5.4、§6、§7.1、§8.3 四处已经把结论写反了。
**v1.0 修正后可开工（5.5 天）；v1.1 必须先解掉"工具步拿不到 usage"这个阻断，
且以 E1/E3 达标为准入。**
