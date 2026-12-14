# 评审 · rev-glm · 第 1 轮

> 视角：协议与状态机。证据强度标注：`已验证`（有抓包/源码/实测）、`可推断`、`未验证`。
> 本轮新增 8 个探针脚本 `probe/scripts/9x-review-glm-*.mjs`，日志在 `probe/logs/review-glm-*`（`.log` 是摘要，`.ndjson` 是逐帧记录，带毫秒时间戳）。共发起约 30 次模型请求，输入绝大多数命中缓存。探针自身的局限见附录。

## 一、承重假设逐条裁决

先列出一条贯穿全局的事实，后面反复引用。

**事实 F1（已验证）：`dynamicTools` 不是以 function 工具的形式交给模型的，而是嵌在 `functions.exec` 这个 JS 沙箱里。**

- `codex debug models` 的目录里，除 `gpt-5.5` 外全部模型都是 `tool_mode: code_mode_only`（REPORT-codex-protocol.md §5.1）。
- 模型实际发出的是 `custom_tool_call {"name":"exec","input":"await tools.dsh_a({x:\"first\"})\n"}`，DSH 工具是 JS 里的 `tools.<name>(args)`（`probe/logs/review-glm-gap.ndjson`，+10.68 s）。`item/tool/call` 的 `callId` 形如 `exec-<uuid>`。
- exec 工具自己的说明写着："`yield_time_ms` asks `exec` to yield early if the script is still running. Defaults to 30000 ms"，并且 "When the JS code is fully evaluated, the isolate's lifetime ends and unawaited promises are silently discarded"（同文件 `additional_tools` 项，exec 描述 19,530 字符）。
- 关不掉：`--disable code_mode`、`--disable code_mode_only`、两者同关、`-c features.code_mode=false` 四种变体下工具仍只在 exec 之下（`probe/logs/review-glm-codemode.log`）。

DESIGN.md 全文没有出现 code mode。§4 和 §13 是按"模型直接发 function 调用、挂起期间 turn 静止"来写的，下面多条裁决都由此而来。

| # | 假设 | 裁决 |
|---|---|---|
| 1 | 暂停—恢复可行 | 存疑：机制成立，前提表述不成立 |
| 2 | `dynamicTools` 稳定 | 存疑：能力可用，按 §6 的写法不成立 |
| 3 | `sessionId` 可用 | 成立 |
| 4 | `purpose` 区分辅助调用 | 成立 |
| 5 | 历史可对账 | 存疑 |
| 6 | 单进程多 thread 可并发 | 成立（只测到 2 条） |
| 7 | 固定开销可接受 | 成立（数字属实，但不是全部成本） |
| 8 | 路由即档位 | 成立 |

**1. 暂停—恢复可行：存疑**

- 成立的部分（已验证）：挂起的 `item/tool/call` 到 605 s 时仍然存活，`thread/read` 返回 `active`，`thread/turns/list` 返回 `inProgress`（`probe/logs/review-glm-hold.log` 的 `poll@600000ms`）。扣住 75 s 后应答，`item/completed{success:true}` 即刻到达，turn 以 `completed` 和 "DONE" 收尾（`probe/logs/review-glm-hold75.log`）。
- 不成立的部分（已验证）：挂起期间 turn 并不静止。
  - exec 在 31.0 s 让出，回给模型的是 `"Script running with cell ID 1\nWall time 31.0 seconds"`（`review-glm-gap.ndjson`，+41.78 s）。
  - 让出之后会产生新的模型请求。11 分钟的挂起中，usage 在 +48.20 s、+174.02 s、+477.17 s 三次下发（`review-glm-hold.log`），对应约每 2 到 5 分钟一次额外请求，每次约 9.7k 输入，其中 9.6k 命中缓存。
  - 模型可以在前一个调用仍未应答时发出下一个调用：第一个调用在 +10.78 s，第二个在 +129.61 s，间隔 118.8 s（`review-glm-gap.log`）。
- 设计里的 20 s 实验落在 30 s 默认让出点之内，所以没有触发上述行为。

**2. `dynamicTools` 稳定：存疑**

- 能力存在且可用（已验证）：并行两个调用在同一毫秒下发，全部应答后 turn 正常完成（`probe/logs/review-glm-parallel.log` V1）。非 ephemeral thread 在新进程里 `thread/resume` 之后，工具仍可调用（`probe/logs/review-glm-resume-tools.log`）。
- "TS 绑定故意省略"这个成因判断有误（已验证）。REPORT-dsh-llm.md:647 生成 JSON Schema 时带了 `--experimental`，:649 生成 TS 时没带。我执行 `codex app-server generate-ts --experimental --out /tmp/rv-ts-exp`，得到的 `ThreadStartParams.ts` 里有 `dynamicTools?: Array<DynamicToolSpec> | null`。也就是说，这是上游对它做的 experimental 门控，共三层：生成门控、运行时的 `requires experimentalApi capability`、`generate-ts` 与 `generate-json-schema` 命令本身标着 `[experimental]`。
- TS 绑定与 Schema 的不一致还有第二处（已验证）：TS 的 `DynamicToolCallResponse` 只有 `{contentItems, success}`，JSON Schema（`codex-schema/DynamicToolCallResponse.json`）是三选一，另有 `{structuredContent, success}` 和 `{errorMessage, success:false}`。ts-rs 把这个 untagged 枚举压成了第一个变体。TS 绑定不适合作为实现时的类型来源。
- 命名规则（已验证，`probe/logs/review-glm-dynamictools.log` 与 `review-glm-dynamictools-names.log`）：
  - 名字须匹配 `^[a-zA-Z0-9_-]+$`，长度不超过 128。
  - `mcp__` 前缀被保留，重名报错。
  - `description` 与 `inputSchema` 必填。
  - `deferLoading: true` 必须配 namespace。
  - 与 DSH 工具名的冲突见 P0-2。

**3. `sessionId` 可用：成立**

- loop 构造的请求固定带 `sessionId: this.session.id`（`dsh-agent-loop/src/agent.ts:746`），子 agent 各有独立的 session id（`dsh-agent-loop/src/index.ts:342`）。
- 保留一点：`GenerateOptions.sessionId` 是可选字段（`dsh-llm/src/types.ts:596-600`），手工构造的一次性调用可能不带它，adapter 需要一条无状态兜底路径。

**4. `purpose` 区分辅助调用：成立**

- 实际取值有三种：`session-title`（`dsh-session-title-llm/src/index.ts:270`）、`compaction`（`dsh-compaction-basic/src/summarizer.ts:160`）、`auto-review`（`dsh-experimental-auto-review/src/index.ts:689`）。
- 一律降为 low effort 的副作用见 P2-3。

**5. 历史可对账：存疑**

- 摘要规则与恢复路径互相矛盾（见 P1-4）：第 N+1 步的历史一定比第 N 步多出 assistant 的 tool-call 和 tool 结果，所以"摘要与上次一致"在恢复入口上永远不成立。
- `thread/fork` 的粒度是 codex turn（`ThreadForkParams.lastTurnId`，且要求 referenced turn "cannot be in progress"）。一次 codex turn 对应 N 个 DSH step，DSH 级别的"重生成某一步"表达不了。DSH 压缩改写的是历史中段，也表达不成 turn 前缀。
- 兜底的"新建 thread 加灌 transcript"可用，但它是唯一真正可用的路径。

**6. 单进程多 thread 可并发：成立（n=2）**

- 已验证：同一进程内，T1 扣住工具调用期间，T2 的 turn 用 3.7 s 跑完，随后应答 T1，T1 正常完成（`probe/logs/review-glm-concurrency.log`）。
- 未验证：code-mode host、模型目录刷新、认证刷新都是进程级共享，更多并发下的相互影响没有测。

**7. 固定开销可接受：成立（数字属实，但不是全部成本）**

- 约 9.6k 的主要成分正是 code-mode 包装，exec 一项描述就约 19.5k 字符。
- DSH 每次工具执行超过 30 s，还会多出至少一次约 9.7k 输入的模型请求（见假设 1）。

**8. 路由即档位：成立**

- `dsh-llm/src/call-config.ts` 确实没有私有扩展位。
- 两条路由共用一个 adapter 实例，与 `forAdapter()` 按 provider 归属 replayState 的规则（`dsh-llm/src/index.ts:1042-1056`）不冲突。

## 二、发现的问题（按严重度排序）

### P0

**P0-1 暂停期间 codex 会继续行动，§13 的状态机没有承接这些事件的路径**

- 现象（已验证）：见 F1。30 s 让出之后，模型有三种去向：
  - 调用 `functions.wait` 继续等（hold 探针观察到）。
  - 不等结果，直接发起下一个工具调用（gap 探针在 +129.6 s 观察到）。
  - 直接给出最终回答并结束 turn（可推断，未观察到）。
- 设计缺口：`SessionState` 只有 `pending` 和 `expected`（DESIGN.md:508-520）。恢复入口只"按 callId 逐一应答"上一条 assistant 消息里的调用（DESIGN.md:526-535）。一个在暂停期才到达、不在 DSH 历史里的调用，没有任何上抛路径。
- 失败路径一：DSH 执行工具 A 用了 35 s，模型让出后发出调用 B，adapter 把 B 留在 `pending`。恢复入口只应答 A，JS 仍在等 B，turn 永不结束。
  - 未应答的调用不会被取消（已验证）：并行两个调用只答一个，另一个在 150 s 后仍是 pending（`probe/logs/review-glm-parallel.log` V2），期间持续产生模型请求，直到空闲回收。
- 失败路径二：模型让出后直接结束 turn，`turn/completed` 在两次 `stream()` 之间到达。DSH 的工具结果成为孤儿，恢复入口仍去应答已经失效的请求。
  - 迟到的应答得不到任何反馈（已验证）：turn 被中断后补发应答，之后没有任何回帧（`probe/logs/review-glm-steer.log`，+37.00 s 之后）。
- 修法见第四节第 1 条。

**P0-2 DSH 的 MCP 工具名会让 `thread/start` 整条请求被拒**

- 证据（已验证）：
  - DSH 给 MCP 工具的公开名是 `mcp__<serverName>__<rawName>`（`dsh-mcp-client/src/tools.ts:91-92`）。
  - codex 对这个前缀返回 `-32600 "dynamic tool name is reserved: mcp__a__b"`（`probe/logs/review-glm-dynamictools-names.log`）。
- 后果：只要会话里挂了一个 MCP server，DESIGN.md:295 的 1:1 透传就会让路由 A 的每次请求都建不出 thread。
- 同一批探针还确认了以下几点：
  - 含 `.`、`:`、空格或非 ASCII 的名字，以及超过 128 字符的名字，均被拒。
  - `deferLoading: true` 报 "deferred dynamic tool must include a namespace"，而 DESIGN.md:295 写的是"`deferLoading` 同名"。
- 修法见第四节第 2 条。

### P1

**P1-1 `turn/start` 落在活动 turn 上会变成 steer**

- 证据（已验证）：扣住调用期间对同一 thread 再次 `turn/start`，返回的 turn id 与进行中的相同，新输入成为同一 turn 里的又一条 `userMessage`，同时下发 `thread/settings/updated`（`probe/logs/review-glm-steer.log`，+20.62 s）。
- 类型注释写明 "Ignored when this request steers an already-active turn"（`TurnStartParams.ts`）。
- `input: []` 被拒：`-32603 "failed to submit turn input: EmptyInput"`。
- 失败路径：adapter 状态丢失，而 app-server 里的 turn 还活着。可能的触发场景是接入常驻 daemon、adapter 重建、LRU 只归档不中断。此时冷入口的"新用户消息"会被静默注入旧 turn，`effort` 和 `outputSchema` 被忽略。模型还可能对同一工具再发一轮调用，DSH 会把它们当成新的调用再执行一遍（可推断）。

**P1-2 恢复入口缺少存活校验，"每个挂起调用都必须得到应答"也没有写成规则**

- 设计依赖的事件是"未应答调用被 codex 取消"（DESIGN.md:551）。实测取消只发生在 turn 被中断时（`dynamic tool call was cancelled before receiving a response`，`probe/logs/review-glm-steer.log`，+33.99 s），其余情况下未应答的调用一直挂着。
- DSH 侧某个调用被拒绝、没有产生 tool 结果时，adapter 必须补一条 `{errorMessage, success:false}`，否则就落入 P0-1 的挂起路径。
- turn 在暂停期失败（配额、认证、传输）时，`turn/completed{failed}` 同样在两次 `stream()` 之间到达。恢复入口需要先读 turn 终态，再决定是否应答。

**P1-3 中止发生在"DSH 执行工具期间"时，adapter 得不到通知**

- `adapterStream` 只在 adapter 的迭代器没有正常结束时调用 `iterator.return()`（`dsh-llm/src/index.ts:1166-1170`）。触发点是 agent loop 在 `for await` 体内执行 `signal.throwIfAborted()`（`dsh-agent-loop/src/agent.ts:500-504`）。
- DSH 执行工具的这段时间里，`stream()` 已经正常结束，没有 generator 在运行，`finally` 不会触发。
- 后果：用户在长命令执行中点停止，codex 侧的 turn 继续挂着，并按 F1 持续产生模型请求，直到空闲回收。
- "空闲 10 分钟即回收"（DESIGN.md:553）还会误伤正在等待人工审批的调用，因为审批等待期间没有更新 `lastUsed` 的时机。
- `return()` 本身不破坏暂停语义，前提是 turn 的归属放在 `SessionState` 里，而不是放在 `stream()` 的 generator 帧里。实现时要写进两条约束：
  - `return()` 会排在 generator 当前 `await` 的后面。等待通知的每个 `await` 都要和 `signal` 竞速，否则中止会被推迟到下一条通知到达。
  - `adapterStream` 会 `await` 这个 `return()`，其中的 `turn/interrupt` 要带超时，避免 app-server 无响应时拖住 DSH 的中止收尾。

**P1-4 历史对账规则需要重写**

DESIGN.md:317-321 的五条规则有四个缺口：

1. "摘要一致"应定义为"上次摘要对应的那段历史是当前历史的前缀"。
2. 新增的尾部消息需要按角色分类处理。按现稿它们会落入"摘要不一致，中断重建"，工具结果被丢弃。DSH 在步骤间追加 user 消息是正常行为（`dsh-agent-loop/src/agent.ts:470-482`）。
   - tool 结果：应答。
   - user 消息和 runtime-context 消息：用 `turn/steer`（带 `expectedTurnId`）注入活动 turn，或等 turn 结束后再开新 turn。
3. 同一请求重入没有分支。`dsh-llm-retry` 重试时原样重发同一个 request（`dsh-agent-loop/src/agent.ts:566` 之后 `continue`），这时 pending 已清空、摘要一致、最后一条是 tool 结果。这是启用 DSH 重试之后的必经路径，应转入重建。
4. 工具集变更与系统提示变更不在漂移来源清单里（见 P1-6）。

**P1-5 以 tool-calls 结束的 DSH 步拿不到本次响应的 usage**

- 证据（已验证）：`thread/tokenUsage/updated` 在工具调用挂起期间不下发。
  - 并行探针里，应答在 +20.29 s，usage 在 +20.31 s 才到（`probe/logs/review-glm-parallel.log`）。
  - hold 探针里，usage 在让出时的 +48.20 s 才到（`probe/logs/review-glm-hold.log`）。
- adapter 发出 `finish{tool-calls}` 时还没有这份 usage，而 DSH 要求 usage 在 finish 之前。
- 确定性的来源是 `rawResponse/completed`：每次上游响应完成即下发，带 `threadId`、`turnId`、`usage`，比第一个 `item/tool/call` 早约 100 ms 到达（`review-glm-gap.log`，+10.68 s 对 +10.78 s）。它是 "Internal-only" 通知，需要 `experimentalRawEvents: true`。
- 折中做法：把上一步的 usage 结转到下一步的 `usage` 里，turn 结束时用 `tokenUsage.total` 的差值对账。

**P1-6 工具集与系统提示在 thread 级不可变，DSH 侧却是逐请求可变的**

- codex 侧：`dynamicTools` 和 `baseInstructions` 只在 `thread/start` 时生效，`ThreadResumeParams` 里没有重新声明工具的字段。
- DSH 侧：
  - adapter 不声明 `toolUpdate` 时，每个请求携带完整的当前工具表（`dsh-llm/src/types.ts:445-451`），工具变化时还会追加 developer 消息（`dsh-agent-loop/src/agent.ts:695-711`）。
  - 声明 `systemPromptUpdate: 'in-history'` 之后，系统提示可以后续 system 消息的形式更新（`dsh-agent-loop/src/agent.ts:459-467`）。
- 后果：工具集在会话中途变化（模式切换、MCP 上下线）之后，要么模型继续用旧工具表，要么每次变化都触发一次完整重建。设计需要明确选哪一种，并把这两种变更纳入摘要。

**P1-7 认证与配额错误需要按 turn 终态事件处理**

- 上游失败的帧序列（已验证，零配额探针 `probe/logs/review-glm-transport-error.log`）：
  - 先是一串 `error{willRetry:true}`（"Reconnecting... n/5"，共两轮 10 帧）。
  - 约 12.6 s 之后是 `error{willRetry:false}` 和 `turn/completed{status:"failed"}`。
  - 本例的 `codexErrorInfo` 是 `"other"`，只能靠 message 文本区分。
- 认证在 turn 中途过期的表现：
  - 托管认证下由 CLI 自行刷新并重试（REPORT-auth.md §3.2b）。
  - 刷新失败时 turn 以 `failed` 结束，`codexErrorInfo` 含 `"unauthorized"` 变体（`CodexErrorInfo.ts`；该变体的实际下发属可推断）。
  - 挂起的工具调用随 turn 失败被取消，不会停在 pending 上。
- 真正的风险在暂停期。按 F1，长工具执行期间仍在发模型请求，配额或认证问题会在两次 `stream()` 之间终结 turn，处理方式同 P1-2。
- `CodexErrorInfo` 是开放联合（`| string | {[key: string]: unknown}`），错误映射要有 default 分支。终止判定以 `turn/completed` 为准，而不是以 `error` 通知为准。

### P2/P3

- **P2-1 对 code mode 有四处认知需要更正。**
  - (a) `callId` 由 exec 运行时生成（`exec-<uuid>`），不是模型签发的 id。REPORT-dsh-llm.md:721 的说法有误。
  - (b) `DynamicToolCallParams.arguments` 的类型是 `JsonValue`，exec 说明写着嵌套工具 "take either a string or an object"。模型传字符串时，`JSON.stringify` 的结果不是对象，adapter 需要校验并直接回错误结果（可推断）。
  - (c) 模型看到的是由 JSON Schema 生成的 TS 声明。`$ref`、`oneOf` 这类复杂 schema 的还原度未验证。
  - (d) 与内置嵌套工具同名不会被拒绝（`review-glm-dynamictools.log` 的 Z1）。DSH 自带 `wait_agent`（`dsh-tool-subagent-control/src/wait-agent.ts:91`）和 `web_search`（`dsh-tool-web/src/search.ts:366`），两者与 codex 的 `collaboration.wait_agent`、`web_search` 同名，谁覆盖谁未验证。
- **P2-2 静默窗只影响延迟，不影响正确性。**
  - 同一段 JS 里的调用在同一毫秒到达（`review-glm-parallel.log`，+15.29 s），跨响应的调用至少相隔数秒。
  - 扣住调用期间没有确定的"本批已收齐"信号：`rawResponse/completed` 在调用之前到达，`thread/tokenUsage/updated` 延迟下发，`ThreadActiveFlag` 只有 `waitingOnApproval` 和 `waitingOnUserInput`，没有等待动态工具的标记。
  - 把窗降到 50 ms 以内，或以"同一个 stdout 数据块"为批边界即可，晚到的调用交给 P0-1 的队列。
  - "收到 `item/completed(agentMessage)` 即收尾"（DESIGN.md:542）不是有效信号，说明文字总是在工具调用之前完成。
- **P2-3 `purpose` 非空一律 low effort（DESIGN.md:488）会把压缩摘要和 auto-review 一并降档。** 摘要质量直接影响长会话，而且每次辅助调用还要支付约 9.6k 的包装输入。
- **P2-4 `ephemeral:false` 会把 DSH 会话落盘到 `~/.codex/sessions/`。** 本轮探针留下了 78 到 277 KB 的 rollout 文件（已验证），这些会话会出现在用户 CLI 的 `codex resume` 列表里。`thread/archive` 不会删除文件。
- **P2-5 其余 7 类 server→client 请求需要统一的默认应答器**（`ServerRequest.ts`：审批三类、`item/tool/requestUserInput`、elicitation、attestation、`account/chatgptAuthTokens/refresh`）。任何一类到达而没有应答，turn 就会停住。
- **P3-1 协议漂移分两类，可探测性不同。**
  - 结构性漂移（字段增删改名）可以在启动期发现。`generate-json-schema` 和 `generate-ts` 都要带 `--experimental`，对 `ThreadStartParams`、`DynamicToolCallParams` 与 `DynamicToolCallResponse`、`TurnStatus`、`ServerRequest` 联合做哈希比对。
  - 语义漂移在 schema 上没有痕迹，只能靠行为冒烟发现，例如：
    - code mode 开关：看 `callId` 前缀或 `additional_tools` 的形态。
    - exec 让出默认值。
    - `turn/start` 的 steer 语义。
    - 通知改名：表现为 turn 完成但零输出。
  - 建议每次 spawn 或版本变化后，跑一次单工具往返冒烟。版本号可以从 `initialize` 返回的 `userAgent` 或 `thread.cliVersion` 读取。

## 三、我认为设计遗漏的

1. **code mode 整体。** 除上面各点之外，`tools` 对象里还有 codex 的内置嵌套工具（`exec_command`、`apply_patch`、`collaboration.spawn_agent` 等），同一段 JS 里可以直接调用。DESIGN.md:556 只考虑了过滤 `commandExecution` item，没有考虑 codex 的原生子 agent 在 DSH 不知情时运行并消耗配额的情况。
2. **暂停期的事件队列与 turn 终态跟踪**（P0-1）。
3. **DSH 工具名到 codex 工具名的映射**（P0-2）。
4. **工具集与系统提示在会话中途的变更**（P1-6）。
5. **三个现成的协议能力没有用上。**
   - `turn/steer`：向活动 turn 注入中途输入的唯一正规通道。
   - `thread/injectItems`：按 Responses item 的结构重建历史，比把 transcript 压成一段文本更保真。
   - `thread/turns/list` 与 `thread/items/list`：服务端的历史真值，设计只提到了 `thread/read`。
6. **app-server 重启后的恢复入口。** `thread/resume` 能恢复工具集（已验证）。DESIGN.md:305 只写了把 `{threadId, turnId}` 存进 `replayState`，没有写恢复后 turn 已经不存在时怎么走。
7. **零成本的认证预检。** `getAuthStatus{includeToken:false,refreshToken:false}` 返回 `authMethod`（已验证），可以在每次 spawn 之后、首次请求之前各做一次。
8. **会话落盘的位置与清理**（P2-4）。

## 四、如果只能改三件事

1. **按"暂停期间 turn 仍在运行"重写 §13 的状态机。**
   - `SessionState` 增加两个字段：
     - `turnStatus`：收到该 turn 的 `turn/completed` 就置为终态，并记录 `turn.error`。
     - `queue`：存放暂停期到达的 `item/tool/call` 和已完成的 `agentMessage` 文本。
   - 通知分发器常驻，按 `threadId` 路由，不依附于任何一次 `stream()`。
   - 恢复入口的顺序固定为：
     1. 读 turn 终态。不是 `inProgress` 就直接 `finish{error}`，转入重建。
     2. 为 `expected` 里的每个调用应答结果，没有结果的补错误。
     3. 把 `queue` 里的调用作为本步的 tool-call 块上抛。
     4. 本步有上抛就 `finish{tool-calls}`，否则继续消费。
   - 冷入口之前先检查 `thread.status`，是 `active` 就先 `turn/interrupt`。
   - 会话中止和空闲回收都走"中断 turn"这同一个出口，等待审批中的会话不计入空闲。
2. **增加工具声明层。**
   - 名字双向映射：不合规的名字（含 `mcp__` 前缀）映射成合规名，在 `item/tool/call.tool` 和上抛的 tool-call 块上反向还原。
   - 映射在本地预校验，单个工具不合规只丢弃该工具并记日志。
   - 去掉 `deferLoading` 的直接透传。
   - `arguments` 不是普通对象时，直接回 `{errorMessage, success:false}`。
   - 把"工具表摘要或系统提示摘要发生变化"定义为重建条件，并写明重建一律走"新 thread 加结构化 transcript"。
3. **重写 §7 的入口判定。**
   - 摘要比对改为前缀链。
   - 对尾部新增的消息按角色分类处理：tool 结果，user 消息与 runtime-context 消息。
   - 补上"同一请求重入"的分支：pending 已清空且最后一条是 tool 结果时，转入重建。
   - usage 改为结转加 turn 末对账。如果能接受实验开关，就开启 `experimentalRawEvents`，读取 `rawResponse/completed.usage`。

## 五、总体判断

**需重大修改。** 进程内原生 adapter 加 `codex app-server` 这条路线可行，暂停—恢复机制本身也经得起验证。但设计是按"模型直接发 function 调用、挂起期间 turn 静止、工具名可以原样透传"写的，这三点在 0.177.3 上都与实测不符。按现稿实现，会出现 turn 挂起并持续扣费、工具被重复执行、接入 MCP 工具的会话建不出 thread。

## 附录 · 本轮新增证据

| 文件 | 内容 |
|---|---|
| `probe/scripts/90-review-glm-statemachine.mjs` | `MODE=hold`、`steer`、`gap`：长时间挂起、在活动 turn 上再次 `turn/start`、中断后补发应答、exec 让出与两次调用的间隔 |
| `probe/scripts/91-review-glm-codemode.mjs` | 关闭 code mode 的四种变体 |
| `probe/scripts/92-review-glm-dynamictools.mjs`、`92b-review-glm-dynamictools-names.mjs` | `dynamicTools` 的零推理校验与命名规则 |
| `probe/scripts/93-review-glm-resume-tools.mjs` | 新进程 `thread/resume` 之后工具是否仍在 |
| `probe/scripts/94-review-glm-transport-error.mjs` | 上游传输失败的帧序列（零配额） |
| `probe/scripts/95-review-glm-parallel.mjs` | 并行调用：全部应答，以及只答一个 |
| `probe/scripts/96-review-glm-concurrency.mjs` | 同一进程两条 thread 并发 |
| `probe/logs/review-glm-*` | 对应的 `.log`（摘要）与 `.ndjson`（逐帧） |

探针局限：

- 660 s 挂起的那一次在发出应答后立即退出了进程，应答后的续跑只在 75 s 档观察到。
- 同名嵌套工具的覆盖关系，以及依赖前一个结果的工具调用在让出后是否会被盲目发起，均未验证。
