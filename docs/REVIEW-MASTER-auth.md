# 独立审查 · auth-risk-analyst

> 视角：认证、风控面、配额。审查对象 `docs/MASTER.md`（471 行）。
> 只读探查；本轮新做的实测见文中标注。未读本轮其他 agent 的审查文件。
> 证据强度：`已验证`（我本轮或上轮实测）/ `可推断`（由已验证事实推出，未直接观测）/ `未验证`。
> 上一轮我的实测底稿：`probe/REPORT-auth.md`、`probe/auth/wire_tls.txt`（codex exec 真包）、
> `probe/auth/ident2.txt`（app-server 真包，本轮新增）、`probe/auth/ident1.log`。

---

## 一、结论（一句话 + 是否签字）

**§8.1 / §8.2 是对的，§8.3 是错的（不是"稍微乐观"，是事实性错误）；§7.3 的机制方向对但判定手段错，
按现文实现的配额条会在"正在静默花钱"时显示"一切正常"。**

**签字范围**：**签字**让 **E + M0 + M1（无工具聊天路由）** 进入实现——这三个阶段的认证假设成立、
失败路径可控。
**不签字**让 **M2/v1.1 与配额 UI 按现文实现**，除非先改本文件"五、只能改三处"里的三条。
理由：v1.1 的线程 churn 会在正常使用下打满 5h 窗并静默花 credits，而 §7.3 的判定法测不出来。

---

## 二、发现的问题（按严重度）

### 阻断

**认证/风控面内无阻断项。** 这是我给 lead 的明确判断：§8 的立论（唯一凭据、绝不刷新、
出网由 CLI 发出）成立，不构成"方案不成立"。下面的问题都是"会返工/会静默花错钱/会把用户踢下线"，
不是"做不成"。

### 严重

**S1. §8.3「唯一自曝点是 clientInfo.name」是错的：至少 5 处可辨差异，其中 2 处改不掉
—— 已验证**

本轮我把 app-server 当子进程、`clientInfo={name:"codex_exec", version:"0.177.3"}`、
`capabilities={experimentalApi:true, requestAttestation:false}` 起起来，做了 `thread/start`
（ephemeral，无 turn），把出网指向本地 TLS 监听器，抓到真包（`probe/auth/ident2.txt`）。

**能对上的**（好消息）：`/responses` 的 WSS 升级头**逐行、逐序**与 `codex exec` 完全一致
（`chatgpt-account-id` / `authorization` / `user-agent` / `originator: codex_exec` /
`openai-beta` / `version` / `x-codex-exclude*` / `x-codex-beta-features` / `x-client-request-id` /
`session-id` / `thread-id` / `x-codex-window-id` / `x-codex-turn-metadata` / `x-codex-routing-hint`），
`/models` 的头顺序也一致。`installation_id` 同为 `c0eb1e15-…`。**所以"出网由 CLI 发出"这条设计是对的。**

**对不上的 5 处：**

| # | 差异 | 证据 | 能否修 |
|---|---|---|---|
| 1 | `user-agent` 的括号段是 `(client_name; client_version)`。只设 name 不设 version ⇒ `codex_exec/0.177.3 (Mac OS 27.2.1; arm64) dumb (codex_exec; 0.3.0)` | 已验证：`name=dsh-auth-probe, version=0.0.1` → UA 为 `dsh-auth-probe/0.177.3 (…) dumb (dsh-auth-probe; 0.0.1)`（`ident1/ident2` 与上轮 `appserver_probe.json` 三次一致） | ✅ 设 `version:"0.177.3"` 即可，但**必须在 codex 升级时同步**，否则 UA 立刻变形 |
| 2 | `x-codex-turn-metadata` 里**缺 `thread_source`** | 已验证：exec 发的有 `"thread_source":"user"`，app-server 发的**整键缺失** | ✅ `ThreadStartParams.threadSource?: ThreadSource`（`ThreadSource = string`，注释"Optional client-supplied analytics source classification"）⇒ 传 `"user"` |
| 3 | `x-codex-turn-metadata` 里 `sandbox`/`sandbox_mode`/`auto_review_enabled` 直接暴露参数：exec 是 `"none"/"danger-full-access"/true`，按 MASTER §4.2 的 read-only 配置是 `"seatbelt"/"read-only"/false` | 已验证（两条真包逐字段对比） | ⚠️ 与 MASTER 自己的安全设计**冲突**：要么对齐用户配置（放弃 read-only），要么承认可见 |
| 4 | analytics body 里 `app_server_client.rpc_transport`：exec 是 `"in_process"`，app-server 是 `"stdio"` | 已验证（`ident2.txt` 抓到 `POST /codex/analytics-events/events` 的明文 body） | ❌ 客户端改不了，这是承载方式决定的 |
| 5 | analytics body 里 `experimental_api_enabled`：exec 是 `null`，插件是 `true` | 已验证，同上 | ❌ 且**是 MASTER §11.1 自己要求的** `experimentalApi:true` 直接导致 |

诚实表述边界（建议直接替换 §8.3 的措辞）：

> 出网由 codex 进程发出，因此 **TLS/ALPN/头集/头序/installation_id/传输方式（WSS）在构造上与 CLI 同源**。
> 剩下的可辨差异有 5 处：UA 的 client_version 段、`thread_source` 缺失、`sandbox*` 参数、analytics 的
> `rpc_transport` 与 `experimental_api_enabled`。前 3 处可由参数修正（并需随 codex 版本同步），
> 后 2 处在客户端不可改。**"不可区分"只能写成"与 CLI 同源、残余两处不可修的服务端可见标记"，
> 不能写成"唯一自曝点"。**

---

**S2. 多会话共享 `auth.json` 的刷新竞态：§8.2 只警戒"插件 vs CLI"，漏了"CLI 会话 A vs CLI 会话 B"
—— 可推断（机理已验证，后果未观测）**

- 已验证：本机此刻有 **17 个 codex 相关进程**共享 `~/.codex/auth.json`，其中包括
  `/Applications/ChatGPT.app/.../CodexCLI.app/Contents/MacOS/codex`、`codex-code-mode-host`、
  `codexhost.app` 全家桶，以及一个**已连续运行 1 天 4 小时**的
  `~/.codex/packages/app-server-daemon/releases/...`（`ps -Ao pid,etime,args`）。
- 已验证：401 后 CLI 在 1 秒内刷新并**就地轮换 refresh_token**（上轮 `REPORT-auth.md` §3.2b）。
- **结构性推论**：这些进程**共享同一枚 access_token**，所以 token 过期时它们会在同一时间窗内
  集体收到 401、集体触发刷新。这不是概率事件，是"单令牌多持有者"的必然形态。
- 缓解确实存在：`[BIN]` 有 `auth.lock`、`"Credentials changed before refresh commit."`、
  `"Skipping token refresh because auth changed after guarded reload."` —— 先提交者赢，后者重读。
  **但这条路径我从未在多进程并发下实测过**。
- MASTER 缺的东西：§8.2 只说了"插件别刷"，没说"**别让插件再开一个刷新者**"。
  按 §10 的"长驻 app-server 子进程"，DSH 每开一个（含每个 subagent 池）就多一个刷新者。
- 改法（写进 §11 必须避免 + §14 风险登记）：
  1. 复用已在跑的 `~/.codex/app-server-control/app-server-control.sock`（`codex app-server proxy`），
     或**全进程唯一**的 codex 会话池；
  2. turn 并发上限硬编码（建议 ≤2），并在启动期检查 `pgrep -f "codex app-server"` 数量并记录；
  3. 验收判据：并发 3 turn + 人为把 token 置为过期，`grep auth.openai.com` 只应出现**1** 次。

---

**S3. 认证死亡没有错误路径，而 §3.4 的默认重试会把 401 放大成轮换风暴 —— 可推断**

- §7.4 的错误码表只有 `ACCOUNT_QUOTA` / `RATE_LIMIT` / `INVALID_TOOL_ARGUMENTS`，**没有"登录态失效"**。
- §3.4 写着 `providerRetryPolicy()` 默认重试 5 次、500ms 起（`INVALID_TOOL_ARGUMENTS` 在默认可重试集内）。
- 组合起来：用户 refresh token 被吊销（换网络、改密码、另一台机器登录过）→ 每个 turn 401 →
  每次重试又撞一次 401 → CLI 每次都尝试刷新（`[BIN]` 三种失败文案：expired / already used / revoked）
  → 5 次 × N turn。**这正好是 §8.2 最怕的"制造重新登录场景"**，而 MASTER 没有任何一节把它关掉。
- MASTER 还漏了配套的观测面：协议里有 `modelProvider/authRecoveryStarted`、
  `modelProvider/authRecoveryCompleted`、`account/updated`、`account/login/completed`
  四个通知（`probe/app-server-ts/ServerNotification.ts`），§4.3 的通知表**一个都没收**。
  正确做法：收到 `authRecoveryStarted` 就给 turn 打"正在恢复认证"的心跳（避免用户以为卡死）；
  `authRecoveryCompleted` 失败则立刻 `turn/interrupt` + 抛**不可重试**的 `AUTH_EXPIRED`。

---

**S4. §7.3 的"溢出判定"用错信号：三次采样里 credits 掉了 773，而每次 `ordinaryUsageAllowed` 都是 true
—— 已验证**

我用免费 RPC `account/rateLimits/read` 采了三次（本轮新增第三次）：

| 时刻 (UTC) | primary | secondary | credits.balance | ordinaryUsageAllowed | rateLimitReachedType | resetCredits |
|---|---|---|---|---|---|---|
| 12-10（响应头，非 RPC） | 100% | 86% | 35943.7399230001 | — | — | — |
| 12-12T14:06Z | 87% | 29% | 35737.8485230001 | true | null | 1 |
| 12-13T04:47Z | 13% | 33% | **35169.8999380001** | true | null | 1 |

- **Δ = −773.84 / 3.2 天**（≈100/天 到 ≈760/天，随负载）。lead 的"两天净 −877"量级对得上，
  但请把日期区间写进 §7.3，否则无法复核。
- **关键**：三次读到的 `ordinaryUsageAllowed` 全是 `true`、`rateLimitReachedType` 全是 `null`、
  `spendControlReached` 全是 `false`，而 credits 在持续减少。也就是说：
  **`ordinaryUsageAllowed` 是"采样瞬间"的快照，不是"区间"的结论。**
  按 §7.3 写"侧栏用 `account/rateLimits/read` 判断是否溢出"，在 60s 轮询下**会整段时间显示正常**，
  而账单在掉。
- 正确判据（建议直接写进 §7.3）：**`credits.balance` 的一阶差分**。
  `balancePrev - balanceNow > 0` ⇒ 本次轮询区间发生了 overflow 计费。百分比只用于"接近打满"的预警，
  布尔量只用于当次即时状态。另：`rateLimitsByLimitId` 是 map（当前只有 `codex` 一个桶），
  侧栏应遍历桶而不是读 `.rateLimits` 单桶。
- 另外两个 MASTER 完全没写的接口：
  - `account/rateLimits/read` 有 `excludeResetCreditDetails:true` —— 后台高频轮询应该带上（省一次子查询）。
  - `account/rateLimitResetCredit/consume` 是**消耗型**（会花掉那 1 个 reset credit），
    `account/rateLimitResetCredits` 摘要里 `availableCount:1` 三天未变。**绝不能拿它做轮询探测**，
    也不该由插件自动调用。

---

**S5. v1.1 没有预算闸：线程 churn 会打满 5h 窗，然后按 S4 的方式静默花 credits —— 可推断**

- §7.2：新 thread ≈ 5.9 点 ≈ 窗 1.3%；5h 窗 ≈ 445k billable（这两个数是 lead 标定，我**未验证**）。
- §5.4：`dynamicTools`/`baseInstructions` 只在 `thread/start` 生效 ⇒ **工具集一变就新建 thread**。
  DSH 侧工具集在会话内是活的（插件装/卸、MCP 重连、`apply_patch` 开关）。
- 推论：一次正常的长会话 + 若干 subagent，可能几十次 thread 建立；单靠 churn 就能吃掉 5h 窗的
  大半，随后进入 S4 的静默 credits 消耗。
- MASTER §14 把"配额"列为**中**、残余写"用户使用习惯"——低估了：这不是用户习惯问题，
  是**插件结构性地比 CLI 贵**，且花的是真金白银的 credits。
- 改法：M2 之前必须有一个预算闸（DSH 侧计数即可）：每会话/每小时 thread 新建数上限、
  每次新建前读一次 `rateLimits`（免费）、`credits.balance` 下降超过阈值就在 UI 上把该 provider 标红。

### 一般 / 建议

**G1. §8.1 少了三条会直接影响实现的字段（已验证）**
`id_token` 寿命 1 小时且**不参与推理**（别拿它做任何判断）；`access_token` 的 `aud` 是
`https://api.openai.com/v1`（资源，不是客户端）⇒ **服务端无法靠 token 区分客户端**，
这正是"只能靠头/行为区分"的根因，值得在 §8.3 开篇点明；`CODEX_HOME` 可被环境变量改写。

**G2. §11「必须避免 1」方向正确但不完整 —— 建议改写成三条（已验证 + 可推断）**
现文只写"自己刷新 token 或写 `auth.json`"。漏了两条同等危险的：
- **不得调用 `account/login/*`**（`account/login/start` 支持 `type:"chatgpt"`，会走浏览器/设备码
  OAuth = 直接制造 MASTER §1 要规避的"新登录态"）；
- **不得缓存/持久化任何 token 副本**（过期副本重放会制造 401，而 401 就是轮换的扳机）。
同时应明确"只读是安全的"：`account/read`、`codex login status`（实测 **36ms、零网络、
`auth.json` sha256 不变**）都可放心用；读 `auth.json` 只为显示也可以，但没必要。

**G3. `requestAttestation` 没写（已验证）**
`InitializeCapabilities.requestAttestation: boolean` 注释是"Opt into `attestation/generate` requests
for upstream `x-oai-attestation`"。§11.1 只写了 `experimentalApi:true`。
必须显式写 **`requestAttestation:false`**，否则 app-server 会向插件索要 attestation，
而 §4.4 又要求"绝不静默"，两头一夹就是挂 turn。附带事实：`codex exec` 的真包上**没有**
`x-oai-attestation`（上轮 `wire_tls.txt`），所以不请求它与原生一致。

**G4. 环境漂移会改变设备身份（已验证）**
用空 `CODEX_HOME` 跑 `codex exec`：报 `Error: Not logged in. Run codex login or set CODEX_API_KEY.`
（**响亮失败，不会自己弹浏览器**，这点是好的），但它**生成了新的 `installation_id`
（`f6cef94f-…`，真实的是 `c0eb1e15-…`）**。⇒ `CODEX_HOME` 一旦漂移，出网身份立刻变成"另一台设备"。
建议在 adapter 启动期断言：`installation_id` 与 `CODEX_HOME` 指向同一目录、且 `account/read`
返回 `type:"chatgpt"`；任一不满足就**不启动**并给出可读错误。

---

## 三、MASTER.md 写错或写过头的地方（节号 + 应该怎么改）

| 节号 | 现文 | 问题 | 应该怎么改 |
|---|---|---|---|
| **L50–51（§2 关键性质）** | "唯一自曝点是 app-server 的 `clientInfo.name`，设为 `codex_exec` 即消除" | **事实错误**（S1）。且 §11.1 只要求 name，不要求 version | 改成"S1 的诚实表述边界"那段；并把 §11.1 补成 `name:"codex_exec"` **且** `version:"0.177.3"` |
| **§8.3（L302–308）** | "在构造上不可区分…唯一自曝点…可设为 codex_exec" | 同上，且把"同源"说成了"不可区分" | 改成"构造上同源 + 5 处可辨差异 + 2 处不可修"（S1 表），并加一句"`sandbox*` 参数本身是被观测字段，与 read-only 设计冲突" |
| **§8.2（L295–300）** | "插件绝不自己刷新…否则与 CLI 竞争" | 只覆盖插件 vs CLI，漏 CLI vs CLI（S2） | 补"不得新增刷新者：复用既有 daemon 或全进程唯一会话池 + 并发上限" |
| **§4.3（L151–158）** | 通知表 6 项 | 缺 4 个认证相关通知（S3） | 加 `modelProvider/authRecoveryStarted`、`authRecoveryCompleted`、`account/updated`、`account/login/completed`，并给映射 |
| **§7.3（L271–276）** | "不能用 `rateLimits/updated` 推送判断…必须用 `account/rateLimits/read`" | 判定信号选错（S4）。`rateLimitReachedType` 为 null 我复现了，但那不是"够用"的证据 | 改成"百分比做预警、`credits.balance` 差分做溢出判定、布尔量只做即时态"，并补 `excludeResetCreditDetails` 与"`consume` 是消耗型" |
| **§7.4（L278–285）** | 3 个错误码 | 缺 `AUTH_EXPIRED`（不可重试）（S3） | 加一行：登录态失效 ⇒ `AUTH_EXPIRED`，**显式排除重试** |
| **§11 必须避免 1（L381）** | "自己刷新 token 或写 auth.json" | 不完整（G2） | 三条：不刷新/不写、不调 `account/login/*`、不缓存 token 副本；并注明只读安全 |
| **§14 配额行（L444）** | 级别"中"，残余"用户使用习惯" | 低估（S5）：结构性更贵 + 静默花钱 | 升为 **高**，残余改为"插件线程 churn × 无预算闸"；新增一行"多会话刷新竞态"（中/高） |
| **§10 v1.0/v1.1** | 只写"2 天 / 4–5 天" | 没有预算闸这个交付物 | v1.1 的出口判据里加"thread 新建计数 + credits 下降告警" |
| **§4.2 启动行（L140–147）** | `--listen stdio:// … --disable plugins --disable hooks …` | **我核了，是对的**：`--listen` 确实存在但被 `--help` 隐藏（`codex app-server --listen bogus` 报 "expected `stdio://`, `unix://`, `ws://IP:PORT`, or `off`"）；`hooks/plugins/apps/memories/browser_use/computer_use` 在 `codex features list` 里都是 `stable true` | 不用改，但建议加一句"`--listen` 是隐藏选项，属漂移风险面" |

**核对无误、不用改的断言（供 lead 省一次复核）**：
- **§4.4 的"10 类反向请求"逐个对得上**：`ServerRequest.ts` 恰好 10 个 method，与 MASTER 的
  枚举完全一致（tool/call、requestUserInput、commandExecution/fileChange/permissions 三类审批、
  applyPatchApproval、execCommandApproval、mcpServer/elicitation/request、attestation/generate、
  account/chatgptAuthTokens/refresh）。其中最后一类**只在客户端自己用
  `account/login/start{type:"chatgptAuthTokens"}` 登录过之后才可能出现**（`GetAccountParams` 与
  `LoginAccountParams` 的注释互证）——也就是说，只要插件不碰 `account/login/*`（G2 第 2 条），
  这条反向请求理论上永远不该到达。但 §4.4 要求"绝不静默"仍然正确，应答必须是**明确 unsupported**，
  绝不能伪造一个 `{accessToken:""}` 回去。
- **§8.1 的三条硬事实全对**：`auth.json` 0600、`access_token` RS256 10 天、
  `refresh_token` 为 `rt.1.<blob>` 一次性轮换、keychain 无相关项。
- **§4.2 的启动行可用**（见下表末行的实测）。

**顺带一个跨区观察（不是我的主区，请协议审查者复核）**：`codex features list` 里
`code_mode` = `under development / false`，而 `code_mode_host` = `stable / true`。
§14 第一条说"code-mode 四种关闭方式全无效"——按这份清单，`--disable code_mode` 是一个**存在且合法**
的开关。它是否真能关掉 `functions.exec` 那条路径，我未验证，但这个开关值得被试一次，
因为它是 §14 里唯一列为"不可消除"的高风险项。

---

## 四、计划可行性（工时/顺序/验收判据）

只就认证/风控/配额这三条线评（其余不表态）：

- **顺序：对。** E/M0/M1 先行、工具路由后置，这个排序在认证面上也是最安全的——
  v1.0 无工具、单 thread、无 pragma，几乎不碰 S1/S2/S5 的高风险区。
- **工时：认证面不增加工期**，S1 的三处参数修正（version / threadSource / requestAttestation）
  是**改配置字符串**级别，≤0.5 天；S3 的错误码 + 4 个通知 ≈ 0.5 天；S4 的 credits 差分 ≈ 0.5 天。
  合计 ≈1.5 天，可以并进 M0/M1，不动总盘。
- **验收判据：现有判据缺三条必测。**
  1. **S2 并发刷新**：并发 3 turn + token 置过期，`grep auth.openai.com` 只出现 1 次（否则不通过）。
  2. **S3 认证死亡**：临时把 `CODEX_HOME` 指到一个只含**已吊销** refresh token 的副本，断言
     只重试 0 次、抛 `AUTH_EXPIRED`、且**没有**任何 `account/login/*` 调用。
  3. **S4 配额**：连续 2 小时轮询 `rateLimits`，断言侧栏在 credits 下降的那一刻就变红
     （用 S4 的差分判据），而不是等 `ordinaryUsageAllowed` 变 false。
- **最可能卡住的一步**：不是认证，是 §5 的 pragma——但认证面上有一个隐性卡点：
  **`clientInfo.version` 必须跟着 codex 版本走**。codex 自动更新（§14 已建议关掉）一旦发生，
  UA 立刻变成 `codex_exec/<新版本> (…)(codex_exec; 0.177.3)`，而这不会有任何报错。
  建议自检里加一条：`initialize` 返回的 `userAgent` 必须**逐字等于**
  `codex_exec/<codex --version> (<platform>) <term> (codex_exec; <codex --version>)`，不等就告警。

---

## 五、如果只能改三处

**改动 1（必改，改文档 + 改 §11.1 两个字段）：把 §8.3 从"不可区分"降级为"同源 + 残余差异"，
并补齐三个可修参数。**
具体动作：§11.1 变成 `clientInfo={name:"codex_exec", version:"0.177.3"}` +
`capabilities={experimentalApi:true, requestAttestation:false}`；`thread/start` 传
`threadSource:"user"`；§8.3 按 S1 的表重写，并明确"`sandbox*` 字段必然可见，与 read-only 设计冲突，
这是有意的取舍而不是疏漏"。
影响：不改变架构，只改参数与措辞，≤0.5 天。不改的后果：团队会以为已经隐身，
从而跳过 S1 里那三行代码——那是**唯一**能让出网行为与 CLI 一致的地方。

**改动 2（必改，改 §7.3 + §7.4 + §14）：配额判定换成 credits 差分，并补 `AUTH_EXPIRED` 错误码。**
具体动作：§7.3 写"百分比预警 / `balance` 差分判溢出 / 布尔量只做即时态"，附上 S4 的三行采样表
（含 `ordinaryUsageAllowed:true` 而 balance 掉 773 的反证）；§7.4 加 `AUTH_EXPIRED`（不可重试）；
§14 配额行升"高"，新增"多会话刷新竞态"行。
影响：≤1 天。不改的后果：v1.1 上线后用户会看到"配额充足"的绿条，同时在花钱；
以及认证死亡时 5 次重试把 401 放大成轮换风暴。

**改动 3（必改，改 §8.2 + §10）：把"唯一刷新者"写成硬约束 + 并发上限 + 实测验收。**
具体动作：§8.2 补"不得新增刷新者"；§10 的 app-server 生命周期写明"复用
`~/.codex/app-server-control/app-server-control.sock` 或全进程唯一池 + turn 并发 ≤2 + DSH 退出必 kill"；
验收判据加"并发 3 turn + token 过期 ⇒ 刷新只发生 1 次"。
影响：≈0.5 天（含一次实验）。不改的后果：本机已经有 17 个持有同一枚 token 的进程，
DSH 再叠一层，token 过期时会集体撞刷新——而 §8.2 的整段立论就是"绝不制造重新登录场景"。

---

## 六、对 lead 五个具体问题的逐条回答

**1) §8.1/§8.2/§8.3 是否仍然准确？"不可区分"有没有被夸大？**
§8.1 准确（补 `id_token` 1h 不参与推理、`aud` 不绑定客户端两点）。
§8.2 准确但不完整（漏 CLI-vs-CLI，见 S2）。
§8.3 **被夸大了，且是事实性错误**：不是"唯一自曝点"，是 5 处差异、2 处不可修（S1）。
诚实边界见 S1 那段引文——核心是"构造同源"≠"不可区分"。

**2) 只设 `clientInfo.name = codex_exec` 够吗？还有哪些信号？MASTER 漏了要处理什么？**
不够。至少还要 `version`、`threadSource`、`requestAttestation:false`（S1 表 1/2/3 + G3）。
另外两处改不掉、必须承认的：analytics body 里的 `rpc_transport:"stdio"`、
`experimental_api_enabled:true`（S1 表 4/5）。MASTER 还漏了"请求节奏"这一层——
v1.1 的暂停—恢复会让 turn 里的 WS 长时间静默（pragma 挂起 45–75s），这与 CLI 的
"短请求流"不同；这不是我能定性的，但属同一类可辨面，建议协议审查者一并看。

**3) §11 必避免第 1 条是正确硬约束还是过头？有没有安全的只读用法？**
硬约束**正确**，但**不完整**：真正危险的是三件事——刷新、写 `auth.json`、调 `account/login/*`
（G2）；再加一条工程纪律：不缓存 token 副本（过期副本重放 = 制造 401 = 触发轮换）。
只读是安全的，且有更好的读法：`account/read`（RPC）、`codex login status`（实测 36ms / 零网络 /
不写盘）。所以不是"过头"，是"写得不够狠"。

**4) §7.3 与 §14 的配额条目准确吗？有没有 MASTER 没写的配额行为？**
机制（打满不是限流而是静默扣 credits）**方向正确**，但**判定手段错**（S4）：三次采样全部
`ordinaryUsageAllowed:true` / `rateLimitReachedType:null`，而 credits 掉 773 ⇒ 靠这两个量判断会漏报。
MASTER 没写的：`credits.balance` 才是可靠信号且要取差分；`excludeResetCreditDetails` 的省查询开关；
`account/rateLimitResetCredit/consume` 是消耗型（当前 `availableCount:1`，三天未变）不可用于轮询；
`rateLimitsByLimitId` 是多桶 map；`account/usage/read` 免费且能给"今日/累计 token"做侧栏。
另外 §14 把配额定级"中"偏低，S5 说明它是**高**（结构性更贵 + 静默花钱）。

**5) 从风控角度，还有哪些 MASTER 完全没提的风险？**
按重要性：① 多会话共享 `auth.json` 的刷新竞态（S2，17 进程实证）；
② 认证死亡无错误路径 + 默认重试放大 401（S3）；
③ 环境漂移改变设备身份：`CODEX_HOME` 变 ⇒ 新 `installation_id`（实测 `f6cef94f-…` vs `c0eb1e15-…`），
   且 `CODEX_ACCESS_TOKEN` / `CODEX_REFRESH_TOKEN_URL_OVERRIDE` / `openai_base_url` 等环境变量
   能整体改写插件行为，MASTER 一个字没提（G4）；
④ `sandbox`/`sandbox_mode`/`auto_review_enabled` 是被服务器看见的字段，与 read-only 设计冲突（S1-3）；
⑤ 长驻 app-server 在 DSH 退出后可能残留，继续持凭证出网（§10 没写 kill 语义）；
⑥ 无预算闸导致的"结构性更贵"（S5）。
