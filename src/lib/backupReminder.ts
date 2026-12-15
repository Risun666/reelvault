/**
 * 自动备份提醒
 *
 * 所有数据只存在本机 IndexedDB：清缓存、换手机、系统清理都可能丢。
 * 这里只记录「上次导出时间 / 当时片库数量 / 稍后提醒截止时间」到 localStorage，
 * 不读取任何隐私区数据。
 */

export const BACKUP_REMIND_DAYS = 14
export const BACKUP_REMIND_NEW_COUNT = 20
const LAST_KEY = 'rv.backup.lastAt'
const COUNT_KEY = 'rv.backup.countAt'
const SNOOZE_KEY = 'rv.backup.snoozeUntil'
const DAY = 24 * 60 * 60 * 1000

function readNum(key: string): number | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const n = Number(raw)
    return Number.isFinite(n) ? n : null
  } catch {
    return null
  }
}

function write(key: string, value: number | null) {
  try {
    if (value == null) localStorage.removeItem(key)
    else localStorage.setItem(key, String(value))
  } catch {
    /* 隐私模式下忽略 */
  }
}

/** 导出备份成功后调用：记录时间与当时的片库数量 */
export function markBackupDone(count?: number, now = Date.now()) {
  write(LAST_KEY, now)
  if (typeof count === 'number') write(COUNT_KEY, count)
  write(SNOOZE_KEY, null)
}

/** 用户点了「稍后提醒」，过几天再提示 */
export function snoozeBackupReminder(days = 3, now = Date.now()) {
  write(SNOOZE_KEY, now + days * DAY)
}

export interface BackupReminderState {
  show: boolean
  /** 从未导出过备份 */
  never: boolean
  /** 距上次备份多少天 */
  daysAgo: number | null
  /** 上次备份后新增的条目数 */
  newCount: number
}

export function evaluateBackupReminder(currentCount: number, now = Date.now()): BackupReminderState {
  const hide: BackupReminderState = { show: false, never: false, daysAgo: null, newCount: 0 }
  if (currentCount <= 0) return hide
  const snoozeUntil = readNum(SNOOZE_KEY)
  if (snoozeUntil && snoozeUntil > now) return hide

  const lastAt = readNum(LAST_KEY)
  if (!lastAt) return { show: true, never: true, daysAgo: null, newCount: currentCount }

  const daysAgo = Math.floor((now - lastAt) / DAY)
  const countAt = readNum(COUNT_KEY)
  const newCount = countAt == null ? 0 : Math.max(0, currentCount - countAt)
  const stale = now - lastAt >= BACKUP_REMIND_DAYS * DAY
  const manyNew = newCount >= BACKUP_REMIND_NEW_COUNT
  if (!stale && !manyNew) return hide
  return { show: true, never: false, daysAgo, newCount }
}
