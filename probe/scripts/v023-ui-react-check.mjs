#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import vm from 'node:vm'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const PACKAGE_VERSION = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
globalThis.window = dom.window
globalThis.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Node = dom.window.Node
globalThis.Event = dom.window.Event
globalThis.KeyboardEvent = dom.window.KeyboardEvent
globalThis.InputEvent = dom.window.InputEvent
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const act = React.act

let record
dom.window.__ModuleLoader__ = { load(value) { record = value } }
const source = readFileSync(join(repoRoot, 'client.js'), 'utf8')
// The production settings.section slot now registers V023Section directly.
vm.runInThisContext(source, { filename: 'client.js' })

const NS = 'llm-codex-cli'
const realStorage = dom.window.localStorage
const setStorageMode = throwIt => {
  if (throwIt) Object.defineProperty(dom.window, 'localStorage', { configurable: true, get() { throw new Error('storage denied') } })
  else Object.defineProperty(dom.window, 'localStorage', { configurable: true, writable: true, value: realStorage })
}
const setLocks = locks => { Object.defineProperty(dom.window.navigator, 'locks', { configurable: true, writable: true, value: locks }) }
const markerKeys = () => { const keys = []; for (let i = 0; i < realStorage.length; i += 1) { const key = realStorage.key(i); if (key.startsWith('dsh-codexcli-refresh:') || key.startsWith('dsh-codexcli.pending.')) keys.push(key) } return keys }

const DEFAULT_ROUTES = {
  'codex-cli-work': { displayName: 'Work', mode: 'chat' },
  'codex-cli-agent': { displayName: 'Agent', mode: 'agent' },
}

class FakeSettings {
  constructor(options = {}) {
    this.revision = options.revision ?? 1
    this.writable = options.writable ?? true
    const models = options.models ?? ['a', 'b']
    this.value = {
      routes: structuredClone(options.routes ?? DEFAULT_ROUTES),
      models: [...models],
      injectThirdPartyProfile: options.profile ?? false,
      codexBin: options.cli ?? '/old',
      refreshToken: 0,
    }
    this.user = options.user ?? (models.length > 0 ? { models: [...models] } : {})
    this.ops = []
    this.describes = 0
    this.hook = null
  }
  entry() {
    return { autoGenerate: false, ns: NS, schema: {}, value: structuredClone(this.value), user: structuredClone(this.user), applies: 'live', secrets: [], revision: this.revision }
  }
  view() { return { writable: this.writable, hasDocument: true, namespaces: [{ ns: 'other', revision: 1, value: {}, user: {} }, this.entry()] } }
  async describe() {
    this.describes += 1
    if (this.hook?.describe) return this.hook.describe(this)
    return { ok: true, value: this.view() }
  }
  apply(ops) {
    for (const op of ops) {
      const key = op.path[0]
      if (op.op === 'set') this.value[key] = structuredClone(op.value)
      else delete this.value[key]
      if (key === 'models') {
        if (op.op === 'set') this.user = { ...this.user, models: structuredClone(op.value) }
        else delete this.user.models
      }
    }
  }
  doMutate(ns, ops, expected) {
    if (ns !== NS) return { ok: false, error: { code: 'settings/missing-namespace' } }
    if (expected !== this.revision) return { ok: false, error: { code: 'settings/conflict' } }
    this.apply(ops)
    this.revision += 1
    return { ok: true, value: this.entry() }
  }
  async mutate(ns, ops, expected) {
    this.ops.push({ ns, ops: structuredClone(ops), expected })
    if (this.hook?.mutate) return this.hook.mutate(this, ns, ops, expected)
    return this.doMutate(ns, ops, expected)
  }
  external(patch) {
    Object.assign(this.value, patch)
    if (Object.hasOwn(patch, 'models')) this.user = { ...this.user, models: structuredClone(patch.models) }
    this.revision += 1
  }
  lastOps() { return this.ops.at(-1)?.ops }
  opKeys() { return this.ops.map(row => row.ops.map(op => op.path[0])) }
}

class FakeModels {
  constructor(options = {}) {
    this.groups = options.groups ?? [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }]
    this.failures = options.failures ?? []
    this.calls = 0
    this.hook = null
  }
  async catalog() {
    this.calls += 1
    if (this.hook) return this.hook(this)
    return { ok: true, value: { groups: structuredClone(this.groups), failures: structuredClone(this.failures) } }
  }
}

function createFakeLocks() {
  const tails = new Map()
  const held = []
  return {
    held,
    request(name, options, callback) {
      const previous = tails.get(name) ?? Promise.resolve()
      let release
      const mine = new Promise(resolve => { release = resolve })
      const tail = previous.then(() => mine)
      tails.set(name, tail)
      return previous.then(async () => {
        if (options?.signal?.aborted) {
          release()
          if (tails.get(name) === tail) tails.delete(name)
          return
        }
        held.push(name)
        try { return await callback({ name, mode: 'exclusive' }) }
        finally {
          const index = held.lastIndexOf(name)
          if (index >= 0) held.splice(index, 1)
          release()
          if (tails.get(name) === tail) tails.delete(name)
        }
      })
    },
    async hold(name) {
      let open
      const gate = new Promise(resolve => { open = resolve })
      const running = this.request(name, { mode: 'exclusive' }, () => gate)
      for (let i = 0; i < 50 && !held.includes(name); i += 1) await new Promise(resolve => setTimeout(resolve, 0))
      return async () => { open(); await running }
    },
  }
}

const listeners = new Map()
const disposeListeners = () => { listeners.clear() }
async function mount(options = {}) {
  setStorageMode(options.storageThrow === true)
  if (options.storageProxy) Object.defineProperty(dom.window, 'localStorage', { configurable: true, writable: true, value: options.storageProxy })
  if (options.preserveStorage !== true) realStorage.clear()
  if (options.seedStorage) for (const [key, value] of Object.entries(options.seedStorage)) realStorage.setItem(key, value)
  setLocks(options.locks)
  const settings = options.settings ?? new FakeSettings()
  const models = options.models ?? new FakeModels()
  const local = new Map()
  const add = (name, fn) => {
    if (!local.has(name)) local.set(name, new Set())
    local.get(name).add(fn)
    return () => { local.get(name)?.delete(fn) }
  }
  let localeData
  let registration
  const remote = { $on(name, fn) { return add(name, fn) }, $mount: async () => () => {} }
  if (options.settingsFaceThrows) Object.defineProperty(remote, 'settings', { get() { throw new Error('settings face unavailable') } })
  else remote.settings = settings
  if (options.modelsFaceThrows) Object.defineProperty(remote, 'models', { get() { throw new Error('models face unavailable') } })
  else remote.models = models
  const ctx = {
    effect(fn) { fn() },
    on(name, fn) { return add(name, fn) },
    locale: { register(ns, data) { localeData = data }, bind() { return key => localeData?.[options.lang ?? 'zh']?.[key] ?? key } },
    slots: {
      inject(name, callback) { return callback() },
      register(meta, component) { if (meta.name === 'settings.section') registration = { meta, component }; return () => {} },
    },
    remote,
  }
  const reactImpl = options.react ?? React
  const plugin = record.factory(id => { if (id === 'react') return reactImpl; throw new Error('require ' + id) })
  plugin.apply(ctx)
  const props = registration.meta.inject()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const tree = React.createElement(registration.component, props)
  await act(async () => {
    root.render(options.strict ? React.createElement(React.StrictMode, null, tree) : tree)
    await new Promise(resolve => setTimeout(resolve, options.settle ?? 30))
  })
  const tick = async (ms = 15) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) }) }
  const api = {
    container, root, props, settings, models, ctx,
    text: () => container.textContent,
    html: () => container.innerHTML,
    emit: (name, ...args) => { for (const fn of [...(local.get(name) ?? [])]) fn(...args) },
    click: async node => {
      await act(async () => {
        node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    },
    tick,
    type: async (node, value) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(node, value)
        node.dispatchEvent(new window.InputEvent('input', { bubbles: true }))
        await new Promise(resolve => setTimeout(resolve, 15))
      })
    },
    key: async (node, key, extra = {}) => {
      await act(async () => {
        node.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }))
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    },
    blur: async node => {
      await act(async () => { node.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 20)) })
    },
    unmount: async () => { await act(async () => { root.unmount(); await new Promise(resolve => setTimeout(resolve, 15)) }) },
    buttonsByText: text => [...container.querySelectorAll('button')].filter(node => node.textContent === text),
    byLabel: label => container.querySelector(`[aria-label="${label}"]`),
    query: selector => container.querySelector(selector),
    all: selector => [...container.querySelectorAll(selector)],
    cleanup: async () => { try { await api.unmount() } catch {} container.remove(); setStorageMode(false); setLocks(undefined); disposeListeners() },
  }
  return api
}

let failed = 0
const check = (ok, name, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  ' + JSON.stringify(detail)}`); if (!ok) failed += 1 }
const test = async (name, fn) => { try { await fn() } catch (error) { check(false, `${name} threw`, String(error?.stack ?? error)) } }

await test('base', async () => {
  const m = await mount()
  try {
    check(m.html().includes('v023-flat-ledger') && m.text().includes('codex-cli-work') && m.text().includes('codex-cli-agent'), 'real React mounts A production surface with configured routes')
    check(m.byLabel('启用模型 a') !== null && m.byLabel('启用模型 b') !== null && !m.text().includes('保存'), 'catalog loads and no old save draft UI appears')
    check(m.query('.dsh-cx023-version')?.textContent === `当前插件版本 v${PACKAGE_VERSION}` && m.query('.dsh-cx023-header h1')?.textContent === 'Codex CLI', 'ready state shows the exact shared version span', m.query('.dsh-cx023-version')?.textContent)
    const profile = m.byLabel('第三方 Profile 提示词注入')
    await m.click(profile)
    check(m.settings.ops.length === 1 && m.settings.lastOps()[0].path[0] === 'injectThirdPartyProfile' && m.settings.lastOps()[0].value === true, 'Profile click immediately dispatches explicit boolean write', m.settings.ops)
    const input = m.byLabel('codex 可执行文件')
    check(input !== null && input.value === '/old', 'CLI controlled input renders confirmed path')
    await m.type(input, '/typed')
    check(input.value === '/typed' && m.settings.ops.length === 1, 'typing updates draft without a Host write', m.settings.ops)
    await m.key(input, 'Enter')
    check(m.settings.ops.length === 2 && m.settings.lastOps()[0].value === '/typed' && m.byLabel('codex 可执行文件') === input, 'CLI Enter commits trimmed path once and keeps the controlled input node stable')
    await m.blur(input)
    check(m.settings.ops.length === 2, 'blur after Enter does not duplicate the CLI write')
    check(m.text().includes('路由配置') && m.text().includes('配置中'), 'new surface uses zh locale keys rather than save-key language inference')
  } finally { await m.cleanup() }
})

await test('S6 accessibility descriptions', async () => {
  const first = await mount()
  let firstRefs
  try {
    const profile = first.byLabel('第三方 Profile 提示词注入')
    const cli = first.byLabel('codex 可执行文件')
    const scope = first.query('[role=radiogroup]')
    const profileRef = profile?.getAttribute('aria-describedby')
    const cliRef = cli?.getAttribute('aria-describedby')
    const scopeRef = scope?.getAttribute('aria-describedby')
    firstRefs = { profileRef, cliRef, scopeRef }
    const byId = id => id ? first.container.querySelector(`[id="${id}"]`) : null
    check(profileRef !== null && profileRef !== cliRef && profileRef !== scopeRef && cliRef !== scopeRef && new Set([profileRef, cliRef, scopeRef]).size === 3, 'Profile, CLI and model-scope each reference a distinct help id', firstRefs)
    check(byId(profileRef)?.textContent.includes('第三方插件提示词') && byId(profileRef)?.textContent.includes('下一轮生效') && byId(profileRef)?.textContent.includes('重建当前 Codex 线程'), 'Profile switch is described by its full prompt-injection/next-turn/thread-rebuild help', byId(profileRef)?.textContent)
    check(byId(cliRef)?.textContent.includes('which codex'), 'CLI input is described by its path help')
    check((byId(scopeRef)?.textContent.includes('只使用所选模型') || byId(scopeRef)?.textContent.includes('包含以后新增的模型')) && (byId(scopeRef)?.textContent ?? '').length > 8, 'model scope radiogroup is described by the current All/Custom help')
  } finally { await first.cleanup() }
  const second = await mount()
  try {
    const secondProfileRef = second.byLabel('第三方 Profile 提示词注入')?.getAttribute('aria-describedby')
    check(secondProfileRef !== null && secondProfileRef !== firstRefs.profileRef && second.container.querySelector(`[id="${secondProfileRef}"]`) !== null, 'help ids are unique per mounted section instance', { first: firstRefs.profileRef, second: secondProfileRef })
  } finally { await second.cleanup() }
})

await test('U01 events', async () => {
  const m = await mount()
  try {
    const settings = m.settings
    const before = settings.ops.length
    const describesBefore = settings.describes
    await act(async () => { m.emit('settings/document-updated', 'other-namespace', 99); await new Promise(resolve => setTimeout(resolve, 10)) })
    check(settings.describes === describesBefore, 'settings event for another namespace is ignored')
    settings.external({ injectThirdPartyProfile: true })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(settings.ops.length === before && m.byLabel('第三方 Profile 提示词注入').getAttribute('aria-checked') === 'true', 'document update pulls via describe and acceptExternal without a write or loading reset')

    const pending = []
    settings.hook = { describe: s => { const view = s.view(); return new Promise(resolve => pending.push(() => resolve({ ok: true, value: view }))) } }
    settings.external({ injectThirdPartyProfile: true })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 5)) })
    settings.external({ codexBin: '/second' })
    m.emit('settings/document-updated', NS, settings.revision)
    settings.external({ codexBin: '/third' })
    m.emit('settings/document-updated', NS, settings.revision)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
    check(pending.length === 1, 'consecutive update events coalesce behind one in-flight describe', { pending: pending.length })
    await act(async () => { pending.shift()(); await new Promise(resolve => setTimeout(resolve, 15)) })
    check(pending.length === 1, 'an update arriving during describe schedules exactly one follow-up read', { pending: pending.length })
    await act(async () => { pending.shift()(); await new Promise(resolve => setTimeout(resolve, 20)) })
    check(m.byLabel('codex 可执行文件').value === '/third' && pending.length === 0, 'follow-up read commits the latest update, not the intermediate one', { value: m.byLabel('codex 可执行文件').value })
    settings.hook = null
  } finally { await m.cleanup() }
})

await test('U01 reconnect generation', async () => {
  const models = new FakeModels()
  const m = await mount({ models })
  try {
    const settings = m.settings
    const pending = []
    settings.hook = { describe: s => { const view = s.view(); return new Promise(resolve => pending.push(() => resolve({ ok: true, value: view }))) } }
    settings.external({ injectThirdPartyProfile: true })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 5)) })
    check(pending.length === 1, 'pre-reset describe is in flight')
    settings.hook = null
    settings.external({ injectThirdPartyProfile: false, codexBin: '/after-reset' })
    models.groups = [{ id: 'codex-cli-work', models: [{ id: 'c' }] }]
    await act(async () => { m.emit('connection/reset'); await new Promise(resolve => setTimeout(resolve, 5)) })
    await act(async () => { pending.shift()(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(m.byLabel('第三方 Profile 提示词注入').getAttribute('aria-checked') === 'false', 'stale pre-reset describe response cannot overwrite post-reset state')
    check(m.byLabel('codex 可执行文件').value === '/after-reset', 'post-reset describe is applied')
    check(models.calls >= 2 && m.byLabel('启用模型 c') !== null, 'reconnect re-reads the catalog and shows its models', { calls: models.calls })
  } finally { await m.cleanup() }
})

await test('U02 late initial catalog', async () => {
  const models = new FakeModels()
  let initialResolve
  let calls = 0
  models.hook = () => {
    calls += 1
    if (calls === 1) return new Promise(resolve => { initialResolve = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }, { id: 'old-only' }] }], failures: [] } }) })
    return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }], failures: [] } }
  }
  const locks = createFakeLocks()
  const m = await mount({ models, locks })
  try {
    check(typeof initialResolve === 'function', 'initial catalog read is pending')
    await m.click(m.buttonsByText('获取可用模型')[0])
    await m.tick(30)
    check(m.settings.value.models.join() === 'a,b' && m.byLabel('启用模型 c') !== null, 'refresh reads and commits the full catalog while restoring the selection')
    await act(async () => { initialResolve(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(m.byLabel('启用模型 c') !== null && m.byLabel('启用模型 old-only') === null, 'late initial catalog result cannot overwrite the newer refresh catalog')
    await m.click(m.buttonsByText('全部')[0]); await m.tick()
    await m.click(m.buttonsByText('自选')[0]); await m.tick()
    check(JSON.stringify(m.settings.lastOps()[0]?.value) === '["a","b","c"]', 'custom scope is built from the committed refresh catalog, not the late initial one', m.settings.lastOps()[0])
  } finally { await m.cleanup() }
})

await test('U02 custom public route', async () => {
  const settings = new FakeSettings({ routes: { 'my-route': { displayName: 'Mine', mode: 'chat' } }, models: ['x'] })
  const models = new FakeModels({ groups: [{ id: 'my-route', models: [{ id: 'x' }, { id: 'y' }] }] })
  const locks = createFakeLocks()
  const m = await mount({ settings, models, locks })
  try {
    const button = m.buttonsByText('获取可用模型')[0]
    check(button?.disabled === false, 'custom public route enables refresh')
    await m.click(button)
    await m.tick(30)
    check(settings.value.models.join() === 'x' && models.calls >= 2, 'custom public route catalog is read and selection restored', { calls: models.calls, models: settings.value.models })
    check(m.text().includes('模型目录已读取') && m.text().includes('已恢复原模型选择'), 'refresh shows both catalogue and selection outcomes')
  } finally { await m.cleanup() }
})

await test('U02 Work failures', async () => {
  const settings = new FakeSettings({ models: ['a', 'b'] })
  const models = new FakeModels({ failures: [{ id: 'codex-cli-work' }] })
  const locks = createFakeLocks()
  const m = await mount({ settings, models, locks })
  try {
    check(m.text().includes('读不到模型目录'), 'initial catalog failure is surfaced')
    await m.click(m.buttonsByText('获取可用模型')[0])
    await m.tick(30)
    check(settings.value.models.join() === 'a,b', 'failed catalog still restores the selection')
    check(m.text().includes('模型目录读取失败') && m.text().includes('已恢复原模型选择'), 'failed catalogue and restored selection are reported independently')
  } finally { await m.cleanup() }
})

await test('U02 agent-only and zero routes', async () => {
  const cases = [
    ['agent-only', { 'codex-cli-agent': { displayName: 'Agent', mode: 'agent' } }],
    ['zero routes', {}],
    ['agent id with chat mode plus agent-mode custom route', { 'codex-cli-agent': { displayName: 'Agent', mode: 'chat' }, x: { displayName: 'X', mode: 'agent' } }],
  ]
  for (const [name, routes] of cases) {
    const settings = new FakeSettings({ routes, models: ['a'] })
    const models = new FakeModels()
    const locks = createFakeLocks()
    const m = await mount({ settings, models, locks })
    try {
      check(models.calls === 0, `${name}: no catalog request is made`)
      const button = m.buttonsByText('获取可用模型')[0]
      check(button?.disabled === true, `${name}: refresh is disabled`)
      const toggle = m.byLabel('启用模型 a')
      check(toggle?.disabled === true, `${name}: model switch is disabled`)
      if (toggle) await m.click(toggle)
      if (button) await m.click(button)
      await m.tick(15)
      check(settings.ops.length === 0, `${name}: controls produce zero Host writes`)
    } finally { await m.cleanup() }
  }
})

await test('U03 waiting lock window', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['a', 'b'] })
  let releaseCli
  settings.hook = { mutate: (s, ns, ops, expected) => { if (ops.some(op => op.path[0] === 'codexBin')) return new Promise(resolve => { releaseCli = () => resolve(s.doMutate(ns, ops, expected)) }); return s.doMutate(ns, ops, expected) } }
  const models = new FakeModels()
  let catalogResolve
  let calls = 0
  models.hook = () => {
    calls += 1
    if (calls === 1) return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }], failures: [] } }
    return new Promise(resolve => { catalogResolve = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }], failures: [] } }) })
  }
  const m = await mount({ settings, models, locks })
  await m.tick(30)
  const releaseOther = await locks.hold(`dsh-codexcli-refresh:${NS}`)
  try {
    await m.click(m.buttonsByText('获取可用模型')[0])
    await m.tick(15)
    const fetching = m.buttonsByText('读取中…')[0]
    check(fetching?.disabled === true, 'waiting for the refresh lock shows a disabled in-progress button')
    check(settings.ops.length === 0, 'no lift happens while another tab holds the lock')
    const toggle = m.byLabel('启用模型 a')
    check(toggle.disabled === true, 'model switch is disabled while waiting for the lock')
    await m.click(toggle)
    check(settings.ops.length === 0, 'model click while waiting is a no-op')
    const profile = m.byLabel('第三方 Profile 提示词注入')
    check(profile.disabled === false, 'profile switch stays enabled during refresh wait')
    await m.click(profile)
    await m.tick(10)
    check(settings.ops.length === 1 && settings.lastOps()[0].path[0] === 'injectThirdPartyProfile', 'profile write proceeds while refresh waits')
    const input = m.byLabel('codex 可执行文件')
    await m.type(input, '/deferred')
    await m.key(input, 'Enter')
    await m.tick(10)
    check(settings.ops.length === 1, 'CLI write is deferred while refresh is waiting')
    await act(async () => { await releaseOther(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(settings.value.models.length === 0 && settings.value.refreshToken > 0, 'refresh lifts once the lock is acquired')
    check(m.text().includes('自选 2 个') && m.byLabel('启用模型 a').getAttribute('aria-checked') === 'true', 'temporary lifted [] does not visually clear the previous selection', { text: m.text().slice(0, 200) })
    await act(async () => { catalogResolve(); await new Promise(resolve => setTimeout(resolve, 30)) })
    await m.tick(20)
    check(settings.value.models.join() === 'a,b', 'refresh restores the original selection')
    check(settings.value.injectThirdPartyProfile === true, 'profile write is retained across refresh')
    check(typeof releaseCli === 'function', 'deferred CLI write has started after restore')
    check(m.text().includes('模型目录已读取') && m.text().includes('已恢复原模型选择'), 'refresh outcome is shown after completion', { status: m.query('[data-dsh-cx-status]')?.textContent })
    await act(async () => { releaseCli(); await new Promise(resolve => setTimeout(resolve, 35)) })
    check(settings.value.codexBin === '/deferred', 'deferred CLI write completes after the refresh outcome is reported')
  } finally { await releaseOther(); await m.cleanup() }
})

await test('U04 StrictMode and pending catalog unmount', async () => {
  const strict = await mount({ strict: true, locks: createFakeLocks() })
  try {
    await strict.tick(30)
    check(strict.html().includes('v023-flat-ledger') && strict.byLabel('启用模型 a') !== null && strict.settings.ops.length === 0, 'StrictMode effect replay settles on a working read-only surface')
    await strict.click(strict.byLabel('第三方 Profile 提示词注入'))
    check(strict.settings.ops.length === 1 && strict.settings.value.injectThirdPartyProfile === true, 'StrictMode replay leaves one working controller for immediate Profile writes')
    await strict.click(strict.buttonsByText('获取可用模型')[0])
    await strict.tick(35)
    check(strict.settings.value.models.join() === 'a,b' && strict.text().includes('已恢复原模型选择'), 'StrictMode replay leaves a working lock-protected refresh coordinator', { models: strict.settings.value.models, text: strict.text().slice(-200) })
  } finally { await strict.cleanup() }

  let resolveCatalog
  let calls = 0
  const models = new FakeModels()
  models.hook = () => {
    calls += 1
    if (calls === 1) return new Promise(resolve => { resolveCatalog = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }] }], failures: [] } }) })
    return { ok: true, value: { groups: [], failures: [] } }
  }
  const pending = await mount({ models })
  await pending.unmount()
  await act(async () => { resolveCatalog(); await new Promise(resolve => setTimeout(resolve, 25)) })
  check(pending.settings.ops.length === 0, 'catalog resolving after unmount performs no write and does not throw')
  await pending.cleanup()
})

await test('U04 unmount during refresh', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['a', 'b'] })
  const models = new FakeModels()
  let catalogResolve
  let calls = 0
  models.hook = () => {
    calls += 1
    if (calls === 1) return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }], failures: [] } }
    return new Promise(resolve => { catalogResolve = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }], failures: [] } }) })
  }
  const m = await mount({ settings, models, locks })
  await m.click(m.buttonsByText('获取可用模型')[0])
  await m.tick(25)
  check(settings.value.models.length === 0 && settings.value.refreshToken > 0 && typeof catalogResolve === 'function', 'refresh has lifted and is reading the catalog')
  check(locks.held.length === 1, 'refresh holds the web lock while catalog is pending')
  await m.unmount()
  check(locks.held.length === 1, 'dispose during an active refresh does not release its lock early')
  await act(async () => { catalogResolve(); await new Promise(resolve => setTimeout(resolve, 35)) })
  await m.tick(35)
  check(settings.value.models.join() === 'a,b', 'in-flight refresh completes restore after unmount')
  check(markerKeys().length === 0, 'restore clears the persistent marker')
  check(locks.held.length === 0, 'lock is released only after restore completes')
  await m.cleanup()
})

await test('U04 unmount while waiting for lock', async () => {
  const locks = createFakeLocks()
  const m = await mount({ locks })
  await m.tick(30)
  const releaseOther = await locks.hold(`dsh-codexcli-refresh:${NS}`)
  try {
    await m.click(m.buttonsByText('获取可用模型')[0])
    await m.tick(10)
    await m.unmount()
    await act(async () => { await releaseOther(); await new Promise(resolve => setTimeout(resolve, 35)) })
    check(m.settings.ops.length === 0, 'unmount while waiting for the lock aborts with zero writes')
    check(markerKeys().length === 0, 'no marker is written when aborted before the lock')
  } finally { await releaseOther(); await m.cleanup() }
})

await test('U05 bridge errors', async () => {
  let dropped = false
  const settings = new FakeSettings()
  settings.hook = {
    mutate(s, ns, ops, expected) {
      if (!dropped) { dropped = true; const reply = s.doMutate(ns, ops, expected); if (reply.ok) throw new Error('ack lost') }
      return s.doMutate(ns, ops, expected)
    },
  }
  const m = await mount({ settings })
  try {
    await m.click(m.byLabel('第三方 Profile 提示词注入'))
    await m.tick(40)
    check(settings.ops.length === 1 && settings.value.injectThirdPartyProfile === true, 'dropped ACK is reconciled by describe without a second write')
    check(m.byLabel('第三方 Profile 提示词注入').getAttribute('aria-checked') === 'true' && (m.query('[role=alert]')?.textContent ?? '') === '', 'UI reflects the applied write and shows no error after reconciliation')
  } finally { await m.cleanup() }

  let rejectOnce = true
  const rejected = new FakeSettings()
  rejected.hook = { mutate: (s, ns, ops, expected) => { if (rejectOnce) { rejectOnce = false; return { ok: false, error: { code: 'settings/rejected', message: 'busy' } } } return s.doMutate(ns, ops, expected) } }
  const r = await mount({ settings: rejected })
  try {
    await r.click(r.byLabel('第三方 Profile 提示词注入'))
    await r.tick(25)
    const alert = r.query('[role=alert]')
    check(rejected.value.injectThirdPartyProfile === false && alert?.textContent.includes('写入被拒绝'), 'rejected write keeps the confirmed value and shows a localized error', alert?.textContent)
    const retry = r.buttonsByText('重试')[0]
    check(Boolean(retry), 'rejected field offers retry')
    if (retry) await r.click(retry)
    await r.tick(30)
    check(rejected.ops.length === 2 && rejected.value.injectThirdPartyProfile === true && (r.query('[role=alert]')?.textContent ?? '') === '', 'retry performs the write once and clears the error')
  } finally { await r.cleanup() }

  const uncertain = new FakeSettings()
  uncertain.hook = { mutate: async () => { throw new Error('network down') } }
  const u = await mount({ settings: uncertain })
  try {
    await u.click(u.byLabel('第三方 Profile 提示词注入'))
    await u.tick(35)
    check(u.query('[role=alert]')?.textContent.includes('无法确认写入结果'), 'transport uncertainty is reported with a localized message')
  } finally { await u.cleanup() }

  const malformed = new FakeSettings()
  malformed.hook = { describe: () => ({ ok: true, value: { writable: true, namespaces: [{ ns: NS, revision: 1, value: null }] } }) }
  const bad = await mount({ settings: malformed })
  try {
    check(bad.query('[role=alert]')?.textContent.includes('读取设置失败'), 'malformed namespace value fails closed with a localized alert')
  } finally { await bad.cleanup() }
})

await test('U06 interactions', async () => {
  const settings = new FakeSettings({ models: ['a', 'b'] })
  const m = await mount({ settings })
  try {
    await m.click(m.buttonsByText('自选')[0])
    await m.tick()
    check(settings.ops.length === 0, 'clicking Custom while already custom writes nothing')
    await m.click(m.buttonsByText('全部')[0])
    await m.tick()
    check(settings.ops.length === 1 && JSON.stringify(settings.lastOps()[0].value) === '[]', 'All writes [] once')
    await m.click(m.buttonsByText('自选')[0])
    await m.tick()
    check(settings.ops.length === 2 && JSON.stringify(settings.lastOps()[0].value) === '["a","b"]', 'Custom from All selects the confirmed catalog')
    await m.click(m.buttonsByText('自选')[0])
    await m.tick()
    check(settings.ops.length === 2, 'second Custom click remains a no-op')
  } finally { await m.cleanup() }

  const readonly = new FakeSettings({ writable: false, models: ['a', 'b'] })
  const ro = await mount({ settings: readonly, locks: createFakeLocks() })
  try {
    check(ro.text().includes('当前设置不可写'), 'read-only banner is shown')
    check(ro.query('.dsh-cx023-version')?.textContent === `当前插件版本 v${PACKAGE_VERSION}`, 'read-only state keeps the exact shared version span', ro.query('.dsh-cx023-version')?.textContent)
    const controls = [ro.byLabel('第三方 Profile 提示词注入'), ro.byLabel('启用模型 a'), ro.byLabel('codex 可执行文件'), ro.buttonsByText('获取可用模型')[0], ro.buttonsByText('全部')[0], ro.buttonsByText('自选')[0]]
    check(controls.every(node => node?.disabled === true), 'read-only disables profile, models, CLI and refresh controls', controls.map(node => node?.disabled))
    await ro.click(controls[0]); await ro.click(controls[1]); await ro.click(controls[3]); await ro.click(controls[4]); await ro.click(controls[5])
    check(readonly.ops.length === 0, 'read-only clicks produce zero writes')
  } finally { await ro.cleanup() }

  const history = new FakeSettings({ models: ['a', 'legacy'] })
  const h = await mount({ settings: history })
  try {
    check(h.byLabel('启用模型 legacy')?.getAttribute('aria-checked') === 'true' && h.text().includes('上次见过'), 'unknown historical model stays visible and checked')
    await h.click(h.byLabel('启用模型 legacy'))
    await h.tick()
    check(JSON.stringify(history.lastOps()[0]?.value) === '["a"]', 'unknown historical model can be removed')
    const before = history.ops.length
    await h.click(h.byLabel('启用模型 a'))
    await h.tick()
    check(history.ops.length === before && h.query('[role=alert]')?.textContent.includes('至少保留一个已确认的模型'), 'last confirmed model cannot be disabled')
  } finally { await h.cleanup() }

  const mixed = new FakeSettings({ models: ['a', 'legacy'] })
  const x = await mount({ settings: mixed })
  try {
    const before = mixed.ops.length
    await x.click(x.byLabel('启用模型 a'))
    await x.tick()
    check(mixed.ops.length === before && x.query('[role=alert]')?.textContent.includes('至少保留一个已确认的模型'), 'removing the only confirmed model is blocked even when an unconfirmed one remains')
  } finally { await x.cleanup() }
})

await test('startup recovery', async () => {
  const settings = new FakeSettings({ models: [], user: { models: [] } })
  settings.value.models = []
  settings.value.refreshToken = 99
  settings.revision = 2
  const models = new FakeModels()
  const locks = createFakeLocks()
  const marker = JSON.stringify({ ns: NS, token: 99, previousModels: ['a'], started: 100 })
  const m = await mount({ settings, models, locks, seedStorage: { [`dsh-codexcli-refresh:${NS}:99`]: marker } })
  try {
    await m.tick(40)
    check(settings.ops.length === 1 && settings.value.models.join() === 'a', 'startup recovery restores an interrupted selection without clicking refresh', { ops: settings.opKeys(), models: settings.value.models })
    check(markerKeys().length === 0 && m.text().includes('上次刷新被中断'), 'startup recovery clears the marker and reports the recovery')
    check(m.byLabel('启用模型 a')?.getAttribute('aria-checked') === 'true', 'recovered selection is rendered as the active custom scope')
  } finally { await m.cleanup() }
})

await test('storage unavailable', async () => {
  const m = await mount({ storageThrow: true, locks: createFakeLocks() })
  try {
    check(m.html().includes('v023-flat-ledger') && m.byLabel('启用模型 a') !== null, 'unreadable browser storage does not stop the section from loading')
    const button = m.buttonsByText('获取可用模型')[0]
    check(button?.disabled === true, 'unreadable browser storage disables refresh')
    if (button) await m.click(button)
    await m.tick()
    check(m.settings.ops.length === 0, 'refresh without readable/writable storage performs zero writes')
  } finally { await m.cleanup() }
})

await test('S1-01 connection reset establishes a new document generation', async () => {
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'beta' }, { id: 'gamma' }] }] })
  const settings = new FakeSettings({ revision: 99, models: ['alpha'], cli: '/old-conn' })
  const m = await mount({ settings, models })
  try {
    check(m.byLabel('codex 可执行文件').value === '/old-conn', 'old connection document is shown first')
    settings.revision = 0
    settings.value.codexBin = '/new-conn'
    settings.value.models = ['beta']
    settings.user = { models: ['beta'] }
    settings.value.refreshToken = 0
    await act(async () => { m.emit('connection/reset'); await new Promise(resolve => setTimeout(resolve, 40)) })
    check(m.byLabel('codex 可执行文件').value === '/new-conn' && m.byLabel('启用模型 beta')?.getAttribute('aria-checked') === 'true', 'reset accepts a new document revision starting from 0', { cli: m.byLabel('codex 可执行文件')?.value })
    check(m.byLabel('启用模型 alpha') === null && settings.ops.length === 0, 'old scope and writes do not leak into the new document')
  } finally { await m.cleanup() }

  let resolveStart
  const pendingSettings = new FakeSettings({ cli: '/old-start' })
  let describes = 0
  pendingSettings.hook = { describe: s => { describes += 1; const view = s.view(); if (describes === 1) return new Promise(resolve => { resolveStart = () => resolve({ ok: true, value: view }) }); return { ok: true, value: s.view() } } }
  const p = await mount({ settings: pendingSettings, settle: 10 })
  try {
    check(p.text().includes('正在读取设置'), 'initial start describe is pending')
    check(p.query('.dsh-cx023-version')?.textContent === `当前插件版本 v${PACKAGE_VERSION}` && p.query('.dsh-cx023-root')?.getAttribute('data-dsh-codex-ui') === 'v023-flat-ledger' && p.query('[role=status]') !== null, 'loading state renders the shared header and exact version span inside the Flat Ledger root', p.query('.dsh-cx023-version')?.textContent)
    pendingSettings.value.codexBin = '/after-reset'
    pendingSettings.revision = 5
    await act(async () => { p.emit('connection/reset'); await new Promise(resolve => setTimeout(resolve, 40)) })
    check(p.byLabel('codex 可执行文件')?.value === '/after-reset', 'reset during pending initial start loads the new document')
    await act(async () => { resolveStart(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(p.byLabel('codex 可执行文件')?.value === '/after-reset', 'late initial start response from the old connection is discarded')
  } finally { await p.cleanup() }

  let failDescribe = true
  const failing = new FakeSettings()
  failing.hook = { describe: s => failDescribe ? { ok: false, error: { code: 'gateway/internal' } } : { ok: true, value: s.view() } }
  const f = await mount({ settings: failing })
  try {
    check(f.query('[role=alert]')?.textContent.includes('读取设置失败'), 'initial describe failure shows failed state')
    failDescribe = false
    await act(async () => { f.emit('connection/reset'); await new Promise(resolve => setTimeout(resolve, 40)) })
    check(f.byLabel('codex 可执行文件')?.value === '/old' && (f.query('[role=alert]')?.textContent ?? '') === '', 'reset recovers from a failed initial describe')
  } finally { await f.cleanup() }

  const ordinary = new FakeSettings()
  const o = await mount({ settings: ordinary })
  try {
    let pendingDescribe
    let calls = 0
    ordinary.describe = () => { calls += 1; const view = ordinary.view(); if (calls === 1) return new Promise(resolve => { pendingDescribe = () => resolve({ ok: true, value: view }) }); return Promise.resolve({ ok: true, value: ordinary.view() }) }
    await o.click(o.byLabel('第三方 Profile 提示词注入'))
    await o.tick(10)
    check(typeof pendingDescribe === 'function' && ordinary.ops.length === 0, 'ordinary Profile write is waiting in its pre-write describe')
    ordinary.value.injectThirdPartyProfile = false
    ordinary.value.codexBin = '/new-doc'
    ordinary.revision = 10
    await act(async () => { o.emit('connection/reset'); await new Promise(resolve => setTimeout(resolve, 35)) })
    await act(async () => { pendingDescribe(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(ordinary.ops.length === 0 && ordinary.value.injectThirdPartyProfile === false, 'old intent awaiting describe cannot write to the new connection document')
    check(o.byLabel('第三方 Profile 提示词注入').getAttribute('aria-checked') === 'false' && o.byLabel('codex 可执行文件').value === '/new-doc', 'new document state is shown after discarding the old intent')
  } finally { await o.cleanup() }

  const ackSettings = new FakeSettings({ profile: false, cli: '/old' })
  const oldEntry = ackSettings.entry()
  let resolveOldAck
  let mutateCalls = 0
  ackSettings.hook = { mutate: (s, ns, ops, expected) => { mutateCalls += 1; if (mutateCalls === 1) return new Promise(resolve => { resolveOldAck = () => resolve({ ok: true, value: oldEntry }) }); return s.doMutate(ns, ops, expected) } }
  const a = await mount({ settings: ackSettings })
  try {
    await a.click(a.byLabel('第三方 Profile 提示词注入'))
    await a.tick(10)
    check(typeof resolveOldAck === 'function', 'old Profile ACK is pending')
    ackSettings.value.injectThirdPartyProfile = false
    ackSettings.value.codexBin = '/other'
    ackSettings.revision = 50
    await act(async () => { a.emit('connection/reset'); await new Promise(resolve => setTimeout(resolve, 40)) })
    await act(async () => { resolveOldAck(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(a.byLabel('第三方 Profile 提示词注入').getAttribute('aria-checked') === 'false' && a.byLabel('codex 可执行文件').value === '/other', 'old Profile ACK arriving after reset cannot overwrite the new document UI')
    check(ackSettings.value.injectThirdPartyProfile === false && ackSettings.value.codexBin === '/other', 'new Host document remains unchanged by the old ACK')
  } finally { await a.cleanup() }
})

await test('S1-02 gateway failures and malformed ACKs reconcile', async () => {
  const applied = new FakeSettings()
  let once = true
  applied.hook = { mutate: (s, ns, ops, expected) => { if (once) { once = false; s.doMutate(ns, ops, expected); return { ok: false, error: { code: 'gateway/internal', message: 'carrier failed' } } } return s.doMutate(ns, ops, expected) } }
  const a = await mount({ settings: applied })
  try {
    await a.click(a.byLabel('第三方 Profile 提示词注入'))
    await a.tick(40)
    check(applied.ops.length === 1 && applied.value.injectThirdPartyProfile === true, 'gateway/internal after an applied write reconciles with one mutate')
    check(a.byLabel('第三方 Profile 提示词注入').getAttribute('aria-checked') === 'true' && (a.query('[role=alert]')?.textContent ?? '') === '', 'reconciled gateway failure shows the applied value without an error')
  } finally { await a.cleanup() }

  const notApplied = new FakeSettings()
  notApplied.hook = { mutate: async () => ({ ok: false, error: { code: 'gateway/internal', message: 'offline' } }) }
  const n = await mount({ settings: notApplied })
  try {
    await n.click(n.byLabel('第三方 Profile 提示词注入'))
    await n.tick(40)
    check(notApplied.ops.length === 1 && notApplied.value.injectThirdPartyProfile === false, 'gateway/internal without apply stays unapplied')
    check(n.query('[role=alert]')?.textContent.includes('无法确认写入结果'), 'unproven gateway failure is reported as uncertain, not as a raw code', n.query('[role=alert]')?.textContent)
  } finally { await n.cleanup() }

  const malformed = new FakeSettings()
  let badOnce = true
  malformed.hook = { mutate: (s, ns, ops, expected) => { if (badOnce) { badOnce = false; s.doMutate(ns, ops, expected); return { ok: true, value: { ns: NS, revision: s.revision, value: null } } } return s.doMutate(ns, ops, expected) } }
  const m = await mount({ settings: malformed })
  try {
    await m.click(m.byLabel('第三方 Profile 提示词注入'))
    await m.tick(40)
    check(malformed.ops.length === 1 && malformed.value.injectThirdPartyProfile === true, 'malformed success-shaped ACK reconciles via describe with one mutate')
    check(m.byLabel('第三方 Profile 提示词注入').getAttribute('aria-checked') === 'true' && (m.query('[role=alert]')?.textContent ?? '') === '', 'malformed ACK settles once describe confirms the applied value')
  } finally { await m.cleanup() }
})

await test('S1-03 lost lift ACK resumes restore', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  let loseLift = true
  settings.hook = { mutate: (s, ns, ops, expected) => { if (loseLift && ops.some(op => op.path[0] === 'refreshToken')) { loseLift = false; s.doMutate(ns, ops, expected); return { ok: false, error: { code: 'gateway/internal' } } } return s.doMutate(ns, ops, expected) } }
  const m = await mount({ settings, models, locks })
  try {
    await m.click(m.buttonsByText('获取可用模型')[0])
    await m.tick(50)
    check(settings.value.models.join() === 'alpha,beta', 'lift ACK lost after apply still restores the original selection')
    check(settings.ops.length === 2, 'lost ACK transaction performs lift plus restore, never a second lift', settings.opKeys())
    check(markerKeys().length === 0 && m.text().includes('模型目录已读取') && m.text().includes('已恢复原模型选择'), 'lost ACK transaction clears its marker and reports success')
    check(m.text().includes('自选 2 个') && m.byLabel('启用模型 alpha')?.getAttribute('aria-checked') === 'true', 'UI returns to the restored custom selection, not All')
  } finally { await m.cleanup() }
})

await test('S1-04 catalog invalidation and fresh route checks', async () => {
  const settings = new FakeSettings({ models: [], user: {} })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const m = await mount({ settings, models })
  try {
    check(m.byLabel('启用模型 alpha') !== null && m.byLabel('启用模型 beta') !== null, 'initial Work catalog is loaded')
    settings.value.routes = { 'custom-route': { displayName: 'Custom', mode: 'chat' } }
    settings.revision += 1
    let resolveDelta
    models.hook = () => new Promise(resolve => { resolveDelta = () => resolve({ ok: true, value: { groups: [{ id: 'custom-route', models: [{ id: 'delta-one' }, { id: 'delta-two' }] }], failures: [] } }) })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 15)) })
    check(models.calls >= 2 && typeof resolveDelta === 'function', 'route change triggers a fresh catalog read')
    await m.click(m.buttonsByText('自选')[0]); await m.tick()
    check(settings.ops.length === 0, 'Custom cannot write stale confirmed models before the new catalog resolves')
    await act(async () => { resolveDelta(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(m.byLabel('启用模型 delta-one') !== null && m.byLabel('启用模型 alpha') === null, 'new route catalog replaces the old known set')
    await m.click(m.buttonsByText('自选')[0]); await m.tick()
    check(JSON.stringify(settings.lastOps()[0]?.value) === '["delta-one","delta-two"]', 'Custom writes the new route catalog, not the old Work ids', settings.lastOps()[0])
  } finally { await m.cleanup() }

  // Real adapter.listModels filters by the persisted selection: the probe must too.
  const scope = new FakeSettings({ models: ['alpha'] })
  const scopeModels = new FakeModels()
  const allModels = ['alpha', 'beta', 'gamma']
  scopeModels.hook = () => {
    const enabled = Array.isArray(scope.value.models) ? scope.value.models : []
    const served = enabled.length > 0 ? allModels.filter(id => enabled.includes(id)) : allModels
    return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: served.map(id => ({ id })) }], failures: [] } }
  }
  let releaseAllWrite
  const baseMutate = scope.hook?.mutate
  scope.hook = { mutate: (st, ns, ops, expected) => {
    if (ops.some(op => op.path[0] === 'models' && Array.isArray(op.value) && op.value.length === 0) && releaseAllWrite === undefined) {
      return new Promise(resolve => { releaseAllWrite = () => resolve(st.doMutate(ns, ops, expected)) })
    }
    return st.doMutate(ns, ops, expected)
  } }
  const s = await mount({ settings: scope, models: scopeModels })
  try {
    check(scopeModels.calls === 1 && s.byLabel('启用模型 beta') === null, 'initial custom read is filtered by Host selection', { calls: scopeModels.calls })
    await s.click(s.buttonsByText('全部')[0]); await s.tick(15)
    check(scope.value.models.join() === 'alpha' && scopeModels.calls === 1, 'optimistic All does not trigger a catalog read before Host persists []', { calls: scopeModels.calls })
    await act(async () => { releaseAllWrite(); await new Promise(resolve => setTimeout(resolve, 40)) })
    check(scope.value.models.length === 0 && scopeModels.calls === 2 && s.byLabel('启用模型 gamma') !== null, 'after Host persists All, the unfiltered catalog is reloaded and reveals new models', { calls: scopeModels.calls })
    await s.click(s.buttonsByText('自选')[0]); await s.tick()
    check(JSON.stringify(scope.lastOps()[0]?.value) === '["alpha","beta","gamma"]', 'Custom after All uses the refreshed full catalog', scope.lastOps()[0])
  } finally { await s.cleanup() }

  // Two in-flight reads for different scopes: old completion can never win.
  for (const order of ['old-first', 'new-first']) {
    const sc = new FakeSettings({ models: ['alpha'] })
    const sm = new FakeModels()
    const pending = []
    sm.hook = () => new Promise(resolve => { pending.push(resolve) })
    const view = ids => ({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: ids.map(id => ({ id })) }], failures: [] } })
    const o = await mount({ settings: sc, models: sm })
    try {
      await o.tick(5)
      check(pending.length === 1, `${order}: initial filtered read is pending`)
      await o.click(o.buttonsByText('全部')[0]); await o.tick(25)
      check(sc.value.models.length === 0 && pending.length === 2, `${order}: confirmed All write issues a newer catalog read`)
      if (order === 'old-first') {
        await act(async () => { pending.shift()(view(['alpha'])); await new Promise(resolve => setTimeout(resolve, 15)) })
        check(o.byLabel('启用模型 gamma') === null, `${order}: stale old read cannot commit after newer request was issued`)
        await act(async () => { pending.shift()(view(['alpha', 'beta', 'gamma'])); await new Promise(resolve => setTimeout(resolve, 20)) })
      } else {
        await act(async () => { pending[1](view(['alpha', 'beta', 'gamma'])); await new Promise(resolve => setTimeout(resolve, 15)) })
        check(o.byLabel('启用模型 gamma') !== null, `${order}: newer read commits`)
        await act(async () => { pending[0](view(['alpha'])); await new Promise(resolve => setTimeout(resolve, 20)) })
      }
      check(o.byLabel('启用模型 gamma') !== null && o.byLabel('启用模型 alpha') !== null, `${order}: final catalog is the newer All result regardless of completion order`)
    } finally { await o.cleanup() }
  }

  const stale = new FakeSettings({ models: ['alpha', 'beta'] })
  const staleModels = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const locks = createFakeLocks()
  const r = await mount({ settings: stale, models: staleModels, locks })
  try {
    await r.tick(30)
    const catalogCallsBefore = staleModels.calls
    stale.value.routes = { 'codex-cli-agent': { displayName: 'Agent', mode: 'agent' } }
    stale.revision += 1
    await r.click(r.buttonsByText('获取可用模型')[0])
    await r.tick(45)
    check(stale.ops.length === 0 && staleModels.calls === catalogCallsBefore, 'refresh re-checks public routes from the fresh exclusive describe before any lift or catalog read', { ops: stale.ops.length, calls: staleModels.calls - catalogCallsBefore })
    check(r.byLabel('启用模型 alpha')?.disabled === true, 'UI adopts the fresh agent-only snapshot and disables model switches')
  } finally { await r.cleanup() }
})

await test('S1-05 lifecycle windows', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const m = await mount({ settings, models, locks })
  try {
    await m.tick(30)
    let resolveDescribe
    let calls = 0
    settings.describe = () => { calls += 1; const view = settings.view(); if (calls === 1) return new Promise(resolve => { resolveDescribe = () => resolve({ ok: true, value: view }) }); return Promise.resolve({ ok: true, value: settings.view() }) }
    await m.click(m.buttonsByText('获取可用模型')[0])
    await m.tick(15)
    check(typeof resolveDescribe === 'function' && settings.ops.length === 0, 'refresh holds the lock while its pre-lift describe is pending')
    await m.unmount()
    await act(async () => { resolveDescribe(); await new Promise(resolve => setTimeout(resolve, 40)) })
    check(settings.ops.length === 0 && markerKeys().length === 0 && locks.held.length === 0, 'unmount before lift commits performs no lift/catalog/restore and releases the lock', { ops: settings.ops.length })
  } finally { await m.cleanup() }

  const recoveryLocks = createFakeLocks()
  const releaseOther = await recoveryLocks.hold(`dsh-codexcli-refresh:${NS}`)
  const recovering = new FakeSettings({ models: [], user: { models: [] } })
  recovering.value.models = []
  recovering.value.refreshToken = 99
  recovering.revision = 2
  const marker = JSON.stringify({ ns: NS, token: 99, previousModels: ['alpha'], started: 100 })
  const r = await mount({ settings: recovering, locks: recoveryLocks, seedStorage: { [`dsh-codexcli-refresh:${NS}:99`]: marker } })
  try {
    await r.tick(20)
    const toggle = r.byLabel('启用模型 a')
    check(toggle?.disabled === true, 'startup recovery waiting for its lock blocks model switches')
    if (toggle) await r.click(toggle)
    check(recovering.ops.length === 0, 'model click during startup recovery wait is a no-op')
    await act(async () => { await releaseOther(); await new Promise(resolve => setTimeout(resolve, 50)) })
    check(recovering.value.models.join() === 'alpha' && recovering.ops.length === 1 && markerKeys().length === 0, 'startup recovery restores the original selection after acquiring the lock', { models: recovering.value.models, ops: recovering.opKeys() })
  } finally { await releaseOther(); await r.cleanup() }

  const draining = new FakeSettings()
  let resolveFirst
  let count = 0
  draining.hook = { mutate: (s, ns, ops, expected) => { count += 1; if (count === 1) return new Promise(resolve => { resolveFirst = () => resolve(s.doMutate(ns, ops, expected)) }); return s.doMutate(ns, ops, expected) } }
  const d = await mount({ settings: draining })
  try {
    await d.click(d.byLabel('第三方 Profile 提示词注入'))
    await d.tick(10)
    await d.click(d.byLabel('第三方 Profile 提示词注入'))
    await d.tick(10)
    check(typeof resolveFirst === 'function' && draining.ops.length === 1, 'first Profile write is in flight while the second is queued')
    await d.unmount()
    await act(async () => { resolveFirst(); await new Promise(resolve => setTimeout(resolve, 50)) })
    check(draining.ops.length === 2 && draining.value.injectThirdPartyProfile === false, 'normal unmount drains accepted ordinary writes so the last Profile toggle is not lost', { ops: draining.opKeys(), profile: draining.value.injectThirdPartyProfile })
  } finally { await d.cleanup() }
})

await test('S1 round2 event and catalog races', async () => {
  // A: update arrives while initial start describe is pending (no Web Locks).
  const settings = new FakeSettings({ cli: '/old' })
  let resolveStart
  let calls = 0
  settings.hook = { describe: s => { calls += 1; const view = s.view(); if (calls === 1) return new Promise(resolve => { resolveStart = () => resolve({ ok: true, value: view }) }); return { ok: true, value: s.view() } } }
  const m = await mount({ settings, settle: 10 })
  try {
    check(m.text().includes('正在读取设置'), 'initial start is pending')
    settings.external({ codexBin: '/new-started' })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 15)) })
    await act(async () => { resolveStart(); await new Promise(resolve => setTimeout(resolve, 40)) })
    check(m.byLabel('codex 可执行文件')?.value === '/new-started', 'update received during initial read is pulled again after start completes', { value: m.byLabel('codex 可执行文件')?.value })
  } finally { await m.cleanup() }

  // B: old session completion must not consume the new session's pending follow-up.
  const b = new FakeSettings({ cli: '/v1' })
  const bm = await mount({ settings: b })
  try {
    const pending = []
    b.hook = { describe: s => { const view = s.view(); return new Promise(resolve => { pending.push({ resolve: () => resolve({ ok: true, value: view }) }) }) } }
    await act(async () => { bm.emit('settings/document-updated', NS, b.revision); await new Promise(resolve => setTimeout(resolve, 10)) })
    check(pending.length === 1, 'old session pull is pending')
    b.hook = null
    b.external({ codexBin: '/new1' })
    await act(async () => { bm.emit('connection/reset'); await new Promise(resolve => setTimeout(resolve, 30)) })
    check(bm.byLabel('codex 可执行文件')?.value === '/new1', 'new session started with fresh document')
    b.hook = { describe: s => { const view = s.view(); return new Promise(resolve => { pending.push({ resolve: () => resolve({ ok: true, value: view }) }) }) } }
    b.external({ codexBin: '/new2' })
    await act(async () => { bm.emit('settings/document-updated', NS, b.revision); await new Promise(resolve => setTimeout(resolve, 10)) })
    b.external({ codexBin: '/new3' })
    await act(async () => { bm.emit('settings/document-updated', NS, b.revision); await new Promise(resolve => setTimeout(resolve, 10)) })
    check(pending.length === 2, 'new session pull is pending with a queued follow-up')
    await act(async () => { pending.shift().resolve(); await new Promise(resolve => setTimeout(resolve, 15)) })
    check(pending.length === 1, 'old session completion does not start or consume new session follow-up')
    await act(async () => { pending.shift().resolve(); await new Promise(resolve => setTimeout(resolve, 20)) })
    check(pending.length === 1, 'new session pending follow-up issues a fresh describe')
    await act(async () => { pending.shift().resolve(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(bm.byLabel('codex 可执行文件')?.value === '/new3', 'new session commits its latest update after the old completion', { value: bm.byLabel('codex 可执行文件')?.value })
  } finally { await bm.cleanup() }
})

await test('S1 round2 unresolved recovery keeps temporary [] locked', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  let liftApplied = false
  let failDescribes = 0
  settings.hook = {
    mutate: (s, ns, ops, expected) => {
      if (!liftApplied && ops.some(op => op.path[0] === 'refreshToken')) {
        liftApplied = true
        s.doMutate(ns, ops, expected)
        return { ok: false, error: { code: 'gateway/internal' } }
      }
      return s.doMutate(ns, ops, expected)
    },
    describe: s => {
      if (liftApplied && failDescribes < 2) { failDescribes += 1; return { ok: false, error: { code: 'gateway/internal' } } }
      return { ok: true, value: s.view() }
    },
  }
  const m = await mount({ settings, models, locks })
  try {
    await m.click(m.buttonsByText('获取可用模型')[0])
    await m.tick(50)
    check(settings.value.models.length === 0 && markerKeys().length === 1 && failDescribes === 2, 'unverifiable lift keeps the marker and the temporary [] Host state')
    check(m.text().includes('无法核对模型选择'), 'UI reports pending verification')
    const toggle = m.byLabel('启用模型 alpha')
    check(toggle?.getAttribute('aria-checked') === 'true' && toggle.disabled === true, 'held visual selection stays visible and model switches stay locked', { checked: toggle?.getAttribute('aria-checked'), disabled: toggle?.disabled })
    check(m.buttonsByText('全部')[0]?.disabled === true && m.buttonsByText('自选')[0]?.disabled === true, 'scope radios stay disabled while recovery is unresolved')
    await m.click(toggle); await m.tick()
    check(settings.value.models.length === 0 && settings.ops.length === 1, 'locked model click cannot turn temporary [] into a user selection')
    await m.click(m.buttonsByText('获取可用模型')[0])
    await m.tick(50)
    check(settings.value.models.join() === 'alpha,beta' && markerKeys().length === 0 && settings.ops.length === 2, 'retrying refresh recovers the marker and restores the selection', { models: settings.value.models, ops: settings.opKeys() })
    check(m.byLabel('启用模型 alpha')?.disabled === false && m.text().includes('已恢复原模型选择'), 'UI unlocks after verified restore')
  } finally { await m.cleanup() }
})

await test('S1 round2 reset during unmount drain', async () => {
  const settings = new FakeSettings()
  const m = await mount({ settings })
  let resolveDescribe
  let calls = 0
  settings.describe = () => { calls += 1; const view = settings.view(); if (calls === 1) return new Promise(resolve => { resolveDescribe = () => resolve({ ok: true, value: view }) }); return Promise.resolve({ ok: true, value: settings.view() }) }
  await m.click(m.byLabel('第三方 Profile 提示词注入'))
  await m.tick(10)
  check(typeof resolveDescribe === 'function' && settings.ops.length === 0, 'ordinary Profile intent is waiting in describe')
  await m.unmount()
  settings.value.injectThirdPartyProfile = false
  settings.value.codexBin = '/new-doc'
  await act(async () => { m.emit('connection/reset'); await new Promise(resolve => setTimeout(resolve, 15)) })
  await act(async () => { resolveDescribe(); await new Promise(resolve => setTimeout(resolve, 40)) })
  check(settings.ops.length === 0 && settings.value.injectThirdPartyProfile === false && settings.value.codexBin === '/new-doc', 'reset during unmount drain invalidates the old intent before it can write to the new document', { ops: settings.opKeys(), profile: settings.value.injectThirdPartyProfile })
  await m.cleanup()
})

await test('R3-01 startup recovery failure keeps temporary [] locked', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: [], user: { models: [] } })
  settings.value.models = []
  settings.value.refreshToken = 99
  settings.revision = 2
  let rejectRestore = true
  settings.hook = { mutate: (s, ns, ops, expected) => { if (rejectRestore && ops.some(op => op.path[0] === 'models')) return { ok: false, error: { code: 'settings/rejected' } }; return s.doMutate(ns, ops, expected) } }
  const marker = JSON.stringify({ ns: NS, token: 99, previousModels: ['alpha'], started: 100 })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }] })
  const m = await mount({ settings, models, locks, seedStorage: { [`dsh-codexcli-refresh:${NS}:99`]: marker } })
  try {
    await m.tick(50)
    check(settings.value.models.length === 0 && markerKeys().length === 1, 'failed startup restore keeps Host temporary [] and its marker')
    check(m.text().includes('恢复原模型选择失败'), 'startup recovery failure is reported')
    const toggle = m.byLabel('启用模型 alpha')
    check(toggle?.getAttribute('aria-checked') === 'true' && toggle.disabled === true, 'startup recovery failure keeps the original selection visible and model editing locked', { checked: toggle?.getAttribute('aria-checked'), disabled: toggle?.disabled })
    check(m.buttonsByText('全部')[0]?.disabled === true && m.buttonsByText('自选')[0]?.disabled === true, 'scope radios are locked while startup recovery is unresolved')
    const opsBefore = settings.ops.length
    await m.click(toggle); await m.tick()
    check(settings.ops.length === opsBefore && settings.value.models.length === 0, 'clicking a locked model cannot write over the temporary []')
    rejectRestore = false
    await m.click(m.buttonsByText('获取可用模型')[0]); await m.tick(50)
    check(settings.value.models.join() === 'alpha' && markerKeys().length === 0, 'retrying after permissions return recovers the original selection')
    check(m.byLabel('启用模型 alpha')?.disabled === false && m.text().includes('已恢复原模型选择'), 'model editing unlocks only after verified recovery')
  } finally { await m.cleanup() }
})

await test('R3-02 pending catalog and fresh route validation', async () => {
  const settings = new FakeSettings({ models: ['alpha'] })
  const models = new FakeModels()
  const all = ['alpha', 'beta', 'gamma']
  let releaseFull
  let fullDeferred = false
  models.hook = () => {
    const enabled = Array.isArray(settings.value.models) ? settings.value.models : []
    const served = enabled.length > 0 ? all.filter(id => enabled.includes(id)) : all
    const result = { ok: true, value: { groups: [{ id: 'codex-cli-work', models: served.map(id => ({ id })) }], failures: [] } }
    if (enabled.length === 0 && !fullDeferred) { fullDeferred = true; return new Promise(resolve => { releaseFull = () => resolve(result) }) }
    return result
  }
  const m = await mount({ settings, models })
  try {
    check(models.calls === 1 && m.byLabel('启用模型 beta') === null, 'initial custom filtered catalog is confirmed')
    await m.click(m.buttonsByText('全部')[0]); await m.tick(25)
    check(settings.value.models.length === 0 && typeof releaseFull === 'function', 'All is persisted and the full catalog request is pending')
    const custom = m.buttonsByText('自选')[0]
    check(custom.disabled === true, 'Custom is disabled while the full catalog is unconfirmed')
    await m.click(custom); await m.tick()
    check(settings.ops.length === 1 && JSON.stringify(settings.lastOps()[0].value) === '[]', 'disabled Custom cannot submit the old filtered confirmation')
    await act(async () => { releaseFull(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(m.byLabel('启用模型 gamma') !== null && m.buttonsByText('自选')[0].disabled === false, 'confirmed full catalog enables Custom again')
    await m.click(m.buttonsByText('自选')[0]); await m.tick()
    check(JSON.stringify(settings.lastOps()[0].value) === '["alpha","beta","gamma"]', 'Custom writes the newly confirmed full catalog')
  } finally { await m.cleanup() }

  const failed = new FakeSettings({ models: ['alpha'] })
  const failedModels = new FakeModels()
  let calls = 0
  failedModels.hook = () => { calls += 1; return calls === 1 ? { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }] }], failures: [] } } : { ok: false, error: { code: 'gateway/internal' } } }
  const f = await mount({ settings: failed, models: failedModels })
  try {
    await f.click(f.buttonsByText('全部')[0]); await f.tick(35)
    const custom = f.buttonsByText('自选')[0]
    check(failed.value.models.length === 0 && custom.disabled === true, 'a failed full catalog read never revives the old filtered confirmation')
    await f.click(custom); await f.tick()
    check(failed.ops.length === 1, 'Custom click after failed full catalog performs no write')
  } finally { await f.cleanup() }

  const stale = new FakeSettings({ models: ['alpha', 'beta'] })
  const staleModels = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const s = await mount({ settings: stale, models: staleModels })
  try {
    await s.tick(25)
    stale.value.routes = { 'codex-cli-agent': { displayName: 'Agent', mode: 'agent' } }
    stale.revision += 1
    const opsBefore = stale.ops.length
    await s.click(s.byLabel('启用模型 alpha')); await s.tick(30)
    check(stale.ops.length === opsBefore && stale.value.models.join() === 'alpha,beta', 'ordinary model write is cancelled when the fresh pre-write describe has no public route', { ops: stale.opKeys() })
    check(s.query('[role=alert]')?.textContent.includes('模型目录或路由已变化'), 'stale model intent reports the localized context-changed error')
    check(s.byLabel('启用模型 alpha')?.disabled === true, 'UI adopts the fresh agent-only snapshot and disables model editing')
  } finally { await s.cleanup() }
})

await test('R3-03 confirmed unapplied lift does not lock editing', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  settings.hook = { mutate: (s, ns, ops, expected) => { if (ops.some(op => op.path[0] === 'refreshToken')) return { ok: false, error: { code: 'settings/rejected', message: 'no' } }; return s.doMutate(ns, ops, expected) } }
  const m = await mount({ settings, models, locks })
  try {
    await m.click(m.buttonsByText('获取可用模型')[0]); await m.tick(45)
    check(settings.value.models.join() === 'alpha,beta' && markerKeys().length === 0 && settings.ops.length === 1, 'rejected lift leaves the selection unchanged and removes its unused marker', { ops: settings.opKeys(), markers: markerKeys() })
    check(m.text().includes('刷新未提交') && !m.text().includes('已保留恢复标记'), 'UI reports not-applied rather than pending recovery')
    const toggle = m.byLabel('启用模型 alpha')
    check(toggle?.disabled === false, 'model editing remains enabled after a confirmed unapplied lift')
    settings.external({ models: ['beta'] })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 40)) })
    check(m.byLabel('启用模型 alpha')?.getAttribute('aria-checked') === 'false' && m.byLabel('启用模型 beta')?.getAttribute('aria-checked') === 'true', 'external [beta] update is reflected instead of a stale held selection')
  } finally { await m.cleanup() }
})

await test('R4-01 recovery evidence failures keep the recovery lock', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: [], user: { models: [] } })
  settings.value.models = []
  settings.value.refreshToken = 99
  settings.revision = 2
  let failRestoreRead = true
  let describes = 0
  settings.hook = { describe: s => { describes += 1; if (failRestoreRead && describes >= 3) return { ok: false, error: { code: 'gateway/internal' } }; return { ok: true, value: s.view() } } }
  const marker = JSON.stringify({ ns: NS, token: 99, previousModels: ['alpha'], started: 100 })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }] })
  const m = await mount({ settings, models, locks, seedStorage: { [`dsh-codexcli-refresh:${NS}:99`]: marker } })
  try {
    await m.tick(50)
    check(settings.value.models.length === 0 && markerKeys().length === 1, 'read failure after finding the marker keeps Host [] and marker')
    const toggle = m.byLabel('启用模型 alpha')
    check(toggle?.getAttribute('aria-checked') === 'true' && toggle.disabled === true, 'startup recovery read failure keeps original selection visible and locked', { checked: toggle?.getAttribute('aria-checked'), disabled: toggle?.disabled })
    check(m.text().includes('恢复原模型选择失败'), 'UI reports the failed recovery instead of showing All')
    failRestoreRead = false
    await m.click(m.buttonsByText('获取可用模型')[0]); await m.tick(50)
    check(settings.value.models.join() === 'alpha' && markerKeys().length === 0 && m.byLabel('启用模型 alpha')?.disabled === false, 'subsequent valid check restores and unlocks')
  } finally { await m.cleanup() }

  const rejected = new FakeSettings({ models: [], user: { models: [] } })
  rejected.value.models = []
  rejected.value.refreshToken = 99
  rejected.revision = 2
  let rejectRestore = true
  rejected.hook = { mutate: (s, ns, ops, expected) => { if (rejectRestore && ops.some(op => op.path[0] === 'models')) return { ok: false, error: { code: 'settings/rejected' } }; return s.doMutate(ns, ops, expected) } }
  const r = await mount({ settings: rejected, models, locks, seedStorage: { [`dsh-codexcli-refresh:${NS}:99`]: marker } })
  try {
    await r.tick(50)
    check(r.byLabel('启用模型 alpha')?.disabled === true, 'startup recovery rejection locks model editing')
    const originalDescribe = rejected.describe.bind(rejected)
    rejected.describe = async () => ({ ok: false, error: { code: 'gateway/internal' } })
    await r.click(r.buttonsByText('获取可用模型')[0]); await r.tick(45)
    const toggle = r.byLabel('启用模型 alpha')
    check(toggle?.getAttribute('aria-checked') === 'true' && toggle.disabled === true && markerKeys().length === 1, 'failed re-check describe cannot clear an existing recovery lock or marker')
    check(r.text().includes('恢复原模型选择失败'), 'existing recovery failure explanation survives a failed re-check')
    const opsBefore = rejected.ops.length
    await r.click(toggle); await r.tick()
    check(rejected.ops.length === opsBefore && rejected.value.models.length === 0, 'locked selection cannot write over temporary [] after failed re-check')
    rejected.describe = originalDescribe
    rejectRestore = false
    await r.click(r.buttonsByText('获取可用模型')[0]); await r.tick(50)
    check(rejected.value.models.join() === 'alpha' && markerKeys().length === 0 && r.byLabel('启用模型 alpha')?.disabled === false, 'valid re-check after network returns restores and unlocks')
  } finally { await r.cleanup() }
})

await test('R4-02 conflict retry revalidates model context', async () => {
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  let conflicted = false
  settings.hook = { mutate: (s, ns, ops, expected) => { if (!conflicted && ops.some(op => op.path[0] === 'models') && expected === 1) { conflicted = true; s.value.routes = { 'codex-cli-agent': { displayName: 'Agent', mode: 'agent' } }; s.revision += 1; return { ok: false, error: { code: 'settings/conflict' } } } return s.doMutate(ns, ops, expected) } }
  const m = await mount({ settings, models })
  try {
    await m.tick(25)
    await m.click(m.byLabel('启用模型 alpha')); await m.tick(40)
    check(settings.ops.length === 1, 'conflict retry is cancelled before a second mutate when routes became Agent-only', { ops: settings.opKeys() })
    check(settings.value.models.join() === 'alpha,beta' && settings.value.routes['codex-cli-agent'] !== undefined, 'Agent-only document is not modified by a model retry')
    check(m.query('[role=alert]')?.textContent.includes('模型目录或路由已变化'), 'cancelled retry reports the localized context-changed error')
  } finally { await m.cleanup() }
})

await test('R4-03 consecutive model toggles follow confirmed shrink chain', async () => {
  const settings = new FakeSettings({ models: ['alpha', 'beta', 'gamma'] })
  const models = new FakeModels()
  const all = ['alpha', 'beta', 'gamma']
  models.hook = () => {
    const enabled = Array.isArray(settings.value.models) ? settings.value.models : []
    const served = enabled.length > 0 ? all.filter(id => enabled.includes(id)) : all
    return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: served.map(id => ({ id })) }], failures: [] } }
  }
  let releaseFirst
  let first = true
  settings.hook = { mutate: (s, ns, ops, expected) => { if (first && ops.some(op => op.path[0] === 'models')) { first = false; return new Promise(resolve => { releaseFirst = () => resolve(s.doMutate(ns, ops, expected)) }) } return s.doMutate(ns, ops, expected) } }
  const m = await mount({ settings, models })
  try {
    await m.tick(30)
    check(models.calls === 1 && m.byLabel('启用模型 alpha')?.getAttribute('aria-checked') === 'true', 'initial custom [alpha,beta,gamma] catalog is loaded')
    await m.click(m.byLabel('启用模型 alpha')); await m.tick(10)
    check(settings.ops.length === 1 && typeof releaseFirst === 'function', 'first toggle mutate is pending')
    await m.click(m.byLabel('启用模型 beta')); await m.tick(10)
    check(settings.ops.length === 1 && m.byLabel('启用模型 beta')?.getAttribute('aria-checked') === 'false', 'second toggle is queued and shown optimistically')
    await act(async () => { releaseFirst(); await new Promise(resolve => setTimeout(resolve, 55)) })
    check(settings.ops.length === 2 && settings.value.models.join() === 'gamma', 'second toggle commits along the confirmed shrink chain', { ops: settings.opKeys(), models: settings.value.models })
    check(JSON.stringify(settings.lastOps()[0].value) === '["gamma"]' && (m.query('[role=alert]')?.textContent ?? '') === '', 'final submitted set is [gamma] without a false context-changed error')
    check(m.byLabel('启用模型 alpha')?.getAttribute('aria-checked') === 'false' && m.byLabel('启用模型 beta')?.getAttribute('aria-checked') === 'false' && m.byLabel('启用模型 gamma')?.getAttribute('aria-checked') === 'true', 'UI shows the final [gamma] scope')
  } finally { await m.cleanup() }
})

await test('R5-01 readonly startup keeps recovery obligation until writable recheck', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: [], user: { models: [] }, writable: false })
  settings.value.models = []
  settings.value.refreshToken = 99
  settings.revision = 2
  const marker = JSON.stringify({ ns: NS, token: 99, previousModels: ['alpha'], started: 100 })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }] })
  const m = await mount({ settings, models, locks, seedStorage: { [`dsh-codexcli-refresh:${NS}:99`]: marker } })
  try {
    await m.tick(50)
    const toggle = m.byLabel('启用模型 alpha')
    check(settings.ops.length === 0 && markerKeys().length === 1, 'readonly startup performs no write and keeps the marker')
    check(toggle?.getAttribute('aria-checked') === 'true' && toggle.disabled === true, 'readonly startup identifies the matching marker and keeps the original selection locked', { checked: toggle?.getAttribute('aria-checked'), disabled: toggle?.disabled })
    check(m.text().includes('无法核对模型选择'), 'readonly startup reports the unresolved recovery')
    await m.click(toggle); await m.tick()
    check(settings.ops.length === 0, 'locked model click during readonly recovery does nothing')
    settings.writable = true
    settings.revision += 1
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 70)) })
    check(settings.value.models.join() === 'alpha' && markerKeys().length === 0 && settings.ops.length === 1, 'writable settings update triggers a verified recovery restore', { models: settings.value.models, ops: settings.opKeys() })
    check(m.byLabel('启用模型 alpha')?.getAttribute('aria-checked') === 'true' && m.byLabel('启用模型 alpha')?.disabled === false && m.text().includes('已恢复原模型选择'), 'recovery lock clears only after the verified restore')
  } finally { await m.cleanup() }
})

await test('R5-02 reverse toggle re-adds a confirmed id removed in the same chain', async () => {
  const settings = new FakeSettings({ models: ['alpha', 'beta', 'gamma'] })
  const models = new FakeModels()
  const all = ['alpha', 'beta', 'gamma']
  models.hook = () => {
    const enabled = Array.isArray(settings.value.models) ? settings.value.models : []
    const served = enabled.length > 0 ? all.filter(id => enabled.includes(id)) : all
    return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: served.map(id => ({ id })) }], failures: [] } }
  }
  let releaseFirst
  let first = true
  settings.hook = { mutate: (s, ns, ops, expected) => { if (first && ops.some(op => op.path[0] === 'models')) { first = false; return new Promise(resolve => { releaseFirst = () => resolve(s.doMutate(ns, ops, expected)) }) } return s.doMutate(ns, ops, expected) } }
  const m = await mount({ settings, models })
  try {
    await m.tick(30)
    await m.click(m.byLabel('启用模型 alpha')); await m.tick(10)
    check(settings.ops.length === 1 && typeof releaseFirst === 'function', 'first removal mutate is pending')
    await m.click(m.byLabel('启用模型 alpha')); await m.tick(10)
    check(settings.ops.length === 1 && m.byLabel('启用模型 alpha')?.getAttribute('aria-checked') === 'true', 'reverse toggle is queued and shown optimistically')
    await act(async () => { releaseFirst(); await new Promise(resolve => setTimeout(resolve, 60)) })
    check(settings.ops.length === 2 && [...settings.value.models].sort().join() === 'alpha,beta,gamma', 'reverse toggle commits and restores the previously confirmed id', { ops: settings.opKeys(), models: settings.value.models })
    check(JSON.stringify(settings.lastOps()[0]?.value) === '["beta","gamma","alpha"]' && (m.query('[role=alert]')?.textContent ?? '') === '', 'final submitted set re-adds alpha without a false context-changed error', settings.lastOps()[0])
    check(m.byLabel('启用模型 alpha')?.getAttribute('aria-checked') === 'true' && m.byLabel('启用模型 beta')?.getAttribute('aria-checked') === 'true' && m.byLabel('启用模型 gamma')?.getAttribute('aria-checked') === 'true', 'UI shows all three models enabled')
  } finally { await m.cleanup() }
})

await test('R6-02 historical unknown model chains keep successors', async () => {
  const allModels = ['alpha', 'beta', 'gamma']
  const scenarios = [
    ['re-enable alpha', '启用模型 alpha', 'alpha', ['beta', 'gamma', 'obsolete', 'alpha']],
    ['close beta', '启用模型 beta', 'beta', ['gamma', 'obsolete']],
    ['remove obsolete', '启用模型 obsolete', 'obsolete', ['beta', 'gamma']],
  ]
  for (const [name, secondLabel, secondId, expected] of scenarios) {
    const settings = new FakeSettings({ models: ['alpha', 'beta', 'gamma', 'obsolete'] })
    const models = new FakeModels()
    models.hook = () => {
      const enabled = Array.isArray(settings.value.models) ? settings.value.models : []
      const served = enabled.length > 0 ? allModels.filter(id => enabled.includes(id)) : allModels
      return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: served.map(id => ({ id })) }], failures: [] } }
    }
    let releaseFirst
    let first = true
    settings.hook = { mutate: (s, ns, ops, expected) => { if (first && ops.some(op => op.path[0] === 'models')) { first = false; return new Promise(resolve => { releaseFirst = () => resolve(s.doMutate(ns, ops, expected)) }) } return s.doMutate(ns, ops, expected) } }
    const m = await mount({ settings, models })
    try {
      await m.tick(30)
      check(models.calls === 1 && m.byLabel('启用模型 obsolete')?.getAttribute('aria-checked') === 'true' && m.text().includes('上次见过'), `${name}: historical unknown model is visible and checked`)
      await m.click(m.byLabel('启用模型 alpha')); await m.tick(10)
      check(settings.ops.length === 1 && typeof releaseFirst === 'function', `${name}: first removal mutate is pending`)
      await m.click(m.byLabel(secondLabel)); await m.tick(10)
      check(settings.ops.length === 1, `${name}: second action is queued behind the first ACK`)
      await act(async () => { releaseFirst(); await new Promise(resolve => setTimeout(resolve, 60)) })
      check(settings.ops.length === 2, `${name}: second action commits with historical unknown ids in the baseline`, { ops: settings.opKeys(), models: settings.value.models })
      check(JSON.stringify(settings.lastOps()[0]?.value) === JSON.stringify(expected), `${name}: final submitted set is exact`, { actual: settings.lastOps()[0]?.value, expected })
      check((m.query('[role=alert]')?.textContent ?? '') === '', `${name}: no false context-changed error`)
      const obsolete = m.byLabel('启用模型 obsolete')
      if (secondId === 'obsolete') check(obsolete === null, `${name}: removed historical model is no longer selected`)
    } finally { await m.cleanup() }
  }
})

await test('Step2 radiogroup keyboard and focus', async () => {
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const m = await mount({ settings, models })
  try {
    const group = m.container.querySelector('[role=radiogroup]')
    check(group !== null && group.getAttribute('aria-label') === '模型范围', 'model scope exposes a labelled radiogroup')
    const all = m.buttonsByText('全部')[0]
    const custom = m.buttonsByText('自选')[0]
    check(all?.getAttribute('tabindex') === '-1' && custom?.getAttribute('tabindex') === '0', 'roving tabindex follows the checked radio')
    const refreshButton = m.buttonsByText('获取可用模型')[0]
    const css = document.getElementById('dsh-codexcli-v023-styles')?.textContent ?? ''
    const rule = selector => { const i = css.indexOf(selector + ' {'); return i < 0 ? '' : css.slice(i, css.indexOf('}', i)) }
    check(custom?.className.includes('dsh-cx023-control') && custom?.className.includes('dsh-cx023-radio') && all?.className.includes('dsh-cx023-radio'), 'scope radios carry the segmented-pill control classes')
    check(rule('.dsh-cx023-radio').includes('background: transparent') && rule('.dsh-cx023-radio').includes('height: 28px') && rule('.dsh-cx023-radio[aria-checked="true"]').includes('dsw-alias-bg-layer-1') && rule('.dsh-cx023-radio[aria-checked="true"]').includes('dsw-elevation-soft') && rule('.dsh-cx023-radio[aria-checked="true"]').includes('dsw-alias-label-primary'), 'selected radio uses the raised layer-1 pill with elevation-soft and primary label')
    check(refreshButton?.className.includes('dsh-cx023-button') && rule('.dsh-cx023-button').includes('height: 28px') && rule('.dsh-cx023-button').includes('font-size: 12px') && rule('.dsh-cx023-button').includes('background: transparent') && rule('.dsh-cx023-button').includes('--dsh-button-outline-color') && rule('.dsh-cx023-button').includes('--dsh-hairline-width') && css.includes('.dsh-cx023-button:hover:not(:disabled)'), 'refresh uses the native outline-button size, radius, inset-hairline recipe and hover class', { present: rule('.dsh-cx023-button') !== '' })
    custom.focus()
    check(document.activeElement === custom, 'checked radio receives focus')
    await act(async () => { group.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(settings.value.models.length === 0 && all.getAttribute('aria-checked') === 'true' && all.getAttribute('tabindex') === '0' && document.activeElement === all, 'ArrowLeft selects All, moves focus and writes []')
    await act(async () => { group.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(settings.value.models.join() === 'alpha,beta' && custom.getAttribute('aria-checked') === 'true' && document.activeElement === custom, 'ArrowRight selects Custom and commits the confirmed catalog', { models: settings.value.models, checked: custom.getAttribute('aria-checked'), focus: document.activeElement?.textContent, disabled: custom.disabled, ops: settings.opKeys() })
    await act(async () => { group.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(settings.value.models.length === 0 && document.activeElement === all, 'Home moves focus and selection to the first radio')
    await act(async () => { group.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(settings.value.models.length === 2 && document.activeElement === custom, 'End moves focus and selection to the last radio')
  } finally { await m.cleanup() }

  const readonly = new FakeSettings({ writable: false, models: ['alpha', 'beta'] })
  const r = await mount({ settings: readonly })
  try {
    const group = r.container.querySelector('[role=radiogroup]')
    const custom = r.buttonsByText('自选')[0]
    custom.focus()
    await act(async () => { group.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); await new Promise(resolve => setTimeout(resolve, 20)) })
    check(readonly.ops.length === 0 && r.buttonsByText('自选')[0].getAttribute('aria-checked') === 'true', 'disabled radio group ignores keyboard activation and writes nothing')
  } finally { await r.cleanup() }
})

await test('Step2 long model list collapse', async () => {
  const ids = Array.from({ length: 13 }, (_, index) => `model-${String(index + 1).padStart(2, '0')}`)
  const settings = new FakeSettings({ models: ids })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: ids.map(id => ({ id })) }] })
  const m = await mount({ settings, models })
  try {
    const rows = () => m.all('[aria-label^="启用模型 "]')
    check(rows().length === 8, 'more than 12 models defaults to the first 8 rows', { rows: rows().length })
    const toggle = m.buttonsByText('展开全部模型（13）')[0]
    check(toggle !== undefined && toggle.getAttribute('aria-expanded') === 'false', 'long list toggle shows total and collapsed state')
    const controls = toggle?.getAttribute('aria-controls')
    const list = controls ? document.getElementById(controls) : null
    check(controls?.startsWith('dsh-codexcli-models-list-') && list !== null && m.container.contains(list), 'toggle aria-controls points at its own model list id')
    await m.click(toggle)
    check(rows().length === 13 && m.buttonsByText('收起模型列表')[0]?.getAttribute('aria-expanded') === 'true', 'expanding shows all rows and flips aria-expanded')
    await m.click(m.buttonsByText('收起模型列表')[0])
    check(rows().length === 8 && m.buttonsByText('展开全部模型（13）')[0]?.getAttribute('aria-expanded') === 'false', 'collapsing restores the first 8 rows')
  } finally { await m.cleanup() }

  const ids12 = ids.slice(0, 12)
  const settings12 = new FakeSettings({ models: ids12 })
  const models12 = new FakeModels({ groups: [{ id: 'codex-cli-work', models: ids12.map(id => ({ id })) }] })
  const m12 = await mount({ settings: settings12, models: models12 })
  try {
    check(m12.all('[aria-label^="启用模型 "]').length === 12 && m12.buttonsByText('展开全部模型（12）').length === 0, '12 models are shown without a collapse toggle')
  } finally { await m12.cleanup() }
})

await test('Step2 responsive and locale contract', async () => {
  const m = await mount()
  try {
    const style = document.getElementById('dsh-codexcli-v023-styles')
    check(style !== null && style.textContent.includes('@container (max-width: 620px)') && style.textContent.includes('@media (max-width: 620px)'), 'injected style covers container and viewport narrow breakpoints')
    check(style?.textContent.includes('.dsh-cx023-cli-row') && style?.textContent.includes('.dsh-cx023-control:focus-visible'), 'style defines narrow CLI layout and focus-visible ring')
    const root = m.container.querySelector('.dsh-cx023-root')
    check(root !== null && root.getAttribute('data-dsh-codex-ui') === 'v023-flat-ledger', 'root uses the responsive container class')
    const input = m.byLabel('codex 可执行文件')
    check(input.classList.contains('dsh-cx023-input'), 'CLI input uses the responsive class instead of a fixed inline width')
    check(m.container.querySelectorAll('.dsh-cx023-control').length >= 4, 'interactive controls share the focus-visible class')
    const originalWidth = dom.window.innerWidth
    Object.defineProperty(dom.window, 'innerWidth', { value: 430, configurable: true })
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('resize')); await new Promise(resolve => setTimeout(resolve, 15)) })
    check(m.byLabel('codex 可执行文件') !== null && m.container.querySelector('.dsh-cx023-root') !== null, '430px viewport keeps the section rendered')
    Object.defineProperty(dom.window, 'innerWidth', { value: originalWidth, configurable: true })
  } finally { await m.cleanup() }
  check(document.getElementById('dsh-codexcli-v023-styles') === null, 'injected style is removed when the section unmounts')

  const en = await mount({ lang: 'en' })
  try {
    check(en.text().includes('Route configuration') && en.text().includes('Custom 2') && en.text().includes('Third-party profile'), 'English locale renders the new Flat Ledger copy', { text: en.text().slice(0, 180) })
    check(!/[\u4e00-\u9fff]/.test(en.text()), 'English render contains no hard-coded Chinese copy')
  } finally { await en.cleanup() }
})

await test('Step2 IME composition and commit dedupe', async () => {
  const m = await mount()
  try {
    const settings = m.settings
    const input = m.byLabel('codex 可执行文件')
    await m.type(input, '/ime')
    await act(async () => { input.dispatchEvent(new window.Event('compositionstart', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 10)) })
    await m.key(input, 'Enter', { isComposing: true })
    await m.blur(input)
    check(settings.ops.length === 0, 'Enter or blur during IME composition does not commit')
    await act(async () => { input.dispatchEvent(new window.Event('compositionend', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 10)) })
    await m.key(input, 'Enter')
    check(settings.ops.length === 1 && settings.lastOps()[0].value === '/ime', 'Enter after composition ends commits exactly once')
    await m.blur(input)
    check(settings.ops.length === 1, 'blur after committed Enter does not duplicate')
  } finally { await m.cleanup() }
})

await test('Step2 round2 radiogroup partial disabled and focus rescue', async () => {
  // Catalog pending: selected Custom is disabled, All becomes the Tab entry.
  let releasePending
  const pendingModels = new FakeModels()
  pendingModels.hook = () => new Promise(resolve => { releasePending = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }], failures: [] } }) })
  const p = await mount({ settings: new FakeSettings({ models: ['alpha', 'beta'] }), models: pendingModels, settle: 10 })
  try {
    const all = p.buttonsByText('全部')[0]
    const custom = p.buttonsByText('自选')[0]
    check(all.disabled === false && all.getAttribute('tabindex') === '0' && custom.disabled === true && custom.getAttribute('tabindex') === '-1', 'while catalog is pending, the enabled All radio becomes the Tab entry')
    check(p.container.querySelectorAll('[role=radio][tabindex="0"]').length === 1, 'exactly one enabled radio is tabbable')
  } finally { await p.cleanup() }

  // Catalog failed: same fallback entry.
  const failedModels = new FakeModels()
  failedModels.hook = () => ({ ok: false, error: { code: 'gateway/internal' } })
  const f = await mount({ settings: new FakeSettings({ models: ['alpha', 'beta'] }), models: failedModels })
  try {
    const all = f.buttonsByText('全部')[0]
    const custom = f.buttonsByText('自选')[0]
    check(all.disabled === false && all.getAttribute('tabindex') === '0' && custom.disabled === true && custom.getAttribute('tabindex') === '-1', 'failed catalog keeps All as the Tab entry')
  } finally { await f.cleanup() }

  // Empty catalog: confirmed set is empty, Custom disabled, All tabbable.
  const emptyModels = new FakeModels({ groups: [] })
  const e = await mount({ settings: new FakeSettings({ models: ['alpha', 'beta'] }), models: emptyModels })
  try {
    const all = e.buttonsByText('全部')[0]
    const custom = e.buttonsByText('自选')[0]
    check(all.disabled === false && all.getAttribute('tabindex') === '0' && custom.disabled === true && custom.getAttribute('tabindex') === '-1', 'empty catalog keeps All as the Tab entry')
  } finally { await e.cleanup() }

  // Focus rescue during a catalog reread triggered by an external selection change.
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const m = await mount({ settings, models })
  try {
    await m.tick(25)
    const customBefore = m.buttonsByText('自选')[0]
    customBefore.focus()
    check(document.activeElement === customBefore, 'Custom radio has focus before the reread')
    let release
    models.hook = () => new Promise(resolve => { release = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }] }], failures: [] } }) })
    settings.external({ models: ['alpha'] })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 25)) })
    const allDuring = m.buttonsByText('全部')[0]
    const customDuring = m.buttonsByText('自选')[0]
    check(allDuring.getAttribute('tabindex') === '0' && customDuring.disabled === true, 'catalog reread after external change disables the selected Custom radio and makes All tabbable')
    check(document.activeElement === allDuring, 'focus on the now-disabled Custom radio is rescued to the tabbable All radio')
    await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(m.buttonsByText('自选')[0].disabled === false && m.buttonsByText('自选')[0].getAttribute('aria-checked') === 'true', 'after the reread resolves Custom is enabled again')
  } finally { await m.cleanup() }
})

await test('Step2 round2 IME Enter and blurred composition commit', async () => {
  const m = await mount()
  try {
    const settings = m.settings
    const input = m.byLabel('codex 可执行文件')
    await m.type(input, '/ime-enter')
    await act(async () => { input.dispatchEvent(new window.Event('compositionstart', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 5)) })
    await m.key(input, 'Enter')
    check(settings.ops.length === 0, 'Enter during composition without isComposing flag does not commit')
    await m.blur(input)
    check(settings.ops.length === 0, 'blur during composition defers the commit')
    await act(async () => { input.dispatchEvent(new window.Event('compositionend', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(settings.ops.length === 1 && settings.lastOps()[0].value === '/ime-enter', 'compositionend after a blurred composition commits the final value once', { ops: settings.opKeys() })
    await m.blur(input)
    check(settings.ops.length === 1, 'a later blur does not duplicate the composition commit')
  } finally { await m.cleanup() }

  const r = await mount()
  try {
    const input = r.byLabel('codex 可执行文件')
    await r.type(input, '/refocus')
    await act(async () => { input.dispatchEvent(new window.Event('compositionstart', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 5)) })
    await r.blur(input)
    await act(async () => { input.focus(); await new Promise(resolve => setTimeout(resolve, 10)) })
    await act(async () => { input.dispatchEvent(new window.Event('compositionend', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 20)) })
    check(r.settings.ops.length === 0, 'refocusing before compositionend cancels the pending blurred commit')
    await r.key(input, 'Enter')
    check(r.settings.ops.length === 1 && r.settings.lastOps()[0].value === '/refocus', 'focused composition still commits on Enter after compositionend')
  } finally { await r.cleanup() }
})

await test('Step2 round2 CSS precedence, tokens and style refcount', async () => {
  const m = await mount()
  try {
    const style = document.getElementById('dsh-codexcli-v023-styles')
    check(style?.textContent.includes('.dsh-cx023-header { display: flex; align-items: baseline; gap: 12px; }') && style?.textContent.includes('.dsh-cx023-scope { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }'), 'default header and scope layout live in CSS classes, not inline styles')
    const header = m.container.querySelector('.dsh-cx023-header')
    const scope = m.container.querySelector('.dsh-cx023-scope')
    check(!/gap|align-items|display/.test(header?.getAttribute('style') ?? ''), 'header has no inline gap/display overriding narrow rules')
    check(!/gap|align-items|display|flex-wrap/.test(scope?.getAttribute('style') ?? ''), 'scope line has no inline alignment overriding narrow rules')
    check(style?.textContent.includes('overflow-wrap: anywhere') && style?.textContent.includes('var(--dsw-alias-label-on-color') === false, 'style enables long-id wrapping without embedding the switch token')
    const offSwitch = m.byLabel('第三方 Profile 提示词注入')
    const knob = offSwitch?.querySelector('span')
    check(knob?.getAttribute('style')?.includes('switch-thumb') === true && offSwitch?.getAttribute('style')?.includes('border-l3') === true && offSwitch?.getAttribute('style')?.includes('border-l4') === true, 'OFF switch uses a distinct neutral track, border and switch-thumb token')
    await m.click(offSwitch)
    const onKnob = m.byLabel('第三方 Profile 提示词注入')?.querySelector('span')
    check(onKnob?.getAttribute('style')?.includes('label-on-color') === true && m.byLabel('第三方 Profile 提示词注入')?.getAttribute('style')?.includes('state-business-primary') === true, 'ON switch uses the business accent and label-on-color token')
    check(style !== null && !style.textContent.includes('#4c8bd9'), 'focus and selected styles do not duplicate a hard-coded accent hex')
  } finally { await m.cleanup() }

  const a = await mount()
  const b = await mount()
  try {
    const idA = a.container.querySelector('[id^="dsh-codexcli-models-list-"]')?.id
    const idB = b.container.querySelector('[id^="dsh-codexcli-models-list-"]')?.id
    check(idA !== undefined && idB !== undefined && idA !== idB, 'two mounted sections use distinct model list ids', { idA, idB })
    check(document.getElementById('dsh-codexcli-v023-styles') !== null, 'shared style exists with two mounted sections')
    await a.cleanup()
    check(document.getElementById('dsh-codexcli-v023-styles') !== null, 'unmounting the first of two sections keeps the shared style for the second')
  } finally { await a.cleanup(); await b.cleanup() }
  check(document.getElementById('dsh-codexcli-v023-styles') === null, 'unmounting the last section removes the shared style')
})

await test('Step3 production slot, route order and known cache', async () => {
  const routes = {
    'z-custom': { displayName: 'RZeta', mode: 'chat' },
    'codex-cli-agent': { displayName: 'RAgent', mode: 'agent' },
    'codex-cli-work': { displayName: 'RWork', mode: 'chat' },
  }
  const ordered = await mount({ settings: new FakeSettings({ routes, models: ['alpha'] }), models: new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }] }] }) })
  try {
    const text = ordered.text()
    check(text.indexOf('RWork') >= 0 && text.indexOf('RWork') < text.indexOf('RAgent') && text.indexOf('RAgent') < text.indexOf('RZeta'), 'routes render in stable Work, Agent, then custom order')
  } finally { await ordered.cleanup() }

  const allModels = ['alpha', 'beta', 'gamma']
  const first = await mount({
    settings: new FakeSettings({ models: [], user: {} }),
    models: new FakeModels({ groups: [{ id: 'codex-cli-work', models: allModels.map(id => ({ id })) }] }),
  })
  try {
    await first.tick(25)
    check(first.byLabel('启用模型 gamma') !== null && first.settings.value.models.length === 0, 'All read caches the full visible catalog')
  } finally { await first.cleanup() }

  const secondSettings = new FakeSettings({ models: ['alpha'] })
  const secondModels = new FakeModels()
  secondModels.hook = () => {
    const enabled = Array.isArray(secondSettings.value.models) ? secondSettings.value.models : []
    const served = enabled.length > 0 ? allModels.filter(id => enabled.includes(id)) : allModels
    return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: served.map(id => ({ id })) }], failures: [] } }
  }
  const second = await mount({ settings: secondSettings, models: secondModels, preserveStorage: true })
  try {
    await second.tick(25)
    check(second.byLabel('启用模型 alpha')?.getAttribute('aria-checked') === 'true' && second.byLabel('启用模型 beta') !== null && second.byLabel('启用模型 gamma') !== null, 'context-scoped known cache keeps earlier catalog models switchable in custom mode')
    check(second.byLabel('启用模型 beta')?.getAttribute('aria-checked') === 'false' && second.text().includes('上次见过'), 'cached unselected models show as unconfirmed and off')
    await second.click(second.byLabel('启用模型 beta')); await second.tick(30)
    check(secondSettings.value.models.join() === 'alpha,beta', 'a cached model can be re-enabled without a refresh')
  } finally { await second.cleanup() }
})

await test('S3-01 legacy refresh markers', async () => {
  const locks = createFakeLocks()
  const allSettings = new FakeSettings({ models: [], user: {} })
  allSettings.value.models = []
  allSettings.value.refreshToken = 42.5
  allSettings.revision = 2
  const allModels = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const legacyKey = `dsh-codexcli.pending.${NS}`
  const a = await mount({ settings: allSettings, models: allModels, locks, seedStorage: { [legacyKey]: JSON.stringify({ models: [], token: 42.5 }) } })
  try {
    await a.tick(50)
    check(realStorage.getItem(legacyKey) === null && allSettings.value.models.length === 0, 'legacy empty-array All marker is verified and removed')
    check(a.text().includes('原选择为全部模型，已确认') && a.byLabel('启用模型 alpha')?.disabled === false, 'All-mode legacy recovery reports confirmed-original and leaves models editable')
  } finally { await a.cleanup() }

  const mismatchSettings = new FakeSettings({ models: ['alpha', 'beta'] })
  mismatchSettings.value.refreshToken = 42.5
  mismatchSettings.revision = 3
  const mismatchModels = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const b = await mount({ settings: mismatchSettings, models: mismatchModels, locks, seedStorage: { [legacyKey]: JSON.stringify({ models: ['alpha'], token: 32.5 }) } })
  try {
    await b.tick(50)
    check(b.byLabel('启用模型 alpha')?.disabled === false && b.byLabel('启用模型 beta')?.disabled === false, 'a valid legacy marker for another token does not lock model editing')
    check(!b.text().includes('无法核对模型选择') && (b.query('[role=alert]')?.textContent ?? '') === '', 'mismatched legacy marker produces no recovery error')
  } finally { await b.cleanup() }
})

await test('S3-02 production entry failure fallbacks', async () => {
  const throwing = await mount({ settingsFaceThrows: true, settle: 20 })
  try {
    check(throwing.query('[role=alert]')?.textContent.includes('读取设置失败') && !throwing.text().includes('正在读取设置'), 'a throwing settings face renders localized failure instead of loading forever')
  } finally { await throwing.cleanup() }

  const reactWithoutComponent = new Proxy(React, { get(target, prop) { if (prop === 'Component') return undefined; return Reflect.get(target, prop) } })
  const noBoundary = await mount({ react: reactWithoutComponent, settle: 30 })
  try {
    check(noBoundary.container.querySelector('.dsh-cx023-root') !== null && noBoundary.byLabel('启用模型 a') !== null, 'missing React.Component falls back to direct section registration without throwing')
  } finally { await noBoundary.cleanup() }

  const noModelsFace = await mount({ modelsFaceThrows: true, settle: 30 })
  try {
    check(noModelsFace.container.querySelector('.dsh-cx023-root') !== null && noModelsFace.text().includes('读不到模型目录'), 'a throwing models face leaves settings usable and reports catalogue failure')
  } finally { await noModelsFace.cleanup() }
})

await test('S3-03 route copy and non-public route notes', async () => {
  const custom = await mount({ settings: new FakeSettings({ routes: { 'z-custom': { displayName: 'RZeta', mode: 'chat' } }, models: ['alpha'] }) })
  try {
    check(custom.text().includes('自定义路由 · 仅在配置中声明') && !custom.text().includes('Codex CLI 能力已接入'), 'custom route describes configuration role, not runtime connectivity')
  } finally { await custom.cleanup() }

  const agentOnly = await mount({ settings: new FakeSettings({ routes: { 'codex-cli-agent': { displayName: 'Agent', mode: 'agent' } }, models: ['alpha'] }) })
  try {
    check(agentOnly.text().includes('当前只配置了委派 Agent') && agentOnly.byLabel('启用模型 alpha')?.disabled === true, 'agent-only profile keeps its explanation alongside disabled explicit selection rows')
  } finally { await agentOnly.cleanup() }

  const zero = await mount({ settings: new FakeSettings({ routes: {}, models: ['alpha'] }) })
  try {
    check(zero.text().includes('当前没有配置任何路由') && zero.byLabel('启用模型 alpha')?.disabled === true, 'zero-route profile keeps its explanation alongside disabled explicit selection rows')
  } finally { await zero.cleanup() }
})

await test('S3-04 persistent live regions keep identity across states', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  let rejectOnce = true
  settings.hook = { mutate: (s, ns, ops, expected) => { if (rejectOnce) { rejectOnce = false; return { ok: false, error: { code: 'settings/rejected' } } } return s.doMutate(ns, ops, expected) } }
  const m = await mount({ settings, models, locks })
  try {
    const status = m.query('[data-dsh-cx-status]')
    const alert = m.query('[data-dsh-cx-alert]')
    check(status !== null && alert !== null && status.getAttribute('role') === 'status' && status.getAttribute('aria-live') === 'polite' && alert.getAttribute('role') === 'alert' && alert.getAttribute('aria-live') === 'assertive', 'persistent polite status and assertive alert regions exist in the idle state')
    check(status.textContent === '' && alert.textContent === '', 'idle live regions are empty')
    await m.click(m.byLabel('第三方 Profile 提示词注入')); await m.tick(25)
    check(m.query('[data-dsh-cx-status]') === status && m.query('[data-dsh-cx-alert]') === alert, 'error transition keeps the same live region nodes')
    check(alert.textContent.includes('写入被拒绝') && status.textContent === '', 'assertive region announces the localized field error')
    await m.click(m.buttonsByText('重试')[0]); await m.tick(30)
    check(m.query('[data-dsh-cx-alert]') === alert && alert.textContent === '', 'successful retry clears the same alert node')
    await m.click(m.buttonsByText('获取可用模型')[0]); await m.tick(45)
    check(m.query('[data-dsh-cx-status]') === status && status.textContent.includes('已恢复原模型选择'), 'refresh outcome updates the same polite status node')
  } finally { await m.cleanup() }
})

await test('S3-05 catalog status during loading, failure and empty success', async () => {
  const pendingSettings = new FakeSettings({ models: [], user: {} })
  const pendingModels = new FakeModels()
  let releasePending
  pendingModels.hook = () => new Promise(resolve => { releasePending = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }] }], failures: [] } }) })
  const p = await mount({ settings: pendingSettings, models: pendingModels, settle: 10 })
  try {
    const status = p.query('[data-dsh-cx-status]')
    check(status?.textContent.includes('正在读取模型目录') && !p.text().includes('CLI 当前没有报告任何可见模型'), 'pending initial catalog shows loading, not empty')
    await act(async () => { releasePending(); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(p.query('[data-dsh-cx-status]') === status && status.textContent === '' && p.byLabel('启用模型 a') !== null, 'the same status node clears after the catalog loads')
  } finally { await p.cleanup() }

  const failedModels = new FakeModels()
  failedModels.hook = () => ({ ok: false, error: { code: 'gateway/internal' } })
  const f = await mount({ settings: new FakeSettings({ models: [], user: {} }), models: failedModels })
  try {
    check(f.query('[data-dsh-cx-status]')?.textContent.includes('读不到模型目录') && !f.text().includes('CLI 当前没有报告任何可见模型'), 'failed initial catalog reports failure, never empty success')
  } finally { await f.cleanup() }

  const empty = await mount({ settings: new FakeSettings({ models: [], user: {} }), models: new FakeModels({ groups: [] }) })
  try {
    check(empty.query('[data-dsh-cx-status]')?.textContent.includes('CLI 当前没有报告任何可见模型。') && !empty.text().includes('正在读取模型目录') && !empty.text().includes('读不到模型目录'), 'only a successful empty catalog reports no visible models')
  } finally { await empty.cleanup() }

  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: [], user: {} })
  const models = new FakeModels()
  let calls = 0
  models.hook = () => { calls += 1; return calls <= 2 ? { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }], failures: [] } } : { ok: false, error: { code: 'gateway/internal' } } }
  const r = await mount({ settings, models, locks })
  try {
    const status = r.query('[data-dsh-cx-status]')
    await r.click(r.buttonsByText('获取可用模型')[0]); await r.tick(45)
    check(r.query('[data-dsh-cx-status]') === status && status.textContent.includes('模型目录已读取') && status.textContent.includes('原选择为全部模型，已确认'), 'successful refresh reports both axes')
    settings.external({ codexBin: '/new-codex' })
    await act(async () => { r.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 40)) })
    check(r.query('[data-dsh-cx-status]') === status && status.textContent.includes('读不到模型目录') && !status.textContent.includes('模型目录已读取'), 'codexBin change invalidates the old success outcome and reports the new catalog failure')
    check(r.byLabel('codex 可执行文件')?.value === '/new-codex', 'new CLI value is applied')
  } finally { await r.cleanup() }
})

await test('S3-06 external CLI change during refresh is not swallowed', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: [], user: {} })
  const models = new FakeModels()
  let calls = 0
  let resolveRefreshCatalog
  models.hook = () => {
    calls += 1
    if (calls === 1) return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }], failures: [] } }
    if (calls === 2) return new Promise(resolve => { resolveRefreshCatalog = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }], failures: [] } }) })
    return { ok: false, error: { code: 'gateway/internal' } }
  }
  const m = await mount({ settings, models, locks })
  try {
    await m.tick(25)
    await m.click(m.buttonsByText('获取可用模型')[0]); await m.tick(25)
    check(typeof resolveRefreshCatalog === 'function' && calls === 2, 'refresh catalogue request is pending')
    settings.external({ codexBin: '/new-cli' })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 25)) })
    check(m.byLabel('codex 可执行文件')?.value === '/new-cli', 'external CLI change is visible during the refresh')
    await act(async () => { resolveRefreshCatalog(); await new Promise(resolve => setTimeout(resolve, 50)) })
    check(calls === 3, 'real CLI context change triggers a fresh catalog request for the new context', { calls })
    const status = m.query('[data-dsh-cx-status]')
    check(status?.textContent.includes('读不到模型目录') && !m.text().includes('模型目录已读取'), 'old refresh success is invalidated and new context failure is reported', { status: status?.textContent })
    check((m.query('[role=alert]')?.textContent ?? '') === '', 'no spurious error alert from the context transition')
  } finally { await m.cleanup() }
})

await test('S3-07 readonly recovery with pending old catalog reloads new context', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: [], user: { models: [] }, writable: false })
  settings.value.models = []
  settings.value.refreshToken = 99
  settings.revision = 2
  const models = new FakeModels()
  let calls = 0
  let releaseFirst
  models.hook = () => {
    calls += 1
    if (calls === 1) return new Promise(resolve => { releaseFirst = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'old-only' }] }], failures: [] } }) })
    return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }], failures: [] } }
  }
  const marker = JSON.stringify({ ns: NS, token: 99, previousModels: ['alpha'], started: 100 })
  const m = await mount({ settings, models, locks, seedStorage: { [`dsh-codexcli-refresh:${NS}:99`]: marker } })
  try {
    await m.tick(30)
    check(calls === 1 && m.byLabel('启用模型 alpha')?.disabled === true, 'readonly startup holds the original selection while the first catalog request is pending')
    settings.writable = true
    settings.revision += 1
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 60)) })
    check(settings.value.models.join() === 'alpha' && markerKeys().length === 0, 'writable update restores the original selection and clears the marker')
    check(calls === 2, 'unconfirmed old catalog request is superseded by a new request for the restored selection', { calls })
    await act(async () => { releaseFirst(); await new Promise(resolve => setTimeout(resolve, 30)) })
    const toggle = m.byLabel('启用模型 alpha')
    check(toggle?.disabled === false && toggle.getAttribute('aria-checked') === 'true', 'restored model editing unlocks after the new catalog confirms')
    check(calls === 2 && m.text().includes('已恢复原模型选择') && m.byLabel('启用模型 old-only') === null && m.byLabel('启用模型 beta') !== null, 'late old response is ignored and the recovery outcome stays visible with the new catalog', { calls, status: m.query('[data-dsh-cx-status]')?.textContent })
  } finally { await m.cleanup() }
})

await test('S3-08 selection-change catalog failures are visible after success', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: [], user: {} })
  const models = new FakeModels()
  let calls = 0
  models.hook = () => {
    calls += 1
    if (calls <= 2) return { ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }], failures: [] } }
    return { ok: false, error: { code: 'gateway/internal' } }
  }
  const m = await mount({ settings, models, locks })
  try {
    await m.tick(25)
    await m.click(m.buttonsByText('获取可用模型')[0]); await m.tick(45)
    check(m.text().includes('模型目录已读取') && m.text().includes('原选择为全部模型，已确认'), 'refresh success is visible before changing scope')
    await m.click(m.buttonsByText('自选')[0]); await m.tick(40)
    check(settings.value.models.join() === 'alpha,beta', 'Custom write persists the confirmed full selection')
    check(calls === 3, 'selection change reloads the filtered catalog')
    const status = m.query('[data-dsh-cx-status]')
    check(status?.textContent.includes('读不到模型目录') && !status.textContent.includes('模型目录已读取'), 'failed catalog after a selection change is not masked by the old refresh success', { status: status?.textContent })
  } finally { await m.cleanup() }

  const locks2 = createFakeLocks()
  const recovering = new FakeSettings({ models: [], user: { models: [] }, writable: false })
  recovering.value.models = []
  recovering.value.refreshToken = 99
  recovering.revision = 2
  const recModels = new FakeModels()
  let recCalls = 0
  let releaseOld
  recModels.hook = () => {
    recCalls += 1
    if (recCalls === 1) return new Promise(resolve => { releaseOld = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'old-only' }] }], failures: [] } }) })
    return { ok: false, error: { code: 'gateway/internal' } }
  }
  const marker = JSON.stringify({ ns: NS, token: 99, previousModels: ['alpha'], started: 100 })
  const r = await mount({ settings: recovering, models: recModels, locks: locks2, seedStorage: { [`dsh-codexcli-refresh:${NS}:99`]: marker } })
  try {
    await r.tick(30)
    recovering.writable = true
    recovering.revision += 1
    await act(async () => { r.emit('settings/document-updated', NS, recovering.revision); await new Promise(resolve => setTimeout(resolve, 60)) })
    await act(async () => { releaseOld(); await new Promise(resolve => setTimeout(resolve, 30)) })
    const status = r.query('[data-dsh-cx-status]')
    check(status?.textContent.includes('已恢复原模型选择') && status.textContent.includes('读不到模型目录'), 'recovery explanation and current catalog failure are both visible', { status: status?.textContent })
    check(recCalls === 2 && r.byLabel('启用模型 alpha')?.disabled === true, 'failed post-recovery catalog keeps model editing locked')
  } finally { await r.cleanup() }
})

await test('S4-01 passive tab protects against another tab lift', async () => {
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }] }] })
  const locks = createFakeLocks()
  const a = await mount({ settings, models, locks })
  const b = await mount({ settings, models, locks, preserveStorage: true })
  try {
    await a.tick(25); await b.tick(25)
    const callsBefore = models.calls
    let releaseRefreshCatalog
    models.hook = () => new Promise(resolve => { releaseRefreshCatalog = () => resolve({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }] }], failures: [] } }) })
    await a.click(a.buttonsByText('获取可用模型')[0]); await a.tick(20)
    check(typeof releaseRefreshCatalog === 'function' && settings.value.models.length === 0 && settings.value.refreshToken > 0, 'tab A lift is waiting for its catalog read')
    await act(async () => { b.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 30)) })
    const toggleB = b.byLabel('启用模型 alpha')
    check(toggleB?.getAttribute('aria-checked') === 'true' && toggleB.disabled === true, 'passive tab keeps the marker original selection visible and locked during a foreign lift', { checked: toggleB?.getAttribute('aria-checked'), disabled: toggleB?.disabled })
    check(models.calls === callsBefore + 1, 'passive tab does not request the filtered catalog for the transient lift')
    await b.click(toggleB); await b.tick()
    check(settings.value.models.length === 0 && settings.value.refreshToken > 0, 'passive tab cannot write models over the foreign lift')
    await act(async () => { releaseRefreshCatalog(); await new Promise(resolve => setTimeout(resolve, 45)) })
    await act(async () => { b.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 50)) })
    check(settings.value.models.join() === 'alpha,beta' && markerKeys().length === 0, 'owning tab restores the original selection and clears the marker')
    const afterB = b.byLabel('启用模型 alpha')
    check(afterB?.getAttribute('aria-checked') === 'true' && afterB.disabled === false, 'passive tab unlocks after the owner restores and the marker is gone', { disabled: afterB?.disabled })
  } finally { await b.cleanup(); await a.cleanup() }

  const interrupted = await mount({ settings: new FakeSettings({ models: ['alpha', 'beta'] }), models: new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }] }] }), locks: createFakeLocks() })
  try {
    await interrupted.tick(25)
    interrupted.settings.value.models = []; interrupted.settings.user = { models: [] }; interrupted.settings.value.refreshToken = 99; interrupted.settings.revision += 1
    realStorage.setItem(`dsh-codexcli-refresh:${NS}:99`, JSON.stringify({ ns: NS, token: 99, previousModels: ['alpha', 'beta'], started: 100 }))
    await act(async () => { interrupted.emit('settings/document-updated', NS, interrupted.settings.revision); await new Promise(resolve => setTimeout(resolve, 70)) })
    check(interrupted.settings.value.models.join() === 'alpha,beta' && markerKeys().length === 0, 'passive tab recovers an interrupted foreign lift')
    check(interrupted.byLabel('启用模型 alpha')?.disabled === false && interrupted.text().includes('已恢复原模型选择'), 'interrupted foreign lift unlocks after verified recovery')
  } finally { await interrupted.cleanup() }

  const external = await mount({ settings: new FakeSettings({ models: ['alpha', 'beta'] }), models: new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }] }] }), locks: createFakeLocks() })
  try {
    await external.tick(25)
    external.settings.external({ models: ['beta'] })
    external.settings.value.refreshToken = 99
    await act(async () => { external.emit('settings/document-updated', NS, external.settings.revision); await new Promise(resolve => setTimeout(resolve, 45)) })
    check(external.byLabel('启用模型 beta')?.getAttribute('aria-checked') === 'true' && external.byLabel('启用模型 alpha')?.getAttribute('aria-checked') === 'false' && external.byLabel('启用模型 alpha')?.disabled === false, 'passive tab adopts a real external non-empty selection without locking')
  } finally { await external.cleanup() }
})

await test('S4-01 passive protection covers Profile-first, lock failure and unreadable marker', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }] }] })
  const m = await mount({ settings, models, locks })
  try {
    await m.tick(25)
    const releaseOther = await locks.hold(`dsh-codexcli-refresh:${NS}`)
    settings.value.models = []; settings.user = { models: [] }; settings.value.refreshToken = 99; settings.revision += 1
    realStorage.setItem(`dsh-codexcli-refresh:${NS}:99`, JSON.stringify({ ns: NS, token: 99, previousModels: ['alpha', 'beta'], started: 100 }))
    await m.click(m.byLabel('第三方 Profile 提示词注入')); await m.tick(25)
    check(settings.value.injectThirdPartyProfile === true && settings.value.models.length === 0, 'Profile write succeeds while a foreign lift is present')
    const toggle = m.byLabel('启用模型 alpha')
    check(toggle?.getAttribute('aria-checked') === 'true' && toggle.disabled === true, 'Profile pre-describe path protects the original selection and locks models', { checked: toggle?.getAttribute('aria-checked'), disabled: toggle?.disabled })
    await m.click(toggle); await m.tick()
    check(settings.value.models.length === 0, 'model click during Profile-triggered protection writes nothing')
    await act(async () => { await releaseOther(); await new Promise(resolve => setTimeout(resolve, 60)) })
    check(settings.value.models.join() === 'alpha,beta' && markerKeys().length === 0 && m.byLabel('启用模型 alpha')?.disabled === false, 'releasing the lock restores and unlocks the protected selection')
  } finally { await m.cleanup() }

  const baseLocks = createFakeLocks()
  let lockFail = false
  const failingLocks = {
    held: baseLocks.held,
    hold: baseLocks.hold.bind(baseLocks),
    request(name, options, callback) { return lockFail ? Promise.reject(new Error('lock denied')) : baseLocks.request(name, options, callback) },
  }
  const lf = await mount({ settings: new FakeSettings({ models: ['alpha', 'beta'] }), models: new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }] }] }), locks: failingLocks })
  try {
    await lf.tick(25)
    lockFail = true
    lf.settings.value.models = []; lf.settings.user = { models: [] }; lf.settings.value.refreshToken = 99; lf.settings.revision += 1
    realStorage.setItem(`dsh-codexcli-refresh:${NS}:99`, JSON.stringify({ ns: NS, token: 99, previousModels: ['alpha', 'beta'], started: 100 }))
    await act(async () => { lf.emit('settings/document-updated', NS, lf.settings.revision); await new Promise(resolve => setTimeout(resolve, 45)) })
    const toggle = lf.byLabel('启用模型 alpha')
    check(toggle?.getAttribute('aria-checked') === 'true' && toggle.disabled === true, 'lock acquisition failure keeps foreign lift protection instead of unlocking', { checked: toggle?.getAttribute('aria-checked'), disabled: toggle?.disabled })
    await lf.click(toggle); await lf.tick()
    check(lf.settings.value.models.length === 0, 'model click after lock failure writes nothing')
    lockFail = false
    await act(async () => { lf.emit('settings/document-updated', NS, lf.settings.revision); await new Promise(resolve => setTimeout(resolve, 65)) })
    check(lf.settings.value.models.join() === 'alpha,beta' && lf.byLabel('启用模型 alpha')?.disabled === false && !lf.text().includes('无法核对模型选择'), 'when locks recover the protected selection is restored, unlocked and stale recovery notice cleared')
  } finally { await lf.cleanup() }

  const storageControl = { failGet: false, failSet: false, failRemove: false }
  const storageProxy = {
    getItem(key) { if (storageControl.failGet) throw new Error('storage read denied'); return realStorage.getItem(key) },
    setItem(key, value) { if (storageControl.failSet && String(key).startsWith('dsh-codexcli-refresh:')) throw new Error('set denied'); return realStorage.setItem(key, value) },
    removeItem(key) { if (storageControl.failRemove && String(key).startsWith('dsh-codexcli-refresh:')) throw new Error('remove denied'); return realStorage.removeItem(key) },
    keys() { return Array.from({ length: realStorage.length }, (_, i) => realStorage.key(i)) },
  }
  const rs = await mount({ settings: new FakeSettings({ models: ['alpha', 'beta'] }), models: new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }] }] }), locks: createFakeLocks(), storageProxy })
  try {
    await rs.tick(25)
    realStorage.setItem(`dsh-codexcli-refresh:${NS}:99`, JSON.stringify({ ns: NS, token: 99, previousModels: ['alpha', 'beta'], started: 100 }))
    rs.settings.value.models = []; rs.settings.user = { models: [] }; rs.settings.value.refreshToken = 99; rs.settings.revision += 1
    storageControl.failGet = true
    await act(async () => { rs.emit('settings/document-updated', NS, rs.settings.revision); await new Promise(resolve => setTimeout(resolve, 45)) })
    const toggle = rs.byLabel('启用模型 alpha')
    check(toggle?.getAttribute('aria-checked') === 'true' && toggle.disabled === true, 'unreadable marker protects the last stable selection instead of adopting temporary All', { checked: toggle?.getAttribute('aria-checked'), disabled: toggle?.disabled })
    await rs.click(toggle); await rs.tick()
    check(rs.settings.value.models.length === 0, 'model click with unreadable marker writes nothing')
    storageControl.failGet = false
    await act(async () => { rs.emit('settings/document-updated', NS, rs.settings.revision); await new Promise(resolve => setTimeout(resolve, 70)) })
    check(rs.settings.value.models.join() === 'alpha,beta' && rs.byLabel('启用模型 alpha')?.disabled === false, 'readable storage then restores and unlocks the protected selection')
  } finally { await rs.cleanup() }
})

await test('S4-02a pending invalidation blocks explicit All until storage recovers', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const control = { failSet: false, failRemove: false }
  const storageProxy = {
    getItem(key) { return realStorage.getItem(key) },
    setItem(key, value) { if (control.failSet && String(key).startsWith('dsh-codexcli-refresh:')) throw new Error('set denied'); return realStorage.setItem(key, value) },
    removeItem(key) { if (control.failRemove && String(key).startsWith('dsh-codexcli-refresh:')) throw new Error('remove denied'); return realStorage.removeItem(key) },
    keys() { return Array.from({ length: realStorage.length }, (_, i) => realStorage.key(i)) },
  }
  settings.hook = { mutate: (s, ns, ops, expected) => { const reply = s.doMutate(ns, ops, expected); if (ops.some(op => op.path[0] === 'refreshToken')) { control.failSet = true; control.failRemove = true } return reply } }
  let m
  try {
    m = await mount({ settings, models, locks, storageProxy })
    await m.tick(25)
    await m.click(m.buttonsByText('获取可用模型')[0]); await m.tick(45)
    check(settings.value.models.join() === 'alpha,beta' && markerKeys().length === 1, 'refresh restored while both marker cleanup writes failed', { markers: markerKeys(), ops: settings.opKeys() })
    await m.click(m.buttonsByText('全部')[0]); await m.tick(30)
    check(settings.value.models.join() === 'alpha,beta', 'explicit All is blocked while durable marker invalidation is pending', { ops: settings.opKeys(), alert: m.query('[role=alert]')?.textContent })
    check(m.query('[role=alert]')?.textContent.includes('刷新恢复标记尚未清理'), 'blocked All reports the localized cleanup-pending error')
    control.failSet = false; control.failRemove = false
    await m.click(m.buttonsByText('全部')[0]); await m.tick(35)
    check(settings.value.models.length === 0 && markerKeys().length === 0, 'once storage recovers retry clears the marker and explicit All succeeds')
  } finally {
    if (m) await m.cleanup()
  }
  const fresh = await mount({ settings, models, locks: createFakeLocks(), preserveStorage: true })
  try {
    await fresh.tick(40)
    check(settings.value.models.length === 0 && fresh.text().includes('全部 2 个'), 'a new instance does not restore the cleared marker over the explicit All selection')
  } finally { await fresh.cleanup() }
})

await test('S4-05 another open tab invalidates leftover marker before explicit All', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const control = { failSet: false, failRemove: false }
  const storageProxy = {
    getItem(key) { return realStorage.getItem(key) },
    setItem(key, value) { if (control.failSet && String(key).startsWith('dsh-codexcli-refresh:')) throw new Error('set denied'); return realStorage.setItem(key, value) },
    removeItem(key) { if (control.failRemove && String(key).startsWith('dsh-codexcli-refresh:')) throw new Error('remove denied'); return realStorage.removeItem(key) },
    keys() { return Array.from({ length: realStorage.length }, (_, i) => realStorage.key(i)) },
  }
  settings.hook = { mutate: (s, ns, ops, expected) => { const reply = s.doMutate(ns, ops, expected); if (ops.some(op => op.path[0] === 'refreshToken')) { control.failSet = true; control.failRemove = true } return reply } }
  const a = await mount({ settings, models, locks, storageProxy })
  const b = await mount({ settings, models, locks, storageProxy, preserveStorage: true })
  try {
    await a.tick(25); await b.tick(25)
    await a.click(a.buttonsByText('获取可用模型')[0]); await a.tick(45)
    check(settings.value.models.join() === 'alpha,beta' && markerKeys().length === 1, 'tab A restored but both cleanup writes failed, leaving the old marker')
    await act(async () => { b.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 35)) })
    check(b.byLabel('启用模型 alpha')?.disabled === false, 'tab B sees the restored non-empty snapshot without a foreign-lift lock')
    control.failSet = false; control.failRemove = false
    const opsBefore = settings.ops.length
    await b.click(b.buttonsByText('全部')[0]); await b.tick(35)
    check(settings.value.models.length === 0 && markerKeys().length === 0, 'tab B checks shared storage and invalidates the leftover marker before writing explicit All', { ops: settings.opKeys().slice(opsBefore) })
    check((b.query('[role=alert]')?.textContent ?? '') === '', 'tab B explicit All succeeds without a cleanup-pending error once storage recovered')
  } finally { await b.cleanup(); await a.cleanup() }
  const fresh = await mount({ settings, models, locks: createFakeLocks(), preserveStorage: true })
  try {
    await fresh.tick(40)
    check(settings.value.models.length === 0 && fresh.text().includes('全部 2 个'), 'a new tab does not restore the invalidated marker over explicit All')
  } finally { await fresh.cleanup() }
})

await test('S4-06 refresh drains a model intent accepted before its barrier', async () => {
  const locks = createFakeLocks()
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const m = await mount({ settings, models, locks })
  try {
    await m.tick(25)
    let releaseDescribe
    let calls = 0
    settings.describe = () => { calls += 1; const view = settings.view(); if (calls === 1) return new Promise(resolve => { releaseDescribe = () => resolve({ ok: true, value: view }) }); return Promise.resolve({ ok: true, value: settings.view() }) }
    await m.click(m.byLabel('启用模型 alpha')); await m.tick(10)
    check(typeof releaseDescribe === 'function' && settings.ops.length === 0, 'pre-barrier model intent is waiting in its describe')
    await m.click(m.buttonsByText('获取可用模型')[0]); await m.tick(10)
    check(m.buttonsByText('读取中…')[0]?.disabled === true, 'refresh enters its barrier while the earlier model intent is pending')
    await act(async () => { releaseDescribe(); await new Promise(resolve => setTimeout(resolve, 75)) })
    check(settings.value.models.join() === 'beta', 'the pre-barrier model intent commits and becomes the refresh baseline', { models: settings.value.models, ops: settings.opKeys() })
    check(settings.ops.length === 3 && JSON.stringify(settings.lastOps()[0]?.value) === '["beta"]', 'refresh lifts and restores the baseline [beta], not the stale [alpha,beta]')
    check(!m.text().includes('模型目录或路由已变化'), 'no false context-changed error is shown for the accepted pre-barrier intent')
  } finally { await m.cleanup() }
})

await test('S4-07 healthy historical token with lock failure is not a recovery obligation', async () => {
  const baseLocks = createFakeLocks()
  let failLock = true
  const locks = {
    held: baseLocks.held,
    hold: baseLocks.hold.bind(baseLocks),
    request(name, options, callback) { return failLock ? Promise.reject(new Error('lock denied')) : baseLocks.request(name, options, callback) },
  }
  const settings = new FakeSettings({ models: ['alpha', 'beta'] })
  settings.value.refreshToken = 99
  settings.revision = 2
  const models = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'alpha' }, { id: 'beta' }] }] })
  const m = await mount({ settings, models, locks })
  try {
    await m.tick(45)
    check(m.byLabel('启用模型 alpha')?.disabled === false && markerKeys().length === 0, 'positive historical token without a marker does not lock models when the lock request fails')
    check(!m.text().includes('无法核对模型选择') && (m.query('[role=alert]')?.textContent ?? '') === '', 'no false recovery warning is shown for a healthy historical token')
    failLock = false
    await m.click(m.byLabel('启用模型 alpha')); await m.tick(25)
    check(settings.value.models.join() === 'beta', 'normal model editing continues once the lock is available')
  } finally { await m.cleanup() }
})

console.log(failed ? `\n${failed} FAILED` : '\nALL PASS')
process.exitCode = failed ? 1 : 0
