/**
 * 启动时自动检测蓝奏云更新（全局状态）
 *
 * 每次打开 App 都会调一次 check()；没检测到更新就什么都不做，
 * 检测到新版本时由 <UpdatePrompt /> 弹出提示。
 */

import { create } from 'zustand'
import { APP_BUILT_AT, APP_VERSION } from '../lib/updater'
import { checkLanzouUpdate, type LanzouCheck } from '../lib/lanzou'

interface UpdateNoticeStore {
  status: 'idle' | 'checking' | 'done'
  result: LanzouCheck | null
  checkedAt: number | null
  /** 用户点了「稍后」：本次启动不再弹窗，下次打开 App 会重新检测 */
  dismissed: boolean
  check: (force?: boolean) => Promise<LanzouCheck>
  dismiss: () => void
}

let inflight: Promise<LanzouCheck> | null = null

export const useUpdateNotice = create<UpdateNoticeStore>((set, get) => ({
  status: 'idle',
  result: null,
  checkedAt: null,
  dismissed: false,

  async check(force = false) {
    if (inflight) return inflight
    const state = get()
    if (!force && state.status === 'done' && state.checkedAt && Date.now() - state.checkedAt < 60_000) {
      return state.result ?? ({ kind: 'empty' } as LanzouCheck)
    }
    set({ status: 'checking' })
    inflight = checkLanzouUpdate({ currentVersion: APP_VERSION, builtAt: APP_BUILT_AT })
      .then((result) => {
        set({ status: 'done', result, checkedAt: Date.now() })
        return result
      })
      .finally(() => {
        inflight = null
      })
    return inflight
  },

  dismiss() {
    set({ dismissed: true })
  }
}))
