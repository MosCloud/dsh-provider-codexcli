import {join} from 'node:path'
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
export const root = process.env.REVIEW_ROOT || join(import.meta.dirname,'../../..')
export const dir=mkdtempSync(join(tmpdir(),'dsh-step17-'))
process.on('exit',()=>{try{rmSync(dir,{recursive:true,force:true})}catch{}})
for (const k of ['HOME','DSH_HOME','CODEX_HOME','TMPDIR']) process.env[k] = dir
process.env.DSH_CODEXCLI_BINDINGS=join(dir,'bindings.json')
export const {BindingStore} = await import(root+'/lib/binding-store.js')
export const {SessionCoordinator} = await import(root+'/lib/session-coordinator.js')
export const {PlacementManager} = await import(root+'/lib/placement-manager.js')
export const {CodexChatAdapter} = await import(root+'/lib/adapter.js')
export const {ModelCatalog} = await import(root+'/lib/catalog.js')
export const {CodexAppServer} = await import(root+'/lib/appserver.js')
export const logger = {warn: (...args)=>undefined,debug:()=>{}}
export function createAdapter(server,options={},mode='chat',ms=2000,catalog={}) {
  return new CodexChatAdapter(
  {provider: mode==='chat'?'codex-cli-work':'codex-cli-agent',displayName:'offline',mode,serviceTier:'default'},
  ()=>server, catalog,
  {cwd:()=>dir,sessionSurface:()=>({mode:'read-only',cwd:dir}),sessionRole:()=>mode==='chat'?'ordinary':'subagent',
   idleRecycleMs:()=>3600000,maxThreads:()=>32,enabledModels:()=>[],ensureServer:async()=>server,threadSection:()=>'',...options},
  ms,logger)
}
export const msg=(text,role='user')=>({role,content:[{type:'text',text}]})
export async function collect(adapter, opts) {
 const chunks=[]
 try {
 for await(const x of adapter.stream({model:'offline',messages:[msg('test')],...opts})) chunks.push(x)
 return {finish:chunks.find(x=>x.type==='finish')?.reason.kind,answer:chunks.filter(x=>x.type==='text-delta').map(x=>x.text).join(''),usage:chunks.find(x=>x.type==='usage')?.usage}
 } catch(e){return {error:e.message,code:e.code}}
}
export class Fake {
 handlers=new Set(); running=true; calls=[]; n=0; turn=0
 onNotification(fn){this.handlers.add(fn);return ()=>this.handlers.delete(fn)}
 emit(method,params){for(const f of [...this.handlers]) f(method,params)}
 async request(method,p) {
 this.calls.push([method,p])
 if(method==='thread/start') return {thread:{id:'new-'+(++this.n)}}
 if(method==='thread/resume') return {thread:{id:p.threadId}}
 if(method==='thread/turns/list') return {data:[{id:'last-id',status:'completed'}]}
 if(method==='turn/start') {
 const turnId='t-'+(++this.turn)
 const ids={threadId:p.threadId,turnId}
 this.reply(ids,p)
 return {turn:{id:turnId,status:'inProgress',items:[]}}
 }
 if(method==='turn/interrupt')return {}
 throw new Error('unexpected method '+method)
 }
 reply(ids,p){
 this.emit('item/agentMessage/delta',{...ids,itemId:'m',delta:'ok'})
 this.emit('item/completed',{...ids,item:{type:'agentMessage',id:'m',text:'ok',phase:'final_answer'},completedAtMs:Date.now()})
 this.emit('turn/completed',{threadId:ids.threadId,turn:{id:ids.turnId,status:'completed',items:[]}})
 }
}
