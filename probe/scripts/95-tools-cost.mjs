// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Verify: cost of dynamicTools. Two ephemeral threads in one process:
// A = 0 tools, B = 30 DSH-scale tools. One trivial turn each.
import { spawn } from 'node:child_process'
const t0=Date.now(); const s=()=>`+${((Date.now()-t0)/1000).toFixed(1)}s`
const child=spawn('codex',['app-server','--listen','stdio://',
  '--disable','plugins','--disable','hooks','--disable','apps','--disable','memories',
  '--disable','browser_use','--disable','computer_use',
  '-c','notify=[]','-c','include_permissions_instructions=false',
  '-c','include_apps_instructions=false','-c','include_collaboration_mode_instructions=false',
  '-c','include_environment_context=false'],{stdio:['pipe','pipe','pipe']})
let buf=''; const pending=new Map()
const send=o=>child.stdin.write(JSON.stringify(o)+'\n')
let usageHandler=null
let turnDone=null
child.stdout.on('data',d=>{buf+=d.toString();let i
  while((i=buf.indexOf('\n'))>=0){const l=buf.slice(0,i);buf=buf.slice(i+1);if(!l.trim())continue
    let m;try{m=JSON.parse(l)}catch{continue}
    if(m.method&&m.id!==undefined){send({id:m.id,result:{}});continue}
    if(m.id!==undefined){const r=pending.get(m.id);pending.delete(m.id);if(r)r(m);continue}
    if(m.method==='thread/tokenUsage/updated'&&usageHandler) usageHandler(m.params.tokenUsage)
    if(m.method==='turn/completed'&&turnDone){const f=turnDone;turnDone=null;f(m.params.turn)}
  }})
const call=(method,params)=>new Promise(res=>{const id=Math.floor(Math.random()*1e9);pending.set(id,res);send({id,method,params})})

// realistic DSH-scale tool schemas
const mkTools=n=>Array.from({length:n},(_,i)=>({type:'function',
  name:`dsh_tool_${i}`,
  description:`Executes operation ${i} on the workspace. Use this when the user asks for operation ${i}. It accepts a small set of parameters and returns structured output.`,
  inputSchema:{type:'object',properties:{path:{type:'string',description:'Absolute path'},content:{type:'string',description:'Payload text'},recursive:{type:'boolean'},limit:{type:'number'}},required:['path']}}))

async function run(label,tools){
  const th=await call('thread/start',{model:'gpt-6.3-astra',cwd:'/tmp/dsh-hold-probe',
    sandbox:'read-only',approvalPolicy:'never',ephemeral:true,
    baseInstructions:'Answer with the single word OK. Never call tools.',
    ...(tools.length?{dynamicTools:tools}:{})})
  const tid=th.result?.thread?.id
  let last=null
  usageHandler=u=>{last=u.last}
  const done=new Promise(r=>{turnDone=r})
  await call('turn/start',{threadId:tid,effort:'low',input:[{type:'text',text:'ok',text_elements:[]}]})
  const turn=await Promise.race([done,new Promise(r=>setTimeout(()=>r({status:'timeout'}),120000))])
  await new Promise(r=>setTimeout(r,300))
  console.log(`${label}: tools=${tools.length} status=${turn?.status} input=${last?.inputTokens} cached=${last?.cachedInputTokens} out=${last?.outputTokens}`)
  // summarize schema size
  if(tools.length) console.log(`   schema JSON chars = ${JSON.stringify(tools).length}`)
}
const main=async()=>{
  await call('initialize',{clientInfo:{name:'codex_exec',title:'codex',version:'0.177.3'},capabilities:{experimentalApi:true}})
  await run('A 无工具',[])
  await run('B 30 工具',mkTools(30))
  child.kill('SIGKILL');process.exit(0)
}
main().catch(e=>{console.error('FAIL',e);child.kill('SIGKILL');process.exit(1)})
