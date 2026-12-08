// @vitest-environment happy-dom
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

// react-test-renderer 无法把 portal 挂到真实 DOM 容器——透传为普通子树
vi.mock('react-dom', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createPortal: (children: React.ReactNode) => children,
}))

import { SourcesPage } from '../src/renderer/src/components/pages/SourcesPage'

/** 第 LIMIT 次起挂起不返回：坏循环会停在这里，测试得到明确的次数而不是挂死。 */
const LIMIT = 8

function mockWindowWithNotionConnection() {
  let calls = 0
  const importList = vi.fn(() => {
    calls += 1
    if (calls >= LIMIT) return new Promise(() => {})
    return Promise.resolve({
      provider: 'notion',
      items: [{ provider: 'notion', remoteDocumentId: 'doc-1', title: '文档', sourceUrl: null, updatedAt: '2026-11-20T08:00:00.000Z', ownerName: null, origin: 'page', wikiSpaceName: null, imported: false }],
      truncated: false,
      warnings: [],
      fetchedAt: '2026-11-24T08:00:00.000Z',
    })
  })
  Object.assign(globalThis.window, {
    nxcore: {
      sources: {
        list: vi.fn(async () => []),
        onChanged: vi.fn(() => () => {}),
        listFiles: vi.fn(async () => []),
      },
      nangoConnector: {
        status: vi.fn(async () => ({
          enabled: true,
          connections: [{ id: 'conn-notion', provider: 'notion', service: 'notion', connectionName: '我的 Notion', status: 'active', updatedAt: '2026-11-24T08:00:00.000Z' }],
          scopes: [],
          runs: [],
        })),
      },
      externalDocuments: { importList },
      ingest: { listEvents: vi.fn(async () => ({ items: [], total: 0 })) },
      migrations: {
        discover: vi.fn(async () => []),
        importNotionZip: vi.fn(async () => null),
      },
      obsidian: {
        list: vi.fn(async () => []),
        discover: vi.fn(async () => []),
        onChanged: vi.fn(() => () => {}),
        onDiscoveryChanged: vi.fn(() => () => {}),
      },
    },
  })
  return { importList }
}

describe('SourcesPage 导入统计', () => {
  let renderer: TestRenderer.ReactTestRenderer | null = null

  afterEach(() => {
    renderer?.unmount()
    renderer = null
    Reflect.deleteProperty(globalThis.window, 'nxcore')
    localStorage.clear()
  })

  it('有文档类数据源时，导入统计只随连接状态刷新，不随每次渲染重拉（回归：页面死循环占满 CPU）', async () => {
    localStorage.setItem('nxcore:filter-guide:guided', JSON.stringify(['gmail', 'outlook', 'google-calendar', 'google-docs', 'notion', 'ics-calendar']))
    const { importList } = mockWindowWithNotionConnection()

    await act(async () => {
      renderer = TestRenderer.create(<SourcesPage />)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(importList).toHaveBeenCalledTimes(1)

    // 再冲刷几轮事件循环：没有新连接、没有新授权，就不该再有列举请求。
    for (let round = 0; round < 3; round += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    }
    expect(importList).toHaveBeenCalledTimes(1)
  })
})
