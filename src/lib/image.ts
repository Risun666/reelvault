/** 封面处理：本地压缩、远程抓取 */

import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { fallbackImageUrl } from './tmdb'

const MAX_EDGE = 720
const QUALITY = 0.82

/** 把任意图片压成体积可控的 JPEG Blob */
export async function compressImage(input: Blob, maxEdge = MAX_EDGE, quality = QUALITY): Promise<Blob> {
  if (input.type === 'image/gif') return input
  const bitmap = await loadBitmap(input)
  const { width, height } = bitmap
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return input
  ctx.drawImage(bitmap, 0, 0, w, h)
  if ('close' in bitmap) (bitmap as ImageBitmap).close()

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', quality)
  )
  return blob ?? input
}

async function loadBitmap(input: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(input)
    } catch {
      /* fallback below */
    }
  }
  const url = URL.createObjectURL(input)
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('image decode failed'))
      img.src = url
    })
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
}

/** 抓取远程海报，失败返回 null（离线或被 CORS 拦截时静默降级） */
export async function fetchRemoteImage(
  url: string | undefined,
  maxEdge = MAX_EDGE
): Promise<Blob | null> {
  if (!url) return null
  // 主域名抓不到就换官方另一组图片域名再试一次
  const candidates = [url]
  const alt = fallbackImageUrl(url)
  if (alt && alt !== url) candidates.push(alt)

  for (const target of candidates) {
    const blob = await fetchOnce(target, maxEdge)
    if (blob) return blob
  }
  return null
}

async function fetchOnce(url: string, maxEdge: number): Promise<Blob | null> {
  // 1) 原生环境走 CapacitorHttp：由原生层发请求，不受 WebView 的 CORS 限制，
  //    这也是「封面在 App 里始终缓存不下来、每次启动都重新下载」的根因修复。
  const native = await nativeGetImageRaw(url)
  if (native) return safeCompress(native, maxEdge)

  // 2) 网页 / 原生失败时退回普通 fetch
  try {
    const res = await fetch(url, { mode: 'cors', cache: 'force-cache' })
    if (!res.ok) return null
    const raw = await res.blob()
    if (!raw.type.startsWith('image/')) return null
    return safeCompress(raw, maxEdge)
  } catch {
    return null
  }
}

async function safeCompress(blob: Blob, maxEdge: number): Promise<Blob | null> {
  try {
    return await compressImage(blob, maxEdge)
  } catch {
    return blob
  }
}

function base64ToBlob(b64: string, mime: string): Blob {
  const body = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64
  const bin = atob(body)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

/** 原生层抓取远程图片原始二进制（不压缩，供保存图片用） */
async function nativeGetImageRaw(url: string, readTimeout = 20000): Promise<Blob | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    const res = await CapacitorHttp.get({
      url,
      responseType: 'blob',
      connectTimeout: 8000,
      readTimeout
    })
    if (res.status < 200 || res.status >= 300) return null
    const header = (res.headers?.['content-type'] ?? res.headers?.['Content-Type'] ?? '') as string
    const mime = header.split(';')[0].trim() || 'image/jpeg'
    if (!mime.startsWith('image/')) return null
    const data = res.data as unknown
    if (typeof data === 'string') return base64ToBlob(data, mime)
    if (data instanceof Blob) return data
    return null
  } catch {
    return null
  }
}

/**
 * 抓取远程图片原始二进制（不压缩），用于「保存封面 / 剧照」。
 * 原生端走 CapacitorHttp 绕开 CORS；网页端走普通 fetch。
 */
export async function fetchRemoteImageBlob(url: string | undefined): Promise<Blob | null> {
  if (!url) return null
  const candidates = [url]
  const alt = fallbackImageUrl(url)
  if (alt && alt !== url) candidates.push(alt)
  for (const target of candidates) {
    const native = await nativeGetImageRaw(target)
    if (native) return native
    try {
      const res = await fetch(target, { mode: 'cors', cache: 'force-cache' })
      if (!res.ok) continue
      const raw = await res.blob()
      if (raw.size > 0) return raw
    } catch {
      /* 试下一个域名 */
    }
  }
  return null
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('read failed'))
    reader.readAsDataURL(blob)
  })
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [head, body] = dataUrl.split(',')
  const mime = /data:(.*?);base64/.exec(head)?.[1] ?? 'image/jpeg'
  const bytes = atob(body)
  const out = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) out[i] = bytes.charCodeAt(i)
  return new Blob([out], { type: mime })
}
