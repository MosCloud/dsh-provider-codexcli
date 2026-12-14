# P3-2 · d0 追加补丁（评审 rev-dsv41 交付）

基线：`client.js` `31865f21…`、`d0` `2ff70515…`、注入器 `9cb43530…`（21 条全绿 / 5 条注入全抓）。

**为什么是文档而不是直接改文件**：我在 21:4x 把整份 `d0` 覆盖写进了仓库（不是增量），与你同一时段的编辑打架了。已被覆盖的内容见文末「事故」。这份补丁只描述增量，你自己贴，我不再写这两个文件。

补丁分四段 + 五条场景。全部在我这边跑过：26 条全绿；四条回退（B / P1 / P2-1 / P2-2）各自只打红一条，见矩阵。


## 1 · `renderWith` 接受上一次点击产出的状态（3 行）

```js
function renderWith({ snapshot, writable, draft, saving, refreshing, note, noteTone }) {
  hookOverrides.clear()
  // The state a previous click produced can be replayed into the next render. That is
  // how a React re-render is modelled without a React host, and the only way to click
  // refresh twice against the revision the first click left behind.
  if (snapshot !== undefined) hookOverrides.set(0, snapshot)
```


这是让「连点两次」可测的关键：不是再点同一个 handler（它的闭包仍握着点击前的 revision，必然冲突——你撞的就是这个），而是把第一次点击**产出的 state** 回放进下一次渲染。React 的重渲染在这里被压缩成一次显式回放。


## 2 · `runDocument`：四段增量

### 2.1 选项（删掉 `clicks`，它观察不到任何东西）

```js
    draft,
    unsetModels = false,
    reclick = false,
```


### 2.2 毒化写入必须**一次性**，否则夹具在替缺陷打掩护

```js
  // A third writer lands once. Firing on every attempt would make a retrying write look
  // safe by poisoning the retry as well, which is the fixture protecting the bug.
  let fired = false
  const handOver = models => {
    doc.value = { ...doc.value, models: [...models] }
    doc.revision += 1
  }
```


`fired` 一次性是必须的：不设它，`when:'conflict'` 会在重试的那次写入上再毒化一遍，于是「写回改回会重试的 `mutate()`」看起来也安全——夹具保护了缺陷。


### 2.3 抬起响应里的 revision 要在第三方写入**之前**冻结

```js
    // Frozen before any third writer: the response describes what OUR write produced, and
    // a fixture that hands back the revision after the other write hides the whole window.
    const producedRevision = doc.revision
    if (thirdWriter?.when === 'after-lift' && submittedOps.length === 1) handOver(thirdWriter.models)
    // `models` removed rather than set: somebody's "all models", which must never be
    // mistaken for the empty array our lift wrote.
```


不冻结的话，`after-lift` 的第三方写入会把自己造的 revision 塞进抬起响应，`moved` 恒为 false，`kept` 这一格永远走不到。


### 2.4 点击块：一次点击 + 可选回放

```js
  globalThis.__fastTimers = true
  let after
  try {
    if (!disabled) await button.props.onClick()
    // Clicking the same captured handler twice proves nothing: its closure still holds the
    // revision from before the first click, so the second call conflicts whatever the
    // product does. Replay the state the first click produced into a fresh render instead.
    if (reclick) {
      const produced = stateWrites.filter(entry => entry !== null && typeof entry === 'object'
        && entry.status === 'ready' && typeof entry.revision === 'number').at(-1)
      if (produced === undefined) {
        after = { reloaded: false }
      } else {
        const bags = renderWith({ snapshot: { ...produced } })
        const again = refreshButtonIn(bags)
        stateWrites.length = 0
        submittedOps.length = 0
        reads = 0
        await again.props.onClick()
        const spoken = stateWrites.filter(entry => typeof entry === 'string')
        after = {
          reloaded: true,
          text: [...new Set(stateWrites)].filter(entry => typeof entry === 'string').join(' | '),
          tone: toneOf(spoken),
          models: doc.value.models,
          reads,
        }
      }
    }
  } finally {
    globalThis.__fastTimers = false
  }
```


## 3 · `judgeP32` 四个新判定

```js
  if (spec.toneAny !== undefined) checks.push([`tone in ${spec.toneAny.join('/')}`, spec.toneAny.includes(tone)])
  if (spec.reloaded !== undefined) checks.push(['refresh re-read the document', result.after?.reloaded === spec.reloaded])
  if (spec.afterLacks !== undefined) checks.push([`2nd click lacks ${spec.afterLacks.join('+')}`,
    result.after?.reloaded === true && spec.afterLacks.every(key => !String(result.after.text).includes(key))])
  if (spec.afterDoc !== undefined) checks.push([`2nd click leaves ${JSON.stringify(spec.afterDoc)}`,
    sameJson(result.after?.models, spec.afterDoc)])
```


## 4 · 五条场景（放在 `F` 那两条源码断言之前）

```js
  // S1: the writer lands between the decision and the write. B closed this window by
  // fencing on the revision the decision was made against; a retrying write-back would
  // silently overwrite and still report a restore.
  judgeP32('S1 a write that clashes with a newer selection does not land', await runDocument({
    thirdWriter: { when: 'conflict', models: THEIR_MODELS },
  }), {
    has: ['synced'], lacks: ['syncRestoredAfterChange'], toneAny: ['error', 'info'], doc: THEIR_MODELS,
  })
  // S2: the writer lands right after the lift, before any read, with every read healthy.
  judgeP32('S2 a selection written just after the lift is kept', await runDocument({
    thirdWriter: { when: 'after-lift', models: THEIR_MODELS },
  }), {
    has: ['synced', 'syncKeptTheirs'], lacks: ['syncRestoredAfterChange', 'syncRestoreFailed', 'syncUnchanged'],
    tone: 'info', writeBack: false, doc: THEIR_MODELS,
  })
  // S3: two refreshes in one mount. The panel must re-read the document it moved, or the
  // second click reports a conflict nobody caused. The state the first click produced is
  // replayed into a fresh render: that is the re-render, without a React host.
  judgeP32('S3 a second refresh in the same mount is not a conflict', await runDocument({
    reclick: true,
  }), {
    has: ['synced'], reloaded: true, afterLacks: ['syncNotRefreshed'], afterDoc: SAVED_MODELS,
  })
  // S4a: the fourth outcome, and the only path that ever emits it. The fence could not be
  // established, the document still holds our empty lift, so the write happens unchecked.
  judgeP32('S4a an unchecked restore says so, in grey', await runDocument({
    describe: ['missing', 'ok'],
  }), {
    has: ['syncRestoreUnchecked'], lacks: ['syncRestoredAfterChange'], tone: 'info',
    doc: SAVED_MODELS, modelsValue: SAVED_MODELS,
  })
  // S4b: the same path, but `models` was removed rather than emptied. An unset selection is
  // somebody's "all models", exactly as the fenced path already treats it: nothing to write.
  judgeP32('S4b an unset selection is never overwritten', await runDocument({
    describe: ['missing', 'ok'],
    unsetModels: true,
  }), {
    lacks: ['syncRestoredAfterChange', 'syncRestoreUnchecked'], docUnset: true,
  })
```


**label 以磁盘为准**：本节早先写作 `a writer behind the classify fence is not overwritten`，那是改名后的版本；磁盘上（`2f0446ea…`）实际是 `S1 a write that clashes with a newer selection does not land`。注入器的 `mustFail` 按 label 精确匹配，两处必须逐字一致。

## 5 · 回退矩阵（实测）

| 回退 | 打红的断言 |
|---|---|
| 写回改回会重试的 `mutate()`（B） | `a writer behind the classify fence is not overwritten` |
| 去掉写回后的 `await load()`（P1） | `S3 a second refresh in the same mount is not a conflict`（`refresh re-read the document` 先死） |
| `someoneChose` 恢复成 `(Array.isArray && length > 0)`（P2-1） | `S4b an unset selection is never overwritten` |
| `unchecked` 回到 `changed ? 'success' : 'info'`（P2-2） | `S4a an unchecked restore says so, in grey`（`tone=info`） |
| 无（当前代码） | 26 条全绿 |

`S2` 不是新覆盖：`kept` 的 tone 已由老分支 `another writer during the refresh keeps its selection` 的 `tone: 'info'` 钉住，S2 只是把同一格搬到真实文档上。

## 6 · 事故记录

21:4x 我用整份文件覆盖了 `probe/scripts/d0-client-render-smoke.mjs`（`2f0446ea`）。若你此后加过名为 `a writer behind the classify fence is not overwritten` 的分支与第 6 条注入，那份内容在磁盘上已不存在——我搜过 `/tmp` 与仓库，只剩注入器里那行引用。上面第 4 段里的同名分支就是它的等价物（同断言、同预期），把注入器的 `mustFail` 指向这个 label 即可复原。除此之外你新增的任何东西需要重贴一次。

## 7 · 第 6 条注入（注入器增量；你盘上现在是 5 条）

指向 S1，锚点取自 `client.js` `0d01129f…` 的 `:739-743`（`settings.mutate(ns, ops, entry.revision)` 那段）。贴进 `injections` 数组末尾：

```js
  {
    name: 'the write-back goes back through the retrying helper',
    why: 'the fence only holds if the write carries the revision the decision was made on',
    mustFail: ['a writer behind the classify fence is not overwritten'],
    apply: text => replaceOnce(
      text,
      "              const write = await settings.mutate(\n                snapshot.ns,\n                [{ op: 'set', path: ['models'], value: restore }],\n                entry.revision,\n              )",
      "              const write = await mutate([{ op: 'set', path: ['models'], value: restore }])",
    ),
  },
```

锚点若被重排命中失败，`replaceOnce` 会返回 `undefined` → 注入器打 `SKIP` 并计入失败，不会静默放过。

## 8 · 顺序断言：状态行必须熬过 `load()`（8 行，改动 `refreshCatalogue` 之前先落这条）

`load()` 里有一句 `setNote(undefined)`，而 `refreshCatalogue` 靠"先 `load()` 再 `setStatus`"才让结果活下来。把这两行调换，**26 条一条都不红**（实测：`order` 回退 = 0 FAIL），因为断言只看文本在不在 `stateWrites` 里，不看它最后有没有被清掉。MiniMax 那条"`load()` 无条件清空结果消息"正好动这里。

```js
// runDocument 的返回值里加一行：不过滤、保序
    raw: [...stateWrites],

// judgeP32 里，在 tone 判定之前
  // 状态行必须是 handler 清 busy 标志之前最后写下去的东西。`load()` 会清 note，
  // 所以"先说话后重读"的刷新以一个已经被抹掉的 note 结尾——文本检查看不见。
  if (tone !== undefined) checks.push(['status survives the re-read',
    result.raw.at(-1) === false && result.raw.at(-2) === tone])
```

实测：当前代码 26 条仍全绿；把 `setStatus` 挪到 `await load()` 之前 → **9 条红**（所有写了状态的分支）。

## 9 · 注入器诊断拆分（我已直接改，`3f0ea268…`）

`mustFail` 里的 label 不存在时，旧代码报 `already red without the injection`，与"场景本来就在红"混为一谈。现在分开：

```
FAIL  inject: the write-back goes back through the retrying helper
      label not printed by the smoke: a writer behind the classify fence is not overwritten
      means the scenario was renamed or removed; fix mustFail, not the smoke
```

这条在你们两次撞 label 的时候都会立刻指出来。文件在我这边改的，行数 12 行，改动只在失败分支的措辞与分组。

## 10 · P3-3：让 `load()` 可被行为断言（三条源码断言的替代）

`load()` 唯一的无人触发入口是挂载 effect。夹具把 effect 丢掉了（`useEffect: () => {}`），于是"别人改文档后重读会不会抹消息"只能退化成源码正则。**不是要回放 `load()` 的 state——是把 effect 回调留下来，自己跑一次**。状态回放解决的是"产出"（P1 连点），effect 解决的是"运行时替我触发"（P3-3）。

`d0` 三处（共 6 行）：

```js
// 1) 收集而不是丢弃
  useEffect: fn => { effectCalls.push(fn) },

// 2) 收集器（放在 stateWrites 旁边）
/** Effect callbacks of the current render, in mount order. */
const effectCalls = []

// 3) 每次渲染前清空，并交给调用方
  effectCalls.length = 0            // 与 loadingSlot / hookIndex 一起重置
  bags.effects = effectCalls.slice() // 与 bags.hooks 一起导出
```

新增一条场景（`renderWith({})` 之后）：

```js
  {
    const bags = renderWith({})
    const realDescribe = ctx.remote.settings.describe
    let described = 0
    ctx.remote.settings.describe = async () => { described += 1; return realDescribe() }
    stateWrites.length = 0
    try {
      for (const effect of bags.effects) effect()
      await new Promise(resolve => setTimeout(resolve, 0))
    } finally {
      ctx.remote.settings.describe = realDescribe
    }
    const cleared = [...stateWrites].some(entry => entry === undefined || entry === '')
    console.log(`${!cleared ? 'PASS' : 'FAIL'}  P3-3b a background re-read writes no clearing of the note`)
    if (cleared) process.exitCode = 1
    console.log(`${described > 0 ? 'PASS' : 'FAIL'}  P3-3b the effect under test really re-reads the document (${described})`)
    if (described === 0) process.exitCode = 1
  }
```

三种"把清空放回去"的写法，实测：

（下述为**放宽正则之后**的实测，`32 条` 版本；`load` 体内断言简称 L，计数简称 C，§10 行为简称 B）

| 放回去的写法 | L | C | B |
|---|---|---|---|
| `load()` 里 `setNote(undefined)` | red | red（3） | red |
| `load()` 里 `setNote()` | red | red（3） | red |
| `const quiet = () => setNote()`，`load()` 里 `quiet()` | **green** | red（3） | red |

第三行的 L 仍是绿的：`load` 体内写的是 `quiet()`，正则看不见间接调用——这条源码断言因此**从不唯一**：同一个变异 C 与 B 都会红，而 L 在换写法的情形下缺席。留着它的理由只剩"报错信息更精确"，不要再把它计入覆盖。

## 11 · P3-3 的另外两个所有者：`change()` 与 `revert`（行为断言，10 行）

计数守卫只能看见"数量变了"，看不见"位置挪了"。实测一次交换：把 `change()` 的清算删掉、在 catalogue effect 里加一句 `setNote(undefined)` → **计数仍是 2，两条源码断言全绿，整套 28/28**。而这次交换造成的是真实缺陷：编辑表单不再作废旧结论，旧的「已保存」会停在脏表单上方。

```js
  // P3-3c: the editor is the second owner. Editing a field must invalidate the outcome
  // message, or a stale "saved" sits over a dirty form. The count guard cannot see this:
  // a swap (drop it here, add it elsewhere) keeps the number at two.
  {
    const bags = renderWith({})
    const box = bags.checkboxes[0]
    stateWrites.length = 0
    box?.props?.onChange?.()
    const cleared = [...stateWrites].some(entry => entry === undefined)
    console.log(`${cleared ? 'PASS' : 'FAIL'}  P3-3c editing a field clears the outcome message`)
    if (!cleared) {
      console.log('      failed: the edit wrote no clearing, so the old outcome survives a dirty form')
      process.exitCode = 1
    }
    const revert = bags.buttons.find(node => String(node.props?.children ?? '').includes('revert'))
    stateWrites.length = 0
    revert?.props?.onClick?.()
    const reverted = [...stateWrites].some(entry => entry === undefined)
    console.log(`${reverted ? 'PASS' : 'FAIL'}  P3-3c reverting clears the outcome message`)
    if (!reverted) process.exitCode = 1
  }
```

实测：

| 变体 | 计数守卫（放宽后） | §10 行为 | §11 行为 |
|---|---|---|---|
| 当前代码 | PASS（2） | PASS | PASS / PASS |
| 交换（`change` 删、effect 加） | **PASS（2）** | PASS | **FAIL** |
| 只删 `change` 的清算 | FAIL（1） | PASS | **FAIL**（且给了行为理由） |

四个所有者齐了之后，计数守卫的正确职责只剩一条：**"三个所有者之外不存在第四个清算点"**——这是任何行为断言都说不出的。注释与文案应改成这个说法，别再让它冒充"`load()` 不清算"的证据。
