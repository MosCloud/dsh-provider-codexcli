/** Pure CLI parsing and layered verify scheduling (no Node/TS heavy imports). */

export const LAYERS = Object.freeze(['offline', 'host', 'cli', 'live'])
export const VALID_MODES = Object.freeze(['offline', 'host', 'cli', 'live'])

export function parseVerifyArgs(argv) {
  const args = [...argv]
  if (args.length === 0) return { kind: 'invalid', code: 2, error: 'a mode is required: use --offline, --host, --cli, --help, or an authorized --live/--full' }
  if (args.length === 1 && (args[0] === '--quiet')) return { kind: 'invalid', code: 2, error: '--quiet alone is not a mode; use --offline, --host, --cli, --help, or an authorized --live/--full' }
  if (args.includes('--help') || args.includes('-h') || args.includes('--list')) {
    if (args.length !== 1) return { kind: 'invalid', code: 2, error: '--help/-h/--list must be used alone' }
    return { kind: args[0] === '--list' ? 'list' : 'help', code: 0, quiet: false }
  }
  let quiet = false
  let modeFlag
  let authorizedBy
  let budgetTurns
  let reason
  const seen = new Set()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--quiet') {
      if (seen.has(arg)) return { kind: 'invalid', code: 2, error: 'duplicate --quiet' }
      seen.add(arg); quiet = true; continue
    }
    if (arg === '--offline' || arg === '--host' || arg === '--cli' || arg === '--live' || arg === '--full') {
      if (seen.has(arg)) return { kind: 'invalid', code: 2, error: `duplicate ${arg}` }
      seen.add(arg)
      const nextMode = arg === '--full' ? 'live' : arg.slice(2)
      if (modeFlag !== undefined) return { kind: 'invalid', code: 2, error: 'modes are mutually exclusive' }
      modeFlag = nextMode
      continue
    }
    const option = arg === '--authorized-by' || arg === '--budget-turns' || arg === '--reason'
    if (!option) return { kind: 'invalid', code: 2, error: `unknown argument: ${arg}` }
    if (seen.has(arg)) return { kind: 'invalid', code: 2, error: `duplicate ${arg}` }
    seen.add(arg)
    const value = args[i + 1]
    if (value === undefined || value.startsWith('--')) return { kind: 'invalid', code: 2, error: `${arg} requires a value` }
    i += 1
    if (arg === '--authorized-by') authorizedBy = value
    else if (arg === '--budget-turns') budgetTurns = value
    else reason = value
  }
  if (modeFlag === undefined) return { kind: 'invalid', code: 2, error: 'one mode flag is required' }
  const live = modeFlag === 'live'
  const authOptions = authorizedBy !== undefined || budgetTurns !== undefined || reason !== undefined
  if (!live && authOptions) return { kind: 'invalid', code: 2, error: 'authorization/budget options are only valid with --live/--full' }
  if (live) {
    if (typeof authorizedBy !== 'string' || authorizedBy.trim().length === 0) return { kind: 'invalid', code: 2, error: 'live/full requires --authorized-by with a non-empty approval source' }
    if (typeof budgetTurns !== 'string' || !/^[1-9][0-9]*$/.test(budgetTurns) || !Number.isSafeInteger(Number(budgetTurns))) {
      return { kind: 'invalid', code: 2, error: 'live/full requires --budget-turns with a positive safe decimal integer' }
    }
    if (reason !== undefined && reason.trim().length === 0) return { kind: 'invalid', code: 2, error: '--reason must be non-empty when provided' }
  }
  return {
    kind: 'run', code: 0, mode: modeFlag, quiet,
    ...(live ? { authorizedBy: authorizedBy.trim(), budgetTurns: Number(budgetTurns), ...(reason === undefined ? {} : { reason }) } : {}),
  }
}

export function selectedLayers(mode) {
  if (!VALID_MODES.includes(mode)) throw new RangeError(`unknown verify mode: ${String(mode)}`)
  if (mode === 'offline') return ['offline']
  if (mode === 'host') return ['offline', 'host']
  if (mode === 'cli') return ['offline', 'cli']
  return ['offline', 'host', 'cli', 'live']
}

export function modeHelp() {
  return [
    'Usage: node scripts/verify.mjs <mode> [options]',
    '',
    'Modes (choose exactly one):',
    '  --offline                 offline layer only (no real DSH host/CLI/model)',
    '  --host                    offline + isolated installed-DSH/fake-CLI host checks',
    '  --cli                     offline + real CLI non-inference checks only (no host)',
    '  --live | --full           full run; requires explicit --authorized-by and --budget-turns',
    '  --help, -h                show this help without starting any subprocess',
    '  --list                    list step responsibilities and layers without starting any subprocess',
    '  --quiet                   modifier for a run mode; prints summary and failures only',
    '',
    'Live authorization (both required; never inherited from the environment):',
    '  --authorized-by <id>      auditable approval source identifier (not a credential)',
    '  --budget-turns <N>        positive integer cap on real turn/start dispatches',
    '  --reason <text>           optional non-empty audit reason',
    '',
    'Bare verify and bare --quiet are refused with exit 2. Unknown/duplicate/conflicting',
    'flags also exit 2 without starting subprocesses. Live/full remains blocked in this',
    'Step 4b build until Step 25 opens authorized real-probe isolation.',
  ].join('\n')
}

export function classifySpawnResult(result) {
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.error !== undefined) {
    const code = result.error.code
    return { status: code === 'ETIMEDOUT' ? 'TIMEOUT' : 'ERROR', output, detail: String(result.error.message ?? code) }
  }
  if (result.signal !== null && result.signal !== undefined) return { status: 'SIGNAL', output, detail: `terminated by ${result.signal}` }
  return { status: result.status === 0 ? 'PASS' : 'FAIL', output, detail: result.status === 0 ? '' : `exit ${String(result.status)}` }
}

export function validatePlan(plan) {
  if (!Array.isArray(plan) || plan.length === 0) throw new TypeError('verify plan must be a non-empty array')
  const ids = new Set()
  for (const step of plan) {
    if (step === null || typeof step !== 'object') throw new TypeError('verify step must be an object')
    if (typeof step.id !== 'string' || step.id.length === 0) throw new TypeError('verify step needs a stable non-empty id')
    if (ids.has(step.id)) throw new TypeError(`duplicate verify step id: ${step.id}`)
    ids.add(step.id)
    if (typeof step.name !== 'string' || step.name.length === 0) throw new TypeError(`verify step ${step.id} needs a name`)
    if (!LAYERS.includes(step.layer)) throw new TypeError(`verify step ${step.id} has unknown layer: ${String(step.layer)}`)
  }
  for (const step of plan) {
    if (step.requires !== undefined && !Array.isArray(step.requires)) throw new TypeError(`verify step ${step.id} requires must be an array`)
    for (const dep of step.requires ?? []) {
      if (dep === step.id) throw new TypeError(`verify step ${step.id} cannot require itself`)
      if (!ids.has(dep)) throw new TypeError(`verify step ${step.id} requires unknown step: ${String(dep)}`)
    }
  }
  return true
}

export async function executePlan(plan, { mode, runner, onResult = () => {}, beforeLayer } = {}) {
  validatePlan(plan)
  const selected = new Set(selectedLayers(mode))
  const results = new Map(plan.map(step => [step.id, { ...step, status: 'NOT_RUN', ok: false, output: '', elapsed: 0 }]))
  const mark = (step, status, detail = '', extra = {}) => {
    const row = results.get(step.id)
    row.status = status
    row.ok = status === 'PASS'
    row.detail = detail
    Object.assign(row, extra)
    onResult(row)
    return row
  }
  let priorLayerFailed = false
  for (const layer of LAYERS) {
    const layerSteps = plan.filter(step => step.layer === layer && step.final !== true)
    if (!selected.has(layer)) {
      for (const step of layerSteps) mark(step, 'NOT_RUN', `layer ${layer} not selected by --${mode}`)
      continue
    }
    if (priorLayerFailed) {
      for (const step of layerSteps) mark(step, 'BLOCKED', 'an earlier selected layer did not pass')
      continue
    }
    if (beforeLayer !== undefined && layer !== 'offline') {
      let gate
      try { gate = await beforeLayer(layer) } catch (error) { gate = { ok: false, detail: error instanceof Error ? error.message : String(error) } }
      if (gate !== undefined && gate.ok === false) {
        for (const step of layerSteps) mark(step, 'BLOCKED', `pre-${layer} gate failed: ${gate.detail ?? 'fixture digest drift'}`)
        priorLayerFailed = true
        continue
      }
    }
    let layerFailed = false
    for (const step of layerSteps) {
      if (layer !== 'offline' && layerFailed) {
        mark(step, 'BLOCKED', 'an earlier step in this layer did not pass')
        continue
      }
      if (step.blocked !== undefined) {
        mark(step, 'BLOCKED', step.blocked)
        layerFailed = true
        continue
      }
      const missing = (step.requires ?? []).filter(id => results.get(id)?.ok !== true)
      if (missing.length > 0) {
        mark(step, 'BLOCKED', `missing prerequisite: ${missing.join(', ')}`)
        layerFailed = true
        continue
      }
      const started = Date.now()
      let outcome
      try { outcome = await runner(step, { mode, results }) } catch (error) {
        outcome = { status: 'ERROR', output: error instanceof Error ? error.message : String(error) }
      }
      const elapsed = outcome.elapsed ?? (Date.now() - started)
      if (outcome.status === 'PASS') mark(step, 'PASS', outcome.detail ?? '', { output: outcome.output ?? '', elapsed })
      else {
        const status = ['FAIL', 'TIMEOUT', 'SIGNAL', 'ERROR', 'BLOCKED'].includes(outcome.status) ? outcome.status : 'FAIL'
        mark(step, status, outcome.detail ?? '', { output: outcome.output ?? '', elapsed })
        layerFailed = true
      }
    }
    if (layerFailed) priorLayerFailed = true
  }
  for (const step of plan.filter(step => step.final === true)) {
    if (!selected.has(step.layer)) { mark(step, 'NOT_RUN', `layer ${step.layer} not selected by --${mode}`); continue }
    const started = Date.now()
    let outcome
    try { outcome = await runner(step, { mode, results }) } catch (error) { outcome = { status: 'ERROR', output: error instanceof Error ? error.message : String(error) } }
    const elapsed = outcome.elapsed ?? (Date.now() - started)
    const status = outcome.status === 'PASS' ? 'PASS' : ['FAIL', 'TIMEOUT', 'SIGNAL', 'ERROR', 'BLOCKED'].includes(outcome.status) ? outcome.status : 'FAIL'
    mark(step, status, outcome.detail ?? '', { output: outcome.output ?? '', elapsed })
  }
  const rows = plan.map(step => results.get(step.id))
  const selectedRows = rows.filter(row => selected.has(row.layer))
  const exitCode = selectedRows.every(row => row.status === 'PASS') ? 0 : 1
  return { rows, exitCode, selectedLayers: LAYERS.filter(layer => selected.has(layer)), priorLayerFailed }
}
