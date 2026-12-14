# 0.3.0 增量评审 · Kimi

证据基准：本机运行版本经 `cordis_inspect Runtime.getVersion` 再次确认为 **0.3.0-rc.1**。以下只引用该安装里的源码与本次运行时检查，不拿 0.2.2 的印象顶替。除“专用表单约 150–300 LOC”和 CLI 路径可能诱发递归调用属于**可推断**外，其余接口与行为结论均为**已验证**。

## 一、对 §1.1「未变」的复核（逐条：确认 / 反驳 + 证据）

| 项 | 裁决 | 对旧 P0 的影响与证据 |
|---|---|---|
| `StreamChunk` 七变体 | **确认，未变** | `dsh-llm/src/types.ts:496-508` 仍是 block-start、两类 delta、tool-call-delta、block-end、usage、finish。 |
| `TokenUsage` 互斥语义 | **确认，未变；P0-3 usage 双算仍成立** | `types.ts:174-195` 明确要求 `inputTokens` 只含 uncached。`dsh-token-meter/src/turn-usage.ts:92-110` 仍在两个 cache 字段都存在时要求 `exactPrompt === knownPrompt`。所以 `uncached = codex.inputTokens - cachedInputTokens` 仍是必需修正。 |
| `LlmAdapter` 抽象与可选方法 | **已变化：方法名还在，至少视觉 target 字段变了** | `stream()` 仍是唯一必需方法（`index.ts:279-284`），注册/prepareCall 仍在。`LlmImageRequestPricing` 当前是带 `priceImages(images)` 的对象（`types.ts:213-226`）；`ImageRequestTarget` 默认返回 `maxImageBytes/imageTargetBytes`（`index.ts:222-232`），而旧版是 `maxBytes`。§1.1 把“方法全在”等同于“契约未变”不准确。 |
| 两个注册 API | **确认，未变** | `registerAdapter()` 在 `index.ts:383-412`，`registerConfigurableProviders()` 在 `:477-530`；route 与 directory 仍是两套独立冲突域。 |
| `LlmCallConfig` 无私有扩展位 | **确认，未变** | `call-config.ts:15-33` 仍只有 provider/model 与四个控制字段。路由即档位的结论保留。 |
| loop 注入 `sessionId` | **确认，未变** | `dsh-agent-loop/src/agent.ts:717-724` 仍无条件写入。`GenerateOptions.sessionId` 在 `types.ts:595-600` 仍是可选，故 hand-built 无 id 的兜底仍需要。 |
| MCP 工具名 | **确认，未变** | `dsh-mcp-client/src/tools.ts:141-160` 仍以 `mcp__<server>__<rawName>` 开头；规范化或超 64 字符时追加 hash。`mcp__` 保留名与映射层的需要均未改变。 |
| pi-ai 对 `deferLoading` 的处理 | **确认，未变** | `dsh-llm-pi-ai/src/context.ts:99-106` 仍过滤后再映射。不应把 `deferLoading` 原样透传给 codex。 |
| 同 id patch 的 `config` | **确认，未变；仍整棵替换** | `cordis-plugin-include/src/patch.ts:160-177` 对 `overrides` 每项执行 `target[key] = value`。`composition-reference.md:7-13` 也明确 wholesale、非 deep merge。用户 override 必须 restate 完整 config。 |
| pi-ai 协议枚举 | **确认，未变** | `dsh-llm-pi-ai/src/provider.ts:48-53` 仍是四种 HTTP 协议。原生 CLI provider 仍应直接实现 `LlmAdapter`。 |
| Models 设置页 family | **已变化：family 仍只有两种，但分派逻辑已扩展** | `ProviderEditor.tsx:182-187` 仍只有 deepseek/pi-ai/unknown；可是 layout 现在读 `adapterNs`（`:247-248`），不是只看 `namespace.ns`。`store.ts:34-54` 新增 `adapterNsOf()`，按 schema 识别“pi-ai provider row 位于独立插件 row”。因此“未知 namespace 一律 advancedHint + 禁用 Apply”仍适用于我们当前的 `routes` schema，但不是完整的新规则。 |
| `settingsPath: ['routes', provider]` | **确认，仍正确** | 我们 Config 根键就是 `routes`。`store.ts:287-300` 仍只有路径能解析到值时才把 row 标 configured。`['providers', provider]` 会使 configured row 消失并落到 Add provider 候选。 |
| `package.json files` 含 `lib/` | **确认，未变** | `references/host-plugin.md:38` 仍要求所有 runtime 文件进 `files`，本地目录 link 不过滤。第 77 行新增的是本地文件变化后可在下次 recomposition 重载，并未改变真实 pack 的白名单语义。 |

补充旧结论复核：

- **`GenerateOptions` 没有 `outputSchema`：确认。** 字段全集仍是 `types.ts:564-606`。DSH 的结构化子 agent 仍通过 `structured_output` 工具与 prompt 指令完成：`dsh-subagent/src/structured.ts:19-30,76-110`，并由 `exec.concludeTurn()` 收尾。它不是 provider 私有的 response_format 输入。我们的动态工具路由必须承接这个工具；DSH 不再发起下一次 stream 时也要清理 codex pending turn。
- **`forAdapter`：确认语义未变。** `index.ts:1021-1036` 比较的是 `this.adapters.get(source.provider)?.adapter === adapter`，即**当前 owner**，不是 replayState 的生产者实例。跨 adapter 会剥掉；同 adapter 的 codex-cli/chat 会保留。`message.ts:15-17` 的注释也是 current ownership。replayState 仍需自带 generation/version，不应依赖 DSH 识别旧游标。
- **retry 无 attempt id：确认。** `GenerateOptions` 没有该字段；`assistant-stream.ts:25,38-47` 的 `LlmAttemptId` 只存在于 loop 的 assistant frame。loop 仍在同一步内重试（`agent.ts:431-545`），adapter 仍需自己的 attempt/重入状态机。

## 二、我发现的破坏性变更或遗漏

### 1. 视觉接口至少有一项 breaking change，M4 必须按 0.3 签名

**已验证。** `ImageRequestTarget` 的旧 `maxBytes` 已变成 `maxImageBytes/imageTargetBytes`（`index.ts:222-232`）。另有两个当前接口事实，实施时也必须按 0.3 而不是凭旧 skeleton：

1. `LlmImageRequestPricing` 当前是带 `priceImages(images): readonly LlmImageRequestPrice[]` 的对象（`types.ts:213-226`）；
2. `LlmImageRequestPrice` 当前由 provider 给 `visualTokens + text`，调用方另估文本（`types.ts:198-205`），不应直接沿用旧视觉 token 记账假设。

这里能直接证明的字段级 breaking change 是 target 字段名；其余当前形状同样列入适配清单。若 v1.0 不做视觉可后置，但 engines 声明中必须把“已验证 0.3.0-rc.1”写清楚。

### 2. 默认 retry 集合扩大，状态机风险增加

**已验证。** `dsh-llm/src/retry-policy.ts:15-26` 的默认重试码新增 **`INVALID_TOOL_ARGUMENTS`**，而 `error.ts:50` 也把它列为 retryChoice。默认 `maxRetries=5` 未变。

影响不是“retry 更智能”，而是我们的 adapter 一旦把 codex 参数错误映射成这个码，DSH 会自动重入同一个 step。由于 options 仍无 attempt id，原报告中的重复 user 输入、旧 thread 污染和重复工具副作用风险更大。实现 attempt 去重前，`providerRetryPolicy()` 应显式关闭自动重试；至少不要无意识地使用扩大后的默认集合。

### 3. Models 的 `adapterNs` 改变了编辑器和 slot 的真实分派

**已验证。** 新增逻辑是：

- `adapterNsOf()` 在 schema 与 pi-ai provider profile 完全一致时，把独立 settings row 也归类为 pi-ai（`store.ts:46-54`）。
- `ProviderEditor` 用 `adapterNs` 选择 family、slot key 和 discovery namespace（`ProviderEditor.tsx:247-256,325-333`）。
- `settings.models.provider-card` 也按 `row.adapterNs` 派发（`ModelsSection.tsx:505-510,616-620,709-715`）。

我们的 `routes + codexBin + cwd + ...` schema 与 pi-ai profile 不同，所以仍是 unknown：row 可见，Edit 可开，只有 `advancedHint`，Apply 禁用（`ProviderEditor.tsx:705-718`）。模仿 pi-ai schema 获取原生 editor 不是好的捷径：字段语义不合，还会把 discovery 也引到 pi-ai namespace。

### 4. 简报漏掉的实现事实：`schema.setPath` 只改本地草稿，真正写回是 `remote.settings.mutate`

**已验证。** `schema.setPath/deletePath` 只修改卡片 draft（`ProviderEditor.tsx:263-272`）。真正写回是：

```text
pathOps(settingsPath, committedOriginal, next)
  → operations.writeSettings(ns, ops, expectedRevision)
  → ctx.remote.settings.mutate(ns, ops, expectedRevision)
```

证据：`ProviderEditor.tsx:334-395`、`operations.ts:76-98`。Host `settings.mutate` 支持 set/unset 与 revision fencing，本次 `cordis_inspect Service.listService(settings)` 也已确认。

所以 companion 表单的 owner props 虽只有 `provider/configured/keyConfigured`，仍可以自己做完整提交流程：从 `provider.settingsNs/settingsPath` 定位，读取 namespace/value/revision，构造 set/unset ops，再调用 `remote.settings.mutate`。`ConfigEditor.edit()` 也仍是完整 next 写入（`dsh-config-editor/src/index.ts:215-252`）。

成本评估：**可行，约 150–300 LOC 的专用表单与校验，不是零成本。** 需要自行维护 draft、revision、冲突、错误显示和 Config schema 验证；不需要修改 DSH 的 `layoutOf`。若只做 `codexBin/cwd/数值项`，可用逐字段 set/unset，避免整棵 config 重写。

### 5. Agent loop 内部结构变了，但 adapter 必需契约未变

**已验证。** `PreparedStep` 从旧 `toolSet` 变为 `toolStep`（`agent.ts:64-74,286-312`），system prompt 更新改为 `assembly.systemUpdates(!firstAttempt)`（`:439-444`）。`tools.execute` 接收 `decision.toolStep`（`:568-579`）。

这会影响照抄 loop 内部实现的代码，不影响我们只在 `LlmAdapter.stream(options)` 边界工作的基本判断。sessionId 注入和 retry 重入仍然存在，不应把内部重构误读成 attempt id 已提供。

### 6. `dsh-llm-mock` 不是本机可验证的先例

**已验证。** `references/packages.md:285` 有 keyless mock route 条目，但本机 `node_modules/@deepseek-ai/dsh-llm-mock/package.json` 与 `src/index.ts` 均不存在。它可以帮助理解官方非 HTTP adapter 形态，却不应作为本机已验证事实来源；本次不据此改变结论。

### 7. 官方升级指南确实缺失，差异清单有边界

**已验证。** 读取 `dsh/docs/upgrade-guide/README.md` 返回 not found。故本评审是“0.3.0-rc.1 安装源码 + Runtime/Slot 实检”的增量复核，不是完整的 0.2.2→0.3.0 官方破坏面清单。未覆盖到的内部重构不据此断言不存在。

## 三、§1.2 新增接口的真实可用性评估

### 1. `engines.dsh`：应该声明，但只约束 DSH，不管 codex experimental 协议

**结论：正确且必要，但不应替代 codex 版本锁。**

- 有 `engines.dsh` 时，只有它参与判断，DSH peer deps 被忽略（`dsh-app-boot/src/plugin-compatibility.ts:55-80`）。
- 空或非法 range 均判定为不兼容；`workspace:` 的 engines.dsh 也不被接受。没有任何声明则任意版本可加载。
- 安装/启用时失败码是 **`incompatible-version`**，返回 `runtimeVersion` 与未满足 `requirements`（`plugin-compatibility.ts:87-116`；`dsh-plugin-manager/src/index.ts:1123-1126,1163-1167`）。启动时表现为 bundle 被 skip 或 plugin row 被 disable，而不是自动降级成 chat。

对本项目的建议：

```json
{ "engines": { "dsh": "0.3.0-rc.1" } }
```

首版先锁定已验证版本最稳。若要支持后续 0.3.x，可用 `^0.3.0-rc.1`；`^0.3.0` 会漏掉当前 rc（`references/dsh-version.md:5-11`）。同时另设 **codex CLI 0.177.3 精确版本 + schema/behavior 冒烟**，因为 engines.dsh 对 dynamicTools/code-mode 的漂移完全没有覆盖。不要为绕过检查申请 version exemption。

### 2. `ctx.cliAccounts`：与 LLM provider 没有强制冲突，但不适合接管我们的进程/串行化

**没有契约强制要求。** `LlmAdapter` 与 `cliAccounts` 是独立接口，注册 provider 不要求同时注册 Connector。`nativeAuth` 的 env/oauth 目录元数据与 Connector 账号展示是两套面，不因为同一插件并存而冲突；但 `packageName` 在账号注册表里要唯一。

它的真实承载是：每次 `<name>:cli` 注册会加入**必需的模型运行时上下文**，给模型 CLI 绝对路径；同时把账号操作串行执行，并在 `connectorAccounts` 已加载时展示账号（`dsh-cli-account/src/index.ts:64-118`、`context.ts:52-78`）。`packageName` 是 Plugins 页账号 key，`name` 重复会报错。

对本项目的副作用是明确的：模型可能被引导直接运行 codex CLI，绕过 DSH 的工具与配额控制，甚至递归调用模型。`control.run` 的默认 30s 命令超时、1 MiB stdout 和账号级“一次一个操作”也不匹配长驻 app-server 与 per-thread RPC mutex（`README.md:113-119`）。

**建议：**

- v1.0 不采用 `cliAccounts` 管理推理进程。app-server 生命周期、thread 串行化和 pending 状态仍由 adapter 自己负责。
- 若只需 Plugins 页账号状态，优先考虑直接 `connectorAccounts`，避免把 CLI 路径注入模型上下文。
- 若将来需要复用其健康检查，可用它跑 `codex --version`/doctor 等短命令，但不要让模型被迫看到这条路径，也不要把它当全局锁。

### 3. `settings.models.provider-card`：可提交，值得做，但不是现成编辑器

**已验证。** live Slot 检查确认 keyed slot 存在且当前无 occupant；owner props 只有 `provider/configured/keyConfigured`，没有 write callback。但它仍给出 settingsNs/settingsPath，所以自建写回是成立的。

实现选择：

1. 注册 keyed slot，key 用我们自己的 adapter namespace；
2. 用 `configForms.describe()` 或等价 settings mirror 读 schema/value/revision；
3. 在本地维护 draft，使用 `schema.setPath` 只改本地对象；
4. 提交时生成逐字段 set/unset ops，调用 `remote.settings.mutate(ns, ops, expectedRevision)`；
5. 处理 `settings/conflict`、schema 校验和成功后的 refresh。

成本是“一个专用 provider 表单”，并非“不可写”。对 codexBin、cwd、TTL、maxThreads 等少数字段，这个成本合理。若要完整 routes/model/retryPolicy 编辑器，工作量明显上升，且不应伪装成 pi-ai 原生卡片。

### 4. HMR 改善：开发期直接受益，发布规则不变

`host-plugin.md:77` 明确：本地安装链接的文件变化后，对行调用 `set_plugin(enabled:true)` 可触发 recomposition，无需重启；重复 `install_bundle` 则返回 `already-installed` 且不重载。应纳入开发验收脚本。它并未改变 `files` 必须含 `lib/` 的 pack 要求，也不证明浏览器里 slot 内容已更新，仍要实际探测 capability/slot。

## 四、对本项目的净影响（不变 / 要改 / 建议采纳）

### 不变

1. **usage 必须减 cached**，否则仍会双算并触发 exactTotal 校验失败。
2. **聊天仍选持久 thread + `turn/start`**；0.3.0 没有解决“每请求 ephemeral + 只发增量”的矛盾。
3. **`settingsPath = ['routes', provider]`**，错误路径会让 configured row 消失。
4. **同 id override 必须完整 restate config**；局部 `routes.codex-cli` 示例仍会误删其它 route 和全局字段。
5. **`files` 必须含 `lib/`**，本地 link 与真实 pack 仍两种语义。
6. **DSH 结构化输出走 `structured_output` 工具**，不是 outputSchema 参数；pending 清理仍由我们负责。
7. **replayState 按当前 owner 过滤**，不是按生产者识别；必须自验 generation/version。
8. **loop 必有 sessionId、全局可选、retry 无 attempt id**，这些状态机前提都没变。

### 要改

1. **视觉 M4 按新签名重写**：`priceImages()`、`maxImageBytes/imageTargetBytes`，并重新理解 provider/caller 的文本计价分工。
2. **重试策略显式收敛**：在 attempt 去重完成前关闭自动重试，特别覆盖新增的 `INVALID_TOOL_ARGUMENTS`，不要继承扩大后的默认集合。
3. **Models 按 `adapterNs` 实现**：当前 routes schema 仍是 unknown + Apply disabled；自建表单走 `remote.settings.mutate`，不要只盯着 namespace.ns。
4. **声明 `engines.dsh`**：首版锁 0.3.0-rc.1，另设 codex 0.177.3 协议检查；不应拿 DSH 版本号代替 codex 协议版本。
5. **profile 配置文档改为“完整 config 或 configEditor 合并后写入”**，同时区分 settings.mutate 的逐字段编辑与 patch 的整棵替换。

### 建议采纳

- **v1.0**：锁定 `engines.dsh: 0.3.0-rc.1`；开发流程使用新的 `set_plugin(enabled:true)` 重载；关闭自动重试；聊天维持持久 thread。
- **v1.1**：用 `settings.models.provider-card` 做专用可提交表单，先从 codexBin/cwd/TTL/maxThreads 开始；可选地用 `connectorAccounts` 展示账号，而不是默认引入 `cliAccounts` 的模型上下文。
- **可选简化**：模型选择校验可复用新的 `ctx.llm.isModelInCatalog()`（`dsh-llm/src/index.ts:733-744`），但它不代替我们的 catalog 实现。
- **不采纳**：用 `cliAccounts` 管理长驻推理进程、用 `dsh-llm-mock` 当本机证据、把 `engines.dsh` 当 experimental codex 协议保险。

## 五、结论

**旧 P0 在 0.3.0-rc.1 上基本全部仍成立，真正需要重写的是适配清单而不是翻案：视觉接口已变、默认 retry 已扩大、Models 已引入 adapterNs。** `engines.dsh`、provider-card 和 HMR 改善值得采用；`cliAccounts` 更适合短健康检查与账号展示，不适合承接我们的长驻进程和串行化。官方升级指南缺失，因此本次结论明确限定为“当前安装源码与 Runtime/Slot 实检”，不冒充完整版本差分。
