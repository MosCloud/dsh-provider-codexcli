#!/usr/bin/env node
// Offline protocol spike for the v0.1.1 thread-placement contract.
//
// This probe does not import the production adapter and never starts Codex.
// It exercises the committed v0.178 schema and a deterministic in-memory
// app-server model so the implementation contract is tested before Step 3.
import {
  validateRequest, validateResponse,
} from '../../scripts/lib/codex-schema.mjs'

let failures = 0
function check(ok, label, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

const clone = value => JSON.parse(JSON.stringify(value))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

class FakeProtocolServer {
  constructor() {
    this.sections = [
      { id: 'sec-personal', name: 'Personal', appearance: null },
      { id: 'sec-dsh', name: 'DSH', appearance: null },
      { id: 'sec-history', name: 'DSH · 历史', appearance: null },
    ]
    this.sectionSeq = 0
    this.threadSeq = 0
    this.problems = []
    this.noopMove = false
    this.lateMove = undefined
    this.lateCreate = undefined
    this.threads = new Map()
    this.turns = new Map()
  }

  section(name) {
    return this.sections.find(entry => entry.name === name) ?? null
  }

  addThread(id, {
    section = null, archived = false, ephemeral = false,
    status = { type: 'idle' }, sourceKind = 'appServer', createdAt = 1,
  } = {}) {
    const thread = {
      id,
      archived,
      sourceKind,
      createdAt,
      internalSection: section,
      public: {
        id,
        cliVersion: '0.180.0',
        createdAt,
        updatedAt: createdAt,
        cwd: '/tmp/v011-contract',
        ephemeral,
        modelProvider: 'openai',
        preview: '',
        projectId: null,
        sessionId: `session-${id}`,
        source: 'appServer',
        status,
        turns: [],
        section,
        sectionEnteredAt: section === null ? null : createdAt,
      },
    }
    this.threads.set(id, thread)
    return thread
  }

  response(method, value) {
    const invalid = validateResponse(method, value)
    if (invalid.length > 0) this.problems.push(`${method} response: ${invalid.join('; ')}`)
    return clone(value)
  }

  async request(method, params) {
    const invalid = validateRequest(method, params)
    if (invalid.length > 0) {
      this.problems.push(`${method} request: ${invalid.join('; ')}`)
      throw new Error(`invalid request ${method}: ${invalid.join('; ')}`)
    }
    if (method === 'threadSection/list') {
      const offset = params.cursor === undefined || params.cursor === null
        ? 0
        : Number(String(params.cursor).replace('section:', ''))
      const limit = params.limit ?? 1
      const data = this.sections.slice(offset, offset + limit).map(section => ({ ...section }))
      const next = offset + data.length
      return this.response(method, {
        data,
        nextCursor: next < this.sections.length ? `section:${next}` : null,
      })
    }
    if (method === 'threadSection/create') {
      const apply = () => {
        this.sectionSeq += 1
        const created = { id: `sec-new-${this.sectionSeq}`, name: params.name, appearance: null }
        this.sections.push(created)
        return created
      }
      if (this.lateCreate?.name === params.name) {
        const plan = this.lateCreate
        this.lateCreate = undefined
        setTimeout(apply, plan.applyDelayMs)
        await sleep(plan.responseDelayMs)
        return this.response(method, { section: { id: 'sec-delayed-unused', name: params.name, appearance: null } })
      }
      return this.response(method, { section: apply() })
    }
    if (method === 'thread/section/move') {
      const apply = () => {
        const thread = this.threads.get(params.threadId)
        if (thread === undefined) return false
        if (params.sectionId !== null) {
          const target = this.sections.find(section => section.id === params.sectionId)
          if (target === undefined) return false
          thread.internalSection = { ...target }
        } else {
          thread.internalSection = null
        }
        thread.public.section = thread.internalSection
        return true
      }
      if (this.lateMove?.threadId === params.threadId) {
        const plan = this.lateMove
        this.lateMove = undefined
        setTimeout(apply, plan.applyDelayMs)
        await sleep(plan.responseDelayMs)
        return this.response(method, {})
      }
      if (!this.noopMove && !apply()) throw new Error('move target missing')
      return this.response(method, {})
    }
    if (method === 'thread/list') {
      let rows = [...this.threads.values()]
      const wantArchived = params.archived === true
      rows = rows.filter(thread => thread.archived === wantArchived)
      if (params.includedThreadIds !== undefined && params.includedThreadIds !== null) {
        const allowed = new Set(params.includedThreadIds)
        rows = rows.filter(thread => allowed.has(thread.id))
      }
      if (Array.isArray(params.sourceKinds) && params.sourceKinds.length > 0) {
        const allowed = new Set(params.sourceKinds)
        rows = rows.filter(thread => allowed.has(thread.sourceKind))
      } else {
        const interactive = new Set(['cli', 'vscode', 'exec', 'appServer'])
        rows = rows.filter(thread => interactive.has(thread.sourceKind))
      }
      if (Object.hasOwn(params, 'sectionId')) {
        if (params.sectionId === null) rows = rows.filter(thread => thread.internalSection === null)
        else rows = rows.filter(thread => thread.internalSection?.id === params.sectionId)
      }
      if (params.sortDirection === 'desc') rows.reverse()
      const offset = params.cursor === undefined || params.cursor === null
        ? 0
        : Number(String(params.cursor).replace('thread:', ''))
      const limit = params.limit ?? 10
      const page = rows.slice(offset, offset + limit)
      const next = offset + page.length
      return this.response(method, {
        data: page.map(thread => clone(thread.public)),
        nextCursor: next < rows.length ? `thread:${next}` : null,
        backwardsCursor: null,
      })
    }
    if (method === 'thread/read') {
      const thread = this.threads.get(params.threadId)
      if (thread === undefined) throw new Error(`thread not found: ${params.threadId}`)
      return this.response(method, { thread: clone(thread.public) })
    }
    if (method === 'thread/turns/list') {
      const thread = this.threads.get(params.threadId)
      if (thread === undefined) throw new Error(`thread not found: ${params.threadId}`)
      let items = [...(this.turns.get(params.threadId) ?? [])]
      if (params.sortDirection !== 'asc') items.reverse()
      const offset = params.cursor === undefined || params.cursor === null
        ? 0
        : Number(String(params.cursor).replace('turn:', ''))
      const limit = params.limit ?? 20
      const page = items.slice(offset, offset + limit).map(item => ({ ...item, items: [] }))
      const next = offset + page.length
      return this.response(method, {
        data: page,
        nextCursor: next < items.length ? `turn:${next}` : null,
        backwardsCursor: null,
      })
    }
    throw new Error(`unexpected method ${method}`)
  }
}

async function call(server, method, params, timeoutMs = 1_000) {
  let timer
  try {
    return await Promise.race([
      server.request(method, params),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })), timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function listAll(server, method, params = {}) {
  const rows = []
  let cursor = null
  for (let guard = 0; guard < 100; guard += 1) {
    const result = await call(server, method, cursor === null ? params : { ...params, cursor })
    rows.push(...result.data)
    if (result.nextCursor === null || result.nextCursor === undefined) return rows
    cursor = result.nextCursor
  }
  throw new Error(`${method}: cursor loop`)
}

async function listThreadById(server, threadId, extra = {}) {
  return await call(server, 'thread/list', {
    includedThreadIds: [threadId], archived: false, limit: 10, ...extra,
  })
}

function makeSectionResolver(server) {
  const cache = new Map()
  const inflight = new Map()
  const creates = []
  const resolve = async name => {
    if (cache.has(name)) return { kind: 'resolved', id: cache.get(name) }
    if (inflight.has(name)) return await inflight.get(name)
    const pending = (async () => {
      const all = await listAll(server, 'threadSection/list', { limit: 1 })
      const matches = all.filter(section => section.name === name)
      if (matches.length > 1) return { kind: 'ambiguous', ids: matches.map(section => section.id) }
      if (matches.length === 1) {
        cache.set(name, matches[0].id)
        return { kind: 'resolved', id: matches[0].id }
      }
      creates.push(name)
      const created = await call(server, 'threadSection/create', { name })
      const id = created.section.id
      cache.set(name, id)
      return { kind: 'resolved', id }
    })()
    inflight.set(name, pending)
    try { return await pending } finally { inflight.delete(name) }
  }
  return { resolve, creates }
}

const server = new FakeProtocolServer()
server.addThread('t-stage', { createdAt: 1 })
server.addThread('t-old', { section: server.section('DSH'), createdAt: 2 })
server.addThread('t-active', {
  section: server.section('DSH'), status: { type: 'active', activeFlags: [] },
  ephemeral: true, createdAt: 3,
})
server.addThread('t-archived', { section: server.section('DSH'), archived: true, createdAt: 4 })
server.turns.set('t-active', [
  { id: 'turn-old', status: 'completed' },
  { id: 'turn-new', status: 'inProgress' },
])
server.turns.set('t-old', [{ id: 'turn-complete', status: 'completed' }])

// 1. Section pagination and ownership lookup.
{
  const pages = []
  let cursor = null
  for (let count = 0; count < 10; count += 1) {
    const page = await call(server, 'threadSection/list', { limit: 1, ...(cursor === null ? {} : { cursor }) })
    pages.push(page.data.map(section => section.name))
    if (page.nextCursor === null) break
    cursor = page.nextCursor
  }
  const flattened = pages.flat()
  check(JSON.stringify(flattened) === JSON.stringify(['Personal', 'DSH', 'DSH · 历史']),
    'threadSection/list follows nextCursor across all pages', JSON.stringify(pages))
  const all = await listAll(server, 'threadSection/list', { limit: 1 })
  check(all.some(section => section.id === 'sec-history' && section.name === 'DSH · 历史'),
    'the history section on a later page is found by id/name')

  server.sections.push({ id: 'sec-dup', name: 'DSH', appearance: null })
  const ambiguity = await listAll(server, 'threadSection/list', { limit: 1 })
  check(ambiguity.filter(section => section.name === 'DSH').length === 2,
    'duplicate names are observable and must stay ambiguous')
  server.sections.pop()
}

// 2. Non-idempotent create plus shared single-flight lookup.
{
  const resolver = makeSectionResolver(server)
  const existing = await resolver.resolve('DSH')
  check(existing.kind === 'resolved' && existing.id === 'sec-dsh' && resolver.creates.length === 0,
    'an existing name resolves without create', JSON.stringify(existing))
  const [a, b] = await Promise.all([resolver.resolve('SingleFlight'), resolver.resolve('SingleFlight')])
  check(a.kind === 'resolved' && b.kind === 'resolved' && a.id === b.id
    && resolver.creates.filter(name => name === 'SingleFlight').length === 1
    && server.sections.filter(section => section.name === 'SingleFlight').length === 1,
  'concurrent first use creates one same-name section', JSON.stringify({ a, b, creates: resolver.creates }))

  const before = server.sections.filter(section => section.name === 'NonIdempotent').length
  const first = await call(server, 'threadSection/create', { name: 'NonIdempotent' })
  const second = await call(server, 'threadSection/create', { name: 'NonIdempotent' })
  check(before === 0 && first.section.id !== second.section.id
    && server.sections.filter(section => section.name === 'NonIdempotent').length === 2,
  'threadSection/create is not idempotent; callers must serialize and read back')

  const ambiguityServer = new FakeProtocolServer()
  ambiguityServer.sections.push({ id: 'sec-dup', name: 'DSH', appearance: null })
  const ambiguousResolver = makeSectionResolver(ambiguityServer)
  const ambiguous = await ambiguousResolver.resolve('DSH')
  check(ambiguous.kind === 'ambiguous' && ambiguous.ids.length === 2 && ambiguousResolver.creates.length === 0,
    'duplicate names return ambiguity without creating another group', JSON.stringify(ambiguous))
}

// 3. Move is accepted without a useful response body; membership needs readback.
{
  const moved = await call(server, 'thread/section/move', { threadId: 't-stage', sectionId: 'sec-history' })
  const read = await listThreadById(server, 't-stage')
  check(JSON.stringify(moved) === '{}' && read.data.length === 1
    && read.data[0].section?.id === 'sec-history' && read.data[0].ephemeral === false,
  'move to the history section is confirmed by thread/list, not by the {} response')
  await call(server, 'thread/section/move', { threadId: 't-stage', sectionId: null })
  const nullRead = await listThreadById(server, 't-stage', { sectionId: null })
  const readMeta = await call(server, 'thread/read', { threadId: 't-stage', includeTurns: false })
  check(nullRead.data.length === 1 && nullRead.data[0].section === null && readMeta.thread.section === null,
    'sectionId:null removes grouping and is distinguishable from an omitted filter')
  await call(server, 'thread/section/move', { threadId: 't-stage', sectionId: 'sec-dsh' })
  server.noopMove = true
  const ack = await call(server, 'thread/section/move', { threadId: 't-stage', sectionId: 'sec-history' })
  const stale = await listThreadById(server, 't-stage')
  server.noopMove = false
  check(JSON.stringify(ack) === '{}' && stale.data[0].section?.id === 'sec-dsh',
    'a {} move response alone does not prove the section changed')
}

// 4. Thread list filters, including exact IDs, archives and unfiled threads.
{
  const archived = await listThreadById(server, 't-archived', { archived: true })
  const notArchived = await listThreadById(server, 't-archived', { archived: false })
  check(archived.data.length === 1 && archived.data[0].id === 't-archived' && notArchived.data.length === 0,
    'archived:true finds the archived row while archived:false excludes it')
  const only = await call(server, 'thread/list', {
    includedThreadIds: ['t-active'], archived: false, sectionId: 'sec-dsh', limit: 1,
  })
  const unlisted = await call(server, 'thread/list', {
    includedThreadIds: [], archived: false, sectionId: 'sec-dsh', limit: 1,
  })
  check(only.data.length === 1 && only.data[0].id === 't-active' && unlisted.data.length === 0,
    'includedThreadIds restricts to exact ids and an empty list matches nothing')
  const unfiled = await call(server, 'thread/list', {
    includedThreadIds: ['t-stage'], archived: false, sectionId: null, limit: 10,
  })
  const stagedInHistory = await call(server, 'thread/list', {
    includedThreadIds: ['t-stage'], archived: false, sectionId: 'sec-history', limit: 10,
  })
  check(unfiled.data.length === 0 && stagedInHistory.data.length === 0
    && server.threads.get('t-stage').internalSection?.id === 'sec-dsh',
  'sectionId filters by exact membership; a thread absent from that section is not moved')
  const allSections = await call(server, 'thread/list', { archived: false, limit: 2 })
  const rest = allSections.nextCursor === null
    ? []
    : await call(server, 'thread/list', { archived: false, limit: 2, cursor: allSections.nextCursor })
  const ids = [...allSections.data, ...rest.data].map(thread => thread.id)
  check(ids.includes('t-stage') && ids.includes('t-active') && !ids.includes('t-archived')
    && new Set(ids).size === ids.length,
  'thread/list pagination yields each matching row once', JSON.stringify(ids))
  const read = await call(server, 'thread/read', { threadId: 't-active', includeTurns: false })
  check(read.thread.ephemeral === true && read.thread.status.type === 'active'
    && Array.isArray(read.thread.status.activeFlags),
  'thread/read reports ephemeral and active thread status without turns')
}

// 5. Latest-turn ownership/status and turn pagination.
{
  const first = await call(server, 'thread/turns/list', {
    threadId: 't-active', limit: 1, sortDirection: 'desc',
  })
  const second = await call(server, 'thread/turns/list', {
    threadId: 't-active', limit: 1, sortDirection: 'desc', cursor: first.nextCursor,
  })
  check(first.data[0]?.id === 'turn-new' && first.data[0]?.status === 'inProgress'
    && first.nextCursor !== null && second.data[0]?.id === 'turn-old'
    && second.data[0]?.status === 'completed' && second.nextCursor === null,
  'thread/turns/list pages prefer latest first and preserve turn id/status')
  const oldThread = await call(server, 'thread/turns/list', {
    threadId: 't-old', limit: 1, sortDirection: 'desc',
  })
  check(oldThread.data[0]?.id === 'turn-complete' && oldThread.data[0]?.status === 'completed',
    'the recorded old thread has exactly its completed turn (eligible only after new promotion)')
}

// 6. Timeout is not proof that a late mutation will not apply.
{
  server.lateMove = {
    threadId: 't-stage', applyDelayMs: 12, responseDelayMs: 35,
  }
  let timeoutCode
  try {
    await call(server, 'thread/section/move', { threadId: 't-stage', sectionId: 'sec-history' }, 5)
  } catch (error) { timeoutCode = error.code }
  const immediately = await listThreadById(server, 't-stage')
  await sleep(40)
  const late = await listThreadById(server, 't-stage')
  check(timeoutCode === 'TIMEOUT' && immediately.data[0].section?.id === 'sec-dsh'
    && late.data[0].section?.id === 'sec-history',
  'a timed-out move can apply after an initial readback; carry an uncertainty fence, not notApplied')

  server.lateCreate = { name: 'DelayedGroup', applyDelayMs: 12, responseDelayMs: 35 }
  let createTimeout
  try {
    await call(server, 'threadSection/create', { name: 'DelayedGroup' }, 5)
  } catch (error) { createTimeout = error.code }
  const beforeApply = (await listAll(server, 'threadSection/list', { limit: 1 }))
    .filter(section => section.name === 'DelayedGroup').length
  await sleep(25)
  const afterApply = (await listAll(server, 'threadSection/list', { limit: 1 }))
    .filter(section => section.name === 'DelayedGroup').length
  check(createTimeout === 'TIMEOUT' && beforeApply === 0 && afterApply === 1,
    'a timed-out create may appear later; never immediately create again by name')
}

check(server.problems.length === 0, 'every request and response satisfies the committed v0.178 schema',
  server.problems.join('\n'))
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exitCode = failures === 0 ? 0 : 1
