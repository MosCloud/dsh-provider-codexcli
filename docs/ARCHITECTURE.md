# 当前架构

本文描述**当前主线代码**的真实结构与边界。版本计划和详细设计分别见
[`ROADMAP.md`](ROADMAP.md) 与仓库外的本地版本开发文档；历史设计稿见
[`docs/README.md`](README.md) 的文档索引。

## 1. 系统定位

默认 bundle 只注册一个公开 provider：`codex-cli`。主会话和子会话共用目录，
按 DSH Session 决定执行职责；下文 Work / Agent 指两种答复规则，不代表两个默认 provider。

- 复用本机已登录的 `codex` CLI 和订阅；
- 不创建新的 OAuth/API key，不自行刷新 token；
- 把 DSH 的 `LlmAdapter.stream()` 请求翻译成 `codex app-server --listen stdio://` 的 NDJSON
  JSON-RPC；
- 它是**模型路由**，不读取 `options.tools`/`toolHistory`；只有符合条件的内置 `codex-cli`
  在线普通根主会话在 `thread/start.dynamicTools` 声明委派与继续协作工具。宿主同时提供
  `list_agents` / `send_message` 时声明四个：`dsh_delegate`（新建 DSH 子任务）、
  `dsh_list_subagent_models`（只读选型查询）、`dsh_list_agents`（只读列出当前父可续聊的直接
  子任务）和 `dsh_send_message`（向指定直接子任务追加要求）；缺少继续协作所需宿主工具时保留原
  两个工具与旧能力前缀。只处理当前实际声明的 `item/tool/call`；其他请求不声明工具，不给通用
  工具或任意 Agent 路径，查找与发送只限当前父可续聊的直接子任务。Codex CLI 自己的原生命令工具
  仍可能在 Codex 沙箱里运行，且不进入 DSH 审批/会话工具日志。
- 固定委派需要支持 DSH 工具的父模型或用户显式提交的 `/codex-cli` 命令，以及
  `subagent_codex_local`、本地 spawn 和 `codex-agent` preset。其他 Codex CLI 父模型请求
  仍不能直接调用 DSH 工具。固定工具等待预设服务和经迁移证据
  确认的内置注册；同名自定义 provider 不满足依赖。旧工具显式覆盖不会被自动改写。
  接管时按宿主顺序核对 bundle、profile、home 和 overlay 的旧名覆盖。适配器注册要等
  重载才改变，但专用执行器每次读取快照都用当前原始配置和生效值复核内置路由归属。
- 保留旧版/自定义 `mode: agent` 的隐藏和仅子会话限制。旧 `codex-cli-agent` 未填 mode 时按
  agent 处理，显式冲突则拒绝；只使用宿主已求值配置，不重执行 `!!js`。

插件的公开/随包文件名包括 `cordis.patch.yml`、`locale/*.json`、`icon.svg`、
`client.js`、`lib/`、`docs/DETAIL.md`、`docs/DETAIL_EN.md`、`docs/CHANGELOG.md` 以及中英文 README。

## 2. 模块职责

```text
src/delegation.ts   仅在随包专用工具行注册，依赖内置路由、预设、工具与子会话服务；
                    实际父作用域定义、执行函数、代次、宿主限制和目录均须吻合
src/delegation-call.ts  仅内置 OpenAI 在线普通根主会话的委派与继续协作网关：稳定能力说明、
                    动态工具声明（宿主能力不足时回退旧两工具）、按需模型/任务查询、目标与默认值校验、
                    真实目录/回传关联、送达回执与旧排队标注；`dsh_list_agents` 与发送目标复核读宿主
                    `archivedSessionIds`，已归档子任务不列出、不递交并提示先恢复；资格或宿主能力
                    变化时调整工具，子会话/辅助/其他路由保持无工具
src/delegation-dispatch.ts  命令与自然语言工具共用的 ctx.tools.execute 封装：作用域、
                    审批后复核、原生目标预检、专用交接确认
src/delegation-selection.ts  单次选型规则、profile 独立记录与条件写入
src/delegation-settings.ts   Owner 专属 read/save，版本、权限与生效复核；旧 witness 不作写授权
src/speed.ts        内置速度候选、Owner 读写和单次执行前的资格判断
src/speed-target.ts 真实选型与会话归属；已卸载子会话只读可续聊投影和父目录
src/speed-store.ts  profile 私有的默认与会话意图、原子条件写入和主体摘要
src/index.ts        Bundle 入口：注册 model route/adapter、解析配置、共享 durable store/
                    coordinator/placement manager 与进程/目录生命周期；对外发布设置与连接状态；
                    读取宿主 attachments 服务，并仅为自有路由注册投影前新图检查；在 storageDomain
                    inject 作用域内建立归档联动组件、订阅宿主归档事件并统一清理；安装本实例的
                    模型范围校验许可并注册窄 Owner Remote
src/model-scope.ts  模型范围写入口保护：只在自己的 fiber 上监听 internal/config，比较原始
                    models 属性（不折算缺省/非数组）；仅实例内 AsyncLocalStorage 许可且许可中的
                    authorizeOwner guard 在提交校验时仍有效才放行；ModelScopeRemote 只接受
                    {revision, models} 并调用原生 settings.mutate 写单一 models set
src/adapter.ts      CodexChatAdapter（LlmAdapter）：模型路由、历史快照/摘要、
                    文件策略与 cwd 解析、线程绑定/重建/辅助隔离、turn 流式、取消/超时、usage；
                    合格主会话的动态工具声明、连接/线程/回合作用域与回调去重；
                    成功提交后按原 revision 异步同步线程已读；每个普通请求读取一次可选的
                    第三方 profile 注入开关快照；图片在 bindThread
                    实际状态确定后单次准备，readImage 校验字节/媒体类型→去重 image.url，失败/取消不派发；
                    `markThreadNeedsResume` 仅把匹配空闲的本地已提交缓存置 restored，供原生取消归档后重走 resume
src/archive-link.ts 用户主动归档/恢复联动（仅宿主事件驱动）：独立 storageDomain 表按 root 记录本次
                    原生 thread/archive 成功的当前受管线程；复用 placement/binding 与只读点查核对实际分组、
                    最后完成回合、忙碌/接管/手动移走；恢复成功只标本地缓存需 resume，不删绑定/线程
src/request-projection.ts 无 RPC 的请求投影：system/route/subagent 契约、可选第三方 profile
                    精确过滤、runtime/time 动态分区、输入分类与 TurnEnvironment 文案；用户图文 parts
                    保序进入 v3 语义 frontier，历史工具图转纯文本标记
src/route-migration.ts 版本化内置表（v4 合并 v1/v2/v3 出厂表）、原始/有效配置判定、
                    写前版本与归属复核、写后回读和冲突处理
src/binding-store.ts 绑定+placement ledger 的原子存储、per-session CAS、journal/Durable ack、
                    文件级只读保护、严格 v1 兼容/首次写前 0600 原字节备份与实例级迁移围栏
src/placement.ts    持久 placement/scope/pending/journal 类型与严格校验
src/session-coordinator.ts 共享 session gate、server generation、attemptedDirty 与进程内 clean registry
src/placement-manager.ts 展示生命周期：section 解析/屏障、候选 H staging、成功提交后 promote、
                    旧受管线程 retire、不确定 RPC 回读与恢复隔离；自身不删除/归档（用户归档联动在 archive-link），
                    另提供精确 live/archived 线程行与最后回合的只读点查
src/agent-answer.ts  Work/Agent 共用最终答复收集/选择：按 itemId 聚合 started/completed/delta；
                    相同重放幂等、可证明前缀扩展补齐（更长补齐、更短不截断）、低优先级阶段不覆盖 final；已记录非空 completed 被空 completed 覆盖，或两段非空正文互不为前缀时记 MALFORMED_RESPONSE；仅 full 终态快照权威并按 itemId/phase 合并，summary/notLoaded 非权威；成功终态后选最后 final_answer 或兼容回退，commentary-only 失败
src/agent-activity.ts 纯归一化：commandExecution/fileChange → 安全受限摘要与状态归约（有限
                    名称/数量、状态回退保护、未完成降级、50步/256字符/64KiB边界）
src/agent-activity-store.ts storageDomain 插件自有 KV（zod schema、串行写、flush、按 session
                    读取、Codex thread/turn 身份校验）；不写 Session 日志/模型/绑定摘要
src/agent-activity-remote.ts TypertRemoteService `codexCliAgentActivity/readTurn`：按 session
                    resource 授权；只等待当前会话已排队的写入，无 store 返回 unavailable
src/appserver.ts    单个长驻 codex app-server 子进程：启动参数、JSON-RPC 帧/请求关联、
                    可选 owner 反向请求处理（未认领仍默认拒绝）、detached 请求终态观察、超时/退出清理
src/catalog.ts      将 codex model/list + 本机 models_cache.json 映射为 DSH 模型/推理档位；按显式
                    inputModalities 与当前附件可用性开放图片能力，缺失/冲突不开放；source/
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
client.js           Flat Ledger 设置页：模型逐项开关；专用委派组合单独保存，冲突或回执不明先回读；
                    可选 settingsNavigation 时在模型页底部注册直达本页的快捷入口（无导航不注册）；
                    CLI 输入区展示握手确认的版本与生效配置来源，切换后未确认不沿用旧值。
                    可选 uiConversation 投影与 conversation.chat.node 以独立回合节点展示进度；
                    按 session + turn 合并/取消读取；原生 `/find-subagent` 跨主会话任务选择框，
                    子任务或所属主会话已归档时仍置灰、置后可搜但不可继续，选中给原生提示；
                    原生子智能体行尾操作槽保留侧栏箭头，悬停/焦点显示归档图标，归档行显示可聚焦
                    的已归档提示按钮与恢复图标；含构建期静态嵌入的 settings runtime 与同步版本号
scripts/embed-client-runtime.mjs 将编译后的四个 settings-*.js 转译为模块局部 CommonJS 嵌入
                    client.js 唯一生成区（无动态 import/eval/外部 require）
scripts/check-client-runtime.mjs 只读校验嵌入区与当前 TS 源码逐字节同源
scripts/sync-client-version.mjs  构建时幂等同步 client.js 的 PLUGIN_VERSION 常量
cordis.patch.yml    默认 codex-cli、codex-agent 预设（native registry allow:[]）、
                    subagent_codex_local（inject agentPresets + codexCliBuiltin）
```

`scripts/`、`probe/`、`compat/` 属于开发/验证基础设施，详见 §5。发布与升级工具也在开发侧，
不进入随包文件：`scripts/prepare-release.mjs` 只从已核验候选 tgz 和候选提交（`git show` 读取
`package.json`、`docs/CHANGELOG.md`、单文件工具）整理固定资产与 `SHA256SUMS`，只打印 GitHub
草稿命令；`scripts/dsh-provider-codexcli-update.mjs` 是仅用 Node 内置模块的单文件用户工具，
固定查询正式 GitHub Release、核对清单和摘要、复用本地相同包且不覆盖不同旧包。插件运行时
不新增更新器、常驻请求或管理页面；安装、换版和回退仍由 DSH 插件页或 CLI 完成。

## 3. 请求与线程生命周期

```text
DSH Agent loop
  └─ llm/stream（自有路由）检查未处理新用户图片：附件不可用或模型不接受图片时，在宿主纯文本投影前拒绝
  └─ CodexChatAdapter.stream(options)
       ├─ raw 快照/preflight → projectChatRequest：投影 base/messages、动态 runtime/time、
       │                          v3 语义 frontier（messageCount + digest，含用户图文 parts）
       ├─ classifyTurnInput 在做任何 RPC 前拒绝 reminder-only/no-content
       ├─ 解析当前 surface；sessionId 存在时等待 bindingsReady/同步 coordinator，
       │  查/恢复持久化 v2 binding，并校验/重建 Codex thread（raw assistant 原始块匹配）
       ├─ bindThread 返回实际恢复/换代状态后只算一次 turnPlan：可复用线程只取 fresh，
       │  重建取当前有效历史；仅对确实要派发的用户图片调用 readImage，按 attachmentId 去重复用
       │  编码后的 Data URL；派发前复核能力、附件和目录来源，失败/取消不 turn/start、不推进绑定
       ├─ thread/start：projected baseInstructions、model、cwd、runtimeWorkspaceRoots、
       │               sandbox、approvalPolicy:'never'、serviceTier；仅合格 OpenAI 普通根主会话
       │               带两个 dynamicTools，其余（含子/辅助/ephemeral）不带
       ├─ turn/start：TurnEnvironment + 当轮动态 runtime/time + fresh/完整 projected transcript（原生 image.url 按原位穿插），
       │              model、cwd、sandboxPolicy、effort
       ├─ 消费 Codex 通知：agentMessage delta、token usage、turn completed 等
       ├─ Work/Agent 共用 AgentAnswerCollector（itemId/started phase/delta/completed/空completed；full 终态 items 快照按 itemId/phase 合并、summary/notLoaded 不作权威、冲突 MALFORMED_RESPONSE）
       ├─ 17B：Work 缓冲不确定内容，成功终态后一次发布选中正文；Agent 同样仅终态交付
       ├─ 仅在 finish 完整交付成功后提交 binding+placement（durable ack）；失败/取消/提前断开不提交
       ├─ 已有受管 A 的替代候选 B 未确认：只向现有 placement.unresolved 追加 target_not_confirmed（S3，无 schema 升级）
       ├─ 09c：请求入口 SectionGuard 冻结规范化 threadSection+sectionEpoch，只可撤销；create/stage/promote/retire/commit 各门按原请求 authority 复核，已发送 token 原样回读但撤销不授 clean/active
       ├─ 10a：activity step 队列按身份合批，逐事件 trial reduce/校验，整批一次 put 成功后发布 records/omittedSeen
       ├─ 10b：每 session tail Promise，Remote 捕获该会话写入尾并等它；取消/等待后复查授权与 store；readTurn 按键取一条副本，兼容 readSession 仍 O(N)
       └─ 产出 DSH StreamChunk（block-start、text-delta、block-end、usage、finish）
```

关键行为：

- **文件策略**：DSH 的 `read-only` / `workspace-write` / `danger-full-access` 每轮显式映射到
  Codex `sandboxPolicy`；每轮携带 `cwd` 与 `runtimeWorkspaceRoots:[cwd]`，让目录/权限变化在下一轮
  生效。`approvalPolicy` 固定 `never`，DSH 不参与 Codex 原生工具审批。
- **线程复用与展示**：同一 DSH session 对应一个持久 Codex thread；`maxThreads` 只移出本进程缓存，
  持久 store 记录不丢；冷恢复会核对 latest turn，匹配后还须通过 v3 projected frontier 与原始
  assistant 内容摘要校验才复用同 thread，缺失/不匹配/不可验证时新建并重发历史。插件不会自动
  `thread/delete`；正常换代、失败或取消时不自动 `thread/archive`，只有你在 DSH 主动归档时才由下文
  的用户归档联动处理。普通受管候选先在
  `<threadSection> · 历史` staging，完整回答交付且 binding+placement durable ack、回读确认后才
  promote 到配置的 S；换代时仅 clean、completed、精确 turnId 且无用户接管/scope 变化的旧受管线程
  才 retire 到 H。已有受管记录时的失败/取消/未知保留并记未决；首次失败/取消及 legacy 绑定原样
  保留，不创建管理记录。**单写者假设**：本版只支持单插件实例；热绑定续聊直接 append，不查询
  latest-turn，不能保证发现其他 Codex 客户端的并发/先行推进，随后本路由成功 append 会成为最新
  记录；外部变化保护仅适用于冷恢复/resume、重载以及 retire 实际校验 latest 且发现异常的场景，
  不是跨客户端锁。
- **用户归档与恢复联动（0.3.13）**：只响应宿主 `workspace/session-archived` 与
  `workspace/session-unarchiving`，由 `src/archive-link.ts` 在 `storageDomain` 的 `ctx.inject` 作用域内
  建立（不依赖 apply 时服务已就绪），无启动扫描、无轮询，也不给普通回合增加 RPC。`session-archived`
  在宿主写队列中只登记同 root 队尾的后台工作并立即返回；候选为 root 与其 `subagents.listDescendants`
  的真实 child 行（子会话 header 须 `origin:'subagent'` 且 parent 对应），`archivedSessionIds` 中已
  独立归档的后代连同分支跳过，独立 fork 不在该目录。归档/恢复共享受管判定：store 可读且未 fence、
  binding 与 placement `active`/`confirmedCurrent` 的 generation/thread/lastTurn/section 一致、无待处理
  promotion/retirement/相关 inFlight、当前 `threadSection` 启用且仍等于归档时 scope、coordinator
  非 busy/非 attemptDirty、宿主 Agent 非 running。归档只按 `thread/list archived:false` 点查当前线程
  一次，并按 `thread/turns/list` 核对最后 completed 回合等于 `binding.lastTurnId`；实际 section 不符、
  active/systemError/ephemeral、已被其他客户端推进等均跳过。仅原生 `thread/archive` 成功后，才把
  `{sessionId,threadId}` 写入按 root 键控的插件私有 storageDomain `codex_cli_archive_links`（表
  `roots`）；写记录失败会回滚本次原生归档。外部已归档、旧代历史、未受管或忙碌线程不建记录。
- **恢复与重新接入**：`session-unarchiving` 只等待同 root 在途归档；该 root 没有记录时直接返回，
  不 `ensureServer`、不等其他 root 的 RPC。逐条确认 DSH 会话仍存在、binding/placement 仍指向同一
  线程，按 `thread/list archived:true` 点查一次并核对实际分组与最后 completed 回合后调用原生
  `thread/unarchive`；成功才删对应 link（空 root 记录一并删除），并只通过 `markThreadNeedsResume`
  把匹配且空闲的 adapter 本地缓存置 `restored=true`，保留 committed/binding。原生取消归档只把线程
  文件放回，热 app-server 直接 `turn/start` 会报 thread not found（Codex 0.180.0 隔离反例），所以
  下一轮必须走既有 `bindThread` 的 `thread/resume` → 最新 completed 回合校验 → 复用同线程，核对
  不上时才按既有安全路径重建。冷实例 `importBindings` 本就 `restored=true`。不直接清绑定，绝不
  `thread/delete`。手动移走/接管/会话缺失/原生失败逐条保留自己的 link 并给简短 warn，不影响其他项。
- **上下文投影与每轮环境**：`src/request-projection.ts` 按结构化来源投影 system/runtime/time 与
  角色消息，清理本 route 不可用的 DSH 工具/CUA/PTC/技能目录等说明，保留子代理身份/汇报职责、
  项目/技能/工具结果与未知自定义段；固定 RouteContract 与按真实 Session `origin` 派生的
  SubagentContract 进入 base。当前 cwd/文件策略/网络限制只进入 `turn/start.input` 的 TurnEnvironment；
  runtime/time 只在有效变化时按 raw 边界交付，重建只带最新有效状态，均不进入 v3 digest。
  只有提醒而无新任务的尾部在任何 server/RPC 前被拒绝；畸形快照成为状态屏障并强制安全重建。
- **自然语言委派与继续协作**：仅内置 `codex-cli` 在线普通根主会话在存在真实 DSH 回合且当前
  `ownsTurn()` 时取得 `DelegationAccess`。能力说明与实际声明的工具集绑定同一稳定前缀，不含实时
  目录、选型或任务状态。宿主同时提供 `list_agents` / `send_message` 时声明四个工具并使用相应
  稳定前缀。缺少任一宿主工具时保留 0.3.8 的两个工具、旧能力前缀和行为。线程复用沿用 v3 前缀
  摘要：旧线程首次获得或改变工具集能力时按需新建并带入历史，之后复用新线程，
  `thread/resume` 不追加工具。每个活动回合记录连接、线程、回合、父 Agent 与作用域。
  `item/tool/call` 按内部 `callId` 同步认领去重，核对当前连接、线程、Codex 回合、原 DSH 回合、
  当前声明工具集及实时权限，重复、错连接、过期、撤权均不调用。
  `dsh_delegate` 复用 0.3.7 选型、专用默认值和 Auto：OpenAI 目标走内置 `subagent_codex_local`，
  其他获准提供方走原生 `subagent`。`dsh_list_subagent_models` 只读走宿主 `list_subagent_models`；
  请求明确 provider 时，结果回传前只对 `Reasoning efforts:` 之前的模型行去掉一次精确的同
  `provider/` 展示前缀，保留真实 ID 中的 `/` 和渠道，不改提供方列表、档位行、授权与派发匹配。
  `dsh_list_agents` 按需经 `ctx.tools.execute` 调真实 `list_agents`，
  再与当前父任务索引按 name 取交集，排除自身、非直接、未按 0.3.8 规则归属及不可用的项，只读
  不唤醒不发送，查询或解析失败明确返回失败。`dsh_send_message` 只收准确任务名与非空正文，先由
  任务索引 `continuation` / `matches` 确认直接归属，再由宿主 `resolveName` 对照真实子会话 ID，
  审批后及实际交接前复核，经宿主 `send_message` 发送。只有单条批次、同调用 ID、实际走过宿主
  工具且返回非空 `messageId` 才登记送达，失败、拒绝或无确认不报送达。所有调用经
  `ctx.tools.execute` 走宿主审批、策略、限额和取消，不等待、不轮询、不伪造命令或事件。
  `dsh_delegate` 成功只返回任务名、实际选型和未完成状态；`dsh_send_message` 成功只返回送达回执
  与 `messageId`，不代表处理或完成，结果仍由 DSH 在同回合下一步或后续回合自动送回原在线父会话。
  当前请求内已确认的 `dsh_delegate` 记录结构化受理信息（选型、任务号、标题），已确认的
  `dsh_send_message` 记录送达信息（任务名、标题、messageId）。普通主会话 Codex 正常结束且没有
  可用正文（含全空白）时，只用这些结构化信息完成中间步骤。已有正文原样保留，普通空答复、查询、
  拒绝、失败和中止保持原语义。旧命令入口、普通对话和非目标路径保持原行为。
- **跨主会话找回任务（0.3.11，0.3.13 扩展已归档展示）**：客户端原生 `/find-subagent` `popupSelect`
  只列 Host 授权列表中真实 `origin:'subagent'` 且父为普通主会话的可续聊直接子行；用
  `remoteAccess.source` 核对父 `session/follow` 与子 `subagents/prompt`，非当前格式和非
  `continuable` 不列出，不把仅由父投影合成的 `list.byId` 行当授权。父或子已归档的本地可续聊
  子任务仍保留为可用项之后的灰色、可搜行：业务状态用 `archived` 与稳定的 `archivedReason`
  （`parent`/`child`/`null`，父子都归档优先主会话），badge 用本地化归档文案，detail 先算共同
  owner 标题（同名同父需要时含 `#短号`）再拼短恢复指路；对应恢复提示由稳定原因选择，父子都归档
  优先主会话。纯视觉样式只按选项本地化无障碍标签后缀置灰，不用译文判定业务，不禁用指针；鼠标、
  Enter 或 Tab 选中灰色项都经宿主正常 settle 到 `onSelect`，用可选的公开
  `contextMenus.notify(text)` 给一次原生提示后由宿主收起，不导航、不恢复、不发消息。普通项恢复后
  回到可用列表，按原任务名选中仍打开同一原地址。优先复用摘要已有的 `subagentCatalog`（可为
  idle），只有已授权子行缺目录才按需刷新该父投影；不逐条读子历史、不给无任务的主会话额外读
  投影、不常驻轮询。选中值只用原生子 ID，普通项选中时读取最新列表重新确认关系、权限和归档，
  弹出选择框后才归档仍会拦截；再通过 `sessions.using(parentId, {source:'workspaceOperation'})`
  接入目标主会话并 `uiWorkspace.openSession(address)` 打开原来的子会话；查找不激活，选中只接入
  目标主会话，不发消息或触发推理。追问走既有子会话续聊，结果仍回原直接父会话；原列表、模型工具
  与委派不变。
  客户端贡献提供用途标题「查找已委派子智能体」、次要指令名 `find-subagent` 与右侧提示「跨会话查找并继续子任务」。
  rc.5 服务端 `CommandDescriptor` 只有 `name`/`description`/`input.hint`，不支持 `label`；
  `/codex-cli`、`/delegate` 仍由服务端注册，`description` 分别为右侧提示「交给 OpenAI 模型处理」
  「指定提供方和模型」，`input.hint` 保留可复制短例。模型侧 `dsh_list_agents` 与 `dsh_send_message`
  也读宿主 `archivedSessionIds`：已归档子任务不列为可继续，点名发送被拒绝并提示先恢复，恢复后可用。
- **原生子智能体行尾操作（0.3.13）**：客户端在 `conversation.session.panel.activity.item.actions` 以
  key `subagents`、priority -1 覆盖原生行尾入口，保留原右侧栏打开按钮的 `data-subagent-open-aside`
  与 `subagentchat` resource 地址；只接管该槽，不接管整行、管理页或全局事件。按真实 `itemId`、
  子会话 `origin/parentId`、所属主会话 `subagentCatalog` 条目、本地 listed 状态与
  `remoteAccess.source('session', id, 'workspace/archiveSession'|'workspace/unarchiveSession')`
  复核；external、缺任务、错父或不可用者不渲染。活动本地任务悬停/键盘焦点时显示原生 Tooltip 与
  归档图标，平时保留时间；运行中不显示归档且不 `stopActivity`。归档行把本地化归档标签做成可聚焦
  的提示按钮：仅点击或按 Enter/Space 激活时经可选 `scope.get('contextMenus')` 的公开
  `notify(text)` 显示一次原生恢复提示，仅聚焦只保留焦点样式，不显示提示。作用域样式只让含归档
  控件的动作容器改为静态定位，使提示按钮的伪元素以原活动行为包含块覆盖不可交互正文，灰色任务名
  点击也能触发；恢复按钮保持独立层叠在伪元素之上且可单独点击。不修改宿主 DOM、不挂全局监听、
  不接管整行、不新增提示系统。动作调用 `uiWorkspace.archiveSession/unarchiveSession`，以 workspace
  store 为状态真源，不乐观改状态，失败只诊断并复位 busy。图标 primitives 的静态 `require` 与唯一
  样式的安装/卸载都放在行尾服务的 `ctx.inject` 回调中并经同一 `scope.effect` 管理，服务不可用时
  不触发；视觉只用公共 data 属性与上述本地化无障碍后缀，无隐形字符、无私有 class、无旧 VM 兜底。
- **旧排队结果标注**：任务索引在消费父 `user/message` 时复用发送者、任务归属和消息 ID。
  `dsh_send_message` 在审批后、实际交接前快照父实时 `inbox.nextStep` / `inbox.nextTurn` 中属同一
  子任务的既有 `agent-message` / `subagent-settled` 消息 ID，宿主确认送达后才登记。该消息消费时
  按同消息 ID 与发送者一次性标为「发送前已排队」并移出待消费集合，旧消息正文保留且标记不随
  后续发送改变。其他反馈和结算仍按实际发送者、任务索引、宿主消息顺序和内容判断，不按任务文本
  猜测，不承诺每条异步结果与新要求一一对应。无新增任务库、持久表或轮询。进程重启后未消费的旧
  排队标注不保留，已消费记录和正文不重写。
- **图片能力与原生派发**：目录只对 `model/list` 明确声明 `image` 且当前可读附件的模型开放图片，
  同 ID 模态缺失/冲突收紧为纯文本；`listModels`/`resolveModel` 与派发前校验一致。模型支持时，
  适配器用宿主 `readImage(ref, signal)` 的校验后字节和实际媒体类型构造内联 `image.url`，不传本机路径、
  不落临时文件；同一请求内按 `attachmentId` 复用编码，按 projection 的原顺序输出。可复用线程只发
  fresh，重建才重放当前有效历史中的图片；`offloaded` 的旧图不读字节，沿用宿主省略文字。
  任何应发图片读取失败、能力不再支持或取消，整批在 `turn/start` 前失败，不推进成功绑定。
- **并发与辅助隔离**：同一 session 的普通带 `sessionId` turn 由共享 gate 串行；辅助 purpose
  （无论是否携带 `sessionId`）与 sessionless 调用始终使用独立 ephemeral thread，不占 binding、
  pool、session gate 或 placement，也不参与分组；辅助 purpose 取消/超时按所有权 interrupt 而不
  停止共享 child。辅助调用保留 producer system/messages，强制 read-only/no-network surface 和
  TurnEnvironment，不读取/修改 chat binding；sessionless 普通聊天也 ephemeral 且仍走 chat 路径
  （包括其取消/超时行为），不因无 `sessionId` 就当作辅助 purpose，但不持久绑定。
- **身份和请求**：辅助 purpose 优先隔离。正常带 sid 请求只判定一次 Session 来源；只有
  `subagent` 在投影中加入委派职责并走 Agent 答复规则。side、rewind 和主会话走普通规则。
  从其他模型切入时只接受来源和引用完整的既有 persona 替换，不移动其他中段系统指令。
  无 sid 普通请求和辅助请求临时、只读，不占用持久绑定；找不到已声明的 sid 则拒绝。
- **目录与派发**：内置路由在创建子会话前可独立精确解析，不要求提前知道身份。
  仅接受当前源新鲜完整目录内的启用模型。确认空或全隐藏与读取失败分开处理。
  启动/恢复线程和发送前复核 Session 对象、cwd、策略、目录来源、模型、档位和允许范围。
  `routeState.registered[].builtin` 标记已注册的内置实例。Owner 目录可另带
  `routeState.builtinPlanned`，说明当前配置是否仍选用内置路由。仅当两者均为真时，
  设置页才把继承项或已识别的旧默认项合并显示；这不代表已写回配置，也不是写入授权。
  Owner 目录视图还可带可选 `cliVersion`：仅当前可接受服务实例的握手 `userAgent` 中明确的
  产品版本（不含预读 `--version`、系统与客户端尾部），切换来源、无握手或无法识别时不返回；
  客户端解析器只接受三段数字 `x.y.z`，缺失或非法仅影响版本展示，不进入目录身份、代际、TTL、
  模型范围或写入证据。
- **答复与提交**：成功终态后只交付一次选定正文。普通规则兼容单项纯 delta，显式空完成项
  不恢复增量；子会话必须有完成项，空 final 可沿用该项累计文本。失败、取消不发布半截或
  自动重放。首次交付、finish 和消费完毕提交绑定或 placement 前，复核请求开始时的 Session
  引用及当时可确认的开放回合。失效不报成功；若 finish 已交付，则跳过提交。
- **已读同步**：仅内置 `codex-cli` 的普通主会话与子 Agent，在完整交付答复且绑定提交成功后，
  使用本线程本轮 `thread/readState/changed` 回执的原始 revision，通过现有连接异步发送一次
  `thread/readState/update`（2 秒观察超时，不重试）。仅首条未读为本轮时生效；旧未读、手动
  未读、取消/失败、回合归属失效、提交失败以及辅助、无绑定、侧聊、回溯和自定义路由均不写入。
  回执不计入生成活动或空闲计时，不改变 DSH 完成通知、结果回传、分组或设置，也不额外读取
   线程或调用模型。桌面端实际刷新表现需单独验收。
- **标题同步**：仅内置 `codex-cli` 的普通主会话与子 Agent，在完整交付答复且绑定提交成功后，
  通过现有连接异步发送一次 `thread/name/set`（2 秒观察超时，不重试），名称为 DSH 当前 `title`
  投影或子会话自有 `subagent.label` 加「子任务 · 」前缀；`session/title` 处理主会话晚到标题与
  手动改名，重启后明确用户改名按已提交的单条绑定定位线程。按线程与名称内存去重，回合在途不写
  旧线程，恢复已有名称或名称字段缺失时不覆盖，仅在明确为 `null` 时补写；失败不影响答复、已读与
  续聊。不轮询、不扫描、不新增持久化或模型请求，也不保证离线补发。改名后可能需要切回桌面窗口才看到更新。
- **原生活动**：主子共用可选 sink。只用请求开始时确认的 DSH turn；Codex ACK 返回后
  归属仍匹配才以该回合和 Codex 线程/回合 ID 开始采集，不改挂新回合；
  步骤按 itemId 归并，终态不重开。只认单一、明确的 commandActions，按 v1 label 中的
  `@1:` 前缀区分读取、列目录、搜索、通用命令。读取和列目录可附校验后的末级名，不解析 shell；
  完成事件可补全缺失信息。旧可执行名按通用命令显示。fileChange 只报数量。
  满 50 步先淘汰列表中最靠前的已结束项，全在途则省略新项。淘汰和溢出的 ID 共用
  omittedSeen，以批写成功为发布边界。不写模型历史或绑定摘要。
- **对话内展示**：仅当本次执行有归一化步骤交给可用的活动存储，
  才在 finish 的 `replayState.response` 附 `codexHasSteps: true`。不等待存储，不传明细。
  rc.4 先判定过程成员，再挂载组件。仅已关闭回合的末步 assistant/message 带此标记时，
  `codex-cli-activity` 才使用 `groupTree: 'process'`，其余用 `'turn'`，保持节点键不变。
  每次 step/start 单独记录前驱路由，用于排除尚未切换的 lastUsed；在途改选不追改本步。
  实时只认内置和兼容 ID；历史不猜路由归属，按授权单键与末步起点排除先前执行。
  主子会话各看本轮，可见且运行中立即读一次，返回后至少
  520 ms 再读；同会话串行，按键合并。隐藏、断连、结束或失权停止，换连接清缓存。
  单次执行结束不封存 DSH 开放回合，插话后换执行就替换步骤。实时读取不填历史缓存。
  运行中动作位于原生状态前，超过三行滚动。历史按可见回合懒读，答复前优先随原生用时
  展开；未标记的旧历史无原生入口时，授权读到步骤才独立显示步数。清单按窗高最多 3/5/7 行，打开定位
  已存末尾，上翻暂停跟随。用时由宿主显示。存储或授权 Remote 不可用不影响回答。
  原生组初次展开只显示步骤标题，步数按钮仅开合明细；外层开关保留本轮内层选择；
  全局关闭折叠时标题不可点击。仅展开明细合并保留列表中相邻成功的通用命令，省略数只计入标题。
- **协议升级**：Codex app-server 的协议 schema 由生成的证据锚定；更新 CLI 不靠猜字段。
  流程见 [`CODEX-UPGRADE.md`](CODEX-UPGRADE.md)。
- **路由默认值升级**：v4 只合并准确出厂表（v1 Chat、v2 Chat + Agent、v3 Work + Agent）。
  旧 Chat 和旧版迁移生成的 Work 仅允许省略 `mode: chat`，其他字段和 Agent 仍须精确匹配。
  未声明 routes 继承随包配置，不制造 override；空表和全禁用保持关闭。非路由字段含表达式
  不妨碍静态路由归属证明，但整份配置禁止自动写回。部分/冲突、根或路由动态、
  同名自定义、未来版本或来源不明不强写、不抢占。写入要求原始配置与有效配置一致，
  目标 profile 可证明，锁内复核 revision、实例和原树，单次更新并回读。旧会话、绑定和
  全局选择不迁移；旧 ID 失效需重选。各自定义 provider 仍使用独立 adapter。

### 内置路由的单次请求速度

目录读取时并行记录同连接的账号与工作区摘要，不等待该查询来发布模型。
速度设置取启用模型的并集，会话看下一次选型；精确档位还要通过策略及完整开关列表。
默认标准，子会话不继承父覆盖。拟加速的执行在取得实际线程后，按该线程复核；
切换账号或失去资格时回标准，不替换付费档。已禁用的模型仍拒绝派发。

内置路由的主、子会话执行显式发送 `turn/start.serviceTierForTurn`，包括标准
`default`，避免继承线程旧值。速度不参与绑定、历史比较或重试；辅助、无会话和
自定义路由不注入该字段。单轮请求不证明上游实际加速或计费。

客户端在原设置页和宿主模型菜单的 options / pane 插槽接入同一 Owner Remote。
按连接、会话和宿主 modelDirectories 的当前选型共享一份只在订阅期间存在的快照；
保存后回读确认。闪电只看当前有效档位。快照的 `wantsAcceleration` 只表示用户是否
选择加速，不透露不可用档名。即使本轮回退，仍按偏好展示失败提示并由 input.right
在执行结束时触发一次共享回读。若聚焦刷新未结束，以同一快照上次确认的偏好
判断是否使在途读取失效；丢弃过时结果，串行合并回读。标准偏好不触发这次读取。
仅标准可用且仍有加速意图时，菜单允许显式保存本会话标准，不自动覆盖偏好。
已卸载子任务的工作目录来自已验证的 workingDirectory 投影；
与已加载线程不符时不提供加速。

## 4. 当前边界

- 图片只在模型明确声明支持且 DSH 附件可读时作为原生图片输入发送，支持主会话与可续聊子会话的纯图、图文混排、多图、重复图及移除。文本模型或模态缺失/冲突时不开放图片：新增图片由宿主/插件在投影或派发前拒绝并保留草稿，不静默降级；旧图在纯文本模型下由宿主换成省略说明，仍可纯文字续聊，切回支持图片的模型时按当前有效历史恢复。普通文件仍不发送原始字节，只以文件引用或文字说明处理；辅助请求含图片拒绝。宿主已省略/卸载的旧图不补回，历史恢复与重建只使用当前有效历史。图片不写入插件绑定、设置或活动摘要。
- CLI 协议不提供采样参数（`temperature`/`top_p`/`max_tokens`/`stop`）；推理内容不透传。
- 原生工具执行不受 DSH 审批/日志管理；`danger-full-access` 包含 `~/.codex/auth.json`。
- DSH 的 `options.tools` 当前不发送给 Codex；只有插件自有的委派与继续协作动态工具在合格主会话
  声明。宿主缺少继续协作工具时保留原两个声明；DSH UI/上下文估算仍会记录并统计宿主工具定义。
- 当前持久化容器仍是 **v2**（`PersistedBinding` 字段与顶层 placement ledger 不变）；合法 v1 文件经严格校验后以空绑定起步，首次写前独占保存原字节至 `${file}.legacy-v1.orig`（0600、sync、读回比对、源字节复核），成功后仅写 v2；任何坏行/半套扩展/未知版本整表阻断，迁移失败或未知结果进入实例永久写围栏并需重启重载，备份不自动回滚；前沿摘要使用
  投影后的 `dsh-provider-codexcli:history:v3`（含 policyVersion、projected base/messages），
  assistant 摘要仍覆盖最终单文本回答。旧 v2-digest binding 仍可 load/resume/verify，摘要不匹配时
  经既有 placement 生命周期安全重建；文件损坏/未知 placement 保留原样并禁用管理。完整原子语义由
  `src/binding-store.ts`、`src/placement.ts` 与对应探针固定。
- **用户归档联动记录**：仅成功联动后保留最少恢复地址，使用独立 storageDomain `codex_cli_archive_links`
  的 `roots` 表，按 root 一个值记录 `{rootSessionId, links:[{sessionId,threadId}]}`；不写入 v2 绑定/
  placement 文件，不改受保护协议与绑定格式。恢复成功/确认不再归档后删对应 link，空记录删除；
  其他 root 的记录不读取也不修改。
- **专用新建**：插件持有工具，DSH 持有审批、预设、spawn 和会话。无覆盖只读专用记录；
  显式选择另查宿主允许表，关闭时只允许匹配父当前路由。只给模型也清除原档位。
  `agentOptions.reasoningEffort` 在 Auto 时是自有的 `undefined`，只在交给 manager
  前构造。服务深度为上限，工具行可用数值 `depthLimit` 收紧，不沿用旧 `maxDepth`。
  旧模块名限定的覆盖即使被 Cordis 跳过也要识别，升级按停旧重启处理。
- **显式命令**：仅真实内置路由随宿主服务注册 `src/delegation-commands.ts`。
   Gateway 负责指定会话的命令权限；handler 记录派发开始时主会话的 `provider` 与 `model`，
  在预检和创建前核对原 Agent、Session、在线普通根身份及两者未变化，并确认父作用域内的
   实际工具。两者通过 `tools.execute` 走宿主审批与策略。`/codex-cli` 接受任意提供方的
   在线普通根主会话，子任务仍走内置 `codex-cli` 专用工具；`/delegate` 只接受 OpenAI
   （`codex-cli`）主会话，继续走启用显式选模的原生本地 spawn 和获准的其他模型。
   拒绝文案按命令区分，不把离线或切换的主会话说成只支持 OpenAI。两条命令在父会话检查后
   按本地规则解析开头选型：`/codex-cli` 简称对到启用目录，讨论句按普通正文走专用默认，
   `/delegate` 先在完整目录确定基础或指定渠道再核对授权；多候选与无法判定时提示改写或完整
   ID，零创建，不调用推理。审批后复核，命令不直连 manager；受理需同时确认 activation、
   名称解析和本父目录。回执在编号前显示最终交接确认的选型，断连或回执不明不重发。
- **任务关联**：`src/delegation-task.ts` 从本 Session 自有事件增量关联命令 ID、
  目录子会话和结构化通知来源；旧命令仍要求 `command/run` 来源，仅本版专用任务名
  `dsh-<12 hex>` 允许直接匹配真实 continuable 目录项，普通原生子任务不归属；冷恢复重建，
  无额外持久表。仅内置普通父的输入投影在
  指纹计算前为匹配通知标注原短标题、任务名、事件序号和结算状态，不另发消息。
  同一索引为继续协作提供 `continuation` / `continuationTasks`，只返回当前父可续聊的直接任务。
  `rememberQueuedNotices` 仅保存发送时父实时收件箱中同子任务的既有反馈/结算消息 ID，消费时按
  同消息 ID 与发送者标旧一次并删除；不新增任务库。子主动发言不是终态，已建立的关联不因迟到的
  失败回执而丢失。
- **配置边界**：`profileContext.dir/codex-cli-delegation.json` 为单一私有记录，
  未配置才用出厂值；保存意图而非当前默认档。跨进程文件锁内复核版本、归属和授权并原子替换。
  写后由同一派发逻辑重新解析，未确认不能报生效。通用 settings 不持有该记录，仍管理模型范围
  的展示与受控写入。
  `models` 仍是同一份 volatile 设置，但 1.0.0 起通用 settings 的 mutate/update/replace/unset
  只能在没有原始 `models` 变化时通过；模型范围只能由插件实例的 Owner Remote
  `codexCliModelScope/save` 以明确 `set ['models']` 写入，旧配置、显式 `[]` 与缺省继承的
  原始属性语义保持不变。旧页面通过通用入口改其他共享设置的风险与整体混版门禁仍待评审。
  Owner 目录读取随内置路由报告 `routeState.dedicatedRegistered`（`codexCliDedicated` 的实际注册）。
  本页范围收窄在开关首写、冲突重试、手动重试和旧范围恢复前复核目标，不从网络失败推断工具缺席。
  `DelegationSettings` 的 read/save 与委派共用 prepare/resolve，设置访问不主动预热目录。
  只有运行中的解析器确认同一保存版本才报告已生效。普通委派、全局默认、已创建 Session 不读此记录。
- 无预设服务时模型路由仍可运行。活动界面只覆盖
  command/fileChange 安全摘要，不做正文增量、完整日志或通用工作流状态机；真实
  桌面视觉走查与完整 live verify 仍需授权。

## 5. 验证与证据

`scripts/verify.mjs` 是分层交付门禁，保留 38 项原始职责映射（35 子命令 + 3 尾检），其中 `version guard` 拆成 offline/host/cli，另含 host fake g0 责任与 0.3.3 的 image-dispatch 离线步骤。`--offline` 只跑离线层；`--host` 加隔离宿主/假 CLI；`--cli` 加可硬阻断推理的真实 CLI 检查（当前 e0 显式 BLOCKED）；`--live/--full` 需显式 `--authorized-by`/`--budget-turns`，真实 live/full 在 Step 29 共同选型门前仍明确 BLOCKED；裸/仅 quiet/未知/冲突参数退出 2 零子进程。脚本静态导入仅 Node 内置模块，重依赖执行时动态加载。当前不宣称完整 verify 通过：

- 源码类型检查与构建、`lib/` 与源码一致性；
- DSH 版本/声明/tarball 兼容基线（`compat/`、`verified-compat.json`）；
- Codex 协议 schema 自检与升级探针自检；
- v0.1.1 离线假服务/存储探针：协议契约、辅助所有权、store 契约、执行协调器、展示生命周期；
- v0.1.2 上下文投影离线探针：纯投影/v3 digest、`TurnEnvironment`、动态 runtime/time、输入分类、
  子代理严格模板、helper 只读与旧 v2 digest 经真实 placement 的迁移；
- v0.2 离线探针：agent route policy/最终答复聚合/答案与状态归约、真实 storageDomain + Gateway
  授权读、隔离 DSH 运行时 + fake Codex 的完整委派/续聊/停止/模型拒绝/断连不重放、客户端
  对话内进度节点渲染与真实 Cordis Client Gateway namespace 注入；
- `v020-agent-route-check.mjs` 导入统一路由、专用委派与显式命令的 `v030-*` 探针、
  `v031-speed-check.mjs` 以及自然语言委派探针 `v038-delegation-call-check.mjs`（另导入
  `v038-delegation-dispatch-check.mjs`）：覆盖能力前缀/工具声明、旧线程按需重建、连接/线程/
  回合/callId 去重与 `ownsTurn()`、HuoShan 基础 Flash、Terra low、默认值与审批后复核、真实目录
  与回传归属；同时覆盖同主会话继续协作的列表交集与只读、准确任务名/身份核对、审批后及交接前
  复核、送达回执与空结束回退、旧排队消息按实时收件箱 ID 标旧及文本保留、错误目标/其他父零发送、
  查询失败非空和缺宿主工具时回退原两工具。隔离 Desktop 浏览器和 npm 交叉验收另存本地证据，
  不是默认 verify 步骤。
  `v0311-find-subagent-check.mjs` 同由该探针导入，覆盖 `/find-subagent` 的授权真实子行筛选、同 label
  且同父标题短号与准确原地址、父/子归档灰色置后可搜不可继续及对应原生提示/恢复后原地址、
  权限/陈旧关系负控、摘要 idle 目录复用与缺目录按需单父刷新、查找不激活、选中只接入目标主会话且
  不发消息或触发推理、冷父 `sessions.using` 顺序及中英文；不新增 verify 调度条目。
  `v0313-archive-link-check.mjs`（后端联动）与 `v0313-archive-ui-check.mjs`（原生行尾操作/灰色
  查找项/作用域样式）也由该路由探针导入，不新增 verify 调度条目：覆盖真实 Cordis 晚到
  storageDomain 接线、子任务先独立归档/父归档恢复隔离、快速恢复、新实例从 storageDomain 恢复、
  热缓存 resume 与原线程复用、漏 resume/错误目标负控、关闭 `threadSection` 跳过恢复、外部已归档/
  手动移组/接管/忙碌/未确认等过滤；界面覆盖 slot/priority、Tooltip/可访问名称、原箭头属性与
  右栏地址、归档/恢复成功与失败、运行中不归档、权限端点、中英、归档提示按钮及原生通知、
  样式单次安装与卸载。宿主真实
  CLI 联动与隔离 rc.5 Web 原生菜单验收另存，不算默认离线门禁已覆盖真实模型或真实 CLI。
  `v100-model-scope-check.mjs` 同由该路由探针导入，覆盖原始 `models` 属性比较、继承缺省与
  显式 `[]`/非数组互写拒绝、其他 fiber 隔离、Owner Remote 成功/恢复/冲突/非 owner/非法请求、
  排队取消时校验点零提交与旧实例许可隔离。
  速度菜单、失效提示和恢复由 `v023-ui-react-check.mjs` 覆盖。
  设置页独立探针覆盖控制器、事件、目录刷新与客户端桥接；离线门禁直接运行真实 ReactDOM/jsdom
 的 Flat Ledger 交互、双标签设置集成和目录刷新代际检查。d0 源级烟测不能替代真实交互；
- `v033-image-dispatch-check.mjs` 在离线层覆盖显式模态与附件可用性、同 ID 模态冲突两种顺序、
  原生 `turn/start.input` 顺序与字节/媒体类型、重复图复用、A→文字→B 续聊、冷恢复复用与失效重建、
  读图失败/取消不推进绑定、投影前排队新图拒绝及辅助请求限制；隔离 DSH Desktop/npm rc.4 宿主与
  真实 Chrome 验证输入框粘贴、原生文件选择、移除、文字追问、纯文本模型提示和子会话发送；
- `v030-commands-check.mjs`（由 `v020-agent-route-check.mjs` 汇入离线门禁）覆盖非 OpenAI 主会话的
  `/codex-cli` 默认与显式选型、`/delegate` 与子会话入口拒绝、父模型/提供方变化、未授权和档位负例；
  本地隔离 Desktop/npm 假父模型 + fake Codex 另验证结果回到原父模型、同一子会话续聊及 OpenAI
  父原 `/delegate` 路径。该宿主联验是本地验收证据，不是默认 `verify` 步骤；
- `v024-package-gate-check.mjs` 独立校验实际包与错误变体。`v024-package-host-smoke.mjs`
  另需显式提供 `V024_TGZ`，通过隔离宿主安装该包，核对统一目录、专用工具、续聊与回传；
- `v0310-release-update-check.mjs` 由 `package-shape` 步骤用同一实际打包产物执行：在临时提交
  和离线 `fetch` 桩上验证候选整理不混入脏工作区、清单/摘要/草稿命令、更新工具的检查、下载、
  本地复用与错误拒绝；真实打包段读取当前 `package.json` 版本，`0.3.9 < 0.3.10` 数值比较保留
  独立固定断言。测试资产不随包；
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

- 当前安装/使用：[README.md](../README.md)、[README.en.md](../README.en.md)、[DETAIL.md](DETAIL.md)、[DETAIL_EN.md](DETAIL_EN.md)
- 当前架构：本文件
- 维护经验与常见反模式：[MAINTAINER-GUIDE.md](MAINTAINER-GUIDE.md)
- 高层计划：[ROADMAP.md](ROADMAP.md)
- 版本变化与修复记录：[CHANGELOG.md](CHANGELOG.md)、[FIX-LOG.md](FIX-LOG.md)
- 迁移/操作手册：[CODEX-UPGRADE.md](CODEX-UPGRADE.md)、[P2-7-MANUAL-WALK.md](P2-7-MANUAL-WALK.md)
- 文档权威表与历史文档索引：[docs/README.md](README.md)
- 面向代码代理的仓库规则：[AGENTS.md](../AGENTS.md)

## 7. 历史演进与稳定边界

以下按版本记录历史边界，旧 Work/Agent 双路由只作历史；当前默认只有统一路由 `codex-cli`。

- `v0.1.1` 在不改变外部路由名称和权限语义的前提下，实现共享 durable store/协调器、辅助请求
  所有权隔离与受管展示生命周期：同一 session 稳定复用/安全换代，成功提交的线程唯一进入 S，
  旧受管线程按证据退休到 H，且不自动删除/归档（用户主动归档联动见 0.3.13 `src/archive-link.ts`）；
  公开高层范围见 [ROADMAP.md](ROADMAP.md)。
- `v0.1.2` 已实现请求上下文投影、动态 runtime/time 增量、子代理/路由稳定契约、辅助请求
  read-only/TurnEnvironment 与 `history:v3`（保持 v2 持久化容器）；compaction 裁剪不在本版启用。
- `v0.2.0` 已实现 `codex-cli-agent`：DSH 本地 Codex CLI 子智能体，使用 Codex 自身原生工具
  而不注入 DSH 工具，并可从 DSH 侧栏进入子会话查看主要执行步骤和最终回复；
  当时 `codex-cli-chat`（v0.2.2 起 Work）路由保持。活动摘要为受限的本地持久数据，当时的展示入口复用
  `conversation.chat.turnTail`；真实桌面走查/live verify 属授权验收。
- `v0.2.1` 修复升级迁移：旧 profile 显式保存的 chat-only `routes` 自动补入 v2 agent default
  并写回版本标记，保留用户既有自定义；显式 `disabledDefaultRoutes` 可维持纯聊天。
- `v0.2.2` 将 `codex-cli-chat` 重命名为 `codex-cli-work`（保留 chat 执行路径）、完成 v3
  配置迁移，并从公共模型目录隐藏 `codex-cli-agent` 保留固定委派。本开发态不兼容历史
  OpenAI 主/子会话旧模型选择；需要宿主菜单过滤的严格方案不在本版范围。
- `v0.2.3 + 8S`（历史阶段，现行由 8R-B live owner Remote 模型编辑取代，条件见 `docs/DETAIL.md` 与 README）：设置模型区临时只读阶段曾禁用获取按钮与所有模型开关，旧 marker 仅提示并在显式恢复时写一次 `models`。当前 8R-B 在可信 live owner 目录、可写快照与健康完整证据下保持模型开关可操作：本地写证明 TTL（5 s）自然到期不再禁用健康列表或显示过期提示，只撤销本地写资格；点击开关时系统按需重新读取目录（过期点击多一次只读 Remote），上下文/选择/权限/证据一致才进入原有写前校验：同步核对已有证据并异步读取最新目录复核；每次点击只产生一个目标修改意图，不因重复点击反向切换，无关设置变化造成版本冲突时仍可按原有规则重新校验后重试一次（一次成功提交不等于一次物理写入请求）；不后台轮询。挂载/每次新连接各一次初始读取；同上下文手动刷新与写前校验双向协调合并、不互相取消，跨上下文/连接变化仍撤销旧代次并丢弃迟到结果。写前读取跨本地 TTL 但证据一致可成功；证据变化、真实 partial/stale/empty/failed、上下文变化仍零写并显示准确原因，真实目录读取失败或 Remote 授权失效清行；设置快照只读禁用编辑但不必然清空已展示目录；成功刷新只清除已解决的目录类错误，真实写错误与 retry target 保留；模型 pending 期间开关禁用并显示“正在保存…”，最后模型保护在本地 TTL 到期后仍保留。Profile/CLI 仍可写；CLI UI 使用四状态（inherited/base-value/explicit/unknown）与“恢复基础值/尝试恢复继承/取消编辑”，取消为纯本地零写，结果仅在真实确认回读后显示。1.0.0 已在该历史边界上增加 `src/model-scope.ts` 对通用模型写入的服务端拒绝；旧页其他共享设置的混版写权限和整体受控换版门禁仍待评审。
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
