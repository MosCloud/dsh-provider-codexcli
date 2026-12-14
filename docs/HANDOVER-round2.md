# 交接：`dsh-provider-codexcli` 的缺陷修复（第二轮）

写给接手的人。你不需要重读全部历史，这份文档自带上下文。

---

## 1. 这个仓库是什么

把本地 `codex` CLI 的 app-server 当作模型后端，通过 JSON-RPC over stdio 接进 DeepSeek Harness（DSH）。DSH 侧只看到答案，看不到 Codex 执行的命令。

```
src/adapter.ts      协议与线程状态机（runTurn / bindThread / turnText / startTurn）
src/appserver.ts    子进程生命周期、stderr、RPC 超时
src/catalog.ts      模型目录 + TTL 缓存
src/bindings.ts     绑定持久化（原子写、版本字段、7 天过期）
src/index.ts        配置 schema、路由注册、服务注入
client.js           手写设置面板（非构建产物，1243 行）
probe/scripts/      58 个探针，其中 21 个是门禁
scripts/verify.mjs  门禁编排
```

**六条设计约定**（本轮修复都在其中，没有推翻）：适配器不碰文件系统、持久化经 `runtime` 回调；绑定是会话级的；载荷生成晚于线程解析；一个 DSH 会话 = 一个 codex thread；失败方向要安全；线程级设置只能在线程创建或重挂载时刷新。

**第六条已被实测推翻**——见第 5 节。

---

## 2. 背景：两轮评审

**第一轮**（外部只读评审）给出 8 条缺陷，我逐条实测核实，全部成立：

| 条目 | 状态 |
|---|---|
| P0-1 通知订阅晚于 `turn/start` → 快回合丢首帧、假死 180 秒 | ✅ 已修 |
| P0-2 绑定计数单位 ≠ CLI item 单位 → rebuild + 重启后重发历史 | ⬜ 未做 |
| P0-3 策略收紧要等下次重挂载 | ⬜ 未做，方案已由实测确定 |
| P1-4 `codexBin` 空串打死路由 | ✅ 已修 |
| P1-5 `hiddenNote` 两字典各写两遍、英文里是中文 | ✅ 已修 |
| P1-6 出厂 patch 是 10/8，schema 与文档是 60/32 | ✅ 已修 |
| P1-7 绑定契约"写 6 个、读 4 个" | ⬜ 未做（与 P0-2 同契约） |
| P2-8 无 CLI 版本闸 / 门禁不读已提交 schema / catalog 读日志 | ⬜ 未做 |

**第二轮**（用户转述，针对我的修复）提出更严格的要求，分成四大项、约 25 条。**我只完成了第一项**，第二至四项全部未动——那就是你的任务。

---

## 3. 当前状态

```
main，21 个提交，HEAD 3212fff，工作树干净
npm run verify：21 步，20 绿 1 红
```

**唯一红的是 `version guard`**，原因是环境漂移，不是代码：见第 6 节。

### 本轮已完成的提交

| commit | 内容 |
|---|---|
| `86a411d` | 出厂默认值 10/8 → 60/32；新增 `scripts/check-defaults.mjs` |
| `dbd0140` | 空串归一（客户端发 `unset`、宿主 `trim() \|\| 'codex'`）；字典去重；新增 `scripts/check-locale.mjs` 与 `probe/scripts/i0-empty-config-check.mjs` |
| `6db843b` | 订阅前置 + 按 `threadId` 缓冲 + `turn.id` 对齐 |
| `0dcc9d1` | 迟到 delta 不再拼进答案 |
| `abbab85` | `lastActivity` 移到线程过滤之后；`settled`；空文本 + `aborted` 报中断而非 `EMPTY_RESPONSE` |
| `4fd6a76` | 一条注释（多 item 时 `item/completed` 是自愈路径） |
| `3212fff` | **P0-1 收口**：监听器泄漏、看门狗、严格 `turn.id`、`done` 合并、五个夹具补 `turn.id`、`scripts/lib/asar.mjs` |

### P0-1 收口的具体内容（`3212fff`）

- 订阅移进 `try`：`startTurn` 拒绝、abort、畸形响应、bookkeeping 抛错都不再留下监听器
- `belongsToTurn()`：只认本线程的 turn 级帧 + `transport/closed`；**无 `threadId` 的广播一律忽略**（`account/rateLimits/updated`、`fs/changed`、`configWarning`、`skills/changed`）
- 接收层与 dispatch 层都要求 `completed?.id === activeTurnId`
- `settled` + `finished` 合并为 `done`；`currentTurn=''` 哨兵换成不可变的 `activeTurnId`
- 五个夹具（`9c`/`9d`/`9e`/`f0`/`h0`）的 `turn/completed` 补上 `id` 与 `items`——它们原来靠 fail-open 才能绿
- `scripts/lib/asar.mjs`：读 `app.asar` 内文件

`probe/scripts/p0-lost-frame-check.mjs` 现在 10 个场景、14 条断言，每条都对着修复前的代码看过它红。

---

## 4. 你的任务

用户给的四大项。**逐条都要做**，不要挑。

### 第二项：P0-2 + P1-7，一次 v1→v2 格式升级

1. **不要**把 `thread/turns/list` 的 `userMessage` item 数写回 `sentUserMessages`。前者是 CLI turn/item 数，后者是 DSH message 下标；rebuild 整段 transcript、append 多条 fresh message 都会让单位失配。可保留 DSH 侧计数，但必须明确单位，不能再被 CLI item 数覆盖。
2. **不要**只存"最后发送文本的 hash"——抓不到更早消息被编辑、assistant 被替换、压缩但末文本相同。v2 至少要有：`threadId`、`frontierMessageCount`（DSH messages 下标）、`frontierDigest`（边界前完整 canonical transcript 的摘要，含角色、全部内容块及 `foldSystem`/base instructions）、`lastAnswerDigest`、可选 `lastTurnId`。下轮先验证当前历史前缀等于 `frontierDigest`，再验证上轮 assistant 等于 `lastAnswerDigest`，且其后新增部分只有新的 user 输入；任何不匹配、无新 user、压缩、重试或编辑都重建线程。
3. **v1 迁移不要**用"升序游标推进 + 文本匹配"这种启发式——v1 没保存 assistant 摘要和每轮 payload，重复的 "continue/ok/你好" 会假匹配。最安全：v1 记录**首次使用直接新建线程、发送全量 transcript，且不删旧线程**；只有确认线程无任何已接受 turn 时才复用。
4. **哈希是对话内容的派生指纹**，与"binding 不含对话内容"的现有声明冲突。要么改文档和权限模型如实说明，要么用本地密钥的 HMAC。
5. P1-7 与 P0-2 共用一次版本升级：`exportBindings` 当前写 6 个字段（`threadId`、`sentUserMessages`、`awaitingFirstTurn`、`lastUsed`、`cwd`、`mode`），`PersistedBinding`/`loadBindings` 只读 4 个。v2 中统一写入、类型、读取、导入和测试，至少做一次真实 export→save→load→import 字段 round-trip。**P0-3 若改为每轮发送 `cwd`/`sandboxPolicy`，就不要再把 `cwd`/`mode` 当线程固定属性持久化**——可删除或仅作诊断快照。
6. 测试至少覆盖：一次 rebuild 后跟 N 次 append 再重启；一轮多条 user 消息；历史压缩变短；编辑旧 user；重新生成或编辑 assistant；重复文本；失败 turn 后重试；旧线程在 CLI 被外部修改或删除。

### 第三项：P0-3，先补实验再实现

1. **先解决未取的 arm 4**：`networkAccess:true` 是否真能开网。未验证前不要依赖它上线。补做冷进程 resume、干净线程、无历史 turn 级 override 的对照；已有五轮实验脚本和脱敏记录要**入库**，不能只在文档里叙述。
2. **不要只读 `sandbox_workspace_write.network_access`**。`workspaceWrite` 对象还会默认 `writableRoots=[]`、`networkAccess=false`、`excludeSlashTmp=false`、`excludeTmpdirEnvVar=false`；不传后三个字段可能丢掉用户额外 roots、把本来排除的 `/tmp` 和 `$TMPDIR` 重新打开，同时关掉 config 里的网络。要么在目标 session 的 `cwd` 下读取并完整镜像 effective config 的这些字段，要么明确产品语义为"刻意忽略这些 config 项"并写进文档；**不能只修网络**。
3. `config/read` 读取失败、字段缺失、配置文件在读取与 `turn/start` 之间变化时，**不能静默当 false**。定义 fail-visible 或保留旧值的策略，并测试。
4. **每轮** `turn/start` 都带当前 `cwd` 和 `sandboxPolicy`，不要只在本地记录的 mode 变化时带。字段是粘性的，恢复绑定、resume 被忽略、外部客户端修改或一次失败都可能让"上次发过"的记录与服务端真实状态不一致；失败方向是旧权限残留。
5. 明确 `turn/start.sandboxPolicy` 只影响下一回合，不影响已运行中的命令；要"收紧立即生效"包含当前 turn，需中断路径。
6. **不能同时传 `permissions` 与 `sandboxPolicy`**；对用户启用的 named permission profile 单独实测优先级。0.177.4 JSON schema 里已有 `thread/settings/update` 与 `thread/settings/updated` 定义，可做读回实验，但生成 TS `ClientRequest` 未包含它，先当候选，不要未测就依赖。
7. **删除**"`thread/resume` 能刷新 `cwd`/`sandbox`"的旧注释、DETAIL 承诺和逻辑，不再在 resume 成功后把 `entry.cwd`/`mode` 更新成"已生效"。

### 第四项：门禁与文档

1. `session surface check`（9e）目前是**假绿**：只验证 `thread/resume` 请求带了 `cwd`/`sandbox`，而实测 CLI 接受但忽略。改为明确只测 wire 形状并移除行为性结论，或改成真正验证下一回合边界的测试。
2. **让门禁读取已提交的 `codex-schema/0.177.4` JSON schema**，校验关键请求/响应/通知夹具及适配器发出的 payload。`9c`、`9d`、`9e` 的夹具已补 `turn.id`/`items`（我做了），但 schema 校验还没做。
3. 修 `i0-empty-config-check`：当前只做源码正则，不是行为测试。至少要执行客户端 save 路径或扩现有渲染行为夹具，证明 blank 真的写 `unset` 且 `configuredBin` 真的回退为 `codex`。
4. 修 `check-defaults` 的空过：只遍历无引号、无小数、无尾注释的裸整数行，零匹配也会成功。至少断言每个预期键被找到，并尽量校验实际 Config/schema 结果而不是源码正则。
5. **版本纪律**：把 codex CLI 钉到 0.177.4，并把 schema 目录的生成版本/摘要纳入 version guard；当前脚本只打印 `codex --version`，不比较期望版本。
6. **更新文档**：README 仍写 17 步而实际 21 步；`probe/README` 仍写 10 个 gate；DETAIL 仍写策略下一次重挂载生效；FIX-LOG 还没有本轮七提交和本轮新修复的验收记录。每项写清修复、对应断言和负向验证结果。
7. `lost frame check` 本身不是假绿，14 条断言确实看行为；但需补上面缺失的场景。**不要**把它当成 P0-1 已全部完成的证明。

---

## 5. 五条实测，推翻四条既有假设

这轮最值钱的产出。每条都带正控。

| 假设（代码/文档里写着） | 实测 |
|---|---|
| `thread/resume { sandbox }` 能刷新策略 | ❌ **接受但忽略** |
| `thread/resume { cwd }` 能让会话跟随 worktree | ❌ **同样被忽略** |
| `turn/start.cwd` 只移动"模型以为它在哪"，不改边界 | ❌ **它改边界** |
| "收紧要等到下次重挂载" | ❌ `turn/start.sandboxPolicy` **立即生效** |
| `thread/unsubscribe` 让线程卸载，所以冷 resume 才生效 | ❌ **没卸载**（`loaded/list` 里始终在） |

`turn/start.sandboxPolicy` 五轮实测（同一线程）：

```
1 基线 danger-full-access: 越界写 ✅
2 收窄 readOnly:           越界写 ❌   ← 立即
3 不带:                    越界写 ❌   ← 延续
4 放宽回 dangerFullAccess: 越界写 ✅   ← 放宽也生效
5 不带:                    越界写 ✅   ← 延续
```

另两条：
- **`cwd` 与 `writableRoots` 冲突时是并集**（`cwd=B` + `roots=[A]` → 两个都可写）→ 实现里**不传 `writableRoots`**，让边界只由 `cwd` 决定
- **裸对象 `{type:'workspaceWrite'}` 与字符串档行为完全一致**，含 `/tmp` 与 `$TMPDIR`

**仍未解决**：对象形态的 `networkAccess` 默认 `false`，会静默关掉用户在 `config.toml` 里开的网。四臂对照证明字符串档受 config 支配、对象档覆盖它；**臂 4（`networkAccess:true` 能否开网）从未取到有效结果**。

---

## 6. 环境现状与已知障碍

```
node v26.15.0
codex-cli 0.177.4
DSH (运行)   0.3.0-rc.2   ← 从 app.asar 读出
本地 dsh-llm 0.3.0-rc.1
```

**`version guard` 红，原因**：

- DSH 桌面版升级到 rc.2，本地 `node_modules` 仍是 rc.1
- **只升四个包不可行**：`dsh-llm@rc.2` 要求 peer `dsh-error@rc.2`，而其余包仍钉 rc.1
- **全树升级被 registry 挡住**：`@deepseek-ai/dsh-desktop-host@0.3.0-rc.2` 返回 404（该包只随桌面应用分发）

**rc.2 适配结论：代码不需要改。** 从 npm 取 rc.2 tarball 与本地 rc.1 逐字节对比：

```
dsh-llm          types: 13 个 d.ts  完全一致
dsh-sdk-protocol types:  3 个 d.ts  完全一致
dsh-brand        types:              一致
cordis           本地 4.2.0 = 安装 4.2.0
```

所以这条红是**版本号漂移，不是类型漂移**。用户明确说过不要为了让 verify 变绿而放松门禁——所以要么等 rc.2 可从 registry 获取，要么在 `check-versions.mjs` 里为"类型面已验证一致"的情形设计一个诚实的表达方式（而不是简单跳过）。

### 安装依赖的正确命令

```bash
npm ci --include=peer --no-audit --no-fund
```

**必须是 `--include=peer`。** 用 `--legacy-peer-deps` 会跳过 `peer: true` 的包（lockfile 里 44 个 `@deepseek-ai` 只装进 14 个），`ctx.inject(['sessions', …])` 的类型随之消失，typecheck 报 `Property 'sessions' does not exist on type 'Context'`——那是依赖缺失，不是 API 变更。

---

## 7. 我踩过的坑（请勿重犯）

1. **`listeners.length = 0`** 写进探针，让"监听器数为 0"的断言恒真——泄漏修复的反向验证因此不红。夹具骗人，这轮第十次。
2. **`package.json` 被我写坏**：用 `order` 白名单重建 JSON 时丢了 `scripts`/`dsh`/`files`/`exports`，`npm run build` 报 `Missing script`。**永远不要整体重建 package.json**，只做键级修改。
3. **`npm install` 会改写 `package.json`**：跑了几次 `--force` 后 `devDependencies` 被清空、`dependencies` 出现 300+ 条。改完依赖后先 `git diff package.json` 确认。
4. **两道防线的反向验证**：`turn.id` 在接收层和 dispatch 层各有一道，单独注入任意一道都不会红。**必须同时放松才能复现原始行为**。
5. **正控必须与档位无关**：我用"写文件"做 read-only 档的正控，而该档下工作区内也写不了，正控必然失败——差点把"命令没执行"读成"策略生效"。
6. **复现脚本的事件名**：adapter 发的是 `text-delta`，我一开始读 `ev.type === 'text'`，跑出"文本为空"时差点误判修复无效。
7. **断言太紧会抖**：250ms 预算的断言写成 `< 500`，在 verify 里负载高时偶尔超；放宽到 700（被喂住时是 800–1256ms，仍能区分）。
8. **`check-defaults` 第一版负向不红**：正则匹配不到 `z.number().min(1).default(60)` 这种链式声明，而匹配失败时静默 `continue`。**任何"匹配不到"都必须报错，不能跳过。**

---

## 8. 纪律

- 每个 commit = 一条缺陷 + 它的断言，commit message 写清"修复前哪个断言是红的"
- 每条新断言都要做**针对性**反向验证（注入该路径应有的缺陷 → 红 → 修回 → 绿）
- 改 `src/` 必须 `npm run build`，否则 `built output is current` 会红（它本轮真实拦截过三次）
- 不要改 `probe/codex-schema/` 与 `probe/app-server-ts/`（版本锚定证据）
- 不要为了让门禁变绿而改断言；先判断是代码错还是断言错
- 不提交 `probe/auth/`、`probe/logs/` 或任何凭证
- 以 `probe/codex-schema/` 的实际定义为准；有分歧先写一条最小 probe 拿实测输出再反驳

---

## 9. 我建议的推进顺序

1. **第四项里的低成本项先做**：`check-defaults` 的空过、`i0` 改成行为测试、README/probe/README 的步数、FIX-LOG 补七条记录。这些不碰核心逻辑，能立刻让门禁变可信。
2. **9e 的假绿**：改成只测 wire 形状，或补一条真正验证边界的测试。
3. **P0-2 + P1-7**：最重，需要格式版本升级 + 一次真实 round-trip + 六类场景测试。建议先写 `frontierDigest` 的计算函数和它的单测，再动持久化。
4. **P0-3**：先补 arm 4/arm 5 实验（脚本入库），再实现。`networkAccess` 是唯一仍悬着的安全项。
5. **门禁读已提交 schema**：最便宜、挡的洞最典型（协议改名这类静默失败）。

有任何一条你判断与 `probe/codex-schema/` 的实际定义冲突，先指出、附 schema 路径与字段名，再继续其余条目。
