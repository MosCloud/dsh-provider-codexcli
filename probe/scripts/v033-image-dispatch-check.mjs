#!/usr/bin/env node
// Permanent offline checks: capability catalogue, real turn/start input arrays,
// image read reuse/failure, capability change, and pre-projection queued-image guard.
import { Buffer } from 'node:buffer'
import { validateNotification, validateRequest, validateResponse } from '../../scripts/lib/codex-schema.mjs'
import { threadStartResponse } from '../../scripts/lib/codex-fixtures.mjs'
import { ModelCatalog } from '../../lib/catalog.js'
import { CodexChatAdapter, DEFAULT_IDLE_TIMEOUT_MS } from '../../lib/adapter.js'
import { turnEnvironmentPreface } from '../../lib/request-projection.js'

let failed = 0
let passed = 0
const check = (ok, label, detail = '') => {
  if (ok) passed += 1
  else failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
}
const logger = { warn: () => {}, debug: () => {} }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const PREFACE = turnEnvironmentPreface({ mode: 'read-only', cwd: '/tmp' })
const ENV = body => `${PREFACE}\n\n${body}`
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

// -----------------------------------------------------------------------------
// Recording app-server fixture
// -----------------------------------------------------------------------------
class RecordingServer {
  constructor() {
    this.running = true
    this.calls = []
    this.turns = []
    this.handlers = new Set()
    this.latestByThread = new Map()
    this.deletedThreads = new Set()
    this.nextThread = 0
    this.nextTurn = 0
  }
  onNotification(handler) {
    const checked = (method, params) => {
      const invalid = validateNotification(method, params)
      if (invalid.length > 0) { failed += 1; console.log(`FAIL  schema-invalid notification ${method}: ${invalid.join('; ')}`) }
      handler(method, params)
    }
    this.handlers.add(checked)
    return () => { this.handlers.delete(checked) }
  }
  emit(method, params) { for (const handler of [...this.handlers]) handler(method, params) }
  async stop() {}
  checked(method, value) {
    const invalid = validateResponse(method, value)
    if (invalid.length > 0) { failed += 1; console.log(`FAIL  schema-invalid response ${method}: ${invalid.join('; ')}`) }
    return value
  }
  async request(method, params) {
    const invalid = validateRequest(method, params)
    if (invalid.length > 0) { failed += 1; console.log(`FAIL  schema-invalid request ${method}: ${invalid.join('; ')}`) }
    this.calls.push({ method, params })
    if (method === 'thread/resume' && this.deletedThreads.has(params.threadId)) {
      throw new Error(`thread ${params.threadId} is no longer available`)
    }
    if (method === 'thread/start' || method === 'thread/resume') {
      const id = params.threadId || `thread-${++this.nextThread}`
      return this.checked(method, threadStartResponse(id, { ephemeral: params.ephemeral === true }))
    }
    if (method === 'thread/delete') return {}
    if (method === 'thread/turns/list') {
      const latest = this.latestByThread.get(params.threadId)
      return { data: latest === undefined ? [] : [{ id: latest.id, status: latest.status, items: [] }], nextCursor: null }
    }
    if (method === 'turn/start') {
      const turnId = `turn-${++this.nextTurn}`
      const entry = { threadId: params.threadId, turnId, params: structuredClone(params), input: structuredClone(params.input) }
      this.turns.push(entry)
      const response = this.checked('turn/start', { turn: { id: turnId, status: 'inProgress', items: [] } })
      setTimeout(() => {
        this.latestByThread.set(params.threadId, { id: turnId, status: 'completed' })
        this.emit('item/agentMessage/delta', { threadId: params.threadId, turnId, itemId: 'item-1', delta: 'ok' })
        this.emit('turn/completed', { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [] } })
      }, 0)
      return response
    }
    if (method === 'turn/interrupt') return {}
    return {}
  }
}

const textBlock = text => ({ type: 'text', text })
const user = text => ({ role: 'user', content: [textBlock(text)] })
const userWith = (...blocks) => ({ role: 'user', content: blocks })
const assistant = (text = 'ok') => ({ role: 'assistant', content: [textBlock(text)] })
const imageRef = (hex, overrides = {}) => ({
  attachmentId: `sha256:${hex.repeat(64)}`,
  mediaType: 'image/png',
  width: 320,
  height: 180,
  bytes: 4,
  ...overrides,
})
const imageBlock = (ref, blockExtra = {}) => ({ type: 'image', attachment: ref, ...blockExtra })
const REF_A = imageRef('a')
const REF_B = imageRef('b', { mediaType: 'image/webp', width: 640, height: 360, bytes: 5 })
const BYTES_A = Uint8Array.from([0x89, 0x50, 0x4e, 0x47])
const BYTES_B = Uint8Array.from([1, 2, 3, 4, 5])
const dataUrlA = `data:${REF_A.mediaType};base64,${Buffer.from(BYTES_A).toString('base64')}`
const dataUrlB = `data:${REF_B.mediaType};base64,${Buffer.from(BYTES_B).toString('base64')}`

function makeReader(custom = {}) {
  const state = { calls: [], reads: [], readImage: undefined }
  const reader = {
    async readImage(ref, signal) {
      state.calls.push({ ...ref })
      state.reads.push(ref.attachmentId)
      if (custom.onRead) return await custom.onRead(ref, signal, state)
      signal?.throwIfAborted()
      if (custom.fail?.has(ref.attachmentId)) {
        const error = new Error('synthetic attachment read failed')
        error.code = 'ATTACHMENT_NOT_FOUND'
        throw error
      }
      const bytes = ref.attachmentId === REF_B.attachmentId ? BYTES_B : BYTES_A
      return { ref: { ...ref }, data: bytes }
    },
  }
  state.readImage = reader.readImage.bind(reader)
  return { reader, state }
}

function makeRuntime(server, reader, extra = {}) {
  return {
    cwd: () => '/tmp',
    idleRecycleMs: () => 600_000,
    maxThreads: () => 8,
    enabledModels: () => [],
    sessionSurface: () => ({ mode: 'read-only', cwd: '/tmp' }),
    ensureServer: async () => server,
    serverStopNotice: () => undefined,
    ...(reader === undefined ? {} : { imageReader: () => reader }),
    ...extra,
  }
}

const defaultImageCatalog = (handler) => ({
  resolve: handler ?? ((provider, model) => ({
    provider, id: model, name: model,
    inputModalities: model === 'text-model' ? ['text'] : ['text', 'image'],
  })),
  current: () => [],
})

function makeAdapter(server, { reader, catalog, runtimeExtra = {}, builtin = false, provider = 'codex-cli-chat', model = 'gpt-image' } = {}) {
  return new CodexChatAdapter(
    { provider, displayName: 'probe', mode: 'chat', serviceTier: 'default', ...(builtin ? { builtin: true } : {}) },
    () => server,
    catalog ?? defaultImageCatalog(),
    makeRuntime(server, reader, runtimeExtra),
    DEFAULT_IDLE_TIMEOUT_MS,
    logger,
  )
}

async function drive(adapter, messages, { sessionId, model = 'gpt-image', signal, purpose } = {}) {
  let reason
  let error
  let finishes = 0
  const options = {
    model, messages,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(signal === undefined ? {} : { signal }),
    ...(purpose === undefined ? {} : { purpose }),
  }
  try {
    for await (const chunk of adapter.stream(options)) {
      if (chunk.type === 'finish') { reason = chunk.reason; finishes += 1 }
    }
  } catch (caught) { error = caught }
  return { reason, error, finishes }
}
const lastTurn = server => server.turns.at(-1)
const inputTypes = input => (input ?? []).map(part => part.type)
const imageParts = input => (input ?? []).filter(part => part.type === 'image')
const textParts = input => (input ?? []).filter(part => part.type === 'text').map(part => part.text)

// -----------------------------------------------------------------------------
// 1. Catalogue capability: explicit model/list + attachment availability, conflicts both orders
// -----------------------------------------------------------------------------
class CatalogServer {
  constructor(rows) { this.running = true; this.rows = rows; this.calls = 0 }
  async request(method, params) {
    this.calls += 1
    if (method !== 'model/list') throw new Error(`unsupported ${method}`)
    const offset = params?.cursor ? Number(params.cursor) : 0
    const page = this.rows.slice(offset, offset + 100)
    return { data: page, nextCursor: offset + page.length < this.rows.length ? String(offset + page.length) : null }
  }
}
const modelRow = (id, modalities, extra = {}) => ({
  id, model: id, displayName: id, hidden: false, defaultReasoningEffort: 'low',
  supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }],
  ...(modalities === undefined ? {} : { inputModalities: modalities }),
  ...extra,
})
async function makeCatalog(rows, { available = true } = {}) {
  const server = new CatalogServer(rows)
  const state = { available }
  const source = () => ({ instanceId: 's2-catalog', configuredBin: 'fake', sourceEpoch: 1, server })
  const catalog = new ModelCatalog(source, () => 60_000, {
    readContextWindows: async () => new Map(rows.map(row => [row.model ?? row.id, 128_000])),
    sharedBudgetMs: () => 120,
    defaultWaitMs: () => 80,
    imageTransportAvailable: () => state.available,
  })
  await catalog.refresh(1000)
  return { server, catalog, state }
}
{
  const { reader: catalogReader } = makeReader()
  const { catalog, state } = await makeCatalog([
    modelRow('vision-model', ['text', 'image']),
    modelRow('text-model', ['text']),
    modelRow('missing-model', undefined),
    modelRow('image-only-model', ['image']),
  ])
  const models = await makeAdapter(new RecordingServer(), { catalog, reader: catalogReader, builtin: true, provider: 'codex-cli', model: 'vision-model' }).listModels('codex-cli')
  const byId = new Map(models.map(model => [model.id, model.inputModalities]))
  check(JSON.stringify(byId.get('vision-model')) === JSON.stringify(['text', 'image']), 'available attachments expose explicit text+image declaration', JSON.stringify(byId))
  check(JSON.stringify(byId.get('text-model')) === JSON.stringify(['text']) && JSON.stringify(byId.get('missing-model')) === JSON.stringify(['text']),
    'explicit text-only and missing modalities never advertise image')
  const exact = await makeAdapter(new RecordingServer(), { catalog, reader: catalogReader, builtin: true, provider: 'codex-cli' }).resolveModel('codex-cli', 'vision-model')
  check(JSON.stringify(exact.inputModalities) === JSON.stringify(['text', 'image']), 'exact resolveModel matches listModels image capability', JSON.stringify(exact.inputModalities))
  state.available = false
  const modelsOff = await makeAdapter(new RecordingServer(), { catalog, reader: catalogReader, builtin: true, provider: 'codex-cli', model: 'vision-model' }).listModels('codex-cli')
  const exactOff = await makeAdapter(new RecordingServer(), { catalog, reader: catalogReader, builtin: true, provider: 'codex-cli' }).resolveModel('codex-cli', 'vision-model')
  check((modelsOff.find(m => m.id === 'vision-model')?.inputModalities ?? []).join(',') === 'text'
    && (exactOff.inputModalities ?? []).join(',') === 'text',
  'attachment unavailability withdraws image from listModels and resolveModel without refresh')
  state.available = true
  const modelsBack = await makeAdapter(new RecordingServer(), { catalog, reader: catalogReader, builtin: true, provider: 'codex-cli', model: 'vision-model' }).listModels('codex-cli')
  const exactBack = await makeAdapter(new RecordingServer(), { catalog, reader: catalogReader, builtin: true, provider: 'codex-cli' }).resolveModel('codex-cli', 'vision-model')
  check((modelsBack.find(m => m.id === 'vision-model')?.inputModalities ?? []).join(',') === 'text,image'
    && (exactBack.inputModalities ?? []).join(',') === 'text,image',
  'attachment availability restores image consistently on both resolve and list paths')

  for (const [label, first, second] of [
    ['image-first', ['text', 'image'], ['text']],
    ['text-first', ['text'], ['text', 'image']],
  ]) {
    const conflict = await makeCatalog([
      modelRow('vision-model', ['text', 'image']),
      modelRow('conflict-model', first),
      modelRow('conflict-model', second),
    ], { available: true })
    const snapshot = conflict.catalog.snapshot()
    const current = conflict.catalog.current().find(entry => entry.info.id === 'conflict-model')
    const resolved = conflict.catalog.resolve('codex-cli', 'conflict-model')
    check(snapshot.complete === false && snapshot.fresh === false,
      `conflicting same-id modalities are not confirmed (${label})`, `-> ${snapshot.status}`)
    check(current?.info.inputModalities?.join(',') === 'text'
      && resolved?.inputModalities?.join(',') === 'text',
    `conflicting same-id modalities strip image from entry and resolve (${label})`,
    `-> current ${JSON.stringify(current?.info.inputModalities)} resolve ${JSON.stringify(resolved?.inputModalities)}`)
    const strict = makeAdapter(new RecordingServer(), { catalog: conflict.catalog, reader: catalogReader, builtin: true, provider: 'codex-cli', model: 'vision-model', runtimeExtra: { catalogWaitMs: () => 80 } })
    let listError, resolveError
    try { await strict.listModels('codex-cli') } catch (error) { listError = error }
    try { await strict.resolveModel('codex-cli', 'conflict-model') } catch (error) { resolveError = error }
    check(listError?.code === 'SERVER' && resolveError?.code === 'SERVER',
      `conflicting catalogue rejects listModels and exact resolveModel (${label})`, `-> list ${listError?.code}, resolve ${resolveError?.code}`)
  }
}

// -----------------------------------------------------------------------------
// 2. Real turn/start arrays: order, content, duplicate reuse, append vs rebuild
// -----------------------------------------------------------------------------
{
  const server = new RecordingServer()
  const { reader, state } = makeReader()
  const adapter = makeAdapter(server, { reader })
  const result = await drive(adapter, [userWith(imageBlock(REF_A))], { sessionId: 's2-pure' })
  check(result.error === undefined && result.reason?.kind === 'stop' && state.reads.length === 1,
    'pure image turn succeeds after one readImage', `-> error=${result.error?.message} reads=${state.reads.length}`)
  const input = lastTurn(server)?.input ?? []
  check(inputTypes(input).join(',') === 'text,image' && imageParts(input).length === 1
    && imageParts(input)[0].url === dataUrlA && textParts(input)[0]?.startsWith(PREFACE) && textParts(input)[0]?.includes('User:'),
  'pure image emits role text plus exact image Data URL', JSON.stringify(inputTypes(input)))
}
{
  const server = new RecordingServer()
  const { reader, state } = makeReader()
  const adapter = makeAdapter(server, { reader })
  const result = await drive(adapter, [userWith(
    textBlock('before'), imageBlock(REF_A), textBlock('middle'), imageBlock(REF_B), textBlock('after'),
  )], { sessionId: 's2-mixed' })
  const input = lastTurn(server)?.input ?? []
  const texts = textParts(input)
  check(result.error === undefined && result.reason?.kind === 'stop' && state.reads.length === 2,
    'mixed two-image turn succeeds with two reads', `-> error=${result.error?.message} reads=${state.reads.length}`)
  check(inputTypes(input).join(',') === 'text,image,text,image,text'
    && imageParts(input)[0]?.url === dataUrlA && imageParts(input)[1]?.url === dataUrlB
    && texts[0]?.startsWith(PREFACE) && texts[0]?.endsWith('User: before')
    && texts[1] === 'middle' && texts[2] === 'after',
  'native input preserves text/image order, content, and relative positions', JSON.stringify(inputTypes(input)))
}
{
  const server = new RecordingServer()
  const { reader, state } = makeReader()
  const adapter = makeAdapter(server, { reader })
  const result = await drive(adapter, [userWith(textBlock('dup'), imageBlock(REF_A), imageBlock(REF_A))], { sessionId: 's2-dup' })
  const input = lastTurn(server)?.input ?? []
  check(result.error === undefined && state.reads.length === 1,
    'duplicate image occurrence is read once in one request', `-> reads=${state.reads.length}`)
  check(imageParts(input).length === 2 && imageParts(input).every(part => part.url === dataUrlA),
    'duplicate image occurrences are both emitted with the reused Data URL')
}
{
  const server = new RecordingServer()
  const { reader, state } = makeReader()
  const adapter = makeAdapter(server, { reader })
  const first = await drive(adapter, [user('first')], { sessionId: 's2-append' })
  const second = await drive(adapter, [
    user('first'), assistant('ok'), userWith(textBlock('next'), imageBlock(REF_A), imageBlock(REF_B)),
  ], { sessionId: 's2-append' })
  const input = lastTurn(server)?.input ?? []
  const texts = textParts(input)
  check(first.error === undefined && second.error === undefined && second.reason?.kind === 'stop'
    && state.reads.length === 2 && inputTypes(input).join(',') === 'text,image,image'
    && texts[0]?.endsWith('\n\nnext') && !texts[0]?.includes('User: next')
    && imageParts(input)[0]?.url === dataUrlA && imageParts(input)[1]?.url === dataUrlB,
  'matched thread appends only fresh image turn without rebuild role prefixes', JSON.stringify({ types: inputTypes(input), reads: state.reads.length }))
}
{
  const server = new RecordingServer()
  const { reader, state } = makeReader()
  const adapter = makeAdapter(server, { reader })
  const first = await drive(adapter, [userWith(imageBlock(REF_A), textBlock('first'))], { sessionId: 's2-followup' })
  const readsAfterFirst = state.reads.length
  const second = await drive(adapter, [
    userWith(imageBlock(REF_A), textBlock('first')), assistant('ok'), user('follow up'),
  ], { sessionId: 's2-followup' })
  const input = lastTurn(server)?.input ?? []
  check(first.error === undefined && second.error === undefined && second.reason?.kind === 'stop',
    'pure-text follow-up after an image turn succeeds')
  check(readsAfterFirst === 1 && state.reads.length === 1,
    'pure-text follow-up does not reread historical images on a matched thread', `-> reads ${state.reads.length}`)
  check(inputTypes(input).join(',') === 'text' && textParts(input)[0] === ENV('follow up'),
    'pure-text follow-up keeps the existing text-only input path', JSON.stringify(input))
}
{
  const server = new RecordingServer()
  const { reader, state } = makeReader()
  const adapter = makeAdapter(server, {
    reader,
    catalog: defaultImageCatalog((provider, model) => ({ provider, id: model, name: model, inputModalities: ['text'] })),
  })
  const placeholder = '[image omitted because this model accepts text only; attachment sha256:aaaaaaaa]'
  const result = await drive(adapter, [userWith(textBlock(placeholder), textBlock('follow up'))], {
    sessionId: 's2-host-projected', model: 'text-model',
  })
  const input = lastTurn(server)?.input ?? []
  check(result.error === undefined && result.reason?.kind === 'stop' && state.reads.length === 0
    && inputTypes(input).join(',') === 'text'
    && textParts(input)[0]?.includes(placeholder) && textParts(input)[0]?.endsWith('User: ' + placeholder + '\nfollow up'),
  'host-projected old image history allows text-only follow-up without reads or native images',
  JSON.stringify({ types: inputTypes(input), reads: state.reads.length }))
}
{
  const server = new RecordingServer()
  const { reader, state } = makeReader()
  const adapter = makeAdapter(server, { reader })
  const result = await drive(adapter, [
    userWith(imageBlock(REF_A), textBlock('old')), assistant('ok'), user('new text'),
  ], { sessionId: 's2-rebuild-history' })
  const input = lastTurn(server)?.input ?? []
  check(result.error === undefined && state.reads.length === 1 && imageParts(input).length === 1
    && imageParts(input)[0]?.url === dataUrlA,
  'rebuild replays current history images once', `-> reads=${state.reads.length}, images=${imageParts(input).length}`)
  check(inputTypes(input).join(',') === 'text,image,text'
    && textParts(input).join('\n').includes('Assistant: ok\n\nUser: new text'),
  'rebuild preserves assistant/user role text around historical images', JSON.stringify(inputTypes(input)))
}
{
  const server = new RecordingServer()
  const { reader, state } = makeReader()
  const sessionId = 'v033-continuation'
  const adapter = makeAdapter(server, { reader })
  const first = await drive(adapter, [userWith(imageBlock(REF_A))], { sessionId })
  const thread = lastTurn(server)?.threadId
  check(first.error === undefined && first.reason?.kind === 'stop' && state.reads.length === 1
    && imageParts(lastTurn(server)?.input).length === 1 && imageParts(lastTurn(server)?.input)[0]?.url === dataUrlA,
  'continuation A: first image opens thread and sends A', `-> thread=${thread} reads=${state.reads.length}`)

  const history2 = [userWith(imageBlock(REF_A)), assistant('ok'), user('after A')]
  const second = await drive(adapter, history2, { sessionId })
  check(second.error === undefined && second.reason?.kind === 'stop'
    && lastTurn(server)?.threadId === thread && state.reads.length === 1
    && inputTypes(lastTurn(server)?.input).join(',') === 'text'
    && textParts(lastTurn(server)?.input)[0] === ENV('after A'),
  'continuation text: reuses thread and sends no image or reread', `-> thread=${lastTurn(server)?.threadId} reads=${state.reads.length}`)

  const history3 = [
    userWith(imageBlock(REF_A)), assistant('ok'), user('after A'), assistant('ok'),
    userWith(textBlock('now B'), imageBlock(REF_B)),
  ]
  const third = await drive(adapter, history3, { sessionId })
  const thirdInput = lastTurn(server)?.input ?? []
  check(third.error === undefined && third.reason?.kind === 'stop'
    && lastTurn(server)?.threadId === thread && state.reads.length === 2
    && state.reads[1] === REF_B.attachmentId
    && inputTypes(thirdInput).join(',') === 'text,image'
    && imageParts(thirdInput)[0]?.url === dataUrlB && textParts(thirdInput)[0]?.endsWith('\n\nnow B'),
  'continuation B: reuses thread and sends only new B', `-> thread=${lastTurn(server)?.threadId} reads=${state.reads.length}`)

  const exported = adapter.exportBindings()
  check(exported[sessionId]?.threadId === thread, 'continuation committed binding exports original thread id')
  const cold = makeAdapter(server, { reader })
  cold.importBindings(exported)
  const history4 = [...history3, assistant('ok'), user('restart text')]
  const fourth = await drive(cold, history4, { sessionId })
  check(fourth.error === undefined && fourth.reason?.kind === 'stop'
    && lastTurn(server)?.threadId === thread && state.reads.length === 2
    && inputTypes(lastTurn(server)?.input).join(',') === 'text'
    && textParts(lastTurn(server)?.input)[0] === ENV('restart text'),
  'cold restore reuses verified thread for text without image reads', `-> thread=${lastTurn(server)?.threadId} reads=${state.reads.length}`)

  const exportedAfterRestart = cold.exportBindings()
  server.deletedThreads.add(thread)
  const rebuilt = makeAdapter(server, { reader })
  rebuilt.importBindings(exportedAfterRestart)
  const history5 = [...history4, assistant('ok'), user('rebuild trigger')]
  const fifth = await drive(rebuilt, history5, { sessionId })
  const rebuildInput = lastTurn(server)?.input ?? []
  const newThread = lastTurn(server)?.threadId
  const rebuildReads = state.reads.slice(2)
  check(fifth.error === undefined && fifth.reason?.kind === 'stop'
    && newThread !== thread && rebuildReads.join(',') === [REF_A.attachmentId, REF_B.attachmentId].join(','),
  'invalid restored thread rebuilds on a new thread with A then B re-read', `-> old=${thread} new=${newThread} reads=${rebuildReads.length}`)
  check(imageParts(rebuildInput).length === 2
    && imageParts(rebuildInput)[0]?.url === dataUrlA && imageParts(rebuildInput)[1]?.url === dataUrlB
    && textParts(rebuildInput).join('\n').includes('Assistant: ok')
    && textParts(rebuildInput).join('\n').includes('User: restart text')
    && textParts(rebuildInput).join('\n').includes('User: rebuild trigger'),
  'rebuild replays A and B once each in order with full role history', JSON.stringify(inputTypes(rebuildInput)))
  check(rebuilt.exportBindings()[sessionId]?.threadId === newThread,
    'successful rebuild advances binding to the new thread')

  const sixth = await drive(rebuilt, [...history5, assistant('ok'), user('after rebuild')], { sessionId })
  check(sixth.error === undefined && sixth.reason?.kind === 'stop'
    && lastTurn(server)?.threadId === newThread && state.reads.length === 4
    && inputTypes(lastTurn(server)?.input).join(',') === 'text'
    && textParts(lastTurn(server)?.input)[0] === ENV('after rebuild'),
  'post-rebuild text appends on new thread without another image read', `-> thread=${lastTurn(server)?.threadId} reads=${state.reads.length}`)
}

// -----------------------------------------------------------------------------
// 3. Read failure, missing attachments, capability loss, cancellation: no turn or binding advance
// -----------------------------------------------------------------------------
{
  const server = new RecordingServer()
  const fail = new Set([REF_B.attachmentId])
  const { reader, state } = makeReader({ fail })
  const adapter = makeAdapter(server, { reader })
  const sessionId = 'v033-read-fail'
  const messages = [userWith(textBlock('two'), imageBlock(REF_A), imageBlock(REF_B))]
  const result = await drive(adapter, messages, { sessionId })
  check(result.error?.code === 'INVALID_REQUEST' && /could not read image attachment sha256:bbbb/.test(String(result.error?.message)),
    'failed image read returns a clear attachment read error', `-> ${result.error?.code ?? 'no error'} ${result.error?.message}`)
  check(server.turns.length === 0 && !server.calls.some(call => call.method === 'turn/start')
    && state.reads.length === 2 && Object.keys(adapter.exportBindings()).length === 0,
  'failed image read sends no turn and commits no binding', `-> turns=${server.turns.length} reads=${state.reads.length}`)
  fail.delete(REF_B.attachmentId)
  const retry = await drive(adapter, messages, { sessionId })
  const retryInput = lastTurn(server)?.input ?? []
  check(retry.error === undefined && retry.reason?.kind === 'stop' && server.turns.length === 1
    && state.reads.length === 4 && imageParts(retryInput).length === 2
    && adapter.exportBindings()[sessionId]?.threadId === lastTurn(server)?.threadId,
  'retry after failed image read completes normally and commits only on success',
  JSON.stringify({ turns: server.turns.length, reads: state.reads.length }))
}
{
  const server = new RecordingServer()
  const fail = new Set([REF_B.attachmentId])
  const { reader, state } = makeReader({ fail })
  const adapter = makeAdapter(server, { reader })
  const sessionId = 'v033-committed-read-fail'
  const first = await drive(adapter, [userWith(imageBlock(REF_A))], { sessionId })
  const committed = structuredClone(adapter.exportBindings()[sessionId])
  const thread = lastTurn(server)?.threadId
  const turnsBefore = server.turns.length
  const readsBefore = state.reads.length
  const nextMessages = [
    userWith(imageBlock(REF_A)), assistant('ok'), userWith(textBlock('next'), imageBlock(REF_B)),
  ]
  const failed = await drive(adapter, nextMessages, { sessionId })
  check(first.error === undefined && failed.error?.code === 'INVALID_REQUEST'
    && committed !== undefined && JSON.stringify(adapter.exportBindings()[sessionId]) === JSON.stringify(committed)
    && server.turns.length === turnsBefore && state.reads.length === readsBefore + 1,
  'failed append image read preserves the committed binding and sends no turn',
  JSON.stringify({ turns: server.turns.length, reads: state.reads.length }))
  fail.delete(REF_B.attachmentId)
  const retry = await drive(adapter, nextMessages, { sessionId })
  const retryInput = lastTurn(server)?.input ?? []
  const updated = adapter.exportBindings()[sessionId]
  check(retry.error === undefined && retry.reason?.kind === 'stop'
    && lastTurn(server)?.threadId === thread && server.turns.length === turnsBefore + 1
    && state.reads.length === readsBefore + 2
    && inputTypes(retryInput).join(',') === 'text,image'
    && imageParts(retryInput)[0]?.url === dataUrlB
    && updated?.threadId === thread && updated?.lastTurnId !== committed?.lastTurnId,
  'retry after failed append rereads only B on the same thread and advances binding on success',
  JSON.stringify({ types: inputTypes(retryInput), reads: state.reads.length }))
}
{
  const server = new RecordingServer()
  const { reader, state } = makeReader()
  const adapter = makeAdapter(server, { reader, catalog: defaultImageCatalog((provider, model) => ({
    provider, id: model, name: model, inputModalities: ['text'],
  })) })
  const result = await drive(adapter, [userWith(imageBlock(REF_A))], { sessionId: 's2-no-image-cap', model: 'text-model' })
  check(result.error?.code === 'MODEL_UNSUPPORTED' && server.calls.length === 0 && state.reads.length === 0,
    'unsupported image capability refuses before read or RPC', `-> ${result.error?.code ?? 'no error'} calls=${server.calls.length} reads=${state.reads.length}`)
}
{
  const server = new RecordingServer()
  const adapter = makeAdapter(server, { reader: undefined })
  const result = await drive(adapter, [userWith(imageBlock(REF_A))], { sessionId: 's2-no-reader' })
  check(result.error?.code === 'INVALID_REQUEST' && /image attachments are unavailable/.test(String(result.error?.message))
    && server.calls.length === 0,
  'missing attachment reader refuses before RPC without dropping the image', `-> ${result.error?.code ?? 'no error'} calls=${server.calls.length}`)
}
{
  const server = new RecordingServer()
  const controller = new AbortController()
  const { reader, state } = makeReader({
    onRead: async (ref, signal) => await new Promise((resolve, reject) => {
      const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORTED' }))
      if (signal?.aborted) onAbort()
      else signal?.addEventListener('abort', onAbort, { once: true })
    }),
  })
  const adapter = makeAdapter(server, { reader })
  const promise = drive(adapter, [userWith(imageBlock(REF_A), imageBlock(REF_B))], { sessionId: 's2-cancel', signal: controller.signal })
  for (let attempt = 0; attempt < 100 && state.calls.length === 0; attempt += 1) await sleep(5)
  controller.abort()
  const result = await promise
  check(result.error?.code === 'ABORTED' && server.turns.length === 0
    && !server.calls.some(call => call.method === 'turn/start')
    && state.calls.length === 1 && Object.keys(adapter.exportBindings()).length === 0,
  'cancellation during image read sends no turn and commits no binding', `-> ${result.error?.code ?? 'no error'} turns=${server.turns.length} reads=${state.calls.length}`)
}

// -----------------------------------------------------------------------------
// 4. Pre-projection guard: frozen capability, queued new image vs old-image text follow-up
// -----------------------------------------------------------------------------
{
  const server = new RecordingServer()
  const { reader, state } = makeReader()
  let resolveCalls = 0
  let readerAccesses = 0
  const catalog = {
    resolve: (provider, model) => {
      resolveCalls += 1
      return { provider, id: model, name: model, inputModalities: model === 'text-model' ? ['text'] : ['text', 'image'] }
    },
    current: () => [],
  }
  const adapter = makeAdapter(server, {
    reader, catalog,
    runtimeExtra: { imageReader: () => { readerAccesses += 1; return reader } },
  })
  const pendingQueued = [
    userWith(imageBlock(REF_A)), assistant('seen'),
    userWith(imageBlock(REF_B), textBlock('queued image')),
  ]
  const oldImageFollowup = [userWith(imageBlock(REF_A)), assistant('seen'), user('follow-up')]
  const textOnly = [user('plain text')]
  check(typeof adapter.preflightRawRequest === 'function', 'adapter exposes the pre-projection guard')
  if (typeof adapter.preflightRawRequest === 'function') {
    const signal = new AbortController().signal
    const prepared = await adapter.prepareCall('codex-cli-chat', 'text-model', signal)
    const beforeResolve = resolveCalls
    const queuedRefusal = adapter.preflightRawRequest({ provider: 'codex-cli-chat', model: 'text-model', messages: pendingQueued, signal })
    check(queuedRefusal?.code === 'MODEL_UNSUPPORTED' && /does not accept image input/.test(String(queuedRefusal?.message)),
      'queued new image after switch to text-only is refused before projection', `-> ${queuedRefusal?.code ?? 'no error'}`)
    check(resolveCalls === beforeResolve, 'queued-image guard uses prepared capability without extra catalog resolve')
    const oldAllowed = adapter.preflightRawRequest({ provider: 'codex-cli-chat', model: 'text-model', messages: oldImageFollowup, signal })
    check(oldAllowed === undefined, 'old-image pure-text follow-up is allowed before projection')
    const visionSignal = new AbortController().signal
    await adapter.prepareCall('codex-cli-chat', 'gpt-image', visionSignal)
    const visionAllowed = adapter.preflightRawRequest({ provider: 'codex-cli-chat', model: 'gpt-image', messages: pendingQueued, signal: visionSignal })
    check(visionAllowed === undefined, 'queued new image remains allowed for an image-capable prepared model')
    const beforeTextResolve = resolveCalls
    const beforeReaderAccesses = readerAccesses
    const textAllowed = adapter.preflightRawRequest({ provider: 'codex-cli-chat', model: 'text-model', messages: textOnly, signal })
    check(textAllowed === undefined && resolveCalls === beforeTextResolve && readerAccesses === beforeReaderAccesses,
      'pure-text preflight performs no catalog or attachment lookup')
    const auxRefusal = adapter.preflightRawRequest({ provider: 'codex-cli-chat', model: 'text-model', messages: [userWith(imageBlock(REF_A), textBlock('helper'))], signal, purpose: 'compaction' })
    check(auxRefusal?.code === 'INVALID_REQUEST' && /auxiliary requests/.test(String(auxRefusal?.message)),
      'auxiliary image request is refused before host projection')
  }
  check(state.reads.length === 0 && server.calls.length === 0, 'preflight guard performs no image reads and no RPC')
}

console.log(`v033 image dispatch: ${passed} PASS, ${failed} FAIL`)
process.exitCode = failed === 0 ? 0 : 1
