/**
 * One CLI binary source for active gates and maintenance probes.
 *
 * `CODEX_BIN` is the primary override used by the version guard; the older
 * probe-only variable remains accepted for existing local workflows.
 */
export function codexBin() {
  const configured = process.env.CODEX_BIN ?? process.env.PROBE_CODEX_BIN
  return typeof configured === 'string' && configured.trim() !== '' ? configured.trim() : 'codex'
}
