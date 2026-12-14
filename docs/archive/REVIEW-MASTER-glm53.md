# 独立审查 · rev-glm53（契约与源码一致性 + 计划可执行性）

> 方法：MASTER 每条源码级断言对照 0.3.0-rc.1 安装源码与 codex schema（`probe/codex-schema/`）核对；
> 计划可行性对照官方先例包 `@deepseek-ai/dsh-subagent-codex`（已装在本机 desktop profile，含完整 src）评估。
> 本轮**先自我纠错**：我上一轮报告（REVIEW-030-glm53.md）称"本机安装无 upgrade-guide"——**错了**，
> 我的 `find -maxdepth 4` 太浅。官方升级指南在
> `"<install>/node_modules/@deepseek-ai/dsh/docs/upgrade-guide/"`，覆盖 v0.1.7-rc.2 → v0.3.0-alpha.1 全链，
> 本轮已用它交叉验证 0.2.2→0.3.0 的破坏面（结论：与本设计相关的破坏面为零，MASTER 的契约结论全部站得住）。

---

## 一、结论（一句话 + 是否签字）

**技术底座成立——§3 契约逐条对照 0.3.0 源码无误，且官方升级指南与本机安装的官方 `dsh-subagent-codex` 包双重背书；但计划层有 2 处严重问题（M1 验收自相矛盾、M1 工时低估约一倍）和 3 处源码级错误表述（§5.4/§5.5/§11#7）。**

**有条件签字**：改掉下述严重项（半天文档工作量）后可进入实现。方案方向不需要动。

---

## 二、发现的问题（按严重度）

### 阻断

无。没有发现"方案不成立"或"会静默错数据"级别的问题。§3.3 usage 映射、totalTokens 硬约束（`dsh-token-meter/src/turn-usage.ts:108-109`）、ACCOUNT_QUOTA 落点（`dsh-llm/src/error.ts:88-92`，默认可重试集见 `dsh-llm/src/retry-policy.ts` `DEFAULT_RETRYABLE_CODES`）——全部精确成立。已验证。

### 严重

**S1 · M1 验收与 v1.0 范围自相矛盾（§12 vs §10）**（已验证：文档内部矛盾）
M1（=v1.0）验收写"选择器出现 `OpenAI (Codex CLI)` **与** `· 聊天` 两组"，但 §10 的 v1.0 范围只有 `codex-cli-chat` 一条，工具路由 `codex-cli` 属 M2。照验收实现等于在 M1 注册一个行为未定义的工具路由（用户选它 → 要么假工具要么报错）；照 §10 实现则 M1 验收永远过不了。必须二选一。

**S2 · M1 工时 2d 低估约一倍（§12）**（可推断，逐项拆解）
M1 的 2d 里隐含塞了五块工作，其中两块没有任何里程碑显式承载：
1. §5.5 系统提示折叠 + 增量机制——**MASTER 没把它排进任何里程碑**，但聊天路由第一天就需要（DSH 系统提示以 leading system 消息到达，thread/start 要折叠成 baseInstructions，后续变化要包 `<system-reminder>` 注入；实现要跟踪已见 system 消息身份、处理 reset/complete）≈0.5–1d；
2. 模型目录双源合成（model/list + `~/.codex/models_cache.json` + debug models 兜底 + TTL + hidden 过滤 + 逐模型 efforts）≈0.5–1d；
3. adapter 本体（providerInfo/listModels/resolveModel/prepareCall + stream + thread 生命周期 + replayState 沉淀）≈1d；
4. 辅助调用分流（thread/sample 前缀严格等价判定 + one-shot）≈0.5d；
5. 配额条 + credits 溢出显示 ≈0.5d。
现实 3–4d。连带 §12 的"E+M0+M1 = 4 天止损点"实为 **5–6 天**，§10 "v1.0（2 天）"、§16 "先交聊天路由（2 天）"同步失真。总工期 14.5–16.5d 应修正为 **15.5–18.5d**。

**S3 · §5.5 的机制表述错误**（已验证：源码反驳）
"agent loop 不再理会 adapter 的 `systemPromptUpdate` 声明"不成立：`dsh-agent-loop/src/agent.ts:692-705` 仍从 `preparedCall.systemPromptUpdate` 读取并记入 `request/context` 事件（含变更检测）。真相是：**runtime 从来不做 systemPromptUpdate 投影**——`adapterStream` 只做 tool 投影（`dsh-llm/src/index.ts:1106` `projectToolUpdates`；`dsh-llm/src/content.ts:372-378`），system 消息以普通 system-role 消息原样进入 `options.messages`，折叠还是包 `<system-reminder>` 是 **adapter 自己**按自家模型元数据决定的（pi-ai 先例：`dsh-llm-pi-ai/src/adapter.ts:504-512` 读 `updates.systemPromptUpdate === 'in-history'`，来自 `models.ts:75-79` 的自家 resolveModel，与 loop 无关）。MASTER 给的解法（初始折叠 + 增量注入 + reset/complete 重建）**仍然正确**——pi-ai 的先例代码确实在 `context.ts:116-125`（splitSystemPrompt 折叠 leading system）与 `~205-215`（`<system-reminder>` 包裹）——但按错误理由实现的人可能以为声明 `systemPromptUpdate` 能改变 loop 发来的内容（不能），或以为 loop 会替他处理（不会）。这一段必须改写。

### 一般

**G1 · §5.4 过度断言，且错过一个设计机会**（已验证：schema）
"dynamicTools 与 baseInstructions 只在 thread/start 生效"半错：`probe/codex-schema/v2/ThreadForkParams.json`（24 属性，非 MASTER 所说 21）与 `ThreadResumeParams.json` 都带 `baseInstructions`/`developerInstructions`；只有 `dynamicTools` 是 start-only（`ThreadSettingsUpdateParams.json` 15 属性里两者皆无）。**dynamicTools 的结论不变**（工具集变化只能新建 thread），但 chat 路由的系统提示 reset/complete 可用 **fork 携带新 baseInstructions 保住历史**，不必整 thread 重建——成本低于 MASTER 的方案。应改写为"工具集只在 thread/start；baseInstructions 三处可设（start/fork/resume）"。

**G2 · §11 必避免 #7 一刀切错误**（已验证：官方清单）
"在 `dependencies` 里声明 `@deepseek-ai/*`（会加载 bundle 自带副本，版本错位）"过度：官方 `dsh-subagent-codex` 的 package.json 把 `dsh-brand`/`dsh-sdk-protocol`/`schemastery`/`dsh-tool-subagent` 放 **dependencies**，把 `dsh-llm`/`dsh-session`/`dsh-subagent`/`dsh-subprocess`/`dsh-timeout` 放 **peerDependencies 精确锁版**（`0.2.2-rc.5` 整串）。正确规则：**运行时服务接口包只能进 peerDependencies（精确锁版）；无状态叶工具包可以进 dependencies**。照 MASTER 字面执行，实现者会不敢依赖 `dsh-sdk-protocol`——而这恰是下一条建议采纳的。

**G3 · §11 必做 #1 定性过强**
`clientInfo.name = codex_exec` 是风控设计选择，不是 DSH 契约。官方 `dsh-subagent-codex` 的 initialize 用 `name: 'deepseek-harness'` 自报家门（`src/wire.ts:269-279`）且无恙。保留该选择没问题，但"唯一自曝点……设为 codex_exec 即消除"的断言应降格为设计决策，并补一句官方先例并不伪装。

**G4 · §11 清单缺项（该列没列）**（已验证：源码）
- must-avoid 缺：**"不要 mutate `options`"**——loop 构建请求 deep-frozen，改了就抛（`dsh-llm/src/call-config.ts:12, 83-95`；types.ts:70-75 文档）。这是实现第一天就会踩的坑。
- must-do 缺：**"`options.signal` → `turn/interrupt` + `finish{aborted}`"**——12 条里没有一条提取消。
- must-do 缺：**"resolveModel/listModels 返回值被严格校验"**——`provider === route`、`id === model`、name 非空、模型 id 去重、`contextWindow` 正整数、efforts 非空唯一且 `defaultEffort` 必须在 efforts 内（`dsh-llm/src/index.ts:700-731, 773-881`）；违规抛 `INVALID_CATALOG`/`INVALID_MODEL_*`，且 `isModelInCatalog` 原样上抛（index.ts:739-740）直接打断会话创建/子 agent 创建（`dsh-api-session-controller/src/catalog.ts:13`、`dsh-subagent/src/index.ts:586`）。#10 只说了"读缓存不抛错"，没说返回值形状约束。

**G5 · 官方升级指南存在但 MASTER 未引用**（已验证）
`<install>/node_modules/@deepseek-ai/dsh/docs/upgrade-guide/README.md`（393 行索引 + v0.1.7→v0.3.0-alpha.1 全部 guide）。对本设计相关条目交叉验证：apply_patch 默认开启（v0.2.3-alpha.2/apply-patch-default-on）、INVALID_TOOL_ARGUMENTS 改码并入默认重试（v0.2.3-alpha.2）、系统消息章节化（v0.2.2-rc.5→0.2.3，即 §5.5 的真实落地版本，非"0.3.0 起"）、tool registry 根化（v0.2.3-alpha.2）。**0.2.2→0.3.0 与本设计相关的破坏面为零**——这把上一轮靠源码差分得到的"零破坏"结论升格为官方文档背书。MASTER 的 0.3.0 差分章节应引用该路径。

**G6 · 官方 `dsh-subagent-codex` 先例改变三个决策的性价比，MASTER 全文未提**（已验证：本机安装的完整源码）
这是一个**官方发布、驱动同一个 codex app-server** 的 DSH 插件（deepseek-harness monorepo `packages/subagent/subagent-codex`）：
1. **固定 npm 二进制**：spawn 用 `node <@openai/codex 的 bin> app-server --stdio`，"independent of the host PATH"（`src/run.ts:132-136`）——比 §14 的"建议关掉 codex 自动更新"硬得多。我们全部探针在 0.177.3 上做，可在 dependencies 里 pin `@openai/codex@0.177.3`：协议确定、登录仍走 `~/.codex`（CODEX_HOME 不变）、风险表第一条（协议漂移）从"不可消除"降为"锁文件管住"。认证共享已被该包实践证明（它 pin 0.153.4 而用户 CLI 是 0.177.3，共用同一 auth.json）。
2. **`dsh-sdk-protocol` 的 `JsonRpcLineTransport` 就是给 codex app-server 用的**：`src/wire.ts:13, 193, 230` 直接 `new JsonRpcLineTransport(input, output)`。M0 的"app-server 骨架"从手写变为移植，0.5d 才成立。
3. **未知反向请求的默认策略分歧**：官方包对未知 server request 是**硬失败**（`wire.ts:612` throw `unsupported app-server request`），MASTER 是"统一默认应答器，绝不静默"。两者都成立，但长驻多轮场景（我们）选 decline 更稳（一次未知请求不应杀死整个 thread），M2 应把该选择写死并说明为什么与官方 one-shot 不同。另注意 `initialize.capabilities.requestAttestation: false`（wire.ts:277）——`attestation/generate` 可能可以结构性抑制（未验证，M0 冒烟可一并测）。

### 建议

**B1** · M2 验收"一次 DSH step ≤ 1 次 tokenUsage 下发"：注意 §4.3 自述 usage 对 tool-calls 步延迟下发，计数口径应为"step 终态后的下发"，写进验收脚本。
**B2** · E3 有墙钟依赖（等 5h 窗重置），排期应标注"可阻塞"；E1/E2 的探针脚本已存在（`99-review-glm2-pragma.mjs`、`98b/98c-review-glm2-notice*.mjs`），半天预算宽裕。E1+E2 配额消耗约 15–20 个新 thread ≈ 90–120 点（窗口的 0.02%），可接受。
**B3** · §3.4 purpose 行已含 `timeline-report`（吸收了上一轮修正，`dsh-timeline/src/summary.ts:11-14` 本机默认组合未装配）——表述正确，保持。

---

## 三、MASTER.md 写错或写过头的地方（节号 + 应该怎么改）

| 节号 | 问题 | 改法 |
|---|---|---|
| §12 M1 验收 | 要求两组模型，与 §10 v1.0 范围矛盾 | 只验 `· 聊天` 一组；codex-cli 组移到 M2 验收 |
| §12 M1 / §10 / §16 | 2d 低估；"4 天止损点"失真 | M1 改 3–4d；止损点改 5–6d；总工期 15.5–18.5d |
| §5.5 | "agent loop 不再理会 systemPromptUpdate 声明"错误 | 改为"runtime 无 systemPromptUpdate 投影（仅 toolUpdate 有，`dsh-llm/src/index.ts:1106`）；system 消息原样进 messages，折叠/`<system-reminder>` 是 adapter 职责（pi-ai `adapter.ts:504-512` 先例）"；并把该机制显式排进 M1 |
| §5.4 | "baseInstructions 只在 thread/start 生效"；"ThreadForkParams 21 个属性" | 改为"dynamicTools 仅 thread/start；baseInstructions 可在 start/fork/resume 设置（schema 24 属性）"；chat 路由 reset 可 fork 换 baseInstructions 保历史 |
| §11 #7 | "dependencies 禁止 @deepseek-ai/*"一刀切 | 改为精确规则：服务接口包只进 peerDependencies 精确锁版；叶工具包（sdk-protocol/brand/schemastery）可进 dependencies——官方 subagent-codex 即此格局 |
| §11 #1 | "必须 clientInfo=codex_exec" | 降格为设计决策；注明官方先例自报 `deepseek-harness` |
| §11 清单 | 缺 mutate-options / signal / 元数据校验三条 | 按 G4 补入 |
| §14 风险表 | "建议关掉 codex 自动更新" | 换成"pin `@openai/codex@0.177.3` 于 dependencies（官方先例 run.ts:132-136）"，协议漂移风险降级 |
| 全文 | 未引用官方升级指南 | §3 或 §14 引用 `<install>/.../dsh/docs/upgrade-guide/`，并把"零破坏"结论注明有官方文档背书 |

---

## 四、计划可行性（工时/顺序/验收判据）

- **M0 0.5d 够不够**：以 MASTER 原范围（`--experimental` 自检 + 名字预校验 + app-server 骨架）**够，但有前提**——复用 `dsh-sdk-protocol` 的 `JsonRpcLineTransport` 并移植 `dsh-subagent-codex` 的 `wire.ts/run.ts`（骨架从"手写"变"移植"，约 200–400 LOC）。从零手写 NDJSON + 反向请求分发则 0.5d 不够（1d+）。**模型目录双源合成不属于 M0**（MASTER 也没放），它在 M1——这正是 M1 2d 不够的主因之一。
- **E 三项各半天**：E1/E2 现实（脚本已在 probe/scripts，配额占比 0.02%）；E3 计算量半天，但**墙钟上可能要等 5h 窗口重置**，且 A/B/C 三假设相差 33 倍意味着实验设计错了就要再等一个窗——应预注册判据（用 `account/rateLimits/read` 的 usedPercent 差分，不跑推理）。
- **顺序**：E→M0→M1→M2→M3 无环、合理；E 决定 M2 投入的门控是对的。
- **验收可测性**：M2 的判据（会话日志见工具调用、tokenUsage 次数断言、并行收齐、interrupt 无残留、内置名改名）全部可脚本化；M3 的"压缩/重试/并发不崩"可用 `llm/retry` 事件注入与 compaction basic 走 `thread/sample` 前缀比对来测。唯 M1 验收自身矛盾（S1）要先修。

---

## 五、如果只能改三处

1. **修 §12/§10/§16 的 M1**：验收只留 `· 聊天` 组；工时 2d→3–4d；"4 天止损点"改 5–6d；把 §5.5 系统提示机制显式排进 M1（现在的 2d 里它是不存在的幽灵工作）。
2. **改写 §5.4 + §5.5 机制段**（照上表）：baseInstructions 三处可设（fork 换提示保历史是 chat 路由的免费午餐）、systemPromptUpdate 真相是"runtime 无投影、adapter 自决"——这两段是给实现者的地基，地基错两处，上面 M1/M2 全要返工。
3. **重写 §11 #7 + 补三条清单项 + 引入官方先例三件套**（pin `@openai/codex@0.177.3`、`JsonRpcLineTransport`、未知请求 decline 策略）：#7 照字面执行会封死 `dsh-sdk-protocol` 这条官方铺好的路，而它正是 M0 0.5d 成立的前提。

---

## 签字

**有条件签字**：S1/S2/S3 修复后进入实现。方案的技术底座（契约层、usage 映射、名字层、暂停—恢复、成本模型）经过本轮源码逐条复核与官方文档/官方包双重验证，无需再探索。
