/** F3 package-shape gate: independent compile, frozen declaration contract, actual tarball checks. No import-time side effects. */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import ts from 'typescript'

export const DECLARED_CONTRACT = Object.freeze({
  exports: Object.freeze({
    '.': './lib/index.js',
    './delegation': './lib/delegation.js',
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg',
    './client': './client.js',
  }),
  patch: './cordis.patch.yml',
  localeDetails: Object.freeze({
    'locale/en.json': 'docs/DETAIL_EN.md',
    'locale/zh.json': 'docs/DETAIL.md',
  }),
  fixedFiles: Object.freeze([
    'client.js', 'cordis.patch.yml', 'icon.svg', 'package.json',
    'locale/en.json', 'locale/zh.json', 'README.md', 'README.en.md',
    'LICENSE', 'docs/DETAIL.md', 'docs/DETAIL_EN.md', 'docs/CHANGELOG.md',
  ]),
  removedCommands: Object.freeze(['purge-probe-threads', 'file-existing-threads']),
  requiredRuntimeDeps: Object.freeze(['lib/index.js', 'lib/appserver.js', 'lib/agent-answer.js']),
  forbiddenShipping: Object.freeze([/^docs\/(?!DETAIL(?:_EN)?\.md$|CHANGELOG\.md$)/, /^probe\//, /^scripts\//, /^stale\.js$/, /^docs\/stale\.js$/]),
})

function collectFiles(root, prefix = '') {
  const out = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...collectFiles(join(root, entry.name), rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out.sort()
}

export function compileIndependentLib({ root, outDir, tsc = join(root, 'node_modules/typescript/bin/tsc'), env = process.env }) {
  if (!existsSync(tsc)) throw new Error(`typescript compiler not found: ${tsc}`)
  if (existsSync(outDir) && (!statSync(outDir).isDirectory() || readdirSync(outDir).length > 0)) {
    throw new Error(`independent compile outDir must be absent or an empty directory: ${outDir}`)
  }
  mkdirSync(outDir, { recursive: true })
  const result = spawnSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.build.json'), '--outDir', outDir, '--declaration', 'false'], {
    cwd: root, encoding: 'utf8', timeout: 120_000, env,
  })
  if (result.status !== 0) throw new Error(`independent tsc failed (${result.status}): ${result.stderr || result.stdout}`)
  const files = collectFiles(outDir).filter(name => name.endsWith('.js'))
  if (files.length === 0) throw new Error('independent compile produced no JS files')
  const empty = files.filter(name => statSync(join(outDir, name)).size === 0)
  if (empty.length > 0) throw new Error(`independent compile produced empty JS: ${empty.join(', ')}`)
  return Object.freeze(files)
}

export function buildExpectedShipping({ compiledLibJs }) {
  if (!Array.isArray(compiledLibJs)) throw new TypeError('compiledLibJs must be an array')
  return Object.freeze({
    libJs: Object.freeze([...new Set(compiledLibJs)].sort()),
    libPaths: Object.freeze([...new Set(compiledLibJs.map(name => `lib/${name}`))].sort()),
    fixedPaths: Object.freeze([...DECLARED_CONTRACT.fixedFiles]),
    ...DECLARED_CONTRACT,
  })
}

function readText(files, path) {
  const value = files.get(path)
  if (value === undefined) return undefined
  return Buffer.isBuffer(value) ? value.toString('utf8') : String(value)
}

function nonBlank(value) { return typeof value === 'string' && value.trim().length > 0 }

export function checkPackedFiles({ files, expected, expectedVersion }) {
  // files: Map/record of package-relative path -> Buffer|string.
  const map = files instanceof Map ? files : new Map(Object.entries(files ?? {}))
  const errors = []
  const fail = (code, detail) => errors.push({ code, detail })
  const paths = [...map.keys()].sort()
  const actualLib = paths.filter(path => path.startsWith('lib/') && path.endsWith('.js')).map(path => path.slice(4))
  const expLib = expected.libJs
  const missingLib = expLib.filter(name => !actualLib.includes(name))
  const extraLib = actualLib.filter(name => !expLib.includes(name))
  if (missingLib.length) fail('lib-missing', missingLib.join(', '))
  if (extraLib.length) fail('lib-unexpected', extraLib.join(', '))
  for (const name of expected.requiredRuntimeDeps) if (!actualLib.includes(name.replace(/^lib\//, ''))) fail('runtime-dep-missing', name)

  for (const path of expected.fixedPaths) if (!map.has(path)) fail('fixed-missing', path)
  for (const path of paths) {
    if (expected.forbiddenShipping.some(pattern => pattern.test(path))) fail('forbidden-shipping', path)
    if (path.startsWith('lib/') && path.endsWith('.js')) continue
    if (expected.fixedPaths.includes(path)) continue
    if (['README.md', 'README.en.md', 'LICENSE', 'LICENSE.md', 'LICENCE', 'LICENCE.md'].includes(path)) continue
    fail('unlisted-shipping', path)
  }
  for (const path of expected.fixedPaths) {
    if (map.has(path) && !nonBlank(readText(map, path))) fail('empty-file', path)
  }

  if (expectedVersion !== undefined) {
    const client = readText(map, 'client.js') ?? ''
    const sf = ts.createSourceFile('client.js', client, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    const values = []
    const visitVersion = node => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'PLUGIN_VERSION') {
        values.push(node.initializer !== undefined && ts.isStringLiteral(node.initializer) ? node.initializer.text : undefined)
      }
      ts.forEachChild(node, visitVersion)
    }
    visitVersion(sf)
    if (values.length !== 1 || values[0] !== expectedVersion) fail('client-version-mismatch', `${values.length === 1 ? values[0] ?? 'non-string' : `declarations=${values.length}`} != ${expectedVersion}`)
  }
  let pkg
  try { pkg = JSON.parse(readText(map, 'package.json') ?? '') } catch { fail('package-json-invalid', 'cannot parse package.json') }
  if (pkg !== undefined) {
    if (expectedVersion !== undefined && pkg.version !== expectedVersion) fail('version-mismatch', `${String(pkg.version)} != ${String(expectedVersion)}`)
    if (pkg.license !== 'MIT') fail('license-metadata', String(pkg.license))
    const exportsKeys = Object.keys(pkg.exports ?? {}).sort()
    const expectedKeys = Object.keys(expected.exports).sort()
    if (JSON.stringify(exportsKeys) !== JSON.stringify(expectedKeys)) fail('exports-keys', JSON.stringify(exportsKeys))
    for (const [key, target] of Object.entries(expected.exports)) if (pkg.exports?.[key] !== target) fail('exports-target', `${key}: ${String(pkg.exports?.[key])} != ${target}`)
    if (pkg.dsh?.bundle?.patch !== expected.patch) fail('patch-target', String(pkg.dsh?.bundle?.patch))
    for (const removed of expected.removedCommands) {
      if (pkg.scripts !== undefined && Object.hasOwn(pkg.scripts, removed)) fail('removed-command', removed)
    }
  }
  for (const [localePath, detailPath] of Object.entries(expected.localeDetails)) {
    let locale
    try { locale = JSON.parse(readText(map, localePath) ?? '') } catch { fail('locale-invalid', localePath); continue }
    if (!nonBlank(locale?.meta?.title)) fail('locale-title', localePath)
    if (locale?.meta?.detail !== detailPath) fail('locale-detail', `${localePath}: ${String(locale?.meta?.detail)}`)
  }
  // Relative import/re-export closure via TypeScript AST (comments never count;
  // static imports/re-exports and literal dynamic imports are collected).
  for (const name of actualLib) {
    const path = `lib/${name}`
    const text = readText(map, path) ?? ''
    if (text.trim().length === 0) { fail('empty-file', path); continue }
    const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    const specs = new Set()
    const visit = node => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) specs.add(node.moduleSpecifier.text)
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length >= 1 && ts.isStringLiteral(node.arguments[0])) specs.add(node.arguments[0].text)
      ts.forEachChild(node, visit)
    }
    visit(sf)
    for (const spec of specs) {
      if (!spec.startsWith('.')) continue
      const target = posix.normalize(posix.join(posix.dirname(path), spec))
      if (target.startsWith('../') || !map.has(target)) fail('relative-import-missing', `${path} -> ${spec}`)
    }
  }
  return { ok: errors.length === 0, errors, files: paths, libJs: actualLib, size: paths.reduce((sum, path) => sum + Buffer.byteLength(map.get(path)), 0) }
}

export function checkTarball({ tgz, expected, expectedVersion, tar = 'tar', env = process.env }) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-provider-pack-'))
  try {
    const listed = execFileSync(tar, ['-tzf', tgz], { encoding: 'utf8', env }).trim().split('\n').filter(Boolean)
    execFileSync(tar, ['-xzf', tgz, '-C', dir], { env })
    const files = new Map()
    for (const entry of listed) {
      if (!entry.startsWith('package/') || entry.endsWith('/')) continue
      const path = entry.slice('package/'.length)
      files.set(path, readFileSync(join(dir, entry)))
    }
    const result = checkPackedFiles({ files, expected, expectedVersion })
    const sha256 = createHash('sha256').update(readFileSync(tgz)).digest('hex')
    return { ...result, tgz, tgzSha256: sha256, tgzBytes: statSync(tgz).size }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

export function packAndCheck({ root, outDir, expectedVersion, tgzDir, env = process.env }) {
  const compiled = compileIndependentLib({ root, outDir, env })
  const expected = buildExpectedShipping({ compiledLibJs: compiled })
  const packDir = tgzDir ?? mkdtempSync(join(tmpdir(), 'dsh-provider-tgz-'))
  mkdirSync(packDir, { recursive: true })
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack', '--json', '--pack-destination', packDir], { cwd: root, encoding: 'utf8', timeout: 120_000, env })
  if (result.status !== 0) throw new Error(`npm pack failed (${result.status}): ${result.stderr || result.stdout}`)
  const manifest = Object.values(JSON.parse(result.stdout || '{}'))[0]
  const tgz = join(packDir, manifest?.filename ?? '')
  if (!existsSync(tgz)) throw new Error(`npm pack did not create ${tgz}`)
  return { expected, compiled, ...checkTarball({ tgz, expected, expectedVersion, env }), manifest }
}
