// Cases 08 and 09. Use the actual file store and a consistent latest turn.
// Fix both the input history and the RPC view, then change only the load clock.
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import assert from 'node:assert/strict'
import {root,dir,BindingStore,SessionCoordinator,PlacementManager,createAdapter,collect,msg,Fake} from './base.mjs'
const {assistantDigest}=await import(root+'/lib/bindings.js')
const LEGACY_BINDING_MAX_AGE_MS=7*24*60*60*1000
const sessionId='synthetic'
const question=msg('first question')
async function open(filePath,server,now,mode='chat') {
  const store=new BindingStore({filePath,...(now===undefined?{}:{now:()=>now})})
  const snapshot=await store.load()
  const coordinator=new SessionCoordinator(store)
  const placement=new PlacementManager({store,coordinator,scopeName:()=>''})
  const adapter=createAdapter(server,{sessionCoordinator:coordinator,placementManager:placement,bindingsReady:async()=>{}},mode)
  adapter.importBindings(snapshot.bindings)
  return {adapter,loaded:Object.keys(snapshot.bindings)}
}
const disk=path=>existsSync(path)?JSON.parse(readFileSync(path,'utf8')).bindings[sessionId]:undefined
const results={}
for (const mode of ['chat','agent']) for(const delta of ['An','','Answer.']) {
  const path=dir+'/'+mode+'-'+delta.length+'.json'
  const server=new Fake()
  server.reply=(ids)=>{
    if(delta) server.emit('item/agentMessage/delta',{...ids,itemId:'m',delta})
    server.emit('item/completed',{...ids,completedAtMs:Date.now(),item:{type:'agentMessage',id:'m',text:'Answer.',phase:'final_answer',moderation:null,memoryCitation:null,delivery:null,questions:null}})
    server.emit('turn/completed',{threadId:ids.threadId,turn:{id:ids.turnId,status:'completed',items:[],itemsView:'notLoaded',error:null,clientTurnId:null,rootTurnId:null,startedAt:null,completedAt:null,durationMs:null}})
  }
  const {adapter}=await open(path,server,undefined,mode)
  const output=await collect(adapter,{sessionId,messages:[question]})
  const persisted=disk(path)
  const row={delta,...output,hasBinding:!!persisted,savedPrefix:persisted?.lastAnswerDigest===assistantDigest('An'),savedFinal:persisted?.lastAnswerDigest===assistantDigest('Answer.')}
  results[mode+'-delta-'+delta.length]=row
  // Signed 17B: Work buffers uncertain delta and publishes authoritative completed Answer. exactly once;
  // Agent has always selected the final completed answer. Persisted digest matches delivered answer.
  assert.ok(row.finish==='stop' && row.answer==='Answer.' && row.savedFinal && row.hasBinding, mode+' delta '+JSON.stringify(delta)+' '+JSON.stringify(row))
  if (mode==='chat' && delta==='An') assert.equal(row.savedPrefix, false)
}
const path=dir+'/seed.json'
const seed=await open(path,new Fake())
const first=await collect(seed.adapter,{sessionId,messages:[question]})
assert.equal(first.answer,'ok')
const saved=disk(path)
const bytes=readFileSync(path)
assert.equal(saved.lastAnswerDigest,assistantDigest(first.answer))
for (const [key,age,match] of [
  ['day7',LEGACY_BINDING_MAX_AGE_MS,true],
  ['day7plus1',LEGACY_BINDING_MAX_AGE_MS+1,true],
  ['day7changed',LEGACY_BINDING_MAX_AGE_MS,false],
  ['day8',LEGACY_BINDING_MAX_AGE_MS + 24*60*60*1000,true],
]) {
  const dest=dir+'/'+key+'.json'
  writeFileSync(dest,bytes)
  const server=new Fake()
  server.n=10
  server.turn=10
  const fallback=server.request.bind(server)
  server.request=async(method,params)=>{
    if(method==='thread/turns/list'){
      server.calls.push([method,params])
      return {data:[{id:match?saved.lastTurnId:'externally-advanced',status:'completed'}],nextCursor:null}
    }
    return fallback(method,params)
  }
  const {adapter,loaded}=await open(dest,server,saved.lastUsed+age)
  const output=await collect(adapter,{sessionId,messages:[question,msg(first.answer,'assistant'),msg('second question')]})
  const dispatched=server.calls.find(([m])=>m==='turn/start')?.[1].threadId
  const row={...output,ageMs:age,loaded,matchingLatest:match,rpcs:server.calls.map(([m])=>m),originalThread:saved.threadId,dispatched,savedThread:disk(dest)?.threadId}
  results[key]=row
  assert.equal(row.finish,'stop')
  assert.equal(dispatched,row.savedThread)
  assert.equal(dispatched===saved.threadId,key==='day7'||key==='day7plus1'||key==='day8')
  assert.equal(row.rpcs.includes('thread/resume'),true)
  assert.equal(row.rpcs.includes('thread/turns/list'),true)
}
// Signed 17B persistence lifecycle extensions.
{
  // finish(stop) delivered, consumer returns immediately: durable binding must not advance.
  const returnPath = dir + '/finish-return.json'
  const seedAdapter = (await open(returnPath, new Fake())).adapter
  const first = await collect(seedAdapter, { sessionId, messages: [question] })
  assert.equal(first.finish, 'stop')
  const before = disk(returnPath)
  const second = new Fake()
  const loaded = await open(returnPath, second)
  const iterator = loaded.adapter.stream({ model: 'offline', messages: [question, msg('ok', 'assistant'), msg('second')], sessionId })
  let sawFinish = false
  while (true) {
    const step = await iterator.next()
    if (step.done) break
    if (step.value?.type === 'finish') { sawFinish = step.value.reason?.kind === 'stop'; await iterator.return(); break }
  }
  assert.equal(sawFinish, true)
  const after = disk(returnPath)
  assert.deepEqual({ lastTurnId: after.lastTurnId, lastAnswerDigest: after.lastAnswerDigest, frontier: after.frontierMessageCount, frontierDigest: after.frontierDigest },
    { lastTurnId: before.lastTurnId, lastAnswerDigest: before.lastAnswerDigest, frontier: before.frontierMessageCount, frontierDigest: before.frontierDigest })
  results['finish-return'] = { sawFinish, unchanged: true }
}
for (const mode of ['chat', 'agent']) {
  // Cold reopen from the actual An -> Answer. completed prefix repair persisted above.
  const prefixPath = dir + '/' + mode + '-2.json'
  const saved = disk(prefixPath)
  assert.equal(saved.lastAnswerDigest, assistantDigest('Answer.'))
  const server = new Fake(); server.n = 20; server.turn = 20
  const fallback = server.request.bind(server)
  server.request = async (method, params) => {
    if (method === 'thread/turns/list') { server.calls.push([method, params]); return { data: [{ id: saved.lastTurnId, status: 'completed' }], nextCursor: null } }
    return fallback(method, params)
  }
  const { adapter } = await open(prefixPath, server, saved.lastUsed, mode)
  const output = await collect(adapter, { sessionId, messages: [question, msg('Answer.', 'assistant'), msg('cold follow-up')] })
  const dispatched = server.calls.find(([m]) => m === 'turn/start')?.[1].threadId
  assert.equal(output.finish, 'stop'); assert.equal(output.answer, 'ok')
  assert.equal(dispatched, saved.threadId); assert.equal(disk(prefixPath).threadId, saved.threadId)
  results[mode + '-prefix-cold'] = { dispatched, savedThread: saved.threadId }
}
{
  // Non-prefix complete replacement: streamed draft differs from authoritative completed Answer.
  const replacementPath = dir + '/replacement.json'
  const server = new Fake()
  server.reply = ids => {
    server.emit('item/agentMessage/delta', { ...ids, itemId: 'm', delta: 'draft' })
    server.emit('item/completed', { ...ids, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'm', text: 'Answer.', phase: 'final_answer' } })
    server.emit('turn/completed', { threadId: ids.threadId, turn: { id: ids.turnId, status: 'completed', items: [] } })
  }
  const { adapter } = await open(replacementPath, server)
  const output = await collect(adapter, { sessionId, messages: [question] })
  const saved = disk(replacementPath)
  assert.equal(output.finish, 'stop'); assert.equal(output.answer, 'Answer.')
  assert.equal(saved.lastAnswerDigest, assistantDigest('Answer.'))
  assert.notEqual(saved.lastAnswerDigest, assistantDigest('draft'))
  results['work-replacement'] = { answer: output.answer, savedFinal: true }
}
console.log(JSON.stringify(results,null,2))
