# Codex CLI 升级操作手册

本仓库通过本地 `codex app-server` 的 JSON-RPC 提供模型路由，不导入 `@openai/codex`
的类型包。因此 CLI 升级时要做的是：**保护插件已经承诺的协议和真实行为，而不是追逐
CLI 每次新增的功能。**

核心原则：

1. **先审计候选版本，再更新基线。** `audit → review → promote`。提交的 anchor 是审核
   结果的记录，不是审核通过的依据；不要先覆盖生成物再证明新版正确。
2. **协议结构、真实执行行为、宿主环境分别取证、分别判定。** 探针自身失效也要单列，
   “升级探针失败”不等于“插件不兼容”。
3. **新入口默认不花推理额度。** `upgrade:check` 默认只做 L0/L1；其 `--live` 在当前阶段会在启动任何子进程前明确拒绝（Step29 选型/协议接线未完成）。受维护的 9b/i7 真实回合仍需显式 `--live`（当前亦未授权执行）且只写临时 `CODEX_HOME`。旧的专项快照（如
   i1/i3/i4/i5/i6）没有统一的 `--live` 开关，直接手动运行可能消耗额度，按需选择前先确认。

## 30 秒快速路径

```bash
# 候选 CLI 不在 PATH 时指定它；不指定则使用 codex
CODEX_BIN=/path/to/codex npm run upgrade:audit

# L0 静态审计 + L1 真实握手、model/list（不调用模型）
CODEX_BIN=/path/to/codex npm run upgrade:check

# 再显式运行一个真实小回合（消耗少量额度，隔离 CODEX_HOME）
# upgrade:check -- --live 目前前置拒绝；待 Step29/授权后才开放
CODEX_BIN=/path/to/codex npm run upgrade:check -- --live  # currently refused before child spawn
```

先看 `upgrade:audit` 的 `STATIC RESULT`：

| 结果 | 含义 |
|---|---|
| `PASS` | 现有映射、现有正负控无失败项，插件使用的协议定义也没有变化 |
| `PASS_WITH_REVIEW` | 方法/夹具检查没有失败，但插件使用的定义发生了传递变化，需要人工看变化并跑真实探针 |
| `FAIL` | 使用的方法缺失、现有请求/响应/通知检查失败等，静态上已发现需要定位的问题 |
| `ERROR` | 无法完成审计：候选二进制/版本/生成失败，或旧基线本身损坏；先修环境或基线 |

**`PASS_WITH_REVIEW` 不是“无需适配”的结论，`PASS` 也不替代真实行为验证。** 审计输出末尾会
列出因本次变化而可能需要真实探针的方向，按风险矩阵选择即可。

## 验证分级与预算

| 层级 | 入口 | 实际证明 | 模型推理 |
|---|---|---|---|
| L0 静态协议 | `npm run upgrade:audit` | 生成候选 schema 到临时目录；对比文件集/definitions；共享的协议正负控和候选方法存在性；实际消费的定义传递变化 | 否 |
| L1 真实握手 | `npm run upgrade:check` | 真实候选二进制可执行、启动参数与 initialize 可用、`model/list` 非空、catalog 投影与解析正常 | 否 |
| L2 核心真实回合 | `node probe/scripts/9b-upgrade-compat-check.mjs --live --authorized-by ID --budget-turns 1 [--model MODEL --effort EFFORT]`（需显式 DSH_CODEXCLI_PROBE_SOURCE_HOME 与绝对 CODEX_BIN；升级编排 `upgrade:check -- --live` 当前启动前拒绝） | 临时 home 内真实流式回答、正常终态、线程落盘、归入 DSH 组、rollout 存在 | 是，1 个小回合 |
| L3 针对性真实行为 | 下表手工调用 | 按变化面验证恢复、沙箱、取消、设置、持久化等语义 | 视探针而定 |

没有运行的层级在报告里写 `NOT RUN`，不能计作 PASS。`upgrade:audit` 不覆盖运行语义；
`i2` 不调用模型但会真实执行命令；真实回合探针使用账号额度。

### 什么时候可以判定“无需修改运行代码”

需要同时满足：

1. 现有支持的方法仍存在，现有合法请求能通过候选 schema。
2. 插件实际消费的响应字段/类型/必填性/枚举仍符合预期；`PASS_WITH_REVIEW` 中的变化已逐项
   看过，确认只是新增可选能力、未消费字段、文档描述或等价的类型改名。
3. L1 真实启动参数、初始化、模型目录正常。
4. 至少一次隔离真实回合成功（L2）。
5. 发生变化的关键路径通过对应的专项真实探针（L3）。
6. 没有无法解释的执行语义变化，也没有被误判为 CLI 回归而实际属于本机环境的异常。

满足后，结论应是：**已验证的现有功能无需修改运行代码，只更新协议快照、版本锚点、测试与
文档。** 不需要因为 CLI 新增图片、账号、队列等能力而扩展插件。

## 风险 → 真实探针

| 变化面 | 优先验证 | 说明 |
|---|---|---|
| 启动参数、initialize、模型目录 | `npm run smoke`、e0 | b0 现在是带真实成功断言的 L1；失败先查启动参数和 catalog |
| thread/start、线程落盘、分组 | `node probe/scripts/9b-upgrade-compat-check.mjs --live --authorized-by ID --budget-turns 1 [--model MODEL --effort EFFORT]` | 只需 1 个真实回合；只有设置分组后才验证分组；显式模型/档位会先按完整目录核验 |
| thread/resume、turns/list、恢复协议 | `node probe/scripts/i7-idle-resume-check.mjs --live --authorized-by ID --budget-turns 2` | 2 个真实回合（硬上限2）；校验真实 idle 恢复路径，不依赖 stub |
| SandboxPolicy、cwd、runtime roots | `node probe/scripts/i2-policy-matrix-check.mjs --json`、`node probe/scripts/i5-adapter-switch-check.mjs --json` | i2 是真实 CLI 命令执行/策略矩阵，不调用模型；i5 覆盖真实 adapter 的 A→B 工作目录切换与旧根拒绝 |
| interrupt、取消、终帧 | p0、h0、必要时 i1 | p0/h0 是确定性门禁；i1 是真实取消清理探针 |
| 消息编码、历史恢复 | f0、9d、真实多轮/i7/i5 | f0/9d 覆盖适配器输入与持久化；真实探针确认执行语义 |
| 持久化、线程回收 | 9d、i6 | 9d 是确定性门禁；i6 是真实 apply 生命周期证据 |
| DSH 设置与生命周期 | g0、d0，必要时真实宿主集成 | 插件门禁不等于完整 DSH 桌面集成测试 |
| DSH 安装运行时字节不同 | `node scripts/check-versions.mjs` | 默认信息诊断，不是 Codex 兼容性问题；具体见 DECISIONS D1 |

**不能只看 schema diff 决定全部测试覆盖。** 协议没变也可能有行为变化；反过来，本次没有
涉及的沙箱变化不需要机械地重跑所有昂贵实验。探针成本及前提以脚本头注释和
`probe/README.md` 为准。

注意：上表里 i1/i3/i4/i5/i6 等旧专项快照没有统一 `--live` 门禁，直接执行可能真实调用
模型并消耗额度；只在风险面确实相关时手动运行并先确认费用/环境。`i2` 使用真实 CLI
`command/exec` 做策略矩阵，不调用模型，但会执行本地命令。9b/i7 是受维护的新入口，默认
无参数或 `--self-test` 不会调用模型。

## 定位问题：先分类，再修复

| 现象 | 优先判断 | 下一步 |
|---|---|---|
| `upgrade:audit` 报 `ERROR` / 生成失败 | 候选二进制、版本字符串、生成命令或环境；或旧基线自身不一致 | 确认 `codex --version` 精确为 `codex-cli X.Y.Z`；检查旧 anchor；不要改 runtime |
| `FAIL`：missing request/notification method 或 used schema missing | 候选可能移除了插件依赖的方法/类型 | 看失败项与 schema diff；大概率需要适配 adapter 与检查映射，先写失败断言 |
| `FAIL`：现有正负控失败 | 可能是真实 breaking change，也可能是合法新增字段让旧样例/严格负控过期 | 读具体错误：候选新增必填/改类型通常要改 runtime；旧夹具含过时字段则更新测试并确认实际 wire |
| `PASS_WITH_REVIEW` | 使用到的定义发生传递变化 | 逐项确认 optional/required、类型、枚举、默认语义；重点路径跑 L3 |
| L1 启动/握手/model/list 失败 | 启动 flags、initialize/capabilities、账号或网络；也可能是 L1 探针失效 | 先看 stderr，再比较 b0 输出与真实命令；不要把所有失败都改到 schema 上 |
| L2 真实回合失败，但 audit/L1 通过 | 流式通知、终态、`turn/start` 语义或测试环境 | 仅授权后直接用 `9b --live` 的隔离证据定位；升级编排 `--live` 暂未开放；区分模型服务故障、策略拒绝、探针自身问题与协议变化 |
| 线程/归组/rollout 检查失败 | 以实际 threadId 查询 state DB；可能是文件策略、section 调用或环境 | 先确认不是把其他线程查进来；不要用 RPC `{}` 当落库成功 |
| 9b 自身报 runtime shape/语法/空回答判断错误 | 探针已腐化 | 修 `probe/scripts/9b...` 及其 self-test；这是工具问题，不是 CLI breaking change |
| DSH 版本守卫仅报 `runtime baseline differs` | 本地宿主补丁或不同构建 | 这是信息项；除非在验证原厂字节，不要把它算成 Codex 不兼容 |

### 受维护探针约定（适用于 9b 与 i7）

- 新维护的 9b/i7 真实升级探针必须显式 `--live --authorized-by <id> --budget-turns <N>`；无参数/`--self-test` 不启动真实模型、不消耗额度；i7 要求预算≥2且硬封顶2次 turn/start。
- 9b/i7 只接受显式 `DSH_CODEXCLI_PROBE_SOURCE_HOME` 与绝对 `CODEX_BIN`；认证只在源目录存在非空普通文件 `auth.json` 时复制到临时 home（0600），绝不回落到 `~/.codex` 或环境默认。`--version` 前先建立白名单隔离 HOME／CODEX_HOME，失败或结束后停止 child、删除临时目录并恢复 env；不打印认证内容，不把原始日志或 token 写入仓库。历史快照不在此约定覆盖范围，不要把它们当作隔离的升级入口直接运行。
- 证据中区分**自动断言**和**实际观察值**；例如“脚本断言文本非空，实际观察为 COMPAT_OK”。
- 原 9b 的 `--cleanup <id>` 已移除：隔离 home 自动清理后，它只会保留误操作真实线程库的
  风险。不要恢复按全局最新线程查询或清理真实 home 的路径。

## 审计细节与边界

`scripts/codex-upgrade-audit.mjs`：

1. 读取当前提交的 `probe/codex-schema.anchor.json` 并校验旧生成物摘要；旧基线损坏时报
   `ERROR`，不会覆盖它。
2. 解析候选 `CODEX_BIN` 和精确版本；在系统临时目录生成
   `codex app-server generate-json-schema --experimental` 与
   `codex app-server generate-ts` 两套候选。
3. 对比文件集、JSON definitions 数量/增删改；先要求两棵生成树完整可解析：非空、`codex-schema`
   全部为 `.json`、`app-server-ts` 全部为 `.ts`，且聚合 schema、ClientRequest/ServerRequest/
   ServerNotification/JSONRPCError、v1 InitializeResponse、反向响应及关键 TS 入口存在并可读/解析；
   对 `app-server-ts` 全部 `.ts`（含 `.d.ts` 合法声明与额外普通 TS 文件）逐文件做纯语法诊断：
   使用 `ts.createSourceFile(file, text, ScriptTarget.Latest, false, ScriptKind.TS)` 的
   `parseDiagnostics` 仅取 Error（不调用 `transpileModule`、不生成任何输出、不构建完整 Program、
   不做语义/类型检查）；合法声明文件及仅有语义错误的 TS 不拒绝。诊断按
   `probe/app-server-ts/<relative>:<line>:<col> TS<code> <message>` 列出并拒绝；空树、缺入口、
   错误扩展名、损坏关键 JSON 或 TS 语法错误记为 FAIL，不因生成器退出 0 而 PASS。检查候选
   `ClientRequest` / `ServerNotification` 中以 `REQUEST_SCHEMAS` / `NOTIFICATION_SCHEMAS`
   为入口的已用方法是否仍存在，并只比较这些消费分支是否变化；沿实际消费分支的 `params.$ref`
   及现有 `RESPONSE_SCHEMAS` 映射追踪 `$ref` 可达定义，计算实际消费定义的传递变化。未消费方法
   分支的新增/删除/修改只记录到 `unconsumed method changes (recorded only)`（`unusedChanges`），
   不触发 FAIL/REVIEW；已消费方法删除/重命名或字段结构变化仍按规则 FAIL/REVIEW；未知反向
   `ServerRequest` 请求分支仍按原策略进入 REVIEW。方法名仍存在但 params 引用改变也会进入 review。
4. 把与 `scripts/check-codex-schema.mjs` 共用的请求/响应/通知样例及正负控在候选 schema 上
   重放。样例对应 adapter 的实际 wire（含 `runtimeWorkspaceRoots`、完整 `sandboxPolicy`、
   `approvalPolicy` 等），不再维护第二份完整 surface manifest。
5. 任何步骤都不写仓库生成物、不更新 anchor、不修改 runtime、不调用模型。临时目录在结束时删除。

第一版只做结构对照和共享正负控；对复杂 `anyOf/oneOf`、递归 `$ref` 或仅描述变化，保守
输出 `PASS_WITH_REVIEW` 交人工判断，不假装自动证明语义兼容。

## 适配 / 发布流程

### A. 候选审计与验证

1. 保持工作树干净，记录旧提交（如当前 `git rev-parse --short HEAD`）。
2. 运行 `CODEX_BIN=... npm run upgrade:audit` 和 `npm run upgrade:check`。
3. 按审计的 review 提示与风险矩阵跑需要的专项真实探针。9b/i7 必须显式 `--live`；旧专项
   快照（i1/i3/i4/i5/i6 等）没有统一门禁，运行前先确认脚本是否会调用模型及额度预期。
4. 给结论。若需要改 `src/`：先补一条在旧行为下会失败的断言，再做最小改动；不要同时顺手
   接入与本次兼容无关的新功能。

### B. 只有确认后才 promote anchor

无需改运行代码时，采用必须经过证据留存与隔离 staged 校验；**不要先删旧树再逐个移动**：

```bash
set -e
# 1) 在仓库外新建证据目录，保留本轮实际生成的两树与 manifest
EVIDENCE_DIR="$(mktemp -d)/adoption-evidence"
CODEX_BIN=/path/to/codex npm run upgrade:audit -- --evidence-dir "$EVIDENCE_DIR"
# 输出：$EVIDENCE_DIR/codex-schema、app-server-ts、manifest.json
```

1. 审核候选：核对 manifest 的 candidateBinary realpath/精确版本/来源、generationArgs、两树文件数与 SHA-256、baselineAnchor/candidateAnchor、阶段结果、review 项与审批绑定。`adoptionEligible` 必须由 `computeAdoptionEligibility()` 按当前摘要重新计算，不能信任手写布尔值。
2. 复用或重新生成：优先直接复用已审证据树；若再生成，需比较两树摘要和候选身份完全一致，不能只比版本号或文件数。
3. 独立副本准备：使用 `scripts/lib/protocol-adoption.mjs` 的 `prepareStagedAdoption()` 在临时 staging 中成套放置两树与候选 anchor，核对两树非空、预期扩展名、关键入口可读/可解析、`app-server-ts` 全部 `.ts`（含 `.d.ts` 合法声明与普通 TS）的纯语法诊断（共享 `artifactTreeProblems()` 的 `ts.createSourceFile(...).parseDiagnostics`，不 transpile/生成输出、不构建 Program、不做完整类型检查，仅语义错误与合法声明不拒绝，语法错误列相对 `file:line:col TS code`）、每棵树摘要/文件数及 `checkCodexAnchor()`；空树、缺关键入口、损坏关键 JSON、错误类型文件或 TS 语法错误直接拒绝，只有全部通过才返回 `STAGED`。中断/失败会丢弃 staging，原两树和旧 anchor 保持不动。资格计算同时拒绝 `files=0` 的树，且重新计算 candidate fingerprint 并要求 approval 绑定当前摘要/阶段；不要重写旧审批使其过期失效变绿。
4. 人工确认 staged 结果与审批记录后，再由维护者按评审流程更新仓库证据和 anchor；工具不自动改仓库、不自动给未审树重算锚，也不提供“先删旧树”的替换命令。若变更了版本、路径、生成参数、候选 SHA 或任一树摘要，原审批与摘要绑定失效，必须重新审核。

- anchor 的目录摘要是对按相对路径排序的 `relativePath + NUL + sha256(fileBytes) + newline`
  计算的 SHA-256；可复用 `scripts/lib/codex-anchor.mjs` 的 `digestDirectory()` 计算，不要手填。
- 更新当前证据/文档中的版本引用。活跃探针应从 anchor 或实际 CLI 版本读取，不在多处写死旧版本；
  夹具 `scripts/lib/codex-fixtures.mjs` 的 `cliVersion` 与测试夹具同步到候选。
- 若候选有 breaking change：更新 adapter/检查映射/负控和相应探针，运行完整 `npm run verify`
  与相关真实探针，按惯例记录证据和 FIX-LOG。
- 不要把 DSH 本地运行时补丁重新写进 `verified-compat.json` 来“让门禁绿”；默认 DSH 门禁只
  信息报告运行时字节差异，`--strict-runtime` 留给明确需要原厂字节一致性的场景。

### C. 提交前清单 / 报告模板

报告中至少写明：候选 CLI 版本与路径、基线版本、Git revision、生成命令、执行的命令、每层
状态（`PASS` / `FAIL` / `NOT RUN` / `BLOCKED`）、变化面与人工复核结论、实际断言与观察值、
未测试范围、是否需要改 runtime、证据文件与已知残余风险。不要声称“全部本地定制已兼容”；
默认验证只证明已钉住的协议和已运行的行为路径。

PR 报告示例骨架：

```text
Baseline: codex-cli X.Y.Z (anchor OK, revision <hash>)
Candidate: codex-cli A.B.C at <path>

L0 audit: PASS | PASS_WITH_REVIEW | FAIL | ERROR
  JSON files: ...; TS files: ...; definitions: ...
  used methods removed: ...
  consumed definition changes: ...
L1 real handshake: PASS | FAIL | NOT RUN
L2 real turn (9b --live): PASS | FAIL | NOT RUN
L3 targeted: <probe> PASS/FAIL/NOT RUN ...
Review: <changed surfaces and semantic conclusion>
Runtime source changed: no | yes (why)
Residual / untested: <environment or budget limits>
```

## 本仓库相关脚本速查

- `scripts/codex-upgrade-audit.mjs` — L0 候选静态审计，临时目录，不改仓库/不调模型；校验生成两树完整性（含 TS 仅语法诊断），只对被实际消费的请求/通知方法做结构比较并记录未消费方法变化。
- `scripts/codex-upgrade-check.mjs` — 最小编排：默认 L0+L1；`--live` 当前在启动子进程前拒绝，待 Step29 选型/协议接线后才会追加 9b 回合。
- `scripts/lib/codex-schema.mjs` — `createProtocolValidator(schema)` 可绑定任意 schema；默认导出仍绑定已提交基线。
- `scripts/lib/codex-protocol-checks.mjs` — adapter 实际样例与负控的单一真源，供日常门禁与候选审计共用。
- `scripts/lib/codex-bin.mjs` — `codexBin()` 与 `codexCliVersion()`；探针报告的是实际运行二进制的版本。
- `probe/scripts/9b-upgrade-compat-check.mjs` — 受维护的真实流式回合/落盘/归组探针；`--self-test` 无副作用，`--live --authorized-by ID --budget-turns N [--model MODEL --effort EFFORT]` 才进入显式授权/来源/隔离预检并在通过后调用模型；显式模型/档位缺失或不在完整目录中会被拒绝。
- `probe/scripts/i7-idle-resume-check.mjs` — 受维护的真实 idle 恢复探针；只接受显式授权 `--live --authorized-by ID --budget-turns N`，预算≥2且硬上限2个小回合。
- `scripts/check-upgrade-tools.mjs` — `verify` 中的无推理维护检查：检查 smoke 语法、导入帮助入口并跑 9b self-test，防止脚本再次悄悄失效。
- `scripts/candidate-evidence.mjs` — `candidate:check` 前检与收尾都拒绝 `skip-worktree`/`assume-unchanged` 等隐藏索引状态，逐字节对照工作树所有跟踪文件与 `HEAD` blob，并核对 tgz 内跟踪文件与 `HEAD`；未跟踪文件仍由 `git status` 拒绝。 仓库以 `.gitattributes` 的 `* text=auto eol=lf`（以及 `*.tgz -text`）固定跟踪文本为 LF，故 `core.autocrlf=true/core.eol=crlf` 的干净检出与 LF 检出逐字节一致、候选 tgz 相同（对已有克隆需重新检出或按新属性取得 LF 文件）。
- `scripts/check-versions.mjs` — 模式参数 `--offline`/`--host`/`--cli` 互斥，冲突或重复及 `--strict-runtime` 与非宿主层组合直接打印冲突并退出 2，不进行宿主发现也不打印通过。
- `docs/DECISIONS-round2.md` / `docs/FIX-LOG.md` / `docs/CHANGELOG.md` — 规则、历史决策与版本变更记录；操作步骤以本手册为准。


## Structured stage results (U2a)

`scripts/codex-upgrade-check.mjs` exchanges structured stage payloads with child probes via dedicated temporary JSON files (`DSH_UPGRADE_STAGE_RESULT`) rather than parsing human logs. Statuses are `PASS`, `PASS_WITH_REVIEW`, `FAIL`, `ERROR`, `NOT_RUN`; sources are `real`, `fixture`, `unknown`. Every passing stage (`PASS`/`PASS_WITH_REVIEW`) must carry a non-empty `evidence` string list bound to this candidate, and its `exitCode` (if present) must agree with status (`0` for pass/review, `1` FAIL, `2` ERROR) with no `error` on success; violations are reported as `invalidStages`/`stageProblems` and block promotion (`UPGRADE CHECK FAIL`, exit 1) and are rejected by stage result read/write. `protocol-adoption` eligibility additionally adds explicit reasons such as `stage-missing-evidence:L2` / `stage-exit-code-contradicts-status:L2` and never trusts cached eligibility flags. A `PASS_WITH_REVIEW` exits 0 but prints `UPGRADE CHECK REVIEW` with `reviewRequired=true promotionReady=false`, never a bare PASS. Promotion additionally requires required stages passing with real evidence, bound candidate identity/artifact digest, and explicit per-item review resolutions; fixture or missing evidence remains `CHECKS PASSED — PROMOTION NOT READY`. Sources default to `unknown`; only an explicit fixture marker yields `fixture`, and real evidence must be positively established rather than assumed by absence of a fixture marker. `--live` L2 is refused before any child spawn in 28A pending Step29 selection/protocol wiring. Later-stage FAIL/ERROR preserves earlier review items and leaves unexecuted stages `NOT_RUN`.


## Handshake raw-response validation (U1b)

`CodexAppServer` exposes optional probe-only `onInitializeResponse` before marking alive; production without it consumes UA unchanged. Handshake probes validate the raw result against candidate `v1/InitializeResponse.json` and full aggregate definitions, require four non-empty string fields, and require the first user-agent product token X.Y.Z version to equal `codex-cli --version` exactly (normal platform suffixes allowed; rc suffixes/substring collisions rejected). Logs carry field names/categories/version only, never codexHome or raw response. `upgrade:check` owns a temporary candidate tree across L0→L1, passes it explicitly to b0 and checks its digest before and after L1; the candidate version observed by L0 is passed explicitly to L1 so binary version, raw UA product version and stage version must match exactly. `--live` remains refused.


## Adoption evidence and staged preparation (U2b)

U2b manifest binds baseline/candidate SHAs, candidate binary realpath/version/source, generation args, exact `probe/codex-schema` and `probe/app-server-ts` file counts/digests and algorithm, baseline/candidate anchors, structured stage results, review resolutions and an approval fingerprint. Eligibility is recomputed (never trusts input booleans): stages must be promotion-ready with real evidence/identity, approval must bind current fingerprint/SHAs, and candidate anchor must match tree digests rather than being recalculated. `prepareStagedAdoption` prepares both trees + candidate anchor in an isolated staging directory, verifies digests and `checkCodexAnchor`, reports `STAGED` only after all checks, and discards staging on interruption; it never modifies the working repository or target trees and never auto-updates anchors. `STAGED` is not automatic adoption or release approval.


## 候选宿主评估与正式采用（D1c）

1. **识别**：显式 `--candidate-host --expected-version <exact> --install-dir <absolute>` 与 `DSH_BIN`，共享 `resolveDshRuntimeSource` 证明 launcher/entry/root/modules 同源。Desktop launcher 仅接受规范符号链接解析前导后的物理 `resources` 命令（或双引号相对根）、直接或 `uname` Linux/default 双分支宿主 executable、规范 entry 回退与显式 `"$entry"` 传参；`resources`/`entry`/`executable` 仅允许精确模板赋值及纯变量展开，其他赋值/读取/覆盖在零执行前拒绝。模板先从实际 `realBin` 独立确定 canonical `Resources`，对选中 entry、安装根、六宿主包与 Electron 做组件边界物理归属；ASAR 核对归档及包内入口：标准 Chromium Pickle 头校验 sizePickle=4、外层 H=8+align4(L)、内层 P=H-4、dataStart=8+H 且仅解析 [16,16+L)，旧简化头仅当前三个结构字段全零时兼容；包内数据 offset/size 为非负安全整数且完整区间不超出归档，合法零字节保留；unpacked/separate 按物理 realpath，合法同源链接保留。首次 `--version` 前验证六个 `HOST_MODULES` 的锁定运行时入口及受支持 manifest runtime 声明（bin/main/exports 根、`dsh` 显式 `exports["./lib/bin.js"]`，以及无有效 main/exports 时存在的包根 `index.js`）。对已证明的 Desktop CLI 模板入口（沿模板识别保留 `desktopCli` 身份，canonical 别名不丢失）无条件核验已知直接依赖 `@deepseek-ai/dsh/lib/bin.js`：物理 separate/unpacked 入口由受控 Node ESM helper（可信 process.execPath、最小环境、超时、只解析不执行）从实际入口取得实际目标 URL，再经 fileURLToPath→realpath→普通可读文件→包/安装归属证明；ASAR 虚拟入口仅接受无 exports 直接路径、唯一 exact、唯一非空星号 pattern 与可确定的 ESM 条件分支（键序、node/import/default、null 终止；未知/版本相关条件拒绝），不遍历其他通配符子路径或传递依赖。任何混源/损坏归档在首次执行前 `mixed-source`/`missing-modules`/`unprovable-entry`，A/B 零执行。第七轮补充：非模板显式 `.js/.mjs/.cjs` 或 Node shebang 无扩展名入口用现有 TypeScript AST（只解析不执行）识别静态 import/export、字符串字面量/无插值模板动态 `import()`、转义及括号包裹的参数/callee；命中已知直接依赖时复用同一物理/ASAR 证明，字面量 `require()`、`module.require()`、字符串字面量 `module['require']()` 与括号包裹成员键 `module[('require')]()`（参数/callee/成员键均递归去括号，含可选链）命中已知目标在执行前以 `unprovable-entry` 拒绝，无该直接导入的普通 launcher 不套用 Desktop 专属契约；ASAR exports 另拒绝混合子路径/条件根及映射后空段、`.`、`..`、大小写不敏感完整 `node_modules` 段（保守支持子集，不等于宣称 Node 语法非法）；真实 inherit 探针逐笔断言 `expectedRevision` 等于并发写前 Host revision。第八轮补充：静态 NewExpression（new require(...)、嵌套括号、new module.require(...)、new module['require'](...)）复用同一 require 识别并执行前拒绝已知目标，无关构造保持允许；ASAR 单星号映射在映射结果校验之外还校验 wildcard 捕获段（拒绝空段、`.`、`..`、大小写不敏感完整 node_modules），物理 Node helper 对捕获 `.` 报 ERR_INVALID_MODULE_SPECIFIER；strict 与普通模式（host unset/host B/candidate B）负控均必须断言 DSH_SOURCE + 手写准确 reason + 无成功身份前缀（含候选长后缀输出）+ 正常 exit1 无 spawn/signal + A/B 零执行。
2. **比较**：候选版本与正式清单不同仅逐项记录差异（包版本、engines、runtime 字节漂移），输出 `CANDIDATE REVIEW`/`CANDIDATE EVIDENCE`，`formalCompatibility:false`、`adoptionEligible:false`。硬失败（缺包/入口/导出、加载或关键行为失败、归档损坏、降版、strict 漂移）不能被 REVIEW 吞掉。
3. **评审**：候选差异只是待审项，不输出正式兼容通过；正式模式继续以 `verified-compat.json` 基线拒绝非基线宿主。
4. **联测**：合成 fixture 结果由实际证据来源（fixture/real/unknown）标注；合成业务失败必须非零并记录 FAIL，不能作为采用依据。
5. **采用**：仅经正式门禁、人工评审与授权联测后另行更新基线；候选运行不修改 `verified-compat.json`、协议 anchor、`package.json`/`engines.dsh`，不自动采用。
