/**
 * 蓝奏云分享链接解析：文件夹列表 + 直链提取 + WAF(acw_sc__v2) 挑战处理
 *
 * 解析流程移植自开源实现 lanzou@0.1.2（MIT，Akinohra/lanzou），并改写了 HTTP 层：
 *   1. GET 分享页 → 取 fid / uid / t / k
 *   2. POST /filemoreajax.php 带密码取文件列表（自动翻页）
 *   3. GET 文件页 → /tp/... 跳转页 → vkjxld + hyggid 拼直链
 *   4. GET 直链 → 若返回加载页则再取 location.href，得到最终文件地址
 *
 * HTTP 层：原生（APK）走 CapacitorHttp 绕开 WebView 的 CORS；
 * 网页端退回 fetch（蓝奏云不返回 CORS 头，网页端通常不可用，失败时由调用方静默）。
 */

import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { compareVersion } from './version'

/** 站点校验用的移动端 UA：解析与下载直链都要带同一个，否则可能 403 */
export const LANZOU_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Mobile Safari/537.36'

/** 作者维护的蓝奏云更新目录 */
export const LANZOU_SHARE_URL = 'https://xybaiyang.lanzout.com/b0xxtpmve'
export const LANZOU_SHARE_PWD = 'a69h'

const DEFAULT_TIMEOUT = 15_000
/** 文件列表接口兜底域名：filemoreajax 是全局接口，任一存活子域都能查 */
const FALLBACK_HOSTS = ['ricarda.lanzouu.com', 'wwa.lanzouq.com', 'wwa.lanzouw.com']
/** 相邻请求至少间隔 1 秒，降低触发风控的概率 */
const MIN_GAP_MS = 1000
/** 直链有时效且绑定 IP/UA，缓存只留 5 分钟 */
const LINK_CACHE_MS = 5 * 60 * 1000

/** 解析错误（密码错误等）与网络错误区分开；code 用于让上层区分处理方式 */
class LanzouError extends Error {
  code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.code = code
  }
}

/** 蓝奏云对免费账号的限制：文件页返回「非会员不支持分享 apk 文件」 */
export const LANZOU_ERR_APK_BLOCKED = 'APK_BLOCKED'
export function lanzouErrorCode(e: unknown): string | undefined {
  return e instanceof LanzouError ? e.code : undefined
}

/** 判断文件页是否是「免费账号不能分享 APK」的提示页 */
export function isApkVipBlockedPage(html: string): boolean {
  return /非会员.{0,8}分享\s*apk/i.test(html) || /(?:不支持|不在支持|不再支持)\s*分享\s*apk/i.test(html)
}

/**
 * 是否是可当作安装包的蓝奏云文件：
 * 正常 .apk；免费账号可把安装包改名为 .apk.zip / .zip 上传（App 下载后无需解压）。
 */
export function isApkFileName(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower.endsWith('.apk')) return true
  if (/\.apk\.(?:zip|rar|7z)$/i.test(name)) return true
  return lower.endsWith('.zip') && /(影匣|reelvault|release)/i.test(name)
}

interface RawResponse {
  status: number
  headers: Record<string, string>
  text: string
  url: string
}

interface Ctx {
  timeout: number
  log: (msg: string) => void
}

function buildCtx(timeout = DEFAULT_TIMEOUT, debug = false): Ctx {
  return {
    timeout,
    log: debug ? (msg: string) => console.log('[lanzou]', msg) : () => {}
  }
}

// ----------------------------------------------------------------------------
// Cookie 容器（WAF 验证需要跨请求携带）
// ----------------------------------------------------------------------------

class CookieJar {
  private store = new Map<string, Map<string, string>>()

  set(domain: string, name: string, value: string) {
    const key = domain.toLowerCase().replace(/^\./, '')
    const bucket = this.store.get(key) ?? new Map<string, string>()
    bucket.set(name, value)
    this.store.set(key, bucket)
  }

  addFromResponse(setCookie: string | undefined, requestUrl: string) {
    if (!setCookie) return
    // CapacitorHttp 会把多个 Set-Cookie 用 ", " 拼成一行；按 "名字=" 边界切开
    for (const item of setCookie.split(/,\s*(?=[A-Za-z0-9_-]+=)/)) {
      const [pair] = item.split(';')
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      const domain = item.match(/domain=([^;]+)/i)?.[1].trim() ?? new URL(requestUrl).hostname
      this.set(domain, pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
    }
  }

  headerFor(url: string): string {
    const parts = new URL(url).hostname.toLowerCase().split('.')
    const cookies: string[] = []
    for (let i = 0; i < parts.length - 1; i += 1) {
      const bucket = this.store.get(parts.slice(i).join('.'))
      bucket?.forEach((value, name) => cookies.push(`${name}=${value}`))
    }
    return cookies.join('; ')
  }

  clear() {
    this.store.clear()
  }
}

const cookieJar = new CookieJar()
const linkCache = new Map<string, { url: string; at: number }>()
let lastRequestAt = 0

/** 清空模块级会话（换账号/测试时用） */
export function resetLanzouSession() {
  cookieJar.clear()
  linkCache.clear()
  lastRequestAt = 0
}

async function rateLimit() {
  const wait = lastRequestAt + MIN_GAP_MS - Date.now()
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  lastRequestAt = Date.now()
}

// ----------------------------------------------------------------------------
// WAF acw_sc__v2
// ----------------------------------------------------------------------------

/** 固定参数：40 位重排表与异或密钥 */
const ACW_POS = [
  15, 35, 29, 24, 33, 16, 1, 38, 10, 9, 19, 31, 40, 27, 22, 23, 25, 13, 6, 11, 39, 18, 20, 8, 14, 21,
  32, 26, 2, 30, 7, 4, 17, 5, 3, 28, 34, 37, 12, 36
]
const ACW_KEY = '3000176000856006061501533003690027800375'

const isAcwChallenge = (html: string) => html.includes('acw_sc__v2') && html.includes('arg1')

/** 本地计算 acw_sc__v2：按重排表重排 arg1(40 位 hex)，再与密钥逐字节异或 */
export function calcAcwScV2(arg1: string, pos: number[] = ACW_POS): string {
  const reordered = pos.map((p) => arg1[p - 1]).join('')
  const pairs = reordered.match(/../g) ?? []
  return pairs
    .map((pair, i) =>
      (parseInt(pair, 16) ^ parseInt(ACW_KEY.slice(i * 2, i * 2 + 2), 16))
        .toString(16)
        .padStart(2, '0')
    )
    .join('')
}

function solveAcwChallenge(html: string, url: string): boolean {
  const arg1 = html.match(/arg1\s*=\s*['"]([0-9A-Fa-f]{40})['"]/)?.[1]
  if (!arg1) return false
  const orderRaw = html.match(
    /var\s+\w+\s*=\s*\[((?:\s*(?:0x[\da-f]+|\d+)\s*,?)+)\]\s*,\s*\w+\s*=/i
  )?.[1]
  const order = orderRaw
    ? (orderRaw.match(/0x[\da-f]+|\d+/gi) ?? []).map((n) =>
        n.slice(0, 2).toLowerCase() === '0x' ? parseInt(n, 16) : Number(n)
      )
    : []
  cookieJar.set(
    new URL(url).hostname,
    'acw_sc__v2',
    calcAcwScV2(arg1, order.length === 40 ? order : ACW_POS)
  )
  return true
}

// ----------------------------------------------------------------------------
// HTTP 传输
// ----------------------------------------------------------------------------

function buildHeaders(url: string, referer?: string): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': LANZOU_UA }
  const cookie = cookieJar.headerFor(url)
  if (cookie) headers.Cookie = cookie
  if (referer) headers.Referer = referer
  return headers
}

async function rawRequest(
  method: 'GET' | 'POST',
  url: string,
  headers: Record<string, string>,
  data: string | undefined,
  timeout: number
): Promise<RawResponse> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.request({
      url,
      method,
      headers,
      data,
      responseType: 'text',
      connectTimeout: Math.min(timeout, 10_000),
      readTimeout: timeout
    })
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(res.headers ?? {})) out[k.toLowerCase()] = String(v)
    const payload = res.data as unknown
    return {
      status: res.status,
      headers: out,
      text: typeof payload === 'string' ? payload : payload == null ? '' : JSON.stringify(payload),
      url: typeof res.url === 'string' && res.url ? res.url : url
    }
  }

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: data,
      signal: ctrl.signal,
      cache: 'no-store',
      credentials: 'omit'
    })
    const out: Record<string, string> = {}
    res.headers.forEach((v, k) => {
      out[k.toLowerCase()] = v
    })
    return { status: res.status, headers: out, text: await res.text(), url: res.url || url }
  } finally {
    clearTimeout(timer)
  }
}

/** 发请求；命中 WAF 挑战页时算出 acw_sc__v2 写入 Cookie 后重试（最多 3 次） */
async function httpSend(
  method: 'GET' | 'POST',
  url: string,
  ctx: Ctx,
  data?: string,
  referer?: string,
  extra?: Record<string, string>
): Promise<RawResponse> {
  let last: RawResponse | null = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await rateLimit()
    const headers = buildHeaders(url, referer)
    if (data !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded'
    if (extra) Object.assign(headers, extra)
    const res = await rawRequest(method, url, headers, data, ctx.timeout)
    cookieJar.addFromResponse(res.headers['set-cookie'], url)
    last = res
    ctx.log(`${method} ${url} → ${res.status} (${res.text.length} 字符)`)
    if (!isAcwChallenge(res.text)) return res
    ctx.log(`命中 WAF 挑战页，计算 acw_sc__v2 后重试 (${attempt + 1}/3)`)
    if (!solveAcwChallenge(res.text, url)) return res
  }
  return last as RawResponse
}

// ----------------------------------------------------------------------------
// 页面参数提取
// ----------------------------------------------------------------------------

/** 从页面提取 key 对应的值（'key':value / key=value、带不带引号均可）；变量名回查 var 定义 */
export function extractParam(html: string, key: string): string | null {
  const m = html.match(new RegExp(`['"]?\\b${key}\\b['"]?\\s*[:=]\\s*(['"]?)([^,'";\\s}]+)`, 'i'))
  if (!m) return null
  const [, quote, raw] = m
  if (quote) return raw
  if (/^[A-Za-z_$][\w$]*$/.test(raw)) {
    return html.match(new RegExp(`var\\s+${raw}\\s*=\\s*['"]([^'"]+)['"]`))?.[1] ?? null
  }
  return raw
}

/** 解码 JS 字符串字面量：\uXXXX、\/ 与 \' \" \\ */
export function decodeJsString(raw: string): string {
  return raw
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\//g, '/')
    .replace(/\\(['"\\])/g, '$1')
}

/** 提取页面中某 JS 变量的全部字符串赋值，按出现顺序返回解码后的值 */
export function jsVarAssignments(html: string, name: string): string[] {
  const re = new RegExp(`(?<![\\w$.])(?:(?:var|let|const)\\s+)?${name}\\s*=\\s*(['"])((?:\\\\.|(?!\\1)[^])*)\\1`, 'g')
  return [...html.matchAll(re)].map((m) => decodeJsString(m[2]))
}

/** 新版页面直链提取：vkjxld(域名路径) + hyggid(查询串) + 可选 lanosso 后缀，多次赋值取末次 */
export function extractScriptDirectUrl(html: string): string | null {
  const bases = jsVarAssignments(html, 'vkjxld')
  const queries = jsVarAssignments(html, 'hyggid')
  const base = bases[bases.length - 1]
  const query = queries[queries.length - 1]
  if (!base || !query || !/^https?:\/\//i.test(base)) return null
  const lanosso = jsVarAssignments(html, 'lanosso').find(Boolean) ?? ''
  const url = base + query + lanosso
  return /^https?:\/\//i.test(url) ? url : null
}

const TIME_UNITS: Record<string, number> = {
  秒: 1000,
  分钟: 60_000,
  小时: 3_600_000,
  天: 86_400_000
}

/** 站点时间字符串转时间戳（"3 小时前"/"昨天 20:31"/"2026-09-07"），无法解析返回 0 */
export function parseSiteTime(raw: string): number {
  if (!raw) return 0
  const rel = raw.match(/(\d+)\s*(秒|分钟|小时|天)前/)
  if (rel) return Date.now() - Number(rel[1]) * (TIME_UNITS[rel[2]] ?? 0)
  const day = raw.match(/(昨天|前天)\s*(\d{1,2}):(\d{2})/)
  if (day) {
    const d = new Date(Date.now() - (day[1] === '昨天' ? 1 : 2) * 86_400_000)
    d.setHours(Number(day[2]), Number(day[3]), 0, 0)
    return d.getTime()
  }
  if (raw.includes('刚刚')) return Date.now()
  const s = raw.replace(/\//g, '-')
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s} 00:00` : s).getTime() || 0
}

/** 统一格式化为 "YYYY-MM-DD HH:mm"，无法解析则原样返回 */
export function absTime(raw: string): string {
  const ts = parseSiteTime(raw)
  if (!ts) return raw
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 从文件名里抠版本号：优先 v1.2.3，其次任意 x.y(.z)；取不到返回 null */
export function parseVersionFromName(name: string): string | null {
  const withV = name.match(/[vV]\s*(\d+(?:\.\d+)+)/)
  if (withV) return withV[1]
  const bare = name.match(/(?:^|[^\d.])(\d+(?:\.\d+)+)(?!\.?\d)/)
  return bare ? bare[1] : null
}

// ----------------------------------------------------------------------------
// 文件夹列表
// ----------------------------------------------------------------------------

interface FolderParams {
  lx: string
  fid: string
  uid: string
  rep: string
  t: string
  k: string
  up: string
  ls: string
  pwd: string
}

export interface LanzouRawFile {
  id: string
  name: string
  size: string
  time: string
}

interface AjaxFile {
  id?: string
  name_all?: string
  size?: string
  time?: string
}

async function prepareFolder(url: string, pwd: string, ctx: Ctx): Promise<FolderParams> {
  ctx.log(`获取分享页: ${url}`)
  const res = await httpSend('GET', url, ctx)
  const html = res.text
  const get = (key: string) => extractParam(html, key)
  const fid = get('fid')
  const t = get('t') ?? html.match(/var\s+\w+\s*=\s*['"](\d{10})['"]/)?.[1] ?? null
  const k = get('k')
  if (!fid || !t || !k) throw new Error(`无法从分享页提取参数 fid=${fid} t=${t} k=${k}`)
  return {
    lx: get('lx') ?? '2',
    fid,
    uid: get('uid') ?? '0',
    rep: get('rep') ?? '0',
    t,
    k,
    up: get('up') ?? '1',
    ls: get('ls') ?? '1',
    pwd
  }
}

/** 请求单页文件列表：zt=1 返回文件，zt=2 返回 []，其余返回 null（由调用方重试） */
async function fetchFilePage(
  data: FolderParams,
  pg: number,
  host: string,
  ctx: Ctx
): Promise<LanzouRawFile[] | null> {
  const hosts = FALLBACK_HOSTS.includes(host) ? FALLBACK_HOSTS : [host, ...FALLBACK_HOSTS]
  for (const h of hosts) {
    try {
      ctx.log(`请求文件列表 第${pg}页 @ ${h}`)
      const body = new URLSearchParams({ ...data, pg: String(pg) }).toString()
      const res = await httpSend('POST', `https://${h}/filemoreajax.php`, ctx, body)
      let parsed: { zt?: number | string; info?: string; text?: AjaxFile[] | unknown }
      try {
        parsed = JSON.parse(res.text)
      } catch {
        ctx.log(`列表响应不是 JSON: ${res.text.slice(0, 160)}`)
        continue
      }
      const zt = Number(parsed.zt)
      if (!Number.isFinite(zt)) continue
      if (zt === 1) {
        const list = Array.isArray(parsed.text) ? (parsed.text as AjaxFile[]) : []
        return list
          .filter((f): f is AjaxFile & { id: string; name_all: string } =>
            Boolean(f?.id && f.id !== '-1' && f.name_all)
          )
          .map((f) => ({ id: f.id, name: f.name_all, size: f.size ?? '', time: f.time ?? '' }))
      }
      if (zt === 2) return []
      if (zt === 3) throw new LanzouError(parsed.info || '密码不正确')
      ctx.log(`触发频率限制或未知状态(zt=${parsed.zt}): ${parsed.info ?? ''}`)
      return null
    } catch (e) {
      if (e instanceof LanzouError) throw e
      ctx.log(`域名 ${h} 请求失败: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return null
}

async function fetchFolderFiles(url: string, pwd: string, ctx: Ctx): Promise<LanzouRawFile[]> {
  const data = await prepareFolder(url, pwd, ctx)
  const host = new URL(url).host
  const files: LanzouRawFile[] = []
  for (let pg = 1; pg <= 30; pg += 1) {
    let page: LanzouRawFile[] | null = null
    for (let retry = 0; retry < 4 && page === null; retry += 1) {
      if (retry > 0) await new Promise((resolve) => setTimeout(resolve, retry * 2000))
      page = await fetchFilePage(data, pg, host, ctx)
    }
    if (!page || page.length === 0) break
    files.push(...page)
    if (page.length < 50) break
  }
  return files
}

// ----------------------------------------------------------------------------
// 直链提取
// ----------------------------------------------------------------------------

async function resolveLoadingPage(url: string, referer: string, ctx: Ctx): Promise<string> {
  const res = await httpSend('GET', url, ctx, undefined, referer, {
    Range: 'bytes=0-4095',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  })
  const contentType = res.headers['content-type'] ?? ''
  if (!/text\/html/i.test(contentType)) return res.url || url
  const html = res.text
  const next =
    html.match(/location\.(?:href\s*=|replace\()\s*["']([^"']+)["']/)?.[1] ??
    html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]+url=([^"'>\s]+)/i)?.[1]
  if (!next) return res.url || url
  return /^https?:\/\//i.test(next) ? next : new URL(next, url).href
}

async function processDownloadPage(
  tp: string,
  host: string,
  filePageUrl: string,
  ctx: Ctx
): Promise<string> {
  const tpUrl = /^https?:\/\//i.test(tp) ? tp : `https://${host}${tp}`
  const res = await httpSend('GET', tpUrl, ctx, undefined, filePageUrl)
  const html = res.text
  const direct = extractScriptDirectUrl(html)
  if (direct) return resolveLoadingPage(direct, tpUrl, ctx)
  const link =
    html.match(/var\s+\w+\s*=\s*'(https?:\/\/[^']+\/file\/[^']*)'/)?.[1] ??
    html.match(/location\.(?:href\s*=|replace\()\s*["']([^"']+)["']/)?.[1] ??
    html.match(/<iframe[^>]+src="([^"]+)"/)?.[1]
  if (!link) throw new Error('下载页未找到直链，页面结构可能已变更')
  return /^https?:\/\//i.test(link) ? link : new URL(link, tpUrl).href
}

async function getFinalLink(id: string, host: string, ctx: Ctx, referer: string): Promise<string> {
  const filePageUrl = `https://${host}/${id}`
  const res = await httpSend('GET', filePageUrl, ctx, undefined, referer)
  const html = res.text
  if (isAcwChallenge(html)) throw new LanzouError('文件页被安全验证拦截')
  if (isApkVipBlockedPage(html)) {
    throw new LanzouError(
      '蓝奏云免费账号已不支持分享 APK 文件（需开通会员）。请改用 GitHub 下载，或把安装包改名为 .zip（如 影匣-v1.6.2-release.apk.zip）后重新上传。',
      LANZOU_ERR_APK_BLOCKED
    )
  }
  const direct = extractScriptDirectUrl(html)
  if (direct) return resolveLoadingPage(direct, filePageUrl, ctx)
  const tp =
    html.match(/\b(?:link|submit)\.href\s*=\s*(['"])(.*?)\1/s)?.[2] ??
    html.match(/<a\b(?=[^>]*\bid=["'](?:downurl|ddown)["'])(?=[^>]*\bhref=["']([^"']+)["'])[^>]*>/i)?.[1] ??
    html.match(/<iframe[^>]+src="([^"]+)"/)?.[1]
  if (!tp || tp.startsWith('/#')) {
    throw new Error('文件页未找到下载入口，链接可能已失效或需要密码')
  }
  ctx.log(`文件 ${id} 跳转链接: ${tp}`)
  return processDownloadPage(decodeJsString(tp), host, filePageUrl, ctx)
}

// ----------------------------------------------------------------------------
// 对外：检查更新 / 解析下载直链
// ----------------------------------------------------------------------------

export interface LanzouApk {
  fileId: string
  fileName: string
  /** 站点原始大小文案，如 "2.88 M" */
  size: string
  /** 归一化后的上传时间 YYYY-MM-DD HH:mm */
  uploadTime: string
  /** 从文件名解析的版本号；解析不到为 null */
  version: string | null
  host: string
  /** 所在分享页地址（解析直链时作为 Referer） */
  folderUrl: string
}

export type LanzouCheck =
  | { kind: 'available'; apk: LanzouApk }
  | { kind: 'latest'; apk: LanzouApk | null }
  | { kind: 'empty' }
  | { kind: 'error'; message: string }

export interface LanzouCheckOptions {
  /** 当前安装的版本号，用于判断是否有更新 */
  currentVersion: string
  /** 当前版本构建日期（YYYY-MM-DD）：文件名里没有版本号时按上传时间兜底 */
  builtAt?: string
  url?: string
  pwd?: string
  timeout?: number
  debug?: boolean
}

function pickApk(files: LanzouRawFile[]): { raw: LanzouRawFile; version: string | null } | null {
  const apks = files.filter((f) => isApkFileName(f.name))
  if (!apks.length) return null
  // 优先 release 包，避免误挑 debug 包
  const releases = apks.filter((f) => /release/i.test(f.name))
  const pool = releases.length ? releases : apks

  let best: { raw: LanzouRawFile; version: string } | null = null
  for (const f of pool) {
    const version = parseVersionFromName(f.name)
    if (!version) continue
    if (!best || compareVersion(version, best.version) > 0) best = { raw: f, version }
  }
  if (best) return best

  // 文件名里都没有版本号：取上传时间最新的那个，是否新版本由上传时间兜底判断
  const newest = pool.reduce((a, b) => (parseSiteTime(b.time) > parseSiteTime(a.time) ? b : a))
  return { raw: newest, version: null }
}

/** 检查蓝奏云更新目录里是否有比当前版本更新的 APK（不会抛异常） */
export async function checkLanzouUpdate(opts: LanzouCheckOptions): Promise<LanzouCheck> {
  const ctx = buildCtx(opts.timeout, opts.debug)
  const url = opts.url ?? LANZOU_SHARE_URL
  const pwd = opts.pwd ?? LANZOU_SHARE_PWD
  try {
    const files = await fetchFolderFiles(url, pwd, ctx)
    const picked = pickApk(files)
    if (!picked) return { kind: 'empty' }
    const apk: LanzouApk = {
      fileId: picked.raw.id,
      fileName: picked.raw.name,
      size: picked.raw.size,
      uploadTime: picked.raw.time ? absTime(picked.raw.time) : '',
      version: picked.version,
      host: new URL(url).host,
      folderUrl: url
    }
    if (apk.version) {
      return compareVersion(apk.version, opts.currentVersion) > 0
        ? { kind: 'available', apk }
        : { kind: 'latest', apk }
    }
    const built = opts.builtAt ? new Date(`${opts.builtAt}T00:00:00`).getTime() : 0
    const uploaded = parseSiteTime(picked.raw.time)
    return uploaded > built ? { kind: 'available', apk } : { kind: 'latest', apk }
  } catch (e) {
    return { kind: 'error', message: e instanceof Error ? e.message : String(e) }
  }
}

/** 解析某个文件的最终下载直链（结果缓存 5 分钟） */
export async function resolveLanzouDownload(apk: LanzouApk, debug = false): Promise<string> {
  const hit = linkCache.get(apk.fileId)
  if (hit && Date.now() - hit.at < LINK_CACHE_MS) return hit.url
  const ctx = buildCtx(DEFAULT_TIMEOUT, debug)
  const url = await getFinalLink(apk.fileId, apk.host, ctx, apk.folderUrl || LANZOU_SHARE_URL)
  linkCache.set(apk.fileId, { url, at: Date.now() })
  return url
}

/** 系统下载器抓蓝奏云 CDN 直链时必须携带的请求头 */
export function lanzouDownloadHeaders(): Record<string, string> {
  return { 'User-Agent': LANZOU_UA }
}
