#!/usr/bin/env node
// Reverse validation for d0-client-render-smoke.mjs.
// Each injection mutates a copy of client.js in memory/tmp and requires the
// matching smoke assertion to flip from PASS to FAIL; stale anchors fail loudly.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const clientPath = join(root, 'client.js')
const smokePath = join(here, 'd0-client-render-smoke.mjs')
const source = readFileSync(clientPath, 'utf8')
const workdir = mkdtempSync(join(tmpdir(), 'd0-inject-'))

function runSmoke(clientFile) {
  const result = spawnSync(process.execPath, [smokePath], {
    env: { ...process.env, D0_CLIENT: clientFile },
    encoding: 'utf8',
  })
  const out = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const outcomes = new Map()
  for (const line of out.split('\n')) {
    const match = /^(PASS|FAIL) {2}(.+?)(?: {2}\{.*)?$/.exec(line)
    if (match !== null) outcomes.set(match[2], match[1])
  }
  return { outcomes, out, status: result.status }
}
const replaceOnce = (text, needle, replacement) => text.includes(needle) ? text.replace(needle, replacement) : undefined

const injections = [
  {
    name: 'production slot falls back to legacy Section',
    mustFail: ['production slot registers V023Section'],
    apply: text => {
      let out = replaceOnce(text, '? V023Section', '? Section')
      if (out === undefined) return undefined
      return replaceOnce(out, 'h(V023Section, props)', 'h(Section, props)')
    },
  },
  {
    name: 'inline outline reset returns',
    mustFail: ['no outline override'],
    apply: text => replaceOnce(text, '      const composingRef = React.useRef(false)', "      const focusKiller = { outline: 'none' }\n      const composingRef = React.useRef(false)"),
  },
  {
    name: 'css outline none returns',
    mustFail: ['no outline override'],
    apply: text => replaceOnce(text, '.dsh-cx023-control { font: inherit; }', '.dsh-cx023-control { font: inherit; outline: none; }'),
  },
  {
    name: 'bare colour literal returns',
    mustFail: ['no bare colour literals'],
    apply: text => replaceOnce(text, "style: { padding: '4px 0 24px', color: T.label }, 'data-dsh-codex-ui': 'v023-flat-ledger'", "style: { padding: '4px 0 24px', color: '#123456' }, 'data-dsh-codex-ui': 'v023-flat-ledger'"),
  },
  {
    name: 'client version drifts from package.json',
    mustFail: ['plugin version matches package.json'],
    apply: text => text.replace(/const PLUGIN_VERSION = '[^']+'/, "const PLUGIN_VERSION = '9.9.9'"),
  },
  {
    name: 'legacy ModelPicker is reintroduced',
    mustFail: ['legacy settings components removed'],
    apply: text => replaceOnce(text, '    /** v0.2.3 A · Flat Ledger.', '    function ModelPicker() {}\n    /** v0.2.3 A · Flat Ledger.'),
  },
  {
    name: 'TurnActivity is removed',
    mustFail: ['turn node and dynamic activity remote preserved'],
    apply: text => replaceOnce(text, 'function TurnActivity(props)', 'function RemovedTurn(props)'),
  },
  ...['conversation.chat.turnTail', 'conversation.input.dock'].map(slot => ({
    name: 'legacy display returns: ' + slot,
    mustFail: ['no legacy activity dock, answer tail or second clock'],
    apply: text => replaceOnce(text, "        ctx.inject?.(['uiConversation']",
      `        ctx.slots.register({ name: '${slot}' }, TurnActivity)\n        ctx.inject?.(['uiConversation']`),
  })),
  {
    name: 'second activity clock returns',
    mustFail: ['no legacy activity dock, answer tail or second clock'],
    apply: text => replaceOnce(text, 'const listId = React.useId()', 'const elapsed = Date.now() - row.startedAt; const listId = React.useId()'),
  },
]

const baseline = runSmoke(clientPath)
if (baseline.outcomes.size === 0) {
  console.log('FAIL: the smoke printed no PASS/FAIL line at all')
  console.log(baseline.out.slice(-800))
  process.exit(1)
}
console.log(`baseline: ${[...baseline.outcomes.values()].filter(v => v === 'PASS').length} PASS, ${[...baseline.outcomes.values()].filter(v => v === 'FAIL').length} FAIL`)

let failed = 0
for (const injection of injections) {
  const patched = injection.apply(source)
  const label = `inject: ${injection.name}`
  if (patched === undefined) { console.log(`FAIL  ${label} (anchor missing)`); failed += 1; continue }
  const file = join(workdir, `${injection.name.replace(/[^a-z0-9]+/gi, '-')}.js`)
  writeFileSync(file, patched)
  const run = runSmoke(file)
  const missing = injection.mustFail.filter(name => !baseline.outcomes.has(name))
  const notGreenBefore = injection.mustFail.filter(name => baseline.outcomes.get(name) !== 'PASS')
  const flipped = injection.mustFail.filter(name => run.outcomes.get(name) === 'FAIL')
  const ok = missing.length === 0 && notGreenBefore.length === 0 && flipped.length === injection.mustFail.length
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) {
    if (missing.length > 0) console.log(`      label not printed by the smoke: ${missing.join('; ')}`)
    if (notGreenBefore.length > missing.length) console.log(`      already red without the injection: ${notGreenBefore.filter(name => !missing.includes(name)).join('; ')}`)
    if (flipped.length !== injection.mustFail.length) {
      const missed = injection.mustFail.filter(name => !flipped.includes(name) && !missing.includes(name))
      if (missed.length > 0) console.log(`      stayed green: ${missed.join('; ')}`)
    }
    failed += 1
  } else {
    console.log(`      caught by: ${flipped.join('; ')}`)
  }
}
console.log(failed === 0 ? 'all injections caught' : `${failed} injection(s) not caught`)
process.exitCode = failed === 0 ? 0 : 1
