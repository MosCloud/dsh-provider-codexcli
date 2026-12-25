/** Single-source renderer/checker for the human probe index; verify never auto-writes it. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PRODUCTION_STEPS } from './verify-plan.mjs'

export const PROBE_INDEX_START = '<!-- probe-index:start (generated from scripts/lib/verify-plan.mjs; manual refresh: node scripts/check-probe-index.mjs --write) -->'
export const PROBE_INDEX_END = '<!-- probe-index:end -->'

export function buildProbeInventory(root = process.cwd()) {
  const dir = join(resolve(root), 'probe/scripts')
  const files = readdirSync(dir, { recursive: true }).filter(name => typeof name === 'string' && /\.(mjs|sh)$/.test(name)).map(name => name.split('\\').join('/')).sort()
  const byScript = new Map()
  for (const step of PRODUCTION_STEPS) {
    if (typeof step.script !== 'string' || !step.script.startsWith('probe/scripts/')) continue
    const name = step.script.slice('probe/scripts/'.length)
    if (!byScript.has(name)) byScript.set(name, [])
    byScript.get(name).push(step)
  }
  const missingFiles = [...byScript.keys()].filter(name => !files.includes(name))
  const defaultFiles = files.filter(name => byScript.has(name))
  const fixtures = files.filter(name => name.includes('/') || /^v020-fake-/.test(name))
  const nonDefault = files.filter(name => !byScript.has(name) && !fixtures.includes(name))
  const v023 = files.filter(name => /^v023-/.test(name))
  const v023Default = v023.filter(name => byScript.has(name))
  const v023Independent = v023.filter(name => !byScript.has(name))
  const v020 = files.filter(name => /^v020-/.test(name) && !fixtures.includes(name))
  const v020Default = v020.filter(name => byScript.has(name))
  const maintained = nonDefault.filter(name => /^(v0(11|12|20|23|24|30|31|38)-|v031[013]-|v100-|9[bde]-|i[67]-)/.test(name))
  const remain = nonDefault.filter(name => !maintained.includes(name))
  return { files, byScript, missingFiles, defaultFiles, fixtures, nonDefault, v023, v023Default, v023Independent, v020, v020Default, maintained, remain }
}

export function renderProbeIndex(root = process.cwd()) {
  const inv = buildProbeInventory(root)
  const layers = Object.fromEntries(['offline', 'host', 'cli', 'live'].map(layer => [layer, PRODUCTION_STEPS.filter(step => step.layer === layer).length]))
  const lines = [PROBE_INDEX_START,
    '## 探针索引（单源生成）',
    '',
    `清单源 \`scripts/lib/verify-plan.mjs\`：**38 项原始职责／${PRODUCTION_STEPS.length} 个调度条目**（${Object.entries(layers).map(([k, v]) => `${k} ${v}`).join('、')}）。下面的默认/独立分类由当前步骤清单与磁盘文件自动核对；本区由独立只读命令 \`node scripts/check-probe-index.mjs\` 校验（未接入 verify），仅人工执行 \`--write\` 更新。`]
  lines.push('', `### 默认 verify 调度（${PRODUCTION_STEPS.filter(step => typeof step.script === 'string' && step.script.startsWith('probe/scripts/')).length} 个调度步骤，分布在 ${inv.defaultFiles.length} 个探针文件）`, '')
  for (const step of PRODUCTION_STEPS) {
    if (typeof step.script !== 'string' || !step.script.startsWith('probe/scripts/')) continue
    const status = step.blocked === undefined ? '可运行' : `BLOCKED（${step.blocked}）`
    const args = step.extraArgs?.length ? ` args=${step.extraArgs.join(' ')}` : ''
    lines.push(`- \`${step.script.slice('probe/scripts/'.length)}\` — ${step.id} [${step.layer}] ${status}${args} deps=${step.requires?.join(',') ?? ''}`)
  }
  lines.push('', `### 独立维护探针（非默认 verify；共 ${inv.maintained.length} 个）`, '')
  for (const name of inv.maintained) lines.push(`- \`${name}\``)
  lines.push('', `### 历史快照/其他非默认辅助（共 ${inv.remain.length} 个；保留取证用途，不接入默认 verify）`, '')
  for (const name of inv.remain) lines.push(`- \`${name}\``)
  lines.push('', `### 固定夹具/辅助脚本（共 ${inv.fixtures.length} 个）`, '')
  for (const name of inv.fixtures) lines.push(`- \`${name}\``)
  lines.push('', `### 口径核对`, '',
    `- v0.2.0 探针 ${inv.v020.length} 个，其中默认 verify ${inv.v020Default.length} 个：${inv.v020Default.map(n => `\`${n}\``).join('、')}。`,
    `- v0.2.3 探针共 ${inv.v023.length} 个＝默认 ${inv.v023Default.length} 个 + 独立 ${inv.v023Independent.length} 个。默认：${inv.v023Default.map(n => `\`${n}\``).join('、')}。独立：${inv.v023Independent.map(n => `\`${n}\``).join('、')}。`,
    '- 依赖口径：纯离线探针只需 Node/npm 与构建产物；`zstd` 用于部分 session/Agent 探针解压日志；`sqlite3` 用于部分真实 CLI/假 SQLite 夹具；host 层需要已安装 DSH 宿主；`--cli` 层的真实 CLI 版本检查需要已安装 Codex CLI，但不需要模型/账号授权；真实模型推理/live 才需要账号额度与显式授权，当前真实 e0/live 保持 BLOCKED/NOT RUN。',
    PROBE_INDEX_END)
  return { markdown: lines.join('\n'), inventory: inv }
}

export function checkProbeIndex(root = process.cwd()) {
  const readmePath = join(resolve(root), 'probe/README.md')
  const current = readFileSync(readmePath, 'utf8')
  const start = current.indexOf(PROBE_INDEX_START)
  const end = current.indexOf(PROBE_INDEX_END)
  const inv = buildProbeInventory(root)
  const errors = []
  if (inv.missingFiles.length > 0) errors.push(`verify-plan references missing probe files: ${inv.missingFiles.join(', ')}`)
  if (inv.v020Default.length !== 5 || inv.v020.length !== 5) errors.push(`v0.2.0 probe classification must be 5 default / 0 independent, got ${inv.v020Default.length}/${inv.v020.length - inv.v020Default.length}`)
  if (inv.v023Default.length !== 3 || inv.v023Independent.length !== 5) errors.push(`v0.2.3 probe classification must be 3 default + 5 independent, got ${inv.v023Default.length}+${inv.v023Independent.length}`)
  if (start < 0 || end < start) errors.push('probe/README.md lacks probe-index markers')
  else {
    const expected = renderProbeIndex(root).markdown
    const actual = current.slice(start, end + PROBE_INDEX_END.length)
    const lf = text => text.replace(/\r\n/g, '\n')
    if (lf(actual) !== lf(expected)) errors.push('probe/README.md generated index differs from scripts/lib/verify-plan.mjs/probe files (run --write explicitly)')
  }
  return { ok: errors.length === 0, errors, inventory: inv }
}

export function writeProbeIndex(root = process.cwd()) {
  const readmePath = join(resolve(root), 'probe/README.md')
  const current = readFileSync(readmePath, 'utf8')
  const rendered = renderProbeIndex(root).markdown
  const start = current.indexOf(PROBE_INDEX_START), end = current.indexOf(PROBE_INDEX_END)
  if (start < 0 || end < start) throw new Error('probe/README.md lacks probe-index markers')
  const eol = current.includes('\r\n') ? '\r\n' : '\n'
  const styled = eol === '\n' ? rendered : rendered.replace(/\n/g, '\r\n')
  writeFileSync(readmePath, current.slice(0, start) + styled + current.slice(end + PROBE_INDEX_END.length))
}
