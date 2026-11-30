import { create, type StoreApi, type UseBoundStore } from 'zustand'
import {
  getTitle,
  listTitles,
  primePosterCache,
  putPoster,
  putTitle,
  removePoster,
  removeTitle,
  type Zone
} from '../lib/db'
import { pruneStills } from '../lib/stills'
import type { TitleItem } from '../types'
import { peopleStore } from './people'

export interface ZoneState {
  zone: Zone
  items: TitleItem[]
  ready: boolean
  refresh: () => Promise<void>
  upsert: (item: TitleItem, poster?: Blob | null) => Promise<void>
  patch: (id: string, patch: Partial<TitleItem>) => Promise<void>
  /** 后台补缓存封面成功后只改标记，不动 updatedAt（否则会把影片顶到「最近更新」第一位） */
  markPosterCached: (id: string) => Promise<void>
  remove: (id: string) => Promise<void>
  clearMemory: () => void
}

export type ZoneStore = UseBoundStore<StoreApi<ZoneState>>

function createZoneStore(zone: Zone): ZoneStore {
  return create<ZoneState>((set, get) => ({
    zone,
    items: [],
    ready: false,
    async refresh() {
      // 先把整区封面一次性读进内存再吐数据：列表首帧就能直接出图，不用逐张等事务
      const [items] = await Promise.all([listTitles(zone), primePosterCache(zone)])
      set({ items, ready: true })
    },
    async upsert(item, poster) {
      const next: TitleItem = { ...item, updatedAt: new Date().toISOString() }
      // 先落图片再写记录：这样 hasLocalPoster 一定与真实存在的 blob 一致
      // （旧实现先 putTitle 再改标记，标记永远存不进库）
      if (poster) {
        await putPoster(zone, next.id, poster)
        next.hasLocalPoster = true
      } else if (poster === null) {
        await removePoster(zone, next.id)
        next.hasLocalPoster = false
      }
      await putTitle(zone, next)
      const items = get().items.filter((i) => i.id !== next.id)
      set({ items: [next, ...items], ready: true })
      void peopleStore(zone).getState().syncFromTitle(next)
    },
    async patch(id, patch) {
      const current = get().items.find((i) => i.id === id) ?? (await listTitles(zone)).find((i) => i.id === id)
      if (!current) return
      const next: TitleItem = { ...current, ...patch, id, updatedAt: new Date().toISOString() }
      await putTitle(zone, next)
      const items = get().items.some((i) => i.id === id)
        ? get().items.map((i) => (i.id === id ? next : i))
        : [next, ...get().items]
      set({ items })
      void peopleStore(zone).getState().syncFromTitle(next)
    },
    async markPosterCached(id) {
      const current = get().items.find((i) => i.id === id)
      if (!current || current.hasLocalPoster) return
      const next: TitleItem = { ...current, hasLocalPoster: true }
      await putTitle(zone, next)
      set({ items: get().items.map((i) => (i.id === id ? next : i)) })
    },
    async remove(id) {
      const current = get().items.find((i) => i.id === id) ?? (await getTitle(zone, id))
      await removeTitle(zone, id)
      // 本地剧照的 blob 也要一起清掉，否则删了影片还在占空间
      if (current?.stills?.some((s) => s.startsWith('local:'))) {
        void pruneStills(zone, id, [])
      }
      set({ items: get().items.filter((i) => i.id !== id) })
      void peopleStore(zone).getState().dropTitle(id)
    },
    clearMemory() {
      set({ items: [], ready: false })
    }
  }))
}

export const libraryStore = createZoneStore('library')
export const vaultStore = createZoneStore('vault')

/** 按区域取 store（普通函数，非 hook） */
export function zoneStore(zone: Zone): ZoneStore {
  return zone === 'vault' ? vaultStore : libraryStore
}

export const useLibraryStore = libraryStore
export const useVaultStore = vaultStore
