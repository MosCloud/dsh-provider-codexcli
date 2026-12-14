# 0.3.0 增量评审 · rev-glm（协议与状态机视角）

> 方法：从 npm 取回 `0.2.2-rc.5` 与 `0.3.0-rc.1` 两个版本的 17 个包，逐文件比对 `src/`。
> 脚本：`probe/scripts/a0-review-030-fetch.sh`（取包）、`a1-review-030-diff.sh`（差异清单，输出在 `probe/logs/review-030-dsh-diffstat.txt`）。
> 校验：旧包与我上一轮读到的安装一致（`dsh-llm/src/index.ts` 55027 字节，`adapterStream` 在第 1083 行）；新包的 `src/` 与本机安装逐文件相同（抽查 dsh-llm、dsh-agent-loop、dsh-llm-retry、dsh-token-meter、dsh-mcp-client）。
> 标注：`已验证` / `可推断` / `未验证`。只读探查，未改动 DSH 与 profile。

## 一、对 §1.1「未变」的复核

12 条全部确认，其中 3 条需要补充说明。

| 契约 | 结论 | 证据（0.3.0-rc.1） |
|---|---|---|
| `StreamChunk` | 确认 | `dsh-llm/src/types.ts:496-508`，7 个变体；该区域两版无差异 |
| `TokenUsage` 互斥语义 | 确认 | `types.ts:177` 注释原样 |
| `LlmAdapter` 抽象面 | 确认，有一处返回值变化 | `dsh-llm/src/index.ts:190-285`，8 个成员都在。`imageRequestTarget` 的返回值从 `{width, height, maxBytes}` 变为 `{width, height, maxImageBytes, imageTargetBytes}`，本设计不覆写它 |
| `registerAdapter` 签名 | 确认 | `index.ts:383`；函数体两版逐字相同 |
| `registerConfigurableProviders` | 确认 | `index.ts:477`；函数体两版逐字相同 |
| `LlmCallConfig` | 确认 | `dsh-llm/src/call-config.ts:15-33`；`TODO(call-config-shape)` 仍在第 22 行 |
| `sessionId` 注入 | 确认 | `dsh-agent-loop/src/agent.ts:722` |
| usage 校验 | 确认 | `dsh-token-meter/src/turn-usage.ts` 两版无差异 |
| MCP 命名 | 确认 | `dsh-mcp-client/src/tools.ts:156`，公开名上限仍是 64 字符 |
| `deferLoading` | 确认 | `dsh-llm-pi-ai/src/context.ts:105` |
| patch 语义 | 确认 | `cordis-plugin-include/src/patch.ts` 仍是 `target[key] = value`，`config` 整棵替换 |
| pi-ai 协议枚举 | 确认 | `dsh-llm-pi-ai/src/provider.ts` 的 `PROTOCOLS` 仍是 4 种。`catalog.ts` 的兼容字段表里出现 9 个协议名（含 `openai-codex-responses`），但路由的 `api` 只能取那 4 种 |
| Models 设置页 | 确认 | `dsh-client-ui-settings-models/src/client/ProviderEditor.tsx:57`（三种布局）、`:183-187`（命名空间映射）、`:706`（提示）、`:712`（提交按钮禁用） |

补充说明：

1. `adapterStream` 的函数体两版逐字相同，`forAdapter` 也相同。`finally` 里的 `iterator.return()` 现在位于 `index.ts:1146-1151`。
2. pi-ai 新增了 `ctx.piAiProviders.register(provider, profile)`（`dsh-llm-pi-ai/src/registry.ts`），但它只接受 HTTP 协议的 profile，没有自定义 api 对象的入口。
3. **§1.3「缺失」不成立**。升级指南在本机是存在的：`…/dsh/node_modules/@deepseek-ai/dsh/docs/upgrade-guide/`，含 `README.md` 索引和各版本目录。按 `references/upgrading.md` 的规则，从 0.2.2-rc.5 升到 0.3.0-rc.1 应读 `v0.2.2-rc.5`、`v0.2.3-alpha.1` 到 `alpha.4`、`v0.3.0-alpha.1` 这六个目录。

## 二、我发现的破坏性变更或遗漏

### 1. 系统消息从"整份提示"改成了"增量"（已验证，官方指南有记载）

- `SystemPromptMessageSource` 新增三个字段（`dsh-llm/src/message.ts:54-62`）：`complete`（此后为完整提示）、`reset`（取代此前所有来源，缺省表示增量）、`sections`（每个来源的状态，指向本条消息里的文本块下标，或标记为已退役）。
- agent loop 不再用 adapter 声明的 `systemPromptUpdate` 决定是否写入 system 消息，改为无条件调用 `assembly.systemUpdates(!firstAttempt)`（`dsh-agent-loop/src/agent.ts:442`）。类型注释也改成了"Without it, the adapter uses its supported prompt or reminder format. This capability does not select system-section admission"（`types.ts:435-440`）。
- 官方指南 `v0.2.2-rc.5/system-prompt-integrations/guide.md` 写明："Later `system/message` events contain section updates rather than complete prompts"，并要求 "Update custom transcript, SDK, adapter, and viewer consumers to accumulate sections"。
- 影响：
  - DESIGN §6「首条 system 消息 → `baseInstructions`」只覆盖了初始提示。
  - 我第 1 轮 P1-6 里"最新一条 system 消息即完整提示"的理解在 0.3.0 上是错的。只读最新一条会拿到残缺的提示。
  - adapter 无法选择不接收这些增量。
- 工具可用性变化也会引发增量：工具的 `guidance` 是"工具可调用期间显示的提示段"（`v0.2.3-alpha.2/tool-registry-roots/guide.md`）。所以工具集变化和系统提示变化是绑在一起的。

### 2. 新增失败码 `INVALID_TOOL_ARGUMENTS`，并且默认可重试（已验证）

- `dsh-llm/src/error.ts:50`、`retry-policy.ts:21`。含义是"工具调用的完整参数不是合法 JSON 或不是对象"。
- 指南 `v0.2.3-alpha.2/invalid-tool-arguments-code/guide.md`：以前报 `MALFORMED_RESPONSE`，现在改报这个码，默认策略会重发请求。
- 对本设计：code mode 下模型经 JS 传参，出现非对象参数是现实情况（第 1 轮 P2-1）。现在有了官方处理方式，见第四节。

### 3. 中止或失败后，已认领的收件箱消息会被退回（已验证）

- `agent.ts:400` 新增 `this.inbox.returnClaims()`，注释是 "Before `turn/end` settles the claim, the inbox returns it unless the queue was cleared"。
- 后果：用户中止之后，下一条请求可能带着与被中止那一步相同的用户消息，但这不是重试。
- 我第 2 轮的 turn 账本用"请求摘要相同即重试"来判定，在这条路径上会误判。判定应当依据上一个 turn 的终态。

### 4. `iterator.return()`、中止链路、重试默认值：未变（已验证）

- agent loop 仍是 `for await` 循环内 `signal.throwIfAborted()`（`agent.ts:472-480`），失败后走 `agent/request-error` 并 `continue`（`:525-545`）。
- 重试默认值仍是 5 次、500 ms 起、上限 10 s（`retry-policy.ts:15-17`）。
- `dsh-llm-retry` 只有两处改动：类型导入方式，以及把 `lifetime.signal.aborted` 检查从回调入口移到了 `recover` 开头（`dsh-llm-retry/src/index.ts:197`）。行为等价。
- 所以第 1 轮 P1-3（中止发生在 DSH 执行工具期间时 adapter 得不到通知）仍然成立。

### 5. 新增目录门槛 `isModelInCatalog`（已验证）

- `dsh-llm/src/index.ts:741`。调用方两处：`dsh-api-session-controller/src/catalog.ts:12-19`（GUI 选择检查，失败返回 `session/model-unavailable`）和 `dsh-subagent/src/index.ts:586`（子 agent 创建前检查）。
- 后果：adapter 的 `listModels()` 如果抛错或短暂返回缩水的列表，模型会被判为不可用。第 1 轮报告里已经观察到 codex 的模型列表在 12 条和 9 条之间变化。

### 6. `dsh-llm` 的导出有破坏性变化（已验证，不影响非 HTTP adapter）

- `./brand` 子路径导出被移除，`assertUsableApiKey` 和 `normalizeApiKey` 被移除，`export *` 改成了 `export type *` 加显式的值导出。
- 依赖版本：cordis `~4.2.0`，schemastery `~3.20.0`。

### 7. 基础组合的行有增删（已验证）

- 新增 `cli-account`、`deepseek-auth`、`session-data-persisted`、`working-directory-context`、`agent-preset-registry`、`upstream-skills`。
- `tool-executor-native` 改名为 `tool-registry-native`。
- `llm`、`llm-retry`、`llm-pi-ai`、`llm-deepseek*` 这些行没有变化。

## 三、§1.2 新增接口的真实可用性评估

### `engines.dsh`

- 规则（`references/dsh-version.md`）：声明后由它单独决定兼容性；不声明且没有任何 `@deepseek-ai/dsh*` peer dependency 时，任意版本都能加载；拒绝时返回 `incompatible-version`。预发布版本参与匹配，`^0.3.0-rc.1` 接受 `0.3.x`，不接受 `0.4.0`。
- 评估：对本项目有实际价值。本设计的 `package.json` 不声明任何 DSH 依赖，按现稿它可以在任何 DSH 版本上加载，然后在使用内部行为的地方出错。建议 v1 写成精确版本 `0.3.0-rc.1`，做过一致性检查后再放宽。
- 它管不到 codex 侧的 experimental 协议依赖，那一侧仍要靠 `codex --version` 和 schema 自检。

### `ctx.cliAccounts`

- 它做三件事（`dsh-cli-account/src/index.ts`）：
  1. 注册一段**必需的运行时上下文**，告诉模型用绝对路径运行这个 CLI（`context.ts:64-78`，`required: true`）。必需上下文不受运行时上下文抑制的影响。
  2. 把插件的账号操作串行化。命令默认限时 30 s，stdout 上限 1 MiB。
  3. 在 Plugins 页显示账号。
- 评估：
  - 不能用来管理 `codex app-server` 这种长驻进程，它只适合短命令。
  - 对本插件来说第 1 项是副作用：它会在每个会话的提示词里向模型宣传 codex 的路径，而 DESIGN §13.5 正是要禁止模型直接调用 codex。
  - 账号展示可以借用，但要接受这个副作用。v1 不建议接入。

### `settings.models.provider-card` 槽位

- 按 adapter 的设置命名空间分发（`dsh-client-ui-settings-models/src/client/slot-contract.ts:35`），宿主只给三个只读属性：`provider`、`configured`、`keyConfigured`（`:47-54`，分发处 `ModelsSection.tsx:505-509`）。
- 内置编辑器对未知命名空间只显示一条提示，并且禁用提交按钮（`ProviderEditor.tsx:706`、`:712`）。所以本插件的卡片默认没有可提交的表单。
- 槽位本身不负责写回。写回要由插件自己做：Client 部分调用插件自己的 Host 服务，Host 侧用 `configEditor.edit` 保存（`references/configuration.md`）。
- 本机没有第三方插件注册这个槽位，端到端效果未验证。

### `dsh-llm-mock`

- npm 上有 `0.2.3-alpha.3`，本机未安装。我取来看了源码：56 行，只实现 `providerInfo`、`listModels` 和 `async *stream`，流开头调用 `options.signal?.throwIfAborted()`。
- 评估：它是官方的非 HTTP adapter 先例，也是最小的 adapter 写法参考，适合当作 bundle 骨架的冒烟夹具。

### HMR

- `references/host-plugin.md:77` 有记载：文件变化后对所在行调用 `set_plugin(enabled:true)` 即可重组。只影响开发效率。

## 四、对本项目的净影响

### 不变

- adapter 契约、注册接口、中止链路、`sessionId`、usage 口径、MCP 命名。第 1 轮 P0-2（`mcp__` 工具名被 codex 拒收）和 P1-3 原样成立。
- `GenerateOptions`（`types.ts:564-606`）和 `LlmCallConfig` 都没有新增字段，"路由即档位"仍是唯一的类型化办法。`agent/request` 瀑布只允许改 `LlmCallConfig` 里的字段。中间件若往配置对象上挂多余键，这些键会穿过 `canonicalHeader` 到达 adapter（`dsh-session-store/src/request-header.ts:23-32` 不做白名单），但这条路径没有类型、没有文档支持，持久化是否接受也未验证，不建议依赖。
- codex 侧的全部结论。

### 要改

1. **系统提示处理**。adapter 需要把所有 system 消息按顺序折叠成当前有效提示：遇到 `reset` 先清空，再按 `sections` 记录或删除来源；下标指向的文本才是正文，`noticeIndex` 指向的是替换或退役通知。codex 侧的处理建议：
   - 新建 thread 时，`baseInstructions` 取折叠后的初始提示。
   - 之后的增量按 pi-ai 对不支持中途 system 消息的模型的做法处理：包成 user 角色的 `<system-reminder>` 文本（`dsh-llm-pi-ai/src/context.ts:202-207`），在下一次 `turn/start` 时发送。
   - 遇到 `reset` 或 `complete` 再重建 thread。
2. **turn 账本的判定依据**。改为看上一个 turn 的终态：`failed` 就先 revert 再重发；因中止而 `interrupted` 就保留历史、直接开新 turn；已 `completed` 就回放结果。
3. **参数不合法的处理**。两种做法任选其一：应答挂起的调用并给出纠正性错误，让同一个 turn 继续；或者抛 `LlmError(message, 'INVALID_TOOL_ARGUMENTS')`，交给 DSH 重试。选后一种时，必须先把 codex 侧挂起或延迟的调用处理掉，否则重试会撞上第 1 轮 P0-1 的挂起路径。这取代我第 1 轮 P2-1 里"直接回错误结果"的笼统说法。
4. **`listModels()` 必须读本地缓存**，并且不抛错。
5. **`package.json` 加上 `engines.dsh`**。
6. 前两轮评审里的行号需要整体前移。主要几处：`adapterStream` 在 `index.ts:1063-1152`，`forAdapter` 在 `:1022-1036`，agent loop 的流消费在 `agent.ts:472-480`，重试分支在 `:525-545`，工具调用过滤在 `:568`。

### 建议采纳

- `engines.dsh`，v1 就加。
- `dsh-llm-mock` 作为开发期的冒烟夹具。
- `provider-card` 槽位留给 v1.1 的配置界面和配额显示。
- `ctx.cliAccounts` 暂不接入。

## 五、结论

§1.1 的 12 条经逐文件比对全部成立，§1.3 关于升级指南缺失的判断是错的，指南就在本机。

对本项目真正有影响的变化有三处：系统消息变成增量并且无法回避；新增一个默认可重试的失败码 `INVALID_TOOL_ARGUMENTS`；中止后收件箱消息会被退回。中止链路和重试默认值没有变，所以此前关于 `iterator.return()` 的结论不需要修正。

需要修正的是我自己的两处判断：第 1 轮 P1-6 里"最新一条 system 消息即完整提示"的说法在 0.3.0 上不成立；第 2 轮 turn 账本里"请求摘要相同即重试"的判定需要改成按上一个 turn 的终态来分。
