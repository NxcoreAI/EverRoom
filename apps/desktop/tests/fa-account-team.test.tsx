import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CloudAccountStatus } from '../src/shared/sources'
import { TeamInfoCard } from '../src/renderer/src/components/settings/TeamInfoCard'
import { ChangePasswordPanel } from '../src/renderer/src/components/settings/ChangePasswordPanel'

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

type Team = NonNullable<CloudAccountStatus['team']>
const team: Team = {
  tenantId: 'tenant-1',
  name: '星析资本',
  role: 'admin',
  activeCount: 3,
  seatLimit: 5,
  planName: '团队版',
  planEnd: new Date(Date.now() + 400 * 86_400_000).toISOString(),
}

const at = (iso: string | null) => iso

function render(ui: React.ReactElement) {
  let renderer: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(ui) })
  return renderer!
}

const textOf = (renderer: TestRenderer.ReactTestRenderer): string =>
  renderer.root.findAll((node) => typeof node.type === 'string').map((node) => node.children.filter((child) => typeof child === 'string').join('')).join(' ')

describe('账号区的团队信息卡', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-28T10:00:00')) })
  afterEach(() => { vi.useRealTimers() })

  it('显示团队名、角色、人数、席位和到期日；不限席位时写不限', () => {
    const text = textOf(render(<TeamInfoCard team={team} apiBaseUrl="https://api.perago.vyitec.com/api/v1" />))
    expect(text).toContain('星析资本')
    expect(text).toContain('管理员')
    expect(text).toContain('在职 3 人')
    expect(text).toContain('席位 3 / 5')
    expect(text).toContain('团队版')
    expect(textOf(render(<TeamInfoCard team={{ ...team, seatLimit: null }} />))).toContain('席位不限')
  })

  it('套餐过期时提示已到期；30 天内到期时提示快到期', () => {
    const expired = textOf(render(<TeamInfoCard team={{ ...team, planEnd: '2026-11-01T00:00:00Z' }} />))
    expect(expired).toContain('团队套餐已到期')
    const soon = textOf(render(<TeamInfoCard team={{ ...team, planEnd: '2026-12-10T00:00:00Z' }} />))
    expect(soon).toContain('套餐 30 天内到期')
  })

  it('普通成员看不到管理端入口；管理员从 API 地址推出管理端地址', () => {
    const admin = render(<TeamInfoCard team={team} apiBaseUrl="https://api.perago.vyitec.com/api/v1" />)
    expect(admin.root.findAll((node) => node.props?.className === 'team-info-manage')).toHaveLength(1)
    const user = render(<TeamInfoCard team={{ ...team, role: 'user' }} apiBaseUrl="https://api.perago.vyitec.com/api/v1" />)
    expect(user.root.findAll((node) => node.props?.className === 'team-info-manage')).toHaveLength(0)
    // 本机开发地址推不出管理端，不显示入口。
    const local = render(<TeamInfoCard team={team} apiBaseUrl="http://192.168.1.99:4100/api/v1" />)
    expect(local.root.findAll((node) => node.props?.className === 'team-info-manage')).toHaveLength(0)
  })
})

describe('改密码面板', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  const withNxcore = (changePassword: (input: { currentPassword: string; newPassword: string }) => Promise<CloudAccountStatus>) => {
    vi.stubGlobal('window', Object.assign(globalThis.window ?? {}, {
      nxcore: { account: { changePassword } },
    }))
  }

  it('两次新密码不一样时不提交，提示不一致', () => {
    const changePassword = vi.fn()
    withNxcore(changePassword)
    const onChanged = vi.fn()
    const renderer = render(<ChangePasswordPanel required onChanged={onChanged} />)
    const inputs = renderer.root.findAll((node) => node.type === 'input')
    act(() => {
      inputs[0]!.props.onChange({ target: { value: 'oldpass1' } })
      inputs[1]!.props.onChange({ target: { value: 'newpass1' } })
      inputs[2]!.props.onChange({ target: { value: 'newpass2' } })
    })
    act(() => { renderer.root.findByType('form').props.onSubmit({ preventDefault: () => undefined }) })
    expect(changePassword).not.toHaveBeenCalled()
    expect(textOf(renderer)).toContain('两次输入的新密码不一样')
  })

  it('提交成功后交给上层新的账号状态', async () => {
    const next: CloudAccountStatus = { authenticated: true, apiBaseUrl: 'https://api', mustChangePassword: false }
    const changePassword = vi.fn(async () => next)
    withNxcore(changePassword)
    const onChanged = vi.fn()
    const renderer = render(<ChangePasswordPanel required onChanged={onChanged} />)
    const inputs = renderer.root.findAll((node) => node.type === 'input')
    act(() => {
      inputs[0]!.props.onChange({ target: { value: 'oldpass1' } })
      inputs[1]!.props.onChange({ target: { value: 'newpass1' } })
      inputs[2]!.props.onChange({ target: { value: 'newpass1' } })
    })
    await act(async () => { renderer.root.findByType('form').props.onSubmit({ preventDefault: () => undefined }) })
    expect(changePassword).toHaveBeenCalledWith({ currentPassword: 'oldpass1', newPassword: 'newpass1' })
    expect(onChanged).toHaveBeenCalledWith(next)
  })
})