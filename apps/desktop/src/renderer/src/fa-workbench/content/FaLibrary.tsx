/**
 * 内容区的数据底座：一份取数的客户端，一份全量的数据，一个写入的小钩子。
 *
 * 数据都在本机，量很小，所以一次把全部资源取回来放在内存里，各块自己按项目筛。
 * 其中 actor 是本地当前用户和他的角色（最多一行）。页面从它知道是不是超级管理员，不看同事表的排序。
 * 底座挂在工作台的最外层：名单、内容区、对话区用同一份数据，一处改了处处跟着变。
 * 写入以后用接口返回的那一行就地替换；会带动别的表的写入（改状态、排会、分发）再整体重取一次。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  FA_DATA_CHANNEL_UNAVAILABLE,
  faDataErrorOf,
  type FaDataApi,
  type FaDataError,
  type FaProfile,
  type FaResourceName,
  type FaRow,
} from '../../../../shared/fa-data'
import { faErrorText } from '../format'
import { useFaOwnership } from '../ownership/FaOwnershipContext'

/** 渲染层读写内容区数据的唯一入口。主进程和预加载层还是旧版本时（改了代码还没重启应用），如实报失败。 */
export function desktopFaDataClient(): FaDataApi {
  const api = window.nxcore?.faData
  if (!api || typeof api.list !== 'function') {
    const fail = async (): Promise<never> => { throw new Error(FA_DATA_CHANNEL_UNAVAILABLE) }
    return { list: fail, get: fail, create: fail, update: fail, remove: fail, save: fail, confirmInbox: fail, confirmWithEdits: fail, registerRoom: fail, moveOnBoard: fail, pickImportBackup: fail, runImport: fail, lastImport: fail }
  }
  return api
}

const LIBRARY_RESOURCES: readonly FaResourceName[] = [
  'deals', 'deal_progress', 'deal_tracklog', 'deal_call_reports', 'deal_closings', 'deal_todos', 'calendar_events',
  'deal_documents', 'watermark_logs', 'deal_roadshow_summaries', 'investment_firms', 'investor_contacts', 'investment_events',
  'investment_event_rounds', 'custom_options',
  'track_categories', 'profiles', 'deal_state_changes', 'activity_log', 'deal_insights', 'actor',
]
/** 活动记录只取最近这么多条。 */
const ACTIVITY_PAGE = 500

/** 列表一页取多少条。actor 只有一行，不带分页。 */
const pageSizeOf = (resource: FaResourceName): number | undefined => (resource === 'activity_log' ? ACTIVITY_PAGE : resource === 'actor' ? undefined : 2000)

export type FaLibraryRows = { [K in FaResourceName]: FaRow<K>[] }

/**
 * 一张表的全部行。表长了就按页接着取：只取一页会静默丢掉超出的行（丢的还是最新的），
 * 界面上的数字会跟着少算。每页最多取 maxPage 行，翻页直到取满 total 为止；总数异常大时停在上限，不把内存吃穿。
 */
const ALL_ROWS_CAP = 20_000
const pageOf = async (data: FaDataApi, resource: FaResourceName): Promise<FaRow<FaResourceName>[]> => {
  const pageSize = pageSizeOf(resource)
  if (pageSize === undefined) return (await data.list(resource)).items
  const first = await data.list(resource, { pageSize })
  // 活动记录只取最近一页（ACTIVITY_PAGE 条），不翻页扫整张历史日志表。
  if (resource === 'activity_log') return first.items
  const out = [...first.items]
  let page = 1
  while (out.length < first.total && out.length < ALL_ROWS_CAP) {
    page += 1
    const next = await data.list(resource, { pageSize, page })
    if (next.items.length === 0) break
    out.push(...next.items)
  }
  return out
}

/**
 * 一次取全部。先取项目、同事这些主表；它们没取到就整页报错（没有项目和同事，别的页也没法看）。
 * 其余表一个一个补：哪张失败哪张空着，不把整页卡住；打不开的功能会按空数据画，页面上不谎报“还没有”。
 */
async function loadLibrary(data: FaDataApi): Promise<FaLibraryRows> {
  const rows = {} as FaLibraryRows
  const primary = ['deals', 'profiles', 'actor', 'custom_options', 'track_categories'] as const
  await Promise.all(primary.map(async (resource) => {
    ;(rows as Record<string, unknown>)[resource] = await pageOf(data, resource)
  }))
  const rest = LIBRARY_RESOURCES.filter((resource) => !primary.includes(resource as never))
  await Promise.all(rest.map(async (resource) => {
    try {
      ;(rows as Record<string, unknown>)[resource] = await pageOf(data, resource)
    } catch (error) {
      console.warn(`FA 数据：${resource} 没取到`, error)
      ;(rows as Record<string, unknown>)[resource] = []
    }
  }))
  return rows
}

interface FaLibraryValue {
  data: FaDataApi
  /** 第一次取到以前是 null；以后重取时旧数据先留着。 */
  rows: FaLibraryRows | null
  error: string | null
  /** 正在重取。第一次取的时候也是 true。 */
  loading: boolean
  reload: () => void
  /** 写入成功以后，用接口返回的那一行替换或插入。 */
  apply: <K extends FaResourceName>(resource: K, row: FaRow<K>) => void
  /** 删除成功以后把它拿掉。 */
  drop: (resource: FaResourceName, id: string) => void
}

const FaLibraryContext = createContext<FaLibraryValue | null>(null)

const reloadListeners = new Set<() => void>()

/** 数据在别处变了（刚登记了一个项目、确认了一条待确认项）：让挂着的数据底座都重取一次。 */
export function notifyFaLibraryChanged(): void {
  for (const reload of reloadListeners) reload()
}

export function FaLibraryProvider({ data, children }: { data: FaDataApi; children: ReactNode }) {
  // 数据被锁住（没登录或换了账号）不取：接口会全拒绝，锁屏页也不要数据。
  const { ownership } = useFaOwnership()
  const locked = ownership !== null && !ownership.canUse
  const [version, setVersion] = useState(0)
  // 结果记着它是第几次取的。和当前的次数对不上，就是在取；出错时上一份数据先留着。
  const [result, setResult] = useState<{ version: number; rows: FaLibraryRows | null; error: string | null } | null>(null)

  useEffect(() => {
    if (locked) {
      setResult({ version, rows: null, error: null })
      return
    }
    let cancelled = false
    void loadLibrary(data).then(
      (loaded) => { if (!cancelled) setResult({ version, rows: loaded, error: null }) },
      (caught: unknown) => {
        if (!cancelled) setResult((current) => ({ version, rows: current?.rows ?? null, error: faErrorText(caught) }))
      },
    )
    return () => { cancelled = true }
  }, [data, version, locked])

  const rows = result?.rows ?? null
  const error = result?.error ?? null
  const loading = result?.version !== version
  const reload = useCallback(() => { setVersion((value) => value + 1) }, [])

  useEffect(() => {
    reloadListeners.add(reload)
    return () => { reloadListeners.delete(reload) }
  }, [reload])

  // 云端同步拉回了变更（fa:library-changed）：数据底座重取一遍。解锁时的快照
  // 可能取在整表拉取半路，只带回来一部分表；不重取屏幕就一直停在旧样子。
  useEffect(() => {
    const off = window.nxcore?.faSync?.onLibraryChanged?.(() => notifyFaLibraryChanged())
    return () => { off?.() }
  }, [])

  const apply = useCallback(<K extends FaResourceName>(resource: K, row: FaRow<K>) => {
    setResult((current) => {
      if (!current?.rows) return current
      const list = current.rows[resource] as FaRow<K>[]
      const index = list.findIndex((item) => item.id === row.id)
      const next = index >= 0 ? list.map((item) => (item.id === row.id ? row : item)) : [row, ...list]
      return { ...current, rows: { ...current.rows, [resource]: next } as FaLibraryRows }
    })
  }, [])

  const drop = useCallback((resource: FaResourceName, id: string) => {
    setResult((current) => {
      if (!current?.rows) return current
      const next = { ...current.rows, [resource]: (current.rows[resource] as FaRow<FaResourceName>[]).filter((item) => item.id !== id) } as FaLibraryRows
      return { ...current, rows: next }
    })
  }, [])

  const value = useMemo<FaLibraryValue>(
    () => ({ data, rows, error, loading, reload, apply, drop }),
    [apply, data, drop, error, loading, reload, rows],
  )
  return <FaLibraryContext.Provider value={value}>{children}</FaLibraryContext.Provider>
}

export function useFaLibrary(): FaLibraryValue {
  const value = useContext(FaLibraryContext)
  if (!value) throw new Error('useFaLibrary must be used inside FaLibraryProvider')
  return value
}

/** 选项表：一类一组，照登记的先后。 */
export type FaOptions = Record<string, string[]>

export function optionsOf(rows: FaLibraryRows | null): FaOptions {
  const out: FaOptions = {}
  for (const option of rows?.custom_options ?? []) {
    ;(out[option.category] ??= []).push(option.label)
  }
  return out
}

/** 线上库里“没填”的人记成一位字符 N：既不是编号，也不是名字。导入进来的项目里有不少负责人是这样。 */
export const BLANK_PERSON = 'N'

/** 这一项记的是不是一个人：空的、占位的 N 都不算。 */
export const isPerson = (id: string | null | undefined): id is string => Boolean(id) && id !== BLANK_PERSON

/**
 * 这个人是谁：名字还没填时，本地当前用户（同事表里排在最前的那一个）写“我”。
 * 界面上的同事称呼都从这一处取，免得各块写法不一样。
 *
 * 各张表里记的人是登录账号的编号（user_id），和同事表自己那一行的编号（id）不是一个。
 * 线上版选人的下拉存的就是登录账号的编号，导入进来的数据也都这样记，所以两种都认。
 * 对不上的编号不原样显示：是一串编号就写“未登记的同事”，不是编号（手写的名字）就照原样写。
 */
export function personName(
  rows: FaLibraryRows | null,
  id: string | null | undefined,
  t: (key: string) => string,
): string {
  if (!isPerson(id)) return ''
  // 排序让本地当前用户在最前，但离职的行也还在，第一行不一定是我。
  const first = rows?.profiles.find((row) => row.in_directory !== false)
  const profile = rows?.profiles.find((row) => row.id === id || row.user_id === id)
  if (!profile) return UUID.test(id) ? t('faWorkbench:prof.unknown') : id
  const name = profile.chinese_name || profile.english_name
  if (name) return name
  return profile === first ? t('faWorkbench:act.me') : profile.title || t('faWorkbench:prof.member')
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

/** 选人时存进表里的编号：登录账号的编号，和线上版一致。 */
export const personKey = (profile: FaProfile): string => profile.user_id || profile.id

/** 本机的当前用户（同事表里排在最前的那一个）存进表里用的编号。网关列出同事表时把本地当前用户排在最前，这里取第一行。 */
export const meKey = (rows: FaLibraryRows | null | undefined): string | null => {
  const me = rows?.profiles.find((profile) => profile.in_directory !== false) ?? rows?.profiles[0]
  return me ? personKey(me) : null
}

/** 本地当前用户是不是超级管理员：导过备份的库才是。网关在 actor 里说明，这里不看同事表的排序。超级管理员能删除投资机构和投资人。 */
export const faSuperAdmin = (rows: FaLibraryRows | null | undefined): boolean => rows?.actor?.[0]?.super_admin === true

/** 能不能删机构和投资人：导过备份的本地库，或连着云端团队的角色是管理员以上。 */
export const faCanDelete = (rows: FaLibraryRows | null | undefined): boolean => rows?.actor?.[0]?.can_delete === true

/** 工作项的名字：签约前三项在先，客户图的十六项在后。选项表里还没有时用一份兜底的，免得整块画不出来。 */
export const FALLBACK_WORK_ITEMS: readonly string[] = [
  '项目获取与登记', '初筛与创始人访谈', '评估与内部立项',
  '正式启动', '行业研究', '管理层访谈', 'BP和Teaser', '数据包', '财务模型', '投资人清单梳理', '路演培训',
  '投资人预沟通', '正式路演', 'TS', '三方尽调', 'SPA/SHA', '投资人打款', 'PR', '交割收款',
]
export const workItemsOf = (options: FaOptions): readonly string[] =>
  options.work_item && options.work_item.length >= 6 ? options.work_item : FALLBACK_WORK_ITEMS

/** 一次写入：带着忙碌和出错的状态。被网关拦下时，说明和出错的列都留着。 */
export interface FaWrite {
  busy: boolean
  error: FaDataError | null
  clear: () => void
  /** step 里做写入。任何一步被拦下就停下，错误留在 error 里；返回有没有做成。 */
  run: (step: (data: FaDataApi, rows: Pick<FaLibraryValue, 'apply' | 'drop'>) => Promise<void>) => Promise<boolean>
}

export function useFaWrite(): FaWrite {
  const { data, apply, drop } = useFaLibrary()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<FaDataError | null>(null)
  const run = useCallback(async (step: (client: FaDataApi, rows: Pick<FaLibraryValue, 'apply' | 'drop'>) => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await step(data, { apply, drop })
      return true
    } catch (caught) {
      setError(faDataErrorOf(caught) ?? { code: 'request_failed', message: faErrorText(caught), field: null })
      return false
    } finally {
      setBusy(false)
    }
  }, [apply, data, drop])
  const clear = useCallback(() => { setError(null) }, [])
  return useMemo(() => ({ busy, error, clear, run }), [busy, clear, error, run])
}
