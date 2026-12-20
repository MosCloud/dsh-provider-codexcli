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
  check(c.selectWorkAnswer() === 'second' && c.selectFinalAnswer() === 'second', 'multiple final picks last; duplicate same-item completion cannot replace first authoritative record')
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
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`); process.exitCode = failed === 0 ? 0 : 1
