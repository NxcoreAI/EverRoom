/**
 * 机构页顶上的“返回”：从总助手的某一页点进来时才有，点了回到走以前看的那一页。
 * 从名单点进来的没有这一行。从项目页点进别的机构时也不会带着旧的来处：机构页一挂上来就把来处取走了。
 */
import { useEffect, useState } from 'react'
import { ChevronUp } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { useFaWorkbench } from '../../FaWorkbenchContext'
import { FA_GENERAL_TABS, clearFaGeneralBack, returnToFaGeneralTab, takeFaGeneralBack } from './generalState'

export function FaInstitutionBack({ roomId }: { roomId: string }) {
  const { t } = useLocale()
  const { openGeneral } = useFaWorkbench()
  const [tab] = useState(() => takeFaGeneralBack(roomId))
  useEffect(() => { if (tab) clearFaGeneralBack() }, [tab])
  const label = FA_GENERAL_TABS.find((option) => option.id === tab)?.label
  if (!tab || !label) return null
  return (
    <div className="fa-g-back">
      <button type="button" className="fa-cx-link fa-g-back-link" onClick={() => { returnToFaGeneralTab(tab); openGeneral() }}>
        <ChevronUp size={15} strokeWidth={1.8} aria-hidden="true" />
        {t(label)}
      </button>
    </div>
  )
}
