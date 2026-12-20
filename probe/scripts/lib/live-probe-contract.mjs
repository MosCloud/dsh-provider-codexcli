/** Shared explicit authorization/source contract for live-capable probes (F4b). */
import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { requireTool } from './tool-diagnostics.mjs'

export class PreflightError extends Error { constructor(message) { super(message); this.code = 2 } }

export function parseLiveProbeArgs(argv, { allowModel = false } = {}) {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) return { help: true }
  const values = new Map(); let live = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--live') { if (live) throw new PreflightError('duplicate --live'); live = true; continue }
    const allowed = ['--authorized-by', '--budget-turns', ...(allowModel ? ['--model', '--effort'] : [])]
    if (!allowed.includes(arg)) throw new PreflightError(`invalid argument: ${arg}`)
    if (values.has(arg)) throw new PreflightError(`duplicate ${arg}`)
    const value = argv[i + 1]
    if (typeof value !== 'string' || value.startsWith('--')) throw new PreflightError(`${arg} requires a value`)
    values.set(arg, value); i += 1
  }
  if (!live) throw new PreflightError('live probe requires explicit --live (environment variables never authorize a run)')
  const authorizedBy = values.get('--authorized-by')?.trim()
  if (typeof authorizedBy !== 'string' || authorizedBy.length === 0) throw new PreflightError('--live requires --authorized-by with a non-empty approval source')
  const budgetRaw = values.get('--budget-turns')
  if (typeof budgetRaw !== 'string' || !/^[1-9][0-9]*$/.test(budgetRaw) || Number(budgetRaw) > Number.MAX_SAFE_INTEGER) throw new PreflightError('--live requires --budget-turns with a positive safe decimal integer')
  if (allowModel) {
    const model = values.get('--model')?.trim(); const effort = values.get('--effort')?.trim()
    if (typeof model !== 'string' || model.length === 0) throw new PreflightError('--live requires an explicit --model')
    if (typeof effort !== 'string' || effort.length === 0) throw new PreflightError('--live requires an explicit --effort')
    return { help: false, authorizedBy, budgetTurns: Number(budgetRaw), model, effort }
  }
  return { help: false, authorizedBy, budgetTurns: Number(budgetRaw) }
}

export function resolveExplicitLiveSource(env = process.env) {
  const raw = env.DSH_CODEXCLI_PROBE_SOURCE_HOME?.trim()
  if (typeof raw !== 'string' || raw.length === 0) throw new PreflightError('DSH_CODEXCLI_PROBE_SOURCE_HOME is required (explicit approved source directory; never defaults to the user profile)')
  if (!isAbsolute(raw)) throw new PreflightError('DSH_CODEXCLI_PROBE_SOURCE_HOME must be an absolute directory path')
  let real; try { real = realpathSync(raw) } catch { throw new PreflightError('DSH_CODEXCLI_PROBE_SOURCE_HOME does not exist') }
  let stats; try { stats = statSync(real) } catch { throw new PreflightError('DSH_CODEXCLI_PROBE_SOURCE_HOME is not readable') }
  if (!stats.isDirectory()) throw new PreflightError('DSH_CODEXCLI_PROBE_SOURCE_HOME must name a directory')
  try { accessSync(real, constants.R_OK) } catch { throw new PreflightError('DSH_CODEXCLI_PROBE_SOURCE_HOME must be readable') }
  return real
}

/** Require an explicitly approved source's own regular-file login material (no symlink/default fallback). */
export function resolveApprovedAuthMaterial(sourceHome) {
  const auth = join(sourceHome, 'auth.json')
  let info
  try { info = lstatSync(auth) } catch { throw new PreflightError('approved source is missing login material (auth.json); no CLI may start') }
  if (info.isSymbolicLink() || !info.isFile()) throw new PreflightError('approved source auth.json must be a regular file owned by the approved source (symlinks and special files are refused)')
  if (info.size === 0) throw new PreflightError('approved source auth.json is empty; no CLI may start without non-empty approved login material')
  try { accessSync(auth, constants.R_OK) } catch { throw new PreflightError('approved source auth.json is not readable') }
  return auth
}

export function resolveExplicitCodexBin(env = process.env) {
  const raw = env.CODEX_BIN?.trim()
  if (typeof raw !== 'string' || raw.length === 0) throw new PreflightError('CODEX_BIN is required as an explicit absolute executable path (no PATH/legacy-variable fallback)')
  if (!isAbsolute(raw)) throw new PreflightError('CODEX_BIN must be an absolute executable path')
  if (!existsSync(raw)) throw new PreflightError('CODEX_BIN does not exist')
  try { accessSync(raw, constants.X_OK); if (!statSync(raw).isFile()) throw new Error('not file') } catch { throw new PreflightError('CODEX_BIN must be an executable regular file') }
  return raw
}

export function requireLiveTool(name, env = process.env) {
  try {
    const out = requireTool('which', [name], { encoding: 'utf8', env })
    const found = String(out).trim().split('\n')[0]
    if (found.length === 0) throw new Error('empty')
    return found
  } catch (error) {
    if (/missing required tool "which"/.test(String(error?.message))) throw new PreflightError('required tool locator "which" is missing: install it or add it to PATH')
    throw new PreflightError(`required tool "${name}" is missing: install it and ensure it is on PATH`)
  }
}

export function preflightLiveStart(argv, options = {}) {
  const parsed = parseLiveProbeArgs(argv, options)
  if (parsed.help) return { help: true }
  const sourceHome = resolveExplicitLiveSource(options.env)
  const authMaterial = options.requireAuth === true ? resolveApprovedAuthMaterial(sourceHome) : undefined
  const codexBin = resolveExplicitCodexBin(options.env)
  const tools = {}
  for (const tool of options.tools ?? []) tools[tool] = requireLiveTool(tool, options.env)
  return { help: false, ...parsed, sourceHome, ...(authMaterial === undefined ? {} : { authMaterial }), codexBin, tools }
}

export function createOwnedProbeRoot(prefix, base = tmpdir()) {
  const root = mkdtempSync(join(base, prefix))
  return { root, cleanup() { rmSync(root, { recursive: true, force: true }) } }
}
