**简体中文** | [English](README.en.md)

# 在 DeepSeek Harness 中通过 Codex CLI 使用 OpenAI 模型

主会话和子会话都可以选 **OpenAI (Codex CLI)**。插件使用本机 Codex CLI 已登录的账号，消耗同一份额度，无需另填 API key。

**0.3.13 是个人体验版，未公开发布。** 首个公开版计划在 1.0.0；混用新旧页面仍可能改写共享设置，公开发布前需继续处理。升级或回退前先读[升级与回退](#升级与回退)。

## 安装

先安装 DeepSeek Harness（DSH）和 Codex CLI。在终端运行 `codex login status`，确认已登录。插件不会替你登录。兼容基线为 DSH 0.3.0-rc.5。

**推荐安装完整插件（Bundle）。** 它包含模型路由、子会话预设和专用工具，装好后既能对话，也能用自然语言或 `/codex-cli` 派发任务。只有源码时，先[构建并打包](#从源码构建)。

首次安装可在 DSH 插件页完成：打开 **插件 → 添加插件下拉菜单 → 安装第三方插件**（英文界面：Plugins → Add plugin dropdown → Install a third-party plugin），粘贴版本化 tgz 的绝对路径，点“安装”，再点“立即启用”。已有本地包没有单独的“检查更新”按钮，换版要填另一个版本的包路径；若 DSH 提示重启或拒绝安装，按提示处理。

个人 Desktop 停机换版：先退出 Desktop，再在终端运行（把路径换成实际文件，其他 profile 把 `desktop` 换成实际名称）：

```sh
dsh plugin --profile desktop add "/absolute/path/dsh-provider-codexcli-0.3.13.tgz" --offline
```

这条命令要求本机已有安装依赖。启动 DSH 后确认 Bundle 已启用，并到 **设置 → Codex CLI** 检查客户端版本、`codex-cli` 注册状态和可用模型；仅看到「配置中」不表示模型能用。安装会更新目标 profile 的依赖，不要手改 profile 或锁文件；保留安装包，不要另加链接或补丁。

如果只需要对话，也可以[手工安装模型路由](#手工安装模型路由)。两种方式选一种。

## 检查与下载更新

单文件工具 [dsh-provider-codexcli-update.mjs](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/scripts/dsh-provider-codexcli-update.mjs) 只使用 Node 内置模块，不需要克隆仓库、`npm install`、GitHub 登录或其他依赖；只在运行时请求 `MosCloud/dsh-provider-codexcli` 的正式 Release。本次只在 macOS + Node 26 实测，其他平台未验证。当前还没有正式 GitHub Release，先保存该文件到本地运行；首个公开版起计划由 GitHub Releases 的独立附件提供。

```sh
node dsh-provider-codexcli-update.mjs check --current 0.3.13
node dsh-provider-codexcli-update.mjs download --current 0.3.13
```

把 `0.3.13` 换成当前版本；精确版本、输出目录等选项见 `--help`。`check` 尚无正式版时显示 `NO_RELEASE`，不提示有更新。`download` 核对 `SHA256SUMS` 和实际摘要后保存到 `~/.dsh/plugin-packages/dsh-provider-codexcli/<version>/`，已有同版本且摘要一致时直接复用，不一致的旧包不覆盖。只有命令打印 `Path:` 绝对路径时才可安装；`NO_RELEASE`、`UP_TO_DATE` 等没有路径时不要安装。下载成功不等于已安装或已生效。

## 发第一条消息

1. 打开一个会话，在输入框右下角选择 **OpenAI (Codex CLI)** 下的模型。先确认会话的工作目录和[文件权限](#文件权限与数据)。
2. 发送一句话，例如「请用一句话解释什么是 Git 分支」。DSH 会显示运行状态和用时。如果 Codex 运行命令或修改文件，对话中还会显示当前动作，点开可看明细。
3. 本轮成功后，回答一次显示，不逐字输出。想回看最后一次执行的步骤，先点回答前的用时，再点步数。收起用时后再打开，仍保留步数的展开状态。旧记录的用时如果不能展开，直接点下方步数。没有步骤时不加入口。

**执行进度：** 主会话和子会话各自显示 Codex CLI 报告的动作。能辨认时，摘要会保存并显示路径末尾的文件名或目录名；信息不足时只显示「正在运行命令」。每轮最多保留 50 步，满时优先移除列表中最靠前的已结束步骤，保留在途动作。展开从已存列表底部看起，上滚可回看，回到底部后继续跟随。旧记录缺失的名称和步骤不会补写。[记录范围与访问权限](docs/DETAIL.md#session-roles-and-native-activity)

**找不到模型？** 检查 `codex` 是否在 DSH 的 `PATH` 中。终端能用、桌面应用找不到时，把 `which codex` 输出的完整路径填到「codex 可执行文件」，按 Enter，再点「获取可用模型」。确认至少有一个可用模型已启用，否则模型菜单可能不显示这个提供方。

## 发送图片

模型支持图片时，在主会话或可续聊子会话的输入框粘贴图片，或点左下角的「+」选「文件」添加图片。可以只发图、配文字、发多张或重复添加；发送前可点缩略图上的关闭按钮移除。支持 PNG、JPG、WebP、GIF，数量和大小沿用 DSH 的限制。模型是否支持图片以 Codex CLI 的模型列表为准；只支持文本的模型会提示「当前模型不支持图片，请切换支持图片的模型」并保留草稿。

切到纯文本模型后仍可发文字，但旧图会按 DSH 的省略说明处理，当前模型看不到；切回支持图片的模型后按当前有效历史恢复仍有效的图片。

图片发不出去时，确认模型支持图片且附件仍可读，再移除问题图片、换模型或重新添加后重试。只要有一张待发送图片读不到或校验失败，整轮不会发送，也不会留下成功记录。DSH 已省略或卸载的旧图不会补回。普通文件仍按文件引用或文字说明处理。

## 任务完成后的已读同步

DSH 收到 OpenAI 主会话或子 Agent 的完整答复后，插件会尝试将对应的 Codex 线程标为已读，保留 DSH 的完成提醒。之前未读或手动标为未读的消息会保留。ChatGPT / Codex 桌面端的蓝点和角标可能稍后才刷新。

## 线程标题同步

主会话首次成功回复后，Codex 桌面端会显示 DSH 当时的标题；之后在 DSH 改名，标题会同步过去，无需再发消息。子任务例如显示为「子任务 · 校对翻译」，追问沿用原名。若没看到新标题，切回桌面窗口再看；离线时的改名可能不会补发。

## 选模型和推理强度

| 你要改什么 | 在哪里改 | 何时生效 |
| --- | --- | --- |
| 当前对话 | 输入框右下角选模型和推理强度；`/model` 只选模型 | 从下一条消息起。主会话中，DSH 还会尝试把选择保存为新会话的默认值 |
| 某个子任务 | 打开可续聊的子会话，用同一个菜单 | 只影响这个子会话的后续请求，不改父会话、其他子会话或全局默认值 |
| 以后新建的 Codex 专用任务 | 设置 → Codex CLI → Codex 专用委派 | 保存并确认生效后用于新任务，不改已有会话或 DSH 普通委派 |

菜单显示当前选择，不代表上一轮或正在执行的请求用了什么模型。运行中改选不会改变已经发出的请求。

### 选择回答速度

内置的 **OpenAI (Codex CLI)** 初始使用「标准」。DSH 所有者（Owner）可在 **设置 → Codex CLI → 默认速度** 修改当前 profile 的默认值。新子任务跟随这个默认值，不继承父会话的单独选择。

- **只改这次对话**：在主会话或可续聊子会话中，打开输入框右下角的模型菜单。只有标准和 Fast 时，点闪电行直接切换。有 Ultrafast 时，点开列表选档。只列当前账号、工作区和模型支持的档位。
- **固定标准或恢复跟随**：单独选「标准」后，即使默认改成 Fast，这个会话仍用标准。加速暂不可用时，也可点「本会话使用标准速度」。点回转箭头即可恢复跟随默认。
- **看下一次请求**：模型旁的闪电表示已选加速。改速不改变模型、推理强度或正在执行的请求。加速可能消耗更多额度，不保证每次都更快。

发送前无法确认所选加速档可用时，插件会改用标准并提示，不换其他加速档。若服务拒绝已发出的请求，插件不会自动重发。可切回标准后手动重试。[可选档位与恢复](docs/DETAIL.md#choosing-a-response-speed)

### 设置专用委派默认值

在「设置 → Codex CLI → Codex 专用委派」中，DSH 所有者（Owner）可以选一个已启用的模型，设置推理强度，再点「保存组合」。看到「已保存 · 已生效」后，新任务就会使用这组设置，不用重启。

- 出厂值为 `gpt-6.3-astra` 和「自动」。自动使用目标模型自己的默认档位，即使父会话用了同一模型，也不继承父会话手选的档位。
- 换模型后若原档位不受支持，请重新选择。如果选中的模型不可用或档位不受支持，任务不会创建。请启用该模型或另选一组可用设置。插件不会自动换模型或降档。
- 其他页面改过设置，或不确定有没有保存成功？点「重新读取」核对，不要连续提交。若提示已保存但尚未确认生效，重启 DSH 后再查。

## 把任务交给子会话

### 用自然语言委派和继续

在线的 **OpenAI (Codex CLI)** 普通主会话可以用自然语言交代任务，由主模型判断是否新建 DSH 子任务、交给哪个获准模型。例如：

```text
让 HuoShan 的 DeepSeek V4.1 Flash 独立复核这次改动，告诉我能否合入。
让 Terra low 检查测试是否覆盖错误分支。
评估这次改动能否合入，必要时找其他模型独立复核。
```

自然语言的理解和选型由主模型决定，简单任务可能直接回答；想明确控制是否派发、目标模型和档位，请用下面的 `/codex-cli` 或 `/delegate`。委派仍按 DSH 的权限、审批和可用模型范围执行。

主模型收到的受理信息只说明任务已创建和实际选型，不代表完成。子任务有反馈或结束时，DSH 会自动送回原在线主会话。想查看进度或继续追问，也可以直接在主会话里说，见下一节。

从 0.3.8 升级后，已有主会话的首次请求可能新建 Codex 线程，DSH 可恢复的对话会带入新线程。已创建的子会话仍可沿用。

### 在主会话里继续子任务

在同一个主会话里，可以直接问：

```text
谁在评审？
让它再查一下异常处理。
```

主 Agent 会按需查看这个主会话里能继续的子任务。通过 `/delegate`、`/codex-cli` 或自然语言交给 DSH 的当前任务都可用。查看不会催问、唤醒或新建任务。收到“已送达”只说明要求已交给子任务，不代表已经处理或完成。

任务还在运行，要求会在下一步收到。任务已经空闲，会在原会话里接着做。指代不清时，主 Agent 应先问是哪一个。主模型会自行判断是否查看以及如何理解指代。

### 跨主会话找回任务

在输入框输入 `/find-subagent`，再从菜单选「查找已委派子智能体」，打开任务选择框。按任务名或所属主会话标题查找，每行显示任务名、当前状态和所属主会话。比如两个主会话都委派了「校对翻译」，可以按主会话标题「发布说明」筛出对应那一条。

「空闲」只表示任务当前没有运行，不代表已经完成。列表包含你有权限的本地直接子任务；已归档的也会保留，但排在可用任务之后、置灰、可搜、不能继续。鼠标、Enter 或 Tab 选中灰色项只显示对应的恢复提示（主会话归档指向工作区，子任务单独归档指向原主会话），不打开、不恢复、不发消息。恢复后按原任务名仍找回原会话。

查找和打开普通任务不会发消息或调用模型。选中后回到原来的子会话，追问结果仍发回原主会话。用自然语言查找时，主模型只能看到当前会话的任务；模型也不能查找或继续已归档的任务。

### 归档、恢复与 Codex 线程

- **哪些 Codex 线程跟随**：在 DSH 归档一个会话时，插件一并归档仍受管理的当前 Codex 线程——主会话自己的，以及所属子任务中符合条件的当前线程。单独归档子任务只影响该分支；已单独归档的子任务不会被父会话带回。正常换代留在「DSH · 历史」的旧线程、手动移组或接管、已手动归档及未受管理的线程保持原状。归档不等于删除，DSH 删除会话不会删除 Codex 记录。
- **恢复单个子任务**：在原主会话的会话面板「子智能体」里点该任务的恢复图标。活动行悬停或键盘焦点在时间位置显示归档图标，最右箭头仍打开侧栏；已归档行置灰并常驻「已归档」和恢复图标。
- **恢复整个主会话**：在侧栏选「视图选项」→「全部对话（显示已归档）」→目标会话「取消归档」。
- **恢复后继续**：在原 DSH 会话发送一条新消息即可，插件会重新接入原线程并保留历史。

哪些线程会被跳过、Codex 分组名（`threadSection`）的影响和更多规则，见[插件详情](docs/DETAIL.md#归档恢复与-codex-线程)。

### 用命令派发

下面的命令由你在输入框提交，每条都会请求新建一个子任务。`/codex-cli` 可在任何在线主会话中使用，包括 DeepSeek 等非 OpenAI 模型，无需切换主模型；`/delegate` 仅限 OpenAI (Codex CLI) 主会话，用于委派给其他获准提供方。在 `/` 菜单中，`/codex-cli` 的右侧提示是「交给 OpenAI 模型处理」，`/delegate` 是「指定提供方和模型」。

```text
/codex-cli Terra low 评审当前分支
/delegate HuoShan DeepSeek V4.1 Flash 独立复核方案
/codex-cli -- Terra 评审代码
/codex-cli --effort auto --label "复核测试" -- 检查测试是否覆盖了错误分支
/delegate --provider PROVIDER_ID --model MODEL_ID -- 独立复核方案
```

- `/codex-cli` 只认开头的选型：`Terra 评审代码` 派给 Terra（只写模型名时按该模型默认档位，回执显示 Auto），`Terra low 评审当前分支` 同时指定档位；都没指定时用专用默认值。`Terra 和 Astra 有什么区别` 是讨论句，原样交给默认模型。分不清交办还是讨论时（如 `Terra 代码评审`）提示改写，不创建任务。中文档位写作「低/中/高推理强度」。
- `/delegate` 按提供方和模型名称解析，区分基础模型和指定渠道；简称有多个候选时只列出可选 ID，不自动选。
- 想原样发送以 `--`、`使用模型` 或参数开头的正文，用 `/codex-cli -- Terra 评审代码` 隔开。旧写法 `--model`、`--effort`、`--label`、`使用模型 …、推理强度 …` 和精确参数仍可用。
- 受理回执在任务编号前显示本次选型，如 `已受理 · Terra · low · <编号> · 评审当前分支`；跨提供方还显示提供方和渠道。
- `/delegate` 用 DSH 的普通委派。精确参数中的两个占位符换成获准的其他提供方 ID 和模型 ID；主会话需启用原生本地委派和模型选择。
- 支持 DSH 工具的父模型也能使用内置的专用委派工具。它和 `/codex-cli` 共用专用设置和预设，单次指定的模型和档位只覆盖这一次。

自然语言委派只对在线的 OpenAI (Codex CLI) 普通主会话开放；子会话、辅助请求和其他主会话仍不能直接调用 DSH 委派工具。为单个任务指定模型或档位时，目标模型须在 DSH 允许列表中。如果 DSH 关闭了选模，专用委派的单次选择必须与父会话当前的提供方和模型一致。

命令仍受会话权限、工具审批、委派深度和并发限制。在 DSH 0.3.0-rc.5 兼容基线中，如果命令需要审批，空闲会话会拒绝执行。

**已受理不等于已完成。** 进入子会话查看进度或续聊。子会话完成后，DSH 会把结果和完成通知送回原在线父会话，父模型的下一次请求会收到子结果，不会切换主模型。任务标题默认取正文首个非空行；标题可能进入主会话上下文，别把敏感信息写进标题。断连后先查子任务再决定是否重发；不保证向离线父会话补送结果。详见[命令用法与审批限制](docs/DETAIL.md#dispatching-from-a-main-session)。

## 设置面板中的选项

除专用委派需要「保存组合」外，速度、模型开关和第三方 Profile 开关点击即保存，CLI 路径按 Enter 或移开焦点时保存。页头版本号只代表当前加载的插件客户端，不是 DSH、Codex CLI 或后台进程的版本。

- **模型**：主、子会话共用这份列表。关闭模型不会改写已有会话的选择，下次使用该模型时会报错。重新启用或在会话中改选即可。关闭专用默认模型前，先保存另一组可用默认值。最后一个已确认可用的模型不能关闭。
- **获取可用模型**：只读取列表，不改设置。模型列表不完整或已过期、路由尚未注册或权限不足时，开关不可用。等列表加载完成或重新获取。保存前会再次核对，列表变动时请按提示重选。如果看到浏览器里留存的旧列表，先核对再点「恢复为 …」。插件不会自动恢复。[模型范围与恢复](docs/DETAIL.md#the-model-list)
- **codex 可执行文件**：留空表示使用 `PATH`，与继承上层路径不同。「取消编辑」丢弃草稿；「恢复基础值」或「尝试恢复继承」后查看路径下方的说明。路径相同也可能不会跟随上层变化。**路径变更会停止正在运行的 `codex app-server`**，请等任务结束再改。
- **第三方 Profile 提示词注入**：默认关闭。打开后，从下一轮起把已识别的第三方提示词发给 Codex，可能因此新建线程。

## 文件权限与数据

Codex 自己的文件和命令工具在 Codex 沙箱中运行，不经过 DSH 的工具审批，也不写入 DSH 工具日志。步骤摘要不是完整日志。模型读到的内容会随对话发给模型提供方。

- `read-only`：只读，禁止联网。
- `workspace-write`：可写会话目录、`/tmp` 和进程继承的 `$TMPDIR`，禁止联网。不会加入额外配置的可写目录。
- `danger-full-access`：可读写当前进程有权访问的所有文件，包括 `~/.codex/auth.json`。

工作目录和权限每轮按会话设置读取，切换工作树也一样。新设置不影响已经开始的操作。停止或失败不会撤销已执行的改动，插件也不会自动重发。重试前请检查工作区。

支持图片的模型会收到图片和文字；普通文件只以引用或说明发送。实际发送的内容、失败与重建细节见[插件详情](docs/DETAIL.md#sending-images)。

每个会话都有自己的 Codex 线程。重启后，插件会先检查能否继续使用原线程，核对不上时按当前有效历史新建。不要同时用另一个客户端续写同一线程。插件正常换代只把旧线程移入「DSH · 历史」分组，不归档也不删除；归档只在你在 DSH 主动操作时按上文规则联动。删除 DSH 会话也不会删除 Codex 记录。[线程保存与分组](docs/DETAIL.md#where-these-threads-show-up-in-the-codex-app)

## 升级与回退

换版前保留已验证的旧 tgz 和配置（`cordis.patch.yml`、自定义路由和工具设置、`codex-cli-delegation.json`、`codex-cli-speed.json`）。工具保存的旧包在按版本分的稳定目录，不覆盖；手工备份也放固定目录。安装和回退由 DSH 完成，不要手改 profile 或锁文件。

**个人 Desktop 推荐停机换版。** 等任务结束、关闭旧页面并退出 Desktop 后，用 `dsh plugin --profile desktop add "/absolute/path/另一个版本.tgz" --offline` 安装目标版本，再启动并核对版本、路由、模型、专用默认值和委派允许列表。不要混用新旧版本。

**隔离的 DSH 0.3.0-rc.5 Web profile**（启用 HMR、无并发任务和其他旧页面）实测：按[安装](#安装)里的页面入口选择另一个版本的 tgz 绝对路径，点“安装”→“立即启用”即可换版，回退重复同一路径。无需手工卸载或重启，原设置保留。该结论只限此隔离 Web 环境，不代表个人 Desktop 或其他 DSH 版本；页面拒绝或提示重启时按提示处理。停机 CLI 可用 `--profile web`。

**回退**保留旧 tgz 和配置，用旧版绝对路径走同一路径。更早版本的设置迁移规则见[插件详情](docs/DETAIL.md#route-configuration-upgrade)；保留会话、线程和绑定记录，已受理任务先查结果再决定是否重发。从 0.3.8 升级后，已有 OpenAI 主会话的首次请求可能新建 Codex 线程；DSH 可恢复的对话会带入新线程，已有子会话可沿用。

旧版 Owner 页面重新连接后仍可能修改共享模型范围。只刷新当前页面不够，不能混用新旧客户端。**这一风险仍阻塞公开发布（33B / 8R-C2）。**

## 从源码构建

如果已有安装包，跳过本节。构建需要 Node.js 和 npm。克隆后、运行 `npm ci` 前，先确认检出的是目标版本。默认分支不一定就是你要安装的版本。DSH 会直接加载 `lib/`，全新检出后也要构建。

```bash
git clone https://github.com/MosCloud/dsh-provider-codexcli.git dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci --include=peer --no-audit --no-fund
npm run build
```

锁文件使用标准 npm 源。如需换用 npmmirror，在构建前用下面的命令替代上面的 `npm ci`，不用改锁文件或全局配置：

```bash
npm ci --include=peer --no-audit --no-fund --registry=https://registry.npmmirror.com
```

如果旧锁文件的 `resolved` 仍指向镜像，可在使用默认源时加 `--replace-registry-host=registry.npmmirror.com`。构建完成后运行 `npm pack`，用生成的 `.tgz` 按[安装步骤](#安装)操作。

### 手工安装模型路由

不要同时启用 Bundle。此方式不安装 `codex-agent` 预设或专用工具，因此不能用 `/codex-cli` 或保存专用默认值。

1. 把下面两条命令中的 `<profile>` 都换成实际的配置名，再从构建好的项目根目录运行：

   ```bash
   mkdir -p ~/.dsh/profiles/<profile>/node_modules
   ln -sfn "$PWD" ~/.dsh/profiles/<profile>/node_modules/dsh-provider-codexcli
   ```

2. 在 `~/.dsh/profiles/<profile>/cordis.patch.yml` 加入这一项。设置页通过 `llm-codex-cli` 找到配置，不要改这个 ID。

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

重启 DSH，检查路由注册和模型列表。判断是否重复加载时，请检查实际注册的模型、工具和预设，不能只数配置文件里的 ID。

## 开发

构建和离线检查不需要登录 Codex。部分检查需要 `zstd` 或 `sqlite3`。涉及 DSH 的检查可用 `DSH_BIN` 或 `DSH_INSTALL_DIR` 指定宿主。原生 Windows 和 Linux 宿主尚未验证。

```bash
npm run verify -- --offline # 离线层（不启动真实 DSH/CLI/模型）
npm run verify -- --host    # 离线层 + 隔离宿主/假 CLI 层（g0 --fake-path 假进程臂可运行；真实生命周期/live 与 9a live 仍 BLOCKED）
npm run verify -- --cli     # 离线层 + 真实 CLI 非推理检查（当前 e0 显式 BLOCKED）
npm run verify -- --help    # 模式说明；--list 列出职责，二者零子进程
npm run smoke             # 启动真实的 codex 子进程并读取模型目录（不调用模型）
npm run upgrade:audit     # 候选 CLI 静态协议审计（不改仓库、不调用模型）
npm run upgrade:check     # 静态审计 + 真实握手；加 -- --live 才跑一个真实隔离回合并消耗额度
```

只做离线检查时用 `npm run verify -- --offline`。直接运行 `npm run verify` 或只传 `--quiet` 会以退出码 2 结束。`--cli` 的部分检查仍受阻，`--live` 和 `--full` 即使提供 `--authorized-by` 和 `--budget-turns` 也尚未开放。本次个人体验版未执行 `--cli`、`--live` 或 `--full`。桌面体验不能代替这些检查。

仓库跟踪 `lib/`，构建结果必须与源码一致。行为变化要有能识别旧错误的断言。升级 Codex CLI 时遵循 `audit → review → promote` 流程；发布前还要走查真实界面、不同像素密度和包安装。版本检查会核对 DSH 版本、声明和已审核的发行包，这三项必须匹配。已安装运行文件的差异默认只提示；逐字节核对用 `node scripts/check-versions.mjs --strict-runtime`。

- 使用与版本：[插件详情](docs/DETAIL.md) · [更新记录](docs/CHANGELOG.md)
- 维护：[贡献指南](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/CONTRIBUTING.md) · [架构](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/ARCHITECTURE.md) · [维护指南](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/MAINTAINER-GUIDE.md) · [探针索引](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/probe/README.md)
- 交付：[安装与界面走查](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/P2-7-MANUAL-WALK.md) · [Codex CLI 升级](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/CODEX-UPGRADE.md) · [修复记录](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/FIX-LOG.md) · [历史资料](https://github.com/MosCloud/dsh-provider-codexcli/tree/main/docs/archive)
- 项目：[路线图](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/ROADMAP.md) · [文档索引](https://github.com/MosCloud/dsh-provider-codexcli/blob/main/docs/README.md)
