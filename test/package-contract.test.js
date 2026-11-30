import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { normalizeConfig } from '../index.js'

const root = new URL('../', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))

test('fresh-install defaults match the shipped enabled 85/94/90% preset', () => {
  const config = normalizeConfig({})
  assert.equal(config.nativeCompactionEnabled, true)
  assert.deepEqual([config.nativeTurnsSoft, config.nativeStepsSoft, config.nativeContextSoft], [85, 94, .9])
  const patch = readFileSync(new URL('cordis.patch.yml', root), 'utf8')
  for (const expected of ['nativeCompactionEnabled: true', 'nativeTurnsSoft: 85', 'nativeStepsSoft: 94', 'nativeContextSoft: 0.90']) {
    assert.ok(patch.includes(expected), `missing default ${expected}`)
  }
})

test('every exported runtime resource and bundle patch exists in the distribution', () => {
  for (const path of [manifest.exports['.'], manifest.exports['./client'], manifest.exports['./icon'], manifest.dsh.bundle.patch, './native-compaction.js']) {
    assert.ok(statSync(new URL(path, root)).isFile(), path)
  }
  for (const lang of ['zh', 'en']) {
    const locale = JSON.parse(readFileSync(new URL(`locale/${lang}.json`, root), 'utf8'))
    assert.ok(locale.meta.title.trim())
    assert.ok(locale.meta.description.trim())
  }
  const icon = readFileSync(new URL(manifest.exports['./icon'], root), 'utf8')
  assert.match(icon, /<svg\b/)
  assert.ok(Buffer.byteLength(icon) < 256 * 1024)
})

test('package never ships credentials, absolute machine paths or install scripts', () => {
  assert.equal(manifest.scripts?.postinstall, undefined)
  assert.equal(manifest.scripts?.preinstall, undefined)
  const runtimeFiles = ['index.js', 'native-compaction.js', 'client.js', 'cordis.patch.yml', 'package.json']
  for (const path of runtimeFiles) {
    const text = readFileSync(new URL(path, root), 'utf8')
    assert.doesNotMatch(text, /[A-Z]:[\\/](?:Users|ddddddd|ruanjian)[\\/]/i, path)
    assert.doesNotMatch(text, /gh[oprsu]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{24,}/, path)
  }
})
