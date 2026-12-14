#!/usr/bin/env node
// Does a thread this route starts actually land where the settings say?
//
// The answer is read back from the CLI's own state database rather than from the RPC
// replies: a `{}` reply means the call was accepted, not that the row changed. Runs
// against an isolated CODEX_HOME, so the reader's Codex app is never touched.
//
// Run: node probe/scripts/9a-thread-filing-check.mjs
import { CodexAppServer } from '../../lib/appserver.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { codexBin } from '../../scripts/lib/codex-bin.mjs'

const DEFAULT_HOME = path.join(homedir(), '.codex')
const HOME = '/tmp/codexhome-filing'
const CWD = path.resolve(import.meta.dirname, '..', '..')
const MODEL = 'gpt-6.3-astra'

rmSync(HOME, { recursive: true, force: true })
mkdirSync(HOME, { recursive: true })
symlinkSync(path.join(DEFAULT_HOME, 'auth.json'), path.join(HOME, 'auth.json'))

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

function sectionNames() {
  const db = path.join(HOME, 'state_5.sqlite')
  try {
    return execFileSync('sqlite3', [db, 'select name from thread_sections;'], { encoding: 'utf8' })
      .trim().split('\n').filter(name => name !== '')
  } catch {
    return []
  }
}

/** An adapter whose child runs in the isolated home, already started. */
async function adapterFor({ section }) {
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
    threadSection: () => section,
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
  return { adapter, server }
}

/** Run one tiny turn and wait for the filing that follows it. */
async function runTurn({ section, sessionId }) {
  const { adapter, server } = await adapterFor({ section })
  try {
    // Stop at the first chunk: the thread exists and has been filed by then, and waiting
    // for a full answer would cost more than the assertion is worth.
    for await (const _chunk of adapter.stream({
      model: MODEL,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'reply with exactly: PONG' }] }],
      sessionId,
    })) { break }
    // Filing happens inside `thread/start`, so nothing has to be waited for here.
  } finally {
    await server.stop().catch(() => {})
    // The next scenario opens the same state database; let this child finish exiting so
    // the two never hold it at once.
    await new Promise(resolve => setTimeout(resolve, 300))
  }
}

// 1. A named section: the thread must carry that section id afterwards.
await runTurn({ section: 'DSH', sessionId: 'filing-1' })
const filed = threadRows()
check(filed.length === 1, 'one thread reached the state DB', `-> ${filed.length}`)
const names = sectionNames()
check(names.filter(name => name === 'DSH').length === 1, 'exactly one DSH group exists', `-> ${names.join(', ')}`)
check(filed[0]?.section !== '-' && filed[0]?.section !== undefined, 'the thread carries a section id', `-> ${filed[0]?.section ?? 'none'}`)
check(filed[0]?.archived === false, 'an unarchived route leaves the flag alone')

// 2. A second thread must reuse the same group, not mint another one.
await runTurn({ section: 'DSH', sessionId: 'filing-2' })
const after = threadRows()
check(after.length === 2, 'a second thread reached the state DB', `-> ${after.length}`)
check(sectionNames().filter(name => name === 'DSH').length === 1, 'the group is reused, not duplicated', `-> ${sectionNames().join(', ')}`)
const sections = new Set(after.map(row => row.section))
check(sections.size === 1 && !sections.has('-'), 'both threads share one section id', `-> ${[...sections].join(', ')}`)

// 3. Filing off means no section at all — the old behaviour, still reachable.
await runTurn({ section: '', sessionId: 'filing-3' })
const unfiled = threadRows().filter(row => row.section === '-')
check(unfiled.length === 1, 'an empty section name files nothing', `-> ${unfiled.length}`)

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
