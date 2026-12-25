#!/usr/bin/env node
/*
MIT License

Copyright (c) 2026 MosCloud

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
/** Standalone updater for official MosCloud/dsh-provider-codexcli GitHub Releases. */
import { createHash, randomBytes } from 'node:crypto'
import { linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPOSITORY = 'MosCloud/dsh-provider-codexcli'
const API_ROOT = 'https://api.github.com'
const CHECKSUM_FILE = 'SHA256SUMS'
const RELEASE_NOTES_NAME = 'RELEASE_NOTES.md'
const UPDATE_TOOL_NAME = 'dsh-provider-codexcli-update.mjs'
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u

function validVersion(value, label = 'version') {
  if (typeof value !== 'string' || !VERSION.test(value)) throw new Error(`${label} must look like 0.3.10`)
  return value
}

export function compareVersions(left, right) {
  const a = validVersion(left, 'current version').split('.').map(Number)
  const b = validVersion(right, 'release version').split('.').map(Number)
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1
  return 0
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function shellQuote(value) {
  if (/^[A-Za-z0-9_./:@%+=-]+$/u.test(value)) return value
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

export function installLines(path) {
  return [
    'Before updating, wait for all main sessions, child tasks and result delivery to finish; back up the old package and configuration first.',
    'Web, while all tasks are idle and no old pages remain open: open Plugins → Add plugin dropdown → Install a third-party plugin, enter the absolute package path above, then choose Install → Enable now. If DSH refuses the package or shows a restart notice, follow that prompt.',
    `Desktop: quit DSH completely, then run: dsh plugin --profile desktop add ${shellQuote(path)} --offline`,
    'For a Web profile, use --profile web (or the Plugins page above). Replace desktop with the actual profile name when using another profile.',
  ]
}

async function fetchRelease(version, fetchImpl) {
  const url = `${API_ROOT}/repos/${REPOSITORY}/releases/${version === undefined ? 'latest' : `tags/v${version}`}`
  let response
  try { response = await fetchImpl(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'dsh-provider-codexcli-update' } }); }
  catch (error) { throw new Error(`Cannot reach GitHub: ${error instanceof Error ? error.message : String(error)}`) }
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`)
  const release = await response.json().catch(() => { throw new Error('GitHub returned invalid release data') })
  if (release?.draft !== false || release?.prerelease !== false) throw new Error('The release is not an official stable release')
  const tag = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/u.exec(release.tag_name ?? '')
  if (!tag || (version !== undefined && tag[1] !== version)) throw new Error('The release tag does not match the requested stable version')
  const actual = tag[1]
  const packageName = `dsh-provider-codexcli-${actual}.tgz`
  const assets = Array.isArray(release.assets) ? release.assets : []
  const asset = name => {
    const matches = assets.filter(item => item?.name === name && typeof item?.browser_download_url === 'string')
    if (matches.length !== 1) throw new Error(`Official release v${actual} is missing asset ${name}`)
    return matches[0]
  }
  const names = [packageName, CHECKSUM_FILE, RELEASE_NOTES_NAME, UPDATE_TOOL_NAME]
  for (const name of names) asset(name)
  return { version: actual, tag: release.tag_name, packageName, packageAsset: asset(packageName), sumsAsset: asset(CHECKSUM_FILE) }
}

async function fetchAsset(asset, fetchImpl, asText = false) {
  let response
  try { response = await fetchImpl(asset.browser_download_url, { headers: { 'User-Agent': 'dsh-provider-codexcli-update' } }); }
  catch (error) { throw new Error(`Cannot download ${asset.name}: ${error instanceof Error ? error.message : String(error)}`) }
  if (!response.ok) throw new Error(`Cannot download ${asset.name}: HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!asText) return bytes
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw new Error(`${CHECKSUM_FILE} is not valid UTF-8`) }
}

export function parseChecksums(text) {
  const entries = new Map()
  for (const line of text.split(/\r?\n/u)) {
    if (line.length === 0) continue
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/u.exec(line)
    if (!match) throw new Error(`${CHECKSUM_FILE} contains a malformed line`)
    const digest = match[1].toLowerCase()
    const name = match[2]
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || /\p{Cc}/u.test(name)) throw new Error(`${CHECKSUM_FILE} contains an unsafe asset name`)
    if (entries.has(name)) throw new Error(`${CHECKSUM_FILE} repeats ${name}`)
    entries.set(name, digest)
  }
  if (entries.size === 0) throw new Error(`${CHECKSUM_FILE} is empty`)
  return entries
}

async function releaseChecksum(release, fetchImpl) {
  const checksums = parseChecksums(await fetchAsset(release.sumsAsset, fetchImpl, true))
  const expected = checksums.get(release.packageName)
  if (expected === undefined) throw new Error(`${CHECKSUM_FILE} does not list ${release.packageName}`)
  return expected
}

export async function checkUpdate({ current, version, fetchImpl = globalThis.fetch } = {}) {
  if (current !== undefined) validVersion(current, 'current version')
  if (version !== undefined) validVersion(version, 'target version')
  const release = await fetchRelease(version, fetchImpl)
  if (release === null) return { status: 'no-release', current: current ?? null, version: version ?? null, updateAvailable: false }
  const expected = await releaseChecksum(release, fetchImpl)
  const status = current === undefined ? 'available' : compareVersions(current, release.version) < 0 ? 'update-available' : 'up-to-date'
  return {
    status, current: current ?? null, version: release.version, updateAvailable: status === 'update-available',
    package: release.packageName, sha256: expected,
  }
}

function localPackage(path, expected) {
  let stat
  try { stat = lstatSync(path) } catch (error) { if (error?.code === 'ENOENT') return 'missing'; throw error }
  if (stat.isSymbolicLink() || !stat.isFile()) return 'conflict'
  return sha256(readFileSync(path)) === expected ? 'same' : 'conflict'
}

function publishPackage(path, bytes, expected) {
  mkdirSync(dirname(path), { recursive: true })
  const temp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(5).toString('hex')}.partial`)
  try {
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 })
    try { linkSync(temp, path) } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      if (localPackage(path, expected) !== 'same') throw new Error(`Existing file ${path} does not match ${CHECKSUM_FILE}; it was left unchanged`)
      return 'same'
    }
    return 'written'
  } finally {
    try { unlinkSync(temp) } catch {}
  }
}

export async function downloadUpdate({ current, version, outputRoot, fetchImpl = globalThis.fetch } = {}) {
  if (current !== undefined) validVersion(current, 'current version')
  if (version !== undefined) validVersion(version, 'target version')
  const release = await fetchRelease(version, fetchImpl)
  if (release === null) return { status: 'no-release', current: current ?? null, version: version ?? null, downloaded: false, path: null }
  if (version === undefined && current !== undefined && compareVersions(current, release.version) >= 0) {
    return { status: 'up-to-date', current, version: release.version, downloaded: false, path: null }
  }
  const expected = await releaseChecksum(release, fetchImpl)
  const path = join(resolve(outputRoot ?? join(homedir(), '.dsh', 'plugin-packages')), 'dsh-provider-codexcli', release.version, release.packageName)
  const existing = localPackage(path, expected)
  if (existing === 'same') {
    return { status: 'already-downloaded', current: current ?? null, version: release.version, downloaded: false, path, sha256: expected, install: installLines(path) }
  }
  if (existing === 'conflict') throw new Error(`Existing file ${path} does not match ${CHECKSUM_FILE}; it was left unchanged`)
  const bytes = await fetchAsset(release.packageAsset, fetchImpl)
  const actual = sha256(bytes)
  if (actual !== expected) throw new Error(`Downloaded package SHA-256 ${actual} does not match ${CHECKSUM_FILE} (${expected}); nothing was saved`)
  const published = publishPackage(path, bytes, expected)
  return {
    status: published === 'written' ? 'downloaded' : 'already-downloaded', current: current ?? null,
    version: release.version, downloaded: published === 'written', path, sha256: expected, install: installLines(path),
  }
}

const HELP = [
  'Usage:',
  '  node dsh-provider-codexcli-update.mjs check [--current X.Y.Z] [--version X.Y.Z]',
  '  node dsh-provider-codexcli-update.mjs download [--current X.Y.Z] [--version X.Y.Z] [--output DIR]',
  '',
  'check    Checks the latest official GitHub Release, or one exact version.',
  'download Downloads the exact version package, verifies SHA256SUMS and its digest, then saves it under a versioned path.',
  '         Default root: ~/.dsh/plugin-packages. Use --output DIR to choose another root.',
  '',
  'Installing and rolling back are done by DSH. This tool never edits a profile or lock file.',
].join('\n')

export async function runCli(argv, { fetchImpl = globalThis.fetch, log = console.log, error = console.error } = {}) {
  let parsed
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true, strict: true,
      options: { help: { type: 'boolean', short: 'h' }, current: { type: 'string' }, version: { type: 'string' }, output: { type: 'string' } },
    })
  } catch (caught) { error(`ERROR: ${caught.message}\n\n${HELP}`); return 2 }
  if (parsed.values.help) { log(HELP); return 0 }
  const [command, ...rest] = parsed.positionals
  try {
    if (!['check', 'download'].includes(command) || rest.length > 0) throw new Error('choose check or download')
    if (command === 'check' && parsed.values.output !== undefined) throw new Error('--output is only for download')
    const result = command === 'check'
      ? await checkUpdate({ current: parsed.values.current, version: parsed.values.version, fetchImpl })
      : await downloadUpdate({ current: parsed.values.current, version: parsed.values.version, outputRoot: parsed.values.output, fetchImpl })
    if (result.status === 'no-release') {
      log(`NO_RELEASE: ${result.version ? `v${result.version} is not an official release` : 'no official release is available yet'}.${command === 'download' ? ' Nothing was downloaded.' : ''}`)
      return command === 'download' ? 1 : 0
    }
    if (result.status === 'update-available') { log(`UPDATE_AVAILABLE: current ${result.current}; official release v${result.version}.`); return 0 }
    if (result.status === 'up-to-date') { log(`UP_TO_DATE: ${command === 'download' ? 'nothing newer than' : 'no newer official release than'} v${result.version}.${command === 'download' ? ' Nothing was downloaded.' : ''}`); return 0 }
    if (result.status === 'available') { log(`RELEASE_AVAILABLE: official v${result.version} (${result.package}).`); return 0 }
    log(`${result.status === 'downloaded' ? 'DOWNLOADED' : 'ALREADY_DOWNLOADED'}: v${result.version}`)
    log(`Path: ${result.path}`)
    log(`SHA-256: ${result.sha256}`)
    log(result.status === 'downloaded' ? 'Verified against SHA256SUMS; existing packages were not overwritten.' : 'Existing package matches SHA256SUMS and was reused; nothing was downloaded.')
    for (const line of result.install) log(line)
    return 0
  } catch (caught) { error(`ERROR: ${caught instanceof Error ? caught.message : String(caught)}`); return 1 }
}

let isDirect = false
try { isDirect = Boolean(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href } catch {}
if (isDirect) process.exitCode = await runCli(process.argv.slice(2))
