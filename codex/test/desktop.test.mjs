import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {desktopGuard} from '../desktop/guard.mjs'
import {transport} from '../desktop/server.mjs'
import {defaults,guardFile,relayLimit,validate} from '../../plugins/handoff-native/lib/storage.mjs'
import {snapshot,preferences,RolloutMeter} from '../statusbar/meter-reader.mjs'

const main='aaaaaaaa-0000-0000-0000-000000000001',child='bbbbbbbb-0000-0000-0000-000000000002'
function harness(t,mode='',extra={}){
  const files=new Map(),calls=[],c={...defaults,relayGuardAt:1},last=new Map()
  const g=desktopGuard(async(method,{threadId:id})=>{
    if(method==='thread/turns/list')return {data:[{id:mode==='different'?'new':last.get(id),status:'completed'}]}
    if(method==='thread/queue/list'){
      if(mode==='new')g.clientAction(id)
      if(mode==='off')c.nativeCompactionEnabled=false
      return {data:mode==='queue'?[{}]:[],nextCursor:mode==='cursor'?'x':null}
    }
    if(method==='thread/read')return {thread:{id,status:{type:mode==='busy'?'active':'idle'},
      ephemeral:mode==='ephemeral',canAcceptDirectInput:mode!=='v2',parentThreadId:id===child?main:null}}
    assert.equal(method,'thread/compact/start');calls.push(id)
    if(mode==='failure')throw Error('fixture')
    return {}
  },{delay:2,installed:()=>true,lookup:()=>()=>null,settings:()=>c,store:(k,v)=>files.set(k,v),load:k=>files.get(k),...extra})
  t.after(()=>g.close())
  const send=(id,key,p)=>g.receive(key,{threadId:id,...p})
  const active=(id=main,turn='a')=>{
    last.set(id,turn)
    send(id,'thread/status/changed',{status:{type:'active'}})
    send(id,'turn/started',{turn:{id:turn}})
  }
  const usage=(total,id=main)=>send(id,'thread/tokenUsage/updated',{turnId:last.get(id),tokenUsage:{total:{totalTokens:total},last:{inputTokens:10},modelContextWindow:1000}})
  const idle=(id=main,status='completed')=>{
    send(id,'thread/status/changed',{status:{type:'idle'}})
    send(id,'turn/completed',{turn:{id:last.get(id),status}})
  }
  return {g,c,send,active,usage,idle,calls,state:(id=main)=>files.get(guardFile(id))}
}

test('default reserve triggers at 80 observed attempts, never mid-turn or on duplicate usage',async t=>{
  assert.equal(relayLimit(defaults),80)
  for(const relayGuardAt of [-1,1.5,1000001])assert.throws(()=>validate({...defaults,relayGuardAt}))
  const {c,send,active,usage,idle,calls,state}=harness(t)
  delete c.relayGuardAt;active()
  for(let n=1;n<=79;n++){usage(n);usage(n)}
  assert.equal(state().step,79);assert.equal(state().phase,'ready')
  send(main,'error',{willRetry:true,turnId:'a',error:{message:'not persisted'}})
  assert.equal(state().retries,1);assert.equal(state().phase,'waiting')
  await wait(24);assert.deepEqual(calls,[])
  idle();idle();await wait(32);assert.deepEqual(calls,[main])
  assert.equal(state().step,79);assert.equal(state().phase,'requested')
  assert.doesNotMatch(JSON.stringify(state()),/not persisted/)
  for(let n=0;n<2;n++)send(main,'item/completed',{item:{type:'contextCompaction',id:'event'}})
  assert.deepEqual([state().step,state().turn,state().retries,state().compactions],[0,0,0,1])
})
for(const mode of ['new','busy','queue','cursor','different','off','ephemeral','interrupted','close','stopped','v2','failure']){
  test('desktop idle checks '+mode,async t=>{
    const {g,send,active,usage,idle,calls,state}=harness(t,mode)
    active(child);usage(200,child);idle(child,mode==='interrupted'?mode:'completed')
    if(mode==='close')send(child,'thread/closed',{})
    if(mode==='stopped')g.close()
    await wait(40)
    assert.deepEqual(calls,mode==='failure'?[child]:[])
    assert.equal(state(child).step,1)
    if(mode==='v2')assert.equal(state(child).phase,'native')
    if(mode==='failure'){
      assert.equal(state(child).phase,'failed');idle(child);await wait(30);assert.equal(calls.length,1)
    }
  })
}
// A V2 child may natively compact before the first thread/read.
test('native-only child stays labeled after first-turn automatic compaction',async t=>{
  const {send,active,usage,idle,calls,state}=harness(t,'v2')
  active(child);usage(34,child)
  send(child,'item/started',{item:{type:'contextCompaction',id:'native'}})
  send(child,'item/completed',{item:{type:'contextCompaction',id:'native'}})
  idle(child);await wait(45)
  assert.equal(state(child).phase,'native');assert.equal(state(child).compactions,1);assert.deepEqual(calls,[])
})
test('separate parent and child state, manual compaction, no repeat on stale usage',async t=>{
  const {c,send,active,usage,idle,calls,state}=harness(t)
  c.relayGuardAt=2;active();usage(10);active(child);usage(33,child);usage(44,child);idle(child);idle()
  await wait(40);assert.deepEqual(calls,[child])
  send(child,'item/completed',{item:{id:'native',type:'contextCompaction'}})
  assert.equal(state(child).step,0);assert.equal(state().step,1)
  active(child,'next');usage(44,child);usage(55,child);idle(child);await wait(25)
  assert.equal(state(child).step,1);assert.deepEqual(calls,[child])
})
test('restore retries after a previous compaction, do not add matching history and live counts',async t=>{
  let done=false
  const prev={updatedAt:105,retries:2,compactions:3}
  const {c,active,usage,idle,calls,state}=harness(t,'',{
    load:f=>f===guardFile(main)?prev:null,lookup:()=>()=>({compactions:3,step:done?78:77,turn:5,lastTurn:'a',lastTotal:done?55:44,compactedAt:70,updatedAt:100})
  })
  c.relayGuardAt=80;active();usage(44);usage(55);done=true;idle();await wait(30)
  assert.deepEqual([state().step,state().retries,state().compactions],[78,2,3]);assert.deepEqual(calls,[main])
})
test('transport preserves client input, approvals and errors, handshake requires a matching reply',()=>{
  const out=[],saved=[]
  const p=transport(s=>out.push(s),{installed:()=>true,store:(k,v)=>saved.push(v)})
  try{
    const hello=JSON.stringify({id:'client',method:'initialize',params:{}})
    p.fromApp(hello);assert.equal(p.fromServer('{"id":0,"result":{}}'),true);assert.equal(saved.length,0)
    assert.equal(p.fromServer('{"id":"client","result":{}}'),true);assert.equal(saved.length,1)
    assert.equal(p.fromServer('{"method":"item/commandExecution/requestApproval","id":3}'),true)
    const answer='{"id":3,"result":{"decision":"decline"}}'
    p.fromApp(answer);assert.deepEqual(out,[hello,answer]);assert.equal(p.fromServer('invalid'),true)
    assert.equal(p.fromServer('{"id":4,"error":{"message":"failure"}}'),true)
  }finally{p.close()}
})
test('status bar shows an active guard only when its counters are current',()=>{
  const m=new RolloutMeter();m.seen=true;m.compactions=1;m.step=79;m.compactedAt=11
  const guard={phase:'waiting',updatedAt:12,compactions:1,turn:4,step:79,retries:1}
  const sample=snapshot(m,null,preferences(defaults),guard)
  assert.deepEqual([sample.source,sample.phase,sample.level],['desktop','waiting',2])
  assert.equal(snapshot(m,null,preferences(defaults),{...guard,updatedAt:5}).source,'estimate')
  assert.equal(snapshot(m,null,preferences({...defaults,relayGuardAt:0}),guard).level,1)
})
