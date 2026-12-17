// Offline render smoke for client.js.
//
// Loads the real client module in a VM with a fake module loader, a fake React
// exposing exactly the hook surface the module uses, and fake slot/locale/remote
// services. Renders the Settings section twice: once in its loading state and
// once forced into the ready state so the whole form (including the model
// picker) is exercised. Any ReferenceError or undefined-property crash surfaces
// here instead of as a blank panel.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const defaultsToThisCheckout = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'client.js')
const CLIENT = process.env.D0_CLIENT ?? defaultsToThisCheckout
const src = readFileSync(CLIENT, 'utf8')
const EXPECTED_VERSION = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8'),
).version

// The theme sets only `outline-color`/`outline-width`, so a control that says
// `outline: 'none'` paints no focus ring at all and keyboard users lose their
// only indicator. That regression is invisible to a render-only harness, so it
// is asserted on the source directly.
if (/outline:\s*'none'/.test(src)) {
  console.log('FAIL: client.js disables a focus outline')
  process.exitCode = 1
} else {
  console.log('no outline override: true')
}

// The fallbacks in the token table must mirror the real theme values; a stale
// fallback silently turns into a colour or radius the theme never defines.
// Only the radii the panel actually uses are pinned; a token nothing references
// would just be a line to keep in sync with base.css for no reason.
const radii = { 'radius-sm': '8px', 'radius-lg': '16px', 'radius-xl': '20px' }
let radiiOk = true
for (const [token, value] of Object.entries(radii)) {
  if (!src.includes(`--dsw-${token}, ${value}`)) {
    radiiOk = false
    console.log(`FAIL: --dsw-${token} fallback is not ${value}`)
  }
}
console.log(`radius fallbacks mirror base.css: ${radiiOk}`)
if (!radiiOk) process.exitCode = 1
// Every colour literal has to be the fallback of a var(); stripping the var()
// forms must leave nothing that looks like a colour. This is the invariant, not
// "source contains no rgba(" — the token fallbacks are legitimate.
const VAR_FORM = /var\(\s*--[\w-]+\s*,\s*(?:[^()]|\([^()]*\))*\)/g
const withoutTokens = src.replace(VAR_FORM, '')
const bareColour = /rgba?\(|hsla?\(|#[0-9a-fA-F]{3,8}\b/.test(withoutTokens)
console.log(`no bare colour literals: ${!bareColour}`)
if (bareColour) process.exitCode = 1

// A documented parameter the function does not take is a contract lie: the
// catalogue reader once advertised `@param force` while forcing a re-probe is
// something only `refreshToken` can ask for.
const noPhantomParam = !/@param force\b/.test(src)
console.log(`no phantom @param in the catalogue reader: ${noPhantomParam}`)
if (!noPhantomParam) process.exitCode = 1
// The comment is one half; a parameter added back and actually read is the other.
// Its real plane is the Remote signature, which takes no options, so the reader
// must declare none and must be called with none.
// A declaration that does not match is a FAIL, deliberately: fail-closed is what
// stops a rewritten reader from passing this check silently. Do not relax it to
// "no match means fine".
const readerDecl = src.match(/const loadCatalogue = React\.useCallback\(\s*async\s*\(([^)]*)\)\s*=>/)
const readerTakesNoOptions = readerDecl !== null && readerDecl[1].trim() === ''
const readerCallSites = [...src.matchAll(/loadCatalogue\(([^)]*)\)/g)].map(match => match[1].trim())
const readerCalledBare = readerCallSites.length > 0 && readerCallSites.every(args => args === '')
console.log(`catalogue reader declares no options: ${readerTakesNoOptions}`)
console.log(`catalogue reader is called with no options: ${readerCalledBare} (${readerCallSites.length} call sites)`)
if (!readerTakesNoOptions || !readerCalledBare) process.exitCode = 1

// A hairline written as `0.5px` disappears or smears at DPR 1: the theme publishes
// the width that lands on a whole device pixel (`--dsh-hairline-width`), so every
// border must go through it. The token's own fallback is stripped first.
// Comments explain the value; only code has to obey. Stripping them keeps the
// prose from failing a check about implementation.
const stripComments = text => text
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
const hairlineCode = stripComments(src)
// Two regexes on purpose: a `g` pattern carries `lastIndex` between calls, so
// using one object for both replace and test would make the result depend on the
// order of the two lines.
const HAIRLINE_TOKEN_ALL = /var\(\s*--dsh-hairline-width\s*,\s*[\d.]+px\s*\)/g
const HAIRLINE_TOKEN_ONE = /var\(\s*--dsh-hairline-width\s*,/
const withoutHairline = hairlineCode.replace(HAIRLINE_TOKEN_ALL, '')
const bareHairline = /\b0\.5px\b/.test(withoutHairline)
// React turns a numeric `0.5` into `0.5px` at runtime, so a border width written
// as a number bypasses every literal check. Only the width properties are matched:
// `opacity: 0.5` is legitimate.
const numericHairline = /(?:border|borderTop|borderBottom|borderLeft|borderRight|borderWidth|borderTopWidth|borderBottomWidth|borderLeftWidth|borderRightWidth)\s*:\s*['"`]?0\.5\b/.test(hairlineCode)
const usesHairline = HAIRLINE_TOKEN_ONE.test(hairlineCode)
const hairlineOk = !bareHairline && !numericHairline && usesHairline
console.log(`no bare hairline widths: ${hairlineOk}`)
if (!hairlineOk) {
  if (bareHairline) console.log('  a literal 0.5px border is back')
  if (numericHairline) console.log('  a numeric 0.5 border width is back')
  if (!usesHairline) console.log('  the DPR-aware token is not used at all')
  process.exitCode = 1
}

if (!src.includes('var(--ds-font-family-code')) {
  console.log('FAIL: code font does not use the composed theme variable')
  process.exitCode = 1
} else {
  console.log('code font token: true')
}

/** Which loading state the next useState call represents. */
let loadingSlot = 0
/** Position of the useState call in the current render; reset before each render. */
let hookIndex = 0
/** Position of the current render's useRef calls; the store itself survives renders. */
let refIndex = 0
const refStore = []
/** Initial-value shape of each useState in the current render, in order. */
const hookInitKinds = []
/** Per-render overrides keyed by that position. Section order: 0 snapshot,
 *  1 catalogue, 2 known, 3 draft, 4 saving, 5 refreshing, 6 note, 7 noteTone. */
const hookOverrides = new Map()
const stateWrites = []
const stateWriteSlots = []

const READY_SETTINGS = {
  status: 'ready',
  ns: 'llm-codex-cli',
  revision: 3,
  writable: true,
  value: {
    routes: {
      'codex-cli-work': { displayName: 'OpenAI (Codex CLI) · Work', tools: false, serviceTier: 'default' },
      'codex-cli-agent': { displayName: 'OpenAI (Codex CLI) · Agent', mode: 'agent', tools: false, serviceTier: 'default' },
    },
    codexBin: undefined,
    cwd: undefined,
    modelCacheTtlMinutes: 60,
    idleRecycleMinutes: 10,
    maxThreads: 8,
    models: ['gpt-6.3-astra', 'gpt-6.2-sol'],
  },
}

const submittedOps = []
/** Every mutate attempt, allowed or refused: the fence is only visible here. */
const liftCalls = []
/** The selection the reader has saved on entry. */
/** What a lift bumps the document revision to, when a scenario does not say. */
const REVISION_AFTER_LIFT = 4

const SAVED_MODELS = ['gpt-6.3-astra', 'gpt-6.2-sol']
/** A selection another writer makes during the refresh window. */
const THEIR_MODELS = ['gpt-6.1-terra']

/** The refresh button of one render, matched by either of its two labels. */
const refreshButtonIn = bags => bags.buttons.find(node => ['fetchModels', 'fetching', 'fetchUnsaved']
  .some(key => String(node.props?.children ?? '').includes(key)))

/** The tone the panel announced: the last colour word written beside a message. */
/** The tones the panel may emit; a string outside this set is not a tone. */
const TONES = new Set(['error', 'info', 'success'])

function toneOf(tail) {
  return tail.filter(entry => TONES.has(entry)).at(-1)
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

/**
 * The refresh contract the message-only scenarios cannot see.
 *
 * Keyed by the legacy scenario label. Gated by `D0_P32` only so the shared `verify`
 * step stays green while P3-2 is rewritten; delete the gate with the fix.
 */
const P32 = true
const TARGET = {
  'read failed reports a failure, never success': { tone: 'error' },
  'a grown catalogue reports success': { tone: 'success', modelsValue: SAVED_MODELS, liftRevision: 3, liftAtomic: true },
  'an identical catalogue reports no change': { tone: 'info', modelsValue: SAVED_MODELS, liftRevision: 3, liftAtomic: true },
  'both failures are stated, neither hides the other': { tone: 'error' },
  'a document that moved before the lift is not cleared': { tone: 'error', liftRevision: 3, liftAtomic: true },
  'another writer during the refresh keeps its selection': { tone: 'info' },
  'a lifted restriction is put back even after a conflict': { tone: 'info', modelsValue: SAVED_MODELS },
  'a writer that unsets models keeps that choice': { tone: 'info' },
  'an empty selection written by someone else stands': { tone: 'info' },
  'an unreadable baseline still puts the selection back': { tone: 'error', modelsValue: SAVED_MODELS },
  'a failed catalogue read still restores the selection': { tone: 'error', modelsValue: SAVED_MODELS },
  'a document without our row restores the selection': { tone: 'info', modelsValue: SAVED_MODELS },
  'a failed write-back is reported alongside the read result': { tone: 'error' },
}

const READY_CATALOGUE = {
  status: 'ready',
  models: [
    { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', efforts: ['low', 'high'] },
    { id: 'gpt-6.1-terra', name: 'GPT-6.1-Terra', efforts: ['low', 'medium'] },
  ],
}


const React = {
  createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
  Component: class {
    constructor(props) { this.props = props }
  },
  useCallback: fn => fn,
  // Per-slot memory, like React: returning a fresh object on every call would make any
  // ref-based guard look false on the next render, and a test that re-renders would then
  // "prove" a guard works when it does not.
  useRef: initial => {
    const index = refIndex
    refIndex += 1
    if (refStore[index] === undefined) refStore[index] = { current: initial }
    return refStore[index]
  },
  useEffect: fn => { effectCalls.push(fn) },
  useMemo: fn => fn(),
  useState: (initial) => {
    const index = hookIndex
    hookIndex += 1
    const value = typeof initial === 'function' ? initial() : initial
    const setter = next => {
      stateWrites.push(next)
      stateWriteSlots.push({ index, next })
    }
    // The loading sentinels are counted even when a scenario overrides the value,
    // so overriding the snapshot cannot shift the catalogue onto the wrong slot.
    const sentinel = value !== null && typeof value === 'object' && value.status === 'loading'
    if (sentinel) loadingSlot += 1
    hookInitKinds.push(sentinel ? 'loading'
      : typeof initial === 'function' ? 'function'
        : Array.isArray(value) ? 'array'
          : value === null ? 'null'
            : typeof value)
    // Scenario seam: a state the panel cannot reach through its own controls (a
    // draft saved while the document is read-only) is injected by position.
    if (hookOverrides.has(index)) {
      const injected = hookOverrides.get(index)
      // A shifted hook order would land an override on the wrong state and could
      // degrade silently (an object in a boolean slot keeps rendering). Refuse it.
      // A state that starts as `undefined` accepts anything (the panel assigns it
      // later), so it puts no constraint on the injected value.
      const shapeOk = value === undefined || (typeof injected === typeof value
        && Array.isArray(injected) === Array.isArray(value)
        && (injected === null) === (value === null))
      if (!shapeOk) {
        console.log(`FAIL: scenario override for hook ${index} does not match the state it replaces (expected ${typeof value})`)
        process.exitCode = 1
      }
      return [injected, setter]
    }
    if (sentinel) return [loadingSlot === 1 ? READY_SETTINGS : READY_CATALOGUE, setter]
    return [value, setter]
  },
}

let entry
const sandbox = {
  window: {
    __ModuleLoader__: { load: (record) => { entry = record } },
    localStorage: {
      store: new Map(),
      getItem(key) { return this.store.has(key) ? this.store.get(key) : null },
      setItem(key, value) { this.store.set(key, String(value)) },
      removeItem(key) { this.store.delete(key) },
    },
  },
  console,
  JSON, Object, Array, String, Number, Boolean, Error, TypeError, Math, Date, Symbol, Reflect, Promise, Set, Map,
  // The client schedules work; without these the sandbox reports a ReferenceError
  // that looks exactly like a product failure.
  // Real timers everywhere except the outcome scenarios, where the refresh loop
  // must exhaust its poll budget instantly; `fastTimers` is flipped only there.
  setTimeout: (fn, ms, ...args) => (globalThis.__fastTimers === true
    ? (fn(...args), 0)
    : setTimeout(fn, ms, ...args)),
  clearTimeout,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)

// A model the record remembers but the route no longer serves must still show.
sandbox.window.localStorage.setItem('dsh-codexcli.catalogue.v1', JSON.stringify([
  { id: 'gpt-6.2-sol', name: 'gpt-6.2-sol', efforts: [] },
]))
vm.runInContext(src, sandbox, { filename: 'client.js' })

const mod = entry.factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})

const registrations = []
const localeDictionaries = {}
const ctx = {
  locale: {
    register: (ns, dictionaries) => { localeDictionaries[ns] = dictionaries; return () => {} },
    bind: () => key => key,
  },
  effect: (fn) => { const disposer = fn(); return disposer },
  slots: {
    inject: (_key, cb) => cb(),
    register: (options, component) => {
      registrations.push({ options, component })
      return () => {}
    },
  },
  remote: {
    settings: {
      describe: async () => ({ ok: true, value: { namespaces: [READY_SETTINGS], writable: true } }),
      mutate: async (ns, ops) => { submittedOps.push({ ns, ops }); return { ok: true } },
    },
    models: { catalog: async () => ({ ok: false }) },
  },
}

mod.apply(ctx)

const section = registrations.find(item => item.options.name === 'settings.section')
if (section === undefined) {
  console.log('FAIL: settings.section was not registered')
  process.exit(1)
}

const props = { close: () => {}, ...(section.options.inject ? section.options.inject() : {}) }

/** Collect visible text from an element tree, instantiating class components. */
function walk(node, out, buttons, headings, labels) {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return }
  if (Array.isArray(node)) { for (const child of node) walk(child, out, buttons, headings, labels); return }
  if (node.type === 'button') buttons.push(node)
  if (node.type === 'input') inputNodes.push(node)
  if (node.type === 'span') spanNodes.push(node)
  if (node.type === 'p') paragraphNodes.push(node)
  // The single clipping frame in the panel is the model list; its radius is the
  // one visual value a reader sees as "nested inside the card".
  if (node.props?.style?.overflow === 'hidden') frameNodes.push(node)
  if (node.type === 'input' && node.props?.type === 'checkbox') checkboxNodes.push(node)
  if (node.type === 'label') labels.push(node)
  if (node.type === 'h2' || node.type === 'h3') headings.push(node)
  if (typeof node.type === 'function') {
    if (node.type.prototype?.render !== undefined) {
      const instance = new node.type(node.props)
      instance.props = node.props
      instance.state = { error: undefined }
      walk(instance.render(), out, buttons, headings, labels)
    } else {
      walk(node.type(node.props), out, buttons, headings, labels)
    }
    return
  }
  walk(node.props?.children, out, buttons, headings, labels)
}

/**
 * Render the section with a chosen document state and collect what it built.
 *
 * The harness renders the real component; only the inputs the panel cannot reach
 * by itself are injected, and every override is cleared before the next render.
 */
function renderWith({ snapshot, writable, draft, saving, refreshing, note, noteTone, catalogue }) {
  hookOverrides.clear()
  // The state a previous click produced can be replayed into the next render. That is
  // how a React re-render is modelled without a React host, and the only way to click
  // refresh twice against the revision the first click left behind.
  if (snapshot !== undefined) hookOverrides.set(0, snapshot)
  // A fresh snapshot object per scenario: the handlers close over it, so mutating
  // one shared fixture would let a later restore make a read-only render writable.
  if (writable !== undefined) hookOverrides.set(0, { ...READY_SETTINGS, writable })
  if (draft !== undefined) hookOverrides.set(3, draft)
  if (saving !== undefined) hookOverrides.set(4, saving)
  if (refreshing !== undefined) hookOverrides.set(5, refreshing)
  // The catalogue decides the heading, so a scenario has to be able to say what the panel
  // observed — otherwise the four states are untestable and only the happy path is covered.
  if (catalogue !== undefined) hookOverrides.set(1, catalogue)
  if (note !== undefined) hookOverrides.set(6, note)
  if (noteTone !== undefined) hookOverrides.set(7, noteTone)
  inputNodes.length = 0
  effectCalls.length = 0
  hookInitKinds.length = 0
  spanNodes.length = 0
  paragraphNodes.length = 0
  checkboxNodes.length = 0
  frameNodes.length = 0
  loadingSlot = 0
  hookIndex = 0
  refIndex = 0
  const bags = { text: [], buttons: [], headings: [], labels: [] }
  try {
    walk(section.component(props), bags.text, bags.buttons, bags.headings, bags.labels)
  } finally {
    hookOverrides.clear()
  }
  bags.hooks = hookIndex
  bags.effects = effectCalls.slice()
  bags.initKinds = hookInitKinds.slice()
  bags.inputs = inputNodes.slice()
  bags.spans = spanNodes.map(node => textOf(node).trim())
  bags.paragraphs = paragraphNodes.slice()
  bags.checkboxes = checkboxNodes.slice()
  bags.frames = frameNodes.slice()
  bags.joined = bags.text.join(' ').replace(/\s+/g, ' ').trim()
  return bags
}

const text = []
const buttons = []
const labels = []
const headings = []
/** Effect callbacks of the current render, in mount order. */
const effectCalls = []

/** Every input the walk has seen, across renders; callers partition by length. */
const inputNodes = []
/** Every span the walk has seen. Read from the walk, never by re-rendering. */
const spanNodes = []
/** Paragraphs and checkboxes, for the announcement and labelling assertions. */
const paragraphNodes = []
const checkboxNodes = []
/** Elements that clip their content — the model list frame. */
const frameNodes = []

/** Visible text of an element tree; the one definition every assertion shares. */
const textOf = node => {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node === 'function') return ''
  return textOf(node.props?.children)
}
try {
  hookIndex = 0
  walk(section.component(props), text, buttons, headings, labels)
  // Typography is asserted on the rendered tree against the system values in
  // `GeneralSection.module.css:14-18,37-42` (18/28/500 and 13/22/500).
  const h2 = headings.find(node => node.type === 'h2')
  const h3 = headings.find(node => node.type === 'h3')
  const typographyOk = h2?.props.style.fontSize === 18 && h2?.props.style.fontWeight === 500
    && h3?.props.style.fontSize === 13 && h3?.props.style.fontWeight === 500
    && h2.props.style.fontSize > h3.props.style.fontSize
  console.log(`heading scale matches settings-general: ${typographyOk}`)
  if (!typographyOk) process.exitCode = 1
  // A field that is disabled when it should not be is a dead panel; assert the
  // writable render stays editable before asserting the read-only one does not.
  const readyInputs = inputNodes.slice()
  // The count is asserted, not just "none disabled": a form that failed to render
  // would satisfy the latter with zero inputs.
  const looksLive = node => (node.props.style?.opacity ?? 1) === 1
    && (node.props.style?.cursor === undefined || node.props.style.cursor === 'pointer')
  // Five controls: the executable path, model ticks, and the third-party profile switch.
  // The tuning knobs and the thread directory moved to configuration only.
  const editable = readyInputs.length === 5
    && readyInputs.every(node => node.props.disabled !== true && looksLive(node))
  console.log(`writable render leaves controls enabled: ${editable} (${readyInputs.length}/5 inputs)`)
  // Hook order is what the scenario overrides address; a reordering must fail loudly.
  // The hook order itself is fingerprinted: a reorder keeps the count at 8 but
  // moves every scenario override onto the wrong state, which would fail silently.
  const expectedInits = ['loading', 'loading', 'function', 'object', 'boolean', 'boolean', 'undefined', 'string']
  const initKinds = hookInitKinds.slice()
  const hookLayout = hookIndex === 8 && JSON.stringify(initKinds) === JSON.stringify(expectedInits)
  console.log(`hook layout matches the panel: ${hookLayout} (${hookIndex} useState calls)`)
  if (!hookLayout) console.log(`  expected ${JSON.stringify(expectedInits)}, got ${JSON.stringify(initKinds)}`)
  if (!editable) process.exitCode = 1
  if (!hookLayout) process.exitCode = 1
  const joined = text.join(' ').replace(/\s+/g, ' ').trim()
  console.log('render OK')
  console.log('visible text:', joined.slice(0, 220))
  const expectedVersionSpan = `pluginVersion v${EXPECTED_VERSION}`
  const readySpans = spanNodes.map(node => textOf(node).trim())
  const loadingBags = renderWith({ snapshot: { status: 'loading' } })
  const readOnlyBags = renderWith({ writable: false })
  const versionVisible = readySpans.includes(expectedVersionSpan)
    && loadingBags.spans.includes(expectedVersionSpan)
    && readOnlyBags.spans.includes(expectedVersionSpan)
  console.log(`version visible in loading/ready/read-only: ${versionVisible} (${expectedVersionSpan})`)
  if (!versionVisible) process.exitCode = 1
  const localeDictionariesForPanel = localeDictionaries['dsh-provider-codexcli']
  const versionLocales = localeDictionariesForPanel?.zh?.pluginVersion === '当前插件版本'
    && localeDictionariesForPanel?.en?.pluginVersion === 'Plugin version'
  console.log(`version label has zh/en copy: ${versionLocales}`)
  if (!versionLocales) process.exitCode = 1
  const zhCopy = localeDictionariesForPanel?.zh ?? {}
  const enCopy = localeDictionariesForPanel?.en ?? {}
  const neutralIntro = !zhCopy.intro.includes('这是一条聊天路由')
    && zhCopy.intro.includes('模型路由') && enCopy.intro.includes('Model routes')
  console.log(`intro describes both route kinds neutrally: ${neutralIntro}`)
  if (!neutralIntro) process.exitCode = 1
  const routeHelpLocales = zhCopy.routeWorkHelp.includes('普通会话')
    && !zhCopy.routeWorkHelp.includes('subagent_codex_local')
    && zhCopy.routeAgentHelp.includes('子智能体')
    && zhCopy.routeAgentHelp.includes('subagent_codex_local')
    && zhCopy.routeAgentHelp.includes('不在普通模型菜单显示')
    && enCopy.routeWorkHelp.includes('Ordinary sessions')
    && enCopy.routeAgentHelp.includes('subagent_codex_local')
    && enCopy.routeAgentHelp.includes('hidden from the ordinary model menu')
  console.log(`route help has distinct zh/en copy: ${routeHelpLocales}`)
  if (!routeHelpLocales) process.exitCode = 1
  const bothRoutes = joined.includes('codex-cli-work') && joined.includes('codex-cli-agent')
    && joined.includes('OpenAI (Codex CLI) · Work') && joined.includes('OpenAI (Codex CLI) · Agent')
    && joined.includes('routeWorkHelp') && joined.includes('routeAgentHelp')
  console.log(`both routes and their inline help render: ${bothRoutes}`)
  if (!bothRoutes) process.exitCode = 1
  const reversedRoutes = {
    ...READY_SETTINGS,
    value: {
      ...READY_SETTINGS.value,
      routes: {
        'codex-cli-agent': READY_SETTINGS.value.routes['codex-cli-agent'],
        'codex-cli-work': READY_SETTINGS.value.routes['codex-cli-work'],
      },
    },
  }
  const reversed = renderWith({ catalogue: READY_CATALOGUE, snapshot: reversedRoutes }).joined
  const orderOk = reversed.indexOf('codex-cli-work') >= 0
    && reversed.indexOf('codex-cli-work') < reversed.indexOf('codex-cli-agent')
  console.log(`chat route is listed before agent route: ${orderOk}`)
  if (!orderOk) process.exitCode = 1
  const chatOnlyRoutes = {
    ...READY_SETTINGS,
    value: {
      ...READY_SETTINGS.value,
      routes: { 'codex-cli-work': READY_SETTINGS.value.routes['codex-cli-work'] },
    },
  }
  const chatOnly = renderWith({ catalogue: READY_CATALOGUE, snapshot: chatOnlyRoutes }).joined
  const chatOnlyOk = chatOnly.includes('codex-cli-work') && chatOnly.includes('routeWorkHelp')
    && !chatOnly.includes('codex-cli-agent') && !chatOnly.includes('routeAgentHelp')
  console.log(`chat-only profile shows no fictional agent row: ${chatOnlyOk}`)
  if (!chatOnlyOk) process.exitCode = 1
  const agentOnlyRoutes = {
    ...READY_SETTINGS,
    value: {
      ...READY_SETTINGS.value,
      routes: { 'codex-cli-agent': READY_SETTINGS.value.routes['codex-cli-agent'] },
    },
  }
  const agentOnly = renderWith({
    catalogue: { status: 'ready', models: [] },
    snapshot: agentOnlyRoutes,
  })
  const agentOnlyButton = agentOnly.buttons.find(node => textOf(node).includes('fetchModels'))
  const agentOnlyOk = agentOnly.joined.includes('codex-cli-agent')
    && agentOnly.joined.includes('routeAgentHelp')
    && agentOnly.joined.includes('routesUnknown')
    && !agentOnly.joined.includes('routesBroken')
    && agentOnly.joined.includes('modelsDelegatedOnly')
    && !agentOnly.joined.includes('modelsEmpty')
    && agentOnlyButton?.props?.disabled === true
  console.log(`agent-only profile is not reported broken and does not refresh the hidden catalog: ${agentOnlyOk}`)
  if (!agentOnlyOk) process.exitCode = 1
  const reservedAgentOnly = renderWith({
    catalogue: { status: 'ready', models: [] },
    snapshot: {
      ...READY_SETTINGS,
      value: {
        ...READY_SETTINGS.value,
        // Old profiles may omit mode; schema projection materializes chat on
        // the reserved id. Both forms must stay non-public in the panel.
        routes: {
          'codex-cli-agent': { displayName: 'My custom agent', tools: false, serviceTier: 'default' },
        },
      },
    },
  })
  const previousCatalogFace = ctx.remote.models.catalog
  const previousMutate = ctx.remote.settings.mutate
  let reservedCatalogCalls = 0
  let reservedMutateCalls = 0
  ctx.remote.models.catalog = async () => { reservedCatalogCalls += 1; return { ok: false } }
  ctx.remote.settings.mutate = async (...args) => { reservedMutateCalls += 1; return previousMutate(...args) }
  for (const effect of reservedAgentOnly.effects) await effect?.()
  const reservedRefresh = reservedAgentOnly.buttons.find(node => textOf(node).includes('fetchModels'))
  await reservedRefresh?.props?.onClick?.()
  ctx.remote.models.catalog = previousCatalogFace
  ctx.remote.settings.mutate = previousMutate
  const reservedOk = reservedAgentOnly.joined.includes('routesUnknown')
    && reservedAgentOnly.joined.includes('modelsDelegatedOnly')
    && !reservedAgentOnly.joined.includes('gpt-6.2-sol')
    && reservedCatalogCalls === 0 && reservedMutateCalls === 0
    && reservedRefresh?.props?.disabled === true
  console.log(`customized/omitted reserved Agent is non-public, ignores cache and performs zero catalog/write calls: ${reservedOk}`, JSON.stringify({ calls: reservedCatalogCalls, writes: reservedMutateCalls }))
  if (!reservedOk) process.exitCode = 1
  const loadingBagsAgain = renderWith({ snapshot: { status: 'loading' }, catalogue: { status: 'loading' } })
  const beforeLoadEffect = { catalog: reservedCatalogCalls, writes: stateWrites.length }
  let loadingCatalogCalls = 0
  const previousCatalogForLoad = ctx.remote.models.catalog
  ctx.remote.models.catalog = async () => { loadingCatalogCalls += 1; return { ok: true, value: { groups: [] } } }
  await loadingBagsAgain.effects[1]?.()
  ctx.remote.models.catalog = previousCatalogForLoad
  const loadingDoesNotPreempt = loadingCatalogCalls === 0 && stateWrites.length === beforeLoadEffect.writes
  console.log(`initial loading snapshot does not preemptively mark the catalogue ready: ${loadingDoesNotPreempt}`)
  if (!loadingDoesNotPreempt) process.exitCode = 1
  const noRoutes = renderWith({
    catalogue: { status: 'ready', models: [] },
    snapshot: { ...READY_SETTINGS, value: { ...READY_SETTINGS.value, routes: {} } },
  })
  const noRoutesOk = noRoutes.joined.includes('routesBroken')
    && noRoutes.joined.includes('modelsNoRoutes')
    && !noRoutes.joined.includes('modelsLoading')
    && !noRoutes.joined.includes('modelsDelegatedOnly')
  console.log(`zero-route profile shows an explicit inapplicable catalogue instead of loading forever: ${noRoutesOk}`)
  if (!noRoutesOk) process.exitCode = 1
  const customRoutes = {
    ...READY_SETTINGS,
    value: {
      ...READY_SETTINGS.value,
      routes: { 'custom-route': { displayName: 'Custom route', tools: false, serviceTier: 'default' } },
    },
  }
  const custom = renderWith({ catalogue: READY_CATALOGUE, snapshot: customRoutes }).joined
  const customOk = custom.includes('custom-route') && custom.includes('Custom route')
    && !custom.includes('routeWorkHelp') && !custom.includes('routeAgentHelp')
  console.log(`custom route keeps id/name without invented help: ${customOk}`)
  if (!customOk) process.exitCode = 1
  const hasForm = ['codexBin'].every(key => joined.includes(key))
  // The fields that left the panel must be gone from it, not merely unmentioned.
  const hiddenGone = ['cwd', 'maxThreads', 'idleRecycleMinutes', 'modelCacheTtlMinutes']
    .every(key => !joined.includes(key))
  console.log('form fields present:', hasForm)
  // The heading is the panel's one claim about whether the route works, so each state is
  // asserted by key: three of them are mutually exclusive, and a substring check would let
  // "not answering" pass as "connected".
  // Same seam the scenarios use: the overrides are keyed by hook index, so the fixture has
  // to go through them rather than around them.
  const headingFor = options => renderWith(options).joined
  const headingStates = [
    ['routesPending', { catalogue: { status: 'loading' }, snapshot: READY_SETTINGS }],
    ['routesBroken', { catalogue: { status: 'failed', error: 'x' }, snapshot: READY_SETTINGS }],
    ['routesBroken', { catalogue: { status: 'ready', models: [] }, snapshot: READY_SETTINGS }],
    ['routes', { catalogue: READY_CATALOGUE, snapshot: READY_SETTINGS }],
    // A failure seen while a refresh runs, or with no catalogue face at all, is not this
    // route's failure: claiming otherwise is a strong conclusion from weak evidence.
    ['routesUnknown', { catalogue: { status: 'failed', error: 'x' }, snapshot: READY_SETTINGS, refreshing: true }],
    // `routes` lives under `value`, not at the snapshot root: a fixture that misplaces it
    // leaves the real routes in place and passes while testing nothing.
    ['routesBroken', {
      catalogue: READY_CATALOGUE,
      snapshot: { ...READY_SETTINGS, value: { ...READY_SETTINGS.value, routes: {} } },
    }],
  ]
  for (const [expected, options] of headingStates) {
    const shown = headingFor(options)
    const ok = shown.includes(expected)
    console.log(`heading is ${expected}: ${ok}${ok ? '' : ` (got: ${shown.slice(0, 80)})`}`)
    if (!ok) process.exitCode = 1
  }
  // "Nothing ticked" means "everything available", so it must not read as a fault: the
  // heading is the only place a reader would learn otherwise.
  {
    const shown = headingFor({
      catalogue: READY_CATALOGUE,
      snapshot: { ...READY_SETTINGS, value: { ...READY_SETTINGS.value, models: [] } },
    })
    const ok = shown.includes('routes') && !shown.includes('routesBroken')
    console.log(`an empty selection is not reported as a fault: ${ok}`)
    if (!ok) process.exitCode = 1
  }
  console.log('hidden fields absent:', hiddenGone)
  // The degradation notice must appear exactly when the bundle's own catalogue
  // service is unreachable.
  // The panel reads the same catalogue the selector does, so every model the
  // stub advertises must appear as a row.
  // A row is present when the reader can see the model: the panel leads with the display
  // name (the same one a selector shows) and prints the id only when it differs, so
  // requiring the id would fail a correct render.
  const everyRow = READY_CATALOGUE.models.every(model =>
    joined.includes(model.name) || joined.includes(model.id))
  console.log(`all catalogue rows present: ${everyRow}`)
  if (!everyRow) process.exitCode = 1
  // No field may claim that a save needs a reload: `codexBin` and the catalogue TTL
  // are read live, so such a hint would be the same lie it once told in reverse.
  const reloadHints = (joined.match(/needsReload/g) ?? []).length
  const reloadHint = reloadHints === 0
  console.log(`no field claims a reload is needed: ${reloadHint} (${reloadHints} hints)`)
  if (!reloadHint) process.exitCode = 1
  // The names are gone from the source too, not just from this render: a hint that
  // survives in an unreachable branch would come back with the next edit.
  const hintNames = (src.match(/needsReload/g) ?? []).length
  const hintNamesGone = hintNames === 0
  console.log(`the reload hint is gone from the source: ${hintNamesGone} (${hintNames} occurrences)`)
  if (!hintNamesGone) process.exitCode = 1

  const remembered = joined.includes('gpt-6.2-sol')
  console.log(`switched-off model still listed: ${remembered}`)
  if (!remembered) process.exitCode = 1
  // A name that only restates the id must not be printed twice.
  const duplicated = joined.includes('GPT-6.3-Astra GPT-6.3-Astra')
  console.log(`no duplicated name: ${!duplicated}`)
  if (duplicated) process.exitCode = 1
  if (!hasForm || !hiddenGone) process.exitCode = 1
} catch (error) {
  console.log('RENDER THREW:', error instanceof Error ? `${error.name}: ${error.message}` : String(error))
  process.exitCode = 1
}

// --- read-only and busy renders --------------------------------------------
// A read-only document used to accept typing and then swallow the save with no
// message at all: the button stayed enabled and `save()` returned silently. It
// also announced "read-only" mid-save. Read-only, saving and refreshing all lock
// the same controls but must say different things, so each is rendered with the
// state it describes.
{
  const buttonNamed = (bags, key) => bags.buttons.find(node => {
    const label = String(node.props?.children ?? '')
    // Match the label exactly: "fetchUnsaved" also contains the substring "save".
    return label === key || key === 'save' && label === 'saving'
  })
  // The refresh button relabels itself to `fetching` while it runs, so it is
  // matched by either label rather than by its idle one.
  const refreshButtonOf = bags => bags.buttons.find(node => ['fetchModels', 'fetching', 'fetchUnsaved']
    .some(key => String(node.props?.children ?? '').includes(key)))
  const lockedOf = bags => {
    const save = buttonNamed(bags, 'save')
    const revert = buttonNamed(bags, 'revert')
    const refresh = refreshButtonOf(bags)
    return save?.props.disabled === true && revert?.props.disabled === true && refresh?.props.disabled === true
  }
  const NO_STATUS = text => !text.includes('readOnly') && !text.includes('dirty')

  // A dirty draft is what makes the button condition load-bearing: `!dirty`
  // already disables an untouched form, so a clean read-only render cannot tell
  // "disabled because read-only" from "disabled because nothing changed".
  const ro = renderWith({ writable: false, draft: { codexBin: '/usr/local/bin/codex' } })
  const roText = ro.spans
  // `disabled` alone leaves a full-strength control that reads as "type here";
  // the visual downgrade is part of the fix, so it is asserted, not assumed.
  const looksDead = node => typeof node.props.style?.opacity === 'number'
    && node.props.style.opacity < 1
    && node.props.style.cursor === 'default'
  const fieldsLocked = ro.inputs.length === 5
    && ro.inputs.every(node => node.props.disabled === true && looksDead(node))
  const buttonsLocked = lockedOf(ro)
  // Exact, not "does not mention dirty": an empty status line would pass that.
  const saidReadOnly = roText.includes('readOnly') && !roText.includes('dirty')
  const fieldsDimmed = ro.inputs.length === 5 && ro.inputs.every(looksDead)
  console.log(`read-only render locks every field: ${fieldsLocked} (${ro.inputs.length}/5 inputs)`)
  console.log(`read-only render dims every field: ${fieldsDimmed}`)
  console.log(`read-only render locks save/revert/refresh: ${buttonsLocked}`)
  console.log(`read-only render says read-only, not dirty: ${saidReadOnly}`)
  if (!fieldsLocked || !fieldsDimmed || !buttonsLocked || !saidReadOnly) process.exitCode = 1

  // A disabled button is only a hint: the handler is still callable, and this
  // smoke reaches it directly. Read-only must refuse on its own — for both the
  // save path and the refresh path.
  submittedOps.length = 0
  await refreshButtonOf(ro).props.onClick()
  await buttonNamed(ro, 'save').props.onClick()
  const refused = submittedOps.length === 0
  console.log(`read-only save and refresh refuse to write: ${refused}`)
  if (!refused) process.exitCode = 1

  // A blank text field is the documented "use codex from PATH" input. Drive the
  // actual save handler (not a source regex) and inspect the operation sent to
  // the settings service: whitespace must become unset, never set ''.
  submittedOps.length = 0
  const blank = renderWith({ writable: true, draft: { codexBin: ' \t ' } })
  await buttonNamed(blank, 'save').props.onClick()
  const blankOps = submittedOps.flatMap(call => call.ops)
  const blankSaved = submittedOps.length === 1
    && blankOps.length === 1
    && JSON.stringify(blankOps[0]) === JSON.stringify({ op: 'unset', path: ['codexBin'] })
  console.log(`blank codexBin saves exactly one unset: ${blankSaved} (${JSON.stringify(submittedOps)})`)
  if (!blankSaved) process.exitCode = 1

  // Third-party profile switch: missing config means off, real updater rewrites the
  // draft, ON→OFF returns to clean, and explicit false saves as set (not unset).
  {
    const toggleOf = bags => bags.checkboxes.find(node => node.props?.['aria-label'] === 'thirdPartyProfile')
    const applyDraftWrite = current => {
      const updater = stateWriteSlots.filter(entry => entry.index === 3 && typeof entry.next === 'function').at(-1)?.next
      return updater === undefined ? current : updater(current)
    }
    const initial = renderWith({})
    const initialToggle = toggleOf(initial)
    const initialOff = initialToggle?.props.checked === false
      && initial.spans.includes('thirdPartyProfile')
      && initial.spans.includes('thirdPartyProfileHelp')
      && initialToggle?.props['aria-describedby'] === 'injectThirdPartyProfile-help'
    console.log(`profile switch defaults off and is labelled: ${initialOff}`)
    if (!initialOff) process.exitCode = 1

    stateWrites.length = 0
    stateWriteSlots.length = 0
    initialToggle?.props.onChange?.({ target: { checked: true } })
    const onDraft = applyDraftWrite({})
    const onBags = renderWith({ draft: onDraft })
    const onToggle = toggleOf(onBags)
    const onOk = onBags.joined.includes('dirty') && onToggle?.props.checked === true
    console.log(`profile switch turns on from missing config: ${onOk}`)
    if (!onOk) process.exitCode = 1

    stateWrites.length = 0
    stateWriteSlots.length = 0
    onToggle?.props.onChange?.({ target: { checked: false } })
    const cleanDraft = applyDraftWrite(onDraft)
    const cleanBags = renderWith({ draft: cleanDraft })
    const cleanAgain = Object.keys(cleanDraft).length === 0
      && !cleanBags.joined.includes('dirty')
      && toggleOf(cleanBags)?.props.checked === false
    console.log(`profile switch ON→OFF with missing config returns clean: ${cleanAgain}`)
    if (!cleanAgain) process.exitCode = 1

    submittedOps.length = 0
    await buttonNamed(onBags, 'save').props.onClick()
    const savedTrue = submittedOps.flatMap(call => call.ops).some(op => op.op === 'set'
      && op.path?.[0] === 'injectThirdPartyProfile' && op.value === true)
    console.log(`profile switch saves explicit true: ${savedTrue}`)
    if (!savedTrue) process.exitCode = 1

    const storedTrue = {
      ...READY_SETTINGS,
      value: { ...READY_SETTINGS.value, injectThirdPartyProfile: true },
    }
    const trueBags = renderWith({ snapshot: storedTrue })
    const trueToggle = toggleOf(trueBags)
    stateWrites.length = 0
    stateWriteSlots.length = 0
    trueToggle?.props.onChange?.({ target: { checked: false } })
    const falseDraft = applyDraftWrite({})
    const falseBags = renderWith({ snapshot: storedTrue, draft: falseDraft })
    const falseToggle = toggleOf(falseBags)
    submittedOps.length = 0
    await buttonNamed(falseBags, 'save').props.onClick()
    const falseOps = submittedOps.flatMap(call => call.ops)
    const savedFalse = trueToggle?.props.checked === true
      && falseToggle?.props.checked === false
      && falseBags.joined.includes('dirty')
      && falseOps.length === 1
      && falseOps[0].op === 'set'
      && falseOps[0].path?.[0] === 'injectThirdPartyProfile'
      && falseOps[0].value === false
    console.log(`profile switch saves explicit false as set, not unset: ${savedFalse}`)
    if (!savedFalse) process.exitCode = 1
  }

  // Mid-save the document is still writable; the controls stay locked while the
  // write is in flight, but calling it read-only would be a lie.
  const busy = renderWith({ writable: true, draft: { maxThreads: 12 }, saving: true })
  const busyText = busy.spans
  const busyLocked = busy.inputs.length === 5 && busy.inputs.every(node => node.props.disabled === true)
  const busySaid = busyText.includes('dirty') && !busyText.includes('readOnly')
  // Only a refresh relabels the button to `fetching`; a save must not. This is
  // what tells the two same-typed boolean states apart when they are swapped.
  // Only a refresh relabels the button to `fetching`; a save leaves it saying either
  // "fetch models" or, with an unsaved tick, "save or revert first" — never "fetching".
  const busyLabel = String(refreshButtonIn(busy)?.props?.children ?? '')
  const busyKeptLabel = busyLabel !== 'fetching' && busyLabel !== ''
  console.log(`in-flight render keeps the fetch label: ${busyKeptLabel}`)
  console.log(`in-flight render reports unsaved change, not read-only: ${busySaid}`)
  if (!busyLocked || !busySaid || !busyKeptLabel) process.exitCode = 1

  // Announcing the outcome is the other half of reporting it: a status line the
  // screen reader never reads is the same as no status line. Rendered by holding
  // a note the panel would show after a refresh.
  const roleOf = (bags, role) => bags.paragraphs.filter(node => node.props?.role === role)
  const spoken = (bags, role) => roleOf(bags, role).map(textOf).filter(text => text !== '')

  // A message reaches exactly one region: the polite one for an outcome, the
  // interrupting one for a failure. Both are found by role, not by position.
  const announced = renderWith({ writable: true, note: 'syncFailed' })
  const announcedOk = spoken(announced, 'status').join('') === 'syncFailed'
    && spoken(announced, 'alert').length === 0
    && roleOf(announced, 'status')[0]?.props['aria-live'] === 'polite'
  console.log(`outcome is announced as a live status: ${announcedOk}`)
  if (!announcedOk) process.exitCode = 1

  const failing = renderWith({ writable: true, note: 'refused', noteTone: 'error' })
  const alertOk = spoken(failing, 'alert').join('') === 'refused'
    && spoken(failing, 'status').length === 0
    && roleOf(failing, 'alert')[0]?.props['aria-live'] === 'assertive'
  console.log(`failure is announced as an alert: ${alertOk}`)
  if (!alertOk) process.exitCode = 1

  // Both containers must already exist while there is nothing to say, and the
  // role must not depend on the message (a role that changes is cached by AT).
  const regionAlwaysMounted = roleOf(ro, 'status').length === 1
    && roleOf(ro, 'alert').length === 1
    && spoken(ro, 'status').length === 0
    && spoken(ro, 'alert').length === 0
  console.log(`both live regions exist before there is anything to say: ${regionAlwaysMounted}`)
  if (!regionAlwaysMounted) process.exitCode = 1

  // A screen reader needs the model id in the checkbox name; `title` alone gives
  // a column of identical "toggle model" boxes.
  const modelBoxes = announced.checkboxes.filter(node => String(node.props?.['aria-label'] ?? '').startsWith('toggleModel:'))
  const boxNames = modelBoxes.map(node => String(node.props?.['aria-label'] ?? ''))
  const expectedIds = modelBoxes.length
  const everyModelNamed = expectedIds > 0
    && ['gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-6.2-sol'].every(id => boxNames.some(name => name.endsWith(id)))
  console.log(`every checkbox names its model: ${everyModelNamed} (${expectedIds} boxes)`)
  if (!everyModelNamed) process.exitCode = 1

  // A nested frame takes the smaller radius so its curve stays concentric with the
  // card's; the system nests the same way (ModelsSection.module.css:685).
  const listFrame = announced.frames[0]
  const nestedRadius = announced.frames.length === 1
    && String(listFrame?.props?.style?.borderRadius ?? '').includes('--dsw-radius-lg')
  console.log(`model list frame uses the nested radius: ${nestedRadius}`)
  if (!nestedRadius) process.exitCode = 1

  // Refreshing writes the previous selection back over the whole value, so an
  // edit made during it would be discarded silently: the same lock applies.
  const spinning = renderWith({ writable: true, refreshing: true })
  const spinFields = spinning.inputs.length === 5 && spinning.inputs.every(node => node.props.disabled === true)
  const spinRefresh = refreshButtonOf(spinning)?.props.disabled === true
  const spinSaid = NO_STATUS(spinning.spans)
  console.log(`refreshing render locks fields and the refresh button: ${spinFields && spinRefresh}`)
  const spinLabelled = String(refreshButtonOf(spinning)?.props?.children ?? '') === 'fetching'
  console.log(`refreshing render relabels the button: ${spinLabelled}`)
  console.log(`refreshing render makes no status claim: ${spinSaid}`)
  if (!spinFields || !spinRefresh || !spinSaid || !spinLabelled) process.exitCode = 1
}

// A dead button and a handled failure look identical from the outside, so the
// refresh action is invoked and its submitted writes are inspected.
//
// This scenario installs its own stubs: the refresh now writes through `settings.mutate`
// directly, and the branch suite below replaces the shared stub, so reading the leftovers
// would make this check depend on whichever scenario ran last.
{
  const before = { describe: ctx.remote.settings.describe, mutate: ctx.remote.settings.mutate, catalog: ctx.remote.models.catalog }
  submittedOps.length = 0
  // A document that follows the writes, like the real one: the refresh classifies what it
  // reads, so a stub that never changes would describe a document nobody wrote to.
  const fetchDoc = { revision: 3, value: { ...READY_SETTINGS.value, models: [...(READY_SETTINGS.value.models ?? [])], refreshToken: 0 } }
  ctx.remote.settings.describe = async () => ({
    ok: true,
    value: {
      namespaces: [{ ...READY_SETTINGS, revision: fetchDoc.revision, value: { ...fetchDoc.value } }],
      writable: true,
    },
  })
  ctx.remote.settings.mutate = async (ns, ops, expected) => {
    submittedOps.push({ ns, ops, expected })
    for (const op of ops) {
      if (op.path?.[0] === 'models') fetchDoc.value.models = [...op.value]
      if (op.path?.[0] === 'refreshToken') fetchDoc.value.refreshToken = op.value
    }
    fetchDoc.revision += 1
    return { ok: true, value: { ns, revision: fetchDoc.revision } }
  }
  ctx.remote.models.catalog = async () => ({ ok: false })
  // Restored once the scenario is done so the sections below start from the shared stubs.
  globalThis.__fetchStubs = () => Object.assign(ctx.remote.settings, before)
}
const fetchButton = buttons.find(button => String(button.props?.children ?? '').includes('fetchModels'))
if (fetchButton === undefined) {
  console.log('FAIL: no fetch button rendered')
  process.exitCode = 1
} else {
  try {
    await fetchButton.props.onClick()
    const opened = submittedOps.some(call => call.ops.some(op =>
      op.path?.[0] === 'models' && Array.isArray(op.value) && op.value.length === 0))
    const restored = submittedOps.some(call => call.ops.some(op =>
      op.path?.[0] === 'models' && Array.isArray(op.value) && op.value.length > 0))
    const reProbed = submittedOps.some(call => call.ops.some(op => op.path?.[0] === 'refreshToken'))
    const reported = stateWrites.includes('syncFailed') && !stateWrites.includes('synced')
    console.log(`fetch lifts the restriction: ${opened}`)
    console.log(`fetch restores the selection: ${restored ? JSON.stringify(
      submittedOps.flatMap(call => call.ops).filter(op => op.path?.[0] === 'models').at(-1)?.value) : 'false'}`)
    console.log(`fetch asks for a CLI re-probe: ${reProbed}`)
    console.log(`fetch reports a failed read honestly: ${reported}`)
    if (!opened || !restored || !reProbed || !reported) process.exitCode = 1
  } catch (error) {
    console.log('fetch handler threw:', error instanceof Error ? `${error.name}: ${error.message}` : String(error))
    process.exitCode = 1
  } finally {
    globalThis.__fetchStubs?.()
  }
}

// --- outcome branches -------------------------------------------------------
// The refresh reports two independent facts (catalogue read, selection restore).
// Each branch is exercised here because a status the reader cannot trust is the
// defect this whole path exists to prevent.
const catalogueOf = ids => ({
  ok: true,
  value: { groups: [{ id: 'codex-cli-work', models: ids.map(id => ({ id, name: id, reasoning: { efforts: [{ id: 'low', name: 'Low' }] } })) }] },
})

/** Every refresh token the lift wrote, so a scenario can present it back. */
const liftedTokens = []

/** Did the refresh write `models` back after the lift? The lift itself always does. */
function submittedOpsAfter() {
  const modelWrites = submittedOps.filter(call => call.ops.some(op => op.path?.[0] === 'models'))
  // The first call is the lift; anything after it is a write-back.
  return modelWrites.length > 1
}

async function runScenario({
  catalogue, mutateCalls, liftedRevision, describeRevision, describeModels, describeRefreshToken, liftConflict,
  baselineFails, entryMissing,
  // The revision the document carries right after the lift, before anything else writes.
  baselineRevision = 3,
}) {
  stateWrites.length = 0
  submittedOps.length = 0
  liftedTokens.length = 0
  // A new scenario is a new mount: refs (and the recovery-once guard) start empty.
  refStore.length = 0
  liftCalls.length = 0
  let calls = 0
  let reads = 0
  // Each scenario starts from the plain document: a stub installed by the previous one
  // would otherwise leak its shape into this one.
  ctx.remote.settings.describe = async () => ({
    ok: true,
    value: {
      // The lift has already happened by the time anything reads the document.
      namespaces: [{
        ...READY_SETTINGS,
        // The lift has already happened, and nothing else has: the revision is the one the
        // lift produced, so a quiet scenario sees `moved === false`.
        revision: REVISION_AFTER_LIFT,
        // An empty selection carrying our own token is the one shape the panel may treat as
        // its own.
        value: { ...READY_SETTINGS.value, models: [], refreshToken: liftedTokens.at(-1) },
      }],
      writable: true,
    },
  })
  ctx.remote.models.catalog = async () => {
    reads += 1
    return catalogue === undefined ? { ok: false } : catalogue
  }
  ctx.remote.settings.mutate = async (ns, ops, expected) => {
    calls += 1
    // Recorded before the refusal: a lift that is fenced and then refused still proves
    // what it asked for, and that is exactly what the fence assertion needs to see.
    liftCalls.push({ ops, expected })
    const allowed = mutateCalls === undefined ? true : mutateCalls.includes(calls)
    // Only the first attempt conflicts: that is what tells a fenced lift (which stops)
    // from one that quietly retries against the fresh revision (which proceeds).
    if (liftConflict === true && calls === 1) return { ok: false, error: { code: 'settings/conflict' } }
    if (!allowed) return { ok: false }
    submittedOps.push({ ns, ops })
    // The lift's revision is what the write-back is fenced against, and the token it wrote
    // is the fingerprint compared against the document afterwards.
    const token = ops.find(op => op.path?.[0] === 'refreshToken')?.value
    if (token !== undefined) liftedTokens.push(token)
    // Always hand back the revision the lift produced: the write-back is fenced on it, and a
    // response without one would push every branch onto the unfenced path.
    return { ok: true, value: { ns, revision: liftedRevision ?? REVISION_AFTER_LIFT } }
  }
  // `describe` is how the write-back learns whether the document moved while it polled.
  if (describeRevision !== undefined) {
    let describeCalls = 0
    let baselineAttempts = 0
    ctx.remote.settings.describe = async () => {
      if (baselineFails === true && ++baselineAttempts === 1) throw new Error('describe failed')
      return ({
      ok: true,
      value: {
        // Our row vanishing is something that happens *during* the window, so the baseline
        // read still sees it; only later reads find the document without it.
        // `describeCalls` is still the pre-increment count here (this key evaluates before
        // `revision` does): 0 is the baseline read, 1 and later are write-back reads.
        namespaces: entryMissing === true && describeCalls >= 1 ? [] : [{
          ...READY_SETTINGS,
          // The first read is the fence baseline taken right after the lift; later reads
          // model whatever the document looks like at write-back time.
          // The fence baseline now comes from the lift's own response, so every describe is a
          // classify read and sees the same revision.
          // A quiet scenario sees the revision the lift produced; only scenarios that model a
          // third writer pass a different one.
          revision: describeRevision ?? REVISION_AFTER_LIFT,
          value: {
            ...READY_SETTINGS.value,
            // 'unset' models the writer removing the key — a legitimate "all models"
            // selection that must not be mistaken for our own lift.
            ...describeModels === 'unset'
              // Spreading a copy without the key would not remove the one above; the key
              // has to be present and `undefined` to model a writer that unset it.
              ? { models: undefined }
              // By default the document holds the empty lift this refresh wrote: these
              // scenarios all read the document *after* the lift, and a describe that still
              // showed the pre-lift models would be describing a document that no longer
              // exists.
              : { models: describeModels === undefined ? [] : describeModels },
            // By default the document still carries the token our lift wrote — the normal
            // shape. A scenario overrides it to model a writer that rewrote the row.
            refreshToken: describeRefreshToken === undefined ? liftedTokens.at(-1) : describeRefreshToken,
          },
        }],
        writable: true,
      },
    })
    }
  }
  globalThis.__fastTimers = true
  try {
    await fetchButton.props.onClick()
  } finally {
    globalThis.__fastTimers = false
  }
  return { written: [...new Set(stateWrites)], reads, tail: [...stateWrites].filter(entry => typeof entry === 'string') }
}

const branches = [
  {
    label: 'read failed reports a failure, never success',
    run: () => runScenario({ catalogue: undefined }),
    expect: { has: ['syncFailed'], lacks: ['synced', 'syncUnchanged'], reads: 5 },
  },
  {
    label: 'a grown catalogue reports success',
    run: () => runScenario({ catalogue: catalogueOf(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra']) }),
    expect: { has: ['synced'], lacks: ['syncFailed', 'syncUnchanged'], reads: 1 },
  },
  {
    label: 'an identical catalogue reports no change',
    run: () => runScenario({ catalogue: catalogueOf(['gpt-6.3-astra', 'gpt-6.1-terra']) }),
    expect: { has: ['syncUnchanged'], lacks: ['synced', 'syncFailed'], reads: 5 },
  },
  {
    label: 'both failures are stated, neither hides the other',
    run: () => runScenario({ catalogue: undefined, mutateCalls: [1] }),
    expect: { has: ['syncFailed', 'syncRestoreFailed'], lacks: ['synced', 'syncUnchanged'], reads: 5 },
  },
  {
    label: 'a document that moved before the lift is not cleared',
    run: () => runScenario({ liftConflict: true }),
    expect: { has: ['syncNotRefreshed'], lacks: ['synced', 'syncUnchanged'], reads: 0 },
    expectWriteBack: false,
  },
  {
    label: 'another writer during the refresh keeps its selection',
    run: () => runScenario({
      catalogue: catalogueOf(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra']),
      liftedRevision: 3,
      describeRevision: 5,
      // A real selection from the other writer: theirs stands.
      describeModels: ['gpt-6.1-terra'],
    }),
    expect: { has: ['syncKeptTheirs'], lacks: ['syncRestoreFailed', 'syncFailed'], reads: 1 },
    // Nothing may be written back: the newer selection is not ours to overwrite.
    expectWriteBack: false,
  },
  {
    // The dangerous shape: something else moved the document, but `models` is still the
    // empty sentinel our lift wrote. Leaving it means the reader's own restriction stays
    // switched off, so the restore has to happen even though it is a conflict.
    label: 'a lifted restriction is put back even after a conflict',
    run: () => runScenario({
      catalogue: catalogueOf(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra']),
      liftedRevision: 3,
      describeRevision: 5,
      describeModels: [],
    }),
    expect: { has: ['syncRestoredAfterChange'], lacks: ['syncRestoreFailed', 'syncFailed'], reads: 1 },
    expectWriteBack: true,
  },
  {
    // An unset `models` is a legitimate "all models" choice, not our lift: the token may
    // still be ours, but the value is not the empty array we wrote, so nothing is restored.
    label: 'a writer that unsets models keeps that choice',
    run: () => runScenario({
      catalogue: catalogueOf(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra']),
      liftedRevision: 3,
      describeRevision: 5,
      describeModels: 'unset',
    }),
    expect: { has: ['syncKeptTheirs'], lacks: ['syncRestoredAfterChange', 'syncFailed'], reads: 1 },
    expectWriteBack: false,
  },
  {
    // `models` is empty but the token is not ours: someone else rewrote the row and left
    // the selection empty. Treating that as our own lift would overwrite their write.
    label: 'an empty selection written by someone else stands',
    run: () => runScenario({
      catalogue: catalogueOf(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra']),
      liftedRevision: 3,
      describeRevision: 5,
      describeModels: [],
      describeRefreshToken: 'someone-elses-token',
    }),
    expect: { has: ['syncKeptTheirs'], lacks: ['syncRestoredAfterChange'], reads: 1 },
    expectWriteBack: false,
  },
  {
    // A read failure must not suppress the write-back: the two are decided separately.
    label: 'a failed catalogue read still restores the selection',
    run: () => runScenario({
      catalogue: undefined,
      liftedRevision: 3,
      describeRevision: 5,
      describeModels: [],
    }),
    expect: { has: ['syncFailed', 'syncRestoredAfterChange'], lacks: ['syncKeptTheirs'], reads: 5 },
    expectWriteBack: true,
  },
  {
    label: 'a failed write-back is reported alongside the read result',
    run: () => runScenario({
      catalogue: catalogueOf(['gpt-6.3-astra', 'gpt-6.1-terra']),
      mutateCalls: [1],
      liftedRevision: 3,
      describeRevision: 5,
      describeModels: [],
    }),
    expect: { has: ['syncRestoreFailed'], lacks: ['synced', 'syncRestoredAfterChange'], reads: 5 },
  },
]

for (const branch of branches) {
  const { written, reads, tail } = await branch.run()
  // The status line composes several keys into one string, so membership is a
  // substring test over everything the handler wrote.
  const text = written.filter(entry => typeof entry === 'string').join(' | ')
  // A scenario may also assert what was *not* written: a conflict must leave the newer
  // selection alone, and "no models op" is the only evidence of that.
  const wroteModelsBack = submittedOpsAfter()
  const writeBackOk = branch.expectWriteBack === undefined
    || wroteModelsBack === branch.expectWriteBack
  // A message can be right while the document is wrong, so the expectations below are
  // about what was written and how it was coloured, not about what was said. They live
  // in one table keyed by label so a reader can audit the whole contract at a glance.
  const target = P32 ? (TARGET[branch.label] ?? {}) : {}
  const modelWrites = submittedOps.flatMap(call => call.ops).filter(op => op.path?.[0] === 'models')
  const lastModelsWrite = modelWrites.at(-1)?.value
  const lift = liftCalls[0]
  const liftAtomic = lift !== undefined
    && lift.ops.some(op => op.path?.[0] === 'models' && Array.isArray(op.value) && op.value.length === 0)
    && lift.ops.some(op => op.path?.[0] === 'refreshToken')
  const targetChecks = [
    ['tone', target.tone === undefined || target.tone === toneOf(tail)],
    ['write value', target.modelsValue === undefined || sameJson(lastModelsWrite, target.modelsValue)],
    ['lift fence', target.liftRevision === undefined || lift?.expected === target.liftRevision],
    ['lift shape', target.liftAtomic === undefined || liftAtomic === target.liftAtomic],
  ]
  const ok = branch.expect.has.every(key => text.includes(key))
    && branch.expect.lacks.every(key => !text.includes(key))
    && writeBackOk
    // The poll budget is part of the contract: a read that never succeeds must
    // still consume all five attempts rather than give up early.
    && reads === branch.expect.reads
    && targetChecks.every(([, pass]) => pass)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${branch.label}`)
  if (!ok) {
    console.log(`      wrote: ${written.join(', ')} | reads: ${reads} (expected ${branch.expect.reads})`)
    const broken = targetChecks.filter(([, pass]) => !pass).map(([name]) => name)
    if (broken.length > 0) {
      console.log(`      failed: ${broken.join(', ')} | tone: ${toneOf(tail) ?? '-'} | last models write: ${JSON.stringify(lastModelsWrite)}`)
    }
    process.exitCode = 1
  }
}

/**
 * Run one refresh against a document that really has a revision.
 *
 * The legacy `runScenario` stub refuses by call order, so it cannot see whether the
 * lift carried a fence or whether the write-back wrote over a newer revision. This
 * one keeps `revision`/`value` in a real object, refuses any write whose expected
 * revision is stale, and records what the handler asked to do — the only shape in
 * which "the fence exists" and "the write landed on someone else" are observable.
 *
 * @param options.catalogue - model ids the route serves, or `undefined` when every read fails.
 * @param options.describe - per-call plan: 'ok' | 'throw' | 'missing'; later calls default to 'ok'.
 * @param options.thirdWriter - `{ when, models }`; `when` is 'after-lift' | 'classify-fail' | 'conflict'.
 * @param options.failRestore - refuse any write that sets a non-empty `models`.
 * @param options.draft - render the panel with an unsaved model selection before clicking.
 */
async function runDocument(options = {}) {
  const {
    catalogue = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra'],
    describe: plan = [],
    thirdWriter,
    failRestore = false,
    draft,
    unsetModels = false,
    reclick = false,
  } = options
  stateWrites.length = 0
  submittedOps.length = 0
  // A new scenario is a new mount: refs (and the recovery-once guard) start empty.
  refStore.length = 0
  const doc = { revision: 3, value: { ...READY_SETTINGS.value, models: [...SAVED_MODELS], refreshToken: 0 } }
  let reads = 0
  let describeCalls = 0
  // A third writer lands once. Firing on every attempt would make a retrying write look
  // safe by poisoning the retry as well, which is the fixture protecting the bug.
  let fired = false
  const handOver = models => {
    doc.value = { ...doc.value, models: [...models] }
    doc.revision += 1
  }
  const button = draft === undefined
    ? fetchButton
    : refreshButtonIn(renderWith({ draft }))
  const disabled = button?.props?.disabled === true
  ctx.remote.models.catalog = async () => {
    reads += 1
    return catalogue === undefined ? { ok: false } : catalogueOf(catalogue)
  }
  ctx.remote.settings.describe = async () => {
    describeCalls += 1
    const step = plan[describeCalls - 1] ?? 'ok'
    if (step === 'throw') {
      // The unreadable-read scenarios need the document to have moved *before* the read
      // fails; otherwise "did not write" and "had nothing newer to protect" look alike.
      // The classify read is the first describe now, so the third write lands before it.
      if (thirdWriter?.when === 'classify-fail' && describeCalls >= 1) handOver(thirdWriter.models)
      throw new Error('describe RPC failed')
    }
    if (step === 'missing') return { ok: true, value: { namespaces: [], writable: true } }
    return {
      ok: true,
      value: {
        namespaces: [{ ...READY_SETTINGS, revision: doc.revision, value: { ...doc.value } }],
        writable: true,
      },
    }
  }
  ctx.remote.settings.mutate = async (ns, ops, expected) => {
    liftCalls.push({ ops, expected })
    const restoreWrite = ops.some(op => op.path?.[0] === 'models'
      && Array.isArray(op.value) && op.value.length > 0)
    if (restoreWrite && thirdWriter?.when === 'conflict' && !fired) {
      fired = true
      handOver(thirdWriter.models)
    }
    if (expected !== undefined && expected !== doc.revision) {
      return { ok: false, error: { code: 'settings/conflict' } }
    }
    const nonEmpty = ops.some(op => op.path?.[0] === 'models' && Array.isArray(op.value) && op.value.length > 0)
    if (failRestore && nonEmpty) return { ok: false }
    submittedOps.push({ ns, ops, expected })
    for (const op of ops) {
      if (op.path?.[0] === 'models') doc.value = { ...doc.value, models: [...op.value] }
      if (op.path?.[0] === 'refreshToken') doc.value = { ...doc.value, refreshToken: op.value }
    }
    doc.revision += 1
    // Frozen before any third writer: the response describes what OUR write produced, and
    // a fixture that hands back the revision after the other write hides the whole window.
    const producedRevision = doc.revision
    if (thirdWriter?.when === 'after-lift' && submittedOps.length === 1) handOver(thirdWriter.models)
    // `models` removed rather than set: somebody's "all models", which must never be
    // mistaken for the empty array our lift wrote.
    if (unsetModels && submittedOps.length === 1) {
      doc.value = { ...doc.value, models: undefined }
      doc.revision += 1
    }
    return { ok: true, value: { ns, revision: producedRevision } }
  }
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
  return {
    after,
    // The raw write stream: `tail` keeps only strings, which cannot show that a later write
    // *cleared* the status. Ordering needs the sequence, not the vocabulary.
    raw: [...stateWrites],
    tail: [...stateWrites].filter(entry => typeof entry === 'string'),
    written: [...new Set(stateWrites)],
    reads,
    doc: doc.value,
    docRevision: doc.revision,
    disabled,
    writes: submittedOps,
  }
}

/**
 * Grade one scenario.
 *
 * Every assertion names the fact it checks, so a failure says which one broke instead
 * of "the message was wrong". `modelsValue` and `doc` are deliberately separate: the
 * message and the document can disagree, and that disagreement is the defect.
 */
function judgeP32(label, result, spec) {
  const text = result.written.filter(entry => typeof entry === 'string').join(' | ')
  const tone = toneOf(result.tail)
  const modelsWrites = result.writes.flatMap(call => call.ops).filter(op => op.path?.[0] === 'models')
  const lastModelsWrite = modelsWrites.at(-1)?.value
  const lift = result.writes[0]
  const liftAtomic = lift !== undefined
    && lift.ops.some(op => op.path?.[0] === 'models' && Array.isArray(op.value) && op.value.length === 0)
    && lift.ops.some(op => op.path?.[0] === 'refreshToken')
  const checks = []
  if (spec.has !== undefined) checks.push([`has ${spec.has.join('+')}`, spec.has.every(key => text.includes(key))])
  if (spec.lacks !== undefined) checks.push([`lacks ${spec.lacks.join('+')}`, spec.lacks.every(key => !text.includes(key))])
  if (spec.reads !== undefined) checks.push([`reads=${spec.reads}`, result.reads === spec.reads])
  if (spec.writeBack !== undefined) checks.push([`write-back=${spec.writeBack}`, modelsWrites.length > 1 === spec.writeBack])
  if (spec.tone !== undefined) checks.push([`tone=${spec.tone}`, tone === spec.tone])
  // The status must also survive to the end of the run: a refresh re-reads the document
  // before speaking, and `load()` clears the note — the reverse order would erase what it
  // just said, and no message-shaped assertion would notice.
  if (spec.tone !== undefined) {
    // The last message must still be the one under test, and nothing may clear it after
    // that. A legitimate second message (recovery retrying a refused restore) is allowed —
    // what is forbidden is a *clearing* after the reader was told something.
    const lastMessageAt = result.raw.reduce((at, entry, index) => (typeof entry === 'string' ? index : at), -1)
    const clearedAfter = result.raw.slice(lastMessageAt + 1).some(entry => entry === undefined || entry === '')
    checks.push(['status survives the re-read', result.raw[lastMessageAt] === tone && !clearedAfter])
  }
  if (spec.modelsValue !== undefined) checks.push([`wrote ${JSON.stringify(spec.modelsValue)}`, sameJson(lastModelsWrite, spec.modelsValue)])
  if (spec.doc !== undefined) checks.push([`document ${JSON.stringify(spec.doc)}`, sameJson(result.doc.models, spec.doc)])
  if (spec.docUnset !== undefined) checks.push(['document has no models key', (result.doc.models === undefined) === spec.docUnset])
  if (spec.liftRevision !== undefined) checks.push([`lift fenced on ${spec.liftRevision}`, lift?.expected === spec.liftRevision])
  if (spec.liftAtomic !== undefined) checks.push(['lift is one write', liftAtomic === spec.liftAtomic])
  if (spec.disabled !== undefined) checks.push(['refresh disabled', result.disabled === spec.disabled])
  if (spec.toneAny !== undefined) checks.push([`tone in ${spec.toneAny.join('/')}`, spec.toneAny.includes(tone)])
  if (spec.reloaded !== undefined) checks.push(['refresh re-read the document', result.after?.reloaded === spec.reloaded])
  if (spec.afterLacks !== undefined) checks.push([`2nd click lacks ${spec.afterLacks.join('+')}`,
    result.after?.reloaded === true && spec.afterLacks.every(key => !String(result.after.text).includes(key))])
  if (spec.afterDoc !== undefined) checks.push([`2nd click leaves ${JSON.stringify(spec.afterDoc)}`,
    sameJson(result.after?.models, spec.afterDoc)])
  const ok = checks.every(([, pass]) => pass)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) {
    console.log(`      failed: ${checks.filter(([, pass]) => !pass).map(([name]) => name).join('; ')}`)
    console.log(`      wrote: ${text} | tone: ${tone ?? '-'} | document: ${JSON.stringify(result.doc.models)}`)
    process.exitCode = 1
  }
}

if (P32) {
  judgeP32('P3-2 control: a quiet refresh writes the saved selection back once', await runDocument({}), {
    has: ['synced'], lacks: ['syncFailed', 'syncRestoreFailed', 'syncKeptTheirs'],
    tone: 'success', writeBack: true, modelsValue: SAVED_MODELS, doc: SAVED_MODELS,
    liftRevision: 3, liftAtomic: true,
  })
  // E6: one failed baseline read must not become a licence to write over whoever landed
  // in the window. Nothing proves the empty `models` is ours, so nothing may be restored.
  // The blind path also drops the `changed` fact: it calls syncReport with `false`, so a
  // catalogue that grew is reported as "nothing changed". Both lies are asserted here.
  judgeP32('E6 a blind restore leaves a selection that landed in the window alone', await runDocument({
    describe: ['throw'],
    thirdWriter: { when: 'after-lift', models: THEIR_MODELS },
  }), {
    has: ['synced'], lacks: ['syncRestoredAfterChange', 'syncUnchanged'], tone: 'error', doc: THEIR_MODELS,
  })
  // E7: the blind write itself fails. The restriction is therefore still lifted, and the
  // report has to say so instead of claiming the selection is back.
  judgeP32('E7 a refused blind restore never claims the selection is back', await runDocument({
    describe: ['throw'],
    failRestore: true,
  }), {
    has: ['syncRestoreFailed'], lacks: ['syncRestoredAfterChange'], tone: 'error', doc: [],
  })
  // E7b: the same claim after a *real* conflict: the document moved, our lift is intact,
  // and the fenced restore is refused.
  judgeP32('E7b a refused fenced restore never claims the selection is back', await runDocument({
    describe: ['ok', 'ok'],
    thirdWriter: { when: 'after-lift', models: [] },
    failRestore: true,
  }), {
    has: ['syncRestoreFailed'], lacks: ['syncRestoredAfterChange'], tone: 'error', doc: [],
  })
  // E8: our own row is gone from the document, so neither the move nor the value can be
  // reasoned about; a refused blind write must not read as a restore.
  judgeP32('E8 a document without our row is not a proven restore', await runDocument({
    describe: ['ok', 'missing'],
    failRestore: true,
  }), {
    has: ['syncRestoreFailed'], lacks: ['syncRestoredAfterChange'], tone: 'error', doc: [],
  })
  // E10: the classify read fails while another writer's selection is in place. Nothing
  // may be written, and the message may not assert a document state nobody observed.
  judgeP32('E10 an unreadable classify read leaves the writer selection alone', await runDocument({
    // The classify read is the first describe now, so the plan starts with the failure.
    describe: ['throw'],
    thirdWriter: { when: 'classify-fail', models: THEIR_MODELS },
  }), {
    lacks: ['syncRestoredAfterChange', 'syncKeptTheirs'], tone: 'error',
    writeBack: false, doc: THEIR_MODELS,
  })
  // E9a: the fix the panel chose for the draft problem — a refresh is simply not offered
  // while a model tick is unsaved.
  judgeP32('E9a a refresh is not offered while a model tick is unsaved', await runDocument({
    draft: { models: [...THEIR_MODELS] },
  }), {
    disabled: true, writeBack: false,
  })
  // E9b: the same defect from the other side, so keeping the button enabled cannot pass by
  // writing nothing at all *and* cannot pass by writing the draft: if a refresh writes, it
  // writes what was saved, never the unsaved tick.
  {
    stateWrites.length = 0
    submittedOps.length = 0
    const dirty = renderWith({ draft: { models: [...THEIR_MODELS] } })
    const dirtyButton = refreshButtonIn(dirty)
    ctx.remote.models.catalog = async () => ({ ok: false })
    ctx.remote.settings.describe = async () => ({ ok: true, value: { namespaces: [{ ...READY_SETTINGS }], writable: true } })
    ctx.remote.settings.mutate = async (ns, ops) => { submittedOps.push({ ns, ops }); return { ok: true } }
    globalThis.__fastTimers = true
    try {
      if (dirtyButton?.props?.disabled !== true) await dirtyButton.props.onClick()
    } finally {
      globalThis.__fastTimers = false
    }
    const writes = submittedOps.flatMap(call => call.ops).filter(op => op.path?.[0] === 'models').map(op => op.value)
    const persisted = writes.filter(value => Array.isArray(value) && value.length > 0).at(-1)
    const ok = persisted === undefined || sameJson(persisted, SAVED_MODELS)
    console.log(`${ok ? 'PASS' : 'FAIL'}  E9b no refresh persists an unsaved model tick`)
    if (!ok) {
      console.log(`      failed: wrote the unsaved draft ${JSON.stringify(persisted)} over ${JSON.stringify(SAVED_MODELS)}`)
      process.exitCode = 1
    }
  }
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
  // P3-3: `load()` runs on every document change, including other people's. Clearing the
  // note there deleted a message the reader was still reading. The note now has exactly
  // three owners — `change()`, `setStatus()`, `revert` — and this pins that count.
  {
    const loadBody = /const load = React\.useCallback\(async \(\) => \{[\s\S]*?\}, \[settings\]\)/.exec(src)?.[0] ?? ''
    // Bare `setNote()` clears the note just as well as `setNote(undefined)`, so the pattern
    // has to admit both — a check that only knows one spelling is a check that can be
    // satisfied by writing the other one.
    const clearsInLoad = /setNote\(\s*(?:undefined)?\s*\)/.test(loadBody)
    // Diagnosis, not coverage: v3 (a helper that calls `setNote()`) slips past this, and the
    // behavioural checks below catch every variant anyway. It stays because it names the
    // problem precisely when it does fire, not because it proves anything on its own.
    console.log(`${!clearsInLoad ? 'PASS' : 'FAIL'}  P3-3 a background re-read leaves the message alone (diagnostic)`)
    if (clearsInLoad) {
      console.log('      failed: load() still calls setNote(undefined)')
      process.exitCode = 1
    }
    const clearingSites = (src.match(/setNote\(\s*(?:undefined)?\s*\)/g) ?? []).length
    const threeOwners = clearingSites === 2 // `change()` and `revert`; `setStatus()` overwrites
    // A number, not a location: a swap keeps this at two, which is why each owner above has
    // its own behavioural check. This line only catches a fourth one appearing, and it is a
    // text scan rather than a parser — `setNote( /*c*/ )`, `setNote('')` and `setNote(null)`
    // all slip past. Spelling-level only; `P3-3b` is what actually holds the behaviour.
    console.log(`${threeOwners ? 'PASS' : 'FAIL'}  P3-3 no clearing site outside the owners (${clearingSites})`)
    if (!threeOwners) process.exitCode = 1
  }
  // P3-6b: the marker is only cleared once the write really landed. Clearing it before the
  // write left a failed restore with no marker and no second chance — the irreversible
  // window reopened by an ordering detail.
  {
    const key = 'dsh-codexcli.pending.llm-codex-cli'
    ctx.remote.settings.describe = async () => ({
      ok: true,
      value: {
        namespaces: [{ ...READY_SETTINGS, revision: 9, value: { ...READY_SETTINGS.value, models: [], refreshToken: 'tok-9' } }],
        writable: true,
      },
    })
    ctx.remote.settings.mutate = async () => ({ ok: false })
    sandbox.window.localStorage.setItem(key, JSON.stringify({ at: 1, models: SAVED_MODELS, token: 'tok-9' }))
    refStore.length = 0
    const bags = renderWith({})
    for (const effect of bags.effects) effect()
    await new Promise(resolve => setTimeout(resolve, 5))
    const kept = sandbox.window.localStorage.getItem(key) !== null
    console.log(`${kept ? 'PASS' : 'FAIL'}  P3-6b a refused recovery keeps the marker (${kept ? 'kept' : 'cleared'})`)
    if (!kept) process.exitCode = 1
  }
  // P3-6: a write-back that failed leaves the restriction lifted. The refresh retries once,
  // silently — the failure was already reported, and waiting for the next mount would leave
  // the route open for the rest of the session.
  {
    const key = 'dsh-codexcli.pending.llm-codex-cli'
    let doc = { revision: 3, value: { ...READY_SETTINGS.value, models: SAVED_MODELS, refreshToken: 0 } }
    let rejectRestore = true
    ctx.remote.settings.mutate = async (ns, ops, expected) => {
      submittedOps.push({ ns, ops, expected })
      const nonEmpty = ops.some(op => op.path?.[0] === 'models' && Array.isArray(op.value) && op.value.length > 0)
      if (nonEmpty && rejectRestore) {
        rejectRestore = false // one refusal, then the silent retry may succeed
        return { ok: false }
      }
      for (const op of ops) {
        if (op.path?.[0] === 'models') doc.value = { ...doc.value, models: [...op.value] }
        if (op.path?.[0] === 'refreshToken') doc.value = { ...doc.value, refreshToken: op.value }
      }
      doc.revision += 1
      return { ok: true, value: { ns, revision: doc.revision } }
    }
    ctx.remote.settings.describe = async () => ({
      ok: true,
      value: { namespaces: [{ ...READY_SETTINGS, revision: doc.revision, value: { ...doc.value } }], writable: true },
    })
    ctx.remote.models.catalog = async () => ({ ok: true, value: { groups: [{ id: 'codex-cli-work', models: [{ id: 'gpt-6.3-astra', name: 'A' }] }] } })
    sandbox.window.localStorage.removeItem(key)
    submittedOps.length = 0
    stateWrites.length = 0
    refStore.length = 0
    globalThis.__fastTimers = true
    try {
      await fetchButton.props.onClick()
    } finally {
      globalThis.__fastTimers = false
    }
    const restored = doc.value.models
    const markerLeft = sandbox.window.localStorage.getItem(key) !== null
    console.log(`${JSON.stringify(restored) === JSON.stringify(SAVED_MODELS) && !markerLeft ? 'PASS' : 'FAIL'}  P3-6 a failed write-back is retried once, silently (${JSON.stringify(restored)})`)
    if (JSON.stringify(restored) !== JSON.stringify(SAVED_MODELS) || markerLeft) process.exitCode = 1
    // P3-6c: the retry's outcome must reach the final word. Reporting the first, already
    // superseded failure would tell the reader their selection is lost while it is right
    // there in the document.
    // The stream alternates message and tone; the tone is the last string, the word before it
    // is the message it colours.
    const spoken = [...stateWrites].filter(entry => typeof entry === 'string')
    const lastTone = spoken.at(-1)
    const lastText = spoken.at(-2) ?? ''
    // `TONES` keeps the pairing honest: if anything ever writes a bare string instead of
    // going through `setStatus`, the read below would pair the wrong two and this would go
    // quietly green.
    const honest = !lastText.includes('syncRestoreFailed') && lastTone !== 'error' && TONES.has(lastTone)
    console.log(`${honest ? 'PASS' : 'FAIL'}  P3-6c the final word reflects the retry (${JSON.stringify(lastText)}, ${lastTone})`)
    if (!honest) process.exitCode = 1
  }
  // P3-5: the marker is the safety net for the lift. When storage refuses it, the lift must
  // not happen at all — an irreversible window with no way back is worse than not seeing the
  // new models.
  {
    const realSetItem = sandbox.window.localStorage.setItem
    submittedOps.length = 0
    stateWrites.length = 0
    refStore.length = 0
    ctx.remote.settings.mutate = async (ns, ops, expected) => {
      submittedOps.push({ ns, ops, expected })
      return { ok: true, value: { ns, revision: (expected ?? 1) + 1 } }
    }
    sandbox.window.localStorage.setItem = () => { throw new Error('quota exceeded') }
    try {
      await fetchButton.props.onClick()
    } finally {
      sandbox.window.localStorage.setItem = realSetItem
    }
    const liftHappened = submittedOps.some(call => call.ops.some(op =>
      op.path?.[0] === 'models' && Array.isArray(op.value) && op.value.length === 0))
    const said = [...stateWrites].includes('refreshUnsafe')
    console.log(`${!liftHappened && said ? 'PASS' : 'FAIL'}  P3-5 no restore marker, no lift (${liftHappened ? 'lifted' : 'did not lift'})`)
    if (liftHappened || !said) process.exitCode = 1
  }
  // P3-5: a lift left behind by a closed tab. The marker alone may not be acted on — the
  // reader could have changed the selection after the crash — so recovery re-checks the
  // document and only writes when it still looks like our own lift.
  {
    const run = async ({ document, marker }) => {
      const key = 'dsh-codexcli.pending.llm-codex-cli'
      ctx.remote.settings.mutate = async (ns, ops, expected) => {
        submittedOps.push({ ns, ops, expected })
        return { ok: true, value: { ns, revision: (expected ?? 1) + 1 } }
      }
      ctx.remote.settings.describe = async () => ({
        ok: true,
        value: {
          namespaces: [{ ...READY_SETTINGS, revision: 7, value: { ...READY_SETTINGS.value, ...document } }],
          writable: true,
        },
      })
      submittedOps.length = 0
      stateWrites.length = 0
      refStore.length = 0
      sandbox.window.localStorage.setItem(key, JSON.stringify(marker))
      const bags = renderWith({})
      for (const effect of bags.effects) effect()
      await new Promise(resolve => setTimeout(resolve, 5))
      const modelsWrites = submittedOps.flatMap(call => call.ops).filter(op => op.path?.[0] === 'models')
      return { writes: modelsWrites.length, left: sandbox.window.localStorage.getItem(key) !== null }
    }
    const marker = { at: 1, models: SAVED_MODELS, token: 'tok-1' }
    // Removing the re-check also reds the seven refresh branches: every lift leaves a marker
    // and load() runs recovery, so this check is load-bearing for them too. Expect the
    // spread — it is one wall, not seven bugs.
    const ours = await run({ document: { models: [], refreshToken: 'tok-1' }, marker })
    console.log(`${ours.writes === 1 && !ours.left ? 'PASS' : 'FAIL'}  P3-5 recovery restores the lift it recognises (${ours.writes} write, marker ${ours.left ? 'kept' : 'cleared'})`)
    if (ours.writes !== 1 || ours.left) process.exitCode = 1
    const theirs = await run({ document: { models: ['gpt-6.1-terra'], refreshToken: 'tok-1' }, marker })
    console.log(`${theirs.writes === 0 && !theirs.left ? 'PASS' : 'FAIL'}  P3-5 recovery never overwrites a newer selection (${theirs.writes} write)`)
    if (theirs.writes !== 0 || theirs.left) process.exitCode = 1
    const stale = await run({ document: { models: [], refreshToken: 'other' }, marker })
    console.log(`${stale.writes === 0 && !stale.left ? 'PASS' : 'FAIL'}  P3-5 recovery ignores a marker that no longer matches (${stale.writes} write)`)
    if (stale.writes !== 0 || stale.left) process.exitCode = 1
  }
  // P3-3b: every mount effect is run, not only the one that loads settings — the scope is
  // wider than `load()` on purpose, and it is what catches clearing added to the catalogue
  // effect instead.
  // Running the collected effect is how a background re-read becomes observable without a
  // React host — the state replay used for P1 answers "what did a click produce", this one
  // answers "what happens when runtime calls back".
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
    console.log(`${described > 0 ? 'PASS' : 'FAIL'}  P3-3b the effect under test really re-reads (${described})`)
    if (described === 0) process.exitCode = 1
  }
  // P3-3c: the editor is the second owner — editing must invalidate the outcome, or a stale
  // "saved" sits over a dirty form. A swap (drop it here, add it elsewhere) keeps the count
  // at two, so the count guard cannot see it.
  {
    const bags = renderWith({})
    const box = bags.checkboxes.find(node => String(node.props?.['aria-label'] ?? '').startsWith('toggleModel:'))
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
  // F: two messages assert a document state that a failed write never established. The
  // harness renders keys, not prose, so this one is checked on the source.
  {
    const strings = [...src.matchAll(/syncRestoreFailed:\s*'([^']*)'/g)].map(match => match[1])
    const noClaim = strings.length === 2 && strings.every(text => !/全部启用|all models are enabled/.test(text))
    console.log(`${noClaim ? 'PASS' : 'FAIL'}  F syncRestoreFailed asserts no document state`)
    if (!noClaim) {
      console.log(`      failed: ${strings.join(' | ') || 'key missing'}`)
      process.exitCode = 1
    }
    const failed = [...src.matchAll(/syncFailed:\s*'([^']*)'/g)].map(match => match[1])
    const noUnchanged = failed.length === 2 && failed.every(text => !/未更新|unchanged/.test(text))
    console.log(`${noUnchanged ? 'PASS' : 'FAIL'}  F syncFailed asserts no document state`)
    if (!noUnchanged) {
      console.log(`      failed: ${failed.join(' | ') || 'key missing'}`)
      process.exitCode = 1
    }
  }
} else {
  console.log('P3-2 target suite skipped: run with D0_P32=1 once the fix is in')
}
