import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {localServer,connect,codex,inspect} from './rpc.mjs'
import {watch} from './scheduler.mjs'

async function run() {
  const args=process.argv.slice(2)
  if (args.some(a=>a.startsWith('--remote')||a==='--cloud')) throw Error('本启动器只连接自己启动的本机服务')
  const server=await localServer()
  let observer, unwatch, tui
  const stop=()=>{ if(tui && tui.exitCode==null) tui.kill(); server.stop() }
  process.once('SIGTERM',stop)
  try {
    observer=await connect(server.url,server.token)
    const {ready}=await inspect(observer)
    if (!ready) console.error('handoff-native 尚未启用全部钩子。请在 /hooks 审阅本插件的三个钩子。')
    unwatch=watch(observer,{onError:err=>console.error('handoff-native 暂缓压缩：'+err.message)})
    // Pass the per-launch credential only to the TUI, never to the server's tools or hooks.
    tui=spawn(codex,['--remote',server.url,'--remote-auth-token-env','HANDOFF_LOCAL_TUI_TOKEN',...args],
      {env:{...process.env,HANDOFF_LOCAL_TUI_TOKEN:server.token},stdio:'inherit'})
    observer.once('disconnected',()=>{if(tui.exitCode==null) tui.kill()})
    const [code]=await once(tui,'exit')
    process.exitCode=code??1
  } finally {
    unwatch?.(); observer?.close(); server.stop()
    process.off('SIGTERM',stop)
  }
}
run().catch(err=>{console.error(err.message);process.exitCode=1})
