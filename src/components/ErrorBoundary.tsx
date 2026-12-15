import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
  exporting: boolean
  message: string
}

/**
 * 顶层错误边界：任何页面抛错都不至于白屏，
 * 用户至少还能「导出数据」把片库抢救出来。
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, exporting: false, message: '' }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[影匣] 界面渲染出错：', error, info.componentStack)
  }

  private recover = () => {
    try {
      window.location.hash = '#/'
    } catch {
      /* 忽略 */
    }
    this.setState({ error: null, message: '' })
  }

  private emergencyExport = async () => {
    if (this.state.exporting) return
    this.setState({ exporting: true, message: '' })
    try {
      let file: unknown
      try {
        const { buildBackup, downloadJson } = await import('../lib/backup')
        try {
          file = await buildBackup({ posters: false, vaultMode: 'none' })
        } catch {
          // 完整备份构建失败时退到最原始的记录，能救多少算多少
          const { listTitles } = await import('../lib/db')
          const rows = await listTitles('library')
          file = {
            app: 'reelvault',
            version: 2,
            exportedAt: new Date().toISOString(),
            options: { posters: false, vault: 'none' },
            library: rows,
            collections: []
          }
        }
        const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 12)
        const save = await downloadJson(file, `reelvault-emergency-${stamp}.json`)
        this.setState({
          message:
            save.mode === 'saved'
              ? '已导出到 Documents/ReelVault 文件夹'
              : save.mode === 'shared'
                ? '已调起系统分享，请选择保存位置'
                : save.mode === 'cancelled'
                  ? '已取消分享，文件未保存'
                  : '已开始导出下载（浏览器下载目录）'
        })
      } catch (e) {
        this.setState({ message: `导出失败：${e instanceof Error ? e.message : '未知错误'}` })
      }
    } finally {
      this.setState({ exporting: false })
    }
  }

  render() {
    if (!this.state.error) return this.props.children
    const { exporting, message } = this.state
    return (
      <div className="flex min-h-full flex-col items-center justify-center bg-paper px-6 py-12 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-danger/12 text-page font-semibold text-danger">
          !
        </div>
        <h1 className="mt-5 font-display text-headline font-semibold text-ink">界面出了点问题</h1>
        <p className="mt-2 max-w-[320px] text-body-sm leading-relaxed text-ink-soft">
          刚才的页面渲染出错中断了。你的片库数据仍然保存在本机，可以先导出一份应急备份，再尝试恢复。
        </p>

        <div className="mt-6 flex w-full max-w-[300px] flex-col gap-2.5">
          <button
            type="button"
            onClick={() => void this.emergencyExport()}
            disabled={exporting}
            className="inline-flex h-11 items-center justify-center rounded-xl bg-ink px-4 text-body-sm font-medium text-ink-inverse shadow-e1 disabled:opacity-40"
          >
            {exporting ? '正在导出…' : '导出数据（应急备份）'}
          </button>
          <button
            type="button"
            onClick={this.recover}
            className="inline-flex h-11 items-center justify-center rounded-xl border border-paper-lineStrong px-4 text-body-sm font-medium text-ink"
          >
            返回首页重试
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex h-11 items-center justify-center rounded-xl px-4 text-body-sm font-medium text-ink-soft"
          >
            刷新页面
          </button>
        </div>

        {message && (
          <p className="mt-4 max-w-[320px] text-caption leading-relaxed text-ink-faint">{message}</p>
        )}
        <p className="mt-6 max-w-[300px] break-all text-micro leading-relaxed text-ink-faint">
          {this.state.error?.message}
        </p>
      </div>
    )
  }
}
