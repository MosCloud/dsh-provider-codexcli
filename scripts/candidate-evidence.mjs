#!/usr/bin/env node
/** F5b candidate build evidence. Never repairs source/package; explicit clean Git SHA is required. */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { compileIndependentLib, buildExpectedShipping, packAndCheck } from './lib/package-shape.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pathSep = process.platform === 'win32' ? '\\' : '/'
function parse(argv) {
  const map = new Map()
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]; if (!['--expected-sha', '--output-dir'].includes(a)) throw new Error(`unknown argument: ${a}`)
    if (map.has(a)) throw new Error(`duplicate ${a}`); const v = argv[i + 1]; if (typeof v !== 'string' || v.startsWith('--')) throw new Error(`${a} requires a value`); map.set(a, v); i += 1
  }
  const sha = map.get('--expected-sha'); const out = map.get('--output-dir')
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/i.test(sha)) throw new Error('--expected-sha requires a full 40-hex commit SHA')
  if (typeof out !== 'string' || out.length === 0 || !isAbsolute(out)) throw new Error('--output-dir requires an absolute path outside the repository')
  const absOut = resolve(out); let probe = absOut; const tail = []
  while (!existsSync(probe)) { const parent = dirname(probe); if (parent === probe) break; tail.unshift(probe.slice(parent.length).replace(/^\/+/, '')); probe = parent }
  if (!existsSync(probe)) throw new Error('--output-dir has no existing parent to resolve')
  const realRoot = realpathSync(root); const canonicalTarget = join(realpathSync(probe), ...tail)
  const rel = relative(realRoot, canonicalTarget); const inside = rel === '' || (rel !== '..' && !rel.startsWith('..' + pathSep) && !isAbsolute(rel))
  if (inside) throw new Error('--output-dir resolves inside the repository (including via symlinked parents or ..internal names)')
  try { if (lstatSync(absOut) !== undefined) throw new Error('--output-dir must be a new directory (it already exists)') } catch (error) { if (error?.code !== 'ENOENT') throw error }
  return { sha, out: absOut }
}
function git(args, options = {}) { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim() }
function walk(dir, prefix = '') { if (!existsSync(dir)) return []; const out = []; for (const ent of readdirSync(dir, { withFileTypes: true })) { const r = prefix ? `${prefix}/${ent.name}` : ent.name; if (ent.isDirectory()) out.push(...walk(join(dir, ent.name), r)); else if (ent.isFile()) out.push(r) } return out.sort() }
function clientVersion(text) { const sf = ts.createSourceFile('client.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS); const vals = []; const visit = n => { if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'PLUGIN_VERSION') vals.push(n.initializer && ts.isStringLiteral(n.initializer) ? n.initializer.text : undefined); ts.forEachChild(n, visit) }; visit(sf); return vals.length === 1 ? vals[0] : undefined }
const stamp = () => new Date().toISOString()
const run = (label, command, args, stageList) => { const t = Date.now(); const r = spawnSync(command, args, { cwd: root, encoding: 'utf8', env: process.env, timeout: 180_000 }); const status = r.status === 0 ? 'PASS' : 'FAIL'; stageList.push({ id: label, status, exitCode: r.status, durationMs: Date.now() - t, ...(status === 'FAIL' ? { detail: String(r.stderr || r.stdout || r.error?.message || '').slice(-2000) } : {}) }); return { ...r, ok: r.status === 0 } }
let args
try { args = parse(process.argv.slice(2)) } catch (error) { console.error(`candidate evidence refused: ${error.message}`); process.exit(2) }
mkdirSync(args.out, { recursive: true }); mkdirSync(join(args.out, 'package'), { recursive: true })
const evidence = {
  schema: 'dsh-provider-codexcli/candidate-evidence/v1', candidateBuildStatus: 'FAIL', expectedSha: args.sha.toLowerCase(), actualSha: null,
  version: null, startedAt: stamp(), finishedAt: null, environment: { node: process.version, platform: process.platform, arch: process.arch },
  stages: [], buildOutput: null, package: null, layerStatuses: { offline: 'NOT_RUN', host: 'NOT_RUN', cli: 'NOT_RUN', live: 'NOT_RUN' },
  selectedChecks: { offlineSubset: 'NOT_RUN' }, behaviorEvidence: { oldRedNewGreen: 'NOT_RUN', manualReview: 'unknown', artifactAndAnchorDiff: 'NOT_RUN', notes: 'attach or update evidence for this exact SHA/tgz' },
  hostIdentity: 'unknown', cliIdentity: 'unknown', manualReview: 'unknown', inheritsDocumentationEvidence: [],
}
const stages = evidence.stages; let failure
const addStage = (id, status, detail) => { stages.push({ id, status, ...(detail === undefined ? {} : { detail }) }); if (status !== 'PASS' && failure === undefined) failure = detail ?? id }
function persist() {
  evidence.finishedAt = stamp(); if (failure !== undefined) evidence.candidateBuildStatus = 'FAIL'
  writeFileSync(join(args.out, 'candidate.json'), JSON.stringify(evidence, null, 2) + '\n')
  const md = ['# Candidate evidence', '', `- status: **${evidence.candidateBuildStatus}**`, `- expected SHA: \`${evidence.expectedSha}\``, `- actual SHA: \`${evidence.actualSha ?? 'unknown'}\``, `- version: \`${evidence.version ?? 'unknown'}\``,
    '', '## Stages', ...stages.map(s => `- ${s.id}: ${s.status}${s.detail ? ` — ${String(s.detail).split('\n')[0]}` : ''}`),
    '', '## Package', evidence.package ? `- ${evidence.package.filename} SHA-256 \`${evidence.package.tgzSha256}\` bytes ${evidence.package.tgzBytes}` : '- NOT_RUN',
    '', '## Layers', ...Object.entries(evidence.layerStatuses).map(([k, v]) => `- ${k}: ${v}`),
    '', '## Evidence boundaries', '- `CANDIDATE BUILD PASS` is not release approval; missing host/CLI/live/manual evidence stays NOT_RUN/unknown and must be rebound after any SHA or tgz change.', ''].join('\n')
  writeFileSync(join(args.out, 'candidate.md'), md)
}
try {
  // 1. Strict Git/shape/state preflight before any build or generator runs.
  try {
    let top, head, status
    try { top = git(['rev-parse', '--show-toplevel']); head = git(['rev-parse', 'HEAD']); status = git(['status', '--porcelain', '--untracked-files=all']) }
    catch (error) { throw new Error(`Git preflight unreadable (not a Git checkout or git unavailable): ${error.message}`) }
    evidence.actualSha = head
    if (resolve(top) !== root) throw new Error(`Git root mismatch: ${top} != ${root}`)
    if (head !== args.sha.toLowerCase()) throw new Error(`HEAD mismatch: expected ${args.sha.toLowerCase()}, got ${head}`)
    if (status !== '') throw new Error(`worktree is not clean across all untracked files:\n${status.slice(0, 1200)}`)
    evidence.version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
    addStage('git-clean-full-tree-and-sha', 'PASS', `${head}`)
  } catch (error) { addStage('git-clean-full-tree-and-sha', 'FAIL', error.message); throw error }
  const trackedLib = git(['ls-files', '--', 'lib']).split('\n').filter(Boolean).sort()
  const fsLib = walk(join(root, 'lib')).map(p => `lib/${p}`)
  if (JSON.stringify(trackedLib) !== JSON.stringify(fsLib)) { addStage('tracked-lib-state', 'FAIL', 'tracked lib set differs from filesystem lib set'); throw new Error('tracked lib state mismatch') }
  addStage('tracked-lib-state', 'PASS', `${trackedLib.length} files`)
  const client = readFileSync(join(root, 'client.js'), 'utf8'); const ver = clientVersion(client)
  if (ver !== evidence.version) { addStage('readonly-client-version', 'FAIL', `${String(ver)} != ${evidence.version}`); throw new Error('client PLUGIN_VERSION mismatch') }
  addStage('readonly-client-version', 'PASS', evidence.version)
  const runtime = run('readonly-client-runtime', process.execPath, [join(root, 'scripts/check-client-runtime.mjs')], stages); if (!runtime.ok) throw new Error('client embedded runtime drift')
  // 2. Independent empty outDir compile compared to exact tracked lib set/bytes.
  const independentOut = mkdtempSync(join(tmpdir(), 'candidate-independent-'))
  let compiled, expected
  try {
    compiled = compileIndependentLib({ root, outDir: independentOut, tsc: join(root, 'node_modules/typescript/bin/tsc'), env: process.env })
    expected = buildExpectedShipping({ compiledLibJs: compiled })
    const expectedLib = expected.libPaths
    const extraTracked = trackedLib.filter(f => !expectedLib.includes(f)); const missingTracked = expectedLib.filter(f => !trackedLib.includes(f))
    const byteDiff = expectedLib.filter(f => trackedLib.includes(f) && !readFileSync(join(root, f)).equals(readFileSync(join(independentOut, f.slice(4)))))
    evidence.buildOutput = { independentLib: expectedLib, trackedLib, extraTracked, missingTracked, byteDiff }
    if (extraTracked.length || missingTracked.length || byteDiff.length) { addStage('independent-compile-vs-tracked-lib', 'FAIL', JSON.stringify(evidence.buildOutput)); throw new Error('independent compile differs from tracked lib') }
    addStage('independent-compile-vs-tracked-lib', 'PASS', `${expectedLib.length} files byte-identical`)
  } finally { rmSync(independentOut, { recursive: true, force: true }) }
  // 3. Only after all read-only checks pass: normal build/typecheck/offline checks.
  for (const [id, cmd, cmdArgs] of [
    ['build', 'npm', ['run', 'build']], ['typecheck', 'npm', ['run', 'typecheck']],
    ['probe-index', process.execPath, [join(root, 'scripts/check-probe-index.mjs')]],
    ['verify-schedule-offline', process.execPath, [join(root, 'probe/scripts/v024-verify-schedule-check.mjs')]],
  ]) { const r = run(id, cmd, cmdArgs, stages); if (!r.ok) throw new Error(`${id} failed`) }
  // 4. Real npm pack + F3 checker on the exact tgz saved in output dir.
  let packed
  const packLibOut = mkdtempSync(join(tmpdir(), 'candidate-pack-lib-'))
  try { try { packed = packAndCheck({ root, outDir: packLibOut, expectedVersion: evidence.version, tgzDir: join(args.out, 'package'), env: process.env }) }
    catch (error) { addStage('actual-npm-pack-and-tarball-check', 'FAIL', error.message); throw error } }
  finally { rmSync(packLibOut, { recursive: true, force: true }) }
  const filename = packed.manifest?.filename ?? packed.tgz.split('/').pop(); const tgz = join(args.out, 'package', filename)
  if (!existsSync(tgz) || packed.tgzx?.ok !== undefined) { /* access below is authoritative */ }
  if (!existsSync(tgz)) { addStage('actual-npm-pack-and-tarball-check', 'FAIL', 'saved tgz missing'); throw new Error('saved tgz missing') }
  if (!packed.ok) { addStage('actual-npm-pack-and-tarball-check', 'FAIL', JSON.stringify(packed.errors)); throw new Error('tarball shape check failed') }
  evidence.package = { filename, tgzSha256: packed.tgzSha256, tgzBytes: packed.tgzBytes, manifest: { name: packed.manifest?.name, version: packed.manifest?.version, filename, files: packed.manifest?.files?.map?.(f => f.path) ?? [] } }
  writeFileSync(join(args.out, 'package', 'manifest.json'), JSON.stringify(evidence.package.manifest, null, 2) + '\n')
  addStage('actual-npm-pack-and-tarball-check', 'PASS', `${filename} sha256=${packed.tgzSha256}`)
  // 5. End-state recheck after generators/probes: HEAD/status and lib/client must still match.
  let endHead, endStatus
  try { endHead = git(['rev-parse', 'HEAD']); endStatus = git(['status', '--porcelain', '--untracked-files=all']) } catch (error) { addStage('end-state-recheck', 'FAIL', error.message); throw error }
  if (endHead !== evidence.actualSha || endStatus !== '') { addStage('end-state-recheck', 'FAIL', `head/status changed after build/pack: ${endHead} clean=${endStatus === ''} ${endStatus.slice(0, 500)}`); throw new Error('end state changed') }
  const endLib = walk(join(root, 'lib')).map(p => `lib/${p}`); if (JSON.stringify(endLib) !== JSON.stringify(expected.libPaths)) { addStage('end-state-recheck', 'FAIL', 'lib set changed after build/pack'); throw new Error('end lib set changed') }
  addStage('end-state-recheck', 'PASS', 'HEAD/status/lib unchanged')
  evidence.selectedChecks.offlineSubset = 'PASS'
  // Selected offline probes are not the complete verify --offline layer; keep that layer NOT_RUN.
  evidence.candidateBuildStatus = 'CANDIDATE BUILD PASS'
  persist(); console.log(`CANDIDATE BUILD PASS sha=${evidence.actualSha} tgz=${evidence.package.filename} sha256=${evidence.package.tgzSha256} evidence=${args.out}`); process.exit(0)
} catch (error) {
  if (failure === undefined) { failure = error instanceof Error ? error.message : String(error); stages.push({ id: 'terminal', status: 'FAIL', detail: failure }) }
  persist(); console.error(`CANDIDATE BUILD FAIL: ${failure}`); process.exit(1)
}
