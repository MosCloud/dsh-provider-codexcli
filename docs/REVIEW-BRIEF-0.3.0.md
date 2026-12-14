# 0.3.0 升级增量评审简报

> 任务：DSH 从 **0.2.2-rc.5** 升到 **0.3.0-rc.1**，判断此前评审结论是否仍然成立、
> 有没有新接口可用、需不需要重新探索适配。
> 你的价值在于**推翻**下面的基线，而不是复述它。

---

## 1. 事实基线（已由主评审人核实，请逐条质疑）

| 项 | 状态 | 证据 |
|---|---|---|
| DSH 运行版本 | `0.3.0-rc.1` | `cordis_inspect` → `Runtime.getVersion` 返回 `{"version":"0.3.0-rc.1"}` |
| codex CLI 版本 | **`0.177.3`，未变** | `codex --version` |
| 结论影响面 | **codex 侧全部结论不受影响**（code-mode、exec 30s 让出、`mcp__` 保留、名字规则、`inject_items`/`revert`/`sample`、197 方法、usage 语义、配额溢出） | 版本未变 |
| 受影响面 | **仅 DSH 侧契约与打包** | — |

### 1.1 我已核实"未变"的 DSH 契约

| 契约 | 0.3.0 状态 |
|---|---|
| `StreamChunk` | 7 个变体原样（`block-start`/`text-delta`/`reasoning-delta`/`tool-call-delta`/`block-end`/`usage`/`finish`） |
| `TokenUsage` | 注释仍在：`Counts are DISJOINT: inputTokens is uncached input only`（`dsh-llm/src/types.ts:177`） |
| `LlmAdapter` | 仍是 `abstract stream(options): AsyncIterable<StreamChunk>`；可选方法 `providerInfo`/`providerRetryPolicy`/`listModels`/`resolveModel`/`prepareCall`/`imageRequestPricing` 全在 |
| 注册 API | `registerAdapter` / `registerConfigurableProviders` 均在 |
| `LlmCallConfig` | **仍只有** `provider`/`model` + `reasoningEffort`/`temperature`/`maxTokens`/`stop` ⇒ **"没有 provider 私有扩展位"未变**，路由即档位的结论仍成立 |
| `sessionId` 注入 | `dsh-agent-loop/src/agent.ts:722` 仍无条件写 `sessionId: this.session.id` |
| usage 校验 | `dsh-token-meter/src/turn-usage.ts:92-110` 的 `knownPrompt`/`exactPrompt` 逻辑未变 ⇒ **减缓存的修正仍然必须** |
| MCP 命名 | 仍是 `mcp__<server>__<rawName>`（`dsh-mcp-client/src/tools.ts:156`） |
| `deferLoading` | pi-ai 仍 `filter(tool => !tool.deferLoading)`（`dsh-llm-pi-ai/src/context.ts:105`） |
| patch 语义 | `cordis-plugin-include/src/patch.ts:168` 仍是 `target[key] = value` ⇒ **config 整棵替换未变** |
| pi-ai 协议枚举 | 仍封闭 4 种（`openai-completions`/`openai-responses`/`anthropic-messages`/`google-generative-ai`）⇒ **非 HTTP provider 仍必须自己写 `LlmAdapter`** |
| Models 设置页 | `ProviderEditor` 的 curated 字段集仍只有 `'deepseek' \| 'pi-ai'` 两个 family，未知 namespace 只给 `advancedHint` |

### 1.2 我发现的 0.3.0 新增（待你评估真实价值）

| 新增 | 内容 | 位置 |
|---|---|---|
| `engines.dsh` | 正式版本约束：声明后**单独决定**兼容性，忽略 DSH peer deps；不带该字段也无任一 peer dep 则任意版本可加载 | `references/dsh-version.md`（新文件） |
| `ctx.cliAccounts` | Host Service，"插件注册第三方 CLI 与账号"；给模型 CLI 绝对路径、**一次只跑一个账号操作**、在 Plugins 页显示账号 | `dsh-cli-account`，默认装配在 `dsh-base/cordis.patch.yml:253` |
| `settings.models.provider-card` | keyed 槽位，**仓库外插件往 Models 页加 UI 的正式座位**，按 adapter namespace 派发 | `dsh-client-ui-settings-models/src/client/slot-contract.ts` |
| `dsh-llm-mock` | 官方包表里的 "Keyless mock model route"（非 HTTP adapter 的官方先例） | `references/packages.md:285`，**本机未安装** |
| HMR 改善 | 本地目录 link 的包在文件变化后，对行调 `set_plugin(enabled:true)` 触发重组即重载，**不需重启** | `references/host-plugin.md:77` |

### 1.3 缺失

本机安装**没有** `docs/upgrade-guide/` 目录，无法用官方升级指南做破坏面比对。
只能靠源码与文档差分。这一点请在结论里如实反映。

---

## 2. 你的任务

1. **逐条质疑 §1.1 的"未变"**：自己开文件核对。任何一条我判错，直接指出。
2. **找我没发现的破坏性变更**：0.2.2→0.3.0 之间，凡是本设计用到的表面（`dsh-llm` 导出、
   `dsh-agent-loop` 行为、`dsh-token-meter`、`dsh-mcp-client`、`dsh-tool-fs` 的 `apply_patch`、
   `dsh-llm-retry` 默认值、`dsh-client-ui-settings-models`、`dsh-agent-default-model`、
   插件打包与 locale/icon/`files` 要求、`cordis.patch.yml` 方言）。
3. **评估 §1.2 新增接口的真实可用性**：它们能否简化或替代当前设计的一部分？
   特别是 `ctx.cliAccounts` 能否承接"codex 进程管理/串行化/账号展示"，
   `provider-card` 槽位能否做出真正可提交的表单（谁负责写回设置？）
4. **给出对本项目的净影响**：哪些结论不变、哪些要改、哪些新能力值得采纳进 v1.0/v1.1。

## 3. 规则

- 结论要落到**文件:行号**或**实测输出**。
- 标注证据强度：`已验证` / `可推断` / `未验证`。
- 不要复述基线，不要提风格建议，不要放之四海皆准的空话。
- 允许直接说"你判断错了"。
- 只读探查；不要安装 bundle、不要改 profile、不要改 DSH 安装。
  可以写脚本到 `probe/scripts/`，可以读 `~/.dsh/profiles/`。

## 4. 输出

写到 `docs/REVIEW-030-<你的名字>.md`：

```
# 0.3.0 增量评审 · <你的名字>

## 一、对 §1.1「未变」的复核（逐条：确认 / 反驳 + 证据）
## 二、我发现的破坏性变更或遗漏
## 三、§1.2 新增接口的真实可用性评估
## 四、对本项目的净影响（不变 / 要改 / 建议采纳）
## 五、结论
```

同一内容作为最终答复返回精简版。
