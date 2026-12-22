**简体中文** | [English](README.en.md)

# 通过 codex CLI 在 DeepSeek Harness 中使用 OpenAI 模型

贡献与全新环境离线复现：[docs/CONTRIBUTING.md](docs/CONTRIBUTING.md)。

这是 DeepSeek Harness 的一个模型路由，通过本地已登录的 `codex` CLI 提供 OpenAI 模型。
它复用 CLI 已有的登录态：无需第二份凭证、OAuth 页面或 API key。

## 安装前需要了解的三件事

**主会话和子会话共用一个模型目录。** 0.3.0 个人体验版默认提供 `OpenAI (Codex CLI)`（`codex-cli`）。
在主会话直接选模型；进入子会话后，插件按 DSH 的会话身份保留委派职责，无须另选 Agent 路由。
两种会话都能使用 Codex 原生工具，但都不向 Codex 提供 DSH 工具。

在主会话或可续聊的子会话中，点击输入框右下角可换模型、调整推理强度；`/model` 用于选模。
显示的是当前选择，运行中改选只影响后续请求。子会话改选不影响父会话、其他子会话或全局默认。
DSH 0.3.0-rc.4 在主会话改选时也会尝试保存为新会话默认值。

支持 DSH 工具的父模型可以用 `subagent_codex_local` 派发本地任务。随包工具使用 `codex-agent`
预设。新任务出厂使用 `gpt-6.3-astra` 和该模型自己的默认推理强度（Auto），不继承父会话档位。
在宿主允许的范围内，可用 `model`、`reasoning_effort` 单次指定；只指定模型时按 Auto 处理。
模型未启用或档位不兼容时，专用委派会拒绝创建新任务。普通委派按自己的规则选型。
已有会话保留原选择。如果选中的模型被关闭，下一轮请求会被拒绝，不会自动换模。请重新启用该模型或改选可用模型。

Owner 可在「设置 → Codex CLI → Codex 专用委派」选择默认模型和推理强度，点击「保存组合」。
显示「已生效」后，新的 `subagent_codex_local` 和 `/codex-cli` 任务使用该组合，无需重启。
保存结果不明或其他页面已更改配置时，先点「重新读取」再决定是否修改；若提示尚未确认生效，请重启后核对。
要关闭专用默认模型，先保存另一组可用配置。模型开关还会独立保护最后一个可用模型。

**在使用 OpenAI (Codex CLI) 的主会话里，你可以直接输入命令派发任务，不必换主模型：**

```text
/codex-cli 评审当前分支
/codex-cli --effort auto --label "复核测试" -- 检查测试是否覆盖了错误分支
/delegate --provider PROVIDER_ID --model MODEL_ID -- 独立复核方案
```

前两例复用专用工具；第三例需替换为宿主允许的其他 provider 和模型，并启用原生本地委派及选模。
命令由你提交，经过 DSH 工具策略，Codex 本身不会自主调用 DSH 工具。短标题（默认取正文首行）
会随结果进入主会话上下文。**已受理不等于已完成**；断连后先查子任务，避免重复提交。
详见[命令与审批限制](docs/DETAIL.md#dispatching-from-a-codex-main-session)。

**Codex 原生工具在 harness 之外运行。** 它们由 Codex 自己的系统沙箱执行，不经过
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

- **Bundle（推荐）**：在 DSH 插件管理器启用随包配置，一次加载模型路由、子会话预设和固定委派工具。
- **手工路径（仅加载模型路由）**：用 profile `node_modules` 符号链接与下方 patch；不安装预设和固定委派工具。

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

**手工加载模型路由：**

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
           routeDefaultsVersion: 4
           routes:
             codex-cli:
               displayName: OpenAI (Codex CLI)
               mode: chat
               tools: false
               serviceTier: default
   ```

**不要重复安装。** 启用 Bundle 后无需手工链接或 patch。排查重复挂载时核对实际 provider、工具和预设注册，不要只数 YAML 里出现的 ID。

打开插件设置，应看到 **Codex CLI** 页的 Flat Ledger 布局。“路由配置”区会列出 profile 中配置的
路由并标记“配置中”；这只代表设置快照中的配置，**不等于已注册或运行正常**。
实际目录读取结果看“模型”区：真实可信 live owner 目录视图（完整 `ready` 证据且写快照可写）可用时展示真实目录交集，允许显式开关并可通过“获取可用模型”重新读取；真实目录与允许范围交集为空时，普通模型选择器可能暂不显示该提供方，可在设置页先启用一个真实可用模型再编辑。无受信 live owner 目录 Remote（或证据非完整/新鲜、快照不可写）时保持只读降级；Web Locks/浏览器存储不是模型编辑条件。旧版/混版未清退前仍不得视为安全切换。

## 首次运行

1. **`codex` 必须在 `PATH` 中**——或者在设置中填写完整路径。使用 nvm、Homebrew 或 pnpm 时，
   GUI 应用继承的 `PATH` 中往往没有该二进制；`which codex` 会打印可粘贴的路径。
2. **CLI 必须已登录。** `codex login status` 应报告一个账户。这条路由不会自行登录。
3. **会话目录就是模型的工作目录。** 它会跟随会话切换目录，包括进入和离开 worktree。

## 设置面板中的选项

除单独保存的专用委派组合外，还可设置 `codexBin`、模型开关和**第三方 Profile 提示词注入**开关。CLI 留空并按 Enter/失焦会写入显式 `codexBin=""`（使用 PATH）；输入框下方按当前状态提供“恢复基础值”或“尝试恢复继承”，单独写入 `unset codexBin`，与显式空串不同。rc.4 宿主会把 `unset` 解析为当前基础值，且仅当整块插件配置等于基础值时删除覆盖：同一命名空间还有其他覆盖（例如显式 `models`）时，宿主会保留等于当前基础值的显式 `codexBin`（或显式 `null`）。页面据此显示四种状态：继承（使用上层设置，路径自动跟随变化，无草稿时不显示恢复操作）、与上层路径相同但不会自动跟随（操作“尝试恢复继承”）、自定义路径（操作“恢复基础值”）、暂时无法确认来源（不宣称继承，仍保留可用恢复操作）。成功结果只在真实回读确认后显示；仍有显式基础值时明确提示“已恢复基础路径，但当前配置仍保留此路径，不会自动跟随上层变化”。有未提交草稿时可“取消编辑”纯本地丢弃输入，不写配置；点击恢复也会先阻止该次失焦提交，只发送 `unset`，不先保存准备放弃的草稿。工作目录、模型目录缓存、空闲重新附着窗口和线程池上限保存在配置文件中，通常不需要修改。

**当前模型编辑（06c/8R-B）的条件：**

- 显示：设置快照可读即可展示持久化 `models` 与最近一次成功 owner 目录视图的行和路由运行态；真实目录读取失败或 Remote 授权失效清除 live 派生行；设置快照 `writable=false` 禁用编辑但不必然清空已展示目录；partial/stale 等非健康状态禁用编辑并显示对应原因。客户端写证明的本地 5 s TTL 自然到期不再让健康列表变灰或显示过期警告：列表继续可操作，点击开关时系统按需重新校验；静置不触发后台轮询。
- “获取可用模型”：存在 live owner 目录 Remote 且没有挂起读取时可用；只重读 Remote，不写配置。
- 模型开关：要求设置快照可写、存在 live owner 目录 Remote，且当前展示为可信健康证据（`status:'ready'`、`complete:true`、`fresh:true`、可转换且至少有一条公开 chat 路由）；最后可用模型的保护在本地 TTL 过期后仍保留。写入前同步核对已有证据，并异步读取最新目录复核，要求同实例/来源代次/快照代次以及同一 routes/CLI/refreshToken 上下文，否则零写并报告准确原因（读取失败/目录未完成/已过期/已更新/设置冲突/无权限）。本地写证明过期后点击会先按需读取一次新鲜目录，证据一致才进入原有写前校验；过期点击可能多一次只读 Remote 请求。每次点击只产生一个目标修改意图，不因重复点击反向切换；无关设置变化造成版本冲突时，仍可按原有规则重新校验后重试一次（一次成功提交不等于一次物理写入请求）。模型写入 pending 期间开关禁用并显示“正在保存…”，重复激活按同一展示目标幂等；用户看到 OFF 后明确启用最后缺失项仍按 proof 归一为 `[]`。
- 上下文与失败：挂载与每次新连接（重连/reset/重启重建会话）各触发一次初始 live 目录读取；同上下文在途读取会合并，写前校验与手动刷新两种先后顺序均协调读取、不互相取消；同上下文成功确认及无关外部文档更新不额外写配置或后台重读，用户主动切换 Profile 仍正常写入。外部 `[]` 缺少完整证据或显式选择包含未知 id 时静默补读一次；点击“获取可用模型”只显式重读 Remote（不写配置）。CLI、路由或 refreshToken 变化立即撤销旧目录代次、在途读取、定时器与库存/写证明，旧回包不得解锁新上下文或覆盖新行。真实目录读取失败、畸形来源、failed DTO 或 Remote 授权失效统一清空 live 行并显示准确原因，包括跨写证明 TTL 的同源失败；设置快照只读禁用编辑但不必然清空已展示目录；被更新请求代次/刷新取代的旧请求失败只丢弃，不影响新行。写前读取跨过本地 TTL 但上下文与目录证据一致时正常完成；证据变化、partial/stale、失败、撤权仍零写并显示对应原因。成功重新获取只清除已解决的目录类错误，真实写冲突、写拒绝、未知结果及重试目标保留。
- **Web Locks 与 `localStorage` 不是模型编辑前提**：它们仅用于旧版 marker 历史提示/兼容显示缓存；不可用时只是不显示旧提示或不写缓存，不会把有可信 live owner 目录的模型开关降级为只读。无受信 owner Remote、证据不完整/非新鲜、无公开 chat 路由或快照不可写才是模型区只读的原因。Profile 与 CLI 按原契约可写。
- 若真实目录与允许范围交集为空，公共目录不合成 ghost 行、该 provider 可能暂不显示；设置页保留历史 selected id 为未确认/不可用，先启用真实模型后可移除历史，不会自动归一 `[]`。

旧页仍可通用 mutate，受控换版发布门保持未关闭。

浏览器里已有的旧版/新版刷新 marker 只读展示：仅当当前生效配置是显式 `[]`（不限）且记录的历史范围非空时，提示“当前不限，记录中曾为 `[ids]`”；文案明确这是历史记录、不能证明当前范围是误操作，也不自动恢复、不锁模型展示、不删除或覆盖 marker。明确点击“恢复为 `[ids]`”才会提交：恢复绑定当时所见 revision、连接/会话代次、token、marker 内容与目标列表，在独占写通道内重新读取并核对；设置仍为显式 `[]`、marker 未变化且可写才只写一次 `set models`，不写 `refreshToken`。冲突、未知回执、断线或任何变化都只重新读取并取消这次确认，绝不拿新 revision 自动重试。恢复成功后也不自动清理 marker；非空范围自然不再显示提示。未继承/来源不明（`modelsOrigin!=='explicit'`）的 `[]`、损坏/已完成 tombstone/token 不匹配/历史范围为空均不提供恢复按钮；没有 marker 的 `[]` 不会被推定为事故。

旧版页面仍可直接调用通用 mutate/lift，因此**混版风险仍未关闭**；受控换版（停写→排空→清退旧连接→核验→开放）仍是公开发布的阻塞项（33B / 8R-C2）。个人体验版仅支持单人停机换版，不支持新旧页面混用。模型区只读条件见上，不取决于 Web Locks 或浏览器存储。

设置页同时支持浅色/深色主题、键盘与读屏（开关为原生 button `role=switch`，常驻 polite/assertive
公告）、长模型列表折叠（超过 12 项先显示 8 项，展开后切换不收起）以及 720/430 窄屏布局。

页头会显示当前插件版本（例如 `v0.3.0`），表示当前加载的客户端构建版本，不代表 DSH 或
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

内置路由只接受当前目录中可用、已启用的精确型号和受支持的推理档位。无法确认目录时先刷新，
不会换用其他模型。普通会话与子会话都在成功终态后一次交付正文，过程说明不会混入答案。
子会话优先选择 `final_answer`，否则选择最后一条已完成的非 commentary 答案；
主会话兼容仅有一条纯文本增量、没有完成项的旧回合。失败或取消不会发布半截答案。
插件不自动重放请求。取消不会回滚已经执行的改动，手动重试前请先核对工作区。

原生步骤只保存安全摘要（命令的可执行名、文件变更数量、状态/时间/省略计数；无完整参数、输出、
patch、路径或推理），存入插件自有 `storageDomain` 而非 DSH Session 日志，单 turn 上限 50 步/
256 字符/64 KiB；读取通过按 Session 资源授权的只读 Remote，主会话和子会话分别在输入框上方
显示执行耗时与正在进行的安全步骤，并行步骤分行显示。没有工具步骤时只显示运行状态和耗时。
同一回合插话后，进度跟随后续执行。回合结束后临时进度消失，最后一次执行有步骤时，
正文下方保留一份可展开的摘要，区分完成、失败和停止。进度不是正文流式输出；
活动服务不可用时仍可正常回答、绑定和恢复。没有预设服务时仍能直接使用模型。

**从旧版本升级。** 未声明 `routes` 时沿用随包默认值，显式空表仍为空。v1 Chat、v2 Chat + Agent、
v3 Work + Agent 的原始出厂表会合并为 v4 的 `codex-cli`，其他自定义路由保留。
旧版从 Chat 升级而来的标准 Work 省略 `mode` 也能识别。仅 `cwd` 等非路由字段使用动态表达式时，
可确认的内置路由仍能运行，插件不自动写回配置。若路由本身是动态的、旧表不全、部分禁用、
同名自定义或配置冲突，插件不强制合并。

1. 等待在途任务结束，停止使用同一配置的 DSH 实例并退出旧页面。备份原插件和 profile 配置，
   包括已有的 `codex-cli-delegation.json`、自定义路由和工具覆盖。旧 Owner 页面重连后仍可能写共享设置；仅刷新当前页面不保证切换完成。
2. 若自定义路由占用 `codex-cli`，先改为独立 ID。按上述 v4 配置核对所需路由，更新插件并重启。
   已禁用、定制或同名冲突的旧工具不会被自动接管；先由 Owner 确认出厂选型，再处理不需要的覆盖。
3. 派发前在设置页核对实际注册、共享模型范围和专用默认组合，异常先校正。迁移不改写原有会话、绑定或全局默认；
   若旧 ID 不可用，在 DSH 重选模型和档位，同时检查委派允许列表中的旧 ID。

**回退**：停止新实例，恢复匹配的旧插件和升级前配置，再启动并核对选型。旧版不负责把 v4
反向迁回旧路由。保留会话、绑定和 Codex 线程，先确认已受理任务的结果，不要盲目重发。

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
