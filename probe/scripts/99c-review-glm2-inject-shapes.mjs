// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
import { spawn } from 'node:child_process'
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]'], { stdio: ['pipe', 'pipe', 'pipe'] })
let buf=''; const pending=new Map(); let idc=1
const send=o=>child.stdin.write(JSON.stringify(o)+'\n')
child.stdout.on('data',d=>{buf+=d.toString();let i;while((i=buf.indexOf('\n'))>=0){const l=buf.slice(0,i);buf=buf.slice(i+1);if(!l.trim())continue;let m;try{m=JSON.parse(l)}catch{continue}
 if(m.id!==undefined&&m.method===undefined){const r=pending.get(m.id);pending.delete(m.id);if(r)r(m)}}})
const call=(method,params)=>new Promise((res,rej)=>{const id=idc++;pending.set(id,res);send({id,method,params});setTimeout(()=>{if(pending.has(id)){pending.delete(id);rej(new Error('timeout '+method))}},60000)})
const t={type:'function',name:'dsh_a',description:'d',inputSchema:{type:'object',properties:{}}}
await call('initialize',{clientInfo:{name:'codex_exec',title:'codex',version:'0.177.3'},capabilities:{experimentalApi:true}})
const base={model:'gpt-6.3-astra',cwd:'/tmp/dsh-hold-probe',sandbox:'read-only',approvalPolicy:'never',ephemeral:true,baseInstructions:'x'}
// inject_items with other item shapes (acceptance only)
const th=await call('thread/start',{...base,ephemeral:false})
const tid=th.result.thread.id
for (const [label,items] of [
  ['message user',[{type:'message',role:'user',content:[{type:'input_text',text:'hello'}]}]],
  ['message assistant',[{type:'message',role:'assistant',content:[{type:'output_text',text:'hi there'}]}]],
  ['additional_tools',[{type:'additional_tools',role:'developer',tools:[{type:'namespace',name:'functions',description:'',tools:[{type:'function',name:'dsh_z',description:'d',parameters:{type:'object',properties:{}},strict:false}]}]}]],
  ['garbage',[{type:'nope'}]],
]) { const r=await call('thread/inject_items',{threadId:tid,items}); console.log(('inject '+label).padEnd(40), r.error?('ERROR '+JSON.stringify(r.error).slice(0,140)):'OK') }
child.kill('SIGKILL');process.exit(0)
