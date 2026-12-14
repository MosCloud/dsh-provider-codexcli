# M0 进度记录

> 基线：DSH `0.3.0-rc.1` ／ codex-cli `0.177.3`
> 状态：**脚手架完成，类型检查零错误，零成本冒烟通过。** 未跑真实推理轮次。

---

## 1. 已完成

| 项 | 状态 | 证据 |
|---|---|---|
| 类型来源决策 | ✅ **解决** | `docs/DECISION-type-source.md` |
| bundle 清单 | ✅ | `package.json`（`engines.dsh`、`dsh.bundle.patch`、`files` 含 `lib`） |
| tsconfig（检查 + 构建） | ✅ | `tsconfig.json` / `tsconfig.build.json` |
| 补丁行 | ✅ | `cordis.patch.yml`，只挂 `codex-cli-chat` |
| app-server 进程管理 | ✅ | `src/appserver.ts` |
| 模型目录 | ✅ | `src/catalog.ts` |
| 聊天 adapter | ✅ | `src/adapter.ts` |
| 插件入口 | ✅ | `src/index.ts` |
| locale / icon / 详情页 | ✅ | `locale/{en,zh}.json`、`icon.svg`、`docs/DETAIL.md` |
| 构建产物 | ✅ | `lib/{index,adapter,appserver,catalog}.js` |
| 零成本冒烟 | ✅ **通过** | `probe/scripts/b0-smoke-m0.mjs` |

**类型检查**：`npx tsc --noEmit` → 零错误（`strict` + `NodeNext` + `verbatimModuleSyntax`）。
**构建**：`rewriteRelativeImportExtensions` 把 `.ts` 导入改写成 `.js`，`node -e "import('./lib/index.js')"` 可加载，导出 `Config,apply,inject,name`。

---

## 2. 冒烟实测结果

```
+0.07s initialized; userAgent = codex_exec/0.177.3 (Mac OS 27.2.1; arm64) dumb (codex_exec; 0.177.3)
+0.07s model/list rows = 9
+0.07s visible = 9, hidden = 0
+0.07s catalog entries = 9
   gpt-6.3-astra   ctx=258400  default=low efforts=low/medium/high/xhigh/max/ultra/persistent
   gpt-6.2-sol     ctx=475000  default=low efforts=low/medium/high/xhigh/max/ultra
   gpt-6.2-astra   ctx=258400  default=low efforts=low/medium/high/xhigh/max/ultra
   gpt-6.1-terra   ctx=475000  default=low efforts=low/medium/high/xhigh/max/ultra
+0.07s resolve check: gpt-6.3-astra ctx=258400 efforts=7
+0.07s stopped; stderr tail = 0 lines
```

### 2.1 三条实测结论

**① `userAgent` 与原生 CLI 逐字一致。**
```
codex_exec/0.177.3 (Mac OS 27.2.1; arm64) dumb (codex_exec; 0.177.3)
```
这验证了审查项 D9：`clientInfo` 必须**同时**给 `name` 和 `version`。只给 `name` 会得到
`(codex_exec; <dsh版本>)`，与原生不同；补上 `version: '0.177.3'` 后完全对齐。

**② `model/list` 的返回键是 `data`，不是 `models`。**
```
KEYS = [ 'data', 'nextCursor' ]
```
首版实现只读 `.models`，拿到 **0 条**。这是我自己代码的 bug，不是 codex 变更——
早期探针写了 `?? ml.result?.data` 才碰巧成功。

→ 已改为读 `data`（兼容 `models`）并按 `nextCursor` 分页（上限 20 页）。

**③ 可见模型是 9 个，不是 MASTER 写的「10–12 个」。**
与 architect 的「`hidden:false` 9 条」一致。MASTER §12 的 M1 验收判据应改为
「等于 `hidden:false` 集合」，而不是硬编码数量。

**④ 上下文窗口合成正确。**
`272000 × 95% = 258,400`、`500000 × 95% = 475,000`，与 codex 自报的 `modelContextWindow` 对得上。

**⑤ 档位逐模型不同。**
`gpt-6.3-astra` 7 档（含 `persistent`），其余 6 档。`defaultEffort` 正确解析为 `low`。

---

## 3. 与审查意见的对照

| 审查项 | 处置 | 状态 |
|---|---|---|
| D16 类型来源不存在 | `npm i -D` 匹配版本 | ✅ 解决 |
| D9 `clientInfo.version` | 已实现，UA 逐字匹配 | ✅ 验证 |
| D8 `requestAttestation:false` | 已实现 | ✅ 验证（未收到 attestation 请求） |
| D1 两条路由两个实例 | `apply` 里每路由 `new CodexChatAdapter` | ✅ 已实现 |
| D11 配额判定看 credits 差分 | 未实现（属 M1） | ⏳ |
| D13 永不报 `cacheWriteTokens` | 已实现 | ✅ |
| D14 `listModels` 不抛错 | 读缓存、刷新失败保留旧快照 | ✅ |
| §4.2 `project_doc_max_bytes=0` | 已加入启动参数 | ✅ |
| §6 taming flags 影响目录 | **实测无影响**（所有组合都返回 9 条，之前是 `data` 键的 bug） | ✅ 排除 |

---

## 4. 尚未验证

| 项 | 说明 |
|---|---|
| 真实推理轮次 | 冒烟只到 `model/list`，**没有跑过 `turn/start`**，流式映射未端到端验证 |
| `installRuntimeInterception` 路由 | 在 DSH 里 `import { LlmAdapter }` 能否解析到安装副本，需真装 bundle 才能证明 |
| bundle 安装与激活 | 未执行 `plugin_manager install_bundle` |
| 反向请求策略 | 未遇到任何反向请求（聊天路由无工具，属预期） |
| `thread/resume` 改 baseInstructions | 未测（审查项 E1 的新方案） |

---

## 3.5 真实轮次冒烟（已通过）

用 `gpt-6.1-terra` + `reasoningEffort: 'low'` 跑三次真实轮次（`probe/scripts/b1-smoke-turn.mjs`）：

| 场景 | 输出 | inputTokens | cacheReadTokens | outputTokens | totalTokens |
|---|---|---|---|---|---|
| 无状态 #1 | `PONG` | 3,754 | 10,112 | 6 | 13,872 |
| 持久 #1 | `OK` | 3,757 | 10,112 | 5 | 13,874 |
| 持久 #2（复用 thread） | `41` | **198** | 13,696 | 5 | 13,899 |

### 已验证

1. **流式**：`text-delta` 逐字到达，`finish = {kind:'stop'}`。
2. **usage 恒等式精确成立**：`3,754 + 10,112 + 6 = 13,872` ✓
   ——这正是 `dsh-token-meter` 的 `knownPrompt + output === totalTokens` 校验，
   证明 §3.3 的"减缓存 + 必给 totalTokens"映射是对的。
3. **thread 复用生效**：第二轮问"我刚才让你记的数字"，答 `41`，
   且**未缓存输入从 3,754 降到 198（19 倍）**——这是"持久 thread 远比 ephemeral 便宜"的第一手证据。
4. **热线程延迟**：第三轮约 1.1 秒出首字（冷启动 11.2 秒）。

### 顺带修掉两个 adapter bug（都是真实轮次才暴露的）

| bug | 症状 | 修法 |
|---|---|---|
| `error` 帧被当成终态 | `LlmError: [object Object]`，turn 明明会成功却被判死 | codex 在重连期会发 `error{willRetry:true}`；**终止判定只认 `turn/completed`**，`willRetry:true` 只记日志 |
| 无空闲看门狗 | turn 静默挂死会永久等待 | 加 5 秒轮询 + 180 秒空闲上限，超时抛 `TIMEOUT` |

## 4.5 实验成本纪律（自本轮起生效）

**所有真实实验一律用便宜档：`gpt-6.1-terra` + `reasoningEffort: 'low'`。**

理由：一次 turn 的成本几乎全在 codex 自带脚手架的固定输入（约 9.5k），模型本身影响很小；
但 `low` 档能显著压低 output 与 reasoning，且 terra 的上下文窗口是 475k（比 astra 的 258k 更宽，
不会因窗口不足而失败）。

禁用于实验的：`gpt-6.3-astra` + `ultra`（最贵档，且 `ultra` 会触发自动多 agent 委派）。
只有当实验**专门要测**某模型/某档位时才用它本身。

## 5. 下一步

1. **一次真实 turn 的端到端冒烟**：验证流式 delta、usage 映射、`turn/completed` 收尾。
   成本约 10k token（一次 turn）。
2. **装进 DSH**：验证运行时解析、`registerAdapter` 成功、选择器出现 `OpenAI (Codex CLI) · Chat`。
3. 之后再按 `docs/ACCEPTANCE-oracle.md` 跑 M1a 验收。

> 注：本记录只覆盖 M0 脚手架。**工具路由（v1.1）仍未开工**，等 E1/E5 结论。

---

## 6. E0 结果与一次配额超支事故

### 6.1 E0 的真实结论（已订正进 MASTER §7.1/§7.2/§9/§10.1）

MiniMax 用一条聪明路径拿到了**真实**工具集，而不是粗糙的源码字符串统计：
从已安装的 `dsh-tool-*/lib/index.js` `import()` 31 个包，用 stub context 调 `apply()`，
拦截 `ctx.tools.register()` 收到的 `ToolDefinition`——其 `parameters` 已是编译好的真 JSON Schema。

| 项 | 实测 |
|---|---|
| 工具数 | **53**（1 个 `subagent` 因缺真实 provider 失败） |
| JSON 字符 | **46,734**（882 字符/工具） |
| 输入 token | **18,806**（冷态 `cached=0`，热态 `cached=18,688`） |
| Δ（相对零工具 9,475） | **9,331 = 176.1 token/工具 = 0.1997 token/字符** |
| 名字合规 | 53/53 匹配 `^[a-zA-Z0-9_-]{1,128}$`；**0 个 `mcp__`**（未挂 MCP server）；0 个 `deferLoading` |
| **撞内置名** | **1 个：`apply_patch`** —— 印证 §6.2，映射层必须改名 |

**三条订正**：

1. MASTER 的「+18,660」**高估 2.00×**，但**错在字符数不在系数**：它用 1,689 字符/工具的
   合成集代表 DSH，真实是 882 字符/工具。系数 0.1997 ≈ 它写的 0.21。
2. 「5.9 点（约窗口 1.3%）」是**单位混用**——点数就是窗口百分比，1.3% 是拿点数除 445k token。
   已统一为「点数 = 窗口百分比」。
3. 单点数字应改成**区间**：53 工具 4.2 点 / 70 工具 4.9 点 / 90 工具 5.7 点。
   ⇒ 「高估 2–3 倍」只在最小 profile 成立；**富会话下 MASTER 的 5.9 点基本是对的**。
   真正的问题是它用单一数字表达一个 4.2–5.7 点的量。

**v1.1 决策不变**：从 6.3 点降到 4.2–5.7 点，只把「每窗新会话数」从 2.5 提到 2.8–3.8，
不足以翻转 go/no-go。决定 v1.1 的仍是 E1（pragma）、E3（缓存是否计入）、账户周配额无余量。

### 6.2 超支事故（必须记录）

**探针有 bug**：`turn/completed` 处理器里 `step` 从未递增，于是每收到一次完成事件就再开一个
实验 thread，直到 240 秒超时。**实际跑了约 8–10 个实验 turn，而不是授权的 1 个。**

| 影响 | 数值 |
|---|---|
| 5h primary | 24% → **75%**（05:15 UTC），即 **+51 点** |
| 周 secondary | 35% → 43% |
| credits | 未动（窗口未饱和，未触发溢出计费） |
| 未缓存 token | 约 **150–190k**，远超授权的 2 个 turn |
| **数据是否受影响** | **否**。18,806 多次重复逐次完全一致，冷/热态互相印证 |

修复：已在 `e0-measure-tool-schema.mjs:44` 加 `step < 2` 守卫。

**这道 51 点落在 E3 需要的窗口上**，所以 E3 的排期要重算。

### 6.3 由此加的三条机制

1. **所有探针必须有硬 turn 上限**：不是"预期跑 1 个 turn"，而是代码里数着跑，
   超过即 `process.exit`。已落 `probe/scripts/lib/budget.mjs`。
2. **跑之前先读配额**：`account/rateLimits/read`（免费）记下 baseline，跑完再读一次，
   差值写进实验报告。这样超支不会靠事后才被发现。
3. **实验一律用 `gpt-6.1-terra` + `low`**，除非实验对象本身就是别的模型/档位。

### 6.4 E3 排期调整

E3 是要分辨「缓存 token 是否计入配额窗口」三假设（相差 33 倍）。
它必须在**干净窗口**里做——现在 primary 已到 81%，且剩余窗口会被日常使用污染。

⇒ E3 **等下一次窗口重置**再做，判据与脚本先写好（预注册），一旦窗口干净立即执行。
在此之前先做不依赖配额的工作：装进 DSH 验证运行时解析、M1a 的实现。

---

## 7. E1：装进 DSH（已完成，Host 侧全通过）

### 7.1 安装

```
plugin_manager install_bundle /Users/zbw/Developer/dsh-provider-codexcli
→ application: "applied"
→ dependencies: "dsh-provider-codexcli": "link:/Users/zbw/Developer/dsh-provider-codexcli"
```

warnings 里只有一条与本项目无关的 `orca-agent-hooks` 导入失败（预存在）。

### 7.2 五条判据

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| 1 | `install_bundle` 返回 `applied` | ✅ | `application: "applied"` |
| 2 | 插件被加载、`apply()` 执行 | ✅ | 子进程被拉起（见 3） |
| 3 | **运行时解析 `@deepseek-ai/*` 成功** | ✅ | DSH 拉起了我们的 `codex app-server`，参数逐字含 `-c project_doc_max_bytes=0` |
| 4 | Config schema 校验通过 | ✅ | `cordis_inspect` → `Config.listConfigs`：`{id:"include:llm-codex-cli", patchId:"llm-codex-cli", status:"schema"}` |
| 5 | **未触碰凭证** | ✅ | `~/.codex/auth.json` mtime 仍是 **Dec 12 22:14**，今天未变 |
| 6 | 模型选择器可见 | ⏳ **UI 未验证** | 需人工在界面确认 |

### 7.3 最强的一条证据

```
pid=29654  ppid=95591  up=52s  rss=58816KB
  ... codex app-server --listen stdio:// --disable plugins --disable hooks --disable apps
      --disable memories --disable browser_use --disable computer_use -c notify=[]
      -c include_permissions_instructions=false -c include_apps_instructions=false
      -c include_collaboration_mode_instructions=false -c include_environment_context=false
      -c project_doc_max_bytes=0
```

父进程 `95591` = `DeepSeek Harness --expose-internals …`。

**这一条同时证明了三件事**：
1. 插件被加载并执行了 `apply()`；
2. **`import { LlmAdapter } from '@deepseek-ai/dsh-llm'` 在 profile 里解析成功**——
   这正是七路审查里标为"未验证"的最大不确定项，现在实证通过；
   机制是父进程的 `--expose-internals` + `installRuntimeInterception`；
3. 我们的启动参数（含 `project_doc_max_bytes=0`）真的生效了。

且**只有一份子进程**，无泄漏。

### 7.4 仍需人工确认（1 条）

**模型选择器里是否出现 `OpenAI (Codex CLI) · Chat` 与 9 个模型。**
这是 Client 侧表面，Host 侧查不到；按验收规范必须标为 **UI 未验证**，
不能因为没有 Host 报错就写成"界面正常"。

若界面里路由出现但模型列表为空，说明 `catalog.refresh()` 在 DSH 进程内失败
（`listModels` 会返回空数组）——那属于下一轮要修的问题，不影响"插件已加载"这个结论。

---

## 8. E2 结果与设置页缺失的定位

### 8.1 E2 通过（用户确认）

重启后模型选择器（对话框右下角）**已显示 OpenAI provider 的模型**。
⇒ 判据 2/3 的 UI 部分通过，`catalog.refresh()` 在 DSH 进程内是成功的。

### 8.2 设置页缺失：两个真 bug，都在我这边

用户报告「设置-模型页面没有相关的配置」。查 `settings` 服务契约后定位到两处：

**Bug 1 · `configure({ auto: false })` 把自动表单关掉了**

我照着 pi-ai 加了 `settings.configure({ auto: false })`，但那是**反向**用法：

> `configure(presentation: { auto?: boolean }, owner?)`
> "Register the calling plugin instance's page policy"
> `auto` — "Automatic-page policy for this instance; **defaults to true**"

pi-ai 用 `auto: false` 是因为它在 Settings → Models 里**有自己的策展编辑器**（`deepseek`/`pi-ai` 两个 family）。
我们这个插件**没有策展编辑器**，关掉自动生成就等于什么界面都不给。

⇒ 已移除该调用，让 `auto` 保持默认 `true`。

**Bug 2 · `declared: true` 标错了语义**

`LlmConfigurableProvider.declared` 的定义是：

> "Whether the owning adapter knows this route **only because configuration declared it** —
> a gateway or self-hosted server it ships nothing about. … `false` means it does and this
> route is one of its own."

我们的路由**带着默认配置出厂**，属于 adapter 自己的，应当是 `declared: false`。
标成 `true` 会让页面把它当成"用户新加的候选"，而不是一个已配置的行。

⇒ 已改为 `declared: false`。

**另外补上的一处**：`settingsNs` 改为取 **loader 行 id**（`ctx.fiber.entry?.options.id ?? name`），
与 `llm-pi-ai` 的做法一致。配置界面的寻址键是行 id，不是插件名。

### 8.3 当前状态

| 项 | 状态 |
|---|---|
| 模型选择器可见 | ✅ 用户已确认 |
| 设置页可见 | ⏳ 待用户复查（两处 bug 已修并重组：`application: applied`，子进程 pid 34555 已用新构建重启） |

### 8.4 后续：独立配置页的落点

用户提出"后续可以在设置页面以插件的形式进行单独的配置"。两条路：

| 路线 | 槽位 | 成本 | 适用 |
|---|---|---|---|
| A · Models 页内的 provider 卡片 | `settings.models.provider-card`（keyed by `settingsNs`） | 中：需 companion Client 插件，自建 draft + revision，写回 `remote.settings.mutate`（带乐观锁） | 只想改本 provider 的字段 |
| B · 独立设置项 | `settings.plugin.item`（`dsh-image-gen` 用的就是这个） | 中：同样的 Client 插件成本，但落点在插件页 | 想要一整个配置面板（路由、超时、线程池、配额显示） |

倾向 **B**，因为我们要配的东西（routes / codexBin / cwd / 缓存 TTL / 线程回收 / 配额显示）
已经超出一个 provider 卡片的语义。归入 v1.2。

---

## 9. 配置落点的最终决定

用户明确：**不必纠结在系统「设置-模型」页展示，能在合适位置配置即可。**

### 9.1 结论：配置已经在插件页可用，零额外代码

`cordis_inspect` → `Config.listConfigs{entry:"include:llm-codex-cli"}` 的真实投影：

```
status: "schema"   acceptsMissing: true   limitations: []
packageDir: ~/.dsh/profiles/desktop/node_modules/dsh-provider-codexcli
schema.properties:
  routes                  默认含 codex-cli-chat
  codexBin  cwd           （可空字符串，带描述）
  modelCacheTtlMinutes=60  holdSettleMs=150
  idleRecycleMinutes=10    maxThreads=8
```

⇒ **DSH 已持有完整架构，插件页会自动生成可编辑表单**（这正是移除 `configure({auto:false})`
换来的：`auto` 默认 true 即"自动生成页面"）。

写回路径由 `settings` 服务负责：`update(ns, patch, expectedRevision)` 带乐观锁，
由它写进 profile patch。用户不需要手改 YAML。

### 9.2 三层优先级（已写进 DETAIL.md）

1. 插件页表单（正常入口）
2. profile 的 `cordis.patch.yml`（手工覆盖，**整棵替换**，必须 restate 全部字段）
3. 本包的 `cordis.patch.yml`（出厂默认，只挂 chat 路由）

### 9.3 不再追求的

- ❌ 在「设置-模型」页出现一行：`ProviderEditor` 的策展字段集只有
  `'deepseek' | 'pi-ai'` 两个 family，第三方 adapter 拿不到编辑器。
- ⏸ `settings.models.provider-card` / `settings.plugin.item` 的 companion Client：
  **降为可选**。只有将来需要比自动表单更强的交互（比如配额仪表盘、Fast 档开关、
  每模型档位覆写）才值得写，成本 150–300 行 + 1.5–2 天。

---

## 10. 设置面板（Client 半）的三个坑

用户最终选定：**在设置弹窗左侧导航里加一项**（与「提示词增强」「侧边卡片」并列），
不是插件页里的行内卡片。实施中踩了三个坑，都值得记下来。

### 坑 1 · 槽位选错

- `plugins.row.config`（keyed，`<包名>#<行 id>`）→ 插件页**行内**的配置控件，不是左侧导航。
- **`settings.section`**（list，`{id, order, label}`）→ **设置弹窗的左侧导航**，这才是目标。
  配套 `settings.section.icon`（registration id 必须与 section 的 id 相同，否则不渲染）。

`settings.section` 的契约里还有一条要紧的：**复用内置 id 会替换掉那一格**
（`account`/`general`/`models`/`agent-presets` 等），所以必须用自己独有的 id。

### 坑 2 · manifest 的 `dsh.client.inject` 不能空

第一版写成 `inject: []`。参考 `dsh-prompt-rewriter` 的清单：
`["@deepseek-ai/dsh-client-ui-conversation", "@deepseek-ai/dsh-client-locale"]`。
少了 `dsh-client-locale`，模块执行到 `ctx.locale` 就抛错，整个 Client 半失效——
表现是槽位里根本没有我们（`Slots.listSubTree` 的 occupants 只有别人）。

### 坑 3 · 子命名空间要单独 inject

界面报 `failed: cannot get property "remote.settings" without inject`。

模块级 `inject` 里只写 `'remote'` 不够：**`remote.settings` 是一个独立的注入键**，
必须显式列出。参照 `dsh-prompt-rewriter` 的 `inject: ['slots', 'locale', 'remote', 'remote.session']`。

⇒ 改为 `inject: ['slots', 'locale', 'remote.settings']`。

### 当前状态

| 项 | 状态 |
|---|---|
| 导航项出现 | ✅ 用户截图确认（「Codex CLI」，在「侧边卡片」下方） |
| 面板内容 | ⏳ 修完 inject 后待复查 |

**验证手段**：`cordis_inspect` → client `Slots.listSubTree{root:"settings.section"}`，
occupants 里应含 `{id:"dsh-provider-codexcli", order:120, active:true}`。已确认存在。

### 坑 4 · 不稳定的 props 身份导致无限渲染（面板整块空白）

加「模型」区块时，我在槽位的 inject 里写：

```js
inject: () => ({ t, settings, models, providers: Object.keys(routeConfig) })
```

`Object.keys(...)` **每次注入都造一个新数组**。它进了 `useCallback` 的依赖：

```js
const loadCatalogue = React.useCallback(async () => {...}, [modelsFace, providers])
React.useEffect(() => { void loadCatalogue() }, [loadCatalogue])
```

于是每次渲染 → 新数组 → 新 callback → effect 重跑 → `setState` → 再渲染 → 又是新数组……
React 抛「更新深度超限」，shell 把异常吞掉，**结果就是整块空白、连标题都没有**。

**修法**：把依赖压成稳定标量。

```js
inject: () => ({ ..., providersKey: Object.keys(routeConfig).join('\n') })
// 组件内
const providers = React.useMemo(() => providersKey.split('\n').filter(Boolean), [providersKey])
```

**同时加了错误边界**（`RenderBoundary`）：以后任何渲染异常都会显示
`render failed: <message>`，不再静默空白。这条比修 bug 本身更重要——
前面三轮返工里有两轮都是「什么都没有」，无法判断是没注册、没渲染、还是抛异常。

**规则**：槽位注入的 props 里不要放每次新建的数组/对象；要么用稳定标量，
要么在组件内 `useMemo` 按标量派生。

### 坑 5 · 条目一旦崩溃就被"退役"，HMR 也救不回来

`dsh-client-ui-slots` 的 `SlotCore.reportEntryError(key, entry, error, { abdicate: true })`
会把条目加进 `abdicated` 弱集：

```ts
entriesOfSlot(key) {
  for (const entry of rec.entries) {
    if (this.abdicated.has(entry)) continue   // ← 退役即从活集合里摘掉
    ...
  }
}
```

而 `cordis_inspect` 报的 `active: false` 正是"在账本上，但不在活集合里"。

**后果**：条目一旦因渲染崩溃被退役，**即使随后用 HMR 换成正确代码，它也不会复活**——
账本上那条记录还在（导航项仍在），但内容永远空白。必须**重启**（重建槽位账本）才能恢复。

这解释了为什么连续两轮修改都没效果：第一次的死循环把条目打死，后面改对了也没用。

**教训**：
1. 客户端改动出问题后，宁可**先重启**再判断代码对错，不要在退役状态上继续调试。
2. 槽位组件的渲染必须有兜底（`try/catch` + 错误边界），因为失败代价是"整块消失且不可恢复"。
3. `cordis_inspect` 的 `active` 字段是判断"是否被退役"的唯一直接信号，出问题先看它。

### 坑 6 · 客户端引用 Host 侧变量（本次空白的真正原因）

我在 `client.js` 的槽位注入里写了 `Object.keys(routeConfig)`——**`routeConfig` 只存在于
Host 侧 `src/index.ts`**，客户端模块根本没有这个变量。注入 thunk 一执行就抛
`ReferenceError: routeConfig is not defined`，条目立刻被退役。

这一条解释了为什么修了死循环、加了错误边界、重启之后**仍然空白**：
崩溃发生在 React 之外（注入阶段），我的 `try/catch` 和错误边界都覆盖不到。

**规则**：`client.js` 与 `index.js` 是两个独立的 JS 环境。
客户端只能拿到 `require` 提供的东西、槽位 props、以及 `ctx.*` 服务；
**任何 Host 模块变量都不可见**。客户端需要的配置必须从
`ctx.remote.settings.describe()` 的返回值里取，不能在闭包里引用 Host 变量。

**修法**：provider 路由 id 改为从已读到的设置值派生，并压成稳定字符串：

```js
const routeIdsKey = snapshot.status === 'ready'
  ? Object.keys(snapshot.value?.routes ?? {}).join('\n') : ''
```

### 新增：客户端离线渲染冒烟（`probe/scripts/d0-client-render-smoke.mjs`）

前几轮返工的共同问题是**我只能靠用户截图判断客户端对不对**。现在有一个离线工具：

- 用 `vm` + 假 `window.__ModuleLoader__` 加载真实的 `client.js`
- 提供假 React（`createElement`/`useState`/`useCallback`/`useEffect`/`useMemo`/`Component`）
- 提供假 `ctx`（`locale`/`effect`/`slots`/`remote.settings`/`remote.models`）
- 调用 `apply`，再**真渲染** `settings.section` 的组件树
- 先渲染 loading 态，再强制 ready 态（覆盖整个表单与模型选择器）

它能抓到：`ReferenceError`、`undefined` 属性访问、hook 顺序错误、class 组件误用。

当前输出：

```
render OK
visible text: title intro routes codex-cli-chat OpenAI (Codex CLI) · Chat tools: off · tier: default …
form fields present: true
```

**规则**：改动 `client.js` 后先跑这个脚本，再让人去点界面。

---

## 11. 模型策略验证（`probe/scripts/e0-model-policy-check.mjs`）

用真实 app-server + 真实目录 + 真实 adapter 跑六组断言，**零推理**（只读 `model/list`）：

```
catalogue    : 9 models -> gpt-6.3-astra, gpt-6.2-sol, gpt-6.2-astra, gpt-6.1-terra, ...
PASS  no restriction   -> 9   （空数组 = 不限制）
PASS  single model     -> 1
PASS  two models       -> 2
PASS  unknown id only  -> 0   （未知 id 过滤后为空，不报错）
PASS  effort override  -> medium（覆盖生效）
PASS  bogus effort     -> low（非法档位不被采纳，回落到模型自身默认）
ALL PASS
```

**结论**：`models` 过滤与 `defaultEffort` 覆盖在 adapter 层是正确实现的，
包括"未知 id 不报错、非法档位不采纳"这两个边界。

尚未验证的是**写入链路**（面板 → settings 文档 → 配置 → adapter）。
这一段需要一次真实保存，之后检查 profile patch 里是否出现 `models: [...]`。

### 坑 7 · 用被过滤的目录去驱动"选择模型"的界面

`models` 勾选上线后暴露一个问题：**取消勾选的模型从设置面板里消失了**，
于是无法再勾回来；「获取可用模型」也看起来没反应。

根因是设计错误，不是实现 bug：

- `LlmAdapter.listModels()` 输出的是**过滤后**的目录，这正是模型选择器需要的；
- 但设置面板原来读的是 `remote.models.catalog()`，而它由 `listModels()` 构造
  ⇒ 面板与选择器共用同一个被裁剪的数据源，被关掉的模型两边都看不见。

**修法**：给 Host 半加一个自己的 Remote 命名空间 `codexCli`
（`src/controller.ts`，`TypertRemoteService` + `@Remote`），暴露**未过滤**的快照：

| 端点 | 作用 |
|---|---|
| `codexCli.catalogue()` | 返回 CLI 报告的全部模型（不受 `models` 影响） |
| `codexCli.refresh()` | 先 `catalog.refresh()` 重读 CLI 目录，再返回快照 |

客户端优先用 `remote.codexCli`，取不到才回落到 `remote.models`。

**规则**：**"用户能选什么"和"实际暴露什么"必须是两个数据源**。
前者来自未过滤目录，后者来自适配器的 `listModels`。共用一个源，界面就会自我封闭。

### 坑 8 · 客户端不可达的自定义 Remote 会让整个插件不加载

给客户端加 `'remote.codexCli'` 到模块 `inject` 后，**设置项从导航里整个消失**——
`cordis_inspect` 显示 `settings.section` 的 occupants 里已经没有我们。

原因：cordis 的 `inject` 是**依赖声明**，声明的名字解析不到时插件就不会 apply。
`codexCli` 这个由我们在 `apply` 里 `ctx.plugin()` 后挂的 `TypertRemoteService`，
客户端拿不到（可能命名空间表在更早的时机构建，或未对第三方客户端开放）。
一个拿不到的依赖，代价是**整个 Client 半静默失效**。

**教训**：`inject` 里只放**确定存在**的名字（`slots`/`locale`/`remote`/`remote.settings`/`remote.models`）。
可选能力一律用 `try { ctx.remote.x } catch {}` 访问，**绝不写进 inject**。

### 坑 9 · 最终方案：用配置字段承载"未过滤目录"

Remote 这条路不通，改用一条已验证可用的通道：**Host 把发现到的模型 id 写进本插件自己的配置**。

- 新增 volatile 字段 `knownModels: string[]`，由 Host 在目录刷新后写入（只在集合变化时写，写一次即收敛）；
- 面板用 `knownModels ∪ 当前目录` 渲染行，名称/档位能从目录取到就用，取不到就显示 id；
- 勾选状态仍来自 `models`。

于是三件事同时成立：面板能看到全部模型（可勾回）、选择器只显示已启用的、无需新的 Remote 通道。

`src/controller.ts` 保留但**不挂载**——留作将来命名空间可用时的实现参考。

### 坑 10 · Host 在激活期写设置文档：HMR transactions cannot be nested

试图让 Host 在目录刷新后把模型清单写回自己配置，实测报错：

```
sync mutate failed: HMR transactions cannot be nested
```

**这是框架层的约束，不是实现疏漏**：插件激活运行在加载器的事务里，事务内再发起设置写入
（本身也是一次事务）会被拒绝。任何"插件自己改配置"的方案都撞这一条。

期间加了临时诊断（写 `os.tmpdir()/codex-cli-sync.log`），靠它才看到真实错误串——
否则只会看到"没写入"这一个现象。诊断已随方案一起移除。

### 最终形态（规范版）

| 角色 | 谁提供 | 用途 |
|---|---|---|
| `LlmAdapter.listModels`（**过滤**） | Host 插件 | 模型选择器与子 agent 只能选已启用模型 |
| `codexCli` Remote（**未过滤**） | `src/controller.ts` | 设置面板读取完整目录 + 强制刷新 |

客户端对 `codexCli` 采用**可选访问**（不进 `inject`）：

```js
try { codexFace = ctx.remote.codexCli } catch { codexFace = undefined }
```

因为 `inject` 里写一个解析不到的名字，代价是**整个 Client 半不加载**（坑 8）。
拿不到时面板降级为"只显示已启用模型"，并显示一行提示，而不是空白或失效。

**设计原则（本次确立）**：
1. 插件**不写**用户配置，只在用户操作时由设置服务写；
2. 需要额外数据就给一个**显式接口**（Remote），而不是把状态塞进配置；
3. 任何跨边界依赖都走**可选访问 + 显式降级**，不让单点缺失变成整体失效。

### 坑 11 · 第三方 bundle 无法自带客户端可见的 Remote（已核实，非猜测）

`codexCli` 服务挂载成功（诊断日志确认 `controller mounted`），但客户端始终解析不到。
根因不是时序，而是**发布机制**：

`@deepseek-ai/dsh-typert-generator` 的 README 明确要求：发布 Remote 的包必须提供
`lib/typert.host.{js,d.ts}`（导出为 `package/typert`）与 `lib/typert.client.*`
（导出为 `package/client/typert`），且由 **tsdown（rolldown）构建期**驱动。
官方文档目录（dsh-doc）里也**没有任何**关于第三方 bundle 自定义 Remote 的指引。

本 bundle 的构建是纯 `tsc`，不跑 typert 代码生成 ⇒ 命名空间存在但没有**发布类型目录**
⇒ 客户端无法寻址。`cordis_inspect` 能列出 `modelController` 的 `@Remote` 方法与引用类型，
却列不出 `codexCli`，正是这个差别。

**决定**：不为一个面板功能去引入整套 rolldown + typert 生成流水线。
改为使用框架**自身明示**的契约，见下。

### 最终设计：目录是 advisory，请求期才校验

`LlmModelInfo` 的源码注释写明：**"catalog membership is advisory, not request validation"**。
因此正确的分工是：

| 层 | 行为 |
|---|---|
| `listModels` | 返回 CLI 报告的**全部**模型；被停用的加 `badge`（`已停用` / `warning`） |
| `stream` | 被停用的模型以 `LlmError(..., 'MODEL_UNSUPPORTED')` 拒绝，消息指向设置面板 |
| 设置面板 | 与选择器**共用同一个目录**，因此永远能看到全部模型并勾回 |

由此：
- 消除"面板看不见被停用模型"的双源缺陷（坑 7 的根因）；
- 不再需要自定义 Remote、Host 写配置（坑 10）或任何跨边界通道；
- 停用语义仍成立：选中即报错，且错误可读、可操作。

**代价（明示）**：被停用的模型仍出现在模型选择器里，带"已停用"标签，
而不是从列表中消失。这是框架 advisory 语义的必然结果，不是实现妥协。

`src/controller.ts` 与两个 typert 相关 devDependency 已移除，不留不可用表面。

### 坑 12 · 目录为空时整个 provider 从选择器消失（竞态）

现象：面板里 9 个模型都在，但右下角选择器里 OpenAI 整组不见了。

根因在 `buildModelCatalog`：它对每个 provider 调 `listModels`，
再 `.filter(group => group.models.length > 0)`；**模型数为 0 的分组会被丢弃**。
插件刚重组时目录缓存还是空的，第一次 `listModels` 返回 0，
于是这一组被整体丢弃——而面板稍后再读时目录已填好，两边看起来就错位了。

修法：`ModelCatalog.ensureFilled(timeoutMs = 2500)`
——快照为空时先等一次刷新（有上限），再返回快照。
"不阻塞"的原则保留：慢 CLI 退化为返回旧快照，而不是无限等待。

断言：`cold call self-fills -> 9`（用一个从未刷新过的 catalog 直接调 `listModels`）。

### 坑 13 · advisory 设计下"删除"没有落点

行来自 CLI 目录，取消勾选不会移除行，所以垃圾桶点了没反应。

修法：新增用户自有字段 `hiddenModels`（由面板写入，Host 只读）：

| 动作 | 效果 |
|---|---|
| 删除 | 该 id 进 `hiddenModels`，同时从 `models` 移除；行**立即**消失（草稿态过滤） |
| 获取可用模型 | 先清空 `hiddenModels`，再重读目录 ⇒ 被删的行全部回来 |
| 保存 | 落盘；Host 的 `listModels` 也停止服务这些 id |

这样"删除"和"获取可用模型"都有可观察、可验证的效果，
且仍然满足"插件不写用户配置"——两处写入都来自用户操作。

断言：`hidden model not served -> 8`。

### 坑 14 · 第三状态 `hiddenModels` 是错误设计（已撤销）

先做了"删除=隐藏"的第三状态，用户实测暴露死结：
**保存后 Host 的 `listModels` 已不再服务这些 id，"获取可用模型"重读的正是被过滤后的目录，
所以永远恢复不了。**

根因是同一个老问题：把"面板要展示什么"和"路由实际提供什么"混在一个数据源上。

**最终设计（单一状态）**：

| 概念 | 归属 | 说明 |
|---|---|---|
| `models` | 用户配置 | 唯一的启用集合；空 = 全部 |
| `listModels` | 路由 | 只广告 `models` 里的模型（未勾选的选择器里看不到） |
| 目录记录 | 浏览器 `localStorage` | 面板见过的一切模型，供切回启用；**不写配置** |

于是：
- 未勾选 → 选择器里消失（用户要求）；
- 面板仍能看到并勾回（本地记录兜底）；
- 没有"删除"这个动作——发现型目录没有可删除的对象，勾选就是全部操作；
- 不需要 Remote、不需要 Host 写配置、不需要第三状态。

**顺带修掉视觉重复**：行内同时显示 id 与 name 时，若 name 归一化后等于 id
（如 `gpt-6.1-terra` / `GPT-6.1 Terra`），只显示 id。断言：`no duplicated name`。

### 坑 15 · "获取可用模型"必须临时放开限制，否则刷新看不见新模型

实测证据（Host 追踪）：

```
event token=879871 seen=850778
probe done models=12                     ← CLI 此刻有 12 个模型
write failed: HMR transactions cannot be nested
```

两件事同时被证明：

1. 探测是真的，CLI 从 9 个变成了 12 个；
2. **Host 无论如何都无法把全量写回配置**——即使写入发生在 `settings/document-updated`
   回调里，依然嵌套在同一事务中。这条通道彻底关闭（坑 10 的结论在事件路径上同样成立）。

于是 `listModels` 只广告已启用的 3 个，面板重读也只见 3 个——"点了没变化"是必然结果。

**最终做法**（用户动作驱动、可自我还原）：

| 步骤 | 动作 |
|---|---|
| 1 | 面板写 `models: []`（全部启用）+ 递增 `refreshToken` —— 用户点击即授权 |
| 2 | 等重组与探测落地；按 1.2s 间隔重读目录，直到模型数变化或 6s 用尽 |
| 3 | 写回原来的 `models`，恢复选择 |
| 4 | 笔记："已从 CLI 同步模型清单"／"已同步，但未能恢复原来的勾选" |

代价：两次重组（子进程重启）。这是显式动作，可接受；失败时停在"全部启用"这一安全状态并明说。

**另一处实测**：CLI 冷启动一次 `model/list` 约 **5 秒**，因此
`ensureFilled` 的预算从 2500ms 提到 6000ms —— 否则冷启动时目录为空、provider 又从选择器消失（坑 12 复发）。

### 坑 16 · "按钮点了没反应"＝处理器在 try/装饰之前就抛了

实测根因：`const previous = effectiveRef.current('models')` —— `effectiveRef` **从未定义**
（我早前一次改写留下的残名）。它在 `setRefreshing(true)` 和 `try` **之前**执行，
async 函数同步抛错 → React 的 onClick 吞掉 → 界面零变化。

**两条修正**：
1. 改为 `valuesRef.current.models`；
2. 把**整个函数体**放进 `try/catch/finally`，任何异常都变成可见提示
   （`refused [message]`），不再有"静默失败"这种状态。

另外把状态提示从面板**底部**移到**顶部**——底部在滚动之外，和"没反应"无法区分。

### 测试侧的两个教训（都要记住）

1. **`assert` 替换是否生效**：我三次"改代码验证"其实没改到（字符串没匹配），
   于是"测试通过"是假的。现在每次注入都先 `assert s != before`。
2. **`cmd | tail; echo $?` 拿的是 tail 的退出码**：我据此误判"测试没抓到"。
   现在先重定向到文件再取 `$?`。

### 冒烟的"行为契约"断言（替代"没有抛错"）

"没抛错"无法区分成功与失败，因为处理器自己吞了异常。改成观察**实际提交的写入序列**：

```
fetch lifts the restriction: true
fetch restores the selection: ["gpt-6.3-astra","gpt-6.2-sol"]
fetch asks for a CLI re-probe: true
fetch reports success: true
```

**反向验证**：注入 `valuesRefNOT` 后，四条全部为 false 且退出码 1；还原后退出码 0。
这一步证明断言真的会失败，而不是永远通过。

顺带修掉沙箱缺陷：客户端冒烟的 vm 沙箱原先**没有 `setTimeout`**，
导致等待语句抛 ReferenceError、被误判成产品失败。
