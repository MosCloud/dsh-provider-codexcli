/** Human commands: task boundaries and parent-owned, replayable attribution. No CLI. */
import assert from 'node:assert/strict'
import { parseTask, exactModel, readTasks } from '../../lib/delegation-task.js'
import { projectChatRequest } from '../../lib/request-projection.js'

const codex = input => parseTask('codex-cli', input)
const other = input => parseTask('delegate', input)
const pass = name => console.log('PASS commands: ' + name)
const text = '检查迁移 --model B\n  保留空白  '
assert.deepEqual(codex(' --label "评审 路由" --model A --effort auto -- ' + text),
  { model: 'A', effort: 'auto', label: '评审 路由', prompt: text })
assert.equal(codex(' ' + text).prompt, text)
assert.equal(codex(' -- --model B').prompt, '--model B')
assert.equal(codex(' --  使用模型 B').prompt, ' 使用模型 B')
assert.equal(codex(' 使用模型 Open AI、推理强度 high -- 任务').model, 'Open AI')
assert.equal(codex(' 使用模型 A -- 任务').model, 'A')
assert.equal(codex(' --effort auto -- 任务').effort, 'auto')
assert.equal(other(' --provider other --model "Local Model" -- 任务').model, 'Local Model')
assert.equal(codex(' ' + '😀'.repeat(65)).label, '😀'.repeat(63) + '…')
pass('flags, controlled Chinese, escape, Unicode label and multiline payload are separate')

for (const bad of ['', '--', '--model a', '--model a --model b -- task', '--model -- task',
  '使用模型   -- TASK_BLANK', '使用模型  、推理强度 high -- TASK_BLANKLEVEL',
  '使用模型 A、推理强度 high 任务', '使用模型 A --effort x -- 任务', '--provider x -- task',
  '--label "two\nlines" -- task', '--label "unfinished -- task', '--preset standard -- x',
  '--sandbox all -- x', '--parent p -- x', '--label "" -- x', '--effort high -- ']) {
  assert.throws(() => codex(bad), /\/codex-cli/, bad)
}
for (const bad of ['任务', '--model A -- task', '--provider codex-cli --model A -- task']) {
  assert.throws(() => other(bad), /\/delegate/)
}
const models = [{ id: 'a', name: '共同' }, { id: 'b', name: '共同' }, { id: 'c', name: 'a' }]
assert.equal(exactModel('a', models), 'a')
assert.equal(exactModel('共同', [models[0]]), 'a')
for (const bad of ['共同', '共', 'A']) assert.throws(() => exactModel(bad, models))
pass('ambiguous, partial, duplicate, unsupported selection and missing task fail closed')

const id = 'cmd-abcdef01-1'
const run = { type: 'command/run', data: { name: 'delegate', commandId: id, source: {kind:'user'} } }
const cat = { type: 'subagent/catalog', data: { name: id, version: 3, mode: 'continuable', label: '复核', childId: 'c' } }
const done = { type: 'command/done', data: { commandId: id, kind: 'error' } }
const message = (id, kind, stopReason) => ({
  type: 'user/message', data: { id, role: 'user', source: { kind, senderSessionId: 'c', stopReason },
    content: [{ type: 'text', text: 'SAME_BODY' }] },
})
const relay = message('one', 'agent-message'), notice = message('two', 'subagent-settled', 'completed')
const events = [run, cat, relay, notice]
const session = (events, inheritedEventCount = 0, starts = []) => ({
  inheritedEventCount, async readEvents(start) {
    starts.push(start)
    return events.map((e, seq) => ({ ...e, seq })).slice(start)
  },
})
const project = async (s, items = [relay, notice], role='ordinary') => {
  const tasks = await readTasks(s)
  return projectChatRequest({ messages: items.map(e=>e.data) },
    { sessionRole: role, route: 'unified', tasks }).history.messages.map(x=>x.text)
}
const starts = [], parent = session(events, 0, starts)
const before = await project(parent)
assert.match(before[0], /复核.*agent-message/)
assert(!before[0].includes('completed'))
assert.match(before[1], /复核.*subagent-settled.*completed/)
assert(before.every(t=>t.split('SAME_BODY').length===2))
events.push(done)
assert.deepEqual(await project(parent), before)
assert.deepEqual(starts, [0, 4])
assert.deepEqual(await project(session(events)), before)
const next = message('three', 'subagent-settled', 'error')
events.push(next)
assert.match((await project(parent, [next]))[0], /复核.*error/)
pass('early settlement survives late error, incremental read, cold replay, relay and continuation')

for (const s of [session(events, 2), session([cat, run, notice]), session([run, done, cat, notice]),
  session([run, cat, cat, notice]), session([run, run, cat, notice]), session([run, notice])]) {
  assert(!(await project(s)).join('').includes('复核'))
}
const fake = structuredClone(notice)
fake.data.source.senderSessionId = 'foreign'
assert(!(await project(parent,[fake])).join('').includes('复核'))
assert(!(await project(parent,[notice],'subagent')).join('').includes('复核'))
const alternate = { ...cat, data: { ...cat.data, label: '另一个父会话' } }
assert.match((await project(session([run,alternate,notice]),[notice]))[0], /另一个父会话/)
pass('same name across parents, inherited prefix, forged sender, duplicate or missing evidence never borrow a label')
