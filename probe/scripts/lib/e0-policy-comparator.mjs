/** Pure e0 default-effort comparison; no-effort metadata must be absent rather than compared as two undefineds. */
export function defaultPolicyMatches({ noEfforts, expectedDefault, resolved }) {
  if (resolved === undefined || resolved === null) return false
  if (noEfforts) return resolved.reasoning === undefined
  if (expectedDefault === undefined) return false
  return resolved.reasoning?.defaultEffort === expectedDefault && Array.isArray(resolved.reasoning?.efforts)
}
