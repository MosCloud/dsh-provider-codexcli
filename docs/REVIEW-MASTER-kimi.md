# 独立审查 · Kimi

## 一、结论（一句话 + 是否签字）

**不签字进入实现。** 当前 MASTER 同时包含相互矛盾的架构/验收要求、一个保证误伤的 usage 判据，以及若干会把错误上下文与错误工具执行判成通过的测试。先把状态机和验收 oracle 改对，再谈 2 天 M1。

证据强度：除配额实际计费与工时尚属**可推断/未验证**外，下述接口、协议和日志矛盾均为**已验证**。

## 二、发现的问题（按严重度）

### 阻断

#### B1. M2 的“一次 DSH step ≤ 1 次 tokenUsage 下发”是错误判据，正常成功路径反而过不了

- **已验证。** MASTER §12 M2 要求“长工具路径零 exec 让出（一次 DSH step ≤ 1 次）”。但一次正常的“模型发工具调用 → 工具结果回来 → 模型给最终答案”天然有**两次模型请求、两条 usage**。
- 直接反例：`probe/logs/review-glm2-pragma.log:8-13` 在工具结果应答后出现 `usage flush #1`，最终 DONE 后又出现 `usage flush #2`，`flushesTotal=2`，且这是 pragma 零额外请求的成功样本。
- 按现文案，实现只有两条路：丢弃最终回答以凑 ≤1，或隐瞒第二条 usage。两者都是错误交付。
- **改法**：断言“从 `item/tool/call` 到结果应答之间，新增模型请求数为 0”；整个工具步允许并通常应有 2 次。用 `rawResponse/completed` 或上游请求日志计模型请求，不要拿 notification 条数当请求数。

#### B2. v1.0 的“两组模型”与 v1.0 只交付 chat 的架构互相矛盾，M1 还漏测最复杂的辅助分流

- **已验证。** §10 v1.0 只定义 `codex-cli-chat`，工具路由 `codex-cli` 在 v1.1；§12 M1 却要求 `OpenAI (Codex CLI)` 和 `· 聊天` 两组。若两组都出现，要么工具路由提前上线，要么拿一个不可用 route 凑数。
- §10 的辅助调用分流包含 compaction/sample，而 M1 的五条验收没有任何 compaction、sample 或 timeline-report 用例。也就是说，最可能错上下文的部分完全没被验收。
- **改法**：v1.0 只验收 `codex-cli-chat` 一组；v1.1 才出现工具组。M1 增加每种 purpose 的默认 one-shot、compaction 可 sample/不可 sample 的正反用例。

#### B3. “仅前缀严格一致时用 `thread/sample`”目前不可实现为可靠判据，存在静默错压缩上下文路径

- **已验证。** `ThreadSampleParams.expectedTurnId` 指向“loaded source 的最新 turn”，且默认要求已结束（`probe/codex-schema/v2/ThreadSampleParams.json:33-35`）。DSH compaction 的输入却是 system head + 被 shadow 的 surface region + tools（`dsh-compaction-basic/src/summarizer.ts:145-163`）。MASTER 没给 `regionEndSeq → expectedTurnId` 映射，也没给两边完整历史逐项对账算法。
- 仅检查 `expectedTurnId` 或 cachedInputTokens，并不保证 source thread 与 DSH 投影相同：模型切换、route 切换、reset/complete、工具 schema 变化、codex 自发 compaction 都可使其漂移。
- 更严重的是，GLM 已观察 `inject_items` 后的注入项**不会出现在 `thread/items/list`**（`docs/REVIEW-r2-glm.md:145-148`）。所以即使调用 items/list，也看不到全部 model-visible 历史，仅凭该 API 不足以证明“严格一致”。
- **改法**：候选资格必须同时满足：source turn 已结束且就是允许的源前缀末端、thread idle、baseInstructions 与 active system head 等价、dynamicTools 完全相同、DSH options.messages 与独立构建的 codex 历史逐项等价、历史中没有 inject_items。任一未知即回退 one-shot。`sourceTurnId` 返回后还要回读确认与候选相同。
- 验收不应只断言 sample 返回非空或缓存命中；要用早期唯一标记与 retained-suffix 唯一标记证明总结读的是目标 region，并覆盖主动改一字、改工具、reset、fork、active turn、曾 inject 的负例。

#### B4. 活动 turn 的检测手段缺失；§5.5 的增量注入会直接踩 §11 必避免第 4 条

- **已验证。** MASTER §11 只说“避免活动 turn 上 `turn/start`”，没有给检测步骤。§5.5 又要求后续系统增量“下次 turn/start 发送”。在工具暂停期间，这个 turn 仍是 active，`turn/start` 会退化成 steer。
- 实测 `probe/logs/review-glm-steer.log:15` 明确 `sameTurnId=true`，第二次 start 被打进同一 turn；后续还出现工具 cancelled 和 interrupt。这里没有“重新开了一个 turn”的安全保证。
- **改法**：
  1. 常驻分发器按 threadId/turnId 跟踪 `turn/started` 与 `turn/completed`，先判本地 `turnStatus`，不要用一次 `turn/start input:[]` 探活（空输入也会被拒，见同日志 `:37`）。
  2. active 时，增量输入走 `turn/steer {expectedTurnId}`；需要重开则先 interrupt 并等 interrupted 终态。
  3. `turn/start` 返回后断言 `result.turn.id !== previousTurnId`；相等即视为意外 steer，立刻 interrupt 并进入错误/重建路径。此断言成本只是一次比较，必须把 expectedTurnId 也纳入账本。

### 严重

#### S1. 内置名阻断清单漏了两个真实 DSH 工具，映射层仍会发生静默遮蔽

- **已验证。** MASTER §6.2 有 `list_mcp_resources`，却漏了 `list_mcp_resource_templates` 和 `read_mcp_resource`。这三个名字都存在于 codex 内置 JS 命名空间（`docs/REVIEW-r2-minimax.md:44-56` 的提取结果）。
- DSH 自己确实注册了后两个：`dsh-mcp-resources/src/tools.ts:44-64`。所以它们不是假想冲突，而是当前 profile 就具备的冲突。
- 若内置定义胜出，DSH 的资源模板读取/资源读取静默不可达；若 DSH 定义胜出，codex 内置能力被遮蔽。MASTER 只改前两个名字并不足以证明正确性。
- **改法**：阻断清单补全，并加“执行的是哪一边”验收：调用三个工具，断言 DSH 收到对应 tool result、codex 没有原生 `commandExecution` 或同名内置调用。

#### S2. `listModels()` “读缓存、绝不抛错”会掩盖 catalog 失效并制造假通过

- **已验证。** DSH 的 catalog 构建明确允许 provider 失败：`dsh-api-settings-controller/src/models.ts:20-71` 把失败放入 `failures`，成功 group 为空时才过滤。`isModelInCatalog` 也会原样抛出 catalog failure（`dsh-llm/src/index.ts:733-744`）。
- 所以“绝不抛错”不是契约，而且是坏策略：CLI/catalog 不可用时返回空数组，选择器静默消失；返回陈旧缓存，defaultModel 指向已不存在的模型，下一次请求才失败。
- **改法**：缓存优先但 stale 必须标记；解析失败要进 `LlmConfigurableProvider.error`/catalog failures，同时保留可用缓存。选择器显示“目录陈旧/不可用”，不要装作正常。至少对 chat route 做一次真实请求，证明 catalog 与 `model/list` 当前返回一致。

#### S3. `purpose` 开放集列了 `timeline-report`，最终分流却把它漏了；且没有默认分支

- **已验证。** `dsh-timeline/src/summary.ts:10-13` 正式声明 `timeline-report`。其子任务为空时会携带 main task 的 system/messages（`:67-76`）；有子任务时改用独立 style 与单个 user message（`:77-81`）。两条路径都需要保留相应 system/messages 形状。
- MASTER §10 只列 session-title/auto-review/compaction，没给 timeline-report 或其它未来 purpose 的默认路径。实现者只能猜。
- **改法**：`default = one-shot`，timeline-report 明确走 one-shot；只有满足 B3 全部资格时才允许 compaction sample。不要为每个新 purpose 再添加隐式 fallthrough。

#### S4. 系统增量/用户中止时，adapter 可能在 generator 已结束后才收到事件，现有“interrupt 即无残留”验收太弱

- **已验证。** DSH 在 assistant stream 已终结后才执行工具（`dsh-agent-loop/src/agent.ts:523-579`）。此时没有运行中的 generator 在推进；若 adapter 只把 `options.signal` 当迭代取消源，codex pending RPC 就无人处理。MASTER 的 M2 只写“turn 被 interrupt，无残留”。
- **改法**：pending 状态必须属于 session/turn 常驻账本；调用时保留 `options.signal` 并注册 abort listener，同时监听 session turn/end/disposed 并 interrupt。验收同时检查 DSH `turn/end`、codex `turn/completed{interrupted}`、pending map 为空、之后无 late notification，并再开一个新 turn 证明可复用。

#### S5. 配额数字互相冲突，且 E3 尚无受控判据

- **已验证（算术）**。28,136 / 445,000 = **6.32%**，28,136 / 475,000 = **5.92%**。MASTER §7.2 同时写“5.9 点 ≈ 窗口 1.3%”，§10 v1.1 又写“约 6%”。按“点=百分点”理解，1.3% 是错的，6% 才接近 475k 假设。
- **未验证（真实计费）**。445k 本身只是假设 B，E3 还没定缓存 token 如何计入窗口。把“每次压缩 29 点”写成固定成本会误导排期与默认开关。
- **改法**：统一为公式和假设，不再混用点/百分比。E3 必须先得出计费口径再发布成本数字；窗口重置等待和外部流量噪声均不设 0.5 天硬截止。

#### S6. 仅凭“摘要相同”，识别不了意外 steer；MASTER 没覆盖 retry 与 route switch

- **已验证。** §11 第 7 条只写“摘要相同不等于重试”，但没有后续动作。活动 turn 上 start 返回相同 id 的事实说明 turn id 本身也不足以区分新 turn 与 steer。
- **改法**：`stepKey + previousTurnId + turnStatus` 联合判定；retry 先 revert 到失败 turn 前再重启。route/model/effort 变更必须做兼容性检查；未证明该 thread 支持变更时就新建，不应靠 replayState 或摘要直接复用。

#### S7. M3 的“压缩/重试/并发不崩”与 M4/M5 的“—”不是可验收判据

- **已验证。** “不崩”允许重复 user、重复工具、错上下文、错误 usage 全通过。M4/M5 甚至没有出口判据。
- **改法**：M3 改为逐条比较 DSH surface 与 codex thread 的消息 id/角色/toolCallId/结果，自动 retry 不得新增重复项，fork 不得共享 pending；M4 补视觉/结构化/配额具体判据，M5 补 tarball 安装、locale/icon、engines.dsh、settingsPath 和完整 config override 判据。

### 一般/建议

#### G1. §3 的六条契约之外还漏了四项实现必需契约

1. **PreparedCall 一次性**：`LlmRuntime.prepareCall` 捕获 registration 后只允许 dispatch 一次，且 options 的 call config 必须完全相等（`dsh-llm/src/index.ts:955-1012`）。这应进入 retry/attempt 设计，而不是只写 providerRetryPolicy。
2. **RetryPolicy 注册时捕获**：`prepareRoutes()` 在注册时读取并保存 retryPolicy（`:419-439`）。运行中改配置必须 `registration.replace()`，否则继续用旧策略。
3. **视觉新接口**：`ImageRequestTarget` 当前为 `maxImageBytes/imageTargetBytes`（`:222-232`），`LlmImageRequestPricing` 当前含 `priceImages()`（`types.ts:213-226`）。§9 声称视觉可做，§3 却没列这项必要契约。
4. **Catalog/模型元数据校验**：listModels 要求 provider 完全匹配、id/name 非空且不重复（`:700-730`）；resolveModel 的 reasoning.efforts 必须非空、id 唯一、defaultEffort 属于该集合（`:838-880`）。M1 验收不应只检查“有档位”，应检查 exact set/default。

#### G2. `totalTokens` 的“无 cacheWrite 时必须给”表述过度绝对

- **已验证。** `turn-usage.ts:99-113` 在两个 cache 字段都存在时可直接校验 exact total；若 total 缺失且两字段都存在，会派生 total。真正的约束是 exactPrompt 与已知输入桶一致，不是简单的“无 cacheWrite 就必须给”。
- 目前 MASTER 每次给 codex.totalTokens 是安全的，但文案应改成实际一致性规则，避免实现者错误补 0 或伪造总数。

#### G3. E1/E2 只有实验次数，没有通过阈值

- **已验证。** E1 的 5 次和 E2 的 ≥10 次都没写多少成功才放行。80% 或 90% 成功对重复副作用与错答案都不足。
- **改法**：E1 以每次实际捕获的 `custom_tool_call` 首行为准，缺 pragma 一律短截止，不得拿平均遵守率放行。E2 默认 inject 继续关闭，除非全部场景无重复调用、无“看不到结果”、无错下一调用；出现一次即保持关闭。

#### G4. 若干“实测事实”仍写成超出证据的定论

- `热 thread ≤12min`：现有证据只证明 12 分钟后仍有命中，12 分钟不是已证上限；应写“已观察到 12 分钟，超过未测”。
- `clientInfo.name=codex_exec 即消除构造上不可区分`：它只消除一个客户端标识，不消除 DSH system prompt、工具形态和调用节奏差异。应把结论降为“传输由 CLI 原生发出”，不要承诺不可区分。
- `M2 内置名被正确改名而非遮蔽`：只验证 RPC 接受映射名不够，必须验证实际执行归属，否则仍可能内置胜出。

## 三、MASTER.md 写错或写过头的地方（节号 + 应该怎么改）

| 节号 | 问题 | 应改成的可执行文本 |
|---|---|---|
| §3.4 `listModels` | “绝不抛错”会隐藏失败并制造陈旧默认模型 | “优先缓存；stale/error 显式可见；失败进 catalog failures；route 至少一次真实调用验证。” |
| §5.5 系统增量 | 活动 turn 上直接 turn/start，和 §11.4 冲突 | active 用 `turn/steer`；需要重开先 interrupt 等终态；返回 id 做后置断言。 |
| §6.2 内置名 | 漏 `list_mcp_resource_templates` 与 `read_mcp_resource` | 补入阻断清单，并验证三者的 DSH 执行结果，而非只看 thread/start 成功。 |
| §7.2 成本 | 5.9 点与 1.3%、6% 并存，算术不一致 | 用 `uncached/billableWindow` 公式；445k→6.32%，475k→5.92%；E3 前不发布固定百分比。 |
| §9 缓存 TTL | 把 12 分钟观察值写成上限 | “≥12 分钟已验证，超过未验证。” |
| §10 辅助分流 | timeline-report 无落点，compaction 判据不可计算 | `default=one-shot`；compaction 只有 B3 全资格才 sample，否则 one-shot。 |
| §11.4 活动 turn | 只有禁令，没有检测算法 | 本地 turnStatus + 返回 id 断言 + 意外 steer 后 interrupt/重建。 |
| §12 M1 | 两组与 v1.0 单聊天路由矛盾；辅助分流未测 | 改为 chat 一组；补 purpose/compaction/usage/标题路由/配额正反映例。 |
| §12 M2 usage | ≤1 与成功工具步两次 usage 冲突 | pending 期间零新增模型请求；整步通常两次，最终回答不可丢。 |
| §12 M3–M5 | “不崩”和“—”不可测 | 逐项对账与具体 artifact/行为判据，见第四节。 |

## 四、计划可行性（工时/顺序/验收判据）

### M1 两天能否真正跑完并通过？

**按当前文本，不宜把它当作“2 天实现 + 完整验收”的可信计划。** 不是因为实现一定做不完，而是现有判据本身存在假通过与互相否定：

| M1 当前项 | 为什么不够/会怎样假通过 | 必须补的 oracle |
|---|---|---|
| 两组、各 10–12 模型 | 与 v1.0 单 chat 架构冲突；catalog 实测会漂移；可用 dormant route 或填充模型凑数 | 只 chat 一组；与 `model/list` hidden=false 集合完全相同；对该 route 发一次真实请求。 |
| 每个模型有思考档位 | 只写 low/high 也能过，漏 ultra/persistent；default 可能错 | `reasoning.efforts` exact set 与 codex 一致，defaultEffort 一致；选择后断言 `turn/start.effort` 生效。 |
| 多轮有记忆 | 只回答像有记忆也能过；未指定哪个 thread | 第一轮植入唯一标记，第二轮要求原样复述；`turns/list` 证明同 thread 追加，usage 证明 cache 命中。 |
| token 非零且相符 | 双算仍可能非零；`normalizeUsage` 失败也会显示 0 | 对抓包逐字段断言 `input+cacheRead+cacheWrite=codex.inputTokens`、`totalTokens=codex.totalTokens`、`outputTokens` 相同；`deriveTurnTokenUsage` 不得为 undefined。 |
| 配额正常/溢出 | 已 100% 时只显示 100% 也能假通过；推送为 null 会被误用 | 以 `account/rateLimits/read` 的 `ordinaryUsageAllowed=false` 和 `rateLimitReachedType` 为触发，断言出现“已溢出到 credits”；另测 `rateLimits/updated=null` 不参与判定。 |
| 新会话标题由 codex 生成 | 标题可能由当前默认 huoshan 生成，或由其它路由生成；与 codex 无证据关系 | 显式设置 title route/default 为 `codex-cli-chat`，读取 `session/title-llm-request.route` 断言是它，并验证新会话标题文本非空。当前 profile 的 default 仍是 `huoshan/deepseek-v4.1-flash`（`~/.dsh/profiles/desktop/cordis.patch.yml:175-180`），所以不设路由就会假通过。 |

**额外缺口**：M1 没有 compaction 正反例、没有 active turn 负例、没有无已结束 turn 的 sample fallback、没有 timeline-report 默认路径、没有 codex 不可用/陈旧 catalog 的故障测试。两天只能做一条 happy path demo，难以完成 MASTER 自己要求的契约覆盖。

### 顺序和真正的关键路径

- **E3 是关键路径，不是 M1 编码。** 它需要窗口重置、排除其它流量、足够大的受控 delta 来穿过整数百分比量化噪声。把 E3 写死为半天没有依据；它可能直接推迟 E+M0+M1 的 4 天止损点。
- M0 的 0.5 天可复用现有探针；E1/E2 的旧日志可复用一部分，但不得把 n=2 pragma 与 n=1 带值通知当生产通过率。
- 合理拆法：
  - **M1a（2 天）**：只做 chat happy path，单组、catalog/effort、持久 thread、title route、基本 usage。
  - **M1b（再 2 天）**：compaction 正反例、active turn/retry、quota 溢出、失败 catalog、真实新会话回归。
  - E3 未完成前，不用成本百分比阻止 M1a，但必须隐藏所有“6%/1.3%”承诺。
- M2 的 usage 判据先改，否则实施后还要返工删除“为了 ≤1 而少回答一次”的错误逻辑。

## 五、如果只能改三处

### 1. 先改 turn 状态机与辅助分流，消灭静默错上下文

- 本地 `turnStatus` 由常驻通知维护；`turn/start` 前必查 active，active 增量走 `turn/steer` 或 interrupt 后等终态。
- 返回 `turn.id === previousTurnId` 即意外 steer：interrupt、记失败、转重建，不允许静默继续。
- `purpose` 默认 one-shot，timeline-report 明确包含；compaction 仅在 B3 全资格满足时 sample，否则 one-shot。
- `thread/items/list` 不完整时禁止用 sample 做严格历史证明，尤其曾有 inject_items 的 thread。

### 2. 重写验收 oracle，先删掉会假通过的断言

- M1 改为单 chat 组 + exact catalog/effort；M2 改为“pending 期间零新增请求，整步通常两次”。
- usage 用抓包数值逐字段对账，不用“非零”；多轮用唯一标记 + 同 thread 证据；标题必须检查实际 route。
- M3 不再以“不崩”验收：比较 DSH surface 与 codex 消息 id/角色/toolCallId/结果，自动 retry 无重复项、fork 无共享 pending。
- M4/M5 补齐视觉、结构化输出、tarball、locale/icon、engines.dsh、settingsPath 和完整 config override 的出口判据。

### 3. 补齐真实冲突清单与成本/故障语义

- 阻断清单加入 `list_mcp_resource_templates`、`read_mcp_resource`，并用实际 DSH tool result 证明未被内置遮蔽。
- `listModels` 改“缓存优先 + stale/error 显式”，不要用空数组或“绝不抛错”掩盖故障。
- 成本统一为公式：445k→6.32%，475k→5.92%；E3 前撤下固定百分比与半天承诺，配额溢出仅以 `rateLimits/read` 判定。
- 把 preparedCall 一次性、retryPolicy 注册时捕获、视觉新字段纳入 §3 契约，避免 M1/M4 按旧接口实现。

**最终意见：当前 MASTER 不签。M1 可以保留为 2 天的 happy-path 里程碑，但“2 天即完整验收”和 M2 的 usage 判据必须先撤回重写；否则会把错实现固化为通过标准。**
