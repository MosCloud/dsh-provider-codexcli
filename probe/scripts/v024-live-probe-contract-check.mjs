#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseLiveProbeArgs, resolveExplicitLiveSource, resolveExplicitCodexBin, resolveApprovedAuthMaterial, preflightLiveStart, PreflightError } from './lib/live-probe-contract.mjs'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const err = fn => { try { fn(); return 'no-error' } catch (e) { return e instanceof PreflightError ? e.message : `unexpected:${e}` } }
const T = mkdtempSync(join(tmpdir(), 'v024-live-contract-'))
try {
  check(parseLiveProbeArgs(['--help']).help === true, 'help is recognized')
  check(parseLiveProbeArgs(['--live', '--authorized-by', 'owner', '--budget-turns', '3']).budgetTurns === 3, 'explicit live/auth/budget parses')
  check(/explicit --live/.test(err(() => parseLiveProbeArgs([]))), 'implicit environment-only authorization is not accepted')
  check(/positive safe decimal/.test(err(() => parseLiveProbeArgs(['--live', '--authorized-by', 'a', '--budget-turns', '0']))), 'zero budget rejected')
  check(/positive safe decimal/.test(err(() => parseLiveProbeArgs(['--live', '--authorized-by', 'a', '--budget-turns', '1.5']))), 'fractional budget rejected')
  check(/non-empty approval source/.test(err(() => parseLiveProbeArgs(['--live', '--authorized-by', '  ', '--budget-turns', '1']))), 'blank approval source rejected')
  check(/requires an explicit --model/.test(err(() => parseLiveProbeArgs(['--live', '--authorized-by', 'a', '--budget-turns', '1'], { allowModel: true }))), '9a requires explicit model')
  check(/invalid argument: --model/.test(err(() => parseLiveProbeArgs(['--live', '--authorized-by', 'a', '--budget-turns', '1', '--model', 'm']))), 'g0 rejects model option')
  for (const [label, env, pattern] of [
    ['missing source env', {}, /DSH_CODEXCLI_PROBE_SOURCE_HOME is required/],
    ['relative source env', { DSH_CODEXCLI_PROBE_SOURCE_HOME: 'relative/dir' }, /must be an absolute/],
    ['missing source dir', { DSH_CODEXCLI_PROBE_SOURCE_HOME: join(T, 'missing') }, /does not exist/],
  ]) check(pattern.test(err(() => resolveExplicitLiveSource(env))), `source contract: ${label}`)
  const sourceA = join(T, 'source A'); const sourceB = join(T, 'source B'); mkdirSync(sourceA); mkdirSync(sourceB); writeFileSync(join(sourceA, 'sentinel'), 'keep'); writeFileSync(join(sourceA, 'auth.json'), '{"synthetic":true}\n'); writeFileSync(join(sourceB, 'sentinel'), 'keep')
  check(resolveExplicitLiveSource({ DSH_CODEXCLI_PROBE_SOURCE_HOME: sourceA }) === realpathSync(sourceA) && resolveExplicitLiveSource({ DSH_CODEXCLI_PROBE_SOURCE_HOME: sourceB }) === realpathSync(sourceB), 'explicit source A/B resolve only themselves')
  const emptySource = join(T, 'empty-source'); mkdirSync(emptySource); writeFileSync(join(emptySource, 'auth.json'), '')
  const linkSource = join(T, 'link-source'); mkdirSync(linkSource); symlinkSync(join(sourceA, 'auth.json'), join(linkSource, 'auth.json'))
  check(/missing login material/.test(err(() => resolveApprovedAuthMaterial(sourceB))), 'source without auth.json (uncopied material) refused')
  check(/is empty/.test(err(() => resolveApprovedAuthMaterial(emptySource))), 'empty auth.json refused without parsing credentials')
  check(/regular file/.test(err(() => resolveApprovedAuthMaterial(linkSource))), 'symlink auth.json refused at approved source')
  check(resolveApprovedAuthMaterial(sourceA) === join(sourceA, 'auth.json'), 'non-empty regular synthetic auth accepted')
  check(/CODEX_BIN is required/.test(err(() => resolveExplicitCodexBin({}))), 'CODEX_BIN missing rejected without PATH fallback')
  check(/must be an absolute/.test(err(() => resolveExplicitCodexBin({ CODEX_BIN: 'codex' }))), 'relative CODEX_BIN rejected without PATH fallback')
  const marker = join(T, 'cli-invoked'); const fakeCli = join(T, 'fake-cli.mjs')
  writeFileSync(fakeCli, `#!/usr/bin/env node\nimport { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, 'fake-cli-invoked')\nprocess.exit(0)\n`); chmodSync(fakeCli, 0o700)
  const nonexec = join(T, 'non-exec'); writeFileSync(nonexec, 'x'); chmodSync(nonexec, 0o600)
  check(resolveExplicitCodexBin({ CODEX_BIN: fakeCli }) === fakeCli, 'absolute executable CODEX_BIN accepted')
  check(/executable regular file/.test(err(() => resolveExplicitCodexBin({ CODEX_BIN: nonexec }))), 'non-executable CODEX_BIN rejected')
  const fakeBin = join(T, 'bin'); mkdirSync(fakeBin); symlinkSync(process.execPath, join(fakeBin, 'node')); symlinkSync('/usr/bin/which', join(fakeBin, 'which')); for (const tool of ['sqlite3', 'zstd']) { const f = join(fakeBin, tool); writeFileSync(f, '#!/bin/sh\nexit 0\n'); chmodSync(f, 0o700) }
  const envBase = { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, DSH_CODEXCLI_PROBE_SOURCE_HOME: sourceA, CODEX_BIN: fakeCli }
  const pre = preflightLiveStart(['--live', '--authorized-by', 'approval-1', '--budget-turns', '3', '--model', 'approved-model', '--effort', 'high'], { allowModel: true, tools: ['sqlite3', 'zstd'], env: envBase })
  check(pre.budgetTurns === 3 && pre.sourceHome === realpathSync(sourceA) && pre.codexBin === fakeCli && pre.model === 'approved-model' && pre.effort === 'high' && pre.tools.sqlite3 === join(fakeBin, 'sqlite3'), 'full preflight returns explicit model/effort/source/bin/tools', JSON.stringify(pre))
  const onlyWhich = join(T, 'only-which'); mkdirSync(onlyWhich); symlinkSync('/usr/bin/which', join(onlyWhich, 'which'))
  check(/required tool "sqlite3"/.test(err(() => preflightLiveStart(['--live', '--authorized-by', 'a', '--budget-turns', '1'], { tools: ['sqlite3'], env: { ...envBase, PATH: onlyWhich } }))), 'missing sqlite3 preflight refuses before root/CLI')
  check(/required tool locator "which"/.test(err(() => preflightLiveStart(['--live', '--authorized-by', 'a', '--budget-turns', '1'], { tools: ['sqlite3'], env: { ...envBase, PATH: '/nonexistent' } }))), 'missing which locator reports explicit tool/PATH diagnostic')
  const emptyTmp = join(T, 'tmp-empty'); mkdirSync(emptyTmp)
  const home = join(T, 'entry-home'); mkdirSync(home)
  // Deliberately minimal, isolated environment: never inherit the user's full process.env.
  const entryEnv = { PATH: `${fakeBin}:/usr/bin:/bin`, HOME: home, DSH_HOME: join(T, 'dsh-home'), CODEX_HOME: join(T, 'codex-home'), DSH_CODEXCLI_BINDINGS: join(T, 'bindings.json'), TMPDIR: emptyTmp, DSH_CODEXCLI_PROBE_SOURCE_HOME: sourceA, CODEX_BIN: fakeCli }
  const positive = spawnSync(fakeCli, [], { env: entryEnv, encoding: 'utf8' }); const positiveWrote = existsSync(marker) && readFileSync(marker, 'utf8') === 'fake-cli-invoked'
  rmSync(marker, { force: true })
  check(positive.status === 0 && positiveWrote && !existsSync(marker), 'fake CLI marker positive control uses exact isolated entryEnv (with fakeBin/node) and proves sentinel records real execution (then cleared)', JSON.stringify({status:positive.status,stderr:positive.stderr,positiveWrote}))
  const runEntry = (script, args, env = entryEnv) => spawnSync(process.execPath, [resolve('probe/scripts', script), ...args], { env, encoding: 'utf8' })
  const help = runEntry('9a-thread-filing-check.mjs', ['--help']); check(help.status === 0 && /Usage:/.test(help.stdout), '9a help exits 0')
  const noAuth = runEntry('9a-thread-filing-check.mjs', ['--live', '--budget-turns', '3', '--model', 'm', '--effort', 'low']); check(noAuth.status === 2 && /approval source/.test(noAuth.stderr), '9a missing authorization exits 2 before side effects')
  const noSource = runEntry('g0-settings-live-check.mjs', ['--live', '--authorized-by', 'a', '--budget-turns', '1'], { ...entryEnv, DSH_CODEXCLI_PROBE_SOURCE_HOME: '' }); check(noSource.status === 2 && /DSH_CODEXCLI_PROBE_SOURCE_HOME is required/.test(noSource.stderr), 'g0 missing explicit source exits 2 before root/CLI')
  const valid = runEntry('g0-settings-live-check.mjs', ['--live', '--authorized-by', 'approval-1', '--budget-turns', '3']); check(valid.status === 2 && /not enabled yet/.test(valid.stderr) && readdirSync(emptyTmp).length === 0 && !existsSync(marker) && readFileSync(join(sourceA, 'sentinel'), 'utf8') === 'keep', 'g0 passing preflight stays fail-closed: no root, no CLI, source untouched')
  const short = runEntry('9a-thread-filing-check.mjs', ['--live', '--authorized-by', 'approval-1', '--budget-turns', '2', '--model', 'approved-model', '--effort', 'high']); check(short.status === 2 && /budget-turns 3 or more/.test(short.stderr) && readdirSync(emptyTmp).length === 0 && !existsSync(marker), '9a requires at least three turn budget before creating root or running CLI')
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
