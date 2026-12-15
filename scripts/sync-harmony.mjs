/* 把 Vite 生产构建产物同步进鸿蒙 rawfile 目录
 * 用法：npm run harmony:sync（内部会先执行 npm run build）
 */
import {
  cpSync,
  mkdirSync,
  existsSync,
  readdirSync,
  statSync,
  unlinkSync,
  rmdirSync
} from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dist = `${root}/dist`
const rawfile = `${root}/harmony/entry/src/main/resources/rawfile`

if (!existsSync(dist) || !existsSync(`${dist}/index.html`)) {
  console.error('未找到 dist/index.html，请先执行 npm run build')
  process.exit(1)
}

/** 逐文件清理旧产物：不用整目录递归删除，避开部分环境对目录删除的拦截 */
function clearDir(dir) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    const p = `${dir}/${name}`
    if (statSync(p).isDirectory()) {
      clearDir(p)
      try {
        rmdirSync(p)
      } catch {
        /* 非空目录忽略 */
      }
    } else {
      unlinkSync(p)
    }
  }
}

clearDir(rawfile)
mkdirSync(rawfile, { recursive: true })
cpSync(dist, rawfile, { recursive: true, force: true })

// rawfile 里的资源通过 $rawfile('assets/xx') 相对 index.html 引用，
// vite base 为 './'，产物内已经是相对路径，直接可用。
console.log('已同步 dist ->', rawfile)
console.log(`rawfile 顶层条目：${readdirSync(rawfile).length}`)
