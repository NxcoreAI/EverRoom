import { afterEach, describe, expect, it } from 'vitest'

import { faExtDealSummaries } from '../src/infrastructure/database/schema.js'
import { createFaDataDb, createProject, FA_DATA_NOW, type FaDataDb } from './fa-data-testkit.js'
import { actorOf } from '../src/modules/fa-data/actor.js'
import { FaSummaryScheduler, FaSummaryService, FaSummarySourcesReader, isAutoTodo, parseFaSummary, FA_SUMMARY_NOTE } from '../src/modules/fa-summary/service.js'
import type { AgentResolver } from '../src/modules/agent/resolver.js'
import type { AgentRuntime } from '@nxcore/agent-runtime'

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

/** 写总结用的假模型：每次都给同一段 JSON，下一步按调用方给；prompt 记下来给用例看提示词。 */
function resolverOf(nextSteps: string[], seen?: string[]): AgentResolver {
  const content = JSON.stringify({ overview: '做工业视觉检测。', status: '在跟澜峰资本。', nextSteps })
  const runtime = {
    id: 'fake-test',
    getCapabilities: async () => ({ streaming: true, reasoning: false, tools: false, steering: false, resume: false }),
    start: async (input: { runId: string; prompt?: string; messages?: Array<{ content: unknown }> }) => {
      seen?.push(JSON.stringify(input))
      const events = (async function* () {
        yield { type: 'message.completed', payload: { content } }
      })()
      return { runId: input.runId, runtimeSessionRef: null, events }
    },
    cancel: async () => undefined,
    deleteSession: async () => undefined,
    dispose: async () => undefined,
    resume: async () => { throw new Error('no') },
    sendInput: async () => { throw new Error('no') },
  } as unknown as AgentRuntime
  return { resolve: () => runtime } as unknown as AgentResolver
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

describe('概览的下一步自动建成待办', () => {
  const hostTimezone = 'Asia/Shanghai'

  it('写完总结就把每条下一步建成待办：负责人是当前用户，三天后下午两点到期，读到的那一份能对上', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单，发给澜峰资本', '要约一次管理层访谈']))
    const todos = test.service.list('deal_todos', { deal_id: dealId }).items
    expect(todos.map((row) => row.title)).toEqual(['补齐数据室清单，发给澜峰资本', '要约一次管理层访谈'])
    expect(todos[0]!.assignees).toEqual([actorOf(test.db).personId])
    // 2026-11-27 11:00 的三天后：11-30 14:00（东八区）。
    expect(new Date(String(todos[0]!.deadline)).toISOString()).toBe('2026-11-30T06:00:00.000Z')
    const view = summary.get('room-x').summary!
    expect(view.stepTodos.map((todo) => todo?.title)).toEqual(['补齐数据室清单，发给澜峰资本', '要约一次管理层访谈'])
    expect(view.todoMissing).toBe(false)
  })

  it('模型说同一句话已经有一条没勾掉的待办：记上它，不再多建', async () => {
    const { test, dealId } = setup()
    const existing = test.service.create('deal_todos', { deal_id: dealId, title: '补齐数据室清单，发给澜峰资本', deadline: new Date().toISOString() })
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单，发给澜峰资本']))
    expect(test.service.list('deal_todos', { deal_id: dealId }).items).toHaveLength(1)
    expect(summary.get('room-x').summary?.stepTodos[0]?.id).toBe(String(existing.id))
  })

  it('勾掉的待办算这一条做完了：重写总结不又建一条', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单，发给澜峰资本']))
    const first = summary.get('room-x').summary!.stepTodos[0]!
    test.service.update('deal_todos', first.id, { completed: true })
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单，发给澜峰资本']))
    const all = test.service.list('deal_todos', { deal_id: dealId }).items.filter((row) => row.title === '补齐数据室清单，发给澜峰资本')
    expect(all).toHaveLength(1)
  })

  it('删掉的待办不自动建回来；同一句话的待办后来又有了，认它，不建重', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单，发给澜峰资本']))
    const all = test.service.list('deal_todos', { deal_id: dealId }).items
    const first = all[0]!
    test.service.remove('deal_todos', String(first.id))
    // 删掉的记住原话：不当作缺待办，不补建。
    expect(summary.get('room-x').summary).toMatchObject({ todoMissing: false })
    // 重写总结：这一句话还记着，不建。
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单，发给澜峰资本']))
    expect(test.service.list('deal_todos', { deal_id: dealId }).items).toHaveLength(0)
    // 用户自己在别处建了同一句话：下次核对认它，不再记成删过的那一条。
    const manual = test.service.create('deal_todos', { deal_id: dealId, title: '补齐数据室清单，发给澜峰资本', deadline: new Date().toISOString() })
    summary.repairStepTodos('room-x')
    expect(summary.get('room-x').summary?.stepTodos[0]?.id).toBe(String(manual.id))
    expect(test.service.list('deal_todos', { deal_id: dealId }).items).toHaveLength(1)
  })

  it('老总结（这一步还没建过）读到时有提示，补建叫一次就回来；再叫不建重', async () => {
    const { test, dealId } = setup()
    test.service.create('deal_todos', { deal_id: dealId, title: '资料先给一条', deadline: new Date().toISOString() })
    // 这一步上线前写下的总结：没有记录。
    test.db.insert(faExtDealSummaries).values({
      dealId, overview: '做工业视觉检测。', status: '在跟澜峰资本。', nextSteps: ['补齐数据室清单，发给澜峰资本'],
      note: '', sourceFingerprint: 'old', generatedAt: new Date(),
    }).run()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    expect(summary.get('room-x').summary?.todoMissing).toBe(true)
    summary.repairStepTodos('room-x')
    const view = summary.get('room-x').summary!
    expect(view.stepTodos[0]?.title).toBe('补齐数据室清单，发给澜峰资本')
    expect(view.todoMissing).toBe(false)
    summary.repairStepTodos('room-x')
    expect(test.service.list('deal_todos', { deal_id: dealId }).items.filter((row) => row.title === '补齐数据室清单，发给澜峰资本')).toHaveLength(1)
  })

  it('下一步换了说法：原来的自动待办跟着换标题，不另建一条', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单']))
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单和数据包，发给澜峰资本']))
    const all = test.service.list('deal_todos', { deal_id: dealId }).items
    expect(all).toHaveLength(1)
    expect(all[0]!.title).toBe('补齐数据室清单和数据包，发给澜峰资本')
    expect(summary.get('room-x').summary?.stepTodos[0]?.id).toBe(String(all[0]!.id))
  })

  it('建完待办以后指纹换成新的资料：刚写完的总结不立刻算过时', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单，发给澜峰资本']))
    expect(summary.get('room-x').summary?.stale).toBe(false)
    expect(summary.pendingDeals()).toEqual([])
  })

  it('去掉了待办以后，读接口按下一步的原话认出它；不能再建一条', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单，发给澜峰资本']))
    const first = summary.get('room-x').summary!.stepTodos[0]!
    // 删一条待办（以前同步跳过时也会这样）：记着的编号没了，但记录还在。
    test.db.update(faExtDealSummaries)
      .set({ stepTodos: [null], stepTodoSteps: [first.title] })
      .run()
    const view = summary.get('room-x').summary!
    expect(view.stepTodos[0]?.id).toBe(String(first.id))
    expect(view.todoMissing).toBe(true)
    // 补建先认同一句话的那一条，不另建。
    summary.repairStepTodos('room-x')
    expect(test.service.list('deal_todos', { deal_id: dealId }).items.filter((row) => row.title === first.title)).toHaveLength(1)
  })

  it('重写时提示词带着上一轮建的待办和它们的去向（未完成、已完成、已删掉）', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    await summary.regenerate(dealId, resolverOf([
      '补齐数据室清单，发给澜峰资本',
      '要约一次管理层访谈',
      '发一份进程表',
    ]))
    const all = test.service.list('deal_todos', { deal_id: dealId }).items
    test.service.update('deal_todos', String(all.find((row) => row.title === '要约一次管理层访谈')!.id), { completed: true })
    test.service.remove('deal_todos', String(all.find((row) => row.title === '发一份进程表')!.id))
    const seen: string[] = []
    // 助手这次还写了做完、删掉的那两句：同一句话已经算处理过，不再建。
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单，发给澜峰资本', '要约一次管理层访谈', '发一份进程表'], seen))
    const prompt = seen[0] ?? ''
    expect(prompt).toContain('【助手按上一轮的下一步建好的待办】')
    expect(prompt).toContain('补齐数据室清单，发给澜峰资本 —— 未完成')
    expect(prompt).toContain('要约一次管理层访谈 —— 已完成')
    expect(prompt).toContain('发一份进程表 —— 已删掉')
    // 之前建过的三条一条不多建：还在的、勾掉的、删掉的都不再建。
    expect(test.service.list('deal_todos', { deal_id: dealId }).items).toHaveLength(2)
    expect(summary.get('room-x').summary?.stepTodos.filter(Boolean)).toHaveLength(1)
  })

  it('第一轮没有历史：提示词里不留一段空话', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    const seen: string[] = []
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单'], seen))
    expect(seen[0] ?? '').not.toContain('【助手按上一轮的下一步建好的待办】')
  })

  it('建过的待办被删掉、勾掉了：读接口把概览标成过时并排重写，下一轮提示词能看到去向', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单，发给澜峰资本']))
    expect(summary.get('room-x').summary?.stale).toBe(false)
    const first = summary.get('room-x').summary!.stepTodos[0]!
    test.service.update('deal_todos', first.id, { completed: true })
    const kicked: string[] = []
    // 读的人先看到一句说明（卡上不再画下一步）；排重写是另一条路。
    test.db.update(faExtDealSummaries).set({ sourceFingerprint: 'old' }).run()
    summary.advanceStepTodos('room-x', (id) => { kicked.push(id) })
    expect(kicked).toEqual([dealId])
  })

  it('自动待办的说明写着“按项目概览的下一步自动建成”；别处的待办不算', () => {
    const { test, dealId } = setup()
    const auto = test.service.create('deal_todos', { deal_id: dealId, title: '自动的', description: '按项目概览的下一步自动建成：自动的', deadline: new Date().toISOString() })
    const manual = test.service.create('deal_todos', { deal_id: dealId, title: '手动建的', deadline: new Date().toISOString() })
    expect(isAutoTodo(test.service.get('deal_todos', String(auto.id)))).toBe(true)
    expect(isAutoTodo(test.service.get('deal_todos', String(manual.id)))).toBe(false)
  })

  it('两条下一步说了同一句：只建一条，两条的记录指向同一条待办', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    const step = '补齐数据室清单，发给澜峰资本'
    await summary.regenerate(dealId, resolverOf([step, step]))
    expect(test.service.list('deal_todos', { deal_id: dealId }).items).toHaveLength(1)
    const view = summary.get('room-x').summary!
    expect(view.stepTodos[0]?.id).toBe(view.stepTodos[1]?.id)
    // 重写一遍也不多建。
    await summary.regenerate(dealId, resolverOf([step, step]))
    expect(test.service.list('deal_todos', { deal_id: dealId }).items).toHaveLength(1)
  })

  it('自动待办标题换过、下一步又回到原话：认回原来那一条，不另建，标题跟着回到原话', async () => {
    const { test, dealId } = setup()
    const summary = new FaSummaryService(test.db, test.service, () => FA_DATA_NOW, hostTimezone)
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单']))
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单和数据包']))
    await summary.regenerate(dealId, resolverOf(['补齐数据室清单']))
    const all = test.service.list('deal_todos', { deal_id: dealId }).items
    expect(all).toHaveLength(1)
    expect(String(all[0]!.title)).toBe('补齐数据室清单')
    expect(summary.get('room-x').summary?.stepTodos[0]?.id).toBe(String(all[0]!.id))
  })
})
