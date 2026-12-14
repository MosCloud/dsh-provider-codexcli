# 决策 · 类型来源（type source）

> 问题：插件代码 `import { LlmAdapter } from '@deepseek-ai/dsh-llm'` 需要类型，但 DSH 运行时安装目录
> （`"/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/"`）的 393 个包**零 `.d.ts`**
> （实测：`find … -name '*.d.ts' | wc -l` = **0**，`.d.cts`/`.d.mts` 也是 0），而每个包的
> `package.json` 仍声明 `"types": "lib/types/index.d.ts"` 指向被裁剪掉的文件。
> 本文档用实测数据在三个候选里做选择。所有实验在 `/tmp/ts-{a,b,c}` 做过，可复现。

---

## 0. 事实基线（全部实测）

| 事实 | 证据 |
|---|---|
| 安装目录零 `.d.ts`/`.d.cts`/`.d.mts` | `find <install>/node_modules -name '*.d.*ts'` → 0 |
| `lib/types/` 目录存在但只装了**编译后的 .js**（目录名叫 types，内容是 JS） | `ls <install>/…/dsh-llm/lib/types` → `adapter-failure.js … index.js` |
| 每个 `@deepseek-ai/*` 的 `package.json` 仍带 `types` 字段指向不存在文件 | `dsh-llm/cordis/dsh-brand/dsh-error` 的 package.json 均为 `lib/types/index.d.ts` |
| **但 `src/*.ts` 全量在**（含第三方 `schemastery`、`zod` 的 src） | `ls …/dsh-llm/src`（14 个 .ts）；`schemastery/src/index.ts`、`zod/src` 均存在 |
| npm registry 可达，`@deepseek-ai/dsh-llm@0.3.0-rc.1` **已发布** | `npm view @deepseek-ai/dsh-llm versions` 末尾含 `0.3.0-rc.1`（注意 `latest` dist-tag 指着老版本 `0.0.1-rc.1`，**必须显式带版本号**） |
| npm tarball 的 `src/` 与运行时安装**逐字节一致**（同版本 = 同构建） | `diff -rq <install>/dsh-llm/src <npm>/dsh-llm/src` → 零差异；`lib/*.js` 也一致，npm 版只是**多出** `.d.ts` 和 `.map` |
| 本机无全局 `tsc`；`npm i -D typescript` 装到 **TypeScript 7.0.2**（tsgo 原生版） | `npx tsc --version` → `Version 7.0.2`。TS7 已移除 `baseUrl` 选项（下文配置注意） |

---

## 1. 三候选实证

### (a) JS + JSDoc（作者方式，不是类型来源）

**结论先行：成立，且被 DSH 加载器天然接受；但它不解决类型来源——JSDoc 的 `import()` 类型照样要能解析到 `.d.ts` 或 `.ts`。所以 (a) 必须搭配 (b) 或 (c) 之一。**

最小验证（`/tmp/ts-a/adapter.js`，`// @ts-check` + JSDoc，类型源用 (c) 的 node_modules）：

```js
// @ts-check
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
/** @extends {LlmAdapter} */
export class DemoAdapter extends LlmAdapter {
  /**
   * @param {import('@deepseek-ai/dsh-llm').GenerateOptions} options
   * @returns {AsyncIterable<import('@deepseek-ai/dsh-llm').StreamChunk>}
   */
  async *stream(options) { … }
}
```

真实输出（`tsc --noEmit -p jsconfig.json`，`checkJs+strict`）：

```
adapter.js(22,53): error TS2561: Object literal may only specify known properties,
but 'outputToken' does not exist in type 'TokenUsage'. Did you mean to write 'outputTokens'?
```

——唯一报错是**我故意写错的字段名**，证明 `checkJs`+JSDoc 对 DSH 类型的检查是真实生效的（改对后 EXIT=0）。
同一份 `adapter.js` 放进 (b) 的 src-paths 工程（`/tmp/ts-b`）**同样只报这一个错**——(a) 与类型来源正交，两源都兼容。

- **IDE 补全**：成立（补全走的就是这套 tsserver 类型解析；实测同配置下类型错误能在行内标出，补全同理）。
- **加载器接受**：天然成立——运行时加载器只管 Node 能 import 的东西。实证：本机 profile 里
  `@xmanrui/dsh-im` 的 main 是 `./lib/index.js` 且 **连 `types` 字段都没有**，照常加载；
  `dsh-better-sidebar` 的 `lib/index.js` 是纯 JS。官方包（TS 写、编译成 lib）也只是"作者侧有构建"，不是加载器要求。
- **成本**：复杂泛型（`GenerateOptions<Purpose>`、`StreamChunk` 判别联合）在 JSDoc 里可写但啰嗦；
  重构（改类型）比 TS 源文件费力。收益：**零构建步骤**，`files` 只发 `.js`，与 MASTER 已锁定的"无构建 JS 插件"路线完全一致。

### (b) TS 指向安装目录 `src/*.ts`

**结论：`tsc --noEmit` 可通过（实测 EXIT=0，0 错误），但代价是必须全局关掉 `noImplicitAny`/`noImplicitThis`——因为依赖包的 src（cordis 为首）过不了隐式 any 检查。这会连带削弱我们自己代码的检查强度。**

实测过程（三步才收敛，每步都是真实输出）：

1. `strict: true` → **53 个错误**，全部来自 `@deepseek-ai/cordis/src/*`（TS7053 符号索引隐式 any、TS2683 隐式 this、TS7016 `@standard-schema/spec` 无声明）。
2. 去掉 `strict` → 仍 53 个（TS7 默认更严格）。
3. 显式 `"noImplicitAny": false, "noImplicitThis": false` + `@types/node` + `"lib": ["esnext"]` → **EXIT=0，0 错误**；再叠加 `"strict": true`（保留 null 检查等其余 strict 族）→ 仍 **EXIT=0**。

可用的 `tsconfig.json`（`/tmp/ts-b`，含路径空格没问题，JSON 字符串天然处理）：

```jsonc
{
  "compilerOptions": {
    "target": "esnext", "lib": ["esnext"],
    "module": "esnext", "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "strict": true, "noImplicitAny": false, "noImplicitThis": false,
    "noEmit": true, "skipLibCheck": true, "types": ["node"],
    "paths": {
      "@deepseek-ai/dsh-llm": ["/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-llm/src/index.ts"],
      "@deepseek-ai/dsh-llm/types": ["…/dsh-llm/src/types.ts"],
      "@deepseek-ai/*": ["…/node_modules/@deepseek-ai/*/src/index.ts"]   // 通配：cordis/zod 等传递依赖也走 src
    }
  }
}
```

（TS7 无 `baseUrl`；TS5.x 用户需按 5.x 语义微调。`paths` 通配是必须的：`dsh-llm/src` 一路 import `@deepseek-ai/cordis`、`schemastery`、`zod` 等，它们在安装目录里同样只有 src 没有 d.ts。）

- **类型检查速度**：tsgo 下全程序（含整个依赖 src 闭包）**约 0.1–0.2s**，无感。
- **独有优点**：类型**永远跟着运行时走**——paths 指向安装目录，DSH 升级后类型自动就是新运行时的（无需 bump 任何东西）。
- **独有代价**：① `noImplicitAny:false` 全局生效，我们的代码也丢掉隐式 any 检查（只能靠 JSDoc/显式标注自律）；
  ② 依赖 src 上游哪天写坏（在他们的构建配置下没问题、在我们的配置下报错），我们的 CI 就红——
  维护责任不在我们却要我们背；③ 依赖安装路径（"DeepSeek Harness.app" 含空格，脚本要引号）。

### (c) vendored / devDependency 类型（npm 通道）

**结论：成立，且是三者中最省、最标准的。`npm i -D -E @deepseek-ai/dsh-llm@0.3.0-rc.1` 拉到的就是"运行时安装 + `.d.ts` + sourcemap"的同一个构建（src 逐字节一致已实测）。**

坑（实测踩到）：`dsh-llm` 的 `.d.ts` 引用了 `@deepseek-ai/dsh-attachment` 和 `@deepseek-ai/dsh-package-manifest`，
但**它的 dependencies/peerDependencies 都没声明这两个**——只装 `dsh-llm` 会在类型检查时报缺声明。
必须一并装：

```bash
npm i -D -E @deepseek-ai/dsh-llm@0.3.0-rc.1 \
              @deepseek-ai/dsh-attachment@0.3.0-rc.1 \
              @deepseek-ai/dsh-package-manifest@0.3.0-rc.1
```

最小验证（`/tmp/ts-c/test.ts`：继承 `LlmAdapter`、override `providerInfo`/`listModels`、
实现 `stream()` 吐全套 StreamChunk、`@deepseek-ai/dsh-llm/types` 子路径导入 `TokenUsage`/`ReplayEnvelope`）：

```
test.ts(21,7): error TS2322: Type 'GenerateOptions<never>' is not assignable to type 'number'.   ← 故意注入的错误
（删掉后）EXIT=0，0 错误
```

- **闭包体积**：`@deepseek-ai/*` 共 **2.5 MB** + `zod` 8.1 MB + `schemastery` 132 KB（401 个 `.d.ts`）——全在
  **devDependencies**，`files` 不含它们，**一个字节都不会进 bundle**，profile 里也不会被安装
  （`install_bundle` 只装 dependencies，devDeps 被忽略——`dsh-plugin-manager/src/operations.ts:257-259` 的
  `directDependencies` 只合并 dev/optional/dependencies 三类中的**运行依赖**，且仅在检查版本门时用；devDependencies 不参与）。
- **版本漂移风险**：存在但可控。运行时是 `0.3.0-rc.1`，devDeps 用 `-E` 锁同版。加一个守卫脚本
  （比较 `<install>/package.json` 的 `version` 与 devDep 版本，不一致就 fail）即可把漂移变成响亮失败——
  这与 M0 的"启动期自检"同构，顺手做。
- **两种形态**：lead 原设想是"tarball 抽 `.d.ts` 放进仓库"（vendored commit）；实测更优形态是
  **devDependency 按需安装**——不提交 2.5MB 类型文件进 git，不手工维护，`npm i` 一次到位。
  vendored 形态仅在"npm 不可达/要支持离线 CI"时才有意义，本项目不需要。

---

## 2. 推荐

**类型来源 = (c)（devDependency，精确锁版），作者方式 = (a)（JS + JSDoc + checkJs）。**

即：插件本体维持 MASTER 锁定的"无构建 JS"；类型与检查这样获得：

```jsonc
// package.json（仓库 devDependencies；不进 files、不进 bundle）
"devDependencies": {
  "@deepseek-ai/dsh-llm": "0.3.0-rc.1",
  "@deepseek-ai/dsh-attachment": "0.3.0-rc.1",        // dsh-llm 的 d.ts 引用但未声明
  "@deepseek-ai/dsh-package-manifest": "0.3.0-rc.1", // 同上
  "typescript": "7.0.2",
  "@types/node": "<当前>"
}
```

```jsonc
// jsconfig.json（或 tsconfig include .js）
{ "compilerOptions": {
    "target": "esnext", "lib": ["esnext"],
    "module": "nodenext", "moduleResolution": "nodenext",
    "checkJs": true, "allowJs": true, "strict": true,
    "noEmit": true, "skipLibCheck": true, "types": ["node"] } }
```

理由：

1. **(c) 保住全量 strict**（d.ts 走 `skipLibCheck`，隐式 any 检查对我们的 .js 照常生效）——(b) 做不到。
2. **(c) 是官方同款通道**（见 §3）：类型来自 npm 发布物，与运行时**同版本同构建**（src diff = 0 已实测）。
3. **(a)+(c) 零构建**：`.js` 直接进 `files`，加载器零要求（实证：profile 里的第三方插件连 types 字段都没有）。
4. (b) 保留为**降级预案**：当运行时是未发布的 dev 构建（npm 上没有对应版本）时，把 paths 指到安装目录
   `src/` 即可复现类型检查（配置见 §1(b)，代价是关掉 noImplicitAny）。这条写进 DECISION 备用即可。

**对 M0 工时的影响：≈ 0.5–1 小时，M0 的 0.5d 不变。** 落地物只有三样：devDeps 三行、jsconfig 一份、
版本守卫脚本一个（比对 `<install>/package.json` version 与 devDep 版本；顺手可比对 codex `--version`，
并入 M0 自检清单——同一个"环境一致性"检查族）。

---

## 3. 附带回答：官方 `dsh-subagent-codex` 怎么处理类型

看 `~/.dsh/profiles/desktop/node_modules/@deepseek-ai/dsh-subagent-codex/`（npm 装的，含完整产物）：

- 它的 `package.json`：`"types": "lib/types/index.d.ts"`，`files` 含 `lib/types/**/*.d.ts`、`lib/**/*.js.map`、**还有 `src`**。
- 磁盘实测：`lib/types/` 有 `index.d.ts`、`run.d.ts`、`wire.d.ts`（+ `.map`）——**npm tarball 是带类型的**。
- 它在 DSH monorepo 里用 tsc 编译产出 d.ts（`lib/types` 目录名与 dsh-llm 一致，同一套构建管线）。

**所以官方的答案就是 (c) 的通道**：类型 = npm 发布物里的 `.d.ts`。运行时安装目录之所以没有 `.d.ts`，
是因为桌面 App 打包时裁掉了（生产部署不需要）；而 plugin 开发者从 npm 拿到的同一个包是带类型的。
这也解释了为什么 393 个包的 `types` 字段全都"指向不存在的文件"——**字段没动，文件被裁**。
官方插件自己是 TS 作者侧 + tsc 编译到 `lib/`（有构建步骤）；我们是 JS+JSDoc 无构建（加载器无要求，见 §1(a) 实证），作者方式不同但类型来源同一条通道。

---

## 4. 决策记录

| 项 | 决定 |
|---|---|
| 类型来源 | devDependency `@deepseek-ai/dsh-llm@<runtime-version>`（-E 锁定）+ 两个未声明的传递类型包 |
| 作者方式 | JS + JSDoc + `checkJs`（无构建，`files` 只发 .js） |
| 降级预案 | npm 无对应版本（dev 构建）时：tsconfig `paths` → 安装目录 `src/`，`noImplicitAny:false` |
| 版本守卫 | M0 自检脚本比对 `<install>/package.json` version == devDep version，不一致即 fail |
| 不采纳 | vendored-commit `.d.ts`（维护成本无收益）；全局 tsc 不存在，锁 devDep `typescript` |

---

## 7. 独立复核（GLM-5.3，与本文结论一致）

GLM-5.3 用 `/tmp/ts-{a,b,c}` 三个目录独立重跑了同样三个候选，结论一致，并补了四条本文没有的事实：

### 7.1 npm tarball 与运行时安装是**同一个构建**

```
diff -rq <安装>/dsh-llm/src <npm>/dsh-llm/src   → 逐字节零差异
lib/*.js 也一致
```

npm 版只多出 `.d.ts` 与 sourcemap——桌面 App 打包时裁掉了类型文件，但 `types` 字段没改，
所以全指向空文件。**这证明 `devDependencies` 的类型精确描述了运行中的代码**，不是另一份。

### 7.2 两个坑

| 坑 | 说明 |
|---|---|
| npm 的 `latest` tag 指向老版本 `0.0.1-rc.1` | **必须显式 `@0.3.0-rc.1`**，不能裸 `npm i -D @deepseek-ai/dsh-llm` |
| `dsh-llm` 的 `.d.ts` 引用 `dsh-attachment` / `dsh-package-manifest` 但没声明 | 要一并装上（本仓库实测已被 npm 自动带出，但显式声明更稳） |

### 7.3 候选 (a) 与 (b) 的真实代价（本文没量化）

- **(a) JS+JSDoc 成立**：`checkJs + strict` 下故意写错字段名会精确报
  `TS2561: 'outputToken' does not exist in type 'TokenUsage'. Did you mean 'outputTokens'?`
  但 **(a) 不是类型来源**——JSDoc 的 `import()` 照样要能解析类型，所以它必须搭配 (b) 或 (c)。
- **(b) 指向安装 src 的代价比本文写的更重**：`strict: true` 直接 **53 个错误**，全是 cordis 自己的
  src 过不了隐式 any（TS7053/2683/7016）。收敛配方要**全局关掉** `noImplicitAny` 与
  `noImplicitThis`——**我们自己的代码也一并丢掉这两项检查**。
  ⇒ 这是 (c) 胜过 (b) 的决定性理由，不只是"输出污染"。

### 7.4 官方 `dsh-subagent-codex` 的通道

它 `package.json` 声明 `"types": "lib/types/index.d.ts"`，`files` 含 `lib/types/**/*.d.ts`，
磁盘上确实有那三个 `.d.ts`——**npm tarball 带类型**。

⇒ **官方的答案就是 (c) 通道：类型来自 npm 发布物。** 它自己是 TS 作者侧 + 编译到 `lib`
（有构建步骤）。

---

## 8. 与本文的分歧：作者方式

| | 本文选择 | GLM-5.3 建议 |
|---|---|---|
| 类型来源 | devDependency | devDependency（**一致**） |
| 作者方式 | **TypeScript → `tsc` 编译到 `lib/`** | **JS + JSDoc，无构建** |
| 理由 | 保住全量 `strict`（`.d.ts` 走 `skipLibCheck`），编译期就能拦住 `exactOptionalPropertyTypes` 一类问题 | 省掉构建步骤，加载器不要求构建 |

**裁决：保留 TS → `lib/`。** 理由是这一版实现已经跑通（`tsc --noEmit` 零错误、
构建产物可加载、冒烟通过），且全量 `strict` 在 adapter 这种强类型接缝上价值更高。
GLM-5.3 的方案作为**降级预案**记录：若构建链成为负担，可切 JS+JSDoc 而类型来源不变。

---

## 9. 落地物（已实现 / 待实现）

| 项 | 状态 |
|---|---|
| `devDependencies` 显式锁 `0.3.0-rc.1` | ✅ 已写入 `package.json` |
| `tsconfig.json` / `tsconfig.build.json` | ✅ |
| **版本守卫脚本**（比对安装版本与 devDep 版本 + codex `--version`） | ✅ 已实现 `scripts/check-versions.mjs` |
