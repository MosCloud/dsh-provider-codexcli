#!/usr/bin/env node
import { Context } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
import { LlmRuntime } from '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js'
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
let failed = 0
const isolatedHome = mkdtempSync(join(tmpdir(), 'v024-host-cancel-'))
process.env.CODEX_HOME = isolatedHome
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
const gate = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const modelRow = { id: 'a', model: 'a', displayName: 'A', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' }
const fakeServer = { running: true, handlers: new Set(), onNotification() { return () => {} }, emit() {}, async stop() {}, async request(method) { if (method === 'model/list') return { data: [modelRow], nextCursor: null }; throw new Error('unexpected ' + method) } }
const source = () => ({ instanceId: 'host-cancel', configuredBin: 'fake', sourceEpoch: 1, server: fakeServer, routes: [{ provider: 'codex-cli-work', mode: 'chat' }, { provider: 'codex-cli-agent', mode: 'agent' }] })
try {
  for (const [mode, provider] of [['chat', 'codex-cli-work'], ['agent', 'codex-cli-agent']]) {
    const ctx = new Context(); const llm = new LlmRuntime(ctx)
    const catalog = new ModelCatalog(source, () => 60_000, { sharedBudgetMs: () => 3000, defaultWaitMs: () => 1000 })
    const g = gate(); let ensures = 0
    const runtime = { cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => ['a'], ensureServer: () => { ensures += 1; return g.promise }, serverStopNotice: () => undefined, sessionRole: () => 'subagent', sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), catalogWaitMs: () => 3000 }
    const adapter = new CodexChatAdapter({ provider, displayName: mode, serviceTier: 'default', mode }, () => undefined, catalog, runtime, 2000, { warn() {} })
    llm.registerAdapter([provider], adapter)
    const ac = new AbortController()
    const p = llm.prepareCall({ provider, model: 'a' }, ac.signal).then(() => 'prepared', e => ({ name: e?.name, code: e?.code }))
    await new Promise(r => setTimeout(r, 10))
    const survivor = llm.prepareCall({ provider, model: 'a' }).then(x => x?.config?.model ?? x?.model ?? 'prepared', e => ({ name: e?.name, code: e?.code }))
    await new Promise(r => setTimeout(r, 5)); ac.abort()
    const outcome = await Promise.race([p, new Promise(r => setTimeout(() => r('timeout'), 120))])
    check(outcome?.name === 'AbortError', `host LlmRuntime.prepareCall ${mode} propagates native AbortError on precheck cancellation`, JSON.stringify({ outcome, ensures }))
    g.resolve(fakeServer); const survivorResult = await Promise.race([survivor, new Promise(r => setTimeout(() => r('timeout'), 150))]); await new Promise(r => setTimeout(r, 20))
    check(survivorResult === 'a', `host LlmRuntime.prepareCall ${mode} shared survivor still resolves after peer cancellation`, JSON.stringify({ survivorResult }))
  }
  {
    const ctx = new Context(); const llm = new LlmRuntime(ctx)
    const catalog = new ModelCatalog(source, () => 60_000, { sharedBudgetMs: () => 3000, defaultWaitMs: () => 1000 })
    await catalog.refresh()
    const g = gate(); let ensureCalls = 0
    const runtime = { cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => ['a'], ensureServer: () => { ensureCalls += 1; return g.promise }, serverStopNotice: () => undefined, sessionRole: () => 'ordinary', sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), catalogWaitMs: () => 3000 }
    const adapter = new CodexChatAdapter({ provider: 'codex-cli-work', displayName: 'chat', serviceTier: 'default', mode: 'chat' }, () => undefined, catalog, runtime, 2000, { warn() {} })
    llm.registerAdapter(['codex-cli-work'], adapter)
    const ac = new AbortController()
    const options = { provider: 'codex-cli-work', model: 'a', sessionId: 'host-stream', signal: ac.signal, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }
    const p = (async () => { const chunks = []; try { for await (const chunk of llm.stream(options)) chunks.push(chunk); return { chunks } } catch (e) { return { error: e } } })()
    await new Promise(r => setTimeout(r, 15)); ac.abort()
    const settled = await Promise.race([p, new Promise(r => setTimeout(() => ({ timeout: true }), 150))])
    const finish = settled.chunks?.filter(c => c.type === 'finish').at(-1)?.reason?.kind
    check(finish === 'aborted' && !settled.error && ensureCalls === 1, 'host llm.stream with warm catalogue reaches adapter stream ensureServer wait then aborts', JSON.stringify({ finish, error: settled.error?.code, timeout: settled.timeout, ensureCalls }))
    g.resolve(fakeServer)
  }
  {
    const ctx = new Context(); const llm = new LlmRuntime(ctx)
    const g = gate(); let listCalls = 0
    const gatedServer = { ...fakeServer, async request(method) { if (method === 'model/list') { listCalls += 1; await g.promise; return { data: [modelRow], nextCursor: null } } return await fakeServer.request(method) } }
    const gatedSource = () => ({ instanceId: 'host-cancel-list', configuredBin: 'fake', sourceEpoch: 1, server: gatedServer, routes: [{ provider: 'codex-cli-work', mode: 'chat' }, { provider: 'codex-cli-agent', mode: 'agent' }] })
    const catalog = new ModelCatalog(gatedSource, () => 60_000, { sharedBudgetMs: () => 3000, defaultWaitMs: () => 1000 })
    const runtime = { cwd: () => '/tmp', idleRecycleMs: () => 600_000, maxThreads: () => 8, enabledModels: () => ['a'], ensureServer: async () => fakeServer, serverStopNotice: () => undefined, sessionRole: () => 'ordinary', sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }), catalogWaitMs: () => 3000 }
    const adapter = new CodexChatAdapter({ provider: 'codex-cli-work', displayName: 'chat', serviceTier: 'default', mode: 'chat' }, () => undefined, catalog, runtime, 2000, { warn() {} })
    llm.registerAdapter(['codex-cli-work'], adapter)
    const ac = new AbortController()
    const p = llm.prepareCall({ provider: 'codex-cli-work', model: 'a' }, ac.signal).then(() => 'prepared', e => ({ name: e?.name, code: e?.code }))
    await new Promise(r => setTimeout(r, 10))
    const survivor = llm.prepareCall({ provider: 'codex-cli-work', model: 'a' }).then(x => x?.config?.model ?? x?.model ?? 'prepared', e => ({ name: e?.name, code: e?.code }))
    await new Promise(r => setTimeout(r, 10)); ac.abort()
    const cancelled = await Promise.race([p, new Promise(r => setTimeout(() => r('timeout'), 120))])
    g.resolve(); const survived = await Promise.race([survivor, new Promise(r => setTimeout(() => r('timeout'), 150))])
    check(cancelled?.name === 'AbortError' && survived === 'a' && listCalls === 1, 'gated model/list: cancelled caller exits early while shared survivor resolves with exactly one RPC', JSON.stringify({ cancelled, survived, listCalls }))
  }
} finally { console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1 }
