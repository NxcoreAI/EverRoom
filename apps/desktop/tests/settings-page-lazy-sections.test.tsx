// @vitest-environment happy-dom
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

// react-test-renderer 无法把 portal 挂到真实 DOM 容器——透传为普通子树
vi.mock('react-dom', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createPortal: (children: React.ReactNode) => children,
}))

import { AccountProvider } from '../src/renderer/src/state/AccountContext'
import { SettingsPage } from '../src/renderer/src/components/pages/SettingsPage'

/** 页面上挂着的分区：每个分区的根节点都带着自己的 id。 */
const mountedSections = (renderer: TestRenderer.ReactTestRenderer): string[] => renderer.root
  .findAll((node) => typeof node.props.id === 'string' && node.props.id.startsWith('settings-'))
  .map((node) => node.props.id as string)
const stringsOf = (node: TestRenderer.ReactTestInstance): string[] => node.children.flatMap((child) =>
  typeof child === 'string' ? [child] : stringsOf(child))
const textOf = (node: TestRenderer.ReactTestInstance): string => stringsOf(node).join('')
const navItems = (renderer: TestRenderer.ReactTestRenderer) => renderer.root
  .findAll((node) => node.type === 'button' && node.props.className === 'settings-navigation-item')
const activeSetting = (renderer: TestRenderer.ReactTestRenderer) => renderer.root.findByProps({ className: 'settings-content' }).props['data-active-setting']

async function mount(element: React.ReactElement): Promise<TestRenderer.ReactTestRenderer> {
  let renderer: TestRenderer.ReactTestRenderer | null = null
  await act(async () => {
    renderer = TestRenderer.create(element)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return renderer!
}
async function clickNav(renderer: TestRenderer.ReactTestRenderer, label: string) {
  const item = navItems(renderer).find((node) => textOf(node).includes(label))
  expect(item, `找不到导航项：${label}`).toBeDefined()
  await act(async () => { item!.props.onClick() })
}

describe('设置页按需挂载分区', () => {
  let renderer: TestRenderer.ReactTestRenderer | null = null
  afterEach(() => { renderer?.unmount(); renderer = null })

  it('打开 lazySections：一开始只有第一节，切到哪一节才挂载哪一节，挂过的留着', async () => {
    renderer = await mount(<AccountProvider><SettingsPage lazySections /></AccountProvider>)
    expect(activeSetting(renderer)).toBe('settings-account')
    expect(mountedSections(renderer)).toEqual(['settings-account'])

    await clickNav(renderer, '模型与 Agent')
    expect(activeSetting(renderer)).toBe('settings-models')
    expect(mountedSections(renderer)).toEqual(['settings-account', 'settings-models'])

    await clickNav(renderer, '用量与预算')
    expect(mountedSections(renderer)).toEqual(['settings-account', 'settings-models', 'settings-token-usage'])

    await clickNav(renderer, '外部 Agent 技能包')
    expect(mountedSections(renderer)).toEqual(['settings-external-skills', 'settings-account', 'settings-models', 'settings-token-usage'])

    // 切回第一节：另外三节已经挂上了，不卸载（里面没保存的输入不丢）。
    await clickNav(renderer, '账号与同步')
    expect(activeSetting(renderer)).toBe('settings-account')
    expect(mountedSections(renderer)).toEqual(['settings-external-skills', 'settings-account', 'settings-models', 'settings-token-usage'])
  })

  it('不打开 lazySections（还是整页用时）：一开始全部分区都在', async () => {
    renderer = await mount(<AccountProvider><SettingsPage /></AccountProvider>)
    expect(mountedSections(renderer).slice().sort()).toEqual([
      'settings-account', 'settings-data-management', 'settings-data-migration', 'settings-editor', 'settings-external-skills', 'settings-interface',
      'settings-models', 'settings-runtime-config', 'settings-token-usage', 'settings-update',
    ])
  })
})
