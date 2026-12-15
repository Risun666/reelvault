/**
 * 片库筛选状态（按分区独立保存）
 *
 * 进入影片详情再返回时组件会重新挂载，原来放在 useState 里的筛选条件会被清掉；
 * 这里统一放进 zustand 并写入 localStorage，返回页面、甚至重启 App 后条件仍在。
 */

import { create } from 'zustand'
import type { Zone } from '../lib/db'
import type { WatchStatus } from '../types'

export type LibrarySortKey = 'updated' | 'rating' | 'year' | 'title'
export type LibraryKind = 'all' | 'movie' | 'tv'
export type LibraryTab = 'titles' | 'people'

export interface LibraryFilterState {
  /** 搜索关键词 */
  q: string
  status: WatchStatus | 'all'
  kind: LibraryKind
  genre: string | null
  tag: string | null
  sort: LibrarySortKey
  tab: LibraryTab
}

export const FILTER_DEFAULTS: LibraryFilterState = {
  q: '',
  status: 'all',
  kind: 'all',
  genre: null,
  tag: null,
  sort: 'updated',
  tab: 'titles'
}

const KEY = 'rv.libraryFilter.v1'

const clone = (): LibraryFilterState => ({ ...FILTER_DEFAULTS })

function sanitize(value: unknown): LibraryFilterState {
  const base = clone()
  if (!value || typeof value !== 'object') return base
  const o = value as Partial<Record<keyof LibraryFilterState, unknown>>
  if (typeof o.q === 'string') base.q = o.q
  if (
    o.status === 'all' ||
    o.status === 'wish' ||
    o.status === 'watching' ||
    o.status === 'done' ||
    o.status === 'dropped'
  ) {
    base.status = o.status
  }
  if (o.kind === 'all' || o.kind === 'movie' || o.kind === 'tv') base.kind = o.kind
  if (typeof o.genre === 'string' || o.genre === null) base.genre = o.genre
  if (typeof o.tag === 'string' || o.tag === null) base.tag = o.tag
  if (o.sort === 'updated' || o.sort === 'rating' || o.sort === 'year' || o.sort === 'title') {
    base.sort = o.sort
  }
  if (o.tab === 'titles' || o.tab === 'people') base.tab = o.tab
  return base
}

function load(): Record<Zone, LibraryFilterState> {
  const out: Record<Zone, LibraryFilterState> = { library: clone(), vault: clone() }
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return out
    const parsed = JSON.parse(raw) as Partial<Record<Zone, unknown>>
    out.library = sanitize(parsed.library)
    out.vault = sanitize(parsed.vault)
  } catch {
    /* 隐私模式或数据损坏时退回默认值 */
  }
  return out
}

function save(byZone: Record<Zone, LibraryFilterState>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(byZone))
  } catch {
    /* 忽略 */
  }
}

interface LibraryFilterStore {
  byZone: Record<Zone, LibraryFilterState>
  patch: (zone: Zone, p: Partial<LibraryFilterState>) => void
  reset: (zone: Zone) => void
}

export const useLibraryFilter = create<LibraryFilterStore>((set) => ({
  byZone: load(),
  patch(zone, p) {
    set((s) => {
      const next = { ...s.byZone, [zone]: { ...s.byZone[zone], ...p } }
      save(next)
      return { byZone: next }
    })
  },
  reset(zone) {
    set((s) => {
      const next = { ...s.byZone, [zone]: clone() }
      save(next)
      return { byZone: next }
    })
  }
}))
