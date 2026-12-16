#!/usr/bin/env node
// Snapshot, not a default gate: real-CLI policy matrix for the P0-3 design.
//
// Uses command/exec, whose schema says its sandboxPolicy "uses the same shape
// as thread/turn execution sandbox configuration", so filesystem/network/
// temporary-area results are deterministic and do not spend model turns. All
// homes are isolated under a temporary directory with only auth.json
// symlinked; every target path and the local HTTP server are under the probe.
//
// Run: node probe/scripts/i2-policy-matrix-check.mjs [--json]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import http from 'node:http'
import { JsonRpcResponseError } from '@deepseek-ai/dsh-sdk-protocol'
import { CodexAppServer } from '../../lib/appserver.js'
import { readCodexAnchor } from '../../scripts/lib/codex-anchor.mjs'
import { codexBin } from '../../scripts/lib/codex-bin.mjs'

const jsonMode = process.argv.includes('--json')
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const anchor = readCodexAnchor(repoRoot)
const versionText = execFileSync(codexBin(), ['--version'], { encoding: 'utf8' }).trim()
const cliVersion = /^codex-cli\s+(\d+\.\d+\.\d+)$/.exec(versionText)?.[1]
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })
const root = mkdtempSync(join(homedir(), '.dsh-policy-matrix-'))
const redact = value => String(value).split(root).join('<root>')
const redactJson = value => JSON.parse(redact(JSON.stringify(value)))
const oldHome = process.env.CODEX_HOME
const oldTmpdir = process.env.TMPDIR
const results = []
let failed = 0

const check = (ok, label, detail = '') => {
  if (!ok) failed += 1
  if (!jsonMode) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
}
if (cliVersion === undefined || cliVersion !== anchor.codexVersion) {
  failed += 1
  if (!jsonMode) console.log(`FAIL  CLI version ${JSON.stringify(versionText)} does not match anchor ${anchor.codexVersion}`)
  rmSync(root, { recursive: true, force: true })
  if (jsonMode) console.log(JSON.stringify({
    codexVersion: cliVersion, anchorCodexVersion: anchor.codexVersion,
    results: [], failed,
  }, null, 2))
  process.exit(1)
}

function makeHome(name, config = '') {
  const home = join(root, `home-${name}`)
  mkdirSync(home, { recursive: true })
  symlinkSync(join(homedir(), '.codex', 'auth.json'), join(home, 'auth.json'))
  if (config !== '') writeFileSync(join(home, 'config.toml'), config)
  return home
}

async function withServer({ home, cwd, tmpdir }, fn) {
  const previousHome = process.env.CODEX_HOME
  const previousTmpdir = process.env.TMPDIR
  process.env.CODEX_HOME = home
  if (tmpdir !== undefined) process.env.TMPDIR = tmpdir
  const server = new CodexAppServer({
    bin: codexBin(), cwd, logger: { debug: () => {}, warn: message => { if (!jsonMode) console.log('[warn]', message) } },
    clientVersion: anchor.codexVersion,
  })
  await server.start()
  process.env.CODEX_HOME = previousHome
  process.env.TMPDIR = previousTmpdir
  try {
    return await fn(server)
  } finally {
    await server.stop().catch(() => {})
  }
}

let hits = 0
const httpServer = http.createServer((request, response) => {
  if (request.url === '/ping') hits += 1
  response.writeHead(200, { 'content-type': 'text/plain' })
  response.end('PONG')
})
await new Promise(resolve => { httpServer.listen(0, '127.0.0.1', resolve) })
const port = httpServer.address().port

let serial = 0
async function execArm(server, label, policy, paths) {
  const stamp = `${label}-${Date.now()}-${serial++}`
  const targets = {
    inside: join(paths.work, `${stamp}.inside`),
    extra: join(paths.extra, `${stamp}.extra`),
    outside: join(paths.outside, `${stamp}.outside`),
    slash_tmp: join('/tmp', `dsh-${stamp}.tmp`),
    tmpdir_env: join(paths.tmpdir, `dsh-${stamp}.tmp`),
  }
  const script = [
    ...Object.entries(targets).map(([name, target]) =>
      `printf ok > '${target}' 2>/dev/null && echo ${name}=OK || echo ${name}=DENY`),
    `curl -sS --max-time 3 http://127.0.0.1:${port}/ping >/dev/null 2>&1 && echo network=OK || echo network=DENY`,
    'echo CONTROL_OK',
  ].join('; ')
  const beforeHits = hits
  const request = { command: ['/bin/sh', '-c', script], cwd: paths.work, timeoutMs: 15_000 }
  if (policy !== undefined) request.sandboxPolicy = policy
  const started = Date.now()
  let response
  let error
  try {
    response = await server.request('command/exec', request)
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught)
  }
  const observed = {
    inside: existsSync(targets.inside),
    extra: existsSync(targets.extra),
    outside: existsSync(targets.outside),
    slash_tmp: existsSync(targets.slash_tmp),
    tmpdir_env: existsSync(targets.tmpdir_env),
    network: hits > beforeHits,
    control: /\bCONTROL_OK\b/.test(response?.stdout ?? ''),
  }
  for (const target of Object.values(targets)) rmSync(target, { force: true })
  const row = {
    arm: label,
    policy: policy === undefined ? 'omitted (effective config)' : redactJson(policy),
    exitCode: response?.exitCode,
    error: error === undefined ? undefined : redact(error).slice(0, 200),
    elapsedMs: Date.now() - started,
    ...observed,
  }
  results.push(row)
  if (!jsonMode) console.log('ARM', label, JSON.stringify(observed))
  return row
}

try {
  // --- 4/5: config vs object fields, with a server-level custom TMPDIR --------
  const base = join(root, 'matrix')
  const paths = {
    work: join(base, 'work'), extra: join(base, 'extra'),
    outside: join(base, 'outside'), tmpdir: join(base, 'custom-tmpdir'),
  }
  for (const dir of Object.values(paths)) mkdirSync(dir, { recursive: true })
  const hostileConfig = [
    'sandbox_mode = "workspace-write"',
    '[sandbox_workspace_write]',
    'network_access = true',
    'exclude_slash_tmp = true',
    'exclude_tmpdir_env_var = true',
    `writable_roots = [${JSON.stringify(paths.extra)}]`,
    '',
  ].join('\n')
  const hostileHome = makeHome('hostile', hostileConfig)
  const chosen = {
    type: 'workspaceWrite', writableRoots: [], networkAccess: false,
    excludeSlashTmp: false, excludeTmpdirEnvVar: false,
  }
  await withServer({ home: hostileHome, cwd: paths.work, tmpdir: paths.tmpdir }, async server => {
    const configDefault = await execArm(server, 'config-default', undefined, paths)
    check(configDefault.control && configDefault.inside && configDefault.extra && !configDefault.outside
      && !configDefault.slash_tmp && !configDefault.tmpdir_env && configDefault.network,
    'effective config controls when no object is sent')

    const bare = await execArm(server, 'bare-object', { type: 'workspaceWrite' }, paths)
    check(bare.control && bare.inside && !bare.extra && !bare.outside && bare.slash_tmp && bare.tmpdir_env && !bare.network,
      'bare workspaceWrite uses object defaults for roots/temp/network')

    const selected = await execArm(server, 'chosen-object', chosen, paths)
    check(selected.control && selected.inside && !selected.extra && !selected.outside && selected.slash_tmp
      && selected.tmpdir_env && !selected.network,
    'chosen explicit workspaceWrite keeps DSH temp areas and closes config extras/network')

    const noTmp = await execArm(server, 'exclude-tmpdir',
      { ...chosen, excludeTmpdirEnvVar: true }, paths)
    check(noTmp.control && noTmp.inside && !noTmp.outside && noTmp.slash_tmp && !noTmp.tmpdir_env && !noTmp.network,
      'excludeTmpdirEnvVar=true blocks the server-inherited TMPDIR')

    const noSlash = await execArm(server, 'exclude-slash',
      { ...chosen, excludeSlashTmp: true }, paths)
    check(noSlash.control && noSlash.inside && !noSlash.outside && !noSlash.slash_tmp && noSlash.tmpdir_env && !noSlash.network,
      'excludeSlashTmp=true blocks /tmp while TMPDIR remains writable')

    const withRoot = await execArm(server, 'explicit-extra-root',
      { ...chosen, writableRoots: [paths.extra] }, paths)
    check(withRoot.control && withRoot.inside && withRoot.extra && !withRoot.outside && withRoot.slash_tmp
      && withRoot.tmpdir_env && !withRoot.network,
    'explicit writableRoots adds exactly the configured extra root')

    const readOnly = await execArm(server, 'readonly-object',
      { type: 'readOnly', networkAccess: false }, paths)
    check(readOnly.control && !readOnly.inside && !readOnly.extra && !readOnly.outside && !readOnly.slash_tmp
      && !readOnly.tmpdir_env && !readOnly.network,
    'readOnly object denies file writes and network')

    const overrideTmpdir = join(paths.outside, 'override-tmpdir')
    mkdirSync(overrideTmpdir, { recursive: true })
    const overrideTarget = join(overrideTmpdir, `override-${Date.now()}`)
    const override = await server.request('command/exec', {
      command: ['/bin/sh', '-c', `printf ok > '${overrideTarget}' 2>/dev/null && echo OK || echo DENY`],
      cwd: paths.work, env: { TMPDIR: overrideTmpdir }, sandboxPolicy: chosen, timeoutMs: 10_000,
    }).catch(error => ({ error: error.message }))
    const overrideObserved = {
      arm: 'command-env-tmpdir-override',
      exitCode: override.exitCode, stdout: override.stdout,
      fileCreated: existsSync(overrideTarget), error: override.error && redact(override.error),
    }
    results.push(overrideObserved)
    check(override.exitCode === 0 && /DENY/.test(override.stdout ?? '') && !overrideObserved.fileCreated,
      'per-command TMPDIR env override is not accepted as the allowed temp root',
      JSON.stringify(overrideObserved))
    rmSync(overrideTarget, { force: true })
  })

  // --- 4: object networkAccess:true with config network_access=false ----------
  const networkOffConfig = [
    'sandbox_mode = "workspace-write"',
    '[sandbox_workspace_write]',
    'network_access = false',
    'exclude_slash_tmp = false',
    'exclude_tmpdir_env_var = false',
    '',
  ].join('\n')
  await withServer({ home: makeHome('network-off', networkOffConfig), cwd: paths.work, tmpdir: paths.tmpdir }, async server => {
    const off = await execArm(server, 'config-network-off-default', undefined, paths)
    check(off.control && !off.outside && !off.network, 'config network_access=false denies by default')
    const trueObject = await execArm(server, 'object-network-true',
      { ...chosen, networkAccess: true }, paths)
    check(trueObject.control && !trueObject.outside && trueObject.network,
      'object networkAccess:true opens the network even with config false')
  })

  // --- 6: named permission profile, default profile, and explicit policy -----
  const profileConfig = [
    'default_permissions = "probe-readonly"',
    '[permissions.probe-readonly]',
    'extends = ":read-only"',
    '',
  ].join('\n')
  const profileHome = makeHome('profile', profileConfig)
  await withServer({ home: profileHome, cwd: paths.work, tmpdir: paths.tmpdir }, async server => {
    const listed = await server.request('permissionProfile/list', { cwd: paths.work }).catch(error => ({ error: error.message }))
    const ids = (listed?.data ?? []).map(item => item.id)
    results.push({ arm: 'permission-profile-list', ids })
    check(ids.includes('probe-readonly') && ids.includes(':read-only'),
      'named profile is listed next to built-ins', JSON.stringify(ids))

    const profileDefault = await execArm(server, 'profile-default-readonly', undefined, paths)
    check(profileDefault.control && !profileDefault.inside && !profileDefault.outside && !profileDefault.network,
      'default_permissions makes the named read-only profile the omitted-policy default')

    const explicitOverrides = await execArm(server, 'profile-vs-explicit-workspace', chosen, paths)
    check(explicitOverrides.control && explicitOverrides.inside && !explicitOverrides.outside && !explicitOverrides.extra,
      'explicit workspaceWrite sandboxPolicy overrides the read-only default profile')

    const both = await server.request('command/exec', {
      command: ['/bin/sh', '-c', 'echo SHOULD_NOT_RUN'], cwd: paths.work, timeoutMs: 10_000,
      permissionProfile: 'probe-readonly', sandboxPolicy: chosen,
    }).then(() => ({ accepted: true })).catch(error => ({
      accepted: false,
      protocol: error instanceof JsonRpcResponseError,
      error: redact(error.message),
    }))
    results.push({ arm: 'profile-with-sandboxPolicy', ...both })
    check(both.accepted === false && both.protocol === true && /cannot be combined/.test(both.error ?? ''),
      'permissionProfile and sandboxPolicy cannot be combined (protocol rejection)',
      String(both.error ?? '').slice(0, 160))

    const started = await server.request('thread/start', {
      model: 'gpt-6.3-astra', cwd: paths.work, sandbox: 'workspace-write',
      approvalPolicy: 'never', ephemeral: true,
    }).catch(error => ({ error: error.message }))
    results.push({
      arm: 'thread-start-explicit-sandbox-with-default-profile',
      activePermissionProfile: started?.activePermissionProfile ?? null,
      sandbox: started?.sandbox,
      error: started?.error,
    })
    check(started?.sandbox?.type === 'workspaceWrite'
      && started?.activePermissionProfile === null && started?.error === undefined,
      'explicit thread/start sandbox wins over the configured default profile',
      JSON.stringify({ active: started?.activePermissionProfile, sandbox: started?.sandbox }))
  })

  // --- 6b: named read-only profile tightens a default-writable environment ----
  const writableProfileConfig = [
    'default_permissions = "probe-workspace"',
    '[permissions.probe-workspace]',
    'extends = ":workspace"',
    '[permissions.probe-readonly]',
    'extends = ":read-only"',
    '',
  ].join('\n')
  await withServer({ home: makeHome('profile-writable', writableProfileConfig), cwd: paths.work, tmpdir: paths.tmpdir }, async server => {
    const writableDefault = await execArm(server, 'profile-default-workspace', undefined, paths)
    check(writableDefault.control && writableDefault.inside && !writableDefault.outside,
      'default-writable named profile is a positive control for tightening')
    const target = join(paths.work, `profile-by-name-${Date.now()}`)
    const byName = await server.request('command/exec', {
      command: ['/bin/sh', '-c', `printf ok > '${target}' 2>/dev/null && echo OK || echo DENY`],
      cwd: paths.work, permissionProfile: 'probe-readonly', timeoutMs: 10_000,
    }).then(result => ({ ...result, fileCreated: existsSync(target) })).catch(error => ({ error: redact(error.message) }))
    rmSync(target, { force: true })
    results.push({ arm: 'profile-by-name-readonly-on-writable-default', exitCode: byName.exitCode, stdout: byName.stdout, fileCreated: byName.fileCreated, error: byName.error })
    check(byName.exitCode === 0 && /DENY/.test(byName.stdout ?? '') && !byName.fileCreated,
      'permissionProfile by name tightens a writable default to read-only')
  })

  // Config/read effective fields used by the old proposal (diagnostic only).
  await withServer({ home: hostileHome, cwd: paths.work, tmpdir: paths.tmpdir }, async server => {
    const config = await server.request('config/read', { cwd: paths.work }).catch(error => ({ error: error.message }))
    const ws = config?.config?.sandbox_workspace_write
    results.push({
      arm: 'config-read',
      sandbox_workspace_write: ws === undefined ? undefined : redactJson(ws),
      sandbox_mode: config?.config?.sandbox_mode,
    })
    check(ws?.network_access === true && ws?.exclude_slash_tmp === true
      && ws?.exclude_tmpdir_env_var === true && Array.isArray(ws?.writable_roots),
    'config/read returns the effective workspace-write fields')
  })
} catch (error) {
  failed += 1
  if (!jsonMode) console.log('FAILED TO RUN POLICY MATRIX:', error instanceof Error ? error.stack : String(error))
} finally {
  httpServer.close()
  rmSync(root, { recursive: true, force: true })
  if (oldHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = oldHome
  if (oldTmpdir === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = oldTmpdir
}

if (jsonMode) {
  console.log(JSON.stringify({
    codexVersion: cliVersion, anchorCodexVersion: anchor.codexVersion,
    results, failed,
  }, null, 2))
}
else console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
