// A local observer. Never writes hook counters or invokes compaction.
import {DatabaseSync} from 'node:sqlite'
import {closeSync,existsSync,fstatSync,openSync,readSync,realpathSync} from 'node:fs'
import {basename,isAbsolute,join,relative,sep} from 'node:path'
import {config,home,read,stateFile,updateConfig,guardStatus,relayLimit} from '../../plugins/handoff-native/lib/storage.mjs'

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const valid=n=>Number.isSafeInteger(n)&&n>=0
const inDir=(dir,file)=>{
  const r=relative(dir,file)
  return r!==''&&!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep)
}
function query(path,sql,...params) {
  if (!existsSync(path)) return []
  const db=new DatabaseSync(path,{readOnly:true,timeout:150,allowExtension:false})
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
    return db.prepare(sql).all(...params)
  } finally {db.close()}
}

// The saved route, not the thread that happens to write most recently.
export function selectedThread(folder=home) {
  const db=join(folder,'.codex-global-state.sqlite')
  const lookup=k=>query(db,'SELECT value FROM settings WHERE key=? LIMIT 2',k)
  const rows=lookup('desktop-last-route-v1')
  if (rows.length!==1) return null
  const {route}=JSON.parse(rows[0].value)
  if (typeof route!=='string') return null
  const part=/^\/local\/([^/?#]+)\/?(?:[?#].*)?$/.exec(route)?.[1]
  if (!part) return null
  if (uuid.test(part)) return part
  const prefix='client-new-thread:'
  if (!part.startsWith(prefix)||!uuid.test(part.slice(prefix.length))) return null
  const bindings=lookup('client-thread-bindings-v1')
  const mapped=bindings.length===1?JSON.parse(bindings[0].value)[part]:null
  return typeof mapped==='string'&&uuid.test(mapped)?mapped:null
}
export function transcript(id,folder=home) {
  if (!uuid.test(id)) return null
  const rows=query(join(folder,'state_5.sqlite'),'SELECT rollout_path FROM threads WHERE id=? AND archived=0 LIMIT 1',id)
  const raw=rows[0]?.rollout_path
  if (!raw||!isAbsolute(raw)||!basename(raw).endsWith('-'+id+'.jsonl')) return null
  const normal=p=>p.replace(/^\\\\\?\\(?=[a-z]:\\)/i,'')
  const dir=join(folder,'sessions')
  if (!inDir(dir,normal(raw))||!existsSync(raw)) return null
  const actual=normal(realpathSync.native(raw))
  if (!inDir(normal(realpathSync.native(dir)),actual)||basename(actual)!==basename(raw)) return null
  return actual
}

// Keep a bounded prefix of unfinished rows. Skip message/summary/tool payloads.
const prefixLimit=3072
const envelope=/^\{"timestamp":"([0-9.T:+Z-]+)",(?:"ordinal":\d+,)?"type":"(compacted|event_msg|response_item)","payload":\{/
export class RolloutMeter {
  constructor() {
    this.slab=Buffer.alloc(128*1024);this.prefix=Buffer.alloc(prefixLimit);this.reset()
  }
  reset() {
    this.file=null;this.ino=null;this.mtime=null;this.offset=0;this.used=0
    this.slab.fill(0);this.prefix.fill(0);this.updated=0;this.lastTotal=null
    this.turn=0;this.step=0;this.compactions=0;this.tokens=null;this.window=null
    this.turnId=null;this.countedId=null;this.compactedAt=0;this.seen=false
    this.clearStep()
  }
  clearStep() {
    this.calls=0;this.outputs=0;this.lastOutput=false;this.boundaryTotal=null
  }
  line() {
    const head=this.prefix.toString('ascii',0,Math.min(this.used,200))
    const match=envelope.exec(head)
    if (!match) return
    const when=Date.parse(match[1])||0
    if (match[2]==='compacted') {
      this.clearStep()
      this.compactions++;this.step=0;this.turn=0;this.countedId=this.turnId
      this.tokens=null;this.compactedAt=when;this.updated=when;this.seen=true
      return
    }
    const off=match[0].length
    // Only inspect the item type. Tool arguments, output bodies and chat text
    // are never parsed. A final message cannot qualify as unfinished work.
    if (match[2]==='response_item') {
      const kind=/^"type":"([a-z_]+)"/.exec(head.slice(off))?.[1]
      this.boundaryTotal=null
      if (kind==='function_call'||kind==='custom_tool_call')this.calls++
      this.lastOutput=kind==='function_call_output'||kind==='custom_tool_call_output'
      if(this.lastOutput)this.outputs++
      return
    }
    if (head.startsWith('"type":"task_started",',off)) {
      this.clearStep()
      this.turnId=/"turn_id":"([a-z0-9_-]{1,120})"/i.exec(this.prefix.toString('ascii',off,this.used))?.[1]??null
      return
    }
    if (/^"type":"(?:turn_aborted|task_complete|task_completed|turn_complete|turn_completed)"/.test(head.slice(off))) {
      this.clearStep();return
    }
    if (!head.startsWith('"type":"token_count","info":{',off)) return
    const body=this.prefix.toString('ascii',off,this.used)
    const total=/"total_token_usage":\{([^{}]+)\}/.exec(body)?.[1]
    const last=/"last_token_usage":\{([^{}]+)\}/.exec(body)?.[1]
    if (!last||!total) return
    const get=(s,k)=>Number(new RegExp('"'+k+'":(\\d+)(?=[,}]|$)').exec(s)?.[1])
    const sum=get(total,'total_tokens'),input=get(last,'input_tokens'),used=get(last,'total_tokens')
    const limit=get(body,'model_context_window')
    if (!valid(sum)||!valid(input)||!valid(used)) return
    this.seen=true;this.updated=when
    this.window=valid(limit)&&limit>0?limit:null
    if (used>0) this.tokens=used
    // Resume events can repeat the last measurement. A zero-input event just
    // after compaction reports usage but is not an extra model request.
    const paired=this.lastOutput&&this.calls>0&&this.calls===this.outputs
    this.clearStep()
    if (input>0&&this.lastTotal!==sum) {
      if(paired)this.boundaryTotal=sum
      this.step++
      if (this.turnId&&this.turnId!==this.countedId){this.turn++;this.countedId=this.turnId}
    }
    this.lastTotal=sum
  }
  poll(file,budget=16*1024*1024) {
    if (!file) {this.reset();return true}
    const fd=openSync(file,'r')
    try {
      const stat=fstatSync(fd)
      if (!stat.isFile()) throw Error('rollout')
      if (this.file!==file||stat.ino!==this.ino||stat.size<this.offset||
          (stat.size===this.offset&&this.mtime!==stat.mtimeMs)) this.reset()
      this.file=file;this.ino=stat.ino;this.mtime=stat.mtimeMs
      const end=Math.min(stat.size,this.offset+budget)
      while(this.offset<end) {
        const n=readSync(fd,this.slab,0,Math.min(this.slab.length,end-this.offset),this.offset)
        if (!n) break
        const block=this.slab.subarray(0,n)
        for(let i=0;i<n;) {
          const index=block.indexOf(10,i),stop=index<0?n:index
          this.used+=block.copy(this.prefix,this.used,i,Math.min(stop,i+prefixLimit-this.used))
          if (index>=0) {this.line();this.used=0}
          i=stop+1
        }
        this.offset+=n
      }
      this.slab.fill(0);this.prefix.fill(0,this.used)
      return this.offset===stat.size
    } finally {closeSync(fd)}
  }
}

export function preferences(c=config()) {
  return {enabled:c.nativeCompactionEnabled,turnLimit:c.nativeTurnsSoft,stepLimit:c.nativeStepsSoft,
    percentLimit:Math.round(c.nativeContextSoft*1000000)/10000,relayGuardAt:relayLimit(c),stepContinuation:c.stepContinuation===true}
}
export function changePreferences(next) {
  const {enabled,turnLimit,stepLimit,percentLimit,relayGuardAt=relayLimit(config()),stepContinuation=config().stepContinuation??false}=next
  if (typeof enabled!=='boolean'||![turnLimit,stepLimit].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=1000000)||
    !Number.isFinite(percentLimit)||percentLimit<=0||percentLimit>100) throw Error('invalid settings')
  return preferences(updateConfig({nativeCompactionEnabled:enabled,nativeTurnsSoft:turnLimit,
    nativeStepsSoft:stepLimit,nativeContextSoft:percentLimit/100,relayGuardAt,stepContinuation}))
}
export function snapshot(m,h,settings=preferences(),guard=null) {
  if(guard?.phase==='syncing')return {...settings,source:'loading',phase:'syncing'}
  const hooks=!!h&&[h.step,h.turn,h.compactions,h.updatedAt].every(valid)&&
    (!m.seen||(h.updatedAt+4000>=m.updated&&(h.updatedAt>=m.compactedAt||h.lastCompactAt+4000>=m.compactedAt)))
  const active=guard&&[guard.step,guard.turn,guard.compactions,guard.updatedAt].every(valid)&&
    guard.updatedAt>=m.compactedAt&&guard.compactions>=m.compactions&&
    (guard.compactions>m.compactions||guard.step>=m.step)
  const source=active?'desktop':hooks?'hooks':m.seen?'estimate':'pending'
  const window=active?guard.contextWindow??m.window:m.window??(hooks?h.contextWindow:null)
  const tokens=active?guard.lastInputTokens:(hooks&&h.lastCompactAt>m.updated)?null:(m.tokens??(hooks?h.lastInputTokens:null))
  const pct=valid(tokens)&&valid(window)&&window>0?tokens/window*100:null
  const counters=active?guard:hooks?h:m
  const turn=source==='pending'?null:counters.turn,step=source==='pending'?null:counters.step
  const count=source==='pending'?null:Math.max(counters.compactions,m.compactions)
  const retries=valid(counters.retries)?counters.retries:0
  const reserve=settings.relayGuardAt>0?(step+retries)/settings.relayGuardAt:0
  const phase=!settings.enabled?'off':active?guard.phase:'offline'
  const load=settings.enabled?Math.max(reserve,(pct??0)/settings.percentLimit,turn/settings.turnLimit,step/settings.stepLimit):0
  return {...settings,source,turn,step,count,retries,phase,stepReady:!!(active&&guard.stepReady),percent:pct==null?null:Math.round(pct*10)/10,
    tokens:valid(tokens)?tokens:null,window:valid(window)&&window>0?window:null,
    level:load>=1?2:load>=0.8?1:0}
}
export function makeReader() {
  const meter=new RolloutMeter()
  let current=null,file=null
  return function sample() {
    const prefs=preferences(),id=selectedThread()
    if (current!==id) {meter.reset();file=null;current=id}
    if (!id) return {...prefs,source:'idle'}
    let hook=null
    try {hook=read(stateFile(id))} catch {}
    try {
      if (!file||!existsSync(file)) file=transcript(id)
      if (!meter.poll(file)) return {...prefs,source:'loading'}
    } catch {meter.reset();file=null}
    if (id!==selectedThread()) return {...prefs,source:'loading'}
    return snapshot(meter,hook,prefs,guardStatus(id))
  }
}
