# 实现梳理 · dsh-provider-codexcli

> 版本：v1（讨论收敛稿）
> **⚠️ 本文件已被 `REVIEW-FINAL.md` 修订。三方评审两轮交叉后，目标、里程碑、排期、
> 风险均需按终稿执行。本文件保留作演化记录。**
> 技术细节见 [`DESIGN.md`](DESIGN.md)；实测证据见 `probe/REPORT-*.md`。
> 本文只回答四个问题：**要做什么、做成什么样、怎么做、会踩什么坑。**

---

## 0. 一句话定位

在 DeepSeek Harness 里新增一个**进程内原生 LLM provider**，底层驱动本机已登录的
`codex` CLI 子进程完成推理，从而在**不产生任何新的 OAuth 登录态**的前提下，
把 GPT 系列模型及其工具调用、思考档位接入 DSH（Fast 档位 v1 挂起，管线保留）。

不是 HTTP 代理，不是 OpenAI 协议兼容层，而是"把 codex CLI 当成一个可编程的推理后端"。

---

## 1. 实现目标

### 1.1 分层承诺

| 层 | 目标 | 达成判据 |
|---|---|---|
| **必须（P0）** | 模型出现在选择器，文本逐 token 流式返回 | 选 `gpt-6.3-astra` 问一句，回答逐字出现 |
| **必须（P0）** | DSH 的工具能被模型调用并执行 | 让模型跑一次 `bash ls`，结果进入会话日志 |
| **必须（P0）** | 零新增登录态 | 全流程结束后 `~/.codex/auth.json` 只被 CLI 自己写过 |
| **应当（P1）** | 思考档位可选 | 选择器出现 Low…Ultra 档位，切换后请求 header 随之变化 |
| **应当（P1）** | 配额可见 | 侧栏显示 5h / 周窗口余量 |
| **可选（P2）** | 视觉输入、结构化输出 | 传图能答；`outputSchema` 生效 |
| **可选（P2）** | 聊天模式（无工具） | `· 聊天` 分组，纯问答 |
| **挂起** | Fast 档位 | **v1 不暴露**，保留 `serviceTier` 管线，将来加一行配置即启用（见 §7） |
| **不追求** | 严格 OpenAI 协议兼容 | 明确不做，见 §4 |

### 1.2 明确的非目标

- **不做** `temperature` / `top_p` / `max_tokens` / `stop` 的透传——codex 协议里根本不存在这些字段。
- **不做** reasoning delta 展示——实测在 low/medium/high 下从不触发。
- **不做** 自建 OAuth，也不做 token 借用直连 HTTP。
- **不做** codex 原生工具的开关控制——请求层关不掉。

---

## 2. 系统全景

```
┌──────────────────────── DSH 进程 ────────────────────────┐
│                                                          │
│  dsh-agent-loop  ──messages/tools──►  ctx.llm            │
│                                        │                 │
│                                   LlmRuntime             │
│                                        │                 │
│                          ┌─────────────▼──────────────┐  │
│                          │  CodexCliAdapter           │  │
│                          │  extends LlmAdapter        │  │
│                          │  路由: codex-cli           │  │
│                          │        codex-cli-chat      │  │
│                          │  (fast 挂起，管线待用)      │  │
│                          └─────────────┬──────────────┘  │
│                                        │ NDJSON / stdio  │
└────────────────────────────────────────┼─────────────────┘
                                         │
                    ┌────────────────────▼─────────────────┐
                    │  codex app-server  (长驻子进程)       │
                    │  持有 thread 池 + 全部认证状态         │
                    └────────────────────┬─────────────────┘
                                         │ WSS（主）/ SSE（兜底）
                                         │ 由 CLI 自己签名、自己刷新
                    ┌────────────────────▼─────────────────┐
                    │ chatgpt.com/backend-api/codex        │
                    └──────────────────────────────────────┘
```

**关键性质**：DSH 侧不接触任何凭证、不发起任何外网推理请求。所有出网流量由
codex 进程发出，与用户直接使用 CLI 时**在构造上不可区分**。

---

## 3. 实现路径

### 3.1 里程碑总览

| # | 里程碑 | 工时 | 产出 | 价值拐点 |
|---|---|---|---|---|
| M0 | 骨架跑通 | 0.5 d | 三组路由出现在选择器，能流式对话 | ✅ 证明链路通 |
| M1 | 辅助调用可用 | 0.5 d | 方案 B 路径 + usage 映射 | |
| M2 | 工具循环暂停—恢复 | 2 d | DSH 工具可被调用，会话日志完整 | ✅ **可日常使用** |
| M3 | 历史同步与稳健性 | 1.5 d | 压缩/重试/并发不崩 | |
| M4 | 体验补齐 | 1 d | 配额、视觉、结构化输出 | |
| M5 | 打包交付 | 0.5 d | 可安装 bundle + 文档 | |

**M0–M2 约 3–4 天**是价值拐点。全部完成约 **6 天**。

### 3.2 M0 · 骨架跑通（0.5 d）

**做什么**
- bundle 脚手架：`package.json`（`dsh.bundle.patch`）、`cordis.patch.yml`、`index.js`、`locale/{en,zh}.json`、`icon.svg`
- `appserver.js`：spawn + NDJSON 编解码 + 反向请求分发 + `initialize`
  - **`clientInfo.name` 必须设为 `codex_exec`**（否则 UA 与 analytics 会暴露非 CLI 客户端）
  - `capabilities.experimentalApi: true`（不开则 `dynamicTools` 无效）
- `catalog.js`：模型目录探测 + TTL 缓存 + 三路由派生
- `adapter.js`：`providerInfo` / `listModels` / `resolveModel` / `stream`（先只做纯文本）

**验收**
- 选择器出现 `OpenAI (Codex CLI)` 与 `· 聊天` **两组**，各 10–12 个模型
- 每模型展开能看到对应思考档位
- 问"1+1"，回答逐字流出

**顺带完成**：`serviceTier` 透传管线（配置 → `thread/start.serviceTier`），
但**不注册 fast 路由**。管线是惰性的，未启用时不产生任何请求。

### 3.3 M1 · 辅助调用可用（0.5 d）

**做什么**
- `purpose` 非空 → ephemeral thread、无工具、low effort
- `thread/tokenUsage/updated` → `usage` chunk 映射
- 错误码分类（`AUTH` / `RATE_LIMIT` / `SERVER` / `TIMEOUT` / `TRANSPORT`）

**验收**
- 新建会话的标题由 codex 生成
- `usage` 数字非零且与实际相符

### 3.4 M2 · 工具循环暂停—恢复（2 d，核心）

**做什么**
- `thread/start` 注入 `dynamicTools`（DSH `ToolSchema` → codex `inputSchema`）
- `item/tool/call` 反向请求**暂不应答**，存入 pending 队列
- 并发收齐：静默窗（初始 150 ms）+ `item/completed(agentMessage)` 双判据
- 上抛 `tool-call` 块 + `finish{kind:'tool-calls'}`
- 恢复路径：下一次 `stream()` 用 DSH 的工具结果应答挂起请求，继续同一 turn
- `replayState` 沉淀 `{threadId, turnId}`
- `signal.abort` → `turn/interrupt`

**验收**
- 让模型执行 `bash ls` 并基于结果作答
- 会话日志里工具调用与结果成对完整
- 恢复后 `cachedInputTokens > 0`（证明 prompt cache 未丢）
- 并行两个工具调用能正确收齐并全部返回

### 3.5 M3 · 历史同步与稳健性（1.5 d）

**做什么**
- 历史摘要比对：命中 → 恢复；不一致 → `thread/fork` 或新建 + 灌 transcript
- thread 池 LRU（默认 8）与空闲回收（10 min）
- 启动超时 + catalog 刷新卡顿降级（不阻塞首轮）
- 进程崩溃恢复：全部会话状态作废，下次重新 spawn
- 并发多会话压测

**验收**
- DSH 压缩历史后继续对话不崩、不串台
- 连开 3 个会话互不干扰
- 杀掉 codex 进程后下一次请求能自愈

### 3.6 M4 · 体验补齐（1 d）

- 配额条（`account/rateLimits/updated` 免费推送，无需轮询）
- `localImage` 视觉输入（DSH 图片引用落盘 → `{type:'localImage', path}`）
- `outputSchema` 结构化输出
- `DETAIL.md` 插件说明页

### 3.7 M5 · 打包交付（0.5 d）

- `plugin_manager install_bundle`（绝对路径）
- **新会话**验证；中英文界面各过一遍
- 图标、`meta.title` / `meta.description` / `meta.detail`

---

## 4. 关键设计决策

| # | 决策 | 结论 | 理由 | 被否决的替代 |
|---|---|---|---|---|
| 1 | provider 形态 | **进程内原生 `LlmAdapter`** | DSH 源码里 `dsh-llm` 无任何 HTTP 假设；本机已有第三方 bundle 同样做法 | 本地 OpenAI 兼容代理（多一个守护进程 + 假 key + 丢保真度） |
| 2 | 传输层 | **`codex app-server` stdio NDJSON** | 唯一能流式吐 token 的接口；`codex exec --json` 无增量事件 | `codex exec --json`（首 token 11–22 s，进程退出 23–48 s） |
| 3 | 工具循环 | **A 暂停—恢复（主）/ B 自跑（聊天 + 辅助）** | 实测扣住应答 20 s 后 turn 仍能正常续跑；A 保住 DSH 的权限/审批/日志/计划 | 全部走 B（工具事件不进会话日志，审批被旁路） |
| 4 | 系统提示 | **`baseInstructions` 整体替换** | 实测把 codex 18.7 KB 原生 prompt 换掉，省 55% 输入 token | 靠 prompt 叠加（污染无法消除） |
| 5 | 路由 id | **`codex-cli` / `codex-cli-chat`**（`-fast` 已预留，v1 不注册） | 不可用 `openai-codex`（pi-ai 已占用 → `DUPLICATE_ADAPTER`） | 单一 `openai`（与 pi-ai 的 OAuth 版混淆） |
| 6 | 档位表达 | **独立路由**（v1 只挂 `codex-cli` + `-chat`，fast 挂起） | `priority` 对全部模型可用，做 model 变体会翻倍；路由则模型列表不变。管线保留，启用零改码 | model id 加 `-fast` 后缀（列表翻倍）；插件私有 settings 开关（不进会话头，不可回放） |
| 7 | 认证 | **完全交给 CLI 进程** | `refresh_token` 一次性轮换，插件自己刷新必然与 CLI 抢，输的一方被踢回浏览器 | 借 token 自建 HTTP 直连 |
| 8 | 思考档位 | **逐模型声明 `reasoning.efforts`**，沿用 codex 原名 | `efforts[].name` 是单值字符串无法运行时翻译；两界面同词汇心智一致 | 翻译成中文（需 Config 覆写，默认不做） |
| 9 | 历史归属 | **摘要比对 + 自动重建** | DSH 拥有会话日志，codex 拥有 thread；漂移不可避免 | 每轮新建 thread（丢 cache，慢 3–4 倍） |
| 10 | 重试 | **复用 DSH 的 `RetryPolicy`** | 不重复造轮子，行为与其它 provider 一致 | 自己写重试 |

---

## 5. 风险登记

### 5.1 分级

| 级别 | 风险 | 触发信号 | 影响 | 应对 | 残余风险 |
|---|---|---|---|---|---|
| **高** | `codex app-server` 标 `[experimental]`，协议随版本漂移 | CLI 升级后冒烟测试失败 | provider 整体失灵 | 启动期跑 `generate-json-schema` 自检 + 协议适配层隔离；**建议关掉 codex 自动更新** | 无法消除，只能早发现 |
| **高** | `dynamicTools` 是未文档化能力，连 TS 绑定都没导出 | 上述自检不覆盖，需真实轮次验证 | 工具透传失效 → 退化为纯聊天 | 以 `generate-json-schema` 为准而非 `generate-ts`；M0 就做冒烟 | 中 |
| **中** | 并行工具调用的收齐时机 | 工具调用偶发缺失，日志出现 `cancelled before receiving a response` | 该轮工具结果丢失 | 静默窗 150 ms 起调，实测放宽到 300–500 ms；`item/completed` 双判据 | 窗太宽则变慢，太窄则漏调——需实测找平衡点 |
| **中** | 历史漂移导致上下文错乱 | 模型答非所问、重复已完成的动作 | 会话失真 | 摘要比对 + 自动重建 | 重建时丢 prompt cache |
| **中** | 固定 ~9.6 k 输入 token 开销 | 配额消耗快于预期 | 5h 窗更快打满 | 复用 thread 吃 cache；辅助调用走 low effort | **消不掉**——codex 内置工具 schema 请求层关不掉 |
| **中** | 模型仍可能调用 codex 原生工具 | 日志出现 `commandExecution` item | 行为越权、结果不进 DSH | `baseInstructions` 明令禁止 + `sandbox: read-only` + 适配层过滤 | 约束是软的，不是硬机制 |
| **中** | 配额紧张（plus 计划） | `primary.usedPercent` 逼近 100 | 请求被限流 | 展示配额；高消耗操作降档 | 用户侧使用习惯 |
| **中** | 一次性 refresh token 竞争 | `auth.json` 被非 CLI 进程写过 | 被踢回浏览器重新登录 | **绝不自己刷新**；401 交给 CLI 自己恢复 | 无（只要守住这条） |
| **低** | 冷启动 catalog 刷新卡顿 | spawn 后 10–31 s 才 ready | 首个请求超时 | 启动超时 + 异步刷新 + 缓存兜底 | 低 |
| **低** | 首 token 延迟高于直连 API | 冷 8.2 s / 热 2.2 s | 体感慢 | 预热进程；文档说明 | 无法消除 |

### 5.2 三条"不可消除"的坦白

1. **9.6 k 固定开销消不掉**。那是 codex 自带工具的 schema，`tools.disabled_tools`、`tool_mode`、`features.skills` 实测全被拒。只能摊薄，不能归零。
2. **采样参数不存在**。`temperature` / `top_p` / `max_tokens` / `stop` 在 codex 协议里没有对应字段。想做确定性输出只能靠 `outputSchema` 或提示词约束。
3. **协议是实验性的**。任何一次 codex 大版本升级都可能打断它。

---

## 6. 工作量与排期

```
M0 ██                        0.5 d   ← 链路通
M1   ██                      0.5 d
M2     ████████              2.0 d   ← 可日常使用
M3             ██████        1.5 d
M4                   ████    1.0 d
M5                       ██  0.5 d
                             ─────
                             6.0 d
```

**建议节奏**：M0 完成后立刻做一次真实使用评估，再决定是否继续投 M2。
如果 M0 阶段发现流式体验或工具透传不达预期，止损成本只有半天。

---

## 7. 未决与待验

**v1 范围内**

| # | 项 | 现状 | 何时验 |
|---|---|---|---|
| 1 | 并发工具收齐静默窗的最优值 | 150 ms 是初始猜测 | **M2** |
| 2 | 每模型档位与 `model/list` 是否一致 | `model/list` 12 条 vs `debug models` 15 条，且随 catalog 刷新漂移 | **M0** |
| 3 | `model/list` 缺 `contextWindow` | 已确认 `Model` 类型无此字段，须从 `models_cache.json` / `debug models` 合成 | **M0** |
| 4 | `baseInstructions: ''` 能否清空原生 prompt | 未测 | M2 顺带 |
| 5 | 中断时的 usage 记账 | 未测 | M2 |

**随 Fast 挂起**（启用该功能前必须逐条验掉）

| # | 项 | 现状 |
|---|---|---|
| 6 | `serviceTier` 协议层接受度 | ✅ 已确认：`result.serviceTier` 回显，`"fast"` 归一化为 `"priority"`，省略即 `"default"` |
| 7 | `priority` 是否真的 2× 速度 | **无证据**——回显只证明值被接受，不证明真的切档 |
| 8 | Fast 是否消耗独立额度 | 真实响应头曾见 `x-codex-active-limit: premium`（普通档为 `codex`），**若成立则配额条必须分档显示** |
| 9 | `serviceTier` vs `serviceTierForTurn` 取舍 | 前者改线程及后续轮次，后者只改本次新轮次 |

---

## 8. 交付物清单

```
dsh-provider-codexcli/
├── package.json            dsh.bundle.patch / exports / files
├── cordis.patch.yml        insert: llm-codex-cli
├── index.js                apply / inject=['llm'] / Config
├── lib/
│   ├── adapter.js          CodexCliAdapter
│   ├── appserver.js        进程池 + NDJSON + 反向请求
│   ├── session.js          SessionState + LRU
│   ├── stream.js           通知 → StreamChunk
│   └── catalog.js          模型目录 + 路由派生
├── locale/{en,zh}.json     meta.title / description / detail
├── docs/{DETAIL.md,DESIGN.md,PLAN.md}
├── icon.svg
└── probe/                  实测脚本与三份报告（保留作证据）
```

---

## 9. 验收总纲

一条命令能跑通的端到端验收：

1. 安装 bundle，重启，**新会话**里选择器出现 `OpenAI (Codex CLI)` 与 `· 聊天` 两组
2. 选 `gpt-6.3-astra`，档位选 `High`，问"这个仓库有哪些文件" —— 模型调用 `bash`，结果进日志，给出答案
3. 切到 `· 聊天` 分组问"用一句话解释闭包"，确认无工具调用
4. 检查 `~/.codex/auth.json` 的 mtime —— 只在 CLI 自己刷新时变过
5. 检查侧栏配额显示正常
6. 连开 3 个会话压测，无串台、无崩溃
