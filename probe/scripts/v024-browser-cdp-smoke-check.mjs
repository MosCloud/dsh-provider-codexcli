import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
if (process.env.V024_BROWSER_CUTOVER !== '1') { console.log('NOT RUN: set V024_BROWSER_CUTOVER=1 for isolated real Chrome/CDP smoke'); process.exit(0) }
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = process.env.V024_ROOT_OVERRIDE || join(fileURLToPath(new URL('../..', import.meta.url)))
const T = mkdtempSync(join(tmpdir(), '8rc-cdp-'))
const ownedChildren = new Set()
const cleanupAll = () => { for (const child of ownedChildren) { try { child.kill('SIGKILL') } catch {} } try { rmSync(T,{recursive:true,force:true}) } catch {} }
process.on('exit', cleanupAll)
process.on('SIGINT', () => { cleanupAll(); process.exit(130) })
process.on('SIGTERM', () => { cleanupAll(); process.exit(143) })
mkdirSync(join(T,'home/profiles/web/node_modules'),{recursive:true}); mkdirSync(join(T,'home/Library/Application Support/Google/Chrome'),{recursive:true}); mkdirSync(join(T,'home/Library/Caches'),{recursive:true}); mkdirSync(join(T,'codex-home')); mkdirSync(join(T,'tmp')); mkdirSync(join(T,'bin')); mkdirSync(join(T,'chrome'))
symlinkSync(root, join(T,'home/profiles/web/node_modules/dsh-provider-codexcli'))
symlinkSync('/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai', join(T,'home/profiles/web/node_modules/@deepseek-ai'))
writeFileSync(join(T,'home/profiles/web/package.json'), JSON.stringify({name:'dsh-profile-web',private:true,dependencies:{},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','dsh-provider-codexcli']}}}))
writeFileSync(join(T,'bin/codex'), `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const readline = require('node:readline')
const log = p => appendFileSync(${JSON.stringify(join(T,'fake.log'))}, JSON.stringify({p}) + '\\n')
log('invoke')
if (process.argv.includes('--version')) { console.log('codex-cli 0.179.0'); process.exit(0) }
log('app-server')
const row = id => ({ id, model: id, displayName: id.toUpperCase(), hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'low' }], defaultReasoningEffort: 'low' })
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.id === undefined || typeof m.method !== 'string') return
  if (m.method === 'initialize') { send({ id: m.id, result: { userAgent: 'codex-cli/0.179.0' } }); return }
  if (m.method === 'model/list') { log('model-list'); send({ id: m.id, result: { data: [row('a'), row('b')], nextCursor: null } }); return }
  send({ id: m.id, error: { code: -32601, message: 'unsupported ' + m.method } })
})
`)
chmodSync(join(T,'bin/codex'),0o755)
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k])=>['PATH','LANG','LC_ALL','SHELL','USER'].includes(k))); Object.assign(baseEnv, { HOME: join(T,'home'), DSH_HOME: join(T,'home'), CODEX_HOME: join(T,'codex-home'), TMPDIR: join(T,'tmp'), PATH: join(T,'bin')+':'+process.env.PATH, DSH_TELEMETRY_MODE:'DISABLED', DSH_CODEXCLI_BINDINGS: join(T,'bind.json'), V020_CODEX_TRACE: join(T,'fake.log') })
const dsh = spawn('/usr/local/bin/dsh', ['--profile','web','--no-open','--host','127.0.0.1','--port','0'], { env: baseEnv, stdio:['ignore','pipe','pipe'] })
ownedChildren.add(dsh)
let out=''
let dshErr=''
const url = await new Promise((resolve,reject)=>{ const tm=setTimeout(()=>reject(new Error('dsh web startup timeout')),20000); dsh.stdout.on('data',d=>{ out+=d; const m=out.match(/^dsh web: (http\S+)/m); if(m){clearTimeout(tm); resolve(m[1])}}); dsh.stderr.on('data',d=>{out+=d; dshErr+=d}) })
const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex')
console.log('IDENTITY', JSON.stringify({ client: sha(join(root,'client.js')), server: sha(join(root,'lib/index.js')) }))
console.log('host url len', url.length)
const chromeEnv = Object.fromEntries(Object.entries(process.env).filter(([k])=>!/(DSH|CODEX|AUTH|TOKEN|KEY|SECRET|COOKIE|PROXY|NPM|NODE|SSH|AWS|GITHUB|OPENAI)/i.test(k))); Object.assign(chromeEnv, { HOME: join(T,'home'), TMPDIR: join(T,'tmp') })
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new','--use-mock-keychain','--password-store=basic','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--user-data-dir='+join(T,'chrome'),'--remote-debugging-port=0','about:blank'], { env: chromeEnv, stdio:['ignore','ignore','pipe'] })
ownedChildren.add(chrome)
let cerr=''; chrome.stderr.on('data',d=>{cerr+=d})
const portFile = join(T,'chrome/DevToolsActivePort')
for(let i=0;i<100&&!existsSync(portFile);i++) await new Promise(r=>setTimeout(r,50))
if(!existsSync(portFile)) throw new Error('no devtools port '+cerr.slice(-300))
const [port, path] = readFileSync(portFile,'utf8').trim().split('\n')
const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej})
let id=0; const pending=new Map(); const events=[]; ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id); m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result)} else events.push(m)}
const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const msg={id:++id,method,params}; if(sessionId)msg.sessionId=sessionId; const timer=setTimeout(()=>{if(pending.delete(msg.id))reject(new Error('cdp timeout '+method))},15000); pending.set(msg.id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}}); ws.send(JSON.stringify(msg))})
const {targetId}=await send('Target.createTarget',{url:'about:blank'})
const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true})
await send('Page.enable',{},sessionId); await send('Runtime.enable',{},sessionId); await send('Network.enable',{},sessionId)
await send('Page.navigate',{url},sessionId)
await new Promise(r=>setTimeout(r,5000))
const netProbe=await send('Runtime.evaluate',{expression:`fetch('https://example.com').then(()=> 'allowed').catch(()=> 'blocked')`,awaitPromise:true,returnByValue:true},sessionId)
if(netProbe.result?.value!=='blocked') throw new Error('external network unexpectedly allowed')
console.log('NETWORK_BLOCKED', String(netProbe.result?.value))
const ev=await send('Runtime.evaluate',{expression:'JSON.stringify({href:location.href.replace(/[?&].*/,""), title:document.title, ready:document.readyState, text:(document.body?.innerText||"").slice(0,600), html:(document.body?.innerHTML||"").slice(0,300)})',returnByValue:true},sessionId)
console.log(ev.result?.value?.slice(0,500))
await send('Runtime.evaluate',{expression:`(()=>{const el=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='继续'); if(el){el.click();return 'clicked'} return 'no continue'})()`,returnByValue:true},sessionId)
await new Promise(r=>setTimeout(r,1500))
const ev2=await send('Runtime.evaluate',{expression:`JSON.stringify({text:(document.body?.innerText||'').slice(0,500), buttons:[...document.querySelectorAll('button,[role=button]')].map(b=>({t:b.textContent.trim().slice(0,30),a:b.getAttribute('aria-label')})).filter(x=>x.t||x.a).slice(0,40)})`,returnByValue:true},sessionId)
console.log('AFTER',ev2.result?.value?.slice(0,6000))
const parsed = JSON.parse(ev.result?.value ?? '{}')
if (parsed.title !== 'DeepSeek Harness' || parsed.ready !== 'complete' || !parsed.text.includes('DeepSeek Harness')) throw new Error('real Web app did not load')
const after = JSON.parse(ev2.result?.value ?? '{}')
await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('button,[role=button]')].find(b=>b.getAttribute('aria-label')==='账号菜单'||b.textContent.trim()==='账号菜单'); if(e){e.click();return true} return false})()`,returnByValue:true},sessionId)
await new Promise(r=>setTimeout(r,800))
const ev3=await send('Runtime.evaluate',{expression:`JSON.stringify({text:(document.body?.innerText||'').slice(0,1200), buttons:[...document.querySelectorAll('button,[role=button],[role=menuitem]')].map(b=>({t:b.textContent.trim().slice(0,40),a:b.getAttribute('aria-label')})).filter(x=>x.t||x.a).slice(0,80)})`,returnByValue:true},sessionId)
console.log('MENU',ev3.result?.value?.slice(0,500))
await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('button,[role=button]')].find(b=>b.getAttribute('aria-label')==='打开侧边栏'&&b.getBoundingClientRect().width>0); if(!e)return 'none'; for(const t of ['pointerdown','mousedown','pointerup','mouseup','click']){e.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,button:0,buttons:t.includes('down')?1:0}))} return 'sent'})()`,returnByValue:true},sessionId)
await new Promise(r=>setTimeout(r,500))
const evMenuJS=await send('Runtime.evaluate',{expression:`JSON.stringify({text:(document.body?.innerText||'').slice(0,1500), labels:[...document.querySelectorAll('[aria-label]')].map(b=>b.getAttribute('aria-label')).filter(Boolean).slice(-50)})`,returnByValue:true},sessionId)
console.log('MENUJS',evMenuJS.result?.value?.slice(0,6000))
const rectEv=await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('button,[role=button]')].find(b=>b.getAttribute('aria-label')==='账号菜单' && b.getBoundingClientRect().width>0); if(!e)return null; const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,returnByValue:true},sessionId)
const rp=rectEv.result?.value
if(rp){for(const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,x:rp.x,y:rp.y,button:'left',clickCount:1},sessionId)}
await new Promise(r=>setTimeout(r,800))
const evMenu2=await send('Runtime.evaluate',{expression:`JSON.stringify({text:(document.body?.innerText||'').slice(0,1500), items:[...document.querySelectorAll('[role=menuitem],button,[role=button]')].map(b=>({t:b.textContent.trim().slice(0,40),a:b.getAttribute('aria-label')})).filter(x=>x.t||x.a).slice(-30)})`,returnByValue:true},sessionId)
console.log('MENU2',evMenu2.result?.value?.slice(0,4000))
const evSetClick=await send('Runtime.evaluate',{expression:`(()=>{const items=[...document.querySelectorAll('[role=menuitem],button,[role=button]')]; const e=items.find(b=>b.textContent.trim().startsWith('设置')); if(!e)return false; e.click(); return true})()`,returnByValue:true},sessionId)
await new Promise(r=>setTimeout(r,1200))
const ev4=await send('Runtime.evaluate',{expression:`JSON.stringify({clicked:${'true'}, text:(document.body?.innerText||'').slice(0,2500), labels:[...document.querySelectorAll('[aria-label]')].map(e=>e.getAttribute('aria-label')).filter(Boolean).slice(0,100)})`,returnByValue:true},sessionId)
console.log('SETTINGS?',ev4.result?.value?.slice(0,2600))
console.log('CLICKED',evSetClick.result?.value)
const evCodexClick=await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('button,[role=button],a,[role=tab]')].find(b=>b.textContent.trim()==='Codex CLI'); if(!e)return false; e.click(); return true})()`,returnByValue:true},sessionId)
await new Promise(r=>setTimeout(r,1200))
const ev5=await send('Runtime.evaluate',{expression:`JSON.stringify({clickedCodex:document.body?.innerText?.includes('Codex CLI'), text:(document.body?.innerText||'').slice(0,3000), switches:[...document.querySelectorAll('[role=switch]')].map(b=>({label:b.getAttribute('aria-label'),disabled:b.disabled,checked:b.getAttribute('aria-checked')})).slice(0,20)})`,returnByValue:true},sessionId)
console.log('CODEX?',ev5.result?.value?.slice(0,3200))
console.log('CODEXCLICK',evCodexClick.result?.value)
await send('Runtime.evaluate',{expression:`(()=>{const e=document.querySelector('[aria-label="启用模型 b"]'); if(!e)return 'no-b'; e.click(); return 'clicked-b'})()`,returnByValue:true},sessionId)
await new Promise(r=>setTimeout(r,1200))
const ev6=await send('Runtime.evaluate',{expression:`JSON.stringify({switches:[...document.querySelectorAll('[role=switch]')].map(b=>({label:b.getAttribute('aria-label'),disabled:b.disabled,checked:b.getAttribute('aria-checked')})), text:(document.body?.innerText||'').slice(-600)})`,returnByValue:true},sessionId)
console.log('SWITCH',ev6.result?.value?.slice(0,1500))
const parseModels = text => {
  const marker = text.indexOf('dsh-provider-codexcli'); if (marker < 0) return undefined
  const lines = text.slice(marker).split('\n')
  const i = lines.findIndex(l => /^\s*models:/.test(l)); if (i < 0) return undefined
  const first = lines[i].split('models:')[1].trim()
  if (first.startsWith('[')) return JSON.parse(first)
  const out = []
  for (let j = i + 1; j < lines.length; j++) {
    const t = lines[j].trim(); if (!t) continue
    if (t.startsWith('- ')) { out.push(t.slice(2).trim()); continue }
    break
  }
  return out
}
const sw6=JSON.parse(ev6.result?.value??'{}').switches??[]
const b6=sw6.find(x=>x.label==='启用模型 b'); const a6=sw6.find(x=>x.label==='启用模型 a')
if(!(a6?.checked==='true' && a6?.disabled===false && b6?.checked==='false' && b6?.disabled===false)) throw new Error('real toggle b did not produce a ON / b OFF')
const firstModels=parseModels(readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8'))
if(JSON.stringify(firstModels)!==JSON.stringify(['a'])) throw new Error('real toggle b did not persist models [a]: '+JSON.stringify(firstModels))

if (process.env.V024_RESTART_ONLY === '1') {
  const port = new URL(url).port
  const baselineCfgR=readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8')
  const tlBeforeRestart=await collectTimeline()
  if(tlBeforeRestart.unknownWrites.length!==0) throw new Error('restart baseline has unattributable/unreceipted settings writes: '+JSON.stringify(tlBeforeRestart.unknownWrites));
  if(tlBeforeRestart.mutates.length!==1 || tlBeforeRestart.mutates[0].responseRevision!==1) throw new Error('restart baseline timeline unexpected')
  dsh.kill('SIGTERM'); await new Promise(r=>setTimeout(r,700))
  let out2=''; let err2=''
  const dsh2=spawn('/usr/local/bin/dsh',['--profile','web','--no-open','--host','127.0.0.1','--port',port],{env:baseEnv,stdio:['ignore','pipe','pipe']}); ownedChildren.add(dsh2)
  const url2=await new Promise((resolve,reject)=>{let o=''; const tm=setTimeout(()=>reject(new Error('restart timeout')),15000); dsh2.stdout.on('data',d=>{o+=d; const m=o.match(/^dsh web: (http\S+)/m); if(m){clearTimeout(tm);resolve(m[1])}}); dsh2.stderr.on('data',d=>{err2+=d})})
  await new Promise(r=>setTimeout(r,800))
  await send('Page.navigate',{url:url2},sessionId); await new Promise(r=>setTimeout(r,5000))
  await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='继续'); if(e)e.click()})()`},sessionId)
  await new Promise(r=>setTimeout(r,1000))
  await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('[aria-label]')].find(b=>b.getAttribute('aria-label')==='打开侧边栏'&&b.getBoundingClientRect().width>0); if(e){for(const t of ['pointerdown','mousedown','pointerup','mouseup','click'])e.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,button:0})); return true} return false})()`,returnByValue:true},sessionId)
  await new Promise(r=>setTimeout(r,500))
  const rr=await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('button,[role=button]')].find(b=>b.getAttribute('aria-label')==='账号菜单'&&b.getBoundingClientRect().width>0); if(!e)return null; const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,returnByValue:true},sessionId)
  const rv=rr.result?.value; if(rv){for(const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,x:rv.x,y:rv.y,button:'left',clickCount:1},sessionId)}
  await new Promise(r=>setTimeout(r,600))
  await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('[role=menuitem],button,[role=button]')].find(b=>b.textContent.trim().startsWith('设置')); if(e){e.click();return true} return false})()`,returnByValue:true},sessionId)
  await new Promise(r=>setTimeout(r,1000))
  await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('button,[role=button],a,[role=tab]')].find(b=>b.textContent.trim()==='Codex CLI'); if(e){e.click();return true} return false})()`,returnByValue:true},sessionId)
  await new Promise(r=>setTimeout(r,1200))
  const swR=JSON.parse((await send('Runtime.evaluate',{expression:`JSON.stringify([...document.querySelectorAll('[role=switch]')].map(b=>({label:b.getAttribute('aria-label'),checked:b.getAttribute('aria-checked')})))`,returnByValue:true},sessionId)).result?.value??'[]')
  const cfgR=readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8')
  if(cfgR!==baselineCfgR) throw new Error('host restart changed persisted config')
  const markersR=JSON.parse((await send('Runtime.evaluate',{expression:`JSON.stringify(Object.keys(localStorage).filter(k=>k.startsWith('dsh-codexcli-refresh:')||k.startsWith('dsh-codexcli.pending.')))`,returnByValue:true},sessionId)).result?.value??'[]')
  if(markersR.length!==0) throw new Error('host restart created markers')
  const reqsM=events.filter(e=>e.method==='Network.requestWillBeSent'&&/\/api\/settings\/mutate$/.test(e.params?.request?.url||'')).filter(e=>{try{return JSON.parse(e.params.request.postData).payload.args.ns==='llm-codex-cli'}catch{return false}}).map(e=>String(e.params.request.postData||'').slice(0,300)); console.log('LLM_MUTATE_REQS',JSON.stringify(reqsM));
  const mutateRequestsAfter=reqsM.length
  if(mutateRequestsAfter!==1) throw new Error('host restart caused extra mutate requests: '+mutateRequestsAfter)
  const modelsR=parseModels(cfgR)
  if(JSON.stringify(modelsR)!==JSON.stringify(['a']) || swR.find(x=>x.label==='启用模型 a')?.checked!=='true' || swR.find(x=>x.label==='启用模型 b')?.checked!=='false') throw new Error('host restart changed fixed [a] or view: '+JSON.stringify({modelsR,swR}))
  console.log('RESTART_ZERO_WRITE', JSON.stringify({models:modelsR,switches:swR}))
  console.log('PASS restart-only fixed [a] zero write')
  chrome.kill('SIGTERM'); dsh2.kill('SIGTERM'); await new Promise(r=>setTimeout(r,300)); rmSync(T,{recursive:true,force:true}); process.exit(0)
}

// Same browser context, second tab: open settings and verify shared persisted state/events.
let isolatedContextId
if (process.env.V024_INDEP_CONTEXT === '1') { const c=await send('Target.createBrowserContext',{disposeOnDetach:false}); isolatedContextId=c.browserContextId }
const {targetId:target2}=await send('Target.createTarget',{url:'about:blank',...(isolatedContextId ? {browserContextId:isolatedContextId} : {})})
const {sessionId:session2}=await send('Target.attachToTarget',{targetId:target2,flatten:true})
await send('Target.activateTarget',{targetId:target2})
await send('Page.enable',{},session2); await send('Runtime.enable',{},session2); await send('Network.enable',{},session2); await send('Page.navigate',{url},session2)
await new Promise(r=>setTimeout(r,5000))
await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='继续'); if(e)e.click()})()`},session2)
await new Promise(r=>setTimeout(r,1000))
await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('[aria-label]')].find(b=>b.getAttribute('aria-label')==='打开侧边栏'&&b.getBoundingClientRect().width>0); if(e){for(const t of ['pointerdown','mousedown','pointerup','mouseup','click'])e.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,button:0})); return true} return false})()`,returnByValue:true},session2)
await new Promise(r=>setTimeout(r,500))
const r2=await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('button,[role=button]')].find(b=>b.getAttribute('aria-label')==='账号菜单'&&b.getBoundingClientRect().width>0); if(!e)return null; const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,returnByValue:true},session2)
const p2=r2.result?.value
if(p2){for(const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,x:p2.x,y:p2.y,button:'left',clickCount:1},session2)}
await new Promise(r=>setTimeout(r,600))
await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('[role=menuitem],button,[role=button]')].find(b=>b.textContent.trim().startsWith('设置')); if(e){e.click();return true} return false})()`,returnByValue:true},session2)
await new Promise(r=>setTimeout(r,1000))
await send('Runtime.evaluate',{expression:`(()=>{const e=[...document.querySelectorAll('button,[role=button],a,[role=tab]')].find(b=>b.textContent.trim()==='Codex CLI'); if(e){e.click();return true} return false})()`,returnByValue:true},session2)
await new Promise(r=>setTimeout(r,1200))
const getSw=async sid=>{const r=await send('Runtime.evaluate',{expression:`JSON.stringify([...document.querySelectorAll('[role=switch]')].map(b=>({label:b.getAttribute('aria-label'),disabled:b.disabled,checked:b.getAttribute('aria-checked')})))`,returnByValue:true},sid); return JSON.parse(r.result?.value??'[]')}
const swA1=await getSw(sessionId); const swB1=await getSw(session2)
console.log('TAB_STATE',JSON.stringify({A:swA1,B:swB1}))
if(!(swA1.find(x=>x.label==='启用模型 a')?.checked==='true' && !swA1.some(x=>x.label==='启用模型 b' && x.checked==='true') && swB1.find(x=>x.label==='启用模型 a')?.checked==='true' && swB1.find(x=>x.label==='启用模型 b')?.checked==='false')) throw new Error('shared tabs did not observe fixed [a]')
const cfgBeforeRead=readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8')
const markersA=await send('Runtime.evaluate',{expression:`JSON.stringify(Object.keys(localStorage).filter(k=>k.startsWith('dsh-codexcli-refresh:')||k.startsWith('dsh-codexcli.pending.')))`,returnByValue:true},sessionId)
const markersBefore=JSON.parse(markersA.result?.value??'[]')
const refreshedA=await send('Runtime.evaluate',{expression:`(()=>{const b=document.querySelector('[data-dsh-cx-refresh]'); if(!b||b.disabled)return false; b.click(); return true})()`,returnByValue:true},sessionId)
await new Promise(r=>setTimeout(r,1500))
const cfgAfterRead=readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8')
const markersAfter=JSON.parse((await send('Runtime.evaluate',{expression:`JSON.stringify(Object.keys(localStorage).filter(k=>k.startsWith('dsh-codexcli-refresh:')||k.startsWith('dsh-codexcli.pending.')))`,returnByValue:true},sessionId)).result?.value??'[]')
if(refreshedA.result?.value!==true || cfgAfterRead!==cfgBeforeRead || markersBefore.length!==0 || markersAfter.length!==0) throw new Error('fixed [a] mount/fetch performed a config or marker write')
console.log('ZERO_WRITE_FETCH',JSON.stringify({refreshed:true,models:parseModels(cfgAfterRead),markers:markersBefore}))
if (process.env.V024_RECONNECT_ONLY === '1') {
  await send('Network.enable',{},sessionId)
  await send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0},sessionId)
  await new Promise(r=>setTimeout(r,1200))
  await send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1},sessionId)
  await new Promise(r=>setTimeout(r,2500))
  const cfgAfterReconnect=readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8')
  const netBoundary=events.length
  const readyAfter=await send('Runtime.evaluate',{expression:`(()=>{const b=document.querySelector('[data-dsh-cx-refresh]'); if(!b||b.disabled)return false; b.click(); return true})()`,returnByValue:true},sessionId)
  if(readyAfter.result?.value!==true) throw new Error('fetch unavailable after reconnect')
  await new Promise(r=>setTimeout(r,1800))
  const swReconnect=await getSw(sessionId)
  if(readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8')!==cfgBeforeRead) throw new Error('post-reconnect fetch wrote config')
  const readResponses=events.slice(netBoundary).filter(e=>e.method==='Network.responseReceived'&&/\/api\/codexCliCatalog\/read$/.test(e.params?.response?.url||''))
  if(readResponses.length===0) throw new Error('no post-reconnect codexCliCatalog/read response')
  let verifiedRemote=false
  for(const ev of readResponses){
    const rid=ev.params.requestId
    try {
      const b=await send('Network.getResponseBody',{requestId:rid},ev.sessionId??sessionId)
      const body=Buffer.from(b.body,b.base64Encoded?'base64':'utf8').toString('utf8')
      const parsed=JSON.parse(body); const result=parsed?.result??parsed
      const value=result?.value; const snap=value?.snapshot??value
      if(ev.params.response.status===200 && result?.ok===true && snap?.status==='ready' && snap?.complete===true && snap?.fresh===true && Array.isArray(snap?.visibleRows) && snap.visibleRows.some(r=>r.id==='a') && snap.visibleRows.some(r=>r.id==='b')) verifiedRemote=true
    } catch {}
  }
  if(!verifiedRemote) throw new Error('post-reconnect Remote read did not return ok true ready complete fresh a/b snapshot')
  await assertTimeline(1)
  const swReconnectFinal=swReconnect
  if(swReconnectFinal.find(x=>x.label==='启用模型 a')?.checked!=='true' || swReconnectFinal.find(x=>x.label==='启用模型 b')?.checked!=='false') throw new Error('view did not recover fixed [a] after reconnect')
  const marksReconnect=JSON.parse((await send('Runtime.evaluate',{expression:`JSON.stringify(Object.keys(localStorage).filter(k=>k.startsWith('dsh-codexcli-refresh:')||k.startsWith('dsh-codexcli.pending.')))`,returnByValue:true},sessionId)).result?.value??'[]')
  if(cfgAfterReconnect!==cfgBeforeRead || marksReconnect.length!==0 || swReconnect.find(x=>x.label==='启用模型 a')?.checked!=='true' || swReconnect.find(x=>x.label==='启用模型 b')?.checked!=='false') throw new Error('offline reconnect changed fixed [a] config/markers/view')
  console.log('RECONNECT_ZERO_WRITE',JSON.stringify({models:parseModels(cfgAfterReconnect),markers:marksReconnect}))
  console.log('PASS reconnect-only fixed [a] zero write')
  chrome.kill('SIGTERM'); dsh.kill('SIGTERM'); await new Promise(r=>setTimeout(r,300)); rmSync(T,{recursive:true,force:true}); process.exit(0)
}
// Enable b in tab B: [a] -> [] under V={a,b}; tab A should observe shared update.
await send('Runtime.evaluate',{expression:`(()=>{const e=document.querySelector('[aria-label="启用模型 b"]'); if(!e)return false; e.click(); return true})()`,returnByValue:true},session2)
await new Promise(r=>setTimeout(r,2600))
const swA2=await getSw(sessionId); const swB2=await getSw(session2)
console.log('TAB_AFTER',JSON.stringify({A:swA2,B:swB2}))
const cfgAfter=readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8')
const finalModels=parseModels(readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8'))
if(JSON.stringify(finalModels)!==JSON.stringify([])) throw new Error('shared tab enable b did not persist unrestricted []: '+JSON.stringify(finalModels))
if(!(swA2.find(x=>x.label==='启用模型 a')?.checked==='true' && swA2.find(x=>x.label==='启用模型 b')?.checked==='true' && swB2.find(x=>x.label==='启用模型 b')?.checked==='true')) throw new Error('shared context tabs did not sync a/b ON')
const clientSrc=readFileSync(join(root,'client.js'),'utf8')
if(!clientSrc.includes('package: `${NS}-catalog`') || !clientSrc.includes('package: NS')) throw new Error('catalog and agent activity Remote descriptors must use distinct packages')
console.log('MODELS_ASSERT', JSON.stringify({ afterDisable: firstModels, afterEnable: finalModels }))
if (process.env.V024_EXTERNAL_ARMS === '1') {
  // External writer arm [b]: B (separate writer/tab) toggles off a from unrestricted [].
  await send('Runtime.evaluate',{expression:`(()=>{const e=document.querySelector('[aria-label="启用模型 a"]'); if(!e)return false; e.click(); return true})()`,returnByValue:true},session2)
  await new Promise(r=>setTimeout(r,1600))
  const swExt={A:await getSw(sessionId),B:await getSw(session2)}
  const cfgExt=parseModels(readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8'))
  if(JSON.stringify(cfgExt)!==JSON.stringify(['b']) || swExt.A.find(x=>x.label==='启用模型 a')?.checked!=='false' || swExt.A.find(x=>x.label==='启用模型 b')?.checked!=='true' || swExt.B.find(x=>x.label==='启用模型 a')?.checked!=='false') throw new Error('external [b] arm did not sync: '+JSON.stringify({cfgExt,swExt}))
  console.log('EXTERNAL_B_ARM',JSON.stringify({models:cfgExt,A:swExt.A.filter(x=>x.label?.startsWith('启用模型')),B:swExt.B.filter(x=>x.label?.startsWith('启用模型'))}))
  // Independent writer arm [b] -> []: enabling the last missing a normalizes to unrestricted.
  await send('Runtime.evaluate',{expression:`(()=>{const e=document.querySelector('[aria-label="启用模型 a"]'); if(!e)return false; e.click(); return true})()`,returnByValue:true},session2)
  await new Promise(r=>setTimeout(r,1600))
  const swExt2={A:await getSw(sessionId),B:await getSw(session2)}
  const cfgExt2=parseModels(readFileSync(join(T,'home/profiles/web/cordis.patch.yml'),'utf8'))
  if(JSON.stringify(cfgExt2)!==JSON.stringify([]) || swExt2.A.find(x=>x.label==='启用模型 a')?.checked!=='true' || swExt2.A.find(x=>x.label==='启用模型 b')?.checked!=='true' || swExt2.B.find(x=>x.label==='启用模型 b')?.checked!=='true') throw new Error('external [b]->[] arm did not sync: '+JSON.stringify({cfgExt2,swExt2}))
  console.log('EXTERNAL_ZERO_ARM',JSON.stringify({models:cfgExt2,A:swExt2.A.filter(x=>x.label?.startsWith('启用模型')),B:swExt2.B.filter(x=>x.label?.startsWith('启用模型'))}))
  await assertTimeline(4)
  console.log('PASS external [b]->[] independent writer arm')
  chrome.kill('SIGTERM'); dsh.kill('SIGTERM'); await new Promise(r=>setTimeout(r,300)); rmSync(T,{recursive:true,force:true}); process.exit(0)
}

const netMethods=events.reduce((m,e)=>{if(/webSocket|Network\./.test(e.method||''))m[e.method]=(m[e.method]||0)+1;return m},{}); console.log('NETMETHODS',JSON.stringify(netMethods))
const paths=[...new Set(events.filter(e=>e.method==='Network.responseReceived').map(e=>{try{return new URL(e.params.response.url).pathname}catch{return ''}}).filter(p=>p&&!p.startsWith('/plugins')&&!p.startsWith('/assets')))]; console.log('NETPATHS',paths.slice(0,30).join(' | ').slice(0,1200))
const frames=events.filter(e=>/webSocketFrame/.test(e.method||'')).map(e=>e.params?.response?.payloadData||'').filter(x=>x.includes('refreshToken')||x.includes('revision')).slice(-3)
console.log('NETFRAMES',frames.length, frames.map(x=>x.slice(0,160)).join(' | '))
async function collectTimeline(){
const reqMap=new Map(); const unknownWrites=[]
const reqKey=(e,rid)=>`${e.sessionId??e.contextId??'UNKNOWN'}:${rid}`
for(const e of events){
  if(e.method==='Network.requestWillBeSent' && /\/api\/settings\//.test(e.params?.request?.url||'')){
    const rid=e.params?.requestId; if(typeof rid!=='string'||(!e.sessionId&&!e.contextId)){unknownWrites.push({reason:'write-without-context-or-id'});continue}
    const url=new URL(e.params.request.url); reqMap.set(reqKey(e,rid),{requestId:rid,url:url.pathname,method:e.params.request.method,postData:e.params.request.postData,sessionId:e.sessionId,contextId:e.contextId,status:undefined,responseReceived:false})
  }
  if(e.method==='Network.responseReceived' && e.params?.requestId!==undefined){ const r=reqMap.get(reqKey(e,e.params.requestId)); if(r){r.status=e.params.response.status; r.sessionId=r.sessionId??e.sessionId; r.responseReceived=true} }
}
const tokenLabels=new Map(); const labelTok=t=>{if(t===undefined)return undefined;const k=String(t);if(!tokenLabels.has(k))tokenLabels.set(k,'T'+(tokenLabels.size+1));return tokenLabels.get(k)}
const mutates=[]; const describes=new Map()
for(const r of reqMap.values()){
  const requestId=r.requestId; let body
  try { if(!r.responseReceived) throw new Error('no receipt'); const b=await send('Network.getResponseBody',{requestId},r.sessionId??r.contextId); body=Buffer.from(b.body,b.base64Encoded?'base64':'utf8').toString('utf8') } catch { body='' }
  let parsed; try{parsed=JSON.parse(body)}catch{}
  let input; try{input=r.postData?JSON.parse(r.postData)?.payload?.args:undefined}catch{}
  const result=parsed?.result
  if(r.url.endsWith('/mutate')){
    if(!r.responseReceived||typeof input?.ns!=='string'){unknownWrites.push({reason:'unreceipted-or-unattributable-mutate',requestId,url:r.url});continue}
    if(input.ns!=='llm-codex-cli') continue
    const ops=input?.ops??input?.operations??[]
    const val=result?.value
    mutates.push({status:r.status,expected:input?.expectedRevision??input?.revision,ops:Array.isArray(ops)?ops.map(o=>({op:o.op,path:o.path,value:o.path?.[0]==='refreshToken'?labelTok(o.value):o.value})):undefined,ok:result?.ok,responseRevision:val?.revision,responseModels:val?.user?.models??val?.value?.models,token:labelTok(val?.user?.refreshToken??val?.value?.refreshToken)})
  } else if(r.url.endsWith('/describe')){
    const namespaces=result?.value?.namespaces??result?.namespaces??[]
    const row=Array.isArray(namespaces)?namespaces.find(n=>n.ns==='llm-codex-cli'):undefined
    if(row){const key=JSON.stringify([row.revision,row.user?.models??row.value?.models,labelTok(row.user?.refreshToken??row.value?.refreshToken),row.user?.models===undefined?'inherit':'explicit']); if(!describes.has(key))describes.set(key,{revision:row.revision,models:row.user?.models??row.value?.models??null,token:labelTok(row.user?.refreshToken??row.value?.refreshToken),origin:row.user?.models===undefined?'inherit':'explicit'})}
  }
}

return {mutates,unknownWrites,describes:[...describes.values()]}
}
async function assertTimeline(expected){
 const tl=await collectTimeline()
 console.log('SETTINGS_TIMELINE',JSON.stringify(tl).slice(0,2500))
 if(tl.unknownWrites.length!==0) throw new Error('unattributable or unreceipted settings write cannot establish zero-write: '+JSON.stringify(tl.unknownWrites))
 if(tl.mutates.length!==expected) throw new Error(`expected ${expected} model mutates, got ${tl.mutates.length}: `+JSON.stringify(tl.mutates))
 for(const m of tl.mutates){ if(m.status!==200||m.ok!==true||m.ops?.length!==1||m.ops[0].path?.[0]!=='models') throw new Error('malformed mutate '+JSON.stringify(m)) }
 return tl
}
const normalTimeline=await assertTimeline(2)
const opsSeq=JSON.stringify(normalTimeline.mutates.map(m=>m.ops[0].value))
if(opsSeq!==JSON.stringify([['a'],[]]) || normalTimeline.mutates[0].responseRevision!==1 || normalTimeline.mutates[1].responseRevision!==2) throw new Error('unexpected normal mutate/revision sequence '+opsSeq)
chrome.kill('SIGTERM'); dsh.kill('SIGTERM'); await new Promise(r=>setTimeout(r,300)); rmSync(T,{recursive:true,force:true})
