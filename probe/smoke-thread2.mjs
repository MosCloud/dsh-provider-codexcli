import { spawn } from 'node:child_process'
const child = spawn('codex',['app-server'],{stdio:['pipe','pipe','pipe'],cwd:process.cwd()})
let buf=''
child.stdout.setEncoding('utf8')
const send=o=>child.stdin.write(JSON.stringify(o)+'\n')
child.stdout.on('data',c=>{
  buf+=c; let i
  while((i=buf.indexOf('\n'))>=0){
    const line=buf.slice(0,i); buf=buf.slice(i+1); if(!line.trim())continue
    const m=JSON.parse(line)
    if(m.id===1) send({id:2,method:'thread/start',params:{ephemeral:true,cwd:process.cwd(),approvalPolicy:'never',sandbox:'read-only',
      baseInstructions:'probe',
      developerInstructions:'Use the provided tool.',
      dynamicTools:[{type:'function',name:'dsh_probe_echo',description:'Echo text.',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]}})
    if(m.id===2){ console.log('REPLY:', JSON.stringify(m).slice(0,900)); child.kill('SIGTERM'); process.exit(0) }
  }
})
setTimeout(()=>{child.kill('SIGKILL');process.exit(2)},30000)
send({id:1,method:'initialize',params:{clientInfo:{name:'dsh-probe',title:'probe',version:'0.0.0'}}})
