# 独立审查 · codex-protocol-prober

> 审查对象：`docs/MASTER.md`（471 行）。我的视角：**codex 协议断言复核**。
> 我 2026-12-12 写过 `probe/REPORT-codex-protocol.md`，那份报告有 3 处后来被推翻
> （"工具不支持增删"／"9.6k 固定开销"／"TS 绑定故意省略"）。本轮我用同样的实测标准
> 重跑，并且**只信我自己这次跑出来的字节**；别人的历史抓包（`probe/logs/review-*`）
> 我只当"待复核的线索"，每条都标注了自己是否复现。
>
> 本轮新增探针（可重跑，注入 `probe/scripts/`）：
> - `a2-review-master-dynamictools.mjs` —— **零推理**：dynamicTools 名字规则 / 内置名遮蔽 /
>   settings 可变性 / experimentalApi 门控（全程不 `turn/start`，不花配额）
> - `a3-review-master-longhold.mjs` —— 1 个 turn：pragma + 300s 挂起，测暂停—恢复的**上界**
> - `/tmp/agentsprobe.mjs`（一次性）—— cwd 里的 `AGENTS.md` 是否进 prompt（零推理）
> - 生成器对比：`generate-json-schema`/`generate-ts` 带与不带 `--experimental`

---

## 一、结论（一句话 + 是否签字）

**技术主体是对的：NDJSON 帧、`dynamicTools` 只在 `thread/start`、`item/tool/call` 反向请求、
`exec-<uuid>` code-mode、暂停—恢复可用（我实测 pragma + 300s 挂起后应答仍能完成）——
这五条我都独立复现了。真正的问题不是"能不能跑"，而是**有一个没人设计过的数据完整性缺口**：
工具步在协议层拿不到 usage，会让 DSH 整轮 token 计量静默变 `undefined`；另外 §6 名字层有
三处事实错误，其中两处会让 DSH 自己的能力静默消失。**

**签字结论：签字，同意进入实现——但附两个硬前置，且 M2 不得在前置完成前开工：**

1. **E5（工具步 usage 来源）必须先于 M2**，并按其结论改写 §12 的 M2 判据（见 B1/B2）；
2. **§6 名字层从"拒绝"改为"统一改写"**，否则这个 provider 下 MCP 工具恒为空、4 个 subagent
   工具静默撞名（见 S2/S3）。

v1.0（聊天路由）不受上述任何一条影响，**可以立刻开工**：一步一轮、usage 在 `turn/completed`
前必到（我 12-12 抓包：usage `20,512ms` / completed `20,604ms`），B1 打不到它。

---

## 二、发现的问题（按严重度）

### 阻断

#### B1. 工具步拿不到 usage ⇒ DSH 整轮 token 计量静默失效（§3.2 + §3.3 + §5.3 的交叉缺陷）

MASTER §3.2 规定 `usage` 必须出现在 `finish` 之前，§3.3 只讨论了"`inputTokens` 含 cached
导致双算"，但**没有讨论"这一步根本没有 usage"**。而这正是暂停—恢复主路径的必然结果。

实测（`probe/logs/review-glm2-pragma.log`，pragma + 75s 挂起）：

```
+29.32s item/tool/call dsh_a {"x":"1"}
+29.36s HOLDING 75000 ms
+104.36s during hold: usageFlushes=0      ← 挂起期间零次 tokenUsage 下发
+104.37s item/completed dynamicToolCall status=completed
+104.38s usage flush #1: in=16926 out=33  ← 只有应答之后才有 usage
```

原因在协议层：`thread/tokenUsage/updated` 是**模型请求结束时**才发的，而挂了待应答
dynamic tool call 的那个请求此时还开着。所以 adapter 在"上抛 tool-call + finish"这一刻，
手里**没有**这一步的 usage。

**我本轮第一手复现（附录 C）**：pragma + 挂起 **300s** 期间 `usageFlushes=0`，那条
`USAGE in=9663` 是在我发出应答后 **10ms** 才到，紧接着 turn 完成。挂起 300s 都拿不到，
说明这不是"下发延迟"，是"请求尚未结束"。

DSH 侧后果（`dsh-token-meter/src/turn-usage.ts`，行号为我本地读到的实际位置）：

- `L243-247`（`assistant/message` 分支）：`const sample = event.data.usage ?? streamUsage(event.data.stream)`
  → 无 usage 则 `sample === undefined`；
- `L248`：`if (!closeOpen(messageRoute(...))) invalid = true`，而 `closeOpen()` 在
  `state.sample === undefined` 时返回 false（`L187`）；
- `L299`：`return invalid || !sawEnd || ... ? undefined : aggregateAttempts(attempts)`
  → **整轮** usage 变 `undefined`，不是"这一步为 0"，是"这一轮没有数值"。

即：**只要有一轮里出现过工具调用，这一轮的所有 token 计量都会消失，且无报错。**
v1.0（聊天路由，一步一轮）不受影响——我 12-12 的抓包里 usage 在 `turn/completed` 前 92ms 就到
（`20,512ms` vs `20,604ms`），单步轮次是安全的。受害的是整个 v1.1。

MASTER 里没有任何一节解决"工具步的 usage 从哪来"。这不是笔误，是设计空白。

**必须补的判据**：工具步结束后，该 turn 的 `deriveTurnTokenUsage` 必须返回非 undefined。
可行解只有两条，都要在 E 阶段定：(a) 用 `thread/tokenUsage/updated.total` 的**累计差值**
（`total` 在两次下发间单调，`last` 才是本步）合成工具步的 usage；(b) 接受该步无 usage 并
在 DSH 侧绕过——但 DSH 是黑盒，绕不过去。所以实际只有 (a)。

#### B2（原判"严重"，因判据不可证伪而升为阻断级判据缺陷）§12 M2 的验收判据在 B1 面前失效

M2 判据写"**长工具路径零 exec 让出（用 `tokenUsage` 下发次数断言：一次 DSH step ≤ 1 次）**"。
但实测 pragma 路径下这一 step 的下发次数是 **0**，`0 ≤ 1` 通过。也就是说该判据同时接受
"没有让出"和"完全没有 usage"，正好把 B1 放过去。

应改为两条可证伪的断言：
1. 挂起期间 `turn/moderationMetadata` 增量 = 0（这是"没有额外模型请求"的直接证据；
   实测 pragma 75s 挂起 = 2 次总数，无 pragma 660s = 3 次）；
2. 该 turn 结束后 `deriveTurnTokenUsage` 非 undefined，且 `uncachedInputTokens > 0`。

### 严重

#### S1. §5.4 "`ThreadResumeParams` 无重声明字段" —— 事实错误

用 `--experimental` 生成的绑定（`/tmp/cx-ts-exp/v2/ThreadResumeParams.ts`）里，
resume **有** `baseInstructions?: string | null`、`developerInstructions?: string | null`、
`config`、`cwd`、`model`、`sandbox`、`permissions`（共 19 个字段）。
`ThreadForkParams` 同样有 `baseInstructions`/`developerInstructions`/`config`。
只有 **`dynamicTools` 在 resume/fork 里都不存在**（这是真的，见 §6 复现）。

影响：§5.4 的标题"工具集与系统提示在 thread 级不可变"对**工具集**成立，对**系统提示**不成立
（只是"未验证生效"）。这直接牵连 §5.5 的折叠/增量方案：如果 resume 带 `baseInstructions`
能生效，那么"系统提示每次变化就重建 thread"的成本放大链根本不成立，§5.5 的复杂度可以砍掉一半。
→ 应该改成"仅 `dynamicTools` 不可变；`baseInstructions` 在 `thread/resume`/`thread/fork`
可重声明，**效果未验证**"，并把"resume 换指令是否生效"变成 E 阶段的一个零成本实验
（resume 不触发推理，只需一次 turn 验证）。

#### S2. §6.2 内置名清单不完整；且"遮蔽"与"命名空间"的判据没写清

我用 §6.2 的方法（把候选名当 dynamicTool 名声明，看 `thread/start` 是否静默接受）跑了 23 个名字，
**全部 `OK`**。MASTER 列的 9 个确实都静默接受 ✅，但同样静默接受的还有：

```
wait, sleep, list_agents, send_message, spawn_agent, interrupt_agent,
followup_task, request_user_input_async, send_message_to_user_async,
list_agent_models, update_plan, read_file, clock.sleep(被字符集拒)
```

不过"静默接受"≠"会被遮蔽"。原生工具表是**带命名空间**的（我 12-12 的 `additional_tools` 抓包）：

```
functions:      exec, wait, request_user_input_async, send_message_to_user_async, list_agent_models
clock:          sleep
collaboration:  followup_task, interrupt_agent, list_agents, send_message, spawn_agent, wait_agent
mcp__cua_repl:  js, js_reset
```

dynamicTool 的调用回调里 `namespace: null`（我本轮实测），说明它落在**默认/扁平**位置。
所以真正确定会撞的是 `functions` 那一组：**`exec`、`wait`、`request_user_input_async`、
`send_message_to_user_async`、`list_agent_models`**——MASTER 只列了 `exec`，漏了 4 个。
而 `collaboration.*`、`clock.*` 那组（DSH 恰好也在用 `wait_agent`/`send_message`/`list_agents`/
`interrupt_agent` 这几个名字）是否真的互相遮蔽，取决于 codex 是否把 dynamicTool 拍平进同一层——
**这一点没人验证过，MASTER §14 也承认"谁覆盖谁未验证"**。既然如此，就不该靠一张手写清单去防。

顺带修正：§6.2 的 `clock__curr_time` 是猜的归一化形式。真实原生名是 `clock.sleep`；
而 `clock.sleep` 当 dynamicTool 名**会被字符集校验直接拒绝**
（`dynamic tool name must match ^[a-zA-Z0-9_-]+$`）。它既不是"静默遮蔽"也不是"可声明"，
是第三类：**根本声明不出来**。

#### S3. §6.1 / §11.3 把 `mcp__` 处理成"拒绝"，等于关掉所有 MCP 工具

DSH 侧 `dsh-mcp-client/src/tools.ts:155-161`：

```ts
export function publicToolName(serverName, rawName) {
  const joined = `mcp__${serverName}__${rawName}`
  ...
}
const MAX_PUBLIC_NAME_LENGTH = 64
const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/g
```

即 **DSH 的 MCP 工具名 100% 以 `mcp__` 开头**。我实测 codex 对这些名字的反应是
`dynamic tool name is reserved: mcp__server__search`（整条 `thread/start` 被拒）。
所以 §6.1 的观察是对的，但 §11.3 的策略"名字映射层：**拒绝** `mcp__` 前缀与内置名"会导致
**这个 provider 下永远没有 MCP 工具**——静默的能力缺失，比遮蔽更难发现。

正确做法是**改写**而不是拒绝：`mcp__<server>__<tool>` → `mcp_<server>_<tool>`（超 128 或
冲突时加 8 位 hash 后缀，与 DSH 自己的 `publicToolName` 同构），保留反查表。
拒绝只应发生在改写后仍与内置名/彼此冲突时。

#### S4. §5.2 第二行"扣住 180 秒 → `status: completed`（605s 仍存活）"——抓包里没有这个实验

`probe/logs/` 里带 `HOLDING` 的只有 4 份：`hold`（660s）、`hold75`（75s）、`pragma`（75s）、
`pragma2`（45s）。**没有 180s 的**。真实的三组数据是：

| 实测 | 结果 |
|---|---|
| 75s 挂起后应答（`hold75`） | `turn/completed completed`，正文 "DONE" ✅ |
| 75s 挂起 + pragma（`pragma`） | 完成，挂起期间零额外请求 ✅ |
| 45s 挂起 + pragma（`pragma2`） | 完成 ✅ |
| **660s 挂起后应答（`hold`）** | 应答后 **没有观察到 `turn/completed`**；脚本自己打 `TIMEOUT`（`+677.22s`，应答后 0.2s 即判定） |
| 并行两个调用只答一个（`parallel` V2） | 客户端等到 180s 仍无 `turn/completed` |

"605s 仍存活"是真的（`thread/read` 在 605s 仍是 `{"type":"active"}`），但那一轮**最终没完成**。
把"存活"写成"completed"，把另一个实验的 75s 结论写成 180s，是把两件事合并了。

`hold` 的手工判定本身也不可靠（应答后 0.2s 就判 TIMEOUT，等于没等）。**所以挂起上界至今是
未知的**，而 §5.3 的整个主路径都压在这个上界上。我补了中间点：**pragma + 300s 挂起 → 应答 → 正常完成**
（附录 C），所以结论应写成"≥300s 可用，上界在 300–660s 之间未知"。

#### S5. §5.2 第四行"exec **默认 30s** 让出" —— 这个 30s 没有观测支撑，而且让出不是等间隔

- `config/read`（免费 RPC）返回的生效配置里 **没有** `default_exec_yield_time_ms`
  （`code_mode: null` 时不展开），所以从配置面拿不到这个默认值；
- 无 pragma 的 660s 挂起里，模型请求发生在 **+48s / +174s / +477s**（`turn/moderationMetadata`
  共 3 次、`tokenUsage` 3 次），间隔是 **+126s、+303s**——是退避，不是 30s 周期；
- 首次 +48s ≈ 30s yield + ~18s 模型延迟，与"30s"**不矛盾**，但只是推断。

→ 标 `可推断`，并且**代码里不要写死 30s**：判据要用 `moderationMetadata` 增量，不要用时间常数。

#### S6. §4.1 "服务端接受 **197** 个方法，TS 绑定只声明 113 个"

我复现出来的数字（都可以重跑）：

| 来源 | 数量 |
|---|---|
| `generate-ts`（默认，非实验）`ClientRequest` | **113** ✅ 与 MASTER 一致 |
| `generate-json-schema`（非实验）`ClientRequest` | **110** |
| `generate-json-schema --experimental` `ClientRequest` | **194** |
| TS 里有、schema 里没有的旧方法 | **3**：`getAuthStatus`、`gitDiffToRemote`、`getConversationSummary` |
| 194 + 3 | **197** ← MASTER 的数字只能这样拼出来 |

`getAuthStatus` 我调通了；`gitDiffToRemote` 返回业务错误（`failed to compute git diff…`）而不是
`-32601`，`getConversationSummary` 返回参数校验错误（`Invalid request: data did not match any
variant of untagged enum GetConversationSummaryParams`）——三者都能路由到 handler，所以
"197"作为**客户端可发起的请求方法数**是站得住的。

但这句话有两个定义问题：(a) 197 只数**客户端→服务端**，不含 10 个服务端→客户端请求
（§4.4 自己列了 10）和 88 个通知；(b) `--experimental` 影响的是**代码生成**，
运行时的开关是 `initialize.capabilities.experimentalApi`——我实测不带该能力时，
`thread/settings/update`/`thread/sample`/`project/list`/`collaborationMode/list`/`mock/experimentalMethod`
全部返回 `... requires experimentalApi capability`。这句"自检必须带 `--experimental`"
容易让人以为加个 CLI flag 就够了，实际**两处都要**（§11.1 有写，但 §4.1 应点名）。

数字本身还有个更省的用法：**用它做启动期自检的哈希基线**。495 个 schema 文件（`find -type f`，
非空 333）是可复现的，MASTER §14 说"schema 哈希自检"但没说哈希什么——应写死"495 文件 / 194 方法 /
84 个实验专属方法"三个数。

#### S7. §7.1 的 9.5k 地板是有前提的，而 §4.2 的启动参数没有包含那两个前提

我的独立复现：`零工具` 线程 `inputTokens 9,475 / cachedInputTokens 5,888`，与 MASTER 的
`9,535 / 5,888` 相差 0.6%（差异来自 `-c instructions=` 文案长度），**表是可信的**。

但地板成立要两个条件，MASTER 只写了其中一个：
1. 关掉插件/hook/apps/memories（§4.2 ✅ 已列）；
2. **cwd 里不能有 `AGENTS.md`**，且 `$CODEX_HOME/AGENTS.md` 要小。

第 2 条我实测：`cwd=/tmp/dsh-review-agents`（内含 2,356 字节 `AGENTS.md`）时
`thread/start` 返回

```json
"instructionSources": ["/Users/zbw/.codex/AGENTS.md", "/tmp/dsh-review-agents/AGENTS.md"]
```

也就是说 **DSH 会话目录里的 `AGENTS.md` 会作为 user 角色指令进 prompt**。默认上限
`project_doc_max_bytes = 32768`（`config/read` 实测），最坏情况 ≈ +8k token/thread，
直接把 9.5k 地板抬到 17k+。更要紧的是**语义**：§5.5 辛苦折叠的 DSH 系统提示后面，会紧跟一段
仓库自带的 `AGENTS.md`，两者冲突时模型听谁的没有定义——这是 prompt 注入面。

修法一行：§4.2 的启动参数加 `-c 'project_doc_max_bytes=0'`，并把 cwd 指到无 `AGENTS.md`
的专用目录（我实测该 key `=0` 确实能让 `instructionSources` 只剩 `$CODEX_HOME/AGENTS.md`）。

### 一般 / 建议

- **G1 §4.3 交叉引用错**：`thread/tokenUsage/updated` 那行写"见 §5.4"，应为 §5.2/§5.3。
- **G2 §4.3 表缺两类通知**：`thread/sample/textDelta`（`{requestId, delta}`，是 `thread/sample`
  唯一的流式通道，做标题/压缩必须处理）与 `item/plan/delta`。
- **G3 §5.4 的论据可以更强**：`thread/settings/update` 不仅"类型里没有 dynamicTools"，
  我把 `dynamicTools`/`baseInstructions`/`config` 塞进去它**返回 `{}` 静默忽略**——
  和 §5.3 警告 `inject_items` 的"返回 OK ≠ 校验通过"是同一个陷阱。这条写进去比现在的措辞有力。
- **G4 §6.1 漏了两条实测规则**：**重名直接拒**（`duplicate dynamic tool name: dup`），
  空名拒（`must not be empty`）；另有 `type:"namespace"` 变体可用（namespace spec 实测 OK），
  所以 `deferLoading` 不是"一律不要透传"，而是"要透传就得包 namespace"。
- **G5 注释精度**：`128` 是含边界的（128 OK、129 拒；错误文案 `must be at most 128 characters`）。

---

## 三、MASTER.md 写错或写过头的地方（节号 + 应该怎么改）

| 节 | 现在写的 | 应该是 | 强度 |
|---|---|---|---|
| §4.1 | 服务端接受 197 个方法 | 194（`--experimental` schema）+ 3 个旧方法 = 197 个**客户端请求**方法；另有 10 个服务端请求 + 88 个通知；运行时门控是 `capabilities.experimentalApi`，不是 CLI `--experimental` | 已验证 |
| §4.1 | `generate-json-schema` 333→495 文件 | ✅ 正确（`find -type f`：333/495；顶层是 39/45） | 已验证 |
| §4.3 | tokenUsage "见 §5.4" | 见 §5.2/§5.3；并新增 `thread/sample/textDelta` | 已验证 |
| §5.2 行 2 | 扣住 180s → completed（605s 存活） | 75s→completed；**300s→completed（本轮新增）**；660s→未观察到恢复且判定不可靠；**"180s" 这个实验点不存在** | 已验证 |
| §5.2 行 4 | exec 默认 30s 让出 | "首次让出 ≈ 30s（推断），之后按 +126s/+303s 退避；判据用 `moderationMetadata` 增量，别用时间常数" | 可推断 |
| §5.4 | `ThreadResumeParams` 无重声明字段 | resume/fork **有** `baseInstructions`/`developerInstructions`/`config`；只有 `dynamicTools` 三处都没有 | 已验证（绑定） |
| §5.4 | `thread/settings/update` 无 dynamicTools | 该方法本身是实验方法；塞 `dynamicTools` 会**静默忽略并返回 `{}`** | 已验证 |
| §6.2 | 9 个内置名 | 21 个都能静默声明；确定同命名空间会撞的是 `functions` 组 5 个（MASTER 只列了 `exec`）；`collaboration.*`/`clock.*` 是否遮蔽**未验证**，所以别用手写清单；`clock__curr_time` 实为 `clock.sleep`，且它因字符集**声明不出来** | 已验证（声明层）/ 未验证（遮蔽层） |
| §6.1/§11.3 | 拒绝 `mcp__` 前缀 | 改写（`mcp_<server>_<tool>`）+ 反查表；拒绝=关掉全部 MCP 工具 | 已验证 |
| §7.1 | 零工具 9.5k 是地板 | 9.5k 成立 ✅，但前提是 cwd 无 `AGENTS.md` 且 `project_doc_max_bytes=0`；否则 +最多 ~8k | 已验证 |
| §9 | 做不到清单 | 补：工具步无 usage（B1）；`ephemeral:true` 不能 resume/fork（`no rollout found`）；`thread/sample` 继承整窗（实测一词样本 `inputTokens 22,110`），不可用于 session-title；有效上下文 **258,400**（=272k×95%），不是 272k；`turn/settings/update` 受 `step_model_switching` 功能位门控，不是 experimentalApi | 已验证 |

---

## 四、计划可行性（工时/顺序/验收判据）

**顺序是对的，且 v1.0 先行的判断正确**：聊天路由一步一轮，完全绕开 B1/S1/S4 三个坑，
2 天能出一个能用的东西，止损点设得合理。

**E 阶段少两个实验（+0.5–1 d，能省下 M2 的 4–5 d 返工）**：

| # | 实验 | 为什么必须 |
|---|---|---|
| **E4** | **挂起上界**：只补 600s 一档（300s 我已验证通过，见附录 C） | 75s/300s 都行、660s 判定不可靠，所以上界在 300–660s 之间未知；这决定 DSH 侧"tool 超时 > N 秒就禁用暂停—恢复"这个阈值写多少 |
| **E5** | **工具步的 usage 从哪来**：一次工具调用，检查该 turn 的 `thread/tokenUsage/updated.total` 累计差值能否还原本步 | 这是 B1 的唯一出路；不做就等于把 M2 建立在 `deriveTurnTokenUsage → undefined` 上 |
| E1 改 | pragma 遵守率要**同时**记录"模型有没有把 pragma 写在代码首行"和"挂起期间 moderationMetadata 增量" | 只看遵守率不看出让，等于只测了一半 |
| E2 保留 | inject 可靠性 | ✅ 我复现了 `inject_items` 对 `{type:"nope"}` 返回 `{}`，§5.3 的判断成立 |

**验收判据要改两处**（见 B2、以及 M1）：
- M2 的"≤1 次 tokenUsage" → 改成"挂起期间 moderationMetadata 增量 = 0"+"该 turn usage 非 undefined"；
- M1 的"token 计量非零且与实际相符"要加一句"与 `thread/tokenUsage/updated.total` 对得上"，
  否则 §3.3 的减缓存映射错了也看不出来（错法只有一种表现：**全 0**）。

**工时**：`E+M0+M1 = 4 d` 可信；`M2 4–5 d` 在 B1 未解前不可信（要先设计 usage 合成 + 挂起上界
封装，保守 +2 d）；`M3 3–4 d` 偏乐观——§5.5 的折叠/增量是方案里唯一**协议零支持**的部分
（没有任何方法能改 thread 的指令），历史漂移对账压在它上面，建议 5 d 起。

---

## 五、如果只能改三处

1. **把 B1 当阻断问题解掉，并写进 §12 判据。**
   工具步没有 usage → `deriveTurnTokenUsage` 整轮 undefined（`turn-usage.ts:248,299`）。
   加 E5，定下"用 `tokenUsage.total` 累计差值合成工具步 usage"的口径，把 M2 判据从
   "≤1 次下发"换成"挂起期间 moderationMetadata 增量 = 0 + 该 turn usage 非 undefined"。

2. **§6 名字层从"拒绝"改成"统一改写"。**
   所有 DSH 工具出站前加 `dsh_` 前缀（MCP 用 `mcp_<server>_<tool>`），保留反查表；
   deny-list 不手写，改为**启动时从 `additional_tools`（native 工具表）生成**——这样
   `wait`/`list_agent_models`/`request_user_input_async` 这类这次漏掉的会自动进清单，
   也不用去猜 `collaboration.*` 到底遮不遮。
   同时把 §5.4 改成"仅 `dynamicTools` 不可变，`baseInstructions` 在 resume/fork 可重声明（效果待验）"。

3. **§4.2 的启动/建 thread 参数补齐三项实测有效的开关**：
   `-c 'project_doc_max_bytes=0'`（挡掉仓库 `AGENTS.md` 注入 + 最多 32 KB 的隐形开销）、
   `-c 'mcp_servers.node_repl.enabled=false'`（砍掉 ~7.9 KB 的 deferred namespace 文本）、
   `capabilities.experimentalApi: true`（否则 84 个方法全不可用）。
   并把 cwd 固定到无 `AGENTS.md` 的专用目录。

---

## 附录：本轮实测原始数据

### A. dynamicTools 校验规则（`a2-review-master-dynamictools.mjs`，零推理）

```
name-with-dot        ERR dynamic tool name must match ^[a-zA-Z0-9_-]+$ to match Responses API: my.tool
name-empty           ERR dynamic tool name must not be empty
name-128chars        OK
name-129chars        ERR dynamic tool name must be at most 128 characters to match Responses API: aaa…
name-mcp__prefix     ERR dynamic tool name is reserved: mcp__foo
name-mcp__srv__tool  ERR dynamic tool name is reserved: mcp__server__search
deferLoading-no-ns   ERR deferred dynamic tool must include a namespace: dsh_defer
duplicate-names      ERR duplicate dynamic tool name: dup
namespace-spec       OK
builtin:exec         OK        builtin:apply_patch    OK     builtin:web_search   OK
builtin:wait         OK        builtin:sleep          OK     builtin:list_agents  OK
builtin:send_message OK        builtin:spawn_agent    OK     builtin:interrupt_agent OK
builtin:followup_task OK       builtin:update_plan    OK     builtin:read_file    OK
builtin:clock.sleep  ERR dynamic tool name must match ^[a-zA-Z0-9_-]+$ …
```

settings/可变性：

```
thread/settings/update model            OK {}
thread/settings/update +dynamicTools    OK {}          ← 静默忽略
thread/settings/update +baseInstructions OK {}         ← 静默忽略
turn/settings/update                    ERR turn settings updates require the step_model_switching feature
thread/inject_items {type:"nope"}       OK {}          ← 复现 MASTER §5.3 的判断
thread/sample                           ERR sample source must be a persistent root thread
thread/resume / thread/fork（ephemeral） ERR no rollout found for thread id …
```

门控（不带 `experimentalApi`）：

```
thread/settings/update   ERR thread/settings/update requires experimentalApi capability
thread/sample            ERR thread/sample requires experimentalApi capability
project/list             ERR project/list requires experimentalApi capability
mock/experimentalMethod  ERR mock/experimentalMethod requires experimentalApi capability
getAuthStatus            OK  {"authMethod":"chatgpt","authToken":null,"requiresOpenaiAuth":true}
```

### B. cwd 里的 `AGENTS.md` 会进 prompt（零推理）

```
plain cwd with AGENTS.md+CLAUDE.md  instructionSources= ["~/.codex/AGENTS.md","/tmp/dsh-review-agents/AGENTS.md"]
project_doc_max_bytes=0             instructionSources= ["~/.codex/AGENTS.md"]
cwd without any project doc         instructionSources= ["~/.codex/AGENTS.md"]
```

### C. 长挂起（`a3-review-master-longhold.mjs`，pragma + 300s）

**结论：pragma + **300s** 挂起 + 应答 → turn 正常完成（`status=completed`，正文 `DONE`），
挂起期间 **0 次 usage 下发、0 次额外模型请求**。所以"暂停—恢复"的窗口 **≥300s 已被证实**，
DSH bash 默认 5 min 的工具在这一档是安全的。**

```
+20.54s item/started dynamicToolCall dsh_echo
+20.54s TOOL-CALL callId=exec-4d3549ed-0ad9-4b00-8220-c5f0043304f7 tool=dsh_echo namespace=null args={"text":"hello"}
+20.54s HOLDING 300000 ms
+320.54s RESUME answering callId=exec-4d3549ed-… heldFor=300000 ms
+320.55s item/completed dynamicToolCall status=completed success=true
+320.55s USAGE in=9663 out=35 cached=0          ← 挂起 300s 期间一次都没有，应答后 10ms 才有
+327.50s item/started agentMessage
+327.62s TURN/COMPLETED status=completed error=null
+327.80s OUTCOME completed status=completed text="DONE" resumed=true flushesDuringHold=0
```

两个副产品，都很重要：

1. **B1 在这里被第一手证实**：整整 300s 挂起期间 `usageFlushes=0`，那条 `USAGE in=9663` 是在
   我发出应答之后 10 毫秒才到。也就是说"挂着待应答工具调用的那一步"**在协议层根本没有 usage 可拿**，
   不是"下发得慢"，是"请求还没结束"。adapter 在上抛 tool-call 的那一刻没有东西可发。
2. `callId` 形态 `exec-<uuid>`、`namespace: null`、`tool: dsh_echo` 与团队历史抓包一致；
   `moderationMetadata` 本次未见于日志尾部，但 `USAGE` 恰好 2 次（挂起前 1 次 + 应答后 1 次），
   与"挂起期间零额外请求"一致。

**仍未测的只有 600s 一档**，而唯一一次 660s 实验（`review-glm-hold.log`）的判定不可靠
（应答后 0.2s 就判 TIMEOUT，等于没等）。E4 因此可以缩小为"只补 600s 一次"，成本半天。

### D. 我这轮没有独立复现、只能引用他人抓包的断言

| 断言 | 出处 | 我的判断 |
|---|---|---|
| 并行两个工具同毫秒下发、必须全答 | `logs/review-glm-parallel.log`（+15.29s 两条同刻，callId 均 `exec-…`） | 可信：日志里有两条独立 callId 与各自 completed；V2 只答一个则永不完成 |
| `dynamicTools` 实际走 `functions.exec` code-mode，`callId=exec-<uuid>` | `logs/review-glm-codemode.log`、`logs/review-glm-hold.log` | 可信，与我的 E4 抓包一致（见 C） |
| 窗口打满时首 token 18–22s、热 thread 需间隔 ≤12min | 未找到可复现的抓包 | **未验证**：`config/read` 里 `thread_unload_delay_secs: null`，取不到 12min 的来源 |
| `ordinaryUsageAllowed:false` 仍 200 OK、credits 静默扣 | 他人配额实验 | **未验证**（我今日只读到 `usedPercent 91/30`、`credits.balance` 仍在），属配额域，不在我的视角内 |
