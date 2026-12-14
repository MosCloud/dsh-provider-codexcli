// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Zero-inference: do codex built-in tool names get silently accepted as dynamicTools?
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
const mk=n=>({type:'function',name:n,description:'d',inputSchema:{type:'object',properties:{a:{type:'string'}}}})
const main=async()=>{
  await call('initialize',{clientInfo:{name:'codex_exec',title:'codex',version:'0.177.3'},capabilities:{experimentalApi:true}})
  for(const n of ['exec','apply_patch','exec_command','wait_agent','web_search','view_image','write_stdin','clock__curr_time']){
    const r=await call('thread/start',{model:'gpt-6.3-astra',cwd:'/tmp/dsh-hold-probe',sandbox:'read-only',
      approvalPolicy:'never',ephemeral:true,baseInstructions:'x',dynamicTools:[mk(n)]})
    console.log(`  ${n.padEnd(18)} -> ${r.error?`REJECT ${String(r.error.message).slice(0,60)}`:'ACCEPT (与内置名并存)'}`)
  }
  child.kill('SIGKILL');process.exit(0)
}
main().catch(e=>{console.error(e);child.kill('SIGKILL');process.exit(1)})
