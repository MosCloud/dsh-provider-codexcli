// Settings that used to need a plugin reload, exercised without one.
//
// Live CLI/process probe. This direct entry is intentionally disabled until the
// isolated source, fake-path arm and explicit authorization are implemented
// (Step 25). Direct invocation never imports the live body or touches user state.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { preflightLiveStart, PreflightError } from './lib/live-probe-contract.mjs'

const USAGE = `Usage:
  node probe/scripts/g0-settings-live-check.mjs --help
  node probe/scripts/g0-settings-live-check.mjs --fake-path   (offline host arm: recording fake CLI only)
  node probe/scripts/g0-settings-live-check.mjs --live   (temporarily disabled: isolated real lifecycle not enabled yet)`

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--fake-path') {
  const { runFakePathArm } = await import('./lib/g0-fake-path.mjs')
  const failed = await runFakePathArm()
  process.exit(failed === 0 ? 0 : 1)
}
if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
  console.log(USAGE)
  process.exit(0)
}
let preflight
try {
  preflight = preflightLiveStart(args, { allowModel: false, tools: [] })
} catch (error) {
  if (error instanceof PreflightError) {
    console.error(`preflight refused: ${error.message}`)
    process.exit(2)
  }
  throw error
}
if (preflight.help === true) { console.log(USAGE); process.exit(0) }
// Authorization/source/tools passed, but the isolated live body is enabled only in a
// later Step 25 sub-step; fail closed without creating a root or spawning any process.
console.error('preflight passed, but isolated live execution is not enabled yet (Step 25 subsequent arm); no CLI was started.')
process.exit(2)


// Not reachable until Step 25 opens the explicit live/host arms. The body stays
// wrapped so module evaluation performs no library imports, version lookup,
// PATH creation or bindings-file writes.
async function live() {
  const { ModelCatalog } = await import('../../lib/catalog.js')
  const { CodexAppServer } = await import('../../lib/appserver.js')
  const { DEFAULT_IDLE_TIMEOUT_MS } = await import('../../lib/adapter.js')
  const { apply } = await import('../../lib/index.js')
  const { codexBin, codexCliVersion } = await import('../../scripts/lib/codex-bin.mjs')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
for (const [source, built] of [['src/index.ts', 'lib/index.js'], ['src/catalog.ts', 'lib/catalog.js']]) {
  if (statSync(join(root, source)).mtimeMs > statSync(join(root, built)).mtimeMs) {
    console.log(`FAIL  ${built} is older than ${source} — run the build first`)
    process.exit(1)
  }
}

// The live `apply` path persists bindings on dispose; keep that state out of the
// reader's profile and remove it at the end.
const BINDINGS_FILE = join(tmpdir(), `codexcli-g0-bindings-${process.pid}.json`)
process.env.DSH_CODEXCLI_BINDINGS = BINDINGS_FILE
rmSync(BINDINGS_FILE, { force: true })

let failed = 0
const check = (ok, label, detail) => {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(48)} ${detail}`)
}
const BIN = codexBin()
const CLI_VERSION = codexCliVersion(BIN)
const BIN_PATH = BIN.includes('/') ? resolve(BIN) : execFileSync('which', [BIN], { encoding: 'utf8' }).trim()
// A whitespace-only config resolves the literal name `codex` through PATH.
// Point that name at the same resolved binary as every other check instead of
// accidentally exercising a different installation on the machine.
const PATH_BIN_DIR = mkdtempSync(join(tmpdir(), 'codexcli-g0-path-'))
symlinkSync(BIN_PATH, join(PATH_BIN_DIR, 'codex'))
process.env.PATH = `${PATH_BIN_DIR}:${process.env.PATH ?? ''}`

// --- A. The catalogue TTL is read on use ------------------------------------
{
  let ttlMinutes = 60
  let calls = 0
  const server = {
    async request(method) {
      if (method !== 'model/list') return {}
      calls += 1
      return { data: [{ id: 'gpt-6.3-astra', model: 'gpt-6.3-astra', displayName: 'Astra', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }], nextCursor: null }
    },
  }
  const catalog = new ModelCatalog(() => server, () => ttlMinutes * 60_000)
  await catalog.refreshIfStale()
  await catalog.refreshIfStale()
  check(calls === 1, 'a fresh snapshot is not refreshed again', `-> ${calls} model/list call(s)`)
  ttlMinutes = 0
  await catalog.refreshIfStale()
  check(calls === 2, 'a lowered TTL applies with no reload', `-> ${calls} model/list call(s)`)
  check(catalog.current().length === 1, 'the snapshot survived the refresh', `-> ${catalog.current().length} entries`)
}

// --- A4. A late answer from a replaced child does not land ------------------
{
  const slow = {
    async request(method) {
      if (method !== 'model/list') return {}
      await new Promise(resolve => { setTimeout(resolve, 80) })
      return { data: [{ id: 'old-model', model: 'old-model', displayName: 'Old', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' }], nextCursor: null }
    },
  }
  const replacement = {
    async request(method) {
      return method === 'model/list' ? { data: [{ id: 'new-model', model: 'new-model', displayName: 'New', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' }], nextCursor: null } : {}
    },
  }
  let active = slow
  const catalog = new ModelCatalog(() => active, () => 60_000)
  const late = catalog.refresh()
  active = replacement
  await late
  check(catalog.current().length === 0, 'a late answer from the old child is discarded',
    `-> ${JSON.stringify(catalog.current().map(entry => entry.info.id))}`)
  await catalog.refresh()
  check(catalog.current()[0]?.info.id === 'new-model', 'the new child fills the catalog',
    `-> ${JSON.stringify(catalog.current().map(entry => entry.info.id))}`)
}

// --- A3. A dead child is reported dead, and subscribers hear about it -------
{
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const victim = new CodexAppServer({
    bin: BIN,
    cwd: '/tmp',
    logger: quiet,
    clientVersion: CLI_VERSION,
  })
  await victim.start()
  check(victim.running === true, 'a started child reports running', `-> ${victim.running}`)
  const closures = []
  victim.onNotification((method, params) => { if (method === 'transport/closed') closures.push(params) })
  victim.child?.kill('SIGKILL')
  const until = Date.now() + 5_000
  while (victim.running && Date.now() < until) await new Promise(resolve => { setTimeout(resolve, 50) })
  check(victim.running === false, 'a killed child stops reporting running', `-> ${victim.running}`)
  check(closures.length === 1 && typeof closures[0]?.reason === 'string',
    'subscribers are told the child closed', `-> ${JSON.stringify(closures)}`)
  // The stdin guard itself: a pipe whose reader is gone raises EPIPE, and an unhandled
  // stream error would take the host down. A live child's stdin is put into that state
  // deliberately — the handler's job is to react to a stdin error, not to produce one.
  const guarded = new CodexAppServer({
    bin: BIN,
    cwd: '/tmp',
    logger: quiet,
    clientVersion: CLI_VERSION,
  })
  await guarded.start()
  const inputClosures = []
  guarded.onNotification((method, params) => {
    if (method === 'transport/closed' && params?.reason === 'the app-server stopped accepting input') {
      inputClosures.push(params)
    }
  })
  guarded.child?.stdin?.destroy(new Error('simulated EPIPE from the probe'))
  const inputBy = Date.now() + 2_000
  while (inputClosures.length === 0 && Date.now() < inputBy) {
    await new Promise(resolve => { setTimeout(resolve, 20) })
  }
  check(inputClosures.length > 0, 'a stdin error is caught, not fatal', `-> ${inputClosures.length} closure(s)`)
  await guarded.stop()

  // A request to a child that is already gone must reject, not crash the host.
  let afterDeath
  try {
    await victim.request('model/list', {})
  } catch (error) {
    afterDeath = error
  }
  check(afterDeath !== undefined, 'a request to a dead child rejects', `-> ${afterDeath?.message ?? 'resolved'}`)
  await victim.stop()
  const rule = readFileSync(join(root, 'lib/index.js'), 'utf8')
  const replacesDead = /!server\.running/.test(rule)
  check(replacesDead, 'a dead child is replaced, not reused', `-> ${replacesDead ? 'guard present' : 'guard missing'}`)
  // The notice is optional in the type so old fixtures keep compiling; production must
  // still pass it, or a cancelled turn loses its explanation without any test noticing.
  const noticeWired = /serverStopNotice:\s*\(\)\s*=>\s*stopNotice/.test(rule)
  check(noticeWired, 'production passes the stop notice', `-> ${noticeWired ? 'wired' : 'missing'}`)
}

// --- B. A changed binary replaces the child --------------------------------
const logs = []
const adapters = []
const disposers = []
const handlers = new Map()
// Start from a whitespace-only setting: activation must trim it to the default
// PATH binary, not spawn the blank string. The later save below still changes
// the live setting to a nonexistent path to prove the hot-swap behavior.
let configuredBin = '   '
let refreshToken = 0

const config = {
  codexBin: { get: () => configuredBin },
  cwd: { get: () => undefined },
  modelCacheTtlMinutes: { get: () => 60 },
  idleRecycleMinutes: { get: () => 10 },
  maxThreads: { get: () => 8 },
  models: { get: () => [] },
  threadSection: { get: () => '' },
  injectThirdPartyProfile: { get: () => false },
  refreshToken: { get: () => refreshToken },
  routes: {
    get: () => ({
      'codex-cli-chat': { displayName: 'OpenAI (Codex CLI) · Chat', tools: false, serviceTier: 'default' },
    }),
  },
}

const ctx = {
  fiber: { entry: { options: { id: 'llm-codex-cli' } } },
  inject: (_names, callback) => {
    callback({
      effect: fn => { const disposer = fn(); disposers.push(disposer); return disposer },
      settings: { configure: () => {} },
      sessions: { get: id => ({ id, header: {} }) },
      get: name => name === 'sandboxPolicy'
        ? { resolve: () => ({ mode: 'read-only', workspaceRoot: '/tmp' }) }
        : undefined,
    })
  },
  effect: (fn, label) => {
    const disposer = fn()
    disposers.push(() => { if (typeof disposer === 'function') disposer() })
    return disposer
  },
  on: (event, handler) => { handlers.set(event, handler) },
  logger: {
    debug: message => logs.push(`debug: ${String(message)}`),
    info: message => logs.push(`info: ${String(message)}`),
    warn: message => logs.push(`warn: ${String(message)}`),
    error: message => logs.push(`error: ${String(message)}`),
  },
  llm: {
    registerAdapter: (_providers, adapter) => { adapters.push(adapter); return () => {} },
    registerConfigurableProviders: () => () => {},
  },
}

// Capture the catalog `apply` builds (installed only now, so the probes above keep
// their own instances out of it) and stop the wrapper at the end.
let capturedCatalog
const originalRefresh = ModelCatalog.prototype.refresh
ModelCatalog.prototype.refresh = function patchedRefresh(...args) {
  capturedCatalog ??= this
  return originalRefresh.apply(this, args)
}
apply(ctx, config)
// The wrapper stays until the end: activation warms the child asynchronously, so the
// first `refresh` happens after `apply` returns.

// Activation warms the child on purpose, so wait for it instead of assuming timing.
const started = Date.now()
while (!logs.some(entry => entry.includes('app-server ready')) && Date.now() - started < 20_000) {
  await new Promise(resolve => { setTimeout(resolve, 100) })
}
const warm = logs.some(entry => entry.includes('app-server ready'))
check(warm, 'a blank binary falls back to PATH during activation',
  `-> ${warm ? 'ready' : logs.slice(-2).join(' | ') || 'no log'}`)
check(adapters.length === 1, 'one adapter is registered per route', `-> ${adapters.length}`)
check(DEFAULT_IDLE_TIMEOUT_MS === 1_800_000
  && adapters.every(adapter => adapter.idleBudgetMs === 1_800_000),
'registered adapter uses the 1800s idle budget',
`-> ${adapters.map(adapter => adapter.idleBudgetMs).join(',')}`)

// The instance the plugin built must answer with the setting, not a snapshot of it:
// nothing here widens a production interface, the instance is read through `refresh`.
const beforeTtl = capturedCatalog?.ttlMs?.()
config.modelCacheTtlMinutes.get = () => 7
const afterTtl = capturedCatalog?.ttlMs?.()
check(beforeTtl === 60 * 60_000 && afterTtl === 7 * 60_000,
  'the catalog TTL is read from the setting', `-> ${beforeTtl} then ${afterTtl}`)
config.modelCacheTtlMinutes.get = () => 60

// Save a different binary. Nothing is reloaded: only the settings document moves.
configuredBin = '/nonexistent/codex-for-probe'
refreshToken += 1
const onUpdate = handlers.get('settings/document-updated')
check(typeof onUpdate === 'function', 'the plugin watches its settings document', `-> ${typeof onUpdate}`)
onUpdate?.()

const noticed = logs.some(entry => entry.startsWith('warn:') && entry.includes('/nonexistent/codex-for-probe'))
check(noticed, 'a changed binary is noticed on save', `-> ${logs.filter(entry => entry.startsWith('warn:')).at(-1) ?? 'no warning'}`)

// The next request has to try the new binary: the child it would have used is gone.
let nextError
try {
  for await (const _ of adapters[0].stream({
    model: 'gpt-6.3-astra',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    sessionId: 'probe-session',
    // A bounded attempt: an implementation that reuses the old child must fail this
    // check quickly instead of waiting for a turn that will never arrive.
    signal: AbortSignal.timeout(3_000),
  })) { /* the first chunk would mean the old child was reused */ }
} catch (error) {
  nextError = error
}
// The message must name the configured value, and a mistyped path must not be
// retryable: `TRANSPORT` would spawn it five more times for nothing.
const usedNewBin = /nonexistent\/codex-for-probe/.test(String(nextError?.message ?? ''))
  && nextError?.code === 'INVALID_CONFIG'
check(usedNewBin, 'the next request uses the new binary', `-> ${nextError?.code ?? 'no error'}: ${nextError?.message ?? ''}`)

// --- A5. A binary swapped while the child is starting ----------------------
// The start is slow on purpose (a real spawn), so flipping the setting right after
// `apply` lands inside the window. The caller must end up on the new binary instead of
// a generic "failed to start" that only a later request would repair.
{
  const raced = []
  const quiet = {
    debug: message => raced.push(`debug: ${String(message)}`),
    info: () => {},
    warn: message => raced.push(`warn: ${String(message)}`),
    error: () => {},
  }
  // A deliberately slow binary makes "unloaded while starting" deterministic: without
  // it the start finishes in a couple of hundred milliseconds and the test would only
  // exercise the path where shutdown finds the child already assigned.
  const slowBin = join(tmpdir(), `probe-slow-codex-${process.pid}.sh`)
  writeFileSync(slowBin, ['#!/bin/sh', 'sleep 0.6', `exec ${JSON.stringify(BIN_PATH)} "$@"`, ''].join('\n'))
  chmodSync(slowBin, 0o755)
  let raceBin = slowBin
  const raceConfig = {
    ...config,
    codexBin: { get: () => raceBin },
    refreshToken: { get: () => 0 },
  }
  const raceCtx = {
    ...ctx,
    inject: (_names, callback) => {
      callback({ effect: fn => { fn(); return () => {} }, settings: { configure: () => {} } })
    },
    effect: (fn) => { const disposer = fn(); return () => { if (typeof disposer === 'function') disposer() } },
    on: () => {},
    logger: quiet,
    llm: { registerAdapter: () => () => {}, registerConfigurableProviders: () => () => {} },
  }
  apply(raceCtx, raceConfig)
  // Swap the binary while the activation start is still in flight.
  raceBin = '/nonexistent/codex-for-race'
  const deadline = Date.now() + 20_000
  while (!raced.some(entry => entry.includes('codex-for-race')) && Date.now() < deadline) {
    await new Promise(resolve => { setTimeout(resolve, 50) })
  }
  const restarted = raced.some(entry => entry.includes('during start'))
  const landedOnNew = raced.some(entry => entry.includes('cannot start "/nonexistent/codex-for-race"'))
  check(restarted && landedOnNew, 'a binary swapped mid-start is retried on the new one',
    `-> restarted ${restarted}, landed ${landedOnNew}`)
}

// Disposal must not leave a child behind.
ModelCatalog.prototype.refresh = originalRefresh
for (const dispose of disposers.reverse()) {
  try {
    dispose()
  } catch { /* a second stop is not a failure */ }
}
await new Promise(resolve => { setTimeout(resolve, 300) })
rmSync(BINDINGS_FILE, { force: true })
rmSync(PATH_BIN_DIR, { recursive: true, force: true })
console.log(failed === 0 ? 'ALL PASS' : `${failed} CHECK(S) FAILED`)
process.exitCode = failed === 0 ? 0 : 1
}
