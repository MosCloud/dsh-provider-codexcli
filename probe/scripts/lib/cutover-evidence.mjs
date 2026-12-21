/** 33A pure offline 8R-C2 cutover evidence parser/verdict; never launches browser or host. */
const isStr = v => typeof v === 'string' && v.trim().length > 0
const sameModels = JSON.stringify
export function associateCdpWrites(events) {
  if (!Array.isArray(events)) return { unknownWrites: [], writes: [], reason: 'missing-events' }
  const byKey = new Map(); const unknown = []; const duplicateKeys = new Set()
  const keyOf = (e, requestId) => `${e.sessionId ?? e.contextId ?? 'UNKNOWN-SESSION'}:${requestId}`
  for (const e of events) {
    if (e?.method === 'Network.requestWillBeSent') {
      const requestId = e.params?.requestId; if (!isStr(requestId)) { unknown.push({ reason: 'request-without-id', event: e }); continue }
      const key = keyOf(e, requestId); if (byKey.has(key)) { duplicateKeys.add(key); unknown.push({ reason: 'duplicate-request-association', key }); continue }
      const url = e.params?.request?.url; let path
      try { path = new URL(url).pathname } catch { path = undefined }
      byKey.set(key, { key, requestId, url: path, method: e.params?.request?.method, postData: e.params?.request?.postData, sessionId: e.sessionId, contextId: e.contextId, status: undefined, responseAt: undefined, completed: false })
    } else if (e?.method === 'Network.responseReceived') {
      const requestId = e.params?.requestId; if (!isStr(requestId)) continue
      // Match by full context/session + request id; colliding/reused ids without context are unknown.
      const key = keyOf(e, requestId); const r = byKey.get(key)
      if (r !== undefined) { r.status = e.params?.response?.status; r.responseAt = e.timestamp; r.sessionId ??= e.sessionId; r.completed = true }
    } else if (e?.method === 'Network.loadingFailed') {
      const r = byKey.get(keyOf(e, e.params?.requestId)); if (r !== undefined) { r.failed = true; r.responseAt = e.timestamp }
    }
  }
  const writes = []; const unknownWrites = []
  for (const r of byKey.values()) {
    const isWrite = /\/api\/settings\/mutate$/.test(r.url ?? '')
    if (!isWrite) continue
    if (!isStr(r.sessionId) && !isStr(r.contextId)) { unknownWrites.push(r); continue }
    if (r.completed !== true || r.status === undefined) { writes.push({ ...r, outcome: 'UNKNOWN_NO_RECEIPT' }); continue }
    let payload; try { payload = JSON.parse(r.postData) } catch {}
    const result = payload?.payload?.args; const ns = result?.ns ?? result?.payload?.ns
    if (!isStr(ns)) { unknownWrites.push({ ...r, outcome: 'UNKNOWN_PAYLOAD' }); continue }
    if (ns !== 'llm-codex-cli') continue
    writes.push({ ...r, ns, outcome: r.failed ? 'FAILED_RECEIPT' : 'RECEIVED' })
  }
  return { writes: writes.sort((a, b) => String(a.responseAt ?? '').localeCompare(String(b.responseAt ?? ''))), unknownWrites: [...unknown, ...unknownWrites, ...[...duplicateKeys].map(key => ({ reason: 'duplicate-request-association', key }))], reason: undefined }
}
export function assessCutoverEvidence(ev) {
  const reasons = []; const risk = []; let unknown = []
  if (ev === null || typeof ev !== 'object') return blocked('missing-evidence')
  const hex = /^[0-9a-f]{64}$/i
  const validTime = t => isStr(t) && !Number.isNaN(Date.parse(t))
  const pkg = ev.packageIdentity ?? {}
  if (![pkg.oldTgzSha256, pkg.newTgzSha256, pkg.loadedClientSha256, pkg.serverSha256].every(x => typeof x === 'string' && hex.test(x))) unknown.push('missing-or-invalid-package-digest')
  if (!Array.isArray(ev.timeline)) unknown.push('missing-timeline')
  if (!Array.isArray(ev.contextsOrMounts) || ev.contextsOrMounts.length === 0) unknown.push('missing-context-mount-timeline')
  const declaredContexts = new Map()
  if (Array.isArray(ev.contextsOrMounts)) {
    for (const c of ev.contextsOrMounts) {
      if (c === null || typeof c !== 'object' || Array.isArray(c)) { unknown.push('invalid-context-or-mount-entry'); continue }
      const id = isStr(c.contextId) ? c.contextId : (isStr(c.tab) ? c.tab : undefined)
      if (id === undefined) { unknown.push('missing-context-identity'); continue }
      if (c.generation !== 'old' && c.generation !== 'new') { unknown.push('missing-context-generation'); continue }
      const mountOk = c.mount === 'ok' || c.mount === true
      if (!mountOk) unknown.push('context-mount-not-ok')
      if (declaredContexts.has(id)) { unknown.push('duplicate-context-identity'); continue }
      declaredContexts.set(id, { generation: c.generation, mount: mountOk })
    }
    if (![...declaredContexts.values()].some(c => c.generation === 'new')) unknown.push('missing-new-context')
  }
  if (!ev.initialConfig || !ev.finalConfig || !Array.isArray(ev.initialConfig.models) || !Array.isArray(ev.finalConfig.models)) unknown.push('missing-config-state')
  if (!Array.isArray(ev.markers?.before) || !Array.isArray(ev.markers?.after)) unknown.push('missing-marker-state')
  if (Array.isArray(ev.unknownWrites) && ev.unknownWrites.length > 0) unknown.push('unattributable-unknown-writes')
  const timeline = Array.isArray(ev.timeline) ? ev.timeline : []
  const cut = ev.cutoverTimeline ?? {}
  if (cut.missingTimeOrder === true || cut.identityAmbiguous === true) unknown.push('ambiguous-cutover-identity-or-order')
  const lifecycle = { mount: false, read: false, reconnect: false, restart: false }
  const lifecycleKinds = ['mount', 'read', 'reconnect', 'restart']
  const newLifecycleEvents = []
  const unexpectedWriteAttempts = []
  const lifecycleByContext = new Map()
  const lifecycleInvalidKinds = new Set()
  const invalidOutcomeOk = new Set()
  const invalidNewWrites = new Set()
  const oldRejectionProblems = new Map()
  const is2xx = status => typeof status === 'number' && Number.isFinite(status) && status >= 200 && status < 300
  const writeErrorSet = t => t.error !== undefined && t.error !== null && t.error !== ''
  const writeFieldInvalid = t => (t.ok !== undefined && typeof t.ok !== 'boolean')
    || (t.failed !== undefined && typeof t.failed !== 'boolean')
    || (t.status !== undefined && (typeof t.status !== 'number' || !Number.isFinite(t.status)))
    || (t.error !== undefined && t.error !== null && typeof t.error !== 'string')
    || (t.configChanged !== undefined && typeof t.configChanged !== 'boolean')
    || (t.policyRejected !== undefined && typeof t.policyRejected !== 'boolean')
  const writeFailureSet = t => t.ok === false || t.failed === true || (t.status !== undefined && !is2xx(t.status)) || writeErrorSet(t)
  const transientWrite = t => t.failed === true
    || (typeof t.status === 'number' && !is2xx(t.status) && (t.status === 408 || t.status === 429 || t.status >= 500))
    || (t.status !== undefined && !Number.isFinite(t.status))
    || (typeof t.error === 'string' && /temporar(?:y|ily)?|unavailable|timed? ?out|timeout|overload|try again|retry(?:\s+later)?|rate.?limit|too many requests|busy|econnreset|econnrefused|econnaborted|etimedout|socket hang up|network (?:error|failure)|\b(?:408|429|500|502|503|504)\b/i.test(t.error))
  // A rejected response only proves policy retirement when it carries explicit
  // policy evidence (403 / policyRejected:true) or the legacy rejection record has
  // no failure/error metadata that could indicate a conflict, validation failure or
  // temporary fault. Other 4xx statuses and any 2xx+error record are not proof.
  const clearPolicyRejection = t => {
    if (!(t.outcome === 'rejected' && t.configChanged === false && t.responseReceived === true && !writeFieldInvalid(t) && !transientWrite(t) && t.ok !== true)) return false
    // Validate explicit policy evidence and contradictions before legacy compatibility.
    if (t.policyRejected !== undefined) {
      if (t.policyRejected !== true || writeErrorSet(t) || t.failed === true || t.ok === true || !(t.status === undefined || is2xx(t.status) || t.status === 403)) return false
      return true
    }
    if (t.status === 403) return true
    if (t.status === undefined && t.error === undefined && t.failed === undefined) return true
    return is2xx(t.status) && t.error === undefined && t.failed !== true && t.ok === false
  }
  for (const t of timeline) {
    if (lifecycleKinds.includes(t?.kind)) {
      const kind = t.kind
      const declared = isStr(t.contextId) ? declaredContexts.get(t.contextId) : undefined
      const statusFailed = t.status !== undefined && !(typeof t.status === 'number' && Number.isFinite(t.status) && t.status >= 200 && t.status < 300)
      const outcomeOk = t.outcome === undefined || ['ok', 'success', 'succeeded'].includes(t.outcome)
      const errorSet = t.error !== undefined && t.error !== null && t.error !== ''
      const explicitFailure = t.ok === false || t.failed === true || statusFailed || !outcomeOk || errorSet
      const receipt = t.responseReceived === true
      const receiptInvalid = t.responseReceived !== undefined && typeof t.responseReceived !== 'boolean'
      const okInvalid = t.ok !== undefined && typeof t.ok !== 'boolean'
      const successEvidence = (kind === 'read' || kind === 'reconnect') ? receipt : (t.ok === true || receipt)
      const contradiction = explicitFailure && successEvidence
      if (t.generation !== 'new') unknown.push('lifecycle-generation-not-new')
      if (declared === undefined || declared.generation !== 'new') unknown.push('lifecycle-context-not-new-or-undeclared')
      if (!validTime(t.timestamp)) unknown.push('lifecycle-invalid-timestamp')
      if (okInvalid) unknown.push(`lifecycle-invalid-ok:${kind}`)
      if (receiptInvalid) unknown.push(`lifecycle-invalid-receipt:${kind}`)
      if (explicitFailure) {
        lifecycleInvalidKinds.add(kind)
        unknown.push(contradiction ? `lifecycle-failure-contradicts-success:${kind}` : `lifecycle-failed:${kind}`)
      } else if (!successEvidence) {
        unknown.push(`lifecycle-without-success:${kind}`)
      }
      const valid = t.generation === 'new' && declared !== undefined && declared.generation === 'new' && validTime(t.timestamp) && successEvidence && !explicitFailure && !okInvalid && !receiptInvalid
      if (valid) {
        lifecycle[kind] = true
        newLifecycleEvents.push(t)
        if (!lifecycleByContext.has(t.contextId)) lifecycleByContext.set(t.contextId, new Map())
        const byKind = lifecycleByContext.get(t.contextId)
        if (!byKind.has(kind)) byKind.set(kind, [])
        byKind.get(kind).push(t)
      }
      continue
    }
    if (t?.kind === 'mutate') {
      if (!isStr(t.contextId) || !isStr(t.requestId) || !isStr(t.timestamp) || t.responseReceived !== true) unknown.push('unattributable-or-unreceipted-write')
      if (!validTime(t.timestamp)) unknown.push('write-invalid-timestamp')
      if (!['ok','rejected'].includes(t.outcome)) unknown.push('write-outcome-unknown-or-missing')
      if (t.generation !== undefined && t.generation !== 'old' && t.generation !== 'new') unknown.push('unknown-write-generation')
      if (t.generation === undefined) unknown.push('write-missing-generation')
      if (t.outcome === 'rejected' && t.configChanged !== false) unknown.push('rejected-write-missing-or-true-config-unchanged')
      const fieldInvalid = writeFieldInvalid(t)
      if (fieldInvalid) unknown.push('write-invalid-field-type')
      if (t.outcome === 'ok' && (fieldInvalid || writeFailureSet(t) || t.policyRejected === true)) {
        invalidOutcomeOk.add(t)
        unknown.push('write-failure-contradicts-success')
        if (t.generation === 'new') invalidNewWrites.add(t)
      }
      if (t.outcome === 'rejected') {
        if (t.ok === true) {
          unknown.push('write-success-claim-contradicts-rejection')
          if (t.generation === 'new') invalidNewWrites.add(t)
        }
        if (transientWrite(t)) {
          if (t.generation === 'old') oldRejectionProblems.set(t, 'old-write-temporary-unavailable-not-policy-rejection')
          else unknown.push('write-rejected-temporary-unavailable')
        } else if (t.generation === 'old' && t.configChanged === false && !clearPolicyRejection(t)) oldRejectionProblems.set(t, 'old-write-rejection-not-clear-policy-proof')
      }
      if (isStr(t.contextId)) {
        const declared = declaredContexts.get(t.contextId)
        if (declared === undefined) unknown.push('write-context-undeclared')
        else if ((t.generation === 'old' || t.generation === 'new') && declared.generation !== t.generation) unknown.push('write-context-generation-mismatch')
      }
      if (t.generation === 'new' && t.explicitUserAction !== true && t.responseReceived === true && (t.outcome === 'ok' || t.outcome === 'rejected') && isStr(t.contextId) && isStr(t.requestId) && validTime(t.timestamp)) {
        unexpectedWriteAttempts.push({ contextId: t.contextId, requestId: t.requestId, outcome: t.outcome, timestamp: t.timestamp, reason: 'unexpected-new-write-attempt' })
      }
    }
  }
  for (const kind of ['mount', 'read', 'reconnect', 'restart']) if (!lifecycle[kind]) unknown.push(`missing-lifecycle-evidence:${kind}`)
  const qualifiedLifecycleContexts = new Set()
  const lifecycleMountByContext = new Map()
  for (const [contextId, byKind] of lifecycleByContext) {
    const chosen = {}
    let complete = true
    if (Array.isArray(byKind.get('mount')) && byKind.get('mount').length > 0) lifecycleMountByContext.set(contextId, [...byKind.get('mount')].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))[0])
    for (const kind of lifecycleKinds) {
      const events = byKind.get(kind)
      if (!Array.isArray(events) || events.length === 0) { complete = false; continue }
      chosen[kind] = [...events].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))[0]
    }
    if (complete) {
      for (let i = 1; i < lifecycleKinds.length; i++) {
        const prev = lifecycleKinds[i - 1]; const curr = lifecycleKinds[i]
        if (Date.parse(chosen[curr].timestamp) < Date.parse(chosen[prev].timestamp)) {
          unknown.push(`lifecycle-order-invalid:${prev}->${curr}`)
          complete = false
        }
      }
    }
    if (complete) qualifiedLifecycleContexts.add(contextId)
  }
  if (lifecycle.mount && lifecycle.read && lifecycle.reconnect && lifecycle.restart && qualifiedLifecycleContexts.size === 0) unknown.push('lifecycle-events-not-coherent-in-single-context')
  const editAttributionInvalid = new Set()
  if (unexpectedWriteAttempts.length > 0) risk.push('unexpected-write-attempt')
  if (JSON.stringify(ev.markers?.before ?? null) !== JSON.stringify(ev.markers?.after ?? null) && Array.isArray(ev.markers?.before) && Array.isArray(ev.markers?.after)) risk.push('marker-state-changed')
  const oldWrites = timeline.filter(t => t.kind === 'mutate' && t.generation === 'old')
  const oldRejected = oldWrites.filter(t => t.outcome === 'rejected' && t.configChanged !== true)
  const oldPolicyRejected = oldWrites.filter(t => clearPolicyRejection(t))
  if (oldPolicyRejected.length === 0) for (const reason of oldRejectionProblems.values()) unknown.push(reason)
  const oldOk = oldWrites.filter(t => t.outcome === 'ok' && !invalidOutcomeOk.has(t))
  if (oldOk.length > 0 || cut.reauthenticatedOldWrite === true) risk.push('old-writer-successful-mutated')
  // Successful ordinary new edits are inspected as the real ordered operation stream.
  const newOutcomeOk = timeline.filter(t => t.kind === 'mutate' && t.generation === 'new' && t.outcome === 'ok' && !invalidOutcomeOk.has(t)).sort((a,b)=>String(a.timestamp).localeCompare(String(b.timestamp)))
  const newOk = []
  let priorModels = ev.initialConfig?.models
  for (const m of newOutcomeOk) {
    const knownResponse = Array.isArray(m.responseModels)
    const expectedChange = knownResponse ? JSON.stringify(m.responseModels) !== JSON.stringify(priorModels) : undefined
    if (typeof m.configChanged === 'boolean' && expectedChange !== undefined && m.configChanged !== expectedChange) {
      unknown.push('new-edit-config-changed-claim-contradicts-operation')
      invalidNewWrites.add(m)
      continue
    }
    if (expectedChange === false) {
      unknown.push('new-edit-without-config-change')
      invalidNewWrites.add(m)
      continue
    }
    newOk.push(m)
    if (knownResponse) priorModels = m.responseModels
  }
  for (const m of newOk) {
    const mountEvent = isStr(m.contextId) ? lifecycleMountByContext.get(m.contextId) : undefined
    if (validTime(m.timestamp) && validTime(mountEvent?.timestamp) && Date.parse(m.timestamp) < Date.parse(mountEvent.timestamp)) { unknown.push('new-edit-before-lifecycle-mount'); editAttributionInvalid.add(m.requestId) }
    if (!(isStr(m.contextId) && qualifiedLifecycleContexts.has(m.contextId))) { unknown.push('new-edit-context-lacks-lifecycle-evidence'); editAttributionInvalid.add(m.requestId) }
    const ops = Array.isArray(m.ops) ? m.ops : undefined
    const validOps = ops !== undefined && ops.length > 0 && ops.every(o => o && typeof o.op === 'string' && o.op.length > 0 && Array.isArray(o.path) && o.path.length > 0 && Object.hasOwn(o, 'value'))
    const modelOps = validOps ? ops.filter(o => o.op === 'set' && o.path.length === 1 && o.path[0] === 'models' && Array.isArray(o.value)) : []
    const requested = modelOps.length === 1 ? modelOps[0].value : undefined
    if (!isStr(m.timestamp) || Number.isNaN(Date.parse(m.timestamp))) unknown.push('new-edit-invalid-timestamp')
    if (!validOps || ops.length !== 1 || modelOps.length !== 1 || !Array.isArray(m.requestModels) || !Array.isArray(m.responseModels) || JSON.stringify(requested) !== JSON.stringify(m.requestModels) || JSON.stringify(m.requestModels) !== JSON.stringify(m.responseModels) || (m.confirmed !== true && m.confirmed !== false)) { unknown.push('new-edit-ops-request-response-or-confirmation-invalid'); invalidNewWrites.add(m) }
  }
  const seq = [ev.initialConfig?.models, ...newOk.map(m => m.responseModels)]
  for (let i = 1; i < seq.length; i++) if (JSON.stringify(seq[i]) !== JSON.stringify(seq[i-1]) && !Array.isArray(seq[i])) unknown.push('edit-response-config-unproven')
  // Temporary widen then restore: two ordinary successful internal writes without explicit authorization.
  const widenedThenRestored = newOk.some((m, i) => i + 1 < newOk.length && Array.isArray(m.responseModels) && m.responseModels.length === 0 && JSON.stringify(newOk[i+1].responseModels) === JSON.stringify(seq[i]) && newOk[i+1].authorizedTemporaryWiden !== true && m.authorizedTemporaryWiden !== true)
  if (widenedThenRestored) risk.push('internal-temporary-widen-then-restored')
  const internalMutation = newOk.length > 0 && !(newOk.length === 1 && JSON.stringify(newOk[0].responseModels) !== JSON.stringify(ev.initialConfig?.models))
  // External independent edits: identity/start/end/operations must agree and never use internal restore classification.
  const extList = Array.isArray(ev.externalEdits) ? ev.externalEdits : []
  const externalValid = extList.every(x => x?.identity === 'external' && x?.independent === true && Array.isArray(x.from) && Array.isArray(x.to) && isStr(x.operationId))
  if (!externalValid) risk.push('external-edit-unattributed-or-inconsistent')
  const extIds = new Set(); let extChain = true
  for (let i = 0; i < extList.length; i++) { const x = extList[i]; if (!isStr(x.operationId) || extIds.has(x.operationId)) extChain = false; extIds.add(x.operationId); if (i > 0 && JSON.stringify(extList[i-1].to) !== JSON.stringify(x.from)) extChain = false; if (i === 0 && JSON.stringify(x.from) !== JSON.stringify(ev.initialConfig?.models)) extChain = false; if (JSON.stringify(x.from) === JSON.stringify(x.to)) unknown.push('external-edit-no-op-unproven') }
  if (!extChain) risk.push('external-edit-discontinuous-or-duplicate-id')
  if (extList.length > 0 && JSON.stringify(extList.at(-1).to) !== JSON.stringify(ev.finalConfig?.models)) unknown.push('external-final-config-mismatch')
  if (ev.externalEdit !== undefined) { if (ev.externalEdit.identity !== 'external') risk.push('external-not-attributed') }
  const configChanged = JSON.stringify(ev.initialConfig?.models) !== JSON.stringify(ev.finalConfig?.models)
  const lastResponse = newOk.at(-1)?.responseModels
  const extFinal = extList.at(-1)?.to
  if (configChanged && !(extList.length > 0 && JSON.stringify(extFinal) === JSON.stringify(ev.finalConfig.models) && JSON.stringify(extList[0].from) === JSON.stringify(ev.initialConfig.models)) && JSON.stringify(lastResponse) !== JSON.stringify(ev.finalConfig.models)) unknown.push('config-change-without-corresponding-edit-evidence')
  const tokenBefore = ev.initialConfig?.refreshToken ?? ev.initialConfig?.token; const tokenAfter = ev.finalConfig?.refreshToken ?? ev.finalConfig?.token
  let curToken = tokenBefore; let tokenChainOk = true; let tokenEvidenceSeen = false
  const tokenSteps = [...newOk.map(x => ({ t: x.timestamp, x })), ...extList.map(x => ({ t: x.timestamp ?? '', x }))].sort((a,b) => String(a.t).localeCompare(String(b.t)))
  for (const { x } of tokenSteps) {
    const hasEvidence = Object.hasOwn(x, 'refreshTokenBefore') || Object.hasOwn(x, 'refreshTokenAfter')
    if (!hasEvidence || (x.refreshTokenBefore === undefined && x.refreshTokenAfter === undefined)) continue
    tokenEvidenceSeen = true
    if (x.refreshTokenBefore !== curToken || typeof x.refreshTokenAfter !== 'string' || x.refreshTokenAfter.length === 0) { tokenChainOk = false; break }
    curToken = x.refreshTokenAfter
  }
  if ((tokenBefore !== tokenAfter || tokenEvidenceSeen) && (!tokenChainOk || curToken !== tokenAfter)) unknown.push('token-change-without-consistent-edit-evidence')
  if (JSON.stringify(ev.finalConfig?.models) !== JSON.stringify(lastResponse ?? extFinal ?? ev.initialConfig?.models)) unknown.push('final-config-does-not-follow-evidence')
  const newZeroOk = ev.zeroWriteMount === true && ev.zeroWriteRead === true && ev.zeroWriteReconnect === true && ev.zeroWriteRestart === true
    && lifecycle.mount === true && lifecycle.read === true && lifecycle.reconnect === true && lifecycle.restart === true
    && lifecycleInvalidKinds.size === 0 && qualifiedLifecycleContexts.size > 0 && editAttributionInvalid.size === 0 && invalidNewWrites.size === 0
  const containment = risk.includes('marker-state-changed') || risk.includes('internal-temporary-widen-then-restored') || risk.includes('unexpected-write-attempt') ? 'FAIL' : (newZeroOk && ev.newVersionIndependent === true ? 'PASS' : 'UNKNOWN')
  for (const t of oldWrites) if (!validTime(t.timestamp)) unknown.push('old-write-invalid-timestamp')
  if (isStr(cut.oldWritersRetiredAt) && !validTime(cut.oldWritersRetiredAt)) unknown.push('retirement-invalid-timestamp')
  if (validTime(cut.oldWritersRetiredAt)) {
    for (const t of newLifecycleEvents) if (Date.parse(t.timestamp) < Date.parse(cut.oldWritersRetiredAt)) unknown.push('new-lifecycle-before-old-writer-retirement')
  }
  const firstNewEditTime = newOk.find(m => m.explicitUserAction === true)?.timestamp
  if (firstNewEditTime !== undefined && isStr(cut.oldWritersRetiredAt) && validTime(firstNewEditTime) && Date.parse(cut.oldWritersRetiredAt) > Date.parse(firstNewEditTime)) unknown.push('new-edit-before-old-writer-retirement')
  const rejectedAfterRetire = oldPolicyRejected.filter(t => validTime(t.timestamp) && validTime(cut.oldWritersRetiredAt) && Date.parse(t.timestamp) >= Date.parse(cut.oldWritersRetiredAt) && t.configChanged === false)
  const rejectedTooLate = rejectedAfterRetire.some(t => validTime(firstNewEditTime) && Date.parse(t.timestamp) > Date.parse(firstNewEditTime))
  if (rejectedTooLate) unknown.push('old-rejection-after-reopened-edit')
  const retirement = cut.oldWritersRetired === true && validTime(cut.oldWritersRetiredAt) && cut.inflightDrained === true && cut.oldRequestsRejected === true && cut.scopePreserved === true && rejectedAfterRetire.length > 0 && !rejectedTooLate
  const explicitEdit = newOk.length === 1 && newOk[0].explicitUserAction === true && newOk[0].confirmed === true
  if (!retirement) unknown.push('missing-retirement-drain-rejection-scope-proof')
  const rollbackUnsafe = ev.rollback !== undefined && ev.rollback.reconfirmedWritePolicy !== true
  if (rollbackUnsafe) risk.push('rollback-without-reconfirmed-write-policy')
  const mixedVersionRisk = risk.length > 0 ? 'OPEN' : (unknown.length > 0 ? 'UNKNOWN' : 'CLEAR')
  const verdict = risk.length > 0 ? 'MIXED_VERSION_RISK' : unknown.length > 0 ? 'UNKNOWN' : (containment === 'PASS' && retirement && explicitEdit ? 'PASS' : 'BLOCKED')
  return { verdict, independentContainment: containment, mixedVersionRisk, controlledCutoverGate: verdict === 'PASS' ? 'PASS' : 'BLOCKED', reasons: [...new Set([...unknown, ...risk])], unexpectedWriteAttempts, lifecycleObserved: { ...lifecycle }, counts: { oldWrites: oldWrites.length, oldRejected: oldRejected.length, newMutates: newOk.length, externalEdits: extList.length } }
}
function blocked(reason, more = []) { return { verdict: 'UNKNOWN', independentContainment: 'UNKNOWN', mixedVersionRisk: 'UNKNOWN', controlledCutoverGate: 'BLOCKED', reasons: [reason, ...more], unexpectedWriteAttempts: [], lifecycleObserved: { mount: false, read: false, reconnect: false, restart: false }, counts: { oldWrites: 0, newMutates: 0, externalEdits: 0 } } }
export function parseTimelineForOffline(events, evidence = {}) { if (!Array.isArray(events)) return assessCutoverEvidence({ ...(evidence ?? {}), timeline: [], unknownWrites: ['missing-events'] }); const assoc = associateCdpWrites(events); return assessCutoverEvidence({ ...evidence, timeline: [...(evidence.timeline ?? []), ...assoc.writes.map(w => ({ kind: 'mutate', generation: w.responseAt ? 'new' : undefined, contextId: w.contextId ?? w.sessionId, requestId: w.requestId, timestamp: w.responseAt ?? '', responseReceived: w.completed === true, outcome: 'unknown', configChanged: false }))], unknownWrites: [...(evidence.unknownWrites ?? []), ...assoc.unknownWrites] }) }
