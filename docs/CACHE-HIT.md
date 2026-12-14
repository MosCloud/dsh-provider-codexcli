# 输入缓存命中：设计、验证与测试矩阵

> 为什么单独立一章：**缓存命中同时决定两件事**——
> ① 成本（命中后近乎免费，未命中每新 thread 约 4.2–5.7 点）；
> ② 计量正确性（映射错一步，DSH 会**静默丢弃整轮 usage**，或**静默虚报 70 倍**）。
> 两者都不会报错，只会让用户看到错误的数字或错误的账单。

---

## 1. codex 侧报什么

`thread/tokenUsage/updated` 的 `tokenUsage.last` 实测形状：

```jsonc
{ "inputTokens": 13894, "cachedInputTokens": 13696,
  "cacheWriteInputTokens": 0, "outputTokens": 5, "totalTokens": 13899 }
```

**关键语义**（与 DSH 相反）：

| 字段 | codex 的含义 | DSH `TokenUsage` 要求的含义 |
|---|---|---|
| `inputTokens` | **含**缓存命中在内的全部提示 token | **只含未缓存**输入 |
| `cachedInputTokens` | 缓存命中的那部分 | 单列为 `cacheReadTokens` |
| `cacheWriteInputTokens` | 实测**恒 0**（无此计数器） | 可选 |
| `totalTokens` | 全部（≈ input + output） | 必须与 `input + cacheRead + cacheWrite + output` 一致 |

⇒ 直接透传必然双算。

---

## 2. 我在 DSH 真实计量器上跑过的验收矩阵

不是读源码推断，是**把安装目录的 `deriveTurnTokenUsage` 复制出来直接调用**
（`probe/scripts/c0-usage-meter-check.mjs`），喂真实数字。

### 2.1 六种映射的结局

| # | 映射 | 结果 | 危害 |
|---|---|---|---|
| 1 | **`input = raw − cached`、给 `total`、不报 `cacheWrite`** | ✅ **ACCEPTED** `{uncached:198, out:5, total:13899, cacheRead:13696}` | 无——这是正确解 |
| 2 | 直接透传 `raw input` + 报 `cacheRead` | ❌ **DROPPED** | 整轮计量变 `undefined` |
| 3 | 漏 `totalTokens` | ❌ **DROPPED** | 同上（省略时必须同时有 cacheRead 与 cacheWrite） |
| 4 | **漏报 `cacheReadTokens`**（缓存当普通输入） | ⚠️ **ACCEPTED 但虚报** | `uncachedInputTokens: 13894`，实际 198 ⇒ **虚报 70×**，无报错 |
| 5 | 报 `cacheWriteTokens: 0`（数字闭合时） | ✅ ACCEPTED | 无 |
| 6 | **该步完全没有 usage**（工具步的真实形状） | ❌ **DROPPED** | **整轮**变 `undefined`，非"该步为 0" |

### 2.2 `cacheWriteTokens` 的雷是条件性的（**订正一条审查意见**）

七路审查提过"报 `cacheWriteTokens: 0` 会让 `exactPrompt !== knownPrompt` 丢掉整条 usage"。
实测发现这条**只在数字不闭合时成立**：

| 数字是否闭合 | 不报 `cacheWrite` | 报 `cacheWrite: 0` |
|---|---|---|
| `total = input + output`（闭合） | ✅ ACCEPTED | ✅ ACCEPTED |
| 差 1（不闭合） | ✅ **ACCEPTED**（走容差分支） | ❌ **DROPPED** |

原因：`normalizeUsage` 的严格相等检查只在 **`cacheRead` 与 `cacheWrite` 都存在**时触发；
省略 `cacheWrite` 就退化成容差分支（`exactPrompt >= knownPrompt`）。

⇒ **规则「永不报 `cacheWriteTokens`」成立，但理由是"留在容差分支以扛住 codex 的 total 不精确闭合"**，
不是"报 0 一定错"。codex 的 `cacheWriteInputTokens` 恒 0，本来就无从报真值。

---

## 3. 由此固化的实现规则（已写进 `src/adapter.ts`）

```ts
inputTokens     = codex.inputTokens - (codex.cachedInputTokens ?? 0)   // 必须减
cacheReadTokens = cached > 0 ? cached : undefined                       // 必须报
outputTokens    = codex.outputTokens
totalTokens     = codex.totalTokens                                     // 必给
reasoningTokens = 仅当 ≤ outputTokens
cacheWriteTokens                                                        // 永不出现
```

**四条不可省**：减缓存、报 cacheRead、给 total、不报 cacheWrite。
漏任何一条的后果见 §2.1：两条静默丢弃、一条静默虚报。

---

## 4. 已实测的缓存行为

| 观察 | 数据 | 含义 |
|---|---|---|
| 新 thread 冷态 | 未缓存 3,754 | 每个新 thread 全价付一次前缀 |
| 同 thread 第二轮 | **未缓存 198**（缓存 13,696） | 复用 thread 把未缓存输入压到 **1/19** |
| 同 thread 第三轮 | 未缓存 200 左右 | 稳定 |
| 空闲 12 分钟后 | 仍 99.9% 命中（他人实测） | 缓存存活窗口 ≥12 min |
| 带 `dynamicTools` 的新 thread | `cached=0` | **工具 schema 插在可缓存前缀之前，跨 thread 共享被打掉** |

⇒ 对成本最重要的两条设计选择已由数据支撑：
**聊天路由必须持久 thread**；**工具路由每新 thread 全价付**。

---

## 5. 还没验证、必须验证的

| # | 问题 | 为什么要紧 | 怎么测（便宜） |
|---|---|---|---|
| Q1 | **缓存 token 是否计入配额窗口** | 三假设相差 33 倍，决定连聊天路由撑不撑得住 | **E3**：等干净窗口，预注册判据 |
| Q2 | 什么会**打掉**缓存？ | 决定能否靠 fork 换系统提示而不丢缓存 | 3 次对照：只换 `baseInstructions`、只换模型、只加/减一个工具，各测未缓存输入 |
| Q3 | `resume`/`fork` 改 `baseInstructions` 后缓存是否保留 | 系统章节变化的成本 | 与 Q2 合并测 |
| Q4 | 缓存存活上界（12 min 是下限还是上界） | 决定 thread 回收策略（现设 10 min） | 用 6/12/30 min 三档测未缓存输入 |
| Q5 | 工具步缺 usage 能否用 `tokenUsage.total` 累计差值补出 | **v1.1 阻断项** | **E5**，半天 |

**Q2/Q3/Q4 每个只需 2–3 次极短 turn（`gpt-6.1-terra` + `low`），合计不超过 10 次**，
且都应在配额窗口干净时与 E3 一并做。

---

## 6. 运行时自检（待加）

在 `adapter.ts` 产出 usage 前加一条断言，把"静默错"变成"响亮错"：

```ts
const uncached = raw.input - cached
if (uncached < 0) log.warn(...)                       // 不可能，说明 codex 语义变了
if (raw.total !== undefined && raw.total < uncached + cached + raw.output)
  log.warn('codex total is smaller than its parts; the meter may reject this sample')
```

不抛错——因为抛错会让整轮失败，而容差分支本来能接受。只记 warn，
并在 `M4` 的配额面板里暴露最近 N 次的 warn 计数。

---

## 7. 测试矩阵（M1a 验收必跑）

| 用例 | 期望 |
|---|---|
| 冷 thread 首轮 | usage 非零、`cacheRead` 可能为 0、`uncached ≈ 3,700` |
| 同 thread 第二轮 | `uncached < 500`、`cacheRead > 10,000`、总量单调增 |
| 长回复（>1,000 output） | `outputTokens` 与实际字数同量级 |
| 切换模型 | 新 thread、`cacheRead` 归零、`uncached ≈ 3,700` |
| 空闲 12 min 后同 thread | `cacheRead` 仍 > 10,000 |
| 任一轮结束后 | `deriveTurnTokenUsage(sessionEvents) !== undefined`（**防整轮丢弃**） |
| 逐轮对账 | DSH 聚合值 == codex `total` 的 delta（**防双算与虚报**） |

最后两条是 Kimi 在 `ACCEPTANCE-oracle.md` §0.3 给出的断言，直接调用安装目录的
`deriveTurnTokenUsage` —— 与本文件 §2 的方法一致。
