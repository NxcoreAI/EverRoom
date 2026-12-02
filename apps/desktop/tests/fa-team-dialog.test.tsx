import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { FaTeamMember } from '../src/shared/fa-team'
import { FaTeamDialog } from '../src/renderer/src/fa-workbench/dialogs/FaTeamDialog'

/* FaDialog 是 Radix 的 Portal 包裹，测试环境没有 DOM 时不渲染内容；换成透传容器。 */
vi.mock('../src/renderer/src/fa-workbench/dialogs/FaDialog', () => ({
  FaDialog: ({ open, children }: { open: boolean; children: import('react').ReactNode }) => (open ? <div className="mock-dialog">{children}</div> : null),
}))

vi.mock('../src/renderer/src/i18n/LocaleContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/renderer/src/i18n/LocaleContext')>()
  return {
    ...actual,
    useLocale: () => ({
      t: (message: string, values?: Record<string, string | number>) => actual.translate('zh-CN', message, values),
      locale: 'zh-CN',
    }),
  }
})

const member = (id: string, extra: Partial<FaTeamMember> = {}): FaTeamMember => ({
  userId: id, email: `${id}@example.com`, chineseName: id, englishName: '', phone: '', title: '副总裁',
  joinedAt: '2025-01-02', offboardedAt: null, offboardReason: '', rehireEligibility: '可以录用',
  canViewContacts: false, role: 'user', mustChangePassword: false,
  ...extra,
})

const mount = (role: 'admin' | 'super_admin', members: FaTeamMember[]) => {
  const api = {
    members: vi.fn(async () => members),
    invite: vi.fn(async (input: { email: string }) => member('new', { email: input.email })),
    updateProfile: vi.fn(async () => member('x')),
    changeRole: vi.fn(async (id: string, next: 'admin' | 'user') => member(id, { role: next })),
    offboard: vi.fn(async (id: string) => {
      const found = members.find((row) => row.userId === id) ?? member(id)
      return { ...found, offboardedAt: '2026-12-01T00:00:00Z' }
    }),
    reactivate: vi.fn(async (id: string) => {
      const found = members.find((row) => row.userId === id) ?? member(id)
      return { ...found, offboardedAt: null }
    }),
  }
  vi.stubGlobal('window', Object.assign(Object.create(globalThis.window ?? {}), { nxcore: { faTeam: api } }))
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<FaTeamDialog open onOpenChange={() => undefined} role={role} selfUserId="me" />)
  })
  return { renderer, api }
}

/** 等加载完成：members 是 Promise，渲染后等两轮微任务。 */
const flush = async () => {
  for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve() })
}

const textOf = (renderer: TestRenderer.ReactTestRenderer): string =>
  renderer.root.findAll((node) => typeof node.type === 'string').map((node) => node.children.filter((child) => typeof child === 'string').join('')).join(' ')

describe('团队管理窗口', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('列出在职成员；自己的角色不能改，也不给离职按钮', async () => {
    const { renderer } = mount('super_admin', [member('me', { chineseName: '我' }), member('other', { chineseName: '周岚' })])
    await flush()
    const text = textOf(renderer)
    expect(text).toContain('周岚')
    expect(text).toContain('在职 2 人')
    const selects = renderer.root.findAll((node) => node.type === 'select' && String(node.props['aria-label'] ?? '').includes('的角色'))
    // 只有别人的那一行有角色下拉；自己的行显示角色文字。
    expect(selects).toHaveLength(1)
    expect(String(selects[0]!.props['aria-label'])).toContain('周岚')
  })

  it('管理员只能邀请普通成员：邀请表单里没有角色选项', async () => {
    const { renderer } = mount('admin', [member('me')])
    await flush()
    const invite = renderer.root.findAll((node) => typeof node.props?.className === 'string' && node.props.className.includes('fa-team-primary'))[0]!
    act(() => { invite.props.onClick() })
    expect(renderer.root.findAllByType('form')).toHaveLength(1)
    expect(renderer.root.findAll((node) => node.type === 'select' && String(node.props['aria-label'] ?? '').includes('角色'))).toHaveLength(0)
  })

  it('改角色调到接口；离职后的成员出现在已离职页签', async () => {
    const { renderer, api } = mount('super_admin', [member('me'), member('other', { chineseName: '周岚' })])
    await flush()
    const select = renderer.root.findAll((node) => node.type === 'select' && String(node.props['aria-label'] ?? '').includes('的角色'))[0]!
    await act(async () => { select.props.onChange({ target: { value: 'admin' } }) })
    expect(api.changeRole).toHaveBeenCalledWith('other', 'admin')

    const offboard = renderer.root.findAll((node) => node.type === 'button' && node.props.title === '标记离职')[0]!
    act(() => { offboard.props.onClick() })
    const form = renderer.root.findAll((node) => node.type === 'form' && node.props['aria-label'] === '标记离职')[0]!
    await act(async () => { await form.props.onSubmit({ preventDefault: () => undefined }) })
    expect(api.offboard).toHaveBeenCalled()
    // 切到已离职页签，能看到刚才那位。
    const offTab = renderer.root.findAll((node) => node.type === 'button' && node.props.role === 'tab')[1]!
    act(() => { offTab.props.onClick() })
    expect(textOf(renderer)).toContain('周岚')
  })
})