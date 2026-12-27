// One user message. Real App Server + deterministic local tool loop, no live provider.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {join,resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
const base=resolve(process.env.HANDOFF_TEST_BASE||tmpdir())
const dir=mkdtempSync(join(base,'step-integration-')),home=join(dir,'home'),cwd=join(dir,'project')
mkdirSync(home);mkdirSync(cwd);process.env.CODEX_HOME=home
for(const k of ['PLUGIN_DATA','CODEX_THREAD_ID','CODEX_SESSION_ID','OPENAI_API_KEY','CODEX_API_KEY','HANDOFF_NATIVE_MANAGED','CODEX_CLI_PATH'])delete process.env[k]
const {stdio,codex}=await import('../rpc.mjs')
const {guardFile,read,updateConfig,root}=await import('../../plugins/handoff-native/lib/storage.mjs')
const desktop=()=>process.env.HANDOFF_TEST_LAUNCHER?
  stdio(cwd,{executable:process.env.HANDOFF_TEST_LAUNCHER,args:['-c','features.code_mode_host=true','app-server','--analytics-default-enabled','-c','analytics.enabled=false']}):
  stdio(cwd,{executable:process.execPath,args:['--no-warnings',fileURLToPath(new URL('../desktop/server.mjs',import.meta.url)),codex,'app-server','--stdio']})
let f
const model=createServer(async(req,res)=>{
  if(req.url!=='/v1/responses')return res.writeHead(404).end()
  let s='';for await(const b of req)s+=b
  const body=JSON.parse(s),input=body.input,last=input.at(-1)?.content?.[0]?.text||''
  const summary=/CONTEXT CHECKPOINT COMPACTION|summarize the conversation/i.test(last)
  const task=f,id='fixture_'+(++task.n)
  if(summary){
    task.summaries.push(task.step)
    const tool=input.findLast(i=>i.type==='function_call_output')
    task.results.push(tool?.call_id)
    if(task.mode==='stop')await sleep(500)
    if(task.mode==='reject')return res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{type:'invalid_request_error',message:'fixture rejection'}}))
  }else{
    task.step++
    if(task.summaries.length)task.after.push({at:task.step,marker:JSON.stringify(input).includes('SAVED_AT_'+task.summaries.at(-1)),
      goal:JSON.stringify(input).includes('ONLY_TASK'),messages:input.filter(i=>i.role==='user'&&i.content[0]?.text==='ONLY_TASK').length})
  }
  const text=summary?'SAVED_AT_'+task.step:'TASK_FINISHED'
  const message=summary||task.step>=task.stop
  const item=message?{id:'m_'+id,type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text}]}:
    {id:'fc_'+id,type:'function_call',call_id:'call_'+task.step,name:'list_agent_models',arguments:'{}'}
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'})
  const send=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
  send('response.created',{response:{id,status:'in_progress'}})
  send('response.output_item.added',{output_index:0,item:message?{...item,content:[]}:item})
  if(message)send('response.output_text.delta',{output_index:0,content_index:0,item_id:item.id,delta:text})
  send('response.output_item.done',{output_index:0,item})
  send('response.completed',{response:{id,status:'completed',output:[item],usage:{input_tokens:1200,output_tokens:10,total_tokens:1210}}});res.end()
})
async function run(limit,stop,mode='normal'){
  updateConfig({stepContinuation:mode!=='idle',nativeStepsSoft:mode==='reserve'?94:limit,
    relayGuardAt:mode==='reserve'||mode==='both'?limit:0})
  f={step:0,n:0,summaries:[],results:[],after:[],stop,mode}
  const client=await desktop(),events=[],done=[],commits=[],inputs=[],final=[]
  try{
    assert.equal(resolve(client.info.codexHome),home)
    const {thread}=await client.rpc('thread/start',{cwd,sandbox:'read-only',approvalPolicy:'never',baseInstructions:'Test.'})
    const threadId=thread.id
    const state=()=>read(guardFile(threadId))
    let stopped
    client.on('turn/completed',p=>done.push(p.turn.status))
    client.on('item/started',p=>{if(mode==='stop'&&p.item.type==='contextCompaction'&&!stopped)
      stopped=client.rpc('turn/interrupt',{threadId,turnId:p.turnId}).catch(()=>false)})
    client.on('item/completed',p=>{
      if(p.item.type==='contextCompaction')commits.push(p.threadId)
      if(p.item.type==='userMessage')inputs.push(p.threadId)
      if(p.item.type==='agentMessage'&&p.item.phase==='final_answer')final.push(p.item.text)
    })
    if(process.env.HANDOFF_TRACE){const emit=client.emit.bind(client);client.emit=(k,p)=>{
      if(['thread/status/changed','turn/started','turn/completed','item/started','item/completed','thread/tokenUsage/updated','serverError'].includes(k)){
        const a=state();events.push([k,p.threadId===threadId,p.turn?.status||p.status?.type||p.item?.type||p.error?.message||p.tokenUsage?.total?.totalTokens,a?.step,a?.phase])}
      return emit(k,p)}}
    await client.rpc('turn/start',{threadId,input:[{type:'text',text:'ONLY_TASK'}]})
    const end=Date.now()+Math.max(5500,stop*500)
    while(Date.now()<end){
      if((mode==='reject'||mode==='stop')&&done.length>=2)break
      if(final.length&&done.at(-1)==='completed'&&(!['last','idle'].includes(mode)||commits.length))break
      await sleep(45)
    }
    await stopped;await sleep(750)
    const stateNow=state(),details=JSON.stringify({f,events,done,commits,final,stateNow})
    assert.deepEqual(inputs,[threadId],details)
    if(mode==='reject'||mode==='stop'){
      assert.equal(f.step,limit,details);assert.deepEqual(f.summaries,mode==='stop'&&!f.summaries.length?[]:[limit],details)
      assert.equal(commits.length,0,details);assert.equal(stateNow.step,limit,details);assert.equal(stateNow.compactions,0,details)
      assert.equal(final.length,0,details);return
    }
    const expected=mode==='idle'||mode==='last'?[stop]:Array.from({length:Math.floor((stop-1)/limit)},(_,i)=>(i+1)*limit)
    assert.deepEqual(f.summaries,expected,details)
    assert.deepEqual(commits,expected.map(()=>threadId),details)
    assert.deepEqual(final,['TASK_FINISHED'],details)
    assert.equal(f.step,stop,details);assert.equal(stateNow.compactions,expected.length,details)
    assert.equal(stateNow.step,stop-expected.at(-1),details)
    if(mode==='idle'||mode==='last'){assert.deepEqual(done,['completed','completed'],details);assert.deepEqual(f.after,[]);return}
    assert.deepEqual(f.results,expected.map(n=>'call_'+n),details)
    assert.equal(f.after.length,stop-limit,details)
    assert.ok(f.after.every(x=>x.marker&&x.goal&&x.messages===1),details)
    assert.deepEqual(done,[...expected.flatMap(()=>['interrupted','completed']),'completed'],details)
    console.log(JSON.stringify({limit,inputs:inputs.length,compactedAt:f.summaries,continuedAt:f.after.map(x=>x.at),final:final[0]}))
  }finally{client.close()}
}
try{
  model.listen(0,'127.0.0.1');await once(model,'listening')
  mkdirSync(root,{recursive:true});writeFileSync(join(root,'install.json'),'{}')
  writeFileSync(join(home,'config.toml'),'model="gpt-5.4"\nmodel_provider="fixture"\nmodel_context_window=100000\nmodel_auto_compact_token_limit=99000\n[model_providers.fixture]\nname="fixture"\nbase_url="http://127.0.0.1:'+model.address().port+'/v1"\nwire_api="responses"\nrequest_max_retries=0\nstream_max_retries=0\n')
  await test('one input: tool result, compact, continue twice, finish once',()=>run(2,5))
  await test('early relay reserve also continues after the tool boundary',()=>run(2,3,'reserve'))
  await test('a final answer at the threshold never starts more work',()=>run(2,2,'last'))
  await test('idle-only option waits for the final answer',()=>run(2,3,'idle'))
  await test('summary rejected: retain count and never issue automatic input',()=>run(2,3,'reject'))
  await test('user stops compaction: no continuation',()=>run(2,3,'stop'))
  if(process.env.HANDOFF_LONG_TEST==='1'){
    await test('single input: compact after tool 94 and finish at 95',()=>run(94,95))
    await test('single input: 94 steps and 94 requests due together, only one summary',()=>run(94,95,'both'))
  }
}finally{
  model.close();model.closeAllConnections();await sleep(1100)
  if(dirname(dir)===base)rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150})
}
