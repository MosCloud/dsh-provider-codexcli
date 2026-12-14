// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
import { spawn } from 'node:child_process'
const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'notify=[]'], { stdio: ['pipe', 'pipe', 'pipe'] })
let buf=''; const pending=new Map(); let idc=7000
const send=o=>child.stdin.write(JSON.stringify(o)+'\n')
child.stdout.on('data',d=>{buf+=d.toString();let i;while((i=buf.indexOf('\n'))>=0){const l=buf.slice(0,i);buf=buf.slice(i+1);if(!l.trim())continue;let m;try{m=JSON.parse(l)}catch{continue}
 if(m.id!==undefined&&m.method===undefined){const r=pending.get(m.id);pending.delete(m.id);if(r)r(m)}}})
const call=(method,params)=>new Promise((res,rej)=>{const id=idc++;pending.set(id,res);send({id,method,params});setTimeout(()=>{if(pending.has(id)){pending.delete(id);rej(new Error('timeout '+method))}},60000)})
const fn=(name)=>({type:'function',name,description:'d',inputSchema:{type:'object',properties:{}}})
await call('initialize',{clientInfo:{name:'codex_exec',title:'codex',version:'0.177.3'},capabilities:{experimentalApi:true}})
for (const n of ['a'.repeat(64),'a'.repeat(65),'a'.repeat(70),'a.b','a:b','a b','a/b','a-b_c','mcp__x','mcp__a__b','MCP__a__b','functions.exec','collaboration.wait_agent','clock.sleep','web_search','exec','apply_patch','工具','a$b','a#b','a,b','a[b]','a-b.c','_x','__','...','x'.repeat(200)]) {
  const r=await call('thread/start',{model:'gpt-6.3-astra',cwd:'/tmp/dsh-hold-probe',sandbox:'read-only',approvalPolicy:'never',ephemeral:true,dynamicTools:[fn(n)]})
  console.log(JSON.stringify(n.length>20?n.slice(0,12)+'…('+n.length+')':n).padEnd(26), r.error?('ERROR '+r.error.message.slice(0,90)):'OK')
}
// no experimentalApi on a second connection is covered by the existing report.
child.kill('SIGKILL');process.exit(0)
