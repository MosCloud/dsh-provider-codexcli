// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Zero-inference: (1) is thread/sample a real method? (2) does thread/inject_items
// accept a function_call + function_call_output pair referencing a foreign call_id?
import { spawn } from 'node:child_process'
const child=spawn('codex',['app-server','--listen','stdio://','-c','notify=[]'],{stdio:['pipe','pipe','pipe']})
let buf=''; const pending=new Map()
const send=o=>child.stdin.write(JSON.stringify(o)+'\n')
child.stdout.on('data',d=>{buf+=d.toString();let i
  while((i=buf.indexOf('\n'))>=0){const l=buf.slice(0,i);buf=buf.slice(i+1);if(!l.trim())continue
    let m;try{m=JSON.parse(l)}catch{continue}
    if(m.method&&m.id!==undefined){send({id:m.id,result:{}});continue}
    if(m.id!==undefined){const r=pending.get(m.id);pending.delete(m.id);if(r)r(m)}}})
const call=(method,params)=>new Promise(res=>{const id=Math.floor(Math.random()*1e9);pending.set(id,res);send({id,method,params})})
const brief=r=>r.error?`ERROR code=${r.error.code} msg=${String(r.error.message).slice(0,110)}`:`OK ${JSON.stringify(r.result).slice(0,160)}`
const main=async()=>{
  await call('initialize',{clientInfo:{name:'codex_exec',title:'codex',version:'0.177.3'},capabilities:{experimentalApi:true}})
  const th=await call('thread/start',{model:'gpt-6.3-astra',cwd:'/tmp/dsh-hold-probe',sandbox:'read-only',
    approvalPolicy:'never',ephemeral:false,baseInstructions:'x'})
  const tid=th.result.thread.id
  console.log('thread', tid, 'ephemeral=', th.result.thread.ephemeral)

  console.log('\n[1] thread/sample 是否存在')
  console.log('  ', brief(await call('thread/sample',{threadId:tid,expectedTurnId:'bogus-turn-id',prompt:'hi',stream:true})))

  console.log('\n[2] thread/inject_items 接受外来 call_id 的 function_call 对')
  const fc={type:'function_call',name:'dsh_echo',arguments:'{"text":"hi"}',call_id:'call_injected_001'}
  const fo={type:'function_call_output',call_id:'call_injected_001',output:'DSH-EXECUTED-OK'}
  console.log('  ', brief(await call('thread/inject_items',{threadId:tid,items:[fc,fo]})))

  console.log('\n[3] thread/revert 参数形状')
  console.log('  ', brief(await call('thread/revert',{threadId:tid,beforeTurnId:'bogus'})))

  console.log('\n[4] 未知方法对照（确认错误码差异）')
  console.log('  ', brief(await call('thread/doesNotExist',{})))
  child.kill('SIGKILL');process.exit(0)
}
main().catch(e=>{console.error(e);child.kill('SIGKILL');process.exit(1)})
