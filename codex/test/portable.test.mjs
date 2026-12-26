import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync,readdirSync} from 'node:fs'
import {join,dirname,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {EventEmitter} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {spawnSync} from 'node:child_process'
import {normalizeConfig} from '../../index.js'
import {nativeDue,nativeThresholds} from '../../plugins/handoff-native/lib/thresholds.mjs'

const parent=resolve(process.env.HANDOFF_TEST_BASE||tmpdir())
const home=mkdtempSync(join(parent,'handoff-unit-'))
process.env.CODEX_HOME=home
delete process.env.PLUGIN_DATA
const {config,updateConfig,windowFor,defaults,stateFile,root,read,save}=await import('../../plugins/handoff-native/lib/storage.mjs')
const {advance,handle,initial,report,threadOf}=await import('../../plugins/handoff-native/lib/meter.mjs')
const {watch,eligible}=await import('../scheduler.mjs')
const control=fileURLToPath(new URL('../../plugins/handoff-native/control.mjs',import.meta.url))
const event=(turn_id='t1',tokens=300)=>({hook_event_name:'PostModelRequest',session_id:'root',turn_id,model:'test',status:'completed',token_usage:{input_tokens:tokens}})
const stop={hook_event_name:'Stop',session_id:'root',turn_id:'t1',last_assistant_message:'PRIVATE_TEXT'}
function cli(args, input='', id='main', good=true) {
  const p=spawnSync(process.execPath,[control,...args],{cwd:home,input,encoding:'utf8',env:{...process.env,CODEX_THREAD_ID:id},windowsHide:true})
  assert.equal(p.status,good?0:1,p.stderr)
  if(good) return JSON.parse(p.stdout)
}
after(()=>{if(dirname(home)===parent) rmSync(home,{recursive:true,force:true})})

test('bundled threshold logic and defaults stay aligned with the upstream DSH implementation',()=>{
  const d=normalizeConfig({})
  for(const [k,v] of Object.entries(defaults)) assert.equal(d[k],v)
  const original=readFileSync(new URL('../../native-compaction.js',import.meta.url),'utf8').replaceAll('\r','')
  const local=readFileSync(new URL('../../plugins/handoff-native/lib/thresholds.mjs',import.meta.url),'utf8').replaceAll('\r','')
  assert.ok(original.includes(local.slice(local.indexOf('export function')).trim()))
})
for (const [reason,field,limit] of [['turn','turn',85],['step','step',94],['context','lastInputTokens',900]]) {
  test('exact threshold, off and pending: '+reason,()=>{
    const s={...initial(),contextWindow:1000,[field]:limit-1}
    assert.equal(nativeDue(s,defaults),false)
    s[field]++
    assert.equal(nativeThresholds(s,defaults)[reason],true)
    assert.equal(nativeDue(s,defaults),true)
    assert.equal(nativeDue(s,{...defaults,nativeCompactionEnabled:false}),false)
    assert.equal(nativeDue({...s,nativePending:'ongoing'},defaults),false)
  })
}
test('count completed model steps within a turn, skip cancelled requests and tool events',()=>{
  let s=initial()
  for(const e of [event(),event(),{...event(),status:'cancelled'},{...event(),status:'failed'},
    {hook_event_name:'PostToolUse'},event('t2')]) s=advance(s,e,1000)
  assert.deepEqual([s.turn,s.step],[2,3])
  assert.equal(report(s).contextPercent,30)
  assert.equal(advance(s,{hook_event_name:'PreCompact'}),s)
})
test('PostCompact resets once per delivered commit and does not count a continuing turn twice',()=>{
  const before=advance(initial(),event(),1000)
  const s=advance(before,{hook_event_name:'PostCompact',trigger:'auto',turn_id:'t1'})
  assert.deepEqual([s.turn,s.step,s.compactions,s.lastInputTokens],[0,0,1,null])
  const next=advance(s,event(),1000)
  assert.deepEqual([next.turn,next.step],[0,1])
  assert.equal(advance(next,event('t2'),1000).turn,1)
})
test('separate root and child threads, unrecognized or missing window stays unknown',()=>{
  const file=join(home,'config.toml'), catalog=join(home,'catalog.json')
  writeFileSync(catalog,JSON.stringify({models:[{slug:'test',context_window:80000,effective_context_window_percent:95}]}))
  writeFileSync(file,'model_catalog_json = '+JSON.stringify(catalog)+'\n[other]\nmodel_context_window = 42')
  assert.equal(windowFor('test'),76000)
  assert.equal(windowFor('other'),null)
  writeFileSync(file,'model_context_window = 10_000')
  assert.equal(windowFor('test'),10000)
  handle(event());handle({...event(),agent_id:'child',agent_type:'tester'})
  handle({...event(),agent_id:'child',agent_type:'tester'})
  assert.equal(read(stateFile('child')).step,2)
  assert.equal(read(stateFile('root')).step,1)
  assert.equal(report(advance(initial(),event(),null)).contextPercent,null)
  const uuid='01234567-1234-5678-90ab-0123456789ab'
  assert.equal(threadOf({...event(),transcript_path:'rollout-X-'+uuid+'.jsonl'}),uuid)
  assert.throws(()=>stateFile('../../escape'))
})
test('a child reaching 94 steps and compacting leaves the parent and sibling unchanged',()=>{
  const parent='parent-thread', child='target-child', sibling='sibling-child'
  const request={...event('parent-turn'),session_id:parent}
  handle(request)
  handle({...request,agent_id:sibling,turn_id:'sibling-turn'})
  const untouched=[parent,sibling].map(id=>read(stateFile(id)))
  save(stateFile(child),{...initial(),turn:1,step:93,lastTurn:'child-turn'})
  handle({...request,agent_id:child,turn_id:'child-turn'})
  const due=report(read(stateFile(child)))
  assert.equal(due.step,94)
  assert.equal(due.thresholds.step,true)
  assert.equal(due.due,true)
  handle({hook_event_name:'PostCompact',session_id:parent,agent_id:child,turn_id:'child-turn',trigger:'auto'})
  const reset=report(read(stateFile(child)))
  assert.deepEqual([reset.turn,reset.step,reset.compactions,reset.due],[0,0,1,false])
  assert.deepEqual([parent,sibling].map(id=>read(stateFile(id))),untouched)
})
test('Stop warns once, never blocks and stores no conversation text',()=>{
  updateConfig({nativeTurnsSoft:1})
  const warning=handle(stop)
  assert.deepEqual(Object.keys(warning),['systemMessage'])
  assert.equal(handle(stop),undefined)
  assert.doesNotMatch(readFileSync(stateFile('root'),'utf8'),/PRIVATE_TEXT/)
  assert.equal(handle({...stop,session_id:'child'},true),undefined)
  assert.ok(!existsSync(join(root,'handoffs')))
})
test('settings persist, invalid set cannot replace an existing value',()=>{
  assert.equal(cli(['off']).nativeCompactionEnabled,false)
  assert.equal(cli(['status']).observed,false)
  cli(['set','3','4','60']); cli(['set','0','1','100'],'','main',false)
  assert.equal(config().nativeTurnsSoft,3)
  assert.equal(config().nativeContextSoft,.6)
  assert.equal(cli(['on']).nativeCompactionEnabled,true)
  updateConfig({...defaults})
})
test('manual preview freezes text, rejects cross-session access, consumes confirmation only once',()=>{
  const draft=cli(['preview'],'待继续的工作')
  assert.equal(draft.sent,false)
  assert.ok(!readdirSync(join(root,'handoffs')).some(f=>f.endsWith('.md')))
  cli(['template','新文案 {turn}'])
  cli(['confirm',draft.id],'','other',false)
  const out=cli(['confirm',draft.id])
  assert.equal(out.prompt,draft.prompt)
  assert.equal(out.sent,false)
  assert.equal(readFileSync(out.document,'utf8'),draft.prompt+'\n')
  cli(['confirm',draft.id],'','main',false)
})
test('cancellation and expiry leave no sendable document',()=>{
  const draft=cli(['preview'],'new')
  assert.match(draft.prompt,/新文案/)
  assert.equal(cli(['cancel',draft.id]).status,'cancelled')
  cli(['confirm',draft.id],'','main',false)
  const stale=cli(['preview'],'expired')
  save(join(root,'handoffs','pending-'+stale.id+'.json'),{...stale,expiresAt:0})
  cli(['confirm',stale.id],'','main',false)
  assert.ok(!existsSync(join(root,'handoffs','handoff-'+stale.id+'.md')))
  cli(['preview'],'','main',false)
})
test('both five new steps and thirty seconds are required after an attempt',()=>{
  const s={...initial(),step:99,lastAttempt:{step:94,time:1000}}
  assert.equal(eligible(s,defaults,30999),false)
  assert.equal(eligible({...s,step:98},defaults,31000),false)
  assert.equal(eligible(s,defaults,31000),true)
})
for(const mode of ['ok','busy','new-turn','cancelled','queued','mismatch','disabled','failed','child']) {
  test('idle scheduler: '+mode,async()=>{
    const client=new EventEmitter(), id='case-'+mode, requests=[], errors=[]
    save(stateFile(id),{...initial(),turn:85,step:90,lastTurn:'a',updatedAt:99,stopped:mode!=='child'})
    const change=type=>client.emit('thread/status/changed',{threadId:id,status:{type}})
    client.rpc=async (key,{threadId})=>{
      assert.equal(threadId,id)
      if(key==='thread/turns/list') return {data:[{id:mode==='mismatch'?'b':'a',status:mode==='cancelled'?'interrupted':'completed'}]}
      if(key==='thread/queue/list') {
        if(mode==='new-turn') change('active')
        if(mode==='disabled') updateConfig({nativeCompactionEnabled:false})
        return {data:mode==='queued'?[{}]:[]}
      }
      if(key==='thread/read') return {thread:{id,parentThreadId:mode==='child'?'root':null,status:{type:mode==='busy'?'active':'idle'}}}
      assert.equal(key,'thread/compact/start')
      requests.push(id)
      if(mode==='failed') throw Error('provider failure')
      return {}
    }
    const dispose=watch(client,{delay:1,now:()=>98,onError:err=>errors.push(err.message)})
    try {
      change('active');change('idle');change('idle');await sleep(40)
      assert.equal(requests.length,['ok','failed','child'].includes(mode)?1:0)
      assert.equal(read(stateFile(id)).compactions,0)
      assert.equal(errors.length,mode==='failed'?1:0)
    } finally {dispose();updateConfig({...defaults})}
  })
}
