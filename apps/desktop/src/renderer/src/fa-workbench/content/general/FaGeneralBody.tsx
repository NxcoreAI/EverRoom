/**
 * 首页标签页共用的两样：数据没到、读取出错时怎么画；页面的外壳（会滚动的那一层）。
 * 摆法照项目内容区的 FaContentArea：数据底座挂在工作台的最外层，这里只读，不再包一层。
 *
 * 外壳上记着这一页的滚动位置：点进档案页再退回来时，这一栏整个卸载又挂上，滚动位置要接上。
 * 状态放在模块里，和标签页选的是哪一页一样，切走再切回还在。
 * 每一页都记：项目看板横向滚的也是它。
 */
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { useFaLibrary, type FaLibraryRows } from '../FaLibrary'
import { FaContentSkeleton, FaCxError } from '../atoms'
import type { FaGeneralTab } from './generalState'

const scrollTop = new Map<string, number>()
const scrollLeft = new Map<string, number>()

/** children 拿到全量的数据，画这一页。 */
export function FaGeneralBody({ children, tab }: { children: (rows: FaLibraryRows) => ReactNode; tab?: FaGeneralTab }) {
  const { t } = useLocale()
  const { rows, error } = useFaLibrary()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (tab === undefined || !ref.current) return
    ref.current.scrollTop = scrollTop.get(tab) ?? 0
    // 看板横向滚的是这一栏自己（overflow-y 收起来，左右滚）。
    ref.current.scrollLeft = scrollLeft.get(tab) ?? 0
  }, [tab])
  return (
    <div
      ref={ref}
      className="fa-cx fa-cx-cbody fa-g-body"
      onScroll={tab === undefined ? undefined : (event) => {
        scrollTop.set(tab, event.currentTarget.scrollTop)
        scrollLeft.set(tab, event.currentTarget.scrollLeft)
      }}
    >
      {error
        ? <FaCxError>{t('faWorkbench:content.loadFailed', { message: error })}</FaCxError>
        : rows ? children(rows) : <FaContentSkeleton sections={3} />}
    </div>
  )
}