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
      refreshToken: options.refreshToken ?? 0,
    }
    this.user = options.user ?? (models.length > 0 ? { models: [...models] } : {})
    this.base = options.base
    this.ops = []
    this.describes = 0
    this.hook = null
  }
  entry() {
    return { autoGenerate: false, ns: NS, schema: {}, value: structuredClone(this.value), user: structuredClone(this.user), applies: 'live', secrets: [], revision: this.revision, ...(this.base === undefined ? {} : { base: structuredClone(this.base) }) }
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
      if (key === 'codexBin') {
        if (op.op === 'set') this.user = { ...this.user, codexBin: op.value }
        else delete this.user.codexBin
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

const s2View = ids => ({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: ids.map(id => ({ id })) }], failures: [] } })
const s2Rows = m => m.all('[role=switch][aria-label^="启用模型 "]').map(node => `${node.getAttribute('aria-label').replace('启用模型 ', '')}:${node.getAttribute('aria-checked')}`)
const listeners = new Map()
const disposeListeners = () => { listeners.clear() }
async function mount(options = {}) {
  setStorageMode(options.storageThrow === true)
  if (options.storageProxy) Object.defineProperty(dom.window, 'localStorage', { configurable: true, writable: true, value: options.storageProxy })
  if (options.preserveStorage !== true) realStorage.clear()
  if (options.seedStorage) for (const [key, value] of Object.entries(options.seedStorage)) realStorage.setItem(key, value)
  setLocks(options.noLocks === true ? undefined : options.locks !== undefined ? options.locks : createFakeLocks())
  const settings = options.settings ?? new FakeSettings()
  const models = options.models ?? new FakeModels()
  let catalogFace = options.catalogFace
  if (catalogFace === undefined && options.readCatalog === undefined && options.mountOnly !== true) {
    // Probe-only synthetic owner face used by legacy UI assertions; production
    // never reads public models or localStorage catalogues.
    const row = id => ({ id, name: String(id), efforts: ['low'], defaultEffort: 'low' })
    catalogFace = { async read() {
      const ids = new Set()
      for (const group of models.groups ?? []) for (const m of group.models ?? []) if (typeof m?.id === 'string') ids.add(m.id)
      for (let i = 0; i < realStorage.length; i += 1) {
        const key = realStorage.key(i)
        if (!key?.startsWith('dsh-codexcli.catalogue.v2:')) continue
        try { const arr = JSON.parse(realStorage.getItem(key)); if (Array.isArray(arr)) for (const id of arr) if (typeof id === 'string') ids.add(id) } catch {}
      }
      for (const id of Array.isArray(settings.value.models) ? settings.value.models : []) if (typeof id === 'string') ids.add(id)
      const rows = [...ids].map(row)
      try { realStorage.setItem('dsh-codexcli.catalogue.v2:probe', JSON.stringify([...ids])) } catch {}
      const routes = Object.entries(settings.value.routes ?? {}).map(([provider, cfg]) => ({ provider, mode: cfg?.mode === 'agent' ? 'agent' : 'chat' }))
      return { ok: true, value: { protocolVersion: 1, snapshot: { instanceId: 'probe-live', sourceEpoch: 1, snapshotGeneration: 1, routes, status: 'partial', complete: false, fresh: true, visibleRows: rows } } }
    } }
  }
  if (catalogFace !== undefined) options.catalogFace = catalogFace
  const local = new Map()
  const add = (name, fn) => {
    if (!local.has(name)) local.set(name, new Set())
    local.get(name).add(fn)
    return () => { local.get(name)?.delete(fn) }
  }
  let localeData
  let registration
  let footerRegistration
  const mountedCatalog = []
  const realMount = options.catalogFace !== undefined || options.mountOnly === true
  const mountMethod = realMount
    ? async descriptor => { if (descriptor?.package !== undefined) mountedCatalog.push(descriptor); return () => {} }
    : async () => () => {}
  const remote = { $on(name, fn) { return add(name, fn) }, $mount: mountMethod }
  if (options.settingsFaceThrows) Object.defineProperty(remote, 'settings', { get() { throw new Error('settings face unavailable') } })
  else remote.settings = settings
  if (options.modelsFaceThrows) Object.defineProperty(remote, 'models', { get() { throw new Error('models face unavailable') } })
  else remote.models = models
  const ctx = {
    ...(options.catalogFace !== undefined ? { inject(names, cb) { if (names.includes('remote:codexCliCatalog')) return cb({ remote: { codexCliCatalog: options.catalogFace } }) } } : {}),
    effect(fn) { fn() },
    on(name, fn) { return add(name, fn) },
    locale: { register(ns, data) { localeData = data }, bind() { return key => localeData?.[options.lang ?? 'zh']?.[key] ?? key } },
    slots: {
      inject(name, callback) { return callback() },
      register(meta, component) { if (meta.name === 'settings.section') registration = { meta, component }; return () => {} },
    },
    remote,
  }
  if (options.navigation !== undefined) {
    const catalogInject = options.catalogFace === undefined
      ? undefined
      : (names, cb) => { if (names.includes('remote:codexCliCatalog')) return cb({ remote: { codexCliCatalog: options.catalogFace } }) }
    ctx.settingsNavigation = options.navigation
    ctx.get = name => name === 'settingsNavigation' ? options.navigation : undefined
    ctx.inject = (names, cb) => {
      if (names.includes('settingsNavigation')) return cb(ctx)
      return catalogInject?.(names, cb)
    }
  }
  const baseSlotsRegister = ctx.slots.register
  ctx.slots.register = (meta, component) => {
    if (meta.name === 'settings.models.footer') footerRegistration = { meta, component }
    return baseSlotsRegister(meta, component)
  }
  const reactImpl = options.react ?? React
  const plugin = record.factory(id => { if (id === 'react') return reactImpl; throw new Error('require ' + id) })
  plugin.apply(ctx)
  const props = registration.meta.inject()
  if (options.delegation) props.delegation = options.delegation
  if (options.readCatalog !== undefined) props.readCatalog = options.readCatalog
  if (options.modelScope !== undefined) props.modelScope = options.modelScope === null ? undefined : options.modelScope
  else props.modelScope = {
    async save(request) {
      return settings.mutate(NS, [{ op: 'set', path: ['models'], value: request.models }], request.revision)
    },
  }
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
    container, root, props, settings, models, ctx, mountedCatalog, footerRegistration,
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
await test('base restored: version, profile/cli writes and no save draft', async () => {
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
    const group = first.query('[data-dsh-cx-models]')
    const profileRef = profile?.getAttribute('aria-describedby')
    const cliRef = cli?.getAttribute('aria-describedby')
    const groupRef = group?.getAttribute('aria-describedby')
    firstRefs = { profileRef, cliRef, groupRef }
    const byId = id => id ? first.container.querySelector(`[id="${id}"]`) : null
    check(profileRef !== null && cliRef !== null && groupRef !== null && new Set([profileRef, cliRef, groupRef]).size === 3, 'Profile, CLI and model group each reference a distinct help id', firstRefs)
    check(byId(profileRef)?.textContent.includes('第三方插件提示词') && byId(profileRef)?.textContent.includes('下一轮生效') && byId(profileRef)?.textContent.includes('重建当前 Codex 线程'), 'Profile switch is described by its full prompt-injection/next-turn/thread-rebuild help', byId(profileRef)?.textContent)
    check(byId(cliRef)?.textContent.includes('which codex'), 'CLI input is described by its path help')
    check(byId(groupRef)?.textContent.includes('模型列表尚未加载完成') && byId(group?.getAttribute('aria-labelledby'))?.textContent === '模型', 'model group is labelled by its heading and described by the status/help note')
  } finally { await first.cleanup() }
  const second = await mount()
  try {
    const secondProfileRef = second.byLabel('第三方 Profile 提示词注入')?.getAttribute('aria-describedby')
    check(secondProfileRef !== null && secondProfileRef !== firstRefs.profileRef && second.container.querySelector(`[id="${secondProfileRef}"]`) !== null, 'help ids are unique per mounted section instance', { first: firstRefs.profileRef, second: secondProfileRef })
  } finally { await second.cleanup() }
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
      check(button?.disabled === false, `${name}: refresh remains available for owner Remote re-read`)
      const toggle = m.byLabel('启用模型 a')
      check(toggle?.disabled === true, `${name}: model switch is disabled`)
      if (toggle) await m.click(toggle)
      if (button) await m.click(button)
      await m.tick(15)
      check(settings.ops.length === 0, `${name}: controls produce zero Host writes`)
    } finally { await m.cleanup() }
  }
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
    await m.click(m.byLabel('启用模型 model-01')); await m.tick(30)
    check(rows().length === 13 && m.buttonsByText('收起模型列表')[0]?.getAttribute('aria-expanded') === 'true' && m.byLabel('启用模型 model-01')?.getAttribute('aria-checked') === 'true'
      && settings.ops.length === 0,
      'disabled switch click keeps the long list expanded, the row checked and writes nothing')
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
    check(en.text().includes('Route configuration') && en.text().includes('Fetch available models') && en.text().includes("The model list hasn't finished loading") && en.text().includes('Third-party profile'), 'English locale renders the simplified Flat Ledger copy', { text: en.text().slice(0, 220) })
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
    check(style?.textContent.includes('.dsh-cx023-header { display: flex; align-items: baseline; gap: 12px; }') && style?.textContent.includes('.dsh-cx023-models-note { display: flex;') && style?.textContent.includes('min-height: 18px'), 'header and fixed status/help note layout live in CSS classes, not inline styles')
    const header = m.container.querySelector('.dsh-cx023-header')
    check(!/gap|align-items|display/.test(header?.getAttribute('style') ?? ''), 'header has no inline gap/display overriding narrow rules')
    check(!style?.textContent.includes('.dsh-cx023-radio') && !style?.textContent.includes('.dsh-cx023-segmented') && !style?.textContent.includes('.dsh-cx023-scope'), 'scope radios and their CSS are removed')
    check(style?.textContent.includes('overflow-wrap: anywhere') && style?.textContent.includes('.dsh-cx023-button[aria-disabled="true"]') && style?.textContent.includes('var(--dsw-alias-label-on-color') === false, 'style enables long-id wrapping, aria-disabled button styling and keeps switch tokens in component styles')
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
    check(second.byLabel('启用模型 alpha')?.getAttribute('aria-checked') === 'true' && second.byLabel('启用模型 beta') !== null && second.byLabel('启用模型 gamma') !== null, 'context-scoped known cache keeps earlier catalog rows visible in custom mode')
    check(second.byLabel('启用模型 beta')?.getAttribute('aria-checked') === 'false' && !second.text().includes('上次见过') && !second.text().includes('当前未确认'), 'cached unselected models show quietly OFF without unconfirmed noise')
    await second.click(second.byLabel('启用模型 beta')); await second.tick(30)
    check(secondSettings.value.models.join() === 'alpha' && secondSettings.ops.length === 0 && second.byLabel('启用模型 beta')?.getAttribute('aria-checked') === 'false', 'a cached disabled row stays truthfully OFF and produces zero writes in 8S')
  } finally { await second.cleanup() }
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
    check(noModelsFace.container.querySelector('.dsh-cx023-root') !== null && noModelsFace.query('[data-dsh-cx-note]')?.textContent.includes('模型列表尚未加载完成'), 'a throwing models face leaves settings usable and reports catalogue failure in the note')
  } finally { await noModelsFace.cleanup() }
})

await test('S3-03 route copy and non-public route notes', async () => {
  const custom = await mount({ settings: new FakeSettings({ routes: { 'z-custom': { displayName: 'RZeta', mode: 'chat' } }, models: ['alpha'] }) })
  try {
    check(custom.text().includes('自定义路由 · 仅在配置中声明') && !custom.text().includes('Codex CLI 能力已接入'), 'custom route describes configuration role, not runtime connectivity')
  } finally { await custom.cleanup() }

  const agentOnly = await mount({ settings: new FakeSettings({ routes: { 'codex-cli-agent': { displayName: 'Agent', mode: 'agent' } }, models: ['alpha'] }) })
  try {
    check(agentOnly.text().includes('当前仅注册委派路由') && agentOnly.byLabel('启用模型 alpha')?.disabled === true, 'agent-only profile keeps its explanation alongside disabled explicit selection rows')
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
    check(m.query('[data-dsh-cx-status]') === status && status.textContent === '' && status.getAttribute('style')?.includes('position: absolute') && settings.ops.length === 2,
      'disabled refresh keeps the same empty polite status node and adds no write')
  } finally { await m.cleanup() }
})

await test('S3-D English read-only copy and aria-busy scope', async () => {
  const enPartial = await mount({ lang: 'en' })
  try {
    const note = "The model list hasn't finished loading. Try again shortly."
    check(enPartial.query('[data-dsh-cx-note]')?.textContent === note && !/[\u4e00-\u9fff]/.test(enPartial.text()), 'English read-only state uses its full temporary-stop copy and contains no CJK')
    check(enPartial.query('[data-dsh-cx-models]')?.getAttribute('aria-busy') === null && enPartial.query('[data-dsh-cx-refresh]')?.getAttribute('aria-busy') === null, 'idle aria-busy is not placed on model group or button')
  } finally { await enPartial.cleanup() }
  const enAll = await mount({ lang: 'en', settings: new FakeSettings({ models: [], user: {} }), models: new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }] }) })
  try {
    await enAll.tick(30)
    check(enAll.query('[data-dsh-cx-note]')?.textContent.includes("hasn't finished loading") && enAll.byLabel('Enable model a')?.getAttribute('aria-checked') === 'true' && enAll.byLabel('Enable model b')?.getAttribute('aria-checked') === 'true' && enAll.settings.ops.length === 0,
      'English unrestricted [] shows every row ON with temporary-stop copy and zero writes')
  } finally { await enAll.cleanup() }
})

await test('S3-K readonly copy and route change stay non-actionable', async () => {
  const readonly = await mount({ settings: new FakeSettings({ writable: false, models: ['a', 'b'] }), models: new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'a' }, { id: 'b' }] }] }) })
  try {
    await readonly.tick(25)
    check(readonly.query('[data-dsh-cx-note]')?.textContent.includes('模型列表尚未加载完成') && readonly.query('[data-dsh-cx-refresh]')?.disabled === false
      && readonly.byLabel('第三方 Profile 提示词注入')?.disabled === true && readonly.byLabel('codex 可执行文件')?.disabled === true,
      'read-only state uses non-actionable temporary-stop copy and disables all controls', { note: readonly.query('[data-dsh-cx-note]')?.textContent })
    await readonly.click(readonly.query('[data-dsh-cx-refresh]'))
    check(readonly.settings.ops.length === 0, 'read-only refresh click writes nothing')
  } finally { await readonly.cleanup() }

  const settings = new FakeSettings({ models: [], user: {} })
  const m = await mount({ settings })
  try {
    await m.tick(30)
    await m.click(m.query('[data-dsh-cx-refresh]'))
    check(m.query('[data-dsh-cx-note]')?.textContent.includes('模型列表尚未加载完成') && settings.ops.length === 0, 'disabled fetch on a public route performs no write')
    settings.external({ routes: { 'codex-cli-agent': { displayName: 'Agent', mode: 'agent' } } })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(resolve => setTimeout(resolve, 50)) })
    check(m.query('[data-dsh-cx-note]')?.textContent === '当前仅注册委派路由；不发布普通模型目录。固定委派工具仅在其已安装并指向保留 Agent 时可用。' && m.query('[data-dsh-cx-note]')?.getAttribute('data-dsh-cx-note') === 'help' && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
      'route change to Agent-only shows the delegated-route explanation with no error or write')
  } finally { await m.cleanup() }
})

await test('8S CLI rejected/retry and reconnect keep ordinary field contracts', async () => {
  const settings = new FakeSettings()
  let rejectOnce = true
  settings.hook = { mutate: (s, ns, ops, expected) => { if (rejectOnce) { rejectOnce = false; return { ok: false, error: { code: 'settings/rejected' } } } return s.doMutate(ns, ops, expected) } }
  const m = await mount({ settings })
  try {
    const input = m.byLabel('codex 可执行文件')
    await m.type(input, '/retry-cli')
    await m.key(input, 'Enter')
    await m.tick(30)
    check(settings.ops.length === 1 && settings.value.codexBin === '/old' && m.query('[data-dsh-cx-alert]')?.textContent.includes('写入被拒绝'), 'rejected CLI commit keeps confirmed value and shows a localized error')
    const retry = m.buttonsByText('重试')[0]
    check(retry !== undefined, 'rejected CLI field offers retry')
    await m.click(retry)
    await m.tick(35)
    check(settings.ops.length === 2 && settings.value.codexBin === '/retry-cli' && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '', 'CLI retry commits once and clears the error')
    await act(async () => { m.emit('connection/reset'); await new Promise(resolve => setTimeout(resolve, 60)) })
    check(m.byLabel('codex 可执行文件')?.value === '/retry-cli' && settings.ops.length === 2 && markerKeys().length === 0, 'reconnect redraws confirmed CLI value without an extra write or marker')
  } finally { await m.cleanup() }
})

const NOTE = '模型列表尚未加载完成，请稍后重试。'
const seedNew = (token, previous, keyToken = token) => ({ [`dsh-codexcli-refresh:${NS}:${keyToken}`]: JSON.stringify({ ns: NS, token, previousModels: previous, started: 1 }) })
const seedLegacy = (token, previous) => ({ [`dsh-codexcli.pending.${NS}`]: JSON.stringify({ models: previous, token }) })
const modelSwitches = m => m.all('[role=switch][aria-label^="启用模型 "]')
const rowState = m => Object.fromEntries(modelSwitches(m).map(node => [node.getAttribute('aria-label').replace('启用模型 ', ''), node.getAttribute('aria-checked') === 'true']))
const markerSnapshot = () => markerKeys().map(key => [key, realStorage.getItem(key)])

await test('8S base: display is real, fetch and every model switch are read-only, unrelated settings still work', async () => {
  const m = await mount({ settings: new FakeSettings({ models: ['a'], refreshToken: 7 }) })
  try {
    check(m.text().includes('codex-cli-work') && m.text().includes('codex-cli-agent') && m.text().includes('路由配置'), 'production React surface mounts routes and version')
    check(m.settings.ops.length === 0 && markerKeys().length === 0, 'mount performs zero mutations and writes no marker', { ops: m.settings.ops, markers: markerKeys() })
    const refresh = m.query('[data-dsh-cx-refresh]')
    const note = m.query('[data-dsh-cx-note]')?.textContent ?? ''
    check(refresh !== null && refresh.disabled === false && refresh.textContent === '获取可用模型' && refresh.getAttribute('title') === '获取可用模型' && note === NOTE,
      'fetch button is always disabled with the accessible temporary-stop explanation', { note, title: refresh?.getAttribute('title') })
    const switches = modelSwitches(m)
    check(switches.length === 2 && switches.every(node => node.disabled === true) && JSON.stringify(rowState(m)) === JSON.stringify({ a: true, b: false }),
      'all model switches are disabled while persisted [a] is shown truthfully', rowState(m))
    const callsBefore = m.models.calls
    await m.click(refresh)
    for (const node of switches) await m.click(node)
    check(m.settings.ops.length === 0 && m.models.calls === callsBefore && markerKeys().length === 0,
      'disabled fetch and switch clicks produce zero model reads beyond mount, mutations or markers', { ops: m.settings.ops, calls: m.models.calls, before: callsBefore })
    const profile = m.byLabel('第三方 Profile 提示词注入')
    await m.click(profile)
    check(m.settings.ops.length === 1 && m.settings.lastOps()[0].path[0] === 'injectThirdPartyProfile' && m.settings.lastOps()[0].value === true,
      'Profile switch remains an ordinary explicit write', m.settings.ops)
    const input = m.byLabel('codex 可执行文件')
    await m.type(input, '/typed')
    await m.key(input, 'Enter')
    check(m.settings.ops.length === 2 && m.settings.lastOps()[0].path[0] === 'codexBin' && m.settings.lastOps()[0].value === '/typed'
      && m.settings.value.models.join(',') === 'a' && markerKeys().length === 0,
      'CLI commit remains writable and does not touch models or markers', { ops: m.settings.ops, models: m.settings.value.models })
  } finally { await m.cleanup() }
})

await test('8S fallback without live owner Remote stays read-only even without Web Locks or storage', async () => {
  const m = await mount({ storageThrow: true, noLocks: true, settings: new FakeSettings({ models: ['a'], refreshToken: 7 }) })
  try {
    check(m.query('[data-dsh-cx-note]')?.textContent === NOTE && m.query('[data-dsh-cx-refresh]')?.disabled === false,
      'fallback read-only explanation appears when readCatalog/liveGate is absent, not because Web Locks or storage are missing')
    check(modelSwitches(m).every(node => node.disabled) && m.settings.ops.length === 0, 'model switches stay disabled and no settings write occurs')
    await m.click(m.query('[data-dsh-cx-refresh]'))
    check(m.settings.ops.length === 0, 'fetch click in the no-live-Remote fallback still sends no write')
  } finally { await m.cleanup() }
})

await test('8S external edits, ABA and reconnect never trigger lift/restore/marker writes', async () => {
  const m = await mount({ settings: new FakeSettings({ models: ['a'], refreshToken: 7 }) })
  try {
    m.settings.external({ models: [] })
    await act(async () => { m.emit('settings/document-updated', NS, m.settings.revision); await new Promise(r => setTimeout(r, 25)) })
    check(rowState(m).a === true && rowState(m).b === true && m.settings.ops.length === 0 && markerKeys().length === 0, 'external [a] -> [] shows All with zero writes')
    m.settings.external({ models: ['b'] })
    await act(async () => { m.emit('settings/document-updated', NS, m.settings.revision); await new Promise(r => setTimeout(r, 25)) })
    check(rowState(m).b === true && rowState(m).a === false && m.settings.ops.length === 0 && markerKeys().length === 0, 'external [] -> [b] shows [b] with zero writes')
    m.settings.external({ models: [], refreshToken: 8 })
    await act(async () => { m.emit('connection/reset'); await new Promise(r => setTimeout(r, 60)) })
    check(rowState(m).a === true && rowState(m).b === true && m.settings.ops.length === 0 && markerKeys().length === 0, 'reconnect/ABA to [] keeps zero writes and no marker')
    check(m.query('[data-dsh-cx-note]')?.textContent === NOTE && m.query('[data-dsh-cx-legacy-refresh]') === null, 'no legacy hint appears without a saved marker')
  } finally { await m.cleanup() }
})

await test('8S read/catalog failure and late packet after unmount produce no recovery write', async () => {
  const m = await mount({ settings: new FakeSettings({ models: ['a'], refreshToken: 7 }), readCatalog: async () => { throw new Error('revoked') } })
  try {
    m.settings.external({ models: ['a'], refreshToken: 9 })
    await act(async () => { m.emit('connection/reset'); await new Promise(r => setTimeout(r, 50)) })
    check(m.settings.ops.length === 0 && markerKeys().length === 0 && m.query('[data-dsh-cx-note]')?.textContent?.includes('暂时无法获取模型，请重试。') === true,
      'failed display catalogue stays read-only with the fixed explanation and zero writes')
  } finally { await m.cleanup() }

  let releaseRead
  const gate = new Promise(resolve => { releaseRead = resolve })
  const slowModels = new FakeModels()
  slowModels.hook = () => gate.then(() => s2View(['a', 'b']))
  const u = await mount({ settings: new FakeSettings({ models: ['a'], refreshToken: 7 }), models: slowModels, settle: 10 })
  try {
    check(u.settings.ops.length === 0 && markerKeys().length === 0, 'pending initial catalogue has zero writes')
    await u.unmount()
    releaseRead()
    await act(async () => { await new Promise(r => setTimeout(r, 40)) })
    check(u.settings.ops.length === 0 && markerKeys().length === 0, 'late catalogue resolution after unmount is ignored without writes')
  } finally { await u.cleanup() }
})

await test('8S legacy marker only hints, explicit restore binds seen revision and writes once', async () => {
  const seed = seedNew(7, ['a'])
  const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seed, settle: 50 })
  try {
    const notice = m.query('[data-dsh-cx-legacy-refresh]')?.textContent ?? ''
    check(notice.includes('浏览器保存了一条旧版刷新记录') && notice.includes('不限（全部启用）') && notice.includes('a') && notice.includes('不能证明当前不限范围是误操作'),
      'legacy record is explained as history, not an incident verdict', notice)
    check(m.settings.ops.length === 0 && markerKeys().length === 1 && realStorage.getItem(`dsh-codexcli-refresh:${NS}:7`) === seed[`dsh-codexcli-refresh:${NS}:7`],
      'mount and hint never mutate settings or remove/tombstone the marker')
    check(modelSwitches(m).every(node => node.disabled === true), 'model switches remain disabled even with a restorable legacy marker')
    const restore = m.query('[data-dsh-cx-legacy-restore]')
    check(restore !== null && restore.textContent.includes('恢复为 ["a"]'), 'explicit restore action names the recorded target as a JSON array')
    await m.click(restore)
    await act(async () => { await new Promise(r => setTimeout(r, 50)) })
    check(m.settings.ops.length === 1 && m.settings.ops[0].expected === 1
      && JSON.stringify(m.settings.ops[0].ops) === JSON.stringify([{ op: 'set', path: ['models'], value: ['a'] }])
      && m.settings.value.models.join(',') === 'a' && markerKeys().length === 1,
      'explicit restore writes only set models once at the seen revision and leaves marker cleanup separate', { ops: m.settings.ops, markers: markerKeys() })
    check(m.query('[data-dsh-cx-legacy-refresh]') === null && rowState(m).a === true && rowState(m).b === false, 'non-empty restored scope hides the hint and displays real state')
  } finally { await m.cleanup() }
})

await test('8S legacy fractional marker uses the legacy parser and explicit restore', async () => {
  const seed = seedLegacy(7.5, ['b'])
  const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7.5 }), seedStorage: seed, settle: 50 })
  try {
    check(m.query('[data-dsh-cx-legacy-refresh]')?.textContent.includes('b') && m.query('[data-dsh-cx-legacy-restore]') !== null,
      'fractional legacy token matches the current Host token and offers explicit restore')
    await m.click(m.query('[data-dsh-cx-legacy-restore]'))
    await act(async () => { await new Promise(r => setTimeout(r, 50)) })
    check(m.settings.ops.length === 1 && JSON.stringify(m.settings.value.models) === JSON.stringify(['b']), 'fractional legacy marker still restores only on click', { ops: m.settings.ops, models: m.settings.value.models })
  } finally { await m.cleanup() }
})

await test('8S no restore action for unset/inherited, tombstone, corrupt, mismatched or empty-recording markers', async () => {
  const cases = [
    ['unset/inherited []', { settings: new FakeSettings({ models: [], user: {}, refreshToken: 7 }), seedStorage: seedNew(7, ['a']) }],
    ['completed tombstone', { settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: { [`dsh-codexcli-refresh:${NS}:7`]: JSON.stringify({ completed: true, ns: NS, token: 7 }) } }],
    ['corrupt JSON', { settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: { [`dsh-codexcli-refresh:${NS}:7`]: '{broken' } }],
    ['token mismatch', { settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 8 }), seedStorage: seedNew(7, ['a']) }],
    ['empty recorded prior scope', { settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seedNew(7, []) }],
  ]
  for (const [label, options] of cases) {
    const m = await mount({ ...options, settle: 40 })
    try {
      check(m.query('[data-dsh-cx-legacy-restore]') === null && m.settings.ops.length === 0, `${label}: no executable restore action and zero writes`)
    } finally { await m.cleanup() }
  }
})

await test('8S explicit restore cancels on conflict, ABA, marker replacement and repeated click', async () => {
  // Conflict/unknown: one mutate attempt at the seen revision; never retried with the new revision.
  {
    const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seedNew(7, ['a']), settle: 45 })
    try {
      m.settings.hook = { mutate: async (self, ns, ops, expected) => { self.external({ models: ['b'] }); return self.doMutate(ns, ops, expected) } }
      await m.click(m.query('[data-dsh-cx-legacy-restore]'))
      await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(m.settings.ops.length === 1 && m.settings.ops[0].expected === 1 && m.settings.value.models.join(',') === 'b'
        && m.query('[data-dsh-cx-legacy-restore]') === null && markerKeys().length === 1,
        'conflict re-reads the external value and never retries with a newer revision', { ops: m.settings.ops, models: m.settings.value.models, rows: rowState(m) })
    } finally { await m.cleanup() }
  }
  // External [] -> [b] -> [] ABA between the rendered confirmation and the click: no write.
  {
    const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seedNew(7, ['a']), settle: 45 })
    try {
      m.settings.external({ models: ['b'] })
      m.settings.external({ models: [] })
      await m.click(m.query('[data-dsh-cx-legacy-restore]'))
      await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(m.settings.ops.length === 0 && JSON.stringify(m.settings.value.models) === JSON.stringify([]) && markerKeys().length === 1,
        '[] -> [b] -> [] ABA cancels the old confirmation with zero mutations', { ops: m.settings.ops, models: m.settings.value.models })
    } finally { await m.cleanup() }
  }
  // Marker replaced between confirmation and click: no write, new marker stays.
  {
    const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seedNew(7, ['a']), settle: 45 })
    try {
      const replaced = seedNew(7, ['b'])[`dsh-codexcli-refresh:${NS}:7`]
      realStorage.setItem(`dsh-codexcli-refresh:${NS}:7`, replaced)
      await m.click(m.query('[data-dsh-cx-legacy-restore]'))
      await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(m.settings.ops.length === 0 && realStorage.getItem(`dsh-codexcli-refresh:${NS}:7`) === replaced
        && m.query('[data-dsh-cx-legacy-refresh]')?.textContent.includes('b'),
        'replaced marker cancels the old confirmation and the replacement remains untouched', { ops: m.settings.ops, notice: m.query('[data-dsh-cx-legacy-refresh]')?.textContent })
    } finally { await m.cleanup() }
  }
  // Repeated click while the first restore is pending: only one host mutate attempt.
  {
    let release
    const gate = new Promise(resolve => { release = resolve })
    const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seedNew(7, ['a']), settle: 45 })
    try {
      m.settings.hook = { mutate: async (self, ns, ops, expected) => { await gate; return self.doMutate(ns, ops, expected) } }
      const button = m.query('[data-dsh-cx-legacy-restore]')
      await m.click(button)
      const again = m.query('[data-dsh-cx-legacy-restore]')
      await m.click(again ?? button)
      check(m.settings.ops.length === 1, 'double click queues only one mutate attempt', { ops: m.settings.ops.length })
      release()
      await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(m.settings.ops.length === 1 && m.settings.value.models.join(',') === 'a', 'pending restore completes once', { ops: m.settings.ops.length })
    } finally { await m.cleanup().catch(() => {}) }
  }
})


await test('8S explicit restore ACK loss reconciles by reading and never retries the write', async () => {
  const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seedNew(7, ['a']), settle: 45 })
  try {
    m.settings.hook = { mutate: async (self, ns, ops, expected) => {
      const applied = self.doMutate(ns, ops, expected)
      return applied.ok ? { ok: false, error: { code: 'transport/unknown' } } : applied
    } }
    await m.click(m.query('[data-dsh-cx-legacy-restore]'))
    await act(async () => { await new Promise(r => setTimeout(r, 70)) })
    check(m.settings.ops.length === 1 && m.settings.value.models.join(',') === 'a'
      && m.query('[data-dsh-cx-legacy-restore]') === null && rowState(m).a === true && rowState(m).b === false
      && markerKeys().length === 1,
      'lost acknowledgement re-reads the applied value once, shows it truthfully, and sends no second mutate', { ops: m.settings.ops, models: m.settings.value.models })
  } finally { await m.cleanup() }
})


await test('8S marker conflicts, raw/started changes and same-value layer cancellation are zero-write', async () => {
  // New and legacy markers with the same token but different targets: no executable restore.
  {
    const seed = { ...seedNew(7, ['a']), ...seedLegacy(7, ['b']) }
    const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seed, settle: 45 })
    try {
      check(m.query('[data-dsh-cx-legacy-restore]') === null && m.settings.ops.length === 0, 'conflicting new/legacy marker targets offer no restore and write nothing')
    } finally { await m.cleanup() }
  }
  // Same key/token/target but started changed after the hint was frozen: cancel with zero writes.
  {
    const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seedNew(7, ['a']), settle: 45 })
    try {
      const raw = realStorage.getItem(`dsh-codexcli-refresh:${NS}:7`)
      const changed = JSON.parse(raw); changed.started += 1
      realStorage.setItem(`dsh-codexcli-refresh:${NS}:7`, JSON.stringify(changed))
      await m.click(m.query('[data-dsh-cx-legacy-restore]'))
      await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(m.settings.ops.length === 0 && realStorage.getItem(`dsh-codexcli-refresh:${NS}:7`) === JSON.stringify(changed),
        'changed started in the same key/token/target cancels the frozen confirmation with zero writes', { ops: m.settings.ops.length })
    } finally { await m.cleanup() }
  }
  // Same value [] but switched to an inherited/unset layer (same-value layer change): zero writes.
  {
    const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seedNew(7, ['a']), settle: 45 })
    try {
      m.settings.user = {}
      m.settings.revision += 1
      await m.click(m.query('[data-dsh-cx-legacy-restore]'))
      await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(m.settings.ops.length === 0 && m.settings.value.models.length === 0, 'same-value [] switched to inherited layer rejects restore with zero writes', { ops: m.settings.ops.length })
    } finally { await m.cleanup() }
  }
  // Reconnect while the explicit restore is waiting for describe: old confirmation is dead, zero writes.
  {
    let releaseFirst
    const firstGate = new Promise(resolve => { releaseFirst = resolve })
    let describeCalls = 0
    const settings = new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 })
    const m = await mount({ settings, seedStorage: seedNew(7, ['a']), settle: 45 })
    try {
      settings.hook = { describe: async self => { describeCalls += 1; if (describeCalls === 1) await firstGate; return { ok: true, value: self.view() } } }
      await m.click(m.query('[data-dsh-cx-legacy-restore]'))
      await act(async () => { await new Promise(r => setTimeout(r, 10)) })
      await act(async () => { m.emit('connection/reset'); await new Promise(r => setTimeout(r, 50)) })
      releaseFirst()
      await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(settings.ops.length === 0 && settings.value.models.length === 0 && m.query('[data-dsh-cx-legacy-restore]') !== null && markerKeys().length === 1,
        'disconnect/reconnect during explicit restore cancels the old session and writes nothing', { ops: settings.ops.length, models: settings.value.models })
      settings.hook = undefined
      await m.click(m.query('[data-dsh-cx-legacy-restore]'))
      await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(settings.ops.length === 1 && settings.value.models.join(',') === 'a', 'new session can still explicitly restore once after the stale session settles', { ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
  // Display and write target stay identical for commas and replacement metacharacters.
  {
    const ids = ['a,b', '$&']
    const m = await mount({ settings: new FakeSettings({ models: [], user: { models: [] }, refreshToken: 7 }), seedStorage: seedNew(7, ids), settle: 45 })
    try {
      const shown = JSON.stringify(ids)
      const notice = m.query('[data-dsh-cx-legacy-refresh]')?.textContent ?? ''
      const label = m.query('[data-dsh-cx-legacy-restore]')?.textContent ?? ''
      check(notice.includes(shown) && label.includes(shown), 'notice and action render the target as a JSON array without comma or replacement-pattern ambiguity', { notice, label })
      await m.click(m.query('[data-dsh-cx-legacy-restore]'))
      await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(JSON.stringify(m.settings.value.models) === shown, 'written model list exactly equals the displayed JSON array', m.settings.value.models)
    } finally { await m.cleanup() }
  }
})

await test('8R-B live owner Remote catalogue: refresh, enable and disable', async () => {
  const makeView = (over = {}) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-live', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'B', efforts: ['low'], defaultEffort: 'low' }], ...over } })
  {
    let reads = 0
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a', 'b'] })
    const m = await mount({ settings, readCatalog: async () => { reads += 1; return makeView() }, settle: 60 })
    try {
      check(reads >= 1 && m.byLabel('启用模型 a')?.disabled === false && m.byLabel('启用模型 b')?.disabled === false, 'live trusted snapshot enables model switches and displays rows', { reads, aDis: m.byLabel('启用模型 a')?.disabled, note: m.query('[data-dsh-cx-note]')?.textContent, text: m.text().slice(0,200), gate: typeof m.props.readCatalog })
      const btn = m.buttonsByText('获取可用模型')[0]
      check(btn?.disabled === false, 'owner Remote re-read button is enabled with live snapshot')
      await m.click(btn); await act(async () => { await new Promise(r => setTimeout(r, 30)) })
      check(settings.ops.length === 0 && reads >= 2, 're-read button queries Remote only and performs zero settings writes', { reads, ops: settings.ops.length })
      await m.click(m.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(settings.ops.length === 1 && settings.value.models.join(',') === 'a', 'disable b from complete V={a,b} writes explicit [a] once', { ops: settings.ops, models: settings.value.models })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    const m = await mount({ settings, readCatalog: async () => makeView(), settle: 60 })
    try {
      await m.click(m.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(settings.ops.length === 1 && JSON.stringify(settings.value.models) === '[]', 'enable b from [a] with complete V={a,b} writes [] once', { ops: settings.ops, models: settings.value.models })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    let reads = 0
    const m = await mount({ settings, readCatalog: async () => { reads += 1; return makeView({ status: 'partial', complete: false }) }, settle: 60 })
    try {
      check(m.byLabel('启用模型 a')?.disabled === true && m.byLabel('启用模型 b')?.disabled === true, 'partial/untrusted live snapshot keeps model switches disabled')
      const btn = m.buttonsByText('获取可用模型')[0]
      if (btn?.disabled === false) await m.click(btn)
      await act(async () => { await new Promise(r => setTimeout(r, 30)) })
      check(settings.ops.length === 0, 'partial snapshot and re-read perform zero writes', { reads, ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    let reads = 0
    const m = await mount({ settings, readCatalog: async () => { reads += 1; return makeView({ snapshotGeneration: reads >= 2 ? 2 : 1 }) }, settle: 60 })
    try {
      await m.click(m.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(reads >= 2 && settings.ops.length === 0, 'live proof re-read generation change blocks mutate with zero writes', { reads, ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
})

await test('8R-B live route/storage/permission boundaries', async () => {
  const view = (routes, extra = {}) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-live', sourceEpoch: 1, snapshotGeneration: 1, routes, status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }], ...extra } })
  for (const [name, routes] of [['Agent-only', [{ provider: 'codex-cli-agent', mode: 'agent' }]], ['zero routes', []]]) {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    const m = await mount({ settings, settingsRoutes: undefined, readCatalog: async () => view(routes), settle: 60 })
    try {
      check(m.byLabel('启用模型 a')?.disabled === true, `${name} live snapshot keeps model switches disabled`, { routes, disabled: m.byLabel('启用模型 a')?.disabled })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a', 'b'] })
    const m = await mount({ settings, storageThrow: true, noLocks: true, readCatalog: async () => view([{ provider: 'codex-cli-work', mode: 'chat' }]), settle: 60 })
    try {
      check(m.byLabel('启用模型 a')?.disabled === false && m.query('[data-dsh-cx-models]') !== null, 'live Remote query works with no Web Locks and unavailable localStorage')
      await m.click(m.byLabel('启用模型 b')); await m.tick(80)
      check(settings.ops.length === 1 && JSON.stringify(settings.value.models) === '["a"]',
        'trusted live owner Remote still permits one verified model write without Web Locks or browser storage', { ops: settings.ops, models: settings.value.models })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    let allow = true; let reads = 0
    const m = await mount({ settings, readCatalog: async () => { reads += 1; if (!allow) throw new Error('permission revoked'); return view([{ provider: 'codex-cli-work', mode: 'chat' }]) }, settle: 60 })
    try {
      check(m.byLabel('启用模型 a')?.disabled === false, 'before revocation live view enables controls')
      allow = false
      const btn = m.buttonsByText('获取可用模型')[0]
      await m.click(btn); await act(async () => { await new Promise(r => setTimeout(r, 40)) })
      check(reads >= 2 && m.byLabel('启用模型 a')?.disabled === true && settings.ops.length === 0, 'permission revocation on re-read drops live proof, disables switches and writes zero', { reads, disabled: m.byLabel('启用模型 a')?.disabled, ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
})
await test('8R-B production descriptor mount, RemoteResult unwrap and legacy cache isolation', async () => {
  const raw = (models = ['a', 'b']) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-live', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: models.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  let reads = 0
  const face = { async read(signal) { reads += 1; return { ok: true, value: raw() } } }
  const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'], refreshToken: 7 })
  const modelsFace = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'cached-ghost' }] }] })
  const m = await mount({ settings, models: modelsFace, catalogFace: face, seedStorage: { 'dsh-codexcli.catalogue.v2:codex-cli-work|/old': JSON.stringify(['cached-ghost']) }, settle: 80 })
  try {
    const desc = m.mountedCatalog.find(d => d.descriptors?.some(x => x.service === 'codexCliCatalog'))
    check(desc !== undefined && desc.descriptors[0].parameters.length === 0 && desc.descriptors[0].cancellation?.parameter === 'signal',
      'production client mounts rc.5 contribution with zero-parameter codexCliCatalog descriptor', { mounted: m.mountedCatalog })
    const scopeDesc = m.mountedCatalog.find(d => d.descriptors?.some(x => x.service === 'codexCliModelScope'))
    const scopeMethod = scopeDesc?.descriptors?.find(x => x.service === 'codexCliModelScope')
    check(scopeMethod?.method === 'save' && scopeMethod?.namespace === 'codexCliModelScope' && scopeMethod?.parameters?.length === 1
      && scopeMethod?.parameters?.[0]?.name === 'request' && scopeMethod?.cancellation?.parameter === 'signal',
    'production client mounts the narrow owner-only model scope save descriptor', { mounted: m.mountedCatalog })
    check(reads >= 1 && m.byLabel('启用模型 a')?.disabled === false && m.byLabel('启用模型 b')?.disabled === false,
      'RemoteResult ok/value is unwrapped into live trusted React view', { reads })
    check(modelsFace.calls === 0 && m.byLabel('启用模型 cached-ghost') === null,
      'legacy public models.catalog is never called and old localStorage catalogue rows are not displayed', { publicCalls: modelsFace.calls })
    await m.click(m.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
    check(settings.ops.length === 1 && JSON.stringify(settings.value.models) === '[]', 'production mounted face supports [a] enable b -> one [] write', { ops: settings.ops, models: settings.value.models })
    // External settings event must use live Remote only, never old public loader/cache.
    m.emit('settings/document-updated', 'llm-codex-cli', 2); await act(async () => { await new Promise(r => setTimeout(r, 50)) })
    check(modelsFace.calls === 0, 'external settings update does not reach legacy public catalogue path', { calls: modelsFace.calls })
  } finally { await m.cleanup() }
  {
    const s2 = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a', 'ghost'] })
    const m2 = await mount({ settings: s2, catalogFace: face, settle: 60 })
    try {
      await m2.click(m2.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(s2.ops.length === 1 && JSON.stringify(s2.value.models) === '["a","ghost","b"]', '[a,ghost] enable b keeps explicit restriction and never normalizes []', { models: s2.value.models })
    } finally { await m2.cleanup() }
  }
  {
    const s3 = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: [], user: { models: [] } })
    const m3 = await mount({ settings: s3, catalogFace: face, settle: 60 })
    try {
      await m3.click(m3.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(s3.ops.length === 1 && JSON.stringify(s3.value.models) === '["a"]', '[] disable b with complete V={a,b} writes explicit [a] once', { ops: s3.ops, models: s3.value.models })
    } finally { await m3.cleanup() }
  }
})

await test('8R-B stale proof race, reverse [] disable and missing-inject isolation', async () => {
  const complete = { protocolVersion: 1, snapshot: { instanceId: 'i-race', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'B', efforts: ['low'], defaultEffort: 'low' }] } }
  for (const [label, initial, expectedModels] of [['[a] enable b', ['a'], '[]'], ['[] disable b', [], '["a"]']]) {
    let releaseProof; let proofStarted; const proofGate = new Promise(r => { releaseProof = r })
    let reads = 0
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: initial, ...(initial.length === 0 ? { user: { models: [] } } : {}) })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete
      if (reads === 2) { proofStarted?.(); await proofGate; return complete }
      return complete
    }
    let markProof; const started = new Promise(r => { markProof = r }); proofStarted = markProof
    const m = await mount({ settings, readCatalog, settle: 60 })
    try {
      await m.click(m.byLabel('启用模型 b')); await started
      const btn = m.buttonsByText('获取可用模型')[0]
      await m.click(btn); await act(async () => { await new Promise(r => setTimeout(r, 40)) })
      await act(async () => { releaseProof(); await new Promise(r => setTimeout(r, 60)) })
      check(reads === 2 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === expectedModels && m.byLabel('启用模型 a')?.disabled === false,
        `${label}: same-context refresh joins pending write proof and completes one write`, { reads, ops: settings.ops.length, models: settings.value.models, disabled: m.byLabel('启用模型 a')?.disabled })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    const modelsFace = new FakeModels({ groups: [{ id: 'codex-cli-work', models: [{ id: 'cached-ghost' }] }] })
    const m = await mount({ settings, models: modelsFace, mountOnly: true, seedStorage: { 'dsh-codexcli.catalogue.v2:codex-cli-work|/old': JSON.stringify(['cached-ghost']) }, settle: 80 })
    try {
      check(modelsFace.calls === 0 && m.byLabel('启用模型 cached-ghost') === null && m.byLabel('启用模型 a')?.disabled === true,
        'missing ctx.inject with real client mount never falls back to public catalogue/cache; switches stay read-only', { calls: modelsFace.calls, ghost: m.byLabel('启用模型 cached-ghost') !== null })
    } finally { await m.cleanup() }
  }
})
await test('8R-B 21-page truncated catalogue blocks both conversion directions', async () => {
  const truncated = { protocolVersion: 1, snapshot: { instanceId: 'i-trunc', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'partial', complete: false, fresh: true, visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'B', efforts: ['low'], defaultEffort: 'low' }] } }
  for (const [label, initial, user] of [['enable b from [a]', ['a'], undefined], ['disable b from []', [], { models: [] }]]) {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: initial, ...(user ? { user } : {}) })
    const m = await mount({ settings, readCatalog: async () => truncated, settle: 60 })
    try {
      check(settings.ops.length === 0 && m.byLabel('启用模型 b')?.disabled === true,
        `21st-page truncation ${label}: initial read writes zero and switches stay disabled`, { ops: settings.ops.length })
      const btn = m.buttonsByText('获取可用模型')[0]
      if (btn?.disabled === false) await m.click(btn)
      await act(async () => { await new Promise(r => setTimeout(r, 40)) })
      check(settings.ops.length === 0 && JSON.stringify(settings.value.models) === JSON.stringify(initial),
        `21st-page truncation ${label}: re-read performs zero conversion writes`, { ops: settings.ops, models: settings.value.models })
    } finally { await m.cleanup() }
  }
})
await test('8R-B 05c first-read and disconnect late packet isolation', async () => {
  const complete = { protocolVersion: 1, snapshot: { instanceId: 'i-05c', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }] } }
  for (const [label, settings] of [
    ['no override [a]', new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'], user: {} })],
    ['explicit override []', new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: [], user: { models: [] } })],
    ['shared layer [a]', new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'], user: {} })],
  ]) {
    const m = await mount({ settings, readCatalog: async () => complete, settle: 70 })
    try {
      check(settings.ops.length === 0 && window.localStorage.length === 0 && m.byLabel('启用模型 a')?.disabled === false,
        `05c ${label}: first live read performs zero config/marker writes and no local catalogue cache`, { ops: settings.ops.length, storage: window.localStorage.length })
    } finally { await m.cleanup() }
  }
  {
    let releaseOld; const oldGate = new Promise(r => { releaseOld = r })
    let reads = 0
    const partialOld = { protocolVersion: 1, snapshot: { ...complete.snapshot, status: 'partial', complete: false, snapshotGeneration: 1 } }
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    const m = await mount({ settings, readCatalog: async () => {
      reads += 1
      if (reads === 1) return complete
      if (reads === 2) { await oldGate; return partialOld }
      return complete // new session read after reconnect
    }, settle: 60 })
    try {
      const btn = m.buttonsByText('获取可用模型')[0]
      await m.click(btn); // starts second read pending
      await act(async () => { m.emit('connection/reset'); await new Promise(r => setTimeout(r, 80)) })
      await act(async () => { releaseOld(); await new Promise(r => setTimeout(r, 50)) })
      check(reads >= 3 && settings.ops.length === 0 && m.byLabel('启用模型 a')?.disabled === false,
        'disconnect reset rejects late partial reply from old connection; new session complete view remains usable with zero writes', { reads, ops: settings.ops.length, disabled: m.byLabel('启用模型 a')?.disabled })
    } finally { await m.cleanup() }
  }
})
await test('8R-B stale display read does not wedge busy and ModelCatalog 21st page UI', async () => {
  const { ModelCatalog } = await import('../../lib/catalog.js')
  const row = id => ({ id, model: id, displayName: id, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' })
  const pages = { '': { data: [row('a'), row('b')], nextCursor: 'c1' } }
  for (let i = 2; i <= 20; i += 1) pages[`c${i - 1}`] = { data: [], nextCursor: i === 20 ? 'c20' : `c${i}` }
  pages.c20 = { data: [row('c')], nextCursor: null }
  const calls = []
  const srv = { running: true, async request(method, params) { calls.push(params.cursor ?? ''); return structuredClone(pages[params.cursor ?? '']) } }
  const catalog = new ModelCatalog(() => ({ instanceId: 'inst-real-page', configuredBin: 'codex', sourceEpoch: 1, server: srv, routes: [{ provider: 'codex-cli-work', mode: 'chat' }] }), () => 60_000, { sharedBudgetMs: () => 5000, defaultWaitMs: () => 5000 })
  await catalog.refresh()
  const snap = catalog.snapshot()
  const dto = { protocolVersion: 1, snapshot: { instanceId: snap.instanceId, sourceEpoch: snap.sourceEpoch, snapshotGeneration: snap.snapshotGeneration, routes: snap.routes, status: snap.status, complete: snap.complete, fresh: true, visibleRows: snap.visibleRows.map(r => ({ id: r.id, name: r.name, efforts: [...r.efforts], defaultEffort: r.defaultEffort })) } }
  check(calls.length === 20 && snap.status === 'partial' && !snap.visibleRows.some(r => r.id === 'c'),
    'real ModelCatalog 21-page fixture yields partial after exactly 20 RPCs without reading visible c', { calls: calls.length, status: snap.status })
  for (const [label, settings] of [
    ['[a] enable b', new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })],
    ['[] disable b', new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: [], user: { models: [] } })],
  ]) {
    const m = await mount({ settings, readCatalog: async () => dto, settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 40)) })
      check(settings.ops.length === 0 && m.byLabel('启用模型 b')?.disabled === true, `real 21-page partial UI ${label} produces zero writes`, { ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
  // Busy cleanup: pending display read loses to a model proof read; after release button must recover.
  {
    let releaseDisplay; const gateDisplay = new Promise(r => { releaseDisplay = r })
    let reads = 0
    const complete = { protocolVersion: 1, snapshot: { ...dto.snapshot, instanceId: 'i-busy', status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'b', efforts: ['low'], defaultEffort: 'low' }] } }
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete
      if (reads === 2) { await gateDisplay; return complete }
      return complete
    }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      const btn = () => m.buttonsByText('获取可用模型')[0]
      await m.click(btn()) // read 2 pending
      await m.click(m.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 60)) }) // proof read 3
      releaseDisplay(); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(btn()?.disabled === false && btn()?.getAttribute('aria-busy') === null,
        'stale display read released after newer proof read does not wedge fetch button busy', { reads, busy: btn()?.getAttribute('aria-busy'), disabled: btn()?.disabled })
      const before = reads
      await m.click(btn()); await act(async () => { await new Promise(r => setTimeout(r, 40)) })
      check(reads > before && btn()?.disabled === false, 'after stale display release a new read can start and finish', { reads, before })
    } finally { await m.cleanup() }
  }
})
await test('8R-B query permission separate from trusted conversion (partial recovery and TTL expiry)', async () => {
  const mk = (status, complete, gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-query', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status, complete, fresh: true, visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'B', efforts: ['low'], defaultEffort: 'low' }] } })
  {
    let reads = 0
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    const m = await mount({ settings, readCatalog: async () => { reads += 1; return reads === 1 ? mk('partial', false, 1) : mk('ready', true, 2) }, settle: 70 })
    try {
      const btn = m.buttonsByText('获取可用模型')[0]
      check(reads === 1 && btn?.disabled === false && m.byLabel('启用模型 a')?.disabled === true, 'initial partial still allows Remote re-read while switches stay read-only', { reads, disabled: btn?.disabled })
      const before = reads
      await m.click(btn); await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(reads === before + 1 && settings.ops.length === 0 && m.byLabel('启用模型 a')?.disabled === false,
        'partial -> ready re-read increases reads, enables trusted switches and performs zero config writes', { reads, ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
  {
    let reads = 0; let releaseSecond; const secondGate = new Promise(r => { releaseSecond = r })
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    const m = await mount({ settings, readCatalog: async () => { reads += 1; if (reads === 2) await secondGate; return mk('ready', true, reads) }, settle: 70 })
    try {
      const btn = () => m.buttonsByText('获取可用模型')[0]
      await act(async () => { await new Promise(r => setTimeout(r, 4_600)) })
      await m.click(btn()) // read 2 pending just before TTL expiry
      await act(async () => { await new Promise(r => setTimeout(r, 650)) })
      await act(async () => { releaseSecond(); await new Promise(r => setTimeout(r, 60)) })
      check(reads === 2 && btn()?.disabled === false && btn()?.getAttribute('aria-busy') === null,
        'TTL expiry while display read pending discards old proof and leaves fetch button available', { reads, disabled: btn()?.disabled, busy: btn()?.getAttribute('aria-busy') })
      await m.click(btn()); await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(reads === 3 && settings.ops.length === 0 && btn()?.disabled === false,
        'after TTL-expired read, another click starts and completes a new read with zero writes', { reads, ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
})
await test('Step 9 06c UI: historical gone ids are unconfirmed and removable after enabling a real model', async () => {
  const view = { protocolVersion: 1, snapshot: { instanceId: 'i-06c', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'B', efforts: ['low'], defaultEffort: 'low' }] } }
  const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['gone1', 'gone2'] })
  const m = await mount({ settings, readCatalog: async () => view, settle: 70 })
  try {
    const gone1 = m.byLabel('启用模型 gone1'); const gone2 = m.byLabel('启用模型 gone2')
    check(gone1 !== null && gone2 !== null && gone1.getAttribute('title') === '当前不可用' && gone1.disabled === false,
      'historical gone ids render marked unavailable but remain actionable')
    await m.click(gone1); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
    check(settings.ops.length === 0 && m.query('[data-dsh-cx-alert]')?.textContent.includes('请先启用一个当前可用模型'),
      'removing history with empty confirmed intersection asks to enable a real model, not last-model', { err: m.query('[data-dsh-cx-alert]')?.textContent })
    await m.click(m.byLabel('启用模型 a')); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
    check(JSON.stringify(settings.value.models) === '["gone1","gone2","a"]' && settings.ops.length === 1, 'enabling real a preserves historical ids explicitly')
    await m.click(m.byLabel('启用模型 gone1')); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
    check(JSON.stringify(settings.value.models) === '["gone2","a"]' && settings.ops.length === 2, 'remove first historical id once real a is present')
    await m.click(m.byLabel('启用模型 gone2')); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
    check(JSON.stringify(settings.value.models) === '["a"]' && settings.ops.length === 3 && settings.ops.every(o => JSON.stringify(o.ops) !== JSON.stringify([{ op: 'set', path: ['models'], value: [] }])),
      'final historical removal leaves [a] and never auto-normalizes []')
  } finally { await m.cleanup() }
})
await test('Step 9 06c: partial snapshot labels history unconfirmed not unavailable', async () => {
  const partial = { protocolVersion: 1, snapshot: { instanceId: 'i-06c-p', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'partial', complete: false, fresh: true, visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }] } }
  const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['gone1'] })
  const m = await mount({ settings, readCatalog: async () => partial, settle: 70 })
  try {
    const gone = m.byLabel('启用模型 gone1')
    const descId = gone?.getAttribute('aria-describedby') ?? ''
    const desc = m.container.querySelector(`[id="${descId}"]`)?.textContent ?? ''
    check(gone?.getAttribute('title') === '未确认' && desc === '未确认',
      'partial snapshot historical id is labelled unconfirmed rather than confirmed unavailable', { title: gone?.getAttribute('title'), desc })
  } finally { await m.cleanup() }
})
await test('Step 10 06d first-load retry and 06e duplicate canonicalization', async () => {
  {
    const settings = new FakeSettings({ models: ['a'], refreshToken: 7 })
    const original = settings.describe.bind(settings); let fail = true
    settings.describe = async () => { if (fail) { fail = false; return { ok: false, error: { code: 'gateway/internal', message: 'temporary' } } } return await original() }
    const m = await mount({ settings, settle: 50 })
    try {
      const retry = m.query('[data-dsh-cx-start-retry]')
      check(retry !== null && retry.tagName === 'BUTTON' && m.text().includes('读取设置失败'), 'first-load failure renders focusable retry button', { tag: retry?.tagName })
      await m.click(retry); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(m.query('[data-dsh-cx-start-retry]') === null && m.text().includes('Codex CLI') && m.text().includes('启用模型') === false && m.byLabel('启用模型 a') !== null,
        'same-connection retry recovers full settings view with zero writes', { ops: settings.ops.length })
      check(settings.ops.length === 0, 'first-load retry performs zero config writes', { ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
  const view = ids => ({ protocolVersion: 1, snapshot: { instanceId: 'i-06e', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id, efforts: ['low'], defaultEffort: 'low' })) } })
  for (const [label, models, ids, expect] of [
    ['[a,a] V={a,b} enable b', ['a', 'a'], ['a', 'b'], '[]'],
    ['[a,a] V={a,b,c} enable b', ['a', 'a'], ['a', 'b', 'c'], '["a","b"]'],
  ]) {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models })
    const m = await mount({ settings, readCatalog: async () => view(ids), settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(settings.ops.length === 1 && JSON.stringify(settings.value.models) === expect, `06e ${label} writes canonical target once`, { ops: settings.ops, model: settings.value.models })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a', 'b', 'a'] })
    const m = await mount({ settings, readCatalog: async () => view(['a', 'b']), settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(settings.ops.length === 1 && JSON.stringify(settings.value.models) === '["a"]', '06e [a,b,a] disable b writes canonical [a]', { ops: settings.ops, model: settings.value.models })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a', ''] })
    const m = await mount({ settings, readCatalog: async () => view(['a', 'b']), settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b')); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
      check(settings.ops.length === 0, '06e illegal/blank legacy id causes zero write when enabling b', { ops: settings.ops })
    } finally { await m.cleanup() }
  }
})
await test('Step 10 05c CLI clear writes explicit empty PATH override and restore inherited uses unset', async () => {
  const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'], cli: '/old' })
  const m = await mount({ settings, readCatalog: async () => ({ protocolVersion: 1, snapshot: { instanceId: 'i-cli', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }] } }), settle: 70 })
  try {
    const input = m.byLabel('codex 可执行文件')
    await m.type(input, ''); await m.key(input, 'Enter'); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
    check(settings.ops.length === 1 && JSON.stringify(settings.ops[0].ops) === JSON.stringify([{ op: 'set', path: ['codexBin'], value: '' }]) && settings.value.codexBin === '',
      'clearing CLI and pressing Enter writes explicit set codexBin="" for PATH', { ops: settings.ops, value: settings.value.codexBin })
    await m.blur(input); await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    check(settings.ops.length === 1, 'blur after Enter does not duplicate CLI clear')
    const restore = m.query('[data-dsh-cx-cli-restore]')
    check(restore !== null && restore.disabled === false, 'restore inherited action is available')
    await m.click(restore); await act(async () => { await new Promise(r => setTimeout(r, 60)) })
    check(settings.ops.length === 2 && JSON.stringify(settings.ops[1].ops) === JSON.stringify([{ op: 'unset', path: ['codexBin'] }]) && settings.value.codexBin === undefined,
      'restore inherited explicitly writes unset codexBin', { ops: settings.ops })
  } finally { await m.cleanup() }
})
await test('Step 10 06d double click and event storm coalesce start', async () => {
  const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
  let calls = 0; let release; const gate = new Promise(r => { release = r })
  settings.describe = async () => { calls += 1; if (calls === 1) return { ok: false, error: { code: 'gateway/internal' } }; await gate; return { ok: true, value: settings.view() } }
  const m = await mount({ settings, settle: 50 })
  try {
    const retry = m.query('[data-dsh-cx-start-retry]')
    await act(async () => { retry.click(); retry.click(); m.emit('settings/document-updated', NS, 2); m.emit('settings/document-updated', NS, 3) })
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    check(calls === 2, 'double click plus event storm starts exactly one describe request', { calls })
    await act(async () => { release(); await new Promise(r => setTimeout(r, 70)) })
    check(m.query('[data-dsh-cx-start-retry]') === null && settings.ops.length === 0 && calls <= 3, 'coalesced retry recovers and queued event pull runs at most once', { calls, ops: settings.ops.length })
  } finally { await m.cleanup() }
})
await test('Step 10 06d persistent failure retries only on explicit user action', async () => {
  const settings = new FakeSettings({ models: ['a'] })
  let calls = 0
  settings.describe = async () => { calls += 1; return { ok: false, error: { code: 'gateway/internal', message: 'still down' } } }
  const m = await mount({ settings, settle: 50 })
  try {
    await m.tick(120)
    check(calls === 1, 'persistent failure does not auto-retry or spin', { calls })
    const retry = m.query('[data-dsh-cx-start-retry]')
    await m.click(retry); await act(async () => { await new Promise(r => setTimeout(r, 40)) })
    check(calls === 2 && m.query('[data-dsh-cx-start-retry]') !== null && settings.ops.length === 0, 'explicit retry during persistent failure tries once and keeps retry button', { calls, ops: settings.ops.length })
  } finally { await m.cleanup() }
})
await test('Step 10 06e null/non-array/invalid models are rejected before edit/proof', async () => {
  const view = { protocolVersion: 1, snapshot: { instanceId: 'i-06e-inv', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'b', efforts: ['low'], defaultEffort: 'low' }] } }
  for (const [label, value] of [['null', null], ['string', 'a'], ['array-null', ['a', null]], ['array-blank', ['a', '']], ['array-space', ['a', ' b']]]) {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    settings.value.models = value
    const m = await mount({ settings, readCatalog: async () => view, settle: 70 })
    try {
      const b = m.byLabel('启用模型 b')
      if (b) { await m.click(b); await act(async () => { await new Promise(r => setTimeout(r, 40)) }) }
      check(settings.ops.length === 0, `06e invalid models ${label}: zero writes`, { ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
})
await test('Step 10 06d reconnect during pending retry keeps new session and single event pull', async () => {
  const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
  let calls = 0; let release; const gate = new Promise(r => { release = r })
  settings.describe = async () => { calls += 1; if (calls === 1) return { ok: false, error: { code: 'gateway/internal' } }; if (calls === 2) await gate; return { ok: true, value: settings.view() } }
  const m = await mount({ settings, settle: 50 })
  try {
    await m.click(m.query('[data-dsh-cx-start-retry]')); await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    check(calls === 2, 'retry pending on old connection', { calls })
    await act(async () => { m.emit('connection/reset'); await new Promise(r => setTimeout(r, 70)) })
    check(m.byLabel('启用模型 a') !== null && calls === 3, 'reconnect starts new session describe and recovers', { calls })
    await act(async () => { release(); await new Promise(r => setTimeout(r, 50)) })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 50)) })
    const row = m.byLabel('启用模型 a')
    check(row !== null && row.getAttribute('aria-checked') === 'true' && calls === 4 && settings.ops.length === 0 && markerKeys().length === 0,
      'old retry reply does not overwrite new session; one event causes one pull and zero writes', { calls, ops: settings.ops.length })
  } finally { await m.cleanup() }
})
await test('Step 10 05c sequential CLI writes, restore while pending, unrelated event keeps retry', async () => {
  const live = { protocolVersion: 1, snapshot: { instanceId: 'i-cli-seq', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }] } }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'], cli: '/old' })
    let release; let blocked = false; const gate = new Promise(r => { release = r })
    settings.hook = { mutate: async (self, ns, ops, expected) => { if (!blocked && ops[0]?.path?.[0] === 'codexBin' && ops[0]?.value === '/A') { blocked = true; await gate } return self.doMutate(ns, ops, expected) } }
    const m = await mount({ settings, readCatalog: async () => live, settle: 70 })
    try {
      const input = m.byLabel('codex 可执行文件')
      await m.type(input, '/A'); await m.key(input, 'Enter')
      await m.type(input, '/B'); await m.key(input, 'Enter')
      await act(async () => { release(); await new Promise(r => setTimeout(r, 100)) })
      check(settings.ops.length === 2 && settings.value.codexBin === '/B' && m.query('[data-dsh-cx-alert]')?.textContent === '',
        'sequential CLI /A then /B before delayed ACK advances baseline and ends /B without false conflict', { ops: settings.ops.length, val: settings.value.codexBin, alert: m.query('[data-dsh-cx-alert]')?.textContent })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'], cli: '/old' })
    let release; let blocked = false; const gate = new Promise(r => { release = r })
    settings.hook = { mutate: async (self, ns, ops, expected) => { if (!blocked && ops[0]?.path?.[0] === 'codexBin' && ops[0]?.value === '/A') { blocked = true; await gate } return self.doMutate(ns, ops, expected) } }
    const m = await mount({ settings, readCatalog: async () => live, settle: 70 })
    try {
      const input = m.byLabel('codex 可执行文件')
      await m.type(input, '/A'); await m.key(input, 'Enter')
      const restore = m.query('[data-dsh-cx-cli-restore]')
      await m.click(restore)
      await act(async () => { release(); await new Promise(r => setTimeout(r, 100)) })
      check(settings.ops.length === 2 && settings.ops[1].ops[0].op === 'unset' && settings.value.codexBin === undefined && m.query('[data-dsh-cx-alert]')?.textContent === '',
        'restore inherited queued behind pending CLI set executes after ACK without false conflict', { ops: settings.ops, val: settings.value.codexBin })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    settings.hook = { mutate: async () => ({ ok: false, error: { code: 'settings/rejected' } }) }
    const m = await mount({ settings, readCatalog: async () => live, settle: 70 })
    try {
      const input = m.byLabel('codex 可执行文件')
      await m.type(input, '/retry'); await m.key(input, 'Enter'); await act(async () => { await new Promise(r => setTimeout(r, 50)) })
      check(m.buttonsByText('重试').length > 0 || m.query('[data-dsh-cx-alert]')?.textContent.includes('写入被拒绝'), 'rejected CLI creates retryable error')
      settings.external({ injectThirdPartyProfile: true }); await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 50)) })
      check(m.buttonsByText('重试').length > 0 || m.query('[data-dsh-cx-alert]')?.textContent.includes('写入被拒绝'), 'unrelated Profile mutation does not clear CLI retry or error', { alert: m.query('[data-dsh-cx-alert]')?.textContent })
    } finally { await m.cleanup() }
  }
})
await test('Step 10 05c queued CLI/restore rejects external reversion after own ACK', async () => {
  const live = { protocolVersion: 1, snapshot: { instanceId: 'i-cli-ext', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }] } }
  for (const [label, second] of [['/B', 'edit'], ['restore inherited', 'restore']]) {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'], cli: '/old' })
    let release; let blocked = false; const gate = new Promise(r => { release = r })
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      if (!blocked && ops[0]?.path?.[0] === 'codexBin' && ops[0]?.value === '/A') {
        blocked = true; await gate
        const applied = self.doMutate(ns, ops, expected)
        // External writer reverts to explicit empty override at next revision before queued intent validates.
        self.external({ codexBin: '' })
        self.revision += 1
        return applied
      }
      return self.doMutate(ns, ops, expected)
    } }
    const m = await mount({ settings, readCatalog: async () => live, settle: 70 })
    try {
      const input = m.byLabel('codex 可执行文件')
      await m.type(input, '/A'); await m.key(input, 'Enter')
      if (second === 'edit') { await m.type(input, '/B'); await m.key(input, 'Enter') }
      else await m.click(m.query('[data-dsh-cx-cli-restore]'))
      await act(async () => { release(); await new Promise(r => setTimeout(r, 120)) })
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      check(settings.ops.length === 1 && settings.value.codexBin === '' && alert.includes('外部') || alert.includes('冲突') || alert.includes('重新读取'),
        `queued ${label} rejects external reversion after own ACK with zero second write and external-edit`, { ops: settings.ops.length, val: settings.value.codexBin, alert })
    } finally { await m.cleanup() }
  }
})
await test('Step 13 route display follows the current builtin plan, not the marker', async () => {
  const { planRawRouteMigration } = await import('../../lib/route-migration.js')
  const row = (suffix, mode = 'chat') => ({ displayName: 'OpenAI (Codex CLI)' + suffix, mode, tools: false, serviceTier: 'default' })
  const agent = row(' · Agent', 'agent')
  const cwd = { __jsExpr: 'null' }
  for (const [label, raw] of [
    ['inherited v4', { routeDefaultsVersion: 4 }],
    ['v3 with dynamic cwd', { routeDefaultsVersion: 3, cwd, routes: { 'codex-cli-work': row(' · Work'), 'codex-cli-agent': agent } }],
    ['v2 with extra route', { routeDefaultsVersion: 2, routes: { 'codex-cli-chat': row(' · Chat'), 'codex-cli-agent': agent, extra: row(' · Other') } }],
  ]) {
    const settings = new FakeSettings({ routes: raw.routes ?? {}, models: ['a'] })
    Object.assign(settings.value, { routeDefaultsVersion: raw.routeDefaultsVersion, disabledDefaultRoutes: [] })
    const plan = () => planRawRouteMigration({ rawConfig: raw, effectiveConfig: settings.value, layerProven: false, targetLayer: 'unknown' })
    const initial = plan()
    check(initial.builtin && (!raw.cwd || initial.persistence.reason === 'dynamic-raw-config'), label + ': runtime ownership from raw + effective plan')
    // Registration is fixed for the lifetime of this mount, not recalculated on edits.
    const registered = Object.entries(initial.runtimeRoutes).map(([provider, r]) => ({
      provider, mode: r.mode, displayName: r.displayName, ...(provider === 'codex-cli' && initial.builtin ? { builtin: true } : {}),
    }))
    let reads = 0
    const m = await mount({ settings, readCatalog: async () => ({
      protocolVersion: 1, routeState: { registered, rejected: [], builtinPlanned: plan().builtin },
      snapshot: { instanceId: 'route-display', sourceEpoch: 1, snapshotGeneration: ++reads,
        routes: registered.map(({ provider, mode }) => ({ provider, mode })), status: 'ready', complete: true, fresh: true,
        visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }] },
    }) })
    const rows = () => m.all('[data-dsh-cx-runtime]').map(el => [el.dataset.dshCxRuntime, el.textContent])
    const update = async patch => {
      Object.assign(raw, patch)
      settings.external(patch)
      await act(async () => { m.emit('settings/document-updated', NS, settings.revision) })
    }
    try {
      const shown = new Map(rows())
      check(shown.size === registered.length && registered.every(r => shown.get(r.provider) === '当前已注册')
        && m.text().includes('主会话和子会话共用模型目录') && !/未配置路由|待重载|重载后移除/.test(m.text()),
        label + ': only planned rows render as registered', { rows: rows(), removed: m.text().includes('重载后移除') })
      if (!raw.routes) {
        await update({ routes: {}, disabledDefaultRoutes: ['codex-cli'] })
        check(!rows().length && m.text().includes('当前仍运行，重载后移除') && reads === 2,
          'hot disable with unchanged empty effective routes rechecks ownership once', { rows: rows(), reads })
      } else if (raw.cwd) {
        await update({ routes: { ...raw.routes, 'codex-cli-work': row(' · Custom') } })
        check(rows().length === 2 && rows()[0][1].includes('待重载') && m.text().includes(' · Custom')
          && m.text().includes('当前仍运行，重载后移除'), 'customized Work survives same-ID edit after mount', rows())
        await update({ routes: { 'codex-cli': row('') } })
        check(rows()[0]?.[1].includes('待重载') && !m.text().includes('主会话和子会话共用模型目录'),
          'same-name v3 collision cannot borrow builtin status', rows())
        await update({ routes: {} })
        check(!rows().length && m.text().includes('当前仍运行，重载后移除'), 'explicit v3 empty table does not inherit', rows())
      }
      check(settings.ops.length === 0, label + ': display never writes settings')
    } finally { await m.cleanup() }
  }
})
await test('Step 13 routeState runtime status and mode-aware help', async () => {
  const mkView = routeState => ({ protocolVersion: 1, ...(routeState === undefined ? {} : { routeState }), snapshot: { instanceId: 'i-13', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }, { provider: 'old-extra', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }] } })
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Configured Work', mode: 'agent' }, 'codex-cli-agent': { displayName: 'Agent', mode: 'chat' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => mkView({ registered: [{ provider: 'codex-cli-work', displayName: 'Running Work', mode: 'chat' }, { provider: 'old-extra', displayName: 'Old Extra', mode: 'chat' }], rejected: [{ provider: 'codex-cli-agent', reason: 'reserved-agent-mode' }] }), settle: 80 })
    try {
      const w = m.query('[data-dsh-cx-runtime="codex-cli-work"]')?.textContent ?? ''
      const a = m.query('[data-dsh-cx-runtime="codex-cli-agent"]')?.textContent ?? ''
      check(w.includes('待重载') && w.includes('Running Work') && w.includes('chat'), 'configured/displayName-mode mismatch shows pending with actual running evidence', JSON.stringify({ w }))
      check(a.includes('未注册') && a.includes('reserved-agent-mode'), 'rejected reserved agent shows fixed rejection reason', JSON.stringify({ a }))
      check(m.text().includes('Old Extra') && m.text().includes('当前仍运行，重载后移除'), 'registered route removed from config is shown as still running until reload')
      check(m.text().includes('仅委派 · 不发布普通模型目录') && !m.text().includes('普通会话可直接选择 · 可使用 Codex 原生工具'), 'Work explicit agent uses delegation help, not ordinary-chat help')
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => mkView(undefined), settle: 80 })
    try {
      const w = m.query('[data-dsh-cx-runtime="codex-cli-work"]')?.textContent ?? ''
      check(w.includes('无法核验当前运行状态'), 'missing routeState metadata is shown as unverified, not inferred from config', JSON.stringify({ w }))
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => ({ ...mkView({ registered: [{ provider: 'codex-cli-work', displayName: 'Work', mode: 'chat' }], rejected: [] }), snapshot: { ...mkView({ registered: [], rejected: [] }).snapshot, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }] } }), settle: 80 })
    try {
      const w = m.query('[data-dsh-cx-runtime="codex-cli-work"]')?.textContent ?? ''
      check(w === '当前已注册' && m.text().includes('普通会话可直接选择'), 'matching registered chat shows current registered and ordinary-chat help', JSON.stringify({ w }))
    } finally { await m.cleanup() }
  }
})
await test('Step 13 rejected legacy chat beats alias and running Work is alias not removed', async () => {
  const view = (routeState, routes) => ({ protocolVersion: 1, routeState, snapshot: { instanceId: 'i-13b', sourceEpoch: 1, snapshotGeneration: 1, routes, status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }] } })
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-chat': { displayName: 'Legacy Chat', mode: 'chat' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => view({ registered: [{ provider: 'codex-cli-work', displayName: 'Running Work', mode: 'chat' }], rejected: [] }, [{ provider: 'codex-cli-work', mode: 'chat' }]), settle: 80 })
    try {
      const w = m.query('[data-dsh-cx-runtime="codex-cli-chat"]')?.textContent ?? ''
      check(w.includes('运行时按 Work 映射已注册') && !m.text().includes('当前仍运行，重载后移除'), 'legacy chat mapped to Work shows alias and Work is not listed as removed', JSON.stringify({ w }))
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-chat': { displayName: 'Legacy Chat', mode: 'chat' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => view({ registered: [{ provider: 'codex-cli-work', displayName: 'Running Work', mode: 'chat' }], rejected: [{ provider: 'codex-cli-chat', reason: 'legacy-route-conflict' }] }, [{ provider: 'codex-cli-work', mode: 'chat' }]), settle: 80 })
    try {
      const w = m.query('[data-dsh-cx-runtime="codex-cli-chat"]')?.textContent ?? ''
      check(w.includes('未注册') && w.includes('legacy-route-conflict') && !w.includes('映射已注册'), 'rejected legacy chat is not mislabeled as Work alias', JSON.stringify({ w }))
    } finally { await m.cleanup() }
  }
})
await test('Step 13 rename shows still-running Work and reserved Agent omitted mode stays registered', async () => {
  const mk = (registered, rejected, routes) => ({ protocolVersion: 1, routeState: { registered, rejected }, snapshot: { instanceId: 'i-13c', sourceEpoch: 1, snapshotGeneration: 1, routes, status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }] } })
  for (const builtin of [true, false]) {
    const row = { displayName: 'OpenAI (Codex CLI)', mode: 'chat' }
    const settings = new FakeSettings({ routes: { 'codex-cli': row }, models: ['a'], refreshToken: 1 })
    const registered = { provider: 'codex-cli', ...row, ...(builtin ? { builtin: true } : {}) }
    const m = await mount({ settings, readCatalog: async () => mk([registered], [], [{ provider: 'codex-cli', mode: 'chat' }]), settle: 80 })
    try {
      check(m.query('[data-dsh-cx-runtime="codex-cli"]')?.textContent === '当前已注册'
        && m.text().includes('主会话和子会话共用模型目录') === builtin,
      'v4 unified help requires registered ownership, not the provider name: ' + builtin)
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'my-custom-route': { displayName: 'Custom', mode: 'chat' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => mk([{ provider: 'codex-cli-work', displayName: 'Work', mode: 'chat' }], [], [{ provider: 'codex-cli-work', mode: 'chat' }]), settle: 80 })
    try {
      check((m.query('[data-dsh-cx-runtime="my-custom-route"]')?.textContent ?? '').includes('待重载') && m.text().includes('Work') && m.text().includes('当前仍运行，重载后移除'), 'renamed config keeps actual Work visible as running-until-reload')
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-agent': { displayName: 'Agent' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => mk([{ provider: 'codex-cli-agent', displayName: 'Agent', mode: 'agent' }], [], [{ provider: 'codex-cli-agent', mode: 'agent' }]), settle: 80 })
    try {
      const t = m.query('[data-dsh-cx-runtime="codex-cli-agent"]')?.textContent ?? ''
      check(t === '当前已注册' && m.text().includes('旧版委派路由') && !m.text().includes('固定工具不会自动使用'), 'B6 reserved Agent omitted mode defaults to agent only when mode is undefined', JSON.stringify({ t }))
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-agent': { displayName: 'Agent', mode: 'chat' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => mk([{ provider: 'codex-cli-agent', displayName: 'Agent', mode: 'agent' }], [], [{ provider: 'codex-cli-agent', mode: 'agent' }]), settle: 80 })
    try {
      const t = m.query('[data-dsh-cx-runtime="codex-cli-agent"]')?.textContent ?? ''
      check(t.includes('待重载') && t.includes('Agent / agent') && !t.includes('当前已注册'), 'B6 explicit chat with prior agent registration renders pending with actual runtime, not current registered', JSON.stringify({ t }))
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-agent': { displayName: 'Agent', mode: 'chat' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => mk([], [{ provider: 'codex-cli-agent', reason: 'reserved-agent-mode' }], []), settle: 80 })
    try {
      const t = m.query('[data-dsh-cx-runtime="codex-cli-agent"]')?.textContent ?? ''
      check(t.includes('未注册') && t.includes('reserved-agent-mode'), 'B6 explicit chat reserved Agent is rejected as illegal once runtime reflects it', JSON.stringify({ t }))
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-agent': { displayName: 'Agent', mode: 'agent' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => mk([{ provider: 'codex-cli-agent', displayName: 'Agent', mode: 'agent' }], [], [{ provider: 'codex-cli-agent', mode: 'agent' }]), settle: 80 })
    try {
      const t = m.query('[data-dsh-cx-runtime="codex-cli-agent"]')?.textContent ?? ''
      check(t === '当前已注册', 'B6 explicit agent matching actual registration shows current registered', JSON.stringify({ t }))
    } finally { await m.cleanup() }
  }
})
await test('Step 13 model note uses actual registered set when routeState exists', async () => {
  const view = (registered, rejected, routes) => ({ protocolVersion: 1, routeState: { registered, rejected }, snapshot: { instanceId: 'i-13d', sourceEpoch: 1, snapshotGeneration: 1, routes, status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }] } })
  {
    const settings = new FakeSettings({ routes: {}, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => view([{ provider: 'codex-cli-work', displayName: 'Work', mode: 'chat' }], [], [{ provider: 'codex-cli-work', mode: 'chat' }]), settle: 80 })
    try {
      const text = m.text()
      check(!text.includes('当前没有配置任何路由') && !text.includes('仅注册委派路由'), 'empty config with running Work is not mislabeled as no-routes or delegation-only', text.slice(0, 200))
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes: { 'codex-cli-agent': { displayName: 'Agent', mode: 'chat' } }, models: ['a'], refreshToken: 1 })
    const m = await mount({ settings, readCatalog: async () => view([], [{ provider: 'codex-cli-agent', reason: 'reserved-agent-mode' }], []), settle: 80 })
    try {
      const text = m.text()
      check(text.includes('当前实例没有已注册路由') && !text.includes('仅注册委派路由'), 'all-rejected config with zero actual registration reports no registered routes', text.slice(0, 240))
    } finally { await m.cleanup() }
  }
})
await test('B1 model pending locks switches and repeated activation keeps one explicit write', async () => {
  const mk = (rows = ['a', 'b'], epoch = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b1', sourceEpoch: epoch, snapshotGeneration: epoch, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: rows.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  let rows = ['a', 'b']
  const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a', 'b'] })
  let release; const gate = new Promise(r => { release = r }); let held = false
  settings.hook = { mutate: async (self, ns, ops, expected) => {
    if (!held) { held = true; await gate }
    return self.doMutate(ns, ops, expected)
  } }
  const m = await mount({ settings, readCatalog: async () => mk(rows), settle: 70 })
  try {
    const b = () => m.byLabel('启用模型 b')
    check(b()?.disabled === false && b()?.getAttribute('aria-checked') === 'true', 'B1 initial complete catalogue enables explicit model switches')
    await m.click(b())
    await m.tick(25)
    check(settings.ops.length === 1 && JSON.stringify(settings.ops[0].ops[0]) === JSON.stringify({ op: 'set', path: ['models'], value: ['a'] }),
      'B1 first click on ON b queues one explicit [a] write', { ops: settings.ops })
    check(b()?.getAttribute('aria-checked') === 'true' && b()?.disabled === true,
      'B1 pending switch keeps painted ON state while disabled until ACK', { disabled: b()?.disabled, checked: b()?.getAttribute('aria-checked') })
    await m.click(b())
    await m.tick(20)
    check(settings.ops.length === 1, 'B1 second activation of still-ON b never queues a [] normalization', { ops: settings.ops })
    await act(async () => { release(); await new Promise(r => setTimeout(r, 90)) })
    check(settings.ops.length === 1 && settings.value.models.join() === 'a' && b()?.disabled === false && b()?.getAttribute('aria-checked') === 'false',
      'B1 after ACK repeated click produced only [a] and the row now paints OFF', { ops: settings.ops, models: settings.value.models, disabled: b()?.disabled })
    rows = ['a', 'b', 'c']
    await m.click(m.query('[data-dsh-cx-refresh]'))
    await m.tick(80)
    check(settings.ops.length === 1 && m.byLabel('启用模型 c')?.getAttribute('aria-checked') === 'false' && m.byLabel('启用模型 c')?.disabled === false,
      'B1 newly available c stays explicitly OFF and does not auto-enable after the settled [a]', { ops: settings.ops.length, c: m.byLabel('启用模型 c')?.getAttribute('aria-checked') })
    await m.click(b())
    await m.tick(80)
    check(settings.ops.length === 2 && JSON.stringify(settings.value.models) === JSON.stringify(['a', 'b']) && b()?.getAttribute('aria-checked') === 'true',
      'B1 after seeing OFF with catalogue a,b,c, explicitly enabling b writes explicit [a,b] once, never auto-all', { ops: settings.ops, models: settings.value.models })
  } finally { await m.cleanup() }
  {
    const rows2 = ['a', 'b']
    const settings2 = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a'] })
    let release2; const gate2 = new Promise(r => { release2 = r }); let held2 = false
    settings2.hook = { mutate: async (self, ns, ops, expected) => {
      if (!held2) { held2 = true; await gate2 }
      return self.doMutate(ns, ops, expected)
    } }
    const m2 = await mount({ settings: settings2, readCatalog: async () => mk(rows2), settle: 70 })
    try {
      const b2 = m2.byLabel('启用模型 b')
      check(b2?.getAttribute('aria-checked') === 'false' && b2?.disabled === false, 'B1 legal full-enable starts from OFF b')
      await m2.click(b2); await m2.tick(20)
      check(settings2.ops.length === 1 && JSON.stringify(settings2.ops[0].ops[0].value) === '[]', 'B1 OFF b enable queues canonical [] with proof')
      await m2.click(b2); await m2.tick(20)
      check(settings2.ops.length === 1, 'B1 repeated activation while full-enable pending adds no second write')
      await act(async () => { release2(); await new Promise(r => setTimeout(r, 80)) })
      check(settings2.ops.length === 1 && JSON.stringify(settings2.value.models) === '[]', 'B1 legal full-enable settles [] exactly once')
    } finally { await m2.cleanup() }
  }
})
await test('B4 CLI/route/token context changes revoke pending live reads and old replies never unlock', async () => {
  const mk = (provider, ids, epoch) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b4', sourceEpoch: epoch, snapshotGeneration: epoch, routes: [{ provider, mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id, efforts: ['low'], defaultEffort: 'low' })) } })
  for (const kind of ['cli', 'route', 'token']) {
    let reads = 0, releaseOld, releaseNew
    const oldGate = new Promise(r => { releaseOld = r })
    const newGate = new Promise(r => { releaseNew = r })
    const newProvider = kind === 'route' ? 'codex-cli-other' : 'codex-cli-work'
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['x'], cli: '/old', refreshToken: 0 })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) { await oldGate; return mk('codex-cli-work', ['a', 'b'], 1) }
      if (reads === 2) { await newGate; return mk(newProvider, ['x', 'y', 'z'], 2) }
      return mk(newProvider, ['x', 'y', 'z'], 2)
    }
    const m = await mount({ settings, readCatalog, settle: 55 })
    try {
      check(reads === 1 && m.byLabel('启用模型 x')?.disabled === true, `B4 ${kind}: initial pending read leaves switches disabled`)
      if (kind === 'cli') settings.external({ codexBin: '/new' })
      if (kind === 'route') settings.external({ routes: { 'codex-cli-other': { displayName: 'Other', mode: 'chat' } } })
      if (kind === 'token') settings.external({ refreshToken: 1 })
      await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 60)) })
      check(reads === 2 && m.byLabel('启用模型 x')?.disabled === true, `B4 ${kind}: context change starts a new-context read and keeps switches locked`, { reads })
      await act(async () => { releaseOld(); await new Promise(r => setTimeout(r, 50)) })
      check(reads === 2 && m.byLabel('启用模型 x')?.disabled === true && m.byLabel('启用模型 a') === null && m.byLabel('启用模型 b') === null,
        `B4 ${kind}: late old-context reply is discarded and never unlocks or adds old rows`, { reads, a: m.byLabel('启用模型 a') !== null, b: m.byLabel('启用模型 b') !== null })
      await act(async () => { releaseNew(); await new Promise(r => setTimeout(r, 80)) })
      check(reads === 2 && m.byLabel('启用模型 x') !== null && m.byLabel('启用模型 y') !== null && m.byLabel('启用模型 y')?.disabled === false && m.byLabel('启用模型 b') === null,
        `B4 ${kind}: new context view unlocks only its own rows after its read completes`, { reads, y: m.byLabel('启用模型 y')?.disabled })
      await m.click(m.byLabel('启用模型 y'))
      await m.tick(90)
      check(reads === 3 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['x', 'y']),
        `B4 ${kind}: write after new context is proof-rechecked and updates only current context`, { reads, ops: settings.ops.length, models: settings.value.models })
    } finally { await m.cleanup() }
  }
  {
    const view = { protocolVersion: 1, snapshot: { instanceId: 'i-b4-control', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'b', efforts: ['low'], defaultEffort: 'low' }] } }
    let reads = 0
    const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a', 'b'] })
    const m = await mount({ settings, readCatalog: async () => { reads += 1; return view }, settle: 70 })
    try {
      settings.external({ injectThirdPartyProfile: true })
      await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 60)) })
      check(reads === 1 && settings.ops.length === 0 && m.byLabel('启用模型 b')?.disabled === false,
        'B4 unrelated same-context external edit neither re-reads nor invalidates model switches', { reads })
      await m.click(m.byLabel('启用模型 a')); await m.tick(80)
      check(settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['b']),
        'B4 ordinary same-context model switch still writes once after unrelated update', { ops: settings.ops, models: settings.value.models })
    } finally { await m.cleanup() }
  }
})
await test('B5 CLI restore separates inherited vs base-value and never reports a base-equal restore as failed', async () => {
  const mk = () => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b5', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'b', efforts: ['low'], defaultEffort: 'low' }] } })
  const routes = { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/base', base: { codexBin: '/base' }, user: { models: ['a'] } })
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      check(m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'inherited' && m.query('[data-dsh-cx-cli-status]')?.textContent.includes('上层设置') && m.query('[data-dsh-cx-cli-status]')?.textContent.includes('自动跟随') && m.query('[data-dsh-cx-cli-restore]') === null,
        'B5 true unset inheritance renders inherited status and hides restore action without a draft')
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/base', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/base' } })
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      if (ops[0]?.op !== 'unset' || ops[0]?.path?.[0] !== 'codexBin') return self.doMutate(ns, ops, expected)
      // rc.5 with a sibling models override keeps an explicit base-valued codexBin.
      self.value.codexBin = '/base'; self.user = { ...self.user, codexBin: '/base' }; self.revision += 1
      return { ok: true, value: self.entry() }
    } }
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      check(m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value' && m.query('[data-dsh-cx-cli-status]')?.textContent.includes('与上层路径相同') && m.query('[data-dsh-cx-cli-status]')?.textContent.includes('不会自动跟随')
        && m.query('[data-dsh-cx-cli-restore]')?.textContent === '尝试恢复继承'
        && !m.query('[data-dsh-cx-alert]')?.textContent.includes('写入结果与预期不符'), 'B5 explicit value equal to base renders base-value with accurate follow behavior and try-restore action')
      await m.click(m.query('[data-dsh-cx-cli-restore]')); await m.tick(120)
      check(settings.ops.length === 1 && settings.ops[0].ops[0].op === 'unset' && m.query('[data-dsh-cx-alert]')?.textContent === '' && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
        && m.query('[data-dsh-cx-cli-status]')?.textContent.includes('已恢复基础路径') && m.query('[data-dsh-cx-cli-status]')?.textContent.includes('不会自动跟随'),
        'B5 restoring explicit base-equal with sibling override sends unset and shows readback result without false error', { ops: settings.ops.length, status: m.query('[data-dsh-cx-cli-status]')?.textContent })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes, models: [], cli: '/base', base: { codexBin: '/base' }, user: { codexBin: '/base' } })
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      if (ops[0]?.op !== 'unset' || ops[0]?.path?.[0] !== 'codexBin') return self.doMutate(ns, ops, expected)
      self.value.codexBin = '/base'; delete self.user.codexBin; self.revision += 1
      return { ok: true, value: self.entry() }
    } }
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      await m.click(m.query('[data-dsh-cx-cli-restore]')); await m.tick(120)
      check(settings.ops.length === 1 && settings.ops[0].ops[0].op === 'unset' && m.query('[data-dsh-cx-alert]')?.textContent === ''
        && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'inherited',
        'B5 unique explicit base-equal restore sends unset and reaches genuine inherited status', { ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
  for (const baseBin of ['/base', null]) {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '', base: { codexBin: baseBin }, user: { models: ['a'], codexBin: '' } })
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      if (ops[0]?.op !== 'unset' || ops[0]?.path?.[0] !== 'codexBin') return self.doMutate(ns, ops, expected)
      self.value.codexBin = baseBin
      self.user = { ...self.user, codexBin: baseBin }
      self.revision += 1
      return { ok: true, value: self.entry() }
    } }
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      await m.click(m.query('[data-dsh-cx-cli-restore]')); await m.tick(70)
      check(settings.ops.length === 1 && settings.value.codexBin === baseBin && m.query('[data-dsh-cx-alert]')?.textContent === ''
        && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value',
        `B5 rc.5 unset resolving to explicit base (${baseBin === null ? 'null' : baseBin}) settles as base-value without unexpected-response`, { alert: m.query('[data-dsh-cx-alert]')?.textContent, status: m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/typed', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/typed' } })
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      check(m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'explicit' && m.query('[data-dsh-cx-cli-status]')?.textContent.includes('当前使用自定义路径') && m.query('[data-dsh-cx-cli-restore]')?.textContent === '恢复基础值',
        'B5 explicit value different from base renders explicit status and restore-base action')
      await m.click(m.query('[data-dsh-cx-cli-restore]')); await m.tick(70)
      check(settings.ops.length === 1 && settings.ops[0].ops[0].op === 'unset' && m.query('[data-dsh-cx-alert]')?.textContent.includes('写入结果与预期不符'),
        'B5 negative: restore that leaves a different explicit path is still rejected as unexpected-response')
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '' } })
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      if (ops[0]?.op !== 'unset' || ops[0]?.path?.[0] !== 'codexBin') return self.doMutate(ns, ops, expected)
      // An external writer reaches the explicit base value (sibling override still
      // remains), then the Host explicitly rejects this unset with a revision conflict.
      self.value.codexBin = '/base'; self.user = { ...self.user, codexBin: '/base' }; self.revision += 1
      return { ok: false, error: { code: 'settings/conflict' } }
    } }
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      await m.click(m.query('[data-dsh-cx-cli-restore]')); await m.tick(120)
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      check(settings.ops.length === 1 && alert.includes('设置版本冲突') && !alert.includes('写入结果与预期不符')
        && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value',
        'B5 explicit conflict with residual base-value override reports conflict instead of silent success', { ops: settings.ops.length, alert })
    } finally { await m.cleanup() }
  }
})
await test('B5 document-updated is state evidence, not unset ACK: event/ACK ordering, retry, lost ACK and drafts', async () => {
  const mk = () => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b5-event', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'b', efforts: ['low'], defaultEffort: 'low' }] } })
  const routes = { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }
  const makeSettings = () => new FakeSettings({ routes, models: ['a'], cli: '/other', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/other' } })
  for (const retry of [false, true]) for (const eventFirst of [false, true]) {
    let releaseAck
    const heldAck = new Promise(resolve => { releaseAck = resolve })
    let call = 0
    const settings = makeSettings()
    let m
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      call += 1
      if (retry && call === 1) { self.revision += 1; return { ok: false, error: { code: 'settings/conflict' } } }
      self.value.codexBin = '/base'; self.user = { ...self.user, codexBin: '/base' }; self.revision += 1
      if (eventFirst) { m.emit('settings/document-updated', NS, self.revision); await heldAck }
      return { ok: false, error: { code: 'settings/conflict' } }
    } }
    m = await mount({ settings, readCatalog: async () => mk(), settle: 50 })
    try {
      await m.click(m.query('[data-dsh-cx-cli-restore]'))
      await m.tick(80)
      if (eventFirst) {
        check(settings.ops.length === (retry ? 2 : 1) && m.text().includes('写入中…')
          && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
          && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
          `B5 ${retry ? 'retry' : 'first'} event-before-ACK keeps pending base-value view without premature error`,
          { ops: settings.ops.length, pending: m.text().includes('写入中…'), alert: m.query('[data-dsh-cx-alert]')?.textContent })
        releaseAck(); await m.tick(100)
      } else {
        m.emit('settings/document-updated', NS, settings.revision)
        await m.tick(80)
      }
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      check(settings.ops.length === (retry ? 2 : 1) && alert.includes('设置版本冲突') && !alert.includes('写入结果与预期不符')
        && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
        && !m.text().includes('写入中…') && settings.value.codexBin === '/base' && settings.user.codexBin === '/base',
        `B5 ${retry ? 'retry' : 'first'} ${eventFirst ? 'event-before-ACK' : 'ACK-before-event'} explicit conflict reports conflict and clears pending`,
        { ops: settings.ops.length, alert, status: m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status'), pending: m.text().includes('写入中…') })
      await m.tick(60)
      check(settings.ops.length === (retry ? 2 : 1) && !m.text().includes('写入中…'),
        `B5 ${retry ? 'retry' : 'first'} ${eventFirst ? 'event-before-ACK' : 'ACK-before-event'} conflict performs no duplicate unset`,
        { ops: settings.ops.length, calls: call })
    } finally { releaseAck?.(); await m.cleanup() }
  }
  {
    let releaseAck
    const heldAck = new Promise(resolve => { releaseAck = resolve })
    const settings = makeSettings()
    let m
    settings.hook = { mutate: async (self) => {
      self.value.codexBin = '/base'; self.user = { ...self.user, codexBin: '/base' }; self.revision += 1
      m.emit('settings/document-updated', NS, self.revision); await heldAck
      return { ok: true, value: self.entry() }
    } }
    m = await mount({ settings, readCatalog: async () => mk(), settle: 50 })
    try {
      await m.click(m.query('[data-dsh-cx-cli-restore]')); await m.tick(80)
      check(settings.ops.length === 1 && m.text().includes('写入中…') && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
        'B5 event-before-ACK legal base-value success remains pending until ACK', { ops: settings.ops.length })
      releaseAck(); await m.tick(100)
      check(settings.ops.length === 1 && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === ''
        && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
        && !m.text().includes('写入中…') && settings.value.codexBin === '/base' && settings.user.codexBin === '/base',
        'B5 event-before-ACK legal value-level restore settles once as base-value',
        { ops: settings.ops.length, alert: m.query('[data-dsh-cx-alert]')?.textContent, status: m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') })
    } finally { releaseAck?.(); await m.cleanup() }
  }
  {
    let releaseAck
    const heldAck = new Promise(resolve => { releaseAck = resolve })
    const settings = makeSettings()
    let m
    settings.hook = { mutate: async (self) => {
      self.value.codexBin = '/base'; delete self.user.codexBin; self.revision += 1
      m.emit('settings/document-updated', NS, self.revision); await heldAck
      return { ok: true, value: self.entry() }
    } }
    m = await mount({ settings, readCatalog: async () => mk(), settle: 50 })
    try {
      await m.click(m.query('[data-dsh-cx-cli-restore]')); await m.tick(80)
      releaseAck(); await m.tick(100)
      check(settings.ops.length === 1 && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === ''
        && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'inherited'
        && !m.text().includes('写入中…') && settings.value.codexBin === '/base' && !Object.hasOwn(settings.user, 'codexBin'),
        'B5 event-before-ACK genuine inheritance settles once as inherited',
        { ops: settings.ops.length, alert: m.query('[data-dsh-cx-alert]')?.textContent, status: m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') })
    } finally { releaseAck?.(); await m.cleanup() }
  }
  {
    const settings = makeSettings()
    let m
    settings.hook = { mutate: async (self) => {
      self.value.codexBin = '/base'; self.user = { ...self.user, codexBin: '/base' }; self.revision += 1
      m.emit('settings/document-updated', NS, self.revision)
      await new Promise(resolve => setTimeout(resolve, 35))
      return { ok: false, error: { code: 'transport/unknown' } }
    } }
    m = await mount({ settings, readCatalog: async () => mk(), settle: 50 })
    try {
      await m.click(m.query('[data-dsh-cx-cli-restore]')); await m.tick(120)
      check(settings.ops.length === 1 && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === ''
        && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
        && !m.text().includes('写入中…') && settings.value.codexBin === '/base',
        'B5 event-before-ACK lost/unknown ACK reconciles base-value without duplicate write',
        { ops: settings.ops.length, alert: m.query('[data-dsh-cx-alert]')?.textContent, pending: m.text().includes('写入中…') })
    } finally { await m.cleanup() }
  }
  {
    let releaseAck
    const heldAck = new Promise(resolve => { releaseAck = resolve })
    const settings = makeSettings()
    let m
    settings.hook = { mutate: async (self) => {
      self.value.codexBin = '/base'; self.user = { ...self.user, codexBin: '/base' }; self.revision += 1
      m.emit('settings/document-updated', NS, self.revision); await heldAck
      return { ok: false, error: { code: 'settings/conflict' } }
    } }
    m = await mount({ settings, readCatalog: async () => mk(), settle: 50 })
    try {
      await m.click(m.query('[data-dsh-cx-cli-restore]')); await m.tick(80)
      await m.type(m.query('input'), '/draft')
      releaseAck(); await m.tick(100)
      check(settings.ops.length === 1 && settings.value.codexBin === '/base' && (m.query('input')?.value === '/draft')
        && (m.query('[data-dsh-cx-alert]')?.textContent ?? '').includes('设置版本冲突') && !m.text().includes('写入中…'),
        'B5 restore conflict after event-first keeps newer CLI draft and clears pending',
        { ops: settings.ops.length, draft: m.query('input')?.value, alert: m.query('[data-dsh-cx-alert]')?.textContent })
    } finally { releaseAck?.(); await m.cleanup() }
  }
  {
    let releaseAck
    const heldAck = new Promise(resolve => { releaseAck = resolve })
    const settings = makeSettings()
    let m
    settings.hook = { mutate: async (self) => {
      self.value.codexBin = '/base'; self.user = { ...self.user, codexBin: '/base' }; self.revision += 1
      m.emit('settings/document-updated', NS, self.revision); await heldAck
      return { ok: false, error: { code: 'settings/conflict' } }
    } }
    m = await mount({ settings, readCatalog: async () => mk(), settle: 50 })
    try {
      await m.click(m.query('[data-dsh-cx-cli-restore]')); await m.tick(80)
      await m.type(m.query('input'), '')
      check(m.query('input')?.value === '' && m.text().includes('写入中…'),
        'B5 restore pending accepts newer empty CLI draft before ACK', { draft: m.query('input')?.value, pending: m.text().includes('写入中…') })
      releaseAck(); await m.tick(100)
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      check(settings.ops.length === 1 && settings.value.codexBin === '/base' && settings.user.codexBin === '/base'
        && m.query('input')?.value === '' && alert.includes('设置版本冲突') && !alert.includes('写入结果与预期不符')
        && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
        && !m.text().includes('写入中…'),
        'B5 restore conflict after event-first keeps newer empty CLI draft, conflict hint and pending cleanup',
        { ops: settings.ops.length, draft: m.query('input')?.value, alert, status: m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') })
      await m.tick(60)
      check(settings.ops.length === 1 && m.query('input')?.value === '',
        'B5 restore conflict with newer empty CLI draft performs no duplicate write')
    } finally { releaseAck?.(); await m.cleanup() }
  }
})
await test('B7 local TTL expiry keeps healthy switches operable without warning while real failure clears rows', async () => {
  const mk = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b7', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  let reads = 0, revoked = false
  const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: [], user: { models: [] } })
  const readCatalog = async () => {
    reads += 1
    if (revoked) throw new Error('permission revoked')
    return reads === 1 ? mk(['a', 'b'], 1) : mk(['a', 'b', 'c'], 2)
  }
  const m = await mount({ settings, readCatalog, settle: 70 })
  try {
    check(reads === 1 && m.byLabel('启用模型 a')?.disabled === false && m.byLabel('启用模型 b')?.disabled === false, 'B7 healthy live catalogue enables switches')
    await act(async () => { await new Promise(r => setTimeout(r, 5_260)) })
    const note = m.query('[data-dsh-cx-note]')?.textContent ?? ''
    check(m.byLabel('启用模型 a')?.getAttribute('aria-checked') === 'true' && m.byLabel('启用模型 b')?.getAttribute('aria-checked') === 'true' && m.byLabel('启用模型 b')?.disabled === false,
      'B7 local TTL expiry keeps both healthy rows visible ON and switches operable', { a: m.byLabel('启用模型 a')?.getAttribute('aria-checked'), bDisabled: m.byLabel('启用模型 b')?.disabled })
    check(reads === 1 && settings.ops.length === 0 && !note.includes('过期') && !note.includes('只读') && !note.includes('失败') && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
      'B7 idle local TTL expiry shows no stale warning and performs zero background reads/writes', { reads, ops: settings.ops.length, note, alert: m.query('[data-dsh-cx-alert]')?.textContent })
    await m.click(m.query('[data-dsh-cx-refresh]'))
    await m.tick(90)
    check(reads === 2 && settings.ops.length === 0 && m.byLabel('启用模型 c') !== null && m.byLabel('启用模型 c')?.getAttribute('aria-checked') === 'true' && m.byLabel('启用模型 c')?.disabled === false,
      'B7 on-demand re-read after expiry restores fresh proof and new rows with zero config writes', { reads, c: m.byLabel('启用模型 c')?.disabled })
    revoked = true
    await m.click(m.query('[data-dsh-cx-refresh]'))
    await m.tick(90)
    check(reads === 3 && settings.ops.length === 0 && m.byLabel('启用模型 a') === null && m.byLabel('启用模型 b') === null && m.byLabel('启用模型 c') === null && (m.query('[data-dsh-cx-note]')?.textContent ?? '').includes('暂时无法获取模型，请重试。'),
      'B7 real read failure/revocation clears live rows and reports failure with zero writes', { reads, ops: settings.ops.length, note: m.query('[data-dsh-cx-note]')?.textContent })
  } finally { await m.cleanup() }
})
await test('B7 in-flight refresh crossing TTL still lands success or revocation without writes', async () => {
  const complete = (ids = ['a', 'b'], epoch = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b7-ttl', sourceEpoch: 1, snapshotGeneration: epoch, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) }, routeState: { registered: [{ provider: 'codex-cli-work', displayName: 'Work', mode: 'chat' }], rejected: [] } })
  for (const kind of ['revoke', 'success']) {
    let reads = 0, waiter = Promise.withResolvers()
    const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete()
      await waiter.promise
      if (kind !== 'success') throw new Error('Permission revoked')
      return complete(['d', 'e'], 2)
    }
    const m = await mount({ settings, readCatalog, settle: 75 })
    try {
      await m.tick(4_450)
      await m.click(m.query('[data-dsh-cx-refresh]'))
      await m.tick(800)
      await act(async () => { waiter.resolve(); await new Promise(r => setTimeout(r, 80)) })
      if (kind === 'success') {
        check(reads === 2 && s2Rows(m).join(',') === 'd:true,e:true' && m.byLabel('启用模型 e')?.disabled === false && settings.ops.length === 0,
          'B7 cross-TTL refresh success replaces rows and re-evaluates editability with zero writes', { reads, rows: s2Rows(m), eDisabled: m.byLabel('启用模型 e')?.disabled })
      } else {
        check(reads === 2 && s2Rows(m).length === 0 && (m.query('[data-dsh-cx-note]')?.textContent ?? '').includes('暂时无法获取模型，请重试。') && settings.ops.length === 0,
          'B7 cross-TTL refresh revocation clears live rows and reports failure with zero writes', { reads, rows: s2Rows(m), note: m.query('[data-dsh-cx-note]')?.textContent })
      }
    } finally { await m.cleanup() }
  }
})
await test('B7 cross-TTL refresh keeps source isolation and late old-context replies are discarded', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b7-src', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) }, routeState: { registered: [{ provider: 'codex-cli-work', displayName: 'Work', mode: 'chat' }], rejected: [] } })
  let reads = 0, oldReply = Promise.withResolvers(), newReply = Promise.withResolvers()
  const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
  const readCatalog = async () => {
    reads += 1
    if (reads === 1) return complete()
    if (reads === 2) { await oldReply.promise; return complete(['d', 'e'], 2) }
    await newReply.promise
    return complete(['x', 'y'], 3)
  }
  const m = await mount({ settings, readCatalog, settle: 75 })
  try {
    await m.tick(4_450)
    await m.click(m.query('[data-dsh-cx-refresh]'))
    await m.tick(800)
    settings.external({ codexBin: '/new' })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 60)) })
    await act(async () => { oldReply.resolve(); await new Promise(r => setTimeout(r, 60)) })
    check(!s2Rows(m).includes('d:true') && !s2Rows(m).includes('e:true') && m.byLabel('启用模型 d') === null && reads === 3,
      'B7 late old-source cross-TTL reply cannot unlock or repopulate the new context', { reads, rows: s2Rows(m) })
    await act(async () => { newReply.resolve(); await new Promise(r => setTimeout(r, 80)) })
    check(reads === 3 && s2Rows(m).join(',') === 'x:true,y:true' && settings.ops.length === 0,
      'B7 new-source read after the discarded old reply unlocks only new rows with zero writes', { reads, rows: s2Rows(m), ops: settings.ops.length })
  } finally { await m.cleanup() }
})
await test('B7 write proof failed DTO and thrown failure both clear inventory with zero writes', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b7-fail', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  for (const kind of ['failed', 'throw', 'full']) {
    let reads = 0
    const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1 || kind === 'full') return complete()
      if (kind === 'throw') throw new Error('failed read')
      const failed = complete()
      Object.assign(failed.snapshot, { status: 'failed', complete: false, fresh: false, visibleRows: [], failure: 'rpc-error' })
      return failed
    }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(150)
      if (kind === 'full') {
        check(settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['a']) && s2Rows(m).join(',') === 'a:true,b:false',
          'B7 write proof healthy full path still writes one explicit selection', { ops: settings.ops.length, rows: s2Rows(m) })
      } else {
        check(settings.ops.length === 0 && s2Rows(m).length === 0 && (m.query('[data-dsh-cx-alert]')?.textContent ?? '').includes('暂时无法获取模型，请重试。'),
          `B7 write proof ${kind} clears live rows with zero writes`, { reads, ops: settings.ops.length, rows: s2Rows(m), alert: m.query('[data-dsh-cx-alert]')?.textContent })
      }
    } finally { await m.cleanup() }
  }
})
await test('S7 live catalogue reads: mount, reconnection, unrelated update, unknown external selection', async () => {
  let reads = 0
  const settings = new FakeSettings({ routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, models: ['a', 'b'] })
  const view = { protocolVersion: 1, snapshot: { instanceId: 'i-s7', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: [{ id: 'a', name: 'A', efforts: ['low'], defaultEffort: 'low' }, { id: 'b', name: 'B', efforts: ['low'], defaultEffort: 'low' }] } }
  const m = await mount({ settings, readCatalog: async () => { reads += 1; return view }, settle: 70 })
  try {
    check(reads === 1 && settings.ops.length === 0, 'S7 mount performs exactly one initial live read with zero writes', { reads, ops: settings.ops.length })
    await act(async () => { m.emit('connection/reset'); await new Promise(r => setTimeout(r, 100)) })
    check(reads === 2 && settings.ops.length === 0, 'S7 reconnection starts one fresh initial read with zero writes', { reads, ops: settings.ops.length })
    settings.external({ injectThirdPartyProfile: true })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 100)) })
    check(reads === 2 && settings.ops.length === 0, 'S7 unrelated same-context external update does not re-read with zero writes', { reads, ops: settings.ops.length })
    settings.external({ models: ['b', 'unknown'] })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 100)) })
    const reread = m.byLabel('启用模型 unknown')
    check(reads === 3 && settings.ops.length === 0 && m.byLabel('启用模型 b')?.getAttribute('aria-checked') === 'true',
      'S7 external selection with unknown id triggers one silent read with zero writes', { reads, ops: settings.ops.length, unknown: reread !== null })
  } finally { await m.cleanup() }
})
await test('B7 cross-TTL write-proof failures clear live rows with zero writes', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b7-own', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const routes = { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }
  for (const kind of ['failed', 'throw']) {
    const waiter = Promise.withResolvers()
    let reads = 0
    const settings = new FakeSettings({ models: [], routes })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete()
      await waiter.promise
      if (kind === 'throw') throw new Error('failed read')
      const failed = complete()
      Object.assign(failed.snapshot, { status: 'failed', complete: false, fresh: false, visibleRows: [], failure: 'rpc-error' })
      return failed
    }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      await m.tick(4450)
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(800)
      const before = s2Rows(m).join(',')
      await act(async () => { waiter.resolve(); await new Promise(r => setTimeout(r, 120)) })
      const rows = s2Rows(m).join(',')
      check(reads === 2 && before === 'a:true,b:true' && rows === '' && settings.ops.length === 0,
        `B7 cross-TTL write-proof ${kind} clears live rows with zero writes`, { reads, before, rows, ops: settings.ops.length })
    } finally { await m.cleanup() }
  }
  {
    const waiter = Promise.withResolvers()
    let reads = 0
    const settings = new FakeSettings({ models: [], routes })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete()
      await waiter.promise
      return complete()
    }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      await m.tick(4450)
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(800)
      await act(async () => { waiter.resolve(); await new Promise(r => setTimeout(r, 120)) })
      check(reads === 2 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['a'])
        && s2Rows(m).join(',') === 'a:true,b:false' && m.byLabel('启用模型 b')?.disabled === false && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
        'B7 same-evidence write-proof crossing TTL completes one write',
        { reads, rows: s2Rows(m), bDisabled: m.byLabel('启用模型 b')?.disabled, ops: settings.ops.length, models: settings.value.models, alert: m.query('[data-dsh-cx-alert]')?.textContent })
    } finally { await m.cleanup() }
  }
})
await test('B7 write validation joins a same-context refresh already in flight', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b7-refresh-first', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const waiter = Promise.withResolvers()
  let reads = 0
  const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
  const readCatalog = async () => {
    reads += 1
    if (reads === 1) return complete()
    await waiter.promise
    return complete()
  }
  const m = await mount({ settings, readCatalog, settle: 70 })
  try {
    await m.click(m.query('[data-dsh-cx-refresh]'))
    await m.tick(30)
    check(reads === 2 && m.byLabel('启用模型 b')?.disabled === false, 'B7 manual refresh is in flight while proof remains usable', { reads, bDisabled: m.byLabel('启用模型 b')?.disabled })
    await m.click(m.byLabel('启用模型 b'))
    await m.tick(40)
    check(reads === 2, 'B7 validation joins in-flight refresh without a third read', { reads })
    await act(async () => { waiter.resolve(); await new Promise(r => setTimeout(r, 120)) })
    check(reads === 2 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['a'])
      && s2Rows(m).join(',') === 'a:true,b:false' && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
      'B7 refresh-first same evidence completes one write after validation',
      { reads, ops: settings.ops.length, models: settings.value.models, rows: s2Rows(m), alert: m.query('[data-dsh-cx-alert]')?.textContent })
  } finally { await m.cleanup() }
})
await test('B7 manual refresh joins same-context validation already in flight', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b7-validation-first', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  for (const kind of ['full', 'failed', 'throw']) {
    const waiter = Promise.withResolvers()
    let reads = 0
    const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete()
      await waiter.promise
      if (kind === 'throw') throw new Error('failed read')
      if (kind === 'failed') {
        const failed = complete()
        Object.assign(failed.snapshot, { status: 'failed', complete: false, fresh: false, visibleRows: [], failure: 'rpc-error' })
        return failed
      }
      return complete()
    }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(30)
      await m.click(m.query('[data-dsh-cx-refresh]'))
      await m.tick(40)
      check(reads === 2, `B7 refresh joins in-flight validation ${kind} without a third read`, { reads })
      await act(async () => { waiter.resolve(); await new Promise(r => setTimeout(r, 120)) })
      if (kind === 'full') {
        check(reads === 2 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['a'])
          && s2Rows(m).join(',') === 'a:true,b:false' && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
          'B7 validation-first same evidence completes one write while refresh joins',
          { reads, ops: settings.ops.length, models: settings.value.models, rows: s2Rows(m), alert: m.query('[data-dsh-cx-alert]')?.textContent })
      } else {
        check(reads === 2 && settings.ops.length === 0 && s2Rows(m).length === 0,
          `B7 validation-first ${kind} clears live rows with zero writes`,
          { reads, ops: settings.ops.length, rows: s2Rows(m) })
      }
    } finally { await m.cleanup() }
  }
})
await test('B7 cross-TTL write-proof rejects changed catalogue evidence with zero writes', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b7-changed', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const waiter = Promise.withResolvers()
  let reads = 0
  const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
  const readCatalog = async () => {
    reads += 1
    if (reads === 1) return complete()
    await waiter.promise
    return complete(['a', 'b', 'c'], 2)
  }
  const m = await mount({ settings, readCatalog, settle: 70 })
  try {
    await m.tick(4450)
    await m.click(m.byLabel('启用模型 b'))
    await m.tick(800)
    await act(async () => { waiter.resolve(); await new Promise(r => setTimeout(r, 120)) })
    check(reads === 2 && settings.ops.length === 0 && JSON.stringify(settings.value.models) === '[]'
      && s2Rows(m).join(',') === 'a:true,b:true,c:true' && m.byLabel('启用模型 b')?.disabled === false && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') !== '',
      'B7 changed catalogue evidence crossing TTL performs zero writes',
      { reads, rows: s2Rows(m), disabled: m.byLabel('启用模型 b')?.disabled, ops: settings.ops.length, models: settings.value.models, alert: m.query('[data-dsh-cx-alert]')?.textContent })
  } finally { await m.cleanup() }
})
await test('B7 joined refresh cannot clear busy owned by a newer catalogue read', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-b7-busy', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  for (const kind of ['cli', 'reconnect']) {
    const oldWaiter = Promise.withResolvers(), newWaiter = Promise.withResolvers()
    let reads = 0
    const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }, cli: '/old' })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete()
      if (reads === 2) { await oldWaiter.promise; return complete() }
      await newWaiter.promise
      return complete(['x', 'y'], 2)
    }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(30)
      await m.click(m.query('[data-dsh-cx-refresh]'))
      await m.tick(40)
      const btn = () => m.query('[data-dsh-cx-refresh]')
      check(reads === 2 && btn()?.disabled === true && btn()?.getAttribute('aria-busy') === 'true', `B7 ${kind}: joined refresh shows busy while validation read is pending`, { reads, disabled: btn()?.disabled, busy: btn()?.getAttribute('aria-busy') })
      if (kind === 'cli') {
        settings.external({ codexBin: '/new' })
        await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 60)) })
      } else {
        await act(async () => { m.emit('connection/reset'); await new Promise(r => setTimeout(r, 60)) })
      }
      check(reads === 3 && btn()?.disabled === true && btn()?.getAttribute('aria-busy') === 'true', `B7 ${kind}: new-context read owns busy while old validation is pending`, { reads, disabled: btn()?.disabled, busy: btn()?.getAttribute('aria-busy') })
      await act(async () => { oldWaiter.resolve(); await new Promise(r => setTimeout(r, 60)) })
      check(reads === 3 && btn()?.disabled === true && btn()?.getAttribute('aria-busy') === 'true', `B7 ${kind}: old validation/refresh release does not clear newer read busy`, { reads, disabled: btn()?.disabled, busy: btn()?.getAttribute('aria-busy') })
      await act(async () => { newWaiter.resolve(); await new Promise(r => setTimeout(r, 90)) })
      check(reads === 3 && btn()?.disabled === false && btn()?.getAttribute('aria-busy') === null && settings.ops.length === 0, `B7 ${kind}: new-context read clears its own busy after completion`, { reads, disabled: btn()?.disabled, busy: btn()?.getAttribute('aria-busy'), ops: settings.ops.length })
    } finally { oldWaiter.resolve(); newWaiter.resolve(); await m.cleanup() }
  }
})
const idlePastLocalTtl = () => act(async () => { await new Promise(r => setTimeout(r, 5_100)) })
await test('B7 expired model switch click revalidates on demand and writes the captured target once', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s2-click', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  let reads = 0
  const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
  const readCatalog = async () => { reads += 1; return complete() }
  const m = await mount({ settings, readCatalog, settle: 70 })
  try {
    await idlePastLocalTtl()
    check(m.byLabel('启用模型 b')?.disabled === false && reads === 1 && settings.ops.length === 0, 'B7 after local TTL idle switch is operable with zero background read/write', { reads, disabled: m.byLabel('启用模型 b')?.disabled, ops: settings.ops.length })
    await m.click(m.byLabel('启用模型 b'))
    await m.tick(120)
    check(reads === 3 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['a'])
      && s2Rows(m).join(',') === 'a:true,b:false' && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
      'B7 expired click performs on-demand pre-read plus write validation and one target write',
      { reads, ops: settings.ops.length, models: settings.value.models, rows: s2Rows(m), alert: m.query('[data-dsh-cx-alert]')?.textContent })
  } finally { await m.cleanup() }
})
await test('B7 expired double click is coalesced before controller pending starts', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s2-double', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const waiter = Promise.withResolvers()
  let reads = 0
  const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
  const readCatalog = async () => { reads += 1; if (reads === 1) return complete(); await waiter.promise; return complete() }
  const m = await mount({ settings, readCatalog, settle: 70 })
  try {
    await idlePastLocalTtl()
    const sw = m.byLabel('启用模型 b')
    await act(async () => { sw.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); sw.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise(r => setTimeout(r, 50)) })
    check(reads === 2 && settings.ops.length === 0 && sw.disabled === true && (m.query('[data-dsh-cx-note]')?.textContent ?? '').includes('正在检查模型列表'),
      'B7 first expired click owns prepare pending and announces checking before any controller enqueue', { reads, ops: settings.ops.length, disabled: sw.disabled, note: m.query('[data-dsh-cx-note]')?.textContent })
    await act(async () => { waiter.resolve(); await new Promise(r => setTimeout(r, 120)) })
    check(reads === 3 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['a']) && s2Rows(m).join(',') === 'a:true,b:false',
      'B7 expired double click performs one pre-read, one validation read and one write', { reads, ops: settings.ops.length, models: settings.value.models, rows: s2Rows(m) })
  } finally { await m.cleanup() }
})
await test('B7 expired click with changed or failed catalogue does not write', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s2-changed', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  for (const kind of ['changed', 'failed']) {
    let reads = 0
    const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete()
      if (kind === 'failed') { if (reads === 2) throw new Error('failed read'); return complete() }
      return complete(['a', 'b', 'c'], 2)
    }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      await idlePastLocalTtl()
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(120)
      if (kind === 'changed') {
        check(reads === 2 && settings.ops.length === 0 && JSON.stringify(settings.value.models) === '[]' && s2Rows(m).join(',') === 'a:true,b:true,c:true' && m.byLabel('启用模型 b')?.disabled === false,
          'B7 expired click changed catalogue updates display and performs zero writes', { reads, ops: settings.ops.length, models: settings.value.models, rows: s2Rows(m) })
        check((m.query('[data-dsh-cx-alert]')?.textContent ?? '').includes('模型列表已更新，请重新选择。'), 'B7 changed catalogue reports a distinct re-selection error', { alert: m.query('[data-dsh-cx-alert]')?.textContent })
        await m.click(m.query('[data-dsh-cx-refresh]'))
        await m.tick(120)
        check(reads === 3 && settings.ops.length === 0 && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '' && s2Rows(m).join(',') === 'a:true,b:true,c:true',
          'B7 successful re-fetch clears the resolved catalogue-change error', { reads, ops: settings.ops.length, alert: m.query('[data-dsh-cx-alert]')?.textContent, rows: s2Rows(m) })
      } else {
        check(reads === 2 && settings.ops.length === 0 && s2Rows(m).length === 0 && (m.query('[data-dsh-cx-note]')?.textContent ?? '').includes('暂时无法获取模型，请重试。'),
          'B7 expired click failed catalogue clears rows and performs zero writes', { reads, ops: settings.ops.length, rows: s2Rows(m), note: m.query('[data-dsh-cx-note]')?.textContent })
        check((m.query('[data-dsh-cx-alert]')?.textContent ?? '').includes('暂时无法获取模型，请重试。'), 'B7 failed catalogue reports read failure instead of external modification', { alert: m.query('[data-dsh-cx-alert]')?.textContent })
        await m.click(m.query('[data-dsh-cx-refresh]'))
        await m.tick(120)
        check(reads === 3 && settings.ops.length === 0 && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '' && s2Rows(m).join(',') === 'a:true,b:true',
          'B7 successful re-fetch clears the resolved read-failure error', { reads, ops: settings.ops.length, alert: m.query('[data-dsh-cx-alert]')?.textContent, rows: s2Rows(m) })
      }
    } finally { await m.cleanup() }
  }
})
await test('B7 expired display keeps last-model protection and normalizes last-missing enable', async () => {
  const complete = () => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s2-last', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  let reads = 0
  const settings = new FakeSettings({ models: ['a'], user: { models: ['a'] }, routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
  const m = await mount({ settings, readCatalog: async () => { reads += 1; return complete() }, settle: 70 })
  try {
    await idlePastLocalTtl()
    check(m.byLabel('启用模型 a')?.disabled === false && m.byLabel('启用模型 a')?.getAttribute('aria-disabled') === 'true' && m.byLabel('启用模型 b')?.disabled === false,
      'B7 expired display keeps last available model protected while other switch stays operable', { aDisabled: m.byLabel('启用模型 a')?.disabled, aAria: m.byLabel('启用模型 a')?.getAttribute('aria-disabled'), bDisabled: m.byLabel('启用模型 b')?.disabled })
    await m.click(m.byLabel('启用模型 a'))
    await m.tick(60)
    check(reads === 1 && settings.ops.length === 0 && JSON.stringify(settings.value.models) === '["a"]', 'B7 last-model click after expiry performs zero reads/writes', { reads, ops: settings.ops.length, models: settings.value.models })
    await m.click(m.byLabel('启用模型 b'))
    await m.tick(120)
    check(reads === 3 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === '[]' && s2Rows(m).join(',') === 'a:true,b:true',
      'B7 enabling last missing model after expiry revalidates and writes unrestricted [] once', { reads, ops: settings.ops.length, models: settings.value.models, rows: s2Rows(m) })
  } finally { await m.cleanup() }
})
await test('B7 pending expired click is canceled by revoke/reauthorize and a fresh click succeeds', async () => {
  const complete = () => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s2-revoke', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const waiter = Promise.withResolvers()
  let reads = 0
  const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
  const readCatalog = async () => { reads += 1; if (reads === 1) return complete(); await waiter.promise; return complete() }
  const m = await mount({ settings, readCatalog, settle: 70 })
  try {
    await idlePastLocalTtl()
    const sw = m.byLabel('启用模型 b')
    await act(async () => { sw.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise(r => setTimeout(r, 30)) })
    check(reads === 2 && settings.ops.length === 0 && sw.disabled === true, 'B7 revoked-click setup has pending expired prepare', { reads, ops: settings.ops.length, disabled: sw.disabled })
    settings.writable = false; settings.revision += 1
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 60)) })
    check((m.text().includes('当前设置不可写') || m.text().includes('不可写')) && settings.ops.length === 0, 'B7 prepare stays read-only after revoke', { ops: settings.ops.length })
    settings.writable = true; settings.revision += 1
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 60)) })
    await act(async () => { waiter.resolve(); await new Promise(r => setTimeout(r, 90)) })
    check(reads === 2 && settings.ops.length === 0 && JSON.stringify(settings.value.models) === '[]',
      'B7 old expired click does not resume after revoke/reauthorize', { reads, ops: settings.ops.length, models: settings.value.models })
    await m.click(m.byLabel('启用模型 b'))
    await m.tick(150)
    check(reads === 3 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['a']) && s2Rows(m).join(',') === 'a:true,b:false',
      'B7 fresh click after reauthorization writes its own target once', { reads, ops: settings.ops.length, models: settings.value.models, rows: s2Rows(m) })
  } finally { await m.cleanup() }
})
await test('B7 pending expired click is canceled by selection ABA', async () => {
  const complete = () => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s2-aba', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const waiter = Promise.withResolvers()
  let reads = 0
  const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
  const readCatalog = async () => { reads += 1; if (reads === 1) return complete(); await waiter.promise; return complete() }
  const m = await mount({ settings, readCatalog, settle: 70 })
  try {
    await idlePastLocalTtl()
    const sw = m.byLabel('启用模型 b')
    await act(async () => { sw.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise(r => setTimeout(r, 30)) })
    check(reads === 2 && settings.ops.length === 0, 'B7 ABA setup has pending expired prepare', { reads, ops: settings.ops.length })
    settings.external({ models: ['a', 'b'] })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 50)) })
    settings.external({ models: [] })
    await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 50)) })
    await act(async () => { waiter.resolve(); await new Promise(r => setTimeout(r, 90)) })
    check(reads === 2 && settings.ops.length === 0 && JSON.stringify(settings.value.models) === '[]',
      'B7 old expired click does not resume after selection ABA', { reads, ops: settings.ops.length, models: settings.value.models })
    await m.click(m.byLabel('启用模型 b'))
    await m.tick(150)
    check(reads === 3 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['a']) && s2Rows(m).join(',') === 'a:true,b:false',
      'B7 fresh click after selection ABA writes its own target once', { reads, ops: settings.ops.length, models: settings.value.models, rows: s2Rows(m) })
  } finally { await m.cleanup() }
})
await test('B7 settings describe crossing TTL continues into fresh catalogue validation', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s2-slow-describe', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  for (const kind of ['same', 'changed']) {
    let reads = 0, delayDescribe = false
    const gate = Promise.withResolvers()
    const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
    settings.hook = { describe: async self => { if (delayDescribe) { delayDescribe = false; await gate.promise } return { ok: true, value: self.view() } } }
    const readCatalog = async () => { reads += 1; if (reads === 1) return complete(); return kind === 'same' ? complete() : complete(['a', 'b', 'c'], 2) }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      await m.tick(4_450)
      delayDescribe = true
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(800)
      check(reads === 1 && settings.ops.length === 0, `B7 slow settings describe ${kind} still holds the clicked intent before fresh read`, { reads, ops: settings.ops.length })
      await act(async () => { gate.resolve(); await new Promise(r => setTimeout(r, 140)) })
      if (kind === 'same') {
        check(reads === 2 && settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['a'])
          && s2Rows(m).join(',') === 'a:true,b:false' && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
          'B7 slow settings describe crossing TTL with same evidence writes once',
          { reads, ops: settings.ops.length, models: settings.value.models, rows: s2Rows(m), alert: m.query('[data-dsh-cx-alert]')?.textContent })
      } else {
        check(reads === 2 && settings.ops.length === 0 && JSON.stringify(settings.value.models) === '[]' && s2Rows(m).join(',') === 'a:true,b:true,c:true',
          'B7 slow settings describe crossing TTL with changed evidence performs zero writes',
          { reads, ops: settings.ops.length, models: settings.value.models, rows: s2Rows(m), alert: m.query('[data-dsh-cx-alert]')?.textContent })
        check((m.query('[data-dsh-cx-alert]')?.textContent ?? '').includes('模型列表已更新，请重新选择。'), 'B7 slow describe changed evidence reports catalogue change rather than settings conflict', { alert: m.query('[data-dsh-cx-alert]')?.textContent })
        await m.click(m.query('[data-dsh-cx-refresh]'))
        await m.tick(120)
        check(reads === 3 && settings.ops.length === 0 && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '' && s2Rows(m).join(',') === 'a:true,b:true,c:true',
          'B7 successful refresh clears the resolved controller catalogue-change error', { reads, ops: settings.ops.length, alert: m.query('[data-dsh-cx-alert]')?.textContent, rows: s2Rows(m) })
      }
    } finally { gate.resolve(); await m.cleanup() }
  }
})
await test('B7 local TTL expiry keeps real partial/stale reason visible', async () => {
  for (const status of ['partial', 'stale']) {
    const rows = status === 'partial' ? ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) : []
    const view = { protocolVersion: 1, snapshot: { instanceId: 'i-s2-nonhealthy', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status, complete: false, fresh: false, visibleRows: rows } }
    let reads = 0
    const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
    const m = await mount({ settings, readCatalog: async () => { reads += 1; return view }, settle: 70 })
    try {
      check(reads === 1 && modelSwitches(m).every(node => node.disabled === true) && (status !== 'partial' || m.byLabel('启用模型 b')?.disabled === true), `B7 real ${status} keeps switches disabled before local TTL`, { reads, disabled: m.byLabel('启用模型 b')?.disabled, switches: modelSwitches(m).length })
      await idlePastLocalTtl()
      const note = m.query('[data-dsh-cx-note]')?.textContent ?? ''
      const expected = status === 'partial' ? '模型列表尚未加载完成' : '模型列表已过期'
      check(reads === 1 && settings.ops.length === 0 && modelSwitches(m).every(node => node.disabled === true) && (status !== 'partial' || m.byLabel('启用模型 b')?.disabled === true) && note.includes(expected) && !note.includes('新模型也会自动启用'),
        `B7 real ${status} reason remains visible after local TTL expiry`, { reads, ops: settings.ops.length, disabled: m.byLabel('启用模型 b')?.disabled, switches: modelSwitches(m).length, note })
    } finally { await m.cleanup() }
  }
})
await test('Step3 actual model write errors stay distinct and survive successful catalogue refresh', async () => {
  const complete = () => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s3-write-error', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  {
    let reads = 0
    const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
    settings.hook = { mutate: async (self, ns, ops, expected) => { self.external({ models: ['b'] }); return self.doMutate(ns, ops, expected) } }
    const m = await mount({ settings, readCatalog: async () => { reads += 1; return complete() }, settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(160)
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      check(settings.ops.length === 1 && alert.includes('设置已在其他窗口修改，请重新选择。') && !alert.includes('模型列表已更新'),
        'Step3 actual model write conflict uses distinct settings-conflict copy', { ops: settings.ops.length, alert })
      await m.click(m.query('[data-dsh-cx-refresh]'))
      await m.tick(120)
      check(reads === 3 && (m.query('[data-dsh-cx-alert]')?.textContent ?? '').includes('设置已在其他窗口修改，请重新选择。'),
        'Step3 successful catalogue refresh preserves unresolved model write conflict', { reads, alert: m.query('[data-dsh-cx-alert]')?.textContent })
    } finally { await m.cleanup() }
  }
  {
    let reads = 0
    const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
    settings.hook = { mutate: async () => ({ ok: false, error: { code: 'settings/rejected' } }) }
    const m = await mount({ settings, readCatalog: async () => { reads += 1; return complete() }, settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(140)
      check(settings.ops.length === 1 && (m.query('[data-dsh-cx-alert]')?.textContent ?? '').includes('未能保存模型设置，请重试。'),
        'Step3 rejected model write keeps its real save-error copy', { ops: settings.ops.length, alert: m.query('[data-dsh-cx-alert]')?.textContent })
      await m.click(m.query('[data-dsh-cx-refresh]'))
      await m.tick(120)
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      check(reads === 3 && alert.includes('未能保存模型设置，请重试。') && m.buttonsByText('重试').length === 1,
        'Step3 successful catalogue refresh preserves rejected write error and retry target', { reads, alert, retry: m.buttonsByText('重试').length })
    } finally { await m.cleanup() }
  }
})
await test('Step3 read failures classify consistently across refresh-first, expired click and refresh fallback', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s3-read', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const failedDto = () => { const v = complete(); Object.assign(v.snapshot, { status: 'failed', complete: false, fresh: false, visibleRows: [], failure: 'rpc-error' }); return v }
  const routes = { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }
  for (const kind of ['throw', 'failed-dto', 'invalid-dto']) {
    const waiter = Promise.withResolvers()
    let reads = 0
    const settings = new FakeSettings({ models: [], routes })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete()
      await waiter.promise
      if (kind === 'throw') throw new Error('failed read')
      if (kind === 'failed-dto') return failedDto()
      return { protocolVersion: 1, snapshot: { status: 'ready' } }
    }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      await m.click(m.query('[data-dsh-cx-refresh]'))
      await m.tick(30)
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(40)
      await act(async () => { waiter.resolve(); await new Promise(r => setTimeout(r, 120)) })
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      check(reads === 2 && settings.ops.length === 0 && s2Rows(m).length === 0 && alert.includes('暂时无法获取模型，请重试。') && !alert.includes('模型列表已更新'),
        `Step3 refresh-first ${kind} reports read failure with zero writes`, { reads, ops: settings.ops.length, rows: s2Rows(m), alert })
    } finally { await m.cleanup() }
  }
  {
    let reads = 0
    const settings = new FakeSettings({ models: [], routes })
    const m = await mount({ settings, readCatalog: async () => { reads += 1; return reads === 1 ? complete() : failedDto() }, settle: 70 })
    try {
      await idlePastLocalTtl()
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(120)
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      check(reads === 2 && settings.ops.length === 0 && s2Rows(m).length === 0 && alert.includes('暂时无法获取模型，请重试。') && !alert.includes('模型列表已更新'),
        'Step3 expired click failed DTO reports read failure with zero writes', { reads, ops: settings.ops.length, rows: s2Rows(m), alert })
    } finally { await m.cleanup() }
  }
  {
    let reads = 0
    const settings = new FakeSettings({ models: [], routes })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete()
      if (reads === 2) return complete(['a', 'b', 'c'], 2)
      throw new Error('refresh failed after catalogue change')
    }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      await idlePastLocalTtl()
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(120)
      check((m.query('[data-dsh-cx-alert]')?.textContent ?? '').includes('模型列表已更新，请重新选择。'), 'Step3 catalogue-change error is shown before the later refresh failure', { alert: m.query('[data-dsh-cx-alert]')?.textContent })
      await m.click(m.query('[data-dsh-cx-refresh]'))
      await m.tick(120)
      const note = m.query('[data-dsh-cx-note]')?.textContent ?? ''
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      check(reads === 3 && settings.ops.length === 0 && note.includes('暂时无法获取模型，请重试。') && !note.includes('模型列表已更新') && alert === '',
        'Step3 later refresh failure supersedes the older catalogue-change notice', { reads, ops: settings.ops.length, note, alert })
    } finally { await m.cleanup() }
  }
})
await test('Step3 validation partial/stale and forbidden write keep accurate copy and operability', async () => {
  const complete = (ids = ['a', 'b'], gen = 1) => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s3-state', sourceEpoch: 1, snapshotGeneration: gen, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ids.map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const routes = { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }
  for (const status of ['partial', 'stale', 'not-ready', 'refreshing']) {
    let reads = 0
    const settings = new FakeSettings({ models: [], routes })
    const readCatalog = async () => {
      reads += 1
      if (reads === 1) return complete()
      const view = complete()
      view.snapshot.status = status
      view.snapshot.complete = false
      view.snapshot.fresh = false
      if (status !== 'partial') view.snapshot.visibleRows = []
      return view
    }
    const m = await mount({ settings, readCatalog, settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(120)
      const expected = status === 'stale' ? '模型列表已过期，请重新获取。' : '模型列表尚未加载完成，请稍后重试。'
      const note = m.query('[data-dsh-cx-note]')?.textContent ?? ''
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      const rowsDisabled = modelSwitches(m).every(node => node.disabled === true) && (status !== 'partial' || m.byLabel('启用模型 b')?.disabled === true)
      check(reads === 2 && settings.ops.length === 0 && rowsDisabled && note.includes(expected) && alert.includes(expected) && !alert.includes('模型列表已更新，请重新选择。'),
        `Step3 validation ${status} keeps disabled switches and accurate reason`, { reads, ops: settings.ops.length, disabled: m.byLabel('启用模型 b')?.disabled, switches: modelSwitches(m).length, note, alert })
    } finally { await m.cleanup() }
  }
  {
    let reads = 0
    const settings = new FakeSettings({ models: [], routes })
    settings.hook = { mutate: async () => ({ ok: false, error: { code: 'settings/forbidden' } }) }
    const m = await mount({ settings, readCatalog: async () => { reads += 1; return complete() }, settle: 70 })
    try {
      await m.click(m.byLabel('启用模型 b'))
      await m.tick(140)
      const alert = m.query('[data-dsh-cx-alert]')?.textContent ?? ''
      check(settings.ops.length === 1 && alert.includes('没有权限保存此次修改。') && m.byLabel('启用模型 b')?.disabled === false && m.byLabel('启用模型 a')?.disabled === false,
        'Step3 forbidden mutate reports permission-to-save error without pretending the snapshot is read-only', { ops: settings.ops.length, alert, aDisabled: m.byLabel('启用模型 a')?.disabled, bDisabled: m.byLabel('启用模型 b')?.disabled })
    } finally { await m.cleanup() }
  }
})
await test('Step3 saving state is visible and announced through polite status', async () => {
  let reads = 0
  const complete = () => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s3-saving', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const gate = Promise.withResolvers()
  const settings = new FakeSettings({ models: [], routes: { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } } })
  settings.hook = { mutate: async (self, ns, ops, expected) => { await gate.promise; return self.doMutate(ns, ops, expected) } }
  const m = await mount({ settings, readCatalog: async () => { reads += 1; return complete() }, settle: 70 })
  try {
    await m.click(m.byLabel('启用模型 b'))
    await m.tick(30)
    const note = m.query('[data-dsh-cx-note]')?.textContent ?? ''
    const status = m.query('[data-dsh-cx-status]')?.textContent ?? ''
    check(reads === 2 && settings.ops.length === 1 && note.includes('正在保存…') && status.includes('正在保存…') && m.byLabel('启用模型 b')?.disabled === true && m.byLabel('启用模型 b')?.getAttribute('title') === '正在保存…',
      'Step3 pending model write shows visible saving copy, title and polite live status', { reads, ops: settings.ops.length, note, status, title: m.byLabel('启用模型 b')?.getAttribute('title') })
    await act(async () => { gate.resolve(); await new Promise(r => setTimeout(r, 120)) })
    const afterNote = m.query('[data-dsh-cx-note]')?.textContent ?? ''
    const afterStatus = m.query('[data-dsh-cx-status]')?.textContent ?? ''
    check(settings.ops.length === 1 && JSON.stringify(settings.value.models) === JSON.stringify(['a']) && !afterNote.includes('正在保存') && !afterStatus.includes('正在保存') && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
      'Step3 saving copy clears after the model write settles', { ops: settings.ops.length, models: settings.value.models, note: afterNote, status: afterStatus, alert: m.query('[data-dsh-cx-alert]')?.textContent })
  } finally { gate.resolve(); await m.cleanup() }
})
await test('Step4 CLI path states, layout and local cancel editing', async () => {
  const mk = () => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s4', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const routes = { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/base', base: { codexBin: '/base' }, user: { models: ['a'] } })
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      check(m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'inherited' && m.query('[data-dsh-cx-cli-status]')?.textContent === '使用上层设置，路径会自动跟随变化。'
        && m.query('[data-dsh-cx-cli-restore]') === null && m.query('[data-dsh-cx-cli-cancel]') === null,
        'Step4 inherited state explains automatic following and hides restore/cancel without a draft')
      const input = m.byLabel('codex 可执行文件')
      await m.type(input, '/draft')
      check(m.query('[data-dsh-cx-cli-restore]') === null && m.query('[data-dsh-cx-cli-cancel]')?.textContent === '取消编辑' && settings.ops.length === 0,
        'Step4 inherited state with unsaved draft offers local cancel only', { ops: settings.ops.length })
      const cancel = m.query('[data-dsh-cx-cli-cancel]')
      await act(async () => {
        cancel.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }))
        input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }))
        cancel.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }))
        cancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        await new Promise(r => setTimeout(r, 60))
      })
      check(settings.ops.length === 0 && input.value === '/base' && m.query('[data-dsh-cx-cli-cancel]') === null
        && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'inherited' && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
        'Step4 cancel editing discards inherited draft without blur/click writing', { ops: settings.ops.length, value: input.value, alert: m.query('[data-dsh-cx-alert]')?.textContent })
      await m.blur(input)
      check(settings.ops.length === 0, 'Step4 later blur after cancel writes nothing')
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/typed', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/typed' } })
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      check(m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'explicit' && m.query('[data-dsh-cx-cli-status]')?.textContent === '当前使用自定义路径。'
        && m.query('[data-dsh-cx-cli-restore]')?.textContent === '恢复基础值' && m.query('[data-dsh-cx-cli-restore]')?.getAttribute('title') === '恢复基础值'
        && m.query('.dsh-cx023-cli-row [data-dsh-cx-cli-restore]') === null,
        'Step4 explicit state renders restore-base action below the input row, not beside the input')
      const input = m.byLabel('codex 可执行文件')
      await m.type(input, '/ime-cancel')
      await act(async () => { input.dispatchEvent(new window.Event('compositionstart', { bubbles: true })); await new Promise(r => setTimeout(r, 10)) })
      const cancel = m.query('[data-dsh-cx-cli-cancel]')
      await act(async () => {
        cancel.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }))
        input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }))
        cancel.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }))
        cancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        input.dispatchEvent(new window.Event('compositionend', { bubbles: true }))
        await new Promise(r => setTimeout(r, 60))
      })
      check(settings.ops.length === 0 && input.value === '/typed' && m.query('[data-dsh-cx-cli-cancel]') === null
        && m.query('[data-dsh-cx-cli-restore]')?.textContent === '恢复基础值' && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === '',
        'Step4 cancel editing during composition discards draft without commit', { ops: settings.ops.length, value: input.value, alert: m.query('[data-dsh-cx-alert]')?.textContent })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/weird', base: { codexBin: '/base' }, user: { models: ['a'] } })
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      if (ops[0]?.op === 'unset' && ops[0]?.path?.[0] === 'codexBin') {
        self.value.codexBin = '/base'; self.revision += 1
        return { ok: true, value: self.entry() }
      }
      return self.doMutate(ns, ops, expected)
    } }
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      check(m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'unknown' && m.query('[data-dsh-cx-cli-status]')?.textContent === '暂时无法确认路径来源。'
        && m.query('[data-dsh-cx-cli-restore]')?.textContent === '恢复基础值' && m.query('[data-dsh-cx-cli-cancel]') === null,
        'Step4 unknown path source is stated without claiming inheritance and keeps available restore action')
      await m.click(m.query('[data-dsh-cx-cli-restore]'))
      await m.tick(120)
      check(settings.ops.length === 1 && settings.ops[0].ops[0].op === 'unset' && settings.ops[0].ops[0].path[0] === 'codexBin' && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'inherited',
        'Step4 unknown state restore uses existing unset path and settles by readback', { ops: settings.ops.length, status: m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') })
    } finally { await m.cleanup() }
  }
  {
    const gate = Promise.withResolvers()
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/base', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/base' } })
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      if (ops[0]?.op !== 'unset' || ops[0]?.path?.[0] !== 'codexBin') return self.doMutate(ns, ops, expected)
      await gate.promise
      self.value.codexBin = '/base'; self.user = { ...self.user, codexBin: '/base' }; self.revision += 1
      return { ok: true, value: self.entry() }
    } }
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      check(m.query('[data-dsh-cx-cli-status]')?.textContent === '与上层路径相同，但不会自动跟随变化。' && m.query('[data-dsh-cx-cli-restore]')?.textContent === '尝试恢复继承',
        'Step4 base-value state offers try-restore with accurate follow copy')
      await m.click(m.query('[data-dsh-cx-cli-restore]'))
      await m.tick(40)
      check(settings.ops.length === 1 && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
        && !m.query('[data-dsh-cx-cli-status]')?.textContent.includes('已恢复基础路径'),
        'Step4 base-value result notice is not claimed before write readback', { ops: settings.ops.length, status: m.query('[data-dsh-cx-cli-status]')?.textContent })
      await act(async () => { gate.resolve(); await new Promise(r => setTimeout(r, 120)) })
      check(settings.ops.length === 1 && settings.ops[0].ops[0].op === 'unset' && (m.query('[data-dsh-cx-alert]')?.textContent ?? '') === ''
        && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
        && m.query('[data-dsh-cx-cli-status]')?.textContent === '已恢复基础路径，但当前配置仍保留此路径，不会自动跟随上层变化。',
        'Step4 base-value result notice appears only after successful readback', { ops: settings.ops.length, status: m.query('[data-dsh-cx-cli-status]')?.textContent, alert: m.query('[data-dsh-cx-alert]')?.textContent })
    } finally { gate.resolve(); await m.cleanup() }
  }
})
await test('Step4 CLI restore result requires confirmed write and blur protection covers restore/cancel targets', async () => {
  const mk = () => ({ protocolVersion: 1, snapshot: { instanceId: 'i-s4b', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true, visibleRows: ['a', 'b'].map(id => ({ id, name: id.toUpperCase(), efforts: ['low'], defaultEffort: 'low' })) } })
  const routes = { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }
  {
    const gate = Promise.withResolvers()
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/base', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/base' } })
    settings.hook = { mutate: async (self, ns, ops, expected) => { await gate.promise; return { ok: false, error: { code: 'settings/forbidden' } } } }
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      await m.click(m.query('[data-dsh-cx-cli-restore]'))
      await m.tick(40)
      settings.writable = false; settings.revision += 1
      await act(async () => { m.emit('settings/document-updated', NS, settings.revision); await new Promise(r => setTimeout(r, 60)) })
      check(settings.ops.length === 1 && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
        && m.query('[data-dsh-cx-cli-status]')?.textContent === '与上层路径相同，但不会自动跟随变化。',
        'Step4 revoke while restore pending never claims restored success', { ops: settings.ops.length, status: m.query('[data-dsh-cx-cli-status]')?.textContent })
      await act(async () => { gate.resolve(); await new Promise(r => setTimeout(r, 120)) })
      check(m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
        && !m.query('[data-dsh-cx-cli-status]')?.textContent.includes('已恢复基础路径'),
        'Step4 late forbidden ACK after revoke does not leave restored success notice', { status: m.query('[data-dsh-cx-cli-status]')?.textContent })
    } finally { gate.resolve(); await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/custom', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/custom' } })
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      if (ops[0]?.op === 'unset' && ops[0]?.path?.[0] === 'codexBin') {
        self.value.codexBin = '/base'; self.user = { ...self.user, codexBin: '/base' }; self.revision += 1
        return { ok: true, value: self.entry() }
      }
      return self.doMutate(ns, ops, expected)
    } }
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      check(m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'explicit' && m.query('[data-dsh-cx-cli-restore]')?.textContent === '恢复基础值',
        'Step4 explicit custom path offers restore-base action')
      await m.click(m.query('[data-dsh-cx-cli-restore]'))
      await m.tick(140)
      check(settings.ops.length === 1 && settings.ops[0].ops[0].op === 'unset' && m.query('[data-dsh-cx-cli-status]')?.getAttribute('data-dsh-cx-cli-status') === 'base-value'
        && m.query('[data-dsh-cx-cli-status]')?.textContent === '已恢复基础路径，但当前配置仍保留此路径，不会自动跟随上层变化。',
        'Step4 explicit to explicit-base restore shows confirmed readback result despite model inventory drop', { ops: settings.ops.length, status: m.query('[data-dsh-cx-cli-status]')?.textContent })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/custom', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/custom' } })
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      if (ops[0]?.op === 'unset' && ops[0]?.path?.[0] === 'codexBin') {
        self.value.codexBin = '/base'; delete self.user.codexBin; self.revision += 1
        return { ok: true, value: self.entry() }
      }
      return self.doMutate(ns, ops, expected)
    } }
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      const input = m.byLabel('codex 可执行文件')
      await m.type(input, '/draft')
      const restore = m.query('[data-dsh-cx-cli-restore]')
      await act(async () => {
        restore.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }))
        input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }))
        restore.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }))
        restore.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        await new Promise(r => setTimeout(r, 140))
      })
      check(settings.ops.length === 1 && settings.ops[0].ops[0].op === 'unset' && settings.ops[0].ops[0].path[0] === 'codexBin'
        && !settings.ops.some(row => row.ops.some(op => op.op === 'set')),
        'Step4 clicking restore with an unsaved draft performs only unset, never a prior draft set', { ops: settings.ops })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/custom', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/custom' } })
    settings.hook = { mutate: async (self, ns, ops, expected) => {
      if (ops[0]?.op === 'unset' && ops[0]?.path?.[0] === 'codexBin') {
        self.value.codexBin = '/base'; delete self.user.codexBin; self.revision += 1
        return { ok: true, value: self.entry() }
      }
      return self.doMutate(ns, ops, expected)
    } }
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      const input = m.byLabel('codex 可执行文件')
      await m.type(input, '/tab-cancel')
      const cancel = m.query('[data-dsh-cx-cli-cancel]')
      await act(async () => { input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: cancel })); await new Promise(r => setTimeout(r, 50)) })
      check(settings.ops.length === 0 && input.value === '/tab-cancel' && m.query('[data-dsh-cx-cli-cancel]') !== null,
        'Step4 tab focus to cancel does not commit draft on blur')
      await m.click(m.query('[data-dsh-cx-cli-cancel]'))
      check(settings.ops.length === 0 && input.value === '/custom' && m.query('[data-dsh-cx-cli-cancel]') === null,
        'Step4 keyboard-reached cancel discards draft with zero writes', { ops: settings.ops.length, value: input.value })
      await m.type(input, '/tab-restore')
      const restore = m.query('[data-dsh-cx-cli-restore]')
      await act(async () => { input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: restore })); await new Promise(r => setTimeout(r, 50)) })
      check(settings.ops.length === 0 && input.value === '/tab-restore' && m.query('[data-dsh-cx-cli-cancel]') !== null,
        'Step4 tab focus to restore does not commit draft on blur')
      await m.click(m.query('[data-dsh-cx-cli-restore]'))
      await m.tick(140)
      check(settings.ops.length === 1 && settings.ops[0].ops[0].op === 'unset', 'Step4 keyboard-reached restore sends only unset', { ops: settings.ops })
    } finally { await m.cleanup() }
  }
  {
    const settings = new FakeSettings({ routes, models: ['a'], cli: '/custom', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/custom' } })
    const m = await mount({ settings, readCatalog: async () => mk(), settle: 70 })
    try {
      const input = m.byLabel('codex 可执行文件')
      await m.type(input, '/normal-blur')
      await act(async () => { input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: document.body })); await new Promise(r => setTimeout(r, 120)) })
      check(settings.ops.length === 1 && settings.ops[0].ops[0].op === 'set' && settings.ops[0].ops[0].value === '/normal-blur',
        'Step4 ordinary blur to unrelated target still commits CLI draft once', { ops: settings.ops })
    } finally { await m.cleanup() }
  }
})

await test('S6 dedicated settings: one saved pair, new default and shared range', async () => {
  const row = { displayName: 'OpenAI (Codex CLI)', mode: 'chat' }
  const candidates = ['a', 'b'].map((id, i) => {
    const defaultEffort = i ? 'medium' : 'low'
    return { id, name: id, efforts: [defaultEffort, 'high'], defaultEffort }
  })
  const settings = new FakeSettings({ routes: { 'codex-cli': row }, models: ['a', 'b'], refreshToken: 1 })
  const dto = { protocolVersion: 1, routeState: { registered: [{ provider: 'codex-cli', ...row, builtin: true }], rejected: [] },
    snapshot: { instanceId: 's6', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli', mode: 'chat' }],
      status: 'ready', fresh: true, complete: true, visibleRows: candidates } }
  const base = { context: 'c1', revision: 0, selection: { model: 'a', effort: { kind: 'auto' } }, candidates, writable: false }
  const writes = []
  let view = base
  let outcome
  const delegation = async req => {
    if (!req) return view
    writes.push(req)
    if (outcome) return outcome()
    view = { ...view, revision: req.revision + 1, selection: req.selection }
    return { status: 'applied', revision: view.revision }
  }
  const m = await mount({ settings, readCatalog: async () => dto, delegation })
  const choice = field => m.query('[data-codex-choice=' + field + ']')
  const change = (field, value) => act(async () => {
    const select = choice(field)
    select.value = value
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  const save = () => m.query('[data-codex-save]')
  const reload = () => m.click(m.query('[data-codex-reload]'))
  const status = () => m.query('[data-codex-delegation]')?.dataset.codexDelegation
  try {
    await m.tick()
    check(choice('model')?.disabled && choice('effort')?.disabled && !save() && m.text().includes('出厂默认 · 已生效 · 只读'),
      'a read-only delegation response never exposes save, even to a shared settings owner')
    view = { ...base, writable: true }
    await reload()
    await change('effort', 'low')
    await change('model', 'b')
    check(choice('effort').value === '' && save().disabled && m.text().includes('不支持原档位') && writes.length === 0,
      'no implicit Auto fallback or save for unsupported effort')
    await change('effort', 'high')
    await m.click(save())
    check(writes[0]?.selection.model === 'b' && writes[0]?.selection.effort.id === 'high' && writes[0]?.revision === 0
      && m.text().includes('已保存 · 已生效') && m.byLabel('启用模型 b').title.includes('专用委派默认'), 'applied pair becomes the protected default')
    await change('effort', 'auto')
    await m.click(save())
    check(writes.length === 2 && writes[1].revision === 1 && writes[1].selection.effort.kind === 'auto'
      && save().disabled && m.text().includes('自动 · medium'), 'second save on the same mount uses current revision and Auto intent')
    view = { ...base, writable: true, revision: 3 }
    await m.click(m.byLabel('启用模型 a'))
    check(!settings.ops.length && choice('model').value === 'a' && m.byLabel('启用模型 a').title.includes('专用委派默认'),
      'a newly promoted default in another tab is not disabled on stale display')
    view = { ...view, candidates: [candidates[1]], invalid: 'unavailable' }
    await reload()
    check(choice('model').value === 'a' && choice('effort').disabled && save().disabled && m.text().includes('默认模型不可用'),
      'unavailable saved target is visible but not silently replaced')
    view = { ...base, writable: true, revision: 4 }
    for (const [expected, result] of [
      ['dedicatedConflict', () => ({ status: 'conflict' })],
      ['dedicatedReload', () => ({ status: 'reload-required' })],
      ['dedicatedUnknown', () => { throw Error('lost reply') }],
      ['dedicatedDenied', () => { throw { code: 'remote-access/denied' } }],
    ]) {
      await reload()
      await change('effort', 'high')
      outcome = result
      const n = writes.length
      await m.click(save())
      check(writes.length === n + 1 && status() === expected && !m.text().includes('已保存 · 已生效')
        && (expected === 'dedicatedDenied' ? !choice('model') : save().disabled), expected + ': no blind retry or false confirmation')
    }
  } finally { await m.cleanup() }
})

await test('S6 shared range: guard every narrowing, not just the switch click', async () => {
  const row = { displayName: 'OpenAI (Codex CLI)', mode: 'chat' }
  const candidates = ['a', 'b'].map(id => ({ id, name: id, efforts: ['low'], defaultEffort: 'low' }))
  const dto = { protocolVersion: 1, routeState: { registered: [{ provider: 'codex-cli', ...row, builtin: true }], rejected: [] },
    snapshot: { instanceId: 's6', sourceEpoch: 1, snapshotGeneration: 1, routes: [{ provider: 'codex-cli', mode: 'chat' }],
      status: 'ready', fresh: true, complete: true, visibleRows: candidates } }
  for (const mode of ['failed', 'enable', 'absent', 'retry', 'conflict', 'restore']) {
    let model = 'a', failure
    dto.routeState.dedicatedRegistered = mode !== 'absent'
    const delegation = async () => {
      if (failure) throw { code: failure }
      return { context: 'c', revision: 1, selection: { model, effort: { kind: 'auto' } }, candidates, writable: false }
    }
    const models = mode === 'restore' ? [] : mode === 'enable' ? ['a'] : ['a', 'b']
    const settings = new FakeSettings({ routes: { 'codex-cli': row }, models, user: { models }, refreshToken: 1 })
    const seedStorage = mode === 'restore' ? { ['dsh-codexcli.pending.' + NS]: JSON.stringify({ models: ['b'], token: 1 }) } : undefined
    const m = await mount({ settings, readCatalog: async () => dto, delegation, seedStorage })
    const toggle = id => m.click(m.byLabel('启用模型 ' + id))
    const reload = () => m.click(m.query('[data-codex-reload]'))
    const restore = () => m.click(m.query('[data-dsh-cx-legacy-restore]'))
    try {
      await m.tick()
      if (mode === 'restore') {
        await restore()
        check(!settings.ops.length && m.query('[data-dsh-cx-legacy-error]')?.textContent.includes('专用委派默认模型'), 'legacy restore cannot drop the current default')
        if (!settings.ops.length) {
          model = 'b'
          await restore()
          check(settings.ops.length === 1 && settings.value.models.join() === 'b', 'safe legacy restore remains possible after default changes')
        }
      } else if (mode === 'retry' || mode === 'conflict') {
        settings.hook = { mutate: async self => {
          self.hook = null
          model = 'b'
          if (mode === 'conflict') self.external({ cwd: '/other' })
          return { ok: false, error: { code: mode === 'retry' ? 'settings/rejected' : 'settings/conflict' } }
        } }
        await toggle('b')
        if (mode === 'retry') {
          await reload()
          await m.click(m.buttonsByText('重试')[0])
        }
        check(settings.ops.length === 1 && settings.value.models.join() === 'a,b' && m.query('[data-dsh-cx-note]')?.textContent.includes('专用委派默认模型'),
          mode + ': no second write after another tab promotes the target')
      } else {
        failure = 'transport/unknown'
        if (mode !== 'absent') await reload()
        else check(!m.query('[data-codex-delegation]'), 'no misleading unavailable panel for a confirmed absent tool')
        await toggle(mode === 'failed' ? 'a' : 'b')
        if (mode === 'failed') {
          check(!settings.ops.length && settings.value.models.join() === 'a,b', 'unconfirmed default blocks narrowing after a failed reload')
          failure = undefined
          await reload()
          await toggle('b')
          check(settings.ops.length === 1 && settings.value.models.join() === 'a', 'safe narrowing recovers after reload')
        } else {
          check(settings.ops.length === 1 && settings.value.models.join() === (mode === 'enable' ? '' : 'a'),
            mode + ': expansion or confirmed absence of dedicated tool does not lock the range')
        }
      }
    } finally { await m.cleanup() }
  }
})

await test('R7 real slots: one snapshot, direct save, stale completion and tier filtering', async () => {
  const assert = (await import('node:assert/strict')).default
  const slots = new Map(), writes = [], reads = []
  const S = 'default', F = 'priority', U = 'ultrafast'
  let strings, resolveLate, finishSave, turnView, readGate, connection = { id: 1 }
  const listeners = new Set()
  const selection = new Map()
  const face = {
    async read({ sessionId }) {
      reads.push(sessionId)
      if (sessionId === 'slow') await new Promise(resolve => { resolveLate = resolve })
      const selected = selection.get(sessionId) ?? (sessionId === 'slow' ? F : 'follow')
      const effective = selected === 'follow' ? turnView?.defaultSpeed ?? S : selected
      const value = {
        context: sessionId, revision: writes.length, writable: true, status: 'ready',
        available: sessionId === 'none' ? [S] : sessionId === 'ultra' ? [S, U] : [S, F],
        effective, selection: selected, defaultSpeed: S, wantsAcceleration: effective !== S, ...turnView,
      }
      if (readGate) await readGate.promise
      return { ok: true, value }
    },
    async save(request) {
      writes.push(request)
      if (request.sessionId === 'pending') await new Promise(resolve => { finishSave = resolve })
      if (request.sessionId === 'conflict') return { ok: true, value: { status: 'conflict' } }
      selection.set(request.sessionId, request.selection)
      return { ok: true, value: { status: 'applied', revision: writes.length } }
    },
  }
  const state = { current: { provider: 'codex-cli', model: 'test' }, routable: true, status: 'ready' }
  const store = { getSnapshot: () => state, subscribe: () => () => {} }
  const generation = { getSnapshot: () => connection, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) } }
  const ctx = {
    get: () => ({ generation }), effect: fn => fn(), inject: (_, fn) => fn(ctx),
    modelDirectories: { directoryFor: () => ({ store }) },
    remote: { $mount: async () => () => {}, codexCliSpeed: face },
    locale: { register(_, locales) { strings = locales.zh }, bind: () => key => strings[key] },
    slots: { inject: (_, fn) => fn(), register(meta, Component) {
      if (meta.name !== 'conversation.input.dock' || meta.id.endsWith('-speed')) slots.set(meta.name, { meta, Component })
    } },
  }
  record.factory(() => React).apply(ctx)
  const container = document.createElement('div')
  const root = createRoot(container)
  const render = (sessionId, pane = false, running = false) => act(async () => {
    root.render(['right', 'dock', pane ? 'model.pane' : 'model.options'].map(name => {
      const slot = slots.get('conversation.input.' + name)
      assert(slot, 'missing ' + name)
      return React.createElement(slot.Component, {
        ...slot.meta.inject(sessionId), key: name, sessionId, locked: false, session: {},
        useSession: f => f({ running }), useProjection: () => ({ next: state.current }),
      })
    }))
  })
  const get = selector => container.querySelector(selector)
  const press = selector => act(async () => get(selector).click())
  try {
    await render('a')
    assert.deepEqual(reads, ['a'])
    assert(!container.innerHTML.includes('Ultrafast'))
    await press('[role=switch]')
    assert.deepEqual(writes[0], { sessionId: 'a', selection: F, revision: 0, context: 'a' })
    assert.equal(get('[role=img] svg').getAttribute('width'), '12')
    assert.equal(get('[role=switch] svg').getAttribute('width'), '13')
    await press('[role=switch]')
    assert.equal(writes.at(-1).selection, S)
    assert(!get('[role=img]'))
    await press('[role=menuitem]')
    assert.equal(writes.at(-1).selection, 'follow')
    assert(!get('[role=menuitem]'))
    await render('slow')
    await render('none')
    await act(async () => resolveLate())
    assert(!get('button,[role=img]'))
    await render('pending')
    await press('[role=switch]')
    await render('none')
    await act(async () => finishSave())
    assert(!get('button,[role=img]'))
    await render('a')
    await press('[role=switch]')
    assert(get('[role=img]'))
    await act(async () => { connection = null; listeners.forEach(fn => fn()) })
    assert(!get('button,[role=img]'))
    selection.clear()
    await act(async () => { connection = { id: 2 }; listeners.forEach(fn => fn()) })
    assert.equal(get('[role=switch]').getAttribute('aria-checked'), 'false')
    await render('ultra', true)
    assert.deepEqual([...container.querySelectorAll('button')].map(b => b.textContent), ['标准', 'Ultrafast'])
    await render('conflict')
    await press('[role=switch]')
    assert(!get('[role=img]'))
    assert.equal(reads.filter(id => id === 'conflict').length, 2)
    // Keep the same slots mounted: the turn boundary alone must refresh the marker.
    const finish = async (id, next) => {
      await render(id, false, true)
      turnView = next
      await render(id)
    }
    for (const source of ['follow', F]) {
      const id = 'recover-' + source
      const ready = { selection: source, effective: F, wantsAcceleration: true }
      turnView = ready
      await render(id)
      assert(get('[role=img]'))
      const before = reads.length
      await finish(id, {
        selection: source === 'follow' ? 'follow' : null, effective: S, wantsAcceleration: true,
        status: 'unknown', notice: 'unavailable', available: [S],
      })
      assert.deepEqual([...container.querySelectorAll('[role=status]')].map(x => x.textContent),
        [strings.speedFallback], source + ': show one fallback notice')
      assert(!get('[role=img]') && !/Fast|Ultrafast/.test(container.innerHTML))
      await finish(id, ready)
      assert(get('[role=img]') && !get('[role=status]'), source + ': restore marker without reopening')
      assert.equal(reads.length, before + 2)
    }
    for (const source of ['follow', S]) {
      const id = 'standard-' + source
      turnView = { selection: source, effective: S, wantsAcceleration: false, notice: source === S ? 'unavailable' : undefined }
      await render(id)
      const before = reads.length
      await finish(id, turnView)
      assert.equal(reads.length, before, 'Standard needs no end-of-turn refresh')
      assert(!get('[role=img],[role=status]'))
    }
    turnView = undefined
    check(true, 'R7 inherited and explicit acceleration: one fallback, automatic recovery, quiet Standard')
    const focus = () => act(async () => window.dispatchEvent(new Event('focus')))
    const fast = { defaultSpeed: F }
    const lost = { available: [S], status: 'unknown', notice: 'unavailable', wantsAcceleration: true }
    for (const [id, from, to] of [['fallback', fast, lost], ['recovery', lost, fast], ['standard', {}, {}]]) {
      turnView = from
      await render(id, false, true)
      const n = reads.length
      const stale = readGate = Promise.withResolvers()
      await focus()
      turnView = to
      await render(id)
      assert.equal(reads.length, n + 1, 'no parallel read at turn end')
      const fresh = readGate = Promise.withResolvers()
      await act(async () => stale.resolve())
      const pending = !get('[role=img],[role=status]')
      await act(async () => fresh.resolve())
      readGate = undefined
      const notices = [...container.querySelectorAll('[role=status]')].map(x => x.textContent)
      const bolt = !!get('[role=img]')
      check(pending && reads.length === n + (id === 'standard' ? 1 : 2) && bolt === (to === fast)
        && (to === lost ? notices.length === 1 && notices[0] === strings.speedFallback : !notices.length),
        'R7 focus overlaps turn end: ' + id, { pending, reads: reads.length - n, bolt, notices })
    }
    for (const source of ['follow', F]) {
      const id = 'pin-' + source
      const n = writes.length
      turnView = { ...lost, selection: source === 'follow' ? 'follow' : null }
      await render(id)
      assert.equal(writes.length, n)
      assert(!get('[role=img]') && !/Fast|Ultrafast/.test(container.innerHTML))
      const pin = [...container.querySelectorAll('button[role=menuitem]')].find(b => b.textContent.includes('标准'))
      check(!!pin, 'R7 can explicitly select Standard while unavailable: ' + source)
      if (!pin) continue
      turnView = { available: [S], status: 'unknown', notice: 'unavailable' }
      const before = reads.length
      await act(async () => pin.click())
      assert.deepEqual(writes.slice(n), [{ sessionId: id, selection: S, context: id, revision: n }])
      assert.equal(reads.length, before + 1)
      assert(!get('[role=img],[role=status]') && get('[role=menuitem]'))
      turnView = fast
      await focus()
      assert.equal(get('[role=switch]').getAttribute('aria-checked'), 'false')
      await press('[role=menuitem]')
      assert.equal(writes.at(-1).selection, 'follow')
      assert(get('[role=img]') && !get('[role=menuitem]'))
    }
    turnView = undefined
    const n = reads.length
    state.current = { provider: 'other', model: 'test' }
    await render('a')
    assert(!get('button,[role=img]'))
    assert.equal(reads.length, n)
    check(true, 'R7 shared speed view, real save, explicit Standard vs follow, stale reply and provider isolation')
  } finally { await act(async () => root.unmount()) }
})

await test('Transcript activity: ownership, disclosure, sampling and cancellation', async () => {
  let Activity, zh
  const ctx = {
    effect: fn => fn(), locale: { register(_, dict) { zh = dict.zh }, bind: () => key => zh[key] },
    inject: (_, fn) => fn(ctx), uiConversation: { events: { register() {} } },
    remote: {}, slots: { inject: (_, fn) => fn(), register(meta, component) {
      if (meta.name === 'conversation.chat.node' && meta.key === 'codex-cli-activity') Activity = component
    } },
  }
  record.factory(() => React).apply(ctx)
  check(!!Activity, 'production turn activity node registered')
  if (!Activity) return
  const container = document.createElement('div')
  const root = createRoot(container)
  const calls = []
  const readActivity = (req, signal) => new Promise(resolve => calls.push({ req, signal, resolve }))
  const text = () => container.textContent
  const button = () => container.querySelector('button')
  const toggle = () => act(async () => button().click())
  let connection = 1
  const listeners = new Set()
  const generation = { getSnapshot: () => connection, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) } }
  const connect = value => act(async () => { connection = value; listeners.forEach(fn => fn()) })
  const hostChanges = []
  const show = (sessionId, number, { live = true, provider = 'codex-cli', expected, hasContent = true,
    open = false, reason = 'completed', folding = true } = {}) => act(async () => {
    const turn = { turn: number, status: live ? 'open' : 'closed', end: live ? undefined : { data: { reason: { kind: reason } } } }
    root.render(React.createElement(Activity, {
      sessionId, generation, progressT: key => zh[key], readActivity,
      node: { location: { turn }, data: { route: provider, expected } },
      turnProcess: { foldable: false, hasContent, open, setOpen: value => hostChanges.push(value) },
      useSession: fn => fn({ running: live }),
      usePresentation: fn => fn({ foldCompletedTurns: folding }),
      useProjection: () => ({ lastUsed: { provider }, current: { provider: 'different' } }),
    }))
  })
  const resolve = (call, labels, state = 'running', extra = {}) => act(async () => {
    call.resolve({ ok: true, value: { available: true, turns: [{
      ...call.req, state, startedAt: Date.now(), omittedSteps: 0, codexThreadId: 'thread', codexTurnId: 'first',
      steps: labels.map((label, id) => ({ id: String(id), kind: 'command', ...(typeof label === 'string' ? { label, state } : label) })),
      ...extra,
    }] } })
  })
  const delay = ms => act(async () => { await new Promise(r => setTimeout(r, ms)) })
  const poll = async () => {
    const before = calls.length
    await delay(570)
    check(calls.length === before + 1, 'one more live sample for the open DSH turn')
    return calls.at(-1)
  }
  const closed = { live: false }
  const done = name => ({ label: '@1:read:' + name, state: 'completed' })
  const read = '@1:read:adapter.ts'
  try {
    await show('p', 1, closed)
    await show('p', 1, { provider: 'other' })
    await show('p', 1, { expected: 'other' })
    check(!calls.length, 'folded history, other routes and stale lastUsed before a route switch do not poll')
    await show('p', 1)
    await show('c', 2, { provider: 'codex-cli-agent' })
    await resolve(calls[1], [])
    await resolve(calls[0], ['@1:read:STALE'])
    check(calls[0].signal.aborted && !container.childElementCount, 'switch aborts pending read; late response cannot replace empty activity')
    await resolve(await poll(), ['echo /private/SECRET'])
    check(text().includes('正在运行命令') && !container.innerHTML.includes('SECRET'), 'unsafe raw label never appears')
    await show('c', 2, closed)
    await delay(570)
    check(calls.length === 3 && !text(), 'native collapse removes live view and cancels polling')
    await show('c', 3)
    await act(async () => calls[3].resolve({ ok: false, error: { code: 'remote-access/denied' } }))
    await delay(570)
    check(calls.length === 4 && !text(), 'denied read stops rather than retrying indefinitely')
    await show('c', 4)
    await show('c', 4, closed)
    await resolve(calls[4], ['@1:read:LATE'])
    check(calls[4].signal.aborted && !text(), 'closed turn cannot be relit by an old response')

    await show('c', 5)
    const prior = [done('a'), done('b'), done('c')]
    await resolve(calls.at(-1), [...prior, read])
    check(text().includes('正在读取 adapter.ts') && text().includes('已读 3 个文件')
      && !/Codex|\d:\d\d/.test(text()), 'three successful distinct previous reads, no duplicate clock')
    await toggle()
    const list = container.querySelector('ol')
    check(list && button().getAttribute('aria-controls') === list.id && button().getAttribute('aria-expanded') === 'true'
      && text().includes('1 项进行中') && text().split('adapter.ts').length === 2, 'one named list, current action not repeated')
    await resolve(await poll(), [...prior, read, '@1:search'])
    check(button().getAttribute('aria-expanded') === 'true' && text().includes('2 项进行中') && list.children.length === 5,
      'sampling updates the open list in place')
    await toggle()
    check(text().includes('正在读取 adapter.ts') && text().includes('正在搜索代码') && !text().includes('已读')
      && container.querySelectorAll('button').length === 1, 'both overlapping commands visible with one disclosure, no suffix')
    await resolve(await poll(), [done('a'), done('a'), read])
    check(!text().includes('个文件') && text().includes('已执行 2 步'), 'same name does not imply distinct files')
    await resolve(await poll(), [done('a'), done('b'), { ...done('c'), state: 'failed' }, read])
    check(!text().includes('个文件'), 'failure breaks the consecutive group')
    await resolve(await poll(), [...prior, read], 'running', { omittedSteps: 3 })
    check(!text().includes('个文件') && text().includes('adapter.ts') && !text().includes('省略'),
      'omissions prevent an unreliable file count without replacing the current action')
    await toggle()
    check(button().textContent.includes('共 7 步') && button().textContent.includes('1 项进行中')
      && button().textContent.includes('省略 3 步') && text().split('省略').length === 2,
      'expanded live heading carries total, running and omitted counts exactly once')
    await toggle()
    await resolve(await poll(), [...prior, done('adapter.ts')])
    check(text().includes('已执行 4 步') && !text().includes('正在'), 'between steps reports count only')
    await resolve(await poll(), [read], 'completed')
    check(!text(), 'Codex completion clears live actions without sealing the DSH turn')
    const next = await poll()
    check(next.req.turn === 5, 'same DSH turn after steer')
    await resolve(next, ['@1:read:next.ts'], 'running', { codexTurnId: 'second' })
    check(text().includes('next.ts') && !text().includes('adapter.ts'), 'steer replaces rather than appends')
    await resolve(await poll(), [read], 'running', { startedAt: 1 })
    check(text().includes('next.ts') && !text().includes('adapter.ts'), 'late sample from an older attempt cannot replace the new one')
    await resolve(await poll(), [read], 'completed', { codexTurnId: 'first' })
    check(text().includes('next.ts'), 'retired execution cannot clear the new attempt even with a later timestamp')
    await toggle()
    await show('c', 5, { ...closed, hasContent: false })
    const last = calls.length
    await resolve(calls.at(-1), [], 'completed', { codexTurnId: 'second' })
    await delay(570)
    check(!text() && calls.length === last, 'DSH close stops polling; empty final execution never falls back')
    await show('c', 6)
    await resolve(calls.at(-1), [read])
    await toggle()
    await show('c', 6, closed)
    check(!text(), 'DSH close folds even when live was open')
    await show('c', 6, { ...closed, open: true })
    await resolve(calls.at(-1), ['@1:read:目录 A.ts', '@1:read:/SECRET', '@1:read:-SECRET', '@1:search:SECRET', 'zsh'], 'completed')
    check(button()?.getAttribute('aria-expanded') === 'false' && text().includes('已执行 5 步') && !text().includes('目录 A.ts'),
      'opening duration shows count only, even after expanded live activity')
    await toggle()
    check(!hostChanges.length && text().includes('目录 A.ts') && !/SECRET|zsh/.test(container.innerHTML),
      'step toggle is local; complete tags only, old executable stays generic')
    await show('c', 6, closed)
    check(!text() && !button(), 'closed native process leaves no second entry')
    await show('c', 6, { ...closed, open: true })
    await resolve(calls.at(-1), ['@1:read:目录 A.ts'], 'completed')
    check(button()?.getAttribute('aria-expanded') === 'true' && text().includes('目录 A.ts'), 'outer reopen retains details')
    await toggle()
    check(!hostChanges.length && !text().includes('目录 A.ts'), 'closing details leaves host alone')
    for (const reason of ['error', 'interrupted', 'aborted']) {
      await show(reason, 1, { ...closed, open: true, reason })
      await resolve(calls.at(-1), ['@1:listFiles:src'], 'failed')
      check(button()?.getAttribute('aria-expanded') === 'false', reason + ' has content but no operable native disclosure')
      await toggle()
      check(text().includes('浏览目录 src') && text().includes('未成功'), 'failed item not shown as completed')
    }
    await show('verbose', 1, { ...closed, folding: false })
    await resolve(calls.at(-1), [read], 'unknown')
    check(!button() && !text().includes('正在') && text().includes('结果未知'), 'unfolded host and cold unknown never imply running or success')
    await show('c', 7, { provider: 'codex-cli-work' })
    const stale = calls.at(-1)
    await connect(undefined)
    await resolve(stale, [read])
    check(stale.signal.aborted && !text(), 'disconnect suppresses late data')
    await connect(2)
    await resolve(calls.at(-1), ['@1:search'])
    check(text().includes('正在搜索代码'), 'reconnect reads under new identity')
    const hide = hidden => act(async () => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const pending = await poll()
    await hide(true)
    await resolve(pending, [read])
    check(pending.signal.aborted && !text(), 'hidden page aborts and ignores delayed data')
    await hide(false)
    await resolve(calls.at(-1), [read])
    check(text().includes('adapter.ts'), 'foreground resumes from a new sample')
    const command = { label: '@1:command', state: 'completed' }
    const batch = Array.from({ length: 31 }, (_, i) => i % 8 === 7 ? { ...command, state: 'failed' } : command)
    const lines = () => [...container.querySelectorAll('li')].map(li => li.textContent)
    await show('commands', 1)
    await resolve(calls.at(-1), batch)
    check(button().textContent.includes('已执行 31 步'), 'collapsed count is independent of command groups')
    await toggle()
    const grouped = lines()
    check(grouped.length === 7 && grouped.every((line, i) => line === (i % 2 ? '运行命令未成功' : '运行了 7 条命令')),
      '31 commands retain three individual failures in order', grouped)
    await resolve(await poll(), [command, command, '@1:command', command, done('a'), command, command])
    check(lines().join('|') === '运行了 2 条命令|运行命令执行中|运行命令|读取 a|运行了 2 条命令',
      'running and named actions break runs; one success keeps its label', lines())
    await resolve(await poll(), Array(50).fill(command), 'running', { omittedSteps: 55 })
    check(lines().length === 1 && lines()[0] === '运行了 50 条命令' && text().includes('已执行 105 步') && text().includes('省略 55 步'),
      '105 total groups only the 50 retained commands')
    await resolve(await poll(), batch, 'running', { omittedSteps: 55 })
    check(lines().length === 7 && lines().join('|') === grouped.join('|') && text().includes('已执行 86 步'),
      'failures still separate retained commands after omissions')
    await show('commands', 1, { ...closed, open: true })
    await resolve(calls.at(-1), batch, 'completed')
    check(!lines().length, 'closed details do not leak from another turn or live mode')
    await toggle()
    check(lines().length === 7 && lines().join('|') === grouped.join('|'), 'native history uses the same command groups')
    await show('commands', 2, { ...closed, open: true })
    await resolve(calls.at(-1), Array(31).fill(command), 'completed')
    check(!lines().length, 'closed details do not leak from another turn or live mode')
    await toggle()
    check(lines().length === 1 && lines()[0] === '运行了 31 条命令' && text().includes('已执行 31 步'),
      'all successful commands collapse within just this turn')
    // jsdom has no layout. Supply geometry only; the real turn node owns scroll policy.
    await show('rolling', 1)
    const items = n => Array.from({ length: n }, (_, i) => done('step-' + (i + 1)))
    await resolve(calls.at(-1), items(8))
    const ol = container.querySelector('ol')
    const end = () => Math.max(0, (ol.children.length - 5) * 25)
    let position = 0
    Object.defineProperties(ol, {
      scrollHeight: { get: () => ol.children.length * 25 },
      clientHeight: { value: 125 },
      scrollTop: { get: () => position, set: value => { position = Math.min(value, end()) } },
    })
    const scroll = value => act(async () => {
      ol.scrollTop = value
      ol.dispatchEvent(new Event('scroll'))
    })
    await toggle()
    check(ol.tabIndex === 0 && position === 75, 'long list opens at the end of the simulated viewport and is keyboard reachable')
    await scroll(25)
    await resolve(await poll(), items(9))
    check(position === 25, 'reading earlier steps suspends following')
    await scroll(end())
    await resolve(await poll(), items(10))
    check(position === 125, 'returning to the end resumes following')
    await scroll(0)
    await toggle()
    await toggle()
    check(position === 125, 'reopening a scrolled list starts at the latest retained steps')
    let observe
    globalThis.IntersectionObserver = class {
      constructor(fn) { observe = isIntersecting => fn([{ isIntersecting }]) }
      observe() {}
      disconnect() {}
    }
    const before = calls.length
    await show('past', 8, { ...closed, hasContent: false })
    await act(async () => observe(false))
    check(calls.length === before, 'offscreen history does not read')
    await act(async () => observe(true))
    await resolve(calls.at(-1), [read], 'completed')
    await delay(570)
    check(calls.length === before + 1 && button()?.getAttribute('aria-expanded') === 'false', 'visible history reads a single key once, no timer')
  } finally {
    await act(async () => root.unmount())
    delete document.hidden
    delete globalThis.IntersectionObserver
  }
})
await test('S3 models footer entry opens the existing Codex CLI section', async () => {
  const validCatalog = async () => ({
    protocolVersion: 1,
    snapshot: {
      instanceId: 'test', sourceEpoch: 1, snapshotGeneration: 2, routes: [{ provider: 'codex-cli', mode: 'chat' }],
      status: 'ready', complete: true, fresh: true,
      visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }],
    },
  })
  const PAGE_ID = 'dsh-provider-codexcli'
  const rows = [{ id: 'general' }, { id: 'models' }, { id: PAGE_ID }]
  let activeId = 'general'
  const navigation = {
    last: undefined,
    open(target) {
      this.last = target
      activeId = rows.some(row => row.id === target.section) ? target.section : 'general'
    },
  }
  const settings = new FakeSettings({ routes: { 'codex-cli': { displayName: 'OpenAI (Codex CLI)', mode: 'chat' } }, cli: '/saved/codex' })
  let reads = 0
  const m = await mount({
    settings, navigation,
    readCatalog: async () => { reads += 1; return validCatalog() },
  })
  try {
    check(m.footerRegistration !== undefined && m.footerRegistration.meta.id === 'codex-cli-manage',
      'S3 footer entry registers once when settings navigation is available')
    check(m.query('.dsh-cx023-header h1')?.textContent === 'Codex CLI'
      && m.byLabel('codex 可执行文件') !== null && m.buttonsByText('获取可用模型').length === 1
      && m.query('.dsh-cx023-version')?.textContent === `当前插件版本 v${PACKAGE_VERSION}`,
    'S3 existing section keeps its title, path input, catalogue control and plugin version')
    const holder = document.createElement('div')
    document.body.appendChild(holder)
    const footerRoot = createRoot(holder)
    try {
      const entry = m.footerRegistration
      await act(async () => { footerRoot.render(React.createElement(entry.component, entry.meta.inject?.() ?? {})) })
      const button = holder.querySelector('button')
      check(button !== null && button.tagName === 'BUTTON' && button.type === 'button'
        && button.tabIndex === 0 && !button.disabled && button.textContent === '管理 Codex CLI →',
      'S3 zh footer renders the keyboard-reachable Manage Codex CLI entry', button?.textContent)
      button?.focus()
      check(button !== null && document.activeElement === button, 'S3 footer entry can receive focus')
      const readsBefore = reads
      await act(async () => {
        button?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        await new Promise(resolve => setTimeout(resolve, 15))
      })
      check(activeId === PAGE_ID && navigation.last?.section === PAGE_ID,
        'S3 footer click opens the existing plugin section by its page id', navigation.last)
      check(reads === readsBefore && settings.ops.length === 0,
        'S3 opening the footer entry neither reads the catalogue nor writes settings', { reads, writes: settings.ops.length })
      navigation.open({ section: NS })
      check(activeId !== PAGE_ID, 'S3 negative control: configuration namespace ROW_ID does not navigate to the plugin section')
    } finally {
      await act(async () => footerRoot.unmount())
      holder.remove()
    }
  } finally { await m.cleanup() }

  const en = await mount({ lang: 'en', navigation: { open() {} }, readCatalog: validCatalog })
  try {
    const entry = en.footerRegistration
    const holder = document.createElement('div')
    document.body.appendChild(holder)
    const footerRoot = createRoot(holder)
    try {
      await act(async () => { footerRoot.render(React.createElement(entry.component, entry.meta.inject?.() ?? {})) })
      check(holder.querySelector('button')?.textContent === 'Manage Codex CLI', 'S3 en footer uses the localized entry label')
    } finally {
      await act(async () => footerRoot.unmount())
      holder.remove()
    }
  } finally { await en.cleanup() }

  const plain = await mount({ readCatalog: validCatalog })
  try {
    check(plain.footerRegistration === undefined
      && plain.query('.dsh-cx023-header h1')?.textContent === 'Codex CLI',
    'S3 without settings navigation no footer entry is registered and the existing section still renders')
  } finally { await plain.cleanup() }
})

await test('S4 CLI version and effective configuration source display', async () => {
  const catalog = (cliVersion, routes = [{ provider: 'codex-cli', mode: 'chat' }]) => ({
    protocolVersion: 1,
    ...(cliVersion === undefined ? {} : { cliVersion }),
    snapshot: {
      instanceId: 'test', sourceEpoch: 1, snapshotGeneration: 2, routes,
      status: 'ready', complete: true, fresh: true,
      visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }],
    },
  })
  let current = '0.180.0'
  const settings = new FakeSettings({ routes: { 'codex-cli': { displayName: 'OpenAI (Codex CLI)', mode: 'chat' } }, cli: '' })
  const m = await mount({ settings, readCatalog: async () => catalog(current) })
  try {
    const info = () => m.query('[data-dsh-cx-cli-info]')?.textContent ?? ''
    check(info() === 'CLI 版本 0.180.0 · 配置来源 PATH', 'S4 shows confirmed handshake version and PATH source', info())
    const input = m.byLabel('codex 可执行文件')
    await m.type(input, '/test/cli-b')
    check(info() === 'CLI 版本 0.180.0 · 配置来源 PATH', 'S4 unsaved draft does not change the shown source or version', info())
    current = undefined
    await m.blur(input)
    await m.tick(110)
    check(settings.value.codexBin === '/test/cli-b', 'S4 blur saves the custom CLI path')
    check(info() === 'CLI 版本未确认 · 配置来源 自定义路径', 'S4 saved source waits for a fresh read instead of showing the old version', info())
    current = '0.181.2'
    await m.click(m.buttonsByText('获取可用模型')[0])
    await m.tick(70)
    check(info() === 'CLI 版本 0.181.2 · 配置来源 自定义路径', 'S4 manual catalogue read shows the new confirmed version', info())
  } finally { await m.cleanup() }

  const en = await mount({
    lang: 'en',
    settings: new FakeSettings({ routes: { 'codex-cli': { displayName: 'OpenAI (Codex CLI)', mode: 'chat' } }, cli: '' }),
    readCatalog: async () => catalog('0.180.0'),
  })
  try {
    check(en.query('[data-dsh-cx-cli-info]')?.textContent === 'CLI version 0.180.0 · Source PATH',
      'S4 en shows localized version and source', en.query('[data-dsh-cx-cli-info]')?.textContent)
  } finally { await en.cleanup() }

  const plain = await mount({
    settings: new FakeSettings({ routes: { 'codex-cli': { displayName: 'OpenAI (Codex CLI)', mode: 'chat' } }, cli: '' }),
    readCatalog: async () => catalog(undefined),
  })
  try {
    check(plain.query('[data-dsh-cx-cli-info]')?.textContent === 'CLI 版本未确认 · 配置来源 PATH'
      && plain.buttonsByText('获取可用模型').length === 1,
    'S4 missing version shows unconfirmed while the model page stays usable', plain.query('[data-dsh-cx-cli-info]')?.textContent)
  } finally { await plain.cleanup() }
})

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
