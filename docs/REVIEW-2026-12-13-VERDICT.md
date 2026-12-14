# 评审裁决 · 设置页 UI 统一 + 移除「思考强度」

评审对象：`docs/REVIEW-2026-12-13-UI-POLISH.md`（第一轮材料） + `docs/REVIEW-2026-12-13-ROUND2-BRIEF.md`（交叉轮简报）
评审人：`rev-minimax`、`rev-kimi`、`rev-glm`、`rev-glm53`（四个既有 agent，两轮独立 + 交叉）
主持人核实项：F1–F6（见简报 §0）

---

## 一、四方一致（全部 C1–C8 确认，无异议）

| 编号 | 问题 | 严重度 | 位置 |
|---|---|---|---|
| C1 | `outline:'none'` 关闭全局焦点环，键盘用户无焦点指示 | P1 | `client.js:163` |
| C2 | 卡片底色用 `bg-layer-2`、圆角用 `radius-md`；应为 `settings-card-fill` + `radius-xl` | P1 | `client.js:120-122` |
| C3 | `listBox/listRow` 仍硬编码 `rgba(127,127,127,…)` 与 `borderRadius:10` | P1 | `client.js:293-305` |
| C4 | 测试夹具残留已删字段（`preferredEffort` / `defaultEffort` / `holdSettleMs`） | P1 | `e0-...mjs:17-28`、`d0-...mjs:30,33` |
| C5 | 标题 20px/600、卡片 14px/600 偏离系统 18px/500、13px/500；层级应 h2/h3 | P1 | `client.js:128,133-140,612` |
| C6 | R4（旧键导致校验失败）不成立：schemastery 非 strict | — | 已关闭 |
| C7 | R5（失去路由级档位覆盖）属预期取舍，运行链路无残留假设 | — | 已关闭 |
| C8 | R8（整份 profile 正则）为过程性风险，需规范禁止；已恢复 24 行核对无误 | P2 | 流程 |

## 二、分歧点与结论

| 分歧 | 各方立场 | 裁决 | 依据 |
|---|---|---|---|
| D1 卡片令牌 | minimax/glm/kimi 主张改；glm53 首轮只提兜底值 | **改令牌**，兜底同步 `sm/md 8/12`、`xl 20` | F3 + `base.css:18-33` |
| D2 标题字号 | minimax 16px；glm/kimi 18px | **18px/500、条目 13px/500**；minimax 撤回 | F2 |
| D3 client inject 缺失 | minimax 判 P1 | **不成立**，minimax 撤回 | F4（`client.js:766`） |
| D4 图标来源 | glm 主张用 primitives；kimi/glm53 主张维持手绘 | **维持手绘为默认**，primitives 列为可选优化（P2） | 见下 |
| D5 刷新延迟归因 | glm 归因轮询；minimax/kimi 曾归因"两次重组" | **真实 CLI 探测（≈5s）+ 1.2s 轮询粒度**；"两次重组"说法不成立 | F1 + `client.js:510-514` |
| D6 刷新误报 / 只读态 | kimi P1+P2；minimax P1；glm/glm53 P2 | **误报 P1、只读态 P2** | kimi 证据：`d0` 在 `catalog(ok:false)` 下仍断言成功 |

**D4 补充证据（主持人亲核）**：`dsh-better-sidebar/lib/client.js` 运行时确有
`require("@deepseek-ai/dsh-client-ui-primitives/client")`，并使用 `Icon*OutlineMedium`；
该 bundle 在当前 profile 的 `settings.section` 占用者列表中出现过（即运行时解析成功）。
`IconTerminalOutlineMedium`、`IconCodeOutlineMedium` 也确实存在于已安装的 primitives。
故"不可行"不成立；但**为换字形引入运行时依赖**收益有限，故降级为可选优化。

## 三、第二轮新发现（均为既有问题，非本轮引入）

| 编号 | 问题 | 严重度 | 位置 | 归属 |
|---|---|---|---|---|
| N1 | `codexBin`/`modelCacheTtlMinutes`/`routes` 在 `apply` 取快照，volatile-only 保存不重挂 ⇒ 保存后静默无效；且 `src/index.ts:115-117` 注释与实际相反 | P1 | `index.ts:118,133-138,209` | 既有 |
| N2 | 会话中途换模型不生效（thread 建立后 `turn/start` 不带 model） | P1 | `adapter.ts:388-397,431-435` | 既有 |
| N3 | 按"已发送用户消息数"截取新输入，重试/重新生成会发出 `"."` | P1 | `adapter.ts:416-421,433` | 既有 |
| N4 | `loadCatalogue(force)` 的 `force` 是死参数 | P2 | `client.js:453` | 本轮 |
| N5 | `package.json.files` 含 `docs`（728 KB / 35 文件） | P2 | `package.json` | 既有 |

---

## 四、结论

- **本轮的 UI 与档位移除主线成立**，四方一致"有条件同意"，无 P0。
- **必须修（P1，6 项）**：C1、C2、C3、C4、C5、D6 误报；外加 N1 的**注释与提示**部分（机制修复另行设计）。
- **建议一并修（P2）**：D6 只读态、N4 死参数、N5 打包范围、aria 名称与 `aria-live`。
- **列入后续待办**：N1 机制、N2、N3（后两者属聊天路由正确性，优先于任何 UI 打磨）。
- **不做**：D4 换用 primitives 图标——收益仅字形，代价是新增运行时依赖与可见性风险。
