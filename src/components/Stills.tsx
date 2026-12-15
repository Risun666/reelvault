import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import clsx from 'clsx'
import { fallbackImageUrl, MAX_STILLS } from '../lib/tmdb'
import { addLocalStills, isLocalStill, resolveStillSrc } from '../lib/stills'
import { pickImages } from '../lib/dom'
import { saveStillImage } from '../lib/saveImage'
import type { Zone } from '../lib/db'
import Icon from './Icon'
import { Button, IconButton, Sheet, textareaCls } from './ui'
import { toast } from './Toast'

/** 从一段文本里挑出 http(s) 图片网址 */
export function parseStillUrls(text: string): string[] {
  return text
    .split(/[\s,，、]+/)
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s))
}

/**
 * 单张剧照：`local:` 条目走本地区 posters 表（objectURL），
 * 其余按网址直连；TMDB 域名失败时换另一组官方域名重试，仍失败给占位。
 */
export function StillImage({
  zone,
  entry,
  alt,
  className
}: {
  zone: Zone
  entry: string
  alt?: string
  className?: string
}) {
  const [url, setUrl] = useState<string | null>(() =>
    isLocalStill(entry) ? null : entry
  )
  const [dead, setDead] = useState(false)

  useEffect(() => {
    let alive = true
    setDead(false)
    if (!isLocalStill(entry)) {
      setUrl(entry)
      return
    }
    setUrl(null)
    void resolveStillSrc(zone, entry).then((src) => {
      if (!alive) return
      if (src) setUrl(src)
      else setDead(true)
    })
    return () => {
      alive = false
    }
  }, [zone, entry])

  if (dead) {
    return (
      <div
        className={clsx('flex items-center justify-center bg-paper-sunken text-ink-faint', className)}
      >
        <Icon name="image" size={22} />
      </div>
    )
  }

  if (!url) {
    return <div className={clsx('skeleton bg-paper-sunken', className)} />
  }

  return (
    <img
      src={url}
      alt={alt ?? ''}
      loading="lazy"
      decoding="async"
      className={className}
      onError={() => {
        // 仅 TMDB 官方域名做换域名重试，用户自己填的网址不瞎改
        const next = fallbackImageUrl(url)
        if (next && next !== url) setUrl(next)
        else setDead(true)
      }}
    />
  )
}

async function saveStillWithToast(zone: Zone, entry: string, title: string | undefined, index: number) {
  try {
    const r = await saveStillImage(zone, entry, title, index)
    toast(r.where === 'album' ? `已保存到相册（${r.name}）` : `已开始下载（${r.name}）`, 'good')
  } catch (e) {
    toast(e instanceof Error ? e.message : '保存失败', 'bad')
  }
}

/**
 * 长按手势：按住约 650ms 触发保存。
 * 触发后吞掉紧随其后的 click，避免长按保存时又打开了查看器；
 * 手指滑动超过 10px 视为滑动，撤销长按。
 */
function useLongPress(onLongPress: () => void, delay = 650) {
  const timer = useRef<number | undefined>(undefined)
  const start = useRef({ x: 0, y: 0 })
  const fired = useRef(false)
  const cancel = () => {
    window.clearTimeout(timer.current)
    timer.current = undefined
  }
  return {
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.button !== 0) return
      fired.current = false
      start.current = { x: e.clientX, y: e.clientY }
      cancel()
      timer.current = window.setTimeout(() => {
        fired.current = true
        onLongPress()
      }, delay)
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onPointerMove: (e: ReactPointerEvent) => {
      if (Math.abs(e.clientX - start.current.x) > 10 || Math.abs(e.clientY - start.current.y) > 10) cancel()
    },
    onClickCapture: (e: ReactMouseEvent) => {
      if (!fired.current) return
      fired.current = false
      e.preventDefault()
      e.stopPropagation()
    }
  }
}

function StripThumb({
  zone,
  entry,
  index,
  title,
  onOpen
}: {
  zone: Zone
  entry: string
  index: number
  title?: string
  onOpen: (index: number) => void
}) {
  const press = useLongPress(() => {
    void saveStillWithToast(zone, entry, title, index + 1)
  })
  return (
    <button
      type="button"
      onClick={() => onOpen(index)}
      aria-label={`查看剧照 ${index + 1}`}
      title="点击查看大图 · 长按保存"
      {...press}
      className="pressable animate-staggerIn w-[220px] shrink-0 snap-start overflow-hidden rounded-xl border border-paper-line bg-paper-sunken shadow-e1"
      style={{ animationDelay: `${Math.min(index, 10) * 28}ms` }}
    >
      <StillImage zone={zone} entry={entry} alt={`剧照 ${index + 1}`} className="aspect-video w-full object-cover" />
    </button>
  )
}

/** 详情页用的横向剧照长廊（点按看大图，长按直接保存） */
export function StillsStrip({
  zone,
  entries,
  onOpen,
  title
}: {
  zone: Zone
  entries: string[]
  onOpen: (index: number) => void
  title?: string
}) {
  return (
    <div className="no-scrollbar -mx-4 flex snap-x gap-2.5 overflow-x-auto px-4 pb-1">
      {entries.map((u, i) => (
        <StripThumb key={`${u}-${i}`} zone={zone} entry={u} index={i} title={title} onOpen={onOpen} />
      ))}
    </div>
  )
}

/** 点开缩略图后的大图查看器（底部抽屉 + 前后翻页） */
export function StillsViewer({
  zone,
  entries,
  index,
  onClose,
  title
}: {
  zone: Zone
  entries: string[]
  index: number | null
  onClose: () => void
  title?: string
}) {
  const [current, setCurrent] = useState(0)

  useEffect(() => {
    if (index != null) setCurrent(index)
  }, [index])

  const total = entries.length
  const open = index != null && total > 0
  const safeCurrent = total > 0 ? Math.min(Math.max(current, 0), total - 1) : 0
  const go = (delta: number) => setCurrent((c) => (c + delta + total) % total)
  const press = useLongPress(() => {
    if (total > 0) void saveStillWithToast(zone, entries[safeCurrent], title, safeCurrent + 1)
  })

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={open ? `剧照 ${safeCurrent + 1} / ${total}` : '剧照'}
      footer={
        open ? (
          <div className="flex flex-col gap-2">
            <Button
              className="w-full"
              onClick={() => void saveStillWithToast(zone, entries[safeCurrent], title, safeCurrent + 1)}
            >
              <Icon name="download" size={15} /> 保存这张剧照
            </Button>
            {total > 1 && (
              <div className="flex items-center justify-center gap-3">
                <Button variant="outline" className="flex-1" onClick={() => go(-1)}>
                  <Icon name="chevronLeft" size={16} /> 上一张
                </Button>
                <Button variant="outline" className="flex-1" onClick={() => go(1)}>
                  下一张 <Icon name="chevronRight" size={16} />
                </Button>
              </div>
            )}
          </div>
        ) : undefined
      }
    >
      {open && (
        <>
          <div
            {...press}
            onContextMenu={(e) => e.preventDefault()}
            className="select-none"
            style={{ WebkitTouchCallout: 'none' } as CSSProperties}
          >
            <StillImage
              key={entries[safeCurrent]}
              zone={zone}
              entry={entries[safeCurrent]}
              alt={`剧照 ${safeCurrent + 1}`}
              className="max-h-[68vh] w-full rounded-xl border border-paper-line bg-paper-sunken object-contain"
            />
          </div>
          <p className="mt-2 text-center text-micro text-ink-faint">
            长按图片或点下方按钮，保存到手机相册
          </p>
        </>
      )}
    </Sheet>
  )
}

/**
 * 手动添加 / 编辑页的剧照编辑器。
 * 两种来源：手机本地图片（压缩后存进本地库）与网页图片网址。
 *
 * 网址输入框的草稿由父组件持有（`draft` / `onDraftChange`），
 * 保存时父组件会把草稿一并写入，避免「粘贴了网址没点添加就保存 → 剧照丢失」。
 */
export function StillsEditor({
  zone,
  titleId,
  stills,
  onChange,
  draft,
  onDraftChange,
  onFetchFromTmdb,
  fetching
}: {
  zone: Zone
  titleId: string
  stills: string[]
  onChange: (next: string[]) => void
  draft: string
  onDraftChange: (next: string) => void
  onFetchFromTmdb?: () => void | Promise<void>
  fetching?: boolean
}) {
  const [busy, setBusy] = useState(false)

  const commitDraft = (raw = draft) => {
    const urls = parseStillUrls(raw)
    if (!urls.length) {
      toast('请粘贴以 http 开头的图片网址', 'bad')
      return false
    }
    const next = Array.from(new Set([...stills, ...urls])).slice(0, MAX_STILLS)
    if (next.length === stills.length) {
      onDraftChange('')
      return true
    }
    onChange(next)
    onDraftChange('')
    return true
  }

  const onPickLocal = async () => {
    const files = await pickImages()
    if (!files.length) return
    setBusy(true)
    try {
      const entries = await addLocalStills(zone, titleId, files)
      if (!entries.length) {
        toast('图片读取失败，换一张试试', 'bad')
        return
      }
      const next = [...stills, ...entries].slice(0, MAX_STILLS)
      onChange(next)
      toast(
        next.length < stills.length + entries.length
          ? `已添加 ${entries.length} 张（超出 ${MAX_STILLS} 张上限，多余的忽略了）`
          : `已添加 ${entries.length} 张本地剧照`,
        'good'
      )
    } catch {
      toast('添加本地图片失败', 'bad')
    } finally {
      setBusy(false)
    }
  }

  const localCount = stills.filter(isLocalStill).length
  const remoteCount = stills.length - localCount

  return (
    <>
      <div className="flex gap-2">
        <Button variant="tonal" className="flex-1" loading={busy} onClick={() => void onPickLocal()}>
          <Icon name="image" size={15} /> 本地图片
        </Button>
        {onFetchFromTmdb && (
          <Button
            variant="outline"
            className="flex-1"
            loading={fetching}
            onClick={() => void onFetchFromTmdb()}
          >
            <Icon name="download" size={15} /> 从 TMDB 获取
          </Button>
        )}
      </div>

      <div className="mt-3">
        <textarea
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onPaste={(e) => {
            // 粘贴即入库：之前必须手动点「添加网址」，忘了点就会静默丢掉。
            // 注意不要在 onBlur 里提交——失焦时插入缩略图会把下方按钮挤走，
            // 指针按下与抬起落在不同位置，保存那一下就被浏览器吞掉了。
            const text = e.clipboardData?.getData('text') ?? ''
            const urls = parseStillUrls(text)
            if (!urls.length) return
            e.preventDefault()
            commitDraft(draft ? `${draft} ${text}` : text)
          }}
          rows={2}
          placeholder="或粘贴网页图片网址，多个用换行、空格或逗号分隔（粘贴后自动添加）"
          className={textareaCls}
        />
        <div className="mt-2 flex gap-2">
          <Button
            variant="outline"
            className="flex-1"
            disabled={!draft.trim()}
            onClick={() => commitDraft()}
          >
            添加网址
          </Button>
        </div>
      </div>

      {stills.length > 0 ? (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {stills.map((u, i) => (
              <div
                key={`${u}-${i}`}
                className="animate-staggerIn relative overflow-hidden rounded-lg border border-paper-line bg-paper-sunken"
                style={{ animationDelay: `${Math.min(i, 10) * 28}ms` }}
              >
                <StillImage zone={zone} entry={u} alt={`剧照 ${i + 1}`} className="aspect-video w-full object-cover" />
                {isLocalStill(u) && (
                  <span className="pointer-events-none absolute left-1 top-1 rounded-full bg-paper-card/92 px-1.5 py-0.5 text-micro font-medium text-ink-soft shadow-e1">
                    本地
                  </span>
                )}
                <IconButton
                  icon="close"
                  label={`移除剧照 ${i + 1}`}
                  size={44}
                  className="absolute right-0.5 top-0.5 rounded-full border-paper-line bg-paper-card/90 text-danger shadow-e1"
                  onClick={() => onChange(stills.filter((_, j) => j !== i))}
                />
              </div>
            ))}
          </div>
          <p className="mt-2 text-caption text-ink-faint">
            共 {stills.length} 张（本地 {localCount} · 网页 {remoteCount}），最多 {MAX_STILLS} 张。
            网页图片需要联网才能显示，本地图片离线也能看。
          </p>
        </>
      ) : (
        <p className="mt-2.5 text-caption leading-relaxed text-ink-faint">
          暂无剧照。可以从手机相册选图片（压缩后存进本地库，离线可看），也可以粘贴网页图片网址，
          或按片名从 TMDB 自动补充（最多 {MAX_STILLS} 张）。
        </p>
      )}
    </>
  )
}
