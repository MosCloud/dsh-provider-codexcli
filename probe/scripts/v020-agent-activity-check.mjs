#!/usr/bin/env node
// S4: pure activity normalization, limits, storageDomain persistence and failure isolation.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as storageJson from '@deepseek-ai/dsh-storage-json'
import Storage from '@deepseek-ai/dsh-storage'
import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import {
  ACTIVITY_MAX_LABEL_CHARS, ACTIVITY_MAX_STEPS, activityStepFromItem, boundActivityText,
  createActivityTurn, reduceActivityStep, finishActivityTurn,
} from '../../lib/agent-activity.js'
import {
  AgentActivityStore, agentActivityDomain, emptyActivityView,
} from '../../lib/agent-activity-store.js'
import { AgentActivityRemote } from '../../lib/agent-activity-remote.js'

let failed = 0
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failed += 1
}

const command = activityStepFromItem({
  type: 'commandExecution', id: 'cmd-1', command: '/usr/bin/echo SECRET_ARG --token TOKEN_VALUE',
  status: 'completed', aggregatedOutput: 'SECRET_OUTPUT',
})
check(command?.kind === 'command' && command.label === 'echo' && command.state === 'completed'
  && !JSON.stringify(command).includes('SECRET') && !JSON.stringify(command).includes('TOKEN'),
  'command summary keeps only executable name and state', JSON.stringify(command))
check(activityStepFromItem({ type: 'commandExecution', id: 'c2', command: '', status: 'declined' })?.state === 'failed',
  'declined command maps to failed')
const files = activityStepFromItem({
  type: 'fileChange', id: 'f1', status: 'completed',
  changes: [{ path: '/secret/a', diff: 'SECRET_DIFF' }, { path: '/secret/b', diff: 'MORE' }],
})
check(files?.kind === 'fileChange' && files.label === '2 files changed' && files.state === 'completed'
  && !JSON.stringify(files).includes('secret') && !JSON.stringify(files).includes('DIFF'),
  'fileChange summary keeps only count and state', JSON.stringify(files))
check(activityStepFromItem({ type: 'reasoning', id: 'r', text: 'SECRET' }) === undefined
  && activityStepFromItem(null) === undefined, 'unrelated or malformed items are ignored')
for (const unsafe of [
  'API_TOKEN=TESTSECRET make',
  'TOKEN=abc /usr/bin/env echo',
  '"echo" secret',
  '$(cat /secret/token)',
  'echo|cat',
]) {
  const summarized = activityStepFromItem({ type: 'commandExecution', id: 'unsafe', command: unsafe, status: 'completed' })
  check(summarized?.label === 'command' && !JSON.stringify(summarized).includes('SECRET')
    && !JSON.stringify(summarized).includes('TOKEN=') && !JSON.stringify(summarized).includes('abc'),
  `unsafe shell prefix falls back without leaking: ${unsafe.slice(0, 18)}`, JSON.stringify(summarized))
}
check(Array.from(boundActivityText('x'.repeat(300))).length === ACTIVITY_MAX_LABEL_CHARS, 'display text is capped at 256 characters')

let record = createActivityTurn({ sessionId: 's1', turn: 1, codexThreadId: 't1', codexTurnId: 'u1', startedAt: 1 })
record = reduceActivityStep(record, { id: 'cmd-1', kind: 'command', label: 'echo', state: 'running' }, 2)
record = reduceActivityStep(record, { id: 'cmd-1', kind: 'command', label: 'echo', state: 'completed' }, 3)
check(record.steps.length === 1 && record.steps[0].state === 'completed' && record.steps[0].completedAt === 3,
  'same item updates in place instead of duplicating')
for (let i = 0; i < ACTIVITY_MAX_STEPS + 5; i += 1) {
  record = reduceActivityStep(record, { id: `extra-${i}`, kind: 'command', label: 'echo', state: 'running' }, 4)
}
check(record.steps.length === ACTIVITY_MAX_STEPS && record.omittedSteps === 6,
  'per-turn step cap keeps 50 and records omitted count', JSON.stringify({ steps: record.steps.length, omitted: record.omittedSteps }))
const late = reduceActivityStep(record, { id: 'cmd-1', kind: 'command', label: 'echo', state: 'running' }, 8)
check(late === record && late.steps[0].state === 'completed' && late.steps[0].completedAt === 3,
  'terminal step ignores late started/completed regression')
const finished = finishActivityTurn(record, 'failed', 9)
check(finished.state === 'failed' && finished.completedAt === 9
  && finished.steps.every(step => step.state !== 'running'),
'turn terminal state is recorded and unfinished steps stop running')
// A unique omitted item counts once across its started/completed pair.
let paired = createActivityTurn({ sessionId: 'pair', turn: 1, codexThreadId: 't', codexTurnId: 'u', startedAt: 1 })
const pairedSeen = new Set()
for (let i = 0; i < ACTIVITY_MAX_STEPS; i += 1) {
  paired = reduceActivityStep(paired, { id: `p-${i}`, kind: 'command', label: 'echo', state: 'running' }, 2, pairedSeen)
  paired = reduceActivityStep(paired, { id: `p-${i}`, kind: 'command', label: 'echo', state: 'completed' }, 2, pairedSeen)
}
paired = reduceActivityStep(paired, { id: 'overflow', kind: 'command', label: 'echo', state: 'running' }, 2, pairedSeen)
paired = reduceActivityStep(paired, { id: 'overflow', kind: 'command', label: 'echo', state: 'completed' }, 2, pairedSeen)
check(paired.steps.length === ACTIVITY_MAX_STEPS && paired.omittedSteps === 1 && pairedSeen.has('overflow'),
  'omitted count is per unique item id across started/completed', JSON.stringify({ omitted: paired.omittedSteps, seen: [...pairedSeen] }))
const interrupted = finishActivityTurn(paired, 'interrupted', 10)
check(interrupted.state === 'interrupted' && interrupted.steps.every(step => step.state !== 'running'),
  'interrupted turn closes unfinished steps as failed')

// Real storageDomain + JSON backend, close and reopen to prove persistence.
const dir = mkdtempSync(join(tmpdir(), 'v020-activity-store-'))
async function boot() {
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: dir })
  await ctx.plugin(storageDomain, { backend: 'json' })
  const domain = await ctx.storageDomain.open(agentActivityDomain)
  return { ctx, domain }
}
const first = await boot()
const store = new AgentActivityStore(first.domain)
const t0 = 1000
await store.startTurn({ sessionId: 'session-a', turn: 1, codexThreadId: 'th', codexTurnId: 'u1', startedAt: t0 })
await store.applyStep({ sessionId: 'session-a', turn: 1, codexThreadId: 'th', codexTurnId: 'u1', at: t0 + 1, step: { id: 'c1', kind: 'command', label: 'echo', state: 'running' } })
await store.applyStep({ sessionId: 'session-a', turn: 1, codexThreadId: 'th', codexTurnId: 'u1', at: t0 + 2, step: { id: 'c1', kind: 'command', label: 'echo', state: 'completed' } })
await store.finishTurn({ sessionId: 'session-a', turn: 1, codexThreadId: 'th', codexTurnId: 'u1', state: 'completed', at: t0 + 3 })
let oversized = false
try {
  await store.startTurn({ sessionId: 'session-big', turn: 1, codexThreadId: 'th', codexTurnId: 'x'.repeat(70_000), startedAt: t0 })
} catch { oversized = true }
check(oversized, 'per-turn byte budget rejects oversized records before storage')
check(store.readSession('other').turns.length === 0 && store.readSession('session-a').turns.length === 1,
  'readSession is strictly filtered by sessionId')
// Leave an in-flight turn on disk to verify reopen degrades it.
await store.startTurn({ sessionId: 'session-running', turn: 1, codexThreadId: 'th', codexTurnId: 'u-run', startedAt: t0 })
await store.applyStep({ sessionId: 'session-running', turn: 1, codexThreadId: 'th', codexTurnId: 'u-run', at: t0 + 1, step: { id: 'r1', kind: 'command', label: 'echo', state: 'running' } })
await store.flush()
await first.domain.close()
const second = await boot()
const reloaded = new AgentActivityStore(second.domain)
const view = reloaded.readSession('session-a')
check(view.available && view.turns.length === 1 && view.turns[0].state === 'completed'
  && view.turns[0].steps.length === 1 && view.turns[0].steps[0].label === 'echo'
  && !JSON.stringify(view).includes('SECRET'),
  'completed summary survives close and reopen', JSON.stringify(view))
const recovered = reloaded.readSession('session-running').turns[0]
check(recovered?.state === 'unknown' && recovered.steps[0].state === 'failed' && recovered.steps[0].completedAt !== undefined,
  'reopened running turn and step degrade to unknown/failed', JSON.stringify(recovered))
// A later invocation for the same DSH turn must not write into a different
// Codex turn when its own initial write failed.
{
  const rows = new Map()
  let failWrites = false
  const flakyStore = new AgentActivityStore({
    table: () => ({
      entries: () => rows.entries(),
      put: async (key, value) => {
        if (failWrites) throw new Error('transient write failure')
        rows.set(key, structuredClone(value))
      },
    }),
  })
  await flakyStore.startTurn({ sessionId: 's-race', turn: 1, codexThreadId: 'th-1', codexTurnId: 'u-1', startedAt: 1 })
  await flakyStore.applyStep({ sessionId: 's-race', turn: 1, codexThreadId: 'th-1', codexTurnId: 'u-1', at: 2, step: { id: 'c', kind: 'command', label: 'echo', state: 'completed' } })
  await flakyStore.finishTurn({ sessionId: 's-race', turn: 1, codexThreadId: 'th-1', codexTurnId: 'u-1', state: 'completed', at: 3 })
  failWrites = true
  let startFailed = false
  try {
    await flakyStore.startTurn({ sessionId: 's-race', turn: 1, codexThreadId: 'th-2', codexTurnId: 'u-2', startedAt: 4 })
  } catch { startFailed = true }
  failWrites = false
  await flakyStore.applyStep({ sessionId: 's-race', turn: 1, codexThreadId: 'th-2', codexTurnId: 'u-2', at: 5, step: { id: 'x', kind: 'command', label: 'other', state: 'running' } })
  await flakyStore.finishTurn({ sessionId: 's-race', turn: 1, codexThreadId: 'th-2', codexTurnId: 'u-2', state: 'failed', at: 6 })
  const kept = flakyStore.readSession('s-race').turns[0]
  check(startFailed && kept.codexThreadId === 'th-1' && kept.codexTurnId === 'u-1'
    && kept.state === 'completed' && kept.steps.length === 1 && kept.steps[0].id === 'c',
  'failed second invocation cannot cross-write a completed Codex turn', JSON.stringify(kept))
}
{
  const rows = new Map()
  const denseStore = new AgentActivityStore({
    table: () => ({
      entries: () => rows.entries(),
      put: async (key, value) => { rows.set(key, structuredClone(value)) },
    }),
  })
  await denseStore.startTurn({ sessionId: 'dense', turn: 1, codexThreadId: 'th', codexTurnId: 'u', startedAt: 1 })
  for (let i = 0; i < 603; i += 1) {
    const id = `step-${String(i).padStart(4, '0')}-${'x'.repeat(80)}`
    await denseStore.applyStep({ sessionId: 'dense', turn: 1, codexThreadId: 'th', codexTurnId: 'u', at: 2, step: { id, kind: 'command', label: 'echo', state: 'running' } })
    await denseStore.applyStep({ sessionId: 'dense', turn: 1, codexThreadId: 'th', codexTurnId: 'u', at: 3, step: { id, kind: 'command', label: 'echo', state: 'completed' } })
  }
  await denseStore.finishTurn({ sessionId: 'dense', turn: 1, codexThreadId: 'th', codexTurnId: 'u', state: 'completed', at: 4 })
  const dense = denseStore.readSession('dense').turns[0]
  const bytes = Buffer.byteLength(JSON.stringify(dense), 'utf8')
  check(dense.state === 'completed' && dense.steps.length === ACTIVITY_MAX_STEPS
    && dense.omittedSteps === 603 - ACTIVITY_MAX_STEPS && bytes <= 64 * 1024,
  'many unique omitted items do not consume byte budget and terminal write succeeds', JSON.stringify({ state: dense.state, omitted: dense.omittedSteps, bytes }))
}
// A throwing storage backend must reject only that summary write.
const brokenStore = new AgentActivityStore({
  table: () => ({ entries: () => [][Symbol.iterator](), put: async () => { throw new Error('disk full') } }),
})
let failedWrite = false
try {
  await brokenStore.startTurn({ sessionId: 's', turn: 1, codexThreadId: 't', codexTurnId: 'u', startedAt: 1 })
} catch (error) { failedWrite = String(error).includes('disk full') }
check(failedWrite, 'storage failure propagates only to the activity writer')
await second.domain.close()

// Remote service smoke: valid request returns, malformed request rejects, no store degrades.
const calls = []
const remoteCtx = new Context()
const remoteStore = {
  flush: async () => {},
  readSession: id => { calls.push(id); return { available: true, turns: [{ sessionId: id }] } },
  readTurn: (sessionId, turn) => ({ available: true, turns: [{ sessionId, turn }] }),
}
const remote = new AgentActivityRemote(remoteCtx, () => remoteStore)
const read = await remote.read({ sessionId: 'session-a' })
check(read.available === true && read.turns[0].sessionId === 'session-a' && calls[0] === 'session-a',
  'Remote host read returns only the requested session')
let rejected = false
try { await remote.read({ sessionId: '' }) } catch { rejected = true }
check(rejected, 'Remote host read rejects a malformed request')
const emptyRemote = new AgentActivityRemote(new Context(), () => undefined)
check(JSON.stringify(await emptyRemote.read({ sessionId: 'missing' })) === JSON.stringify(emptyActivityView()),
  'Remote host read degrades to unavailable without storage')

// Real Gateway: owner allowed; a guest bound only to session-a may read it
// and is denied session-b; a guest with no policy is denied.
const authCtx = new Context()
await authCtx.plugin(TypertRegistry)
await authCtx.plugin(RemoteAccess)
await authCtx.plugin(Gateway, {})
new AgentActivityRemote(authCtx, () => remoteStore)
const gateway = authCtx.get('typertGateway')
const remoteAccess = authCtx.get('remoteAccess')
const removePolicy = remoteAccess.registerPolicy('test_guest', {
  bindings: () => [{
    role: { name: 'activity-reader', resource: 'session', actions: ['codexCliAgentActivity/read'] },
    resource: { kind: 'session', id: 'session-a' },
  }],
})
const controller = new AbortController()
const peer = (id, principal) => ({
  id, ctx: authCtx, principal, signal: controller.signal, interactions: 'none', dispose: async () => {},
})
const invokeRead = (person, sessionId) => gateway.invoke({
  namespace: 'codexCliAgentActivity', method: 'read', args: { request: { sessionId } }, peer: person,
})
const ownerRead = await invokeRead(peer('owner-peer', { kind: 'owner' }), 'session-a')
check(ownerRead.available === true && ownerRead.turns[0].sessionId === 'session-a', 'Gateway allows owner session read')
const guest = peer('guest-peer', { kind: 'test_guest' })
const allowed = await invokeRead(guest, 'session-a')
check(allowed.available === true && allowed.turns[0].sessionId === 'session-a', 'Gateway allows guest bound to its own session')
let deniedCode
try { await invokeRead(guest, 'session-b') } catch (error) { deniedCode = error?.code }
check(deniedCode === 'remote-access/denied', 'Gateway denies guest reading another session', String(deniedCode))
removePolicy()
let noPolicyCode
try { await invokeRead(guest, 'session-a') } catch (error) { noPolicyCode = error?.code }
check(noPolicyCode === 'remote-access/denied', 'Gateway denies guest after policy removal', String(noPolicyCode))

// Regression: the real Host constructs AgentActivityRemote from a plugin
// context that does not inject remoteAccess. Reading remoteAccess directly on
// that context throws "cannot get property remoteAccess without inject";
// authorization must use Context.get and still allow/deny the same way.
{
  const pluginHost = new Context()
  await pluginHost.plugin(TypertRegistry)
  await pluginHost.plugin(RemoteAccess)
  await pluginHost.plugin(Gateway, {})
  const pluginAccess = pluginHost.get('remoteAccess')
  const removePluginPolicy = pluginAccess.registerPolicy('plugin_guest', {
    bindings: () => [{
      role: { name: 'activity-reader', resource: 'session', actions: ['codexCliAgentActivity/read', 'codexCliAgentActivity/readTurn'] },
      resource: { kind: 'session', id: 'session-a' },
    }],
  })
  await pluginHost.plugin({
    name: 'v024-activity-remote-plugin-fixture',
    apply: scope => { new AgentActivityRemote(scope, () => remoteStore) },
  })
  const pluginGateway = pluginHost.get('typertGateway')
  const pluginPeer = (id, principal) => ({
    id, ctx: pluginHost, principal, signal: new AbortController().signal, interactions: 'none', dispose: async () => {},
  })
  const invokePluginRead = (person, sessionId) => pluginGateway.invoke({
    namespace: 'codexCliAgentActivity', method: 'read', args: { request: { sessionId } }, peer: person,
  })
  const pluginOwner = await invokePluginRead(pluginPeer('plugin-owner', { kind: 'owner' }), 'session-a')
  check(pluginOwner.available === true && pluginOwner.turns[0].sessionId === 'session-a',
    'Gateway allows owner read from an uninjected plugin Context')
  const pluginGuest = await invokePluginRead(pluginPeer('plugin-guest', { kind: 'plugin_guest' }), 'session-a')
  check(pluginGuest.available === true && pluginGuest.turns[0].sessionId === 'session-a',
    'Gateway allows bound guest read from an uninjected plugin Context')
  let pluginDenied
  try { await invokePluginRead(pluginPeer('plugin-guest-denied', { kind: 'plugin_guest' }), 'session-b') } catch (error) { pluginDenied = error?.code }
  check(pluginDenied === 'remote-access/denied', 'Gateway still denies an unbound session from an uninjected plugin Context', String(pluginDenied))
  const single = (sessionId, turn) => pluginGateway.invoke({
    namespace: 'codexCliAgentActivity', method: 'readTurn', args: { request: { sessionId, turn } },
    peer: pluginPeer('guest-turn', { kind: 'plugin_guest' }),
  })
  const view = await single('session-a', 7)
  check(view.turns.length === 1 && view.turns[0].turn === 7, 'plugin Gateway returns just the authorized turn')
  const denied = await single('session-b', 7).catch(e => e.code)
  check(denied === 'remote-access/denied', 'readTurn rejects another session')
  check(await single('session-a', -1).then(() => false, () => true), 'readTurn rejects negative turn')
  removePluginPolicy()
}

rmSync(dir, { recursive: true, force: true })
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
