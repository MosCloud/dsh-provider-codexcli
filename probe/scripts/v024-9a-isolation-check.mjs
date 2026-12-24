#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runFilingLive } from './lib/9a-filing-live-run.mjs'
let failed = 0; const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const T = mkdtempSync(join(tmpdir(), 'v024-9a-iso-')); const log = join(T, 'fake.log')
const writeFake = (name, body) => { const f = join(T, name); writeFileSync(f, `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(log)}, JSON.stringify({argv: process.argv.slice(2), home: process.env.HOME, key: process.env.FAKE_API_KEY ?? null, codexHome: process.env.CODEX_HOME}) + '\\n')\n${body}\n`); chmodSync(f, 0o755); return f }
const good = writeFake('fake-good.mjs', `if (process.argv.includes('--version')) { console.log('codex-cli 0.180.0'); process.exit(0) }\nprocess.exit(1)`)
const badVersion = writeFake('fake-bad-version.mjs', `process.exit(1)`)
const roots = () => new Set(readdirSync(tmpdir()).filter(n => n.startsWith('v024-9a-filing-')))
const makePreflight = (sourceHome, codexBin, authMaterial = join(sourceHome, 'auth.json')) => ({ sourceHome, authMaterial, codexBin, tools: { sqlite3: '/usr/bin/sqlite3', zstd: '/usr/bin/zstd' }, model: 'approved-model', effort: 'low', budgetTurns: 3 })
try {
  const source = join(T, 'source'); mkdirSync(source); writeFileSync(join(source, 'auth.json'), '{"synthetic":true}\n')
  process.env.FAKE_API_KEY = 'must-not-leak'; process.env.V024_FAKE_LOG = log
  const before = roots(); const origHome = process.env.HOME
  let missingError; try { await runFilingLive(makePreflight(source, good, join(T, 'missing-auth.json'))) } catch (e) { missingError = e.message }
  check(/missing|ENOENT/.test(String(missingError)) && !existsSync(log) && process.env.FAKE_API_KEY === 'must-not-leak' && [...roots()].filter(x => !before.has(x)).length === 0, 'missing auth material fails before CLI and restores env/cleans own root')
  const linkAuth = join(T, 'auth-link.json'); symlinkSync(join(source, 'auth.json'), linkAuth)
  let linkError; try { await runFilingLive(makePreflight(source, good, linkAuth)) } catch (e) { linkError = e.message }
  check(/regular file/.test(String(linkError)) && !existsSync(log) && process.env.FAKE_API_KEY === 'must-not-leak', 'symlink auth material refused before CLI')
  const emptyAuth = join(T, 'auth-empty.json'); writeFileSync(emptyAuth, '')
  let emptyError; try { await runFilingLive(makePreflight(source, good, emptyAuth)) } catch (e) { emptyError = e.message }
  check(/empty/.test(String(emptyError)) && !existsSync(log) && [...roots()].filter(x => !before.has(x)).length === 0, 'empty auth material refused before CLI and root cleaned')
  let versionError; try { await runFilingLive(makePreflight(source, badVersion)) } catch (e) { versionError = e.message }
  const vLines = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
  check(versionError !== undefined && vLines.length === 1 && vLines[0].argv[0] === '--version' && vLines[0].key === null && vLines[0].home !== origHome && /v024-9a-filing-/.test(vLines[0].home) && [...roots()].filter(x => !before.has(x)).length === 0 && process.env.FAKE_API_KEY === 'must-not-leak', 'version query inherits isolated HOME/CODEX_HOME without injected API key; failure cleans root and restores env', JSON.stringify(vLines))
  rmSync(log, { force: true })
  let handshakeError; try { await runFilingLive(makePreflight(source, good)) } catch (e) { handshakeError = e.message }
  const hLines = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
  check(handshakeError !== undefined && hLines.some(l => l.argv.includes('--version') && l.key === null) && hLines.some(l => l.argv.includes('app-server') && l.key === null && l.home !== origHome) && [...roots()].filter(x => !before.has(x)).length === 0 && process.env.FAKE_API_KEY === 'must-not-leak', 'handshake failure starts app-server with isolated whitelist env, then cleans server/root and restores env', JSON.stringify({ handshakeError, lines: hLines }))
  // SIGTERM while model/list hangs: stdin closes now but fake delays real exit 450ms.
  // Every cleanup path must wait for that promise/termination and keep root until exit.
  {
    const holdLog = join(T, 'hold.log')
    const holder = join(T, 'fake-hold.mjs')
    writeFileSync(holder, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import readline from 'node:readline'
const log = phase => appendFileSync(${JSON.stringify(holdLog)}, phase + '\\n')
if (process.argv.includes('--version')) { console.log('codex-cli 0.180.0'); process.exit(0) }
log('app-server')
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.method === 'initialize') { send({ id: m.id, result: { userAgent: 'codex-cli/0.180.0' } }); return }
  if (m.method === 'model/list') { log('model-list') }
}).on('close', () => { log('stdinClosed'); setTimeout(() => { log('preExit'); process.exit(0) }, 450) })
`); chmodSync(holder, 0o755)
    const wrapper = join(T, 'run-live-wrapper.mjs')
    writeFileSync(wrapper, `import { runFilingLive } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'probe/scripts/lib/9a-filing-live-run.mjs')).href)}\nconst source=${JSON.stringify(source)}; const authMaterial=join${JSON.stringify('')}\n`)
    // Wrapper has static imports and a JSON preflight; it exits 0 only if runFilingLive returns true.
    writeFileSync(wrapper, `import { runFilingLive } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'probe/scripts/lib/9a-filing-live-run.mjs')).href)}\ntry { await runFilingLive({ sourceHome: ${JSON.stringify(source)}, authMaterial: ${JSON.stringify(join(source, 'auth.json'))}, codexBin: ${JSON.stringify(holder)}, tools: { sqlite3: '/usr/bin/sqlite3', zstd: '/usr/bin/zstd' }, model: 'approved-model', effort: 'low', budgetTurns: 3 }) } catch (error) { console.error(error); process.exit(1) }\n`)
    const child = spawn(process.execPath, [wrapper], { env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? tmpdir(), V024_HOLD_LOG: holdLog, V024_FAKE_API_KEY: 'must-not-leak' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''; child.stderr.on('data', c => { stderr += c })
    const sleep = ms => new Promise(r => setTimeout(r, ms))
    for (let i = 0; i < 100 && !(existsSync(holdLog) && readFileSync(holdLog, 'utf8').includes('model-list')); i += 1) await sleep(20)
    const phaseFlag = existsSync(holdLog) ? readFileSync(holdLog, 'utf8').split('\n').filter(Boolean) : []
    const rootFromHolder = (() => { const m = phaseFlag.length >= 0 ? null : null; return null })()
    // Discover isolated root from live runner's spawned fake env: holder logs codexHome too via supplementary file.
    // The holder process inherited CODEX_HOME; record it through /proc-like child inspection is unavailable, so
    // derive by scanning only new prefixes created since before this block.
    const beforeSignal = roots()
    const waitingRoots = [...beforeSignal]
    const childExit = new Promise(resolve => { child.once('exit', (code, signal) => { child.exitSnapshot = { code, signal }; resolve() }) })
    child.kill('SIGTERM'); await sleep(90)
    const midFlag = existsSync(holdLog) ? readFileSync(holdLog, 'utf8').split('\n').filter(Boolean) : []
    const existsDuringCleanup = waitingRoots.filter(r => existsSync(join(tmpdir(), r)))
    await Promise.race([childExit, sleep(3000)]); await sleep(50)
    const afterExitExists = waitingRoots.filter(r => existsSync(join(tmpdir(), r)))
    check(phaseFlag.includes('model-list') && midFlag.includes('stdinClosed') && !midFlag.includes('preExit') && waitingRoots.length === 1 && existsDuringCleanup.length === 1 && afterExitExists.length === 0 && child.exitSnapshot?.code === 143 && stderr === '',
      'SIGTERM during hung model/list shares one stop promise: root remains while child alive after stdin close, runner exits 143 only after real exit, then own root cleaned', JSON.stringify({ phaseFlag, midFlag, waitingRoots, existsDuringCleanup, afterExitExists, exit: child.exitSnapshot, stderr }))
  }
} finally { rmSync(T, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
