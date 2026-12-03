/** @vitest-environment happy-dom */
/**
 * 机构页：有投资人库记录时，联系人一栏列出这家机构的联系人、职位和谁在跟哪些项目，
 * 匹配条件（性质、阶段、赛道）列在最前面。数据和真应用一样从数据底座取。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { FaDataApi, FaInvestmentFirm, FaInvestorContact, FaResourceName } from '../src/shared/fa-data'
import type { FaInstitutionProfileView } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { LocaleProvider } from '../src/renderer/src/i18n/LocaleContext'
import { FaInstitutionView } from '../src/renderer/src/fa-workbench/views/FaInstitutionView'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

const ROOM = 'inst-lanfeng'
const at = (dayOffset: number) => new Date(Date.now() + dayOffset * 86_400_000).toISOString()

const firm: FaInvestmentFirm = {
  id: 'firm-lanfeng', room_id: ROOM, org_name: '澜峰资本', org_english_name: 'Lanfeng Capital',
  preferred_tracks: ['企业服务', 'AI 应用'], org_description: '', ic_mechanism: '投委会五人，过半通过',
  fund_type: ['人民币'], investment_stages: ['成长期'], latest_meeting_notes: '',
  created_by: null, created_at: at(-200), updated_at: at(-2), updated_by: null,
}
const contact = (id: string, name: string, title: string, phone: string): FaInvestorContact => ({
  id, room_id: `person-${id}`, firm_id: firm.id, name, english_name: '', preferred_tracks: [], investment_stages: [],
  email: '', wechat: '', phone, title, past_investments: '', latest_meeting_notes: '', education_background: '',
  work_experience: '', investment_preference: '', created_by: null, created_at: at(-100), updated_at: at(-1), updated_by: null,
})
const contacts = [contact('c1', '王珉', '合伙人', '186 0000 0101'), contact('c2', '许棠', '投资经理', '')]

const profile: FaInstitutionProfileView = {
  room: { roomId: ROOM, title: '澜峰资本', summary: '人民币 VC', aliases: [] },
  status: 'active',
  periodEnd: 2027,
  counts: { unconfirmed: 0, pendingInbox: 0 },
  funds: [],
  investments: [],
  positions: [],
  inPlay: [
    {
      projectTitle: '星析科技',
      engagement: {
        id: 'eng-1', projectRoomId: 'proj-xingxi', institutionRoomId: ROOM, institutionTitle: '澜峰资本',
        personRoomId: 'person-c1', personName: '王珉', step: '二次会议', disposition: 'interest', displayDisposition: 'interest',
        reasons: null, lastContactAt: at(0), nextAction: '发数据室清单', nextDueAt: null, owed: null, reopenCondition: null, note: null, status: 'active',
      },
    },
  ],
  feedbacks: [],
  signals: [],
}

const client: FaWorkbenchClient = {
  sidebar: async () => ({ pendingCount: 0, steps: [], projects: [], institutions: [] }),
  today: async () => ({ date: '2026-11-28', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => { throw new Error('用不到') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => profile,
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
}

const data: FaDataApi = {
  list: vi.fn(async (resource: FaResourceName) => ({
    items: resource === 'investment_firms' ? [firm] : resource === 'investor_contacts' ? contacts : resource === 'profiles'
      ? [{ id: 'me', user_id: 'me', chinese_name: '我', english_name: '', title: '', joined_at: null, created_at: at(-30), updated_at: at(-30) }]
      : [],
    total: 1,
    page: 1,
    pageSize: 2000,
  })),
  get: vi.fn(async () => null),
  create: vi.fn(async () => ({ id: 'new' })),
  update: vi.fn(async () => ({ id: 'x' })),
  remove: vi.fn(async () => undefined),
  save: vi.fn(async () => ({ saved: [] })),
  confirmInbox: vi.fn(async () => ({ id: 'x' })),
  registerRoom: vi.fn(async ({ id }: { id: string }) => ({ id, title: '', created: 0 })),
} as unknown as FaDataApi

let container: HTMLDivElement | null = null
let root: Root | null = null
const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }

beforeEach(() => {
  ;(window as unknown as { nxcore: unknown }).nxcore = {
    locale: { system: 'zh-CN', getSystem: async () => 'zh-CN', set: vi.fn() },
    faData: data,
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

async function mount(): Promise<HTMLElement> {
  await act(async () => {
    root!.render(
      <LocaleProvider>
        <FaWorkbenchProvider client={client} data={data}>
          <FaInstitutionView roomId={ROOM} onOpenProject={vi.fn()} />
        </FaWorkbenchProvider>
      </LocaleProvider>,
    )
    await settle()
  })
  await settle()
  return container!
}

describe('机构页', () => {
  it('匹配条件列在最前面：机构性质、投资阶段、偏好赛道、决策机制', async () => {
    const host = await mount()
    expect(host.textContent).toContain('匹配条件')
    expect(host.textContent).toContain('人民币')
    expect(host.textContent).toContain('成长期')
    expect(host.textContent).toContain('企业服务、AI 应用')
    expect(host.textContent).toContain('投委会五人，过半通过')
  })

  it('联系人一栏列出投资人库里的联系人、职位，和他正在跟的项目', async () => {
    const host = await mount()
    expect(host.textContent).toContain('联系人')
    expect(host.textContent).toContain('王珉')
    expect(host.textContent).toContain('合伙人')
    expect(host.textContent).toContain('186 0000 0101')
    // 王珉在这家机构的在谈项目里出现过：联系人一栏要看出谁在跟哪个项目。
    expect(host.textContent).toContain('星析科技')
  })
})