/**
 * 一个项目在内容区里用到的全部数据：项目那一行、工作项、对接记录、待办、状态变更、立项评估。
 * 从全量数据里筛，不另存。
 */
import type {
  FaCalendarEvent,
  FaDealCallReport,
  FaDealClosing,
  FaDealDocument,
  FaDealProgress,
  FaDealRoadshowSummary,
  FaDealStateChange,
  FaDealTodo,
  FaDealTracklog,
  FaWatermarkLog,
} from '../../../../shared/fa-data'
import type { FaLibraryRows } from './FaLibrary'

export interface FaProjectBundleRows {
  progress: FaDealProgress[]
  tracklog: FaDealTracklog[]
  todos: FaDealTodo[]
  changes: FaDealStateChange[]
  report: FaDealCallReport | null
  closings: FaDealClosing[]
  documents: FaDealDocument[]
  watermarkLogs: FaWatermarkLog[]
  roadshows: FaDealRoadshowSummary[]
  events: FaCalendarEvent[]
}

export function bundleOf(rows: FaLibraryRows, dealId: string): FaProjectBundleRows {
  return {
    progress: rows.deal_progress.filter((row) => row.deal_id === dealId),
    tracklog: rows.deal_tracklog.filter((row) => row.deal_id === dealId),
    todos: rows.deal_todos.filter((row) => row.deal_id === dealId),
    changes: rows.deal_state_changes.filter((row) => row.deal_id === dealId),
    report: rows.deal_call_reports.find((row) => row.deal_id === dealId) ?? null,
    closings: rows.deal_closings.filter((row) => row.deal_id === dealId),
    documents: rows.deal_documents.filter((row) => row.deal_id === dealId),
    watermarkLogs: rows.watermark_logs,
    roadshows: rows.deal_roadshow_summaries.filter((row) => row.deal_id === dealId),
    events: rows.calendar_events.filter((row) => row.deal_id === dealId),
  }
}
