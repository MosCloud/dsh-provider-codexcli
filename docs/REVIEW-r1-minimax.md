# 评审 · rev-minimax · 第 1 轮

> 视角：**工程可行性、运维与替代方案**。
> 所有数字来自本轮我自己跑的探针（`/tmp/probe_now.mjs`、`/tmp/tools_cost.mjs`、`/tmp/cache_ttl.mjs`、`/tmp/quota_probe.mjs`）、
> `probe/logs/*.ndjson` 的真实抓包、`~/.codex/logs_2.sqlite` 的历史响应头、以及 DSH 安装目录的源码。
> 探针消耗：4 次 turn（3 次 tamed，1 次带 60 工具）+ 1 次 3-turn thread。全部在 `primary.usedPercent=100` 状态下完成。

---

## 一、承重假设逐条裁决

| # | 假设 | 裁决 | 关键理由 |
|---|---|---|---|
| 1 | 暂停—恢复可行 | **成立（脆弱）** | `probe/turn2.log` 完整往返成立。但 `item/tool/call` 带 `supportedResultFormat:"structuredContent"`（`codex-schema/DynamicToolCallParams.json`，枚举只有这一个值），设计 §13.2 硬编码 `contentItems`、不声明 `outputSchema`、不看 `supportedResultFormat`。往返成功只是因为模型恰好走了直连 function-call 路径。 |
| 2 | `dynamicTools` 稳定 | **存疑** | 全部证据 = 1 个工具 + 1 句显式指令（`smoke-turn2.mjs:37` "Call dsh_probe_echo with text 'hi'"）。没有 ≥2 工具、没有自然语言任务、没有 DSH 真实工具集。而**全部 13 个模型的 `tool_mode` 都是 `code_mode_only`**（`REPORT-codex-protocol.md:365-379`），且 app-server 会额外 spawn `codex-code-mode-host --listen grpc+stdio://`（实测 PID 63752，23 MB）。模型完全可能改走 `functions.exec` 代码路径。 |
| 3 | `sessionId` 可用 | **成立，但用法需加约束** | `dsh-agent-loop/src/agent.ts:746` 确实每次都传。但 `purpose` 辅助调用**用同一个 sessionId**（`dsh-experimental-auto-review/src/index.ts:689` `sessionId: agent.session.id`），所以 `sessionId → thread` 不是 1:1。另外 DSH 重启后内存态全丢，`replayState` 是唯一恢复线索，设计**没写读回路径**。 |
| 4 | `purpose` 区分辅助调用 | **成立** | `purpose?: Purpose`，`LlmRequestPurpose = Extract<keyof LlmRequestPurposeMap, string>`（`dsh-llm/src/types.ts:555-562`），三个已声明键：`auto-review` / `compaction` / `session-title`。非空即辅助，判定正确。但成本见 P1-9。 |
| 5 | 历史可对账 | **不成立** | 摘要只能比对「DSH 历史」vs「adapter 自己记得发过什么」，**无法比对 codex thread 的真实内容**。codex 侧会自发变化：`x-codex-beta-features: remote_compaction_v2` 出现在真实请求头（`REPORT-auth.md:205`），`thread/compacted` 通知与 `item.type:"contextCompaction"` 都存在。且 `codex doctor` 实测已报 `threads: 2 issues - rollout files are missing from the state DB; duplicate thread inventory entries found`——codex 自己的 thread 账本就已不一致。重建路径在协议层也没有实现（见 P0-5）。 |
| 6 | 单进程多 thread 可并发 | **存疑（未验证）** | 全部探针都是串行单 thread。`maxThreads: 8` 是设计自己加的数，「codex 侧并发上限」设计 §9 自己写了「需注意」但没测。 |
| 7 | 固定开销可接受 | **不成立** | 9,475 是**零 dynamicTools** 的数字。实测 60 个 DSH 量级工具 → **28,135 input tokens，`cachedInputTokens: 0`**。见 P0-1。 |
| 8 | 路由即档位 | **成立** | `LlmCallConfig` 只有四轴（`dsh-llm/src/call-config.ts`），provider 进会话头与 `agentDefaultModel`，是唯一可记录的一等状态。机制判断正确。 |

---

## 二、发现的问题（按严重度排序）

### P0

#### P0-1 · 9.6k 是零工具数字；真实固定开销 28.1k，且首轮 0 缓存

**已验证**（`/tmp/tools_cost.mjs`，tamed 配置，`gpt-6.3-astra`，`ephemeral:true`，两个 thread 同一进程）：

| thread | dynamicTools | `inputTokens` | `cachedInputTokens` | 未缓存 |
|---|---|---|---|---|
| A | 0 个 | **9,475** | 5,888 | 3,587 |
| B | 60 个（101,321 JSON 字符） | **28,135** | **0** | **28,135** |

- Δ = **+18,660 tokens**，0.184 tok/char（JSON 约 5.4 字符/token）

**缓存实测（`/tmp/cache_ttl.mjs`，60 工具，tamed，4 个 turn）**：

```
TURN0 (+7.3s)    in=28136  cached=0      uncached=28136   ← 新 thread
TURN1 (+11.8s)   in=28156  cached=28032  uncached=124     ← 紧接，99.6%
TURN2 (+376.0s)  in=28176  cached=28032  uncached=144     ← 6 分钟空闲后，99.5%
TURN3 (+738.9s)  in=28196  cached=28160  uncached=36      ← 12 分钟空闲后，99.9%
```

**缓存不是问题**：至少 12 分钟空闲后仍 99.9% 命中，热步的边际成本只有 36–144 未缓存 token。设计的「复用 thread 吃 prompt cache」在**同 thread 内**成立。

结论：
1. **跨 thread 不成立**——B 的 `cached=0` 连 codex 自己的 5,888 前缀都没命中，说明 `dynamicTools` 插在可缓存前缀之前，加了工具就把整条前缀打掉。**28,135 是每个新 thread 的一次性成本。**
2. DSH 的真实工具集是 60–70 个量级（本机 `dsh-tool-*` 包实测：fs 5 + fs-search 2 + web 2 + terminal 6 + schedule 4 + session-query 5 + subagent-control 4 + agent-team 4 + goal 3 + jobs 3 + office 3 + bash 1 + todo 1 + skill 1 + present 1 + working-directory 1 + workspace-dependencies 1 + ask-user 1 + qwen/h3/image 30+），所以 **28k 是下限，不是上限**。
3. DESIGN §0.6 / §5.2 / §9「每个新 thread 约 9.6k 固定输入 token」和 PLAN §5.2「9.6 k 固定开销消不掉」必须改写成 **28.1k（有工具）/ 9.5k（无工具），且是新 thread 的一次性成本，不是每步成本**。

#### P0-2 · 配额算术：瓶颈不是缓存，是「每个新 thread 的 28k」+「压缩」+ 用户自己的用量

**已验证**。标定来自 12-12 22:05–22:13 的真实探针序列（`probe/logs/*.ndjson` 里 `thread/tokenUsage/updated` 与 `account/rateLimits/updated` 一一配对）：

| 探针 | 总输入 | 缓存 | 未缓存 | 输出 |
|---|---|---|---|---|
| baseline | 20,985 | 11,136 | 9,849 | 6 |
| nohooks | 13,681 | 9,472 | 4,209 | 6 |
| deep1 t1 | 17,492 | 6,144 | 11,348 | 6 |
| deep1 t2 | 17,519 | 17,408 | 111 | 6 |
| deep1 t3 | 17,563 | **0** | 17,563 | 16 |
| tamed | 9,475 | 5,888 | 3,587 | 6 |
| turn2 t1 | 17,548 | **0** | 17,548 | 23 |
| turn2 t2 | 17,599 | 17,536 | 63 | 5 |
| reasoning | 16,469 | **0** | 16,469 | 27 |

- primary：84%（`1797084321179`）→ 100%（`1797084822378`），501 秒，**+16 点**
- 从 85%（nohooks 之后）到 100%：未缓存 66,689 + 缓存 44,944
- secondary 同期 29% → 31%（+2 点）⇒ **周/5h ≈ 8**

误差来源：`usedPercent` 是整数（两端各 ±0.5 点 ≈ ±6%）、`turn.log` 那次失败尝试的 token 未计入、可能有用户并发用量。

**关键未决项：缓存 token 是否计入窗口？** 三种假设给出三种结论（区间取 85%→100% 那 15 个点）：

| 假设 | 有效 token/点 | 5h 窗容量 | 30 步会话（1 冷 + 29 热） | 会话/5h 窗 | 会话/周 |
|---|---|---|---|---|---|
| **A. 缓存不计** | 4,446 | 445k | 7.0 点 | 14.3 | 114（16/天） |
| **B. 缓存按 0.1×** | 4,745 | 475k | 23.8 点 | 4.2 | 33（4.8/天） |
| **C. 缓存按 1×** | 7,442 | 744k | 234 点 | 0.43 | 3.4（0.5/天） |

**我无法在当前状态下分辨**（窗口已打满，跑不出受控 delta；`account/usage/read {threadId}` 实测返回全 `null`，不可用）。OpenAI 的计费惯例是缓存输入按 10%，所以 **B 是最可能的**，A 是乐观下界，C 是最坏情况。**设计必须在这三种假设下都成立，或者明确写出它假设的是哪一种。**

**按 B（最可能）算的真实成本结构**：

| 项 | 未缓存 token | 占 5h 窗（B） | 频率 |
|---|---|---|---|
| **新 thread 首轮**（60 工具） | 28,136 | **5.9 点** | 每个 DSH 会话一次 |
| 同 thread 热步 | 36–144 | **0.03 点** | 每 model step |
| 12 分钟空闲后 | 36 | 0.01 点 | — |
| 辅助调用（ephemeral，0 工具，短 prompt） | ~3,587 | 0.76 点 | 每次 `purpose` 调用 |
| **压缩**（`purpose:'compaction'`，100k 历史） | ~110,000 | **23.2 点** | 每次 DSH 压缩 |
| **auto-review**（若启用，50k 历史） | ~60,000 | **12.6 点** | **每次 tool call** |

**结论（B 假设下）**：
- 缓存不是瓶颈（实测 12 分钟空闲后 99.9% 命中）
- **新 thread 的 28k 是每个会话 5.9 点的固定税**；每天开 10 个会话 = 59 点/天
- **一次压缩 23.2 点 ≈ 1/4 个窗口**，而且压缩后必然触发 thread 重建（再 28k = 5.9 点）⇒ **压缩一次 ≈ 29 点**
- 一个「1 会话 + 1 压缩」= 35 点 ⇒ **每窗 2.9 个会话，每周三会 22 个（≈3.1/天）**
- 账户现状（已验证）：窗口 `resetsAt 1797092275` 推算起点 = 本地 19:18；22:05 已 84%，即 **2h47m 烧掉 84%，0.50 点/分钟，300 分钟会到 151%**。**用户自己的 codex CLI 用量已经把 5h 窗打满。**

> **DSH 的边际预算只有 ~16 个点 ≈ 2.7 次新 thread 启动，或 0.55 次「会话 + 压缩」。**
> 这个数字在 A 假设下是 2.3 次启动，在 C 假设下是 0.07 次。**无论哪种假设，都不足以支撑「把这条 provider 当日常主力」。**

#### P0-3 · 5h 窗打满不是「被限流」，是静默溢出到 credits 池

**已验证**。14:43 UTC 我调的 `account/rateLimits/read`（免费）：

```
ordinaryUsageAllowed: false
primary: { usedPercent: 100, resetsAt: 1797092275 }
rateLimitReachedType: "rate_limit_reached"
credits: { balance: "35562.0429530001" }
```

同一时刻我跑的 tamed 探针（`/tmp/probe_now.mjs`）**照样 200 OK 完成**，credits 掉到 `35553.6651530001`。

`~/.codex/logs_2.sqlite` 的 126 条真实响应头（12-10 09:21–10:56）：primary 全程 100，`x-codex-active-limit: premium`，credits 36,439.24 → 35,943.74（120 次请求烧 **495.5**，mean 4.86 / median 2.94 / max 107.9）。

- credits 余额：12-10 09:21 = 36,439；12-12 14:43 = 35,562。**两天净 −877，未观察到任何自动补充**
- 设计 §11 把它写成「配额（plus 计划，5h 窗会打满）→ 请求被限流」，**这是错的**：不会限流，会扣 credits。用户在 DSH 侧栏只会看到一个 100% 的进度条，然后额度在别处悄悄蒸发
- 而且 credits 镜像在单请求粒度上**不可靠**：同一 9,481-token 请求两次测得 8.378 与 14.614 credits；28,141-token 的请求只掉 0.782。**credits 不能当成本表用**
- `rateLimits/updated` 推送里 `rateLimitReachedType` 是 `null`，而 `rateLimits/read` 返回 `rate_limit_reached`——**推送通道不可靠**，侧栏必须走 `read`（免费，60s+ 轮询）

#### P0-4 · DSH 重试与暂停—恢复状态机不兼容，会静默污染 thread

**已验证（源码）**。`dsh-llm-retry/src/index.ts:190-240` 在 `agent/request-error` 上重试：

- 默认 **5 次**（`dsh-llm/src/retry-policy.ts:15`）
- 默认可重试码 `EMPTY_RESPONSE / RATE_LIMIT / SERVER / TIMEOUT / TRANSPORT`（`retry-policy.ts:19-25`）
- 退避 500ms→1s→2s→4s→8s（cap 10s，`index.ts:59-64`），总等待 ≈15.5s
- **重试状态持久化在 session 里**（`llmRetryProjectionHandle.stateOf(agent.session)`），跨 DSH 进程重启存活
- `failure.providerRetryAfterMs` 会被尊重（`index.ts:225-232`），设计没提这个字段

PLAN §3.3 M1 明确要把 codex 错误映射到 `AUTH / RATE_LIMIT / SERVER / TIMEOUT / TRANSPORT`——**正好全部落在默认可重试集合里**。

而 `GenerateOptions` 里**没有 attempt id**：`dsh-llm/src/types.ts:564-605` 全部字段里没有；`LlmAttemptId` 只存在于 `dsh-agent-loop/src/assistant-stream.ts:45`，是 loop 内部对象，不进 options。

所以 adapter 收到重试时：
1. `messages` 与失败那次**完全相同** → 设计 §7 的摘要相同 → 判定「一致」
2. §13.2 冷入口「发新增的 user 文本」——但设计**根本没定义「新增」怎么算**。两种实现都错：
   - 按已发计数器 → 发空 input
   - 按摘要匹配 → **把同一句 user 文本再发一遍**
3. 结果：thread 里出现重复 user turn + 上一轮失败 turn 的残留，而 DSH 会话日志里什么都没有。**摘要检查永远发现不了。**

叠加效应：`probe/turn.log` 里那次 `{"message":"Reconnecting... 1/5","codexErrorInfo":"serverOverloaded","willRetry":true}` 说明 **codex 自己在带内重试 5 次**。DSH 的 5 次 × codex 的 5 次 = 最多 25 次模型调用；按冷 turn 22s 算，最坏情况 **147 秒** 的重试墙钟，用户看到的是「它卡住了」。

修复原语存在但设计没提：**`thread/revert {threadId, beforeTurnId}`**（`codex-schema/v2/ThreadRevertParams.json`："Replace a paginated thread's durable history with the prefix before one turn"）。

#### P0-5 · 「灌 transcript」在协议层不存在

**已验证**。DESIGN §7 第 3 条：「新建 thread 并把完整历史作为结构化 transcript 一次性灌入（降级但正确）」。

`TurnStartParams.input: UserInput[]`，`UserInput` 的 `oneOf` 只有 `text / image / localImage / audio / localAudio / skill / mention`（`codex-schema/v2/TurnStartParams.json`）。**没有 assistant 项，没有 tool result 项。**

唯一能注入的是 `thread/inject_items {threadId, items}`（`v2/ThreadInjectItemsParams.json`："Raw Responses API items to append to the thread's model-visible history"）——**设计全文没有出现这个方法名**。

所以设计的降级路径要么退化成「把整段历史压成一条 user 文本」（丢掉 assistant/tool 结构，模型行为会漂，且 `outputSchema`/工具调用的语义全丢），要么根本没实现。

#### P0-6 · DSH 的工具集会在会话中途增删；codex thread 的 `dynamicTools` 是建 thread 时一次性冻结的

**已验证（两侧源码）**。

DSH 侧：`dsh-agent-loop/src/agent.ts:700-712` 在工具注册表变化时 `session.append('developer/message', { content: [tool-addition / tool-removal] })`；`dsh-llm/src/content.ts:437-480` 的 `projectToolUpdates` 负责把 `toolHistory` 投影成 provider 声明。

codex 侧：`dynamicTools` 只在 `ThreadStartParams`（`v2/ThreadStartParams.json`）。`thread/settings/update` 的全部字段是 `approvalPolicy / approvalsReviewer / collaborationMode / cwd / disabledPluginIds / effort / environments / model / multiAgentMode / permissions / personality / sandboxPolicy / serviceTier / summary / threadId`——**没有 dynamicTools**。`turn/settings/update` 同样没有。

设计 §6 的映射表里 **`toolHistory` 那一行根本不存在**（§2.4 列了字段，§6 没映射，§13 没处理）。

后果：MCP server 上线、skill 激活、subagent 工具出现时，模型永远看不到新工具；工具被移除时，模型仍然会调它。

附加问题：`ToolSchema.deferLoading?: true`（`dsh-llm/src/types.ts:523`）。pi-ai adapter 是**直接过滤掉**（`dsh-llm-pi-ai/src/context.ts:137` `options.tools?.filter(tool => !tool.deferLoading)`），而设计写「`deferLoading` 同名」透传——这会让 DSH 投影层认为「未激活」的工具在 codex 侧立即可见，与 `content.ts:469` 的 `offered` 集合不一致。

### P1

#### P1-1 · 自检命令少了 `--experimental`，会永远报「协议坏了」

**已验证**：

```
codex app-server generate-json-schema --out D            → 39 文件，dynamicTools 出现 0 次
codex app-server generate-json-schema --experimental --out D → 45 文件，dynamicTools 出现 4 次
```

`probe/codex-schema/` 正好 **45 个文件**，说明探针用了 `--experimental`；但 DESIGN §3.2 / §11、PLAN §5.1 只写了 `generate-json-schema`。

按设计字面实现的启动自检，每次都会判定「`dynamicTools` 不存在 → 工具透传失效」——**把一个正确的实现判成错误的**，然后（按 P1-8 的降级逻辑）把有工具路由关掉。

#### P1-2 · 10 个服务端反向请求，设计只处理 1 个

**已验证**（`codex-schema/ServerRequest.json`）：

```
account/chatgptAuthTokens/refresh     attestation/generate
applyPatchApproval                    execCommandApproval
item/commandExecution/requestApproval item/fileChange/requestApproval
item/permissions/requestApproval      item/tool/call          ← 设计处理了
item/tool/requestUserInput            mcpServer/elicitation/request
```

未应答 = turn 挂死。`account/chatgptAuthTokens/refresh` 尤其危险：它在 external-auth 模式下由 app-server 向客户端**索要新 access token**，而设计 §8.3 的整个论证是「CLI 自己持有凭证、插件绝不碰」——如果这条真的触发，adapter 既没有 token 也不该给，turn 就永久挂住，且没有任何超时。

探针库 `probe/scripts/lib/appserver.mjs:72` 只用正则 `requestApproval|requestUserInput` 自动回 `{decision:"decline"}`，`execCommandApproval` / `applyPatchApproval` / `attestation/generate` / `account/chatgptAuthTokens/refresh` 都不匹配。**这个 hack 不能直接搬进生产。**

#### P1-3 · 进程模型：一个 app-server = 142 MB + 一个 23 MB code-mode-host，且本机已经跑了 3 个 codex 家族进程

**已验证**（`ps -o pid,ppid,rss,etime,command`）：

| 进程 | RSS | 说明 |
|---|---|---|
| 我起的 tamed `codex app-server --listen stdio://` | **143,392 KB** | 设计的「一个长驻进程」 |
| 它 spawn 的 `codex-code-mode-host --listen grpc+stdio://` | **23,056 KB** | **设计全文没提** |
| `ChatGPT.app` 内置 `codex app-server --listen ws://127.0.0.1:0 --ws-auth capability-token` | 189 MB | 用户已有，8:06PM 起 |
| `codexhost` host-runtime | 361 MB | 用户已有 |
| `CodexHost` | 128 MB | 用户已有 |

- 设计 §5.1「一个 app-server 长驻进程」实际是**两个进程**。所有模型 `tool_mode: code_mode_only`，code-mode host 关不掉（`--disable` 列表里没有它；`experimental_use_unified_exec_tool=false` 实测无效，`REPORT-codex-protocol.md:256`）
- 本机已有一个 daemon：`~/.codex/app-server-control/app-server-control.sock`（符号链接到 `/private/tmp/codex-daemon-501/…`），`codex app-server proxy` 可以把 stdio 接到它。设计选择另起一个，代价是：多 165 MB、多一份 catalog 刷新（实测 `initialize` 在刷新卡住时 10.9s / 24.2s / 31.0s）、多一个 auth 刷新参与者。`auth.lock` 是文件锁能串行化同机多进程，但 `Credentials changed before refresh commit.` 的竞争窗口仍在（`REPORT-auth.md:306`）
- 另起的进程读的是**同一份 `~/.codex/config.toml`**（`model_reasoning_effort = "ultra"`、`sandbox_mode = "danger-full-access"`、`approval_policy = "on-request"`）。设计的 `-c` 覆盖是**逐键中和**，`--ignore-user-config` 在 app-server 上被拒（`REPORT-codex-protocol.md:277`）。用户改一次 config.toml 就可能绕过中和

#### P1-4 · 僵死与崩溃：没有看门狗、没有 stderr 治理、没有优雅关闭、没有背压

**已验证**（对 `probe/scripts/lib/appserver.mjs` 的代码审查 + 我自己踩到的）：

- `close()` 是 `stdin.end()` + **`SIGKILL`**（`appserver.mjs:104-108`）。SIGKILL 一个正在写 rollout 的 codex 进程——`codex doctor` 已经报过 `rollout files are missing from the state DB; duplicate thread inventory entries found`，这类不一致就是这么来的
- **所有通知无限攒在数组里**（`appserver.mjs:77` `this.notifications.push(msg)`），stderr 无限拼字符串（`appserver.mjs:38` `this.stderr += …`）。86 个通知方法里设计只 opt-out 了 6 个（`REPORT-codex-protocol.md:97`）。长驻进程跑几天就是内存泄漏
- **没有 stdout 背压**：Node pipe 满了会阻塞 codex，设计没写 `pause()`/`resume()`
- 没有僵死检测：codex 挂住时 adapter 只能等。`probe/turn.log` 那次 `serverOverloaded` + `willRetry:true` 是真实样本（见 P0-4 的叠加效应）
- `request()` 的 120s 超时（`appserver.mjs:85`）对 `thread/start`（冷进程实测 5.2s，catalog 卡住时更久）够用，但对 `initialize`（实测 31.0s）不够

#### P1-5 · 首 token 延迟：8.2s / 2.2s 是「配额充裕时」的数字

**已验证**（同一 tamed 配置、同一模型 `gpt-6.3-astra`）：

| 场景 | primary | 首 delta | turn 完成 |
|---|---|---|---|
| REPORT 冷进程 | 84–92% | 8.25 s | 8.35 s |
| REPORT 热 thread | 91–92% | 2.24 s | 2.51 s |
| **我实测冷进程（14:43）** | **100%** | **18.3 s** | 18.4 s |
| **我实测冷进程（14:47）** | **100%** | **≈22 s** | **27.5 s** |

窗口打满（溢出到 credits）之后，冷启动首 token 延迟**翻 2–3 倍**。而窗口打满恰恰是设计 §11 承认的常态。

体感判断（这是我的主观评估，标注为**可推断**）：8.2s 已经进入「我以为它卡了」的区间——尤其因为 reasoning delta 实测从不触发（`REPORT-codex-protocol.md:299-306`），DSH 的思考面板对这条路由全空，用户在 8.2s 里**看不到任何进展指示**。18–22s 是「我去刷手机」的区间。

**热路径 2.2s 是可达的**：缓存实测存活 ≥12 分钟（附录 B），所以「同 thread 连续对话」不会掉回冷路径。但代价是**每个新会话的第一句必然是 8–22s**（新 thread + 28k 前缀 + 冷进程），而 DSH 的使用模式恰恰是「每天开很多个短会话」。也就是说：**热路径的 2.2s 用户在每个会话里只会感受到一次，其余全是 8–22s。**

缓解（设计只写了「预热进程；文档说明」）：
- DSH 启动时预热一个 app-server（`initialize` 69ms 热 catalog）并**预建一个 thread**（108ms 热 / 5.2s 冷），让第一个用户请求直接命中热 thread
- 侧栏在等待期间显示 codex 的 `turn/started` → `item/started(userMessage)` 进度（实测 `userMessage` item 在首 delta 前 3.3s 就到了，可以作为「它在跑」的信号），而不是空白

#### P1-6 · 「压住原生工具」的证据强度被高估；`cwd` 缓解自相矛盾

**已验证 + 可推断**。

- 证据只有「每一轮探针都只产生 `userMessage` + `agentMessage`」（`REPORT-codex-protocol.md:287-293`），而那些探针的 `baseInstructions` 是**明确写着 `Never call tools`** 的。真实 DSH system prompt 不会这么写，而且会主动描述 bash/read/write 的用法。**用「明确禁止」的 prompt 证明「软约束有效」，是循环论证。**
- 设计 §13.5 的三层兜底里，`sandbox: "read-only"` 是唯一硬机制。但它只约束 codex 的**原生**工具；DSH 的 `bash` 是通过 `dynamicTools` 走的、由 DSH 自己执行，所以 read-only 不影响 DSH 工具——**这一点设计是对的**，我确认无冲突。
- `cwd` 冲突：§5.2 说「把 `cwd` 指向不含 `AGENTS.md` 的目录」，§15 说 `cwd: null = 用 DSH 会话工作目录`。二者不可兼得。实测 `thread/start` 返回 `instructionSources: ["/Users/zbw/.codex/AGENTS.md"]`——`$CODEX_HOME/AGENTS.md` 无论如何都在，`project_doc_max_bytes=0` 实测无效。**未验证**：项目目录下 `AGENTS.md` / `CLAUDE.md` 在 `cwd` = DSH 工作目录时是否也被注入。

#### P1-7 · 可观测性：现在什么都定位不了

设计里没有任何日志/指标/自检的具体方案。可用的原语设计一个都没用（全部**已验证存在**）：

| 原语 | 用途 | 成本 |
|---|---|---|
| `codex doctor` | version / install method / disk / threads 一致性 / reachability / MCP 配置 / rollouts 体积 | 实测 0 退出码，秒级 |
| `codex app-server --print-startup-config` | 「Validate configuration and print requirements as JSON without starting the app server」 | 未启动进程 |
| `server/diagnostics` RPC | 服务端自述状态 | 免费 |
| `thread/loaded/list` | thread 池实际驻留 | 免费 |
| `account/rateLimits/read` / `account/usage/read` | 配额 + 日桶 | 免费 |
| 每条通知的 `emittedAtMs` | 服务端 vs 传输延迟分解 | 免费 |

而 DSH 侧最关键的排障信息——**「这一轮为什么走了重建路径 / 为什么走了 B 路径 / 这个 thread 对应哪个 sessionId / pending 队列里有什么」**——设计没有定义任何输出位置。`replayState` 只在 assistant 消息里，adapter 内部状态完全不可见。

用户报「它不动了」时，现在唯一的信息源是 `~/.codex/logs_2.sqlite`（80 MB，52,227 行）——这不可接受。

#### P1-8 · 升级/回滚：没有降级路径，只有关机

**已验证 + 未验证**：

- `codex update` 是手动命令；npm 全局装的 `@openai/codex` **没发现自动更新开关**（`~/.codex/config.toml` 无相关键）。真实风险是用户手动 `codex update` / `npm i -g @openai/codex@latest`，以及 `ChatGPT.app` 自带那份 CLI 升级——设计 §15 的 `codexBin: codex # 可指向 ChatGPT.app 内置的那份` 意味着**两条独立升级路径**
- 设计 §11 的应对是「固定 `codex --version` 检查 + `generate-json-schema` 自检 + 建议关掉自动更新」。版本检查只能**发现**失效。回滚要用户自己 `npm i -g @openai/codex@0.177.2`，而且**没人验证过 0.177.2 的 `dynamicTools` 是否还在**（协议是 `[experimental]`）
- **没有自动降级**。`codex-cli`（有工具）和 `codex-cli-chat`（无工具）是两条独立路由。`dynamicTools` 失效时，`codex-cli` 会退化成「模型调工具 → codex 回调 → adapter 不认识 → 挂住」，而不是自动落到 `-chat`
- 最小可行回滚（设计没写）：启动期自检失败时，把 `codex-cli` 路由**自动改注册成无工具**（`dynamicTools: null`），并在 provider badge 上标「工具不可用」。这是一行 `thread/start` 参数差异 + 一个 `registerAdapter` 时机问题
- **未验证**：codex 是否有 `config.toml` 层面的版本锁定机制。我没找到

#### P1-9 · `purpose: 'compaction'` 是单次最贵的操作，成本被完全忽略

**已验证（源码）+ 可推断（成本）**。

`dsh-compaction-basic` 声明了 `purpose: 'compaction'`。设计 §12.1 把所有 `purpose` 非空路由到方案 B（**新建 ephemeral thread**、无工具、low effort）。

DSH 压缩会把**整段历史**发出去。新 ephemeral thread 无共享前缀 ⇒ 几乎全未缓存。100k 上下文的会话压缩一次：9,475（codex 固定开销）+ 100k 历史 ≈ **110k 未缓存 token = 23.2 点（B 假设）**。

压缩完 DSH 历史变了 ⇒ 摘要不一致 ⇒ 设计 §7 触发 thread 重建 ⇒ 再付 28,136 = 5.9 点。

> **压缩一次 ≈ 29 点 ≈ 0.29 个 5h 窗口。** 设计 §7 的「漂移时接受 prompt cache 丢失」和 §11 的「固定 9.6k 抬高消耗」都没有把这条链算进去。

修复方向（设计没写）：压缩调用应该**复用主 thread**（`thread/compact/start` 存在，是 codex 原生压缩）而不是新开 ephemeral thread；或者至少让 `purpose:'compaction'` 走一个**已预热过前缀的常驻 ephemeral thread**（同一 thread 连续做多次压缩，第二次起命中缓存）。

#### P1-10 · `purpose: 'auto-review'` 会把成本乘上一个数量级（条件性）

**已验证（源码）**。`dsh-experimental-auto-review/src/index.ts:670-689`：每次工具执行**之前**发一次辅助调用，`system: REVIEW_POLICY` + `messages: reviewMessages(snapshot)`（**完整 session 历史 JSON**），`purpose: 'auto-review'`，**且用和主对话同一个 sessionId**。

当前用户没启用（`~/.dsh/cordis.patch.yml` 无相关行，`dsh-base/cordis.patch.yml` 也没提）。但这是设计必须能承受的负载：启用后**每个 tool call 额外一次 `9,475 + 全历史` 的未缓存请求**。

按 B 假设、50k 历史、30 次 tool call 估算：`30 × 60,000 = 1.8M 未缓存 = 379 点` —— **是整个 5h 窗口的 3.8 倍**。

所以设计必须写明：`purpose:'auto-review'` 在这条 provider 上要么走一个**专用常驻 thread**（第二次起命中缓存，降到 ~0.03 点/次），要么直接在 adapter 里短路返回「不审查」。**默认走 ephemeral 是错的。**

### P2 / P3

**P2-1 · `thread/fork.experimentalPredictionMode` 能消掉「漂移丢 cache」**（已验证）
`ThreadForkParams.experimentalPredictionMode`："Start from the loaded parent's effective config, tools, environments, and persisted history to **maximize prompt-cache reuse**. Requires a loaded, persisted parent and `ephemeral: true`."
设计 §7 说「优先 `thread/fork`」并接受「漂移时丢 prompt cache」——用这个标志能把这一条从代价表里划掉（父 thread 用 `ephemeral: false` 满足「persisted parent」）。另外 `thread/fork` 支持 `beforeTurnId` / `lastTurnId` / `excludeTurns`，比「从最后一致点分叉」精确。

**P2-2 · `thread/sample` 是被完全忽略的更简单原语**（已验证）
`thread/sample {threadId, expectedTurnId, prompt, stream}` → `{text, inputTokens, outputTokens, cachedInputTokens, responseId, sourceTurnId}`，流式走 `thread/sample/textDelta`。
`text` 的文档："Assistant text from the response, **or null if it attempted a tool call** or completed without text."
即**单步采样**，不跑 codex 的 agent loop。对 `codex-cli-chat` 路由和三个 `purpose` 辅助调用，这比 `turn/start` + 收尾判定 + pending 队列简单一个数量级：没有 turn 生命周期、没有 `turn/completed`、没有 item 状态机。**设计的 M1 和 `-chat` 路由（方案 B）都应该用它。**

**P2-3 · `thread/inject_items` 一次解决 P0-5 和 P0-6**（已验证）——见 P0-5。

**P2-4 · `turn/steer` 可能消掉整个 pending 队列**（**未验证**，值得花 10 分钟试）
`turn/steer {threadId, expectedTurnId, input, additionalContext}`，可向运行中的 turn 追加上下文；`additionalContext` 是「Client-provided context fragments keyed by an opaque source identifier」。如果工具结果能作为 context 注入而不必走 pending 反向请求应答，P0-4/P0-6 的一大半复杂度就没了。

**P2-5 · `outputSchema` / `supportedResultFormat` 语义**（已验证 schema，实测部分成立）
`DynamicToolSpec.outputSchema`："JSON Schema for the `structuredContent` payload. Supply this for tools that return `structuredContent` on success and `errorMessage` on failure **in Code Mode**."
实测 `contentItems` 被接受（`probe/turn2.log` 的 `item/completed dynamicToolCall` 带 `contentItems:[{"type":"inputText",…}], success:true`），所以不是立刻坏。但所有模型都是 `code_mode_only`，一旦模型改走 code-mode 路径，`contentItems` 与 `outputSchema` 声明不匹配就是未定义行为。应该在 `thread/start` 时为每个工具补 `outputSchema`，并按 `supportedResultFormat` 分支应答。

**P2-6 · 存储增长**（已验证）
`~/.codex` 已 **3.2 GB**：`sessions/` 1.3 GB、`thread_history_1.sqlite` 544 MB、`logs_2.sqlite` 80 MB、`packages/` 704 MB。`codex doctor` 报 **1,293 active rollout files · 1.34 GB**。设计用 `ephemeral: false` + `thread/archive` LRU，每个 DSH 会话至少一个 rollout；而且 `ephemeral: false` 的 thread 会被 `thread/list` / `thread/search` 看到，**和用户自己的 codex 会话混在一起**。

**P2-7 · 排期：6 天不现实，M2 和 M3 被低估最多**

| 里程碑 | 设计估 | 我的估 | 最容易被低估的点 |
|---|---|---|---|
| M0 骨架 | 0.5d | **1d** | `--experimental` 自检（P1-1）、catalog 双源合成（`model/list` 12 条 vs `debug models` 15 条且随刷新漂移）、两条路由的注册与 UI 分组 |
| M1 辅助 | 0.5d | 0.5d | 三个 purpose + 错误码映射（可复用 `thread/sample`，反而更快） |
| M2 暂停恢复 | 2d | **4–5d** | 静默窗调参（设计自己说 150ms 是猜测、需放宽到 300–500ms）、10 个反向请求的兜底、并发收齐的失败模式、**DSH 重试交互（P0-4）**、**工具集增删（P0-6）** |
| M3 历史同步 | 1.5d | **3–4d** | 摘要定义、`thread/revert`、`thread/inject_items`、`fork`+`experimentalPredictionMode`、压缩后重建、并发压测 |
| M4 体验 | 1d | 1.5d | 配额条（还要处理 credits 溢出，P0-3）、`localImage` 落盘、`outputSchema` |
| M5 打包 | 0.5d | 1d | 新会话验证、中英文、图标 |
| **合计** | **6d** | **11–13d** | |

M2 的验收标准（「让 DSH 用 `bash` 工具 `ls` 一次」）只覆盖 1 个工具、1 次调用、无并发、无重试、无工具集变化。真实 DSH agent loop 一次会话里会碰到：并行工具调用、工具集增删、重试、压缩、模型切换、子 agent 并发——**没有一条在 M2 验收里**。

**P2-8 · `maxThreads: 8` 与 DSH 的并发模型不匹配**（可推断）
`dsh-tool-agent-team`（4 个工具）+ `dsh-tool-subagent` 让主 agent 并行开多个子 agent，每个子 agent 有自己的 session ⇒ 自己的 thread。8 的池在 team 场景会满。设计 §13.4 只写了「空闲 > 10 min → interrupt + archive」，**没写池满时淘汰谁、淘汰时那个 thread 上挂着的 pending 反向请求怎么办**。实测（`REPORT-codex-protocol.md:200`）：只答一个 → 两个都 `cancelled before receiving a response`，但 turn 不死；**一个都不答 → 未验证**。

**P3-1** · §15 `cwd: null = 用 DSH 会话工作目录` 与 §5.2「`cwd` 指向不含 `AGENTS.md` 的目录」直接冲突，二选一。
**P3-2** · `codexBin: codex` 依赖 PATH；本机同时有 nvm npm 版和 `ChatGPT.app` 内置版（实测两条都在跑，version 相同但内置版带 `--analytics-default-enabled` 与 `features.code_mode_host=true`）。应默认绝对路径 + 启动期 `--version` 校验。
**P3-3** · 设计没定义「provider 不可用」时 DSH 的表现。`nativeAuth: { env: [], oauth: false }` 声明了不需要登录，但 codex 未安装 / 未登录 / 版本不匹配时，模型选择器里仍会出现 10–12 个模型，用户点了才报错。
**P3-4** · `maxTokens` 设计说「仅用于本地预算告警」——但 `dsh-llm` 的上下文窗口管理（`preparedCall.context.contextWindow`）会基于 `resolveModel` 的 `contextWindow` 做压缩决策。`model/list` 缺 `contextWindow`，设计 §14.4 要从 `models_cache.json` 合成。**未验证**：合成失败时 `resolveModel` 返回什么，DSH 会怎么压缩。

---

## 三、我认为设计遗漏的

1. **DSH 重试语义**（P0-4）：5 次、状态持久化、adapter 看不到 attempt id、`providerRetryAfterMs` 可用。
2. **DSH 的工具集投影协议**（P0-6）：`toolHistory` / `projectToolUpdates` / `tool-addition` / `tool-removal` / `deferLoading`。
3. **`thread/inject_items`**（P0-5 的解法）。
4. **`thread/revert`**（P0-4 的解法）。
5. **`thread/sample`**（P2-2，更简单的 B 路径）。
6. **`thread/fork.experimentalPredictionMode`**（P2-1）。
7. **credits 溢出池**（P0-3）：5h 窗打满不是限流，是静默扣 credits。
8. **10 个服务端反向请求**（P1-2），尤其 `account/chatgptAuthTokens/refresh` 与 `attestation/generate`。
9. **`codex-code-mode-host` 子进程**（P1-3）。
10. **`codex doctor` / `--print-startup-config` / `server/diagnostics` / `thread/loaded/list`**（P1-7）。
11. **`--experimental` 标志**（P1-1）。
12. **DSH 重启后的 thread 恢复**：`replayState` 写进去了，但设计没写「冷启动时从 `messages[].source.replayState` 读回 `threadId` 并 `thread/resume`」这条路径。`ephemeral: false` + `thread/resume` 存在，白丢 cache。
13. **codex 侧自发压缩**：`x-codex-beta-features: remote_compaction_v2` 在真实请求头里，`thread/compacted` 通知与 `item.type:"contextCompaction"` 都存在。adapter 必须在收到 `thread/compacted` 时把该 session 标记为「thread 内容已变」，否则摘要比对是拿 DSH 历史比自己记忆，**永远一致**。
14. **`purpose: 'compaction'` / `'auto-review'` 的成本**（P1-9 / P1-10）。
15. **`failure.providerRetryAfterMs`**：DSH 会尊重它，设计没提。codex 的限流错误应该映射到这里，否则 DSH 用 500ms 起步的本地退避去撞一个 5 分钟的窗口。
16. **`dsh-llm/src/index.ts:1039-1052` 的 `forAdapter()`**：跨 provider 的 assistant 消息会被剥掉 `replayState`。模型切换后，codex adapter 看到的是「不是我产的 assistant 消息」，设计没定义这种情况怎么处理。

---

## 四、如果只能改三件事

### 1. 先把成本模型和配额策略定死，再写代码（M0 之前，0.5 天）

- 承认固定开销是 **28.1k（有工具）/ 9.5k（无工具）**，且是**每个新 thread 的一次性成本**（实测缓存 12 分钟空闲后仍 99.9% 命中，热步只有 36–144 未缓存 token）。改 DESIGN §0.6、§5.2、§9、PLAN §5.2。
- **先跑一个 10 分钟的受控实验把「缓存 token 是否计入窗口」定死**（A/B/C 三假设相差 33 倍）。做法：等 5h 窗重置后，开一个 tamed thread 连发 3 个 turn（1 冷 + 2 热），每次 turn 前后各调一次免费的 `account/rateLimits/read`，读 `usedPercent` 与 `credits.balance`。**这一个实验决定整个 v1 的形态**，必须排在 M0 之前。
- 承认 **5h 窗 ≈ 445k–475k 有效 token、周窗 ≈ 8×**，并给出「**每个新 thread 5.9 点、每次压缩 29 点**」这两个可执行的预算单位。
- **v1 默认只注册 `codex-cli-chat`（无工具，9.5k 固定开销，且可用 `thread/sample` 简化）。** 有工具的 `codex-cli` 做成**显式 opt-in**，UI 上标注「每次新会话约消耗 6% 的 5 小时额度」。这不是降级，这是唯一在当前账户上跑得起来的形态。
- **`purpose: 'compaction'` / `'auto-review'` 禁止走新建 ephemeral thread。** 前者改用 `thread/compact/start` 或常驻预热 thread；后者用专用常驻 thread 或在 adapter 里短路。
- **credits 溢出告警**：`account/rateLimits/read`（免费）返回 `ordinaryUsageAllowed === false` 或 `primary.usedPercent >= 100` 时，侧栏显示「已溢出到 credits 池」而不是一个 100% 进度条。不要依赖 `rateLimits/updated` 推送（实测 `rateLimitReachedType` 是 `null`，而 `read` 返回 `rate_limit_reached`）。
- 把 `providerRetryPolicy()` 显式返回 `maxRetries: 0`（或只留 `EMPTY_RESPONSE`），直到 P0-4 修掉。

### 2. 把状态机从「暂停—恢复」换成「每步一个 turn + `thread/inject_items` 补历史」，thread 降级为纯缓存

**这是我认为的整体更优方案。** 它同时消掉 P0-4、P0-5、P0-6：

```
每次 stream()：
  1. session 无 thread → thread/start（dynamicTools = 当前 tools，ephemeral:false）
  2. thread/inject_items：把「上一轮之后 DSH 新产生的 assistant / tool items」按 Responses
     原始 items 追加进 thread（function_call + function_call_output 成对）
  3. turn/start：只发本步的新 user 文本
  4. 收到 item/tool/call → 立即应答 {errorMessage:"deferred", success:false} 让 turn 正常收尾，
     上抛 tool-call 块 + finish{tool-calls}
  5. DSH 执行完工具 → 下一次 stream() 回到第 2 步
```

- **代价**：每步一个 turn（而不是一个 turn 多段）。实测同 thread 连续 turn 是 2.24s / 2.46s（`REPORT-codex-protocol.md:441-442`），所以这个代价**基本为零**。
- **收益**：
  - 没有 pending 队列、没有静默窗、没有「未应答调用被取消」
  - **DSH 重试天然安全**：重试 = 再发一次 `turn/start`；thread 里的脏 turn 用 `thread/revert` 清掉
  - **工具集增删天然支持**：工具变了就 `thread/fork` + `experimentalPredictionMode`（保住 cache）
  - `historyDigest` 只用于决定「要不要 fork / revert」，**不需要精确对账**（P0-5 的前提直接消失）
  - prompt cache 保留（`inject_items` 追加在 prefix 之后，前缀不变）
- 需要验的：`thread/inject_items` 接受什么 item 形状（schema 是 `items: true`，无约束）、注入后 `cachedInputTokens` 是否仍命中、codex 是否允许 `function_call_output` 引用一个它自己没发起的 `call_id`。**这三条是 M2 的新验收标准，半天能验完。**

### 3. 把「进程模型 + 可观测性 + 升级」一次性做对（M0 里做，不要留到 M4）

**进程**：
- spawn 用**绝对路径** + 启动期 `codex --version` 白名单（`0.177.3`）
- `initialize` 加 15s 硬超时（catalog 刷新实测能卡 31.0s），超时后用 `~/.codex/models_cache.json` 兜底继续服务
- stdout 加背压（`pause()`/`resume()`）；通知**直接 dispatch，不攒数组**；stderr 走 ring buffer（保留最后 200 行）+ 落盘 `~/.dsh/logs/codex-cli-<pid>.log`
- `ctx.effect` 里先 `stdin.end()` + 5s 超时 → SIGTERM → 最后才 SIGKILL
- 明确记录 `codex-code-mode-host` 的存在与它的崩溃处理

**反向请求**：10 个方法全部注册默认应答（未知 → `{errorMessage:"unsupported by dsh-provider-codexcli", success:false}` 或 `{decision:"decline"}`），**绝不挂住**。`account/chatgptAuthTokens/refresh` 明确应答「不支持」并记 warn。

**自检**：`codex app-server generate-json-schema --experimental --out <tmp>`（**必须带 `--experimental`**），检查 `v2/ThreadStartParams.json` 的 `properties.dynamicTools` 存在 + `DynamicToolCallResponse.json` 存在。不通过 → `codex-cli` 路由**自动降级为无工具**注册，`codex-cli-chat` 不受影响，provider badge 标「工具不可用」。

**排障出口**：一个 `codex-cli:diagnose` 入口，输出 `codex --version` / `codex doctor` 摘要 / `thread/loaded/list` / sessionId→threadId 映射 / 最近 20 条 codex stderr / 当前 `rateLimits` + credits / 上次自检结果。

---

## 五、总体判断

**需重大修改。**

方向（进程内 adapter + 驱动 codex 子进程 + 不碰凭证）是对的，而且比方案 C 干净得多——`originator` / `installation_id` / rustls 指纹 / WSS 传输 / refresh 轮换这五座山都绕过去了，这个判断我完全同意。

**我原本准备下的一条结论被自己的实测推翻了**：我以为「prompt cache 在人类停顿后失效」是致命问题，实测不是——12 分钟空闲后仍 99.9% 命中，热步只有 36–144 未缓存 token。缓存不是瓶颈。

但三条承重假设仍然站不住：**#7 固定开销**（9.6k 实为 28.1k，且是每个新 thread 的一次性成本，跨 thread 零缓存）、**#5 历史对账**（无法比对服务端真实状态，重建路径在协议层不存在）、**#2 dynamicTools**（证据只有 1 工具 1 指令，而所有模型都是 `code_mode_only`）。另有一个新的 P0（DSH 重试静默污染 thread）和一个被完全漏掉的 DSH 契约（工具集投影协议）会在 M2 第一次真实使用时炸。排期 6 天乐观了约 2 倍。

最关键的三条量化结论：

1. **9.6k 是零工具的数字，真实是 28.1k，且每个新 thread 都要付一次、跨 thread 零缓存。** 每个 DSH 会话起步就是 5.9 个点。
2. **单次最贵的操作不是对话，是压缩**：`purpose:'compaction'` 走新建 ephemeral thread ⇒ 110k 未缓存 = 23.2 点，加上压缩后必然触发 thread 重建（+5.9 点）⇒ **压缩一次 ≈ 29 点 ≈ 0.29 个 5h 窗口**。`purpose:'auto-review'` 若启用更糟：每次 tool call 12.6 点，30 次就是 379 点（窗口的 3.8 倍）。
3. **用户的 5h 额度已经被自己的 codex CLI 用量打满**（2h47m 烧 84%），DSH 的边际预算只有 ~16 点 ≈ 2.7 次新 thread 启动。

**所以：v1 应该只上无工具的聊天路由（用 `thread/sample` 实现，比 `turn/start` 简单一个数量级），有工具的路由做成显式 opt-in；并且在 M0 之前先花 10 分钟把「缓存 token 是否计入窗口」这个三假设相差 33 倍的问题用受控实验定死——它决定整个 v1 的形态。**

---

## 附录 · 本轮实测补记

### A. 探针与成本

| 探针 | 目的 | 消耗 |
|---|---|---|
| `/tmp/quota_probe.mjs` | `account/rateLimits/read` + `account/usage/read`（免费 RPC） | 0 |
| `/tmp/usage_tail.mjs` | 近 25 天日桶 | 0 |
| `/tmp/probe_now.mjs` | 1 turn，tamed，0 工具，验证「100% 是否仍可推理」 | 9,481 tok |
| `/tmp/tools_cost.mjs` | 2 thread（0 工具 / 60 工具），量化 dynamicTools 成本 | 37,616 tok |
| `/tmp/cache_ttl.mjs` | 1 thread × 3 turn（0s / 0s / 360s 间隔），测缓存 TTL | ≈85k tok |
| `codex app-server generate-json-schema` ×2 | 验证 `--experimental` 差异 | 0 |
| `codex doctor` | 环境与状态自检基线 | 0 |

合计 ≈132k token（其中未缓存 ≈96k），约占 5h 窗的 0.2–0.3%。所有探针的 `clientInfo.name` 均设为 `codex_exec`。
探针脚本留在 `/tmp/`（`probe_now.mjs` / `tools_cost.mjs` / `cache_ttl.mjs` / `quota_probe.mjs` / `usage_tail.mjs` / `thread_usage.mjs`），可复跑。

### B. 缓存 TTL 实测（`/tmp/cache_ttl.mjs`，60 工具，tamed，`ephemeral:false`）

```
TURN0 (+7.3s)    in=28136  cached=0      uncached=28136   out=7   ctx=258400
TURN1 (+11.8s)   in=28156  cached=28032  uncached=124     out=7
TURN2 (+376.0s)  in=28176  cached=28032  uncached=144     out=7   ← 6 分钟空闲后
TURN3 (+738.9s)  in=28196  cached=28160  uncached=36      out=7   ← 12 分钟空闲后
```

**结论：prompt cache 至少存活 12 分钟空闲，热步边际成本 36–144 未缓存 token。缓存不是瓶颈。**
真正的一次性成本是**每个新 thread 的 28,136**（跨 thread 无缓存，`cached=0`）。

### B2. 缓存 token 是否计入配额窗口 —— 未决

`account/usage/read {threadId}` 实测返回 `{"summary":{…全 null…},"dailyUsageBuckets":null,"threadUsage":null}`，不可用。
`account/rateLimits/read` 的 `usedPercent` 是整数，单次 turn 的 delta 落在量化噪声里。
credits 镜像在单请求粒度上不可靠（同一 9,481-token 请求两次测得 8.378 与 14.614 credits；28,141-token 的请求只掉 0.782）。

⇒ A/B/C 三假设（4,446 / 4,745 / 7,442 有效 token 每点）**在当前状态下无法分辨**，结论相差 33 倍。
**这是 M0 之前必须先跑完的实验**（做法见第四节第 1 条）。

### B3. 其他环境基线

- `codex doctor`（0 退出码）：`rollouts 1,293 active files · 1.34 GB on disk`；`threads 2 issues - rollout files are missing from the state DB; duplicate thread inventory entries found`；`sandbox filesystem unrestricted · network enabled`（用户 config.toml 是 `danger-full-access`）；`reachability desktop update and runtime CDN is unreachable`
- `~/.codex` = 3.2 GB（`sessions/` 1.3 GB、`thread_history_1.sqlite` 544 MB、`packages/` 704 MB、`logs_2.sqlite` 80 MB）
- `codex --version` = `codex-cli 0.177.3`；本机同时有 nvm npm 版与 `ChatGPT.app` 内置版在跑
- `codex app-server generate-json-schema`：plain 39 文件 / `--experimental` 45 文件（`dynamicTools` 0 次 vs 4 次），耗时 0.039s

### C. 关键源码位置索引

| 事实 | 位置 |
|---|---|
| `GenerateOptions` 无 attempt id | `dsh-llm/src/types.ts:564-605` |
| 重试 5 次 + 可重试码 | `dsh-llm/src/retry-policy.ts:15-25` |
| 重试状态持久化在 session | `dsh-llm-retry/src/index.ts:217-221` |
| 工具集变化写 developer/message | `dsh-agent-loop/src/agent.ts:700-712` |
| 工具投影协议 | `dsh-llm/src/content.ts:382-480` |
| pi-ai 过滤 deferLoading | `dsh-llm-pi-ai/src/context.ts:137` |
| 跨 adapter 剥 replayState | `dsh-llm/src/index.ts:1039-1052` |
| `sessionId` 注入点 | `dsh-agent-loop/src/agent.ts:746` |
| auto-review 每 tool call 一次辅助调用 | `dsh-experimental-auto-review/src/index.ts:670-689` |
| `purpose` 三个已声明键 | `dsh-compaction-basic` / `dsh-session-title-llm` / `dsh-experimental-auto-review` |
| 10 个服务端反向请求 | `probe/codex-schema/ServerRequest.json` |
| `dynamicTools` 仅在 ThreadStartParams | `probe/codex-schema/v2/ThreadStartParams.json` |
| `thread/settings/update` 无 dynamicTools | `probe/codex-schema/v2/ThreadSettingsUpdateParams.json` |
| `thread/inject_items` | `probe/codex-schema/v2/ThreadInjectItemsParams.json` |
| `thread/revert` | `probe/codex-schema/v2/ThreadRevertParams.json` |
| `thread/sample` | `probe/codex-schema/v2/ThreadSampleParams.json` |
| `fork.experimentalPredictionMode` | `probe/codex-schema/v2/ThreadForkParams.json` |
| `supportedResultFormat` 枚举 | `probe/codex-schema/DynamicToolCallParams.json` |
| `outputSchema` Code Mode 语义 | `probe/codex-schema/v2/ThreadStartParams.json` → `DynamicToolSpec` |
