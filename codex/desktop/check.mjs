// Validate the installed Windows launcher without touching the current profile.
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
const exe=resolve(process.argv[2]),native=resolve(process.argv[3])
const home=mkdtempSync(join(tmpdir(),'handoff launcher '))
process.env.CODEX_HOME=home;process.env.CODEX_CLI_PATH=exe
process.env.CODEX_APP_RUNTIME_CLI_PATH=exe
for(const key of ['PLUGIN_DATA','CODEX_THREAD_ID','CODEX_SESSION_ID','OPENAI_API_KEY','CODEX_API_KEY','CODEX_MCP_PARENT_BINDING','CODEX_MCP_PARENT_PID'])delete process.env[key]
const {stdio}=await import('../rpc.mjs')
const {root,heartbeatFile,read}=await import('../../plugins/handoff-native/lib/storage.mjs')
const live=pid=>{try{process.kill(pid,0);return true}catch{return false}}
try{
  mkdirSync(root,{recursive:true})
  writeFileSync(join(root,'install.json'),'{}')
  writeFileSync(join(home,'config.toml'),'[analytics]\nenabled=false\n')
  for(const args of [['--version'],['--handoff-invalid-argument']]){
    const run=file=>spawnSync(file,args,{windowsHide:true,cwd:home,timeout:10000,encoding:'utf8'})
    const raw=run(native),wrapped=run(exe)
    assert.notEqual(raw.status,null);assert.equal(wrapped.status,raw.status);assert.equal(wrapped.stdout,raw.stdout)
    if(args[0]==='--version')assert.match(wrapped.stdout,/codex-cli/)
  }
  const client=await stdio(home,{executable:exe,args:['-c','features.code_mode_host=true','app-server','--analytics-default-enabled','-c','analytics.enabled=false']})
  let pid
  try{
    assert.equal(resolve(client.info.codexHome),home)
    await client.rpc('thread/loaded/list',{})
    pid=read(heartbeatFile)?.pid
    assert.ok(pid>0&&live(pid),'desktop guard did not initialize')
  }finally{client.close()}
  for(let i=0;i<60&&live(pid);i++)await wait(100)
  assert.ok(!live(pid),'desktop guard remained after client exit')
  console.log('Launcher OK: CLI, exit codes, initialize, local RPC, heartbeat, shutdown')
}finally{rmSync(home,{recursive:true,force:true,maxRetries:8,retryDelay:150})}
