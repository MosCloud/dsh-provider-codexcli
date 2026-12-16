// Zero-inference smoke for dsh-provider-codexcli M0:
// spawn -> initialize -> model/list -> catalog projection -> shutdown.
// No turn/start, so no quota is consumed.
import { CodexAppServer } from '../../lib/appserver.js'
import { ModelCatalog } from '../../lib/catalog.js'
import { codexBin } from '../../scripts/lib/codex-bin.mjs'
import { readCodexAnchor } from '../../scripts/lib/codex-anchor.mjs'
import { resolve } from 'node:path'

const logger = {
  debug: (m) => console.log('[debug]', m),
  warn: (m) => console.log('[warn]', m),
}

const server = new CodexAppServer({
  bin: codexBin(),
  cwd: '/tmp',
  logger,
  clientVersion: readCodexAnchor(resolve(import.meta.dirname, '../..')).codexVersion,
})

const t0 = Date.now()
const s = () => `+${((Date.now() - t0) / 1000).toFixed(2)}s`

try {
  await server.start()
  console.log(s(), 'initialized; userAgent =', server.userAgent)

  const raw = await server.request('model/list', {})
  const rows = raw?.data ?? raw?.models ?? []
  console.log(s(), 'model/list rows =', rows.length)
  const hidden = rows.filter(r => r.hidden === true).length
  console.log(s(), `visible = ${rows.length - hidden}, hidden = ${hidden}`)
  console.log(s(), 'NOTE: model/list returns {data,nextCursor}; catalog pages through it')

  const catalog = new ModelCatalog(() => server, () => 60_000)
  await catalog.refresh()
  const entries = catalog.current()
  console.log(s(), 'catalog entries =', entries.length)
  for (const e of entries.slice(0, 4)) {
    const efforts = e.efforts.map(x => x.id).join('/')
    console.log(`   ${e.info.id.padEnd(22)} ctx=${String(e.contextWindow ?? '?').padEnd(7)} default=${e.defaultEffort ?? '-'} efforts=${efforts}`)
  }

  const resolved = catalog.resolve('codex-cli-chat', entries[0]?.info.id ?? '')
  console.log(s(), 'resolve check:', resolved === undefined
    ? 'MISS'
    : `${resolved.id} ctx=${resolved.context?.contextWindow ?? '?'} efforts=${resolved.reasoning?.efforts.length ?? 0}`)
} catch (error) {
  console.log('SMOKE FAILED:', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  await server.stop()
  console.log(s(), 'stopped; stderr tail =', server.stderr.length, 'lines')
}
