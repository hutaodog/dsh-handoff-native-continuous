// Official Codex App Server JSON-RPC. No thread replay, local database or GUI automation.
import {spawn} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {createInterface} from 'node:readline'
import {existsSync} from 'node:fs'

export const codex=existsSync(process.env.CODEX_APP_RUNTIME_CLI_PATH)?process.env.CODEX_APP_RUNTIME_CLI_PATH:'codex'
export const pluginId='handoff-native@hutaodog-local'

class Client extends EventEmitter {
  #next=1
  #pending=new Map()
  constructor(send,disconnect) {
    super()
    this.send=send
    this.disconnect=disconnect
  }
  receive(data) {
    const m=JSON.parse(data)
    if (m.method) {
      // Never try to grant an approval addressed to another client.
      if (m.id==null) this.emit(m.method==='error'?'serverError':m.method,m.params)
      else this.send({id:m.id,error:{code:-32601,message:'No interactive handler'}})
      return
    }
    const pending=this.#pending.get(m.id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.#pending.delete(m.id)
    if (m.error) pending.reject(Error(m.error.message))
    else pending.resolve(m.result)
  }
  rpc(method,params={}) {
    return new Promise((resolve,reject)=>{
      const id=this.#next++
      const timer=setTimeout(()=>{this.#pending.delete(id); reject(Error(method+' 超时，结果未知'))},15000)
      this.#pending.set(id,{resolve,reject,timer})
      this.send({id,method,params})
    })
  }
  async initialize() {
    const info=await this.rpc('initialize',{clientInfo:{name:'handoff_native',version:'1.0.0'},capabilities:{experimentalApi:true}})
    this.send({method:'initialized'})
    this.info=info
    return this
  }
  close() {
    for (const p of this.#pending.values()) {clearTimeout(p.timer); p.reject(Error('连接已关闭'))}
    this.#pending.clear()
    if (!this.closed) {this.closed=true; this.disconnect(); this.emit('disconnected')}
  }
}
export async function stdio(cwd=process.cwd(),{executable=codex,args=['app-server','--stdio']}={}) {
  const child=spawn(executable,args,{cwd,windowsHide:true,stdio:['pipe','pipe','ignore']})
  const client=new Client(msg=>child.stdin.write(JSON.stringify(msg)+'\n'),()=>{
    child.stdin.end()
    setTimeout(()=>{if(child.exitCode==null) child.kill()},2000).unref()
  })
  child.on('error',()=>client.close())
  child.on('exit',()=>client.close())
  child.stdin.on('error',()=>client.close())
  createInterface({input:child.stdout}).on('line',line=>client.receive(line))
  try {return await client.initialize()} catch(err) {client.close(); throw err}
}
export async function connect(url,token) {
  if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(url)) throw Error('只连接本机服务')
  const socket=new WebSocket(url,{headers:{Authorization:'Bearer '+token}})
  const client=new Client(msg=>socket.send(JSON.stringify(msg)),()=>socket.close())
  socket.onmessage=e=>client.receive(e.data)
  socket.onclose=()=>client.close()
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('本机服务未就绪')),10000)
      socket.onopen=()=>{clearTimeout(timer);resolve()}
      socket.onerror=()=>{clearTimeout(timer);reject(Error('本机连接失败，请使用 Node 24'))}
    })
    return await client.initialize()
  } catch (err) {client.close();throw err}
}
export async function localServer(cwd=process.cwd()) {
  // A fresh authenticated loopback endpoint belongs exclusively to this TUI instance.
  const token=randomBytes(32).toString('hex')
  const hash=createHash('sha256').update(token).digest('hex')
  const proc=spawn(codex,['app-server','--listen','ws://127.0.0.1:0','--ws-auth','capability-token',
    '--ws-token-sha256',hash],{cwd,env:{...process.env,HANDOFF_NATIVE_MANAGED:'1'},windowsHide:true})
  const stop=()=>{if(proc.exitCode==null&&!proc.killed) proc.kill()}
  process.once('exit',stop)
  proc.once('exit',()=>process.off('exit',stop))
  try {
    const url=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('启动本机 Codex App Server 超时')),15000)
      const fail=()=>{clearTimeout(timer);reject(Error('无法启动本机 Codex App Server'))}
      proc.once('error',fail)
      proc.once('exit',fail)
      for(const stream of [proc.stdout,proc.stderr]) {
        createInterface({input:stream}).on('line',line=>{
          const m=/listening on:\s*(ws:\/\/127\.0\.0\.1:\d+)/.exec(line)
          if(m) {clearTimeout(timer);resolve(m[1])}
        })
      }
    })
    return {url,token,stop,proc}
  } catch(err) {stop();throw err}
}
export async function inspect(client,cwd=process.cwd()) {
  const [events,skills]=await Promise.all([
    client.rpc('hooks/list',{cwds:[cwd]}), client.rpc('skills/list',{cwds:[cwd],forceReload:true})])
  const hooks=events.data[0].hooks.filter(h=>h.pluginId===pluginId)
  const skill=skills.data[0].skills.find(s=>s.pluginId===pluginId&&s.name.endsWith('handoff-native'))
  const ready=['postModelRequest','postCompact','stop'].every(n=>hooks.some(h=>h.eventName===n&&h.enabled&&['managed','trusted'].includes(h.trustStatus)))
  return {hooks,skill,ready}
}
