/** D1b: prove DSH launcher, entry, install root and host modules come from one runtime source. */
import { execFileSync, spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { readAsarFile } from './asar.mjs'

const DESKTOP_DIRECT_IMPORT = '@deepseek-ai/dsh/lib/bin.js'
const ESM_RESOLVE_HELPER = fileURLToPath(new URL('./esm-resolve-helper.mjs', import.meta.url))

export class DshSourceError extends Error { constructor(message, reason = 'unpaired') { super(message); this.name = 'DshSourceError'; this.code = 'DSH_SOURCE'; this.reason = reason } }
const HOST_MODULES = ['dsh', 'dsh-llm', 'dsh-agent-preset', 'dsh-base', 'dsh-headless', 'dsh-sdk-protocol']
const HOST_RUNTIME_ENTRIES = { dsh: ['lib/bin.js'], 'dsh-llm': ['lib/index.js'], 'dsh-agent-preset': ['lib/index.js'], 'dsh-base': ['lib/index.js'], 'dsh-headless': ['lib/index.js'], 'dsh-sdk-protocol': ['lib/index.js'] }
function asarSplit(path) { let index = -1; for (let at = path.indexOf('.asar'); at >= 0; at = path.indexOf('.asar', at + 1)) { const after = path[at + 5]; if (after === undefined || after === '/' || after === '\\') { index = at; break } } if (index < 0) return undefined; const archive = path.slice(0, index + 5); const rest = path.slice(index + 6).replace(/^[/\\]+/, ''); return { archive, inner: rest.replaceAll('\\', '/') } }
function virtualRead(path) { const split = asarSplit(path); if (split === undefined) { try { return readFileSync(path) } catch { return undefined } } if (!existsSync(split.archive)) return undefined; try { return readAsarFile(split.archive, split.inner) } catch { return undefined } }
function virtualExists(path) { const split = asarSplit(path); if (split === undefined) return existsSync(path); return virtualRead(path) !== undefined }
function realOrVirtual(path) { const split = asarSplit(path); if (split !== undefined) return `${realpathSync(split.archive)}/${split.inner}`.replace(/\/+$/, ''); return realpathSync(path) }
function markerOk(root) { return HOST_MODULES.every(name => { const raw = virtualRead(join(root, name, 'package.json')); if (raw === undefined) return false; try { const pkg = JSON.parse(String(raw)); return typeof pkg.version === 'string' } catch { return false } }) }
function nearestModules(start) {
  let candidate = resolve(start)
  for (let depth = 0; depth < 12; depth += 1) {
    const nested = join(candidate, 'node_modules/@deepseek-ai')
    if (markerOk(nested)) return nested
    if (markerOk(candidate)) return candidate
    const parent = dirname(candidate); if (parent === candidate) break
    candidate = parent
  }
  return undefined
}
const rootFromModules = modulesRoot => resolve(modulesRoot, '..', '..')
function realLauncher(path, label) {
  let real; try { real = realpathSync(path) } catch { throw new DshSourceError(`${label} does not exist: ${path}`, 'missing-entry') }
  let st; try { st = statSync(real) } catch { throw new DshSourceError(`${label} is unreadable: ${path}`, 'broken-entry') }
  if (!st.isFile()) throw new DshSourceError(`${label} is not a regular executable file: ${path}`, 'broken-entry')
  return real
}
function readVersion(realBin) {
  let out
  try { out = execFileSync(realBin, ['--version'], { encoding: 'utf8', timeout: 15_000, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: '/nonexistent', CODEX_HOME: '/nonexistent' } }).trim() } catch { throw new DshSourceError('launcher --version failed', 'bad-version') }
  if (!/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(out)) throw new DshSourceError(`launcher returned invalid exact version: ${JSON.stringify(out.slice(0, 80))}`, 'bad-version')
  return out
}
const ALLOWED_ENTRY_RELATIVE = [
  'app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js',
  'app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js',
  'app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js',
]
function escapeRegExp(text) { return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }
function isRegularFile(path) { try { return statSync(path).isFile() } catch { return false } }
function expandProvableEntry(raw, resources, realBin) {
  const expanded = raw
    .replaceAll('${resources}', resources)
    .replaceAll('$resources', resources)
    .replaceAll('${0%/*}', dirname(realBin))
    .replaceAll('$(dirname "$0")', dirname(realBin))
  if (!expanded.startsWith('/') || expanded.includes('$')) return undefined
  const candidate = resolve(expanded)
  // The launcher may only name one of the provable literals under its own
  // resources root (or a symlinked path canonicalizing to one). Physical
  // ownership of the selected entry is checked separately so a symlink cannot
  // redirect the entry to another installation.
  let canonical
  try { canonical = realpathSync(candidate) } catch { /* virtual ASAR or missing candidate stays lexical */ }
  if (!ALLOWED_ENTRY_RELATIVE.some(rel => candidate === resolve(resources, rel) || canonical === resolve(resources, rel))) return undefined
  return candidate
}
function withinPath(root, path) { return path === root || path.startsWith(`${root.replace(/\/+$/, '')}/`) }
function runtimeDeclarationTargets(name, manifest, packageRoot) {
  const targets = []
  const addString = value => { if (typeof value === 'string' && !value.includes('*')) targets.push(value) }
  const unprovable = what => { throw new DshSourceError(`host package ${name} manifest declares an unprovable ${what} runtime shape`, 'unprovable-entry') }
  if (typeof manifest.bin === 'string') addString(manifest.bin)
  else if (manifest.bin !== null && typeof manifest.bin === 'object' && !Array.isArray(manifest.bin)) {
    for (const value of Object.values(manifest.bin)) addString(value)
  }
  if (typeof manifest.main === 'string' && manifest.main.trim().length > 0) addString(manifest.main)
  const collect = (value, kind) => {
    if (typeof value === 'string') { addString(value); return }
    if (Array.isArray(value)) {
      if (value.length === 0) unprovable(`${kind} array`);
      for (const item of value) collect(item, kind)
      return
    }
    if (value === null) return
    if (typeof value !== 'object') unprovable(`${kind} target`)
    for (const [condition, subpath] of Object.entries(value)) {
      if (condition === 'types' || condition === 'typings') continue
      collect(subpath, kind)
    }
  }
  const exp = manifest.exports
  if (typeof exp === 'string') collect(exp, 'exports root')
  else if (Array.isArray(exp)) collect(exp, 'exports root')
  else if (exp !== null && typeof exp === 'object') {
    const keys = Object.keys(exp)
    if (Object.hasOwn(exp, '.')) collect(exp['.'], 'exports root')
    else if (!keys.some(key => key.startsWith('.'))) collect(exp, 'exports root')
    if (name === 'dsh' && Object.hasOwn(exp, './lib/bin.js')) collect(exp['./lib/bin.js'], 'exports ./lib/bin.js mapping')
  } else if (exp !== undefined) unprovable('exports root')
  // With neither a runtime exports root nor a non-empty main, Node resolves the
  // package root to ./index.js. If that file exists it is an actual runtime entry
  // and must be owned by this package just like the locked/manifest entries.
  const hasRuntimeMain = typeof manifest.main === 'string' && manifest.main.trim().length > 0
  if (manifest.exports === undefined && !hasRuntimeMain && virtualExists(join(packageRoot, 'index.js'))) addString('index.js')
  return [...new Set(targets)]
}
// ASAR virtual entries cannot be resolved by a plain Node process. Keep this path
// intentionally small: only an unambiguous exact/native/simple mapping whose active
// ESM branch yields one package-relative target is accepted. Competing patterns,
// unknown condition shapes, URL-like targets and blocked/null branches are refused.
function selectAsarRuntimeTarget(value, wildcard, packageName) {
  const unprovable = detail => { throw new DshSourceError(`host package ${packageName} direct import ${detail}`, 'unprovable-entry') }
  if (value === null) unprovable('is explicitly disabled for ESM import')
  if (typeof value === 'string') {
    if (wildcard !== undefined) {
      const captureSegments = wildcard.split('/')
      if (captureSegments.some(segment => segment === '' || segment === '.' || segment === '..' || segment.toLowerCase() === 'node_modules')) unprovable('pattern capture contains an invalid package-relative path segment')
    }
    if ((value.match(/\*/g)?.length ?? 0) > (wildcard === undefined ? 0 : 1)) unprovable('target has an unprovable wildcard shape')
    const mapped = wildcard === undefined ? value : value.replaceAll('*', wildcard)
    if (!mapped.startsWith('./') || mapped.includes('\\') || /[?#%]/.test(mapped)) unprovable('target is not a provable package-relative runtime path')
    const segments = mapped.slice(2).split('/')
    if (segments.some(segment => segment === '' || segment === '.' || segment === '..' || segment.toLowerCase() === 'node_modules')) unprovable('target contains an invalid package-relative path segment')
    return mapped
  }
  if (Array.isArray(value)) unprovable('uses an unprovable fallback array')
  if (typeof value !== 'object') unprovable('target has an unprovable shape')
  for (const [condition, subpath] of Object.entries(value)) {
    if (condition === 'types' || condition === 'typings' || condition === 'browser' || condition === 'require') continue
    // Unknown or version-dependent conditions may be active in the target Electron
    // runtime (for example node-addons/module-sync). Never skip them and fall through
    // to default: that could accept a branch real ESM rejects.
    if (condition !== 'default' && condition !== 'node' && condition !== 'import') unprovable(`uses unprovable condition ${condition}`)
    return selectAsarRuntimeTarget(subpath, wildcard, packageName)
  }
  unprovable('has no active ESM import branch')
}
function resolveAsarRuntimeTarget(manifest, subpath, packageName) {
  const exp = manifest.exports
  if (exp === undefined) return [subpath]
  if (exp === null || typeof exp !== 'object' || Array.isArray(exp)) {
    throw new DshSourceError(`host package ${packageName} does not expose direct import ${subpath} through a provable runtime export`, 'unprovable-entry')
  }
  const exportKeys = Object.keys(exp)
  const hasSubpathKeys = exportKeys.some(key => key.startsWith('.'))
  const hasConditionKeys = exportKeys.some(key => !key.startsWith('.'))
  if (hasSubpathKeys && hasConditionKeys) throw new DshSourceError(`host package ${packageName} exports mixes subpath and condition keys`, 'unprovable-entry')
  if (!hasSubpathKeys) throw new DshSourceError(`host package ${packageName} does not expose direct import ${subpath} through a provable runtime export`, 'unprovable-entry')
  if (Object.hasOwn(exp, subpath)) return [selectAsarRuntimeTarget(exp[subpath], undefined, packageName)]
  const matches = []
  for (const key of Object.keys(exp)) {
    if (!key.startsWith('.')) continue
    const star = key.indexOf('*')
    if (star < 0 || key.indexOf('*', star + 1) >= 0) continue
    const prefix = key.slice(0, star); const suffix = key.slice(star + 1)
    // Node's pattern match requires at least one character for '*'.
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix) || subpath.length < key.length) continue
    matches.push({ prefix, suffix, wildcard: subpath.slice(prefix.length, subpath.length - suffix.length), value: exp[key] })
  }
  if (matches.length !== 1) throw new DshSourceError(`host package ${packageName} direct import ${subpath} has ${matches.length === 0 ? 'no' : 'ambiguous'} provable runtime export`, 'unprovable-entry')
  const best = matches[0]
  return [selectAsarRuntimeTarget(best.value, best.wildcard, packageName)]
}
function resolvePhysicalDirectDependency(entry, realRoot) {
  const unprovable = detail => { throw new DshSourceError(`known direct import ${DESKTOP_DIRECT_IMPORT} ${detail}`, 'unprovable-entry') }
  let child
  try {
    const env = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: '/nonexistent', CODEX_HOME: '/nonexistent', DSH_HOME: '/nonexistent',
      TMPDIR: process.env.TMPDIR ?? '/tmp', ELECTRON_RUN_AS_NODE: '1',
    }
    if (process.platform === 'win32' && typeof process.env.SystemRoot === 'string') env.SystemRoot = process.env.SystemRoot
    child = spawnSync(process.execPath, ['--experimental-import-meta-resolve', '--no-warnings', ESM_RESOLVE_HELPER, DESKTOP_DIRECT_IMPORT, pathToFileURL(entry).href], {
      encoding: 'utf8', timeout: 5_000, maxBuffer: 64 * 1024, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    })
  } catch { unprovable('resolver helper could not be started') }
  let payload
  try { payload = JSON.parse(String(child.stdout).trim()) } catch { payload = undefined }
  if (child.error !== undefined || child.status !== 0 || payload?.ok !== true || typeof payload.url !== 'string' || !payload.url.startsWith('file:')) {
    const code = payload?.ok === false && typeof payload.code === 'string' ? payload.code : 'ERR_RESOLVER_FAILED'
    unprovable(`cannot be resolved by the trusted ESM resolver (${code})`)
  }
  let targetPath
  try { targetPath = fileURLToPath(payload.url) } catch { unprovable('resolved to an unprovable file URL') }
  let realTarget
  try { realTarget = realpathSync(targetPath) } catch { throw new DshSourceError(`known direct import ${DESKTOP_DIRECT_IMPORT} target is missing or unreadable: ${targetPath}`, 'missing-modules') }
  if (!withinPath(realRoot, realTarget)) throw new DshSourceError(`known direct import ${DESKTOP_DIRECT_IMPORT} resolves outside its proved package: ${realTarget}`, 'mixed-source')
  let targetStat; try { targetStat = statSync(realTarget) } catch { targetStat = undefined }
  if (!targetStat?.isFile()) throw new DshSourceError(`known direct import ${DESKTOP_DIRECT_IMPORT} target is not a regular file: ${realTarget}`, 'missing-modules')
  try { accessSync(realTarget, constants.R_OK) } catch { throw new DshSourceError(`known direct import ${DESKTOP_DIRECT_IMPORT} target is not readable: ${realTarget}`, 'missing-modules') }
  return realTarget
}
/**
 * Non-template explicit JavaScript entries are parsed (no execution) so a known
 * direct import cannot bypass source proof merely because the entry was invoked
 * directly instead of through the Desktop shell template. Dynamic import string
 * literals and no-substitution templates are included; require() of the known
 * target is not proven by the ESM resolver and is refused before execution.
 */
function analyzeExplicitEntry(entry) {
  const raw = virtualRead(entry)
  if (raw === undefined) return { jsLike: false }
  const text = String(raw)
  const extension = extname(entry).toLowerCase()
  const newline = text.indexOf('\n')
  const firstLine = text.startsWith('#!') ? text.slice(2, newline < 0 ? text.length : newline) : ''
  const jsLike = extension === '.js' || extension === '.mjs' || extension === '.cjs' || /\bnode(?:js)?\b/.test(firstLine)
  if (!jsLike) return { jsLike: false }
  const sourceFile = ts.createSourceFile(entry, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  if ((sourceFile.parseDiagnostics?.length ?? 0) > 0) return { jsLike: true, unprovable: 'explicit JavaScript entry cannot be parsed' }
  let known = false
  let requireKnown = false
  const consider = (specifier, kind) => {
    if (specifier !== DESKTOP_DIRECT_IMPORT) return
    if (kind === 'require') requireKnown = true
    else known = true
  }
  const unwrap = node => {
    let current = node
    while (current !== undefined && ts.isParenthesizedExpression(current)) current = current.expression
    return current
  }
  const isRequireCallee = callee => {
    if (callee === undefined) return false
    if (ts.isIdentifier(callee) && callee.text === 'require') return true
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'require') {
      const object = unwrap(callee.expression)
      return object !== undefined && ts.isIdentifier(object) && object.text === 'module'
    }
    if (ts.isElementAccessExpression(callee)) {
      const object = unwrap(callee.expression)
      const key = unwrap(callee.argumentExpression)
      return object !== undefined && ts.isIdentifier(object) && object.text === 'module'
        && key !== undefined && ts.isStringLiteralLike(key) && key.text === 'require'
    }
    return false
  }
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier !== undefined && ts.isStringLiteralLike(node.moduleSpecifier)) {
      consider(node.moduleSpecifier.text, 'esm')
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const argumentsList = node.arguments
      const argument = argumentsList === undefined ? undefined : unwrap(argumentsList[0])
      const callee = unwrap(node.expression)
      if (argument !== undefined && ts.isStringLiteralLike(argument)) {
        if (ts.isCallExpression(node) && callee !== undefined && callee.kind === ts.SyntaxKind.ImportKeyword) consider(argument.text, 'esm')
        else if (isRequireCallee(callee)) consider(argument.text, 'require')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  if (requireKnown) return { jsLike: true, unprovable: `known direct import ${DESKTOP_DIRECT_IMPORT} is loaded through require(), which the ESM source proof does not cover` }
  return { jsLike: true, known }
}
/**
 * Desktop cli.js and other explicit JS entries may statically import
 * @deepseek-ai/dsh/lib/bin.js. Node resolves that package first from a nearer
 * node_modules under the actual entry directory; prove the actually selected
 * package root, manifest and mapped entry stay in the launcher-proven installation
 * before --version may run.
 */
function proveKnownDirectDependency(entry, installRoot, expectedDshVersion) {
  const importer = entry
  let directory = dirname(importer)
  let packageRoot
  while (withinPath(installRoot, directory)) {
    const candidate = join(directory, 'node_modules', '@deepseek-ai', 'dsh')
    if (virtualExists(join(candidate, 'package.json')) || (asarSplit(candidate) === undefined && existsSync(candidate))) { packageRoot = candidate; break }
    if (directory === installRoot) break
    const parent = dirname(directory)
    if (parent === directory || !withinPath(installRoot, parent)) break
    directory = parent
  }
  if (packageRoot === undefined) throw new DshSourceError('known direct import @deepseek-ai/dsh/lib/bin.js has no package under the proved install root', 'missing-modules')
  let realRoot
  try { realRoot = realOrVirtual(packageRoot) } catch { throw new DshSourceError('known direct import dsh package root is missing or unreadable', 'missing-modules') }
  let realInstall
  try { realInstall = realOrVirtual(installRoot) } catch { throw new DshSourceError('proved install root is missing or unreadable', 'missing-modules') }
  if (!withinPath(realInstall, realRoot)) throw new DshSourceError(`known direct import @deepseek-ai/dsh resolves outside the proved install root: ${realRoot}`, 'mixed-source')
  const manifestPath = join(packageRoot, 'package.json')
  let manifestReal
  try { manifestReal = realOrVirtual(manifestPath) } catch { throw new DshSourceError('known direct import dsh package manifest is missing or unreadable', 'missing-modules') }
  if (!withinPath(realRoot, manifestReal)) throw new DshSourceError(`known direct import dsh manifest resolves outside its physical package: ${manifestReal}`, 'mixed-source')
  const rawManifest = virtualRead(manifestPath)
  let manifest
  try { manifest = rawManifest === undefined ? undefined : JSON.parse(String(rawManifest)) } catch { manifest = undefined }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest) || typeof manifest.version !== 'string') throw new DshSourceError('known direct import dsh package manifest is missing or corrupt', 'missing-modules')
  if (manifest.version !== expectedDshVersion) throw new DshSourceError(`known direct import dsh package version ${manifest.version} differs from verified dsh version ${expectedDshVersion}`, 'mixed-version')
  if (asarSplit(realRoot) !== undefined) {
    const targets = resolveAsarRuntimeTarget(manifest, './lib/bin.js', 'dsh')
    if (targets.length === 0) throw new DshSourceError('known direct import dsh/lib/bin.js has no provable runtime target', 'unprovable-entry')
    for (const target of targets) proveRuntimeEntry('dsh', realRoot, target)
    return { packageRoot: realRoot, manifest, targets }
  }
  const target = resolvePhysicalDirectDependency(entry, realRoot)
  return { packageRoot: realRoot, manifest, targets: [target] }
}
function proveRuntimeEntry(name, packageRoot, target) {
  const splitPackage = asarSplit(packageRoot)
  if (splitPackage !== undefined) {
    const archive = splitPackage.archive
    let canonicalArchive
    try { canonicalArchive = realpathSync(archive) } catch { throw new DshSourceError(`host package ${name} ASAR archive is missing or unreadable: ${archive}`, 'missing-modules') }
    if (canonicalArchive !== archive) throw new DshSourceError(`host package ${name} ASAR archive resolves through an unprovable link: ${archive}`, 'mixed-source')
    let archiveStat; try { archiveStat = statSync(archive) } catch { archiveStat = undefined }
    if (!archiveStat?.isFile()) throw new DshSourceError(`host package ${name} ASAR archive is not a regular file: ${archive}`, 'missing-modules')
    let candidate
    try { candidate = resolve(packageRoot, target) } catch { throw new DshSourceError(`host runtime entry ${name}/${target} is not a provable package path`, 'mixed-source') }
    if (!withinPath(packageRoot, candidate)) throw new DshSourceError(`host runtime entry ${name}/${target} resolves outside its package directory: ${candidate}`, 'mixed-source')
    const archivePrefix = `${archive.replace(/\/+$/, '')}/`
    if (!candidate.startsWith(archivePrefix)) throw new DshSourceError(`host runtime entry ${name}/${target} resolves outside its ASAR archive: ${archive}`, 'mixed-source')
    const inner = candidate.slice(archivePrefix.length)
    let content
    try { content = readAsarFile(archive, inner) } catch { content = undefined }
    if (content === undefined) throw new DshSourceError(`host runtime entry ${name}/${target} is missing or unreadable in ASAR archive: ${archive}`, 'missing-modules')
    return `${archive}/${inner}`
  }
  let candidate
  try { candidate = resolve(packageRoot, target) } catch { throw new DshSourceError(`host runtime entry ${name}/${target} is not a provable package path`, 'mixed-source') }
  if (!withinPath(packageRoot, candidate)) throw new DshSourceError(`host runtime entry ${name}/${target} resolves outside its package directory: ${candidate}`, 'mixed-source')
  let realEntry
  try { realEntry = realpathSync(candidate) } catch { throw new DshSourceError(`host runtime entry ${name}/${target} is missing or unreadable: ${candidate}`, 'missing-modules') }
  if (!withinPath(packageRoot, realEntry)) throw new DshSourceError(`host runtime entry ${name}/${target} resolves outside its package directory: ${realEntry}`, 'mixed-source')
  let entryStat; try { entryStat = statSync(realEntry) } catch { entryStat = undefined }
  if (!entryStat?.isFile()) throw new DshSourceError(`host runtime entry ${name}/${target} is not a regular file: ${realEntry}`, 'missing-modules')
  try { accessSync(realEntry, constants.R_OK) } catch { throw new DshSourceError(`host runtime entry ${name}/${target} is not readable: ${realEntry}`, 'missing-modules') }
  return realEntry
}
function proveHostRuntimeEntries(name, manifest, modulesRoot) {
  const packageRoot = join(modulesRoot, name)
  const targets = [...new Set([...(HOST_RUNTIME_ENTRIES[name] ?? []), ...runtimeDeclarationTargets(name, manifest, packageRoot)])]
  for (const target of targets) proveRuntimeEntry(name, packageRoot, target)
}
function ownedTemplateEntry(candidate, resources) {
  let rel = ALLOWED_ENTRY_RELATIVE.find(item => candidate === resolve(resources, item))
  if (rel === undefined) {
    let canonical
    try { canonical = realpathSync(candidate) } catch { canonical = undefined }
    if (canonical !== undefined) rel = ALLOWED_ENTRY_RELATIVE.find(item => canonical === resolve(resources, item))
  }
  if (rel === undefined) throw new DshSourceError('desktop launcher entry assignment is not a provable entry under the launcher resources root', 'unprovable-entry')
  let realResources
  try { realResources = realpathSync(resources) } catch { throw new DshSourceError('desktop launcher resources root is missing or unreadable', 'unprovable-entry') }
  if (rel === ALLOWED_ENTRY_RELATIVE[0]) {
    let realArchive
    try { realArchive = realpathSync(resolve(resources, 'app.asar')) } catch { throw new DshSourceError('desktop launcher app.asar archive is missing or unreadable', 'unprovable-entry') }
    if (!withinPath(realResources, realArchive)) throw new DshSourceError(`desktop launcher app.asar archive ${realArchive} resolves outside install root ${realResources}`, 'mixed-source')
    let archiveStat; try { archiveStat = statSync(realArchive) } catch { archiveStat = undefined }
    if (!archiveStat?.isFile()) throw new DshSourceError('desktop launcher app.asar archive is not a regular file', 'unprovable-entry')
    const inner = 'dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'
    if (readAsarFile(realArchive, inner) === undefined) throw new DshSourceError('desktop launcher app.asar archive has no provable entry', 'unprovable-entry')
    return { entry: `${realArchive}/${inner}`, installRoot: `${realArchive}/dsh`, desktopCli: true }
  }
  const rootRel = rel === ALLOWED_ENTRY_RELATIVE[1] ? 'app.asar.unpacked/dsh' : 'app/dsh'
  let realRoot
  try { realRoot = realpathSync(resolve(resources, rootRel)) } catch { throw new DshSourceError('desktop launcher installation root is missing or unreadable', 'unprovable-entry') }
  if (!withinPath(realResources, realRoot)) throw new DshSourceError(`desktop launcher installation root ${realRoot} resolves outside install root ${realResources}`, 'mixed-source')
  let realEntry
  try { realEntry = realpathSync(candidate) } catch { throw new DshSourceError('desktop launcher entry is missing or unreadable', 'unprovable-entry') }
  if (!withinPath(realRoot, realEntry)) throw new DshSourceError(`desktop launcher entry ${realEntry} resolves outside install root ${realRoot}`, 'mixed-source')
  let entryStat; try { entryStat = statSync(realEntry) } catch { entryStat = undefined }
  if (!entryStat?.isFile()) throw new DshSourceError('desktop launcher entry is not a regular file', 'unprovable-entry')
  return { entry: realEntry, installRoot: realRoot, desktopCli: true }
}
function wrapperEntry(realBin, explicitRoot) {
  const text = readFileSync(realBin, 'utf8')
  const activeText = text.split('\n').filter(line => !line.trim().startsWith('#')).join('\n')
  const execLines = activeText.split('\n').map(line => line.trim()).filter(line => /^(?:ELECTRON_RUN_AS_NODE=1\s+)?exec\s/.test(line))
  if (text.includes('# dsh-purge cli entry begin')) {
    // Recognized template must use the launcher variables, never an arbitrary exec target.
    const hasTemplate = /entry="[^"]*app\.asar[^"/]*\/dsh\/node_modules\/@deepseek-ai\/dsh-desktop-host\/lib\/cli\.js"/.test(activeText)
      || /entry="[^"]*app\.asar\.unpacked\/dsh\/node_modules\/@deepseek-ai\/dsh-desktop-host\/lib\/cli\.js"/.test(activeText)
      || /entry="[^"]*app\/dsh\/node_modules\/@deepseek-ai\/dsh-desktop-host\/lib\/cli\.js"/.test(activeText)
    const execLine = execLines.length === 1 ? execLines[0] : ''
    const directExec = /^exec\s+"\$entry"\s+"\$@"$/.test(execLine)
    const electronExec = /^ELECTRON_RUN_AS_NODE=1\s+exec\s+"\$executable"(?:\s+--expose-internals)?\s+"\$entry"\s+"\$@"$/.test(execLine)
    const execOk = directExec || electronExec
    if (!hasTemplate || !execOk) throw new DshSourceError('desktop launcher does not match the provable template/actual exec target', 'unprovable-entry')
    const resources = resolve(dirname(realBin), '../../..')
    const lines = activeText.split('\n')
    const resourceAssignments = []
    const physicalResourceLines = []
    const recognizedResourceLines = new Set()
    // Two provable resources forms: the quoted relative root used by test/simplified
    // launchers, or the physical-root command used by the installed Desktop launcher.
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      if (!/\bresources\s*=/.test(line)) continue
      const quoted = /^\s*resources="([^"]*)"\s*$/.exec(line)
      if (quoted !== null) { resourceAssignments.push(quoted[1]); recognizedResourceLines.add(i); continue }
      if (/^\s*resources=\$\(CDPATH= cd -- "\$\(dirname -- "\$launcher"\)\/\.\.\/\.\.\/\.\." && pwd -P\)\s*$/.test(line)) { physicalResourceLines.push(i); recognizedResourceLines.add(i); continue }
      throw new DshSourceError('desktop launcher resources assignment is not the provable template form', 'unprovable-entry')
    }
    for (const raw of resourceAssignments) {
      const expanded = raw
        .replaceAll('${0%/*}', dirname(realBin))
        .replaceAll('$(dirname "$0")', dirname(realBin))
      if (!expanded.startsWith('/') || expanded.includes('$') || resolve(expanded) !== resources) {
        throw new DshSourceError('desktop launcher resources assignment is not the provable template root', 'unprovable-entry')
      }
    }
    if (physicalResourceLines.length > 1) throw new DshSourceError('desktop launcher must contain at most one physical resources assignment', 'unprovable-entry')
    if (physicalResourceLines.length === 1) {
      // The physical-root command is only provable when it follows the complete canonical
      // symlink-resolution prelude and launcher/directory/target are never redirected.
      const canonicalPrelude = [
        'launcher=$0',
        'while [ -L "$launcher" ]; do',
        'directory=$(CDPATH= cd -- "$(dirname -- "$launcher")" && pwd -P)',
        'target=$(readlink "$launcher")',
        'case "$target" in',
        '/*) launcher=$target ;;',
        '*) launcher=$directory/$target ;;',
        'esac',
        'done',
      ]
      const prelude = lines.slice(0, physicalResourceLines[0]).map(line => line.trim()).filter(Boolean)
      const unpinned = prelude.filter(line => !/^set -[A-Za-z]+$/.test(line))
      if (unpinned.length !== canonicalPrelude.length || unpinned.some((line, i) => line !== canonicalPrelude[i])) {
        throw new DshSourceError('desktop launcher symlink resolution is not the provable template form', 'unprovable-entry')
      }
    }
    // Every remaining resources variable mention in active shell lines must be a pure
    // $resources or ${resources} expansion followed by a valid delimiter. Bare words
    // (read/printf -v/eval/function/etc.), parameter operators (:=, :+, etc.) and
    // reassignments are unprovable before any execution. Quotes/backslashes are removed
    // for identifier scanning so shell concatenation cannot hide a resource variable.
    const resourceDelimiter = /[\s/|&;)<}>]/
    for (let i = 0; i < lines.length; i += 1) {
      if (recognizedResourceLines.has(i)) continue
      const scanLine = lines[i].replace(/['"\\]/g, '')
      for (const match of scanLine.matchAll(/\bresources\b/g)) {
        const start = match.index
        const end = start + 'resources'.length
        let valid = false
        if (scanLine[start - 1] === '$') {
          const after = scanLine[end]
          valid = after === undefined || resourceDelimiter.test(after)
        } else if (scanLine[start - 1] === '{' && scanLine[start - 2] === '$') {
          const after = scanLine[end] === '}' ? scanLine[end + 1] : undefined
          // Distinguish pure ${resources} (after is delimiter/end) from operators by
          // requiring the closing brace immediately after the variable name.
          valid = scanLine[end] === '}' && (after === undefined || resourceDelimiter.test(after))
        }
        if (!valid) throw new DshSourceError('desktop launcher has an unprovable resources variable use', 'unprovable-entry')
      }
    }
    // The same pure-expansion rule applies to the other two load-bearing template
    // variables. Strip only recognized double-quoted assignments, then reject bare
    // words or shell parameter writes (read/printf -v/eval/functions/etc.).
    const assertOnlyVariableExpansions = (name, assignments) => {
      const delimiter = /[\s/|&;)<}>]/
      for (const line of lines) {
        const scanLine = line.replace(assignments, '').replace(/['"\\]/g, '')
        for (const match of scanLine.matchAll(new RegExp(`\\b${name}\\b`, 'g'))) {
          const start = match.index; const end = start + name.length
          let valid = false
          if (scanLine[start - 1] === '$') {
            const after = scanLine[end]
            valid = after === undefined || delimiter.test(after)
          } else if (scanLine[start - 1] === '{' && scanLine[start - 2] === '$') {
            const after = scanLine[end] === '}' ? scanLine[end + 1] : undefined
            valid = scanLine[end] === '}' && (after === undefined || delimiter.test(after))
          }
          if (!valid) throw new DshSourceError(`desktop launcher has an unprovable ${name} variable use`, 'unprovable-entry')
        }
      }
    }
    assertOnlyVariableExpansions('entry', /\bentry="[^"]*"/g)
    if (electronExec) assertOnlyVariableExpansions('executable', /\bexecutable="[^"]*"/g)
    else if (/\bexecutable\b/.test(activeText)) throw new DshSourceError('direct desktop launcher has an unexpected executable variable use', 'unprovable-entry')
    if (electronExec) {
      // Electron template must execute the host-owned application binary for every
      // platform branch, explicitly pass the verified entry, and resolve canonically.
      const expectedMacExecutable = resolve(resources, '../MacOS/DeepSeek Harness')
      const expectedLinuxExecutable = resolve(resources, '../deepseek-harness')
      const activeExecutable = process.platform === 'linux' ? expectedLinuxExecutable : expectedMacExecutable
      const trimmed = lines.map(line => line.trim())
      const executableAssignments = []
      for (let i = 0; i < trimmed.length; i += 1) if (/\bexecutable\s*=/.test(trimmed[i])) executableAssignments.push({ index: i, line: trimmed[i] })
      const expand = raw => raw
        .replaceAll('${resources}', resources).replaceAll('$resources', resources)
        .replaceAll('${0%/*}', dirname(realBin)).replaceAll('$(dirname "$0")', dirname(realBin))
      const checkExecutable = (raw, expected, label) => {
        const expanded = expand(raw)
        if (!expanded.startsWith('/') || expanded.includes('$') || resolve(expanded) !== expected) throw new DshSourceError(label, 'unprovable-entry')
        return resolve(expanded)
      }
      let selectedExecutable
      if (executableAssignments.length === 1) {
        const direct = /^executable="([^"]*)"$/.exec(executableAssignments[0].line)
        if (direct === null) throw new DshSourceError('desktop launcher executable assignment is not the provable template form', 'unprovable-entry')
        selectedExecutable = checkExecutable(direct[1], activeExecutable, 'desktop launcher executable assignment is not the host-owned application binary')
      } else if (executableAssignments.length === 2) {
        const [linuxArm, defaultArm] = executableAssignments
        const linuxMatch = /^Linux\) executable="([^"]*)" ;;$/.exec(linuxArm.line)
        const defaultMatch = /^\*\) executable="([^"]*)" ;;$/.exec(defaultArm.line)
        const canonicalCase = linuxMatch !== null && defaultMatch !== null
          && linuxArm.index > 0 && trimmed[linuxArm.index - 1] === 'case "$(uname -s)" in'
          && defaultArm.index === linuxArm.index + 1
          && trimmed[defaultArm.index + 1] === 'esac'
        if (!canonicalCase) throw new DshSourceError('desktop launcher executable platform selection is not the provable template form', 'unprovable-entry')
        const linuxExecutable = checkExecutable(linuxMatch[1], expectedLinuxExecutable, 'desktop launcher Linux executable assignment is not the host-owned application binary')
        const defaultExecutable = checkExecutable(defaultMatch[1], expectedMacExecutable, 'desktop launcher executable assignment is not the host-owned application binary')
        selectedExecutable = process.platform === 'linux' ? linuxExecutable : defaultExecutable
      } else {
        throw new DshSourceError('desktop launcher must contain a provable executable assignment', 'unprovable-entry')
      }
      let canonicalExecutable
      try { canonicalExecutable = realpathSync(selectedExecutable) } catch { throw new DshSourceError('desktop launcher executable is missing or unreadable', 'unprovable-entry') }
      if (canonicalExecutable !== selectedExecutable) throw new DshSourceError('desktop launcher executable resolves through an unprovable link', 'unprovable-entry')
    }
    const assignmentMatches = [...activeText.matchAll(/\bentry="([^"]*)"/g)]
    if (/\bentry\s*=/.test(activeText.replace(/\bentry="[^"]*"/g, ''))) {
      throw new DshSourceError('desktop launcher has an unrecognized entry assignment', 'unprovable-entry')
    }
    const rawEntries = assignmentMatches.map(match => match[1])
    const entries = rawEntries.map(raw => expandProvableEntry(raw, resources, realBin))
    if (rawEntries.length === 0 || entries.some(entry => entry === undefined)) {
      throw new DshSourceError('desktop launcher entry assignment is not a provable entry under the launcher resources root', 'unprovable-entry')
    }
    const usesFileTests = /\[\s*!?\s*-f\s+"?\$entry"?\s*\]/.test(activeText)
    if (usesFileTests) {
      if (entries.length === 1) {
        if (!isRegularFile(entries[0])) throw new DshSourceError('desktop launcher no filesystem-visible entry for shell -f selection', 'unprovable-entry')
        return ownedTemplateEntry(entries[0], resources)
      }
      for (let i = 1; i < rawEntries.length; i += 1) {
        const fallback = new RegExp(`if\\s*\\[\\s*!\\s*-f\\s+"\\$entry"\\s*\\]\\s*;?\\s*then\\s+entry="${escapeRegExp(rawEntries[i])}"\\s*;?\\s*fi`)
        if (!fallback.test(activeText)) throw new DshSourceError('desktop launcher fallback order/conditions are not provable', 'unprovable-entry')
      }
      for (const candidate of entries) { if (isRegularFile(candidate)) return ownedTemplateEntry(candidate, resources) }
      throw new DshSourceError('desktop launcher no filesystem-visible entry for shell -f selection', 'unprovable-entry')
    }
    // Direct template must name exactly one statically provable entry assignment; never guess another layout.
    if (entries.length !== 1) throw new DshSourceError('direct virtual launcher must have exactly one static entry assignment', 'unprovable-entry')
    const candidate = entries[0]
    if (!virtualExists(candidate)) throw new DshSourceError('direct launcher assigned entry is absent', 'unprovable-entry')
    return ownedTemplateEntry(candidate, resources)
  }
  if (!text.startsWith('#!')) return { entry: realBin }
  if (/^#!\s*(?:\/bin\/|\/usr\/bin\/env\s+)?(?:ba|da|z|k)?sh\b/.test(text)) {
    // Shell wrappers are supported only when a single statically absolute exec target is provable.
    if (execLines.length !== 1 || !execLines[0].startsWith('exec ')) throw new DshSourceError('arbitrary shell launcher has no provable exec entry', 'unprovable-entry')
    let target = execLines[0].slice(5).trim().split(/\s+/)[0].replace(/^['"]|['"]$/g, '')
    target = target.replaceAll('$(dirname "$0")', dirname(realBin)).replaceAll('${0%/*}', dirname(realBin))
    if (!target.startsWith('/') || target.includes('$')) throw new DshSourceError('shell launcher exec target is not statically provable', 'unprovable-entry')
    const next = realLauncher(resolve(target), 'launcher exec target')
    return next === realBin ? { entry: realBin } : wrapperEntry(next, explicitRoot)
  }
  return { entry: realBin }
}
function deriveFromEntry(entry) {
  const modulesRoot = nearestModules(dirname(entry))
  if (modulesRoot === undefined) throw new DshSourceError(`cannot derive complete modules root from actual entry ${entry}`, 'missing-modules')
  const resolvedModules = realOrVirtual(modulesRoot); const installRoot = rootFromModules(resolvedModules)
  let entryPhysical = entry
  if (asarSplit(entry) === undefined) {
    try { entryPhysical = realpathSync(entry) } catch { throw new DshSourceError(`actual entry does not exist: ${entry}`, 'unprovable-entry') }
  }
  if (!withinPath(installRoot, entryPhysical)) throw new DshSourceError(`launcher actual entry ${entryPhysical} resolves outside install root ${installRoot}`, 'mixed-source')
  return { modulesRoot: resolvedModules, installRoot }
}
function proveLauncherSource(realBin, explicitRoot) {
  const owned = wrapperEntry(realBin, explicitRoot)
  const derived = deriveFromEntry(owned.entry)
  if (owned.installRoot !== undefined && derived.installRoot !== owned.installRoot) throw new DshSourceError(`launcher entry ${owned.entry} derives install root ${derived.installRoot}, not proved Desktop install root ${owned.installRoot}`, 'mixed-source')
  return { entry: owned.entry, modulesRoot: derived.modulesRoot, installRoot: derived.installRoot, desktopCli: owned.desktopCli === true }
}
export function resolveDshRuntimeSource({ bin, installDir, expectedVersion } = {}) {
  const explicitBin = typeof bin === 'string' && bin.trim().length > 0 ? resolve(bin.trim()) : undefined
  const explicitInstall = typeof installDir === 'string' && installDir.trim().length > 0 ? resolve(installDir.trim()) : undefined
  if (expectedVersion !== undefined && !/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(expectedVersion)) throw new DshSourceError('expectedVersion must be exact X.Y.Z or X.Y.Z-rc.N', 'version-mismatch')
  let explicitRoot
  if (explicitInstall !== undefined) { try { explicitRoot = realOrVirtual(explicitInstall) } catch { throw new DshSourceError(`install directory does not exist: ${explicitInstall}`, 'missing-install') } }
  let candidateBin
  let source
  if (explicitBin !== undefined) {
    candidateBin = realLauncher(explicitBin, 'launcher')
    source = proveLauncherSource(candidateBin, explicitRoot)
  } else if (explicitRoot !== undefined) {
    // Install-only mode may use only a launcher whose parsed entry proves this exact root.
    const probes = [join(explicitRoot, 'bin/dsh'), join(explicitRoot, 'bin/dsh.js'), join(explicitRoot, 'cli.js'), join(explicitRoot, 'dsh'), resolve(explicitRoot, '../../runtime/cli/bin/dsh')]
    let mixedSource
    for (const probe of probes) {
      try {
        const real = realLauncher(probe, 'owned launcher'); const selected = proveLauncherSource(real, explicitRoot)
        if (selected.installRoot === explicitRoot) { candidateBin = real; source = selected; break }
      } catch (error) { if (error instanceof DshSourceError && error.reason === 'mixed-source' && mixedSource === undefined) mixedSource = error }
    }
    if (candidateBin === undefined) { if (mixedSource !== undefined) throw mixedSource; throw new DshSourceError('install-only resolution has no launcher that proves this exact root; refusing PATH/Desktop fallback', 'missing-launcher') }
  } else {
    const desktop = ['/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh']
    for (const probe of desktop) { if (existsSync(probe)) { try { candidateBin = realLauncher(probe, 'desktop launcher'); break } catch {} } }
    if (candidateBin === undefined) { try { const found = execFileSync('which', ['dsh'], { encoding: 'utf8' }).trim().split('\n')[0]; candidateBin = realLauncher(found, 'PATH dsh') } catch { throw new DshSourceError('no provable default launcher found', 'missing-launcher') } }
    source = proveLauncherSource(candidateBin, explicitRoot)
  }
  const { entry, modulesRoot, installRoot, desktopCli } = source
  const packageInfo = name => {
    const pkgFile = join(modulesRoot, name, 'package.json'); const raw = virtualRead(pkgFile)
    if (raw === undefined) throw new DshSourceError(`host package ${name} metadata missing`, 'missing-modules')
    const realPkg = realOrVirtual(pkgFile); const expectedPkgRoot = join(installRoot, 'node_modules/@deepseek-ai', name)
    if (!withinPath(expectedPkgRoot, realPkg)) throw new DshSourceError(`host package ${name} resolves outside the proved install root: ${realPkg}`, 'mixed-source')
    try {
      const manifest = JSON.parse(String(raw))
      if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest) || typeof manifest.version !== 'string') throw new Error('invalid manifest')
      return { version: manifest.version, path: realPkg, manifest }
    } catch { throw new DshSourceError(`host package ${name} metadata corrupt`, 'missing-modules') }
  }
  // Prove every host package manifest, locked runtime entry and runtime declaration
  // resolves inside its own package before checking the declared install dir or --version.
  const hostInfos = {}
  for (const name of HOST_MODULES) {
    const info = packageInfo(name)
    proveHostRuntimeEntries(name, info.manifest, modulesRoot)
    hostInfos[name] = info
  }
  if (desktopCli === true) proveKnownDirectDependency(entry, installRoot, hostInfos.dsh.version)
  else {
    const analysis = analyzeExplicitEntry(entry)
    if (analysis.unprovable !== undefined) throw new DshSourceError(`explicit entry ${entry}: ${analysis.unprovable}`, 'unprovable-entry')
    if (analysis.known === true) proveKnownDirectDependency(entry, installRoot, hostInfos.dsh.version)
  }
  if (explicitRoot !== undefined && installRoot !== explicitRoot) throw new DshSourceError(`launcher actual entry ${entry} belongs to install root ${installRoot}, not declared ${explicitRoot}`, 'mixed-source')
  const dshInfo = hostInfos.dsh; const llmInfo = hostInfos['dsh-llm']; const dshVersion = dshInfo.version; const modulesVersion = llmInfo.version
  const version = readVersion(candidateBin)
  if (expectedVersion !== undefined && version !== expectedVersion) throw new DshSourceError(`launcher version ${version} differs from explicit expected ${expectedVersion}`, 'version-mismatch')
  if (dshVersion !== version || modulesVersion !== version) throw new DshSourceError(`version mismatch launcher=${version} dsh=${dshVersion} dsh-llm=${modulesVersion}`, 'mixed-version')
  const layout = asarSplit(entry) !== undefined ? 'asar' : (entry !== candidateBin ? 'desktop-separated' : 'installation')
  return { binRealpath: candidateBin, entryRealpath: entry, installRoot, modulesRoot, layout, ...(layout === 'asar' ? { asar: asarSplit(installRoot) } : {}), version, selectionReason: explicitBin && explicitInstall ? 'explicit-bin-and-install' : explicitBin ? 'explicit-bin-derived-root' : explicitInstall ? 'explicit-install-proven-launcher' : 'default-proven-source', pairingEvidence: { actualEntry: entry, derivedInstallRoot: installRoot, modulesVersion, dshHostVersion: dshVersion, packageOrigins: { dsh: dshInfo.path, 'dsh-llm': llmInfo.path } } }
}
