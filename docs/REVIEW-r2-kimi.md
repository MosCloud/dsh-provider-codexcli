# 评审 · Kimi · 第 2 轮（三方收口）

## 一、逐条裁决

### 1. 工具循环：同意 GLM 的主路径；反对把 inject 当可靠出口；反对 MiniMax 的固定 25 s 混合作为最终形态

**[已验证] 主路径选“暂停—恢复 + pragma + 明确时限”。** GLM 的两次抓包都证明第一行 `// @exec: {"yield_time_ms":600000}` 被模型遵守，45 s / 75 s 挂起期间额外模型请求均为 0，应答后正常完成（`probe/logs/review-glm2-pragma.log:1-13`、`review-glm2-pragma2.log:1-13`）。这比让 exec 在 30 s 后把控制权交还模型更可控。

**[已验证] inject 的不确定性足以否定它作为“自动、透明、保证正确的出口”。** 这不是理论风险：

- 立即中断 + 中性 Continue 后，模型再次发起 `dsh_a{x:"1"}`，没有前进（`review-glm2-chain.log:7-13`）。
- 并行两个调用 + 不带值通知后，模型回答看不到任何工具输出（`review-glm2-notice-parallel.log:9-13`）。
- 带值通知目前只有 n=1 的成功样本（`review-glm2-notice.log:6-16`），而并行失败恰好说明“注入 RPC 成功”不等于“后续模型会按工具历史行动”。

具体失败路径是：长工具完成 → interrupt/revert/inject → 模型重复同一调用或声称无结果 → DSH 若照单执行就产生重复副作用，若照文本收尾就产生错误回答。这个出口恰好落在最复杂的长工具、并行工具场景，不应用“后续再观察”掩盖。

**但这只否定 inject 的默认出口地位，不否定它作为历史原语。** 可见性探针已经证明注入值可被读取、可跨 revert/resume 保留（`review-glm2-inject-visibility2.log:3-9`）。它可以在受约束的降级路径中使用：通知列明 call_id 和输出值、完全相同调用直接回缓存结果、出现“看不到输出/重复调用/错误下一调用”时显式报错。并行场景可靠性验收通过前，默认关闭。

**MiniMax 的 25 s 方案并没有消除不确定性，只是把长工具全部赶到这个不稳定出口。** 更合理的是自适应时限：

1. 挂起前检查 `custom_tool_call` 第一行；确认带 600000 pragma 才使用长挂起窗口，未带 pragma 的调用最多等到默认 30 s 让出点之前。
2. 到期先 `turn/interrupt` 并等终态，再决定是否 revert；默认向 DSH 返回明确 `TIMEOUT`，保留工具结果，不自动生成“看似成功”的后续回答，并把该失败排除在自动重试之外，避免重复副作用。
3. inject 只作为可关闭的实验性恢复分支，配通知、结果去重和失败检测；不作为发布正确性的承重墙。

**[可推断] 工具路由仍值得做，但只应显式 opt-in。** 主路径的原生 tool result 语义成立，失败也能由 adapter 确定性拦截。如果发布要求变成“所有长工具都必须自动无缝续跑”，则在 inject 可靠性达标前就应推迟工具路由，而不是换一条路线掩盖它。

### 2. 聊天路由：v1.0 选持久 thread + `turn/start`；反对 MiniMax 用 `thread/sample` 做多轮聊天

**[已验证]** 证据是直接的：

- 无已结束 turn 时，sample 报 `no rollout found`（`review-glm2-sample.log:1-3`）。
- sample#1 回答 ZEBRA；sample#2 询问记忆时仍基于同一个 `sourceTurnId` 回答 OK，input 仅从 22110 到 22111，没有累积 sample#1 的问答（`:4-9`）。
- `turns/list` 没有 sample 产生的新 turn（`:10`）。

所以 sample 是**对某个已完成源 turn 的一次性采样**，不是聊天历史推进机制。聊天用每 session/route/model 独立的持久 thread + `turn/start`，这才同时保住上下文和缓存。

**辅助调用不应一概写成“都用 sample”，要按请求是否能无损表示为“源 thread 前缀 + 一个 prompt”分流：**

| purpose | 建议 |
|---|---|
| `session-title` | DSH 会传独立的 `system: prepared.system`（`dsh-session-title-llm/src/index.ts:265-271`），而 sample 只有字符串 prompt、没有 system 覆盖参数（`probe/codex-schema/v2/ThreadSampleParams.json:33-92`）。默认用 one-shot thread/start + turn/start 保留 system；只有已证明源 thread 的 baseInstructions 与标题请求一致时才用 sample。 |
| `compaction` | 仅当 adapter 账本证明 `expectedTurnId` 对应的前缀与 DSH 的 `input.messages + tools` 完全一致时用 sample；否则用 one-shot 重放当前 DSH 投影。压缩调用发送的是选定 region、system 和工具，不一定是源 thread 的最近完整历史（`dsh-compaction-basic/src/summarizer.ts:145-163`）。GLM 的 22,110 / 17,152 缓存命中证明“可以省”，不证明“总是同一份上下文”。 |
| `auto-review` | DSH 使用独立 `REVIEW_POLICY` 和人工构造的 reviewMessages（`dsh-experimental-auto-review/src/index.ts:680-692`）。默认用专用 one-shot 保留 system/messages，不直接 sample 主会话 thread，避免审查错上下文。 |

共同兜底：源 thread 没有已结束 turn 时回退 `turn/start`；sample 因工具尝试返回 `text:null` 时按 `EMPTY_RESPONSE` 或明确降级处理，不应把它当空答案；保留调用方选择的 effort，而非一律 low。

### 3. DSH 契约层实现确认

#### 3(a). `settingsPath` 与 Models 设置页

**路径确认：** 新插件 Config 的根键是 `routes`，所以应为 `['routes', provider]`。设置页只把 `settingsPath` 能解析到有效值的 row 标成 `configured`（`dsh-client-ui-settings-models/src/client/store.ts:247-265`）。

这里要区分两件事：

- **未知 namespace、路径正确：** configured row 会显示，也有 Edit 按钮。打开后 `layoutOf(ns)` 落到 `unknown`，只显示 `advancedHint (namespace)`，Apply 被 `submitDisabled = ... || layout === 'unknown'` 禁用（`ProviderEditor.tsx:161-166,646-680`；Edit 按钮在 `ModelsSection.tsx:508-524`）。这不是“整行只读”，而是“内置编辑器不支持该 namespace”。
- **路径错误：** `configured=false`，row 不进 configured 列表；若 namespace 存在，它反而会进入 Add provider 的候选集（`ModelsSection.tsx:367-373,425-430`）。所以我第 1 轮“显示 row 可以”需要收窄为“路径正确时才作为已配置 row 显示”。

**让设置可编辑的两条路线：**

1. v1.0 明确内置编辑器只读/不支持，用户通过完整 profile config 修改。
2. v1.1 加 companion Client 插件，在 `settings.models.provider-card` slot 注册自己的表单。该 slot 按 `settingsNs` 分发，已配置 row 和 add-provider draft 都有挂载点（`slot-contract.ts:6-13,25-40`；`ModelsSection.tsx:547-562,656-662`）。表单通过 settings operations 或 Host `configEditor` 写完整 config。

slot 只提供扩展区域，**不会把未知 layout 的原生 Apply 解锁**。若要求和 pi-ai 完全相同的内嵌编辑器与 footer，就需要上游给 `layoutOf/curatedFields` 增加 codex 家族；不要借用 `llm-pi-ai` namespace，那会同时驱动 pi-ai 的配置解析与路由注册。

#### 3(b). 同 id patch 的 `config` 是整体替换

**源码确认：** `cordis-plugin-include/src/patch.ts:62-105` 把补丁拆成 `overrides`，逐项执行 `target[key] = value`。`config` 只是其中一个 key，没有递归 merge。`composeEntries()` 也直接复用这套算法（`dsh-app-boot/src/profile.ts:747-762`）。

`ConfigEditor.edit()` 同样先取得完整 `next`、用 `fiber.resolveConfig(next)` 校验，再把它整个写入 profile row 的 `config`（`dsh-config-editor/src/index.ts:87-103,116-127`）。

对默认配置的含义：

- bundle 自己的 `cordis.patch.yml` 用 `insert` 写一份完整默认 config 即可，无需额外 restate。
- 用户或更高层一旦用同 id、非 insert patch 提供 `config`，提供的就是**新的完整 config**。
- 因此 DESIGN 里只写 `routes.codex-cli.serviceTier` 的用户示例会丢掉 `codex-cli-chat`、`codexBin`、`cwd`、缓存和线程池等配置；schema 默认值只能补回 schema 自己定义的默认项，救不了被删掉的另一条自定义 route。
- 用户 override 必须 restate 全部有效字段，或由插件通过 `configEditor.edit(current => ({...current, ...patch}))` 生成完整 next，而不是手写一棵局部 config。

#### 3(c). `files` 必须含 `lib/`：本地目录 link 与真实 pack 的差别

`installBundle()` 对传入 spec 直接执行 `pnpm add`（`dsh-plugin-manager/src/index.ts:1038-1041`），管理器自身没有先 pack、也没有按 `files` 过滤源码的步骤。

- **本地目录安装：** 官方 Host 文档明确说是 link checkout，`files` 不过滤链接目录（`dsh-doc/references/host-plugin.md:36`）。所以 `index.js` 仍能 import 工作区里的 `lib/adapter.js`，漏写 `lib` 也会被安装验收掩盖。
- **registry / tarball 安装：** 安装的是打包产物，`files` 白名单决定 `lib/*` 是否存在。漏掉后，patch 可能仍能读取，但激活时 import `lib/adapter.js` 会以 `MODULE_NOT_FOUND` 失败。

因此 `files` 必须加入 `"lib"`（或覆盖全部运行文件的等价 glob），并增加两级验收：`npm pack --dry-run --json` 检查清单，再从实际 tarball 做一次 `install_bundle`。仅用本地目录安装通过不足以证明发布包完整。

## 二、与另外两位的最终合并路线

### v1.0：聊天先行，工具不默认开放

- 只注册 `codex-cli-chat`，每 session/route/model 一条持久 thread，使用 `turn/start`。
- purpose 按第 2 条的表示能力分流：能证明“源前缀 + prompt”等价的才 sample，其余用 one-shot `thread/start + turn/start` 保留 DSH 的 system/messages。
- `thread/sample` 不做聊天路由，也不在零已结束 turn 时使用。
- Models 内置编辑器标注为不支持；设置先走完整 config。打包按 `lib` + tarball 验收。

### v1.1：工具路由显式 opt-in，暂停—恢复为主，inject 受控兜底

- 采用 GLM 的 pragma 主路径和挂起期间常驻事件分发，但挂起前先验证 pragma；未带 pragma 的调用采用 30 s 让出点前的短截止。
- 到期路径以 interrupt + 终态 + 明确错误为主，不承诺自动无缝续跑。
- inject 只在“带值通知 + 相同调用去重 + 失败检测”全部实现后开放为实验分支；并行工具可靠性未过验收时默认关闭。
- MiniMax 的固定 25 s 混合不作为默认：它会让所有长工具承担 inject 的模型行为风险。
- 可编辑设置通过 companion Client slot 实现；若只接受内建 Apply，则推进上游 codex editor family，而不是复用 pi-ai namespace。

## 三、我在第 1 轮之后改变 / 坚持了什么

### 改变

1. **从“暂停—恢复整体存疑”改为“主路径可采用，但必须验证 pragma 并设时限”。** 新增 45/75 秒零额外请求证据改变了主路径判断。
2. **从“需要一种超时重建出口”改为“inject 不是天然可靠出口”。** 新增重复调用和看不到输出的实测后，我反对把它列为默认恢复保证。
3. **从“辅助调用可统一考虑 sample”收窄为“按 system/messages 是否可无损表示分流”。** sample 的非持久性已证实；DSH 三类 purpose 的请求形状差异也必须保留。
4. **Models 结论收窄。** 未知 namespace 是 row 可见但内建 Apply 禁用；错误 settingsPath 则会使 configured row 消失。

### 坚持

1. 聊天“每请求 ephemeral + 只发增量”矛盾成立，最终应选持久 thread + `turn/start`。
2. loop-built `sessionId` 必有、usage 必须减去 cached、历史恢复必须按消息前缀与尾部类型处理，这三点不变。
3. `config` 整体替换和 `files` 包含 `lib` 的第 1 轮判断均被实现源码再次确认。
4. 原生 adapter 方向不变；需要收缩的是发布承诺，不是传输架构。

## 四、一句话最终判断

**v1.0 用持久 thread + `turn/start` 交付聊天，v1.1 以 pragma 暂停—恢复开放 opt-in 工具；inject 只作带值通知、结果去重和失败检测齐备后的受控出口，sample 只服务能够严格表示为“源前缀 + prompt”的辅助调用。**
