// Probe: one ephemeral codex turn, DSH-side dynamic tool, streaming + usage.
import { spawn } from 'node:child_process'
const child = spawn('codex',['app-server'],{stdio:['pipe','pipe','pipe'],cwd:process.cwd()})
let buf='',err=''
child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); child.stderr.on('data',c=>err+=c)
const send=o=>child.stdin.write(JSON.stringify(o)+'\n')
const t0=Date.now(); const s=()=>`+${((Date.now()-t0)/1000).toFixed(1)}s`
let threadId
child.stdout.on('data',c=>{
  buf+=c; let i
  while((i=buf.indexOf('\n'))>=0){
    const line=buf.slice(0,i); buf=buf.slice(i+1); if(!line.trim())continue
    let m; try{m=JSON.parse(line)}catch{continue}
    if(m.method && m.id!==undefined){
      console.log('\n'+s(),'SERVER-REQUEST',m.method,JSON.stringify(m.params).slice(0,350))
      send({id:m.id,result:{success:true,contentItems:[{type:'inputText',text:'echoed-by-dsh'}]}})
      continue
    }
    if(m.method){
      const p=m.params??{}
      if(m.method==='item/agentMessage/delta') process.stdout.write(p.delta)
      else if(m.method==='item/reasoning/textDelta'||m.method==='item/reasoning/summaryTextDelta') process.stdout.write(`[think]${p.delta}`)
      else if(m.method==='item/started'||m.method==='item/completed') console.log('\n'+s(),m.method,p.item?.type,JSON.stringify(p.item).slice(0,260))
      else if(m.method==='thread/tokenUsage/updated') console.log('\n'+s(),'USAGE',JSON.stringify(p).slice(0,600))
      else if(m.method==='turn/completed'){ console.log('\n'+s(),'TURN',p.turn?.status,'err=',JSON.stringify(p.turn?.error)); child.kill('SIGTERM'); process.exit(0) }
      else if(m.method==='error'||m.method==='turn/moderationMetadata') console.log(s(),m.method,JSON.stringify(p).slice(0,200))
      continue
    }
    if(m.id===1) send({id:2,method:'thread/start',params:{ephemeral:true,cwd:process.cwd(),approvalPolicy:'never',sandbox:'read-only',
      baseInstructions:'You are a probe. Follow instructions literally; answer as briefly as possible.',
      developerInstructions:'Do not run shell commands. Use the provided tool when asked.',
      dynamicTools:[{type:'function',name:'dsh_probe_echo',description:'Echo the provided text.',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]}})
    else if(m.id===2){
      if(m.error){ console.log('thread/start ERROR', JSON.stringify(m.error)); process.exit(1) }
      threadId=m.result.thread.id
      console.log(s(),'thread',threadId,'model',m.result.thread.model)
      send({id:3,method:'turn/start',params:{threadId,model:'gpt-6.2-sol',input:[{type:'text',text:"Call dsh_probe_echo with text 'hi', then reply with the single word DONE."}]}})
    } else if(m.id===3) console.log(s(),'turn/start',JSON.stringify(m.result??m.error).slice(0,160))
  }
})
setTimeout(()=>{console.log('\nTIMEOUT',err.slice(-300));child.kill('SIGKILL');process.exit(2)},150000)
send({id:1,method:'initialize',params:{clientInfo:{name:'dsh-probe',title:'probe',version:'0.0.0'},capabilities:{experimentalApi:true}}})
