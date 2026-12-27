import {nativeDue, nativeThresholds} from './thresholds.mjs'
import {config, locked, read, save, stateFile, validId, windowFor, relayLimit, relayDue} from './storage.mjs'

export const initial = () => ({turn:0, step:0, compactions:0, lastInputTokens:null,
  contextWindow:null, lastTurn:null, lastCompactAt:null, lastAttempt:null, stopped:false,retries:0})

export function threadOf(e) {
  if (e.agent_id) return validId(e.agent_id)
  // Some child events use a parent session_id. Only inspect the filename, never its content.
  const suffix = /(?:^|[-/\\])([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\.jsonl$/i.exec(e.transcript_path??'')
  return validId(suffix?.[1] ?? e.session_id)
}
export function advance(s, e, window, now=Date.now()) {
  switch (e.hook_event_name) {
    case 'PostModelRequest': {
      if (e.status==='failed' && e.turn_id) return {...s,retries:(s.retries??0)+1,updatedAt:now,stopped:false}
      if (e.status!=='completed' || !e.turn_id) return s
      const tokens = e.token_usage?.input_tokens
      return {...s, turn:s.turn+Number(e.turn_id!==s.lastTurn), lastTurn:e.turn_id,
        step:s.step+1, lastInputTokens:Number.isSafeInteger(tokens) && tokens>=0?tokens:null,
        contextWindow:window, stopped:false, updatedAt:now}
    }
    case 'PostCompact':
      // The official success hook fires after the history commit, including manual /compact.
      return {...initial(), compactions:s.compactions+1, lastCompactAt:now,
        lastTrigger:e.trigger==='auto'?'auto':'manual', lastTurn:e.turn_id, updatedAt:now}
    case 'Stop':
      if (!s.step || s.lastTurn!==e.turn_id || e.stop_hook_active) return s
      return {...s, stopped:true, updatedAt:now}
    default: return s
  }
}
export function report(state, c=config()) {
  if (!state) return {settings:c, observed:false, due:false, contextPercent:null}
  const {turn,step,compactions,lastCompactAt,lastTrigger,contextWindow,lastInputTokens,updatedAt,lastAttempt}=state
  const contextPercent=contextWindow && lastInputTokens!=null ? Math.round(1000*lastInputTokens/contextWindow)/10 : null
  return {settings:c, observed:true, turn, step, compactions, contextPercent, contextWindow,
    lastInputTokens, due:nativeDue(state,c)||relayDue(state,c), thresholds:nativeThresholds(state,c),
    retries:state.retries??0,relayGuardAt:relayLimit(c),relayDue:relayDue(state,c),
    lastCompactAt,lastTrigger,updatedAt,lastAttempt}
}
export function handle(e, managed=false) {
  const file=stateFile(threadOf(e)), c=config()
  const window=e.hook_event_name==='PostModelRequest'?windowFor(e.model):null
  return locked(file,()=>{
    const old=read(file,initial()), next=advance(old,e,window)
    if (next===old) return
    let output
    if (e.hook_event_name==='Stop' && (nativeDue(next,c)||relayDue(next,c)) && !managed &&
        (next.lastNotice==null || next.step>=next.lastNotice+5)) {
      next.lastNotice=next.step
      output={systemMessage:'会话已达压缩阈值（'+next.turn+' 轮 / '+next.step+' 步）。可输入 /compact 在本会话压缩并继续。'}
    }
    save(file,next)
    return output
  })
}
