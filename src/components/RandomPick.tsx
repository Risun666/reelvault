import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { cachedPosterUrl, type Zone } from '../lib/db'
import { lockBodyScroll } from '../lib/dom'
import type { TitleItem } from '../types'
import { KIND_LABEL, STATUS_LABEL } from '../types'
import Icon from './Icon'
import { Button, IconButton } from './ui'

/** 抽奖节拍：从快到慢，最后稳稳停住（总时长约 2.2s） */
const BEATS = [50, 50, 52, 54, 58, 62, 68, 74, 82, 92, 102, 116, 132, 150, 172, 198, 228, 262]

function reducedMotion(): boolean {
  if (typeof window === 'undefined') return false
  if (document.documentElement.dataset.motion === 'reduced') return true
  if (document.documentElement.dataset.jelly === 'off') return true
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

function shuffle(n: number): number[] {
  const arr = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

/** 本地缓存优先，其次远程海报地址；首帧同步取，翻牌时不触发 IO */
function posterSrc(zone: Zone, item: TitleItem | undefined): string | null {
  if (!item) return null
  return cachedPosterUrl(zone, item.id) ?? item.posterRemote ?? null
}

export default function RandomPick({
  zone,
  items,
  open,
  scopeLabel,
  onClose,
  onOpenTitle
}: {
  zone: Zone
  items: TitleItem[]
  open: boolean
  scopeLabel?: string
  onClose: () => void
  onOpenTitle: (item: TitleItem) => void
}) {
  const [order, setOrder] = useState<number[]>([])
  const [step, setStep] = useState(0)
  const [phase, setPhase] = useState<'spin' | 'land'>('spin')
  const [round, setRound] = useState(0)
  const timers = useRef<number[]>([])
  // 候选列表的身份每次渲染都可能变（封面补缓存后会重算），抽取过程不能被它打断
  const itemsRef = useRef(items)
  itemsRef.current = items

  const clearTimers = useCallback(() => {
    timers.current.forEach((t) => window.clearTimeout(t))
    timers.current = []
  }, [])

  // 每次开启 / 再抽一次：重排候选并跑一遍减速节拍
  useEffect(() => {
    const count = itemsRef.current.length
    if (!open || count === 0) return
    clearTimers()
    const next = shuffle(count)
    setOrder(next)
    setStep(0)
    setPhase('spin')

    if (reducedMotion()) {
      // 降低动效：直接给结果，不做长抽取
      const t = window.setTimeout(() => {
        setStep(next.length - 1)
        setPhase('land')
      }, 320)
      timers.current.push(t)
      return clearTimers
    }

    let acc = 0
    BEATS.forEach((delay, i) => {
      acc += delay
      const t = window.setTimeout(() => {
        setStep(i)
        if (i === BEATS.length - 1) setPhase('land')
      }, acc)
      timers.current.push(t)
    })
    return clearTimers
  }, [open, round, items.length, clearTimers])

  useEffect(() => () => clearTimers(), [clearTimers])

  useEffect(() => {
    if (!open) return
    lockBodyScroll(true)
    return () => lockBodyScroll(false)
  }, [open])

  const shown = useMemo(() => {
    if (!items.length) return undefined
    const idx = order[step % Math.max(order.length, 1)]
    return items[idx] ?? items[0]
  }, [items, order, step])

  const result = useMemo(() => {
    if (!items.length || !order.length) return undefined
    return items[order[order.length - 1]]
  }, [items, order])

  if (!open) return null

  const spinning = phase === 'spin'
  const target = spinning ? shown : result
  const src = posterSrc(zone, target)
  const initial = (target?.title ?? '?').trim().slice(0, 1)

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-paper/[0.97] backdrop-blur-2xl"
      role="dialog"
      aria-modal="true"
      aria-label="随机抽一部"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      {/* 顶部 */}
      <div className="flex items-center justify-between px-4 pb-2 pt-safe">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-label font-semibold text-ink">
            <Icon name="dice" size={17} />
            随机抽一部
          </div>
          <p className="mt-0.5 truncate text-micro text-ink-faint">
            {scopeLabel ?? `共 ${items.length} 部候选`}
          </p>
        </div>
        <IconButton icon="close" label="关闭" size={44} onClick={onClose} />
      </div>

      {/* 抽奖舞台 */}
      <div className="random-stage flex flex-1 flex-col items-center justify-center px-6">
        <div className="relative">
          <div className={clsx('random-glow', spinning && 'is-spinning')} aria-hidden />
          <div
            className={clsx(
              'random-card relative overflow-hidden rounded-2xl border border-paper-line bg-paper-card shadow-pop',
              spinning ? 'is-spin' : 'is-land'
            )}
          >
            {src ? (
              <img
                src={src}
                alt={target?.title ?? ''}
                className="aspect-[2/3] w-full object-cover"
                draggable={false}
              />
            ) : (
              <div className="flex aspect-[2/3] w-full flex-col items-center justify-center gap-2 bg-paper-sunken">
                <span className="font-display text-page font-semibold text-ink-faint">{initial}</span>
                <span className="px-3 text-center text-caption text-ink-faint">{target?.title}</span>
              </div>
            )}
            {/* 抽取时的扫描光带 */}
            {spinning && <span className="random-scan" aria-hidden />}
            {/* 落定后的高光描边 */}
            {!spinning && <span className="random-ring" aria-hidden />}
          </div>
        </div>

        {/* 文字：抽取中滚动片名，落定后显示完整信息 */}
        <div className="mt-5 min-h-[76px] w-full max-w-[320px] text-center">
          {spinning ? (
            <p className="truncate text-title font-semibold text-ink">{target?.title ?? '…'}</p>
          ) : (
            <div className="animate-slideUp">
              <h2 className="text-balance font-display text-page font-semibold leading-tight text-ink">
                {result?.title}
              </h2>
              <p className="mt-1.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-caption text-ink-faint">
                <span>{result?.year || '未知年份'}</span>
                <span aria-hidden>·</span>
                <span>{result ? KIND_LABEL[result.kind] : ''}</span>
                <span aria-hidden>·</span>
                <span className="text-reel-dark">{result ? STATUS_LABEL[result.status] : ''}</span>
                {result?.rating ? (
                  <>
                    <span aria-hidden>·</span>
                    <span className="flex items-center gap-0.5 font-medium text-reel-dark">
                      <Icon name="starFill" size={10} />
                      {(result.rating / 2).toFixed(1)}
                    </span>
                  </>
                ) : null}
              </p>
              {(result?.genres ?? []).length > 0 && (
                <p className="mt-1 truncate text-micro text-ink-faint">
                  {(result?.genres ?? []).slice(0, 3).join(' / ')}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 底部操作 */}
      <div className="px-5 pb-safe">
        <div className="flex items-center gap-2.5 pb-5 pt-2">
          <Button
            variant="outline"
            size="lg"
            className="flex-1"
            disabled={spinning}
            onClick={() => setRound((r) => r + 1)}
          >
            <Icon name="refresh" size={16} /> 再抽一次
          </Button>
          <Button
            size="lg"
            className="flex-1"
            disabled={spinning || !result}
            onClick={() => result && onOpenTitle(result)}
          >
            就这部
          </Button>
        </div>
      </div>
    </div>
  )
}
