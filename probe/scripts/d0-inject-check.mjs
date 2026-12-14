// Reverse validation for the client render smoke.
//
// The gate is only worth its runtime if each assertion fails when the behaviour it
// describes is removed. This script patches `client.js` in memory, runs the smoke
// against the copy with `D0_P32=1`, and requires the named scenarios to flip from
// PASS to FAIL. A stale anchor is reported as SKIP rather than passing quietly: the
// pattern moving is itself new information, because it means this check no longer
// points at the code it was written for.
//
// Usage: node probe/scripts/d0-inject-check.mjs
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

/** Run the smoke; return the label → PASS/FAIL map and the raw output. */
function runSmoke(clientFile) {
  const result = spawnSync(process.execPath, [smokePath], {
    env: { ...process.env, D0_P32: '1', D0_CLIENT: clientFile },
    encoding: 'utf8',
  })
  const out = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const outcomes = new Map()
  for (const line of out.split('\n')) {
    const match = /^(PASS|FAIL) {2}(.+)$/.exec(line)
    if (match !== null) outcomes.set(match[2], match[1])
  }
  return { outcomes, out, status: result.status }
}

/** Replace one exact anchor; `undefined` means the anchor is gone. */
function replaceOnce(text, needle, replacement) {
  if (!text.includes(needle)) return undefined
  return text.replace(needle, replacement)
}

const injections = [
  {
    name: 'write-back carries a foreign selection',
    why: 'the message and the write-back shape stay intact, only the value is wrong',
    mustFail: ['P3-2 control: a quiet refresh writes the saved selection back once'],
    apply: text => {
      // The write-back now carries the revision it was decided against, so the anchor is the
      // op itself rather than the closing bracket of a two-argument call.
      // Both writes carry a revision argument now, so the anchor is the fenced call itself.
      let out = replaceOnce(text, "value: restore }],\n                entry.revision,", "value: ['gpt-6.1-terra'] }],\n                entry.revision,")
      if (out === undefined) return undefined
      out = replaceOnce(out, "value: restore }], liveRevision)", "value: ['gpt-6.1-terra'] }], liveRevision)")
      return out
    },
  },
  {
    name: 'tone no longer follows the outcome',
    why: 'one colour for every ending, exactly what a message-only assertion cannot see',
    mustFail: ['another writer during the refresh keeps its selection'],
    apply: text => replaceOnce(text, 'const tone = observed === undefined ||', 'const tone = true ||'),
  },
  {
    name: 'the lift loses its revision fence',
    why: 'a fenced and an unfenced lift differ only in the revision they carry',
    mustFail: ['P3-2 control: a quiet refresh writes the saved selection back once'],
    apply: text => replaceOnce(
      text,
      "            { op: 'set', path: ['refreshToken'], value: liftToken },\n          ], snapshot.revision)",
      "            { op: 'set', path: ['refreshToken'], value: liftToken },\n          ])",
    ),
  },
  {
    name: 'the lift is split into two writes',
    why: 'a failure between the two calls leaves models: [] persisted with no restore',
    mustFail: ['P3-2 control: a quiet refresh writes the saved selection back once'],
    apply: text => replaceOnce(
      text,
      "            { op: 'set', path: ['refreshToken'], value: liftToken },\n          ], snapshot.revision)",
      "            ], snapshot.revision)\n          await settings.mutate(snapshot.ns, [{ op: 'set', path: ['refreshToken'], value: liftToken }])",
    ),
  },
  {
    name: 'the write-back goes back through the retrying helper',
    why: 'the fence only holds if the write carries the revision the decision was made on',
    // The seam is guarded by the scenario that actually ships, under its shipping label.
    mustFail: ['S1 a write that clashes with a newer selection does not land'],
    apply: text => replaceOnce(
      text,
      "              const write = await settings.mutate(\n                snapshot.ns,\n                [{ op: 'set', path: ['models'], value: restore }],\n                entry.revision,\n              )",
      "              const write = await mutate([{ op: 'set', path: ['models'], value: restore }])",
    ),
  },
  {
    name: 'a refused restore reports itself as a restore',
    why: 'the ordering inside syncReport: the conflict branch must not outrank the write result',
    mustFail: ['E7 a refused blind restore never claims the selection is back'],
    // The first condition is the one that reports a failed write; dropping it is exactly the
    // "a refused restore still claims to be a restore" regression.
    apply: text => replaceOnce(
      text,
      "      if (restored !== true && conflict !== 'kept') keys.push('syncRestoreFailed')",
      "      if (false) keys.push('syncRestoreFailed')",
    ),
  },
]

const baseline = runSmoke(clientPath)
if (baseline.outcomes.size === 0) {
  console.log('FAIL: the smoke printed no PASS/FAIL line at all')
  console.log(baseline.out.slice(-800))
  process.exit(1)
}
console.log(`baseline: ${[...baseline.outcomes.values()].filter(v => v === 'PASS').length} PASS, `
  + `${[...baseline.outcomes.values()].filter(v => v === 'FAIL').length} FAIL`)

let failed = 0
for (const injection of injections) {
  const patched = injection.apply(source)
  const label = `inject: ${injection.name}`
  if (patched === undefined) {
    console.log(`SKIP  ${label}`)
    console.log(`      anchor gone: ${injection.why}`)
    failed += 1
    continue
  }
  const file = join(workdir, `${injection.name.replace(/[^a-z0-9]+/gi, '-')}.js`)
  writeFileSync(file, patched)
  const run = runSmoke(file)
  // A label the smoke never printed and a label that is already failing are different
  // mistakes: the first means this check points at a scenario that was renamed or removed,
  // the second means it points at one that does not pass yet. Reporting both as "already
  // red" hides a broken pointer behind a plausible sentence.
  const missing = injection.mustFail.filter(name => !baseline.outcomes.has(name))
  const notGreenBefore = injection.mustFail.filter(name => baseline.outcomes.get(name) !== 'PASS')
  const flipped = injection.mustFail.filter(name => run.outcomes.get(name) === 'FAIL')
  const ok = missing.length === 0 && notGreenBefore.length === 0 && flipped.length === injection.mustFail.length
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) {
    if (missing.length > 0) {
      console.log(`      label not printed by the smoke: ${missing.join('; ')}`)
      console.log('      means the scenario was renamed or removed; fix mustFail, not the smoke')
    }
    if (notGreenBefore.length > missing.length) {
      console.log(`      already red without the injection: ${notGreenBefore.filter(name => !missing.includes(name)).join('; ')}`)
    }
    if (flipped.length !== injection.mustFail.length) {
      const missed = injection.mustFail.filter(name => !flipped.includes(name) && !missing.includes(name))
      if (missed.length > 0) {
        console.log(`      stayed green: ${missed.join('; ')}`)
        console.log('      means the assertion does not read this behaviour')
      }
    }
    failed += 1
  } else {
    console.log(`      caught by: ${flipped.join('; ')}`)
  }
}

console.log(failed === 0 ? 'all injections caught' : `${failed} injection(s) not caught`)
if (failed > 0) process.exitCode = 1
