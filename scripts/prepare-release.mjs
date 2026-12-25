#!/usr/bin/env node
/** Stage release assets from one verified candidate commit; never pack, publish or write to GitHub. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPOSITORY = 'MosCloud/dsh-provider-codexcli'
const CHECKSUM_FILE = 'SHA256SUMS'
const RELEASE_NOTES_NAME = 'RELEASE_NOTES.md'
const UPDATE_TOOL_NAME = 'dsh-provider-codexcli-update.mjs'
const SHA = /^[0-9a-f]{40}$/iu
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function shellQuote(value) {
  if (/^[A-Za-z0-9_./:@%+=-]+$/u.test(value)) return value
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

function gitFile(root, sha, path) {
  try { return execFileSync('git', ['-C', root, 'show', `${sha}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }) }
  catch { throw new Error(`candidate commit ${sha} has no readable ${path}`) }
}

export function releaseNotesFrom(changelog, version) {
  const lines = changelog.split(/\r?\n/u)
  const heading = new RegExp(`^##\\s+${version.replaceAll('.', '\\.')}(?:\\s|$)`, 'u')
  const starts = []
  for (let index = 0; index < lines.length; index++) if (heading.test(lines[index])) starts.push(index)
  if (starts.length !== 1) throw new Error(`candidate CHANGELOG must contain exactly one ## ${version} section`)
  let end = lines.findIndex((line, index) => index > starts[0] && /^##\s/u.test(line))
  if (end === -1) end = lines.length
  const body = lines.slice(starts[0] + 1, end).join('\n').trim()
  if (body.length === 0) throw new Error(`candidate CHANGELOG section ${version} is empty`)
  if (/\]\((?!https?:\/\/|#|mailto:)[^)\s]+/u.test(body)) throw new Error(`release notes for ${version} contain a relative link`)
  return `# dsh-provider-codexcli ${version}\n\n${body}\n`
}

function checkOutput(output) {
  if (!existsSync(output)) return
  const stat = lstatSync(output)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('--output-dir must be a new or empty directory')
  if (readdirSync(output).length !== 0) throw new Error('--output-dir must be empty; refusing to overwrite release files')
}

export function prepareRelease({ root = ROOT, candidateDir, outputDir, expectedSha } = {}) {
  root = resolve(root)
  const candidate = resolve(candidateDir)
  const output = resolve(outputDir)
  let evidence
  try { evidence = JSON.parse(readFileSync(join(candidate, 'candidate.json'), 'utf8')) } catch { throw new Error('candidate.json is missing or invalid') }
  if (evidence.candidateBuildStatus !== 'CANDIDATE BUILD PASS') throw new Error('candidate.json is not CANDIDATE BUILD PASS')
  if (!SHA.test(evidence.expectedSha ?? '') || !SHA.test(evidence.actualSha ?? '')
    || evidence.expectedSha.toLowerCase() !== evidence.actualSha.toLowerCase()) throw new Error('candidate SHA fields are invalid or disagree')
  const sha = evidence.actualSha.toLowerCase()
  if (expectedSha !== undefined && sha !== expectedSha.toLowerCase()) throw new Error('candidate SHA does not match --expected-sha')
  // The notes, package metadata and updater all come from the candidate commit, never the working tree.
  const repoPackage = JSON.parse(gitFile(root, sha, 'package.json'))
  if (typeof repoPackage.version !== 'string' || !VERSION.test(repoPackage.version) || repoPackage.name !== 'dsh-provider-codexcli') throw new Error('candidate package.json name or version is invalid')
  const version = repoPackage.version
  if (evidence.version !== version) throw new Error(`candidate.json version ${String(evidence.version)} does not match commit version ${version}`)
  const pkg = evidence.package
  const filename = `dsh-provider-codexcli-${version}.tgz`
  if (pkg === null || typeof pkg !== 'object' || pkg.filename !== filename || pkg.manifest?.name !== repoPackage.name
    || pkg.manifest?.version !== version || pkg.manifest?.filename !== filename) throw new Error('candidate package filename or manifest does not match the candidate commit')
  const packagePath = join(candidate, 'package', filename)
  let packageStat
  try { packageStat = lstatSync(packagePath) } catch { throw new Error(`candidate package is missing: ${filename}`) }
  if (packageStat.isSymbolicLink() || !packageStat.isFile()) throw new Error('candidate package must be a regular file')
  const packageBytes = readFileSync(packagePath)
  const actualSha = sha256(packageBytes)
  if (actualSha !== String(pkg.tgzSha256).toLowerCase() || packageBytes.length !== pkg.tgzBytes) throw new Error('candidate package digest or size does not match candidate.json')
  const notes = Buffer.from(releaseNotesFrom(gitFile(root, sha, 'docs/CHANGELOG.md'), version), 'utf8')
  const tool = Buffer.from(gitFile(root, sha, `scripts/${UPDATE_TOOL_NAME}`, 'utf8'))
  if (tool.length === 0) throw new Error(`candidate commit has an empty scripts/${UPDATE_TOOL_NAME}`)
  checkOutput(output)
  const assets = [{ name: filename, bytes: packageBytes }, { name: RELEASE_NOTES_NAME, bytes: notes }, { name: UPDATE_TOOL_NAME, bytes: tool }]
    .map(asset => ({ ...asset, sha256: sha256(asset.bytes), bytes: asset.bytes.length }))
  const checksums = assets.map(asset => `${asset.sha256}  ${asset.name}`).join('\n') + '\n'
  const created = !existsSync(output)
  const written = []
  try {
    mkdirSync(output, { recursive: true })
    for (const [name, bytes] of [[filename, packageBytes], [RELEASE_NOTES_NAME, notes], [UPDATE_TOOL_NAME, tool], [CHECKSUM_FILE, Buffer.from(checksums)]]) {
      writeFileSync(join(output, name), bytes, { flag: 'wx', mode: name === UPDATE_TOOL_NAME ? 0o755 : 0o644 })
      written.push(join(output, name))
    }
  } catch (error) {
    for (const path of written) try { rmSync(path, { force: true }) } catch {}
    if (created) try { rmSync(output, { recursive: true, force: true }) } catch {}
    throw error
  }
  const tag = `v${version}`
  const draftCommand = 'gh ' + ['release', 'create', tag, ...assets.map(asset => join(output, asset.name)), join(output, CHECKSUM_FILE),
    '--repo', REPOSITORY, '--target', sha, '--title', `${repoPackage.name} ${version}`, '--notes-file', join(output, RELEASE_NOTES_NAME), '--draft']
    .map(shellQuote).join(' ')
  return {
    version, tag, targetCommit: sha, repository: REPOSITORY, outputDir: output,
    package: assets[0], releaseNotes: assets[1], updater: assets[2],
    checksums: { name: CHECKSUM_FILE, bytes: Buffer.byteLength(checksums), sha256: sha256(Buffer.from(checksums)) },
    files: [filename, RELEASE_NOTES_NAME, CHECKSUM_FILE, UPDATE_TOOL_NAME], draftCommand,
  }
}

const HELP = [
  'Usage: node scripts/prepare-release.mjs --candidate-dir DIR --output-dir NEW_DIR [--expected-sha SHA]',
  '',
  'Reads package.json, docs/CHANGELOG.md and scripts/dsh-provider-codexcli-update.mjs from the candidate commit,',
  'then stages the exact candidate tarball, RELEASE_NOTES.md, the standalone updater and SHA256SUMS.',
  'It never packs another tarball, modifies the working tree or writes remotely.',
  'After explicit approval, the publisher reviews and runs the printed gh release create --draft command.',
].join('\n')

async function main() {
  let values
  try {
    ;({ values } = parseArgs({ args: process.argv.slice(2), strict: true, options: {
      help: { type: 'boolean', short: 'h' }, 'candidate-dir': { type: 'string' }, 'output-dir': { type: 'string' }, 'expected-sha': { type: 'string' },
    } }))
  } catch (error) { console.error(`release prepare refused: ${error.message}\n\n${HELP}`); return 2 }
  if (values.help) { console.log(HELP); return 0 }
  try {
    if (!values['candidate-dir'] || !values['output-dir']) throw new Error('--candidate-dir and --output-dir are required')
    if (values['expected-sha'] !== undefined && !SHA.test(values['expected-sha'])) throw new Error('--expected-sha needs a full 40-hex commit SHA')
    const result = prepareRelease({ root: ROOT, candidateDir: values['candidate-dir'], outputDir: values['output-dir'], expectedSha: values['expected-sha'] })
    console.log(`Release assets ready: ${result.outputDir}`)
    console.log(`Version: ${result.version}  Target commit: ${result.targetCommit}`)
    for (const asset of [result.package, result.releaseNotes, result.updater, result.checksums]) console.log(`  ${asset.name}  ${asset.sha256}  ${asset.bytes} bytes`)
    console.log('')
    console.log('Create a draft release only after explicit approval, then review it before publishing:')
    console.log('  ' + result.draftCommand)
    return 0
  } catch (error) { console.error(`release prepare refused: ${error instanceof Error ? error.message : String(error)}`); return 1 }
}

let direct = false
try { direct = Boolean(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href } catch {}
if (direct) process.exitCode = await main()
