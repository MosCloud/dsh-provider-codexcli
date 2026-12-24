#!/usr/bin/env node
// Step 6 production apply + simulated settings events + controlled fake CLI children.
import { chmodSync, appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { apply } = await import('../../lib/index.js')
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const tmp = mkdtempSync(join(tmpdir(), 'v024-catalog-apply-'))
const logFile = join(tmp, 'fake.log')
process.env.V024_FAKE_LOG = logFile
process.env.DSH_CODEXCLI_BINDINGS = join(tmp, 'bindings.json')
process.env.CODEX_HOME = join(tmp, 'codex-home')
const scriptBody = (variant, extra = '') => `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs'
import readline from 'node:readline'
const log = phase => { if (process.env.V024_FAKE_LOG) appendFileSync(process.env.V024_FAKE_LOG, JSON.stringify({ variant: ${JSON.stringify(variant)}, phase, argv: process.argv.slice(2) }) + '\\n') }
const variant = ${JSON.stringify(variant)}
${extra}
process.on('exit', () => log('exit'))
log('invoke')
if (process.argv.includes('--version')) { ${variant === 'c' ? 'setTimeout(() => { console.log("codex-cli 0.180.0"); process.exit(0) }, 300); await new Promise(() => {})' : 'console.log("codex-cli 0.180.0"); process.exit(0)'} }
log('app-server')
let n = 0
let initialized = false
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.id === undefined || typeof m.method !== 'string') return
  const { id, method } = m
  if (method === 'initialize') { if (variant === 'i') { log('initialize-hang'); setInterval(() => {}, 1000); process.stdin.on('close', () => setTimeout(() => process.exit(0), 20)); return } initialized = true; send({ id, result: { userAgent: 'codex-cli/0.180.0' } }); if (variant === 'h') { process.stdout.end(); setInterval(() => {}, 1000); process.stdin.on('close', () => setTimeout(() => process.exit(0), 20)) } return }
  if (method === 'thread/start') { send({ id, result: { thread: { id: 'prod-thread-' + Math.random() } } }); return }
  if (method === 'turn/start') {
    if (variant === 'j') { setTimeout(() => { process.stdout.end(); setInterval(() => {}, 1000); process.stdin.on('close', () => setTimeout(() => process.exit(0), 20)) }, 10300); return }
    send({ id, result: { turn: { id: 'prod-turn', status: 'inProgress', items: [] } } }); return
  }
  if (method === 'model/list') {
    n += 1
    const model = variant + '-model'
    send({ id, result: { data: [{ id: model, model, displayName: 'Model ' + variant, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }], nextCursor: null } })
    if (variant === 'e') setTimeout(() => process.exit(0), 10)
    return
  }
  send({ id, error: { code: -32601, message: 'unsupported ' + method } })
})
`
const writeCli = (name, variant, extra = '') => {
  const file = join(tmp, name)
  writeFileSync(file, scriptBody(variant, extra), { mode: 0o755 }); chmodSync(file, 0o755); return file
}
const binA = writeCli('cli-a.mjs', 'a'); const binB = writeCli('cli-b.mjs', 'b'); const binC = writeCli('cli-c.mjs', 'c')
const binD = writeCli('cli-d.mjs', 'd'); const binE = writeCli('cli-e.mjs', 'e'); const binH = writeCli('cli-h.mjs', 'h'); const binI = writeCli('cli-i.mjs', 'i'); const binJ = writeCli('cli-j.mjs', 'j')
const snapLog = () => existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
const clearLog = () => { try { rmSync(logFile, { force: true }) } catch {} }
const waitFor = async (predicate, timeoutMs, intervalMs = 10) => { const deadline = Date.now() + timeoutMs; while (Date.now() < deadline) { if (predicate()) return true; await sleep(intervalMs) } return predicate() }

let codexBin = binA; let refreshToken = 0; let disposed = false
const routesObj = { 'codex-cli-work': { displayName: 'Work', mode: 'chat', tools: false, serviceTier: 'default' } }
const config = {
  routes: { get: () => routesObj },
  codexBin: { get: () => codexBin }, refreshToken: { get: () => refreshToken },
  cwd: { get: () => tmp }, modelCacheTtlMinutes: { get: () => 60 }, idleRecycleMinutes: { get: () => 60 }, maxThreads: { get: () => 8 },
  models: { get: () => [] }, threadSection: { get: () => '' }, injectThirdPartyProfile: { get: () => false },
}
// Rebind getters to mutable closure values.
for (const key of ['codexBin', 'refreshToken']) config[key] = { get: () => key === 'codexBin' ? codexBin : refreshToken }
const handlers = new Map(); const disposers = []; const adapters = []; const warnings = []
const ctx = {
  fiber: { entry: { options: { id: 'llm-codex-cli', config: { routes: config.routes.get() } } } },
  logger: { warn: message => warnings.push(String(message)), debug: () => {} },
  on(name, fn) { if (!handlers.has(name)) handlers.set(name, new Set()); handlers.get(name).add(fn); return () => handlers.get(name)?.delete(fn) },
  effect(fn) { const off = fn(); if (typeof off === 'function') disposers.push(off); return () => {} },
  inject(names, cb) {
    if (names.includes('settings')) cb({ effect: fn => { const off = fn(); if (typeof off === 'function') disposers.push(off) }, settings: { configure: () => {} } })
    return () => {}
  },
  llm: {
    registerAdapter(providers, adapter) { adapters.push({ providers, adapter }); return () => {} },
    registerConfigurableProviders() { return () => {} },
  },
}
const emitSettings = () => { for (const fn of [...(handlers.get('settings/document-updated') ?? [])]) fn() }
const adapter = () => adapters[0]?.adapter
const list = async () => await adapter().listModels('codex-cli-work')
try {
  apply(ctx, config)
  await sleep(10)
  check(adapters.length === 1 && typeof adapter === 'function', 'production apply registers Work adapter')
  clearLog()
  const first = await list()
  check(first.map(m => m.id).join(',') === 'a-model', 'initial production adapter listModels reads fake CLI A through real source', JSON.stringify(first))
  // Same source token change must not spawn/restart child or invalidate to new source.
  clearLog(); refreshToken = 1; emitSettings()
  const same = await list()
  const logToken = snapLog()
  check(same.map(m => m.id).join(',') === 'a-model' && logToken.length === 0,
    'same-path token event reuses child and does not restart or change source', JSON.stringify({ same, logToken }))
  // Normal source switch B via settings event (no launcher reload).
  clearLog(); codexBin = binB; emitSettings()
  const second = await list()
  check(second.map(m => m.id).join(',') === 'b-model' && snapLog().some(e => e.variant === 'b' && e.phase === 'app-server'),
    'ordinary settings source change A→B starts B and serves B models', JSON.stringify({ second, log: snapLog() }))
  // Bad path must not return old B proof.
  clearLog(); codexBin = join(tmp, 'does-not-exist.mjs'); emitSettings()
  let badErr
  try { await list() } catch (error) { badErr = error }
  check(badErr !== undefined && badErr?.code === 'SERVER', 'bad path source rejects listModels instead of serving old B proof', JSON.stringify({ code: badErr?.code, msg: badErr?.message }))
  // A→B→A with fresh source epoch: A restarts and serves A, not stale old A from initial epoch.
  clearLog(); codexBin = binA; emitSettings()
  const third = await list()
  check(third.map(m => m.id).join(',') === 'a-model' && snapLog().some(e => e.variant === 'a' && e.phase === 'app-server'), 'A→B→A starts A again under a new source epoch', JSON.stringify({ third, log: snapLog() }))
  // Same settings event changes both bin path and refresh token.
  clearLog(); codexBin = binD; refreshToken += 1; emitSettings()
  const bothChanged = await list()
  check(bothChanged.map(m => m.id).join(',') === 'd-model' && snapLog().some(e => e.variant === 'd' && e.phase === 'app-server'),
    'same settings event changing bin path and token starts new path child B-like and serves D', JSON.stringify({ ids: bothChanged.map(m => m.id), log: snapLog() }))
  // Startup-in-progress source cut: slow C version read then switch to D; C must never serve.
  clearLog(); codexBin = binC; emitSettings()
  const pendingCut = list()
  await sleep(30)
  codexBin = binD; emitSettings()
  const cutResult = await pendingCut
  const cutLog = snapLog()
  check(cutResult.map(m => m.id).join(',') === 'd-model' && cutLog.some(e => e.variant === 'c' && e.phase === 'invoke' && e.argv.includes('--version'))
    && !cutLog.some(e => e.variant === 'c' && e.phase === 'app-server')
    && cutLog.filter(e => e.variant === 'd' && e.phase === 'app-server').length === 1,
    'source switch during slow startup discards old starting task and serves new D', JSON.stringify({ ids: cutResult.map(m => m.id), log: cutLog }))
  // Same-path restart after child exit: E exits after model/list; next listModels restarts same path under new epoch.
  clearLog(); codexBin = binE; emitSettings()
  const e1 = await list(); await sleep(30)
  const e2 = await list()
  const eLog = snapLog().filter(x => x.variant === 'e' && x.phase === 'app-server')
  check(e1.map(m => m.id).join(',') === 'e-model' && e2.map(m => m.id).join(',') === 'e-model' && eLog.length >= 2,
    'same-path child exit triggers a fresh source epoch/restart and serves again', JSON.stringify({ eLog }))
  // Half-closed stdout old instance must be retired/reclaimed, new instance serves, and late old exit does not pollute new catalogue.
  clearLog(); codexBin = binH; emitSettings()
  try { await list() } catch {}
  await sleep(180)
  codexBin = binA; emitSettings()
  const freshA = await list()
  await sleep(700)
  const afterOldExit = await list()
  const hLife = snapLog().filter(e => e.variant === 'h')
  check(freshA.map(m => m.id).join(',') === 'a-model' && afterOldExit.map(m => m.id).join(',') === 'a-model' && hLife.some(e => e.phase === 'exit' && Array.isArray(e.argv) && e.argv.includes('app-server')),
    'half-closed old stdout: new A serves and remains after old H exits late', JSON.stringify({ freshA, afterOldExit, hLife }))
  // Hot path observes a new bin while I handshake hangs, then a late settings event + unload must not lose I.
  clearLog(); codexBin = binI
  const hungStart = list().then(v => ({ v }), e => ({ e }))
  const iEnteredHandshake = await waitFor(() => snapLog().some(e => e.variant === 'i' && e.phase === 'initialize-hang' && e.argv?.includes('app-server')), 1500)
  check(iEnteredHandshake, 'fixture precondition: hung I reached initialize handshake before hot-path swap')
  if (!iEnteredHandshake) throw new Error('fixture precondition failed: hung I did not enter initialize handshake within 1500ms')
  codexBin = binA
  const hotSwap = await Promise.race([list().then(v => ({ v }), e => ({ e })), new Promise(r => setTimeout(() => r('timeout'), 1500))])
  await sleep(120)
  emitSettings()
  const iExited = await waitFor(() => snapLog().some(e => e.variant === 'i' && e.phase === 'exit' && e.argv?.includes('app-server')), 1500)
  const iLife = snapLog().filter(e => e.variant === 'i')
  check(hotSwap?.v?.[0]?.id === 'a-model' && iEnteredHandshake && iExited,
    'late settings event after hot-path bin swap reclaims hung I before 60s handshake deadline', JSON.stringify({ hotSwap, iEnteredHandshake, iExited, iLife }))
  await Promise.race([hungStart, new Promise(r => setTimeout(r, 300))])
  // Production apply + real adapter timeout isolates old, EOF reclaims old, fresh instance serves catalogue.
  clearLog(); codexBin = binJ; emitSettings()
  const timed = async () => { let error; try { for await (const _ of adapter().stream({ model: 'a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) {} } catch (e) { error = { code: e?.code, message: e?.message } } return error }
  const timedResult = await Promise.race([timed(), new Promise(r => setTimeout(() => r('waiting'), 12000))])
  await sleep(900); const freshJ = await list(); await sleep(100)
  const jLife = snapLog().filter(e => e.variant === 'j')
  check(timedResult?.code === 'TIMEOUT' && freshJ.map(m => m.id).join(',') === 'j-model' && jLife.filter(e => e.phase === 'app-server').length >= 2 && jLife.some(e => e.phase === 'exit' && e.argv?.includes('app-server')),
    'production apply: A ACK timeout isolates old instance; old EOF is still reclaimed; fresh J instance serves catalogue', JSON.stringify({ timedResult, freshJ, jLife: jLife.map(e => ({ phase: e.phase})) }))
  // Unload stops service and refuses old proof.
  for (const off of disposers.splice(0)) { try { await off() } catch {} }
  disposed = true
  let unloadErr
  try { await list() } catch (error) { unloadErr = error }
  check(unloadErr !== undefined, 'after plugin unload adapter refuses to serve old catalogue', JSON.stringify({ code: unloadErr?.code }))
} finally { rmSync(tmp, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
