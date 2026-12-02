import { afterEach, describe, expect, it } from 'vitest'

import { faExtDealSummaries } from '../src/infrastructure/database/schema.js'
import { createFaDataDb, createProject, type FaDataDb } from './fa-data-testkit.js'
import { FaSummaryScheduler, FaSummaryService, FaSummarySourcesReader, parseFaSummary, FA_SUMMARY_NOTE } from '../src/modules/fa-summary/service.js'

const databases: FaDataDb[] = []
afterEach(() => {
  databases.splice(0).forEach((test) => { test.cleanup() })
})

function setup(): { test: FaDataDb; summary: FaSummaryService; dealId: string } {
  const test = createFaDataDb()
  databases.push(test)
  const deal = createProject(test, 'room-x', '星析科技')
  return { test, summary: new FaSummaryService(test.db, test.service, () => new Date()), dealId: String(deal.id) }
}

describe('项目概览的自动总结', () => {
  it('解析模型的输出：只要一个 JSON 对象，外面有代码围栏也行', () => {
    expect(parseFaSummary('```json\n{"overview":"A","status":"B","nextSteps":["C",""]}\n```')).toEqual({ overview: 'A', status: 'B', nextSteps: ['C'] })
    expect(() => parseFaSummary('这不是 JSON')).toThrow()
  })

  it('没有资料的项目不排总结；有资料、没写过时排上', () => {
    const { test, summary, dealId } = setup()
    expect(summary.pendingDeals()).toEqual([])
    test.service.create('deal_todos', { deal_id: dealId, title: '补数据室清单', deadline: new Date().toISOString() })
    expect(summary.pendingDeals()).toEqual([dealId])
  })

  it('没写过时给一句说明；项目有成果以后说明不再写', () => {
    const { test, summary, dealId } = setup()
    expect(summary.get('room-x').summary).toMatchObject({ note: FA_SUMMARY_NOTE, generatedAt: null, stale: true })
    test.service.create('deal_insights', { deal_id: dealId, kind: 'task', title: '做了一件事' })
    expect(summary.get('room-x').summary?.note).toBe('')
  })

  it('写过以后读到写的那一份；资料变了标成过时', () => {
    const { test, summary, dealId } = setup()
    test.service.create('deal_todos', { deal_id: dealId, title: '补数据室清单', deadline: new Date().toISOString() })
    test.db.insert(faExtDealSummaries).values({
      dealId, overview: '做工业视觉检测。', status: '还没有拿到 TS。', nextSteps: ['补数据室清单'],
      note: FA_SUMMARY_NOTE, sourceFingerprint: 'old', generatedAt: new Date(),
    }).run()
    expect(summary.get('room-x').summary).toMatchObject({ overview: '做工业视觉检测。', stale: true })
    // 指纹换成的就是现在那一份的资料：不再排重写。
    const sources = new FaSummarySourcesReader(test.service).of(test.service.get('deals', dealId))
    test.db.update(faExtDealSummaries).set({ sourceFingerprint: sources.fingerprint }).run()
    expect(summary.pendingDeals()).toEqual([])
  })

  it('调度：同一项目两次成功之间隔冷却', async () => {
    const scheduler = new FaSummaryScheduler({ info: () => undefined, warn: () => undefined }, 60_000, 60_000, 5)
    const ran: string[] = []
    scheduler.attach(async (dealId) => { ran.push(dealId) })
    scheduler.kick('d1', 'test')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(ran).toEqual(['d1'])
    scheduler.kick('d1', 'test')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(ran).toEqual(['d1'])
    scheduler.dispose()
  })
})