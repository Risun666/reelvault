import {
  type Zone,
  getPosterBlob,
  listCollections,
  listTitles,
  putCollection,
  putPoster,
  putTitles,
  removeCollection,
  removePoster,
  removeTitle
} from './db'
import { pruneStills, stillStoreKey } from './stills'
import { blobToDataUrl, dataUrlToBlob } from './image'
import { deriveVaultKey, encryptJson, decryptJson, randomBytes, toB64 } from './crypto'
import { Capacitor } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import type { Collection, TitleItem } from '../types'

export const BACKUP_APP = 'reelvault'
export const BACKUP_VERSION = 2

type ExportTitle = TitleItem & {
  posterData?: string
  /** 本地剧照的二进制（key 为 posters 表里的 key），远程剧照只存网址不用带 */
  stillBlobs?: Record<string, string>
}

export interface BackupFile {
  app: typeof BACKUP_APP
  version: number
  exportedAt: string
  options: { posters: boolean; vault: 'none' | 'encrypted' | 'plain' }
  library: ExportTitle[]
  collections: Collection[]
  vault?: unknown
}

export interface ExportOptions {
  posters: boolean
  vaultMode: 'none' | 'encrypted' | 'plain'
  pin?: string
}

async function collect(zone: Zone, posters: boolean): Promise<ExportTitle[]> {
  const titles = await listTitles(zone)
  if (!posters) return titles
  const out: ExportTitle[] = []
  for (const t of titles) {
    const blob = await getPosterBlob(zone, t.id)
    const stillBlobs: Record<string, string> = {}
    for (const entry of t.stills ?? []) {
      const key = stillStoreKey(entry)
      if (!key) continue
      try {
        const sb = await getPosterBlob(zone, key)
        if (sb) stillBlobs[key] = await blobToDataUrl(sb)
      } catch {
        /* 单张剧照读失败忽略 */
      }
    }
    out.push({
      ...t,
      ...(blob ? { posterData: await blobToDataUrl(blob) } : {}),
      ...(Object.keys(stillBlobs).length ? { stillBlobs } : {})
    })
  }
  return out
}

export async function buildBackup(opts: ExportOptions): Promise<BackupFile> {
  const library = await collect('library', opts.posters)
  const allCollections = await listCollections()
  const backup: BackupFile = {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    options: { posters: opts.posters, vault: opts.vaultMode },
    library,
    collections: allCollections.filter((c) => c.zone !== 'vault')
  }

  if (opts.vaultMode !== 'none') {
    const vtitles = await collect('vault', opts.posters)
    const vcollections = allCollections.filter((c) => c.zone === 'vault')
    const payload = { titles: vtitles, collections: vcollections }
    if (opts.vaultMode === 'encrypted') {
      if (!opts.pin) throw new Error('缺少 PIN，无法加密隐私区')
      const salt = toB64(randomBytes(16))
      const key = await deriveVaultKey(opts.pin, salt)
      backup.vault = { encrypted: true, salt, ...(await encryptJson(payload, key)) }
    } else {
      backup.vault = { encrypted: false, ...payload }
    }
  }
  return backup
}

export interface SaveResult {
  /** web 浏览器下载 | 原生已存盘 | 已拉起分享面板 | 用户取消分享 */
  mode: 'web' | 'saved' | 'shared' | 'cancelled'
  /** 完整存储路径（原生存盘时） */
  path?: string
  filename: string
}

/**
 * 保存文本文件。网页走浏览器下载；App 内写入公共 Documents/ReelVault 目录；
 * 部分 ROM 限制公共目录写入时，退化为写缓存 + 系统分享面板（用户自己选去向）。
 * 旧实现用 <a download> + blob URL，Android WebView 没有下载管理器，导出会静默失败。
 */
async function saveText(content: string, filename: string, mime: string): Promise<SaveResult> {
  if (!Capacitor.isNativePlatform()) {
    triggerDownload(new Blob([content], { type: mime }), filename)
    return { mode: 'web', filename }
  }
  try {
    const res = await Filesystem.writeFile({
      path: `ReelVault/${filename}`,
      data: content,
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
      recursive: true
    })
    return { mode: 'saved', path: res.uri, filename }
  } catch {
    try {
      const res = await Filesystem.writeFile({
        path: filename,
        data: content,
        directory: Directory.Cache,
        encoding: Encoding.UTF8
      })
      await Share.share({ files: [res.uri], title: filename })
      return { mode: 'shared', path: res.uri, filename }
    } catch {
      return { mode: 'cancelled', filename }
    }
  }
}

export function downloadJson(data: unknown, filename: string): Promise<SaveResult> {
  return saveText(JSON.stringify(data, null, 2), filename, 'application/json')
}

export async function downloadCsv(titles: TitleItem[], filename: string): Promise<SaveResult> {
  const headers = ['标题', '原名', '类型', '年份', '状态', '评分', '标签', '已看至', '观看日期', '备注']
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const statusMap: Record<string, string> = { wish: '想看', watching: '在看', done: '看过', dropped: '弃坑' }
  const rows = titles.map((t) =>
    [
      t.title,
      t.originalTitle,
      t.kind === 'tv' ? '剧集' : '电影',
      t.year,
      statusMap[t.status] ?? t.status,
      t.rating ? (t.rating / 2).toFixed(1) : '',
      (t.tags ?? []).join(' / '),
      t.progress ? `S${t.progress.season}E${t.progress.episode}` : '',
      t.watchedAt?.slice(0, 10) ?? '',
      t.review
    ]
      .map(esc)
      .join(',')
  )
  const csv = '﻿' + [headers.map(esc).join(','), ...rows].join('\r\n')
  return saveText(csv, filename, 'text/csv;charset=utf-8')
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export interface ImportResult {
  added: number
  updated: number
  posters: number
  collections: number
  vault?: { added: number; updated: number; collections: number }
  error?: string
}

async function ingest(zone: Zone, rows: ExportTitle[]): Promise<{ added: number; updated: number; posters: number }> {
  const existing = await listTitles(zone)
  const map = new Map(existing.map((t) => [t.id, t]))
  let added = 0
  let updated = 0
  let posters = 0
  const items: TitleItem[] = []

  for (const row of rows) {
    const { posterData, stillBlobs, ...rest } = row
    const item: TitleItem = {
      ...rest,
      tags: rest.tags ?? [],
      hasLocalPoster: Boolean(posterData) || Boolean(rest.posterRemote)
    }
    if (posterData) {
      try {
        const blob = dataUrlToBlob(posterData)
        await putPoster(zone, item.id, blob)
        posters++
      } catch {
        /* 封面损坏忽略 */
      }
    }
    if (stillBlobs) {
      for (const [key, data] of Object.entries(stillBlobs)) {
        try {
          await putPoster(zone, key, dataUrlToBlob(data))
        } catch {
          /* 单张剧照损坏忽略 */
        }
      }
    }
    items.push(item)
    if (map.has(item.id)) updated++
    else added++
  }
  await putTitles(zone, items)
  return { added, updated, posters }
}

/* ------------------------------------------------------------------ *
 * 导入撤销：导入前在内存里留一份完整快照（含封面 / 本地剧照 / 片单），
 * 导入后如果发现不对，可以一键恢复到导入前的状态。快照只在本次会话有效。
 * ------------------------------------------------------------------ */

let importSnapshot: BackupFile | null = null

/** 当前会话是否有可撤销的导入 */
export function canUndoImport(): boolean {
  return importSnapshot !== null
}

/** 把整个库恢复成快照里的样子 */
async function restoreZone(zone: Zone, rows: ExportTitle[], cols: Collection[]): Promise<void> {
  const wanted = new Map(rows.map((r) => [r.id, r]))
  // 1) 删掉快照里没有的条目（导入新增的），连它们的本地剧照一起清掉
  for (const t of await listTitles(zone)) {
    if (wanted.has(t.id)) continue
    await removeTitle(zone, t.id)
    await pruneStills(zone, t.id, [])
  }
  // 2) 写回快照里的条目（记录 + 封面 + 本地剧照），并清理不属于快照的本地剧照
  for (const row of rows) {
    const { posterData, stillBlobs, ...rest } = row
    const item: TitleItem = {
      ...rest,
      tags: rest.tags ?? [],
      hasLocalPoster: Boolean(posterData)
    }
    if (posterData) {
      try {
        await putPoster(zone, item.id, dataUrlToBlob(posterData))
      } catch {
        item.hasLocalPoster = false
      }
    } else {
      await removePoster(zone, item.id)
    }
    if (stillBlobs) {
      for (const [key, data] of Object.entries(stillBlobs)) {
        try {
          await putPoster(zone, key, dataUrlToBlob(data))
        } catch {
          /* 单张损坏忽略 */
        }
      }
    }
    await putTitles(zone, [item])
    await pruneStills(zone, item.id, item.stills ?? [])
  }
  // 3) 片单：删掉不在快照里的，写回快照里的
  for (const c of await listCollections()) {
    if (c.zone === zone && !cols.some((x) => x.id === c.id)) await removeCollection(c.id)
  }
  for (const c of cols) await putCollection({ ...c, zone })
}

/** 恢复导入前的状态；返回恢复出来的条目数，没有快照时返回 null */
export async function undoLastImport(): Promise<{ library: number; vault: number } | null> {
  const snap = importSnapshot
  if (!snap) return null
  importSnapshot = null
  await restoreZone('library', snap.library ?? [], snap.collections ?? [])
  let vault = 0
  const v = snap.vault as
    | { encrypted?: boolean; titles?: ExportTitle[]; collections?: Collection[] }
    | undefined
  if (v && !v.encrypted) {
    await restoreZone('vault', v.titles ?? [], v.collections ?? [])
    vault = (v.titles ?? []).length
  }
  return { library: (snap.library ?? []).length, vault }
}

export async function importBackup(raw: string, pinForVault?: string): Promise<ImportResult> {
  let data: BackupFile
  try {
    data = JSON.parse(raw) as BackupFile
  } catch {
    throw new Error('文件不是合法的 JSON')
  }
  if (data.app !== BACKUP_APP) throw new Error('这不是影匣的备份文件')
  if (!Array.isArray(data.library)) throw new Error('备份内容不完整')

  // 导入前留一份快照用于撤销；快照生成失败不阻断导入（只是失去撤销能力）
  try {
    const allCollections = await listCollections()
    const snap: BackupFile = {
      app: BACKUP_APP,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      options: { posters: true, vault: data.vault ? 'plain' : 'none' },
      library: await collect('library', true),
      collections: allCollections.filter((c) => c.zone !== 'vault')
    }
    if (data.vault) {
      snap.vault = {
        encrypted: false,
        titles: await collect('vault', true),
        collections: allCollections.filter((c) => c.zone === 'vault')
      }
    }
    importSnapshot = snap
  } catch {
    importSnapshot = null
  }

  const lib = await ingest('library', data.library)
  const result: ImportResult = { ...lib, collections: 0 }
  const incomingCollections = Array.isArray(data.collections) ? data.collections : []
  for (const c of incomingCollections) {
    await putCollection({ ...c, zone: 'library' })
    result.collections++
  }

  const v = data.vault as
    | { encrypted: true; salt: string; iv: string; cipher: string }
    | { encrypted: false; titles?: ExportTitle[]; collections?: Collection[] }
    | undefined

  if (v) {
    let vrows: ExportTitle[] = []
    let vcols: Collection[] = []
    if (v.encrypted) {
      if (!pinForVault) throw new Error('该备份的隐私区已加密，请输入 PIN 后重试')
      const key = await deriveVaultKey(pinForVault, v.salt)
      try {
        const payload = await decryptJson<{ titles: ExportTitle[]; collections?: Collection[] }>(
          { iv: v.iv, cipher: v.cipher },
          key
        )
        // 兼容旧版备份：密文直接是数组
        vrows = Array.isArray(payload) ? (payload as unknown as ExportTitle[]) : payload.titles ?? []
        vcols = Array.isArray(payload) ? [] : payload.collections ?? []
      } catch {
        throw new Error('PIN 不正确，隐私区解密失败（公开片库已导入）')
      }
    } else {
      vrows = v.titles ?? []
      vcols = v.collections ?? []
    }
    const res = await ingest('vault', vrows)
    for (const c of vcols) await putCollection({ ...c, zone: 'vault' })
    result.vault = { added: res.added, updated: res.updated, collections: vcols.length }
  }
  return result
}
