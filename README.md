**简体中文** | [English](README.en.md)

# 通过 codex CLI 在 DeepSeek Harness 中使用 OpenAI 模型

贡献与全新环境离线复现：[docs/CONTRIBUTING.md](docs/CONTRIBUTING.md)。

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

### 先选安装路径与依赖

- **Bundle（推荐，完整开箱）**：由 DSH 插件管理器启用包内 bundle，包含 Work、Agent、preset 与固定工具，无需手写 patch，也无需为插件手动创建检出目录符号链接。
- **手工路径（仅 Work）**：需要 profile `node_modules` 符号链接与下方手写 patch；适合只启用 `codex-cli-work`、不启用 Agent／活动摘要／固定委派的部署。

自检／开发依赖：Node.js 与 npm（构建、TypeScript 与离线探针）；`zstd`（部分 session／Agent 集成探针解压日志）；`sqlite3`（部分真实 CLI 探针只读核对线程数据库）；以及已安装且已登录的 Codex CLI 与可用账号（真实回合才需要）。DSH 由 `DSH_BIN` 或 `DSH_INSTALL_DIR` 指向；未提供这些工具／宿主集成探针会明确报错，不会伪装通过。原生 Windows 与 Linux 宿主支持 **NOT RUN（未验证）**；本仓库的离线 Node 门禁可在已安装平台运行，但不能据此宣称原生平台已获支持。

下方**只读注册检查**不会自动修改配置或修复 profile；实际安装／启用插件（npm build、符号链接、启用 Bundle 或写 patch）会改变目标 profile 或其依赖。判断注册应读取 YAML 原始层、有效 provider 表、工具行与 preset，而不是统计 `grep` 次数。

DSH 会直接按发布形态运行链接目录，因此 `lib/` 已被提交，并由门禁保证与源码一致——但全新检出后
仍需要构建：

```bash
git clone https://github.com/MosCloud/dsh-provider-codexcli.git dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci --include=peer --no-audit --no-fund
npm run build
```

锁文件使用标准 npm registry。默认源直接按上面的命令安装；若通过 npmmirror 镜像安装，可保持锁文件不变，单次追加：

```bash
npm ci --include=peer --no-audit --no-fund --registry=https://registry.npmmirror.com
```

仍在使用将 `resolved` 指向 `registry.npmmirror.com` 的旧锁文件时，可单次追加
`--replace-registry-host=registry.npmmirror.com` 将这些镜像主机映射到当前默认源；不要为此修改全局 npm 配置。

**手工仅 Work 路径的步骤：**

1. 让 profile 能找到检出目录：

   ```bash
   mkdir -p ~/.dsh/profiles/<profile>/node_modules
   ln -sfn "$PWD" ~/.dsh/profiles/<profile>/node_modules/dsh-provider-codexcli
   ```

2. 向 `~/.dsh/profiles/<profile>/cordis.patch.yml` 添加这一项（`id` 必须保持 `llm-codex-cli`，设置面板按此查找命名空间）：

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

**Bundle 路径**不需要上面的手工链接或 patch；在 DSH 插件管理器中启用包自带 bundle，它会自行提供完整 Work＋Agent、preset 与固定工具组合。不要同时做手工 patch：真正危险的是两个条目共享同一个 adapter／运行时状态，而不是单纯文件里出现 ID 的次数。合法 `insert`＋`override` 可以出现两处同一 ID；不同 ID 若落到同一 provider 也会冲突；两次 `insert` 是否注册两个 provider 取决于有效加载结果。判断安装请解析 YAML 原始层、有效 provider 表、工具行和 preset，不统计 `grep` 次数，也不以 Agent 公共目录为空或 CLI 是否启动判断已正确加载。

打开插件设置，应看到 **Codex CLI** 页的 Flat Ledger 布局。“路由配置”区会列出 profile 中配置的
Work/Agent 行并标记“配置中”；这只表示设置快照中存在该配置，**不等同于运行时注册或健康**。
实际目录读取结果看“模型”区：真实可信 live owner 目录视图（完整 `ready` 证据且写快照可写）可用时展示真实目录交集，允许显式开关并可通过“获取可用模型”重新读取；真实目录与允许范围交集为空时，普通模型选择器可能暂不显示 Work，可在设置页先启用一个真实可用模型再编辑。无受信 live owner 目录 Remote（或证据非完整/新鲜、快照不可写）时保持只读降级；Web Locks/浏览器存储不是模型编辑条件。旧版/混版未清退前仍不得视为安全切换。

## 首次运行

1. **`codex` 必须在 `PATH` 中**——或者在设置中填写完整路径。使用 nvm、Homebrew 或 pnpm 时，
   GUI 应用继承的 `PATH` 中往往没有该二进制；`which codex` 会打印可粘贴的路径。
2. **CLI 必须已登录。** `codex login status` 应报告一个账户。这条路由不会自行登录。
3. **会话目录就是模型的工作目录。** 它会跟随会话切换目录，包括进入和离开 worktree。

## 设置面板中的选项

`codexBin`、模型开关和**第三方 Profile 提示词注入**开关。CLI 留空并按 Enter/失焦会写入显式 `codexBin=""`（使用 PATH）；输入框下方按当前状态提供“恢复基础值”或“尝试恢复继承”，单独写入 `unset codexBin`，与显式空串不同。rc.4 宿主会把 `unset` 解析为当前基础值，且仅当整块插件配置等于基础值时删除覆盖：同一命名空间还有其他覆盖（例如显式 `models`）时，宿主会保留等于当前基础值的显式 `codexBin`（或显式 `null`）。页面据此显示四种状态：继承（使用上层设置，路径自动跟随变化，无草稿时不显示恢复操作）、与上层路径相同但不会自动跟随（操作“尝试恢复继承”）、自定义路径（操作“恢复基础值”）、暂时无法确认来源（不宣称继承，仍保留可用恢复操作）。成功结果只在真实回读确认后显示；仍有显式基础值时明确提示“已恢复基础路径，但当前配置仍保留此路径，不会自动跟随上层变化”。有未提交草稿时可“取消编辑”纯本地丢弃输入，不写配置；点击恢复也会先阻止该次失焦提交，只发送 `unset`，不先保存准备放弃的草稿。工作目录、模型目录缓存、空闲重新附着窗口和线程池上限保存在配置文件中，通常不需要修改。
附着窗口和线程池上限保存在配置文件中，通常不需要修改。

**当前模型编辑（06c/8R-B）的条件：**

- 显示：设置快照可读即可展示持久化 `models` 与最近一次成功 owner 目录视图的行和路由运行态；真实目录读取失败或 Remote 授权失效清除 live 派生行；设置快照 `writable=false` 禁用编辑但不必然清空已展示目录；partial/stale 等非健康状态禁用编辑并显示对应原因。客户端写证明的本地 5 s TTL 自然到期不再让健康列表变灰或显示过期警告：列表继续可操作，点击开关时系统按需重新校验；静置不触发后台轮询。
- “获取可用模型”：存在 live owner 目录 Remote 且没有挂起读取时可用；只重读 Remote，不写配置。
- 模型开关：要求设置快照可写、存在 live owner 目录 Remote，且当前展示为可信健康证据（`status:'ready'`、`complete:true`、`fresh:true`、可转换且至少有一条公开 chat 路由）；最后可用模型的保护在本地 TTL 过期后仍保留。写入前同步核对已有证据，并异步读取最新目录复核，要求同实例/来源代次/快照代次以及同一 routes/CLI/refreshToken 上下文，否则零写并报告准确原因（读取失败/目录未完成/已过期/已更新/设置冲突/无权限）。本地写证明过期后点击会先按需读取一次新鲜目录，证据一致才进入原有写前校验；过期点击可能多一次只读 Remote 请求。每次点击只产生一个目标修改意图，不因重复点击反向切换；无关设置变化造成版本冲突时，仍可按原有规则重新校验后重试一次（一次成功提交不等于一次物理写入请求）。模型写入 pending 期间开关禁用并显示“正在保存…”，重复激活按同一展示目标幂等；用户看到 OFF 后明确启用最后缺失项仍按 proof 归一为 `[]`。
- 上下文与失败：挂载与每次新连接（重连/reset/重启重建会话）各触发一次初始 live 目录读取；同上下文在途读取会合并，写前校验与手动刷新两种先后顺序均协调读取、不互相取消；同上下文成功确认及无关外部文档更新不额外写配置或后台重读，用户主动切换 Profile 仍正常写入。外部 `[]` 缺少完整证据或显式选择包含未知 id 时静默补读一次；点击“获取可用模型”只显式重读 Remote（不写配置）。CLI、路由或 refreshToken 变化立即撤销旧目录代次、在途读取、定时器与库存/写证明，旧回包不得解锁新上下文或覆盖新行。真实目录读取失败、畸形来源、failed DTO 或 Remote 授权失效统一清空 live 行并显示准确原因，包括跨写证明 TTL 的同源失败；设置快照只读禁用编辑但不必然清空已展示目录；被更新请求代次/刷新取代的旧请求失败只丢弃，不影响新行。写前读取跨过本地 TTL 但上下文与目录证据一致时正常完成；证据变化、partial/stale、失败、撤权仍零写并显示对应原因。成功重新获取只清除已解决的目录类错误，真实写冲突、写拒绝、未知结果及重试目标保留。
- **Web Locks 与 `localStorage` 不是模型编辑前提**：它们仅用于旧版 marker 历史提示/兼容显示缓存；不可用时只是不显示旧提示或不写缓存，不会把有可信 live owner 目录的模型开关降级为只读。无受信 owner Remote、证据不完整/非新鲜、无公开 chat 路由或快照不可写才是模型区只读的原因。Profile 与 CLI 按原契约可写。
- 若真实目录与允许范围交集为空，公共目录不合成 ghost 行、该 provider 可能暂不显示；设置页保留历史 selected id 为未确认/不可用，先启用真实模型后可移除历史，不会自动归一 `[]`。

旧页仍可通用 mutate，受控换版发布门保持未关闭。

浏览器里已有的旧版/新版刷新 marker 只读展示：仅当当前生效配置是显式 `[]`（不限）且记录的历史范围非空时，提示“当前不限，记录中曾为 `[ids]`”；文案明确这是历史记录、不能证明当前范围是误操作，也不自动恢复、不锁模型展示、不删除或覆盖 marker。明确点击“恢复为 `[ids]`”才会提交：恢复绑定当时所见 revision、连接/会话代次、token、marker 内容与目标列表，在独占写通道内重新读取并核对；设置仍为显式 `[]`、marker 未变化且可写才只写一次 `set models`，不写 `refreshToken`。冲突、未知回执、断线或任何变化都只重新读取并取消这次确认，绝不拿新 revision 自动重试。恢复成功后也不自动清理 marker；非空范围自然不再显示提示。未继承/来源不明（`modelsOrigin!=='explicit'`）的 `[]`、损坏/已完成 tombstone/token 不匹配/历史范围为空均不提供恢复按钮；没有 marker 的 `[]` 不会被推定为事故。

旧版页面仍可直接调用通用 mutate/lift，因此**混版风险仍未关闭**；受控换版（停写→排空→清退旧连接→核验→开放）属于发布门（8R-C2，当前 OPEN/BLOCKED）。模型区只读条件见上，不取决于 Web Locks 或浏览器存储。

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
旧版 v1 绑定文件只接受严格合法四字段（或完整 `cwd`+`mode` 六字段，可混排；过期行也须合法，`lastUsed=0` 合法），按可读但空表起步：不恢复旧线程、不推算摘要、不追溯分组。首次任何持久写前，先把原文件字节独占保存到同目录 `${文件}.legacy-v1.orig`（0600、sync、读回逐字节校验，已是可信同字节备份则复用），并在 rename 前复核源字节；成功后活动文件仅保留 v2 记录。任何非法行/未知版本/坏 UTF-8/读错整表阻断；首次迁移失败（备份冲突/权限/符号链接、临时写、源字节变化或消失、rename 或未知结果、超时后迟到失败）会进入本实例永久写围栏，覆盖其他会话已排队写；需停写、人工核查并重新加载新 store 才能恢复，不会自动用备份覆盖已提交 v2。备份默认永久保留；人工回退前必须停写并保留新旧两份。
本版按**单插件实例、单写者**使用设计：热线程续聊不查询最新 turn，无法保证发现其他 Codex
客户端对同一线程的并发推进；外部改动保护只在冷恢复/恢复校验或移组前实际回读并发现异常时生效。

有效绑定不会因空闲时间被冷加载淘汰（09a 策略 A）：重启后仍校验并尝试续用原线程，旧 inactive 历史保持惰性不复活；持久元数据随会话数增长，显式清理另行设计。

`codex-cli-agent` 的普通请求只接受 DSH subagent 会话（普通/sessionless 在 RPC 前拒绝），辅助
调用仍走 ephemeral；模型必须在 Codex 目录中且未被禁用，工具默认 `gpt-6.3-astra` 可在 profile
覆盖。Agent 模式按 itemId 聚合 agentMessage，只在成功终态交付确定的最终回答（优先
`final_answer`，否则最后非 commentary；只有 commentary 会报错）。本插件所有路由（Work 与
Agent）声明的 provider 自动重试均为零，避免已执行命令/文件变更被重复副作用重放；失败后
错误会提示先核对已产生的改动，显式重试仍是一次新的用户操作，CLI 回合内重试帧不受影响。取消只尽力 interrupt，不回滚已执行改动。
`codex-cli-work` route（原 `codex-cli-chat`）采用 17B 严格进度隔离：按 itemId/phase/completed 收集证据，成功终态后一次发布最终选中正文（首字可能延迟到回合完成），commentary 不混入正文，显式空 completed 不复活旧 delta，失败/取消不交付半截答案；仅无 completed 的单条纯 delta 旧协议在成功终态后兼容显示。自动重试同样为零。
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
npm run verify -- --offline # 离线层（不启动真实 DSH/CLI/模型）
npm run verify -- --host    # 离线层 + 隔离宿主/假 CLI 层（g0 --fake-path 假进程臂可运行；真实生命周期/live 与 9a live 仍 BLOCKED）
npm run verify -- --cli     # 离线层 + 真实 CLI 非推理检查（当前 e0 显式 BLOCKED）
npm run verify -- --help    # 模式说明；--list 列出职责，二者零子进程
npm run smoke             # 启动真实的 codex 子进程并读取模型目录（不调用模型）
npm run upgrade:audit     # 候选 CLI 静态协议审计（不改仓库、不调用模型）
npm run upgrade:check     # 静态审计 + 真实握手；加 -- --live 才跑一个真实隔离回合并消耗额度
```

`npm run verify -- --offline` 是离线验收入口；裸 `npm run verify`/仅 `--quiet` 会以退出码 2 拒绝并提示迁移。`--full/--live` 必须显式 `--authorized-by` 与 `--budget-turns`，且真实 live/full 在共同选型门与显式授权宿主/CLI 前置完成前仍明确 BLOCKED（Step 29），不代表实际全量通过。它运行 `probe/scripts/` 下的探针；覆盖不到的部分——真实渲染、真实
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
