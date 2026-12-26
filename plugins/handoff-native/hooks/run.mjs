import {handle} from '../lib/meter.mjs'

try {
  process.stdin.setEncoding('utf8')
  let input=''
  for await (const chunk of process.stdin) {
    if (input.length+chunk.length>8*1024*1024) throw Error('input limit')
    input+=chunk
  }
  const result=handle(JSON.parse(input),process.env.HANDOFF_NATIVE_MANAGED==='1')
  if (result) process.stdout.write(JSON.stringify(result))
} catch {
  // A metering error must never interrupt a task, append messages, or expose input.
  process.stderr.write('handoff-native: 本次计数未保存，原任务继续。\n')
}
