/**
 * 最小回归测试：只覆盖不依赖浏览器的纯函数，改完代码跑 `npm test` 即可。
 * 用 esbuild 把 TS 源码临时打包到系统临时目录再 import，测完自动清理。
 */

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const dir = mkdtempSync(join(tmpdir(), 'rv-test-'))

async function bundle(entry, outName) {
  const outfile = join(dir, outName)
  await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'error'
  })
  return import(pathToFileURL(outfile).href)
}

const lanzou = await bundle('src/lib/lanzou.ts', 'lanzou.mjs')
const version = await bundle('src/lib/version.ts', 'version.mjs')
const reminder = await bundle('src/lib/backupReminder.ts', 'reminder.mjs')
const imageName = await bundle('src/lib/imageName.ts', 'imageName.mjs')

after(() => {
  rmSync(dir, { recursive: true, force: true })
})

function makeStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  }
}

/* ----------------------------- 版本比较 ----------------------------- */

test('compareVersion：语义化版本比较', () => {
  assert.ok(version.compareVersion('1.6.1', '1.6.0') > 0)
  assert.equal(version.compareVersion('v1.6.0', '1.6.0'), 0)
  assert.ok(version.compareVersion('1.10', '1.9') > 0)
  assert.ok(version.compareVersion('1.5.0', '1.6.0.1') < 0)
})

/* --------------------------- 蓝奏云解析纯函数 --------------------------- */

test('parseVersionFromName：从更新包文件名识别版本号', () => {
  assert.equal(lanzou.parseVersionFromName('影匣-v1.6.1-release.apk'), '1.6.1')
  assert.equal(lanzou.parseVersionFromName('reelvault-1.7.0.apk'), '1.7.0')
  assert.equal(lanzou.parseVersionFromName('影匣-1.6.apk'), '1.6')
  assert.equal(lanzou.parseVersionFromName('app-release.apk'), null)
  assert.equal(lanzou.parseVersionFromName('x264-1080p.apk'), null)
})

test('isApkFileName：支持 .apk 及改名成 .zip 上传的安装包', () => {
  assert.equal(lanzou.isApkFileName('影匣-v1.6.2-release.apk'), true)
  assert.equal(lanzou.isApkFileName('影匣-v1.6.2-release.apk.zip'), true)
  assert.equal(lanzou.isApkFileName('reelvault-1.6.2.zip'), true)
  assert.equal(lanzou.isApkFileName('壁纸.zip'), false)
  assert.equal(lanzou.isApkFileName('影匣-v1.6.2-release.exe'), false)
})

test('isApkVipBlockedPage：识别免费账号不能分享 APK 的提示页', () => {
  assert.equal(
    lanzou.isApkVipBlockedPage('<div class="fbox">非会员不在支持分享apk文件，请先开通会员</div>'),
    true
  )
  assert.equal(lanzou.isApkVipBlockedPage('<html><body>正常文件页</body></html>'), false)
})

test('calcAcwScV2：WAF 挑战输出 40 位十六进制', () => {
  const out = lanzou.calcAcwScV2('4781EEAC0A857158E10400C1D5AB25D62EB63B8C')
  assert.match(out, /^[0-9a-f]{40}$/)
})

test('parseSiteTime：绝对日期与相对时间', () => {
  assert.equal(lanzou.parseSiteTime(''), 0)
  assert.equal(lanzou.parseSiteTime('2026-09-07'), new Date('2026-09-07 00:00').getTime())
  const now = Date.now()
  const t = lanzou.parseSiteTime('3 小时前')
  assert.ok(Math.abs(now - 3 * 3600 * 1000 - t) < 2000)
})

/* ----------------------------- 备份提醒 ----------------------------- */

const DAY = 24 * 60 * 60 * 1000
const NOW = 1_800_000_000_000

test('备份提醒：从未备份时提醒，空片库不提醒', () => {
  globalThis.localStorage = makeStorage()
  const s = reminder.evaluateBackupReminder(3, NOW)
  assert.equal(s.show, true)
  assert.equal(s.never, true)
  assert.equal(reminder.evaluateBackupReminder(0, NOW).show, false)
})

test('备份提醒：刚备份过不提醒，超过 14 天提醒', () => {
  globalThis.localStorage = makeStorage()
  reminder.markBackupDone(10, NOW)
  assert.equal(reminder.evaluateBackupReminder(10, NOW + 5 * DAY).show, false)
  const s = reminder.evaluateBackupReminder(10, NOW + 15 * DAY)
  assert.equal(s.show, true)
  assert.equal(s.never, false)
  assert.equal(s.daysAgo, 15)
})

test('备份提醒：备份后新增 20 部会提前提醒', () => {
  globalThis.localStorage = makeStorage()
  reminder.markBackupDone(10, NOW)
  assert.equal(reminder.evaluateBackupReminder(29, NOW + DAY).show, false)
  const s = reminder.evaluateBackupReminder(30, NOW + DAY)
  assert.equal(s.show, true)
  assert.equal(s.newCount, 20)
})

test('备份提醒：稍后提醒期间不显示，过期后恢复', () => {
  globalThis.localStorage = makeStorage()
  reminder.snoozeBackupReminder(3, NOW)
  assert.equal(reminder.evaluateBackupReminder(3, NOW + DAY).show, false)
  assert.equal(reminder.evaluateBackupReminder(3, NOW + 4 * DAY).show, true)
})

/* ----------------------------- 图片文件名 ----------------------------- */

test('safeFileName：去掉非法字符、限制长度、空值兜底', () => {
  assert.equal(imageName.safeFileName(' 影匣: 第一部/测试? '), '影匣 第一部 测试')
  assert.equal(imageName.safeFileName('   '), 'image')
  assert.ok(imageName.safeFileName('a'.repeat(80)).length <= 40)
})

test('extFor：按 MIME 或网址推断扩展名', () => {
  assert.equal(imageName.extFor(new Blob([], { type: 'image/png' })), 'png')
  assert.equal(imageName.extFor(new Blob([], { type: '' }), 'https://x.test/a.webp?x=1'), 'webp')
  assert.equal(imageName.extFor(new Blob([])), 'jpg')
})

test('upgradeImageUrl：只提升 TMDB 尺寸路径', () => {
  assert.equal(
    imageName.upgradeImageUrl('https://image.tmdb.org/t/p/w500/abc.jpg'),
    'https://image.tmdb.org/t/p/w780/abc.jpg'
  )
  assert.equal(
    imageName.upgradeImageUrl('https://image.tmdb.org/t/p/original/abc.jpg'),
    'https://image.tmdb.org/t/p/w780/abc.jpg'
  )
  assert.equal(
    imageName.upgradeImageUrl('https://example.com/a/w500/b.jpg'),
    'https://example.com/a/w500/b.jpg'
  )
})
