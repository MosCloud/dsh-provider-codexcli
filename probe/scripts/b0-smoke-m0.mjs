// Zero-inference smoke for dsh-provider-codexcli M0:
// spawn -> initialize -> model/list -> catalog projection -> shutdown.
// No turn/start, so no quota is consumed.
import { CodexAppServer } from '../../lib/appserver.js'
import { ModelCatalog } from '../../lib/catalog.js'
import { codexBin, codexCliVersion } from '../../scripts/lib/codex-bin.mjs'

const logger = {
  debug: (m) => console.log('[debug]', m),
  warn: (m) => console.log('[warn]', m),
}

const t0 = Date.now()
const s = () => `+${((Date.now() - t0) / 1000).toFixed(2)}s`
let failed = false
const check = (ok, label, detail = '') => {
  console.log(s(), `${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed = true
  return ok
}

const bin = codexBin()
let server
let failure

try {
  const version = codexCliVersion(bin)
  server = new CodexAppServer({
    bin,
    cwd: '/tmp',
    logger,
    clientVersion: version,
  })
  await server.start()
  console.log(s(), 'initialized; userAgent =', server.userAgent)
  check(server.running === true, 'app-server started', server.userAgent ?? '')
  check(server.userAgent?.includes(version) === true,
    'server userAgent names the binary version', String(version))

  const raw = await server.request('model/list', {})
  const rows = raw?.data ?? raw?.models ?? []
  console.log(s(), 'model/list rows =', rows.length)
  check(Array.isArray(rows) && rows.length > 0, 'model/list returned models', `${rows.length} row(s)`)
  const hidden = rows.filter(r => r.hidden === true).length
  console.log(s(), `visible = ${rows.length - hidden}, hidden = ${hidden}`)
  check(rows.length - hidden > 0, 'at least one model is visible', `${rows.length - hidden}`)
  console.log(s(), 'NOTE: model/list returns {data,nextCursor}; catalog pages through it')

  const catalog = new ModelCatalog(() => server, () => 60_000)
  await catalog.refresh()
  const entries = catalog.current()
  console.log(s(), 'catalog entries =', entries.length)
  check(entries.length > 0, 'catalog projected entries', `${entries.length}`)
  for (const e of entries.slice(0, 4)) {
    const efforts = e.efforts.map(x => x.id).join('/')
    console.log(`   ${e.info.id.padEnd(22)} ctx=${String(e.contextWindow ?? '?').padEnd(7)} default=${e.defaultEffort ?? '-'} efforts=${efforts}`)
  }

  const resolved = catalog.resolve('codex-cli-chat', entries[0]?.info.id ?? '')
  console.log(s(), 'resolve check:', resolved === undefined
    ? 'MISS'
    : `${resolved.id} ctx=${resolved.context?.contextWindow ?? '?'} efforts=${resolved.reasoning?.efforts.length ?? 0}`)
  check(resolved !== undefined, 'catalog resolves the first entry')
} catch (error) {
  failure = error instanceof Error ? error.message : String(error)
} finally {
  await server?.stop().catch(() => {})
  if (server !== undefined) console.log(s(), 'stopped; stderr tail =', server.stderr.length, 'lines')
}

if (failure !== undefined) {
  console.log(s(), 'SMOKE FAILED:', failure)
  process.exitCode = 1
} else if (failed) {
  console.log(s(), 'SMOKE FAILED: one or more checks did not pass')
  process.exitCode = 1
} else {
  console.log(s(), 'SMOKE PASS')
}
