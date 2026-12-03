/**
 * 内容区顶上的「返回」：一级页（首页、项目页）在被二级页压上来以后才出现，点了回到打开首页那一摞以前的地方。
 * 文案写来处：那一页的名字、项目名，或者应用的别的页。
 */
import { ArrowLeft } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { faReturnLabel, useFaReturn, useFaReturnAction } from './generalState'
import { useFaWorkbench } from '../../FaWorkbenchContext'

export function FaReturnLink() {
  const { t } = useLocale()
  const back = useFaReturn()
  const { run } = useFaReturnAction()
  const { goBack } = useFaWorkbench()
  if (!back) return null
  const label = faReturnLabel(back, t) ?? t('faWorkbench:obj.back')
  return (
    <div className="fa-return-row">
      <button
        type="button"
        className="fa-return-link"
        aria-label={label}
        onClick={() => { if (back.kind === 'page') run(); else goBack() }}
      >
        <ArrowLeft size={15} strokeWidth={1.9} aria-hidden="true" />
        {label}
      </button>
    </div>
  )
}