// @vitest-environment happy-dom
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ExternalDocumentListResponse } from '@nxcore/agent-contract'
import { ConnectorDocumentImportPanel } from '../src/renderer/src/components/pages/ConnectorDocumentImportPanel'

const listing = (items: ExternalDocumentListResponse['items'], fetchedAt: string | null): ExternalDocumentListResponse =>
  ({ provider: 'tencent-meeting', items, truncated: false, warnings: [], fetchedAt })

const record = (overrides: Partial<ExternalDocumentListResponse['items'][number]> = {}): ExternalDocumentListResponse['items'][number] => ({
  provider: 'tencent-meeting',
  remoteDocumentId: 'rec-1',
  title: '产品周会',
  sourceUrl: null,
  updatedAt: '2026-11-24T08:00:00.000Z',
  ownerName: '张三',
  origin: 'record',
  wikiSpaceName: null,
  imported: false,
  ...overrides,
})

type Responder = (provider: string, cachedOnly: boolean) => Promise<ExternalDocumentListResponse> | ExternalDocumentListResponse | Error

/** 第 limit 次起挂起不返回：坏循环会停在这里，测试得到明确的次数而不是挂死。 */
function mockImportList(responder: Responder, limit = 8) {
  let calls = 0
  const importList = vi.fn((provider: string, _connection?: string, cachedOnly?: boolean) => {
    calls += 1
    if (calls >= limit) return new Promise<ExternalDocumentListResponse>(() => {})
    const answer = responder(provider, Boolean(cachedOnly))
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
  })
  Object.assign(globalThis.window, {
    nxcore: { externalDocuments: { importList, activeImportBatch: vi.fn(async () => null) } },
  })
  return importList
}

const listingsOf = (importList: ReturnType<typeof mockImportList>) =>
  importList.mock.calls.filter((call) => call[2] !== true)

async function mount(element: React.ReactElement) {
  let renderer: TestRenderer.ReactTestRenderer | null = null
  await act(async () => {
    renderer = TestRenderer.create(element)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return renderer!
}

async function settle() {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }
}

describe('ConnectorDocumentImportPanel 打开时的列举', () => {
  let renderer: TestRenderer.ReactTestRenderer | null = null

  afterEach(() => {
    renderer?.unmount()
    renderer = null
    Reflect.deleteProperty(globalThis.window, 'nxcore')
  })

  it('账号里一场录制都没有：自动全量拉取一次后停在空态（回归：加载态来回翻，抽屉抖动）', async () => {
    const importList = mockImportList((_provider, cachedOnly) =>
      cachedOnly ? listing([], new Date().toISOString()) : listing([], null))
    renderer = await mount(<ConnectorDocumentImportPanel provider="tencent-meeting" standalone embedded />)
    await settle()

    expect(listingsOf(importList)).toHaveLength(1)
    expect(renderer.root.findAllByProps({ className: 'connector-doc-skeleton' })).toHaveLength(0)
    expect(renderer.root.findAllByProps({ className: 'connector-doc-empty connector-doc-empty-guided' })).toHaveLength(1)

    // 停稳后不再有任何请求
    const settled = importList.mock.calls.length
    await settle()
    expect(importList).toHaveBeenCalledTimes(settled)
  })

  it('缓存过期且刷新失败：只刷新一次并把错误留给用户，不自动重试成环（回归：错误条闪动）', async () => {
    const importList = mockImportList((_provider, cachedOnly) => {
      // 列举缓存的过期阈值是 10 分钟，按当前时间往前推保证过期。
      if (cachedOnly) return listing([record()], new Date(Date.now() - 20 * 60_000).toISOString())
      return new Error('tmeet record search failed')
    })
    renderer = await mount(<ConnectorDocumentImportPanel provider="tencent-meeting" standalone embedded />)
    await settle()

    expect(listingsOf(importList)).toHaveLength(1)
    expect(renderer.root.findAllByProps({ className: 'connector-sync-alert' })).toHaveLength(1)

    const settled = importList.mock.calls.length
    await settle()
    expect(importList).toHaveBeenCalledTimes(settled)
  })

  it('切换平台时上一次加载还在途：新平台的加载不会因此漏掉', async () => {
    let releaseFeishu: (response: ExternalDocumentListResponse) => void = () => {}
    const importList = mockImportList((provider, cachedOnly) => {
      if (cachedOnly) return listing([], new Date().toISOString())
      if (provider === 'feishu') {
        return new Promise<ExternalDocumentListResponse>((resolve) => { releaseFeishu = resolve })
      }
      return listing([record({ provider: 'notion', remoteDocumentId: 'doc-notion', title: 'Notion 文档', origin: 'page' })], null)
    }, 30)
    const connection = (service: string) => ({
      service,
      connectionName: `${service} 工作区`,
      displayName: `${service} 工作区`,
      accountLabel: 'me@example.com',
      authType: 'oauth',
      status: 'active',
      scopes: [],
      isDefault: true,
    })
    renderer = await mount(<ConnectorDocumentImportPanel connections={[connection('feishu'), connection('notion')]} />)

    // 飞书全量在途时切到 Notion，随后飞书的请求才返回
    const notionButton = renderer.root.findAllByProps({ className: 'connector-segmented' })[0].props.children
      .find((node: { props: { children?: unknown } }) => node.props.children === 'Notion')
    await act(async () => {
      notionButton.props.onClick()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await act(async () => {
      releaseFeishu(listing([record({ provider: 'feishu', remoteDocumentId: 'doc-feishu', title: '飞书文档', origin: 'page' })], null))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await settle()

    expect(listingsOf(importList).filter((call) => call[0] === 'notion')).toHaveLength(1)
    const titles = renderer.root.findAllByProps({ className: 'connector-doc-title' }).map((node) => node.props.children[0].props.children)
    expect(titles).toEqual(['Notion 文档'])
  })
})
