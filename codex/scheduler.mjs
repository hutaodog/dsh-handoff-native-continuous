import {config,locked,read,save,stateFile,relayDue} from '../plugins/handoff-native/lib/storage.mjs'
import {nativeDue} from '../plugins/handoff-native/lib/thresholds.mjs'

export function eligible(state,c,now) {
  if (!state || !state.step || !(nativeDue(state,c)||relayDue(state,c))) return false
  const a=state.lastAttempt
  return !a || (state.step>=a.step+5 && now-a.time>=30000)
}

// Only drive the server we launched. Observe its idle transitions without loading or
// taking ownership of unrelated, archived, or detached conversations.
export function watch(client,{delay=350,now=Date.now,onError=()=>{},onRequest=()=>{}}={}) {
  const live=new Map(), timers=new Map(), pending=new Set()
  let closed=false
  const clear=id=>{clearTimeout(timers.get(id));timers.delete(id);live.delete(id)}
  async function attempt(threadId,marker) {
    timers.delete(threadId)
    const valid=()=>!closed && live.get(threadId)===marker
    if(!valid()||pending.has(threadId)) return
    pending.add(threadId)
    try {
      const file=stateFile(threadId)
      const before=read(file)
      if(!eligible(before,config(),now()) || before.updatedAt<marker.start) return
      const turns=await client.rpc('thread/turns/list',{threadId,itemsView:'notLoaded',limit:1,sortDirection:'desc'})
      const done=turns.data[0]
      if(!valid()||done?.status!=='completed'||done.id!==before.lastTurn) return
      const queue=await client.rpc('thread/queue/list',{threadId,limit:1})
      if(!valid()||queue.data.length||queue.nextCursor) return
      const {thread}=await client.rpc('thread/read',{threadId,includeTurns:false})
      if(!valid()||thread.id!==threadId||thread.status.type!=='idle') return
      if(!thread.parentThreadId&&!before.stopped) return
      const claim=locked(file,()=>{
        const current=read(file)
        if(!valid()||!eligible(current,config(),now())||current.lastTurn!==before.lastTurn||
           current.step!==before.step||current.updatedAt!==before.updatedAt) return false
        current.lastAttempt={step:current.step,time:now()}
        save(file,current)
        return true
      })
      if(!claim) return
      // An acknowledgement is not a commit. Only PostCompact can reset persisted counts.
      await client.rpc('thread/compact/start',{threadId})
      onRequest(threadId)
    } catch(err) { onError(err) }
    finally {pending.delete(threadId)}
  }
  function change({threadId,status}) {
    if(status.type==='active') {clear(threadId);live.set(threadId,{start:now()});return}
    if(status.type!=='idle') {clear(threadId);return}
    const marker=live.get(threadId)
    if(!marker||marker.scheduled) return
    marker.scheduled=true
    timers.set(threadId,setTimeout(()=>attempt(threadId,marker),delay))
  }
  function ended({threadId}) {clear(threadId)}
  client.on('thread/status/changed',change)
  client.on('thread/closed',ended)
  return ()=>{
    closed=true
    for(const id of live.keys()) clear(id)
    client.off('thread/status/changed',change)
    client.off('thread/closed',ended)
  }
}
