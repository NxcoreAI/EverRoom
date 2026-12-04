/**
 * 选人的下拉。现在记着的这个人不在名单里时也列出来，免得下拉框显示成空的，一看像没填。
 * 选到“—”不算选中一个人：能清空的地方（负责人、内部来源）由 onClear 处理，加人的地方什么都不做。
 */
import { useLocale } from '@/i18n/LocaleContext'
import type { FaLibraryRows } from './FaLibrary'
import { personKey, personName } from './FaLibrary'
import { FaSelect } from './atoms'

export function PeopleSelect({ rows, value, label, exclude, onPick, onClear }: {
  rows: FaLibraryRows | null
  value: string
  label: string
  exclude: readonly string[]
  onPick: (id: string) => void
  onClear?: () => void
}) {
  const { t } = useLocale()
  // 离职的人不进下拉框；已经选中的人靠上面那条“名单外的值”也留得住。
  const people = (rows?.profiles ?? []).filter((profile) => profile.in_directory !== false && !exclude.includes(personKey(profile)))
  const known = people.some((profile) => personKey(profile) === value)
  const values = ['', ...(value && !known ? [value] : []), ...people.map(personKey)]
  return (
    <FaSelect
      aria-label={label}
      value={value}
      onChange={(event) => {
        const id = event.currentTarget.value
        // 设成了名单里没有的值时，下拉框会回到“—”：当作没选
        if (!values.includes(id)) return
        if (id) onPick(id)
        else onClear?.()
      }}
    >
      <option value="">—</option>
      {value && !known ? <option value={value}>{personName(rows, value, t)}</option> : null}
      {people.map((profile) => <option key={profile.id} value={personKey(profile)}>{personName(rows, personKey(profile), t)}</option>)}
    </FaSelect>
  )
}