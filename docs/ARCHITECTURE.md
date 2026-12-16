# 当前架构

本文描述**当前主线代码**的真实结构与边界。版本计划和详细设计分别见
[`ROADMAP.md`](ROADMAP.md) 与仓库外的本地版本开发文档；历史设计稿见
[`docs/README.md`](README.md) 的文档索引。

## 1. 系统定位

`dsh-provider-codexcli` 是 DeepSeek Harness（DSH）的一个 bundle 插件，注册一条默认模型路由
`codex-cli-chat`：

- 复用本机已登录的 `codex` CLI 和订阅；
- 不创建新的 OAuth/API key，不自行刷新 token；
- 把 DSH 的 `LlmAdapter.stream()` 请求翻译成 `codex app-server --listen stdio://` 的 NDJSON
  JSON-RPC；
- 它是**模型路由**，不是 DSH 工具型 agent：不读取 `options.tools`/`toolHistory`，不发送
  `dynamicTools`，没有 DSH 工具回调循环；Codex CLI 自己的原生命令工具仍可能在 Codex 沙箱里
  运行，且不进入 DSH 审批/会话工具日志。

插件的公开/随包文件名包括 `cordis.patch.yml`、`locale/*.json`、`icon.svg`、
`client.js`、`lib/`、`docs/DETAIL.md`、`docs/CHANGELOG.md`、两个维护脚本以及中英文 README。

## 2. 模块职责

```text
src/index.ts        Bundle 入口：注册 model route/adapter、解析配置、管理持久化
                    bindings 与进程/目录生命周期；对外发布设置与连接状态
src/adapter.ts      CodexChatAdapter（LlmAdapter）：模型路由、历史快照/摘要、
                    文件策略与 cwd 解析、线程绑定/重建、turn 流式、取消/超时、usage
src/appserver.ts    单个长驻 codex app-server 子进程：启动参数、JSON-RPC 帧/请求关联、
                    反向请求默认拒绝、超时/退出清理
src/catalog.ts      将 codex model/list + 本机 models_cache.json 映射为 DSH 模型/推理档位
src/bindings.ts     持久化线程绑定（当前 v2）：规范历史指纹、回答指纹、turn id、LRU 时间；
                    仅存指纹/ids，不存对话明文；原子写入，权限 0600
client.js           设置页与连接状态 UI（随包跟踪的客户端 bundle）
cordis.patch.yml    Bundle 默认 patch：挂载 provider 与 codex-cli-chat 配置
```

`scripts/`、`probe/`、`compat/` 属于开发/验证基础设施，详见 §5。

## 3. 请求与线程生命周期

```text
DSH Agent loop
  └─ CodexChatAdapter.stream(options)
       ├─ 快照当前请求历史，计算规范 frontier（messageCount + digest）
       ├─ 通过 sessionId 查/恢复持久化 v2 binding；校验/重建 Codex thread
       ├─ thread/start：baseInstructions、model、cwd、runtimeWorkspaceRoots、
       │               sandbox、approvalPolicy:'never'、serviceTier；不带 dynamicTools
       ├─ turn/start：输入文本、model、cwd、sandboxPolicy、effort
       ├─ 消费 Codex 通知：agentMessage delta、token usage、turn completed 等
       ├─ 流式交付正文；仅在 finish 完整交付成功后提交 binding
       ├─ 取消/错误/提前断开走 interrupt/清理，不提交成功
       └─ 产出 DSH StreamChunk（text-delta、usage、finish）
```

关键行为：

- **文件策略**：DSH 的 `read-only` / `workspace-write` / `danger-full-access` 每轮显式映射到
  Codex `sandboxPolicy`；每轮携带 `cwd` 与 `runtimeWorkspaceRoots:[cwd]`，让目录/权限变化在下一轮
  生效。`approvalPolicy` 固定 `never`，DSH 不参与 Codex 原生工具审批。
- **线程复用**：同一 DSH session 对应一个持久 Codex thread；`maxThreads` 只移出本进程的绑定缓存，
  不直接删除 CLI 中已有 thread。绑定缺失或不匹配时新建 thread 并重发历史；成功替换后，仅在旧
  thread 的最新 completed turn 仍与记录的 turn 匹配并完成校验时，才可能发送 `thread/delete`，
  否则保留为读者自己的 CLI 会话。
- **并发**：当前主线仅按 `sessionId` 决定是否使用持久 thread；同一 session 同时只允许一个 turn，
  其他带同 `sessionId` 的请求（包括 `purpose` 辅助调用）会共用线程/绑定并受 `running` 锁约束。
  无 `sessionId` 的调用才各自 ephemeral。独立的 `purpose` 辅助路径是 v0.1.2 的计划，尚未实现
  （见 [ROADMAP.md](ROADMAP.md)）。
- **协议升级**：Codex app-server 的协议 schema 由生成的证据锚定；更新 CLI 不靠猜字段。
  流程见 [`CODEX-UPGRADE.md`](CODEX-UPGRADE.md)。

## 4. 当前边界

- 只支持文本输入；图片/普通文件不向模型发送原生字节（附件以文本占位呈现，纯附件消息拒绝）。
- CLI 协议不提供采样参数（`temperature`/`top_p`/`max_tokens`/`stop`）；推理内容不透传。
- 原生工具执行不受 DSH 审批/日志管理；`danger-full-access` 包含 `~/.codex/auth.json`。
- DSH 的 `options.tools` 当前不发送给 Codex，但 DSH UI/上下文估算仍会记录并统计这些工具定义。
- 当前绑定格式是 **v2**；历史绑定升级/迁移规则由 `src/bindings.ts` 与对应探针固定。

## 5. 验证与证据

`npm run verify` 是交付门禁（当前 **23 步**，以 `scripts/verify.mjs` 为准）。**完整 verify 包含
真实 CLI/模型回合（例如 `9a-thread-filing-check`），会通过本机 Codex 登录态产生推理请求，
可能消耗账户额度**；它不是完全离线/零模型测试：

- 源码类型检查与构建、`lib/` 与源码一致性；
- DSH 版本/声明/tarball 兼容基线（`compat/`、`verified-compat.json`）；
- Codex 协议 schema 自检与升级探针自检；
- 假/真实 CLI 冒烟、模型策略、会话输入、绑定恢复/持久化、策略应用、RPC deadline；
- 客户端渲染烟测、设置页实时检查、安装包形态、fixture 摘要。

测试证据分三层，不能混为一谈：

1. **门禁探针**：`probe/scripts/` 中被 `scripts/verify.mjs` 调用的 `*-check.mjs`；其中部分是
   假服务，`9a` 等会启动真实 CLI 回合并消耗额度，新增真实推理探针须显式 opt-in。
2. **协议/版本证据**：`probe/codex-schema/`、`probe/app-server-ts/` 通过 anchor/生成检查保护；
   `compat/`、`verified-compat.json` 通过 DSH 版本守卫校验。`verify` 的 fixture digest 只对
   `scripts/verify.mjs` 中固定列出的客户端文件做运行期摘要保护；`probe/REPORT-*` 是人工维护
   的调查证据，不受这些摘要机制保护。
3. **历史评审/调查快照**：`docs/archive/` 与部分未进门禁的 `probe/scripts/` 一次性脚本。

`probe/auth/`、`probe/logs/` 等运行产物不入库。禁止真实模型调用时不要运行完整 verify；
只运行明确的离线子集并说明未覆盖项。`upgrade:check -- --live` 等真实模型验证必须显式 opt-in。
手动渲染/打包检查见 [`P2-7-MANUAL-WALK.md`](P2-7-MANUAL-WALK.md)。

## 6. 文档层级

- 当前安装/使用：[README.md](../README.md)、[README.en.md](../README.en.md)、[DETAIL.md](DETAIL.md)
- 当前架构：本文件
- 高层计划：[ROADMAP.md](ROADMAP.md)
- 版本变化与修复记录：[CHANGELOG.md](CHANGELOG.md)、[FIX-LOG.md](FIX-LOG.md)
- 迁移/操作手册：[CODEX-UPGRADE.md](CODEX-UPGRADE.md)、[P2-7-MANUAL-WALK.md](P2-7-MANUAL-WALK.md)
- 文档权威表与历史文档索引：[docs/README.md](README.md)
- 面向代码代理的仓库规则：[AGENTS.md](../AGENTS.md)

## 7. 后续演进的稳定边界

- `v0.1.2` 计划在不改变外部路由名称的前提下，把请求上下文投影与辅助请求隔离做成独立基础；
  当前仍是待实施计划，公开高层范围见 [ROADMAP.md](ROADMAP.md)。
- `v0.2.0` 计划新增本地可点击的 Codex 子智能体路由；本仓库当前**不包含**该实现。
- 后续拆分适配器、整理文档/测试目录的候选项记录在本地开发清单，不构成本文承诺的接口。
