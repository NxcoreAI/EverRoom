/**
 * 资料页的“项目资料”清单（2026-12-04 照原型重画）：
 * 项目文件、会议整理出的文档、导入的原件、网页剪藏混在一张清单里，按年分组的头，当前版在前；
 * 顶上按来源筛；项目文件能改名、设为当前版、删除、看分发记录，每一行都能问右侧 AI。
 * 测试环境没有 DOM，用 react-test-renderer；文字取自 faWorkbench.json（中文）。
 */
import { useEffect } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaDeal, FaDealDocument, FaLibraryRows, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaMaterialItem } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import { useLocale } from '../src/renderer/src/i18n/LocaleContext'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { useFaChatOpen, resetFaChatOpenForTests } from '../src/renderer/src/fa-workbench/chat/chatPanel'
import { resetHandOffs, useProjectHandOff } from '../src/renderer/src/fa-workbench/chat/handoff'
import { resetProjectMentions, useProjectMentions, withMentions, type FaChatMention } from '../src/renderer/src/fa-workbench/chat/mentions'
import { optionsOf } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { listProjects } from '../src/renderer/src/fa-workbench/content/FaProjectList'
import { ProjectMaterialsSection, guessKind } from '../src/renderer/src/fa-workbench/content/ProjectMaterialsSection'

const profiles = [{ id: 'prof-1', user_id: 'user-1', chinese_name: '李展萍', english_name: '', title: '', joined_at: null, created_at: at(400), updated_at: at(400) }]
const deal = (extra: Partial<FaDeal> = {}): FaDeal => ({
  id: 'd1', room_id: 'room-d1', short_name: '星析科技', project_code: null, company_full_name: null, track: [], funding_round: 'B轮', funding_amount: null,
  status: '执行中', highlights: null, founder: '程叙', founder_contact: null, created_by: 'user-1', created_at: at(60), updated_at: at(1),
  deal_owner: 'user-1', internal_source: null, external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: [], logo_url: '', fa_signing_date: '2026-10-01', fa_expiry_date: null, is_exclusive: true, fa_fee_rate: '2%',
  estimated_funding_min: 150_000_000, estimated_funding_max: 200_000_000, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null, ...extra,
})
const document = (extra: Partial<FaDealDocument> = {}): FaDealDocument => ({
  id: 'doc-bp', deal_id: 'd1', doc_type: 'bp', file_name: '星析科技-BP v3.2.pdf', file_url: 'file-bp', local_file_id: 'file-bp',
  is_current: true, uploaded_by: 'user-1', created_at: at(23), ...extra,
})

const rowsOf = (parts: Partial<FaLibraryRows> = {}): FaLibraryRows => ({
  profiles, deals: [deal()], deal_progress: [], deal_tracklog: [], deal_todos: [], deal_state_changes: [], deal_call_reports: [], calendar_events: [],
  deal_documents: [], deal_closings: [], deal_roadshow_summaries: [], investment_firms: [], investor_contacts: [], custom_options: [], track_categories: [],
  activity_log: [], actor: [], investment_events: [], investment_event_rounds: [], watermark_logs: [], ...parts,
} as unknown as FaLibraryRows)

function apiOf(rows: FaLibraryRows): FaDataApi & { update: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> } {
  const of = <K extends FaResourceName>(resource: K): FaRow<K>[] => (rows[resource] ?? []) as FaRow<K>[]
  const update = vi.fn(async <K extends FaResourceName>(resource: K, id: string, fields: object) =>
    ({ ...of(resource).find((row) => row.id === id), ...fields }) as unknown as FaRow<K>)
  return {
    list: async <K extends FaResourceName>(resource: K) => ({ items: of(resource).map((row) => ({ ...row })), total: 0, page: 1, pageSize: 2000 }),
    get: vi.fn(), create: vi.fn(), update, remove: vi.fn(async () => ({})), save: vi.fn(), confirmInbox: vi.fn(), registerRoom: vi.fn(),
    pickImportBackup: vi.fn(), runImport: vi.fn(), lastImport: vi.fn(),
  }
}

const materialsOf = (items: FaMaterialItem[]): FaWorkbenchClient => ({
  sidebar: async () => ({ pendingCount: 0, steps: [], projects: [], institutions: [] }),
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items }),
  institution: async () => { throw new Error('not used') },
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
})

const ITEMS: FaMaterialItem[] = [
  { kind: 'doc', id: 'doc-progress', title: '融资进展', at: at(0), detail: 'native' },
  { kind: 'file', id: 'file-model', title: '财务模型 2026Q3.xlsx', at: at(15), detail: 'XLSX' },
  { kind: 'web', id: 'web-1', title: '澜峰资本官网', at: at(7), detail: null },
]

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
  resetHandOffs()
  resetProjectMentions()
  resetFaChatOpenForTests()
})
const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
type Node = TestRenderer.ReactTestInstance
const textOf = (node: Node): string => node.children.map((child) => (typeof child === 'string' ? child : textOf(child as Node))).join('')
const buttonsWith = (renderer: TestRenderer, text: string): Node[] =>
  renderer.root.findAll((node) => node.type === 'button' && textOf(node).trim() === text)
const openRowMenu = async (row: Node) => {
  const trigger = row.findAll((node) => node.type === 'button' && node.props?.['aria-label'] === '更多操作')[0]!
  await act(async () => { trigger.props.onClick() })
}

async function mount(rows: FaLibraryRows, items: FaMaterialItem[] = ITEMS) {
  vi.stubGlobal('window', Object.assign(Object.create(null), {
    dispatchEvent: vi.fn(() => true),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  }))
  const api = apiOf(rows)
  const states: { chatOpen: boolean; handOff: string | null; mentions: FaChatMention[]; focusSeq: number } = {
    chatOpen: false, handOff: null, mentions: [], focusSeq: 0,
  }
  const Watch = () => {
    const { open } = useFaChatOpen()
    const pending = useProjectHandOff('room-d1')
    const { items, focusSeq } = useProjectMentions('room-d1')
    useEffect(() => {
      states.chatOpen = open
      states.handOff = pending?.prompt ?? null
      states.mentions = items
      states.focusSeq = focusSeq
    })
    return null
  }
  const Host = () => {
    const { t } = useLocale()
    const project = listProjects(rows, optionsOf(rows), new Map(), t).find((one) => one.deal.id === 'd1')
    return project ? <><Watch /><ProjectMaterialsSection project={project} onOpenDocument={() => {}} /></> : <span data-missing="project" />
  }
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(<FaWorkbenchProvider client={materialsOf(items)} data={api}><Host /></FaWorkbenchProvider>)
  })
  await flush()
  renderers.push(renderer)
  return { renderer, api, states }
}

describe('资料清单：三种来源一份清单', () => {
  it('项目文件、文档、文件、剪藏都列出来；顶上有上传和导入会议的入口', async () => {
    const { renderer } = await mount(rowsOf({ deal_documents: [document()] }))
    const page = textOf(renderer.root)
    expect(page).toContain('星析科技-BP v3.2.pdf')
    expect(page).toContain('融资进展')
    expect(page).toContain('财务模型 2026Q3.xlsx')
    expect(page).toContain('澜峰资本官网')
    expect(page).toContain('项目资料')
    expect(buttonsWith(renderer, '+ 上传 BP / 模型')).toHaveLength(1)
    expect(buttonsWith(renderer, '导入会议')).toHaveLength(1)
  })

  it('按来源筛：点“文档”只剩文档，点“网页”只剩剪藏', async () => {
    const { renderer } = await mount(rowsOf({ deal_documents: [document()] }))
    const filter = (label: string): Node => renderer.root.findAll((node) => node.type === 'button' && textOf(node).trim() === label)[0]!
    await act(async () => { filter('文档').props.onClick() })
    const afterDoc = textOf(renderer.root)
    expect(afterDoc).toContain('融资进展')
    expect(afterDoc).not.toContain('星析科技-BP v3.2.pdf')
    await act(async () => { filter('网页').props.onClick() })
    const afterWeb = textOf(renderer.root)
    expect(afterWeb).toContain('澜峰资本官网')
    expect(afterWeb).not.toContain('融资进展')
  })

  it('项目文件行操作默认收在三点菜单里；点开后有“设为当前版”，点了以后同一个写库的更新', async () => {
    const { renderer, api } = await mount(rowsOf({
      deal_documents: [
        document({ id: 'doc-v3', file_name: 'BP v3.pdf', is_current: true }),
        document({ id: 'doc-v2', file_name: 'BP v2.pdf', is_current: false, created_at: at(200) }),
      ],
    }))
    const oldRow = renderer.root.findAll((node) => node.props?.['data-fa-doc'] === 'doc-v2')[0]!
    expect(oldRow.findAll((node) => node.type === 'button' && textOf(node).trim() === '设为当前版')).toHaveLength(0)
    await openRowMenu(oldRow)
    const setCurrent = oldRow.findAll((node) => node.type === 'button' && textOf(node).trim() === '设为当前版')[0]!
    await act(async () => { setCurrent.props.onClick() })
    await flush()
    expect(api.update).toHaveBeenCalledWith('deal_documents', 'doc-v3', { is_current: false })
    expect(api.update).toHaveBeenCalledWith('deal_documents', 'doc-v2', { is_current: true })
  })

  it('“移出项目资料”先确认；确认后删掉这一条记录', async () => {
    const { renderer, api } = await mount(rowsOf({ deal_documents: [document()] }))
    const row = renderer.root.findAll((node) => node.props?.['data-fa-doc'] === 'doc-bp')[0]!
    await openRowMenu(row)
    await act(async () => { row.findAll((node) => node.type === 'button' && textOf(node).trim() === '移出项目资料')[0]!.props.onClick() })
    expect(textOf(renderer.root)).toContain('删除以后不能恢复。')
    const confirm = renderer.root.findAll((node) => node.type === 'button' && textOf(node).trim() === '删除').at(-1)!
    await act(async () => { confirm.props.onClick() })
    await flush()
    expect(api.remove).toHaveBeenCalledWith('deal_documents', 'doc-bp')
  })

  it('文件行的三点菜单里有“删除文件”；确认后调 files.delete 并刷新清单', async () => {
    const { renderer } = await mount(rowsOf({ deal_documents: [document()] }))
    const deleteFile = vi.fn(async () => ({ deleted: true, knowledgeCleanup: true, deletedMemoryDocuments: [], blobCollected: true }))
    ;(window as unknown as { nxcore?: { files?: { delete: typeof deleteFile } } }).nxcore = { files: { delete: deleteFile } }
    const fileRow = renderer.root.findAll((node) => node.props?.['data-fa-doc'] === 'file-model')[0]!
    expect(fileRow.findAll((node) => node.type === 'button' && textOf(node).trim() === '删除文件')).toHaveLength(0)
    await openRowMenu(fileRow)
    await act(async () => { fileRow.findAll((node) => node.type === 'button' && textOf(node).trim() === '删除文件')[0]!.props.onClick() })
    expect(textOf(renderer.root)).toContain('删除以后不能恢复。')
    const confirm = renderer.root.findAll((node) => node.type === 'button' && textOf(node).trim() === '删除').at(-1)!
    await act(async () => { confirm.props.onClick() })
    await flush()
    expect(deleteFile).toHaveBeenCalledWith('file-model')
  })

  it('问 AI：点一下只引用到输入框高亮并展开对话区，绝对不直接发送消息', async () => {
    const { renderer, states } = await mount(rowsOf({ deal_documents: [document()] }))
    const row = renderer.root.findAll((node) => node.props?.['data-fa-doc'] === 'doc-bp')[0]!
    await openRowMenu(row)
    await act(async () => { row.findAll((node) => node.type === 'button' && textOf(node).trim() === '问 AI')[0]!.props.onClick() })
    await flush()
    // 绝对不走自动发送
    expect(states.handOff).toBeNull()
    expect(states.chatOpen).toBe(true)
    expect(states.focusSeq).toBe(1)
    expect(states.mentions).toHaveLength(1)
    expect(states.mentions[0]!.label).toBe('星析科技-BP v3.2.pdf')
    expect(states.mentions[0]!.fileId).toBe('file-bp')
    // 用户后续补上问题再发送时，才把高亮资料与文件编号拼给助手
    const composed = withMentions('核心亮点是什么', states.mentions)
    expect(composed.display).toBe('「星析科技-BP v3.2.pdf」 核心亮点是什么')
    expect(composed.prompt).toContain('文件编号：file-bp')
  })

  it('没有资料时给出空态和上传入口；分发给谁记在文件行的分发记录里', async () => {
    const empty = await mount(rowsOf(), [])
    expect(textOf(empty.renderer.root)).toContain('还没有项目资料')
    expect(buttonsWith(empty.renderer, '上传 BP / 模型')).toHaveLength(1)

    const { renderer } = await mount(rowsOf({
      deal_documents: [document({ id: 'doc-teaser', doc_type: 'teaser', file_name: '匿名概要.pdf' })],
      investment_firms: [{ id: 'firm-lanfeng', org_name: '澜峰资本' } as never],
      watermark_logs: [{
        id: 'wm-1', document_id: 'doc-teaser', watermark_text: '仅供澜峰资本参考', recipient_type: 'firm', firm_id: 'firm-lanfeng',
        contact_id: null, distributed_by: null, created_at: at(5),
      } as never],
    }))
    const teaserRow = renderer.root.findAll((node) => node.props?.['data-fa-doc'] === 'doc-teaser')[0]!
    await openRowMenu(teaserRow)
    await act(async () => { buttonsWith(renderer, '分发记录 1')[0]!.props.onClick() })
    const page = textOf(renderer.root)
    expect(page).toContain('澜峰资本')
    expect(page).toContain('仅供澜峰资本参考')
  })

  it('文件名里带 bp、teaser、deck 的按它认类别，其余是其他', () => {
    expect(guessKind('公司BP v2.pdf')).toBe('bp')
    expect(guessKind('匿名概要-2026.pdf')).toBe('teaser')
    expect(guessKind('Pitch Deck 终稿.pdf')).toBe('pitch_deck')
    expect(guessKind('审计报告.pdf')).toBe('other')
  })
})