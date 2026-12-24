# 文档索引与权威层级

本表说明各文档的用途和时效，避免把历史评审或旧计划当成当前实现契约。

## 当前有效

| 文档 | 用途 | 状态/备注 |
|---|---|---|
| [`../README.md`](../README.md) / [`../README.en.md`](../README.en.md) | 安装、使用、限制、开发入口 | 面向用户/贡献者，随发布维护 |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | 当前真实代码架构、模块职责、请求/线程/权限边界 | **当前架构的入口** |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | 新人贡献入口：依赖矩阵、无账号离线复现、构建/检查/交付 | 当前流程页面 |
| [`MAINTAINER-GUIDE.md`](MAINTAINER-GUIDE.md) | 工程经验、维护原则与常见反模式 | 当前维护实践，供后续开发参考 |
| [`DETAIL.md`](DETAIL.md) / [`DETAIL_EN.md`](DETAIL_EN.md) | DSH 中英文插件详情页，含命令、模型设置、路由注册状态和使用限制 | 随安装包发布 |
| [`ROADMAP.md`](ROADMAP.md) | 公开的高层计划 | 只放高层目标；不写详细设计或内部状态 |
| [`KNOWN-ISSUES.md`](KNOWN-ISSUES.md) | 已定位但暂缓处理的公开遗留问题、根因与候选方案 | 不代表修复承诺；处理前复核 |
| [`CHANGELOG.md`](CHANGELOG.md) | 版本变化 | 随发布更新 |
| [`CODEX-UPGRADE.md`](CODEX-UPGRADE.md) | Codex CLI 升级的 audit → review → promote 流程和风险矩阵 | 操作手册 |
| [`P2-7-MANUAL-WALK.md`](P2-7-MANUAL-WALK.md) | 自动化门禁之外的真实渲染/打包人工走查 | 发布前操作 |
| [`CUTOVER-RUNBOOK.md`](CUTOVER-RUNBOOK.md) | 验证旧版页面能否在升级后继续修改共享配置 | 仅限隔离实验；个人升级见 [README](../README.md#升级与回退) |
| [`FIX-LOG.md`](FIX-LOG.md) | 修复/验收证据账本（含前置失败断言） | 持续追加的验证记录，不是现行路线 |
| [`../AGENTS.md`](../AGENTS.md) | 面向代码代理/维护者的仓库规则与命令 | 仓库操作入口 |

## 历史文档（仅保留证据，不作现行契约）

- [`DESIGN.md`](DESIGN.md)、[`MASTER.md`](MASTER.md)：早期设计与协议调研/旧路线；
  顶部已标注历史/不反映现行路线。
- [`REVIEW-BRIEF-v0.1.0.md`](REVIEW-BRIEF-v0.1.0.md)、[`REVIEW-BRIEF-round2.md`](REVIEW-BRIEF-round2.md)：
  评审请求/问题清单。
- [`DECISIONS-round2.md`](DECISIONS-round2.md)、[`HANDOVER-round2.md`](HANDOVER-round2.md)：
  v0.1.0 修复轮次的决定与交接。
- [`archive/`](archive/)：过程评审核对、实验快照、旧计划与历史验收记录（35+ 文件）。

这些文件中的代码行号、文件路径、版本/步骤数可能已经过时；判断当前事实请使用
`ARCHITECTURE.md`、源码和 `scripts/verify.mjs`。

## 维护规则

1. 新增/更新文档前先确定它属于“当前使用”“当前架构”“当前操作”“验证记录”还是“历史证据”；
   历史文档只追加归档说明，不在其中继续写新路线。
2. 源码职责变更同步 `ARCHITECTURE.md`；外部行为/限制变更同步 `DETAIL.md`、`DETAIL_EN.md`、`CHANGELOG.md`、
   `FIX-LOG.md` 和测试。
3. 文档搬家需同时检查 README/AGENTS 链接、`package.json` 的 `files` 白名单、
   `scripts/verify.mjs` 的 docs 扫描与包形态检查。
4. 详细版本设计、内部状态与待办清单保存在仓库外的本地开发区，不提交到公开仓库；
   `ROADMAP.md` 只保留高层公开计划。不要新增顶层 `STATUS.md`。
