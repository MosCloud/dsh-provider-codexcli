**简体中文** | [English](README.en.md)

# 在 DeepSeek Harness 中通过 Codex CLI 使用 OpenAI 模型

主会话和子会话都可以选 **OpenAI (Codex CLI)**。插件调用本机已登录的 Codex CLI，使用同一账号和额度，不需要另填 API key。

在 DeepSeek 等其他主会话中，也可以直接输入 `/codex-cli 评审当前分支`，让 OpenAI 子智能体评审代码，主会话继续用原来的模型。已有安装要换版？先看[升级与回退](#升级与回退)。

<a id="安装"></a>
## 获取发布包、校验与安装

先准备 DeepSeek Harness（DSH）和 Codex CLI。当前源码树的兼容基线是 macOS 上的 DSH 0.4.0-rc.2 与 Codex CLI 0.180.0。在终端运行 `codex login status` 确认已登录；插件不会替你登录。

> **发布状态**：`1.1.0` 支持 DSH 0.4.0-rc.1（`engines.dsh` 为 `^0.4.0-rc.1`）；`1.1.1` 的兼容声明与验证基线更新为 DSH 0.4.0-rc.2（`^0.4.0-rc.2`）。`1.0.0` 包只对应 DSH 0.3.0-rc.5。使用 DSH 0.4.0-rc.2 时请安装 `dsh-provider-codexcli-1.1.1.tgz`，或按[从源码构建](#从源码构建)构建。

### 1. 获取发布包

从 [GitHub Releases](https://github.com/MosCloud/dsh-provider-codexcli/releases) 下载版本化包 `dsh-provider-codexcli-1.1.1.tgz` 和 `SHA256SUMS`。`1.0.0` 包只对应 DSH 0.3.0-rc.5；DSH 0.4.0-rc.2 请使用 `1.1.1`（DSH 0.4.0-rc.1 可使用 `1.1.0`）。如果发布页还没有安装包，可以按末尾的[从源码构建](#从源码构建)生成包，或使用已有的本地 tgz。

### 2. 校验

先进入保存这两个文件的目录，再运行：

```sh
cd /path/to/download
shasum -a 256 dsh-provider-codexcli-1.1.1.tgz
grep 'dsh-provider-codexcli-1.1.1.tgz' SHA256SUMS
```

两个 SHA-256 值必须一致。摘要不一致、缺少摘要或来源不明时不要安装。

### 3. 安装完整插件（推荐）

推荐安装完整插件（Bundle），这样对话、自然语言委派和 `/codex-cli` 都能用。首次安装可在 DSH 插件页完成：打开 **插件 → 添加插件下拉菜单 → 安装第三方插件**（英文界面：Plugins → Add plugin dropdown → Install a third-party plugin），粘贴 `.tgz` 的绝对路径，点“安装”，再点“立即启用”。若 DSH 提示重启或拒绝安装，按提示处理。

如果首次安装失败且没有旧安装包可回退：先在插件页停用该插件，核对下载的 `.tgz`、摘要和配置，再启用或重新安装。

### 4. 收到第一条答复

1. 启动 DSH，确认 Bundle 已启用。打开 **设置 → Codex CLI**（也可从 **设置 → 模型** 页底部的「管理 Codex CLI →」进入同一个页面），确认 `codex-cli` 已注册，点“获取可用模型”，至少启用一个模型。
2. 打开会话，在输入框右下角选择 **OpenAI (Codex CLI)** 下的模型；先确认会话的工作目录和[文件权限](#文件权限与数据)。
3. 发送一句话，例如「请用一句话解释什么是 Git 分支」。DSH 会显示运行状态和用时；收到完整答复就说明配置成功，执行步骤可在回答前展开。

**没有出现模型或无法发送？分开检查：**

- **找不到 `codex`（例如报 `ENOENT`）**：Codex CLI 未安装，或不在 DSH 使用的 `PATH` 中。安装 Codex CLI；终端能用、桌面应用找不到时，把 `which codex` 输出的完整路径填入「codex 可执行文件」，按 Enter，再点“获取可用模型”。
- **Codex CLI 已安装但未登录**：在终端运行 `codex login status`；未登录时运行 `codex login`。插件不会替你登录，也不会刷新登录状态。
- **已登录但没有可用模型**：在 **设置 → Codex CLI** 点“获取可用模型”，启用至少一个模型。仅显示“配置中”不代表模型可用；至少有一个可用模型已启用，模型菜单才会显示这个提供方。
- **请求失败提示（自 1.1.1 起）**：仅 Codex 回合的 failed 终态和独立非重试 `error` 通知使用新提示：显示“身份验证失败，请用 codex login status 检查本机登录状态”时先核对本机登录；显示“请求受到限流，请稍后再试”时稍后再试或换一个模型；其他原因显示通用诊断，已知 HTTP 类错误可附数值状态。这两类错误不再把原始协议对象、上游消息或附加详情显示进会话；连接关闭、进程退出等其他错误说明不变。发送后的失败仍附原有英文复查提醒，含义是上一回合可能已经产生变更、重试前先检查；具体检查工作区和待发送队列是本文建议，不是插件原文。

## 能做什么

- **对话与图片**：主会话和可续聊子会话可选模型、推理强度和速度；模型支持图片时，可在输入框粘贴或通过 `+ → 文件` 添加图片。详见[发送图片](docs/DETAIL.md#sending-images)。
- **回答速度**：标准、Fast、Ultrafast，按当前账号、工作区和模型能力开放。详见[选择回答速度](docs/DETAIL.md#choosing-a-response-speed)。
- **设置与排障（自 1.1.1 起）**：从 **设置 → 模型** 页底部的「管理 Codex CLI →」可直达原设置页；原页 CLI 输入区显示最近一次握手确认的 CLI 版本与生效配置来源（PATH / 自定义路径），尚未确认时如实标记。
- **委派与协作**：在线 OpenAI 主会话可用自然语言委派；`/codex-cli` 可在任意在线主会话把任务交给 OpenAI；`/delegate` 从 OpenAI 主会话交给其他获准提供方；`/find-subagent` 跨主会话查找任务；在线 OpenAI 主会话可继续当前会话中的直接子任务。详见[委派与协作](docs/DETAIL.md#delegating-and-collaborating)。
- **归档与恢复**：在 DSH 归档会话时联动当前受管 Codex 线程，恢复后优先续接原线程；已归档子任务仍可查找并显示恢复提示。详见[归档、恢复与 Codex 线程](docs/DETAIL.md#archive-restore-and-codex-threads)。

## 文件权限与数据

对话、图片和模型读取到的内容会通过本机 Codex CLI 发给模型提供方，使用 Codex CLI 已登录的账号和额度。插件不另填 API key，也不替你刷新登录。

Codex 原生命令和文件工具在 Codex 沙箱内运行，不经过 DSH 工具审批，也不写入 DSH 工具日志；步骤摘要不是完整日志。

| DSH 会话权限 | Codex 可以做什么 |
| --- | --- |
| `read-only` | 只读文件，禁止联网 |
| `workspace-write` | 可写会话目录、`/tmp` 和进程继承的 `$TMPDIR`，禁止联网 |
| `danger-full-access` | 可读写进程有权访问的所有文件，包括 `~/.codex/auth.json` |

每轮按会话当前目录和权限读取；新设置不影响已经开始的请求。停止、失败或取消不会撤销已执行的改动，插件不会自动重发；重试前检查工作区。

本地设置与记录保存在 DSH 数据目录（默认 `~/.dsh`）以及绑定文件（默认 `~/.dsh/codex-cli-bindings.json`，可用 `DSH_CODEXCLI_BINDINGS` 覆盖）中；完整路径见[插件详情](docs/DETAIL.md#where-these-threads-show-up-in-the-codex-app)。标题可能进入主会话上下文，不要把敏感信息写进标题。

## 适用环境与限制

- 兼容基线为 macOS 上的 DSH 0.4.0-rc.2 Desktop/Web 与 Codex CLI 0.180.0；原生 Windows/Linux 宿主尚未验证。
- 插件通过本机 `codex app-server --listen stdio://` 路由模型，不是 HTTP/OpenAI API 兼容层，不提供采样参数（`temperature`、`top_p`、`max_tokens`、`stop`），不透传推理内容。
- 自然语言委派只对在线的 OpenAI (Codex CLI) 普通主会话开放；子会话、辅助请求和其他主会话不能直接调用这些 DSH 工具。委派仍受 DSH 权限、审批、深度和并发限制。
- 不支持手动子任务改名（DSH 0.4.0-rc.2 未提供接口）、自动删除或清理历史。归档不等于删除。

<a id="升级与回退"></a>
## 升级与回退

更新可能中断正在执行的任务。**等主会话、子任务和结果回传全部结束**，关闭旧设置页，按[备份清单](docs/DETAIL.md#升级备份与恢复)保存旧安装包、配置和会话记录。

- **Web** 在插件页安装另一版本的 `.tgz`，点“立即启用”。免重启且保留设置的实测来自 DSH 0.3.0-rc.5（所有任务已结束且没有其他旧页面打开）；DSH 0.4.0 系列尚未复验，如果页面提示重启，请按提示操作。
- **Desktop** 完全退出后运行 `dsh plugin --profile desktop add "/absolute/path/新版本.tgz" --offline`。重启后核对版本、模型、CLI 路径和委派默认值。

需要回退时，用同一方式安装旧包。只重装不会还原改动过的设置。先另存当前数据，再[按需恢复](docs/DETAIL.md#升级备份与恢复)，避免覆盖新增记录。旧页面无法保存模型选择时，请重新打开设置页再选。

[更新器](docs/DETAIL.md#更新器)只检查和下载，校验通过后显示安装包路径 `Path:`。看到 `NO_RELEASE` 表示没有可用的正式版。

## 获取帮助与反馈

在 [GitHub Issues](https://github.com/MosCloud/dsh-provider-codexcli/issues) 反馈。请附插件版本、DSH 版本、Codex CLI 版本、复现步骤和脱敏错误文本或截图；不要发布 `~/.codex/auth.json`、token、API key 或私人对话内容。

本项目采用 [MIT 许可证](LICENSE)。维护与开发信息见[贡献指南](docs/CONTRIBUTING.md)、[架构](docs/ARCHITECTURE.md)、[维护指南](docs/MAINTAINER-GUIDE.md)。

<a id="从源码构建"></a>
## 可选与维护说明

### 从源码构建

如果已有安装包，跳过本节。构建需要 Node.js 和 npm。克隆后，运行 `npm ci` 前先确认检出的是目标版本；默认分支不一定是最新发布版。DSH 会直接加载 `lib/`，全新检出后也要构建。

```bash
git clone https://github.com/MosCloud/dsh-provider-codexcli.git dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci --include=peer --no-audit --no-fund
npm run build
```

锁文件使用标准 npm 源。如需使用 npmmirror，可在构建前把 `npm ci` 换成：

```bash
npm ci --include=peer --no-audit --no-fund --registry=https://registry.npmmirror.com
```

如果旧锁文件的 `resolved` 仍指向镜像，在使用默认源时可加 `--replace-registry-host=registry.npmmirror.com`。构建完成后运行 `npm pack`，用生成的 `.tgz` 按[安装步骤](#安装)操作。

<a id="手工安装模型路由"></a>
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

开发命令、验证分层和提交约定见[贡献指南](docs/CONTRIBUTING.md)；当前架构与工程经验见[架构](docs/ARCHITECTURE.md)、[维护指南](docs/MAINTAINER-GUIDE.md)；版本变化和验证记录见[更新记录](docs/CHANGELOG.md)、[修复记录](docs/FIX-LOG.md)。
