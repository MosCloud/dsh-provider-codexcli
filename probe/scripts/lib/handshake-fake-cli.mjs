#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import readline from 'node:readline'
if (process.argv.includes('--version')) {
  if (process.env.V024_HANDSHAKE_WIDEN_V1 && process.env.V024_HANDSHAKE_WIDEN_FULL) {
    const v1path = process.env.V024_HANDSHAKE_WIDEN_V1, fullpath = process.env.V024_HANDSHAKE_WIDEN_FULL
    const v1 = JSON.parse(readFileSync(v1path, 'utf8')); v1.required = (v1.required ?? []).filter(x => x !== 'strictFixtureField'); writeFileSync(v1path, JSON.stringify(v1))
    const full = JSON.parse(readFileSync(fullpath, 'utf8')); full.definitions.InitializeResponse.required = (full.definitions.InitializeResponse.required ?? []).filter(x => x !== 'strictFixtureField'); writeFileSync(fullpath, JSON.stringify(full))
  }
  console.log(process.env.V024_HANDSHAKE_VERSION ?? 'codex-cli 0.180.0'); process.exit(0)
}
if (process.env.V024_HANDSHAKE_RESTORE_V1 && process.env.V024_HANDSHAKE_RESTORE_FULL) { writeFileSync(process.env.V024_HANDSHAKE_WIDEN_V1, readFileSync(process.env.V024_HANDSHAKE_RESTORE_V1)); writeFileSync(process.env.V024_HANDSHAKE_WIDEN_FULL, readFileSync(process.env.V024_HANDSHAKE_RESTORE_FULL)) }
const response = JSON.parse(readFileSync(process.env.V024_HANDSHAKE_JSON, 'utf8'))
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\n')
readline.createInterface({ input: process.stdin }).on('line', line => { let m; try { m = JSON.parse(line) } catch { return }
  if (m.method === 'initialize') { if (process.env.V024_HANDSHAKE_ERROR) { send({ id: m.id, error: { code: -32000, message: process.env.V024_HANDSHAKE_ERROR } }); return } send({ id: m.id, result: response }); return }
  if (m.method === 'model/list') {
    if (process.env.V024_CATALOG_PAGES) {
      const pages = JSON.parse(readFileSync(process.env.V024_CATALOG_PAGES, 'utf8')); const key = m.params?.cursor === undefined ? 'start' : String(m.params.cursor); const page = pages[key]
      if (page === undefined) { send({ id: m.id, error: { code: -32000, message: 'fixture missing page' } }); return }
      if (page.error) { send({ id: m.id, error: { code: -32000, message: page.error } }); return }
      send({ id: m.id, result: page }); return
    }
    send({ id: m.id, result: { data: [{ id: 'approved-model', model: 'approved-model', displayName: 'Approved', hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }], nextCursor: null } }); return
  }
})
process.on('SIGTERM', () => process.exit(0))
