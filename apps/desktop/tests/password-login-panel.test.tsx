import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PasswordLoginPanel } from '../src/renderer/src/components/account/PasswordLoginPanel'

/* 文案直通：测试只关心交互和调用参数，不关心具体措辞。 */
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

type LoginInput = { identifier: string; password: string }
const accountStatus = (admission = false) => ({
  user: { id: 'u1', displayName: '张三', identifierHint: null },
  device: { id: 'd1', name: 'Mac', platform: 'macOS' },
  subscription: null,
  admission: admission ? { maxDevices: 1, devices: [] } : undefined,
} as never)

function mount(login = vi.fn(async (_input: LoginInput) => accountStatus())) {
  const onAccountChanged = vi.fn()
  const onLoginSucceeded = vi.fn()
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<PasswordLoginPanel onAccountChanged={onAccountChanged} onLoginSucceeded={onLoginSucceeded} />)
  })
  const nxcore = { account: { login } }
  Object.defineProperty(globalThis, 'window', { value: { ...globalThis.window, nxcore }, configurable: true })
  return { renderer, login, onAccountChanged, onLoginSucceeded }
}

const byClass = (root: TestRenderer.ReactTestRenderer, className: string): ReactTestInstance => {
  const found = root.root.findAll((node) => typeof node.type === 'string' && (node.props as { className?: string }).className === className)
  if (!found[0]) throw new Error(`找不到 ${className}`)
  return found[0]
}

const typeInto = (input: ReactTestInstance, value: string) => {
  act(() => { input.props.onChange({ target: { value } }) })
}

afterEach(() => { vi.restoreAllMocks() })

describe('邮箱密码登录面板', () => {
  it('初始只有入口按钮，点开后出现邮箱和密码输入框', () => {
    const { renderer } = mount()
    expect(renderer.root.findAll((node) => node.type === 'input')).toHaveLength(0)
    act(() => { byClass(renderer, 'password-login-entry-button').props.onClick() })
    const inputs = renderer.root.findAll((node) => node.type === 'input')
    expect(inputs.map((input) => input.props.type)).toEqual(['email', 'password'])
    /* 打开后焦点落在邮箱输入框 */
    expect((inputs[0].props as { autoComplete?: string }).autoComplete).toBe('username')
  })

  it('提交时把邮箱和密码交给主进程，成功后通知父级', async () => {
    const { renderer, login, onAccountChanged, onLoginSucceeded } = mount()
    act(() => { byClass(renderer, 'password-login-entry-button').props.onClick() })
    const [email, password] = renderer.root.findAll((node) => node.type === 'input')
    typeInto(email, '  boss@example.com ')
    typeInto(password, 'Passw0rd!')
    await act(async () => { await byClass(renderer, 'password-login-panel').props.onSubmit({ preventDefault: () => undefined }) })
    expect(login).toHaveBeenCalledWith({ identifier: 'boss@example.com', password: 'Passw0rd!' })
    expect(onAccountChanged).toHaveBeenCalledTimes(1)
    expect(onLoginSucceeded).toHaveBeenCalledTimes(1)
  })

  it('没填全时不发请求，给出提示', async () => {
    const { renderer, login } = mount()
    act(() => { byClass(renderer, 'password-login-entry-button').props.onClick() })
    await act(async () => { await byClass(renderer, 'password-login-panel').props.onSubmit({ preventDefault: () => undefined }) })
    expect(login).not.toHaveBeenCalled()
    expect(byClass(renderer, 'password-login-error').props.role).toBe('alert')
  })

  it('登录失败时显示服务端给的原因，表单保留', async () => {
    const { renderer } = mount(vi.fn(async () => { throw new Error('Email or password is incorrect') }))
    act(() => { byClass(renderer, 'password-login-entry-button').props.onClick() })
    const [email, password] = renderer.root.findAll((node) => node.type === 'input')
    typeInto(email, 'boss@example.com')
    typeInto(password, 'wrong')
    await act(async () => { await byClass(renderer, 'password-login-panel').props.onSubmit({ preventDefault: () => undefined }) })
    const error = byClass(renderer, 'password-login-error')
    expect(error.children.join('')).toBe('Email or password is incorrect')
    expect(renderer.root.findAll((node) => node.type === 'input')).toHaveLength(2)
  })

  it('设备数已满时收起表单交给父级，不报密码错误', async () => {
    const { renderer, onLoginSucceeded } = mount(vi.fn(async () => accountStatus(true)))
    act(() => { byClass(renderer, 'password-login-entry-button').props.onClick() })
    const [email, password] = renderer.root.findAll((node) => node.type === 'input')
    typeInto(email, 'boss@example.com')
    typeInto(password, 'Passw0rd!')
    await act(async () => { await byClass(renderer, 'password-login-panel').props.onSubmit({ preventDefault: () => undefined }) })
    expect(onLoginSucceeded).not.toHaveBeenCalled()
    expect(() => byClass(renderer, 'password-login-panel')).toThrow()
    expect(() => byClass(renderer, 'password-login-error')).toThrow()
  })
})