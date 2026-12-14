// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
// Zero-inference: read serviceTier at result level, and probe accepted vocabulary.
import { spawn } from 'node:child_process'
const child = spawn('codex',['app-server','--listen','stdio://','-c','notify=[]'],{stdio:['pipe','pipe','pipe']})
let buf=''; const pending=new Map()
const send=o=>child.stdin.write(JSON.stringify(o)+'\n')
child.stdout.on('data',d=>{buf+=d.toString();let i
  while((i=buf.indexOf('\n'))>=0){const l=buf.slice(0,i);buf=buf.slice(i+1);if(!l.trim())continue
    let m;try{m=JSON.parse(l)}catch{continue}
    if(m.method&&m.id!==undefined){send({id:m.id,result:{}});continue}
    if(m.id!==undefined){const r=pending.get(m.id);pending.delete(m.id);if(r)r(m)}}})
const call=(method,params)=>new Promise(res=>{const id=Math.floor(Math.random()*1e9);pending.set(id,res);send({id,method,params})})
const main=async()=>{
  await call('initialize',{clientInfo:{name:'codex_exec',title:'codex',version:'0.177.3'},capabilities:{experimentalApi:true}})
  // 1) model/list: 权威的 serviceTiers + defaultServiceTier
  const ml = await call('model/list',{})
  const ms = ml.result?.models ?? ml.result?.data ?? []
  console.log('model/list count =', ms.length)
  for (const m of ms.slice(0,4)) {
    console.log(`  ${m.model ?? m.id}: defaultServiceTier=${JSON.stringify(m.defaultServiceTier)} tiers=${JSON.stringify((m.serviceTiers||[]).map(t=>t.id))}`)
  }
  // 2) thread/start echo at result level, several values
  for (const tier of ['priority','default','fast',null]) {
    const r = await call('thread/start',{model:'gpt-6.3-astra',cwd:'/tmp/dsh-hold-probe',
      sandbox:'read-only',approvalPolicy:'never',ephemeral:true,
      ...(tier===null?{}:{serviceTier:tier})})
    if (r.error) { console.log(`start serviceTier=${JSON.stringify(tier)} -> ERROR ${JSON.stringify(r.error).slice(0,120)}`); continue }
    console.log(`start serviceTier=${JSON.stringify(tier)} -> result.serviceTier=${JSON.stringify(r.result?.serviceTier)}`)
  }
  child.kill('SIGKILL');process.exit(0)
}
main().catch(e=>{console.error(e);child.kill('SIGKILL');process.exit(1)})
