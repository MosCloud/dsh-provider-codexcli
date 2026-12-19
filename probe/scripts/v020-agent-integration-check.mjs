#!/usr/bin/env node
// S3 offline integration: real installed DSH runtime + built plugin + fake
// Codex app-server + scripted parent LLM. No real Codex auth/model/network.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse, stringify } from 'yaml'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const profileDir = join(root, 'probe/scripts')
const fakeCodexBin = join(profileDir, 'v020-fake-codex.mjs')
const parentPlugin = pathToFileURL(join(profileDir, 'v020-fake-parent-llm.mjs')).href
const repoPatch = join(root, 'cordis.patch.yml')
const desktopInstall = '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh'
const desktopModules = join(desktopInstall, 'node_modules/@deepseek-ai')
const desktopLauncher = '/usr/local/bin/dsh'
const requiredHostModules = ['dsh-llm', 'dsh-agent-preset', 'dsh-base', 'dsh-headless', 'dsh-sdk-protocol']

function isModulesRoot(dir) {
  return requiredHostModules.every(name => existsSync(join(dir, name, 'package.json')))
}

function findModulesRoot(seed) {
  let candidate = resolve(seed)
  for (let depth = 0; depth < 8; depth += 1) {
    if (isModulesRoot(candidate)) return candidate
    const nested = join(candidate, 'node_modules/@deepseek-ai')
    if (isModulesRoot(nested)) return nested
    const parent = dirname(candidate)
    if (parent === candidate) break
    candidate = parent
  }
  throw new Error(`cannot locate DSH host modules from ${seed}`)
}

function whichDshReal() {
  return realpathSync(execFileSync('which', ['dsh'], { encoding: 'utf8' }).trim())
}

function modulesFromCliPath(bin) {
  try {
    return findModulesRoot(dirname(realpathSync(bin)))
  } catch {
    return undefined
  }
}

function resolveDshRuntime() {
  const explicitInstall = process.env.DSH_INSTALL_DIR?.trim()
  const explicitBin = process.env.DSH_BIN?.trim()
  let modulesRoot
  if (explicitInstall !== undefined && explicitInstall.length > 0) {
    modulesRoot = findModulesRoot(explicitInstall)
  } else if (explicitBin !== undefined && explicitBin.length > 0) {
    modulesRoot = modulesFromCliPath(explicitBin)
      ?? (isModulesRoot(desktopModules) ? desktopModules : undefined)
      ?? findModulesRoot(dirname(whichDshReal()))
  } else if (isModulesRoot(desktopModules)) {
    modulesRoot = desktopModules
  } else {
    modulesRoot = findModulesRoot(dirname(whichDshReal()))
  }
  const bin = explicitBin !== undefined && explicitBin.length > 0
    ? explicitBin
    : modulesRoot === desktopModules && existsSync(desktopLauncher)
      ? desktopLauncher
      : whichDshReal()
  return { bin, modulesRoot }
}

const { bin: dshBin, modulesRoot: installedDshModules } = resolveDshRuntime()
const baselineDshVersion = JSON.parse(readFileSync(join(root, 'verified-compat.json'), 'utf8')).installedDshVersion
const modulesDshVersion = JSON.parse(readFileSync(join(installedDshModules, 'dsh-llm/package.json'), 'utf8')).version
const cliVersionResult = spawnSync(dshBin, ['--version'], { encoding: 'utf8', timeout: 15_000 })
const cliDshVersion = cliVersionResult.status === 0 ? cliVersionResult.stdout.trim() : undefined
if (cliDshVersion !== modulesDshVersion || modulesDshVersion !== baselineDshVersion) {
  console.error(`FAIL  DSH runtime mismatch: cli=${JSON.stringify(cliDshVersion)} modules=${modulesDshVersion} baseline=${JSON.stringify(baselineDshVersion)} (bin=${dshBin}, modules=${installedDshModules})`)
  process.exit(1)
}
console.log(`DSH runtime: ${baselineDshVersion} (bin=${dshBin}, modules=${installedDshModules})`)
const repoPatchDoc = parse(readFileSync(repoPatch, 'utf8'))
const repoRows = Array.isArray(repoPatchDoc) ? repoPatchDoc.flatMap(entry => Array.isArray(entry?.insert) ? entry.insert : []) : []
const bundleRow = id => repoRows.find(row => row?.id === id)
let failed = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed += 1
}

const routeConfig = (codexBin, extra = {}) => ({
  ...structuredClone(bundleRow('llm-codex-cli').config),
  codexBin,
  threadSection: '',
  ...extra,
})

function setupHome() {
  const home = mkdtempSync(join(tmpdir(), 'v020-dsh-'))
  const profile = join(home, 'profiles/headless')
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  symlinkSync(root, join(profile, 'node_modules/dsh-provider-codexcli'), 'dir')
  // The synthetic profile bypasses pnpm installation; expose the installed
  // host package set for bundle-row imports exactly as a real profile does.
  symlinkSync(installedDshModules, join(profile, 'node_modules/@deepseek-ai'), 'dir')
  const codexHome = join(home, 'codex-home')
  const work = join(home, 'work')
  mkdirSync(codexHome, { recursive: true })
  mkdirSync(work, { recursive: true })
  return { home, profile, codexHome, work }
}

function enablePluginBundle(profile) {
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-headless',
    private: true,
    dependencies: {},
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-provider-codexcli'],
      },
    },
  }, null, 2))
}

function runHeadless({ parentTrace, codexTrace, overlay, task, extraEnv = {}, includeRepoPatch = true }) {
  const env = {
    ...process.env,
    DSH_HOME: overlay.home,
    CODEX_HOME: overlay.codexHome,
    DSH_CODEXCLI_BINDINGS: join(overlay.home, 'bindings.json'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    V020_PARENT_TRACE: parentTrace,
    V020_CODEX_TRACE: codexTrace,
    ...extraEnv,
  }
  return spawnSync(dshBin, [
    '--profile', 'headless',
    ...includeRepoPatch ? ['--patch', repoPatch] : [],
    '--patch', overlay.file, '--json', task,
  ], {
    cwd: overlay.work, env, encoding: 'utf8', timeout: 30_000,
  })
}

function lines(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

function sessionSummaries(home) {
  const sessionsRoot = join(home, 'sessions')
  if (!existsSync(sessionsRoot)) return []
  const files = readdirSync(sessionsRoot, { recursive: true }).filter(name => name.endsWith('session.v4.jsonl.zstd'))
  return files.map(relative => {
    const file = join(sessionsRoot, relative)
    const sessionId = relative.split('/').at(-2)
    const decoded = execFileSync('zstd', ['-dc', file], { encoding: 'utf8' })
    const events = decoded.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
    const preset = events.find(event => event.type === 'agent-preset/selected')?.data?.agentPreset
    const turns = events.filter(event => event.type === 'turn/start').map(event => event.data.turn)
    const selections = events.filter(event => event.type === 'model/selection').map(event => event.data)
    const settled = events.filter(event => event.type === 'user/message' && event.data?.source?.kind === 'subagent-settled')
      .map(event => event.data)
    return { id: sessionId, preset, turns, selections, settled }
  })
}

// 1. Positive: parent tool -> real DSH child preset -> built codex-cli-agent route
// -> fake Codex app-server -> final answer -> parent notice -> follow-up same thread.
{
  const home = setupHome()
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const catalogTrace = join(home.home, 'catalog.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  const overlayYaml = stringify([
    { id: 'llm-codex-cli', config: routeConfig(fakeCodexBin) },
    { id: 'agent-default-model', config: { provider: 'v020fake', model: 'parent' } },
    { insert: [{ id: 'v020-fake-parent-llm', name: parentPlugin }] },
  ])
  writeFileSync(overlayFile, overlayYaml)
  const result = runHeadless({
    parentTrace, codexTrace, task: 'v020 parent task',
    overlay: { ...home, home: home.home, codexHome: home.codexHome, work: home.work, file: overlayFile },
    extraEnv: { V020_MODEL_CATALOG_TRACE: catalogTrace },
  })
  const out = result.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  if (result.status !== 0) console.log('dsh stderr:', result.stderr.slice(-2500))
  check(result.status === 0, 'isolated DSH runtime exits successfully', `status=${result.status}`)
  const calls = out.filter(event => event.type === 'tool_call').map(event => event.tool)
  const final = out.findLast(event => event.type === 'final')
  check(calls.includes('subagent_codex_local') && calls.includes('send_message') && final?.text === 'PARENT_DONE',
    'parent delegates, continues child, and receives final answer', JSON.stringify({ calls, text: final?.text }))
  if (!calls.includes('send_message')) {
    console.log('DEBUG stderr:', result.stderr.slice(-3000))
    console.log('DEBUG stdout:', JSON.stringify(out.slice(-12)))
    console.log('DEBUG parent trace:', JSON.stringify(lines(parentTrace)))
  }

  const parent = lines(parentTrace).filter(entry => entry.purpose === undefined)
  const firstParent = parent[0]
  check(firstParent?.provider === 'v020fake' && firstParent.model === 'parent' && firstParent.tools.includes('subagent_codex_local'),
    'parent uses scripted model and sees subagent_codex_local', JSON.stringify({ calls: parent.length, tools: firstParent?.tools?.length }))

  const codex = lines(codexTrace)
  const starts = codex.filter(entry => entry.kind === 'thread-start')
  const turns = codex.filter(entry => entry.kind === 'turn-start')
  check(codex.some(entry => entry.method === 'model/list') && starts.length === 1 && starts[0].dynamicTools === undefined
    && starts[0].ephemeral === false && starts[0].cwd === realpathSync(home.work)
    && starts[0].approvalPolicy === 'never' && ['read-only', 'workspace-write', 'danger-full-access'].includes(starts[0].sandbox),
    'child uses built codex-cli-agent route against fake app-server without DSH dynamic tools', JSON.stringify(starts))
  const catalog = lines(catalogTrace)[0]
  check(catalog?.providers?.includes('codex-cli-work') && catalog?.providers?.includes('codex-cli-agent')
    && catalog?.configurable?.includes('codex-cli-work') && catalog?.configurable?.includes('codex-cli-agent')
    && Array.isArray(catalog?.agentModels) && catalog.agentModels.length === 0
    && Array.isArray(catalog?.workModels) && catalog.workModels.includes('codex-cli-work/gpt-6.3-astra'),
  'real DSH registry hides Agent from public model listing while Work lists models and Agent stays configurable',
  JSON.stringify(catalog))
  check(turns.length === 2 && turns[0].threadId === turns[1].threadId && turns[0].answer === 'CHILD_OK'
    && turns[1].answer === 'CHILD_FOLLOWUP_OK' && turns.every(turn => turn.containsDepthNotice === false),
    'child follow-up reuses the same managed Codex thread', JSON.stringify(turns))
  const sessions = sessionSummaries(home.home)
  const child = sessions.find(entry => entry.preset === 'codex-agent')
  check(child !== undefined && child.turns.length === 2 && child.turns[0] === 1 && child.turns[1] === 2
    && child.selections.some(selection => selection.provider === 'codex-cli-agent' && selection.model === 'gpt-6.3-astra'),
    'DSH child session recorded codex-agent preset and two real turns', JSON.stringify(sessions))
  const parentSession = sessions.find(entry => entry.settled.length === 2)
  const noticeText = entry => entry.content.map(block => block.text).join('\n')
  check(parentSession !== undefined && child !== undefined
    && noticeText(parentSession.settled[0]).includes('CHILD_OK') && noticeText(parentSession.settled[1]).includes('CHILD_FOLLOWUP_OK')
    && parentSession.settled.every(entry => entry.source.senderSessionId === child.id),
    'parent received both settlement notices from the same child session', JSON.stringify(parentSession?.settled?.map(entry => entry.source)))
  const activityFile = join(home.home, 'storages/codex_cli_agent_activity.json')
  const activityRaw = existsSync(activityFile) ? readFileSync(activityFile, 'utf8') : ''
  const activityTurns = activityRaw === '' ? [] : Object.values(JSON.parse(activityRaw).tables.turns)
    .filter(record => record.sessionId === child?.id)
  check(activityTurns.length === 2 && activityTurns.every(record => record.state === 'completed'
    && record.steps.length === 2 && record.steps[0].kind === 'command' && record.steps[1].kind === 'fileChange'
    && record.steps[0].label === 'echo' && record.steps[1].label === '1 file changed')
    && activityTurns.every(record => record.turn === 1 || record.turn === 2)
    && !activityRaw.includes('secret') && !activityRaw.includes('TOKEN') && !activityRaw.includes('SECRET_DIFF'),
  'DSH turn 1/2 activity persisted under storageDomain with bounded safe summaries', JSON.stringify(activityTurns))
  check(!codex.some(entry => entry.method === 'thread/delete' || entry.method === 'thread/archive'),
    'route creates no delete/archive requests')
  if (process.env.KEEP_HOME !== '1') rmSync(home.home, { recursive: true, force: true })
  else console.log('kept home', home.home)
}

// 1b. Real DSH upgrade path: a profile saved with only the old chat route and
// no routeDefaultsVersion must load the new agent route immediately and persist
// the versioned migration while preserving the user's chat customization.
{
  const home = setupHome()
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  enablePluginBundle(home.profile)
  writeFileSync(overlayFile, stringify([
    { id: 'agent-default-model', config: { provider: 'v020fake', model: 'parent' } },
    { insert: [{ id: 'v020-fake-parent-llm', name: parentPlugin }] },
  ]))
  const legacyFile = join(home.profile, 'cordis.patch.yml')
  writeFileSync(legacyFile, stringify([{
    id: 'llm-codex-cli',
    config: {
      routes: {
        'codex-cli-chat': {
          displayName: 'My Codex CLI Chat',
          tools: false,
          serviceTier: 'default',
        },
      },
      codexBin: fakeCodexBin,
      cwd: null,
      modelCacheTtlMinutes: 60,
      idleRecycleMinutes: 60,
      maxThreads: 32,
      threadSection: '',
    },
  }]))
  const result = runHeadless({
    parentTrace, codexTrace, task: 'v020 legacy profile migration task',
    overlay: { ...home, file: overlayFile }, includeRepoPatch: false,
  })
  if (result.status !== 0) console.log('legacy migration stderr:', result.stderr.slice(-2500))
  const out = result.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const final = out.findLast(event => event.type === 'final')
  const calls = out.filter(event => event.type === 'tool_call').map(event => event.tool)
  const persisted = existsSync(legacyFile) ? parse(readFileSync(legacyFile, 'utf8')) : undefined
  const row = Array.isArray(persisted) ? persisted.find(entry => entry?.id === 'llm-codex-cli') : undefined
  const config = row?.config
  check(result.status === 0 && calls.includes('subagent_codex_local') && calls.includes('send_message') && final?.text === 'PARENT_DONE',
    'legacy chat-only profile runs delegated agent immediately without manual edit or restart', JSON.stringify({ status: result.status, calls, final: final?.text }))
  check(config?.routes?.['codex-cli-work']?.displayName === 'My Codex CLI Chat'
    && config?.routes?.['codex-cli-agent']?.displayName === 'OpenAI (Codex CLI) · Agent'
    && config?.routes?.['codex-cli-agent']?.mode === 'agent'
    && config?.routes?.['codex-cli-agent']?.tools === false
    && !Object.hasOwn(config?.routes ?? {}, 'codex-cli-chat')
    && config?.routeDefaultsVersion === 3,
  'real settings migration renames legacy Chat to Work, adds Agent and marker 3 while preserving customization', JSON.stringify({ routes: config?.routes, version: config?.routeDefaultsVersion }))
  const second = runHeadless({
    parentTrace, codexTrace, task: 'v020 already migrated profile task',
    overlay: { ...home, file: overlayFile }, includeRepoPatch: false,
  })
  const secondPersisted = existsSync(legacyFile) ? parse(readFileSync(legacyFile, 'utf8')) : undefined
  const secondRow = Array.isArray(secondPersisted) ? secondPersisted.find(entry => entry?.id === 'llm-codex-cli') : undefined
  check(second.status === 0 && secondRow?.config?.routeDefaultsVersion === 3
    && Object.keys(secondRow?.config?.routes ?? {}).length === 2,
  'second restart sees the persisted marker and stays idempotent', JSON.stringify({ status: second.status, version: secondRow?.config?.routeDefaultsVersion, routes: Object.keys(secondRow?.config?.routes ?? {}) }))
  if (process.env.KEEP_HOME !== '1') rmSync(home.home, { recursive: true, force: true })
  else console.log('kept migration home', home.home)
}

// 1b-v2. Explicit v2 profile with both routes and a custom Chat label: v3 is a
// rename, not a fresh default addition, and delegation keeps working.
{
  const home = setupHome()
  enablePluginBundle(home.profile)
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  writeFileSync(overlayFile, stringify([
    { id: 'agent-default-model', config: { provider: 'v020fake', model: 'parent' } },
    { insert: [{ id: 'v020-fake-parent-llm', name: parentPlugin }] },
  ]))
  const profileFile = join(home.profile, 'cordis.patch.yml')
  writeFileSync(profileFile, stringify([{
    id: 'llm-codex-cli',
    config: {
      routes: {
        'codex-cli-chat': { displayName: 'My v2 Work Label', tools: false, serviceTier: 'default' },
        'codex-cli-agent': {
          displayName: 'OpenAI (Codex CLI) · Agent',
          mode: 'agent',
          tools: false,
          serviceTier: 'default',
        },
      },
      routeDefaultsVersion: 2,
      codexBin: fakeCodexBin,
      threadSection: '',
      modelCacheTtlMinutes: 60,
      idleRecycleMinutes: 60,
      maxThreads: 32,
    },
  }]))
  const result = runHeadless({
    parentTrace, codexTrace, task: 'v020 explicit v2 profile migration task',
    overlay: { ...home, file: overlayFile }, includeRepoPatch: false,
  })
  const out = result.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const final = out.findLast(event => event.type === 'final')
  const calls = out.filter(event => event.type === 'tool_call').map(event => event.tool)
  const persisted = existsSync(profileFile) ? parse(readFileSync(profileFile, 'utf8')) : undefined
  const row = Array.isArray(persisted) ? persisted.find(entry => entry?.id === 'llm-codex-cli') : undefined
  const config = row?.config
  check(result.status === 0 && calls.includes('subagent_codex_local') && calls.includes('send_message') && final?.text === 'PARENT_DONE'
    && config?.routeDefaultsVersion === 3
    && config?.routes?.['codex-cli-work']?.displayName === 'My v2 Work Label'
    && config?.routes?.['codex-cli-agent']?.mode === 'agent'
    && !Object.hasOwn(config?.routes ?? {}, 'codex-cli-chat'),
  'explicit v2 profile renames Chat to Work, preserves custom label and delegates immediately',
  JSON.stringify({ status: result.status, calls, final: final?.text, routes: config?.routes, version: config?.routeDefaultsVersion }))
  if (process.env.KEEP_HOME !== '1') rmSync(home.home, { recursive: true, force: true })
  else console.log('kept v2 migration home', home.home)
}

// 1c. Profiles whose raw config omits `routes` replace the bundle config block
// with schema defaults; they must initialize the complete built-in table, not
// only the newly introduced agent route.
{
  const home = setupHome()
  enablePluginBundle(home.profile)
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  writeFileSync(overlayFile, stringify([
    { id: 'agent-default-model', config: { provider: 'v020fake', model: 'parent' } },
    { insert: [{ id: 'v020-fake-parent-llm', name: parentPlugin }] },
  ]))
  const profileFile = join(home.profile, 'cordis.patch.yml')
  writeFileSync(profileFile, stringify([{
    id: 'llm-codex-cli',
    config: { codexBin: fakeCodexBin, threadSection: '' },
  }]))
  const result = runHeadless({
    parentTrace, codexTrace, task: 'v020 omitted routes profile task',
    overlay: { ...home, file: overlayFile }, includeRepoPatch: false,
  })
  const out = result.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const final = out.findLast(event => event.type === 'final')
  const calls = out.filter(event => event.type === 'tool_call').map(event => event.tool)
  const persisted = existsSync(profileFile) ? parse(readFileSync(profileFile, 'utf8')) : undefined
  const row = Array.isArray(persisted) ? persisted.find(entry => entry?.id === 'llm-codex-cli') : undefined
  check(result.status === 0 && calls.includes('subagent_codex_local') && final?.text === 'PARENT_DONE'
    && row?.config?.routes?.['codex-cli-work']?.displayName === 'OpenAI (Codex CLI) · Work'
    && row?.config?.routes?.['codex-cli-agent']?.mode === 'agent'
    && row?.config?.routeDefaultsVersion === 3,
  'profile omitting routes initializes and persists complete Work+Agent defaults', JSON.stringify({ status: result.status, calls, final: final?.text, routes: row?.config?.routes, version: row?.config?.routeDefaultsVersion }))
  if (process.env.KEEP_HOME !== '1') rmSync(home.home, { recursive: true, force: true })
  else console.log('kept omitted-routes home', home.home)
}

// 1d. Omitting routes while disabling the agent default must leave a usable
// chat route (not an empty registry) and persist that explicit opt-out.
{
  const home = setupHome()
  enablePluginBundle(home.profile)
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  writeFileSync(overlayFile, stringify([
    { id: 'agent-default-model', config: { provider: 'codex-cli-work', model: 'gpt-6.3-astra' } },
  ]))
  const profileFile = join(home.profile, 'cordis.patch.yml')
  writeFileSync(profileFile, stringify([{
    id: 'llm-codex-cli',
    config: {
      codexBin: fakeCodexBin,
      threadSection: '',
      disabledDefaultRoutes: ['codex-cli-agent'],
    },
  }]))
  const result = runHeadless({
    parentTrace, codexTrace, task: 'v020 omitted routes chat-only opt-out task',
    overlay: { ...home, file: overlayFile }, includeRepoPatch: false,
  })
  const out = result.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const final = out.findLast(event => event.type === 'final')
  const chatTrace = lines(codexTrace)
  const chatTurns = chatTrace.filter(entry => entry.kind === 'turn-start')
  const primaryChatThread = chatTrace.some(entry => entry.kind === 'thread-start' && entry.ephemeral === false)
  const persisted = existsSync(profileFile) ? parse(readFileSync(profileFile, 'utf8')) : undefined
  const row = Array.isArray(persisted) ? persisted.find(entry => entry?.id === 'llm-codex-cli') : undefined
  check(result.status === 0 && final?.text === 'CHILD_OK'
    && primaryChatThread && chatTurns.length >= 1 && chatTurns.every(turn => turn.answer === 'CHILD_OK')
    && Object.keys(row?.config?.routes ?? {}).join(',') === 'codex-cli-work'
    && row?.config?.routes?.['codex-cli-work']?.displayName === 'OpenAI (Codex CLI) · Work'
    && row?.config?.routeDefaultsVersion === 3
    && row?.config?.disabledDefaultRoutes?.includes('codex-cli-agent'),
  'omitted routes + disabled agent initializes Work only and reaches real Work adapter + fake Codex', JSON.stringify({ status: result.status, final: final?.text, chatTurns, routes: row?.config?.routes, disabled: row?.config?.disabledDefaultRoutes, version: row?.config?.routeDefaultsVersion }))
  if (process.env.KEEP_HOME !== '1') rmSync(home.home, { recursive: true, force: true })
  else console.log('kept disabled-agent home', home.home)
}

// 2. Missing model: strict agent resolution rejects before a child can start a turn.
{
  const home = setupHome()
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  const invalidTool = structuredClone(bundleRow('tool-subagent-codex-local').config)
  invalidTool.agentOptions.model = 'not-in-catalog'
  const overlayYaml = stringify([
    { id: 'llm-codex-cli', config: routeConfig(fakeCodexBin) },
    { id: 'agent-default-model', config: { provider: 'v020fake', model: 'parent' } },
    { id: 'tool-subagent-codex-local', config: invalidTool },
    { insert: [{ id: 'v020-fake-parent-llm', name: parentPlugin }] },
  ])
  writeFileSync(overlayFile, overlayYaml)
  const result = runHeadless({
    parentTrace, codexTrace, task: 'v020 invalid model task',
    overlay: { ...home, home: home.home, codexHome: home.codexHome, work: home.work, file: overlayFile },
  })
  const out = result.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const toolError = out.find(event => event.type === 'tool_result' && event.status === 'error')
  const codex = lines(codexTrace)
  const sessions = sessionSummaries(home.home)
  check(result.status === 0 && toolError?.error?.code === 'MODEL_UNSUPPORTED'
    && !codex.some(entry => entry.kind === 'thread-start' || entry.kind === 'turn-start'),
  'missing agent model is rejected before thread/start or turn/start', JSON.stringify({ status: result.status, error: toolError?.error, codex }))
  check(!sessions.some(entry => entry.preset === 'codex-agent'),
    'missing agent model creates no child session', JSON.stringify(sessions))
  rmSync(home.home, { recursive: true, force: true })
}

// 3. A model switched off by settings is also rejected before thread/start.
{
  const home = setupHome()
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  const overlayYaml = stringify([
    { id: 'llm-codex-cli', config: routeConfig(fakeCodexBin, { models: ['some-other-model'] }) },
    { id: 'agent-default-model', config: { provider: 'v020fake', model: 'parent' } },
    { insert: [{ id: 'v020-fake-parent-llm', name: parentPlugin }] },
  ])
  writeFileSync(overlayFile, overlayYaml)
  const result = runHeadless({
    parentTrace, codexTrace, task: 'v020 disabled model task',
    overlay: { ...home, home: home.home, codexHome: home.codexHome, work: home.work, file: overlayFile },
  })
  const out = result.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const toolError = out.find(event => event.type === 'tool_result' && event.status === 'error')
  const codex = lines(codexTrace)
  const sessions = sessionSummaries(home.home)
  check(result.status === 0 && toolError?.error?.code === 'MODEL_UNSUPPORTED'
    && !codex.some(entry => entry.kind === 'thread-start' || entry.kind === 'turn-start')
    && !sessions.some(entry => entry.preset === 'codex-agent'),
  'disabled agent model is rejected before child/thread/turn creation', JSON.stringify({ status: result.status, error: toolError?.error, codex, sessions }))
  rmSync(home.home, { recursive: true, force: true })
}

// 4. Disconnect after a completed native-tool command: agent route maxRetries=0
// must prevent DSH from replaying turn/start.
{
  const home = setupHome()
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  const overlayYaml = stringify([
    { id: 'llm-codex-cli', config: routeConfig(fakeCodexBin) },
    { id: 'agent-default-model', config: { provider: 'v020fake', model: 'parent' } },
    { insert: [{ id: 'v020-fake-parent-llm', name: parentPlugin }] },
  ])
  writeFileSync(overlayFile, overlayYaml)
  const result = runHeadless({
    parentTrace, codexTrace, task: 'v020 disconnect task',
    overlay: { ...home, home: home.home, codexHome: home.codexHome, work: home.work, file: overlayFile },
    extraEnv: { V020_FAKE_CODEX_MODE: 'disconnect', V020_PARENT_MODE: 'disconnect' },
  })
  const codex = lines(codexTrace)
  const starts = codex.filter(entry => entry.kind === 'turn-start')
  const parent = lines(parentTrace).filter(entry => entry.purpose === undefined)
  check(starts.length === 1 && parent.length <= 3,
    'disconnect after completed command does not replay turn/start', JSON.stringify({ status: result.status, codex, parentCalls: parent.length }))
  rmSync(home.home, { recursive: true, force: true })
}

// 5. Parent interrupt_agent stops a running child through DSH's existing control path.
{
  const home = setupHome()
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  const overlayYaml = stringify([
    { id: 'llm-codex-cli', config: routeConfig(fakeCodexBin) },
    { id: 'agent-default-model', config: { provider: 'v020fake', model: 'parent' } },
    { id: 'tool-subagent-control', config: { interrupt: true } },
    { insert: [{ id: 'v020-fake-parent-llm', name: parentPlugin }] },
  ])
  writeFileSync(overlayFile, overlayYaml)
  const result = runHeadless({
    parentTrace, codexTrace, task: 'v020 interrupt task',
    overlay: { ...home, home: home.home, codexHome: home.codexHome, work: home.work, file: overlayFile },
    extraEnv: { V020_FAKE_CODEX_MODE: 'hang', V020_PARENT_MODE: 'interrupt' },
  })
  const out = result.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const calls = out.filter(event => event.type === 'tool_call').map(event => event.tool)
  const codex = lines(codexTrace)
  const interrupted = codex.filter(entry => entry.kind === 'turn-interrupted')
  const sessions = sessionSummaries(home.home)
  const child = sessions.find(entry => entry.preset === 'codex-agent')
  check(result.status === 0 && calls.includes('interrupt_agent') && interrupted.length === 1 && child?.turns?.length === 1,
    'parent interrupt_agent asks the running child turn to stop', JSON.stringify({ status: result.status, calls, interrupted, codex: codex.filter(entry => entry.kind?.startsWith('turn')), sessions }))
  rmSync(home.home, { recursive: true, force: true })
}

// 6. Missing-registry negative: bundled rows wait for the preset service while the
// renamed codex-cli-work route still completes a headless task.
{
  const home = setupHome()
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  const overlayYaml = stringify([
    { id: 'agent-preset-registry', disabled: true },
    { id: 'llm-codex-cli', config: routeConfig(fakeCodexBin) },
    { id: 'agent-default-model', config: { provider: 'codex-cli-work', model: 'gpt-6.3-astra' } },
  ])
  writeFileSync(overlayFile, overlayYaml)
  const result = runHeadless({
    parentTrace, codexTrace, task: 'codex-chat-negative',
    overlay: { ...home, home: home.home, codexHome: home.codexHome, work: home.work, file: overlayFile },
  })
  const out = result.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const final = out.findLast(event => event.type === 'final')
  if (result.status !== 0) console.log('negative stderr:', result.stderr.slice(-2000))
  check(result.status === 0 && final?.text === 'CHAT_OK', 'without preset registry, Work route still loads and completes', JSON.stringify({ status: result.status, text: final?.text }))
  const codex = lines(codexTrace)
  check(codex.some(entry => entry.kind === 'thread-start') && codex.some(entry => entry.kind === 'turn-start' && entry.answer === 'CHAT_OK'),
    'Work path alone reached fake Codex app-server in no-registry profile')
  rmSync(home.home, { recursive: true, force: true })
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
