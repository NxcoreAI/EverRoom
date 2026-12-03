/**
 * “等你确认”里的会议条目：会后整理的草稿、对不上项目的录制、没有转写的录制。
 * 用的是 react-test-renderer（测试环境没有 DOM）。假数据是验证页那一套（mock-fa-meeting），都是虚构的。
 * 文字取自 faWorkbench.json（中文），所以断言里写的是中文。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FA_MEETING_CHANNEL_UNAVAILABLE, faMeetingFailureMessage } from '../src/shared/fa-meeting'
import type { FaInboxItemView, FaTodayView } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { InboxConfirmSection } from '../src/renderer/src/fa-workbench/content/ConfirmBlock'
import { inboxDetailOf, registerInboxDetail } from '../src/renderer/src/fa-workbench/content/inbox-details'
import { FaWorkbenchProvider, useFaInboxSettle, useFaToday } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import '../src/renderer/src/fa-workbench/meeting/register'
import { at, mockFaData } from '../src/renderer/src/mock-fa-data'
import { addMeetingsToCalendar, mockMeetings, type MockMeetingScenario, type MockMeetings } from '../src/renderer/src/mock-fa-meeting'

// 名单和新建项目要读房间状态：这里给一个最小的状态仓。
vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

const DRAFT = 'inbox-rec-1'
const LINK = 'inbox-rec-lost'
const EMPTY = 'inbox-rec-4'

const today = vi.fn(async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] } as FaTodayView))
const client: FaWorkbenchClient = {
  sidebar: async () => ({ pendingCount: 0, steps: [], projects: [], institutions: [] }) as never,
  today,
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
}

/* ── 工具 ── */

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
type Node = TestRenderer.ReactTestInstance
const textOf = (node: Node): string => node.children.flatMap((child) => (typeof child === 'string' ? [child] : textOf(child as Node))).join('')
/** 只等微任务：假数据都是当场回话的，不用等定时器。 */
const flush = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await act(async () => { await Promise.resolve() })
}
const byClass = (node: Node, name: string): Node[] => node.findAll((child) => typeof child.props?.className === 'string' && child.props.className.split(' ').includes(name))
const buttonOf = (node: Node, label: string): Node | undefined => node.findAll((child) => child.type === 'button').find((child) => textOf(child) === label)
const buttonsOf = (node: Node): string[] => node.findAll((child) => child.type === 'button').map((child) => textOf(child))
async function click(node: Node | undefined, what = '这个元素'): Promise<void> {
  expect(node, `找不到${what}`).toBeDefined()
  await act(async () => { node!.props.onClick() })
  await flush()
}
const itemOf = (renderer: TestRenderer, id: string): Node => renderer.root.find((node) => node.props?.id === `fa-inbox-item-${id}`)
const isOpen = (renderer: TestRenderer, id: string): boolean => itemOf(renderer, id).findByProps({ className: 'fa-cx-item-toggle' }).props['aria-expanded'] === true
async function expand(renderer: TestRenderer, id: string): Promise<void> {
  await click(itemOf(renderer, id).findByProps({ className: 'fa-cx-item-toggle' }), `${id} 的标题`)
}
const sectionLabels = (renderer: TestRenderer, id: string): string[] => byClass(itemOf(renderer, id), 'fa-mt-hrow').map((row) => textOf(row.findByType('h4')))
const selectedOption = (select: Node): string => textOf(select.findAllByType('option').find((option) => option.props.value === select.props.value)!)
const change = async (node: Node, value: string): Promise<void> => {
  await act(async () => { node.props.onChange({ currentTarget: { value } }) })
  await flush()
}
const toggle = async (node: Node, checked: boolean): Promise<void> => {
  await act(async () => { node.props.onChange({ currentTarget: { checked } }) })
  await flush()
}

interface Mounted {
  renderer: TestRenderer
  meetings: MockMeetings
  onOpenDocument: ReturnType<typeof vi.fn>
  /** 照“今天”重取以后的样子重画一遍。 */
  refresh: () => Promise<void>
}

/** 画一块“等你确认”，里面是这一档的会议条目。 */
async function mount(scenario: MockMeetingScenario = 'many', options: { meeting?: boolean; truncated?: boolean; items?: FaInboxItemView[] } = {}): Promise<Mounted> {
  vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })
  const meetings = mockMeetings(scenario, at, { truncated: options.truncated })
  const data = mockFaData()
  if (scenario !== 'none') addMeetingsToCalendar(data, meetings)
  const onOpenDocument = vi.fn()
  const settle = vi.fn(async (_item: FaInboxItemView, work: () => Promise<unknown>) => {
    try {
      await work()
      return true
    } catch {
      return false
    }
  })
  const tree = (items: FaInboxItemView[]) => (
    <FaWorkbenchProvider client={client} data={data} {...(options.meeting === false ? {} : { meeting: meetings.api })}>
      <InboxConfirmSection
        items={items}
        state={{ busy: null, error: null, onConfirm: async () => true, onReject: async () => true, settle }}
        onOpenDocument={onOpenDocument}
      />
    </FaWorkbenchProvider>
  )
  let renderer!: TestRenderer
  await act(async () => { renderer = TestRenderer.create(tree(options.items ?? meetings.inboxItems())) })
  await flush()
  renderers.push(renderer)
  return {
    renderer,
    meetings,
    onOpenDocument,
    refresh: async () => {
      await act(async () => { renderer.update(tree(options.items ?? meetings.inboxItems())) })
      await flush()
    },
  }
}

describe('会议的三种条目', () => {
  it('多场会那一档有三条：标题各说各的，小字是项目和机构（对不上的写平台）；默认展开第一条', async () => {
    const { renderer } = await mount()
    expect(byClass(renderer.root, 'fa-cx-item-title').map(textOf)).toEqual(['会后整理 · 澜峰资本 · 二次会议', '录制没有转写 · 启林创投 · 电话沟通', '对不上项目的录制 · 周叙的快速会议'])
    expect(byClass(renderer.root, 'fa-cx-item-meta').map(textOf)).toEqual(['星析科技 · 澜峰资本', '启林创投', '飞书会议'])
    expect([DRAFT, LINK, EMPTY].map((id) => isOpen(renderer, id))).toEqual([true, false, false])
    // 标题行右边没有默认的那组确认和驳回：按钮都在展开的内容里，最右边是原文、确认、驳回。
    expect(buttonsOf(byClass(itemOf(renderer, DRAFT), 'fa-cx-acts')[0]!)).toEqual(['看原文', '确认', '驳回'])
    expect(sectionLabels(renderer, DRAFT)).toEqual(['纪要', '态度', '下一步', '待交付事项', '待办建议', '新日程', '对接记录', '拿不准的'])
    // 每一条后面有来源标记，写的是第一句原话在转写的第几秒。
    expect(byClass(itemOf(renderer, DRAFT), 'fa-mt-cite').map(textOf)).toEqual([
      '01:05', '02:10', '01:05 等 2 处', '03:20 等 2 处', '04:20', '05:20', '03:20', '02:10 等 2 处', '04:20', '03:20', '05:20', '05:20',
    ])
    // 没有转写太长的那一句。
    expect(textOf(renderer.root)).not.toContain('转写太长')
  })

  it('转写太长时先说一声', async () => {
    const { renderer } = await mount('one', { truncated: true })
    expect(byClass(renderer.root, 'fa-mt-note').map(textOf)).toEqual(['转写太长，只整理了前一部分。'])
  })

  it('一场会那一档只有一条', async () => {
    const { renderer } = await mount('one')
    expect(byClass(renderer.root, 'fa-cx-item-title').map(textOf)).toEqual(['会后整理 · 澜峰资本 · 二次会议'])
  })
})

describe('会后整理的草稿', () => {
  it('来源标记：点开看那几句原话，再点收起；引了好几处的几段都列出来', async () => {
    const { renderer } = await mount('one')
    const cite = (index: number): Node => byClass(renderer.root, 'fa-mt-cite')[index]!
    expect(byClass(renderer.root, 'fa-mt-quote')).toHaveLength(0)
    expect(cite(0).props.title).toBe('看原话')
    await click(cite(0), '第一个来源标记')
    expect(byClass(renderer.root, 'fa-mt-quote').map(textOf)).toEqual(['01:05王珉我们对企业服务这个方向一直有兴趣，星析的续约率在同类里是靠前的。'])
    expect(cite(0).props['aria-expanded']).toBe(true)
    // 换一条点：原来那条收起。
    await click(cite(2), '引了两处的来源标记')
    expect(byClass(renderer.root, 'fa-mt-quote').map(textOf)).toEqual(['01:05王珉我们对企业服务这个方向一直有兴趣，星析的续约率在同类里是靠前的。02:10王珉毛利率的口径想再确认一下，去年年报里的数和 BP 里的差了三个点。'])
    expect(cite(0).props['aria-expanded']).toBe(false)
    await click(cite(2), '引了两处的来源标记')
    expect(byClass(renderer.root, 'fa-mt-quote')).toHaveLength(0)
  })

  it('全都要时确认：会议的接口收到的是这一条，取舍里什么都不带', async () => {
    const { renderer, meetings } = await mount('one')
    const confirm = vi.spyOn(meetings.api, 'confirmInbox')
    await click(buttonOf(itemOf(renderer, DRAFT), '确认'), '确认')
    expect(confirm).toHaveBeenCalledWith(DRAFT, { selection: {} })
    expect(meetings.calls).toEqual([`confirm:${DRAFT}`])
  })

  it('去掉一条待办、新日程、跟进状态，态度改成观察：取舍交给会议的接口；对接记录那一栏跟着改', async () => {
    const { renderer, meetings } = await mount('one')
    const confirm = vi.spyOn(meetings.api, 'confirmInbox')
    const item = () => itemOf(renderer, DRAFT)
    // 对接记录列了五项，态度那一项改以后是“有兴趣”。
    expect(byClass(item(), 'fa-mt-krow').map((row) => textOf(row.findByType('dt')))).toEqual(['跟进状态', '态度', '下一步', '待交付事项', '发过的材料'])
    expect(textOf(byClass(item(), 'fa-mt-krow')[1]!)).toBe('态度—→有兴趣')

    await toggle(item().findByProps({ 'aria-label': '保留待办：发数据包给澜峰资本' }), false)
    await toggle(item().findByProps({ 'aria-label': '保留这场新日程' }), false)
    await change(item().findByProps({ className: 'fa-cx-inp fa-mt-select' }), 'watch')
    expect(textOf(byClass(item(), 'fa-mt-krow')[1]!)).toBe('态度—→观察')
    // 去掉新日程以后那一段还在，勾是空的：看得到自己去掉了什么。
    expect(item().findByProps({ 'aria-label': '保留这场新日程' }).props.checked).toBe(false)
    await toggle(byClass(item(), 'fa-mt-pick')[0]!.findByType('input'), false)

    await click(buttonOf(item(), '确认'), '确认')
    expect(confirm).toHaveBeenCalledWith(DRAFT, {
      selection: { skipTodos: [0], skipSchedule: true, skipFollowStatus: true, disposition: 'watch' },
    })
  })

  it('去掉一条待办再勾回来：取舍里不带它', async () => {
    const { renderer, meetings } = await mount('one')
    const confirm = vi.spyOn(meetings.api, 'confirmInbox')
    const box = () => itemOf(renderer, DRAFT).findByProps({ 'aria-label': '保留待办：补一份毛利率口径说明' })
    await toggle(box(), false)
    await toggle(box(), true)
    await click(buttonOf(itemOf(renderer, DRAFT), '确认'), '确认')
    expect(confirm).toHaveBeenCalledWith(DRAFT, { selection: {} })
  })

  it('确认以后：这一条从清单里拿掉，记录是已确认，接着展开下一条', async () => {
    const { renderer, meetings, refresh } = await mount('many')
    await click(buttonOf(itemOf(renderer, DRAFT), '确认'), '确认')
    await refresh()
    expect(renderer.root.findAll((node) => node.props?.id === `fa-inbox-item-${DRAFT}`)).toHaveLength(0)
    expect(meetings.todayMeetings().find((one) => one.id === 'meet-1')?.record?.state).toBe('confirmed')
    expect([LINK, EMPTY].map((id) => isOpen(renderer, id))).toEqual([false, true])
  })

  it('驳回草稿：走驳回接口，什么都不确认', async () => {
    const { renderer, meetings, refresh } = await mount('one')
    const confirm = vi.spyOn(meetings.api, 'confirmInbox')
    await click(buttonOf(itemOf(renderer, DRAFT), '驳回'), '驳回')
    expect(confirm).not.toHaveBeenCalled()
    expect(meetings.calls).toEqual([`reject:${DRAFT}`])
    await refresh()
    expect(byClass(renderer.root, 'fa-cx-item')).toHaveLength(0)
    expect(meetings.todayMeetings().find((one) => one.id === 'meet-1')?.record?.state).toBe('rejected')
  })

  it('看原文：打开项目里的那份文档', async () => {
    const { renderer, onOpenDocument } = await mount('one')
    await click(buttonOf(itemOf(renderer, DRAFT), '看原文'), '看原文')
    expect(onOpenDocument).toHaveBeenCalledTimes(1)
    expect(onOpenDocument).toHaveBeenCalledWith({ roomId: 'proj-xingxi', documentId: 'doc-rec-1' })
  })

  it('原文还没写出来就没有“看原文”', async () => {
    const { renderer, onOpenDocument } = await mount()
    // 原文取到就写；对不上项目的录制还没取转写。
    await expand(renderer, LINK)
    expect(buttonsOf(byClass(itemOf(renderer, LINK), 'fa-cx-acts')[0]!)).toEqual(['归到这个项目', '忽略'])
    expect(onOpenDocument).not.toHaveBeenCalled()
  })
})

describe('对不上项目的录制', () => {
  it('先说时间、参会人、原因；只有一场时间对得上时，项目和那一场先替人选上', async () => {
    const { renderer } = await mount('many')
    await expand(renderer, LINK)
    const text = textOf(itemOf(renderer, LINK))
    expect(text).toContain('时间：')
    expect(text).toContain('08:55–09:25')
    expect(text).toContain('参会人：周叙')
    expect(text).toContain('原因：录制的时间和参会人对不上任何一场会')
    const selects = itemOf(renderer, LINK).findAllByType('select')
    // 挑了日历里的会，机构和投资人跟那一场走：只问项目和那一场。
    expect(selects).toHaveLength(2)
    expect(selects[0]!.props.value).toBe('deal-xingxi')
    expect(selectedOption(selects[0]!)).toBe('星析科技')
    expect(selects[1]!.props.value).toBe('meet-6')
    expect(selectedOption(selects[1]!)).toContain('09:00–09:30 · 屹峰投资 · 电话沟通 · 星析科技')
    expect(buttonOf(itemOf(renderer, LINK), '归到这个项目')?.props.disabled).toBe(false)
  })

  it('挑了日历里的会：机构和投资人不带，网关按那一场认', async () => {
    const { renderer, meetings } = await mount('many')
    const confirm = vi.spyOn(meetings.api, 'confirmInbox')
    await expand(renderer, LINK)
    await click(buttonOf(itemOf(renderer, LINK), '归到这个项目'), '归到这个项目')
    expect(confirm).toHaveBeenCalledWith(LINK, { link: { dealId: 'deal-xingxi', eventId: 'meet-6' } })
  })

  it('改成“不补日程”：机构和投资人可以选，也可以不选', async () => {
    const { renderer, meetings } = await mount('many')
    const confirm = vi.spyOn(meetings.api, 'confirmInbox')
    await expand(renderer, LINK)
    await change(itemOf(renderer, LINK).findAllByType('select')[1]!, '')
    // 顺序是项目、机构、投资人、日历里的会。
    const selects = itemOf(renderer, LINK).findAllByType('select')
    expect(selects).toHaveLength(4)
    expect(selectedOption(selects[1]!)).toBe('不选')
    expect(selects[1]!.findAllByType('option').map(textOf)).toContain('澜峰资本')
    // 没选机构时只列挂过对接记录的机构里的人。
    expect(selectedOption(selects[2]!)).toBe('不选')
    expect(selects[2]!.findAllByType('option').map(textOf)).toContain('王珉，合伙人')
    expect(selects[3]!.props.value).toBe('')
    await click(buttonOf(itemOf(renderer, LINK), '归到这个项目'), '归到这个项目')
    expect(confirm).toHaveBeenCalledWith(LINK, { link: { dealId: 'deal-xingxi' } })
  })

  it('选了机构再选这家的人；换一家机构，原来选的人清掉', async () => {
    const { renderer, meetings } = await mount('many')
    const confirm = vi.spyOn(meetings.api, 'confirmInbox')
    await expand(renderer, LINK)
    await change(itemOf(renderer, LINK).findAllByType('select')[1]!, '')
    const select = (index: number): Node => itemOf(renderer, LINK).findAllByType('select')[index]!
    await change(select(1), 'firm-lanfeng')
    await change(select(2), 'contacts-wang')
    expect(select(2).props.value).toBe('contacts-wang')
    await change(select(1), 'firm-hengyao')
    expect(select(2).props.value).toBe('')
    await click(buttonOf(itemOf(renderer, LINK), '归到这个项目'), '归到这个项目')
    expect(confirm).toHaveBeenCalledWith(LINK, { link: { dealId: 'deal-xingxi', firmId: 'firm-hengyao' } })
  })

  it('没选项目就不能归；项目换成别的，原来挑的那场会就不算了', async () => {
    const { renderer } = await mount('many')
    await expand(renderer, LINK)
    await change(itemOf(renderer, LINK).findAllByType('select')[0]!, '')
    expect(buttonOf(itemOf(renderer, LINK), '归到这个项目')?.props.disabled).toBe(true)
    // 挑的那场会不在“没选项目”里：回到“不补日程”，机构和投资人可以选了。
    expect(itemOf(renderer, LINK).findAllByType('select')).toHaveLength(4)
    await change(itemOf(renderer, LINK).findAllByType('select')[0]!, 'deal-xingxi')
    expect(buttonOf(itemOf(renderer, LINK), '归到这个项目')?.props.disabled).toBe(false)
    expect(itemOf(renderer, LINK).findAllByType('select')[3]!.props.value).toBe('')
  })

  it('忽略对不上的录制：什么都不建', async () => {
    const { renderer, meetings, refresh } = await mount('many')
    const confirm = vi.spyOn(meetings.api, 'confirmInbox')
    await expand(renderer, LINK)
    await click(buttonOf(itemOf(renderer, LINK), '忽略'), '忽略')
    expect(confirm).not.toHaveBeenCalled()
    expect(meetings.calls).toEqual([`reject:${LINK}`])
    await refresh()
    expect(renderer.root.findAll((node) => node.props?.id === `fa-inbox-item-${LINK}`)).toHaveLength(0)
  })
})

describe('没有转写的录制', () => {
  it('只说原因，能做的只有忽略', async () => {
    const { renderer, meetings, refresh } = await mount('many')
    const confirm = vi.spyOn(meetings.api, 'confirmInbox')
    expect(isOpen(renderer, EMPTY)).toBe(false)
    await expand(renderer, EMPTY)
    expect(textOf(itemOf(renderer, EMPTY))).toContain('原因：平台上读不到这场录制的转写')
    expect(buttonsOf(byClass(itemOf(renderer, EMPTY), 'fa-cx-acts')[0]!)).toEqual(['忽略'])
    await click(buttonOf(itemOf(renderer, EMPTY), '忽略'), '忽略')
    expect(confirm).not.toHaveBeenCalled()
    expect(meetings.calls).toEqual([`reject:${EMPTY}`])
    await refresh()
    expect(renderer.root.findAll((node) => node.props?.id === `fa-inbox-item-${EMPTY}`)).toHaveLength(0)
    // 今天的会里这场会不再标进度。
    expect(meetings.todayMeetings().find((one) => one.id === 'meet-4')?.record?.state).toBe('ignored')
  })
})

describe('原来就有的两种和登记表', () => {
  const legacy = (kind: 'feedback' | 'signal'): FaInboxItemView => ({
    id: `old-${kind}`, kind, tier: 'single', status: 'pending', title: '澜峰资本 · 二次会议反馈', meta: '星析科技', occurredAt: at(0), resolvedAt: null,
    projectRoomId: 'proj-xingxi', projectTitle: '星析科技', institutionRoomId: 'inst-lanfeng', institutionTitle: '澜峰资本', personRoomId: null, personName: '王珉',
    feedback: kind === 'feedback' ? { id: 'fb', meetingAt: at(0), disposition: 'strong_interest', passReasons: [], reopenConditions: null, projectUpdates: '对方要数据室清单', personSignals: null, institutionSignals: null } : null,
    signal: kind === 'signal' ? { scope: 'institution', text: '本期基金优先看企业服务方向', source: null } : null,
    proposal: { lead: null, scheduleActionId: null, engagement: null, task: null }, engagement: null, writes: null,
  })

  it('会后反馈和机构信号还是原来的样子：小字写种类和机构，标题行右边是确认和驳回，点了走原来的接口', async () => {
    const onConfirm = vi.fn(async () => true)
    vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })
    let renderer!: TestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FaWorkbenchProvider client={client} data={mockFaData()}>
          <InboxConfirmSection items={[legacy('feedback'), legacy('signal')]} state={{ busy: null, error: null, onConfirm, onReject: async () => true }} onOpenDocument={vi.fn()} />
        </FaWorkbenchProvider>,
      )
    })
    await flush()
    renderers.push(renderer)
    const metas = byClass(renderer.root, 'fa-cx-item-meta').map(textOf)
    expect(metas).toHaveLength(6)
    expect(metas[0]).toBe('会后反馈 · 澜峰资本 · 强兴趣')
    expect(metas[1]).toMatch(/^会后反馈：\d{2}-\d{2} \d{2}:\d{2}$/u)
    expect(metas.slice(2)).toEqual(['机构：澜峰资本', '投资人：王珉', '项目更新：对方要数据室清单', '机构信号 · 澜峰资本'])
    expect(buttonsOf(byClass(renderer.root, 'fa-cx-item-top')[0]!)).toEqual(['澜峰资本 · 二次会议反馈会后反馈 · 澜峰资本 · 强兴趣', '确认', '驳回'])
    await click(buttonOf(renderer.root, '确认'), '确认')
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ id: 'old-feedback' }))
  })

  it('别的模块登记的种类也由它自己画：小字、内容、按钮', async () => {
    registerInboxDetail('task', { render: () => <p>这一种自己画的内容</p>, meta: () => '任务的小字' })
    const task: FaInboxItemView = { ...legacy('signal'), id: 'task-1', kind: 'task', signal: null }
    const { renderer } = await mount('none', { items: [task] })
    expect(byClass(renderer.root, 'fa-cx-item-meta').map(textOf)).toEqual(['任务的小字'])
    expect(textOf(renderer.root)).toContain('这一种自己画的内容')
    expect(buttonOf(renderer.root, '确认')).toBeUndefined()
    expect(inboxDetailOf('feedback')).toBeNull()
  })

  it('会议登记在 minutes 上；小字是项目和机构', () => {
    const detail = inboxDetailOf('minutes')
    expect(detail?.meta?.(legacy('signal'))).toBe('星析科技 · 澜峰资本')
  })
})

describe('通道和出错', () => {
  it('主进程和预加载层还是旧版本：展开以后如实说“不可用，重启应用后生效”，不崩', async () => {
    const { renderer, meetings } = await mount('one', { meeting: false })
    expect(textOf(itemOf(renderer, DRAFT))).toContain(FA_MEETING_CHANNEL_UNAVAILABLE)
    // 条目标题照旧画得出来。
    expect(byClass(renderer.root, 'fa-cx-item-title').map(textOf)).toEqual(['会后整理 · 澜峰资本 · 二次会议'])
    expect(meetings.calls).toEqual([])
  })

  it('办不成时：原因留在这一块，交回“没做成”', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })
    let settle!: ReturnType<typeof useFaInboxSettle>['settle']
    let lastError: string | null = '没跑'
    function Probe() {
      const { settle: run, error } = useFaInboxSettle()
      settle = run
      lastError = error
      return null
    }
    // 挂着“今天”的那一处：办成以后它要重取。
    function TodayProbe() {
      useFaToday()
      return null
    }
    let renderer!: TestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FaWorkbenchProvider client={client} data={mockFaData()}><Probe /><TodayProbe /></FaWorkbenchProvider>,
      )
    })
    await flush()
    renderers.push(renderer)
    const item = mockMeetings('one', at).inboxItems()[0]!
    const failing = async () => { throw new Error(faMeetingFailureMessage({ code: 'confirm_blocked', message: '这一条已经确认过了' })) }
    expect(await settle(item, failing)).toBe(false)
    expect(lastError).toBe('没保存上：这一条已经确认过了')
    // 办成了：清掉原因，让“今天”重取一次。
    const before = today.mock.calls.length
    expect(await settle(item, async () => undefined)).toBe(true)
    expect(lastError).toBeNull()
    await flush()
    expect(today.mock.calls.length).toBe(before + 1)
  })
})
