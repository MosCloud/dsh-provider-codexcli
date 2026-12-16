#!/usr/bin/env node
// Maintained live upgrade probe: does the route still start, stream one real
// turn, and file that thread in the DSH group of an isolated CLI store?
//
// No flag or `--self-test` never calls a model. `--live` explicitly consumes one
// small real turn. Live runs use a temporary CODEX_HOME with a private auth
// copy and always remove it; the reader's real thread database is never touched.
//
// Run: node probe/scripts/9b-upgrade-compat-check.mjs --self-test
//      node probe/scripts/9b-upgrade-compat-check.mjs --live
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { CodexAppServer } from '../../lib/appserver.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { codexBin, codexCliVersion } from '../../scripts/lib/codex-bin.mjs'
import { createIsolatedCodexHome } from '../../scripts/lib/codex-probe-home.mjs'

const CWD = resolve(import.meta.dirname, '..', '..')
const SECTION = 'DSH'
const USAGE = `Usage:
  node probe/scripts/9b-upgrade-compat-check.mjs --self-test   no model call, no CLI start
  node probe/scripts/9b-upgrade-compat-check.mjs --live        one real turn in a temporary CODEX_HOME`

function makeRuntime(server, { cwd = CWD, idleRecycleMs = 600_000, threadSection = SECTION } = {}) {
  return {
    cwd: () => cwd,
    idleRecycleMs: () => idleRecycleMs,
    maxThreads: () => 8,
    enabledModels: () => [],
    threadSection: () => threadSection,
    sessionSurface: () => ({ mode: 'read-only', cwd }),
    ensureServer: async () => server,
    serverStopNotice: () => undefined,
  }
}

function makeAdapter(server, runtime) {
  return new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', serviceTier: 'default' },
    () => server,
    {},
    runtime,
    60_000,
    { warn: message => console.log('[warn]', message) },
  )
}

function turnVerdicts({ finished, text, deltas }) {
  const answer = typeof text === 'string' ? text.trim() : ''
  return [
    { ok: finished !== undefined, label: 'the turn reached a terminal frame', detail: JSON.stringify(finished) },
    { ok: finished?.kind === 'stop', label: 'the turn ended normally', detail: String(finished?.kind) },
    { ok: deltas > 0, label: 'the answer arrived as a stream', detail: `${deltas} chunk(s)` },
    {
      ok: answer.length > 0,
      label: 'the answer carried text',
      detail: JSON.stringify(answer.slice(0, 40)),
    },
  ]
}

function storeVerdicts({ beforeThreads, afterThreads, threadId, created, sectionId, sectionCount, rolloutExists }) {
  return [
    {
      ok: afterThreads === beforeThreads + 1,
      label: 'the store gained exactly one thread',
      detail: `-> ${afterThreads}`,
    },
    {
      ok: typeof threadId === 'string' && typeof created?.id === 'string' && created.id === threadId,
      label: 'the created thread is the one the turn named',
      detail: `${created?.id?.slice(0, 8) ?? '-'} vs ${threadId?.slice(0, 8) ?? '-'}`,
    },
    {
      ok: typeof created?.section === 'string' && created.section !== '-'
        && typeof sectionId === 'string' && created.section === sectionId,
      label: 'it is the DSH group, not another one',
      detail: `${created?.section?.slice(0, 8) ?? 'none'} vs ${sectionId?.slice(0, 8) ?? 'none'}`,
    },
    {
      ok: sectionCount === 1,
      label: 'the DSH group was not duplicated',
      detail: `${sectionCount} row(s)`,
    },
    { ok: rolloutExists === true, label: 'its rollout file exists' },
  ]
}

function report(verdicts) {
  let failures = 0
  for (const verdict of verdicts) {
    console.log(`${verdict.ok ? 'PASS' : 'FAIL'}  ${verdict.label}${verdict.detail === undefined ? '' : `  ${verdict.detail}`}`)
    if (!verdict.ok) failures += 1
  }
  return failures
}

async function selfTest() {
  let failures = 0
  const check = (ok, label, detail = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
    if (!ok) failures += 1
  }
  const failedLabels = verdicts => verdicts.filter(verdict => !verdict.ok).map(verdict => verdict.label)
  const baseStore = {
    beforeThreads: 0,
    afterThreads: 1,
    threadId: 'thread-1',
    created: { id: 'thread-1', section: 'section-1' },
    sectionId: 'section-1',
    sectionCount: 1,
    rolloutExists: true,
  }

  check(failedLabels(turnVerdicts({ finished: { kind: 'stop' }, text: 'COMPAT_OK', deltas: 2 })).length === 0,
    'self-test: complete streamed turn passes')
  check(failedLabels(turnVerdicts({ finished: { kind: 'stop' }, text: '', deltas: 0 })).includes('the answer carried text')
    && failedLabels(turnVerdicts({ finished: { kind: 'stop' }, text: '', deltas: 0 })).includes('the answer arrived as a stream'),
  'self-test: empty answer is rejected')
  check(failedLabels(turnVerdicts({ finished: { kind: 'error' }, text: 'x', deltas: 1 })).includes('the turn ended normally'),
    'self-test: an error finish is rejected')
  check(failedLabels(storeVerdicts(baseStore)).length === 0,
    'self-test: matching thread, group and rollout pass')
  check(failedLabels(storeVerdicts({ ...baseStore, created: { ...baseStore.created, id: 'other-thread' } }))
    .includes('the created thread is the one the turn named'),
  'self-test: wrong thread id is rejected')
  check(failedLabels(storeVerdicts({ ...baseStore, created: { ...baseStore.created, section: 'other-group' } }))
    .includes('it is the DSH group, not another one'),
  'self-test: wrong group is rejected')
  check(failedLabels(storeVerdicts({ ...baseStore, rolloutExists: false })).includes('its rollout file exists'),
    'self-test: missing rollout is rejected')

  const stub = {
    running: true,
    userAgent: 'stub/0.0.0',
    onNotification: () => () => {},
    async request() { return {} },
  }
  const adapter = makeAdapter(stub, makeRuntime(stub))
  const surface = adapter.resolveSurface({ sessionId: 'self-test' })
  check(surface?.mode === 'read-only' && surface?.cwd === CWD,
    'self-test: live runtime shape resolves the session surface', JSON.stringify(surface))

  console.log(failures === 0 ? '\nSELF-TEST PASS' : `\n${failures} SELF-TEST FAILED`)
  process.exitCode = failures === 0 ? 0 : 1
}

function quoteSql(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

async function live() {
  const bin = codexBin()
  const version = codexCliVersion(bin)
  const probeHome = createIsolatedCodexHome('codex-cli-9b-')
  const DB = resolve(probeHome.home, 'state_5.sqlite')
  const originalHome = process.env.CODEX_HOME
  process.env.CODEX_HOME = probeHome.home
  console.log(`cli: codex-cli ${version}`)
  console.log(`isolated CODEX_HOME: temporary (auth ${probeHome.authCopied ? 'copied privately' : 'not present'})`)

  const sql = (query, { json = false } = {}) => {
    const args = json ? ['-json', DB, query] : [DB, query]
    return execFileSync('sqlite3', args, { encoding: 'utf8' }).trim()
  }
  const hasThreadsTable = () => existsSync(DB)
    && sql("select count(*) from sqlite_master where type='table' and name='threads';") === '1'

  let server
  let failures = 0
  let runError
  let threadId
  let turnId
  try {
    server = new CodexAppServer({ bin, cwd: CWD, clientVersion: version })
    console.log('starting app-server…')
    await server.start()
    failures += report([{
      ok: server.running === true,
      label: 'app-server started',
      detail: server.userAgent ?? '',
    }])

    const raw = await server.request('model/list', {})
    const rows = Array.isArray(raw?.data) ? raw.data : []
    const model = (rows.find(row => row?.hidden !== true && typeof row?.model === 'string')
      ?? rows.find(row => typeof row?.model === 'string'))?.model
    if (typeof model !== 'string' || model.length === 0) {
      throw new Error('model/list returned no usable model')
    }
    console.log(`model: ${model}`)

    const adapter = makeAdapter(server, makeRuntime(server))
    const sessionId = `upgrade-compat-${Date.now()}`
    let text = ''
    let deltas = 0
    let finished
    for await (const chunk of adapter.stream({
      model,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with exactly: COMPAT_OK' }] }],
      sessionId,
    })) {
      if (chunk.type === 'text-delta' || chunk.type === 'text') {
        deltas += 1
        text += typeof chunk.text === 'string' ? chunk.text : ''
      }
      if (chunk.type === 'finish') {
        finished = chunk.reason
        threadId = chunk.replayState?.response?.threadId
        turnId = chunk.replayState?.response?.turnId
      }
    }
    console.log(`turn: thread=${String(threadId ?? '-').slice(0, 8)} turn=${String(turnId ?? '-').slice(0, 8)}`)
    failures += report(turnVerdicts({ finished, text, deltas }))

    await server.stop().catch(() => {})
    server = undefined

    // The store is the authority, never the RPC reply; query the id the turn named.
    const afterThreads = hasThreadsTable() ? Number(sql('select count(*) from threads;')) : 0
    let created = {}
    if (typeof threadId === 'string' && hasThreadsTable()) {
      const rows = JSON.parse(sql(
        `select id, coalesce(thread_section_id,'-') as section, coalesce(rollout_path,'') as rollout
         from threads where id = ${quoteSql(threadId)};`,
        { json: true },
      ) || '[]')
      created = rows[0] ?? {}
    }
    const sectionRows = hasThreadsTable()
      ? JSON.parse(sql(`select id from thread_sections where name = ${quoteSql(SECTION)};`, { json: true }) || '[]')
      : []
    const rolloutExists = typeof created.rollout === 'string' && created.rollout !== ''
      && (existsSync(created.rollout) || existsSync(`${created.rollout}.zst`))
    console.log(`thread created : ${created.id ?? '-'}`)
    console.log(`store delta    : ${afterThreads} row(s)`)
    failures += report(storeVerdicts({
      beforeThreads: 0,
      afterThreads,
      threadId,
      created,
      sectionId: sectionRows[0]?.id,
      sectionCount: sectionRows.length,
      rolloutExists,
    }))
  } catch (error) {
    runError = error instanceof Error ? error.stack ?? error.message : String(error)
    failures += 1
  } finally {
    await server?.stop().catch(() => {})
    if (originalHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = originalHome
    probeHome.cleanup()
  }

  if (runError !== undefined) console.log(`FAILED TO RUN 9B LIVE PROBE:\n${runError}`)
  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
  process.exitCode = failures === 0 ? 0 : 1
}

const args = process.argv.slice(2)
const unknown = args.filter(arg => !['--self-test', '--live', '--help', '-h'].includes(arg))
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE)
} else if (unknown.length > 0 || args.includes('--self-test') && args.includes('--live')) {
  console.error(`invalid arguments: ${unknown.join(' ') || '--self-test and --live are exclusive'}\n\n${USAGE}`)
  process.exitCode = 2
} else if (args.includes('--self-test')) {
  await selfTest()
} else if (args.includes('--live')) {
  await live()
} else {
  console.log(USAGE)
}
