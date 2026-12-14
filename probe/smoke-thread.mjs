import { spawn } from 'node:child_process'
const child = spawn('codex', ['app-server'], { stdio: ['pipe','pipe','pipe'], cwd: process.cwd() })
let buf='', err=''
child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); child.stderr.on('data',c=>err+=c)
const send=o=>child.stdin.write(JSON.stringify(o)+'\n')
child.stdout.on('data',(c)=>{
  buf+=c; let i
  while((i=buf.indexOf('\n'))>=0){
    const line=buf.slice(0,i); buf=buf.slice(i+1); if(!line.trim()) continue
    let m; try{m=JSON.parse(line)}catch{console.log('RAW',line.slice(0,300));continue}
    console.log('<<', JSON.stringify(m).slice(0,700))
    if(m.id===1) send({id:2,method:'thread/start',params:{ephemeral:true,cwd:process.cwd(),approvalPolicy:'never',sandbox:'read-only'}})
    if(m.id===2){ console.log('STDERR:', err.slice(-400)); child.kill('SIGTERM'); process.exit(0) }
  }
})
setTimeout(()=>{console.log('TIMEOUT stderr:',err.slice(-400));child.kill('SIGKILL');process.exit(2)},30000)
send({id:1,method:'initialize',params:{clientInfo:{name:'dsh-probe',title:'probe',version:'0.0.0'}}})
