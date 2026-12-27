import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const home = process.env.CODEX_HOME || join(homedir(), '.codex')
export const root = process.env.PLUGIN_DATA || join(home, 'plugins', 'data', 'handoff-native-hutaodog-local')
export const settingsFile = join(root, 'settings.json')
// A separate reserve for gateways that count more than successful requests.
// A zero limit disables the reserve without changing Codex's own settings.
export const relayLimit = c => c.relayGuardAt ?? 80
export const relayDue = (s,c) => c.nativeCompactionEnabled && relayLimit(c)>0 &&
  s.step>0 && s.step+(s.retries??0)>=relayLimit(c)
export const guardFile = id => join(root,'desktop','thread-'+validId(id)+'.json')
export const heartbeatFile = join(root,'desktop','service.json')
export function guardStatus(id,now=Date.now()) {
  try {
    const beat=read(heartbeatFile), info=read(guardFile(id))
    if (!beat?.run || beat.run!==info?.run || !Number.isSafeInteger(beat.time) ||
        now<beat.time || now-beat.time>12000 || !Number.isSafeInteger(beat.pid) || beat.pid<=0) return null
    process.kill(beat.pid,0)
    return info
  } catch { return null }
}
export const defaults = Object.freeze({nativeCompactionEnabled:true, nativeTurnsSoft:85,
  nativeStepsSoft:94, nativeContextSoft:0.9})

export function validId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw Error('会话或预览编号无效')
  return id
}
export const stateFile = id => join(root, 'threads', 'thread-' + validId(id) + '.json')
export function read(file, fallback = null) {
  try { return JSON.parse(readFileSync(file, 'utf8')) }
  catch (err) { if (err.code === 'ENOENT') return fallback; throw err }
}
export function atomic(file, data) {
  mkdirSync(dirname(file), {recursive:true, mode:0o700})
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, data, {flag:'wx', mode:0o600})
    renameSync(tmp, file)
  } finally { rmSync(tmp, {force:true}) }
}
export const save = (file, obj) => atomic(file, JSON.stringify(obj, null, 2) + '\n')

// Hold this lock for local, synchronous read-modify-write only. Never wait for RPC under it.
export function locked(file, change) {
  mkdirSync(dirname(file), {recursive:true, mode:0o700})
  const lock = file + '.lock', end = Date.now() + 1500
  for (;;) {
    try { mkdirSync(lock); break }
    catch (err) {
      if (err.code !== 'EEXIST' || Date.now() > end) throw err
      try {
        if (Date.now() - statSync(lock).mtimeMs > 30000) {
          const stale = lock + '.' + randomUUID()
          renameSync(lock, stale)
          rmSync(stale, {recursive:true,force:true})
          continue
        }
      } catch (e) { if (e.code !== 'ENOENT') throw e }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15)
    }
  }
  try { return change() } finally { rmSync(lock, {recursive:true,force:true}) }
}
export function validate(c) {
  if (typeof c.nativeCompactionEnabled !== 'boolean' ||
      (c.stepContinuation!==undefined&&typeof c.stepContinuation!=='boolean') ||
      !Number.isSafeInteger(relayLimit(c)) || relayLimit(c)<0 || relayLimit(c)>1000000 ||
      ![c.nativeTurnsSoft,c.nativeStepsSoft].every(n=>Number.isSafeInteger(n) && n>0) ||
      !(Number.isFinite(c.nativeContextSoft) && c.nativeContextSoft > 0 && c.nativeContextSoft <= 1)) {
    throw Error('轮数与步数须为正整数，上下文百分比须大于 0 且不超过 100')
  }
  return c
}
export const config = () => validate({...defaults, ...read(settingsFile, {})})
export const updateConfig = patch => locked(settingsFile, () => {
  const next = validate({...config(), ...patch})
  save(settingsFile, next)
  return next
})

// A hook has no modelContextWindow field. Use only explicit numeric metadata in the
// user's own local config/catalog. Never interpret an unknown window as a full one.
export function windowFor(model) {
  try {
    const file = join(home, 'config.toml')
    if (!existsSync(file)) return null
    const top = readFileSync(file, 'utf8').split(/^\s*\[/m,1)[0]
    const explicit = /^\s*model_context_window\s*=\s*([\d_]+)/m.exec(top)?.[1]
    if (explicit) return Number(explicit.replaceAll('_','')) || null
    const path = /^\s*model_catalog_json\s*=\s*('.*?'|"(?:\\.|[^"\\])*")/m.exec(top)?.[1]
    if (!path) return null
    const catalog = path.startsWith('"') ? JSON.parse(path) : path.slice(1,-1)
    if (!/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(catalog)) return null
    const entry = read(catalog)?.models?.find(m=>m.slug===model)
    if (!Number.isSafeInteger(entry?.context_window) || entry.context_window<=0) return null
    const pct = entry.effective_context_window_percent ?? 100
    return pct>0 && pct<=100 ? Math.floor(entry.context_window*pct/100) : null
  } catch { return null }
}
