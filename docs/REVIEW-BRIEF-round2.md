# 审查请求：`dsh-provider-codexcli` 的 v0.1.0 定稿与后续修复

你是 DeepSeek Harness（下称 DSH）的插件专家。请对下面这个仓库做一次**从源头开始的独立审视**——不是核对我的结论，而是判断这份工作本身对不对。仓库在本机：

```
/Users/zbw/Developer/dsh-provider-codexcli
```

环境：DSH `0.3.0-rc.1`，`codex-cli 0.177.4`（schema 按此版本锚定），macOS。

可以读代码、跑门禁（`npm run verify`）、跑探针。**不要修改任何文件**——这是审阅。

---

## 1. 这个插件是什么

把本地 `codex` CLI 的 app-server 当作模型后端，通过 JSON-RPC over stdio 接进 DSH。DSH 侧只看到答案，看不到 Codex 执行的命令。

动机三条：
1. 用户的 Codex 订阅已经付过钱，希望它在 DSH 里可用，而不必再买一份 API 额度；
2. 登录态由 CLI 自己维护（OAuth 轮换、401 自愈都在 CLI 里），插件不碰凭证；
3. 模型目录、上下文容量、思考等级由 CLI 自己报告，插件不猜。

代价：比直连 API 多一层 CLI 的固定 prompt 开销（每线程数 kB 到 12 kB），且协议是实验性的（需要 `experimentalApi` capability，schema 随 CLI 版本变化）。

## 2. 架构

```
DSH ── LlmAdapter ── src/adapter.ts ── JSON-RPC over stdio ── codex app-server（子进程）
                       ├ src/appserver.ts  子进程生命周期、stderr、RPC 超时
                       ├ src/catalog.ts    模型目录 + TTL 缓存
                       ├ src/bindings.ts   绑定持久化（原子写、版本字段、7 天过期）
                       └ src/index.ts      配置 schema、路由注册、服务注入
client.js                                   手写设置面板（非构建产物，1239 行）
```

规模：`src/` 五个模块 2295 行，`client.js` 1239 行，`probe/scripts/` 58 个探针（21 个是门禁，其余是带文件头声明的一次性快照）。

**六条设计约定**（这轮修复都在这套约定内，没有推翻）：
1. 适配器不碰文件系统；持久化由 `index.ts` 经 `runtime` 回调完成
2. 绑定是会话级的：`threadId` / `sentUserMessages` / `awaitingFirstTurn` / `lastUsed` / `cwd` / `mode`
3. 载荷生成晚于线程解析（resume 失败回退新建时，新线程需要全量 transcript）
4. 一个 DSH 会话 = 一个 codex thread；空闲不丢弃绑定
5. 失败方向要安全：读不到会话策略 → `read-only`；resume 失败 → 新建而非删旧
6. 线程级设置只能在线程创建或重挂载时刷新

**第 6 条在本次修复中被实测推翻了**，见第 5 节。

## 3. 时间线

**阶段一：v0.1.0 定稿**（commit `e8fa564` → `faf7aa4`，12 个提交）

把工作树整理成可分发的仓库：`lib/`（构建产物）进 git 因为 DSH 的本地安装是目录 link、不跑构建，缺 `lib/` 时插件**静默不加载**；`probe/app-server-ts/` 与 `probe/codex-schema/`（1312 个生成文件、9.7 MB）进 git 因为协议报告按行号引用它们、是版本锚定的证据。门禁从 0 建到 17 步。README 经过一轮三方评审重写。

**阶段二：外部评审**（一份只读评审给出 8 条缺陷，我逐条实测核实，全部成立）

**阶段三：本条工作**（`86a411d` → `4fd6a76`，6 个提交）——修了 8 条里的 4 条，另外 4 条待做。

## 4. 八条缺陷的当前状态

| 条目 | 状态 |
|---|---|
| **P0-1** 通知订阅晚于 `turn/start` → 快回合丢首帧、假死 180 秒 | ✅ 已修（3 个 commit） |
| **P0-2** 绑定计数单位 ≠ CLI item 单位 → rebuild + 重启后重发历史 | ⬜ 未修 |
| **P0-3** 策略收紧要等下次重挂载 | ⬜ 未修，但方案已由实测确定（见第 5 节） |
| **P1-4** `codexBin` 空串打死路由 | ✅ 已修 |
| **P1-5** `hiddenNote` 在两张字典里各写两遍，英文里那个值是中文 | ✅ 已修 |
| **P1-6** 出厂 `cordis.patch.yml` 是 10/8，schema 与文档是 60/32 | ✅ 已修 |
| **P1-7** 绑定契约"写 6 个、读 4 个" | ⬜ 未修（与 P0-2 同一份契约，一起做） |
| **P2-8** 无 CLI 版本闸 / 门禁不读已提交 schema / catalog 读缓存无日志 | ⬜ 未修 |

## 5. 五条实测，推翻了四条既有假设

这轮最有价值的产出不是代码，是这五个实验。每条都带正控。

| 假设（代码/文档里写着） | 实测结论 |
|---|---|
| `thread/resume { sandbox }` 能刷新策略 | ❌ **被接受但忽略**（正控通过） |
| `thread/resume { cwd }` 能让会话跟随 worktree | ❌ **同样被忽略** |
| `turn/start.cwd` 只移动"模型以为它在哪"，不改沙箱边界 | ❌ **它改边界**（`cwd=B` → A 不可写、B 可写） |
| "收紧要等到下次重挂载" | ❌ `turn/start.sandboxPolicy` **立即生效** |
| `thread/unsubscribe` 让线程卸载，所以冷 resume 才生效 | ❌ **没卸载**（`thread/loaded/list` 里始终在） |

`turn/start.sandboxPolicy` 的完整行为（五轮同一线程）：

```
1 基线 danger-full-access: 越界写 ✅可写
2 收窄 readOnly:           越界写 ❌被拒   ← 立即
3 不带:                    越界写 ❌被拒   ← 延续
4 放宽回 dangerFullAccess: 越界写 ✅可写   ← 放宽也生效
5 不带:                    越界写 ✅可写   ← 延续
```

另外两条：
- **`cwd` 与 `writableRoots` 冲突时是并集**（`cwd=B` + `roots=[A]` → 两个都可写）。所以实现里不传 `writableRoots`，让边界只由 `cwd` 决定。
- **裸对象 `{type:'workspaceWrite'}` 与字符串档 `workspace-write` 行为完全一致**，包括 `/tmp` 与 `$TMPDIR`（三个位置逐一对照）。

所以 P0-3 的方案是：每轮 `turn/start` 带 `cwd` + `sandboxPolicy`，不传 `writableRoots`，`networkAccess` 从 `config/read` 读（实测能拿到 `sandbox_workspace_write.network_access`）。

**一个仍未解决的问题**：对象形态的 `networkAccess` 默认 `false`，会**静默关掉**用户在 `config.toml` 里开的网。四臂对照（本地 `curl`）证明：字符串档受 `config.toml` 支配，对象档覆盖它。臂 4（`networkAccess:true` 能否开网）未取到有效结果。

## 6. 六个提交的内容

**`86a411d` 出厂默认值 10/8 → 60/32**
新增 `scripts/check-defaults.mjs`：比对 patch 里每个数字键与 schema 的 `.default(n)`。它的第一版**负向跑不红**——正则匹配不到 `z.number().min(1).default(60)` 这种链式声明，而我在匹配失败时静默 `continue`。改成"匹配不到即失败"后才红。

**`dbd0140` 空串归一 + 字典去重**
客户端 save 层把空白字符串发成 `unset`（`cleared = typeof next === 'string' && next.trim() === ''`），宿主 `configuredBin` 改成 `.trim() || 'codex'`。新增 `scripts/check-locale.mjs`（键集相等 / 无重复 / en 不含 CJK）与 `probe/scripts/i0-empty-config-check.mjs`。
删重复键时我**把中文那行也删了**，两个字典都变成英文——发现后按行号（zh 在 24–67、en 在 68 之后）分别修回。

**`6db843b` 订阅前置**
`onNotification` 移到 `await startTurn` 之前；turnId 未知期间的帧按 `threadId` 存进 `early`，响应到达后 `splice(0)` 按序回放；`turn/completed` 用 `turn.id` 校验（顶层没有该字段）。回调体抽成 `dispatch()`。

**`0dcc9d1` 迟到 delta**
`currentTurn = ''` 是 interrupt 守卫需要的，但它同时让过滤失效——completed 之后到达的 delta 会被拼进答案。加 `finished` 标志。

**`abbab85` 看门狗 + settled + 中断**
- `lastActivity` 移到线程过滤**之后**（一个子进程服务所有会话，邻居流式输出会把卡死的回合一直喂着——永不超时）
- 加 `settled`：第二帧完成不能把 `stop` 改写成 `error`，完成后的 usage 不再覆盖
- 空文本 + `aborted` 不再报 `EMPTY_RESPONSE`，而是报中断

**`4fd6a76`** 一条注释（多 item 时会粘连，`item/completed` 带完整 text 是自愈路径）

## 7. 新增的门禁（17 → 21 步）

```
factory defaults match the schema     patch 的数字键 == schema 的默认值
locale check                          两字典键集相等、无重复、en 无 CJK
empty config check                    空白字段发 unset / 宿主 trim 兜底
lost frame check                      7 条断言，每条都对修复前的代码看过它红
```

`lost frame check` 的 7 条：

```
delta before the response is kept              ""
and the turn does not time out                 no activity for 2s
a fast failure reports the CLI error           turn failed: {upstream said no}
a completion from another turn does not end    "kept"
a delta after the completion is not appended   ""
an interrupt says it was interrupted           turn interrupted
a neighbour's traffic does not keep this alive 2001 ms
```

反向验证：把 `adapter.ts` 换回 `86a411d` → 4 FAILED；单独回退看门狗 → 8005ms（被喂住）。

## 8. 当前仓库状态

```
main，18 个提交，HEAD 4fd6a76，工作树干净
npm run verify：21 步全绿
```

`lib/` 与生成 schema 都进 git。门禁里有一道 `built output is current`：`build` 之后比对工作树与提交，不一致即红。它在本次修复中真实拦截过三次。

## 9. 我请你回答的问题

**A. 整体判断**
1. 这轮修复的方向对吗？有没有哪一条**修得比原缺陷更糟**？
2. 五个实测里有哪一条的**观测本身**可能有问题（正控不够、场景不典型、结论过度推广）？
3. 六个提交里有没有**不该做的**（比如把一个原有缺陷的修复范围扩大了）？

**B. P0-1 的实现**
4. 缓冲 + 回放 + `turn.id` 对齐这套设计，在**并发会话**下安全吗？一个子进程服务多个会话，`early` 缓冲是按 `threadId` 过滤的。
5. `settled` 与 `finished` 两个标志的分工是否清晰？有没有更简单的写法？
6. `lastActivity` 前移后，"没有 `threadId` 的帧"（`transport/closed`、`error`）仍计入活动——这个例外对吗？

**C. 未做的四个**
7. **P0-2**（计数单位 + 迁移）是剩余里最重的。已知 v1 记录的 `sentUserMessages` 记的是消息条数，而 CLI 每轮只记一个 `userMessage` item。我打算：v2 存 `sentUserMessages` + `sentTextHash`；v1 迁移用"升序游标推进"（rebuild 轮匹配整段转录、append 轮匹配裸文本），首个不匹配即判不可判定 → 新建且不删旧线程。这个方向对吗？有什么更稳的锚？
8. **P0-3** 的方案（每轮 `turn/start` 带 `cwd` + `sandboxPolicy`，`networkAccess` 从 `config/read` 读）——有没有我没想到的副作用？特别是：每轮都带 vs 只在 mode 变化时带，你怎么判？
9. **P1-7**（写 6 读 4）与 P0-2 绑在一起做，还是分开？
10. **P2-8 三项**里哪一项最该先做？（我的判断是"门禁读已提交的 schema"最便宜、挡的洞最典型。）

**D. 结构与纪律**
11. `lib/` 与 1312 个生成 schema 文件进 git，在 DSH 的插件分发模型下站得住吗？
12. 21 步门禁里，有没有哪一步是**假绿**（断言的不是行为，而是我们自己的假设）？`lost frame check` 是新增的，请重点看它。

---

先读 `README.md`、`docs/DETAIL.md`、`docs/FIX-LOG.md` 了解意图与每个决定的反向验证记录，再看 `src/`。`docs/FIX-LOG.md` 里每条修复都记了"哪个断言会因此失败"，可以据此判断断言是否真的钉住了行为。
