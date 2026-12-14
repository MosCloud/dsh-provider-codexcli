# 状态清单 · dsh-provider-codexcli

> 基线：DSH `0.3.0-rc.1` ／ codex-cli `0.177.3`
> 图例：✅ 已完成 ／ 🔄 进行中 ／ ⏳ 未开始 ／ ⛔ 被阻塞

---

## A. 设计与评审（全部完成）

| # | 步骤 | 状态 |
|---|---|---|
| A1 | 需求理解与目标分层（表层/中层/深层） | ✅ |
| A2 | DSH LLM 接缝源码级分析（`dsh-llm` 契约） | ✅ |
| A3 | codex `app-server` 协议实测（帧格式、197 方法、dynamicTools、code-mode） | ✅ |
| A4 | 认证 / 出站流量 / 配额实测（TLS 抓包、refresh 轮换、credits 溢出） | ✅ |
| A5 | 初版设计 `DESIGN.md` + 实现梳理 `PLAN.md` | ✅ |
| A6 | 三路独立评审（GLM-5.4 / Kimi / MiniMax） | ✅ |
| A7 | 两轮交叉质询（含撤回 3–5 条初判） | ✅ |
| A8 | 评审终稿 `REVIEW-FINAL.md`（P0 清单、增删清单） | ✅ |
| A9 | DSH 0.2.2→0.3.0 增量评审（四路独立） | ✅ |
| A10 | 增量终稿 `REVIEW-030-FINAL.md` | ✅ |
| A11 | 总方案 `MASTER.md` | ✅ |
| A12 | **七路独立审查** MASTER（架构/契约/工程/协议/认证/破坏面） | ✅ |
| A13 | 七路裁决终稿 `REVIEW-MASTER-FINAL.md`（10 事实错误 + 12 缺口 + 分歧裁决） | ✅ |
| A14 | MASTER 全部订正（§3.3/3.4/4.2/5.4/5.5/6/7.1/7.2/8.3/9/10/12/13/14） | ✅ |

## B. 关键决策（全部已定）

| # | 决策 | 结论 | 状态 |
|---|---|---|---|
| B1 | provider 形态 | 进程内原生 `LlmAdapter`，不是 HTTP 代理 | ✅ |
| B2 | 传输层 | `codex app-server` NDJSON，复用 `JsonRpcLineTransport` | ✅ |
| B3 | 工具循环 | 主路径「pragma + 暂停—恢复」；inject 出口默认关闭 | ✅ |
| B4 | 路由与档位 | 路由即档位；v1.0 只挂 `codex-cli-chat` | ✅ |
| B5 | Fast 档位 | **挂起**，保留 `serviceTier` 管线 | ✅ |
| B6 | 认证 | 传输完全交给 CLI；**绝不刷新、不写 `auth.json`、不调 `account/login/*`** | ✅ |
| B7 | 两条路由两个 adapter 实例 | 防 `replayState` 串号 | ✅ |
| B8 | 类型来源 | `devDependencies` 装 npm 匹配版本（含 GLM-5.3 独立复核） | ✅ |
| B9 | 聊天路由形态 | 持久 thread + `turn/start`，**不是** ephemeral-per-request | ✅ |

## C. M0 实现（全部完成）

| # | 交付物 | 状态 | 证据 |
|---|---|---|---|
| C1 | `package.json`（`engines.dsh`、`dsh.bundle.patch`、`files` 含 `lib`） | ✅ | 版本守卫通过 |
| C2 | `tsconfig.json` + `tsconfig.build.json` | ✅ | `tsc --noEmit` 零错误 |
| C3 | `cordis.patch.yml`（只挂 chat 路由） | ✅ | — |
| C4 | `src/appserver.ts`（spawn / taming flags / 反向请求拒绝 / stderr 环 / 优雅关闭） | ✅ | 198 行 |
| C5 | `src/catalog.ts`（`data` 键 + 分页 + 上下文窗口 + TTL） | ✅ | 200 行 |
| C6 | `src/adapter.ts`（折叠系统提示 / 持久 thread / 流式 / usage / 看门狗） | ✅ | 394 行 |
| C7 | `src/index.ts`（每路由独立实例 / 目录注册 / 惰性启动 / 关闭） | ✅ | 163 行 |
| C8 | `locale/{en,zh}.json` + `icon.svg` + `docs/DETAIL.md` | ✅ | JSON 有效 |
| C9 | 构建产物 `lib/`（`.ts` 导入重写为 `.js`） | ✅ | 模块可加载，导出 4 个 |
| C10 | 版本守卫 `scripts/check-versions.mjs` | ✅ | 抓到真实 `cordis` 版本差异 |
| C11 | **零成本冒烟**（spawn→initialize→model/list→目录） | ✅ | 见 M0-PROGRESS §2 |
| C12 | **真实轮次冒烟**（3 轮，含 thread 复用与 usage 互斥） | ✅ | 见 M0-PROGRESS §3.5 |
| C13 | 修 adapter bug：`error` 帧被当终态 | ✅ | 真实轮次暴露 |
| C14 | 修 adapter bug：无空闲看门狗 | ✅ | 加 180s 上限 |
| C15 | 修 catalog bug：`model/list` 返回 `data` 不是 `models` | ✅ | 冒烟暴露 |
| C16 | 探针预算守卫 `probe/scripts/lib/budget.mjs` | ✅ | 已验证会抛错 |

## D. 实验

| # | 实验 | 状态 | 结论 |
|---|---|---|---|
| D1 | **E0** 真实工具集 schema 大小 | ✅ | 53 工具 / 46,734 字符 / **18,806 tokens / 4.2 点**；Δ 9,331 = 176.1 token/工具 |
| D2 | **E3** 缓存 token 是否计入窗口 | ⛔ | **等干净窗口**（primary 已 81%） |
| D3 | **E4** 挂起上界 600s 档 | ⏳ | — |
| D4 | **E5** 工具步 usage 合成方案 | ⏳ | v1.1 阻断项 |
| D5 | **E1** pragma 遵守率（加强版） | ⏳ | **设计已完成**（`EXP-E1-pragma.md` + 运行器 + 打分器），执行须在 E3 之后 |
| D6 | **E2** inject 出口可靠性 | ⏳ | E1 达标则降为可选 |

## E. M1a · v1.0 聊天路由

| # | 步骤 | 状态 |
|---|---|---|
| E1 | 装进 DSH（`install_bundle`）+ 验证运行时解析 `@deepseek-ai/dsh-llm` | ✅ **已完成**（Host 侧全通过） |
| E2 | 验证选择器出现 `OpenAI (Codex CLI) · Chat` 与 9 个模型 | ✅ **已完成**（用户确认） |
| E3 | `AUTH_EXPIRED` / `ACCOUNT_QUOTA` 错误映射（不可重试） | ⏳ |
| E4 | 配额展示（credits 一阶差分 + 线性外推，非 `rateLimitShownType`） | ⏳ |
| E5 | `purpose` 分流：`session-title`/`auto-review`/`timeline-report` → one-shot；`default = one-shot` | ⏳ |
| E6 | 系统章节增量处理（`resume`/`fork` 改 `baseInstructions`） | ⏳ |
| E7 | catalog 失败/陈旧显式化（写进 `LlmConfigurableProvider.error`） | ⏳ |
| E8 | `CONTEXT_WINDOW_EXCEEDED` 归一 + `streamIdleTimeoutMs` 声明 | ⏳ |
| E9 | 档位并集声明（防 codex 目录升级后 `UNSUPPORTED_REASONING_EFFORT` 硬抛） | ⏳ |
| E10 | 文件访问权限收窄（权限规则：只写 profile 与工作区） | ⏳ |

## F. M1b · 回归与故障矩阵

| # | 步骤 | 状态 |
|---|---|---|
| F1 | 按 `ACCEPTANCE-oracle.md` 跑 happy path 验收 | ⏳ |
| F2 | compaction 正例 + 七类负例 | ⏳ |
| F3 | active turn / 意外 steer / 中止 | ⏳ |
| F4 | catalog 失效与陈旧缓存 | ⏳ |
| F5 | 逐字段 usage 对账（`deriveTurnTokenUsage` 不为 `undefined`） | ⏳ |

## G. M2 · v1.1 工具路由（6 天，opt-in）

| # | 步骤 | 状态 |
|---|---|---|
| G1 | 工具声明层：统一前缀改名 + `mcp__` 改写 + 内置名 deny-list（自动生成） | ⏳ |
| G2 | 反向工具调用闭环（`item/tool/call` + 并行收齐） | ⏳ |
| G3 | `@exec yield_time_ms` pragma | ⏳ |
| G4 | turn 账本（终态判定 / `thread/revert` / 防意外 steer） | ⏳ |
| G5 | 最小重建（中断后必须与 M2 同批交付） | ⏳ |
| G6 | 工具步 usage 合成（E5 的落地） | ⏳ |
| G7 | 10 类反向请求全覆盖 | ⏳ |

## H. M3–M5

| # | 阶段 | 状态 |
|---|---|---|
| H1 | M3 历史对账与稳健性（前缀链摘要、fork、进程/可观测性/升级）5 天 | ⏳ |
| H2 | M4 体验（配额条、视觉按 `ImageRequestTarget` 0.3 签名、`structured_output`）2.5 天 | ⏳ |
| H3 | M5 打包（真实 tarball 验证、中英文、图标）1 天 | ⏳ |
| H4 | v1.2 companion Client（**可选**，仅在需要更强交互时） | ⏸ 降级 |

---

## 下一步（唯一在做的事）

**E3：错误映射与配额条**（M1a 的剩余部分）。
配置落点已定：插件页自动表单即可，不再追「设置-模型」页。

<details><summary>E1 原始判据（已完成）</summary>

选择它的理由：**零配额**，且是 M1a 其余所有验收的前提——插件如果在 DSH 里
`import { LlmAdapter }` 解析不到，后面全都白做。

判据：
1. `plugin_manager install_bundle` 返回 `application: applied`
2. 新会话的模型选择器出现 `OpenAI (Codex CLI) · Chat`
3. 展开能看到 9 个模型与各自档位
4. 发一句话得到流式回答
5. `~/.codex/auth.json` 的 mtime 未因本次操作改变
</details>

---

## 总量视图

| band | 内容 | 状态 |
|---|---|---|
| A–D | 设计、评审、决策、M0、E0 | ✅ **完成** |
| E | M1a（约 2 天） | 🔄 起点 |
| F | M1b（约 2 天） | ⏳ |
| D2–D6 | 剩余实验（依赖窗口） | ⏳ |
| G–H | M2–M5 + v1.2（约 15 天） | ⏳ |
