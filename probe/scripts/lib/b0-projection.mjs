/** Pure independent b0 projection/resolve comparison helpers (no catalog implementation reuse). */
export function resolvedMatchesExpected(expected, resolved) {
  if (expected === undefined || resolved === undefined || resolved === null) return false
  if (resolved.id !== expected.id || resolved.name !== expected.name) return false
  if (expected.efforts.length === 0) return resolved.reasoning === undefined
  if (resolved.reasoning === undefined || resolved.reasoning === null) return false
  const ids = Array.isArray(resolved.reasoning.efforts) ? resolved.reasoning.efforts.map(item => item?.id) : undefined
  if (ids === undefined || JSON.stringify(ids) !== JSON.stringify(expected.efforts)) return false
  return resolved.reasoning.defaultEffort === expected.defaultEffort
}
