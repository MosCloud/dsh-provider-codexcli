# 评审请求：`dsh-provider-codexcli` v0.1.0

你是 DeepSeek Harness（下称 DSH）的插件专家。请审查下面这个已经定版、准备发布的插件仓库，重点是**它是否符合 DSH 的插件规范、职责分层是否干净、有没有会在真实使用中静默失败的地方**。仓库在本机：`/Users/zbw/Developer/dsh-provider-codexcli`。

请按本文末尾「我希望你回答的问题」组织结论。可以读代码、跑门禁（`npm run verify`），但**不要修改任何文件**——这是审阅，不是施工。

---

## 1. 背景

DSH 的模型接入方式有两种：一是直连 provider 的 HTTP API（用 API key 或 OAuth）；二是走本机已经登录的 CLI。这个插件做的是第二种，但具体形态是**把本地 `codex` CLI 的 app-server 当作模型后端**。

动机有三条，按重要性排列：

1. 用户的 Codex 订阅已经付过钱，希望它能在 DSH 里用，而不必再买一份 API 额度。
2. Codex 的登录态由 CLI 自己维护（OAuth 轮换、401 自愈都在 CLI 里），插件不碰凭证。
3. Codex CLI 的模型目录、上下文容量、思考等级都由 CLI 自己报告，插件不必猜。

代价也要说清楚：这条路径比直连 API **多一层 CLI 的固定 prompt 开销**（实测每线程数 kB 到 12 kB 量级，取决于模型与裁剪），并且协议是**实验性的**（app-server 需要 `experimentalApi` capability，schema 由 CLI 生成、随版本变化）。

---

## 2. 功能需求

| 需求 | 状态 |
|---|---|
| 在 DSH 里注册可选择的模型路由，服务 OpenAI 模型 | 已实现 |
| 模型清单、上下文容量、思考等级取自 CLI 自己的目录，不硬编码 | 已实现 |
| 逐回合发送 `model` 与 `cwd`，使会话中途换模型/换目录立即生效 | 已实现 |
| 复用 CLI 的登录与额度，插件不创建任何凭证 | 已实现 |
| 一个 DSH 会话始终对应**一个** codex thread（空闲后也不新建） | 已实现 |
| 绑定跨插件重启存活，重启后继续用同一个 thread | 已实现 |
| 会话的文件权限档位（仅可查看 / 工作区内修改 / 完全权限）原样传到 CLI | 已实现 |
| 模型工作在会话自己的目录里，跟随 worktree 进出 | 已实现 |
| 被放弃的回合要中断，不能继续消耗配额 | 已实现 |
| 设置面板能如实显示"CLI 到底在不在应答" | 已实现 |
| 工具调用（让模型驱动 DSH 的工具） | **不在本版本** |
| 图片输入 | **不在本版本** |

---

## 3. 架构设计

```
DSH ── LlmAdapter 接口 ──> src/adapter.ts ── JSON-RPC over stdio ──> codex app-server（子进程）
                              │
                              ├─ src/appserver.ts   子进程生命周期、stderr 转发、RPC 超时
                              ├─ src/catalog.ts     模型目录（含 TTL 缓存与 ensureFilled）
                              ├─ src/bindings.ts    绑定持久化（原子写、版本字段、7 天过期）
                              └─ src/index.ts       插件入口：配置 schema、路由注册、服务注入
client.js                                            设置面板（手写，非构建产物）
```

关键设计决定，每条都附了理由：

1. **适配器不碰文件系统**。持久化由 `index.ts` 通过 `runtime` 回调完成（`exportBindings` / `importBindings` / `onBindingChanged`），适配器本身只维护内存状态。这样适配器可以脱离插件宿主单独测试——门禁里的多数探针就是这么做的。
2. **绑定（binding）是会话级的，不是全局的**。`ThreadState` 记录 `threadId`、已发送的用户消息数、`awaitingFirstTurn`、`lastUsed`、`cwd`、`mode`。后两者是**线程创建时固定**的事实，所以变化必须触发重挂载。
3. **载荷生成晚于线程解析**。`runTurn` 的顺序是：空 turn 检查 → `bindThread()` → `turnText(state)`。理由：resume 失败回退新建时，新线程需要**全量** transcript，而按旧计数算出来的增量会丢掉历史。先算载荷再解析线程，是把一个控制流事实变成"靠人记得"的约定。
4. **线程级设置只能在线程创建或重挂载时刷新**。协议事实：`thread/start.sandbox` 与 `cwd` 在线程生命周期内固定，`turn/start.cwd` 只移动"模型以为它在哪"，不移动沙箱边界。所以 `thread/resume` 会带上新的 `sandbox` 与 `cwd`——这是唯一能刷新它们的通道，也是"权限收紧立即可见"的实现方式。
5. **空闲不丢弃绑定**。旧实现按 `idleRecycleMinutes` 删条目，导致 Codex 桌面里一个会话变成多个。现在空闲只标记"该重新验证了"，Mapping 由 `maxThreads` 封顶，且正在跑的会话不会被回收。
6. **失败的方向要安全**。读不到会话策略 → 落 `read-only`；resume 失败 → 新建线程而不是删旧线程（旧线程是读者在 Codex 应用里的会话）；恢复的计数对不上 → 以 CLI 的实际值为准，而不是重建线程。

依赖方向：`index.ts` 依赖 `adapter.ts` / `catalog.ts` / `appserver.ts` / `bindings.ts`；四个模块之间不互相依赖；`client.js` 只依赖 DSH 的客户端契约，不 import 任何服务端模块。

---

## 4. 当前版本的能力与约束

### 能做什么

- 纯对话（`tools: false`，不声明 `dynamicTools`，不读 `options.tools`）
- 模型**可以**运行命令——那是 Codex 自己的命令工具，在 Codex 的系统沙箱里执行，按会话的档位受限
- 三档文件策略直映：`read-only` / `workspace-write`（含 `/tmp` 与 `$TMPDIR`）/ `danger-full-access`
- 跨空闲、跨重启复用同一 thread；会话切档或换目录时通过 `thread/resume` 刷新

### 明确做不到（不是缺陷，是范围）

| 约束 | 原因 |
|---|---|
| 不调用 DSH 的工具 | `dynamicTools` 在 `thread/start` 时声明，且只在 `thread/resume` 不可重新声明；接入它需要 code-mode 沙箱的回调循环，未做 |
| 图片/文件不作为字节到达模型 | 该路由只声明 text；纯附件消息会被拒绝而不是硬答 |
| 采样参数无效 | CLI 协议没有 `temperature` / `top_p` / `max_tokens` / `stop` |
| reasoning 内容不透传 | CLI 有 reasoning item，本路由不转发给 DSH |
| Codex 的执行不经 DSH 审批、不进 DSH 会话日志 | 执行主体是 CLI 自己的沙箱；DSH 侧只看到答案，看不到命令 |
| `danger-full-access` 下可读写全盘，含 `~/.codex/auth.json` | 这是 CLI 自己那一档的语义，本路由没有额外收紧 |

### 已知的小遗留

- 跨实例绑定合并未做（两个 DSH 进程同时运行时，后写的覆盖前者的绑定文件）。
- `models: []` 的语义是"全部可用"而非"一个都不启用"；用户想"暂时全关"时会塌回全开，且没有提示。
- `maxThreads` 是软上限：回收发生在 `openThread` 之前，所以瞬时可能多一条。

---

## 5. Roadmap

**v0.1.x（收尾）**：只修缺陷，不加功能。已知候选：`models: []` 的语义、跨实例绑定合并。

**v1.1（工具桥，未承诺）**：把 DSH 的工具通过 `dynamicTools` 声明给 codex，让模型在 code-mode 沙箱里 `await tools.xxx()`，回调 DSH 执行。前置条件有三条，缺一不可：
1. 先验证 `thread/resume` 之后工具声明是否还在（协议里 `ThreadResumeParams` **没有** `dynamicTools`，这条决定架构能不能复用线程）；
2. 长任务要能外包——code-mode 有 30 秒 yield 与 isolate 生命周期，DSH 有些工具会跑很久，形态必须改成 `startJob / poll / cancel`；
3. 评估 `baseInstructions` 是否要改回追加模式：目前 DSH 的 system 替换了 CLI 的 agent 人设（省 token，但模型不在训练分布里），这在纯对话下成立，带工具时未必。

**待评估**：图片输入、reasoning 透传、配额显示。

---

## 6. git 仓库现状

```
分支 main，11 个提交，工作树干净
HEAD = f42684d
规模：src/ 2219 行（5 个模块）、client.js 1239 行、scripts/verify.mjs 311 行
探针：probe/scripts/ 下 56 个 mjs，其中 11 个是门禁、45 个是带文件头声明的一次性快照
```

**门禁**：`npm run verify`，17 步，全绿。步骤依次是 typecheck / build / **built output is current** / version guard / client render smoke / model policy / turn input / resume binding / binding persistence / session surface / thread filing / client injection / rpc deadline / settings live / package shape / fixture digests。

**两个不寻常的决定，请重点看**：

1. **`lib/`（构建产物）进了 git**。理由：DSH 的本地安装是目录 link，不跑构建；缺 `lib/` 时插件**静默不加载**，设置页直接消失。代价是漂移，所以加了 `scripts/check-lib-current.mjs`——`build` 之后比对工作树与提交，不一致即失败。这道门禁在本轮开发中真实拦截过一次。
2. **`probe/app-server-ts/` 与 `probe/codex-schema/`（约 1300 个生成文件、9.7 MB）也进了 git**。理由：协议报告按行号引用它们，而它们是版本锚定的证据，不是缓存。`probe/auth/` 与 `probe/logs/`（生成的 CA 私钥、含账号 token 的原始流量）**不进仓库**，`.gitignore` 挡着。

**文档分层**：`README.md` 面向"要不要装"的决策者；`docs/DETAIL.md` 是插件详情页（`meta.detail` 指向它）；`docs/FIX-LOG.md` 是验收记录（每条修复都记了"哪个断言会因此失败"）；`docs/archive/` 收 35 个过程文档；`probe/README.md` 解释门禁 / 快照 / 证据三分法。

---

## 我希望你回答的问题

1. **规范符合性**：`package.json` 的 `dsh` 声明、`exports`、`files`、locale 的 `meta`、`icon`、`cordis.patch.yml` 是否符合当前 DSH 版本的 bundle 要求？有没有缺失或不推荐的写法？
2. **职责分层**：`index.ts`（宿主+配置+服务注入）/ `adapter.ts`（协议与状态机）/ `catalog.ts` / `appserver.ts` / `bindings.ts` 的边界是否干净？有没有该在 A 层的东西落到了 B 层？特别是：适配器通过 `runtime` 回调做持久化，这个形状对不对？
3. **会静默失败的地方**：按你的经验，这类"包一层 CLI"的插件最容易在哪几处出问题（子进程死了、协议版本变了、字段缺失、并发请求、超时）？这个实现里哪一处的防护最薄弱？`src/adapter.ts` 的 `bindThread` / `resumeThread` / `countUserMessages` / `runTurn` 是重点。
4. **`lib/` 与生成 schema 进 git** 这两个决定，在 DSH 的插件分发模型下是否站得住？有没有更好的做法？
5. **测试策略**：11 个门禁探针里，`9c/9d/9e` 用假 server 断言"发到线上的参数"，`d0` 用最小 React 替身渲染面板。这种"只断言我们自己产生的那一半"的策略，有没有系统性盲区？
6. **v1.1 工具桥的前置条件**（Roadmap 里那三条）是否找对了？如果你认为还有更硬的前置条件，请指出。
7. 如果只能改三处，你改哪三处？

---

仓库位置：`/Users/zbw/Developer/dsh-provider-codexcli`
先读 `README.md` 与 `docs/DETAIL.md` 了解意图，再看 `src/`。跑 `npm run verify` 可以看到全部 17 步的实际输出。`docs/FIX-LOG.md` 记录每个决定的反向验证（"注入缺陷 → 断言必须红"），可以据此判断这些断言是否真的钉住了行为。
