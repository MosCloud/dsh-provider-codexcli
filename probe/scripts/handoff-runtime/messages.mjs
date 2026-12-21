import {root,dir,createAdapter,msg,collect,Fake} from './base.mjs'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
const Ajv=createRequire(root+'/package.json')('ajv')
const ajv=new Ajv({strict:false,allErrors:false,validateFormats:false})
const validate=ajv.compile(JSON.parse(readFileSync(root+'/probe/codex-schema/ServerNotification.json','utf8')))
const out={}
for(const mode of ['chat','agent']) for(const scenario of ['multi','canonicalOnly','prefix','usage']) {
 const s=new Fake()
 let valid=0
 s.reply=(ids)=>{
   const emit=(method,params)=>{
      assert.ok(validate({method,params}),method+' '+JSON.stringify(validate.errors?.slice(-3)))
      valid++
      s.emit(method,params)
   }
   const message=(id,text,phase,delta)=>{
     if(delta) emit('item/agentMessage/delta',{...ids,itemId:id,delta})
     emit('item/completed',{...ids,completedAtMs:Date.now(),item:{type:'agentMessage',moderation:null,id,text,phase,memoryCitation:null,delivery:null,questions:null}})
   }
   if(scenario==='multi')message('comment','Working on it.','commentary','Working on it.')
   message('answer','Answer.','final_answer',scenario==='canonicalOnly'?'':scenario==='prefix'?'An':'Answer.')
   if(scenario==='usage'){
     const sample=(n)=>({inputTokens:50*n,cachedInputTokens:20*n,cacheWriteInputTokens:10*n,reasoningOutputTokens:3*n,outputTokens:10*n,totalTokens:60*n})
     emit('thread/tokenUsage/updated',{...ids,tokenUsage:{total:sample(1),last:sample(1),modelContextWindow:20000}})
     emit('thread/tokenUsage/updated',{...ids,tokenUsage:{total:sample(3),last:sample(2),modelContextWindow:20000}})
   }
   emit('turn/completed',{threadId:ids.threadId,turn:{id:ids.turnId,status:'completed',items:[],itemsView:'notLoaded',error:null,clientTurnId:null,rootTurnId:null,startedAt:null,completedAt:null,durationMs:null}})
 }
 const adapter=createAdapter(s,{},mode)
 const res=await collect(adapter,{sessionId:mode+'-'+scenario})
 out[mode+'-'+scenario]={valid,...res,bound:!!adapter.exportBindings()[mode+'-'+scenario]}
}
console.log(JSON.stringify(out,null,2))
// Signed 17B: Work publishes authoritative completed Answer. (delta prefix An is not the answer).
assert.equal(out['chat-prefix'].answer,'Answer.')
assert.equal(out['agent-prefix'].answer,'Answer.')
assert.equal(out['chat-multi'].answer,'Answer.')
assert.equal(out['agent-multi'].answer,'Answer.')
for (const key of ['chat-usage','agent-usage']) { const u=out[key].usage; assert.equal(u.inputTokens,60); assert.equal(u.outputTokens,20); assert.equal(u.totalTokens,120); assert.equal(u.cacheReadTokens,40) }
for (const [k,v] of Object.entries(out)) assert.ok(v.valid > 0 && v.finish === 'stop' && v.bound === true, k+' '+JSON.stringify(v))
