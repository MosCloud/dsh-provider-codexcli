#!/usr/bin/env node
// Does a successfully completed managed turn actually land in the configured S?
//
// The answer is read back from the CLI's own state database rather than from the RPC
// replies: a `{}` reply means the call was accepted, not that the row changed. Runs
// against an isolated CODEX_HOME, so the reader's Codex app is never touched.
// Real CLI / model turns: gate this behind explicit live authorization.
//
// Run: node probe/scripts/9a-thread-filing-check.mjs
import { CodexAppServer } from '../../lib/appserver.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { BindingStore } from '../../lib/binding-store.js'
import { PlacementManager } from '../../lib/placement-manager.js'
import { SessionCoordinator } from '../../lib/session-coordinator.js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { codexBin } from '../../scripts/lib/codex-bin.mjs'

const DEFAULT_HOME = path.join(homedir(), '.codex')
const HOME = '/tmp/codexhome-filing'
const BINDINGS = path.join(HOME, 'codex-cli-bindings.json')
const CWD = path.resolve(import.meta.dirname, '..', '..')
const MODEL = 'gpt-6.1-terra'

rmSync(HOME, { recursive: true, force: true })
mkdirSync(HOME, { recursive: true })
symlinkSync(path.join(DEFAULT_HOME, 'auth.json'), path.join(HOME, 'auth.json'))
process.env.DSH_CODEXCLI_BINDINGS = BINDINGS

process.on('unhandledRejection', error => {
  console.log('[unhandled]', error instanceof Error ? error.message : String(error))
})

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

/** Read the thread rows the Codex app would render, straight from the state DB. */
function threadRows() {
  const db = path.join(HOME, 'state_5.sqlite')
  const sql = 'select id, archived, coalesce(thread_section_id, "-"), coalesce(cwd, "-") from threads;'
  try {
    const out = execFileSync('sqlite3', [db, sql], { encoding: 'utf8' }).trim()
    if (out === '') return []
    return out.split('\n').map(line => {
      const [id, archived, section, cwd] = line.split('|')
      return { id, archived: archived === '1', section, cwd }
    })
  } catch {
    return []
  }
}

/** Independent section identity rows: id and name straight from the CLI DB. */
function sectionRows() {
  const db = path.join(HOME, 'state_5.sqlite')
  try {
    const out = execFileSync('sqlite3', [db, 'select id, name from thread_sections;'], { encoding: 'utf8' })
      .trim()
    if (out === '') return []
    return out.split('\n').map(line => {
      const [id, name] = line.split('|')
      return { id, name }
    })
  } catch {
    return []
  }
}
function sectionNames() {
  return sectionRows().map(row => row.name)
}

const bindingStore = new BindingStore({ filePath: BINDINGS })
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
  // The child inherits `process.env` — the real class reads no per-instance env — so the
  // isolated home has to be set here rather than passed in.
  process.env.CODEX_HOME = HOME
  const server = new CodexAppServer({
    bin: codexBin(),
    cwd: CWD,
    clientVersion: '0.0.0-probe',
    args: [
      '--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps',
      '--disable', 'memories', '--disable', 'browser_use', '--disable', 'computer_use',
      '-c', 'notify=[]', '-c', 'project_doc_max_bytes=0',
    ],
    name: 'filing',
  })
  const runtime = {
    cwd: () => CWD,
    idleRecycleMs: () => 600_000,
    maxThreads: () => 8,
    enabledModels: () => [],
    sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }),
    threadSection: () => activeSection,
    sessionCoordinator,
    placementManager,
    bindingsReady: async () => {},
    ensureServer: async () => server,
    serverStopNotice: () => undefined,
  }
  await server.start()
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
}

/** Consume one complete successful turn; presentation commits only after finish is drained. */
async function runTurn({ section, sessionId }) {
  activeSection = section
  const { adapter, server } = await adapterFor()
  let finish
  try {
    for await (const chunk of adapter.stream({
      model: MODEL,
      reasoningEffort: 'low',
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
    await server.stop().catch(() => {})
    // The next scenario opens the same state database; let this child finish exiting so
    // the two never hold it at once.
    await new Promise(resolve => setTimeout(resolve, 300))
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
check(unfiled.length === 1 && unfiled[0]?.id === third.binding?.threadId
  && third.placement === undefined && third.binding !== undefined
  && third.binding.threadId !== first.binding?.threadId
  && third.binding.threadId !== second.binding?.threadId,
'the third binding id has its own unfiled DB row; empty section is binding-only with no placement',
JSON.stringify({ unfiled, thirdBinding: third.binding?.threadId, placement: third.placement }))

await bindingStore.flush()
bindingStore.close()

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
