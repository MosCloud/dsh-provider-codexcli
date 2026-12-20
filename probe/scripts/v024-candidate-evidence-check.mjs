#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const repo = process.cwd(); const T = mkdtempSync(join(tmpdir(), 'v024-candidate-evidence-'))
const git = (cwd, args, options = {}) => spawnSync('git', args, { cwd, encoding: 'utf8', ...options })
const outputFiles = dir => existsSync(dir) ? readdirSync(dir, { recursive: true }).filter(x => typeof x === 'string') : []
try {
  const clone = join(T, 'clone'); mkdirSync(clone)
  if (git(T, ['init', '-q', clone]).status !== 0) throw new Error('cannot initialize temp candidate clone')
  const fetched = git(clone, ['fetch', '-q', '--no-tags', repo, 'HEAD']); if (fetched.status !== 0) throw new Error(`cannot fetch HEAD: ${fetched.stderr}`)
  const checked = git(clone, ['checkout', '-q', 'FETCH_HEAD']); if (checked.status !== 0) throw new Error(`cannot checkout HEAD: ${checked.stderr}`)
  const sha = git(clone, ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
  symlinkSync(realpathSync(join(repo, 'node_modules')), join(clone, 'node_modules'), 'dir')
  appendFileSync(join(clone, '.git/info/exclude'), '\nnode_modules\n')
  const run = out => spawnSync(process.execPath, [join(clone, 'scripts/candidate-evidence.mjs'), '--expected-sha', sha, '--output-dir', out], { cwd: clone, encoding: 'utf8', env: process.env, timeout: 240_000 })
  const assertRefused = (label, result, out) => {
    check(result.status !== 0 && /CANDIDATE BUILD FAIL/.test(result.stderr) && !/CANDIDATE BUILD PASS/.test(result.stdout) && !outputFiles(join(out, 'package')).some(x => /\.tgz$/.test(x)), label, `rc=${result.status} ${String(result.stderr).trim().slice(-220)}`)
  }
  // 1. Clean candidate build: actual tgz must match the recorded digest and the exact committed HEAD bytes.
  const cleanOut = join(T, 'out-clean'); const clean = run(cleanOut); const cleanLog = `${clean.stdout || ''}${clean.stderr || ''}`
  const cleanEvidence = existsSync(join(cleanOut, 'candidate.json')) ? JSON.parse(readFileSync(join(cleanOut, 'candidate.json'), 'utf8')) : undefined
  const tgzFiles = outputFiles(join(cleanOut, 'package')).filter(x => x.endsWith('.tgz'))
  const tgz = tgzFiles.length === 1 ? join(cleanOut, 'package', tgzFiles[0]) : undefined
  const actualTgzSha = tgz === undefined ? undefined : createHash('sha256').update(readFileSync(tgz)).digest('hex')
  const headClient = spawnSync('git', ['-C', clone, 'show', 'HEAD:client.js'], { encoding: 'buffer' })
  const packagedClient = tgz === undefined ? { status: 1 } : spawnSync('tar', ['-xOzf', tgz, 'package/client.js'], { encoding: 'buffer' })
  const shaBound = tgz !== undefined && headClient.status === 0 && packagedClient.status === 0 && Buffer.compare(headClient.stdout, packagedClient.stdout) === 0
  check(clean.status === 0 && /CANDIDATE BUILD PASS/.test(clean.stdout) && cleanEvidence?.candidateBuildStatus === 'CANDIDATE BUILD PASS' && cleanEvidence?.actualSha === sha && cleanEvidence?.expectedSha === sha && actualTgzSha !== undefined && cleanEvidence?.package?.tgzSha256 === actualTgzSha && cleanEvidence?.package?.tgzBytes === statSync(tgz).size && shaBound, 'clean candidate build passes, reported SHA/tgz bytes/SHA-256 match real files, and packaged client.js equals HEAD blob', JSON.stringify({ rc: clean.status, tgz: actualTgzSha, reported: cleanEvidence?.package?.tgzSha256, shaBound }))
  // 2. Untracked file in working tree must fail before build/pack.
  writeFileSync(join(clone, 'untracked-fixture.txt'), 'untracked\n')
  const untrackedOut = join(T, 'out-untracked'); const untracked = run(untrackedOut)
  assertRefused('untracked working-tree file is refused without packaging', untracked, untrackedOut)
  rmSync(join(clone, 'untracked-fixture.txt'), { force: true })
  // 3. skip-worktree hidden modification of client.js must be refused, including status being clean.
  git(clone, ['update-index', '--skip-worktree', '--', 'client.js'])
  appendFileSync(join(clone, 'client.js'), '\n/* hidden skip-worktree fixture */\n')
  const skipStatus = git(clone, ['status', '--porcelain', '--untracked-files=all']).stdout.trim()
  const skipOut = join(T, 'out-skip'); const skip = run(skipOut)
  check(skipStatus === '', 'skip-worktree fixture keeps git status clean (precondition for hidden-index regression)', skipStatus)
  assertRefused('skip-worktree hidden client.js modification is refused without packaging', skip, skipOut)
  git(clone, ['update-index', '--no-skip-worktree', '--', 'client.js']); git(clone, ['checkout', '--', 'client.js'])
  // 4. assume-unchanged hidden modification of client.js must be refused.
  git(clone, ['update-index', '--assume-unchanged', '--', 'client.js'])
  appendFileSync(join(clone, 'client.js'), '\n/* hidden assume-unchanged fixture */\n')
  const assumeStatus = git(clone, ['status', '--porcelain', '--untracked-files=all']).stdout.trim()
  const assumeOut = join(T, 'out-assume'); const assume = run(assumeOut)
  check(assumeStatus === '', 'assume-unchanged fixture keeps git status clean (precondition for hidden-index regression)', assumeStatus)
  assertRefused('assume-unchanged hidden client.js modification is refused without packaging', assume, assumeOut)
  git(clone, ['update-index', '--no-assume-unchanged', '--', 'client.js']); git(clone, ['checkout', '--', 'client.js'])
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
