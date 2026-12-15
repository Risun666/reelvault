import { useCallback, useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import Icon from './Icon'
import { Button } from './ui'
import { toast } from './Toast'
import { isAndroid, downloadApkAndInstall, onDownloadProgress } from '../lib/native'
import {
  LANZOU_ERR_APK_BLOCKED,
  LANZOU_SHARE_PWD,
  LANZOU_SHARE_URL,
  lanzouDownloadHeaders,
  lanzouErrorCode,
  resolveLanzouDownload,
  type LanzouApk
} from '../lib/lanzou'
import {
  APP_VERSION,
  DOWNLOAD_SOURCES,
  RELEASES_URL,
  checkUpdate,
  formatDate,
  formatSize,
  resultFromCache,
  shouldAutoCheck,
  type CheckResult,
  type DownloadSource
} from '../lib/updater'
import { useUpdateNotice } from '../store/updateNotice'

export default function UpdatePanel() {
  const [result, setResult] = useState<CheckResult | null>(resultFromCache)
  const [checking, setChecking] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [showNotes, setShowNotes] = useState(false)
  const [dl, setDl] = useState<{ state: string; progress: number; message: string } | null>(null)
  const dlRef = useRef(false)

  // 蓝奏云检测结果由全局 store 持有：启动时已经检测过一次，这里直接复用
  const lanzou = useUpdateNotice((s) => s.result)
  const runLanzouCheck = useUpdateNotice((s) => s.check)

  // 订阅应用内下载进度
  useEffect(
    () =>
      onDownloadProgress((e) => {
        if (dlRef.current) setDl(e)
      }),
    []
  )

  const run = useCallback(
    async (silent: boolean) => {
      if (checking) return
      setChecking(true)
      const [gh, lz] = await Promise.all([checkUpdate(), runLanzouCheck(true)])
      setResult(gh)
      setChecking(false)
      if (silent) return
      if (lz.kind === 'available') {
        toast(`发现新版本${lz.apk.version ? ` v${lz.apk.version}` : ''}`, 'good')
      } else if (gh.kind === 'available') {
        toast(`发现新版本 v${gh.info.version}`, 'good')
      } else if (gh.kind === 'latest' && (lz.kind === 'latest' || lz.kind === 'empty')) {
        toast('已经是最新版本', 'good')
      } else if (gh.kind === 'latest' && lz.kind === 'error') {
        toast(`已是最新版本（蓝奏云目录暂时解析不到：${lz.message}）`)
      } else if (lz.kind === 'latest' || lz.kind === 'empty') {
        toast(gh.kind === 'error' ? '蓝奏云已是最新版本（GitHub 暂时连不上）' : '已经是最新版本')
      } else {
        toast(`检查失败：${gh.kind === 'error' ? gh.message : lz.kind === 'error' ? lz.message : '网络不可用'}`, 'bad')
      }
    },
    [checking, runLanzouCheck]
  )

  // 进入设置页时静默检查一次，12 小时内不重复（蓝奏云启动时已检查过）
  useEffect(() => {
    if (shouldAutoCheck()) void run(true)
  }, [run])

  const copy = async (text: string, id: string) => {
    const ok = await copyText(text)
    if (ok) {
      setCopied(id)
      window.setTimeout(() => setCopied(null), 1800)
      toast('已复制', 'good')
    } else {
      toast('复制失败，请长按链接手动复制', 'bad')
    }
  }

  const ghInfo = result?.kind === 'available' ? result.info : null
  const lanzouApk: LanzouApk | null = lanzou?.kind === 'available' ? lanzou.apk : null
  const lastAt = result ? new Date(result.checkedAt) : null

  // 安卓下，GitHub 渠道改用「App 内下载并自动安装」
  const handleGithubDownload = async () => {
    if (!ghInfo?.apk) return
    dlRef.current = true
    try {
      setDl({ state: 'downloading', progress: 0, message: '已加入系统下载队列' })
      await downloadApkAndInstall(ghInfo.apk.url, `影匣 v${ghInfo.version}`)
    } catch (e) {
      dlRef.current = false
      setDl({
        state: 'error',
        progress: 0,
        message: `启动下载失败：${e instanceof Error ? e.message : String(e)}`
      })
    }
  }

  // 蓝奏云：先解析直链，再交给系统下载器（带同款 UA，否则直链会 403）
  const handleLanzouDownload = async (apk: LanzouApk) => {
    dlRef.current = true
    try {
      setDl({ state: 'downloading', progress: 0, message: '正在解析蓝奏云下载直链…' })
      const url = await resolveLanzouDownload(apk)
      await downloadApkAndInstall(
        url,
        apk.version ? `影匣 v${apk.version} 更新` : '影匣 更新',
        lanzouDownloadHeaders()
      )
    } catch (e) {
      // 蓝奏云免费账号不能分享 APK：自动改用 GitHub Releases 的应用内下载
      if (lanzouErrorCode(e) === LANZOU_ERR_APK_BLOCKED && isAndroid) {
        setDl({ state: 'downloading', progress: 0, message: '蓝奏云限制分享 APK，正在改用 GitHub 下载…' })
        const gh = await checkUpdate()
        if (gh.kind === 'available' && gh.info.apk) {
          setResult(gh)
          try {
            await downloadApkAndInstall(
              gh.info.apk.url,
              gh.info.version ? `影匣 v${gh.info.version} 更新` : '影匣 更新'
            )
            return
          } catch (err) {
            dlRef.current = false
            setDl({
              state: 'error',
              progress: 0,
              message: `GitHub 下载启动失败：${err instanceof Error ? err.message : String(err)}`
            })
            return
          }
        }
      }
      dlRef.current = false
      setDl({
        state: 'error',
        progress: 0,
        message: `下载失败：${e instanceof Error ? e.message : String(e)}`
      })
    }
  }

  const anyUpdate = Boolean(lanzouApk || ghInfo)
  const bothFailed = !anyUpdate && result?.kind === 'error' && lanzou?.kind === 'error'

  return (
    <section
      className="animate-staggerIn mb-4 overflow-hidden rounded-2xl border border-paper-line bg-paper-card shadow-e1"
      style={{ animationDelay: '0ms' }}
    >
      <div className="flex items-center justify-between gap-3 border-b border-paper-line px-4 py-3">
        <h2 className="text-label font-semibold text-ink-faint">检查更新</h2>
        <Button variant="tonal" onClick={() => void run(false)} disabled={checking}>
          <Icon name="refresh" size={15} className={clsx(checking && 'animate-spin')} />
          {checking ? '检查中…' : '检查更新'}
        </Button>
      </div>

      <div className="px-4 py-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-body-sm text-ink-soft">
            当前版本 <span className="font-semibold tabular-nums text-ink">v{APP_VERSION}</span>
          </div>
          {lastAt && (
            <div className="shrink-0 text-micro text-ink-faint">
              上次检查 {formatDate(lastAt.toISOString())}
            </div>
          )}
        </div>
        <p className="mt-1 text-micro leading-relaxed text-ink-faint">
          每次打开 App 会自动检测蓝奏云更新，有新版本时弹出提示；没有更新则不打扰。
        </p>

        {/* 有新版本：优先显示蓝奏云（可在 App 内直接下载安装） */}
        {lanzouApk && (
          <div className="animate-popIn mt-3 rounded-xl border border-reel/30 bg-reel-soft p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-lg bg-reel px-2 py-0.5 text-micro font-semibold text-reel-on">
                  NEW
                </span>
                <span className="text-title font-semibold tabular-nums text-ink">
                  {lanzouApk.version ? `v${lanzouApk.version}` : '新版本'}
                </span>
              </div>
              {lanzouApk.uploadTime && (
                <span className="shrink-0 text-micro text-ink-faint">{lanzouApk.uploadTime}</span>
              )}
            </div>
            <div className="mt-2 truncate text-body-sm font-medium text-ink">{lanzouApk.fileName}</div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-micro text-ink-faint">
              <span className="rounded-full bg-paper-card px-2 py-0.5 font-medium text-reel-dark">
                蓝奏云
              </span>
              {lanzouApk.size && <span>{lanzouApk.size}</span>}
              {lanzouApk.version && <span>· 当前 v{APP_VERSION}</span>}
            </div>
            {isAndroid && (
              <Button className="mt-3 w-full" onClick={() => void handleLanzouDownload(lanzouApk)}>
                <Icon name="download" size={15} /> App 内下载并安装
              </Button>
            )}
          </div>
        )}

        {/* GitHub 有新版本（蓝奏云没有时兜底显示） */}
        {!lanzouApk && ghInfo && (
          <div className="animate-popIn mt-3 rounded-xl border border-reel/30 bg-reel-soft p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-lg bg-reel px-2 py-0.5 text-micro font-semibold text-reel-on">
                  NEW
                </span>
                <span className="text-title font-semibold tabular-nums text-ink">
                  v{ghInfo.version}
                </span>
              </div>
              {ghInfo.publishedAt && (
                <span className="shrink-0 text-micro text-ink-faint">
                  {formatDate(ghInfo.publishedAt)}
                </span>
              )}
            </div>

            {ghInfo.name && ghInfo.name !== `v${ghInfo.version}` && (
              <div className="mt-1.5 text-body-sm font-medium text-ink">{ghInfo.name}</div>
            )}

            {ghInfo.notes && (
              <div className="mt-1">
                <button
                  onClick={() => setShowNotes((v) => !v)}
                  className="pressable flex min-h-touch items-center gap-1 text-caption font-medium text-reel-dark"
                >
                  <Icon
                    name="chevronRight"
                    size={12}
                    className={clsx(
                      'transition-transform ease-spring duration-2',
                      showNotes && 'rotate-90'
                    )}
                  />
                  {showNotes ? '收起更新说明' : '查看更新说明'}
                </button>
                {showNotes && (
                  <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-paper-card p-3 font-sans text-caption leading-relaxed text-ink-soft">
                    {ghInfo.notes}
                  </pre>
                )}
              </div>
            )}

            {ghInfo.apk && (
              <div className="mt-2 text-micro text-ink-faint">
                {ghInfo.apk.name} · {formatSize(ghInfo.apk.size)}
              </div>
            )}
          </div>
        )}

        {/* 状态提示 */}
        {!anyUpdate && result?.kind === 'latest' && (
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-paper-sunken px-3 py-2.5 text-caption text-moss">
            <Icon name="check" size={14} />
            已是最新版本，无需更新。
          </div>
        )}
        {!anyUpdate && !bothFailed && result?.kind === 'error' && lanzou?.kind !== 'empty' && (
          <p className="mt-3 rounded-xl bg-paper-sunken px-3 py-2.5 text-caption leading-relaxed text-ink-faint">
            检查失败（{result.message}）。可直接用下面的网盘或蓝奏云下载最新版。
          </p>
        )}
        {bothFailed && (
          <p className="mt-3 rounded-xl bg-paper-sunken px-3 py-2.5 text-caption leading-relaxed text-ink-faint">
            检查失败：网络不可用，或更新目录暂时无法访问。可直接用下面的渠道手动下载。
          </p>
        )}
        {!anyUpdate && lanzou?.kind === 'error' && (
          <div className="mt-3 rounded-xl bg-paper-sunken px-3 py-2.5 text-caption leading-relaxed text-ink-soft">
            蓝奏云目录暂时解析不到（{lanzou.message}）。可以
            <button
              type="button"
              onClick={() => window.open(LANZOU_SHARE_URL, '_blank', 'noopener,noreferrer')}
              className="pressable mx-1 inline-flex min-h-touch items-center font-medium text-reel-dark underline"
            >
              打开蓝奏云页面
            </button>
            手动下载（提取码 {LANZOU_SHARE_PWD}），App 会在下次启动时自动重试。
          </div>
        )}

        {/* 应用内下载进度 */}
        {dl && (dl.state === 'downloading' || dl.state === 'installing') && (
          <div className="mt-3 animate-popIn rounded-xl border border-reel/30 bg-reel-soft p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body-sm font-medium text-reel-dark">{dl.message}</span>
              {dl.state === 'downloading' && (
                <span className="shrink-0 text-micro tabular-nums text-reel-dark">{dl.progress}%</span>
              )}
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-reel/20">
              <div
                className="h-full rounded-full bg-reel transition-all duration-300 ease-standard"
                style={{ width: `${Math.max(4, dl.progress)}%` }}
              />
            </div>
          </div>
        )}
        {dl && dl.state === 'error' && (
          <div className="mt-3 rounded-xl bg-paper-sunken px-3 py-2.5 text-caption leading-relaxed text-danger">
            {dl.message}
          </div>
        )}

        {/* 下载渠道 */}
        <div className="mt-3 space-y-2">
          {DOWNLOAD_SOURCES.map((s) => (
            <SourceRow
              key={s.id}
              source={s}
              copied={copied}
              onCopy={(text) => void copy(text, s.id)}
              onOpen={() => window.open(s.url, '_blank', 'noopener,noreferrer')}
              primary={
                isAndroid && s.id === 'lanzou' && lanzouApk
                  ? {
                      label: 'App 内下载安装',
                      hint: '将解析蓝奏云直链后通过系统后台下载，完成后自动弹出安装；若未自动弹出，可在通知栏点击「影匣 更新已就绪」。',
                      onClick: () => void handleLanzouDownload(lanzouApk)
                    }
                  : isAndroid && s.id === 'github' && ghInfo?.apk
                    ? {
                        label: 'App 内下载安装',
                        hint: '将通过系统后台下载，完成后自动弹出安装；若未自动弹出，可在通知栏点击「影匣 更新已就绪」。',
                        onClick: () => void handleGithubDownload()
                      }
                    : undefined
              }
            />
          ))}
        </div>

        <button
          onClick={() => window.open(RELEASES_URL, '_blank', 'noopener,noreferrer')}
          className="pressable mt-1 flex min-h-touch w-full items-center justify-center text-caption text-ink-faint"
        >
          查看全部历史版本
        </button>
      </div>
    </section>
  )
}

function SourceRow({
  source,
  copied,
  onCopy,
  onOpen,
  primary
}: {
  source: DownloadSource
  copied: string | null
  onCopy: (text: string) => void
  onOpen: () => void
  /** 安卓下覆盖「打开下载」按钮的更优动作（如 App 内下载安装） */
  primary?: { label: string; hint?: string; onClick: () => void }
}) {
  return (
    <div className="rounded-xl border border-paper-line bg-paper-sunken p-3">
      <div className="flex min-h-touch items-center gap-2.5">
        <span className={clsx('h-2.5 w-2.5 shrink-0 rounded-full', source.dot)} />
        <span className="min-w-0 flex-1">
          <span className="block text-body-sm font-medium text-ink">{source.name}</span>
          <span className="mt-0.5 block text-caption text-ink-faint">{source.desc}</span>
        </span>
      </div>

      <div className="mt-2.5 flex gap-2">
        <div className="flex-1">
          {primary ? (
            <Button className="w-full" onClick={primary.onClick}>
              <Icon name="download" size={15} /> {primary.label}
            </Button>
          ) : (
            <Button className="w-full" onClick={onOpen}>
              <Icon name="download" size={15} /> 打开下载
            </Button>
          )}
        </div>
        <Button
          variant="outline"
          onClick={() => onCopy(source.code ? `${source.url} 提取码: ${source.code}` : source.url)}
        >
          <Icon name={copied === source.id ? 'check' : 'share'} size={15} />
          {copied === source.id ? '已复制' : '复制链接'}
        </Button>
      </div>

      {primary?.hint && (
        <p className="mt-2 text-micro leading-relaxed text-ink-faint">{primary.hint}</p>
      )}

      {source.code && (
        <div className="mt-2 flex min-h-touch items-center justify-between gap-2 rounded-xl bg-paper-card px-3">
          <span className="text-caption text-ink-soft">
            提取码 <span className="font-mono font-semibold tracking-wider text-ink">{source.code}</span>
          </span>
          <button
            onClick={() => onCopy(source.code!)}
            className="pressable flex min-h-touch items-center text-caption font-medium text-reel-dark"
          >
            复制
          </button>
        </div>
      )}
    </div>
  )
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 继续走兜底 */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}
