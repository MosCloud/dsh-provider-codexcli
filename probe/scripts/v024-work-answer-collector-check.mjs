#!/usr/bin/env node
import { AgentAnswerCollector } from '../../lib/agent-answer.js'
let failed = 0
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`); if (!ok) failed += 1 }
{
  const c = new AgentAnswerCollector()
  c.noteStarted('think', 'commentary'); c.noteDelta('think', 'planning')
  c.noteStarted('ans', 'final_answer'); c.noteDelta('ans', 'An'); c.noteCompleted('ans', 'Answer.', 'final_answer')
  c.noteCompleted('think', 'planning', undefined)
  check(c.selectWorkAnswer() === 'Answer.' && c.selectFinalAnswer() === 'Answer.', '17B commentary+final publishes only final; completed authoritative text replaces delta prefix')
}
{
  const c = new AgentAnswerCollector(); c.noteDelta('unknown', 'progress words')
  c.noteCompleted('unknown', 'final body', undefined)
  check(c.selectWorkAnswer() === 'final body', 'unknown completed phase is a non-commentary candidate; its completed body is authoritative')
}
{
  const c = new AgentAnswerCollector(); c.noteDelta('i', 'old delta'); c.noteCompleted('i', '', undefined)
  check(c.selectWorkAnswer() === undefined && c.selectFinalAnswer() === 'old delta', 'Work explicit empty completion is authoritative (no delta revival); Agent legacy empty fallback preserved')
}
{
  const c = new AgentAnswerCollector(); c.noteStarted('i', 'commentary'); c.noteDelta('i', 'secret'); c.noteCompleted('i', 'secret done', undefined)
  check(c.selectWorkAnswer() === undefined && c.selectFinalAnswer() === undefined, 'started commentary cannot become answer when completed omits phase')
}
{
  const c = new AgentAnswerCollector(); c.noteStarted('f1', 'final_answer'); c.noteCompleted('f1', 'first', 'final_answer'); c.noteStarted('f2', 'final_answer'); c.noteCompleted('f2', 'second', 'final_answer'); c.noteCompleted('f1', 'late duplicate', 'final_answer')
  check(c.selectWorkAnswer() === 'second' && c.selectFinalAnswer() === 'second' && c.conflictReason !== undefined, 'multiple final picks last; conflicting duplicate same-item completion flags conflict without replacing first authoritative record')
}
{
  const c = new AgentAnswerCollector(); c.noteDelta('legacy', 'only old stream')
  const multiple = new AgentAnswerCollector(); multiple.noteDelta('a', 'a'); multiple.noteDelta('b', 'b')
  check(c.selectWorkAnswer() === 'only old stream' && multiple.selectWorkAnswer() === undefined, 'single delta-only legacy item is published; multiple uncompleted items are not guessed')
}
{
  const c = new AgentAnswerCollector(); c.noteStarted('p', 'partial_answer'); c.noteCompleted('p', 'partial body', 'partial_answer'); c.noteCompleted('bad', '', 'final_answer')
  check(c.selectWorkAnswer() === undefined, 'explicit empty final is authoritative and does not revive an earlier partial or delta')
}
{
  const c = new AgentAnswerCollector(); c.noteDelta('x', 'progress'); c.noteCompleted('x', 'progress', 'commentary')
  check(c.selectWorkAnswer() === undefined && c.selectFinalAnswer() === undefined, 'commentary-only completed item never enters Work legacy delta fallback or Agent answer')
}
{
  const c = new AgentAnswerCollector(); c.noteDelta('x', 'late progress'); c.noteCompleted('x', 'late progress', undefined); c.noteStarted('x', 'commentary')
  check(c.selectWorkAnswer() === undefined && c.selectFinalAnswer() === undefined, 'late started commentary retags earlier phase-less completed item as progress')
}
{
  const c = new AgentAnswerCollector(); c.noteStarted('x', undefined); c.noteStarted('x', 'commentary'); c.noteDelta('x', 'progress'); c.noteCompleted('x', 'progress', undefined)
  check(c.selectWorkAnswer() === undefined && c.selectFinalAnswer() === undefined, 'unknown started phase upgraded by later commentary prevents completed and delta-only leaks')
}
{
  const c = new AgentAnswerCollector(); c.noteStarted('x', undefined); c.noteStarted('x', 'commentary'); c.noteDelta('x', 'progress only')
  check(c.selectWorkAnswer() === undefined, 'commentary upgraded without completed excludes Work legacy single-delta fallback')
}
// B8: full/partial/notLoaded terminal snapshots, phase/text merge, conflicts and compatibility.
{
  const c = new AgentAnswerCollector()
  c.noteTerminal([{ id: 'ans', text: 'Answer.', phase: 'final_answer' }], 'full')
  check(c.selectFinalAnswer() === 'Answer.' && c.selectWorkAnswer() === 'Answer.' && c.conflictReason === undefined,
    'B8 full terminal snapshot alone supplies final answer to Agent and Work')
}
{
  const c = new AgentAnswerCollector()
  c.noteDelta('ans', 'An')
  c.noteTerminal([{ id: 'ans', text: 'Answer.', phase: 'final_answer' }], 'full')
  check(c.selectFinalAnswer() === 'Answer.' && c.selectWorkAnswer() === 'Answer.' && c.conflictReason === undefined,
    'B8 full terminal answer beats truncated delta prefix')
}
{
  const c = new AgentAnswerCollector()
  c.noteCompleted('ans', 'An', 'final_answer')
  c.noteTerminal([{ id: 'ans', text: 'Answer.', phase: 'final_answer' }], 'full')
  check(c.selectFinalAnswer() === 'Answer.' && c.selectWorkAnswer() === 'Answer.' && c.conflictReason === undefined,
    'B8 terminal full snapshot completes a shorter completed final by prefix')
}
{
  const c = new AgentAnswerCollector()
  c.noteCompleted('draft', 'Draft.', 'partial_answer')
  c.noteDelta('ans', 'An')
  c.noteTerminal([
    { id: 'draft', text: 'Draft.', phase: 'partial_answer' },
    { id: 'ans', text: 'Answer.', phase: 'final_answer' },
  ], 'full')
  check(c.selectFinalAnswer() === 'Answer.' && c.selectWorkAnswer() === 'Answer.' && c.conflictReason === undefined,
    'B8 full terminal final wins over earlier partial_answer and delta prefix')
}
{
  const c = new AgentAnswerCollector()
  c.noteCompleted('ans', 'Answer.', 'final_answer')
  c.noteCompleted('ans', 'Answer.', 'final_answer')
  c.noteTerminal([{ id: 'ans', text: 'Answer.', phase: 'final_answer' }], 'full')
  check(c.selectFinalAnswer() === 'Answer.' && c.selectWorkAnswer() === 'Answer.' && c.conflictReason === undefined,
    'B8 identical duplicate completion/terminal replay is idempotent')
  const stale = new AgentAnswerCollector()
  stale.noteCompleted('ans', 'Answer.', 'final_answer')
  stale.noteCompleted('ans', 'An', 'final_answer')
  check(stale.selectFinalAnswer() === 'Answer.' && stale.selectWorkAnswer() === 'Answer.' && stale.conflictReason === undefined,
    'B8 shorter out-of-order completion does not truncate recorded final')
}
{
  const c = new AgentAnswerCollector()
  c.noteCompleted('prog', 'Progress', undefined)
  c.noteCompleted('prog', 'Progress', 'commentary')
  check(c.selectFinalAnswer() === undefined && c.selectWorkAnswer() === undefined && c.conflictReason === undefined,
    'B8 known commentary corrects an earlier phase-unknown completion')
  const known = new AgentAnswerCollector()
  known.noteCompleted('prog', 'Progress', 'commentary')
  known.noteCompleted('prog', 'Progress', undefined)
  check(known.selectFinalAnswer() === undefined && known.selectWorkAnswer() === undefined && known.conflictReason === undefined,
    'B8 unknown later phase does not erase a recorded commentary phase')
}
{
  const c = new AgentAnswerCollector()
  c.noteCompleted('ans', 'Answer.', 'final_answer')
  c.noteCompleted('ans', 'Answer.', 'partial_answer')
  c.noteCompleted('ans', 'Different', 'commentary')
  check(c.selectFinalAnswer() === 'Answer.' && c.selectWorkAnswer() === 'Answer.' && c.conflictReason === undefined,
    'B8 commentary/partial_answer cannot replace a final_answer')
  const upgraded = new AgentAnswerCollector()
  upgraded.noteCompleted('ans', 'Answer.', 'partial_answer')
  upgraded.noteCompleted('ans', 'Answer.', 'final_answer')
  check(upgraded.selectFinalAnswer() === 'Answer.' && upgraded.selectWorkAnswer() === 'Answer.' && upgraded.conflictReason === undefined,
    'B8 compatible higher phase completes a partial_answer to final_answer')
}
{
  const c = new AgentAnswerCollector()
  c.noteCompleted('ans', 'Answer.', 'final_answer')
  c.noteCompleted('ans', 'Different', 'final_answer')
  check(c.conflictReason !== undefined && c.selectFinalAnswer() === 'Answer.' && c.selectWorkAnswer() === 'Answer.',
    'B8 non-prefix duplicate completion sets conflict without replacing evidence')
  const terminal = new AgentAnswerCollector()
  terminal.noteCompleted('ans', 'An', 'final_answer')
  terminal.noteTerminal([{ id: 'ans', text: 'Different', phase: 'final_answer' }], 'full')
  check(terminal.conflictReason !== undefined, 'B8 non-prefix full terminal snapshot conflict is detected')
  const empty = new AgentAnswerCollector()
  empty.noteCompleted('ans', 'Answer.', 'final_answer')
  empty.noteCompleted('ans', '', 'final_answer')
  check(empty.conflictReason !== undefined, 'B8 non-empty completion followed by explicit empty completion conflicts')
}
{
  const partial = new AgentAnswerCollector()
  partial.noteTerminal([{ id: 'ans', text: 'Answer.', phase: 'final_answer' }], 'partial')
  const notLoaded = new AgentAnswerCollector()
  notLoaded.noteTerminal([{ id: 'ans', text: 'Answer.', phase: 'final_answer' }], 'notLoaded')
  check(partial.selectFinalAnswer() === undefined && partial.selectWorkAnswer() === undefined && partial.conflictReason === undefined
    && notLoaded.selectFinalAnswer() === undefined && notLoaded.selectWorkAnswer() === undefined && notLoaded.conflictReason === undefined,
    'B8 partial/summary and notLoaded terminal views never supply answer evidence')
  const ignored = new AgentAnswerCollector()
  ignored.noteCompleted('ans', 'Answer.', 'final_answer')
  ignored.noteTerminal([{ id: 'ans', text: 'Different', phase: 'final_answer' }], 'partial')
  check(ignored.selectFinalAnswer() === 'Answer.' && ignored.selectWorkAnswer() === 'Answer.' && ignored.conflictReason === undefined,
    'B8 non-complete terminal view cannot override recorded answer or mark conflict')
}
{
  const c = new AgentAnswerCollector()
  c.noteCompleted('first', 'First.', 'final_answer')
  c.noteTerminal([
    { id: 'second', text: 'Second.', phase: 'final_answer' },
    { id: 'first', text: 'First.', phase: 'final_answer' },
  ], 'full')
  check(c.selectFinalAnswer() === 'First.' && c.selectWorkAnswer() === 'First.' && c.conflictReason === undefined,
    'B8 full terminal snapshot order determines the last explicit final')
}
{
  const deltaOnly = new AgentAnswerCollector()
  deltaOnly.noteDelta('ans', 'An')
  deltaOnly.noteTerminal([{ id: 'other', text: 'Progress', phase: 'commentary' }], 'full')
  check(deltaOnly.selectWorkAnswer() === undefined && deltaOnly.selectFinalAnswer() === undefined && deltaOnly.conflictReason === undefined,
    'B8 full terminal snapshot disables lone delta-only Work legacy fallback')
  const emptyFull = new AgentAnswerCollector()
  emptyFull.noteDelta('ans', 'An')
  emptyFull.noteTerminal([], 'full')
  check(emptyFull.selectWorkAnswer() === undefined && emptyFull.selectFinalAnswer() === undefined && emptyFull.conflictReason === undefined,
    'B8 empty full terminal snapshot does not revive Work delta fallback')
  const notLoaded = new AgentAnswerCollector()
  notLoaded.noteDelta('ans', 'An')
  notLoaded.noteTerminal([], 'notLoaded')
  check(notLoaded.selectWorkAnswer() === 'An' && notLoaded.selectFinalAnswer() === undefined,
    'B8 notLoaded terminal keeps legacy Work delta-only compatibility')
}
// B8 second-round review: phase-less same-ID evidence inherits the explicit completed phase, not started phase.
for (const started of ['partial_answer', 'commentary']) {
  const completedRepair = new AgentAnswerCollector()
  completedRepair.noteStarted('ans', started)
  completedRepair.noteCompleted('ans', 'An', 'final_answer')
  completedRepair.noteCompleted('ans', 'Answer.', undefined)
  check(completedRepair.selectFinalAnswer() === 'Answer.' && completedRepair.selectWorkAnswer() === 'Answer.'
    && completedRepair.conflictReason === undefined,
  `B8 missing completion phase after explicit final extends prefix (started=${started})`)

  const completedConflict = new AgentAnswerCollector()
  completedConflict.noteStarted('ans', started)
  completedConflict.noteCompleted('ans', 'An', 'final_answer')
  completedConflict.noteCompleted('ans', 'Different', undefined)
  check(completedConflict.conflictReason !== undefined
    && completedConflict.selectFinalAnswer() === 'An' && completedConflict.selectWorkAnswer() === 'An',
  `B8 missing completion phase after explicit final detects conflict (started=${started})`)

  const terminalRepair = new AgentAnswerCollector()
  terminalRepair.noteStarted('ans', started)
  terminalRepair.noteCompleted('ans', 'An', 'final_answer')
  terminalRepair.noteTerminal([{ id: 'ans', text: 'Answer.', phase: undefined }], 'full')
  check(terminalRepair.selectFinalAnswer() === 'Answer.' && terminalRepair.selectWorkAnswer() === 'Answer.'
    && terminalRepair.conflictReason === undefined,
  `B8 missing terminal phase after explicit final extends prefix (started=${started})`)

  const terminalConflict = new AgentAnswerCollector()
  terminalConflict.noteStarted('ans', started)
  terminalConflict.noteCompleted('ans', 'An', 'final_answer')
  terminalConflict.noteTerminal([{ id: 'ans', text: 'Different', phase: undefined }], 'full')
  check(terminalConflict.conflictReason !== undefined
    && terminalConflict.selectFinalAnswer() === 'An' && terminalConflict.selectWorkAnswer() === 'An',
  `B8 missing terminal phase after explicit final detects conflict (started=${started})`)
}
{
  const c = new AgentAnswerCollector()
  c.noteStarted('ans', 'partial_answer')
  c.noteCompleted('ans', 'Answer.', 'final_answer')
  c.noteTerminal([{ id: 'ans', text: '', phase: undefined }], 'full')
  check(c.conflictReason !== undefined, 'B8 missing terminal phase non-empty to empty completion still conflicts')
}
{
  const c = new AgentAnswerCollector()
  c.noteCompleted('ans', 'An', 'final_answer')
  c.noteTerminal([{ id: 'ans', text: 'Answer.', phase: undefined }], 'full')
  check(c.selectFinalAnswer() === 'Answer.' && c.selectWorkAnswer() === 'Answer.' && c.conflictReason === undefined,
    'B8 missing terminal phase without started still extends explicit final')
  const explicit = new AgentAnswerCollector()
  explicit.noteStarted('ans', 'partial_answer')
  explicit.noteCompleted('ans', 'An', 'final_answer')
  explicit.noteTerminal([{ id: 'ans', text: 'Answer.', phase: 'final_answer' }], 'full')
  check(explicit.selectFinalAnswer() === 'Answer.' && explicit.selectWorkAnswer() === 'Answer.' && explicit.conflictReason === undefined,
    'B8 explicit final terminal phase after started partial still extends prefix')
}
{
  const lower = new AgentAnswerCollector()
  lower.noteStarted('ans', 'partial_answer')
  lower.noteCompleted('ans', 'Answer.', 'final_answer')
  lower.noteCompleted('ans', 'Different', 'partial_answer')
  lower.noteCompleted('ans', 'Different', 'commentary')
  check(lower.selectFinalAnswer() === 'Answer.' && lower.selectWorkAnswer() === 'Answer.' && lower.conflictReason === undefined,
    'B8 explicit lower-priority updates still do not replace final or conflict with a stale started phase')
  const commentary = new AgentAnswerCollector()
  commentary.noteStarted('x', 'final_answer')
  commentary.noteCompleted('x', 'Progress', 'commentary')
  commentary.noteTerminal([{ id: 'x', text: 'Progress', phase: undefined }], 'full')
  check(commentary.selectFinalAnswer() === undefined && commentary.selectWorkAnswer() === undefined && commentary.conflictReason === undefined,
    'B8 missing phase continues explicit commentary instead of a higher-rank started phase')
  const partial = new AgentAnswerCollector()
  partial.noteCompleted('answer', 'FINAL', 'final_answer')
  partial.noteStarted('x', 'final_answer')
  partial.noteCompleted('x', 'Draft.', 'partial_answer')
  partial.noteTerminal([
    { id: 'answer', text: 'FINAL', phase: 'final_answer' },
    { id: 'x', text: 'Draft. more', phase: undefined },
  ], 'full')
  check(partial.selectFinalAnswer() === 'FINAL' && partial.selectWorkAnswer() === 'FINAL' && partial.conflictReason === undefined,
    'B8 missing phase continues explicit partial instead of promoting it to a started final')
  const late = new AgentAnswerCollector()
  late.noteCompleted('ans', 'An', 'final_answer')
  late.noteStarted('ans', 'commentary')
  late.noteTerminal([{ id: 'ans', text: 'Answer.', phase: undefined }], 'full')
  check(late.selectFinalAnswer() === 'Answer.' && late.selectWorkAnswer() === 'Answer.' && late.conflictReason === undefined,
    'B8 late started phase cannot override explicit final for a missing-phase terminal update')
}
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
