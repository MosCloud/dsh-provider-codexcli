# 当前架构

本文描述**当前主线代码**的真实结构与边界。版本计划和详细设计分别见
[`ROADMAP.md`](ROADMAP.md) 与仓库外的本地版本开发文档；历史设计稿见
[`docs/README.md`](README.md) 的文档索引。

## 1. 系统定位

`dsh-provider-codexcli` 是 DeepSeek Harness（DSH）的一个 bundle 插件，默认注册两条模型路由：
`codex-cli-work`（普通模型路由）与 `codex-cli-agent`（只供 DSH 委派的本地 Codex CLI 子会话执行）。

- 复用本机已登录的 `codex` CLI 和订阅；
- 不创建新的 OAuth/API key，不自行刷新 token；
- 把 DSH 的 `LlmAdapter.stream()` 请求翻译成 `codex app-server --listen stdio://` 的 NDJSON
  JSON-RPC；
- 两条路由都是**模型路由**，不是 DSH 工具型 agent：不读取 `options.tools`/`toolHistory`，不发送
  `dynamicTools`，没有 DSH 工具回调循环；Codex CLI 自己的原生命令工具仍可能在 Codex 沙箱里
  运行，且不进入 DSH 审批/会话工具日志。
- `codex-cli-agent` 的产品能力还依赖能调用 DSH 工具的父 Agent、`subagent_codex_local`
  委派工具、DSH 本地 spawn 和 `codex-agent` preset；父用 `codex-cli-work` 时不能调用该工具。
- `codex-cli-agent` 保留 adapter 注册、严格解析和执行身份，但其 `listModels()` 不发布模型，
  因此不出现在普通模型选择器、搜索、`/model` 或全局公共模型目录。固定委派直接使用
  `resolveModel()`；不再保证可续聊子 Agent 从模型菜单重新选模。schema 保留省略的 `mode`
  为 undefined（不物化 `'chat'` 默认值）；apply 按已求值对象判断：省略 mode 仍按 Agent 执行，
  静态/字段/整行/整表/根 `!!js` 解析出显式非 Agent mode 的冲突都会告警拒绝，且不重新执行或写回表达式。

插件的公开/随包文件名包括 `cordis.patch.yml`、`locale/*.json`、`icon.svg`、
`client.js`、`lib/`、`docs/DETAIL.md`、`docs/CHANGELOG.md` 以及中英文 README。

## 2. 模块职责

```text
src/index.ts        Bundle 入口：注册 model route/adapter、解析配置、共享 durable store/
                    coordinator/placement manager 与进程/目录生命周期；对外发布设置与连接状态
src/adapter.ts      CodexChatAdapter（LlmAdapter）：模型路由、历史快照/摘要、
                    文件策略与 cwd 解析、线程绑定/重建/辅助隔离、turn 流式、取消/超时、usage；
                    每个普通请求读取一次可选的第三方 profile 注入开关快照
src/request-projection.ts 无 RPC 的请求投影：system/route/subagent 契约、可选第三方 profile
                    精确过滤、runtime/time 动态分区、输入分类与 TurnEnvironment 文案，输出 v3 语义 frontier
src/route-migration.ts 版本化 built-in route defaults（Work v1 继承旧 Chat / agent v2，
                    v3 重命名迁移）、运行时规划、CAS 冲突重读与动态表达式保守跳过
src/binding-store.ts 绑定+placement ledger 的原子存储、per-session CAS、journal/Durable ack、
                    文件级只读保护、严格 v1 兼容/首次写前 0600 原字节备份与实例级迁移围栏
src/placement.ts    持久 placement/scope/pending/journal 类型与严格校验
src/session-coordinator.ts 共享 session gate、server generation、attemptedDirty 与进程内 clean registry
src/placement-manager.ts 展示生命周期：section 解析/屏障、候选 H staging、成功提交后 promote、
                    旧受管线程 retire、不确定 RPC 回读与恢复隔离；不删除/归档
src/agent-answer.ts  Work/Agent 共用最终答复收集/选择：按 itemId 聚合 started/completed/delta；
                    相同重放幂等、可证明前缀扩展补齐（更长补齐、更短不截断）、低优先级阶段不覆盖 final；已记录非空 completed 被空 completed 覆盖，或两段非空正文互不为前缀时记 MALFORMED_RESPONSE；仅 full 终态快照权威并按 itemId/phase 合并，summary/notLoaded 非权威；成功终态后选最后 final_answer 或兼容回退，commentary-only 失败
src/agent-activity.ts 纯归一化：commandExecution/fileChange → 安全受限摘要与状态归约（有限
                    名称/数量、状态回退保护、未完成降级、50步/256字符/64KiB边界）
src/agent-activity-store.ts storageDomain 插件自有 KV（zod schema、串行写、flush、按 session
                    读取、Codex thread/turn 身份校验）；不写 Session 日志/模型/绑定摘要
src/agent-activity-remote.ts TypertRemoteService `codexCliAgentActivity/read`：按 session
                    resource 授权的只读 Remote；读取前 flush，无 store 返回 unavailable
src/appserver.ts    单个长驻 codex app-server 子进程：启动参数、JSON-RPC 帧/请求关联、
                    反向请求默认拒绝、detached 请求终态观察、超时/退出清理
src/catalog.ts      将 codex model/list + 本机 models_cache.json 映射为 DSH 模型/推理档位；source/
                    sourceEpoch/snapshotGeneration 绑定、同源在途合并、只读 CatalogSnapshot
                    （status/complete/fresh/routes/visibleRows/fixed failure，不暴露路径/游标）
src/settings-controller.ts  纯设置状态机：单一串行写仲裁、意图 generation/baseline、乐观字段、catalogSets(V/E/C) 与 catalog proof 重校验、
                    回滚、CLI draft/base、独占 lease/draining、refresh window、模型上下文复验；
                    enable/disable proof 随意图及冲突/手动重试保持，证明失效零写
src/settings-refresh.ts 严格/旧版 marker 纯解码、兼容类型与双轴结果（decideRestore 仅保留纯函数）
src/settings-refresh-coordinator.ts 8S 硬停写：refresh→{not-read,not-applied,disabled}、
                    recover→undefined，不取锁/不读目录/不读写或清理 marker；旧 lift/restore/
                    tombstone 执行链已移除，ensureExplicitAllSafe 保守返回 false
src/settings-client-bridge.ts Remote settings/models 适配：精确 ns/revision/writable/user 来源、
                    gateway 载波错误归一、动态目录过滤
src/bindings.ts     v2 绑定类型/规范历史指纹与旧文件兼容工具（探针仍用）；
                    生产端持久化与 CAS 统一走 src/binding-store.ts
client.js           v0.2.3 Flat Ledger 设置页（即时写、无 Save/Revert；每模型一开关、无 All/Custom
                    范围控件；稳定 inventory、固定说明位、证明校验与完整目录核验）+ conversation.chat.turnTail
                    已完成回合摘要（按 Tab 合并/取消读取，仅 subagent、按 session+turn 绑定、仅展示
                    受限摘要）；含构建期静态嵌入的 settings runtime 与同步版本号
scripts/embed-client-runtime.mjs 将编译后的四个 settings-*.js 转译为模块局部 CommonJS 嵌入
                    client.js 唯一生成区（无动态 import/eval/外部 require）
scripts/check-client-runtime.mjs 只读校验嵌入区与当前 TS 源码逐字节同源
scripts/sync-client-version.mjs  构建时幂等同步 client.js 的 PLUGIN_VERSION 常量
cordis.patch.yml    Bundle 默认 patch：挂载 provider、codex-cli-work/codex-cli-agent routes、
                    codex-agent（native registry allow:[]）与 subagent_codex_local（inject agentPresets）
```

`scripts/`、`probe/`、`compat/` 属于开发/验证基础设施，详见 §5。

## 3. 请求与线程生命周期

```text
DSH Agent loop
  └─ CodexChatAdapter.stream(options)
       ├─ raw 快照/preflight → projectChatRequest：投影 base/messages、动态 runtime/time、
       │                          v3 语义 frontier（messageCount + digest）
       ├─ classifyTurnInput 在做任何 RPC 前拒绝 reminder-only/no-content
       ├─ 解析当前 surface；sessionId 存在时等待 bindingsReady/同步 coordinator，
       │  查/恢复持久化 v2 binding，并校验/重建 Codex thread（raw assistant 原始块匹配）
       ├─ thread/start：projected baseInstructions、model、cwd、runtimeWorkspaceRoots、
       │               sandbox、approvalPolicy:'never'、serviceTier；不带 dynamicTools
       ├─ turn/start：TurnEnvironment + 当轮动态 runtime/time + fresh/完整 projected transcript，
       │              model、cwd、sandboxPolicy、effort
       ├─ 消费 Codex 通知：agentMessage delta、token usage、turn completed 等
       ├─ Work/Agent 共用 AgentAnswerCollector（itemId/started phase/delta/completed/空completed；full 终态 items 快照按 itemId/phase 合并、summary/notLoaded 不作权威、冲突 MALFORMED_RESPONSE）
       ├─ 17B：Work 缓冲不确定内容，成功终态后一次发布选中正文；Agent 同样仅终态交付
       ├─ 仅在 finish 完整交付成功后提交 binding+placement（durable ack）；失败/取消/提前断开不提交
       ├─ 已有受管 A 的替代候选 B 未确认：只向现有 placement.unresolved 追加 target_not_confirmed（S3，无 schema 升级）
       ├─ 09c：请求入口 SectionGuard 冻结规范化 threadSection+sectionEpoch，只可撤销；create/stage/promote/retire/commit 各门按原请求 authority 复核，已发送 token 原样回读但撤销不授 clean/active
       ├─ 10a：activity step 队列按身份合批，逐事件 trial reduce/校验，整批一次 put 成功后发布 records/omittedSeen
       ├─ 10b：每 session tail Promise，Remote.read seal+capture 该会话尾并仅等待它；取消/等待后复查授权与store；readSession O(N) 深拷贝，无索引
       └─ 产出 DSH StreamChunk（block-start、text-delta、block-end、usage、finish）
```

关键行为：

- **文件策略**：DSH 的 `read-only` / `workspace-write` / `danger-full-access` 每轮显式映射到
  Codex `sandboxPolicy`；每轮携带 `cwd` 与 `runtimeWorkspaceRoots:[cwd]`，让目录/权限变化在下一轮
  生效。`approvalPolicy` 固定 `never`，DSH 不参与 Codex 原生工具审批。
- **线程复用与展示**：同一 DSH session 对应一个持久 Codex thread；`maxThreads` 只移出本进程缓存，
  持久 store 记录不丢；冷恢复会核对 latest turn，匹配后还须通过 v3 projected frontier 与原始
  assistant 内容摘要校验才复用同 thread，缺失/不匹配/不可验证时新建并重发历史。v0.1.1 不再自动
  `thread/delete` 或 archive。普通受管候选先在
  `<threadSection> · 历史` staging，完整回答交付且 binding+placement durable ack、回读确认后才
  promote 到配置的 S；换代时仅 clean、completed、精确 turnId 且无用户接管/scope 变化的旧受管线程
  才 retire 到 H。已有受管记录时的失败/取消/未知保留并记未决；首次失败/取消及 legacy 绑定原样
  保留，不创建管理记录。**单写者假设**：本版只支持单插件实例；热绑定续聊直接 append，不查询
  latest-turn，不能保证发现其他 Codex 客户端的并发/先行推进，随后本路由成功 append 会成为最新
  记录；外部变化保护仅适用于冷恢复/resume、重载以及 retire 实际校验 latest 且发现异常的场景，
  不是跨客户端锁。
- **上下文投影与每轮环境**：`src/request-projection.ts` 按结构化来源投影 system/runtime/time 与
  角色消息，清理本 route 不可用的 DSH 工具/CUA/PTC/技能目录等说明，保留子代理身份/汇报职责、
  项目/技能/工具结果与未知自定义段；固定 RouteContract 与按真实 Session `origin` 派生的
  SubagentContract 进入 base。当前 cwd/文件策略/网络限制只进入 `turn/start.input` 的 TurnEnvironment；
  runtime/time 只在有效变化时按 raw 边界交付，重建只带最新有效状态，均不进入 v3 digest。
  只有提醒而无新任务的尾部在任何 server/RPC 前被拒绝；畸形快照成为状态屏障并强制安全重建。
- **并发与辅助隔离**：同一 session 的普通带 `sessionId` turn 由共享 gate 串行；辅助 purpose
  （无论是否携带 `sessionId`）与 sessionless 调用始终使用独立 ephemeral thread，不占 binding、
  pool、session gate 或 placement，也不参与分组；辅助 purpose 取消/超时按所有权 interrupt 而不
  停止共享 child。辅助调用保留 producer system/messages，强制 read-only/no-network surface 和
  TurnEnvironment，不读取/修改 chat binding；sessionless 普通聊天也 ephemeral 且仍走 chat 路径
  （包括其取消/超时行为），不因无 `sessionId` 就当作辅助 purpose，但不持久绑定。
- **Agent 模式终态答复与全局零自动重试**：`mode:'agent'` 在普通请求上要求 `sessionRole==='subagent'`（含
  sessionless 拒绝），辅助 purpose 仍 ephemeral；`resolveModel()` 严格检查 Codex catalog 与启用
  模型。agent turn 不向 DSH 提前发文本，成功终态后按 Work/Agent 共用的 `AgentAnswerCollector` 选唯一最终答案；自动
  重试 `maxRetries:0`。所有 chat/agent 路由的 provider 自动重试均为零（原生工具可能已产生
  副作用）；派发后失败提示先核对改动，保留取消分类与 CLI `willRetry` 中间帧。agent-only
  `codex-cli-agent` capability base 进入 frontier digest，同
  Session 在 chat/agent route 切换时安全重建而不向旧 route 线程追加。
- **公共目录边界**：Agent adapter 的 `listModels()` 返回空，普通选择器与 `/model` 只见 Work；
  `resolveModel()`、固定 `subagent_codex_local`、续聊/停止和活动摘要仍走真实 CLI 目录。
  设置页按保留 id 与 mode 双重判定公共路由；Agent-only 显示委派专属说明（没有健康指示器）
  并忽略历史模型缓存，不发起无效目录请求或刷新写入。
- **原生活动展示**：adapter 在 agent mode 以当前 DSH `turnBoundaryOf(session).lastTurn` 为锚，
  将 item started/completed 归一到 command/fileChange 摘要交给可选 sink；sink 调用/存储失败只降
  日志，不影响答案/finish/binding。展示数据由 client turnTail 通过授权 Remote 读取；不进入模型
  消息、DSH 工具循环、Session 日志或 binding digest。活动存储域与 Remote 仅在配置中存在
  `mode:'agent'` route 时初始化；纯 chat 配置不请求 `storageDomain`/Typert 设施，旧模拟 Context
  仍可加载。
- **协议升级**：Codex app-server 的协议 schema 由生成的证据锚定；更新 CLI 不靠猜字段。
  流程见 [`CODEX-UPGRADE.md`](CODEX-UPGRADE.md)。
- **路由默认值升级**：`ROUTE_DEFAULTS_VERSION` 当前为 3。v3 把旧 `codex-cli-chat` 作为重命名
  迁移到 `codex-cli-work`：旧默认标签改 Work、自定义保留、旧 disabled id 映射，缺省 routes
  初始化 canonical Work+Agent；显式删除/当前版本权威不复活。settings 可用时按 key 粒度写入
  变更并把 marker 用 `mutate(ns, ops, revision)` 原子持久化，冲突读取最新 user 形状后重算；
  无路由时跳过空 configurable-provider 注册。动态 `!!js` routes/disabled/受影响旧路由无法无损
  转换时告警并跳过持久化，运行时仍使用解析值；双键冲突不覆盖 profile，且不注册 legacy chat id。
  完整语义由纯迁移/冲突测试和真实 DSH v1/v2、省略 routes、空/禁用配置集成固定。

## 4. 当前边界

- 只支持文本输入；图片/普通文件不向模型发送原生字节。目录已知型号声明 text-only，宿主把图片换成省略标记、文件换成句柄文本（可解析时含只读路径，否则说明不可读）；纯附件经占位后可能作为文本发送。未知/手工 Work 型号尚缺模态声明（混合消息丢图、纯图拒绝），08b 统一与产品确认仍待定。
- CLI 协议不提供采样参数（`temperature`/`top_p`/`max_tokens`/`stop`）；推理内容不透传。
- 原生工具执行不受 DSH 审批/日志管理；`danger-full-access` 包含 `~/.codex/auth.json`。
- DSH 的 `options.tools` 当前不发送给 Codex，但 DSH UI/上下文估算仍会记录并统计这些工具定义。
- 当前持久化容器仍是 **v2**（`PersistedBinding` 字段与顶层 placement ledger 不变）；合法 v1 文件经严格校验后以空绑定起步，首次写前独占保存原字节至 `${file}.legacy-v1.orig`（0600、sync、读回比对、源字节复核），成功后仅写 v2；任何坏行/半套扩展/未知版本整表阻断，迁移失败或未知结果进入实例永久写围栏并需重启重载，备份不自动回滚；前沿摘要使用
  投影后的 `dsh-provider-codexcli:history:v3`（含 policyVersion、projected base/messages），
  assistant 摘要仍覆盖最终单文本回答。旧 v2-digest binding 仍可 load/resume/verify，摘要不匹配时
  经既有 placement 生命周期安全重建；文件损坏/未知 placement 保留原样并禁用管理。完整原子语义由
  `src/binding-store.ts`、`src/placement.ts` 与对应探针固定。
- Agent route 只处理 DSH subagent 的普通请求，显式委派出的父工具是 Host 工具；无 preset
  registry 的 profile 中两条 agent 组合行等待服务，chat 仍可加载运行。活动摘要首版只覆盖
  command/fileChange 的已完成 turn 折叠展示，不做实时刷新、完整日志或通用工作流状态机；真实
  桌面视觉走查与完整 live verify 仍需授权。

## 5. 验证与证据

`scripts/verify.mjs` 是分层交付门禁，保留 38 项职责映射（35 子命令 + 3 尾检），其中 `version guard` 拆成 offline/host/cli、新增 host fake g0 责任。`--offline` 只跑离线层；`--host` 加隔离宿主/假 CLI；`--cli` 加可硬阻断推理的真实 CLI 检查（当前 e0 显式 BLOCKED）；`--live/--full` 需显式 `--authorized-by`/`--budget-turns`，真实 live/full 在 Step 29 共同选型门前仍明确 BLOCKED；裸/仅 quiet/未知/冲突参数退出 2 零子进程。脚本静态导入仅 Node 内置模块，重依赖执行时动态加载。当前不宣称完整 verify 通过：

- 源码类型检查与构建、`lib/` 与源码一致性；
- DSH 版本/声明/tarball 兼容基线（`compat/`、`verified-compat.json`）；
- Codex 协议 schema 自检与升级探针自检；
- v0.1.1 离线假服务/存储探针：协议契约、辅助所有权、store 契约、执行协调器、展示生命周期；
- v0.1.2 上下文投影离线探针：纯投影/v3 digest、`TurnEnvironment`、动态 runtime/time、输入分类、
  子代理严格模板、helper 只读与旧 v2 digest 经真实 placement 的迁移；
- v0.2 离线探针：agent route policy/最终答复聚合/答案与状态归约、真实 storageDomain + Gateway
  授权读、隔离 DSH 运行时 + fake Codex 的完整委派/续聊/停止/模型拒绝/断连不重放、客户端
  turnTail 渲染与真实 Cordis Client Gateway namespace 注入；
- v0.2.3 + 8S 设置页探针：controller（31）、controller events（19）、refresh 决策（13）、
  refresh coordinator（9，停写零 IO）、client bridge（19）为独立离线探针（共 91 项）；
  verify 直接调用真实 ReactDOM/jsdom Flat Ledger 生产交互（146，8S 保留非 lift 回归并改为
  只读/显式恢复断言）、双标签集成（21）、catalogue refresh 代际与有界冷启动（17），共 184 项；
  离线合计 275 项。d0 源级烟测/反向注入；
  v020 Agent UI/activity/integration 回归；
- 假/真实 CLI 冒烟、模型策略、会话输入、绑定恢复/持久化、策略应用、RPC deadline；
- 4b 调度探针 `v024-verify-schedule-check.mjs`：参数/授权矩阵、分层调度、注入 runner 模拟成功/失败/超时/信号/缺前置与 live 预检 BLOCKED（65 项）。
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
- 维护经验与常见反模式：[MAINTAINER-GUIDE.md](MAINTAINER-GUIDE.md)
- 高层计划：[ROADMAP.md](ROADMAP.md)
- 版本变化与修复记录：[CHANGELOG.md](CHANGELOG.md)、[FIX-LOG.md](FIX-LOG.md)
- 迁移/操作手册：[CODEX-UPGRADE.md](CODEX-UPGRADE.md)、[P2-7-MANUAL-WALK.md](P2-7-MANUAL-WALK.md)
- 文档权威表与历史文档索引：[docs/README.md](README.md)
- 面向代码代理的仓库规则：[AGENTS.md](../AGENTS.md)

## 7. 后续演进的稳定边界

- `v0.1.1` 在不改变外部路由名称和权限语义的前提下，实现共享 durable store/协调器、辅助请求
  所有权隔离与受管展示生命周期：同一 session 稳定复用/安全换代，成功提交的线程唯一进入 S，
  旧受管线程按证据退休到 H，且不自动删除/归档；公开高层范围见 [ROADMAP.md](ROADMAP.md)。
- `v0.1.2` 已实现请求上下文投影、动态 runtime/time 增量、子代理/路由稳定契约、辅助请求
  read-only/TurnEnvironment 与 `history:v3`（保持 v2 持久化容器）；compaction 裁剪不在本版启用。
- `v0.2.0` 已实现 `codex-cli-agent`：DSH 本地 Codex CLI 子智能体，使用 Codex 自身原生工具
  而不注入 DSH 工具，并可从 DSH 侧栏进入子会话查看主要执行步骤和最终回复；
  当时 `codex-cli-chat`（v0.2.2 起 Work）路由保持。活动摘要为受限的本地持久数据，展示入口复用
  `conversation.chat.turnTail`；真实桌面走查/live verify 属授权验收。
- `v0.2.1` 修复升级迁移：旧 profile 显式保存的 chat-only `routes` 自动补入 v2 agent default
  并写回版本标记，保留用户既有自定义；显式 `disabledDefaultRoutes` 可维持纯聊天。
- `v0.2.2` 将 `codex-cli-chat` 重命名为 `codex-cli-work`（保留 chat 执行路径）、完成 v3
  配置迁移，并从公共模型目录隐藏 `codex-cli-agent` 保留固定委派。本开发态不兼容历史
  OpenAI 主/子会话旧模型选择；需要宿主菜单过滤的严格方案不在本版范围。
- `v0.2.3 + 8S`（历史阶段，现行由 8R-B live owner Remote 模型编辑取代，条件见 `docs/DETAIL.md` 与 README）：设置模型区临时只读阶段曾禁用获取按钮与所有模型开关，旧 marker 仅提示并在显式恢复时写一次 `models`。当前 8R-B 在可信 live owner 目录、可写快照与健康完整证据下保持模型开关可操作：本地写证明 TTL（5 s）自然到期不再禁用健康列表或显示过期提示，只撤销本地写资格；点击开关时系统按需重新读取目录（过期点击多一次只读 Remote），上下文/选择/权限/证据一致才进入原有写前校验：同步核对已有证据并异步读取最新目录复核；每次点击只产生一个目标修改意图，不因重复点击反向切换，无关设置变化造成版本冲突时仍可按原有规则重新校验后重试一次（一次成功提交不等于一次物理写入请求）；不后台轮询。挂载/每次新连接各一次初始读取；同上下文手动刷新与写前校验双向协调合并、不互相取消，跨上下文/连接变化仍撤销旧代次并丢弃迟到结果。写前读取跨本地 TTL 但证据一致可成功；证据变化、真实 partial/stale/empty/failed、上下文变化仍零写并显示准确原因，真实目录读取失败或 Remote 授权失效清行；设置快照只读禁用编辑但不必然清空已展示目录；成功刷新只清除已解决的目录类错误，真实写错误与 retry target 保留；模型 pending 期间开关禁用并显示“正在保存…”，最后模型保护在本地 TTL 到期后仍保留。Profile/CLI 仍可写；CLI UI 使用四状态（inherited/base-value/explicit/unknown）与“恢复基础值/尝试恢复继承/取消编辑”，取消为纯本地零写，结果仅在真实确认回读后显示。混版风险未关闭，旧页仍能通用 mutate，受控换版属 8R/发布门。
- `v0.2.3` 以 Flat Ledger 重写设置页并移除旧保存/撤销实现：四个纯 TS 设置模块构建期嵌入
  client.js；即时写、字段级错误/可执行重试、跨标签 Web Lock 刷新与恢复、completed tombstone
  与归一 [] 安全核对；模型区简化为每模型一开关（无 All/Custom radio），稳定 inventory 与确认
  证据分离，enable/disable proof 贯穿冲突重试，只有可信完整目录下用户主动开启最后缺失项才
  归一 []；catalogue refresh 绑定 token 代际、fresh describe 与 revision/ABA 复验并等待 fresh
  probe，主动获取未应用区分 lock/storage/rejected；冷启动与首次目录共用 6 s 预算；固定说明位
  状态文案、错误来源绑定、常量成功公告、响应式/主题/键盘/常驻 live regions；旧 scope/radio/CSS
  清理由 `v023-ui-react-check`（S3-A 与 CSS 断言）覆盖，d0 源级烟测继续覆盖旧
  Section/ModelPicker、旧刷新实现、生产 slot 与源码形状。真实隔离 DSH rc4 + fake Codex
  Chromium 已重跑并归档：基础 18、高级 15、刷新/双标签 12、样式几何 7、新模型区 S5 43 =
  **95 项 PASS**；本地 flat demo 已重建为 [] 初态 + 新建模默认启用，demo 专用缓存前缀
  `dsh-codexcli-demo.catalogue.v2:` 经同源 jsdom 隔离反例 10 PASS（默认路径与清空 CLI 路径）验证不污染生产缓存。
- 后续拆分适配器、整理文档/测试目录的候选项记录在本地开发清单，不构成本文承诺的接口。


## Route migration runtime alignment

Route activation and persistence now share `planRawRouteMigration`. Activation uses raw presence plus evaluated effective routes/marker/disabled with no persistence proof, preserving minimal host compatibility when no versioned marker exists, conflict filtering and Agent preservation. Dynamic roots/config expressions therefore follow effective tables instead of resurrecting defaults from omitted raw fields. Persistence remains a separate proof-gated locked edit; activation never writes.


## Zero-route prewarm boundary (R1)

The activation prewarm and fixed-beat catalogue refresh are guarded by `profiles.length > 0`; migration, binding load/flush and explicit diagnostics remain. Zero routes intentionally mean no adapter registry and no automatic CLI/server activity, not plugin unload.
