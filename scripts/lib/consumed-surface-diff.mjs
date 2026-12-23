/** Candidate vs baseline consumed protocol surface classification (U1a audit). */
import { isDeepStrictEqual } from 'node:util'
import { REVERSE_METHODS, REVERSE_RESPONSE_SCHEMAS, REQUEST_SCHEMAS, RESPONSE_SCHEMAS, NOTIFICATION_SCHEMAS } from './codex-schema.mjs'

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const CONSUMED_METHOD_ROOTS = Object.freeze({
  ClientRequest: new Set(Object.keys(REQUEST_SCHEMAS)),
  ServerNotification: new Set(Object.keys(NOTIFICATION_SCHEMAS)),
})
/** Canonicalize object key order while preserving array order. */
export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (!isObject(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]))
}
/** Strip only schema annotation `description` string members; never business `properties.description`. */
export function stripSchemaDescriptions(value) {
  if (Array.isArray(value)) return value.map(stripSchemaDescriptions)
  if (!isObject(value)) return value
  const out = {}
  for (const [key, child] of Object.entries(value)) {
    if (key === 'description' && typeof child === 'string') continue
    if ((key === 'properties' || key === 'patternProperties' || key === '$defs') && isObject(child)) {
      out[key] = Object.fromEntries(Object.entries(child).map(([name, schema]) => [name, stripSchemaDescriptions(schema)]))
      continue
    }
    if (key === 'definitions' && isObject(child)) {
      out[key] = Object.fromEntries(Object.entries(child).map(([name, schema]) => [name, stripSchemaDescriptions(schema)]))
      continue
    }
    if (key === 'default' || key === 'const' || key === 'enum' || key === 'examples') { out[key] = child; continue }
    out[key] = stripSchemaDescriptions(child)
  }
  return out
}
function collectDescriptionPaths(before, after, path, out) {
  if (isObject(before) && isObject(after)) {
    if ((typeof before.description === 'string' || typeof after.description === 'string') && before.description !== after.description) out.push(`${path}.description`)
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    for (const key of keys) {
      if (key === 'description' || key === 'default' || key === 'const' || key === 'enum' || key === 'examples') continue
      collectDescriptionPaths(before[key], after[key], `${path}.${key}`, out)
    }
  } else if (Array.isArray(before) && Array.isArray(after)) {
    for (let i = 0; i < Math.min(before.length, after.length); i += 1) collectDescriptionPaths(before[i], after[i], `${path}[${i}]`, out)
  }
}
export function collectLocalRefs(node, out = new Set()) {
  if (Array.isArray(node)) { for (const child of node) collectLocalRefs(child, out); return out }
  if (!isObject(node)) return out
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) out.add(node.$ref)
  for (const value of Object.values(node)) collectLocalRefs(value, out)
  return out
}
export function resolveJsonPointer(doc, pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('#/')) return undefined
  let cur = doc
  for (const raw of pointer.slice(2).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, key)) return undefined
    cur = cur[key]
  }
  return cur
}
function methodBranchList(schemaRoot) {
  const out = []
  const list = schemaRoot?.oneOf ?? schemaRoot?.anyOf ?? []
  for (const branch of Array.isArray(list) ? list : []) {
    const values = branch?.properties?.method?.enum
    for (const name of Array.isArray(values) ? values : []) out.push({ method: name, branch })
  }
  return out
}
function classifyMethodBranches(entries, unused, label, beforeRoot, afterRoot, consumedMethods, knownRoot = false) {
  const bb = methodBranchList(beforeRoot), ab = methodBranchList(afterRoot)
  const count = list => { const m = new Map(); for (const e of list) m.set(e.method, (m.get(e.method) ?? 0) + 1); return m }
  const bc = count(bb), ac = count(ab)
  const consumed = new Set(consumedMethods)
  for (const [method, n] of ac) if (n > 1) {
    if (!knownRoot || consumed.has(method)) entries.push({ level: 'FAIL', id: `${label}.branch.duplicate:${method}` })
    else unused.push(`${label}.branch.unused-duplicate:${method}`)
  }
  const beforeBy = new Map(bb.map(e => [e.method, e.branch])), afterBy = new Map(ab.map(e => [e.method, e.branch]))
  if (knownRoot) {
    for (const m of consumed) if (!afterBy.has(m)) entries.push({ level: 'FAIL', id: `${label}.branch.removed-or-renamed:${m}` })
    for (const m of beforeBy.keys()) if (afterBy.has(m) && consumed.has(m) && bc.get(m) === 1 && ac.get(m) === 1) for (const change of classifyStructuralChange(beforeBy.get(m), afterBy.get(m), `${label}.branch.${m}`)) entries.push(change)
    for (const m of afterBy.keys()) if (!beforeBy.has(m)) {
      if (consumed.has(m)) entries.push({ level: 'REVIEW', id: `${label}.branch.added:${m}` })
      else unused.push(`${label}.branch.unused-added:${m}`)
    }
    for (const m of beforeBy.keys()) if (!afterBy.has(m) && !consumed.has(m)) unused.push(`${label}.branch.unused-removed:${m}`)
    for (const m of beforeBy.keys()) if (afterBy.has(m) && !consumed.has(m) && bc.get(m) === 1 && ac.get(m) === 1 && !isDeepStrictEqual(canonicalize(stripSchemaDescriptions(beforeBy.get(m))), canonicalize(stripSchemaDescriptions(afterBy.get(m))))) unused.push(`${label}.branch.unused-changed:${m}`)
  } else {
    for (const m of beforeBy.keys()) if (!afterBy.has(m) && consumed.has(m)) entries.push({ level: 'FAIL', id: `${label}.branch.removed-or-renamed:${m}` })
    for (const m of afterBy.keys()) if (!beforeBy.has(m)) entries.push({ level: 'REVIEW', id: `${label}.branch.added:${m}` })
    for (const m of beforeBy.keys()) if (afterBy.has(m) && bc.get(m) === 1 && ac.get(m) === 1) for (const change of classifyStructuralChange(beforeBy.get(m), afterBy.get(m), `${label}.branch.${m}`)) entries.push(change)
  }
}

function filterMethodUnion(root, consumed) {
  if (!isObject(root)) return root
  for (const key of ['oneOf', 'anyOf']) if (Array.isArray(root[key])) {
    const branches = root[key].filter(branch => (branch?.properties?.method?.enum ?? []).some(method => consumed.has(method)))
    return { ...root, [key]: branches }
  }
  return root
}
function filterDefinitionsForConsumedRoots(definitions, requests, notifications) {
  if (!isObject(definitions)) return definitions
  const out = { ...definitions }
  if (isObject(definitions.ClientRequest)) out.ClientRequest = filterMethodUnion(definitions.ClientRequest, requests)
  if (isObject(definitions.ServerNotification)) out.ServerNotification = filterMethodUnion(definitions.ServerNotification, notifications)
  if (isObject(definitions.v2)) out.v2 = filterDefinitionsForConsumedRoots(definitions.v2, requests, notifications)
  return out
}
function filterKnownRootSurface(surface) {
  const requests = CONSUMED_METHOD_ROOTS.ClientRequest
  const notifications = CONSUMED_METHOD_ROOTS.ServerNotification
  const out = { ...surface }
  if (isObject(surface.full)) out.full = { ...surface.full, definitions: filterDefinitionsForConsumedRoots(surface.full.definitions, requests, notifications) }
  if (isObject(surface.v2)) out.v2 = { ...surface.v2, definitions: filterDefinitionsForConsumedRoots(surface.v2.definitions, requests, notifications) }
  if (isObject(surface.clientRequest)) out.clientRequest = filterMethodUnion(surface.clientRequest, requests)
  if (isObject(surface.serverNotification)) out.serverNotification = filterMethodUnion(surface.serverNotification, notifications)
  return out
}
/** Recursive structural classification; any uncertainty (REVIEW) is safer than silent pass. */
export function classifyStructuralChange(before, after, path = '#') {
  const items = []
  const add = (level, id) => items.push({ level, id })
  const b = stripSchemaDescriptions(before), a = stripSchemaDescriptions(after)
  if (isDeepStrictEqual(canonicalize(b), canonicalize(a))) return items
  if (!isObject(b) || !isObject(a)) { add('FAIL', `${path}:type-or-shape-changed`); return items }
  if (Array.isArray(b.required) || Array.isArray(a.required)) {
    const br = new Set(Array.isArray(b.required) ? b.required : []), ar = new Set(Array.isArray(a.required) ? a.required : [])
    for (const key of br) if (!ar.has(key)) add('FAIL', `${path}.required.removed:${key}`)
    for (const key of ar) if (!br.has(key)) add('FAIL', `${path}.required.added:${key}`)
  }
  if (b.$ref !== a.$ref && (b.$ref !== undefined || a.$ref !== undefined)) add('REVIEW', `${path}.$ref.changed`)
  if (b.type !== a.type && (b.type !== undefined || a.type !== undefined)) add('FAIL', `${path}.type.changed`)
  if (Array.isArray(b.enum) && Array.isArray(a.enum)) {
    const bv = new Set(b.enum.map(v => JSON.stringify(v))), av = new Set(a.enum.map(v => JSON.stringify(v)))
    for (const v of bv) if (!av.has(v)) add('FAIL', `${path}.enum.removed:${v}`)
    for (const v of av) if (!bv.has(v)) add('REVIEW', `${path}.enum.added:${v}`)
    if (items.length === 0 && !isDeepStrictEqual(b.enum, a.enum)) add('REVIEW', `${path}.enum.reordered-or-other`)
  } else if (b.enum !== undefined || a.enum !== undefined) add('FAIL', `${path}.enum.shape.changed`)
  if (isObject(b.properties) || isObject(a.properties)) {
    const bp = isObject(b.properties) ? b.properties : {}, ap = isObject(a.properties) ? a.properties : {}
    for (const key of Object.keys(bp)) if (!Object.hasOwn(ap, key)) add('FAIL', `${path}.property.removed:${key}`)
    for (const key of Object.keys(ap)) {
      if (!Object.hasOwn(bp, key)) { add(Array.isArray(a.required) && a.required.includes(key) ? 'FAIL' : 'REVIEW', `${path}.property.added:${key}`); continue }
      items.push(...classifyStructuralChange(bp[key], ap[key], `${path}.property.${key}`))
    }
  }
  for (const mapKey of ['definitions', '$defs']) {
    if (isObject(b[mapKey]) || isObject(a[mapKey])) {
      const bm = isObject(b[mapKey]) ? b[mapKey] : {}, am = isObject(a[mapKey]) ? a[mapKey] : {}
      for (const key of Object.keys(bm)) if (!Object.hasOwn(am, key)) add('FAIL', `${path}.${mapKey}.removed:${key}`)
      for (const key of Object.keys(am)) { if (!Object.hasOwn(bm, key)) { add('REVIEW', `${path}.${mapKey}.added:${key}`); continue } items.push(...classifyStructuralChange(bm[key], am[key], `${path}.${mapKey}.${key}`)) }
    }
  }
  for (const key of ['oneOf', 'anyOf', 'allOf', 'items', 'additionalProperties']) {
    if (!isDeepStrictEqual(canonicalize(stripSchemaDescriptions(b[key])), canonicalize(stripSchemaDescriptions(a[key])))) {
      if (Array.isArray(b[key]) && Array.isArray(a[key])) {
        const norm = x => JSON.stringify(canonicalize(stripSchemaDescriptions(x)))
        const identity = x => x?.title ?? x?.$ref ?? JSON.stringify(stripSchemaDescriptions(x)?.type ?? null)
        const used = new Set()
        const unmatchedBefore = []
        for (const beforeBranch of b[key]) {
          let idx = a[key].findIndex((x, i) => !used.has(i) && identity(x) === identity(beforeBranch))
          if (idx < 0 && b[key].length === a[key].length) idx = b[key].indexOf(beforeBranch)
          if (idx >= 0 && !used.has(idx) && norm(a[key][idx]) !== norm(beforeBranch)) { used.add(idx); items.push(...classifyStructuralChange(beforeBranch, a[key][idx], `${path}.${key}[${idx}]`)); continue }
          if (idx >= 0 && !used.has(idx) && norm(a[key][idx]) === norm(beforeBranch)) { used.add(idx); continue }
          unmatchedBefore.push(beforeBranch)
        }
        for (const beforeBranch of unmatchedBefore) add('FAIL', `${path}.${key}.branch.removed-or-changed`)
        for (let i = 0; i < a[key].length; i += 1) if (!used.has(i)) add('REVIEW', `${path}.${key}.branch.added-or-changed`)
      } else if (!(b[key] === undefined && a[key] === undefined)) add('REVIEW', `${path}.${key}.changed`)
    }
  }
  if (items.length === 0) {
    // Differences not specifically classified (constraints, descriptions already stripped, metadata).
    const known = ['description', 'required', '$ref', 'type', 'enum', 'properties', 'definitions', '$defs', 'oneOf', 'anyOf', 'allOf', 'items', 'additionalProperties']
    const keys = new Set([...Object.keys(b), ...Object.keys(a)])
    for (const key of keys) if (!known.includes(key) && !isDeepStrictEqual(canonicalize(b[key]), canonicalize(a[key]))) add('REVIEW', `${path}.field.changed:${key}`)
  }
  return items
}
function combineItem(entries, item) { entries.push(item) }
function summarize(entries, descriptionOnly) {
  const unique = [...new Map(entries.map(e => [`${e.level}|${e.id}`, e])).values()]
  const failures = unique.filter(e => e.level === 'FAIL').map(e => e.id)
  const reviewItems = unique.filter(e => e.level === 'REVIEW').map(e => e.id)
  const status = failures.length > 0 ? 'FAIL' : reviewItems.length > 0 ? 'PASS_WITH_REVIEW' : 'PASS'
  return { status, failures, reviewItems, descriptionOnly }
}

export function reachableSchemaValues(doc, roots) {
  const out = []; const seen = new Set(); let pending = roots.map((value, i) => ({ pointer: `root[${i}]`, value }))
  while (pending.length > 0) {
    const current = pending.shift()
    for (const ref of collectLocalRefs(current.value)) {
      if (seen.has(ref)) continue
      seen.add(ref)
      const value = resolveJsonPointer(doc, ref)
      out.push({ ref, value })
      if (value !== undefined) pending.push({ pointer: ref, value })
    }
  }
  return out
}
export function classifyConsumedSurface({ baseline, candidate }) {
  const rawBaseline = baseline; const rawCandidate = candidate
  baseline = filterKnownRootSurface(rawBaseline); candidate = filterKnownRootSurface(rawCandidate)
  const entries = []; const desc = []; const unused = []
  const checkDefinition = (label, before, after) => {
    if (before === undefined || after === undefined) { combineItem(entries, { level: 'FAIL', id: `${label}:missing` }); return }
    for (const change of classifyStructuralChange(before, after, label)) combineItem(entries, change)
    const d = []; collectDescriptionPaths(before, after, label, d); desc.push(...d)
  }
  for (const [kind, mapping] of [['forward.request', REQUEST_SCHEMAS], ['forward.response', RESPONSE_SCHEMAS], ['forward.notification', NOTIFICATION_SCHEMAS]]) {
    for (const definition of Object.values(mapping)) {
      if (definition === null) continue // checked in ClientRequest branches below
      // Compare the standalone v2 aggregate and full aggregate nested v2 definitions separately (never one fallback only).
      checkDefinition(`${kind}.v2.${definition}`, baseline.v2?.definitions?.[definition], candidate.v2?.definitions?.[definition])
      const oldFull = baseline.full?.definitions?.v2?.[definition], newFull = candidate.full?.definitions?.v2?.[definition]
      if (oldFull !== undefined || newFull !== undefined) checkDefinition(`${kind}.full.v2.${definition}`, oldFull, newFull)
    }
  }
  // Full aggregate roots and standalone documents are each compared (never collapsed to one name set).
  checkDefinition('full.ServerRequest', baseline.full?.definitions?.ServerRequest, candidate.full?.definitions?.ServerRequest)
  checkDefinition('full.ClientRequest', baseline.full?.definitions?.ClientRequest, candidate.full?.definitions?.ClientRequest)
  checkDefinition('full.ServerNotification', baseline.full?.definitions?.ServerNotification, candidate.full?.definitions?.ServerNotification)
  checkDefinition('full.JSONRPCError', baseline.full?.definitions?.JSONRPCError, candidate.full?.definitions?.JSONRPCError)
  checkDefinition('standalone.ServerRequest', baseline.serverRequest, candidate.serverRequest)
  checkDefinition('standalone.JSONRPCError', baseline.jsonRpcError, candidate.jsonRpcError)
  checkDefinition('standalone.ClientRequest', baseline.clientRequest, candidate.clientRequest)
  checkDefinition('standalone.ServerNotification', baseline.serverNotification, candidate.serverNotification)
  classifyMethodBranches(entries, unused, 'full.ServerRequest', rawBaseline.full?.definitions?.ServerRequest, rawCandidate.full?.definitions?.ServerRequest, REVERSE_METHODS)
  classifyMethodBranches(entries, unused, 'standalone.ServerRequest', rawBaseline.serverRequest, rawCandidate.serverRequest, REVERSE_METHODS)
  classifyMethodBranches(entries, unused, 'full.ClientRequest', rawBaseline.full?.definitions?.ClientRequest, rawCandidate.full?.definitions?.ClientRequest, Object.keys(REQUEST_SCHEMAS), true)
  classifyMethodBranches(entries, unused, 'full.ServerNotification', rawBaseline.full?.definitions?.ServerNotification, rawCandidate.full?.definitions?.ServerNotification, Object.keys(NOTIFICATION_SCHEMAS), true)
  classifyMethodBranches(entries, unused, 'v2.ClientRequest', rawBaseline.v2?.definitions?.ClientRequest, rawCandidate.v2?.definitions?.ClientRequest, Object.keys(REQUEST_SCHEMAS), true)
  classifyMethodBranches(entries, unused, 'v2.ServerNotification', rawBaseline.v2?.definitions?.ServerNotification, rawCandidate.v2?.definitions?.ServerNotification, Object.keys(NOTIFICATION_SCHEMAS), true)
  classifyMethodBranches(entries, unused, 'standalone.ClientRequest', rawBaseline.clientRequest, rawCandidate.clientRequest, Object.keys(REQUEST_SCHEMAS), true)
  classifyMethodBranches(entries, unused, 'standalone.ServerNotification', rawBaseline.serverNotification, rawCandidate.serverNotification, Object.keys(NOTIFICATION_SCHEMAS), true)
  for (const [file, beforeDoc, afterDoc] of [['full', baseline.full, candidate.full]]) {
    checkDefinition(`${file}.InitializeResponse`, beforeDoc?.definitions?.InitializeResponse, afterDoc?.definitions?.InitializeResponse)
    for (const method of REVERSE_METHODS) {
      const schema = REVERSE_RESPONSE_SCHEMAS[method]
      checkDefinition(`reverse.response.${schema}`, beforeDoc?.definitions?.[schema], afterDoc?.definitions?.[schema])
    }
  }
  for (const method of REVERSE_METHODS) {
    const schema = REVERSE_RESPONSE_SCHEMAS[method]
    checkDefinition(`reverse.response.${schema}.standalone`, baseline.reverseResponses?.[method], candidate.reverseResponses?.[method])
  }
  checkDefinition('v1.InitializeResponse', baseline.v1Initialize, candidate.v1Initialize)
  const refIssues = []
  for (const [label, doc] of [['candidate.full', rawCandidate.full], ['candidate.ServerRequest', rawCandidate.serverRequest], ['candidate.v1Initialize', rawCandidate.v1Initialize]]) {
    for (const ref of collectLocalRefs(doc)) if (resolveJsonPointer(doc, ref) === undefined) refIssues.push(`${label}:${ref}`)
  }
  for (const ref of refIssues) combineItem(entries, { level: 'FAIL', id: `reference.missing:${ref}` })
  // Transitive local-pointer closure for every consumed root, in full aggregate and standalone files.
  const fullRootsOf = doc => {
    const roots = []
    for (const mapping of [REQUEST_SCHEMAS, RESPONSE_SCHEMAS, NOTIFICATION_SCHEMAS]) for (const name of Object.values(mapping)) if (name !== null) roots.push(doc?.definitions?.v2?.[name] ?? doc?.definitions?.[name])
    roots.push(doc?.definitions?.ServerRequest, doc?.definitions?.ClientRequest, doc?.definitions?.ServerNotification, doc?.definitions?.InitializeResponse, doc?.definitions?.JSONRPCError, ...Object.values(REVERSE_RESPONSE_SCHEMAS).map(n => doc?.definitions?.[n]))
    return roots.filter(v => v !== undefined)
  }
  const transitiveSets = [
    ['full', baseline.full, candidate.full, fullRootsOf(baseline.full), fullRootsOf(candidate.full)],
    ['v2', baseline.v2, candidate.v2, baseline.v2 === undefined ? [] : fullRootsOf({ definitions: baseline.v2.definitions }), candidate.v2 === undefined ? [] : fullRootsOf({ definitions: candidate.v2.definitions })],
    ['serverRequest', baseline.serverRequest, candidate.serverRequest, [baseline.serverRequest].filter(Boolean), [candidate.serverRequest].filter(Boolean)],
    ['jsonRpcError', baseline.jsonRpcError, candidate.jsonRpcError, [baseline.jsonRpcError].filter(Boolean), [candidate.jsonRpcError].filter(Boolean)],
    ['v1Initialize', baseline.v1Initialize, candidate.v1Initialize, [baseline.v1Initialize].filter(Boolean), [candidate.v1Initialize].filter(Boolean)],
    ...REVERSE_METHODS.map(m => [`reverse.${REVERSE_RESPONSE_SCHEMAS[m]}`, baseline.reverseResponses?.[m], candidate.reverseResponses?.[m], [baseline.reverseResponses?.[m]].filter(Boolean), [candidate.reverseResponses?.[m]].filter(Boolean)]),
  ]
  for (const [label, beforeDoc, afterDoc, beforeRoots, afterRoots] of transitiveSets) {
    const beforeReach = reachableSchemaValues(beforeDoc, beforeRoots); const beforeRefs = new Set(beforeReach.map(x => x.ref))
    for (const { ref, value: beforeValue } of beforeReach) {
      const afterValue = resolveJsonPointer(afterDoc, ref)
      if (afterValue === undefined) { combineItem(entries, { level: 'FAIL', id: `${label}.reference.missing:${ref}` }); continue }
      for (const change of classifyStructuralChange(beforeValue, afterValue, `${label}${ref}`)) combineItem(entries, change)
      const d = []; collectDescriptionPaths(beforeValue, afterValue, `${label}${ref}`, d); desc.push(...d)
    }
    for (const { ref, value } of reachableSchemaValues(afterDoc, afterRoots)) {
      if (value === undefined) { combineItem(entries, { level: 'FAIL', id: `${label}.reference.missing:${ref}` }); continue }
      if (!beforeRefs.has(ref)) combineItem(entries, { level: 'REVIEW', id: `${label}.reference.added:${ref}` })
    }
  }
  const summary = summarize(entries, desc)
  return { ...summary, unusedChanges: [...new Set(unused)].sort() }
}

export function classifyTextualDescriptionOnly(before, after) {
  const desc = []; collectDescriptionPaths(before, after, '#', desc)
  const equalWithout = isDeepStrictEqual(canonicalize(stripSchemaDescriptions(before)), canonicalize(stripSchemaDescriptions(after)))
  return { descriptionOnly: equalWithout && desc.length > 0, descriptionChanges: desc }
}
