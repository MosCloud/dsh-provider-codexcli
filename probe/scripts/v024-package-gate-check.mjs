#!/usr/bin/env node
// F3 package gate: independent compile, frozen contract, real tgz, targeted negative controls.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileIndependentLib, buildExpectedShipping, packAndCheck, checkPackedFiles, checkTarball } from '../../scripts/lib/package-shape.mjs'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const tmp = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'v024-pack-gate-'))
try {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  const result = packAndCheck({ root, outDir: join(tmp, 'out'), tgzDir: join(tmp, 'tgz'), expectedVersion: version })
  check(result.ok && result.files.length === result.expected.fixedPaths.length + result.expected.libPaths.length && result.libJs.length === result.expected.libJs.length && result.tgzSha256.length === 64,
    'complete real tgz passes independent compile + frozen declaration contract', `files=${result.files.length} libJS=${result.libJs.length} sha256=${result.tgzSha256.slice(0, 12)} bytes=${result.tgzBytes}`)
  check(result.libJs.includes('index.js') && result.libJs.includes('appserver.js') && result.libJs.includes('agent-answer.js'),
    'compiled expected set includes entry plus direct and two-hop runtime dependencies')
  const base = result.expected
  const extract = join(tmp, 'extract'); mkdirSync(extract, { recursive: true })
  execFileSync('tar', ['-xzf', result.tgz, '-C', extract])
  const real = new Map(result.files.map(path => [path, readFileSync(join(extract, 'package', path))]))
  const clone = () => new Map(real)
  const expectFail = (mutate, code, label) => {
    const f = clone(); mutate(f)
    const r = checkPackedFiles({ files: f, expected: base, expectedVersion: version })
    check(!r.ok && r.errors.some(e => e.code === code), label, r.errors.map(e => e.code + ':' + e.detail).join('; '))
  }
  // Every shipped lib JS and fixed file must be individually required.
  for (const name of result.libJs) {
    const f = clone(); f.delete(`lib/${name}`)
    const r = checkPackedFiles({ files: f, expected: base, expectedVersion: version })
    check(!r.ok, `individually missing compiled lib/${name} fails`, r.errors.map(e => e.code).join(','))
  }
  for (const path of base.fixedPaths) {
    const f = clone(); f.delete(path)
    const r = checkPackedFiles({ files: f, expected: base, expectedVersion: version })
    check(!r.ok, `individually missing fixed ${path} fails`, r.errors.map(e => e.code).join(','))
  }
  for (const path of ['appserver.js', 'agent-answer.js', 'index.js']) {
    const f = clone(); f.delete(`lib/${path}`)
    const r = checkPackedFiles({ files: f, expected: base, expectedVersion: version })
    check(!r.ok && r.errors.some(e => e.code === 'runtime-dep-missing' || e.code === 'lib-missing'), `individually missing runtime lib/${path} fails`, r.errors.map(e => e.code).join(','))
  }
  for (const [label, code, mutate] of [
    ['single locale en detail removed', 'locale-detail', f => { const x = JSON.parse(f.get('locale/en.json')); delete x.meta.detail; f.set('locale/en.json', JSON.stringify(x)) }],
    ['single locale zh detail removed', 'locale-detail', f => { const x = JSON.parse(f.get('locale/zh.json')); delete x.meta.detail; f.set('locale/zh.json', JSON.stringify(x)) }],
    ['locale zh wrong existing detail target', 'locale-detail', f => { const x = JSON.parse(f.get('locale/zh.json')); x.meta.detail = 'docs/OTHER.md'; f.set('locale/zh.json', JSON.stringify(x)) }],
    ['blank locale title', 'locale-title', f => { const x = JSON.parse(f.get('locale/en.json')); x.meta.title = ' '; f.set('locale/en.json', JSON.stringify(x)) }],
    ['English locale points to Chinese guide', 'locale-detail', f => { const x = JSON.parse(f.get('locale/en.json')); x.meta.detail = 'docs/DETAIL.md'; f.set('locale/en.json', JSON.stringify(x)) }],
    ['blank DETAIL_EN', 'empty-file', f => f.set('docs/DETAIL_EN.md', '   ')],
    ['blank DETAIL', 'empty-file', f => f.set('docs/DETAIL.md', '   ')],
    ['extra stale.js', 'forbidden-shipping', f => f.set('stale.js', 'x')],
    ['extra nested lib/sub/stale.js', 'lib-unexpected', f => f.set('lib/sub/stale.js', 'export {}')],
    ['extra lib/stale.js', 'lib-unexpected', f => f.set('lib/stale.js', 'export {}')],
    ['extra README.review.md', 'unlisted-shipping', f => f.set('README.review.md', 'x')],
    ['extra dev document', 'forbidden-shipping', f => f.set('docs/INTERNAL.md', 'x')],
    ['blank compiled agent-answer', 'empty-file', f => f.set('lib/agent-answer.js', '   ')],
    ['tampered client PLUGIN_VERSION', 'client-version-mismatch', f => f.set('client.js', f.get('client.js').toString().replace(`PLUGIN_VERSION = '${version}'`, "PLUGIN_VERSION = '9.9.9'"))],
    ['package version drift', 'version-mismatch', f => { const p = JSON.parse(f.get('package.json')); p.version = '9.9.9'; f.set('package.json', JSON.stringify(p)) }],
    ['wrong exports target', 'exports-target', f => { const p = JSON.parse(f.get('package.json')); p.exports['./client'] = './lib/index.js'; f.set('package.json', JSON.stringify(p)) }],
    ['missing dedicated tool export', 'exports-keys', f => { const p = JSON.parse(f.get('package.json')); delete p.exports['./delegation']; f.set('package.json', JSON.stringify(p)) }],
    ['wrong dedicated tool export', 'exports-target', f => { const p = JSON.parse(f.get('package.json')); p.exports['./delegation'] = './lib/index.js'; f.set('package.json', JSON.stringify(p)) }],
    ['wrong patch target', 'patch-target', f => { const p = JSON.parse(f.get('package.json')); p.dsh.bundle.patch = './icon.svg'; f.set('package.json', JSON.stringify(p)) }],
    ['removed maintenance command', 'removed-command', f => { const p = JSON.parse(f.get('package.json')); p.scripts['purge-probe-threads'] = 'node x'; f.set('package.json', JSON.stringify(p)) }],
    ['entry static import broken', 'relative-import-missing', f => f.set('lib/index.js', "import './missing-helper.js'\n" + f.get('lib/index.js').toString())],
    ['entry export-from broken', 'relative-import-missing', f => f.set('lib/index.js', "export * from './missing-export.js'\n" + f.get('lib/index.js').toString())],
    ['entry literal dynamic import broken', 'relative-import-missing', f => f.set('lib/index.js', "void import('./missing-dynamic.js')\n" + f.get('lib/index.js').toString())],
    ['two-hop static import broken', 'relative-import-missing', f => f.set('lib/adapter.js', "import './missing-two-hop.js'\n" + f.get('lib/adapter.js').toString())],
    ['two-hop export-from broken', 'relative-import-missing', f => f.set('lib/adapter.js', "export * from './missing-two-hop-export.js'\n" + f.get('lib/adapter.js').toString())],
    ['two-hop literal dynamic import broken', 'relative-import-missing', f => f.set('lib/adapter.js', "void import('./missing-two-hop-dynamic.js')\n" + f.get('lib/adapter.js').toString())],
  ]) expectFail(mutate, code, label)
  { const f = clone(); f.set('lib/adapter.js', "// import './missing.js'\nexport {}\n"); const r = checkPackedFiles({ files: f, expected: base, expectedVersion: version }); check(r.ok, 'comment-only missing import is ignored by AST closure', r.errors.map(e => e.code + ':' + e.detail).join('; ')) }
  { const f = clone(); const actual = f.get('client.js').toString(); f.set('client.js', `// const PLUGIN_VERSION = '${version}'\n` + actual.replace(`PLUGIN_VERSION = '${version}'`, "PLUGIN_VERSION = '9.9.9'")); const r = checkPackedFiles({ files: f, expected: base, expectedVersion: version }); check(!r.ok && r.errors.some(e => e.code === 'client-version-mismatch'), 'preceding comment with correct version and wrong actual constant fails AST version check', r.errors.map(e => e.code).join(',')) }
  expectFail(f => f.set('lib/index.js', "void import('./missing.js', {})\n" + f.get('lib/index.js').toString()), 'relative-import-missing', 'dynamic import with extra argument and missing first specifier fails')

  // Legal growth/shrink reflect independent-compile expectation changes, never a magic count.
  const plus = [...result.libJs, 'new-service.js']
  const exPlus = buildExpectedShipping({ compiledLibJs: plus }); const fPlus = clone(); fPlus.set('lib/new-service.js', 'export {}')
  check(JSON.stringify(exPlus.libJs.filter(n => !result.libJs.includes(n))) === JSON.stringify(['new-service.js'])
    && !checkPackedFiles({ files: fPlus, expected: base, expectedVersion: version }).ok
    && checkPackedFiles({ files: fPlus, expected: exPlus, expectedVersion: version }).ok,
    'legal add: actual and expected gain exactly new-service.js', JSON.stringify(exPlus.libJs.filter(n => !result.libJs.includes(n))))
  const minus = result.libJs.filter(name => name !== 'settings-refresh-coordinator.js')
  const exMinus = buildExpectedShipping({ compiledLibJs: minus }); const fMinus = clone(); fMinus.delete('lib/settings-refresh-coordinator.js')
  check(JSON.stringify(result.libJs.filter(n => !exMinus.libJs.includes(n))) === JSON.stringify(['settings-refresh-coordinator.js'])
    && !checkPackedFiles({ files: fMinus, expected: base, expectedVersion: version }).ok
    && checkPackedFiles({ files: fMinus, expected: exMinus, expectedVersion: version }).ok,
    'legal shrink: actual and expected remove exactly settings-refresh-coordinator.js', JSON.stringify(result.libJs.filter(n => !exMinus.libJs.includes(n))))

  // Actual variant tarballs through checkTarball for the critical contract cases.
  const variantRoot = join(tmp, 'variants'); mkdirSync(variantRoot, { recursive: true })
  const variantTgz = (name, mutate) => {
    const dir = join(variantRoot, name); mkdirSync(dir, { recursive: true })
    cpSync(join(extract, 'package'), join(dir, 'package'), { recursive: true })
    mutate(join(dir, 'package'))
    const tgz = join(dir, `${name}.tgz`)
    execFileSync('tar', ['-czf', tgz, '-C', dir, 'package'])
    return checkTarball({ tgz, expected: base, expectedVersion: version })
  }
  const expectVariant = (name, code, mutate, label) => {
    const r = variantTgz(name, mutate); check(!r.ok && r.errors.some(e => e.code === code), label, r.errors.map(e => e.code + ':' + e.detail).join('; '))
  }
  expectVariant('version-drift', 'version-mismatch', rootDir => { const p = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')); p.version = '9.9.9'; writeFileSync(join(rootDir, 'package.json'), JSON.stringify(p)) }, 'real variant tgz: version drift fails checkTarball')
  expectVariant('exports-target', 'exports-target', rootDir => { const p = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')); p.exports['./client'] = './lib/index.js'; writeFileSync(join(rootDir, 'package.json'), JSON.stringify(p)) }, 'real variant tgz: wrong exports target fails checkTarball')
  expectVariant('patch-target', 'patch-target', rootDir => { const p = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')); p.dsh.bundle.patch = './icon.svg'; writeFileSync(join(rootDir, 'package.json'), JSON.stringify(p)) }, 'real variant tgz: wrong patch target fails checkTarball')
  expectVariant('entry-import-broken', 'relative-import-missing', rootDir => { const f = join(rootDir, 'lib/index.js'); writeFileSync(f, "import './missing-entry.js'\n" + readFileSync(f, 'utf8')) }, 'real variant tgz: broken entry relative import fails checkTarball')
  expectVariant('two-hop-import-broken', 'relative-import-missing', rootDir => { const f = join(rootDir, 'lib/adapter.js'); writeFileSync(f, "import './missing-two-hop.js'\n" + readFileSync(f, 'utf8')) }, 'real variant tgz: broken two-hop relative import fails checkTarball')
  expectVariant('locale-detail-wrong', 'locale-detail', rootDir => { const f = join(rootDir, 'locale/zh.json'); const x = JSON.parse(readFileSync(f, 'utf8')); x.meta.detail = 'docs/OTHER.md'; writeFileSync(f, JSON.stringify(x)) }, 'real variant tgz: wrong locale detail target fails checkTarball')
  expectVariant('client-version-tampered', 'client-version-mismatch', rootDir => { const f = join(rootDir, 'client.js'); writeFileSync(f, readFileSync(f, 'utf8').replace(`PLUGIN_VERSION = '${version}'`, "PLUGIN_VERSION = '9.9.9'")) }, 'real variant tgz: client version constant drift fails checkTarball')
  expectVariant('missing-appserver', 'lib-missing', rootDir => rmSync(join(rootDir, 'lib/appserver.js')), 'real variant tgz: missing lib/appserver.js fails checkTarball')
  expectVariant('version-comment-decoy', 'client-version-mismatch', rootDir => { const f = join(rootDir, 'client.js'); const actual = readFileSync(f, 'utf8'); writeFileSync(f, `// const PLUGIN_VERSION = '${version}'\n` + actual.replace(`PLUGIN_VERSION = '${version}'`, 'PLUGIN_VERSION = \'9.9.9\'')) }, 'real variant tgz: correct version only in comment fails checkTarball')
  expectVariant('dynamic-import-extra-arg', 'relative-import-missing', rootDir => { const f = join(rootDir, 'lib/index.js'); writeFileSync(f, "void import('./missing-dynamic.js', {})\n" + readFileSync(f, 'utf8')) }, 'real variant tgz: literal dynamic import with extra argument fails checkTarball')

  // compileIndependentLib refuses a non-empty outDir without deleting caller content.
  {
    const nonEmpty = join(tmp, 'nonempty-out'); mkdirSync(nonEmpty, { recursive: true }); writeFileSync(join(nonEmpty, 'marker.txt'), 'keep')
    let threw = false
    try { compileIndependentLib({ root, outDir: nonEmpty }) } catch { threw = true }
    check(threw && readFileSync(join(nonEmpty, 'marker.txt'), 'utf8') === 'keep', 'independent compile refuses non-empty outDir and preserves caller marker')
  }

  console.log(JSON.stringify({ tgz: result.tgz, sha256: result.tgzSha256, bytes: result.tgzBytes, files: result.files.length, libJs: result.libJs.length, variantTarballs: 10 }))
  if (process.env.V024_HOST_SMOKE === '1') {
    const host = spawnSync(process.execPath, [join(root, 'probe/scripts/v024-package-host-smoke.mjs')], {
      env: { ...process.env, V024_TGZ: result.tgz }, encoding: 'utf8', timeout: 300_000,
    })
    process.stdout.write(host.stdout ?? ''); process.stderr.write(host.stderr ?? '')
    check(host.status === 0, 'opt-in host smoke (dsh plugin install, Work + fixed tool/Agent) passes')
  }

} finally { rmSync(tmp, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
