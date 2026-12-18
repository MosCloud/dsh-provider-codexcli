#!/usr/bin/env node
/**
 * One gate for every change.
 *
 * Runs the whole verification stack in order and prints a single verdict:
 * typecheck, build, version guard, protocol/schema checks, the offline v0.1.1
 * store/ownership/coordinator/lifecycle probes, client render/injection checks,
 * fake-server probes, real CLI/model probes, package shape and fixture digests.
 *
 * Some later steps (model policy, thread filing and settings live) start the real
 * codex CLI or call a real model and may consume account quota; run the full gate
 * only with explicit live authorization. The offline subset must be named directly.
 *
 * Usage: `npm run verify` (add `--quiet` to print only the summary lines).
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const quiet = process.argv.includes('--quiet')
const tsc = join(root, 'node_modules/typescript/bin/tsc')

// Files more than one agent writes. A digest is taken before the steps run and compared
// after: it cannot catch a collision between two runs (that happened once), but it turns
// "someone wrote while the gate ran" into a failure instead of a surprise.
const DIGEST_TARGETS = ['client.js', 'probe/scripts/d0-client-render-smoke.mjs', 'probe/scripts/d0-inject-check.mjs']
const digestOf = file => createHash('sha256').update(readFileSync(join(root, file))).digest('hex').slice(0, 12)
const digestsAtStart = new Map(DIGEST_TARGETS.map(file => [file, digestOf(file)]))

/** One verification step. */
const steps = [
  {
    name: 'typecheck',
    command: process.execPath,
    args: [tsc, '--noEmit', '-p', 'tsconfig.json'],
  },
  {
    name: 'build',
    command: process.execPath,
    args: [tsc, '-p', 'tsconfig.build.json'],
  },
  {
    // The answer and the notifications share one write: subscribing after `turn/start`
    // answered lost every frame of a fast turn and sat out the idle budget instead.
    name: 'lost frame check',
    command: process.execPath,
    args: ['probe/scripts/p0-lost-frame-check.mjs'],
  },
  {
    // A blank field in the panel must mean "the default", not "the empty string": the
    // schema accepts '', and the runtime would then spawn that path on every request.
    name: 'locale check',
    command: process.execPath,
    args: ['scripts/check-locale.mjs'],
  },
  {
    name: 'empty config check',
    command: process.execPath,
    args: ['probe/scripts/i0-empty-config-check.mjs'],
  },
  {
    // The bundle patch states its own defaults; they drifted from the schema once already,
    // shipping a ten-minute window and an eight-thread pool while the docs said 60/32.
    name: 'factory defaults match the schema',
    command: process.execPath,
    args: ['scripts/check-defaults.mjs'],
  },
  {
    // `lib/` is tracked so a linked checkout works without a build; this is what keeps the
    // tracked output honest, and it has to run after `build`.
    name: 'built output is current',
    command: process.execPath,
    args: ['scripts/check-lib-current.mjs'],
  },
  {
    // The classic browser client embeds the tested settings runtime at build
    // time; verify checks source/runtime drift without rewriting client.js.
    name: 'embedded settings runtime',
    command: process.execPath,
    args: ['scripts/check-client-runtime.mjs'],
  },
  {
    name: 'version guard',
    command: process.execPath,
    args: ['scripts/check-versions.mjs'],
  },
  {
    // The committed Codex v2 schema is the protocol authority (pinned by
    // probe/codex-schema.anchor.json). This checks representative
    // request/notification/policy payloads and negative shapes; the active probes
    // also validate their outgoing requests and emitted fixtures.
    name: 'codex schema check',
    command: process.execPath,
    args: ['scripts/check-codex-schema.mjs'],
  },
  {
    // Offline protocol observations/fixtures from the v0.1.1 Step 1 contract.
    name: 'v0.1.1 protocol contract check',
    command: process.execPath,
    args: ['probe/scripts/v011-protocol-contract-check.mjs'],
  },
  {
    // Upgrade tooling is only useful if it still runs. These checks import the
    // entry points and exercise 9b's synthetic self-test without starting a real
    // CLI or consuming model quota.
    name: 'upgrade probe self-test',
    command: process.execPath,
    args: ['scripts/check-upgrade-tools.mjs'],
  },
  {
    name: 'client render smoke',
    command: process.execPath,
    args: ['probe/scripts/d0-client-render-smoke.mjs'],
  },
  {
    // Real ReactDOM/jsdom mount of the v0.2.3 Flat Ledger section over the
    // embedded runtime; no real profile, CLI or model is touched.
    name: 'v0.2.3 real React settings component',
    command: process.execPath,
    args: ['probe/scripts/v023-ui-react-check.mjs'],
  },
  {
    // Stage 2c integration over gateway-shaped remote faces, shared storage and
    // a shared Web Locks manager standing in for two tabs; no real profile/CLI.
    name: 'v0.2.3 settings integration',
    command: process.execPath,
    args: ['probe/scripts/v023-settings-integration-check.mjs'],
  },
  {
    // Catalogue refresh generation and bounded cold start over a fake server;
    // no real CLI/model is started.
    name: 'v0.2.3 catalogue refresh',
    command: process.execPath,
    args: ['probe/scripts/v023-catalog-refresh-check.mjs'],
  },
  {
    // Auxiliary/sessionless requests stay outside bindings, pool slots and display
    // management; fake server only.
    name: 'v0.1.1 auxiliary ownership check',
    command: process.execPath,
    args: ['probe/scripts/v011-aux-ownership-check.mjs'],
  },
  {
    // Durable binding/placement CAS, exact ack, journal ownership and recovery.
    name: 'v0.1.1 store contract check',
    command: process.execPath,
    args: ['probe/scripts/v011-store-contract-check.mjs'],
  },
  {
    // Shared session gate, generation/recovery protection and clean registry.
    name: 'v0.1.1 execution coordinator check',
    command: process.execPath,
    args: ['probe/scripts/v011-execution-coordinator-check.mjs'],
  },
  {
    // Projected context, per-turn environment, dynamic runtime/time boundaries,
    // input classification, helper read-only and v3 binding migration.
    name: 'v0.1.2 context projection check',
    command: process.execPath,
    args: ['probe/scripts/v012-context-projection-check.mjs'],
  },
  {
    name: 'v0.2 agent route check',
    command: process.execPath,
    args: ['probe/scripts/v020-agent-route-check.mjs'],
  },
  {
    name: 'v0.2 agent answer check',
    command: process.execPath,
    args: ['probe/scripts/v020-agent-answer-check.mjs'],
  },
  {
    name: 'v0.2 agent activity check',
    command: process.execPath,
    args: ['probe/scripts/v020-agent-activity-check.mjs'],
  },
  {
    // Real DSH runtime + fake Codex/parent backend: no model inference.
    name: 'v0.2 agent integration check',
    command: process.execPath,
    args: ['probe/scripts/v020-agent-integration-check.mjs'],
  },
  {
    name: 'v0.2 agent UI check',
    command: process.execPath,
    args: ['probe/scripts/v020-agent-ui-check.mjs'],
  },
  {
    // H staging, committed-only promote/retire, journal barriers, scope/user
    // takeover protection and no automatic delete/archive; fake server only.
    name: 'v0.1.1 display lifecycle check',
    command: process.execPath,
    args: ['probe/scripts/v011-display-lifecycle-check.mjs'],
  },
  {
    name: 'model policy check',
    command: process.execPath,
    args: ['probe/scripts/e0-model-policy-check.mjs'],
  },
  {
    // Which text a thread receives, driven against a fake child: the paths that
    // produced a lone "." without a real app-server are all here.
    name: 'turn input check',
    command: process.execPath,
    args: ['probe/scripts/f0-turn-input-check.mjs'],
  },
  {
    // One DSH session must stay one codex thread: the assertions read what the adapter
    // actually put on the wire, so a resume that "worked" with the wrong payload fails.
    name: 'resume binding check',
    command: process.execPath,
    args: ['probe/scripts/9c-resume-binding-check.mjs'],
  },
  {
    // Bindings must outlive the process, and a restored counter must be corrected against
    // the thread rather than trusted: a wrong count silently duplicates history.
    name: 'binding persistence check',
    command: process.execPath,
    args: ['probe/scripts/9d-binding-persistence-check.mjs'],
  },
  {
    // The reader's file policy and working directory must reach the CLI: a hardcoded
    // read-only policy and a deployment directory silently overrode both.
    name: 'session surface check',
    command: process.execPath,
    args: ['probe/scripts/9e-session-surface-check.mjs'],
  },
  {
    // Reads the CLI's own state database: a `{}` reply means the call was accepted, not
    // that the row changed. This is what proves the threads land in their group.
    name: 'thread filing check',
    command: process.execPath,
    args: ['probe/scripts/9a-thread-filing-check.mjs'],
  },
  {
    // Baseline green *and* every planted defect caught: an assertion that never fails is
    // not an assertion. This one re-runs the client suite five times, so it is the slowest
    // step in the gate on purpose.
    name: 'client injection check',
    command: process.execPath,
    args: ['probe/scripts/d0-inject-check.mjs'],
  },
  {
    // One control call that never answers must not park a turn.
    name: 'rpc deadline check',
    command: process.execPath,
    args: ['probe/scripts/h0-rpc-deadline-check.mjs'],
  },
  {
    // The two settings that used to need a reload, exercised without one. This one
    // starts a real child, so it costs a few seconds.
    name: 'settings live check',
    command: process.execPath,
    args: ['probe/scripts/g0-settings-live-check.mjs'],
  },
]

const results = []
for (const step of steps) {
  const started = Date.now()
  const result = spawnSync(step.command, step.args, {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
  })
  const elapsed = Date.now() - started
  const ok = result.status === 0
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  results.push({ name: step.name, ok, elapsed, output })

  if (!quiet || !ok) {
    const head = ok ? 'PASS' : 'FAIL'
    console.log(`\n=== ${head}  ${step.name}  (${elapsed} ms) ===`)
    const trimmed = output.trim()
    if (trimmed.length > 0) {
      const lines = trimmed.split('\n')
      // Keep failure output whole; keep success output short.
      const shown = ok
        ? lines.filter(line => /PASS|ALL|render OK|version guard ok|type-surface verified|runtime baseline differs|^\s{2}[^ ]+\/(?:lib|src)\/|visible text|form fields|form fields present/.test(line))
        : lines
      console.log(shown.slice(0, 40).join('\n'))
    }
  }
}

// Deleted configuration names must not come back. The list is maintained by hand
// on purpose: adding a name here is the reminder to sweep the fixtures too, and a
// derived list would confuse adapter options with plugin config.
const REMOVED_NAMES = ['preferredEffort', 'holdSettleMs', 'hiddenModels', 'knownModels', 'syncLeftOpen']
// The shipped detail document is a reader-facing surface, so a removed setting name
// must not linger there either.
const SWEEP_TARGETS = ['client.js', 'cordis.patch.yml', 'src', 'probe/scripts', 'docs/DETAIL.md']
{
  const started = Date.now()
  const hits = []
  const walk = target => {
    const resolved = join(root, target)
    const stat = statSync(resolved, { throwIfNoEntry: false })
    if (stat === undefined) return
    if (stat.isDirectory()) {
      for (const entry of readdirSync(resolved)) walk(join(target, entry))
      return
    }
    if (!/\.(js|mjs|ts|yml|md)$/.test(target)) return
    const body = readFileSync(resolved, 'utf8')
    for (const name of REMOVED_NAMES) {
      if (body.includes(name)) hits.push(`${target}: ${name}`)
    }
  }
  for (const target of SWEEP_TARGETS) walk(target)
  const ok = hits.length === 0
  results.push({ name: 'removed-name sweep', ok, elapsed: Date.now() - started, output: hits.join('\n') })
  if (!quiet || !ok) {
    console.log(`\n=== ${ok ? 'PASS' : 'FAIL'}  removed-name sweep  (${Date.now() - started} ms) ===`)
    console.log(ok ? `no removed names in ${SWEEP_TARGETS.join(', ')}` : hits.join('\n'))
  }
}

// What actually ships. Two shipped mistakes motivated this step: 38 files of
// internal review material riding along with the plugin, and a `meta.detail`
// pointing at a document the tarball no longer contained (a linked checkout does
// not apply `files`, so only a packed install shows it).
//
// The allowed list is the check, not a list of forbidden paths: a new directory
// anyone adds to `files` has to be argued for here. The packed manifest is read
// because `files` states intent, and intent is not what gets installed.
const ALLOWED_SHIPPING = [
  /^lib\/[^/]+\.js$/,
  /^locale\/[^/]+\.json$/,
  /^(?:client\.js|cordis\.patch\.yml|icon\.svg|package\.json)$/,
  // The detail document is the one file under docs/ the plugin manager reads.
  /^docs\/DETAIL\.md$/,
  // A packed install carries no git history, so this is the only place a reader of the
  // tarball can see what changed between versions.
  /^docs\/CHANGELOG\.md$/,
  // The one maintenance script a reader is meant to run themselves: it moves threads
  // this plugin created before grouping existed into their group. Dry run by default.
  /^scripts\/file-existing-threads\.mjs$/,
  // The maintenance counterpart: removes the threads a development run left behind.
  /^scripts\/purge-probe-threads\.mjs$/,
  // npm includes README and the licence files regardless of `files`; measured, not
  // assumed. The changelog is NOT in this group — it lives under docs/ and is declared
  // above, so that every shipped path still has to be argued for. A NOTICE or AUTHORS
  // file is deliberately absent for the same reason.
  /^(?:README|LICENSE|LICENCE)(?:\.[^/]*)?$/i,
]
{
  const started = Date.now()
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const packed = spawnSync(npm, ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8' })
  let ok = false
  let output
  try {
    // A failing npm still writes something to stdout; refuse to read it.
    if (packed.status !== 0) throw new Error(`npm pack exited ${packed.status}: ${(packed.stderr ?? '').trim().split('\n')[0]}`)
    const manifest = Object.values(JSON.parse(packed.stdout ?? '{}'))[0]
    const paths = (manifest?.files ?? []).map(file => file.path)
    const unlisted = paths.filter(path => !ALLOWED_SHIPPING.some(pattern => pattern.test(path)))
    const required = ['client.js', 'cordis.patch.yml', 'icon.svg', 'package.json']
    const missing = required.filter(name => !paths.includes(name))
    const shapes = [
      paths.some(path => path.startsWith('lib/') && path.endsWith('.js')),
      paths.some(path => path.startsWith('locale/') && path.endsWith('.json')),
    ]
    // Every locale advertises a detail document; the installed tarball has to
    // contain exactly the file it names, or the plugin page shows a failure.
    const detail = []
    for (const name of readdirSync(join(root, 'locale')).sort()) {
      if (!name.endsWith('.json')) continue
      const meta = JSON.parse(readFileSync(join(root, 'locale', name), 'utf8'))?.meta ?? {}
      if (typeof meta.detail === 'string' && meta.detail.length > 0) detail.push(meta.detail)
    }
    const unreachable = [...new Set(detail)].filter(path => !paths.includes(path))
    // Present but empty renders an equally blank detail page, which the existence
    // check alone would call healthy.
    const emptyDetail = [...new Set(detail)].filter(path => {
      const stat = statSync(join(root, path), { throwIfNoEntry: false })
      return stat !== undefined && stat.isFile() && stat.size === 0
    })
    ok = paths.length > 0 && unlisted.length === 0 && missing.length === 0
      && shapes.every(Boolean) && unreachable.length === 0 && emptyDetail.length === 0
    output = [
      `shipped files are all accounted for: ${unlisted.length === 0} (${paths.length} files, `
        + `${Math.round((manifest?.size ?? 0) / 1024)} kB)`,
      unlisted.length === 0 ? '' : `  ships unlisted: ${unlisted.join(', ')}`,
      missing.length === 0 ? '' : `  missing: ${missing.join(', ')}`,
      shapes.every(Boolean) ? '' : '  lib/*.js or locale/*.json is missing',
      unreachable.length === 0
        ? `meta.detail ships in the tarball: ${detail.length > 0} (${[...new Set(detail)].join(', ') || 'none declared'})`
        : `  meta.detail points at a file the tarball lacks: ${unreachable.join(', ')}`,
      emptyDetail.length === 0 ? '' : `  meta.detail is empty: ${emptyDetail.join(', ')}`,
    ].filter(Boolean).join('\n')
  } catch (error) {
    output = `FAIL: could not read the pack manifest (${error instanceof Error ? error.message : String(error)})`
  }
  results.push({ name: 'package shape', ok, elapsed: Date.now() - started, output })
  if (!quiet || !ok) {
    console.log(`\n=== ${ok ? 'PASS' : 'FAIL'}  package shape  (${Date.now() - started} ms) ===`)
    console.log(output)
  }
}

// Print the digests of the shared fixtures: two agents edited these files in the same
// minute once, and a full-file copy silently replaced the other's work. A printed hash
// makes "who overwrote whom" visible instead of archaeological.
{
  const lines = []
  const moved = []
  for (const target of DIGEST_TARGETS) {
    let digest = 'missing'
    try {
      digest = digestOf(target)
    } catch { /* reported as missing */ }
    // Both ends are printed: after a collision, "where this run started" is the first
    // thing anybody wants, and printing only the end loses it.
    lines.push(`${target.padEnd(42)} ${String(digestsAtStart.get(target) ?? 'missing').padEnd(14)} -> ${digest}`)
    if (digestsAtStart.get(target) !== digest) moved.push(target)
  }
  const ok = moved.length === 0
  results.push({
    name: 'fixture digests',
    ok,
    elapsed: 0,
    output: lines.join('\n') + (ok ? '' : `\n  changed while the gate ran: ${moved.join(', ')}`),
  })
  // Printed even with --quiet: automation is exactly when a silent overwrite hurts most.
  {
    console.log(`\n=== ${ok ? 'PASS' : 'FAIL'}  fixture digests  (0 ms) ===`)
    console.log(lines.join('\n'))
    if (!ok) console.log(`  changed while the gate ran: ${moved.join(', ')}`)
  }
}

const failed = results.filter(item => !item.ok)
console.log('\n──────── verify summary ────────')
for (const item of results) {
  console.log(`${item.ok ? '✅' : '❌'}  ${item.name.padEnd(22)} ${String(item.elapsed).padStart(6)} ms`)
}
console.log(failed.length === 0
  ? '\nALL PASS'
  : `\n${failed.length} STEP(S) FAILED: ${failed.map(item => item.name).join(', ')}`)

process.exitCode = failed.length === 0 ? 0 : 1
