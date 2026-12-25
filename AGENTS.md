# AGENTS.md

本文件面向在本仓库工作的代码代理与维护者。开始修改前先读
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 和 [`docs/README.md`](docs/README.md)；
它们分别描述当前真实架构和文档权威层级；维护经验、已踩过的测试陷阱与边界原则见
[`docs/MAINTAINER-GUIDE.md`](docs/MAINTAINER-GUIDE.md)。

## 仓库职责

- `dsh-provider-codexcli` 是 DeepSeek Harness 的模型路由插件：通过本机已登录的 `codex` CLI
  提供模型，而不是走 OAuth/API key 直连。
- 本分支唯一默认 provider 是 `codex-cli`。主会话与子会话共用公开目录，以 DSH Session
  的真实 origin 判断委派职责，不以路由名或提示词猜身份。仅符合条件的内置 OpenAI 在线普通根
  主会话可通过 `thread/start.dynamicTools` 获得委派与继续协作工具：宿主同时提供
  `list_agents`/`send_message` 时为新建 `dsh_delegate`、选型查询
  `dsh_list_subagent_models`、列表 `dsh_list_agents` 和发送 `dsh_send_message` 四个；缺少继续
  协作所需宿主工具时保留前两个及旧能力前缀。其他请求仍不向 Codex 声明 DSH 工具，也不读取
  `options.tools`/`toolHistory`；Codex 原生命令仍可在其沙箱内运行。固定委派只认经确认的内置
  注册，不能按 ID 绑定自定义路由；旧版/自定义 agent 模式仍不公开模型。
- 模型路由、进程、绑定和目录逻辑分别在 `src/`；细节见 `docs/ARCHITECTURE.md`。

## 常用命令

```bash
npm run build              # src -> lib + 从 package.json 同步 client.js 版本常量；lib 由 git 跟踪
npm run verify -- --offline # 离线层（零真实 DSH/CLI/模型）；--host/--cli/--live 见 --help；当前 live/full 与未开放层显式 BLOCKED
npm run upgrade:audit      # 候选 Codex CLI 静态协议审计，不调用模型
npm run upgrade:check      # 静态审计 + 真实握手；不带 --live 不跑完整模型回合
```

- `npm run verify -- --offline` 跑类型检查、构建与全部离线假服务/包门/摘要检查；`--host` 追加隔离宿主/假 CLI（g0 --fake-path 假进程臂可运行；真实生命周期/live 仍 BLOCKED），`--cli` 追加可硬阻断推理的真实 CLI 检查（当前 e0 BLOCKED），`--live/--full` 需 `--authorized-by <id> --budget-turns <N>` 且在本阶段明确 BLOCKED。
  原始职责映射保留 38 项（35 子命令 + 3 尾检）；裸/仅 `--quiet`/未知/冲突参数退出 2 且零子进程。
- 旧全量 `npm run verify` 同时跑类型检查、构建、协议/schema 门禁、v0.1.1 离线假服务/存储探针
  （`v011-*`：协议契约、辅助所有权、store 契约、执行协调器、展示生命周期）、v0.1.2 上下文
  投影与辅助请求集成探针（`v012-context-projection-check.mjs`）、v0.2 离线探针（route/答复/
  activity+Gateway授权/隔离DSH集成/客户端turnTail）、客户端渲染、
  设置/持久化探针、真实 CLI 回合（`9a-thread-filing-check`、`g0-settings-live-check` 等）
  与包形态检查；**完整 verify 本身不是零模型调用**，真实回合
  可能消耗账户额度。禁止真实模型调用时不要执行完整 verify；只运行明确的离线子集，并如实
  报告未覆盖项。新增真实推理探针必须显式 opt-in（如 `--live`）；`i6-apply-persistence-check`
  等真实 CLI 快照不属于默认 verify，需单独授权运行。
- 不要运行清理真实用户会话、Codex 线程或 profile 的命令；不要读取/输出/修改
  `~/.codex/auth.json` 的内容。测试默认用假服务或临时隔离目录；既有真实 CLI 探针可能
  依赖本机 CLI 登录态，这是已知例外。

## 硬性约束

1. **`lib/` 是跟踪的构建产物**：DSH 以目录链接加载插件，直接读 `lib/`；不要手改 `lib/`。
   修改 `src/` 后运行 `npm run build`，并在允许提交时把源码与 `lib/` 一起提交。
   未提交新的 `lib/` 时，`check-lib-current` 失败是预期的开发中状态，不能宣称完整 verify 通过。
   `npm run build` 还会从 `package.json` 幂等同步 `client.js` 中带标记的 `PLUGIN_VERSION`
   常量；不要手写第二份版本值，也不要让 verify 自动修复漂移（由 d0 渲染探针检出）。
2. **行为变更必须带回归断言**。在 `probe/scripts/` 或后续 `tests/` 中用旧构建或针对性负控
   证明断言能识别错误实现。修复时把前置失败和修复结果记入 `docs/FIX-LOG.md`。
3. **不要随意移动/重排锚定证据**：
   - `lib/` 是普通源码构建产物：改 `src/` 后运行 `npm run build` 并同步提交，不需要走 CLI 升级流程；
   - `probe/codex-schema/`、`probe/app-server-ts/` 是协议版本证据，重新生成/调整须按
     `docs/CODEX-UPGRADE.md` 的 `audit → review → promote` 流程并同步锚点/校验；
   - `compat/`、`verified-compat.json` 依赖 DSH 兼容基线，变更需通过版本守卫；
   - `verify` 的 fixture digest 只保护其中明确列出的文件；不要手工修改这些受保护文件来绕过检查。
4. **升级 CLI 先审计**：按 `docs/CODEX-UPGRADE.md` 的 `audit → review → promote` 流程走；
   不凭记忆猜协议字段，不自行 OAuth、token 刷新或调用真实模型。
5. **文档要分层**：
   - 当前安装/使用：`README.md`、`README.en.md`、`docs/DETAIL.md`、`docs/DETAIL_EN.md`；
   - 当前架构：`docs/ARCHITECTURE.md`；
   - 维护经验与常见反模式：`docs/MAINTAINER-GUIDE.md`；
   - 当前计划：`docs/ROADMAP.md`（只写高层计划）；
   - 操作流程：`docs/CODEX-UPGRADE.md`、`docs/P2-7-MANUAL-WALK.md`；
   - 版本变化/验证账本：`docs/CHANGELOG.md`、`docs/FIX-LOG.md`；
   - 文档索引见 `docs/README.md`。
   带有“历史文档 / 不反映现行路线”标记的文件不是当前契约；`docs/archive/` 只保留证据，
   不要在归档中继续写新计划。
6. **详细版本设计、内部状态和工作清单留在本地开发区**（仓库外），不要新增根目录
   `STATUS.md` 或把长设计稿提交到公开仓库；公开仓库只保留高层 `docs/ROADMAP.md`。
7. **不要主动修改宿主 DSH、用户 profile 或其他 provider**；需要时先确认范围。
   不擅自创建 git commit、push 或 PR；只有用户明确要求才发布。
8. 发布插件时的 `package.json` `files` 白名单要同步到实际随包文档/脚本；只新增仓库开发文档
   时不要把开发文档误加入发布包。

## 开发与验收

- **以效率为牵引，以质量为保证。避免过度工程化和过度防御。严禁钻牛角尖，严禁无休止地扩大任务范围。**
  新增兼容逻辑、兜底或探针前，先明确要解决的 DSH 或 Codex 实际问题。达到本次验收标准后及时收口，
  不为假设中的极端情况反复追加要求。
- **先看完整场景**。改代码或测试前先读维护指南相关章节。修复问题先从 DSH 用户入口复现。
  设计功能时，对照常用场景和易误判反例；委派要区分用户点名的模型是执行者还是讨论对象。
- **先定规则，再小步验证**。按使用频率、出错后果和维护成本取舍，优先复用 DSH 和 Codex 的原生能力。
  复杂变更在计划或实施说明写清 DSH、插件和 Codex 各自的职责、要保留的行为、已知风险和验收方法。
  先跑通一个典型场景，验证关键假设，再按实测和反馈调整。
- **核对实际结果**。按改动范围检查 Codex 实收内容、DSH 回合结束状态和用户看到的答复。
  涉及线程、请求投影、权限或持久化时，独立复核实现与测试。能力变化时复核原有成功条件。
  修复后用回归测试锁定行为，可复用的判断写进维护指南。状态变更按需验证主会话、子会话、
  续聊和重启恢复。未受影响的路径复用已有证据。
- **核对交付版本**。记录候选提交和包摘要。获准安装后，使用验过的 `.tgz` 并核对安装文件。
  分开报告个人试用和公开发布结论。

## 文档/实现同步检查

- 行为或限制变化：更新 `docs/DETAIL.md`、`docs/DETAIL_EN.md`、`docs/CHANGELOG.md`、`docs/FIX-LOG.md` 和对应测试；
- verify 步骤数变化：更新 `README.md`、`README.en.md` 中的说明；
- 文档搬家：同步 `README*`、`package.json` 的 `files`、`scripts/verify.mjs` 及历史引用；
- 代码或测试变更提交前至少：`npm run typecheck`、受影响离线探针通过、`git diff --check`、
  `git status --short`；纯文档变更按需检查。`check-lib-current` 在未提交的新 `lib/` 上预期失败；
  获准提交后在干净候选上运行 `npm run verify -- --offline`。`--full` 仍有未开放的宿主、CLI
  和真实推理前置条件，单有授权参数不会解除 BLOCKED；不得把离线或假服务通过当作完整验证。
