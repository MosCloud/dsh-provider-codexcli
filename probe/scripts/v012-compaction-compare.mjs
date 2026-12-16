#!/usr/bin/env node
// v0.1.2 Step 2C (offline only): compare raw compaction helper input with a
// narrowly trimmed candidate. Nothing here is wired into the adapter.
import { projectAuxiliaryRequest } from '../../lib/request-projection.js'

const COMPACTION_INSTRUCTION = [
  'You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.',
  '',
  'Include:',
  '- Current progress and key decisions made',
  '- Important context, constraints, or user preferences',
  '- What remains to be done (clear next steps)',
  '- Any critical data, examples, or references needed to continue',
  '',
  'Be concise, structured, and focused on helping the next LLM seamlessly continue the work.',
  '',
  '- Output only the checkpoint text: do not call any tool.',
  '- If the conversation contains an earlier <compacted-summary> block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.',
  '',
].join('\n')

const DROP_SECTIONS = new Set([
  'tool:bash', 'tool:read', 'tool:write', 'tool:edit', 'tool:apply_patch', 'tool:glob', 'tool:grep',
  'tool:jobs', 'tool:pty', 'tool:pty-panel', 'tool:web_search', 'tool:web_fetch', 'tool:goal',
  'tool:workflow', 'tool:subagent', 'tool:pwsh', 'tool:session-query', 'tool:ralph',
  'computer-use:dsh-cua', 'tools:ptc-only', 'tools:sdk', 'timeline:planning', 'timeline:maintenance',
])
const REPLACEMENTS = new Map([
  ['context:file-reference', 'Tokens prefixed with @ are paths the user explicitly referenced. Relative paths resolve from the workspace root; absolute paths identify files or directories on the host. A trailing slash marks a directory: list it when its contents matter. Anything else is a file. Do not claim to have inspected a file or directory before actually reading it.'],
  ['ui:deliverable-file-references', 'When referring to local files or images in your reply, use Markdown links with absolute paths; enclose paths containing spaces in angle brackets. Do not claim a `present` tool or file-card capability on this route.'],
  ['team:policy', 'Other agents may work in the same workspace. Preserve their changes, respect the assigned write scope, and avoid conflicting edits.'],
])

let failures = 0
const check = (ok, label, detail = '') => {
  if (!ok) {
    failures += 1
    console.log(`FAIL  ${label}${detail === '' ? '' : `  ${detail}`}`)
  }
}
const block = text => ({ type: 'text', text })
const user = (text, source) => ({ role: 'user', content: [block(text)], ...source === undefined ? {} : { source } })
const assistant = text => ({ role: 'assistant', content: [block(text)] })
const toolResult = (id, text) => ({ role: 'tool', content: [block(text)], toolCallId: id, isError: false, source: { kind: 'tool', callId: id } })
const repeated = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix} item ${index + 1}.`).join(' ')
const PTC_RESET = `<system-reminder>\nThis session has a fresh persistent PTC environment for \`cua_run_code\`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work.\n</system-reminder>`

const sections = [
  { name: 'tool:bash', text: repeated('BASH_TOOL_GUIDANCE', 90) },
  { name: 'tool:read', text: repeated('READ_TOOL_GUIDANCE', 35) },
  { name: 'tool:workflow', text: repeated('WORKFLOW_TOOL_GUIDANCE', 24) },
  { name: 'tools:sdk', text: repeated('SDK_TOOL_GUIDANCE', 50) },
  { name: 'tools:ptc-only', text: repeated('PTC_ONLY_GUIDANCE', 35) },
  { name: 'computer-use:dsh-cua', text: repeated('CUA_GUIDANCE', 28) },
  { name: 'timeline:planning', text: repeated('TIMELINE_PLANNING_GUIDANCE', 20) },
  { name: 'timeline:maintenance', text: repeated('TIMELINE_MAINTENANCE_GUIDANCE', 10) },
  { name: 'context:file-reference', text: 'ORIGINAL_FILE_REFERENCE_TOOL_TEXT '.repeat(20) },
  { name: 'ui:deliverable-file-references', text: 'ORIGINAL_DELIVERABLE_TOOL_TEXT '.repeat(20) },
  { name: 'team:policy', text: 'ORIGINAL_TEAM_TOOL_TEXT '.repeat(20) },
  { name: 'deployment:persona-prefix', text: 'PERSONA_PREFIX_KEEP' },
  { name: 'dsh-purge', text: `PROFILE_CUSTOM_KEEP ${repeated('profile custom rule', 1800)}` },
  { name: 'project:policy', text: `PROJECT_POLICY_KEEP ${repeated('retained project rule', 100)}` },
]
const systemBlocks = []
const systemSections = []
for (const [index, entry] of sections.entries()) {
  const contentIndex = systemBlocks.length
  systemBlocks.push(block(entry.text))
  systemSections.push({ name: entry.name, state: 'active', order: index + 1, contentIndex })
}

const taskText = `USER_TASK_KEEP ${repeated('investigate the project issue', 12)}`
const assistantDecisionText = 'ASSISTANT_DECISION_KEEP investigated files and recorded findings.'
const toolResultText = `TOOL_RESULT_KEEP ${repeated('file result line', 30)}`
const runtimeMessageText = '<system-reminder>\nThe following information describes your current session:\n\nRUNTIME_STATE_KEEP task tree state</system-reminder>'
const timeText = 'TIME_SAMPLE_KEEP Time sampled 12:00:00'
const skillCatalogText = `SKILL_CATALOG_DROP ${repeated('available skill list entry', 200)}`
const ptcRealText = 'PTC_REAL_RESULT_KEEP real workspace switch result'
const instructionsText = 'AGENT_INSTRUCTIONS_KEEP project instructions that must survive'
const checkpointText = 'COMPACT_CHECKPOINT_KEEP earlier summary facts'
const assistantLatestText = 'ASSISTANT_LATEST_KEEP latest work before compaction.'

const baseMessages = [
  { role: 'system', content: systemBlocks, source: { kind: 'system-prompt', sections: systemSections } },
  user(taskText),
  assistant(assistantDecisionText),
  toolResult('call-keep-1', toolResultText),
  {
    role: 'user',
    content: [block(runtimeMessageText)],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'timeline:state', text: 'RUNTIME_STATE_KEEP task tree state' }] },
  },
  user(timeText, { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text: timeText }] }),
  user(skillCatalogText, { kind: 'skill-catalog' }),
  user(PTC_RESET, { kind: 'ptc-mode' }),
  user(ptcRealText, { kind: 'ptc-mode' }),
  user(instructionsText, { kind: 'agent-instructions', form: 'instructions', changes: [] }),
  user(checkpointText, { kind: 'compact-checkpoint' }),
  assistant(assistantLatestText),
  user(COMPACTION_INSTRUCTION),
]
const options = {
  provider: 'codex-cli-chat',
  model: 'gpt-6.3-astra',
  purpose: 'compaction',
  messages: baseMessages,
}
const raw = projectAuxiliaryRequest(options)

function candidateCompaction(options) {
  const rawProjection = projectAuxiliaryRequest(options)
  const fallback = reason => ({ usedTrim: false, fallbackReason: reason, ...rawProjection })
  if (options.purpose !== 'compaction') return fallback('purpose is not compaction')
  if (typeof options.system === 'string' && options.system.length > 0) return fallback('non-empty options.system')
  const messages = options.messages
  if (messages[0]?.role !== 'system') return fallback('no leading system')
  const last = messages.at(-1)
  const lastText = last?.role === 'user' && last.content.length === 1 && last.content[0].type === 'text'
    ? last.content[0].text
    : undefined
  if (lastText !== COMPACTION_INSTRUCTION) return fallback('unknown compaction instruction')
  if (last.source !== undefined) return fallback('compaction instruction has a source')

  let seenConversation = false
  let leadingSystemMessages = 0
  const baseParts = []
  const lines = []
  for (const message of messages) {
    if (message.role === 'system') {
      if (seenConversation) return fallback('mid-conversation system message')
      leadingSystemMessages += 1
      if (leadingSystemMessages > 1) return fallback('multiple leading system messages')
      const source = message.source
      if (source?.kind !== 'system-prompt' || !Array.isArray(source.sections)) return fallback('opaque leading system message')
      if (source.reset !== undefined || source.complete !== undefined) return fallback('reset/complete system message')
      if (!Array.isArray(message.content) || message.content.some(entry => entry?.type !== 'text' || typeof entry.text !== 'string')) {
        return fallback('non-text system block')
      }
      const names = new Set()
      const referenced = new Set()
      const entries = []
      for (const section of source.sections) {
        if (typeof section?.name !== 'string' || section.name.length === 0 || names.has(section.name)) return fallback('invalid/duplicate section')
        names.add(section.name)
        if (section.state !== 'active') return fallback('retired or unknown section state')
        if (section.noticeIndex !== undefined) return fallback('section noticeIndex present')
        if (typeof section.order !== 'number' || !Number.isFinite(section.order)) return fallback('invalid active section order')
        if (!Number.isSafeInteger(section.contentIndex) || section.contentIndex < 0 || section.contentIndex >= message.content.length || referenced.has(section.contentIndex)) return fallback('invalid active section index')
        referenced.add(section.contentIndex)
        entries.push({ name: section.name, order: section.order, text: message.content[section.contentIndex].text })
      }
      if (referenced.size !== message.content.length) return fallback('unattributed system content')
      entries.sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries) {
        if (DROP_SECTIONS.has(entry.name) || entry.text.length === 0) continue
        if (entry.name === 'tool:structured_output') return fallback('structured_output dependency')
        baseParts.push(REPLACEMENTS.get(entry.name) ?? entry.text)
      }
      continue
    }
    seenConversation = true
    if (message.role === 'user') {
      const sourceKind = message.source?.kind
      if (sourceKind === 'skill-catalog') continue
      if (sourceKind === 'ptc-mode' && message.content.length === 1 && message.content[0].type === 'text'
        && message.content[0].text.trim() === PTC_RESET) continue
      const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
      if (text.length === 0) return fallback('empty user message')
      lines.push(`User: ${text}`)
      continue
    }
    if (message.role === 'assistant') {
      const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
      if (text.length > 0) lines.push(`Assistant: ${text}`)
      continue
    }
    if (message.role === 'tool') {
      if (typeof message.toolCallId !== 'string' || message.toolCallId.length === 0) return fallback('invalid tool result')
      const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
      lines.push(`Tool result (callId=${message.toolCallId}, status=${message.isError === true ? 'error' : 'success'}):\n${text}`)
      continue
    }
    return fallback(`unsupported role ${String(message.role)}`)
  }
  return {
    usedTrim: true,
    fallbackReason: undefined,
    baseInstructions: baseParts.join('\n\n'),
    text: lines.join('\n\n'),
  }
}

const candidate = candidateCompaction(options)
const EXPECTED_RETAINED_NAMES = [
  'context:file-reference',
  'ui:deliverable-file-references',
  'team:policy',
  'deployment:persona-prefix',
  'dsh-purge',
  'project:policy',
]
const expectedCandidateBase = EXPECTED_RETAINED_NAMES
  .map(name => {
    const entry = sections.find(candidate => candidate.name === name)
    return REPLACEMENTS.get(name) ?? entry.text
  })
  .join('\n\n')
const expectedCandidateText = [
  `User: ${taskText}`,
  `Assistant: ${assistantDecisionText}`,
  `Tool result (callId=call-keep-1, status=success):\n${toolResultText}`,
  `User: ${runtimeMessageText}`,
  `User: ${timeText}`,
  `User: ${ptcRealText}`,
  `User: ${instructionsText}`,
  `User: ${checkpointText}`,
  `Assistant: ${assistantLatestText}`,
  `User: ${COMPACTION_INSTRUCTION}`,
].join('\n\n')

check(candidate.usedTrim && candidate.fallbackReason === undefined, 'candidate applies to the recognized single-system compaction shape')
check(candidate.baseInstructions === expectedCandidateBase, 'candidate full base equals exact expected retained/replaced system sections')
check(candidate.text === expectedCandidateText, 'candidate full text equals exact expected retained history and instruction')
check(raw.baseInstructions.includes('BASH_TOOL_GUIDANCE') && raw.baseInstructions.includes('READ_TOOL_GUIDANCE')
  && raw.baseInstructions.includes('CUA_GUIDANCE') && raw.baseInstructions.includes('SDK_TOOL_GUIDANCE'), 'raw default keeps DSH tool/CUA/SDK system hints')
check(raw.text.includes('SKILL_CATALOG_DROP') && raw.text.includes('This session has a fresh persistent PTC environment'), 'raw default keeps skill catalog and PTC reset')
check(!candidate.baseInstructions.includes('[Codex route capabilities]') && !candidate.baseInstructions.includes('delegated task'), 'candidate adds no chat/subagent contract')
check(candidate.text.endsWith(`User: ${COMPACTION_INSTRUCTION}`), 'final compaction instruction is preserved byte-for-byte')

const expectRawFallback = (label, mutatedOptions, expectedReason) => {
  const expectedRaw = projectAuxiliaryRequest(mutatedOptions)
  const got = candidateCompaction(mutatedOptions)
  check(got.usedTrim === false
    && (expectedReason === undefined || got.fallbackReason === expectedReason)
    && got.baseInstructions === expectedRaw.baseInstructions
    && got.text === expectedRaw.text,
    `fallback raw: ${label}`)
}
const cloneBase = () => structuredClone(baseMessages)
{
  expectRawFallback('zero leading system messages', {
    ...options, messages: cloneBase().slice(1),
  }, 'no leading system')
  expectRawFallback('different final instruction', {
    ...options, messages: [...cloneBase().slice(0, -1), user('different final instruction')],
  })
  expectRawFallback('final instruction carries a source', {
    ...options, messages: [...cloneBase().slice(0, -1), user(COMPACTION_INSTRUCTION, { kind: 'user' })],
  })
  const twoSystems = cloneBase()
  twoSystems.unshift({
    role: 'system',
    content: [block('SECOND_VALID_SYSTEM_UPDATE')],
    source: {
      kind: 'system-prompt',
      sections: [{ name: 'dsh:second', state: 'active', order: 1, contentIndex: 0 }],
    },
  })
  expectRawFallback('multiple leading system messages', { ...options, messages: twoSystems }, 'multiple leading system messages')

  const opaque = cloneBase()
  opaque[0] = { role: 'system', content: [block('OPAQUE_SYSTEM')], source: { kind: 'legacy' } }
  expectRawFallback('opaque leading system', { ...options, messages: opaque })

  const reset = cloneBase()
  reset[0].source = { ...reset[0].source, reset: true }
  expectRawFallback('reset marker', { ...options, messages: reset })
  const complete = cloneBase()
  complete[0].source = { ...complete[0].source, complete: true }
  expectRawFallback('complete marker', { ...options, messages: complete })

  const retired = cloneBase()
  {
    const noticeIndex = retired[0].content.length
    retired[0].content.push(block('retired notice'))
    retired[0].source.sections.push({ name: 'dsh:retired', state: 'retired', noticeIndex: [noticeIndex] })
  }
  expectRawFallback('retired section update', { ...options, messages: retired })

  const notice = cloneBase()
  {
    const noticeIndex = notice[0].content.length
    notice[0].content.push(block('replacement notice'))
    notice[0].source.sections[0].noticeIndex = [noticeIndex]
  }
  expectRawFallback('section noticeIndex update', { ...options, messages: notice })

  const duplicateIndex = cloneBase()
  duplicateIndex[0].source.sections[1].contentIndex = duplicateIndex[0].source.sections[0].contentIndex
  expectRawFallback('malformed duplicate system index', { ...options, messages: duplicateIndex })

  expectRawFallback('non-empty options.system', { ...options, system: 'existing system prompt' })
}
{
  let rejected = false
  try {
    candidateCompaction({ ...options, messages: [user(''), user(COMPACTION_INSTRUCTION)] })
  } catch (error) {
    rejected = error?.code === 'INVALID_REQUEST'
  }
  check(rejected, 'invalid raw input propagates ProjectionError instead of returning a fallback')
}

const bytes = value => Buffer.byteLength(value, 'utf8')
const rawBase = bytes(raw.baseInstructions)
const rawText = bytes(raw.text)
const candBase = bytes(candidate.baseInstructions)
const candText = bytes(candidate.text)
const rawTotal = rawBase + rawText
const candTotal = candBase + candText
const saved = rawTotal - candTotal
const pct = rawTotal === 0 ? '0.0' : (saved / rawTotal * 100).toFixed(1)
const result = {
  fixture: 'synthetic rc.3-shaped compaction input (offline only)',
  raw: { baseBytes: rawBase, textBytes: rawText, totalBytes: rawTotal },
  candidate: { baseBytes: candBase, textBytes: candText, totalBytes: candTotal },
  savedBytes: saved,
  savedPercent: Number(pct),
  fullBaseExact: candidate.baseInstructions === expectedCandidateBase,
  fullHistoryExact: candidate.text === expectedCandidateText,
  rawDefaultPreserved: raw.baseInstructions.includes('BASH_TOOL_GUIDANCE') && raw.text.includes('SKILL_CATALOG_DROP'),
}
console.log(JSON.stringify(result, null, 2))
console.log(`candidate checks: ${failures === 0 ? 'PASS' : `${failures} FAIL`}`)
process.exitCode = failures === 0 ? 0 : 1
