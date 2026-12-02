/**
 * 设置页「数据迁移」：从线上 FA 库的备份把项目、机构、投资人导到本机。
 *
 * 两步：先选一份备份，看清里面每张表各有多少行；点导入以后才写数据。
 * 导入按旧编号写，重复导入不会多出两份；上一次导的是哪一份，页面上一直留着。
 */
import { useEffect, useState } from 'react'
import { DatabaseZap, LoaderCircle, Upload } from 'lucide-react'

import { useLocale } from '@/i18n/LocaleContext'
import type { FaDataApi, FaImportPreview, FaImportResult, FaImportSummary } from '../../../../shared/fa-data'

/** 计数字段名到中文名。网关回单数（summary）、界面用复数，两种都认。 */
const COUNT_LABEL_LABEL = (key: string): string => COUNT_LABEL[key] ?? COUNT_LABEL[`${key}s`] ?? COUNT_LABEL[`${key.replace(/ies$/, 'y')}`] ?? key

const COUNT_LABEL: Record<string, string> = {
  projects: '项目', firms: '机构', contacts: '投资人', progress: '工作项进度', tracklog: '对接记录', todos: '待办',
  events: '会议', documents: '文件', watermarkLogs: '分发记录', summaries: '路演小结', callReports: '立项评估',
  investmentEvents: '投资事件', investmentEventRounds: '融资记录',
  closings: '交割', options: '选项', tracks: '赛道', profiles: '同事',
}

export function DataMigrationSettingsSection() {
  const { t } = useLocale()
  // 数据通道在预加载层；应用还是旧版本时这里没有，按钮照常画，按下去如实报不可用。
  const faData: FaDataApi | undefined = window.nxcore?.faData
  const [preview, setPreview] = useState<FaImportPreview | null>(null)
  const [result, setResult] = useState<FaImportResult | null>(null)
  const [last, setLast] = useState<FaImportSummary | null>(null)
  const [busy, setBusy] = useState<'preview' | 'run' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void faData?.lastImport().then(setLast, () => setLast(null))
  }, [faData])

  const pick = async (): Promise<void> => {
    setBusy('preview')
    setError(null)
    setResult(null)
    try {
      if (!faData) throw new Error(t('surface:faDataUnavailable'))
      setPreview(await faData.pickImportBackup())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  const run = async (): Promise<void> => {
    if (!preview) return
    setBusy('run')
    setError(null)
    try {
      if (!faData) throw new Error(t('surface:faDataUnavailable'))
      const imported = await faData.runImport(preview.path)
      setResult(imported)
      setLast({ fileName: preview.fileName, at: new Date().toISOString(), result: imported.counts })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  const counts = result?.counts ?? null
  const skipped = result?.skipped ?? []

  return (
    <section id="settings-data-migration" className="reality-settings-section settings-anchor-section" aria-labelledby="data-migration-settings-title">
      <header>
        <span className="data-migration-icon"><DatabaseZap aria-hidden="true" /></span>
        <div>
          <h2 id="data-migration-settings-title">{t('surface:settings.dataMigrationTitle')}</h2>
          <p>{t('surface:settings.dataMigrationDescription')}</p>
        </div>
      </header>

      <div className="reality-setting-row">
        <div>
          <strong>{preview ? preview.fileName : t('surface:settings.dataMigrationPick')}</strong>
          {last && !preview && last.fileName && !Number.isNaN(new Date(last.at).getTime()) ? <small>{t('surface:settings.dataMigrationLast', { file: last.fileName, at: new Date(last.at).toLocaleString() })}</small> : null}
        </div>
        <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void pick()}>
          {busy === 'preview' ? <LoaderCircle className="spin" aria-hidden="true" /> : <Upload aria-hidden="true" />}
          {t('surface:settings.dataMigrationPickAction')}
        </button>
      </div>

      {preview ? (
        <div className="data-migration-preview">
          {preview.problem ? <p className="settings-danger-error" role="alert">{preview.problem}</p> : null}
          <ul>
            {preview.tables.filter((table) => table.rows > 0 || !table.importable).map((table) => (
              <li key={table.name}>
                <span>{table.name}</span>
                <em>{table.note ?? `${table.rows.toLocaleString()} 行`}</em>
              </li>
            ))}
          </ul>
          <div className="data-migration-actions">
            <button type="button" className="primary-button" disabled={busy !== null || Boolean(preview.problem)} onClick={() => void run()}>
              {busy === 'run' ? <LoaderCircle className="spin" aria-hidden="true" /> : null}
              {busy === 'run' ? t('surface:settings.dataMigrationRunning') : t('surface:settings.dataMigrationRun')}
            </button>
          </div>
        </div>
      ) : null}

      {counts ? (
        <div className="reality-setting-row">
          <div>
            <strong>{t('surface:settings.dataMigrationDone')}</strong>
            <small>
              {Object.entries(counts)
                .filter(([key, value]) => key !== 'skipped' && typeof value === 'number' && value > 0)
                .map(([key, value]) => `${COUNT_LABEL_LABEL(key)} ${String(value)}`)
                .join(' · ')}
            </small>
            {skipped.length ? <small>{t('surface:settings.dataMigrationSkipped', { n: skipped.length })}</small> : null}
          </div>
        </div>
      ) : null}

      {/* 跳过明细：网关给的是“资源名：原因”，原样列出来，让人知道哪几行没导进去。 */}
      {skipped.length ? (
        <div className="reality-setting-row">
          <div>
            <small>{t('surface:settings.dataMigrationSkippedDetail')}</small>
            <ul className="settings-skip-list">
              {skipped.map((line, index) => <li key={`${String(index)}-${line}`}>{line}</li>)}
            </ul>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="reality-setting-row">
          <small className="settings-danger-error" role="alert">{error}</small>
        </div>
      ) : null}
    </section>
  )
}