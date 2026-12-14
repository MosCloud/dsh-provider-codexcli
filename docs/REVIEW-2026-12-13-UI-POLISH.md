# 评审材料 · 设置页 UI 统一 + 移除「思考强度」独立选项

- 日期：2026-12-13
- 目标包：`dsh-provider-codexcli`（本地 bundle，profile `desktop`，DSH `0.3.0-rc.1`，codex-cli `0.177.3`）
- 本轮性质：**仅评审**。评审期间不得改动代码；改动需等用户确认。
- 材料来源：本轮改动涉及的文件与关键片段全部列在 §2；无 git 仓库，故以"文件清单 + 改动点 + 行号锚点"代替 diff。

---

## 1. 改动目的

### 1.1 目标 A：设置页 UI 与系统设置页风格统一

此前面板用一组硬编码的内联样式自绘（`rgba(127,127,127,…)` 边框、写死的 `#111318` 图标底板、
`#7dd3fc`/`#f0abfc` 描边），与 DSH 系统设置页（`账号与余额`、`通用设置`、`模型` 等）在
排版、间距、控件高度、配色来源上都不一致；且**图标写死颜色，日间模式下不协调**（用户明确要求：
"图标和标签页变成风格统一的白色图标（对于日间模式也要进行适配）"）。

要达成的效果：

1. 颜色一律来自应用主题令牌，随主题切换（夜间近白 / 日间变深）；
2. 结构与系统设置页一致：页标题 + 说明 + 若干卡片（卡片标题 + 细线分隔的行）；
3. 控件尺寸与系统一致（主输入/按钮 32px 高，`--dsw-radius-sm/md` 圆角）；
4. 导航图标改为线性字形，`stroke: currentColor`，无背景底板。

### 1.2 目标 B：移除「思考强度」独立选项

用户指令："有个单独的思考强度选项，删了。"
该选项是本 bundle 自造的**路由级默认档位覆盖**（`defaultEffort`），与 DSH 自带的
会话级思考档位选择器功能重叠。移除后档位完全由 CLI 目录提供（每个模型自带 `defaultEffort`）。

移除必须是**彻底**的：面板控件、配置字段、adapter 覆盖逻辑、文案、断言同步删除，不留死代码。

---

## 2. 改动范围与关键片段

### 2.1 `client.js`（817 行，本轮改动最大）

| 位置 | 改动 |
|---|---|
| L114 `const T = {…}` | 新增令牌表：`label/secondary/tertiary`、`border`、`cardStroke`、`cardBg`、`radiusSm/radiusMd`、`success/error`、`code`，每项形如 `var(--dsw-alias-label-primary, currentColor)` |
| L128–L180 | 新增版面常量：`pageTitle`(20px/600)、`pageIntro`(13px)、`card`、`cardHead`、`cardHeadTitle`、`cardRow`、`label`、`muted`、`field`(h32)、`primaryButton`(反色实心)、`ghostButton`、`smallGhostButton`、`actions`、`routeRow`、`codeStyle` |
| L203 `function Card(...)` | 卡片容器组件：头行（标题 + 可选右侧动作）+ 行区 |
| L314 `function ModelPicker(...)` | 移除档位下拉与 `defaultEffort` 入参；行内 `accentColor` 跟随主题；档位列表保留为只读提示 |
| L379 / L563 | 新增 `noteTone` 状态与 `setStatus(text, tone)`；状态提示移到页首并按语义着色 |
| L604 | `valuesRef` 发布渲染态（供刷新回调判断"是否读到新内容"） |
| L739 `function NavIcon(...)` | 重写为线性字形 `>_`：`viewBox 0 0 24 24`、`fill="none"`、`stroke="currentColor"`、`strokeWidth 2`、圆角端点；**删除**深色底板与硬编码色 |

删除的死样式：`headerRow`、`actionButton`、`cardTitle`、`iconButton`、`TrashIcon`，以及令牌 `radiusXs/hover/focus`。

关键片段（当前实现）：

```js
const T = {
  label: 'var(--dsw-alias-label-primary, currentColor)',
  tertiary: 'var(--dsw-alias-label-tertiary, currentColor)',
  border: 'var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
  cardStroke: 'var(--dsw-alias-settings-card-stroke, rgba(127,127,127,0.25))',
  cardBg: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.05))',
  radiusSm: 'var(--dsw-radius-sm, 6px)',
  radiusMd: 'var(--dsw-radius-md, 10px)',
  …
}
const field = { height: 32, padding: '0 10px', borderRadius: T.radiusSm,
  border: `0.5px solid ${T.border}`, background: 'transparent',
  color: T.label, font: 'inherit', fontSize: 14, outline: 'none' }
```

```js
function NavIcon({ size = 16, className } = {}) {
  const stroke = { stroke: 'currentColor', strokeWidth: 2,
    strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' }
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', className,
    fill: 'none', xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': true,
    style: { display: 'block', flex: 'none' } },
    h('path', { d: 'M5 7l5 5-5 5', ...stroke }),
    h('path', { d: 'M13 17h6', ...stroke }))
}
```

### 2.2 `src/index.ts`（222 行）

- `Config` 接口：删除 `defaultEffort: Volatile<string>`（原注释：路由级默认档位覆盖）。
- `Config` schema：删除 `defaultEffort: z.string().default('').volatile()`。
- adapter 装配：删除 `preferredEffort: () => config.defaultEffort.get()`。

### 2.3 `src/adapter.ts`（460 行）

- `RouteRuntime`：删除 `preferredEffort` 成员。
- `resolveModel()`：由 `return this.applyEffortPolicy(resolved)` 改回 `return resolved`。
- 删除私有方法 `applyEffortPolicy`（原逻辑：当目录含该档位时改写 `reasoning.defaultEffort`）。
- 删除随之不再使用的导入 `ReasoningEffortId`、`brandString`。

保留（**非**路由级覆盖，属目录只读投影）：`catalog.ts` 中的 `defaultEffort` 字段与
`defaultReasoningEffort` 映射；`resolveModel` 仍如实上报 CLI 给出的档位集合与默认档。

### 2.4 测试与脚本

- `probe/scripts/d0-client-render-smoke.mjs`：面板字段契约由
  `['codexBin','cwd','maxThreads','defaultEffort']` 改为 `['codexBin','cwd','maxThreads']`。
- `probe/scripts/e0-model-policy-check.mjs`：删除两条档位覆盖断言，新增
  `level comes from the CLI`（比较 `resolveModel` 上报值与目录值一致）。

### 2.5 配置迁移（`~/.dsh/profiles/desktop/cordis.patch.yml`）

- 本 bundle 行内**没有** `defaultEffort`（历史写入未包含该字段），schema 删除后无需迁移。
- ⚠️ **过程中发生一次越界修改**：清理脚本用
  `re.sub(r'\n\s+defaultEffort: [^\n]*', '', …)` 作用于**整个 profile**，误删了其他
  provider（`llm-pi-ai` 等）的 24 处 `defaultEffort`。
  已从备份 `cordis.patch.yml.bak-before-codexcli-20261213-132315` 按行对齐**只回填这 24 行**，
  逐条核对"取值 + 前 3 行上下文"完全一致（24/24），`plugin_manager` 复核 `llm-pi-ai` 仍为 `active`。
  当前文件另存 `cordis.patch.yml.bak-before-defaultEffort-restore`。

---

## 3. 关键实现思路

1. **令牌化而非主题探测**：不读 `useTheme()`、不判断明暗，把颜色全部交给
   `--dsw-*` 自定义属性；系统切主题时无需重渲染即可生效。
2. **卡片由组件承载**：`Card({title, action, children})` 统一头行与分隔，行内容自行决定；
   避免每个区块重复写边框/圆角。
3. **图标零底色**：去掉底板后，图标的可见性完全由 `currentColor` 决定 —— 这正是"白图标 + 日间适配"的实现方式，而不是两个硬编码色。
4. **移除档位的连锁清理**：按"UI → 配置 → 适配器 → 断言"顺序删除，每层都验证没有残留引用。
5. **状态提示上移**：此前提示渲染在面板底部（滚动之外），与"没反应"无法区分；现在在页首并带语义色。

---

## 4. 已知风险（供评审重点核查）

| # | 风险 | 说明 |
|---|---|---|
| R1 | **焦点可见性缺失** | `field` 设了 `outline: 'none'`，且内联样式无法表达 `:focus-visible`；键盘用户的输入框没有焦点指示。原实现同样如此，但本轮"统一风格"理应解决 |
| R2 | 令牌可能不存在 | `--dsw-alias-settings-card-stroke` 是按系统 CSS 推断的；若该令牌在某些主题缺失，仅回退到 `border-l2` 的 `rgba` 兜底，视觉略不同 |
| R3 | 无 hover/active 反馈 | 内联样式无法表达伪类，按钮/行没有悬停态；系统页面有 |
| R4 | 删除 volatile 配置字段的迁移面 | 本机已确认无该键；但**其他 profile / 其他机器**若存有 `defaultEffort`，schema 删除后是否会导致校验失败未验证 |
| R5 | 档位语义变化 | 用户失去"路由级统一档位"能力，只能逐模型使用 CLI 默认档或会话级选择；属预期取舍，但需确认是否有场景依赖旧行为 |
| R6 | 图标字形可读性 | `>_` 在 16px 可读；若 shell 以更大尺寸渲染（如 24px）风格偏简，且无 `className` 以外的主题化手段 |
| R7 | 语义层级 | 页面自带 `<h1>`，而对话框头部已有"设置"标题；是否存在重复标题层级问题 |
| R8 | 过程风险 | §2.5 的越界删除虽已恢复，但"正则作用于共享 profile"这一操作方式本身是风险点，需在规范上禁止 |
| R9 | 刷新交互成本 | 「获取可用模型」需两次重组（≈4–6s），冷探测约 5s；本轮未改动，但与 UI 同页展示，评审可一并评估 |

---

## 5. 验证结果（实测输出）

### 5.1 统一验证入口 `npm run verify`

```
✅  typecheck            351 ms
✅  build                371 ms
✅  version guard         62 ms
✅  client render smoke  6035 ms
✅  model policy check   6140 ms
ALL PASS
```

### 5.2 客户端渲染冒烟（`probe/scripts/d0-client-render-smoke.mjs`）

以假 React（含 `useState/useCallback/useEffect/useMemo/useRef/Component`）+ vm 沙箱加载真实
`client.js`，强制 ready 态渲染整页，并**实际调用**刷新按钮，观察其提交的写入序列：

```
render OK
visible text: title intro routes codex-cli-chat OpenAI (Codex CLI) · Chat tools: off · tier: default …
form fields present: true
all catalogue rows present: true
switched-off model still listed: true
no duplicated name: true
fetch lifts the restriction: true
fetch restores the selection: ["gpt-6.3-astra","gpt-6.2-sol"]
fetch asks for a CLI re-probe: true
fetch reports success: true
```

反向验证（注入未定义标识符）时四条 fetch 断言全部为 false 且退出码 1，还原后 0 —— 证明断言会真正失败。

### 5.3 策略检查（`probe/scripts/e0-model-policy-check.mjs`，真实 app-server）

```
PASS  catalogue narrowed      -> 1 (expected 1)
PASS  no badge needed         -> absent entries are simply absent
PASS  cold call self-fills    -> 9 (expected 9)
PASS  disabled model refused  -> gpt-6.2-sol
PASS  unknown id refused too  -> outside the enabled set
PASS  level comes from the CLI -> low
ALL PASS
```

### 5.4 视觉验证（人工截图）

- 设置左侧导航：`Codex CLI` 行图标为 `>_` 线性字形，颜色随标签；
- 页面：标题 20px/600、说明 13px、四张卡片（已注册路由 / 模型 / CLI 与工作目录 / 缓存与线程）、
  卡片头右侧「已启用 4 / 9」+「获取可用模型」、行间 0.5px 细线；
- 「思考强度」控件已不存在。

---

## 6. 请评审回答的问题

1. 令牌映射是否正确、是否有更合适的现有令牌（尤其卡片描边、卡片底色、次级文字）。
2. R1（焦点可见性）是否必须在本次修好，还是可延后；若必须，在"内联样式 + 无构建"约束下推荐做法。
3. 卡片结构（头行 + 行分隔）与系统页是否一致到位；间距/字重/圆角有无明显偏差。
4. 移除 `defaultEffort` 是否留下语义空洞（例如某处仍假设路由级默认档存在）。
5. R4 的迁移风险是否需要代码层兜底（例如 schema 容忍未知键）。
6. 图标方案（currentColor + 无底板 + `>_`）是否符合 DSH 约定；是否有必须传 `className` 之类的隐式要求。
7. 本轮改动是否引入任何违反 DSH bundle/plugin 规范的地方。
