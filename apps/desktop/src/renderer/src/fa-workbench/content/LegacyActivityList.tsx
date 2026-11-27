/**
 * 动态那一块的上半段：原来的时间线（环节、会议、待办、纪要、接触、记录），按今天、昨天、更早分组。
 * 数据还是旧的读接口给的，筛选的状态放在这里。
 */
import { useState } from 'react'
import type { FaProjectWorkbenchView, FaSidebarView, FaTimelineEntry } from '../../../../shared/fa-workbench'
import type { FaActivityFilter } from '../config'
import { FaActivityList } from '../rail/FaActivityList'

export function LegacyActivityList({
  view,
  timeline,
  steps,
}: {
  view: FaProjectWorkbenchView | null
  timeline: FaTimelineEntry[] | null
  steps: FaSidebarView['steps']
}) {
  const [filter, setFilter] = useState<FaActivityFilter>('all')
  return <FaActivityList view={view} timeline={timeline} steps={steps} filter={filter} onFilterChange={setFilter} />
}
