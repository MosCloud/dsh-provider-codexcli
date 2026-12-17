# Roadmap

## 0.1.1 — ChatGPT / Codex 会话优化

- 同一 DSH 会话对应一个持久受管 Codex 线程；成功追加与安全换代保留原有权限语义。
- 成功完成的受管对话进入配置分组，换代时仅凭已提交证据将旧受管线程移入历史组，不自动删除或归档。
- 失败、取消、外部改动、未知结果与旧版本绑定保守保留；辅助与无会话请求不占绑定、锁或分组；空 `threadSection` 可关闭展示管理。

## 0.1.2 — 上下文投影与辅助请求优化

- 按结构化来源清理 Codex 路由中不可用或相互矛盾的 DSH 工具、技能、PTC 与审批提示，
  保留真实任务、子代理身份/汇报职责、项目指令、压缩摘要与工具结果。
- 将当前 cwd、文件策略、网络限制与变化的 runtime/time 事实放入当轮环境提示，不再进入
  线程身份摘要；仅提醒无任务的请求拒绝零 RPC，过滤性变化不触发无意义重建。
- 绑定摘要随投影后的语义上下文计算，兼容既有持久化数据并安全重建；辅助调用保持原 producer
  提示、只读、无网络、无绑定，不启用压缩提示裁剪。

## 0.1.3 — 子代理 runtime 提示清理与版本可见性

- 精确清理 Codex 路由下不可用的 `subagent` / `subagent_fork` delegation-depth
  runtime 提示，不影响宿主深度限制、动态上下文清理语义或线程复用。
- 设置面板显示当前生效的插件版本号，便于一眼确认升级/重启后实际加载的版本。

## 0.1.4 — 第三方 Profile 注入开关

- 增加第三方 Profile 提示词注入开关，默认关闭；仅对已识别的第三方 system prompt
  段生效，用户可在设置面板显式开启并透传，官方、项目指令、未知段与 IM 提示保持现状。

## 0.2.0 — `codex-cli-agent`

- 新增 DSH 本地 Codex CLI 子智能体能力 `codex-cli-agent`：将任务委派给本机 Codex CLI，由
  Codex 使用自身原生工具并在 Codex 沙箱中执行。
- 可从 DSH 侧栏进入对应子智能体会话，查看主要执行步骤和最终回复。
- 继续复用本机 Codex CLI 登录态；保留现有 `codex-cli-chat` 路由及其行为，`codex-cli-agent`
  与其职责分离。
- 子 Agent 使用 `codex-agent` tool-free preset（实际可调用 DSH 工具为空）；专用父工具
  `subagent_codex_local` 显式指定模型并沿用 DSH 的本地 spawn、续聊、停止和完成通知。
- Agent 回合只交付确定的最终回答：优先最后 `final_answer`；没有显式 final 时兼容仅完成
  partial 的最终非 commentary 文本，绝不把 commentary 当结论。不自动重试可能已有副作用的原生
  工具调用。原生 command/fileChange 以受限摘要独立持久化，并在已完成回合的 turn tail 展示；
  展示失败不影响回答、绑定或恢复。
- 无 preset registry 的 profile 保持 `codex-cli-chat` 可加载运行；真实桌面手工走查与完整 live
  verify 仍需单独授权。

本版本不计划将 DSH 工具注入 Codex。

## 0.2.1 — 路由默认值升级迁移

- 旧 profile 已显式保存的 `routes` 快照按版本标记自动补齐新内置 `codex-cli-agent`，保留
  既有聊天自定义与其他配置，并将 marker 原子持久化；重复启动幂等。
- `disabledDefaultRoutes` 支持显式维持纯聊天；当前版本之后主动删除的路由与显式同名路由
  均以用户配置为准。

## 之后（探索中，未承诺）

- 持续整理文档与测试分层，清晰区分当前架构、操作手册、验证记录与历史证据。
- 在出现真实维护需求后，按稳定边界继续拆分适配器与客户端维护单元。
