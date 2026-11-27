/**
 * 总助手标签页共用的两样：数据没到、读取出错时怎么画；页面的外壳（会滚动的那一层）。
 * 摆法照项目内容区的 FaContentArea：数据底座挂在工作台的最外层，这里只读，不再包一层。
 */
import type { ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { useFaLibrary, type FaLibraryRows } from '../FaLibrary'
import { FaCxError } from '../atoms'

/** children 拿到全量的数据，画这一页。 */
export function FaGeneralBody({ children }: { children: (rows: FaLibraryRows) => ReactNode }) {
  const { t } = useLocale()
  const { rows, error } = useFaLibrary()
  return (
    <div className="fa-cx fa-cx-cbody fa-g-body">
      {error
        ? <FaCxError>{t('faWorkbench:content.loadFailed', { message: error })}</FaCxError>
        : rows ? children(rows) : <p className="fa-empty">{t('faWorkbench:content.loading')}</p>}
    </div>
  )
}
