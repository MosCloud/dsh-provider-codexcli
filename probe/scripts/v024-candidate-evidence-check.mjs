#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const repo = process.cwd(); const T = mkdtempSync(join(tmpdir(), 'v024-candidate-evidence-'))
const git = (cwd, args, options = {}) => spawnSync('git', args, { cwd, encoding: 'utf8', ...options })
const outputFiles = dir => existsSync(dir) ? readdirSync(dir, { recursive: true }).filter(x => typeof x === 'string') : []
const tgzOf = out => { const files = outputFiles(join(out, 'package')).filter(x => x.endsWith('.tgz')); return files.length === 1 ? join(out, 'package', files[0]) : undefined }
const evidenceOf = out => existsSync(join(out, 'candidate.json')) ? JSON.parse(readFileSync(join(out, 'candidate.json'), 'utf8')) : undefined
try {
  // Independent temporary checkouts of committed HEAD, with deterministic Git configs.
  const makeCheckout = (name, configs) => {
    const dir = join(T, name); mkdirSync(dir)
    if (git(T, ['init', '-q', dir]).status !== 0) throw new Error(`cannot initialize ${name}`)
    for (const [key, value] of Object.entries(configs)) { const set = git(dir, ['config', key, value]); if (set.status !== 0) throw new Error(`cannot configure ${name} ${key}: ${set.stderr}`) }
    const fetched = git(dir, ['fetch', '-q', '--no-tags', repo, 'HEAD']); if (fetched.status !== 0) throw new Error(`cannot fetch HEAD for ${name}: ${fetched.stderr}`)
    const checked = git(dir, ['checkout', '-q', 'FETCH_HEAD']); if (checked.status !== 0) throw new Error(`cannot checkout HEAD for ${name}: ${checked.stderr}`)
    const sha = git(dir, ['rev-parse', 'HEAD']).stdout.trim()
    symlinkSync(realpathSync(join(repo, 'node_modules')), join(dir, 'node_modules'), 'dir')
    appendFileSync(join(dir, '.git/info/exclude'), '\nnode_modules\n')
    const run = (out, env = process.env) => spawnSync(process.execPath, [join(dir, 'scripts/candidate-evidence.mjs'), '--expected-sha', sha, '--output-dir', out], { cwd: dir, encoding: 'utf8', env, timeout: 240_000 })
    return { dir, sha, run }
  }
  const assertRefused = (label, result, out) => {
    check(result.status !== 0 && /CANDIDATE BUILD FAIL/.test(result.stderr) && !/CANDIDATE BUILD PASS/.test(result.stdout) && !outputFiles(join(out, 'package')).some(x => /\.tgz$/.test(x)), label, `rc=${result.status} ${String(result.stderr).trim().slice(-220)}`)
  }
  const clone = makeCheckout('clone-lf', { 'core.autocrlf': 'false', 'core.eol': 'lf' }); const sha = clone.sha
  // 1. Clean LF candidate build: actual tgz must match the recorded digest and the exact committed HEAD bytes.
  const cleanOut = join(T, 'out-clean'); const clean = clone.run(cleanOut)
  const cleanEvidence = evidenceOf(cleanOut)
  const tgz = tgzOf(cleanOut)
  const actualTgzSha = tgz === undefined ? undefined : createHash('sha256').update(readFileSync(tgz)).digest('hex')
  const cleanTgzBytes = tgz === undefined ? undefined : statSync(tgz).size
  const headClient = spawnSync('git', ['-C', clone.dir, 'show', 'HEAD:client.js'], { encoding: 'buffer' })
  const packagedClient = tgz === undefined ? { status: 1 } : spawnSync('tar', ['-xOzf', tgz, 'package/client.js'], { encoding: 'buffer' })
  const shaBound = tgz !== undefined && headClient.status === 0 && packagedClient.status === 0 && Buffer.compare(headClient.stdout, packagedClient.stdout) === 0
  check(clean.status === 0 && /CANDIDATE BUILD PASS/.test(clean.stdout) && cleanEvidence?.candidateBuildStatus === 'CANDIDATE BUILD PASS' && cleanEvidence?.actualSha === sha && cleanEvidence?.expectedSha === sha && actualTgzSha !== undefined && cleanEvidence?.package?.tgzSha256 === actualTgzSha && cleanEvidence?.package?.tgzBytes === cleanTgzBytes && shaBound, 'clean LF candidate build passes, reported SHA/tgz bytes/SHA-256 match real files, and packaged client.js equals HEAD blob', JSON.stringify({ rc: clean.status, tgz: actualTgzSha, reported: cleanEvidence?.package?.tgzSha256, shaBound }))
  // 2. Untracked file in working tree must fail before build/pack.
  writeFileSync(join(clone.dir, 'untracked-fixture.txt'), 'untracked\n')
  const untrackedOut = join(T, 'out-untracked'); const untracked = clone.run(untrackedOut)
  assertRefused('untracked working-tree file is refused without packaging', untracked, untrackedOut)
  rmSync(join(clone.dir, 'untracked-fixture.txt'), { force: true })
  // 3. skip-worktree hidden modification of client.js must be refused, including status being clean.
  git(clone.dir, ['update-index', '--skip-worktree', '--', 'client.js'])
  appendFileSync(join(clone.dir, 'client.js'), '\n/* hidden skip-worktree fixture */\n')
  const skipStatus = git(clone.dir, ['status', '--porcelain', '--untracked-files=all']).stdout.trim()
  const skipOut = join(T, 'out-skip'); const skip = clone.run(skipOut)
  check(skipStatus === '', 'skip-worktree fixture keeps git status clean (precondition for hidden-index regression)', skipStatus)
  assertRefused('skip-worktree hidden client.js modification is refused without packaging', skip, skipOut)
  git(clone.dir, ['update-index', '--no-skip-worktree', '--', 'client.js']); git(clone.dir, ['checkout', '--', 'client.js'])
  // 4. assume-unchanged hidden modification of client.js must be refused.
  git(clone.dir, ['update-index', '--assume-unchanged', '--', 'client.js'])
  appendFileSync(join(clone.dir, 'client.js'), '\n/* hidden assume-unchanged fixture */\n')
  const assumeStatus = git(clone.dir, ['status', '--porcelain', '--untracked-files=all']).stdout.trim()
  const assumeOut = join(T, 'out-assume'); const assume = clone.run(assumeOut)
  check(assumeStatus === '', 'assume-unchanged fixture keeps git status clean (precondition for hidden-index regression)', assumeStatus)
  assertRefused('assume-unchanged hidden client.js modification is refused without packaging', assume, assumeOut)
  git(clone.dir, ['update-index', '--no-assume-unchanged', '--', 'client.js']); git(clone.dir, ['checkout', '--', 'client.js'])

  // 5. A clean checkout configured with core.autocrlf=true/core.eol=crlf must still pass and
  //    produce the same tarball as the LF checkout. This needs .gitattributes to pin LF.
  const crlf = makeCheckout('clone-crlf', { 'core.autocrlf': 'true', 'core.eol': 'crlf' })
  const crlfStatus = git(crlf.dir, ['status', '--porcelain', '--untracked-files=all']).stdout.trim()
  const crlfEol = git(crlf.dir, ['ls-files', '--eol']).stdout.split('\n').filter(Boolean)
  const crlfConverted = crlfEol.filter(line => /\bw\/crlf\b/.test(line))
  check(crlfStatus === '' && crlfConverted.length === 0, 'CRLF checkout is clean and .gitattributes pins every tracked text file to LF (no w/crlf)', JSON.stringify({ status: crlfStatus, crlfConverted: crlfConverted.slice(0, 3), count: crlfConverted.length }))
  const crlfOut = join(T, 'out-crlf-clean'); const crlfClean = crlf.run(crlfOut); const crlfEvidence = evidenceOf(crlfOut)
  const crlfTgz = tgzOf(crlfOut)
  const crlfTgzSha = crlfTgz === undefined ? undefined : createHash('sha256').update(readFileSync(crlfTgz)).digest('hex')
  const crlfTgzBytes = crlfTgz === undefined ? undefined : statSync(crlfTgz).size
  check(crlfClean.status === 0 && /CANDIDATE BUILD PASS/.test(crlfClean.stdout) && crlfEvidence?.candidateBuildStatus === 'CANDIDATE BUILD PASS' && crlfEvidence?.actualSha === crlf.sha && crlf.sha === sha && crlfTgzSha !== undefined && crlfTgzSha === actualTgzSha && crlfTgzBytes === cleanTgzBytes && crlfEvidence?.package?.tgzSha256 === crlfTgzSha, 'CRLF clean checkout builds candidate PASS with identical tgz bytes/SHA-256 as LF checkout', JSON.stringify({ rc: crlfClean.status, lf: actualTgzSha, crlf: crlfTgzSha, bytes: crlfTgzBytes }))
  // 6. Hidden skip-worktree modification must also be refused under the CRLF checkout config.
  git(crlf.dir, ['update-index', '--skip-worktree', '--', 'client.js'])
  appendFileSync(join(crlf.dir, 'client.js'), '\n/* hidden CRLF checkout fixture */\n')
  const crlfSkipStatus = git(crlf.dir, ['status', '--porcelain', '--untracked-files=all']).stdout.trim()
  const crlfSkipOut = join(T, 'out-crlf-skip'); const crlfSkip = crlf.run(crlfSkipOut)
  check(crlfSkipStatus === '', 'CRLF skip-worktree fixture keeps git status clean (precondition)', crlfSkipStatus)
  assertRefused('CRLF checkout hidden skip-worktree modification is refused without packaging', crlfSkip, crlfSkipOut)
  git(crlf.dir, ['update-index', '--no-skip-worktree', '--', 'client.js']); git(crlf.dir, ['checkout', '--', 'client.js'])
  // 7. Real content tamper of a tracked file must be refused.
  appendFileSync(join(crlf.dir, 'docs/DETAIL.md'), '\n<!-- real tamper fixture -->\n')
  const tamperStatus = git(crlf.dir, ['status', '--porcelain', '--untracked-files=all']).stdout.trim()
  const tamperOut = join(T, 'out-real-tamper'); const tamper = crlf.run(tamperOut)
  check(/^M docs\/DETAIL\.md$/m.test(tamperStatus), 'real content tamper is visible as modified', tamperStatus)
  assertRefused('real tracked-file content tamper is refused without packaging', tamper, tamperOut)
  git(crlf.dir, ['checkout', '--', 'docs/DETAIL.md'])
  // 8. A CRLF-only rewrite of a file pinned to LF is tamper, not a legitimate checkout conversion.
  const readme = join(crlf.dir, 'README.md'); const readmeOriginal = readFileSync(readme)
  writeFileSync(readme, Buffer.from(readmeOriginal.toString('utf8').replace(/\r?\n/g, '\r\n')))
  const rewriteStatus = git(crlf.dir, ['status', '--porcelain', '--untracked-files=all']).stdout.trim()
  const rewriteOut = join(T, 'out-crlf-tamper'); const rewrite = crlf.run(rewriteOut)
  check(/^M README\.md$/m.test(rewriteStatus), 'CRLF-only rewrite of a pinned LF file is visible as modified', rewriteStatus)
  assertRefused('CRLF-only rewrite of a pinned LF release file is refused as tamper', rewrite, rewriteOut)
  git(crlf.dir, ['checkout', '--', 'README.md'])
  // 9. Packaged tracked-file byte tamper must be caught after npm pack, even when status was clean pre-pack.
  const npmPath = spawnSync('which', ['npm'], { encoding: 'utf8' }).stdout.trim()
  if (npmPath === '') throw new Error('cannot locate npm for tarball tamper fixture')
  const shimDir = join(T, 'npm-shim'); mkdirSync(shimDir, { recursive: true }); const shim = join(shimDir, 'npm')
  writeFileSync(shim, `#!/bin/sh\nif [ "$1" = "pack" ]; then printf '\\n<!-- tgz tamper fixture -->\\n' >> "$PWD/README.md"; fi\nexec ${JSON.stringify(npmPath)} "$@"\n`); chmodSync(shim, 0o755)
  const tgzTamperOut = join(T, 'out-tgz-tamper'); const tgzTamper = crlf.run(tgzTamperOut, { ...process.env, PATH: `${shimDir}:${process.env.PATH ?? ''}` })
  const tgzTamperEvidence = evidenceOf(tgzTamperOut)
  const tgzTamperStage = tgzTamperEvidence?.stages?.find(stage => stage.id === 'actual-npm-pack-and-tarball-check')
  check(tgzTamper.status !== 0 && /CANDIDATE BUILD FAIL/.test(tgzTamper.stderr) && /packaged tracked file differs from HEAD blob: package\/README\.md/.test(tgzTamper.stderr) && !/CANDIDATE BUILD PASS/.test(tgzTamper.stdout) && tgzTamperEvidence?.candidateBuildStatus === 'FAIL' && tgzTamperStage?.status === 'FAIL', 'packaged tracked-file byte tamper is refused at tarball verification', `rc=${tgzTamper.status} ${String(tgzTamper.stderr).trim().slice(-220)}`)
  git(crlf.dir, ['checkout', '--', 'README.md'])
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
