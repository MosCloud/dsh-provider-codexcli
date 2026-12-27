#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveDshRuntimeSource, DshSourceError } from '../../scripts/lib/dsh-runtime-source.mjs'
import { readAsarFile } from '../../scripts/lib/asar.mjs'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const T = mkdtempSync(join(tmpdir(), 'v024-dsh-source-')); const ver = '0.4.0-rc.1'
const HOST_ENTRY = { dsh: 'lib/bin.js', 'dsh-llm': 'lib/index.js', 'dsh-agent-preset': 'lib/index.js', 'dsh-base': 'lib/index.js', 'dsh-headless': 'lib/index.js', 'dsh-sdk-protocol': 'lib/index.js' }
const seedEntries = (aiDir, content) => { for (const [pkg, rel] of Object.entries(HOST_ENTRY)) { const file = join(aiDir, pkg, rel); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content ?? `// runtime ${pkg}\n`) } }
function fixture(name, version = ver) { const root = join(T, name); mkdirSync(join(root, 'bin'), { recursive: true }); const bin = join(root, 'bin/dsh'); writeFileSync(bin, `#!/usr/bin/env node\nif (process.argv.includes('--version')) console.log('${version}')\n`); chmodSync(bin, 0o755); for (const pkg of ['dsh', 'dsh-llm', 'dsh-agent-preset', 'dsh-base', 'dsh-headless', 'dsh-sdk-protocol']) { const dir = join(root, 'node_modules/@deepseek-ai', pkg); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${pkg}`, version: pkg === 'dsh-llm' || pkg === 'dsh' ? version : '1.0.0' })) } seedEntries(join(root, 'node_modules/@deepseek-ai')); return { root, bin } }
const errReason = fn => { try { fn(); return 'PASS' } catch (e) { return e instanceof DshSourceError ? e.reason : 'other' } }
const rejectionReasonOk = (child, expectedReason, ran) => {
  const output = `${child.stdout ?? ''}\n${child.stderr ?? ''}`
  const escaped = expectedReason.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return child.error === undefined && child.signal === null && child.status === 1 && ran.length === 0
    && /code:\s*['"]DSH_SOURCE['"]/.test(output)
    && new RegExp(`reason:\\s*['"]${escaped}['"]`).test(output)
    && !/(?:^|\n)\s*(?:CANDIDATE )?DSH runtime source\b/.test(output)
    && !/(?:CANDIDATE REVIEW|version guard ok)/.test(output)
}
try {
  const syntheticStrict = (stdout, stderr, status = 1) => ({ status, signal: null, error: undefined, stdout, stderr })
  const validStrictFailure = "DshSourceError: known direct import failed\n{\n  code: 'DSH_SOURCE',\n  reason: 'mixed-source'\n}\n"
  check(rejectionReasonOk(syntheticStrict('', validStrictFailure), 'mixed-source', []) === true, 'R8 strict assertion accepts genuine DSH_SOURCE exact reason exit1 with zero execution')
  check(rejectionReasonOk(syntheticStrict('DSH runtime source: layout=installation root=/A\n', validStrictFailure), 'mixed-source', []) === false, 'R8 strict assertion rejects success identity output DSH runtime source')
  check(rejectionReasonOk(syntheticStrict('CANDIDATE DSH runtime source (evaluation only; not formal compatibility approval): layout=installation root=/A\n', validStrictFailure), 'mixed-source', []) === false, 'R8 strict assertion rejects candidate success identity output regardless of suffix')
  check(rejectionReasonOk(syntheticStrict('', validStrictFailure.replace('mixed-source', 'mixed-version')), 'mixed-source', []) === false, 'R8 strict assertion rejects wrong reason even with DSH_SOURCE exit1')
  const A = fixture('A'); const B = fixture('B'); const C = fixture('C', '0.4.0-rc.2'); const D = { bin: join(T, 'D-bin') }; writeFileSync(D.bin, `#!/bin/sh\necho ${ver}\n`); chmodSync(D.bin, 0o755)
  const a = resolveDshRuntimeSource({ bin: A.bin, installDir: A.root, expectedVersion: ver }); check(a.layout === 'installation' && a.installRoot === realpathSync(A.root) && a.modulesRoot.startsWith(realpathSync(A.root)) && a.pairingEvidence.actualEntry === realpathSync(A.bin) && a.pairingEvidence.dshHostVersion === ver, 'A+A explicit pair passes and reports same source identity', JSON.stringify(a))
  const abin = resolveDshRuntimeSource({ bin: A.bin, expectedVersion: ver }); check(abin.installRoot === a.installRoot && abin.modulesRoot === a.modulesRoot, 'A bin alone derives its own paired root/modules')
  const spaced = join(T, '随 便 link'); symlinkSync(A.root, spaced); const linked = resolveDshRuntimeSource({ bin: join(spaced, 'bin/dsh'), expectedVersion: ver }); check(linked.binRealpath === a.binRealpath && linked.installRoot === a.installRoot, 'symlink path with spaces/Chinese resolves to same real launcher/root')
  check(errReason(() => resolveDshRuntimeSource({ bin: A.bin, installDir: B.root, expectedVersion: ver })) === 'mixed-source', 'same-version A bin + B root is rejected as mixed-source')
  const Boroot = join(T, 'B-no-launcher'); mkdirSync(join(Boroot, 'node_modules/@deepseek-ai'), { recursive: true }); for (const pkg of ['dsh', 'dsh-llm', 'dsh-agent-preset', 'dsh-base', 'dsh-headless', 'dsh-sdk-protocol']) { const d = join(Boroot, 'node_modules/@deepseek-ai', pkg); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'package.json'), JSON.stringify({ version: ver })) }
  check(errReason(() => resolveDshRuntimeSource({ installDir: Boroot, expectedVersion: ver })) === 'missing-launcher', 'install-only B root with no owned launcher refuses instead of borrowing PATH/Desktop')
  check(['missing-modules','unprovable-entry'].includes(errReason(() => resolveDshRuntimeSource({ bin: D.bin, expectedVersion: ver }))), 'isolated D bin refuses rather than falling back to Desktop when explicit bin cannot pair')
  check(errReason(() => resolveDshRuntimeSource({ bin: A.bin, expectedVersion: '0.4.0-rc.2' })) === 'version-mismatch', 'wrong explicit expected version refuses before pairing success')
  check(errReason(() => resolveDshRuntimeSource({ bin: join(T, 'missing-bin'), expectedVersion: ver })) === 'missing-entry', 'missing/corrupt launcher entry refuses')
  check(errReason(() => resolveDshRuntimeSource({ bin: A.bin, expectedVersion: 'not-semver' })) === 'version-mismatch' && errReason(() => resolveDshRuntimeSource({ bin: C.bin, expectedVersion: ver })) === 'version-mismatch', 'invalid/mismatched candidate version refuses')
  { const outer = fixture('nested-outer'); const inner = fixture('nested-inner'); cpSync(inner.root, join(outer.root, 'nested-install'), { recursive: true }); const nestedBin = join(outer.root, 'nested-install/bin/dsh'); const err = errReason(() => resolveDshRuntimeSource({ bin: nestedBin, installDir: outer.root, expectedVersion: ver })); check(err === 'mixed-source', 'truly embedded inner complete install inside declared outer root is rejected (derived root must equal declared root)', err) }
  { const a3 = fixture('symlink-a'); const bmods = join(B.root, 'node_modules'); rmSync(join(a3.root, 'node_modules'), { recursive: true }); symlinkSync(bmods, join(a3.root, 'node_modules')); check(errReason(() => resolveDshRuntimeSource({ bin: a3.bin, installDir: a3.root, expectedVersion: ver })) === 'mixed-source', 'A modules symlink to B modules is rejected unless real resolved root matches explicit A', errReason(() => resolveDshRuntimeSource({ bin: a3.bin, installDir: a3.root, expectedVersion: ver }))) }
  { const w = fixture('wrapper-mixed'); writeFileSync(w.bin, `#!/bin/sh\nexec ${B.bin} "$@"\n`); chmodSync(w.bin, 0o755); check(errReason(() => resolveDshRuntimeSource({ bin: w.bin, installDir: w.root, expectedVersion: ver })) === 'mixed-source', 'A/bin/dsh shell wrapper exec-ing B/bin/dsh resolves actual entry B and rejects mixed root', errReason(() => resolveDshRuntimeSource({ bin: w.bin, installDir: w.root, expectedVersion: ver }))) }
  { const shellNoExec = join(T, 'ShellParent'); mkdirSync(join(shellNoExec, 'bin'), { recursive: true }); const sb = join(shellNoExec, 'bin/dsh'); writeFileSync(sb, `#!/bin/sh\n${B.bin} "$@"\n`); chmodSync(sb, 0o755); check(errReason(() => resolveDshRuntimeSource({ bin: sb, expectedVersion: ver })) === 'unprovable-entry', 'shell launcher without exec directly invoking B is unknown wrapper and refused') }
  { const llmLink = fixture('llm-link-a'); rmSync(join(llmLink.root, 'node_modules/@deepseek-ai/dsh-llm'), { recursive: true }); symlinkSync(join(B.root, 'node_modules/@deepseek-ai/dsh-llm'), join(llmLink.root, 'node_modules/@deepseek-ai/dsh-llm')); check(errReason(() => resolveDshRuntimeSource({ bin: llmLink.bin, installDir: llmLink.root, expectedVersion: ver })) === 'mixed-source', 'A dsh package with only dsh-llm symlinked to B is rejected by per-package real origin proof') }
  { const badMarker = join(T, 'BadMarker/bin'); mkdirSync(badMarker, { recursive: true }); const bb = join(badMarker, 'dsh'); writeFileSync(bb, `#!/bin/sh\n# dsh-purge cli entry begin\nentry="/nonexistent/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n# dsh-purge cli entry end\nexec ${B.bin} "$@"\n`); chmodSync(bb, 0o755); check(errReason(() => resolveDshRuntimeSource({ bin: bb, expectedVersion: ver })) === 'unprovable-entry', 'Desktop marker comment with actual exec to B is rejected because exec target does not match proven entry variables') }
  { const resources = join(T, 'Resources'); const appRoot = join(resources, 'app/dsh'); const desktop = fixture('desktop'); rmSync(resources, { recursive: true, force: true }); mkdirSync(dirname(appRoot), { recursive: true }); mkdirSync(join(resources, 'app'), { recursive: true }); cpSync(desktop.root, appRoot, { recursive: true }); const cliDir = join(appRoot, 'node_modules/@deepseek-ai/dsh-desktop-host/lib'); mkdirSync(cliDir, { recursive: true }); const entry = join(cliDir, 'cli.js'); writeFileSync(entry, `#!/usr/bin/env node\nconsole.log('${ver}')\n`); chmodSync(entry, 0o755); const wbin = join(resources, 'runtime/cli/bin/dsh'); mkdirSync(dirname(wbin), { recursive: true }); const script = `#!/bin/sh\n# dsh-purge cli entry begin\nentry="\${resources}/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n# dsh-purge cli entry end\nentry="\${0%/*}/../../../app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\nexec "$entry" "$@"\n`; writeFileSync(wbin, `#!/bin/sh\n# dsh-purge cli entry begin\n# dsh-purge cli entry end\nresources="\${0%/*}/../../.."\nentry="$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\nexec "$entry" "$@"\n`); chmodSync(wbin, 0o755); const sep = resolveDshRuntimeSource({ bin: wbin, installDir: appRoot, expectedVersion: ver }); check(sep.layout === 'desktop-separated' && sep.installRoot === realpathSync(appRoot) && sep.entryRealpath === realpathSync(entry), 'legal separated Desktop launcher resolves actual cli.js entry and proves app/dsh root', JSON.stringify({ layout: sep.layout, entry: sep.entryRealpath })) }
  { const makeAsar = (file, files) => { const root = {}; for (const [path, content] of Object.entries(files)) { let node = root; const parts = path.split('/'); for (let i = 0; i < parts.length - 1; i += 1) { node.files ??= {}; node = node.files[parts[i]] ??= { files: {} } } node.files ??= {}; node.files[parts.at(-1)] = { size: Buffer.byteLength(content) } } let offset = 0; for (const [path, content] of Object.entries(files)) { let node = root; for (const part of path.split('/')) node = node.files[part]; node.offset = String(offset); offset += Buffer.byteLength(content) } const header = Buffer.from(JSON.stringify(root)); const preamble = Buffer.alloc(16); preamble.writeUInt32LE(header.length, 12); writeFileSync(file, Buffer.concat([preamble, header, ...Object.values(files).map(x => Buffer.from(x))])) }
  const asarFiles = {}; for (const pkg of ['dsh', 'dsh-llm', 'dsh-agent-preset', 'dsh-base', 'dsh-headless', 'dsh-sdk-protocol']) asarFiles[`dsh/node_modules/@deepseek-ai/${pkg}/package.json`] = JSON.stringify({ version: ver }); for (const [pkg, rel] of Object.entries(HOST_ENTRY)) asarFiles[`dsh/node_modules/@deepseek-ai/${pkg}/${rel}`] = 'export {}\n'; asarFiles['dsh/node_modules/@deepseek-ai/dsh-llm/package.json'] = JSON.stringify({ version: ver, main: 'lib/index.js', exports: { '.': { types: './lib/types/index.d.ts', default: './lib/index.js' } } }); asarFiles['dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'] = 'entry'
  const asarRes = join(T, 'AsarResources'); mkdirSync(join(asarRes, 'app.asar'), { recursive: true }); rmSync(join(asarRes, 'app.asar'), { recursive: true, force: true }); mkdirSync(asarRes, { recursive: true }); const asarPath = join(asarRes, 'app.asar'); makeAsar(asarPath, asarFiles); const aw = join(asarRes, 'runtime/cli/bin/dsh'); mkdirSync(dirname(aw), { recursive: true }); const fakeExec = join(T, 'MacOS/DeepSeek Harness'); mkdirSync(dirname(fakeExec), { recursive: true }); writeFileSync(fakeExec, `#!/bin/sh\necho ${ver}\n`); chmodSync(fakeExec, 0o755); writeFileSync(aw, `#!/bin/sh\n# dsh-purge cli entry begin\nresources="\${0%/*}/../../.."\nentry="$resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n# dsh-purge cli entry end\nexecutable="$resources/../MacOS/DeepSeek Harness"\nELECTRON_RUN_AS_NODE=1 exec "$executable" --expose-internals "$entry" "$@"\n`); chmodSync(aw, 0o755)
  const ar = resolveDshRuntimeSource({ bin: aw, installDir: `${asarPath}/dsh`, expectedVersion: ver }); check(ar.layout === 'asar' && ar.installRoot === `${realpathSync(asarPath)}/dsh` && ar.entryRealpath.endsWith('/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'), 'legal ASAR wrapper resolves virtual app.asar/dsh entry and paired virtual modules root', JSON.stringify({ layout: ar.layout, root: ar.installRoot, entry: ar.entryRealpath }))
  check(errReason(() => resolveDshRuntimeSource({ bin: aw, installDir: `${asarPath}/other`, expectedVersion: ver })) === 'mixed-source', 'ASAR launcher paired root mismatch against declared virtual install root is refused')
  const asarLauncher = `#!/bin/sh\n# dsh-purge cli entry begin\nresources="\${0%/*}/../../.."\nentry="$resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n# dsh-purge cli entry end\nexecutable="$resources/../MacOS/DeepSeek Harness"\nELECTRON_RUN_AS_NODE=1 exec "$executable" --expose-internals "$entry" "$@"\n`
  const sameRes = join(T, 'AsarSameRes'); mkdirSync(sameRes, { recursive: true }); const sameAsarReal = join(sameRes, 'real.asar')
  makeAsar(sameAsarReal, asarFiles); symlinkSync(sameAsarReal, join(sameRes, 'app.asar'))
  const sameAw = join(sameRes, 'runtime/cli/bin/dsh'); mkdirSync(dirname(sameAw), { recursive: true }); writeFileSync(sameAw, asarLauncher); chmodSync(sameAw, 0o755)
  const sameAr = resolveDshRuntimeSource({ bin: sameAw, installDir: `${sameRes}/app.asar/dsh`, expectedVersion: ver })
  check(sameAr.layout === 'asar' && sameAr.installRoot === `${realpathSync(sameAsarReal)}/dsh` && sameAr.entryRealpath.startsWith(`${realpathSync(sameAsarReal)}/dsh/`), 'legal same-Resources app.asar symlink resolves canonical archive entry/root', JSON.stringify({ root: sameAr.installRoot, entry: sameAr.entryRealpath }))
  const crossRes = join(T, 'AsarCrossRes'); mkdirSync(crossRes, { recursive: true }); symlinkSync(sameAsarReal, join(crossRes, 'app.asar'))
  const crossAw = join(crossRes, 'runtime/cli/bin/dsh'); mkdirSync(dirname(crossAw), { recursive: true }); writeFileSync(crossAw, asarLauncher); chmodSync(crossAw, 0o755)
  const crossAsarMark = join(T, 'asar-cross-ran'); writeFileSync(fakeExec, `#!/bin/sh\necho ran >> ${JSON.stringify(crossAsarMark)}\necho ${ver}\n`); chmodSync(fakeExec, 0o755); rmSync(crossAsarMark, { force: true })
  const crossAsarReason = errReason(() => resolveDshRuntimeSource({ bin: crossAw, installDir: `${crossRes}/app.asar/dsh`, expectedVersion: ver }))
  check(crossAsarReason === 'mixed-source' && !existsSync(crossAsarMark), 'app.asar archive symlink to another Resources is refused before executing host executable', crossAsarReason) }
  { const ur = join(T, 'UnpackedRes'); const uapp = join(ur, 'app.asar.unpacked/dsh'); mkdirSync(dirname(uapp), { recursive: true }); cpSync(fixture('unpacked-src').root, uapp, { recursive: true }); const dcli = join(uapp, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'); mkdirSync(dirname(dcli), { recursive: true }); writeFileSync(dcli, 'entry'); writeFileSync(join(ur, 'app.asar'), 'dummy-archive-coexist'); const trace = join(T, 'unpacked-entry-args.txt'); const fakeExe = join(T, 'MacOS/DeepSeek Harness'); writeFileSync(fakeExe, `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(trace)}\necho ${ver}\n`); chmodSync(fakeExe, 0o755); const uw = join(ur, 'runtime/cli/bin/dsh'); mkdirSync(dirname(uw), { recursive: true }); writeFileSync(uw, `#!/bin/sh\n# dsh-purge cli entry begin\nresources="\${0%/*}/../../.."\nentry="$resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\nif [ ! -f "$entry" ]; then entry="$resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"; fi\nif [ ! -f "$entry" ]; then entry="$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"; fi\n# dsh-purge cli entry end\nexecutable="$resources/../MacOS/DeepSeek Harness"\nELECTRON_RUN_AS_NODE=1 exec "$executable" --expose-internals "$entry" "$@"\n`); chmodSync(uw, 0o755); const unpackedRoot = `${ur}/app.asar.unpacked/dsh`; const sep = resolveDshRuntimeSource({ bin: uw, installDir: unpackedRoot, expectedVersion: ver }); const gotArgs = readFileSync(trace, 'utf8'); check(sep.layout === 'desktop-separated' && sep.installRoot === realpathSync(uapp) && sep.entryRealpath.includes('app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js') && gotArgs.includes('app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'), 'shell -f wrapper with app.asar+unpacked coexist selects filesystem-visible unpacked entry; fake executable receives same entry and unpacked root pairs', JSON.stringify({ entry: sep.entryRealpath, args: gotArgs.trim().split('\n')[1] })); check(errReason(() => resolveDshRuntimeSource({ bin: uw, installDir: `${ur}/app.asar/dsh`, expectedVersion: ver })) === 'mixed-source', 'same coexist launcher rejects declared app.asar virtual root because actual shell-selected entry is unpacked'); const cvU = spawnSync(process.execPath, [join(process.cwd(), 'scripts/check-versions.mjs'), '--host'], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, DSH_BIN: uw, DSH_INSTALL_DIR: unpackedRoot }, timeout: 20_000 }); check(cvU.stdout.includes('DSH runtime source:') && cvU.stdout.includes('app.asar.unpacked/dsh') && !/ENOENT/.test(cvU.stdout + cvU.stderr), 'actual check-versions --host on unpacked host uses resolver asar判定/root and does not try nonexistent app.asar', (cvU.stdout + cvU.stderr).slice(-300)) }
  { const dr = join(T, 'DirectRes'); const dres = join(dr, 'app/dsh'); mkdirSync(dirname(dres), { recursive: true }); cpSync(fixture('direct-app').root, dres, { recursive: true }); const dcli = join(dres, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'); mkdirSync(dirname(dcli), { recursive: true }); writeFileSync(dcli, 'entry'); writeFileSync(join(dr, 'app.asar'), 'archive'); mkdirSync(join(dr, 'app.asar.unpacked/dsh'), { recursive: true }); const dtrace = join(T, 'direct-entry-args.txt'); const dfake = join(T, 'MacOS/DeepSeek Harness'); writeFileSync(dfake, `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(dtrace)}\necho ${ver}\n`); chmodSync(dfake, 0o755); const dw = join(dr, 'runtime/cli/bin/dsh'); mkdirSync(dirname(dw), { recursive: true }); writeFileSync(dw, `#!/bin/sh\n# dsh-purge cli entry begin\nresources="\${0%/*}/../../.."\nentry="$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n# dsh-purge cli entry end\nexecutable="$resources/../MacOS/DeepSeek Harness"\nELECTRON_RUN_AS_NODE=1 exec "$executable" --expose-internals "$entry" "$@"\n`); chmodSync(dw, 0o755); const direct = resolveDshRuntimeSource({ bin: dw, installDir: dres, expectedVersion: ver }); const dargs = readFileSync(dtrace, 'utf8'); check(direct.entryRealpath === realpathSync(dcli) && direct.installRoot === realpathSync(dres) && dargs.includes('app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js') && !dargs.includes('app.asar/dsh/'), 'direct no--f template honors its unique app/dsh entry assignment when all three layouts coexist; fake argv matches resolver', JSON.stringify({ entry: direct.entryRealpath, args: dargs.trim().split('\n')[1] })); check(errReason(() => resolveDshRuntimeSource({ bin: dw, installDir: `${dr}/app.asar/dsh`, expectedVersion: ver })) === 'mixed-source', 'same direct template rejects wrong declared ASAR root even when archive exists') }
  {
    const dualFixture = (name, label) => {
      const root = join(T, name); const appRoot = join(root, 'app/dsh')
      for (const pkg of ['dsh', 'dsh-llm', 'dsh-base', 'dsh-agent-preset', 'dsh-headless', 'dsh-sdk-protocol']) {
        const dir = join(appRoot, 'node_modules/@deepseek-ai', pkg); mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${pkg}`, version: ver }))
      }
      seedEntries(join(appRoot, 'node_modules/@deepseek-ai'))
      const entry = join(appRoot, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'); mkdirSync(dirname(entry), { recursive: true })
      writeFileSync(entry, `#!/bin/sh\necho ${label} >> ${JSON.stringify(join(root, 'ran'))}\necho ${ver}\n`); chmodSync(entry, 0o755)
      const bin = join(root, 'runtime/cli/bin/dsh'); mkdirSync(dirname(bin), { recursive: true })
      return { root, appRoot, entry, bin, ran: join(root, 'ran') }
    }
    const launch = (entry, fallbackEntry) => `#!/bin/sh\n# dsh-purge cli entry begin\nresources="\${0%/*}/../../.."\nentry="$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n${fallbackEntry === undefined ? '' : `if [ ! -f "$entry" ]; then entry="$resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"; fi\n`}# dsh-purge cli entry end\nexec "$entry" "$@"\n`
    const a = dualFixture('Dual-A', 'A'); const b = dualFixture('Dual-B', 'B')
    const guard = entry => `#!/bin/sh\n# dsh-purge cli entry begin\nentry="${entry}"\n[ -f "$entry" ] || exit 1\n# dsh-purge cli entry end\nexec "$entry" "$@"\n`
    writeFileSync(a.bin, guard(a.entry)); chmodSync(a.bin, 0o755)
    const pos = resolveDshRuntimeSource({ bin: a.bin, installDir: a.appRoot, expectedVersion: ver })
    check(pos.layout === 'desktop-separated' && pos.entryRealpath === realpathSync(a.entry) && pos.installRoot === realpathSync(a.appRoot) && readFileSync(a.ran, 'utf8').trim() === 'A', 'same-version A+B dual install: launcher entry pointing at A proves and executes A', JSON.stringify({ entry: pos.entryRealpath }))
    rmSync(a.ran, { force: true }); writeFileSync(a.bin, guard(b.entry))
    const abReason = errReason(() => resolveDshRuntimeSource({ bin: a.bin, installDir: a.appRoot, expectedVersion: ver }))
    check(abReason === 'unprovable-entry' && !existsSync(a.ran), 'same-version A+B dual install: A launcher entry pointing at B is refused before executing it', abReason)
    const order = dualFixture('Dual-Order', 'APP')
    const unpackedRoot = join(order.root, 'app.asar.unpacked/dsh'); mkdirSync(dirname(unpackedRoot), { recursive: true }); cpSync(order.appRoot, unpackedRoot, { recursive: true })
    const unpackedEntry = join(unpackedRoot, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'); writeFileSync(unpackedEntry, `#!/bin/sh\necho UNPACKED >> ${JSON.stringify(order.ran)}\necho ${ver}\n`); chmodSync(unpackedEntry, 0o755)
    writeFileSync(order.bin, launch(order.entry, true)); chmodSync(order.bin, 0o755)
    const ordered = resolveDshRuntimeSource({ bin: order.bin, installDir: order.appRoot, expectedVersion: ver })
    check(ordered.entryRealpath === realpathSync(order.entry) && readFileSync(order.ran, 'utf8').trim() === 'APP', 'fallback order opposite to allowedRel order follows actual template order and executes/reports the first existing entry', JSON.stringify({ entry: ordered.entryRealpath }))
    const single = dualFixture('Dual-Single', 'APP'); const singleUnpacked = join(single.root, 'app.asar.unpacked/dsh'); mkdirSync(dirname(singleUnpacked), { recursive: true }); cpSync(single.appRoot, singleUnpacked, { recursive: true }); rmSync(single.appRoot, { recursive: true, force: true })
    const singleEntry = join(singleUnpacked, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'); writeFileSync(singleEntry, `#!/bin/sh\necho UNPACKED >> ${JSON.stringify(single.ran)}\necho ${ver}\n`); chmodSync(singleEntry, 0o755)
    writeFileSync(single.bin, launch(single.entry, true)); chmodSync(single.bin, 0o755)
    const one = resolveDshRuntimeSource({ bin: single.bin, installDir: singleUnpacked, expectedVersion: ver })
    check(one.entryRealpath === realpathSync(singleEntry) && one.installRoot === realpathSync(singleUnpacked) && readFileSync(single.ran, 'utf8').trim() === 'UNPACKED', 'single legal fallback entry (unpacked only) resolves to that entry and its actual install root', JSON.stringify({ entry: one.entryRealpath }))
    const quotedA = dualFixture('Dual-QuotedA', 'QA'); const quotedB = dualFixture('Dual-QuotedB', 'QB'); writeFileSync(quotedA.bin, `#!/bin/sh\n# dsh-purge cli entry begin\nresources='${quotedB.root}'\nentry="$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n# dsh-purge cli entry end\nexec "$entry" "$@"\n`); chmodSync(quotedA.bin, 0o755)
    check(errReason(() => resolveDshRuntimeSource({ bin: quotedA.bin, installDir: quotedA.root, expectedVersion: ver })) === 'unprovable-entry' && !existsSync(quotedB.ran), 'legal shell single-quoted resources assignment pointing at B is refused before executing B')
    for (const prefix of ['export', 'readonly']) { const prefA = dualFixture(`Dual-${prefix}A`, 'PA'); const prefB = dualFixture(`Dual-${prefix}B`, 'PB'); writeFileSync(prefA.bin, `#!/bin/sh\n# dsh-purge cli entry begin\n${prefix} resources="${prefB.root}"\nentry="$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n# dsh-purge cli entry end\nexec "$entry" "$@"\n`); chmodSync(prefA.bin, 0o755); check(errReason(() => resolveDshRuntimeSource({ bin: prefA.bin, installDir: prefA.root, expectedVersion: ver })) === 'unprovable-entry' && !existsSync(prefB.ran), `${prefix} resources assignment pointing at B is refused before executing B`) }
    { const mixA = dualFixture('ExecMix/A', 'EA'); const mixB = dualFixture('ExecMix/B', 'EB'); const expectedDir = join(T, 'ExecMix/MacOS'); mkdirSync(expectedDir, { recursive: true }); const exe = join(expectedDir, 'DeepSeek Harness'); writeFileSync(exe, `#!/bin/sh\necho EA >> ${JSON.stringify(join(T, 'ExecMix/host-exe-ran'))}\necho ${ver}\n`); chmodSync(exe, 0o755)
      const electron = executable => `#!/bin/sh\n# dsh-purge cli entry begin\nresources="\${0%/*}/../../.."\nentry="$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n${executable}\n# dsh-purge cli entry end\nELECTRON_RUN_AS_NODE=1 exec "$executable" --expose-internals "$entry" "$@"\n`
      writeFileSync(mixA.bin, electron('executable="$resources/../MacOS/DeepSeek Harness"')); chmodSync(mixA.bin, 0o755)
      const goodExec = resolveDshRuntimeSource({ bin: mixA.bin, installDir: mixA.appRoot, expectedVersion: ver }); check(goodExec.entryRealpath === realpathSync(mixA.entry) && readFileSync(join(T, 'ExecMix/host-exe-ran'), 'utf8').trim() === 'EA', 'Electron template with host-owned expected executable and verified entry resolves actual A')
      writeFileSync(mixA.bin, electron(`executable="${mixB.entry}"`)); chmodSync(mixA.bin, 0o755)
      const badExecReason = errReason(() => resolveDshRuntimeSource({ bin: mixA.bin, installDir: mixA.appRoot, expectedVersion: ver })); check(badExecReason === 'unprovable-entry' && !existsSync(mixB.ran), 'Electron template executable redirected to B entry is refused before executing B', badExecReason)
    }
    const badOrder = dualFixture('Dual-BadOrder', 'BAD'); writeFileSync(badOrder.bin, `#!/bin/sh\n# dsh-purge cli entry begin\nresources="\${0%/*}/../../.."\nentry="$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\nentry="$resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n[ -f "$entry" ] || exit 1\n# dsh-purge cli entry end\nexec "$entry" "$@"\n`); chmodSync(badOrder.bin, 0o755)
    check(errReason(() => resolveDshRuntimeSource({ bin: badOrder.bin, installDir: badOrder.appRoot, expectedVersion: ver })) === 'unprovable-entry', 'multiple entry assignments without a provable fallback condition are refused as unprovable')
  }
  {
    const realTemplate = `#!/bin/sh
# Run the installed CLI without changing the invoking shell or working directory.
set -e
launcher=$0
while [ -L "$launcher" ]; do
  directory=$(CDPATH= cd -- "$(dirname -- "$launcher")" && pwd -P)
  target=$(readlink "$launcher")
  case "$target" in
    /*) launcher=$target ;;
    *) launcher=$directory/$target ;;
  esac
done
resources=$(CDPATH= cd -- "$(dirname -- "$launcher")/../../.." && pwd -P)
case "$(uname -s)" in
  Linux) executable="$resources/../deepseek-harness" ;;
  *) executable="$resources/../MacOS/DeepSeek Harness" ;;
esac
# dsh-purge cli entry begin
entry="$resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"
if [ ! -f "$entry" ]; then entry="$resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"; fi
if [ ! -f "$entry" ]; then entry="$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"; fi
# dsh-purge cli entry end
ELECTRON_RUN_AS_NODE=1 exec "$executable" --expose-internals "$entry" "$@"
`
    const realFixture = (name, label) => {
      const base = join(T, 'RealTemplate', name); const resources = join(base, 'Contents/Resources'); const appRoot = join(resources, 'app/dsh'); const modules = join(appRoot, 'node_modules/@deepseek-ai')
      for (const pkg of ['dsh', 'dsh-llm', 'dsh-agent-preset', 'dsh-base', 'dsh-headless', 'dsh-sdk-protocol']) { const dir = join(modules, pkg); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: ver })) }
      seedEntries(modules)
      const entry = join(modules, 'dsh-desktop-host/lib/cli.js'); mkdirSync(dirname(entry), { recursive: true }); const mark = join(base, `ran-${label}`)
      writeFileSync(entry, `#!/bin/sh\necho "cli ${label}" >> ${JSON.stringify(mark)}\necho ${ver}\n`); chmodSync(entry, 0o755)
      const exe = join(base, 'Contents/MacOS/DeepSeek Harness'); mkdirSync(dirname(exe), { recursive: true })
      writeFileSync(exe, `#!/bin/sh\necho "exe ${label}" >> ${JSON.stringify(mark)}\nshift\nexec "$@"\n`); chmodSync(exe, 0o755)
      const bin = join(resources, 'runtime/cli/bin/dsh'); mkdirSync(dirname(bin), { recursive: true })
      return { base, resources, appRoot, entry, exe, bin, mark }
    }
    const ra = realFixture('A', 'A'); const rb = realFixture('B', 'B')
    const runReal = (content) => {
      writeFileSync(ra.bin, content); chmodSync(ra.bin, 0o755); rmSync(ra.mark, { force: true }); rmSync(rb.mark, { force: true })
      try { const result = resolveDshRuntimeSource({ bin: ra.bin, installDir: ra.appRoot, expectedVersion: ver }); return { result, ran: existsSync(ra.mark) ? readFileSync(ra.mark, 'utf8').trim().split('\n') : [], bRan: existsSync(rb.mark) } }
      catch (e) { return { error: e instanceof DshSourceError ? e.reason : 'other', message: e.message, ran: existsSync(ra.mark) ? readFileSync(ra.mark, 'utf8').trim().split('\n') : [], bRan: existsSync(rb.mark) } }
    }
    const checkReal = (label, content, message = '') => { const r = runReal(content); check(r.error === 'unprovable-entry' && r.ran.length === 0 && !r.bRan, label, message || JSON.stringify({ error: r.error, message: r.message?.slice(0, 160), ran: r.ran, bRan: r.bRan })) }
    const checkRealOk = (label, content) => { const r = runReal(content); check(r.result?.layout === 'desktop-separated' && r.result.installRoot === realpathSync(ra.appRoot) && r.result.entryRealpath === realpathSync(ra.entry) && JSON.stringify(r.ran) === '["exe A","cli A"]' && !r.bRan, label, JSON.stringify({ layout: r.result?.layout, root: r.result?.installRoot, entry: r.result?.entryRealpath, ran: r.ran, bRan: r.bRan, error: r.error, message: r.message?.slice(0, 160) })) }
    const simpleResources = 'resources="${0%/*}/../../.."'
    const directHost = 'executable="$resources/../MacOS/DeepSeek Harness"'
    const realResourcesOnly = realTemplate.replace(/case "\$\(uname -s\)" in[^]*?esac/, directHost)
    const realPlatformOnly = realTemplate.replace(/^resources=.*$/m, simpleResources)
    checkRealOk('real 0.4.0-rc.1 canonical template resolves A entry/root and executes only A', realTemplate)
    checkRealOk('real resources command + direct host executable variant resolves only A', realResourcesOnly)
    checkRealOk('simplified resources + real platform selection variant resolves only A', realPlatformOnly)
    checkReal('real template launcher redirected to B is refused before executing B', realTemplate.replace('launcher=$0', `launcher="${rb.bin}"`))
    checkReal('real template launcher overwritten after canonical loop is refused before executing B', realTemplate.replace(/^done$/m, `done\nlauncher="${rb.bin}"`))
    checkReal('real template physical resources command redirected elsewhere is refused', realTemplate.replace(/^resources=.*$/m, `resources=$(CDPATH= cd -- "${rb.resources}" && pwd -P)`))
    checkReal('real template missing canonical symlink prelude is refused', realTemplate.replace('launcher=$0\n', ''))
    checkReal('real template direct executable pointing at B is refused before executing B', realResourcesOnly.replace(directHost, `executable="${rb.exe}"`))
    checkReal('real template default platform arm pointing at B is refused before executing B', realTemplate.replace('*) executable="$resources/../MacOS/DeepSeek Harness" ;;', `*) executable="${rb.exe}" ;;`))
    checkReal('real template Linux platform arm pointing at B is refused before executing B', realTemplate.replace('Linux) executable="$resources/../deepseek-harness" ;;', `Linux) executable="${rb.exe}" ;;`))
    checkReal('real template extra executable assignment is refused', realTemplate.replace('*) executable="$resources/../MacOS/DeepSeek Harness" ;;', `*) executable="$resources/../MacOS/DeepSeek Harness" ;;\n  executable="${rb.exe}"`))
    checkReal('real template missing all entry assignments is refused before executing B', realTemplate.replace(/^entry=.*$/gm, '').replace(/^if \[ ! -f "\$entry" \].*$/gm, ''))
    checkReal('real template exec omitting explicit $entry is refused before executing B', realTemplate.replace('exec "$executable" --expose-internals "$entry" "$@"', 'exec "$executable" --expose-internals "$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js" "$@"'))
    checkReal('read heredoc entry override pointing at B is refused before executing B', realTemplate.replace('ELECTRON_RUN_AS_NODE=1 exec', `read -r entry <<'EOF'\n${rb.entry}\nEOF\nELECTRON_RUN_AS_NODE=1 exec`))
    checkReal('read heredoc executable override pointing at B is refused before executing B', realTemplate.replace('ELECTRON_RUN_AS_NODE=1 exec', `read -r executable <<'EOF'\n${rb.exe}\nEOF\nELECTRON_RUN_AS_NODE=1 exec`))
    checkReal('printf -v entry override pointing at B is refused before executing B', realTemplate.replace('ELECTRON_RUN_AS_NODE=1 exec', `printf -v entry '%s' '${rb.entry}'\nELECTRON_RUN_AS_NODE=1 exec`))
    checkReal('parameter-operator executable modification is refused before executing B', realTemplate.replace('ELECTRON_RUN_AS_NODE=1 exec', `: "\${executable:=${rb.exe}}"\nELECTRON_RUN_AS_NODE=1 exec`))
    checkReal('prefixed physical resources assignment is refused', realTemplate.replace(/^resources=.*$/m, (m) => `export ${m}`))
    checkReal('colon default resources:= assignment pointing at B is refused before executing B', realTemplate.replace(/^resources=.*$/m, () => ': "${resources:=' + rb.resources + '}"'))
    checkReal('read heredoc resources assignment pointing at B is refused before executing B', realTemplate.replace(/^resources=.*$/m, () => `read -r resources <<'EOF'\n${rb.resources}\nEOF`))
    checkReal('printf -v resources assignment pointing at B is refused before executing B', realTemplate.replace(/^resources=.*$/m, () => `printf -v resources '%s' '${rb.resources}'`))
    checkReal('eval resources assignment pointing at B is refused before executing B', realTemplate.replace(/^resources=.*$/m, () => `eval 'resources="${rb.resources}"'`))
    checkReal('quote-concatenated eval resources assignment pointing at B is refused before executing B', realTemplate.replace(/^resources=.*$/m, () => `eval 'res''ources="${rb.resources}"'`))
    checkReal('function named resources is refused before executing B', realTemplate.replace(/^resources=.*$/m, () => `resources() { printf '%s' '${rb.resources}'; }`))
    checkReal('parameter operator resources:+ is refused before executing B', realTemplate.replace(/^resources=.*$/m, () => `: "\${resources:+${rb.resources}}"`))
    checkReal('recognized resources overwritten by read heredoc is refused before executing B', realTemplate.replace(/^resources=.*$/m, m => m + `\nread -r resources <<'EOF'\n${rb.resources}\nEOF`))
    checkReal('recognized resources overwritten by printf -v is refused before executing B', realTemplate.replace(/^resources=.*$/m, m => m + `\nprintf -v resources '%s' '${rb.resources}'`))
    checkReal('recognized resources overwritten by quote-concatenated eval is refused before executing B', realTemplate.replace(/^resources=.*$/m, m => m + `\neval 'res''ources="${rb.resources}"'`))
    checkReal('recognized resources followed by colon default operator is refused before executing B', realTemplate.replace(/^resources=.*$/m, m => m + `\n: "\${resources:=${rb.resources}}"`))
    checkReal('marker/comment-only template spoof is refused before executing B', `#!/bin/sh\n# dsh-purge cli entry begin\n# resources=$(CDPATH= cd -- "$(dirname -- "$launcher")/../../.." && pwd -P)\n# entry="$resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n# dsh-purge cli entry end\nexec "${rb.bin}" "$@"\n`)
    // S2 physical ownership: launcher-derived Resources/layouts, entry/install root/package origins.
    {
      const mkPair = tag => {
        const a = realFixture(`S2-${tag}-A`, `S2-${tag}-A`); const b = realFixture(`S2-${tag}-B`, `S2-${tag}-B`)
        writeFileSync(a.bin, realTemplate); chmodSync(a.bin, 0o755); writeFileSync(b.bin, realTemplate); chmodSync(b.bin, 0o755)
        return [a, b]
      }
      const ranOf = (...sides) => sides.flatMap(side => existsSync(side.mark) ? readFileSync(side.mark, 'utf8').trim().split('\n') : [])
      const clearOf = (...sides) => { for (const side of sides) rmSync(side.mark, { force: true }) }
      const statusOf = fn => { try { const result = fn(); return { status: 'accepted', result } } catch (e) { return { status: e instanceof DshSourceError ? e.reason : 'other', message: e.message } } }

      const [ea, eb] = mkPair('Entry')
      clearOf(ea, eb)
      const ordinary = resolveDshRuntimeSource({ bin: ea.bin, installDir: ea.appRoot, expectedVersion: ver })
      check(ordinary.layout === 'desktop-separated' && ordinary.entryRealpath === realpathSync(ea.entry) && ordinary.installRoot === realpathSync(ea.appRoot) && JSON.stringify(ranOf(ea, eb)) === '["exe S2-Entry-A","cli S2-Entry-A"]', 'S2 ordinary real-template A+A accepted and executes only A', JSON.stringify(ranOf(ea, eb)))

      const externalBin = join(T, 'S2-external-dsh'); symlinkSync(ea.bin, externalBin)
      clearOf(ea, eb)
      const viaExternal = resolveDshRuntimeSource({ bin: externalBin, expectedVersion: ver })
      check(viaExternal.binRealpath === realpathSync(ea.bin) && viaExternal.installRoot === realpathSync(ea.appRoot) && JSON.stringify(ranOf(ea, eb)) === '["exe S2-Entry-A","cli S2-Entry-A"]', 'S2 legal external launcher symlink resolves same real launcher/root and executes only A', JSON.stringify(ranOf(ea, eb)))

      const alias = join(dirname(ea.entry), 'cli-real.js'); writeFileSync(alias, readFileSync(ea.entry)); chmodSync(alias, 0o755)
      rmSync(ea.entry); symlinkSync(alias, ea.entry)
      clearOf(ea, eb)
      const sameEntry = resolveDshRuntimeSource({ bin: ea.bin, installDir: ea.appRoot, expectedVersion: ver })
      check(sameEntry.entryRealpath === realpathSync(alias) && sameEntry.installRoot === realpathSync(ea.appRoot) && JSON.stringify(ranOf(ea, eb)) === '["exe S2-Entry-A","cli S2-Entry-A"]', 'S2 legal same-install entry symlink resolves canonical target and executes only A', JSON.stringify({ entry: sameEntry.entryRealpath, ran: ranOf(ea, eb) }))

      rmSync(ea.entry); writeFileSync(ea.entry, `#!/bin/sh\necho "cli S2-Entry-A" >> ${JSON.stringify(ea.mark)}\necho ${ver}\n`); chmodSync(ea.entry, 0o755)
      rmSync(ea.entry); symlinkSync(eb.entry, ea.entry)
      for (const [label, installDirValue] of [['unset', undefined], ['A', ea.appRoot], ['B', eb.appRoot]]) {
        clearOf(ea, eb)
        const outcome = statusOf(() => resolveDshRuntimeSource({ bin: ea.bin, installDir: installDirValue, expectedVersion: ver }))
        check(outcome.status === 'mixed-source' && ranOf(ea, eb).length === 0, `S2 cross-install entry symlink rejected before execution (installDir=${label})`, outcome.status)
      }
      const baseEnv = { ...process.env, DSH_BIN: ea.bin }; delete baseEnv.DSH_INSTALL_DIR
      const runCheck = (args, env) => spawnSync(process.execPath, [join(process.cwd(), 'scripts/check-versions.mjs'), ...args], { cwd: process.cwd(), encoding: 'utf8', env, timeout: 20_000 })
      for (const [label, args, env] of [
        ['host unset', ['--host'], baseEnv],
        ['host B', ['--host'], { ...baseEnv, DSH_INSTALL_DIR: eb.appRoot }],
        ['candidate B', ['--candidate-host', '--expected-version', ver, '--install-dir', eb.appRoot], baseEnv],
      ]) {
        clearOf(ea, eb)
        const child = runCheck(args, env)
        check(rejectionReasonOk(child, 'mixed-source', ranOf(ea, eb)), `S2 check-versions ${label} refuses cross-install entry symlink with zero execution`, JSON.stringify({ exit: child.status, error: child.error?.code, signal: child.signal, expectedReason: 'mixed-source', ran: ranOf(ea, eb), stderrTail: String(child.stderr ?? '').trim().split('\n').slice(-4).join(' | ').slice(0, 360) }))
      }

      const [ra2, rootB] = mkPair('Root')
      const realRoot = join(ra2.resources, 'app/dsh-real'); cpSync(ra2.appRoot, realRoot, { recursive: true })
      writeFileSync(join(realRoot, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'), `#!/bin/sh\necho "cli S2-Root-Real" >> ${JSON.stringify(ra2.mark)}\necho ${ver}\n`); chmodSync(join(realRoot, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'), 0o755)
      rmSync(ra2.appRoot, { recursive: true, force: true }); symlinkSync(realRoot, ra2.appRoot)
      clearOf(ra2, rootB)
      const sameRoot = resolveDshRuntimeSource({ bin: ra2.bin, installDir: ra2.appRoot, expectedVersion: ver })
      check(sameRoot.installRoot === realpathSync(realRoot) && sameRoot.entryRealpath === realpathSync(join(realRoot, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')) && JSON.stringify(ranOf(ra2, rootB)) === '["exe S2-Root-A","cli S2-Root-Real"]', 'S2 legal same-Resources install-root symlink resolves canonical root and executes only same install', JSON.stringify({ root: sameRoot.installRoot, ran: ranOf(ra2, rootB) }))

      const [xa, xb] = mkPair('RootCross')
      rmSync(xa.appRoot, { recursive: true, force: true }); symlinkSync(xb.appRoot, xa.appRoot)
      for (const [label, installDirValue] of [['unset', undefined], ['A', xa.appRoot], ['B', xb.appRoot]]) {
        clearOf(xa, xb)
        const outcome = statusOf(() => resolveDshRuntimeSource({ bin: xa.bin, installDir: installDirValue, expectedVersion: ver }))
        check(outcome.status === 'mixed-source' && ranOf(xa, xb).length === 0, `S2 install-root symlink to B rejected before execution (installDir=${label})`, outcome.status)
      }

      const mg = root => { mkdirSync(join(root, 'node_modules/@deepseek-ai'), { recursive: true }); for (const pkg of ['dsh', 'dsh-llm', 'dsh-agent-preset', 'dsh-base', 'dsh-headless', 'dsh-sdk-protocol']) { const dir = join(root, 'node_modules/@deepseek-ai', pkg); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: ver })) } seedEntries(join(root, 'node_modules/@deepseek-ai')); return { root, bin: join(root, 'bin/dsh'), mark: join(root, 'ran') } }
      const [modA, modB] = [mg(join(T, 'S2-Mod-A')), mg(join(T, 'S2-Mod-B'))]
      for (const side of [modA, modB]) { mkdirSync(dirname(side.bin), { recursive: true }); writeFileSync(side.bin, `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(side.mark)}, 'ran\\n'); if (process.argv.includes('--version')) console.log('${ver}')\n`); chmodSync(side.bin, 0o755) }
      rmSync(join(modA.root, 'node_modules'), { recursive: true }); symlinkSync(join(modB.root, 'node_modules'), join(modA.root, 'node_modules'))
      clearOf({ mark: modA.mark }, { mark: modB.mark })
      const modulesOutcome = statusOf(() => resolveDshRuntimeSource({ bin: modA.bin, expectedVersion: ver }))
      check(modulesOutcome.status === 'mixed-source' && ranOf({ mark: modA.mark }, { mark: modB.mark }).length === 0, 'S2 node_modules symlink to B rejected before version execution without explicit root', modulesOutcome.status)

      const pkgA = mg(join(T, 'S2-Pkg-A')); const pkgB = mg(join(T, 'S2-Pkg-B'))
      for (const side of [pkgA, pkgB]) { mkdirSync(dirname(side.bin), { recursive: true }); writeFileSync(side.bin, `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(side.mark)}, 'ran\\n'); if (process.argv.includes('--version')) console.log('${ver}')\n`); chmodSync(side.bin, 0o755) }
      rmSync(join(pkgA.root, 'node_modules/@deepseek-ai/dsh-base'), { recursive: true }); symlinkSync(join(pkgB.root, 'node_modules/@deepseek-ai/dsh-base'), join(pkgA.root, 'node_modules/@deepseek-ai/dsh-base'))
      clearOf({ mark: pkgA.mark }, { mark: pkgB.mark })
      const pkgOutcome = statusOf(() => resolveDshRuntimeSource({ bin: pkgA.bin, expectedVersion: ver }))
      check(pkgOutcome.status === 'mixed-source' && ranOf({ mark: pkgA.mark }, { mark: pkgB.mark }).length === 0, 'S2 host package dsh-base symlink to B rejected before version execution without explicit root', pkgOutcome.status)
      // R4: six HOST_MODULES runtime entries and supported manifest runtime declarations.
      const [r4a, r4b] = mkPair('R4')
      const r4PkgDir = (side, pkg) => join(side.appRoot, 'node_modules/@deepseek-ai', pkg)
      const r4Status = () => statusOf(() => resolveDshRuntimeSource({ bin: r4a.bin, installDir: r4a.appRoot, expectedVersion: ver }))
      const r4CheckReject = (label, expectedReason) => {
        clearOf(r4a, r4b)
        const outcome = r4Status()
        check(outcome.status === expectedReason && ranOf(r4a, r4b).length === 0, label, JSON.stringify({ status: outcome.status, ran: ranOf(r4a, r4b) }))
      }
      const r4WithManifest = (pkg, manifest, action) => {
        const file = join(r4PkgDir(r4a, pkg), 'package.json'); const original = readFileSync(file)
        writeFileSync(file, JSON.stringify({ version: ver, ...manifest }))
        try { action() } finally { writeFileSync(file, original) }
      }
      for (const [pkg, rel] of Object.entries(HOST_ENTRY)) {
        const aEntry = join(r4PkgDir(r4a, pkg), rel); const bEntry = join(r4PkgDir(r4b, pkg), rel); const original = readFileSync(aEntry)
        rmSync(aEntry); symlinkSync(bEntry, aEntry)
        r4CheckReject(`R4 runtime entry ${pkg}/${rel} symlink A->B rejected mixed-source before execution`, 'mixed-source')
        rmSync(aEntry); writeFileSync(aEntry, original); chmodSync(aEntry, 0o644)
      }
      {
        const aEntry = join(r4PkgDir(r4a, 'dsh-llm'), 'lib/index.js'); const alias = join(dirname(aEntry), 'index-real.js'); const original = readFileSync(aEntry)
        writeFileSync(alias, original); chmodSync(alias, 0o644)
        rmSync(aEntry); symlinkSync(alias, aEntry)
        clearOf(r4a, r4b)
        const same = r4Status()
        check(same.status === 'accepted' && JSON.stringify(ranOf(r4a, r4b)) === '["exe S2-R4-A","cli S2-R4-A"]', 'R4 legal same-package runtime entry symlink accepted and executes only A', JSON.stringify({ status: same.status, ran: ranOf(r4a, r4b) }))
        rmSync(aEntry); writeFileSync(aEntry, original); chmodSync(aEntry, 0o644); rmSync(alias)
      }
      {
        const aEntry = join(r4PkgDir(r4a, 'dsh-headless'), 'lib/index.js'); const original = readFileSync(aEntry); rmSync(aEntry)
        r4CheckReject('R4 missing host runtime entry rejected before execution', 'missing-modules')
        writeFileSync(aEntry, original); chmodSync(aEntry, 0o644)
      }
      {
        const aEntry = join(r4PkgDir(r4a, 'dsh-base'), 'lib/index.js'); const original = readFileSync(aEntry); const siblingEntry = join(r4PkgDir(r4a, 'dsh'), 'lib/bin.js')
        rmSync(aEntry); symlinkSync(siblingEntry, aEntry)
        r4CheckReject('R4 same-install cross-package runtime entry symlink rejected mixed-source', 'mixed-source')
        rmSync(aEntry); writeFileSync(aEntry, original); chmodSync(aEntry, 0o644)
      }
      {
        const alt = join(r4PkgDir(r4a, 'dsh-base'), 'lib/alt.js'); writeFileSync(alt, 'export {}\n')
        r4WithManifest('dsh-base', { main: 'lib/alt.js', exports: { '.': { types: './lib/types/index.d.ts', default: './lib/alt.js' }, './src/*': './src/*' } }, () => {
          clearOf(r4a, r4b)
          const same = r4Status()
          check(same.status === 'accepted' && JSON.stringify(ranOf(r4a, r4b)) === '["exe S2-R4-A","cli S2-R4-A"]', 'R4 manifest declared alternate main/exports runtime entry owned by A accepted (types/wildcard skipped)', JSON.stringify({ status: same.status, ran: ranOf(r4a, r4b) }))
        })
        rmSync(alt)
      }
      {
        const alt = join(r4PkgDir(r4a, 'dsh-headless'), 'lib/node.js'); writeFileSync(alt, 'export {}\n')
        r4WithManifest('dsh-headless', { exports: { '.': { types: './lib/types/index.d.ts', node: { import: './lib/node.js' }, default: './lib/index.js' } } }, () => {
          clearOf(r4a, r4b)
          const same = r4Status()
          check(same.status === 'accepted' && JSON.stringify(ranOf(r4a, r4b)) === '["exe S2-R4-A","cli S2-R4-A"]', 'R4 manifest declared exports node/import runtime branch owned by A accepted', JSON.stringify({ status: same.status, ran: ranOf(r4a, r4b) }))
        })
        rmSync(alt)
      }
      {
        const altBin = join(r4PkgDir(r4a, 'dsh'), 'lib/bin-alt.js'); writeFileSync(altBin, 'export {}\n')
        r4WithManifest('dsh', { bin: { dsh: 'lib/bin-alt.js' } }, () => {
          clearOf(r4a, r4b)
          const same = r4Status()
          check(same.status === 'accepted' && JSON.stringify(ranOf(r4a, r4b)) === '["exe S2-R4-A","cli S2-R4-A"]', 'R4 manifest declared alternate bin runtime entry owned by A accepted', JSON.stringify({ status: same.status, ran: ranOf(r4a, r4b) }))
        })
        rmSync(altBin)
      }
      r4WithManifest('dsh-base', { main: 'lib/missing.js' }, () => r4CheckReject('R4 manifest declared missing runtime entry rejected before execution', 'missing-modules'))
      r4WithManifest('dsh-base', { main: '../dsh/lib/bin.js' }, () => r4CheckReject('R4 manifest declared cross-package runtime entry rejected mixed-source', 'mixed-source'))
      {
        const alt = join(r4PkgDir(r4a, 'dsh-llm'), 'lib/declared-b.js'); symlinkSync(join(r4PkgDir(r4b, 'dsh-llm'), 'lib/index.js'), alt)
        r4WithManifest('dsh-llm', { exports: { '.': { default: './lib/declared-b.js' } } }, () => r4CheckReject('R4 manifest declared runtime entry symlinked to B rejected mixed-source', 'mixed-source'))
        rmSync(alt)
      }
      {
        const alt = join(r4PkgDir(r4a, 'dsh-sdk-protocol'), 'lib/current.js'); writeFileSync(alt, 'export {}\n')
        r4WithManifest('dsh-sdk-protocol', { exports: { '.': { browser: { default: './lib/current.js' } } } }, () => {
          clearOf(r4a, r4b)
          const same = r4Status()
          check(same.status === 'accepted' && JSON.stringify(ranOf(r4a, r4b)) === '["exe S2-R4-A","cli S2-R4-A"]', 'R4 manifest declared exports browser/default runtime branch owned by A accepted', JSON.stringify({ status: same.status, ran: ranOf(r4a, r4b) }))
        })
        rmSync(alt)
      }
      {
        const mapped = join(r4PkgDir(r4a, 'dsh'), 'lib/mapped-bin.js'); writeFileSync(mapped, 'export {}\n')
        r4WithManifest('dsh', { bin: { dsh: 'lib/bin.js' }, exports: { './lib/bin.js': { types: './lib/types/bin.d.ts', default: './lib/mapped-bin.js' } } }, () => {
          clearOf(r4a, r4b)
          const same = r4Status()
          check(same.status === 'accepted' && JSON.stringify(ranOf(r4a, r4b)) === '["exe S2-R4-A","cli S2-R4-A"]', 'R4 dsh exports ./lib/bin.js same-package mapped target accepted', JSON.stringify({ status: same.status, ran: ranOf(r4a, r4b) }))
        })
        rmSync(mapped)
      }
      {
        const mapped = join(r4PkgDir(r4a, 'dsh'), 'lib/mapped-b.js'); symlinkSync(join(r4PkgDir(r4b, 'dsh'), 'lib/bin.js'), mapped)
        r4WithManifest('dsh', { bin: { dsh: 'lib/bin.js' }, exports: { './lib/bin.js': './lib/mapped-b.js' } }, () => r4CheckReject('R4 dsh exports ./lib/bin.js mapping target symlinked to B rejected mixed-source', 'mixed-source'))
        rmSync(mapped)
      }
      {
        const alt = join(r4PkgDir(r4a, 'dsh-base'), 'lib/array-alt.js'); writeFileSync(alt, 'export {}\n')
        r4WithManifest('dsh-base', { exports: ['./lib/index.js', { types: './lib/types/index.d.ts', default: './lib/array-alt.js' }] }, () => {
          clearOf(r4a, r4b)
          const same = r4Status()
          check(same.status === 'accepted' && JSON.stringify(ranOf(r4a, r4b)) === '["exe S2-R4-A","cli S2-R4-A"]', 'R4 exports root array runtime candidates owned by A accepted', JSON.stringify({ status: same.status, ran: ranOf(r4a, r4b) }))
        })
        rmSync(alt)
      }
      {
        const alt = join(r4PkgDir(r4a, 'dsh-base'), 'lib/array-b.js'); symlinkSync(join(r4PkgDir(r4b, 'dsh-base'), 'lib/index.js'), alt)
        r4WithManifest('dsh-base', { exports: ['./lib/index.js', './lib/array-b.js'] }, () => r4CheckReject('R4 exports root array candidate symlinked to B rejected mixed-source', 'mixed-source'))
        rmSync(alt)
      }
      r4WithManifest('dsh-base', { exports: [{ default: 42 }] }, () => r4CheckReject('R4 exports root array with unprovable candidate shape rejected before execution', 'unprovable-entry'))
      {
        const rootIndex = join(r4PkgDir(r4a, 'dsh-llm'), 'index.js'); const bRootIndex = join(r4PkgDir(r4b, 'dsh-llm'), 'index.js'); const original = Buffer.from('export {}\n'); writeFileSync(rootIndex, original); writeFileSync(bRootIndex, 'export const B_INDEX_LOADED = true\n')
        r4WithManifest('dsh-llm', {}, () => { clearOf(r4a, r4b); const same = r4Status(); check(same.status === 'accepted' && JSON.stringify(ranOf(r4a, r4b)) === '["exe S2-R4-A","cli S2-R4-A"]', 'R4 manifest without main/exports accepts same-package default index.js runtime entry', JSON.stringify({ status: same.status, ran: ranOf(r4a, r4b) })) })
        rmSync(rootIndex); symlinkSync(join(r4PkgDir(r4b, 'dsh-llm'), 'index.js'), rootIndex)
        r4WithManifest('dsh-llm', {}, () => r4CheckReject('R4 manifest without main/exports default index.js symlinked to B rejected mixed-source', 'mixed-source'))
        rmSync(rootIndex); symlinkSync(join(r4PkgDir(r4b, 'dsh-llm'), 'index.js'), rootIndex)
        r4WithManifest('dsh-llm', { main: '' }, () => r4CheckReject('R4 empty main falls back to package-root index.js symlinked to B rejected mixed-source', 'mixed-source'))
        rmSync(rootIndex); rmSync(bRootIndex)
      }
      r4WithManifest('dsh-base', { exports: 42 }, () => r4CheckReject('R4 exports root scalar unprovable shape rejected before execution', 'unprovable-entry'))
      {
        const baseEnv = { ...process.env, DSH_BIN: r4a.bin }; delete baseEnv.DSH_INSTALL_DIR
        const runStrict = (args, env) => spawnSync(process.execPath, [join(process.cwd(), 'scripts/check-versions.mjs'), ...args], { cwd: process.cwd(), encoding: 'utf8', env, timeout: 20_000 })
        for (const pkg of ['dsh', 'dsh-llm']) {
          const rel = HOST_ENTRY[pkg]; const aEntry = join(r4PkgDir(r4a, pkg), rel); const bEntry = join(r4PkgDir(r4b, pkg), rel); const original = readFileSync(aEntry)
          rmSync(aEntry); symlinkSync(bEntry, aEntry)
          for (const [label, args, env] of [
            ['host', ['--host', '--strict-runtime'], { ...baseEnv, DSH_INSTALL_DIR: r4a.appRoot }],
            ['candidate', ['--candidate-host', '--strict-runtime', '--expected-version', ver, '--install-dir', r4a.appRoot], baseEnv],
          ]) {
            clearOf(r4a, r4b)
            const child = runStrict(args, env)
            const output = `${child.stdout ?? ''}\n${child.stderr ?? ''}`
            check(rejectionReasonOk(child, 'mixed-source', ranOf(r4a, r4b)), `R4 check-versions --${label} --strict-runtime rejects ${pkg} entry symlink with zero execution`, JSON.stringify({ exit: child.status, error: child.error?.code, signal: child.signal, ran: ranOf(r4a, r4b), tail: output.trim().split('\n').slice(-4).join(' | ').slice(0, 240) }))
          }
          rmSync(aEntry); writeFileSync(aEntry, original); chmodSync(aEntry, 0o644)
        }
      }
      {
        // R5: Desktop cli.js statically imports @deepseek-ai/dsh/lib/bin.js. Prove the nearest package hit and mapped runtime entry.
        const [na, nb] = mkPair('R5Near')
        const jsEntry = mark => `#!/usr/bin/env node\nimport(${JSON.stringify('@deepseek-ai/dsh/lib/bin.js')}).then(({ runCli }) => runCli())`
        writeFileSync(na.entry, jsEntry(na.mark)); writeFileSync(nb.entry, jsEntry(nb.mark)); chmodSync(na.entry, 0o755); chmodSync(nb.entry, 0o755)
        for (const [side, label] of [[na, 'A'], [nb, 'B']]) {
          const dshDir = join(side.appRoot, 'node_modules/@deepseek-ai/dsh')
          writeFileSync(join(dshDir, 'package.json'), JSON.stringify({ version: ver, type: 'module', bin: { dsh: 'lib/bin.js' }, exports: { './lib/*': './lib/*' } }))
          writeFileSync(join(dshDir, 'lib/bin.js'), `import { appendFileSync } from 'node:fs'\nexport function runCli() { appendFileSync(${JSON.stringify(side.mark)}, ${JSON.stringify(`runCli ${label}\n`)}); console.log(${JSON.stringify(ver)}) }\n`)
        }
        const nearDir = join(na.appRoot, 'node_modules/@deepseek-ai/dsh-desktop-host/node_modules/@deepseek-ai')
        mkdirSync(nearDir, { recursive: true })
        clearOf(na, nb)
        const nearBase = resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver })
        check(nearBase.layout === 'desktop-separated' && JSON.stringify(ranOf(na, nb)) === '["exe S2-R5Near-A","runCli A"]', 'R5 Desktop direct import resolves top-level same-install dsh bin', JSON.stringify({ ran: ranOf(na, nb) }))
        symlinkSync(join(na.appRoot, 'node_modules/@deepseek-ai/dsh'), join(nearDir, 'dsh'))
        clearOf(na, nb)
        const nearAlias = resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver })
        check(nearAlias.installRoot === realpathSync(na.appRoot) && JSON.stringify(ranOf(na, nb)) === '["exe S2-R5Near-A","runCli A"]', 'R5 Desktop nearer dsh symlink back to A is same-install and accepted', JSON.stringify({ ran: ranOf(na, nb) }))
        rmSync(join(nearDir, 'dsh')); symlinkSync(join(nb.appRoot, 'node_modules/@deepseek-ai/dsh'), join(nearDir, 'dsh'))
        clearOf(na, nb)
        const nearRejected = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
        check(nearRejected.status === 'mixed-source' && ranOf(na, nb).length === 0, 'R5 Desktop nearer dsh symlink to B is rejected mixed-source before execution', JSON.stringify({ status: nearRejected.status, ran: ranOf(na, nb) }))
        rmSync(join(nearDir, 'dsh'))
        const dshDir = join(na.appRoot, 'node_modules/@deepseek-ai/dsh'); const dist = join(dshDir, 'dist/bin.js'); mkdirSync(dirname(dist), { recursive: true })
        {
          const manifestPath = join(dshDir, 'package.json'); const originalManifest = readFileSync(manifestPath)
          const runNearStrict = (label, expectedReason) => {
            const baseEnv = { ...process.env, DSH_BIN: na.bin }; delete baseEnv.DSH_INSTALL_DIR
            clearOf(na, nb)
            const direct = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
            check(direct.status === expectedReason && ranOf(na, nb).length === 0, `R5 near manifest ${label} rejected directly with zero execution`, JSON.stringify({ status: direct.status, expectedReason, ran: ranOf(na, nb) }))
            for (const [mode, args, env] of [
              ['host', ['--host', '--strict-runtime'], { ...baseEnv, DSH_INSTALL_DIR: na.appRoot }],
              ['candidate', ['--candidate-host', '--strict-runtime', '--expected-version', ver, '--install-dir', na.appRoot], baseEnv],
            ]) {
              clearOf(na, nb)
              const child = spawnSync(process.execPath, [join(process.cwd(), 'scripts/check-versions.mjs'), ...args], { cwd: process.cwd(), encoding: 'utf8', env, timeout: 20_000 })
              check(rejectionReasonOk(child, expectedReason, ranOf(na, nb)), `R5 near manifest ${label} rejected by --${mode} --strict-runtime with zero execution`, JSON.stringify({ exit: child.status, error: child.error?.code, signal: child.signal, expectedReason, ran: ranOf(na, nb), stderrTail: String(child.stderr ?? '').trim().split('\n').slice(-4).join(' | ').slice(0, 360) }))
            }
          }
          rmSync(manifestPath); symlinkSync(join(nb.appRoot, 'node_modules/@deepseek-ai/dsh/package.json'), manifestPath)
          runNearStrict('top-level manifest symlink to B', 'mixed-source')
          rmSync(manifestPath); writeFileSync(manifestPath, originalManifest)
          const nearPkg = join(nearDir, 'dsh'); mkdirSync(join(nearPkg, 'lib'), { recursive: true })
          const nearManifest = join(nearPkg, 'package.json')
          writeFileSync(nearManifest, JSON.stringify({ ...JSON.parse(originalManifest.toString()), version: '0.1.0' }))
          writeFileSync(join(nearPkg, 'lib/bin.js'), readFileSync(join(dshDir, 'lib/bin.js')))
          runNearStrict('near package version mismatch', 'mixed-version')
          rmSync(nearManifest); symlinkSync(join(nb.appRoot, 'node_modules/@deepseek-ai/dsh/package.json'), nearManifest)
          runNearStrict('near package manifest symlink to B', 'mixed-source')
          rmSync(nearManifest)
          writeFileSync(nearManifest, JSON.stringify({ ...JSON.parse(originalManifest.toString()), exports: { './lib/bin.js': { import: './lib/bin.js' } } }))
          clearOf(na, nb)
          const nearEsm = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
          check(nearEsm.status === 'accepted' && JSON.stringify(ranOf(na, nb)) === '["exe S2-R5Near-A","runCli A"]', 'R5 near package ESM import branch accepted only for same-install package', JSON.stringify({ status: nearEsm.status, ran: ranOf(na, nb) }))
          writeFileSync(nearManifest, JSON.stringify({ ...JSON.parse(originalManifest.toString()), exports: { './lib/bin.js': { browser: './lib/bin.js', default: './lib/bin.js' } } }))
          clearOf(na, nb)
          const nearDefault = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
          check(nearDefault.status === 'accepted' && JSON.stringify(ranOf(na, nb)) === '["exe S2-R5Near-A","runCli A"]', 'R5 near package default fallback accepted only for same-install package', JSON.stringify({ status: nearDefault.status, ran: ranOf(na, nb) }))
          writeFileSync(nearManifest, JSON.stringify({ ...JSON.parse(originalManifest.toString()), exports: { './lib/bin.js': { require: './lib/bin.js' } } }))
          runNearStrict('near package require-only export', 'unprovable-entry')
          writeFileSync(nearManifest, JSON.stringify({ ...JSON.parse(originalManifest.toString()), exports: { './lib/bin.js': { import: null, default: './lib/bin.js' } } }))
          runNearStrict('near package explicit disabled import', 'unprovable-entry')
          rmSync(nearPkg, { recursive: true, force: true }); writeFileSync(manifestPath, originalManifest)
        }
        writeFileSync(join(dshDir, 'package.json'), JSON.stringify({ version: ver, type: 'module', bin: { dsh: 'lib/bin.js' }, exports: { './lib/*': './dist/*' } }))
        rmSync(dist, { force: true }); symlinkSync(join(dshDir, 'lib/bin.js'), dist)
        clearOf(na, nb)
        const mappedA = resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver })
        check(JSON.stringify(ranOf(na, nb)) === '["exe S2-R5Near-A","runCli A"]', 'R5 Desktop direct import pattern mapping to same-package target accepted', JSON.stringify({ ran: ranOf(na, nb) }))
        rmSync(dist); symlinkSync(join(nb.appRoot, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), dist)
        clearOf(na, nb)
        const mappedB = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
        check(mappedB.status === 'mixed-source' && ranOf(na, nb).length === 0, 'R5 Desktop direct import pattern mapping target symlinked to B rejected mixed-source', JSON.stringify({ status: mappedB.status, ran: ranOf(na, nb) }))
        writeFileSync(join(dshDir, 'package.json'), JSON.stringify({ version: ver, type: 'module', bin: { dsh: 'lib/bin.js' }, exports: { './lib/bin.js': './dist/bin.js' } })); rmSync(dist); symlinkSync(join(dshDir, 'lib/bin.js'), dist)
        clearOf(na, nb)
        const exactA = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
        check(exactA.status === 'accepted' && JSON.stringify(ranOf(na, nb)) === '["exe S2-R5Near-A","runCli A"]', 'R5 Desktop direct import exact mapping to same-package target accepted', JSON.stringify({ status: exactA.status, ran: ranOf(na, nb) }))
        writeFileSync(join(dshDir, 'package.json'), JSON.stringify({ version: ver, type: 'module', bin: { dsh: 'lib/bin.js' }, exports: { './profile-boot': './lib/bin.js' } }))
        clearOf(na, nb)
        const unmapped = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
        check(['unprovable-entry','mixed-source'].includes(unmapped.status) && ranOf(na, nb).length === 0, 'R5 Desktop direct import without provable runtime mapping is refused before execution', JSON.stringify({ status: unmapped.status, ran: ranOf(na, nb) }))
        {
          const manifestPath = join(dshDir, 'package.json')
          const baseManifest = { version: ver, type: 'module', bin: { dsh: 'lib/bin.js' } }
          const writeManifest = exports => writeFileSync(manifestPath, JSON.stringify({ ...baseManifest, exports }))
          rmSync(dist, { force: true }); symlinkSync(join(nb.appRoot, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), dist)
          for (const [label, exports] of [
            ['normal pattern target to B', { './lib/*': './dist/*' }],
            ['empty-star suffix competition resolves to B', { './lib/bin*.js': './lib/bin.js', './lib/*': './dist/*' }],
            ['empty-star prefix competition resolves to B', { './lib/bin.js*': './lib/bin.js', './lib/*': './dist/*' }],
          ]) {
            writeManifest(exports); clearOf(na, nb)
            const outcome = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
            check(outcome.status === 'mixed-source' && ranOf(na, nb).length === 0, `R5 Desktop direct import ${label} rejected mixed-source before execution`, JSON.stringify({ status: outcome.status, ran: ranOf(na, nb) }))
          }
          for (const literal of ['bin.js?esm', '%62in.js', 'bin.js#esm']) {
            const literalTarget = join(dshDir, 'dist', literal); symlinkSync(join(dshDir, 'lib/bin.js'), literalTarget)
            writeManifest({ './lib/bin.js': `./dist/${literal}` }); clearOf(na, nb)
            const outcome = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
            check(outcome.status === 'mixed-source' && ranOf(na, nb).length === 0, `R5 Desktop direct import URL target ${literal} resolves to actual B module and is rejected before execution`, JSON.stringify({ status: outcome.status, ran: ranOf(na, nb), message: outcome.message }))
            rmSync(literalTarget)
          }
          writeManifest({ './lib/*': './dist/missing-*' }); clearOf(na, nb)
          const missing = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
          check(missing.status === 'missing-modules' && ranOf(na, nb).length === 0, 'R5 Desktop direct import resolver-resolved missing target rejected before execution', JSON.stringify({ status: missing.status, ran: ranOf(na, nb), message: missing.message }))
          rmSync(dist, { force: true }); symlinkSync(join(dshDir, 'lib/bin.js'), dist)
          writeManifest({ './lib/*': './dist/*' }); clearOf(na, nb)
          const mappedSame = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
          check(mappedSame.status === 'accepted' && JSON.stringify(ranOf(na, nb)) === '["exe S2-R5Near-A","runCli A"]', 'R5 Desktop direct import native pattern target back to same package accepted', JSON.stringify({ status: mappedSame.status, ran: ranOf(na, nb) }))
          rmSync(dist); writeFileSync(manifestPath, JSON.stringify({ ...baseManifest, exports: { './lib/*': './lib/*' } }))
          const originalEntry = readFileSync(na.entry)
          const escapedEntry = `#!/usr/bin/env node\nimport { runCli } from '@deepseek-ai/dsh\\/lib\\/bin.js'\nrunCli()\n`
          writeFileSync(na.entry, escapedEntry); chmodSync(na.entry, 0o755)
          clearOf(na, nb)
          const escapedSame = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
          check(escapedSame.status === 'accepted' && JSON.stringify(ranOf(na, nb)) === '["exe S2-R5Near-A","runCli A"]', 'R5 escaped-slash static import with same-install top-level package accepted', JSON.stringify({ status: escapedSame.status, ran: ranOf(na, nb) }))
          symlinkSync(join(nb.appRoot, 'node_modules/@deepseek-ai/dsh'), join(nearDir, 'dsh'))
          clearOf(na, nb)
          const escapedNearB = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
          check(escapedNearB.status === 'mixed-source' && ranOf(na, nb).length === 0, 'R5 escaped-slash static import still proves nearer B package and rejects before execution', JSON.stringify({ status: escapedNearB.status, ran: ranOf(na, nb) }))
          rmSync(join(nearDir, 'dsh'))
          writeFileSync(na.entry, originalEntry); chmodSync(na.entry, 0o755)
          writeFileSync(manifestPath, JSON.stringify({ ...baseManifest, exports: { './lib/*': './lib/*' } }))
        }
        {
          // Canonicalization must not erase the fact that the launcher selected a Desktop CLI entry.
          const entryBytes = readFileSync(na.entry)
          const realEntry = join(dirname(na.entry), 'cli-real.js')
          writeFileSync(realEntry, entryBytes); chmodSync(realEntry, 0o755)
          rmSync(na.entry); symlinkSync(realEntry, na.entry)
          clearOf(na, nb)
          const aliasSame = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
          check(aliasSame.status === 'accepted' && JSON.stringify(ranOf(na, nb)) === '["exe S2-R5Near-A","runCli A"]', 'R5 Desktop entry alias to same-install cli-real.js accepted and executes only A', JSON.stringify({ status: aliasSame.status, ran: ranOf(na, nb) }))
          symlinkSync(join(nb.appRoot, 'node_modules/@deepseek-ai/dsh'), join(nearDir, 'dsh'))
          clearOf(na, nb)
          const aliasNearB = statusOf(() => resolveDshRuntimeSource({ bin: na.bin, installDir: na.appRoot, expectedVersion: ver }))
          check(aliasNearB.status === 'mixed-source' && ranOf(na, nb).length === 0, 'R5 Desktop entry alias with nearer B package rejected mixed-source before execution', JSON.stringify({ status: aliasNearB.status, ran: ranOf(na, nb) }))
          const aliasEnv = { ...process.env, DSH_BIN: na.bin }; delete aliasEnv.DSH_INSTALL_DIR
          for (const [mode, args, env] of [
            ['host', ['--host', '--strict-runtime'], { ...aliasEnv, DSH_INSTALL_DIR: na.appRoot }],
            ['candidate', ['--candidate-host', '--strict-runtime', '--expected-version', ver, '--install-dir', na.appRoot], aliasEnv],
          ]) {
            clearOf(na, nb)
            const child = spawnSync(process.execPath, [join(process.cwd(), 'scripts/check-versions.mjs'), ...args], { cwd: process.cwd(), encoding: 'utf8', env, timeout: 20_000 })
            check(rejectionReasonOk(child, 'mixed-source', ranOf(na, nb)), `R5 Desktop entry alias with nearer B rejected by --${mode} --strict-runtime with zero execution`, JSON.stringify({ exit: child.status, error: child.error?.code, signal: child.signal, ran: ranOf(na, nb), stderrTail: String(child.stderr ?? '').trim().split('\n').slice(-4).join(' | ').slice(0, 360) }))
          }
          rmSync(join(nearDir, 'dsh')); rmSync(na.entry); writeFileSync(na.entry, entryBytes); chmodSync(na.entry, 0o755)
        }
        {
          // R7: non-template explicit JS entries with a known direct dependency must
          // still be proved; ordinary launchers without that import are not forced
          // into the Desktop-specific contract.
          const explicitEntry = join(dirname(na.entry), 'explicit-node-entry.mjs')
          const explicitRequireEntry = join(dirname(na.entry), 'explicit-node-entry.cjs')
          const writeExplicit = (path, source) => { writeFileSync(path, source); chmodSync(path, 0o755) }
          const explicitStatus = path => statusOf(() => resolveDshRuntimeSource({ bin: path, installDir: na.appRoot, expectedVersion: ver }))
          const explicitStrict = (path, label, expectedStatus) => {
            clearOf(na, nb)
            const direct = explicitStatus(path)
            check(direct.status === expectedStatus && ranOf(na, nb).length === 0, `R7 explicit entry ${label} rejected directly before execution`, JSON.stringify({ status: direct.status, ran: ranOf(na, nb) }))
            const baseEnv = { ...process.env, DSH_BIN: path }; delete baseEnv.DSH_INSTALL_DIR
            for (const [mode, args, env] of [
              ['host', ['--host', '--strict-runtime'], { ...baseEnv, DSH_INSTALL_DIR: na.appRoot }],
              ['candidate', ['--candidate-host', '--strict-runtime', '--expected-version', ver, '--install-dir', na.appRoot], baseEnv],
            ]) {
              clearOf(na, nb)
              const child = spawnSync(process.execPath, [join(process.cwd(), 'scripts/check-versions.mjs'), ...args], { cwd: process.cwd(), encoding: 'utf8', env, timeout: 20_000 })
              check(rejectionReasonOk(child, expectedStatus, ranOf(na, nb)), `R7 explicit entry ${label} rejected by --${mode} --strict-runtime with zero execution`, JSON.stringify({ exit: child.status, error: child.error?.code, signal: child.signal, expectedReason: expectedStatus, ran: ranOf(na, nb), stderrTail: String(child.stderr ?? '').trim().split('\n').slice(-4).join(' | ').slice(0, 360) }))
            }
          }
          const staticSource = `#!/usr/bin/env node\nimport { runCli } from '@deepseek-ai/dsh/lib/bin.js'\nrunCli()\n`
          writeExplicit(explicitEntry, staticSource)
          clearOf(na, nb)
          const explicitSame = explicitStatus(explicitEntry)
          check(explicitSame.status === 'accepted' && JSON.stringify(ranOf(na, nb)) === '["runCli A"]', 'R7 explicit JS entry with known import and same-install package accepted', JSON.stringify({ status: explicitSame.status, ran: ranOf(na, nb) }))
          symlinkSync(join(nb.appRoot, 'node_modules/@deepseek-ai/dsh'), join(nearDir, 'dsh'))
          explicitStrict(explicitEntry, 'static import with nearer B', 'mixed-source')
          const variants = [
            ['literal dynamic import', `#!/usr/bin/env node\nimport('@deepseek-ai/dsh/lib/bin.js').then(({ runCli }) => runCli())\n`, explicitEntry],
            ['no-substitution template dynamic import', `#!/usr/bin/env node\nimport(\`@deepseek-ai/dsh/lib/bin.js\`).then(({ runCli }) => runCli())\n`, explicitEntry],
            ['parenthesized dynamic import', `#!/usr/bin/env node\nimport(('@deepseek-ai/dsh/lib/bin.js')).then(({ runCli }) => runCli())\n`, explicitEntry],
            ['escaped-slash static import', `#!/usr/bin/env node\nimport { runCli } from '@deepseek-ai/dsh\\/lib\\/bin.js'\nrunCli()\n`, explicitEntry],
            ['unicode-escaped static import', `#!/usr/bin/env node\nimport { runCli } from '\\u0040deepseek-ai/dsh/lib/bin.js'\nrunCli()\n`, explicitEntry],
            ['literal require', `#!/usr/bin/env node\nconst { runCli } = require('@deepseek-ai/dsh/lib/bin.js')\nrunCli()\n`, explicitRequireEntry],
            ['parenthesized require argument', `#!/usr/bin/env node\nconst { runCli } = require(('@deepseek-ai/dsh/lib/bin.js'))\nrunCli()\n`, explicitRequireEntry],
            ['parenthesized require callee', `#!/usr/bin/env node\nconst { runCli } = (require)('@deepseek-ai/dsh/lib/bin.js')\nrunCli()\n`, explicitRequireEntry],
            ['module.require member call', `#!/usr/bin/env node\nconst { runCli } = module.require('@deepseek-ai/dsh/lib/bin.js')\nrunCli()\n`, explicitRequireEntry],
            ['module computed require member call', `#!/usr/bin/env node\nconst { runCli } = module['require']('@deepseek-ai/dsh/lib/bin.js')\nrunCli()\n`, explicitRequireEntry],
            ['module parenthesized computed require member call', `#!/usr/bin/env node\nconst { runCli } = module[('require')]('@deepseek-ai/dsh/lib/bin.js')\nrunCli()\n`, explicitRequireEntry],
            ['parenthesized module.require member call', `#!/usr/bin/env node\nconst { runCli } = (module.require)('@deepseek-ai/dsh/lib/bin.js')\nrunCli()\n`, explicitRequireEntry],
            ['new require constructor', `#!/usr/bin/env node\nconst { runCli } = new require('@deepseek-ai/dsh/lib/bin.js')\nrunCli()\n`, explicitRequireEntry],
            ['new parenthesized require constructor', `#!/usr/bin/env node\nconst { runCli } = new ((require))(('@deepseek-ai/dsh/lib/bin.js'))\nrunCli()\n`, explicitRequireEntry],
            ['new module.require member constructor', `#!/usr/bin/env node\nconst { runCli } = new module.require('@deepseek-ai/dsh/lib/bin.js')\nrunCli()\n`, explicitRequireEntry],
            ['new computed module require constructor', `#!/usr/bin/env node\nconst { runCli } = new module[('require')]('@deepseek-ai/dsh/lib/bin.js')\nrunCli()\n`, explicitRequireEntry],
          ]
          for (const [label, source, path] of variants) {
            writeExplicit(path, source)
            explicitStrict(path, label, label.includes('require') ? 'unprovable-entry' : 'mixed-source')
          }
          const wrapper = join(na.appRoot, 'explicit-node-wrapper')
          writeExplicit(wrapper, `#!/bin/sh\nexec ${explicitEntry} "$@"\n`)
          writeExplicit(explicitEntry, staticSource)
          explicitStrict(wrapper, 'shell wrapper to JS entry', 'mixed-source')
          rmSync(join(nearDir, 'dsh'))
          writeExplicit(explicitEntry, `#!/usr/bin/env node\nimport(('@deepseek-ai/dsh/lib/bin.js')).then(({ runCli }) => runCli())\n`)
          clearOf(na, nb)
          const parenthesizedSame = explicitStatus(explicitEntry)
          check(parenthesizedSame.status === 'accepted' && JSON.stringify(ranOf(na, nb)) === '["runCli A"]', 'R7 parenthesized literal dynamic import with same-install package accepted', JSON.stringify({ status: parenthesizedSame.status, ran: ranOf(na, nb) }))
          writeExplicit(explicitEntry, `#!/usr/bin/env node\nimport fs from 'node:fs'\nconsole.log(${JSON.stringify(ver)})\n`)
          symlinkSync(join(nb.appRoot, 'node_modules/@deepseek-ai/dsh'), join(nearDir, 'dsh'))
          clearOf(na, nb)
          const ordinary = explicitStatus(explicitEntry)
          check(ordinary.status === 'accepted' && ranOf(na, nb).length === 0, 'R7 ordinary explicit JS entry without known dsh import is not rejected by Desktop dependency contract', JSON.stringify({ status: ordinary.status, ran: ranOf(na, nb) }))
          writeExplicit(explicitRequireEntry, `#!/usr/bin/env node\nmodule.require('node:fs')\nconsole.log(${JSON.stringify(ver)})\n`)
          clearOf(na, nb)
          const ordinaryRequire = explicitStatus(explicitRequireEntry)
          check(ordinaryRequire.status === 'accepted' && ranOf(na, nb).length === 0, 'R7 ordinary module.require of an unrelated module is not rejected', JSON.stringify({ status: ordinaryRequire.status, ran: ranOf(na, nb) }))
          writeExplicit(explicitRequireEntry, `#!/usr/bin/env node\nmodule[('require')]('node:fs')\nconsole.log(${JSON.stringify(ver)})\n`)
          clearOf(na, nb)
          const ordinaryComputedRequire = explicitStatus(explicitRequireEntry)
          check(ordinaryComputedRequire.status === 'accepted' && ranOf(na, nb).length === 0, 'R7 ordinary module[(\'require\')] of an unrelated module is not rejected', JSON.stringify({ status: ordinaryComputedRequire.status, ran: ranOf(na, nb) }))
          writeExplicit(explicitEntry, `#!/usr/bin/env node\nclass Foo {}\nnew Foo\nnew Date(0)\nconsole.log(${JSON.stringify(ver)})\n`)
          clearOf(na, nb)
          const ordinaryNew = explicitStatus(explicitEntry)
          check(ordinaryNew.status === 'accepted' && ranOf(na, nb).length === 0, 'R7 unrelated NewExpression (including no-argument form) is allowed', JSON.stringify({ status: ordinaryNew.status, ran: ranOf(na, nb) }))
          rmSync(join(nearDir, 'dsh'))
        }
      }
      {
        // R5 ASAR restricted direct-import proof: no Node resolver inside a virtual archive;
        // only unambiguous exact/native/ESM-condition mappings are accepted.
        const restrictedRes = join(T, 'R5RestrictedResources')
        const restrictedArchive = join(restrictedRes, 'app.asar')
        const restrictedMark = join(T, 'R5-restricted-ran')
        const restrictedExe = join(T, 'MacOS/DeepSeek Harness')
        const restrictedBin = join(restrictedRes, 'runtime/cli/bin/dsh')
        mkdirSync(dirname(restrictedExe), { recursive: true }); mkdirSync(dirname(restrictedBin), { recursive: true })
        writeFileSync(restrictedExe, `#!/bin/sh\necho ran >> ${JSON.stringify(restrictedMark)}\necho ${ver}\n`); chmodSync(restrictedExe, 0o755)
        writeFileSync(restrictedBin, `#!/bin/sh\n# dsh-purge cli entry begin\nresources="\${0%/*}/../../.."\nentry="$resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"\n# dsh-purge cli entry end\nexecutable="$resources/../MacOS/DeepSeek Harness"\nELECTRON_RUN_AS_NODE=1 exec "$executable" --expose-internals "$entry" "$@"\n`); chmodSync(restrictedBin, 0o755)
        const writeRestrictedAsar = exportsValue => {
          const files = {}
          for (const pkg of ['dsh', 'dsh-llm', 'dsh-agent-preset', 'dsh-base', 'dsh-headless', 'dsh-sdk-protocol']) {
            files[`dsh/node_modules/@deepseek-ai/${pkg}/package.json`] = JSON.stringify(pkg === 'dsh' ? { version: ver, type: 'module', bin: { dsh: 'lib/bin.js' }, ...(exportsValue === undefined ? {} : { exports: exportsValue }) } : { version: ver })
          }
          for (const [pkg, rel] of Object.entries(HOST_ENTRY)) files[`dsh/node_modules/@deepseek-ai/${pkg}/${rel}`] = 'export {}\n'
          files['dsh/node_modules/@deepseek-ai/dsh/lib/bin.js?esm'] = 'export {}\n'
          for (const extra of ['lib/NODE_MODULES/bin.js', 'lib/node_Modules/bin.js', 'lib/node_modules2/bin.js']) files[`dsh/node_modules/@deepseek-ai/dsh/${extra}`] = 'export {}\n'
          files['dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'] = 'entry'
          const root = {}
          for (const [path, content] of Object.entries(files)) { let node = root; const parts = path.split('/'); for (let i = 0; i < parts.length - 1; i += 1) { node.files ??= {}; node = node.files[parts[i]] ??= { files: {} } } node.files ??= {}; node.files[parts.at(-1)] = { size: Buffer.byteLength(content) } }
          let offset = 0
          for (const [path, content] of Object.entries(files)) { let node = root; for (const part of path.split('/')) node = node.files[part]; node.offset = String(offset); offset += Buffer.byteLength(content) }
          const header = Buffer.from(JSON.stringify(root)); const preamble = Buffer.alloc(16); preamble.writeUInt32LE(header.length, 12)
          writeFileSync(restrictedArchive, Buffer.concat([preamble, header, ...Object.values(files).map(x => Buffer.from(x))]))
        }
        const restricted = exportsValue => {
          writeRestrictedAsar(exportsValue); rmSync(restrictedMark, { force: true })
          return statusOf(() => resolveDshRuntimeSource({ bin: restrictedBin, installDir: `${restrictedArchive}/dsh`, expectedVersion: ver }))
        }
        for (const [label, exportsValue] of [
          ['absent exports', undefined],
          ['native pattern', { './lib/*': './lib/*' }],
          ['exact mapping', { './lib/bin.js': './lib/bin.js' }],
          ['ESM import branch', { './lib/bin.js': { import: './lib/bin.js' } }],
          ['default fallback', { './lib/bin.js': { browser: './lib/bin.js', default: './lib/bin.js' } }],
          ['exact target with node_modules2 segment', { './lib/bin.js': './lib/node_modules2/bin.js' }],
          ['pattern with non-empty valid capture', { './lib/bin.*': './lib/bin.*' }],
        ]) {
          const outcome = restricted(exportsValue)
          check(outcome.status === 'accepted' && existsSync(restrictedMark), `R5 ASAR restricted ${label} accepted`, JSON.stringify({ status: outcome.status, ran: existsSync(restrictedMark) }))
        }
        for (const [label, exportsValue, expected] of [
          ['require-only export', { './lib/bin.js': { require: './lib/bin.js' } }, 'unprovable-entry'],
          ['explicit disabled import', { './lib/bin.js': { import: null, default: './lib/bin.js' } }, 'unprovable-entry'],
          ['node-addons null before default', { './lib/bin.js': { 'node-addons': null, default: './lib/bin.js' } }, 'unprovable-entry'],
          ['module-sync null before default', { './lib/bin.js': { 'module-sync': null, default: './lib/bin.js' } }, 'unprovable-entry'],
          ['unknown version-dependent condition before default', { './lib/bin.js': { 'electron-custom': './lib/bin.js', default: './lib/bin.js' } }, 'unprovable-entry'],
          ['competing matching patterns', { './lib/*': './lib/*', './lib/bin*': './lib/missing-*' }, 'unprovable-entry'],
          ['URL-like target', { './lib/bin.js': './lib/bin.js?esm' }, 'unprovable-entry'],
          ['mixed subpath and condition keys', { './lib/bin.js': './lib/bin.js', default: './lib/bin.js' }, 'unprovable-entry'],
          ['exact target with dot segment', { './lib/bin.js': './lib/./bin.js' }, 'unprovable-entry'],
          ['pattern target with dot segment', { './lib/*': './lib/./*' }, 'unprovable-entry'],
          ['condition nested target with dot segment', { './lib/bin.js': { import: './lib/./bin.js' } }, 'unprovable-entry'],
          ['pattern target trailing empty segment', { './lib/*': './lib/*/' }, 'unprovable-entry'],
          ['exact target with uppercase NODE_MODULES segment', { './lib/bin.js': './lib/NODE_MODULES/bin.js' }, 'unprovable-entry'],
          ['pattern target with mixed-case node_Modules segment', { './lib/*': './lib/node_Modules/*' }, 'unprovable-entry'],
          ['pattern capture dot target same pattern', { './lib/bin*js': './lib/bin*js' }, 'unprovable-entry'],
          ['pattern capture dot exact-looking target', { './lib/bin*js': './lib/bin.js' }, 'unprovable-entry'],
          ['pattern capture dot nested condition target', { './lib/bin*js': { import: './lib/bin*js' } }, 'unprovable-entry'],
          ['missing mapped target', { './lib/*': './lib/missing-*' }, 'missing-modules'],
        ]) {
          const outcome = restricted(exportsValue)
          check(outcome.status === expected && !existsSync(restrictedMark), `R5 ASAR restricted ${label} rejected before execution`, JSON.stringify({ status: outcome.status, expected, ran: existsSync(restrictedMark), message: outcome.message }))
        }
        {
          // Same invalid manifests under the physical Node ESM helper are the control.
          const physRoot = join(T, 'R7-physical-exports')
          const physPkg = join(physRoot, 'node_modules/@deepseek-ai/dsh')
          mkdirSync(join(physPkg, 'lib'), { recursive: true })
          writeFileSync(join(physRoot, 'entry.mjs'), 'export {}\n')
          writeFileSync(join(physPkg, 'lib/bin.js'), 'export {}\n')
          for (const extra of ['lib/NODE_MODULES/bin.js', 'lib/node_Modules/bin.js', 'lib/node_modules2/bin.js']) {
            mkdirSync(dirname(join(physPkg, extra)), { recursive: true }); writeFileSync(join(physPkg, extra), 'export {}\n')
          }
          const physicalResolve = exportsValue => {
            writeFileSync(join(physPkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: ver, type: 'module', bin: { dsh: 'lib/bin.js' }, exports: exportsValue }))
            const r = spawnSync(process.execPath, ['--experimental-import-meta-resolve', '--no-warnings', join(process.cwd(), 'scripts/lib/esm-resolve-helper.mjs'), '@deepseek-ai/dsh/lib/bin.js', pathToFileURL(join(physRoot, 'entry.mjs')).href], { encoding: 'utf8', timeout: 5_000 })
            let payload
            try { payload = JSON.parse(r.stdout.trim()) } catch { payload = undefined }
            return { status: r.status, signal: r.signal, error: r.error, payload }
          }
          for (const [label, exportsValue, expectedCode] of [
            ['mixed subpath and condition keys', { './lib/bin.js': './lib/bin.js', default: './lib/bin.js' }, 'ERR_INVALID_PACKAGE_CONFIG'],
            ['exact target with dot segment', { './lib/bin.js': './lib/./bin.js' }, 'ERR_INVALID_PACKAGE_TARGET'],
            ['pattern target with dot segment', { './lib/*': './lib/./*' }, 'ERR_INVALID_PACKAGE_TARGET'],
            ['condition nested target with dot segment', { './lib/bin.js': { import: './lib/./bin.js' } }, 'ERR_INVALID_PACKAGE_TARGET'],
            ['exact target with uppercase NODE_MODULES segment', { './lib/bin.js': './lib/NODE_MODULES/bin.js' }, 'ERR_INVALID_PACKAGE_TARGET'],
            ['pattern target with mixed-case node_Modules segment', { './lib/*': './lib/node_Modules/*' }, 'ERR_INVALID_PACKAGE_TARGET'],
            ['pattern capture dot same pattern', { './lib/bin*js': './lib/bin*js' }, 'ERR_INVALID_MODULE_SPECIFIER'],
            ['pattern capture dot exact-looking target', { './lib/bin*js': './lib/bin.js' }, 'ERR_INVALID_MODULE_SPECIFIER'],
            ['pattern capture dot nested condition target', { './lib/bin*js': { import: './lib/bin*js' } }, 'ERR_INVALID_MODULE_SPECIFIER'],
          ]) {
            const r = physicalResolve(exportsValue)
            check(r.status === 1 && r.signal === null && r.error === undefined && r.payload?.ok === false && r.payload?.code === expectedCode,
              `R7 physical Node helper rejects ${label} with ${expectedCode}`, JSON.stringify({ status: r.status, signal: r.signal, error: r.error?.code, payload: r.payload }))
          }
          const physicalValid = physicalResolve({ './lib/bin.js': './lib/bin.js' })
          check(physicalValid.status === 0 && physicalValid.payload?.ok === true, 'R7 physical Node helper accepts same valid exact mapping control', JSON.stringify({ status: physicalValid.status, payload: physicalValid.payload }))
          const physicalNodeModules2 = physicalResolve({ './lib/bin.js': './lib/node_modules2/bin.js' })
          check(physicalNodeModules2.status === 0 && physicalNodeModules2.payload?.ok === true, 'R7 physical Node helper accepts node_modules2 full-segment control', JSON.stringify({ status: physicalNodeModules2.status, payload: physicalNodeModules2.payload }))
        }
      }
      {
        // R5 ASAR bounds: only complete declared byte ranges are readable; legal zero length remains valid.
        const boundsAsar = join(T, 'R5-bounds.asar')
        const writeArchive = (offset, size, data) => { const header = Buffer.from(JSON.stringify({ files: { 'a.txt': { offset, size } } })); const preamble = Buffer.alloc(16); preamble.writeUInt32LE(header.length, 12); writeFileSync(boundsAsar, Buffer.concat([preamble, header, Buffer.from(data)])) }
        writeArchive(0, 10, '0123456789'); check(readAsarFile(boundsAsar, 'a.txt') === '0123456789', 'R5 ASAR valid numeric 10-byte range reads exact content')
        writeArchive('0', '10', '0123456789'); check(readAsarFile(boundsAsar, 'a.txt') === '0123456789', 'R5 ASAR valid decimal string offset/size reads exact content')
        writeArchive(0, 0, ''); check(readAsarFile(boundsAsar, 'a.txt') === '', 'R5 ASAR legal zero-length entry remains readable')
        for (const [label, offset, size, data] of [
          ['size beyond data tail', 0, 11, '0123456789'], ['offset plus size beyond tail', 1, 10, '0123456789'], ['negative offset', -1, 1, 'x'], ['negative size', 0, -1, 'x'], ['fractional offset', 0.5, 1, 'x'], ['fractional size', 0, 1.5, 'x'], ['non-numeric offset string', 'abc', 1, 'x'], ['scientific size string', 0, '1e1', '0123456789'], ['unsafe integer', Number.MAX_SAFE_INTEGER + 1, 1, 'x'], ['missing size', 0, undefined, 'x'],
        ]) { writeArchive(offset, size, data); check(readAsarFile(boundsAsar, 'a.txt') === undefined, `R5 ASAR rejects ${label}`) }
        // Chromium Pickle headers include 0-3 alignment bytes after the unpadded JSON string;
        // offset 4 is the complete header pickle size from offset 8, offset 12 is unpadded JSON length.
        const pickleArchive = (wantPad, truncate = 0, data = '0123456789') => {
          let marker = 0
          while (marker < 8 && (4 - (Buffer.byteLength(JSON.stringify({ files: { 'a.txt': { offset: '0', size: Buffer.byteLength(data) } }, ...(marker === 0 ? {} : { marker: 'x'.repeat(marker) }) })) % 4)) % 4 !== wantPad) marker += 1
          const raw = Buffer.from(JSON.stringify({ files: { 'a.txt': { offset: '0', size: Buffer.byteLength(data) } }, ...(marker === 0 ? {} : { marker: 'x'.repeat(marker) }) }))
          const padding = Buffer.alloc(wantPad, 0x20); const header = Buffer.concat([raw, padding]); const pre = Buffer.alloc(16)
          pre.writeUInt32LE(4, 0); pre.writeUInt32LE(8 + header.length, 4); pre.writeUInt32LE(4 + header.length, 8); pre.writeUInt32LE(raw.length, 12)
          const bytes = Buffer.concat([pre, header, Buffer.from(data)])
          return truncate > 0 ? bytes.subarray(0, bytes.length - truncate) : bytes
        }
        for (const pad of [0, 1, 2, 3]) {
          writeFileSync(boundsAsar, pickleArchive(pad)); check(readAsarFile(boundsAsar, 'a.txt') === '0123456789', `R5 ASAR pickle ${pad}-byte padding preserves exact 10-byte content`)
          writeFileSync(boundsAsar, pickleArchive(pad, 1)); check(readAsarFile(boundsAsar, 'a.txt') === undefined, `R5 ASAR pickle ${pad}-byte padding rejects tail truncated by one byte`)
          writeFileSync(boundsAsar, pickleArchive(pad, 0, '')); check(readAsarFile(boundsAsar, 'a.txt') === '', `R5 ASAR pickle ${pad}-byte padding preserves legal zero-length file`)
        }
        {
          const standard = pickleArchive(2)
          const H = standard.readUInt32LE(4), P = standard.readUInt32LE(8), L = standard.readUInt32LE(12)
          const mutateStandard = (label, mutate) => {
            const bytes = Buffer.from(standard); mutate(bytes); writeFileSync(boundsAsar, bytes)
            check(readAsarFile(boundsAsar, 'a.txt') === undefined, `R5 ASAR standard header rejects ${label}`)
          }
          mutateStandard('JSON declaration one byte short', b => b.writeUInt32LE(L - 1, 12))
          mutateStandard('JSON declaration empty', b => b.writeUInt32LE(0, 12))
          mutateStandard('JSON declaration too large', b => b.writeUInt32LE(L + 12, 12))
          mutateStandard('outer pickle size mismatch', b => b.writeUInt32LE(H + 4, 4))
          mutateStandard('inner payload size mismatch', b => b.writeUInt32LE(P - 4, 8))
          mutateStandard('outer size pickle magic not 4', b => b.writeUInt32LE(0, 0))
          mutateStandard('damaged standard header with zero outer/inner sizes does not downgrade to legacy', b => { b.writeUInt32LE(0, 4); b.writeUInt32LE(0, 8) })
          const legacyTooLarge = Buffer.from(pickleArchive(0)); legacyTooLarge.writeUInt32LE(0, 0); legacyTooLarge.writeUInt32LE(0, 4); legacyTooLarge.writeUInt32LE(0, 8); legacyTooLarge.writeUInt32LE(0xffff, 12)
          writeFileSync(boundsAsar, legacyTooLarge); check(readAsarFile(boundsAsar, 'a.txt') === undefined, 'R5 ASAR legacy header with out-of-range declaration rejected')
        }
      }
    }
  }
  const v020 = spawnSync(process.execPath, [join(process.cwd(), 'probe/scripts/v020-agent-integration-check.mjs')], { cwd: process.cwd(), encoding: 'utf8', env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin:${join(realpathSync(A.root), 'bin')}`, HOME: T, DSH_HOME: join(T, 'home'), DSH_BIN: A.bin, DSH_INSTALL_DIR: B.root }, timeout: 20_000 })
  check(v020.status !== 0 && /belongs to install root|not declared|outside install root/.test(v020.stdout + v020.stderr) && !/headless|starting/i.test(v020.stdout), 'actual v020 entry refuses A+B before any headless setup', (v020.stdout + v020.stderr).slice(-300))
  const cv = spawnSync(process.execPath, [join(process.cwd(), 'scripts/check-versions.mjs'), '--host'], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, DSH_BIN: A.bin, DSH_INSTALL_DIR: B.root }, timeout: 20_000 })
  check(cv.status !== 0 && /belongs to install root|not declared|outside install root/.test(cv.stdout + cv.stderr), 'actual check-versions --host refuses the same A+B mixed source before checks', (cv.stdout + cv.stderr).slice(-300))
  const v020a = spawnSync(process.execPath, [join(process.cwd(), 'probe/scripts/v020-agent-integration-check.mjs')], { cwd: process.cwd(), encoding: 'utf8', env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin:${join(realpathSync(A.root), 'bin')}`, HOME: T, DSH_HOME: join(T, 'home'), DSH_BIN: A.bin, DSH_INSTALL_DIR: A.root }, timeout: 20_000 })
  const cva = spawnSync(process.execPath, [join(process.cwd(), 'scripts/check-versions.mjs'), '--host'], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, DSH_BIN: A.bin, DSH_INSTALL_DIR: A.root }, timeout: 20_000 })
  const parseId = text => /DSH runtime source:.*?root=(\S+) bin=(\S+) entry=(\S+) modules=(\S+)/.exec(text)?.slice(1); const va = parseId(v020a.stdout); const ca = parseId(cva.stdout); check(va !== undefined && ca !== undefined && va[0] === ca[0] && va[1] === ca[1] && va[2] === ca[2] && va[3] === ca[3], 'v020 and check-versions actual entries print identical canonical root/bin/entry/modules identity for A+A (later unrelated checks may fail)', JSON.stringify({ v020: va, cv: ca, v020Out: (v020a.stdout + v020a.stderr).slice(0, 500) }))
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
