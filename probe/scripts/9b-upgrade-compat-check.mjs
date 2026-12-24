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
import { join, resolve } from 'node:path'
import { CodexAppServer } from '../../lib/appserver.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { BindingStore } from '../../lib/binding-store.js'
import { PlacementManager } from '../../lib/placement-manager.js'
import { SessionCoordinator } from '../../lib/session-coordinator.js'
import { codexBin, codexCliVersion } from '../../scripts/lib/codex-bin.mjs'
import { createIsolatedCodexHome } from '../../scripts/lib/codex-probe-home.mjs'
import { readCatalogPages, selectFirstVisibleModel, selectApprovedModel, TurnBudget, guardTurnRequests } from './lib/live-model-selection.mjs'
import { preflightLiveStart, PreflightError } from './lib/live-probe-contract.mjs'

const CWD = resolve(import.meta.dirname, '..', '..')
const SECTION = 'DSH'
const USAGE = `Usage:
  node probe/scripts/9b-upgrade-compat-check.mjs --self-test   no model call, no CLI start
  node probe/scripts/9b-upgrade-compat-check.mjs --live --authorized-by ID --budget-turns N [--model MODEL --effort EFFORT]  one explicit-source turn (requires DSH_CODEXCLI_PROBE_SOURCE_HOME and absolute CODEX_BIN)`

function makeRuntime(server, {
  cwd = CWD, idleRecycleMs = 600_000, threadSection = SECTION,
  sessionCoordinator, placementManager,
} = {}) {
  if (threadSection !== '' && (sessionCoordinator === undefined || placementManager === undefined)) {
    throw new Error('section filing needs both sessionCoordinator and placementManager in the runtime')
  }
  return {
    cwd: () => cwd,
    idleRecycleMs: () => idleRecycleMs,
    maxThreads: () => 8,
    enabledModels: () => [],
    threadSection: () => threadSection,
    sessionSurface: () => ({ mode: 'read-only', cwd }),
    sessionCoordinator,
    placementManager,
    bindingsReady: async () => {},
    ensureServer: async () => server,
    serverStopNotice: () => undefined,
  }
}

// The live probe and its self-test share this wiring so a runtime that quietly
// drops the placement manager cannot turn the group assertions into a false CLI
// regression again.
function makePlacementRuntime(server, bindingStore) {
  const sessionCoordinator = new SessionCoordinator(bindingStore)
  const placementManager = new PlacementManager({
    store: bindingStore,
    coordinator: sessionCoordinator,
    scopeName: () => SECTION,
    logger: { warn: message => console.log('[warn]', message), debug: () => {} },
  })
  return makeRuntime(server, { sessionCoordinator, placementManager })
}

function makeAdapter(server, runtime) {
  return new CodexChatAdapter(
    { provider: 'codex-cli-chat', displayName: 'probe', mode: 'chat', serviceTier: 'default' },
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
      ok: answer === 'COMPAT_OK',
      label: 'the answer carried the exact requested text',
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
  check(failedLabels(turnVerdicts({ finished: { kind: 'stop' }, text: '', deltas: 0 })).includes('the answer carried the exact requested text')
    && failedLabels(turnVerdicts({ finished: { kind: 'stop' }, text: '', deltas: 0 })).includes('the answer arrived as a stream'),
  'self-test: empty answer is rejected')
  check(failedLabels(turnVerdicts({ finished: { kind: 'stop' }, text: 'wrong', deltas: 1 })).includes('the answer carried the exact requested text'),
    'self-test: non-empty wrong answer is rejected by exact text check')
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
  let missingPlacementRejected = false
  try {
    makeRuntime(stub)
  } catch {
    missingPlacementRejected = true
  }
  check(missingPlacementRejected,
    'self-test: a named-section runtime without placement wiring is rejected')
  const runtime = makePlacementRuntime(stub, {})
  check(runtime.sessionCoordinator instanceof SessionCoordinator
    && runtime.placementManager instanceof PlacementManager
    && runtime.threadSection?.() === SECTION
    && typeof runtime.bindingsReady === 'function',
  'self-test: live runtime builder injects the real coordinator and placement manager')
  const adapter = makeAdapter(stub, runtime)
  const surface = adapter.resolveSurface({ sessionId: 'self-test' })
  check(surface?.mode === 'read-only' && surface?.cwd === CWD,
    'self-test: live runtime shape resolves the session surface', JSON.stringify(surface))

  console.log(failures === 0 ? '\nSELF-TEST PASS' : `\n${failures} SELF-TEST FAILED`)
  process.exitCode = failures === 0 ? 0 : 1
}

function quoteSql(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

async function live(args) {
  const explicitModel = args.includes('--model') || args.includes('--effort')
  const preflight = preflightLiveStart(args, { requireAuth: true, tools: ['sqlite3'], ...(explicitModel ? { allowModel: true } : {}) })
  const probeHome = createIsolatedCodexHome('codex-cli-9b-', preflight.sourceHome)
  const originalEnv = { ...process.env }
  const allowEnv = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z_]+|TMPDIR|TEMP|TMP|V024_[A-Z0-9_]+)$/
  for (const key of Object.keys(process.env)) if (!allowEnv.test(key)) delete process.env[key]
  process.env.CODEX_HOME = probeHome.home
  process.env.HOME = probeHome.home
  const bin = preflight.codexBin
  // Version child starts only after the whitelisted isolated HOME/CODEX_HOME environment is established.
  let version
  try { version = codexCliVersion(bin) } catch (error) {
    probeHome.cleanup()
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, originalEnv)
    throw error
  }
  const DB = resolve(probeHome.home, 'state_5.sqlite')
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
  let bindingStore
  try {
    server = new CodexAppServer({ bin, cwd: CWD, clientVersion: version })
    console.log('starting app-server…')
    await server.start()
    failures += report([{
      ok: server.running === true,
      label: 'app-server started',
      detail: 'fields=userAgent,codexHome,platformFamily,platformOs',
    }])
    let model
    let reasoningEffort
    if (explicitModel) {
      const selected = await selectApprovedModel(async (cursor, info) => await server.request('model/list', cursor === undefined ? {} : { cursor }, undefined, info.remainingMs), { model: preflight.model, effort: preflight.effort })
      model = selected.model
      reasoningEffort = selected.effort
      console.log(`model: ${model} effort: ${reasoningEffort}`)
    } else {
      const paged = await readCatalogPages(async (cursor, info) => await server.request('model/list', cursor === undefined ? {} : { cursor }, undefined, info.remainingMs), { maxPages: 20, budgetMs: 6000 })
      const chosen = selectFirstVisibleModel(paged.rows)
      model = chosen.model
      console.log(`model: ${model}`)
    }
    const turnBudget = new TurnBudget(Math.min(preflight.budgetTurns, 1))
    guardTurnRequests(server, turnBudget)

    // Filing into the configured section is owned by PlacementManager now, not by
    // the adapter itself. A runtime without it silently skips the DSH group and
    // turns the group assertions below into a false CLI regression.
    bindingStore = new BindingStore({ filePath: join(probeHome.home, 'codex-cli-bindings.json') })
    const loaded = await bindingStore.load()
    if (!loaded.storeReadable) throw new Error('isolated binding store is unreadable')
    const adapter = makeAdapter(server, makePlacementRuntime(server, bindingStore))
    adapter.importBindings(bindingStore.getBindings())
    const sessionId = `upgrade-compat-${Date.now()}`
    let text = ''
    let deltas = 0
    let finished
    for await (const chunk of adapter.stream({
      model,
      ...reasoningEffort === undefined ? {} : { reasoningEffort },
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

    const flushed = await bindingStore.flush()
    if (!flushed.ok) failures += 1
    console.log(`${flushed.ok ? 'PASS' : 'FAIL'}  the isolated binding store accepted its writes${flushed.ok ? '' : `  ${flushed.code}`}`)
    bindingStore.close()
    bindingStore = undefined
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
    await bindingStore?.flush().catch(() => {})
    bindingStore?.close()
    probeHome.cleanup()
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, originalEnv)
  }

  if (runError !== undefined) console.log(`FAILED TO RUN 9B LIVE PROBE:\n${runError}`)
  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
  process.exitCode = failures === 0 ? 0 : 1
}

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE)
} else if (args.includes('--self-test') && args.includes('--live')) {
  console.error(`invalid arguments: --self-test and --live are exclusive\n\n${USAGE}`); process.exitCode = 2
} else if (args.includes('--self-test')) {
  if (args.some(arg => arg !== '--self-test')) { console.error('invalid arguments'); process.exitCode = 2 } else await selfTest()
} else if (args.includes('--live')) {
  try { await live(args) } catch (error) { if (error instanceof PreflightError) { console.error(`live preflight refused: ${error.message}`); process.exitCode = 2 } else throw error }
} else if (args.length > 0) {
  console.error(`invalid arguments: ${args.join(' ')}\n\n${USAGE}`); process.exitCode = 2
} else {
  console.log(USAGE)
}
