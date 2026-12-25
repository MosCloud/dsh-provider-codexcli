import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import vm from 'node:vm'

const repoRoot = process.cwd()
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
    ...(options.catalogFace !== undefined ? { inject(names, cb) { if (names.includes('remote.codexCliCatalog')) return cb({ remote: { codexCliCatalog: options.catalogFace } }) } } : {}),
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
  if (options.readCatalog !== undefined) props.readCatalog = options.readCatalog
  props.modelScope = options.modelScope === null ? undefined : options.modelScope ?? {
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
    container, root, props, settings, models, ctx, mountedCatalog,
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


// Step 3 B5 ReactDOM/jsdom draft/conflict matrix for the built production client.
// Run from the repository root; no network, no real settings service, no model calls.
let passed = 0, failed = 0
const routes = { 'codex-cli-work': { displayName: 'Work', mode: 'chat' } }
const view = { protocolVersion: 1, snapshot: {
  instanceId: 'probe', sourceEpoch: 1, snapshotGeneration: 1,
  routes: [{ provider: 'codex-cli-work', mode: 'chat' }], status: 'ready', complete: true, fresh: true,
  visibleRows: [{ id: 'a', name: 'a', efforts: ['low'], defaultEffort: 'low' }],
} }
const run=async(label,next='/B',options={})=>{
 const typeDraft=options.typeDraft!==false
 const first=label.includes('restore')?null:'/A'
 const head=label.includes('retry')?2:1
 const conflict=label.includes('conflict')
 const stale=label.includes('stale')
 const revert=label.includes('revert')
 const action=label.includes('blur')?'blur':'Enter'
 const beforeEnter=label.includes('before-enter')
 const noEvent=label.includes('no-event')
 const collapse=label.includes('collapse')
 const continuedTyping=label.includes('typing')
 const s=new FakeSettings({routes,models:['a'],cli:'/old',base:{codexBin:'/base'},user:{models:['a'],codexBin:'/old'}})
 const gate=Promise.withResolvers()
 const signal=Promise.withResolvers()
 const ops=()=>s.ops.map(o=>o.ops[0].op==='unset'?'unset':o.ops[0].value)
 let ui
 s.hook={async mutate(self,ns,ops,rev){
  if(head===2&&self.ops.length===1){self.external({injectThirdPartyProfile:true});return{ok:false,error:{code:'settings/conflict'}}}
  if(self.ops.length!==head)return self.doMutate(ns,ops,rev)
  signal.resolve()
  return gate.promise
 }}
 ui=await mount({settings:s,readCatalog:async()=>view,settle:30})
 const input=()=>ui.query('input')
 const log=[]
 const state=()=>({input:input().value, alert:ui.query('[data-dsh-cx-alert]')?.textContent??'',pending:ui.text().includes('写入中…')})
 const pull=async()=>{
   const before=s.describes
   await act(async()=>{
    if(collapse){
      s.hook.describe=async(self)=>{log.push(['returned snapshot',self.revision]);return {ok:true,value:self.view()}}
      log.push(['both events emitted',s.revision-1,s.revision])
      ui.emit('settings/document-updated',NS,s.revision-1)
    }
    ui.emit('settings/document-updated',NS,s.revision);await new Promise(r=>setTimeout(r,10))
   })
   if(collapse){delete s.hook.describe;if(s.describes-before!==2)throw Error('missing one of the two pulls')}
   if(s.describes<=before)throw Error('no pull')
   log.push(['event',s.revision,state()])
 }
 const commit=async()=>{log.push(['commit',state()]);if(action==='blur')await ui.blur(input());else await ui.key(input(),'Enter')}
 try{
  if(first===null)await ui.click(ui.query('[data-dsh-cx-cli-restore]'))
  else{await ui.type(input(),first);await ui.key(input(),'Enter')}
  await signal.promise
  if(typeDraft){
   if(next==='')await ui.type(input(),'/tmp')
   await ui.type(input(),continuedTyping?'/B':next)
   if(!beforeEnter)await commit()
  }
  const target=first??'/base'
  s.user.codexBin=target;s.external({codexBin:target})
  const ack=s.entry()
  if(!noEvent&&!collapse)await pull()
  if(stale||revert){
    if(stale)s.external({models:['b']})
    else{s.user.codexBin='/old';s.external({codexBin:'/old'})}
    await pull()
  }
  if(continuedTyping)await ui.type(input(),next)
  if(beforeEnter&&typeDraft)await commit()
  const result=conflict?{ok:false,error:{code:'settings/conflict'}}:label.includes('lost')?{ok:false,error:{code:'gateway/internal'}}:{ok:true,value:ack}
  log.push(['receipt',result.ok?result.value.revision:result.error.code])
  gate.resolve(result);await ui.tick(40)
  const final=state()
  const expected=conflict||revert?head:head+1
  const expectedOps=Array(head).fill(first===null?'unset':'/A')
  if(!conflict&&!revert)expectedOps.push(next)
  const expectedHost=revert?'/old':conflict?target:next
  const targetInput = revert ? '/old' : stale ? next : conflict ? (typeDraft ? next : target) : next
  const sequenceOk=JSON.stringify(ops())===JSON.stringify(expectedOps)
  const pathOk=s.ops.every(row=>row.ns===NS&&row.ops.length===1&&row.ops[0].path.length===1&&row.ops[0].path[0]==='codexBin'&&(row.ops[0].op==='unset'||row.ops[0].op==='set'))
  let blurOk=true
  if(conflict){
   await ui.blur(input()); await ui.tick(20)
   const after=state()
   blurOk=ops().length===expected&&after.input===targetInput&&after.alert===final.alert&&!after.pending
  }
  const ok=sequenceOk&&pathOk&&s.value.codexBin===expectedHost&&(conflict||revert?!!final.alert:!final.alert)&&!final.pending&&final.input===targetInput&&blurOk
  if(ok) passed+=1; else failed+=1
  console.log(`${ok?'PASS':'FAIL'}  R6 React ${label}${next===''?' (empty)':''}  ${JSON.stringify({ops:ops(),expectedOps,pathOk,final,actual:s.value.codexBin,expectedHost,targetInput,blurOk})}`)
 }finally{gate.resolve({ok:false});await ui.cleanup()}
}
for(const label of ['conflict-restore','conflict-restore-before-enter-no-event','conflict-restore-before-enter','conflict-restore-before-enter-blur','conflict-restore-before-enter-retry','conflict','conflict-before-enter','conflict-before-enter-retry','ok','restore-before-enter','stale','stale-restore','stale-retry','stale-lost','revert','revert-collapse','revert-collapse-restore','revert-collapse-retry']) await run(label)
await run('conflict-restore-before-enter-blur','')
await run('conflict-restore-no-draft','/B',{typeDraft:false})
await run('conflict-no-draft','/B',{typeDraft:false})
await run('conflict-restore-before-enter-typing-blur','/BC')
// Three-intent A->B->C: A's document-updated arrives after B is committed and
// before C is typed. C must stay dependent on the newer B intent.
async function runThreeIntentReact({ phase, outcome, action }) {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 const gateA = Promise.withResolvers(), gateB = Promise.withResolvers()
 const signalB = Promise.withResolvers()
 let ackA
 s.hook = { async mutate(self, ns, ops, rev) {
  const value = ops[0]?.value
  if (value === '/A') return gateA.promise
  if (value === '/B') { signalB.resolve(); await gateB.promise; return outcome === 'success' ? self.doMutate(ns, ops, rev) : { ok: false, error: { code: 'settings/rejected' } } }
  return self.doMutate(ns, ops, rev)
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 try {
  await ui.type(input(), '/A'); await ui.key(input(), 'Enter')
  await ui.type(input(), '/B'); await ui.key(input(), 'Enter')
  s.user.codexBin = '/A'; s.external({ codexBin: '/A' }); ackA = s.entry()
  const before = s.describes
  await act(async () => { ui.emit('settings/document-updated', NS, s.revision); await new Promise(resolve => setTimeout(resolve, 20)) })
  if (s.describes <= before) throw Error('A event did not pull settings')
  if (phase === 'dispatched') { gateA.resolve({ ok: true, value: ackA }); await signalB.promise }
  await ui.type(input(), '/C')
  if (action === 'blur') await ui.blur(input()); else await ui.key(input(), 'Enter')
  if (phase === 'queued') gateA.resolve({ ok: true, value: ackA })
  await signalB.promise
  gateB.resolve()
  await ui.tick(120)
  const final = { input: input().value, alert: ui.query('[data-dsh-cx-alert]')?.textContent ?? '', pending: ui.text().includes('写入中…') }
  const expectedOps = outcome === 'success' ? ['/A', '/B', '/C'] : ['/A', '/B']
  const expectedHost = outcome === 'success' ? '/C' : '/A'
  const ok = JSON.stringify(ops()) === JSON.stringify(expectedOps) && s.value.codexBin === expectedHost
   && final.input === '/C' && !final.pending && (outcome === 'success' ? final.alert === '' : final.alert !== '')
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R6 React three-intent A-event B-${phase} B-${outcome} C-${action}  ${JSON.stringify({ ops: ops(), expectedOps, final, actual: s.value.codexBin, expectedHost })}`)
 } finally { gateA.resolve({ ok: false }); gateB.resolve(); await ui.cleanup() }
}
for (const phase of ['queued', 'dispatched']) for (const outcome of ['success', 'rejected']) for (const action of ['Enter', 'blur']) await runThreeIntentReact({ phase, outcome, action })
// R7 #3: same-effective-value source change after a draft is formed.
async function runR7ReactSameValue(mode) {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 const gateA = Promise.withResolvers(), entered = Promise.withResolvers()
 s.hook = { async mutate(self, ns, ops, rev) {
  if (ops[0]?.op === 'unset') { entered.resolve(); return gateA.promise }
  return self.doMutate(ns, ops, rev)
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 const pull = async () => { const before = s.describes; await act(async () => { ui.emit('settings/document-updated', NS, s.revision); await new Promise(resolve => setTimeout(resolve, 20)) }); if (s.describes <= before) throw Error('no pull') }
 const explicitEvent = async () => { s.user.codexBin = '/base'; s.external({ codexBin: '/base' }); await pull() }
 const inheritedEvent = async () => { delete s.user.codexBin; delete s.user.models; s.value.codexBin = '/base'; s.value.models = ['a']; s.revision += 1; await pull() }
 const modelsEvent = async () => { s.external({ models: ['b'] }); await pull() }
 try {
  await ui.click(ui.query('[data-dsh-cx-cli-restore]')); await entered.promise
  await explicitEvent()
  if (mode === 'after-second') { await inheritedEvent(); await ui.type(input(), '/B'); await ui.key(input(), 'Enter') }
  else {
   await ui.type(input(), '/B')
   if (mode === 'models-only') await modelsEvent(); else await inheritedEvent()
   if (mode === 'source-change') await ui.blur(input()); else await ui.key(input(), 'Enter')
  }
  gateA.resolve({ ok: false, error: { code: 'settings/conflict' } }); await ui.tick(100)
  const final = { input: input().value, alert: ui.query('[data-dsh-cx-alert]')?.textContent ?? '', pending: ui.text().includes('写入中…') }
  const expectedOps = mode === 'source-change' ? ['unset'] : ['unset', '/B']
  const expectedHost = mode === 'source-change' ? '/base' : '/B'
  const ok = JSON.stringify(ops()) === JSON.stringify(expectedOps) && s.value.codexBin === expectedHost
   && final.input === '/B' && !final.pending && (mode === 'source-change' ? final.alert !== '' : final.alert === '')
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R7 React same-value source ${mode}  ${JSON.stringify({ ops: ops(), expectedOps, final, actual: s.value.codexBin, expectedHost })}`)
 } finally { gateA.resolve({ ok: false }); await ui.cleanup() }
}
for (const mode of ['source-change', 'models-only', 'after-second']) await runR7ReactSameValue(mode)
// R7 #4: third value cancels displayed pending; new B after the event survives old receipt.
async function runR7ReactThirdValue({ restore, outcome }) {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 const gateA = Promise.withResolvers(), entered = Promise.withResolvers()
 s.hook = { async mutate(self, ns, ops, rev) {
  if ((restore && ops[0]?.op === 'unset') || (!restore && ops[0]?.value === '/A')) { entered.resolve(); return gateA.promise }
  return self.doMutate(ns, ops, rev)
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 const pull = async () => { const before = s.describes; await act(async () => { ui.emit('settings/document-updated', NS, s.revision); await new Promise(resolve => setTimeout(resolve, 20)) }); if (s.describes <= before) throw Error('no pull') }
 try {
  if (restore) await ui.click(ui.query('[data-dsh-cx-cli-restore]')); else { await ui.type(input(), '/A'); await ui.key(input(), 'Enter') }
  await entered.promise
  let ack
  if (outcome === 'success') {
   s.value = { ...s.value, codexBin: restore ? '/base' : '/A' }
   s.user = { ...s.user, codexBin: restore ? '/base' : '/A' }
   s.revision = 2
   ack = s.entry()
  }
  s.user.codexBin = '/third'; s.external({ codexBin: '/third' }); await pull()
  await ui.type(input(), '/B'); await ui.key(input(), 'Enter')
  gateA.resolve(outcome === 'success' ? { ok: true, value: ack } : { ok: false, error: { code: outcome === 'conflict' ? 'settings/conflict' : 'gateway/internal' } })
  await ui.tick(100)
  const final = { input: input().value, alert: ui.query('[data-dsh-cx-alert]')?.textContent ?? '', pending: ui.text().includes('写入中…') }
  const expectedOps = [restore ? 'unset' : '/A', '/B']
  const ok = JSON.stringify(ops()) === JSON.stringify(expectedOps) && s.value.codexBin === '/B'
   && final.input === '/B' && final.alert === '' && !final.pending
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R7 React third-value ${restore ? 'restore' : 'set'} old-${outcome} keeps new B  ${JSON.stringify({ ops: ops(), expectedOps, final, actual: s.value.codexBin })}`)
 } finally { gateA.resolve({ ok: false }); await ui.cleanup() }
}
for (const restore of [false, true]) for (const outcome of ['success', 'conflict', 'unknown']) await runR7ReactThirdValue({ restore, outcome })
// R7 #5: unrelated A rejection must not suppress independent B's successor draft C.
async function runR7ReactUnrelated({ bOutcome, action }) {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 const gateA = Promise.withResolvers(), entered = Promise.withResolvers()
 s.hook = { async mutate(self, ns, ops, rev) {
  if (ops[0]?.op === 'unset') { entered.resolve(); return gateA.promise }
  if (ops[0]?.value === '/B') return bOutcome === 'success' ? self.doMutate(ns, ops, rev) : { ok: false, error: { code: 'settings/rejected' } }
  return self.doMutate(ns, ops, rev)
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 const pull = async () => { const before = s.describes; await act(async () => { ui.emit('settings/document-updated', NS, s.revision); await new Promise(resolve => setTimeout(resolve, 20)) }); if (s.describes <= before) throw Error('no pull') }
 try {
  await ui.click(ui.query('[data-dsh-cx-cli-restore]')); await entered.promise
  s.user.codexBin = '/base'; s.external({ codexBin: '/base' }); await pull()
  await ui.type(input(), '/B'); await ui.key(input(), 'Enter')
  await ui.type(input(), '/C')
  gateA.resolve({ ok: false, error: { code: 'settings/conflict' } }); await ui.tick(100)
  if (action === 'blur') await ui.blur(input()); else await ui.key(input(), 'Enter')
  await ui.tick(80)
  const final = { input: input().value, alert: ui.query('[data-dsh-cx-alert]')?.textContent ?? '', pending: ui.text().includes('写入中…') }
  const shouldWriteC = bOutcome === 'success' || action === 'Enter'
  const expectedOps = shouldWriteC ? ['unset', '/B', '/C'] : ['unset', '/B']
  const expectedHost = shouldWriteC ? '/C' : '/base'
  const ok = JSON.stringify(ops()) === JSON.stringify(expectedOps) && s.value.codexBin === expectedHost
   && final.input === '/C' && !final.pending && (shouldWriteC ? final.alert === '' : final.alert !== '')
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R7 React unrelated A-reject B-${bOutcome} C-${action}  ${JSON.stringify({ ops: ops(), expectedOps, final, actual: s.value.codexBin, expectedHost })}`)
 } finally { gateA.resolve({ ok: false }); await ui.cleanup() }
}
for (const bOutcome of ['success', 'rejected']) for (const action of ['blur', 'Enter']) await runR7ReactUnrelated({ bOutcome, action })
// Step 4 adjacent regressions in the real embedded client.
async function runR7ReactOwnEvent(mode) {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 const gateA = Promise.withResolvers(), entered = Promise.withResolvers()
 s.hook = { async mutate(self, ns, ops, rev) {
  if (ops[0]?.value === '/A') { entered.resolve(); return gateA.promise }
  return self.doMutate(ns, ops, rev)
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 const pull = async () => { const before = s.describes; await act(async () => { ui.emit('settings/document-updated', NS, s.revision); await new Promise(resolve => setTimeout(resolve, 20)) }); if (s.describes <= before) throw Error('no pull') }
 try {
  await ui.type(input(), '/A'); await ui.key(input(), 'Enter'); await entered.promise
  s.value.codexBin = '/A'; s.user.codexBin = '/A'; s.revision = 2; await pull()
  const mid = { input: input().value, alert: ui.query('[data-dsh-cx-alert]')?.textContent ?? '', pending: ui.text().includes('写入中…') }
  let ok, final
  if (mode === 'own') {
   gateA.resolve({ ok: true, value: s.entry() }); await ui.tick(80)
   final = { input: input().value, alert: ui.query('[data-dsh-cx-alert]')?.textContent ?? '', pending: ui.text().includes('写入中…') }
   ok = mid.alert === '' && mid.input === '/A' && mid.pending && JSON.stringify(ops()) === JSON.stringify(['/A']) && s.value.codexBin === '/A' && final.alert === '' && final.input === '/A' && !final.pending
  } else {
   await ui.type(input(), '/B'); gateA.resolve({ ok: false, error: { code: 'settings/conflict' } }); await ui.tick(80)
   await ui.key(input(), 'Enter'); await ui.tick(80)
   final = { input: input().value, alert: ui.query('[data-dsh-cx-alert]')?.textContent ?? '', pending: ui.text().includes('写入中…') }
   ok = mid.alert === '' && mid.input === '/A' && JSON.stringify(ops()) === JSON.stringify(['/A', '/B']) && s.value.codexBin === '/B' && final.input === '/B' && final.alert === '' && !final.pending
  }
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R7 React own matching event ${mode}  ${JSON.stringify({ ops: ops(), mid, final, actual: s.value.codexBin })}`)
 } finally { gateA.resolve({ ok: false }); await ui.cleanup() }
}
await runR7ReactOwnEvent('own')
await runR7ReactOwnEvent('new-B-after-event')
async function runR7ReactReedit() {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 const gateA = Promise.withResolvers(), entered = Promise.withResolvers()
 s.hook = { async mutate(self, ns, ops, rev) {
  if (ops[0]?.op === 'unset') { entered.resolve(); return gateA.promise }
  return self.doMutate(ns, ops, rev)
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 const pull = async () => { const before = s.describes; await act(async () => { ui.emit('settings/document-updated', NS, s.revision); await new Promise(resolve => setTimeout(resolve, 20)) }); if (s.describes <= before) throw Error('no pull') }
 try {
  await ui.click(ui.query('[data-dsh-cx-cli-restore]')); await entered.promise
  s.user.codexBin = '/base'; s.external({ codexBin: '/base' }); await pull()
  await ui.type(input(), '/B')
  delete s.user.codexBin; delete s.user.models; s.value.codexBin = '/base'; s.value.models = ['a']; s.revision += 1; await pull()
  gateA.resolve({ ok: false, error: { code: 'settings/conflict' } }); await ui.tick(80)
  await ui.type(input(), '/B2'); await ui.key(input(), 'Enter'); await ui.tick(100)
  const final = { input: input().value, alert: ui.query('[data-dsh-cx-alert]')?.textContent ?? '', pending: ui.text().includes('写入中…') }
  const ok = JSON.stringify(ops()) === JSON.stringify(['unset', '/B2']) && s.value.codexBin === '/B2'
   && final.input === '/B2' && final.alert === '' && !final.pending
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R7 React re-edit after source invalidation  ${JSON.stringify({ ops: ops(), final, actual: s.value.codexBin })}`)
 } finally { gateA.resolve({ ok: false }); await ui.cleanup() }
}
await runR7ReactReedit()
// Step 5 #9: stale retry entry points must hide in React and never dispatch
// the original target when the displayed draft has changed.
async function runR7ReactRetry(mode) {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 let rejectOnce = true
 s.hook = { mutate(self, ns, ops, rev) {
  if (rejectOnce) { rejectOnce = false; return { ok: false, error: { code: 'settings/rejected' } } }
  if (mode === 'restore-retry-same' && ops[0].op === 'unset' && self.base?.codexBin !== undefined) {
   self.value.codexBin = self.base.codexBin; delete self.user.codexBin; self.revision += 1; return { ok: true, value: self.entry() }
  }
  return self.doMutate(ns, ops, rev)
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 const alert = () => ui.query('[data-dsh-cx-alert]')?.textContent ?? ''
 try {
  if (mode.startsWith('restore')) await ui.click(ui.query('[data-dsh-cx-cli-restore]'))
  else if (mode === 'empty-target-retry-same') { await ui.type(input(), ''); await ui.key(input(), 'Enter') }
  else { await ui.type(input(), '/A'); await ui.key(input(), 'Enter') }
  await ui.tick(80)
  const afterReject = { alert: alert(), retries: ui.buttonsByText('重试').length }
  let ok, detail
  if (['set-retry-same', 'restore-retry-same', 'empty-target-retry-same'].includes(mode)) {
   const retry = ui.buttonsByText('重试')[0]
   if (retry !== undefined) await ui.click(retry)
   await ui.tick(80)
   const expectedOps = mode === 'set-retry-same' ? ['/A', '/A'] : mode === 'restore-retry-same' ? ['unset', 'unset'] : ['', '']
   const expectedFinal = mode === 'set-retry-same' ? '/A' : mode === 'restore-retry-same' ? '/base' : ''
   ok = retry !== undefined && afterReject.retries === 1 && JSON.stringify(ops()) === JSON.stringify(expectedOps) && s.value.codexBin === expectedFinal && alert() === ''
   detail = { afterReject, ops: ops(), final: s.value.codexBin, alert: alert() }
  } else {
   const draft = mode === 'set-empty' || mode === 'restore-empty' ? '' : mode === 'restore-whitespace' ? '   ' : '/B'
   await ui.type(input(), draft)
   const retryHidden = ui.buttonsByText('重试').length === 0
   const staleOnly = mode === 'set-empty' || mode === 'restore-empty' || mode === 'restore-whitespace'
   if (!staleOnly) { await ui.key(input(), 'Enter'); await ui.tick(80) }
   const expectedOps = mode === 'restore-new-draft' ? ['unset', '/B'] : mode === 'set-new-draft' ? ['/A', '/B'] : mode.startsWith('restore') ? ['unset'] : ['/A']
   const expectedFinal = mode === 'restore-new-draft' ? '/B' : mode.startsWith('restore') ? '/old' : mode === 'set-empty' ? '/old' : '/B'
   ok = afterReject.alert.includes('写入被拒绝') && retryHidden && JSON.stringify(ops()) === JSON.stringify(expectedOps) && s.value.codexBin === expectedFinal
    && (staleOnly ? alert() !== '' && input().value === draft : alert() === '')
   detail = { afterReject, retryHidden, ops: ops(), final: s.value.codexBin, alert: alert(), input: input().value }
  }
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R7 React retry contract ${mode}  ${JSON.stringify(detail)}`)
 } finally { await ui.cleanup() }
}
for (const mode of ['set-retry-same', 'set-new-draft', 'set-empty', 'restore-retry-same', 'restore-new-draft', 'restore-empty', 'restore-whitespace', 'empty-target-retry-same']) await runR7ReactRetry(mode)
// Step 7 B5-3 residual: reconciliation readbacks must invalidate an independent
// draft when the latest Host source changed, and old settlement must not clear
// that error or overwrite its baseline. models-only remains a positive control.
async function runR7ReactLostAck({ retry, timing }) {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 const gateA = Promise.withResolvers(), entered = Promise.withResolvers()
 let unsetCalls = 0
 s.hook = { mutate(self, ns, ops, rev) {
  if (ops[0]?.value === '/B') return self.doMutate(ns, ops, rev)
  unsetCalls += 1
  if (retry && unsetCalls === 1) return { ok: false, error: { code: 'settings/conflict' } }
  entered.resolve(); return gateA.promise
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 const alert = () => ui.query('[data-dsh-cx-alert]')?.textContent ?? ''
 const pull = async () => { const before = s.describes; await act(async () => { ui.emit('settings/document-updated', NS, s.revision); await new Promise(resolve => setTimeout(resolve, 20)) }); if (s.describes <= before) throw Error('no pull') }
 try {
  await ui.click(ui.query('[data-dsh-cx-cli-restore]')); await entered.promise
  s.user.codexBin = '/base'; s.external({ codexBin: '/base' }); await pull()
  await ui.type(input(), '/B')
  if (timing === 'models') s.external({ models: ['b'] })
  else { delete s.user.codexBin; delete s.user.models; s.value.codexBin = '/base'; s.value.models = ['a']; s.revision += 1 }
  if (timing === 'event-first' || timing === 'models') await pull()
  gateA.resolve({ ok: false, error: { code: 'gateway/internal' } }); await ui.tick(100)
  if (timing === 'read-first') await pull()
  const afterOld = { alert: alert(), input: input().value }
  await ui.blur(input()); await ui.tick(80)
  const final = { input: input().value, alert: alert(), pending: ui.text().includes('写入中…') }
  const expectedOps = timing === 'models' ? [retry ? 'unset' : 'unset', ...(retry ? ['unset'] : []), '/B'] : (retry ? ['unset', 'unset'] : ['unset'])
  const ok = timing === 'models'
   ? JSON.stringify(ops()) === JSON.stringify(expectedOps) && s.value.codexBin === '/B' && final.input === '/B' && final.alert === '' && !final.pending
   : JSON.stringify(ops()) === JSON.stringify(expectedOps) && s.value.codexBin === '/base' && !Object.hasOwn(s.user, 'codexBin')
     && afterOld.alert !== '' && afterOld.input === '/B' && final.input === '/B' && final.alert !== '' && !final.pending
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R7 React lost-ACK ${retry ? 'retry' : 'first'} ${timing}  ${JSON.stringify({ ops: ops(), expectedOps, afterOld, final, actual: s.value.codexBin, userBin: s.user.codexBin })}`)
 } finally { gateA.resolve({ ok: false }); await ui.cleanup() }
}
for (const spec of [
 { retry: false, timing: 'read-first' },
 { retry: false, timing: 'event-first' },
 { retry: false, timing: 'models' },
 { retry: true, timing: 'read-first' },
 { retry: true, timing: 'event-first' },
]) await runR7ReactLostAck(spec)
// Step 2 R8 B5-3a/3b pre-fix matrix in the embedded React client.
async function runR8ReactB5({ kind, mode }) {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 const gateA = Promise.withResolvers(), entered = Promise.withResolvers()
 s.hook = { mutate(self, ns, ops, rev) {
  if (kind === 'set' ? ops[0]?.value === '/base' : ops[0]?.op === 'unset') { entered.resolve(); return gateA.promise }
  return self.doMutate(ns, ops, rev)
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 const alert = () => ui.query('[data-dsh-cx-alert]')?.textContent ?? ''
 const pull = async () => { const before = s.describes; await act(async () => { ui.emit('settings/document-updated', NS, s.revision); await new Promise(resolve => setTimeout(resolve, 20)) }); if (s.describes <= before) throw Error('no pull') }
 try {
  if (kind === 'set') { await ui.type(input(), '/base'); await ui.key(input(), 'Enter') }
  else await ui.click(ui.query('[data-dsh-cx-cli-restore]'))
  await entered.promise
  let ack
  if (kind === 'set') {
   s.value.codexBin = '/base'; s.user.codexBin = '/base'; s.revision = 2; ack = s.entry(); await pull()
  } else {
   delete s.user.codexBin; delete s.user.models; s.value.codexBin = '/base'; s.revision = 2; ack = s.entry(); await pull()
  }
  await ui.type(input(), '/B')
  if (mode === 'models') {
   s.external({ models: ['b'] }); await pull()
   gateA.resolve({ ok: true, value: ack }); await ui.tick(100)
   const before = { input: input().value, alert: alert(), pending: ui.text().includes('写入中…') }
   await ui.blur(input()); await ui.tick(100)
   const final = { input: input().value, alert: alert(), pending: ui.text().includes('写入中…') }
   const expectedOps = kind === 'set' ? ['/base', '/B'] : ['unset', '/B']
   const ok = before.input === '/B' && before.alert === '' && !before.pending && JSON.stringify(ops()) === JSON.stringify(expectedOps) && s.value.codexBin === '/B' && final.input === '/B' && final.alert === '' && !final.pending
   if (ok) passed += 1; else failed += 1
   console.log(`${ok ? 'PASS' : 'FAIL'}  R8 React ${kind} ${mode}  ${JSON.stringify({ ops: ops(), expectedOps, before, final, actual: s.value.codexBin })}`)
   return
  }
  if (kind === 'set') {
   delete s.user.codexBin; delete s.user.models; s.value.codexBin = '/base'; s.value.models = []; s.revision = 3; await pull()
  } else {
   s.user.codexBin = '/base'; s.user.models = ['a']; s.value.codexBin = '/base'; s.value.models = ['a']; s.revision = 3; await pull()
   delete s.user.codexBin; delete s.user.models; s.value.codexBin = '/base'; s.value.models = ['a']; s.revision = 4; await pull()
   await pull()
  }
  if (mode === 'success') gateA.resolve({ ok: true, value: ack })
  else if (mode === 'conflict') gateA.resolve({ ok: false, error: { code: 'settings/conflict' } })
  else gateA.resolve({ ok: false, error: { code: 'gateway/internal' } })
  await ui.tick(120)
  const held = { input: input().value, alert: alert(), pending: ui.text().includes('写入中…') }
  await ui.blur(input()); await ui.key(input(), 'Enter'); await ui.tick(100)
  const blocked = { input: input().value, alert: alert(), pending: ui.text().includes('写入中…') }
  await ui.type(input(), '/C'); await ui.key(input(), 'Enter'); await ui.tick(100)
  const final = { input: input().value, alert: alert(), pending: ui.text().includes('写入中…') }
  const expectedOps = kind === 'set' ? ['/base', '/C'] : ['unset', '/C']
  const ok = held.input === '/B' && held.alert.includes('外部修改') && !held.pending
   && blocked.input === '/B' && blocked.alert.includes('外部修改') && !blocked.pending
   && JSON.stringify(ops()) === JSON.stringify(expectedOps) && s.value.codexBin === '/C' && final.input === '/C' && final.alert === '' && !final.pending
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R8 React ${kind} ${mode}  ${JSON.stringify({ ops: ops(), expectedOps, held, blocked, final, actual: s.value.codexBin })}`)
 } finally { gateA.resolve({ ok: false }); await ui.cleanup() }
}
for (const spec of [
 { kind: 'set', mode: 'success' },
 { kind: 'set', mode: 'lost' },
 { kind: 'set', mode: 'models' },
 { kind: 'restore', mode: 'success' },
 { kind: 'restore', mode: 'lost' },
 { kind: 'restore', mode: 'conflict' },
 { kind: 'restore', mode: 'models' },
]) await runR8ReactB5(spec)
async function runR8ReactRoundTripHostValue() {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 const gateA = Promise.withResolvers(), entered = Promise.withResolvers()
 s.hook = { mutate(self, ns, ops, rev) {
  if (ops[0]?.value === '/base') { entered.resolve(); return gateA.promise }
  return self.doMutate(ns, ops, rev)
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 const alert = () => ui.query('[data-dsh-cx-alert]')?.textContent ?? ''
 const pull = async () => { const before = s.describes; await act(async () => { ui.emit('settings/document-updated', NS, s.revision); await new Promise(resolve => setTimeout(resolve, 20)) }); if (s.describes <= before) throw Error('no pull') }
 try {
  await ui.type(input(), '/base'); await ui.key(input(), 'Enter'); await entered.promise
  s.value.codexBin = '/base'; s.user.codexBin = '/base'; s.revision = 2; await pull()
  await ui.type(input(), '/B')
  delete s.user.codexBin; delete s.user.models; s.value.codexBin = '/base'; s.value.models = []; s.revision = 3; await pull()
  s.user.codexBin = '/base'; s.user.models = ['a']; s.value.codexBin = '/base'; s.value.models = ['a']; s.revision = 4; await pull()
  const before = { input: input().value, alert: alert(), pending: ui.text().includes('写入中…') }
  await ui.type(input(), '/base'); await ui.key(input(), 'Enter'); await ui.tick(80)
  const final = { input: input().value, alert: alert(), pending: ui.text().includes('写入中…') }
  const ok = before.input === '/B' && before.alert.includes('外部修改') && !before.pending
   && JSON.stringify(ops()) === JSON.stringify(['/base']) && s.value.codexBin === '/base'
   && final.input === '/base' && final.alert === '' && !final.pending
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R8 React re-edit Host-current explicit value clears stale error  ${JSON.stringify({ ops: ops(), before, final, actual: s.value.codexBin })}`)
 } finally { gateA.resolve({ ok: false }); await ui.cleanup() }
}
await runR8ReactRoundTripHostValue()
// Ninth-review B5-3c pre-fix matrix in the embedded React client.
async function runR9ReactThirdValue({ kind, mode }) {
 const s = new FakeSettings({ routes, models: ['a'], cli: '/old', base: { codexBin: '/base' }, user: { models: ['a'], codexBin: '/old' } })
 const gateA = Promise.withResolvers(), entered = Promise.withResolvers()
 s.hook = { mutate(self, ns, ops, rev) {
  if (kind === 'set' ? ops[0]?.value === '/base' : ops[0]?.op === 'unset') { entered.resolve(); return gateA.promise }
  return self.doMutate(ns, ops, rev)
 } }
 const ui = await mount({ settings: s, readCatalog: async () => view, settle: 30 })
 const input = () => ui.query('input')
 const ops = () => s.ops.map(row => row.ops[0].op === 'unset' ? 'unset' : row.ops[0].value)
 const alert = () => ui.query('[data-dsh-cx-alert]')?.textContent ?? ''
 const pull = async () => { const before = s.describes; await act(async () => { ui.emit('settings/document-updated', NS, s.revision); await new Promise(resolve => setTimeout(resolve, 20)) }); if (s.describes <= before) throw Error('no pull') }
 try {
  if (kind === 'set') { await ui.type(input(), '/base'); await ui.key(input(), 'Enter') }
  else await ui.click(ui.query('[data-dsh-cx-cli-restore]'))
  await entered.promise
  let ack
  if (kind === 'set') {
   s.value.codexBin = '/base'; s.user.codexBin = '/base'; s.revision = 2; ack = s.entry(); await pull()
  } else {
   delete s.user.codexBin; delete s.user.models; s.value.codexBin = '/base'; s.revision = 2; ack = s.entry(); await pull()
  }
  await ui.type(input(), '/B')
  if (kind === 'set') {
   delete s.user.codexBin; delete s.user.models; s.value.codexBin = '/base'; s.value.models = []; s.revision = 3; await pull()
   s.user.codexBin = '/third'; s.value.codexBin = '/third'; s.revision = 4; await pull()
   gateA.resolve({ ok: true, value: ack }); await ui.tick(100)
  } else {
   s.user.codexBin = '/base'; s.value.codexBin = '/base'; s.user.models = ['a']; s.value.models = ['a']; s.revision = 3; await pull()
   if (mode === 'ack-before-third') {
    gateA.resolve({ ok: true, value: ack }); await ui.tick(100)
    s.user.codexBin = '/third'; s.value.codexBin = '/third'; s.revision = 4; await pull()
   } else {
    s.user.codexBin = '/third'; s.value.codexBin = '/third'; s.revision = 4
    gateA.resolve({ ok: false, error: { code: 'gateway/internal' } }); await ui.tick(120)
    await pull()
   }
  }
  const held = { input: input().value, alert: alert(), pending: ui.text().includes('写入中…') }
  await ui.blur(input()); await ui.key(input(), 'Enter'); await ui.tick(80)
  const final = { input: input().value, alert: alert(), pending: ui.text().includes('写入中…') }
  const ok = held.input === '/third' && held.alert.includes('外部修改') && !held.pending
   && final.input === '/third' && final.alert.includes('外部修改') && !final.pending
   && JSON.stringify(ops()) === JSON.stringify([kind === 'set' ? '/base' : 'unset']) && s.value.codexBin === '/third' && s.user.codexBin === '/third'
  if (ok) passed += 1; else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  R9 React third value ${kind} ${mode}  ${JSON.stringify({ ops: ops(), held, final, actual: s.value.codexBin, userBin: s.user.codexBin })}`)
 } finally { gateA.resolve({ ok: false }); await ui.cleanup() }
}
for (const spec of [
 { kind: 'set', mode: 'event-before-ack' },
 { kind: 'restore', mode: 'ack-before-third' },
 { kind: 'restore', mode: 'lost-read-first' },
]) await runR9ReactThirdValue(spec)
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
console.log(`TOTAL ${passed + failed} PASSED ${passed} FAILED ${failed}`)
process.exitCode = failed ? 1 : 0
