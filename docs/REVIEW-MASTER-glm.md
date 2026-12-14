# 独立审查 · rev-glm（方案技术正确性 / 协议假设）

> 依据：MASTER.md 全文；我前两轮和 0.3.0 复核的探针日志；本轮新增探针 `probe/scripts/b0`–`b2-review-master-*.mjs`，以及用旧脚本补跑的两次 180 s 挂起（`probe/logs/review-master-glm-*.log`）。本轮约 17 次模型请求。
> 标注：`已验证` / `可推断` / `未验证`。

## 一、结论

方向成立，§3 和 §4 的协议断言与我的实测基本一致；但 §5.3 的保护策略有三处缺口，§5.4 和 §5.5 对 `baseInstructions` 的结论有误，§6.2 的内置名清单不准。

签字情况：

- **v1.0（聊天路由）：签字进入实现。**
- **v1.1（工具路由）：有条件签字。** 条件是 E1 按第四节加强后达标，并且先补齐第二节严重项 1 到 3。

关于"暂停—恢复作为唯一主路径、inject 默认关闭"：这个取舍可以接受，它不是 v1.1 成败的决定因素。决定因素是 pragma 遵守率（E1）和配额口径（E3）。理由见第二节末尾。

## 二、发现的问题（按严重度）

### 阻断

无。方案成立，没有发现会必然导致静默错数据的路径。严重项 2 如果不补，会升级为阻断。

### 严重

**1. §5.3"未带 pragma 就中断并报错"过于激进，检测信号和挂起时限都没有定义（已验证）**

- 让出多数情况下是无害的。不带 pragma 的五次长挂起里，有四次让出后没有新的工具调用，也没有新的回答；从 usage 的下发节奏看，模型应当是在等待（等待本身是推断，那几次没有开原始事件）。其中三次在应答后正常完成。180 s 那次本轮重跑确认：两次额外请求，应答后 `status: completed`（`probe/logs/review-master-glm-hold180.log`）。
- 只有一次让出后模型在没有拿到前一个结果的情况下发起了下一个调用（第 1 轮 `review-glm-gap.log`）。
- 按 MASTER 现稿，只要模型漏写 pragma，所有超过 30 s 的工具步都会变成用户可见的失败，而其中大部分本来能完成。
- 应改成三级处置：
  1. 让出后模型只是在等：继续挂起，记录额外请求次数。
  2. 暂停期间出现新的 `item/tool/call`，或出现完成的 `agentMessage`：这才是危险信号，中断并报错。
  3. 挂起超过绝对时限（应小于 pragma 的 600 s，例如 540 s）：中断并报错。
- 检测信号是可用的：让出时会出现 `thread/tokenUsage/updated` 下发。不带 pragma 时它在调用后约 31 s 出现；带 pragma 时 45 s、75 s、180 s 三次挂起期间下发次数都是 0（`review-glm2-pragma*.log`、`review-master-glm-pragma180.log`）。

**2. §5.3"超时后中断并报错"没有定义之后怎么继续，而重建能力排在 M3（可推断）**

- 中断时 DSH 侧可能已经执行了工具，结果留在 DSH 历史里，codex 的 thread 从未见过这些结果。
- 如果下一次请求继续用同一个 thread，模型会在缺少工具结果的情况下作答，没有报错。这是静默出错。
- 所以报错之后只有两条路：把该会话标记为"必须重建"，或者接受结果丢失并告知用户。重建至少需要"新 thread 加文本 transcript"，它必须和超时策略同在 M2 交付。
- inject 关闭之后，重建只剩文本 transcript 一种形态。对压缩摘要来说可以接受，但要在方案里写明。

**3. §5.5"增量在下一次 `turn/start` 发送"在暂停—恢复下会推迟整整一个 turn（已验证，源码加实测）**

- 暂停—恢复里一个 codex turn 横跨多个 DSH 步骤，步骤之间没有 `turn/start`。
- 步骤之间会追加三类消息：系统章节增量、运行时上下文、用户在工具执行期间发来的新消息。agent loop 每一步都可能追加运行时上下文（`dsh-agent-loop/src/agent.ts:447-461`）。
- 后果：用户在工具链执行中途切换到计划模式，或者待办列表发生变化，模型要等到这一整轮结束才能看到。
- 可行的送达方式：恢复入口在应答挂起调用之前，先用 `turn/steer {threadId, expectedTurnId, input}` 把这些消息送进活动 turn。第 1 轮已验证 steer 的输入会成为同一 turn 里的 `userMessage`（`review-glm-steer.log`）。顺序必须是先 steer 后应答。

**4. §6.2 的内置名清单既有多余项也有遗漏，"主动拒绝"这个规则本身也不合适（已验证）**

- 本轮把 8 个疑似内置名声明成 DSH 工具，抓取模型实际看到的声明（`review-master-glm-proto.log`）：
  - `web_search` 和 `wait_agent` 没有被遮蔽，模型看到的是 DSH 的描述。内置的网页搜索和子 agent 等待是带命名空间的，名字是 `web__run` 和 `collaboration.*`。
  - `apply_patch` 被遮蔽。模型看到的是内置声明，DSH 的同名工具没有收到任何 `item/tool/call`，模型最终回答 "FAILED"（`review-master-glm-proto2.log`）。
- 本机配置下出现在模型声明里的内置名是：`apply_patch`、`exec_command`、`list_mcp_resource_templates`、`list_mcp_resources`、`read_mcp_resource`、`view_image`、`write_stdin`、`clock__curr_time`、`image_gen__imagegen`、`web__run`。MASTER 的清单少了其中四个，多列了两个实测未被遮蔽的名字。
- 这份清单取决于 codex 配置，静态名单会过期。
- "拒绝"会让 DSH 的同名工具从模型视角消失。更稳妥的规则是给所有 DSH 工具统一加固定前缀后重命名，返回时再反向映射。DSH 的 MCP 工具名上限是 64 字符，加前缀后仍在 codex 的 128 上限内；更长的名字截断并记日志。这样 `mcp__` 前缀问题也一并解决。

### 一般

**5. §5.4"`baseInstructions` 只在 `thread/start` 生效"不正确（已验证）**

- `ThreadForkParams` 和 `ThreadResumeParams` 都带 `baseInstructions` 和 `config`，只有 `dynamicTools` 是 `thread/start` 独有。
- 实测：父 thread 的指令要求回答 ALPHA，`thread/fork` 时把指令换成 BRAVO，fork 上的回答是 BRAVO，历史保留，首次请求命中缓存 7,552 token（`review-master-glm-proto2.log`）。
- 所以 §5.5 的"`reset`/`complete` 重建 thread"应当用 `thread/fork {threadId, excludeTurns: true, baseInstructions, ephemeral}`，不必新建 thread 再灌 transcript。两个限制：父 thread 必须已落盘；ephemeral fork 必须带 `excludeTurns: true`，否则报错。
- "ThreadForkParams 21 个属性"数字不对，实际是 23 到 24 个。
- 工具集变化也不一定都要立即重建：工具被移除时，模型若调用它，adapter 直接回"工具不可用"即可；工具新增可以等到下一轮用户消息再重建。

**6. §4.3 的交叉引用错了，usage 延迟下发没有对策（已验证）**

- §4.3 写"延迟下发，见 §5.4"，但 §5.4 讲的是不可变性，没有讲 usage。
- 实测：以 tool-calls 结束的 DSH 步在发出 `finish` 时拿不到本次响应的 usage，它要到工具完成或 exec 让出时才下发。
- 可用的来源是 `rawResponse/completed`，它在工具调用到达之前就出现，但需要 `experimentalRawEvents`。否则只能把 usage 结转到下一步。
- M2 验收里"用 tokenUsage 下发次数断言零让出"是成立的，但它只统计下发次数，不能代替 usage 映射。

**7. §9"做不到"清单有遗漏，有一处写错了**

应补的项：

- 工具步的 usage 延迟或缺失。
- 系统提示增量以 user 角色送达，且在 turn 内会被推迟。
- 会话落盘在 `~/.codex/sessions`，会出现在用户 CLI 的 `codex resume` 列表里。
- `~/.codex/AGENTS.md` 和工作目录下的 AGENTS.md 总是被注入，可能与 DSH 的提示冲突。
- codex 内置的嵌套工具仍可在同一段代码里调用，包括原生子 agent。它们在 DSH 不知情的情况下运行并消耗配额。
- codex 侧会自发做远程压缩，thread 的历史可能在 adapter 不知情时被改写。
- 模型目录不稳定，`model/list` 实测在 12 条和 9 条之间变化。

写错的一处："原生工具关闭：靠 pragma + read-only 沙箱 + 适配层过滤"。pragma 管的是让出时机，与压制原生工具无关，第一层应当是提示词约束。

**8. §9"热 thread 2.2s（需同 thread 且间隔 ≤12min）"把测量方向写反了**

实测结论是空闲 12 分钟后缓存仍然命中。上限没有测过，不能写成"必须不超过 12 分钟"。

**9. §14"协议 57% 未绑定（197 vs 113）"算反了**

113 除以 197 约等于 57%，这是已绑定的比例，未绑定的是 43%。我本轮按 schema 与 TS 绑定统计是 194 对 110，同样是 43%。

**10. §6.2"模型改用原生补丁绕过 DSH 审批层直接写文件"说重了（已验证）**

在 `sandbox: "read-only"` 下，原生补丁调用失败了，没有文件被修改。真实的后果是 DSH 的工具静默不可达，模型看到的是一次失败的调用。

**11. §6.3"字符集和长度问题在 DSH 侧不可能发生"只对 MCP 工具成立**

`publicToolName` 只净化 MCP 工具名。我在 `dsh-tools` 源码里没有找到对普通工具名的字符集校验。adapter 侧的预校验仍然要保留。

**12. §7.1 的因果是推断，不是实测**

- 现象属实：两个声明完全相同的 30 工具新 thread，相隔 30 s，首次请求的缓存命中都是 0（`review-master-glm-proto2.log`）。
- "dynamicTools 插在可缓存前缀之前"这个解释没有验证。
- 另一个观察：不带 dynamicTools 的 fork 首次请求命中了 7,552 token，说明固定部分在 thread 之间是可以共享缓存的。

**13. §7.4 对 `INVALID_TOOL_ARGUMENTS` 的处理可以更好（建议）**

排除重试能让这一步直接失败。更稳妥的做法是应答挂起的调用并附上纠正性错误，让同一个 turn 继续下去，由模型自行修正参数。这样既不污染 thread，也不必让用户看到失败。

**14. §4.2 用 PATH 上的 `codex`，本机有两个版本（已验证）**

DSH profile 里还装着 `@openai/codex@0.175.0`，位置在 `~/.dsh/profiles/desktop/node_modules/@openai/codex`。应当用绝对路径，并在启动时校验 `codex --version`。

**15. §8.3"在构造上不可区分"说得过满（可推断）**

请求元数据里仍然带着沙箱模式、审批策略和推理档位。REPORT-auth 抓到的本机 CLI 请求是 `sandbox_mode: danger-full-access`，而本方案固定用只读沙箱。准确的说法是"与使用只读沙箱的 CLI 会话一致"。

### 建议

- E1 的设计需要加强，见第四节。
- §3.3 的映射建议补一行：codex 上报的 `cacheWriteInputTokens` 大于 0 时，映射到 `cacheWriteTokens`。否则 `normalizeUsage` 会接受这条 usage，但少算这部分。

## 三、MASTER.md 写错或写过头的地方

| 节号 | 现状 | 应改成 |
|---|---|---|
| §4.3 | "延迟下发，见 §5.4" | 指向 usage 对策本身：`rawResponse/completed` 或结转 |
| §5.3 | "未带 pragma → 中断并报错" | 三级处置：只在等待则继续挂起；出现新调用或完成的回答才中断；另有绝对时限 |
| §5.3 | 超时后只写"明确报错" | 补上报错后的处置：会话标记为必须重建，重建随 M2 交付 |
| §5.4 | "`dynamicTools` 与 `baseInstructions` 只在 `thread/start` 生效" | 只有 `dynamicTools` 如此；fork 和 resume 都能带 `baseInstructions` |
| §5.4 | "ThreadForkParams 21 个属性" | 23 到 24 个 |
| §5.5 | "reset/complete：重建 thread" | 用 `thread/fork` 换 `baseInstructions`，保留历史 |
| §5.5 | "后续增量在下一次 turn/start 发送" | 暂停—恢复下改为在恢复入口先用 `turn/steer` 送达 |
| §6.2 | 内置名清单，"主动拒绝" | 统一前缀重命名加反向映射；清单只作为冒烟测试的样例 |
| §6.2 | "绕过审批层直接写文件" | "DSH 工具静默不可达，调用失败" |
| §6.3 | "字符集和长度问题在 DSH 侧不可能发生" | 限定为 MCP 工具 |
| §9 | "靠 pragma + read-only 沙箱 + 适配层过滤" | "靠提示词约束 + read-only 沙箱 + 适配层过滤" |
| §9 | "间隔 ≤12min" | "实测空闲 12 分钟后仍命中，更长未测" |
| §9 | "做不到"清单 | 补上第二节第 7 项列出的七条 |
| §14 | "57% 未绑定" | "43% 未绑定" |

以下几处我核对后确认无误：

- §3.3 的 usage 映射与 `dsh-token-meter/src/turn-usage.ts:81-122` 一致：不减缓存会使 `exactPrompt < knownPrompt`，整条 usage 被丢弃；不给 `totalTokens` 时必须同时给出 `cacheReadTokens` 和 `cacheWriteTokens`，所以"无 cacheWrite 时必须给 totalTokens"成立。
- §4.1 的文件数 333 和 495 属实，两个生成器都受 `--experimental` 门控。
- §4.4 的 10 类反向请求与 schema 一致。
- §5.2 的各行都与我的实测一致。180 s 挂起此前没有留存日志，本轮重跑并保留了日志。
- §7.4 的 `ACCOUNT_QUOTA` 是内置码，不带重试标记（`dsh-llm/src/error.ts:19`）。

## 四、计划可行性

**工时与顺序**

- v1.0 的 4 天（E 加 M0 加 M1）现实，验收判据可测。
- M2 的 4 到 5 天偏紧，原因是它依赖的两项能力目前排在 M3：报错后的重建，以及 turn 内消息的 steer 送达。至少要把"新 thread 加文本 transcript"的最小重建挪进 M2。
- M2 验收里"挂起期间用户中止 → turn 被 interrupt"可以实现：插件订阅 `session/event`，在收到 `turn/end` 且 `reason.kind` 为 `aborted` 或 `error` 时中断该会话挂起的 turn。依据是 `dsh-agent-loop/src/agent.ts:351` 和 `:410`。这一条同样覆盖"工具批次整体失败"的情况，MASTER 应把它写成机制。

**验收判据**

- "长工具路径零 exec 让出"成立的前提是模型遵守 pragma。已验证的范围是 45 s、75 s、180 s 三次，共 3 次请求；超过 180 s 的挂起没有带 pragma 测过。
- "并行两个工具调用正确收齐"在第 1 轮已验证可行。

**最可能卡住的一步**

E1。MASTER 里的 E1 是 5 种任务各跑一次，用的是只有一两个工具的探针，提示词只有三句话。这不足以代表真实条件。建议改成：

1. 声明 30 到 60 个工具，系统提示用长文本，把 pragma 规则放在末尾。
2. 覆盖 10 轮以上的连续对话，分别统计第一轮和第十轮的遵守率。
3. 包含一次不小于 180 s 的带 pragma 挂起。
4. 事先定好通过线，例如每轮遵守率不低于 80%，且 180 s 挂起期间额外请求为 0。

**关于主路径的取舍与 v1.1 是否值得做**

- 暂停—恢复的优点是工具结果走原生通道，模型读取不存在不确定性，请求数也最少。它的代价是有一个挂起的反向请求，以及一个 turn 横跨多个 DSH 步骤带来的消息送达和重试难题。
- inject 路线没有挂起请求，每一步都是一个 turn，但我两轮里观察到过模型不读取注入结果的情况。
- 在两者之间选暂停—恢复作为主路径是合理的。真正需要补的是让出后的分级处置和报错后的恢复路径，而不是换一条主路径。
- 工具路由的失败率取决于两件事：模型遵守 pragma 的比例，以及长时间等待审批的工具步占比。让出本身不等于失败，四次里有三次仍然完成。在 E1 出结果之前，给不出可信的失败率数字。
- 判断标准：
  - 如果 E1 的遵守率低于七成，或者 E3 表明缓存 token 全额计入窗口，那么工具路由不值得投入。
  - 如果 E1 达标，长工具上的偶发失败是可以接受的成本。

## 五、如果只能改三处

1. **重写 §5.3 的保护策略。**
   - 让出后分三种情况处置：模型在等待、模型发起了新动作、超过绝对时限。
   - 写明检测信号是挂起期间的 `thread/tokenUsage/updated` 下发和新 item。
   - 写明报错后的处置：会话标记为必须重建，最小重建随 M2 交付。
   - 恢复入口先用 `turn/steer` 送达步骤之间的消息，再应答挂起的调用。
2. **把 §6 的名字规则改成统一前缀重命名。** 所有 DSH 工具加固定前缀，`item/tool/call` 和上抛的 tool-call 块反向映射。现有的内置名清单降级为冒烟测试样例。
3. **更正 §5.4 和 §5.5。** 只有 `dynamicTools` 是建 thread 时固定的；系统提示的 `reset` 和 `complete` 用 `thread/fork` 更换 `baseInstructions`，保留历史。同时按第四节加强 E1，并把它明确为 v1.1 的准入条件。

## 附：本轮证据

| 文件 | 内容 |
|---|---|
| `probe/scripts/b0-review-master-zero.mjs`，`probe/logs/review-master-glm-zero.log` | 生成器文件数、方法数、fork 和 resume 的字段、内置名是否被接受 |
| `probe/scripts/b1-review-master-proto.mjs`，`probe/logs/review-master-glm-proto.log` | 模型实际看到的工具声明（P3）；相同工具的两个新 thread 缓存为 0（P4） |
| `probe/scripts/b2-review-master-proto2.mjs`，`probe/logs/review-master-glm-proto2.log` | `apply_patch` 被遮蔽（P3b）；相同工具 30 s 后缓存仍为 0（P4b）；fork 更换指令生效（P5） |
| `probe/logs/review-master-glm-hold180.log` | 不带 pragma，挂起 180 s 后应答，turn 完成 |
| `probe/logs/review-master-glm-pragma180.log` | 带 pragma，挂起 180 s 期间额外请求为 0 |
