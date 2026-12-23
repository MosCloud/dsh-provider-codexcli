/** Explicit stable-ID verify plan. Unknown/renamed scripts must be added here; no default layer fallback. */
import { join, resolve } from 'node:path'

const LIB_DEPS = ['build', 'version-offline']
const spec = (id, name, script, layer, extra = {}) => ({ id, name, script, layer, ...extra })

export const PRODUCTION_STEPS = Object.freeze([
  spec('typecheck', 'typecheck', 'tsc-typecheck', 'offline'),
  spec('build', 'build', 'tsc-build', 'offline'),
  spec('lost-frame', 'lost frame check', 'probe/scripts/p0-lost-frame-check.mjs', 'offline', { requires: ['build'] }),
  spec('locale', 'locale check', 'scripts/check-locale.mjs', 'offline'),
  spec('empty-config', 'empty config check', 'probe/scripts/i0-empty-config-check.mjs', 'offline', { requires: ['build'] }),
  spec('defaults', 'factory defaults match the schema', 'scripts/check-defaults.mjs', 'offline'),
  spec('lib-current', 'built output is current', 'scripts/check-lib-current.mjs', 'offline', { requires: ['build'] }),
  spec('embedded-runtime', 'embedded settings runtime', 'scripts/check-client-runtime.mjs', 'offline', { requires: ['build'] }),
  spec('version-offline', 'version guard (offline)', 'scripts/check-versions.mjs', 'offline', { extraArgs: ['--offline'] }),
  spec('schema', 'codex schema check', 'scripts/check-codex-schema.mjs', 'offline', { requires: ['build', 'version-offline'] }),
  spec('protocol', 'v0.1.1 protocol contract check', 'probe/scripts/v011-protocol-contract-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('upgrade-tools', 'upgrade probe self-test', 'scripts/check-upgrade-tools.mjs', 'offline', { requires: LIB_DEPS }),
  spec('client-render', 'client render smoke', 'probe/scripts/d0-client-render-smoke.mjs', 'offline', { requires: LIB_DEPS }),
  spec('react-settings', 'v0.2.3 real React settings component', 'probe/scripts/v023-ui-react-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('settings-integration', 'v0.2.3 settings integration', 'probe/scripts/v023-settings-integration-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('catalog-refresh', 'v0.2.3 catalogue refresh', 'probe/scripts/v023-catalog-refresh-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('aux-ownership', 'v0.1.1 auxiliary ownership check', 'probe/scripts/v011-aux-ownership-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('store-contract', 'v0.1.1 store contract check', 'probe/scripts/v011-store-contract-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('execution-coordinator', 'v0.1.1 execution coordinator check', 'probe/scripts/v011-execution-coordinator-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('context-projection', 'v0.1.2 context projection check', 'probe/scripts/v012-context-projection-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('agent-route', 'v0.2 agent route check', 'probe/scripts/v020-agent-route-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('agent-answer', 'v0.2 agent answer check', 'probe/scripts/v020-agent-answer-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('agent-activity', 'v0.2 agent activity check', 'probe/scripts/v020-agent-activity-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('version-host', 'version guard (host)', 'scripts/check-versions.mjs', 'host', { extraArgs: ['--host'], requires: ['build', 'version-offline'] }),
  spec('agent-integration', 'v0.2 agent integration check', 'probe/scripts/v020-agent-integration-check.mjs', 'host', { requires: ['version-host'] }),
  spec('agent-ui', 'v0.2 agent UI check', 'probe/scripts/v020-agent-ui-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('display-lifecycle', 'v0.1.1 display lifecycle check', 'probe/scripts/v011-display-lifecycle-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('version-cli', 'version guard (cli)', 'scripts/check-versions.mjs', 'cli', { extraArgs: ['--cli'], requires: ['version-offline'] }),
  spec('model-policy', 'model policy check', 'probe/scripts/e0-model-policy-check.mjs', 'cli', { blocked: 'Step 25 must first add hard RPC whitelist + independent temporary CODEX_HOME for e0; not executed in 4b', requires: ['version-cli'] }),
  spec('turn-input', 'turn input check', 'probe/scripts/f0-turn-input-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('image-dispatch', 'v0.3.3 image dispatch check', 'probe/scripts/v033-image-dispatch-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('resume-binding', 'resume binding check', 'probe/scripts/9c-resume-binding-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('binding-persistence', 'binding persistence check', 'probe/scripts/9d-binding-persistence-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('session-surface', 'session surface check', 'probe/scripts/9e-session-surface-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('thread-filing', 'thread filing check', 'probe/scripts/9a-thread-filing-check.mjs', 'live', { blocked: 'Step 25/29 real thread-filing authorization/isolation not open; live entry remains disabled', requires: ['version-cli'] }),
  spec('client-injection', 'client injection check', 'probe/scripts/d0-inject-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('rpc-deadline', 'rpc deadline check', 'probe/scripts/h0-rpc-deadline-check.mjs', 'offline', { requires: LIB_DEPS }),
  spec('settings-live', 'settings live check', 'probe/scripts/g0-settings-live-check.mjs', 'live', { blocked: 'Step 25 real lifecycle authorization/isolation not open; live entry remains disabled', requires: ['version-host', 'build'] }),
  spec('settings-live-host-arm', 'settings live fake-path host arm', 'probe/scripts/g0-settings-live-check.mjs', 'host', { extraArgs: ['--fake-path'], requires: ['version-host'] }),
  spec('removed-name-sweep', 'removed-name sweep', null, 'offline', { kind: 'removed-sweep' }),
  spec('package-shape', 'package shape', null, 'offline', { kind: 'package-shape' }),
  spec('fixture-digests', 'fixture digests', null, 'offline', { kind: 'digest', final: true }),
])

export function buildProductionPlan(root) {
  const tsc = join(resolve(root), 'node_modules/typescript/bin/tsc')
  return PRODUCTION_STEPS.map(step => {
    if (step.script === null) return { ...step, requires: step.requires ?? [] }
    let args
    if (step.script === 'tsc-typecheck') args = [tsc, '--noEmit', '-p', 'tsconfig.json']
    else if (step.script === 'tsc-build') args = [tsc, '-p', 'tsconfig.build.json']
    else args = [step.script, ...(step.extraArgs ?? [])]
    return { ...step, command: process.execPath, args, requires: step.requires ?? [] }
  })
}
