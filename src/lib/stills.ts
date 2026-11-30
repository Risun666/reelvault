import { compressImage } from './image'
import {
  db,
  getPosterBlob,
  putPoster,
  posterUrl,
  removePosterKeys,
  type Zone
} from './db'

/**
 * 剧照的两种来源共用同一个 `TitleItem.stills: string[]` 字段：
 *  - 网页图片：直接存 `https://…`
 *  - 本地图片：存 `local:still:<titleId>:<随机后缀>`，真正的图存在本区 posters 表里
 *
 * 这样不用给数据库加新表（隐私区/公开区本来就各有一套 posters），
 * 备份、导出、移动的逻辑也能沿用同一套 key。
 */
export const LOCAL_STILL_PREFIX = 'local:'

export function isLocalStill(entry: string): boolean {
  return entry.startsWith(LOCAL_STILL_PREFIX)
}

/** `local:still:xxx` -> `still:xxx`（posters 表里的 key） */
export function stillStoreKey(entry: string): string | null {
  return isLocalStill(entry) ? entry.slice(LOCAL_STILL_PREFIX.length) : null
}

export function makeLocalStillEntry(titleId: string): string {
  const rand = Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4)
  return `${LOCAL_STILL_PREFIX}still:${titleId}:${rand}`
}

/** 把手机相册里的图片压缩后写进本区 posters 表，返回可直接塞进 stills 的条目 */
export async function addLocalStills(
  zone: Zone,
  titleId: string,
  files: File[],
  maxEdge = 1280
): Promise<string[]> {
  const out: string[] = []
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue
    try {
      const blob = await compressImage(file, maxEdge, 0.8)
      const entry = makeLocalStillEntry(titleId)
      const key = stillStoreKey(entry)
      if (!key) continue
      await putPoster(zone, key, blob)
      out.push(entry)
    } catch {
      /* 单张失败跳过，不影响其余 */
    }
  }
  return out
}

/** 拿到可直接用于 <img src> 的地址；本地图失败时返回 null（走占位） */
export async function resolveStillSrc(zone: Zone, entry: string): Promise<string | null> {
  const key = stillStoreKey(entry)
  if (!key) return entry
  return posterUrl(zone, key)
}

/**
 * 清理这部影片下已不再引用的本地剧照。
 * 注意只删 `still:<titleId>:` 前缀的 key，不碰封面。
 */
export async function pruneStills(zone: Zone, titleId: string, kept: string[]): Promise<void> {
  const keepKeys = new Set(kept.map((e) => stillStoreKey(e)).filter(Boolean) as string[])
  const database = await db()
  const store = zone === 'vault' ? 'vposters' : 'posters'
  const tx = database.transaction(store as 'posters', 'readonly')
  const keys = await tx.store.getAllKeys()
  await tx.done
  const prefix = `still:${titleId}:`
  const orphans = keys
    .map((k) => String(k))
    .filter((k) => k.startsWith(prefix) && !keepKeys.has(k))
  await removePosterKeys(zone, orphans)
}

/**
 * 保存前的兜底：滤掉本区里已经不存在的本地剧照条目。
 * 典型场景：先加了几张本地剧照，又把「储存位置」切到另一个区 —— 那些 blob 还在原区，
 * 直接引用会变成永远的空占位。这里只查本区，**不做任何跨区读取**（隐私红线）。
 */
export async function filterExistingLocalStills(zone: Zone, entries: string[]): Promise<string[]> {
  const out: string[] = []
  for (const entry of entries) {
    const key = stillStoreKey(entry)
    if (!key) {
      out.push(entry)
      continue
    }
    const blob = await getPosterBlob(zone, key)
    if (blob) out.push(entry)
  }
  return out
}

/** 跨区移动时把本地剧照一起搬过去（换新的 titleId 前缀），返回改写后的条目 */
export async function copyLocalStills(
  srcZone: Zone,
  dstZone: Zone,
  newTitleId: string,
  entries: string[]
): Promise<string[]> {
  const out: string[] = []
  for (const entry of entries) {
    const key = stillStoreKey(entry)
    if (!key) {
      out.push(entry)
      continue
    }
    try {
      const blob = await getPosterBlob(srcZone, key)
      if (!blob) continue
      const next = makeLocalStillEntry(newTitleId)
      const nextKey = stillStoreKey(next)
      if (!nextKey) continue
      await putPoster(dstZone, nextKey, blob)
      out.push(next)
    } catch {
      /* 单张丢失就跳过 */
    }
  }
  return out
}
