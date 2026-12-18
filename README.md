**简体中文** | [English](README.en.md)

# 通过 codex CLI 在 DeepSeek Harness 中使用 OpenAI 模型

这是 DeepSeek Harness 的一个模型路由，通过本地已登录的 `codex` CLI 提供 OpenAI 模型。
它复用 CLI 已有的登录态：无需第二份凭证、OAuth 页面或 API key。

## 安装前需要了解的三件事

**`codex-cli-work` 是模型，不是 agent。** 它没有 harness 工具，但有 Codex 自带的命令工具；该工具在
Codex 的沙箱中运行，文件权限跟随对话设置的策略。如果你希望模型调用 DSH 自己的工具，请使用 provider
路由；这条路由负责回答问题，并在任务需要时运行命令。

默认 bundle 另提供 `codex-cli-agent`，供父 DSH Agent 通过 `subagent_codex_local` 委派本地
Codex CLI 子智能体。它**不出现在普通会话的模型选择器、搜索或 `/model` 中**，也不会发布模型到
公共模型目录；固定委派仍会按配置的严格模型启动。子会话使用 `codex-agent` tool-free preset，
Codex 用自身原生工具执行，不接收 DSH 工具；父模型必须本身支持 DSH 工具调用。条目会出现在
DSH 的 Subagents 面板，并在已完成回合的尾部显示受限的 `commandExecution` / `fileChange`
步骤摘要。

**它的工作在 harness 之外进行。** 它运行的所有内容都由 Codex 自己的系统沙箱执行，不经过
harness 审批；DSH 日志记录的是回答，而不是实际执行了什么。模型读取的内容会随对话一起发送给
模型提供方。

**它不会增加额度。** 它连接的是你已付费的 Codex 订阅：这是使用该订阅的另一种方式，而不是
第二份额度。

对话中的三种文件策略会在每一轮映射为显式的 Codex 沙箱策略，并由 Codex 自己的沙箱强制执行。
`workspace-write` 保留会话目录、`/tmp` 以及 app-server 继承的 `$TMPDIR`，关闭网络，且不加入
配置中的额外根；`read-only` 同样关闭网络。完整访问权限就是字面意思：Codex 可以读写当前
进程能访问的任何文件，包括 `~/.codex/auth.json`。

## 安装

DSH 会直接按发布形态运行链接目录，因此 `lib/` 已被提交，并由门禁保证与源码一致——但全新检出后
仍需要构建：

```bash
git clone https://github.com/MosCloud/dsh-provider-codexcli.git dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci --include=peer --no-audit --no-fund
npm run build
```

Loader 会按 profile 解析 bundle 名称，所以该 profile 必须能找到检出目录：

```bash
mkdir -p ~/.dsh/profiles/<profile>/node_modules
ln -sfn "$PWD" ~/.dsh/profiles/<profile>/node_modules/dsh-provider-codexcli
```

并非每个 profile 都已经有 `node_modules`；`-sfn` 让这一步在检出目录移动后仍可重复执行。

然后从下面两种方式中选一种启用——**不要两种都做**：

- **Bundle 路径。** 在 DSH 的插件管理器中启用 bundle。它会应用包自带的 patch，无需手写任何
  内容；它还会自行链接检出目录，所以上面的符号链接不再需要（保留也无妨，只有手动路径需要它）。
- **手动路径。** 向 `~/.dsh/profiles/<profile>/cordis.patch.yml` 添加这一项。**`id` 必须与下面
  完全一致**：设置面板通过这个 id 查找命名空间；改了名字后插件仍会加载，但设置面板会显示
  找不到命名空间。

  ```yaml
  - insert:
      - id: llm-codex-cli
        name: dsh-provider-codexcli
        config:
          routeDefaultsVersion: 3
          disabledDefaultRoutes:
            - codex-cli-agent
          routes:
            codex-cli-work:
              displayName: OpenAI (Codex CLI) · Work
  ```

  v0.2.2 对完全未声明 `routes` 的 profile 会先初始化 canonical 内置表（Work + Agent），
  再应用 `disabledDefaultRoutes`；上例则用 marker 3 和禁用 Agent 明确选择仅启用
  `codex-cli-work`，不初始化活动
  存储/Remote；完整开箱（同时加入
  `codex-cli-agent`、`codex-agent` preset 与 `subagent_codex_local` 工具行）推荐使用 Bundle
  路径，或按包内 `cordis.patch.yml` 自行声明完整组合。当前版本显式空 `routes: {}` 保留为空
  （legacy 仍按 v1/v2 规则），零路由配置可以加载。

包自身也会插入同一条记录。两种方式同时使用会重复注册路由，patch 文件本身已警告这会让一个路由
的状态泄漏到另一个路由。创建符号链接后，如果 bundle 已显示为启用，说明走的是 bundle 路径——
不要手动添加这一项。重启后，这一项应当恰好出现一次：

```bash
grep -c llm-codex-cli ~/.dsh/profiles/<profile>/cordis.patch.yml   # 手动路径为 1，bundle 路径为 0
```

（没有匹配时 `grep -c` 的退出码为 1，这正是 bundle 路径成功的情况——请读取数字，不要依赖退出码。）

打开插件设置，应看到 **Codex CLI** 页的 Flat Ledger 布局。“路由配置”区会列出 profile 中配置的
Work/Agent 行并标记“配置中”；这只表示设置快照中存在该配置，**不等同于运行时注册或健康**。
实际目录读取结果看“模型”区：成功时显示模型行和一句状态说明；“获取可用模型”按钮在读取时显示
“获取中…”，失败时固定说明位显示“获取失败，请检查 Codex CLI 后重试。”并锁定模型开关。若目录失败或
公共模型选择器缺少 Work 模型，再检查 CLI。

## 首次运行

1. **`codex` 必须在 `PATH` 中**——或者在设置中填写完整路径。使用 nvm、Homebrew 或 pnpm 时，
   GUI 应用继承的 `PATH` 中往往没有该二进制；`which codex` 会打印可粘贴的路径。
2. **CLI 必须已登录。** `codex login status` 应报告一个账户。这条路由不会自行登录。
3. **会话目录就是模型的工作目录。** 它会跟随会话切换目录，包括进入和离开 worktree。

## 设置面板中的选项

`codexBin`、模型开关和**第三方 Profile 提示词注入**开关。工作目录、模型目录缓存、空闲重新
附着窗口和线程池上限保存在配置文件中，通常不需要修改。

v0.2.3 使用单栏 Flat Ledger，**没有保存/撤销草稿**：Profile 与模型开关点击即写；CLI 文本在 Enter
或失焦时提交，输入停顿不写。每个字段的本地化错误/重试独立显示；Profile 有写入中提示，模型开关采用乐观更新、拒绝时
回滚到确认值（不渲染独立“写入中”），未知回执先重读核对。模型区只有一个稳定的模型列表，每行一个开关，不再有“全部/自选”按钮。

- **`models: []` 表示不限制**：所有当前模型启用，今后新增的模型也自动启用；非空数组表示显式启用
  的模型。开关状态只表达这一含义。
- 从 `[]` 关闭任一模型会写成“完整可用清单 − 该模型”的显式列表；在已有可信完整目录、用户主动
  重新打开最后一个缺失模型且集合恰好等于完整清单时，会归一写回 `[]`——因此重新打开所有模型后，
  未来新增模型默认也会启用。只有部分目录、挂载、外部同步或缓存都不会触发归一。
- 至少保留一个已确认可用模型：最后一项保持可聚焦但 `aria-disabled`，并说明“至少保留一个可用模型”。
  显式配置中的历史 id 可以移除；在 `[]` 下不在完整目录中的历史行保持原位置 OFF 且不可操作
  （“当前不可用”），不会再产生错误。显式模式中可以重新开启缓存里见过但本次尚未确认的模型，但它
  不会因此升级为“已确认”。
- 普通开关切换不重读目录、不重排、不插提示行、不丢焦点；关闭的模型留在原位 OFF。目录读取失败
  保留已有行和选择并锁定开关；获取成功后清空旧模型写入错误和重试。

“获取可用模型”先在浏览器记录恢复标记，再以 `models: [] + 新 refreshToken`（原本就是 `[]` 时
只写 token）抬起限制，等待 Host 真正重新探测 CLI、核对本次结果确为完整目录后恢复原选择；读取
期间的选择、token 与 revision 变化（包括外部 `[A,B] → []` ABA）不会被当完整目录，必要时限次
重读，仍不能证明则只作为部分证据或如实报错。成功不显示可见横幅，仅在读屏状态区播报更新数量；
失败在固定说明位显示一句可操作错误。真正的目录读取或完整目录核验失败才失效确认并锁定开关；
获取未执行（Host 拒绝 lift、锁获取失败、marker 写入失败）只说明原因、不制造恢复义务，也不锁死
已有有效清单。刷新需要浏览器 Web Locks：跨标签页互斥，期间模型编辑被阻止、
Profile 仍可写、CLI 提交延后；其他已打开标签页会保护外来刷新、在相同 token 代际下静默重新确认
并等待同一把锁。中断的刷新会在下次打开设置或恢复可写时核对并恢复；刷新恢复不会用旧模型集合覆盖
外部非空选择、未知 token 或来源不明/动态 `__jsExpr` 的模型配置。这里的保护只针对刷新恢复，不限制
用户主动编辑。没有 Web Locks 或浏览器存储不可用时刷新按钮禁用并显示真实原因并保持零写。

模型区说明只显示一句当前事实：`[]` 时“新模型也会自动启用。”；完整目录 + 显式时“关闭的模型不会
出现在对话的模型列表中。”；只有部分目录时“获取可用模型，查看其他选项。”；另有失败/恢复/路由
专属说明按优先级替换同一固定位置，不挤压模型列表。

设置页同时支持浅色/深色主题、键盘与读屏（开关为原生 button `role=switch`，常驻 polite/assertive
公告）、长模型列表折叠（超过 12 项先显示 8 项，展开后切换不收起）以及 720/430 窄屏布局。

页头会显示当前插件版本（例如 `v0.2.3`），表示当前加载的客户端构建版本，不代表 DSH 或
Codex CLI 的版本；版本值由 `package.json` 经 `npm run build` 同步到客户端。

## 行为、限制与内部实现

完整说明见 [`docs/DETAIL.md`](docs/DETAIL.md)——包括提示词开销、跨重启的 thread 复用、策略变化
如何作用于已有 thread，以及 CLI 死掉时会发生什么。DSH 也会在插件详情中展示这一页。

同一 DSH 会话的普通对话只绑定一个 Codex thread，绑定与展示状态会原子落盘并在重启后恢复。
成功完成的受管对话进入配置的 `threadSection`（默认 `DSH`）；换代时旧受管线程只有在提交、
完成回读和资格校验都通过后才移入历史分组 `DSH · 历史`，**不会自动删除或归档任何线程**。
失败、取消、外部改动或未知状态都保守保留，已有受管 placement 记录时按契约记为未决；首次失败/
取消和旧版本绑定不创建管理记录，原样保留。辅助/无会话请求不占绑定、不参与分组；把
`threadSection` 设为空字符串会关闭展示管理而保留普通续聊。
本版按**单插件实例、单写者**使用设计：热线程续聊不查询最新 turn，无法保证发现其他 Codex
客户端对同一线程的并发推进；外部改动保护只在冷恢复/恢复校验或移组前实际回读并发现异常时生效。

`codex-cli-agent` 的普通请求只接受 DSH subagent 会话（普通/sessionless 在 RPC 前拒绝），辅助
调用仍走 ephemeral；模型必须在 Codex 目录中且未被禁用，工具默认 `gpt-6.3-astra` 可在 profile
覆盖。Agent 模式按 itemId 聚合 agentMessage，只在成功终态交付确定的最终回答（优先
`final_answer`，否则最后非 commentary；只有 commentary 会报错），并关闭 DSH 自动重试，避免
已执行命令/文件变更被重复副作用重放。取消只尽力 interrupt，不回滚已执行改动。
`codex-cli-work` route（原 `codex-cli-chat`）的投影、流式、重试与线程行为保持不变。
Agent 不发布公共模型目录，因此可续聊子 Agent 不能再从模型菜单重新选择模型；其当前模型标签
可能显示为待选择，但固定委派、续聊、停止和活动摘要不依赖该菜单。

原生步骤只保存安全摘要（命令的可执行名、文件变更数量、状态/时间/省略计数；无完整参数、输出、
patch、路径或推理），存入插件自有 `storageDomain` 而非 DSH Session 日志，单 turn 上限 50 步/
256 字符/64 KiB；读取通过按 Session 资源授权的只读 Remote，客户端只在子会话已完成 turn 的
`conversation.chat.turnTail` 显示可折叠摘要。写失败/不可用只降级展示，不影响最终答案、绑定或
会话恢复。没有 preset registry 的 profile 中 agent 组合行等待服务，`codex-cli-work` 仍可用。
v0.2.2 的 v3 配置迁移把旧 `codex-cli-chat` 路由按重命名（不是新增）转为 `codex-cli-work`：
旧默认显示名更新为 Work，自定义名称与字段保留，`disabledDefaultRoutes` 中的旧 id 同步映射，
并把标记写回 profile；第二次启动不重复写入。主动删除的路由不会复活，双键或保留 Agent id 的
显式冲突会保守报告/拒绝而不覆盖。当前开发态不迁移历史 OpenAI 主 Agent / 子 Agent 会话、旧
模型选择或推理档位；无法无损转换的 `!!js` 动态 routes/禁用列表会告警并跳过持久化。
确实要维持纯 Work 时，在 profile 中设置
`disabledDefaultRoutes: [codex-cli-agent]`；显式声明同一路由 id 时以用户配置为准、不会被默认值覆盖。
该开关只控制路由注册，不会自动卸载独立声明的委派工具行。

普通对话会按结构化来源投影 DSH 注入内容：清理本路由不可用的 DSH 工具/CUA/PTC/技能目录等说明，
保留真实任务、子代理身份与汇报职责、项目指令、压缩摘要和工具结果；未知自定义提示原样保留；
已识别的第三方 profile 段默认不发送，开启上面的开关后原文保留。
当前轮 cwd、文件策略、网络限制和变化的 runtime/time 事实只进入当轮 `turn/start.input`，不写入
基础提示或绑定摘要；只有提醒没有新任务的请求会在任何 RPC 前被拒绝。绑定摘要采用投影后的
`history:v3`（磁盘容器仍兼容 v2），旧摘要经校验后安全重建；线程删除/展示策略不变。
辅助调用保持原 producer 提示，使用只读、无网络、无绑定的临时线程；本版不启用 compaction 提示裁剪。

**关于上下文占用显示：** DSH 内置的 `token-meter` 按 DSH 原始会话与请求头做启发式估算，
会把本路由实际不发送的 DSH 工具定义、技能目录以及尚未裁剪的第三方 profile 段计入面板数字；
这些数字不等于发往 OpenAI 的请求内容。实际发送给 Codex 的是投影后的 `baseInstructions` 和
当轮输入，其中不可用的 DSH 工具、CUA、PTC、技能目录说明已被移除；已识别的第三方 profile 段
默认不发送（可在设置中开启）。DSH 面板仍可能按原始会话计入这些段。真实 Terra 子代理的实测
对比与具体数字见 [`docs/DETAIL.md`](docs/DETAIL.md)。

## 开发

```bash
npm run verify            # 38 步：typecheck、build、协议/生命周期与 v0.2 离线探针、上下文投影、门禁、升级工具自检、包形态、fixture 摘要
npm run smoke             # 启动真实的 codex 子进程并读取模型目录（不调用模型）
npm run upgrade:audit     # 候选 CLI 静态协议审计（不改仓库、不调用模型）
npm run upgrade:check     # 静态审计 + 真实握手；加 -- --live 才跑一个真实隔离回合并消耗额度
```

`npm run verify` 是验收标准。它运行 `probe/scripts/` 下的探针；覆盖不到的部分——真实渲染、真实
DPR、打包安装——要在发布前按 [`docs/P2-7-MANUAL-WALK.md`](docs/P2-7-MANUAL-WALK.md) 做一次
简短的手动走查。[`probe/README.md`](probe/README.md) 说明了哪些探针是门禁、哪些只是调查快照。
Codex CLI 更新时先按 [`docs/CODEX-UPGRADE.md`](docs/CODEX-UPGRADE.md) 的 `audit → review →
promote` 流程和风险矩阵操作。

DSH 版本、本地声明和已审核的发行 tarball 是硬门禁；安装运行时文件与你本地安装的上游基线不同只会
作为信息性诊断列出，因为本地修补宿主是正常用法。需要确认纳入审核基线的运行时文件字节与上游一致时，再运行
`node scripts/check-versions.mjs --strict-runtime`。

公开路线图见 [`docs/ROADMAP.md`](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/ROADMAP.md)。
当前代码架构见 [`docs/ARCHITECTURE.md`](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/ARCHITECTURE.md)，
文档索引见 [`docs/README.md`](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/README.md)。

仓库坚持两条规则：

- **`lib/` 被跟踪，且必须与源码一致**——原因见安装章节，检查方式见门禁。
- **行为变更必须携带断言。** `docs/FIX-LOG.md` 中每个修复都记录在没有该修复时会失败的断言，
  并且探针已经验证修复前确实会失败。

版本间变化见 [`docs/CHANGELOG.md`](docs/CHANGELOG.md)。内部历史——评审轮次、验收记录、每个
协议决策背后的理由——在 [`docs/FIX-LOG.md`](docs/FIX-LOG.md) 和
[`docs/archive/`](docs/archive/) 中。
