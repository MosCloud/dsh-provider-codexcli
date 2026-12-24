/** Offline host arm for g0: production apply + recording fake app-server CLI processes. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The dispatch predicate used by the strict zero-start negative assertions. */
export function rpcDispatchViolations(entries) {
  return entries.filter(entry => entry.phase === 'method' && (entry.method === 'thread/start' || entry.method === 'turn/start'))
}
/** The asserted rejecting predicate: zero violations is green, any violation is red. */
export function rpcDispatchAssertion(entries) {
  return rpcDispatchViolations(entries).length === 0
}

export async function runFakePathArm() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
  const { apply } = await import(join(root, 'lib/index.js'))
  const tmp = mkdtempSync(join(tmpdir(), 'g0-fake-path-'))
  const logFile = join(tmp, 'fake.log'); process.env.V024_G0_LOG = logFile
  process.env.DSH_CODEXCLI_BINDINGS = join(tmp, 'bindings.json'); process.env.CODEX_HOME = join(tmp, 'codex-home')
  const script = (variant, slowVersion = false) => `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'; import readline from 'node:readline'
const log = (phase, extra = {}) => { if (process.env.V024_G0_LOG) appendFileSync(process.env.V024_G0_LOG, JSON.stringify({ variant: ${JSON.stringify(variant)}, phase, argv: process.argv.slice(2), ...extra }) + '\\n') }
const variant = ${JSON.stringify(variant)}
process.on('exit', () => log('exit')); log('invoke')
if (process.argv.includes('--version')) { ${slowVersion ? 'setTimeout(() => { console.log("codex-cli 0.180.0"); process.exit(0) }, 300); await new Promise(() => {})' : 'console.log("codex-cli 0.180.0"); process.exit(0)'} }
log('app-server'); const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', line => { let m; try { m = JSON.parse(line) } catch { return } if (m.id === undefined || typeof m.method !== 'string') return
  log('method', { method: m.method })
  if (m.method === 'initialize') { send({ id: m.id, result: { userAgent: 'codex-cli/0.180.0' } }); return }
  if (m.method === 'model/list') { const model = variant.toLowerCase() + '-model'; send({ id: m.id, result: { data: [{ id: model, model, displayName: 'Model ' + variant, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }], nextCursor: null } }); return }
  if (m.method === 'thread/start') { send({ id: m.id, result: { thread: { id: 'g0-thread' } } }); return }
  if (m.method === 'turn/start') { send({ id: m.id, result: { turn: { id: 'g0-turn', status: 'inProgress', items: [] } } }); return }
  send({ id: m.id, error: { code: -32601, message: 'unsupported ' + m.method } }) })
`
  const writeCli = (name, variant, slowVersion = false) => { const file = join(tmp, name); writeFileSync(file, script(variant, slowVersion), { mode: 0o755 }); chmodSync(file, 0o755); return file }
  const binA = writeCli('cli-a.mjs', 'A'); const binB = writeCli('cli-b.mjs', 'B'); const binC = writeCli('cli-c.mjs', 'C', true); const binD = writeCli('cli-d.mjs', 'D')
  const pathBin = join(tmp, 'path-bin'); mkdirSync(pathBin)
  symlinkSync(binA, join(pathBin, 'codex')); symlinkSync(process.execPath, join(pathBin, 'node'))
  const oldPath = process.env.PATH; process.env.PATH = pathBin // isolated PATH: fake codex + node only, never a user CLI.
  const log = () => existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  let cursor = 0; const since = () => log().slice(cursor); const mark = () => { cursor = log().length }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }

  let codexBin = '   '; let token = 0; let forcedReuse = false
  const routes = { 'codex-cli': { displayName: 'OpenAI (Codex CLI)', mode: 'chat', tools: false, serviceTier: 'default' } }
  const config = { routeDefaultsVersion: { get: () => 4 }, routes: { get: () => routes }, codexBin: { get: () => forcedReuse ? binB : codexBin }, refreshToken: { get: () => token }, cwd: { get: () => tmp }, modelCacheTtlMinutes: { get: () => 60 }, idleRecycleMinutes: { get: () => 60 }, maxThreads: { get: () => 8 }, models: { get: () => [] }, threadSection: { get: () => '' }, injectThirdPartyProfile: { get: () => false } }
  const handlers = new Map(); const disposers = []; const adapters = []
  // A live DSH session keeps its identity across reads, including the pre-dispatch recheck.
  const sessions = new Map(['g0-bad-reuse', 'g0-invalid'].map(id => [id, { id, header: { origin: 'ordinary' }, cwd: tmp }]))
  const ctx = { fiber: { entry: { options: { id: 'llm-codex-cli', config: { routes, routeDefaultsVersion: 4 } } } }, logger: { warn() {}, debug() {} }, on(name, fn) { if (!handlers.has(name)) handlers.set(name, new Set()); handlers.get(name).add(fn); return () => handlers.get(name)?.delete(fn) }, effect(fn) { const off = fn(); if (typeof off === 'function') disposers.push(off); return () => {} }, inject(names, cb) {
    if (names.includes('settings')) cb({ effect: fn => { const off = fn(); if (typeof off === 'function') disposers.push(off) }, settings: { configure() {} } })
    if (names.includes('sessions') && names.includes('sandboxPolicy')) cb({ effect: fn => { const off = fn(); if (typeof off === 'function') disposers.push(off) }, sessions, get(name) { if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'read-only', workspaceRoot: tmp }) }; if (name === 'agents') return { turnBoundaryOf: () => ({ lastTurn: 1 }) }; return undefined } })
    return () => {}
  }, llm: { registerAdapter(providers, adapter) { adapters.push({ providers, adapter }); return () => {} }, registerConfigurableProviders() { return () => {} } } }
  const emit = () => { for (const fn of [...(handlers.get('settings/document-updated') ?? [])]) fn() }
  const list = async () => await adapters[0].adapter.listModels('codex-cli')
  try {
    apply(ctx, config); await sleep(10)
    check(adapters.length === 1 && adapters[0].providers.join(',') === 'codex-cli', 'the v4 fixture registered the unified provider')
    mark(); const fallback = await list(); const fallbackDelta = since()
    check(fallback.map(m => m.id).join(',') === 'a-model' && fallbackDelta.some(e => e.variant === 'A' && e.phase === 'app-server'), 'whitespace codexBin falls back to PATH codex and starts absolute fake A under isolated PATH', JSON.stringify({ fallback: fallback.map(m => m.id) }))

    mark(); codexBin = binB; emit(); const switched = await list(); const bDelta = since()
    check(switched.map(m => m.id).join(',') === 'b-model' && bDelta.some(e => e.variant === 'B' && e.phase === 'app-server'), 'valid A→B path settings switch starts fake B and serves b-model', JSON.stringify({ switched: switched.map(m => m.id) }))

    // Negative control runs BEFORE the real invalid-path event while original B is still alive.
    // Force the production config getter to keep returning original B despite the invalid path;
    // the original adapter must reuse original B and dispatch thread/start+turn/start with no respawn.
    const badStart = log().length; forcedReuse = true; codexBin = join(tmp, 'does-not-exist.mjs'); mark(); emit()
    const badBegin = Date.now(); let badError
    try {
      for await (const _ of adapters[0].adapter.stream({ model: 'b-model', sessionId: 'g0-bad-reuse', signal: AbortSignal.timeout(900), messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) {}
    } catch (error) { badError = error }
    const badElapsedMs = Date.now() - badBegin; forcedReuse = false
    const badDelta = since(); const badEnd = badStart + badDelta.length; const badViolations = rpcDispatchViolations(badDelta)
    check(badError?.code === 'ABORTED' && badElapsedMs < 3000 && !badDelta.some(e => e.phase === 'invoke' || e.phase === 'app-server')
      && badViolations.map(v => v.method).join(',') === 'thread/start,turn/start' && rpcDispatchAssertion(badDelta) === false,
      'negative control: forced getter keeps original live B; original production adapter reuses it with no respawn, dispatches thread/start+turn/start, bounded cancel returns ABORTED and dispatch assertion turns red', JSON.stringify({ badError: badError?.code ?? badError?.name, badElapsedMs, badViolations: badViolations.map(v => v.method), delta: badDelta.map(e => [e.variant, e.phase, e.method]) }))

    // Normal invalid path event AFTER forcedReuse is closed: retire original B, reject INVALID_CONFIG with bounded cancel and zero new dispatch.
    mark(); emit(); const invalidBegin = Date.now(); let invalidCode; let invalidMessage
    try {
      for await (const _ of adapters[0].adapter.stream({ model: 'b-model', sessionId: 'g0-invalid', signal: AbortSignal.timeout(1500), messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) {}
    } catch (error) { invalidCode = error?.code; invalidMessage = error?.message }
    const invalidElapsedMs = Date.now() - invalidBegin; const invalidDelta = since()
    check(invalidCode === 'INVALID_CONFIG' && invalidElapsedMs < 3000 && rpcDispatchAssertion(invalidDelta) && !invalidDelta.some(e => e.phase === 'invoke' || e.phase === 'app-server' || e.phase === 'method'),
      'invalid codexBin rejects INVALID_CONFIG with bounded cancel; delta has zero new fake invoke/app-server/method (old B exit allowed)', JSON.stringify({ invalidCode, invalidElapsedMs, invalidMessage, delta: invalidDelta }))

    mark(); codexBin = binC; emit(); const pendingCut = list(); await sleep(30); codexBin = binD; emit(); const cut = await pendingCut; const cutDelta = since()
    check(cut.map(m => m.id).join(',') === 'd-model' && cutDelta.some(e => e.variant === 'C' && e.phase === 'invoke' && e.argv.includes('--version')) && !cutDelta.some(e => e.variant === 'C' && e.phase === 'app-server') && cutDelta.filter(e => e.variant === 'D' && e.phase === 'app-server').length === 1,
      'source switch during slow C version startup discards C (never serves) and starts only D', JSON.stringify({ cut: cut.map(m => m.id) }))
    mark(); await sleep(350); const lateDelta = since(); const lateC = lateDelta.filter(e => e.variant === 'C')
    check(lateC.every(e => e.argv?.includes('--version') || e.phase === 'exit' || e.phase === 'invoke') && !lateDelta.some(e => e.phase === 'app-server'),
      'late old C --version completion never spawns/serves a stale app-server', JSON.stringify(lateC))
    // Strict final check over the whole cumulative normal session, excluding only the indexed bad-control slice.
    const allNormal = [...log().slice(0, badStart), ...log().slice(badEnd)]
    check(rpcDispatchAssertion(allNormal), 'normal path-switch arm performed zero thread/start and turn/start across its full cumulative log (bad control excluded by index)', JSON.stringify({ violations: rpcDispatchViolations(allNormal), normal: allNormal.length, bad: badDelta.length }))
  } finally {
    for (const off of disposers.splice(0)) { try { await off() } catch {} }
    process.env.PATH = oldPath; rmSync(tmp, { recursive: true, force: true })
  }
  return failed
}
