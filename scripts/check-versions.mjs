#!/usr/bin/env node
/**
 * Version guard.
 *
 * The bundle is typechecked against local rc.1 declaration packages while the packed
 * Desktop app runs rc.2 with declarations stripped. That gap is allowed only through
 * `verified-compat.json`: exact local/installed version pairs, hashes of every local
 * declaration file, vendored reviewed npm tarballs whose own SHA-512 and extracted
 * declaration hashes are computed here. Those version and declaration checks are hard
 * compatibility gates: missing records, changed declarations, broken tarballs or
 * unknown versions fail.
 *
 * Installed runtime files are also compared with the reviewed upstream baseline, but
 * byte drift is informational by default: locally patched hosts are legitimate and
 * unchanged bytes cannot prove API compatibility anyway. Missing runtime entry files
 * still fail. Pass `--strict-runtime` (or use the script directly) when a pristine
 * upstream host installation must be enforced, e.g. for a reproducible release build.
 * The Codex CLI remains pinned through its schema anchor.
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { isDeepStrictEqual, promisify } from 'node:util'
import { dirname, join, relative, resolve } from 'node:path'
import { readAsarFile } from './lib/asar.mjs'
import { checkCodexAnchor, readCodexAnchor } from './lib/codex-anchor.mjs'
import { codexBin } from './lib/codex-bin.mjs'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Fixed compatibility set; manifest cannot silently add or drop entries. */
const COMPAT_PACKAGES = [
  'cordis',
  'cordis-plugin-loader',
  'cosmokit',
  'dsh-brand',
  'dsh-llm',
  'dsh-sdk-protocol',
  'dsh-session',
  'dsh-settings',
  'dsh-sandbox',
  'dsh-sandbox-policy',
  'dsh-working-directory',
  'schemastery',
]

/** Directly declared type/runtime dependencies: package.json must pin them. */
const DIRECT_PACKAGES = new Set([
  'cordis',
  'cordis-plugin-loader',
  'cosmokit',
  'dsh-brand',
  'dsh-llm',
  'dsh-sdk-protocol',
  'dsh-session',
  'dsh-settings',
  'dsh-sandbox-policy',
  'schemastery',
])

/** Explicitly allowed transitive/peer packages; their local installed copy is still verified. */
const TRANSITIVE_PACKAGES = new Set(['dsh-sandbox', 'dsh-working-directory'])

/**
 * Reviewed runtime/source files for each package. Paths under `lib/` are the entry
 * files the bundle imports and must exist; `src/` is optional diagnostic source that
 * a built distribution may omit.
 */
const REQUIRED_RUNTIME_FILES = {
  cordis: ['lib/index.js', 'src/index.ts'],
  'cordis-plugin-loader': ['lib/index.js', 'src/index.ts'],
  cosmokit: ['lib/index.js', 'src/index.ts'],
  'dsh-brand': ['lib/index.js', 'src/index.ts'],
  'dsh-llm': ['lib/index.js', 'src/index.ts'],
  'dsh-sdk-protocol': ['lib/index.js', 'src/index.ts'],
  'dsh-session': ['lib/index.js', 'src/index.ts'],
  'dsh-settings': ['lib/index.js', 'src/index.ts'],
  'dsh-sandbox': ['lib/index.js', 'src/index.ts'],
  'dsh-sandbox-policy': ['lib/index.js', 'src/index.ts'],
  'dsh-working-directory': ['lib/index.js', 'src/index.ts'],
  schemastery: ['lib/index.mjs', 'lib/index.cjs', 'src/index.ts'],
}

function findInstallRoot() {
  const explicit = process.env.DSH_INSTALL_DIR
  const seeded = explicit !== undefined && explicit.trim().length > 0
    ? [explicit]
    : [
        '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh',
        '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh',
      ]
  const marker = 'node_modules/@deepseek-ai/dsh-llm/package.json'
  for (const seed of seeded) {
    if (seed.includes('.asar')) {
      const archive = seed.slice(0, seed.indexOf('.asar') + '.asar'.length)
      // The packed harness lives under dsh/; a launcher copy at archive root is not
      // our harness and must never satisfy the guard by accident.
      if (existsSync(archive) && readAsarFile(archive, `dsh/${marker}`) !== undefined) return archive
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

const INSTALL = findInstallRoot()
const PACKED = INSTALL !== undefined && INSTALL.endsWith('.asar')
/** One locked root (harness root inside app.asar or install dir); no cross-root fallback. */
const INSTALL_PREFIX = PACKED ? 'dsh/' : ''
const problems = []
const runtimeDrift = []
const strictRuntime = process.argv.includes('--strict-runtime')
let compatibilitySummary

function readInstalledRaw(relativePath) {
  if (INSTALL === undefined) return undefined
  const path = `${INSTALL_PREFIX}${relativePath}`
  if (PACKED) return readAsarFile(INSTALL, path)
  const full = join(INSTALL, path)
  return existsSync(full) ? readFileSync(full, 'utf8') : undefined
}

function readInstalled(relativePath) {
  const text = readInstalledRaw(relativePath)
  return text === undefined ? undefined : JSON.parse(text)
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

function sha256Bytes(value) {
  return createHash('sha256').update(value).digest('hex')
}

function sha256File(path) {
  return sha256Bytes(readFileSync(path))
}

function walkFiles(directory) {
  const out = []
  if (!existsSync(directory)) return out
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(path))
    else out.push(path)
  }
  return out
}

/** Read every local declaration file under lib/types as relative path -> sha256. */
function declarationsFromDirectory(directory) {
  const out = {}
  for (const path of walkFiles(directory).filter(path => path.endsWith('.d.ts')).sort()) {
    out[relative(directory, path).replaceAll('\\', '/')] = sha256File(path)
  }
  return out
}

function isSha256Hex(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

function isIntegrity(value) {
  return typeof value === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(value)
}

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
}

/**
 * Read declaration hashes out of a gzipped npm tarball.
 *
 * npm tarballs use ordinary ustar headers for these package/lib/types paths. We parse
 * the 512-byte headers ourselves rather than trusting manifest-provided hashes.
 */
function tarballDeclarations(path) {
  const tar = gunzipSync(readFileSync(path))
  const out = {}
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const field = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/, '').trim()
    const name = field(0, 100)
    const prefix = field(345, 155)
    const size = Number.parseInt(field(124, 12) || '0', 8)
    const type = String.fromCharCode(header[156] || 48)
    if (!Number.isFinite(size) || size < 0) throw new Error('malformed tar entry size')
    const fullName = prefix.length > 0 ? `${prefix}/${name}` : name
    const dataStart = offset + 512
    if ((type === '0' || type === '\0') && fullName.startsWith('package/lib/types/') && fullName.endsWith('.d.ts')) {
      const relativePath = fullName.slice('package/lib/types/'.length)
      out[relativePath] = sha256Bytes(tar.subarray(dataStart, dataStart + size))
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return out
}

/** Parse `1.2.3` or `1.2.3-rc.1` into core parts and prerelease identifiers. */
function parse(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version)
  if (match === null) return undefined
  return {
    parts: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

function compareParsed(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a.parts[i] !== b.parts[i]) return a.parts[i] < b.parts[i] ? -1 : 1
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i += 1) {
    const left = a.prerelease[i]
    const right = b.prerelease[i]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left === right) continue
    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)
    if (leftNumeric && rightNumeric) return Number(left) < Number(right) ? -1 : 1
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    return left < right ? -1 : 1
  }
  return 0
}

/** Semver subset for exact pins, caret and tilde, including prerelease ordering/gating. */
function satisfies(wanted, installed) {
  if (wanted === installed) return true
  const match = /^([\^~])?(.+)$/.exec(wanted)
  const operator = match?.[1] ?? ''
  const base = match?.[2]
  if (operator === '' || base === undefined) return false
  const want = parse(base)
  const have = parse(installed)
  if (want === undefined || have === undefined) return false
  if (compareParsed(have, want) < 0) return false
  if (operator === '^') {
    if (want.parts[0] > 0) {
      if (have.parts[0] !== want.parts[0]) return false
    } else if (have.parts[0] !== 0 || have.parts[1] !== want.parts[1]) {
      return false
    }
  } else if (have.parts[0] !== want.parts[0] || have.parts[1] !== want.parts[1]) {
    return false
  }
  if (have.prerelease.length > 0) {
    if (want.prerelease.length === 0) return false
    if (have.parts.some((part, index) => part !== want.parts[index])) return false
  }
  return true
}

/** Check the reviewed three-layer compatibility manifest against this checkout/runtime. */
async function checkCompatibility() {
  let manifest
  try {
    manifest = await readJson(join(root, 'verified-compat.json'))
  } catch (error) {
    problems.push(`verified-compat.json is unreadable: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  if (manifest.schemaVersion !== 1) problems.push(`verified-compat.json schemaVersion is ${String(manifest.schemaVersion)}, expected 1`)
  if (!isValidDate(manifest.verifiedAt)) {
    problems.push('verified-compat.json has no valid calendar YYYY-MM-DD verifiedAt date')
  }
  if (INSTALL === undefined) {
    problems.push('cannot locate the harness installation; set DSH_INSTALL_DIR to a valid path inside it')
    return
  }
  const harness = readInstalled('node_modules/@deepseek-ai/dsh/package.json')
  if (harness === undefined) {
    problems.push('cannot read the installed @deepseek-ai/dsh package manifest')
  } else if (harness.version !== manifest.installedDshVersion) {
    problems.push(`installed DSH is ${harness.version}, verified-compat.json records ${String(manifest.installedDshVersion)}`)
  }
  const packages = manifest.packages
  if (packages === null || typeof packages !== 'object') {
    problems.push('verified-compat.json packages must be an object')
    return
  }
  const keys = Object.keys(packages).sort()
  const expected = [...COMPAT_PACKAGES].sort()
  if (!isDeepStrictEqual(keys, expected)) {
    problems.push(`verified-compat.json package set differs from the fixed set: got [${keys.join(', ')}], expected [${expected.join(', ')}]`)
  }
  const pkgJson = await readJson(join(root, 'package.json'))
  for (const name of COMPAT_PACKAGES) {
    const entry = packages[name]
    if (entry === null || typeof entry !== 'object') {
      problems.push(`${name}: missing record in verified-compat.json`)
      continue
    }
    const localRoot = join(root, 'node_modules/@deepseek-ai', name)
    const localPkgPath = join(localRoot, 'package.json')
    if (!existsSync(localPkgPath)) {
      problems.push(`${name}: local package is not installed (run npm ci)`)
      continue
    }
    const localPkg = await readJson(localPkgPath)
    if (localPkg.version !== entry.localVersion) {
      problems.push(`${name}: local version is ${localPkg.version}, verified record is ${String(entry.localVersion)}`)
    }
    const installedPkg = readInstalled(`node_modules/@deepseek-ai/${name}/package.json`)
    if (installedPkg === undefined) {
      problems.push(`${name}: not present in the installation`)
    } else if (installedPkg.version !== entry.installedVersion) {
      problems.push(`${name}: installed version is ${installedPkg.version}, verified record is ${String(entry.installedVersion)}`)
    }
    const wanted = pkgJson.dependencies?.[`@deepseek-ai/${name}`] ?? pkgJson.devDependencies?.[`@deepseek-ai/${name}`]
    if (DIRECT_PACKAGES.has(name)) {
      if (typeof wanted !== 'string') {
        problems.push(`${name}: direct dependency declaration is missing from package.json`)
      } else if (!satisfies(wanted, localPkg.version)) {
        problems.push(`${name}: declared range ${wanted} does not admit local ${localPkg.version}`)
      }
    } else if (!TRANSITIVE_PACKAGES.has(name)) {
      problems.push(`${name}: not classified as direct or allowed transitive package`)
    }
    // Layer 1: every local declaration file must match the reviewed record exactly.
    const actualLocal = declarationsFromDirectory(join(localRoot, 'lib/types'))
    if (Object.keys(actualLocal).length === 0) {
      problems.push(`${name}: no local lib/types declarations to verify`)
    } else if (!isDeepStrictEqual(actualLocal, entry.localDeclarations)) {
      problems.push(`${name}: local declaration files differ from verified-compat.json`)
    }
    // Layer 2: independently hash the vendored reviewed tarball and extract its
    // declaration hashes from actual tar bytes; neither may be trusted from the manifest.
    const tarball = entry.reviewedTarball
    if (tarball === null || typeof tarball !== 'object') {
      problems.push(`${name}: missing reviewedTarball record`)
    } else {
      const expectedSpec = `@deepseek-ai/${name}@${installedPkg?.version ?? entry.installedVersion}`
      if (tarball.spec !== expectedSpec) {
        problems.push(`${name}: reviewedTarball.spec must equal ${expectedSpec}`)
      }
      if (!isIntegrity(tarball.integrity)) {
        problems.push(`${name}: reviewedTarball integrity is missing or malformed`)
      }
      if (typeof tarball.tarball !== 'string' || !tarball.tarball.startsWith('compat/tarballs/')
        || tarball.tarball.includes('..')) {
        problems.push(`${name}: reviewedTarball.tarball path is missing or outside compat/tarballs/`)
      } else {
        const tarballPath = resolve(root, tarball.tarball)
        if (!existsSync(tarballPath)) {
          problems.push(`${name}: reviewed tarball is missing at ${tarball.tarball}`)
        } else {
          const actualIntegrity = `sha512-${createHash('sha512').update(readFileSync(tarballPath)).digest('base64')}`
          if (actualIntegrity !== tarball.integrity) {
            problems.push(`${name}: reviewed tarball SHA-512 does not match verified-compat.json`)
          }
          try {
            const actualTarballDeclarations = tarballDeclarations(tarballPath)
            if (Object.keys(actualTarballDeclarations).length === 0) {
              problems.push(`${name}: reviewed tarball contains no declaration files under package/lib/types`)
            } else if (!isDeepStrictEqual(actualTarballDeclarations, tarball.declarations)) {
              problems.push(`${name}: extracted tarball declaration hashes differ from verified-compat.json`)
            } else if (!isDeepStrictEqual(actualTarballDeclarations, actualLocal)) {
              problems.push(`${name}: reviewed tarball declarations do not match local declarations`)
            }
          } catch (error) {
            problems.push(`${name}: cannot read reviewed tarball declarations: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
    }
    // Layer 3: compare installed runtime files with the reviewed upstream baseline.
    // The manifest shape and hash format stay hard checks; byte drift is informative
    // unless --strict-runtime is requested. Local host patches are not compatibility
    // failures by themselves and are never allow-listed by a special marker.
    const runtimeFiles = entry.installedRuntimeFiles
    const requiredFiles = REQUIRED_RUNTIME_FILES[name]
    if (runtimeFiles === null || typeof runtimeFiles !== 'object') {
      problems.push(`${name}: installedRuntimeFiles record is missing`)
    } else if (!isDeepStrictEqual(Object.keys(runtimeFiles).sort(), [...requiredFiles].sort())) {
      problems.push(`${name}: installedRuntimeFiles set differs from the locked required set [${requiredFiles.join(', ')}]`)
    } else {
      for (const relativePath of requiredFiles) {
        const expectedHash = runtimeFiles[relativePath]
        if (!isSha256Hex(expectedHash)) {
          problems.push(`${name}: installedRuntimeFiles[${relativePath}] is not a SHA-256 hex digest`)
          continue
        }
        const text = readInstalledRaw(`node_modules/@deepseek-ai/${name}/${relativePath}`)
        if (text === undefined) {
          if (!relativePath.startsWith('src/')) {
            problems.push(`${name}: required installed runtime entry ${relativePath} is unavailable`)
          } else if (strictRuntime) {
            problems.push(`${name}: installed runtime file ${relativePath} is unavailable`)
          } else {
            runtimeDrift.push(`${name}/${relativePath} (optional source absent)`)
          }
        } else if (sha256Bytes(Buffer.from(text, 'utf8')) !== expectedHash) {
          if (strictRuntime) {
            problems.push(`${name}: installed runtime file ${relativePath} changed from verified-compat.json`)
          } else {
            runtimeDrift.push(`${name}/${relativePath}`)
          }
        }
      }
    }
  }
  if (problems.length === 0) {
    compatibilitySummary = `type-surface verified: DSH ${manifest.installedDshVersion} with ${COMPAT_PACKAGES.length} packages at ${manifest.verifiedAt}`
  }
}

/** The `engines.dsh` lower bound must be a single caret range matching installed DSH. */
async function checkEngines() {
  const manifest = await readJson(join(root, 'package.json'))
  const range = manifest.engines?.dsh
  if (typeof range !== 'string') {
    problems.push('engines.dsh is missing; the bundle would load on any harness version')
    return
  }
  const match = /^\^(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(range.trim())
  if (match === null) {
    problems.push(`engines.dsh must be one caret range, got ${JSON.stringify(range)}`)
    return
  }
  if (INSTALL === undefined) return
  const harness = readInstalled('node_modules/@deepseek-ai/dsh/package.json')
  if (harness === undefined) {
    problems.push('engines.dsh cannot be checked: installed @deepseek-ai/dsh manifest is unreadable')
    return
  }
  if (match[1] !== harness.version) {
    problems.push(`engines.dsh lower bound is ${match[1]} but the running harness is ${harness.version}`)
  }
}

/** Runtime packages added for agent activity must match both the dev install and the running harness. */
async function checkV020Dependencies() {
  const pkg = await readJson(join(root, 'package.json'))
  for (const name of [
    '@deepseek-ai/dsh-storage-domain',
    '@deepseek-ai/dsh-typert-protocol',
    'zod',
  ]) {
    const declared = pkg.devDependencies?.[name]
    const localPath = join(root, 'node_modules', name, 'package.json')
    const installed = readInstalled(`node_modules/${name}/package.json`)
    if (typeof declared !== 'string') {
      problems.push(`${name}: v0.2 runtime dependency declaration is missing`)
      continue
    }
    if (!existsSync(localPath)) {
      problems.push(`${name}: v0.2 runtime dependency is not installed locally (run npm ci)`)
      continue
    }
    const local = await readJson(localPath)
    if (!satisfies(declared, local.version)) {
      problems.push(`${name}: declared ${declared} does not admit local ${local.version}`)
    }
    if (installed === undefined) {
      problems.push(`${name}: not present in the harness installation`)
    } else if (installed.version !== local.version) {
      problems.push(`${name}: local ${local.version} differs from harness ${installed.version}`)
    }
  }
}

/** The CLI version drives outbound user agent; schema anchor is part of this guard. */
async function checkCodex() {
  const bin = codexBin()
  let anchor
  try {
    anchor = readCodexAnchor(root)
    for (const problem of checkCodexAnchor(root, anchor)) {
      problems.push(`schema anchor: ${problem}`)
    }
  } catch (error) {
    problems.push(`cannot read the Codex schema anchor: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 15_000 })
    const match = /^codex-cli\s+(\d+\.\d+\.\d+)$/.exec(stdout.trim())
    if (match?.[1] === undefined) {
      problems.push(`cannot read an exact codex-cli X.Y.Z version from "${stdout.trim()}"`)
      return
    }
    if (anchor !== undefined && match[1] !== anchor.codexVersion) {
      problems.push(`codex ${match[1]} at ${bin} does not match anchor ${anchor.codexVersion}`)
    } else {
      console.log(`codex ${match[1]} at ${bin} (anchor ${anchor?.codexVersion ?? 'missing'})`)
    }
  } catch (error) {
    problems.push(`cannot run "${bin} --version": ${error instanceof Error ? error.message : String(error)}`)
  }
}

if (INSTALL === undefined) {
  problems.push('cannot locate the harness installation; set DSH_INSTALL_DIR to a valid path inside it')
}

await checkCompatibility()
await checkV020Dependencies()
await Promise.all([checkEngines(), checkCodex()])

if (problems.length > 0) {
  console.error('version guard failed:')
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exitCode = 1
} else {
  if (compatibilitySummary !== undefined) console.log(compatibilitySummary)
  if (runtimeDrift.length > 0) {
    console.log(`runtime baseline differs: ${runtimeDrift.length} file(s) (informational; pass --strict-runtime to require upstream bytes)`)
    for (const file of runtimeDrift) console.log(`  ${file}`)
  }
  console.log('version guard ok')
}
