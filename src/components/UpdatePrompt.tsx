import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import Icon from './Icon'
import { Button, Sheet } from './ui'
import { isAndroid, downloadApkAndInstall, onDownloadProgress, type DownloadEvent } from '../lib/native'
import {
  LANZOU_ERR_APK_BLOCKED,
  lanzouDownloadHeaders,
  lanzouErrorCode,
  resolveLanzouDownload
} from '../lib/lanzou'
import { APP_VERSION, RELEASES_URL, checkUpdate } from '../lib/updater'
import { useUpdateNotice } from '../store/updateNotice'

type Phase = 'idle' | 'resolving' | 'downloading' | 'installing' | 'error'

/**
 * 启动检测到蓝奏云新版本时弹出的更新提示；没有更新时什么都不渲染。
 */
export default function UpdatePrompt() {
  const result = useUpdateNotice((s) => s.result)
  const dismissed = useUpdateNotice((s) => s.dismissed)
  const dismiss = useUpdateNotice((s) => s.dismiss)
  const apk = result?.kind === 'available' ? result.apk : null
  const open = Boolean(apk) && !dismissed

  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState(0)
  const [message, setMessage] = useState('')
  const activeRef = useRef(false)

  // 订阅应用内下载进度（仅安卓会收到事件）
  useEffect(
    () =>
      onDownloadProgress((e: DownloadEvent) => {
        if (!activeRef.current) return
        if (e.state === 'downloading') {
          setPhase('downloading')
          setProgress(e.progress)
          setMessage(e.message)
        } else if (e.state === 'installing') {
          setPhase('installing')
          setProgress(100)
          setMessage(e.message)
        } else if (e.state === 'done') {
          activeRef.current = false
          setPhase('idle')
          setProgress(0)
          setMessage('')
        } else if (e.state === 'error') {
          activeRef.current = false
          setPhase('error')
          setMessage(e.message || '下载失败，请稍后重试')
        }
      }),
    []
  )

  // 关闭弹窗时重置进度
  useEffect(() => {
    if (open) return
    activeRef.current = false
    setPhase('idle')
    setProgress(0)
    setMessage('')
  }, [open])

  if (!apk) return null

  const busy = phase === 'resolving' || phase === 'downloading' || phase === 'installing'

  /** 蓝奏云免费账号不能分享 APK 时的兜底：改用 GitHub Releases 的应用内下载 */
  const tryGithubFallback = async (): Promise<boolean> => {
    if (!isAndroid) return false
    setMessage('蓝奏云限制分享 APK，正在检查 GitHub 更新…')
    try {
      const gh = await checkUpdate()
      if (gh.kind !== 'available' || !gh.info.apk) return false
      setMessage(`正在改用 GitHub 下载 v${gh.info.version}…`)
      activeRef.current = true
      await downloadApkAndInstall(
        gh.info.apk.url,
        gh.info.version ? `影匣 v${gh.info.version} 更新` : '影匣 更新'
      )
      return true
    } catch {
      return false
    }
  }

  const start = async () => {
    if (busy) return
    setPhase('resolving')
    setProgress(0)
    setMessage('正在解析蓝奏云下载直链…')
    try {
      const url = await resolveLanzouDownload(apk)
      activeRef.current = true
      await downloadApkAndInstall(
        url,
        apk.version ? `影匣 v${apk.version} 更新` : '影匣 更新',
        lanzouDownloadHeaders()
      )
      if (!isAndroid) {
        activeRef.current = false
        setPhase('idle')
        dismiss()
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '下载失败，请稍后重试'
      if (lanzouErrorCode(e) === LANZOU_ERR_APK_BLOCKED && (await tryGithubFallback())) return
      activeRef.current = false
      setPhase('error')
      setMessage(msg)
    }
  }

  return (
    <Sheet
      open={open}
      onClose={() => {
        if (!busy) dismiss()
      }}
      title="软件更新"
      footer={
        busy ? (
          <Button variant="outline" className="w-full" onClick={dismiss}>
            后台下载
          </Button>
        ) : (
          <div className="flex gap-2.5">
            <Button variant="outline" className="flex-1" onClick={dismiss}>
              稍后
            </Button>
            <Button className="flex-[1.4]" onClick={() => void start()}>
              <Icon name="download" size={16} />
              {phase === 'error' ? '重新下载' : '立即更新'}
            </Button>
          </div>
        )
      }
    >
      <div className="flex items-center gap-3.5 pb-4">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-reel-soft text-reel-dark">
          <Icon name="download" size={22} weight={2} />
        </span>
        <div className="min-w-0">
          <div className="text-title font-semibold text-ink">
            {apk.version ? `发现新版本 v${apk.version}` : '发现新版本'}
          </div>
          <div className="mt-0.5 text-caption text-ink-faint">
            当前版本 v{APP_VERSION}，建议更新到最新版本
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-paper-line bg-paper-sunken p-3">
        <div className="truncate text-body-sm font-medium text-ink">{apk.fileName}</div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-faint">
          <span className="rounded-full bg-paper-card px-2 py-0.5 text-micro font-medium text-reel-dark">
            蓝奏云
          </span>
          {apk.size && <span>{apk.size}</span>}
          {apk.uploadTime && (
            <>
              <span aria-hidden>·</span>
              <span>{apk.uploadTime}</span>
            </>
          )}
        </div>
      </div>

      <p className="mt-3 text-caption leading-relaxed text-ink-faint">
        点击「立即更新」后会解析蓝奏云直链，并在 App 内下载安装，不会跳转到浏览器。
      </p>

      {busy && (
        <div className="mt-4 animate-popIn rounded-xl border border-reel/30 bg-reel-soft p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-body-sm font-medium text-reel-dark">{message}</span>
            {phase !== 'resolving' && (
              <span className="shrink-0 text-micro tabular-nums text-reel-dark">{progress}%</span>
            )}
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-reel/20">
            <div
              className={clsx(
                'h-full rounded-full bg-reel transition-all duration-300 ease-standard',
                phase === 'resolving' && 'animate-pulseSoft'
              )}
              style={{ width: `${phase === 'resolving' ? 12 : Math.max(4, progress)}%` }}
            />
          </div>
          {phase === 'installing' && (
            <p className="mt-2 text-micro leading-relaxed text-reel-dark">
              若没有自动弹出安装界面，可在通知栏点击「影匣 更新已就绪」。
            </p>
          )}
        </div>
      )}

      {phase === 'error' && (
        <div className="mt-4 rounded-xl bg-paper-sunken px-3 py-2.5 text-caption leading-relaxed text-danger">
          {message}
          <button
            type="button"
            onClick={() => window.open(RELEASES_URL, '_blank', 'noopener,noreferrer')}
            className="pressable mt-1 flex min-h-touch items-center text-caption font-medium text-reel-dark underline"
          >
            打开 GitHub Releases 手动下载
          </button>
        </div>
      )}
    </Sheet>
  )
}
