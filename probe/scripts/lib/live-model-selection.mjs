/** Pure bounded catalogue selection and real-dispatch budget helpers for live probes (F4b). */
export const MAX_CATALOG_PAGES = 20
export class ModelSelectionError extends Error { constructor(message) { super(message); this.name = 'ModelSelectionError'; this.code = 'MODEL_SELECTION' } }

export async function readCatalogPages(fetchPage, { maxPages = MAX_CATALOG_PAGES, budgetMs = 6000 } = {}) {
  if (typeof fetchPage !== 'function') throw new ModelSelectionError('model/list page fetcher is required')
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > MAX_CATALOG_PAGES) throw new ModelSelectionError(`page cap must be 1..${MAX_CATALOG_PAGES}`)
  if (!Number.isSafeInteger(budgetMs) || budgetMs < 1) throw new ModelSelectionError('selection time budget must be a positive safe integer in milliseconds')
  const deadline = Date.now() + budgetMs; const pages = []; const rows = []; const cursors = new Set(); let cursor
  for (let page = 0; page < maxPages; page += 1) {
    if (page > 0) {
      if (typeof cursor !== 'string' || cursor.trim().length === 0) throw new ModelSelectionError('incomplete catalogue: previous page did not end with explicit nextCursor:null')
      if (cursors.has(cursor)) throw new ModelSelectionError(`catalogue cursor cycle: ${cursor}`)
      cursors.add(cursor)
    }
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) throw new ModelSelectionError('catalogue selection exceeded its shared time budget')
    const response = await fetchPage(cursor, { remainingMs, deadline })
    if (Date.now() >= deadline) throw new ModelSelectionError('catalogue selection exceeded its shared time budget')
    if (response === null || typeof response !== 'object' || !Array.isArray(response.data)) throw new ModelSelectionError('malformed model/list page (data must be an array)')
    pages.push({ cursor, response }); rows.push(...response.data)
    const next = response.nextCursor
    if (next === null) return { pages, rows, pageCount: pages.length, complete: true, nextCursor: null }
    if (typeof next !== 'string' || next.trim().length === 0) throw new ModelSelectionError('malformed or blank/missing nextCursor (completion requires explicit null)')
    cursor = next
  }
  throw new ModelSelectionError(`catalogue exceeded ${maxPages} pages; selection is incomplete`)
}

export async function selectApprovedModel(fetchPage, { model, effort, maxPages = MAX_CATALOG_PAGES, budgetMs = 6000 } = {}) {
  if (typeof model !== 'string' || model.length === 0) throw new ModelSelectionError('approved model id is required')
  if (typeof effort !== 'string' || effort.length === 0) throw new ModelSelectionError('approved reasoning effort is required')
  const { rows } = await readCatalogPages(fetchPage, { maxPages, budgetMs })
  let selected; const seenModels = new Map()
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || typeof row.id !== 'string' || row.id.trim().length === 0 || typeof row.model !== 'string' || row.model.trim().length === 0 || typeof row.displayName !== 'string' || row.displayName.trim().length === 0 || typeof row.hidden !== 'boolean' || typeof row.defaultReasoningEffort !== 'string' || row.defaultReasoningEffort.trim().length === 0 || !Array.isArray(row.supportedReasoningEfforts)) throw new ModelSelectionError('malformed model/list row (id/model/displayName/defaultReasoningEffort/supportedReasoningEfforts required)')
    const efforts = row.supportedReasoningEfforts.map(item => item?.reasoningEffort)
    if (efforts.some(value => typeof value !== 'string' || value.trim().length === 0) || new Set(efforts).size !== efforts.length) throw new ModelSelectionError('malformed supportedReasoningEfforts row')
    if (!efforts.includes(row.defaultReasoningEffort)) throw new ModelSelectionError(`defaultReasoningEffort ${row.defaultReasoningEffort} is not in supportedReasoningEfforts`)
    const canonical = JSON.stringify({ id: row.id, model: row.model, displayName: row.displayName, hidden: row.hidden, efforts, defaultReasoningEffort: row.defaultReasoningEffort })
    if (seenModels.has(row.model) && seenModels.get(row.model) !== canonical) throw new ModelSelectionError(`conflicting duplicate model rows for execution key ${row.model}`)
    seenModels.set(row.model, canonical)
    if (row.model === model) {
      if (row.hidden !== false) throw new ModelSelectionError(`approved model ${model} is hidden; refusing execution`)
      if (!efforts.includes(effort)) throw new ModelSelectionError(`approved effort ${effort} is not supported by model ${model}`)
      selected = { id: row.id, model: row.model, effort }
    }
  }
  if (selected === undefined) throw new ModelSelectionError(`approved model ${model} with effort ${effort} is not available in the complete catalogue`)
  return selected
}

/** Auto-select the first explicitly visible, well-formed model with a valid default effort after full pagination. */
export function selectFirstVisibleModel(rows) {
  if (!Array.isArray(rows)) throw new ModelSelectionError('catalogue rows must be an array')
  const seen = new Map()
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || typeof row.id !== 'string' || row.id.trim().length === 0 || typeof row.model !== 'string' || row.model.trim().length === 0 || typeof row.displayName !== 'string' || row.displayName.trim().length === 0 || typeof row.hidden !== 'boolean' || !Array.isArray(row.supportedReasoningEfforts)) throw new ModelSelectionError('malformed model/list row')
    const efforts = row.supportedReasoningEfforts.map(item => item?.reasoningEffort)
    if (efforts.some(x => typeof x !== 'string' || x.trim().length === 0)) throw new ModelSelectionError('malformed supportedReasoningEfforts row')
    const defaultValid = efforts.length === 0 ? (row.defaultReasoningEffort === undefined || row.defaultReasoningEffort === null || row.defaultReasoningEffort === '') : (typeof row.defaultReasoningEffort === 'string' && efforts.includes(row.defaultReasoningEffort))
    if (!defaultValid) throw new ModelSelectionError('defaultReasoningEffort is inconsistent with supportedReasoningEfforts')
    const canonical = JSON.stringify({ id: row.id, model: row.model, displayName: row.displayName, hidden: row.hidden, efforts, defaultReasoningEffort: row.defaultReasoningEffort ?? null })
    if (seen.has(row.model) && seen.get(row.model) !== canonical) throw new ModelSelectionError(`conflicting duplicate model rows for execution key ${row.model}`)
    seen.set(row.model, canonical)
  }
  for (const row of rows) if (row.model === undefined) continue
  const picked = rows.find(row => row.hidden === false)
  if (picked === undefined) throw new ModelSelectionError('complete catalogue has no visible model')
  const defaultEffort = Array.isArray(picked.supportedReasoningEfforts) && picked.supportedReasoningEfforts.length > 0 ? picked.defaultReasoningEffort : undefined
  return { id: picked.id, model: picked.model, name: picked.displayName, effort: defaultEffort }
}

/** Budget counts actual turn/start dispatches only; refusal never consumes quota. */
export class TurnBudget {
  constructor(limit) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new ModelSelectionError('turn budget must be a positive safe integer')
    this.limit = limit; this.dispatched = 0
  }
  get remaining() { return this.limit - this.dispatched }
  canDispatch() { return this.dispatched < this.limit }
  /** Call immediately before writing a real turn/start RPC (not on listing, handshake, retries or cancellations). */
  consumeDispatch() {
    if (!this.canDispatch()) throw new ModelSelectionError(`turn budget exhausted (${this.dispatched}/${this.limit} real turn/start dispatches)`)
    this.dispatched += 1; return this.dispatched
  }
}

/** Shared production-request wrapper used by the live runner and its transport-negative tests. */
export function guardTurnRequests(server, budget) {
  const rawRequest = server.request.bind(server)
  const rawDetached = typeof server.requestDetached === 'function' ? server.requestDetached.bind(server) : undefined
  // Ordinary and detached turn/start share one pre-dispatch guard. A nested call
  // made while an outer guarded dispatch is running belongs to that same dispatch
  // and must not consume the budget twice.
  let dispatching = 0
  const beforeDispatch = method => {
    if (method !== 'turn/start' || dispatching > 0) return false
    budget.consumeDispatch()
    return true
  }
  server.request = (method, params, signal, remaining) => {
    let owner
    try { owner = beforeDispatch(method) } catch (error) { return Promise.reject(error) }
    if (owner) dispatching += 1
    try {
      return rawRequest(method, params, signal, remaining)
    } catch (error) {
      return Promise.reject(error)
    } finally {
      if (owner) dispatching -= 1
    }
  }
  if (rawDetached !== undefined) {
    server.requestDetached = (method, params, signal) => {
      const owner = beforeDispatch(method)
      if (owner) dispatching += 1
      try {
        return rawDetached(method, params, signal)
      } finally {
        if (owner) dispatching -= 1
      }
    }
  }
  return server
}
