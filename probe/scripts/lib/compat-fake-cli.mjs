#!/usr/bin/env node
/** Recording fake app-server CLI for isolated 9a probe tests with real temporary SQLite state. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join, resolve, sep } from 'node:path'
import readline from 'node:readline'

const controlFile = process.env.V024_9A_CONTROL
if (typeof controlFile !== 'string' || !existsSync(controlFile)) { console.error('fake 9a CLI refused: explicit V024_9A_CONTROL fixture file is required'); process.exit(2) }
let control
try { control = JSON.parse(readFileSync(controlFile, 'utf8')) } catch { console.error('fake 9a CLI refused: unreadable fixture control'); process.exit(2) }
if (control.fixture !== 'v024-9a-fake-cli' || control.syntheticSource !== true) { console.error('fake compat CLI refused: fixture identity/synthetic source marker mismatch'); process.exit(2) }
const allowedRoot = process.env.V024_COMPAT_FAKE_ROOT; if (typeof allowedRoot !== 'string' || !allowedRoot.startsWith('/')) { console.error('fake compat CLI refused: explicit test root required'); process.exit(2) }
const args = process.argv.slice(2)
const versionMode = args.length === 1 && args[0] === '--version'
const serverMode = args[0] === 'app-server' && args.includes('--listen') && args.includes('stdio://')
if (!versionMode && !serverMode) { console.error('fake 9a CLI refused: only exact --version or app-server --listen stdio:// is supported'); process.exit(2) }
const record = (row) => { if (control.trace) appendFileSync(control.trace, JSON.stringify({ pid: process.pid, home: process.env.HOME, codexHome: process.env.CODEX_HOME, ...row }) + '\n') }
record({ kind: 'invoke', argv: args, envKeys: Object.keys(process.env).sort() })
if (versionMode) {
  if (control.versionFail) { record({ kind: 'version-fail' }); process.exit(1) }
  console.log(control.versionOutput ?? 'codex-cli 0.179.0'); process.exit(0)
}
if (typeof process.env.CODEX_HOME !== 'string' || process.env.CODEX_HOME.length === 0) { console.error('fake compat CLI refused: CODEX_HOME missing'); process.exit(2) }
const codexHome = process.env.CODEX_HOME; if (!codexHome.startsWith(resolve(allowedRoot) + sep)) { console.error('fake compat CLI refused: CODEX_HOME outside test root'); process.exit(2) } mkdirSync(codexHome, { recursive: true }); const authBytes = readFileSync(join(codexHome, 'auth.json')); const authHash = createHash('sha256').update(authBytes).digest('hex'); record({ kind: 'isolated-auth', authHash, bytes: authBytes.length })
const db = new DatabaseSync(join(codexHome, 'state_5.sqlite'))
db.exec('create table if not exists threads (id text primary key, archived integer default 0, thread_section_id text, cwd text, rollout_path text); create table if not exists thread_sections (id text primary key, name text);')
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
let seq = 0; let turnSeq = 0; const turnsByThread = new Map()
const nextId = prefix => { seq += 1; return `${prefix}-${process.pid}-${seq}` }
const rowModels = control.models ?? [{ id: 'approved-model', model: 'approved-model', displayName: 'Approved', hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }]
const sections = () => db.prepare('select id, name from thread_sections').all()
const recordThread = (id, cwd) => { const rollout = join(codexHome, `rollout-${id}.zst`); writeFileSync(rollout, 'synthetic-rollout'); db.prepare('insert or replace into threads (id, archived, thread_section_id, cwd, rollout_path) values (?, ?, ?, ?, ?)').run(id, 0, null, cwd ?? '/tmp', rollout) }
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.id === undefined || typeof m.method !== 'string') return
  const { id, method, params = {} } = m
  record({ kind: 'rpc', method })
  if (method === 'initialize') { record({ kind: 'initialize-meta', clientVersion: params.clientInfo?.version ?? null }); send({ id, result: { userAgent: 'codex-cli/0.179.0' } }); return }
  if (method === 'model/list') {
    if (control.holdModelList) { record({ kind: 'hold-model-list' }); return }
    if (control.modelMode === 'error') { send({ id, error: { code: -32000, message: 'model list unavailable' } }); return }
    const cursor = params.cursor
    let data = rowModels; let nextCursor = null
    if (control.pages) {
      const index = cursor === undefined ? 0 : Number(String(cursor).replace(/^p/, ''))
      const page = control.pages[index]
      if (page === undefined) { send({ id, error: { code: -32000, message: 'bad cursor' } }); return }
      data = page.data; nextCursor = page.missingCursor ? undefined : (page.nextCursor === undefined ? null : page.nextCursor)
    }
    const result = nextCursor === undefined ? { data } : { data, nextCursor }
    if (control.modelDelayMs) setTimeout(() => send({ id, result }), control.modelDelayMs)
    else send({ id, result })
    return
  }
  if (method === 'thread/start') {
    const threadId = nextId('thread'); recordThread(threadId, params.cwd)
    if (control.mismatchDb) db.prepare('update threads set id = ? where id = ?').run('mismatched-' + threadId, threadId)
    record({ kind: 'thread-start', threadId, model: params.model ?? null })
    send({ id, result: { thread: { id: threadId }, activePermissionProfile: null } }); return
  }
  if (method === 'thread/resume') {
    const threadId = params.threadId; if (!db.prepare('select 1 from threads where id = ?').get(threadId)) { send({ id, error: { code: -32000, message: 'not found' } }); return }
    send({ id, result: { thread: { id: threadId }, activePermissionProfile: null } }); return
  }
  if (method === 'threadSection/list') { send({ id, result: { data: sections().map(s => ({ id: s.id, name: s.name })), nextCursor: null } }); return }
  if (method === 'threadSection/create') {
    const section = { id: nextId('section'), name: params.name }; db.prepare('insert into thread_sections (id, name) values (?, ?)').run(section.id, section.name)
    send({ id, result: { section } }); return
  }
  if (method === 'thread/section/move') {
    db.prepare('update threads set thread_section_id = ? where id = ?').run(params.sectionId, params.threadId)
    send({ id, result: {} }); return
  }
  if (method === 'thread/list') {
    const wanted = Array.isArray(params.includedThreadIds) ? new Set(params.includedThreadIds) : undefined
    let rows = db.prepare('select id, thread_section_id, cwd from threads').all().filter(t => wanted === undefined || wanted.has(t.id)).map(t => ({ id: t.id, status: { type: 'idle' }, section: t.thread_section_id === null ? null : (() => { const s = db.prepare('select id,name from thread_sections where id = ?').get(t.thread_section_id); return s ? { id: s.id, name: s.name } : null })(), sectionEnteredAt: null, cwd: t.cwd, ephemeral: false }))
    if (Object.hasOwn(params, 'sectionId')) rows = rows.filter(r => (r.section?.id ?? null) === params.sectionId)
    send({ id, result: { data: rows, nextCursor: null, backwardsCursor: null } }); return
  }
  if (method === 'thread/turns/list') {
    if (control.failTurnsList) { send({ id, error: { code: -32000, message: 'injected turns/list failure' } }); return }
    const tid = params.threadId ?? params.thread?.id ?? params.threadIdOrThread; let latest = turnsByThread.get(tid)
    if (control.mismatchTurnLatest === 'id' && latest) latest = { ...latest, id: 'wrong-latest-id' }
    if (control.mismatchTurnLatest === 'status' && latest) latest = { ...latest, status: 'in_progress' }
    send({ id, result: { data: latest ? [latest] : [] } }); return
  }
  if (method === 'thread/delete') { send({ id, result: {} }); return }
  if (method === 'turn/start') {
    turnSeq += 1
    record({ kind: 'turn-start', turnSeq, threadId: params.threadId, model: params.model ?? null, effort: params.effort ?? params.reasoningEffort ?? null, params: Object.keys(params) })
    if (control.failTurn === true || (control.failTurnAt && control.failTurnAt === turnSeq)) { send({ id, error: { code: -32000, message: 'injected turn failure' } }); return }
    const turnId = nextId('turn'); send({ id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
    const threadId = params.threadId
    const prompt = Array.isArray(params.input) ? params.input.map(x => x?.text ?? '').join('\n') : ''
    const answer = control.answer ?? (prompt.includes('COMPAT_OK') ? 'COMPAT_OK' : prompt.includes('PONG2') ? 'PONG2' : prompt.includes('PONG1') ? 'PONG1' : 'PONG')
    turnsByThread.set(threadId, { id: turnId, status: 'completed', items: [] })
    setTimeout(() => {
      send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'm1', delta: answer } })
      send({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'm1', text: answer, phase: 'final_answer' } } })
      send({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { last: { inputTokens: 10, outputTokens: 2, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 12 }, total: { inputTokens: 10, outputTokens: 2, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 12 }, modelContextWindow: 1000 } } })
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } })
    }, 5)
    return
  }
  if (method === 'turn/interrupt') { send({ id, result: {} }); return }
  send({ id, error: { code: -32601, message: `unsupported ${method}` } })
})
if (control.holdModelList) rl.on('close', () => { record({ kind: 'stdin-closed' }); setTimeout(() => { record({ kind: 'exit-after-close' }); process.exit(0) }, 450) })
process.on('SIGTERM', () => process.exit(0)); process.on('SIGINT', () => process.exit(0))
