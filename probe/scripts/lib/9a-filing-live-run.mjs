/** Isolated 9a filing live implementation (invoked only by guarded fake/internal tests now; entry remains BLOCKED until U3c). */
import { execFileSync } from 'node:child_process'
import path from 'node:path'

export async function runFilingLive(preflight) {
  const { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, statSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { once } = await import('node:events')
  const { CodexAppServer } = await import('../../../lib/appserver.js')
  const { CodexChatAdapter } = await import('../../../lib/adapter.js')
  const { BindingStore } = await import('../../../lib/binding-store.js')
  const { PlacementManager } = await import('../../../lib/placement-manager.js')
  const { SessionCoordinator } = await import('../../../lib/session-coordinator.js')
  const { codexCliVersion } = await import('../../../scripts/lib/codex-bin.mjs')
  const { selectApprovedModel, TurnBudget, guardTurnRequests } = await import('./live-model-selection.mjs')
const ROOT = mkdtempSync(path.join(tmpdir(), 'v024-9a-filing-'))
const HOME = path.join(ROOT, 'codex-home')
const BINDINGS = path.join(ROOT, 'bindings.json')
const CWD = path.join(ROOT, 'work')
const MODEL = preflight.model
const EFFORT = preflight.effort
const budget = new TurnBudget(Math.min(preflight.budgetTurns, 3))
const originalEnv = { ...process.env }
// This runner executes in its own per-batch child process; keep only a minimal whitelist so no
// user/provider credentials or unrelated configuration leak into CLI children.
const allowEnv = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z_]+|TMPDIR|TEMP|TMP|V024_[A-Z0-9_]+)$/
for (const key of Object.keys(process.env)) if (!allowEnv.test(key)) delete process.env[key]
let activeServer
let stopPromise
let cleaned = false
let cleanupBlocked = false
function stopActiveServer() {
  if (stopPromise !== undefined) return stopPromise
  const server = activeServer
  if (server === undefined) return Promise.resolve()
  stopPromise = (async () => {
    try { await server.stop() } catch {}
    if (server.processTerminated !== true) await Promise.race([server.waitForTermination(), new Promise(resolve => setTimeout(resolve, 1000))])
    if (server.processTerminated !== true) { cleanupBlocked = true; throw new Error('isolated 9a child did not terminate before database reuse/cleanup') }
    activeServer = undefined; stopPromise = undefined
  })()
  return stopPromise
}
const cleanupRoot = () => {
  if (cleaned) return; cleaned = true
  // Never delete the isolation root while termination is unconfirmed; retain it for diagnosis/cleanup.
  if (!cleanupBlocked) { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} }
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  process.removeListener('exit', cleanupRoot); process.removeListener('SIGINT', onSigInt); process.removeListener('SIGTERM', onSigTerm); process.removeListener('uncaughtException', onUncaught)
}
const onSignalExit = code => { void (async () => { let exitCode = code; try { await stopActiveServer() } catch (error) { console.error(error); exitCode = 1 } finally { cleanupRoot(); process.exit(exitCode) } })() }
const onSigInt = () => onSignalExit(130)
const onSigTerm = () => onSignalExit(143)
const onUncaught = error => { console.error(error); void (async () => { try { await stopActiveServer() } catch (stopError) { console.error(stopError) } finally { cleanupRoot(); process.exit(1) } })() }
process.once('exit', cleanupRoot); process.once('SIGINT', onSigInt); process.once('SIGTERM', onSigTerm); process.once('uncaughtException', onUncaught)
let bindingStore
try {
mkdirSync(HOME, { recursive: true }); mkdirSync(CWD, { recursive: true }); mkdirSync(path.join(ROOT, 'home'), { recursive: true })
const sourceAuth = preflight.authMaterial ?? path.join(preflight.sourceHome, 'auth.json')
let sourceStat; try { sourceStat = lstatSync(sourceAuth) } catch { throw new Error('approved source login material is missing; no CLI started') }
if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) throw new Error('approved source auth.json must be a regular file; no CLI started')
if (sourceStat.size === 0) throw new Error('approved source auth.json is empty; no CLI started')
copyFileSync(sourceAuth, path.join(HOME, 'auth.json')); const { chmodSync } = await import('node:fs'); chmodSync(path.join(HOME, 'auth.json'), 0o600)
process.env.DSH_CODEXCLI_BINDINGS = BINDINGS
process.env.CODEX_HOME = HOME
process.env.HOME = path.join(ROOT, 'home')
const CLI_VERSION = codexCliVersion(preflight.codexBin)

class FilingAssertionError extends Error {}
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) throw new FilingAssertionError(`${label}${detail === '' ? '' : `  ${detail}`}`)
}

/** Read the thread rows the Codex app would render, straight from the state DB. */
function threadRows() {
  const db = path.join(HOME, 'state_5.sqlite')
  const sql = 'select id, archived, coalesce(thread_section_id, "-"), coalesce(cwd, "-") from threads;'
  try {
    const out = execFileSync(preflight.tools.sqlite3, [db, sql], { encoding: 'utf8' }).trim()
    if (out === '') return []
    return out.split('\n').map(line => {
      const [id, archived, section, cwd] = line.split('|')
      return { id, archived: archived === '1', section, cwd }
    })
  } catch (error) {
    throw new Error(`sqlite3 thread query failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Independent section identity rows: id and name straight from the CLI DB. */
function sectionRows() {
  const db = path.join(HOME, 'state_5.sqlite')
  try {
    const out = execFileSync(preflight.tools.sqlite3, [db, 'select id, name from thread_sections;'], { encoding: 'utf8' })
      .trim()
    if (out === '') return []
    return out.split('\n').map(line => {
      const [id, name] = line.split('|')
      return { id, name }
    })
  } catch (error) {
    throw new Error(`sqlite3 section query failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
function sectionNames() {
  return sectionRows().map(row => row.name)
}

bindingStore = new BindingStore({ filePath: BINDINGS })
const loaded = await bindingStore.load()
if (!loaded.storeReadable) throw new Error('isolated binding store is unreadable')
const sessionCoordinator = new SessionCoordinator(bindingStore)
let activeSection = ''
const placementManager = new PlacementManager({
  store: bindingStore,
  coordinator: sessionCoordinator,
  logger: { warn: message => console.log('[warn]', message), debug: () => {} },
  scopeName: () => activeSection,
})

/** An adapter whose child runs in the isolated home, already started. */
async function adapterFor() {
  const server = new CodexAppServer({
    bin: preflight.codexBin,
    cwd: CWD,
    clientVersion: CLI_VERSION,
    args: [
      '--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps',
      '--disable', 'memories', '--disable', 'browser_use', '--disable', 'computer_use',
      '-c', 'notify=[]', '-c', 'project_doc_max_bytes=0',
    ],
    name: 'filing',
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  })
  activeServer = server
  const runtime = {
    cwd: () => CWD,
    idleRecycleMs: () => 600_000,
    maxThreads: () => 8,
    enabledModels: () => [],
    sessionSurface: () => ({ mode: 'read-only', cwd: CWD }),
    threadSection: () => activeSection,
    sessionCoordinator,
    placementManager,
    bindingsReady: async () => {},
    ensureServer: async () => server,
    serverStopNotice: () => undefined,
  }
  try {
    await server.start()
    const selected = await selectApprovedModel((cursor, { remainingMs }) => server.request('model/list', cursor === undefined ? {} : { cursor }, undefined, remainingMs), { model: MODEL, effort: EFFORT })
    if (selected.model !== MODEL || selected.effort !== EFFORT) throw new Error('selection mismatch after preflight')
    guardTurnRequests(server, budget)
    const adapter = new CodexChatAdapter(
      { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
      () => server,
      {},
      runtime,
      30_000,
      { warn: message => console.log('[warn]', message) },
    )
    adapter.importBindings(bindingStore.getBindings())
    return { adapter, server }
  } catch (error) { try { await stopActiveServer() } catch {}; throw error }
}

/** Consume one complete successful turn; presentation commits only after finish is drained. */
async function runTurn({ section, sessionId }) {
  activeSection = section
  const { adapter, server } = await adapterFor()
  let finish
  try {
    for await (const chunk of adapter.stream({
      model: MODEL,
      reasoningEffort: EFFORT,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'reply with exactly: PONG' }] }],
      sessionId,
    })) {
      if (chunk.type === 'finish') finish = chunk.reason
    }
    if (finish?.kind !== 'stop') throw new Error(`turn did not stop successfully: ${JSON.stringify(finish)}`)
    return {
      binding: bindingStore.getBindings()[sessionId],
      placement: bindingStore.getPlacement(sessionId),
    }
  } finally {
    await stopActiveServer()
  }
}

// 1. A named section: after a complete successful turn the candidate is promoted to
//    S; compare the exact managed thread id and S id with the actual state DB row.
const first = await runTurn({ section: 'DSH', sessionId: 'filing-1' })
const filed = threadRows()
check(filed.length === 1, 'one thread reached the state DB', `-> ${filed.length}`)
const sectionTable = sectionRows()
const sIds = sectionTable.filter(row => row.name === 'DSH').map(row => row.id)
const hIds = sectionTable.filter(row => row.name === 'DSH · 历史').map(row => row.id)
const trueSId = sIds.length === 1 ? sIds[0] : undefined
const trueHId = hIds.length === 1 ? hIds[0] : undefined
check(sIds.length === 1 && trueHId !== undefined && trueSId !== trueHId,
  'DB independently has exactly one DSH section id and a distinct history section id',
  JSON.stringify({ sectionTable }))
check(first.binding !== undefined && first.placement?.status === 'active'
  && first.placement.pendingPromotion === null
  && first.placement.confirmedCurrent?.threadId === first.binding?.threadId
  && first.placement.scope.sectionName === 'DSH'
  && first.placement.scope.sectionId === trueSId
  && first.placement.scope.historySectionId === trueHId,
'successful commit confirms managed target against DB-derived S/H identities',
JSON.stringify({ placement: first.placement, trueSId, trueHId }))
check(filed[0]?.id === first.binding?.threadId
  && filed[0]?.section === trueSId && filed[0]?.section !== trueHId,
'the first binding id has its own DB row in the independently identified S section',
JSON.stringify({ row: filed[0], bindingId: first.binding?.threadId, trueSId, trueHId }))
check(filed[0]?.archived === false, 'an unarchived route leaves the flag alone')

// 2. A second thread must reuse the same group, not mint another one.
const second = await runTurn({ section: 'DSH', sessionId: 'filing-2' })
const after = threadRows()
check(after.length === 2, 'a second thread reached the state DB', `-> ${after.length}`)
check(sectionNames().filter(name => name === 'DSH').length === 1, 'the group is reused, not duplicated', `-> ${sectionNames().join(', ')}`)
const row1 = after.find(row => row.id === first.binding?.threadId)
const row2 = after.find(row => row.id === second.binding?.threadId)
const secondSectionIds = sectionRows().filter(row => row.name === 'DSH').map(row => row.id)
check(first.binding?.threadId !== second.binding?.threadId
  && row1?.id === first.binding?.threadId && row2?.id === second.binding?.threadId
  && row1?.section === trueSId && row2?.section === trueSId
  && row1?.archived === false && row2?.archived === false
  && secondSectionIds.length === 1 && secondSectionIds[0] === trueSId
  && second.placement?.status === 'active' && second.placement.pendingPromotion === null
  && second.placement.confirmedCurrent?.threadId === second.binding?.threadId
  && second.placement.scope.sectionId === trueSId,
'two distinct binding ids each map to their own exact unarchived DB rows in the single DB-identified S',
JSON.stringify({ firstId: first.binding?.threadId, secondId: second.binding?.threadId, row1, row2, trueSId, secondSectionIds }))

// 3. Filing off means no section at all — the old behaviour, still reachable.
const third = await runTurn({ section: '', sessionId: 'filing-3' })
const unfiled = threadRows().filter(row => row.section === '-')
check(unfiled[0]?.archived === false && unfiled.length === 1 && unfiled[0]?.id === third.binding?.threadId
  && third.placement === undefined && third.binding !== undefined
  && third.binding.threadId !== first.binding?.threadId
  && third.binding.threadId !== second.binding?.threadId,
'the third binding id has its own unfiled DB row; empty section is binding-only with no placement',
JSON.stringify({ unfiled, thirdBinding: third.binding?.threadId, placement: third.placement }))

const flushed = await bindingStore.flush()
if (flushed?.ok === false) throw new FilingAssertionError(`binding store flush failed: ${JSON.stringify(flushed)}`)
bindingStore.close()
console.log('\nALL PASS')
return true
} finally {
  let stopError
  try { await stopActiveServer() } catch (error) { stopError = error }
  try { bindingStore?.close() } catch {}
  cleanupRoot()
  if (stopError !== undefined) throw stopError
}
}
