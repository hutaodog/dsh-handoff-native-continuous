// A checkpoint belongs to one live desktop connection. Never restore an intent
// from disk. Codex replaces the working turn with a separate compaction turn.
// Only the observed interruption -> summary commit -> idle sequence may start
// a continuation, with empty input and no permission or model overrides.
import {relayDue} from '../../plugins/handoff-native/lib/storage.mjs'

const valid=id=>typeof id==='string'&&/^[a-z0-9_-]{1,120}$/i.test(id)
const clean=q=>Array.isArray(q?.data)&&!q.data.length&&!q.nextCursor
const root=(t,id)=>t?.id===id&&t.canAcceptDirectInput===true&&t.ephemeral===false&&!t.parentThreadId&&!t.attachedToThreadId
const tools=new Set(['commandExecution','fileChange','mcpToolCall','dynamicToolCall','collabAgentToolCall','webSearch','imageGeneration'])
const enabled=c=>c.nativeCompactionEnabled===true&&c.stepContinuation===true
const reached=(s,c)=>s.step>=c.nativeStepsSoft||relayDue(s,c)

export function checkpoints({rpc,installed,settings,live,publish,clock}){
  function disarm(r){
    r.work=null;r.autoId=null;r.preparing=null
  }
  function cancel(r,phase){
    disarm(r)
    const b=r.cut
    if(!b)return
    clearTimeout(b.timer);r.cut=null;r.pending=false
    if(phase&&live(r))publish(r,phase)
  }
  function start(r,turn){
    const auto=r.autoId===turn?.id
    disarm(r)
    if(!valid(turn?.id)||r.pending||r.compacting||r.cut||!enabled(settings())||!installed()||r.direct===false)return
    const w=r.work={id:turn.id,root:valid(turn.rootTurnId)?turn.rootTurnId:turn.id,
      user:auto,approved:false,open:new Set()}
    prepare(r,w)
  }
  // Check capability and queue before the boundary. Later queue/steer/stop
  // events invalidate this arm synchronously, before forwarding client input.
  async function prepare(r,w){
    if(r.preparing||!w||w!==r.work)return
    r.preparing=w
    try{
      const [info,q]=await Promise.all([rpc('thread/read',{threadId:r.id,includeTurns:false}),
        rpc('thread/queue/list',{threadId:r.id,limit:1})])
      if(!live(r)||r.work!==w||!r.active||r.turnId!==w.id)return
      const t=info?.thread
      if(t?.id===r.id&&t.canAcceptDirectInput===false)r.direct=false
      if(!root(t,r.id)||t.status?.type!=='active'||t.status.activeFlags?.length!==0||!clean(q))return disarm(r)
      r.direct=true;w.approved=true
    }catch{if(r.work===w)disarm(r)}
    finally{if(r.preparing===w)r.preparing=null}
  }
  function item(r,method,p){
    const w=r.work,i=p.item
    if(!w||!i||p.turnId!==w.id)return
    if(i.type==='userMessage'&&method==='item/completed'){
      if(w.user)return disarm(r)
      w.user=true
    }
    if(i.type==='agentMessage'&&(i.phase==='final_answer'||i.questions?.length)||
       i.type==='enteredReviewMode'||i.type==='contextCompaction'||i.status==='declined')return disarm(r)
    if(tools.has(i.type)){
      if(!i.id)return disarm(r)
      if(method==='item/started')w.open.add(i.id)
      else w.open.delete(i.id)
    }
  }
  // No timers or delayed RPC callbacks may initiate a checkpoint. The current
  // usage event must match the complete persisted step, including tool results.
  function usage(r,c){
    const w=r.work,s=r.s
    if(!w||!w.user||!w.approved||r.preparing||!enabled(c)||r.turnId!==w.id||!r.active||r.pending||r.cut||
      r.interrupted||r.compacting||r.failure||r.systemError||w.open.size||r.syncing||r.direct!==true)return false
    if(!reached(s,c)){
      if(reached({...s,step:s.step+1},c)){r.scan();prepare(r,w)}
      return false
    }
    if(s.lastAttempt&&(clock()-s.lastAttempt.time<30000||s.step<s.lastAttempt.step+5))return false
    if(s.contextWindow>0&&s.lastInputTokens>=s.contextWindow*c.nativeContextSoft)return false
    const snap=r.scan(true)
    if(!snap?.paired||snap.lastTotal!==s.lastTotal||snap.lastTurn!==w.id||snap.step!==s.step||
       snap.compactions!==s.compactions||!installed())return false
    const b=r.cut={source:w.id,root:w.root,ack:false,interrupted:false,summary:null,item:null,committed:false,done:false}
    disarm(r)
    s.lastAttempt={step:s.step,time:clock()};r.pending=true
    b.timer=setTimeout(()=>fail(r,b),180000);b.timer.unref()
    // Request immediately at the verified tool boundary. The native call
    // supersedes the previous turn without inserting a user cancellation text.
    try{
      Promise.resolve(rpc('thread/compact/start',{threadId:r.id})).then(()=>{
        if(live(r)&&r.cut===b){b.ack=true;resume(r,b)}
      },()=>fail(r,b))
      publish(r,'requested')
    }catch{fail(r,b)}
    return true
  }
  function fail(r,b){
    if(!live(r)||r.cut!==b)return
    r.pending=false;r.interrupted=true
    cancel(r,'unconfirmed')
  }
  // Return true only for an event entirely handled here. Other notifications
  // must still update the normal compaction meter and reach the desktop.
  function observe(r,method,p){
    const b=r.cut
    if(method==='thread/queue/changed'||method==='thread/status/changed'&&p.status?.activeFlags?.length){
      cancel(r,'unconfirmed');return false
    }
    if(method==='item/started'||method==='item/completed')item(r,method,p)
    if(!b)return false
    if(method==='turn/completed'&&p.turn?.id===b.source&&!b.interrupted){
      if(p.turn.status!=='interrupted'){fail(r,b);return false}
      b.interrupted=true;r.active=false;r.completed=false;r.interrupted=true
      return true
    }
    if(method==='turn/started'){
      if(!b.interrupted||b.summary||!valid(p.turn?.id)||b.source===p.turn.id){fail(r,b);return false}
      b.summary=p.turn.id
    }else if(method==='item/started'||method==='item/completed'){
      if(p.turnId!==b.summary||!b.summary||p.item?.type!=='contextCompaction'||!p.item.id){fail(r,b);return false}
      if(method==='item/started')b.item=p.item.id
      else if(b.item===p.item.id)b.committed=true
      else fail(r,b)
    }else if(method==='turn/completed'){
      if(!b.summary||p.turn?.id!==b.summary||p.turn.status!=='completed'||!b.committed||!r.committed){fail(r,b);return false}
      b.done=true
    }else if(method==='error'&&!p.willRetry){fail(r,b)}
    return false
  }
  async function resume(r,b=r.cut){
    if(!b||b!==r.cut||!b.done||!b.ack||r.active||b.checking||!live(r))return
    b.checking=true
    const current=()=>live(r)&&r.cut===b&&!r.active&&!r.pending&&!r.compacting&&r.committed&&
      r.turnId===b.summary&&!r.interrupted&&enabled(settings())&&installed()
    try{
      if(!current())return fail(r,b)
      publish(r,'resuming')
      const id=r.id
      const [history,q,info]=await Promise.all([
        rpc('thread/turns/list',{threadId:id,itemsView:'notLoaded',limit:2,sortDirection:'desc'}),
        rpc('thread/queue/list',{threadId:id,limit:1}),rpc('thread/read',{threadId:id,includeTurns:false})])
      const [last,prior]=history?.data??[]
      if(!current()||!clean(q)||!root(info?.thread,id)||info.thread.status?.type!=='idle'||
        last?.id!==b.summary||last.status!=='completed'||prior?.id!==b.source||prior.status!=='interrupted')return fail(r,b)
      // Consume once before dispatch. Never replay a timeout or a disconnected
      // operation. An empty native turn consumes the newly committed summary.
      cancel(r)
      const token=r.delivery={}
      try{
        const answer=await rpc('turn/start',{threadId:id,input:[],parentTurnId:b.source,rootTurnId:b.root})
        if(!live(r)||r.delivery!==token)return
        if(!valid(answer?.turn?.id))throw Error('unknown continuation')
        if(r.active&&r.turnId===answer.turn.id&&r.work)r.work.user=true
        else if(!r.active)r.autoId=answer.turn.id
      }catch{if(live(r)&&r.delivery===token&&!r.active)publish(r,'unconfirmed')}
      finally{if(r.delivery===token)r.delivery=null}
    }catch{fail(r,b)}
  }
  return {start,usage,observe,resume,cancel(r){r.delivery=null;cancel(r,'unconfirmed')},drop(r){r.delivery=null;cancel(r)}}
}
