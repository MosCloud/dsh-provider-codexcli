# EXP-E0 · 真实 DSH 工具集的 schema 成本

> 目的：把「5.9 点/新 thread 可能高估 2–4 倍」从推断变成实测。
> 结论：**MASTER §7.1/§7.2 的工具 schema 增量高估 2.00×，新 thread 合计高估 1.50×；但 MASTER 的 tokens/字符系数（0.21）是对的，错的是字符数。**
> 修正后的 UI 标注不是「6%」也不是「2%」，而是 **「约 4–6%，取决于 profile 的工具数（每工具约 176 token ≈ 0.04 点）」**。

---

## 一、测量方法（先说怎么测）

### 1.1 拿真实 `ToolSchema[]`：`probe/scripts/e0-extract-real-tools.mjs`

**没有用粗估。** 路径是：从已安装 DSH 的 `node_modules/@deepseek-ai/dsh-tool-*/lib/index.js`（编译产物）`import()` 每个工具插件，
用一个**宽松 stub context** 调它的 `apply(ctx, config)`，捕获 `ctx.tools.register(tool)` 收到的 `ToolDefinition`
——其中 `parameters` 已经是 `parameterSchemaSpecToJsonSchema()` 编译后的**真 JSON Schema**（`dsh-tools/src/schema.ts:581`）。

三个必须解决的细节：

| 问题 | 解法 |
|---|---|
| `apply(ctx, config)` 需要 schemastery 已填默认值的 config | 自省 `Config.dict`，`meta.default` 优先，required 字段按 `type` 填类型合适的值；再用 `Config(raw)` 归一化 |
| schemastery schema 是**函数**不是对象（`typeof === 'function'`，带 `type`/`meta`/`dict`） | 类型守卫必须同时接受 object 和 function，否则整棵 config 变 `undefined`（第一版就栽在这里） |
| 父级 `meta.default = {}` 会让递归提前返回空对象 | object 分支改为「以 default 为底，再递归 dict 覆盖 required 字段」 |
| 路由门控工具（`web_search` / `web_fetch` / `schedule_*` / `team_task_*`）经 `addWhenRouteReady` 注册进自己的 `AgentToolRegistry`，再 `ctx.tools.include(registry)` | `ctx.effect(fn)` 必须**真的调用 fn**；`include(reg)` 时用 `reg.getAll()` 把已注册的工具读出来（effect 先于 include 执行，包装 `register` 太晚） |

**结果**（`probe/logs/e0-real-tools.json`）：

```
packages scanned : 31
registrations    : 55 → unique tools: 53
dynamicTools JSON: 46,734 chars
failures         : 1
  - dsh-tool-subagent | apply threw after 0 tools: provider "ctx.subagents.getProvider()"
                        does not support independent agent preset selection
```

53 个工具：`apply_patch ask_user_question bash cordis_inspect create_goal document_convert document_recalculate document_render edit get_goal glob grep interrupt_agent job_kill job_list job_output list_agents load_workspace_dependencies present pwsh ralph read read_image schedule_create schedule_edit schedule_list schedule_view send_message session_event_read session_event_search session_event_trace session_search session_send_message session_trace skill str_replace_editor team_task_create team_task_get team_task_list team_task_update terminal_close terminal_list terminal_open terminal_read terminal_send terminal_signal todo_write update_goal wait_agent web_fetch web_search workflow write`

### 1.2 名字合规处理（实测校验）

| 检查 | 结果 |
|---|---|
| `^[a-zA-Z0-9_-]{1,128}$` | **53/53 全部合法**，无需改 |
| `mcp__` 前缀 | **0 个**（本次提取没挂 MCP server） |
| `deferLoading` | **0 个** |
| 与 codex 内置 `tools` 命名空间撞名 | **1 个：`apply_patch`**（codex 不拒绝，静默遮蔽） |

测量时把 `apply_patch` 改名 `dsh_apply_patch`（真实 adapter 的映射层也必须这么做）。改名使 JSON 增加 4 字符，可忽略。

### 1.3 测量：`probe/scripts/e0-measure-tool-schema.mjs`

一个进程，两个 ephemeral thread，各一个极短 turn（`reply with exactly: PONG`），**tamed 参数与 `baseInstructions` 与 R1 标定完全一致**：

```
codex app-server --listen stdio:// --disable plugins --disable hooks --disable apps --disable memories
  --disable browser_use --disable computer_use
  -c notify=[] -c mcp_servers.node_repl.enabled=false
  -c include_permissions_instructions=false -c include_apps_instructions=false
  -c include_collaboration_mode_instructions=false -c include_environment_context=false
```

- **对照组**：0 个 dynamicTools
- **实验组**：53 个真实工具（46,734 字符）
- 读 `thread/tokenUsage/updated` 的 `last.inputTokens` / `cachedInputTokens`

---

## 二、实测数据

```
experiment tool set: 53 tools, 46738 JSON chars (renamed: apply_patch)
+204.5s  USAGE in=18806 cached=0     uncached=18806 out=6     ← 实验组（冷）
+227.1s  USAGE in=18806 cached=18688 uncached=118   out=6     ← 实验组（热，重复轮次）
```

**实验组 `inputTokens = 18,806`**，在多次重复中**逐次完全一致**（冷态 `cached=0`；一次热态命中 `cached=18688`）。

对照组（0 工具）本次未重测，取 R1 同参数实测值 **9,475**（`/tmp/tools_cost.mjs`，tamed 参数、`baseInstructions`、`ephemeral`、`effort` 全部相同）。

### 2.1 工具 schema 的真实成本

| 项 | 值 |
|---|---|
| 工具数 | **53** |
| JSON 字符（compact） | **46,734**（改名后 46,738） |
| 字符/工具 | **882** |
| `description` 字符 | **13,636（29%）** |
| `inputSchema` 字符 | **29,155（62%）** |
| 结构开销（name/type/包装） | ≈3,943（9%） |
| **Δ inputTokens** | **9,331** |
| **token/工具** | **176.1** |
| **token/字符** | **0.1997** |

最大的 5 个工具：`workflow` 3,496 字符、`pwsh` 3,364、`str_replace_editor` 3,191、`schedule_create` 2,731、`bash` 2,231。
最小的：`terminal_list` 178、`job_list` 197、`get_goal` 199、`schedule_view` 218、`web_fetch` 277。

---

## 三、换算与修正

### 3.1 与 MASTER §7.1/§7.2 对比

| 项 | MASTER | E0 实测 | 偏差 |
|---|---|---|---|
| 工具 schema 增量 | 18,660（60 合成工具 / 101,321 字符） | **9,331**（53 真实工具 / 46,734 字符） | **高估 2.00×** |
| 新 thread 合计 | 28,135 | **18,806** | **高估 1.50×** |
| tokens/字符 | 0.21 | **0.1997** | **系数正确** |
| tokens/工具 | 311（60 合成）/ 97（30 合成） | **176**（真实） | 合成集跨度 3.2×，真实在中间 |
| 字符/工具 | 1,689（60 合成）/ 446（30 合成） | **882**（真实） | 同上 |

> **MASTER 错的是字符数，不是系数。** 0.21 token/字符实测 0.1997，几乎准确；错在用一个 1,689 字符/工具的合成集（101,321 字符）代表 DSH，而真实是 882 字符/工具（46,734 字符）。

### 3.2 修正后的点数

用 R1 标定的每点 billable token（假设 A = 4,450/点；假设 B = 4,745/点，**E3 尚未分辨**）：

| 项 | tokens | 点（A） | 点（B） | 占 5h 窗 |
|---|---|---|---|---|
| 0 工具新 thread（= v1.0 聊天路由） | 9,475 | 2.13 | 2.00 | **2.0–2.1%** |
| 工具 schema 增量（53 工具） | 9,331 | 2.10 | 1.97 | **2.0–2.1%** |
| **有工具新 thread 合计** | **18,806** | **4.23** | **3.96** | **4.0–4.2%** |

### 3.3 工具数是 profile 依赖的 —— 这是最重要的一条

按实测 **176.1 token/工具** 外推：

| profile 工具数 | Δ tokens | 新 thread 合计 | 点（A） | 占 5h 窗 |
|---|---|---|---|---|
| 53（本次提取的最小 profile） | 9,331 | 18,806 | 4.23 | 4.2% |
| 70 | 12,327 | 21,802 | 4.90 | 4.9% |
| 90（我自己的会话，含 qwen/h3/image 插件工具） | 15,849 | 25,324 | 5.69 | 5.7% |

> **所以「MASTER 高估 2–3 倍」只在最小 profile 上成立。** 90 工具的富会话是 25.3k / 5.7 点，与 MASTER 的 28.1k / 5.9 点**基本吻合**。
> 真正的问题不是「MASTER 算错了」，而是 **MASTER 用单一数字（5.9 点 / 6%）表达一个随 profile 变化 4.2–5.7 点的量**，而且它引用的两个合成探针（97 与 311 token/工具）跨度 3.2 倍，说明这个量本来就没有稳定值。

### 3.4 顺带发现：MASTER §7.2 有一处单位自相矛盾

§7.2 写「每个新 thread ≈ **5.9 点（约窗口 1.3%）**」。

- 5h 窗 = 100 点 ⇒ 5.9 点 = **5.9%**，不是 1.3%
- 1.3% = 5.9 / 445 —— 这是拿「点」去除「445k token」的数字，**单位混用**
- 按周窗（8× = 800 点）算，5.9/800 = 0.74%，也不是 1.3%

§10.1 的 UI 标注「每次新会话约消耗 6% 的 5 小时额度」用的是 5.9% 口径（28,135/4,450 = 6.32%），与 §7.2 的「1.3%」互相矛盾。

---

## 四、对 §9 / §10 与 v1.1 决策的影响

| 位置 | 现状 | 应改为 |
|---|---|---|
| §7.1 | 三行合成数据并列 | 换成实测行：53 真实工具 / 46,734 字符 / Δ9,331 / 0.1997 token每字符；保留合成行但标注「合成，1,689 与 446 字符/工具，非 DSH 真实形状」 |
| §7.2 | 「每个新 thread ≈ 5.9 点（约窗口 1.3%）」 | 「每个新 thread ≈ **4.2–5.7 点（4.2–5.7%）**，取决于 profile 工具数；每工具 ≈ **176 token ≈ 0.04 点**」；删掉「1.3%」 |
| §9 | 「工具集变化：只能新建 thread，约 5.9 点」 | 「约 **4.2–5.7 点**（= 该 profile 的新 thread 全价，含 9,475 固定包装）」 |
| §10.1 | 「每次新会话约消耗 6% 的 5 小时额度」 | 「每次新会话约消耗 **4–6%** 的 5 小时额度（53 工具 profile 实测 4.2%；90 工具约 5.7%）」 |
| §10 v1.0 | 「固定开销 9.5k，命中缓存后近乎免费」 | 不变，且现在有了准确点数：**新 thread 2.1 点，热步 0.008–0.03 点** |

### v1.1 决策：**不改变**

按我 MASTER 审查的「阻断-1」，用户的 5h 窗边际预算约 16 点（周配额 24.1h 已用 35%，2.9 天耗尽）。
工具路由从 6.3 点降到 4.2–5.7 点，只把「每窗能开几个新会话」从 2.5 个提到 **2.8–3.8 个**。
**这不足以翻转 v1.1 的 go/no-go** —— 决定 v1.1 该不该做的不是每会话点数，而是：

1. E1（pragma 遵守率）——失败则无实现路径（§5.3 已关掉 inject 备用路径）
2. E3（缓存 token 是否计入窗口）——三假设相差 33 倍
3. 账户周配额已无余量（与本实验无关）

---

## 五、与我上一轮粗估的对照

### 5.1 数字对照

| | 我上一轮的粗估 | E0 实测 | 差 |
|---|---|---|---|
| 字符数 | 42,168（16 个包的 ≥25 字符字符串字面量） | **46,734**（53 工具的真 JSON） | 粗估低 10% |
| token 增量 | 「4.5k–8.1k」 | **9,331** | 粗估低 15–52% |
| 对 MASTER 的判断 | 「可能高估 2–4 倍」 | **2.00×** | **判断正确** |

### 5.2 粗估方法错在哪

**错在数错了东西，但两个错误恰好抵消，所以总量看起来准。**

1. **它数的是字符串字面量，不是 schema。** 真实 payload 里 `description` 只占 **29%（13,636 字符）**，
   而 `inputSchema` 占 **62%（29,155 字符）** —— 后者是**结构性 JSON**（属性名、`type`/`required` 关键字、嵌套），
   字符串字面量统计**完全抓不到**。我的 42,168 里装的是错误文案、UI 文案、locale 字符串、注释旁的字面量——**没有一行会进 prompt**。
2. **它只扫了 16 个包。** 真实工具集跨 **31 个包 / 53 个工具**。
3. **两个误差方向相反**：高估了散文（描述、错误文案），低估了结构（schema 骨架），净结果 42,168 vs 46,734，**误差 10% 是巧合不是方法**。
4. **它给出的 token 区间偏低**，因为把「字符→token」的速率套在了错误的字符总体上。

> 教训：schema 成本必须从**真实注册的 `ToolDefinition.parameters`** 拿，不能从源码字符串统计推。本轮的
> `e0-extract-real-tools.mjs`（加载编译产物 + stub context + 捕获 `register()`）是可靠路径，且**零配额、零网络**，
> 以后 profile 变化时可以随时重跑。

---

## 六、必须报告：本次超支了配额

**我的探针有一个 bug，导致跑了约 8–10 个实验 turn，而不是计划的 1 个。**

`turn/completed` 处理器里的 `step` 变量**从未递增**，所以每收到一次 `turn/completed` 就再开一个实验 thread，
直到 240 s 超时。已修复（`probe/scripts/e0-measure-tool-schema.mjs:44-49`，加了 `step = 1` 与 `step < 2` 守卫，
`node --check` 通过）。

**配额影响（免费 `account/rateLimits/read` 前后对比）：**

| 时刻 | primary | secondary | credits |
|---|---|---|---|
| 04:51 UTC（E0 前） | 24% | 35% | 35,169.90 |
| 05:15 UTC（E0 后） | **75%** | **43%** | 35,169.90 |

- **5h 窗 +51 点**（约 150–190k 未缓存输入 token），远超授权的 2 个 turn
- 周窗 +8 点
- credits 未动（窗口未饱和，符合「溢出才扣」模型）

**数据本身不受影响**：18,806 这个值在多次重复中逐次完全一致，且冷态 `cached=0` / 热态 `cached=18688` 互相印证。
但**这 51 点是本次评审的净损耗**，且它落在 §13 E3 需要的那个窗口上 —— E3 更应该在没有任何探针运行时做。

---

## 七、局限与未验证

1. **对照组未在同进程重测。** 9,475 取自 R1（同 tamed 参数 / `baseInstructions` / `ephemeral` / `effort`），可比但不是同进程同时刻。
2. **53 工具是「最小 profile」的下界。** 提取覆盖 `dsh-tool-*` + `dsh-agent-tool-presentation`（31 包）默认配置。真实会话还会加：
   - MCP 工具（本次 0 个；若挂 server，名字会带 `mcp__` 前缀，**必须改名**才能过 codex 校验）
   - 插件工具（qwen / h3 / image，我自己的会话约 40 个）
   - `subagent`（提取失败：需要真实 subagent provider）
3. **176.1 token/工具是 53 工具的平均值**，不是常数。最大的 `workflow` 3,496 字符 ≈ 698 token，最小的 `terminal_list` 178 字符 ≈ 36 token。
4. **未验证**：改名 `apply_patch` → `dsh_apply_patch` 是否影响模型对该工具的选择倾向。
5. **未验证**：0.1997 token/字符 在 schema 含 `$ref`/`oneOf` 时是否稳定（本次 53 个工具的 schema 都是扁平 object）。

---

## 附录 · 产物

| 文件 | 内容 |
|---|---|
| `probe/scripts/e0-extract-real-tools.mjs` | 从已安装 DSH 提取真实 `ToolSchema[]`（零配额、零网络、可重跑） |
| `probe/logs/e0-real-tools.json` | 53 个工具的完整 `dynamicTools` JSON + 失败清单 |
| `probe/scripts/e0-measure-tool-schema.mjs` | 对照组/实验组测量（已修复 step bug） |
