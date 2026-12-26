// Opt-in only. Uses the currently configured model and may incur usage charges.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {stdio} from '../rpc.mjs'

if(!process.argv.includes('--use-configured-provider')) {
  console.error('此测试会使用当前模型额度。确认后加 --use-configured-provider。')
  process.exit(2)
}
const client=await stdio()
const marker='PHRASE-'+randomUUID().slice(0,8).toUpperCase()
let compacted=false,answer='',bad=false
try {
  const {thread,model}=await client.rpc('thread/start',{
    ephemeral:true,environments:[],isolatedDynamicTools:true,dynamicTools:[],
    baseInstructions:'You are a test fixture. Only answer the supplied short text. Do not use tools or external resources. For compaction retain the test phrase verbatim.',
    developerInstructions:'This is a synthetic test of compaction. Use text only.'
  })
  assert.equal(thread.ephemeral,true)
  const threadId=thread.id
  console.log('Model',model,'/ ephemeral thread')
  client.on('serverError',p=>{if(p.threadId===threadId&&!p.willRetry) bad=true})
  client.on('item/completed',p=>{
    if(p.threadId!==threadId)return
    if(p.item.type==='contextCompaction')compacted=true
    if(p.item.type==='agentMessage')answer=p.item.text
  })
  async function check(text) {
    answer=''
    let timer,listener
    const done=new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('Timed out waiting for thread result')),150000)
      listener=p=>{if(p.threadId===threadId) resolve(p.turn.status)}
      client.on('turn/completed',listener)
    })
    try {
      if(text) await client.rpc('turn/start',{threadId,effort:'low',input:[{type:'text',text}]})
      else await client.rpc('thread/compact/start',{threadId})
      assert.equal(await done,'completed')
      assert.equal(bad,false)
      if(text) assert.ok(answer.includes(marker),'test phrase missing')
      else assert.ok(compacted,'missing contextCompaction completion')
    } finally {clearTimeout(timer);client.off('turn/completed',listener)}
  }
  await check('Keep the test phrase '+marker+' for a later question. Reply with the phrase only.')
  await check(null)
  await check('What was the test phrase? Reply with only that phrase.')
  console.log('PASS / contextCompaction completed, same thread, test phrase retained')
} finally { client.close() }
