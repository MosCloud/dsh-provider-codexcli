# 0.3.0 增量评审 · rev-minimax

> 视角：工程可行性 / 运维 / 新接口可用性。
> codex CLI 仍是 `0.177.3`，所以我 R1/R2 的全部 codex 侧实测（code-mode、exec 30s 让出、28.1k/新 thread、缓存 12min 99.9%、配额溢出、credits 池）**继续有效**。
> 本轮全部为只读源码探查 + 一次 `npm pack`（拉 `dsh-llm-mock` 源码到 `/tmp`，未安装）。零模型调用、零配额消耗。

---

## 一、对 §1.1「未变」的复核

### 1.1 逐条确认（12/13 确认，1 条需修正，1 条漏项）

| 契约 | 裁决 | 证据（0.3.0-rc.1 实测） |
|---|---|---|
| `StreamChunk` 7 变体 | ✅ 确认 | `dsh-llm/src/types.ts:497-504` |
| `TokenUsage` DISJOINT | ✅ 确认 | `dsh-llm/src/types.ts:177-178`「Counts are DISJOINT: `inputTokens` is uncached input only」 |
| `LlmAdapter` 抽象方法 | ✅ 确认 | `dsh-llm/src/index.ts`：`abstract stream(options): AsyncIterable<StreamChunk>` + 6 个可选方法全在 |
| `registerAdapter` / `registerConfigurableProviders` | ✅ 确认 | 同上 |
| `LlmCallConfig` 四轴 | ✅ 确认 | `dsh-llm/src/call-config.ts:15-33`：`LlmCallControls` = `reasoningEffort`/`temperature`/`maxTokens`/`stop`；`TODO(call-config-shape)` 仍在 `:22` |
| `sessionId` 无条件注入 | ✅ 确认 | `dsh-agent-loop/src/agent.ts:722` |
| usage 校验 `knownPrompt`/`exactPrompt` | ✅ 确认，**行号差 1** | 实际在 `dsh-token-meter/src/turn-usage.ts:93-112`（简报写 92-110） |
| `mcp__` 命名 | ✅ 确认，**且面积比简报说的小** | `dsh-mcp-client/src/tools.ts:156`。见下 |
| `deferLoading` 过滤 | ✅ 确认 | `dsh-llm-pi-ai/src/context.ts:105` |
| patch 整棵替换 | ✅ 确认 | `cordis-plugin-include/src/patch.ts:168` `target[key] = value` |
| pi-ai 协议枚举封闭 | ✅ 确认 | `dsh-llm-pi-ai/src/catalog.ts:390` |
| `ProviderEditor` 只有两个 family | ✅ 确认 | `ProviderEditor.tsx:56-57` `type EditorLayout = 'deepseek' \| 'pi-ai' \| 'unknown'` |

### 1.2 反驳：§1.3「本机安装没有 `docs/upgrade-guide/` 目录」是错的

**已验证。** 目录在 `node_modules/@deepseek-ai/dsh/docs/upgrade-guide/`，有 **20 个版本段**。从 0.2.2-rc.5 到 0.3.0-rc.1 之间有 **6 个段、80+ 条目**：

```
v0.2.2-rc.5 (13 条)  v0.2.3-alpha.1 (31)  v0.2.3-alpha.2 (28)
v0.2.3-alpha.3 (22)  v0.2.3-alpha.4 (21)  v0.3.0-alpha.1 (1)
```

语义（`upgrade-guide/README.md`）：「A `v<T>` section lists what to change when upgrading from release vT to the release after it; **vT is the release being left, not the target**」。

> 这是本轮最重要的可用资源，基线漏掉了它。下面第二节的全部发现都来自它。

### 1.3 反驳：§1.1 漏了一条与本设计直接相关的破坏性变更

**`dsh-llm-retry` 的默认可重试码从 5 个变成 6 个，新增 `INVALID_TOOL_ARGUMENTS`。**

```ts
// dsh-llm/src/retry-policy.ts:19-26  (0.3.0-rc.1)
const DEFAULT_RETRYABLE_CODES = Object.freeze([
  EMPTY_RESPONSE_CODE,
  'INVALID_TOOL_ARGUMENTS',   // ← 新增
  'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT',
])
```

升级指南明写（`v0.2.3-alpha.2/invalid-tool-arguments-code/guide.md:14`）：「The default normal retry policy now lists `INVALID_TOOL_ARGUMENTS` in `retryableCodes`, so **the request is sent again instead of ending the turn**」。

并且它**同时**进了 session 手动续跑白名单：

```ts
// dsh-api-session-controller/src/continuation.ts:9-11
const CONTINUABLE_FAILURES = new Set([
  'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'STREAM_CLOSED', 'INVALID_TOOL_ARGUMENTS',
])
```

**为什么这对本项目是 P0 级**：GLM 的 P2-1(b) 指出 code-mode 下模型可能给嵌套工具传字符串（`DynamicToolCallParams.arguments` 是 `JsonValue`，exec 说明写「take either a string or an object」）。pi-ai 和 DeepSeek 路由把「完成的 tool arguments 不是 JSON 对象」分类为 `INVALID_TOOL_ARGUMENTS`（`dsh-llm-deepseek/src/translate.ts:103`、`dsh-llm-pi-ai/src/stream.ts:325`）——**这是 DSH 的既定分类惯例**。如果我们的 adapter 照做：

> 一次 code-mode 字符串参数 ⇒ `INVALID_TOOL_ARGUMENTS` ⇒ **DSH 默认重试 5 次** ⇒ 每次一个新 turn + 28k ⇒ 而重试路径正是我 R1 P0-4 证明会**静默污染 codex thread** 的那条。

### 1.4 修正：GLM 的 P0-2 面积比他说的小

**已验证。** `dsh-mcp-client/src/tools.ts:122-160` 的 `publicToolName` 已经做了净化：

```ts
const MAX_PUBLIC_NAME_LENGTH = 64
const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/g
```

- `INVALID_NAME_CHARS` **正好等于 codex 的 `^[a-zA-Z0-9_-]+$` 字符集** ⇒ GLM 列的「含 `.`、`:`、空格或非 ASCII 的名字被拒」在 DSH 侧**已经不可能发生**
- `MAX_PUBLIC_NAME_LENGTH = 64` **远低于 codex 的 128** ⇒ 长度问题**不存在**

⇒ MCP 工具名真正剩下的只有**两件事**：`mcp__` 前缀被 codex 保留（需要重命名），以及与 codex 内置 `tools` 命名空间成员撞名（见 2.2）。

---

## 二、我发现的破坏性变更或遗漏

按对本项目的影响排序。

### 2.1 【P0】`INVALID_TOOL_ARGUMENTS` 进默认重试集 —— 见 1.3

### 2.2 【P0】`apply_patch` 从「默认关」变成「默认开」

**已验证。**

```ts
// dsh-tool-fs/src/index.ts:55,71
edit: z.boolean().default(true),
applyPatch: z.boolean(),                      // 无 default
return { ...config, applyPatch: config.applyPatch ?? config.edit }
```

`dsh-base/cordis.patch.yml:315-316` 的 `tool-fs` 行**没有 config**，所以全部走默认 ⇒ `edit: true` ⇒ `applyPatch: true`。

升级指南（`v0.2.3-alpha.2/apply-patch-default-on/guide.md`）：「In 0.2.3-alpha.2, `tool-fs.applyPatch` defaulted to `false`... so **no default composition offered `apply_patch`**. An unset `applyPatch` now takes the resolved `edit` value... **the model sees `apply_patch` and its guidance beside `edit`**, as a JSON tool under native execution and **as a `run_code` binding under PTC**」。

> 我 R2 说「`dsh-tool-fs` 正好有一个 `apply_patch`」——在 0.3.0 这是**默认配置**，不是巧合。实测本机 DSH 0.3.0-rc.1 的工具列表里确实有 `apply_patch`。
>
> 而且 PTC 下它是 **`run_code` binding** —— 与 codex code-mode 的 `tools.apply_patch(...)` 是**同一种命名空间形状**。撞名后果不变：codex 不拒绝（我 R2 实测 `exec`/`wait_agent`/`web_search` 全 OK），谁赢未验证，若 codex 的赢则 DSH 的 `apply_patch` 静默不可达、模型改用原生补丁，在 `sandbox: read-only` 下失败或在别的沙箱下**绕过 DSH 审批层**。

### 2.3 【P1】`exec-host` 重命名

`v0.2.3-alpha.4/exec-host-rename`：工具执行环境相关的包、Cordis 服务、持久化 `workspace-root/change` 字段、默认远程 SSH 守护进程路径改名为 execution host（`exec-host`）与 `daemon`。

`dsh-cli-account/src/context.ts:6` 就 `import type {} from '@deepseek-ai/dsh-tool-exec-host'` —— 这条变更直接落在我们可能要碰的包上（虽然结论是不用它，见 3.1）。

### 2.4 【P1】`working-directory` 不再注入 "Current working directory"

`v0.2.3-alpha.4/working-directory-context-plugin`：`@deepseek-ai/dsh-working-directory` 不再向模型请求加入 "Current working directory" 一行，也不再在每次请求前检查目录；改由新的 `@deepseek-ai/dsh-working-directory-context` 插件完成。

影响：我们设计 §15 的 `cwd: null = 用 DSH 会话工作目录` 依赖 `ctx.workingDirectory`。契约仍在（`context.ts:75` 还在用 `ctx.get('workingDirectory')?.host(agent.session)`），但"工作目录会进 prompt"这个假设变了。

### 2.5 【P1】Client 包变成 `immediately` 动态插件

`v0.2.3-alpha.2/client-packages-dynamic-plugins`：`ui-slots` / `ui-primitives` / `ui-dockkit` 变成 `immediately: true` 动态插件包。

- **推荐 specifier 是 `<package>/client`**（值、类型、`declare module` 增强都算）
- **Node 里包根是空 Host entry**，`__$dsh_client_module_manifest` 导出**已不存在**
- **「the Web client has these packages only when its composition lists their rows」** ⇒ 自定义 `cordis.yml` 必须显式加 `ui-slots` / `ui-primitives` / `ui-dockkit` 三行

⇒ 任何 companion Client 插件（见 3.2）都受这条约束。

### 2.6 【P2】其余相关变更

| 变更 | 与本项目的关系 |
|---|---|
| `v0.2.3-alpha.2/tool-registry-roots` | `dsh-tool-executor-native/-ptc` → `dsh-tool-registry-native/-ptc`，插件名与 Loader row 都变。我们不直接依赖，但用户 profile patch 引用旧 id 会**静默失效** |
| `v0.2.3-alpha.3/tool-call-parent` | `ToolExecution.parent` 从 token 变成 `{token, environment}`。我们不实现 tool executor，无影响 |
| `v0.2.3-alpha.3/models-remote` | 客户端必须走 `models` Remote namespace 读模型目录与登录默认。companion 插件若要读目录会碰到 |
| `v0.2.3-alpha.2/slot-class-name-props` | **不能跨包传 `className`**（包样式隔离）。companion 表单的 CSS 必须自洽 |
| `v0.2.3-alpha.2/hoc-slot-children-outlet` | renderer 在 `hoc` 层渲染 `children` 处插入 `[data-slot-children="key"]`（`display: contents`）。影响 companion 的 DOM 选择器 |
| `v0.2.3-alpha.2/general-settings-group-slots` | 内置 General Settings 行改用 group item slots；用旧 slot + 内置行 ID 做替换的第三方注册**不再遮蔽该行** |
| `v0.2.3-alpha.4/agent-creation-registry` + `declarative-agent-config` | `dsh-agent-loop` 不再暴露工厂创建方法、不再接受 `config.agents`。我们不用，但 loop 表面变了 |
| `v0.2.3-alpha.4/unrecorded-session-preset` | 无预设记录的 Session 在 Web/Desktop 首个 turn 会记录预设，headless 一次性 runner 拒绝接管 |
| `v0.3.0-alpha.1/client-ui-rewind-removed` | `ctx.rewind` 与 `rewind` Remote 移除。无关 |

---

## 三、§1.2 新增接口的真实可用性评估

### 3.1 `ctx.cliAccounts` —— **确认不能用于推理传输（你的判断对，但理由要硬得多）**

**已验证。注册签名与方法清单：**

```ts
// dsh-cli-account/src/index.ts:42-66
export default class CliAccounts extends Service {
  static inject = ['subprocess', 'systemPrompt']
  static Config = z.object({ commandTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(30_000) })
  register<Account, Kind, Phase, Command, Key>(
    registration: CliAccountRegistration<Account, Kind, Phase, Command, Key>,
  ): CliAccountHandle<Account, Kind, Phase, Command>
}
```

| 层 | 方法 |
|---|---|
| `CliAccounts`（Service） | `register()` —— **唯一方法** |
| `CliAccountHandle`（插件拿到的） | `snapshot()` / `publish(account)` / `refresh()` / `dispose()` —— **没有 `start()`** |
| `CliAccountRuntime`（内部，`runtime.ts`） | `start(kind)` / `refresh()` / `cancel(id)` / `observe(listener)` / `publish` / `snapshot` / `dispose` |
| `CliOperationControl`（只在 `perform` 里，`types.ts:48-79`） | `stage(phase)` / `offer(url)` / `run(command, args, signal, options)` / `publish(account)` |
| `CliPathContext`（`context.ts:10-19`） | `{ product, program, executable, scripts? }` |
| `CliAccountPreparation`（可选） | `phase` / `unprepared` / `ready()` / `run(signal)` |

**为什么跑不了 `codex app-server --listen stdio://`（5 条硬阻断，全部来自 `executor.ts:213-247`）：**

| # | 代码 | 后果 |
|---|---|---|
| 1 | `stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }`（`:218`） | **stdin 被忽略**。app-server 是 stdio 双向 NDJSON，物理上不可能 |
| 2 | `MAX_OUTPUT_BYTES = 1_048_576`（`:9`）+ `if (out.overflowed) throw`（`:236`） | stdout 超 1 MiB 直接抛错。一次 `model/list` 就 ~200 KB |
| 3 | `commandTimeoutMs` 默认 30,000（`index.ts:46`）；`awaitsUser` 才 600,000 | 一个 turn 轻松超过；**长驻进程永远不可能** |
| 4 | `handle.terminate()` 在 `finally`（`:240`） | 每条命令跑完就终止，**没有长驻进程** |
| 5 | `cwd: homedir()`（`:217`） | 永远是 home，不是 DSH 工作区 |

**三项职责逐条裁决：**

| 职责 | 裁决 | 理由 |
|---|---|---|
| codex 绝对路径解析 | ❌ **不能** | `cli.executable` 由插件提供。`registerCliPathContext`（`context.ts:64-78`）只把绝对路径**写进 system prompt 文本**，不做任何解析。我 R1 P3-2 提的「本机有两份 codex」它解决不了 |
| 「一次只跑一个账号操作」串行化 | ❌ **不能替代并发控制** | `runtime.ts:104` 的互斥是**每注册（每插件）**的，不是全局的；且只串行化**通过 Service 启动的操作**。`CliAccountHandle` **不暴露 `start()`**，插件无法以编程方式启动任意 kind（`refresh()` 只能启动 `registration.check`）。我们的推理不是「账号操作」 |
| Plugins 页账号/配额展示 | ⚠️ **可以，但三条限制** | 见下 |

**展示的三条限制：**
1. `ConnectorAccountDisplay`（`dsh-client-ui-connector-account/src/types.ts`）只有 `phase`（5 个固定值）/ `status` / `badge` / `buttons` / `detail` / `notes[{text,button}]` / `failure` —— **没有进度条、没有百分比控件**。配额只能渲染成文本。
2. 它在 **Plugins 页**（`index.ts:111-116` 经 `caller.inject(['connectorAccounts'], ...)` 注册，key = `packageName`），不是 Models 页。
3. `handle.publish(account)` 可以在 adapter 的 `account/rateLimits/updated` 处理器里推配额更新 —— **这一条确实有用且便宜**。

**而且有一个反效果（这是不采纳的决定性理由）：**

```ts
// dsh-cli-account/src/context.ts:66-70
return ctx.systemPrompt.context({
  name, order: ctx.systemPrompt.getContextOrder('PLUGIN_CLIS'), required: true, interpolate: false, text: ...
})
```

`required: true` 在 `dsh-system-prompt/src/index.ts:668-676, 798, 816` 意味着**即使可选 context 被抑制也一定注入**。注册 codex 账号会让**每一个 DSH 会话**（包括用 DeepSeek 的）system prompt 多一段 `Codex CLI: run \`codex\` by its absolute path "..."`。**纯污染，且按请求计费。**

**零采用先例**：`grep -rln cliAccounts` 只命中 3 个文件（包自身 2 个 + `api-catalog.ts`）。本机**没有任何一方插件注册 CLI 账号**。

> **净结论：不采纳。** 三项职责 0 项能承接，1 项部分可用但位置不对，还附带 system prompt 污染。

### 3.2 `settings.models.provider-card` —— **能解掉只读限制，但成本比预期高，且本机零 registrant**

**已验证。槽位契约**（`dsh-client-ui-settings-models/src/client/slot-contract.ts:35`）：

```ts
'settings.models.provider-card': { kind: 'keyed'; scope: 'root'; owner: ProviderCardExtrasOwnerProps }
// 无 keyProps
```

owner props 只有 `{ provider: ProviderDirectoryEntry, configured: boolean, keyConfigured: boolean }`（`:47-54`）—— **确实没有写回回调，你的判断对**。

**好消息：key 我们能控制。** 槽位按 `ProviderRow.adapterNs` 派发，而「That is the row's settings namespace (`ProviderDirectoryEntry.settingsNs`)」（`:11-14`）—— `settingsNs` 正是我们在 `registerConfigurableProviders({settingsNs, settingsPath})` 里声明的。

**写回路径找到了（这是关键）：**

```ts
// dsh-client-ui-settings-models/src/client/operations.ts:88
writeSettings: async (ns, ops, expectedRevision) => {
  const response = await ctx.remote.settings.mutate(ns, ops, expectedRevision)
  if (response.ok) return { kind: 'written', view: response.value }
  const { code, message } = response.error
  return code === 'settings/conflict' ? { kind: 'conflict', message } : { kind: 'refused', message }
}
```

schema 操作来自 `SettingsSchemaService`（`dsh-client-ui-settings/src/client/schema.ts`），暴露 `rehydrate / validate / nodeAtPath / getPath / hasPath / setPath / deletePath`（`schema-operations.ts:8`）。

**但 `ModelsOperations` 是页面插件在 apply body 里造的回调、注入给 card，不是槽位的 owner props。** companion 必须自己：

1. `inject = ['remote', 'remote.settings']`（`dsh-client-ui-settings/src/client/index.ts:32`）
2. 调 `ctx.remote.settings.mutate(ns, ops, expectedRevision)`，自己处理 `settings/conflict`（stale revision 乐观锁）
3. 自己拿 revision 与 schema（需要一次 read）
4. 用 `<package>/client` specifier（2.5）
5. 自定义 composition 要补 `ui-slots` / `ui-primitives` / `ui-dockkit` 三行
6. **不能传 `className`**（2.6，跨包样式隔离）

**本机零 registrant**：`grep -rln "settings.models.provider-card"` 只命中 declarer（`slot-contract.ts`）、consumer（`ModelsSection.tsx`、`index.ts`）和 catalog。**没有可抄的例子。**

**成本估计**：Client 插件 300–500 行（表单 + revision 乐观锁 + conflict 处理 + schema 校验）+ locale（`dsh-llm-mock` 带了 8 个 locale 文件作参照）+ specifier 迁移 + composition 三行。**约 1.5–2 天**，纯 UI 活，与 adapter 逻辑完全解耦。

> **建议 v1.0 不做。** 配置项只有 8 个（`codexBin`/`cwd`/`models`/`reasoningLabels`/`modelCacheTtlMinutes`/`holdSettleMs`/`idleRecycleMinutes`/`maxThreads`），用户可以直接改 profile 的 `cordis.patch.yml`（DESIGN §15 已说明用户层覆盖生效）。v1.1 再做 companion。

### 3.3 `dsh-llm-mock` —— **拿到源码了，价值有限**

**已验证。** `npm pack @deepseek-ai/dsh-llm-mock@0.3.0-rc.1` 成功（18 文件），`src/index.ts` **56 行**，与 `0.2.3-alpha.3` **逐字节相同**。

官方非 HTTP adapter 先例的完整形状：

```ts
export const name = 'llm-mock'
export const inject = ['llm']
export const Config = z.object({ reply: z.string().min(1).default('This is a mock model reply.') })

class MockAdapter extends LlmAdapter {
  override providerInfo(provider) { return { id: provider, name: 'Mock' } }
  override listModels(provider) { return Promise.resolve([{ provider, id: 'mock', name: 'Mock model', inputModalities: ['text'] }]) }
  override async * stream(options) {
    options.signal?.throwIfAborted()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: this.reply }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: this.reply } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
export function apply(ctx, config) { ctx.llm.registerAdapter(['mock'], new MockAdapter(config.reply)) }
```

**能证明的**：非 HTTP `LlmAdapter` 是官方支持的扩展点；最小形状是 `name`/`inject`/`Config`/`apply`/`extends LlmAdapter`；`stream` 里 `options.signal?.throwIfAborted()` 是惯例。

**不能给的**：无 tool-call、无 usage、无 `replayState`、无 `prepareCall`、无 `registerConfigurableProviders`、无错误路径、无并发。**56 行 vs 我们 ~1500 行。当骨架参考的价值接近零。**

**两条有价值的细节：**

1. **它没有调 `registerConfigurableProviders`** ⇒ 路由不出现在 Models 设置页。这是「可配置 provider 注册是可选的」的官方证据，也说明我们**必须**调它才能有设置页。
2. **它的 `package.json` 声明了精确版本 peer，且没有 `engines`**：
   ```json
   "peerDependencies": { "@deepseek-ai/dsh-llm": "0.3.0-rc.1", "@deepseek-ai/cordis": "~4.2.0" }
   ```
   这与 **DESIGN §13.6「`package.json` 不声明任何 `@deepseek-ai/*` 依赖」直接冲突**。官方包的做法相反。需要重新验证「裸说明符由 `installRuntimeInterception` 路由、声明依赖会在 profile 里装第二份」这条前提——至少对仓库外 bundle 要实测一次。

### 3.4 `engines.dsh` —— **能挡住 DSH 侧漂移，对 codex 侧风险完全无效**

**已验证**（`docs/upgrade-guide/v0.2.1-alpha.3/plugin-engines-dsh/guide.md`，注意这**不是 0.3.0 新增**，0.2.1-alpha.3 就有了）：

| 语义 | 内容 |
|---|---|
| 优先级 | 自有 `engines.dsh` range **单独决定**兼容性，DSH peer range **被忽略**；peer 规则只在 `engines.dsh` 缺席时生效 |
| 非法值 | `workspace:` 在 `engines.dsh` 里不兼容；非对象 `engines` 或非字符串 `engines.dsh` 让 manifest **不可读 → 拒绝该包** |
| 检查点 | **安装时和 profile 启动时都查** |
| 失败表现 | `incompatible-version` 拒绝记录；`IncompatiblePlugin` 与 app-boot `PluginCompatibility` 的字段从 `peers` 改名为 `requirements`（key 是 `engines.dsh` 或 peer 包名） |

**「能否阻止在坏版本上激活」：能** —— 启动期阻断，不是运行时降级。用户看到 Plugins 页的 `incompatible-version` + `requirements: {"engines.dsh": ...}`。

**但它表达的是 DSH 版本，不是 codex CLI 版本。** 我们真正的风险是「codex CLI 升级导致 `dynamicTools` / code-mode / exec 让出行为变化」——`engines.dsh` 对此**一个字都说不出来**。

**建议声明 `"engines": { "dsh": "0.3.0-rc.1" }`（或 `>=0.3.0-rc.1 <0.4.0`）。** 理由不是防 codex，而是我们的 adapter 依赖：
- `INVALID_TOOL_ARGUMENTS` 分类（0.2.3-alpha.2 引入）
- `ToolSchema.deferLoading` 语义
- `settings.models.provider-card` 槽位（0.3.0）
- `dsh-tool-fs` 的 `applyPatch` 默认值

在 0.2.2 上跑会**静默错**。**注意：声明 `engines.dsh` 后 peer 规则失效**，所以要么用它要么用 peer，不能两头指望（这与 3.3 的 mock 包做法不同，需要我们明确选一个）。

**codex 侧的版本守卫仍然必须自己做**：启动期 `codex --version` 白名单 + `generate-json-schema --experimental` 自检 + `callId` 前缀（`exec-`）行为冒烟（GLM P3-1，我附议）。

---

## 四、对本项目的净影响

### 4.1 不变（codex 侧全部 + DSH 侧大部分）

- **codex 侧全部结论**：code-mode、exec 30s 让出、`mcp__` 保留、名字规则、`inject_items`/`revert`/`sample`、197 方法、usage 语义、配额溢出到 credits、28.1k/新 thread、缓存 12min 99.9%、5.9 点/thread、29 点/压缩
- `LlmCallConfig` 四轴 ⇒ **路由即档位**
- `TokenUsage` DISJOINT ⇒ **减缓存的修正仍然必须**
- **暂停—恢复 vs 25s 截止的裁决**（R2）
- **11–13 天排期**

### 4.2 要改（5 条）

| # | 改动 | 成本 | 理由 |
|---|---|---|---|
| 1 | **`providerRetryPolicy()` 必须显式返回 `retryableCodes`**，把 `INVALID_TOOL_ARGUMENTS` 剔除（或 `maxRetries: 0`） | 0.5 h | 2.1。否则 code-mode 字符串参数触发 5 次默认重试，撞上 R1 P0-4 |
| 2 | **名字映射层必须拒绝 `apply_patch`** + codex 内置 `tools` 命名空间全部 8 个成员（`apply_patch`/`exec_command`/`view_image`/`write_stdin`/`clock__curr_time`/`list_mcp_resources`/`list_mcp_resource_templates`/`read_mcp_resource`） | 已在 R2 计划内 | 2.2。0.3.0 默认开 |
| 3 | **补 `engines.dsh`** | 0.5 h | 3.4 |
| 4 | **重新验证 DESIGN §13.6 的「不声明 `@deepseek-ai/*` 依赖」** | 1 h 实测 | 3.3。官方 mock 包做法相反 |
| 5 | **确认 `publicToolName` 的净化已覆盖 codex 规则** ⇒ GLM P0-2 面积缩小到只剩 `mcp__` 前缀 + 内置撞名 | 0 | 1.4。已确认 |

### 4.3 建议采纳

| 版本 | 采纳 | 成本 |
|---|---|---|
| **v1.0** | `engines.dsh`（0.5h）、`providerRetryPolicy` 收窄（0.5h）、名字映射含内置冲突（R2 计划内） | **+1 h** |
| **v1.1** | `settings.models.provider-card` companion | **+1.5–2 d** |
| **不做** | `ctx.cliAccounts` 的任何用法 | 0（还省下 system prompt 污染） |

### 4.4 排期

**11–13 天不变。** v1.0 的两条新改动（`engines.dsh` + `providerRetryPolicy`）合计 1 小时，落在 R2 第 0 段「零模型自检固化（0.5 天）」里。v1.1 的 companion 另加 1.5–2 天，与 adapter 逻辑完全解耦，可以并行或延后。

---

## 五、结论

**净影响小但非零。** codex CLI 版本未变，我 R1/R2 的全部 codex 侧实测继续有效。DSH 侧有两条必须处理的变更：

1. **`INVALID_TOOL_ARGUMENTS` 进默认重试集**（同时进 session 手动续跑白名单）—— 这条会**直接放大已知的 R1 P0-4**（DSH 重试静默污染 codex thread），因为 code-mode 下模型给嵌套工具传字符串正是 GLM P2-1(b) 指出的真实形状，而 `INVALID_TOOL_ARGUMENTS` 是 DSH 的既定分类惯例。**必须在 v1.0 显式收窄 `providerRetryPolicy()`。**
2. **`apply_patch` 从默认关变成默认开** —— 把我 R2 的「DSH 恰好有一个 `apply_patch`」升级成默认配置，且 PTC 下是 `run_code` binding，与 codex code-mode 的 `tools.apply_patch` 同命名空间形状。

§1.2 的三个新接口里：**`engines.dsh` 该用**（但它只管 DSH 版本，对 codex 风险无效，codex 守卫仍要自己做）；**`provider-card` 留到 v1.1**（能解掉只读限制，写回路径是 `ctx.remote.settings.mutate(ns, ops, expectedRevision)`，但本机零 registrant、成本 1.5–2 天）；**`cliAccounts` 不该用** —— 它的 executor 在 **stdin 被忽略 / stdout 1 MiB 上限 / 30s 超时 / 跑完即 terminate / cwd 固定 home** 五个维度上都与 `codex app-server --listen stdio://` 不兼容，三项职责 0 项能承接，还附带 `required: true` 的 system prompt 污染。

**两条对基线的修正**：§1.3「没有 `docs/upgrade-guide/`」是错的（目录存在，0.2.2-rc.5→0.3.0-rc.1 之间 6 个段 80+ 条目）；§1.1 漏了 `dsh-llm-retry` 默认码变更。**一条对 GLM 的修正**：他的 P0-2 面积偏大——`publicToolName` 的 `INVALID_NAME_CHARS` 正好等于 codex 字符集、`MAX_PUBLIC_NAME_LENGTH = 64 < 128`，字符与长度问题在 DSH 侧已不存在，只剩 `mcp__` 前缀与内置撞名。

**排期不变：11–13 天。**
