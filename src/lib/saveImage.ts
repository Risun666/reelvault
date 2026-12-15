/** 保存封面 / 剧照到手机相册（网页端退化为浏览器下载） */

import { getPosterBlob, type Zone } from './db'
import { blobToDataUrl, fetchRemoteImageBlob } from './image'
import { extFor, safeFileName, upgradeImageUrl } from './imageName'
import { isAndroid, saveImageToAlbum } from './native'
import { stillStoreKey } from './stills'
import type { TitleItem } from '../types'

export interface SavedImage {
  /** album：存进了系统相册；download：浏览器下载 */
  where: 'album' | 'download'
  name: string
}

/** 把 Blob 存到相册（安卓原生）或触发浏览器下载 */
export async function saveImageBlob(blob: Blob, fileName: string): Promise<SavedImage> {
  const name = safeFileName(fileName)
  const mime = blob.type || 'image/jpeg'
  if (isAndroid) {
    const dataUrl = await blobToDataUrl(blob)
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
    await saveImageToAlbum(base64, name, mime)
    return { where: 'album', name }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
  return { where: 'download', name }
}

async function loadPosterForSave(
  zone: Zone,
  item: Pick<TitleItem, 'id' | 'title' | 'posterRemote' | 'hasLocalPoster'>
): Promise<{ blob: Blob; sourceUrl?: string }> {
  // 本地已缓存的封面优先（离线可存）
  const local = await getPosterBlob(zone, item.id).catch(() => undefined)
  if (local) return { blob: local }
  if (item.posterRemote) {
    const upgraded = upgradeImageUrl(item.posterRemote)
    const remote =
      (await fetchRemoteImageBlob(upgraded)) ?? (await fetchRemoteImageBlob(item.posterRemote))
    if (remote) return { blob: remote, sourceUrl: item.posterRemote }
  }
  throw new Error('没有可保存的封面')
}

/** 保存影片封面；隐私区使用不含片名的中性文件名，避免在相册里暴露内容 */
export async function savePosterImage(
  zone: Zone,
  item: Pick<TitleItem, 'id' | 'title' | 'posterRemote' | 'hasLocalPoster'>
): Promise<SavedImage> {
  const { blob, sourceUrl } = await loadPosterForSave(zone, item)
  const ext = extFor(blob, sourceUrl ?? item.posterRemote)
  const name =
    zone === 'vault'
      ? `影匣-隐私封面-${Date.now()}.${ext}`
      : `影匣-${safeFileName(item.title || '影片')}-封面.${ext}`
  return saveImageBlob(blob, name)
}

/** 保存单张剧照（本地库或网页图片均可） */
export async function saveStillImage(
  zone: Zone,
  entry: string,
  title?: string,
  index?: number
): Promise<SavedImage> {
  const key = stillStoreKey(entry)
  let blob: Blob | undefined
  if (key) {
    blob = await getPosterBlob(zone, key).catch(() => undefined)
    if (!blob) throw new Error('本地剧照已丢失')
  } else {
    blob = (await fetchRemoteImageBlob(entry)) ?? undefined
    if (!blob) throw new Error('图片加载失败，请检查网络后重试')
  }
  const ext = extFor(blob, entry)
  const name =
    zone === 'vault'
      ? `影匣-隐私剧照-${Date.now()}.${ext}`
      : `影匣-${safeFileName(title || '影片')}-剧照${index ? `-${index}` : ''}.${ext}`
  return saveImageBlob(blob, name)
}
