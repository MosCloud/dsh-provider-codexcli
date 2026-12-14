// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// E0 step 1: load the REAL DSH tool plugins and capture the ToolDefinitions they register.
// Read-only: imports compiled lib/index.js from the installed DSH, calls apply() with a stub context
// and an auto-filled Config (schemastery defaults + type-appropriate values for required fields),
// and records what ctx.tools.register() receives. No network, no codex, no DSH mutation.
import { readdirSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DSH = '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai'
const captured = []
const failures = []

const makeStub = (label) => {
  const fn = function () {}
  return new Proxy(fn, {
    get(_t, prop) {
      if (prop === Symbol.toPrimitive) return () => label
      if (prop === 'then') return undefined
      if (prop === Symbol.iterator) return function* () {}
      if (prop === 'length') return 0
      if (prop === 'name') return label
      return makeStub(`${label}.${String(prop)}`)
    },
    apply() { return makeStub(`${label}()`) },
    construct() { return makeStub(`new ${label}`) },
    has() { return true },
  })
}

// Build a config value from a schemastery schema: use meta.default when present,
// otherwise supply a type-appropriate value for required fields.
function buildValue(schema, depth = 0, key = '') {
  if (!schema || (typeof schema !== 'object' && typeof schema !== 'function') || depth > 6) return undefined
  const { type, meta = {}, dict } = schema
  if (type === 'object') {
    // Schemastery puts a whole-object default (often {}) on the parent; still recurse so
    // required fields inside the dict get values.
    const out = (meta.default !== undefined && typeof meta.default === 'object' && meta.default !== null
      && !Array.isArray(meta.default)) ? { ...meta.default } : {}
    for (const [k, v] of Object.entries(dict ?? {})) {
      const built = buildValue(v, depth + 1, k)
      if (built !== undefined) out[k] = built
    }
    return out
  }
  if (meta.default !== undefined) return meta.default
  switch (type) {
    case 'boolean': return true
    case 'number': return 1000
    case 'string': return /^(source|root|path|dir)$/.test(key) ? '/tmp/e0' : 'e0'
    case 'array': return undefined   // omit; let schemastery defaults apply
    case 'union': return undefined
    default: return undefined
  }
}

function makeCtx(pkg) {
  const toolsStub = {
    register(tool) {
      if (tool && typeof tool === 'object' && typeof tool.name === 'string') {
        captured.push({ pkg, name: tool.name, description: tool.description, parameters: tool.parameters, deferLoading: tool.deferLoading })
      }
      return () => {}
    },
    // Route-gated tools register into their own AgentToolRegistry and include() it.
    include: (reg) => {
      // The registry is included AFTER its effect already registered into it, so read it out.
      if (reg && typeof reg.getAll === 'function') {
        try {
          for (const tool of reg.getAll() ?? []) {
            if (tool && typeof tool.name === 'string') {
              captured.push({ pkg, name: tool.name, description: tool.description, parameters: tool.parameters, deferLoading: tool.deferLoading })
            }
          }
        } catch { /* ignore */ }
      }
      if (reg && typeof reg.register === 'function') {
        const orig = reg.register.bind(reg)
        reg.register = (tool) => {
          if (tool && typeof tool === 'object' && typeof tool.name === 'string') {
            captured.push({ pkg, name: tool.name, description: tool.description, parameters: tool.parameters, deferLoading: tool.deferLoading })
          }
          return orig(tool)
        }
      }
      return () => {}
    },
    setRoot: () => () => {}, selectRoot: () => () => {}, setHosts: () => () => {}, hosts: () => [],
    names: () => ({ known: [] }), getAll: () => [],
  }
  const systemPromptStub = {
    section: () => () => {}, context: () => () => {}, tools: () => () => {},
    getSectionOrder: () => 0, getContextOrder: () => 0, sections: () => [],
  }
  const base = {
    tools: toolsStub, systemPrompt: systemPromptStub,
    logger: { info() {}, warn() {}, error() {}, debug() {}, trace() {} },
    fiber: { state: 1, uid: 'e0' },
    // Run effect callbacks so registrations deferred into an effect actually happen.
    effect: (fn) => {
      if (typeof fn === 'function') {
        try { const r = fn(); if (typeof r === 'function') return () => {} } catch { /* ignore */ }
      }
      return () => {}
    },
    // Run inject callbacks so route-gated tools (e.g. web_search via addWhenRouteReady) register.
    inject: (_deps, fn) => {
      if (typeof fn === 'function') { try { fn(makeCtx('inject-scope')) } catch (e) { /* route-gated tools may throw */ } }
      return { dispose: () => {} }
    },
    on: () => () => {}, once: () => () => {}, emit: () => {},
    get: () => makeStub('ctx.get'), set: () => {}, registry: makeStub('registry'), plugin: () => {},
  }
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop]
      if (typeof prop === 'symbol') return undefined
      return makeStub(`ctx.${String(prop)}`)
    },
    has() { return true },
  })
}

const pkgs = readdirSync(DSH).filter(p => p.startsWith('dsh-tool-') || p === 'dsh-agent-tool-presentation')
  .filter(p => existsSync(join(DSH, p, 'lib', 'index.js')))

for (const pkg of pkgs) {
  try {
    const mod = await import(join(DSH, pkg, 'lib', 'index.js'))
    if (typeof mod.apply !== 'function') { failures.push({ pkg, why: 'no apply export' }); continue }
    let config
    if (mod.Config) {
      const raw = buildValue(mod.Config)
      if (raw && typeof raw === 'object' && 'agentPreset' in raw && 'allowedAgentPresets' in raw) {
        raw.allowedAgentPresets = [raw.agentPreset]
      }
      try { config = mod.Config(raw) } catch { config = raw }
    }
    const before = captured.length
    try { await mod.apply(makeCtx(pkg), config) }
    catch (e) { failures.push({ pkg, why: `apply threw after ${captured.length - before} tools: ${String(e?.message ?? e).slice(0, 120)}` }) }
  } catch (e) {
    failures.push({ pkg, why: `import failed: ${String(e?.message ?? e).slice(0, 120)}` })
  }
}

const seen = new Map()
for (const t of captured) if (!seen.has(t.name)) seen.set(t.name, t)
const tools = [...seen.values()]
const dynamicTools = tools.map(t => ({
  type: 'function', name: t.name, description: t.description ?? '', inputSchema: t.parameters ?? {},
  ...(t.deferLoading === true ? { deferLoading: true } : {}),
}))
const json = JSON.stringify(dynamicTools)
writeFileSync(new URL('../logs/e0-real-tools.json', import.meta.url),
  JSON.stringify({ count: tools.length, jsonChars: json.length, tools: dynamicTools, failures, capturedTotal: captured.length }, null, 1))
console.log('packages scanned :', pkgs.length)
console.log('registrations    :', captured.length, '→ unique tools:', tools.length)
console.log('dynamicTools JSON:', json.length, 'chars')
console.log('failures         :', failures.length)
for (const f of failures) console.log('  -', f.pkg, '|', f.why)
console.log('\ntools:', tools.map(t => t.name).sort().join(', '))
