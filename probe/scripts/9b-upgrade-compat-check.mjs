#!/usr/bin/env node
// Snapshot at the time of investigation; the result it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test, though the real-CLI upgrade path is kept runnable.
// Upgrade compatibility: does the route still work against the CLI that is installed now?
//
// Three questions in one run, because they share the same child: does the app-server start,
// does a turn complete with a streamed answer, and does the new thread land in its group —
// the last one read back from the CLI's own state database, not from an RPC reply.
//
// Runs against the real `$CODEX_HOME` on purpose (the point is the reader's own setup), so
// it prints the thread it created and `--cleanup <id>` removes exactly that one.
//
// Run: node probe/scripts/9b-upgrade-compat-check.mjs [--cleanup <threadId>]
import { CodexAppServer } from '../../lib/appserver.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { execFileSync } from 'node:child_process'
import { existsSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { codexBin } from '../../scripts/lib/codex-bin.mjs'

const HOME = process.env.CODEX_HOME ?? path.join(homedir(), '.codex')
const DB = path.join(HOME, 'state_5.sqlite')
const CWD = path.resolve(import.meta.dirname, '..', '..')
const MODEL = 'gpt-6.3-astra'
const SECTION = 'DSH'

let failures = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

/** Query helper: the store is the authority, never the RPC reply. */
const sql = (query, { json = false } = {}) => {
  const args = json ? ['-json', DB, query] : [DB, query]
  return execFileSync('sqlite3', args, { encoding: 'utf8' }).trim()
}

// `--cleanup <id>`: remove the one thread this check created, file and row together.
const cleanupAt = process.argv.indexOf('--cleanup')
if (cleanupAt !== -1) {
  const id = process.argv[cleanupAt + 1]
  // "0 rows left" is also what a nonexistent id reports, so the row has to be seen first:
  // a typo would otherwise look like a successful cleanup.
  if (sql(`select count(*) from threads where id = '${id}';`) !== '1') {
    console.log(`no such thread: ${id} — nothing was removed`)
    process.exit(1)
  }
  const rollout = sql(`select coalesce(rollout_path,'') from threads where id = '${id}';`)
  if (rollout !== '' && existsSync(rollout)) unlinkSync(rollout)
  const { CodexAppServer: Server } = await import('../../lib/appserver.js')
  const server = new Server({ bin: codexBin(), cwd: CWD, clientVersion: '0.0.0-cleanup' })
  await server.start()
  const deleted = await server.request('thread/delete', { threadId: id })
    .then(() => ({ ok: true }))
    .catch(error => ({ ok: false, why: error instanceof Error ? error.message : String(error) }))
  if (deleted.ok !== true) console.log(`thread/delete refused: ${deleted.why}`)
  await server.stop().catch(() => {})
  console.log(`cleaned up ${id.slice(0, 8)}; rows left: ${sql(`select count(*) from threads where id = '${id}';`)}`)
  process.exit(0)
}

const version = execFileSync(codexBin(), ['--version'], { encoding: 'utf8' }).trim()
console.log(`cli: ${version}\n`)

// A fresh isolated CODEX_HOME has no state database until the CLI creates it.
// Treat that as an empty store; after the turn the real table must exist.
const hasThreadsTable = () => existsSync(DB)
  && sql("select count(*) from sqlite_master where type='table' and name='threads';") === '1'
const beforeThreads = hasThreadsTable() ? Number(sql('select count(*) from threads;')) : 0
const beforeSections = hasThreadsTable() ? sql(`select id from thread_sections where name = '${SECTION}';`) : ''

const server = new CodexAppServer({
  bin: codexBin(),
  cwd: CWD,
  clientVersion: version.replace(/^codex-cli\s+/i, ''),
})
console.log('starting app-server…')
await server.start()
check(server.running === true, 'app-server started', server.userAgent ?? '')

const catalog = {}
const runtime = {
  cwd: () => CWD,
  idleRecycleMs: () => 600_000,
  maxThreads: () => 8,
  enabledModels: () => [],
  threadSection: () => SECTION,
  sessionSurface: () => ({ mode: 'read-only', cwd: CWD }),
  ensureServer: async () => server,
  serverStopNotice: () => undefined,
}
const adapter = new CodexChatAdapter(
  { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
  () => server,
  catalog,
  runtime,
  60_000,
  { warn: message => console.log('[warn]', message) },
)

// One complete turn, counting what the stream actually yielded: a finished turn with no
// text deltas would pass a naive "did it end" check.
const sessionId = `upgrade-compat-${Date.now()}`
let text = ''
let deltas = 0
let finished = undefined
try {
  for await (const chunk of adapter.stream({
    model: MODEL,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with exactly: COMPAT_OK' }] }],
    sessionId,
  })) {
    if (chunk.type === 'text-delta' || chunk.type === 'text') {
      deltas += 1
      text += typeof chunk.text === 'string' ? chunk.text : ''
    }
    if (chunk.type === 'finish') finished = chunk.reason
  }
} catch (error) {
  console.log(`turn threw: ${error instanceof Error ? error.message : String(error)}`)
}

check(finished !== undefined, 'the turn reached a terminal frame', JSON.stringify(finished))
check(finished?.kind === 'stop', 'the turn ended normally', String(finished?.kind))
check(deltas > 0, 'the answer arrived as a stream', `${deltas} chunk(s)`)
check(text.trim().length > 0, 'the answer carried text', JSON.stringify(text.trim().slice(0, 40)))

await server.stop().catch(() => {})

// The store, not the reply: a `{}` answer only says the call was accepted.
// `sql` returns text, so the parse has to happen before indexing — `[0]` on the string
// would take its first character.
const [created = {}] = JSON.parse(sql(
  `select id, coalesce(thread_section_id,'-') as section, coalesce(rollout_path,'') as rollout
   from threads order by created_at desc limit 1;`,
  { json: true },
) || '[]')
const afterThreads = Number(sql('select count(*) from threads;'))
const [sectionRow = {}] = JSON.parse(sql(
  `select id, name from thread_sections where name = '${SECTION}';`, { json: true },
) || '[]')

console.log(`\nthread created : ${created.id ?? '-'}`)
console.log(`store delta    : ${afterThreads - beforeThreads} row(s)`)
console.log(`section rows   : ${beforeSections === '' ? 'none before' : `pre-existing ${beforeSections.slice(0, 8)}`} -> ${sectionRow.id?.slice(0, 8) ?? 'none'}`)

check(afterThreads === beforeThreads + 1, 'the store gained exactly one thread', `-> ${afterThreads}`)
check(created.section !== undefined && created.section !== '-', 'the thread carries a section id', created.section ?? 'none')
check(typeof created.section === 'string' && created.section !== '-'
  && created.section === sectionRow.id,
  'it is the DSH group, not another one', `${created.section?.slice(0, 8)} vs ${sectionRow.id?.slice(0, 8)}`)
check(sql(`select count(*) from thread_sections where name = '${SECTION}';`) === '1', 'the DSH group was not duplicated')
check(typeof created.rollout === 'string' && created.rollout !== ''
  && (existsSync(created.rollout) || existsSync(`${created.rollout}.zst`)), 'its rollout file exists')

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
if (failures === 0) console.log(`\nremove this check's thread with:\n  node probe/scripts/9b-upgrade-compat-check.mjs --cleanup ${created.id}`)
process.exitCode = failures === 0 ? 0 : 1
