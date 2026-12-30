# 修复推进记录（逐点验收）

历史规则（早期阶段记录，不适用于当前流程）：每点实现 → `npm run verify` → 三位评审（Kimi / GLM / MiniMax）确认 → 记录 → 才做下一点。

## 正式验证基线推进：DSH 0.4.0-rc.2（2026-12-30，插件 1.1.1）

- **范围与结论**：本机 DSH Desktop、内置 CLI 与 `/usr/local/bin/dsh` 均已升级到 `0.4.0-rc.2`（PATH 中 nvm `dsh` 仍为 0.4.0-rc.1）。兼容性检查发现插件原有 `^0.4.0-rc.1` 在 DSH 运行时本可加载 rc.2（实测 profile 中 `1.1.1` 为 enabled 且无 incompatible-version），但仓库 `scripts/check-versions.mjs` 的正式 `--host` 守卫要求 `engines.dsh` 下界与正式验证基线版本完全一致。因此按仓库既有规则将正式基线与 `engines.dsh` 一并推进到 `^0.4.0-rc.2`（声明范围随之不再包含 0.4.0-rc.1；1.1.0 包仍保留 `^0.4.0-rc.1`）。
- **审计与证据**：对比本地 rc.1 与 npm rc.2 的 24 个相关包，`lib/types/*.d.ts` 全部 0 changed / 0 added / 0 removed；候选版本守卫（0.4.0-rc.2）为 `PASS_WITH_REVIEW`（仅版本 pin、下界与 4 个既有本地 `[dsh-purge]` 补丁差异）；临时副本以 `--include=peer` 全新安装 rc.2 后 `typecheck`、`build` 均通过；真实 0.4.0-rc.2 Desktop 宿主（假 CLI/假父模型）`v020` 候选集成探针 ALL PASS（35 项）。核对升级指南索引：无 `v0.4.0-rc.1` 段，`v0.4.0-rc.2/new-text-file-permissions`（新建文本文件默认权限 0644）不影响插件（绑定写入显式 `mode: 0o600`，不使用 `ctx.fs.writeText`）。无 `src/`、`lib/` 运行代码改动。
- **基线更新**：`package.json` 的 `engines.dsh` → `^0.4.0-rc.2`，18 个直接 DSH devDependencies pin 到 `0.4.0-rc.2`（cordis 4.3.0、cordis-plugin-loader 1.3.0、cosmokit 1.11.0、schemastery 3.21.0 不变）；删除旧 lock 后以 `npm install --include=peer --registry=https://registry.npmjs.org` 全新生成 `package-lock.json`。替换 `compat/tarballs/` 中 8 个 DSH tarball 为 `0.4.0-rc.2`（4 个基础包 tarball 不变）；`verified-compat.json` 更新为 `installedDshVersion: 0.4.0-rc.2`、`verifiedAt: 2026-12-30`，沿用上游 tarball 运行时哈希方案。同步 README/README.en/DETAIL/DETAIL_EN、ROADMAP、MAINTAINER-GUIDE、CHANGELOG 1.1.1 段及探针夹具版本（候选 fixture 改用下一版 `0.4.0-rc.3`）；Web 热换说明保持仅引用 0.3.0-rc.5 实测并注明 DSH 0.4 系列尚未复验。
- **验证与边界**：正式 `check-versions.mjs --offline` 与带 `0.4.0-rc.2` Desktop 源的 `--host` 均 `version guard ok`（后者仍报告上述 4 个本地补丁文件 informational drift）；最终 `npm run verify -- --offline --quiet` → `OFFLINE PASS`（7 项 NOT_RUN），同 Desktop `0.4.0-rc.2` 源下 `--host` → `HOST PASS`（4 项 NOT_RUN）。独立 Astra（`gpt-6.3-astra`，high）提交前复核为 **PASS WITH NOTES**、无提交阻塞项（独立重算 12 tarball 摘要/声明/运行时哈希一致，临时副本复现 offline/host PASS 与 `npm ci --include=peer`）。本轮未调用真实模型、未修改宿主或 profile；`--cli`/`--live`/`--full` 层与真实 Web 热换仍未覆盖。

## 1.1.1：错误诊断、模型设置入口与 CLI 版本来源（2026-12-28）

- **错误提示**：在 1.1.0（`4399307`）基线上新增 `probe/scripts/v020-agent-answer-check.mjs` 断言矩阵后为 101 PASS / 12 FAIL：普通/子会话（统一内置路由）× 认证/限流 × failed 终态/独立非重试 error 共 8 例，加 1 个 `other` 类型、2 个未知对象与 1 个已知 HTTP 状态对象；失败均是协议原文/附加详情被拼进消息或缺少有界诊断。首版修正一度把未知 `{unauthorized:{...}}` 对象误判成认证并带出非协议对象的 HTTP 状态，最终实现只按明确协议字符串和已知 HTTP 对象变体判定。修复只改展示：`unauthorized`/`rateLimitExceeded` 给出可操作中文提示，已知 HTTP 对象变体只保留合法数值状态，其他通用诊断；保留 `SERVER`/`TRANSPORT`、停止原因、一次派发、重试策略与 `withPostDispatchHintText`，`transport/closed` 与其它 `describe()` 用途未动；未新增载荷日志。最终 v020 为 113 PASS / 0 FAIL；f0、v024-chat-retry、v024-turn-late-ack、p0（旧“回显 CLI 原文”断言更新后）均 ALL PASS。真实隔离 DSH 宿主 + 假 CLI 模拟认证失败复测（0 真实推理、0 自动重试）为 `turnStarts=1 actions=1 retries=0 attempts=1`、`turn/end` 为 error/`SERVER`，仅消息内容变化、手动继续资格保持；把同一终态码替换成 `AUTH` 的反例则丢失 Chat 自定义消息与手动继续资格。全程未运行真实推理测试。
- **模型设置入口**：`client.js` 仅当可选 `settingsNavigation` 可用时在 `settings.models.footer` 注册一次入口，目标为页面 ID `dsh-provider-codexcli`（配置命名空间 `llm-codex-cli` 不可导航）；无导航不注册、原页仍可用。`probe/scripts/v023-ui-react-check.mjs` 同一组件探针覆盖中英文标签、可聚焦按钮、点击导航、零配置写入、不追加目录读与错误目标负控；入口数量负控为旧版 0 个、新版 1 个。
- **CLI 版本与来源**：`CatalogRemote` 的 Owner 只读返回可选顶层 `cliVersion`，仅当前 `server.accepting && runningBin === configuredBin()` 时从握手 `userAgent` 提取 `<product>/<x.y.z>`（忽略 `--version` 预读、OS 与客户端尾部），无握手/切换后不返回；`settings-catalog-client.ts` 只接受三段数字 `x.y.z`，非法/缺失仅影响显示，不参与 `catalogIdentity`/`sameCatalogEvidence`/TTL/写入判断；设置页从生效 `snapshot.value.codexBin` 判断 PATH/自定义路径，草稿不改变来源显示。v024-settings-catalog-client、v024-catalog-remote、v024-catalog-remote-wiring 均 ALL PASS；wiring 覆盖预热 `--version` 0.166.4 与握手 `codex_exec/0.180.1`（含 OS/客户端尾部）不同、切换到 B 后冷读未确认、B 热读 `0.181.2`、Owner 读取零新增 CLI 调用；v023 组件断言 ALL PASS。
- **文档与构建**：package/lock 对齐 1.1.1，`npm run build` 同步 `client.js` 版本常量与嵌入 runtime；中英文 README、DETAIL、CHANGELOG、ARCHITECTURE 与本账本同步。未提交、未发布。

## 正式升级兼容性：DSH 0.4.0-rc.1（2026-12-27，发布版本 1.1.0）

- **范围与结论**：在插件 1.0.0 的 `main@b233cef` 基线上核对 DSH Desktop 0.4.0-rc.1（内置 CLI 同为 0.4.0-rc.1；PATH 中 `dsh` 仍为 0.3.0-rc.5）。拒载仅因 `engines.dsh: ^0.3.0-rc.5` 不接纳 0.4.0-rc.1。升级声明并安装 0.4.0-rc.1 类型包后，未发现需要修改 `src/` 或 `lib/` 业务代码的破坏性变化；本轮更新兼容基线、审阅证据、活跃引用与客户端服务键。版本号随后由 1.0.0 升至 1.1.0，保持插件独立 semver。
- **DSH rc.5 → 0.4.0-rc.1 审计**：比较 24 个相关包（18 个直接 DSH devDependencies、固定 compat 集传递包 `dsh-sandbox`/`dsh-working-directory`、基础依赖 cordis/loader/cosmokit/schemastery）的声明与运行时；声明有变化的包括 cordis、dsh-api-gateway、dsh-app-boot、dsh-llm、dsh-session、dsh-subagent、dsh-tools 等，但插件在 npm 0.4.0-rc.1 类型包 + `--include=peer` 下 `npm run typecheck`、`npm run build` 均通过；v020 候选宿主集成探针在临时放宽 engines 后 ALL PASS（真实 0.4.0-rc.1 宿主 + 假 CLI/父模型）。升级指南 v0.4.0-alpha.1/2/3 共 28 项核对，未发现必须修改业务代码的破坏面；客户端旧点号关联服务键在 0.4.0-rc.1 仍兼容，本轮已迁移为冒号形式。
- **DSH 基线更新**：`package.json` 的 `engines.dsh` → `^0.4.0-rc.1`；18 个直接 DSH devDependencies 升到 0.4.0-rc.1；cordis 4.3.0、cordis-plugin-loader 1.3.0、cosmokit 1.11.0、schemastery 3.21.0；重新生成 `package-lock.json`，`npm install --include=peer --registry=https://registry.npmjs.org` 全新安装通过（peer 包 `dsh-agent`/`dsh-attachment`/`dsh-error` 自动装齐）。`compat/tarballs/` 替换全部 12 个 tarball；`verified-compat.json` 更新为 `installedDshVersion: 0.4.0-rc.1`、`verifiedAt: 2026-12-27`，12 包声明、tarball integrity/声明和上游运行时哈希重新生成（继续采用上游哈希方案 A，不写本地补丁哈希）。同步更新 README/DETAIL、`v030-delegation-check.mjs`、`v024-dsh-source-check.mjs`、`v024-runtime-guard-check.mjs`（candidate fixture 使用下一版 0.4.0-rc.2）、`v024-delegation-defaults-wiring-check.mjs` 等活跃引用；历史 FIX-LOG、旧 CHANGELOG 与 MAINTAINER-GUIDE/ROADMAP 中的历史测试记录保持不变。客户端 `client.js` 的 7 个 Cordis 关联服务注入键迁移为冒号形式（`remote:settings`、`remote:models`、`remote:codexCliAgentActivity`、`remote:codexCliCatalog`、`remote:codexCliSpeed`、`remote:codexCliDelegationSettings`、`remote:codexCliModelScope`），属性访问保持点号。
- **DSH 验证**：`node scripts/check-versions.mjs --offline` → `type-surface verified: DSH 0.4.0-rc.1 with 12 packages at 2026-12-27`、`version guard ok`；带显式 0.4.0-rc.1 Desktop 源的 `node scripts/check-versions.mjs --host` → `runtime baseline differs: 4 file(s) (informational...)`（仍仅 `dsh-session`、`dsh-settings`、`dsh-sandbox`、`dsh-sandbox-policy` 的本机 `[dsh-purge]` 补丁）与 `version guard ok`；`npm run verify -- --offline --quiet` → `OFFLINE PASS`（7 项 host/cli/live NOT_RUN）；带显式 0.4.0-rc.1 Desktop 源的 `npm run verify -- --host --quiet` → `HOST PASS`（4 项 cli/live NOT_RUN，含 version guard host、真实 0.4.0-rc.1 宿主 v020 集成、g0 fake-path）。受影响探针 `v024-client-gateway-remote-check`、`v024-delegation-defaults-wiring-check`、`v024-dsh-source-check`、`v024-runtime-guard-check`、`v030-delegation-check`、`v023-ui-react-check`、`v024-cli-draft-conflict-check` 均 ALL PASS。
- **未运行/边界**：完整 `npm run verify -- --cli` / `--live` / `--full` 仍按仓库阶段 NOT_RUN/BLOCKED，不宣称全量 verify 通过；未运行真实模型/真实 CLI 回合、真实浏览器交互或正式 Desktop 页面验收；`--strict-runtime` 预期仍因上述 4 个本地补丁文件失败；本次未修改宿主 DSH、用户 profile 或正在运行的 Desktop 安装，插件 profile 的旧 tarball 需在退出 DSH 后重新打包安装才能解除拒载。
- **独立复核**：新拉起 Astra（`gpt-6.3-astra`，high）做提交前复核。首轮 FAIL 仅因两处文档事实问题（README 仍引导 DSH 0.4.0-rc.1 用户安装旧 1.0.0 发布包；Web 热换实测被误归属到 0.4.0-rc.1），修正后二次复核 PASS，无剩余提交阻塞项。

## 1.0.0：模型范围保护、停机换装恢复与发布文档（2026-12-25）

- **S1 模型范围写入保护**：保留同一份 `models` 设置、显式 `[]` 与缺省继承的原始属性含义。新增 `src/model-scope.ts` 在插件自己的 fiber 上监听 `internal/config`：原始 `models` 变化没有本次实例许可时直接拒绝，`authorizeOwner` 的 guard 放在许可内并在校验点复核；新版页面通过 `codexCliModelScope/save` 的明确 `set models` 写回，复用原生 settings 的持久化、冲突和回读语义。离线负控确认旧通用入口的 `mutate`/`update`/`replace`/`unset` 改不了有效范围，排队期间取消不会提交；新入口成功保存显式 `[]` 和恢复列表，旧配置与回退保留。永久覆盖见 `v100-model-scope-check.mjs` 及更新后的 bridge/UI/CLI 夹具。
- **S2 隔离 Desktop 停机换装与备份回退**：使用真实 Desktop 自带 DSH 0.3.0-rc.5 的 `initProfile` 与 `plugin add --offline`，在隔离合成 Desktop profile 中验证 `0.3.13 → 0.3.99` 安装文件逐文件摘要一致、6 类配置/数据不变；模拟候选配置/数据漂移后，仅重装旧包仍保留漂移，随后用备份旧包与备份文件完整恢复，版本、依赖、安装树与原配置/数据回到基线。未启动图形 Desktop、真实 CLI 或线上推理；业务功能由独立验收另行覆盖。
- **S3 版本、许可证与文档**：仓库版本与 `package-lock.json` 根包对齐 `1.0.0`，`client.js` 版本常量由构建同步；新增标准 MIT `LICENSE`，`package.json`/lock 根包 `license=MIT` 且保持 `private: true`，包白名单与形态门禁要求 `LICENSE`；独立更新器脚本携带 MIT 声明且不改逻辑。`v024-delegation-defaults-wiring-check.mjs` 去掉 `0.3.4` 硬编码，保留 lazy guard/preset-tracker 接线断言并新增非 lazy/缺 guard 负控。中英文 README、插件详情、CHANGELOG、ROADMAP、ARCHITECTURE、MAINTAINER-GUIDE、CONTRIBUTING 与 KNOWN-ISSUES 同步；CHANGELOG 1.0.0 仅保留面向使用者的中文与简短英文发布说明。
- **S3 独立评审结论与边界**：统一路由下，旧版通用写入对 1.0.0 服务的有效模型范围已被阻止；主会话和子会话中被禁用的模型均零派发。历史宿主能否全面撤销旧连接仍未证实，不改旧判定器，也不把结论外推到其他设置或未来使用相同专用接口的版本。`model-policy`、`thread-filing`、`settings-live` 三条 verify 继续 `BLOCKED`。独立评审已分别跑过 e0 合成目录、9a 合成线程、g0 fake-path、接线探针和 S1 新探针，均通过；本轮不重复运行或修改这些门禁。
- **本阶段验证**：`npm run typecheck`、`npm run build`、`d0-client-render-smoke.mjs`、`v023-ui-react-check.mjs`、`v024-package-gate-check.mjs`、`v0310-release-update-check.mjs`、`v024-delegation-defaults-wiring-check.mjs`、`check-client-runtime.mjs`、`check-probe-index.mjs`、`v024-probe-index-check.mjs` 均通过；用户文档链接/双语/许可证检查和 `releaseNotesFrom('1.0.0')` 检查通过。未执行真实 CLI、真实推理或完整 live/full 验证，不宣称所有门禁已通过。

## 0.3.13 个人体验版：会话归档联动与原生已归档任务界面（2026-12-25）

- **范围与实现**：只响应宿主 `workspace/session-archived` / `workspace/session-unarchiving`。`src/archive-link.ts` 用 `subagents.listDescendants` 的真实归属加 root 自身选候选，剪掉已独立归档后代；归档/恢复共用受管判定（binding、placement 当前确认、实际分组、最近完成回合、非忙/未接管、`threadSection` 启用且匹配），只对当前有效 Codex 线程做原生归档/恢复。独立 storageDomain 按 root 仅记录本次原生归档成功的线程；恢复只处理仍存在且仍属原会话的记录。正常换代移到「DSH · 历史」、手动移组/接管、外部已归档、忙碌与未受管线程保留原状；不扫描用户历史、不唤醒会话、不跟随删除、不 `thread/delete`。
- **真实 CLI 反例决定恢复路径**：Codex CLI 0.180.0 对本地回环假上游的隔离实测（零线上推理）表明，已归档时 `thread/resume` 失败，重复 archive/unarchive 报错；`thread/unarchive` 后仅线程文件恢复，同进程直接 `turn/start` 报 `thread not found`，重新接入并 `thread/resume` 后新回合正常，前问/前答/本轮问题各一次。故恢复成功只调用 adapter `markThreadNeedsResume`，把匹配空闲本地缓存置 `restored=true` 而保留 binding，让下一轮既有 `bindThread` 走 `thread/resume` 与最新 completed 回合校验；冷实例 `importBindings` 本就 restored。遗漏该标记的热恢复负控由 `v0313-archive-link-check.mjs` 固定为 `turn/start` 失败。
- **接线与记录的前置失败**：早期实现 apply 时同步 `ctx.get('storageDomain')` 再决定是否 inject，真实 rc.5 晚到依赖导致两个方向均报 storage unavailable、零联动；改为仿活动存储域，在 `ctx.inject(['storageDomain'], scope => …)` 内建立 linker、订阅宿主事件和清理，且清理不再等待 markSettled 造成死锁。新增永久回归在真实 Cordis 上 apply 后才加载 storageDomain，并断言实际打开 `codex_cli_archive_links`、响应宿主事件、对假 CLI 发出原生归档/恢复。曾只在归档检查 `threadSection`，关闭分组后恢复仍发出 `thread/unarchive`；现移入两边共享的受管判定并在 `ensureServer` 前执行，cold fixture 增加关闭分组时零恢复 RPC、零 CLI、记录保留、重启分组后再恢复的断言。曾采用写入意向后再发原生归档，记录可能被误认已成功；现只在原生归档成功后写 link，保存失败回滚本次原生归档，探针同步断言失败无残留。
- **已归档界面与原生提示对齐**：`/find-subagent` 在现有权限和目录条件下保留子任务及主会话已归档的本地可续聊项，排在可用项后、可搜、置灰；业务用 `archived` 与稳定 `archivedReason`，父子都归档优先主会话。badge 直接用本地化「已归档/Archived」，detail 只给短指路「在工作区恢复主会话」或「在原主会话恢复」（英文同步），不再重复整句；`codexTaskPairs` 不再传未使用的 `archivedSessionIds`。鼠标、Enter、Tab 选中灰色项都经宿主正常 settle 用可选 `scope.get('contextMenus')?.notify(text)` 显示一次完整原生 Toast（「主会话已归档，请先在工作区取消归档」/「子任务已归档，请先在原主会话恢复」），再由宿主收起，不打开/恢复/发消息；普通项仍按最新状态拦截打开后才归档的任务。主会话「子智能体」行尾：活动项悬停或键盘焦点在时间位置显示归档图标，最右原箭头保留 `data-subagent-open-aside` 与右栏地址；运行中不归档也不停止。归档行的本地化标签为可聚焦 `<button data-codex-archive-hint>`，点击/键盘激活经同一个公开 `contextMenus.notify(text)` 显示一次「子任务已归档，请先在原主会话恢复」。独立浏览器曾发现只点标签有提示、点灰色任务名无提示：rc.5 的 `[data-activity-actions]` 是 `position:relative`，伪元素只覆盖了 61×20 的行尾。修正为仅在含我们 archived 状态的 actions 上设 `position:static`，使 `::after` 以 284×28 的原 `[data-activity-row]` 为包含块铺满正文，恢复按钮仍 `position:relative` 且更高 `z-index` 留在其上；不改其他行、不改宿主 DOM、无全局拦截。原先用 U+2063 标记灰色选项会污染 `innerText`/无障碍标签且可能误匹配任务名；已去掉隐形字符，纯视觉 CSS 只按原型验证过的 `aria-label` 末尾「 已归档」/「 Archived」，稳定状态不取译文。图标 primitives 的静态 `require` 与唯一样式的安装/卸载都放在行尾服务的 `ctx.inject` 回调，服务不可用时不触发；旧 VM 探针未保留额外 mock。
- **回归与隔离联验**：`v0313-archive-link-check.mjs`（后端 13 场景）与 `v0313-archive-ui-check.mjs`（原生行尾/提示/样式）由既有路由探针导入，不新增 verify 调度条目；`v0311-find-subagent-check.mjs` 覆盖父/子归档灰项、稳定原因、原生提示、同名短号、恢复后原地址，`v038-delegation-dispatch-check.mjs` 覆盖模型侧已归档列表/点名发送及审批后复核。隔离 rc.5 Web 用真实工作树构建、假模型和原生菜单验证：整组归档主会话后 `/find-subagent` 仍查到灰色项且不能进入，点击显示工作区恢复提示，取消归档后原任务按原名打开同一子会话 ID 与旧内容；全程零消息、零推理、零新目录。Oshu 独立核对真实 CLI 联动、单个子任务图标归档/恢复与真实浏览器显示；离线/假服务结果不当作真实模型或公开换装验证。
- **版本与文档**：`package.json`/`package-lock.json` 对齐 0.3.13，`lib/` 与 `client.js` 版本常量由构建同步；中英文 README、插件详情、当前架构、维护指南、路线图、变更、探针索引与本记录同步。首个公开正式版仍计划 1.0.0，混版写入等公开门禁独立且未关闭；本版为个人体验版，未提交、未公开发布。

## 0.3.11 个人体验版：跨主会话找回任务（2026-12-25）

- **冷父直接追问失败**：真实隔离 rc.5 Web 中，从主会话 A 选中冷主会话 B 的原有子任务时，子页能打开并显示旧上下文，但直接追问返回 `subagent follow-up is temporarily unavailable (subagent/delivery-unavailable)`，没有模型调用且草稿保留。修复只在选中时通过 `sessions.using(parentSessionId, {source:'workspaceOperation'})` 接入目标主会话，检查 `openError`/`openState` 后再 `uiWorkspace.openSession` 打开真实子页；不发送消息、不切换预热其他主会话。
- **资格与缓存**：`/find-subagent` 只用 Host 授权列表里的真实 `origin:'subagent'` 子行，父须为普通主会话；以 `remoteAccess.source` 复核父 `session/follow` 与子 `subagents/prompt`，排除归档父/子、非当前格式、非 `continuable` 及仅父投影合成行。优先复用摘要已有的 `subagentCatalog`（可为 idle），只有已授权子行缺目录时才按需刷新该父投影；不给无任务的主会话额外读投影，不逐条读子历史、不常驻轮询。选中值只用原生子 ID，选中时取一次最新列表重新确认关系、权限、归档后再打开。
- **永久回归**：新增 `probe/scripts/v0311-find-subagent-check.mjs`，由 `v020-agent-route-check.mjs` 汇入离线 `agent-route` 步骤，不增加 verify 调度条目。覆盖重名/同父标题短号与准确原地址、其他提供方、权限与归档过滤、无任务主会话零额外投影读取、缺目录只刷新一个父、查找不激活，选中只接入目标主会话，不发消息或触发推理、冷恢复 `sessions.using` 顺序、宿主错误/陈旧关系/非续聊/伪造地址等负控、中英文；成功时不写 `process.exitCode=0`，预置失败码导入仍为 `1`。
- **隔离联验**：隔离 DSH 0.3.0-rc.5 Web 加载真实插件 `client.js`/`lib`，假模型响应；重启后只打开 A，从 `/find-subagent` 按主会话标题筛到 B 的同名任务，显示/筛选/打开无新增发信或推理。只向 B 的原有子会话发一条追问，假模型核对到旧上下文和旧答复，返回子回复特有值；原父 B 收到一次结算，A 零新增调用/事件，无新子任务目录事件。原生归档 B 后列表不再可选，取消归档后原项恢复。宿主 `codexCliBuiltin` 等待警告来自隔离夹具关闭内置路由，属预期配置。
- **菜单微调**：客户端查找贡献更名为 `/find-subagent`，用途标题「查找已委派子智能体」、右侧提示「跨会话查找并继续子任务」，旧 `/codex-tasks` 不再注册。`/codex-cli`、`/delegate` 的服务端 `description` 分别改为右侧提示「交给 OpenAI 模型处理」「指定提供方和模型」，`input.hint` 的可复制短例与派发/查找行为不变。核对 rc.5 `dsh-commands`：服务端 `CommandDescriptor` 只有 `name`/`description`/`input.hint`，额外 `label` 会被规范化丢弃，因此这两条服务端指令的用途主标题无法由本版插件落地，只有客户端贡献 `/find-subagent` 可显示 label。
- **版本与文档**：`package.json`/`package-lock.json` 对齐 0.3.11，`lib/` 与 `client.js` 由构建同步；中英文 README、插件详情、当前架构、维护指南、路线图、变更与本记录同步。首个正式公开版路线改为 1.0.0，混版写入风险仍是独立阻塞项。本次仅做离线与隔离宿主验证，未调用真实 CLI/模型。

## 0.3.10 个人体验版：发布与升级工具（2026-12-25）

- **发布整理的混版修复**：初稿从工作区读取版本说明和工具，可能把候选 A 的 tgz 与工作区 B 的说明或工具混在一起。现在只使用已核验候选 tgz，核对 `candidate.json` 的成功状态、版本、候选 SHA、包文件名/清单/大小和实际摘要；`package.json`、`docs/CHANGELOG.md`、单文件工具从候选 SHA 用 `git show` 读取，不读工作区。输出固定四文件，非空目录拒绝覆盖；只打印指向候选提交的草稿命令，不执行远端写。
- **更新工具的校验与不覆盖**：固定 `MosCloud/dsh-provider-codexcli` 正式 Release；`download` 按精确版本取包，核对 `SHA256SUMS` 和实际摘要后才写入稳定版本化路径。已有同名同摘要的包按本地校验复用且不重新下载 tgz；同名但内容不同的文件拒绝并保留原文件。坏包、错包、缺资产、坏清单和无正式版均不报告成功；不手改 profile 或锁文件，不常驻请求。
- **回归结果**：`probe/scripts/v0310-release-update-check.mjs` 接入既有 `package-shape` 步骤。用实际打包产物、临时提交加脏工作区验证说明和工具来自候选提交，用离线 `fetch` 桩覆盖候选校验失败、清单/摘要错误、缺文件、错包、无正式版、无新版、本地复用和旧包不覆盖。真实打包与发布段从当前 `package.json` 取版本和上一版号，`0.3.9 < 0.3.10` 数值比较保留独立固定断言；25 PASS，typecheck、build、`git diff --check` 通过。
- **隔离 Web 验证**：在 Desktop 随附的 rc.5 Web 宿主真实插件页，仅用指定 0.3.9 与 0.3.10 包，依次完成 0.3.9 启用、0.3.10 安装启用、0.3.9 同路径回退；每次启用后插件卡为 `running`、详情版本、磁盘包和 profile 依赖一致，全程无重启或拒绝提示、无控制台错误。初始中文、深色和委派选择在三次启用后摘要不变（欢迎提示追加在首次安装前的基线）。范围仅限隔离 rc.5 Web；同一会话和线程的连续答复由独立复核确认。

## 0.3.9 个人体验版：同一主会话内继续子 Agent（2026-12-25）

- **范围与实现**：仅符合条件的内置 OpenAI 在线普通根主会话在宿主同时提供继续协作工具时，除原有新建与选型查询外，还获得两个专用工具：按需列出当前主会话可继续的直接子任务、向指定子任务追加要求。自述能力保持稳定，工具随真实可用性决定；宿主缺少任一继续协作工具时保留原有两工具声明、行为与旧能力前缀。列表调用真实 `list_agents`，与当前父自身任务索引按 name 取交集，排除根自身、非直接子任务、未按 0.3.8 规则归属的目录项及不可用状态；查询只读，不唤醒、不发送、不新建。发送只接受准确任务名和非空正文；先用同一索引核对直接子任务，再用宿主名称解析对照真实子会话 ID 和索引归属，绝不以任意字符串回退作为授权；审批后、实际交接前再核对。新调用沿用既有工具审批前置检查，确认单条批次、同调用 ID、实际走过宿主工具且拿到非空 `messageId` 后才登记送达。
- **旧队列标注**：在旧回报先进入父收件箱、随后才发送新要求的受控实测里，两条结算在父会话按消费顺序出现；只看父消息的消费顺序会把旧回报当成新要求的结果。现在在宿主确认送达后，只从当时父实时收件箱里记下同一子任务已有的反馈/结算消息 ID；该消息消费时以同一发送者和同一消息 ID 识别一次、标为「发送前已排队」并移出待消费集合，原文保留，标记不再随之后发送改变。其他回传仍按实际发送者、目标、回合与内容判断，不按任务文本猜测，也不承诺每条异步结果一一匹配。
- **回执与空结束**：送达成功登记结构化送达回执；模型正常结束且正文为空或全空白时，只输出 `已送达 · 任务名 · 标题 · messageId`，不解析工具文字、不按任务文本去重、不改重试配置。普通空答复、只读查询、失败、拒绝和中止保持原语义。宿主未执行、工具报错、批次或调用 ID 不符、缺少 `messageId` 均不报送达。
- **负控与回归**：旧构建对照确认原有构建没有继续协作工具、没有按任务索引查询、也不会把发送前已入队的回报标旧；新构建通过，且缺少新宿主工具时的两工具声明与旧版完全一致。永久回归覆盖错误任务名/标题/子会话 ID/空白正文/多余参数零发送、其他父任务与错误解析 ID 零发送、列表只读与查询失败不伪装为空、其他子任务与发送后才产生的回报不误标、原文保留与标记稳定、审批拒绝及审批后回合变化零发送、宿主失败或空 `messageId` 无回执、旧工具缺失回退，以及送达回执仅填补正常空结束而普通空答复仍报空。
- **隔离页面实测**：隔离 DSH 0.3.0-rc.5 桌面宿主配合假 Codex 与模拟 Flash，真实浏览器输入框在同一 OpenAI 主会话新建自然语言评审任务与 `/delegate` 文档任务；另一主会话放入同模型、同标题对照任务。主会话列表只返回本父的两个任务；进度、可继续列表和歧义追问只读且子请求增量均为零，歧义时先反问任务名/标题。运行中追加的消息 ID 实际进入原子任务的下一步，原回合第 2 步生成新确认码；空闲的显式任务收到另一消息 ID 后从原会话唤醒新回合生成新确认码。两任务均核对实际收件人、对应子会话 ID、旧上下文保留、父端新结果和零误收；控制台错误为零，隔离选型与默认配置不变，临时目录已清理。父模型与子模型均为脚本化假上游，不证明真实模型意图理解或推理。
- **模型目录回填修订（候选后）**：首次真实验收发现宿主显式提供方查询把模型行展示成 `provider/model — 名称`，模型照抄左侧给派发参数后匹配失败并零子任务。插件现在只在已明确提供方的查询结果回给模型前，对 `Reasoning efforts:` 之前的模型行各去掉一次精确的同 `provider/` 展示前缀，让左侧直接可作 `model`；真实 ID 里的 `/` 与渠道保留。提供方列表、档位行、命令、动态工具契约、调度匹配和权限不变，仅凭前缀不会放宽派发。永久回归直接从实际查询行的左侧原样回填，覆盖基础模型与含 `/` 的渠道，核对档位查询、派发入参、预期模型和实际子会话，并保留未授权模型拒绝。旧候选先红（左侧仍为 `huoshan/deepseek-v4.1-flash`），新构建绿。版本仍为 0.3.9，候选更新与真实 CLI 复核由验收方完成。
- **版本与文档**：`package.json`/`package-lock.json` 对齐 0.3.9，`lib/` 由构建同步；中英文 README、插件详情、当前架构、维护指南、路线图、变更与本记录同步。仍为个人体验版，未公开发布；0.3.10 的发布与升级工具留待后续验证，首个公开发布仍计划在 0.4.0。

## 0.3.8 个人体验版：自然语言委派新任务（2026-12-25）

- **范围与实现**：在线的内置 OpenAI 普通根主会话可通过 `thread/start.dynamicTools` 获得两个专用工具，用自然语言新建 DSH 子任务并按需查询获准模型；OpenAI 目标走 `subagent_codex_local`，其他提供方走原生 `subagent`。仅父首轮持有声明，能力前缀稳定且与工具声明同源；沿用 v3 摘要按需换代。`item/tool/call` 核对连接、线程、Codex 回合、原 DSH 回合、内部 `callId` 与真实父 Agent；重复、错连接/线程/回合、过期、撤权及无效目标均零创建。`ctx.tools.execute`、作用域、审批后复核、0.3.7 选型、默认值和 Auto 规则复用；两条显式命令、辅助与普通对话保留。自然语言受理只把任务名、实际选型和未完成状态交给主模型，不等待、不轮询、不伪造命令/事件；结果由 DSH 同回合下一步或后续回合自动送回。
- **旧构建红灯与针对性负控**：旧基线 `518da08` 在能力断言上失败（`eligible main session must describe dsh_delegate`）。复核发现直接放开全部目录会误归属旧命令迟到/提前目录和普通原生子任务；改为保留原命令条件，仅本版专用 `dsh-<12 hex>` 任务名允许无命令目录，五组归属样本通过。复核又发现旧 DSH 回合（7→8）在 Codex 终态前仍可触发 invoke；将现有 `ownsTurn()` 纳入反向入口、审批后及交接前复核后，旧回合调用和审批期间回合变化均零创建。跨连接断言改为同一适配器旧连接回调与新连接同标识回合对照，临时移除连接判断的负控失败（`1 FAILED`），恢复后通过。
- **新增离线回归**：`v038-delegation-call-check.mjs` 与 `v038-delegation-dispatch-check.mjs` 由 `v020-agent-route-check.mjs` 间接执行，覆盖能力前缀/工具声明、旧线程首次重建与后续复用、HuoShan 基础 Flash 与 Terra low、只读查询、真实目录/发送者/结算归属、默认值、拒绝/撤权、审批后回合与父模型变化；不读 `options.tools`/`toolHistory`。
- **隔离联验**：仅使用隔离的 DSH 0.3.0-rc.5 Desktop 与 npm 宿主、fake Codex 和模拟 HuoShan，无真实 CLI/模型。Desktop 从浏览器输入框实测 Flash 自然语言、Terra low 和明确比较：前两条慢回传由子模型收到请求后生成独有短码，父自动回合答出；比较请求零工具调用/零创建，子线程与辅助请求未声明委派工具，父选型与默认文件不变。npm 宿主经会话控制器复核旧会话换代、重启、快慢顺序、逆序汇总和拒绝；撤权及审批/回合归属由离线回归覆盖。真实模型理解与个人换装尚未验证。
- **版本与文档**：`package.json`/`package-lock.json` 对齐 0.3.8，`lib/` 由构建同步；中英文 README、插件详情、架构、变更、路线图与维护指南同步。提交前最后一次类型检查、构建、差异与状态检查记录在仓外本地交接目录。
- **已受理后的空答复**：验收中发现模型收到 `dsh_delegate` 受理后正常结束但 `final_answer` 为空，旧适配器按普通空答复报 `EMPTY_RESPONSE`，重试会再次创建子任务。旧候选的永久负控先确认该失败；现在仅当本请求确有已核实的 `dsh_delegate` 结构化受理信息、Codex 正常结束且最终正文为空或全空白时，用真实简短受理信息（`已受理 · 选型 · 任务号 · 标题`）完成中间步骤，不含未完成断言或给模型的指令，也不解析回执字符串。已有有意义正文（含首尾空白）原样保留；普通空答复、只读查询、拒绝、失败与中止语义不变，不改重试配置、不按任务文本去重。离线回归覆盖上述分支及网关结构化受理；隔离 Desktop 宿主启用真实自动重试钩子、配合 fake Codex 和模拟 HuoShan，早到与晚到两种结算均只创建一个子任务、只发一次子请求、父会话收到真实结果并交付，无重试决策或重试事件；真实模型未在本次复验。

## 0.3.7 个人体验版：显式委派体验优化（2026-12-24）

- **旧构建红灯**：同一命令回归在旧构建上把「派发一个Terra low，让他直接回复“Ready”。」整句作为正文派给默认模型，未识别 Terra low；交接时也未回传最终选型。新断言在旧构建失败、新构建 `v030-commands-check` 28 PASS、`v030-delegation-check` 11 PASS。
- **问题与修正**：讨论句先于目标解析，禁用模型仍可讨论（含无空格写法）；中文推理强度只认完整「低/中/高推理强度」，逗号显式选型无需动词表；英文档位只认已知词，普通英文词不再被当作档位；完整显示名对应多个启用 ID 时提示不唯一；`/delegate` 先按完整目录识别基础模型和指定渠道，再按授权校验，简称只在获准候选内唯一时派发，未知名称不缩短猜测；`CODEX-CLI` 和显示名 `OpenAI` 规范化后统一拒绝。旧参数解析恢复，仅扩展多词 `--model`，未知 `--` 选项不吞进值；入口提示补短写示例，未识别和缺正文提示改为可复制的完整参数写法。
- **隔离联验**：隔离 DSH 0.3.0-rc.5 Desktop 真实浏览器与 npm rc.5 真实 Gateway，假 Codex 与假提供方，无真实 CLI、账号或模型。浏览器原句、歧义拒绝、跨提供方原句、子页追问均核对可见回执、子选型、独有子输出回到原父；npm 核对默认组合、讨论句、只选模型 Auto 的真实目标默认档、短写跨提供方和统一拒绝，均零额外推理、零控制台错误。
- **边界**：中文提供方别名首版不支持；公开配置写入风险与真实个人换装、真实模型仍待后续授权。

## 0.3.6 个人体验版：会话标题同步（2026-12-24）

- **旧构建失败与新断言**：在既有主子会话探针上先确认正常交付和绑定提交成功，再断言收到 `thread/name/set`；旧构建实际 0 次，新构建按主会话标题与子任务标签通过。回归覆盖首次交付、晚到正式标题、手动改名、同名去重、在途最新值、恢复三态、子任务追问、跨线程、非适用路径以及投影和命名失败；协议校验器登记已锚定的请求/响应，未动协议基线。
- **复现与修正**：
  1. 子 Agent 空闲卸载触发 `session/disposed`，曾丢同线程去重导致追问重复写名；改为只清在途待写，保留已成功提交过的同线程名称。
  2. `thread/resume` 的 `name` 缺失曾被当成明确未命名；改为仅在明确 `null` 时补名，已有或缺失名称均保留。在途改名改由待写事件存在性判定并在发完后清除。
  3. 100 个无 Codex 绑定的普通会话触发标题事件曾留下 100 条状态；改为仅在已有绑定或内置回合在途时记录，并随现有线程缓存回收。
  4. 最小宿主注入对象没有 `on`，监听改用插件上下文。
  5. **重启后改名漏同步**：重启 DSH 后另一会话已拉起连接，旧主会话在首次续聊前由用户手动改名；内存无状态导致既不立即写，续聊又因原生已有名称漏写（期望写新标题，实际 0 次）。改为复用单条已提交绑定查询，内置主会话收到明确用户改名且无内存状态时按需定位线程，有连接即同步；保留普通恢复尊重原名称、无绑定不留状态、在途不写旧线程，不拉新 CLI、不扫描、不增持久化。新增永久回归。
- **隔离验证**：仅用隔离 DSH 0.3.0-rc.5 宿主与假上游、无真实 CLI/账号/模型。真实浏览器入口核对主会话答复、侧栏改名无需再发消息、跨提供方委派与子页追问；主线程按当前标题与改名顺序同步，子任务名称只写一次，已读更新、业务回合数与回传均符合预期，控制台错误 0。npm 早到时序、恢复与换代由独立评审覆盖。
- **边界**：ChatGPT 桌面侧栏、历史分组与 Dock 的最终体验留到获准换装后的个人体验；不轮询、不扫存量、不保证离线期间改名补发。

## 0.3.5 个人体验版：DSH 任务已读状态同步（2026-12-24）

- **问题与实现**：DSH 成功交付 OpenAI 主会话答复或子 Agent 结果后，对应 Codex 线程仍可能保留未读。适配器在当前回合订阅中单独接收真实形状的 `thread/readState/changed`，只保存本线程本轮回执且不计入生成活动；仅在完整交付且绑定提交成功后，使用收到的原始 revision 异步发送一次有界 `thread/readState/update`，不重试、不阻塞完成通知。仅首条未读为本轮时生效，旧未读、手动未读、取消/失败、归属失效、提交失败以及辅助、无绑定、侧聊、回溯和自定义路由均不写入。
- **旧构建失败与新断言**：同一最终回归对原始 0.3.4 构建先正常交付，但应写 1 次已读请求实为 0；新构建通过。覆盖主子会话早到/正常回执、旧未读/手动未读/清空/外来线程、两线程交错、消费中断/提交失败/归属失效/非适用路径、冲突/不支持/超时无重试与逐回合隔离；同线程续聊传入完整前轮问答并断言只建一次线程。临时副本“收到回执立即标读”的负控被确认前零写入、旧未读保留、并发隔离和消费中断断言拦住；去掉回合 ID 判断的负控则因同线程旧未读被误清而失败（期望 0 次、实际 1 次）。
- **协议与离线检查**：在现有协议校验器登记该通知、更新请求和响应，复用既有字段定义并补充正负例，未改受保护协议基线。类型检查、构建、统一离线探针、协议契约、schema 校验与差异检查通过。
- **隔离联验**：仅使用隔离的 DSH 0.3.0-rc.5 Desktop 与 npm 宿主、fake Codex 和 fake 提供方，不调用真实 CLI、账号或模型。普通 OpenAI 主会话、非 OpenAI 父会话 `/codex-cli` 子任务、子会话同线程追问三个目标回合均正常完成且各只写 1 次正确 revision；更新到达 fake 时只读核对绑定文件，session/thread/lastTurnId 均精确匹配。npm Gateway 交叉核对 1 次。DSH 完成通知与两次子结果回传保留，辅助和其他线程无额外写入，无额外 Codex 回合。
- **本次范围**：以上证据仅覆盖离线回归与隔离宿主联验，不包含真实桌面蓝点、Dock 角标或移入历史后的显示。

## 插件详情页跟随 DSH 界面语言

- 原先中英文入口共用一份英文文档。现在中文指向 `docs/DETAIL.md`，英文和未匹配的语言使用 `docs/DETAIL_EN.md`。
- 原验包规则无法区分两个入口，新增的英文误指中文、英文文档为空两项负控在旧规则下失败。按语言校验路径后，两项均通过，缺失任一文档也会被拦截。
- 隔离安装核对了两个文件与包内字节一致。用 DSH 0.3.0-rc.5 的文档读取器和详情页组件离线验证了中英文、地区变体及英文回退。

## 正式升级兼容性：DSH 0.3.0-rc.5 与 Codex CLI 0.180.0（2026-12-24，插件 0.3.4）

- **范围与结论**：在插件 0.3.4 的 `main@b192e8d` 基线上同时升级 DSH 与 Codex 基线。两套候选审计均未发现需要修改 `src/` 或 `lib/` 的破坏性变化；本轮更新兼容基线、协议证据、探针与文档，并完成授权的隔离真实回合。
- **DSH rc.4 → rc.5 审计**：比较 20 个相关 DSH 包（当前 `package.json` 直接声明的 18 个 DSH devDependencies，以及固定 compat 集中的传递包 `dsh-sandbox`、`dsh-working-directory`）的 rc.4 本地安装与 rc.5 tarball：全部仅 `package.json` 的版本与内部依赖 pin 不同，`lib/types/*.d.ts`、`lib/index.js`、`src/*.ts` 逐字节一致。安装态 rc.5 Desktop 与上游 rc.5 对比：兼容集内仍仅 `dsh-session`、`dsh-settings`、`dsh-sandbox`、`dsh-sandbox-policy` 的 `lib/index.js` 有本机 `[dsh-purge]` 补丁；另观察到固定集之外 `dsh-app-boot`、`dsh-subagent` 等本机补丁，属于既有宿主定制，不是 rc.5 上游变化。
- **DSH 基线更新**：`package.json` 的 `engines.dsh` → `^0.3.0-rc.5`，18 个直接 DSH devDependencies pin 到 rc.5（cordis 4.2.1、cordis-plugin-loader 1.2.1、cosmokit 1.10.1、schemastery 3.20.1 不变）；更新 `package-lock.json`，lock 中 43 个 DSH 包全部 rc.5；DSH resolved URL 保持 registry.npmjs.org，保留原有 23 个 peer 标记，`npm ci --include=peer` 干净安装通过。`compat/tarballs/` 替换 8 个固定集 DSH tarball 为 rc.5；`verified-compat.json` 更新为 `installedDshVersion: 0.3.0-rc.5`、`verifiedAt: 2026-12-24`，12 包声明、tarball integrity/声明和上游运行时哈希重新生成（继续采用上游哈希方案 A，不写本地补丁哈希）。同步更新 README/DETAIL、`v030-delegation-check.mjs`、`v024-dsh-source-check.mjs`、`v024-runtime-guard-check.mjs`（candidate fixture 使用下一版 rc.6）、`v024-delegation-defaults-wiring-check.mjs` 等活跃引用；历史 FIX-LOG 与旧 CHANGELOG 记录不变。
- **DSH 验证**：`DSH_BIN=/usr/local/bin/dsh DSH_INSTALL_DIR=/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh node scripts/check-versions.mjs` 输出 `type-surface verified: DSH 0.3.0-rc.5 with 12 packages at 2026-12-24`、`runtime baseline differs: 4 file(s) (informational...)`（仅上述 4 个本地补丁）和 `version guard ok`；`--strict-runtime` 预期恰好因这 4 个文件失败。`npm run verify -- --offline --quiet` → `OFFLINE PASS`；带显式 rc.5 Desktop 源的 `npm run verify -- --host --quiet` → `HOST PASS`（含 version guard host、真实 rc.5 宿主 v020 集成、g0 --fake-path；cli/live 层仍按阶段 NOT_RUN）。独立探针 `v030-commands-check`、`v030-unified-check`、`v030-delegation-check`、`v031-speed-check`、`v024-live-model-selection`、`v024-dsh-source-check`、`v024-runtime-guard-check`、`v024-delegation-defaults-wiring-check` 均 PASS。
- **Codex 0.179.0 → 0.180.0 审计**：`npm run upgrade:audit` 对候选 0.180.0 为 `PASS_WITH_REVIEW`：JSON schema 499→501（+2、34 changed）、TS 843→849（+6、10 changed）、definitions 939→946（+7、9 changed）；无方法缺失、无 request/notification 分支变化、共享正负控 102/102 PASS。人工复核：`ExperimentalFeatureListParams/Response` 仅新增可选 `compact`/`names`/`states` 与 `ExperimentalFeatureState`，插件 speed 路径不发送新参数且非严格对象解析仍读必需 `data`/`nextCursor`；`TurnToolOutput`/`ThreadItem` 新增可选字段（`kind`、`isSteer`、`fileEnvironment` 等）不影响既有读取；`OtelRequirements`/`ConfigReadParams`/Feedback/新增 `account/organizationMessages/dismiss` 均未被插件使用或为可选；`ThreadStartParams/Response` 仅描述变更。L1 `npm run upgrade:check`：真实 0.180.0 握手与 schema/version 校验通过，`model/list` 9 行、catalog 投影与生产一致，本轮模型目录观察到 `gpt-6.3-astra` 默认 effort 为 medium（此前一次隔离空 HOME 观察到 12 个模型且默认 low，目录受环境/配置影响，不能直接归因于 CLI 版本变化）。
- **Codex 基线 promote**：用同一 `codex-cli 0.180.0` 整体替换 `probe/codex-schema`（501 文件，摘要 `41e772f566eee9d2a88cfbd0da7cdd145d227fa6ba3a2c6c5a709df8a5e31e50`）和 `probe/app-server-ts`（849 文件，摘要 `71a255c468bb4bfe6af7ad292958457a2640417c0de7532dcace82fd0023eab5`），anchor 版本更新为 `0.180.0`，摘要由 `digestDirectory()` 计算；同步 34 个活跃探针/夹具/README 中的 `0.179.0` 至 `0.180.0`（历史 FIX-LOG/CHANGELOG 与旧 evidence 保留）。新增 `probe/evidence/policy-matrix-0.180.0.json`（18 arms、failed=0）。同版本 `npm run upgrade:check`：L0 `PASS`、L1 `SMOKE PASS`；其 `CHECKS PASSED — PROMOTION NOT READY` 不作为采用审批（该编排未执行 L2 且未绑定候选身份/真实阶段来源）；正式采用资格由独立 adoption manifest 重新计算并完成 staged 准备。`npm run verify -- --offline --quiet` 与 `--host` 均通过。
- **L2 真实回合（用户授权，OpenAI 模型固定 GPT-6.1-Terra low）**：扩展 `probe/scripts/9b-upgrade-compat-check.mjs` 支持可选 `--model`/`--effort`（仅显式传入时按完整目录 `selectApprovedModel` 校验，默认行为不变），同步 CODEX-UPGRADE 用法。在显式 `DSH_CODEXCLI_PROBE_SOURCE_HOME`（批准的源目录）、绝对 `CODEX_BIN`（`codex-cli 0.180.0`）、`--authorized-by user-chat-2026-12-24 --budget-turns 1 --model gpt-6.1-terra --effort low` 下运行：临时隔离 `CODEX_HOME`，`model: gpt-6.1-terra effort: low`，`finish {kind:"stop"}`，1 chunk，精确文本 `COMPAT_OK`，隔离 binding store writes accepted，store delta 1，thread `01a2a5eb…` 与回合命名一致，DSH group 匹配且唯一，rollout 存在，**ALL PASS**。新增 `v024-live-entry-isolation-check` 入口级回归：多模型假 CLI 下显式选择非首个 m2 与非默认 low 时恰好一次 `turn/start` 且实际 model/effort 正确；缺少模型或档位参数 rc2 零子进程/零派发；未知模型或不支持档位非零退出且零 `turn/start`。
- **Codex 正式采用流程（U2b）**：在干净基线 worktree `b192e8d`（anchor 0.179.0）上用真实 `codex-cli 0.180.0` 运行 audit 留存仓库外候选证据目录（两树与初始 manifest）；候选两树与仓库 promote 后 501/849 文件及摘要一致。人工审核并构造 adoption manifest：baselineSha/candidateSha 均为 `b192e8d`（本轮无运行代码变更），candidateBinary source `real`、version `0.180.0`、精确 realpath；L0 `PASS_WITH_REVIEW`（51 个 review item 全部逐项 evidence-bound 解决）、L1 `PASS`、L2 `PASS` 均为 source `real`；approval decision `approve` 绑定 SHA 与指纹 `7ff990ba3a5d9a46b151e048ab05684c55968d1832f8c1f183ec0ce9207f32f3`；`computeAdoptionEligibility()` 重新计算 `eligible:true`，`prepareStagedAdoption()` 返回 `STAGED`、`targetModified:false`，`manifest.json` 与 `staged-result.json` 保留在仓库外本地证据目录。
- **未运行/边界**：完整 `npm run verify -- --cli` / `--live` / `--full` 仍受当前仓库阶段 BLOCKED/NOT_RUN 限制（本轮 `--host` 输出 `NOT_RUN (4)`：version guard (cli)、model policy check、thread filing check、settings live check），未宣称全量 verify 通过；未运行真实图片回合或其他真实续聊专项探针；本轮仅消费授权的 1 个小回合（GPT-6.1-Terra low）。

## 0.3.4 个人体验版：非 OpenAI 主会话的显式委派

- **原版问题与修复**：旧处理器把父模型写死为 `codex-cli`，HuoShan 等主会话的 `/codex-cli` 被拒且零创建，并把模型或提供方变化误报为仅限 OpenAI。现于派发开始记录父 `provider` 与 `model`，在预检和创建前复核会话身份及两者；仅 `/delegate` 要求 OpenAI 主会话，`/codex-cli` 允许其他提供方的在线主会话，仍走内置 `codex-cli`、专用默认值、授权、档位和深度检查；拒绝文案按命令区分。
- **旧构建失败与新断言**：未改旧构建先因 HuoShan 的 `/codex-cli` 实际派发返回旧限制错误而失败。新断言覆盖默认派发、显式 Terra low、只创建一次、父状态和默认值不变、父模型变化、同名模型跨提供方切换、非 OpenAI `/delegate` 入口拒绝且不给改用其他命令的建议、子会话拒绝、未授权和不支持档位；拒绝时均零创建。`typecheck`、`build`、受影响离线探针和 diff 检查通过。
- **隔离联验**：只使用隔离配置、假非 OpenAI 父模型和 fake Codex，不使用真实 CLI、账号、模型、profile 或宿主修改。实际宿主为 DSH 0.3.0-rc.5，兼容基线仍为 0.3.0-rc.4。
- **Desktop 结果**：真实 Chrome 输入框提交完整参数 `/codex-cli --model gpt-6.1-terra --effort low -- 任务`，只创建一个 Terra low 子任务；子端唯一结果进入原 HuoShan 父模型的下一次非辅助请求，在同一子会话/线程追问后的新结果也回到父模型。
- **npm 结果**：经实际 Gateway，非 OpenAI 父 `/codex-cli` 默认派发只创建一个出厂默认子任务并收到子端唯一结果；非 OpenAI 父 `/delegate` 按该命令的专属文案拒绝，零目录、零创建、零模型请求；OpenAI 父原 `/delegate` 成功创建一个获准的其他提供方子任务并把结果回传给父模型。
- **命令说明与边界**：联验后仅把命令说明的“会进入主会话上下文”改为“可能进入主会话上下文”，并同步公开文档的标题承诺与宿主版本；因此当前完整包摘要不能视为与联验时相同。真实账号、真实模型、个人安装与公开发布未验证。

## 0.3.3 个人体验版：图片输入

**原版问题**

- 旧目录固定返回纯文本，旧适配器会拒绝合法用户图片或在纯文本投影后丢图。现按
  Codex `model/list` 显式 `inputModalities` 与 DSH attachments 可读性开放图片，
  `listModels`/`resolveModel` 共用同一判定；模态缺失或同 ID 冲突收紧为纯文本。
- 旧投影把同文配不同图、调序或重复图片折叠为相同摘要。现为含图用户消息保留
  有序 text/image parts 并纳入 v3 摘要，纯文本摘要保持兼容。
- 旧适配器只能发送单个文本块。现在 `bindThread` 返回实际恢复/换代状态后只计算
  一次 `turnPlan`；仅对确实要派发的用户图片调用宿主 `readImage`，用校验后的字节
  和实际媒体类型构造内联 `image.url`，同一请求按附件 ID 去重、零拷贝 Buffer 视图
  编码，并保留图文顺序、动态上下文与重建角色文本。任一图片读取失败、能力失效
  或取消都在 `turn/start` 前失败，不发送部分图片、不推进成功绑定；已绑定会话
  保持旧快照。

**开发中发现的回归与夹具问题**

- 历史工具结果含图曾导致纯文字追问失败；现统一转为宿主纯文本省略标记，保留
  畸形图片拒绝与旧文字断言，`v012` 268 PASS、`f0-turn-input-check.mjs` ALL PASS。
- 早期观测到子会话初次追问换线程，原因是测试假 CLI 只发 delta、没有 agent 模式
  所需的标准 `item/completed`，首轮以 `EMPTY_RESPONSE` 结束且未提交绑定；补齐
  假 CLI 后初始与续聊复用同一子线程，属于测试夹具问题，不是产品回归。
- 子会话重启后需先恢复父/根会话再走子会话投递，属宿主既有约束，未改宿主。

**验证口径**

- 最初一组 31 项图片能力/派发探针在旧构建上为 6 PASS / 25 FAIL，用于证明原版
  问题；该组后续扩充并加入续聊、重建、绑定与取消断言，当前
  `v033-image-dispatch-check.mjs` 为 49 PASS / 0 FAIL。两组断言集不同，不作同一组
  前后直接比较。
- 仅在自有路由的宿主纯文本投影前检查新用户图；普通文本不新增目录/附件
  查询，排队新图后切纯文本模型在投影前收到 `MODEL_UNSUPPORTED`，旧图后的纯文字
  追问保留。真实 Chrome 在隔离 DSH Desktop 与 npm 0.3.0-rc.4 + 假 CLI 上完成
  粘贴、经原生「+ → 文件」菜单选图、移除、文字追问、纯文本模型提示和子会话
  发图/子会话文件选图，记录校验 37 PASS（两宿主 30 项 + 子会话文件选图补验 7 项）。
- 真实模型识图与个人安装留后续授权。
- 仅在自有路由的宿主纯文本投影前检查未处理的新用户图，普通文本不新增目录/附件
  查询。排队新图后切纯文本模型会在投影前收到 `MODEL_UNSUPPORTED`，旧图后的
  纯文字追问保留。隔离宿主复算单个子会话四轮复用独立线程；最初子会话换线程是
  假 CLI 只发 delta、未发标准 `item/completed` 导致首轮 `EMPTY_RESPONSE` 且未提交
  绑定，补齐后恢复为同线程。子会话重启后需先恢复父/根会话再走子会话投递，
  属宿主既有行为，未改宿主。真实模型识图与个人安装留后续授权。

## 0.3.2 个人体验版：对话内执行进度

- 短命令与答复同时结束时，同步读存储快照可能漏掉步骤（表写延迟 8/30 ms 均复现）。
  在本次调用内记录已归一化且被活动接收端接受的步骤，不等待写入。永久断言阻住
  首次写入直至答复返回，验证标记已生成；无存储时不加标记。
- 分层折叠：旧版步数会收起整组，无上下文时步数露在用时外。旧构建未通过
  回放标记、末步投影和独立开合断言。用本次已交存储的步骤标记决定过程成员，明细由
  本轮本地开关控制，不再改动宿主开关。隔离 rc.4 实测有无上下文、重复开合、
  无步骤和未标记历史；旧记录不补写。此项替代下述共用开关设计。
- 31 条通用命令中有 3 条未成功时，原明细仍占 31 行。只在展开视图合并连续成功的
  通用命令；失败、在途和已识别动作分开。只按当前保留列表相邻项计数。
  旧版新增 React 断言 4 条失败；修复后实时与历史均为 7 行，标题仍计 31 步。
- 原先有省略就禁用分组，105 步展开仍有 50 行。改为仅合并保留的成功项，
  标题仍为 105 步、省略 55 步。原生展开后的步数按钮与用时共用宿主状态；
  实机点击步数连同上下文一起收起，再点用时恢复。无原生入口时沿用独立开关。

- 同轮插话切入 Codex 时，首步路由一直拦截新请求；历史白名单还隐藏了自定义路由。
  旧客户端在隔离页面分别为零次实时读取、零次历史读取。改为每步独立记录前驱，
  以实际 lastUsed 采样；历史按授权读取并核对末步时间。实测切入后显示读取，
  切出及末次无步骤均无旧动作，自定义路由不轮询、展开单读。
- 原客户端在输入区另做计时，结束后在回答下方挂摘要；同一 zsh 外壳下读取、
  列目录和搜索无法区分。旧构建未通过新增的动作归一化和对话节点断言。改用
  CLI 结构化动作，限制末级名；回合内共用一个节点，原生用时可展开就不加按钮。
  仅保留最后一个并行动作、首个执行就封存、泄漏原始参数的变体均被探针拒绝。
- 原上限只保留前 50 步，105 步样例展开高约 1289 px 且看不到第 105 步。调整为
  满时优先淘汰最早列入的已结束项，保留在途；按 ID 防重播，沿用批写和回滚。
  旧实现未通过新增的滚动、回底跟随和保留顺序断言。展开时按窗高显示 3/5/7 行，
  上翻暂停跟随。省略数原本另占一行，标题断言在合并前失败，合并后通过。
- 隔离 DSH Desktop 与 npm 0.3.0-rc.4、Chromium、假 CLI：并行步骤同帧可见；
  主会话和两个子任务分别收口，停止的子任务无成功绑定。回看、断线恢复、改选、
  续聊和旧记录兼容按路径验证。未使用真实模型，不代表真实命令都有动作分类。

- 同步版本后，独立的 delegation-defaults 接线探针仅旧版号断言失败。将精确版本和
  描述同步为 0.3.2 后通过；DSH 引擎、接线条件和依赖不变。

## 0.3.1 个人体验版：内置路由按执行选择速度

- 在 0.3.0 构建运行新增的 v030-unified 断言，标准请求实际为 `undefined`，
  期望 `serviceTierForTurn: "default"`。省略字段或传 null 都可能沿用线程旧值。
  改为普通内置会话每次明确传值；拟加速先复核当前主体、策略及实际线程。
- 隔离宿主发现可续聊子任务完成后在线 Agent 被卸载；原先只查在线对象会拒绝改速。
  改从只读投影验证子任务、各级父目录及在线根，不唤醒子任务或改写历史。
- v020-agent-route 引入的 v030-unified、v031-speed 离线断言通过。隔离 DSH
  0.3.0-rc.4 + fake Codex 验证同线程回标、冷恢复、三种子任务创建与续聊、
  失效回退及拒绝后不重发。上述后端验证不覆盖真实加速或消耗。
- 客户端接入前 v023-ui-react 的新增断言报 missing right。接入后共享读、真实
  保存参数、显式标准、恢复跟随、切会话和连接重建的迟到回执均通过。Chromium
  实测发现三档页 Esc 返回时重读会移除焦点按钮；同次返回沿用共享快照后复测通过。
- 空闲子任务虽能保存标准，因在线 Session 已卸载，旧菜单读回 unknown、看不到 Fast。
  改用可信 workingDirectory 投影比对真实线程目录，不用初始 header 猜测。
  v031-speed 的定向反例检出目录不符仍给 Fast；修复后匹配才开放，缺失或不符
  均关闭。隔离 DSH 实测空闲子会话可改速并同线程续聊，父子互不覆盖。
- v023-ui-react 的新增断言检出跟随默认 Fast 临时失证时没有回退提示；
  恢复后实发 priority，闪电仍缺失。Owner 快照用 wantsAcceleration 区分偏好与
  当前可用档，按偏好显示回退提示并在回合结束时复核。v023、v031 定向断言通过；
  隔离宿主复核跟随和直设的失效、恢复，正常标准不追加查询。
- 上述浏览器验证使用同步版本号前的开发构建。跟随默认时，同一线程实发
  标准 → Fast → 标准 → Fast。修正后恢复时多一次状态读回和三次非推理查询，
  不新增推理、进程或线程。未验证真实服务的加速效果或费用。

### 0.3.1 评审修复：聚焦刷新与本会话标准

- 新增 v023-ui-react 时序断言在旧版检出：聚焦读取迟于回合结束时，回退后仍有
  闪电，恢复后仍有旧提示。共享快照保留上次确认的加速意图，结束时使旧读失效，
  串行回读一次。两个方向均通过；标准偏好只有聚焦读取。
- 跟随默认和显式加速失证时，旧菜单均无法固定标准。补上仅本会话的标准按钮，
  两项旧版失败断言转绿。隔离 DSH + Chromium + fake Codex 验证同线程：
  失证回退 default，点击后恢复资格仍发 default，恢复跟随后发 priority；
  profile 默认始终为 Fast。未测试真实模型。

## 0.3.0 个人体验版审查修复

### /codex-cli 将已禁用的模型 ID 误当作其他模型的显示名

- `listModels` 只返回启用项。禁用 `a`、仅启用显示名为 `a` 的 `c` 时，旧构建用
  `--model a` 和 `使用模型 a、推理强度 high` 都会创建任务并选中 `c`。
- 专用命令按显示名匹配时，复用父会话检查取得的新鲜完整可见快照。若输入已是目录中的
  精确 ID，不准改投同名模型。继续按启用范围解析唯一显示名，不增加目录调用，不改变 `/delegate`。
- `v030-commands-check` 增加真实 Cordis 命令、适配器和专用工具到模拟 manager 的断言。
  修复前两个反例各进入工具和 manager 一次；修复后均在调用工具前拒绝，零创建。
  正例核对工具实参和 manager 选型，覆盖精确 ID、唯一显示名、单次覆盖及无参默认值；
  预检期间切换父模型时进入工具但零创建。命令探针 7/7 通过，已包含在路由回归 121/121 中。

### 设置页误报内置路由将在重载后移除

- v4 省略 `routes` 时，设置页读到的空表和显式 `routes: {}` 看起来一样。仅 `cwd` 动态的
  v3 出厂 Work + Agent 也可在运行时合并，但不能自动写回。旧页面按版本和路由名猜测，
  把仍然生效的 `codex-cli` 标为重载后移除，还把旧默认项列为待重载。
- Owner 目录用现有 `currentRoutePlan().builtin` 报告当前配置是否选用内置路由。
  页面同时核对实际注册，才合并显示默认项；路由配置变更时重新读取，不增加轮询。
  不改变注册、迁移写回、派发或授权。
- 同一组新增断言在旧构建上失败：`v023-ui-react-check` 定向渲染 6 项、
  `v024-catalog-remote-wiring-check` 4 项、`v024-settings-catalog-client-check` 2 项。
  修复后分别通过 71/71、37/37、29/29。对照覆盖同名冲突、自定义项、显式空表和
  打开页面后禁用；显示不写设置，Owner 读取计划不新增 CLI 调用。

### 命令注册与卸载的回归检查

- 在独立副本中去掉入口的 `registerCommands` 调用并重新编译，原检查仍通过。
  现在 `v024-catalog-remote-wiring-check` 用宿主命令服务确认插件加载后能找到
  `/codex-cli` 和 `/delegate`，卸载后两者都消失。正常构建 39/39 通过；
  同一反例只触发注册失败断言。

### 版本冻结

- 首次 `verify --host` 的 g0 负控在预期派发前返回 `INVALID_REQUEST`：假 sessions.get
  每次返回新对象，触发 Session 换代保护。仅固定每个 sid 的实例即可恢复负控。正式夹具同时改用
  v4 内置路由和切换后 B 目录内的模型，核验注册。`g0 --fake-path` 8 项通过：强制复用 B
  实际发出 thread/start 和 turn/start，取消返回 ABORTED；正常无效路径 INVALID_CONFIG 且零派发。
  未修改生产身份检查或放宽 RPC 断言。

- 包与锁文件根版本同步为 0.3.0，客户端由构建生成，保留 private 与 DSH 兼容基线。
  升版后 `v024-delegation-defaults-wiring-check` 仅在旧 0.2.3 精确断言失败；
  按 0.3.0 同步目标，保留引擎和实际接线检查，20 项通过。d0 确认客户端与包版本一致。

### 专用委派默认组合的 Owner 保存

- 原构建只挂载只读视图。新增 `v030-delegation-check` 通过插件实际注册的 Gateway 入口验证：
  旧包在 `writable` 断言失败；接入现有 `DelegationSettings` 后 10 项通过。非 Owner 不可写，
  旧 revision 不覆盖新值；落盘后若运行时上下文已变，返回 `reload-required` 而非 `applied`。
- 隔离 Desktop / npm DSH + 假 CLI 使用同一未替换服务的构建。设置页保存后，专用工具与
  `/codex-cli` 首轮参数一致；撤权、双标签冲突、丢失回执后回读、冷重启、失效拒绝与重选恢复通过。
  已建和在途任务、普通委派、全局默认未被改写。仅限单人停机换版；不代表混版旧写者已清退或已通过公开发布验证。

### 统一路由的交付检查

- 包检查的冻结导出表遗漏 `./delegation`：正确包被拒，删除这个导出反而未被检出。
  新增缺失和错误目标两种反例并固定入口为 `./lib/delegation.js`，不从待测包反推预期。
  `v024-package-gate-check` 由 6 项失败变为 86 项通过，含 10 个实际变体包。
- 真实安装探针仍请求旧 Work ID，且期望两个默认 provider。对同一份 41 文件的候选包，
  `v024-package-host-smoke` 从 5 项失败变为 55 项通过：核对 v4 补丁和唯一内置目录，
  在隔离宿主中实跑主会话、固定工具、同线程续聊、两次通知和目录链接。仅使用假 CLI。

### 共享模型范围与同轮执行的进度

- 专用设置读取失败后，旧开关可移除默认模型；手动重试、冲突重试与旧范围恢复也会绕过保护。
  在实际目标缩小范围时共用默认值复核，失败不写。目录返回专用工具注册状态，不把 HTTP 失败当成未安装。
  `v023-ui-react` 在旧客户端复现，新客户端阻止这些写入，仍能重新启用和合法恢复；
  `v024-catalog-remote-wiring` 验证无专用工具的内置路由。双宿主断一次读取再点击默认项，
  从无参委派失败变为保留原范围并按默认模型实发。
- 插话时第一次执行终态曾使开放回合停读并污染历史缓存。实时读取不再填充历史缓存，
  按 DSH 回合收口。`v020-agent-ui` 和 `v023-ui-react` 旧实现分别漏读最终记录、漏掉同轮后续执行，
  修复后实时区与唯一展开摘要均为后一次命令。
- 两个长命令重叠时原实时区只显示后一个。改为同一快照内分行显示运行项；
  `v023-ui-react` 旧版只见一个，新版和隔离浏览器均见两个，未增加读取频率或存储写入。

### 专用委派视图与主子会话进度

- 原活动客户端只在子会话结束后读取整份历史；旧构建没有 `readTurn`。引入按会话资源授权、
  等待后复查的单键读取，主子各自显示运行状态和终态摘要。旧端点保留兼容，实时展示不走整表。
  `v020-agent-activity`、`v020-agent-ui`、`v024-activity-read-{barrier,revoke}` 及
  `v023-ui-react` 覆盖授权、单键副本、挂起撤权、切换、迟到与终态。移除取消会使切换/终态断言失败。
- 隔离设置页首次保存后，旧的请求引用仍标记“保存中”，第二次保存无请求，磁盘停在 revision 1。
  在对应请求结束时释放引用；同页连续提交后命令实发 B/high，工具实发 B/Auto 对应的 medium。
  去掉释放语句，`v023-ui-react` 连续保存断言重新失败。另验双标签冲突、丢回执后只重读、
  默认保护和已失效配置。生产仅注册 Owner 读服务，不开放保存。

### 中文委派命令：空白模型名误用默认模型

- **前置**：`使用模型` 后三个空格再接 `--`，或两个空格再接 `、推理强度 high --`，
  捕获的模型名去空白后为空，工具误按无参或仅指定档位派发。新增解析断言在旧构建失败；
  Desktop Gateway 与 npm Chromium 输入框各复现两例，四次均建子并实发。
- **修复及验证**：仅在中文选型解析处拒绝空模型名。双隔离宿主 + 假 CLI 复测四次均返回
  用法错误，manager、子会话、子请求均为零。合法中文选型、多词显示名、普通任务和
  `--` 转义正文仍通过。永久断言见 `v030-commands-check.mjs`。

### OpenAI 主会话：显式委派和乱序回传

- **前置**：Desktop / npm rc.4 的普通 Codex 主会话均未注册两条命令，Owner 调用无处理结果。
  原生结算通知不含原任务标题，仅凭正文或完成顺序无法区分同文任务。
- **改动**：用户命令经宿主作用域及策略执行既有专用或通用工具。按本父命令 ID、
  目录和实际发送者标注原通知，不注入工具、不主动补发；回执失败不撤销已建立的归属。
- **验证**：双隔离宿主 + 假 CLI / 其他模型共 12 组 42 项通过。Chromium 反序同文、
  子任务续聊、失败/中断、先结算后丢回执及审批后权限变化均核对至实际输入或零创建。
  114 次命令记录中 54 次各建一个、60 次零创建。故意错配发送者、标题、正文、档位、
  guard 回执、重复派发等 8 个负控均检出。离线长期探针见 `v030-commands-check.mjs`。

### 专用委派：后置 bundle 的旧名禁用和运行中关闭内置路由

- **前置失败**：双宿主旧工具被后置 bundle 限定旧模块名禁用，升级却各成功派发一次。
  共享设置清空路由并禁用 `codex-cli` 后，三个隔离实例也均建子并实发；
  两个临时挂载的 Owner 写入口刷新上下文后仍返回 `applied`。
- **修正**：使用宿主有序补丁和组合器，对照旧限定补丁是否改变最终工具行。
  注册和专用快照复用同一内置路由判定，在预检及交付前复核当前原始配置和生效值。
  不热改宿主注册，不追溯已受理任务。生产写入口保持关闭。
- **复验**：Desktop / npm rc.4 假 CLI 五组反例修正后均未进入 manager、未建子、未写入。
  正常升级、旧定制、普通目录和直接对话通过。`v020-agent-route-check` 111 项
  （含 `v030-delegation-check` 7 组），隔离 `v020-agent-integration-check` 35 项通过。

### 专用委派 Auto、工具切换与保存确认

- **前置失败**：隔离宿主父 A/high、子 A/Auto、模型默认 low，原工具未提供自有档位，
  子首轮实发 high。直接替换模块后，限定旧 name 的 disabled 被 Cordis 跳过，工具重新可见。
  仅声明工具参数也不足以拒绝额外 provider：rc.4 默认开放对象，实际创建了子会话。
- **修复**：保留行 ID，插件独占专用工具注册；识别旧层与冲突，限定参数，复核当前定义、
  作用域、选型策略及服务深度。Auto 按意图保留，在 manager 边界显式清除父档。
  私有版本记录独立于 settings，写后经实际选型器复核。生产不挂载专用写 Remote。
- **复验**：`v030-delegation-check` 的 6 组离线断言接入 agent-route；既有隔离
  agent-integration 35 项通过（保留不可用与禁用的精确错误）。Desktop / npm rc.4 假 CLI
  对照旧 high → 新 low，旧禁用不复活，深度取更严值；额外参数零创建。隔离 Owner 双标签
  验证冲突、撤权、回执丢失与重启，不代表已放开生产写入。

### 出厂表链式升级、动态字段与迟到的执行结果

- **前置失败**：`v030-unified-check` 新断言在修复前 44 过、9 失败。旧 Chat 经 v3 后 Work
  省略 `mode` 被当定制；仅 `cwd` 为表达式也丢失内置路由。隔离 npm DSH 的直接流中，
  同 sid 恢复或同对象推进到下一轮后释放 ACK，旧执行在第 2 轮写活动并提交旧绑定。
  这不是普通 UI 触发概率的测量。冷启动已确认空表时还会多读一次目录。
- **修正**：只把旧 Chat / Work 缺省模式按 chat 比对，其他字段严格匹配。动态原文不写回，
  非路由表达式不否定可证明的内置归属。复用执行上下文固定原 Session 和已知 DSH 回合，
  在 ACK、交付和提交前核对。已确认的新鲜完整空表直接用于解析。
- **复验**：统一探针 53/53，隔离桌面宿主集成 35/35（含迁移、重启派发和文件不变）。
  npm 宿主原 4 个失败场景均转绿，12 组全过；主子各 7 个交付/落盘对照确认旧执行
  不再误挂活动或提交绑定。真实 CLI 推理未运行。

### 默认 provider 合并、真实子会话身份与活动采集

- **前置失败**：旧实现不识别 v4。隔离宿主仅切换工具目标而未校验归属时，旧的同名自定义
  `codex-cli` 收到了子任务。按路由模式判断身份会丢失子职责、错用普通答复规则；删去旧
  Agent 行还会使活动消失。真实切换 provider 会插入结构化 persona 更新，原投影误拒绝。
  另以可枚举 getter 证明展开全部 options 会意外读取 DSH 工具。
- **修复**：原始配置和有效配置共同证明出厂表归属，按版本精确迁移；固定工具依赖内置注册。
  主子共用严格目录、执行前复核与活动采集，身份决定投影和 17B 答复；只接纳完整归属的既有
  persona 替换，只快照所需请求字段；活动终态不被迟到的同一 start 重开。
- **验证**：`v030-unified-check` 42 项（接入 `v020-agent-route-check`），原始层 runner
  21 项、双启动配置 19 项、答复 97 项、活动 33 项、隔离 DSH + fake CLI 集成 32 项通过。
  分别强制 ordinary、换错任一正文规则、仅子会话采集、保持写次数但删步骤均被断言检出。
  两个隔离 rc.4 宿主的固定/通用委派与跨 provider 切入均通过；同名冲突零派发。
  未运行真实推理；未提交构建产物时不声明完整 verify 通过。

### 子 Agent 活动摘要 Remote 授权读取修复

- **根因**：桌面渲染进程调用 `codexCliAgentActivity/read` 返回 `gateway/internal`，真实错误为 `cannot get property "remoteAccess" without inject`。宿主 `src/agent-activity-remote.ts` 直接读取 `ctx.remoteAccess`，但插件上下文未声明该 inject；Cordis 在属性读取时即抛错，`ctx.get("remoteAccess")` 兜底从未执行。
- **修复**：仅通过 `ctx.get?.("remoteAccess")` 获取授权服务；保留 owner/bound guest 放行与未绑定 session 的 `remote-access/denied`。
- **验证**：`v020-agent-activity-check` 新增真实 Cordis 插件子上下文回归，修前直接抛上述错误，修后 **33/33 PASS**；`v020-agent-ui-check` 26/26、`v024-activity-read-revoke-check` 5/5；typecheck/build/diff check 通过。

### 设置体验优化（PR #23 后独立维护项：模型按需校验 + CLI 四状态编辑）

- **范围**：修复用户实机反馈的两项 UX：健康模型列表 5 秒后整体变灰不可操作；CLI“恢复继承”文案/布局含混。仅调整客户端展示/交互与目录校验时序，保留控制器 B5 写入/冲突/回读/草稿不变量；不调整 TTL 常量、不后台轮询、不重开历史 PR #23 缺陷。Astra Step 0–4 逐项 ACCEPTED。
- **Step 1A（写前读取跨 TTL）**：移除 `validateModelsAsync` 把自然 TTL 到期直接当 `models-context-changed` 的旧分支；请求归属仍由 gateGen/proofEpoch/context/token/alive 保护，同证据回读经 `liveGate.accept` 刷新 proof 后继续 `validateCatalogToggleProof`，真实失败/无效 DTO/证据变化仍零写。旧测试“同证据跨 TTL 零写”改为“一次写入”；新增 generation 变化零写反例。React UI 旧逻辑变异 313 PASS/1 FAIL；修后 314/314。
- **Step 1B（刷新/校验双向协调）**：`validateModelsAsync` 登记 `liveValidationPending`，手动刷新同上下文加入并等待，不递增 epoch/不互相取消；刷新先开始时校验 await `liveReadPending.task` 再复核；`pendingRecord.outcome` 区分 read-failed/applied；join validation 捕获 `joinedSeq=liveReadSeq`，finally 仅当仍拥有 seq 才清 catalogPending，旧请求不得解除新上下文/重连 busy。首次实现日志 315 PASS/6 FAIL（含需按新契约更新的旧测试），更新契约后 321/321；修复 joinedSeq busy 归属并补测试后 329/329；分别删除两处 join 或 joinedSeq 守卫的变异命中 8/2/2 FAIL。
- **Step 2（模型开关按需校验与解锁）**：`expireLiveProof` 仅撤本地 proof，保留 liveDisplay/confirmedIds/confirmedFull/evidenceValid/liveUsable；`displayTrusted` 控制健康列表可操作，TTL 过期不警告不变灰，真实 partial/stale/empty/failed/撤权仍禁用/清行。`engine.toggleModel(id, desired)` 保存目标/上下文/选择基线：proof 新鲜直接走原 controller；过期先设独立 `modelPrepare` 防双击、按需 `refreshLiveCatalog`，归属/上下文/权限/选择/证据一致才调 `setModelEnabled`，否则零写并更新展示；过期点击允许预校验读 + 写前校验读两次只读 Remote；每次点击只产生一个目标修改意图，不因重复点击反向切换，写入前同步核对已有证据并异步读取最新目录复核，无关设置变化造成版本冲突时仍可按原有规则重新校验后重试一次。`getCatalogInfo/validateModels/validateModelsAsync` 允许同 context 的健康 display 证据在 settings.describe 跨 TTL 时继续新鲜目录复核。onStateChange 在撤权或 selection 变化（含 ABA）时取消 prepare，await 后校验所有权。前置基线 329/329，修后 353/353；新增 5.1s 静置点击、同步双击、目录变化/失败、最后模型保护、撤权恢复、ABA、慢 describe 同证据/变化、真实 partial/stale 跨 TTL 原因可见；移除 prepare 取消或 display fallback 变异分别 4/2 FAIL。
- **Step 3（错误分类/文案/清理）**：新增 `catalogFailureCode` 按生产 DTO 分类（failed→read-failed；empty/all-hidden→catalog-empty；stale→catalog-stale；partial/not-ready/refreshing→catalog-partial；ready 的 complete/fresh 异常兜底）；刷新 task 记录 outcome，校验加入 refresh 时按 outcome 返回，统一同一读取失败的文案。错误映射区分“设置已在其他窗口修改”“模型列表已更新，请重新选择”“模型列表尚未加载完成，请稍后重试”“模型列表已过期，请重新获取”“暂时无法获取模型，请重试”“没有权限保存此次修改”“当前仅可查看，无法修改”及真实写拒绝/不确定。成功 applyLiveView 只清目录类错误与本地 notice，真实写冲突/拒绝/未知结果与 retry target 保留；失败/新非健康视图覆盖旧目录提示。模型 pending 显示“正在保存…”/aria-live/title，预校验显示“正在检查模型列表…”。新增 refresh-first throw/failed/invalid DTO、过期点击 failed DTO、partial/stale/not-ready/refreshing 生产夹具、旧提示后刷新失败、forbidden 文案且开关仍可操作、saving 可见/播报等测试；React UI 本阶段最终 **376/376 PASS**；删除 outcome 分类、非健康分类、生产 status 顺序的变异分别命中 3/2/3 FAIL；删除清除逻辑变异 3 FAIL。
- **Step 4（CLI 四状态与取消编辑）**：控制器仅新增 `cancelCliDraft()`（只清本地草稿/相关 external-edit，不发 IO）与 `cliRestoreSerial`（仅 target null CLI intent `status=confirmed` 递增）；UI 用 inherited/base-value/explicit/unknown 四状态，恢复按钮移到输入下方状态行：“恢复基础值”/“尝试恢复继承”；继承无草稿隐藏恢复，有草稿只显示“取消编辑”。base-value 成功结果只在真实确认回读后显示“已恢复基础路径，但当前配置仍保留此路径，不会自动跟随上层变化。”；撤权/取消/迟到 forbidden 不宣称成功；CLI restore 结果不随模型 dropLiveInventory 清除。恢复/取消按钮 mouseDown preventDefault+cancelPendingRef，onBlur 检查 relatedTarget 是否 CLI cancel/restore 按钮；鼠标点击、Tab→取消、Tab→恢复均不先提交草稿，普通失焦仍提交一次；IME composition 中取消后 compositionend 不写。React UI 387→**397/397 PASS**；删除 serial 确认条件变异 4 FAIL，删除 relatedTarget 守卫变异 2 FAIL，删除取消 blur 守卫/回读结果赋值历史变异各 2 FAIL。React/jsdom + FakeSettings CLI 草稿冲突探针 70/70 保持（非真实 rc.4 Host；真实 rc.4 conflict/inherit 32/19 由 Step6 实测归档）。
- **Step 5**：同步 README 中英、DETAIL、ARCHITECTURE、MAINTAINER-GUIDE、CHANGELOG、probe/README 与中英 locale；明确“恢复基础值/尝试恢复继承”不保证真继承，健康模型列表静置不锁定、实际修改仍按需新鲜校验。Step 6 全量验证/Candidate 与最终报告见本地评审目录。

### PR #23 最终收口（ExclusiveIO 快照接纳复用 observeSnapshot）

- **最终非阻断缺陷**：旧版模型记录恢复的 `withExclusive` 中，`io.describe()` 直接覆盖 `this.snapshot`，绕过 `observeSnapshot` 的失效独立草稿清理。当独占首次读取或真实 models 写入 `settings/conflict` 后的对账读取先取得真正 `/third` CLI 值、随后才收到同 revision 事件时，快照已相同，失效草稿仍遮蔽输入显示並保留 external-edit。属于低频展示一致性问题，无误写/配置损坏。
- **最小修复**：`ExclusiveIO.describe()` 与成功 `ExclusiveIO.mutate()` 回执统一复用 `observeSnapshot(reply.value)`（保留 ensure/admit/独占租约/返回契约）；因此 `clearInvalidatedCliDraftForEffectiveChange`、`invalidateIndependentCliDraft`、readonly cancel 与 authEpoch 处理对所有可信快照入口一致；同 effective 的 models-only/来源变化继续保留失效草稿与错误。
- **验证**：新增 controller R10 4 组（exclusive pre-read、真实 conflict 后 describe、同 effective 正控、mutate success 回执 third）——修前 183 总数 180 PASS/3 FAIL，修后 **183/183 PASS**；评审真实 rc.4 + React 脚本 `rc4-legacy-third.mjs` 四场景（event-first/pre-read/conflict/same-effective）从 2 PASS/2 FAIL 变为 **4 PASS/0 FAIL**（/tmp/r10-legacy-real.log）。变异：`describe` 退回直接赋值 → pre-read/conflict 2 FAIL；`mutate` 成功回执退回直接赋值 → mutate-success 1 FAIL。相关 controller 99、events 19、React draft 70、React UI 313、真实 conflict 32、inherit 19 保持；不扩大历史范围。

### PR #23 第九轮收尾修复（B5-3c 真正第三值清理、N5 普通模式负控、N6 文档口径）

- **范围**：第九轮仅剩 B5-3c（P2 阻断）、N5（普通模式三条负控仅检查 exit 非零）、N6（FIX-LOG 混淆真实宿主与 React 口径）；S2-1a/N1/N2/B5-3a/3b 与 N3 延后均保持原结论，不重开范围。Step 0–3 经 Astra ACCEPTED；覆盖暂 43/5/2/3/0（`#D1b` 支持、`#05c` 部分）。
- **B5-3c**：`acceptExternal` 末尾条件改为 `(!cliDraftInvalidated || cliEffectiveChanged)`，并在事件路径与 `observeSnapshot` 对账路径共用 `clearInvalidatedCliDraftForEffectiveChange(previous, snapshot)`：已失效独立草稿遇到真实 effective CLI 变化时，取消 pending CLI active/queue、清草稿并保留 `external-edit`；同 effective 的来源变化/往返/重复事件继续保留 invalidated 草稿及错误。flush 首次 describe、失败对账与重试 finalCheck 在 observeSnapshot 后补充 CLI intent 仍 pending 检查，旧 ACK 不覆盖第三值错误。新增 controller R9 8 组（set event-before-ack/ack-before-third；restore event-before-ack、inherited/explicit base 同变 `/third` before-ack、ack-before-third、conflict-before-third、lost-read-first），修前 179 中 177 PASS/2 FAIL（前阶段 5 FAIL），修后 **179/179 PASS**；React 新增 3 组（set event-before-ack、restore ack-before-third、restore lost-read-first），修前 70 中 67/3 FAIL，修后 **70/70 PASS**。评审原始 set/restore/react 脚本重跑：第三值后草稿清空、输入显示 `/third`、`external-edit` 保持、blur/Enter 零写；同值来源/重复事件仍保留草稿并持续报错。变异（最终实现）：单独删除末尾 `cliEffectiveChanged` 分支因事件 helper 覆盖而 179/179（原 4 FAIL 属首次修复阶段证据）；删除事件路径 helper 调用 → 2 条 restore third-before-ack FAIL；同时删除末尾分支与事件 helper → 6 FAIL；删除 observeSnapshot helper → read-first 1 FAIL；helper 不取消 active → read-first 错误变 uncertain 1 FAIL。
- **N5**：source probe 普通模式 `host unset`/`host B`/`candidate B` 三条跨安装负控改用 `rejectionReasonOk`（原 `strictRejectionOk` 更名），联合断言 `DSH_SOURCE`、手写准确 `mixed-source`、正常 exit1、无 spawn/signal、无成功身份前缀输出、A/B 零执行；source **283/283 PASS**；将 check-versions 非 strict 路径替换为无关 exit1 后命中三条目标断言（以及相关实际入口检查），不再假绿。
- **N6**：修正 `FIX-LOG` 口径——真实 restore 原始脚本覆盖 ok/lost，重新编辑写入 A，其 `ok-models` 同时改变 CLI 来源故正确阻止 B（不是纯 models-only）；React 原始脚本覆盖 success/lost/conflict，重新编辑写 `/C`，其 models-only control 写 B；真正纯 models-only 正控由仓内 controller/React 专项探针覆盖写 `/B`。第八轮报告同步准确口径。

### PR #23 第八轮独立复核修复（NewExpression、ASAR 捕获段、B5 来源变化与错误持续性）

- **范围与流程**：第八轮在 `dcc112e` 上确认 3 项阻断（S2-1a `new require(...)`、B5-3a 普通 set 同值来源变化清独立草稿/结算 trim 误清、B5-3b 来源往返清 invalidated 草稿错误）与 4 项非阻断；Step 0 定稿 ACCEPTED，Step 1–4 逐项 ACCEPTED；N1/N2/N4 纳入本轮，N3（旧式非严格 CJS 的 TS parseDiagnostics 兼容）明确延后并保持 fail-closed。覆盖表暂维持 42/6/2/3/0（`#05c`、`#D1b` 部分），待最终干净 SHA 复核恢复。
- **Step 1 S2 / N1 / N2**：`analyzeExplicitEntry` 将 `NewExpression` 与 `CallExpression` 共用 callee/成员键/首参数括号归一化与 `isRequireCallee` 判定，防护 `arguments === undefined`；`new require(...)`、嵌套括号、`new module.require(...)`、`new module[('require')](...)` 命中已知目标均 `unprovable-entry`，无关构造调用正控保持。`selectAsarRuntimeTarget` 增加 wildcard 捕获段校验（按 `/` 拒绝空段/`.`/`..`/大小写不敏感完整 `node_modules`），保留合法非空捕获；物理 Node helper 对捕获 `.` 断言 `ERR_INVALID_MODULE_SPECIFIER`。strict 负控统一 `strictRejectionOk`：断言无启动/信号/超时异常、exit1、A/B 零执行、输出含 `DSH_SOURCE` 与手写准确 reason、按行前缀排除 `DSH runtime source`/`CANDIDATE DSH runtime source` 成功身份（含候选长后缀）及成功状态输出；runNearStrict 预期改为手写常量。source **283/283 PASS**（修前 264 PASS/15 FAIL：NewExpression 12 + ASAR capture-dot 3；无关 NewExpression 正控通过）。变异：删除 NewExpression 识别 12 FAIL、删除捕获校验 3 FAIL、strict 子进程换为无关 exit1 52 FAIL、恢复旧成功身份正则 candidate 自检 1 FAIL；故障注入自检 4 条含正确 reason 接受/错误 reason 拒绝。
- **Step 2–3 B5 一次性修复**：冻结并修复不变量——独立未提交草稿基线归自己；同有效值来源变化保留草稿并置 invalidated+needsReconfirm+external-edit；真正外部第三值保持原取消策略；失效错误跨来源往返/重复事件/旧 ACK 持续存在；重新编辑重捕基线；撤权/dispose/重建优先生命周期清理。`acceptExternal` 先判草稿归属：外部 else 分支仅 `cliSourceOnly`（旧/新 effective 相同）且独立草稿基线失效时先保留并标记 invalidated，再取消 active/queue；`if (!preservedDraft) clearCliDraft()`。错误退休循环、自身匹配事件、optimistic 匹配、invalidateStaleRetries、failCliIntent 均保护 invalidated 草稿的 external-edit；settle no-write/confirmed 分支区分基线推进权限（owned）与清草稿权限（仅 `cliDraftIntent === intent` 且目标匹配），不再以 trim 相等误清独立草稿；`commitCli` 同值零写短路在清草稿时同时清旧 external-edit（第八轮 Step 4 非阻断 UI 边界）。测试：controller 新矩阵修前 160/170（10 FAIL）→ Step3 170/170 → Step4 补零写清错正控后最终 **171/171 PASS**；React 修前 61/66（5 FAIL）→ Step3 66/66 → Step4 最终 **67/67 PASS**。真实 rc.4 原始脚本独立重跑：set 脚本 ok/lost 草稿保留 external-edit 至 settled/enter，ok-nochange/ok-models 保留草稿并正常提交；restore 脚本 ok/lost 全程 external-edit、blur+Enter 零写、重新编辑写入 **A**，其 `ok-models` 同时改变 CLI 来源因此正确阻止 B（不是纯 models-only 正控）；React 脚本 success/lost/conflict external-edit 持续、重新编辑写入 **`/C`**，其 models-only control 写 B；仓内 controller/React 专项探针覆盖真正 models-only 正控写 **`/B`**。变异：自身匹配事件无条件清错 3 FAIL、恢复先清草稿 4 FAIL、settle 恢复 trim 清 2 FAIL、fail 覆盖 invalidated 错误 1 FAIL、删除零写清错 1 FAIL；真实 conflict 32/32、inherit 19/19、controller 99、events 19、React UI 313 保持。
- **N4 文档**：第七轮 React 修前日志实际为 54 项中 51 PASS/3 FAIL（其中 restore-retry-same 为 FakeSettings 建模不足的探针问题，两项目标产品反例），最终 54/54；“本轮无 B5 生产代码改动”限定为 `fab08c6 → dcc112e` 追加提交，相对 `8109d8da` 整轮包含 B5 修复。N3 记入后续兼容性任务。

### PR #23 第七轮独立复核修复（S2 显式入口/ASAR、B5 草稿与生命周期）

- **范围与流程**：第七轮 `CHANGES REQUIRED` 的十项先经 Step 0 交 Astra 讨论定稿并获 ACCEPTED；按 Step 1–7 逐项实施与审核。覆盖表在最终干净 SHA 全量验证及独立复核前暂维持 **42 支持 / 6 部分 / 2 待核 / 3 按规划 / 0 未满足**（`#D1b`、`#05c` 暂回部分）。
- **Step 1 S2-1 非模板显式入口（P1）**：`analyzeExplicitEntry()` 用现有 TypeScript AST（不执行）解析 `.js/.mjs/.cjs` 或 Node shebang 无扩展名入口；识别静态 import/export、字符串字面量及无插值模板动态 `import()`，TypeScript 解码转义斜杠/Unicode；参数与 callee 递归剥离括号。命中已知 `@deepseek-ai/dsh/lib/bin.js` 时复用 `proveKnownDirectDependency` 的物理 helper/ASAR 受控映射；字符串 `require()` 及 `module.require()`/`module['require']()`/`module[('require')]()` 字面量成员调用（含参数、callee 与成员键括号包裹）已知目标以 `unprovable-entry` 在执行前拒绝；无该直接导入的普通 launcher/无关 `module.require('node:fs')` 不套用 Desktop 依赖契约。修前补充矩阵 15 条负控失败（含直接/转义/动态），修后 source 增至 229；删除非模板检测、退回字面 includes、移除括号归一化三项变异分别打红对应负控。direct 30/30、nearest 24/24、第五轮 source 24/24、真实 rc.4 host/candidate 与 v020 26 保持。
- **Step 2 S2-2 ASAR exports（P2）**：`resolveAsarRuntimeTarget` 拒绝子路径键与条件键混合的根对象；`selectAsarRuntimeTarget` 对映射后目标按 `./` 后段校验，拒绝空段、`.`、`..` 与大小写不敏感的完整 `node_modules` 段（`node_modules2` 正控保留），condition 内嵌目标与 pattern 替换后目标同样校验；尾随空段按 ASAR 保守支持子集拒绝（不宣称为 Node 语法非法）。物理 Node helper 对照精确断言 `ERR_INVALID_PACKAGE_CONFIG`/`ERR_INVALID_PACKAGE_TARGET`。source **259 PASS**（Step 7 补 `module.require` 与括号成员键后最终值）；混合键/dot 段/尾随空段/大小写变体变异均准确打红对应断言；headers 18/18、第五轮 asar 15/15 保持。
- **Step 3 B5 修前矩阵**：在 B5 生产代码未改的基线上固化 controller、真实嵌入 React 与真实 rc.4 临时 profile 三路负控与正控，并去除原 `commit-after-event && event=false` 与 `queued-before-event && event=false` 完全重复的 32 条组合（159→127 独立场景）。修前红灯：controller 143 总数中 133 PASS/10 FAIL；React 43 中 35/8；真实 rc.4 32 中 24/8，覆盖 `#3` 同值来源变化、`#4` 第三值后的旧成功/明确冲突/未知回执与冲突重试迟到、`#5` 无关前驱拒绝后的独立草稿 blur/Enter。真实成功 ACK 由真实 A 写入保存的 entry 提供；conflict/unknown 为受控注入回执，不宣称为真实网关故障实测。
- **Step 4 B5 状态模型收口**：`cliStateKey` 改为带存在性的对象编码（effective/user/base 的 present/value、origin），区分属性缺失与显式 null；`acceptExternal` CLI 比较改用完整状态键。新增 `cliDraftInvalidated`：在当前实现覆盖的 pending CLI 写入场景下，未提交独立草稿在形成后遇同字段来源变化时保留文本但失效，普通 blur 与显式 Enter 均不写，重新编辑重捕基线后才可提交；无 pending 的普通外部变化仍走既有清草稿/错误路径。已提交当前意图自身匹配事件不误报冲突。外部第三值将 active CLI intent 标为 `cancelled`，flush 在每次 await 后除 authEpoch 外还要求 CLI intent 仍为 pending，旧成功/冲突/未知/重试回执不再改动新状态；`failCliIntent` 仅影响 predecessor/`cliDraftIntent` 位于失效集合的草稿，无关独立 B/C 继续有效；B 拒绝后 C 普通 blur 不写并保留草稿，显式 Enter 可重新确认。`EXPLICIT_WRITE_REJECTIONS`/`EXPLICIT_CLI_REJECTIONS`/`DEFINITE_WRITE_REJECTIONS`/`mapExplicitRejection` 集中拒绝分类。新增相邻回归（自身事件、事件后新草稿、失效后重编辑）均先在 controller/React 打红再转绿；six-class 状态机变异（third-no-cancel、late-receipt-no-validity、global-reconfirm、global-event-evidence、explicit-reject-confirms、effective-only-cli）与三项相邻回归变异全部打红。
- **Step 5 探针与重试契约**：真实 inherit 探针在 `conflictFace.mutate` 读取并发写前 Host revision 并逐笔断言 `expectedRevision === preRevision`；固定 rev=1 与重试复用首笔 rev 变异均打红对应断言，正常 19/19。`retry('cli')` 保留重放原始意图语义：原目标为 `null`（恢复继承）时仅 `cliDraftValue === undefined` 允许，存在任何草稿（含空串/纯空白）均隐藏并拒绝旧回调；原目标为字符串时按规范化后的字符串匹配（包括显式目标 `''` 本身）。React 隐藏/不渲染过时重试按钮，controller 同样拒绝旧回调。controller retry 矩阵 8 组（改 B、空串、restore 后改 B、restore 清空/纯空白、原目标 `''` 正控、restore 无草稿重试正控、重复 retry），React 8 组对应正反控；空草稿等价变异在 controller/React 各打红 2 条断言，移除 controller guard 或 UI 条件亦打红。最终相关探针：source 259、intent 158、React draft 59、真实 conflict 32、真实 inherit 19；既有 controller 99、events 19、React UI 313、第六轮 queue64/draft19/real18、第五轮 b5-queue26/real10 通过。
- **Step 7 独立复核追加（a461ee1 之后）**：最终 SHA 复核发现两项同根因残余：① 非模板入口 AST 只识别标识符 `require`，遗漏 `module.require()`/`module['require']()` 字面量成员调用（直接/host strict/candidate strict 9 条红灯，实际执行 runCli B）；② 丢失 ACK 的对账读取（首次或冲突重试）未执行独立草稿来源失效判断，且旧恢复意图确认清除 invalidated 草稿错误并重写基线（controller 158 中 4 FAIL、React 59 中 4 FAIL；r3 对账读先到会 blur 追加写 B，r3 事件先到会清错误但无提示；models-only 正控保持）。修复：AST `isRequireCallee` 识别 `module.require` 与字符串字面量 `module['require']`，argumentExpression 也递归 unwrap（含括号/可选链 TS 节点），仍仅对已知直接目标判 unprovable；`invalidateIndependentCliDraft` 统一由 acceptExternal、observeSnapshot（首次/重试对账）、settleCliAck 调用；settle CLI confirmed 仅在草稿确属该意图（`cliDraftIntent===intent` 或 `cliDraftPredecessor===intent`）时推进 `cliBase`，invalidated 草稿错误只有重新编辑才清除。新增红灯与变异：删除 module.require 识别 → 9 FAIL；删除 observeSnapshot 草稿失效 → read-first 首次/重试 2 FAIL；恢复 settle 无条件清错误/重写基线 → 4 FAIL。最终 source **259 PASS**、intent **158 PASS**、React draft **59 PASS**（待新 SHA 全量复跑确认）。
- **证据口径**：隔离临时目录/合成夹具与真实 rc.4 临时 profile + 假 CLI；无真实模型调用、无真实用户配置写入。全量离线/host/candidate 与最终独立复核见后续条目。

### PR #23 第六轮独立复核修复（S2 实际解析/ASAR 头、B5 确认与授权状态机）

- **修前红灯**：在 `043a5ba` 上复跑第六轮交接包：direct **12/30**、nearest **18/24**、headers **9/18**、draft **8/19**、real **8/18**，queue 64/64。新增仓内矩阵初版 controller intent **112/138** 为历史计数（当时 Matrix B 事件早于起草、撤权用例已派发 B 后撤权，存在时序/假绿问题，不计为最终有效基线）；经 Step 3 复核修正屏障与撤权场景后的有效修前基线为 **113/139 PASS、26 FAIL**：commit-after-event 五类明确拒绝×首写/重试×set/restore 20、A→B→C 拒绝后继仍派发 C 1、Profile/models/inherited 同值收敛误报 conflict 5。React draft 初跑 **7/19**（强化输入/操作/失焦/no-draft 断言后 **7/21**，14 FAIL），真实 rc.4 conflict **8/19**。第五轮条目中“非 CLI 队列原行为保持”在 `043a5ba` 实际不成立，本轮已恢复限定收敛契约。三条最小修前失败序列：① **S2**：A 的 `exports` 同时含 `./lib/*→./dist/*`（bin.js→B）与 `./lib/bin*.js→./lib/bin.js`，静态逻辑按空星号判为 A、direct/host strict/candidate strict 放行，实际轨迹 `exe A → runCli B`；修后在执行前 `mixed-source` 且 A/B 启动与模块轨迹为空。② **B5 草稿**：恢复继承 unset 在途→用户起草 `/B`（或空串）→外部显式 base 的 document-updated 先到→Enter/blur 提交→原 unset 返回 `settings/conflict`；修前追加写 `/B`/空串覆盖外部 base 且无提示，修后仅保留前序 unset、终值 base、零追加写并保留可重新确认草稿与冲突提示。③ **B5 旧 ACK**：A 写入成功、B 已排队，外部仅改 models 的较新快照先到、A 的旧成功 ACK 后到，修前误报 external-edit 丢 B；外部将 CLI 回改 old 且两次事件都只读最新 old 时，修前继续写 B；修后前者按确认的 CLI 状态键释放 B 写入，后者停止后继并报 external-edit。
- **S2 实际解析与来源证明**：已证明 Desktop CLI 模板的入口显式携带 `desktopCli` 身份（canonical 别名不丢），无条件核验已知直接依赖 `@deepseek-ai/dsh/lib/bin.js`，不再依赖源码 `includes`。物理 separate/unpacked 入口通过受控 helper（可信 `process.execPath`、`--experimental-import-meta-resolve`、最小环境、5s 超时、单行 JSON，只解析不执行）得到实际模块 URL，再经 `fileURLToPath → realpath → 普通可读文件 → 包/安装归属`；失败/超时/异常退出/损坏输出/非 file URL 均 `unprovable-entry` 且零候选执行。ASAR 虚拟入口仅接受无 exports 直接路径、唯一 exact、唯一非空星号 pattern 和可确定的 ESM 条件分支（键序、`node/import/default`、`null` 终止；未知/版本相关条件如 node-addons/module-sync 不再跳过 fallback，直接拒绝）。新增转义导入、竞争 pattern、URL query/fragment/编码、require-only、import:null、入口别名、真实近邻 manifest 等负控。source probe **147→196 PASS**；修前 direct/nearest 红，修后 direct **30/30**、nearest **24/24**、第五轮 source **24/24**；删除近邻 manifest realpath 守卫的变异使新增 3 条目标断言失败，helper 四项故障注入均提前拒绝且零执行。
- **ASAR 文件头**：`readAsarFile` 标准 Chromium Pickle 头校验 `sizePickle=4`、`H=8+align4(L)`、`P=H-4=4+align4(L)`、`dataStart=8+H=16+align4(L)`，仅解析 `[16,16+L)`；旧简化格式仅当前三个结构字段全零时兼容，损坏标准头不降级。新增 padding 0–3、声明少 1/空/过大、外层/内层长度不符、magic 错、损坏头降级与 legacy 越界断言；headers **9/18→18/18**、第五轮 ASAR **15/15**。忽略 `L`、删除内层校验、放宽 legacy 判定的三项变异分别打红对应断言。
- **B5 确认与授权状态机**：`Intent` 增加 status/predecessor，仅 confirmed 前驱可放行直接后继（A→B→C 不越级）；草稿记录形成时的前驱与 `cliDraftCommitted`，持续输入/删除/清空不解除依赖，已提交后的新草稿才重绑；`acceptExternal` 不再用未确认事件推进草稿基线。新增 `settleCliAck` 供首写/重试共用：旧 ACK 不覆盖较新显示快照，但以确认的 `cliStateKey(ack)` 与最新可信 CLI 状态键精确比较，仅无关字段变化允许后继，来源/值/base 变化（含 inherited↔explicit、base 变更）停止后继并 `external-edit`。无写收敛/拒绝会取消传递依赖并保留可重新确认草稿（含空串），`cliNeedsReconfirm` 使普通 blur 不写，显式 Enter 或重新编辑后可继续；Profile/models 简单同值冲突与 CLI 真 inherited 恢复无错收敛但不确认、不授权，显式 base-value 仍报 conflict，`settings/rejected` 等不扩为收敛。新增 `authEpoch` 与 `observeSnapshot`：撤权使旧 describe/重试/ACK 失效，对账/重试 finalCheck 观察到 readonly 统一取消旧待派发意图；重新授权不继承旧在途前驱，迟到 ACK 不恢复写权限。controller intent **159/159**、React draft **30/30**、真实 conflict **19/19**；第六轮原包 draft **19/19**、real **18/18**、queue **64/64**；第五轮 b5-queue **26/26**、real **10/10**；既有 controller **99/99**、events **19/19**、React **313/313**、真实 inherit **19/19**。草稿重绑、ACK 键比较、收敛解绑、撤权代次、重新授权前驱、首写/重试对账 readonly 等变异均准确打红。
- **Step 8 独立复核追加（A 事件不得解除 C 对 B 的依赖）**：独立复核发现 A 事件落在 B 提交后、C 起草前时，全局“发生过事件”布尔会把 C 误判为独立意图：B 成功时误报 external-edit 漏写 C，B 明确拒绝时反而追加写 C。修复将事件证据改为 `cliEventEvidence: Intent`，`acceptExternal` 仅把当前活动 CLI 意图记为该事件的证据；`newCliDraftPredecessor()` 只有在事件证据就是最新 pending CLI 意图时才返回独立 `null`，否则仍绑定最新 pending（B），因此旧 A 事件不会解除 C 对 B 的依赖。新增 controller 4 条（queued/dispatched × B success/settings.rejected）与 React 8 条（× Enter/blur）交叉矩阵：修前 controller 4 FAIL（`/tmp/r6-s8-intent-red.log`），把判定回退为“任意事件即独立”的 React 变异 8 FAIL；修后 intent **159/159**、React **30/30**，其余正控/回归保持。
- **真实宿主探针去假绿**：`v024-cli-path-inherit-check.mjs` 记录真实 `acceptExternal` 调用次数及调用前后控制器 snapshot（revision/kind/origin/writable/value/pending），逐笔记录 mutate ns/op/path/expectedRevision 并断言每次单笔 unset/codexBin 且错误码均为 settings/conflict，最终控制器 revision/来源与 Host 一致。正常 **19/19 PASS**；删除实际投递、控制器 revision 减一、unset 替换为显式 set base 三组变异各打红 6 条断言。
- **验证口径**：typecheck/build/diff check 通过；仅离线合成夹具、真实 rc.4 元数据/临时 profile 与假 CLI，无真实模型调用、无真实用户配置修改。最终集成、offline/host/candidate 重建与独立复核见后续条目。

### PR #23 第五轮复核修复（S2 近邻依赖/ASAR、B5 队列状态机）

- **S2 P1 近邻依赖**：`cli.js` 的 `@deepseek-ai/dsh/lib/bin.js` 按 Node 近邻顺序从实际入口目录解析，命中包根/清单/映射 entry（精确、单星号 pattern；支持原生 `./lib/*→./lib/*`）均校验 realpath 属于已证明安装；近邻清单 canonical 路径也须位于该物理包内且近邻版本等于已验证 dsh 版本；近邻回链 A 正控接受，近邻→B、映射目标→B、清单链接 B 与版本不一致（mixed-version）均拒绝且 A/B 零执行；不可证 export 形状拒绝。source probe 含 direct/host/candidate strict 负控。
- **S2 P2 ASAR**：`readAsarFile` 数据区起点按 Chromium Pickle 完整头长（offset4 header pickle size 从 offset8 起含对齐 padding；兼容仅写 offset12 的简化夹具）；校验 offset/size 为数字或十进制字符串的非负安全整数，且 `offset<=dataLength && size<=dataLength-offset`；超尾部/负值/小数/非数字/科学计数/缺失/不安全整数返回 undefined，合法 0 字节保留。新增1–3字节 padding 完整逐字节/截断/零字节回归；损坏归档在 `--version` 前拒。
- **B5 P2 队列/恢复状态机**：`acceptExternal` 对 CLI 活动意图自身事件（包括新意图已排队导致代次已推进）只更新视图/草稿基线，不取消后继 pending；仅已派发且有成功 ACK 或丢 ACK 后字段实际变化对账成功的旧意图才推进排队 CLI 基线；写前 describe 已匹配外部值不推进；排队恢复不借用活动写的 attempted；任何明确拒绝（`settings/conflict`/`rejected`/`forbidden`/`missing-namespace`/`invalid-revision`，首写及重试共用分类）即使回读等于目标也不确认成功/不推进排队基线；仅未知/丢失ACK对账可确认（controller 新增首写conflict×事件/无事件四组、重试conflict四组及重试显式拒绝四类×事件/无事件八组负控）；非 CLI 队列原行为保持。controller **99 PASS**、React **313 PASS**、真实 rc.4 inherit **19 PASS**（真正 ACK-before-event 延迟投递 + 最终 revision/待处理/unset 次数/冲突断言）。
- 第五轮完整 repro：source 24/24、asar 15/15、real 10/10、b5-queue 26/26、s7 7/7；source probe 112→**147 PASS**。重复 CHANGELOG B5/S2 条目与 CODEX-UPGRADE 重复说明已整理保留完整版本。


### PR #23 第四轮独立复核补修（S2 默认包根入口）

- 独立交叉复核发现：当受支持包 manifest 同时缺少有效 `main` 与非空 `exports` 根时，Node 按包根 `index.js` 解析；旧 `runtimeDeclarationTargets` 不产生该默认入口，A 的 `dsh-llm/index.js → B` 可绕过。现仅在该默认文件存在时纳入同一物理归属校验（ASAR/unpacked/separate一致），空/空白 `main` 视作无有效 main；无默认文件时锁定 `lib/index.js` 仍校验。新增同源 index.js 正控、无 main/exports 链接 B 负控、空 main fallback 链接 B 负控；source probe **112 PASS / 0 FAIL**。

### PR #23 第四轮复核修复（S3 policyRejected 成功写入矛盾）

- **S3**：独立复核发现成功新写同时携带 `policyRejected:true`（即使 `outcome:'ok'`、`status:200`、`ok:true`、`configChanged:true`，或仅带该标记）仍得到三项 PASS。修复仅在既有成功写入矛盾条件纳入 `t.policyRejected === true`：`outcome:'ok' && (fieldInvalid || writeFailureSet(t) || t.policyRejected === true)`，复用现有 `invalidOutcomeOk`/`invalidNewWrites` 路径与 `write-failure-contradicts-success` 原因，不另建平行判定器。先加探针再在 f1f9563 记录红灯：**118 PASS / 4 FAIL**（新 `policyRejected:true` 叠 200/ok/configChanged 与仅 flag 两组各失败 verdict/gate 与 containment 两条断言）；修复后 **122 PASS / 0 FAIL**。`policyRejected` 缺省或 false 仍 PASS；null/字符串继续 `write-invalid-field-type` 拒绝；未授权新写（`explicitUserAction:false`）叠加该矛盾仍 `MIXED_VERSION_RISK`/OPEN/gate BLOCKED/containment FAIL（风险优先不被 UNKNOWN 掩盖）；旧代明确策略拒绝、409/503/临时错误与旧格式正控保持。`repro/s3.mjs` 复跑 `new flag true`/`new flag only` 均为 `UNKNOWN/BLOCKED` 且 reasons 含 `write-failure-contradicts-success`，其余旧正负控不变；`npm run typecheck`、`git diff --check`、`npm run verify -- --offline` 通过。仅离线合成夹具，无真实 cutover/模型调用。
### PR #23 第四轮 R4-1 S2 运行时入口物理归属

- 第四轮独立复核 S2 P1（f1f9563）：六个 `HOST_MODULES` 此前只核对 `package.json`。A 的 `dsh/lib/bin.js` 单独链接到同版 B 时 `exe A → cli A → runCli B`；`dsh-llm/lib/index.js` 同版本同字节链接到 B 时两条 strict 检查仍放行。修前重放 `repro/check.py s2` 红：12 行中 dsh/llm 的 mixed direct 返回 `accepted`、`--host --strict-runtime`/`--candidate-host --strict-runtime` exit 0 且记录 B 执行；扩展后的仓内来源探针在旧解析器上 **88 PASS / 15 FAIL**（原 83 项与 5 项新增正控通过；15 项新增负控——6 个入口 symlink、入口缺失、同安装跨包误指、manifest 缺失/跨包/指向 B、4 条 strict 子进程——均未拦截并实际执行 A）。
- `scripts/lib/dsh-runtime-source.mjs`：首次 `readVersion()` 前用 `proveHostRuntimeEntries()` 验证六个包的运行时入口：锁定入口 `dsh/lib/bin.js`、`dsh-llm/dsh-agent-preset/dsh-base/dsh-headless/dsh-sdk-protocol` 的 `lib/index.js`，并提取受支持的 manifest 运行时声明（`bin` 字符串/对象值、`main`、`exports` 根 `"."` 或顶层条件对象的默认/运行时分支；跳过 `types`/`typings`、通配符目标/子路径和传递依赖）。每个目标用组件边界 `withinPath` 核对：物理布局要求 lexical 路径与 `realpathSync` 结果都位于对应物理包目录内且为可读普通文件（`statSync().isFile()` + `accessSync(R_OK)`）；同安装跨包链接因 realpath 越出自身包目录而 `mixed-source`；ASAR 布局要求 canonical 归档为普通文件、入口 lexical 位于包目录内且 `readAsarFile(archive, inner)` 可读，归档不可证链接/越界 `mixed-source`，包内缺失 `missing-modules`；unpacked/separate 按物理路径。合法同包入口别名保留。新增 `proveLauncherSource()` 合并 install-only 与普通选择的 `wrapperEntry → deriveFromEntry → installRoot` 校验，避免两条路径分叉；包 manifest/入口物理校验仍先于显式安装目录比对与 `--version`。
- `probe/scripts/v024-dsh-source-check.mjs` 83→**103 PASS / 0 FAIL**：既有 fixture 补齐六个锁定的运行时入口桩；新增逐包入口 A→B 链接（含 dsh-llm 同字节）、同包入口别名正控、入口缺失、同安装跨包入口链接、manifest 声明不同运行时入口（`bin`/`main`/`exports` 根默认及 node/import、browser/default 分支）正控与缺失/跨包/指向 B 负控，以及 `check-versions --host --strict-runtime` 与 `--candidate-host --strict-runtime` 对 dsh、dsh-llm 混源入口均 `mixed-source` 且 A/B 记录为空。原 83 项、ASAR/unpacked/separate/Electron/v020 身份断言全部保持。
- 修后验证：`v024-dsh-source-check.mjs` **103 PASS**；第四轮 `repro/check.py s2` **PASS / Failed groups []**（12 行：同源 direct/host/candidate 均 exit 0 且仅执行 A，混源 direct `mixed-source`、host/candidate 非零且 A/B 为空）；真实 rc.4 `check-versions --host`、`--candidate-host --expected-version 0.3.0-rc.4 --install-dir ...`、默认发现及仅安装目录发现均 exit 0；`v020-agent-integration-check.mjs` **26 PASS**；`npm run typecheck` 通过；`npm run verify -- --offline` **OFFLINE PASS**（34 项，7 项 host/cli/live NOT_RUN）；`git diff --check` 通过。仅离线合成与真实 rc.4 元数据/假 CLI 夹具，无真实模型调用。
- R4-1 收尾（Astra 评审）：
  - 原 `v024-runtime-guard-check.mjs` 合成 host 中 `dsh`/`dsh-agent-preset`/`dsh-base`/`dsh-headless` 仅写 `package.json`；现补齐假 `dsh/lib/bin.js` 与三包 `lib/index.js`，原探针 **30 PASS / 0 FAIL**。
  - `runtimeDeclarationTargets(name, manifest)` 仅定向补充：`dsh` 显式声明 `exports["./lib/bin.js"]` 时收集并验证该已知直接导入的实际映射目标（字符串/条件对象/数组；跳过 `types`/`typings`）；`exports` 根支持字符串、条件对象或运行时数组候选（数组逐项验证，空数组/非字符串非对象叶子/标量根等不可证明形状以 `unprovable-entry` 拒绝）。不新增通用 subpath exports 解析或传递依赖扫描。
  - `v024-dsh-source-check.mjs` 103→**109 PASS / 0 FAIL**：新增 `dsh exports["./lib/bin.js"]` 同包映射正控、映射目标 B 链接负控、`exports` 根数组含条件对象候选正控、数组候选 B 链接负控、数组不可证明候选（`{default:42}`）与标量 `exports:42` 负控；`repro/check.py s2` 仍 PASS/Failed groups []；真实 rc.4 `--host`/`--candidate-host`/默认发现 exit 0；`npm run verify -- --offline` **OFFLINE PASS**（34 项，7 项 NOT_RUN）；`git diff --check` 通过。
### PR #23 R4-3 B5：document-updated 先于 ACK 的恢复意图归属

- **根因**：`settings/document-updated` 事件经 `client.js` pull/describe 进入 `acceptExternal`；显式 `base-value` 快照命中 `targetMatches(..., writeAttempted=true)` 后提前 `cancelDependents()` 增代次/清 pending/optimistic，随后真实 `settings/conflict` 回执被 `reject` 的 generation 检查当过期丢弃。首写与 conflict 重试均受影响。
- **修复**：`src/settings-controller.ts` 新增 `pendingCliRestoreEvidence`：仅当同一活控制器/连接代次（旧连接 dispose 后拒绝）、`activeIntent` 是该 CLI 恢复意图（`field==='cli'`、target null、`attempted===true`、`generation.cli===active.generation`、`pending.cli`、`optimistic.cli===null`）且回读 `cliRestoreKind(snapshot)==='base-value'` 时，`acceptExternal` 只更新可见 snapshot，跳过该字段的旧错误清理/意图取消，保留 pending/generation/optimistic 与草稿，由 ACK/conflict 重试/最终 describe 回读结算。真继承仍走原收敛路径；撤权/readonly 提前 `cancelForReadonly`；外部第三值/新 CLI 意图/连接重建不被吞掉。
- **防止旧意图清新意图错误/草稿**：`acceptExternal` 的 active-target-match 分支只在 CLI 代次仍匹配时清错/改草稿基线；`settle` 先校验 generation 再清 error/optimistic/pending/draft，且 restore target null 不再清空新草稿；`reject` 与 `settle` 一致，仅 `intent.target !== null` 且草稿匹配目标时清除草稿，不再把 target null 与空字符串等同；conflict 重试成功/最终回读仅在 generation 匹配时 settle。`validateModelsAsync` B7 行为不变。
- **红/绿**：按交接包在 f1f9563 先记录红：`repro b5` event=true 的 conflict 两种 retry 均缺提示，`repro b5-real` observeUpdates=true 两例 `errors:{}`，`check.py b5 b5-real` exit 1。修复构建后同命令 exit 0，event=true 首写/重试均 `errors.cli.code='conflict'`、显式 base-value、unset 次数 1/2、无重复写；lost/unknown 仍值级结算、真继承仍 inherited。controller 探针扩至 **78 PASS / 0 FAIL**（新增首写/重试×事件/ACK 顺序、合法值级成功、真继承、lost/unknown、草稿保留、新意图、连接重建、撤权、第三值）；React 探针 **313 PASS / 0 FAIL**（事件先后四组 conflict、pending 期间 base-value 展示、合法值级/真继承/lost 成功、新草稿保留、unset 次数/错误/pending 清理/无重复写）；真实 rc.4 inherit 探针 **15 PASS / 0 FAIL**（临时 profile，observeUpdates×retry 四组，核对 unset 次数、最终显式 base-value、错误、pending 清理与事件 admitted pending=true）。
- 文档同步 DETAIL/MAINTAINER-GUIDE/CHANGELOG；`npm run typecheck`、`npm run build` 通过；提交后复跑 `npm run verify -- --offline` 为 **OFFLINE PASS**（0 FAIL，7 项 host/cli/live 层 NOT_RUN）。
- **Astra 复核补充（空草稿丢失）**：独立复核指出 `reject()` 仍把恢复目标 null 与空字符串等同，等待恢复回执时新输入空草稿 `''` 首写/重试冲突后被删除。已将 `reject()` 与 `settle()` 统一为仅 `intent.target !== null` 且草稿匹配 `String(intent.target)` 时清除；controller 探针新增首写与重试空草稿冲突断言（均保留 `cliDraft=''`、冲突提示、pending 清理、unset 次数 1/2，**78 PASS / 0 FAIL**）；React 探针新增 ACK 前输入空草稿、冲突后 input 仍为 `''`（不回退 `/base`）、conflict 提示、base-value、pending 清理与无重复写断言（**313 PASS / 0 FAIL**）；真实 rc.4 inherit **15 PASS / 0 FAIL**、`check.py b5 b5-real` PASS、`npm run verify -- --offline` OFFLINE PASS。

### PR #23 第三轮复核修复（S3 写入证据一致性）

- **S3**：`cutover-evidence.mjs` 对 mutate 写入补字段类型校验（`ok`/`failed`/`configChanged` 布尔、`status` 有限数字、`error` 字符串/null）与显式失败/矛盾优先：`outcome:'ok'` 同时带 `ok:false`、`failed:true`、非 2xx `status`、非空 `error` 记 `write-failure-contradicts-success`，不计成功编辑且新写 containment 非 PASS；`outcome:'rejected'` 同时 `ok:true` 记 `write-success-claim-contradicts-rejection`。成功新编辑按时间顺序相对上一笔实际 model 历史核对真实变化，`configChanged` 声明与实际不一致记 `new-edit-config-changed-claim-contradicts-operation`，无实际变化记 `new-edit-without-config-change`；无效/矛盾编辑不进入 `newOk`、记入 `invalidNewWrites` 并使 `newZeroOk` 失败，保留 ops/requestModels/responseModels/confirmed、同 context 完整 lifecycle 归因、mount 时序、最终配置跟随及 `unexpectedWriteAttempts`/`MIXED_VERSION_RISK` 风险优先级与显式用户 rejected 不误列。旧拒绝清退证据仅接受明确策略拒绝（`outcome:'rejected'`、`configChanged:false`、回执、字段合法、非 `failed:true`/408/429/5xx/临时不可用错误、`status` 缺省/2xx/非 408/429 的 4xx），503/临时故障不算策略拒绝并记 `old-write-temporary-unavailable-not-policy-rejection`（无其他明确策略拒绝时仍 `UNKNOWN/BLOCKED`）；旧格式 `outcome:'rejected'`+回执+`configChanged:false` 正控、`status:200,ok:false` 兼容正控、旧 `outcome:'ok'` 无失败字段仍记旧写成功风险。`probe/scripts/v024-cutover-evidence-check.mjs` 由 71 增至 **97 PASS / 0 FAIL**（新增 26 项覆盖三类原反例、408/429/500/503、failed:true、403 policy 正控、200 ok:false 兼容、no-op/逐笔历史、字段类型、显式用户 rejected 403、旧 ok 矛盾、未授权新写风险、旧拒绝 context 归因）。`repro/s3.mjs` clean 仍 PASS、三个原反例全部 UNKNOWN/BLOCKED 且有 reasons；`npm run typecheck`、`git diff --check` 与 `npm run verify -- --offline` 通过。仅离线合成夹具，无真实 cutover/模型调用。
- **S3 文本瞬态加固**：独立交叉复核发现旧拒绝以 HTTP200 + 错误文本 `rate limited`/`busy`/`ECONNRESET`/`retry later`/`503` 仍被误当策略拒绝；`transientWrite` 扩展同类限流/连接/重试/数值状态文本，5 个 HTTP200 负控均 `UNKNOWN/BLOCKED` 且含 `old-write-temporary-unavailable-not-policy-rejection`；cutover 探针 **102 PASS**。

- **S3 明确策略拒绝证据**：独立最终复核发现 409 settings/conflict、400 invalid request、404 not found、200+ok:false+error 等非瞬态拒绝仍被当作清退证据；`clearPolicyRejection` 现仅接受明确 403/`policyRejected:true`，或完全无 status/error/failed 的旧格式拒绝及无 error 的旧 HTTP200+ok:false；其他 4xx/2xx+error 均 `old-write-rejection-not-clear-policy-proof` UNKNOWN/BLOCKED。新增上述四负控与 policyRejected 正控；cutover probe **107 PASS**。
- **S3 policyRejected 字段一致性**：独立最终复核发现 `policyRejected:false`（无论是否403）、非布尔字符串、`true` 配409/200+error 仍可放行；现先校验类型/肯定值/矛盾再进入旧格式兼容：仅 `policyRejected:true` 且无failed/error/ok:true、status缺省/2xx/403 有效；false/非布尔/矛盾均 UNKNOWN/BLOCKED。新增5负控与403+true正控；cutover probe **113 PASS**。

### PR #23 第三轮 S2 物理入口与安装归属

- 第三轮独立复核 S2 P1：真实 rc.4 模板 A 选中的 `cli.js` 为指向 B 安装的符号链接时，未指定安装根或显式 `--install-dir B` 均返回 `accepted` 并实际执行 `exe A`/`cli B`；`scripts/check-versions.mjs --host` 与 `--candidate-host` 同样进入执行（exit 1 仅因最小夹具不完整）。根因为 `expandProvableEntry` 提前返回 canonical 入口、`deriveFromEntry` 由入口反推 B 根、`readVersion` 早于包来源检查。
- `scripts/lib/dsh-runtime-source.mjs`：模板分支先从实际启动器的 `realBin` 独立确定 canonical `Resources`，以 `ownedTemplateEntry` 对选中 entry/安装根做组件边界（`withinPath`，非字符串前缀）物理归属校验：ASAR 归档 realpath 必须属于 `Resources` 且包内 `dsh/.../cli.js` 存在；unpacked/separate 根与入口 realpath 必须逐级位于同一 `Resources`/对应安装根；`-f` 仍按 shell 语义取首个可见候选，归属失败直接 `mixed-source` 不跳后；保留合法外部 launcher 链接、同安装入口/根/ASAR 归档同源链接及 ASAR/unpacked/separate 正控。`wrapperEntry` 返回 `{entry, installRoot}`；`deriveFromEntry` 验证入口位于推导安装根并核对模板证明的根；全部 6 个 `HOST_MODULES` 的 `package.json` 真实来源及 Electron executable 归属在核对显式安装目录与调用 `readVersion`（`--version`）之前完成；显式 B 不能证明指回 B 的 A 入口；`install-only` 无合法候选时保留已见 `mixed-source`（无候选仍 `missing-launcher`）。不扩展 shell 语法规则。
- `probe/scripts/v024-dsh-source-check.mjs` 66→**83 PASS**：新增真实模板 A/B 入口 symlink 矩阵（installDir 未指定/A/B 均 `mixed-source`、`ran=[]`）、实际 `check-versions --host`（未指定/B）与 `--candidate-host`（B）零执行、同安装入口符号链接与同 `Resources` 安装根/`app.asar` 归档同源正控、外部 launcher 符号链接正控、安装根/ASAR 归档/`node_modules`/`dsh-base` 单包跨安装负控；原有 66 项、v020/check-versions 身份断言保持。`repro/s2.mjs` 后三组全部 `mixed-source`、`ran:[]`，s2 判定通过；原有 66 项全部保持。
- 验证：`node probe/scripts/v024-dsh-source-check.mjs` **83 PASS / 0 FAIL**；真实 rc.4 `check-versions --host`、`--candidate-host --expected-version 0.3.0-rc.4 --install-dir ...`、默认发现均 exit 0；`probe/scripts/v020-agent-integration-check.mjs` **26 PASS**（真实 rc.4 宿主 + 假 CLI/父 LLM，无真实模型调用）；`npm run verify -- --offline` OFFLINE PASS（34 项，7 项 host/cli/live NOT_RUN）。注：v020 需在工作树中使用实体 `node_modules` 目录，`node_modules` 仅为指向其他路径的符号链接时会在两条目录模型拒绝断言出现环境性差异（baseline 同样复现）；该 symlink 未加入版本控制。
### PR #23 第三轮复核修正（B7/B5/S7）

- **B7**：`client.js` 的 `validateModelsAsync` 增加统一请求归属检查（`alive` + `connectionGen` + `proofEpoch/liveEvidenceEpoch` + 捕获的 routes/CLI/token 上下文），并把 `liveContextIdentityMatches`（当前上下文/来源身份）与 `liveContextMatches`（再要求 proof 未过期，仅用于写资格）分开。当前同源请求返回 failed DTO 或抛错统一 `invalidate()+applyLiveView(undefined)` 清 live 行，跨写证明 TTL 同样清行；被更新刷新/proof epoch、连接或来源取代的旧请求 failed/throw 只丢弃，不再清空新 d/e 行；撤权/来源切换仍清；成功同证据回包跨 TTL 仍零写只读。`v023-ui-react-check` 新增 7 项断言（跨 TTL failed/throw 清行、newer d/e 不受旧 failed/throw 影响、跨 TTL 同证据零写）与现有 failed/throw/source/revocation 用例共同构成六组全零写验证。
- **B5**：`src/settings-controller.ts` 提取首次写与 conflict 重试回读共用的 `explicitCliConflict` 判定：Host 明确 `settings/conflict` 且回读 `cliRestoreKind === 'base-value'`（仍有显式覆盖）时报告 `conflict`，不再按 `writeChangedState` 静默结算；丢失/未知 ACK 回读 CLI 字段从不同值变为目标 base 仍按 `base-value` 结算；仅 revision/无关变化不结算。`v023-settings-controller-check` 原“conflict 静默结算”断言改为报 conflict，保留 throw/unknown 值级结算并新增 conflict-retry 的 conflict 与 lost-ack 两组断言（56 PASS/0 FAIL）；`v023-ui-react-check` 新增 base-value 残余覆盖冲突提示断言；`v024-cli-path-inherit-check` 在真实 rc.4 临时 profile 增 sibling `models` + 并发外部写 base 场景，确认 Host `settings/conflict`、controller 报 conflict 且保留显式 base-value（12 PASS/0 FAIL）。同步 README 中英/DETAIL/MAINTAINER-GUIDE/CHANGELOG。
- **S7**：README 中英、DETAIL、MAINTAINER-GUIDE、ARCHITECTURE 明确挂载/每次新连接一次初读、同上下文成功确认/无关更新不重读、外部 `[]` 缺完整证据或未知 id 补读、手动开关写前同步+异步复核；`v023-ui-react-check` 固化 mount→connection/reset→无关外部更新→外部未知选择的 reads `1→2→2→3` 且全程零写断言。
- 验证：`v023-ui-react-check` **295 PASS / 0 FAIL**、`v023-settings-controller-check` **56 PASS / 0 FAIL**、`v024-cli-path-inherit-check` **12 PASS / 0 FAIL**、`npm run typecheck` 通过、`check-client-runtime`/embedded runtime 通过；提交前 `npm run verify -- --offline` 仅 `check-lib-current` 因未提交新 `lib/` 预期失败，其余离线项全 PASS；提交后复跑 `npm run verify -- --offline` 为 **OFFLINE PASS**（0 FAIL，7 项 host/cli/live 层 NOT_RUN）。

### PR #23 第二轮最终 S2 统一变量约束

- `dsh-runtime-source.mjs` 对 `resources`/`entry`/`executable` 三个关键变量统一白名单：仅精确模板赋值与纯 `$var`/`${var}` 展开（合法分隔符）允许；`read` heredoc、`printf -v`、eval/引号拼接、函数、参数运算符、二次覆盖与裸变量出现一律 `unprovable-entry` 零执行。direct 模板不得出现 executable 变量。真实 rc.4 物理根/prelude/双平台分支/显式 entry 模板保持通过。
- `v024-dsh-source-check.mjs` 新增 read entry、read executable、printf -v entry、parameter executable 负控且 B 零执行；最终 **66 PASS / 0 FAIL**。

### PR #23 第二轮复核修复（S3/S5）

- **S3**：`cutover-evidence.mjs` 先排除 lifecycle 显式失败/矛盾（`ok:false`、`failed:true`、非空 `error`、非 2xx `status`、非成功 `outcome`、非法 `ok`/`responseReceived` 类型，以及与成功声明/回执并存的矛盾），再按 kind 校验成功证据/回执（read/reconnect 必须 `responseReceived:true`；mount/restart 为 `ok:true` 或 receipt）；按 context 收集有效事件并校验单一新上下文内 `mount <= read <= reconnect <= restart`，跨上下文或乱序不参与 PASS；成功 new 编辑须归因于完整有效 lifecycle 的同 context，且时间不早于该 context 的 `mount`（仅声明 `mount:'ok'` 不算观测证据）。失败/乱序归因进入 `UNKNOWN` 且 `independentContainment` 非 PASS、门禁 `BLOCKED`；`unexpectedWriteAttempts`/`MIXED_VERSION_RISK` 风险优先与显式用户 rejected 不误列保持不变。`v024-cutover-evidence-check.mjs` 增独立单项失败、四项失败、ok/status/outcome 矛盾、缺回执/非法回执、显式 ok:false、error、编辑早于 mount（隔离与 review 原始）、生命周期乱序、跨 context 拼接、无 lifecycle 的另一个 context 编辑等负控与正常正控：旧实现 14 FAIL；修复后 **71 PASS**。
- **S5**：`protocol-adoption.mjs` 在共享 `artifactTreeProblems()` 中对 `app-server-ts` 全部 `.ts` 文件逐文件使用 `ts.transpileModule(..., reportDiagnostics:true)` 仅取 Error 语法诊断（不创建 Program、不做语义/类型检查、不解析 import/lib），错误格式 `probe/app-server-ts/<relative>:<line>:<col> TS<code> <message>`；审计的 artifact 问题进入 `staticFailures` → `STATIC RESULT: FAIL`/rc1/阶段 FAIL，`prepareStagedAdoption` 在创建 staging 前拒绝且不返回 `STAGED`。`v024-consumed-surface-diff-check.mjs` 增假生成器 `truncated-ts`/`broken-extra-ts`/`legal-extra-ts` 臂（旧实现 2 FAIL；修复后 **34 PASS**）；`v024-protocol-adoption-check.mjs` 增截断关键入口、损坏非入口额外 TS、仅语义错误额外 TS（不误报语法、仍可 STAGED，证明不做完整 typecheck）及合法额外 TS 正控（旧实现 2 FAIL；修复后 **31 PASS**）。截断 `ClientRequest.ts` 审计输出 `probe/app-server-ts/ClientRequest.ts:1:28 TS1110 Type expected.`，暂存拒绝同位置且无 staging 目录泄漏。
- 验证：`v024-cutover-evidence-check` 71 PASS、`v024-consumed-surface-diff-check` 34 PASS、`v024-protocol-adoption-check` 31 PASS；`v024-upgrade-result-check` 16 PASS、`v024-handshake-validation-check` 21 PASS、`v024-runtime-guard-check` 30 PASS、`check-probe-index` 通过、`npm run typecheck` 通过、`git diff --check` 通过；提交后 `npm run verify -- --offline` 为 OFFLINE PASS（34 PASS / 0 FAIL / 7 NOT_RUN，仅缺 host/cli/live 层）。仅离线合成夹具，无真实 cutover/协议采用/模型调用。
### PR #23 第三轮复核修复（S5 纯语法诊断）

- **S5**：`protocol-adoption.mjs` 的共享 `artifactTreeProblems()` 将 `ts.transpileModule` 输出生成路径改为 `ts.createSourceFile(file.absolute, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)` 的 `parseDiagnostics` 纯语法诊断（仅取 Error，不生成输出、不构建 Program、不做语义/类型检查，保留 `probe/app-server-ts/<relative>:<line>:<col> TS<code> <message>` 格式并检查 `parseDiagnostics` 存在性）。合法 `.ts`/`.d.ts` 声明、普通 TS 与仅语义错误不再误拒；截断/损坏 `.ts`、`.d.ts` 仍在创建 staging 前拒绝且无目录泄漏。`v024-protocol-adoption-check.mjs` 增合法 `Extra.d.ts`、普通 TS、损坏 `.d.ts` 三臂：**31 → 34 PASS**；`v024-consumed-surface-diff-check.mjs` 的假生成器审计增 `legal-extra-dts`/`normal-extra-ts`/`semantic-extra-ts`/`broken-extra-dts` 四臂：**34 → 38 PASS**（合法 `.d.ts` 审计由 rc1 FAIL 变 rc0 PASS，损坏 `.d.ts` 仍 rc1 FAIL 并报 `ExtraBroken.d.ts:1:24 TS1110`）。`repro/s5.mjs` 的 `Extra.d.ts` 由 Debug Failure 变为 STAGED，截断 `ClientRequest.ts` 仍 `1:28 TS1110`；`npm run typecheck`、`git diff --check`、`npm run verify -- --offline` 通过。仅离线合成夹具，无真实协议采用/模型调用。

### 第二轮独立复核修正（B5/B6/B7/S7）

- **B5**：`targetMatches(..., null, writeAttempted)` 写前只对 `inherited` 幂等跳过；显式同 base 仍发 `unset`。实机 rc.4 唯一显式同 base 恢复后 `cliOrigin:'unset'`/`inherited`（此前提前 return 留 explicit）；sibling `models` 覆盖下写后仍按 `base-value` 结算并提示；`Intent.attempted` 使写前外部改到同 base 被 `external-edit` 拒绝，自身写后事件/ACK 正常结算；再次点击显式 base-value 重发 `unset` 并仍值级结算（仅 inherited 零写）。更新 `v023-settings-controller-check`（新增唯一同值/并发外改/重复点击）与 `v023-ui-react-check`（sibling/唯一同值）旧断言，扩展 `v024-cli-path-inherit-check` 真机断言 unset 调用次数与状态。
- **B7**：`CatalogViewGate.expireProof()` 仅清 proof 不推进 `connectionGen`，`expireLiveProof()` 改调它；跨 TTL 在途刷新可完成，成功替换 live 行并重新核验编辑条件，撤权/失败 `invalidate+applyLiveView(undefined)` 统一清库存。`validateModelsAsync` 的 `failed` DTO 与抛错统一清行零写；上下文切换仍 `invalidate` 丢弃旧来源迟到回包。扩展 catalog-client、UI 探针（跨 TTL 成功/撤权/失败 DTO/throw/交叉来源）与负控。
- **B6**：`runtimeText` 改 `route?.mode ?? (id === 'codex-cli-agent' ? 'agent' : 'chat')`，仅省略 mode 补默认；显式 chat 热改实际仍 agent 注册时显示待重载 + 实际 Agent / agent，Host 拒绝后显示未注册 reserved-agent-mode；省略/显式 agent/显式 chat/拒绝四组 UI 探针通过。
- **S7**：README 中英/DETAIL/MAINTAINER/ARCHITECTURE 明确后台同上下文更新不额外写/不额外后台重读，单独说明用户“获取可用模型”只显式重读 Remote 不写配置，手动模型开关提交前仍同步+异步 proof 复读并按需一次写；共享 `AgentAnswerCollector` 写明幂等重放、前缀补齐（更长补齐/更短不截断）、低优先级不覆盖 final、已记录非空 completed 被空 completed 覆盖或非前缀不兼容文本记 `MALFORMED_RESPONSE`、full 终态合并（非 Agent 专用/非忽略重复迟到），同步 FIX-LOG/CHANGELOG。

### PR #23 复核集成收口（独立复核残余修正）

- 第三轮 S2/S1 收口（Astra 批准 B2）：`dsh-runtime-source.mjs` 按规范模板分段解析实机 rc.4 Desktop launcher：支持规范符号链接解析前导（无非规范行/重定向）、物理 `resources` 命令替换（`pwd -P` 根归属）、`case "$(uname -s)"` 的 Linux/default 双分支 executable（两分支词法归属宿主相对路径，仅当前平台分支校验存在与 canonical realpath，显式 `"$entry"` 直传）；保留双引号简化模板兼容及单引号/`export`/`readonly` resources、launcher 重定向、executable/default/Linux 分支指向 B、额外赋值、缺 entry、缺显式 `$entry`、注释伪装等负控（B 零执行）；`v024-dsh-source-check.mjs` 36→51 PASS。`.gitattributes` 顶部新增 `* text=auto eol=lf` 与 `*.tgz -text`（替换旧 README 例外注释，旧 FIX-LOG 24A 记录仅作历史），使 `core.autocrlf=true/eol=crlf` 干净检出仍为全 LF；`v024-candidate-evidence-check.mjs` 新增 LF/CRLF 双检出实际 `candidate:check` 同 tgz 回归、CRLF 隐藏位、真实篡改、CRLF-only 改写与打包后跟踪文件字节篡改负控。未放宽 `scripts/candidate-evidence.mjs` 校验逻辑。
- S2 `resources` 变量残余封堵：`dsh-runtime-source.mjs` 现对 activeText 中所有 `resources` 词出现点做白名单校验，仅精确已识别赋值行及纯 `$resources`/`${resources}` 展开（后随合法分隔符）允许；裸 `resources` 词（`read` heredoc、`printf -v`、`eval` 含引号拼接、函数、参数运算符 `:=`/`:+` 等）与已识别资源后再覆盖一律 `unprovable-entry` 零执行。新增 11 项负控；前置 7e084d0 对 colon 默认赋值、read heredoc、printf -v、eval 引号拼接及识别后覆盖实测执行 B，修复后均为 `ran:[]`；`v024-dsh-source-check.mjs` 51→62 PASS。
- S2 独立复核发现 shell 合法单引号 `resources='…/B'`，随后又发现 `export resources="…/B"` / `readonly resources="…/B"` 可绕过模板识别并指向另一同版本安装；`dsh-runtime-source.mjs` 现拒绝任何含 `resources=` 且非精确 `resources="…"` 模板的赋值（单引号、未引号、任意前缀、前置/分号多赋值等一律 unprovable-entry；合法双引号值仍校验计算根归属），保持合法 Desktop/ASAR/direct 模板不变；`v024-dsh-source-check.mjs` 增加 B 安装实际未执行的负控（单引号/未引号/export/readonly 等，34 PASS）。
- 合并各组文档时移除 `docs/DETAIL.md` 重复的 06c 条目；保留 B8/B9/B1–B7/B10/B11、S1–S8 的独立记录与验证结果。
- 二次独立复核残余：S2 Electron 模板现区分直接 `exec "$entry"` 与 `ELECTRON_RUN_AS_NODE=1 exec "$executable" … "$entry"`；后者必须唯一可证 executable 赋值为宿主应用二进制且 canonical 无旁路链接，并实际传入已核验 entry；redirected executable→B 在零执行前 unprovable-entry（source 36 PASS）。B9 预算守卫 `guardTurnRequests` 仅在同步实际派发调用期间去重，不再跨 `await rawRequest` 保持计数；新增挂起普通请求下独立 request/requestDetached 均预算拒绝的并发负控（live-model-selection 27 PASS），9a/9b/i7 隔离入口回归通过。

### B8（实施记录）— 终态完整答复合并与冲突安全失败

- Astra 批准实施 B8。根因：`turn/completed` 忽略 `turn.items/itemsView`；`AgentAnswerCollector.noteCompleted` first-wins 丢弃同 itemId 后续完成；Work delta-only fallback 在完整终态前泄漏 `An`/`Progress`。修复：`agent-answer` 统一 `mergeCompleted`，新增 `noteTerminal(items, view)`（`full` 合并完整 `agentMessage` 快照；schema `summary`/非完整和 `notLoaded`/缺失不作权威）、phase rank（unknown→known 修正，commentary/partial 不覆盖 final）、相同重放幂等、前缀补齐（更长补齐/更短不截断）、已记录非空 completed 被空 completed 覆盖/非前缀不兼容文本冲突置 `conflictReason`，`full` 快照后禁用 Work lone delta-only legacy；`adapter` completed 终态读取 items/itemsView，冲突转 `MALFORMED_RESPONSE`，在交付正文/`finish`/绑定提交前失败，错误不写正文/绑定、agent activity 记 failed；保留 Work/Agent 正常增量与终态交付顺序。
- 红绿证据：HEAD 旧 `lib/` 跑扩展用例，v024 既有 duplicate-conflict 断言 FAIL、`noteTerminal` 缺失；v020 扩展契约 23 FAIL（失败项含 full-only/prefix/prog/draft/partial/conflict、unknown→commentary、full delta fallback 等），真实 store 用例旧实现未产生全终帧绑定。实现并 `npm run build` 同步 `lib/` 后：`v020-agent-answer-check` **75 PASS**（含 full/partial/notLoaded、重复/乱序/phase 修正/冲突、真实 `BindingStore` 落盘摘要与冷续聊、冲突后磁盘字节/绑定不变）、`v024-work-answer-collector-check` **30 PASS**、`v024-chat-retry-check` 14 PASS、`v024-adapter-lastframe-check` 5 PASS、`npm run typecheck` 通过、`node scripts/check-probe-index.mjs` 通过、`git diff --check` 通过。外部 overlay 重放 `answer-full` 14/14 与 `answer-dupes` 10/10 全部符合目标（full/prefix/prog/draft/partial/conflict 均 `Answer.`；unknownToCommentary/knownToNull 为 `EMPTY_RESPONSE` 且无绑定）。未运行真实模型。
- 第二轮 B8 复核补齐（Astra 批准按 A）：旧 `mergeCompleted` 在已有显式 `final_answer` 时，缺省 phase 的 completed/terminal 更新仍回退到旧 `startedPhase`（partial/commentary），随后按低 rank 提前 return，跳过文本核对，导致截断 `An` 与冲突 `Different` 均成功提交。现先取 `existing`，`effectivePhase = explicitPhase ?? existing?.phase ?? startedPhase`；显式低优先级仍不覆盖 final，首次 completed 仍为 `explicit ?? started`，缺省更新沿用已记录 completed phase 并进入前缀/冲突比较。扩展 `v024-work-answer-collector-check` 到 **45 项**、`v020-agent-answer-check` 到 **97 项**（含 Work/Agent 两路、started partial/commentary、completed/terminal 缺省路径、非空→空、正控、旧 started 高 rank 不误升 explicit commentary/partial，以及真实 `BindingStore` 正确摘要/冲突不推进磁盘）。旧 `lib/` 红灯：v024 **12 FAIL**、v020 **16 FAIL**（含真实 store 摘要与冲突提交）；`npm run build` 后两探针 **45 PASS / 97 PASS**，`npm run typecheck` 通过。
### 复核 B6（05b/05d）— 保留 Agent 动态 mode 冲突拒绝

- 前置失败：rc.4 真实 Loader/临时 profile 中，静态 `routes['codex-cli-agent'].mode='chat'` 与字段 `mode: !!js "'chat'"` 会拒绝注册；但同一解析值由整行 `!!js`、整张 `routes` 的 `!!js` 或根配置 `!!js` 返回时，三者均实际注册 `codex-cli-agent`（解析出的 mode 仍为 chat、无自动写回）。根因是求值后 schema 的 `.default('chat')` 物化默认值，而守卫只检查 raw AST 中保留 id 行的自有 `mode` 键，表达式在整行/整表/根时该键不存在，随后注册循环按保留 id 强制 `agent`。
- 修法：`Config.routes.mode` 去掉 `.default('chat')`，schema 保留“省略为 undefined / 显式保留 chat|agent”；apply 守卫改为基于已求值对象 `route.mode !== undefined && route.mode !== 'agent'` 拒绝，并删除仅为旧守卫存在的 raw AST 定位代码。不重新执行表达式、不改写 raw 配置；省略 mode 的保留 Agent 仍注册为 Agent，其他路由仍 `route.mode ?? 'chat'`。
- 回归：`v020-agent-route-check.mjs` 旧物化默认断言更新为 schema 保留 undefined，缺省/显式/动态字段断言全部通过；新增 `v024-route-reserved-agent-mode-check.mjs`（真实 rc.4 + Typert owner Remote + 合成 profile/假 CLI）覆盖静态、字段、整行、`routes` 表、根配置 × 省略/chat/agent 共 15 组，检查实际 adapter/listProviders、settings 页面快照与 `routeState` 一致、raw 表达式字节保留、零迁移写回，30 PASS。评审原 `extra-dynamic-mode` 五组风险臂（plain/mode/row/table/root）修复后全部 `registered=[]`、`actual=[]`；route-default-override、route-dynamic-root、route-raw-layer、route-rename-live、raw-route-plan、raw-route-runner、catalog-remote-wiring、fixed-a-dispatch、ui-react、settings-controller 等相关离线探针保持 ALL PASS；`npm run build`、`npm run typecheck`、`git diff --check` 通过。未运行真实模型/浏览器/完整 verify。
### 目录/选型复核修复（B2/B3/B11；B12 仅文档校正）

- **B2/B11（07a/02）**：`adapter.resolveModel` 保留入口 Agent fast reject（禁用零等待/零 `ensureServer`）；等待返回后先尊重 abort，再复核 `assertModelEnabled`。Agent 的 `stale` 非空缓存或 `refreshing` 在途刷新在同一 `catalogWaitMs` 总预算内 `ensureServer` + `catalog.refresh(remaining,{signal})`（加入同源在途任务，不重复 RPC）；仍非 fresh complete 返回 `SERVER`，受限/取消不确认，partial 不绕过 B3 重试。Work 的宽松 fallback 与 stream 派发窗口未扩大/未改动。
- **B3（06b/06a 来源回归）**：`ModelCatalog` 将 `loadedAt` 限定为完整成功，新增 `attemptedAt`/退避计数与 `nextRetryAt`；partial 保留 `status:'partial'` 展示行但 `complete:false/fresh:false`，不延长完整 TTL、不授权范围转换；后台 `refreshIfStale` 按 15→30→60s 封顶退避重试，完整成功清零，来源/代际变化、`invalidate()`/`historyOnly()` 清除，显式 `refresh()` 不受退避限制，取消的等待不发布旧/partial 结果。既有 20 页恰好完成、21 页截断不请求、空中间页、坏行/冲突/legacy partial 断言保留。
- **回归与红灯负控**：扩展 `v024-catalog-pagination-check.mjs`（partial fresh 修正、15/30/60s 退避、恢复/清零、显式绕过、来源 epoch 变化、invalidate、过期隐藏、范围证明拒绝）、`v024-catalog-source-check.mjs`（B2 fast reject/等待中范围变化/abort 优先、B11 stale 刷新、refreshing 加入、hung budget timeout、取消 abort、partial 仍 SERVER）、`v024-catalog-consumer-check.mjs`（partial 重试等待者取消不终止后台重试，恢复后发布）。新断言先在旧 `14ad4cb` lib 上运行确认失败（B2 pending 返回 b；B3 partial fresh true/重试不按退避；B11 stale 立即 SERVER、refreshing 立即 SERVER、取消返回 SERVER），构建后全绿。同步既有 catalog/settings 探针通过；`npm run typecheck`、`npm run build` 更新跟踪 `lib/`。
- **B12（08b 文档）**：不改派发行为，仅把 `docs/DETAIL.md` 与 `docs/ARCHITECTURE.md` 的绝对表述改为真实入参：目录已知型号 text-only 时宿主把图片换为省略标记、文件换为句柄文本（可解析路径/否则不可读说明），纯附件占位后可能发送而非必然拒绝；未知/手工 Work 型号缺模态声明导致混合丢图、纯图 `INVALID_REQUEST`；统一声明与纯附件产品接受继续待确认。
### PR #23 复核修复（设置/UI 组 B1/B4/B5/B7/S7）

- **B1（P1）**：`SettingsController.setModelEnabled(id, enabled)` 按用户所见目标幂等；`toggleModel` 保留兼容。V023Section 在 `state.pending.models` 期间锁定模型开关，按钮点击以同次渲染的 `checked` 反推目标。复现：首笔 mutate 挂起 + 延迟 describe 双击 ON b 只写一笔 `set models ['a']`，最终不出现 `[]`；目录新增 c 保持 OFF；等待 ACK 后看到 OFF 再开启最后缺失项仍只写合法 `[]` 一次。负控：目录 `{a,b,c}` 从 `[a]` 启用 b 写显式 `[a,b]`；失败/外部事件可解锁。
- **B4（P2）**：`syncCatalogContext` 将 CLI/route/token 变化的 live gate 撤销移到 refresh/recovery early-return 之前；`revokeLiveGateForContext` 清 `liveReadSeq/liveEvidenceEpoch/liveReadPending/定时器/invalidate gate`；`dropLiveInventory` 清显示/证明/库存；`refreshLiveCatalog` 单飞按 `{gateGen,contextKey,token}` 合并并复核当前上下文；`applyLiveView` 记录 `liveContextKey/liveToken` 与 `confirmedContextKey/Token/SelectionKey`；`getCatalogInfo`/`validateModels`/`validateModelsAsync` 要求当前快照上下文匹配。复跑 CLI/route/token 三臂：旧读迟到被丢弃、新读完成前开关禁用且无旧行、新读后可写一笔；无关 Profile 外部变更零额外读，普通同上下文切换不额外读。
- **B5（P2）**：新增 `cliRestoreKind(snapshot)`（`inherited`/`base-value`/`explicit`/`unknown`），`targetMatches(...,null)` 接受真继承及 rc.4 同 namespace sibling override 产生的显式 base/显式 null 值级恢复，仍用 `admit`/base-line/conflict 检查拦不同显式值与并发变化；UI CLI 状态区 `data-dsh-cx-cli-status` 分开显示继承/值级恢复文案；同步 README 中英/DETAIL/MAINTAINER。实机 rc.4 host 探针验证 sibling `models` 覆盖下恢复无 `unexpected-response`、保留 sibling；再次点击在对齐本轮“仅 inherited 零写”之前的行为见下；controller/UI 负控覆盖 null base、不同显式值仍报错、base 改变后旧显式值不再算 base-value。
- **B7（P3）**：`CatalogViewGate` 导出 `DEFAULT_CATALOG_TTL_MS=5000` 与 `lifetimeMs`，UI 定时器与 gate 共用寿命；live 展示库存与写证明分离：TTL 到期仅 `expireLiveProof()` 清 proof/禁写/显示中性 `catalogStale`，保留最近成功行与路由运行态只读展示；`refreshLiveCatalog` 真实抛错/畸形/权限撤销/失败快照仍 `applyLiveView(undefined)` 清空 live 行并显示 `catalogFailed`。UI 探针覆盖 models=[] 静置 >5s 行保留/零写/非失败文案、刷新恢复与真实撤权清空；catalog-client 覆盖 TTL 边界与寿命导出。
- **S7（P2 文档）**：README 中英、DETAIL、MAINTAINER-GUIDE、ARCHITECTURE 统一显示/获取/模型开关/CLI 恢复条件表，删除“无 Web Locks/存储不可用即模型只读零写”“模型 optimistic 更新”“Production 8S UI stays read-only/Step 8R 未集成”等过期句；旧 no-lock UI 测试标题/断言改为说明其只读原因是缺 `readCatalog` fallback，并证实 noLocks+storage 抛错时 live owner Remote 仍可完成一次验证写入。保留混版风险未关闭、受控换版 OPEN/BLOCKED 与旧 marker 显式恢复边界。
- **验证**：`npm run build`（含 typecheck、嵌入 runtime 与版本同步）；`v023-settings-controller-check`、`v023-settings-client-bridge-check`、`v024-settings-catalog-client-check`、`v023-ui-react-check`、`v024-cli-path-inherit-check` 全部 PASS（未调用真实模型；真实宿主探针只用临时 synthetic profile 与假 CLI）。
- **PR #23 工程/升级门禁修复（S1–S6、S8）**：`candidate-evidence` 拒绝 skip-worktree/assume-unchanged 等隐藏索引位，前检/收尾对照工作树跟踪文件与 HEAD blob 并校验 tgz 内跟踪文件（正常通过、隐藏修改/未跟踪均拒绝）；`dsh-runtime-source` 解析受支持模板的真实 entry 赋值/回退顺序/条件，A→B 同版本混源拒绝为 `unprovable-entry`，A→A/顺序反转/单一合法入口保持通过；`check-versions` 互斥层参数与 strict-runtime 非 host 组合 rc2 并列出冲突，不再静默 offline；`upgrade-result` 增加逐阶段 evidence 非空/绑定/状态-exitCode-error 一致性与 `invalidStages`，`protocol-adoption` 纳入资格原因且不改写过期审批，audit/b0 写真实 evidence；审计与 adoption 校验两树非空/扩展名/关键入口可读解析并拒绝空树或缺入口；`consumed-surface-diff` 按消费方法与通知筛选已知根及传递引用，未用方法变化记 `unusedChanges` 保持 PASS，已用删除仍 FAIL、未知反向仍 REVIEW；同步新增/更新 `v024-candidate-evidence`/`dsh-source`/`runtime-guard`/`cutover-evidence`/`upgrade-result`/`protocol-adoption`/`consumed-surface-diff` 探针并更新 CODEX-UPGRADE/CUTOVER-RUNBOOK/CHANGELOG。仅离线假夹具，无真实模型/CLI 调用。
### B9 — 晚到 `turn/start` ACK 生命周期（待复核）

- `src/appserver.ts`: `requestDetached` 现在返回幂等 `abandon()`（取消终止 waiter、abort 内部 controller 移除 SDK pending）并暴露 `lateTurnBoundMs`；`request()` 的有界语义不变，`ABANDONABLE_READS` 不变。
- `src/adapter.ts`: `startTurn` 通过 detached 句柄解耦 10 s 调用者 deadline 与真实响应生命周期（保留旧 fake-server fallback）；普通超时、取消、辅助共用按实例/threadId/后续 turnId 的迟到观察，覆盖 terminal-before-ACK、匹配 terminal、server_error 释放、malformed 保守到 hard、transport/进程退出释放、一次 interrupt 与有界 abandon；普通路径保留 isolate/`retainLateCleanup`/90 s 硬上限，取消/辅助不 isolate、不占硬杀 token；无重放/错误提交。
- `probe/scripts/lib/live-model-selection.mjs`、`probe/scripts/i7-idle-resume-check.mjs`: 预派发预算/次序守卫同时覆盖 `request` 与 `requestDetached`，同一派发嵌套不重复扣预算；9a/9b/i7 fake-CLI 回归通过，9a 预算 2 的第 3 次实际 `turn/start` 为 0（trace 保持 2），i7 `turns/list` 失败仍只派发 1 次。
- 更新 `v024-appserver-retire-check`、`v024-isolation-drain-check`、`v024-cancellation-check`、`v024-live-model-selection-check`、`v024-9a-filing-entry-check`；新增 `v024-turn-late-ack-matrix-check.mjs`（真实 `CodexAppServer`+fake CLI，11s control / 62s main / cancel 1s+62s / 永久无 ACK / terminal-before-ACK / 进程退出，生产默认 10s/90s 计时，6 checks PASS，健康 B 101s 正常 stop）。

### Step 28（已验收 ACCEPTED：28A/28B/28C/28D）— U1a/U1b/U2a/U2b

- **28B（U1a）**：28B-1 ACCEPTED（consumed surface validator 11 PASS/legacy88）；28B-2 ACCEPTED（diff21 PASS + 真实 fake-generator audit base/description/review正控、forward/reverse/initialization/dup/v2 req/full req/client rename等FAIL、unknownbranch REVIEW；Astra独立复跑确认锚点无变化）。28C/28D待做。

- 新 scripts/lib/upgrade-result.mjs + codex-upgrade-check child JSON协议（audit/b0写出）；REVIEW/FAIL/ERROR/NOT_RUN、fixture/real/unknown、identity/review resolution promotion规则；summary三行拒绝裸PASS；v024-upgrade-result-check 9 PASS。复核修：audit/b0来源默认unknown仅显式fixture才fixture；required强制最低L0/L1/L2、full40 SHA/full64 digest、review按stage+item且必须非空证据，空required/排除L2/短身份/缺证据/跨stage同名仅批一项均不promote；--live在启动任何child前明确拒exit2；子进程返回NOT_RUN/状态退出码矛盾转ERROR2；probe10 PASS。再修：review逐阶段判断，每PASS_WITH_REVIEW阶段必须非空有效reviewItems且全部按stage+item+evidence获批，否则blocking（空当前项+其他阶段已批假绿关闭），audit待审项涵盖method branch changed+definitions changed/added/removed；upgrade:check --help/CODEX-UPGRADE快速路径/L2表/入口说明同步--live前置拒绝；probe **11 PASS**；Astra独立复跑确认逐stage review阻断/missingReviewItemStages/帮助文档/L2拒绝/索引152通过，28A ACCEPTED。28B/C/D待实施。

### Step 27（已验收 ACCEPTED）— U1c 反向RPC按方法合法化/明确不支持

- appserver DECLINE旧对象错配改 VALID_REVERSE_RESULTS（4现有效+2旧approval denied对象）；4已知unsupported+unknown统一throw固定脱敏Error→SDK -32603；warnReverse安全optional catch，不依赖logger TypeError、不含请求值。新 reverse fake/probe7 PASS（合法rc.4 10 known ServerRequest schema通过；13=10 known+unknown/constructor/__proto__每ID一次/result-error互斥；4+2响应schema Ajv通过；7 errors JSONRPCError code-32603固定消息；无sentinel泄漏warnings7；后续model/list正常/无logger路径）。build/tsc。复核修：valid Object.hasOwn防proto；10合法rc.4请求+响应schema Ajv+严格六拒绝+7errors JSONRPCError；logger/no-logger同strict judge及8突变负控→reverse8 PASS；四臂真实CodexAppServer/Adapter cross matrix（beforeAckSuccess/afterAckFailed/beforeAckSilent+A已接纳B完成/afterAckEOF）4 PASS，单终态/派发数/绑定/隔离/关闭通知符合。index重生成，retire26/lastframe5回归。时序修：silent臂A/B不同threadId，B ACK后等release直至A onIsolated后释放；断言隔离时B尚未完成随后成功提交自身binding，A无binding，finishCount明确并同judge固定消息；reverse8/reverse8/cross4/index151，Astra独立复跑确认隔离时B仍执行后正常完成提交/固定消息/终态负控全通过，Step27 ACCEPTED。

### Step 26（已验收 ACCEPTED：26A/26B）— F5a/F5b

- verify-plan仍唯一源(41调度条目/38职责)；probe-index generator+marker只读检查(134 scripts/26 default files/v020 5/v023 8=3+5)列id/layer/deps；负控7 PASS；verify硬编码#38改final id；过期Step25 live阻断文案更新；新CONTRIBUTING依赖矩阵/无账号离线路径；README中英/docs README链接；空HOME fresh checkout离线cache npm ci 138包+typecheck+build+index通过。schedule65 PASS。复核修：索引递归147脚本（含lib8/handoff3/sh2）分类fixtures；逐step状态/args/deps（g0 fake-path可运行vs live BLOCKED分开）；check独立未接verify；去旧snapshot概括；CRLF规范化+write保留；负控8 PASS；CONTRIBUTING候选标计划中。文案修：CLI版本检查vs模型授权分离，CONTRIBUTING矩阵拆行，index checker独立未接verify；重生成147索引+8 PASS。26B待做。

### Step 25（已验收 ACCEPTED）— F4b/F4c，25C→25B-1→25B-2→25B-3a→25B-3b

- **25C已 ACCEPTED**（Astra独立两批三进程并发6个全0、各89 PASS、根互异清除、哨兵不变；SIGTERM143清理）。- 9d新增退出/异常/SIGINT/SIGTERM清理本mkdtemp根（幂等），test hook仅V024_9D_PRINT_ROOT/HOLD_MS；正常89PASS；共享TMPDIR三并发 rc000/三独立root/remain0/sentinel不变各89PASS；SIGTERM一进程143/root清理/两peer各89PASS。evidence step-25c-9d-isolation.log。25B-1实现：共享live-probe-contract.mjs（显式--live/--authorized-by/--budget-turns，9a显式--model/--effort，g0拒绝model；显式DSH_CODEXCLI_PROBE_SOURCE_HOME绝对可读目录无默认；CODEX_BIN绝对可执行文件无PATH旧变量fallback；which/tools明确PreflightError；9a/g0入口接preflight，合法preflight也仍fail-closed exit2不创建root/不启动CLI）；contract probe24 PASS（fakeBin/node symlink+完全同一entryEnv执行marker正控status0/wrote true后清除，隔离最小env）；entry guard probe49 PASS（隔离复制helper、拒绝文案同步、零路由零启动+routed exact fakeCLI/app-server正控）。真实live仍NOT RUN。

### Step 24（已验收 ACCEPTED）— F2 检出/平台路径/安装说明

- 24A新增根.gitattributes LF规则（ts/js/mjs/json/yml/yaml，README例外）；24B v020-integration/v024-host-smoke改basename(dirname())，v020-agent-integration 26 PASS。README双语增安装前分支/依赖透明/原生WinLinux NOT RUN/只读YAML非grep说明；probe README增默认5个v020+3个v023(8总数=3默认+5独立)索引；fresh checkout基本正控完成：isolated repo+candidate .gitattributes，autocrlf false/true+eol crlf重检package.json/ts/mjs均LF（step-24-fresh-checkout-lf.log）；仍缺锚/嵌入/build/lib守卫/真实内容变化/README原样/中文空格/DSH_INSTALL_DIR/缺工具负控与验收。

### Step 23（已验收 ACCEPTED）— 08c 用量注释纠错与待授权取证

- 仅 mapUsage 注释与 lib 构建同步：删除“无 cacheWrite counter”过时断言，明示 schema 可选 cacheWriteInputTokens、真实 last/total/cache/reasoning多轮口径待授权样本；数值零变化。独立 messages chat/agent usage 夹具均 total120/input60/output20/cacheRead40未重复；v020-agent-answer27 PASS；采集矩阵见 step-23-progress（未请求真实模型，不把待核当缺陷）。两路 chat/agent usage 完整值断言已固化（60/20/120/cacheRead40）；Step23 ACCEPTED（独立核对 mapUsage 与基线一致、单次usage、cacheWrite语义继续待授权取证）。

### Step 22（已验收 ACCEPTED）— 10b 按会话读取屏障（默认不做索引）

- 实现 sessionTails + captureReadBarrier(seal→capture current tail)；Remote.read改等会话tail不global flush，awaitCancellable处理调用/peer signal并清理，等待后复查cancel/store identity/remoteAccess.allows(denied remote-access/denied)；readSession仍O(N)扫描深拷贝。回归 activity30/answer27；新 barrier探针8 PASS（B held A立即、A own finish wait、captured batch seal 后A step独立批、fail不悬挂、turn排序deepcopy、Remote cancel写继续）。真实Gateway+RemoteAccess撤权探针5 PASS（guest正控/跨session deny/等待中removePolicy释放后denied/owner最新/unmount reading unavailable）；内存域读扫描测量完成（N1/201/2001 k1 read avg0.0015/0.0024/0.0296ms；N=k2001全读28.06ms；boot0.7-2.1ms；非真实JSON）；按计划不建索引待端到端测量；复核修：RemoteError宿主错误+sessionId冻结；barrier探针10 PASS（真封批A1/A2负控、request mutation）；Gateway revoke探针5 PASS remoteErrorOf code/details；真实JSON history0/200(A/B liveSessions2/202) B写held时新RemoteRead先resolved0.15/0.12ms见A completed，旧globalFlush before-release=false，场景puts仅B1次；N2001实域/heap NOT RUN；内存N=k2001是2001会话各读一次总28.06ms非单次全命中。Step22 ACCEPTED（Astra复跑barrier10/revoke5，确认session冻结、读取主动封批、后继尾保护、等待撤权取消；真实JSON B阻塞A先行旧flush等待；不建索引）。

### Step 21（已验收 ACCEPTED）— 10a 活动摘要队列合并

- Astra 批准队列批次设计；agent-activity-store 实现 openBatch 同身份追加、start/finish/flush/read seal、逐事件trial reduce/validated候选、整批一次put成功后才publish、失败按事件reject不毒化队列。既有activity 30 PASS；新增batch探针7 PASS（18 same-tick→真实put3且重开deepEqual基线；flush后新事件独立批；invalid单reject邻居保留；批put失败无部分发布finish后续可用其他session）。batch探针13 PASS，新增A→B→A身份不跨批、603 ID→50步/553 omitted、首写/终写失败与同ID重试、逐事件await对照put20状态deepEqual。新增前批put held→执行中批不可追加、后事件独立第二批（14 PASS）；规模metrics完成：candidate burst puts3 vs await20 vs baseline burst20(18 step+start/finish)；history0/200/2000 final4144/102728/993930B，burst耗时32.26/22.21/36.93ms vs await155.29/158.06/209.78ms；payloadSum3893 vs20138B；真实AgentActivityStore异步put reject联测：答案/唯一stop finish与禁用摘要一致、无summary发布，v020-agent-answer 27 PASS；既有绑定摘要/续聊回归保持。复核修：no-change先判断reduced===working避免zod clone误写（dup completed/late running/repeated omitted零写）；重开失败：首写无记录、step失败unknown零steps、finish失败unknown、omitted失败不污染seen重试计1，batch探针19 PASS；标准8步成对16事件+start+finish=18 calls candidate put3 vs baseline put18（耗时见最新 step-21-activity-batch-metrics.log）；异步sink真实store start成功/step批异步失败/finish成功，failedPuts1/putCalls3、child-session持久completed steps0，答案/唯一stop/binding digest与禁用一致，v020-answer27 PASS。Step21 ACCEPTED（Astra独立复验8步标准负载旧18→新3且深等、dup completed零写；batch19、async sink27、重开恢复与omitted去重通过；git diff check）。

### Step 20（已验收 ACCEPTED）— 09c threadSection 回合内作用域契约

- 用户授权默认推荐，Astra 批准：请求入口冻结 scope+代际上限，回合中只 shrink/撤销；关闭→开启不接管；已受管关闭/改名保持 suspended 原因；DSH→Other→DSH 视为已撤销；用 loader/volatile-update+规范化 getter 独立 sectionEpoch；请求独立 SectionGuard 贯穿 manager 创建/stage/move/commit 授权门；保留已发送 token 回读、业务提交照常、不新增schema恢复。初实现：index独立sectionEpoch+规范化getter+volatile-update监听、runtime threadSectionState；新增纯SectionGuard（入口快照/单向撤销/首因粘性/ABA复议）8 PASS；已接stream capture→runTurn→execute/persist→commitTurn context及commitTurn首道撤销门（已managed同thread真实suspend提交/否则binding-only；display143/guard8回归）；已接beforeTurn/stageCandidate入口/journal/发送前门及bindThread/openThread传guard（display143回归）；已接per-session authority map与sendMoveToken最终统一门（撤销→not_sent；display143）；已接ensureSection/create门：single-flight返回与内部创建前/journal后/list后/发送前按session authority拒发并清token（display143回归）；commitTurn新placement在verifyNewSource后二次核验撤销→binding-only；ACK后撤销跳过clean/reconcile返回真实成功（display143）；仍缺专项撤销矩阵/真实Loader。无专门撤销矩阵/真实Loader。

### Step 19（已验收 ACCEPTED）— 09b 替代候选未确认持久说明（产品 S3）

- 产品签字 S3：复用现有 placement unresolved+target_not_confirmed，不升级 schema，统一记录候选未确认不区分失败类别；Astra 同意，先旧版写入往返探针再接 adapter/manager 生产生命周期。已实现初版：placement-manager.recordUnconfirmedCandidate CAS+ACK回读+去重/身份校验；adapter runTurn finally 替代候选未确认诊断（原异常不覆盖，finish后return亦登记）；回归 lifecycle/9d89/store52通过；新增 unconfirmed-check 5 PASS（CAS记录/去重/stale/同线程拒绝；基线旧store无关提交保留B issue；候选重开）；复核收口：captureManagedTarget公开类型化快照、临时fence有界观察、ackUpdateMatches+完整回读；compat Buffer精确去重/revision不变/基线路径显式env/flush.ok；unconf5、9d89。真实adapter Work/Agent替代候选失败臂+early-return+finish后return（unconf 20 PASS，含正常B成功不误记、Work/Agent明确取消、reopen后C成功保留旧B、首次无A失败零新增、旧基线同受管session合法append保留B与target一致；C独立ID/A-B-C两两不同；early-return在text-delta即return非超时）；manager用单binding getter+显式isReadable/fence后readable。新增诊断写失败注入（unconf21 PASS，原SERVER/单turn/无推进）；增fence观察：永久unknown有界返回/不写/字节不变，temporary结算后记录B（unconf23 PASS）；finish-return显式reason stop/old handoff前candidate flush.ok+close已补；新增诊断CAS并发外部revision更新臂：外部turn-external保留、B不覆盖/不重试（unconf24 PASS）；新增真实受管stage H Work路径（display141 PASS）：A不变、B实际staged H后失败唯一unconfirmed、token清除、重开C独立thread-3成功、B仍H无提升/删除；Work/Agent真实受管stage H臂均通过（display143 PASS：FakeCodex完成事件补agentMessage completed final_answer；A保持、B staged H后失败唯一unconfirmed、token清、重开C独立thread-3成功、B仍H无提升/删除）；真实store timeout gate（v024-candidate-timeout-gate-check 2 PASS）：B提交timeout→bounded诊断unknown不写→late success成为target无false issue；timeout→io明确失败fence结算→A匹配记录唯一B；全部最小项齐备；Step19 ACCEPTED（unconf24、timeoutgate2、display143、9d89、store52；Work/Agent阶段H、迟到成功/失败、CAS竞争补验通过）。：A binding/target不变、B唯一未确认；仍待Agent/取消/正文后return/finish后return/迟到成功/写失败矩阵与旧版同受管append往返。

### Step 18（已验收 ACCEPTED）— 09a 冷加载策略 A（产品签字）

- 产品选择 A 空闲不淘汰；移除7d冷加载过滤/常量与 expired分支；保留lastUsed校验、历史inactive/binding_expired兼容、缺失/损坏仍安全处理。adapted lifecycle day7/+1ms/day8均原threadId（135 lines rc0）、9d88、store-contract48 PASS；helper量化100/1000/5000（27,490/277,690/1,401,690B；load0.62/1.01/4.39ms）；生产BindingStore.load(node v26.15.0)100/5000（27,571/1,401,771B；0.66/7.45ms；heap248,632B/~5.8MB）；历史inactive正控store-contract51 PASS；DETAIL/ARCHITECTURE/README双语/CHANGELOG已同步；生产路径补齐：100/5000双adapter import0.15/3.30ms、首次stateOf后cache均≤32(reclaim0.76/123.48ms)、unrelated commit ok0.85/3.84ms文件保留全部旧记录重开100→101/5000→5001。九日同实例八天resume/verify原thread无新thread/start（9d 89 PASS）；八天受管pending/placement/unrelated写入重开保留断言（store-contract52 PASS）。

### Step 17（已验收 ACCEPTED）— 08a 共享 collector + 17B

- 产品负责人选择 B（优先正文准确/严格隔离，接受首字延迟；单delta无completed legacy在成功终态发布；不自动重放）。agent-answer 增 noteStarted/completedText/empty区分/selectWorkAnswer；adapter两路共用collector，Work缓冲不确定内容并在terminal stop后发布最终选中文本，空completed权威、无正文不提交；旧早流断言按17B改post-terminal；v024-chat-retry 14 PASS（失败前partial/final文本按17B不显示为正文，故障注入与单派发断言保留）。v020-agent-answer 26 PASS（Work commentary/final、空completed EMPTY_RESPONSE、多final最后+foreign-turn忽略、body事件各一次）；collector11 PASS含commentary-only、late-started、unknown-phase升级commentary、无completed legacy排除负控；work collector消息表 11 PASS；Agent父通知哨兵 integration26；adapted handoff messages/lifecycle 通过（逐帧schema、真实store digest/冷恢复原threadId、finish后return不推进绑定、draft→Answer替换）；Step17 ACCEPTED。

### Step 16（已验收 ACCEPTED）— 07e 可放弃读 pending

- appserver 显式读白名单走 controller AbortSignal（ABORTED/TIMEOUT/PRE取消零发），写/回合/未知方法保留旧关联；adapter verify及catalog 多页传剩余预算。retire探针 24 PASS（5次model/list timeout后fresh成功/pre-abort ABORTED）。ModelCatalog 完成 consumer/background owner、最后owner取消、timeout映射、剩余预算透传；consumer8 PASS、retire/read-pending26 PASS、pagination44/source47/refresh17/cancel18/isolation10；Step16 ACCEPTED。

### Step 15（已验收 ACCEPTED）— 15d/15c

- 15d 第一阶段：appserver stdout end/close、stdin error、exit、stop 汇入幂等 retire；announce 一次、running/accepting 退役禁用、握手中退役拒绝、stop 共享 bounded Promise（不误 markTerminated）。15d 基础退休探针 12 PASS；adapter 最后完整帧探针 5 PASS（exit-before/after-ack 成功、缺终态/错turn失败）（detached fence 在 stop wait返回仍 pending，仅真实 exit 后 resolve）（stop reentrant共享Promise、EOF自动回收、exit drain100ms、stdout error）（含 exit→close 单通知/terminated true）（含可缩放 stop 超时不误标 terminated、超时补 SIGKILL 真实退出确认）（含 init EOF 快速失败/never alive、missing bin INVALID_CONFIG）（最后帧后exit仍送达、EOF→stop→exit closure恰一次）（EOF在途快速失败/仍活不误标终止/重复stop同Promise）；p0-lost-frame 20 PASS；index 改 per-instance stopNotice WeakMap 与 retiredInstances 跟踪/卸载回收；dispatch14 PASS；15c 产品签字后完成隔离/leases/cleanup/confirmed-stop/hard limit/terminal缓存；iso10/retire22/production13/p020 PASS；Step15 ACCEPTED。

### Step 14（已验收 ACCEPTED）— 07a/07b 预检取消

- adapter awaitWithSignal + resolveModel(signal?) 原生 AbortError 优先；stream bindingsReady/ensureServer 等待可取消 ABORTED 并由 finally 释放租约；late shared 结果消费。基础取消探针 18 PASS（旧 gate 迟到 reject 后新请求正常完成、第三并发仍拒）；Astra ACCEPTED Step 14。（timeout 后 listener 3 次均回基线 0）（timer 清理+迟到后第三并发保护）；真实 LlmRuntime host 探针 6 PASS（增 model/list gate 取消+survivor 恰1 RPC、隔离 CODEX_HOME）（含 chat/agent shared survivor）（prepareCall chat/agent AbortError、llm.stream finish aborted；step-14-host-cancellation.log）（含 beforeTurn 已进入后不提前解锁、返回后 ABORTED 且不进入线程 RPC）（含真 SessionCoordinator/BindingStore isBusy true→false）（含辅助请求启动取消 ABORTED）（含同会话重试新租约、第三并发拒绝、旧 gate 迟到不影响新 lease）（step-14-cancellation-basic.log）；完整 coordinator/重试/迟到/并发矩阵已补；Step14 ACCEPTED。

### Step 13（进行中）— 05d 运行态元数据与帮助一致

- catalog Remote 增可选 routeState：实际 registerAdapter 成功才记 registered；reserved-agent-mode / legacy-route-conflict 固定 rejected；保持 protocolVersion1 与 snapshot proof 语义不变。catalog Remote 探针 16 PASS（step-13-catalog-route-state.log）。客户端 parser 同步 settings-catalog-client 与 client.js：routeState 可选严格校验+运行态文案/待重载/拒绝/不可核验+有效 mode 帮助；UI 229 PASS（step-13-ui-route-state.log）；catalog Remote 19 PASS 断言 Work/Agent/零路由 routeState registered/rejected（step-13-catalog-route-state.log）。默认双启矩阵增至18 PASS，含 custom my-custom-route 真实注册/二启零写（step-13-default-custom-route-double-start.log）；Step11 兼容：旧 Chat 配置遇实际 Work 注册时显示运行时 Work 映射已注册并使用 Work 帮助，不误报待重载（UI 229 PASS）。已验运行存在但配置删除显示“当前仍运行，重载后移除”（UI 229 PASS）。复核修正帮助区分(保留 Agent vs Work=agent/custom agent)、reject优先/mapping不再误列 removed/模型区用实际 chat 注册、DTO registered↔snapshot 一致+互斥+displayName空白规则；UI 229 PASS/catalog 19 PASS；DETAIL 增 05d 运行态元数据与帮助说明；真实运行中改名联测 5 PASS（重启后 listModels/ready/visibleRows 目录恢复+零写）：settings.mutate 改 routes 后 effective 仅 new id、registered/routeState 仍 Work、读取展示零追加写；重启后仅新 ID 注册与目录恢复（step-13-live-rename-double-start.log）。

### Step 12 — R1 零路由不自动预热（Astra ACCEPTED）

- src/index.ts 将初始 ensureServer 与 15s interval 一起限定在 profiles.length>0；零路由不自动预热/建定时器。
- 默认接线探针增 fake CLI invocation sentinel 硬断言：explicit-empty/disabled-defaults fakeCliCalls=0；有路由仍调用。6 PASS，evidence step-12-zero-route-silence.log；catalog remote wiring 零路由断言改为 before/after 均 0 且 not-ready，11 PASS（step-12-catalog-remote-zero-route.log）。默认接线探针增 15s interval 拦截断言：零路由 refreshTimers=0，有路由=1（6 PASS）；增 timer 回调级 tick 断言：有路由触发 CLI 调用增加、零路由 0→0（6 PASS）；假时钟 Gateway 16 PASS（TTL1min: model-list 1→15s仍1→75s为2；零路由双启 timer/calls=0、Remote not-ready）；integration 26 PASS（零路由固定工具可见、真实调用返回 NO_ADAPTER、普通 turn/start=0）。

### Step 11（进行中）— 原始层路由迁移探针

- 新增 opt-in `v024-route-raw-layer-probe.mjs` 真实 rc.4 Loader/ConfigEditor 原始层探针；四组 profile 观察见 implementation/step-11-progress.md 与 evidence/step-11-raw-layer-probe.log。已发现仅启动后 raw options 无法区分原省略 routes/显式空覆盖（当前迁移异步写回+schema 注入），下一步需迁移前基线记录；新增候选纯解析器 `planRawRouteMigration` 与 `v024-raw-route-plan-check.mjs` **39 PASS**（v3 显式 routes/{}零写、省略 routes 无 layer proof manual、禁项不写 marker、v2 静态旧 Chat 可表达 safe/继承 manual、动态零写运行有效 routes、非法/陈旧拒绝）；evidence step-11-pure-parser.log；复核修正 runtime/persistence 分离、动态配置仍运行迁移、严格三项证明+safe inherited 证据、null 行不抛错；复核：动态根仅用 effective 运行零写；safe 需有效配置、声明一致、有效 inherited 表与合法 mode；27 PASS。safe 一致性再补 marker/routes/disabled 与 effective 全比对；32 PASS。尚未接生产持久化。

### Step 10 — 06d/06e/05c（Astra ACCEPTED）

- 06d：失败页可聚焦原生重试按钮；`startSession` 以 `startPending` 合并并发、重试完整执行收尾；持续失败仅手动重试、事件风暴合并；重连新会话不被旧响应覆盖、单事件一次 pull；全程零写。UI 覆盖双击/持续失败/重连挂起迟包。
- 06e：重复合法模型 ID 仅在主动编辑边界按首次出现顺序规范化（`[a,a]` 开 b→`[]`/`[a,b]`；`[a,b,a]` 关 b→`[a]`）；原始 snapshot/order/revision 供 CAS。`models:null`/非数组/非法或空白成员在编辑与 proof 前拒绝零写；marker 协议不变。
- 05c：清空或空白 CLI 输入写显式 `codexBin=""`（PATH），独立“恢复继承”动作写 `unset`；桥暴露 `baseCodexBin/userCodexBin/cliOrigin`，controller 按来源判定成功：显式空、覆盖消失并恢复 base；无 base 时只接受有效 null，不放行任意路径。排队 CLI/恢复继承在自身 ACK 后推进基线；外部同值换层或回改时零追加写并报 external-edit；无关 Profile 事件不清 CLI 重试；IME/Enter/blur 不重复。
- 验证：React UI **221 PASS**（evidence/step-10-ui-retry-duplicates.log）；controller 31 PASS（step-10-controller.log）；真实 rc.4 settings 服务 + 合成 profile 经候选 bridge/controller **6 PASS**（step-10-cli-real-host.log）；dispatch 14；build 同步 lib/嵌入；git diff --check；08b 仍待产品签字。

### Step 9-06c — 公共 ghost 移除（Astra ACCEPTED）

- `src/adapter.ts listModels`：真实 V∩E 为空返回 `[]`，不再由 enabled ids 合成 ghost；空 catalog 仍 SERVER；Agent 公共空与 strict 保持；Work 允许范围未知 exact resolve 兼容保持。
- `client.js`：真实 live V 缺失的历史 selected id 标记 title/data described `当前不可用`，允许移除；last-model 保护仅对真实确认模型；历史项不触发自动 `[]`。
- 验证：`v024-fixed-a-dispatch-check` **13 PASS**（V={a,b},E=[gone1,gone2]→[]；[a,gone]→仅a；Work unknown fallback 可用；Agent unknown 拒绝；catalog resolve 无 ghost）；React UI **190 PASS**（新增 E=[gone1,gone2] 历史行不可用标记，启用 a 后依次移除 gone1/gone2 最终 [a]，全程不归一 []；原 186 保持）；route48/answer23/integration23 保持 PASS；build 同步；未跑真实模型。
- 复核修正：partial/failed 历史行标未确认、完整确认缺失才标当前不可用；空确认交集删除历史提示先启用真实模型；dispatch 14 PASS（Agent allowed gone 严格拒绝、Work gone 实际一次派发）；UI 192 PASS；DETAIL/README/README.en/CHANGELOG 已同步当前行为。文案修正：partial 历史行 title 优先未确认并精确断言；README/README.en/DETAIL 直接替换旧当前停用段落；08b 仍待产品负责人确认；真实 LlmRuntime isModelInCatalog 专项未接（已有 adapter listModels/catalog.resolve 覆盖）。

### Step 8R-C（进行中）— 受控换版

- 新增 `docs/CUTOVER-RUNBOOK.md` 隔离/停写/排空/清退旧连接/核验重连/保全范围/开放/回退清单与发布门证据表；DETAIL 标注真实 Chrome 混版证据未完成前门未关闭。
- 已验证隔离临时 profile 的 `dsh --profile web --no-open --host 127.0.0.1 --port 0` 可启动并输出脱敏认证 URL（evidence/step-8r-c-host-boot.log）；opt-in `v024-browser-cdp-smoke-check.mjs` 扩展：真实临时 Web 宿主 + headless Chrome CDP 关闭 onboarding、展开侧边栏、点击账号菜单、打开设置页、点击 Codex CLI 分区，真实渲染候选插件版本 v0.2.3 / 路由配置 / 模型分区只读说明；修复 CATALOG_REMOTE package 与既有 AgentActivity 同包名冲突（改用 `${NS}-catalog`），真实 Chrome 设置的 Codex 分区进入 trusted ready：模型 a/b 行渲染且开关启用/ON；进一步在真实页面点击“启用模型 b”，经实时 Remote proof 复核后真实写入设置，页面更新为 a ON / b OFF（文本进入“关闭的模型不会出现在对话的模型列表”）；证据 evidence/step-8r-c-cdp-trusted.log、step-8r-c-cdp-switch.log；进一步核对隔离 profile 的 cordis.patch.yml，真实点击后持久化为 models: [a]（原 unrestricted []），无外部状态残留；真实同一 browser context 双标签页：A 从 [] 关 b 得 [a]（A 保护最后模型）；B 新开读持久化 [a]；B 开 b 写 []，A 通过共享设置事件更新为 a/b 均 ON；隔离 cordis.patch.yml 核对 models 清空（unrestricted）。独立 `browserContextId`（独立 cookie/storage）在 activateTarget 后走同一设置流程：B 读取同一宿主持久 [a]，B 开 b 写 []，A/B 同步 a/b ON，profile models 清空；证据 evidence/step-8r-c-cdp-independent-context.log。基线 HEAD 旧包（git archive HEAD 临时根 + host node_modules 链接）已能在隔离真实 Web 宿主 + Chrome 中加载并进入 Codex 分区、真实切换 b（a ON / b OFF），证据 evidence/step-8r-c-old-head-smoke.log；构建隔离快照跑真实混版：旧页+新服务成功加载并显示 rows a/b，旧页真实关闭 b 写入生效（TAB_AFTER A/B a ON b OFF；证明旧写者仍可写，混版风险未关闭）；新页+旧服务显示目录不可用、仅 Profile 开关、模型无行（只读降级，无公共回退）。证据 evidence/step-8r-c-mix-oldpage-newsvc.log、step-8r-c-mix-newpage-oldsvc.log（两进程以 timeout 终止清理，输出完成核心断言）。新增 step-8r-c-gate-report.md：新版独立止损通过（已测隔离新页场景）；混版风险 OPEN（旧页+新服务真实写入成功）；受控换版门 BLOCKED；重连/回退/完整时间线 NOT RUN。

### Step 8R-B（进行中）— 客户端只读切换/模型开关

- `src/settings-catalog-client.ts`：v1 DTO 严格解析、catalogIdentity/sameCatalogEvidence、有限 TTL CatalogViewGate（代次隔离/迟包丢弃/过期清除/revalidate）。
- `settings-controller.ts`：可选 `validateModelsAsync` 在首次写、冲突重试、手动 retry 每次 mutate 前 await 外部复核；拒绝/抛错 fail-closed 零写。
- `client.js` + 嵌入 runtime：设置页在具备真实 `ctx.inject`/remote.$mount 能力时挂载 `codexCliCatalog`，仅由有效 owner 快照展示并开放模型开关；获取按钮改为只读重读 Remote（零设置写）；`validateModelsAsync` 每次重读并要求同实例/epoch/generation/ready+complete+fresh；旧 8S 只读路径在无新 Remote 能力时保留。
- 探针：client core 20 PASS、controller async 7 PASS、React UI **186 PASS**（Astra ACCEPTED；TTL 探针 4.6s 后挂起读再 650ms 跨 TTL）（新增真实 rc.4 descriptor 挂载/RemoteResult unwrap/旧公共目录与 localStorage 隔离/外部设置事件零旧调用/[a,ghost] 不归一/[] 关 b 写 [a]）；证据 evidence/step-8r-b-*.log。复核修正：catalog Remote descriptor/RemoteResult 解包、legacy loadCatalog 直达 live、2s 统一有界读取与失败/权限撤销清 gate/展示、TTL 主动过期刷新、writable 锁定、状态分文案、手动模型重试受实时 proof 守护、DTO failure 对齐及行名称/档位/默认档位校验、revalidate 抛错清旧快照。新增 `v024-client-gateway-remote-check.mjs` **4 PASS**：真实 rc.4 GatewayClient/TypertRegistry client 挂载 CATALOG_REMOTE descriptor，`rpc.call('/api',...)->Gateway.invoke->CatalogRemote.read` 解包 DTO；`$mount` dispose 后旧 face 不能调用 host getter；仍未验收：8R-C。
### Step 8R-A — 02 只读目录 Remote 服务

- 新增 `src/catalog-remote.ts`：`codexCliCatalog.read(signal?)`（零业务参数）返回 `{protocolVersion:1,snapshot}`；仅读当前内存 `catalog.snapshot()`，绝不 spawn/refresh/file；DTO 白名单 clone（无 configuredBin/server/cursor/stderr/额外字段）。
- 权限正证：`this.ctx.invocation` 必须存在且 `peer.principal.kind==='owner'`、service/namespace=`codexCliCatalog`、method=`read`、args 空；无 invocation 直接调用/guest/额外参数/错方法/取消先拒绝且 getter 0；未用 principalOf undefined 推断 owner；Gateway 放行非 owner 时服务仍拒。重复活动实例同 context 拒绝；disposed 旧实例拒读；独立于 Agent/storage/Typert，无 Typert 最小 context 可构造。
- `src/index.ts` 在 catalog 创建后直接 `new CatalogRemote(ctx, () => catalog.snapshot())`，不依赖 hasAgentRoute/storageDomain。
- 新探针 `v024-catalog-remote-check.mjs` **28 PASS**（含真实 Gateway + 真实 ModelCatalog Work-only/Agent-only/零路由读取零额外 RPC/spawn）：真实 Gateway owner 读取/DTO 白名单与副本、guest 无策略拒绝、guest 有 global 权限 Gateway 放行但服务 forbidden、额外参数/错方法/错命名空间/取消拒绝 getter0、直接无 invocation 拒绝、7 状态透传、getter throw unavailable 无路径泄漏、重复实例拒绝、dispose 后旧实例拒读/新 context 注册、无 Typert 构造。
- 回归：v020 agent integration 23、activity 30、package-gate 73（新编译件自动纳入）、source47、pagination44 均 PASS；build 同步 lib/嵌入；复核修正：最小宿主无 reflect.provide 时跳过 Remote 构造（不吞重复注册错误）；catalogSource 读失效与 settings 事件退役分离（read 不改 lastConfiguredBin，事件仍按实际 runningBin 退役，读不停止/启动 child）；实际 apply mock 回归 10/route48/integration23 通过。新增 `v024-catalog-remote-wiring-check.mjs` **11 PASS**：真实 Cordis Gateway + 生产 `apply` 包装插件 + 受控假 CLI；Work-only 预热后 Remote 读实际路由/行且零新增调用；同宿主 plugin fiber 卸载后旧 Remote 拒绝、再注册新 instance 不返回旧快照；Agent-only 公共 listModels 空、resolveModel 预热后 Remote 读 agent 路由/行且零新增；零路由独立宿主读 routes[]、扣除启动预热后零新增 version/spawn/model-list；回归 apply lifecycle 10/route48/integration23。未跑真实模型/完整 verify；8R-B/C 未开始。

### Step 7 — 06b 分页完整性与 V/E/C 转换内核

- `src/catalog.ts`：移除单页完整限制；保留 20 页硬上限/30s 共享预算，第20页显式 null 可完整，后继 cursor 留 partial 且不请求第21页；空中间页继续、缺失/空/空白/非字符串/重复游标、缺 data、坏行/冲突/旧 models 别名均不完整；每页/提交前仍校验来源/任务/预算。
- `src/settings-controller.ts`：新增 `catalogSets(snapshot, models)`（V 仅完整可见行；E `all|list|invalid` 保留 ghost 且不把非法值折叠为 all；C=V∩E；complete 空/全 hidden 允许但 usableForConversion=false）；`catalogInfoFromSnapshot` 传 V 非 C 及 instance/routes/epoch/generation/freshness；`validateCatalogToggleProof` 绑定 action/id/baseline/instance/routes/epoch/generation/freshness，控制器首次写、冲突重试、手动 retry 均内部重校验；8S 生产 UI 只读与 validateModels:false 不变。
- 新探针 `v024-catalog-pagination-check.mjs` **44 PASS**：20页完整恰20 RPC；21页 c 不可见/不读；截断 [a] 开 b 至多 [a,b] 不写 []；截断 [] 关 b 零写；完整 V={a,b} [a] 开 b 一次 []、[] 关 b 一次 [a]、[a,ghost] 开 b 不归一；环/空首中末/缺data/坏行/冲突；V/E/C 非法/空/全 hidden；排队/冲突/手动 retry 换代失效零写；纯 proof 负控。
- 回归：source 47、v023 catalog 17、controller 31、events 19、integration 5、React 146、bridge 19、route 48、answer 23、agent integration 23 全 PASS；build/嵌入同步；未跑真实模型/完整 verify；旧红复用交接第21页错误归一实验并补候选内核负控。日志 evidence/step-7-*.log。

### Step 6 — 06a 目录来源、代次与只读快照契约

- `src/index.ts`：每激活实例 `randomUUID` instanceId、归一 configuredBin、单调 sourceEpoch；设置事件先比较来源再处理 token（无 child 也失效旧证据），bin 变化/child 死亡或 transport/closed/启动不匹配/卸载同步 `catalog.invalidate()`；`starting` 带 epoch/bin 身份，旧任务不发布旧 child、不清新任务、不阻塞新来源；`retire` 只清当前实例并 bump。
- `src/catalog.ts`：新增 CatalogSource/CatalogSnapshot 类型与固定 failure/status；refresh 任务绑定 source/child/generation（snapshotGeneration 在新尝试开始与 invalidate 递增），同源同代在途合并、调用等待超时不清共享任务、共享总预算超时释放槽位且迟到结果不提交，旧 finally 仅清自身；invalid/冲突/缺 metadata/缺 nextCursor/多页保守 partial，完整单页 null 才 complete；empty/all-hidden/failed/stale/refreshing 区分；快照返回不可变副本，不含 configuredBin/child/cursor/stderr；旧来源不进入 current/resolve/snapshot。
- `src/adapter.ts`：pendingSettingsRefresh 结果不能单独证明 fresh（需 snapshot fresh+complete，否则重新 ensure/refresh 并行 caller 预算）；resolveModel 冷启动有界等待；Agent catalog 不完整/不可用报 SERVER 非 MODEL_UNSUPPORTED，显式禁用仍 MODEL_UNSUPPORTED；Work 未知 exact 兼容保留。
- 新探针 `v024-catalog-source-check.mjs` **48 PASS / 0 FAIL**；生产 `apply` 事件级探针 `v024-catalog-apply-lifecycle-check.mjs` **10 PASS**（普通 A→B 切源、同路径 token 不重启、坏路径拒绝旧证明、A→B→A 新 epoch、慢启动中切源丢弃 C 不服务、同路径 child 退出重启新 epoch、卸载后拒绝旧目录；使用生产 apply + 模拟设置事件 + 受控假 CLI）。：单页 ready/row 执行键 model!=id、防污染副本、不暴露内部字段；empty/all-hidden/缺 nextCursor/空 cursor/两页/缺 hidden/缺 model/冲突重复/同元数据去重/失败/TTL stale；generation 开始时递增、同源并发一次 RPC、短等待超时/长等待成功、共享超时迟到不提交、同源失败换代失效旧证明、A→B→A epoch 不复用、旧任务/迟到/旧 finally 不清新任务；adapter 冷 resolve Work fallback/Agent SERVER/禁用 MODEL_UNSUPPORTED/pending true 不足以绕过 fresh snapshot。
- 复核修正：index 来源 getter 仅在 runningBin==配置 bin 时返回旧 child，并在热路径 ensureServer 检测配置变化退役旧 child；启动当前代错误（含 INVALID_CONFIG）原样抛出，仅换代重试；catalog 拒绝缺 data 数组、默认档位不在支持列表，snapshot 核验 child 存活且 routes 取当前实际注册路由，冷态/失效后仍正确；共享预算覆盖 readContextWindows 文件读取与整个刷新；Agent strict 必须先有当前可信 fresh+complete 快照（缺失 hidden/冲突/stopped child 均 SERVER，命中也不绕过，显式禁用 MODEL_UNSUPPORTED）。探针新增这些负控共 **48 PASS**。
- 回归：v023 catalog 17、v020 route 48、answer 23、integration 23（真实安装 DSH + 假 CLI 生产 apply 冒烟）均 PASS；build 同步 lib；未跑完整 verify/真实模型。日志 evidence/step-6-*.log。补充：候选派生 projection.mjs（交接夹具复制到临时目录，补齐 real/other 的 model/id/hidden/efforts/defaultEffort 与 nextCursor:null，先断言 snapshot ready/complete 与 resolve real text-only，再运行原投影断言）通过，日志 evidence/step-6-projection-fixture.log；g0 离线 fixture 已补全，TTL/换源由 catalog-source 与 apply-lifecycle 正控覆盖，不开放真实入口。同一设置事件同时改路径+token、慢启动 C 切 D 不重复启动 D、旧任务 finally 不清在途新任务（第三等待者加入仍总 RPC=2）、缺 data 的 models:[] 不再完整；g0 fixture 已补完整 model/id/effort/nextCursor:null（projection 无目录 fixture 需沿用候选夹具）；旧 HEAD lib 红日志 evidence/step-6-old-red.log（慢启动切源出现 C app-server、同路径重启/卸载仍返回旧目录，7 PASS/3 FAIL）。

### Step 4b — F4a verify 分层参数/离线与授权调度

- `scripts/verify.mjs`：静态导入仅 Node 内置+纯模块；`--help/-h/--list` exit0 零子进程；裸/仅 `--quiet`/未知/重复/冲突/缺值/非法授权预算 exit2 零子进程；`--offline`/`--host`/`--cli` 分层；`--live/--full` 需 `--authorized-by`+正整数 `--budget-turns`（可选非空 reason），生产入口无条件 FULL BLOCKED 预检（不读取任何测试环境变量替换执行器或解除 blocked）；每步子进程独享临时 HOME/TMPDIR/DSH_HOME/CODEX_HOME/bindings/npm cache/空 user+global npmrc/`npm_config_offline=true`；package-shape 也在该隔离环境内执行（tsc/npm/tar env 显式传入）；最终 digest 成功/失败/quiet 均输出三行两端值。
- `scripts/lib/verify-plan.mjs` 显式稳定 ID/层/requires/blocked 清单（38 项职责，version guard 三模，g0 host arm/e0/9a/g0 live BLOCKED）；`verify-schedule.mjs` `validatePlan` 拒绝未知层/重复 ID/缺失依赖、未知模式抛错、`beforeLayer` 每高风险层前 digest 复核、final digest 始终执行、`classifySpawnResult` PASS/FAIL/TIMEOUT/SIGNAL/ERROR。`scripts/check-versions.mjs` 支持 offline/host/cli 且 offline 不做宿主发现。
- 探针 `v024-verify-schedule-check.mjs` **65 PASS / 0 FAIL**：参数/授权矩阵、环境残留授权无效、preload 拦截器验证 help/list/无效/full 预检零子进程、残留 `DSH_VERIFY_INTERNAL_TEST_RUNNER` 不能替换生产执行器/绕过预检（evil runner 未被调用、零子进程）、生产清单注入 runner 模拟 offline/host/cli/live 与失败/超时/信号/ERROR/缺前置/blocked、host/cli 失败传播、final digest always-run、fixture 漂移阻断 cli/live 且最终 FAIL、spawn 分类。模拟结果仅标记为 SIMULATED，不代表实际全量。
- 隔离离线证据：干净 Git 候选快照（独立 `git init`+commit，复制本机 node_modules，非项目提交）在 `env -i` + 空 HOME/DSH_HOME/CODEX_HOME/TMPDIR + 受限 PATH（仅 node/npm 软链+/usr/bin:/bin，codex/dsh 哨兵）+ NODE_OPTIONS nested preload 下运行 `verify --offline --quiet`：**OFFLINE PASS**；哨兵 0 字节；嵌套记录 62 条，真实 codex/dsh 0，绝对假 CLI `v020-fake-codex.mjs` 12 条；quiet 日志含三行成功 digest `accecbce9c54 -> accecbce9c54` 等；未选 7 项 NOT_RUN；9d 固定 /tmp 迁 TMPDIR mkdtemp。日志 `evidence/step-4b-schedule.log`、`step-4b-offline-snapshot.log`、`step-4b-nested-children.log`。未跑真实 CLI/模型/完整 verify。

### Step 2b — F3 独立编译期望集与真实 tgz 包门禁

- 新增 `scripts/lib/package-shape.mjs`（无副作用函数）：独立空 outDir 编译（拒绝非空 outDir 且不删调用方内容）、冻结声明契约、全部 `lib/**/*.js` 完整相对路径双向比较、编译件非空、固定发布件/locale 双语 title/detail/版本/exports/patch/已撤命令/禁止开发文档与 stale、AST 精确定位 `client.js` `PLUGIN_VERSION` 声明（注释中假常量无效）、TypeScript AST 相对 import/export-from/字面量动态 import 闭包（首参数语义，允许额外参数）、真实 tgz 解包结构化检查。
- `scripts/verify.mjs` package shape 原位复用 `packAndCheck`，不改步骤数/调度。`probe/scripts/v024-package-gate-check.mjs` 默认离线 **72 PASS / 0 FAIL**（不启动宿主）：最终冻结包 29 文件/19 编译 JS/160588 B/sha256 e58b678314e12b2a60575a7ae058472c6def3bc208486a5a0480bcbac5f4bbf1；循环逐个删除全部编译 lib 与全部固定发布件、runtime deps、逐语言缺 detail/空白 title/空白正文、额外嵌套 lib/stale/README.review/开发文档、错误 exports/patch、已撤命令、版本/client 版本漂移、入口及二跳的静态 import/export-from/动态 import 断链（含动态 import 额外参数）、注释 import 与注释假版本正控、合法增减精确差集、非空 outDir 保留 marker；10 个实际变体 tgz 经 `checkTarball` 负控（版本、exports、patch、入口断链、二跳断链、locale detail、client 版本、缺 appserver、注释假版本、dynamic import 额外参数）。
- 宿主联测独立显式 `V024_HOST_SMOKE=1` opt-in（另含 **116 PASS / 0 FAIL**）：`probe/scripts/v024-package-host-smoke.mjs` 用隔离 HOME/DSH_HOME/CODEX_HOME/空 npm 配置/离线安装与假 CLI，真实执行 `dsh plugin --profile headless add <tgz> --offline`（无人工 `@deepseek-ai` 软链）；安装目录全部 29 个文件逐文件字节等于 tgz；结构化核对固定工具 `subagent_codex_local`→`codex-agent` preset→`codex-cli-agent` provider、双语 title/detail 非空；实际运行 Work 假 CLI `CHAT_OK`（helper+ordinary）、固定工具委派（父工具调用、子两次同线程回合、Catalog Agent 空/Work 模型、父会话 settlement notices）以及独立目录链接臂；记录宿主 realpath `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`、版本 0.3.0-rc.4、安装 profile/包 realpath 与来源。最终修订后两臂使用同一冻结 tgz 摘要（160588 B / e58b6783…），摘要仅记于此非随包账本与外部报告。未跑完整 verify/真实模型。

### Step 8S — 02 新版紧急停写（混版风险未关闭）

- `src/settings-refresh-coordinator.ts` 删除旧 lift/restore/tombstone/自动恢复执行链：
  `refresh()` 返回 `{catalogue:'not-read',selection:'not-applied',failure:'disabled'}`，
  `recover()` 返回 `undefined`，不取锁、不读目录、不读写/清理 marker；`ensureExplicitAllSafe`
  返回 false，`hasPendingInvalidation`/`retryPendingInvalidation` 无 marker 操作。
  `src/settings-refresh.ts` 保留纯解析/决策函数并给 outcome 加 `failure:'disabled'`。
- `client.js`：获取按钮始终禁用并显示双语可访问停用说明；删除 startSession/pull/onStateChange/
  reset/retry 中自动 recover/lift 路径；`validateModels:()=>false` 在 `host.mutate` 前拒绝
  所有排队/重试/陈旧模型意图；模型开关全部禁用，展示只取持久化 snapshot，不再用 heldModels/
  optimistic 覆盖；Profile/CLI 仍可写。旧 marker 仅只读提示当前“不限”和拟恢复列表（明确非事故
  认定）；`withExclusive` 显式恢复绑定所见 revision/连接代次/namespace/token/marker 内容/目标，
  仅写一次 `set models`，冲突/未知 ACK/断线/任何变化只重读不重试，不清 marker；无 marker 的 []
  不推定事故、不提供恢复。混版旧页面仍可通用 mutate，受控换版留 8R/发布门。
- lib 与嵌入 runtime 由 `npm run build` 同步；真实 `node_modules` 副本下：类型检查/build 通过，
  `v023-settings-refresh-coordinator-check` 9 PASS、`v023-settings-integration-check` 5 PASS、
  `v023-ui-react-check` 146 PASS/0 FAIL/无 act 警告（恢复原非 lift 回归：版本精确匹配、IME/失焦
  去重、Profile/CLI 错误/重连/ACK 对账、组件降级、双语、样式引用计数、长列表/无障碍；按只读
  契约调整模型预期）、`v023-catalog-refresh-check` 17 PASS、其余 settings/bridge/events/refresh
  纯检查 13/19/31/19 PASS；固定 [a] 的 Work b 零派发与 Agent b 严格拒绝已断言。显式恢复冻结
  marker 原始内容、拒绝新旧同 token 不同目标冲突、核对 started 变化/恢复途中断线重连/同值换层
  零写；目标用 JSON 数组+替换回调展示；生产 getCatalogInfo 返回 full:false，公开目录仅展示缓存。

### Step 1 — F1 锁文件 registry 主机归一

- 仅将 `package-lock.json` 146 个 `resolved` 的 `registry.npmmirror.com` 主机改为
  `registry.npmjs.org`；版本、integrity、optional/peer 与依赖路径不变（反向映射后全对象深等）。
- 在 npm 12.2.3、隔离 HOME/npmrc、已有内容缓存的临时工程验证：旧锁默认源
  `EALLOWREMOTE`（负控）；新锁默认源与单次 `--registry=https://registry.npmmirror.com`
  均完成 `npm ci`、构建、目录链接与真实 tgz 假 CLI `CHAT_OK`；旧锁默认源加单次
  `--replace-registry-host=registry.npmmirror.com` 可安装；空缓存旧锁 `EALLOWREMOTE`、
  新锁 `ENOTCACHED` 仅作归因负控。未验证公网、其他 npm 版本或企业代理。

### Step 2a — 04a/04b 撤下两条人工维护脚本

- 删除 `scripts/purge-probe-threads.mjs`、`scripts/file-existing-threads.mjs`；从
  `package.json` 的 `files`/`scripts` 与 `scripts/verify.mjs` 白名单移除两项；更新
  `docs/ARCHITECTURE.md`（随包清单与 bindings 说明）和 `docs/DETAIL.md`（旧包用户停用提示）。
- 实际 `npm pack --json` 文件数由 Step1 的 31 降为 29，差集恰为两个脚本；包内
  `package.json` 不再含两项命令。隔离副本确认旧路径/命令不可用（旧路径不存在、npm 命令
  明确失败，无危险实现可执行）；既有合成预览/旧 pack 记录作为旧缺陷红证据保留。
- 正常分组行为回归：运行离线 `v011-display-lifecycle-check.mjs` 与
  `v011-aux-ownership-check.mjs`（隔离 `/tmp` 自身 pid 目录），覆盖正常 S/H、历史绑定不
  误移、禁用展示仍提交绑定、辅助请求不参与分组；未改 PlacementManager/正常分组 RPC/产品代码。

### Step 3 — 01 关闭全部 chat/非 agent 路由自动重试

- `src/adapter.ts` `providerRetryPolicy()` 将 `maxRetries` 统一设为 0（内置 Work、自定义 chat、
  省略 mode；Agent 已 0），保留 `retryableCodes` 与 CLI `willRetry` 中间帧。以普通请求
  `server.request('turn/start', …)` 为界：派发后异常（ACK 丢失/确认超时/断线/非重试 error）
  与 `finish.reason.kind==='error'` 两条路径均保留原 code/failure 元数据并追加提示
  “The previous turn may have made changes. Check them before retrying.”；两条路径都按
  `dispatched` 判断，普通回合完成后无正文的 `EMPTY_RESPONSE` 也带提示，辅助失败终态不带；
  `ABORTED` 不追加，派发前错误/模型禁用/辅助请求/正常成功不受影响。`lib/adapter.js` 由
  `npm run build` 同步。
- 扩展 `probe/scripts/v020-fake-codex.mjs`（仅 fixture）：区分普通线程与 ephemeral 标题请求，
  故障只注入普通线程；普通模拟动作落盘独立 `.actions` 持久计数；支持
  disconnect/disconnect-once/partial/failed/failed-after-text/interrupted/ack-loss/ack-stall/willRetry 模式。
- 新增离线 `v024-chat-retry-check.mjs`：旧构建红证据（`step-3-old-matrix.log`/`step-3-old-integration.log`）显示持续断线 3 派发/3 动作/2 重试、首次断线恢复 2/2/1 且最终成功掩盖重复，partial/failed/custom/omitted 同为 3/3/2、ack-stall 为 3 派发/0 动作/2 重试，ACK 丢失无核对提示；旧版原本不重试的 interrupted 仍为 1 派发/1 动作/0 重试。新构建 12 个 headless 臂 + 直接辅助失败/成功臂共 **14 PASS / 0 FAIL / ALL PASS**：每操作普通派发 1 次、动作≤1（`.actions` 持久文件与 trace 交叉一致）、宿主会话实际 `turn/start` 存在且 `llm/retry`=0；TRANSPORT/SERVER/UNKNOWN/ABORTED/TIMEOUT 分类如预期；PARTIAL/正文后 failed 由宿主实际 `assistant/attempt` 文本块证明；失败无持久绑定推进，正常/willRetry 成功并提交绑定，宿主实际 `session/title` 事件为 `source.kind=provider,title=CHAT_OK` 且直接辅助成功测试收到流式正文 `AUX_OK`/stop 终态；普通失败含未知结果提示，辅助失败终态（SERVER）不带提示，interrupted 保持 ABORTED 无提示。`v020-agent-route-check.mjs` 48 PASS（omitted/chat/agent 均 0）；`f0-turn-input-check`
  69 PASS（显式重试正控）、`v020-agent-answer-check` 23 PASS（`willRetry:true` 正控）；原
  `v020-agent-integration-check.mjs` 未修改，真实依赖副本下 23 PASS/ALL PASS。
- 文档同步 DETAIL/ARCHITECTURE/README 双语；不修改 07c/d 生命周期，仅记录为后续联测依赖。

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

- Step15d 修正：turn/start ACK 后不因 running=false 丢弃已缓冲完整终帧；index starting.instance 在启动中切 bin/卸载时纳入回收；H 半关闭夹具去掉自退出，仅 host stop/stdin close 才 exit（catalog lifecycle 11 PASS）；starting 替换前补 retireStarting；H exit argv 限定。hung-handshake 热路径→迟到 settings 事件负控通过：I app-server invoke/exit 在60s前回收，catalog lifecycle 12 PASS；Astra ACCEPTED 15d（07d）。15c 产品负责人已签字批准隔离+不可续期硬限+受控回收+允许其他请求失败不自动重放+未确认保留写围栏策略；待实现/验收。

- Step15c（产品签字后初实现）：appserver isolate/execution leases/drain+nonrenewable hard；index 隔离实例摘除启动新实例；adapter admission lease+ordinary ACK timeout markDirty/isolate/单次late interrupt；retire 17 PASS。full slowWork/B/C 矩阵待补。

- Step15c 复核修正：pending cleanup记录独立于lease；hard stop明确隔离失败原因；onIsolated同步摘来源/清目录；starting所有权转移+closed无条件回收+accepting复用检查；普通超时late interrupt cleanup finally。retire18 PASS/p0 20/dispatch14；slowWork B/C矩阵待补。

- Step15c 联合场景通过 `v024-isolation-drain-check.mjs` 3 PASS（含非法迟到 id 无 interrupt/cleanup释放）（A TIMEOUT/isolate、B旧实例正常stop、C新实例stop、A迟到ACK仅旧实例interrupt1/无重放、cleanup后旧stop1）。其余 ACK永不/非法/中断失败、B跨硬限明确失败、cancelled/aux、生命周期联合待补。

- Step15c slowWork 时序强化：B在A隔离后(150ms)完成、A迟到250ms仅一次interrupt、C新实例成功；isolation-drain 5 PASS（含 invalid id/interrupt reject/hang）。

- Step15c hard+sustained: B持续输出不续期150ms hard，旧明确 isolation limit stop，B一次TRANSPORT失败，C新实例ok；isolation-drain 6 PASS。

- Step15c cancelled ordinary A 与 slowAux：均不 isolate/kill shared，迟到 interrupt 仅一次，B正常完成；isolation-drain 8 PASS。

- Step15c confirmed-stop策略修正：hard仅 unresolved cleanup>0强杀；matching terminal才release cleanup，失败/无回复/无id保持到hard明确失败。新增 confirmed B跨hard仍stop、cleanup0/old随意B完成回收；isolation-drain 9 PASS。生产apply生命周期两组联测待补。

- Step15c Work+Agent组合：Work A timeout/late interrupt精确target，Agent B旧实例正常stop，C新实例stop；isolation-drain 9 PASS。生产apply生命周期联合仍待补。

- Step15c production apply lifecycle 13 PASS（step-15-production-isolation-lifecycle.log）：真实插件/adapter J slow turn/start 10s TIMEOUT isolate；旧 J app-server EOF回收exit；新 J实例目录j-model可用；保留H/I。

- Step15c 复核：pre-ACK终端缓冲valid id/status后匹配release；hardDeadline固定，hard后新增cleanup立即回收（retire22 PASS）；probe时间序修正+精确B TRANSPORT isolation limit消息（iso9 PASS）。

- Step15c 最后：early buffer候选终态ID集合+late listener Set匹配；probe ACK delay/hard cleanup/B跨hard/warnings精确断言（iso10 PASS）；retire22、production13。

- Step15c 及 Step 15 整体 Astra ACCEPTED：confirmed-stop不误杀B、hard只回收未决cleanup、early terminal集合+ACK匹配、hardDeadline过期立即回收；iso10/retire22/production13/p020 PASS。

- Step16 ModelCatalog 消费者：consumer Set+background owners+最后取消abort task；index prewarm/token background；probe shared A cancel/B success1RPC、background保留、last cancel new task succeeding、invalidate新task隔离 4 PASS（step-16-catalog-consumers.log）。

- Step16 复核：cancelled task同步摘除/不提交/failure不污染、pre-abort零污染、TIMEOUT→timeout；adapter ensureFilled余预算透传使pending返回前0；appserver user abort→ABORTED。probe 4 whitelist pending=0 + unknown/turn-start pending1→2→late drain0（26 PASS）与立即重试（4 PASS）。

- Step16复核：bounded剩余预算显式传入、listModels预算透传、catalog deadline abort与timeout映射、refresh(0,{signal})取消竞争；consumer8 PASS（含 real adapter listModels短预算pending abort+failure timeout）（含正常延迟目录ready、两页budget到期第二页abort+failure timeout）、retire26 PASS。

- Step16（07e）Astra ACCEPTED：白名单读SDK pending清理、预算透传/死线abort、共享consumer/background/最后owner取消、timeout映射、未知写回合保留关联；consumer8、readpending/retire26及全部目录/取消/隔离回归通过。

- Step17：v020-agent-integration 26 PASS（假CLI注入独立commentary哨兵PROGRESS_SENTINEL_DO_NOT_LEAK，父settlement仅含最终CHILD_OK/CHILD_FOLLOWUP_OK不含哨兵）。

- Step17受影响回归：f0 69、9d 88、p0 20、v011-aux 206 PASS；chat-retry real store work-normal digest exact match 14 PASS（触发时机按17B adjust，取消/interrupt/不提交/hint断言保留）。

- Step17交接派生messages/lifecycle候选夹具通过（逐帧schema、Work/Agent completed-only/prefix/replace/commentary+final、真实store digest/冷恢复threadId/day7/resume）。

- Step17最后持久生命周期：adapted handoff lifecycle 增 finish后立即return不推进原磁盘绑定、Work/Agent prefix补全真实落盘冷恢复原threadId、Work非前缀draft→Answer.替换正控；messages逐帧schema；源码仅留派生base/lifecycle/messages，tmpdir自动清理。

- Step19 回归 display-lifecycle139 PASS；文档同步 S3：DETAIL/ARCHITECTURE/CHANGELOG 说明统一候选未确认分类、generation锚定A、不推进成功/不移动、未知不推定失败、旧版保持schema valid并保留issue。

- Step24 仓库状态异常记录：临时git实验误在共享worktree实施分支创建提交 e9abc98（test，仅.gitattributes），HEAD偏离cef36e0；主checkout未变，其余修改仍未提交。未自行reset/改历史，待负责人决定处理。24C文档矛盾与完整24A/24B验证仍未完成，Step24未验收。

- Step24 24C文档修正：README中英替换旧安装段（Bundle/手工Work分步、链接仅手工、去grep与错误双插泄漏断言、明确合法insert+override/shared adapter/YAML有效层/Agent空目录正常/零路由非CLI判）；probe README分层说明+准确5独立v023。24A/24B完整验证仍缺，HEAD e9abc98异常待负责人决定，未验收。

- Step24 24A完整通过：isolated temp own git+autocrlf false/true+eol crlf，1342 snapshots LF=0、README保持CRLF、checks/version/client、build后lib-current真实matches、独立outDir diff0；schema/client区负控rc1。24B部分：win32/posix路径提取、中文空格路径build、DSH_INSTALL_DIR host valid rc0/invalid rc1明确提示、缺which/zstd明确tool/PATH提示；v020 integration symlink node_modules夹具出现24/2（realpath模块隔离），真实复制node_modules后26 PASS，关闭回归，Step24未验收。

- Step24 24C最后：中英README删除残留双注册/泄漏/grep旧段，明确只读注册检查vs实际安装启用修改profile；24A/24B通过，集成26 PASS（复制node_modules夹具），24C文本核对通过；Step24 ACCEPTED（24A完整checkout门禁、24B平台/缺工具诊断/集成26、24C双语修正；原生Win/Linux NOT RUN；HEAD e9abc98异常仅流程记录不改历史不阻断技术验收）。

- 25B-1 ACCEPTED（entry guard49/contract24独立复跑）。25B-2 ACCEPTED（最终7 PASS负控原B复用无spawn ABORTED/turn-interrupt、正常emit后INVALID_CONFIG delta[]；独立复跑通过）。25B-3进展：新增live-model-selection.mjs选型/预算helper（20页有界/显式null/环坏行hidden effort冲突拒绝/实际派发预算）15 PASS；9a live隔离主体仍待接入，NOT RUN。25B-2复核修：g0新增--fake-path离线host臂 production apply+记录fake CLIs，7 PASS（隔离PATH；累积log切片；invalid INVALID_CONFIG允许旧exit零新spawn/method；负控移至A→B后/正常invalid前，forced getter仍B→原adapter复用活B，delta仅method thread/start,turn/start,turn/interrupt无respwan，ABORTED1907ms红；随后关闭forcedReuse执行普通`emit()`事件触发B退役，normal invalid INVALID_CONFIG4ms delta[]有界；final normal22零violations；normal全程零dispatch；C慢启动切D旧迟到不服务）；verify-plan settings-live-host-arm实际接入，schedule probe65 PASS；--live仍disabled NOT RUN。

- 25B-3初版：live-model-selection.mjs选型/预算helper15 PASS；9a live主体接preflight/独享mkdtemp+显式来源auth复制非链接、真实codexCliVersion、每新实例先分页选型再adapter、turn/start请求点预算硬限制、stop等child exit、SQL错误throw、cleanup/信号、budget<3入口拒。contract25/entry49/selection15回归通过。仍缺9a完整假进程入口测试与评审，真实live NOT RUN。

- 25B-3复核修：生产9a恢复显式BLOCKED（requireAuth缺登录拒；budget<3拒2；合法也2 zero root/CLI），live提取内部module；隔离/清理前移+outer try/finally+立即断言throw+flush.ok+SQL路径/throw+CWD/logger；selection补shared deadline/每页remaining/displayName+default effort/metadata一致性/blank cursor，20 PASS；contract25 PASS。仍缺9a完整假CLI/真实sqlite矩阵与验收，live NOT RUN。

- 25B-3再修：selection remainingMs透传；runner独立子进程最小env白名单+HOME独享+env完整恢复；activeServer统一有界stop/waitForTermination，外层finally/信号/异常均先停子进程再清根；auth missing/symlink/empty双拒。contract29 PASS；新isolation probe5 PASS（注入FAKE_API_KEY不入子进程，version/handshake失败清根恢复env）；selection20 PASS。完整假CLI+真SQLite矩阵留下一子项，live入口仍BLOCKED/NOT RUN。

- 25B-3清理竞态修：stopActiveServer共享单Promise，信号/finally/adapter catch共等；仅processTerminated确认后才清activeServer/根，未确认设cleanupBlocked保留根且signal exit1；outer finally传播stopError。isolation probe增SIGTERM hung model/list：stdinClosed后450ms退出期间root仍存在，runner exit143且真实exit后才清根，**6 PASS**；contract29/selection20。完整假CLI+sqlite矩阵仍下一子项，live BLOCKED/NOT RUN。

- 25B-3b：新增9a-fake-cli.mjs（真实node:sqlite临时DB+协议）与v024-9a-filing-entry-check 9 PASS：正常三回合3 distinct thread+3 turn/ALL PASS/隔离HOME；hidden/truncated page/effort mismatch exit1零thread/turn；首turn RPC失败≤1dispatch；DB错配exactly1dispatch；TurnBudget第四拒绝；A/B并发互斥homes/roots0/sentinel intact。复核修：fake CLI DB前强验control/fixture/CODEX_HOME/argv，缺失/错拒绝exit2无DB；记录initialize/thread/turn元数据+auth SHA256；normal空首页→次页，逐实例选型先于thread/turn，模型/effort/version/hash精确；effort负控改合法high/default high批准low；首RPC故障恰1派发命中error；共享guard请求包装第四次0传输；A/B验证实际hash/metadata；矩阵 **11 PASS**。README/probe README/DETAIL/CHANGELOG同步g0 fake-path开放但真实lifecycle/9a live仍BLOCKED/NOT RUN。Step25 ACCEPTED（隔离/假进程范围：矩阵11、isolation6、contract29、selection20、entryguard49、schedule65独立复跑；AGENTS/MAINTAINER GUIDE同步g0 fake-path可跑但真实生命周期/9a live仍BLOCKED/NOT RUN）。

- Step26B candidate-evidence：新增 scripts/candidate-evidence.mjs + npm run candidate:check（strict --expected-sha full40/--output-dir absolute仓库外新目录；只读Git根/HEAD/status -uall/版本/client嵌入/tracked lib与独立编译集合字节；之后build/typecheck/probe-index/schedule/实际npm pack F3/保存tgz+manifest/末态复查；失败保留FAIL证据）。隔离temp repo正控PASS actual tgz sha256 matches/manifest32/offlinePASS others NOT_RUN；负控 wrongsha/dirtyhidden/clientdrift/libbyte/stalelib/delsrc均预构建或独立编译拒；legaladd添加src+lib提交通过。CONTRIBUTING/DETAIL/CHANGELOG更新实现状态。Step26 ACCEPTED（Astra复核候选11阶段/离线子集PASS四层NOT_RUN、实际tgz sha256/207013B/32文件、边界零落盘、临时清理/缺lib/构建漂移负控）。

- Step26B复核修：output-dir canonicalize nearest existing parent realpath+tail，拒绝词法..internal与外部symlink父目录解析进repo，拒绝时零创建（rc2）；两处独立编译用mkdtempSync专属目录并在finally成功/失败清理（pack-lib-*此前泄漏修）；offline层诚实保持NOT_RUN，另列selectedChecks.offlineSubset=PASS；正控PASS；负控missing committed lib→independent-compile FAIL；干净提交构建脚本产生generated-extra.txt→end-state-recheck FAIL；boundary两者rc2 no writes。DETAIL/CONTRIBUTING更新。Step26 ACCEPTED（Astra复核候选11阶段/离线子集PASS四层NOT_RUN、实际tgz sha256/207013B/32文件、边界零落盘、临时清理/缺lib/构建漂移负控）。

- 28B-1 consumed-surface：codex-schema新增REVERSE_RESPONSE_SCHEMAS十方法映射+REVERSE_METHODS派生；createConsumedSurfaceValidator绑定显式候选v2/full/v1Init/ServerRequest/10 reverseResponses/JSONRPCError（缺失即TypeError）；legacy请求/响应/通知validator保留independent88；validateInitializeResponse、validateServerRequest、validateJsonRpcError(full frame)、validateFullNamed、validateReverseResponse(ID/result-error互斥/六精确拒绝/schema校验/四unsupported固定JSONRPCError)；新 v024-consumed-surface-check **9 PASS**（legacy88、10请求schema、6 result精确+schema、4错误、错误ID/双字段/批准/伪造成功/凭据/非法fixed错误拒、v1 init optional/type/missing、JSONRPCError、candidate缺失绑定/unknown reverse）。复核修：constructor强验reverseResponses十项自有属性schem对象非null（漏/空/null拒）；validateReverseResponse用isDeepStrictEqual、frame顶层仅id/jsonrpc/result/error防accessToken夹带、error仅code/message防data.accessToken、requestId必须有效且存在；probe实际用CodexAppServer+Step27 fake采集10known请求/响应逐ID配对，经独立文件及完整聚合定义两路验证；unknown/constructor/proto仅JSONRPCError不计消费方法；负控data token/top token/missing id/缺空null schema；**11 PASS**。Astra独立复跑11 PASS/legacy88/B候选缺失/凭据夹带/缺ID/字段换序全通过，28B-1 ACCEPTED。28B-2待做。

- 28B-2初版：新 consumed-surface-diff.mjs（canonical object-key/array-order保留；description-only strip仅注释不伤properties.description；JSON pointer resolve/local refs；forward13/12/6+full InitializeResponse/JSONRPCError/10 reverse branches/reverse responses单文件+full aggregate+transitive reachable局部引用；FAIL/REVIEW/description分类与stable ids；missing ref/forward type/enum removal/method rename/single+multi reverse break/init UA break/new unknown branch optional extension/description-only/business description/reference missing）。probe v024-consumed-surface-diff-check **13 PASS**（step-28b2-diff-check.log）。audit接线load候选+baseline surface、合并errors/review items输出status/fail/review/description。仍缺handoff fake-generator实际11变体两树运行/描述差异报告完善/评审。

- 28B-2复核修：audit loadSurface补jsonRpcError/clientRequest/serverNotification；diff模块比较full roots ServerRequest/ClientRequest/ServerNotification/JSONRPCError及standalone JSONRPCError/ServerRequest；methodBranchList数组检测重复FAIL/移除改名FAIL(含ClientRequest expected)/新增REVIEW且不再Map折叠；跨文档forward/v2及transitive candidate-only refs解析；anyOf/oneOf按title/ref/type对齐递归（兼容optional REVIEW，真实破坏FAIL）；旧definition/schemaImpact/changedMethodBranches改canonical strip description比较避免描述假REVIEW；audit接入28B-1 validator+真实采集reverse-serialized-samples.json校验候选standalone/full aggregate合法帧及v1 init；diff probe增至 **21 PASS**（新增JSONRPCError required/full ServerRequest branch required/v2 desc-only/dup branch/independent unknown branch/ClientRequest rename/anyOf optional等）。实际handoff fake-generator端到端矩阵仍待运行。

- 28B-2实际audit矩阵：修审核样本known membership代替ID、合法四字段init sample双路、v2/clientRequest/serverNotification reads actually classified、known请求/响应唯一配对独立+full aggregate逐项校验、braces显式。临时复制handoff fake-generator跑真实audit：base rc0 PASS 88/88 desc0；description v2 annotation rc0 PASS review0 desc2；review optional field rc0 PASS_WITH_REVIEW review3；forward/reverse/reverse-consistent/initialization/clientrename rc1 FAIL。未改handoff原件/基线。diff probe21 PASS。

- 28B-2再修：forward separately比较v2定义与full嵌套v2定义（缺省两端缺失跳过但删除仍FAIL）；v2 ClientRequest/ServerNotification执行分支重复/已消费必填与方法校验；unknown合成样本不再被判ERROR，候选新增合法分支由分类器列REVIEW。真实audit复跑：base/description rc0 PASS；review rc0 REVIEW3；v2dupbranch/v2branchrequired/fullv2required rc1 FAIL；unknownbranch rc0 REVIEW2。diff probe21 PASS。

- 28C（U1b）实现：src/appserver.ts可选onInitializeResponse(raw result)在alive前调用、observer throw走stop/startup失败；新 handshake-validation.mjs：v1 InitializeResponse+full aggregate双schema Ajv、四必填非空string、UA首产品token严格X.Y.Z等于binary version（拒rc后缀/前缀碰撞，允许正常平台后缀）；b0接observer真实capture raw并校验，日志仅字段名/productVersion不放home/raw；audit允许DSH_UPGRADE_CANDIDATE_ROOT使用orchestrator共享temp且只清自有workdir；upgrade:check建立candidateRoot L0生成保留至L1、digest比对、传DSH_UPGRADE_CANDIDATE_SCHEMA_DIR、结束清理；audit ownWorkdir scope修复。probe handshake **11 PASS**（valid+optional、四字段missing/type、rc/substr版碰撞、schema v1/full破坏、b0 valid/invalid/renamed、no observer生产UA回归）；full upgrade:check fake-generator base实际L0→L1同一candidate tree：initialize handshake ok product0.179.0/SMOKE PASS/L0=PASS(fixture) L1=PASS(fixture) L2/L3 NOT_RUN/promotionReadyfalse/CHECKS PASSED — PROMOTION NOT READY rc0。28D待做。

- 28C复核修：handshake validation强制full aggregate存在（缺失schema-missing）；L0 audit阶段result携带candidateVersion，orchestrator读取并env DSH_UPGRADE_EXPECTED_VERSION传L1；b0校验binary version===expected env且raw UA版本===binary；L1 stage结果candidateVersion须与L0 exact一致；candidateDigest在L1前检查且L1结束后再次digestTree一致；audit DSH_UPGRADE_CANDIDATE_ROOT必须存在且空目录防覆盖；b0删原始UA输出/旧includes，仅running/字段/productVersion，安全错误category；probe增至 **15 PASS**（sentinel平台后缀不输出、expected版本不符拒、缺full拒、非空candidate根拒等）；e2e L0→L1仍rc0 CHECKS PASSED—PROMOTION NOT READY。

- 28C再修：loadHandshakeSchemas在启动候选进程前冻结v1+full schema快照，validate observer只用内存snapshot（磁盘临时替换无效）；b0非Handshake错误仅输出固定safe category/name，不输出raw error.message/home；version-binding错误用HandshakeValidationError安全类别；orchestrator L0 readStageResult移入统一try/catch只读一次，missing/corrupt→ERROR2且后续NOT_RUN有summary。probe增至 **19 PASS**（snapshot authoritative mutation、RPC error HOME_SENTINEL no leak stdout/stderr/stage、missing/corrupt stage structured ERROR2）；e2e rc0仍L0/L1 PASS fixture/promotion false。

- 28C最后时序：b0把loadHandshakeSchemas/snapshot移到codexCliVersion(--version启动候选进程)之前；fake在--version时同时放宽v1+full required strictFixtureField并在app-server启动前恢复，b0使用pre-version strict snapshot仍拒rc1（旧序会读widened snapshot假绿）。handshake probe **20 PASS**；Astra独立复测合法握手/版本阶段扩宽schema恢复仍rc1/RPC脱敏/缺损坏L0 ERROR，28C ACCEPTED。

- 28D初版：新 protocol-adoption.mjs：manifest v1身份(baselineSha/candidateSha40)、candidateBinary realpath/version/source、generationArgs、trees(codex-schema/app-server-ts digestDirectory count/sha256算法)、baselineAnchor、candidateAnchor、stages/requiredStages/reviewResolutions、approval绑定fingerprint；computeAdoptionEligibility复用assembleUpgradeResult promotionReady+identity(SHA/tree digest)+审批逐字段绑定+anchor-tree匹配（不信任输入bool）；prepareStagedAdoption在tmp独立staging复制两树+候选anchor、逐树digest+checkCodexAnchor全过后返回STAGED/targetModified false，不改target/repo；第一树后/before-anchor可注入中断丢弃staging。probe v024-protocol-adoption-check **14 PASS**：positive/reuse identical、added/deleted/renamed/changed/residual、same version count diff content拒、unresolved REVIEW、missing/old-fp/empty-evidence approval、缺失L2/fixture/unknown不eligible、bad candidateAnchor拒、中断target旧树/旧anchor字节不变、repo baseline/anchor无变化。复核补：audit新增显式 `--evidence-dir`（仓库外新目录）留存实际生成两树+manifest.json（候选binary realpath/version/source、generationArgs、trees digest、baselineAnchor、candidateAnchor、L0 stage source/status、approval null adoptionEligible false；只清自有临时workdir）；实测temp fake-generator base rc0 evidence含app-server-ts/codex-schema/manifest：v1 version0.179.0 source fixture L0 PASS adoptionEligible false approval false。CODEX-UPGRADE处旧rm-rf/mv示例替换为证据留存→审核→prepareStagedAdoption→人工更新，禁止先删旧树。probe14 PASS；待评审。

- 28D复核修：eligibility增binary.source必须real、candidateBinary.realpath非unknown absolute、baseline/candidate full40不能伪null、generationArgs两条有效、stages非NOT_RUN全部candidateVersion===binary.version、requiredStages含L3未跑拒绝；candidateFingerprint绑定stages/requiredStages/reviewResolutions；approval旧指纹失效；artifact tree assertRegularTree拒symlink/nonregular（digest/create/prepare）；audit evidence-dir用canonical realpath边界拒repo/..internal/外部symlink/父文件rc2零写；实际binary realpath经which+realpath、无Git identity null不写零；L0 manifest保留changedDefinitions；证据留存失败置ERROR2；probe增至16 PASS；边界负控rc2零落盘；此前实际retention base rc0仍通过。

- 28D最后：createAdoptionManifest接受requiredStages默认L0-L2并union最低+存manifest，输入含L3未跑即不eligible/staged；validateGenerationArgs严格2命令各一职责：command===candidateBinary.realpath、json含app-server generate-json-schema --experimental --out path、ts含app-server generate-ts --out path、非空token；空args/重复JSON/错binary拒。probe增至18 PASS。

- 28D最后生成参数：validateGenerationArgs匹配规范序列 exact JSON 5 tokens [app-server,generate-json-schema,--experimental,--out,value]，TS 4 tokens [...,generate-ts,--out,value]，--out唯一、值非空且不以连字符开头；新增负控 `--out --experimental` 与 `--out --out` 均ineligible；probe **19 PASS**。

- Step28D ACCEPTED（Astra独立复测生成参数两反例拒/合法STAGED/L3/审批/来源/symlink；probe19 PASS/index157）。Step28整体通过，验收范围协议审计与采用机制非真实采用资格；真实CLI/模型/锚点未动。

- Step29A初版：shared readCatalogPages + select refactor（20 PASS）；b0 capture actual catalog batch、replay独立终止/页数、raw row独立投影vs catalog.current/resolve、visible>0、完整/显式null；手handshake probe20 PASS。e0/29B、9b/i7/29C及正式分页变体矩阵待做；真实CLI/模型NOT RUN。

- 29A补充实际b0 catalog-repro变体：known rc0 expected2/actual2；empty-first rc0 expected1/actual1（多页捕获终止独立投影）；other-models rc0 2/2；cycle rc1 MODEL_SELECTION；21 rc1 MODEL_SELECTION。handshake probe20/selection20保持。仍缺全hidden/空/缺cursor/重复冲突等定向矩阵与29B/29C。

- 29A正式定向矩阵：handshake fake CLI支持controlled pages；新 v024-b0-catalog-pages-check **9 PASS**：hidden-then-visible rc0、all-hidden rc1、empty-complete rc1、RPC error rc1、missing cursor rc1、blank cursor rc1、duplicate conflict rc1、exact20 pages rc0、21 pages rc1；连同catalog-repro矩阵known/empty-first/other-models rc0/cycle/21 rc1及selection20/handshake20。待29A验收，29B/C待做。

- 29A复核修：b0 raw row必须id/model trim非空、displayName trim、hidden bool、efforts array（允许空数组，无档位独立断言default无/reasoning缺省、不套live严格选择）；b0顺序消费capturedPages并逐页核对cursor（非find），校验replayIndex===captured count；exact20页要求captured RPC=20，21页readCatalogPages第21前抛page-limit且RPC≤20；新增CatalogSmokeError安全分类 catalog-empty/all-hidden/rpc-error/invalid-cursor/cursor-cycle/page-limit/malformed-row/duplicate-conflict/projection-mismatch/rpc-count-mismatch→failure=`catalog-failed[<category>]`同步StageResult。pages probe增至 **12 PASS**（含no-effort rc0、hidden/empty/RPC错/missing/blank/dup conflict/missing id/blank model/20/21、hidden-then-visible RPC count2）；handshake probe20保持。

- 29A最后：新 b0-projection.mjs resolvedMatchesExpected显式核对id/name/efforts/defaultEffort（无档位必须reasoning缺省），b0使用并补low→high defaultEffort篡改反向负控；hidden filter改r?.hidden防null行TypeError；missing supportedReasoningEfforts在efforts.includes前判defined；null行/missing efforts均归类catalog-failed[malformed-row]。pages probe增至 **15 PASS**。

- 29A ACCEPTED（Astra独立复测默认档位篡改/投影漏行拒projection-mismatch、null/missing efforts→malformed-row、empty-first RPC2、21页RPC20、无档位通过；pages15 PASS/index159）。29B待做。

- 29B初版：e0去掉gpt-6.1-terra/low固定期望；codexCliVersion(bin)替代anchor版本；catalog entries第一条动态id/name/efforts/default；cold resolve断言动态+no-effort reasoning缺省；单模型用合成syntheticDisallowed并注明缺第二真实覆盖；多模型用all[1]反控；zero-visible明确FAIL exit1；新 e0-policy-comparator defaultPolicyMatches + reverse stub测错default/缺失expected/no-effort带reasoning拒；新 v024-e0-policy-fixtures-check：alternate rename/default high rc0 synthetic note、no-efforts rc0、zero visible rc1、multi m2第二真模型、comparator stubs。e0仍在verify-plan BLOCKED，未真实CLI/模型。

- 29B复核修：e0从捕获原始model/list分页独立构造expected（readCatalogPages顺序replay，无captured RPC分类，malformed/conflict/partial nextCursor拒绝，zero visible显式按complete分类；visible raw rows对照catalog.current及resolvedMatchesExpected）；两次cold resolve均独立精确校验；禁用拒绝仅认error.code===MODEL_UNSUPPORTED；synthetic ID循环避让真实碰撞。入口mutant负控：resolve default high→low拒绝、second cold name/default错拒绝、SERVER+switched off message伪装被拒、ensureCalls=0漏热拒绝；fixture另测incomplete missing cursor rc1、原始model名等于旧synthetic时自动_x rc0。e0保持verify-plan BLOCKED。

- 29B最后：e0对同model同签名重复行（同页/跨页）continue去重，不push independent visible；synthetic循环用seen.has避让；probe新增same-page/cross-page duplicate rc0 visible1正控。

- 29B ACCEPTED（Astra复测同页/跨页相同模型去重visible1、冲突拒、synthetic避让hidden模型、错误投影/码伪装/漏热身负控/索引161通过；e0仍BLOCKED）。29C待做。

- 29B ACCEPTED（Astra复测同页/跨页相同模型去重visible1、冲突拒、synthetic seen避让隐藏/真实模型、错误投影/码伪装/漏热身等入口mutant负控；e0继续BLOCKED）。29C待做。

- 29C初版（部分）：live-model-selection增 selectFirstVisibleModel完整行校验/default一致/重复冲突/hidden跳过/全hidden拒/无effort缺省；selection probe24 PASS。i7改readCatalogPages完整分页+selectFirstVisibleModel first visible+TurnBudget2+guardTurnRequests；9b改readCatalogPages+selectFirstVisibleModel+TurnBudget1+guard；9b启动detail去raw UA。真实live仍NOT RUN。尚缺完整fake CLI/入口序列零派发矩阵与预算/失败控制验收。

- 29C进展：compat-fake-cli派生（rollout_path列+文件、prompt COMPAT_OK/PONG1/PONG2、隔离校验放宽），9b --live在隔离fake env下11 PASS（COMPAT_OK、SQLite/DSH group/rollout）；i7 --live在显式fake env下12 PASS（完整 model/list→thread/start→turn/start→thread/resume→turns/list→turn/start、exact PONG1/PONG2、turn count2）。**事故记录**：同shell循环中环境变量只前置到9b命令，首次i7误用默认真实CLI/账号跑了两轮PONG（12 PASS）非本任务授权有效证据；已记录incident，不导auth/不再真实调用，有效fake证据为后续显式env run。selection24 PASS。29C负控fake矩阵/失败控制/段落未完成。

- 29C负控补充：显式fake env下9b/i7 empty-visible与all-hidden均rc1且RPC trace仅initialize+model/list零thread/start/turn/start（step-29c-negative-catalog.log）。仍缺9b/i7入口授权/来源预检（当前仍createIsolatedCodexHome默认auth fallback）及更多分页/失败/预算入口负控，29C未验收。

- 29C入口契约：createIsolatedCodexHome增explicit source override；9b/i7 --live改preflightLiveStart requireAuth（--authorized-by/--budget-turns, DSH_CODEXCLI_PROBE_SOURCE_HOME abs readable, auth regular nonempty, absolute CODEX_BIN executable, 9b tools sqlite3通过），错误rc2无启动；9b TurnBudget min(budget,1), i7 budget实际限制。compat fake修--version在CODEX_HOME guard前。显式fake env正控9b11 PASS/turn1、i7 12 PASS/turn2；budget1 i7 rc1 turn/start1；empty9b/allhidden i7 rc1仅init/modellist；缺authz/缺source auth rc2零启动。

- 29C复核修：i7 budget<2 preflight rc2；expectedSequence动态`model/list × paged.pageCount`保留业务后缀；firstTurnVerified gate仅首轮stop+PONG1才发第二轮；pre-dispatch gate核对firstThreadId/firstTurnId/resume结果/latest completed匹配，second turn/start不满足直接throw不发RPC；首个thread创建后拒replacement thread/start绕过；9b answer必须精确COMPAT_OK。compat fake增syntheticSource marker+显式test root/CODEX_HOME前缀、failTurnsList/mismatchTurnLatest/control.answer/missingCursor。矩阵：9b wrong rc1 FAIL1 turn1；i7 empty-first rc0 PASS12 pages2 turn2；failTurn rc1 turn1；failTurnsList rc1 turn1；mismatch id/status rc1 turn1 gate1；cycle/missingcursor/baddefault rc1仅init/modellist；budget1 rc1 turn1。证据negative-catalog/9b-fake/i7-fake logs。

- 29C最后两项：9b/i7在任何--version前创建隔离probeHome并保存/恢复原env，白名单仅PATH/HOME/USER/LOGNAME/SHELL/LANG/LC/TMPDIR/TEMP/TMP/V024_，设HOME/CODEX_HOME到probeHome后再codexCliVersion；app-server继承同隔离env；cleanup后恢复env。i7预算固定TurnBudget(2)（不随请求budget>2放大），budget<2 preflight rc2零子进程。新v024-live-entry-isolation-check显式逐子进程env夹具 **6 PASS**：9b/i7version+server HOME/CODEX_HOME均隔离、UNRELATED_SECRET未出现在child envKeys；i7 empty-first 2pages/2turns；budget1 rc2零invoke（旧rc1证据标注superseded）；budget3仍只2turn；TurnBudget2第三dispatch throw；failTurnsList仅1thread/1turn。

- 29C收口：9b/i7 codexCliVersion移入try/catch，版本非零或非法版本时probeHome.cleanup()+恢复env再抛出；扩大隔离夹具覆盖四组合：9b/i7 × (versionFail/非法版本) rc1且临时codex-cli-9b-/i7-目录均无遗留；9b self-test旧标签改`the answer carried the exact requested text`并新增non-empty wrong answer self-test拒绝；CODEX-UPGRADE同步显式 --live --authorized-by/--budget-turns、source/abs CODEX_BIN、无默认auth回落、version前隔离环境。isolation fixture全部PASS。

- 29C ACCEPTED / Step29整体验收通过（Astra复测version失败4场景无auth残留、9b self-test rc0空/错正文负控、i7预算不足rc2零启动/正常两轮、docs/index163/diff-check；事故两轮独立披露不计验收）。e0调度/upgrade:check --live仍BLOCKED。下一步Step30。

- Step30A初版：共享dsh-runtime-source.mjs配对解析（realpath/安装归属/modules marker/版本exact）；check-versions --host与v020实际入口改调用并打印canonical身份；v024-dsh-source-check 12 PASS（A+A/仅bin/中文空格symlink通过，同版A+B/仅B根无自有bin/孤立D bin/错版本/缺入口拒，实际两入口A+B无headless/检查且A+A身份一致）。ASAR仍保留旧check-versions fallback待补；30B/30C待做。

- 30A复核修：resolver不再以目录包含判同源，解析实际 wrapper entry（Desktop已知dsh-purge wrapper/resources/app[.asar]/app.asar.unpacked/app dsh；其它shell仅单一静态exec绝对target可递归；未知wrapper拒），从实际entry realpath/virtual nearestModules推导root，要求等于显式installRoot；modules symlink realpath归B拒A；require dsh+dsh-llm package versions全部与launcher exact一致；expected baseline check-versions传入；v020删resolver后重复--version spawn，统一使用resolver version/dsh/dsh-llm；check-versions去掉.asar旧fallback并支持virtual ASAR installed read。fixture18 PASS：nested nested/bin+outer拒、wrapper exec B拒、A modules→B拒、合法Desktop分离launcher app/dsh正控、ASAR虚拟正控+错根拒、原矩阵/A+B实际入口拒绝/A+A身份一致。

- 30A复核2：wrapper不再凭marker/无exec shell当叶；Desktop必须known entry assignment + 唯一exec模板（executable/entry/$@，拒注释+exec B）；普通shell仅单一静态绝对exec可递归，未知无exec直接调用B拒unprovable-entry；ASAR组件匹配仅精确`.asar` segment，不把asar.unpacked当归档；packageInfo分别realpath dsh与dsh-llm package.json并要求各自在proved installRoot/node_modules/@deepseek-ai/<name>内，输出packageOrigins；两入口log补entryRealpath。probe21 PASS（新增shell无exec调B拒、仅dsh-llm symlink到B拒、marker伪注释exec B拒；Desktop/ASAR/unpacked兼容逻辑、原矩阵保持）。

- 30A最后ASAR：check-versions不再indexOf .asar，直接复用resolver runtimeSource.asar{archive,inner}/PACKED；Desktop wrapper区分shell `[ -f "$entry" ]`模板（仅existsSync真实文件）与direct virtual模板（virtualExists）；ASAR+unpacked+app/dsh共存时shell选unpacked，fake executable实收entry与resolver一致且unpacked root接受、声明app.asar root拒；unpacked only由resolver/check-versions --host正常输出无ENOENT；direct虚拟ASAR正控保持。nested夹具改真实内嵌。probe24 PASS。

- 30A最后direct模板：无-f known wrapper必须唯一静态entry=赋值，展开$resources后必须等于三个允许Desktop cli路径之一且virtualExists；不遍历布局；多/未知赋值拒。共存app.asar+unpacked+app/dsh且direct模板明确entry app/dsh：fake argv收到app/dsh cli.js与resolver entry/root一致，app/dsh root接受，声明app.asar root拒mixed-source；带-f模板仍按真实FS选unpacked。probe26 PASS。

- 30A ACCEPTED（Astra核对26 PASS并独立复验三布局共存direct赋值app/dsh与fake argv一致、错ASAR根拒、unpacked正确；30B下步）。

- 30B初版：tarballDeclarations扩展同一次解包输出declarations+required runtime原始字节SHA256；检查实际tar runtime每文件逐项等于verified-compat installedRuntimeFiles（不等/缺文件FAIL）；checkV020Dependencies在WANT_HOST非ASAR目标安装root实际dynamic import storage-domain、typert-protocol、zod，验证defineDomain/domainTable最小注册、Remote/RemoteError/TypertRemoteService导出及RemoteError构造、zod schema parse，并记录实际packageJson/entry来源；ASAR标记behavior NOT_RUN。真实离线check-versions --offline rc0 version guard ok（12包/25 paths runtime digest通过）；合成目标host复制all @deepseek-ai+zod+最小marker dsh packages，check-versions --host rc0 version guard ok，runtime dependencies behavior PASS记录三package/entry真实路径。尚未固化完整30B负控脚本（安装漂移/strict、同步篡改、metadata-only/缺导出/降版等）及文档，待评审。

- 30B复核前夹具：新v024-runtime-guard-check **10 PASS**：base offline同tar声明+runtime digest通过；manifest runtime hash篡改但tar不变FAIL；合成完整目标host实际加载/使用三依赖PASS打印origins；installed单独drift默认rc0 informational/strict rc1；缺storage关键导出FAIL；storage metadata-only无entry FAIL；typert metadata-only FAIL；zod metadata-only FAIL；storage降版FAIL；缺必需cordis lib FAIL。真实host未启动（合成root从repo node_modules复制+最小marker）。

- 30B复核修：runtime manifest完整性移出WANT_HOST（installedRuntimeFiles缺失/keyset不符/缺文件/额外键/摘要格式均FAIL）；依赖加载改目标cwd子进程真实ESM import.meta.resolve(package name)+dynamic import，各entry realpath必须位于target host install root内，真实exports解析，storage/zod/typert最小使用且调用Remote decorator；fixture依赖路径从createRequire当前项目解析不再硬编码；新增missing runtime record、删除storage exports根subpath保留其他、zod symlink回repo、Remote导出调用抛错四负控；probe14 PASS。

- 30B最后：target子进程真实调用 Remote({resources:{session:reader}})，手动以public instance method context(name=read/private=false/static=false/addInitializer)应用装饰器，执行initializer，然后 remoteMethods(instance)验证method=read且resources.session读取器生效；fixture负控改工厂返回function但应用时抛错，确被active apply捕获；更新check-versions头注释去掉rc.1/rc.2与直接运行即严格旧说法；probe14 PASS。

- 30B ACCEPTED（Astra核对14 PASS并独立合成宿主依赖加载/Remote注册、装饰器应用抛错/exports/仓库串用/缺runtime清单拒绝；头部说明修正；ASAR行为NOT_RUN不计通过；30C下步）。

- 30C初版（未验收）：check-versions/v020加--candidate-host/--expected-version/--install-dir显式解析与冲突/缺失/重复/相对路径/缺DSH_BIN预检rc2；候选走共享resolver expectedVersion显式并标CANDIDATE not formal approval；v020跳过正式baseline版本相等，check-versions跳过harness baseline断言并输出candidate separation；四项参数预检已实测rc2。尚未C+C非基线合成正控/formal隔离/不变断言/fixture/评审。

- 30C进展：合成C+C host（复制@deepseek-ai+zod，dsh/dsh-llm/agent-preset/base/headless版本改0.3.0-rc.5，launcher rc.5）v020 --candidate-host --expected-version 0.3.0-rc.5 --install-dir合成root，显式unset继承DSH_INSTALL_DIR：输出CANDIDATE source version rc.5并继续进入现有合成setup（fake dsh runner exit0；后续真实子agent断言因合成无真实运行FAIL/rc1，未当正式通过）；证明候选非基线能过同源/版本门进入setup，fixture结果不批准采用。未真实host/CLI/model。仍缺formal C+C拒绝、check-versions候选正控、immutable snapshot断言、可执行夹具/评审。

- 30C进展：runtime-guard portable fixture增3 candidate assertions（总18项）：合成C+C版本改rc.5/launcher rc.5，v020 --candidate-host --expected-version rc.5 --install-dir host → 输出CANDIDATE source version rc.5+CANDIDATE runtime并实际进入合成setup（fake isolated runtime status0）；formal v020同host rc.5在resolver版本绑定前拒version-mismatch且无setup；候选运行前后 verified-compat.json/probe anchor/package.json bytes不变。v020日志candidate basename not baseline。未真实host/CLI/model。

- 30C评审：CHANGES REQUESTED（Astra复验check-versions rc.4候选rc0、rc.5候选rc1、rc.5 formal rc1；候选差异须分级而非直接沿用正式相等：dsh-llm installedVersion、tarball spec仍对照清单该not候选、engines下界差异等PASS_WITH_REVIEW逐项记录/adoptionEligible=false；实际runtime drift候选逐项REVIEW strict仍FAIL；缺必需包/入口/导出/加载关键行为必须FAIL；现有候选夹具日志含22 FAILED仅证进入setup不证集成成功，应核验明确PASS行+假launcher headless记录及模拟业务失败非零；结果source来自实际证据fixture/real/unknown；最小矩阵及文档识别→比较→评审→联测→采用）。未完成，30C不ACCEPTED。

- 30C部分修：check-versions候选差异分级candidateDifferences（harness/pkg installed版本与baseline差、runtime字节drift、engines lower bound差）→ rc0仅输出`CANDIDATE REVIEW {source,expected,actual,differences,formalCompatibility:false,adoptionEligible:false}`；reviewedTarball.spec固定entry.installedVersion不用候选；硬失败仍problems。fixture新增check-versions候选C rc.5输出CANDIDATE REVIEW/source fixture/differences dsh-llm+engines/adoption false正控；修复fixture shallow clone损坏storage exports；v020 candidate明确PASS行核验；总19项PASS（内嵌v020后续业务FAIL仍存在，不当作集成成功）。仍缺headless实际调用trace、结构化StageResult、docs、错误/混源零headless全矩阵待评审。

- 30C证据修：v020 candidate输出CANDIDATE EVIDENCE JSON（source由DSH_UPGRADE_FIXTURE决定fixture/unknown、expected/actual、root、differences、formalCompatibility:false、adoptionEligible:false），不再固定自评evaluation fixture；fake launcher记录每次args/pid到trace，fixture核验13次实际headless调用args（--profile headless --patch），均version rc.5；模拟host业务失败flag让launcher exit7，candidate v020子进程非零/FAIL且无ALL PASS，不采用；check-versions candidate REVIEW输出differences包含dsh/dsh-llm/engines且adoptionEligiblefalse/source fixture。top fixture全PASS（内嵌v020后续真实断言仍FAIL为fixture预期，候选集成成功未宣称）。

- 30C最后：checkV020Dependencies候选模式installed > local且合法parse→candidateDifferences REVIEW（同步升级storage-domain/typert rc5经behavior PASS后记REVIEW），降版/非法/缺件/加载失败仍problems；v020最终新增`CANDIDATE FINAL` JSON status PASS_WITH_REVIEW/FAIL、source actual、expected/actual、failures、formalCompatibility:false/adoptionEligible:false；fixture fake launcher改为--version始终成功，failFlag仅headless exit7，失败负控断言新增headless13、明确FAIL isolated行、FINAL status FAIL、非零无ALL PASS；docs/CODEX-UPGRADE新增识别→比较→评审→联测→采用。fixture candidate含storage/typert rc5升级REVIEW断言top PASS。

- 30C最后原12包版本分级：installed vs entry.installedVersion不等时须candidate且installed/baseline均合法parse且installed>baseline才REVIEW，否则hard problem；新增fixture负控dsh-settings缺version FAIL、dsh-session降rc.3 FAIL；候选storage/typert合法升级REVIEW正控保持；top fixture PASS。

- 30C ACCEPTED / Step30整体通过（Astra独立合成rc.5：dsh-settings缺version rc1硬失败、降rc3 rc1硬失败、升rc5 rc0 REVIEW；核对业务失败/13 headless调用/正式拒绝/docs；验收仅门禁机制不代表批准采用；真实host/model/ASAR behavior NOT_RUN）。下一步Step31只读设计原型。

- Step31 R2只读原型：新 v024-r2-readonly-prototype.mjs（不接生产/无写接口）四纯函数inspectFixedTool/eligibleModels/inspectSelection/previewSelection+ownerReadOnlyView；文档勘误运行时有效行/auto受父档继承不保证目录默认/未来并发proof绑定身份原配置层范围目录来源代次/当前协议DTO拒空efforts记录未来差距。probe **17 PASS**：实际patch固定行契约、缺/重复/身份/注册/动态配置拒；models scope交集/hidden/synthetic/empty/partial/stale/failed/source变化；auto键不存在合法/非法档/disabled、无档位纯策略auto且标协议gap；preview保留兼容显式/不兼容不改并提示确认auto/auto删键/哨兵保留；owner3读，nonowner/缺身份0调用；初读重复读深等零写。无生产改动，版本仍0.2.3/engines rc4，真实模型NOT RUN。

- Step31 R2原型复核修：inspectFixedTool要求registration.registeredRoutes含{provider codex-cli-agent,mode agent}（Agento-only/dual正控、空/Work-only/未重载/未注册拒）；eligibleModels要求status===ready+fresh+complete+同source/generation，并仅纳入非空efforts且defaultEffort声明合法行（空effort/缺default不再可信候选），未来无档位仅auto改由独立纯策略候选输入验证；ownerReadOnlyView改接收loaders函数，先owner后调用（拒绝时真实计数器零），补forged owner零读；增加runtime用户覆盖行正控返回effective override非模板。prototype **19 PASS**。

- Step31 R2最后范围透传：ownerReadOnlyView直接传loaders.models不再`??[]`；undefined缺省合法/[]不限/null invalid-model-scope；入口负控owner models:null拒且snapshot只读1次；probe20 PASS。

- Step31 ACCEPTED（Astra复验只读原型20 PASS、models null/undefined/[]、Agent/dual/Work/zero与零读取/矛盾状态/空档位拒；验收仅设计与只读原型不批准写功能/升级，8R-C2/02独立）。进入最终Step32。

- Step32 R3文档最终化（仅docs）：ROADMAP重写当前能力(0.2.3)/0.2.4规划未实施/探索(路由开关、任务查找继续、Fast待核不等同effort、显式派发不伪造/越权/改送、会话页展示先于修改不公开Agent/不反写、归档清理独立)；历史指向CHANGELOG。KNOWN-ISSUES核对三类对象；README中英/DETAIL无0.2.4已实现宣称、live/full BLOCKED边界仍准确；CHANGELOG不虚构版本；CODEX-UPGRADE 28-30边界一致。主checkout用户ROADMAP草稿未覆盖，仅worktree变更由维护者决定。本地链接missing[]，git diff --check通过；无生产/版本/引擎/兼容/锚点/lib改动。Step32待最终评审核对；整体收尾仍列8R-C2/02 OPEN、08b待产品、R2仅设计只读、真实采用/验证NOT RUN、事故和异常提交保留。

- Step32文案修：DETAIL去掉reply token-by-token改成功终态后发布正文/Work缓冲进度/Agent等终态选final；ROADMAP Work改“普通对话（成功终态后发布正文）”、设置页改“管理模型范围，查看路由配置及实际注册状态”；KNOWN-ISSUES KI-001删除v0.2.0 Phase0需明确策略/当前决定限v0.1.x的过期未来时态，改当前维持分组不自动归档删除不伪造原生身份，历史观察保留。

- Step32/R3 ACCEPTED（Astra独立复核三处文案、41本地链接、diff-check；版本0.2.3/engines^0.3.0-rc.4不变，主checkout三行草稿保留）。计划内设计与文档审阅收尾完成；整体边界：8R-C2/02 OPEN/BLOCKED、08b待产品、R2仅设计只读、正式升级采用/完整发布验证/人工走查NOT RUN、i7误调用及e9abc98保留披露不计验收。

- 33A 8R-C2离线证据判定器：新 probe/scripts/lib/cutover-evidence.mjs associateCdpWrites(context/session+requestId防碰撞；无上下文/无receipt/payload不明→UNKNOWN不当零写) + assessCutoverEvidence（包digests/timeline/config/markers完整性；new zero-write containment与显式edit分离；旧写/重认证/internal widen-restore即使final同→MIXED_VERSION_RISK OPEN/gate BLOCKED；external身份独立归因；retirement+drain+reject+scope+explicit confirmed edit才PASS；rollback无重新确认write policy BLOCKED）。新 v024-cutover-evidence-check 13 PASS合成历史回放；CUTOVER-RUNBOOK补字段/规则/UNKNOWN与机制边界。仅判定器有效，不证明宿主清退机制/不关闭33B。无浏览器/真实host/model。

- 33A补：browser-cdp-smoke内联timeline解析器同步key=`${sessionId/contextId}:${requestId}`、response同key、保存requestId用于getResponseBody；无context/id写入/无receipt或payload不能归因写进入unknownWrites，assertTimeline遇unknownWrites即throw不当零写。未运行浏览器（仍NOT RUN）。

- 33A复核修：digest 64hex/markers/config完整；zeroWrite flags+containment PASS列入PASS；retirement时间先于new edit；config/token变化须对应edit回执；成功write缺generation/unknownWrites/unreceipted/missing markers/digest UNKNOWN；不从输入controlledCutoverGate决定输出；CDP missing requestId返回unknown、offline入口消费unknownWrites、无receipt UNKNOWN；old outcome rejected而config未变作为清退证据（ok→OPEN，不抹掉new containment PASS）；temp widen-restore只按有序普通new mutation responseModels [a]->[]->[a]识别，特殊kind或输入标记不再当真；external identity/from/to/operationId与final一致归因；browser restart检查unknownWrites===0。probe增至25 PASS；未运行浏览器/host/model。

- 33A最后收口：所有mutate必须明确outcome ok/rejected否则UNKNOWN；new ok要求非空合法ops/path/value、requestModels与ops value及responseModels一致、confirmed布尔；refreshToken前后链须由newOk/external逐笔Before->After解释；retirement必须存在退役后old outcome rejected且configChanged!==true的实际记录（boolean不足）；external operationId唯一、previous.to===next.from、首from=initial、末to=final且refreshToken链一致；CDP重复同session+requestId不覆盖（记duplicate unknown），parseTimelineForOffline(null) UNKNOWN；任何risk（含external不一致）mixed OPEN。probe35 PASS（实际退役→old拒绝→新版[a]->[b]正控+结果/ops/请求回执/refreshToken/旧拒绝时序/重复关联/external断链负控）。

- 33A最终修：old rejected必须configChanged===false否则UNKNOWN、有效时间且retired≤rejected≤new explicit edit；new edit仅接受数组ops中唯一明确set+精确models路径+数组值，与requestModels/responseModels一致，删除回退；非数组ops不TypeError归UNKNOWN（含broken op/仅refreshToken op负控）；token链从initial逐笔推进并总是核对提供的中间Before/After，initial/final均T1但回执T1→T2 UNKNOWN，T1→T2证据完整PASS；parseTimelineForOffline不再将收到响应推定new成功，缺可信身份/回执保持UNKNOWN。probe43 PASS。

- 33A最后两假绿：new edit timestamp必须有效日期否则UNKNOWN；ops必须length===1且仅唯一set models数组操作，追加broken或未证明refreshToken op均UNKNOWN；probe46 PASS。

- 33A ACCEPTED（Astra复跑46 PASS+三变异非法时间/broken追加/未证明refreshToken写入拒；仅离线证据判定器不证明实际换版安全）。下一步34A只读纯策略；33B清退机制继续审查发布门BLOCKED。

- 34A初版：新增生产纯策略src/delegation-defaults-policy.ts（构建lib/delegation-defaults-policy.js）：inspectEffectiveFixedTool运行时行+registration(active/reloaded/toolRegistered/preset/agent route)/动态字段拒；deriveDelegationCandidates复用parseRemoteCatalogView/catalogSets真实DTO visibleRows/confirmedIds/sameCatalogEvidence，ready+complete+fresh无failure、非法/空efforts/default/重复ID拒；models undefined/[]/partial/empty/null/invalid区分；inspectSelection auto缺键/合法非法档/disabled/unconfigured；preview keep兼容不兼容提示auto不改输入/explicit/auto删key保留哨兵；combined read-only view；无Remote/UI/write/configEditor/index编辑。新probe38 PASS；tsc0；旧catalog client20 PASS；Step31原型20 PASS。

- 34A复核修：inspectEffectiveFixedTool先按固定ID筛选唯一（无关工具共存、同ID重复拒）不再因无关行误报重复；options深拷贝；combination只读视图只用已核验tool.options不再接受独立agentOptions；deriveCandidates要求当前及previous DTO trusted（ready+complete+fresh无failure+真实routeState registered含codex-cli-agent/agent），previous failure即使同代也拒；preview changedKeys只比model/reasoningEffort键存在及值，同模型keep []、auto删除报reasoningEffort；probe负控默认完整合法DTO并分别命中route-registration/evidence change，有效route变化registered对齐；真实DTO/选择/预览/输入冻结保持。probe45 PASS；build/tsc rc0；settings catalog20/Step31 prototype20回归；无Remote/UI/write；33B BLOCKED。

- 34B-1证据来源审查：记录公开接口（configEditor/Loader/Fiber/tools/subagents/preset/routeState/catalog）能证明configured/active却无公开API将具体ToolDefinition绑定到exact Loader entry+config generation；tools.get同名/active Fiber/effectiveConfig不足。新src/delegation-runtime-evidence.ts纯适配器（不加载服务/无宿主依赖）：唯一固定行身份、实际raw/effective业务字段、禁用/动态拒；lifecycle ACTIVE+raw/effective一致才active；tool/spawn/preset/route逐层验证；preset broken/error/missing拒；Agent/dual route facts通过但仍返回tool-registration-origin-unverified/registrationVerified:false；mid-read uid/fiberGeneration/catalog证据变化discard；重复读deep-equal零写。probe26 PASS；tsc0；34A45保持；仅静态/合成无宿主/CLI/model/browser；34B-2与写入口冻结，33B BLOCKED。

- 34B-1复核修：normalizeRuntimeEntry映射Cordis数值FiberState0..5/uid number|null/inertia transitional；fiberGeneration非公开字段仅可 caller observation token；preset broken非空字符串按故障且不透传诊断；ACTIVE须无inertia且rawConfig/effectiveConfig完整深等（含maxTokens）才有效；repeated read必须uid+catalog证据存在并比较entry identity/disabled/lifecycle/raw+effective/tool/spawn/preset/route/catalog，缺身份不得两边undefined判稳定，before catalog证据当前缺discard。probe增至42 PASS；tsc0。

- 34B-1复核修：normalizeRuntimeEntry映射Cordis数值FiberState0..5/uid number|null/inertia transitional；fiberGeneration非公开字段仅caller observation token；preset broken非空字符串按故障且不转发诊断；ACTIVE须无inertia且rawConfig/effectiveConfig完整深等（含maxTokens）才有效；repeated read必须uid+catalog证据存在并比较entry identity/disabled/lifecycle/raw+effective/tool/spawn/preset/route/catalog，缺身份不得两边undefined判稳定，before catalog证据当前缺discard。probe增至42 PASS；tsc0。

- 34B-1最后：normalizeRuntimeEntry对rawConfig/effectiveConfig structuredClone独立快照（首读后原对象改m2不污染首读）；配置及repeated-read比较改node:util isDeepStrictEqual键序无关（reorder配置仍active）；beforeToken.uid支持number|string|null；审查记录补Cordis4.2.1/Loader1.2.1/DSH0.3.0-rc.4；probe44 PASS。

- 34A ACCEPTED（生产纯策略45 PASS + Astra独立复跑；真实DTO routeState/tools源码/深拷贝/changedKeys全部关闭；仅只读无写）。34B-1 ACCEPTED（证据来源审查+纯适配器44 PASS、34A45保持；公开接口不足保持registrationVerified:false；无Remote/UI/write/host/model；下一步34B-2 owner-only只读Remote，33B仍BLOCKED）。

- 34B-2初版：新src/delegation-defaults-remote.ts owner-only只读Remote codexCliDelegationDefaults read；constructor单实例/cleanup；authorize先于witness：正证明peer.principal.kind=owner+service/ns/method/read+args为空/未abort（含peer.signal）；await witness后复核同invocation/peerId/授权/abort；witness throw原始错误不泄露仅sanitized unavailable；DTO仅protocolVersion/availability unverified/reason/configured/active/registrationVerified:false/candidates[]，不转raw/effective config/tool origin/diagnostics/errors；沿用34B-1永registrationVerified:false。新probe14 PASS（真Gateway owner/invalid args/wrong method/guest/policy guest/direct无invocation/abort/getter secret错误脱敏/async中principal→guest拒/async abort拒/拒绝零读）。build+tsc0；无index.ts接线/UI/write/configEditor；无真实host/model；33B BLOCKED。

- 34B-2复核修：Remote输出固定安全reason白名单safeReason（未知lifecycle/哨兵→runtime-evidence-unavailable，configured/active按安全分类）；整个evidence解析含runtime getter throw纳入try/catch→sanitized unavailable无RAW_CONFIG_SENTINEL；peerId必须非空trim string前后验证，missing/blank拒且zero witness read；await witness改cancellable同时监听调用signal/invocation.signal/peer.signal，取消立即以固定消息ABORT_ERR拒绝并清理监听、late结果消费不重试；新增duplicate同Context拒/fiber dispose后旧实例close不可服务/新context可注册。probe23 PASS；tsc0；未生产接线/UI/write；33B BLOCKED。

- 34B-2最后竞态：cancellable改为接受factory，在安装abort监听并确认未abort后同步调用factory；read在factory内再次authorize校验同invocation/peerId后立即调用witness，移除Promise.resolve().then微任务窗口；async完成后复核/迟到结果消费/不重试保持。probe改真实peer AbortController.abort（非手dispatch），新增authorized read witness once与queueMicrotask abort racing安全拒，25 PASS；tsc0。

- 34B-2 ACCEPTED（Astra复跑25 PASS并22组撤权/取消时序组合，其中6组在witness启动前零违规读取；下一步34B-3实际witness采集/生产只读接线，33B BLOCKED/UI/写冻结）。

- 34B-3初版：新src/delegation-defaults-witness.ts公开服务只读采集（loader/configEditor地址唯一、normalizeRuntimeEntry深拷贝、tools.get/subagents.getProvider、catalog/route/models可信、授权guard后捕获、两次preset.resolve+超时、第二快照assertSame+models/catalog变化discard、late result abort）；Remote witness接受authorized guard透传，新增固定见证失败原因白名单；index.ts apply同能力注册处lazy闭包new DelegationDefaultsRemote(ctx,guard=>collect...)，不立即读取/不ensureServer/不refresh；注册能力缺失不影响原行为。新wiring probe12 PASS覆盖collector/Remote/降级/并发/取消/超时/零写；34B2 Remote25保持；tsc0。尚未真实production apply+Gateway运行夹具（当前仅源码接线断言+合成collector），待补/评审。

- 34B-3复核修：entriesOf安全展开Generator/Iterable；capture保留entry/fiber对象身份、route深拷贝并校验visibleRows非空完整合法/routes/默认档/重复ID/models非空trim唯一；第二次preset前重取agentPresets服务并要求同对象；证据变化/服务变更返回空runtime+固定failureReason不再发布首次configured/active；waitPreset timer先声明防TDZ；Remote传组合AbortSignal给collector guard并监听调用/peer/invocation取消；runtime/failureReason读取与DTO投影全try/catch脱敏；failureReason固定枚举时configured/active=false。wiring probe增至18 PASS含generator、Entry替换、route原地变更、preset服务移除、blank models、撤销AbortError、failureReason getter SENSITIVE脱敏。仍待补真实production apply+Gateway运行夹具；34B2 25 PASS/tsc0。

- 34B-3再修：service(ctx,name) prioritizes ctx.get公开接口（plain fixture fallback property）；preset通过ctx.inject(['agentPresets'])可选生命周期tracker维护active/generation（fallback get观察变化），二次resolve前后generation必须相同；capture改用deriveDelegationCandidates+parseRemoteCatalogView严格routes/routeState/visibleRows/models准入（routeState required displayName等真实DTO），stable missing/dup首读直接返回不调用preset（dup归一化同id由adapter拒绝）；Remote safeReason转发checked.configured/active不再从字符串表猜状态；数据变化返回空runtime failure。probe18 PASS（generator/identity/route mutation/preset service removal通过services.get/blank model/TDZ/failureReason getter脱敏），Remote25/tsc0。**尚未完成**真实production apply+Gateway+合成公开Service/假CLI运行夹具与卸载重apply/预热差值断言。

- 34B-3再修tracker：export createPresetLifecycleTracker(ctx)可选ctx.inject一次（apply创建并ctx.effect cleanup，随插件卸载销毁；不阻塞激活、不每读新建）；collect接受外部tracker，在第二resolve前/final发布前均复核同generation且服务存在；waitPreset成功回调先if(done)再try读取id/broken，getter抛错固定降级零unhandledRejection。probe增至20 PASS（getter抛错unhandled0、第二resolve期间服务消失不发布）；Remote25 PASS/tsc0；index172。**仍未补完**真实production apply+Gateway运行夹具（Agent-only正控/Work-only+零路由降级/权限零见证/预热后零CLI增量/卸载重apply），当前仅源码接线+collector/Remote测试，不声称34B-3验收。

- 34B-3生产夹具部分：扩展现有v024-catalog-remote-wiring-check（真实production apply/Gateway/fake CLI已有臂）：Work-only apply新DelegationDefaultsRemote lazy注册且可选服务缺失安全降级runtime-services-missing、读前后CLI零增量；零路由same降级且零CLI；插件卸载旧Remote不可服务（Gateway unavailable）；同宿主重挂新Remote恢复降级入口。probe24 PASS。**未完成**：Agent-only真实Cordis Service正控、guest/缺身份零见证读取、预热后新Remote重复读零增量、preset挂起取消/卸载迟到不发布。整体34B-3尚未验收；33B BLOCKED。

- 34B-3生产接线夹具补齐：扩展真实v024-catalog-remote-wiring-check（生产apply+Gateway+隔离fake CLI）；合成真实Cordis Service子类Loader/Editor/Tools/Subagents/Presets（非plain provide）；Agent-only正控owner首读configured/active=true但registrationVerified:false无候选，真实两快照+两preset resolve计数；guest获显式delegation read policy仍服务内拒且全witness getter计数零；owner重复读CLI增量零；pending preset真实peer AbortController abort立即拒绝、late resolve不第二快照/不增resolve；fiber.dispose旧Remote不可服务、同宿主reload+warm新adapter后fresh Remote正常unverified恢复；Work-only/零路由降级与CLI零增量、Work卸载重挂、zero fake-clock等既有臂保持。production wiring probe **31 PASS**；collector wiring20 PASS/Remote25 PASS/34A policy45保持/tsc0；无真实host/model/browser/UI/write；version0.2.3/engines rc4；33B BLOCKED。

- 34B-3 ACCEPTED（生产apply真实Cordis Service子类/Gateway owner只读正控、guest零读取、预热后重复读零CLI、pending preset取消late不发布、卸载重挂、Work/零路由降级；31 PASS+相关回归；registrationVerified:false/candidates[]；不改UI/写/版本/基线；33B继续BLOCKED）。下一步33B旧写者清退机制可行性审查。

- 33B可行性审查完成（非解除发布门）：记录DSH0.3.0-rc.4静态证据链Gateway owner绕过non-owner政策/RemoteAccess仅限非owner/settings update-replace-mutate共用写且expectedRevision可选/commit无client generation/持久化锁只串行不证版本/client lifecycle与浏览器Desktop认证撤销重连不等价；结论插件自身无法证明旧owner页面重连重认证后不能generic mutate，宿主须提供停写屏障+排空证据+可信写者识别+提交前identity/generation复核+保留外部编辑/models[]/回滚重确认。CUTOVER-RUNBOOK补机制准入/阻断原因；33B审查完成但宿主机制未交付，8R-C2/02继续OPEN/BLOCKED，无生产代码/宿主/浏览器/写/模型操作。

- 33B ACCEPTED（Astra核对审查记录/Runbook一致：审查完成不代表发布门解除；宿主清退机制NOT DELIVERED、混合版本风险OPEN、受控换版BLOCKED；34A/34B-1~3只读能力已验收；R2写/UI/版本冻结。下一授权范围收口）。
