import {createInterface} from 'node:readline'
import {changePreferences,makeReader} from './meter-reader.mjs'
const sample=makeReader()
function handle(line) {
  try {
    const msg=JSON.parse(line)
    if (msg.action==='set') {
      try {return {...changePreferences(msg),source:'saved'}}
      catch {return {source:'saveError'}}
    }
    return sample()
  } catch {return {source:'unavailable'}}
}
if (process.argv.includes('--probe')) console.log(JSON.stringify(handle('{}')))
else {
  const input=createInterface({input:process.stdin,terminal:false})
  for await(const line of input) console.log(JSON.stringify(handle(line)))
}
