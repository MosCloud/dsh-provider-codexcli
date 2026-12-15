**简体中文** | [English](README.en.md)

# 通过 codex CLI 在 DeepSeek Harness 中使用 OpenAI 模型

这是一个面向 DeepSeek Harness 的模型路由，通过本地已登录的 `codex` CLI 提供 OpenAI 模型。
它复用 CLI 已经持有的登录态：无需第二份凭证、无需 OAuth 页面、无需 API key。

## 安装前需要了解的三件事

**这是一个模型，不是 agent。** 它没有 harness 工具，但拥有 Codex 自带的命令工具；该工具运行在
Codex 的沙箱中，文件权限跟随对话设置的策略。如果你希望模型调用 DSH 自己的工具，请使用 provider
路由；这条路由负责回答问题，并在任务需要时运行命令。

**它的工作在 harness 之外进行。** 它运行的所有内容都由 Codex 自己的系统沙箱执行，不经过
harness 审批；DSH 日志记录的是回答，而不是实际执行了什么。模型读取的内容会随对话一起发送给
模型提供方。

**它不会增加额度。** 它连接的是你已付费的 Codex 订阅：这是使用该订阅的另一种方式，而不是
第二份额度。

对话中的三种文件策略每一轮都会映射为显式的 Codex 沙箱策略，并由 Codex 自己的沙箱强制执行。
`workspace-write` 保留会话目录、`/tmp` 以及 app-server 继承的 `$TMPDIR`，关闭网络，且不加入
配置中的额外根；`read-only` 同样关闭网络。完整访问权限是字面意义上的：Codex 可以读写当前
进程能访问的任何文件，包括 `~/.codex/auth.json`。

## 安装

DSH 直接按发布形态运行链接目录，因此 `lib/` 已被提交，门禁会确保它与源码一致——但全新检出后
仍需要构建：

```bash
git clone <this repository> dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci --include=peer --no-audit --no-fund
npm run build
```

Loader 会从 profile 解析 bundle 名称，因此检出目录必须能从该 profile 访问：

```bash
mkdir -p ~/.dsh/profiles/<profile>/node_modules
ln -sfn "$PWD" ~/.dsh/profiles/<profile>/node_modules/dsh-provider-codexcli
```

并非每个 profile 都已经有 `node_modules`；`-sfn` 让检出目录移动后可以重复执行这一步。

然后通过以下两种方式之一启用它——**不要同时使用两种**：

- **Bundle 路径。** 在 DSH 的插件管理器中启用 bundle。它会应用包自带的 patch，无需手写任何
  内容——并且会自行链接检出目录，使上面的符号链接变得多余（保留也无妨，但只有手动路径需要它）。
- **手动路径。** 向 `~/.dsh/profiles/<profile>/cordis.patch.yml` 添加记录。**`id` 必须与下面
  完全一致**：设置面板通过该 id 查找命名空间；重命名记录会让插件仍然加载，但设置面板会声称
  找不到命名空间。

  ```yaml
  - insert:
      - id: llm-codex-cli
        name: dsh-provider-codexcli
        config:
          routes:
            codex-cli-chat:
              displayName: OpenAI (Codex CLI) · Chat
  ```

  `routes` 必须显式写出来：它的默认值为空，未声明的路由不会被提供。

包自身会插入同一条记录。两种方式都做会重复注册路由，patch 文件本身已警告这会让一个路由的状态
泄漏到另一个路由。如果在符号链接就位后 bundle 已显示为启用，说明走的是 bundle 路径——不要
手动添加记录。重启后，该记录应当恰好出现一次：

```bash
grep -c llm-codex-cli ~/.dsh/profiles/<profile>/cordis.patch.yml   # 手动路径为 1，bundle 路径为 0
```

（没有匹配时 `grep -c` 的退出码为 1，这正是 bundle 路径成功的情况——请读取数字，不要依赖退出码。）

打开插件设置：应显示 **Codex CLI is connected**。如果显示 **not answering**，需要检查的是 CLI，
而不是插件。

## 首次运行

1. **`codex` 必须在 `PATH` 中**——或者在设置中填写完整路径。使用 nvm、Homebrew 或 pnpm 时，
   GUI 应用继承的 `PATH` 中往往没有该二进制；`which codex` 会打印可粘贴的路径。
2. **CLI 必须已登录。** `codex login status` 应报告一个账户。这条路由不会自行登录。
3. **会话目录就是模型的工作目录。** 它会跟随会话切换目录，包括进入和离开 worktree。

## 设置面板显示的设置

`codexBin` 以及模型勾选项。工作目录、目录缓存、空闲重新附着窗口和线程池上限保存在配置文件中，
因为读者通常不需要修改它们。

**不勾选任何模型表示所有模型都可用**，而不是一个都不可用——这与 harness 其他地方的约定一致。

## 行为、限制与内部实现

完整说明——提示词开销、跨重启的 thread 复用、策略变化如何作用于已有 thread、CLI 死亡时会发生
什么——见 [`docs/DETAIL.md`](docs/DETAIL.md)，该页面也是 DSH 在插件详情中展示的页面。

## 开发

```bash
npm run verify     # 22 步：typecheck、build、门禁、包形态、fixture 摘要
npm run smoke      # 启动真实的 codex 子进程并执行一轮
```

`npm run verify` 是契约。它会运行 `probe/scripts/` 下的探针；它无法覆盖的部分——真实渲染、真实
DPR、打包安装——在发布前通过 [`docs/P2-7-MANUAL-WALK.md`](docs/P2-7-MANUAL-WALK.md) 中的简短
手动走查完成。[`probe/README.md`](probe/README.md) 说明了哪些探针是门禁、哪些只是调查快照。

仓库坚持的两条规则：

- **`lib/` 被跟踪且必须与源码一致**——原因见安装章节，执行方式见门禁。
- **行为变更必须携带断言。** `docs/FIX-LOG.md` 中每个修复都记录会在没有该修复时失败的断言，
  并且探针已验证在修复前确实会失败。

版本间变化见 [`docs/CHANGELOG.md`](docs/CHANGELOG.md)。内部历史——评审轮次、验收记录、每个
协议决策背后的理由——在 [`docs/FIX-LOG.md`](docs/FIX-LOG.md) 和
[`docs/archive/`](docs/archive/) 中。
