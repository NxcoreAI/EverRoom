// @vitest-environment happy-dom
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ExternalSkillsSettingsSection } from '../src/renderer/src/components/settings/ExternalSkillsSettingsSection'

const stringsOf = (node: TestRenderer.ReactTestInstance): string[] =>
  node.children.flatMap((child) => (typeof child === 'string' ? [child] : stringsOf(child)))
const textOf = (node: TestRenderer.ReactTestInstance): string => stringsOf(node).join('')

const sampleStatus = {
  exists: true,
  zipPath: '/tmp/Perago/external-skills/everroom-context-skills.zip',
  directoryPath: '/tmp/Perago/external-skills',
  fileName: 'everroom-context-skills.zip',
  sizeBytes: 12_345,
  updatedAt: '2026-12-15T12:00:00.000Z',
  skillDirs: ['everroom-context', 'everroom-profile-memory', 'everroom-fa-domain'],
  gatewayUrl: 'http://127.0.0.1:8790/v1/mcp/agents',
}

describe('ExternalSkillsSettingsSection', () => {
  let renderer: TestRenderer.ReactTestRenderer | null = null

  afterEach(() => {
    renderer?.unmount()
    renderer = null
    delete (window as unknown as Record<string, unknown>).nxcore
  })

  it('展示技能包状态、技能卡片，支持下载与生成 Token + 切换配置与自检', async () => {
    const downloadSkillsBundle = vi.fn().mockResolvedValue({
      saved: true,
      savedPath: '/Users/demo/Downloads/everroom-context-skills.zip',
      status: sampleStatus,
    })
    const createConnection = vi.fn().mockResolvedValue({
      connection: { id: 'conn-1', status: 'active' },
      token: 'evr_test_secret_token_123',
    })
    const selftest = vi.fn().mockResolvedValue({
      query: 'demo',
      steps: {
        list: { status: 'ok' },
        search: { status: 'empty' },
        fetch: { status: 'empty' },
        submit: { status: 'pending_review' },
      },
    })

    ;(window as unknown as Record<string, unknown>).nxcore = {
      agentAccess: {
        skillsBundleStatus: vi.fn().mockResolvedValue(sampleStatus),
        listConnections: vi.fn().mockResolvedValue({ connections: [{ id: 'old-1', status: 'active' }] }),
        downloadSkillsBundle,
        openSkillsBundleFolder: vi.fn(),
        exportSkillsBundle: vi.fn().mockResolvedValue(sampleStatus),
        createConnection,
        selftest,
      },
    }

    await act(async () => {
      renderer = TestRenderer.create(<ExternalSkillsSettingsSection />)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    const allText = textOf(renderer!.root)
    expect(allText).toContain('everroom-context-skills.zip')
    expect(allText).toContain('everroom-context')
    expect(allText).toContain('everroom-fa-domain')
    expect(allText).toContain('http://127.0.0.1:8790/v1/mcp/agents')

    // Click download
    const buttons = renderer!.root.findAllByType('button')
    const downloadBtn = buttons.find((b) => textOf(b).includes('下载技能包'))
    expect(downloadBtn).toBeDefined()
    await act(async () => {
      await downloadBtn!.props.onClick()
    })
    expect(downloadSkillsBundle).toHaveBeenCalledTimes(1)
    expect(textOf(renderer!.root)).toContain('/Users/demo/Downloads/everroom-context-skills.zip')

    // Mint token
    const mintBtn = renderer!.root.findAllByType('button').find((b) => textOf(b).includes('生成全权限 Token'))
    expect(mintBtn).toBeDefined()
    await act(async () => {
      await mintBtn!.props.onClick()
    })
    expect(createConnection).toHaveBeenCalledTimes(1)
    expect(textOf(renderer!.root)).toContain('Bearer evr_test_secret_token_123')

    // Switch to CLI tab
    const cliTab = renderer!.root.findAllByType('button').find((b) => textOf(b).includes('CLI 环境变量'))
    expect(cliTab).toBeDefined()
    await act(async () => {
      cliTab!.props.onClick()
    })
    expect(textOf(renderer!.root)).toContain('export EVERROOM_TOKEN="evr_test_secret_token_123"')

    // Run selftest
    const selftestBtn = renderer!.root.findAllByType('button').find((b) => textOf(b).includes('连通性自检'))
    expect(selftestBtn).toBeDefined()
    await act(async () => {
      await selftestBtn!.props.onClick()
    })
    expect(selftest).toHaveBeenCalledWith('conn-1')
    expect(textOf(renderer!.root)).toContain('list: ok')
  })
})
