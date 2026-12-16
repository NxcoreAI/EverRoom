/**
 * 云盘区块：项目挂坚果云的目录。
 * 凭证由云端登录态自动带上（SaaS 把云盘配好），这页不填任何连接信息。
 *
 * 版式照原型（/Users/xjwang/Downloads/fa_ui_demo.html 优化版）：
 * 1. 一行挂载状态条：同步点 + 挂载路径 + 同步日期 + 同步/解除挂载。
 * 2. 工具栏：路径面包屑在左；搜索、返回上级、上传文件、挂载此目录在右。
 * 3. 文件表格：复选框列、名称、修改时间、大小、快捷操作；表头常驻，行高紧凑，文件夹置顶。
 * 4. 行尾按钮平时淡出，悬停到这一行才出现；PDF 的「速读」在悬停后最显眼。
 * 5. 选了文件，底部浮出多选操作条（下载提示 + 取消）。
 * 速读：把文件交给项目的对话，对话区展开，助手读完给出要点。
 * 列表不设内层滚动：整页一根滚轴到底。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp, ChevronRight, Download, FileText, Folder, FolderOpen, Link2, RefreshCw, Search, Sparkles, Unlink, Upload, X,
} from 'lucide-react'
import type { CloudDriveMode } from '../../../../shared/cloud-drive'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import { faMonthDay } from '../format'
import { useFaChatOpen } from '../chat/chatPanel'
import { handOffToProject } from '../chat/handoff'
import type { FaListedProject } from './FaProjectList'
import { FaButton, FaCheck, FaContentSkeleton, FaCxError, FaInput, FaRowsSkeleton } from './atoms'
import './cloud-block.css'

interface EntryRow {
  name: string
  isDir: boolean
  size: number
  modified: string | null
}

interface SuggestionRow {
  drivePath: string
  dirName: string
  matchedOn: string
}

function formatSize(size: number): string {
  if (size <= 0) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`
  return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function joinPath(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`
}

const isPdf = (name: string): boolean => /\.pdf$/i.test(name)

export function CloudBlock({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const cloud = window.nxcore?.cloudDrive
  // 速读要把对话区放出来：云盘页和对话区在同一页的骨架下，这个钩子拿到的是这一页的开合。
  const chat = useFaChatOpen()
  const [status, setStatus] = useState<{
    configured: boolean
    baseUrl: string | null
    reachable: boolean
    username: string | null
    error: string | null
    mode?: CloudDriveMode
    localRoot?: string | null
  } | null>(null)
  const [statusFailed, setStatusFailed] = useState(false)
  const [mount, setMount] = useState<{ drivePath: string; mountedAt: string } | null>(null)
  const [mountLoaded, setMountLoaded] = useState(false)
  const [mountBusy, setMountBusy] = useState(false)
  const [suggestions, setSuggestions] = useState<SuggestionRow[]>([])
  const [browsePath, setBrowsePath] = useState('/')
  const [entries, setEntries] = useState<EntryRow[] | null>(null)
  const [entriesError, setEntriesError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [tick, setTick] = useState(0)
  const [listTick, setListTick] = useState(0)
  const [syncing, setSyncing] = useState(false)

  const refreshStatus = useCallback(() => {
    if (!cloud) return
    void cloud.status().then((value) => {
      setStatus(value)
      setStatusFailed(false)
    }).catch(() => {
      setStatusFailed(true)
      setStatus(null)
    })
  }, [cloud])

  useEffect(() => { refreshStatus() }, [refreshStatus, tick])

  // 自动探测本机坚果云：若已安装且找到同步目录、且用户未主动切回云端，则零配置自动切入本地免限流模式。
  useEffect(() => {
    if (!cloud || typeof cloud.detectLocalNutstore !== 'function') return
    if (status === null) return
    let cancelled = false
    void cloud.detectLocalNutstore().then((detected) => {
      if (cancelled) return
      const optOut = typeof window !== 'undefined' && window.localStorage.getItem('fa.cloud.preferWebdav') === '1'
      if (
        !optOut &&
        status.mode !== 'local_nutstore' &&
        status.mode !== 'alist' &&
        detected.recommendedRoot &&
        typeof cloud.setLocalNutstoreRoot === 'function'
      ) {
        void cloud.setLocalNutstoreRoot(detected.recommendedRoot).then((nextStatus) => {
          if (!cancelled) {
            setStatus(nextStatus)
            setTick((v) => v + 1)
          }
        }).catch(() => undefined)
      }
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [cloud, status?.mode, status === null])

  // 挂载关系和备选目录：先查本地 SQLite 挂载（0 网络开销）；仅未挂载时才扫描备选目录，避免已挂载项目白打 WebDAV 触发 429。
  useEffect(() => {
    if (!cloud || !status?.configured || !status?.reachable) {
      setMount(null)
      setMountLoaded(false)
      setSuggestions([])
      return
    }
    let cancelled = false
    setMountLoaded(false)
    void cloud.getMount(project.dealId).then((value) => {
      if (cancelled) return
      setMount(value)
      setBrowsePath(value?.drivePath ?? '/')
      setQuery('')
      setPicked(new Set())
      setMountLoaded(true)
      if (!value) {
        void cloud.suggest(project.dealId).then((res) => {
          if (!cancelled) setSuggestions(res.suggestions)
        }).catch(() => undefined)
      } else {
        setSuggestions([])
      }
    }).catch(() => {
      if (!cancelled) setMountLoaded(true)
    })
    return () => { cancelled = true }
  }, [cloud, status?.configured, status?.reachable, project.dealId, tick])

  // 浏览器：等挂载关系确定后再按真实路径拉目录，避免已挂载项目先多余打一次 list("/")。
  useEffect(() => {
    if (!cloud || !status?.configured || !status?.reachable || !mountLoaded) { setEntries(null); return }
    let cancelled = false
    setEntries(null)
    setEntriesError(null)
    void cloud.list(browsePath).then((value) => { if (!cancelled) setEntries(value.entries) })
      .catch((error) => { if (!cancelled) setEntriesError(error instanceof Error ? error.message : String(error)) })
    return () => { cancelled = true }
  }, [cloud, status?.configured, status?.reachable, mountLoaded, browsePath, listTick])

  const applyMount = async (drivePath: string): Promise<void> => {
    if (!cloud || mountBusy) return
    setMountBusy(true)
    try {
      const next = await cloud.setMount(project.dealId, drivePath)
      setMount(next)
      setBrowsePath(next.drivePath)
      showToast({ title: t('faWorkbench:cloud.mounted', { path: drivePath }) })
    } catch (error) {
      showToast({ title: error instanceof Error ? error.message : String(error), variant: 'error' })
    } finally {
      setMountBusy(false)
    }
  }

  const removeMount = async (): Promise<void> => {
    if (!cloud || !mount || mountBusy) return
    setMountBusy(true)
    try {
      await cloud.removeMount(project.dealId)
      setMount(null)
      setBrowsePath('/')
      showToast({ title: t('faWorkbench:cloud.unmounted') })
    } catch (error) {
      showToast({ title: error instanceof Error ? error.message : String(error), variant: 'error' })
    } finally {
      setMountBusy(false)
    }
  }

  const uploadFiles = async (): Promise<void> => {
    const files = window.nxcore?.files
    if (!cloud || !mount || !files || uploading) return
    const pickedPaths = await files.pickPaths()
    if (pickedPaths.length === 0) return
    const root = mount.drivePath.replace(/\/+$/, '')
    const subPath = browsePath === root ? undefined : browsePath.startsWith(`${root}/`) ? browsePath.slice(root.length + 1) : undefined
    setUploading(true)
    try {
      const results = await cloud.upload(project.dealId, pickedPaths, subPath)
      const failed = results.filter((item) => item.error)
      if (failed.length > 0) {
        showToast({
          title: t('faWorkbench:cloud.uploadFailed'),
          message: failed.map((item) => `${item.name}：${item.error}`).join('；'),
          variant: 'error',
        })
      }
      const done = results.filter((item) => !item.error)
      if (done.length > 0) {
        showToast({ title: t('faWorkbench:cloud.uploadedCount', { count: done.length }) })
      }
      setListTick((value) => value + 1)
    } catch (error) {
      showToast({ title: error instanceof Error ? error.message : String(error), variant: 'error' })
    } finally {
      setUploading(false)
    }
  }

  const mountRoot = useMemo(() => mount?.drivePath.replace(/\/+$/, '') ?? null, [mount?.drivePath])
  const atRoot = mountRoot !== null && browsePath === mountRoot
  const parentOfBrowse = browsePath === '/' ? null : browsePath.slice(0, browsePath.lastIndexOf('/')) || '/'

  const refreshCloud = (): void => {
    if (!cloud || !mount || syncing) return
    setSyncing(true)
    setTick((value) => value + 1)
    setListTick((value) => value + 1)
    window.setTimeout(() => { setSyncing(false) }, 800)
  }

  const openLocalFolder = async (): Promise<void> => {
    if (typeof cloud?.openLocalMirror !== 'function' || !mount) return
    try {
      const result = await cloud.openLocalMirror(project.dealId)
      if (!result.opened && result.error) {
        showToast({ title: result.error, variant: 'error' })
      }
    } catch (error) {
      showToast({ title: error instanceof Error ? error.message : String(error), variant: 'error' })
    }
  }

  /** 速读：把这份文件交给项目的对话，对话区展开。路径按挂载目录写相对路径，助手的 cloud_drive_read 认这个写法。 */
  const readWithAssistant = (name: string): void => {
    const root = mountRoot ?? ''
    const rel = root && browsePath.startsWith(root) ? browsePath.slice(root.length).replace(/^\/+/, '') : ''
    const fileName = rel ? `${rel}/${name}` : name
    chat.setOpen(true)
    handOffToProject({
      roomId: project.roomId,
      prompt: `请速读云盘文件「${fileName}」，列出核心要点、关键数字和风险点。`,
      displayPrompt: `速读「${name}」`,
    })
  }

  // 面包屑：从盘根一路列到当前位置；挂载目录以上的段只能看，不能点。
  const crumbs = useMemo(() => {
    const list: Array<{ label: string; path: string; inMount: boolean }> = [{ label: '/', path: '/', inMount: false }]
    let current = ''
    for (const part of browsePath.split('/').filter(Boolean)) {
      current += `/${part}`
      list.push({
        label: part,
        path: current,
        inMount: mountRoot === null ? true : current.length >= mountRoot.length,
      })
    }
    return list
  }, [browsePath, mountRoot])

  const handlePickLocalNutstore = async (): Promise<void> => {
    if (!cloud || typeof cloud.pickLocalNutstoreRoot !== 'function') return
    try {
      const result = await cloud.pickLocalNutstoreRoot()
      if (!result.selected || !result.status) return
      if (typeof window !== 'undefined') window.localStorage.removeItem('fa.cloud.preferWebdav')
      setStatus(result.status)
      setTick((v) => v + 1)
      showToast({ title: t('faWorkbench:cloud.localRootEnabled', { path: result.selected }) })
    } catch (error) {
      showToast({ title: error instanceof Error ? error.message : String(error), variant: 'error' })
    }
  }

  const handleSwitchToCloud = async (): Promise<void> => {
    if (!cloud || typeof cloud.setLocalNutstoreRoot !== 'function') return
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem('fa.cloud.preferWebdav', '1')
      const nextStatus = await cloud.setLocalNutstoreRoot(null)
      setStatus(nextStatus)
      setTick((v) => v + 1)
      showToast({ title: t('faWorkbench:cloud.switchedToCloud') })
    } catch (error) {
      showToast({ title: error instanceof Error ? error.message : String(error), variant: 'error' })
    }
  }

  if (!cloud) {
    return <div className="fa-cx fa-cx-cbody fa-cloud"><p className="fa-empty">{t('faWorkbench:cloud.unavailable')}</p></div>
  }

  // 状态还在取：骨架，别把加载中当成未连接。取不到才如实报错。
  if (status === null) {
    return (
      <div className="fa-cx fa-cx-cbody fa-cloud">
        {statusFailed ? (
          <div className="fa-cloud-say">
            <FaCxError>{t('faWorkbench:cloud.statusFailed')}</FaCxError>
            <FaButton size="sm" onClick={() => setTick((value) => value + 1)}>{t('faWorkbench:cloud.refresh')}</FaButton>
          </div>
        ) : (
          <FaContentSkeleton sections={2} />
        )}
      </div>
    )
  }

  if (!status.configured) {
    return (
      <div className="fa-cx fa-cx-cbody fa-cloud">
        <p className="fa-empty">{t('faWorkbench:cloud.notConnected')}</p>
      </div>
    )
  }
  if (!status.reachable) {
    return (
      <div className="fa-cx fa-cx-cbody fa-cloud">
        <div className="fa-cloud-say">
          {status.error ? <FaCxError>{status.error}</FaCxError> : null}
          <p className="fa-empty">{t('faWorkbench:cloud.unreachable')}</p>
          <FaButton size="sm" icon={<RefreshCw strokeWidth={1.8} />} onClick={() => setTick((value) => value + 1)}>
            {t('faWorkbench:cloud.refresh')}
          </FaButton>
        </div>
      </div>
    )
  }

  const sorted = entries === null
    ? null
    : [...entries].sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
  const needle = query.trim().toLowerCase()
  const visible = sorted === null ? null : needle ? sorted.filter((entry) => entry.name.toLowerCase().includes(needle)) : sorted
  const allChecked = Boolean(visible && visible.length > 0 && visible.every((entry) => picked.has(entry.name)))
  const anyChecked = visible !== null && visible.some((entry) => picked.has(entry.name))

  const toggleOne = (name: string, on: boolean): void => {
    setPicked((current) => {
      const next = new Set(current)
      if (on) next.add(name)
      else next.delete(name)
      return next
    })
  }
  const toggleAll = (on: boolean): void => {
    setPicked(on ? new Set((visible ?? []).map((entry) => entry.name)) : new Set())
  }

  const row = (entry: EntryRow) => {
    const checked = picked.has(entry.name)
    return (
      <tr key={entry.name} className={checked ? 'is-picked' : undefined}>
        <td className="fa-cloud-cell-check">
          <FaCheck checked={checked} onChange={(event) => toggleOne(entry.name, event.currentTarget.checked)} aria-label={entry.name} />
        </td>
        <td className="fa-cloud-cell-name">
          {entry.isDir ? (
            <button type="button" className="fa-cloud-file" onClick={() => { setQuery(''); setBrowsePath(joinPath(browsePath, entry.name)) }}>
              <span className="fa-cloud-fileicon is-folder" aria-hidden="true"><Folder size={14} strokeWidth={1.8} /></span>
              <span className="fa-cloud-filename is-dir">{entry.name}</span>
            </button>
          ) : (
            <span className="fa-cloud-file">
              <span className="fa-cloud-fileicon is-pdf" aria-hidden="true"><FileText size={14} strokeWidth={1.8} /></span>
              <span className="fa-cloud-filename">{entry.name}</span>
            </span>
          )}
        </td>
        <td className="fa-cloud-cell-date">{faMonthDay(entry.modified)}</td>
        <td className="fa-cloud-cell-size">{entry.isDir ? '' : formatSize(entry.size)}</td>
        <td className="fa-cloud-cell-acts">
          <span className="fa-cloud-rowacts">
            {!entry.isDir && isPdf(entry.name) && mount ? (
              <button type="button" className="fa-cloud-read" onClick={() => readWithAssistant(entry.name)}>
                <Sparkles aria-hidden="true" strokeWidth={1.8} />
                {t('faWorkbench:cloud.readAction')}
              </button>
            ) : null}
            {!entry.isDir ? (
              <button
                type="button"
                className="fa-cloud-iconbtn"
                title={t('faWorkbench:cloud.downloadAction')}
                aria-label={t('faWorkbench:cloud.downloadAction')}
                onClick={() => void readWithAssistant(entry.name)}
              >
                <Download aria-hidden="true" strokeWidth={1.8} />
              </button>
            ) : null}
          </span>
        </td>
      </tr>
    )
  }

  const table = (
    <div className="fa-cloud-table">
      <table>
        <colgroup>
          <col className="fa-cloud-col-check" />
          <col />
          <col className="fa-cloud-col-date" />
          <col className="fa-cloud-col-size" />
          <col className="fa-cloud-col-acts" />
        </colgroup>
        <thead>
          <tr>
            <th className="fa-cloud-cell-check">
              <input
                type="checkbox"
                className="fa-cx-chk"
                checked={allChecked}
                ref={(node) => { if (node) node.indeterminate = anyChecked && !allChecked }}
                onChange={(event) => toggleAll(event.currentTarget.checked)}
                aria-label={t('faWorkbench:cloud.selectAll')}
              />
            </th>
            <th>{t('faWorkbench:cloud.colName')}</th>
            <th className="fa-cloud-cell-date">{t('faWorkbench:cloud.colDate')}</th>
            <th className="fa-cloud-cell-size">{t('faWorkbench:cloud.colSize')}</th>
            <th className="fa-cloud-cell-acts">{t('faWorkbench:cloud.colActs')}</th>
          </tr>
        </thead>
        <tbody>
          {entriesError ? (
            <tr>
              <td colSpan={5}>
                <div className="fa-cloud-tablepad">
                  <FaCxError>{entriesError}</FaCxError>
                  <div style={{ marginTop: 8 }}>
                    <FaButton size="sm" icon={<RefreshCw strokeWidth={1.8} />} onClick={() => setListTick((value) => value + 1)}>
                      {t('faWorkbench:cloud.refresh')}
                    </FaButton>
                  </div>
                </div>
              </td>
            </tr>
          ) : visible === null ? (
            <tr><td colSpan={5}><div className="fa-cloud-tablepad"><FaRowsSkeleton rows={5} /></div></td></tr>
          ) : visible.length === 0 ? (
            <tr>
              <td colSpan={5}>
                <div className="fa-cloud-empty">
                  <span className="fa-cloud-emptyico" aria-hidden="true"><FolderOpen size={18} strokeWidth={1.8} /></span>
                  <p>{sorted && sorted.length > 0 && needle ? t('faWorkbench:cloud.noMatch') : t('faWorkbench:cloud.emptyDir')}</p>
                </div>
              </td>
            </tr>
          ) : visible.map(row)}
        </tbody>
      </table>
    </div>
  )

  const toolbar = (
    <div className="fa-cloud-bar">
      <PopoverCrumbs
        crumbs={crumbs}
        label={t('faWorkbench:cloud.browseTitle')}
        onNavigate={(path) => { setQuery(''); setBrowsePath(path) }}
      />
      <div className="fa-cloud-tools">
        <label className="fa-cloud-search">
          <Search aria-hidden="true" strokeWidth={1.8} />
          <FaInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('faWorkbench:cloud.searchPlaceholder')}
            aria-label={t('faWorkbench:cloud.searchPlaceholder')}
          />
          {query ? (
            <button type="button" className="fa-cloud-clear" aria-label={t('faWorkbench:cloud.clearSearch')} onClick={() => setQuery('')}>
              <X aria-hidden="true" strokeWidth={1.8} />
            </button>
          ) : null}
        </label>
        {mount ? (
          <>
            <FaButton size="sm" icon={<ArrowUp strokeWidth={1.8} />} disabled={atRoot} onClick={() => { setQuery(''); setBrowsePath(parentOfBrowse ?? '/') }}>
              {t('faWorkbench:cloud.goUp')}
            </FaButton>
            <FaButton size="sm" icon={<Upload strokeWidth={1.8} />} disabled={uploading} onClick={() => void uploadFiles()}>
              {t('faWorkbench:cloud.uploadAction')}
            </FaButton>
          </>
        ) : (
          <FaButton
            size="sm"
            icon={<Link2 strokeWidth={1.8} />}
            disabled={mountBusy || browsePath === '/'}
            onClick={() => void applyMount(browsePath)}
          >
            {t('faWorkbench:cloud.mountThis')}
          </FaButton>
        )}
      </div>
    </div>
  )

  if (mount) {
    const isLocalNutstore = status.mode === 'local_nutstore'
    return (
      <div className="fa-cx fa-cx-cbody fa-cloud">
        <div className="fa-cloud-strip">
          <span
            className="fa-cloud-state"
            aria-hidden="true"
          />
          <span className="fa-cloud-strip-label">{t('faWorkbench:cloud.mountedAt')}</span>
          <span className="fa-cloud-strip-path">{browsePath}</span>
          <span className="fa-cloud-strip-acts">
            {typeof cloud.openLocalMirror === 'function' ? (
              <button type="button" className="fa-cloud-stripbtn" onClick={() => void openLocalFolder()} title={t('faWorkbench:cloud.openLocalAction')}>
                <FolderOpen aria-hidden="true" strokeWidth={1.8} />
                {t('faWorkbench:cloud.openLocalAction')}
              </button>
            ) : null}
            {isLocalNutstore ? (
              <>
                <button type="button" className="fa-cloud-stripbtn" onClick={() => void handlePickLocalNutstore()} title={t('faWorkbench:cloud.changeLocalDir')}>
                  {t('faWorkbench:cloud.changeLocalDir')}
                </button>
                <button type="button" className="fa-cloud-stripbtn" onClick={() => void handleSwitchToCloud()} title={t('faWorkbench:cloud.switchToCloud')}>
                  {t('faWorkbench:cloud.switchToCloud')}
                </button>
              </>
            ) : (
              <button type="button" className="fa-cloud-stripbtn" disabled={syncing} onClick={() => { refreshCloud() }} title={t('faWorkbench:cloud.refresh')}>
                <RefreshCw aria-hidden="true" strokeWidth={1.8} className={syncing ? 'is-spin' : undefined} />
                {t('faWorkbench:cloud.refresh')}
              </button>
            )}
            <button type="button" className="fa-cloud-stripbtn" onClick={() => void removeMount()} title={t('faWorkbench:cloud.unmountAction')}>
              <Unlink aria-hidden="true" strokeWidth={1.8} />
              {t('faWorkbench:cloud.unmountAction')}
            </button>
          </span>
        </div>

        {toolbar}
        {table}

        {picked.size > 0 ? (
          <div className="fa-cloud-picked">
            <span className="fa-cloud-picked-count">{t('faWorkbench:cloud.pickedCount', { count: picked.size })}</span>
            <button type="button" className="fa-cloud-picked-clear" onClick={() => setPicked(new Set())}>
              <X aria-hidden="true" strokeWidth={1.8} />
              {t('faWorkbench:cloud.clearPicked')}
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div className="fa-cx fa-cx-cbody fa-cloud">
      {suggestions.length > 0 ? (
        <div className="fa-cloud-suggests">
          {suggestions.map((suggestion) => (
            <div className="fa-cloud-suggest" key={suggestion.drivePath} title={suggestion.drivePath}>
              <span className="fa-cloud-fileicon is-folder" aria-hidden="true"><Folder size={14} strokeWidth={1.8} /></span>
              <span className="fa-cloud-suggest-main">
                <span className="fa-cloud-filename is-dir">{suggestion.dirName}</span>
                <span className="fa-cloud-suggest-path">{suggestion.drivePath}</span>
              </span>
              <FaButton size="sm" icon={<Link2 strokeWidth={1.8} />} disabled={mountBusy} onClick={() => void applyMount(suggestion.drivePath)}>
                {t('faWorkbench:cloud.mountAction')}
              </FaButton>
            </div>
          ))}
        </div>
      ) : null}

      {toolbar}
      {table}
    </div>
  )
}

/**
 * 工具栏里的路径：平时只显示末段，点了展开从盘根到当前的全部层级。
 * 挂载目录以上的段只是位置提示，不能点过去。
 */
function PopoverCrumbs({
  crumbs,
  label,
  onNavigate,
}: {
  crumbs: ReadonlyArray<{ label: string; path: string; inMount: boolean }>
  label: string
  onNavigate: (path: string) => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  // 点别处或按 Esc 收起。不用悬停收起：展开后按钮会被替换，鼠标事件会误判成移出。
  useEffect(() => {
    if (!open) return undefined
    const onDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: globalThis.KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  const current = crumbs[crumbs.length - 1]
  return (
    <div className="fa-cloud-crumbs" ref={rootRef}>
      <button
        type="button"
        className="fa-cloud-crumb-toggle"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        title={label}
      >
        <ChevronRight aria-hidden="true" strokeWidth={1.8} />
        <span className="fa-cloud-crumb-text">{current?.label ?? '/'}</span>
      </button>
      {open ? (
        <div className="fa-cloud-crumbs-open" role="menu">
          {crumbs.map((crumb, index) => (
            <span className="fa-cloud-crumb" key={crumb.path}>
              {index > 0 ? <ChevronRight aria-hidden="true" strokeWidth={1.8} /> : null}
              {crumb.inMount ? (
                <button type="button" role="menuitem" onClick={() => { onNavigate(crumb.path); setOpen(false) }}>{crumb.label}</button>
              ) : (
                <span className="fa-cloud-crumb-text">{crumb.label}</span>
              )}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}