#!/usr/bin/env node
/** v0.3.10 release staging + standalone updater regression. No external network or real profile. */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { packAndCheck } from '../../scripts/lib/package-shape.mjs'
import { prepareRelease } from '../../scripts/prepare-release.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const REPOSITORY = 'MosCloud/dsh-provider-codexcli'
const API = `https://api.github.com/repos/${REPOSITORY}/releases`
const sha256 = value => createHash('sha256').update(value).digest('hex')
const previousVersion = version => {
  const [major, minor, patch] = version.split('.').map(Number)
  if (patch > 0) return `${major}.${minor}.${patch - 1}`
  if (minor > 0) return `${major}.${minor - 1}.0`
  if (major > 0) return `${major - 1}.0.0`
  return null
}

function fakeFetch(routes, fetched = []) {
  return async url => {
    const key = String(url)
    fetched.push(key)
    const entry = routes.get(key)
    if (entry === undefined) return new Response('', { status: 404 })
    if (entry.throw) throw new Error(entry.throw)
    if (entry.status) return new Response('', { status: entry.status })
    if (entry.json) return new Response(JSON.stringify(entry.json), { status: 200, headers: { 'content-type': 'application/json' } })
    return new Response(new Uint8Array(entry.body), { status: 200 })
  }
}
function releaseRoutes(version, files, { latest = false, packageBytes = files.tgz, sumsText = files.sums, omit = [] } = {}) {
  const routes = new Map()
  const filename = `dsh-provider-codexcli-${version}.tgz`
  const assets = []
  const add = (name, body) => {
    if (omit.includes(name)) return
    const url = `https://assets.invalid/v${version}/${name}`
    routes.set(url, { body })
    assets.push({ name, browser_download_url: url, size: body.length })
  }
  add(filename, packageBytes)
  add('SHA256SUMS', Buffer.from(sumsText))
  add('RELEASE_NOTES.md', files.notes)
  add('dsh-provider-codexcli-update.mjs', files.tool)
  const release = { tag_name: `v${version}`, draft: false, prerelease: false, assets }
  routes.set(`${API}/tags/v${version}`, { json: release })
  if (latest) routes.set(`${API}/latest`, { json: release })
  return routes
}

export async function runReleaseUpdateChecks({ root = ROOT, result, workDir, log } = {}) {
  mkdirSync(workDir, { recursive: true })
  let failed = 0
  const lines = []
  const check = (ok, label, detail = '') => {
    const line = `${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`
    lines.push(line)
    if (log) log(line)
    if (!ok) failed += 1
  }
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const version = pkg.version
  const previous = previousVersion(version)
  if (previous === null) throw new Error(`probe needs a version above 0.0.0, got ${version}`)
  const tgzName = `dsh-provider-codexcli-${version}.tgz`
  const packageBytes = readFileSync(result.tgz)

  // Build a temporary committed candidate repo, then dirty its working tree with B content.
  const repo = join(workDir, 'candidate-repo')
  for (const file of ['package.json', 'docs/CHANGELOG.md', 'scripts/dsh-provider-codexcli-update.mjs']) {
    mkdirSync(dirname(join(repo, file)), { recursive: true })
    copyFileSync(join(root, file), join(repo, file))
  }
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const committedTool = readFileSync(join(repo, 'scripts/dsh-provider-codexcli-update.mjs'))
  git('init', '-q'); git('config', 'user.email', 'probe@example.invalid'); git('config', 'user.name', 'probe'); git('add', '.'); git('commit', '-qm', 'candidate')
  const sha = git('rev-parse', 'HEAD')
  writeFileSync(join(repo, 'docs/CHANGELOG.md'), '## 9.9.9 — DIRTY WORKSPACE B\n\nWRONG-B-NOTES\n')
  writeFileSync(join(repo, 'scripts/dsh-provider-codexcli-update.mjs'), 'WRONG-B-TOOL\n')
  const candidate = (name, mutate = () => {}, copy = true) => {
    const dir = join(workDir, 'candidates', name)
    mkdirSync(join(dir, 'package'), { recursive: true })
    if (copy) copyFileSync(result.tgz, join(dir, 'package', tgzName))
    const evidence = {
      candidateBuildStatus: 'CANDIDATE BUILD PASS', expectedSha: sha, actualSha: sha, version,
      package: { filename: tgzName, tgzSha256: result.tgzSha256, tgzBytes: result.tgzBytes, manifest: { name: 'dsh-provider-codexcli', version, filename: tgzName } },
    }
    mutate(evidence)
    writeFileSync(join(dir, 'candidate.json'), JSON.stringify(evidence))
    return dir
  }
  const goodCandidate = candidate('good')

  // Release staging reads candidate commit blobs, not the dirty working tree.
  const stage = join(workDir, 'release')
  const staged = prepareRelease({ root: repo, candidateDir: goodCandidate, outputDir: stage, expectedSha: sha })
  check(JSON.stringify(readdirSync(stage).sort()) === JSON.stringify([tgzName, 'RELEASE_NOTES.md', 'dsh-provider-codexcli-update.mjs', 'SHA256SUMS'].sort()), 'staging writes exactly the four fixed release files')
  check(readFileSync(join(stage, tgzName)).equals(packageBytes) && sha256(readFileSync(join(stage, tgzName))) === result.tgzSha256, 'staged tgz is the exact candidate package')
  const stagedNotes = readFileSync(join(stage, 'RELEASE_NOTES.md'), 'utf8')
  const stagedTool = readFileSync(join(stage, 'dsh-provider-codexcli-update.mjs'))
  check(stagedNotes.startsWith(`# dsh-provider-codexcli ${version}\n\n`) && !stagedNotes.includes('WRONG-B-NOTES') && !/^## /mu.test(stagedNotes) && !/\]\((?!https?:\/\/|#|mailto:)[^)\s]+/u.test(stagedNotes), 'release notes come from candidate commit and are self-contained')
  check(stagedTool.equals(committedTool) && !stagedTool.toString().includes('WRONG-B-TOOL'), 'standalone updater comes from candidate commit, not dirty workspace')
  const sumsText = readFileSync(join(stage, 'SHA256SUMS'), 'utf8')
  check(sumsText.trimEnd().split('\n').length === 3 && sumsText.includes(`${result.tgzSha256}  ${tgzName}`) && sumsText.includes(`${sha256(stagedNotes)}  RELEASE_NOTES.md`) && sumsText.includes(`${sha256(stagedTool)}  dsh-provider-codexcli-update.mjs`), 'SHA256SUMS covers tgz, notes and updater')
  check(staged.draftCommand.includes(`gh release create v${version}`) && staged.draftCommand.includes(`--target ${sha}`) && staged.draftCommand.includes('--repo ' + REPOSITORY)
    && staged.draftCommand.includes('--draft') && staged.draftCommand.includes('--notes-file') && staged.files.every(name => staged.draftCommand.includes(name)), 'draft command targets candidate commit with all assets and no push')
  for (const [label, mutate, copy] of [
    ['failed candidate', e => { e.candidateBuildStatus = 'FAIL' }, true],
    ['version mismatch', e => { e.version = previous }, true],
    ['package digest mismatch', e => { e.package.tgzSha256 = '0'.repeat(64) }, true],
    ['missing package', () => {}, false],
  ]) {
    const dir = candidate('bad-' + label.replaceAll(' ', '-'), mutate, copy)
    const out = join(workDir, 'bad-out-' + label.replaceAll(' ', '-'))
    let error
    try { prepareRelease({ root: repo, candidateDir: dir, outputDir: out }) } catch (caught) { error = caught }
    check(error !== undefined && !existsSync(out), 'staging refuses ' + label + ' without creating output')
  }
  const nonEmpty = join(workDir, 'nonempty'); mkdirSync(nonEmpty); writeFileSync(join(nonEmpty, 'keep'), 'keep')
  let refused = false
  try { prepareRelease({ root: repo, candidateDir: goodCandidate, outputDir: nonEmpty }) } catch { refused = true }
  check(refused && readFileSync(join(nonEmpty, 'keep'), 'utf8') === 'keep', 'staging refuses non-empty output and preserves it')

  // Standalone updater loaded from the staged artifact, with an offline fetch stub.
  const tool = await import(pathToFileURL(join(stage, 'dsh-provider-codexcli-update.mjs')).href)
  const help = spawnSync(process.execPath, [join(stage, 'dsh-provider-codexcli-update.mjs'), '--help'], { encoding: 'utf8', timeout: 15000 })
  check(help.status === 0 && help.stdout.includes('check') && help.stdout.includes('download'), 'staged single-file updater runs directly')
  const goodFiles = { tgz: packageBytes, notes: Buffer.from(stagedNotes), tool: stagedTool, sums: sumsText }
  const previousName = `dsh-provider-codexcli-${previous}.tgz`
  const legacy = Buffer.from(`synthetic legacy ${previous} tgz\n`)
  const legacyFiles = {
    tgz: legacy, notes: Buffer.from('# legacy\n'), tool: Buffer.from('legacy updater\n'),
    sums: `${sha256(legacy)}  ${previousName}\n${sha256('# legacy\n')}  RELEASE_NOTES.md\n${sha256('legacy updater\n')}  dsh-provider-codexcli-update.mjs\n`,
  }
  const routes = new Map([...releaseRoutes(version, goodFiles, { latest: true }), ...releaseRoutes(previous, legacyFiles)])
  const fetched = []
  const fetchImpl = fakeFetch(routes, fetched)
  check(tool.compareVersions('0.3.9', '0.3.10') === -1 && tool.compareVersions('0.3.10', '0.3.9') === 1 && tool.compareVersions('0.3.10', '0.3.10') === 0, 'numeric comparison orders 0.3.9 before 0.3.10')
  const old = await tool.checkUpdate({ current: previous, fetchImpl })
  const current = await tool.checkUpdate({ current: version, fetchImpl })
  const exactOld = await tool.checkUpdate({ current: version, version: previous, fetchImpl })
  check(old.status === 'update-available' && old.version === version && old.sha256 === result.tgzSha256 && current.status === 'up-to-date' && exactOld.status === 'up-to-date' && exactOld.version === previous, `check compares current ${version}, previous ${previous} and an exact older target`)

  const out = join(workDir, 'downloads')
  const downloaded = await tool.downloadUpdate({ current: previous, outputRoot: out, fetchImpl })
  const expectedPath = join(out, 'dsh-provider-codexcli', version, tgzName)
  check(downloaded.status === 'downloaded' && downloaded.path === expectedPath && sha256(readFileSync(expectedPath)) === result.tgzSha256, 'download verifies SHA256SUMS and saves the exact package at a versioned absolute path')
  fetched.length = 0
  const reused = await tool.downloadUpdate({ current: previous, outputRoot: out, fetchImpl })
  check(reused.status === 'already-downloaded' && reused.path === expectedPath && !fetched.some(url => url.includes('.tgz')), 'existing matching package is verified locally and reused without downloading the tgz')

  const outCli = join(workDir, 'download cli')
  const cliLines = []; const errors = []
  const code = await tool.runCli(['download', '--current', previous, '--output', outCli], { fetchImpl, log: line => cliLines.push(line), error: line => errors.push(line) })
  const text = cliLines.join('\n')
  check(code === 0 && text.includes('DOWNLOADED') && text.includes(`Path: ${join(outCli, 'dsh-provider-codexcli', version, tgzName)}`) && text.includes('Plugins → Add plugin dropdown → Install a third-party plugin') && text.includes('dsh plugin --profile desktop add') && text.includes('Replace desktop with the actual profile name') && text.includes('restart notice') && !text.includes('<profile>') && errors.length === 0, 'download CLI prints the observed DSH entry, executable desktop-profile example and restart/refusal prompt')
  check(text.includes('Before updating, wait for all main sessions, child tasks and result delivery to finish') && text.includes('back up the old package and configuration first') && text.includes('Web, while all tasks are idle') && text.includes('quit DSH completely') && text.includes('--profile web'), 'download CLI prompts waiting, backup, idle Web plugin page and closed Desktop command before install')

  const newer = await tool.downloadUpdate({ current: version, outputRoot: join(workDir, 'no-newer'), fetchImpl })
  check(newer.status === 'up-to-date' && newer.downloaded === false && newer.path === null && !existsSync(join(workDir, 'no-newer')), 'download does not create a package when already current')
  const rollback = await tool.downloadUpdate({ current: version, version: previous, outputRoot: join(workDir, 'rollback'), fetchImpl })
  check(rollback.status === 'downloaded' && rollback.version === previous && rollback.path.endsWith(join(previous, previousName)) && readFileSync(rollback.path).equals(legacy), 'exact --version selects the older release package')

  const conflictOut = join(workDir, 'conflict')
  const conflictPath = join(conflictOut, 'dsh-provider-codexcli', version, tgzName)
  mkdirSync(dirname(conflictPath), { recursive: true }); writeFileSync(conflictPath, 'old package must survive\n')
  let conflict
  try { await tool.downloadUpdate({ current: previous, outputRoot: conflictOut, fetchImpl }) } catch (caught) { conflict = caught }
  check(conflict && readFileSync(conflictPath, 'utf8') === 'old package must survive\n', 'existing different package is never overwritten')

  const noRelease = fakeFetch(new Map())
  const noneCheck = await tool.checkUpdate({ current: previous, fetchImpl: noRelease })
  const noneDownload = await tool.downloadUpdate({ current: previous, outputRoot: join(workDir, 'no-release'), fetchImpl: noRelease })
  const noneLines = []; const noneErrors = []
  const noneCode = await tool.runCli(['download', '--current', previous, '--output', join(workDir, 'no-release-cli')], { fetchImpl: noRelease, log: line => noneLines.push(line), error: line => noneErrors.push(line) })
  check(noneCheck.status === 'no-release' && noneDownload.status === 'no-release' && noneDownload.path === null && !existsSync(join(workDir, 'no-release')) && noneCode === 1 && !noneLines.join('\n').includes('DOWNLOADED'), 'no official release never claims an update, download or saved file')

  const corrupt = Buffer.from('corrupted package bytes\n')
  const corruptRoutes = releaseRoutes(version, goodFiles, { latest: true, packageBytes: corrupt })
  let corruptError
  try { await tool.downloadUpdate({ current: previous, outputRoot: join(workDir, 'corrupt-out'), fetchImpl: fakeFetch(corruptRoutes) }) } catch (caught) { corruptError = caught }
  check(corruptError && /does not match SHA256SUMS/u.test(corruptError.message) && !existsSync(join(workDir, 'corrupt-out')), 'corrupted package digest is rejected and nothing is saved')
  const missingAssetRoutes = releaseRoutes(version, goodFiles, { latest: true, omit: [tgzName] })
  let missingError
  try { await tool.checkUpdate({ current: previous, fetchImpl: fakeFetch(missingAssetRoutes) }) } catch (caught) { missingError = caught }
  check(missingError && /missing asset/u.test(missingError.message), 'wrong or missing exact-version asset is rejected')
  const badSumsRoutes = releaseRoutes(version, goodFiles, { latest: true, sumsText: 'not a checksum line\n' })
  let sumsError
  try { await tool.checkUpdate({ current: previous, fetchImpl: fakeFetch(badSumsRoutes) }) } catch (caught) { sumsError = caught }
  check(sumsError && /malformed|does not list/u.test(sumsError.message), 'corrupted SHA256SUMS is rejected')
  let badCurrent = 0
  const badCode = await tool.runCli(['download', '--current', 'latest', '--output', join(workDir, 'bad')], { fetchImpl: async () => { badCurrent += 1; throw new Error('no fetch') }, log: () => {}, error: () => {} })
  check(badCode === 1 && badCurrent === 0, 'invalid current version is refused before any network request')
  return { failed, lines }
}

async function main() {
  const tmp = mkdtempSync(join(tmpdir(), 'v0310-release-update-'))
  try {
    const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
    const result = packAndCheck({ root: ROOT, outDir: join(tmp, 'out'), tgzDir: join(tmp, 'tgz'), expectedVersion: version })
    if (!result.ok) throw new Error(`packAndCheck failed: ${JSON.stringify(result.errors)}`)
    const outcome = await runReleaseUpdateChecks({ root: ROOT, result, workDir: join(tmp, 'work'), log: console.log })
    console.log(outcome.failed === 0 ? '\nALL PASS' : `\n${outcome.failed} FAILED`)
    process.exitCode = outcome.failed === 0 ? 0 : 1
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

let direct = false
try { direct = Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === pathToFileURL(fileURLToPath(import.meta.url)).href } catch {}
if (direct) await main()
