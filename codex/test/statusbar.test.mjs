import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,writeFileSync,appendFileSync,mkdirSync,rmSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
const dir=mkdtempSync(join(tmpdir(),'codex-bar-test-'))
process.env.CODEX_HOME=dir
delete process.env.PLUGIN_DATA
const {selectedThread,transcript,RolloutMeter,snapshot,preferences,changePreferences,makeReader}=await import('../statusbar/meter-reader.mjs')
const {config,updateConfig,stateFile,save}=await import('../../plugins/handoff-native/lib/storage.mjs')
const id='22222222-1234-1234-1234-222222222222',other='11111111-5678-5678-5678-111111111111'
const db=new DatabaseSync(join(dir,'.codex-global-state.sqlite')),index=new DatabaseSync(join(dir,'state_5.sqlite'))
db.exec('create table settings(key text,value text)');index.exec('create table threads(id text, archived integer,rollout_path text)')
const sess=join(dir,'sessions');mkdirSync(sess)
const a=join(sess,'rollout-a-'+id+'.jsonl'),b=join(sess,'rollout-b-'+other+'.jsonl')
index.prepare('INSERT INTO threads VALUES(?,0,?),(?,0,?)').run(id,a,other,b)
const ms=Date.UTC(2026,0,1)
const line=(payload,type='event_msg',t=ms)=>JSON.stringify({timestamp:new Date(t).toISOString(),ordinal:4,type,payload})+'\n'
const start=turn_id=>line({type:'task_started',turn_id})
const tokens=(total,input=40,limit=200,when=ms)=>line({type:'token_count',info:{total_token_usage:{total_tokens:total},last_token_usage:{input_tokens:input,total_tokens:input+10},model_context_window:limit}},'event_msg',when)
function route(value){
  db.exec('delete from settings')
  db.prepare('insert into settings values(?,?)').run('desktop-last-route-v1',JSON.stringify({route:value}))
}
const seed=start('first')+tokens(50)+tokens(50)+tokens(100)+start('second')+tokens(150)
writeFileSync(a,seed);writeFileSync(b,start('b')+tokens(90,80));route('/local/'+id)
after(()=>{db.close();index.close();rmSync(dir,{recursive:true,force:true})})

test('Follow the selected thread and clear all readings for unrecognized routes',()=>{
  const sample=makeReader()
  assert.equal(selectedThread(),id);assert.equal(sample().step,3)
  route('/local/'+other);assert.equal(sample().step,1);assert.equal(sample().percent,45)
  route('/new');const blank=sample();assert.equal(blank.source,'idle');assert.equal(blank.turn,undefined)
  route('/local/../bad');assert.equal(selectedThread(),null)
  route('/local/'+id+'?view=review');assert.equal(sample().turn,2)
})
test('Mapping is scope-safe and client-created routes resolve after binding',()=>{
  const k='client-new-thread:'+other;route('/local/'+k)
  assert.equal(selectedThread(),null)
  db.prepare('insert into settings values(?,?)').run('client-thread-bindings-v1',JSON.stringify({[k]:id}))
  assert.equal(selectedThread(),id)
  db.prepare('insert into settings values(?,?)').run('desktop-last-route-v1',JSON.stringify({route:'/local/'+other}))
  assert.equal(selectedThread(),null);route('/local/'+id)
})
test('Reject external paths, wrong IDs and archived data',()=>{
  const set=index.prepare('update threads set archived=?,rollout_path=? where id=?')
  const external=join(dir,'rollout-z-'+id+'.jsonl');writeFileSync(external,seed)
  for(const [archived,file] of [[0,external],[0,b],[1,a]]){set.run(archived,file,id);assert.equal(transcript(id),null)}
  set.run(0,a,id);assert.equal(transcript(id),a)
})
test('Resume duplicates, incomplete writes, long messages and truncation',()=>{
  const f=join(dir,'events');const m=new RolloutMeter()
  const fake=line({type:'message',content:tokens(999)+'x'.repeat(350000)},'response_item')
  writeFileSync(f,seed+fake+tokens(200).trimEnd())
  assert.equal(m.poll(f,230),false);assert.equal(m.poll(f),true)
  assert.deepEqual([m.turn,m.step,m.tokens,m.window],[2,3,50,200]);m.poll(f);assert.equal(m.step,3)
  appendFileSync(f,'\n');m.poll(f);assert.equal(m.step,4)
  writeFileSync(f,start('new')+tokens(10,10,null));m.poll(f);assert.equal(m.step,1);assert.equal(snapshot(m).percent,null)
})
test('large transcript exposes a boundary only after complete tool pairs and a fresh usage record',()=>{
  const f=join(dir,'big'),m=new RolloutMeter(),row=type=>line({type},'response_item')
  const pair=row('custom_tool_call')+row('custom_tool_call_output')
  writeFileSync(f,start('first')+line({type:'message',text:'x'.repeat(17*1024*1024)},'response_item')+
    row('function_call')+row('function_call_output')+pair+tokens(50))
  for(let i=0;i<4;i++){assert.equal(m.poll(f,4*1024*1024),false);assert.equal(m.boundaryTotal,null)}
  assert.equal(m.poll(f),true);assert.equal(m.boundaryTotal,50)
  appendFileSync(f,row('function_call')+pair+tokens(100));m.poll(f);assert.equal(m.boundaryTotal,null)
  appendFileSync(f,pair+row('message')+tokens(150));m.poll(f);assert.equal(m.boundaryTotal,null)
  appendFileSync(f,pair+tokens(200)+line({type:'turn_aborted'}));m.poll(f);assert.equal(m.boundaryTotal,null)
  appendFileSync(f,pair+tokens(250)+line({},'compacted'));m.poll(f);assert.equal(m.boundaryTotal,null)
  assert.equal(snapshot(m,null,preferences(),{phase:'syncing'}).source,'loading')
})
test('Only committed compaction clears counts and a continuation is not a new turn',()=>{
  const f=join(dir,'compact');const m=new RolloutMeter()
  writeFileSync(f,seed+line({type:'context_compacted'}));m.poll(f);assert.equal(m.step,3)
  appendFileSync(f,line({message:'not exported'},'compacted',ms+1)+tokens(150,0,200,ms+2));m.poll(f)
  assert.deepEqual([m.turn,m.step,m.compactions,m.tokens],[0,0,1,10]);assert.equal(snapshot(m).percent,5)
  appendFileSync(f,tokens(200)+start('new')+tokens(260));m.poll(f)
  assert.deepEqual([m.turn,m.step,m.compactions],[1,2,1])
})
test('Unknown usage stays unknown, fresh hooks take precedence and stale ones are labeled',()=>{
  const m=new RolloutMeter();assert.equal(snapshot(m).turn,null)
  const h={turn:2,step:4,compactions:1,updatedAt:ms,contextWindow:100,lastInputTokens:80}
  assert.equal(snapshot(m,h).percent,80);assert.equal(snapshot(m,h).source,'hooks')
  m.poll(a);assert.equal(snapshot(m,h).step,4);assert.equal(snapshot(m,{...h,updatedAt:ms-9000}).source,'estimate')
  save(stateFile(id),h);const sample=makeReader();assert.equal(sample().source,'hooks');assert.equal(sample().percent,25)
  route('/local/'+other);assert.equal(sample().source,'estimate');route('/local/'+id)
})
test('Warn at 80%, mark due at threshold, allow disabling extra reminders',()=>{
  const m=new RolloutMeter();m.poll(a);const p=preferences()
  for(const [turn,level] of [[67,0],[68,1],[85,2]]){m.turn=turn;assert.equal(snapshot(m,null,p).level,level)}
  assert.equal(snapshot(m,null,{...p,enabled:false}).level,0)
  m.turn=0;m.step=94;assert.equal(snapshot(m).level,2);m.step=0;m.tokens=180;assert.equal(snapshot(m).level,2)
})
test('Settings use plugin validation, preserve templates and never expose private fields',()=>{
  updateConfig({handoffPrompt:'PRIVATE_TEST_TAG'})
  const next={enabled:true,stepLimit:21,turnLimit:18,percentLimit:75.5,relayGuardAt:80,stepContinuation:true}
  assert.throws(()=>changePreferences({...next,stepContinuation:'true'}))
  assert.deepEqual(changePreferences(next),next);assert.equal(config().nativeContextSoft,.755)
  assert.equal(config().handoffPrompt,'PRIVATE_TEST_TAG');assert.throws(()=>changePreferences({...next,stepLimit:0}))
  assert.throws(()=>changePreferences({...next,enabled:'false'}));assert.throws(()=>changePreferences({...next,percentLimit:101}))
  assert.doesNotMatch(JSON.stringify(makeReader()()),/PRIVATE_TEST_TAG|rollout|thread_id/)
})
test('Line protocol, bad input and configuration save in an isolated profile',()=>{
  const path=fileURLToPath(new URL('../statusbar/worker.mjs',import.meta.url))
  const msg={action:'set',enabled:false,stepLimit:29,turnLimit:30,percentLimit:82}
  const result=spawnSync(process.execPath,[path],{input:'{}\n{\n'+JSON.stringify(msg)+'\n{}\n',encoding:'utf8',windowsHide:true})
  assert.equal(result.status,0,result.stderr)
  const items=result.stdout.trim().split('\n').map(x=>JSON.parse(x));assert.deepEqual(items.map(x=>x.source),['hooks','unavailable','saved','hooks'])
  assert.equal(items[3].turnLimit,30);assert.equal(items[3].enabled,false)
  assert.doesNotMatch(result.stdout,/PRIVATE_TEST_TAG|rollout|thread_id/);assert.equal(readFileSync(a,'utf8'),seed)
})
