#!/usr/bin/env node
// Source and module-shape invariants for the production v0.2.3 client.
//
// Real ReactDOM interaction coverage lives in v023-ui-react-check.mjs; this gate
// keeps the source-level contracts the old render smoke protected (theme tokens,
// hairlines, focus visibility, version sync, embedded runtime markers) and pins
// the production slot to V023Section after the legacy save/revert UI removal.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const clientPath = process.env.D0_CLIENT ?? join(root, 'client.js')
const src = readFileSync(clientPath, 'utf8')
const stripComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
let failed = 0
const check = (ok, label, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`)
  if (!ok) failed += 1
}

// 1. The module is a valid classic script.
let parses = true
try { new vm.Script(src, { filename: clientPath }) } catch { parses = false }
check(parses, 'client source parses as a classic script')

// 2. No inline outline reset removes the theme focus ring.
check(!/outline\s*:\s*(?:['"]none['"]|none\b|0\b)/.test(stripComments(src)), 'no outline override')

// 3. Radius fallbacks mirror the theme values the panel uses.
const radii = { 'radius-sm': '8px', 'radius-lg': '16px', 'radius-xl': '20px' }
const badRadii = Object.entries(radii).filter(([token, value]) => !src.includes(`--dsw-${token}, ${value}`))
check(badRadii.length === 0, 'radius fallbacks mirror base.css', badRadii)

// 4. Colour literals only appear as var() fallbacks.
const VAR_FORM = /var\(\s*--[\w-]+\s*,\s*(?:[^()]|\([^()]*\))*\)/g
const withoutTokens = src.replace(VAR_FORM, '')
check(!/rgba?\(|hsla?\(|#[0-9a-fA-F]{3,8}\b/.test(withoutTokens), 'no bare colour literals')

// 5. The removed catalogue reader must not leave its phantom parameter contract.
check(!/@param force\b/.test(src), 'no phantom @param in the catalogue reader')

// 6. Hairlines go through the DPR-aware token, never literal 0.5px borders.
const hairlineCode = stripComments(src)
const withoutHairline = hairlineCode.replace(/var\(\s*--dsh-hairline-width\s*,\s*[\d.]+px\s*\)/g, '')
const bareHairline = /\b0\.5px\b/.test(withoutHairline)
const numericHairline = /(?:border|borderTop|borderBottom|borderLeft|borderRight|borderWidth|borderTopWidth|borderBottomWidth|borderLeftWidth|borderRightWidth)\s*:\s*['"`]?0\.5\b/.test(hairlineCode)
const usesHairline = /var\(\s*--dsh-hairline-width\s*,/.test(hairlineCode)
check(!bareHairline && !numericHairline && usesHairline, 'no bare hairline widths')

// 7. Code font uses the composed theme variable.
check(src.includes('var(--ds-font-family-code'), 'code font token')

// 8. Version constant is synced from package.json by build.
const versionMatch = /const PLUGIN_VERSION = '([^']+)'/.exec(src)
check(versionMatch !== null && versionMatch[1] === pkg.version, 'plugin version matches package.json', { client: versionMatch?.[1], package: pkg.version })

// 9. Production settings.section slot registers the new Flat Ledger directly.
const slotDirect = /\?\s*V023Section\b/.test(src) && /h\(V023Section,\s*props\)/.test(src)
check(slotDirect, 'production slot registers V023Section')
check(!/function ModelPicker\b/.test(src) && !/function Section\s*\(/.test(src), 'legacy settings components removed')
check(!/const loadCatalogue\s*=/.test(src) && !/refreshCatalogue\s*=/.test(src), 'old refresh and draft state machine removed')

// 10. Activity has exactly one home in the transcript, never a separate clock.
check(src.includes('function TurnActivity(props)') && src.includes('AGENT_ACTIVITY_REMOTE')
  && src.includes('remote.$mount') && src.includes('const readActivity =')
  && src.includes("name: 'conversation.chat.node'") && src.includes("groupTree: marked ? 'process' : 'turn'"),
'turn node and dynamic activity remote preserved')
check(!/conversation\.chat\.turnTail|conversation\.input\.dock|data-codex-(live|tail)|\b(?:LiveSteps|AgentStepsTail|elapsed)\b/.test(src),
  'no legacy activity dock, answer tail or second clock')

// 11. Exactly one embedded runtime region exposes the five tested modules.
const starts = (src.match(/@generated v023-settings-runtime:start/g) ?? []).length
const ends = (src.match(/@generated v023-settings-runtime:end/g) ?? []).length
const generatedStart = src.indexOf('@generated v023-settings-runtime:start'); const generatedEnd = src.indexOf('@generated v023-settings-runtime:end')
const generatedRegion = generatedStart >= 0 && generatedEnd > generatedStart ? src.slice(generatedStart, generatedEnd) : ''
const runtimeShape = /return \{ refresh: load\("\.\/settings-refresh\.js"\), controller: load\("\.\/settings-controller\.js"\), coordinator: load\("\.\/settings-refresh-coordinator\.js"\), bridge: load\("\.\/settings-client-bridge\.js"\), catalogClient: load\("\.\/settings-catalog-client\.js"\) \}/.test(generatedRegion)
check(starts === 1 && ends === 1 && runtimeShape, 'single embedded settings runtime region', { starts, ends })

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
