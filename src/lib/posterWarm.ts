import { putPoster, type Zone } from './db'
import { fetchRemoteImage } from './image'
import { zoneStore } from '../store/zone'
import { useSettings } from '../store/settings'

/**
 * 后台把「只有远程地址、本地没缓存」的封面抓回本地。
 *
 * 背景：早期版本在 WebView 里用 fetch 抓 TMDB 图片会被 CORS 拦掉，抓不到就只存了远程地址，
 * 于是每次启动都要重新走网络、慢且费流量。现在改成：
 *   1. 抓取走原生 CapacitorHttp（不受 CORS 限制），见 lib/image.ts
 *   2. 每次启动空闲时最多补 BACKFILL_LIMIT 张，失败的下次再试，不阻塞界面
 */
const BACKFILL_LIMIT = 8
const attempted = new Set<string>()
let running = false

export async function backfillPosters(zone: Zone, limit = BACKFILL_LIMIT): Promise<void> {
  if (running) return
  const settings = useSettings.getState()
  if (settings.cacheRemotePoster === false) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return

  running = true
  try {
    const store = zoneStore(zone).getState()
    const targets = store.items
      .filter((i) => i.posterRemote && !i.hasLocalPoster && !attempted.has(`${zone}:${i.id}`))
      .slice(0, limit)

    for (const item of targets) {
      attempted.add(`${zone}:${item.id}`)
      const blob = await fetchRemoteImage(item.posterRemote)
      if (!blob) continue
      try {
        await putPoster(zone, item.id, blob)
        await zoneStore(zone).getState().markPosterCached(item.id)
      } catch {
        /* 单张失败忽略 */
      }
    }
  } finally {
    running = false
  }
}
