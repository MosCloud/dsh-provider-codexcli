# 第二轮 · 交叉印证简报

对象：`rev-minimax`、`rev-kimi`、`rev-glm`、`rev-glm53`
要求：读完本简报后，**逐条确认或反驳**，不要重复已达成一致的内容；有分歧给出证据（file:line）。
禁止修改代码。

---

## 0. 主持人已核实的客观事实（请以此为准，不要再凭印象）

| 编号 | 事实 | 证据 |
|---|---|---|
| F1 | **volatile-only 配置变更不会重挂插件**：加载器对"仅 config 变化且 `equalExceptVolatile` 通过"走 `_commitVolatile()`，不 re-apply。因此 `apply` 内取快照的字段（`codexBin`、`modelCacheTtlMinutes`、`routes`）**保存后不生效**；只有经 `Volatile#get()` 逐次读取的字段（`models`、`cwd`(线程)、`idleRecycleMinutes`、`maxThreads`、`refreshToken`）才立即生效 | `cordis-plugin-loader/src/config/entry.ts:158-166` |
| F2 | 系统设置分区标题 **18px / 500**，条目 **13px / 500**（不是 16px，也不是 20px/600） | `dsh-client-ui-settings-general/src/client/GeneralSection.module.css:14,16,36,38` |
| F3 | 系统卡片 = `--dsw-alias-settings-card-stroke` + `--dsw-radius-xl` + `--dsw-alias-settings-card-fill`；三个令牌都在主题包定义 | `dsh-client-remote-connection/.../RemoteConnectionSection.module.css:80-82`；`dsh-client-ui-agent-preset/.../AgentPresetSection.module.css:54-58`；`dsh-client-ui-theme/src/styles/base.css` |
| F4 | 客户端服务依赖确实已声明：`client.js:766` 有模块级 `inject: ['slots','locale','remote','remote.settings','remote.models']`；`package.json` 的 `dsh.client.inject: ['@deepseek-ai/dsh-client-locale']` 是**包预加载**列表，与 cordis inject 不是同一机制 | `client.js:766`；`package.json`；`client.js` 冒烟输出 `module inject: [...]` |
| F5 | `package.json.files` 含 `docs`（728 KB / 35 文件） | `package.json`；`du -sh docs` |
| F6 | 系统设置图标来自 `@deepseek-ai/dsh-client-ui-primitives`（官方同仓包，有 `exports`），但**第三方 client 运行时能否解析该包未验证** | `dsh-client-ui-settings-general/src/client/SettingsRoot.tsx:20-35`；`dsh-client-ui-primitives/package.json` |

---

## 1. 四方一致的问题（请逐条确认/反驳，一行一条）

- **C1** `client.js:163` `outline:'none'` 关闭了全局 `:focus-visible` 焦点环 → 键盘用户无焦点指示。**必修**。
- **C2** 卡片令牌用错：底色应为 `settings-card-fill`（现 `bg-layer-2`），圆角应为 `radius-xl`（现 `radius-md`）。依 F3。
- **C3** `client.js:293-305` 的 `listBox/listRow` 仍硬编码 `rgba(127,127,127,…)`，与"颜色一律来自令牌"自相矛盾。
- **C4** 测试夹具残留已删字段：`probe/scripts/e0-model-policy-check.mjs:17-28` 仍传 `preferredEffort`；`d0-client-render-smoke.mjs:33` 仍带 `defaultEffort`/`holdSettleMs`。
- **C5** 标题层级/字号偏离系统：本页 `h1` 20px/600、卡片 `h2` 14px/600；依 F2 应为 18px/500 与 13px/500，且本页宜用 `h2`、卡片用 `h3`。
- **C6** R4（旧配置键导致校验失败）**不成立**：schemastery 非 strict，未知键被保留不报错。
- **C7** R5（失去路由级档位覆盖）属已声明取舍，运行链路无残留假设。
- **C8** R8（整份 profile 正则）为过程性风险，需在规范层禁止；已恢复的 24 行经核对无误。

## 2. 需要收敛的分歧

- **D1（底色/圆角）**：minimax、glm、kimi 认为应改 `settings-card-fill` + `radius-xl`；glm53 只提到"圆角兜底值应为 8/12"。→ 依 F3，请确认是否同意"改令牌 + 兜底值同步为 8px/12px"。
- **D2（标题字号）**：minimax 记 16px/500；glm 记 18px/500；kimi 说"16/24/500 或 18/28/500"。→ 依 F2 为 18px/500，请确认。
- **D3（client 服务声明缺失）**：minimax 判 P1"缺 slots/remote.settings/remote.models 声明"。→ 依 F4 **不成立**，请 minimax 复核后撤回或给出反证。
- **D4（图标来源）**：glm 建议改用 `ui-primitives` 的 `IconTerminalOutlineMedium`；kimi/glm53 认为手绘 `currentColor` 符合约定。→ 依 F6，运行时可达性未验证。请给出：是否有第三方 bundle 成功解析该包的先例？若无，是否同意维持手绘并记为已知偏离？
- **D5（刷新延迟归因）**：glm 认为延迟来自 `client.js:510-514` 的固定轮询（最多 5×1.2s），而非"两次重组"；minimax/kimi 倾向后者。→ 请给出一致归因，并给出"是否应在本次一并优化"的判断。
- **D6（只读态与刷新误报）**：kimi 报 `[P1]` 只读时输入仍可编辑、保存按钮假可用、刷新失败仍报"已同步"；其余三方未提。→ 请三方判断该问题是否成立及其严重度。

## 3. 第二轮输出格式（≤500 字）

1. `C1–C8`：逐条 `确认 / 反驳（+证据）`；
2. `D1–D6`：逐条 `我的最终立场（可改判）+ 证据`；
3. 你认为被其他人**漏掉的 P0/P1**（≤2 条）；
4. 一句结论：`同意推进 / 有条件同意（列出必须修项）/ 不同意`。
