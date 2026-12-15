/** 图片文件名 / 地址的小工具（纯函数，方便单测） */

/** 去掉文件名里不允许的字符，并限制长度 */
export function safeFileName(input: string): string {
  return (
    input
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40) || 'image'
  )
}

/** 根据 Blob 的 MIME 或原始网址推断扩展名 */
export function extFor(blob: Blob, fallbackUrl?: string): string {
  const t = (blob.type || '').toLowerCase()
  if (t.includes('png')) return 'png'
  if (t.includes('webp')) return 'webp'
  if (t.includes('gif')) return 'gif'
  if (t.includes('jpeg') || t.includes('jpg')) return 'jpg'
  const m = fallbackUrl ? /\.(png|jpe?g|webp|gif)(?:\?|#|$)/i.exec(fallbackUrl) : null
  if (m) return m[1].toLowerCase().replace('jpeg', 'jpg')
  return 'jpg'
}

/**
 * 下载 TMDB 图片时把尺寸提一档到 w780（路径形如 /t/p/w500/xxx.jpg），
 * 非 TMDB 地址或不匹配时原样返回。
 */
export function upgradeImageUrl(url: string, size = 'w780'): string {
  return url.replace(/\/t\/p\/(w\d+|original)\//, `/t/p/${size}/`)
}
