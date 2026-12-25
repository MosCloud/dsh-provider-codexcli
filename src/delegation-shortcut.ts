/** Short, catalog-driven command syntax. Local rules only; no inference or persistence. */
import { title } from './delegation-task.ts'

export interface ModelRow { id: string; name?: string }
export interface ProviderRow { id: string; name: string }
export interface CodexShortcut {
  model: string
  effort?: string
  prompt: string
  label: string
  display: { model: string }
}
export interface DelegateShortcut {
  provider: string
  model: string
  prompt: string
  label: string
  display: { provider: string; model: string }
}

const ALIASES = ['terra', 'sol', 'astra'] as const
const EFFORT: Record<string, string> = {
  low: 'low', medium: 'medium', high: 'high', auto: 'auto',
  低: 'low', 中: 'medium', 高: 'high',
}
const SEPARATOR = /^[\s，,、：:]+/u
const ACTION = /^(?:评审|检查|分析|复核|测试|优化|修复|实现|总结|解释|对比|比较|翻译|改写|整理|验证|部署|排查|梳理|看看|读|写|查|跑|生成|设计|评估|调查|研究|处理|做|帮|请|给|把|对|用)/u
const TOKENS = /[\s\-_./·|]+/u

const clean = (name: string) => name.split(/[·|（(]/u, 1)[0].trim()
const tokens = (value: string) => value.toLowerCase().split(TOKENS).filter(Boolean)
const series = (value: string) => tokens(clean(value)).at(-1)
const wordBoundary = (next: string | undefined) => next === undefined || !/[\w/-]/u.test(next)
const headBoundary = (next: string | undefined) => next === undefined
  || /[\s，,、：:。！？!?"'（(]|\p{Script=Han}/u.test(next)

function parseEffort(input: string) {
  const rest = input.trimStart()
  // Only effort words; unknown levels are still passed to the native tool validation.
  const english = /^(low|medium|high|auto|xhigh|minimal)(?=$|[\s，,、：:。！？!?])/iu.exec(rest)
  if (english) {
    const word = english[1].toLowerCase()
    return { effort: EFFORT[word] ?? word, rest: rest.slice(english[0].length) }
  }
  // Chinese effort always requires the explicit “推理强度” marker.
  const chinese = /^(低|中|高)推理强度/u.exec(rest)
  if (chinese) return { effort: EFFORT[chinese[1]], rest: rest.slice(chinese[0].length) }
  return undefined
}

function matchCodexModel(head: string, rows: readonly ModelRow[], all: readonly ModelRow[], aliasesOnly: boolean) {
  if (!aliasesOnly) {
    // Exact ID priority, including disabled IDs so they never fall back to an alias.
    const ids = [...all].sort((a, b) => b.id.length - a.id.length)
    for (const row of ids) {
      if (head.toLowerCase().startsWith(row.id.toLowerCase()) && wordBoundary(head[row.id.length])) {
        return { id: row.id, rest: head.slice(row.id.length), display: undefined }
      }
    }
    const named = rows.filter(row => row.name
      && head.toLowerCase().startsWith(row.name.toLowerCase())
      && wordBoundary(head[row.name.length]))
    if (named.length) {
      const longest = Math.max(...named.map(row => row.name!.length))
      const tied = named.filter(row => row.name!.length === longest)
      if (tied.length !== 1) throw new Error('模型不可用或名称不唯一，请指定完整模型 ID。')
      return { id: tied[0].id, rest: head.slice(longest), display: undefined }
    }
  }
  const alias = /^(terra|sol|astra)(?![\w-])/iu.exec(head)
  if (!alias) return undefined
  const word = alias[1].toLowerCase()
  const hits = rows.filter(row => series(row.name ? clean(row.name) : row.id) === word)
  if (!hits.length) throw new Error('该简称当前不可用或未启用，请指定完整模型 ID。')
  if (hits.length > 1) throw new Error('简称对应多个可用模型，请指定完整 ID：' + hits.map(row => row.id).join('、') + '。')
  return { id: hits[0].id, rest: head.slice(alias[0].length), display: word[0].toUpperCase() + word.slice(1) }
}

/** Resolve one complete model argument for a structured call using the same ID/name/alias rules. */
export function resolveCodexModel(value: string, visible: readonly ModelRow[], all: readonly ModelRow[]) {
  const head = value.trim()
  if (!head) throw new Error('模型不可用或名称不唯一，请指定完整模型 ID。')
  const match = matchCodexModel(head, visible, all, false)
  if (!match || match.rest.trim().length > 0) throw new Error('模型不可用或名称不唯一，请指定完整模型 ID。')
  if (!visible.some(row => row.id === match.id)) throw new Error('该模型 ID 不可用，请启用该模型或指定其他模型 ID。')
  return match.id
}

/** Discussion about models is plain text even when those models are disabled. */
function isDiscussion(head: string, all: readonly ModelRow[]) {
  const match = /^(terra|sol|astra)(?![\w-])\s*(?:和|与|及|跟|vs\.?|versus)\s*([^\s，,、：:]+)/iu.exec(head)
  if (!match) return false
  const second = match[2].toLowerCase()
  return (ALIASES as readonly string[]).some(alias => second.startsWith(alias))
    || all.some(row => {
      const word = series(row.name ? clean(row.name) : row.id)
      return !!word && second.startsWith(word)
    })
}

/** null means no selection cue: keep the original text as an ordinary task. */
export function parseCodexShortcut(raw: string, rows: readonly ModelRow[], all: readonly ModelRow[]): CodexShortcut | null {
  const head = raw.trimStart()
  if (!head) return null
  const marker = /^(?:派发一个|用)\s*/u.exec(head)
  if (!marker && isDiscussion(head, all)) return null
  const start = marker ? head.slice(marker[0].length) : head
  const match = matchCodexModel(start, rows, all, !marker)
  if (!match) return null
  const effort = parseEffort(match.rest)
  const explicitSeparator = /^[，,、：:]/u.test(match.rest)
  const rest = (effort ? effort.rest : match.rest).replace(SEPARATOR, '').trimStart()
  if (!rest) throw new Error('已指定选型，请补充任务内容；原样发送可写“-- ' + head + '”。')
  if (!marker && !effort && !explicitSeparator) {
    if (!ACTION.test(rest)) {
      const name = match.display ?? series(rows.find(row => row.id === match.id)?.name ?? match.id) ?? match.id
      const label = name[0].toUpperCase() + name.slice(1)
      throw new Error('指定模型可写“用 ' + label + ' 评审代码”，原样发送可写“-- ' + head + '”。')
    }
  }
  return {
    model: match.id, effort: effort?.effort, prompt: rest,
    label: title(rest.split(/[\r\n\u2028\u2029]/u, 1)[0]),
    display: { model: match.display ?? describeCodexModel(match.id, rows) },
  }
}

export function canonicalProvider(value: string, rows: readonly ProviderRow[]) {
  const token = value.toLowerCase()
  let hits = rows.filter(row => row.id.toLowerCase() === token)
  if (!hits.length) hits = rows.filter(row => row.name.toLowerCase() === token)
  if (hits.length !== 1) throw new Error('提供方不可用或名称不唯一，请指定完整提供方 ID。')
  return hits[0]
}

export function resolveDelegateProvider(raw: string, providers: readonly ProviderRow[]) {
  const match = /^([^\s，,、：:]+)[\s，,、：:]+([\s\S]*)$/u.exec(raw.trimStart())
  if (!match) return undefined
  const token = match[1].toLowerCase()
  const exact = providers.filter(row => row.id.toLowerCase() === token)
  const hits = exact.length ? exact : providers.filter(row => row.name.toLowerCase() === token)
  if (!hits.length) return undefined
  if (hits.length > 1) throw new Error('提供方名称不唯一，请指定完整 ID：' + hits.map(row => row.id).join('、') + '。')
  return { provider: hits[0].id, display: hits[0].name, rest: match[2] }
}

function preferBase(rows: readonly ModelRow[]) {
  const base = rows.filter(row => !row.id.includes('/'))
  return base.length === 1 ? base : rows
}

/** Exact IDs and full display names only; never guess a shorter name. */
function matchExactDelegate(value: string, rows: readonly ModelRow[]) {
  const text = value.trim()
  const norm = text.toLowerCase()
  if (!norm) return []
  let hits = rows.filter(row => row.id === text)
  if (!hits.length) hits = rows.filter(row => row.id.toLowerCase() === norm)
  if (hits.length) return hits
  hits = rows.filter(row => clean(row.name ?? '').toLowerCase() === norm || row.name?.toLowerCase() === norm)
  return hits.length ? preferBase(hits) : []
}

/** Full IDs/names use the full catalogue; short names only the allowed candidates. */
function delegateCandidates(value: string, full: readonly ModelRow[], allowed: readonly ModelRow[]) {
  const exact = matchExactDelegate(value, full)
  if (exact.length) return exact
  const word = value.trim().toLowerCase()
  return allowed.filter(row => tokens(clean(row.name ?? '')).includes(word) || tokens(row.id).includes(word))
}

export function resolveDelegateModel(value: string, full: readonly ModelRow[], allowed: readonly ModelRow[]) {
  const hits = delegateCandidates(value, full, allowed)
  if (!hits.length) throw new Error('模型不可用或名称不唯一，请指定完整模型 ID。')
  if (hits.length > 1) throw new Error('有多个可用模型，请指定完整 ID：' + hits.map(row => row.id).join('、') + '。')
  return hits[0].id
}

export function describeDelegateModel(id: string, rows: readonly ModelRow[]) {
  if (id.includes('/')) return id // keep the channel identity visible
  const name = rows.find(row => row.id === id)?.name
  return clean(name ?? id) || id
}

export function describeCodexModel(id: string, rows: readonly ModelRow[], alias?: string) {
  if (alias) return alias
  const name = rows.find(row => row.id === id)?.name
  if (!name) return id
  const versioned = /^GPT-[\d.]+[\s-]+(.+)$/iu.exec(name)
  return versioned ? versioned[1] : clean(name) || id
}

export function describeProvider(id: string, providers: readonly ProviderRow[]) {
  return providers.find(row => row.id === id)?.name ?? id
}

/** Match catalogue names/IDs at the head; short names only within allowed candidates. */
export function parseDelegateModel(raw: string, provider: string, displayProvider: string,
  full: readonly ModelRow[], allowed: readonly ModelRow[]): DelegateShortcut {
  const head = raw.trimStart()
  const lowered = head.toLowerCase()
  const quoted = /^(?:"([^"\r\n]+)"|'([^'\r\n]+)')\s*([\s\S]*)$/u.exec(head)
  const candidates: { text: string; after: string }[] = []
  if (quoted) {
    const value = quoted[1] ?? quoted[2]
    if (matchExactDelegate(value, full).length) candidates.push({ text: value, after: quoted[3] })
  } else {
    const seen = new Set<string>()
    for (const row of full) {
      for (const text of [row.id, row.name, clean(row.name ?? '')]) {
        if (!text || seen.has(text.toLowerCase()) || !lowered.startsWith(text.toLowerCase())
          || !headBoundary(head[text.length])) continue
        seen.add(text.toLowerCase())
        if (matchExactDelegate(text, full).length) candidates.push({ text, after: head.slice(text.length) })
      }
    }
    const words = new Set<string>()
    for (const row of allowed) for (const word of [...tokens(clean(row.name ?? '')), ...tokens(row.id)]) {
      if (word.length >= 2) words.add(word)
    }
    for (const word of words) {
      if (!lowered.startsWith(word) || !headBoundary(head[word.length])) continue
      if (/^\s+[A-Za-z0-9]/u.test(head.slice(word.length))) continue // multi-word head needs a full name
      if (allowed.some(row => tokens(clean(row.name ?? '')).includes(word) || tokens(row.id).includes(word))) {
        candidates.push({ text: word, after: head.slice(word.length) })
      }
    }
  }
  candidates.sort((a, b) => b.text.length - a.text.length)
  const best = candidates[0]
  if (!best) throw new Error('未识别模型，请指定完整模型 ID；完整参数可写“/delegate --provider '
    + provider + ' --model ID -- 任务”。')
  const hits = delegateCandidates(best.text, full, allowed)
  if (!hits.length) throw new Error('宿主未授权该子任务模型。')
  if (hits.length > 1) throw new Error('有多个可用模型，请指定完整 ID：'
    + hits.map(row => row.id).join('、') + '。')
  const prompt = best.after.replace(SEPARATOR, '').trimStart()
  if (!prompt) throw new Error('已指定选型，请补充任务内容；原样发送可写“/delegate --provider '
    + provider + ' --model ' + hits[0].id + ' -- 任务”。')
  return {
    provider, model: hits[0].id, prompt, label: title(prompt.split(/[\r\n\u2028\u2029]/u, 1)[0]),
    display: { provider: displayProvider, model: describeDelegateModel(hits[0].id, full) },
  }
}
