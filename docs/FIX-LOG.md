# 修复推进记录（逐点验收）

规则：每点实现 → `npm run verify` → 三位评审（Kimi / GLM / MiniMax）确认 → 记录 → 才做下一点。

## v0.2.3 Flat Ledger 设置页与目录刷新 —— 已通过阶段评审

> 说明：下方原有条目保留第一轮 Flat Ledger 迭代证据（旧 All/Custom 范围 UI、radio 焦点救援等）。
> 这些范围控件已被后续“模型区简化（S0–S3）”整体移除并替换；当前计数与契约以本节置顶的新记录及
> 当前探针输出为准。

### 模型区简化（S0–S3，Astra 逐步审核 ✅）

- **S0 定稿 PASS**：计划纳入 Astra 条件：enable/disable 双向 proof 随 intent 保存；外部 refreshToken
  失效；缓存可开启但不升级确认；heldModels 优先遗留 optimistic；固定说明位不裁切；真实 Chromium
  验行 Y；verify 保持 38 步（旧步骤内扩充，不新增步）。A1–A16 契约矩阵定稿。
- **S1 PASS**：controller 增加 `ModelCatalogInfo/ModelEnableProof/ModelDisableProof/ModelToggleProof`
  与 `validateModels` editor；`toggleModel` 覆盖 [] 关闭写完整目录减 id、主动开启最后缺失项生成
  target [] + enable proof、缓存未确认可开启但不 disarm last-confirmed；proof 随首写/conflict 重试/
  手动 retry 原样保持，失效零写不降级；外部 token 改变/上下文改变失效对应证据；A1–A17 负控补齐。
- **S2 PASS**：controller/coordinator 与嵌入 engine 拆开稳定 inventory、最近确认证据与 selection；
  `loadCatalog` 完整候选需 freshHostSnapshot 的 context/token 一致、final []、revision 同 baseline，
  revision 变时 ABA 有界重读一次，仍不稳降 partial/failed；目录读取失败保留行/选择、失效确认；
  失败第 2 次仍 partial；S2-A..O 覆盖完整/部分/缓存/外部 token/失败恢复/迟 initial 事件/lost ACK
  not-read 静默确认/刷新 ABA/不可核对失败；旧 optimistic 不覆盖 heldModels，generation 递增。
- **S3 PASS（四轮复审闭环）**：
  * 删除生产 controller `modelScope/setAllModels/setCustomFromCatalog` 与 engine legacy no-proof
    []/baseline=[] 分支；移除 radio、scopeRef、document focusin/pointerdown rescue、旧 scope/label/
    outcome CSS 与旧 zh/en 键。
  * 新 UI：标题行左“模型”右 outline“获取可用模型”；固定说明位 min-height 18px、flex wrap 一句
    状态（[] 自动启用 / 完整显式关闭项不出现 / 部分证据提示获取 / needFetch / 路由 / 只读非操作 /
    恢复 / 失败 / 写入错误按优先级）；行仅 id+`role=switch`；稳定 inventory（含 held/历史），[] 下
    确认集合决定 ON、历史 OFF 行 aria-disabled+“当前不可用”；最后已确认可用模型 focusable
    aria-disabled+title+describedby+handler 守卫；busy 同节点“获取中…”+aria-busy/aria-disabled+
    handler 防重入，aria-busy 仅在按钮；普通成功仅 sr-only polite 固定数量，失败 assertive 合并
    去重；长列表展开后开关不收起。
  * S3 第一轮 FAIL 修复：fetch 未应用（Host 拒绝/锁请求失败/marker 存储失败）新增 RefreshOutcome
    failure 与固定失败反馈、clear on next success；[] 历史 OFF 行禁用与原因；旧重试仅在可执行写入
    错误显示、目录失效隐藏；错误摘要合并 Profile+模型失败；成功公告绑定本次主动完整获取固定
    count，不在后续过滤读取/代际变化重算；补 S3-I 残留 marker 阻塞归一 []。
  * S3 第二轮 FAIL 修复：`modelsErrorView.kind` recovery/fetch/write 防止获取失败绑定字段重试；
    新写入失败清旧 fetchFailure；只读用非操作帮助；无公共路由优先路由说明并清过期 fetchFailure；
    补 S3-J/K。
  * S3 第三轮 FAIL 修复：context/token 变化撤销旧 settings/rejected 等模型写入错误与重试，
    保留当前写入真实触发的 models-context-changed 公告；无公共路由过滤旧模型错误；补 S3-L。
    最终 React 479 PASS（S5 补一条成功公告被模型写入尝试清空的离线断言后 480）、locale 69/69、无 stderr、d0 13 + 7/7 inject。
- **当前离线证据**：controller 31、controller events 19、refresh 13、refresh coordinator 68、client
  bridge 19、integration 21、catalogue refresh 13、ReactDOM/jsdom 480 =
  **664 PASS**；verify 接入 UI 480 + integration 21 + catalogue 13 = 514，独立 150。typecheck、
  build、check-client-runtime、check-locale(69/69)、d0 smoke 13、d0 inject 7/7、diff --check 通过。
  S4 文档已同步 README 中英/DETAIL/ARCHITECTURE/MAINTAINER-GUIDE/P2-7/ROADMAP/本记录。
- **S5 已完成（真实 rc4 Chromium + fake Codex，未调用真实模型/真实 profile）**：
  * 旧验收脚本全部迁移新 UI 语义并逐项重跑：基础 18（Profile 双向、显式过滤/Work picker/Agent
    隐藏、完整目录归一、CLI Enter/blur、外部 profile 更新、chmod 真拒绝回滚+inline retry、
    720/430/焦点/live）；高级 15（双标签真 Web Lock 持锁保护/Profile 穿插/恢复解锁、WebView
    marker 启动恢复、离线重连、无效 CLI 冷失败/恢复）；刷新/双标签 12（新增 fake 模型 [] 下
    默认 ON、目录失败固定 note/alert 无成功 status、CLI A→B→无效→A、真实双标签 lift/restore）；
    样式几何 7（outline 按钮与原生按钮同高 28/12px/8px/透明/inset；36×21 原生 switch；固定
    note 18px 不裁切；hover、明暗 OFF 轨道/滑块可见；430 无溢出）。
  * 新增 `verify-isolated-models.mjs` 43 PASS / 19 截图：1440 初始/显式/归一 geometry 行 Y
    maxDelta=0；busy 同节点「获取中…」、aria-busy/aria-disabled、焦点保持且 Enter 不重入；
    Tab/Space/Enter 原生开关；新增模型默认 ON（models 保持 []）；目录失败/真实 chmod 保存拒绝
    +inline retry/中断恢复未完成（Host [] + marker + held 锁定）三类区分；唯一模型与 [] 历史
    OFF 行 aria-disabled+原因+零写；权限恢复后 Profile 可写触发自动恢复并清 marker，重载
    保持显式 [A,B]；英文 430 自动/错误长句不裁切、行 Y maxDelta=0；明暗 OFF 截图。
  * S5 发现并修复：成功 refresh 公告在后续模型写入尝试/错误时未立即清空（engine onStateChange
    对 optimistic/pending/error 清 `refreshAnnouncementCount`，S3-C 增离线反例，UI 480 PASS）。
  * 本地 `build-demo.mjs` 更新为内存 Host 初始 `models: []` + 六个虚拟模型；重建
    `flat-ledger-demo/client.js` 165854 bytes，plugin_manager 重新应用 demo bundle（application
    applied；无关 orca-agent-hooks 警告）。
  * 报告归档：isolated-dsh-rc4-{basic,advanced,refresh}-report.json、control-styles-rc4-report.json、
    isolated-models-rc4-report.json 与 `shots-v023/s5-*.png` / isolated-*.png；真实 Chromium
    合计 **95 PASS**。仅本地 harness 加长 openSettingsPage 菜单等待与 CDP close 错误处理用于
    验收稳定性，不改变产品代码。
  * S5 复审补证：430px `[]→显式→[]` 切换截图 `s5-430-en-{auto,explicit,back-auto}.png`、
    row Y maxDelta=0、note rect 与模型组高度 214→214→214、焦点保持在同一 switch；全新浏览器
    无缓存 + CLI 实际 A/B/C + 配置 `[A,B]`：首挂仅 A/B ON、部分证据提示、零写；关开 B 仍显式
    且未写 refreshToken；获取后 C 才出现 OFF、恢复显式 [A,B]；开 C 归一 []、status 清空；真实
    Work picker 恢复三模型且隐藏 Agent（截图 s5-first-explicit-{ab,fetched,normalized}.png）。
    高级脚本补被动标签等待真 Web Lock 时 `获取中…`/aria-busy=true/aria-disabled=true/native
    disabled=false/焦点保持/group 无 aria-busy，DOM 断言通过（18+15+12+7+43=95）。
  * S5-01 demo 隔离：`build-demo.mjs` 仅替换为 demo 缓存前缀
    `dsh-codexcli-demo.catalogue.v2:`（生产代码不变）；重建 flat-ledger-demo/client.js（UTF-8
    165854 bytes，日志改用 Buffer.byteLength）；新增 `verify-demo-isolation.mjs` 同源 jsdom
    10 PASS：默认路径与清空 CLI 路径两种上下文下，demo 6→7 模型、demo 写 demo 前缀缓存且生产
    缓存原值不变；同源生产 Section（fixture CLI 与 demo 同路径）显式 [real-a] 不显示 orion 等
    虚拟模型且只写含 real-* 的生产缓存；两命名空间独立。重新 apply demo bundle（applied）。
  * 最终离线全量复跑：controller 31、events 19、refresh 13、coordinator 68、bridge 19、
    integration 21、catalogue 13、ui-react 480 = 664 PASS；v020 route 47/answer 23/activity 30/
    integration 23/ui 25；typecheck/build/runtime/locale 69/69/d0 13+7/diff --check/pack 31 files。


- **设置状态机/刷新协议**：`src/settings-controller.ts`、`settings-refresh.ts`、
  `settings-refresh-coordinator.ts`、`settings-client-bridge.ts` 构建期嵌入 `client.js`。逐轮修复并固化
  红灯断言：连接 reset 废止旧 controller/session 意图与迟到 ACK；Gateway `gateway/internal`/畸形
  ACK 走 describe 核对；lift 丢 ACK 在独占内重读确认所有权后继续 restore；刷新窗口/独占锁 abort
  不提前释放；completed tombstone、pending invalidation、legacy 空数组/不同 token 兼容；恢复
  `recoveryRequired` 显式区分未提交与未核对；显式 All 写入前共享存储核对；刷新前已接受模型意图
  正常 drain；健康历史 token 锁失败不制造义务。正式探针：controller 11、events 19、refresh 13、
  coordinator 68、bridge 19、integration 21、catalogue refresh 13。
- **Flat Ledger 生产 UI**：移除旧 Section/ModelPicker/draft-save-revert 与旧刷新实现，生产 slot
  直接注册 V023Section；真实 ReactDOM/jsdom 探针 369 断言（stderr 0）覆盖即时写、字段错误/重试、
  只读、未知历史模型/最后确认模型、滚动恢复/StrictMode/卸载恢复、双标签被动保护、存储异常、
  目录上下文失效、键盘单选/IME/Enter+blur 去重、长列表折叠、响应式/主题/常驻公告。d0 重写为源级
  烟测 13 项 + 7/7 反向注入；v020 Agent UI 25、activity 30、integration 23、e0 model policy 10
  保持通过。
- **真实隔离 DSH + fake Codex + Chromium 验收**（本地开发区脚本，不改真实 profile/不调用真实
  模型）：基础 26、高级 14、刷新与多标签 12，共 52/52 PASS。修复真实浏览器暴露的 OFF 开关浅色
  不可见（改用 border-l3/border-l4/switch-thumb 令牌，像素裁剪确认 light 467 / dark 712 非背景
  像素）、目录重读禁用 radio 导致焦点丢失（document focusin/pointerdown + roving focus 恢复）、
  模型写 pending 与范围切换竞态（pending 禁用 radio）、刷新读旧缓存却报成功（ModelCatalog
  refresh 返回 boolean + invalidate 代际；index token 绑定 settingsRefresh；adapter 等待 fresh
  probe/失败重试后仍失败抛 SERVER）、冷启动 ensureServer 绕过等待预算（共享 6s deadline，bounded
  惰性执行，预算耗尽不调用 ensureServer、无未处理拒绝）。真实验收覆盖明暗主题、1440/720/430、
  Profile/模型/CLI 即时写与拒绝回滚/字段重试、真实模型选择器 Work 过滤/Agent 隐藏、真实双标签
  Web Lock 刷新保护/恢复、种子 marker 启动恢复、WebSocket 重建重连、CLI A→B→无效→A、冷目录
  失败→修复。
- **Step 6 收口回归修复**：最终评审发现 loading/failure 提前返回绕过公共 header 导致版本 span
  回退；改为统一 `frame()` 在所有状态渲染标题与精确 `当前插件版本 v0.2.3`，UI 探针精确匹配
  loading/ready/read-only 完整 span（不用子串）。Profile switch、CLI 输入、模型范围 radiogroup
  恢复 `aria-describedby`，help id 使用 React.useId（回退计数器）保证每实例唯一并断言引用存在、
  内容完整、两实例不同。同步修正 README/ DETAIL/ARCHITECTURE/CHANGELOG 的即时写（开关点击即写、
  CLI Enter/失焦提交）、Custom lift 写 `[] + token`/All 只写 token、恢复保护不泛化到普通主动编辑、
  6 s 是等待上限而非启动保证、Agent-only 无健康指示器；ROADMAP 去重；MAINTAINER-GUIDE 与
  P2-7-MANUAL-WALK 更新为当前字段状态机/局部锁/ReactDOM 探针/新版人工清单。verify 实际接入
  v023 React/integration/catalogue 共 403 项，其余 controller/events/refresh/coordinator/bridge
  五组 130 项为独立离线探针，离线合计 533 项。
- **PR #19 视觉打磨（按钮对齐宿主原语）**：用户截图指出模型范围“全部/自选”与“获取可用模型”
  视觉突兀（细描边方块、蓝色选中描边、卡片底色背景）。参照 DSH 原生设置页“打开配置文件”按钮的
  Button `outline size=sm` 与 SegmentedControl 原语：模型范围改为半透明互动底色的 4px 内边距分段
  轨道（radius-md 12px），未选中项透明底 + secondary 文字，选中项为 layer-1 浮起胶囊 + elevation-soft
  投影 + primary 文字；刷新与内联重试改为 28px 高、12px/18px 字号、8px 圆角、透明底、内嵌
  `--dsh-button-outline-color` 发丝线，hover/active 使用 interactive-bg-hover/active，禁用 0.4。
  控件视觉全部移入 token CSS 类（`.dsh-cx023-radio` / `.dsh-cx023-button`）而非内联样式，修复
  内联背景覆盖 hover 的问题；焦点环与键盘/无障碍语义不变。jsdom 新增结构/CSS 规则断言，真实 rc4
  Chromium 实测刷新按钮与原生“打开配置文件”几何/颜色完全一致（28px、12px、8px、透明底、相同
  内嵌阴影），hover 填充与原生相同为 rgba(255,255,255,0.08)，明暗主题 label/pill 切换正确，
  430px 无溢出。演示 bundle 已按新 client.js 重建并重装。
- **验收边界**：完整 `npm run verify` 含真实 CLI/模型回合，本次未运行（未获 live 授权）；已运行
  离线子集、构建、嵌入门禁、package shape 与上述隔离真实 DSH 验收。真实硬件 IME、Host
  `writable:false`、真实冲突竞态、运行中 turn 切换 CLI、宽视口下窄容器仍为已声明未真实覆盖项。

## P1-1 焦点可见性 —— 已通过

- 改动：`client.js` 的 `field` 删除 `outline: 'none'`（改为注释说明不得覆盖全局焦点环）。
- 静态断言：`d0-client-render-smoke.mjs` 新增 `assert !/outline:\s*'none'/`，输出 `no outline override: true`。
- `npm run verify`：5/5 通过。
- 运行时验证（真实页面 Tab 走查）：复选框获得焦点时出现高亮框；数字输入框（`模型目录缓存` = 60）出现 2px 蓝色焦点环。截图证据：`/tmp` 临时记录，见会话。
- 三位评审：**全部通过**。共同残余：verify 只做渲染断言，CSS 可见性属人工走查，不得记为"自动化已测"。
- 采纳的补充建议：静态断言（MiniMax）+ 明暗主题各走查一次（Kimi，待后续批次补）。

## P1-2 卡片令牌 —— 已通过（含两点内修正）

- 改动 `client.js:114-142`：`cardBg → cardFill(settings-card-fill)`；新增 `radiusXl` 并用于卡片圆角（原 `radiusMd`）；兜底值校正为 `sm 8 / md 12 / xl 20`（与 `base.css:18-22` 一致）。
- 依据：`base.css:32` 中 `settings-card-fill` 是 `bg-layer-2` 的别名 ⇒ **底色视觉零变化，属语义修正**；唯一视觉变化是圆角 12→20。行分隔线保持 `border-l2`（系统同行如此，`GeneralSection.module.css:51`）。
- 点内修正（评审提出并采纳）：
  1. 代码字体由 `--dsh-font-family-code` 改为 **`--ds-font-family-code`**——前者是用户输入列表（通常未设），主题在 `base.css:31` 才合成出可用值；
  2. 令牌表上方补充说明"兜底值镜像 `base.css`，非第二真源"；`radiusMd` 标注"由 P1-3 消费"。
- 新增静态断言（`d0-client-render-smoke.mjs`）：`radius fallbacks mirror base.css`、`code font token`——把兜底值漂移变成可自动拦截的回归。
- `npm run verify`：5/5 通过。
- 三位评审：**全部通过**。共同残余：圆角 12→20 的观感属人工验收；明暗主题各需一次视觉走查（并入最终批次）。

## P1-3 列表框架令牌化 —— 已通过

- 改动 `client.js:303-316`：`listBox` 边框 → `0.5px ${T.cardStroke}`、圆角 `10 → T.radiusMd`（兑现 P1-2 悬空令牌）；`listRow` 分隔线 → `0.5px ${T.border}`。
- 依据（三位各自核实）：系统嵌套模型条目外框为 **0.5px + `border-l4`**（`ModelsSection.module.css:678-686`），行分隔为 `border-l2`（同文件 `:423,542`；`GeneralSection.module.css:49-52`）。l2/l3/l4 强度递增（浅色主题 0.10/0.12/0.16）。
- 现状：`grep rgba(127` 除三处 `var()` 兜底外零命中。
- **新增不变式断言**（采纳 MiniMax）：先剥离所有 `var(--x, …)` 形式，再断言剩余源码不含任何颜色字面量——"每个颜色字面量都必须是令牌兜底"。实测 `no bare colour literals: true`。这条覆盖整类回归，而不只是本点。
- `npm run verify`：5/5。
- 三位评审：**全部通过**。保留 0.5px（GLM/Kimi：系统本身全用 0.5px，改 1px 反而偏离）。
- 转入 P2 批次的建议项：
  1. 细线宽度改用 DPR 感知令牌 `var(--dsh-hairline-width, 0.5px)`（`dsh-client-ui-theme/src/client/styles.ts:12,29-31`，1× 屏得 1px、2× 得 0.5px），本文件共 6 处；
  2. 嵌套列表圆角由 `radiusMd(12)` 改为 `radiusLg(16)`，与系统嵌套条目一致（`ModelsSection.module.css:685`）；
  3. 补 DPR 1/2 与明暗主题的视觉走查。

## P1-4 字号与层级 —— 已通过（含一次改判 + 两处修正）

- 改动：`pageTitle` 20/26/600 → **18/28/500**；`pageIntro` → **14/22**（原 13/20）；`cardHeadTitle` 14/20/600 → **13/22/500**；`cardRow` padding 14 → **16px**；层级 `h1→h2`、`h2→h3`。
- **改判记录**：GLM 首轮判"不通过"，理由是页面级说明应为 14px。主持人复核 `ModelsSection.module.css:22-27`、`AgentPresetSection.module.css:16-21` 确为 `14px/22` + tertiary，Kimi 亦改判同意 ⇒ 采纳 14px。Kimi 原引的 13px（`HostReleasePrompt.module.css:11`）属提示条，不可类推。
- **修正两处**（Kimi/GLM 共同指出）：降级态标题 16px 残留消除——ready / loading / ErrorBoundary 三处统一复用 `pageTitle`；过时注释同步（原写 13px）。
- **新增渲染级断言**（采纳 MiniMax 的 canary 方案）：从渲染树取 `h2/h3`，断言 `18/500` 与 `13/22/500`、且 `h2.fontSize > h3.fontSize`；断言上方注明权威源。**反向验证**：把 `pageTitle` 改回 16px → `heading scale matches settings-general: false`、退出码 1；还原后 0。
- `npm run verify`：5/5。
- 验收措辞（采纳 MiniMax）：*排版经渲染级断言 + 源码核对；断言覆盖 fontSize/fontWeight/层级，不含 lineHeight；DSH 无排版令牌，主题升级不自动跟随。*
- 自定项：卡片头内边距 13/11 无系统基准（`GeneralSection.module.css:47` 将行内布局交给注册项），维持现状。

## P1-5 测试夹具残留清理 —— 已通过

- 改动：`e0` 删除 `preferredEffort`（形参 `:17` + 运行时成员 `:27` + 冷启动用例 `:52`）；`d0` 删除 `holdSettleMs` 与三处 `defaultEffort`（含两个模型夹具）。
- 复查：`preferredEffort`/`holdSettleMs` 在两个脚本中零命中；`defaultEffort` 仅存于 `e0:80-84`（"档位来自 CLI"断言）与 `src/catalog.ts` 只读投影、`b0:39` 日志打印——均属正当。
- **采纳 GLM**：`e0` 档位断言前加前提 `catalogueDefault !== undefined`，堵住"两边都是 `undefined` 仍通过"的假通过 → 新增 PASS 行 `catalog reports a default level -> low`。
- **采纳 MiniMax**：`verify.mjs` 新增 `removed-name sweep` 步骤，硬编码清单 `['preferredEffort','holdSettleMs','hiddenModels','knownModels']`（手动维护，不由 `Config` 派生，避免与 adapter options 混淆），扫描 `client.js`、`cordis.patch.yml`、`src/`、`probe/scripts/`。
- **反向验证（MiniMax 要求，四目标同时注入）**：
  - 四个目标各注入一处 `holdSettleMs` → `removed-name sweep` FAIL，逐行列出四个文件，**退出码 1**；
  - 还原 → 6/6 全绿、退出码 0。
  这证明了四个扫描目标都没有被静默跳过（sweep 最可能的失效方式）。
- 记录为技术债：probe 为 `.mjs`，不在 `tsconfig.json` 的 `include` 内，`checkJs` 覆盖评估延后（成本 0.5–1 天，收益与本轮失效模式不匹配）。

## P1-6 刷新结果如实上报 —— 已通过（含一次反对后的重构）

- 缺陷：`refreshCatalogue` 只看写回是否成功就报「已同步」；**冒烟在 `catalog(ok:false)` 下仍断言成功**，把缺陷固化了。
- 重构：判定不再是单值分支，而是**可组合事实**
  ```js
  function syncReport(restored, observed, changed) {
    const keys = []
    if (observed === undefined) keys.push('syncFailed')
    else keys.push(changed ? 'synced' : 'syncUnchanged')
    if (restored !== true) keys.push('syncRestoreFailed')
    const tone = observed === undefined || restored !== true ? 'error' : changed ? 'success' : 'info'
    return { keys, tone }
  }
  ```
  - 读取失败与恢复失败**同时发生时两条都显示**，不会互相掩盖（Kimi 反对点）；
  - `syncLeftOpen` → 改名 `syncRestoreFailed`，文案去掉"已同步"（*未能恢复原来的勾选：当前为全部启用*），色调 error（MiniMax P3）；
  - `changed` 由长度比较改为 **id 集合比较**（GLM：同数替换会误报"未发现变化"）。
- 自动化：五个分支各有断言 + **读取次数**断言（预算耗尽必须 5 次、发生变化即 1 次退出）：
  `read failed…` / `a grown catalogue…` / `an identical catalogue…` / `both failures are stated…` / `a failed write-back…`。
- **测试接缝（MiniMax 提议）**：仅在上述场景内把沙箱 `setTimeout` 换成即时触发版，生产代码零改动；client smoke 由 31s 回到 **6s**，其余路径仍用真实计时器。
- `syncLeftOpen` 已进入 `removed-name` 扫描清单，旧文案不会回归。
- verify：**6/6 通过**。
- 已知行为（记录不修）：轮询一旦检测到差异即退出，若 CLI 同一次刷新中既增又减，最终状态以该次读取为准。

## P1-7 注释纠错与"重载后生效"提示 —— 已通过

- 注释：`src/index.ts:115-121` 原称"volatile 型设置变更后热重载即生效"，与 `cordis-plugin-loader/src/config/entry.ts:158-166` 相反（volatile-only 保存不重挂，`apply` 期快照值永久陈旧）。改为如实描述：快照型设置走重载生效，volatile 型必须逐次 `Volatile#get()` 读取。
- 提示：`codexBin`、`modelCacheTtlMinutes` 两项的实际语义是"进程内状态在插件加载时建立"（前者决定 `ensureServer()` 用的可执行文件，后者只影响缓存淘汰节奏），因此加 `needsReload`（*重新加载插件后生效*）。`cwd`、`maxThreads` 不加——它们每次调用都现读。
- 自动化（三轮意见收敛的结果）：
  1. `snapshot fields carry a reload hint` —— 计数断言 2/2，堵"提示全丢"；
  2. `reload hint sits with the right fields` —— **子树定位断言**（MiniMax：计数法无法证明提示挂在对的字段上）。逐一取出 `codexBin`、`modelCacheTtlMinutes` 的 `label` 子树必须含 `needsReload`，`cwd`、`maxThreads` 必须不含。
- **反向验证（两条断言互为独立）**：把 `codexBin` 的 `note` 挪到 `cwd` 后重跑——
  ```
  退出码: 1
  snapshot fields carry a reload hint: true (2/2)     ← 计数法仍绿，说明它抓不到位置错误
  reload hint sits with the right fields: false      ← 定位断言抓住
  ```
  还原后 `npm run verify` → **6/6 ALL PASS**，退出码 0。
- 复审意见处理：Kimi、GLM 首轮通过；MiniMax 通过但要求把计数断言升级为子树定位（已实现，见上），另提出 T1（让两项真正生效）属机制改动，转入待确认清单，不在本轮范围内。
- 复审加固（MiniMax 可选建议，已采纳）：`hintHome` 原本用 `textOf(label).includes(name)` 子串匹配，将来若出现 `codexBinPath` 这类前缀同名字段，`find` 会先命中错误的 label。改为**逐个子节点精确相等**（`childrenOf(label).some(child => textOf(child) === name)`）。加固后重做负向验证（note 挪给 `cwd`）→ `reload hint sits with the right fields: false`、退出码 1；还原 → 6/6 ALL PASS。
- 三家终审：Kimi 通过（确认 `textOf` 不跨兄弟、四名无子串冲突）、GLM 通过（确认 `maxThreads` 现读语义、断言不会空过）、MiniMax 通过（确认严格比较挡住"label 未渲染"的假通过）。

## P2-1 只读/忙碌态真实禁用 —— 已通过（三家一致）

- 缺陷（用户可见）：文档 `writable:false` 时字段照常可编辑 → `dirty` 变真 → 保存按钮亮起 → `save()` 里 `if (!dirty || !writable) return` **静默返回，页面一个字不说**。另：保存中状态行显示「只读」（`writable` 把 `!saving` 混了进来）。
- 状态模型一分为二：
  ```js
  const locked = snapshot.writable === false   // 文档权限
  const busy = saving || refreshing === true   // 有写操作在飞
  const writable = !locked && !busy            // 当前能否编辑/提交
  ```
- 字段三件套（`Text`/`Num`/`ModelPicker`）新增 `disabled`，落到原生 `input`，并**同步降视觉**（只加属性时控件仍是满强度，看着能输入）。
- 保存/撤销 `disabled: !writable || !dirty`；刷新 `refreshing === true || locked`；状态行 `locked ? readOnly : dirty ? dirty : ''`；`refreshCatalogue` 内加只读早退（按钮 disabled 只是提示，冒烟直接调 handler）。
- **禁用视觉三档，各指一条系统规则**（拒绝凭感觉取值）：
  | 控件 | 值 | 先例 |
  |---|---|---|
  | 输入框 | `opacity .6` / `cursor default` | `dsh-client-ui-settings-models/.../ModelsSection.module.css:1100-1103` |
  | 复选框 | `opacity .5` / `cursor default` | `dsh-client-ui-primitives/.../Checkbox.module.css:84-87` |
  | 按钮 | `opacity .4` / `cursor default` | `dsh-client-ui-primitives/.../Button.module.css:18-21`、`ModelsSection.module.css:237-245` |
  标签文字不弱化（系统亦然）；不加整块卡片提示（系统在智能体预设页对禁用卡片也只改指针）。
- **行为扩张（GLM/MiniMax 待确认）**：`refreshing` 也纳入忙碌态。刷新会把 `previous` 整份写回 `models`，期间的勾选会被静默覆盖——与 P2-1 同一个"输入被吞"的缺陷族。
- 自动化（真实渲染组件，可写/只读/保存中/刷新中四种）：
  ```
  writable render leaves controls enabled: true (8/8 inputs)
  hook layout matches the panel: true (8 useState calls)
  read-only render locks every field: true (8/8 inputs)
  read-only render dims every field: true
  read-only render locks save/revert/refresh: true
  read-only render says read-only, not dirty: true
  read-only save and refresh refuse to write: true
  in-flight render locks fields while saving: true
  in-flight render reports unsaved change, not read-only: true
  refreshing render locks fields and the refresh button: true
  refreshing render makes no status claim: true
  ```
- **两个必要接缝，都带守卫**（MiniMax 判定条件）：
  1. 只读渲染必须带**非空草稿**，否则 `!dirty` 已经把按钮禁掉，`!writable` 是否生效测不出来（第一版正是这样，注入"保存按钮退回 `!dirty || saving`"**没失败**才发现断言空过）。草稿与 saving/refreshing 按 **hook 序号**注入（Section 顺序：0 snapshot / 1 catalogue / 2 known / 3 draft / 4 saving / 5 refreshing / 6 note / 7 noteTone）。
  2. 守卫：渲染后断言 `hookIndex === 8`；命中 override 时比形状（`typeof`/`Array.isArray`/`null`）不符即响亮失败。注入一个 `useState` 两条同时触发。
  3. 场景渲染用 `{ ...READY_SETTINGS, writable }` **新对象**，不就地改共享 fixture —— 第一版在 `finally` 里还原，handler 闭包读到还原后的 `true`，导致"处理器拒绝写入"断言在生产代码正确时也失败。
  4. span 文本随 `walk` 收集（`spanNodes`），不再二次调用组件求值 —— 二次调用进入的是**另一份 state 快照**（实测 `enabledCount 3 / 3` vs `2 / 3`、路由渲染成 `—`），是"断言绿着、却在读另一棵树"的静默失效。
- 注入验证（九条，退出码全 1）：ModelPicker 不下发 disabled / 只加 disabled 不降视觉 / 保存按钮退回旧条件 / 撤销按钮退回旧条件 / 刷新忽略 `locked` / 状态行退回 `!writable` / 刷新处理器去掉早退 / `save()` 去掉 `!writable` / `refreshing` 不纳入忙碌态 / hook 重排 + 形状守卫。
- 边界记录（MiniMax 要求）：处理器早退经**直接调用**验证；`disabled` 经**渲染树**验证；**真实浏览器中 disabled 按钮不可激活未验证**（vm 沙箱无真实 DOM 事件语义）。
- 未采纳并说明理由：`change` 不加 `if (!writable) return` —— 它只由带原生 `disabled` 的 `input` 触发，守卫在当前实现下不可达，属死代码（Kimi 认可）。
- verify：**6/6 ALL PASS**。
- 三家终审：Kimi 通过（0.5/0.6/0.4 三档分别合规；`change` 不加不可达守卫成立）、GLM 通过（撤回"复选框 0.4"、认可刷新期锁字段、接受保存中 <1s 的变淡闪烁）、MiniMax 通过（四条闭环；认可 `busy = saving || refreshing`，理由是刷新窗口内勾选会被静默丢弃属数据丢失而非观感）。
- **遗留风险（MiniMax，不阻断，进待确认清单）**：`busy` 是缓解不是修复。写回仍用刷新起点的 `previous`；若有**不经过 UI 锁**的路径（Models 页写入、外部 `settings/document-updated`）在窗口内改 `models`，仍会被覆盖。真修法是最终 `mutate` 前重读 `valuesRef.current.models` 或做合并。

## P2-2 删除死参数 `loadCatalogue(force)` —— 已通过（三家一致）

- 缺陷：`@param force - ask the Host to re-read the CLI catalogue first.` 掩盖了一个函数体**零引用**的形参；真正触发重探的是调用方写 `refreshToken`，此参数不具备该能力。两个调用点 `loadCatalogue(true)` / `loadCatalogue()` 并存，制造"行为不同"的错觉。
- 改法：签名改 `async () =>`，`@param` 删除，注释改为如实并**指向可验证位置**（`CodexChatAdapter.listModels` 按 `enabledModels` 过滤；强制重探由 `refreshCatalogue` 写 `refreshToken`）。不引入替代参数：让读取函数去写设置是反向依赖，且与 `refreshCatalogue` 的编排重复（GLM 补证：Remote 的 `catalog()` 本就无参，`dsh-api-settings-controller/src/models.ts:144`）。
- 三条断言（缺一不可）：
  ```
  no phantom @param in the catalogue reader: true
  catalogue reader declares no options: true
  catalogue reader is called with no options: true (2 call sites)
  ```
  第三种形态（形参回来且体内读它）、第四种（调用点传实参）逐一注入，退出码全 1。声明正则**fail-closed**：形态不匹配即失败（已写进注释，防止后人改松）。
- 未采用 MiniMax 的运行时 arity（`loadCatalogue.length === 0`）：① `loadCatalogue` 是 `Section` 内的局部 `const`，外部不可达，冒烟拿不到；② `.length` 数不到默认参数（`async (force = false)` 仍为 0），静态捕获整个形参列表更严。MiniMax 复核后撤回该建议。
- 未把 `force` 加进 `removed-name sweep`：通用词会误伤；改用针对注记 + 签名的窄断言。
- **同族缺陷（GLM 发现，已修）**：`client.js:510-514` 原称「`codex` 是本插件自己的 Remote，返回**未过滤**列表」——来源错（实际走 `ctx.remote.models` harness 目录面）、语义错（`src/adapter.ts:184-195` 按 `enabledModels` 过滤），且与同文件 `refreshCatalogue` 里「Host 只返回已启用模型」**自相矛盾**。已改为如实陈述并标注 `file:line`。
- 补记（MiniMax）：`refreshCatalogue` 缺"为什么两个 op 必须在同一次 `mutate`"——拆开若中间失败，`models: []` 已持久化、限制被永久静默解除、`restore` 永不写回。已补进注释。
- **方法论记录（MiniMax）**：此类"注释断言了代码不具备的能力"只能靠评审清单元规则兜底——*注释若断言行为，必须指向可验证的 `file:line` 或一条断言*。自动化仅能覆盖「注记指向不存在的标识符」这一子类（三方各扫，零命中）。
- verify：**6/6 ALL PASS**。

## P2-3 可访问性 —— 已通过（三家），含两处评审后的改进

- 缺陷：① 刷新结果（`synced`/`syncFailed`/`refused [detail]`）只是普通 `<p>`，**读屏读不到**；② 三个复选框只有 `title="勾选模型"`，**可访问名称完全相同**。
- 改法：
  - 结果消息拆成**两个常驻 live region**（`role="status"`+`aria-live="polite"` / `role="alert"`+`aria-live="assertive"`），只有当前色调的那个装文本，另一个为空。两处理由都是实测过的坑：**与文字同时插入的 region 不被部分读屏播报**（Kimi）；**角色随文字变化会被 AT 缓存**（GLM）。`aria-live` 显式写出是故意冗余（`role` 已隐含），已在注释里写明"不要清理"（MiniMax）。
  - 失败用 `alert`、其余用 `status`，对齐系统（`ModelsSection.tsx:481/495`、`SettingsDocumentAction.tsx:42`、`AgentPresetSection.tsx:136`）。
  - 复选框 `aria-label: \`${t('toggleModel')}: ${model.id}\``（`aria-labelledby` 不可用：`nameIsRedundant` 为真时可见名**根本不渲染**，会指向空节点）。
  - 「未保存 / 只读」状态位**不加** live 语义（持续状态，逐键播报会盖掉事件消息；三家一致认可，GLM 并指出系统 `SettingsForm.tsx:59` 的场景是"整块表单不可写"，与本页不同）。
- 断言：
  ```
  outcome is announced as a live status: true
  failure is announced as an alert: true
  both live regions exist before there is anything to say: true
  every checkbox names its model: true (3 boxes)
  ```
  命名断言是**三个 id 分别被某个 aria-label 以它为结尾**，不是"包含冒号"这种弱条件。
- 测试接缝第三次加固（本轮暴露的问题）：形状守卫对 `undefined` 初值不再约束类型（`note` 初值 `undefined`，面板后续赋任意值，守卫不该比被测代码更严），代价是"同类型布尔重排"逃逸，故补
  - **hook 顺序指纹** `['loading','loading','function','object','boolean','boolean','undefined','string']`（插入/改型/异类重排都会红）；
  - **行为判别**：只有刷新会把按钮文案改成 `fetching` → `in-flight render keeps the fetch label` / `refreshing render relabels the button`，专抓 saving↔refreshing 互换。
- 反向验证（七条，退出码全 1）：删 `role` / 删 `aria-live` / 删 `aria-label` / 错误也用 status / live region 退回条件挂载 / 插 `useState` / 纯重排 saving↔refreshing。
- 待确认清单新增（MiniMax 发现，P3）：`load()` 在 settings 身份变化时**无条件 `setNote(undefined)`**，任何外部写入都会静默抹掉正在显示的结果消息；`change()` 里的清除是有意的，`load()` 里这条不是必需，建议删掉让 `change`/`setStatus` 独占 note 生命周期。
- verify：**6/6 → 7/7 ALL PASS**（新增 package shape，见下）。

## P2-4 `package.json.files` 移除 `docs` —— 已通过（三家，含两轮阻断修正）

- 缺陷：38 个文件、约 700 kB 的评审/设计材料随插件分发（`docs/` 全是内部材料，装好的用户打不开也用不上）。
- 改法：`files` 去掉 `docs`。
  打包结果：**48 文件 / 789.7 kB 解包 / 322 kB 压缩 → 10 文件 / 85.5 kB / 26.3 kB**。
- 加了**门禁步骤** `package shape`（不是只改配置）：读 `npm pack --dry-run --json` 的**真实清单**，断言
  - 无任何 `docs/` 条目；
  - 必需件齐全：`client.js`、`cordis.patch.yml`、`icon.svg`、`package.json`，且存在 `lib/*.js` 与 `locale/*.json`。
  ```
  no internal material in the tarball: true (10 files, 26 kB)
  ```
- 反向验证：把 `docs` 加回 `files` → `false (48 files, 314 kB)` + 逐条列出 38 个文件、退出码 1；删掉 `files` 里的 `cordis.patch.yml` → `missing: cordis.patch.yml`、退出码 1。还原 → **7/7 ALL PASS**。
- 选择读真实清单而非只查 `files` 字段：`files` 只声明意图，`.npmignore`、glob 与 npm 隐式规则都可能让意图落空。

### P2-4 修正：`docs/DETAIL.md` 必须随包（GLM 命中，阻断）
- 缺陷：`locale/en.json:5` 与 `locale/zh.json:5` 都写着 `"detail": "docs/DETAIL.md"`。把 `docs` 整个移出 `files` 后，**真实压缩包安装**的插件详情页会显示失败 + 重试按钮，且不回退 README（本包根本没有 README）。规范原文：`dsh-agent-preset/skills/dsh-doc/references/host-plugin.md:36`（`meta.detail` 文件缺失 → 显示 failure，不回退）与 `:38`（**把详情文档所在目录保留在 `files` 里**；本地链接安装不按 `files` 过滤，所以只有打包安装能暴露）。
- 为什么本机看不见：profile 是**本地目录链接**安装，不走 `files` 过滤。这正是"本地看着好好的、用户装着是坏的"。
- 改法：`files` 精确放行 `docs/DETAIL.md`（不是整个目录）。详情文档 4.7 kB、无相对链接/图片引用（已核 `docs/DETAIL.md` 无 `![]()` 与 `](...)`），远低于 `pluginManager.detailMaxBytes`（默认 1 MiB）。
- 门禁升级为**允许清单 + 依赖可达性**（MiniMax 建议的允许清单形态）：
  - 每个打包路径必须匹配 `lib/*.js`、`locale/*.json`、`client.js`、`cordis.patch.yml`、`icon.svg`、`package.json`、`docs/DETAIL.md`，或 npm 恒含的 `README*/LICENSE*/LICENCE*/CHANGELOG*`；
  - 从 `locale/*.json` 读 `meta.detail`，断言其指向的文件**在真实清单里**；
  - 断言 `npm pack` 退出码为 0（Kimi：npm 失败时 stdout 也有内容，不能照读）。
  ```
  shipped files are all accounted for: true (11 files, 27 kB)
  meta.detail ships in the tarball: true (docs/DETAIL.md)
  ```
- 反向验证（三条，退出码全 1）：去掉 `docs/DETAIL.md` → `meta.detail points at a file the tarball lacks: docs/DETAIL.md`；`files` 加 `src` → `ships unlisted: src/adapter.ts, …`；`docs` 整目录加回 → `ships unlisted:` 38 条。还原 → **7/7 ALL PASS**。
- 最终包体：11 文件 / 90.2 kB 解包 / 28.1 kB 压缩（原 48 / 789.7 kB / 322 kB）。

## P2-5 细线改 DPR 感知令牌 —— 已通过（三家），含一次分歧收敛

- 缺陷：`client.js` 6 处 `border: '0.5px solid …'` 硬编码。0.5px 只在 DPR 2 下恰好等于 1 设备像素，其它档位由引擎取整，布局宽度与实际绘制宽度不一致（分数 DPR 下边缘错位）。
- 改法：抽成令牌表一项
  ```js
  hairline: 'var(--dsh-hairline-width, 0.5px)'
  ```
  6 处统一 `${T.hairline} solid ${…}`。令牌由主题插件发布：`max(1, floor(0.5*dpr))/dpr`，并在 `(resolution: Ndppx)` 变化时重算（`dsh-client-ui-theme/src/client/styles.ts:22-35`）。
- 断言（先剥离注释，再剥掉令牌自身，最后查裸值）：
  ```js
  const hairlineCode = stripComments(src)                       // 注释解释取值，不参与检查
  const withoutHairline = hairlineCode.replace(HAIRLINE_TOKEN_ALL, '')
  const bareHairline = /\b0\.5px\b/.test(withoutHairline)
  const numericHairline = /(?:border|borderTop|…|borderWidth|borderTopWidth|…)\s*:\s*['"`]?0\.5\b/.test(hairlineCode)
  ```
  两个正则按用途拆开（`g` 给 `replace`、无 `g` 给 `test`）：带 `g` 的 `test` 会推进 `lastIndex`，原本"能工作"依赖调用顺序。
  `numericHairline` 是 MiniMax 指出的真盲区：React 会把数字 `0.5` 渲染成 `0.5px`，绕过字面量检查；只匹配宽度属性，`opacity: 0.5` 不误伤（已验证）。
- 反向验证（五条，退出码全 1）：一处退回字面量 / 六处全退回 / 令牌表退回裸值 / 剥掉令牌后不再使用 / `borderWidth: 0.5` 数字形式。
- **分歧收敛（0.5px vs 1px 兜底）**：GLM 主张 0.5px（系统仅有两处令牌用法都这么写），MiniMax 主张 1px（担心 DPR 1 下被抹成 0）。GLM 用本机 Chromium 159 无头模式实测：裸 `0.5px solid` 在 DPR 1 / 1.25 / 1.5 / 2 四档**均渲染为恰好 1 个设备像素**，不发虚也不消失（引擎对正边框保留一设备像素下限）；而 `1px` 在 DPR 2 下是 2 设备像素、粗一倍。**MiniMax 复核后撤回 1px**，并补了对照表：DPR 1 两者等价、DPR 2 只有 0.5px 正确。结论：兜底保持 0.5px，注释写明实测依据与系统一致性。
- 记录一处**我此前的夸大**（GLM 指正）：系统里用该令牌的只有 2 个 CSS 文件，另有 146 个 CSS 文件仍硬编码 0.5px。所以这是改进，不是"与系统完全一致"。
- verify：**7/7 ALL PASS**。

### P2-4 追加修正：随包详情文档的事实错误（Kimi、GLM 同时命中，阻断）
两位评审各自核出 `docs/DETAIL.md`（**唯一随包的用户可见文档**）与实现不符，合并去重后共 5 处，逐一核实并改写：

| 原文 | 事实 | 依据 |
|---|---|---|
| "Quota surfaced from the CLI's account state" | 没有任何配额上报；只有逐轮 token 用量映射 | `src/adapter.ts:106-140`、`:265-268`、`:361`（`type:'usage'`） |
| "Fetch available models re-reads the Host's catalogue snapshot … and after a save" | 实际是**先解除限制 → 写 `refreshToken` 触发重探 → 再写回选择**；"after a save" 不成立（保存不写 `refreshToken`） | `client.js:536-575`、`src/index.ts:128-133` |
| "Thinking level … otherwise falls back to the model's own default" | **不支持的档位直接报错**，不回落 | `dsh-llm/src/index.ts:915-933` 抛 `UNSUPPORTED_REASONING_EFFORT` |
| "The Plugins page form … DSH generates an editable form" | 本包自带设置分区且 `auto: false` 关闭自动表单 | `src/index.ts:106-111`、`client.js` 的 `settings.section` |
| "Configuration lives on the Plugins page instead" | 配置在 Settings → Codex CLI | 同上 |

改写后另补两条读者必须知道的事实：面板在文档不可写时**整块只读并禁用控件**；`codexBin` 与 `modelCacheTtlMinutes` **重新加载插件后生效**（面板已标注）。
- 机械防线：`removed-name sweep` 现在把 `docs/DETAIL.md` 纳入扫描（并把扫描扩展名加 `.md`）。负向验证：往文档里写入一个已删配置名 → `docs/DETAIL.md: preferredEffort`、退出码 1。
- 未做的：不解析散文、不做"文档声明 vs 代码"的自动核对——这类只能靠评审（MiniMax 的元规则：注释/文档若断言行为，必须指向可验证的 `file:line` 或一条断言）。本轮的 5 处修改都已按此标注依据。

## P2-6 嵌套列表圆角 `radius-md` → `radius-lg` —— 已通过（GLM、MiniMax；Kimi 见 P2-5 一并通过）

- 缺陷：模型列表外框用 `--dsw-radius-md`（12px），而它嵌在卡片内（卡片是 `radius-xl` 20px）。系统对同样的嵌套用**更小的半径**让两条曲率同心：`ModelsSection.module.css:685` `.modelEntry { border-radius: var(--dsw-radius-lg) }`。
- 改法：令牌表新增 `radiusLg: 'var(--dsw-radius-lg, 16px)'`，`listBox.borderRadius` 改用 `T.radiusLg`；同时删除已无引用的 `radiusMd`（不留死令牌），半径兜底断言从 `sm/md/xl` 改为 `sm/lg/xl`。
- 断言（新增，之前完全没覆盖）：
  ```
  model list frame uses the nested radius: true
  ```
  做法：`walk` 收集唯一带 `overflow:'hidden'` 的裁剪框（就是模型列表外框），断言其 `borderRadius` 字面量含 `--dsw-radius-lg`。
- 反向验证：退回 `T.radiusMd`（已删除，渲染为 `undefined`）→ `false`；改成硬编码 `'12px'` → `false`；`radius-lg` 兜底写错 16→12 → `radius fallbacks mirror base.css: false`。退出码全 1。
- verify：**7/7 ALL PASS**。

### 记录两条边界（MiniMax）
- `stripComments` 的两条正则：`/^\s*\/\/.*$/gm` **要求整行以 `//` 开头**，所以字符串里的 `//`（如 `client.js:934` 的 `xmlns: 'http://www.w3.org/2000/svg'`）不会被剥；残余风险只有 `/\/\*[\s\S]*?\*\//g` 无锚定——将来若有字符串含 `/* … */`，其中的真实缺陷会对该检查隐形。**决定记录不改**：换成 tokenizer 级解析成本远超收益。
- `docs/DETAIL.md` 纳入 `removed-name sweep` 只覆盖「已删标识符在文档里复活」，**不覆盖散文事实漂移**——本轮查出的 5 处（配额、刷新机制、思考档位不回落、设置入口、配置位置）sweep 会全部放行。真正兜住它们的是「逐条标注依据」这条元规则的落地执行，不是自动化。这一点已写进记录，避免后人误以为有机械防线。

### P2-4 第二轮修正：随包详情文档再查出 6 处（Kimi、GLM）
第一轮改完 5 处后两位复审又各查出问题，合并去重 6 处，**全部核实后改写**：

| 原文 | 事实 | 依据 |
|---|---|---|
| 「本插件不获取配额」写成"CLI 在该路径不暴露配额" | CLI 有 `account/rateLimits/read`、`RateLimitSnapshot` 含 credits/balance；不可对 CLI 能力下判断 | `probe/auth/codex.strings.raw`；Kimi 引 `RateLimitSnapshot.ts:10-14` |
| "The CLI does not emit reasoning deltas" | 协议确有 `item/reasoning/text`、`item/reasoning/summary`；只是本路由不上浮 | `probe/auth/codex.strings.raw` |
| "the plugin never writes configuration" | 主语混了：localStorage 缓存不是配置；但刷新确实经设置服务写入 | `client.js:598-599,623` |
| "change routes" | 面板里 routes **只读展示** | `client.js:766-772` |
| "arrives in a later version" / "later versions activate" | 对未来的承诺；工具路由是否投入尚未决定 | 规范 `host-plugin.md:36`（只写已实现已验证的行为） |
| "always prepends `$CODEX_HOME/AGENTS.md`" | ① `always` 过强（文件不存在时无从注入）；② `prepends` 位置错——实为 **user 角色**指令块，排 developer 指令之后、请求之前 | `probe/REPORT-codex-protocol.md:224-242` |
| 引号内的面板文案 "applies after a plugin reload" | 界面实际是 "Takes effect after the plugin reloads" | `client.js:107` |

补写三条此前缺失但读者可见的行为：**关闭模型后已在用它的会话下一次请求报错**（`src/adapter.ts:210-216`）；**对话由 CLI 落盘**（`thread/start` 的 `ephemeral: options.sessionId === undefined`，`src/adapter.ts:391`，记录在 `~/.codex/sessions`、出现在 `codex resume`）；**`$CODEX_HOME/AGENTS.md` 注入**，并说明本包已传 `project_doc_max_bytes=0` 去掉工作目录里的仓库指令、但去不掉这一份（`src/appserver.ts:56`、`probe/REPORT-codex-protocol.md:242`）。
另修一处自相矛盾：第 1 层设置说明里同时有 "change routes" 与 "routes are shown, not edited"。

`docs/DETAIL.md` 4662 → 6878 字节（`detailMaxBytes` 默认 1 MiB）。三家终审：Kimi 通过、GLM 通过、MiniMax 通过（打包门禁部分）。

## P2-7 人工视觉走查 —— 已交付可执行清单（`docs/P2-7-MANUAL-WALK.md`）

自动化能做的部分已经做完，剩下八条**只有真机能验**，写成"怎么做 / 算什么算过 / 算不过怎么记"：

1. 细线在三档缩放（DPR 2 / 125% 或 150% / 1× 外接屏）：一条、连续、不发虚、无缺线无双线；
2. 嵌套圆角：列表外框 16px 比卡片 20px 更"方"，四角无白色直角缺口；
3. 只读态：五个输入框、三个复选框、三个按钮全部不可用，状态位显示"只读"而非"未保存"（最坏的失败形态是"按钮可点但静默无反应"）；
4. **打包产物安装后**详情页能完整打开（本地链接安装不按 `files` 过滤，本机永远看不出缺失——GLM 与 MiniMax 都点名过这个盲区）；
5. 键盘 Tab 走查：每个控件都有 2px 焦点环，顺序与视觉一致；
6. 明暗主题对照；
7. **读屏播报**（MiniMax 补充）：成功/未变化走`status`礼貌排队、失败走`alert`打断、编辑字段**不**播报"未保存"、复选框念出模型 id——vm 沙箱无真实 DOM 事件语义，这条只能真机验；
8. **刷新窗口内的勾选**（MiniMax 补充，对应待确认清单里的 P3）：外部窗口在刷新期间改动会被写回覆盖且无提示，需人工确认现象。
另记一条已知观感瑕疵不入清单：保存中 <1s 字段短暂变淡。

## T3 重试/生成会向 CLI 发出 `"."` —— 已通过（三家，共四轮修正）

- 缺陷（两个机制，同一后果）：
  1. `newestUserText` 用**已发送用户消息条数**做游标，且在 `turn/start` 之前就推进。请求被 CLI 拒绝时消息已被"消费"，而 `providerRetryPolicy` 恰好对 `SERVER`/`TIMEOUT`/`TRANSPORT` 重试 2 次、且用**同一份历史**重放 → 重放时没有新消息可发。
  2. 历史里没有**新的**用户消息时（重试、重新生成、编辑后重发、压缩后变短），切出的文本为空 → `startTurn` 用 `text.length === 0 ? '.' : text` 兜成 `"."`，等于替用户问了一个他从没问过的问题。
- 改法（`src/adapter.ts`）：
  ```ts
  private pendingUserText(options, state): { text: string; commit: () => void } {
    const users = options.messages.filter(m => m.role === 'user')
    const fresh = users.slice(state.sentUserMessages).map(textOf).filter(t => t.length > 0)
    const last = users.length === 0 ? '' : textOf(users[users.length - 1])
    return {
      text: fresh.length > 0 ? fresh.join('\n\n') : last,   // 重试＝再问一次这个问题
      commit: () => { state.sentUserMessages = users.length }, // 由调用方在 turn/start 成功后提交
    }
  }
  ```
  - **提交时机后移**：`pending?.commit()` 放在 `await startTurn(...)` 之后，被拒绝的请求不再消费消息；
  - **空态回退到最后一条用户消息**，而不是 `"."`；`"."` 只保留给"整段历史里确实没有用户消息"这一种情况；
  - `commit` 用赋值而非取大：压缩后历史变短，保留旧的较大数字会让之后每一轮都被当成重复。
- 新增探针 `probe/scripts/f0-turn-input-check.mjs`（**假 app-server**，不碰真 CLI，56 ms）：
  ```
  PASS  first turn carries the transcript            -> "User: hello"
  PASS  a retry resends the question                 -> "hello"
  PASS  a retry never sends a lone dot               -> "hello"
  PASS  only the fresh message is sent               -> "second question"
  PASS  a rejected turn surfaces as a failure        -> threw
  PASS  the retry still has the message              -> "third question"
  PASS  a compacted history resends its last         -> "hello"
  PASS  a compacted history is never empty           -> "hello"
  PASS  every fresh message is sent                  -> "a\n\nb"
  PASS  no user message falls back to the placeholder-> "."
  PASS  a stateless turn carries the transcript      -> "User: hello\n\nUser: second question"
  PASS  reasoning effort still forwarded             -> "high"
  ALL PASS
  ```
- 探针自身带**lib 新鲜度守卫**：`src/adapter.ts` 比 `lib/adapter.js` 新就直接失败——探针驱动的是构建产物，否则会出现"源码改了、探针在读旧代码"的假通过（我第一轮就是这么被骗过一次）。
- 反向验证（把 `src/adapter.ts` 退回修改前 + 重建）：
  ```
  FAIL  the retry still has the message       -> "."
  FAIL  a compacted history resends its last  -> "."
  FAIL  a compacted history is never empty    -> "."
  ```
  正是用户报告的现象。还原 → **8/8 ALL PASS**（verify 新增第 6 步 `turn input check`）。
- 过程中我自己踩的两个坑（记录以免重犯）：① 假服务器最初用 `queueMicrotask` 发通知，而适配器要等第一次 `yield` 之后才订阅，通知发给了没人 → 挂到 idle 超时；改宏任务后正常，同时把探针的空闲窗口压到 2s，让错误在秒级暴露。② 首轮走的是 `flatten`（整段历史），不是"只发新消息"——这是既有设计，探针按现实断言并注明。

### T3 重构：从"重发同一问题"改为"没有新消息就重建线程"（Kimi 反对后的第二轮）
Kimi 指出第一版不闭合：`turn/start` 成功后才提交，但 turn **随后失败**（`turn/completed` 为 failed、空闲超时、传输错误）恰好属于可重试的 `SERVER/TIMEOUT/TRANSPORT`，`dsh-llm-retry` 会用**同一份持久历史**重跑——第一版这时"重发最后一条用户消息"，CLI 线程里就多出一个**会话日志里没有**的用户轮次，且已流出的半截回答会污染后续上下文。

改为**线程与历史一致性**规则：

| 情形 | 判定 | 动作 |
|---|---|---|
| 有新用户消息 | `fresh.length > 0` | 追加发送该消息 |
| 没有新消息（重试 / 重新生成 / 编辑后重发 / 压缩变短 / turn 失败后重试） | `fresh.length === 0` | **丢弃旧线程，用 `flatten` 的整段 transcript 开新线程** |
| 整段历史没有任何用户文本 | — | 抛 `INVALID_REQUEST`，绝不发 `"."` |

- 新增 `emptyTurn(options)`：区分"没有用户消息"与"有用户消息但全是非文本（图片/文件）"，后者明确说"本路由只发文本"；`startTurn` 里的 `text.length === 0 ? '.' : text` 兜底**整段删除**。
- **`catalog.project` 改为恒定 `inputModalities: ['text']`**（MiniMax 的 P0）：此前若 CLI 报告某模型支持图片，我们就跟着声明图片能力，但 `turn/start` 只发一个文本块——请求装配因此跳过"把图片替换成占位文本"这一步，图片被静默丢弃。声明 text-only 后装配会把图片换成 `textOnlyImageText(ref)` 的占位文本，模型至少知道有这么个附件。
- **`openThread` 的计数归零**（MiniMax 的 P1）：`existing?.sentUserMessages ?? 0` 这个分支在唯一调用点不可达（只在 `state === undefined` 时调用），但语义是错的——新线程没有历史。改为常量 `0` 并注明不变量。
- **提交改为查表**：重建会替换 map 表项，原先闭包捕获的旧对象会被写在一个已不在 map 里的对象上（我第一版就有这个 bug，探针把它暴露成"之后每轮都当成重试"）。
- 探针 `probe/scripts/f0-turn-input-check.mjs` 重写为**线程维度**（15 条）：
  ```
  PASS  first turn carries the transcript            -> {"threadId":"thread-1","text":"User: hello"}
  PASS  a retry rebuilds the thread                  -> {"threadId":"thread-2","text":"User: hello"}
  PASS  only the fresh message is sent               -> {"threadId":"thread-2","text":"second"}
  PASS  a rejected turn surfaces as a failure        -> threw
  PASS  the retry still has the message              -> {"threadId":"thread-2","text":"third"}
  PASS  a compacted history rebuilds the thread      -> {"threadId":"thread-3","text":"User: hello"}
  PASS  every fresh message is sent                  -> {"threadId":"thread-3","text":"a\n\nb"}
  PASS  a failed turn reports an error finish        -> error
  PASS  the retry after a failed turn rebuilds       -> {"threadId":"thread-4", transcript…}
  PASS  no thread receives the same turn twice       -> []
  PASS  no turn ever carries a lone dot              -> 0 dots
  PASS  no user message is refused                   -> INVALID_REQUEST
  PASS  an attachment-only message is refused        -> INVALID_REQUEST
  PASS  a stateless turn carries the transcript      -> "User: hello\n\nUser: second"
  PASS  reasoning effort still forwarded              -> "high"
  ```
- **两条负向验证**：① 整体退回修改前 → 3 个 `"."`、线程内重复；② 保留修复但把"重建"换回"重发最后一条" → `no thread receives the same turn twice` 报 `["c","c"]`，正是 Kimi 指出的重复轮次。还原 → **8/8 ALL PASS**。
- 已知偏离（记为待确认）：旧线程被丢弃而不是 `thread/revert`，它会留在 `~/.codex/sessions` 里；协议没有删除方法。真正干净的做法是用 `thread/revert` 撤掉失败 turn 后重发。

### T3 第三轮：两位评审同时指出的"首轮被拒"缺口 + 一个挂死
Kimi 与 GLM 各自独立复现同一个回归：**新线程的首轮（或重建后的首轮）被 `turn/start` 拒绝时**，计数没有推进，下一次调用看到 `fresh.length > 0` 就走追加路径，只发用户文本——历史里的 assistant 回答与 `User:` 前缀全部丢失，模型在缺上下文的情况下作答且不报错。GLM 的实测输出：`"what is 1+1?\n\nand 2+2?"`。

- 修法：`ThreadState` 新增 `awaitingFirstTurn`。`openThread` 置真，**turn 真正开始后**置假；为真期间一律发 `flatten` 的整段历史（线程还没接受过任何东西，谈不上"已发送"）。
- Kimi 的另一条：`state.lastTurnId`/`lastUsed` 仍写在**捕获的旧对象**上，重建后该对象已不在 map 里。已与计数一起改为**查表更新**。
- **顺手挖出一个挂死**：`error` 通知（非 `willRetry`）被记为 `failure` 后，等待循环里只有 `terminal !== undefined` 会跳出，而空闲超时的分支特意忽略 `failure`——于是"收到错误帧但没等到 `turn/completed`"会让请求**无限等待**。注释本来写着"会在循环后结束这一步"，但循环根本出不来。已加 `if (failure !== undefined) break`。这是我的探针覆盖 `error` 路径时挂住才发现的（`timeout` 退出码 124）。
- 探针扩到 **23 条**，新增：首轮被拒后重试带全历史、重建后被拒后重试带全历史、以及**三条失败路径分别验收**（`turn/completed failed` → SERVER、本地空闲超时 → TIMEOUT、`error` 通知 → TRANSPORT）都必须触发重建。verify 耗时从 57 ms 涨到 5.1 s（TIMEOUT 场景要等 5 s 的轮询窗口），可接受。
- **四条负向验证**：① 去掉 `awaitingFirstTurn` → `"what is 1+1?\n\nand 2+2?"`（正是 GLM 的复现）；② 去掉 `failure` 跳出 → 探针挂住、退出码 124；③ 去掉并发守卫 → 拒绝断言失败；④ 去掉旧线程删除 → 删除断言失败。
- 更正上一轮的一处错误结论：我说"协议没有删除线程的方法"是**错的**，`thread/delete` 存在（`probe/codex-schema/v2/ThreadDeleteParams.json`：`{threadId, savedSideChatIds?}`）。重建时已尽力调用并吞掉失败。
- 并发：新增 per-session in-flight 集合，同一会话第二个 `stream()` 直接 `INVALID_REQUEST`（不排队）——因为新设计下并发会让**两个**流都判定"无新消息"从而各自重建，一次重叠孤儿化两个线程。

### T3 第四轮：两处测试假阳性 + 一处删除顺序风险（Kimi 反对后的修正）
1. **三条失败路径的探针是假阳性**（Kimi）：原来只比较 `server.threads > before`，而失败尝试本身就会 `thread/start` 一次，所以"完全没重建"也会通过。改为**真的重试一次**并断言：① 新 `threadId` 与失败那次不同；② 载荷是整段 transcript；③ 失败线程里没有重复输入。
   ```
   PASS  failed turn (SERVER) surfaces              -> reported
   PASS  failed turn (SERVER) retry rebuilds        -> {"threadId":"thread-14","text":"User: one\n\nUser: two"}
   PASS  failed turn (SERVER) leaves no duplicate   -> ["User: one\n\nUser: two"]
   PASS  no activity (TIMEOUT) retry rebuilds       -> {"threadId":"thread-16", …}
   PASS  error notice (TRANSPORT) retry rebuilds    -> {"threadId":"thread-18", …}
   ```
2. **`thread/delete` 曾在新 turn 被接受前发出**（Kimi）：若随后 `turn/start` 失败，旧 rollout 已被删除——破坏"非破坏性重建"。改为**新线程开好、新 turn 接受、map 更新之后**才尽力删除。
   新增断言：`a rejected rebuild keeps the old rollout`（重建的 turn 被拒时旧 rollout 不得消失）与 `the next attempt rebuilds cleanly`。
   负向验证：把删除挪回 `turn/start` 之前 → `deleted` 里出现 `thread-8` 两次、断言失败。
3. **轮询窗口写死 5 s**（Kimi 指出这是生产语义问题，不是测试问题）：改为 `Math.min(5_000, this.idleTimeoutMs)`——短空闲预算必须能被及时察觉。顺带让探针的 TIMEOUT 场景从 5.1 s 降到 152 ms，**不需要**给生产加任何测试开关（也放弃了 MiniMax 提的"替换 globalThis.setTimeout"手法，因为生产改动本身就是正解）。
   新增断言：`no activity (TIMEOUT) respects its idle deadline`（`< 2000 ms`）。负向验证：写回 `5_000` → `5003 ms`、断言失败。
4. 探针现为 **30 条**，`turn input check` 用时 **57 ms → 239 ms**（此前 5.1 s 的版本已被这一轮的语义修正取代）。

### T3 收尾（第四轮后）
- Kimi 通过：「三条失败路径现在都真正执行了第二次调用……未再发现同类'断言在测、实际测不到'的问题。」
- GLM 通过；MiniMax 通过，并补了一条守卫建议：**连续失败的重建次数上界**。已实现：
  ```
  PASS  each failed attempt rebuilds exactly once -> +3 threads, +3 deletes
  PASS  the recovery rebuilds exactly once        -> +4 threads, +4 deletes
  ```
  负向验证：让一次重试重建两次 → `a retry rebuilds the thread` 等四条断言立即失败（线程号偏移）。
- GLM 补的两条文档限制已写入 `docs/DETAIL.md`：① 「复用会话摊薄开销」只在线程存活期间成立——空闲超过 `idleRecycleMinutes`（默认 10）或同时打开的会话超过 `maxThreads`（默认 8）后，下一条消息会新建线程并重发历史；② 本路由只声明文本能力，图片/文件以**占位文字**到达模型，只有附件没有文字的消息会被拒绝。
- Kimi 指出的过期注释已同步：`turnText` 的头注释仍写着"重发最后一条 / `.` 兜底"，已改为三种情形（未接受过 turn → 整段 transcript；落后于会话 → 追加新消息；与会话不一致 → 调用方重建）。
- 探针终态 **32 条**，`turn input check` **248 ms**；verify **8/8 ALL PASS**。
- **元教训（MiniMax）**：可疑的长测试时长常常是**生产 bug**，不是测试问题。本轮 `turn input check` 从 5.1 s 降到 152 ms，靠的是修好 `Math.min(5_000, idleTimeoutMs)` 这条真实语义，而不是给测试加开关。同类第二次（第一次是 `spanTexts` 读到另一棵树）。
- 转为待办（P1 资源/配额，按 Kimi 的定级）：生成器被提前丢弃时（`terminal === undefined && currentTurn !== ''`）尽力发 `turn/interrupt`；验收点：`return()` 后只发一次、带当前 `turnId`、已有 terminal 时不发、会话锁仍释放。

## T1 `codexBin` / `modelCacheTtlMinutes` 真正生效 —— 已通过（三家）

- 缺陷：两者是 volatile 设置（保存后插件不重挂），却在激活期被捕获成常量——`const bin = config.codexBin.get()`、`cacheTtlMs`。面板只能挂个"重新加载插件后生效"的提示来遮住它（P1-7 加的那条），本质是**功能缺失**。
- 改法：
  1. **`catalog.ts`**：`ttlMs` 由数值改为取值函数；新增 `refreshIfStale()` 与私有 `fresh`，让 TTL 在下次判定时生效，而不必重建目录对象（适配器已持有它的引用，重建会断链）。
  2. **`index.ts`**：`configuredBin()` 每次现读；`ensureServer` 每次用当前 bin 并记下 `runningBin`；`settings/document-updated` 里若 `runningBin !== configuredBin()` → 记警告、停掉旧子进程、清空 `server`/`runningBin`，下一次请求用新 bin 重启。定时器改为固定 15 s 节拍的 `ensureServer().then(() => catalog.refreshIfStale())`。
  3. **`adapter.ts`**：`RouteRuntime` 新增 `ensureServer`，`stream()` 改为 `await this.runtime.ensureServer()`——**这同时补上一个既有缺口**：此前激活后没有任何路径能重启死掉/被停掉的子进程，请求只会得到"app-server is not running"直到重载插件。
  4. **`appserver.ts`**：子进程加 `error` 监听并与 `initialize` 竞速。原先没有监听——**错误的 `codexBin` 会以未捕获 `error` 事件把整个 DSH 进程掀掉**（探针就是这么崩的）。
  5. **`client.js`**：两个字段的"重新加载插件后生效"提示与 `needsReload` 词条一并删除（两种语言各一处）。
  6. **`docs/DETAIL.md`**：改为"每个字段保存即生效"，并写明换 bin 会停掉子进程、下一次请求用新 bin 重启（线程随之重建）。
- 断言（新探针 `probe/scripts/g0-settings-live-check.mjs`，接真实 `apply` + 真实子进程，约 0.5 s）：
  ```
  PASS  a fresh snapshot is not refreshed again        -> 1 model/list call(s)
  PASS  a lowered TTL applies with no reload           -> 2 model/list call(s)
  PASS  the snapshot survived the refresh              -> 1 entries
  PASS  the catalog TTL is read from the setting       -> getter present
  PASS  the child starts during activation             -> ready
  PASS  one adapter is registered per route            -> 1
  PASS  the plugin watches its settings document       -> function
  PASS  a changed binary is noticed on save            -> warn: … "/nonexistent/codex-for-probe"; restarting the app-server
  PASS  the next request uses the new binary           -> spawn /nonexistent/codex-for-probe ENOENT
  ```
  客户端侧断言翻转为**不得再声称需要重载**（渲染树 0 条，源码 0 处）。
- 反向验证（五条）：① TTL 接线退回常量 → `captured constant`；② 设置变化不检查 bin → `no warning` + 请求复用旧子进程；③ 去掉子进程 `error` 监听 → 进程被未捕获事件掀掉；④ 客户端注回 `needsReload` → 渲染断言失败；⑤ 目录 TTL 退回固定值 → 探针的"lowered TTL"断言失败。
- 已知未覆盖（如实记录）：`g0` 的 A 段验证的是**目录对象**遵守动态 TTL，B 段验证 bin 热切换；"`apply` 把 `modelCacheTtlMinutes` 传给目录"这一行用**构建产物文本断言**兜（`modelCacheTtlMinutes.get()` 必须出现），不是行为断言——因为 `apply` 内部的目录实例不可从外部观察。
- 顺带记录一条技术债（既有，非本轮）：`probe/scripts/b1-smoke-turn.mjs` 仍用重构前的 `CodexChatAdapter` 构造签名，仅被 `docs/archive/M0-PROGRESS.md` 引用，未接任何 npm 脚本；`npm run smoke`(b0) 正常。
- verify：**9/9 ALL PASS**（新增第 7 步 `settings live check`）。

### T1 收尾：错误分类与可归因（MiniMax 三条）
1. **换 bin 不停手 —— 认可，理由比"可见"更硬**：MiniMax 指出"有回合在飞则延迟重启"会让设置看起来保存了、旧进程继续服务，面板就必须重新长出一条「当前回合结束后生效」的提示——**正是刚删掉的 `needsReload` 换皮复活**。
2. **失败要可归因**：换 bin 时正在跑的回合原本只拿到一条光秃秃的 `TRANSPORT`，看不出因果。已加 `RouteRuntime.serverStopNotice`：换 bin 时记下 `the codex binary changed to "<bin>", so this turn was cancelled`，适配器在"有错误帧、无终态帧"的路径上把它附在错误信息里；下一次成功启动时清除。
3. **spawn 失败要分类**（`appserver.ts`）：`ENOENT` / `EACCES` → `INVALID_CONFIG`（**不在** `retryableCodes` 里，否则一个拼错的路径会白发 5 次 spawn）；其余（`EMFILE`/`ENOMEM`…）→ `TRANSPORT`。文案改为 `codex-cli: cannot start "<bin>": ENOENT`——用户看到的是他在面板里填的值，而不是 Node 的栈。
   ```
   PASS  the next request uses the new binary -> INVALID_CONFIG: codex-cli: cannot start "/nonexistent/codex-for-probe": ENOENT
   ```
   负向验证：退回抛原始 `error` → `ENOENT: spawn /nonexistent/codex-for-probe ENOENT`（未分类、未包装）、断言失败。
4. MiniMax 关于分层的判断已记录为有意取舍：`RouteRuntime` 里"纯配置 getter"与"有副作用的 `ensureServer`"混在一起，单开一个注入对象仪式成本大于收益。
- verify **9/9 ALL PASS**。

### T1 第六轮：两位评审指出的生命周期缺口（GLM 实测 + Kimi 复核）
1. **死掉的子进程会被永久复用**（GLM 实测）：`ensureServer` 只要 `server` 有值就直接返回，不检查存活；子进程退出时只关了 transport，没人清 `server`。结果：崩溃后每一个回合都失败到重载插件为止，心跳也救不回来。
   修法：`CodexAppServer` 新增 `running` 访问器（`alive && !disposed && child`），`ensureServer` 发现 `!server.running` 就丢弃并重启。
   验证：`a killed child stops reporting running` + `a dead child is replaced, not reused`（构建产物断言）；负向：去掉守卫 → `guard missing`。
2. **换 bin / 子进程崩溃时，跑着的回合要等满 180 秒**（GLM 实测）：`stop()` 直接 `handlers.clear()`，在场回合收不到任何通知，只能走到空闲超时。
   修法：`stop()` 与 `exit` 前向订阅者发 `transport/closed`（带原因），适配器把它当成失败帧立即结束回合。
   验证：`a stopped child ends the turn at once`（`< 1000 ms`，否则 180 s）+ `subscribers are told the child closed`。
3. **`stop()` 自己也会挂住**（我在加第 1 条时踩到）：`child.exitCode !== null` 对**被信号杀死**的子进程仍为 `null`，于是 `stop()` 等一个已经过去的 `exit` 事件——永久等待。已补 `child.signalCode !== null`。负向验证：去掉 → g0 以退出码 13 挂住。
4. **启动期间换 bin 的竞态**（Kimi）：`ensureServer` 启动完成后没有复核，会把旧 bin 的实例当成新的。已加：启动成功后若 `configuredBin() !== bin` 就立即 `retire`。
5. **目录结果跨代覆盖**（Kimi）：旧子进程的 `refresh` 可能晚于新子进程返回并覆盖快照。已在赋值前比对 `this.server() !== current` 直接丢弃。
6. **契约统一**（Kimi vs MiniMax 的不同意见）：
   - MiniMax 主张 `serverStopNotice` **必填**（否则构造方可以静默不带这个修复）；
   - Kimi 指出必填会让未更新的 runtime fixture 从 `LlmError(TIMEOUT)` 变成 `TypeError`。
   - 最终：**类型上可选 + 调用处 `?.()`**，并由 `g0` 断言**生产确实接了这个成员**（`production passes the stop notice`），另加回归 `a runtime without a notice still times out cleanly`。两条断言合起来同时满足两人的担心。
7. 死代码清理（Kimi）：`needsReload` 移除后，`client.js` 的 `fieldNote` 样式与 `Text`/`Num` 的 `note` 入参已无消费点，一并删除。
8. 反事实注释（Kimi）：`index.ts` 原称"激活期捕获的值都会过期"，实际只有 `routes` 真的需要重载；其余都是 `Volatile#get()` 现读。已改写。

verify **9/9 ALL PASS**；`g0` **14 条**、`f0` **33 条**全 PASS。

### T1 第七轮：Kimi 复核的三条（两条是实现错误，不是测试缺口）
1. **代际守卫写错了**：我把 `const current = this.server()` 放在**等待之后**，比较 `this.server() !== current` 永远相等——旧子进程的迟到结果照样提交。改为在请求起点捕获 `origin`，提交前比对；并处理"等旧 `inflight` 结束后服务已换"的情况：重新拉取，而不是把旧快照留到下一个 15 s 节拍。
   新增断言（构造成"慢旧/快新"两个假服务）：
   ```
   PASS  a late answer from the old child is discarded -> []
   PASS  the new child fills the catalog               -> ["new-model"]
   ```
   负向：把守卫写成 `this.server() !== this.server()`（即 Kimi 指出的错法）→ 旧数据 `["old-model"]` 泄漏、断言失败。
2. **启动期间换 bin 仍会多一次无意义失败**：`retire` 之后 `ensureServer` 因 `server === undefined` 抛 `app-server failed to start`，本次调用白费。改为**两次尝试**（`for attempt < 2`）：清理后在同一次调用里用新的 `configuredBin()` 重来。
   新增断言（在真实 `apply` 的启动窗口内切换 bin）：
   ```
   PASS  a binary swapped mid-start is retried on the new one -> restarted true, landed true
   ```
   负向：退回单次尝试 → `landed false`。
3. **A2 改为行为断言**（采纳 Kimi 的写法，未改生产接口）：在 `apply` 前包装 `ModelCatalog.prototype.refresh` 捕获实例，之后读它自己的 `ttlMs()`：
   ```
   PASS  the catalog TTL is read from the setting -> 3600000 then 420000
   ```
   负向：接线退回常量 → 两次都是常量、断言失败。
4. **无属主注释**：`client.js` 里 `/** Applies under a field that only takes effect after the plugin reloads. */` 已删。
5. 文档按 GLM 的措辞写明"换 bin 时正在进行的回合会失败，DSH 重试后在新二进制上继续"。

`g0` 现为 **17 条**、`f0` **33 条**；verify **9/9 ALL PASS**。T1 反向验证累计 **12 条**。

### T1 第八轮：卸载与启动的竞态（Kimi）+ stdin 写错误（GLM 建议）
1. **启动中卸载会漏掉子进程**（Kimi）：清理只看 `server`，若启动还没完成，`server` 仍是 `undefined`，清理跳过；随后启动成功又写入 `server`，留下无人管理的子进程。
   修法：`disposed` 标记——卸载时置位；启动前、每次 attempt 前、`instance.start()` 成功后三处检查。已卸载则 `await instance.stop()` 并**不写入** `server`/`runningBin`，也不刷新目录。
   **验收用进程表**（插件内部看不出来）：探针写一个 `sleep 0.6; exec codex "$@"` 的慢二进制，卸载发生在它 sleep 期间。**这条断言后来被我撤回**——见下方"撤回与更正"。
   ```
   PASS  unloading mid-start leaves no child behind -> 0 child process(es), stoppedByStart true
   ```
   负向：去掉启动后的清理 → `1 child process(es), stoppedByStart false`（真泄漏）。这条测试因慢二进制而**确定性**，不依赖机器速度。
2. **`running` 增加退出码判断**（Kimi 的可选加固）：`child.exitCode === null && child.signalCode === null`，覆盖 `alive = true` 与 `initialize` 返回之间的极窄退出窗口。
3. **`child.stdin` 的错误监听**（GLM）：向已死子进程写入会抛 `EPIPE`，底层传输只监听了输出流错误，宿主会被掀掉。已加：收到 stdin 错误 → `alive = false` + 关闭通告 + 关闭传输。
   ```
   PASS  a request to a dead child rejects -> JSON-RPC input closed
   ```
   **如实记录**：这条断言证明"死子进程上的请求会失败而不是崩溃"，但**不能证明 EPIPE 监听本身**——GLM 观察到的 EPIPE 是竞态，我九次尝试都未复现，去掉监听断言仍通过。监听保留为防御，测试覆盖的是它的下游行为。
4. 文档补三条用户可见限制（GLM）：一个会话同时只有一个回合；`~/.codex/sessions` 的记录不会被 DSH 会话清理、会持续累积；不带会话标识的辅助调用每次新开线程并支付固定开销。

`g0` **19 条**、`f0` **33 条**；verify **9/9 ALL PASS**（`settings live check` 因慢二进制升到约 3.8 s）。T1 反向验证累计 **14 条**。

### T1 第九轮：EPIPE 守卫从"防御代码"变成"被覆盖的路径"（Kimi 给了手法）
上一轮我把 stdin 守卫标注为"有代码、无有效断言"。Kimi 指出关键在于**不要 kill 后立即写**，而要构造确定性的 stdin 错误环境。最终写法：起一个干净的 `CodexAppServer`，订阅关闭通告，然后 `child.stdin.destroy(new Error('simulated EPIPE'))`：
```
PASS  a stdin error is caught, not fatal -> 1 closure(s)
```
负向：移除监听 → 探针**直接崩溃**（`throw er; // Unhandled 'error' event: simulated EPIPE from the probe`）。也就是说这条守卫现在是真被覆盖的路径，不再是"读了代码相信它"。
（途中试过两种不成立的写法：kill 后再写小载荷——内核缓冲不掉；在已关闭的子进程上 `destroy`——transport 关闭时 stdin 已被销毁，不再发 `error`。）

`g0` **20 条**；verify **9/9 ALL PASS**。T1 反向验证累计 **15 条**。

### T1 第十轮（收尾）：飞行中的 RPC 遇到子进程消失（MiniMax）
`disposed`/`running` 守卫覆盖的是 spawn 路径与 transport；适配器还有两个 await（`thread/start`、`turn/start`）在子进程消失后才返回，之后仍会写 `this.threads`、并对已死的 transport 发 `thread/delete`。
- 新增 `CodexAppServer.running` 复检：`openThread` 与 `startTurn` 各自在**响应返回后**调用 `ensureAlive(server)`，不是存活就抛 `TRANSPORT`（带 `serverStopNotice` 的因果说明）；重建路径的 `thread/delete` 也加了 `server.running` 前置条件。
- 断言（f0，假服务器 + 120 ms 的 `thread/start` 延迟 + 中途把 `running` 置假）：
  ```
  PASS  a reply after the child went away is refused -> TRANSPORT
  PASS  no thread is recorded when the child vanished -> 0 entr(ies)
  ```
  负向：去掉 `openThread` 里的复检 → `1 entr(ies)`（线程被记进表）。
- 过程记录：第一次写的断言只查错误码，负向无法区分"被 `openThread` 挡住"还是"被 `startTurn` 挡住"——两条路径都会给出同一个 `TRANSPORT`。改为直接查**线程表是否为空**才有区分力。这类"两个守卫都报同一个错、断言分不清是谁拦住的"是可测性陷阱，值得记一笔。

verify **9/9 ALL PASS**；`f0` **45 条**、`g0` **20 条**。T1 反向验证累计 **16 条**。

## T2 会话中途换模型 / 工作目录不生效 —— 已通过（MiniMax、GLM；Kimi 待复判 cwd 部分）

- 缺陷：`startTurn` 只带 `effort` 不带 `model`，而模型只在 `openThread`（建线程）时指定。用户在同一路由把会话从 A 切到 B，回答仍来自 A，界面没有任何提示。
- 依据：协议本身支持——`probe/codex-schema/v2/TurnStartParams.json` 的 `model`：*"Override the model for this turn and subsequent turns."*
- 改法（一行）：`turn/start` 每次带上 `model: options.model`。**不采用"只在变化时才发"**：该覆盖是**粘性**的（协议原文"this turn and subsequent turns"），漏判一次就会让线程永久停在错模型上；无条件发送则切换与切回都自然成立。
- 断言（`f0`，载荷级，不看错误码）：
  ```
  PASS  an unchanged model is still sent          -> {"model":"gpt-6.3-astra", …}
  PASS  a new thread is opened with the model     -> 31 次 thread/start 全部带模型
  PASS  a mid-conversation model switch takes effect -> ["model-a","model-b","model-a"]
  PASS  the switch happens on the same thread     -> 同一 threadId ×3
  ```
- 反向验证：① 改成"只在变化时发"（`options.model === this.profile.provider` 那种写法）→ `an unchanged model is still sent` 失败 + 切换用例 `[null,null,null]`；② 去掉 `openThread` 的 `model`（模拟"为了统一只在 turn/start 传"的重构）→ `a new thread is opened with the model` 失败。
- `docs/DETAIL.md`：补一句"中途换模型对下一条回答生效，切回同样立即生效"。
- 相关但**不由本适配器负责**的一条（记录，供后续判断）：推理档位是**逐模型**的（`catalog.resolve` 会把 `efforts` 交给 DSH），所以切到一个不列出当前档位的模型时，DSH 的 `resolveCallWithInfo` 会抛 `UNSUPPORTED_REASONING_EFFORT`——**报错而不是静默发送**，符合"不能静默"的要求。
- verify **9/9 ALL PASS**；`f0` **48 条**。

### T2 扩展：`cwd` 是同类粘性缺陷（Kimi 命中）
`probe/codex-schema/v2/TurnStartParams.json` 的 `cwd` 与 `model` 写法完全一致：*"Override the working directory for this turn and subsequent turns."* 而 `startTurn` 只带了 `model`（本轮刚加）与 `effort`——`runtime.cwd()` 因此只影响**新建**线程，已有线程沿用旧目录，与面板"保存即生效"的承诺不符。

- 改法：`turn/start` 同时带 `cwd: this.runtime.cwd()`。
- 断言（同线程 A→B→A）：
  ```
  PASS  a mid-conversation cwd change takes effect -> ["/tmp","/tmp/other","/tmp"]
  ```
  负向：只去掉 `turn/start` 的 `cwd`（注意 `openThread` 也有一处，第一次注入误删了建线程那处，断言仍绿——第二次精确定位后 → `[null,null,null]` 失败）。
- `serviceTier` **不做**同样处理，两家一致：它来自激活期的 `RouteProfile`（`routes` 明确需要重载，面板不提供编辑），同一运行实例内不会变；若将来开放 live tier，再按同样方式逐回合覆盖。
- 协议敏感点记录：当前依赖 `turn/start.model` / `turn/start.cwd` 的"本回合及后续回合"覆盖语义。若 CLI 将来限制切模次数或加校验，应改为按线程记录 `lastSentModel`/`lastSentCwd` 并只在变化时发送，**而不是**简单改成"仅变化时发送"（那会让一次漏判永久停住）。
- 文档补两处：中途换模型对下一条回答生效；线程里的档位会延续到后续回合，切到不列出该档位的模型时由 DSH 抛 `UNSUPPORTED_REASONING_EFFORT`（报错而非静默丢弃）。
- `f0` **50 条**；verify **9/9 ALL PASS**；本轮反向验证 3 条（模型只在变化时发 / 建线程不带 model / 回合不带 cwd）。

## P3-1 被丢弃的回合继续消耗配额 + RPC 无上限等待 —— 已通过（MiniMax、GLM；Kimi 复判中）

- 缺陷：消费者放弃迭代（DSH 的 `iterator.return()`）时，适配器的 `finally` 只退订通知，**不发 `turn/interrupt`**——那个回合会在 CLI 里跑到结束，产出没人阅读、也没人付费感知的输出；同时在线程里留下 DSH 日志里没有的 assistant 轮次（T3 的"不匹配就重建"会纠正，但在此之前模型持有 DSH 不知道的上下文）。
- 改法：
  1. 抽出 `interrupt()`，带 `interrupted` 标记，**同一回合只发一次**（中止路径与清理路径都会看到它）；
  2. `finally` 里 `terminal === undefined` 时调用——消费者走了而回合没结束；
  3. **把 `yield { block-start }` 移进 `try`**：它原在 `try` 之外，消费者在"第一帧就放弃"时 `finally` 根本不会执行（`yield*` 委托下的 `return()` 停在那个 yield 上）。这是我第一版实现不生效的真正原因——探针当时只记录到 `thread/start`、`turn/start`，没有 `turn/interrupt`。
- 断言（f0，假服务器记录 `turn/interrupt`）：
  ```
  PASS  an abandoned turn is interrupted once        -> [{"threadId":"thread-34","turnId":"turn-41"}]
  PASS  no second interrupt for one abandon          -> 1
  PASS  a finished turn is not interrupted           -> 0
  PASS  an abort interrupts exactly once             -> 1
  ```
  末条要注意顺序：必须先 `await` 第一帧让回合真正打开，再 `abort()`——先 abort 再 next 会停在 `startTurn` 之前的 await 上，看起来"没发中断"其实是还没开始。
- 反向验证：① 去掉 `finally` 里的调用 → 放弃的回合 `[]`；② 把 `block-start` 移回 `try` 之外 → 同样是 `[]`（最早放弃点漏掉）。
- 记录（MiniMax 的优先级判断）：他认为**刷新写回覆盖**（用户勾选被静默重置、不可复现）比本条更该先做；我同意他的排序理由，但本条已在进行中且修复面很小（一处抽取 + 一行移动），故先收口，紧接着做写回。
- `f0` **52 条**；verify **9/9 ALL PASS**（`turn input check` 因中止场景的等待升到约 2.8 s）。

### P3-1 追加：每个 await 都必须有界（MiniMax 点出，实测成立）
MiniMax 指出这条的唯一失效形态：若 `thread/start` / `turn/start` 的 await 没有超时，`return()` 会排在它后面**永不结算**，`finally` 不执行、中断不发。
- 核实：`@deepseek-ai/dsh-sdk-protocol` 的 `request` **没有任何超时**——只在响应、abort 或管道断开时结算。所以"子进程收下请求却不回答"会让回合与它的清理一起挂住，并且**会话锁一直占着**。
- 改法（`adapter.ts`）：`withDeadline(pending, method)` 用 `Promise.race` 给两个控制调用加界，上界 = `Math.min(idleTimeoutMs, 30_000)`；超时抛 `LlmError(..., 'TIMEOUT')`。请求本身不取消（transport 之后自己结算，结果被忽略）。
- **一条弯路（值得记）**：我先用 `AbortSignal.timeout` + `withDeadline(signal)` 把 deadline 传进 transport。在独立脚本里能正常 252 ms 触发，但在探针里**同样的代码不再触发**（`signal` 确实传到了、`aborted` 始终 false），排查成本很高。`Promise.race` 版本不依赖 transport 是否尊重 signal，行为确定且更简单——**选它**。
- 断言（新探针 `h0-rpc-deadline-check.mjs`，接 verify 第 7 步）：
  ```
  PASS  an unanswered turn/start does not park the turn -> 252 ms, codex-cli: turn/start did not answer within 250ms
  PASS  the session is usable after the deadline        -> ["block-start","text-delta","block-end","finish"]
  ```
  负向：去掉 `turn/start` 的 `withDeadline` → 探针挂住（退出码 13）。
- 记录两条评审给的后续（未做）：① GLM 建议清理时**等待中断完成**（≤1 s）再释放会话锁，避免"新回合的 `turn/start` 先于中断被处理"的极端顺序；② MiniMax 指出被中断的回合仍留在 CLI 历史里（`thread/revert` 的存在即证据），干净修法是 revert 或重建，与 T3 同源。
- `f0` **52 条**、`h0` **2 条**、`g0` **20 条**；verify **10/10 ALL PASS**。

### P3-1 收尾：两个上界分开取 + 超时要中断并弃线程（MiniMax、GLM）
- **上界分开**（MiniMax 的实测）：`turn/start` 正常 6 ms → `min(idleTimeoutMs, 10s)`；`thread/start` 冷启动实测 5.2–31 s（GLM 认为那段长等待发生在 `initialize`，不进这条时限）→ `min(idleTimeoutMs, 60s)`，比观测到的最坏值留出余量，避免在健康冷启动上误杀。
- **超时要中断**（MiniMax 的反驳成立）：我原以为"超时说明子进程不健康，`running` 会在下次请求换掉它"——**只对崩溃成立**。挂住的子进程 `running` 仍为真，于是被复用，僵尸回合继续烧配额。已加：`turn/start` 超时后 fire-and-forget 发 `turn/interrupt`（CLI 不校验 turnId，只中断该线程的活动回合；实测无回合时返回 `no active turn to interrupt`）。
- **超时要弃线程**（GLM 补充）：迟到的 `turn/start` 可能被 CLI 接受，下一次请求会被并进那个孤儿回合。已加 `this.threads.delete(sessionId)`，让下一次请求重建线程。
- 断言（`h0`，现 4 条）：
  ```
  PASS  an unanswered turn/start does not park the turn -> 253 ms
  PASS  the session is usable after the deadline        -> ["block-start","text-delta","block-end","finish"]
  PASS  a timed-out turn forgets its thread             -> 2 thread/start call(s)
  PASS  a timed-out turn is interrupted                 -> [{"threadId":"thread-1","turnId":""}]
  ```
  负向：不丢线程 → `1 thread/start call(s)`；不中断 → `[]`。
- 待办（两家一致）：清理时等待中断完成（≤1 s）收益有限，不做。
- verify **10/10 ALL PASS**。

### P3-1 第十二轮：进程级统一上限 + 超时停子进程（Kimi 的复判）
Kimi 指出两点：① `Promise.race` 只结束了**调用方**的等待，CLI 侧的迟到回合仍在跑——简化且可靠的做法是超时后 `await server.stop()`，借助既有的 `running`/`ensureServer` 重建；② 更大的缺口是 `CodexAppServer.start()` 的 `initialize` 同样无界，且 `starting` 被所有调用方共享——实测有 10.9/24.2/31.0 s 的样本。
- **统一上限**：`CodexAppServer.request` 增加 `timeoutMs = 60_000` 的兜底（`Promise.race`），`initialize`、`model/list`、`thread/delete` 等**所有**请求一次性纳入同一条策略——再不会新增无界等待点。
- **超时停子进程**（替换原来的"fire-and-forget 中断"）：`turn/start` 超时 → 丢弃该会话线程状态 + `void server.stop()`。理由：中断可能先于迟到回合被接受而落空；停进程则同时终结迟到回合与残留线程，`ensureServer` 在下次请求重建。`h0` 断言据此改为 `a timed-out control call stops the child -> 1 stop(s)`。
- **断言缺口已补**（Kimi 给出的做法，不改生产接口）：用 `PassThrough` 直接装配私有 transport，`Object.assign(server, { transport })` 后调 `request('initialize', {}, undefined, 60)`：
  ```
  PASS  every request is bounded and named        -> 63 ms, TIMEOUT
  PASS  a request timeout leaves no live instance -> running false
  ```
  负向：去掉 `request` 的 race → 探针挂住（退出码 13）。
- **`initialize` 失败即停**（Kimi 指出）：握手超时后若迟到成功，旧实例会"复活"，而 `ensureServer` 已另起一个 → 双实例。现在 `start()` 捕获后先 `await this.stop()` 再抛出。
- **一处自伤**：`expire` 最初用 `timer.unref()`，结果 h0 里它是唯一存活的 handle → 进程提前退出、deadline 永不触发（"unsettled top-level await"）。改为**可取消**（`{ promise, cancel }`，race 结算后 `clearTimeout`）。
- verify **10/10 ALL PASS**；`f0` 52 / `h0` 4 / `g0` 20。

### 撤回与更正：A6（卸载中启动的泄漏）**没有可区分力的测试**
我一度报告"用进程表证明卸载中启动不泄漏"，并写下负向验证（去掉清理 → 1 个残留子进程）。后续改动（RPC deadline、`start()` 失败即停）改变了时序，**这条负向不再成立**：即使把两处 `disposed` 检查全部去掉，进程表仍为 0——说明在这个时序里子进程根本没被 spawn，断言测的是"没发生"，不是"防住了"。
- 处理：**删除 A6 断言**，并在记录里明确——`disposed` 的三处检查（启动前 / 每次 attempt 前 / `start()` 成功后）**只有代码保证，没有测试覆盖**。
- 教训（与前面几条同族）：负向验证一次成立**不代表永久成立**；时序一变，断言可能从"证明防住了"退化成"证明没发生"。**凡依赖时序的断言，都要在每次相关改动后重跑负向**，否则它会安静地变成形式主义。
- 若要真正覆盖，需要一个可注入的"慢启动子进程"接缝（例如 `CodexAppServer` 接受自定义 `spawn`），我按本轮标准不为此改生产接口。

## P3-2 刷新写回静默覆盖用户勾选 —— **已通过（MiniMax、GLM-Flash、DSV4.1 三家）**

- 缺陷（MiniMax 在 R2 提出，我上一轮排在其后）：刷新会先把 `models` 置空以解除限制，重读目录后再把**开始时的选择**写回。窗口内若有别的写入方改了选择（另一个标签页、Models 页、脚本），写回会把它**静默覆盖**，且不可复现——用户只会看到自己的勾选"莫名其妙被重置"。
- 关键坑（MiniMax 指出，我核实成立）：**不能用 `valuesRef.current.models` 作为写回源**——它在窗口内正是我们写进去的 `[]`，用它写回等于把"解除限制"持久化，比原缺陷更糟。
- 改法（`client.js`）：
  1. **抬起带 revision 围栏**：`settings.mutate(ns, [models: [], refreshToken], snapshot.revision)` —— 用**不重试**的原始调用。文档在我们看它之后被动过（`settings/conflict`）就**不刷新**，如实报告"刷新期间有其他改动"，而不是清掉别人的选择再重试。
  2. **写回带 revision 围栏**：记录抬起成功返回的 `revision`；写回前 `describe()`，若当前 revision 已不是它 → **不写**，按冲突上报。
  3. `syncReport(restored, observed, changed, conflict)` 增加**冲突结局**：冲突既不是"已同步"也不是"恢复失败"，硬套任一种都是撒谎。
- 新文案（中/英各一条）：`syncConflict` ——「刷新期间有其他改动，未覆盖它们的模型选择」/「Another change landed during the refresh; its model selection was left alone」。
- 断言（`d0` 客户端冒烟，新增两条场景 + 一条"是否写回"断言）：
  ```
  PASS  a document that moved before the lift is not cleared   (reads 0, 无 models 写回)
  PASS  another writer during the refresh keeps its selection  (syncConflict, 无 models 写回)
  ```
  冲突场景的桩只让**第一次** mutate 冲突——这样"带围栏的抬起（停）"与"会重试的抬起（继续并清空）"才可区分。
- 反向验证：① 去掉写回围栏 → `another writer …` 失败（写回发生了）；② 抬起改回会重试的 `mutate()` → `a document that moved before the lift` 失败（它继续清空并读取目录）。
- 未做（记录）：用户**手动保存**路径的冲突由既有的 `mutate()` 重试处理（保存是用户意图，重试是对的）；本条的围栏只针对"刷新这种自动写入"。
- verify **10/10 ALL PASS**。

### P3-2 第二轮：冲突有两种，文案也必须有两种（MiniMax、GLM 各指出一半）
两位评审都指出我第一版的同一个错误：**冲突时一律不写**，于是 `models` 停在空数组——用户的模型限制被**永久解除**，而提示却写着"未覆盖它们的模型选择"（被保留的根本不是任何人的选择，是我们自己抬起的状态）。
- 判定改为**同时看 revision 与当前 `models` 的值**：
  | revision | 当前 `models` | 含义 | 动作 | 文案 |
  |---|---|---|---|---|
  | 未变 | — | 没有别人动过 | 写回原选择 | `synced`/`syncUnchanged` |
  | 变了 | 非空 | 别人设了新的选择 | **不写** | `syncKeptTheirs` |
  | 变了 | 仍是空 | 只有我们的抬起生效 | **必须写回** | `syncRestoredAfterChange` |
- 抬起阶段自己的冲突另有一条文案 `syncNotRefreshed`（"刷新未执行：设置有其他改动，请重新读取后再试"），与"刷新执行了但有冲突"分开——否则又是同一句文案描述两种不同结果。
- 断言从"消息"扩展到"**是否真的写了 `models` 回**"（数提交的 ops），因为消息可能对而文档是错的。
- 三条新场景 + 四条反向验证：
  ```
  PASS  a document that moved before the lift is not cleared   (reads 0，无写回)
  PASS  another writer during the refresh keeps its selection  (syncKeptTheirs，无写回)
  PASS  a lifted restriction is put back even after a conflict (syncRestoredAfterChange，有写回)
  ```
  负向：去掉写回围栏 / 抬起改回会重试的 `mutate()` / `if (!moved)`（冲突一律不写）/ `if (true)`（一律写）——四条各自打在不同断言上。
- 评审阵容变更（用户要求）：Kimi、GLM 不再参与；此后由 **MiniMax-M4** 与新的 **GLM-5.3-Flash Max** 两位评审。
- verify **10/10 ALL PASS**。

### P3-2 第三轮：`models` 被 unset 不等于"我们的抬起"（MiniMax 抓到的漏洞）
- 我的判据 `liveModels.length > 0` 把**被 unset 的 `models`**（`undefined`，语义上等于"全部启用"的合法选择）当成了自己的抬起 → 会把旧限制写回去，覆盖别人的 unset。MiniMax 同时给了更准的判据：**用 `refreshToken` 当抬起指纹**（它是我们那次写入里唯一别人不碰的键）。
- 最终判定表：
  | revision | `models` | `refreshToken` | 结论 | 动作 | 文案 |
  |---|---|---|---|---|---|
  | 未变 | — | — | 没人动过 | 写回 | `synced`/`syncUnchanged` |
  | 变了 | 空数组 | 仍是我们的 | 只有我们的抬起 | **写回** | `syncRestoredAfterChange` |
  | 变了 | 非空 | — | 别人的选择 | 不写 | `syncKeptTheirs` |
  | 变了 | 被 unset | — | 别人的选择（"全部启用"） | 不写 | `syncKeptTheirs` |
  | 变了 | 空数组 | 已不是我们的 | 无法证明是谁的 | 不写 | `syncKeptTheirs` |
- 断言增至 **11 条场景**，新增两条正是上表的最后两行：
  ```
  PASS  a writer that unsets models keeps that choice            (unset ⇒ kept，不写)
  PASS  an empty selection written by someone else stands        (token 他人 ⇒ kept，不写)
  ```
- 反向验证：把 unset 也算作我们的抬起 → 场景 9 失败；去掉 token 比较 → 场景 10 失败。
- 顺带修了探针夹具的一个假象：`describeModels: 'unset'` 原先用"展开一个删掉键的副本"，但展开**不会删除**上面已存在键——夹具里 `models` 其实还在。改为显式 `{ models: undefined }`。**这是夹具骗了我**：修之前那两条断言都在测一个不存在的状态。
- verify **10/10 ALL PASS**。

### P3-2 第四轮：围栏的失效模式是"少一个字段就整个消失"（MiniMax）
- 漏洞：原先 `liftedRevision` 取自**抬起那次 `mutate` 的响应**（`opened?.value?.revision ?? opened?.revision`）。若响应对象里没有 `revision`，`moved` 恒为 `false` ⇒ 走"没人动过"分支 ⇒ **无条件写回**，外部写入被覆盖且无任何提示。围栏不是"判据不够准"，而是"缺字段即整体消失"。
- 改法：baseline 改为**从文档读**（抬起成功后 `describe()` 取 `revision`）；读不到就**盲写恢复**（把限制放回去）并如实报 `syncFailed · syncRestoredAfterChange`——比让限制永久留在解除状态好。
- 断言增至 **12 条场景**，新增：
  ```
  PASS  an unreadable baseline still puts the selection back   (盲写恢复 + 报读失败)
  ```
  反向验证：`if (liftedRevision === undefined)` 改成 `if (false)`（不盲写）→ 该场景失败；退回"从 mutate 响应取 revision"→ 三条冲突场景失败。
- **夹具又骗了我一次**（本轮第二次）：`runScenario` 的新参数 `baselineFails` 忘了加进解构，导致描述的 stub 抛 `ReferenceError` → baseline 恒为 `undefined` → 四条场景一起失败。教训：**新增夹具参数后先跑一遍基线**，否则"新场景失败"会被误读成产品逻辑错。
- verify **10/10 ALL PASS**。

### P3-2 第五轮（收尾）：盲写路径统一 + 两处新场景
1. **`entry === undefined` 显式归入盲写路径**（MiniMax）：此前它靠 `undefined !== revision` 的巧合落到"恢复"，行为对但属偶然。现在与"baseline 读不到"走同一分支、同一文案。
2. **盲写用"面板此刻的生效值"**而不是起点快照（MiniMax）：既然什么都验证不了，就该用最接近用户最新意图的值。**如实记录**：这条**没有可区分的断言**——刷新期间字段是锁的，草稿不可能变化，所以 `effective('models') === restore` 恒成立；负向验证（改回快照）不会失败。保留该写法是因为它在"将来解锁或并发输入"时才是对的。
3. 新增两条场景：
   ```
   PASS  a failed catalogue read still restores the selection   (目录读失败不抑制写回，reads 5)
   PASS  a document without our row restores the selection      (条目消失 ⇒ 盲写恢复)
   ```
4. **夹具第三次骗我**（本轮）：把 `describeModels: 'unset'` 用"展开删键"实现（删不掉）；随后 `entryMissing` 的判断写成 `describeCalls > 1`，而 `namespaces` 这个键在对象字面量里**先于** `revision` 求值，`describeCalls` 还没自增 → 条件恒 false。两次都是"夹具看起来对、断言恒真"。已把求值顺序写进注释。
5. d0 场景 **14 条**全 PASS；`npm run verify` **10/10**。

### P3-2 关闭（MiniMax 终审）
- 「盲写用生效值」那条不可观测的写法，MiniMax 的判读我采纳并写进注释：**它不可观测的前提（刷新期间锁字段）本身已被 P2-1 的断言钉住**——不是"没人测"，而是"前置条件在别处被测"。注释里已写明：一旦刷新不再锁字段，这行就变成承重，必须补真断言。
- 已知未覆盖（确认）：③ `CodexAppServer.request` 的 60 s 默认上限只剩即发即弃调用（`turn/interrupt`、`thread/delete`）走它，`thread/start`/`turn/start` 各有更紧的 `withDeadline`。
- 待补（MiniMax 指出，非阻断）：`index.ts` 重试循环里的 `if (disposed) break` 只被"第一次 attempt"的进程表测试覆盖；若 dispose 落在第二次 attempt 中间而该 break 失效，会在 teardown 之后再 spawn 一个子进程。约 3 行断言，下一轮补。
- 下一轮：`load()` 无条件 `setNote(undefined)` 抹掉结果消息（高频 + 用户可见，一行修复）。MiniMax 给了安全论证：`change()`/`setStatus()`/`revert` 三条路径各自清除或覆盖，去掉后不会留下永久陈旧的结果。

### P3-2 重开：DeepSeek-V4.1-Flash Max 的两条 P0（附注入实测，我已复核代码路径成立）
**P0-1 盲写失败仍报"已放回"。** `syncReport` 里 `conflict === 'restored'` 分支**抢先吃掉了 `restored`**：
```js
if (conflict === 'kept') keys.push('syncKeptTheirs')
else if (conflict === 'restored') keys.push('syncRestoredAfterChange')   // ← 这里不再看 restored
else if (restored !== true) keys.push('syncRestoreFailed')
```
于是盲写被拒（文档停在 `models: []`、限制永久解除）时，用户看到的仍是「刷新期间有其他改动，已把你的选择放回」。**这是 P3-2 要消灭的那种谎换了个分支。** 而且此时 `valuesRef.current.models` 已是 `[]`，客户端没有第二处可恢复。

**P0-2 写回/盲写走的是会重试的 `mutate()`，围栏被绕过。** `mutate()` 第一次用 `snapshot.revision`（抬起后**必然**过期）→ 冲突 → `describe()` 取新 revision → **无条件再写一次**。判定用的 `entry.revision` 从未真正当围栏用。注入实测：让 baseline `describe` 抛一次错（纯故障、无竞态），第三方写下的 `["gpt-6.1-terra"]` 被覆盖。

### 另一位评审给出的可执行判定条件（阻断项 A–H，下一轮照此实施）
- **A** `syncReport` 在 `conflict === 'restored'` 时也要吃写结果：`restored !== true` ⇒ `syncRestoreFailed`（盲写再加"未核对"文案，**不许出现"已放回"**）；只有写成功才算 `syncRestoredAfterChange`。**— 已实施**，见下"A 已修"。
- **B** 盲写/写回不得经 `mutate()` 的重试：直接用 `settings.mutate(ns, ops, liftedRevision)`，`settings/conflict` 单独分类上报。
- **C** `d0` 的假 `settings.mutate` 改成 `(ns, ops, expected)` 并按 revision 判冲突（现在连形参都没有，围栏无法被测）。
- **D** 每条有写回的场景都断言**写入的值**（现在只断言"有过一次非空 models 写"）。
- **E** 断言 `tone` 四条结局；`kept` 一律 `info` 且文案补"你的选择未被写回"（现状：`kept` + 目录有变化 = **绿色**）。
- **F** 文案与事实解耦：没读目录就不许用 `syncFailed`（新增"未探测"文案）；删掉 `syncRestoreFailed` 的"当前为全部启用"与 `syncFailed` 的"清单未更新"。
- **G** 刷新不得把**未保存的草稿**落盘（现状 `restore = effective('models')` 取的是 draft，且按钮不禁 `dirty`）。
- **H** 断言抬起是**一次** mutate，且同一 ops 同时含 `models: []` 与 `refreshToken`。
- 建议（非阻断）：`refreshToken` 加真实往返断言；token 别用裸 `Date.now()`；注释里"proves the empty models is ours"属超出能力的断言需改口径；FIX-LOG 第一轮的旧结论需标注已被推翻。

### P3-2 重开后第一步：A（写结果优先）已实施
`syncReport` 的判定顺序改为**先看写结果**：
```js
if (restored !== true && conflict !== 'kept') keys.push('syncRestoreFailed')
else if (conflict === 'kept') keys.push('syncKeptTheirs')
else if (conflict === 'restored') keys.push('syncRestoredAfterChange')
```
并顺手修了 `kept` 的 tone：此前 `kept` + 目录有变化 = **绿色**（tone 取决于 `changed`，不是结局）；现在 `kept` 一律 `info`（灰，`T.tertiary`）——"读者没拿回自己的选择"既不是成功也不是错误。
- 断言：`a failed write-back is reported alongside the read result` 场景改为走冲突分支（`describeModels: []` + 写回被拒），期望 `syncRestoreFailed` 且**不含** `syncRestoredAfterChange`。
- 反向验证：把顺序改回"冲突优先"（即 P0-1 原形状）→ 该场景失败。
- **仍未做**（下一轮，按评审给出的顺序）：B（写回改裸 fenced mutate，不经重试）、C（夹具 `mutate` 接 `(ns, ops, expected)` 并按 revision 判冲突）、D/E/H（写入值 / tone 四态 / 抬起原子性断言）、F（文案与事实解耦）、G（`dirty` 时禁用刷新 + 按钮原因提示，并据此删掉盲写里已不可达的 `effective` 取值）、I/J/K/L。
- verify 10/10 ALL PASS。

### P3-2 第六轮：评审交付的正式套件 + 我按 A/E9a/F 的落地
DeepSeek-V4.1-Flash Max 把它自己的注入实验改写成 `d0` 的正式场景（**没有另建夹具**——本项目"夹具骗我"三次，问题就在第二套夹具），并新增 `probe/scripts/d0-inject-check.mjs`。我在此基础上落地了：
- **A**（上一轮已做）：写结果优先于冲突分类；`kept` 一律灰。
- **E9a/E9b**：`dirty` 时禁止刷新（按钮禁用 + 文案改为"先保存或撤销才能刷新" + 处理器早退），因此未保存的勾选再不会被刷新落盘；顺带删掉盲写里已不可达的"面板生效值"分支（MiniMax 指出）。
- **F**：`syncRestoreFailed` 删掉"当前为全部启用"、`syncFailed` 删掉"清单未更新"——两者都在宣称一个写失败/未读时无法确定的文档状态。
- **新结局 `syncRestoreUnchecked`**：无围栏路径（baseline 读不到 / 条目消失）现在**先分类再决定**：窗口内有别人的选择就**不写**并报"无法确认"，否则盲写；两者都不许宣称"已放回"。
- 失效断言修正：P2-1 的 `in-flight render keeps the fetch label` 原要求标签等于 `fetchModels`，而"有未保存勾选"时标签已变成 `fetchUnsaved`；改为"只要不是 `fetching`"。
- 结果：`D0_P32=1` **21/21 PASS**；`npm run verify` **10/10 全绿**（套件在门禁下仍跳过，避免半成品污染门禁）。
- **未完成**：`d0-inject-check` 目前 **3/5 被抓**。两条失手的是"写回值换成别的模型"与"写回失败却自称已恢复"——注入形状写于我这一轮的 A/unchecked 改动之前，锚点已不对。需要把这两条注入改成针对**当前**代码形状（或由评审重写）。
- 下一步（最后一里）：把两条注入改准 → `d0-inject-check` 5/5 → 删掉 `D0_P32` 开关让套件进门禁 → 交复判。

### P3-2 第七轮：GLM-5.3-Flash Max 复审的两个**时序窗口**（均未修，已回滚到绿态）
1. **窗口 C：写回仍走会重试的 `mutate()`**，重试链把围栏打穿——helper 第一次用 `snapshot.revision`（抬起后必然过期）→ 冲突 → 重读 → **不带围栏、不复查值**地再写一次。毒化实测：判定后第三方写入 → 重试覆盖 → 报 `synced · syncRestoredAfterChange`。**原缺陷经由重试仍然可达。**
   判定条件：写回与盲写一律 `settings.mutate(ns, [set models], <classify 时的 entry.revision>)`，`settings/conflict` **禁止重试**，按 kept/unchecked 上报。验收需在夹具加 `thirdWriter:{when:'conflict'}` —— 现有套件**没有任何场景用 `when:'conflict'`**。
2. **窗口 A：baseline 取自"抬起后 describe"**，会把窗口内第三方的写入**折叠进 baseline** → 写回时 revision 不再变 → `moved=false` → 无条件覆盖、报 `synced`。
   判定条件：baseline 改回**抬起 mutate 响应里的 revision**（那是我们那次写入的权威结果），响应缺字段则 **fail-closed** 进 `withoutFence`（不是退回 `liftedRevision !== undefined &&` 的 fail-open）。验收需 `thirdWriter:{when:'after-lift'}`。
- **我尝试实施了这两条，但在旧夹具（`runScenario` 的假 `mutate` 不接 `expected`）上全部场景转红**（`syncRestoreFailed`、写入值为 `[]`）。为保持门禁绿，**已回滚**到上一版（`client.js` 与夹具都回到绿态）。
- 结论：**B 与 baseline 来源的修复必须与夹具升级（C）同时落地**——即使用评审新写的 `runDocument` 夹具（它已接 `(ns, ops, expected)` 并按 revision 判冲突），而不是继续给两套夹具各打补丁。这正是"第二套夹具害人"的同一条教训。
- 当前状态：`npm run verify` 10/10 绿；`D0_P32=1` 21/21 绿（旧夹具上的旧语义）；`d0-inject-check` 3/5。

### P3-2 第八轮：B/baseline 的实施尝试第二次失败，原因已定位（**夹具未跟随写入**）
- 按 GLM-5.3-Flash Max 的判定条件改了两处：baseline 取抬起响应的 revision（缺字段 fail-closed 进 `withoutFence`）；写回与盲写改为**裸 `settings.mutate(ns, ops, <classify revision>)`、冲突即停、报 `unchecked`**。
- 结果：旧 `runScenario` 的冲突场景集体转红（`syncRestoreFailed`、写入值 `[]`）。**根因不是产品逻辑**：旧夹具的假 `mutate` 不更新"文档"，于是 `describe` 永远返回抬起前的 models（非空）→ `withoutFence` 正确地判定"窗口内有别人的选择"→ 不写 → 报表失败。也就是说**新逻辑是对的，旧夹具在描述一个不存在的世界**。
- 修夹具的正路（我已试、被自己的补丁脚本中途放弃）：让旧 `runScenario` 的假 `mutate` 把写入应用到文档，`describe` 返回文档当前值；更彻底的做法是**把冲突/写回场景整体迁到 `runDocument`**（它本来就会维护 `doc`、校验 `expected`、支持 `thirdWriter:{when:'conflict'|'after-lift'|'classify-fail'}`）。
- 当前状态：`client.js` 回到上一版（绿）。`npm run verify` 10/10；`D0_P32=1` 21/21；注入器 3/5。
- **下一轮唯一任务**：迁移而非打补丁——把旧 `runScenario` 里与刷新写回相关的 9 条场景改写到 `runDocument`（含 `thirdWriter` 两条毒化场景），删除旧 `runScenario` 中相应分支，再落地 B/baseline，最后跑 `D0_P32` + 注入器 5/5 + `verify`。

### P3-2 第九轮：B/baseline 的**正确**落法已跑通 21/21，但被第三处耦合挡住（根因已定位到具体一句）
本轮把三处夹具不一致逐一修好，证明 B+baseline 本身是可行的：
1. 旧夹具的 `describe` 必须描述**抬起之后**的文档（`models: []` + 我们的 token）——否则 `withoutFence` 会正确地判定"窗口里有别人的选择"，看起来像产品错；
2. baseline 改取抬起响应后，`runDocument` 的 `describe` 计划（`plan`）索引整体前移一位：E10 的 `['ok','throw']` 要变 `['throw']`，`classify-fail` 的 `handOver` 条件要变 `describeCalls >= 1`；
3. 分类读失败 ⇒ **绝不写**（我加的 `readFailed` 标记），E10 从此有真正的区分力。
修完这三处后 `D0_P32=1` **21/21 PASS**。

**仍然卡住的一处**：最后退出码仍为 1，来源是**更早的 fetch 场景**——`fetch restores the selection` / `fetch reports a failed read honestly` 两行为 false。原因是那段场景复用 `ctx.remote.settings.mutate` 的**共享桩**，而分支场景会把它替换掉；换成裸 `settings.mutate` 写回后，这段的状态恰好落空。
→ 落 B+baseline 时必须同时给 fetch 场景**自己的**桩（或把它也迁进 `runDocument`），这是本轮新发现的第三处耦合。

- 当前已回滚到绿态：`npm run verify` 10/10；门禁 11 PASS；`D0_P32=1` 21 PASS（仍是旧语义）。
- 下一轮：给 fetch 场景独立桩 → 落地 B+baseline → `D0_P32=1` 绿 + 注入器 5/5 → 删 `D0_P32` 开关进门禁。

### P3-2 第十轮：B + baseline 落地成功，套件与注入器同时进门禁
三个夹具耦合全部对齐后，一笔落地 GLM-5.3-Flash Max 的两条阻断条件：
1. **baseline 取抬起 mutate 响应的 revision**（`opened?.value?.revision ?? opened?.revision`），缺字段走无围栏路径——关闭"窗口 A"（baseline 把窗口内第三方写入折叠进去）。
2. **写回与盲写改为裸 `settings.mutate(ns, ops, <classify revision>)`，冲突即停**、报 `unchecked`——关闭"窗口 C"（重试链打穿围栏）。三分支：`!moved || ourLiftAlone` 才写；写冲突 ⇒ 判 `unchecked`；分类读失败 ⇒ **绝不写**（`readFailed`）。
三处夹具对齐（本轮新发现）：
- fetch 场景要有**自己的**桩（此前复用共享桩，写回改裸调用后落空）；且桩必须**跟随写入**维护文档，否则 describe 永远描述抬起前的世界；
- 旧 `runScenario` 的 describe 默认值必须是**抬起之后**的 `models: []`；
- `runDocument` 的 `describe` 计划索引整体前移一位（E10 `['ok','throw']` → `['throw']`；`classify-fail` 的 `handOver` 从 `> 1` 改 `>= 1`）。
门禁变更：
- **删掉 `D0_P32` 开关**，P3-2 套件现在无条件跑（d0 = **21 条**）；
- **`d0-inject-check` 升级为门禁第 7 步**（36 s）：基线全绿 **且** 五条注入全被抓。两条失手的注入锚点已按当前代码形状修正（写回的多行 fenced 调用、`syncReport` 首条件）。
- `npm run verify` **11/11 ALL PASS**（总时长约 60 s，其中注入检查 36 s，属刻意代价）。

### P3-2 关闭（MiniMax 终审）+ 后续排序
- **Q1 注入检查留门禁**：它验的是"测试本身"，成本应跟测试改动频率挂钩；60 s 总时长未到"人开始跳过门禁"的阈值，而一旦挪出去，这套断言会在无人察觉时烂掉（本轮已出现"断言通过但测的是不存在的状态"）。**可优化**：五个注入彼此独立，若能并行 36 s → 约 7 s（下一轮评估）。
- **Q2 `when:'conflict'`/`when:'after-lift'` 不是补洞**：`runDocument` 已用**调用计数**建模窗口内变化（`describeCalls` 递增、第二次 describe 返回不同文档）。这两个 key 提供的是更精确的**时点**控制。建议在**下次改动 `refreshCatalogue` 之前**补上——因为 `load()` 的修复就会改到这条路径。
- **Q3 下一轮做 `load()` 无条件清空结果消息**：产品缺陷 + 用户可见；且顺序更优——`load()` 被 `refreshCatalogue` 调用，先改它再补毒化场景，新场景能同时覆盖新代码。

### P3-2 第十一轮：DSV4.1 复判的 P1 + 两条 P2（P0 全关）
1. **P1 同一次挂载只能刷新一次**（真缺陷）：抬起与写回各推一次 revision，而 `snapshot.revision` 只在 `load()` 里更新，刷新自己没回写 → 第二次点必然 `settings/conflict`，文案还把它说成"设置有其他改动"（其实是我们自己那两笔）。
   修法：写回后、`setStatus` **之前** `await load()`（顺序同 `save()`，否则 `load()` 的 `setNote(undefined)` 会吃掉状态行）。
   **如实记录**：这条修复**没有断言覆盖**——平滑夹具的 `useState` 不重渲染，`setSnapshot` 之后 `snapshot` 仍是夹具常量，所以"第二次点击"在冒烟里必然冲突。要覆盖它需要一个会重渲染的宿主（真 React 或 CUA 走查）。
2. **P2-1 `withoutFence` 把 unset 当成"没人选"**：`someoneChose` 改为 `readFailed || !(Array.isArray(current) && current.length === 0)`——只有字面上的空数组才是我们自己的抬起。
3. **P2-2 `syncRestoreUnchecked` 落了绿色且零覆盖**：tone 改为与 `kept` 同档（`info`/灰）。覆盖仍缺（无场景发射它）。
4. 夹具补齐：抬起响应**总是**回带 revision（否则每个分支都被推到无围栏路径），默认 describe 带上抬起 token。
- `d0` **21 条**全绿；注入 **5/5**；`npm run verify` **11/11 ALL PASS**。
- 未完成（记录）：S1/S2/S4a/S4b 四条场景（DSV4.1 已给 expect 表）、P1 与 `unchecked` 的断言覆盖、`liftToken` 换掉裸 `Date.now()`。

### P3-2 第十二轮：GLM-Flash 指出的"B 修复无断言" + 复核结果
GLM-Flash 判定"有条件通过"：窗口 A/C 均已关闭（他用保真桩独立验证），但**把重试重新注入后整包冒烟全绿**——B 的修复当时没有任何断言钉住。
- 我补了 **classify→write 缝隙钩子**（`when:'classify-write'`）：第一个"非空 models 写"到达时，先让第三方落地再走 revision 过期判定——这是重试唯一能赢的那条缝。
- **发现这条缝其实已被 S1 覆盖**：手动把写回换回 `mutate()` 重试 → `S1 a write that clashes with a newer selection does not land` 立刻红（`document ["gpt-6.1-terra"]` 变回 `["gpt-6.3-astra","gpt-6.2-sol"]`）。所以 GLM 的"零断言"结论对**当时的快照**成立，而 S1 在我上一轮补进来之后已经覆盖了它。
- 因此我**删掉了自己新增的重复注入**（`the write-back goes back through the retrying helper`），保留新增的 `classify-write` 场景作为更直接的那条守卫。
- 夹具新增参数：`clicks`（尝试覆盖"同一次挂载连点两次"，但夹具不重渲染 → 无法表达，已移除并记入"未覆盖"）、`classify-write` 钩子。
- `d0` **22 条**、注入 **5/5**、`npm run verify` **11/11 ALL PASS**。
- 仍未覆盖：P1（连点两次，需真渲染宿主）、`syncRestoreUnchecked` 的发射（无场景）、S4a/S4b、`liftToken` 换掉裸 `Date.now()`。

### P3-2 第十三轮：文件撞车 + 三条修复缺反向验证（DSV4.1 复核，均为真问题）
- **事故**：DSV4.1 用整份文件覆盖了 `d0`（他的 26 条版本），我后续的增量（`classify-write` 钩子与场景）从磁盘上消失；同一分钟内两人写同一文件。他承诺此后只交文档增量，并把补丁写进 `docs/archive/P3-2-D0-ADDENDUM.md`（8522 B：四段 hunk + 五条场景 + 回退矩阵）。**教训**：并行评审不得整份覆盖共享夹具；增量必须走文档或补丁片段。
- **真问题**：他逐条回退验证了三条修复——**B（写回不重试）、P2-1（unset 不算没人选）、P2-2（`unchecked` 灰）全部回退后 21/21 仍全绿**。按本项目纪律 #1，这三条目前"有代码、无断言"。补齐需要 S1/S4a/S4b 三条场景（各约 10 行），他给了原文。
- **P1 的断言有解，不必引真 React**：不需要"再点同一个 handler"（其闭包握着点击前的 revision），而是把第一次点击产出的 snapshot（`load()` 写回的 `{status:'ready', revision}`）回放进下一次渲染——`renderWith({ snapshot })` 三行即可。反向验证会红在"刷新是否重读了文档"这条，测的是修复本身。
- 夹具两个必须同时改的点（否则新场景会**保护**缺陷）：毒化写入要一次性（`fired`）；抬起响应的 revision 要在第三方写入**之前**冻结。
- 已落地：`liftToken = Date.now() + Math.random()`（裸毫秒会让同毫秒的两个面板互认对方的抬起）。
- 当前：`d0` 26 条全绿；`npm run verify` 11/11 ALL PASS。
- 下一轮：把 `docs/archive/P3-2-D0-ADDENDUM.md` 的增量贴回（S1/S4a/S4b/S2 + P1 的 snapshot 回放 + 第 6 条注入），跑 26+N 全绿 + 注入 6/6。

### 门禁新增：fixture digests（撞车事故的直接对策）
`verify` 现在打印三份共享文件的 sha256 前 12 位：
```
client.js                                  0d01129f0edf
probe/scripts/d0-client-render-smoke.mjs   2f0446ea8a39
probe/scripts/d0-inject-check.mjs          9cb43530a74f
```
理由：本轮发生过"两位评审同一分钟整份覆盖同一文件"，而项目无 git、无锁。把摘要打进门禁输出，**谁覆盖了谁一眼可见**，不必再做考古。**升级版（DSV4.1 建议，已采纳）**：摘要改为**运行前后对比**——门禁开始时取一次，结束时比对，变了就 FAIL 并列出哪几个文件。边界要清楚：它只抓"有人在你跑门禁的那 40 秒里写了文件"，抓不到"两次运行之间被整份覆盖"（本轮那次就是后者）。真正管用的是"一个文件一个写者"的约定；摘要的作用是让下一次事故留痕，不是加锁——不为它引入文件锁或抢占机制。

### P3-2 第十四轮：补丁已贴齐，attention 项从"无断言"变成"有矩阵"
- 撞车后 DSV4.1 把增量写成 `docs/archive/P3-2-D0-ADDENDUM.md`。核对后发现磁盘上**大部分已随他那次整份覆盖落地**：`renderWith({snapshot})` 状态回放、`fired` 一次性毒化、`producedRevision` 冻结、`unsetModels`/`reclick` 选项、`judgeP32` 的四个新判定（`toneAny`/`reloaded`/`afterLacks`/`afterDoc`/`docUnset`）、以及 S1–S4b 五条场景。
- 仍缺的只有**第 6 条注入**，已补。第一次跑它 `FAIL`，原因不是注入无效，而是 `mustFail` 指向的 label 在磁盘上不存在（磁盘上是 `S1 a write that clashes with a newer selection does not land`，与他文档里的 `a writer behind the classify fence…` 同名不同文）。改为指向现存 label 后 **6/6 被抓**。
- 现状：`d0` **26 条**全绿；注入 **6/6**；`npm run verify` **12 步 ALL PASS**（注入 42 s）。
- 回退矩阵（他实测，我复核了 label 对应关系）：B → S1；P1 → S3（`refresh re-read the document`）；P2-1 → S4b；P2-2 → S4a（`tone=info`）。**这三条修复此前"回退仍全绿"，现在各有断言钉住。**

### P3-2 收口（DSV4.1 复判通过）+ 一条被点出的顺序空洞
DSV4.1 用三个 digest 复跑：`d0` 26/26、注入 6/6，并在 `0d01129f` 上重做四条回退，各只打红一条、无连带——**B / P1 / P2-1 / P2-2 从"回退仍全绿"变成"各有一条守卫"**。
他指出一处与下一轮直接相关的空洞：**写入顺序零断言**。把 `setStatus` 挪到 `await load()` 之前，26 条一条都不红（断言只看文本在不在 `writeStates` 里，不看它最后有没有被 `load()` 的 `setNote(undefined)` 抹掉）。
- 已补（他的 §8，8 行）：`runDocument` 返回 `raw` 原始写入序列；`judgeP32` 在 tone 判定处加一条 **`status survives the re-read`**（`raw.at(-1) === false && raw.at(-2) === tone`）。
- 反向验证：把 `setStatus` 挪到 `await load()` 之前 → **7 条红**；还原 → 全绿。这条一落，MiniMax 那条 `load()` 的改动不管落在哪个位置都会被抓住。
- digest 输出按他的建议升级：**打印两端**（起始 → 结束），且 **`--quiet` 下也打印**（自动化时最需要这行）。
- 现状：`d0` 26 条全绿、注入 **6/6**、`verify` **12 步 ALL PASS**（注入 42.5 s）。

### 交接约定（本轮事故的对策）
每次把三份共享文件的 digest 贴进记录一行，且**一个文件一个写者**：评审只交 `docs/` 下的 hunk，不再 `cp` 活跃文件。
```
client.js                                  0d01129f0edf
probe/scripts/d0-client-render-smoke.mjs   9f81ff6c7754
probe/scripts/d0-inject-check.mjs          fa036612f76d   （DSV4.1 改：区分"label 不存在"与"本来就在红"）
```

## P3-3 `load()` 无条件清空结果消息 —— **已通过（MiniMax、DSV4.1）**，note 生命周期这一类闭合

- **缺陷的准确定性（DSV4.1 修正了我的叙述）**：客户端**没有订阅** `settings/document-updated`，`load()` 只有三个入口——挂载 effect、刷新后、保存后；而后两条都是 `await load()` 在前、`setStatus` 在后，**清除早被盖住**，挂载时又没有 note 可清。所以这是**一条潜伏缺陷的拆除**（note 的寿命此前依赖"每个调用方都把自己排在 `load()` 之后"——§8 顺序守卫之所以必须存在，就是这个依赖的代价），**不是读者真遇到过的现象**。这也解释了为什么两条源码断言都拿不出用户可见症状。
- 改法：`load()` 不再清空。note 的生命周期只由三个地方拥有——`change()`（草稿变了，旧结论失效）、`setStatus()`（新结论覆盖旧的）、`revert`（撤销即清）。**一次后台重读不是其中之一。**
- 断言（`d0`，两条源码级 + 反向验证）：
  ```
  PASS  P3-3 a background re-read leaves the message alone
  PASS  P3-3 the note has exactly two clearing owners (2)
  ```
  第一条检查 `load()` 体内不得出现 `setNote(undefined)`；第二条数全文件的清除点必须恰好是 2（`change` 与 `revert`；`setStatus` 是覆盖不是清除）——**多一个就说明又有人开始管 note 了**。
- **正则必须放宽（DSV4.1 实测的关键一条）**：裸 `setNote()` 与 `const quiet = () => setNote()` 两种写法都能清空 note，而只认 `setNote(undefined)` 的正则**两种都放行**（计数仍是 2、`load` 体内也没匹配）。已改为 `/setNote\(\s*(?:undefined)?\s*\)/g`——现在三种写法（`setNote(undefined)`、`setNote()`、经 helper 调用）里的前两种都被抓（各自两条红、计数 3）；第三种（helper）仍需 §10 的行为断言，见下。
- 反向验证：把清除放回 `load()` → 两条同时红（`3` 个清除点）。
- **覆盖边界（MiniMax 修正了我的措辞）**：`load()` 有两条可达调用路径（刷新 `client.js:760`、保存 `:843`），而门禁里的顺序守卫 `status survives the re-read` 走的正是**刷新 → `await load()` → note 存活**这条真实路径——所以**行为层已被覆盖**，只是没有一条专用场景。真正不可构造的是"**外部写入**这一具体触发"（夹具在刷新流程之外无法让文档变化并触发 `load()`）。源码级两条作为**结构兜底**：抓"`load()` 又长出清除"、且不依赖任何路由，并额外挡住第三个人开始管 note。
- verify **12 步 ALL PASS**；`d0` **28 条**。

### P3-3 收口（MiniMax）
- **Q1**：覆盖边界按他的修正记录（行为已由刷新路径覆盖；"外部写入"这一触发不可构造；源码断言作结构兜底）。
- **Q2**：两层合起来算闭合——源码级抓"清除长回来"且不依赖路由，行为级抓"note 在真实重读后确实存活"。
- **Q3**：失败分支**不清 note**，理由是 note 描述"过去某次动作的结论"，后台重读失败不推翻它；且 `snapshot.status === 'failed'` 时表单根本不渲染，note 不可见，这条分支实际无影响。

### P3-3 待补（DSV4.1 的 §10，下一轮）
源码断言可被 helper 绕过（`const quiet = () => setNote()`），要闭合需要**行为断言**：夹具收集 `useEffect` 回调（`useEffect: fn => effectCalls.push(fn)`，每次渲染前清空、随 `bags` 导出），`renderWith({})` 后跑一遍 `bags.effects` 看它写了什么——6 行夹具 + 14 行场景，完整代码在 `docs/archive/P3-2-D0-ADDENDUM.md` §10。三种"把清空放回去"的写法它全抓，而源码断言只抓其中一种。
另记录（DSV4.1 指出的口径变化）：§8 的顺序守卫现在守的是**"状态行是 handler 最后一句话"**（因为 `load()` 已不写字，但仍写 `setSnapshot`/`setDraft`），而"状态行熬过清空"归 P3-3；两者合起来覆盖 ① 没有东西在状态行之后再写、② `load()` 从不清算。**剩下的缝**是"别处新增一个清算者"，那只有 §10 的行为断言或放宽后的白名单能抓。
- 失败分支不清 note：同意，理由写成结构性的——`snapshot.status !== 'ready'` 时整个 section 被失败行替换，**note 根本不渲染**；恢复后旧消息是"历史结论"，失败行是"当前状态"，不在同一显示区域。

### P3-3 收口：四个所有者各一条行为断言（DSV4.1 的 §10/§11 已贴）
DSV4.1 用**交换**实验证明计数守卫不能当白名单：删掉 `change()` 的清算、在 catalogue effect 里补一句 → **计数仍是 2、两条源码断言全绿、整套 28/28**，而这次交换造出的是真缺陷（旧「已保存」停在脏表单上方）。计数抓"变多变少"，抓不到"搬走"。
- 夹具：`useEffect: fn => effectCalls.push(fn)`，每次渲染前清空、随 `bags.effects` 导出——**状态回放解决"产出"（P1 连点），effect 收集解决"运行时替我触发"（P3-3）**。
- 新增四条行为断言：
  ```
  PASS  P3-3b a background re-read writes no clearing of the note
  PASS  P3-3b the effect under test really re-reads (1)      ← 防止测了个空 effect
  PASS  P3-3c editing a field clears the outcome message
  PASS  P3-3c reverting clears the outcome message
  ```
- 计数守卫的主张改为**唯一一条**：`no clearing site outside the owners`——只抓"出现第四个清算点"，不再冒充"`load()` 不清算"的证据（注释里写明"a swap keeps this at two"）。
- 反向验证（三种清空写法 + 交换）：
  | 注入 | 被抓 |
  |---|---|
  | `load()` 里 `setNote(undefined)` | 3 条红 |
  | `load()` 里经 `const quiet = () => setNote()` | **3 条红**（源码正则放宽后终于抓到，此前假绿） |
  | 交换：`change()` 删、effect 加 | 计数 1 + `P3-3c editing…` 红 |
- `d0` **32 条**全绿；注入 **6/6**；`verify` **12 步 ALL PASS**。

### P3-3 终审（DSV4.1）：五变异矩阵全红，三条残余已写进注释
| 变异 | 抓它的断言 |
|---|---|
| v1 `load()` 里 `setNote(undefined)` | 3 条（计数 3 / `load` 体内 / §10 行为） |
| v2 `load()` 里 `setNote()`（裸） | 3 条（正则放宽后） |
| v3 经 `const quiet = () => setNote()` | **2 条**（计数 3 + §10 行为；`load` 体内那条看不见间接调用） |
| v4 交换（`change()` 删、effect 加） | §10 行为 + §11 编辑 |
| v5 只删 `change()` 的清算 | 计数 1 + §11 编辑 |
没有一个是绿的，每个都被 ≥2 条独立断言覆盖。三条残余（已写入代码注释）：
1. **`load` 体内那条源码断言从不唯一**：v3 缺席、v1/v2 与行为断言重复、v4 也不需要它——保留只为报错信息更精确，**不计入覆盖**（断言标签已加 `(diagnostic)`）。
2. **计数是文本扫描而非解析器**：`setNote( /*c*/ )`、`setNote(...[undefined])` 都能绕过——**绊线，不是保证**（注释已写明）。
3. **§10 的实际范围是"全部挂载 effect"**，比名字宽——这正是它能抓到"清算被塞进 catalogue effect"（v4）的原因；注释已点明范围，免得后人以为它只盖 `load`。
另：他注意到我信里引的 `d0` digest 是贴之前那次的（盘上是 `7f148c6e`）——**digest 打印的意义就是防这个**，我引用了过期值，正好被它照出来。
- `d0` **32 条**、注入 **6/6**、`verify` **12 步 ALL PASS**。

## P3-4 「恢复原选择」的色调 —— 已通过（MiniMax；校验点已修正）

- 缺陷（两家都提过，均未坚持为阻断）：`moved && ourLiftAlone → syncRestoredAfterChange` 在目录有变化时落 **`success`（绿）**，而这条路径的定性是**未证明的假设**——`refreshToken` 只证明"没人动过 token"，不证明那个空数组是我们写的（DSV4.1 的原始批评，我已接受并写进注释）。绿色与"假设"矛盾。
- 改法：tone 改为**只有 `conflict === false` 且目录有变化才 `success`**；其余（`kept` / `unchecked` / `restored`）一律 `info`（灰）。语义：**只有"没人动过、读到新模型、原选择原样写回"才算成功**。
- 断言：`TARGET['a lifted restriction is put back even after a conflict']` 的期望从 `success` 改成 `info`。
- 反向验证：把 tone 改回 `changed ? 'success'` → 该场景立刻红（`tone: success` vs 期望 `info`）。
- 顺带修了夹具一处**默认值假象**：旧 `runScenario` 的 describe 默认返回 `revision: 3`，而抬起响应回带 `REVISION_AFTER_LIFT = 4`，于是"无人干扰"的场景也被判成 `moved`——这正是 `a grown catalogue` 在改 tone 后转红的原因。默认 revision 已对齐成抬起后的值，只有显式建模第三方写入的场景才给不同的 revision。
- `d0` **32 条**、注入 **6/6**、`verify` **12 步 ALL PASS**。

### P3-4 收口（MiniMax）：我提问里有个空集，语义本身成立
他核对代码后指出：`restored` **只在 `moved === true` 时产生**（`conflict = moved ? … : false`），所以**"无冲突的 restored"不存在**——无冲突走的是 `conflict = false` ⇒ `synced`/`syncUnchanged`，那条路径上 `entry.revision === liftedRevision` 意味着抬起之后**无人写过**，那个 `[]` 可证是我们的 ⇒ 绿色正确。冲突路径上的 `restored` 才是未证明的假设 ⇒ 灰色正确。**收敛句准确**：
> 只有「没人动过 + 读到新模型 + 原选择原样写回」才算成功。

## P3-5 `localStorage` 待恢复标记 —— 已实现 + 四条断言，待三家验收
接住的是 P3-2 那类"限制被留在解除态"的**另一条触发路径**：不是冲突，而是**标签页关闭 / DSH 重启 / 导航打断**落在抬起与写回之间。后果同样**不可逆且无声**——文档永久停在 `models: []`，面板显示全部启用，没有任何东西说明这是意外。

设计要点（MiniMax 给的三条，按重要性）：
1. **标记必须在抬起之前写入**，内容是"待恢复的值"；写回成功后清除。**顺序反了窗口仍开着。**
2. 必须用 **`localStorage` 而非 `sessionStorage`**——后者随标签页消失，正好接不住。
3. **标记会过期**：崩溃后用户可能又合法改了 `models`。恢复时**不要无条件写回标记值**——要再验一次文档仍像我们的抬起（`models: []` **且** `refreshToken` 与标记里记的一致）；否则**只清标记、不写**。第 3 点是这条里唯一会引入**新**数据丢失风险的地方，值得单独一条断言。

### P3-5 设计定稿（MiniMax 复核后的四条，下一轮照此实现）
1. **顺序**：标记写在抬起 `mutate` **之前**；内容是"待恢复的选择 + 这次的 `liftToken`"。
2. **清除规则三分支**（他精确化了我的提法）：
   - 抬起**确认失败**（拿到 `ok !== true` 的响应，`settings/conflict` 属此类）→ **立即清标记**（文档未被改动，两 op 是一次原子写，标记留着也没意义）；
   - 抬起**成功** → 保留，等写回；
   - **抛异常 / 结局未知** → **保留**（此时可能已经抬起，不能赌）。
   分支落在"拿到明确的非 ok 响应"上，**不是 `catch` 里**。
3. **key 带 `ns`**：`dsh-codexcli.pending.<ns>`。`ns` 是 loader row id，能分开同一 composition 里的多个插件实例；多 DSH 实例由 origin 天然隔离。**跨标签页共享同一 key 是正确的**——文档本来就共享：A 抬起后崩溃、B 看到标记去恢复，语义对。
4. **写回成功后立刻清**（不等下一次 `load()`）：写回成功即"抬起已了结"，等下去只会留一个"标记在、状态已解决"的窗口。
5. **新增安全网**（他补的，我没提）：`localStorage.setItem` 会抛（配额满、隐私模式）。**标记写失败 ⇒ 不抬起**，退回普通重读（看不到新模型但安全），并如实报"无法安全刷新"。理由：抬起是危险操作，标记是它的安全网，**没网就不该抬**。
6. **恢复动作**：挂在挂载 effect（`bags.effects` 可做行为断言）；恢复前**再验一次**文档仍像我们的抬起（`models` 为空数组 **且** `refreshToken === marker.token`），否则**只清标记、不写**——这是本条唯一会引入**新**数据丢失风险的地方，单独一条断言。

### P3-5 实现（按定稿的四条）
- **标记写在抬起之前**：`writePending(ns, { at, models: restore, token: liftToken })`。**写失败 ⇒ 不抬起**，报 `refreshUnsafe`「无法安全刷新：浏览器不允许写入恢复标记，已改为只重新读取」——没网就不抬。
- **清除三分支**：抬起**确认失败**（`ok !== true`）→ 立即清；**成功** → 保留等写回；**抛异常/未知** → 保留（外层 catch 不动它）。
- **key 带 ns**：`dsh-codexcli.pending.<ns>`；跨标签页共享（文档本就共享）。
- **写回成功后立刻清**。
- **恢复**：`load()` 拿到 ready 快照后调用 `recoverPending(ns, revision, value)`——**再验一次**文档仍像我们的抬起（`models` 为空数组 **且** `refreshToken === marker.token`）才写回，否则**只清标记、不写**；写入带 revision 围栏。
- **一处必须的限制（本轮踩到）**：恢复**每次挂载只跑一次**（`recoveryAttempted` ref）。否则 `load()` 在"写回失败"之后也会跑恢复，同一次尝试被播报两次——E7 的注入因此从"被抓"退化成了"绿进绿出"。加上限制后注入重新被抓。
- 顺带修了顺序断言的口径：它原先要求 `raw.at(-1) === false && raw.at(-2) === tone`，而恢复允许在最后再写一条消息；改为「**最后一条消息必须是该 tone，且其后不得出现清除**」——既容忍合法的第二条消息，又不放过"说完又清"。
- 文案：`refreshUnsafe`、`syncRecovered`（中英各一条）。
- `d0` **32 条**、注入 **6/6**、`verify` **12 步 ALL PASS**。
- **未覆盖**：恢复路径本身**还没有行为断言**（需要预置 localStorage 标记 + 跑挂载 effect 的场景），下一轮补；这也是本条唯一会**引入新数据丢失风险**的地方（"只清不写"那一支）。

### P3-5 复审（MiniMax）：断言形状与一处**夹具失真**（重要）
- **恢复路径的断言形状**（打在**提交的 ops** 上，不是消息）：
  1. 预置 key 必须是 `dsh-codexcli.pending.<夹具实际 ns>`，marker 带 `token`；
  2. ① 分支：文档 `models: []` 且 `refreshToken === marker.token` ⇒ **有一条 `models` 写** + 标记被清；② 分支：`models` 非空 **或** token 不符 ⇒ **零条 `models` 写** + 标记仍被清（两条路径都清）；
  3. 变体：① 的条件成立，但 revision 在 `load()` 与恢复写之间被移动 ⇒ 围栏拒绝 ⇒ 零条写。
- **「标记写失败 ⇒ 不抬起」必须有断言**：让存根 `setItem` 抛 ⇒ **零条 `models` 写**（不是只看文案）。该分支当前**完全无覆盖**，删掉守卫刷新会照常抬起。
- **夹具失真（他本轮最重要的发现）**：`d0` 的假 `useRef: initial => ({ current: initial })` **每次调用返回新对象**，而真实 React 跨渲染返回同一对象。于是任何依赖"第二次渲染仍看到 `recoveryAttempted === true`"的断言都会**假性失败**——E7 那次"注入从被抓退化成绿"可能被这个失真掩盖了一部分。**必须先让假 `useRef` 按 slot 记忆**，ref 类守卫才可信。
- **已知限制**：恢复只在挂载跑一次，所以**本次会话内**崩溃留下的标记要等**下一次挂载**才恢复，限制在此期间保持解除。修法方向：写回失败后允许一次**静默**恢复（不 `setStatus`），既不重复播报又能立刻收口。
- Q3：用 ref 而非 state 的选择被认可（不触发重渲染；"恢复属于挂载"正是 ref 的语义）。

### P3-5 收尾：假 `useRef` 修好 + 四条断言落地
- **夹具失真已修（MiniMax 指出，本轮最重要）**：`useRef: initial => ({ current: initial })` **每次调用返回新对象**，而真实 React 跨渲染返回同一对象。任何 ref 守卫在这套夹具里都会**假性失败**。改为按 slot 记忆（`refStore` + `refIndex`），并在**每个场景开始时清空** `refStore`（新场景 = 新挂载）。修完之后 S3/S4a 曾短暂转红——正是"恢复只跑一次"的 ref 以前被失真掩盖的证据。
- **四条断言（全部打在提交的 ops 上，不看消息）**：
  ```
  PASS  P3-5 no restore marker, no lift (did not lift)                      ← 守卫：存储拒绝写标记 ⇒ 不抬起
  PASS  P3-5 recovery restores the lift it recognises (1 write, marker cleared)
  PASS  P3-5 recovery never overwrites a newer selection (0 write)
  PASS  P3-5 recovery ignores a marker that no longer matches (0 write)
  ```
- 反向验证：① 去掉"再验一次"（`if (!looksLikeOurLift) return` → `if (false)`）→ 后两条同时红（各 1 条写）；② 去掉"没网就不抬"的守卫 → 第一条红（`lifted`）。
- `d0` **36 条**、注入 **6/6**、`verify` **12 步 ALL PASS**。
- 仍记（MiniMax）：恢复只在挂载跑一次 ⇒ 本次会话内崩溃留下的标记要等**下次挂载**；修法方向是"写回失败后允许一次**静默**恢复（不 `setStatus`）"。

## P3-6 写回失败后的静默重试 —— **已通过（MiniMax）**

- 缺陷（MiniMax 在 P3-5 复审时提的已知限制）：写回失败后标记会留下，而恢复**只在挂载跑一次**——于是**本次会话内**限制一直保持解除状态，直到用户关掉标签或重开面板。窗口从"几秒"变成"整个会话"。
- 改法：把恢复的核心抽成 `finishPending(ns, silent)`（内部自己 `describe()` 判定，避免调用方传旧快照），两个调用方两种语气：
  - **挂载恢复** → `silent = false`，如实播报（`syncRecovered` / `syncRestoreFailed`）；
  - **写回失败后** → `silent = true`，**只做事不播报**——失败已经报过一次，同一次尝试说两遍是噪音。
- 断言（`d0`，打在文档的最终值上）：
  ```
  PASS  P3-6 a failed write-back is retried once, silently (["gpt-6.3-astra","gpt-6.2-sol"])
  ```
- 反向验证：去掉那行 `else await finishPending(snapshot.ns, true)` → 文档停在 `[]`、断言红。
- `d0` **37 条**、注入 **6/6**、`verify` **12 步 ALL PASS**。
- 附带记录：`finishPending` 内部若 `describe()` 失败则**保留标记**（不静默丢弃），留给下一次挂载——这样"读不到"不会被误当成"已了结"。

### P3-6 修正（MiniMax 复审判定"有条件通过"）：标记必须在**写成功之后**才清
- **真缺陷**：`finishPending` 原本 `clearPending(ns)` → 判定 → 写。**若那次写失败，标记已经没了** ⇒ 文档停在 `models: []`、限制永久解除、**再没有东西会恢复它**——正是 P3-5 要关的不可逆窗口，被这条顺序重新打开。原注释"a marker that cannot be acted on must not be acted on later either"只对 `!looksLikeOurLift` 分支成立（文档已不是我们的），对**写失败**不成立。
- **修法**：`!looksLikeOurLift` 分支照旧立刻清；**写成功才清**；写失败/抛异常 → **保留**给下一次挂载。
- **Q1 也按他的判断改了**：静默恢复**成功**时仍然播报 `syncRecovered`——理由是成功的静默恢复会留下"面板 `snapshot` 仍是全部启用、消息仍说恢复失败"的双重陈旧，比"消息说一遍"更麻烦。`silent` 现在只抑制**失败**的重复播报，不抑制**成功**的更正。（他给的更干净做法是"把失败消息推迟到恢复尝试结束后只报最终事实一次"，那要动流程，留作后续。）
- 断言：
  ```
  PASS  P3-6b a refused recovery keeps the marker (kept)
  ```
  反向验证：把 `clearPending` 挪回写入之前（原形状）→ 立刻红（`cleared`）。
- `d0` **38 条**、注入 **6/6**、`verify` **12 步 ALL PASS**。
- Q2/Q3 他认可：`describe()` 读不到时保留标记（"读不到"≠"已了结"）；不需要第三条调用方——`token` 校验本身就是"无需第三条"的安全依据（用户主动设 `[]` 时 token 不符，不会被误恢复）。

### P3-6 关闭（MiniMax）+ 两条小残留
他按"顺序决定可恢复性"扫了同类形状，其余都安全：
- 抬起响应丢失 / 抬起抛异常 → 标记保留，恢复时由 `looksLikeOurLift` 判定；
- **两个标签页并发刷新** → 两者抬起前读到同一个 `models`，`restore` 相同，标记互相覆盖**无害**，写回由 revision 围栏挡住（已在代码注释里写明）。
处理的两条残留：
1. **marker 的 `at` 字段从未被读** → 已删（"没人读的字段会烂"），并在注释里说明为什么并发覆盖是无害的；
2. 若将来 key 格式变更，旧标记永不被清（挂载时可扫一次未知后缀的 key）——**记为技术债，不排期**。
不排期的一条：把失败消息推迟到恢复结束后"只报最终事实一次"。他判定为**观感优化而非正确性修复**（现在两条消息各自在发出时刻都是真的，反而更能说明发生了什么），而代价是把本轮钉在"最终文档 + 最终消息"上的十来个场景全部复核一遍。**建议不排期，除非将来有别的原因要动 `syncReport` 的结算时机。**
- `d0` **38 条**、注入 **6/6**、`verify` **12 步 ALL PASS**。

## P3-7 用户文档补两条用户可见行为 —— **已通过（MiniMax）**

- `docs/DETAIL.md` 的「The model list」一节补了两段，覆盖这三轮新增的、用户**看得见**的行为：
  1. **刷新有围栏，且可能拒绝执行**：抬起与写回之间有数秒窗口，别的写入方（第二个标签页、Models 页、脚本）可能落进来；面板按读到的 revision 写，文档动过就保留新的选择，并在消息里说清是哪一种结局；建立不了基线的刷新**如实说**而不是猜。另外**编辑字段会禁用按钮**，因为刷新写的是整个选择，否则会把未保存的勾选提交上去。
  2. **被中断的刷新会在之后自己收尾**：抬起是持久化写入，刷新中途关标签会把路由对所有模型开放且无人复原；面板在抬起**之前**把待恢复的选择记在本浏览器，选择回来后清除，并在**下次挂载**或**写回失败后立即**自行收尾；只在文档仍像它自己的抬起（选择为空且携带那次刷新的记号）时才动手，期间别人改过的选择绝不会被覆盖；浏览器拒绝存这条记录时**根本不抬起**，消息会说明，只重新读取目录。
- 两条都写成"用户看到什么"，不写机制名（`localStorage`、`revision` 这类只在必要处出现一次）；包体检查（`removed-name sweep` / `package shape`）仍全绿。
- `verify` **12 步 ALL PASS**；`d0` 38 条、注入 6/6。

### P3-7 修正（MiniMax 有条件通过）：三句"用户需要知道的事实"
1. **静默重试也可能失败** → 补"if that attempt fails too, the record stays until the panel is opened again"（原句读起来像"必然完成"）。
2. **空档期本身要说明** → **"Until then the route really is open to every model — reopening the panel is what puts the restriction back."** 这是**可操作**的信息：用户看到"怎么全开了"时，知道重开面板能修。此前文档只说了"关标签会开放给所有模型"然后说"稍后收尾"，容易读成"已经没事了"。
3. **结局去哪看** → 在刷新条目的开头补"Every outcome of a refresh appears in the status line at the top of the settings panel."
- 文案字符串本身仍**不列进文档**（会变、会过期，与"注释/文档漂移"同族风险）；文档只按**用户语义**描述三种结局。
- `verify` **12 步 ALL PASS**（`removed-name sweep` / `package shape` 仍绿，文档改动未引入包体问题）。

### P3-7 收口：第四种结局单列（MiniMax 核代码后要求）
他核了代码，指出文档里「cannot establish that baseline says so instead of guessing」**只覆盖了"读不到"那一支**，而两支行为**根本不同**：
- **基线读不到** → 直接 `return`，**不写**（文档可能停在 `[]`）；
- **`unchecked`** → 仍然**盲写**（带 `liveRevision`），报"未核对"。
所以后者必须让读者知道「**确实发生了一次写入**，可能覆盖了别人的改动」。已改成两句分开：
> A refresh that cannot read the document does not write at all and says so. When it can read the document but cannot tell whose the empty selection is, it says so and puts the selection back **without having checked** — that write may have replaced a change somebody made in the meantime.

另：我原本问"要不要给'编辑字段禁用按钮'补理由"——他指出现状**已有**该理由（`because a refresh writes the whole selection and would otherwise commit an unsaved tick`），我的提问前提是旧的。
- `verify` **12 步 ALL PASS**。

### 总复核（DSV4.1）：1 条 P1 + 1 处文档矛盾，均已修
- **P1（真缺陷，我方）**：静默重试**成功了**，最终播报却是"未能恢复"。`report` 由**已被后续步骤作废的输入**（第一次写回失败）算出，随后那句 `setStatus(report)` 又把重试成功时播出的 `syncRecovered` 覆盖掉。实测播报序列：`syncRecovered/info` → `synced · syncRestoreFailed/error`。
  **修法**：`finishPending` 返回结局（`'restored' | 'failed' | 'none'`），**静默路径不再自己播报**；调用方把重试结局合成进结算：`syncReport(recovered || restored?.ok === true, …)`，成功时补一个 `syncRecovered`。
  新断言 **`P3-6c the final word reflects the retry`**：最终一条消息不得含 `syncRestoreFailed`、tone 非 `error`、文档等于已存选择。反向验证：把结算输入改回 `restored?.ok === true` → 立刻红（`synced · syncRestoreFailed · syncRecovered`, error）。
- **文档矛盾（P1 级）**：`DETAIL.md` 第二段曾写"a selection somebody changed in the meantime is **never** overwritten"——代码支持不了（判据是"空数组 + token 匹配"，任何不动 token 的写入方都能满足）。已改成与第一段同强度：**以列表形式设置的选择**绝不会被覆盖；**把选择设为空且不动标记**的写入无法与自己的抬起区分，会被替换。判据是"这句话能不能被一条断言钉住"。
- **矩阵复核（他实跑 7 变体）**：v1–v5 与我预期一致；**变体 a（去掉"再验一次"）红了 9 条而不是我预期的 2 条**——因为每次抬起都会留标记，去掉再验后 `load()` 里的恢复会拿标记盲写，把目录场景的文档一起改掉。**"再验一次"是这些分支的共同承重墙**，我低估了它的覆盖面；变体 b 精确只红 `P3-6b`。
- **他也抓到一次撕裂读**：拷 `client.js` 做矩阵时拿到写入中的中间态（`d36e284a`），靠比对拷贝前后 sha256 发现。**读侧也需要 digest**——与写侧的 digest 打印是同一件事的两半。
- 他确认的三点：`finishPending` 自己 `describe()` 该保留（不变式是"围栏的 revision 必须来自做判定那次读"，不是 RPC 数）；静默路径播报方向对**但当时根本播不出来**（P1 已证），所以"推迟到结算只报一次"要等 P1 修好后才退化为观感优化；文档第二段需同强度。
- 现状：`d0` **39 条**、注入 **6/6**、`verify` **12 步 ALL PASS**。

### 收口确认：MiniMax + DSV4.1 均"可收口"，两条加固已落地
- **MiniMax**：digests 与握手 hash 完全一致；`d0` 38→（现 39）PASS、注入 6/6；回退矩阵四条各只打红自己的断言（R4 `P3-6b` 是"外科手术级"的单点）。他确认 P3-3 × P3-6 交界的收法、标记 × 围栏**不互相拆台**（标记记值、围栏记 revision，职责正交；两标签页共用 key 也安全）、文档口径与代码一致。
  → 他提的"计数守卫只认一种拼写"已在代码注释里写明：**拼写级，行为由 `P3-3b` 兜底**。
- **DSV4.1**：九变体矩阵在 `e329a805` 上重跑，`base` 0 FAIL、每个变异只红该红的；**P1 回退（`c-report-stale`）只红 `P3-6c` 一条**，独立复现了我的反向验证。
  → 两条加固已采纳：① `P3-6c` 里加 `TONES.has(lastTone)`，防止"裸字符串写进流里"导致配对读错而悄悄变绿（`TONES` 已定义为 `toneOf` 复用的集合）；② 在 P3-5 那两条"0 次写"的断言旁加注释，说明去掉再验会连带红掉七条刷新分支是**同一根承重墙的合法扩散**，免得后人误读成七个 bug。
- 他给的下次开工提示：**读侧也要 digest**（他拷 `client.js` 时拿到过写入中的撕裂读 `d36e284a`，靠比对拷贝前后 sha256 才发现）。我已有写侧打印；读侧我将采用"拷贝后立刻回打 sha256 并与源比对"。已写入记录。
- 现状：`d0` **39 条**、注入 **6/6**、`verify` **12 步 ALL PASS**。

## 收口（三家一致：可收口）

最终稳定版 hash（GLM-5.3-Flash Max 复核时点的同一组，我最后一次门禁输出与之逐位一致）：
```
client.js                                  e329a805dedf
probe/scripts/d0-client-render-smoke.mjs   1f3e125e8bb7
probe/scripts/d0-inject-check.mjs          fa036612f76d
```
最终门禁：`npm run verify` **12 步 ALL PASS**；`d0` **39 PASS / 0 FAIL**；注入 **6/6**。

三位评审的结论与各自的回退矩阵：
- **MiniMax-M4**：`可收口`。回退 R1–R4 各只打红自己的断言（R4 是单点）。确认 P3-3 × P3-6 交界收法正确、标记 × 围栏**职责正交不互相拆台**、文档口径与代码一致。
- **DeepSeek-V4.1-Flash Max**：`可收口`。九变体矩阵 `base` 0 FAIL；**P1 回退只红 `P3-6c` 一条**（独立复现我的负向）；确认 `finishPending` 自己 `describe()` 该保留（不变式：围栏的 revision 必须来自做判定那次读）。
- **GLM-5.3-Flash Max**：`可收口`。B / 窗口 A / P2-1 / P2-2 / P3-6 五条回退分别打红 1 / 8 / 6 / 1 / 1 条，**无“回退后全绿”的死断言**；并确认 S1/S2/S3/S4a/S4b **足以替代**他最初要求的 `when:'conflict'` / `when:'after-lift'` 两个 key（"我找不到第五个能落第三方写的时点"）。

三条非阻断备注（已处理或记录）：
1. GLM 指出 `syncRecovered` / `refreshUnsafe` 两条新文案在 `DETAIL.md` 里没点名 → **已补两句用户语义**；
2. 三人都提到"发信时引用了演进而非最终的 hash"→ 已把"以门禁输出的 digest 为准再发信"写进流程；
3. DSV4.1 的读侧 digest 提示（他拷文件时拿到过撕裂读）→ 记录为下次开工的第一条纪律。

### 本轮全程的教训（写给下一次）
- **夹具会骗人，五次**：展开删键删不掉、判据依赖对象字面量求值顺序、假 `useRef` 每次返回新对象、新参数忘进解构、锚点字符串漂移让负向静默 no-op。共同症状都是"断言通过，但测的是不存在的状态"。
- **顺序决定可恢复性**：`clearPending` 挪到写入之前，一次失败的恢复就把不可逆窗口重新打开；`report` 用首次失败结算，重试成功了却告诉用户"没能恢复"。两处都只是一个语句的位置。
- **计数类断言只能当绊线**：它抓"变多变少"，抓不到"搬走"；真正承重的是每个所有者的行为断言。
- **一个文件一个写者**：并行评审整份覆盖共享夹具时，增量会无声消失；digest 打印是这一条的止损。

### 收口登记（round 15）
最终证据（本轮重新跑，非引用旧值）：
```
npm run verify            12 步 ALL PASS
d0-client-render-smoke    39 PASS / 0 FAIL
d0-inject-check           6/6 注入被抓
client.js e329a805dedf / d0 1f3e125e8bb7 / injector fa036612f76d
```
三位评审（MiniMax-M4、GLM-5.3-Flash Max、DeepSeek-V4.1-Flash Max）均给出"可收口"。
本 goal 到此完成；未做的仅剩两条两家都建议不排期的技术债（`localStorage` key 后缀清理、失败消息结算时机）与已被两家判定不做的 `serviceTier` 逐回合覆盖。

## P4 会话在 Codex 应用里逐个出现 —— 已实现自动分组

- 根因：这里每一轮对话都跑在真实的 codex 线程上，而线程就是 Codex 应用会列出的会话。`thread/start` 只给了 `cwd` 和 `ephemeral`，没有任何归属信息，于是每个 DSH 会话都落在应用的主列表里。
- 实测三条可行路径（隔离 `CODEX_HOME` 里验证，未触碰用户真实状态）：
  | 手段 | 结果 |
  |---|---|
  | `thread/archive` | `archived=1` 写入成功，但 CLI 先卸载线程再回包，返回 `thread not found`，触发 SDK 的重复 reject（进程级 unhandled）→ **不采用** |
  | `threadSection/create` + `thread/section/move` | `threads.thread_section_id` 写入，重启后仍在 → **采用** |
  | 独立 `CODEX_HOME` | rollout 落独立目录，默认 home 0 污染，软链 `auth.json` 仍可登录 → 备选，未实现（`CodexAppServer.start` 硬编码 `process.env`，要用得先加 env 支持） |
- 实现：新增 `threadSection` 设置（默认 `DSH`，空字符串=不归组）。`openThread` 在 `thread/start` 后 **await** `fileThread`：`threadSection/list` 查重（`create` 同名**不幂等**，实测会造出两个 DSH 组）→ 缺失才 `create` → `thread/section/move`；组 id 按名字缓存。失败只记 debug，不影响 turn。
- 断言（`probe/scripts/9a-thread-filing-check.mjs`，读的是 CLI 自己的 `state_5.sqlite`，不是 RPC 回包）：
  ```
  PASS  one thread reached the state DB
  PASS  exactly one DSH group exists
  PASS  the thread carries a section id
  PASS  an unarchived route leaves the flag alone
  PASS  a second thread reached the state DB
  PASS  the group is reused, not duplicated
  PASS  both threads share one section id
  PASS  an empty section name files nothing
  ```
  负向验证：不调 `thread/section/move` → 3 条红。已作为第 7 步进门禁（约 5–17 s，取决于是否等完整回答；探针在首个 chunk 即退出）。
- 历史会话：`scripts/file-existing-threads.mjs`（默认 dry run，`--apply` 才动，按 `originator` 与可选 `--cwd` 筛选）。真实库里 `originator='codex_exec'` 未归档 49 条，其中约 39 条是本仓库探针留下的（`/private/tmp/dsh-hold-probe`、`probe/scratch` 等），不是读者的对话。
- 未覆盖/待确认：如果读者是在 **chatgpt.com 的 Codex 界面**而不是桌面应用里看到这些会话，那是账号级同步，本地分组与 `CODEX_HOME` 都影响不到，需要另想办法。

## P4 收尾：桌面应用已解决 + 开发期会话已清理

- 读者确认看到的是**桌面应用**，所以本地分组即可解决（网页/账号级同步的情况不在范围内）。
- 清理开发期探针留下的会话：`scripts/purge-probe-threads.mjs`（默认 dry run）。
  判据刻意窄：只认探针专用目录（`/private/tmp/dsh-hold-probe`、`dsh-review-longhold`、仓库 `probe/`）与 `/private/tmp` 下探针形状的标题；`User: …`、`你是独立…` 这类对话**一律不动**，哪怕它在探针目录里。
  实现要点：**rollout 文件与库行一起删**——CLI 会用 `sessions/` 下的文件重建索引，只删行会被扫回来，只删文件会留下空行。
  结果（实测）：
  ```
  codex_exec 线程  49 → 12（删 37）
  全库 threads     1364 → 1327
  探针目录残留     0
  保留的 12 条对话  rollout 文件全部在位（其中 4 条是 .jsonl.zst 压缩态）
  ```
- 两个维护脚本都进了包体允许清单：`file-existing-threads`（把历史线程归入分组）、`purge-probe-threads`（清探针会话）。`verify` **12 步 ALL PASS**。

## 升级兼容性检查（codex-cli 0.177.3 → 0.177.4）

- **版本**：`codex-cli 0.177.4`；`version guard` 报 `codex 0.177.4 at codex` / ok。插件不 import `@openai/codex` 的类型包（devDependencies 里没有），所以升级不会让类型与二进制脱节——它是纯 JSON-RPC 协议驱动，`clientInfo.version` 由 `codex --version` 运行时读出。
- **真实链路**（`probe/scripts/9b-upgrade-compat-check.mjs`，跑在真实 `$CODEX_HOME` 上）：
  ```
  PASS  app-server started  codex_exec/0.177.4 (Mac OS 27.2.1; arm64) dumb (codex_exec; 0.177.4)
  PASS  the turn reached a terminal frame  {"kind":"stop"}
  PASS  the turn ended normally  stop
  PASS  the answer arrived as a stream  3 chunk(s)
  PASS  the answer carried text  "COMPAT_OK"
  ```
- **归组落库**（读 `state_5.sqlite`，不看 RPC 回包）：
  ```
  PASS  the store gained exactly one thread
  PASS  the thread carries a section id  01a272a4-8ee4-…
  PASS  it is the DSH group, not another one
  PASS  the DSH group was not duplicated
  PASS  its rollout file exists
  ```
  查重 → 缺失才创建 → `thread/section/move` 的链路照旧，组没有重复。
- **RPC 存在性**：插件实际用到的 8 个方法在 0.177.4 的二进制里全部存在（`initialize`、`model/list`、`thread/start`、`thread/delete`、`thread/section/move`、`threadSection/create`、`turn/start`、`turn/interrupt`）。其中除 `turn/interrupt` 外都已真实调用过；`turn/interrupt` 另做了一次真实中断验证，返回 `{"ok":true,"r":{}}`。
- **门禁**：`npm run verify` **12 步 ALL PASS**（typecheck 384 / build 362 / version guard 55 / client render smoke 6072 / model policy 6141 / turn input 2856 / thread filing 5348 / client injection 42689 / rpc deadline 380 / settings live 2502 / removed-name sweep 20 / package shape 274 / digests 0）。
- **没有改动真实会话数据**：检查前 1327 条线程，检查后仍是 1327；本轮创建的 3 条测试线程逐条用 `--cleanup` 删掉（文件与库行一起），`thread_sections` 里只多了一个 `DSH` 组（首轮归组检查时创建，属正常配置状态）。
- 记录一处 API 细节：`CodexAppServer.request(method, params, signal, timeoutMs)` 的**第三参是 signal**，把毫秒数放第三位会在 `signal.addEventListener` 处抛 `TypeError`。探针踩过一次，已修正。

## 探针会话清理的真实障碍（第二轮，读者截图反馈"还能看到"）

第一轮清理报告"删了 37 条"，但读者在 Codex 应用里仍能看到。原因有三层，逐层查清：

1. **`thread/delete` 被 writer 锁挡住**：返回 `thread X already has an active writer`。锁来自正在运行的 codex 进程——DSH 插件的 app-server，以及 Codex 应用打开某个会话时建立的 `thread-writer-locks/<id>.lock`。我的删除脚本把这个错误 `catch` 掉了，只看"剩余行数"，于是**失败被读成成功**。
2. **"rows left: 0" 是假证据**：按一个不存在的 id 删除，计数同样是 0。清理分支必须先确认这一行存在，再删，再确认消失。
3. **应用显示的是自己的缓存**：`dsh_a` / `ZEBRA` / `Say your word` 那些线程在库里和 `sessions/`、`archived_sessions/` 里都已经是 0，应用仍列着它们——需要重启应用才会刷新。

最终处理：
- 6 条真残留（`User: hello` ×4、`Remember the number 41` ×2）先删 rollout 文件、再用 SQL 直接删行（RPC 被锁挡住时唯一可行），并清 `thread_read_receipts` 里的关联引用与残留 `.lock` 文件。备份在 `/tmp/state_5.backup.*.sqlite`。
- 结果：总线程 1331 → 1325，`codex_exec` 15 → 9，剩下 9 条全是读者的真实会话（归档审查 4、Operator-Squadron 1、DSH 里的 hi/guardian 4）。
- 工具修正：`9b --cleanup` 现在先校验行存在、并把 `thread/delete` 的拒绝原样打印；这是被"假成功"骗过一次之后加的。

### 教训
- **删除类操作的验证必须建立在"删前存在、删后消失"两侧**，只报"剩余 0"会在 id 打错或调用被拒时给出假绿。
- 判断一个线程是探针还是对话，不能只看标题前缀：真正的 DSH 会话带 `<system-reminder>`，探针没有；`User: hello` 这种裸标题正是探针（codex 自己读了 AGENTS.md）。

## P5 一个 DSH 会话在 Codex 里变成两个 thread —— 已修（resume 绑定）

- **现象**：读者一个 DSH 会话在 Codex 桌面应用里显示成两个会话（`01a272c2` 12:15、`01a27307` 13:30，间隔 75 分钟）。
- **根因**：`recycle()` 在空闲超过 `idleRecycleMinutes`（默认 10）时**删掉绑定**，下次 `state === undefined` → `openThread()` 新建。上下文不丢（`turnText` 在无绑定时发全量 transcript），但新线程首轮是冷的，**丢掉一次 prompt 前缀缓存**，且 Codex 里多一个会话。
- **实现**（读者批准的 A+B）：
  - `runTurn` 重构为**先绑定、后算载荷**：`emptyTurn` 前置（无话可说不得留下/恢复线程）→ `bindThread()` → `turnText(state)`。载荷永远对着"解析后的绑定"算，不靠失败分支手工重算。
  - `bindThread()`：绑定空闲超过 `idleRecycleMinutes` 时先 `thread/resume`（带 `excludeTurns: true`，不拉回历史）；成功则复用（`sentUserMessages`/`awaitingFirstTurn` **原样保留**）；失败记 warn 并 `openThread()` 回退，**不删旧线程**（那是读者在应用里的会话）。
  - `recycle()` 改为**纯内存上限**：只按 `maxThreads` 淘汰最久未用，且**跳过正在跑的会话**（`lastUsed` 只在 turn 开始时写，长 turn 期间它一直旧，否则会被别的会话的请求回收——这是评审指出、我原先没意识到的既有缺陷）。
  - 默认值 `idleRecycleMinutes` 10 → 60（`src/index.ts` 与读者 profile 两处）。
- **一度写错又改掉的设计**：最初用 `detached: boolean` 标记空闲条目。实测发现 `recycle()` 跳过 `running`，而**当前会话在 turn 开始时就在 `running` 里**，所以它永远不会被标记 → `thread/resume` 一次都不触发。改为直接用"空闲时长"判断，**删掉该字段**：少一个状态就少一类不一致。
- **断言**（`probe/scripts/9c-resume-binding-check.mjs`，19 条，全部读 `turn/start` 实际发出的 `input` 与 Map 状态）：
  ```
  PASS  one thread for the whole session  1 thread/start
  PASS  the idle binding was resumed  1 thread/resume
  PASS  resume does not pull the history back
  PASS  every turn used the same thread  thread-1
  PASS  the resumed turn carried only the new question
  PASS  a resume was attempted first  1
  PASS  the fallback started a second thread  2 thread/start
  PASS  the fresh thread received the whole transcript
  PASS  the old thread was not deleted — it is the reader's conversation
  PASS  the binding map never exceeds maxThreads  2
  PASS  the evicted binding did not resume  0 resume(s)
  PASS  a session mid-turn keeps its binding
  ```
- **负向验证**：① 永不 resume → 3 条红；② 回退时沿用旧计数（`awaitingFirstTurn` 强制 false）→ `the fresh thread received the whole transcript` 红，输入退化成 `"first question\n\nsecond question"`（正是丢掉 assistant 回答的那个缺陷）。
- `9c` 已进门禁（第 8 步）；`verify` **13 步 ALL PASS**。
- **未做（评审建议、需读者定）**：`maxThreads` 8 → 32（B 让绑定活得更久，8 更早触发淘汰）；把 `sessionId→threadId` 落盘以跨进程重启复用；`thread/turns/list` 核对 resume 后的消息数。

## P6 绑定持久化 + maxThreads 32 —— 已实现

读者批准三项：`maxThreads` 8→32（无负面影响）、绑定落盘、以及"恢复的计数要不要核对"。

### 1. `maxThreads` 8 → 32
只约束内存里的绑定表（每条约 200 字节，32 条 ≈ 6.4 KB），不约束并发（并发由 per-session 锁管）。CLI 侧线程本来就躺在 rollout 文件里，绑不绑都不占进程资源 —— **无负面影响**。`src/index.ts` 默认值与读者 profile 两处同时改。

### 2. 绑定落盘（`src/bindings.ts`）
- 文件：`~/.dsh/codex-cli-bindings.json`（插件状态放 harness home，不写 CLI 的目录）；`DSH_CODEXCLI_BINDINGS` 可覆盖（测试用）。
- 内容：`threadId` + `sentUserMessages` + `awaitingFirstTurn` + `lastUsed`，**不含任何对话内容**。
- 写入：临时文件 + `rename`（读者要么看到旧文件要么看到新文件）；每个 turn 结束后节流 1 秒合并写；插件卸载时再写一次。
- 读取：启动时 `loadBindings()` → `adapter.importBindings()`；**7 天未动的记录丢弃**；文件损坏/缺失一律当作"没有记录"（降级路径本来就正确）。
- 并发：两个 DSH 实例同时写，后者整体覆盖前者——代价是对方那些会话下次新建线程，与"文件不存在"同一条降级路径。
- **不引隐式依赖**：`@deepseek-ai/dsh-atomic-write` 只是传递依赖，没有加进 `package.json`，自己写了 20 行原子替换。

### 3. 恢复的计数要核对（读者问的第 3 点，我的建议：加，但只对恢复的绑定）
- 同进程内的 resume：计数是本进程记的，可靠，不核对。
- 从磁盘恢复的绑定：计数来自上一个进程，可能已不符 → 首次使用时调一次 `thread/turns/list`，数 `items[].type === 'userMessage'`。
- **不符时以线程为准修正计数，不重建线程**——比重建省一次冷启动。修正后 `awaitingFirstTurn` 在 `actual > 0` 时清掉。
- 实测形状：`thread/turns/list` 返回 `{ data: [{ items: [...] }] }`，`userMessage` 项即用户消息。

### 断言
`probe/scripts/9d-binding-persistence-check.mjs`（13 条）：
```
PASS  the binding reached the file  1 record(s)
PASS  it names the thread that was used  thread-1
PASS  a restart does not start a second thread  0 thread/start
PASS  it resumes the stored thread  1
PASS  and sends only the new question  "q2"
PASS  the restored count was checked once  1
PASS  the turn carried what the thread had not seen  "q4"
PASS  the thread was kept, not replaced
PASS  a month-old binding is dropped
PASS  a corrupt file is ignored, not thrown
PASS  a dead thread is replaced  1
PASS  and the replacement gets the whole transcript
PASS  the old thread is left alone
```
- **负向验证**：不核对恢复的计数 → 2 条红，且发送内容变成 `"q2\n\nq3\n\nq4"`——**重复了历史**，正是要防的缺陷。
- `9c`/`9d` 均进门禁（第 7、8 步）；`verify` **15 步 ALL PASS**。

### 未做
- 跨实例的绑定合并（现在后者覆盖前者）。
- `sentUserMessages` 与 `thread/turns/list` 的核对只在恢复时做，同进程内不重复核对。

### 遗留（读者已确认暂不处理）
- **跨实例绑定合并**：两个 DSH 实例（如 Desktop + `dsh web`）同时运行时，各自把整份绑定写进同一个文件，后者整体覆盖前者；被覆盖的会话下次新建线程（降级行为正确，不丢对话内容）。读者确认当前只开一个实例，**暂不处理**。要做的话是"读-改-写 + `<file>.lock` 独占创建，冲突时重读合并"，不是整体覆盖。
- 同进程内的计数核对（只在恢复时做一次）。

### P5/P6 三家验收（GLM-5.3-Flash 通过；DSV4.1 抓到分页缺陷；MiniMax 有条件通过）

**DSV4.1 抓到的真缺陷（已修）**：`countUserMessages` 只读**一页**，而 `thread/turns/list` 是分页的，且默认 `itemsView: 'summary'` 会裁剪 items。线程有 3 条用户消息、只数到 2 条 → 修正后下一轮把 q3 **重发**，读者可见的重复历史。
- 修法：`itemsView: 'full'` + 按 `nextCursor` 循环（50 页上限，无终界则返回 `undefined` 而**不覆盖**已记录的计数）。
- 夹具改为分页（3 条、每页 2 条、字符串 cursor），并断言 `每页都读了` 与 `每页都要了 full 视图`。
- 负向：只读一页 → `"q3\n\nq4"`（重复历史）；去掉 `itemsView` → 断言红。
- 实测形状：`limit` 不一定按预期切分（3 个 turn 可能合成 1 条），`itemsView: 'full'` 才拿到完整 items。

**GLM-Flash 抓到的测试缺陷（已修）**：9c 场景 4 是**恒真装饰**——`maxThreads: 1` 时只有两次查找，`recycle` 根本没进到 victim 选择循环，基线也 FAIL。改成**三会话压力形状**（slow mid-turn + other + third），负向（去掉 `running` 跳过）现在打红 `a session mid-turn keeps its binding: false`。断言同时放宽为"软上限"（`size <= 2`），因为 `recycle` 在 `openThread` 之前跑，第三个会话还没进 Map。

**MiniMax 的两条前提（已做）**：
- `FORMAT_VERSION = 1`：版本不匹配视为无记录（形状校验证明不了语义没变）。
- dispose 的 flush 标注 **best-effort**（异步 `saveBindings` 不保证落盘；代价只是一次多余对话）。

**DSV4.1 的其余三条（已做）**：
- **启动竞态**：`loadBindings()` 做成 promise，`bindThread` 开头 `await`，避免第一轮在恢复落地前就建新线程。
- **持久化上界**：`persist()` 写"载入记录 ∪ 实时 Map"——否则 Map 被 `maxThreads` 裁剪后，文件也被裁成同样条数，重启一次就永久丢掉 N−32 个绑定。
- **计数核对失败**：记一行 debug，保留已记录的计数而不是猜。

**GLM 注记 A（已做）**：`thread/resume` 返回的 id 与绑定的不同 → 抛错落入既有 catch（warn + 新建），不静默接受外来 id。

**语义对齐（GLM 指出）**：`idleRecycleMinutes` 现在**不回收任何东西**，只表示"空闲多久后重新挂载"。设置项标签改为「空闲后重新挂载（分钟）」/「Re-attach after idle (minutes)」，`DETAIL.md` 里两处陈旧值（10/8）与 yaml 示例（10/8）同步改为 60/32。

- `9c` 19 条、`9d` 15 条、`verify` **15 步 ALL PASS**。

## P7 权限与工作目录没有跟随会话 —— 已修

读者指示："按原始 motivation 驱动，设置为 danger-full-access 就给 codex 完全的权限，不用设置其他边界。"

### 两个实测出来的缺陷
| 缺陷 | 证据 | 后果 |
|---|---|---|
| `sandbox` 硬编码 `read-only` | `openThread` 里的字面量 | 读者在 DSH 里选的三档**全部无效**；模型却从 runtime-context 读到 `Current DSH file policy: workspace-write`，**被告知能写、实际不能写** |
| `cwd` 落到 `process.cwd()` | 数据库实测：真实 DSH 会话的 codex cwd = `/Users/zbw/.dsh/profiles/desktop` | codex 被钉在 DSH 的**配置目录**，看不到用户项目；`workspace-write` 下还能改 `cordis.patch.yml`——**能改坏 DSH 自己** |

### 实现
- `runtime.sessionSurface(sessionId)` 一次返回 `{ mode, cwd }`，来源是 DSH 的 `ctx.sandboxPolicy.resolve({ session })`：`.mode` 与 **`.workspaceRoot`**。后者就是会话自己的工作目录——DSH 自己的实现是 `workingDirectory?.get(session) ?? session.header.cwd`，**与它同源**。
- `thread/start` 与 `turn/start` **两处**都用它（per-turn cwd 会持久接管线程目录，worktree 跟随因此顺带修好）。
- **绑定记 `cwd` 与 `mode`**；两者任一变化 → **`thread/resume` 带上新的 `cwd`/`sandbox`**（协议里 `ThreadResumeParams` 有这两个字段）。选 resume 而不是新建：`thread/start` 把写根和策略钉死在线程创建时，只改 `turn/start.cwd` 会变成"模型看着新目录、沙箱只放行旧目录"；而每变一次就新建，会在 Codex 应用里留下多个会话（正是 P5 要修的）。
- `approvalPolicy` 保持 `never`：codex 的审批弹窗在 DSH 界面里**没有表面可答**，`on-request` 会挂到 deadline。

### 一处实现被评审纠正
我最初在 mode/cwd 变化时**直接重建线程**（立即生效，但多一个会话）。GLM-Flash 指出正确形状是 `resume` 带 `sandbox`——保留线程且立即生效。已改。

### 断言
`probe/scripts/9e-session-surface-check.mjs`（14 条，读 `thread/start` / `turn/start` / `thread/resume` 的实际参数）：
```
PASS  the thread starts in the session directory
PASS  and every turn repeats it, so a moved directory follows
PASS  a moved session keeps its thread  1 thread/start
PASS  and reattaches it in the new directory  /work/two
PASS  the new turn names that directory  /work/two
PASS  without a session directory the deployment one is used
PASS  the "read-only" / "workspace-write" / "danger-full-access" policy reaches the wire unchanged
PASS  a session whose policy cannot be read gets the narrowest surface  read-only
PASS  the tightened session reattached  1
PASS  and the new policy went with it, so a tightened mode cannot linger  read-only
PASS  the directory went with it too  /work
PASS  every mode never asks for approval this surface cannot answer
```
- **负向**：① cwd 回退到部署目录 → 红；② sandbox 硬编码 read-only → 2 红；③ 不做 cwd/mode 比对 → 3 红。
- **夹具骗过两次**（已记）：① `cwd: directory` 在创建时捕获快照，改外部变量不生效；② 第二次 turn 只带 1 条消息，`sentUserMessages` 使增量为空 → 走 `rebuild` 分支新建线程，导致"2 次 thread/start"是 rebuild 造成的、与 cwd 比对无关。
- `9e` 已进门禁（第 9 步）；`verify` **16 步 ALL PASS**。

### 评审复核后补的两条断言（GLM-Flash）
- **放宽方向**（`read-only` → `workspace-write`）：它的失败模式与收紧不同——resume 被忽略时读者以为权限已开、模型仍报只读，正是本轮要消灭的"说的和做的不一致"的镜像。
- **目录与档位同轮双变**：钉住两个 override 参数共存于同一次 resume。
- 补后 `9e` **18 条**；负向（resume 只带 cwd 不带 sandbox）→ 收紧/放宽/双变**三条全红**。

### DETAIL 写入的六条语义
三档跟随会话 / codex 工具在 DSH 之外执行与记录（含"完全权限可读 `~/.codex/auth.json` 且内容随对话出网"）/ `workspace-write` 含 `/tmp` 与 `$TMPDIR` / 切档在下次重连生效（含"中断再发以立即生效"的可操作动作）/ 策略不可读时降为只读 / 无会话调用工作在部署目录。

### 真实链路验证（读者在 DSH 里实测）
选「完全权限」后发一条 prompt，模型实际执行：

| 检查项 | 结果 |
|---|---|
| 工作目录 | `pwd` = `/Users/zbw/Developer/dsh-provider-codexcli` ✅（修复前是 `~/.dsh/profiles/desktop`） |
| 工作区内写 | `codex-perm-probe.txt` 落盘，`cat` 回读一致 ✅ |
| 越界写（完全权限的判据） | `/tmp/codex-perm-probe.txt` 落盘成功 ✅ |
| 磁盘核实 | 两个文件由我独立 `ls`/`cat` 确认，**不是采信模型的自述** ✅ |
| 是否多出会话 | 总线程数仍为 9，未出现"一个会话变多个" ✅ |

数据库里可见修复前后的分界：新 thread `01a273b8-a098` 的 `cwd` 是项目目录，此前三条都是 `~/.dsh/profiles/desktop`。**P7 收口。**

### 已由读者决定
- **`workspace-write` 保留 `/tmp` 与 `$TMPDIR`**：读者确认"符合权限要求"。理由记录在案——只能写会话目录、连临时文件都写不了的写档用处有限；且 DSH 自己的文案也预留了"临时区可能可写"。这不是遗漏，是该档位的语义。

### 仍待确认（评审给出、未实施）
- 切档后的**当前 turn** 仍用旧档（收紧滞后最长 = `idleRecycleMinutes`）。
- 服务类型缺失：`dsh-sandbox-policy` 与 `dsh-working-directory` 的 `package.json` 都声明 `types: lib/types/index.d.ts`，但**文件不存在**。两个都用 `ctx.get()` + 本地最小接口读取。

## P8 设置面板精简 + 状态文案 —— 已实现

读者要求："文案直接说能干什么，不说不能干什么"；路由卡片改为「Codex CLI 能力已接入」；无实际作用的配置项隐藏；`codexBin` 补非标准安装提示；**功能没打通时显示「未生效」**。

### 面板现在只剩两项可操作的东西
`codexBin`（+ 提示"用 nvm、Homebrew 或 pnpm 安装时，填 `which codex` 的完整路径"）与模型勾选。

**隐藏四项**（面板不渲染，配置文件仍可配）：`cwd`、`modelCacheTtlMinutes`、`idleRecycleMinutes`、`maxThreads`。理由：
- `cwd` 已被会话目录取代，正常会话里改它**完全无效**——一个 99% 不生效的控件比没有更糟（改了没反应会被当 bug）
- 其余三项是调参，默认值够用

路由卡片下一行脚注指向配置文件，配合已有的"打开配置文件"按钮。

### 标题四态（不是三态）
| 状态 | 标题 |
|---|---|
| 加载中 | 正在检测 Codex CLI… |
| 目录读取失败或 CLI 报 0 个模型，且**非刷新中**、**models 面存在** | Codex CLI 能力未生效 |
| 目录读取失败但**正在刷新**，或 **models 面缺失** | 暂时无法确认 Codex CLI 状态 |
| 有模型 | Codex CLI 能力已接入 |

第四档来自 DSV4.1：**把 `failed` 一律读成"未生效"是用弱证据下强结论**——刷新过程中的瞬时失败、或 DSH 侧 models 服务缺失（与这条路由无关），都不该算路由故障。

`routeIdsKey === ''`（没有任何路由）也判为"未生效"，否则目录加载器会提前返回，标题永远停在"正在检测"。

### intro 保留一句定位
「这是一条聊天路由：OpenAI 模型作答，不调用 Codex 自带的工具。」
MiniMax 指出：新标题「能力已接入」字面读起来更像"CLI 的能力接进来了"，读者可能据此以为 Codex 的工具可用。这句放在面板 intro（我们自己的元素），不算"卡片上的其他说明"。

### 断言
- 删除因隐藏而变成死代码的 `Num` 组件
- 控件数 8 → **4**（三处硬编码同步）；新增「隐藏字段必须真的消失」
- 新增 `catalogue` 注入 seam + **六个标题 fixture**：pending / failed / ready-空 / ready-有 / failed-但刷新中 / 无 routes
- 新增「空选择不是故障」：`models: []` ≠ 未生效（`[]` 的语义是"全部可用"）
- **负向**：① `failed` 一律读成 broken（不分 refreshing）→ `routesUnknown` 那条红；② 忽略空 routes → `routesBroken` 那条红
- **夹具骗了两次**（累计第 8 次）：① `headingFor` 直接调组件、绕过 `hookOverrides`，注入无效；② `routes`/`models` 放在 snapshot 顶层而非 `value` 下，"空选择"那条 PASS 是巧合
- `verify` **16 步 ALL PASS**

### 评审指出的、尚未处理的一项
`models: []` 的语义是"全部可用"（`adapter.ts` 里 `enabled.length === 0` 即不过滤）。所以**用户想"暂时关掉所有模型"时，取消全部勾选会塌回全开**，且没有提示。这是行为问题不是文案问题，列为后续。

### P8 追加：一个被推翻的既有设计决定（评审指出、已改）

GLM-Flash 发现一个**漏报**：`listModels` 里有一条 fallback——CLI 报不出模型时，用设置里勾选的 id 顶上，**永不抛错**。后果是 CLI 全坏、而用户勾了模型时，面板仍显示"已接入"，实际每轮都失败。

原设计（本轮之前我自己写的）的理由写在注释里："零模型的 group 会被选择器丢掉，读者就看不到原因了"。这个理由**部分成立**（路由消失确实降低可发现性），但它换来的代价更糟：**显示可用的坏路由**。

改动：`catalog.current().length === 0`（CLI 从未成功）时抛 `LlmError`，让 DSH 的 `failures` 通道接住；路由从选择器消失，而**设置面板仍会打开并显示"未生效"**——可发现性并没有丢，只是换了地方。

`e0-model-policy-check` 里两条断言编码了旧设计（"a dead child still lists the configured ids"、"an empty answer is the honest one"），已改为断言抛错，理由写进注释。

### P8 追加：`codexBin` 的长提示挪出 placeholder

原提示 68 字符，而输入框单行 32px 高——placeholder 会被截断，而且**一旦填过内容就永久消失**。改为：placeholder 只留"留空则使用 PATH 上的 codex"，完整指引（nvm/Homebrew/pnpm → `which codex` 的完整路径）放在 label 下方的常驻小字。

### P8 追加：死键清理

面板撤下 `tools`/`tier`/`on`/`off`/`routesNote` 后，这五个文案键零引用，已删除（`removed-name sweep` 会拿残留开刀，提前清掉）。

### P8 追加：模型行与选择器同名

读者指出：设置面板显示 `gpt-6.3-astra`，而对话框的模型选择器显示 `GPT-6.3-Astra`。

查明：CLI 的 `model/list` 报 `{ id: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra' }`，`catalog.ts` 也正确地把 `displayName` 存成 `name`——**数据一直是对的**，问题在面板：它把 `model.id` 放在前面（代码字体），而 `name` 因为 `nameIsRedundant`（归一化后相同）被判为冗余隐藏了。

改动：主显示改成 `model.name`，与选择器一致；`id` 只在它说出了 name 没说出的东西时才作为次要信息跟在后面（代码字体、弱色）。`aria-label` 仍用 id，无障碍名称不变。

连带：`d0` 里"每个模型的 id 都出现"改判"name 或 id 任一出现"——原意是"每个模型有且只有一行"，绑定具体字段会让正确渲染失败。

## 第二轮 Step 1：P0-1 三个取消窗口、成功后才提交、延迟删除

- **取消窗口一**：`turn/start` 响应已回来、abort 已发生、监听尚未安装。`signal.aborted` 不会补发事件，原实现会等空闲超时；现在拿到 id 并安装监听后立即复查并触发中断。
- **取消窗口二**：`turn/start` 已写出但响应未回，turnId 未知。用户 signal 不再交给传输层取消请求关联；保留 10s deadline。取消后如果 deadline 到达仍无响应，只删除本会话绑定，**不停止共享 child**；迟到的响应带着 id 到达时再发 `turn/interrupt`。普通未取消的超时仍按原路径停止 child。
- **取消窗口三**：中断已发但 CLI 不回终帧。abort 后最多再等 `min(idleTimeoutMs, 1000ms)`，停止继续交付积压 delta，最终报 `ABORTED`，不再退化成 `TIMEOUT`。`turn/interrupt` 至多一次，listener 归零；迟到清理受 app-server 60 秒 RPC 上限约束，无响应时只能保证本地有界退出和其他会话存活，不能宣称远端执行已停止。
- **成功才提交**：`turn/start` 被接受只把当前绑定标 `dirty`，不更新 `sentUserMessages/awaitingFirstTurn/lastTurnId/lastUsed`，不通知持久化、不删旧线程；只有 `turn/completed=completed` 且非空文本的 `block-end/usage/finish` 全部交付后才提交。取消后即使 CLI 报 completed、以及 `finish` yield 之后才 abort，都不提交、不删除；失败/提前离开保持 dirty，下一轮优先全量重建。
- **候选与已提交分离**：`ThreadState.committed` 保存最后一次成功快照；`exportBindings()` 只导出 committed，从未成功提交或 dirty 候选不会在别的会话保存/卸载时被持久化。`eligibleForDeletion` 只对成功提交的线程为真；失败、畸形响应、恢复/不可核验线程不进入自动删除，之前已验证的 superseded 可跨失败保留到替代成功时再删并去重。
- **畸形响应**：`turn/start` 返回 null 或缺少 `turn.id` 都标 dirty + `MALFORMED_RESPONSE`，下一轮重建并保留不可核验旧线程；`ensureAlive` 失败同样标 dirty。
- **断言**：p0 扩到 13 场景 / 20 条；f0 扩到 67 条，含两条取消提交负例、共享 child 并发 B、迟到 id 中断、malformed null、连续失败不导出、finish yield 后取消、consumer 提前离开。旧 HEAD 对照确认新断言红。新增真实 CLI snapshot `probe/scripts/i1-abort-cleanup-check.mjs`（隔离 CODEX_HOME，ephemeral）：无 turnId/错 id 都是协议拒绝，迟到 id 能中断，共享 child 第二线程 completed，child 仍 running。
- **复审**：GPT-6.3-Astra Max 子 agent 经过三轮审核，最终 PASS；全量 verify 仅保留未提交 lib 与已知版本守卫红项。

## 第二轮已完成提交索引（Step 2A 补记）

下面这些在第一轮评审之后已经完成，交接文档有逐项说明；这里补上验收索引，避免 FIX-LOG 只记录旧轮次和本轮 Step 1：

| commit | 修复 | 钉住行为的检查 |
|---|---|---|
| `86a411d` | 出厂 `idleRecycleMinutes/maxThreads` 由 10/8 改为 60/32 | `factory defaults match the schema`；本轮 Step 2A 改为读取编译后的 `Config` 元数据并 fail-closed。 |
| `dbd0140` | 空白 `codexBin` 发 `unset`、宿主空白回退 PATH；字典去重与英文字典无 CJK | `empty config check`（Step 2A 改为行为测试）；`locale check`；`d0` 新空白保存断言。 |
| `6db843b` | 通知订阅移到 `turn/start` 前；早期帧缓存并按 turn id 回放 | `p0` 的早期 delta/快失败/错回合；Step 1 又补了取消清理与提交时机。 |
| `0dcc9d1` | completion 后的迟到 delta 不再拼进答案 | `p0` 迟到 delta 断言。 |
| `abbab85` | 看门狗只计本线程活动；completion 结果一旦确定不再改写；空文本中断报 ABORTED | `p0` 邻居/广播、二次 completion、中断断言。 |
| `4fd6a76` | 只加注释：多 agentMessage item 时 `item/completed` 是未来自愈路径 | 无行为变更；本轮不把它计作修复。 |
| `3212fff` | P0-1 收口：订阅 finally、严格线程/ turn 过滤、严格 turn.id、`done` 合并、夹具补字段、ASAR 读取 | `p0`（Step 1 前 14 条，现 20 条）及五个夹具；Step 1 的三轮复核进一步补全。 |

Step 2A 还更新了 `README.md` 的 `verify` 步数（17→21）、`probe/README.md` 的 gate 说明（12 个探针脚本在 verify 中），并将 `check-defaults`/`i0` 换成行为检查：`check-defaults` 使用显式 devDependency `yaml` 解析 patch，按 id/name 定位唯一目标行，读取编译后 `Config.dict` 的 `meta.default`；负向验证覆盖改值、删键、带引号、重复键、`1e3` 额外键、前置其他插件配置和缺空格坏 YAML，均退出 1。`d0` 对空白 `codexBin` 实测只提交一次且完整操作严格等于 `{op:'unset',path:['codexBin']}`（多 path 项也会红），并把默认 `client.js` 定位改为相对脚本自身路径；`g0` 用空白 `codexBin` 实跑真实 apply，且把 binding 状态隔离到临时文件。破坏宿主解析器后 `i0` 与 `g0` 激活均变红。

## 第二轮 Step 2B：协议 schema 锚定、Ajv 校验、9e 去假绿

- **外部 anchor**：新增 `probe/codex-schema.anchor.json`（不改生成目录），记录 codex `0.177.4`、两个生成目录的文件数与按相对路径排序后的稳定摘要：`codex-schema` 495 个、`app-server-ts` 817 个（共 1312）。`scripts/lib/codex-anchor.mjs` 实现目录计算/核验；`check-versions` 精确比较 `codex --version` 与 anchor 版本，并核验两个目录，新增/缺失/改内容都失败。负向实测：临时增加文件、改内容、删文件、假 codex 0.177.3 分别产生对应错误。
- **统一 CLI 来源**：`scripts/lib/codex-bin.mjs` 统一 `CODEX_BIN`（兼容旧 `PROBE_CODEX_BIN`）；版本守卫、e0、g0、9a、b0、i1 改为该来源；e0/b0/i1 的 clientVersion 对齐 0.177.4。
- **Ajv 门禁**：显式 devDependency `ajv@^8.20.0`（已键级加入 package.json 与 lock 根）；`scripts/lib/codex-schema.mjs` 读取自包含的 `codex_app_server_protocol.v2.schemas.json`，`strict:false`、`validateFormats:false`，并做顶层允许键校验、SandboxPolicy 按分支允许键检查（同时接入请求里的 `params.sandboxPolicy`，不只是直接调用）、permissions 与 sandbox/sandboxPolicy 互斥检查；未知请求/未豁免通知默认报错，`transport/closed` 与已知忽略广播显式列在豁免集合；响应映射含 thread/start、thread/resume、thread/turns/list、turn/start 等，未知响应方法默认报错。新增 `scripts/check-codex-schema.mjs` 进入 verify（21→22 步，README 已更新）：正向覆盖 adapter 实际请求、响应、消费通知和三种 SandboxPolicy；负向覆盖缺 turn.id、缺 itemId、顶层 stray turnId、拼错 turn/start 字段、非数组 input、未知请求方法、permissions 同传、嵌套 sandboxPolicy 拼错、未知 SandboxPolicy 字段、缺 willRetry、最小 thread/start 响应、畸形 thread/resume 响应、未知响应方法，全部被拒。
- **探针读 schema**：p0/f0/9c/9d/9e/h0 的假 server 对实际 adapter 发出的请求、关键响应（thread/start、thread/resume、turn/start、thread/turns/list 等）和夹具通知调用同一校验器；共享 `scripts/lib/codex-fixtures.mjs` 提供 schema 合法的 ThreadStart/Resume 响应。校验失败独立累计到各探针退出码，不因业务异常被吞。夹具同步修正：delta 补必填 `itemId`，error 改成 `{threadId,turnId,willRetry,error:{message}}`，去掉 completion 顶层多余的 `turnId`，turn/start 响应补 `status/items`，9d 的 turns/list 补合法 Turn/ThreadItem。p0 场景 10 是唯一显式绕过的负例：故意发送缺 turn.id 的 completion 以测试 adapter 自身拒绝，其余通知全部校验。负向实测删 p0 `itemId` exit 1、9c 给 resume 注入 `cwdx` 后业务容错仍 exit 1、9e 注入嵌套 sandboxPolicy 拼错 exit 1、9e resume 响应注入坏 approvalPolicy/turns exit 1。
- **9e 去假绿**：文件头与场景 2/6/6b/6c 的标签改成明确的 wire-shape（“does not create another thread / carries … on the wire”），注明真实 0.177.4 在**热线程**上忽略 resume 的 cwd/sandbox（冷进程留 Step 2C 实验），stub 成功不等于边界生效；真正的每轮边界留到 P0-3（Step 3）用真实探针验证。
- 证据：schema gate ALL PASS；p0/f0/9c/9d/9e/h0 ALL PASS；anchor 负向与 fake codex 版本负向均红。全量 verify 除未提交 lib 与 version guard 已知红项外全绿。

## 第二轮 Step 2C：P0-3 策略矩阵、resume 与 settings/update 实验

- 新增真实 CLI snapshot `probe/scripts/i2-policy-matrix-check.mjs`：隔离 `CODEX_HOME`（只软链 `auth.json`），用 `command/exec`（schema 说明其 `sandboxPolicy` 与 thread/turn 执行同形）跑真实 shell、外部 marker 文件与本地 HTTP server。18 个 arm 全部 PASS，结果在 `probe/evidence/policy-matrix-0.177.4.json`。
  - 宿主 config（network on、exclude temp true、extra root）在省略对象时生效；裸 `{type:'workspaceWrite'}` 与显式 chosen object 都关闭 config 的 extra root/network，但把 `/tmp` 与 app-server 继承的 `$TMPDIR` 开放；显式 exclude 两项分别确实关闭对应临时区；显式 `writableRoots` 会加入指定 extra root；readOnly 对象全部拒绝。
  - arm 4 已取到：config `network_access=false` 时对象 `networkAccess:true` 仍能访问本地 HTTP；config false 的 omitted policy 不能。
  - named profile：`[permissions.probe-readonly] extends=":read-only"` + `default_permissions` 被 `permissionProfile/list` 列出；省略 policy 时按只读 profile 执行；显式 `sandboxPolicy` 覆盖它；`permissionProfile` 与 `sandboxPolicy` 同传被 CLI 拒绝；`thread/start` 显式 sandbox 也压过默认 profile（activePermissionProfile=null）。
  - 自定义 `$TMPDIR` 只有作为 app-server 继承环境时才被临时区规则接受；per-command env 覆写不会把它变成 allowlisted temp root，报告中已注明。
- 新增真实 CLI snapshot `probe/scripts/i3-resume-settings-check.mjs`：用真实模型回合 + 外部 marker 文件验证执行边界，结果在 `probe/evidence/resume-settings-0.177.4.json`，12 条记录（含两个 seed 回合）全 PASS。
  - **热线程未 unsubscribe 时** `thread/resume {cwd:B,sandbox:readOnly}` 返回并保留 A/danger，下一回合仍从 A 写 A、B。
  - `thread/unsubscribe` 返回 `unsubscribed`，`thread/loaded/list` 仍含 threadId，但之后 `thread/resume` 实际变为 B/readOnly 且下一回合写被拒；cold-process resume 同样生效。因此“resume 一律忽略”与“loaded list 有记录所以没卸载”都不成立；准确结论是：仍 attached 未退订的热 resume 被忽略，退订后/冷进程 resume 会应用。当前 adapter 不调用 unsubscribe，所以其 idle resume 属于被忽略路径；每轮 `cwd + sandboxPolicy` 仍应实施，但 9e/文档只能准确描述热线程 case。
  - `thread/settings/update {cwd:B,sandboxPolicy:dangerFullAccess}` 返回 `{}`，发出 `thread/settings/updated`（threadSettings.cwd=B、sandboxPolicy=danger），`thread/read` cwd=B，下一回合实际写 A、B；说明该只出现在 JSON schema 的方法真实可用可作为可选读回/更新路径，但 v0.1.0 仍按 per-turn 方案不依赖它。
- 新增真实 turn/start 快照 `probe/scripts/i4-turn-policy-check.mjs`（16 个 arm 全 PASS，`probe/evidence/turn-policy-0.177.4.json`），每个结果都按 threadId/turnId/脚本路径匹配真实 `commandExecution` item，并核对 status=completed、exitCode=0、实际 cwd、aggregatedOutput 和外部 marker，不依赖模型自述：
  - 同线程五轮：danger → readOnly → 省略 → danger → 省略，写权限分别 OK/DENY/DENY/OK/OK，复现原粘性实验并入库。
  - 真实 turn 的 chosen object 在 config 有 extra `writable_roots` 且未带 runtime roots 时，inside OK 但 **extra 仍可写**；加上 `runtimeWorkspaceRoots:[work]` 后 inside OK、extra DENY、network DENY、`/tmp`/`$TMPDIR` OK；networkAccess:true 时 network OK。`writableRoots:[]` 清不掉线程的 runtime roots；`runtimeWorkspaceRoots:null/[]` 也不恢复 cwd root。**Step 3 必须每轮同时发送 `runtimeWorkspaceRoots:[cwd]`**，否则额外根残留会绕过只靠 cwd+sandboxPolicy 的边界。
  - thread start 带 runtimeWorkspaceRoots[extra] 与 environments(local,roots[extra])：未替换时 inside DENY/extra OK；显式 `runtimeWorkspaceRoots:[work]` 后 inside OK/extra DENY；同时重置 environment roots 为 work 也保持窄边界；`runtimeWorkspaceRoots:null` 保留 extra（inside DENY/extra OK），`[]` 使 cwd 与 extra 都不可写（inside DENY/extra DENY）。
  - 真实 turn 在 default_permissions=probe-readonly 时，thread/start 省略 sandbox 后 activePermissionProfile.id=probe-readonly、sandbox=readOnly，基线真实 turn 全 DENY；随后显式 workspaceWrite policy+`runtimeWorkspaceRoots:[work]` 变为 inside OK、extra/outside/network DENY，证明显式 per-turn 策略压过仍 active 的 named default profile。
- 报告：`probe/REPORT-policy-matrix-round2.md`；三份脱敏证据均实际读取 CLI 版本并与 anchor（0.177.4）比较，错版本时在启动任何真实 server/模型回合前退出（假 0.177.3 wrapper 实测三脚本均 exit1、results=[]）；失败错误/模型文本按临时根路径 `<root>` 脱敏；grep 无 /Users 路径/auth/Bearer。i2 18 条、i3 12 条、i4 16 条唯一记录，全 failed=0。

## 第二轮 Step 3：P0-3 每轮策略、runtime roots 与 fail-visible

- `src/adapter.ts`：
  - 新增 `resolveSurface(options)`：无 session 时只读使用配置 cwd；有 session 时必须从 DSH 取得 mode+cwd，缺失/null/服务抛错、未知 mode、空/空白/相对/含 NUL 的 cwd 都在任何 RPC 前抛 `INVALID_REQUEST`，不再回退部署目录或沿用上一轮权限；sessionless 配置 cwd 无效同样拒绝。`stream` 在 `ensureServer` 之前完成非空请求与 surface 校验，冷启动前坏输入不会拉起 child。
  - `thread/start` 与每个 `turn/start` 都发送 `runtimeWorkspaceRoots:[cwd]`；`thread/start` 初始 sandbox 仍用 mode 字符串；每个 `turn/start` 额外发送 `approvalPolicy:'never'` 与完整 `sandboxPolicy`：readOnly `{type:'readOnly',networkAccess:false}`；workspaceWrite `{type:'workspaceWrite',writableRoots:[],networkAccess:false,excludeSlashTmp:false,excludeTmpdirEnvVar:false}`；dangerFullAccess `{type:'dangerFullAccess'}`，从不与 permissions 同传。
  - `bindThread` 删除 moved/cwd/mode 比较和 resume 的 cwd/sandbox 刷新；resume 只发 `{threadId,excludeTurns:true}`。每轮策略与目录来自本轮 `resolveSurface`，原地移动/收紧/放宽无需另开线程或等 idle。
  - thread/start 与 thread/resume 响应检查 `activePermissionProfile`：缺省/null 与内置 id（`:read-only`/`:workspace`/`:danger-full-access`）接受；用户自定义/未知 id 抛 `UnsupportedProfileError`（code INVALID_CONFIG，属于不可重试错误，不在 route 的 `['SERVER','TIMEOUT','TRANSPORT']` 重试集），resume 路径显式重抛，不落入“resume 失败→新建线程”的宽容分支。
  - v1 持久化字段 `cwd`/`mode` 暂只保留给 Step 4 迁移前兼容，每轮执行不再读取；`countUserMessages` 与恢复校验留给 Step 4 的 v2 替代。
- `probe/scripts/9e-session-surface-check.mjs` 重写为 Step 3 wire 门禁，58 条 PASS：三模式完整策略/roots/approval/model/无 permissions；同 session 连续移动 readOnly→workspaceWrite→dangerFullAccess 只开 1 thread、0 resume 且每轮 payload 更新；同目录完整历史 danger→read-only→read-only 共 3 轮、同 threadId、后两轮完整相同 read-only payload（含 cwd/roots/approval）；sessionless 只读部署目录；missing/null/服务抛 SANDBOX_INVALID_ROOT/unknown mode/空/空白/相对/NUL cwd/invalid sessionless cwd 全部在 ensureServer 与任何 RPC 前拒绝；full-access 后 surface 消失不会保留旧权限；内置 profile 接受、thread/start 与 resume 的未知 profile fail-visible 为 INVALID_CONFIG 且不在重试集；idle resume 参数 deep-equal `{threadId,excludeTurns:true}`，下一轮 payload 仍带新策略。
- 其他探针适配新 D3：9a/9c/9d/h0 与 f0 的 runtime 夹具显式提供 read-only sessionSurface（f0 的 cwd 场景改读 live `workingDirectory`），g0 的 fake inject scope 补 sessions + sandboxPolicy.resolve stub，不再依赖旧的部署目录 fallback；e0/9b 等无 session 或只读目录路径未改。
- 新增真实 CLI 端到端回归 `probe/scripts/i5-adapter-switch-check.mjs`：真实 `CodexChatAdapter` 驱动真实 app-server，隔离 CODEX_HOME；首轮 prompt/assistant 原文进入第二轮完整历史，两轮 finish 均为 stop、返回同一非空 threadId 与不同 turnId，按 threadId+turnId+scriptPath 匹配真实 commandExecution；首轮 A/workspace-write 写 A 成功且 B 拒绝，第二轮 surface 移到 B 后写 B 成功且旧 A 根拒绝，外部 marker 同步；`server.stop()` 在 finally 中执行。证据 `probe/evidence/adapter-switch-0.177.4.json`（2/2，CLI/anchor 0.177.4，failed=0）。
- 负向验证（临时注入 lib/adapter.js，跑 9e 后恢复）：turn 的 `runtimeWorkspaceRoots` 改成 `[]` → 13 条 FAIL；workspaceWrite networkAccess 改 true → 2 条 FAIL；删除 turn/start 的 `sandboxPolicy` 字段 → 11 条 FAIL；resume `excludeTurns` 改 false → 1 条 FAIL；去掉 thread/start profile 检查 → 2 条 FAIL；均 exit1。
- 文档：README/DETAIL 更新为 DSH 唯一权威、每轮完整策略与 `[cwd]` runtime roots、workspace-write 的 /tmp+$TMPDIR/无网络/无额外根、可扩权与收窄说明、未知/缺失 surface fail-visible、下一回合生效而非 reattach。
- 验证：全量 `verify` 22 步中 20 绿，仅余已知 `built output is current`（未提交）与 `version guard`（rc.1 类型包 vs rc.2 桌面运行时，留 Step 5）。
- GPT-6.3-Astra Max 复审 **PASS**（独立复跑 9e 58/58、p0/f0/h0/9c/schema 合计 174/174，`git diff --check` 通过）。非阻断清理项（旧 surface/线程根注释、9e 历史补 assistant、DETAIL cwd:null 注释）留 Step 4 顺手处理。

## 第二轮 Step 4：P0-2 + P1-7 绑定格式 v2 与 canonical frontier

- `src/bindings.ts` 重写为唯一 v2 持久化形状 `PersistedBinding`：`threadId`、`frontierMessageCount`、`frontierDigest`、`lastAnswerDigest`、`lastTurnId`、`lastUsed`；`FORMAT_VERSION=2`，导出同型 `PersistedBindings` 供 adapter/index/load/save 共用。v1（即使带齐 v2 字段）整份忽略；v2 逐项类型/整数/64 位小写 SHA-256/过期校验。文件只含 id 与 SHA-256 派生指纹，不含 transcript 明文；`saveBindings` 继续 0600 + sibling rename 原子替换。
- 采用 D2 允许的 **fallback frontier 模型**：未取得可冻结的 DSH 持久 assistant 精确形状实测，因此 `frontierMessageCount = request.messages.length`（assistant 之前），`frontierDigest` 覆盖 folded system/base instructions + 其余消息角色与完整 content blocks；`lastAnswerDigest` 覆盖本路由产出的单 text block assistant 消息，另存必须的 `lastTurnId`。canonical JSON 递归排序键、过滤 undefined、拒绝非有限数；排除 message id/source/timestamp/replay metadata；格式前缀域分隔。若 DSH 未来给 assistant 增加额外 block，摘要不匹配会保守重建。
- `src/adapter.ts`：删除 `sentUserMessages`/`awaitingFirstTurn`/state `cwd`/`mode`/`bindingSnapshot`/`countUserMessages` 及旧 v1 import 语义。新建/未提交/dirty 线程发送整份 transcript；已提交线程仅在 committed.threadId===当前线程、canonical 前缀=`frontierDigest`、紧随 assistant 的 `messageDigest`=`lastAnswerDigest`、其后所有消息均为 user 且有新非空文本时才追加新 user 正文，否则整份重建。`turn/start` 发出前先把候选标 dirty/禁止删除，拒绝或超时均保留旧 committed snapshot；新重建线程携带旧 committed 时初始 dirty=true（新空线程 false），避免被拒绝的候选把旧 frontier 当当前线程追加。commit 只在 terminal stop、非 abort、完整 finish 已交付后：先用发送前冻结的 snapshot 与 answer 整体构造 binding，再一次性赋值状态；失败/取消/消费者提前离开保持旧 committed frontier + dirty。
- 请求快照：`stream` 在任何 await/RPC/冷启动前用 `structuredClone(options.messages)` 冻结消息并计算 `{frontierMessageCount,digest}`，不可编码值（非有限数等）先报 `INVALID_REQUEST`；发送文本、turn 参数与最终 commit 都来自同一快照，caller 在 await 或 finish 后改 messages 不能改变已发送内容/摘要。
- restore + 外部修改：`importBindings` 只接受 `isPersistedBinding`；restore 或 idle（stale）都先 resume，再用 `thread/turns/list {threadId,limit:1,sortDirection:'desc'}` 核对 `Array.isArray(data)` 且最新 turn `id===lastTurnId && status==='completed'`；不匹配/未完成/列表不可读/resume 失败均新建线程发完整 transcript，旧线程不删；匹配后 frontier 不符仍重建。resume catch 只包围 resume RPC，之后的 verify/openThread 失败只传播一次，不会二次新建。superseded 从 string[] 改为 `{threadId,lastTurnId}` 快照，提交替换成功后删除前再次 verifyLatestTurn；外部新增 turn 或不匹配时跳过删除。
- `validateHistory`（在任何 RPC/冷启动前调用）：前导 system 之外的中段 system 明确 `INVALID_REQUEST`（不静默丢弃）；user 消息按“至少一个非空 text block”判空（两个空 block 不能靠 join 变成换行；单空/多空都 `INVALID_REQUEST`，不静默隐藏）；`flatten`/`turnText` 不再靠 user 计数切片。
- `src/index.ts` + `mergeBindings`：提交回调同步 `mergeBindings(stored, {sessionId: binding})`，仅磁盘写入 debounce；不再遍历所有 adapter 回灌旧快照。`writeChain` 串行化保存（旧快照先落盘、新快照后落盘，写入失败不阻塞后续），`bindingsLoaded` 在异步加载完成前禁止 dispose/commit 写盘，避免空 `{}` 覆盖；`loaded` 后才 import。maxThreads 回收/休眠记录保留在 cumulative stored map，同 session 新 commit 覆盖旧。
- `probe/scripts/9d-binding-persistence-check.mjs` 重写为 71 条 PASS：digest 属性（SHA-256、system/base、role/order、block 内容、递归对象键序、metadata 排除、answer digest、options.system 独立变化）；v1（含“带齐 v2 字段但版本为 1”的仅版本负控）/坏字段/过期/坏 JSON；字段完整 export→save→load→import round-trip 与无明文检查；system+多 user 回合、重启 resume/append（不同 turnId/不同回答摘要）、rebuild+多次 append+重启；compaction、编辑 user/assistant、system/options.system 变化、重复相同文本 append、无新 user 重建；fail 与 abort retry 保留旧 committed；restore matching latest/completed 正常追加与 id mismatch/status failed/turns list 抛错/resume fails/历史被改五类重建且旧线程保留；被拒绝重建候选不继承旧 frontier（历史首条改为 q1-edited，断言 T1/T2/T3 三个不同线程、恰好 3 次 start，恢复原历史后第三线程收完整 transcript）；cancel-after-thread/start-before-turn/start 留下未提交未导出线程，改 system 重试必须新线程/新 base/新 digest；外部修改后替换提交不删除旧线程；idle resume 外部修改后新建全量且不删旧；post-finish 与 await 中 caller mutation 不影响发送/commit；非有限数在任何 RPC 前拒绝；maxThreads recycle 后 merge 保留 dormant + live；中段 system/空 user/两个空 text block 无 RPC 拒绝。
- 新增真实 apply 生命周期快照 `probe/scripts/i6-apply-persistence-check.mjs`（真实 `apply()` + 真实 Codex CLI 回合 + 临时 bindings 文件）：① 拦截并暂存 persist 的 1s debounce 定时器（仅 `saveState` 回调），maxThreads=1 完成 A1→B1→B2 后断言捕获 1 个 timer、磁盘文件不存在（零写入）、adapter 内存 session-a 已回收而 session-b 仍在；随后手动触发首次 flush，文件立即同时含 session-a/session-b；② 两个 route adapter 同时 import 旧记录，adapter0 更新 session-a 后不被 adapter1 旧快照覆盖，dormant session-b 保留；③ 用 FIFO 阻塞异步 load，完成前 dispose 不写 `{}`，路径仍是 FIFO。证据 `probe/evidence/apply-persistence-0.177.4.json`（3 arms，CLI/anchor 0.177.4，failed=0）。
- 旧探针适配 v2：f0/9c/9e 的“上一轮 assistant”历史改用 stub 实际产生的 `ok`（不再用旧计数任意 assistant 文本），f0 旧 `sentUserMessages` 导出断言改 v2 字段；9e 58 条继续全绿。
- 负向验证（临时注入 lib 后跑对应探针再恢复，均 exit1）：跳过 frontierDigest 比较 → 9d 4 FAIL；跳过 lastAnswerDigest → 1；restore verify 恒 true → 5；FORMAT_VERSION 改 1 → 1；去掉 validateHistory → 4；mergeBindings 不写 → 1；删除前 verify 恒 true → 1；idle resume 不做 verify → 2；去掉 structuredClone 快照 → 1；recordCommit 不即时 merge → i6 2 FAIL；把 signal.throwIfAborted 移到标 dirty 之前（恢复取消旧 system 缺陷）→ cancel 回归 1 FAIL；snapshotRequest 的 digest 漏掉 options.system → options.system 断言 2 FAIL。
- 文档：DETAIL 更新 v2 文件内容、SHA-256 指纹隐私披露与短 prompt 可被确认猜测的残余风险、latest turn restore 校验、v1 忽略、dormant 记录不因 maxThreads 丢失；`cwd:null` 示例注释同步为 process cwd/child start/session 每轮覆盖。
- 验证：全量 `verify` 22 步中 20 绿，仅余已知 `built output is current`（未提交）与 `version guard`（留 Step 5）。
- GPT-6.3-Astra Max 复审 **PASS**（9d 71/71；p0/f0/h0/9c/9e/schema 232/232；独立复现取消窗口、T1→T2→T3、i6 受控首次 flush/双路由/加载竞态等；`git diff --check` 通过）。复审后补齐非阻断断言：9d 显式断言 rejectedCall.threadId≠oldThread；i6 首次 flush 同时核对 a/b 的 lastTurnId；9d 71 PASS、i6 证据已更新。

## 第二轮 Step 5：DSH 三层兼容证据、最终文档与打包验收

- 新增 `verified-compat.json`（schemaVersion 1，verifiedAt 2026-12-15，installedDshVersion 0.3.0-rc.2）固定 12 个包：`cordis` 4.2.0、`cordis-plugin-loader` 1.2.0、`cosmokit` 1.10.0、`dsh-brand`/`dsh-llm`/`dsh-sdk-protocol`/`dsh-session`/`dsh-settings`/`dsh-sandbox`/`dsh-sandbox-policy`/`dsh-working-directory`（本地 rc.1 → 安装 rc.2）、`schemastery` 3.20.0。补齐 TypeScript checker 实际使用的 `dsh-session` 与 `cosmokit` 宿主声明来源。每包记录：
  - 本地 `lib/types/**/*.d.ts` 每文件 SHA-256（含 dsh-llm 13、cordis 9、dsh-session 11 等全部 declarations）；
  - reviewed npm tarball 的 spec/tarball 路径/integrity（sha512）与全部 declaration SHA-256，且与本地 reviewed declarations 逐项一致；实际 tarball 已 vendor 到 `compat/tarballs/`（12 个，约 600KB），不随 npm 包发布；
  - 安装 ASAR 的固定 harness 根（`dsh/`）内实际读取的 runtime/source 文件 SHA-256（各包 `lib/index.js` + `src/index.ts`；schemastery `lib/index.mjs` + `lib/index.cjs` + `src/index.ts`）。
- 依赖：增加 devDependency `@deepseek-ai/dsh-sandbox-policy@0.3.0-rc.1`、`@deepseek-ai/dsh-session@0.3.0-rc.1`、`@deepseek-ai/cosmokit@1.10.0`（均 exact）提供本地 declarations；npm install 同时把 package-lock 根 metadata 与 package.json 对齐（移除旧根残留 typert-generator/protocol，补 ajv/yaml，engines 改到 ^0.3.0-rc.2）；`npm ls --depth=0` 与 `npm ci --include=peer --ignore-scripts --dry-run` 均 exit0。
- 重写 `scripts/check-versions.mjs`：
  - 固定 COMPAT_PACKAGES 12 包 + `REQUIRED_RUNTIME_FILES` 路径集合；manifest 多/少/缺条目、runtime 集合少 `lib/index.js` 都红；校验 schemaVersion/真实日历 verifiedAt/installedDshVersion；
  - 直接依赖集合 DIRECT_PACKAGES 必须声明且用含 prerelease 排序与 gating 的 semver 判断（`^0.3.0-rc.99`、`^0.3.0` 都不接受本地 rc.1）；`dsh-sandbox`/`dsh-working-directory` 明确归为允许的 transitive/peer 包；缺声明或超出范围均红；`engines.dsh` 必须为单一 caret range 且下界等于已安装 DSH（`^0.3.0-rc.2 || *` 拒绝）；
  - 第二层不再只信 manifest：guard 直接读取 `compat/tarballs/` 实际字节计算 SHA-512，并与 manifest integrity 精确匹配；用 zlib gunzip + ustar 解析从 tarball 提取 `package/lib/types/**/*.d.ts` 计算 SHA-256，与 manifest 声明表及本地声明逐项比对；spec 必须精确等于 `@deepseek-ai/pkg@installedVersion`；tarball 缺失/字节变化/声明漂移都红；
  - ASAR 读取锁定单一 harness 根：packed 固定 `dsh/` 前缀、unpacked 固定安装根，不再逐文件跨 launcher/harness 根回退；显式 `DSH_INSTALL_DIR` 无效时直接失败，不悄然验证默认桌面安装；`checkEngines` 通过 `readInstalled('node_modules/@deepseek-ai/dsh/package.json')` 真正读取 packed/unpacked；
  - 保留 Codex 版本执行检查 + schema anchor；全部通过才打印 `type-surface verified: DSH 0.3.0-rc.2 with 12 packages at 2026-12-15` 与 `version guard ok`，失败时不打印该行。
- 版本门禁负向验证（每项临时改动后恢复；均 exit1）：改本地 dsh-llm declaration→local declaration files differ；runtime hash 改→installed runtime file changed；installedDshVersion 改→installed DSH mismatch；删一个包→fixed set differs；tarball spec 改 rc.99→spec mismatch；integrity 改 sha512-A→malformed；integrity 改格式合法全 A→实际 tarball SHA-512 mismatch；改 vendored tarball 字节→SHA-512 mismatch；runtime 摘要缺 `lib/index.js`→locked required set differs；删 dsh-llm devDependency→direct dependency missing；range ^0.3.0-rc.99 / ^0.3.0→does not admit local rc.1；engines `^0.3.0-rc.2 || *`→must be one caret range；删 dsh-session/cosmokit 包记录→fixed set differs；verifiedAt 2026-22-99→invalid calendar date；DSH_INSTALL_DIR=/nonexistent→cannot locate（不回退默认安装）。正常状态 guard 输出 type-surface verified + version guard ok，verify 该步已转绿。另用 fake unpacked install 根验证：完整复制通过；仅改该根下 cordis `lib/index.js` 立即 installed runtime file changed，证明单一根读取。
- 文档：README 安装命令同步为 `npm ci --include=peer --no-audit --no-fund`；CHANGELOG 改为每轮策略/runtime roots、v2 指纹绑定/latest turn 校验、兼容证据说明；DETAIL 已同步 v2 隐私披露、restore/idle 最新 turn 校验、旧线程删除限定条件、cwd 配置用于 child start/sessionless 与 `[cwd]` 每轮覆盖。
- 打包验收：`npm pack --dry-run --json` exit0，16 个 shipping 文件、未知/缺失文件 0；`npm ci --dry-run` exit0；`git diff --check` 通过。全量 `npm run verify` 22 步中 21 绿，唯一红项是 `built output is current`：仓库规则禁止未获明确要求创建 git commit，而该门禁要求 lib 与已提交 HEAD 一致；lib 已由 `npm run build` 与 source 同步，待提交后自然转绿，不放宽/绕过门禁。
- GPT-6.3-Astra Max 复审 **PASS**（独立核验 12 个 tarball SHA-512、69 个声明文件、25 个 ASAR runtime 摘要；18 项版本守卫负控全部 exit1；锁文件与依赖声明一致；TypeScript 零诊断且内存编译产物与现有 JS 逐字节一致；发布白名单排除 compat/tarball）。非阻断建议：后续可在 guard 中再增加 tarball 内嵌 package.json name/version 的显式断言（本轮已独立验证）。Step 3–5 实现验收通过；正式发布复跑需在取得明确提交要求并提交三份构建产物/新增证据后进行。

## 升级兼容性检查（codex-cli 0.177.4 → 0.178.0）

- **结论**：无需修改 `src/` 运行代码。适配集中在重新生成并钉住 0.178.0 的协议证据、让探针使用同一版本、修复真实升级探针的运行入口，以及更新对应测试夹具。
- **协议差异**（旧 0.177.4 生成物对 0.178.0 新生成物）：
  - JSON v2 schema 为 `codex app-server generate-json-schema --experimental`：495 → 499 文件，definitions 909 → 938（新增 31、移除 2）。新增方法/类型主要是账号会话、环境、队列、图片等外围能力；插件只用的 `initialize`、`model/list`、`thread/start|resume|delete|turns/list|section/*`、`turn/start|interrupt` 与消费的通知仍在。
  - JSON 实验面的 `ThreadTurnsListResponse.data[]` 由 `ThreadTurnsListTurn` 改为 `ThreadListTurn`，其 `items` 元素放宽为 `ThreadListItem`；实验 JSON 的 `ThreadTurnsListParams` 新增可选 `deferImages`。默认非实验 TypeScript 绑定（`codex app-server generate-ts`，817 → 842 文件）仍引用 `ThreadTurnsListTurn`，两个生成面不能混为一谈；该 TS 快照只新增可选 `itemsRevision` 等字段。两种生成物里 `ThreadResumeResponse` 与 `ThreadTurnsListResponse` 都新增可选、可空的 `itemsRevision`。`id`、`status` 等插件读取的字段没有变化；插件不消费 `items` 正文，也不缓存跨 resume 重用的 item pages，因此无需引入 revision 复用状态。旧请求/响应形状仍合法。
  - 插件实际使用的 `ThreadStartParams/Response`、`ThreadResumeParams`、`TurnStartParams/Response`、`TurnInterruptParams`、`AgentMessageDeltaNotification`、`TurnCompletedNotification`、`ThreadTokenUsageUpdatedNotification`、`ErrorNotification` 与 `SandboxPolicy`（readOnly/workspaceWrite/dangerFullAccess）未出现破坏性字段变化；`TurnStartParams` 只改动了客户端 metadata 相关可选属性。`scripts/check-codex-schema.mjs` 对代表请求、响应、通知与负向形状的校验全部通过。
- **锚点与探针适配**：
  - 用真实 `codex-cli 0.178.0` 重新生成并整体替换 `probe/codex-schema`（499 文件）与 `probe/app-server-ts`（842 文件），更新 `probe/codex-schema.anchor.json`（版本、文件数、目录摘要）。`probe/README.md` 修正 JSON schema 的生成命令需带 `--experimental`（与已提交的权威证据一致），TS 仍为默认非实验面。
  - `scripts/check-codex-schema.mjs` 从 anchor 读取 clientInfo 版本；活跃探针 b0/e0/i1/i2 的 `clientVersion` 改为从 anchor 读取，避免再次出现探针自报旧版本、服务端 userAgent 尾部仍显示 0.177.4 的假漂移；夹具 `cliVersion` 更新到 0.178.0。`scripts/lib/codex-schema.mjs` 与 `scripts/verify.mjs` 的注释改为引用 anchor，不再手写旧版本。
  - 修复 `probe/scripts/9b-upgrade-compat-check.mjs`：shebang 回到首行可执行；补齐 Step 3 以来 adapter 必需的 `sessionSurface`；空的全新隔离 `CODEX_HOME` 在尚未创建 `threads` 表时按空库计数；CLI 统一走 `codexBin()`；避免空值比较产生假 PASS / `existsSync(undefined)` 警告。它现在是可重复运行的真实升级探针。
- **真实 CLI 0.178.0 证据**：
  - `npm run smoke` PASS：服务端 `userAgent = codex_exec/0.178.0 (Mac OS 27.3.0; arm64) dumb (codex_exec; 0.178.0)`，`model/list` 9 个模型，catalog/resolve 正常，子进程正常退出、stderr 0 行。
  - `probe/scripts/9b-upgrade-compat-check.mjs` 在仅软链 auth 的隔离 CODEX_HOME 中真实跑完：app-server 启动、真实模型回合 `finish stop`、3 个文本 chunk（脚本自动断言文本非空，实际观察值为 `COMPAT_OK`）、state DB 新增恰好 1 个 thread、归入 DSH 组且组未重复、rollout 存在；全部 PASS。
  - `probe/scripts/i2-policy-matrix-check.mjs --json` 对 0.178.0 实测 `codexVersion/anchorCodexVersion=0.178.0`、`failed=0`，18 arms；新证据 `probe/evidence/policy-matrix-0.178.0.json`。沙箱/权限的实际命令执行结果没有因本轮 CLI 更新回归。
  - `probe/scripts/i5-adapter-switch-check.mjs --json` 对 0.178.0 实测 `failed=0`，2 个真实 `CodexChatAdapter` 回合（A workspace-write → B workspace-write）：stream finish 均为 stop、真实 commandExecution 的 cwd/exit/输出正确、新根写入成功且旧根写入拒绝；同一 session 保持同一 thread，新证据 `probe/evidence/adapter-switch-0.178.0.json`。
  - 额外以临时脚本（不提交）在隔离 CODEX_HOME 跑两轮完整历史的真实 adapter 回合，强制第二轮经过 idle 回收：调用序列实际为 `model/list → thread/start → turn/start → thread/resume → thread/turns/list → turn/start`；显式断言 turn/start 共 2 次且两次都指向 resume/list 的同一 threadId、首轮 turnId 等于 `thread/turns/list` 最新项的 id 且该项 status=completed、次轮 turnId 与首轮不同、两轮 finish 均为 stop 且文本精确为 `PONG1`/`PONG2`。真实 0.178.0 `thread/turns/list` 响应含 summary items 与字符串类型 `itemsRevision`，adapter 的恢复校验通过，整个会话只创建 1 个 thread。结果 `REAL RESUME E2E PASS`。
- **全量门禁与独立残留**：
  - `npm run verify -- --quiet` 实测 **21/22 PASS**。唯一失败为 `version guard`：其 Codex 行已明确为 `codex 0.178.0 at codex (anchor 0.178.0)`，但 DSH 安装目录下 `dsh-session`、`dsh-settings`、`dsh-sandbox`、`dsh-sandbox-policy` 的 `lib/index.js` 哈希与 `verified-compat.json` 不一致。
  - 将四处安装文件与 `compat/tarballs` 中的 reviewed rc.2 原包对比，差异都带 `[dsh-purge]` 本地补丁标记（session 的 undefined content 守卫、settings 额外 emit `settings/updated`、sandbox 两处提示文本、sandbox-policy 的策略提示文本），属于本机 DSH 安装运行时被本地 patch 的漂移，不是 Codex 0.178.0 导致，也没有改变插件使用的接口。本轮**没有擅自改写 `verified-compat.json` 的运行时哈希来掩盖该失败**；这仍需要由该门禁的维护者决定是否将这些本地补丁作为新的受审运行时重新签入。因此当前不能宣称整个 `npm run verify` 全绿，但除该独立环境漂移外所有功能与协议检查均通过。
- **与 Astra 独立复核的共识**：Astra 逐文件核对生成物、工作树 diff、真实证据与 DSH 四处差异，判定 Codex 0.178.0 主路径兼容、无需修改 `src/`；指出非实验 TS 不跟随实验 JSON 改名，以及 9b 的文本断言只保证非空，本记录已据此修正。双方一致决定：保留 DSH version guard 红灯、不重签 `verified-compat.json`、不把 `verify` 说成全绿；如后续再做真实回合实验，优先补 i4 的同线程权限收紧与 runtime roots 残留对照（本轮的 i2/i5/真实 idle resume 已覆盖基本主路径，i4 非本次协议兼容判断的阻断项）。

## DSH 门禁规则校准：本地 `[dsh-purge]` 运行时不再作为默认兼容性失败（2026-12-16）

- **新事实与触发点**：用户明确说明，DSH 安装目录里四处 `[dsh-purge]` 改动是用户自己在 DSH 中安装/配置的本地补丁。此前把安装运行时字节哈希与 `verified-compat.json` 不一致作为默认失败，会让用户每次定制宿主都去改第三方插件清单，混淆“插件是否兼容 DSH 公共接口”与“宿主文件是否保持上游原样”。上一节保留红灯、不擅自重签 manifest 的决定在当时是正确的；用户明确边界后，应修正规则本身，而不是永久保留红灯或重签原厂基线。
- **旧规则与问题**：
  1. 固定 12 包、本地/安装版本组合、`package.json` 依赖范围、`engines.dsh`；
  2. Layer 1：逐文件 SHA-256 本地 `lib/types/**/*.d.ts` 对 manifest；
  3. Layer 2：vendored reviewed tarball 的 SHA-512、解包声明摘要，并与 manifest 和本地声明比对；
  4. Layer 3：对实际安装根中的 `lib/index.js` / `src/index.ts` 等固定文件逐个 SHA-256，与 `installedRuntimeFiles` 不同即 `version guard` 失败；
  5. Codex CLI 版本与 schema anchor。
  Layer 1/2 与版本检查是插件编译和运行的公共契约证据；Layer 3 只是“安装文件与某次审核的上游快照是否逐字节一致”的完整性诊断。本地 patch、同版本不同打包产物或热修都会使其失败，但字节不同不等于接口不兼容，字节相同也不能证明行为兼容。它应归属宿主发行方或要求可复现原厂构建的 CI，而不是第三方插件的默认安装兼容条件。
- **与 Astra 的共识（方案 B，拆分兼容性与宿主完整性）**：Astra 独立复核后同意用户意见，推荐默认将 Layer 3 字节差异降级为信息性诊断，另设显式严格模式；不要求用户维护补丁哈希或白名单，也不改动 `verified-compat.json` 的原审核基线（`installedRuntimeFiles`、`verifiedAt`、`schemaVersion` 均不变）。同时承认默认放行的风险边界：同版本宿主若被改坏 API 仍可能不兼容，因此门禁结论只表述为“版本、声明与已覆盖行为通过”，不宣称“所有本地定制已完全兼容”；真实宿主激活/设置/会话集成若需更高保证，应另做针对该定制环境的集成测试。
- **实现**（`scripts/check-versions.mjs`、`scripts/verify.mjs`）：
  - 保留固定 12 包、版本、依赖范围、engines、本地声明、reviewed tarball、Codex anchor 全部硬门禁；manifest 记录缺失/键集合不符/哈希格式非法仍失败。
  - 默认模式：运行时哈希差异逐项记为 `runtimeDrift` 并打印 `runtime baseline differs: N file(s) (informational; pass --strict-runtime to require upstream bytes)`，不加入 `problems`，最终 exit 0 并打印 `version guard ok`。不识别 `[dsh-purge]` 等特殊标记，不对特定文件开白名单；任何同版本文件的字节差异同规则处理。`lib/` 下实际必需入口缺失仍失败；发行包可能省略的 `src/` 可选源码缺失默认只作信息项。
  - `--strict-runtime`：把运行时字节差异（含可选的 `src/` 缺失）提升回硬失败，供明确要求原厂未改动文件的 CI/发布检查使用。
  - `scripts/verify.mjs` 成功输出过滤加入 `type-surface verified`、`runtime baseline differs` 与差异路径行，避免普通 verify 静默隐藏诊断；`--quiet` 仍可只打印摘要。
  - 文档：`docs/DECISIONS-round2.md` D1 更新为兼容契约与宿主完整性分离并记录 2026-12-16 修订；README/README.en 说明默认与 `--strict-runtime` 的区别；CHANGELOG 增加对应说明。
- **隔离负控（fake DSH 安装根只复制 manifest 所列文件和 dsh package.json，未改真实环境）**：
  1. 当前用户补丁环境默认模式：exit 0，`type-surface verified`、`runtime baseline differs: 4 file(s)`（session/settings/sandbox/sandbox-policy 的 `lib/index.js`）、`version guard ok`；严格模式 exit 1，准确列出同 4 项 changed。
  2. 在假安装根的 `dsh-llm/lib/index.js` 追加注释（不在四个 purge 文件内）：默认 exit 0，信息项变为 5 个并包含 `dsh-llm/lib/index.js`；严格 exit 1，列出 5 项 changed。证明规则不是按文件或标记特判放行。
  3. 删除假安装根可选 `dsh-llm/src/index.ts`：默认 exit 0，信息项 5 个并标 `(optional source absent)`；严格 exit 1，报该文件 unavailable。删除必需的 `dsh-llm/lib/index.js`：默认即 exit 1，报 required installed runtime entry unavailable。
  4. 假安装根 `dsh-llm/package.json` 版本改为 rc.99：默认 exit 1（installed version mismatch + reviewedTarball.spec mismatch）。临时修改真实本地声明（随后还原）默认仍 exit 1（local declaration files differ + tarball declarations mismatch）；临时破坏 reviewed tarball 字节（随后从 git 还原）默认仍 exit 1（SHA-512 mismatch）。证明版本、声明与 tarball 硬门禁未被放宽。
  5. 用 reviewed tarball 中四个原厂 `lib/index.js` 重建假安装根的 pristine 基线：默认与严格模式均 exit 0，且无 `runtime baseline differs` 输出，证明原厂基线环境两模式都通过。
- **最终全量验证**：完整还原后运行 `npm run verify -- --quiet`，**22/22 全部通过、exit 0**；其中 `version guard` PASS，Codex 仍为 0.178.0 匹配 anchor，DSH 12 包类型面已验证，运行时差异仅作信息诊断。`git diff --check` 通过；真实 DSH 安装目录和 `verified-compat.json` 未被修改。Astra 实施前讨论与 lead 达成上述共识，实施后独立复核 **PASS**（确认默认/strict 行为、硬门禁未削弱、无 marker 白名单、文档一致且 manifest 未改）；采纳其非阻断措辞建议，将 README 的严格模式描述精确为“纳入审核基线的运行时文件字节与上游一致”，不夸大为整个宿主安装的完整审计。

## Codex CLI 升级方法论落地：操作手册、候选静态审计与受维护的真实探针（2026-12-16）

- **目标与共识**：0.177.4 → 0.178.0 的临时流程已跑通，但经验散落在 FIX-LOG、若干手工命令和一次性脚本里。与 Astra 多轮讨论后决定把它落成“小型升级验收体系”，而非新兼容框架：先冻结旧基线、审计候选、人工复核、确认真实行为，最后才 promote；默认不消耗模型额度，真实推理显式 `--live`；只保护插件已承诺的协议与行为，不追求 CLI 每次新增功能；不引入第二份完整 surface manifest、自动 promote、复杂 CI matrix 或 `--focus` 路由系统。
- **操作手册**：新增 `docs/CODEX-UPGRADE.md`，覆盖快速路径、`audit → review → promote`、L0/L1/L2/L3 及成本、无需改 runtime 的判据、风险→探针表、常见故障定位、证据/保密约定、生成物替换与 PR 报告模板。`probe/README.md` 指向该手册，区分默认门禁、维护中的 live upgrade probes 与历史快照；README/README.en 开发命令同步为 `verify` 23 步、`smoke` 零推理、`upgrade:audit` 与 `upgrade:check`（`--live` 才用额度）。
- **协议校验器工厂化与共享样例**：
  - `scripts/lib/codex-schema.mjs` 新增 `createProtocolValidator(schema)`，可绑定任意候选/基线 schema；默认导出继续加载已提交的 anchor schema，现有调用方不变。
  - 新增 `scripts/lib/codex-protocol-checks.mjs`，把原 `check-codex-schema.mjs` 的代表性请求/响应/通知样例与负控抽出为共享真源，日常门禁和候选审计执行同一套检查；`scripts/check-codex-schema.mjs` 只作薄 CLI。
  - 按 Astra 复核发现，修正样例与实际 adapter wire 的陈旧差异：`thread/start` 补 `runtimeWorkspaceRoots`；`thread/resume` 只保留 `{threadId,excludeTurns:true}`；`thread/turns/list` 改为 `{threadId,limit:1,sortDirection:'desc'}`；`turn/start` 带 `runtimeWorkspaceRoots`、完整 workspaceWrite `sandboxPolicy` 与 `approvalPolicy:'never'`。避免把过时样例当作候选审计依据。
- **零推理候选审计 `scripts/codex-upgrade-audit.mjs` / `npm run upgrade:audit`**：
  - 检查 committed anchor 完整性（失败则 `ERROR`，不覆盖旧基线）→解析 `CODEX_BIN`/精确版本→在系统临时目录生成候选 `generate-json-schema --experimental` 与 `generate-ts`（默认非实验面）→对比 JSON/TS 文件集与 definitions→检查 `ClientRequest`/`ServerNotification` 方法存在性并比较各已用方法分支是否变化→在候选 schema 上重放共享 62 条协议正负控→请求/通知从 baseline/candidate 各自方法分支实际 `params.$ref` 出发、响应从 `RESPONSE_SCHEMAS` 出发沿 `$ref` 计算传递 changed/added/removed，显示直接新增/删除的引用类型→输出 `STATIC RESULT: PASS | PASS_WITH_REVIEW | FAIL | ERROR`、消费面变化和建议下一步。Astra 首轮复核发现“方法名仍在但 params 引用被替换”会漏审，已补分支比较与以实际引用为根；负控将 `model/list` 分支指向内容相同的新 `ModelListParamsAlt` 后正确得到 `PASS_WITH_REVIEW` 并报告 `request branches changed: model/list`。
  - 不写仓库任何文件、不更新 anchor、不改 runtime、不启动模型。退出码约定：0=PASS/PASS_WITH_REVIEW，1=FAIL，2=ERROR/无法审计。复杂变化保守进 REVIEW，不冒充语义证明器。
  - 用旧 0.177.4 基线临时 worktree 对真实 0.178.0 候选回放：baseline anchor OK；候选版本 0.178.0；JSON 495→499（+4/-0/34 改）、TS 817→842（+25/-0/9 改）、definitions 909→938（+31/-2/16 改）；缺失请求/通知方法均 none；共享正负控 62/62；`requests` changed [ThreadTurnsListParams, TurnStartParams]；`responses` changed [CodexErrorInfo, ThreadResumeResponse, ThreadTurnMetadataRecord, ThreadTurnsListResponse] + 26 个传递新增（直接新增引用 `ThreadListTurn`）+ 1 个移除 `ThreadTurnsListTurn`；`notifications` changed [CodexErrorInfo]；结果 `PASS_WITH_REVIEW`，提示 review resume/policy 语义并跑真实 L2/L3，未修改旧 anchor。
  - 隔离负控：用 fake CLI 输出与旧基线相同的候选 schema（version 0.177.5）→`PASS` exit0；从候选 `ClientRequest.oneOf` 删除 `model/list`→尽管定义检查通过仍被方法存在性捕获，`FAIL` exit1（missing request methods: model/list）；给 `ThreadStartParams` 注入新 required 字段→共享样例 `61/62`，FAIL exit1（thread/start request required property）；`CODEX_BIN` 不存在→`ERROR` exit2。
- **共享 CLI 版本 helper 与 smoke 真实断言**：
  - `scripts/lib/codex-bin.mjs` 新增 `codexCliVersion(bin)`，读取实际运行的候选二进制版本，不再把仓库 anchor 当成候选版本；生产 `index.ts` 本来就是动态 `--version`，探针现与其一致。
  - `probe/scripts/b0-smoke-m0.mjs` 改用 `codexCliVersion`，并新增失败状态与真实成功断言：app-server started、userAgent 含实际版本、model/list 非空且至少一个 visible、catalog 投影非空、resolve 首个条目成功。缺模型或 MISS 现在会 exit1，不再只打印。仍是零模型推理的 L1。
- **9b 升级为受维护 live probe（`probe/scripts/9b-upgrade-compat-check.mjs`）**：
  - 无参数只打印 usage exit0；`--self-test` 无模型/无真实 CLI，用合成判定覆盖完整流式回合、空回答、error terminal、匹配/错误 threadId、错误 group、缺失 rollout，并构造实际 adapter/runtime 调用 `resolveSurface` 验证 sessionSurface 仍可解析（避免再次 stale）。8 项全部 PASS。Astra 复核指出流中途异常若在 finish 之后抛出可能被内部 catch 吞掉，已删除该内部 catch，让异常直接进入外层失败路径（其注入异常负控现 exit1）。
  - `--live` 必须显式；通过 `scripts/lib/codex-probe-home.mjs` 创建临时 `CODEX_HOME`，将源 home（`CODEX_HOME` 或 `~/.codex`）的 `auth.json` 复制为临时权限 0600，finally 停止 child、恢复环境并删除目录；不输出认证内容。真实流式回合后按 finish chunk 报告的实际 threadId 查询 state DB（只查本次 thread），验证 store 增 1、创建线程 id 匹配、归入 DSH 组且未重复、rollout 存在。移除危险的历史 `--cleanup <id>`，避免任何对真实线程库的操作入口。
  - 通过 `npm run upgrade:check -- --live` 实测真实 0.178.0 L2：app-server 启动、model `gpt-6.3-astra`、finish stop、3 个流 chunk、文本 `COMPAT_OK`、store delta 1、创建线程 id 匹配、DSH group 匹配且1行、rollout 存在，全部 PASS。
- **固化真实 idle-resume 探针 `probe/scripts/i7-idle-resume-check.mjs`**：
  - 只接受 `--live`（无参数 usage；未知参数 exit2），隔离临时 home 与权限0600认证副本；真实两轮（`PONG1`/`PONG2`）强制第二轮经过 idle，显式断言完整 RPC 发出顺序 `model/list → thread/start → turn/start → thread/resume → thread/turns/list → turn/start`，并用响应完成标志断言第二次 `turn/start` 只有在 `thread/turns/list` 成功返回后才发出（防止“list 已发出但尚未返回就 append”的并发假绿）；同时断言第二轮 input 精确等于仅新增消息 `[{"type":"text","text":"Reply with exactly: PONG2","text_elements":[]}]`，历史回放保留首轮未 trim 的原始 assistant 文本、只在文本比对时 trim。两次 turn/start 同 thread、turnId 不同且非空、turns/list 参数为 limit1/desc 且 latest.id=首轮 turnId/status=completed；`itemsRevision` 仅观察类型不断言未来必须为 string。
  - 真实 0.178.0 `--live` 运行 ALL PASS：model gpt-6.3-astra、两轮精确文本与 stop、1 start/1 resume/1 list/2 turn-start、RPC 顺序与响应完成后才 append、仅追加新 user 消息、turns/list latest completed 对应首轮；临时 home 清理后无残留。
- **最小编排 `scripts/codex-upgrade-check.mjs` / `npm run upgrade:check`**：默认执行 L0 audit + L1 b0 smoke，不调用模型；`--live` 才追加 L2 `9b --live`；不做 `--focus` 多路参数。实测默认 `UPGRADE CHECK PASS (L0 + L1)`、`--live` `UPGRADE CHECK PASS (L0 + L1 + L2)`，均 exit0。
- **防探针腐化的默认门禁**：新增 `scripts/check-upgrade-tools.mjs` 并在 `scripts/verify.mjs` 增加 `upgrade probe self-test` 步骤：检查 b0 语法、验证 audit/check/i7 的 `--help` 可导入（语法+依赖路径），执行 `9b --self-test`，不启动真实模型。`npm run verify -- --quiet` 最终 **23/23 ALL PASS、exit0**（新增步骤 PASS），`git diff --check` 通过。Astra 实施后独立复核 **PASS**（升级工具自检 5/5；内存负控确认正常恢复、首轮 assistant 含首尾空格原文回放均 PASS；list 未返回即追加、先追加后 list、第二轮重发完整历史、9b finish 后抛异常均正确 FAIL；并认可 audit 分支/params ref 检测与 runbook/候选隔离、旧专项额度提示）。
- **候选期专项探针的版本前置修正**：`i2/i3/i4/i5/i6` 原在 CLI 版本 != anchor 时直接拒跑，会阻止在 promote 前用新 CLI 验证专项行为。改为要求可解析的精确版本并用实际 `cliVersion` 构造 `CodexAppServer`；JSON 仍同时记录 `codexVersion` 与 `anchorCodexVersion`。`g0` 两处硬编码 `0.177.3` 改为实际 `CLI_VERSION`。在 0.177.4 旧基线临时 worktree 上用更新后的 `i2` 对真实 0.178.0 候选运行：`codexVersion=0.178.0`、`anchorCodexVersion=0.177.4`、`failed=0`、18 arms，确认候选可在不提前改 anchor 的情况下做专项验证。i3/i4/i5/i6 本次未重跑真实额度实验，仅语法与静态检查；实际使用的 i5 证据来自上一轮 0.178 验证。

## 0.1.1：多会话生命周期与展示唯一性（2026-12-16）

- **问题与前置失败**：同一 DSH 会话换代（system/compaction/retry）会新建 Codex 线程；v0.1.0 只在旧线程被判定 eligible 时自动 `thread/delete`，失败/取消/未知状态可能被误处理，辅助 purpose 与普通会话共用线程/绑定/锁，bindings 的延迟保存也不返回精确落盘结果。旧 `f0-turn-input-check` 的 abandoned/compacted/recovery 用例明确期待自动删除，旧 `9d` 取消用例等待 `thread/start` 阶段预 filed 到 S，均已在本版通过失败/更新断言转为新合约。
- **实现**：
  - 新增 `src/binding-store.ts`、`src/placement.ts`、`src/session-coordinator.ts`、`src/placement-manager.ts`；`src/index.ts` 共享实例，`src/adapter.ts` 在成功 finish 完整交付后提交 binding+placement，`src/appserver.ts` 支持 detached 终态观察，取消/错误仍不提交成功。
  - 绑定 v2 六字段保持兼容；同文件顶层 placement（version 1、sessions、pendingPromotion、pendingRetirements、unresolved、inFlight journal、inactive）使用 per-session CAS、精确 durable ack 与跨 adapter fence。失败/超时/未知写不推进可见状态，旧/坏 placement 不授予管理资格，legacy 绑定不追认。
  - 展示生命周期：成功受管候选先 staged 到 H（`<name> · 历史`），仅在完整成功提交、ack/回读确认后 promote 到 S；换代只 retire 有 clean 证据、精确 generation/turnId/status、原 scope 且无用户接管的旧受管线程到 H。结果不确定先回读；歧义/不可用/外部改动记 unresolved 或保守保留；不再发送 `thread/delete`/`thread/archive`。
  - 辅助 purpose 在绑定/池/锁/placement 之前分流到独立 ephemeral 线程；sessionless 请求不持久绑定；空 `threadSection` 走 binding-only 降级。
- **断言与新门禁**：新增 `v011-protocol-contract-check`（20）、`v011-aux-ownership-check`（206）、`v011-store-contract-check`（48）、`v011-execution-coordinator-check`（29）、`v011-display-lifecycle-check`（139）；更新 `f0`（67）、`9a`（真实 DB 独立 section id+name 回读，待授权运行）、`9d`（77）、`9c`（19）、`9e`（58）、`p0`（20）、`h0`（6）、`codex-fixtures` 默认 ephemeral=false；`scripts/verify.mjs` 提升至 28 步。
- **负控证据**：lifecycle 全局 `guardPolicy` 拒绝任何 delete/archive 与整组枚举（含空 ID），并要求权限/时间/代际屏障；store/lifecycle/9d 覆盖忽略 ack、只信 `{}` 响应、跳过回读、只查状态不查 turnId、旧 generation 重放、superseded promotion、跨 adapter dirty 热路径、残留 stage 定向隔离、过期后 inactive 并存、X 迟到同 session 旧 expected、managed ledger 结构合法后跨对象失配、零/多次 finish 不变量。Astra 在假服务内存中独立注入这些变异均正确打红；Step 4 两轮整改后 **APPROVE**（lifecycle 139/139、store 48/48、9d 77/77）。
- **离线验收说明**：typecheck/build 与全部离线探针通过，`git diff --check`、语法检查通过，v0.1.2 WIP 三哈希不变。
- **授权真实验收（2026-12-16）**：
  - 用户明确授权后，在隔离 worktree 安装依赖并运行完整 `npm run verify -- --quiet`：**27/28 PASS**（真实 model policy、9a thread filing、g0 settings live、client injection 等全部通过）；唯一失败为 `built output is current`，原因是遵守当时“不主动提交”约束、`lib/` 重建产物尚未提交，不是运行失败。另单独运行真实 `i6-apply-persistence-check`：**7/7 PASS**。
  - 用本地 `npm pack` 的 `0.1.1` tarball 安装到隔离 `DSH_HOME` headless profile（`dsh-provider-codexcli@0.1.1`），父 agent 调真实 `subagent`，子 agent 固定 `codex-cli-chat/gpt-6.3-astra` 并操作真实 Codex 0.178.0 状态库：
    - 新受管子代理首次成功 → binding 建立、placement gen1 active、线程进入 `DSH`、archived=0；跨 headless 进程恢复 parent 并用 `send_message` 追加 → 同一线程 frontier 5→7、placement revision3、无 pending/unresolved。
    - 同一进程触发真实 DSH 压缩（临时 profile 的低阈值 `compaction-basic`；child 会话日志出现 `compaction/summary`/`compaction/end`）后继续消息 → 旧线程 `01a27f6e-5480-...` 自动退休到 `DSH · 历史`、新线程 `01a27f6e-bcf7-...` 进入 `DSH`，均未归档；placement **generation 2**、active、pending/unresolved 为空。后续新进程重试/追加保持同一 gen2 线程至 revision7，无新线程。
    - 另一子代理在生成中被 `interrupt_agent` 取消：DSH child `turn/end aborted parent`，未产生 binding/placement，Codex 候选线程 `01a27f6f-685c-...` 保持 unfiled、archived=0、未删除；重启后重试创建新线程 `01a27f70-68d5-...` 进入 `DSH`，取消候选原样保留。
    - 验收前已存在的 10 个 `DSH` 组旧线程及全部旧行未改（旧 10 行 `updated_at`/section/archived 与基线一致；验收窗口内非本次 5 个新线程的旧行变更数 0）；`thread/delete`/`thread/archive` 未调用。
    - 子进程代际：监控到本次 headless DSH node PID `87884` 自行启动 `codex app-server` 子进程 PID `87907`，与 GUI 现有 Codex PID `54692` 独立；profile 内插件版本确认为 `0.1.1`。
  - 完整 27/28 的失败仅为未提交构建产物门禁；用户随后授权本地 commit。按用户后续要求，真实探针 `9a-thread-filing-check.mjs` 与 `i6-apply-persistence-check.mjs` 改为 **GPT-6.1-Terra Low**（`gpt-6.1-terra` + `reasoningEffort:'low'`）；`i6` Terra Low 真实 **7/7 PASS**。本地提交后重跑完整 `npm run verify -- --quiet`：**28/28 ALL PASS**（含真实 `9a` Terra Low、`built output is current`、version guard、package shape 等）。真实验收细节与临时绑定文件保存在本地工作区证据（不随发布包）。

## DSH 0.3.0-rc.3 兼容基线与冷启动能力解析（2026-12-17）

- **触发**：桌面 DSH 升级到 `0.3.0-rc.3` 后，版本守卫按预期报旧基线（`0.3.0-rc.2`）不一致，涉及 DSH 运行包及 `cordis` 4.2.1、`cordis-plugin-loader` 1.2.1、`cosmokit` 1.10.1、`schemastery` 3.20.1。
- **兼容基线更新**：
  - `package.json` / `package-lock.json` 直接开发依赖更新到 rc3 对应版本，`engines.dsh` 下界改为 `^0.3.0-rc.3`；干净 `npm ci --include=peer` 通过。
  - `verified-compat.json` 更新 `installedDshVersion: 0.3.0-rc.3`、verifiedAt `2026-12-17`；12 个包记录 local/installed 版本、本地声明、vendored tarball SHA-512、tarball 内声明与安装运行时文件 SHA-256。
  - `compat/tarballs/` 全部替换为 rc3 对应 reviewed npm tarballs（`cordis 4.2.1`、`loader 1.2.1`、`cosmokit 1.10.1`、`schemastery 3.20.1`、9 个 DSH 包 `0.3.0-rc.3`）；未修改 Codex 协议 anchor（仍 0.178.0）。
- **冷启动能力解析修复**：
  - 实测全新隔离 headless DSH（先配置 `codex-cli-chat / gpt-6.1-terra / reasoningEffort: low`、首次直接用回合）报 `UNSUPPORTED_REASONING_EFFORT`：DSH 在回合前调用 `resolveModel()` 校验同级能力，而插件此时目录尚未预热，返回仅含 id/name 的 fallback，被 DSH rc3 判定不支持 low。
  - 对比确认 `dsh-llm/lib/index.js` 在 rc.1/rc.2/rc.3 逐字节相同，此问题是插件已有冷启动竞态被无 UI 的 headless + 显式 Low 暴露，不是 rc3 回归。
  - `src/adapter.ts` 的 `resolveModel()` 在目录为空时先 `await ensureServer()` 并 `await catalog.ensureFilled()`；启动失败仍保留未知模型 fallback，不把能力查询变成重复启动失败。成功预热后重复 `resolveModel()` 不再调用 `ensureServer()`。
  - `probe/scripts/e0-model-policy-check.mjs` 新增 `cold exact metadata`：模拟启动完成前先查询 `gpt-6.1-terra`，断言 `ensureServer` 恰调用 1 次、返回 `defaultEffort: low` 且包含 `low` effort，第二次查询复用目录；无模型推理。
- **验证**：`npm run typecheck`、`npm run build`、`e0-model-policy-check`（ALL PASS）、`node scripts/check-versions.mjs`（`type-surface verified: DSH 0.3.0-rc.3 with 12 packages at 2026-12-17`，`version guard ok`）通过；隔离 `DSH_HOME` + 隔离 `CODEX_HOME` 的真实 headless Terra Low 返回 `RC3_TERRA_LOW_OK`，binding/placement gen1 rev2 active、thread 进入 DSH 且未归档。

## v0.1.2：上下文投影与辅助请求优化（2026-12-17）

- **问题与前置失败**：Codex 路由原先把所有 DSH system/runtime/time 文本原样放入 base/history；不可用的 DSH 工具、CUA、PTC、技能目录和审批提示会被发送给 Codex，且这些被过滤后本不应影响的身份内容变化也会改变 frontier 并造成无意义换代。辅助调用既有实现虽然已经拥有线程/ephemeral 隔离，但仍沿用原 session 的写权限且不携带当前只读环境；旧 raw binding 摘要无法与投影后的语义 frontier 分开。
- **验收口径**：以 `f3f3fc2` / DSH `0.3.0-rc.3` / 28 步基线为起点；默认 actionable 的精确被动来源规则（`tool-jobs`、`timeline-priority` 等 active notice 不误拒）、中段 system 的合法 `noticeIndex[]` 纯 drop、真实 Session `header.origin` 为角色权威且仅严格模板补充身份，均经独立复核。
- **实现**：
  - 新增纯模块 `src/request-projection.ts`：结构化 system section active/retired/reset/noticeIndex 归并、精确 drop/replace/keep/refuse 表、opaque 保留、中段 system 安全删除、runtime-context 过滤/CLEARED/replacement/转义、time-context 动态分离、PTC reset 窄模板、skill-catalog/skill-invocation、tool/developer role 规范化、`TurnEnvironment`、raw-tail 输入分类、旧 v2 风格 raw 辅助透传。`projectedHistoryDigest` 在 `src/bindings.ts` 实现 `history:v3` + policyVersion，旧 `historyDigest`/v2 容器未改。
  - `src/adapter.ts`：raw preflight/clone 后投影，reminder-only/no-content 在 server/RPC 前拒绝；`turnPlan` 按 committed projected prefix、原始 assistant content blocks 的 `messageDigest` 与 v3 digest 判断 append/rebuild；`turn/start.input = TurnEnvironment + 有变化的 runtime/time + fresh/full projected transcript`；辅助调用 read-only/no-network/ephemeral，保留 producer base/raw text 并加当轮环境；`bindThread`/`openThread` 使用 projected base；所有提交仍走现有 coordinator/store/placement，无自动删除/归档。
  - `src/index.ts`：scoped `sessions.get().header.origin ?? 'ordinary'` 作为 `sessionRole`；g0/i6 的旧 Session 测试桩补 `header: {}`。
- **验收探针**：新增 `probe/scripts/v012-context-projection-check.mjs` 并接入 `scripts/verify.mjs`（**28→29 步**）；176 项纯投影/集成断言通过。新增 `v012-compaction-compare.mjs` 仅离线实验（合成 rc.3 形状 compaction 输入 77,898→61,038 B，-21.6%；不启用生产裁剪）。更新 `v011-aux-ownership`（helper 只读+环境前言）、`f0/9c/9d/v011-exec/v011-display`（env 前缀、v3 projected digest、base/计数）、`i7` 精确环境输入和 `i6` 桩；`9e` 回归验证通过（无需修改）。
- **迁移与既有保护**：9d 真实 `BindingStore`/`PlacementManager` 迁移场景验证旧 v2-digest binding 先 resume/verify，再安全重建/换代：generation 1→1→2→2、inFlight/journal 0、旧线程 unresolved `clean_evidence_missing`、delete/archive 0、后续 q3 精确追加；旧线程不被废弃或删除。v0.1.1 的所有权、placement、展示生命周期和 store 契约探针全部保持通过。
- **独立负控（离线编译产物副本）**：关闭 runtime/system 过滤、强制 append 重发动态上下文、禁止有效动态交付、强制 tool error 成功、ordinary 泄漏 subagent contract、忽略 assistant 原始 content-block 摘要、helper 沿用原 surface、重复 section 索引接受、非法 reset marker 接受、普通聊天 tool result 冒充 User 共 11 项变异均在 v012 探针打红；未变异基线 PASS。成本测量（合成 DSH 形状输入，UTF-8 字节非 token）：冷启动/重建 66,751→63,351 B（-5.1%）；热追加 40→396 B（354 B 环境安全成本）；helper session-title 266→622 B；过滤性 tool 文档变化相较正常追加额外增加 0 B（该轮仍发送正常追加载荷）且不重建，不能把离线字节差值当作真实 token/额度收益。
- **发布验收（2026-12-17）**：版本升至 `0.1.2`（`package.json` / `package-lock.json`），源码、`lib/`、测试和文档一体提交；提交后完整运行 `npm run verify -- --quiet`，**29/29 ALL PASS**（typecheck/build、built output 与 commit 一致、version guard、codex schema、全部 v0.1.1/v0.1.2 离线/假服务探针、模型策略/输入/恢复/持久化/session surface、真实 CLI thread filing/settings live 探针、removed-name sweep、package shape、fixture digests）。真实模型/CLI 验证仅在本次发布目标授权下执行；未运行额外 `i6` 或 `--live` 专项快照。
- **已知残余**：profile 自定义/未知 system section 原文保留，若变化仍可能改变 frontier；历史 runtime/time 已进入既有 Codex CLI 线程记录无法由投影层重写；compaction 裁剪未启用；DSH token-meter/Codex 原生 prompt 与工具定义成本不在本版；真实 token/缓存/摘要质量须显式授权 live 实验。

## v0.1.3：delegation-depth 清理与设置面板版本可见性（2026-12-17）

- **问题与边界**：Codex 路由不转发 DSH 工具，但真实子代理冷启动的 runtime-context 中仍带有
  `tool:subagent:depth` / `tool:subagent_fork:depth` 的“不要继续委派”提示；深度限制实际由
  DSH 宿主独立强制。设置面板也没有显示当前加载的插件版本，升级/重启后无法一眼确认生效构建。
  本版不动第三方 Profile 注入开关（v0.1.4）、不扩大过滤范围、不改宿主/用户 profile/旧历史。
- **Step 6A（depth 精确清理）**：`src/request-projection.ts` 的 `RUNTIME_DROP_SECTIONS` 仅新增
  `tool:subagent:depth`、`tool:subagent_fork:depth` 两个精确名称，不用通配；
  `PROJECTION_POLICY_VERSION=1`、adapter、v2 容器与动态摘要均不变。先以旧构建运行扩充后的
  `probe/scripts/v012-context-projection-check.mjs`：**178 PASS / 5 FAIL**（depth-only 未
  CLEARED、混合未删、冷启动泄漏、热启动重发）。更新源码并 `npm run build` 后同一探针：
  **183 PASS / 0 FAIL**。断言覆盖 depth-only→`CLEARED`、相似未知名
  `tool:custom:depth`/`tool:subagent:depth-extra` 保留、system/user 普通正文同文案不删、
  10a 冷启动无泄漏、10b 仅 depth 变化不重发且不重建。独立评审 `astra-v013-partner` 核对
  源码/构建产物及红绿证据后 **APPROVE**。
- **Step 6B（版本显示与构建同步）**：`package.json`/`package-lock.json` 版本升到 `0.1.3`；
  `npm run build` 追加 `node scripts/sync-client-version.mjs`，从 package.json 读取版本并幂等
  更新 `client.js` 中带 `// @sync package.json version` 标记的唯一 `PLUGIN_VERSION` 常量
  （值相同不写；直接 `writeFileSync` 覆盖，不宣称原子替换）。`scripts/verify.mjs` 保持直接
  `tsc` + 启动 client 摘要，d0 负责检出漂移而非门禁静默改写。`client.js` 的 loading/ready
  共用页头，`h2` 旁显示中英文版本 span（`pluginVersion`：`当前插件版本` / `Plugin version`）。
  `d0-client-render-smoke.mjs` 从仓库根 package.json 读取期望版本并捕获 locale 字典；发现并修复
  了初版 `includes('v0.1.3')` 会误放行 `0.1.3-rc.1` 的漏洞，改为精确匹配三态版本 span 全文。
  证据：正常 d0 通过（`version visible in loading/ready/read-only: true (pluginVersion v0.1.3)`、
  `version label has zh/en copy: true`）；临时 stale 版本 `0.1.2` 与 `0.1.3-rc.1` 负控均
  exit 1 且 version 断言 false；二次 build client hash 不变；`check-locale` 43/43 keys；
  sync 脚本在临时包把 0.0.1→9.9.9 并二次运行 hash 不变。
- **Step 6C（文档与离线收尾）**：同步 CHANGELOG/DETAIL/ARCHITECTURE/README 双语/AGENTS/ROADMAP；
  本机离线检查通过：`npm run typecheck`、`npm run smoke:client`、`check-locale`、
  `check-defaults`、`check-versions`、v012（183 PASS）、`d0-inject-check`、`git diff --check`。
  补充离线回归通过：`check-codex-schema`、`check-upgrade-tools`、`v011-protocol-contract`、
  `v011-aux-ownership`、`v011-store-contract`、`v011-execution-coordinator`、
  `v011-display-lifecycle`、`f0-turn-input`、`9c-resume-binding`、`9d-binding-persistence`、
  `9e-session-surface`、`h0-rpc-deadline`，以及 `npm pack --dry-run`（22 files；同步脚本未随包）。
  提交 `eea4060`（工作树干净）后，获授权运行完整 `npm run verify -- --quiet`：**29/29 ALL PASS**
  （typecheck/build、built output 与 commit 一致、version guard、schema、全部 v0.1.1/v0.1.2
  离线/假服务探针、model policy、thread filing、client injection、settings live、package shape、
  fixture digests，含真实 CLI/模型探针）。本记录的文档 follow-up 不改变已验证代码与测试。

## v0.1.4：第三方 Profile 注入开关（2026-12-17）

- **目标与边界**：默认不把已识别的第三方 profile 系统段传给 OpenAI/Codex；设置面板提供显式
  开关，默认 false，开启后原文透传。仅精确匹配七个 system 段（`dsh-purge`、`dsh-purge-tail`、
  `dsh-purge-boost`、`dsh-purge:probe`、`dsh-purge:post`、`dshpg-capabilities`、
  `agent-teams:usage`）；未知/相似前缀、`dsh-im:*`、官方提示、项目指令始终保留；始终清理的
  DSH 工具/CUA/PTC/技能目录/depth runtime 不因开关开启而恢复。不改宿主/token-meter/旧历史/
  摘要与存储容器。
- **Step 7A 前置失败与实现**：扩充 v012 探针（旧 fixture `dsh-purge` 改为
  `dsh-purge-custom` 保留未知段排序契约，新增七段 OFF/ON、中段 system 策略表、adapter
  默认/切换/请求快照/历史切换/零 RPC 断言）。旧构建 **203 PASS / 19 FAIL**；实现
  `Config.injectThirdPartyProfile`（`Volatile<boolean>`，schema 默认 false）、
  `ProjectionContext`/共享 `isDroppedSystemSection`、leading 与中段判定、`RouteRuntime`
  可选 getter（stream 首 await 前读取一次）后，v012 **223 PASS / 0 FAIL**。
  独立评审发现并修正两处假绿：受控段 sentinel 改为带闭合符 `THIRD_PARTY_SENTINEL[name]`
  防前缀冲突；`makeAdapter` 在 runtimeState 未提供开关时真正省略 getter；并增加
  `ensureServer` 翻转后已提交 frontierDigest 仍对应旧配置的断言。独立负控删除 ON 中
  `dsh-purge` 完整段后正确 222 PASS/1 FAIL。
  `scripts/check-defaults.mjs` 新增 volatile boolean default=false 断言（patch 省略由 schema
  默认值生效）；g0/i6 配置桩补 `injectThirdPartyProfile: { get: () => false }`。
- **Step 7B 实现与验证**：`client.js` 新增 zh/en `profile`/`thirdPartyProfile`/
  `thirdPartyProfileHelp`（locale 43→46），纠正 intro 为“不调用 DSH 工具 / DSH tools are not
  forwarded”；在模型卡与 CLI 卡之间新增 Profile Card + Checkbox 组件；`change` 仅对
  `injectThirdPartyProfile` 将 baseline 规范为 `section[key] === true`（缺字段等价 false），
  保存逻辑保持（显式 false 走 `set` 而非 `unset`）。d0 控件计数 4→5，模型 checkbox 用
  `toggleModel:` label 定位（P3-3c 用 find 而非索引），新增五项 Profile 交互断言：
  缺省 off 与 label/help key 可见、真实 updater ON→OFF 回 clean、保存 true 为 set、
  已存 true 关闭保存显式 set false。`npm run smoke:client` 通过；locale 46/46 keys 一致
  （双语键一致性由 `check-locale` 验证，d0 核对新增键与交互，不声称 d0 单独验证双语实际
  文案渲染）；`d0-inject-check` 全捕获；g0/i6 语法通过。
- **UI 专项独立验收**：GPT-6.3-Astra High UI 验收专家 `astra-ui-reviewer` 给
  **APPROVE**（版本双语文案、卡片顺序、缺省关闭、ON→OFF clean、显式 true/false、只读/忙碌
  态、README/DETAIL 一致）。按非阻断建议补了 checkbox `aria-describedby` 关联帮助文本，
  d0 标签/说明改用精确 span 匹配并把 draft updater 限定为 hook 槽位 3；复跑 smoke:client
  与 d0-inject-check 通过。
- **Step 7C 本地离线收尾**：版本升至 `0.1.4`（package/lock），`npm run build` 同步 `lib/` 与
  `client.js` 版本常量；d0 验证 `version visible ... v0.1.4`。同步 README 双语、DETAIL
  （投影/开关/历史边界/token-meter 及设置字段过期描述修正）、ARCHITECTURE、CHANGELOG、
  ROADMAP。离线通过：`npm run typecheck`、`npm run smoke:client`、v012 **223 PASS**、
  `check-locale` 46/46、`check-defaults`、`check-versions`、`d0-inject-check`、
  `git diff --check`；`check-lib-current` 在未提交工作树预期报新 `lib/` 未提交。完整
  `npm run verify -- --quiet` 已在干净提交 `5ffc467` 获授权运行：**29/29 ALL PASS**
  （typecheck/build、built output 与 commit 一致、version guard、schema、全部 v0.1.1/v0.1.2
  离线/假服务探针、model policy、thread filing、client injection、settings live、package
  shape、fixture digests，含真实 CLI/模型探针）。本记录的文档 follow-up 不改变已验证代码与测试。

## 后续修复：turn 空闲超时 180s → 1800s（2026-12-17）

- **触发**：v0.1.4 真实 `gpt-6.3-astra / high` 子代理长任务在 Codex 已执行多次原生工具调用后，出现
  约 184 秒无新 turn 事件（rollout 14:34:19→14:37:23），触发 adapter 既有硬编码
  `idleTimeoutMs=180_000` 的 `TIMEOUT`（`no activity for 180s`），DSH 自动重试；短 Terra low
  调用仍正常。v0.1.3→v0.1.4 diff 无超时逻辑变化，属既有超时策略偏紧。
- **实现**：`src/adapter.ts` 导出 `DEFAULT_IDLE_TIMEOUT_MS = 1_800_000`（30 分钟），构造默认值
  使用该常量并暴露 `idleBudgetMs` getter；`src/index.ts` 生产注入改传该常量（不再写死
  `180_000`）；`appserver.ts` 注释同步。其它控制面/存储期限未改，审计记录在仓库外
  `dsh-provider-codexcli-local/TIMEOUT-AUDIT.md`（thread/start 60s、resume/list 30s、
  turn/start 10s、initialize/RPC 60s、abort 1s、binding 4s、placement 4s/6s、catalog 6s 等）。
- **测试**：f0 新增默认常量与默认构造 adapter 预算断言（1800000ms），保留短超时 watchdog 路径；
  e0 测试桩统一改用 `DEFAULT_IDLE_TIMEOUT_MS`；g0 复核真实 `apply()` 注册 adapter 的
  `idleBudgetMs === 1_800_000`。结果：`npm run typecheck`、`npm run build`、f0、g0、e0、
  v012（223 PASS/0 FAIL）、smoke:client 全部通过。GPT-6.3-Astra High 审核子代理
  `astra-timeout-reviewer` 审核 APPROVE，建议的默认构造/生产实例预算断言与审计表修正已落实。
- **边界**：未运行完整 29 步 verify（本次未获真实模型调用授权）；运行中的 DSH 需重启才加载
  新的 1800s 预算。`docs/ROADMAP.md` / `docs/ARCHITECTURE.md` 的 v0.2.0 规划更新一并提交。

## v0.2.0：`codex-cli-agent` 本地子智能体与活动摘要（2026-12-17）

- **范围与原则**：基于现有 `codex-cli-chat` 的同一 adapter/app-server/catalog/projection/store/
  placement 增量扩展，不另建 runtime。新增默认 `codex-cli-agent` route、`codex-agent`
  tool-free preset（native registry `allow:[]`）与 `subagent_codex_local` Host tool
  （`inject:[agentPresets]`），默认委派模型 `gpt-6.3-astra`，不覆盖宿主 preset。
- **Agent 路由/答案正确性**：显式 `RouteMode`；agent route 的普通/sessionless 请求在 RPC 前要求
  `sessionRole==='subagent'`，辅助 purpose 仍 ephemeral；`resolveModel()` 在 agent mode 严格检
  查目录与启用模型；`maxRetries:0`。按 itemId 聚合 agentMessage，只在成功终态选择唯一最终答案
  （最后 `final_answer`，否则最后非 commentary，兼容 phase:null/partial-only）；commentary-only
  报 `EMPTY_RESPONSE`，failed/interrupted/disconnected/late-arrival 均不伪造。`tool:subagent_codex_local:depth`
  加入既有精确过滤集合，route capability 独立进入 frontier digest；chat 路径保持不变。
- **活动展示数据**：Codex `item/started` / `item/completed` 中 commandExecution/fileChange 只归一
  为可执行名/文件数量/状态/时间/omit count，不存参数、输出、路径、diff 或推理；命令安全首 token
  失败即降级 `command`（防环境变量值泄漏）。数据存插件自有 storageDomain（zod schema、串行写、
  flush、重开后 running→unknown/未完成步骤→failed、终态不回退、同 DSH turn 的 Codex thread/turn
  身份校验、唯一 omit 去重集合仅内存、50 步/256字符/64KiB）；退出前 flush 再 domain.close。缺
  storage、写失败、sink 抛错或 DSH turn 锚点异常均不影响答案/finish/binding。
- **授权读取与 UI**：Host `AgentActivityRemote` 用 TypertRemoteService + `@Remote({resources:{
  session:request=>request.sessionId}})`；真实 Gateway 测试 owner allow、guest 绑定自己的 session
  allow、跨 session/撤权 `remote-access/denied`。client.js 手写 strict direct descriptor 经
  `$mount` 后用 `ctx.inject(['remote.codexCliAgentActivity'])` 取动态 namespace，注册官方
  `conversation.chat.turnTail`。仅 `origin==='subagent'`、closed turn、同 session+turn 才显示，
  可折叠摘要不含原文；缓存按 session 合并并发读取（12 升序 turn=1 次 RPC）、独立 waiter 取消、
  不缓存 running/失败/不可用，消息完成后的新 turn 重新读取，切换到别 Session 时旧快照不显示。
- **关键评审修正（Astra High 多轮）**：测试假绿修正包括完整续聊历史+同 route 冷恢复对照；正确
  区分 route 切换与旧快照；真实 DSH runtime 的 tools=[]/model selection/settlement/cwd/sandbox/
  interrupt; model missing/disabled before thread-start；disconnect after completed command no
  `turn/start` replay。活动评审修正命令 env 泄漏、running/failed 迟到回退、锚点异常、跨调用串
  写、omit 列表挤爆64KiB、活动提前 completed；UI 评审修正真实 Cordis inject、跨 session stale、
  共享取消、running 缓存阻止重读。所有故障/负控都有对应离线断言或故意错误实现负红。
- **纯 chat 兼容性回归（S6 评审）**：活动 `storageDomain` 注入与 `AgentActivityRemote` 仅在配置
  存在 `mode:'agent'` route 时初始化；纯 `codex-cli-chat` 配置不再访问这两个设施，旧 g0/i6
  式仅含旧服务的模拟 Context 可正常 `apply()`。route 探针新增最小 Context 纯 chat `apply()`
  回归（inject 请求仅 settings 与 sessions/sandboxPolicy，无 storageDomain，注册1个chat adapter）。
- **设置页路由说明（2026-12-17 后续 UI）**：按用户确认的设计，把原“这是一条聊天路由”总说明
  改为中性模型路由说明；在已注册路由卡片内按 row `codex-cli-chat` / `codex-cli-agent` 于名称
  下各显示一行本地化小字（聊天：普通对话/无 DSH 工具；agent：子智能体委派/父需支持 DSH 工具/
  不向 Codex 注入 DSH 工具）。列表按 chat→agent→自定义排序；仅显示实际注册路由与已知 id 文案，
  chat-only 不出现虚构 agent 行，自定义 route id 不套文案。只改 client.js 文案/样式与 d0 断言，
  不动路由、存储或 profile 配置。d0 新增双路由/反序/chat-only/custom/中性 intro/双语 help 断言通过。
- **验证**：通过 typecheck/build、check-defaults、check-codex-schema、check-versions（含3个
  v0.2 runtime依赖同本地/宿主版本）、d0渲染与注入、f0、v012 223/0，新探针：route 14、
  answer 23、activity 30、integration 16、UI 25，全部 ALL PASS；`verify` 新增5个离线步骤，共
  34步。**未运行完整 verify/真实模型、未安装/重启真实桌面 profile 做视觉走查**（仍需单独授权），
  不宣称已验证 live 模型或实际桌面主题/窄屏体验。

## v0.2.1：修复旧 profile 无法自动获得 `codex-cli-agent` 的升级迁移（2026-12-17）

- **现象与根因**：v0.2.0 合入后，用户重启时先遇到本地 `main` 旧 `node_modules` 缺少
  `@deepseek-ai/dsh-storage-domain`（`npm ci` 修复插件加载）；随后发现旧 `desktop` profile
  已显式保存 `llm-codex-cli.config.routes` 只含 `codex-cli-chat`。DSH 的“bundle 默认 < 用户
  patch”使新版 bundle 的 Agent 默认永远被旧用户快照覆盖，要求手改 profile 不符合升级预期。
- **实现**：新增 `src/route-migration.ts`：code-owned `BUILT_IN_ROUTE_DEFAULTS`（chat introduced
  v1、agent introduced v2）；schema `routeDefaultsVersion` 默认1、`disabledDefaultRoutes` 默认[]，
  bundle patch 声明当前2。旧配置（无 marker）按 legacy1，运行时在注册 adapter 前立即合并缺失
  的 v2 agent default；已有 route（含自定义显示名/tools/serviceTier）不覆盖，其他 profile 字段
  保留。settings 可用时 apply 后 microtask 调用 `settings.mutate(ns, ops, revision)` 原子写回
  缺失的 `routes.<id>` 与 marker；`SETTINGS_CONFLICT` 至多重读重试3次，其他写失败只 warn，
  不阻断加载；第二次启动 marker=2 为 no-op。`disabledDefaultRoutes` 让旧/自定义 profile 显式
  opt-out；当前 marker 后删除 route 不再回填；未覆盖 routes 的 profile 继承 bundle 默认不写。
- **回归**：route 探针新增纯函数/迁移 ops/disabled/当前版本权威/冲突重试/最小 host 无 settings
  API 等断言；真实隔离 DSH integration 新增旧 chat-only profile 场景：无需手改/重启即成功
  `subagent_codex_local` + `send_message`，写回 agent 默认与 marker2 且保留 `My Codex CLI Chat`
  自定义名，第二次启动幂等保持2 routes。初版测试夹具因合成 profile 未启用 plugin bundle，
  DSH 报 `entry llm-codex-cli not found`；改为真实 bundle profile 后通过（非产品假绿）。
- **文档/版本**：版本升至 `0.2.1`；README 中英手动示例显式 `routeDefaultsVersion:2` +
  `disabledDefaultRoutes:[codex-cli-agent]` 保持 chat-only，并说明旧 profile 自动迁移；
  DETAIL/ARCHITECTURE/ROADMAP/CHANGELOG 同步 versioned defaults、冲突写回与 opt-out。
- **验证**：typecheck/build、`check-defaults`（新增 legacy schema1/current patch2 guard）、route
  29 PASS、integration 21 PASS、d0 39 PASS、其余离线回归与包形态（27 files）；迁移 PR 不运行真实模型（此前用户已授权并完成 v0.2.0
  真实 Terra low E2E 与桌面可见调用，修复不改变模型运行路径）。
- **评审 B-01 修正**：初版把“无用户 routes”误当继承 bundle 默认，但 DSH 以 profile config 块
  替换 bundle 块，schema 的 routes 默认 `{}` 会导致只注册新 agent、丢失 chat。现用原始
  `ctx.fiber.entry.options.config` 的 `routes` 存在性区分：未声明 routes → 从完整 built-in 表
  初始化（应用 disabled 列表，保存缺失 routes+marker）；显式空 map → 仍按 legacy1 只补 v2
  agent。route 新增未声明 routes、未声明+禁用 agent、未声明但 marker2、显式空 map 四组断言；
  integration 新增真实 DSH“仅 codexBin/threadSection”双路由委派与“未声明 routes + 禁 agent”
  chat 可用两组场景（21 PASS）。同时记录 disabled 仅移除路由、独立工具行仍可能列出并在调用
  时 NO_ADAPTER 的非阻塞边界。
- **评审 B-02 修正**：冲突重试后重新读取的 `descriptor.user` 若已显式声明 routes，必须以最新
  声明为准，启动时 `routesDeclared=false` 仅作缺失时的补充；新增“启动未声明 routes→冲突期间
  用户保存 marker2 chat-only→重读后 no-op，仅一次 mutate”纯反例。integration 1d 也改为默认
  model 真正经过 `codex-cli-chat → fake Codex`（断言 persistent thread/start + turn/start +
  final CHILD_OK），不再用父 fixture 的文本冒充 chat 可用，最终 29/21 PASS。

## v0.2.2：`codex-cli-work` 重命名、v3 迁移与 Agent 公共目录隐藏（2026-12-17）

- **范围**：用户接受拆版——v0.2.2 只做 Chat→Work 重命名、Agent 从普通模型入口隐藏及必要兼容；
  设置页整体 UI/即时持久化留到下一版 v0.2.3。用户明确当前开发态不要求迁移历史 OpenAI 主/子
  Agent 会话、旧模型选择或推理档位；当前 profile、正常新会话与固定委派仍需正确。
- **实现**：`codex-cli-work` 继续走内部 `mode:'chat'` 原执行路径；`codex-cli-agent` 的
  `listModels()` 返回空，但 adapter、preset、`subagent_codex_local`、`resolveModel()`、零重试、
  subagent 身份守卫与活动摘要保留。Route defaults bump 到 v3：旧 Chat 按重命名迁移，旧默认
  标签改 Work、自定义保留、disabled id 映射、主动删除不复活、零路由不注册空目录。Client 对
  保留 Agent id/mode 双重判非公共；Agent-only 健康 Unknown、忽略 known 缓存并禁用刷新；
  零路由显示不可用模型目录，不永久 loading。
- **阶段 A（重命名/迁移）评审证据**：首轮 FAIL——真实空 routes apply 复现
  `INVALID_DIRECTORY`；启动 `routesDeclared:true` 被冲突后的最新“未声明 routes”错误保留；
  整体写回还会覆盖其他 route 的解析表达式。修复后第二次 FAIL——`!!js` 整表 routes、动态
  disabled 列表或动态旧 Chat 路由会被写成解析值、推进 marker 或丢掉表达式。最终按 key 粒度
  写，CAS 重读以最新 user 声明为准；动态配置四类负控均 `failed + mutateCalls:0`。Astra 阶段 A
  PASS。route 探针 40 PASS，真实 DSH 新增显式 v2 fixture，integration 22 PASS。
- **阶段 B（Agent 隐藏/健康）评审证据**：首轮发现自定义保留 id 省略 mode 时被 schema
  物化为 chat（目录可见、retry=2）；修复后客户单仍只看 materialized mode，且动态
  `mode: !!js "'agent'"` 被按原始表达式误拒。最终保留 id 的执行身份与客户端过滤独立于
  schema 缺省；声明动态 mode 时取解析值判断，解析为 agent 正常注册、解析为 chat 告警拒绝。
  d0 实际执行 Agent-only 目录 effect/刷新 handler：catalogCalls=0、mutateCalls=0、不渲染
  `gpt-6.2-sol` 缓存；初始 snapshot loading 不提前写 ready。Astra 阶段 B PASS；route 47 PASS，
  integration 23 PASS。
- **离线验证**：24 个离线探针全过；route 47、integration 23、d0 39、v012 223/0；
  `typecheck`、`build`、`check-defaults`、`check-lib-current`、`check-versions` 通过。
  未运行默认含真实 CLI/模型回合的完整 `npm run verify`；本版验收使用 fake Codex/脚本父模型。
- **真实浏览器走查**：独立 DSH 0.3.0-rc.3 Web profile 从旧 v2 `codex-cli-chat` 自定义标签启动，
  真实 Chrome/CDP 确认重启后 profile 持久化为 `codex-cli-work` + custom label + Agent mode
  与 marker 3；右下普通模型菜单实际只渲染一个 Work 组与一个 fake 模型，页面/菜单无 Agent 组。
  设置页真实渲染 v0.2.2、Work/Agent 两行、隐藏入口说明且 1440 宽无横向溢出。证据保存在
  仓库外本地 `dsh-provider-codexcli-local/v0.2.2/model-picker-walk-report.json` 与截图；只走真
  本地页面与 fake catalog，不调用真实模型。
- **发布形态**：`package.json`/lock/client 同步 0.2.2；中英 README、DETAIL、ARCHITECTURE、
  MAINTAINER-GUIDE、ROADMAP、CHANGELOG、AGENTS 同步公开名称、隐藏入口、迁移范围与历史会话
  不兼容边界；`npm pack --dry-run` 27 files（约 132 kB packed），`lib/` 与源码一致。
- **终审文档修正**：Astra Stage C 首轮仅文档 FAIL。修正 README 中英“省略 routes 不提供路由”
  的旧说法（v0.2.2 先初始化 canonical Work+Agent 再应用禁用项；当前版本显式空表允许零路由）；
  DETAIL 把 `codexBin` 变更后的自动重试明确限定为 Work，Agent 零重试不自动重放，并补模型列表
  章节的子会话重选/标签限制；KNOWN 恢复截至 v0.1.4 的历史 `codex-cli-chat` 名称及事实，另注
  当前固定委派走 `codex-cli-agent` 但仍持久化可续聊线程。设置页路由列表改称“设置快照中配置”
  而非运行时注册表。生产逻辑无改动。

## 升级兼容性检查与基线 promote（codex-cli 0.178.0 → 0.179.0，2026-12-18）

- **范围**：本机 CLI 升级到 `codex-cli 0.179.0`（候选审计时基线 anchor 为 0.178.0）。按
  `docs/CODEX-UPGRADE.md` 执行 L0 audit / L1 handshake / L2 真实回合，并用无推理的真实
  CLI 探针 e0、i2 做定向验证；不改 `src/` 或 `lib/`，验证通过后按授权 promote anchor。
- **L0/L1/L3**：`upgrade:audit` 为 `PASS_WITH_REVIEW`：JSON 499→499（8 changed）、TS
  842→843（+1）、definitions 938→939（+1、3 changed）；映射面 13 requests/12 responses/
  6 notifications 无缺失、分支无变化、88/88 正负控通过。实际消费的传递变化只有
  `ThreadStartParams`/`ThreadStartResponse` 新增可选 `isolatedDynamicTools`（插件不发送、
  不读取）；`ConfigRequirements` 新增可选 `workspaceAnnouncements` 不被调用；
  `CommandExecutionRequestApprovalParams`/`ServerRequest` 仅 `approvalId` 描述变化
  （沙箱重试保留同一 `itemId` 并分配新不透明 id），类型未变，插件始终 `approvalPolicy:
  'never'` 且按方法名自动 decline，不消费 `approvalId`。`upgrade:check` L1 SMOKE PASS
  （userAgent `codex_exec/0.179.0`、model/list 9、catalog 9、首项 gpt-6.3-astra 258400/7 efforts）；
  `e0-model-policy-check`、`i2-policy-matrix-check` 均 ALL PASS。
- **L2 首次失败与根因**：`npm run upgrade:check -- --live` 的真实回合本身成功（isolated
  临时 `CODEX_HOME`，gpt-6.3-astra，finish stop，3 chunks，文本 `COMPAT_OK`，store delta 1，
  rollout 存在），但 `it is the DSH group, not another one` 与 `the DSH group was not
  duplicated` 两条失败。根因是探针腐化而非 CLI 回归：adapter 在 `8e2deed` 后把归组交给
  可选的 `PlacementManager`，9b 的 runtime 仍只给 `threadSection`，没有
  `sessionCoordinator`/`placementManager`/`importBindings`，于是归组分支被跳过，隔离库中
  既无线程 section 也无 DSH 行。另用无模型直接 RPC 对 0.179.0 验证：`threadSection/list`
  → `threadSection/create {name:"DSH"}` → `thread/start` → `thread/section/move` →
  `thread/read` 读回 section id 全部正常。
- **探针修复**：只改 `probe/scripts/9b-upgrade-compat-check.mjs`。live 在隔离 home 下用临时
  binding 文件构造真实 `BindingStore → SessionCoordinator → PlacementManager({scopeName:
  () => 'DSH'})`，通过共享的 `makePlacementRuntime()` 注入 runtime 并调用
  `adapter.importBindings()`；正常路径检查 `flush()` ack 并 flush/close，异常路径 finally
  尽力停止 child、恢复 env、清理临时目录。`makeRuntime` 对“有命名 section 但缺
  sessionCoordinator/placementManager”直接抛错；self-test 新增负控（缺 wiring 被拒绝）与
  正控（共享 builder 注入真实 coordinator/placement manager 实例）。不做 static 文本匹配
  守卫，避免复审指出的假绿。探针 adapter profile 显式 `mode: 'chat'`。
- **修复后验证**：`9b --self-test` SELF-TEST PASS（含新增两条）；`check-upgrade-tools`
  ALL PASS；`typecheck`、`git diff --check` 通过。官方 `npm run upgrade:check -- --live`
  最终输出 `UPGRADE CHECK PASS (L0 + L1 + L2)`：隔离 `CODEX_HOME`，gpt-6.3-astra，
  finish stop、3 chunks、文本 `COMPAT_OK`、isolated binding store writes accepted、store delta 1、
  thread `01a2895d-e79f-7ee2-94d3-e49899883e32` 与回合命名一致、DSH group 与 section id
  一致且仅 1 行、rollout 存在。修复前的独立 scratch 复跑与官方修复版均通过（均只消耗小回合）。
- **Astra（codex-cli-agent GPT-6.3-Astra High）独立审核**：结论 `PASS WITH NOTES`。确认
  诊断成立、修复与生产 `index.ts` 接线一致、真实 L2 证据非假绿、现有证据足以判定“已验证
  的现有功能无需修改运行代码”，可进入 promote；i5/i7/i6 等按风险面列为 NOT RUN，不夸大为
  全部行为已验证。审核指出初版 static 正则守卫存在假绿（删除 live 参数或属性仍 PASS），已
  按上述共享 builder + 抛错/self-test 正负控替换；并采纳 flush ack 检查、显式 mode:'chat'
  及本记录。最终复核 `PASS`（三组内存负控确认缺少 wiring 均失败）。完整 `verify` 未运行。
- **基线 promote（2026-12-18）**：用同一个已审计的 `codex-cli 0.179.0` 二进制重新生成并
  整体替换 `probe/codex-schema`（499 文件，摘要
  `735fb8819db24b3312e3e2d159a48c7ca6aaca1eea316468e64d6b11e1354c04`）与
  `probe/app-server-ts`（843 文件，含新增 `v2/WorkspaceAnnouncement.ts`，摘要
  `ff9fa2811beced60adcafc5db748e0029b973dd0218ac6cba38aeb4c0fca20fd`）；
  `probe/codex-schema.anchor.json` 版本改为 `0.179.0`，摘要由
  `scripts/lib/codex-anchor.mjs` 的 `digestDirectory()` 计算。活跃夹具/探针版本同步到
  0.179.0：`scripts/lib/codex-fixtures.mjs`、`v011-protocol-contract-check.mjs`、
  `v011-display-lifecycle-check.mjs`、`v020-fake-codex.mjs`；`probe/README.md` 更新当前
  验证基线，`docs/CHANGELOG.md` 增补 0.179.0 验证说明。新增无推理真实 CLI 证据
  `probe/evidence/policy-matrix-0.179.0.json`（18 arms、failed=0）。
- **promote 后门禁**：`scripts/check-codex-schema.mjs` ALL PASS；`check-lib-current` 通过；
  `typecheck` 通过；`npm run upgrade:check`（同版本候选）L0 `PASS`（0 files changed、88/88）
  且 L1 `SMOKE PASS`；`check-upgrade-tools` ALL PASS；离线探针 v011/v012/v020、设置/目录/UI
  等全部通过（UI 探针在本机补装未保存的 jsdom 后 ALL PASS）。`npm run check:versions` 的
  Codex 行为 `codex 0.179.0 at codex (anchor 0.179.0)`，但本机 DSH 已为 0.3.0-rc.4 而
  `verified-compat.json` 仍记录 rc.3，故版本守卫因既有 DSH 运行时漂移失败；本轮未修改
  `verified-compat.json`、DSH 或其他 provider，完整 `npm run verify` 未运行。promote 后
  复跑 `npm run upgrade:check -- --live`：L0 `PASS`、L1 `SMOKE PASS`、L2 `ALL PASS`
  （gpt-6.3-astra、finish stop、3 chunks、文本 `COMPAT_OK`、binding store writes accepted、
  DSH group 一致且 1 行、thread `01a28964-01b4-7312-a9ba-21f079880e02` 与回合命名一致、
  rollout 存在）。

## DSH 0.3.0-rc.3 → 0.3.0-rc.4 兼容基线更新（2026-12-19）

- **触发与结论**：桌面 DSH 升级到 `0.3.0-rc.4`，版本守卫按预期报旧基线。审计了 14 个
  DSH 相关包：对 compat 固定集中的 8 个 DSH 包逐文件比较 rc.3 与 rc.4 npm tarball；
  对 `package.json` 直接声明的另外 6 个 DSH 包比较本地 rc.3 node_modules 与 rc.4 tarball。
  两组均仅 `package.json` 的版本与内部依赖 pin 变化；`lib/types/` 下全部 `.d.ts` 声明、
  `lib/index.js` 与 `src/*.ts` 源码逐字节相同。未发现需要修改 `src/` 或 `lib/` 的
  协议/类型/运行时变化，Codex anchor 不变。
- **基线更新**：
  - `package.json` 的 `engines.dsh` 改为 `^0.3.0-rc.4`，12 个直接声明的 DSH devDependencies
    精确 pin 到 `0.3.0-rc.4`；`npm install --package-lock-only --include=peer --force`
    重新解析后 lock 中 43 个 DSH 包全部为 rc.4，其他依赖版本无变化；`npm ci --include=peer`
    干净安装通过，本地 node_modules 无残留 rc.3 DSH 包。
  - `compat/tarballs/` 替换 8 个 DSH reviewed tarball 为 rc.4（`dsh-brand`、`dsh-llm`、
    `dsh-sdk-protocol`、`dsh-session`、`dsh-settings`、`dsh-sandbox`、`dsh-sandbox-policy`、
    `dsh-working-directory`）；cordis 4.2.1、cordis-plugin-loader 1.2.1、cosmokit 1.10.1、
    schemastery 3.20.1 保持不变。`dsh-sandbox` 与 `dsh-working-directory` 仍作为允许的传递
    依赖，不新增直接声明。
  - `verified-compat.json` 更新为 `installedDshVersion: 0.3.0-rc.4`、`verifiedAt:
    2026-12-19`，12 个包的本地声明、reviewed tarball integrity/声明与运行时哈希重新生成。
  - **运行时哈希口径修正（Astra 评审选择 A）**：`installedRuntimeFiles` 从 reviewed rc.4
    tarball 提取上游字节哈希；rc.3 manifest 曾混入 4 个本地 `[dsh-purge]` 安装态哈希，本轮
    恢复上游基准。未修改守卫逻辑或增加补丁白名单。
- **真实宿主集成探针修复**：`probe/scripts/v020-agent-integration-check.mjs` 原先通过
  `which dsh` 解析到 NVM 全局 rc.3，而 Desktop 实际运行 rc.4，且 Desktop launcher 的相对
  路径无法推导模块根，导致“全部 PASS”并不能证明 rc.4 集成。现支持 `DSH_INSTALL_DIR`
  （向上定位包含 `dsh-llm`/`dsh-agent-preset`/`dsh-base`/`dsh-headless`/`dsh-sdk-protocol`
  的依赖模块根）与 `DSH_BIN`，显式 `DSH_BIN` 先于 npm 布局推导，默认优先 Desktop 安装与
  `/usr/local/bin/dsh`，回退时从 `which dsh` 的包目录解析 `dsh/node_modules/@deepseek-ai`
  （不把 CLI 包目录与其依赖目录混为一谈）。启动前读取依赖模块根的
  `dsh-llm/package.json` 版本与 `dsh --version`，并要求 CLI、模块、`verified-compat.json`
  基线三者一致，不一致立即 exit 1 并打印来源。负控实测：
  - `DSH_BIN` 指向 NVM rc.3、模块为 Desktop rc.4：拒绝（cli rc.3 vs modules rc.4）。
  - `DSH_BIN` 与 `DSH_INSTALL_DIR` 均指向 NVM rc.3（npm 嵌套布局，CLI 与模块同旧版本）：
    正确解析到 `.../dsh/node_modules/@deepseek-ai`，并因 modules rc.3 vs baseline rc.4 拒绝，
    无 ENOENT 假绿。
  修复后 Desktop 正控打印
  `DSH runtime: 0.3.0-rc.4 (bin=/usr/local/bin/dsh, modules=/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai)`
  且全部集成断言 PASS（父委派、续聊与同一线程复用、活动持久化、旧 profile 迁移、模型拒绝、
  中断、无 preset registry 的 Work 路径等；该探针 `threadSection: ''`，不验证 DSH 分组落库）。
- **验证**：`node scripts/check-versions.mjs` 输出 `codex 0.179.0 at codex (anchor 0.179.0)`、
  `type-surface verified: DSH 0.3.0-rc.4 with 12 packages at 2026-12-19`，并报告
  `runtime baseline differs: 4 file(s) (informational...)`（仅 `dsh-session`、`dsh-settings`、
  `dsh-sandbox`、`dsh-sandbox-policy` 的 `lib/index.js` 本地补丁）与 `version guard ok`；
  `node scripts/check-versions.mjs --strict-runtime` 恰好失败于上述 4 个文件。
  `typecheck`、`build`、`check-lib-current`、`check-client-runtime`、`check-codex-schema`、
  `check-upgrade-tools`、`git diff --check` 通过；27 个无模型推理检查全部 PASS（含实际运行
  rc.4 Desktop 宿主的 v020 集成探针、v023 React UI/设置集成、v011/v012/v020 系列，以及
  会启动真实 Codex app-server 读取模型目录但不调用模型的 e0，另有 f0、9c/9d/9e、d0、h0
  等）。完整 `npm run verify -- --quiet` 含真实模型回合，未获得本轮真实模型调用授权，
  标记 `NOT RUN`，不宣称全量验证通过。
- **Astra 评审**：方案评审 `PASS WITH NOTES`，确认仅 `package.json` 变化、固定集为 12 包
  （8 个 DSH tarball 更新）、4 个本地补丁 drift、选择上游哈希方案 A、并指出原集成探针实际
  使用 rc.3 的验证缺口。上述意见已全部采纳；提交前最终复核结果另记于 PR。
