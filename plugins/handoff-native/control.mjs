import {randomUUID} from 'node:crypto'
import {existsSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {guardStatus,relayLimit} from './lib/storage.mjs'
import {join} from 'node:path'
import {config, locked, read, root, save, stateFile, updateConfig, validId} from './lib/storage.mjs'
import {report} from './lib/meter.mjs'

const [command='status', ...args] = process.argv.slice(2)
const thread=process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID
const path=join(root,'handoffs'), lifetime=24*3600*1000

function pendingPath(id) {
  return join(path,'pending-'+validId(id)+'.json')
}
function clearExpired() {
  if (!existsSync(path)) return
  for (const name of readdirSync(path)) {
    if (!/^pending-[0-9a-f-]{36}\.json$/.test(name)) continue
    const file=join(path,name)
    if (Date.now()-statSync(file).mtimeMs>lifetime) rmSync(file,{force:true})
  }
}
async function preview() {
  validId(thread)
  clearExpired()
  process.stdin.setEncoding('utf8')
  let text=''
  for await (const chunk of process.stdin) {
    text+=chunk
    if (text.length>32000) throw Error('交接内容超过 32000 字符')
  }
  if (!text.trim()) throw Error('需要交接摘要')
  const id=randomUUID(), cwd=process.cwd(), c=config()
  const info=report(read(stateFile(thread)),c)
  const base=c.handoffPrompt || '请接续下面的任务，先核对工作区现状、约束和已完成项，再从下一步继续。'
  const prompt=base.replaceAll('{turn}',String(info.turn??'?')).replaceAll('{step}',String(info.step??'?'))
    .replaceAll('{pct}',info.contextPercent==null?'未知':info.contextPercent+'%')
    .replaceAll('{level}',info.due?'建议交接':'正常')+'\n\n工作目录 '+cwd+'\n\n'+text.trim()
  const draft={id,thread,cwd,prompt,source:c.handoffPrompt?'user':'default',expiresAt:Date.now()+lifetime}
  save(pendingPath(id),draft)
  return {...draft,status:'preview',sent:false}
}
function finish(id, confirm) {
  validId(thread)
  const file=pendingPath(id)
  return locked(file,()=>{
    const draft=read(file)
    if (!draft || draft.id!==id || draft.thread!==thread || draft.cwd!==process.cwd()) throw Error('预览不存在、已处理或不属于本会话及工作目录')
    if (!confirm) { rmSync(file); return {id,status:'cancelled',sent:false} }
    if (draft.expiresAt<Date.now()) { rmSync(file); throw Error('预览已过期，请重新预览') }
    const document=join(path,'handoff-'+id+'.md')
    writeFileSync(document,draft.prompt+'\n',{flag:'wx',mode:0o600})
    rmSync(file)
    return {...draft,status:'confirmed',document,sent:false}
  })
}
async function main() {
  switch(command) {
    case 'status': {
      const desktop=thread?guardStatus(thread):null
      const stats=report(desktop??(thread?read(stateFile(thread)):null))
      return {thread:thread??null,...stats,relayGuardAt:relayLimit(config()),
        source:desktop?'desktop':stats.observed?'hooks':'unknown',desktopGuard:desktop?.phase??'offline',
        stepContinuation:config().stepContinuation===true,stepReady:desktop?.stepReady===true}
    }
    case 'continuation': {
      if(args.length!==1||!['on','off'].includes(args[0]))throw Error('使用 continuation on 或 continuation off')
      return updateConfig({stepContinuation:args[0]==='on'})
    }
    case 'guard': {
      if(args.length!==1||!/^\d+$/.test(args[0])) throw Error('使用 guard <保护阈值>，0 关闭')
      return updateConfig({relayGuardAt:Number(args[0])})
    }
    case 'on': case 'off': return updateConfig({nativeCompactionEnabled:command==='on'})
    case 'set': {
      if (args.length!==3) throw Error('使用 set 85 94 90')
      const [nativeTurnsSoft,nativeStepsSoft,pct]=args.map(Number)
      return updateConfig({nativeTurnsSoft,nativeStepsSoft,nativeContextSoft:pct/100})
    }
    case 'template': {
      if (args.length!==1 || args[0].length>4000) throw Error('需要 4000 字符以内的交接模板')
      return updateConfig({handoffPrompt:args[0].trim()})
    }
    case 'preview': return await preview()
    case 'confirm': case 'cancel': return finish(args[0],command==='confirm')
    default: throw Error('可用命令 status | on | off | continuation on/off | guard <保护线> | set <轮> <步> <百分比> | template <文本> | preview | confirm <编号> | cancel <编号>')
  }
}
try { console.log(JSON.stringify(await main(),null,2)) }
catch (err) { console.error(err.message); process.exitCode=1 }
