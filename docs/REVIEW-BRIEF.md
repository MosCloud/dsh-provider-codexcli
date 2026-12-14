# 评审简报 · dsh-provider-codexcli

> 你是被邀请的独立评审者。你的任务**不是**夸奖或复述，而是**找出这个设计会失败的地方**。
> 简报只给背景和规则；设计本身请自己读文件，不要依赖简报的转述。

---

## 1. 项目背景

**目标**：给 DeepSeek Harness（下称 DSH）新增一个 LLM provider，让 GPT 系列模型在 DSH 里可用，
但**不产生任何新的 OAuth 登录态**——推理请求由本机已登录的 `codex` CLI（codex-cli 0.177.3，
ChatGPT Plus 订阅）代为发出。

**动机**：DSH 自带 `dsh-llm-pi-ai` 里有一个 `openai-codex` provider，但它走 pi-ai 自己的
OAuth（`localhost:1455/auth/callback`），不复用 CLI 登录，用户认为会带来风控问题。

**当前阶段**：设计已成型，尚未写代码。需要独立评审找出缺陷。

## 2. 必读材料

| 文件 | 内容 |
|---|---|
| `docs/DESIGN.md` | 完整技术设计（722 行）：DSH 契约、codex 协议、工具循环、认证、决策、状态机 |
| `docs/PLAN.md` | 实现梳理：目标、里程碑、风险登记、待验项 |
| `probe/REPORT-dsh-llm.md` | DSH LLM provider 接缝的源码级分析 |
| `probe/REPORT-codex-protocol.md` | codex app-server 协议实测（含真实抓包、延迟数据） |
| `probe/REPORT-auth.md` | codex 认证、出站流量、配额实测 |
| `probe/scripts/*.mjs` | 我自己写的探针脚本，可直接读、可直接跑 |
| `probe/app-server-ts/` | codex 协议的 TS 绑定（97 文件），**注意：TS 绑定故意省略了部分字段** |
| `probe/codex-schema/` | codex 协议的 JSON Schema（450 文件），**这是权威来源** |

DSH 安装目录（只读参考）：`/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/`
其 `node_modules/@deepseek-ai/` 下有全部包的**源码 `.ts`**，是最可靠的事实来源。

## 3. 设计的承重假设（重点攻击对象）

下面每条都是设计成立的前提。**任何一条不成立，设计就要改。**请逐条质疑：

1. **暂停—恢复可行**：codex 发出 `item/tool/call` 反向请求后，客户端可以**延迟应答**（实测扣住 20 秒），
   turn 会一直等；应答后继续同一 turn。设计据此让 DSH 的 agent loop 保持权威。
2. **`dynamicTools` 稳定**：`thread/start.dynamicTools` 能声明 DSH 的工具，codex 回调客户端执行。
   该字段在 TS 绑定里**不存在**，只在 JSON Schema 里有。
3. **`sessionId` 可用**：DSH 的 `GenerateOptions.sessionId` 在每次请求里都存在，可以拿来索引
   thread 与 pending 状态。
4. **purpose 区分辅助调用**：`GenerateOptions.purpose` 非空即辅助调用（会话标题等），可安全降级为无工具路径。
5. **历史可对账**：DSH 拥有会话日志，codex 拥有 thread 历史；靠摘要比对 + 自动重建可以收敛。
6. **单进程多 thread 可并发**：一个 `codex app-server` 进程能同时服务多个 DSH 会话的多条 thread。
7. **固定开销可接受**：裁剪后每个新 thread 约 9.6k 输入 token 的 codex 原生 prompt 开销。
8. **路由即档位**：用 provider 路由（`codex-cli` / `codex-cli-chat`）表达"是否有工具"，
   因为 DSH 的 `LlmCallConfig` 只有四个轴、没有 provider 私有选项扩展位。

## 4. 评审规则

**必须**
- 结论要**落到文件与行**或**实测证据**上。DSH 源码、JSON Schema、探针脚本都可以引用。
- 标注证据强度：`已验证`（有抓包/源码/实测） / `可推断`（有强依据但未直接验证） / `未验证`（你的怀疑）。
- 按严重度分级：`P0 致命`（设计不成立或会静默错数据） / `P1 严重`（会造成故障或返工） / `P2 一般` / `P3 建议`。
- 对承重假设要明确表态：**成立 / 存疑 / 不成立**，并给理由。

**禁止**
- 不要复述设计内容充数。
- 不要提纯风格类意见（命名、注释、排版）。
- 不要给"建议加强测试""注意安全"这种放之四海皆准的空话。
- 不要因为"技术上有挑战"就判定不可行——要给出**具体失败路径**。

**如果发现设计整体方向就错了**，请直说，并给出你的替代方案与代价对比。
宁可刺耳，不要客套。

## 5. 输出

写到 `docs/REVIEW-r1-<你的名字>.md`，结构：

```
# 评审 · <你的名字> · 第 1 轮

## 一、承重假设逐条裁决
（8 条，各给 成立/存疑/不成立 + 理由 + 证据）

## 二、发现的问题（按严重度排序）
### P0
### P1
### P2/P3

## 三、我认为设计遗漏的
（设计里根本没考虑到的东西）

## 四、如果只能改三件事
（按优先级，各给具体改法）

## 五、总体判断
（可行 / 需重大修改 / 方向有误 + 一句话理由）
```

同一份内容也作为最终答复返回（精简版即可，文件为准）。
