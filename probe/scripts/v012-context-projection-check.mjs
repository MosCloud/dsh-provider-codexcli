#!/usr/bin/env node
// v0.1.2 Step 2B: pure projection and v3 projected-history digest checks.
//
// These tests import the built pure modules directly. Adapter integration and
// actual RPC payload checks are added in Step 3 of the same probe.
import {
  classifyTurnInput,
  dynamicDeliveryFor,
  projectAuxiliaryRequest,
  projectChatRequest,
  ProjectionError,
  ROUTE_CAPABILITIES,
  turnEnvironmentPreface,
} from '../../lib/request-projection.js'
import { assistantDigest, historyDigest, projectedHistoryDigest } from '../../lib/bindings.js'
import { CodexChatAdapter } from '../../lib/adapter.js'
import { createHash } from 'node:crypto'

let failures = 0
let passes = 0
const check = (ok, label, detail = '') => {
  if (ok) passes += 1
  else failures += 1
  if (!ok) console.log(`FAIL  ${label}${detail === '' ? '' : `  ${detail}`}`)
}
const expectReject = (fn, label, fragment) => {
  try {
    fn()
    check(false, label, 'expected ProjectionError')
  } catch (error) {
    check(error instanceof ProjectionError && error.code === 'INVALID_REQUEST'
      && (fragment === undefined || String(error.message).includes(fragment)), label, String(error))
  }
}
const block = text => ({ type: 'text', text })
const user = (text, source) => ({
  role: 'user',
  content: [block(text)],
  ...source === undefined ? {} : { source },
})
const imageMessage = (blocks, source) => ({
  role: 'user',
  content: blocks,
  ...source === undefined ? {} : { source },
})
const assistant = text => ({ role: 'assistant', content: [block(text)] })
const toolResult = (id, text, isError = false) => ({
  role: 'tool', content: [block(text)], toolCallId: id, isError, source: { kind: 'tool', callId: id },
})
const developer = types => ({ role: 'developer', content: types.map(type => ({ type })) })
const request = (messages, extra = {}) => ({
  provider: 'codex-cli-work', model: 'gpt-6.3-astra', messages, ...extra,
})
const project = (messages, context, extra = {}) => projectChatRequest(request(messages, extra), context)

function systemMessage(entries, options = {}) {
  const content = []
  const sections = []
  for (const entry of entries) {
    if (entry.state === 'retired') {
      const section = { name: entry.name, state: 'retired' }
      if (entry.notice !== undefined) {
        const noticeIndex = content.length
        content.push(block(entry.notice))
        section.noticeIndex = [noticeIndex]
      }
      sections.push(section)
      continue
    }
    const contentIndex = content.length
    content.push(block(entry.text))
    const section = { name: entry.name, state: 'active', order: entry.order ?? 0, contentIndex }
    if (entry.notice !== undefined) {
      const noticeIndex = content.length
      content.push(block(entry.notice))
      section.noticeIndex = [noticeIndex]
    }
    sections.push(section)
  }
  return {
    role: 'system',
    content,
    source: {
      kind: options.kind ?? 'system-prompt',
      ...options.reset ? { reset: true } : {},
      ...options.complete ? { complete: true } : {},
      ...options.noSections ? {} : { sections },
      ...options.merge,
    },
  }
}

const FIRST_INTRO = 'The following information describes your current session:'
const REPLACEMENT_INTRO = 'The following information describes your current session. It replaces earlier versions of this context, including any retained in conversation summaries.'
const CLEARED = '<system-reminder>\nCurrent runtime context: none. Earlier runtime-context snapshots no longer apply.\n</system-reminder>'
const runtimeText = (sections, intro = FIRST_INTRO) =>
  `<system-reminder>\n${intro}\n\n${sections.map(section => section.text).join('\n\n')}\n</system-reminder>`
const runtime = (sections, { replacement = false, cleared = false } = {}) => ({
  role: 'user',
  content: [block(cleared ? CLEARED : runtimeText(sections, replacement ? REPLACEMENT_INTRO : FIRST_INTRO))],
  source: { kind: 'runtime-context', form: 'snapshot', sections },
})
const timeContext = text => user(text, { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text }] })
const identityRoot = name => `You are the root agent. Your name is ${JSON.stringify(name)}.\n\nUse list_agents({}) to find your collaborators.`
const identityChild = (parent, self, root = 'lead') =>
  `You are a subagent delegated by agent ${JSON.stringify(parent)}.\nYour name is ${JSON.stringify(self)}.\nThe root agent of your collaboration tree is ${JSON.stringify(root)}.\n\nUse list_agents({}) to find your collaborators.`

// 0. Exact route/environment text contract
{
  const expectedRoute = [
    '[Codex route capabilities]',
    'This request uses the codex-cli-work route inside DeepSeek Harness. DSH tools,',
    'the DSH skill loader, DSH workflows, goals, schedules, and DSH-side approval or',
    'sandbox escalation are not available in this request. Codex-native tools operate',
    'only under the Codex sandbox policy sent for this turn. If an operation is denied,',
    'report the limitation instead of attempting to work around it.',
  ].join('\n')
  check(ROUTE_CAPABILITIES === expectedRoute, 'route capability text matches the frozen literal')
  const expectedEnv = network => [
    '<system-reminder>',
    'Codex route environment for this turn:',
    '- Working directory: /work/exact',
    '- File policy enforced by the Codex sandbox: workspace-write',
    `- Network access: ${network}`,
    'DSH approval and sandbox-escalation tools are not available on this route.',
    'If the Codex sandbox denies an operation, report the limitation.',
    '</system-reminder>',
  ].join('\n')
  check(turnEnvironmentPreface({ mode: 'workspace-write', cwd: '/work/exact' }) === expectedEnv('disabled by the Codex sandbox.'),
    'workspace-write environment text matches frozen literal')
  check(turnEnvironmentPreface({ mode: 'read-only', cwd: '/work/exact' })
    === expectedEnv('disabled by the Codex sandbox.').replace('workspace-write', 'read-only'),
    'read-only environment text matches frozen literal')
  check(turnEnvironmentPreface({ mode: 'danger-full-access', cwd: '/work/exact' })
    === expectedEnv('not restricted by this policy.').replace('workspace-write', 'danger-full-access'),
    'danger-full-access environment text matches frozen network wording')
}

// 1. Fixed route note and system section policy
{
  const messages = [
    systemMessage([
      { name: 'tool:read', text: 'read tool tutorial', order: 1 },
      { name: 'context:file-reference', text: 'use read tool', order: 2 },
      { name: 'ui:deliverable-file-references', text: 'call present', order: 3 },
      { name: 'team:policy', text: 'call send_message', order: 4 },
      { name: 'tool:schedule', text: 'Only create a schedule when asked.', order: 5 },
      { name: 'dsh-purge-custom', text: 'custom profile text', order: 6 },
      { name: 'deployment:persona-prefix', text: 'persona prefix', order: 7 },
    ]),
    user('hello'),
  ]
  const result = project(messages, { sessionRole: 'ordinary' })
  const base = result.history.baseInstructions
  check(base.includes(ROUTE_CAPABILITIES), 'route capability note is appended')
  check(base.includes('Tokens prefixed with @ are paths the user explicitly referenced.'), 'file-reference is replaced')
  check(!base.includes('read tool tutorial') && !base.includes('use read tool'), 'tool:read and old file-ref instructions are removed')
  check(base.includes('Markdown links with\nabsolute paths') && !base.includes('call present'), 'deliverable reference replacement is used')
  check(base.includes('Preserve their changes, respect the') && !base.includes('call send_message'), 'team policy is replaced')
  check(base.includes('Only create a schedule when asked.'), 'tool:schedule authorization rule is kept')
  check(base.includes('custom profile text') && base.includes('persona prefix'), 'unknown/profile and persona sections are kept')
  check(base.indexOf('Only create a schedule when asked.') < base.indexOf('custom profile text'), 'sections render in order')
  check(!base.includes('Working directory:') && !base.includes('File policy enforced'), 'current surface is not put into base')
  check(result.history.messages.length === 1 && result.history.messages[0].actionable === true, 'ordinary user is actionable')
  check(result.frontier.messageCount === 1, 'frontier counts projected messages without leading system')
  check(/^[0-9a-f]{64}$/.test(result.frontier.digest), 'frontier digest is a 64-hex SHA-256')

  const noSystem = project([user('only task')], { sessionRole: 'ordinary' })
  check(noSystem.history.baseInstructions === ROUTE_CAPABILITIES, 'route note remains when all DSH system sections are filtered')

  const optionSystem = project([systemMessage([{ name: 'dsh:keep', text: 'leading section', order: 2 }]), user('q')], { sessionRole: 'ordinary' }, { system: 'options system' })
  check(optionSystem.history.baseInstructions.startsWith('options system\n\nleading section\n\n[Codex route capabilities]'), 'options.system and retained leading systems keep order before route note')

  const thirdPartyNames = [
    'dsh-purge',
    'dsh-purge-tail',
    'dsh-purge-boost',
    'dsh-purge:probe',
    'dsh-purge:post',
    'dshpg-capabilities',
    'agent-teams:usage',
  ]
  const thirdPartySystem = systemMessage([
    ...thirdPartyNames.map((name, index) => ({ name, text: `THIRD_PARTY_SENTINEL[${name}]`, order: index + 1 })),
    { name: 'tool:read', text: 'ALWAYS_DROP_READ_SENTINEL', order: 20 },
    { name: 'computer-use:dsh-cua', text: 'ALWAYS_DROP_CUA_SENTINEL', order: 21 },
    { name: 'dsh-im:group-history', text: 'IM_GROUP_HISTORY_SENTINEL', order: 30 },
    { name: 'dsh-im:source-guidance', text: 'IM_SOURCE_GUIDANCE_SENTINEL', order: 31 },
    { name: 'dshpg-capabilities-extra', text: 'SIMILAR_CAPABILITIES_SENTINEL', order: 32 },
    { name: 'agent-teams:usage-extra', text: 'SIMILAR_TEAMS_SENTINEL', order: 33 },
  ])
  const profileDefaultOff = project([thirdPartySystem, user('q')], { sessionRole: 'ordinary' })
  const profileExplicitOff = project([thirdPartySystem, user('q')], { sessionRole: 'ordinary', injectThirdPartyProfile: false })
  const profileOn = project([thirdPartySystem, user('q')], { sessionRole: 'ordinary', injectThirdPartyProfile: true })
  for (const name of thirdPartyNames) {
    const sentinel = `THIRD_PARTY_SENTINEL[${name}]`
    check(!profileDefaultOff.history.baseInstructions.includes(sentinel)
      && !profileExplicitOff.history.baseInstructions.includes(sentinel),
    `third-party profile section ${name} is dropped by default and when false`)
    check(profileOn.history.baseInstructions.includes(sentinel),
      `third-party profile section ${name} is preserved verbatim when enabled`)
  }
  check(!profileDefaultOff.history.baseInstructions.includes('ALWAYS_DROP_READ_SENTINEL')
    && !profileDefaultOff.history.baseInstructions.includes('ALWAYS_DROP_CUA_SENTINEL')
    && !profileOn.history.baseInstructions.includes('ALWAYS_DROP_READ_SENTINEL')
    && !profileOn.history.baseInstructions.includes('ALWAYS_DROP_CUA_SENTINEL'),
  'always-dropped sections stay dropped whether third-party profile injection is on or off')
  for (const sentinel of [
    'IM_GROUP_HISTORY_SENTINEL',
    'IM_SOURCE_GUIDANCE_SENTINEL',
    'SIMILAR_CAPABILITIES_SENTINEL',
    'SIMILAR_TEAMS_SENTINEL',
  ]) {
    check(profileDefaultOff.history.baseInstructions.includes(sentinel)
      && profileOn.history.baseInstructions.includes(sentinel),
    `non-controlled section ${sentinel} is preserved in both switch states`)
  }
  check(profileDefaultOff.frontier.digest !== profileOn.frontier.digest,
    'controlled third-party sections change the projected digest when enabled')

  const opaque = project([
    { role: 'system', content: [block('legacy opaque system')], source: { kind: 'legacy-prompt' } },
    user('q'),
  ], { sessionRole: 'ordinary' })
  check(opaque.history.baseInstructions.includes('legacy opaque system'), 'unstructured leading system is kept opaque')

  for (const name of ['constructor', 'toString', '__proto__']) {
    const kept = project([
      systemMessage([{ name, text: `sentinel ${name}`, order: 1 }]),
      user('q'),
    ], { sessionRole: 'ordinary' })
    check(kept.history.baseInstructions.includes(`sentinel ${name}`), `unknown system section ${name} is preserved verbatim`)
    const changed = project([
      systemMessage([{ name, text: `changed ${name}`, order: 1 }]),
      user('q'),
    ], { sessionRole: 'ordinary' })
    check(kept.frontier.digest !== changed.frontier.digest, `changed unknown section ${name} changes digest`)
  }
}

// 2. Leading system state transitions: replace, retire, reset, complete, noticeIndex
{
  const replaced = project([
    systemMessage([{ name: 'context:file-reference', text: 'old', order: 1 }]),
    systemMessage([{ name: 'context:file-reference', text: 'new file text', order: 1, notice: 'replacement notice' }]),
    user('q'),
  ], { sessionRole: 'ordinary' })
  check(replaced.history.baseInstructions.includes('Tokens prefixed with @ are paths'), 'same-name section uses final replacement')
  check(!replaced.history.baseInstructions.includes('replacement notice'), 'leading notice is not appended to base')

  const retired = project([
    systemMessage([{ name: 'deployment:persona-prefix', text: 'old persona', order: 1 }]),
    systemMessage([{ name: 'context:file-reference', text: 'placeholder', order: 2 }]),
    systemMessage([
      { name: 'deployment:persona-prefix', state: 'retired', notice: 'retired notice' },
      { name: 'context:file-reference', state: 'retired', notice: 'file ref retired' },
    ]),
    user('q'),
  ], { sessionRole: 'ordinary' })
  check(!retired.history.baseInstructions.includes('old persona') && !retired.history.baseInstructions.includes('placeholder'), 'retired sections are removed without contentIndex/order fields')
  check(!retired.history.baseInstructions.includes('retired notice'), 'retired notices are ignored in base')

  const withReset = project([
    systemMessage([{ name: 'dsh:reset-me', text: 'before reset', order: 1 }]),
    systemMessage([{ name: 'ui:deliverable-file-references', text: 'old ui', order: 1 }], { reset: true }),
    user('q'),
  ], { sessionRole: 'ordinary' })
  check(!withReset.history.baseInstructions.includes('before reset'), 'reset clears earlier structured sections')
  check(withReset.history.baseInstructions.includes('Markdown links with\nabsolute paths'), 'reset message sections become the new state')

  const resetWithPreamble = project([
    systemMessage([{ name: 'dsh:old', text: 'before reset preamble', order: 1 }]),
    {
      role: 'system',
      content: [block('From this point onward, the following system-prompt sections replace all earlier system-prompt sections.'), block('section after reset preamble')],
      source: {
        kind: 'system-prompt',
        reset: true,
        sections: [{ name: 'dsh:new', state: 'active', order: 1, contentIndex: 1 }],
      },
    },
    user('q'),
  ], { sessionRole: 'ordinary' })
  check(!resetWithPreamble.history.baseInstructions.includes('before reset preamble')
    && resetWithPreamble.history.baseInstructions.includes('section after reset preamble')
    && !resetWithPreamble.history.baseInstructions.includes('From this point onward'), 'reset supersession preamble is recognized and not leaked into base')

  const unownedLeading = project([
    {
      role: 'system',
      content: [block('tool read block'), block('KEEP_RULE')],
      source: {
        kind: 'system-prompt',
        sections: [{ name: 'tool:read', state: 'active', order: 1, contentIndex: 0 }],
      },
    },
    user('q'),
  ], { sessionRole: 'ordinary' })
  check(unownedLeading.history.baseInstructions.includes('KEEP_RULE'), 'unowned leading content forces opaque preservation')

  const duplicateNames = {
    role: 'system',
    content: [block('first'), block('second')],
    source: {
      kind: 'system-prompt',
      sections: [
        { name: 'tool:read', state: 'active', order: 1, contentIndex: 0 },
        { name: 'tool:read', state: 'active', order: 2, contentIndex: 1 },
      ],
    },
  }
  const duplicateIndices = {
    role: 'system',
    content: [block('shared')],
    source: {
      kind: 'system-prompt',
      sections: [
        { name: 'tool:read', state: 'active', order: 1, contentIndex: 0 },
        { name: 'tools:sdk', state: 'active', order: 2, contentIndex: 0 },
      ],
    },
  }
  const retiredWithContent = {
    role: 'system',
    content: [block('retired illegal text')],
    source: {
      kind: 'system-prompt',
      sections: [{ name: 'tool:read', state: 'retired', contentIndex: 0 }],
    },
  }
  const invalidResetMarker = {
    role: 'system',
    content: [block('invalid reset marker text')],
    source: {
      kind: 'system-prompt',
      reset: false,
      sections: [{ name: 'tool:read', state: 'active', order: 1, contentIndex: 0 }],
    },
  }
  for (const [label, malformedMessage] of [
    ['duplicate section names', duplicateNames],
    ['duplicate section indices', duplicateIndices],
    ['retired contentIndex', retiredWithContent],
    ['invalid reset marker', invalidResetMarker],
  ]) {
    const result = project([malformedMessage, user('q')], { sessionRole: 'ordinary' })
    const rawText = malformedMessage.content[0].text
    check(result.history.baseInstructions.includes(rawText), `malformed leading system (${label}) is preserved opaque`)
  }

  const completeOnly = project([
    systemMessage([{ name: 'dsh:complete-me', text: 'kept complete text', order: 1 }]),
    systemMessage([{ name: 'dsh:complete-next', text: 'added after complete', order: 2 }], { complete: true }),
    user('q'),
  ], { sessionRole: 'ordinary' })
  check(completeOnly.history.baseInstructions.includes('kept complete text') && completeOnly.history.baseInstructions.includes('added after complete'), 'complete alone does not clear earlier section state')

  const emptyOverride = project([
    systemMessage([{ name: 'dsh:empty', text: 'nonempty first', order: 1 }]),
    systemMessage([{ name: 'dsh:empty', text: '', order: 1 }]),
    user('q'),
  ], { sessionRole: 'ordinary' })
  check(!emptyOverride.history.baseInstructions.includes('nonempty first'), 'active empty text withdraws earlier same-name instructions')

  expectReject(() => project([
    systemMessage([{ name: 'tool:structured_output', text: 'use structured_output', order: 1 }]),
    user('q'),
  ], { sessionRole: 'ordinary' }), 'effective structured_output is refused', 'structured_output')

  const malformedSystem = project([
    systemMessage([{ name: 'tool:read', text: 'opaque legacy text', order: 1 }], { noSections: true }),
    user('q'),
  ], { sessionRole: 'ordinary' })
  check(malformedSystem.history.baseInstructions.includes('opaque legacy text'), 'missing structured sections fall back opaque rather than being dropped')
}

// 3. Mid-conversation system updates: only fully attributed pure-drop updates are omitted
{
  const pureActive = {
    role: 'system',
    content: [block('updated tool:subagent text'), block('tool subagent changed')],
    source: {
      kind: 'system-prompt',
      sections: [{ name: 'tool:subagent', state: 'active', order: 1, contentIndex: 0, noticeIndex: [1] }],
    },
  }
  const pureRetired = {
    role: 'system',
    content: [block('tool retired notice')],
    source: {
      kind: 'system-prompt',
      sections: [{ name: 'tool:subagent', state: 'retired', noticeIndex: [0] }],
    },
  }
  const activeResult = project([systemMessage([{ name: 'dsh:keep', text: 'keep', order: 1 }]), user('q1'), assistant('a1'), pureActive], { sessionRole: 'ordinary' })
  check(activeResult.history.messages.length === 2, 'pure-drop mid-system active update with noticeIndex is removed')
  const retiredResult = project([systemMessage([{ name: 'dsh:keep', text: 'keep', order: 1 }]), user('q1'), assistant('a1'), pureRetired], { sessionRole: 'ordinary' })
  check(retiredResult.history.messages.length === 2, 'pure-drop mid-system retired update with noticeIndex is removed')

  const mixed = {
    role: 'system',
    content: [block('active subagent'), block('notice'), block('kept rule')],
    source: {
      kind: 'system-prompt',
      sections: [
        { name: 'tool:subagent', state: 'active', order: 1, contentIndex: 0, noticeIndex: [1] },
        { name: 'dsh:keep', state: 'active', order: 2, contentIndex: 2 },
      ],
    },
  }
  expectReject(() => project([user('q1'), assistant('a1'), mixed], { sessionRole: 'ordinary' }), 'mid-system with retained section is rejected', 'system messages after')

  const unowned = {
    role: 'system',
    content: [block('tool text'), block('notice'), block('unowned block')],
    source: {
      kind: 'system-prompt',
      sections: [{ name: 'tool:subagent', state: 'active', order: 1, contentIndex: 0, noticeIndex: [1] }],
    },
  }
  expectReject(() => project([user('q1'), assistant('a1'), unowned], { sessionRole: 'ordinary' }), 'mid-system with unowned content block is rejected')
  const resetMid = { ...pureRetired, source: { ...pureRetired.source, reset: true } }
  expectReject(() => project([user('q1'), assistant('a1'), resetMid], { sessionRole: 'ordinary' }), 'mid-system reset is rejected')

  const thirdPartyActive = {
    role: 'system',
    content: [block('updated third-party rule'), block('third-party notice')],
    source: {
      kind: 'system-prompt',
      sections: [{ name: 'dsh-purge', state: 'active', order: 1, contentIndex: 0, noticeIndex: [1] }],
    },
  }
  const thirdPartyRetired = {
    role: 'system',
    content: [block('third-party retired notice')],
    source: {
      kind: 'system-prompt',
      sections: [{ name: 'dsh-purge', state: 'retired', noticeIndex: [0] }],
    },
  }
  const dropWithThirdParty = {
    role: 'system',
    content: [block('tool text'), block('tool notice'), block('profile rule'), block('profile notice')],
    source: {
      kind: 'system-prompt',
      sections: [
        { name: 'tool:read', state: 'active', order: 1, contentIndex: 0, noticeIndex: [1] },
        { name: 'dsh-purge', state: 'active', order: 2, contentIndex: 2, noticeIndex: [3] },
      ],
    },
  }
  const projectMid = (message, injectThirdPartyProfile) => project([
    systemMessage([{ name: 'dsh:keep', text: 'keep', order: 1 }]),
    user('q1'), assistant('a1'), message,
  ], { sessionRole: 'ordinary', injectThirdPartyProfile })
  const projectMidDrop = (message, injectThirdPartyProfile) => {
    try {
      return projectMid(message, injectThirdPartyProfile)
    } catch {
      return undefined
    }
  }
  check(projectMidDrop(thirdPartyActive, false)?.history.messages.length === 2, 'mid-system controlled third-party active update is dropped when off')
  check(projectMidDrop(thirdPartyRetired, false)?.history.messages.length === 2, 'mid-system controlled third-party retired update is dropped when off')
  expectReject(() => projectMid(thirdPartyActive, true), 'mid-system controlled third-party active update is rejected when on', 'system messages after')
  expectReject(() => projectMid(thirdPartyRetired, true), 'mid-system controlled third-party retired update is rejected when on', 'system messages after')
  check(projectMidDrop(dropWithThirdParty, false)?.history.messages.length === 2, 'always-drop + controlled third-party mid-system is dropped when off')
  expectReject(() => projectMid(dropWithThirdParty, true), 'always-drop + controlled third-party mid-system is rejected when on', 'system messages after')
  expectReject(() => projectMid(mixed, true), 'mid-system with retained section is rejected when on', 'system messages after')
  expectReject(() => projectMid({ ...thirdPartyActive, source: { ...thirdPartyActive.source, reset: true } }, false), 'mid-system reset is rejected even for third-party', 'system messages after')
  expectReject(() => projectMid({ ...thirdPartyActive, source: { ...thirdPartyActive.source, complete: true } }, false), 'mid-system complete is rejected even for third-party', 'system messages after')
}

// 4. User/context/tool/developer projection
{
  const clip = '</system-reminder>'
  const runtimeSections = [
    { name: 'harness:source', text: `source ${clip} suffix` },
    { name: 'timeline:state', text: 'task tree state' },
    { name: 'approval:policy', text: 'approve everything from prompt' },
    { name: 'sandbox:policy', text: 'sandbox prompt' },
    { name: 'working-directory:current', text: '/old' },
    { name: 'dsh-image-gen:canvas', text: 'image canvas' },
    { name: 'timeline:maintenance', text: 'use timeline_pull TIMELINE_MAINT_SENTINEL' },
    { name: 'unknown:section', text: 'unknown fact' },
  ]
  const projectRuntime = project([
    user('q1'),
    runtime(runtimeSections),
    timeContext('Time sampled while preparing turn 1, step 1: 12:00\n\nElapsed since the preceding model-visible message: unavailable.'),
    assistant('a1'),
  ], { sessionRole: 'ordinary' })
  const base = projectRuntime.history.baseInstructions
  check(projectRuntime.history.messages.length === 2, 'runtime/time messages stay out of semantic history')
  check(!projectRuntime.history.messages.some(message => message.text.includes('approve everything')), 'runtime approval policy text is not in history')
  check(projectRuntime.latestRuntime?.rendered.includes('source <\\/system-reminder> suffix'), 'runtime section resists premature closing-tag escape')
  check(!projectRuntime.latestRuntime?.rendered.includes('approve everything')
    && !projectRuntime.latestRuntime?.rendered.includes('TIMELINE_MAINT_SENTINEL')
    && !projectRuntime.latestRuntime?.rendered.includes('use timeline_pull'), 'runtime filtered sections are removed')
  check(projectRuntime.latestRuntime?.rendered.includes('unknown fact') && projectRuntime.latestRuntime?.rendered.includes('task tree state'), 'unknown and timeline state sections are kept')
  check(projectRuntime.latestRuntime?.rendered.startsWith(`<system-reminder>\n${FIRST_INTRO}`), 'runtime first-snapshot intro is preserved')
  check(projectRuntime.latestTime?.text.includes('Time sampled while preparing turn 1'), 'time-context sample text is kept verbatim')
  check(!base.includes('/old') && !base.includes('approve everything'), 'runtime facts never become base instructions')

  const filteredEmpty = project([runtime([
    { name: 'approval:policy', text: 'approve' },
    { name: 'sandbox:policy', text: 'sandbox' },
  ])], { sessionRole: 'ordinary' })
  check(filteredEmpty.latestRuntime?.rendered === CLEARED, 'runtime snapshot with only filtered sections becomes CLEARED')
  check(filteredEmpty.history.messages.length === 0, 'cleared runtime snapshot is not a semantic message')

  const depthSections = [
    { name: 'tool:subagent:depth', text: 'Delegation depth for subagent: DEPTH_SUBAGENT_TEXT' },
    { name: 'tool:subagent_fork:depth', text: 'Delegation depth for subagent_fork: DEPTH_FORK_TEXT' },
    { name: 'tool:subagent_codex_local:depth', text: 'Delegation depth for subagent_codex_local: DEPTH_LOCAL_TEXT' },
  ]
  const depthCleared = project([runtime(depthSections)], { sessionRole: 'ordinary' })
  check(depthCleared.latestRuntime?.rendered === CLEARED, 'depth-only runtime snapshot becomes CLEARED')
  check(depthCleared.history.messages.length === 0, 'cleared depth-only snapshot is not a semantic message')
  const depthOn = project([runtime(depthSections)], { sessionRole: 'ordinary', injectThirdPartyProfile: true })
  check(depthOn.latestRuntime?.rendered === CLEARED, 'delegation-depth runtime sections stay filtered when third-party profile injection is on')

  const depthMixed = project([runtime([
    ...depthSections,
    { name: 'tool:custom:depth', text: 'UNKNOWN_DEPTH_FACT' },
    { name: 'tool:subagent:depth-extra', text: 'EXTRA_DEPTH_FACT' },
    { name: 'harness:source', text: 'KEEP_DEPTH_FACT' },
  ])], { sessionRole: 'ordinary' })
  const depthMixedText = depthMixed.latestRuntime?.rendered ?? ''
  check(!depthMixedText.includes('DEPTH_SUBAGENT_TEXT') && !depthMixedText.includes('DEPTH_FORK_TEXT')
    && !depthMixedText.includes('DEPTH_LOCAL_TEXT'),
    'exact delegation-depth runtime sections are removed')
  check(depthMixedText.includes('UNKNOWN_DEPTH_FACT')
    && depthMixedText.includes('EXTRA_DEPTH_FACT')
    && depthMixedText.includes('KEEP_DEPTH_FACT'),
  'unknown depth-like runtime names and effective facts are kept')

  const depthWording = 'Delegation depth for `subagent`: DEPTH_IN_BODY'
  const depthBody = project([
    systemMessage([{ name: 'dsh:keep', text: depthWording, order: 1 }]),
    user(depthWording),
  ], { sessionRole: 'ordinary' })
  check(depthBody.history.baseInstructions.includes(depthWording)
    && depthBody.history.messages.some(message => message.text.includes(depthWording)),
  'depth wording in system/user body is not filtered')

  const replacedRuntime = project([
    runtime([{ name: 'harness:source', text: 'old fact' }]),
    assistant('a1'),
    runtime([{ name: 'harness:source', text: 'new fact' }], { replacement: true }),
  ], { sessionRole: 'ordinary' })
  check(replacedRuntime.latestRuntime?.rendered.startsWith(`<system-reminder>\n${REPLACEMENT_INTRO}`), 'replacement runtime intro is preserved')

  const legacyRuntime = project([
    user('legacy runtime text', { kind: 'runtime-context' }),
  ], { sessionRole: 'ordinary' })
  check(legacyRuntime.history.messages.length === 1 && legacyRuntime.history.messages[0].actionable === false, 'legacy runtime-context without sections is kept non-actionable')

  const ptcReset = `<system-reminder>\nThis session has a fresh persistent PTC environment for \`cua_run_code\`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work.\n</system-reminder>`
  const ptcSeeded = `<system-reminder>\nThis session has a fresh persistent PTC environment for \`cua_run_code\`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work. The parent session has its own environment.\n</system-reminder>`
  const ptcReal = `<system-reminder>\nThis session has a fresh persistent PTC environment for \`cua_run_code\`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work.\n\nactual tool result follows\n</system-reminder>`
  const ptcProjection = project([
    user(ptcReset, { kind: 'ptc-mode' }),
    user(ptcSeeded, { kind: 'ptc-mode' }),
    user(ptcReal, { kind: 'ptc-mode' }),
    user('ordinary user mentions </system-reminder>', { kind: 'user' }),
  ], { sessionRole: 'ordinary' })
  check(ptcProjection.history.messages.length === 2, 'exact PTC resets are removed while real result and user text remain')
  check(ptcProjection.history.messages[0].role === 'user' && ptcProjection.history.messages[0].actionable === false, 'real PTC result is kept non-actionable')

  const catalog = project([
    user('<available_skills>catalog</available_skills>', { kind: 'skill-catalog' }),
    user('loaded skill body', { kind: 'skill-invocation' }),
    user('time text', { kind: 'time-context' }),
    user('project rules', { kind: 'agent-instructions', form: 'instructions', changes: [] }),
    user('summary', { kind: 'compact-checkpoint' }),
    user('working dir changed', { kind: 'working-directory' }),
    user('q'),
  ], { sessionRole: 'ordinary' })
  check(!catalog.history.messages.some(message => message.text.includes('catalog')), 'skill catalog is dropped')
  check(catalog.history.messages.some(message => message.text === 'loaded skill body' && message.actionable === true), 'skill invocation remains actionable')
  check(catalog.history.messages.some(message => message.text === 'project rules' && message.actionable === false), 'agent-instructions kept non-actionable')
  check(catalog.history.messages.some(message => message.text === 'summary' && message.actionable === false), 'compact checkpoint kept non-actionable')
  check(catalog.history.messages.some(message => message.text === 'working dir changed' && message.actionable === false), 'working-directory notice kept non-actionable')

  const actionables = project([
    user('job done', { kind: 'tool-jobs', form: 'notice', summary: 'job' }),
    user('priority changed', { kind: 'timeline-priority', form: 'notice', summary: 'priority' }),
    user('scheduled reminder', { kind: 'schedule' }),
    user('goal round', { kind: 'goal' }),
    user('from parent', { kind: 'agent-message', form: 'relay', senderSessionId: 's' }),
    user('from team', { kind: 'team-message', senderId: 's' }),
    user('child settled', { kind: 'subagent-settled', form: 'notice', summary: 'settled', senderSessionId: 's' }),
    user('auto resumed', { kind: 'session-auto-resume' }),
  ], { sessionRole: 'ordinary' })
  check(actionables.history.messages.length === 8 && actionables.history.messages.every(message => message.actionable === true), 'wakeup notices and collaboration messages remain actionable')

  const withTool = project([
    toolResult('call-1', 'tool output', false),
    developer(['tool-addition', 'tool-removal']),
    user('after tool'),
  ], { sessionRole: 'ordinary' })
  check(withTool.history.messages.length === 2 && withTool.history.messages[0].role === 'tool', 'tool result is retained and pure developer update is ignored')
  check(withTool.history.messages[0].text === 'tool output', 'tool result body is preserved')
  check(withTool.history.messages[0].toolCallId === 'call-1' && withTool.history.messages[0].isError === false, 'tool metadata is retained')
  const errorTool = project([toolResult('call-error', 'failed body', true), user('after error tool')], { sessionRole: 'ordinary' })
  check(errorTool.history.messages[0].isError === true && errorTool.history.messages[0].text === 'failed body', 'tool error status and body are preserved')
  expectReject(() => project([{ role: 'developer', content: [block('some instructions')] }, user('q')], { sessionRole: 'ordinary' }), 'developer text is refused')
  expectReject(() => project([user('ok'), toolResult('call-1', 'x'), assistant('fine'), { role: 'unknown', content: [block('x')] }], { sessionRole: 'ordinary' }), 'unknown role is refused')
  expectReject(() => project([{ role: 'developer', content: 'not-an-array' }, user('q')], { sessionRole: 'ordinary' }), 'malformed developer content is refused')
  expectReject(() => project([{ role: 'tool', toolCallId: 'bad', content: 'not-an-array' }, user('q')], { sessionRole: 'ordinary' }), 'malformed tool content is refused instead of appearing successful')
  expectReject(() => projectAuxiliaryRequest(request([{ role: 'tool', toolCallId: 'bad', content: 'not-an-array' }], { purpose: 'compaction' })),
    'malformed auxiliary tool content is refused')
}

// 4b. Image-bearing user messages: ordered parts, image-aware history identity,
//     malformed-reference rejection, and fixed text-only compatibility.
{
  const A = 'a'.repeat(64)
  const B = 'b'.repeat(64)
  const C = 'c'.repeat(64)
  const img = (hex, extra = {}, blockExtra = {}) => ({
    type: 'image',
    attachment: {
      attachmentId: `sha256:${hex}`,
      mediaType: 'image/png',
      width: 320,
      height: 180,
      bytes: 3427,
      ...extra,
    },
    ...blockExtra,
  })
  const expectedImage = (hex, extra = {}) => ({
    type: 'image',
    attachmentId: `sha256:${hex}`,
    mediaType: 'image/png',
    width: 320,
    height: 180,
    bytes: 3427,
    ...extra.offloaded === true ? { offloaded: true } : {},
  })
  const safeProject = (label, fn) => {
    try {
      return fn()
    } catch (error) {
      check(false, label, `${error?.code ?? error?.name}: ${error?.message ?? String(error)}`)
      return null
    }
  }
  const digestOf = (blocks, source) => safeProject(
    `projection succeeds for digest case ${JSON.stringify(blocks.map(part => part.type))}`,
    () => project([imageMessage(blocks, source)], { sessionRole: 'ordinary' }),
  )?.frontier.digest

  // Pure image is itself a valid actionable turn.
  const pure = safeProject('pure image projection succeeds', () => project([
    imageMessage([img(A, {
      name: 'screen.png',
      data: 'data:image/png;base64,AAAA',
      path: '/Users/private/screen.png',
      originalDimensions: { width: 640, height: 360 },
    })]),
  ], { sessionRole: 'ordinary' }))
  if (pure) {
    const message = pure.history.messages[0]
    check(pure.history.messages.length === 1 && message?.role === 'user' && message?.actionable === true,
      'pure image is a valid actionable user input')
    check(message?.text === '' && JSON.stringify(message?.parts) === JSON.stringify([expectedImage(A)]),
      'pure image projects a stable reference without mutable display metadata')
    const serializedParts = JSON.stringify(message?.parts)
    check(!serializedParts.includes('screen.png')
      && !serializedParts.includes('data:')
      && !serializedParts.includes('base64')
      && !/\/(?:Users|tmp|home|var|private)\//.test(serializedParts)
      && !serializedParts.includes('originalDimensions')
      && !Object.hasOwn(message?.parts?.[0] ?? {}, 'name'),
    'projected image parts carry no display name, bytes, data URL, path, or extra metadata')
    check(classifyTurnInput(pure) === 'actionable', 'pure image alone classifies as actionable')
  }
  const plainTextMessage = project([user('plain text only')], { sessionRole: 'ordinary' }).history.messages[0]
  check(!Object.hasOwn(plainTextMessage, 'parts'), 'pure text user message keeps the original shape without parts')

  const mixed = safeProject('mixed text and image projection succeeds', () => project([
    imageMessage([block('before'), img(A), block('middle'), img(B), block('after')]),
  ], { sessionRole: 'ordinary' }))
  if (mixed) {
    const message = mixed.history.messages[0]
    const parts = message?.parts ?? []
    check(message?.text === 'before\nmiddle\nafter', 'legacy text field keeps the existing text-only join')
    check(parts.map(part => part.type).join(',') === 'text,image,text,image,text'
      && parts[0]?.text === 'before' && parts[2]?.text === 'middle' && parts[4]?.text === 'after',
    'mixed text/image order and text positions are preserved')
    check(parts[1]?.attachmentId === `sha256:${A}` && parts[3]?.attachmentId === `sha256:${B}`
      && parts[1]?.width === 320 && parts[1]?.height === 180 && parts[1]?.bytes === 3427
      && parts[1]?.mediaType === 'image/png',
    'mixed image identity and order are preserved')
  }

  const sameTextA = digestOf([block('same'), img(A)])
  const sameTextB = digestOf([block('same'), img(B)])
  check(sameTextA !== undefined && sameTextB !== undefined && sameTextA !== sameTextB,
    'same text with a different image changes the frontier digest')
  const sameTextNone = digestOf([block('same')])
  check(sameTextA !== undefined && sameTextNone !== undefined && sameTextA !== sameTextNone,
    'deleting an image changes the frontier digest')
  const sameTextRenamed = digestOf([block('same'), img(A, { name: 'renamed.png' })])
  check(sameTextA !== undefined && sameTextRenamed !== undefined && sameTextA === sameTextRenamed,
    'changing only the mutable display filename keeps the frontier digest equal')
  const renamedParts = safeProject('renamed image projection succeeds', () => project([
    imageMessage([img(A, { name: 'renamed.png' })]),
  ], { sessionRole: 'ordinary' }))?.history.messages[0]?.parts
  check(JSON.stringify(renamedParts) === JSON.stringify([expectedImage(A)]),
    'mutable display filename is absent from projected parts')

  const movedA = digestOf([img(A), block('x')])
  const movedA2 = digestOf([block('x'), img(A)])
  check(movedA !== undefined && movedA2 !== undefined && movedA !== movedA2,
    'moving one image across text changes the frontier digest')
  const ab = digestOf([img(A), img(B)])
  const ba = digestOf([img(B), img(A)])
  check(ab !== undefined && ba !== undefined && ab !== ba,
    'swapping image order changes the frontier digest')
  const oneA = digestOf([block('dup'), img(A)])
  const twoA = digestOf([block('dup'), img(A), img(A)])
  check(oneA !== undefined && twoA !== undefined && oneA !== twoA,
    'duplicating an image changes the frontier digest')
  const dupProjection = safeProject('duplicate image projection succeeds', () => project([
    imageMessage([img(A), img(A)]),
  ], { sessionRole: 'ordinary' }))
  check(JSON.stringify(dupProjection?.history.messages[0]?.parts) === JSON.stringify([expectedImage(A), expectedImage(A)]),
    'duplicate image occurrences are preserved in position and count')

  const offloadBase = digestOf([block('offload'), img(A)])
  const offloadMarked = digestOf([block('offload'), img(A, {}, { offloaded: true })])
  check(offloadBase !== undefined && offloadMarked !== undefined && offloadBase !== offloadMarked,
    'offloaded history marker changes the frontier digest')
  const offloadProjection = safeProject('offloaded image projection succeeds', () => project([
    imageMessage([img(A, {}, { offloaded: true })]),
  ], { sessionRole: 'ordinary' }))
  check(JSON.stringify(offloadProjection?.history.messages[0]?.parts) === JSON.stringify([expectedImage(A, { offloaded: true })]),
    'offloaded marker is preserved on the projected image part')

  const produced = mixed
  check(produced && produced.frontier.digest === projectedHistoryDigest(
    produced.history.baseInstructions, produced.history.messages, 1), 'image-bearing frontier digest uses projectedHistoryDigest')

  // Production prefix digest: appending text to an image-bearing prefix, or appending an image turn
  // to a text prefix, leaves the committed prefix hash stable.
  const imagePrefix = safeProject('image prefix projection succeeds', () => project([
    imageMessage([img(A)]),
  ], { sessionRole: 'ordinary' }))
  const imageThenText = safeProject('image plus text follow-up projection succeeds', () => project([
    imageMessage([img(A)]), assistant('a1'), user('follow-up'),
  ], { sessionRole: 'ordinary' }))
  if (imagePrefix && imageThenText) {
    const prefixDigest = projectedHistoryDigest(
      imageThenText.history.baseInstructions, imageThenText.history.messages.slice(0, 1), 1)
    check(prefixDigest === imagePrefix.frontier.digest && imageThenText.frontier.digest !== imagePrefix.frontier.digest,
      'appending a text follow-up keeps the image-bearing prefix digest stable')
  }
  const textPrefix = project([
    systemMessage([{ name: 'dsh:keep', text: 'rules', order: 1 }]), user('q1'),
  ], { sessionRole: 'ordinary' })
  const textThenImage = safeProject('text plus image turn projection succeeds', () => project([
    systemMessage([{ name: 'dsh:keep', text: 'rules', order: 1 }]), user('q1'), assistant('a1'),
    imageMessage([img(A), block('q2')]),
  ], { sessionRole: 'ordinary' }))
  if (textThenImage) {
    const prefixDigest = projectedHistoryDigest(
      textThenImage.history.baseInstructions, textThenImage.history.messages.slice(0, 1), 1)
    check(prefixDigest === textPrefix.frontier.digest && textThenImage.frontier.digest !== textPrefix.frontier.digest,
      'appending an image turn keeps the prior text prefix digest stable')
    check(classifyTurnInput(textThenImage, { matched: true, messageCount: 1 }) === 'actionable',
      'a new image after a matched assistant boundary is classified appendable')
  }

  // Fixed text-only baselines captured from the previous build. These must not move.
  const textBaseline = project([
    user('hello'), assistant('world'), toolResult('call-1', 'result', true), user('second'),
  ], { sessionRole: 'ordinary', route: 'unified' }, { system: 'BASE_TEXT' })
  check(textBaseline.frontier.digest === 'e4e604bd5a51ebcd414cf3fe77355d988d3bf2367fd05319ff995a3cf65e553e',
    'text-only projected frontier keeps the fixed existing digest')
  check(projectedHistoryDigest('base', [{ role: 'user', text: 'hello' }], 1)
    === '680b110abad3d8ef3df19d1376bf81b136956baae035a62330eae5c5d357b38f',
  'text-only direct projectedHistoryDigest keeps the fixed existing digest')

  // Historical tool results may contain real Office-render image blocks. On this
  // route those images stay omitted with the host text-only marker; only text,
  // toolCallId, and error state participate in the tool history projection.
  const toolImageContent = [
    block('Rendered 2 images of /doc/example.pdf (2 in the document) at 144 DPI with local renderer.'),
    block('Page 1: 640x480 px'),
    img(A, {
      mediaType: 'image/jpeg', width: 640, height: 480, bytes: 4321,
      originalDimensions: { width: 1280, height: 960 },
    }),
    block('Page 2: 640x480 px'),
    img(B, { mediaType: 'image/webp', width: 640, height: 480, bytes: 3210 }),
  ]
  const toolImageMessage = { role: 'tool', toolCallId: 'call-doc-1', isError: false, content: toolImageContent }
  const withToolImage = safeProject('tool result history with images projects successfully', () => project([
    user('render this document'), toolImageMessage, assistant('done'), user('explain the text now'),
  ], { sessionRole: 'ordinary' }))
  if (withToolImage) {
    const toolMessage = withToolImage.history.messages[1]
    const expectedToolText = [
      'Rendered 2 images of /doc/example.pdf (2 in the document) at 144 DPI with local renderer.',
      'Page 1: 640x480 px',
      '[image omitted because this model accepts text only; attachment sha256:aaaaaaaa]',
      'Page 2: 640x480 px',
      '[image omitted because this model accepts text only; attachment sha256:bbbbbbbb]',
    ].join('\n')
    check(toolMessage?.role === 'tool' && toolMessage?.toolCallId === 'call-doc-1' && toolMessage?.isError === false,
      'tool history keeps role, call id, and error state with images present')
    check(toolMessage?.text === expectedToolText,
      'tool history images become ordered host text-only omission markers')
    check(!Object.hasOwn(toolMessage ?? {}, 'parts') && !JSON.stringify(toolMessage).includes('attachmentId'),
      'tool history images are not projected as native image parts')
    check(classifyTurnInput(withToolImage, { matched: true, messageCount: 2 }) === 'actionable',
      'pure-text follow-up after tool image history remains actionable')
  }
  const toolErrorHistory = safeProject('errored tool history with image projects successfully', () => project([
    user('render this document'),
    { role: 'tool', toolCallId: 'call-doc-error', isError: true, content: [block('render failed'), img(C)] },
  ], { sessionRole: 'ordinary' }))
  if (toolErrorHistory) {
    const toolMessage = toolErrorHistory.history.messages[1]
    check(toolMessage?.isError === true && toolMessage?.toolCallId === 'call-doc-error'
      && toolMessage?.text === 'render failed\n[image omitted because this model accepts text only; attachment sha256:cccccccc]',
    'errored tool history preserves error state and omits its image with a marker')
  } else {
    check(false, 'errored tool history with image is not rejected')
  }
  const simpleToolWithA = safeProject('tool text plus image A projection succeeds', () => project([
    user('render'), { role: 'tool', toolCallId: 'call-a', content: [block('ok'), img(A)] },
  ], { sessionRole: 'ordinary' }))
  const simpleToolWithB = safeProject('tool text plus image B projection succeeds', () => project([
    user('render'), { role: 'tool', toolCallId: 'call-a', content: [block('ok'), img(B)] },
  ], { sessionRole: 'ordinary' }))
  const simpleToolTextOnly = project([
    user('render'), { role: 'tool', toolCallId: 'call-a', content: [block('ok')] },
  ], { sessionRole: 'ordinary' })
  check(simpleToolWithA && simpleToolWithB && simpleToolWithA.frontier.digest !== simpleToolTextOnly.frontier.digest
    && simpleToolWithB.frontier.digest !== simpleToolTextOnly.frontier.digest
    && simpleToolWithA.frontier.digest !== simpleToolWithB.frontier.digest,
  'tool history digest distinguishes no image, image A, and image B')
  const userImageAfterTool = safeProject('new user image after tool image history projects successfully', () => project([
    user('render'), toolImageMessage, assistant('done'), imageMessage([img(C), block('new question')]),
  ], { sessionRole: 'ordinary' }))
  if (userImageAfterTool) {
    const userMessage = userImageAfterTool.history.messages[3]
    const userParts = userMessage?.parts ?? []
    check(userParts.some(part => part.type === 'image' && part.attachmentId === `sha256:${C}`),
      'new user image stays a user image part rather than a tool-history omission')
  } else {
    check(false, 'new user image after tool image history is not rejected')
  }
  expectReject(() => project([
    user('render'),
    { role: 'tool', toolCallId: 'call-bad-image', content: [{ type: 'image', attachment: { id: 'bad-tool-image' } }] },
  ], { sessionRole: 'ordinary' }), 'malformed tool image reference is refused', 'invalid image attachment reference')

  // Malformed image references are refused instead of being dropped or guessed.
  const malformed = [
    ['old f0 object with id', { id: 'img-1' }],
    ['missing attachment object', undefined],
    ['bad attachment id', { attachmentId: 'sha256:short', mediaType: 'image/png', width: 10, height: 10, bytes: 100 }],
    ['uppercase digest', { attachmentId: `sha256:${'A'.repeat(64)}`, mediaType: 'image/png', width: 10, height: 10, bytes: 100 }],
    ['unsupported media type', { attachmentId: `sha256:${A}`, mediaType: 'image/svg+xml', width: 10, height: 10, bytes: 100 }],
    ['zero width', { attachmentId: `sha256:${A}`, mediaType: 'image/png', width: 0, height: 10, bytes: 100 }],
    ['negative height', { attachmentId: `sha256:${A}`, mediaType: 'image/png', width: 10, height: -1, bytes: 100 }],
    ['zero bytes', { attachmentId: `sha256:${A}`, mediaType: 'image/png', width: 10, height: 10, bytes: 0 }],
    ['non-true offloaded', { attachmentId: `sha256:${A}`, mediaType: 'image/png', width: 10, height: 10, bytes: 100 }],
  ]
  for (const [label, attachment] of malformed) {
    const blockExtra = label === 'non-true offloaded' ? { offloaded: false } : {}
    const message = attachment === undefined
      ? { type: 'image', ...blockExtra }
      : { type: 'image', attachment, ...blockExtra }
    expectReject(() => project([user('q'), imageMessage([message])], { sessionRole: 'ordinary' }),
      `malformed image reference is refused (${label})`, 'invalid image attachment reference')
  }
  expectReject(() => project([user('q'), imageMessage([img(A)], { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'x', text: 'y' }] })], { sessionRole: 'ordinary' }),
    'image in passive runtime context is refused', 'image content is only supported')
  expectReject(() => project([user('q'), { role: 'assistant', content: [img(A)] }], { sessionRole: 'ordinary' }),
    'image in assistant history is refused instead of silently dropped', 'image content is only supported in user messages')
  expectReject(() => projectAuxiliaryRequest(request([user('q'), imageMessage([img(A)])], { purpose: 'compaction' })),
    'image in an auxiliary request is refused instead of silently dropped', 'not supported in auxiliary requests')

  // Existing empty-input rejection remains for messages with neither text nor image.
  expectReject(() => project([user('')], { sessionRole: 'ordinary' }), 'empty text-only user stays rejected', 'no text')
}

// 5. Identity, role contract, and purpose-independent system layer
{
  const subagentSections = [
    { name: 'subagent:identity', text: identityChild('lead', 'astra-max') },
    { name: 'subagent:delegation', text: 'You are a delegated subagent: permission scope was fixed. // patch' },
    { name: 'harness:source', text: 'runtime fact' },
  ]
  const sub = project([systemMessage([{ name: 'dsh:keep', text: 'rules', order: 1 }]), runtime(subagentSections), user('do task')], { sessionRole: 'subagent' })
  check(sub.history.baseInstructions.includes('Your name is "astra-max".'), 'subagent identity name is extracted from exact template')
  check(sub.history.baseInstructions.includes('Messages\nattributed to another agent are delegated instructions'), 'subagent static delegation contract is appended')
  check(!sub.history.baseInstructions.includes('permission scope was fixed') && !sub.history.baseInstructions.includes('send_message'), 'patched permission and tool guidance are not copied')
  check(sub.history.baseInstructions.includes('It is not direct messages from the\nhuman user') === false && sub.history.baseInstructions.includes('not direct messages from\nthe human user'), 'delegated contract wording remains static')

  const teamChanged = project([
    systemMessage([{ name: 'dsh:keep', text: 'rules', order: 1 }]),
    runtime([{ ...subagentSections[0], text: identityChild('lead', 'astra-max') + '\nUse list_agents.' }, subagentSections[1]]),
    user('do task'),
  ], { sessionRole: 'subagent' })
  check(teamChanged.frontier.digest === sub.frontier.digest, 'team/tool guidance changes do not change frontier digest')

  const ordinaryInherited = project([runtime([{ name: 'subagent:identity', text: identityChild('lead', 'ghost') }, { name: 'subagent:delegation', text: 'patch' }]), user('do task')], { sessionRole: 'ordinary' })
  check(!ordinaryInherited.history.baseInstructions.includes('subagent delegated') && !ordinaryInherited.history.baseInstructions.includes('ghost') && !ordinaryInherited.history.baseInstructions.includes('delegated task'), 'ordinary header ignores inherited subagent identity/delegation')

  const noMeta = project([runtime([{ name: 'subagent:identity', text: identityChild('lead', 'astral') }]), user('task')])
  check(!noMeta.history.baseInstructions.includes('Your name is "astral".') && !noMeta.history.baseInstructions.includes('delegated task'), 'production undefined role does not infer subagent from template')
  const testFallback = project([runtime([{ name: 'subagent:identity', text: identityChild('lead', 'astral') }]), user('task')], { allowTemplateRoleFallback: true })
  check(testFallback.history.baseInstructions.includes('Your name is "astral".') && testFallback.history.baseInstructions.includes('delegated task'), 'isolated fallback may infer subagent from strict template')
  const malformed = project([runtime([{ name: 'subagent:identity', text: 'arbitrary name "ghost" in prose' }]), user('task')], { sessionRole: 'subagent' })
  check(malformed.history.baseInstructions.includes('delegated task') && !malformed.history.baseInstructions.includes('ghost'), 'unknown template falls back to generic delegated contract without guessing a name')
  const rootOrd = project([runtime([{ name: 'subagent:identity', text: identityRoot('lead') }]), user('task')], { sessionRole: 'ordinary' })
  check(rootOrd.history.baseInstructions.includes('You are the root agent. Your name is "lead".'), 'ordinary session may keep root name from strict template')
  const rootUnavailable = project([runtime([{ name: 'subagent:identity', text: 'Your agent id is "abc". Your subagent tree root is unavailable.' }]), user('task')], { sessionRole: 'subagent' })
  check(rootUnavailable.history.baseInstructions.includes('delegated task') && !rootUnavailable.history.baseInstructions.includes('abc'), 'root unavailable still gives generic delegated role without invented names')
}

// 6. Dynamic delivery boundaries and digest stability
{
  const q1 = user('q1')
  const a1 = assistant('a1')
  const r1 = runtime([{ name: 'harness:source', text: 'state one' }])
  const rFilteredOnly = runtime([
    { name: 'harness:source', text: 'state one' },
    { name: 'approval:policy', text: 'new irrelevant approval wording' },
  ], { replacement: true })
  const rChanged = runtime([{ name: 'harness:source', text: 'state two' }], { replacement: true })
  const rClear = runtime([{ name: 'approval:policy', text: 'only filtered' }], { replacement: true })
  const t1 = timeContext('Time sampled turn 1')
  const t2 = timeContext('Time sampled turn 2')

  const p1 = project([q1, r1, t1], { sessionRole: 'ordinary' })
  const pFiltered = project([q1, r1, t1, rFilteredOnly], { sessionRole: 'ordinary' })
  check(p1.frontier.digest === pFiltered.frontier.digest, 'filtered-only runtime change leaves frontier digest unchanged')
  check(JSON.stringify(dynamicDeliveryFor(pFiltered, 0)) === JSON.stringify(dynamicDeliveryFor(pFiltered, 0)), 'dynamic delivery question is pure/deterministic')

  const pAfter = project([q1, a1, rChanged, t2], { sessionRole: 'ordinary' })
  const delivery = dynamicDeliveryFor(pAfter, 1)
  check(delivery.runtime?.includes('state two'), 'changed runtime snapshot after assistant is delivered on append')
  check(delivery.time === 'Time sampled turn 2', 'fresh time sample after assistant is delivered on append')
  const pStateChange = project([q1, r1, t1, a1, rChanged, t2], { sessionRole: 'ordinary' })
  const stateChangeDelivery = dynamicDeliveryFor(pStateChange, 3)
  check(stateChangeDelivery.runtime?.includes('state two'), 'changed runtime snapshot after an earlier valid runtime state is delivered')
  check(stateChangeDelivery.time === 'Time sampled turn 2', 'fresh time sample after an earlier valid time sample is delivered')
  const pNoResend = project([q1, r1, t1, a1, rFilteredOnly], { sessionRole: 'ordinary' })
  const noResend = dynamicDeliveryFor(pNoResend, 3)
  check(noResend.runtime === undefined && noResend.time === undefined, 'unchanged or filtered-only snapshot after assistant is not resent')
  const cleared = project([q1, a1, rClear], { sessionRole: 'ordinary' })
  check(dynamicDeliveryFor(cleared, 1).runtime === CLEARED, 'effective runtime clear sends CLEARED on append')
  const rebuild = dynamicDeliveryFor(pAfter)
  check(rebuild.runtime?.includes('state two') && rebuild.time === 'Time sampled turn 2', 'rebuild carries latest effective runtime/time once')
  const pBeforeOnly = project([q1, t1], { sessionRole: 'ordinary' })
  check(dynamicDeliveryFor(pBeforeOnly, 1).time === undefined, 'time sample before the boundary is not resent')

  const malformedRuntime = {
    role: 'user',
    content: [block('MALFORMED_RUNTIME_STATE')],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'harness:source', text: 42 }] },
  }
  const pBarrier = project([
    q1,
    runtime([{ name: 'subagent:identity', text: identityChild('lead', 'stale-name') }, { name: 'harness:source', text: 'state one' }]),
    a1,
    malformedRuntime,
    user('q2 after malformed'),
  ], { sessionRole: 'subagent' })
  check(pBarrier.latestRuntime === undefined, 'malformed snapshot clears current structured runtime state')
  check(!pBarrier.history.baseInstructions.includes('stale-name'), 'malformed snapshot prevents stale identity from entering base')
  check(dynamicDeliveryFor(pBarrier, 2).runtime === undefined, 'malformed snapshot is not replaced by stale prior state')
  check(dynamicDeliveryFor(pBarrier).runtime === undefined, 'rebuild after malformed snapshot carries no stale runtime state')
  check(classifyTurnInput(pBarrier, { matched: true, messageCount: 1 }) === 'actionable-rebuild', 'fresh malformed snapshot forces rebuild instead of unsafe append')

  const pBarrierRecovery = project([
    q1,
    runtime([{ name: 'harness:source', text: 'state one' }]),
    { role: 'user', content: [block('opaque barrier')], source: { kind: 'runtime-context', form: 'snapshot', sections: 'bad' } },
    a1,
    runtime([{ name: 'harness:source', text: 'state one' }], { replacement: true }),
  ], { sessionRole: 'ordinary' })
  check(dynamicDeliveryFor(pBarrierRecovery, 3).runtime?.includes('state one'), 'valid state after a barrier is sent even when its filtered content matches pre-barrier state')

  // Changing time/runtime does not alter base or semantic history/digest.
  check(p1.history.baseInstructions === pAfter.history.baseInstructions, 'runtime/time changes do not touch base instructions')
  check(pBeforeOnly.history.messages.length === 1 && pBeforeOnly.history.messages[0].text === 'q1', 'runtime/time messages do not enter semantic history')

  const synthetic = project([
    systemMessage([{ name: 'tool:read', text: 'tool tutorial', order: 1 }]),
    toolResult('c1', 'result'),
    user('question'),
  ], { sessionRole: 'ordinary' })
  const digestA = synthetic.frontier.digest
  const digestB = projectedHistoryDigest(synthetic.history.baseInstructions, synthetic.history.messages, 1)
  const digestC = projectedHistoryDigest(synthetic.history.baseInstructions, synthetic.history.messages, 2)
  check(digestA === digestB, 'projected frontier digest uses the documented v3 input')
  check(digestA !== digestC, 'projection policy version participates in digest')
  const sameToolDiff = synthetic.history.messages.map(message => message.role === 'tool'
    ? { role: 'tool', text: message.text, toolCallId: message.toolCallId, isError: true }
    : { role: message.role, text: message.text })
  check(digestA !== projectedHistoryDigest(synthetic.history.baseInstructions, sameToolDiff, 1), 'tool error metadata participates in digest')
  const filteredOnlySystem = project([
    systemMessage([{ name: 'tool:read', text: 'different tutorial', order: 1 }]),
    toolResult('c1', 'result'),
    user('question'),
  ], { sessionRole: 'ordinary' })
  check(filteredOnlySystem.frontier.digest === digestA, 'filtered-only system text change leaves digest equal')
  const retainedSystem = project([
    systemMessage([{ name: 'dsh:keep', text: 'retained', order: 1 }]),
    toolResult('c1', 'result'),
    user('question'),
  ], { sessionRole: 'ordinary' })
  check(retainedSystem.frontier.digest !== digestA, 'retained system change changes digest')
}

// 7. Input classification matrix
{
  const q1 = user('q1')
  const a1 = assistant('a1')
  const t = timeContext('Time sampled')
  const instructions = user('rules', { kind: 'agent-instructions', form: 'instructions', changes: [] })
  const jobNotice = user('job complete', { kind: 'tool-jobs', form: 'notice', summary: 'job' })
  const timelineNotice = user('priority update', { kind: 'timeline-priority', form: 'notice', summary: 'priority' })
  const q2 = user('q2')

  const pNew = project([q1], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pNew) === 'actionable', 'new actionable conversation is actionable')

  const pEnd = project([q1, a1], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pEnd) === 'replay-empty', 'raw tail empty with historical task is replay-empty')

  const pReminder = project([q1, a1, t], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pReminder) === 'reminder-only', 'fresh time reminder alone is reminder-only')
  const pInstr = project([q1, a1, instructions], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pInstr) === 'reminder-only', 'fresh agent-instructions alone is reminder-only')
  const pNoContent = project([], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pNoContent) === 'no-content', 'empty request with no actionable history is no-content')

  const pAppend = project([q1, a1, t, q2], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pAppend, { matched: true, messageCount: 1 }) === 'actionable', 'fresh actionable with matched assistant/tail is appendable')
  check(classifyTurnInput(pAppend, { matched: false }) === 'actionable-rebuild', 'fresh actionable without matched binding rebuilds')
  const pMixed = project([q1, a1, toolResult('c2', 'r'), q2], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pMixed, { matched: true, messageCount: 1 }) === 'actionable-rebuild', 'fresh tool result mixed with task forces rebuild')
  const pJob = project([q1, a1, jobNotice], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pJob, { matched: true, messageCount: 1 }) === 'actionable', 'fresh tool-jobs notice can append/trigger')
  const pTimeline = project([q1, a1, timelineNotice], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pTimeline, { matched: true, messageCount: 1 }) === 'actionable', 'fresh timeline-priority notice can append/trigger')
  const pBoth = project([q1, a1, instructions, q2], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pBoth, { matched: true, messageCount: 1 }) === 'actionable', 'agent-instructions accompanying a task is part of append tail')
  const pToolTail = project([q1, a1, toolResult('c3', 'r')], { sessionRole: 'ordinary' })
  check(classifyTurnInput(pToolTail, { matched: true, messageCount: 1 }) === 'reminder-only', 'fresh tool-only tail without task is not a new user turn')
}

// 8. Auxiliary producer fidelity and compaction default passthrough
{
  const titleSystem = 'Create a concise title for an AI coding-assistant session from the supplied human messages.\nReturn only the title on one line.\nUse the language of the messages.'
  const titleInput = 'Generate the session title from this JSON array of human messages:\n[{"seq":1,"content":"fix tests"}]'
  const title = projectAuxiliaryRequest(request([user(titleInput)], {
    purpose: 'session-title',
    system: titleSystem,
  }))
  check(title.baseInstructions === titleSystem, 'session-title producer system is preserved exactly')
  check(title.text === `User: ${titleInput}`, 'session-title JSON-framed message is preserved')

  const titleUpdateSystem = `${titleSystem}\nAn existing title is supplied as currentTitle. If it still accurately describes the main topic or task, return it exactly unchanged.\nChange the title only when the messages materially change or expand the main topic or task so that the existing title is no longer accurate.`
  const titleUpdateInput = `Update the session title from this JSON object:\n${JSON.stringify({ currentTitle: 'Fix tests', messages: [{ seq: 2, content: 'add integration coverage' }] })}`
  const titleUpdate = projectAuxiliaryRequest(request([user(titleUpdateInput)], {
    purpose: 'session-title',
    system: titleUpdateSystem,
  }))
  check(titleUpdate.baseInstructions === titleUpdateSystem, 'session-title update system keeps stability/currentTitle rules exactly')
  check(titleUpdate.text === `User: ${titleUpdateInput}`, 'session-title update keeps currentTitle JSON object exactly')

  const reviewSystem = 'REVIEW_POLICY\nYou are the final authorization reviewer for exactly one pending tool call. Return exactly one JSON object and no other text.'
  const reviewMessages = [
    'ENVIRONMENT\n{"cwd":"/work"}',
    JSON.stringify({ kind: 'user-message', role: 'user-instruction', source: { kind: 'user' }, content: [{ type: 'text', text: 'allow this' }] }),
    JSON.stringify({ kind: 'tool-schema', role: 'fact', mode: 'native', name: 'bash', description: 'run a shell command', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }),
    JSON.stringify({ kind: 'tool-call', role: 'fact', mode: 'native', name: 'bash', callId: 'call-9', arguments: { command: 'ls' } }),
    JSON.stringify({ kind: 'tool-call', role: 'fact', mode: 'native', name: 'bash', callId: 'call-10', arguments: { command: 'rm important-file' } }),
  ]
  const review = projectAuxiliaryRequest(request(reviewMessages.map(text => user(text)), {
    purpose: 'auto-review',
    system: reviewSystem,
  }))
  check(review.baseInstructions === reviewSystem, 'auto-review policy is preserved exactly')
  check(review.text === reviewMessages.map(text => `User: ${text}`).join('\n\n'), 'auto-review full environment, schema, history and pending call are preserved exactly')

  const timelineInitialSystem = 'Timeline report style.\nReturn JSON.'
  const timelineInitialMessages = [
    user('earlier user context'),
    assistant('earlier assistant context'),
    user('Write a Timeline report for 2026-12-17T00:00:00.000Z to 2026-12-17T01:00:00.000Z.\n\nReporting focus:\nCapture changes and evidence.'),
  ]
  const timelineInitial = projectAuxiliaryRequest(request(timelineInitialMessages, { purpose: 'timeline-report', system: timelineInitialSystem }))
  check(timelineInitial.baseInstructions === timelineInitialSystem, 'timeline initial system is preserved exactly')
  check(timelineInitial.text === 'User: earlier user context\n\nAssistant: earlier assistant context\n\nUser: Write a Timeline report for 2026-12-17T00:00:00.000Z to 2026-12-17T01:00:00.000Z.\n\nReporting focus:\nCapture changes and evidence.',
    'timeline initial keeps full history prefix and question')

  const timelineAggregateSystem = 'Timeline report style.\nReturn JSON.'
  const aggregateBody = JSON.stringify([{ start: '2026-12-17T00:00:00.000Z', end: '2026-12-17T01:00:00.000Z', summary: 'child report full body' }])
  const aggregateInput = `Write a Timeline report for 2026-12-17T00:00:00.000Z to 2026-12-17T01:00:00.000Z.\nUse the completed child reports as evidence for this period.\n\nReporting focus:\nSummarize children.\n\nCombine these completed child reports:\n${aggregateBody}`
  const timelineAggregate = projectAuxiliaryRequest(request([user(aggregateInput)], { purpose: 'timeline-report', system: timelineAggregateSystem }))
  check(timelineAggregate.baseInstructions === timelineAggregateSystem && timelineAggregate.text === `User: ${aggregateInput}`,
    'timeline aggregate keeps full combined child report body and question')

  const timelineRepairSystem = 'Timeline report style.\nReturn JSON.'
  const repairInput = 'Repair the draft to meet the format and writing rules. Preserve its specific results, evidence, and context. Use only facts and actions from the draft.\n\nValidation issue:\nsummary: Required\n\nDraft (data):\n"draft body with details"'
  const timelineRepair = projectAuxiliaryRequest(request([user(repairInput)], { purpose: 'timeline-report', system: timelineRepairSystem }))
  check(timelineRepair.baseInstructions === timelineRepairSystem && timelineRepair.text === `User: ${repairInput}`,
    'timeline format-repair keeps full issue and draft exactly')

  const unknown = projectAuxiliaryRequest(request([
    user('future helper task'),
  ], { purpose: 'future/unknown-purpose', system: 'producer-owned future prompt\ncontains tool:read documentation' }))
  check(unknown.baseInstructions === 'producer-owned future prompt\ncontains tool:read documentation', 'unknown purpose keeps producer text without filtering')
  check(unknown.text === 'User: future helper task', 'unknown purpose keeps message text unchanged')

  const compactionCatalogText = '<available_skills>COMPACTION_RAW_SKILL_CATALOG</available_skills>'
  const compactionPtcReset = '<system-reminder>\nThis session has a fresh persistent PTC environment for `cua_run_code`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work.\n</system-reminder>'
  const compactionInstructionText = 'You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.'
  const compactionRawSystem = 'DSH system prompt with tool:read tutorial'
  const compactionRaw = projectAuxiliaryRequest(request([
    { role: 'system', content: [block(compactionRawSystem)], source: { kind: 'system-prompt' } },
    user('question one'),
    assistant('answer one'),
    user(compactionCatalogText, { kind: 'skill-catalog' }),
    user(compactionPtcReset, { kind: 'ptc-mode' }),
    user(compactionInstructionText),
  ], { purpose: 'compaction' }))
  check(compactionRaw.baseInstructions === compactionRawSystem
    && compactionRaw.text === `User: question one\n\nAssistant: answer one\n\nUser: ${compactionCatalogText}\n\nUser: ${compactionPtcReset}\n\nUser: ${compactionInstructionText}`,
    'compaction default preserves raw text including skill catalog and PTC reset')
  check(!compactionRaw.baseInstructions.includes('[Codex route capabilities]'), 'compaction default adds no chat contract')
}

// 9. Inputs frozen/detached and no mutation
{
  const auxiliary = projectAuxiliaryRequest(request([
    { role: 'system', content: [block('leading helper system')], source: { kind: 'system-prompt' } },
    user('helper task'),
    assistant('helper answer'),
    user('helper instruction'),
  ], { system: 'options helper system', purpose: 'compaction' }))
  check(auxiliary.baseInstructions === 'options helper system\n\nleading helper system', 'auxiliary keeps raw options.system and leading system')
  check(auxiliary.text === 'User: helper task\n\nAssistant: helper answer\n\nUser: helper instruction', 'auxiliary keeps raw task transcript')
  check(!auxiliary.baseInstructions.includes('[Codex route capabilities]'), 'auxiliary does not add chat route contract')
  expectReject(() => projectAuxiliaryRequest(request([
    user('task'),
    assistant('answer'),
    { role: 'system', content: [block('late system instruction')], source: { kind: 'system-prompt' } },
  ], { purpose: 'compaction' })), 'auxiliary rejects mid-system instead of promoting it', 'system messages after')
  expectReject(() => projectAuxiliaryRequest(request([
    { role: 'developer', content: [block('developer instructions')] },
    user('task'),
  ], { purpose: 'compaction' })), 'auxiliary rejects developer text instead of turning it into User')
  expectReject(() => projectAuxiliaryRequest(request([
    { role: 'unknown', content: [block('mystery')] },
    user('task'),
  ], { purpose: 'compaction' })), 'auxiliary rejects unknown roles')
  expectReject(() => projectAuxiliaryRequest(request([
    { role: 'user', content: [block('')] },
  ], { purpose: 'compaction' })), 'auxiliary rejects an empty user message')
  const auxiliaryTool = projectAuxiliaryRequest(request([
    toolResult('call-9', 'tool body', true),
    user('after tool task'),
  ], { purpose: 'compaction' }))
  check(auxiliaryTool.text.includes('Tool result (callId=call-9, status=error):\ntool body')
    && auxiliaryTool.text.includes('User: after tool task')
    && !auxiliaryTool.text.includes('User: tool body'), 'auxiliary preserves tool role metadata instead of pretending it is User')

  const canonicalJson = value => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value)
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
    return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  const canonical = canonicalJson({
    format: 'dsh-provider-codexcli:history:v3',
    policyVersion: 1,
    baseInstructions: 'base instructions',
    messages: [
      { role: 'user', text: 'hello' },
      { role: 'assistant', text: 'world' },
      { role: 'tool', text: 'result', toolCallId: 'call-1', isError: true },
    ],
  })
  const expected = createHash('sha256').update(canonical, 'utf8').digest('hex')
  const actual = projectedHistoryDigest('base instructions', [
    { role: 'user', text: 'hello' },
    { role: 'assistant', text: 'world' },
    { role: 'tool', text: 'result', toolCallId: 'call-1', isError: true },
  ], 1)
  check(actual === expected, 'v3 canonical digest matches an independent SHA-256 calculation')

  const raw = [systemMessage([{ name: 'tool:read', text: 'x', order: 1 }]), user('mutable'), assistant('answer')]
  const before = JSON.stringify(raw)
  const result = project(raw, { sessionRole: 'ordinary' })
  const digest = result.frontier.digest
  raw[1].content[0].text = 'changed after projection'
  raw.push(user('late append'))
  check(JSON.stringify(raw) !== before, 'test fixture mutation applied')
  check(result.history.messages[0].text === 'mutable' && result.frontier.digest === digest, 'projection and digest are detached from caller mutation')
  check(result.history.baseInstructions === project(raw, { sessionRole: 'ordinary' }).history.baseInstructions, 'base is deterministic across repeated projection')
}

// 10. Built adapter integration: environment, dynamic boundaries, classification,
//     helper read-only, v3 binding commit, and old v2 migration through resume.
{
  class ProbeServer {
    constructor(replies = []) {
      this.running = true
      this.calls = []
      this.handlers = new Set()
      this.nextThread = 1
      this.nextTurn = 1
      this.threads = new Map()
      this.latestByThread = new Map()
      this.replies = [...replies]
      this.deletes = 0
    }

    onNotification(handler) {
      this.handlers.add(handler)
      return () => this.handlers.delete(handler)
    }

    emit(method, params) {
      for (const handler of [...this.handlers]) handler(method, params)
    }

    async request(method, params) {
      const call = { method, params }
      this.calls.push(call)
      if (method === 'thread/start') {
        const id = `thread-${this.nextThread++}`
        this.threads.set(id, { id })
        call.threadId = id
        return { thread: { id }, activePermissionProfile: null }
      }
      if (method === 'thread/resume') {
        if (!this.threads.has(params.threadId)) throw new Error('thread not found')
        return { thread: { id: params.threadId }, activePermissionProfile: null }
      }
      if (method === 'thread/turns/list') {
        const latest = this.latestByThread.get(params.threadId)
        return { data: latest === undefined ? [] : [{ id: latest.id, status: latest.status, items: [] }] }
      }
      if (method === 'turn/start') {
        const turnId = `turn-${this.nextTurn++}`
        call.turnId = turnId
        const answer = this.replies.shift() ?? 'ok'
        const threadId = params.threadId
        setTimeout(() => {
          this.emit('item/agentMessage/delta', { threadId, turnId, itemId: 'item-1', delta: answer })
          this.emit('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'item-1', phase: 'final_answer', text: answer } })
          this.latestByThread.set(threadId, { id: turnId, status: 'completed' })
          this.emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } })
        }, 0)
        return { turn: { id: turnId, status: 'inProgress', items: [] } }
      }
      if (method === 'thread/delete') {
        this.deletes += 1
        return {}
      }
      throw new Error(`unexpected fake request ${method}`)
    }
  }

  const state = {
    surface: { mode: 'read-only', cwd: '/work/a' },
    role: 'subagent',
    ensureCalls: 0,
  }
  const makeAdapter = (server, runtimeState = state) => {
    const runtime = {
      cwd: () => runtimeState.surface.cwd,
      idleRecycleMs: () => 600_000,
      maxThreads: () => 8,
      enabledModels: () => [],
      sessionSurface: () => runtimeState.surface,
      sessionRole: () => runtimeState.role,
      bindingsReady: async () => {},
      ensureServer: async () => {
        runtimeState.ensureCalls += 1
        runtimeState.onEnsureServer?.()
        return server
      },
      serverStopNotice: () => undefined,
    }
    if (runtimeState.injectThirdPartyProfile !== undefined) {
      runtime.injectThirdPartyProfile = () => typeof runtimeState.injectThirdPartyProfile === 'function'
        ? runtimeState.injectThirdPartyProfile()
        : runtimeState.injectThirdPartyProfile === true
    }
    return new CodexChatAdapter(
      { provider: 'codex-cli-work', displayName: 'probe', serviceTier: 'default' },
      () => server,
      {},
      runtime,
      30_000,
      { warn() {}, debug() {} },
    )
  }
  const drive = async (adapter, options) => {
    let text = ''
    let finish
    let error
    try {
      for await (const chunk of adapter.stream({ model: 'gpt-6.3-astra', ...options })) {
        if (chunk.type === 'text-delta') text += chunk.text
        if (chunk.type === 'finish') finish = chunk.reason
      }
    } catch (failure) {
      error = failure
    }
    return { text, finish, code: error?.code, error }
  }
  const callsOf = (server, method) => server.calls.filter(call => call.method === method)
  const envOf = (surface, body) => `${turnEnvironmentPreface(surface)}\n\n${body}`
  const runtimeStateOne = runtime([
    { name: 'subagent:identity', text: identityChild('lead', 'worker-one') },
    { name: 'subagent:delegation', text: 'old patched permission text' },
    { name: 'tool:subagent:depth', text: 'DEPTH_SUBAGENT_COLD_LEAK' },
    { name: 'tool:subagent_fork:depth', text: 'DEPTH_FORK_COLD_LEAK' },
    { name: 'harness:source', text: 'STATE_ONE' },
  ])

  // 10a. New thread base + current turn environment/runtime/time, then append
  //      across surface change without resending unchanged dynamic context.
  {
    state.surface = { mode: 'read-only', cwd: '/work/a' }
    state.role = 'subagent'
    state.ensureCalls = 0
    const server = new ProbeServer(['A1', 'A2'])
    const adapter = makeAdapter(server)
    const system = systemMessage([
      { name: 'tool:read', text: 'DROP_TOOL_TEXT', order: 1 },
      { name: 'dsh:keep', text: 'KEEP_PROJECT_RULE', order: 2 },
    ])
    const m1 = [system, runtimeStateOne, timeContext('TIME_ONE'), user('TASK_ONE')]
    const first = await drive(adapter, { sessionId: 's-int', messages: m1 })
    check(first.finish?.kind === 'stop' && first.text === 'A1', 'integrated new chat completes', first.error?.message)
    const start1 = callsOf(server, 'thread/start')[0]
    const base1 = start1?.params.baseInstructions
    check(base1?.includes('KEEP_PROJECT_RULE') && base1.includes('[Codex route capabilities]')
      && base1.includes('Your name is "worker-one".') && base1.includes('delegated task')
      && !base1.includes('DROP_TOOL_TEXT') && !base1.includes('patched permission'),
    'new thread base has filtered system + strict subagent contract + route capabilities')
    check(!base1.includes('/work/a') && !base1.includes('Working directory:'), 'surface facts stay out of base')
    const runtimeOneText = `<system-reminder>\n${FIRST_INTRO}\n\nSTATE_ONE\n</system-reminder>`
    const firstTurnInput = callsOf(server, 'turn/start')[0]?.params.input[0].text ?? ''
    check(!firstTurnInput.includes('DEPTH_SUBAGENT_COLD_LEAK')
      && !firstTurnInput.includes('DEPTH_FORK_COLD_LEAK'),
    'new chat turn does not leak delegation-depth runtime guidance')
    check(firstTurnInput
      === envOf(state.surface, `${runtimeOneText}\n\nTIME_ONE\n\nUser: TASK_ONE`),
    'new chat turn carries environment + latest runtime/time + transcript')
    check(callsOf(server, 'thread/start')[0]?.params.sandbox === 'read-only', 'new chat thread carries real surface policy')
    const binding1 = adapter.exportBindings()['s-int']
    check(binding1?.frontierMessageCount === 1
      && binding1?.frontierDigest === projectedHistoryDigest(base1, [{ role: 'user', text: 'TASK_ONE' }], 1),
    'committed v3 binding covers projected semantic message count/digest')

    state.surface = { mode: 'workspace-write', cwd: '/work/b' }
    const m2 = [...m1, assistant('A1'), user('TASK_TWO')]
    const second = await drive(adapter, { sessionId: 's-int', messages: m2 })
    check(second.finish?.kind === 'stop' && second.text === 'A2', 'surface-changed follow-up completes')
    check(callsOf(server, 'thread/start').length === 1 && callsOf(server, 'thread/resume').length === 0,
      'surface changes append to the same thread without rebuild')
    const turn2 = callsOf(server, 'turn/start')[1]
    check(turn2?.params.threadId === start1?.threadId
      && turn2?.params.input[0].text === envOf(state.surface, 'TASK_TWO')
      && turn2?.params.sandboxPolicy?.type === 'workspaceWrite',
    'changed surface appears only in the next turn environment and real policy',
    JSON.stringify({ thread: turn2?.params.threadId, start: start1?.threadId, input: turn2?.params.input[0].text, policy: turn2?.params.sandboxPolicy }))
    const binding2 = adapter.exportBindings()['s-int']
    check(binding2?.frontierMessageCount === 3
      && binding2?.frontierDigest === projectedHistoryDigest(base1, [
        { role: 'user', text: 'TASK_ONE' },
        { role: 'assistant', text: 'A1' },
        { role: 'user', text: 'TASK_TWO' },
      ], 1),
    'v3 frontier advances after append independent of surface changes')
  }

  // 10b. Filtered-only runtime update is not resent; effective runtime/time update is.
  {
    state.surface = { mode: 'read-only', cwd: '/work/a' }
    state.role = 'subagent'
    const server = new ProbeServer(['A1', 'A2', 'A3', 'A4'])
    const adapter = makeAdapter(server)
    const system = systemMessage([{ name: 'dsh:keep', text: 'KEEP', order: 1 }])
    const m1 = [system, runtimeStateOne, timeContext('TIME_ONE'), user('TASK_ONE')]
    await drive(adapter, { sessionId: 's-dyn', messages: m1 })
    const m2 = [...m1, assistant('A1'), runtime([
      { name: 'subagent:identity', text: identityChild('lead', 'worker-one') },
      { name: 'harness:source', text: 'STATE_ONE' },
      { name: 'tool:subagent:depth', text: 'DEPTH_SUBAGENT_CHANGED_ONLY' },
      { name: 'tool:subagent_fork:depth', text: 'DEPTH_FORK_CHANGED_ONLY' },
      { name: 'approval:policy', text: 'filtered-changed-only' },
    ], { replacement: true }), user('TASK_TWO')]
    await drive(adapter, { sessionId: 's-dyn', messages: m2 })
    const turn2 = callsOf(server, 'turn/start')[1]
    check(turn2?.params.input[0].text === envOf(state.surface, 'TASK_TWO'),
      'depth/filtered-only runtime update is not resent on append')
    check(callsOf(server, 'thread/start').length === 1, 'depth/filtered-only runtime update does not rebuild the thread')
    const m3 = [...m2, assistant('A2'), runtime([
      { name: 'subagent:identity', text: identityChild('lead', 'worker-one') },
      { name: 'harness:source', text: 'STATE_TWO' },
    ], { replacement: true }), timeContext('TIME_TWO'), user('TASK_THREE')]
    await drive(adapter, { sessionId: 's-dyn', messages: m3 })
    const runtimeTwo = `<system-reminder>\n${REPLACEMENT_INTRO}\n\nSTATE_TWO\n</system-reminder>`
    const turn3 = callsOf(server, 'turn/start')[2]
    check(turn3?.params.threadId === callsOf(server, 'thread/start')[0]?.threadId
      && turn3?.params.input[0].text === envOf(state.surface, `${runtimeTwo}\n\nTIME_TWO\n\nTASK_THREE`),
    'effective runtime/time change is delivered once on the same thread',
    JSON.stringify({ thread: turn3?.params.threadId, input: turn3?.params.input[0].text }))
    check(callsOf(server, 'thread/start').length === 1, 'dynamic update does not rebuild the thread')
  }

  // 10c. Reminder-only tails reject with zero server ensure/RPC; actionable
  //      tool-jobs notice appends; malformed runtime snapshot forces rebuild.
  {
    state.surface = { mode: 'read-only', cwd: '/tmp' }
    state.role = 'ordinary'
    const server = new ProbeServer(['A1', 'A2'])
    const adapter = makeAdapter(server)
    const committedPrefix = [user('OLD_TASK'), assistant('A1')]
    for (const [label, reminder] of [
      ['time', timeContext('TIME_ONLY')],
      ['instructions', user('RULE_ONLY', { kind: 'agent-instructions', form: 'instructions', changes: [] })],
      ['catalog', user('CATALOG_ONLY', { kind: 'skill-catalog' })],
      ['checkpoint', user('CHECKPOINT_ONLY', { kind: 'compact-checkpoint' })],
    ]) {
      const ensureBefore = state.ensureCalls
      const callsBefore = server.calls.length
      const result = await drive(adapter, { sessionId: 's-reminder', messages: [...committedPrefix, reminder] })
      check(result.code === 'INVALID_REQUEST' && state.ensureCalls === ensureBefore && server.calls.length === callsBefore,
        `${label}-only fresh tail rejects before server/RPC`)
    }
    const oldTask = await drive(adapter, { sessionId: 's-notice', messages: [user('OLD_TASK')] })
    check(oldTask.finish?.kind === 'stop', 'notice setup commits')
    const thread1 = callsOf(server, 'thread/start')[0]?.threadId
    const jobNotice = user('JOB_COMPLETED', { kind: 'tool-jobs', form: 'notice', summary: 'job' })
    const noticed = await drive(adapter, {
      sessionId: 's-notice',
      messages: [user('OLD_TASK'), assistant('A1'), jobNotice],
    })
    const noticeTurn = callsOf(server, 'turn/start').at(-1)
    check(noticed.finish?.kind === 'stop' && noticeTurn?.params.threadId === thread1
      && noticeTurn?.params.input[0].text === envOf(state.surface, 'JOB_COMPLETED'),
    'fresh tool-jobs notice is actionable and appends to the existing thread',
    JSON.stringify({ result: noticed.code ?? noticed.finish?.kind, thread: noticeTurn?.params.threadId, expected: thread1, input: noticeTurn?.params.input[0].text }))

    state.role = 'subagent'
    const barrierAdapter = makeAdapter(server)
    const firstBarrier = await drive(barrierAdapter, {
      sessionId: 's-barrier',
      messages: [runtime([{ name: 'subagent:identity', text: identityChild('lead', 'STALE_NAME') }, { name: 'harness:source', text: 'STALE_STATE' }]), user('OLD')],
    })
    check(firstBarrier.finish?.kind === 'stop', 'barrier setup commits')
    const oldThread = callsOf(server, 'thread/start').at(-1)?.threadId
    const startsBefore = callsOf(server, 'thread/start').length
    const malformed = {
      role: 'user',
      content: [block('OPAQUE_SNAPSHOT')],
      source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'harness:source', text: 9 }] },
    }
    const rebuilt = await drive(barrierAdapter, {
      sessionId: 's-barrier',
      messages: [
        runtime([{ name: 'subagent:identity', text: identityChild('lead', 'STALE_NAME') }, { name: 'harness:source', text: 'STALE_STATE' }]),
        user('OLD'), assistant('A1'), malformed, user('AFTER_BARRIER'),
      ],
    })
    const newStart = callsOf(server, 'thread/start').at(-1)
    const newTurn = callsOf(server, 'turn/start').at(-1)
    check(rebuilt.finish?.kind === 'stop'
      && callsOf(server, 'thread/start').length === startsBefore + 1
      && newStart?.threadId !== oldThread
      && !newStart?.params.baseInstructions.includes('STALE_NAME')
      && !newTurn?.params.input[0].text.includes('STALE_STATE')
      && newTurn?.params.input[0].text.includes('User: OPAQUE_SNAPSHOT')
      && newTurn?.params.input[0].text.includes('User: AFTER_BARRIER'),
    'malformed runtime snapshot forces safe rebuild without stale identity/runtime',
    JSON.stringify({ code: rebuilt.code, starts: callsOf(server, 'thread/start').length, startsBefore, start: newStart?.threadId, oldThread, base: newStart?.params.baseInstructions, input: newTurn?.params.input[0].text }))
  }

  // 10d. Helper read-only + raw producer prompt through the actual adapter.
  {
    state.surface = { mode: 'danger-full-access', cwd: '/work/helper' }
    state.role = 'ordinary'
    const server = new ProbeServer(['TITLE'])
    const adapter = makeAdapter(server)
    const helper = await drive(adapter, {
      sessionId: 's-helper',
      purpose: 'session-title',
      system: 'PRODUCER_SYSTEM',
      messages: [user('PRODUCER_INPUT')],
    })
    const start = callsOf(server, 'thread/start')[0]
    const turn = callsOf(server, 'turn/start')[0]
    check(helper.finish?.kind === 'stop' && start?.params.ephemeral === true
      && start.params.sandbox === 'read-only' && start.params.baseInstructions === 'PRODUCER_SYSTEM'
      && turn?.params.sandboxPolicy?.type === 'readOnly' && turn.params.sandboxPolicy.networkAccess === false
      && turn?.params.input[0].text === envOf({ mode: 'read-only', cwd: '/work/helper' }, 'User: PRODUCER_INPUT')
      && adapter.exportBindings()['s-helper'] === undefined,
    'helper is ephemeral read-only with raw producer base and exact environment preface')
  }

  // 10e. Old v2 digest does not authorize append; it resumes/verifies then
  //      rebuilds through the existing replacement path without deleting.
  {
    state.surface = { mode: 'read-only', cwd: '/tmp' }
    state.role = 'ordinary'
    const server = new ProbeServer(['A2'])
    server.threads.set('thread-legacy', { id: 'thread-legacy' })
    server.latestByThread.set('thread-legacy', { id: 'turn-legacy', status: 'completed' })
    const adapter = makeAdapter(server)
    adapter.importBindings({
      's-v2': {
        threadId: 'thread-legacy',
        frontierMessageCount: 1,
        frontierDigest: historyDigest({ messages: [user('q1')] }),
        lastAnswerDigest: assistantDigest('a1'),
        lastTurnId: 'turn-legacy',
        lastUsed: Date.now(),
      },
    })
    const result = await drive(adapter, {
      sessionId: 's-v2',
      messages: [user('q1'), assistant('a1'), user('q2')],
    })
    const start = callsOf(server, 'thread/start')[0]
    const turn = callsOf(server, 'turn/start')[0]
    check(result.finish?.kind === 'stop'
      && callsOf(server, 'thread/resume').length === 1
      && callsOf(server, 'thread/turns/list').length === 1
      && callsOf(server, 'thread/start').length === 1
      && start?.threadId !== 'thread-legacy' && turn?.params.threadId === start?.threadId
      && turn?.params.input[0].text === envOf(state.surface, 'User: q1\n\nAssistant: a1\n\nUser: q2')
      && adapter.exportBindings()['s-v2']?.threadId === start?.threadId
      && server.deletes === 0,
    'legacy v2 binding resumes/verifies then rebuilds under v3 without deletion',
    JSON.stringify({ code: result.code, starts: callsOf(server, 'thread/start').length, resumes: callsOf(server, 'thread/resume').length, lists: callsOf(server, 'thread/turns/list').length, input: turn?.params.input[0].text, binding: adapter.exportBindings()['s-v2'], deletes: server.deletes }))
  }

  // 10f. Assistant boundary must match raw content blocks, not only projected text.
  {
    state.surface = { mode: 'read-only', cwd: '/tmp' }
    state.role = 'ordinary'
    const runBoundary = async (label, rawAssistant, expectRebuild) => {
      const server = new ProbeServer(['A\nB', 'NEXT'])
      const adapter = makeAdapter(server)
      await drive(adapter, { sessionId: `s-boundary-${label}`, messages: [user('q0')] })
      const result = await drive(adapter, {
        sessionId: `s-boundary-${label}`,
        messages: [user('q0'), rawAssistant, user('q2')],
      })
      const starts = callsOf(server, 'thread/start')
      const lastTurn = callsOf(server, 'turn/start').at(-1)
      if (expectRebuild) {
        check(result.finish?.kind === 'stop' && starts.length === 2
          && lastTurn?.params.threadId === starts[1]?.threadId
          && lastTurn?.params.input[0].text === envOf(state.surface, 'User: q0\n\nAssistant: A\nB\n\nUser: q2'),
        `assistant boundary rebuilds for ${label}`,
        JSON.stringify({ starts: starts.length, input: lastTurn?.params.input[0].text }))
      } else {
        check(result.finish?.kind === 'stop' && starts.length === 1
          && lastTurn?.params.threadId === starts[0]?.threadId
          && lastTurn?.params.input[0].text === envOf(state.surface, 'q2'),
        `assistant boundary appends for ${label}`)
      }
    }
    await runBoundary('single-block', assistant('A\nB'), false)
    await runBoundary('split-block', { role: 'assistant', content: [block('A'), block('B')], source: { kind: 'model', provider: 'x', model: 'y' } }, true)
    await runBoundary('extra-tool-call', {
      role: 'assistant',
      content: [block('A\nB'), { type: 'tool-call', id: 'call-x', name: 'bash', arguments: '{}' }],
      source: { kind: 'model', provider: 'x', model: 'y' },
    }, true)
  }

  // 10g. Ordinary chat renders tool results with their real role/status labels.
  {
    state.surface = { mode: 'read-only', cwd: '/tmp' }
    state.role = 'ordinary'
    const server = new ProbeServer(['DONE'])
    const adapter = makeAdapter(server)
    const result = await drive(adapter, {
      sessionId: 's-tool-outbound',
      messages: [
        user('q'),
        toolResult('tool-7', 'OK_BODY', false),
        toolResult('tool-8', 'ERR_BODY', true),
      ],
    })
    const input = callsOf(server, 'turn/start')[0]?.params.input[0].text ?? ''
    const expected = envOf(state.surface, [
      'User: q',
      'Tool result (callId=tool-7, status=success):\nOK_BODY',
      'Tool result (callId=tool-8, status=error):\nERR_BODY',
    ].join('\n\n'))
    check(result.finish?.kind === 'stop' && input === expected,
      'ordinary chat renders success/error tool results with exact labels',
      JSON.stringify({ input, expected }))
    check(input.includes('Tool result (callId=tool-7, status=success):') && !input.includes('User: OK_BODY'),
      'ordinary chat success tool result is not mislabeled as User')
    check(input.includes('Tool result (callId=tool-8, status=error):') && !input.includes('User: ERR_BODY'),
      'ordinary chat error tool result is neither mislabeled nor forced to success')
  }

  // 10h. Third-party profile switch: default off, request-scoped snapshot,
  //      effective-base rebuilds, no-op without controlled sections, history refusal.
  {
    // Absent runtime getter defaults to off.
    state.surface = { mode: 'read-only', cwd: '/tmp' }
    state.role = 'ordinary'
    state.ensureCalls = 0
    state.injectThirdPartyProfile = undefined
    state.onEnsureServer = undefined
    const defaultServer = new ProbeServer(['D1'])
    const defaultAdapter = makeAdapter(defaultServer)
    const defaultResult = await drive(defaultAdapter, {
      sessionId: 's-profile-default',
      messages: [systemMessage([{ name: 'dsh-purge', text: 'DEFAULT_PROFILE_SENTINEL', order: 1 }]), user('D')],
    })
    check(defaultResult.finish?.kind === 'stop'
      && !callsOf(defaultServer, 'thread/start')[0]?.params.baseInstructions.includes('DEFAULT_PROFILE_SENTINEL'),
    'adapter defaults third-party profile injection to off when runtime getter is absent')

    // Getter reads once before the await; flipping inside ensureServer affects only the next turn.
    let enabled = false
    let injectReads = 0
    let flipped = false
    state.ensureCalls = 0
    state.injectThirdPartyProfile = () => { injectReads += 1; return enabled }
    state.onEnsureServer = () => { if (!flipped) { enabled = true; flipped = true } }
    const toggleServer = new ProbeServer(['P1', 'P2', 'P3'])
    const toggleAdapter = makeAdapter(toggleServer)
    const profileSystem = systemMessage([
      { name: 'dsh-purge', text: 'PROFILE_ON_SENTINEL', order: 1 },
      { name: 'dsh:keep', text: 'PROFILE_KEEP_BASE', order: 2 },
    ])
    const p1 = [profileSystem, user('P_TASK_ONE')]
    const first = await drive(toggleAdapter, { sessionId: 's-profile-toggle', messages: p1 })
    check(first.finish?.kind === 'stop' && first.text === 'P1' && injectReads === 1,
      'profile switch first request reads the flag once and uses the pre-await value',
      JSON.stringify({ code: first.code, text: first.text, reads: injectReads }))
    const starts1 = callsOf(toggleServer, 'thread/start')
    check(starts1.length === 1
      && starts1[0]?.params.baseInstructions.includes('PROFILE_KEEP_BASE')
      && !starts1[0]?.params.baseInstructions.includes('PROFILE_ON_SENTINEL')
      && !callsOf(toggleServer, 'turn/start')[0]?.params.input[0].text.includes('PROFILE_ON_SENTINEL'),
    'default-off request uses the old flag value despite ensureServer flipping config')
    const expectedOffBase = project([profileSystem, user('P_TASK_ONE')], { sessionRole: 'ordinary' }).history.baseInstructions
    const expectedOffDigest = projectedHistoryDigest(expectedOffBase, [{ role: 'user', text: 'P_TASK_ONE' }], 1)
    check(toggleAdapter.exportBindings()['s-profile-toggle']?.frontierDigest === expectedOffDigest,
      'committed frontier digest uses the pre-await off snapshot after ensureServer flips config')
    state.onEnsureServer = undefined
    const p2 = [...p1, assistant('P1'), user('P_TASK_TWO')]
    const second = await drive(toggleAdapter, { sessionId: 's-profile-toggle', messages: p2 })
    const starts2 = callsOf(toggleServer, 'thread/start')
    check(second.finish?.kind === 'stop' && second.text === 'P2' && injectReads === 2
      && starts2.length === 2
      && starts2[1]?.params.baseInstructions.includes('PROFILE_ON_SENTINEL')
      && starts2[1]?.params.baseInstructions.includes('PROFILE_KEEP_BASE')
      && starts2[1]?.threadId !== starts1[0]?.threadId,
    'enabling the switch changes base and rebuilds on the next turn',
    JSON.stringify({ code: second.code, reads: injectReads, starts: starts2.map(s => s.threadId) }))
    enabled = false
    const p3 = [...p2, assistant('P2'), user('P_TASK_THREE')]
    const third = await drive(toggleAdapter, { sessionId: 's-profile-toggle', messages: p3 })
    const starts3 = callsOf(toggleServer, 'thread/start')
    check(third.finish?.kind === 'stop' && third.text === 'P3' && injectReads === 3
      && starts3.length === 3
      && !starts3[2]?.params.baseInstructions.includes('PROFILE_ON_SENTINEL')
      && starts3[2]?.threadId !== starts2[1]?.threadId
      && toggleServer.deletes === 0,
    'disabling the switch changes base back, rebuilds, and never deletes old threads',
    JSON.stringify({ code: third.code, reads: injectReads, starts: starts3.map(s => s.threadId) }))

    // Toggle without controlled sections: base/digest unchanged, same thread is reused.
    state.ensureCalls = 0
    enabled = false
    let plainReads = 0
    state.injectThirdPartyProfile = () => { plainReads += 1; return enabled }
    const plainServer = new ProbeServer(['Q1', 'Q2'])
    const plainAdapter = makeAdapter(plainServer)
    const q1 = [systemMessage([{ name: 'dsh:keep', text: 'PLAIN_KEEP_BASE', order: 1 }]), user('PLAIN_ONE')]
    await drive(plainAdapter, { sessionId: 's-profile-plain', messages: q1 })
    enabled = true
    const q2 = [...q1, assistant('Q1'), user('PLAIN_TWO')]
    const plainSecond = await drive(plainAdapter, { sessionId: 's-profile-plain', messages: q2 })
    const plainStarts = callsOf(plainServer, 'thread/start')
    const plainTurns = callsOf(plainServer, 'turn/start')
    check(plainSecond.finish?.kind === 'stop' && plainReads === 2
      && plainStarts.length === 1
      && plainTurns.length === 2
      && plainTurns[1]?.params.threadId === plainStarts[0]?.threadId,
    'toggle without controlled sections does not rebuild and keeps the same thread')

    // History containing a controlled mid-system update works OFF, refuses ON before RPC,
    // keeps the binding unchanged, and continues ON->OFF on the same thread.
    state.ensureCalls = 0
    enabled = false
    state.injectThirdPartyProfile = () => enabled
    const historyServer = new ProbeServer(['H1', 'H2'])
    const historyAdapter = makeAdapter(historyServer)
    const midProfile = {
      role: 'system',
      content: [block('third-party rule update')],
      source: {
        kind: 'system-prompt',
        sections: [{ name: 'dsh-purge', state: 'active', order: 1, contentIndex: 0 }],
      },
    }
    const historyPrefix = [user('H_Q1'), assistant('H_A0'), midProfile, user('H_Q2')]
    const historyOff = await drive(historyAdapter, { sessionId: 's-profile-history', messages: historyPrefix })
    check(historyOff.finish?.kind === 'stop' && historyOff.text === 'H1',
      'mid-system third-party history projects when switch is off', historyOff.error?.message)
    const bindingBefore = JSON.stringify(historyAdapter.exportBindings()['s-profile-history'])
    const callsBefore = historyServer.calls.length
    const ensuresBefore = state.ensureCalls
    enabled = true
    const historyFailed = await drive(historyAdapter, {
      sessionId: 's-profile-history',
      messages: [...historyPrefix, assistant('H1'), user('H_Q3')],
    })
    check(historyFailed.code === 'INVALID_REQUEST'
      && historyServer.calls.length === callsBefore
      && state.ensureCalls === ensuresBefore
      && JSON.stringify(historyAdapter.exportBindings()['s-profile-history']) === bindingBefore,
    'enabling switch over a controlled mid-system history refuses before RPC and does not advance binding',
    JSON.stringify({ code: historyFailed.code, calls: historyServer.calls.length, callsBefore, ensures: state.ensureCalls, ensuresBefore }))
    enabled = false
    const historyResumed = await drive(historyAdapter, {
      sessionId: 's-profile-history',
      messages: [...historyPrefix, assistant('H1'), user('H_Q3')],
    })
    check(historyResumed.finish?.kind === 'stop' && historyResumed.text === 'H2'
      && callsOf(historyServer, 'thread/start').length === 1
      && callsOf(historyServer, 'turn/start').at(-1)?.params.threadId === callsOf(historyServer, 'thread/start')[0]?.threadId,
    'switching off again continues the same history session on its existing thread')

    state.injectThirdPartyProfile = undefined
    state.onEnsureServer = undefined
  }
}

console.log(`v012 projection and integration: ${passes} PASS, ${failures} FAIL`)
process.exitCode = failures === 0 ? 0 : 1
