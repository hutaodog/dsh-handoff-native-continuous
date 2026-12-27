// Only schedule on this desktop's own app server. No second owner, approval,
// chat replay or synthetic input. Step continuation is explicitly opt-in.
import {checkpoints} from './checkpoint.mjs'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {config,guardFile,heartbeatFile,read,root,save,stateFile,relayDue} from '../../plugins/handoff-native/lib/storage.mjs'
import {nativeDue} from '../../plugins/handoff-native/lib/thresholds.mjs'
import {RolloutMeter,transcript} from '../statusbar/meter-reader.mjs'

const validId=x=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x)
const count=n=>Number.isSafeInteger(n)&&n>=0
const limitError=e=>e?.code==='session_turn_limit_exceeded'||/\bsession_turn_limit_exceeded\b/.test(e?.message??'')
const due=(s,c)=>c.nativeCompactionEnabled && (s.limit || (s.step>0&&(relayDue(s,c)||nativeDue(s,c))))
const enabledFile=fileURLToPath(new URL('../../enabled',import.meta.url))
const allowed=()=>existsSync(join(root,'install.json'))&&(!process.env.HANDOFF_DESKTOP_PARENT||existsSync(enabledFile))
function empty(){return {step:0,turn:0,retries:0,compactions:0,lastInputTokens:null,contextWindow:null,
  lastTurn:null,lastTotal:null,limit:false,phase:'ready',lastAttempt:null,updatedAt:0}}

// Read usage events and tool-pair metadata. One bounded pass per tick keeps large rollouts
// from monopolizing the desktop pipe. Never act on a partially scanned file.
export function history(id){
  const m=new RolloutMeter()
  let path=null
  return (fast=false)=>{
    // Resolve the active path before the threshold. Avoid opening the SQLite
    // index between a usage notification and the next model dispatch.
    if(!fast||!path)path=transcript(id)
    if(!path)return null
    if(!m.poll(path,4*1024*1024))return false
    if(!m.seen)return null
    return {step:m.step,turn:m.turn,compactions:m.compactions,lastTurn:m.countedId,
      lastTotal:m.lastTotal,lastInputTokens:m.tokens,contextWindow:m.window,updatedAt:m.updated,
      compactedAt:m.compactedAt,paired:!m.used&&m.boundaryTotal!=null&&m.boundaryTotal===m.lastTotal&&m.turnId===m.countedId}
  }
}
export function desktopGuard(rpc,{delay=450,clock=Date.now,lookup=history,settings=config,
  installed=allowed,store=save,load=read,run=randomUUID()}={}){
  const threads=new Map()
  let closed=false,timer
  const beat=()=>{
    if(closed)return
    if(!timer){timer=setInterval(beat,3500);timer.unref()}
    try{if(installed())store(heartbeatFile,{run,pid:process.pid,time:clock()})}catch{}
  }
  function publish(r,phase){
    const s=r.s
    if(phase)s.phase=r.direct===false&&['ready','waiting'].includes(phase)?'native':phase
    try{store(guardFile(r.id),{...s,phase:r.syncing?'syncing':s.phase,stepReady:!r.syncing&&r.direct!==false&&!r.child,run,updatedAt:clock()})}catch{}
  }
  const live=r=>!closed&&threads.get(r.id)===r
  const checkpoint=checkpoints({rpc,installed,settings,live,publish,clock})
  function cancel(r){clearTimeout(r.timer);r.serial++}
  function drop(id){const r=threads.get(id);if(r){cancel(r);checkpoint.drop(r);clearTimeout(r.syncTimer);clearTimeout(r.timeout);threads.delete(id)}}
  function sync(r){
    const scan=r.scan()
    if(scan===false)return false
    if(!scan)return true
    const {paired,...data}=scan
    const s=r.s
    if(data.compactions>s.compactions){
      const live=!r.seeded?{retries:s.retries,limit:s.limit}:{}
      Object.assign(s,empty(),data,live,{lastCompactAt:data.compactedAt});r.resetAt=data.compactedAt
    }else if(data.compactions===s.compactions && data.step>=s.step && data.updatedAt>=r.resetAt){
      Object.assign(s,data)
    }
    if(!r.seeded){
      r.seeded=true
      const prev=r.previous;r.previous=null
      if(prev && prev.compactions===s.compactions && prev.updatedAt>=data.compactedAt){
        if(count(prev.retries))s.retries+=prev.retries
        if(count(prev.lastAttempt?.time)&&count(prev.lastAttempt?.step))s.lastAttempt=prev.lastAttempt
      }
    }
    const hook=load(stateFile(r.id))
    if(hook?.lastTurn===s.lastTurn&&hook?.updatedAt>=data.compactedAt&&count(hook?.retries)){
      s.retries=Math.max(s.retries,hook.retries)
    }
    return true
  }
  function hydrate(r){
    if(!live(r))return
    try{
      if(!sync(r)){
        r.syncing=true
        r.syncTimer=setTimeout(()=>hydrate(r),5);r.syncTimer.unref();return
      }
      if(r.syncing){r.syncing=false;publish(r)}
    }catch{r.syncing=false}
  }
  function get(id){
    if(threads.has(id))return threads.get(id)
    if(threads.size>=96){
      const old=[...threads.values()].find(x=>!x.active&&!x.pending&&!x.checking&&!x.cut&&!x.delivery)
      if(!old)return null
      drop(old.id)
    }
    const r={id,s:empty(),active:false,serial:0,scan:lookup(id),resetAt:0}
    threads.set(id,r)
    try{r.previous=load(guardFile(id));hydrate(r)}catch{}
    return r
  }
  function commit(r,itemId){
    if(!itemId||r.lastCommit===itemId)return
    r.lastCommit=itemId
    r.previous=null;r.seeded=true
    clearTimeout(r.timeout);r.pending=false;r.compacting=false;r.committed=true
    const s=r.s
    r.resetAt=clock()
    Object.assign(s,empty(),{lastTotal:s.lastTotal,lastTurn:r.turnId,compactions:s.compactions+1,lastCompactAt:r.resetAt,compactedAt:r.resetAt})
    publish(r,r.cut?'resuming':'ready')
  }
  function schedule(r,wait=delay){
    if(r.cut||r.delivery)return
    // A child may complete native compaction before its first idle event.
    // Still identify its capabilities, without scheduling another compaction.
    if(r.active||!r.sawActive||r.pending||r.committed&&r.direct!==undefined||r.interrupted||r.compacting)return
    cancel(r)
    const epoch=r.serial
    r.timer=setTimeout(()=>check(r,epoch),wait);r.timer.unref()
  }
  async function check(r,epoch){
    const id=r.id,s=r.s
    const valid=()=>!closed && threads.get(id)===r && epoch===r.serial && !r.active && !r.pending && !r.compacting && !r.interrupted
    if(!valid())return
    r.checking=true
    try{
      if(!installed()||!settings().nativeCompactionEnabled){publish(r,'off');return}
      if(!sync(r)){schedule(r,60);return}
      if(r.direct===undefined&&(r.committed||!due(s,settings()))){
        const info=await rpc('thread/read',{threadId:id,includeTurns:false})
        if(!valid())return
        if(info?.thread?.id===id)r.direct=info.thread.canAcceptDirectInput!==false
      }
      if(r.committed||r.direct===false||!due(s,settings())){publish(r,'ready');return}
      if(s.lastAttempt && (clock()-s.lastAttempt.time<30000 || s.step<s.lastAttempt.step+5)){
        publish(r,'failed');return
      }
      const {data}=await rpc('thread/turns/list',{threadId:id,itemsView:'notLoaded',limit:1,sortDirection:'desc'})
      if(!valid())return
      const last=data?.[0]
      const recover=s.limit&&r.failedTurn===last?.id&&last?.status==='failed'&&limitError(last.error)
      if(!last||last.id!==(r.turnId??s.lastTurn)||(!recover&&last.status!=='completed')||
          (!recover&&s.lastTurn!==last.id)){publish(r,'waiting');return}
      const q=await rpc('thread/queue/list',{threadId:id,limit:1})
      if(!valid())return
      if(q.data?.length!==0||q.nextCursor){publish(r,'waiting');return}
      const {thread}=await rpc('thread/read',{threadId:id,includeTurns:false})
      if(!valid())return
      if(thread?.id===id&&thread.canAcceptDirectInput===false){r.direct=false;publish(r,'native');return}
      const inactive=thread?.status?.type==='idle'||(recover&&thread?.status?.type==='systemError')
      if(thread?.id!==id||!inactive||thread.ephemeral||
          (!thread.parentThreadId&&!r.completed&&!recover)||!installed()||!due(s,settings())){
        publish(r,'waiting');return
      }
      s.lastAttempt={step:s.step,time:clock()};r.pending=true
      publish(r,'requested')
      // Never reset from a successful RPC response. Only a committed item or
      // a persisted compaction is authoritative. A timeout blocks repeats.
      r.timeout=setTimeout(()=>{if(r.pending){r.pending=false;publish(r,'failed')}},180000);r.timeout.unref()
      await rpc('thread/compact/start',{threadId:id})
    }catch{
      if(threads.get(id)===r&&(r.pending||valid())){clearTimeout(r.timeout);r.pending=false;publish(r,'failed')}
    }finally{r.checking=false}
  }
  function receive(method,p){
    if(closed)return
    const id=method==='thread/started'?p?.thread?.id:p?.threadId
    if(!validId(id))return
    if(method==='thread/started'){
      const r=get(id)
      if(!r)return
      r.child=!!p.thread.parentThreadId
      if(typeof p.thread.canAcceptDirectInput==='boolean')r.direct=p.thread.canAcceptDirectInput
      if(!r.active&&!r.pending&&!r.sawActive)publish(r,settings().nativeCompactionEnabled&&installed()?'ready':'off')
      return
    }
    if(['thread/closed','thread/archived','thread/deleted','thread/reverted'].includes(method))return drop(id)
    if(method==='thread/status/changed'&&p.status?.type==='notLoaded')return drop(id)
    const active=method==='thread/status/changed'&&p.status?.type==='active'
    const r=active||method==='turn/started'?get(id):threads.get(id)
    if(!r)return
    const s=r.s
    if(checkpoint.observe(r,method,p))return
    if(active||method==='turn/started'){
      cancel(r)
      if(!r.active){
        r.active=true;r.sawActive=true;r.interrupted=false;r.completed=false;r.turnId=null;r.committed=false
        r.compacting=!!r.pending;r.failure=false;r.systemError=false;r.failedTurn=null;s.limit=false
      }
      if(method==='turn/started'){
        r.turnId=p.turn?.id
        if(!r.child&&!r.noStep)checkpoint.start(r,p.turn)
        r.noStep=false
      }
    }else if(method==='thread/status/changed'){
      // This server emits systemError BEFORE the error and failed completion.
      // Keep the record, but never schedule until a matching completion arrives.
      if(p.status?.type==='systemError'){
        cancel(r);r.systemError=true
        if(r.failedTurn){r.active=false;schedule(r)}
        return
      }
      if(p.status?.type!=='idle')return
      r.active=false;schedule(r)
    }else if(method==='thread/tokenUsage/updated'){
      if(!r.active||r.compacting||r.pending||!p.turnId||r.turnId&&r.turnId!==p.turnId)return
      const {total,last,modelContextWindow}=p.tokenUsage??{}
      if(!count(total?.totalTokens)||!count(last?.inputTokens)||!last.inputTokens||total.totalTokens===s.lastTotal)return
      r.turnId=p.turnId
      s.lastTotal=total.totalTokens;s.step++;s.turn+=Number(s.lastTurn!==p.turnId);s.lastTurn=p.turnId
      s.lastInputTokens=last.inputTokens;s.contextWindow=count(modelContextWindow)?modelContextWindow:null
      r.committed=false
      if(checkpoint.usage(r,settings()))return
    }else if(method==='error'){
      if(!r.active||r.compacting||r.pending||p.turnId&&r.turnId&&r.turnId!==p.turnId)return
      if(p.willRetry)s.retries++
      else if(!r.failure){s.retries++;r.failure=true;s.limit=limitError(p.error)}
    }else if(method==='turn/completed'){
      if(!p.turn?.id||r.turnId&&p.turn.id!==r.turnId)return
      r.turnId=p.turn.id
      if(p.turn.status==='failed'){
        r.failedTurn=p.turn.id
        if(r.systemError)r.active=false
      }
      if(r.pending||r.compacting){
        clearTimeout(r.timeout);r.pending=false;r.compacting=false;r.interrupted=true
        return publish(r,'failed')
      }
      r.completed=p.turn.status==='completed'
      s.limit=p.turn.status==='failed'&&(limitError(p.turn.error)||!!r.failure&&s.limit)
      r.interrupted=!r.completed&&!s.limit
      if(!r.completed&&!r.failure&&p.turn.status==='failed')s.retries++
      schedule(r)
    }else if(method==='item/started'&&p.item?.type==='contextCompaction'){
      cancel(r);r.compacting=true
    }else if(method==='item/completed'&&p.item?.type==='contextCompaction'){
      return commit(r,p.item.id||p.turnId)
    }else return
    if(r.cut&&r.committed){checkpoint.resume(r);return}
    const c=settings()
    publish(r,!c.nativeCompactionEnabled||!installed()?'off':r.pending||r.compacting?'requested':due(s,c)?'waiting':'ready')
  }
  return {run,beat,receive(method,p){try{receive(method,p)}catch{if(threads.has(p?.threadId))publish(threads.get(p.threadId),'failed')}},
    clientAction(id,method,p){
      const r=threads.get(id)??(method==='turn/start'&&validId(id)?get(id):null)
      if(!r)return
      cancel(r);checkpoint.cancel(r);r.interrupted=true
      if(method==='turn/start')r.noStep=!!(p?.outputSchema||p?.toolOutput||p?.parentTurnId)
    },
    close(){closed=true;clearInterval(timer);for(const id of threads.keys())drop(id)}}
}
