# 评审 · Kimi · 第 1 轮

评审视角：DSH 集成与契约符合性。核对的是本机 **DSH 0.2.2-rc.5** 源码，不采信设计对源码的转述。

证据路径缩写：

- `LLM` = `/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-llm/src`
- `LOOP` = `/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-agent-loop/src`
- `SESSION` = `/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-session/src`
- `PI` = `/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/src`
- `DOC` = `/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references`

## 一、承重假设逐条裁决

### 1. 暂停—恢复可行 —— **存疑**

**[已验证]** codex 0.177.3 在探针里容忍了 20 秒和 75 秒延迟应答（`probe/logs/review-glm-hold75.log:15-28`）；但 660 秒挂起后再应答，随后 180 秒仍无 `turn/completed`，探针只能记为 **TIMEOUT**（`probe/logs/review-glm-hold.log:17-32`，等待上限见 `probe/scripts/90-review-glm-statemachine.mjs:177-180`）。所以长暂停恢复没有保证，不应覆盖 DSH 里可能持续十几分钟的人工审批或长命令。

DSH 在 adapter 的 `stream()` 已经收到 `finish` 并结束后才执行工具（`LOOP/agent.ts:548-589,592-603`）。因此工具执行期间没有一个活跃的 adapter 调用在监听 `options.signal`。设计第 13.4 节的“`signal.abort → turn/interrupt`”只覆盖流仍活跃的阶段，覆盖不了最容易取消的工具执行阶段。

更糟的是，恢复时若 DSH 已追加 steering、工具附加上下文或取消后的新用户消息，设计只应答 pending，不发送这些新增输入，见 P0-2。

### 2. `dynamicTools` 稳定 —— **存疑**

**[已验证]** 当前版本可用：`probe/codex-schema/v2/ThreadStartParams.json:375-383` 确有 `dynamicTools`，`deferLoading` 也确实存在于 `:97-165`；实测能收到 `item/tool/call`。

**[未验证]** “稳定”不成立为跨版本承诺。它要求 `experimentalApi`，且现有探针只锁定 codex-cli 0.177.3。应把结论写成“0.177.3 已验证可用，升级必须重验”，而不是稳定契约。

### 3. `sessionId` 可用 —— **不成立（按“每次请求都有”的原文）；loop-built 主路径成立**

**[已验证]** loop-built 请求确实**必定**填充：`LOOP/agent.ts:741-748` 无条件写入 `sessionId: this.session.id`。当前 session-title、compaction、auto-review 辅助调用也分别显式传了 session id。

但 `GenerateOptions.sessionId` 在类型上就是可选（`LLM/types.ts:595-600`），`LLM/README.md:47-57` 的 hand-built 示例也没有它。故多会话隔离不应建立在“所有 adapter 请求都有 sessionId”上；无 id 的调用必须走独立 one-shot 路径或明确报错，绝不应落入共享默认 session。

### 4. `purpose` 非空即可安全降级为无工具 —— **存疑**

**[已验证]** `purpose` 的语义确实是辅助调用，普通 loop 请求不设置（`LLM/types.ts:554-558,600-605`）。

**[已验证]** 但“辅助”不等于“请求不带工具”。压缩摘要调用同时设置 `purpose:'compaction'`、`tools` 和 `toolHistory`（`dsh-compaction-basic/src/summarizer.ts:145-163`），源码注释明确说这是为了复用对话前缀（`:109-117`）。设计一律删工具，会破坏它刻意保留的前缀和缓存。当前 title/auto-review 走无工具可工作，不代表这是 provider-neutral 契约。

### 5. 历史可对账 —— **不成立**

**[已验证]** 按设计写出的“完整历史摘要一致才恢复”算法，正常下一步就难以恢复，详见 P0-1。DSH 的模型历史是 surface 派生历史，不是 append-only 原始日志：

- 压缩用 `surfaceOp.replace` 把一段消息替换成摘要（`dsh-compaction-basic/src/region.ts:491-509`）；sessionId 不变，codex thread 不会自动发生同样变化。
- 工具结果裁剪也会替换当前 surface（`dsh-compaction-tool-result-pruner/src/index.ts:153-171`）。
- 自动失败重试在同一 step 内重新构造请求（`LOOP/agent.ts:449-485,548-570`）；失败只落 `assistant/attempt`，不落新的 assistant 消息（`:548-553`）。
- DSH fork 创建**新 sessionId**，但复制前缀及其 replayState（`dsh-api-session-controller/src/commands.ts:264-292`）。新 id 查不到旧映射，应新建 thread；不应拿复制来的 replayState 续父 thread。
- 所谓回退/rewrite 对模型而言是 surface replacement；原始事件日志仍 append-only（`SESSION/index.ts:1061-1077`）。`thread/fork` 只能复制 codex 已有前缀，不应把中间历史改成 DSH 的摘要或裁剪结果。

所以“摘要比较 + 优先 codex fork 即可收敛”没有通用正确性。surface replacement 后应新建 thread 并重放当前投影；fork 只适用于能证明是共同前缀追加的情况。

### 6. 单进程多 thread 可并发 —— **成立（当前版本的基本并发能力）；容量上限存疑**

**[已验证]** `probe/scripts/96-review-glm-concurrency.mjs:25-40` 在同一 app-server 建两个独立 thread，T1 扣住工具回调时启动 T2；`probe/logs/review-glm-concurrency.log:2-8` 证明 T2 先完成、T1 应答后也完成。通知带 `threadId/turnId`，基本并发隔离成立。

**[未验证]** 这仍不是多会话容量/背压测试。并发上限、单 thread 串行化、RPC id 管理和一个 turn 失败时的隔离仍需 adapter 自己保证，不应把“两个能跑”外推成无限并发。

### 7. 固定 9.6k 开销可接受 —— **存疑**

**[已验证]** 9.6k 只是某组配置下的量级，不是固定常数。`probe/logs/appserver-tamed.ndjson:15` 是 `inputTokens=9475, cachedInputTokens=5888`；同一报告还证明它受 AGENTS、MCP、工具和 catalog 配置影响。DSH 自己的 system 与 dynamicTools 还要另算。

**[已验证]** 报告自己已经写明“第一轮每个新 thread 都付”（`probe/REPORT-codex-protocol.md:661-665`）。因此它在持久 thread 上可摊薄，在 `codex-cli-chat` 的每请求 ephemeral thread 上就是每请求重新支付。跨新 thread 的服务端 prefix cache 是否命中没有对照实验，不应拿同 thread 的缓存数据抵销这笔成本。

### 8. 路由即档位 —— **成立；但配置生效边界必须写成 remount，而非 live update**

**[已验证]** `LlmCallConfig` 确实只有 provider/model/reasoningEffort/temperature/maxTokens/stop，没有 provider 私有扩展位（`LLM/call-config.ts:15-34`）。把工具模式放 provider 路由能进入会话头，方向合理。

但路由、model 必须纳入 thread 状态键；同一 adapter 拥有 `codex-cli` 和 `codex-cli-chat` 时，DSH 会保留二者之间的 replayState，不应只按 sessionId 复用。新增 fast 路由可在普通 config 修改触发 remount 后由示例 `apply()` 注册，但这与 pi-ai 式不 remount 的 live update 是两回事。

## 二、发现的问题（按严重度排序）

### P0

#### P0-1. 按文档算法，正常工具第二步乃至普通下一轮都判成“历史漂移”

**[已验证]** DSH 行为与文档逻辑直接矛盾。

设计第 7 节要求“sessionId 命中且**摘要与上次一致**且存在 pending → 恢复；摘要不一致 → interrupt/fork/rebuild”（`docs/DESIGN.md:315-320`），第 13.2 节又规定 expected 非空才恢复（`:522-535`）。

但调用 N 的入口消息不可能包含调用 N 尚未产生的 assistant 输出。DSH 随后必然追加：

- 工具路径：assistant tool-call + 一个或多个 tool result（`LOOP/agent.ts:572-603`）；
- 普通路径：上一轮 assistant + 新用户消息。

所以调用 N+1 的完整历史摘要必然不同于调用 N 的入口摘要。按已写出的判据，正确路径反而永远进入漂移重建，pending 被 interrupt。这不是实现细节，是状态机规格本身错误。

必须存“已确认的公共前缀”并显式分类尾部，而不是比较完整历史相等。

#### P0-2. pending 恢复会静默吞掉 steering、工具附加上下文和取消后的新用户输入

**[已验证]**

DSH 支持 next-step 输入（`LOOP/agent.ts:400-407`），会在后续 step 把它提交到 surface 并重新 derive messages（`:468-485`）。工具执行也能返回 `additionalContexts`（`:600-602`）。

设计恢复入口却只读取“上一轮 assistant tool-call + 对应 tool result”，随后继续原 codex turn（`docs/DESIGN.md:526-535`）。只要 `messages` 尾部还多了一个 user/system/developer 消息，它就不会进入 `turn/start`，设计也没有调用 codex `turn/steer`。

具体失败路径：模型调用工具 → DSH 执行工具时用户 steer/cancel → DSH 追加输入和工具结果 → 下一次 `stream()` 命中 expected → adapter 只回工具结果 → 新输入从未发给模型。最后 DSH 看到的是旧 codex turn 的回答，属于静默错答。

也不应简单补一个 `turn/start`：`probe/logs/review-glm-steer.log:15-23` 显示 pending 期间再次 `turn/start` 返回同一 turnId，且这次恢复随后未在探针等待窗内完成。这里必须使用明确的 steer/abort 状态机。

#### P0-3. usage 映射把缓存 token 重复计数，既错账又会破坏 DSH 的精确合计校验

**[已验证]**

DSH 要求 `inputTokens` 是**未缓存输入**，cached read/write 单独上报（`LLM/types.ts:174-195`）。token-meter 实际会把三者相加（`dsh-token-meter/src/index.ts:56-62`）。

codex 抓包则明确是：`inputTokens=9475`、`cachedInputTokens=5888`、`outputTokens=6`、`totalTokens=9481`（`probe/logs/appserver-tamed.ndjson:15`）。即 codex 的 input 已含 cached，total = input + output。

设计却直接做 `last.inputTokens → inputTokens`、`cachedInputTokens → cacheReadTokens`（`docs/DESIGN.md:173,304`），会把 prompt 错算成 `9475 + 5888 = 15363`。而且 DSH 在 cacheRead/cacheWrite 都存在时要求 `totalTokens-outputTokens` 与三个输入桶精确相等，否则直接丢弃该 usage（`dsh-token-meter/src/turn-usage.ts:92-110`）。所以这套映射会同时造成：

1. context pressure 虚高、提前压缩；
2. 精确 turn usage 被判定矛盾后消失。

正确映射是 `uncached = last.inputTokens - last.cachedInputTokens`，cacheRead 单列；`last.totalTokens` 可在一致性检查后保留。

#### P0-4. `codex-cli-chat` 按现有两句话拼起来就是“每轮失忆”

**[已验证]**

设计一处规定“只发新增 user 文本，历史由服务端持有”（`docs/DESIGN.md:152-163,290-297`），另一处规定 chat 路由每次都走 `ephemeral` 新 thread（`:483-494`）。新 thread 没有旧历史，两者不应同时成立。

若只发新增文本，第二轮起模型看不到第一轮；若补发完整历史，则每轮承担全历史序列化、输入 token 和延迟，并且仍每轮支付新 thread 固定开销。现有 M0/M4 验收只问一次“解释闭包”，根本暴露不了这个问题。

chat 应复用该 session 自己的持久 thread；one-shot 辅助调用才适合每请求 ephemeral。

### P1

#### P1-1. 对 replayState 的理解不完整；`{threadId,turnId}` 不应恢复挂起工具调用

**[已验证]**

`forAdapter()` 只在“历史 provider 当前由同一个 adapter **实例**持有”时保留 replayState，否则重建一个不带 replayState 的 source（`LLM/index.ts:1041-1055`）。这意味着：

- 历史 `source.provider` 当前由另一个 adapter 实例持有时会丢，典型是跨 provider 家族或路由被其他 adapter 接管；
- `codex-cli ↔ codex-cli-chat` 因共享同一实例反而**不会丢**；
- 仅插件 reload 并不必然丢：新调用时若新 adapter 已接管同一 source route，`forAdapter` 仍会通过。它比较的是**当前 owner**，难以识别 replayState 的生产者实例，所以 adapter 必须在 envelope 里自验 generation/version，不应靠 DSH 防止旧游标误用；
- `blocks[]` 数量与实际块数不一致时，assembler 也会丢整个 envelope（`LLM/assembler.ts:135-149`）。设计只放 `response`、不放 `blocks` 可避免这一类；
- 失败只落 `assistant/attempt`，不会把 finish 里的 replayState 放进派生历史（`LOOP/agent.ts:548-553`）；
- 压缩可以 shadow 掉携带 replayState 的整条 assistant 消息。

丢了以后，adapter 收到的是普通 assistant 文本，必须冷启动并从当前 messages 重建，不应假定 thread 游标还在。

更关键的是，恢复 pending 还需要 `serverRequestId`。它只存在进程内 JSON-RPC 连接上，设计的 replayState 并不保存，也难以在 app-server 重启后重新取得。因此 `{threadId,turnId}` 最多帮助已完成 turn 做 `thread/resume`，**不应承诺进程重启后的暂停—恢复**。

而当前第 7、13 节实际只查内存 `sessionId` 映射，根本没定义如何从 messages 读取 replayState；写着“持久化用于恢复”，状态机却没有这条入口。

#### P1-2. DSH 自动重试没有独立分支，会在旧 thread 上重复发同一用户输入

**[已验证]**

失败重试在同一 step 的 `while (true)` 内重新 prepare/build request（`LOOP/agent.ts:449-485`），`dsh-llm-retry` 决定 retry 后 `continue`（`:548-570`）。失败 attempt 不进入模型历史。默认 retry policy 会重试 EMPTY_RESPONSE/RATE_LIMIT/SERVER/TIMEOUT/TRANSPORT（`LLM/retry-policy.ts:15-25`）。

设计没有 attempt 状态：

- 若 pending 已清，按“冷入口复用 thread + 新增 user”会把同一用户输入再发一次；
- 若旧 codex turn 仍 active，可能直接冲突；
- 若曾流出部分文本，DSH 不会把失败 attempt 的文本作为正式 assistant 历史，adapter 必须自行决定续传还是从头重放，不应按普通新 turn 处理。

需要 per-session attempt id、turn 状态和 retry 分类，不应只靠 historyDigest。

#### P1-3. 报告给出的 `in-history` 能力声明与 codex thread 模型不兼容

**[已验证]**

`probe/REPORT-dsh-llm.md:746-758` 的 skeleton 声明 `toolUpdate:'in-history'` 和 `systemPromptUpdate:'in-history'`。但设计的 baseInstructions 与 dynamicTools 都只在 `thread/start` 设置。

DSH 因此会：

- 把变化后的 system prompt 追加为后续 system message，而非总重写头节点（`LOOP/runtime-context.ts:99-120`）；
- 保留 tool-addition/removal developer 消息，并给出按历史投影的工具集（`LLM/content.ts:439-509`）。

adapter 却只发新增 user 文本，既不重设 baseInstructions/dynamicTools，也不定义如何翻译这些 system/developer 增量。结果是工具或提示变更被静默漏掉。

在实现真正的增量语义前，这两个字段都应留空：DSH 随后会提供当前完整工具并移除 developer update 消息（`LLM/content.ts:445-451`），adapter 检测指纹变化后重建 thread。

#### P1-4. `outputSchema` 是不存在的 DSH 输入映射

**[已验证]**

`GenerateOptions` 没有 `outputSchema` 或 `response_format` 字段（`LLM/types.ts:564-605`），`LlmCallConfig` 也没有（`LLM/call-config.ts:15-34`）。所以 `docs/DESIGN.md:299,386,443` 的“outputSchema 可用”没有请求来源。

DSH 的结构化子 agent 实际注册一个普通 `structured_output` 工具，并要求模型调用它（`dsh-subagent/src/structured.ts:75-105`）。它走 dynamicTools，不会变成 codex `turn/start.outputSchema`。除非另定义一个私有调用方及扩展契约，M4 的 outputSchema 项应删除；不应声称 DSH 结构化输出已对齐。

#### P1-5. `cwd:null = DSH 会话工作目录` 没有可用的请求侧来源

**[已验证]**

`GenerateOptions` 不含 cwd（`LLM/types.ts:564-605`），示例插件又只 `inject=['llm']`（`docs/DESIGN.md:69-85`）。因此 adapter 难以兑现第 15 节的 `cwd:null`（`:755-757`）。

DSH 的 cwd 在 `Session.header.cwd`（`SESSION/index.ts:117-120`）。需要注入 `sessions` 并按 sessionId 读取 live session（`SESSION/index.ts:1450-1457`），同时定义 cold/hand-built 无 session 时的 fallback。这个遗漏还会直接破坏“cwd 指向无 AGENTS 目录”的提示污染缓解方案。

#### P1-6. 打包文件清单遗漏 `lib/`，本地目录安装会掩盖这个故障

**[已验证]**

运行时代码被拆到 `lib/adapter.js / appserver.js / session.js / stream.js / catalog.js`（`docs/DESIGN.md:574-589`），但报告给出的 `package.json files` 只有 index、patch、locale、docs、icon、README（`probe/REPORT-dsh-llm.md:541-557`），没有 `lib`。

`DOC/host-plugin.md:31-37,45-52` 明确要求所有 runtime 文件进 `files`，并指出本地目录安装是 link checkout，`files` 不过滤链接目录。于是 M5 的本地安装验收会通过，真正 pack/publish 后却在 import `lib/*` 时失败。必须补 `lib` 并检查实际 packed file list。

#### P1-7. 用户 patch 不是深合并；fast 的 remount 生效边界没有写清

**[已验证]**

loader 对同 id row 的 `config` 是**整体替换**，不是深合并（`DOC/composition-reference.md:7-13`）。设计第 15 节给用户的示例只写一个 route（`docs/DESIGN.md:765-773`），若照抄，会替换整个插件 config；必须 restate 完整配置，而不是只给被改字段。

示例 `apply()` 只在挂载时执行 `Object.keys(config.routes)` 和 `registerAdapter()`（`:69-85`）。普通 config 修改会 remount（`DOC/configuration.md:12`），所以“只改配置、不重装”可以在 **remount 后**成立；但如果设计想要 pi-ai 式不 remount 的 live update，就还缺 `.volatile()`、`loader/volatile-update` 和原子 `registration.replace/directory.replace`。文档应明确“修改后 remount 生效”，不要写成配置一出现就即时注册。

#### P1-8. Models 页“可正常显示/编辑”被过度承诺，settingsPath 也尚未与 schema 对齐

**[已验证]**

- picker 的两组模型可以正常出现，前提是 `listModels/resolveModel` 正确（`dsh-api-session-controller/src/catalog.ts:20-72`）。
- 现有 `opencode-go/huoshan` 是 `llm-pi-ai.providers` 下的路由（本机 `~/.dsh/profiles/desktop/cordis.patch.yml:23-174`），新增独立 row 不触碰它们，路由名 `codex-cli*` 无冲突。
- `agentDefaultModel` 只是 `{provider,model,reasoningEffort}` 字符串配置（`dsh-agent-default-model/src/index.ts:23-55`），可指向新路由；UI 选择时还会检查 catalog membership 和 `resolveCallConfig`（`dsh-api-session-controller/src/commands.ts:166-185`）。

但 Models 设置页的专用 editor 只认识 `llm-deepseek` 和 `llm-pi-ai` namespace，其他 namespace 一律 `unknown`，只显示 advanced hint 并禁用提交（`dsh-client-ui-settings-models/src/client/ProviderEditor.tsx:161-166,646-660,676`）。所以“显示 row”可以，“正常编辑模型/重试”不行，除非另做 UI 扩展。

另外草案 Config 使用 `routes`，示例注册却写 `settingsPath:['providers',provider]`（`docs/DESIGN.md:74-83`）。若照此实现，设置路径与 schema 根本不一致；应为 `['routes',provider]`，并先通过 settings schema 验证。`declared:true` 的语义也应改为 false/省略：它表示 adapter 不内置、由用户手工声明的路由，不是“这个路由有配置”（`LLM/types.ts:263-272`）。

#### P1-9. 长工具暂停已有恢复失败，10 分钟 idle 回收会扩大故障面

**[已验证]** 75 秒 hold 可完成；660 秒 hold 后应答，随后 180 秒仍无完成事件（`probe/logs/review-glm-hold75.log:15-28`、`probe/logs/review-glm-hold.log:17-32`）。设计却同时允许 DSH 工具/审批长时间等待，并设自己的 10 分钟 idle 回收（`docs/DESIGN.md:549-555,759-763`）。恰好在长审批附近，adapter 可能 interrupt/archive 一个 DSH 稍后还要返回结果的 turn；即使不回收，现有长暂停实测也没有恢复保证。需要端到端 deadline、超时协商和失败后的完整重建路径，不应把 20 秒探针当通用保证。

### P2/P3

#### P2-1. `openai-codex` 的冲突原因说错了

**[已验证]** pi-ai 的 catalog 会被全部加入 **configurable directory**（`PI/index.ts:138-171`），但 live adapter 只注册当前 profiles 的 key（`:313-335`）。当前 profile 只有 `opencode-go/huoshan`，所以 catalog 中存在 `openai-codex` 本身不会触发 `DUPLICATE_ADAPTER`；真正重复注册 directory 才可能是 `DUPLICATE_DIRECTORY`，只有该路由已被激活时才会有 adapter 冲突（`LLM/index.ts:452-459,520-533`）。选 `codex-cli` 没问题，但决策记录的证据和错误码错误。

#### P2-2. 启动参数漏掉了报告已验证的 MCP 降本项，9.6k 更加不应当固定值

**[已验证]** 报告说 `-c 'mcp_servers.node_repl.enabled=false'` 是 verified fix（`probe/REPORT-codex-protocol.md:239-246`），推荐启动命令也包含它（`:258-272`），设计第 5.2 节却漏掉了（`docs/DESIGN.md:270-284`）。残余 MCP/用户配置不同会改变固定开销和首 token 延迟。

#### P2-3. 简单忽略 `maxTokens` 会破坏辅助调用的终止语义

**[已验证]** 压缩把 `max-tokens` 当成“摘要不完整”错误（`dsh-compaction-basic/src/summarizer.ts:196-210`），title 也显式区分该 finish（`dsh-session-title-llm/src/index.ts:170-178,197-218`）。仅“本地预算告警”不够。至少要在输出超过 cap 时终止并返回 `max-tokens`，或明确声明该路由不支持这些辅助用途；静默返回 `stop` 会把截断摘要当完整摘要。

#### P3-1. `nativeAuth:{env:[],oauth:false}` 比旧报告的 `oauth:true` 更正确，但不会带来可编辑的 keyless UI

**[已验证]** 专用 editor 对 `env.length===0 && oauth===true` 才隐藏 key 输入（`ProviderEditor.tsx:464-483`）。当前新 namespace 已是 unknown editor，因此这个字段主要是目录元数据，不等于 Models 页已适配 CLI 认证。不要再把“目录里写了 nativeAuth”当成 UI 验收完成。

## 三、我认为设计遗漏的

1. **[已验证] 没有请求 attempt 身份和状态转换表。** 需要区分 new-turn、tool-resume、retry、steer、rewrite、route/model switch；sessionId + 全文 digest 不足以表达这些状态。DSH 没把 turn/step/attempt id 放进 GenerateOptions，adapter 必须自行按 session 计数并记录消息 id 前缀。
2. **[已验证] 没有“DSH 不再发起下一次 stream”的 pending 清理。** 工具可 `concludeTurn`，loop 会直接结束（`LOOP/agent.ts:592-603`）；会话取消/销毁也一样。只等下一次 stream 或 10 分钟 idle 会留下悬挂 codex turn。需要监听 session turn/end/disposed 并 interrupt/archive。
3. **[可推断] 没有定义每 session/thread 的串行队列。** 单进程多 thread 不代表同 thread 可并发 turn。主 loop 串行，但辅助调用、直接 `ctx.llm.stream` 和未来路由切换仍可能交错；需要 per-thread mutex 和全局 RPC id 分配。
4. **[已验证] 图片落盘方案没有使用 DSH 的 execution-world 映射。** `resolveImageAttachmentAccess()` 已提供 host attachment → 当前工具执行世界只读路径的桥（`LLM/content.ts:12-44`）。简单“把引用落盘”会制造重复文件、错误路径或不可读 localImage。
5. **[已验证] 原生 codex 工具仍可在 DSH 日志外读文件。** read-only 只限制写，不会把 `commandExecution` 变成 DSH 工具事件；adapter 过滤通知只是隐藏证据。这与“DSH agent loop 完全权威、日志完整”冲突，需要硬禁原生工具或明确降级承诺，而不是只改文案。
6. **[已验证] Models 设置页需要自己的 UI 扩展或明确只读。** 仅注册 directory 不会自动得到 codexBin、routes、models、retryPolicy 的表单。
7. **[已验证] 打包验收缺实际 packed artifact。** 本地目录 link 验收难以发现 `files`、exports、资源路径问题；应在 M5 增加 pack 文件清单检查及从打包产物安装。
8. **[可推断] 150 ms 静默窗没有协议依据。** 它既不是 DSH 块边界，也不是 codex turn/item 完成边界；慢到达的第二个并发调用会被拆成两批，第一批 pending 已上抛后难以统一恢复。需要以 codex item/turn 状态确定边界，或证明 app-server 的保证，而不是调参碰运气。
9. **[已验证] 跨 route/model 的缓存键未定义。** provider、model、effort、system/tools 指纹、cwd、CLI 版本和 adapter generation 都可能使旧 thread 不可复用；sessionId 单键会在切换后串状态。

## 四、如果只能改三件事

### 1. 重写会话/turn 状态机，先删除“全文摘要相等即恢复”和 chat ephemeral

- 状态键至少为 `(sessionId, provider, model, routeEpoch)`；purpose 调用完全独立。
- 保存已确认的消息 id 公共前缀、provider/model/effort/system/tools/cwd 指纹、codex thread/turn、pending requestId、当前 attempt 状态。
- 明确五类入口：`new-turn`、`tool-resume`、`retry`、`steer`、`rewrite`。tool-resume 的尾部必须精确等于上次 assistant tool-calls + 对应 results；尾部还有其他消息时走 `turn/steer` 或终止旧 turn 后新建，不应丢弃。
- surface replacement、route/model switch、replayState 不可用时新建 thread 并重放当前 DSH 投影；不要假装 codex `thread/fork` 能表达摘要替换。
- chat 复用持久 thread；只有 title/auto-review 等 one-shot 才 ephemeral。pending 在 turn/end/disposed 时主动 interrupt，并为长审批定义超时后的重建路径。

### 2. 按 DSH 真契约重做能力投影与 usage

- `inputTokens = codexLast.inputTokens - codexLast.cachedInputTokens`，`cacheReadTokens = codexLast.cachedInputTokens`；校验 total，禁止双算。
- 未实现增量 system/tools 前，不声明 `systemPromptUpdate/toolUpdate:'in-history'`；指纹变化就重建。
- 删除 DSH 不存在来源的 `outputSchema` 承诺；结构化输出走 DSH 工具协议。
- 对 `maxTokens` 实现真实截断 + `max-tokens`，或对该辅助用途 fail fast；采样 no-op 要在能力元数据/文档中一致。
- 图片使用 `resolveImageAttachmentAccess()`，cwd 通过 `sessions` 获取。

### 3. 修正 bundle/config/UI 验收，不要拿本地 link 和 picker 冒充完整集成

- `package.json files` 加入 `lib`，验证真实 packed 文件清单和安装产物。
- 文档明确 profile patch 的 config 整体替换语义，示例给完整 config。
- fast 要么声明“修改后 remount 生效”，要么实现 volatile update + `registration.replace/directory.replace`。
- `settingsPath` 改成实际 `['routes',provider]`，`declared` 改 false/省略；若不做自定义 Models editor，就明确设置页只读，只验收 picker、路由隔离和 agentDefaultModel。
- 验收增加：两轮 chat 记忆、工具途中 steer/cancel、自动 retry、压缩后继续、fork 后隔离、usage 精确合计、route 切换、真实 pack 安装。

## 五、总体判断

**需重大修改。** 原生 `LlmAdapter + codex app-server` 的方向成立，但当前设计对 DSH 的消息派生、工具步边界、usage 桶、replayState 和配置 UI 有多处实质性误解；按现稿实现会出现正常工具循环难以恢复、用户输入被吞、聊天失忆和 token 错账，不应进入“3 天可日常使用”的交付承诺。
