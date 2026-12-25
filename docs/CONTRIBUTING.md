# 贡献与离线复现入口 / Contribution and offline reproduction

本页是新人从全新环境到提交可复核改动的单一路径；安装形态与使用说明仍见 [`../README.md`](../README.md) / [`../README.en.md`](../README.en.md)。本项目采用 MIT 许可证（见 [`../LICENSE`](../LICENSE)）；CI 平台属于维护者决策，不在此自动设定；提交 PR 前遵循仓库 `AGENTS.md` 的评审与非破坏规则。

## 1. 新建环境与依赖

| 需要 | 用途 | 无账号/离线路径 |
|---|---|---|
| Node.js、npm | 构建、类型检查、离线探针 | 必需；仅从锁文件安装依赖 |
| `zstd` | 部分 session/Agent 假服务日志解压 | 仅这些探针需要；缺失时探针明确报工具错误 |
| `sqlite3` | 部分真实 CLI／假 SQLite 夹具 | 仅相关探针需要，可用真实临时数据库离线运行 |
| 已安装 DSH 宿主 | host 层/隔离宿主探针 | 纯离线层不需要；原生 Windows/Linux 宿主支持仍 NOT RUN |
| 已安装 Codex CLI | `--cli` 层真实 CLI 版本/启动检查 | 需要本机 CLI 可执行，但**不需要模型/账号授权**；当前 e0 仍 BLOCKED |
| 账号、模型额度与显式授权 | live 真实推理探针 | 仅显式授权 live 需要；当前真实 live 仍 BLOCKED/NOT RUN；**复现构建与离线检查不需要登录/账号** |

```bash
git clone https://github.com/MosCloud/dsh-provider-codexcli.git dsh-provider-codexcli
cd dsh-provider-codexcli
npm ci --include=peer --no-audit --no-fund
npm run build
npm run typecheck
npm run verify -- --offline
node scripts/check-probe-index.mjs
```

如果个人环境没有 npm 默认源，可按 README 安装段单次指定 registry 或锁文件镜像映射，不要改全局 npm 配置。若没有 DSH 宿主、Codex CLI 或账号，仍可按上面完成类型检查、构建和离线假服务探针；不要把离线假服务通过写成真实 CLI/模型通过。

## 2. 复现与修改

1. 先读 [`ARCHITECTURE.md`](ARCHITECTURE.md)、[`MAINTAINER-GUIDE.md`](MAINTAINER-GUIDE.md) 与目标源码/探针。
2. 对缺陷先运行对应离线探针记录旧失败，再修改源码并添加能识别错误的断言；不要只加恒真检查。
3. 源码与生成物保持同步：`src/` 改动后运行 `npm run build`；`lib/` 是跟踪产物，不手改。不要重生成 `probe/codex-schema`/`probe/app-server-ts` 协议证据来绕过失败。
4. 行为/限制变化同步 `DETAIL.md`、`CHANGELOG.md`、`FIX-LOG.md` 与受影响探针。探针分类与计数以 `scripts/lib/verify-plan.mjs` 为单源，人工更新索引用 `node scripts/check-probe-index.mjs --write`；`node scripts/check-probe-index.mjs` 是独立只读命令（未接入 verify，绝不自动改文件）。

## 3. 检查与交付

- 默认验证分层：`npm run verify -- --offline`；`--host` 增加隔离宿主/g0 `--fake-path` 假进程臂；`--cli` 的真实 e0、`--live/--full` 的真实生命周期仍显式 BLOCKED/NOT RUN，直到共同选型门与授权前置完成。
- `--list` 显示稳定 ID、层、依赖与 BLOCKED 责任；`--help` 启动零子进程。完整 verify 不是零模型调用，未获明确授权不要执行真实 live。
- 候选态使用独立 `npm run candidate:check -- --expected-sha <完整SHA> --output-dir <仓库外新目录>`（`scripts/candidate-evidence.mjs`；与 D1c 的宿主评估不同名）：候选必须干净 Git、指定完整 SHA、先只读校验再独立空 outDir 对照，再执行构建/类型检查/选定离线探针子集（完整 verify --offline 层另标 NOT_RUN）并生成实际 tgz SHA-256 与包清单；换 SHA 或 tgz 后受影响证据重核。仓库 `.gitattributes` 固定跟踪文本为 LF，`core.autocrlf=true/core.eol=crlf` 的干净检出同样可生成候选且 tgz 与 LF 检出相同。候选构建通过仅表示 **CANDIDATE BUILD PASS**，不等于发布批准。
- 交付说明写实际修改、验证命令与结果、NOT RUN/BLOCKED 项及证据路径；不要宣称未运行的门禁通过。
