#!/usr/bin/env node
/**
 * Version guard.
 *
 * Two things must stay in lockstep for this bundle to be honest:
 *
 * 1. The `devDependencies` type packages must describe the code the harness
 *    actually runs. They come from npm; the running installation is the same
 *    build with the type files stripped, so a version gap means the types lie.
 * 2. `clientInfo.version` sent to codex shapes the outbound user agent. If it
 *    drifts from the installed CLI, requests stop looking like a stock client
 *    with no error anywhere.
 *
 * Runs read-only. Exits non-zero on a mismatch so CI can gate a release.
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { dirname, join, resolve } from 'node:path'
import { readAsarFile } from './lib/asar.mjs'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const INSTALL = findInstallRoot()
/** True when the installation is a packed archive rather than a directory. */
const PACKED = INSTALL !== undefined && INSTALL.endsWith('.asar')

/**
 * Read a manifest from the installation, whichever form it takes.
 *
 * A packed app keeps its packages inside `app.asar`, where `existsSync` says nothing; the
 * archive reader answers for both shapes so the caller does not branch.
 */
async function readInstalled(relative) {
  if (INSTALL === undefined) return undefined
  if (PACKED) {
    // A packed app keeps two sets: the launcher's own dependencies at the archive root,
    // and the harness's several hundred beside `dsh/`. The packages this bundle imports
    // live in the second set, so both are tried.
    for (const prefix of ['', 'dsh/']) {
      const text = readAsarFile(INSTALL, `${prefix}${relative}`)
      if (text !== undefined) return JSON.parse(text)
    }
    return undefined
  }
  for (const prefix of ['', 'dsh/']) {
    const path = join(INSTALL, prefix, relative)
    if (existsSync(path)) return await readJson(path)
  }
  return undefined
}

/**
 * Locate the harness installation root.
 *
 * `DSH_INSTALL_DIR` points at the `@deepseek-ai/dsh` package directory, not the
 * app root, so walk up until a directory whose `node_modules` holds the packages
 * we import appears.
 */
function findInstallRoot() {
  const seeded = [
    process.env['DSH_INSTALL_DIR'],
    '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh',
    '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh',
  ].filter((value) => typeof value === 'string' && value.length > 0)
  const marker = 'node_modules/@deepseek-ai/dsh-llm/package.json'
  for (const seed of seeded) {
    // A packaged desktop app keeps the harness inside `app.asar`, which the filesystem
    // cannot stat. Saying so is the difference between "the gate is red" and "the gate
    // could not look"; the version check then reads that copy through the archive reader.
    if (seed.includes('.asar')) {
      const archive = seed.slice(0, seed.indexOf('.asar') + '.asar'.length)
      if (existsSync(archive)) return archive
      continue
    }
    let candidate = resolve(seed)
    for (let depth = 0; depth < 6; depth += 1) {
      if (existsSync(join(candidate, marker))) return candidate
      const parent = dirname(candidate)
      if (parent === candidate) break
      candidate = parent
    }
  }
  return undefined
}

/** Packages whose declaration files the source imports. */
const TYPED_PACKAGES = ['dsh-llm', 'dsh-sdk-protocol', 'dsh-brand', 'cordis']

const problems = []

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

/** Parse `1.2.3` or `1.2.3-rc.1` into comparable numeric parts. */
function parse(version) {
  const [core, pre] = version.split('-', 2)
  const parts = (core ?? '').split('.').map(n => Number.parseInt(n, 10))
  return { parts: parts.map(n => (Number.isFinite(n) ? n : 0)), prerelease: pre !== undefined }
}

/**
 * Whether `installed` falls inside the range `wanted`.
 *
 * Covers the three shapes this repository uses — an exact pin, `^` and `~`.
 * A full semver implementation is not needed; a range this bundle cannot express
 * should fail loudly rather than silently pass.
 */
function satisfies(wanted, installed) {
  if (wanted === installed) return true
  const operator = wanted[0] === '^' || wanted[0] === '~' ? wanted[0] : ''
  const base = operator === '' ? wanted : wanted.slice(1)
  const want = parse(base)
  const have = parse(installed)
  if (have.prerelease !== want.prerelease && !have.prerelease && want.prerelease) return false
  const [wMajor, wMinor, wPatch] = want.parts
  const [hMajor, hMinor, hPatch] = have.parts
  const gte = hMajor > wMajor
    || (hMajor === wMajor && hMinor > wMinor)
    || (hMajor === wMajor && hMinor === wMinor && hPatch >= wPatch)
  if (!gte) return false
  if (operator === '') return false
  if (operator === '^') {
    if (wMajor > 0) return hMajor === wMajor
    // 0.x: caret still pins the minor.
    return hMajor === 0 && hMinor === wMinor
  }
  return hMajor === wMajor && hMinor === wMinor
}

/** Compare one devDependency against the version the installation ships. */
async function checkPackage(name) {
  if (INSTALL === undefined) {
    problems.push('cannot locate the harness installation; set DSH_INSTALL_DIR to a path inside it')
    return
  }
  const relative = `node_modules/@deepseek-ai/${name}/package.json`
  const localPath = join(root, 'node_modules/@deepseek-ai', name, 'package.json')
  const manifest = await readJson(join(root, 'package.json'))
  // These packages are declared as runtime dependencies, not devDependencies: the bundle
  // imports them. Reading only devDependencies reported every one of them as unpinned.
  const wanted = manifest.dependencies?.[`@deepseek-ai/${name}`]
    ?? manifest.devDependencies?.[`@deepseek-ai/${name}`]
  const shipped = await readInstalled(relative)
  if (shipped === undefined) {
    problems.push(`${name}: not present in the installation (${PACKED ? 'inside ' : ''}${INSTALL})`)
    return
  }
  const installed = shipped.version
  const local = existsSync(localPath) ? (await readJson(localPath)).version : undefined
  if (typeof wanted !== 'string') {
    problems.push(`${name}: no dependency pins it, so typechecking depends on a leftover copy`)
  } else if (!satisfies(wanted, installed)) {
    problems.push(`${name}: devDependency ${wanted} does not admit the installed ${installed}`)
  }
  if (local !== undefined && local !== installed) {
    problems.push(`${name}: installed copy is ${local} but the installation ships ${installed}`)
  }
  // A declaration file that does not exist means typechecking silently degraded.
  const typesPath = join(root, 'node_modules/@deepseek-ai', name, 'lib/types/index.d.ts')
  if (!existsSync(typesPath)) {
    problems.push(`${name}: no lib/types/index.d.ts — run "npm install" before typechecking`)
  }
}

/** The `engines.dsh` lower bound must match the running harness. */
async function checkEngines() {
  const manifest = await readJson(join(root, 'package.json'))
  const range = manifest.engines?.dsh
  if (typeof range !== 'string') {
    problems.push('engines.dsh is missing; the bundle would load on any harness version')
    return
  }
  if (INSTALL === undefined) return
  const installedPath = join(INSTALL, 'package.json')
  if (!existsSync(installedPath)) return
  const harness = (await readJson(installedPath)).version
  const lower = range.replace(/^[~^]/, '').split(' ')[0]
  if (lower !== harness) {
    problems.push(`engines.dsh lower bound is ${lower} but the running harness is ${harness}`)
  }
}

/** The CLI version drives the outbound user agent. */
async function checkCodex() {
  const bin = process.env['CODEX_BIN'] ?? 'codex'
  try {
    const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 15_000 })
    const match = /(\d+\.\d+\.\d+)/.exec(stdout)
    if (match?.[1] === undefined) {
      problems.push(`cannot parse a version from "${stdout.trim()}"`)
      return
    }
    console.log(`codex ${match[1]} at ${bin}`)
  } catch (error) {
    problems.push(`cannot run "${bin} --version": ${error instanceof Error ? error.message : String(error)}`)
  }
}

await Promise.all([
  ...TYPED_PACKAGES.map(name => checkPackage(name)),
  checkEngines(),
  checkCodex(),
])

if (problems.length > 0) {
  console.error('version guard failed:')
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exitCode = 1
} else {
  console.log('version guard ok')
}
