import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from './Icon'
import { evaluateBackupReminder, snoozeBackupReminder } from '../lib/backupReminder'

/**
 * 片库顶部的不打扰备份提醒：只在「从没备份过」或「很久没备份 / 新增很多」时出现。
 * 点「稍后提醒」会安静 3 天。
 */
export default function BackupReminder({ count }: { count: number }) {
  const [hidden, setHidden] = useState(false)
  const state = useMemo(() => evaluateBackupReminder(count), [count])

  if (hidden || !state.show) return null

  const title = state.never ? '还没导出过备份' : `${state.daysAgo} 天没有备份了`
  const desc = state.never
    ? `这 ${count} 部影片只存在这台设备上，清缓存或换手机就会丢。去设置里导出一份 JSON 备份吧。`
    : state.newCount >= 20
      ? `上次备份后又新增了 ${state.newCount} 部影片，建议再导出一份新备份。`
      : '换手机、清缓存或系统清理都可能丢数据，导出一份 JSON 备份更安心。'

  return (
    <div className="animate-slideUp mb-3 flex items-start gap-3 rounded-2xl border border-clay/35 bg-paper-card p-3.5 shadow-e1">
      <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-reel-soft text-reel-dark">
        <Icon name="download" size={17} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-body-sm font-medium text-ink">{title}</div>
        <p className="mt-0.5 text-caption leading-relaxed text-ink-faint">{desc}</p>
        <div className="mt-2 flex items-center gap-2">
          <Link
            to="/settings"
            className="pressable inline-flex h-9 items-center rounded-lg bg-ink px-3.5 text-label font-medium text-ink-inverse"
          >
            去设置备份
          </Link>
          <button
            type="button"
            onClick={() => {
              snoozeBackupReminder(3)
              setHidden(true)
            }}
            className="pressable inline-flex min-h-touch items-center rounded-lg px-2.5 text-label text-ink-soft hover:text-ink"
          >
            稍后提醒
          </button>
        </div>
      </div>
    </div>
  )
}
