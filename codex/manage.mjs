import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync} from 'node:fs'
import {join,dirname,resolve} from 'node:path'
import {codex,inspect,pluginId,stdio} from './rpc.mjs'
import {atomic,config,home,read,save,root,relayLimit} from '../plugins/handoff-native/lib/storage.mjs'

const market='hutaodog-local', key='model_post_turn_compact_threshold_percent'
const repo=fileURLToPath(new URL('../',import.meta.url))
const source=join(home,'plugins','sources',market)
const receipt=join(root,'install.json')
const files=['.agents/plugins/marketplace.json',...['plugin.json','LICENSE','icon.svg','control.mjs',
  'hooks/hooks.json','hooks/run.mjs','lib/meter.mjs','lib/storage.mjs','lib/thresholds.mjs',
  'skills/handoff-native/SKILL.md'].map(f=>'plugins/handoff-native/'+f)]
function cli(...args) {
  return JSON.parse(execFileSync(codex,['plugin',...args,'--json'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','inherit']}))
}
const registered=()=>cli('marketplace','list').marketplaces.find(m=>m.name===market)
function checkOwner() {
  const prior=registered()
  if (prior && resolve(prior.root)!==resolve(source)) throw Error('已存在同名市场，保留原有安装。')
  if (existsSync(source)&&!existsSync(receipt)) throw Error('来源目录已有内容，未覆盖。')
  return prior
}
async function withServer(fn) {
  const server=await stdio()
  try { return await fn(server) } finally {server.close()}
}
async function settings(server) {
  const res=await server.rpc('config/read',{includeLayers:true})
  const user=res.layers.find(l=>l.name.type==='user')
  return {effective:res.config[key]??null,userValue:user?.config?.[key]??null,version:user?.version}
}
async function writePercent(server,value,expectedVersion) {
  const result=await server.rpc('config/value/write',{keyPath:key,value,mergeStrategy:'replace',expectedVersion})
  if (result.status!=='ok') throw Error('配置已被其他设置覆盖，请检查 Codex 设置。')
}
async function status() {
  return withServer(async server=>{
    const {hooks,skill,ready}=await inspect(server), pct=await settings(server)
    return {pluginId,skill:skill?.name??null,enabled:!!skill?.enabled,ready,
      hooks:hooks.map(({eventName,enabled,trustStatus})=>({eventName,enabled,trustStatus})),
      postTurnPercent:pct.effective, settings:{...config(),relayGuardAt:relayLimit(config())}}
  })
}
async function install() {
  const prior=checkOwner(), record=read(receipt,{ownsPercent:false})
  if (!prior) {
    mkdirSync(dirname(receipt),{recursive:true,mode:0o700})
    save(receipt,record)
  }
  for(const file of files) atomic(join(source,file),readFileSync(join(repo,file)))
  if (!prior) cli('marketplace','add',source)
  const result=cli('add',pluginId)
  if(result.pluginId!==pluginId) throw Error('插件安装未确认')
  for(const file of files.slice(1)) {
    const cached=join(result.installedPath,file.slice('plugins/handoff-native/'.length))
    if (!readFileSync(join(repo,file)).equals(readFileSync(cached))) throw Error('缓存文件不匹配 '+file)
  }
  await withServer(async server=>{
    const pct=await settings(server)
    if (pct.effective==null && pct.userValue==null && !record.initialized) {
      await writePercent(server,90,pct.version)
      record.ownsPercent=true
    }
    save(receipt,{...record,initialized:true})
  })
  const info=await status()
  if(!info.enabled||info.hooks.length!==3) throw Error('插件或钩子发现检查未通过')
  return info
}
async function uninstall() {
  const prior=checkOwner(), record=read(receipt)
  if (!record) return {removed:false}
  if(prior) {
    if(cli('list','--marketplace',market).installed.some(p=>p.pluginId===pluginId)) cli('remove',pluginId)
    cli('marketplace','remove',market)
  }
  if(record.ownsPercent) await withServer(async server=>{
    const pct=await settings(server)
    if (pct.userValue===90) await writePercent(server,null,pct.version)
  })
  // Remove only the exact files installed here. Keep user-edited files and handoffs.
  const dirs=new Set()
  for(const file of files) {
    const target=join(source,file)
    if (existsSync(target)&&readFileSync(target).equals(readFileSync(join(repo,file)))) unlinkSync(target)
    for(let d=dirname(target);d!==dirname(source);d=dirname(d)) dirs.add(d)
  }
  for(const dir of [...dirs].sort((a,b)=>b.length-a.length)) {
    try {rmdirSync(dir)} catch(e) {if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code)) throw e}
  }
  if (existsSync(receipt)) unlinkSync(receipt)
  return {removed:true,dataRetained:root}
}
try {
  const action=process.argv[2]??'status'
  const handler=new Map([['install',install],['status',status],['uninstall',uninstall]]).get(action)
  if(!handler) throw Error('使用 install、status 或 uninstall')
  console.log(JSON.stringify(await handler(),null,2))
} catch(err) {console.error(err.message);process.exitCode=1}
