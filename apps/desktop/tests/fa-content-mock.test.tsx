/**
 * 验证页的假数据接口和网关接口同形：按条件筛、改一行、删一行、登记新线索。
 * 这些是浏览器里看界面时依赖的行为，这里顺带守住。
 */
import { describe, expect, it } from 'vitest'
import type { FaDataApi } from '../src/shared/fa-data'
import { mockFaData } from '../src/renderer/src/mock-fa-data'

describe('验证页的假数据接口', () => {
  it('按条件筛选：一个项目的对接记录七家，按项目筛不是全部', async () => {
    const api: FaDataApi = mockFaData()
    const all = await api.list('deal_tracklog')
    const xingxi = await api.list('deal_tracklog', { deal_id: 'deal-xingxi' })
    expect(xingxi.items).toHaveLength(7)
    expect(all.items.length).toBeGreaterThan(xingxi.items.length)
    // 每种资源都在，块的各处都能取到数据
    const resources = ['deals', 'deal_progress', 'deal_call_reports', 'deal_closings', 'deal_todos', 'calendar_events',
      'deal_documents', 'watermark_logs', 'deal_roadshow_summaries', 'investment_firms', 'investor_contacts',
      'custom_options', 'track_categories', 'profiles', 'deal_state_changes', 'activity_log'] as const
    for (const resource of resources) {
      expect((await api.list(resource)).items.length, resource).toBeGreaterThan(0)
    }
  })

  it('改一行会留下，删一行就没了', async () => {
    const api: FaDataApi = mockFaData()
    const saved = await api.update('deal_tracklog', 'track-deal-xingxi-firm-lanfeng', { follow_status: '已交割' })
    expect(saved.follow_status).toBe('已交割')
    expect((await api.get('deal_tracklog', 'track-deal-xingxi-firm-lanfeng')).follow_status).toBe('已交割')
    await api.remove('deal_tracklog', 'track-deal-xingxi-firm-lanfeng')
    await expect(api.get('deal_tracklog', 'track-deal-xingxi-firm-lanfeng')).rejects.toThrow('record_not_found')
  })

  it('登记新线索：补一行项目，同一个房间不重复建', async () => {
    const api: FaDataApi = mockFaData()
    await api.registerRoom({ id: 'room-new', title: '新项目' })
    await api.registerRoom({ id: 'room-new', title: '新项目' })
    const rows = (await api.list('deals', { room_id: 'room-new' })).items
    expect(rows).toHaveLength(1)
    expect(rows[0]!.status).toBe('Leads')
  })
})
