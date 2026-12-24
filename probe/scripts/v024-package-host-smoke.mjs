#!/usr/bin/env node
// Explicit opt-in host smoke for a real packed tarball installed through dsh plugin.
// No manual @deepseek-ai link, no real model/account, isolated HOME/DSH_HOME/npm.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse, stringify } from 'yaml'
import { requireTool as toolOutput } from './lib/tool-diagnostics.mjs'


const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const tgz = process.env.V024_TGZ
if (!tgz || !existsSync(tgz)) { console.error('V024_TGZ must name an existing package tarball'); process.exit(2) }
const dshBin = process.env.DSH_BIN ?? '/usr/local/bin/dsh'
const fakeCodexBin = join(root, 'probe/scripts/v020-fake-codex.mjs')
const parentPlugin = pathToFileURL(join(root, 'probe/scripts/v020-fake-parent-llm.mjs')).href
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const collect = (dir, prefix = '') => {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...collect(join(dir, entry.name), rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out.sort()
}
const tmp = mkdtempSync(join(tmpdir(), 'v024-host-smoke-'))
const home = join(tmp, 'home'); const dshHome = join(tmp, 'dsh'); const codexHome = join(tmp, 'codex-home'); const work = join(tmp, 'work')
mkdirSync(home, { recursive: true }); mkdirSync(dshHome, { recursive: true }); mkdirSync(codexHome, { recursive: true }); mkdirSync(work, { recursive: true })
const emptyNpmrc = join(tmp, 'empty-npmrc'); const emptyGlobal = join(tmp, 'empty-global-npmrc')
writeFileSync(emptyNpmrc, ''); writeFileSync(emptyGlobal, '')
const baseEnv = {
  ...process.env, HOME: home, DSH_HOME: dshHome, XDG_CONFIG_HOME: join(home, '.config'), CODEX_HOME: codexHome,
  npm_config_cache: join(tmp, 'npm-cache'), npm_config_userconfig: emptyNpmrc, npm_config_globalconfig: emptyGlobal,
  npm_config_offline: 'true', PNPM_HOME: join(tmp, 'pnpm'), DSH_TELEMETRY_MODE: 'DISABLED',
}
const lines = file => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(Boolean) : []
try {
  const installed = spawnSync(dshBin, ['plugin', '--profile', 'headless', 'add', tgz, '--offline'], { cwd: tmp, env: baseEnv, encoding: 'utf8', timeout: 120_000 })
  const profile = join(dshHome, 'profiles/headless')
  const installedPkg = join(profile, 'node_modules/dsh-provider-codexcli')
  check(installed.status === 0 && existsSync(join(installedPkg, 'package.json')), 'dsh plugin installs the real tarball into an isolated offline profile', installed.stderr.slice(-240))
  check(!existsSync(join(profile, 'node_modules/@deepseek-ai')), 'installed profile has no manual host @deepseek-ai link')
  // Installed package must contain exactly the tarball files, byte-for-byte (all JS/icon/docs/locale).
  const extract = join(tmp, 'extract'); mkdirSync(extract, { recursive: true })
  execFileSync('tar', ['-xzf', tgz, '-C', extract])
  const packedPkg = join(extract, 'package')
  const tarFiles = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' }).trim().split('\n').filter(e => e.startsWith('package/') && !e.endsWith('/')).map(e => e.slice('package/'.length)).sort()
  const installedFiles = collect(installedPkg)
  check(JSON.stringify(installedFiles) === JSON.stringify(tarFiles), 'installed package file set equals tarball file set', JSON.stringify({ installed: installedFiles.length, tar: tarFiles.length, extra: installedFiles.filter(f => !tarFiles.includes(f)), missing: tarFiles.filter(f => !installedFiles.includes(f)) }))
  for (const rel of tarFiles) {
    const a = readFileSync(join(installedPkg, rel)); const b = readFileSync(join(packedPkg, rel))
    check(a.equals(b), `installed ${rel} equals packed tarball bytes`)
  }
  check(lstatSync(installedPkg).isDirectory() && JSON.parse(readFileSync(join(installedPkg, 'package.json'), 'utf8')).version === version,
    'installed package is a real directory with expected version', JSON.stringify({ version, link: lstatSync(installedPkg).isSymbolicLink() }))

  const patchDoc = parse(readFileSync(join(installedPkg, 'cordis.patch.yml'), 'utf8'))
  const rows = Array.isArray(patchDoc) ? patchDoc.flatMap(entry => Array.isArray(entry?.insert) ? entry.insert : []) : []
  const byId = id => rows.find(row => row?.id === id)
  const llmRow = byId('llm-codex-cli')
  const preset = byId('preset-codex-agent')
  const tool = byId('tool-subagent-codex-local')
  check(llmRow?.config?.routeDefaultsVersion === 4 && Object.keys(llmRow.config.routes).join() === 'codex-cli'
    && llmRow.config.routes['codex-cli'].mode === 'chat' && llmRow.config.routes['codex-cli'].tools === false
    && preset?.config?.id === 'codex-agent' && tool?.name === 'dsh-provider-codexcli/delegation'
    && tool.inject?.includes('agentPresets') && tool.inject.includes('codexCliBuiltin') && Object.keys(tool.config).length === 0,
  'installed patch binds the dedicated plugin and preset to one built-in v4 route', JSON.stringify({ tool, preset: preset?.config?.id }))
  const zh = JSON.parse(readFileSync(join(installedPkg, 'locale/zh.json'), 'utf8'))
  const en = JSON.parse(readFileSync(join(installedPkg, 'locale/en.json'), 'utf8'))
  check(zh?.meta?.title === '通过 codex CLI 使用 OpenAI 模型' && en?.meta?.title === 'OpenAI models via codex CLI'
    && zh?.meta?.detail === 'docs/DETAIL.md' && en?.meta?.detail === 'docs/DETAIL_EN.md'
    && readFileSync(join(installedPkg, zh.meta.detail), 'utf8').includes('## 开始使用')
    && readFileSync(join(installedPkg, en.meta.detail), 'utf8').includes('## Getting started'),
  'installed locale metadata selects the Chinese and English plugin guides')

  const run = (overlay, task, envExtra, homeOverride = dshHome) => {
    const file = join(tmp, `overlay-${task.replace(/[^a-z0-9]+/gi, '-')}.yml`)
    writeFileSync(file, stringify(overlay))
    return spawnSync(dshBin, ['--profile', 'headless', '--patch', file, '--json', task], {
      cwd: work, env: { ...baseEnv, DSH_HOME: homeOverride, CODEX_HOME: codexHome, DSH_CODEXCLI_BINDINGS: join(tmp, 'bindings.json'), ...envExtra }, encoding: 'utf8', timeout: 30_000,
    })
  }
  // Main session against the installed tarball.
  const workTrace = join(tmp, 'work-codex.jsonl')
  const installedConfig = { ...structuredClone(llmRow.config), codexBin: fakeCodexBin, threadSection: '' }
  const workRun = run([
    { id: 'llm-codex-cli', config: installedConfig },
    { id: 'agent-default-model', config: { provider: 'codex-cli', model: 'gpt-6.3-astra' } },
  ], 'codex-chat-negative', { V020_CODEX_TRACE: workTrace })
  const workEvents = workRun.stdout.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const workFinal = workEvents.findLast(e => e?.type === 'final')
  const workTurns = lines(workTrace).filter(e => e.kind === 'turn-start')
  check(workRun.status === 0 && workFinal?.text === 'CHAT_OK' && workTurns.some(e => !e.helper && e.answer === 'CHAT_OK') && workTurns.some(e => e.helper),
    'installed package boots the main session, reads helper title and streams CHAT_OK from fake CLI', JSON.stringify({ status: workRun.status, final: workFinal?.text, turns: workTurns.length, stderr: workRun.stderr.slice(-160) }))

  // Fixed tool -> codex-agent preset -> unified provider, actual runtime.
  const parentTrace = join(tmp, 'parent.jsonl'); const agentTrace = join(tmp, 'agent-codex.jsonl'); const catalogTrace = join(tmp, 'catalog.jsonl')
  const agentRun = run([
    { id: 'llm-codex-cli', config: installedConfig },
    { id: 'agent-default-model', config: { provider: 'v020fake', model: 'parent' } },
    { insert: [{ id: 'v020-fake-parent-llm', name: parentPlugin }] },
  ], 'v020 parent task', {
    V020_PARENT_TRACE: parentTrace, V020_CODEX_TRACE: agentTrace, V020_MODEL_CATALOG_TRACE: catalogTrace,
  })
  const agentEvents = agentRun.stdout.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const calls = agentEvents.filter(e => e.type === 'tool_call').map(e => e.tool)
  const agentFinal = agentEvents.findLast(e => e?.type === 'final')
  const parentFirst = lines(parentTrace).find(e => e.purpose === undefined)
  const agentCodex = lines(agentTrace)
  const starts = agentCodex.filter(e => e.kind === 'thread-start')
  const turns = agentCodex.filter(e => e.kind === 'turn-start')
  const catalog = lines(catalogTrace)[0]
  check(agentRun.status === 0 && agentFinal?.text === 'PARENT_DONE' && calls.includes('subagent_codex_local') && calls.includes('send_message')
    && parentFirst?.provider === 'v020fake' && parentFirst?.tools?.includes('subagent_codex_local'),
  'installed fixed tool delegates through codex-agent preset and continues with send_message', JSON.stringify({ status: agentRun.status, calls, final: agentFinal?.text, stderr: agentRun.stderr.slice(-200) }))
  check(starts.length === 1 && starts[0].ephemeral === false && starts[0].model === 'gpt-6.3-astra' && starts[0].dynamicTools === undefined
    && turns.length === 2 && turns[0].threadId === turns[1].threadId && turns[0].answer === 'CHILD_OK' && turns[1].answer === 'CHILD_FOLLOWUP_OK',
  'installed unified provider drives child fake CLI turns on one thread', JSON.stringify({ starts: starts.length, turns: turns.map(t => [t.threadId, t.answer]) }))
  check(catalog?.providers?.includes('codex-cli') && catalog.configurable.includes('codex-cli')
    && !catalog.providers.some(id => ['codex-cli-work', 'codex-cli-agent'].includes(id))
    && catalog.models.includes('codex-cli/gpt-6.3-astra'),
  'installed main and child sessions share one configurable public provider', JSON.stringify(catalog))
  // Session evidence for preset/provider and settled notices.
  const sessionsRoot = join(dshHome, 'sessions')
  const summaries = existsSync(sessionsRoot) ? readdirSync(sessionsRoot, { recursive: true }).filter(name => name.endsWith('session.v4.jsonl.zstd')).map(relative => {
    const id = basename(dirname(relative))
    const decoded = toolOutput('zstd', ['-dc', join(sessionsRoot, relative)], { encoding: 'utf8' })
    const events = decoded.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
    return {
      id,
      preset: events.find(e => e.type === 'agent-preset/selected')?.data?.agentPreset,
      turns: events.filter(e => e.type === 'turn/start').map(e => e.data.turn),
      selections: events.filter(e => e.type === 'model/selection').map(e => e.data),
      settled: events.filter(e => e.type === 'user/message' && e.data?.source?.kind === 'subagent-settled').map(e => e.data),
    }
  }) : []
  const child = summaries.find(s => s.preset === 'codex-agent')
  check(child !== undefined && child.turns.join(',') === '1,2' && child.selections.some(s => s.provider === 'codex-cli' && s.model === 'gpt-6.3-astra'),
    'child session records codex-agent preset and codex-cli provider', JSON.stringify(summaries.map(s => ({ preset: s.preset, turns: s.turns, selections: s.selections }))))
  const noticeText = entry => entry.content.map(block => block.text).join('\n')
  const parentSession = summaries.find(s => s.settled.length === 2)
  check(parentSession !== undefined && child !== undefined
    && noticeText(parentSession.settled[0]).includes('CHILD_OK') && noticeText(parentSession.settled[1]).includes('CHILD_FOLLOWUP_OK')
    && parentSession.settled.every(s => s.source?.senderSessionId === child.id),
    'parent session records both child settlement notices from the same child session')

  // Independent directory-link arm (no manual @deepseek-ai link) on its own isolated DSH_HOME.
  const linkedDshHome = join(tmp, 'dsh-linked'); const linkedProfile = join(linkedDshHome, 'profiles/headless')
  mkdirSync(join(linkedProfile, 'node_modules'), { recursive: true })
  writeFileSync(join(linkedProfile, 'package.json'), JSON.stringify({ name: 'dsh-profile-headless', private: true, dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-provider-codexcli'] } } }, null, 2))
  symlinkSync(root, join(linkedProfile, 'node_modules/dsh-provider-codexcli'), 'dir')
  const linkedTrace = join(tmp, 'linked-codex.jsonl')
  const linkedRun = run([
    { id: 'llm-codex-cli', config: installedConfig },
    { id: 'agent-default-model', config: { provider: 'codex-cli', model: 'gpt-6.3-astra' } },
  ], 'codex-chat-negative', { V020_CODEX_TRACE: linkedTrace }, linkedDshHome)
  const linkedEvents = linkedRun.stdout.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const linkedFinal = linkedEvents.findLast(e => e?.type === 'final')
  const linkedTurns = lines(linkedTrace).filter(e => e.kind === 'turn-start')
  check(linkedRun.status === 0 && linkedFinal?.text === 'CHAT_OK' && linkedTurns.some(e => !e.helper && e.answer === 'CHAT_OK') && !existsSync(join(linkedProfile, 'node_modules/@deepseek-ai')),
    'directory-link checkout arm boots the main session with fake CLI CHAT_OK and no manual host link', JSON.stringify({ status: linkedRun.status, final: linkedFinal?.text, turns: linkedTurns.length, stderr: linkedRun.stderr.slice(-160) }))

  const hostRealpath = realpathSync(dshBin)
  const hostVersion = spawnSync(dshBin, ['--version'], { env: baseEnv, encoding: 'utf8', timeout: 15_000 }).stdout.trim()
  const expectedHost = JSON.parse(readFileSync(join(root, 'verified-compat.json'), 'utf8')).installedDshVersion
  check(hostVersion === expectedHost, 'host binary version matches verified compatibility baseline', JSON.stringify({ hostVersion, expectedHost }))
  console.log(JSON.stringify({
    host: {
      bin: dshBin, realpath: hostRealpath, version: hostVersion, source: process.env.DSH_BIN ? 'explicit DSH_BIN' : 'default desktop launcher',
      installedProfile: realpathSync(profile), installedPackage: realpathSync(installedPkg), linkedProfile: realpathSync(linkedProfile),
      linkedRoot: realpathSync(root), tgz: realpathSync(tgz), tgzBytes: readFileSync(tgz).length,
    },
  }))
} finally { rmSync(tmp, { recursive: true, force: true }) }
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
