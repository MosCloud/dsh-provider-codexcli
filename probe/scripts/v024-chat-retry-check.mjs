#!/usr/bin/env node
// Step 3 (01) offline fault matrix for chat/Work automatic retry.
// Real installed DSH headless runtime + built plugin + fake Codex fixture.
// No real Codex auth/model/network/user profile is used.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse, stringify } from 'yaml'
import { assistantDigest } from '../../lib/bindings.js'
import { requireTool as toolOutput } from './lib/tool-diagnostics.mjs'


const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const profileDir = join(root, 'probe/scripts')
const fakeCodexBin = join(profileDir, 'v020-fake-codex.mjs')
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
  return realpathSync(toolOutput('which', ['dsh'], { encoding: 'utf8' }).trim())
}
function modulesFromCliPath(bin) {
  try { return findModulesRoot(dirname(realpathSync(bin))) } catch { return undefined }
}
function resolveDshRuntime() {
  const explicitInstall = process.env.DSH_INSTALL_DIR?.trim()
  const explicitBin = process.env.DSH_BIN?.trim()
  let modulesRoot
  if (explicitInstall !== undefined && explicitInstall.length > 0) modulesRoot = findModulesRoot(explicitInstall)
  else if (explicitBin !== undefined && explicitBin.length > 0) {
    modulesRoot = modulesFromCliPath(explicitBin)
      ?? (isModulesRoot(desktopModules) ? desktopModules : undefined)
      ?? findModulesRoot(dirname(whichDshReal()))
  } else if (isModulesRoot(desktopModules)) modulesRoot = desktopModules
  else modulesRoot = findModulesRoot(dirname(whichDshReal()))
  const bin = explicitBin !== undefined && explicitBin.length > 0
    ? explicitBin
    : modulesRoot === desktopModules && existsSync(desktopLauncher) ? desktopLauncher : whichDshReal()
  return { bin, modulesRoot }
}

const { bin: dshBin, modulesRoot: installedDshModules } = resolveDshRuntime()
const baselineDshVersion = JSON.parse(readFileSync(join(root, 'verified-compat.json'), 'utf8')).installedDshVersion
const modulesDshVersion = JSON.parse(readFileSync(join(installedDshModules, 'dsh-llm/package.json'), 'utf8')).version
const cliVersionResult = spawnSync(dshBin, ['--version'], { encoding: 'utf8', timeout: 15_000 })
const cliDshVersion = cliVersionResult.status === 0 ? cliVersionResult.stdout.trim() : undefined
if (cliDshVersion !== modulesDshVersion || modulesDshVersion !== baselineDshVersion) {
  console.error(`FAIL  DSH runtime mismatch: cli=${JSON.stringify(cliDshVersion)} modules=${modulesDshVersion} baseline=${JSON.stringify(baselineDshVersion)}`)
  process.exit(1)
}
console.log(`DSH runtime: ${baselineDshVersion} (bin=${dshBin})`)
const repoPatchDoc = parse(readFileSync(repoPatch, 'utf8'))
const repoRows = Array.isArray(repoPatchDoc) ? repoPatchDoc.flatMap(entry => Array.isArray(entry?.insert) ? entry.insert : []) : []
const bundleRow = id => repoRows.find(row => row?.id === id)
let failed = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed += 1
}
const routeConfig = (codexBin, extra = {}) => ({
  ...structuredClone(bundleRow('llm-codex-cli').config), codexBin, threadSection: '', ...extra,
})
function setupHome() {
  const home = mkdtempSync(join(tmpdir(), 'v024-chat-retry-'))
  const profile = join(home, 'profiles/headless')
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  symlinkSync(root, join(profile, 'node_modules/dsh-provider-codexcli'), 'dir')
  symlinkSync(installedDshModules, join(profile, 'node_modules/@deepseek-ai'), 'dir')
  const codexHome = join(home, 'codex-home'); const work = join(home, 'work')
  mkdirSync(codexHome, { recursive: true }); mkdirSync(work, { recursive: true })
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-headless', private: true, dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-provider-codexcli'] } },
  }, null, 2))
  return { home, profile, codexHome, work }
}
function runHeadless({ overlay, task, mode, extraEnv = {} }) {
  return spawnSync(dshBin, ['--profile', 'headless', '--patch', repoPatch, '--patch', overlay.file, '--json', task], {
    cwd: overlay.work,
    env: {
      ...process.env, DSH_HOME: overlay.home, CODEX_HOME: overlay.codexHome,
      DSH_CODEXCLI_BINDINGS: join(overlay.home, 'bindings.json'), DSH_TELEMETRY_MODE: 'DISABLED',
      V020_CODEX_TRACE: overlay.codexTrace, V020_FAKE_CODEX_MODE: mode, ...extraEnv,
    },
    encoding: 'utf8', timeout: 45_000,
  })
}
const lines = file => existsSync(file)
  ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  : []
function sessionSummaries(home) {
  const sessionsRoot = join(home, 'sessions')
  if (!existsSync(sessionsRoot)) return []
  return readdirSync(sessionsRoot, { recursive: true }).filter(name => name.endsWith('session.v4.jsonl.zstd')).map(relative => {
    const file = join(sessionsRoot, relative)
    const decoded = toolOutput('zstd', ['-dc', file], { encoding: 'utf8' })
    const events = decoded.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
    const attempts = events.filter(event => event.type === 'assistant/attempt')
    return {
      turns: events.filter(event => event.type === 'turn/start').length,
      retries: events.filter(event => event.type === 'llm/retry'),
      attemptTexts: attempts.flatMap(event => (event.data?.stream ?? [])
        .filter(entry => entry.type === 'text-chunks').flatMap(entry => entry.texts ?? [])),
      finishMessages: attempts.flatMap(event => (event.data?.stream ?? [])
        .filter(entry => entry.chunk?.type === 'finish' && entry.chunk.reason?.kind === 'error')
        .map(entry => entry.chunk.reason.failure?.message ?? '')),
      turnEnds: events.filter(event => event.type === 'turn/end').map(event => ({
        kind: event.data?.reason?.kind,
        code: event.data?.reason?.error?.code,
        message: event.data?.reason?.error?.message,
      })),
      assistantTexts: events.filter(event => event.type === 'assistant/message')
        .flatMap(event => (event.data?.message?.content ?? []).filter(block => block.type === 'text').map(block => block.text)),
      providerTitles: events.filter(event => event.type === 'session/title' && event.data?.source?.kind === 'provider')
        .map(event => event.data?.title),
    }
  })
}

const HINT = 'The previous turn may have made changes. Check them before retrying.'
const arms = [
  { id: 'default-work-disconnect', mode: 'disconnect', expectedTurns: 1, expectedActions: 1, expectedStatus: 1, expectedFinal: '', expectedCode: 'TRANSPORT', hint: true },
  { id: 'default-work-recover-once', mode: 'disconnect-once', expectedTurns: 1, expectedActions: 1, expectedStatus: 1, expectedFinal: '', expectedCode: 'TRANSPORT', hint: true },
  { id: 'work-normal', mode: '', expectedTurns: 1, expectedActions: 1, expectedStatus: 0, expectedFinal: 'CHAT_OK', expectedEnd: 'completed', hint: false, helperSuccess: true },
  // Signed 17B: partial/progress before a failed terminal is buffered, never delivered as answer text.
  { id: 'work-partial', mode: 'partial', expectedTurns: 1, expectedActions: 1, expectedStatus: 1, expectedFinal: '', expectedCode: 'TRANSPORT', hint: true },
  { id: 'work-failed', mode: 'failed', expectedTurns: 1, expectedActions: 1, expectedStatus: 1, expectedFinal: '', expectedCode: 'SERVER', hint: true },
  { id: 'work-failed-after-text', mode: 'failed-after-text', expectedTurns: 1, expectedActions: 1, expectedStatus: 1, expectedFinal: '', expectedCode: 'SERVER', hint: true },
  { id: 'work-ack-loss', mode: 'ack-loss', expectedTurns: 1, expectedActions: 0, expectedStatus: 1, expectedFinal: '', expectedCode: 'UNKNOWN', hint: true },
  { id: 'work-interrupted', mode: 'interrupted', expectedTurns: 1, expectedActions: 1, expectedStatus: 1, expectedFinal: '', expectedCode: 'ABORTED', hint: false },
  { id: 'work-will-retry', mode: 'willRetry', expectedTurns: 1, expectedActions: 1, expectedStatus: 0, expectedFinal: 'CHAT_OK', expectedEnd: 'completed', hint: false, helperSuccess: true },
  { id: 'work-ack-stall', mode: 'ack-stall', expectedTurns: 1, expectedActions: 0, expectedStatus: 1, expectedFinal: '', expectedCode: 'TIMEOUT', hint: true },
  { id: 'custom-chat-disconnect', mode: 'disconnect', expectedTurns: 1, expectedActions: 1, expectedStatus: 1, expectedFinal: '', expectedCode: 'TRANSPORT', hint: true,
    configExtra: { routes: { 'my-custom-chat': { displayName: 'My custom chat', mode: 'chat', tools: false, serviceTier: 'default' } } }, provider: 'my-custom-chat' },
  { id: 'omitted-mode-disconnect', mode: 'disconnect', expectedTurns: 1, expectedActions: 1, expectedStatus: 1, expectedFinal: '', expectedCode: 'TRANSPORT', hint: true,
    provider: 'codex-cli-work', configExtra: { routes: { 'codex-cli-work': { displayName: 'Work only', tools: false, serviceTier: 'default' } } } },
]
for (const arm of arms) {
  const home = setupHome()
  const parentTrace = join(home.home, 'parent.jsonl')
  const codexTrace = join(home.home, 'codex.jsonl')
  const overlayFile = join(home.home, 'overlay.yml')
  writeFileSync(overlayFile, stringify([
    { id: 'llm-codex-cli', config: routeConfig(fakeCodexBin, arm.configExtra ?? {}) },
    { id: 'agent-default-model', config: { provider: arm.provider ?? 'codex-cli', model: 'gpt-6.3-astra' } },
  ]))
  const result = runHeadless({
    overlay: { ...home, home: home.home, codexHome: home.codexHome, work: home.work, file: overlayFile, codexTrace },
    task: 'codex-chat-negative', mode: arm.mode,
  })
  const out = result.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return undefined } }).filter(Boolean)
  const final = out.findLast(event => event.type === 'final')?.text
  const codex = lines(codexTrace)
  const turns = codex.filter(entry => entry.kind === 'turn-start' && !entry.helper)
  const helperTurns = codex.filter(entry => entry.kind === 'turn-start' && entry.helper)
  const actions = codex.filter(entry => entry.kind === 'sim-command-completed' && !entry.helper)
  const actionFile = join(home.home, 'codex.jsonl.actions')
  const actionRecords = existsSync(actionFile)
    ? readFileSync(actionFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry.helper !== true)
    : []
  const summaries = sessionSummaries(home.home)
  const retries = summaries.flatMap(row => row.retries)
  const messages = summaries.flatMap(row => row.turnEnds.map(end => end.message ?? '').concat(row.finishMessages))
  const hasHint = messages.some(message => message.includes(HINT))
  const sessionTurnStarts = summaries.reduce((sum, row) => sum + row.turns, 0)
  const attemptTexts = summaries.flatMap(row => row.attemptTexts)
  const ends = summaries.flatMap(row => row.turnEnds)
  const endOK = arm.expectedEnd !== undefined
    ? ends.length > 0 && ends.every(end => end.kind === arm.expectedEnd)
    : ends.length > 0 && ends.some(end => end.kind === 'error' && end.code === arm.expectedCode)
  let bindingEntries = 0
  let digestOK = true
  if (existsSync(join(home.home, 'bindings.json'))) {
    try {
      const doc = JSON.parse(readFileSync(join(home.home, 'bindings.json'), 'utf8'))
      const rows = Object.values(doc.bindings ?? {})
      bindingEntries = rows.length
      if (arm.id === 'work-normal') digestOK = rows.length === 1 && rows[0].lastAnswerDigest === assistantDigest('CHAT_OK')
    } catch { bindingEntries = -1 }
  }
  const bindingOK = arm.expectedStatus === 0 ? bindingEntries > 0 : bindingEntries === 0
  const ok = result.error === undefined && result.signal === null
    && result.status === arm.expectedStatus && final === arm.expectedFinal
    && turns.length === arm.expectedTurns && actions.length === arm.expectedActions
    && actionRecords.length === arm.expectedActions && retries.length === 0
    && summaries.length > 0 && sessionTurnStarts === arm.expectedTurns
    && hasHint === arm.hint && bindingOK && endOK && digestOK
    && (arm.attemptText === undefined ? attemptTexts.length === 0 : attemptTexts.includes(arm.attemptText))
    && (arm.helperSuccess !== true
      || (helperTurns.length > 0 && summaries.some(row => row.providerTitles.includes('CHAT_OK'))))
  check(ok, `${arm.id}: ordinary dispatch=1, action=${arm.expectedActions}, retries=0, end/code/hint/binding`,
    JSON.stringify({ status: result.status, signal: result.signal, final, ordinaryTurns: turns.length, helperTurns: helperTurns.length, providerTitles: summaries.flatMap(row => row.providerTitles), actions: actions.length, actionRecords: actionRecords.length, sessionTurns: sessionTurnStarts, retries: retries.length, ends, hasHint, bindingEntries, attemptTexts }))
  if (process.env.KEEP_HOME === '1') console.log('kept', arm.id, home.home)
  else rmSync(home.home, { recursive: true, force: true })
}

// Auxiliary requests share executeTurn for streaming, but they own no binding
// and must not receive the ordinary post-dispatch hint on a failed terminal.
{
  const { CodexChatAdapter } = await import('../../lib/adapter.js')
  const { threadStartResponse } = await import('../../scripts/lib/codex-fixtures.mjs')
  class AuxiliaryTerminalServer {
    constructor(outcome) {
      this.outcome = outcome
      this.running = true
      this.handlers = new Set()
      this.requests = []
      this.turnStarts = 0
    }
    onNotification(handler) { this.handlers.add(handler); return () => this.handlers.delete(handler) }
    emit(method, params) { for (const handler of [...this.handlers]) handler(method, params) }
    async stop() { this.running = false }
    async request(method, params) {
      this.requests.push({ method, params })
      if (method === 'thread/start') return threadStartResponse(`aux-thread-${this.requests.length}`, { ephemeral: params.ephemeral === true })
      if (method === 'turn/start') {
        this.turnStarts += 1
        const turnId = `aux-turn-${this.turnStarts}`
        setTimeout(() => {
          if (this.outcome === 'completed') {
            this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'aux-item', delta: 'AUX_OK' })
            this.emit('item/completed', { threadId: params.threadId, turnId, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'aux-item', text: 'AUX_OK', phase: 'final_answer' } })
            this.emit('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
          } else {
            this.emit('turn/completed', {
              threadId: params.threadId, turn: { id: turnId, status: 'failed', error: { message: 'simulated auxiliary failure' } },
            })
          }
        }, 0)
        return { turn: { id: turnId, status: 'inProgress', items: [] } }
      }
      throw new Error(`unexpected auxiliary server request ${method}`)
    }
  }
  const makeAdapter = server => new CodexChatAdapter(
    { provider: 'codex-cli-work', displayName: 'probe', serviceTier: 'default' },
    () => server, {}, {
      cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => [],
      sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }),
      ensureServer: async () => server, serverStopNotice: () => undefined,
    }, 2_000, { warn: () => {} },
  )
  const server = new AuxiliaryTerminalServer('failed')
  const adapter = makeAdapter(server)
  let auxiliaryError
  try {
    for await (const _ of adapter.stream({
      provider: 'codex-cli-work', model: 'gpt-6.3-astra', purpose: 'session-title',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    })) { /* should throw */ }
  } catch (error) { auxiliaryError = error }
  check(server.turnStarts === 1 && auxiliaryError?.code === 'SERVER'
    && !String(auxiliaryError?.message ?? '').includes(HINT),
  'auxiliary failed terminal keeps SERVER and receives no post-dispatch hint',
  JSON.stringify({ turnStarts: server.turnStarts, code: auxiliaryError?.code, message: auxiliaryError?.message }))

  const successServer = new AuxiliaryTerminalServer('completed')
  const successAdapter = makeAdapter(successServer)
  const chunks = []
  let successError
  try {
    for await (const chunk of successAdapter.stream({
      provider: 'codex-cli-work', model: 'gpt-6.3-astra', purpose: 'session-title',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    })) chunks.push(chunk)
  } catch (error) { successError = error }
  const successText = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
  const successFinish = chunks.findLast(chunk => chunk.type === 'finish')?.reason?.kind
  check(successError === undefined && successServer.turnStarts === 1 && successText === 'AUX_OK' && successFinish === 'stop',
    'auxiliary success delivers streamed body and stop terminal',
    JSON.stringify({ turns: successServer.turnStarts, text: successText, finish: successFinish, error: successError?.message }))
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
