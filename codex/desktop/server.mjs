// JSONL transport for the locally launched Windows app server. No listening
// endpoint, file logging, model proxy, or persistent copy of protocol messages.
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {resolve,isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
import {desktopGuard} from './guard.mjs'

const watched=new Set(['thread/started','thread/status/changed','thread/closed','thread/archived','thread/deleted',
  'thread/reverted','thread/queue/changed','turn/started','turn/completed','error','thread/tokenUsage/updated','item/started','item/completed'])
const actions=new Set(['turn/start','turn/interrupt','turn/steer','thread/compact/start','thread/rollback',
  'thread/revert','thread/archive','thread/delete','thread/unsubscribe','thread/queue/add','thread/queue/start','thread/queue/update',
  'thread/settings/update','turn/settings/update','thread/goal/set','thread/goal/clear'])
const requests=new Set(['thread/turns/list','thread/queue/list','thread/read','thread/compact/start','turn/start'])
export function transport(send,options){
  const prefix='handoff-'+randomUUID()+'-',pending=new Map()
  let seq=0,ready=false,closed=false,initId=null
  function rpc(method,params){
    if(closed||!ready||!requests.has(method))throw Error('not available')
    if(method==='turn/start'&&(!Array.isArray(params.input)||params.input.length||!params.parentTurnId||
      Object.keys(params).some(k=>!['threadId','input','parentTurnId','rootTurnId'].includes(k))))throw Error('invalid continuation')
    const id=prefix+(++seq)
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('timeout'))},12000);timer.unref()
      pending.set(id,{resolve,reject,timer})
      send(JSON.stringify({id,method,params}))
    })
  }
  const guard=desktopGuard(rpc,options),opening=new Set()
  function fromApp(line){
    // Observe activity only. Preserve client messages including approvals unchanged.
    try{
      if(!ready){
        const msg=JSON.parse(line)
        if(msg.method==='initialize'&&msg.id!=null)initId=msg.id
      }
      if(ready&&/"(?:turn|thread)\//.test(line)){
        const msg=JSON.parse(line)
        if(msg.id!=null&&['thread/resume','thread/start'].includes(msg.method)&&opening.size<128)opening.add(msg.id)
        if(actions.has(msg.method))guard.clientAction(msg.params?.threadId,msg.method,msg.params)
      }
    }catch{}
    send(line)
  }
  function fromServer(line){
    try{
      // Desktop can omit the optional initialized notification. Only accept
      // the successful reply to the actual client's initialize request.
      if(!ready&&initId!==null){
        const msg=JSON.parse(line)
        if(!msg.method&&msg.id===initId&&msg.result&&!msg.error){ready=true;guard.beat()}
      }
      if(ready&&opening.size&&line.includes('"id"')&&(!line.includes('"method"')||line.includes('"result"'))){
        const msg=JSON.parse(line)
        if(!msg.method&&opening.delete(msg.id)&&msg.result?.thread)guard.receive('thread/started',msg.result)
      }
      if(line.includes(prefix)){
        const msg=JSON.parse(line)
        if(!msg.method&&typeof msg.id==='string'&&msg.id.startsWith(prefix)){
          const task=pending.get(msg.id)
          if(task){clearTimeout(task.timer);pending.delete(msg.id);if(msg.error)task.reject(Error('request failed'));else task.resolve(msg.result)}
          return false
        }
      }
      if(ready&&line.includes('"method"')&&/"(?:turn|thread|item)\/|"error"/.test(line)){
        const msg=JSON.parse(line)
        if(msg.id==null&&watched.has(msg.method))guard.receive(msg.method,msg.params)
        if(msg.id!=null&&msg.params?.threadId)guard.clientAction(msg.params.threadId,'serverRequest')
      }
    }catch{}
    return true
  }
  function close(){
    if(closed)return
    closed=true;guard.close()
    for(const t of pending.values()){clearTimeout(t.timer);t.reject(Error('closed'))}
    pending.clear();opening.clear()
  }
  return {fromApp,fromServer,close}
}
async function main(){
  const [exe,...args]=process.argv.slice(2)
  if(!exe||(!isAbsolute(exe)&&exe!=='codex')||!args.includes('app-server'))throw Error('expected native app server')
  const owner=Number(process.env.HANDOFF_DESKTOP_PARENT)
  const env={...process.env};delete env.CODEX_CLI_PATH;delete env.HANDOFF_DESKTOP_PARENT
  const child=spawn(exe,args,{env,windowsHide:true,stdio:['pipe','pipe','inherit']})
  const pipe=transport(line=>{if(!child.stdin.destroyed&&!child.stdin.writableEnded)child.stdin.write(line+'\n')})
  const stop=()=>{pipe.close();process.stdin.destroy();if(child.exitCode==null&&!child.killed)child.kill()}
  // Windows does not guarantee EOF if the launcher is terminated while the
  // desktop keeps a pipe handle open. Watch only our own immediate parent.
  if(owner===process.ppid&&owner>0)setInterval(()=>{
    try{process.kill(owner,0)}catch(err){if(err.code==='ESRCH')stop()}
  },1500).unref()
  process.once('exit',stop);process.once('SIGTERM',stop);process.once('SIGINT',stop)
  process.stdout.on('error',stop);child.stdin.on('error',stop)
  const copy=async(input,fn,out)=>{
    const lines=createInterface({input,crlfDelay:Infinity,terminal:false})
    for await(const line of lines){
      fn(line)
      if(out.writableNeedDrain&&!out.destroyed)await once(out,'drain')
    }
  }
  copy(process.stdin,pipe.fromApp,child.stdin).then(()=>{
    pipe.close();child.stdin.end();setTimeout(stop,4000).unref()
  },stop)
  const output=copy(child.stdout,line=>{if(pipe.fromServer(line))process.stdout.write(line+'\n')},process.stdout)
  const [[code]]=await Promise.all([once(child,'exit'),output])
  pipe.close();process.stdin.destroy();process.exitCode=code??1
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{process.exitCode=1;process.stdin.destroy()})
