/**
 * 搜索里的联系方式：搜得到，不显示。
 * 投资人身上先填上电话、微信、邮箱，再用它们去搜：人那条要出来，下一行（摘要）不能带出号码。
 * 搜机构名时，人那一行照常写机构（这是强字段命中，照常显示下一行）。
 */
import { describe, expect, it } from 'vitest'
import type { FaInboxItemView } from '../src/shared/fa-workbench'
import type { FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { optionsOf } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { listProjects } from '../src/renderer/src/fa-workbench/content/FaProjectList'
import { translate, type Translate } from '../src/renderer/src/i18n/LocaleContext'
import { at, mockFaData } from '../src/renderer/src/mock-fa-data'
import '../src/renderer/src/components/search/search-i18n'
import { buildFaSearchIndex } from '../src/renderer/src/fa-workbench/search/index'
import { searchDocs, termsOf } from '../src/renderer/src/fa-workbench/search/match'

const RESOURCES = [
  'deals', 'deal_progress', 'deal_tracklog', 'deal_call_reports', 'deal_closings', 'deal_todos', 'calendar_events',
  'deal_documents', 'watermark_logs', 'deal_roadshow_summaries', 'investment_firms', 'investor_contacts', 'investment_events',
  'investment_event_rounds', 'custom_options', 'track_categories', 'profiles', 'deal_state_changes', 'activity_log',
] as const

const t: Translate = (message, values) => translate('zh-CN', message, values)
const NOW = new Date(at(0, 8)).getTime()

async function loadRows(): Promise<FaLibraryRows> {
  const api = mockFaData()
  const entries = await Promise.all(RESOURCES.map(async (resource) => [resource, (await api.list(resource)).items] as const))
  const rows = Object.fromEntries(entries) as FaLibraryRows
  // 王珉填上联系方式（验证页的假数据里是空的）。
  rows.investor_contacts = rows.investor_contacts.map((row) => (row.id === 'contacts-wang'
    ? { ...row, phone: '13800001111', wechat: 'wangmin_vc', email: 'wangmin@lanfeng.example' }
    : row))
  return rows
}

function build(rows: FaLibraryRows) {
  const inbox: FaInboxItemView[] = []
  return buildFaSearchIndex({ rows, projects: listProjects(rows, optionsOf(rows), new Map(), t), inbox, t, locale: 'zh-CN', now: NOW })
}

describe('搜索里的联系方式', () => {
  it('按电话、微信、邮箱都搜得到这个人，下一行不出现号码', async () => {
    const index = build(await loadRows())
    for (const term of ['13800001111', 'wangmin_vc', 'wangmin@lanfeng.example']) {
      const found = searchDocs(index.docs.investor, termsOf(term), 10, term)
      expect(found.hits.map((hit) => hit.doc.key)).toEqual(['person:contacts-wang'])
      // 只在隐藏字段里命中：摘要不取这一段
      expect(found.hits[0]!.snippet).toBeNull()
      // 下一行是机构、职级，不带联系方式
      expect(found.hits[0]!.doc.sub).not.toContain('13800001111')
      expect(found.hits[0]!.doc.sub).not.toContain('wangmin_vc')
    }
  })

  it('搜机构名时，人那一行照常写机构', async () => {
    const index = build(await loadRows())
    const found = searchDocs(index.docs.investor, termsOf('澜峰资本'), 10, '澜峰资本')
    const person = found.hits.find((hit) => hit.doc.key === 'person:contacts-wang')
    expect(person?.doc.sub).toContain('澜峰资本')
    expect(person?.snippet).toBeNull()
  })
})