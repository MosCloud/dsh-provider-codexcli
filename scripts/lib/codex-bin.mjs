/**
 * One CLI binary source for active gates and maintenance probes.
 *
 * `CODEX_BIN` is the primary override used by the version guard; the older
 * probe-only variable remains accepted for existing local workflows.
 */
import { execFileSync } from 'node:child_process'

export function codexBin() {
  const configured = process.env.CODEX_BIN ?? process.env.PROBE_CODEX_BIN
  return typeof configured === 'string' && configured.trim() !== '' ? configured.trim() : 'codex'
}

/**
 * Read the exact version of the configured CLI, not the repository's anchor.
 *
 * During an upgrade these intentionally differ: the anchor is the reviewed
 * baseline while the binary is the candidate. Probes speak as the binary they
 * actually run, just like the production route does.
 */
export function codexCliVersion(bin = codexBin()) {
  const stdout = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15_000 }).trim()
  const match = /^codex-cli\s+(\d+\.\d+\.\d+)$/.exec(stdout)
  if (match?.[1] === undefined) {
    throw new Error(`cannot read an exact codex-cli X.Y.Z version from "${stdout}" (${bin})`)
  }
  return match[1]
}
