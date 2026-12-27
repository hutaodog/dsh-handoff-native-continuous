import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {desktopGuard} from '../desktop/guard.mjs'
import {defaults,guardFile} from '../../plugins/handoff-native/lib/storage.mjs'

const id='aaaaaaaa-0000-0000-0000-000000000001',other='bbbbbbbb-0000-0000-0000-000000000002'
const tick=()=>new Promise(resolve=>setImmediate(resolve))
function harness(t,mode=''){
  let state,alive=true,initial=true,compact=false,release
  const c={...defaults,nativeStepsSoft:2,relayGuardAt:0,stepContinuation:true},commands=[]
  const guard=desktopGuard(async(key,p)=>{
    assert.equal(p.threadId,id)
    if(key==='thread/read')return {thread:{id,canAcceptDirectInput:mode!=='native',ephemeral:mode==='temporary',
      parentThreadId:mode==='child'?other:null,status:!compact?{type:'active',activeFlags:mode==='approval'?['waitingOnApproval']:[]}:
      {type:mode==='active'?'active':'idle'}}}
    if(key==='thread/queue/list'){
      if(compact&&mode==='race')await new Promise(res=>{release=res})
      return {data:mode==='queue'||(compact&&mode==='newQueue')?[{}]:[],nextCursor:mode==='cursor'?'x':null}
    }
    if(key==='thread/turns/list')return {data:[{id:mode==='different'?'extra':'summary',status:'completed'},
      {id:'work',status:mode==='natural'?'completed':'interrupted'}]}
    commands.push({key,p})
    if(key==='thread/compact/start'){
      compact=true
      if(mode==='reject')throw Error('fixture')
      if(mode==='slowAck')await new Promise(res=>{release=res})
      return {}
    }
    if(key==='turn/start'&&mode==='timeout')throw Error('unknown')
    return {turn:{id:'continued'}}
  },{settings:()=>c,installed:()=>alive,lookup:()=>()=>initial?null:{step:2,lastTotal:mode==='stale'?1:2,
    lastTurn:mode==='old'?'other':'work',compactions:0,paired:mode!=='unpaired'},load:()=>null,
    store:(k,v)=>{if(k===guardFile(id))state=v}})
  initial=false
  t.after(()=>guard.close())
  const send=(key,p)=>guard.receive(key,{threadId:id,...p})
  const begin=turnId=>{
    send('thread/status/changed',{status:{type:'active',activeFlags:[]}})
    send('turn/started',{turn:{id:turnId,rootTurnId:'root',status:'inProgress'}})
  }
  const end=(turnId,status)=>{
    send('thread/status/changed',{status:{type:'idle'}})
    send('turn/completed',{turn:{id:turnId,status}})
  }
  const usage=n=>send('thread/tokenUsage/updated',{turnId:'work',tokenUsage:{total:{totalTokens:n},last:{inputTokens:20},modelContextWindow:1000}})
  async function trigger(){
    guard.clientAction(id,'turn/start',mode==='schema'?{outputSchema:{}}:{})
    begin('work')
    if(mode!=='nonuser')send('item/completed',{turnId:'work',item:{type:'userMessage',id:'prompt'}})
    await tick();usage(1);await tick()
    if(mode==='retry'){
      c.nativeStepsSoft=3;c.relayGuardAt=3
      send('error',{turnId:'work',willRetry:true,error:{message:'fixture'}})
    }
    if(mode==='tool')send('item/started',{turnId:'work',item:{id:'x',type:'commandExecution'}})
    if(mode==='final')send('item/completed',{turnId:'work',item:{id:'final',type:'agentMessage',phase:'final_answer'}})
    if(mode==='ask')send('thread/status/changed',{status:{type:'active',activeFlags:['waitingOnUserInput']}})
    if(mode==='steer')guard.clientAction(id,'turn/steer')
    if(mode==='manual')guard.clientAction(id,'thread/compact/start')
    if(mode==='disabled')c.stepContinuation=false
    if(mode==='off')c.nativeCompactionEnabled=false
    usage(2);usage(2);await tick()
  }
  async function summary(){
    end('work',mode==='finished'?'completed':'interrupted');begin('summary')
    const item={type:'contextCompaction',id:'compact-1'}
    send('item/started',{turnId:'summary',item})
    if(mode==='stop')guard.clientAction(id,'turn/interrupt')
    if(mode==='user')guard.clientAction(id,'turn/start',{})
    if(mode==='queueChanged')send('thread/queue/changed',{})
    if(mode==='disconnect')guard.close()
    if(mode==='uninstall')alive=false
    if(mode==='changed')c.stepContinuation=false
    if(mode!=='missing')send('item/completed',{turnId:'summary',item:mode==='wrongItem'?{...item,id:'other'}:item})
    end('summary',mode==='failed'?'failed':'completed');await tick()
  }
  return {guard,commands,trigger,summary,send,release:()=>release(),state:()=>state}
}
for(const mode of ['queue','cursor','native','temporary','child','approval','ask','tool','final','nonuser','schema','steer','manual','disabled','off','stale','old','unpaired']){
  test('do not supersede a working turn: '+mode,async t=>{
    const h=harness(t,mode);await h.trigger();assert.deepEqual(h.commands,[])
  })
}
for(const mode of ['stop','user','queueChanged','newQueue','active','natural','different','uninstall','changed','disconnect','missing','wrongItem','failed','finished','reject','race']){
  test('do not continue without conclusive ownership: '+mode,async t=>{
    const h=harness(t,mode);await h.trigger();await h.summary()
    if(mode==='race'){h.guard.clientAction(id,'turn/interrupt');h.release();await tick()}
    assert.deepEqual(h.commands.map(x=>x.key),['thread/compact/start'])
  })
}
for(const mode of ['normal','slowAck','timeout','retry'])test('only one empty same-thread continuation: '+mode,async t=>{
  const h=harness(t,mode);await h.trigger();await h.summary()
  if(mode==='slowAck'){assert.equal(h.commands.length,1);h.release();await tick()}
  h.send('thread/status/changed',{status:{type:'idle'}});await tick()
  assert.deepEqual(h.commands,[{key:'thread/compact/start',p:{threadId:id}},
    {key:'turn/start',p:{threadId:id,parentTurnId:'work',rootTurnId:'root',input:[]}}])
  assert.equal(h.state().compactions,1)
})
test('hydrate a restored thread in the background during work, with no double counting',async t=>{
  let n=0,state
  const guard=desktopGuard(()=>{throw Error('no actions')},{installed:()=>true,settings:()=>defaults,
    lookup:()=>()=>++n<6?false:{step:70,turn:9,compactions:5,compactedAt:12,lastTotal:81,lastTurn:'work',updatedAt:99},
    load:k=>k===guardFile(id)?{retries:1,compactions:5,updatedAt:44}:null,store:(k,v)=>{state=v}})
  t.after(()=>guard.close())
  guard.receive('thread/started',{thread:{id,canAcceptDirectInput:true}})
  assert.equal(state.phase,'syncing')
  guard.receive('turn/started',{threadId:id,turn:{id:'work'}})
  guard.receive('error',{threadId:id,turnId:'work',willRetry:true})
  for(let i=0;i<50&&state.phase==='syncing';i++)await wait(6)
  guard.receive('thread/tokenUsage/updated',{threadId:id,turnId:'work',tokenUsage:{total:{totalTokens:81},last:{inputTokens:10}}})
  assert.deepEqual([state.step,state.turn,state.compactions,state.retries],[70,9,5,2]);assert.equal(n,6)
})
