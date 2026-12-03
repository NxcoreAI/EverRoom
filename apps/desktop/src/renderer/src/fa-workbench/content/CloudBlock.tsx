/**
 * 云盘区块：项目挂坚果云的目录。
 * 凭证由云端登录态自动带上（SaaS 把云盘配好），这页不填任何连接信息。
 *
 * 没挂载时：给按项目名匹配的备选目录，外加可自由浏览全盘的面包屑浏览器。
 * 挂载后：浏览被圈在挂载目录之内——只能往子目录下钻、返回上级，面包屑不再可点着跳到别处；
 * 要换挂载目录先取消挂载。上传落在当前浏览的子目录，助手写文件走挂载目录（cloud_drive_write）。
 * 列表不设内层滚动：整页一根滚轴到底，避免内外两层滚。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowUp, ChevronRight, FileText, Folder, FolderOpen, Link2, RefreshCw, Upload } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import { faMonthDay } from '../format'
import type { FaListedProject } from './FaProjectList'
import { FaActs, FaContentSkeleton, FaCxError, FaLink, FaRowsSkeleton, FaSection } from './atoms'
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

export function CloudBlock({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const cloud = window.nxcore?.cloudDrive
  const [status, setStatus] = useState<{
    configured: boolean; baseUrl: string | null; reachable: boolean; username: string | null; error: string | null
  } | null>(null)
  const [statusFailed, setStatusFailed] = useState(false)
  const [mount, setMount] = useState<{ drivePath: string; mountedAt: string } | null>(null)
  const [suggestions, setSuggestions] = useState<SuggestionRow[]>([])
  const [browsePath, setBrowsePath] = useState('/')
  const [entries, setEntries] = useState<EntryRow[] | null>(null)
  const [entriesError, setEntriesError] = useState<string | null>(null)
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [tick, setTick] = useState(0)
  const [listTick, setListTick] = useState(0)

  const refreshStatus = useCallback(() => {
    if (!cloud) return
    void cloud.status().then((value) => {
      setStatus(value)
      setStatusFailed(false)
    }).catch(() => setStatusFailed(true))
  }, [cloud])

  useEffect(() => { refreshStatus() }, [refreshStatus, tick])

  // 挂载关系和备选目录：连接状态、项目、手动刷新变了都重取。
  useEffect(() => {
    if (!cloud || !status?.configured || !status?.reachable) { setMount(null); setSuggestions([]); return }
    let cancelled = false
    void cloud.getMount(project.dealId).then((value) => { if (!cancelled) setMount(value) }).catch(() => undefined)
    void cloud.suggest(project.dealId).then((value) => { if (!cancelled) setSuggestions(value.suggestions) }).catch(() => undefined)
    return () => { cancelled = true }
  }, [cloud, status?.configured, status?.reachable, project.dealId, tick])

  // 挂上以后浏览从挂载目录起步；换项目时清回起点。
  useEffect(() => {
    setBrowsePath(mount?.drivePath ?? '/')
  }, [project.dealId, mount?.drivePath])

  // 浏览器：跟着路径走。上传完成后借 listTick 重取。
  useEffect(() => {
    if (!cloud || !status?.configured || !status?.reachable) { setEntries(null); return }
    let cancelled = false
    setEntries(null)
    setEntriesError(null)
    void cloud.list(browsePath).then((value) => { if (!cancelled) setEntries(value.entries) })
      .catch((error) => { if (!cancelled) setEntriesError(error instanceof Error ? error.message : String(error)) })
    return () => { cancelled = true }
  }, [cloud, status?.configured, status?.reachable, browsePath, listTick])

  const applyMount = async (drivePath: string): Promise<void> => {
    if (!cloud || busyPath) return
    setBusyPath(drivePath)
    try {
      const next = await cloud.setMount(project.dealId, drivePath)
      setMount(next)
      setBrowsePath(next.drivePath)
      showToast({ title: t('faWorkbench:cloud.mounted', { path: drivePath }) })
    } catch (error) {
      showToast({ title: error instanceof Error ? error.message : String(error), variant: 'error' })
    } finally {
      setBusyPath(null)
    }
  }

  const removeMount = async (): Promise<void> => {
    if (!cloud || !mount || busyPath) return
    setBusyPath(mount.drivePath)
    try {
      await cloud.removeMount(project.dealId)
      setMount(null)
      setBrowsePath('/')
      showToast({ title: t('faWorkbench:cloud.unmounted') })
    } catch (error) {
      showToast({ title: error instanceof Error ? error.message : String(error), variant: 'error' })
    } finally {
      setBusyPath(null)
    }
  }

  const uploadFiles = async (): Promise<void> => {
    const files = window.nxcore?.files
    if (!cloud || !mount || !files || uploading) return
    const picked = await files.pickPaths()
    if (picked.length === 0) return
    const root = mount.drivePath.replace(/\/+$/, '')
    const subPath = browsePath === root ? undefined : browsePath.startsWith(`${root}/`) ? browsePath.slice(root.length + 1) : undefined
    setUploading(true)
    try {
      const results = await cloud.upload(project.dealId, picked, subPath)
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

  // 没挂载时的全盘面包屑（可点）；挂载后只显示挂载目录以内的相对位置（不可点）。
  const crumbs = useMemo(() => {
    const list = [{ label: '/', path: '/' }]
    let current = ''
    for (const part of browsePath.split('/').filter(Boolean)) {
      current += `/${part}`
      list.push({ label: part, path: current })
    }
    return list
  }, [browsePath])

  const mountRoot = mount?.drivePath.replace(/\/+$/, '') ?? null
  const atMountRoot = mountRoot !== null && browsePath === mountRoot
  const relativeSegments = mountRoot === null ? [] : browsePath.slice(mountRoot.length).split('/').filter(Boolean)
  const parentOfBrowse = browsePath === '/' ? null : browsePath.slice(0, browsePath.lastIndexOf('/')) || '/'

  if (!cloud) {
    return <div className="fa-cx fa-cx-cbody fa-cloud"><p className="fa-empty">{t('faWorkbench:cloud.unavailable')}</p></div>
  }

  // 状态还在取：骨架，别把加载中当成未连接。取不到才如实报错。
  if (status === null) {
    return (
      <div className="fa-cx fa-cx-cbody fa-cloud">
        {statusFailed ? (
          <FaSection title={t('faWorkbench:cloud.mountTitle')}>
            <FaCxError>{t('faWorkbench:cloud.statusFailed')}</FaCxError>
          </FaSection>
        ) : (
          <FaContentSkeleton sections={2} />
        )}
      </div>
    )
  }

  if (!status.configured) {
    return (
      <div className="fa-cx fa-cx-cbody fa-cloud">
        <FaSection title={t('faWorkbench:cloud.mountTitle')}>
          <p className="fa-empty">{t('faWorkbench:cloud.notConnected')}</p>
        </FaSection>
      </div>
    )
  }
  if (!status.reachable) {
    return (
      <div className="fa-cx fa-cx-cbody fa-cloud">
        <FaSection
          title={t('faWorkbench:cloud.mountTitle')}
          trailing={(
            <FaActs>
              <button type="button" className="fa-cx-btn fa-cx-btn-sm" onClick={() => setTick((value) => value + 1)}>
                <RefreshCw aria-hidden="true" strokeWidth={1.8} />
                {t('faWorkbench:cloud.refresh')}
              </button>
            </FaActs>
          )}
        >
          {status.error ? <FaCxError>{status.error}</FaCxError> : null}
          <p className="fa-empty">{t('faWorkbench:cloud.unreachable')}</p>
        </FaSection>
      </div>
    )
  }

  const rows = entries === null
    ? (entriesError ? null : <FaRowsSkeleton rows={4} />)
    : entries.length === 0
      ? <p className="fa-empty">{t('faWorkbench:cloud.emptyDir')}</p>
      : [...entries]
        .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
        .map((entry) => (
          <div className="fa-cx-pfrow" key={entry.name}>
            <span className="fa-cx-ico" aria-hidden="true">
              {entry.isDir ? <Folder size={16} strokeWidth={1.8} /> : <FileText size={16} strokeWidth={1.8} />}
            </span>
            <span className="fa-cx-pf-main">
              <span className="fa-cx-pf-name">
                {entry.isDir ? (
                  <button type="button" className="fa-cloud-dir" onClick={() => setBrowsePath(joinPath(browsePath, entry.name))}>
                    {entry.name}
                  </button>
                ) : entry.name}
              </span>
              {entry.isDir ? null : (
                <span className="fa-cx-c-sub">{[formatSize(entry.size), faMonthDay(entry.modified)].filter(Boolean).join(' · ')}</span>
              )}
            </span>
          </div>
        ))

  if (mount) {
    return (
      <div className="fa-cx fa-cx-cbody fa-cloud">
        <FaSection
          title={t('faWorkbench:cloud.mountTitle')}
          trailing={(
            <FaActs>
              <button type="button" className="fa-cx-btn fa-cx-btn-sm" onClick={() => setTick((value) => value + 1)}>
                <RefreshCw aria-hidden="true" strokeWidth={1.8} />
                {t('faWorkbench:cloud.refresh')}
              </button>
            </FaActs>
          )}
        >
          <div className="fa-cloud-card">
            <div className="fa-cx-pfrow">
              <span className="fa-cx-ico" aria-hidden="true"><FolderOpen size={16} strokeWidth={1.8} /></span>
              <span className="fa-cx-pf-main">
                <span className="fa-cx-pf-name">{mount.drivePath}</span>
                <span className="fa-cx-c-sub">{t('faWorkbench:cloud.mountedAt')} {faMonthDay(mount.mountedAt)}</span>
              </span>
              <span className="fa-cx-pf-acts">
                <FaLink onClick={() => void removeMount()}>{t('faWorkbench:cloud.unmountAction')}</FaLink>
              </span>
            </div>
          </div>
        </FaSection>

        <FaSection
          title={t('faWorkbench:cloud.browseTitle')}
          trailing={(
            <FaActs>
              {atMountRoot ? null : (
                <button type="button" className="fa-cx-btn fa-cx-btn-sm" onClick={() => setBrowsePath(parentOfBrowse ?? '/')}>
                  <ArrowUp aria-hidden="true" strokeWidth={1.8} />
                  {t('faWorkbench:cloud.goUp')}
                </button>
              )}
              <button type="button" className="fa-cx-btn fa-cx-btn-sm" onClick={() => void uploadFiles()} disabled={uploading}>
                <Upload aria-hidden="true" strokeWidth={1.8} />
                {t('faWorkbench:cloud.uploadAction')}
              </button>
            </FaActs>
          )}
        >
          <div className="fa-cloud-where">
            <span>{mount.drivePath}</span>
            {relativeSegments.map((segment) => (
              <span className="fa-cloud-seg" key={segment}>
                <ChevronRight aria-hidden="true" strokeWidth={1.8} />
                {segment}
              </span>
            ))}
          </div>
          {entriesError ? <FaCxError>{entriesError}</FaCxError> : null}
          <div className="fa-cloud-card">
            {rows}
          </div>
        </FaSection>
      </div>
    )
  }

  return (
    <div className="fa-cx fa-cx-cbody fa-cloud">
      {suggestions.length > 0 ? (
        <FaSection title={t('faWorkbench:cloud.suggestTitle')} count={suggestions.length}>
          <div className="fa-cloud-card">
            {suggestions.map((suggestion) => (
              <div className="fa-cx-pfrow" key={suggestion.drivePath} title={suggestion.drivePath}>
                <span className="fa-cx-ico" aria-hidden="true"><Folder size={16} strokeWidth={1.8} /></span>
                <span className="fa-cx-pf-main">
                  <span className="fa-cx-pf-name">{suggestion.dirName}</span>
                  <span className="fa-cx-c-sub">{suggestion.drivePath}</span>
                </span>
                <span className="fa-cx-pf-acts">
                  <FaLink onClick={() => void applyMount(suggestion.drivePath)}>
                    <Link2 aria-hidden="true" strokeWidth={1.8} />
                    {t('faWorkbench:cloud.mountAction')}
                  </FaLink>
                </span>
              </div>
            ))}
          </div>
        </FaSection>
      ) : null}

      <FaSection
        title={t('faWorkbench:cloud.browseTitle')}
        trailing={(
          <FaActs>
            <button
              type="button"
              className="fa-cx-btn fa-cx-btn-sm"
              onClick={() => void applyMount(browsePath)}
              disabled={Boolean(busyPath) || browsePath === '/'}
            >
              <Link2 aria-hidden="true" strokeWidth={1.8} />
              {t('faWorkbench:cloud.mountThis')}
            </button>
          </FaActs>
        )}
      >
        <nav className="fa-cloud-crumbs" aria-label={t('faWorkbench:cloud.browseTitle')}>
          {crumbs.map((crumb, index) => (
            <span className="fa-cloud-crumb" key={crumb.path}>
              {index > 0 ? <ChevronRight aria-hidden="true" strokeWidth={1.8} /> : null}
              <button type="button" onClick={() => setBrowsePath(crumb.path)}>{crumb.label}</button>
            </span>
          ))}
        </nav>
        {entriesError ? <FaCxError>{entriesError}</FaCxError> : null}
        <div className="fa-cloud-card">
          {rows}
        </div>
      </FaSection>
    </div>
  )
}