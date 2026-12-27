// End-to-end test using a real, isolated Codex server and deterministic loopback model.
// No credentials, existing threads, real profile settings, or production inference are used.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, rmSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'

const repo=fileURLToPath(new URL('../../',import.meta.url))
const parent=resolve(process.env.HANDOFF_TEST_BASE||tmpdir())
const testdir=mkdtempSync(join(parent,'handoff-integration-'))
const cwd=join(testdir,'project'), home=join(testdir,'home')
mkdirSync(cwd);mkdirSync(home)
process.env.CODEX_HOME=home
for(const key of ['PLUGIN_DATA','CODEX_THREAD_ID','CODEX_SESSION_ID','HANDOFF_NATIVE_MANAGED','OPENAI_API_KEY']) delete process.env[key]
const {stdio,localServer,connect,inspect,pluginId,codex}=await import('../rpc.mjs')
const {watch}=await import('../scheduler.mjs')
const {read,stateFile,updateConfig,guardStatus,guardFile}=await import('../../plugins/handoff-native/lib/storage.mjs')
const desktop=()=>process.env.HANDOFF_TEST_LAUNCHER?
  stdio(cwd,{executable:process.env.HANDOFF_TEST_LAUNCHER,args:['-c','features.code_mode_host=true','app-server','--analytics-default-enabled','-c','analytics.enabled=false']}):
  stdio(cwd,{executable:process.execPath,args:['--no-warnings',join(repo,'codex/desktop/server.mjs'),codex,'app-server','--stdio']})
const file=join(home,'config.toml')
const requests=[]
let failNextSummary=false
const model=createServer(async(req,res)=>{
  if(req.url!=='/v1/responses') return res.writeHead(404).end()
  let s='';req.setEncoding('utf8');for await(const b of req) s+=b
  const body=JSON.parse(s), prompt=body.input.at(-1)?.content?.[0]?.text||''
  const summary=/CONTEXT CHECKPOINT COMPACTION|summarize the conversation/i.test(prompt)
  requests.push({summary,input:body.input})
  if(prompt==='fixture limit')return res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{code:'session_turn_limit_exceeded',message:'This conversation has reached 100 model turns.',type:'invalid_request_error'}}))
  if (summary && failNextSummary) {
    failNextSummary=false
    return res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{message:'fixture rejection',type:'invalid_request_error'}}))
  }
  const tokens=prompt==='high usage'?91500:1200
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'})
  const id='fixture_'+requests.length
  const item={id:'m_'+id,type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:summary?'SAVED_MARKER_42':'FIXTURE_OK'}]}
  function send(type,data){res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')}
  send('response.created',{response:{id,status:'in_progress'}})
  send('response.output_item.added',{output_index:0,item:{...item,content:[]}})
  send('response.output_text.delta',{output_index:0,content_index:0,item_id:item.id,delta:item.content[0].text})
  send('response.output_item.done',{output_index:0,item})
  send('response.completed',{response:{id,status:'completed',output:[item],usage:{input_tokens:tokens,output_tokens:10,total_tokens:tokens+10}}})
  res.end()
})
function manage(action) {
  const p=spawnSync(process.execPath,[join(repo,'codex/manage.mjs'),action],{cwd,encoding:'utf8',timeout:35000,windowsHide:true})
  assert.equal(p.status,0,p.stderr)
  return JSON.parse(p.stdout)
}
function waitFor(client,event,predicate) {
  return new Promise((res,rej)=>{
    function finish(){clearTimeout(timer);client.off(event,receive)}
    function receive(data){if(predicate(data)){finish();res(data)}}
    const timer=setTimeout(()=>{finish();rej(Error('timeout '+event))},20000)
    client.on(event,receive)
  })
}
async function turn(client,threadId,text) {
  const done=waitFor(client,'turn/completed',p=>p.threadId===threadId)
  await client.rpc('turn/start',{threadId,input:[{type:'text',text}]})
  const result=await done
  assert.equal(result.turn.status,'completed',JSON.stringify(result.turn.error))
}
async function thread(client) {
  return (await client.rpc('thread/start',{cwd,sandbox:'read-only',approvalPolicy:'never',baseInstructions:'Reply with OK.'})).thread.id
}
async function fixtureTrust() {
  const probe=await stdio(cwd)
  try {
    assert.equal(resolve(probe.info.codexHome),home)
    assert.equal(dirname(home),testdir)
    const info=await inspect(probe,cwd)
    assert.equal(info.hooks.length,3)
    assert.equal(info.skill.enabled,true)
    assert.equal(info.ready,false)
    for (const hook of info.hooks) {
      assert.equal(hook.pluginId,pluginId)
      assert.ok(hook.sourcePath.startsWith(join(home,'plugins','cache')))
      const [declaration,content]=hook.currentHash.split('/')
      assert.match(content,/^sha256:[a-f0-9]{64}$/)
      appendFileSync(file,'\n[hooks.state.'+JSON.stringify(hook.key)+']\ntrusted_hash="'+declaration+'"\ntrusted_content_hash="'+content+'"\n')
    }
    assert.ok((await inspect(probe,cwd)).ready)
  } finally {probe.close()}
}

try {
  model.listen(0,'127.0.0.1'); await once(model,'listening')
  writeFileSync(file,'model="gpt-5.4"\nmodel_provider="fixture"\nmodel_context_window=100000\nmodel_auto_compact_token_limit=99000\n'+
    '[model_providers.fixture]\nname="fixture"\nbase_url="http://127.0.0.1:'+model.address().port+'/v1"\nwire_api="responses"\nrequest_max_retries=0\nstream_max_retries=0\n')
  await test('desktop app server without trusted hooks: independent idle guard, compaction and continuation',async()=>{
    const installation=manage('install')
    assert.equal(installation.ready,false);assert.equal(installation.enabled,true)
    updateConfig({relayGuardAt:2})
    const client=await desktop()
    try {
      const id=await thread(client),second=await thread(client), interrupted=[],observed=[]
      client.on('turn/completed',p=>{if(p.turn.status!=='completed') interrupted.push(p.turn.status)})
      client.on('item/completed',p=>{if(p.item.type==='contextCompaction')observed.push(p.threadId)})
      await turn(client,id,'alpha');await turn(client,second,'other')
      await sleep(700)
      assert.equal(guardStatus(id)?.step,1,JSON.stringify(read(guardFile(id))))
      assert.equal(guardStatus(second)?.step,1);assert.equal(observed.length,0)
      await turn(client,id,'bravo')
      for(let i=0;i<75&&!observed.length;i++)await sleep(100)
      assert.deepEqual(observed,[id],JSON.stringify(read(guardFile(id))))
      await sleep(600)
      assert.equal(guardStatus(id)?.step,0,JSON.stringify(read(guardFile(id))))
      assert.equal(guardStatus(id)?.compactions,1);assert.equal(guardStatus(second)?.step,1)
      await turn(client,id,'continue')
      assert.match(JSON.stringify(requests.at(-1).input),/SAVED_MARKER_42/)
      await sleep(650);assert.equal(guardStatus(id)?.step,1,JSON.stringify(read(guardFile(id))))
      assert.deepEqual(interrupted,[]);assert.deepEqual(observed,[id]);assert.equal(read(stateFile(id)),null)
    }finally{client.close();updateConfig({relayGuardAt:80})}
  })
  await test('desktop guard recovers from a confirmed gateway turn limit only after the failed turn',async()=>{
    const client=await desktop()
    try{
      const id=await thread(client),commits=[]
      client.on('item/completed',p=>{if(p.item.type==='contextCompaction')commits.push(p.threadId)})
      await turn(client,id,'before limit')
      const finished=waitFor(client,'turn/completed',p=>p.threadId===id)
      await client.rpc('turn/start',{threadId:id,input:[{type:'text',text:'fixture limit'}]})
      const {turn:failed}=await finished
      assert.equal(failed.status,'failed')
      for(let i=0;i<40&&!commits.length;i++)await sleep(100)
      assert.deepEqual(commits,[id],JSON.stringify([failed.error,read(guardFile(id))]))
      await sleep(500);assert.equal(guardStatus(id)?.step,0)
      await turn(client,id,'after limit');assert.match(JSON.stringify(requests.at(-1).input),/SAVED_MARKER_42/)
    }finally{client.close()}
  })
  await test('desktop rejected summary does not clear counts, repeat, or interrupt',async()=>{
    updateConfig({relayGuardAt:1})
    const client=await desktop()
    try{
      const id=await thread(client),before=requests.length
      failNextSummary=true
      await turn(client,id,'test rejection')
      for(let i=0;i<40&&guardStatus(id)?.phase!=='failed';i++)await sleep(100)
      await sleep(800)
      const state=guardStatus(id)
      assert.deepEqual([state?.step,state?.compactions,state?.phase],[1,0,'failed'],JSON.stringify(state))
      assert.equal(requests.slice(before).filter(r=>r.summary).length,1)
    }finally{client.close();failNextSummary=false;updateConfig({relayGuardAt:80})}
  })
  if(process.env.HANDOFF_LONG_TEST==='1')await test('desktop reserve at 80 after restart and reloading an existing conversation',async()=>{
    updateConfig({relayGuardAt:80})
    let client=await desktop()
    try{
      const id=await thread(client),commits=[]
      for(let n=1;n<=40;n++)await turn(client,id,'before restart '+n)
      await sleep(700);assert.equal(guardStatus(id)?.step,40)
      client.close();await sleep(1400);client=await desktop()
      client.on('item/completed',p=>{if(p.item.type==='contextCompaction')commits.push(p.threadId)})
      await client.rpc('thread/resume',{threadId:id,cwd})
      for(let n=41;n<=79;n++)await turn(client,id,'after restart '+n)
      await sleep(750);assert.equal(guardStatus(id)?.step,79,JSON.stringify(read(guardFile(id))))
      assert.deepEqual(commits,[])
      await turn(client,id,'step 80')
      for(let n=0;n<90&&!commits.length;n++)await sleep(100)
      await sleep(500);assert.deepEqual(commits,[id],JSON.stringify(read(guardFile(id))))
      assert.equal(guardStatus(id)?.step,0);await turn(client,id,'step 81')
      assert.match(JSON.stringify(requests.at(-1).input),/SAVED_MARKER_42/)
    }finally{client.close()}
  })
  if(process.env.HANDOFF_LONG_TEST==='1')await test('desktop native 94-step boundary without an early reserve',async()=>{
    updateConfig({relayGuardAt:0,nativeTurnsSoft:150,nativeStepsSoft:94})
    const client=await desktop()
    try{
      const id=await thread(client),commits=[]
      client.on('item/completed',p=>{if(p.item.type==='contextCompaction')commits.push(p.threadId)})
      for(let n=1;n<=93;n++)await turn(client,id,'scripted '+n)
      await sleep(750);assert.equal(guardStatus(id)?.step,93,JSON.stringify(read(guardFile(id))))
      assert.deepEqual(commits,[])
      await turn(client,id,'scripted 94')
      for(let n=0;n<90&&!commits.length;n++)await sleep(100)
      await sleep(500);assert.deepEqual(commits,[id],JSON.stringify(read(guardFile(id))))
      assert.equal(guardStatus(id)?.step,0);await turn(client,id,'scripted 95')
      assert.match(JSON.stringify(requests.at(-1).input),/SAVED_MARKER_42/)
    }finally{client.close();updateConfig({relayGuardAt:80,nativeTurnsSoft:85})}
  })
  await test('clean install, real skill discovery, review gate and idempotent install',async()=>{
    assert.equal(manage('install').postTurnPercent,90)
    await fixtureTrust()
    assert.equal(manage('install').ready,true)
  })
  await test('native post-turn threshold compacts automatically and keeps summary on next turn',async()=>{
    const client=await stdio(cwd)
    try {
      const id=await thread(client), events=[]
      client.on('item/completed',p=>events.push(p.item.type))
      await turn(client,id,'high usage')
      for(let i=0;i<70 && !read(stateFile(id))?.compactions;i++) await sleep(100)
      const state=read(stateFile(id))
      assert.equal(state?.compactions,1,JSON.stringify({state,events,summary:requests.map(r=>r.summary)}))
      assert.equal(state.step,0)
      assert.equal(state.lastTrigger,'auto')
      assert.ok(events.includes('contextCompaction'))
      await turn(client,id,'after automatic')
      assert.match(JSON.stringify(requests.at(-1).input),/SAVED_MARKER_42/)
    } finally {client.close()}
  })
  await test('authenticated local server, second client, idle trigger, same-thread continuation, no repeat',async()=>{
    updateConfig({nativeTurnsSoft:2,nativeStepsSoft:94})
    const server=await localServer(cwd)
    let observer,client,dispose
    try {
      observer=await connect(server.url,server.token)
      client=await connect(server.url,server.token)
      const errors=[],accepted=[],events=[]
      dispose=watch(observer,{delay:180,onError:e=>errors.push(e.message),onRequest:id=>accepted.push(id)})
      const id=await thread(client)
      client.on('item/completed',p=>{if(p.threadId===id)events.push(p.item.type)})
      await turn(client,id,'one')
      await sleep(350)
      assert.equal(accepted.length,0)
      await turn(client,id,'two')
      for(let i=0;i<140 && !read(stateFile(id))?.compactions && !errors.length;i++) await sleep(100)
      assert.deepEqual(errors,[])
      assert.deepEqual(accepted,[id],JSON.stringify({state:read(stateFile(id)),events}))
      assert.ok(events.includes('contextCompaction'))
      await sleep(300)
      assert.equal(read(stateFile(id)).compactions,1)
      assert.equal(read(stateFile(id)).step,0)
      await turn(client,id,'after scheduled')
      assert.match(JSON.stringify(requests.at(-1).input),/SAVED_MARKER_42/)
      assert.equal(read(stateFile(id)).step,1)
      assert.equal(read(stateFile(id)).turn,1)
      assert.deepEqual(accepted,[id])
    } finally {dispose?.();client?.close();observer?.close();server.stop()}
  })
  await test('rejected native summary leaves counters intact, successful /compact resets them',async()=>{
    const client=await stdio(cwd)
    try {
      const id=await thread(client)
      await turn(client,id,'before failure')
      failNextSummary=true
      const failures=[]
      client.on('serverError',p=>failures.push(p))
      let done=waitFor(client,'turn/completed',p=>p.threadId===id)
      await client.rpc('thread/compact/start',{threadId:id})
      await done
      assert.equal(failNextSummary,false)
      assert.ok(failures.some(f=>!f.willRetry))
      assert.equal(read(stateFile(id)).compactions,0)
      assert.equal(read(stateFile(id)).turn,1)
      done=waitFor(client,'turn/completed',p=>p.threadId===id)
      await client.rpc('thread/compact/start',{threadId:id})
      await done
      assert.equal(read(stateFile(id)).compactions,1)
      assert.equal(read(stateFile(id)).step,0)
    } finally {client.close()}
  })
  await test('uninstall only reverts its own change, user percentage survives install and removal',()=>{
    assert.ok(manage('uninstall').removed)
    assert.doesNotMatch(readFileSync(file,'utf8'),/^model_post_turn_compact_threshold_percent/m)
    writeFileSync(file,'model_post_turn_compact_threshold_percent=73\n'+readFileSync(file,'utf8'))
    assert.equal(manage('install').postTurnPercent,73)
    assert.ok(manage('uninstall').removed)
    assert.match(readFileSync(file,'utf8'),/^model_post_turn_compact_threshold_percent\s*=\s*73/m)
    assert.equal(manage('status').enabled,false)
  })
} finally {
  model.close(); model.closeAllConnections()
  await sleep(1200)
  if (dirname(testdir)===parent && existsSync(testdir)) rmSync(testdir,{recursive:true,force:true,maxRetries:10,retryDelay:150})
}
