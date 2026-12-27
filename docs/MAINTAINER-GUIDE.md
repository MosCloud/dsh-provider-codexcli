# 维护指南：工程经验与常见反模式

本文沉淀 `v0.1.1`–`v0.2.3` 开发中反复验证有效、或实际踩过坑的经验，供后续维护者与代码代理参考。
当前实现事实仍以 [`ARCHITECTURE.md`](ARCHITECTURE.md)、源码和 [`scripts/verify.mjs`](../scripts/verify.mjs) 为准；
版本变化与证据分别见 [`CHANGELOG.md`](CHANGELOG.md) 与 [`FIX-LOG.md`](FIX-LOG.md)。

## 1. 核心不变量

- **进度不是答复。** 对话节点只轮询当前可见的运行回合；历史按需读单键，不把 `readSession` 放进计时器。
  用同负载对照实发输入、最终正文和绑定。回合节点不等于原生折叠成员，别只看 foldable。
  rc.4 已出现的投影节点要保留键，改选时按实际执行调整可见性，不能直接撤回。单次执行
  结束不代表回合关闭。用可见帧验证并行、插话和上翻，不能把裁掉的 DOM 行算作已显示。
  长明细要核对实际末项 ID 和省略数，单看长度会漏掉只保留头部的错误。

- 专用默认仍从同一解析器读；
  隔离写验证要在同一页面连续保存两次并核对下一次派发，确认一次成功发现不了残留的保存锁。

- **历史 v1 绑定只读兼容、首次写前原字节保全。** `BindingStore` 生产路径对 `v:1` 做严格校验：四必需字段（`lastUsed` 为 0..MAX_SAFE_INTEGER 安全整数，`sentUserMessages` 非负安全整数、`threadId` 非空、`awaitingFirstTurn` boolean）或完整 `cwd`+`mode`（`read-only|workspace-write|danger-full-access`）六字段，混合表/空表/过期行可接受；任何坏行/半套扩展/未知顶层或字段/v99/坏 UTF-8 整表 `storeReadable=false` 且给 sanitized diagnostic。合法 v1 以空绑定起步，不恢复旧线程、不推算摘要/placement；首次任意持久写（含 journal/其他会话排队）统一在 `writeDocument` 前独占创建 `${file}.legacy-v1.orig`（`wx` 0600、sync、逐字节读回；已存在须普通文件/私有权限/归属可信且字节相同才复用），temp 写后 rename 前复核源字节；成功后写 v2 且不带旧行。备份冲突/权限/符号链接、临时写失败、源变/消失、rename 失败或未知、超时后迟到失败都设 `migrationFailure` 实例永久围栏（`isReadable()=false`，覆盖所有排队会话含普通 write_failed），只能停写人工核查后新建 store 重载恢复；不自动用备份覆盖 v2。不要把备份检查移到 `commitBinding` 之外或删除统一写入口的校验；外部改动在单写者契约之外。

- `codex-cli` 是主子共用的**模型路由**。不要枚举整份请求选项或读取 DSH 工具配置；
  仅合格的内置 OpenAI 在线普通根主会话声明当前宿主提供的委派与续聊动态工具：新宿主四项，
  缺少 `list_agents`/`send_message` 时保留原两工具与旧能力前缀；子会话、辅助和其他请求保持无工具。
  Codex 原生命令仍在其沙箱内运行。身份取自真实 Session；只检查最终文字会漏掉子职责丢失，
  必须对照基础指令、输入、差异化答复、活动步骤和正确父会话收到的结算。
- **模型目录给模型的左侧要能直接回填。** 宿主显式提供方的模型行是 `provider/model — 名称`；
  插件只在回传前对模型行去掉一次精确的同 `provider/` 展示前缀，真实 ID 里的 `/` 与渠道保留。
  不要全局切 `/`，不要因此放宽派发匹配；提供方列表、档位行、权限与拒绝不变。
- 专用委派 Auto 不是省略参数：同模时缺少自有 `reasoningEffort: undefined` 会继承父档，
  JSON 往返也会丢失它。验 manager 入参、Session 初选、首轮 `turn/start` 三处。
  Cordis 会跳过限定旧模块名的覆盖；用宿主 `readProfilePatches` 取有序补丁，
  区分工具插入前的无效覆盖和后置 bundle 的有效禁用。共享设置更新后，注册仍可见、
  上下文已更新都不证明内置路由仍可用；要验新调用未进入 manager。DSH rc.4 `defineTool`
  默认参数对象是开放的，额外字段要用真实工具执行链验证拒绝。
- 用户命令不是模型工具调用。只认 Gateway 对目标会话的授权和父作用域实际工具。
  同一 commandId 核对 guard、done.kind 和目录：调用前拒绝必须零创建，受理后断连却可能
  已经结算。验乱序同文要看父模型实际输入，不能只看回执或 Session。子主动发言与结算
  可各触发一次续轮；不要为了去重吞掉后一条，也不要自行补发。
- 自然语言委派是模型工具调用，不写 `command/run`/`command/done`。只认当前回合
  `item/tool/call` 的内部 callId、当前连接/线程/Codex 回合、原 DSH 回合和实时权限；外层
  exec ID、重复、过期或撤权不得创建。旧命令目录条件保持严格，仅专用 `dsh-<12 hex>`
  任务名允许无命令目录。子结果按真实目录、sender 与 `subagent-settled` 归属。
- **继续协作只认当前父的可续聊直接任务，送达不是完成。** 列表调真实 `list_agents`，与当前父
  任务索引按 name 取交集，不再逐条解析或新建。发送只收准确名与非空正文，由索引
  `continuation`/`matches` 加宿主 `resolveName` 的真实 ID 核对，复用审批前置并在实际交接前复核。
  仅单条同 callId 批次真正执行且返回非空 `messageId` 才回送达。旧回报只按确认送达时父实时
  `inbox.nextStep`/`inbox.nextTurn` 中同子任务的既有消息 ID 判旧，消费一次后移出，原文和已消费
  标记稳定。不按父消息消费顺序或任务文本猜，不新增任务库、持久表或轮询。
- **`/find-subagent` 只列真实授权的本地直接子任务，已归档也保留为灰色不可继续项。** 候选来自
  Host 授权列表中 `origin:'subagent'`、`parentId` 为普通主会话的真实子行，并用
  `remoteAccess.source` 复核父 `session/follow`、子 `subagents/prompt`；非当前格式、非
  `continuable` 不列出，不把仅由父投影合成的 `list.byId` 行当授权。父或子已归档的本地可续聊
  子任务不再隐藏，统一排在可用项之后、置灰可搜；业务状态用 `archived` 布尔值和稳定的
  `archivedReason`（`parent`/`child`，父子都归档优先 `parent`），badge 直接用本地化文本，detail
  先算共同的 `ownerTitle`（同名同父需要时含 `#短号`）再拼简短指路，不重复整句提示。纯视觉 CSS
  只在 `/find-subagent` 用原型验证过的 `aria-label` 末尾「 已归档」/「 Archived」置灰，不要加
  禁用指针事件：鼠标、Enter、Tab 都要能到 `onSelect`，按稳定原因调用可选
  `scope.get('contextMenus')?.notify(text)` 显示一次完整原生 Toast（主会话归档指向工作区恢复，
  子任务单独归档指向原主会话恢复，父子都归档优先主会话），随后由宿主正常收起弹层，不导航、不
  恢复、不发消息。不要用翻译后的文字判定原因，也不要恢复 U+2063：它会混入 `innerText`/无障碍
  标签，还可能匹配到任务名中的同字符。`codexTaskPairs` 只凭授权/目录/格式选候选，不需要传
  `archivedSessionIds`；归档只影响选项状态与排序。优先复用摘要已有的 `subagentCatalog`（可为
  idle），只在有授权子行却缺目录时刷新该父投影；不逐条读子历史、不给无任务的主会话额外读投影、
  不常驻轮询。选中值只用原生子 ID，普通项选中时取一次最新列表重新确认关系/权限/归档，弹出
  选择框后才归档仍要拦截；再 `sessions.using(parentId,{source:'workspaceOperation'})` 检查
  `openError/openState` 后 `uiWorkspace.openSession(address)`；查找不激活，选中只接入目标主会话，
  不发消息或触发推理。恢复后仍按原任务名和真实地址打开同一子会话。真实冷父直接追问曾报
  `subagent/delivery-unavailable`，父准备顺序、父/子归档灰色项、各自提示与恢复由
  `v0311-find-subagent-check.mjs` 永久回归锁定。模型侧 `src/delegation-call.ts` 的
  `dsh_list_agents` 与 `verifyTarget`（含审批后 `beforeDispatch`）也读宿主 `archivedSessionIds`：
  已归档子任务不列出、不递交并提示先恢复，恢复后可用；不改 DSH 原生工具或其他模型。
- **rc.5 服务端指令没有 `label`。** `dsh-commands` 的 `CommandDefinition`/`CommandDescriptor`
  只有 `name`、`description`、`input.hint`，规范化会丢弃额外字段；`/` 菜单的「用途主标题 + 次要
  指令名」样式只由客户端 `commandUi.register` 的 `label` 支持。`/codex-cli`、`/delegate` 是
  服务端指令，不要把其菜单标题写成已支持 `label`；它们用 `description` 显示右侧提示，
  `input.hint` 仍保留可选命令后的可复制短例。客户端查找贡献才是 `/find-subagent` 的用途标题来源。
- **区分受理、送达、模型步骤结束与最终交付。** 受理只表示本次 `dsh_delegate` 已实际成功并确认
  目录，结构化记录选型、任务号和标题；送达只表示本次 `dsh_send_message` 已实际成功并返回
  `messageId`，结构化记录任务名、标题和 messageId。两者都不能当完成。模型步骤正常结束但无
  可用正文（已确认受理或送达后含全空白）时，只能用对应真实简短回执完成中间步骤，让 DSH 继续
  接收实际结算或回传；有意义的原文（含首尾空白）原样保留。普通空答复、仅查询、拒绝、失败与
  中止保持原错误语义（普通空答复仍为 `EMPTY_RESPONSE`）。最终交付以父模型收到真实子结果后的
  答复和结束状态为准。
- **重试验证与去重边界。** 核对真实子请求/激活次数，并覆盖结果早到、晚到；不能只看回执、
  页面或调用次数。受理后父请求明确失败仍可能被其他重试机制重放；本插件只对正常空结束补
  真实受理信息，不按任务文本去重，也不宣称全面去重。
- 旧版 `codex-cli-agent` 只保留兼容语义：省略 mode 时为 agent，显式非 agent 拒绝。
  旧版/自定义 agent 模式不发布公共目录，不能因为与内置 provider 同名就供专用工具使用。
- **每个有 sessionId 的普通会话同时维护一个当前受管 Codex thread 绑定，必要时按既有证据换代**。
  不同子代理各自拥有独立 DSH Session 和独立 Codex thread；同一子代理的后续消息才复用其自身
  thread。`threadSection` 只是 Codex 客户端的分组展示，不是共享上下文。
- 成功提交才推进 binding/placement；失败、取消、外部改动、未知结果与旧绑定保守保留。
  插件不自动删除线程，正常换代、失败或取消时不自动归档，只把有干净证据的旧受管线程移入
  「DSH · 历史」分组；那只换 Codex 分组，不是 DSH 会话归档。只有用户在 DSH 主动归档/取消归档时
  才由下一条的用户归档联动处理。
- **用户归档联动只认宿主事件与当前受管证据，恢复后必须让热缓存回 resume。** `workspace/session-archived`
  在宿主写队列里只登记同 root 队列的异步工作，`workspace/session-unarchiving` 才等待同 root 在途并
  恢复；没有该 root 记录直接返回，不 `ensureServer`、不等其他 root 或扫描用户 Codex 历史。候选来自
  `subagents.listDescendants` 的真实 child 与 root 自身，子会话 header 的 `origin/parentSession` 要
  对得上；已独立归档的后代剪掉整枝，之后恢复父不能带回它，归档/恢复子任务只影响该分支。两边共用
  受管判定：store 可读、binding+placement `active/confirmedCurrent` 同 generation/thread/lastTurn/
  section、无待处理迁移、当前 `threadSection` 启用且和归档时 scope 相同、coordinator 非 busy/非
  attemptDirty、宿主 Agent 非 running。归档只用 `thread/list archived:false`、恢复只用
  `archived:true` 各点查一次目标，再共用真实 `thread/turns/list` 末回合核验和行状态/实际分组检查；
  手动移组、外部推进/接管、已手动归档、忙碌、未确认、会话缺失都跳过并保留原物，外部预先归档不建
  记录。联动记录只写独立 storageDomain `codex_cli_archive_links` 的 root 记录，绝不写绑定/placement
  或扫描全库；仅原生 `thread/archive` 成功后写 link，写失败回滚原生归档，单条失败只诊断、不影响
  其他线程。接线必须仿 `agentActivityDomain` 把 linker、事件订阅、图标 primitives 的静态 `require`
  与唯一样式的安装/卸载放在 `storageDomain` 的 `ctx.inject` 回调里，不能 apply 时同步 `ctx.get`
  提前判空；否则真实 rc.5 晚到依赖会零联动，清理也不能反过来等任务才 mark 就绪。`threadSection`
  检查必须放在两边共用的受管判定且在 `ensureServer` 前；曾只在归档查、关闭分组后恢复仍发
  `thread/unarchive`，由独立实测与 cold fixture 断言修正。真实 CLI 0.180.0 反例证明原生
  `thread/unarchive` 只放回文件：同进程随后直接 `turn/start` 报 thread not found，归档态
  `thread/resume` 失败，重复 archive/unarchive 报错。因此恢复成功后只调用 adapter
  `markThreadNeedsResume` 把匹配且空闲的本地缓存置 `restored=true`，保留 committed/binding，让下一轮
  既有 `bindThread` 走 `thread/resume` ＋最新 completed 回合校验再复用原线程；核对不上才按既有安全
  路径重建，冷实例 importBindings 本就 restored。不要直接清绑定，绝不 `thread/delete`；遗漏 resume
  标记由 `v0313-archive-link-check.mjs` 的负控固定（热 turn/start 失败）。
- **原生行尾操作的入口与样式归 rc.5 实际生命周期所有。** 在
  `conversation.session.panel.activity.item.actions` 以 key `subagents`、priority -1 覆盖宿主角标，
  必须自己保留原右栏箭头（`data-subagent-open-aside` 与 `subagentchat` resource 地址）及整行/原
  活动页；只管理真实本地子任务（真实 id/父会话/父目录条目/listed/`remoteAccess.source` 的
  `workspace/archiveSession|unarchiveSession`），运行中不归档也不 `stopActivity`，external/错父/
  缺任务不渲染。动作以 `uiWorkspace.archiveSession/unarchiveSession` 和 workspace store 为真源，
  不乐观改归档状态，失败只诊断并复位 busy。归档行行尾本地化「已归档/Archived」必须是可聚焦的
  提示按钮（保留原位置、字体与颜色），**只有点击或按 Enter/Space 激活才经可选
  `scope.get('contextMenus')?.notify(text)` 显示一次子任务恢复原生提示；仅
  键盘聚焦只显示焦点样式，不弹提示。** 行正文仍不可交互，用该按钮作用域伪元素承接鼠标；rc.5
  的动作容器自身是定位元素，若不处理，伪元素只会覆盖行尾标签的小盒子，点灰色任务名不会提示。
  因此只在包含我们归档状态的 actions 上改用静态定位，让伪元素以原活动行为包含块覆盖整行正文，
  且不改其他行；恢复图标按钮必须保持相对定位和更高层叠，留在伪元素上方独立可点。不要改宿主
  DOM、挂全局事件或接管整行，也不要另造 Toast。图标 require 与唯一 `<style>` 的 `scope.effect`
  安装/卸载都放在行尾服务的 `ctx.inject` 回调、服务齐全后执行；放到模块顶层会让不含行尾服务的
  旧宿主/VM 探针额外依赖 primitives，放到每行渲染会重复插样式。样式只用公共 data 属性与
  `/find-subagent` 的本地化 aria-label 后缀做视觉，业务用 `archived` 布尔；探针验证作用域、正文
  不可交互/提示按钮与恢复图标分层、悬停/焦点、图标、原生通知和样式挂载/卸载，不把完整 CSS 字面
  或透明度数值当回归契约。
- 辅助请求（title / auto-review / compaction / timeline / unknown purpose）在绑定与协调器之前
  分流：保留 producer 原文、ephemeral、read-only、无网络、不占绑定/池/placement。
- 持久化容器仍是 **v2**；前沿摘要使用投影后的 `history:v3`（含 policyVersion、projected
  base/messages）。过滤性变化与纯 dynamic runtime/time 变化不应导致无意义重建；但真实语义内容/
  有效投影 base 改变，以及 dirty、恢复不可验证、原始 assistant 摘要不符、畸形 runtime 屏障等
  既有安全条件仍会触发重建。本版按**单插件实例、单写者**假设：热追加不查询最新 turn，不能保证
  发现其他 Codex 客户端的外部推进；外部改动保护只在冷恢复/恢复校验或移组前实际回读发现异常时生效。
- 内置表当前为 v4。只合并已确认的旧出厂快照，不先补缺失路由。缺省继承与显式空表
  不等价；动态、定制、冲突和部分禁用不自动合并。注册与专用工具必须消费同一归属判定，
  同名旧自定义 `codex-cli` 不能获得固定工具。核对原始与有效配置，在锁内复核来源、
  版本和实例，写后核对全表；不可重执行或静态化 `!!js`。零路由不注册空目录。
  修改内置路由必须同步 bump `ROUTE_DEFAULTS_VERSION`、bundle patch marker、迁移纯测试与真实
  DSH 旧 profile 集成；不要退回“只改 bundle defaults 让旧 profile 手改”。

## 2. 上下文投影与“实际注入量”

- DSH 的 system/runtime/time 文本面向整个 Harness，不一定适合每个 provider。投影必须按
  **结构化 section 名称与状态**处理，而不是按正文关键词猜：
  - 已知不可用或第三方段用精确名称集合匹配；
  - 未知/相似前缀默认保留（fail-open），不因新版本官方新增段落误删；
  - leading 与中段 system 共用同一个删除判定函数，避免两处清单漂移；
  - 中段 system 只有在当前策略下**所有 section 均可删除**且结构完整、索引全部归属时才可整条
    丢弃；含保留段、reset/complete、畸形或未归属正文仍拒绝 `INVALID_REQUEST`。
- `v0.1.4` 的第三方 Profile 开关是精确的最小来源过滤，不是完整隔离：默认关闭时仅丢弃七个
  已识别 system 段（`dsh-purge`、`dsh-purge-tail`、`dsh-purge-boost`、`dsh-purge:probe`、
  `dsh-purge:post`、`dshpg-capabilities`、`agent-teams:usage`）；开启后原文透传。未知、
  `dsh-im:*` 与官方段不受影响；已经无条件过滤的工具/CUA/PTC/skill/depth 内容永不因开启恢复。
- 配置开关在**普通聊天请求首个 await 前只读一次**，本次投影、摘要、绑定验证/提交使用同一
  快照；helper 不受开关影响。不要在执行中途重复读取配置。
- 开关 OFF↔ON 只有在有效投影 base 改变时才改变 digest 并重建；没有受控段的会话切换不重建。
  若历史包含被 OFF 忽略的受控中段更新，切 ON 会安全拒绝（零 RPC、不推进绑定），切回 OFF 可继续。
  不为这种边界扩展完整 state machine，也不要声称“删除历史”。
- **实测比直觉重要**：判断实际发给模型的成本时，必须看 app-server RPC / Codex rollout /
  provider `token_count`，不能把 DSH 面板当实际请求。
  - DSH 内置 `token-meter` 是系统组件（`@deepseek-ai/dsh-token-meter`），按原始 DSH session
    surface/header 做启发式估算，其中包含 adapter 实际未发送的 DSH 工具/skill-catalog；历史
    2026-12-17 引入第三方开关前，Terra low 子会话面板估算为 16.8K system / 21.1K tools /
    3.4K skill。实发 `baseInstructions` 为 47,582 B，Codex 报告冷、热输入分别为 22,368 和
    22,493 tokens，含其自身指令、工具与线程历史。该样本不能代表当前默认配置。
  - `v0.1.4` 默认 OFF 的 Terra 子代理实测（2026-12-17）：DSH 投影后 `baseInstructions` 仅
    **2,804 B**，第三方七段均不在实际 base；整次 cold `inputTokens` 为 **12,408**（provider
    实测）。同一可见请求约 52 KB 中，Codex 原生工具定义约 **57% 可见字节**、Codex native
    developer 指令约 **19%**、DSH 投影后 base 约 **5.4%**，其余为 Codex 原生 AGENTS/用户指令
    与 DSH 冷启动输入（其中大头是项目/用户 `agent-instructions`）。上述百分比是字节占比，
    不是 token 占比；v0.1.3 的 22,368 等历史数字属于 DETAIL 中的历史样本，不能当成同一次开关
    收益对照。
- `baseInstructions` 当前已较精简：2.8KB 中主要是路由/子代理契约、文件/deliverable/team
  替换和少量环境说明。`tool:schedule` 149 B 可择机清理，`harness:source` / `app:web-surface`
  有真实语义价值；按**可测收益与语义风险**决定是否继续裁剪，不要为微小收益单独发版或堆补丁。
  若要做大幅度上下文优化，重点应放在 Codex 原生工具/指令层或真实重复注入，而不是继续细抠 base。
- **token 口径映射**：Codex 上报的 `inputTokens` 已把 cache hit 计入；DSH `TokenUsage.inputTokens`
  表示未缓存输入（缓存记录在 `cacheReadTokens`）。把 Codex usage 映射到 DSH 时必须扣除
  `cachedInputTokens`，否则会重复计数并可能被 meter 校验丢弃；见 `src/adapter.ts` 的 `mapUsage`。
- 不要在 `docs`/代码里把历史实测写成当前结果：测量数字必须注明版本/时间/是否切换前，并区分
  字节与 token、DSH 侧启发式与 provider 实测。

## 3. 版本可见性与设置面板

- `package.json.version` 是**唯一版本源**；`npm run build` 通过
  `scripts/sync-client-version.mjs` 幂等同步 `client.js` 中带 `// @sync package.json version`
  标记的 `PLUGIN_VERSION` 常量。不要手写第二份版本。
- `verify` 的 build 步骤直接跑 `tsc -p tsconfig.build.json`，不运行 `embed-client-runtime.mjs`
  或 `sync-client-version.mjs`：它记录 client 摘要并在之后用 `embedded settings runtime`、
  d0 源级探针与版本守卫检查漂移；不要让门禁静默改文件。改 `client.js` 或 `src/settings-*.ts`
  后必须在允许写入时运行 `npm run build` 同步 `lib/` 与嵌入区。
- 设置页公共 header（标题 + 精确 version span）在 loading、ready、failure、read-only 四态都
  由同一个 `frame()` 渲染；不要再在提前返回里绕过 header。版本表示**当前加载的插件客户端构建**，
  不是 DSH、Codex CLI 或后端进程版本。React 探针必须精确匹配完整 version span（当前
  `v023-ui-react-check.mjs` 用 `package.json` 版本构造期望），不能用 `includes('v0.1.3')`
  这类子串判断（会误放行 `0.1.3-rc.1`），并分别断言 loading、ready、read-only。
- 设置页是 v0.2.3 **Flat Ledger + 即时字段状态机**：没有 `change` 草稿或整页保存/撤销。四个纯 TS
  模块 `src/settings-{controller,refresh,refresh-coordinator,client-bridge}.ts` 由
  `scripts/embed-client-runtime.mjs` 嵌入 `client.js` 唯一生成区；`check-client-runtime.mjs`
  只读核对嵌入区与当前源码一致。生产 `settings.section` slot 直接注册 Flat Ledger，旧
  Section/ModelPicker/旧刷新实现以及 All/Custom radio、`setAllModels`、`setCustomFromCatalog`、
  旧 scope 焦点救援和对应 CSS/文案已删除；不要恢复“全部｜自选”表达或按旧
  `change`/保存/全量刷新锁的描述改代码。
- `injectThirdPartyProfile` 缺省值在 UI 与 runtime 都视为 `false`；关闭时点击写入显式 `set false`，开启写入显式 `set true`，不要改成 `unset` 或依赖 `change` baseline。Profile 与模型 switch 点击即走 controller 串行写；CLI 文本由本地 draft 保存，只有 Enter 或失焦（含 IME composition 结束后）才 `commitCli()`，输入停顿不写。点击输入框下方的“取消编辑”或“恢复基础值/尝试恢复继承”时，onMouseDown preventDefault + cancelPendingRef、以及 onBlur 检查 `event.relatedTarget.closest` 是否命中 CLI cancel/restore 按钮，都阻止该次失焦提交，确保取消纯本地零写、恢复只发 unset 而不先保存准备放弃的草稿；普通失焦提交保持。
- 模型语义：`models: []` 为不限制（含未来新增模型）；非空为显式列表。UI 每个模型一个 `role=switch`，行来自稳定 inventory：有 live owner 目录 Remote 时取最近一次接受的 owner 目录视图（写证明过期后仍保留展示与 `confirmedIds/liveUsable` 供最后模型保护），仅无 live Remote 的旧 fallback 才用按 routes+CLI 上下文缓存的 `localStorage: dsh-codexcli.catalogue.v2:<context>` 显示缓存（非配置真源），与最近确认证据分开。挂载与每次新连接（重连/reset/重启重建会话）各一次初始目录读；同上下文成功 ACK 及无关外部文档更新不额外读、不额外写配置；用户主动切换 Profile 仍按原契约正常写入且不触发目录读；外部 `[]` 缺完整证据或显式选择含未知 id 时静默补读；显示不重排、不插加载/提示行；`[]` 下不在确认集合的历史行保持原位 OFF 且非操作（aria-disabled+原因“当前不可用”），显式模式下缓存模型可重新开启但不算确认。
- 证明与归一：从 `[]` 关闭写入完整目录减去 id，必带 `{action:'disable',id,contextKey,generation}`
  proof；主动开启最后缺失项仅在可信完整证据、无 pending invalidation/recovery、baseline∪id
  恰等于完整目录时生成 `target: []` + `{action:'enable',...}` proof。proof 必须随 intent 保存并
  原样用于首写、conflict 重试和手动 retry；失效时零写报错，不能降级成其他显式集合。挂载、刷新
  完成、外部同步、缓存都不得自动归一。至少保留一个已确认可用模型；最后一个用 focusable
  `aria-disabled` + title + `aria-describedby` 原因 + handler 守卫，不能用原生 disabled 让它
  从 Tab 顺序消失。`src/settings-controller.ts` 的 `clearFieldError` 用于成功获取或上下文切换
  后清旧模型错误/重试，但当前真实上下文冲突（`models-context-changed`）要保留。
- **历史 8S 临时只读阶段（现行由 8R-B live owner 目录编辑取代）。**
  `SettingsRefreshCoordinator.refresh()` 仍返回 `{catalogue:'not-read',selection:'not-applied',failure:'disabled'}`，`recover()` 返回 `undefined`；它不取锁、不读目录、不读写/清理/tombstone marker，`ensureExplicitAllSafe` 保守返回 `false`。旧 lift/restore/cleanup 执行链已从源码与嵌入客户端移除，不要恢复。**当前模型区并非 8S 统一只读**：存在 live owner 目录 Remote 时，获取按钮与模型开关按下面条件可用；没有 live owner Remote（`props.readCatalog` 未注入/liveGate 不存在）时才保持只读 fallback。Profile/CLI 始终按原写入契约。模型展示取持久化 snapshot，不重绘 held/lifted/optimistic 模型。
- **当前 8R-B live owner 目录契约。** `liveGate = CatalogViewGate(Date.now, ttl)` 的有限写证明与只读展示分开：
  - 显示与写入资格分离：健康 `shownLiveView`（ready+complete+fresh、context/token 匹配、`liveUsable`）使 `displayTrusted=true`，本地 TTL 到期只调用 `expireLiveProof()`（`liveGate.expireProof()`，不推进 connectionGen）并保留 `liveDisplay/confirmedIds/confirmedFull/evidenceValid/liveUsable`，不再禁用健康列表或显示过期警告。真实 partial/stale/empty/failed、上下文变化仍 `displayTrusted=false` 并显示对应原因；真实目录读取失败或 Remote 授权失效清行；设置快照 `writable=false` 禁用编辑但不必然清空已展示目录。`liveContextIdentityMatches` 只查上下文身份，`liveContextMatches` 才要求 proof 未过期。`validateModelsAsync` 以请求 `proofEpoch/connectionGen/context/alive` 判归属；自然 TTL 到期但同证据的写前读取可成功，证据变化更新展示并零写；目录读取失败或 Remote 授权失效仍清行。写前校验或手动刷新先开始时另一方合并/等待同上下文 task（`liveReadPending`/`liveValidationPending` + outcome），不互相取消；跨上下文/连接变化仍撤销旧代次并丢弃迟到结果。
  - 模型开关/获取：`modelsLocked = !(writable && displayTrusted)`；健康列表静置不因本地 TTL 变灰、不轮询。写证明仍新鲜时点击直接 `controller.setModelEnabled(id, desired)`；仅本地 proof 过期时 `engine.toggleModel` 先设独立 `modelPrepare` 操作中标记（先于 controller pending 防双击），保存目标 id/desired/context/token/selection，调用 `refreshLiveCatalog` 按需读取并复核归属/上下文/权限/证据一致后才进入原 controller 写前校验；写入前同步核对已有证据，并异步读取最新目录复核。每次点击只产生一个目标修改意图，不因重复点击反向切换；无关设置变化造成版本冲突时仍可按原有规则重新校验后重试一次（一次成功提交不等于一次物理写入请求）；过期点击多一次只读 Remote。prepare 期间遇撤权或 selection 变化（含 ABA）由 onStateChange 取消，旧 await 检查 `eng.modelPrepare===prepare` 不得恢复写入。`validateModels`/`validateModelsAsync` 绑定 routes/CLI/token 与新鲜回读 `sameCatalogEvidence`；真实失败/上下文变化零写。**不依赖 Web Locks/localStorage**。
  - B1 pending 幂等与文案：模型写入 `state.pending.models===true` 时开关禁用且可见 note/aria-live/title 显示“正在保存…”；过期点击预校验 pending 时 `modelPrepare` 标记使 note/aria-live/title 显示“正在检查模型列表…”。点击调用 `engine.toggleModel` 捕获目标 `!checked`，最终进入 `controller.setModelEnabled(id, desired)`；同目标重复调用 no-op，保留 `toggleModel` 兼容；用户看到 OFF 后明确开启最后缺失项仍生成带 `enable` proof 的 `[]`。不要在 pending 期间恢复 `toggleModel` 或按 optimistic 求反。
  - B4 上下文隔离与协调：`syncCatalogContext` 在 early-return 前检测 routes/CLI/token 变化并调用 `revokeLiveGateForContext() + dropLiveInventory()`：递增 liveReadSeq/liveEvidenceEpoch、清 `liveReadPending`/到期定时器、invalidate gate、清 inventory/proof（不清 CLI restore 结果）；更新 key 后为新上下文发起新读。`refreshLiveCatalog` 单飞按 `{gateGen, contextKey, token}` 合并；join validation 时捕获 `joinedSeq=liveReadSeq`，finally 仅当 `alive && joinedSeq===liveReadSeq` 清 catalogPending，旧请求不得清掉新请求 busy。`validateModelsAsync` 遇到同上下文 `liveReadPending` 先 await 其 task 并按 outcome 区分 read-failed/catalog-changed/partial/stale；自身读取登记 `liveValidationPending`，手动刷新期间加入并 await 该 task，不递增 epoch。resetSession/卸载完整撤销。
  - 后台同上下文外部事件/自身成功 ACK（含用户切换 Profile 后的确认事件；主动切换 Profile 仍正常写入且不触发目录读）不得新增后台目录读、失活证据或额外配置写（例外：挂载/每次新连接各一次初始读；外部 `[]` 缺完整证据或显式选择含未知 id 触发一次静默补读）。用户点击开关按需校验：证明仍新鲜时写入前同步核对已有证据并异步读取最新目录复核；仅本地过期时先按需 fresh read 再复核（不后台轮询）。每次点击只产生一个目标修改意图；无关设置变化造成版本冲突时仍可按原有规则重新校验后重试一次。`applyLiveView` 填写 confirmed*Key 使同上下文已知选择走 evidenceFresh。`v023-ui-react-check` 固化挂载→重连→无关更新→未知选择 reads 1→2→2→3 且零写，并覆盖 TTL 后可操作/按需读/双击合并/撤权 ABA/慢 describe/真实 partial stale。
- **CLI 恢复继承的 rc.4 值级状态。** `src/settings-controller.ts` 导出 `cliRestoreKind(snapshot)`：`unset` 且 effective===base → `inherited`（真继承，未来随上层变化）；explicit/未知 null 但 effective===base 且 user 值等于 base/null → `base-value`（rc.4 同 namespace 有其他覆盖时 `unset` 被解析为显式 base；写成功但不会随上层变化）；其他 explicit/unknown 不算成功。`targetMatches(...,target=null,writeAttempted=false)` 写前（`flush` 的幂等/baseline 兜底与未发出写的 `acceptExternal`）只在 `inherited` 时跳过；显式同 base 仍会发起 `unset`，`base-value` 只在 `Intent.attempted` 已发写后的 ACK、失败对账/conflict 重试、事件及 retry 判定中接受。重复点击 `base-value` 会重新发 `unset`（仍值级结算），仅已 `inherited` 是零写幂等；不同显式值/写前并发外改仍按 `baseline`/`admit`/`settings/conflict`/`external-edit` 拒绝，不因同 base 误报成功。Host 明确返回 `settings/conflict` 且回读仍为显式 `base-value`（sibling override 保留）时必须报 `conflict`，不得静默结算；真 `inherited` 且无依赖/草稿的普通同值冲突按第六轮展示收敛处理。`settings/document-updated` 是现状证据，不是 `unset` 成功 ACK；事件归属、草稿依赖、确认与授权规则统一以“B5 第六轮确认/依赖/授权不变量”为准，不再按旧 generation/attempted 特例推断。真实 rc.4 探针以订阅后延迟投递真正覆盖首写/重试×事件先到/ACK先到，并断言最终显式 base revision 进入控制器、unset次数/错误/保留 sibling；controller/React 探针覆盖真继承、合法值级恢复、lost/unknown ACK、无关 revision、首写/重试四组 conflict、非空/空草稿与新意图、撤权、连接重建和外部第三值。UI 用 `data-dsh-cx-cli-status` 四值（inherited/base-value/explicit/unknown）显示：继承“使用上层设置，路径会自动跟随变化”且无草稿时隐藏恢复按钮；base-value“与上层路径相同，但不会自动跟随变化”并给“尝试恢复继承”；explicit“当前使用自定义路径”给“恢复基础值”；unknown“暂时无法确认路径来源”不宣称继承但保留宿主可用恢复操作。恢复/取消按钮位于输入框下方状态行；控制器 `cancelCliDraft()` 只清未提交草稿（external-edit 草稿错误一并清）不发 IO；`cliRestoreSerial` 仅在 CLI target null intent `status=confirmed` 时递增，UI 仅在 sawPending+serial 增长+无 cli error 且回读 base-value 时显示“已恢复基础路径，但当前配置仍保留此路径，不会自动跟随上层变化。”，撤权/取消/取代不宣称成功；CLI restore 结果不随模型 dropLiveInventory 清除，只在 reset/重连/状态离开/错误/重新编辑时清。
- **B5 第六轮确认/依赖/授权不变量。** 当前实现以 `Intent.status` + `predecessor` 显式记录 CLI 意图依赖：只有 `confirmed` 前驱放行直接后继，A→B→C 不可越级；`settleCliAck` 是首写与重试成功共用的确认入口，旧 ACK 不得覆盖较新显示快照，但以 `cliStateKey(ack)` 与最新可信 `cliStateKey(snapshot)` 精确比较——仅无关字段变化（如 models）允许后继，来源/值/base 变化必须停止并 `external-edit`。明确拒绝或未提交草稿遇到写前 no-op/无写收敛时取消传递依赖并保留可重新确认草稿（含空串）；已排队后继遇到未确认前驱、外部回改等 external-edit 时停止派发并按对应冲突路径清除失效草稿，不笼统承诺全部保留草稿；草稿形成时绑定前驱，只有已提交意图后的新草稿才重绑，持续输入/删除/清空不解除依赖；事件证据绑定到具体 Intent，只有事件属于最新 pending 意图时新草稿才可独立，旧 A 事件不得解除 C 对 B 的依赖；`cliNeedsReconfirm` 使普通 blur（`commitCli(false)`）不写，显式 Enter/重新编辑后才可继续；Host 持久化值与输入框草稿分开。`authEpoch` + `observeSnapshot` 统一事件、describe、对账与 ACK 的授权变化：撤权使旧代次在途意图标 cancelled、旧回读/迟到 ACK 失效，对账观察 readonly 取消旧待派发意图，后续重新授权不继承旧前驱；较新可信 writable 事件可重新授权新工作。`canConvergeByOther` 只对普通 `settings/conflict`、同代次无后继、目标语义完全满足且基线已变的情况做展示收敛：Profile/models 简单同值可无错收敛，CLI 仅真 `inherited` 无草稿可收敛；显式 `base-value` 仍报 conflict，`settings/rejected`/权限/校验拒绝不得静默成功；收敛绝不置 confirmed 或推进后继。真实 rc.4 探针必须验证实际 `acceptExternal` 调用与控制器 snapshot/revision/来源、逐笔 unset 操作和 Host 终值，不能用 Host 回读冒充控制器接纳。
- **第七轮 B5 草稿基线、失效意图与重试契约。** `cliStateKey` 使用带 `present/value` 的对象编码区分 effective/user/base 缺失与显式 null；`acceptExternal` 的 CLI 变化判断必须比较完整状态键，不能先用 effective 相等跳过同值来源变化。在当前实现覆盖的 pending CLI 写入场景下，草稿形成后若独立未提交草稿遇同字段来源变化，保留文本但置 `cliDraftInvalidated` + `cliNeedsReconfirm` + `external-edit`，普通 blur 与显式 Enter 均不写，只有重新编辑重捕形成时 `cliBase` 后才可提交；无 pending 的普通外部变化仍按既有清草稿/错误路径处理。`invalidateIndependentCliDraft` 覆盖外部事件、丢失 ACK 的首次/重试对账读取以及可写 ACK；旧意图确认仅在草稿确属该意图（`cliDraftIntent===intent` 或 `cliDraftPredecessor===intent`）时推进 `cliBase`，已失效草稿的 external-edit 错误只能由重新编辑清除。已提交的当前意图自身匹配事件不得被误判为失效；事件后新起草与失效后重新编辑都重捕 `cliBase` 并重绑 predecessor，持续输入不放宽既有前驱依赖。外部第三值把 active CLI intent 标为 `cancelled`，`flush` 每次 await 后除 authEpoch 外还要求 CLI intent 仍为 `pending`；旧成功/冲突/未知/重试回执不得改动新 snapshot、错误、草稿或新意图。`failCliIntent` 只处理 predecessor 或 `cliDraftIntent` 落在失效集合的草稿；无关独立 B/C 不因 A 拒绝被取消或设置重新确认。手动重试继续精确重放原始意图与目标：原目标为 `null`（恢复继承）时仅无草稿（`cliDraftValue === undefined`）允许，存在任何草稿（含空串/纯空白）均隐藏并拒绝旧回调；原目标为字符串时按规范化后的字符串匹配，包括显式空字符串目标 `''` 本身。真实 inherit 探针逐笔断言 `expectedRevision` 等于并发写前 Host revision；真实成功 ACK 必须来自实际前序写入，conflict/unknown 为受控注入并分别标注。
- **第七轮 S2 非模板入口与 ASAR 支持面。** 对非模板 `.js/.mjs/.cjs` 或 Node shebang 无扩展名显式入口，用现有 TypeScript AST 只解析不执行，识别静态 import/export、字符串/无插值模板动态 `import()`、转义与括号包裹；命中已知直接依赖时复用物理 helper/ASAR 受控证明，字面量 `require()`、`module.require()`、`module['require']()` 及 `module[('require')]()`（参数/callee/成员键均递归剥离括号，含可选链）目标以 `unprovable-entry` 拒绝，普通无关 launcher/无关 `module.require('node:fs')` 不强制 Desktop 契约；Desktop 模板仍无条件验证。ASAR 只承诺保守支持子集：exports 根不得混合子路径键与条件键；exact/pattern/condition 映射后目标不得含空段、`.`、`..` 或大小写不敏感完整 `node_modules` 段；尾随空段等保守拒绝不得宣称为 Node 语法非法，物理 Node helper 以精确错误码作对照。
- **第八轮 B5 草稿清理权限与错误持续性。** 当前实现明确区分：独立未提交草稿的完整 `cliStateKey` 基线归自己，旧意图结算只能推进真正依赖它的草稿基线，清空草稿则需要 `cliDraftIntent === intent`（本次提交的草稿）且目标匹配，不能仅凭 `trim() === target` 清理独立草稿（例如 `" /base "`）。外部事件若有效 CLI 文本相同但完整来源变化（如 explicit base-value→inherited），先判定并保留独立草稿、置 invalidated/reconfirm/external-edit，再取消 active/queue；真正外部第三值仍保持原清草稿策略：一旦已失效独立草稿遇到**真实 effective CLI 变化**（如 `/base`→`/third`，即便 base 同时变化、origin 为 inherited 或 explicit base-value，或对账读取先于同 revision 事件），`acceptExternal` 与 `observeSnapshot` 共用 `clearInvalidatedCliDraftForEffectiveChange(previous, snapshot)`，取消 pending CLI active/queue、清草稿、显示第三 Host 值并保持 external-edit；同 effective 的来源往返/重复事件仍保留失效草稿。`cliDraftInvalidated` 草稿的 external-edit 在错误退休循环、自身匹配事件、optimistic 匹配、stale retry 清理、failCliIntent 及 settle 无写/确认分支中均受保护，来源往返、重复事件、新 revision 同状态、旧成功/丢失/明确冲突回执都不能清除或重写其基线；重新编辑重捕当前可信基线并解除失效限制，提交时清错（`editCli` 本身不直接清错）；重新编辑为 Host 当前显式值后零写提交会清除旧 external-edit，但不改变 inherited 与 explicit 的目标语义。清错/清草稿/撤权/dispose/重建仍优先遵循既有生命周期边界。所有可信快照入口必须共用同一接纳语义：`withExclusive` 的 `io.describe()` 与成功 `io.mutate()` 回执也调用 `observeSnapshot`，不得直接覆盖 `this.snapshot`；否则独占读取/冲突对账先看到真正第三值时会绕过失效草稿清理，后续同 revision 事件无法补救。
- **第八轮 S2 入口与负控口径。** `NewExpression`（`new require(...)`、嵌套括号、`new module.require(...)`、`new module[('require')](...)`）与 CallExpression 共用 callee/成员键/参数括号归一化与已知目标判定，arguments 可能缺省需防护；无关构造调用保持允许。ASAR pattern 映射除映射结果外，还校验 wildcard 捕获段（拒绝空段、`.`、`..`、大小写不敏感完整 `node_modules`）；物理 Node helper 对捕获 `.` 报 `ERR_INVALID_MODULE_SPECIFIER`。strict 负控断言必须联合验证无启动/信号/超时异常、正常 exit1、A/B 零执行、输出含 `DSH_SOURCE` 与手写准确 reason，并按行前缀排除 `DSH runtime source` 与 `CANDIDATE DSH runtime source` 成功身份输出（不能只排除带冒号的旧前缀）；近邻 strict 预期 reason 使用手写常量，不能从 direct 结果反推。普通模式 host unset/host B/candidate B 三条跨安装负控也复用同一 `rejectionReasonOk`，不得只检查退出码非零。旧式非严格 CJS 八进制等 TypeScript 解析诊断当前仍 fail-closed，作为后续兼容性任务（N3），不要直接放宽全部 parseDiagnostics。
- **旧 marker 仅是历史提示。** 新旧 marker 只读解码（旧 token 可为小数；忽略 completed tombstone；损坏/冲突/来源不明无动作）。仅当当前 effective `models:[]`、`modelsOrigin==='explicit'` 且历史范围非空时显示提示：当前不限、记录中曾为 `[ids]`；明确说明是历史、不能证明当前不限是误操作。不要自动锁设置、恢复、删除/覆盖 marker 或无 marker 时把 `[]` 当事故。用户点“恢复为 `[ids]`”是唯一模型范围写例外：在 `controller.withExclusive` 内 fresh describe 并重新读 marker，要求 writable、revision===所见、token/连接/会话代次/namespace/目标列表完全一致且当前仍显式空；只写一次 `set models`，不写 token。冲突、未知回执、断线或任何变化取消此次确认并只重读，不自动重试、不迁移到新 revision；成功后也不自动清理 marker（非空范围自然隐藏提示）。
- **混版风险按范围表述。** 1.0.0 的 `src/model-scope.ts` 在插件自己的 `internal/config` 校验点拒绝没有本次实例许可的原始 `models` 变化，并把新版页面的明确 `set models` 收到 Owner Remote；旧页的通用 mutate/update/replace/unset 不能改新版本有效模型范围。旧页仍可能写其他共享设置，整体混版风险和发布门仍待独立评审；不要声称仅靠新版 UI 已关闭全部混版风险，也不要修改宿主/旧页。
- 模型错误呈现：`modelsErrorView.kind` 必须区分 recovery/fetch/write；只有可见错误是 write 且 retry
  目标当前可执行时才渲染 inline Retry。新模型写入失败清旧 fetchFailure；旧 CLI/route/token
  上下文的写入错误与 retry 要撤销，但当前写入真正触发的 context conflict 要继续在 assertive
  alert 公告。assertive 摘要合并当前模型错误与其他字段错误并去重；无公开路由时过滤旧模型错误。
  成功公告绑定本次主动获取 full evidence 的固定 count，不从后续 `confirmedIds.length` 重算；
  token/context/selection 变化、过滤/被动读取和失败都要清空。固定说明位只显示优先级最高的一句
  （恢复 > fetchFailure > catalogFailed > write error > 正常说明）；只读时用非操作型帮助：
  TTL 证据过期显示中性 `catalogStale`，真实失败/撤权显示 `catalogFailed`，无 live owner
  Remote 显示 8S fallback 说明，Agent-only/零路由显示路由说明。**不要**再把无 Web Locks/
  存储不可用当作模型只读原因（见 B7/S7）。
- Host 目录刷新必须可等待、可判失败：`ModelCatalog.refresh()` 返回 boolean，`invalidate()`
  递增代际并丢弃在途旧结果；`settingsRefresh` 绑定 token 代际（不是固定时间窗），adapter
  `listModels()` 等待 fresh probe，失败后可在共享 6 s 预算内 `ensureServer` 重试，仍失败抛
  `SERVER` 而不是返回旧缓存；bounded 必须惰性检查预算，耗尽后不得再调用 `ensureServer`。
  仅旧版或自定义 agent 模式的 `listModels()` 仍先返回 `[]`，零启动、零等待。
- 设置控件必须受 `!writable` 与对应 pending/lock 状态控制；Profile 帮助、CLI 输入与模型组
  （标题 h2 + 固定说明位）都用每实例唯一（`React.useId` 或等价）的 `aria-id` 关联；模型 switch
  的最后一项/不可用原因也用实例唯一 sr-only id；不要丢掉 aria-describedby。Refresh 忙碌
  时同一个 outline button 节点切到「获取中…」+ `aria-busy="true"` + `aria-disabled="true"` 且
  不原生 disabled，保持焦点并 handler 防重入；`aria-busy` 不在模型组/说明位。ON/OFF switch
  用主题 token（OFF track 用 border-l3/border-l4，knob 用 switch-thumb/label-on-color），不要
  退回与背景同色的 `cardFill`。
- 键盘/读屏：模型行是原生 button `role=switch`，Enter/Space 原生激活；最后已确认和 `[]` 下
  历史不可用行用 aria-disabled 可聚焦+原因关联+handler 守卫（鼠标/Enter/Space 零写），全局锁才
  用原生 disabled。常驻 sr-only polite status 只在主动成功获取后播报固定数量；assertive alert
  承载合并错误。长列表 >12 先显示 8 项，展开后切换开关不收起；固定说明位 min-height 不裁切，
  英文/中文状态句切换不得移动模型行（真实坐标由 S5 Chromium 验收）。
- `scripts/check-locale.mjs` 检查双语键集合、重复键及英文混入中文。`d0-client-render-smoke.mjs`
  与 `d0-inject-check.mjs` 现在是源级/反向注入守卫，**不运行 React**；真正挂载生产 slot 的语义与
  交互由 `v023-ui-react-check.mjs`（真实 ReactDOM + jsdom，假 Host/models/storage/Web Locks）
  覆盖；真实浏览器与隔离 DSH 的验收脚本属于本地开发区证据，不是默认 verify 步骤。模型控件按
  `role=switch` + `aria-label`（`启用模型 <id>`、`第三方 Profile 提示词注入`）或控件身份定位，
  不要依赖固定位置或 `checkboxes[0]`；新增文案不要硬编码布局顺序；React 探针不得出现意外 stderr。

## 4. 测试策略与常见反模式

- 行为变更先写能复现缺陷/新契约的断言，优先用旧构建或针对性负控确认红灯，再做最小实现转绿。
- 优先扩充既有 `v012`（投影/假服务集成）与 `v023-*`（真实 ReactDOM/jsdom、集成、目录代际）
  探针，不轻易增加 verify 步骤或新框架；只在真实失败/契约变化处加测试，避免重复矩阵。d0 已
  收缩为源级守卫，不要把它当作 React 行为测试。
- 高价值负控/反模式：
  - 版本断言用子串匹配 → 错放 pre-release；改为完整 span 精确匹配。
  - 受控段 sentinel 用会被更长名称包含的前缀 → 删除一个段仍通过；用带闭合符的独立 sentinel。
  - 声称“getter 缺失”但测试 harness 始终提供 getter → 应在 undefined 时真正省略字段。
  - 只做源级字符串守卫或只检查 `aria-label`，不挂真实 ReactDOM、不检查 `aria-describedby`
    → 帮助文本、loading 版本 header 或控件禁用回归不会被发现；用 `v023-ui-react-check.mjs`
    的真实挂载断言（精确 version span、help id 唯一且指向完整说明）。
  - 只用固定等待/最终文档判断刷新：刷新失败后的延迟读取、过期 token 结果、锁释放前提前 restore
    都是真实竞态；catalogue 探针要覆盖延迟 fresh probe、失败后超 2 秒再读、预算耗尽后零启动/
    零 unhandledRejection、in-flight invalidate。
  - 用 `checkboxes[0]` 或布局位置定位模型控件 → 新开关插入后会选错；用 role + aria-label/id 定位。
- Cordis/Remote 授权与上下文作用域的坑（2026-12-21 子 Agent 活动摘要实战）：
  - **根 Context 通过 ≠ 真实插件 Context 通过。** 在探针里 `new Context()` 后直接构造
    `AgentActivityRemote(authCtx, ...)`，或直接访问 `ctx.remoteAccess`，会绕过插件子上下文的
    inject 约束；真实 `src/index.ts` 的 `apply(ctx)` 没有声明 `remoteAccess` inject，直接读取
    `ctx.remoteAccess` 会在属性 getter 立即抛出 `cannot get property "remoteAccess" without inject`。
    `ctx.remoteAccess ?? ctx.get('remoteAccess')` 的右侧兜底不会执行，因为 `??` 先求值左侧。
    Remote 方法读取授权服务应使用安全的 `ctx.get('remoteAccess')`（若改为显式 `static inject`，
    必须同步所有最小宿主与无 gateway 探针的契约，不能只改生产代码）。
  - **症状与定位顺序。** 子 Agent 正常回答且宿主 `codex_cli_agent_activity.json` 已有 completed
    记录，但没有步骤时，先确认是否展开了正确回合、节点是否可见，再检查 Network 中
    `codexCliAgentActivity/readTurn` 的会话键、回合号、返回及连接状态。不要用当前选型推断
    过去的执行。读取失败时客户端保留原生答复；`gateway/internal` 可能是插件上下文访问异常，
    不要直接归因于网络、Gateway 或权限策略；`remote-access/denied` 才是策略拒绝。
  - **必须保留真实插件作用域回归。** `v020-agent-activity-check.mjs` 在真实 Cordis 子插件
    `apply(scope => new AgentActivityRemote(scope, ...))` 内构造服务，并用真实 Gateway 验证
    owner 可读、绑定当前 session 的 guest 可读、未绑定 session 仍 `remote-access/denied`。
    只在根 Context 构造 service、或客户端 `v020-agent-ui-check` 只 mock `readActivity`，会让
    “客户端 mount 正常 + 宿主 service 存在 + 存储有记录”三段分别全绿，却漏掉真实授权接缝。
    涉及 Cordis service / Remote / 插件作用域的修复，至少保留一条不 mock 该接缝的集成回归。
- 代码/包体守卫的坑：
  - `check-lib-current` 在提交前会因未提交的新 `lib/` 失败，这是预期的开发中状态；正式验收
    必须在干净提交上跑，不能宣称未提交状态“完整 verify 通过”。
  - `npm run verify -- --offline` 只跑离线层（干净 Git 快照上验证；未提交 worktree 的 `check-lib-current` 预期失败是开发中状态）；`--host` 中 g0 --fake-path 假进程臂可运行，真实 g0 生命周期仍 BLOCKED；`--cli` 的 e0 仍 BLOCKED；`--live/--full` 需 `--authorized-by <id> --budget-turns <N>` 且仍预检 BLOCKED。未获授权不得把它们写成完整 verify 通过。
  - 真实模型 verify 在提交/授权后对干净候选提交跑一次；仅文档 follow-up 不必重复消耗额度。
- 真实路径核对不可省：v012 的假服务断言要覆盖实际 `thread/start.baseInstructions` 与
  `turn/start.input`；涉及 provider 实际注入时检查 Codex rollout 的 base/messages/token_count。
  不要用 DSH 原始 system 文本或合成 fixture 代替实际请求大小。

### 独立评审四问

1. 改动是否符合真实调用路径和既有不变量？
2. 故意破坏关键行为时，测试是否真的失败？桩是否掩盖了错误？
3. 是否覆盖必要边界，且没有扩大修改范围或重复测试？
4. 实测口径、文档和交付声明是否与真实结果一致？

独立评审者重点找反例和不一致，不重复执行开发者已经完成的整套流程；简单修改无需强制独立评审。

## 5. 文档、发布与协作

- 当前使用/限制：`README*`、`docs/DETAIL.md`、`docs/DETAIL_EN.md`；架构：`docs/ARCHITECTURE.md`；高层路线：
  `docs/ROADMAP.md`；版本/修复账本：`docs/CHANGELOG.md`、`docs/FIX-LOG.md`。详细版本设计与
  工作清单只留仓库外，不提交长篇 STATUS/计划到公开仓库。
- **发布整理只用已核验的同一候选。** `npm run release:prepare -- --candidate-dir DIR --output-dir NEW_DIR`
  核对 `candidate.json` 的成功状态、版本、候选 SHA、包文件名/大小/实际摘要；`package.json`、
  `docs/CHANGELOG.md` 和更新工具从候选 SHA 用 `git show` 读取，不读工作区，避免 A 包混入 B 说明。
  只整理固定四文件（版本化 tgz、`RELEASE_NOTES.md`、`dsh-provider-codexcli-update.mjs`、`SHA256SUMS`）
  并打印带 `--target <候选 SHA>`、`--notes-file`、`--draft` 的 `gh release create` 命令；工具不执行
  远端写，不加 CI 自动发布，草稿须经明确批准、人工复核后再单独发布。
- **单文件更新工具不进入运行时。** `scripts/dsh-provider-codexcli-update.mjs` 只用 Node 内置
  `parseArgs`/`fetch`，固定 `MosCloud/dsh-provider-codexcli` 正式 Release；`check` 在无正式版时
  返回 `NO_RELEASE`，`download` 核对 `SHA256SUMS` 与摘要后才写稳定版本化路径；只有打印 `Path:`
  时才可安装。已有同包按本地摘要复用且不下载 tgz；不同文件不覆盖；不常驻请求、不手改 profile
  或锁文件。安装/回退由 DSH 原生入口完成。首次安装和实测的 Web 换版入口是 **插件 → 添加插件
  下拉菜单 → 安装第三方插件**（英文 Add plugin → Install a third-party plugin），粘贴另一个
  版本的 tgz 绝对路径；已有本地包没有单独的“检查更新”按钮，不要自动卸载，页面拒绝或提示重启时
  按提示处理。
- **热换只按实测范围表述。** 隔离的 DSH 0.3.0-rc.5 Web profile（启用 HMR、无并发任务
  和其他旧页面）实测可在插件页换版或回退，无需重启且保留原设置。个人 Desktop 退出后不能
  操作插件页，停机换版直接给 `dsh plugin --profile desktop add … --offline`，再启动；不能推广到
  其他版本或环境。当前仓库为 1.1.0（DSH 0.4.0-rc.1 兼容基线）；模型范围写入口已有保护，但整体混版与
  发布门仍待评审，不因页面换版通过而关闭。
- 文档改动必须与实际行为同提交节奏：行为/默认值/限制/设置字段变化同步更新 README 双语、
  DETAIL、CHANGELOG、FIX-LOG、必要 ARCHITECTURE/AGENTS/ROADMAP。不要留下“计划提供”“v0.1.x
  仍保留”之类的过期表述。
- 记录实测时说明依据：commit、版本、时间（标明历史/当前）、`baseInstructions` 字节与 provider
  `inputTokens`、包含/排除内容；不要把估算的 token 当实测值，不要把旧结果当新版本结果。
- 发布前至少：`git diff --check`、`git status --short`；提交后按授权跑完整 verify；人工走查
  沿用 [`P2-7-MANUAL-WALK.md`](P2-7-MANUAL-WALK.md)，不另造流程。推送/PR/合并只在用户明确
  要求后执行；不修改宿主 DSH、用户 profile、其他 provider 或真实会话/线程。
- 协作上把“实现细节咨询”和“独立验收”分开：先冻结范围/成功标准与边界，再实现、用独立评审
  找假绿/越界，最后收口文档与发布；效率优先，避免过度防御式声明与重复验证。

## 6. 持续沉淀原则

按问题性质逐级升级，而不是把所有经历都堆进 AGENTS：

- **首次发现** → 修复问题，并补上能复现错误的针对性断言/负控；
- **有复用价值** → 提炼进本维护指南；
- **反复违反或影响关键安全/架构边界** → 升级为 `AGENTS.md` 硬约束；
- **能够稳定机器判定** → 固化为自动测试或门禁，不依赖“读过文档”的记忆。
