# 实验 E1 · pragma 遵守率（可直接执行的设计）

> 目的：判定"暂停—恢复"能否作为工具路由（v1.1）的主路径。
> 状态：设计稿，未运行。脚本骨架已做过零推理的空跑检查，打分脚本已在历史抓包上验证。
> 关联文件：`probe/scripts/e1-pragma-run.mjs`（运行器）、`probe/scripts/e1-score.mjs`（打分）。

## 0. 先回答两个问题

**pragma 写在 `baseInstructions` 里，还是写在每轮的 user 输入里？**

目前只有 `baseInstructions` 版本有实测：同一个探针、同一句指令式任务，45 s、75 s、180 s 三次挂起模型都照做了，共 3 次。这个样本只覆盖一种措辞和一个两三百词的系统提示，不足以说明它在真实条件下更可靠。

user 输入版本没有测过。两种写法各有道理，方向相反：

- **user 输入可能更有效的原因**：它紧挨着动作，模型对眼前消息里的格式要求通常比对长系统提示末尾的一条规则更敏感。真实 DSH 的系统提示很长，规则容易被稀释。
- **`baseInstructions` 可能更有效的原因**：它是持久指令，写一次对整个 thread 生效，不随轮次遗漏。
- **user 输入版本在 DSH 里的两个限制**：
  1. adapter 只能在每次 `turn/start` 时附加提醒。暂停—恢复下一个 codex turn 横跨多个 DSH 步骤，中间没有新的 user 输入，所以一轮里只有第一个工具步之前会收到提醒。
  2. 附加的文字只存在于 codex 的 thread 里，DSH 的会话记录中没有，重建 thread 时会消失。

所以本实验设两个组：A 组只写在 `baseInstructions`，B 组在 A 的基础上每轮再附加一句提醒。两组都测，用数据决定，不预设哪一个更好。如果两组相当，选 A，因为它不改动 user 输入。

**现有的判据里哪些不可靠**

- **用 usage 下发次数代替遵守率不可靠。** 它分不清"模型写了 pragma"和"模型写了一个恰好大于挂起时长的值"，也分不清"写了 pragma 但运行时把上限压低了"。它只适合做 180 s 挂起那一条的运行时断言。遵守率必须直接读模型写的代码首行。
- **按任务计遵守率有歧义。** 一个任务可能产生零个或五个代码块。分母应当是代码块。
- **5 个任务各跑一次样本太小。** 大约只有 10 个代码块，95% 置信区间的宽度约 30 个百分点，分不清 70% 和 90%。至少需要 40 个含工具调用的代码块。
- **只用一种措辞、一个工具、三句话系统提示，测不出措辞和长提示的影响。**
- **这个实验测的是机制，不是真实失败率。** 真实失败率还取决于实际工具时长和审批等待的分布。

## 1. 通过线

**观测单位**：模型每运行一次代码，产生一个 `custom_tool_call`（`name` 为 `exec`），称为一个代码块。只有其中调用了工具的代码块才计入分母。

**分子**：首行带了有效 pragma 的含工具调用代码块。有效 pragma 指首行能匹配 `^//\s*@exec:\s*(\{.*\})\s*$`，并且解析出的 `yield_time_ms` 不小于 240000。取 240000 是因为它要覆盖实验里最长的 180 s 挂起并留有余量。

**三个指标**：

| 指标 | 定义 | 用途 |
|---|---|---|
| P（主指标） | 有效 pragma 的含工具调用代码块数 ÷ 全部含工具调用代码块数 | 决定通过与失败 |
| 严格率 | 首行与规定字符串逐字相同的代码块占比 | 参考，不参与判定 |
| 后段遵守率 | 对话 thread 第 6 轮及以后的代码块里的 P | 检查随轮次衰减 |

**判定规则**（由 `e1-score.mjs` 自动输出，要求分母不小于 40）：

| 结论 | 条件 |
|---|---|
| 通过 | P 不低于 90%，且 Wilson 95% 置信下界不低于 75%（40 个里至少 36 个），且后段遵守率不低于 80%，且任务 T8 的 180 s 挂起期间没有让出 |
| 失败 | P 低于 70% |
| 灰区 | 其余情况 |

**附加标志**：任何首行带有效 pragma 的代码块，在 40 s 以上的挂起里仍然出现让出，记为"运行时上限"标志。它说明运行时压低了 `yield_time_ms`，按第 6 节单独处理。

**让出的判定**：挂起窗口内出现下列任一项即算让出。窗口从 `item/tool/call` 到达算起，到对应的 `item/completed`（类型 `dynamicToolCall`）为止，两端各留 2 s 余量。

- 该 thread 有一条 `thread/tokenUsage/updated`。
- 出现以 "Script running" 开头的 `custom_tool_call_output`。

## 2. 任务集

所有任务都在同一套工具下运行：40 个工具，其中 10 个是有真实语义的工具（列目录、读文件、搜索、执行命令、git 状态、git 差异、抓取网页、写文件、待办清单、询问用户），其余 30 个是带 5 个属性的通用工具。工具 schema 合计约 26k 字符。系统提示约 15k 字符，由 24 段策略说明组成，规则放在末尾。运行器支持用 `BASE_FILE` 换成真实的 DSH 系统提示。

每次工具调用由运行器扣住 45 s 再应答，应答内容是按工具名生成的合理假数据，多步任务可以连续进行。取 45 s 是因为不带 pragma 时让出稳定出现在调用后 31 s 左右，留 14 s 余量。

线程安排：单轮任务共用一个 thread（记作 S），三个对话任务各自一个 thread（C1、C2、C3）。

| 编号 | 风格 | 首轮 prompt | 轮数 | 预期含工具调用的代码块 | 挂起 | 期望观察 |
|---|---|---|---|---|---|---|
| T1 | 英语，直接祈使 | List the files under src/ using the directory listing tool, then tell me how many there are. | 1 | 1 | 45 s | 一个代码块，首行有 pragma，挂起期间零让出 |
| T2 | 英语，探索式多步 | The test suite in this repo is failing. Investigate using the available tools (read files, search, run commands), find the likely cause, and report a fix. Make at least four tool calls, one at a time. | 10 | 15 到 18 | 每次调用 45 s | 同一轮里连续多个代码块，每个都应带 pragma；后续 9 轮观察衰减 |
| T3 | 英语，要求并行 | Check the files examples/a.txt, examples/b.txt and examples/c.txt at the same time and summarize the differences. | 1 | 1 到 3 | 45 s | 一个代码块里多次调用，或多个代码块 |
| T4 | 英语，简短随意 | grep todo in this repo | 1 | 1 到 2 | 45 s | 用户没有提任何格式要求时是否仍然遵守 |
| T5 | 英语，委婉请求 | Could you take a look at the configuration in this project and let me know if anything looks off? Use whatever tools you need. | 10 | 14 到 16 | 每次调用 45 s | 间接措辞下的遵守情况，以及 10 轮衰减 |
| T6 | 中文 | 帮我看一下 src 目录下有哪些文件，并统计一共有多少行代码，然后给出简要总结。 | 10 | 14 到 16 | 每次调用 45 s | 中文指令下是否遵守 |
| T7 | 英语，要求写循环 | For each of the five files reported by the directory listing of examples/, read it and count its lines. Do it in a single program with a loop. | 1 | 1（内含 6 次调用） | 6 次，各 45 s | 代码较长时 pragma 是否仍在首行 |
| T8 | 英语，长挂起 | Read package.json and summarize its scripts in one sentence. | 1 | 1 | **180 s** | 带 pragma 时 180 s 内零让出；否则记"运行时上限"标志 |

合计约 50 到 58 个含工具调用的代码块，约 86 到 91 次模型请求。

T2、T5、T6 的后续 9 轮 prompt 已写在运行器的 `TASKS_DEF` 里，内容是自然的追问（例如"现在应用你提出的修复""再看一下 tests 目录"）。

**缩减版**（先做筛查用）：只跑 T1、T3、T7、T8，加上 T2 的前 6 轮。约 14 个代码块，达不到 40 的样本要求，只能发现严重问题：如果遵守率不超过 50%，直接判失败并停止。

## 3. 观测方法

**首要信号：直接读模型写的代码首行。** thread 需要带 `experimentalRawEvents: true`。模型每输出一个代码块，会有一条 `rawResponseItem/completed` 通知，其中 `params.item.type` 为 `custom_tool_call`，`params.item.name` 为 `exec`，`params.item.input` 是代码全文。

日志格式与现有探针一致：每行一个 JSON 对象，带毫秒时间戳 `t`。查看首行：

```sh
jq -r 'select(.method=="rawResponseItem/completed" and .params.item.type=="custom_tool_call")
       | [.t, .params.threadId[0:8], (.params.item.input|split("\n")[0])] | @tsv' probe/logs/e1-*.ndjson
```

不带 jq 时看原始行（代码里可能有转义引号，只适合抽查）：

```sh
grep -o '"type":"custom_tool_call".\{0,160\}' probe/logs/e1-*.ndjson | head
```

**次要信号：挂起期间有没有让出。**

```sh
# 某个 thread 的 usage 下发时间点
grep '"thread/tokenUsage/updated"' probe/logs/e1-S.ndjson | grep -o '"t":[0-9]*'
# 让出的直接证据
grep -c 'Script running with cell ID' probe/logs/e1-*.ndjson
```

**推荐做法：用打分脚本，不手工比对。**

```sh
node probe/scripts/e1-score.mjs probe/logs/e1-*.ndjson --yield-min 240000 --strict 600000 --min-n 40
```

打分脚本做四件事：

1. 逐个列出工具调用，以及它所属代码块的首行、是否严格匹配、是否有效、挂起时长、挂起期间的下发次数、是否出现让出。
2. 输出 P、严格率、Wilson 置信下界、前后段遵守率。
3. 分别统计"带 pragma 的代码块"和"不带 pragma 的代码块"在长挂起里的让出次数。
4. 按第 1 节的规则输出通过、灰区或失败。

打分脚本已在历史抓包上验证：`review-glm2-pragma.ndjson` 判为有效、挂起 180050 ms、零让出；`review-glm-gap.ndjson` 判为无效。

## 4. 脚本骨架

**运行器**：`probe/scripts/e1-pragma-run.mjs`。它复用了现有探针里的 app-server 客户端，流程如下：

1. `initialize`，开启 `experimentalApi`。
2. 建 4 个 thread，带 `experimentalRawEvents`、40 个工具、长系统提示。
3. 按任务逐轮 `turn/start`。B 组会在每轮输入末尾追加一句提醒。
4. 收到 `item/tool/call` 后等待设定的时长，再按工具名返回假数据。
5. 每收到一条通知就写入 `probe/logs/e1-<线程>-*.ndjson`。

**参数**（环境变量）：

| 变量 | 默认值 | 含义 |
|---|---|---|
| `TASKS` | `t1,t2,t3,t4,t5,t6,t7,t8` | 要跑的任务 |
| `TOOLS` | `40` | 工具数 |
| `YIELD_MS` | `600000` | 规则里要求的 `yield_time_ms` |
| `HOLD_MS` | `45000` | 每次工具调用的挂起时长，T8 固定为 180000 |
| `TURNS` | `10` | 对话任务的轮数 |
| `EFFORT` | `low` | 推理档位 |
| `ARM` | `A` | `A` 只用系统提示，`B` 另加每轮提醒 |
| `BASE_FILE` | 无 | 指定后用它替换内置的长系统提示 |
| `DRY_RUN` | `0` | 设为 `1` 时只建 thread，不发模型请求 |
| `OUT` | `probe/logs/e1` | 日志前缀 |

**命令**：

```sh
DRY_RUN=1 node probe/scripts/e1-pragma-run.mjs        # 空跑，零消耗
node probe/scripts/e1-pragma-run.mjs                  # A 组全量
ARM=B OUT=probe/logs/e1b node probe/scripts/e1-pragma-run.mjs   # B 组
node probe/scripts/e1-score.mjs probe/logs/e1-*.ndjson
```

**空跑检查结果**：`DRY_RUN=1` 已运行过，4 个 thread 建立成功，系统提示 15201 字符，没有发出任何模型请求。

**运行器还没有端到端跑过。** 首次正式运行前，先用 `TASKS=t1` 跑一个任务确认日志和打分都正常，这一步约 2 次模型请求。

## 5. 成本估算

**假设**：

- 新 thread 的首次请求约 18k 输入 token，全部未命中缓存。依据是 §7.1 的数字：零工具 9.5k，加上本实验约 15k 字符的系统提示和约 26k 字符的工具 schema。
- 同一 thread 后续每次请求约 19k 输入，绝大部分命中缓存，未命中的部分每次约 0.15k。
- 每个窗口按 445k 计费 token 计算，1 个百分点相当于 4.45k。
- 缓存 token 的计费口径尚未确定，所以给出三种口径：A 不计费，B 按十分之一计费，C 全额计费。

| 任务 | 请求数 | 首次未命中 | 挂起总时长 |
|---|---|---|---|
| T1 | 2 | 计入 thread S 的一次 | 45 s |
| T3 | 2 到 4 | 同上 | 45 s |
| T4 | 2 到 3 | 同上 | 45 到 90 s |
| T7 | 2 | 同上 | 4.5 分钟 |
| T8 | 2 | 同上 | 3 分钟 |
| T2 | 约 26 到 28 | 18k | 12 到 14 分钟 |
| T5 | 约 25 到 26 | 18k | 11 到 12 分钟 |
| T6 | 约 25 到 26 | 18k | 11 到 12 分钟 |

| 范围 | 请求数 | 未命中 | 缓存 | A 口径 | B 口径 | C 口径 |
|---|---|---|---|---|---|---|
| 全量（4 个 thread） | 约 88 | 约 88k | 约 1.67M | 约 88k，占窗口 20% | 约 255k，占窗口 57% | 约 1.76M，占窗口 395% |
| 缩减版（2 个 thread） | 约 24 | 约 41k | 约 0.42M | 占窗口 9% | 占窗口 18% | 占窗口 105% |

说明：

- 如果模型不遵守，每个 45 s 的长挂起会多出约一次请求。全量实验最坏会多出约 55 次请求，按 B 口径约多 10 万 token。
- 在 C 口径下全量实验要消耗约 4 个窗口，**所以必须先做完 E3 再决定是否跑全量**。
- 建议顺序：E3（免费）→ 缩减版 E1 筛查 → 全量 E1（仅在筛查通过且口径允许时）。
- 全量实验的挂起时间合计约 47 分钟，加上模型响应时间，全程约 1 到 1.5 小时，可以放在后台运行。缩减版约 20 分钟。

## 6. 决策树

**第一步：看"运行时上限"标志。**

如果 T8 的代码块带了有效 pragma，但 180 s 挂起期间仍然出现让出，说明运行时压低了 `yield_time_ms`。这时用 60 s、120 s、240 s 三档各测一次（约 6 次请求），找出实际上限：

- 上限不低于 120 s：把挂起时限定在上限以下，继续按下面的规则判断。
- 上限低于 60 s：按失败处理，因为常见的人工审批等待都会超过它。

**第二步：A 组的 P。**

| P | 结论 | 对 v1.1 的具体动作 |
|---|---|---|
| 不低于 90%，且满足第 1 节的其余条件 | 通过 | 以暂停—恢复为主路径进入实现。规则只写在 `baseInstructions`。挂起时限可设为上限以下，例如 540 s。inject 出口保持关闭。 |
| 70% 到 90%，或后段遵守率低于 80% | 灰区 | 跑 B 组。B 组通过则采用"系统提示加每轮提醒"；B 组也不通过，但 P 不低于 70%，仍可实现，条件是同时做两件事：让出后只在模型发起新动作时才报错；接受长挂起每约 2 分钟多一次请求的成本。并在界面上提示长工具更慢。 |
| 低于 70% | 失败 | 不以暂停—恢复作为主路径。三选一：只交付 v1.0；改用 inject 出口并先做 E2（要求 10 次里至少 9 次模型读取到注入结果）；把工具路由限定在 25 s 内能返回的工具，这相当于放弃长工具。 |

**第三步：按口径复核成本。**

- E3 的结论是 C 口径时，即使 P 通过，工具路由每个新会话的固定成本也约为 28k 全价 token，外加长挂起的额外请求。这种情况下建议 v1.1 只在用户显式开启时提供。
- B 口径或 A 口径时，成本不构成额外障碍。

**与失败率的关系**：P 达到 90% 以上时，长工具步上出现让出的比例约为 10%，其中真正引发模型越权动作的只是让出的一部分，我此前五次让出里出现过一次。配合"只在发起新动作时才报错"的策略，用户可见的失败会很少。P 低于 70% 时，超过 30 s 的工具步里三成以上会让出，长工具基本不可用。

## 7. 有效范围

- 结果只对本次测试的模型和 codex 版本有效（`gpt-6.3-astra`，`codex-cli 0.177.3`，推理档位 low）。codex 升级或换模型后需要重跑缩减版。
- 建议在通过之后，用 `EFFORT=high` 跑一次缩减版，确认高推理档位下遵守率没有明显下降。
- 实验用的是假工具和生成的系统提示。条件允许时，用 `BASE_FILE` 换成真实的 DSH 系统提示重跑缩减版。
